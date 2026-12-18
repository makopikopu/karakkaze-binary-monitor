import {firstSlot,enqueue,render,notify,emergency} from './delivery.mjs';
import {appendFileSync,readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {poll, jst, labels} from './monitor.mjs';

const repo='makopikopu/karakkaze-binary-state';
const initial='binary-monitor-v1';
const prefix=initial+'\n';
function requireValid(ok){ if(!ok) throw Error('check failed'); }

// No redirects, dynamic hosts, credentials in URLs or logging of response bodies.
export function client(token, request=fetch){
  requireValid(token && !/\s/.test(token));
  return async (suffix,method='GET',body)=>{
    const res=await request('https://api.github.com/repos/'+repo+suffix,{
      method,redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{accept:'application/vnd.github+json',authorization:'Bearer '+token,
        'content-type':'application/json'},body:JSON.stringify(body)
    });
    requireValid(res.ok);
    return res.json();
  };
}
async function privateOnly(api){
  const r=await api('');
  requireValid(r.private===true && r.full_name===repo);
}
export async function readReport(api){
  await privateOnly(api);
  const data=await api('/contents/safety_state.json?ref=bot-state');
  requireValid(data.encoding==='base64' && typeof data.content==='string' && data.content.length<500000);
  const text=Buffer.from(data.content,'base64').toString('utf8');
  JSON.parse(text);
  return text;
}
function message(notice){
  const {at,kind,types}=notice;
  requireValid(typeof at==='string' && jst(Date.parse(at))===at &&
    ['異常','復旧','継続中','過去の通知要約'].includes(kind) && Array.isArray(types) && types.length>0 &&
    types.every(t=>Object.values(labels).includes(t)));
  render(notice);
  if(kind==='過去の通知要約')return kind+' '+at+' '+notice.count+'件 '+types.join('、');
  return '@makopikopu '+kind+' '+at+' '+types.join('、');
}
function decode(body){
  if(body===initial)return {state:null,queue:[],pending:[],sent:null};
  requireValid(body.startsWith(prefix));
  const {state,queue,pending,sent}=JSON.parse(body.slice(prefix.length));
  requireValid(state && Array.isArray(queue) && Number.isSafeInteger(state.haltCount) &&
    state.haltCount>=0 && Array.isArray(state.active) && state.active.every(k=>typeof k==='string'));
  queue.forEach(message);
  requireValid(Array.isArray(pending) && sent!==undefined);
  pending.forEach(render);
  if(sent!==null)requireValid(sent && render(sent.notice).id===sent.id &&
    Number.isSafeInteger(sent.time) && sent.time>=Date.parse(sent.notice.at));
  return {state,queue,pending,sent};
}
async function ledger(api,number){
  requireValid(typeof number==='string' && /^[1-9]\d{0,8}$/.test(number));
  await privateOnly(api);
  const path='/issues/'+number;
  const issue=await api(path);
  requireValid(issue.state==='open' && !issue.pull_request && issue.title===initial);
  const db=decode(issue.body);
  const save=async()=>{
    const body=prefix+JSON.stringify(db);
    requireValid(body.length<64000);
    // Identical body on retry, never repeat a comment POST in this loop.
    for(let attempt=0;attempt<3;attempt++){
      try{
        const saved=await api(path,'PATCH',{body});
        requireValid(saved.body===body);
        return;
      }catch{
        if(attempt===2)throw Error('save failed');
        await new Promise(resolve=>setTimeout(resolve,250*(attempt+1)));
      }
    }
  };
  return {db,path,save};
}

export async function acknowledge(api,number,ids,now){
  const {db,save}=await ledger(api,number);
  requireValid(ids.length>0&&ids.length<=3);
  for(const id of ids){
    const notice=db.pending.shift();
    requireValid(render(notice).id===id&&now>=Date.parse(notice.at));
    db.sent={id,notice,time:now};
  }
  await save();
}

export async function deliver(api,number,readText,now,stage){
  const {db,path,save}=await ledger(api,number);
  requireValid(!db.sent||db.sent.time<=now);
  // A repeated timestamp may retry an outstanding delivery, never re-evaluate it.
  if(db.state?.at!==now){
    const result=poll(readText,{now,previous:db.state});
    db.state=result.privateState;
    if(stage)enqueue(db,result.privateNotice,now);
    else if(result.privateNotice)db.queue.push(result.privateNotice);
    await save();
  }
  if(stage)stage(db.pending.slice(0,3));
  while(db.queue.length){
    const body=message(db.queue[0]);
    // Recover a successful POST whose response or following PATCH was lost.
    const comments=await api(path+'/comments?per_page=100&since='+encodeURIComponent(
      new Date(Date.parse(db.queue[0].at)-60000).toISOString()));
    requireValid(Array.isArray(comments) && comments.length<100);
    if(!comments.some(c=>c.user?.login==='makopikopu' && c.body===body)){
      const posted=await api(path+'/comments','POST',{body});
      requireValid(posted.body===body);
    }
    db.queue.shift();
    await save();
  }
  return jst(now);
}
export async function prepare(api,number,read,now,stage,slot=()=>Number(jst(now).slice(14,16))<5){
  let staged=false;
  try{
    return await deliver(api,number,read,now,batch=>{
      stage(batch);
      staged=true;
    });
  }catch{
    if(!staged){
      const notice=emergency(read,now);
      if(notice.types.length>1)stage([notice],true);
      else if(await slot()){
        notice.at=notice.at.slice(0,13)+':00:00+09:00';
        stage([notice],true);
      }else stage([],true);
    }
    throw Error('ledger failure');
  }
}

async function main(){
  const env=process.env;
  requireValid(env.GITHUB_ACTIONS==='true' && env.GITHUB_EVENT_NAME==='workflow_dispatch' &&
    env.GITHUB_REF==='refs/heads/main' && env.GITHUB_REPOSITORY==='makopikopu/karakkaze-binary-monitor');
  const file=join(env.RUNNER_TEMP,'monitor-'+env.GITHUB_RUN_ID+'-'+env.GITHUB_RUN_ATTEMPT+'.json');
  const batch=file+'.batch',receipt=file+'.receipt';
  const load=()=>readFileSync(file,'utf8');
  const api=(...args)=>client(env.NOTICE_WRITE)(...args);
  if(process.argv[2]==='read'){
    let text='null';
    try{text=await readReport(client(env.STATE_READ));}catch{/* unavailable */}
    writeFileSync(file,text,{flag:'wx',mode:0o600});
  }else if(process.argv[2]==='check'){
    const now=Date.now();
    await prepare(api,env.NOTICE_ISSUE,load,now,(items,fallback=false)=>
      writeFileSync(batch,JSON.stringify({items,fallback}),{flag:'wx',mode:0o600}),()=>firstSlot(now,env));
  }else if(process.argv[2]==='notify'){
    const {items,fallback}=JSON.parse(readFileSync(batch,'utf8'));
    writeFileSync(receipt,'',{flag:'wx',mode:0o600});
    const result=await notify(items,env.DISCORD_WEBHOOK_BINARY_ALERT,
      id=>!fallback&&appendFileSync(receipt,id+'\n'));
    if(result!=='DISCORD_OK'){console.error(result);process.exitCode=1;}
  }else{
    requireValid(process.argv[2]==='ack');
    const ids=readFileSync(receipt,'utf8').split('\n').filter(Boolean);
    if(ids.length)await acknowledge(api,env.NOTICE_ISSUE,ids,Date.now());
    console.log(jst(Date.now()));
  }
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(()=>{console.error('監視処理失敗');process.exitCode=1;});
}
