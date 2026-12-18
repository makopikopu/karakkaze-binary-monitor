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
  assert.deepEqual(y.match(/secrets\.\w+/g),['secrets.STATE_READ','secrets.NOTICE_WRITE',
    'secrets.DISCORD_WEBHOOK_BINARY_ALERT','secrets.NOTICE_WRITE']);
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


import {prepare,acknowledge} from './dispatch.mjs';
import {render,notify} from './delivery.mjs';
const at=m=>now+m*60000;
const healthy=m=>()=>JSON.stringify({status:'観測のみ',mode:'paper',halts:[],
  heartbeat:jst(at(m)),recent:[{kind:'info',t:jst(at(m)),msg:'private'}]});
async function cycle(f,m,read=bad,ack=true){
  let items;
  await prepare(f.api,'7',read,at(m),v=>{items=v;});
  if(ack&&items.length)await acknowledge(f.api,'7',items.map(v=>render(v).id),at(m));
  return items;
}
const note=(time,kind='継続中')=>({at:'2026-12-18T'+time+':00+09:00',kind,types:['停止検知']});
for(const time of ['21:59','22:00','23:45','00:05','03:59','04:00']){
  test('日本時間 '+time+' の継続だけ夜間抑制',()=>{
    for(const kind of ['継続中','異常','復旧']){
      const msg=JSON.parse(render(note(time,kind)).body);
      assert.deepEqual(msg.allowed_mentions,{parse:[]});
      assert.equal(msg.flags,kind==='継続中'&&!['21:59','04:00'].includes(time)?4096:undefined);
    }
  });
}
test('異常、継続、復旧と次の正常',async()=>{
  const f=fixture();
  assert.deepEqual(await cycle(f,0,healthy(0)),[]);
  assert.equal((await cycle(f,1))[0].kind,'異常');
  assert.deepEqual(await cycle(f,60),[]);
  assert.equal((await cycle(f,61))[0].kind,'継続中');
  assert.deepEqual(await cycle(f,120),[]);
  assert.equal((await cycle(f,121))[0].kind,'継続中');
  assert.equal((await cycle(f,122,healthy(122)))[0].kind,'復旧');
  assert.deepEqual(await cycle(f,123,healthy(123)),[]);
  assert.equal(f.comments.length,4);
});
test('異常追加は即時、一部解消で復旧しない',async()=>{
  const f=fixture();
  await cycle(f,0);
  const halt=()=>healthy(1)().replace('観測のみ','停止中');
  assert.equal((await cycle(f,1,halt))[0].kind,'異常');
  assert.deepEqual(await cycle(f,2,halt),[]);
});
for(const why of ['壊れた記録','読取不能']){
  test(why+'でも警告し、正常復帰を推測しない',async()=>{
    const f=fixture();
    if(why==='読取不能')f.api=bad;
    else f.issue.body='private';
    let result;
    await assert.rejects(prepare(f.api,'7',healthy(0),now,(items,flag)=>{result={items,flag};}));
    assert.equal(result.flag,true);
    assert.equal(result.items[0].kind,'異常');
    assert.deepEqual(result.items[0].types,['監視記録異常']);
    assert.equal(f.comments.length,0);
  });
}
const hookId='11111111111111111';
const fake='https://discord.com/api/webhooks/'+hookId+'/'+'F'.repeat(36);
const ok={status:200,json:async()=>({id:hookId,webhook_id:hookId})};
test('再送時の本文、印とIDを固定',async()=>{
  const bodies=[],ids=[];
  assert.equal(await notify([note('03:59')],fake,id=>ids.push(id),{
    request:async(_,r)=>{bodies.push(r.body);return bodies.length===1?{status:503}:ok;},
    pause:async()=>{}
  }),'DISCORD_OK');
  assert.equal(bodies.length,2);
  assert.equal(bodies[0],bodies[1]);
  assert.equal(JSON.parse(bodies[1]).flags,4096);
  assert.equal(ids.length,1);
});
test('送信不能の間もIssueに復旧を記録、部分成功を確定',async()=>{
  const f=fixture(),ids=[];
  const first=await cycle(f,0,bad,false);
  const batch=await cycle(f,2,healthy(2),false);
  assert.equal(f.comments.length,2);
  assert.deepEqual(batch[0],first[0]);
  assert.equal(await notify(batch,fake,id=>ids.push(id),{
    request:async()=>ids.length?{status:403}:ok
  }),'DISCORD_FAIL_HTTP');
  assert.equal(ids.length,1);
  await acknowledge(f.api,'7',ids,at(3));
  assert.deepEqual(await cycle(f,4,healthy(4)),[batch[1]]);
});
test('誤った受領IDは拒否、翌朝も元のサイレント送信を維持',async()=>{
  const f=fixture();
  await cycle(f,0);
  const one=await cycle(f,899,bad,false);
  await assert.rejects(acknowledge(f.api,'7',['wrong'],at(900)));
  const two=await cycle(f,901);
  assert.deepEqual(one,two);
  assert.equal(JSON.parse(render(two[0]).body).flags,4096);
});
test('記録由来の任意文字は送らない',()=>{
  assert.throws(()=>render({...note('23:30'),types:['@everyone']}));
});
test('送信段のみにWebhookを割り当てる',()=>{
  const y=readFileSync(new URL('./.github/workflows/monitor.yml',import.meta.url),'utf8');
  const [before,rest]=y.split('- name: Notify');
  const [send,after]=rest.split('- name: Acknowledge');
  assert.doesNotMatch(before+after,/DISCORD_WEBHOOK/);
  assert.doesNotMatch(send,/NOTICE_WRITE|STATE_READ/);
  assert.match(send,/!cancelled\(\)/);
  assert.match(after,/!cancelled\(\)/);
});

test('未送信一覧の欠落を空と見なさず記録異常と現在の異常を通知',async()=>{
  const f=fixture();
  await cycle(f,0);
  f.issue.body=f.issue.body.replace('"pending":','"missing":');
  let result;
  await assert.rejects(prepare(f.api,'7',bad,at(1),items=>{result=items;}));
  assert.deepEqual(result[0].types,['監視記録異常','状態取得不能']);
});
test('コメント失敗でも保存済み通知を送信段へ渡す',async()=>{
  const f=fixture();
  f.offline=true;
  let batch;
  await assert.rejects(prepare(f.api,'7',bad,now,items=>{batch=items;}));
  await acknowledge(f.api,'7',batch.map(item=>render(item).id),now);
  f.offline=false;
  assert.deepEqual(await cycle(f,1),[]);
  assert.equal(f.comments.length,1);
});

import {firstSlot,enqueue} from './delivery.mjs';
const slot=(m,minutes,attempt='1')=>firstSlot(at(m),
  {GITHUB_RUN_ID:String(minutes.length),GITHUB_RUN_ATTEMPT:attempt},
  async()=>({ok:true,json:async()=>({workflow_runs:minutes.map((v,i)=>({
    id:i+1,run_number:i+1,created_at:new Date(at(v)).toISOString()
  }))})}));
async function outage(m,read,select){
  let output;
  await assert.rejects(prepare(bad,'7',read,at(m),items=>{output=items;},select));
  return output;
}
test('5分間隔で2時間の台帳障害は毎時1回だけ',async()=>{
  const minutes=[],events=[];
  for(let m=0;m<120;m+=5){
    minutes.push(m);
    events.push(...await outage(m,healthy(m),()=>slot(m,minutes)));
  }
  assert.deepEqual(events.map(v=>v.at),[jst(now),jst(at(60))]);
});
test('同じ時間帯の重複起動、再実行と遅れ',async()=>{
  assert.equal(await slot(2,[1,2]),false);
  assert.equal(await slot(1,[1],'2'),false);
  assert.equal(await slot(9,[9]),true);
  assert.equal(await slot(10,[10]),false);
  assert.equal(await slot(60,[59]),false);
});
test('同じ時間の記録異常は本文とIDが一致',async()=>{
  const one=await outage(1,healthy(1),()=>true);
  const two=await outage(8,healthy(8),()=>true);
  assert.deepEqual(render(one[0]),render(two[0]));
});
test('実行履歴も読めない場合は最初の5分だけ',async()=>{
  for(const m of [0,4,5,9,10,59])
    assert.equal(await firstSlot(at(m),{GITHUB_RUN_ATTEMPT:'1'},bad),m<5);
});
test('記録異常に別の異常が加わっても毎時1回',async()=>{
  const minutes=[],events=[];
  for(let m=540;m<660;m+=5){
    minutes.push(m);
    events.push(...await outage(m,m===540?healthy(m):bad,()=>slot(m,minutes)));
  }
  assert.deepEqual(events.map(v=>v.at),[jst(at(540)),jst(at(600))]);
  assert.deepEqual(events[1].types,['監視記録異常','状態取得不能']);
});
for(const [m,flags] of [[480,undefined],[540,4096],[660,4096],[840,4096],[900,undefined]]){
  test('台帳障害の送信設定 '+jst(at(m)),async()=>{
    for(const read of [healthy(m),bad]){
      const batch=await outage(m,read,()=>slot(m,[m]));
      const bodies=[];
      await notify(batch,fake,()=>{},{request:async(_,r)=>{bodies.push(JSON.parse(r.body));return ok;}});
      assert.equal(bodies.length,1);
      assert.equal(bodies[0].flags,flags);
    }
  });
}
test('台帳が正常なら夜間の状態取得不能と復旧は通常投稿',async()=>{
  const f=fixture();
  const events=[...await cycle(f,540,bad),...await cycle(f,545,healthy(545))];
  assert.deepEqual(events.map(v=>v.kind),['異常','復旧']);
  for(const event of events)assert.equal(Object.hasOwn(JSON.parse(render(event).body),'flags'),false);
});
test('長期障害で古い通知を集約し最新19件を維持',()=>{
  const db={state:{active:[]},pending:[],queue:[]};
  for(let m=0;m<1000;m++){
    enqueue(db,{kind:m%2?'復旧':'異常',at:jst(at(m)),types:['停止検知']},at(m));
    assert.ok(db.pending.length<=20&&db.queue.length<=20);
  }
  assert.equal(db.pending[0].count,981);
  assert.equal(db.pending[1].at,jst(at(981)));
  assert.equal(db.pending[19].at,jst(at(999)));
  assert.match(render(db.pending[0]).body,/981件/);
  assert.ok(JSON.stringify(db).length<64000);
});
test('要約を再読込・確定し残りを順番に送る',async()=>{
  const f=fixture();
  for(let m=0;m<22;m++)await cycle(f,m,m%2?healthy(m):bad,false);
  const batch=await cycle(f,22,healthy(22));
  assert.equal(batch[0].count,3);
  assert.equal(batch[1].at,jst(at(3)));
  assert.equal((await cycle(f,23,healthy(23)))[0].at,jst(at(5)));
});
