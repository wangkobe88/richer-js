#!/usr/bin/env node
// T148b 回测门链内存拉数单测（2026-11-16 前视+性能双修事故）：
// ①形状契约（服务端 Array.isArray(mem.rows)——首版裸数组=恒 miss 根因）
// ②anchorMs as-of 截窗（前视防线——服务端漏传=全窗口行含未来 ticks）
// ③tail 帽+head 补（DB 路径逐位一致）
// ④服务端锚透传源码锁
// 零 DB 零网络。用法：node test/_test_backtest_mem_pullticks.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const ROOT = path.join(__dirname, '..');
const { memPullTicksFromIndex } = require(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'));

let passed = 0;
function ok(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { passed++; console.log(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

// 构造索引行（block_time ISO 升序=链上真序）
const T0 = Date.UTC(2026, 10, 2, 6, 0, 0);
const row = (i) => ({
  block_number: 100 + i, log_index: 0,
  block_time: new Date(T0 + i * 1000).toISOString(),
  token_address: '0xa', trade_type: 'buy', bnb_amount: 0.01,
});
const idx = new Map([['0xa', Array.from({ length: 5000 }, (_, i) => row(i))]]);

console.log('A. 形状契约（首版裸数组=服务端恒 miss→600ms sleep+DB 查询/次=50min 根因）');
ok('A1 返回对象 {rows,anchorTickCount,capped}（Array.isArray(mem.rows) 契约）', () => {
  const m = memPullTicksFromIndex(idx, '0xA', T0 + 100 * 1000); // 大写归一
  assert.ok(Array.isArray(m.rows) && m.rows.length > 0);
  assert.strictEqual(typeof m.anchorTickCount, 'number');
  assert.strictEqual(typeof m.capped, 'boolean');
});
ok('A2 空票/缺索引 → 空对象形状（非裸数组）', () => {
  const m1 = memPullTicksFromIndex(idx, '0xmissing', T0);
  const m2 = memPullTicksFromIndex(null, '0xa', T0);
  for (const m of [m1, m2]) { assert.ok(Array.isArray(m.rows) && m.rows.length === 0 && m.capped === false); }
});

console.log('B. anchorMs as-of 截窗（前视防线）');
ok('B1 锚=第 100 行时刻 → 恰 100 行（未来行不吃进）', () => {
  const m = memPullTicksFromIndex(idx, '0xa', T0 + 100 * 1000);
  assert.strictEqual(m.rows.length, 101); // ≤ 锚含锚行
  assert.strictEqual(m.rows[100].block_time, new Date(T0 + 100 * 1000).toISOString());
});
ok('B2 锚早于首行 → 0 行', () => {
  const m = memPullTicksFromIndex(idx, '0xa', T0 - 1000);
  assert.strictEqual(m.rows.length, 0);
});
ok('B3 无锚=全量防御形状（超帽也走 tail+head=3300，与 DB 路径一致）', () => {
  const m = memPullTicksFromIndex(idx, '0xa', null);
  assert.strictEqual(m.rows.length, 3300); // 5000 超帽 → tail3000+head300 去重（无重叠）
});

console.log('C. tail 帽 + head 补（DB 路径逐位一致：pullLimit 3000/headLimit 300）');
ok('C1 全量 5000 行 → tail 3000 + head 300，capped=true，anchorTickCount=3000', () => {
  const m = memPullTicksFromIndex(idx, '0xa', T0 + 4999 * 1000);
  assert.strictEqual(m.anchorTickCount, 3000);
  assert.strictEqual(m.capped, true);
  assert.strictEqual(m.rows.length, 3300); // head(300)+tail(3000) 无重叠
  assert.strictEqual(m.rows[0].block_number, 100);          // head=最早首段
  assert.strictEqual(m.rows[300].block_number, 100 + 2000); // tail 起点=第 2000 行
});
ok('C2 未满帽（≤3000）→ capped=false 全量', () => {
  const small = new Map([['0xb', Array.from({ length: 250 }, (_, i) => row(i))]]);
  const m = memPullTicksFromIndex(small, '0xb', T0 + 300 * 1000);
  assert.strictEqual(m.rows.length, 250);
  assert.strictEqual(m.capped, false);
  assert.strictEqual(m.anchorTickCount, 250);
});

console.log('C3. 二分截窗与旧线性实现随机对拍（vt/timestamp/同刻重复/边界/超帽）');
ok('C3 随机序列（含同 vt、同 timestamp、缺字段回落 block_time）新旧实现逐位一致', () => {
  // 旧实现=逐行回扫（参考实现照搬 2026-11 版逻辑）
  const legacy = (rows, anchorMs) => {
    let cut = rows.length;
    if (anchorMs && Number.isFinite(anchorMs) && anchorMs > 0) {
      for (let i = rows.length - 1; i >= 0; i--) {
        const ts = rows[i].vt ?? rows[i].timestamp ?? (rows[i].block_time ? Date.parse(rows[i].block_time) : Infinity);
        if (ts <= anchorMs) break;
        cut = i;
      }
    }
    const asOf = rows.slice(0, cut);
    for (const r of asOf) if (!r.block_time && r.timestamp != null) r.block_time = new Date(r.timestamp).toISOString();
    if (asOf.length <= 3000) return { rows: asOf, anchorTickCount: asOf.length, capped: false };
    const tail = asOf.slice(asOf.length - 3000);
    const headOnly = rows.slice(0, 300);
    const seen = new Set(tail.map(r => `${r.block_number}:${r.log_index}`));
    const head = headOnly.filter(r => !seen.has(`${r.block_number}:${r.log_index}`));
    return { rows: head.concat(tail), anchorTickCount: tail.length, capped: true };
  };
  let seed = 123456789;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let t = 0; t < 80; t++) {
    const n = Math.floor(rand() * 60);
    let ts = T0;
    const rows = [];
    for (let i = 0; i < n; i++) {
      if (rand() < 0.6) ts += Math.floor(rand() * 3) * 1000; // 同刻重复多
      const style = rand();
      const r = { block_number: 100 + i, log_index: i };
      if (style < 0.4) { r.vt = ts + (rand() < 0.1 ? 1 : 0); r.timestamp = ts; }
      else if (style < 0.8) { r.timestamp = ts; }
      else { r.block_time = new Date(ts).toISOString(); }
      rows.push(r);
    }
    // 生成严格不减的 vt/timestamp 组合（按实际时间键排序，模拟链序装载）
    rows.sort((a, b) => {
      const ka = a.vt ?? a.timestamp ?? Date.parse(a.block_time);
      const kb = b.vt ?? b.timestamp ?? Date.parse(b.block_time);
      return (ka - kb) || (a.block_number - b.block_number);
    });
    // 排序后同 key 顺序可能变化；参考实现与二分都吃同一数组，结果须一致
    const anchors = [null, 0, T0 - 1000, T0, ts, ts + 1, T0 + Math.floor(rand() * 5000)];
    for (const anchor of anchors) {
      const arrA = rows.map(r => ({ ...r }));
      const arrB = rows.map(r => ({ ...r }));
      const idxA = new Map([['0xa', arrA]]);
      const idxB = new Map([['0xa', arrB]]);
      const a = memPullTicksFromIndex(idxA, '0xa', anchor);
      const b = legacy(arrB, anchor);
      assert.strictEqual(a.rows.length, b.rows.length, `rows len t=${t} anchor=${anchor}`);
      assert.strictEqual(a.anchorTickCount, b.anchorTickCount);
      assert.strictEqual(a.capped, b.capped);
      assert.deepStrictEqual(a.rows, b.rows);
      assert.deepStrictEqual(arrA, arrB);
    }
  }
});

console.log('D. 服务端锚透传源码锁（两服务 pullMem(token, anchorMs)——漏传=全窗前视）');
ok('D1 CheatCheckService 锚透传', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/market-analysis/CheatCheckService.js'), 'utf8');
  assert.ok(src.includes('await pullMem(token, anchorMs)'), '锚漏传回归');
});
ok('D2 BuyPointCheckService 锚透传', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/market-analysis/BuyPointCheckService.js'), 'utf8');
  assert.ok(src.includes('await pullMem(token, anchorMs)'), '锚漏传回归');
});
ok('D3 引擎注入走 memPullTicksFromIndex 单一真相源', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'), 'utf8');
  assert.ok(src.includes('memPullTicksFromIndex(this._tokenTickIndex'), '内联闭包回归');
});

console.log(`\n结果: ${passed} 断言`);
