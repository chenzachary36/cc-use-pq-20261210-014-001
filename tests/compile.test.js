import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { compile,initialGraph } from '../buildtools/compile.js';
import { cls,partition } from '../buildtools/profile.js';

test('真实构建依赖图与输出文件对应，冷开不载运营、核验与详细告知',async t => {
  const root=await mkdtemp(join(tmpdir(),'trail-compile-'));
  t.after(() => rm(root,{ recursive:true,force:true }));
  const { split,single }=await compile(root);
  const first=initialGraph(split.scripts,split.entry);
  const source=first.flatMap(row => row.sources);
  assert.ok(source.includes('web/book.js'));
  for (const page of ['notice','gate','control','reconcile','chart','pending','journal']) {
    assert.equal(source.includes('web/'+page+'.js'),false);
    assert.ok(split.scripts.some(row => row.sources.includes('web/'+page+'.js')));
    assert.ok(single.scripts[0].sources.includes('web/'+page+'.js'));
  }
  // 逐成员详情是选中团队后才加载的懒块，绝不进入首屏初始图。
  assert.equal(source.includes('web/members.js'),false);
  const memberChunk=split.scripts.find(row => row.sources.includes('web/members.js'));
  assert.ok(memberChunk,'构建图应包含 members 懒块');
  const entryRow=split.scripts.find(row => row.entry);
  assert.ok(entryRow.dynamic.includes(memberChunk.url),'入口或岗位块应动态引用成员块');
  // 18 KiB 首屏预算：入口正文，以及归还岗冷开立即加载的 gate 块之和。
  assert.ok(entryRow.bytes <= 18*1024,'入口脚本正文 '+entryRow.bytes+' 超过 18 KiB');
  const gateRow=split.scripts.find(row => row.sources.includes('web/gate.js'));
  assert.ok(entryRow.bytes+gateRow.bytes <= 18*1024,
    '归还岗首屏脚本 '+ (entryRow.bytes+gateRow.bytes) +' 超过 18 KiB');
  assert.equal(single.scripts.length,1);
  assert.ok(split.initial.bytes < single.initial.bytes*.75);
  for (const mode of [split,single]) {
    const folder=join(root,mode.mode);
    assert.ok((await readFile(join(folder,'index.html'),'utf8')).includes(mode.entry));
    assert.deepEqual(JSON.parse(await readFile(join(folder,'manifest.json'),'utf8')),mode);
    for (const file of mode.scripts) {
      const output=await readFile(join(folder,file.url));
      assert.equal(output.length,file.bytes);
      assert.ok(file.brotli < file.bytes);
    }
  }
});
test('资源显示正文与线上实际传输，CLS 依窗口累计',() => {
  const result=partition([
    { path:'/js/trail-A.js',bytes:100,wire:480 },
    { path:'/js/trail-B.js',bytes:200,wire:0 },
    { path:'/api/report',bytes:350,wire:650 },
    { path:'/style.css',bytes:160,wire:460 },
  ]);
  assert.equal(result.scripts.bytes,300);
  assert.equal(result.scripts.wire,480);
  assert.equal(result.scripts.count,2);
  assert.equal(result.api.bytes,350);
  assert.equal(result.other.count,1);
  assert.equal(cls([]),0);
  assert.equal(cls([{ time:20,value:.125 },{ time:850,value:.125 },{ time:2000,value:.125 }]),.25);
  assert.equal(cls(Array.from({ length:7 },(_,i) => ({ time:i*900,value:1 }))),6);
});
