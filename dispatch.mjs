import {readFileSync, writeFileSync} from 'node:fs';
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
    ['異常','復旧'].includes(kind) && Array.isArray(types) && types.length>0 &&
    types.every(t=>Object.values(labels).includes(t)));
  return '@makopikopu '+kind+' '+at+' '+types.join('、');
}
function decode(body){
  if(body===initial)return {state:null,queue:[]};
  requireValid(body.startsWith(prefix));
  const {state,queue}=JSON.parse(body.slice(prefix.length));
  requireValid(state && Array.isArray(queue) && Number.isSafeInteger(state.haltCount) &&
    state.haltCount>=0 && Array.isArray(state.active) && state.active.every(k=>typeof k==='string'));
  queue.forEach(message);
  return {state,queue};
}
export async function deliver(api,number,readText,now){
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
  // A repeated timestamp may retry an outstanding delivery, never re-evaluate it.
  if(db.state?.at!==now){
    const result=poll(readText,{now,previous:db.state});
    db.state=result.privateState;
    if(result.privateNotice)db.queue.push(result.privateNotice);
    await save();
  }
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
async function main(){
  const env=process.env;
  requireValid(env.GITHUB_ACTIONS==='true' && env.GITHUB_EVENT_NAME==='workflow_dispatch' &&
    env.GITHUB_REF==='refs/heads/main' && env.GITHUB_REPOSITORY==='makopikopu/karakkaze-binary-monitor');
  const file=join(env.RUNNER_TEMP,'monitor-'+env.GITHUB_RUN_ID+'-'+env.GITHUB_RUN_ATTEMPT+'.json');
  if(process.argv[2]==='read'){
    let text='null';
    try{text=await readReport(client(env.STATE_READ));}catch{/* unavailable */}
    writeFileSync(file,text,{flag:'wx',mode:0o600});
  }else{
    requireValid(process.argv[2]==='check');
    const at=await deliver(client(env.NOTICE_WRITE),env.NOTICE_ISSUE,()=>readFileSync(file,'utf8'),Date.now());
    console.log(at);
  }
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(()=>{console.error('監視処理失敗');process.exitCode=1;});
}
