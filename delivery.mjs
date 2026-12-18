import {createHash} from 'node:crypto';
import {labels,jst,poll} from './monitor.mjs';
import {post} from './transport.mjs';

const fault='監視記録異常';
const icons=new Map([['異常','🚨'],['復旧','✅'],['継続中','🔁']]);
const allowed=new Set([...Object.values(labels),fault]);

// Reconstruct only approved fields. Never forward arbitrary Issue text.
export function render({at,kind,types}){
  if(typeof at!=='string'||jst(Date.parse(at))!==at||!icons.has(kind)||
     !Array.isArray(types)||!types.length||types.length>allowed.size||
     !types.every(t=>allowed.has(t)))throw Error('invalid notice');
  const hour=Number(at.slice(11,13));
  const silent=kind==='継続中'&&(hour>=22||hour<4);
  const id='B-'+createHash('sha256').update(JSON.stringify([at,kind,types])).digest('hex').slice(0,12);
  return {id,body:JSON.stringify({
    content:[icons.get(kind)+'【'+kind+'】バイナリー部門','判定：'+at,
      '内容：'+types.join('、'),'ID：'+id].join('\n'),
    allowed_mentions:{parse:[]},...(silent?{flags:4096}:{})
  })};
}

export function emergency(read,now){
  const {privateNotice}=poll(read,{now});
  return {at:jst(now),kind:'異常',types:[fault,...(privateNotice?.types??[])]};
}

export function enqueue(db,event,now){
  const {active}=db.state;
  if(!event&&active.length&&!db.pending.length&&
     (!db.sent||now-db.sent.time>=3600000)){
    event={kind:'継続中',at:jst(now),types:active.map(k=>labels[k])};
  }
  if(event){
    render(event);
    db.pending.push(event);
    db.queue.push(event);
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
