import {createHash} from 'node:crypto';
import {labels,jst,poll} from './monitor.mjs';
import {post} from './transport.mjs';

const fault='監視記録異常';
const icons=new Map([['異常','🚨'],['復旧','✅'],['継続中','🔁'],['過去の通知要約','📋']]);
const allowed=new Set([...Object.values(labels),fault]);

// Reconstruct only approved fields. Never forward arbitrary Issue text.
export function render({at,kind,types,count:total}){
  if(typeof at!=='string'||jst(Date.parse(at))!==at||!icons.has(kind)||
     !Array.isArray(types)||!types.length||types.length>allowed.size||
     !types.every(t=>allowed.has(t)))throw Error('invalid notice');
  const hour=Number(at.slice(11,13));
  const fallback=kind==='異常'&&types.includes(fault);
  const silent=(kind==='継続中'||fallback)&&(hour>=22||hour<4);
  const summary=kind==='過去の通知要約';
  if(summary&&(!Number.isSafeInteger(total)||total<2))
    throw Error('invalid count');
  const count=summary?total:0;
  const key=summary?[at,kind,types,count]:[at,kind,types];
  const id='B-'+createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0,12);
  return {id,body:JSON.stringify({
    content:[icons.get(kind)+'【'+kind+'】バイナリー部門','判定：'+at,
      (summary?count+'件分の種類（現在の状態ではありません）：':'内容：')+types.join('、'),'ID：'+id].join('\n'),
    allowed_mentions:{parse:[]},...(silent?{flags:4096}:{})
  })};
}

export function emergency(read,now){
  const {privateNotice}=poll(read,{now});
  return {at:jst(now),kind:'異常',types:[fault,...(privateNotice?.types??[])]};
}

// Only public run metadata, never state or credentials. No new token scopes.
export async function firstSlot(now,env,request=fetch){
  const hour=jst(now).slice(0,13);
  const minute=Number(jst(now).slice(14,16));
  if(minute>=10||env.GITHUB_RUN_ATTEMPT!=='1')return false;
  try{
    const response=await request('https://api.github.com/repos/makopikopu/karakkaze-binary-monitor/actions/workflows/monitor.yml/runs?branch=main&event=workflow_dispatch&per_page=100',
      {redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw Error('history');
    const {workflow_runs:runs}=await response.json();
    const current=runs.find(r=>String(r.id)===env.GITHUB_RUN_ID);
    if(!current||!Number.isSafeInteger(current.run_number))throw Error('missing run');
    if(jst(Date.parse(current.created_at)).slice(0,13)!==hour)return false;
    return !runs.some(r=>r.run_number<current.run_number&&
      jst(Date.parse(r.created_at)).slice(0,13)===hour);
  }catch{
    // History unavailable: one nominal five-minute slot, best effort.
    return minute<5;
  }
}

function append(list,event){
  list.push(event);
  if(list.length<=20)return;
  const old=list.splice(0,list.length-19);
  list.unshift({kind:'過去の通知要約',at:old.at(-1).at,
    count:old.reduce((n,item)=>n+(item.kind==='過去の通知要約'?item.count:1),0),
    types:[...new Set(old.flatMap(item=>item.types))]});
}

export function enqueue(db,event,now){
  const {active}=db.state;
  if(!event&&active.length&&!db.pending.length&&
     (!db.sent||now-db.sent.time>=3600000)){
    event={kind:'継続中',at:jst(now),types:active.map(k=>labels[k])};
  }
  if(event){
    render(event);
    append(db.pending,event);
    append(db.queue,event);
  }
}

export async function notify(batch,url,receipt,options){
  if(!Array.isArray(batch)||batch.length>3)throw Error('invalid batch');
  for(const {id,body} of batch.map(render)){
    const result=await post(url,body,options);
    if(result!=='DISCORD_OK')return result;
    receipt(id);
  }
  return 'DISCORD_OK';
}
