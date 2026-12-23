#!/usr/bin/env node
'use strict';
// T313 续十 续：因子表热路径的性能事故现场反证 + 「最佳出货钱包」指针的暴力对拍（零 DB 零网络）
// 事故（2026-12-10）：mm_big_buyer_dumping 首版（提交 1de81d7b）把两个新键用对象展开插进因子表字面量中间——
//   `_buildFactorMap` 里几百键的字面量 `const factors = { …, ...this._dumpingBuyerFactors(state, now), … }`。
//   V8 放弃字面量快路径：小票上一次 buildFactorMap 从 48µs 变 800µs（17 倍），活跃票基准 13 秒 → 91 秒，
//   182 上 36h 窗回放 100 秒 → 10 分钟。当时 350 个单测文件全绿——性能回退对功能测试是静默的，所以配这两个锁：
//   ① 结构锁（因子表字面量所在函数里不得出现对象展开）；② 相对耗时锁（与机器快慢无关）。
// 同次修复：读点不再每次构建都全量扫钱包表，改成写入时增量维护指针（_dumpTouch），读 O(1)——E 段暴力对拍。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const FA = require('../src/services/FourMemeFactorAggregator.js');

const FA_PATH = path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js');
const T0 = 1700000000000;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
function mkFA() { return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null); }
function tick(addr, { type = 'buy', blk, li = 1, ms = 1000, bnb = 0.2, w = '0xw1', noBlk = false } = {}) {
  return { token_address: addr, trade_type: type, trader_address: w, sender_address: w, price_bnb: 1e-8, bnb_amount: bnb, token_amount: bnb / 1e-8,
    block_number: noBlk ? null : blk, log_index: noBlk ? null : li, timestamp: T0 + ms, tx_hash: `0x${blk}_${li}_${ms}`, platform: 'flap' };
}
const feed = (fa, rows, opts) => { for (const r of rows) fa.processTick(r, { emitFactors: false, ...(opts || {}) }); };
const keysOf = (f) => [f.dumpingBuyerMaxBuyBnb, f.dumpingBuyerLastSellSec];

console.log('A. 性能事故现场反证');
check('A1 ★结构锁：因子表字面量（const factors = { … };）区域内不得出现任何展开', () => {
  const src = fs.readFileSync(FA_PATH, 'utf8');
  const start = src.indexOf('    _buildFactorMap(state, now, opts = null) {');
  assert.ok(start > 0, '找不到 _buildFactorMap');
  const litStart = src.indexOf('        const factors = {', start);
  assert.ok(litStart > 0, '找不到因子表字面量起点');
  const litEnd = src.indexOf('\n        };', litStart);
  assert.ok(litEnd > litStart, '找不到因子表字面量终点');
  const literal = src.slice(litStart, litEnd);
  assert.ok(literal.includes('dumpingBuyerMaxBuyBnb:') && literal.includes('maxBlockBuyBnb:') && literal.length > 50000, '切片应覆盖整张因子表字面量');
  assert.ok(!/\.\.\./.test(literal), '因子表字面量区域里出现展开（V8 放弃字面量快路径）：' + (literal.match(/\.\.\.[^\n]{0,40}/) || [''])[0]);
  // P-20261223-0157-near-grad-mm：新键 quoteToken 须为普通键直写（const _quoteToken 先算，字面量禁展开）
  assert.ok(literal.includes('quoteToken: _quoteToken,'), '因子表字面量缺普通键 quoteToken');
  assert.ok(src.includes("const _quoteToken = state.quoteToken ? String(state.quoteToken).toLowerCase() : null;"), 'quoteToken 须先算 const');
});
check('A2 ★相对耗时锁：3000 次 buildFactorMap 耗时 ÷ 同大小因子表 3000 次 JSON.parse 耗时 < 4（修复后 ≈1.2；首版对象展开 ≈19）', () => {
  const script = [
    "const FA = require(" + JSON.stringify(FA_PATH) + ");",
    "const fa = new FA({ fourmemeWs: { maxTrackedTokens: 4 }, maintainClassifierTracks: false }, null);",
    "const A = '0x' + 'aa'.repeat(20); const t0 = " + T0 + ";",
    "fa.registerToken(A, { createdAtMs: t0, totalSupply: 1e9, symbol: 'S', platform: 'flap' });",
    "for (let i = 0; i < 120; i++) { const w = '0xw' + (i % 6); fa.processTick({ token_address: A, trade_type: i % 3 ? 'buy' : 'sell', trader_address: w, sender_address: w, price_bnb: 1e-8 * (1 + i / 500), bnb_amount: 0.2, token_amount: 0.2 / 1e-8, block_number: 100 + i, log_index: 1, timestamp: t0 + i * 1000, tx_hash: '0x' + i, platform: 'flap' }, { emitFactors: false }); }",
    "const N = 3000, now = t0 + 200000; const str = JSON.stringify(fa.buildFactorMap(A, now));",
    "const time = (fn) => { for (let i = 0; i < 300; i++) fn(); const t = process.hrtime.bigint(); let sink = 0; for (let i = 0; i < N; i++) sink += fn() ? 1 : 0; return [Number(process.hrtime.bigint() - t) / 1e6, sink]; };",
    "const [tf, s1] = time(() => fa.buildFactorMap(A, now)); const [tj, s2] = time(() => JSON.parse(str));",
    "console.log('RATIO=' + (tf / tj).toFixed(2) + ' build=' + tf.toFixed(0) + 'ms json=' + tj.toFixed(0) + 'ms keys=' + Object.keys(JSON.parse(str)).length + ' sink=' + s1 + '/' + s2);",
  ].join('\n');
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 120000 });
  assert.strictEqual(r.status, 0, '子进程失败：' + (r.stderr || '').slice(0, 300));
  const m = r.stdout.match(/RATIO=([\d.]+)/);
  assert.ok(m, '子进程输出异常：' + r.stdout.slice(0, 200));
  const ratio = Number(m[1]);
  assert.ok(ratio < 4, `因子表构建耗时比值 ${ratio}（应 <4；首版对象展开时 ≈19）——检查 _buildFactorMap 的字面量是否被加了对象展开、或读点是否又改回全量扫描。[${r.stdout.trim()}]`);
});
check('A3 ★对拍参照（V8 机制对照）：同样 385 键的对象字面量，中间放一个对象展开后构建耗时 ≥ 20 倍（本机实测 ≈858 倍）——A1 / A2 锁的就是这个形状', () => {
  const script = [
    "const keys = Array.from({ length: 385 }, (_, i) => 'k' + i + ':' + i);",
    "const mkPure = eval('(function(){ return { ' + keys.join(', ') + ' }; })');",
    "const mkMid = eval('(function(part){ return { ' + keys.map((k, i) => (i === 190 ? '...part' : k)).join(', ') + ' }; })');",
    "const part = { a: 1, b: 2 };",
    "const time = (fn) => { for (let i = 0; i < 500; i++) fn(); const t = process.hrtime.bigint(); let sink = 0; for (let i = 0; i < 4000; i++) sink += fn() ? 1 : 0; return Number(process.hrtime.bigint() - t) / 1e6; };",
    "console.log('LITRATIO=' + (time(() => mkMid(part)) / time(() => mkPure())).toFixed(1) + ' keys=' + Object.keys(mkPure()).length + '/' + Object.keys(mkMid(part)).length);",
  ].join('\n');
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 120000 });
  assert.strictEqual(r.status, 0, '子进程失败：' + (r.stderr || '').slice(0, 300));
  const m = r.stdout.match(/LITRATIO=([\d.]+) keys=(\d+)\/(\d+)/);
  assert.ok(m, '子进程输出异常：' + r.stdout.slice(0, 200));
  assert.deepStrictEqual([m[2], m[3]], ['385', '386'], '键数：纯 385 / 展开后 386（展开对象自带 2 键、覆盖 1 个位置）');
  const ratio = Number(m[1]);
  assert.ok(ratio > 20, `同键数字面量「中间放对象展开」的构建耗时比 ${ratio}（应 ≥20）——V8 行为变了的话 A1/A2 的前提要重新评估。[${r.stdout.trim()}]`);
});
console.log('B. ★暴力对拍：增量维护的「最佳出货钱包」指针 ≡ 独立参考实现，且与钱包段回推顺序无关');
check('B1 150 条随机序列 × 直推 / 链上序两阶段 / 4 种乱序回推：两键逐位相同且 ≡ 参考实现；指针 ≡ FA 自己的全量重扫', () => {
  let seed = 20261210;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const A = '0x' + 'e1'.repeat(20);
  const BNB = [0.05, 0.2, 0.3, 0.5, 0.8, 1.2, 1.6, 2.0, 4.0];
  // 独立参考实现：用「单笔最大买入之后的全部卖出」来数（与 FA「最近两笔都在其后」是不同写法、同一谓词）
  const ref = (rows) => {
    const m = new Map();
    for (const r of rows) {
      if (!m.has(r.w)) m.set(r.w, { mb: 0, ms: -Infinity, sells: [] });
      const o = m.get(r.w);
      if (r.buy) { if (r.bnb > o.mb) { o.mb = r.bnb; o.ms = r.seq; } } else o.sells.push(r);
    }
    let best = null;
    for (const [w, o] of m) {
      const after = o.sells.filter((x) => x.seq > o.ms);
      if (!(o.mb > 0) || after.length < 2) continue;
      const last = after.reduce((p, q) => (q.seq > p.seq ? q : p));
      if (!best || o.mb > best.mb || (o.mb === best.mb && w < best.wallet)) best = { wallet: w, mb: o.mb, lastSellTs: last.ts };
    }
    return best;
  };
  const shuffle = (arr) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  let qual = 0, withBest = 0, maxWallets = 0;
  for (let k = 0; k < 150; k++) {
    const n = 8 + Math.floor(rnd() * 50); const nW = 2 + Math.floor(rnd() * 5);
    const rows = [];
    for (let i = 0; i < n; i++) rows.push({ w: '0xw' + Math.floor(rnd() * nW), buy: rnd() < 0.55, bnb: BNB[Math.floor(rnd() * BNB.length)], seq: (100 + i) * 1e7 + Math.floor(rnd() * 3), ts: T0 + i * 1000 });
    const want = ref(rows); const now = T0 + n * 1000 + 5000;
    const expect = want ? [Number(want.mb.toFixed(4)), Number(Math.max(0, (now - want.lastSellTs) / 1000).toFixed(1))] : [0, null];
    if (want) { qual++; withBest++; }
    const run = (mode, perm) => {
      const fa = mkFA();
      fa.registerToken(A, { createdAtMs: T0, totalSupply: 1e9, symbol: 'B1', platform: 'flap' });
      const ticks = rows.map((r, i) => tick(A, { type: r.buy ? 'buy' : 'sell', blk: 100 + i, li: r.seq % 10000000, ms: i * 1000, bnb: r.bnb, w: r.w }));
      if (mode === 'direct') feed(fa, ticks);
      else { feed(fa, ticks, { deferWallet: true }); for (const t of perm(ticks)) fa.applyWalletTick(t); }
      const st = fa._states.get(A);
      assert.deepStrictEqual(st._dumpBest, fa._dumpScan(st), `第 ${k} 条 ${mode}：指针 ≠ 全量重扫`);
      maxWallets = Math.max(maxWallets, st._walletDump.size);
      return keysOf(fa.buildFactorMap(A, now));
    };
    const modes = [['direct', null], ['twoPhaseChain', (x) => x], ...Array.from({ length: 4 }, (_, j) => ['shuffled' + j, shuffle])];
    for (const [mode, perm] of modes) assert.deepStrictEqual(run(mode, perm), expect, `第 ${k} 条序列（${n} 笔 / ${nW} 钱包）${mode} 模式`);
  }
  assert.ok(qual >= 25, `随机序列里出现资格钱包的太少（${qual}/150），对拍没覆盖到`);
  assert.ok(maxWallets >= 5, '钱包数没铺开');
});
check('B2 全量重扫只在当前最佳钱包失去资格时发生：一个钱包不断刷新自己的最大单笔买入 → 每次新最大单笔恰重扫 1 次；只被更优者顶替时不扫', () => {
  const run = (reBuys) => {
    const fa = mkFA(); const addr = '0x' + 'e2'.repeat(20);
    fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'B2', platform: 'flap' });
    let scans = 0; const orig = fa._dumpScan.bind(fa); fa._dumpScan = (st) => { scans++; return orig(st); };
    const rows = []; let k = 0;
    rows.push(tick(addr, { blk: k++, bnb: 2.0, w: '0xbig' }));
    rows.push(tick(addr, { type: 'sell', blk: k++, bnb: 0.05, w: '0xtiny' })); // 只卖不买的小钱包：永远不够格
    for (let r = 0; r < reBuys; r++) {
      rows.push(tick(addr, { type: 'sell', blk: k++, bnb: 0.3, w: '0xbig' }));
      rows.push(tick(addr, { type: 'sell', blk: k++, bnb: 0.3, w: '0xbig' }));
      if (r < reBuys - 1) rows.push(tick(addr, { blk: k++, bnb: 2.0 + (r + 1) * 0.1, w: '0xbig' }));
    }
    feed(fa, rows);
    const st = fa._states.get(addr);
    assert.deepStrictEqual(st._dumpBest, orig(st), '指针 ≡ 全量重扫（走未打桩的原函数，不计入次数）');
    return { scans, best: st._dumpBest };
  };
  const a = run(1); // 一次大买 + 两笔卖出：全程零重扫
  assert.strictEqual(a.scans, 0, '没有失去资格就不该重扫');
  assert.strictEqual(a.best.wallet, '0xbig');
  const b = run(5); // 大买 → 卖 2 → 更大买（失去资格 → 重扫）→ 卖 2 → … 共 4 次失去资格
  assert.strictEqual(b.scans, 4, `重扫次数 ${b.scans}（应 = 失去资格次数 4）`);
  assert.strictEqual(Number(b.best.mb.toFixed(4)), Number((2.0 + 4 * 0.1).toFixed(4)));
  // 只被更优者顶替：三个钱包先后成为更优者 → 零重扫
  const fa = mkFA(); const addr = '0x' + 'e5'.repeat(20);
  fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'B2b', platform: 'flap' });
  let scans = 0; const o2 = fa._dumpScan.bind(fa); fa._dumpScan = (st) => { scans++; return o2(st); };
  const rows = []; let k = 0;
  for (const [w, bnb] of [['0xa', 1.6], ['0xb', 1.7], ['0xc', 1.8]]) {
    rows.push(tick(addr, { blk: k++, bnb, w }));
    rows.push(tick(addr, { type: 'sell', blk: k++, bnb: 0.3, w }));
    rows.push(tick(addr, { type: 'sell', blk: k++, bnb: 0.3, w }));
  }
  feed(fa, rows);
  assert.strictEqual(scans, 0, '严格更优者顶替不重扫');
  assert.strictEqual(fa._states.get(addr)._dumpBest.wallet, '0xc');
});
check('B3 等额并列按钱包地址升序取（与到达顺序无关）：两个钱包单笔同额都卖了 2 笔 → 取地址小的', () => {
  const mk = (order) => {
    const fa = mkFA(); const addr = '0x' + 'e3'.repeat(20);
    fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'B3', platform: 'flap' });
    const rows = [
      tick(addr, { blk: 1, bnb: 2.0, w: '0xb', li: 1 }), tick(addr, { blk: 1, bnb: 2.0, w: '0xa', li: 2 }),
      tick(addr, { type: 'sell', blk: 2, bnb: 0.1, w: '0xb' }), tick(addr, { type: 'sell', blk: 2, bnb: 0.1, w: '0xa', li: 2 }),
      tick(addr, { type: 'sell', blk: 3, bnb: 0.1, w: '0xb' }), tick(addr, { type: 'sell', blk: 3, bnb: 0.1, w: '0xa', li: 2 }),
    ];
    feed(fa, rows, { deferWallet: true });
    for (const t of order(rows)) fa.applyWalletTick(t);
    return fa._states.get(addr)._dumpBest;
  };
  const chain = mk((x) => x), rev = mk((x) => [...x].reverse());
  assert.strictEqual(chain.wallet, '0xa');
  assert.deepStrictEqual(rev, chain);
});
check('B4 无块号回退到达序时，乱序回推不具备链上序——指针仍 ≡ 全量重扫（不抛错、不漂移）', () => {
  const fa = mkFA(); const addr = '0x' + 'e4'.repeat(20);
  fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'B4', platform: 'flap' });
  const rows = [tick(addr, { blk: 1, noBlk: true, bnb: 1.6 }), tick(addr, { type: 'sell', blk: 2, noBlk: true, bnb: 0.3 }), tick(addr, { type: 'sell', blk: 3, noBlk: true, bnb: 0.3 })];
  feed(fa, rows);
  const st = fa._states.get(addr);
  assert.deepStrictEqual(keysOf(fa.buildFactorMap(addr, T0 + 5000)), [1.6, 4]);
  assert.deepStrictEqual(st._dumpBest, fa._dumpScan(st));
});

console.log(`_test_fa_factor_map_hot_path: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
