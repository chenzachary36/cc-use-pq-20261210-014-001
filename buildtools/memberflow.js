import assert from 'node:assert/strict';
import { mkdirSync,mkdtempSync,readFileSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { application } from '../station/server.js';
import { instrument } from './profile.js';

// 任务要求的固定低速剖面：Chromium 冷开归还岗位 -> 选中预约团 ->
// 按需加载逐成员详情 -> 完成一笔部分归还 -> 原号页面核对轨迹。
// 记录脚本加载、数据请求与布局，并校验 18 KiB 首屏预算与懒加载边界。
const FIRST_SCREEN_BUDGET=18*1024;
const reportFile=resolve('var/member-return-profile.json');
const recordShot=resolve('var/member-return-record.png');
const returnDeskShot=resolve('var/member-return-desk.png');
const entryDeskShot=resolve('var/member-entry-desk.png');
mkdirSync(resolve('var'),{ recursive:true });

const buttonByName=(page,name) => page.getByRole('button',{ name,exact:true });
const heading=(page,name) => page.getByRole('heading',{ name,exact:true });
const ready=(page,version) => page.locator('[data-sequence="'+version+'"]').waitFor();

async function getJson(origin,path) {
  const response=await fetch(origin+'/api/'+path);
  const payload=await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.message),{ status:response.status,code:payload.code,details:payload.details });
  return payload;
}
async function postOperation(origin,body,key) {
  const response=await fetch(origin+'/api/operate',{
    method:'POST', headers:{ 'Content-Type':'application/json','X-Operation-Id':key },
    body:JSON.stringify(body),
  });
  return { status:response.status,json:await response.json() };
}
function rowState(desk,memberId) {
  return desk.locator('[data-member-row="'+memberId+'"] [data-member-state]').textContent();
}

async function seed(origin) {
  // 种子数据直接走真实 /api/operate 事务，保证剖面与现场路径一致。
  let sequence=0;
  const calls=[];
  async function operate(key,body) {
    const result=await postOperation(origin,{ sequence,...body },key);
    assert.equal(result.status,201,JSON.stringify(result.json));
    sequence=result.json.sequence;
    calls.push({ key,action:body.action,id:body.id ?? null,sequence });
    return result.json;
  }
  const first=await operate('profile-seed-reserve-T0001',{
    action:'reserve',route:'ridge',slot:'early',people:6,youngest:20,contact:'六人行核验团',
    confirmed:true,minute:420,proof:'member-profile-proof-0001',
  });
  assert.equal(first.id,'T0001');
  const second=await operate('profile-seed-reserve-T0002',{
    action:'reserve',route:'fern',slot:'early',people:6,youngest:12,contact:'溪谷备选团',
    confirmed:true,minute:420,proof:'member-profile-proof-0002',
  });
  assert.equal(second.id,'T0002');
  const admitted=await operate('profile-seed-admit-T0001-M123',{
    action:'admit',station:'entry',id:'T0001',minute:510,note:'首批三人到场，逐人核验',members:['M1','M2','M3'],
  });
  assert.deepEqual(admitted.members,['M1','M2','M3']);
  assert.equal(admitted.people,3);
  return { sequence,calls };
}

const checks=[];
function check(name,detail) { checks.push({ name,ok:true,detail }); }

const browser=await chromium.launch({ args:['--no-sandbox','--disable-dev-shm-usage'] });
const dbDir=mkdtempSync(join(tmpdir(),'trail-member-db-'));
mkdirSync(dbDir,{ recursive:true });
const dbFile=join(dbDir,'trail.sqlite');
const server=application(resolve('dist','split'),dbFile);
await new Promise(done => server.listen(0,'127.0.0.1',done));
const origin='http://127.0.0.1:'+server.address().port;
const seedInfo=await seed(origin);
const SEED_SEQUENCE=seedInfo.sequence;

// 与 README 验收一致的固定低速条件：390px 移动视口、80ms 延迟、240KB/s、3 倍 CPU。
const client=await instrument(browser,true);
const phaseNames=[];
try {
  phaseNames.push('归还岗位低速冷开');
  await client.step('归还岗位低速冷开',async page => {
    await page.goto(origin+'/return');
    await ready(page,SEED_SEQUENCE);
    await heading(page,'归还核验').waitFor();
    await page.getByRole('table',{ name:'待归还团队' }).getByRole('cell',{ name:'T0001',exact:true }).waitFor();
  },true);

  phaseNames.push('选中团队后才加载逐成员详情');
  await client.step('选中团队后才加载逐成员详情',async page => {
    await buttonByName(page,'办理 T0001').click();
    const desk=page.locator('[data-member-desk]');
    await desk.waitFor();
    await page.getByRole('table',{ name:'逐成员席位 · T0001' }).waitFor();
    await page.getByRole('checkbox',{ name:'选择成员 M1' }).waitFor();
    assert.equal(await rowState(desk,'M1'),'已放行');
    assert.equal(await rowState(desk,'M3'),'已放行');
    assert.equal(await rowState(desk,'M4'),'保有席位');
  });

  phaseNames.push('登记一笔 M1+M2 部分归还');
  await client.step('登记一笔 M1+M2 部分归还',async page => {
    const desk=page.locator('[data-member-desk]');
    await desk.getByRole('checkbox',{ name:'选择成员 M1' }).check();
    await desk.getByRole('checkbox',{ name:'选择成员 M2' }).check();
    await desk.getByLabel('办理分钟').fill('520');
    await desk.getByLabel('现场说明').fill('M1、M2 分批回到归还台，装备清点正常');
    await desk.getByLabel('归还情形').selectOption('normal');
    await desk.getByRole('button',{ name:'确认归还选中成员',exact:true }).click();
    await ready(page,SEED_SEQUENCE+1);
    await page.getByRole('status').filter({ hasText:'现场确认 · 第 '+(SEED_SEQUENCE+1)+' 版' }).waitFor();
  });

  phaseNames.push('重开团队核对部分归还结果');
  await client.step('重开团队核对部分归还结果',async page => {
    await buttonByName(page,'办理 T0001').click();
    const desk=page.locator('[data-member-desk]');
    await desk.waitFor();
    await page.getByRole('table',{ name:'逐成员席位 · T0001' }).waitFor();
    assert.equal(await rowState(desk,'M1'),'已归还');
    assert.equal(await rowState(desk,'M2'),'已归还');
    assert.equal(await rowState(desk,'M3'),'已放行');
    assert.equal(await rowState(desk,'M4'),'保有席位');
    await page.screenshot({ path:returnDeskShot,fullPage:true });
    check('界面部分归还状态',{ M1:'已归还',M2:'已归还',M3:'已放行',M4:'保有席位',screenshot:returnDeskShot });
  });

  phaseNames.push('原号页面复用逐成员时间线');
  await client.step('原号页面复用逐成员时间线',async page => {
    await page.goto(origin+'/record?id=T0001');
    await heading(page,'T0001 · 部分归还').waitFor();
    const roster=page.locator('[data-member-roster]');
    await roster.waitFor();
    await roster.getByRole('table',{ name:'逐成员席位 · T0001' }).waitFor();
    assert.equal(await rowState(roster,'M1'),'已归还');
    assert.equal(await rowState(roster,'M3'),'已放行');
    await page.screenshot({ path:recordShot,fullPage:true });
    check('原号页面复用同一席位组件',{ screenshot:recordShot });
  },true);

  phaseNames.push('入场台确认已在场成员不可重复放行');
  await client.step('入场台确认已在场成员不可重复放行',async page => {
    await page.goto(origin+'/entry');
    await ready(page,SEED_SEQUENCE+1);
    await buttonByName(page,'办理 T0001').click();
    const desk=page.locator('[data-member-desk]');
    await desk.waitFor();
    await desk.getByRole('button',{ name:'放行 M4' }).waitFor();
    assert.equal(await desk.locator('[data-member-row="M3"] button').count(),0);
    assert.equal(await desk.locator('[data-member-row="M1"] button').count(),0);
    await page.screenshot({ path:entryDeskShot,fullPage:true });
    check('入场台行内禁用已放行/已归还成员',{ M3:'已放行无放行按钮',M1:'已归还无放行按钮',screenshot:entryDeskShot });
  },true);

  phaseNames.push('访客原凭证展开同号成员');
  await client.step('访客原凭证展开同号成员',async page => {
    await page.goto(origin+'/');
    await page.evaluate(([id,proof]) => sessionStorage.setItem('trail-ticket',JSON.stringify({ id,proof })),
      ['T0001','member-profile-proof-0001']);
    await page.reload();
    await heading(page,'部分归还').waitFor();
    await buttonByName(page,'查看同号逐成员席位').click();
    const roster=page.locator('[data-member-roster]');
    await roster.waitFor();
    await roster.getByRole('table',{ name:'逐成员席位 · T0001' }).waitFor();
    assert.equal(await rowState(roster,'M1'),'已归还');
    assert.equal(await rowState(roster,'M3'),'已放行');
    assert.equal(await rowState(roster,'M4'),'保有席位');
    check('访客凭证页复用同一席位组件',{ id:'T0001' });
  },true);

  const profile=await client.finish();
  assert.deepEqual(profile.faults,[],'浏览器页面错误：'+profile.faults.join('; '));
  assert.ok(profile.coverage.length > 0,'应有脚本覆盖记录');

  // ---- 接口与事务层面的规则核对 ----
  const atPartial=await getJson(origin,'members?id=T0001');
  assert.deepEqual(atPartial.counts,{ total:6,held:3,inside:1,returned:2,cancelled:0,expired:0 });
  assert.equal(atPartial.returnStage,'partial');
  check('部分归还后的成员计数',atPartial.counts);

  const overviewReport=await getJson(origin,'report');
  assert.deepEqual(overviewReport.totals,{ booked:12,held:9,inside:1,returned:2,expired:0,cancelled:0,late:0,lateGroups:0,early:0 });
  const ridgeReport=overviewReport.routes.find(row => row.id === 'ridge');
  assert.equal(ridgeReport.held,3);
  assert.equal(ridgeReport.inside,1);
  assert.equal(ridgeReport.returned,2);
  check('运营总览区分保有席位与现场占用',overviewReport.totals);

  const reconcilePartial=await getJson(origin,'reconcile?route=ridge');
  const ridge=reconcilePartial.routes[0];
  assert.equal(ridge.stillInside,1);
  assert.equal(ridge.running,1);
  assert.equal(ridge.consistent,true);
  assert.deepEqual(ridge.entries.map(row => [row.action,row.people,row.members]),
    [['admit',3,['M1','M2','M3']],['return',2,['M1','M2']]]);
  assert.ok(ridge.partialGroups.some(row => row.id === 'T0001' && row.inside === 1 && row.returned === 2));
  check('事件在途与成员事实一致',{ running:ridge.running,stillInside:ridge.stillInside });

  // 同一成员的“晚到旧登记”：携带归还前的旧版次，必须被乐观并发拒绝且不落事件。
  const stale=await postOperation(origin,{
    action:'admit',id:'T0001',station:'entry',sequence:SEED_SEQUENCE,minute:520,
    note:'晚到的旧放行登记',members:['M1'],
  },'profile-collision-stale-m1');
  assert.equal(stale.status,409);
  assert.equal(stale.json.code,'stale');
  check('晚到旧登记命中旧版次被拒',{ status:409,code:stale.json.code });

  // 新版次下对已归还成员再次放行：成员状态闸门，容量释放也不能重复放行。
  const duplicate=await postOperation(origin,{
    action:'admit',id:'T0001',station:'entry',sequence:SEED_SEQUENCE+1,minute:520,
    note:'重复放行尝试',members:['M1'],
  },'profile-collision-duplicate-m1');
  assert.equal(duplicate.status,409);
  assert.equal(duplicate.json.code,'member-state');
  check('已归还成员的重复放行被成员状态拒绝',{ status:409,code:duplicate.json.code,details:duplicate.json.details });

  // 原预约凭证视角与冻结版本都能查到同一成员轨迹。
  const frozen=await getJson(origin,'members?id=T0001&version='+SEED_SEQUENCE);
  assert.deepEqual(frozen.counts,{ total:6,held:3,inside:3,returned:0,cancelled:0,expired:0 });
  check('冻结版次保留归还前在途事实',frozen.counts);

  // 再办一笔 M3 单人归还，并验证回执丢失后的同键重试不重复占用。
  const m3Body={ action:'return',id:'T0001',station:'return',sequence:SEED_SEQUENCE+1,minute:525,
    note:'M3 最后一批回到归还台',reason:'normal',members:['M3'] };
  const firstReturn=await postOperation(origin,m3Body,'profile-return-m3-key');
  assert.equal(firstReturn.status,201);
  assert.equal(firstReturn.json.sequence,SEED_SEQUENCE+2);
  const replay=await postOperation(origin,m3Body,'profile-return-m3-key');
  assert.equal(replay.status,200);
  assert.deepEqual(replay.json,firstReturn.json);
  check('部分归还回执重试幂等',{ firstSequence:firstReturn.json.sequence,replayStatus:replay.status });

  const afterM3=await getJson(origin,'members?id=T0001');
  assert.deepEqual(afterM3.counts,{ total:6,held:3,inside:0,returned:3,cancelled:0,expired:0 });
  assert.equal(afterM3.returnStage,'full');
  const evidence=await getJson(origin,'evidence?id=T0001&size=40');
  assert.deepEqual(evidence.rows.map(row => [row.sequence,row.action,row.members]),[
    [1,'reserve',['M1','M2','M3','M4','M5','M6']],[3,'admit',['M1','M2','M3']],[4,'return',['M1','M2']],[5,'return',['M3']],
  ]);
  const reconcileFinal=await getJson(origin,'reconcile?route=ridge');
  const finalRidge=reconcileFinal.routes[0];
  assert.equal(finalRidge.stillInside,0);
  assert.equal(finalRidge.running,0);
  assert.equal(finalRidge.consistent,true);
  const finalOverview=await getJson(origin,'report');
  assert.deepEqual(finalOverview.totals,{ booked:12,held:9,inside:0,returned:3,expired:0,cancelled:0,late:0,lateGroups:0,early:0 });
  check('原据完整记录成员级入离且拒绝操作不入账',evidence.rows.map(row => ({ sequence:row.sequence,action:row.action,members:row.members })));

  // ---- 剖面预算与布局断言 ----
  const phases=profile.phases.map((phase,index) => ({ name:phaseNames[index] ?? phase.name,
    ms:phase.ms,cls:phase.cls,overflow:phase.overflow,longTasks:phase.long,paints:phase.paints,
    scripts:phase.scripts,api:phase.api,other:phase.other }));
  const cold=phases[0];
  const earlyScriptPaths=cold.scripts.rows.map(row => row.path);
  assert.ok(cold.scripts.bytes <= FIRST_SCREEN_BUDGET,
    '冷开脚本正文 '+cold.scripts.bytes+' 超过 18 KiB');
  assert.ok(!earlyScriptPaths.some(path => path.includes('/members-')),'未选团队前加载了成员详情块');
  assert.ok(!cold.api.rows.some(row => row.path.startsWith('/api/members')),'未选团队前请求了逐成员详情');
  const selectPhase=phases[1];
  assert.ok(selectPhase.scripts.rows.some(row => row.path.includes('/members-')),'选中团队后未加载成员块');
  assert.ok(selectPhase.api.rows.some(row => row.path.startsWith('/api/members')),'选中团队后未请求成员详情');
  for (const phase of phases) assert.equal(phase.overflow,false,'阶段 '+phase.name+' 出现横向溢出');
  const manifest=JSON.parse(readFileSync(resolve('dist/split/manifest.json'),'utf8'));
  const entry=manifest.scripts.find(row => row.entry);
  assert.ok(entry.bytes <= FIRST_SCREEN_BUDGET,'入口脚本 '+entry.bytes+' 超过 18 KiB');

  const report={
    generatedAt:new Date().toISOString(),
    requirement:'固定低速 Chromium 从归还岗位冷开完成一笔部分归还',
    conditions:{
      chromium:browser.version(),viewport:'390x844',deviceScaleFactor:1,isMobile:true,hasTouch:true,
      network:{ latencyMs:80,downloadThroughputBps:240000,uploadThroughputBps:100000 },cpuThrottlingRate:3,
      cache:'每个上下文新建并 CDP clearBrowserCache',
    },
    budget:{ limitBytes:FIRST_SCREEN_BUDGET,entryChunkBytes:entry.bytes,
      coldPreSelectScriptBytes:cold.scripts.bytes,
      coldPreSelectScriptPaths:earlyScriptPaths,
      membersChunkUrl:manifest.scripts.find(row => row.sources?.includes('web/members.js'))?.url ?? null,
      pass:true },
    seed:{ sequence:SEED_SEQUENCE,calls:seedInfo.calls },
    phases,
    layout:{ maxCls:Math.max(...phases.map(phase => phase.cls)),anyOverflow:phases.some(phase => phase.overflow),
      longTaskCount:phases.reduce((sum,phase) => sum+phase.longTasks.length,0) },
    checks,
    final:{ members:afterM3.counts,returnStage:afterM3.returnStage,
      partialMomentTotals:overviewReport.totals,finalTotals:finalOverview.totals,
      ridgeReconcile:{ running:finalRidge.running,stillInside:finalRidge.stillInside,consistent:finalRidge.consistent } },
    coverage:profile.coverage.map(item => ({ url:item.url,functions:item.functions,executed:item.executed })),
    faults:profile.faults,
    screenshots:{ record:recordShot,returnDesk:returnDeskShot,entryDesk:entryDeskShot },
  };
  writeFileSync(reportFile,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({
    ok:true,report:reportFile,screenshots:report.screenshots,
    budget:report.budget,layout:report.layout,checks:checks.length,
    coldRequests:cold.api.rows.map(row => [row.path,row.bytes]),
  },null,2));
} finally {
  await client.close();
  await browser.close();
  await new Promise(done => server.close(done));
}
