// Pure offline decisions. Caller supplies independent UTC milliseconds and previous state.
const minute=60000;
export const jst=ms=>new Date(ms+540*minute).toISOString().slice(0,19)+'+09:00';
function time(s){
  if(typeof s!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+09:00$/.test(s))return NaN;
  const n=Date.parse(s);
  return Number.isFinite(n)&&jst(n)===s?n:NaN;
}
export const labels={
  unavailable:'状態取得不能',invalid:'状態形式異常',clock:'時刻異常',
  stale:'生存確認20分以上停滞',halt:'停止検知',mode:'モード異常',
  recovering:'観測復旧中',market:'市場切替遅延',gate:'発注禁止を確認できず',
  backup:'バックアップ期限超過',extended:'追加項目不備'
};
export function check({report,now,previous=null,extended=false,backupDue=null}){
  if(!Number.isSafeInteger(now)||now<0||now>8e15)throw Error('invalid monitor time');
  if(previous!==null&&(!Number.isSafeInteger(previous.at)||previous.at>=now||
    !Array.isArray(previous.active)||previous.active.some(k=>!Object.hasOwn(labels,k))||
    !Number.isSafeInteger(previous.last)||previous.last<0||previous.last>previous.at||
    previous.extended!==extended))throw Error('invalid previous state or poll order');
  const issues=new Set();
  let last=previous?.last??0;
  if(report==null)issues.add('unavailable');
  else {
    const {heartbeat,status,mode,halts,recent}=report;
    const hb=time(heartbeat);
    if(!Number.isFinite(hb))issues.add('invalid');
    else if(hb>now||hb<last)issues.add('clock');
    else last=hb;
    if(Number.isFinite(hb)&&now-hb>=20*minute)issues.add('stale');
    if(mode!=='paper')issues.add('mode');
    if(status!=='観測のみ' || (Array.isArray(halts)&&halts.length))issues.add('halt');
    const event=recent?.[0];
    if(!Array.isArray(halts)||!Array.isArray(recent)||!Number.isFinite(time(event?.t))||
      typeof event?.msg!=='string'||!['info','alert','stop'].includes(event?.kind)||
      !['停止中','観測のみ'].includes(status))issues.add('invalid');
    if(time(event?.t)>now)issues.add('clock');
    if(event?.kind==='stop')issues.add('halt');
    if(event?.kind==='alert')issues.add('recovering');
    if(event?.msg==='満期後の市場切替遅延'||halts?.[0]?.reason==='満期後の市場切替遅延')issues.add('market');
    if((extended||Object.hasOwn(report,'ordersEnabled'))&&report.ordersEnabled!==false)issues.add('gate');
    if(extended){
      const expiry=time(report.expiresAt),since=time(report.switchedAt),saved=time(report.backupAt);
      if(!Number.isSafeInteger(report.marketId)||report.marketId<=0||!(since<=now&&since<expiry)||
        expiry>now+1440*minute||!(saved<=now)||!Number.isSafeInteger(backupDue)||backupDue<=0||backupDue>now)issues.add('extended');
      if(now>expiry+10*minute)issues.add('market');
      if(saved<backupDue)issues.add('backup');
    }
  }
  const old=previous?.active??[];
  // Never clear a previous incident on an unreadable, stale or otherwise unhealthy sample.
  const active=issues.size?[...new Set([...old,...issues])].sort():[];
  const added=active.filter(k=>!old.includes(k));
  const count=Array.isArray(report?.halts)?report.halts.length:0;
  const haltCount=active.length?Math.max(count,previous?.haltCount??0):0;
  if(count>(previous?.haltCount??0)&&!added.includes('halt'))added.push('halt');
  const event=added.length?{at:jst(now),kind:'異常',types:added.map(k=>labels[k])}:
    !active.length&&old.length?{at:jst(now),kind:'復旧',types:old.map(k=>labels[k])}:null;
  return {state:{at:now,last,active,extended,haltCount},event};
}

// The injected reader has no path parameter. Publish only the completed poll time.
export function poll(readText,options){
  let report=null;
  try{
    const parsed=JSON.parse(readText());
    if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))report=parsed;
  }catch{/* Never forward exception details. */}
  const {state,event}=check({...options,report});
  return {privateState:state,privateNotice:event,publicRecord:{at:jst(state.at)}};
}
