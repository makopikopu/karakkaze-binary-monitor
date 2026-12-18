import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';

const repo='makopikopu/karakkaze-binary-monitor';
const hook=/^https:\/\/discord\.com\/api\/webhooks\/([1-9]\d{16,19})\/[A-Za-z0-9_-]{32,200}$/;
const delays=[2000,5000,10000];
const fail=code=>'DISCORD_FAIL_'+code;

function payload(kind,run,now){
  const time=new Date(now+9*3600000).toISOString().slice(0,19).replace('T',' ');
  const id='B-'+BigInt(run).toString(36).toUpperCase()+(kind==='異常'?'-A':'-B');
  return JSON.stringify({
    content:[
      '【試験】🧪 '+(kind==='異常'?'🚨 異常':'✅ 復旧')+'｜バイナリー部門',
      '発生：'+time+' JST',
      '内容：'+kind+'通知の到達試験です。',
      'ID：'+id,
      '確認先：<https://github.com/'+repo+'/actions/runs/'+run+'>'
    ].join('\n'),
    allowed_mentions:{parse:[]}
  });
}

async function retryDelay(response){
  const header=response.headers?.get('retry-after');
  const data=await response.json().catch(()=>null);
  const values=[header,data?.retry_after].filter(v=>
    (typeof v==='number'||typeof v==='string')&&/^\d+(\.\d+)?$/.test(String(v)));
  return values.length?Math.ceil(1000*Math.max(...values.map(Number))):Infinity;
}

async function send(env,{request=fetch,pause=sleep,clock=Date.now,timeout=ms=>AbortSignal.timeout(ms)}={}){
  if(env.GITHUB_ACTIONS!=='true'||env.GITHUB_EVENT_NAME!=='workflow_dispatch'||
     env.GITHUB_REPOSITORY!==repo||env.GITHUB_REF!=='refs/heads/main'||
     env.GITHUB_ACTOR!=='makopikopu'||env.GITHUB_RUN_ATTEMPT!=='1')return fail('CONTEXT');
  const {TEST_SCENARIO:kind,GITHUB_RUN_ID:run,DISCORD_WEBHOOK_BINARY_ALERT:url}=env;
  if(!['異常','復旧'].includes(kind)||typeof run!=='string'||!/^[1-9]\d{0,19}$/.test(run))return fail('INPUT');
  const match=typeof url==='string'&&hook.exec(url);
  if(!match)return fail('CONFIG');
  const body=payload(kind,run,clock());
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

// Never print input, exceptions, response bodies, or the request URL.
export async function run(env,options,log){
  let code;
  try{code=await send(env,options);}catch{code=fail('INTERNAL');}
  log(code);
  return code==='DISCORD_OK'?0:1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  process.exitCode=await run(process.env,{},code=>console.log(code));
}
