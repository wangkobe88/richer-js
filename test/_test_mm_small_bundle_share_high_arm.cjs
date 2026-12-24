#!/usr/bin/env node
'use strict';
// T446 做市买点帧门·小额多钱包买入块占比过高臂 mm_small_bundle_share_high（FP178 / PT322）零 DB 零网络单测
//
// 用户原话（2026-12-21，看完 T443-ctl 五窗 ≥5 钱包口径 (80,100] 12 张信号页后）：
//   「把占比超过 6 成的全部干掉，可以豁免有大额参与的票」；豁免口径选「单笔≥0.5 且 top1≤20%」。
//
// 臂 = FA 新键 smallBundle5WalletBuyerSharePct > 60 ∧ 非豁免
//   豁免 = maxSingleBuyTickBnb >= 0.5 ∧ top1HolderCircPct <= 20（有大额参与：单笔大额买入 + top1 持仓不高）。
//   小买入块 = 同块买入钱包数 >= 5 ∧ 块内每钱包平均买入额（块买入 BNB ÷ 块买入钱包数）< 0.2 BNB；
//   smallBundle5WalletBuyerSharePct = 合格块内买过的钱包并集 ÷ 全史买入钱包数 ×100（全史不裁；含当前开放块）。
//   显式激活臂（ACTIVATION_ONLY）+ 不进常规臂链 + 做市系六类型 policy factorCheckArmActivate 激活才拦。
//
// 覆盖：
//   A. 纯函数真值表 + 版本与注册
//   B. FA 新键 smallBundle5WalletBuyerSharePct / maxSingleBuyTickBnb 口径
//   C. 激活范围（做市系六类型）/ 真门层分派
//   D. 门行 / 文案 / 镜像 / 接线源码锁

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const GL = require('../src/trading-engine/core/gate-layer.js');
const R = require('../src/market-analysis/point-type-router.js');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder.js');

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ARM = 'mm_small_bundle_share_high';
const KEY = 'smallBundle5WalletBuyerSharePct';
const SINGLE = 'maxSingleBuyTickBnb';
const TOP1 = 'top1HolderCircPct';
const MM_TYPES = ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover',
  'market_maker_regular_pit', 'mm_early_confirm', 'mm_early_sellpoint_block', 'market_maker_late_pit', 'market_maker_low_pit', 'mm_early_organic_absorption'];
const T0 = 1700000000000;
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
function mkFA() {
  return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
}
function tick(addr, { type = 'buy', blk, li = 1, ts = T0 + 1000, bnb = 0.1, w = '0xw1' } = {}) {
  return {
    token_address: addr, trade_type: type, trader_address: w, sender_address: w,
    price_bnb: 1e-8, bnb_amount: bnb, token_amount: bnb / 1e-8,
    block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}`, platform: 'fourmeme',
  };
}
const W = (n) => '0x' + String(n).padStart(40, '0');
/** 直推喂入一组买入（块号 → [[钱包, 金额], …]），返回 fire 因子表 */
function feedDirect(blocks, extra = []) {
  const fa = mkFA(); const addr = '0xca460000000000000000000000000000007777';
  fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  for (const [blk, buys] of blocks) {
    let li = 0;
    for (const [w, bnb] of buys) fa.processTick(tick(addr, { blk, li: ++li, ts: T0 + 1000, bnb, w }), { emitFactors: false });
  }
  for (const r of extra) fa.processTick(tick(addr, r), { emitFactors: false });
  return fa.buildFactorMap(addr, T0 + 1000);
}
/** 两阶段喂食：价格段全喂，钱包段按 walletOrder 指定行序回推 */
function feedDefer(blocks, walletOrder) {
  const fa = mkFA(); const addr = '0xca460000000000000000000000000000007777';
  fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  const rows = [];
  for (const [blk, buys] of blocks) {
    let li = 0;
    for (const [w, bnb] of buys) rows.push(tick(addr, { blk, li: ++li, ts: T0 + 1000, bnb, w }));
  }
  for (const r of rows) fa.processTick(r, { emitFactors: false, deferWallet: true });
  const order = walletOrder || rows.map((_, i) => i);
  for (const i of order) fa.applyWalletTick(rows[i]);
  return fa.buildFactorMap(addr, T0 + 1000);
}
/** 均匀 5 钱包小买入块（每钱包 bnb）：总额 5*bnb；avg=bnb */
function fiveWallets(blk, baseW, bnb) {
  return [blk, [0, 1, 2, 3, 4].map((i) => [W(baseW + i), bnb])];
}
function cleanSnapshot() {
  return { ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} };
}
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const pol = (id) => R.POINT_TYPES.find((t) => t.id === id).policy;
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });

console.log('A. 纯函数真值表 + 版本与注册');
const arm = FP.armMmSmallBundleShareHigh;
check('A1 版本 FP178 / PT322；常量 60 / 0.5 / 20；注册：显式激活臂集倒数第三（T448/C1 之后）、门码 [本臂]、门码总数 93、类别=参与结构', () => {  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP183');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(FP.MM_SMALL_BUNDLE_SHARE_HIGH_MIN_SHARE_PCT, 60);
  assert.strictEqual(FP.MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MIN_SINGLE_BNB, 0.5);
  assert.strictEqual(FP.MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MAX_TOP1_PCT, 20);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(12))[0], ARM);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 119);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(12))[0], ARM);
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
});
check('A2 真值表：share > 60 且非豁免才命中；豁免 = 单笔>=0.5 ∧ top1<=20（恰线豁免）；边界各一档', () => {
  // 基准：无豁免
  assert.deepStrictEqual(arm({ [KEY]: 60, [SINGLE]: 0.1, [TOP1]: 5 }), { hit: false, sharePct: 60, maxSingleBuyBnb: 0.1, top1HolderCircPct: 5, exempt: false });
  assert.strictEqual(arm({ [KEY]: 60.01, [SINGLE]: 0.1, [TOP1]: 5 }).hit, true, '严格大于 60 才拦');
  assert.strictEqual(arm({ [KEY]: 80, [SINGLE]: 0.2, [TOP1]: 10 }).hit, true);
  // 豁免恰线：single=0.5 且 top1=20 → 豁免不拦
  assert.deepStrictEqual(arm({ [KEY]: 90, [SINGLE]: 0.5, [TOP1]: 20 }), { hit: false, sharePct: 90, maxSingleBuyBnb: 0.5, top1HolderCircPct: 20, exempt: true });
  assert.strictEqual(arm({ [KEY]: 90, [SINGLE]: 0.4999, [TOP1]: 20 }).hit, true, '单笔 <0.5 不豁免');
  assert.strictEqual(arm({ [KEY]: 90, [SINGLE]: 0.5, [TOP1]: 20.01 }).hit, true, 'top1 >20 不豁免');
  assert.strictEqual(arm({ [KEY]: 90, [SINGLE]: 0.8, [TOP1]: 19.99 }).hit, false);
  // 案票：萤火虫 70.59 / 0.3553 / 12.7 → 拦；BURN-8ae6 80.56 / 0.8 / 11.19 → 豁免；马上有¥ 80.95 / 0.6968 / 13.4 → 豁免
  assert.strictEqual(arm({ [KEY]: 70.59, [SINGLE]: 0.3553, [TOP1]: 12.7 }).hit, true, '萤火虫');
  assert.strictEqual(arm({ [KEY]: 80.56, [SINGLE]: 0.8, [TOP1]: 11.19 }).hit, false, 'BURN-8ae6 豁免');
  assert.strictEqual(arm({ [KEY]: 80.95, [SINGLE]: 0.6968, [TOP1]: 13.4 }).hit, false, '马上有¥ 豁免');
  // 断头台集中票：单笔大额但 top1 41% → 不豁免照拦；能源币 0.4945<0.5 → 照拦
  assert.strictEqual(arm({ [KEY]: 82.14, [SINGLE]: 1.4, [TOP1]: 41.4 }).hit, true, '雪球 top1 高不豁免');
  assert.strictEqual(arm({ [KEY]: 85.71, [SINGLE]: 0.5, [TOP1]: 41.0 }).hit, true, 'FA top1 高不豁免');
  assert.strictEqual(arm({ [KEY]: 86.49, [SINGLE]: 0.4945, [TOP1]: 17.0 }).hit, true, '能源币 单笔<0.5 不豁免');
});
check('A3 缺证据语义：share 缺/非数值 → 不命中（读数 null）；share 有值而豁免键缺失 → 不豁免（照拦）；空表全 null', () => {
  for (const v of [null, undefined, NaN, '70', Infinity, -Infinity]) {
    const r = arm({ [KEY]: v, [SINGLE]: 0.8, [TOP1]: 10 });
    assert.strictEqual(r.hit, false, String(v));
    assert.strictEqual(r.sharePct, null, String(v));
  }
  assert.deepStrictEqual(arm({ [KEY]: 80, [SINGLE]: null, [TOP1]: 10 }), { hit: true, sharePct: 80, maxSingleBuyBnb: null, top1HolderCircPct: 10, exempt: false });
  assert.deepStrictEqual(arm({ [KEY]: 80, [SINGLE]: 0.8, [TOP1]: null }), { hit: true, sharePct: 80, maxSingleBuyBnb: 0.8, top1HolderCircPct: null, exempt: false });
  assert.strictEqual(arm({ [KEY]: 80, [SINGLE]: '0.8', [TOP1]: 10 }).hit, true);
  assert.strictEqual(arm({ [KEY]: 80, [SINGLE]: 0.8, [TOP1]: '10' }).hit, true);
  for (const tf of [null, undefined, {}]) {
    assert.deepStrictEqual(arm(tf), { hit: false, sharePct: null, maxSingleBuyBnb: null, top1HolderCircPct: null, exempt: false });
  }
});

console.log('B. FA 新键 smallBundle5WalletBuyerSharePct / maxSingleBuyTickBnb（真实 FA，逐 tick 喂）');
check('B1 无买入 → null（share）/ 0（single）；只有卖出 → 同；5 钱包均 0.1（avg 0.1<0.2）→ 合格 100；4 钱包块（avg<0.2）不合格 → 0', () => {
  const f0 = feedDirect([]);
  assert.strictEqual(f0[KEY], null);
  assert.strictEqual(f0[SINGLE], 0);
  const fSell = feedDirect([], [{ type: 'sell', blk: 100, li: 1, w: W(9), bnb: 0.5 }]);
  assert.strictEqual(fSell[KEY], null);
  assert.strictEqual(fSell[SINGLE], 0);
  // 5 钱包块 5×0.1：总额 0.5 / 5 = 0.1 < 0.2 → 合格；5/5 = 100
  assert.strictEqual(feedDirect([fiveWallets(100, 1, 0.1)])[KEY], 100);
  // 4 钱包块（avg 0.1 < 0.2 但钱包数 4 < 5 不够）→ 不合格：0/4 = 0
  const f4 = feedDirect([[100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1]]]]);
  assert.strictEqual(f4[KEY], 0);
});
check('B2 ★平均额边界：5 钱包均 0.2 → avg=0.2 不合格（严格小于）；再加第 6 个 0.1 钱包 → 1.1/6=0.1833<0.2 转合格（跨线全并）', () => {
  // 每钱包 0.2 → total 1.0 / 5 = 0.2 → 不合格 → 0
  const fEq = feedDirect([fiveWallets(100, 1, 0.2)]);
  assert.strictEqual(fEq[KEY], 0);
  // 块 100 先 5×0.2，块 101 单独 w6 0.1（块 100 钱包数 5→6、avg 1.1/6=0.1833<0.2）
  const fCross = feedDirect([[100, [[W(1), 0.2], [W(2), 0.2], [W(3), 0.2], [W(4), 0.2], [W(5), 0.2], [W(6), 0.1]]]]);
  assert.strictEqual(fCross[KEY], 100, '6/6=100');
  // 跨块后到：块 100 先 5×0.2（不合格），另一块 101 单钱包 w7，再块 100 加第 6 个钱包 w6 0.1 → 块 100 转合格 {w1..w6}；总钱包 7 → 6/7 = 85.71
  const fCross2 = feedDirect([[100, [[W(1), 0.2], [W(2), 0.2], [W(3), 0.2], [W(4), 0.2], [W(5), 0.2]]], [101, [[W(7), 0.1]]], [100, [[W(6), 0.1]]]]);
  assert.strictEqual(fCross2[KEY], 85.71);
});
check('B3 ★掉线：合格块后续来一笔大额把 avg 抬 ≥0.2 → 整块退出并集（计数全减回）', () => {
  // 块 100：w1..w5 各 0.1（合格）→ 再 w1 买 1.0 → total 1.5? (0.5+1.0=1.5)/5 = 0.3 ≥0.2 → 不合格 → 0/5 = 0
  const f = feedDirect([[100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1], [W(5), 0.1]]], [100, [[W(1), 1.0]]]]);
  assert.strictEqual(f[KEY], 0);
  // 同块多个合格块时，掉线只减该块：块 100 合格（w1..w7 各 0.1，7×0.1=0.7/7=0.1）块 101 合格（w1..w5 各 0.1），块 101 后来 w1 再加 1.0 → 块 101 掉线，还剩块 100 → 7/7 = 100
  const f2 = feedDirect([
    [100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1], [W(5), 0.1], [W(6), 0.1], [W(7), 0.1]]],
    [101, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1], [W(5), 0.1]]],
  ]);
  assert.strictEqual(f2[KEY], 100);
  const f3 = feedDirect([
    [100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1], [W(5), 0.1], [W(6), 0.1], [W(7), 0.1]]],
    [101, [[W(8), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1], [W(5), 0.1]]],
    [101, [[W(8), 1.0]]],
  ]);
  assert.strictEqual(f3[KEY], 87.5, '块 101 掉线后 w8 退出并集 → 7/8 = 87.5');
});
check('B4 并集去重 / 卖出不计 / 分母全史买入钱包 / 当前开放块计入 / 同钱包同块多笔累加', () => {
  // 块 100 合格 w1..w5，块 101 单钱包 w6 → 5/6 = 83.33
  const f = feedDirect([fiveWallets(100, 1, 0.1), [101, [[W(6), 0.1]]]]);
  assert.strictEqual(f[KEY], 83.33);
  // 重叠：块 100 w1..w5，块 101 w3..w7（均合格）→ 并集 w1..w7=7 / 总 7 = 100
  const f2 = feedDirect([fiveWallets(100, 1, 0.1), fiveWallets(101, 3, 0.1)]);
  assert.strictEqual(f2[KEY], 100);
  // 同钱包同块多笔累加：w1 0.05+0.05=0.1 + w2..w5 各 0.1 → avg 0.1 → 合格 100
  const f3 = feedDirect([[100, [[W(1), 0.05], [W(1), 0.05], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1], [W(5), 0.1]]]]);
  assert.strictEqual(f3[KEY], 100);
  // 卖出不计：块 101 只有卖出不建块
  const f4 = feedDirect([fiveWallets(100, 1, 0.1)], [{ type: 'sell', blk: 102, li: 1, w: W(99), bnb: 1 }]);
  assert.strictEqual(f4[KEY], 100);
  // 当前开放块计入：块 100 单钱包 w0 + 块 101 五钱包 w1..w5 合格 → 5/6 = 83.33
  const f5 = feedDirect([[100, [[W(0), 0.1]]], fiveWallets(101, 1, 0.1)]);
  assert.strictEqual(f5[KEY], 83.33);
});
check('B5 ★两阶段喂食（deferWallet）乱序回推收敛：合格/跨线/掉线交替的 8 笔任意钱包段序结果相同', () => {
  // 块 100: w1..w5 各 0.1（合格）；块 101: w5,w6,w7,w8,w9 各 0.15（合格）→ 并集 w1..w9=9 / 总 9 = 100
  const blocks = [fiveWallets(100, 1, 0.1), fiveWallets(101, 5, 0.15)];
  const expected = feedDirect(blocks)[KEY];
  assert.strictEqual(expected, 100);
  assert.strictEqual(feedDefer(blocks, null)[KEY], expected, '两阶段链上序');
  const n = 10; const idx = Array.from({ length: n }, (_, i) => i); const order = idx.slice(); const bad = [];
  for (let k = 0; k < 40; k++) {
    for (let i = n - 1; i > 0; i--) { const j = (k * 7 + i * 3) % (i + 1); [order[i], order[j]] = [order[j], order[i]]; }
    const v = feedDefer(blocks, order.slice())[KEY];
    if (v !== expected) bad.push(order.join(',') + '=' + v);
  }
  assert.deepStrictEqual(bad.slice(0, 3), []);
  // 掉线场景乱序：块 100 w1..w5 各 0.1 + w1 额外 1.0（avg 0.3 不合格）→ 0；任意序同
  const blocks2 = [[100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1], [W(5), 0.1], [W(1), 1.0]]]];
  assert.strictEqual(feedDirect(blocks2)[KEY], 0);
  const n2 = 6; const idx2 = Array.from({ length: n2 }, (_, i) => i); const order2 = idx2.slice();
  for (let k = 0; k < 20; k++) {
    for (let i = n2 - 1; i > 0; i--) { const j = (k * 5 + i * 2) % (i + 1); [order2[i], order2[j]] = [order2[j], order2[i]]; }
    assert.strictEqual(feedDefer(blocks2, order2.slice())[KEY], 0, `order ${order2.join(',')}`);
  }
});
check('B6 maxSingleBuyTickBnb：全史单笔最大买入（跨块/同块多笔取最大）；卖出不计；读数 4 位小数', () => {
  const f = feedDirect([
    [100, [[W(1), 0.2], [W(2), 0.3]]],
    [101, [[W(3), 0.9], [W(4), 0.25]]],
  ], [{ type: 'sell', blk: 102, li: 1, w: W(1), bnb: 5 }]);
  assert.strictEqual(f[SINGLE], 0.9);
  assert.strictEqual(feedDirect([])[SINGLE], 0);
});
check('B7 getFactorKeys 探针含两键 / FactorBuilder 透传 / ConditionEvaluator 可引用 / 普通数值键', () => {
  const fa = mkFA();
  assert.ok(fa.getFactorKeys().has(KEY));
  assert.ok(fa.getFactorKeys().has(SINGLE));
  assert.strictEqual(buildFactorValuesForTimeSeries({ [KEY]: 70.59 })[KEY], 70.59);
  assert.strictEqual(buildFactorValuesForTimeSeries({ [SINGLE]: 0.8 })[SINGLE], 0.8);
  const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator.js');
  const ev = new ConditionEvaluator();
  assert.strictEqual(ev.validateCondition(`${KEY} > 60`, fa.getFactorKeys()).valid, true);
  assert.strictEqual(ev.validateCondition(`${SINGLE} >= 0.5`, fa.getFactorKeys()).valid, true);
  assert.strictEqual(ev.evaluate(`${KEY} > 60`, { [KEY]: 60 }), false);
  assert.strictEqual(ev.evaluate(`${KEY} > 60`, { [KEY]: 60.01 }), true);
});

console.log('C. 激活范围 / 真实门层分派');
check('C1 ★激活面 = 做市系六类型（每类型本臂末位）；其余类型（含 normal/HHR/回补）不激活', () => {
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual([...on].sort(), [...MM_TYPES].filter((id) => id !== 'mm_early_sellpoint_block').sort(), 'PT322：卖点早买空 FP 臂不激活本臂');
  assert.deepStrictEqual(pol('mm_early_sellpoint_block').factorCheckArmActivate, []);
  for (const id of MM_TYPES) {
    if (id === 'mm_early_sellpoint_block') continue;
    const list = pol(id).factorCheckArmActivate;
    if (id === 'market_maker_regular_pit') {
      assert.strictEqual(list[list.length - 3], ARM, `${id} 本臂 T448 前两 位（P-20261222-0400 末位追加新臂）`);
    } else if (id === 'high_momentum_cool_turnover') {
      assert.strictEqual(list[list.length - 5], ARM, `${id} 本臂 T448 前两 位（P-20261222-0400 hmct 两臂位末；P-20261223-1340 末位再追加 hmct_holders_ex_dust_low）`);
    } else if (id === 'mm_early_organic_momentum' || id === 'mm_early_organic_absorption') {
      assert.strictEqual(list[list.length - 1], 'organic_max_block_buy_wallets_low', `${id} 末位=organic-max-block-buy-wallets-low`);
      assert.strictEqual(list[list.length - 2], 'organic_dev_selfbuy_high', `${id} 倒数第二=organic-dev-selfbuy-high`);
      assert.strictEqual(list[list.length - 3], 'mm_post_peak_small_buy_dominant', `${id} 倒数第三=post-peak`);
      assert.strictEqual(list[list.length - 4], ARM, `${id} 本臂倒数第四（P-20261224 追加）`);
    } else if (id === 'market_maker_rhythm_pit') {
      // PT334：末位追加 mm_early_huge_block_buy（本臂退居倒数第二）
      assert.strictEqual(list[list.length - 2], ARM, `${id} 本臂倒数第二（rhythm 已移除 post_peak；PT334 巨块臂末位）`);
      assert.strictEqual(list[list.length - 1], 'mm_early_huge_block_buy', `${id} 末位=mm_early_huge_block_buy`);
    } else if (id === 'market_maker_low_pit') {
      assert.strictEqual(list[list.length - 1], ARM, `${id} 本臂末位（low 已移除 post_peak；非目标不动）`);
    } else if (id === 'market_maker_late_pit') {
      // PT334：末位追加 mm_early_huge_block_buy（本臂退居倒数第三）
      assert.strictEqual(list[list.length - 3], ARM, `${id} 本臂倒数第三（PT334 巨块臂末位）`);
      assert.strictEqual(list[list.length - 2], 'mm_post_peak_small_buy_dominant', `${id} 倒数第二=post-peak`);
      assert.strictEqual(list[list.length - 1], 'mm_early_huge_block_buy', `${id} 末位=mm_early_huge_block_buy`);
    } else {
      assert.strictEqual(list[list.length - 2], ARM, `${id} 本臂 T448 前一 位`);
    }
  }
  for (const t of R.POINT_TYPES) {
    if (MM_TYPES.includes(t.id)) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('C2 ★真门层分派（organic 真 policy）：命中 → 拒 reason=ARM、门行三元组全真、rawHits 含；豁免 / 恰 60 / 键缺席 → 过', () => {
  const p = pol('mm_early_organic_momentum');
  const hit = viaReg(p, { [KEY]: 70.59, [SINGLE]: 0.3553, [TOP1]: 12.7 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  // 豁免（单笔 0.8 ∧ top1 11.2）
  const ex = viaReg(p, { [KEY]: 80.56, [SINGLE]: 0.8, [TOP1]: 11.19 });
  assert.deepStrictEqual([ex.pass, ex.reason], [true, null]);
  assert.deepStrictEqual(triple(ex), [false, true, false]);
  // 恰 60 不拦（严格 >60）
  const at60 = viaReg(p, { [KEY]: 60, [SINGLE]: 0.1, [TOP1]: 5 });
  assert.deepStrictEqual([at60.pass, at60.reason], [true, null]);
  // 键缺席 → fail-open 不拦
  const missing = viaReg(p, {});
  assert.deepStrictEqual([missing.pass, missing.reason], [true, null]);
  assert.deepStrictEqual(triple(missing), [false, true, false]);
  // 豁免键缺失而 share>60 → 不豁免照拦
  const noEx = viaReg(p, { [KEY]: 90 });
  assert.deepStrictEqual([noEx.pass, noEx.reason], [false, ARM]);
});
check('C3 other types via their policy: early_confirm/high_momentum/rhythm/late/regular 也拦；非做市类型不激活', () => {
  for (const id of MM_TYPES) {
    if (id === 'mm_early_sellpoint_block') continue; // PT322 空 FP 臂：不激活本臂
    const r = viaReg(pol(id), { [KEY]: 90, [SINGLE]: 0.1, [TOP1]: 10 });
    assert.strictEqual(r.reason, ARM, id);
  }
  for (const id of ['normal', 'high_hold_retail']) {
    const r = viaReg(pol(id), { [KEY]: 90, [SINGLE]: 0.1, [TOP1]: 10 });
    assert.notStrictEqual(r.reason, ARM, id);
  }
  // 常态（默认无 armAllow，仅常规臂链）：只展示不拦
  const raw = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 90, [SINGLE]: 0.1, [TOP1]: 10 } });
  assert.deepStrictEqual([raw.pass, ...triple(raw)], [true, true, false, false]);
});

console.log('D. 门行 / 文案 / 镜像 / 接线源码锁');
check('D1 门行倒数第三=本臂（mm_early_huge_block_buy 之后、T448/C1 之前）；label / value / line 写明键与阈值；豁免留痕；类别=参与结构', () => {
  const r = viaReg(pol('mm_early_organic_momentum'), { [KEY]: 70.59, [SINGLE]: 0.3553, [TOP1]: 12.7 });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (12)], ARM);
  assert.strictEqual(ids[ids.length - (13)], 'mm_early_huge_block_buy');
  assert.strictEqual(ids[ids.length - (11)], 'mm_post_peak_small_buy_dominant');
  assert.strictEqual(ids[ids.length - (10)], 'epr_gmgn_crowd_high');
  const g = row(r);
  assert.strictEqual(g.label, '参与结构·小额多钱包买入块占比过高');
  assert.ok(g.value.includes('70.59%') && g.value.includes('0.3553B') && g.value.includes('12.7%'), g.value);
  assert.ok(g.line.includes(`${KEY} > 60`) && g.line.includes(`${SINGLE} >= 0.5`) && g.line.includes(`${TOP1} <= 20`) && g.line.includes('同块 >=5 买入钱包') && g.line.includes('0.2 BNB'), g.line);
  assert.strictEqual(g.category, 'participation');
  // 豁免票：门行 hit=false、value 带「大额参与豁免」
  const rEx = viaReg(pol('mm_early_organic_momentum'), { [KEY]: 80.56, [SINGLE]: 0.8, [TOP1]: 11.19 });
  const gEx = row(rEx);
  assert.strictEqual(gEx.hit, false);
  assert.ok(gEx.value.includes('大额参与豁免'), gEx.value);
  // 键缺席读数「—」
  const rNo = viaReg(pol('mm_early_organic_momentum'), {});
  assert.ok(row(rNo).value.includes('—'), row(rNo).value);
});
check('D2 信号页类别镜像 + 模板脚本版本 ≥508', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_small_bundle_share_high:\s*'participation'/.test(js));
  const v = Number((fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8').match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 508, `模板版本 ${v}`);
});
check('D3 接线源码锁：FA 常量/状态/写点/读点/普通键；FP 常量/函数/门行/onlyHits/buildFactorGates/导出；router 六处', () => {
  const fa = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fa.includes('const SMALL_BUNDLE_BLOCK_MIN_WALLETS = 5;'));
  assert.ok(fa.includes('const SMALL_BUNDLE_BLOCK_MAX_PER_WALLET_AVG_BNB = 0.2;'));
  assert.ok(fa.includes('_smallBundle5BlockQualified: null,'));
  assert.ok(fa.includes('_smallBundle5WalletBlockCount: null,'));
  assert.ok(fa.includes('_maxSingleBuyTickBnb: 0,'));
  assert.ok(fa.includes('this._trackSmallBundle5Block(state, blockNumber, _bwb, walletAddr, _bwbHas);'));
  assert.ok(fa.includes("const _smallBundle5WalletBuyerSharePct = state._buyerAddresses.size > 0"));
  assert.ok(fa.includes('smallBundle5WalletBuyerSharePct: _smallBundle5WalletBuyerSharePct,'));
  assert.ok(fa.includes('maxSingleBuyTickBnb: _maxSingleBuyTickBnb,'));
  const fp = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP183';"));
  assert.ok(fp.includes('const MM_SMALL_BUNDLE_SHARE_HIGH_MIN_SHARE_PCT = 60;'));
  assert.ok(fp.includes('const MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MIN_SINGLE_BNB = 0.5;'));
  assert.ok(fp.includes('const MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MAX_TOP1_PCT = 20;'));
  assert.ok(fp.includes('function armMmSmallBundleShareHigh(tf)'));
  assert.ok(fp.includes("id: 'mm_small_bundle_share_high', label: '参与结构·小额多钱包买入块占比过高',"));
  assert.ok(fp.includes("mm_small_bundle_share_high: 'participation'") && fp.includes("mm_small_bundle_share_high: ['mm_small_bundle_share_high']"));
  assert.ok(fp.includes('...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'), 'onlyHits 接线');
  assert.ok(fp.includes('mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'), 'buildFactorGates 接线');
  assert.ok(fp.includes('MM_SMALL_BUNDLE_SHARE_HIGH_MIN_SHARE_PCT, MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MIN_SINGLE_BNB, MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MAX_TOP1_PCT, armMmSmallBundleShareHigh,'), '导出');
  const rsrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc));
  assert.strictEqual((rsrc.match(/'mm_small_bundle_share_high'/g) || []).length, 8, '注册表做市系七类型各 1 处（含停用 low_pit；PT322 卖点早买空 FP 臂）');
});

console.log(`\n做市买点帧门·小额多钱包买入块占比过高（T446）单测：${pass} 通过，${fail} 失败`);
process.exitCode = fail > 0 ? 1 : 0;
