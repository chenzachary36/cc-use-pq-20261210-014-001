import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { application } from '../station/server.js';
import { members as rosterView,desk } from '../station/views.js';
import { overview } from '../station/report.js';
import { reconciliation } from '../station/audit.js';
import { scenario } from './fixture.js';

test('预约生成同号稳定成员名册，岗位列表带成员计数且首屏不载详情',() => {
  const session=scenario();
  const id=session.reserve('ridge','early',6);
  const data=rosterView(session.state(),id);
  assert.deepEqual(data.members.map(member => member.id),
    ['M1','M2','M3','M4','M5','M6']);
  assert.ok(data.members.every(member => member.state === 'held' && member.status === '保有席位'));
  assert.deepEqual(data.counts,{ total:6,held:6,inside:0,returned:0,cancelled:0,expired:0 });
  assert.equal(data.returnStage,'none');
  const entry=desk(session.state(),'entry');
  assert.equal(entry.eligible[0].counts.held,6);
  assert.equal(entry.eligible[0].phase,'held');
  assert.equal(desk(session.state(),'return').eligible.length,0);
});

test('分批放行只改变选中成员，重复放行同一人被成员状态闸门拒绝',() => {
  const session=scenario();
  const id=session.reserve('ridge','early',6);
  session.admitMembers(id,['M1','M2'],510);
  let state=session.state();
  let data=rosterView(state,id);
  assert.deepEqual(data.counts,{ total:6,held:4,inside:2,returned:0,cancelled:0,expired:0 });
  assert.equal(data.members[0].state,'inside');
  assert.equal(data.members[2].state,'held');
  assert.equal(state.groups[id].admitted,510);
  assert.equal(state.groups[id].phase,'inside');
  // 已在场的 M1 不能被第二次放行，即使容量充足。
  session.reject('admit',{ id,station:'entry',members:['M1'],minute:511,note:'重复' },'member-state',409);
  // 已归还后再放行同样拒绝。
  session.returnMembers(id,['M1'],520);
  session.reject('admit',{ id,station:'entry',members:['M1'],minute:521,note:'归还后再放' },'member-state',409);
  session.reject('admit',{ id,station:'entry',members:['M9'],minute:521,note:'编号错误' },'member',404);
  // 未选择成员时旧版整团路径仍要求整团人数与 held 相位。
  session.reject('admit',{ id,station:'entry',people:6,minute:521,note:'混合后整团' },'phase',409);
  data=rosterView(session.state(),id);
  assert.deepEqual(data.counts,{ total:6,held:4,inside:1,returned:1,cancelled:0,expired:0 });
  assert.equal(data.returnStage,'partial');
});

test('一笔部分归还后两岗位都能看到同号团队，核对事件与成员事实一致',() => {
  const session=scenario();
  const id=session.reserve('fern','early',6);
  session.admitMembers(id,['M1','M2','M3'],480);
  session.returnMembers(id,['M1','M2'],525,'normal','两人分批回台');
  const state=session.state();
  const entry=desk(state,'entry');
  const back=desk(state,'return');
  assert.equal(entry.eligible.find(row => row.id === id).counts.held,3);
  assert.equal(back.eligible.find(row => row.id === id).counts.inside,1);
  const audit=reconciliation(state,'fern').routes[0];
  assert.equal(audit.stillInside,1);
  assert.equal(audit.running,1);
  assert.equal(audit.consistent,true);
  assert.deepEqual(audit.entries.map(row => [row.action,row.people,row.members]),
    [['admit',3,['M1','M2','M3']],['return',2,['M1','M2']]]);
  assert.deepEqual(audit.partialGroups,[{ id,returned:2,inside:1,held:3 }]);
  const report=overview(state).routes.find(row => row.id === 'fern');
  assert.equal(report.held,3);
  assert.equal(report.inside,1);
  assert.equal(report.returned,2);
});

test('晚到成员在有效期内仍可凭原预约核验，同行者归还不能代取消或代归还',() => {
  const session=scenario();
  const id=session.reserve('ridge','early',6);
  session.admitMembers(id,['M1','M2','M3'],510);
  session.returnMembers(id,['M1','M2'],540,'early','先行者提前折返');
  // M4、M5 在最晚放行 570 之前到场。
  session.admitMembers(id,['M4'],560);
  session.admitMembers(id,['M5'],570);
  // M6 超过最晚放行，窗口拒绝并在投影中计为过期未入场。
  session.reject('admit',{ id,station:'entry',members:['M6'],minute:571,note:'最晚之后到' },'window',409);
  session.tick(571);
  const data=rosterView(session.state(),id);
  assert.deepEqual(data.counts,{ total:6,held:0,inside:3,returned:2,cancelled:0,expired:1 });
  assert.equal(data.members[5].status,'过期未入场');
  assert.equal(data.returnStage,'partial');
  // 已有分批入离后，整团凭证取消不再可用；归还岗位不能替未到场的 M6 办归还。
  session.reject('cancel',{ id,proof:session.proof(id),minute:571 },'phase',409);
  session.reject('return',{ id,station:'return',members:['M6'],minute:571,reason:'normal',note:'代还' },'member-state',409);
  // 运营总览同时分得清部分归还与过期未入场。
  const totals=overview(session.state()).totals;
  assert.equal(totals.returned,2);
  assert.equal(totals.inside,3);
  assert.equal(totals.expired,1);
  assert.equal(totals.early,2);
});

test('容量按在途成员放行，他组释放容量不会导致同一成员重复放行',() => {
  const session=scenario();
  const big=session.reserve('ridge','early',6);
  const late=session.reserve('ridge','late',4);
  session.admitMembers(big,['M1','M2','M3','M4','M5','M6'],510);
  // 早场六人仍在途时，晚场四人不能放行（8 人容量）。
  session.tick(720);
  session.reject('admit',{ id:late,station:'entry',members:['M1','M2','M3','M4'],minute:720,note:'晚场到场' },'capacity',409);
  // 早场全员分批归还，容量释放。
  session.returnMembers(big,['M1','M2','M3'],721);
  session.returnMembers(big,['M4','M5','M6'],722);
  assert.equal(desk(session.state(),'return').eligible.some(row => row.id === big),false);
  // 释放的容量允许晚场放行，但 big 的 M1 已是归还状态，不能借容量再放一次。
  session.admitMembers(late,['M1','M2','M3','M4'],723);
  session.reject('admit',{ id:big,station:'entry',members:['M1'],minute:723,note:'借容量重复' },'member-state',409);
  const audit=reconciliation(session.state(),'ridge').routes[0];
  assert.equal(audit.stillInside,4);
  assert.equal(audit.running,4);
  assert.equal(audit.consistent,true);
});

test('分批超时归还按每笔原据记录，冻结版本保留当时成员事实',() => {
  const session=scenario();
  const id=session.reserve('ridge','early',4);
  session.admitMembers(id,['M1','M2','M3','M4'],510);
  const frozen=session.state();
  session.returnMembers(id,['M1','M2'],700,'early','第一批超时');
  session.returnMembers(id,['M3','M4'],701,'normal','第二批超时');
  const current=reconciliation(session.state(),'ridge').routes[0];
  assert.deepEqual(current.returnedLate,[
    { id,people:2,delay:40 },{ id,people:2,delay:41 },
  ]);
  const frozenRoster=rosterView(frozen,id);
  assert.deepEqual(frozenRoster.counts,{ total:4,held:0,inside:4,returned:0,cancelled:0,expired:0 });
  const liveRoster=rosterView(session.state(),id);
  assert.deepEqual(liveRoster.counts,{ total:4,held:0,inside:0,returned:4,cancelled:0,expired:0 });
  assert.equal(liveRoster.returnStage,'full');
});

test('HTTP 成员流程：懒详情、旧版次碰撞、重复放行与同键重试',async t => {
  const root=await mkdtemp(join(tmpdir(),'trail-members-http-'));
  t.after(async () => { await rm(root,{ recursive:true,force:true }); });
  const app=application(root);
  await new Promise((resolve,reject) => { app.once('error',reject); app.listen(0,'127.0.0.1',resolve); });
  t.after(async () => { await new Promise(resolve => app.close(resolve)); });
  const base='http://127.0.0.1:'+app.address().port;
  const send=(path,options) => fetch(base+path,options);
  const post=(body,key) => send('/api/operate',{ method:'POST',
    headers:{ 'Content-Type':'application/json','X-Operation-Id':key },body:JSON.stringify(body) });
  const get=async path => (await send('/api/'+path)).json();

  const reserveResponse=await post({ action:'reserve',route:'grove',slot:'early',people:6,youngest:5,
    contact:'HTTP 成员团',confirmed:true,minute:480,sequence:0,proof:'http-member-proof-001' },'http-member-op-reserve');
  assert.equal(reserveResponse.status,201);
  const reserve=await reserveResponse.json();
  assert.equal(reserve.id,'T0001');
  const roster=await get('members?id=T0001');
  assert.equal(roster.members.length,6);
  assert.equal(roster.counts.held,6);

  const admitResponse=await post({ action:'admit',id:'T0001',station:'entry',minute:490,sequence:1,
    note:'HTTP 首批',members:['M1','M2','M3'] },'http-member-op-admit');
  assert.equal(admitResponse.status,201);
  const admit=await admitResponse.json();
  assert.deepEqual(admit.members,['M1','M2','M3']);
  const partial=await post({ action:'return',id:'T0001',station:'return',minute:500,sequence:2,
    note:'HTTP 部分归还',reason:'normal',members:['M1','M2'] },'http-member-op-return');
  assert.equal(partial.status,201);
  const receipt=await partial.json();
  assert.equal(receipt.sequence,3);

  const after=await get('members?id=T0001');
  assert.deepEqual(after.counts,{ total:6,held:3,inside:1,returned:2,cancelled:0,expired:0 });

  // 晚到旧登记带着归还前版次 2 到达：stale，且不产生新事件。
  const stale=await post({ action:'admit',id:'T0001',station:'entry',minute:500,sequence:2,
    note:'旧登记',members:['M1'] },'http-member-op-stale');
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).code,'stale');
  // 新版次重复放行已归还成员：member-state。
  const dup=await post({ action:'admit',id:'T0001',station:'entry',minute:501,sequence:3,
    note:'重复',members:['M1'] },'http-member-op-dup');
  assert.equal(dup.status,409);
  assert.equal((await dup.json()).code,'member-state');
  // 同一笔部分归还回执丢失后用原键重试：200 且回执一致，计数不重复。
  const retry=await post({ action:'return',id:'T0001',station:'return',minute:500,sequence:2,
    note:'HTTP 部分归还',reason:'normal',members:['M1','M2'] },'http-member-op-return');
  assert.equal(retry.status,200);
  assert.deepEqual(await retry.json(),receipt);
  const evidence=await get('evidence?id=T0001&size=20');
  assert.deepEqual(evidence.rows.map(row => [row.sequence,row.action,row.members]),[
    [1,'reserve',['M1','M2','M3','M4','M5','M6']],
    [2,'admit',['M1','M2','M3']],
    [3,'return',['M1','M2']],
  ]);
  const frozen=await get('members?id=T0001&version=2');
  assert.deepEqual(frozen.counts,{ total:6,held:3,inside:3,returned:0,cancelled:0,expired:0 });
});
