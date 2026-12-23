#!/usr/bin/env node
'use strict';
// T313 续十：大单钱包已开始出货臂 mm_big_buyer_dumping（FP74）零 DB 零网络单测
// 案源① AI 0x6f0168c85118c5262ac62ac80595188452707777（w1 实验 4da72246，做市首买 −0.0877 B）：
//   t+0 秒钱包一笔买入 1.9943B（占买点前买入额 35.5%），t+4 秒起持续卖出，到买点（t+11.9 秒）已卖 8 笔
//   合计 1.6979B，净持仓只剩首笔的 32.8% → 用户「单个钱包买太多了，而且在持续卖出」「建议先处理了」。
// 案源② SAFUPILL 0x3c0e463c95e721df0bcc8267867dadab09287777（w2 实验 c45de7ca，−0.0606 B）：
//   同块两笔大买单——链上序在前的 1.9702B（没卖）与在后的 4.0000B；后者在买点（t+4.8 秒）前已卖 2 笔
//   → 用户看 ticks 页点名「我看有 4 BNB 的买家」（★锚必须是最大单笔买入，不是首笔大买家 latch）。
// 裁定（2026-12-10）：「1.5 B 吧，卖 2 笔问题不大，也可以考虑再加个限制，距离最后一次砸盘不能太近，尽可能避免误伤」。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const GL = require('../src/trading-engine/core/gate-layer.js');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder.js');

const ARM = 'mm_big_buyer_dumping';
const PREV = 'mm_giant_buy_block';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
function mkFA() {
  return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
}
const T0 = 1700000000000;
function tick(addr, { type = 'buy', blk, li = 1, ms = 1000, bnb = 0.2, w = '0xw1', noBlk = false } = {}) {
  return {
    token_address: addr, trade_type: type, trader_address: w, sender_address: w,
    price_bnb: 1e-8, bnb_amount: bnb, token_amount: bnb / 1e-8,
    block_number: noBlk ? null : blk, log_index: noBlk ? null : li, timestamp: T0 + ms, tx_hash: `0x${blk}_${li}_${ms}`, platform: 'flap',
  };
}
const feed = (fa, rows, opts) => { for (const r of rows) fa.processTick(r, { emitFactors: false, ...(opts || {}) }); };
function cleanSnapshot() {
  return {
    ticks: 40, anchorTickCount: 40, ageSec: 25,
    totalVolumeBnb: 12, totalBuyBnb: 8, totalSellBnb: 4, uniqueWallets: 25,
    derived: {
      pvp: { reason: null, bigBuyers: 5, retailOnly: false },
      activity: { level: 'high', branch: 'high_alive' },
      tail: { reason: null, branch: 'ok' },
      famous: { reason: null, branch: 'none' },
      launch: { dom: 10 },
      win60: { buys: 20, sells: 5, buyBnb: 5, sellBnb: 1 },
      win30: { buys: 12, sells: 3, buyBnb: 3, sellBnb: 0.5 },
      win120: { buys: 30, sells: 8, buyBnb: 7, sellBnb: 1.5, tpm: 30 },
    },
  };
}
const triple = (r, id) => { const row = r.gates.find((g) => g.id === id); return [row.hit, row.activated, row.blocked]; };
const near = (a, b, eps = 1e-9, msg = '') => { if (!(Math.abs(a - b) <= eps)) throw new Error(`${msg} ${a} ≠ ${b}`); };
/** AI 案源逐笔（金额转写自真实 ticks）：t+0 买 1.9943；卖 0.2282@4.0 0.5302@4.5 0.1927@7.3 0.1867@7.3 0.1810@8.0 0.1223@9.3 0.1298@11.6 0.1271@11.6 */
const AI_ADDR = '0x6f0168c85118c5262ac62ac80595188452707777';
const AI_ROWS = [
  { blk: 3360, li: 100, ms: 0, bnb: 1.9943 },
  { type: 'sell', blk: 3369, ms: 4000, bnb: 0.2282 }, { type: 'sell', blk: 3370, ms: 4500, bnb: 0.5302 },
  { type: 'sell', blk: 3376, ms: 7300, bnb: 0.1927 }, { type: 'sell', blk: 3376, li: 2, ms: 7300, bnb: 0.1867 },
  { type: 'sell', blk: 3377, ms: 8000, bnb: 0.1810 }, { type: 'sell', blk: 3380, ms: 9300, bnb: 0.1223 },
  { type: 'sell', blk: 3385, ms: 11600, bnb: 0.1298 }, { type: 'sell', blk: 3385, li: 2, ms: 11600, bnb: 0.1271 },
];
const SF_ADDR = '0x3c0e463c95e721df0bcc8267867dadab09287777';

console.log('A. 纯函数真值表 armMmBigBuyerDumping');
check('A1 版本=FP75（本臂落地时 FP74；FP75=T313 续十三 前期买家已跑光臂在其后追加）+ 常量（1.5 / 10）+ 注册三件（显式激活臂集次末位、门码、类别=出货）', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(FP.MM_BIG_BUYER_DUMP_MIN_BNB, 1.5);
  assert.strictEqual(FP.MM_BIG_BUYER_DUMP_MAX_LAST_SELL_SEC, 10);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(FP.factorGateCategory(ARM), 'dumping');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(83))[0], ARM, '显式激活臂集倒数第九位（其后 FP75 prior_buyers_gone / FP76 mm_pure_pair_share / FP77 mm_fast_block_pull、mm_pulse_leg / FP78 steady_big_order / FP79 steady_low_density / FP80 mm_burst_then_dry / FP81 mm_holder_stall）');
});
check('A2 金额线：1.5 → 命中；1.4999 → 不命中；案源 1.9943 / 4.0 / 1.5014 → 命中', () => {
  const hit = (mb, ls) => FP.armMmBigBuyerDumping({ dumpingBuyerMaxBuyBnb: mb, dumpingBuyerLastSellSec: ls }).hit;
  assert.strictEqual(hit(1.5, 2), true);
  assert.strictEqual(hit(1.4999, 0.3), false);
  assert.strictEqual(hit(1.9943, 0.3), true, 'AI');
  assert.strictEqual(hit(4.0, 0.8), true, 'SAFUPILL');
  assert.strictEqual(hit(1.5014, 7.9), true, 'PQSP');
  assert.strictEqual(hit(1.0, 0.65), false, '1.00B 档（强做市 币安先生形状：单笔 1.00B 卖 2 笔小的）不命中');
});
check('A3 时间线：距今 10s → 命中；10.1s → 不命中（已停手不拦）；null → 不命中', () => {
  const hit = (mb, ls) => FP.armMmBigBuyerDumping({ dumpingBuyerMaxBuyBnb: mb, dumpingBuyerLastSellSec: ls }).hit;
  assert.strictEqual(hit(2, 10), true);
  assert.strictEqual(hit(2, 10.1), false);
  assert.strictEqual(hit(2, null), false);
  assert.strictEqual(hit(2, 0), true);
  const stale = FP.armMmBigBuyerDumping({ dumpingBuyerMaxBuyBnb: 2, dumpingBuyerLastSellSec: 30 });
  assert.deepStrictEqual([stale.hit, stale.maxBuyBnb, stale.lastSellSec], [false, 2, 30], '已停手：不命中但读数保留');
});
check('A4 缺证据 fail-open：null / undefined / NaN / 字符串 / 无此类钱包(0) → 不命中；读数如实', () => {
  for (const tf of [null, {}, { dumpingBuyerMaxBuyBnb: null }, { dumpingBuyerMaxBuyBnb: NaN }, { dumpingBuyerMaxBuyBnb: '4' }]) {
    const r = FP.armMmBigBuyerDumping(tf);
    assert.strictEqual(r.hit, false);
    assert.strictEqual(r.maxBuyBnb, null);
  }
  const zero = FP.armMmBigBuyerDumping({ dumpingBuyerMaxBuyBnb: 0, dumpingBuyerLastSellSec: null });
  assert.strictEqual(zero.hit, false);
  assert.strictEqual(zero.maxBuyBnb, null, '0=无此类钱包，读数归 null 不冒充');
});
check('A5 ★臂只读「单笔买入额」与「最近卖出距今」两个键——没有「卖掉大半 / 剩余持仓」端口（7GACHA 教训：1.98B 钱包一笔卖光仍大涨）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  const body = src.slice(src.indexOf('function armMmBigBuyerDumping(tf)'), src.indexOf('\n}\n', src.indexOf('function armMmBigBuyerDumping(tf)')));
  assert.ok(body.includes('f.dumpingBuyerMaxBuyBnb') && body.includes('f.dumpingBuyerLastSellSec'));
  assert.ok(!/HoldPct|holdPct|netTokens|firstBigBuyer/.test(body), '臂函数不得引用持仓比例类键');
  // 案源读数下命中；同一个单笔买入额、若它的卖出发生在很久以前则不命中（由时间键决定，与剩余多少无关）
  assert.strictEqual(FP.armMmBigBuyerDumping({ dumpingBuyerMaxBuyBnb: 1.98, dumpingBuyerLastSellSec: 0.1, firstBigBuyerHoldPct: 100 }).hit, true);
});

console.log('B. FA 两键 dumpingBuyerMaxBuyBnb / dumpingBuyerLastSellSec（真实 FA，逐 tick 喂）');
const keysOf = (f) => [f.dumpingBuyerMaxBuyBnb, f.dumpingBuyerLastSellSec];
check('B1 ★★案源① AI 现场复刻：单笔 1.9943 → 之后卖 8 笔；买点（t+11.9s）读数 = 1.9943 / 0.3s → 命中', () => {
  const fa = mkFA();
  fa.registerToken(AI_ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'AI', platform: 'flap' });
  feed(fa, AI_ROWS.map((r) => tick(AI_ADDR, { ...r, w: '0xab1386' })));
  const f = fa.buildFactorMap(AI_ADDR, T0 + 11900);
  near(f.dumpingBuyerMaxBuyBnb, 1.9943, 1e-9);
  near(f.dumpingBuyerLastSellSec, 0.3, 1e-9);
  assert.strictEqual(FP.armMmBigBuyerDumping(f).hit, true);
});
check('B2 ★★案源② SAFUPILL 现场复刻 + ★锚点事故现场反证：同块 1.9702（链上序在前、没卖）与 4.0000（在卖）——本键锚在 4.0000；首笔大买家 latch 锁在 1.9702 上（firstBigBuyerHoldPct=100 看不到 4B 钱包在卖）', () => {
  const fa = mkFA();
  fa.registerToken(SF_ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'SAFUPILL', platform: 'flap' });
  feed(fa, [
    tick(SF_ADDR, { blk: 101, li: 1, ms: 1000, bnb: 1.9702, w: '0xf715' }),
    tick(SF_ADDR, { blk: 101, li: 2, ms: 1000, bnb: 4.0000, w: '0xf91a' }),
    tick(SF_ADDR, { type: 'sell', blk: 103, ms: 1900, bnb: 0.6166, w: '0xf91a' }),
    tick(SF_ADDR, { type: 'sell', blk: 108, ms: 4200, bnb: 0.7547, w: '0xf91a' }),
  ]);
  const f = fa.buildFactorMap(SF_ADDR, T0 + 4800);
  near(f.dumpingBuyerMaxBuyBnb, 4.0, 1e-9, '锚=最大单笔买入');
  near(f.dumpingBuyerLastSellSec, 0.6, 1e-9);
  assert.strictEqual(FP.armMmBigBuyerDumping(f).hit, true);
  // 反证：旧锚（首笔大买家 latch）读数——1.9702 那个钱包没卖，持仓 100%
  near(f.firstBigBuyerHoldPct, 100, 1e-6);
});
check('B3 ★大买之前卖的不算：小买 → 卖 2 笔 → 单笔大买 1.6（之后没卖）→ 0 / null（若不按链上序只数卖出笔数会误命中）', () => {
  const fa = mkFA(); const A = '0xb30000000000000000000000000000000007777';
  fa.registerToken(A, { createdAtMs: T0, totalSupply: 1e9, symbol: 'B3', platform: 'flap' });
  feed(fa, [
    tick(A, { blk: 1, bnb: 0.1 }), tick(A, { type: 'sell', blk: 2, bnb: 0.05 }), tick(A, { type: 'sell', blk: 3, bnb: 0.05 }),
    tick(A, { blk: 4, bnb: 1.6 }),
  ]);
  assert.deepStrictEqual(keysOf(fa.buildFactorMap(A, T0 + 2000)), [0, null]);
});
check('B4 ★只卖 1 笔不算（7GACHA 形状：1.98B 钱包一笔卖光）→ 0 / null', () => {
  const fa = mkFA(); const A = '0xb40000000000000000000000000000000007777';
  fa.registerToken(A, { createdAtMs: T0, totalSupply: 1e9, symbol: 'B4', platform: 'flap' });
  feed(fa, [tick(A, { blk: 1, bnb: 1.98 }), tick(A, { type: 'sell', blk: 2, bnb: 2.5 })]);
  assert.deepStrictEqual(keysOf(fa.buildFactorMap(A, T0 + 2000)), [0, null]);
  // 再卖一笔 → 两笔都在大买之后 → 命中
  feed(fa, [tick(A, { type: 'sell', blk: 3, bnb: 0.3 })]);
  assert.deepStrictEqual(keysOf(fa.buildFactorMap(A, T0 + 3000)), [1.98, 2], '两笔卖出都在大买之后；距今 = 评估时刻 − 最后一笔卖出的时刻（+1s）');
});
check('B5 锚随新的最大单笔走：买 1.0 → 卖 2 → 买 2.5（之前的卖出不作数）→ 卖 1 笔仍不命中 → 再卖 1 笔命中 2.5', () => {
  const fa = mkFA(); const A = '0xb50000000000000000000000000000000007777';
  fa.registerToken(A, { createdAtMs: T0, totalSupply: 1e9, symbol: 'B5', platform: 'flap' });
  feed(fa, [tick(A, { blk: 1, bnb: 1.0 }), tick(A, { type: 'sell', blk: 2, bnb: 0.2 }), tick(A, { type: 'sell', blk: 3, bnb: 0.2 })]);
  assert.deepStrictEqual(keysOf(fa.buildFactorMap(A, T0 + 3000)), [1.0, 2], '1.0 钱包卖 2 笔：有值（金额线在臂）');
  feed(fa, [tick(A, { blk: 4, bnb: 2.5 })]);
  assert.deepStrictEqual(keysOf(fa.buildFactorMap(A, T0 + 4000)), [0, null], '新最大单笔之后的卖出清零');
  feed(fa, [tick(A, { type: 'sell', blk: 5, ms: 5000, bnb: 0.2 })]);
  assert.deepStrictEqual(keysOf(fa.buildFactorMap(A, T0 + 5000)), [0, null]);
  feed(fa, [tick(A, { type: 'sell', blk: 6, ms: 6000, bnb: 0.2 })]);
  assert.deepStrictEqual(keysOf(fa.buildFactorMap(A, T0 + 6500)), [2.5, 0.5]);
});
check('B6 ★两键恒指同一个钱包（单笔买入额最大者）：不拿「最大的买」去配「最近的卖」', () => {
  const run = (ySellMs) => {
    const fa = mkFA(); const A = '0xb60000000000000000000000000000000007777';
    fa.registerToken(A, { createdAtMs: T0, totalSupply: 1e9, symbol: 'B6', platform: 'flap' });
    feed(fa, [
      tick(A, { blk: 1, ms: 1000, bnb: 1.6, w: '0xx' }), tick(A, { blk: 2, ms: 1000, bnb: 4.0, w: '0xy' }),
      tick(A, { type: 'sell', blk: 10, ms: ySellMs, bnb: 0.6, w: '0xy' }), tick(A, { type: 'sell', blk: 11, ms: ySellMs + 1000, bnb: 0.7, w: '0xy' }),
      tick(A, { type: 'sell', blk: 20, ms: 40000, bnb: 0.3, w: '0xx' }), tick(A, { type: 'sell', blk: 21, ms: 41000, bnb: 0.3, w: '0xx' }),
    ]);
    return fa.buildFactorMap(A, T0 + 42000);
  };
  const f1 = run(40000); // 4B 钱包刚卖完
  assert.deepStrictEqual(keysOf(f1), [4.0, 1]);
  assert.strictEqual(FP.armMmBigBuyerDumping(f1).hit, true);
  const f2 = run(10000); // 4B 钱包 30 秒前就停手了；1.6B 钱包刚在卖
  assert.deepStrictEqual(keysOf(f2), [4.0, 31]);
  assert.strictEqual(FP.armMmBigBuyerDumping(f2).hit, false, '不能拿 1.6B 钱包的「最近卖出」去配 4B 的买入额');
});
check('B7 ★乱序回推序无关（defer 路径：钱包段任意序 applyWalletTick）≡ 直推；且恰计一次', () => {
  const rows = AI_ROWS.map((r, i) => tick(i % 2 ? '0xb7000000000000000000000000000000008888' : '0xb7000000000000000000000000000000007777', { ...r, w: i % 2 ? '0xo' : '0xab1386' }));
  const direct = mkFA(); direct.registerToken(rows[0].token_address, { createdAtMs: T0, totalSupply: 1e9, symbol: 'D', platform: 'flap' });
  direct.registerToken(rows[1].token_address, { createdAtMs: T0, totalSupply: 1e9, symbol: 'E', platform: 'flap' });
  feed(direct, rows);
  const deferred = mkFA(); deferred.registerToken(rows[0].token_address, { createdAtMs: T0, totalSupply: 1e9, symbol: 'D', platform: 'flap' });
  deferred.registerToken(rows[1].token_address, { createdAtMs: T0, totalSupply: 1e9, symbol: 'E', platform: 'flap' });
  feed(deferred, rows, { deferWallet: true });
  const mid = keysOf(deferred.buildFactorMap(rows[0].token_address, T0 + 11900));
  assert.deepStrictEqual(mid, [0, null], '钱包段未到：无值（不冒充）');
  for (const r of [rows[7], rows[0], rows[3], rows[8], rows[1], rows[6], rows[2], rows[4], rows[5]]) deferred.applyWalletTick(r);
  assert.deepStrictEqual(keysOf(deferred.buildFactorMap(rows[0].token_address, T0 + 11900)), keysOf(direct.buildFactorMap(rows[0].token_address, T0 + 11900)));
  assert.deepStrictEqual(keysOf(deferred.buildFactorMap(rows[0].token_address, T0 + 11900)), [1.9943, 0.3]);
});
check('B8 时间键随评估时刻走钟；评估时刻早于最后一笔卖出 → 钳 0 不出负数', () => {
  const fa = mkFA();
  fa.registerToken(AI_ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'AI', platform: 'flap' });
  feed(fa, AI_ROWS.map((r) => tick(AI_ADDR, { ...r, w: '0xab1386' })));
  assert.deepStrictEqual([
    fa.buildFactorMap(AI_ADDR, T0 + 11000).dumpingBuyerLastSellSec,
    fa.buildFactorMap(AI_ADDR, T0 + 11600).dumpingBuyerLastSellSec,
    fa.buildFactorMap(AI_ADDR, T0 + 11900).dumpingBuyerLastSellSec,
    fa.buildFactorMap(AI_ADDR, T0 + 21600).dumpingBuyerLastSellSec,
  ], [0, 0, 0.3, 10]);
  assert.strictEqual(FP.armMmBigBuyerDumping(fa.buildFactorMap(AI_ADDR, T0 + 21600)).hit, true);
  assert.strictEqual(FP.armMmBigBuyerDumping(fa.buildFactorMap(AI_ADDR, T0 + 21700)).hit, false, '超过 10s 已停手');
});
check('B9 tick 无块号 / 无 log 序号时回退到达序计数：链上序到达下结果相同', () => {
  const fa = mkFA(); const A = '0xb90000000000000000000000000000000007777';
  fa.registerToken(A, { createdAtMs: T0, totalSupply: 1e9, symbol: 'B9', platform: 'flap' });
  feed(fa, [tick(A, { blk: 1, noBlk: true, bnb: 1.6 }), tick(A, { type: 'sell', blk: 2, noBlk: true, bnb: 0.3 }), tick(A, { type: 'sell', blk: 3, noBlk: true, bnb: 0.3 })]);
  assert.deepStrictEqual(keysOf(fa.buildFactorMap(A, T0 + 2000)), [1.6, 1]);
});
check('B10 无成交 / 只有买入 / 只有卖出 → 0 / null（有证据零值，裸比较恒不命中）', () => {
  for (const rows of [[], [tick('0xba0000000000000000000000000000000007777', { blk: 1, bnb: 4 })], [tick('0xba0000000000000000000000000000000007777', { type: 'sell', blk: 1, bnb: 4 })]]) {
    const fa = mkFA(); const A = '0xba0000000000000000000000000000000007777';
    fa.registerToken(A, { createdAtMs: T0, totalSupply: 1e9, symbol: 'B10', platform: 'flap' });
    if (rows.length) feed(fa, rows);
    assert.deepStrictEqual(keysOf(fa.buildFactorMap(A, T0 + 2000)), [0, null]);
  }
});

check('B11 ★★等额并列取链上序更早的那笔（乱序回推序无关）：买 2.0 → 卖 2 笔 → 再买 2.0（同额、之后没卖）——锚留在第一笔上，两笔卖出照算；只写「>」时锚会随后到的那笔走', () => {
  const run = (order) => {
    const fa = mkFA(); const A = '0x' + 'b1'.repeat(20);
    fa.registerToken(A, { createdAtMs: T0, totalSupply: 1e9, symbol: 'B11', platform: 'flap' });
    const rows = [
      tick(A, { blk: 1, bnb: 2.0 }), tick(A, { type: 'sell', blk: 2, bnb: 0.3 }), tick(A, { type: 'sell', blk: 3, bnb: 0.3 }),
      tick(A, { blk: 4, bnb: 2.0 }), // 同额再来一笔（真实形状：同一钱包连买几笔同额）
    ];
    feed(fa, rows, { deferWallet: true });
    for (const t of order(rows)) fa.applyWalletTick(t);
    return keysOf(fa.buildFactorMap(A, T0 + 1000));
  };
  assert.deepStrictEqual(run((x) => x), [2.0, 0], '链上序：锚 = 第一笔 2.0，其后卖了两笔');
  assert.deepStrictEqual(run((x) => [...x].reverse()), [2.0, 0], '倒序回推：结果必须相同');
});
check('B12 对照：那笔同额买单之后再卖才够两笔的形状——两笔卖出都排在锚之后才算（锚不随后来的同额买单走，是「最早那笔之后卖过」的口径）', () => {
  const fa = mkFA(); const A = '0x' + 'b1'.repeat(20);
  fa.registerToken(A, { createdAtMs: T0, totalSupply: 1e9, symbol: 'B12', platform: 'flap' });
  feed(fa, [tick(A, { blk: 1, bnb: 2.0 }), tick(A, { blk: 2, bnb: 2.0 }), tick(A, { type: 'sell', blk: 3, bnb: 0.3 })]);
  assert.deepStrictEqual(keysOf(fa.buildFactorMap(A, T0 + 1000)), [0, null], '锚之后只卖了一笔：不够');
});

console.log('C. 显式激活约束 + 与做市三门联调');
const HIT = { dumpingBuyerMaxBuyBnb: 1.9943, dumpingBuyerLastSellSec: 0.3 };
check('C1 常规模式（无 armAllow）：只算展示 hit=true / activated=false / blocked=false；加不加本臂键，结论逐位不变', () => {
  const withKey = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: HIT });
  assert.deepStrictEqual(triple(withKey, ARM), [true, false, false]);
  assert.ok(!withKey.arms.includes(ARM));
  const noKey = FP.evaluateFactorPreBuy(cleanSnapshot(), {});
  assert.deepStrictEqual([withKey.pass, withKey.reason, withKey.arms], [noKey.pass, noKey.reason, noKey.arms]);
});
check('C2 cheatOnly 不激活（显式激活臂不进常规臂链）', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armClass: 'cheat', trendFactors: HIT });
  assert.deepStrictEqual(triple(r, ARM), [true, false, false]);
  assert.strictEqual(r.pass, true);
});
check('C3 armed 模式（armAllow 含本臂）：命中 → 拒 reason=mm_big_buyer_dumping；线附近 1.4999 → 放行；已停手（2.0B / 30s 前）→ 放行；门行 hit/activated/blocked 全真', () => {
  const rHit = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: HIT, armAllow: [ARM] });
  assert.strictEqual(rHit.pass, false);
  assert.strictEqual(rHit.reason, ARM);
  assert.deepStrictEqual(rHit.arms, [ARM]);
  assert.deepStrictEqual(triple(rHit, ARM), [true, true, true]);
  const rOk = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { dumpingBuyerMaxBuyBnb: 1.4999, dumpingBuyerLastSellSec: 0.3 }, armAllow: [ARM] });
  assert.strictEqual(rOk.pass, true);
  assert.deepStrictEqual(triple(rOk, ARM), [false, true, false]);
  const rStale = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { dumpingBuyerMaxBuyBnb: 2.0, dumpingBuyerLastSellSec: 30 }, armAllow: [ARM] });
  assert.strictEqual(rStale.pass, true, '已停手不拦');
  assert.deepStrictEqual(triple(rStale, ARM), [false, true, false]);
});
check('C4 与做市卖压门 / 臭名钱包门 / 巨大购买块门同清单：链序=卖压门 → 臭名门 → 巨大购买块 → 本臂；差集可撤', () => {
  const allow = ['mm_heavy_sell_pressure', 'mm_notorious_holder', PREV, ARM];
  const all = { ...HIT, blkNetBuyRatioPct: -20, currentVsLaunchPct: 150, notoriousWalletCircPct: 15, notoriousWalletSupplyPct: 10, maxBlockBuyBnb: 5.9702 };
  const first = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, trendFactors: all });
  assert.strictEqual(first.reason, 'mm_heavy_sell_pressure', '领拒因=链序在前的臂');
  assert.deepStrictEqual(first.arms, allow);
  const gb = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, trendFactors: { maxBlockBuyBnb: 5.9702, ...HIT } });
  assert.strictEqual(gb.reason, PREV, '巨大购买块门链序在本臂之前');
  const only = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, trendFactors: HIT });
  assert.strictEqual(only.reason, ARM, '前三门未命中时本臂领拒');
  const ex = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, armExempt: [ARM], trendFactors: HIT });
  assert.strictEqual(ex.pass, true);
  assert.deepStrictEqual(triple(ex, ARM), [true, false, false]);
});
check('C5 resolveGateActivation 透传：做市 policy 四臂清单原样进 fpActiveArms', () => {
  const act = GL.resolveGateActivation({ factorCheckArms: 'skip', factorCheckArmActivate: ['mm_heavy_sell_pressure', 'mm_notorious_holder', PREV, ARM], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
  assert.strictEqual(act.fp, 'skip');
  assert.deepStrictEqual(act.fpActiveArms, ['mm_heavy_sell_pressure', 'mm_notorious_holder', PREV, ARM]);
});

console.log('D. 门行展示 / 探针 / 透传 / 镜像');
check('D1 门行次末位=mm_big_buyer_dumping（FP75 起末位=前期买家已跑光臂；巨大购买块退为第三位）；label / 读数 / 判据线 / 类别=出货；已停手有标注', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: HIT, armAllow: [ARM] });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (83)], ARM);
  assert.strictEqual(ids[ids.length - (84)], 'mm_double_giant_block');
  assert.strictEqual(ids[ids.length - (85)], PREV);
  assert.strictEqual(ids[ids.length - (86)], 'mm_notorious_holder');
  assert.strictEqual(ids[ids.length - (82)], 'prior_buyers_gone');
  assert.strictEqual(ids[ids.length - (81)], 'mm_pure_pair_share');
  assert.strictEqual(ids[ids.length - (80)], 'mm_fast_block_pull');
  assert.strictEqual(ids[ids.length - (79)], 'mm_pulse_leg');
  assert.strictEqual(ids[ids.length - (78)], 'mm_burst_then_dry');
  assert.strictEqual(ids[ids.length - (77)], 'mm_holder_stall');
  assert.strictEqual(ids[ids.length - (74)], 'mm_multi_wallet_bundle');
  const row = r.gates.find((g) => g.id === ARM);
  assert.strictEqual(row.label, '出货·大单钱包已开始出货');
  assert.ok(row.value.includes('1.99') && row.value.includes('0.3s'), row.value);
  assert.ok(!row.value.includes('已停手'), row.value);
  assert.ok(row.line.includes('>=1.5B') && row.line.includes('>=2笔') && row.line.includes('<=10s'), row.line);
  assert.strictEqual(row.category, 'dumping');
  const stale = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { dumpingBuyerMaxBuyBnb: 2.0, dumpingBuyerLastSellSec: 30 }, armAllow: [ARM] });
  assert.ok(stale.gates.find((g) => g.id === ARM).value.includes('已停手'), stale.gates.find((g) => g.id === ARM).value);
});
check('D2 键缺席时门行读数如实「-」而非 0（不冒充有证据）', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  const row = r.gates.find((g) => g.id === ARM);
  assert.strictEqual(row.hit, false);
  assert.ok(row.value.includes('最大单笔买入-') && row.value.includes('最近一笔卖出距今-'), row.value);
});
check('D3 getFactorKeys 探针含两键 / FactorBuilder 透传 / ConditionEvaluator 可用于条件串（null 裸比较恒假=fail-open 方向）', () => {
  const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator.js');
  const keys = mkFA().getFactorKeys();
  assert.ok(keys.has('dumpingBuyerMaxBuyBnb') && keys.has('dumpingBuyerLastSellSec'));
  const built = buildFactorValuesForTimeSeries({ dumpingBuyerMaxBuyBnb: 5.9702, dumpingBuyerLastSellSec: 0.3 });
  assert.strictEqual(built.dumpingBuyerMaxBuyBnb, 5.9702);
  assert.strictEqual(built.dumpingBuyerLastSellSec, 0.3);
  const empty = buildFactorValuesForTimeSeries({});
  assert.strictEqual(empty.dumpingBuyerMaxBuyBnb, null);
  assert.strictEqual(empty.dumpingBuyerLastSellSec, null);
  const ev = new ConditionEvaluator();
  const cond = 'dumpingBuyerMaxBuyBnb >= 1.5 AND dumpingBuyerLastSellSec <= 10';
  assert.strictEqual(ev.validateCondition(cond, keys).valid, true);
  assert.strictEqual(ev.evaluate(cond, HIT), true);
  assert.strictEqual(ev.evaluate('dumpingBuyerMaxBuyBnb >= 1.5', { dumpingBuyerMaxBuyBnb: null }), false);
});
check('D4 信号页类别镜像对锁（键序=紧跟 mm_giant_buy_block）+ 接线源码锁', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_giant_buy_block:\s*'organized',[\s\S]*?mm_double_giant_block:\s*'organized',[\s\S]*?mm_big_buyer_dumping:\s*'dumping',/.test(js), '镜像键序须与后端类别表一致');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(src.includes('...mmGiantBuyBlockCode, ...mmDoubleGiantBlockCode, ...mmBigBuyerDumpingCode, ...priorBuyersGoneCode, ...mmPurePairShareCode, ...mmFastBlockPullCode, ...mmPulseLegCode, ...mmBurstThenDryCode, ...mmHolderStallCode, ...highHoldPeakDryCode, ...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'), 'onlyHits 接线');
  assert.ok(src.includes('mmGiantBuyBlock, mmDoubleGiantBlock, mmBigBuyerDumping, priorBuyersGone, mmPurePairShare, mmFastBlockPull, mmPulseLeg, mmBurstThenDry, mmHolderStall, highHoldPeakDry, highHoldLongGap, mmMultiWalletBundle, highHoldChg60Band, mmExactRoundtrip, mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss'), 'buildFactorGates 接线');
  assert.ok(src.includes("const mmBigBuyerDumping = evalArm('mm_big_buyer_dumping', () => armMmBigBuyerDumping(opts.trendFactors || null));"), '臂读 fire 因子表');
  const faSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(faSrc.includes('if (bnbAmount > _r.mb || (bnbAmount === _r.mb && _seq < _r.ms)) { _r.mb = bnbAmount; _r.ms = _seq; }'), 'FA 写点：单笔最大买入与其链上序键（等额并列取链上序更早的那笔）');
  assert.ok(faSrc.includes('            this._dumpTouch(state, walletAddr);'), 'FA 写点后维护最佳出货钱包指针');
  assert.ok(faSrc.includes('const _dumpBest = state._dumpBest;'), 'FA 读点：读指针（O(1)，不扫钱包表）');
  assert.ok(faSrc.includes('dumpingBuyerMaxBuyBnb: _dumpBest ? parseFloat(_dumpBest.mb.toFixed(4)) : 0,'), 'FA 读点：两键是普通键（字面量里不能放对象展开，见 _test_fa_factor_map_hot_path）');
});

console.log(`_test_mm_big_buyer_dumping_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
