import test from 'node:test';
import assert from 'node:assert/strict';
import {check,jst} from './monitor.mjs';
const now=Date.parse('2026-12-17T13:00:00+09:00'),m=60000;
const ok={status:'観測のみ',mode:'paper',heartbeat:jst(now),halts:[],recent:[{t:jst(now),kind:'info',msg:'観測中'}]};
const run=(patch={},opts={})=>check({report:{...ok,...patch},now,...opts});
const stopped={...ok,status:'停止中',halts:[{reason:'停止',at:jst(now)}]};
const ext={ordersEnabled:false,marketId:13,expiresAt:jst(now+600*m),switchedAt:jst(now-60*m),backupAt:jst(now-360*m)};
const conf={extended:true,backupDue:now-540*m};
for(const [title,patch,want] of [
 ['正常',{},[]],['19分59秒',{heartbeat:jst(now-20*m+1000)},[]],
 ['20分',{heartbeat:jst(now-20*m)},['stale']],['未来',{heartbeat:jst(now+1000)},['clock']],
 ['2月30日',{heartbeat:'2026-02-30T12:00:00+09:00'},['invalid']],
 ['時差指定なし',{heartbeat:'2026-12-17T13:00:00'},['invalid']],
 ['欠落',{heartbeat:null},['invalid']],['停止',stopped,['halt']],
 ['停止履歴だけ',{halts:[{}]},['halt']],['モード変更',{mode:'testnet'},['mode']],
 ['不正形式',{halts:null},['invalid']],['復旧中',{recent:[{...ok.recent[0],kind:'alert'}]},['recovering']],
 ['切替警告',{...stopped,halts:[{reason:'満期後の市場切替遅延'}]},['halt','market']],
 ['発注可能の明示',{ordersEnabled:true},['gate']],['記録なし',{recent:[]},['invalid']]
])test(title,()=>assert.deepEqual(run(patch).state.active,want));
for(const [title,patch,want] of [
 ['追加正常',{},[]],['10分境界',{expiresAt:jst(now-10*m)},[]],
 ['切替遅延',{expiresAt:jst(now-10*m-1000)},['market']],
 ['バックアップ期限切れ',{backupAt:jst(conf.backupDue-1000)},['backup']],
 ['バックアップ期限一致',{backupAt:jst(conf.backupDue)},[]],
 ['発注禁止不明',{ordersEnabled:undefined},['gate']],['追加欠落',{marketId:null},['extended']],
 ['バックアップ未来',{backupAt:jst(now+1000)},['extended']]
])test(title,()=>assert.deepEqual(run({...ext,...patch},conf).state.active,want));
test('再起動、重複抑止、取得失敗、復旧',()=>{
 let previous=null;
 const events=[ok,stopped,stopped,null,null,ok,ok].map((report,i)=>{
   const r=check({report,now:now+i*m,previous});
   previous=JSON.parse(JSON.stringify(r.state));
   if(i===3)assert.deepEqual(previous.active,['halt','unavailable']);
   return r.event?.kind??null;
 });
 assert.deepEqual(events,[null,'異常',null,'異常',null,'復旧',null]);
});
test('非公開情報を出さない',()=>{
 const s='sentinel-value';
 const r=run({ ...stopped,token:s,equity:s,halts:[{reason:s}],recent:[{...ok.recent[0],msg:s}]});
 assert(!JSON.stringify(r).includes(s));
 assert.deepEqual(r.event,{at:'2026-12-17T13:00:00+09:00',kind:'異常',types:['停止検知']});
});
test('時刻逆行',()=>assert.deepEqual(run({heartbeat:jst(now-m)},{previous:run().state,now:now+m}).state.active,['clock']));
test('重複実行時刻を拒否',()=>assert.throws(()=>run({},{previous:run().state})));
test('初回取得失敗',()=>assert.deepEqual(check({report:null,now}).state.active,['unavailable']));
test('発注禁止の文字列は拒否',()=>assert.deepEqual(run({ordersEnabled:'false'}).state.active,['gate']));
test('通信不能のまま復旧しない',()=>{
 const previous=run(stopped).state;
 assert.notEqual(check({report:null,now:now+m,previous}).event?.kind,'復旧');
});
test('許可なしで実行',()=>{assert(!process.permission.has('net'));assert(!process.permission.has('fs.write'));assert(!process.permission.has('child'));});

test('部分報告は正常扱いしない',()=>assert.deepEqual(check({report:{status:'停止中',halts:[]},now}).state.active,['halt','invalid','mode']));
test('5分間隔で1日停止、1日復旧',()=>{
 let previous=null;const alerts=[];
 for(let i=0;i<576;i++){
   const t=now+i*5*m;
   const {state,event}=check({report:{...ok,heartbeat:jst(i<288?now:t)},now:t,previous});
   previous=state;
   if(event)alerts.push([i,event.kind]);
 }
 assert.deepEqual(alerts,[[4,'異常'],[288,'復旧']]);
});

import {poll} from './monitor.mjs';
import {readFileSync} from 'node:fs';
const goodFile=()=>readFileSync(new URL('./sample.json',import.meta.url),'utf8');
const badFile=()=>readFileSync(new URL('./broken.json',import.meta.url),'utf8');
const missing=()=>readFileSync(new URL('./missing.json',import.meta.url),'utf8');
for(const [name,reader] of [['破損',badFile],['不存在',missing],['拒否',()=>{throw Error('EACCES sentinel-value')}],['空',()=> ''],['不正構造',()=> '[]']]){
  test(name+'→継続→復旧',()=>{
    const first=poll(reader,{now});
    assert.deepEqual(first.privateNotice.types,['状態取得不能']);
    const next=poll(reader,{now:now+m,previous:first.privateState});
    assert.equal(next.privateNotice,null);
    assert.equal(poll(goodFile,{now:now+2*m,previous:next.privateState}).privateNotice.kind,'復旧');
    assert(!JSON.stringify(first).includes('sentinel-value'));
  });
}
test('実ファイルの時刻を19分、21分へ',()=>{
  const a=poll(goodFile,{now:now+19*m});
  assert.equal(a.privateNotice,null);
  const b=poll(goodFile,{now:now+21*m,previous:a.privateState});
  assert.deepEqual(b.privateNotice.types,['生存確認20分以上停滞']);
});
test('停止記録 0 1 2 2 0 0',()=>{
  let previous=null;
  assert.deepEqual([0,1,2,2,0,0].map((n,i)=>{
    const x=poll(()=>JSON.stringify({...ok,halts:Array(n).fill({reason:'sentinel-value'})}),{now:now+i*m,previous});
    previous=x.privateState;return x.privateNotice?.kind??null;
  }),[null,'異常','異常',null,'復旧',null]);
});
test('公開記録は正常、異常、読取不能とも時刻だけ',()=>{
  for(const r of [goodFile,missing,()=>JSON.stringify({...stopped,equity:90001,marketId:55555,secret:'sentinel-value'})]){
    assert.deepEqual(poll(r,{now}).publicRecord,{at:jst(now)});
  }
});
test('判定モジュールに外部依存・実行・書込・通信・注文や解除操作なし',()=>{
  const source=readFileSync(new URL('./monitor.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(source,/\b(import|require|fetch|process|globalThis|eval|Function|WebSocket|console|writeFile|exec|spawn|sign|placeOrder|unlock|resume)\b/);
  assert.deepEqual(Object.keys(poll(goodFile,{now})),['privateState','privateNotice','publicRecord']);
});
