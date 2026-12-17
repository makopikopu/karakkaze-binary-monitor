import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {client,deliver,readReport} from './dispatch.mjs';
import {jst} from './monitor.mjs';
const now=Date.parse('2026-12-17T13:00:00+09:00');
const good=()=>readFileSync(new URL('./sample.json',import.meta.url),'utf8');
const bad=()=>{throw Error('secret-test');};
const meta={private:true,full_name:'makopikopu/karakkaze-binary-state'};
function fixture(){
  const f={issue:{state:'open',title:'binary-monitor-v1',body:'binary-monitor-v1'},comments:[],meta};
  f.api=async(path,method='GET',data)=>{
    if(path==='')return f.meta;
    if(path==='/issues/7'){
      if(method==='PATCH'){
        if(f.failSave)throw Error('unavailable');
        f.issue.body=data.body;
      }
      return {...f.issue};
    }
    if(path.startsWith('/issues/7/comments?'))return f.comments;
    assert.equal(path,'/issues/7/comments');
    assert.equal(method,'POST');
    if(f.offline)throw Error('down');
    f.comments.push({...data,user:{login:'makopikopu'}});
    if(f.lost)throw Error('lost');
    return data;
  };
  f.run=(read=good,n=0)=>deliver(f.api,'7',read,now+n*60000);
  return f;
}
test('隔離実行',()=>{for(const k of ['net','child','fs.write'])assert.equal(process.permission.has(k),false);});
test('公開リポジトリには書かない',async()=>{
  const f=fixture();f.meta={...meta,private:false};await assert.rejects(f.run(bad));assert.equal(f.comments.length,0);
});
test('専用Issue以外は拒否',async()=>{
  for(const patch of [{state:'closed'},{pull_request:{}},{body:'broken'},{title:'other'}]){
    const f=fixture();Object.assign(f.issue,patch);await assert.rejects(f.run(bad));assert.equal(f.comments.length,0);
  }
});
test('パス注入を拒否',async()=>assert.rejects(deliver(fixture().api,'7/../8',good,now)));
test('判定結果だけを保存、公開出力は時刻だけ',async()=>{
  const f=fixture();assert.equal(await f.run(()=>JSON.stringify({...JSON.parse(good()),secret:'hidden',equity:912345})),jst(now));
  assert.doesNotMatch(f.issue.body,/hidden|912345|equity|recent/);assert.equal(f.comments.length,0);
});
test('同時刻再実行、異常継続、復旧',async()=>{
  const f=fixture();await f.run(bad);await f.run(bad);await f.run(bad,1);await f.run(good,2);await f.run(good,3);
  assert.equal(f.comments.length,2);assert.match(f.comments[1].body,/復旧/);
  assert.doesNotMatch(JSON.stringify(f),/secret-test/);
});
test('送信前の保存失敗では先に送らない',async()=>{
  const f=fixture();f.failSave=true;await assert.rejects(f.run(bad));assert.equal(f.comments.length,0);
  f.failSave=false;await f.run(bad,1);assert.equal(f.comments.length,1);
});
test('送信失敗直後に復旧しても異常が先',async()=>{
  const f=fixture();f.offline=true;await assert.rejects(f.run(bad));assert.match(f.issue.body,/状態取得不能/);
  f.offline=false;await f.run(good,1);assert.equal(f.comments.length,2);
  assert.match(f.comments[0].body,/異常/);assert.match(f.comments[1].body,/復旧/);
});
test('送信成功後の応答消失',async()=>{
  const f=fixture();f.lost=true;await assert.rejects(f.run(bad));f.lost=false;await f.run(bad,1);
  assert.equal(f.comments.length,1);assert.match(f.issue.body,/"queue":\[\]/);
});
test('改変された通知内容は送らない',async()=>{
  const f=fixture();f.offline=true;await assert.rejects(f.run(bad));f.offline=false;
  f.issue.body=f.issue.body.replace('状態取得不能','@other');await assert.rejects(f.run(good,1));
  assert.equal(f.comments.length,0);
});
test('読み取り先は固定、リダイレクト禁止',async()=>{
  const api=client('dummy',async(url,opts)=>{
    assert.equal(opts.redirect,'error');assert.equal(opts.method,'GET');
    assert.equal(url.includes('dummy'),false);
    const root='https://api.github.com/repos/'+meta.full_name;
    if(url===root)return {ok:true,json:()=>meta};
    assert.equal(url,root+'/contents/safety_state.json?ref=bot-state');
    return {ok:true,json:()=>({encoding:'base64',content:Buffer.from(good()).toString('base64')})};
  });
  assert.equal(await readReport(api),good());
});
test('HTTPエラー本文を返さない',async()=>{
  await assert.rejects(client('dummy',async()=>({ok:false,body:'secret-test'}))(''),{message:'check failed'});
});
test('起動条件、並列禁止、鍵の分離',()=>{
  const y=readFileSync(new URL('./.github/workflows/monitor.yml',import.meta.url),'utf8').replaceAll('\r','');
  assert.match(y,/on:\n  workflow_dispatch:\npermissions:\n  contents: read/);
  assert.match(y,/group: binary-monitor\n  cancel-in-progress: false/);
  assert.doesNotMatch(y,/schedule|pull_request|MONITOR_DISPATCH|write-all|upload-artifact/);
  assert.deepEqual(y.match(/secrets\.\w+/g),['secrets.STATE_READ','secrets.NOTICE_WRITE']);
  const [a,b]=y.split('- name: Check');
  assert.doesNotMatch(a,/NOTICE_WRITE/);assert.doesNotMatch(b,/STATE_READ/);
});

test('一時的な保存障害から同じ実行内で回復',async()=>{
  const f=fixture();let calls=0;
  const flaky=async(...args)=>{
    if(args[1]==='PATCH'&&calls++===0)throw Error('hidden');
    return f.api(...args);
  };
  await deliver(flaky,'7',bad,now);
  assert.equal(f.comments.length,1);assert.equal(calls,3);
});
test('通知確定の保存失敗後もコメントを重複させない',async()=>{
  const f=fixture();
  const flaky=async(...args)=>{
    if(args[1]==='PATCH'&&f.comments.length)throw Error('hidden');
    return f.api(...args);
  };
  await assert.rejects(deliver(flaky,'7',bad,now));
  await f.run(bad,1);assert.equal(f.comments.length,1);
});

test('監視ジョブは専用環境とmainと明示的な有効化を要求',()=>{
  const y=readFileSync(new URL('./.github/workflows/monitor.yml',import.meta.url),'utf8').replaceAll('\r','');
  assert.match(y,/^jobs:\n  check:\n    environment: monitor-main\n    if: github\.repository == 'makopikopu\/karakkaze-binary-monitor' && github\.ref == 'refs\/heads\/main' && vars\.MONITOR_ENABLED == 'true'$/m);
  assert.equal(y.match(/^    environment:/gm)?.length,1);
  assert.equal(y.match(/^  [\w-]+:$/gm)?.filter(line=>line!=='  workflow_dispatch:').length,1);
});
