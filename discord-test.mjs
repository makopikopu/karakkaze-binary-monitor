import {pathToFileURL} from 'node:url';
import {post} from './transport.mjs';

const repo='makopikopu/karakkaze-binary-monitor';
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

async function send(env,options={}){
  if(env.GITHUB_ACTIONS!=='true'||env.GITHUB_EVENT_NAME!=='workflow_dispatch'||
     env.GITHUB_REPOSITORY!==repo||env.GITHUB_REF!=='refs/heads/main'||
     env.GITHUB_ACTOR!=='makopikopu'||env.GITHUB_RUN_ATTEMPT!=='1')return fail('CONTEXT');
  const {TEST_SCENARIO:kind,GITHUB_RUN_ID:run,DISCORD_WEBHOOK_BINARY_ALERT:url}=env;
  if(!['異常','復旧'].includes(kind)||typeof run!=='string'||!/^[1-9]\d{0,19}$/.test(run))return fail('INPUT');
  return post(url,payload(kind,run,(options.clock??Date.now)()),options);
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
