import {setTimeout as sleep} from 'node:timers/promises';

const hook=/^https:\/\/discord\.com\/api\/webhooks\/([1-9]\d{16,19})\/[A-Za-z0-9_-]{32,200}$/;
const delays=[2000,5000,10000];
const fail=code=>'DISCORD_FAIL_'+code;

async function retryDelay(response){
  const header=response.headers?.get('retry-after');
  const data=await response.json().catch(()=>null);
  const values=[header,data?.retry_after].filter(v=>
    (typeof v==='number'||typeof v==='string')&&/^\d+(\.\d+)?$/.test(String(v)));
  return values.length?Math.ceil(1000*Math.max(...values.map(Number))):Infinity;
}

export async function post(url,body,{request=fetch,pause=sleep,timeout=ms=>AbortSignal.timeout(ms)}={}){
  const match=typeof url==='string'&&hook.exec(url);
  if(!match)return fail('CONFIG');
  let budget=150000;
  for(let attempt=0;attempt<=delays.length;attempt++){
    let wait=delays[attempt]??0;
    let reason;
    const signal=timeout(10000);
    try{
      const r=await request(url+'?wait=true',{
        method:'POST',redirect:'manual',signal,headers:{'Content-Type':'application/json'},body
      });
      if(r.status===200){
        const msg=await r.json();
        if(typeof msg?.id!=='string'||!/^\d{17,20}$/.test(msg.id)||msg.webhook_id!==match[1])
          return fail('UNCONFIRMED');
        return 'DISCORD_OK';
      }
      if(r.status===429){
        reason='RATE';
        wait=Math.max(wait,await retryDelay(r));
      }else if(r.status>=500&&r.status<=599)reason='SERVER';
      else return fail('HTTP');
    }catch(error){
      if(signal.aborted||error?.name==='TimeoutError')reason='TIMEOUT';
      else if(error instanceof TypeError)reason='NETWORK';
      else return fail('UNCONFIRMED');
    }
    if(attempt===delays.length||wait>budget)return fail(reason);
    budget-=wait;
    await pause(wait);
  }
}
