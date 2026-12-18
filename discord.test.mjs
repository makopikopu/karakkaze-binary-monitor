import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {run} from './discord-test.mjs';

const token='FAKE_SECRET_ONLY_FOR_OFFLINE_TESTS_0000';
const id='123456789012345678';
const url='https://discord.com/api/webhooks/'+id+'/'+token;
const env={
  GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REF:'refs/heads/main',
  GITHUB_ACTOR:'makopikopu',GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_ID:'12345678',
  GITHUB_REPOSITORY:'makopikopu/karakkaze-binary-monitor',
  TEST_SCENARIO:'異常',DISCORD_WEBHOOK_BINARY_ALERT:url
};
const ok={status:200,json:async()=>({id:'111111111111111111',webhook_id:id})};
const rate=(seconds,header)=>({status:429,headers:{get:()=>header},json:async()=>({retry_after:seconds})});
async function simulate(series,patch={}){
  const logs=[],calls=[],waits=[],timeouts=[];
  const result=await run({...env,...patch},{
    clock:()=>Date.parse('2026-12-18T15:00:00Z'),
    pause:async ms=>{waits.push(ms);},
    timeout:ms=>{timeouts.push(ms);return new AbortController().signal;},
    request:async (dest,options)=>{
      const v=series[calls.length];
      calls.push({dest,...options});
      if(v instanceof Error)throw v;
      return typeof v==='number'?{status:v}:v;
    }
  },code=>logs.push(code));
  assert.equal(logs.length,1);
  assert.match(logs[0],/^DISCORD_(OK|FAIL_[A-Z]+)$/);
  assert.equal(result,logs[0]==='DISCORD_OK'?0:1);
  assert.equal(timeouts.length,calls.length);
  for(const ms of timeouts)assert.equal(ms,10000);
  return {code:logs[0],calls,waits};
}
for(const kind of ['異常','復旧'])test(kind+' の本文と送信先',async()=>{
  const {calls,code}=await simulate([ok],{TEST_SCENARIO:kind});
  assert.equal(code,'DISCORD_OK');assert.equal(calls.length,1);
  const c=calls[0],b=JSON.parse(c.body);
  assert.equal(c.dest,url+'?wait=true');assert.equal(c.method,'POST');
  assert.equal(c.redirect,'manual');assert.deepEqual(b.allowed_mentions,{parse:[]});
  assert.deepEqual(Object.keys(b),['content','allowed_mentions']);
  assert(b.content.startsWith('【試験】')&&b.content.includes(kind)&&b.content.length<=2000);
  assert.match(b.content,/2026-12-19 00:00:00 JST/);
  assert.doesNotMatch(b.content,/FAKE|@|webhooks|123456789012345678/);
});
for(const [name,patch] of Object.entries({
  branch:{GITHUB_REF:'refs/heads/dev'},actor:{GITHUB_ACTOR:'other'},
  rerun:{GITHUB_RUN_ATTEMPT:'2'},fork:{GITHUB_REPOSITORY:'x/y'},
  event:{GITHUB_EVENT_NAME:'pull_request'},input:{TEST_SCENARIO:'@everyone'},
  run:{GITHUB_RUN_ID:'1/../../x'}
}))test(name+' を拒否',async()=>assert.equal((await simulate([ok],patch)).calls.length,0));
test('偽URL・欠落・クエリ・認証情報・別ホストを拒否',async()=>{
  for(const v of [undefined,'',url+'?x',url+'#',url+'\n',url+'/more',
    url.replace('https','http'),url.replace('.com','.com.evil.test'),
    url.replace('.com','.com@evil.test'),url.replace('.com','.com:443'),
    url.replace(id,'../x'),url.replace(token,'FAKE'),url.replace(token,'%2f'+token)]){
    const r=await simulate([ok],{DISCORD_WEBHOOK_BINARY_ALERT:v});
    assert.equal(r.calls.length,0);assert.equal(r.code,'DISCORD_FAIL_CONFIG');
  }
});
for(const status of [204,301,307,400,401,403,404,408,422])test('再送禁止 '+status,async()=>{
  const r=await simulate([status,ok]);assert.equal(r.calls.length,1);assert.equal(r.code,'DISCORD_FAIL_HTTP');
});
test('投稿確認のない成功応答を拒否',async()=>{
  for(const json of [async()=>({}),async()=>({id,webhook_id:'other'}),async()=>{throw new SyntaxError(url);}]){
    const r=await simulate([{status:200,json}]);assert.equal(r.code,'DISCORD_FAIL_UNCONFIRMED');
  }
});
test('通信障害と5xx、再送は同一本文とID',async()=>{
  const r=await simulate([new TypeError(url),500,503,ok]);
  assert.equal(r.code,'DISCORD_OK');assert.deepEqual(r.waits,[2000,5000,10000]);
  assert.equal(new Set(r.calls.map(c=>c.body)).size,1);assert.match(r.calls[0].body,/ID：B-/);
});
for(const [reason,item] of [['TIMEOUT',new DOMException(url,'TimeoutError')],['NETWORK',new TypeError(token)],['SERVER',502],['RATE',rate(1)]])
  test(reason+' は最大4回で失敗終了',async()=>{
    const r=await simulate(Array(5).fill(item));assert.equal(r.calls.length,4);
    assert.equal(r.code,'DISCORD_FAIL_'+reason);assert.deepEqual(r.waits,[2000,5000,10000]);
  });
test('429の小数秒とヘッダーの長い方を尊重',async()=>{
  const r=await simulate([rate(3.125,'2'),rate(1,'8'),ok]);
  assert.deepEqual(r.waits,[3125,8000]);assert.equal(r.code,'DISCORD_OK');
});
test('待ち時間不明または上限超過は早期再送しない',async()=>{
  for(const s of [undefined,-1,151])assert.equal((await simulate([rate(s),ok])).calls.length,1);
});
test('内部例外のURLを出力しない',async()=>{
  const logs=[];const result=await run(env,{clock:()=>{throw Error(url);}},x=>logs.push(x));
  assert.deepEqual(logs,['DISCORD_FAIL_INTERNAL']);assert.equal(result,1);
});
test('ワークフローの起動条件、環境、権限、秘密の範囲、固定SHA',()=>{
  const y=readFileSync(new URL('./.github/workflows/discord-test.yml',import.meta.url),'utf8').replaceAll('\r','');
  assert.match(y,/^on:\n  workflow_dispatch:\n    inputs:/m);
  assert.doesNotMatch(y,/pull_request|schedule|write-all|npm |MONITOR_ENABLED|NOTICE_WRITE|STATE_READ/);
  assert.match(y,/permissions:\n  contents: read\nconcurrency:/);
  assert.match(y,/environment: monitor-main/);assert.match(y,/refs\/heads\/main/);
  assert.match(y,/cancel-in-progress: false/);
  assert.equal(y.match(/uses: actions\/[\w-]+@[a-f0-9]{40}$/gm)?.length,2);
  assert.equal(y.match(/secrets\./g)?.length,1);
  assert(!y.split('- name: Send one test')[0].includes('secrets.'));
  assert.match(y,/secrets\.DISCORD_WEBHOOK_BINARY_ALERT/);
});

test('実際のAbortSignalで応答待ちを中断し、例外本文を隠す',async()=>{
  const logs=[];let count=0;
  const rc=await run(env,{
    timeout:ms=>{assert.equal(ms,10000);return AbortSignal.timeout(5);},
    pause:async()=>{},
    request:async(_url,{signal})=>new Promise((resolve,reject)=>{
      count++;
      const timer=setTimeout(()=>resolve(ok),1000);
      signal.addEventListener('abort',()=>{clearTimeout(timer);reject(Error(url));},{once:true});
    })
  },x=>logs.push(x));
  assert.deepEqual(logs,['DISCORD_FAIL_TIMEOUT']);assert.equal(count,4);assert.equal(rc,1);
});
test('Discordのエラー本文を出力しない',async()=>{
  const r=await simulate([{status:403,json:async()=>({message:url})}]);
  assert.equal(r.code,'DISCORD_FAIL_HTTP');
});
