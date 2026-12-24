#!/usr/bin/env node
'use strict';
// T404：持有者两块级形态门零 DB 零网络单测
//   A mm_holder_recent4_no_growth：FA 新键 holderRecent4BlockNetChange <= 0（最近 4 个有成交块净不增长）
//   B mm_holder_fast_drawdown_rebound：FA 新键 holderFastDrawdownHit == 1（running-peak 绝对回撤≥3 ∧
//     回撤≤3真实区块 ∧ 谷底→收回前高(>=peak)≤4真实区块且≤2000ms ∧ 谷底→收回窗口内最大单块回升≥5）
// 关键口径锁定：速度按真实区块号差、峰值平台取最后相等峰、收回>=前高、单块回升只认谷底→收回窗口内、
// defer 乱序回推与直推逐键一致、空值 fail-open。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FB = require('../src/trading-engine/core/FactorBuilder.js');

const ARM_A = 'mm_holder_recent4_no_growth';
const ARM_B = 'mm_holder_fast_drawdown_rebound';
const EARLY_ID = 'mm_early_confirm';
const MM_ID = 'market_maker_regular_pit';
const KEYS = [
  'holderRecent4BlockNetChange', 'holderFastDrawdownHit', 'holderFastDrawdownAbs',
  'holderFastDrawdownDropBlocks', 'holderFastDrawdownRecoveryBlocks',
  'holderFastDrawdownRecoveryMs', 'holderFastDrawdownReboundJump',
];
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), {
  armAllow: policy.factorCheckArmActivate, armExempt: policy.factorCheckArmExempt, trendFactors: tf,
});
const row = (r, id) => r.gates.find((g) => g.id === id);
const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const newFA = () => new FA({}, { info() {}, warn() {}, error() {} });
const mkState = (fa) => fa._createEmptyState('0xt', 1797600000000);
const snaps = (counts, blocks, tsList) => counts.map((count, i) => ({
  block: blocks ? blocks[i] : (100 + i),
  count,
  ts: tsList ? tsList[i] : (1797600000000 + i * 500),
}));
const evalHist = (counts, blocks, tsList) => {
  const fa = newFA(), st = mkState(fa);
  st._holderHistorySnapshots = snaps(counts, blocks, tsList);
  return fa._holderHistoryFactors(st);
};
const bMetric = (over = {}) => ({
  holderFastDrawdownHit: 1, holderFastDrawdownAbs: 3, holderFastDrawdownDropBlocks: 3,
  holderFastDrawdownRecoveryBlocks: 4, holderFastDrawdownRecoveryMs: 2000,
  holderFastDrawdownReboundJump: 5, ...over,
});

console.log('A. FA 全史持有者因子纯逻辑（A：最近4块净不增长）');
check('A1 <5 个块点 → holderRecent4BlockNetChange=null；第 5 块起 = c[-1]-c[-5]', () => {
  const r4 = evalHist([1, 2, 3, 4], [1, 2, 3, 4]);
  assert.strictEqual(r4.holderRecent4BlockNetChange, null);
  const r5 = evalHist([1, 2, 3, 4, 6], [10, 11, 12, 13, 15]);
  assert.strictEqual(r5.holderRecent4BlockNetChange, 5);
  // 最近 4 块只取最后 5 个有成交块（前面的历史不进窗口）
  const r9 = evalHist([9, 9, 1, 2, 3, 4, 5, 6, 7], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.strictEqual(r9.holderRecent4BlockNetChange, 4, 'c[-1]-c[-5]=7-3');
  const flat = evalHist([3, 3, 3, 3, 3]);
  assert.strictEqual(flat.holderRecent4BlockNetChange, 0);
  const down = evalHist([5, 4, 3, 2, 1]);
  assert.strictEqual(down.holderRecent4BlockNetChange, -4);
});
check('A2 空状态/1点：A null；B hit=null（无证据 fail-open）', () => {
  const st = mkState(newFA());
  const r0 = newFA()._holderHistoryFactors(st);
  for (const k of KEYS) assert.strictEqual(r0[k], null, k);
  const r1 = evalHist([3]);
  assert.strictEqual(r1.holderRecent4BlockNetChange, null);
  assert.strictEqual(r1.holderFastDrawdownHit, null);
});

console.log('B. FA 全史持有者因子纯逻辑（B：快速深回撤又拉回）');
check('B1 肌肉羊形状：2块回落 3→6(峰)→3(谷) / 4块 2s 收回 / 窗口内单块回升 +7 → hit=1', () => {
  // counts: 3,5,6,4,3,4,4,11,12 ; 峰 b102 c6 → 谷 b104 c3 (2块) → 收回 b108 c11 (4块/2s)
  const blocks = [100, 101, 102, 103, 104, 105, 106, 108, 109];
  const ts = [0, 450, 900, 1350, 1800, 2250, 2700, 3800, 4250].map((x) => 1797600000000 + x);
  const r = evalHist([3, 5, 6, 4, 3, 4, 4, 11, 12], blocks, ts);
  assert.strictEqual(r.holderFastDrawdownHit, 1);
  assert.strictEqual(r.holderFastDrawdownAbs, 3);
  assert.strictEqual(r.holderFastDrawdownDropBlocks, 2);
  assert.strictEqual(r.holderFastDrawdownRecoveryBlocks, 4);
  assert.strictEqual(r.holderFastDrawdownRecoveryMs, 2000);
  assert.strictEqual(r.holderFastDrawdownReboundJump, 7);
});
check('B2 神采飞羊形状：3块回落 / 2块1s 收回 / +10 → hit=1', () => {
  const blocks = [10, 11, 13, 14, 16, 19, 20];
  const ts = [0, 500, 1000, 1500, 2500, 3500, 4000].map((x) => 1797600000000 + x);
  const r = evalHist([3, 6, 5, 3, 13, 13, 15], blocks, ts);
  assert.strictEqual(r.holderFastDrawdownHit, 1);
  assert.strictEqual(r.holderFastDrawdownAbs, 3);
  assert.strictEqual(r.holderFastDrawdownDropBlocks, 3);
  assert.strictEqual(r.holderFastDrawdownRecoveryBlocks, 2);
  assert.strictEqual(r.holderFastDrawdownRecoveryMs, 1000);
  assert.strictEqual(r.holderFastDrawdownReboundJump, 10);
});
check('B3 漏洞口径锁定·Parity：收回前高(6)窗口内最大仅 +3；+10 发生在收回之后 → hit=0', () => {
  const blocks = [0, 1, 4, 5, 6, 7, 11, 12];
  const ts = [0, 500, 1000, 1500, 2000, 2500, 3500, 4000].map((x) => 1797600000000 + x);
  const r = evalHist([4, 6, 3, 3, 6, 7, 8, 18], blocks, ts);
  assert.strictEqual(r.holderFastDrawdownHit, 0);
  assert.strictEqual(r.holderFastDrawdownAbs, 3);
  assert.strictEqual(r.holderFastDrawdownReboundJump, 3, '不得把收回后的 8→18(+10) 算进窗口');
});
check('B4 速度按真实区块号差：PQS 10块/4s、BTC 11块/5s 都慢 → hit=0 且无候选指标', () => {
  const slow1 = evalHist([5, 7, 7, 7, 6, 9, 16, 16, 16, 16, 9, 12, 20],
    [482, 483, 484, 485, 491, 493, 498, 500, 502, 504, 508, 512, 513]);
  assert.strictEqual(slow1.holderFastDrawdownHit, 0);
  assert.strictEqual(slow1.holderFastDrawdownAbs, null, '慢回撤不是候选');
  const slow2 = evalHist([4, 9, 10, 11, 9, 9, 8, 8, 7, 5, 11, 13],
    [695, 696, 697, 698, 699, 700, 703, 706, 708, 709, 710, 711]);
  assert.strictEqual(slow2.holderFastDrawdownHit, 0);
  assert.strictEqual(slow2.holderFastDrawdownAbs, null);
});
check('B5 峰平台：从最后一个等于峰的块起算回撤速度（平台 5 块后 1 块砸 5 个点 → hit=1）', () => {
  const blocks = [0, 1, 2, 3, 4, 5, 6];
  const ts = [0, 450, 900, 1350, 1800, 2250, 2700].map((x) => 1797600000000 + x);
  const r = evalHist([8, 8, 8, 8, 8, 3, 9], blocks, ts);
  assert.strictEqual(r.holderFastDrawdownHit, 1);
  assert.strictEqual(r.holderFastDrawdownAbs, 5);
  assert.strictEqual(r.holderFastDrawdownDropBlocks, 1);
  assert.strictEqual(r.holderFastDrawdownRecoveryBlocks, 1);
  assert.strictEqual(r.holderFastDrawdownReboundJump, 6);
});
check('B6 阈值边界：回撤=2 / 回升=4 / 回撤4块 / 拉回5块 / 拉回2001ms / 回升发生在收回后 → 均 hit=0', () => {
  const tsOk = [0, 500, 1000, 1500, 2000].map((x) => 1797600000000 + x);
  assert.strictEqual(evalHist([5, 3, 9], [0, 1, 2], tsOk).holderFastDrawdownHit, 0, '绝对回撤2');
  assert.strictEqual(evalHist([5, 2, 6], [0, 1, 2], tsOk).holderFastDrawdownHit, 0, '回升4');
  assert.strictEqual(evalHist([5, 2, 5], [0, 1, 2], tsOk).holderFastDrawdownHit, 0, '回升3');
  assert.strictEqual(evalHist([5, 2, 9], [0, 4, 5], tsOk).holderFastDrawdownHit, 0, '回撤4块');
  assert.strictEqual(evalHist([5, 2, 9], [0, 1, 6], tsOk).holderFastDrawdownHit, 0, '拉回5块');
  const tsSlow = [0, 1000, 3001].map((x) => 1797600000000 + x);
  assert.strictEqual(evalHist([5, 2, 9], [0, 1, 2], tsSlow).holderFastDrawdownHit, 0, '2001ms');
  // 收回前高发生在 2 块内（+3 达标前高），+10 之后才出现
  assert.strictEqual(evalHist([4, 6, 3, 6, 16], [0, 1, 2, 3, 4], tsOk).holderFastDrawdownHit, 0);
  // 恰线值命中
  assert.strictEqual(evalHist([5, 2, 7], [0, 1, 2], tsOk).holderFastDrawdownHit, 1, '回升恰5');
  const tsLine = [0, 0, 2000].map((x) => 1797600000000 + x);
  assert.strictEqual(evalHist([5, 2, 7], [0, 2, 3], tsLine).holderFastDrawdownHit, 1, '回撤2块/拉回1块/2000ms');
  assert.strictEqual(evalHist([5, 2, 7], [0, 3, 7], tsLine).holderFastDrawdownHit, 1, '回撤3块/拉回4块');
});
check('B7 多个回撤段：任一 episode 满足即 hit；指标取命中段中回撤最大者', () => {
  // 第一段 abs3 jump5 命中；第二段 abs4 分段回升(8→9→10→12 最大单块+2)不满足回升；整体 hit=1，指标应取命中段
  const r = evalHist([10, 7, 12, 8, 9, 10, 12], [0, 1, 2, 3, 4, 5, 6]);
  assert.strictEqual(r.holderFastDrawdownHit, 1);
  assert.strictEqual(r.holderFastDrawdownAbs, 3);
  assert.strictEqual(r.holderFastDrawdownReboundJump, 5);
});

console.log('C. 真 FA 写点 / direct↔defer 乱序对拍 / 因子出口');
const T0 = 1797600000000;
function mkTick(sec, blk, li, type, sender, amount = 100) {
  return {
    token_address: '0xhist', trade_type: type, trader_address: sender, sender_address: sender,
    price_bnb: 1e-8, bnb_amount: 0.5, token_amount: amount,
    block_number: blk, log_index: li, timestamp: T0 + sec * 1000,
    tx_hash: `0x${blk}_${li}`, platform: 'fourmeme',
  };
}
const SEQ = [
  mkTick(0, 10, 1, 'buy', '0xA'), mkTick(0, 10, 2, 'buy', '0xB'),
  mkTick(1, 11, 1, 'buy', '0xC'), mkTick(1, 11, 2, 'buy', '0xD'), mkTick(1, 11, 3, 'sell', '0xA'),
  mkTick(2, 12, 1, 'buy', '0xE'), mkTick(2, 12, 2, 'buy', '0xF'), mkTick(2, 12, 3, 'buy', '0xA'),
  mkTick(3, 14, 1, 'sell', '0xB'), mkTick(3, 14, 2, 'buy', '0xG'),
  mkTick(4, 15, 1, 'buy', '0xH'), mkTick(4, 15, 2, 'sell', '0xC'),
  mkTick(5, 16, 1, 'buy', '0xI'), mkTick(5, 16, 2, 'buy', '0xJ'),
];
check('C1 direct 路径块末快照正确；buildFactorMap 全 7 键入图且与 helper 一致', () => {
  const fa = newFA();
  fa.registerToken('0xhist', { createdAtMs: T0, totalSupply: 1e9, symbol: 'H' });
  for (const t of SEQ) fa.processTick(t, { emitFactors: false });
  const st = fa._states.get('0xhist');
  // blocks 10:[A,B]=2 -> 11: A卖清 C,D入 => B,C,D=3 -> 12: E,F,A =>6? 计: B,C,D,E,F,A=6
  // 14: B卖清 G入 => C,D,E,F,A,G=6 -> 15: H入 C卖清 => D,E,F,A,G,H=6 -> 16: I,J入 => 8
  assert.strictEqual(st._holderHistorySnapshots.length, 6);
  assert.strictEqual(st._holderHistorySnapshots[0].count, 2);
  assert.strictEqual(st._holderHistorySnapshots[5].count, 8);
  const f = fa.buildFactorMap('0xhist', T0 + 6000);
  const direct = fa._holderHistoryFactors(st);
  for (const k of KEYS) {
    assert.ok(Object.prototype.hasOwnProperty.call(f, k), 'buildFactorMap 缺键 ' + k);
    assert.strictEqual(f[k], direct[k], k);
  }
  assert.strictEqual(f.holderRecent4BlockNetChange, 8 - 3, 'c[-1]=8 - c[-5]=3');
  assert.strictEqual(f.holderFastDrawdownHit, 0);
});
check('C2 defer 乱序回推：块末快照与 direct 逐点一致，7 因子逐键一致（与回推序无关）', () => {
  const faA = newFA();
  faA.registerToken('0xhist', { createdAtMs: T0, totalSupply: 1e9, symbol: 'H' });
  for (const t of SEQ) faA.processTick(t, { emitFactors: false });
  const stA = faA._states.get('0xhist');
  const fA = faA.buildFactorMap('0xhist', T0 + 6000);

  for (const order of [[...SEQ.keys()].reverse(), [0, 5, 2, 9, 1, 6, 11, 3, 8, 12, 4, 10, 7, 13]]) {
    const faB = newFA();
    faB.registerToken('0xhist', { createdAtMs: T0, totalSupply: 1e9, symbol: 'H' });
    for (const t of SEQ) faB.processTick(t, { deferWallet: true, emitFactors: false });
    for (const i of order) faB.applyWalletTick(SEQ[i], { emitFactors: false });
    const stB = faB._states.get('0xhist');
    assert.strictEqual(stB.holderCount, stA.holderCount, 'holderCount 收敛');
    const fB = faB.buildFactorMap('0xhist', T0 + 6000);
    assert.deepStrictEqual(stB._holderHistorySnapshots, stA._holderHistorySnapshots, '块快照逐点一致');
    for (const k of KEYS) assert.strictEqual(fB[k], fA[k], 'defer 对拍键 ' + k);
  }
});

console.log('D. FP 门臂 / 注册表 / 门行 / 镜像');
check('D1 版本 FP140/PT280；两臂为 EXPLICIT ACTIVATION ONLY 末位；ARM_B 仅 mm_early_confirm 激活且末尾两位，ARM_A 另被 T429 新两类型保护臂清单激活', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP181');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT329');
  const act = [...FP.ACTIVATION_ONLY_ARM_CODES];
  const _iA = act.indexOf(ARM_A); const _iB = act.indexOf(ARM_B);
  assert.deepStrictEqual(act.slice(_iA, _iB + 1), [ARM_A, ARM_B]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_A], [ARM_A]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_B], [ARM_B]);
  assert.strictEqual(FP.factorGateCategory(ARM_A), 'participation');
  assert.strictEqual(FP.factorGateCategory(ARM_B), 'participation');
  const onA = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM_A)).map((t) => t.id);
  const onB = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM_B)).map((t) => t.id);
  assert.deepStrictEqual(onA, ['mm_early_organic_momentum', 'high_momentum_cool_turnover', 'mm_early_organic_absorption', EARLY_ID], '新类型继承 organic 臂；卖点早买空 FP 臂不激活');
  assert.deepStrictEqual(onB, [EARLY_ID], 'PT322：卖点早买空 FP 臂不激活');
  assert.deepStrictEqual(pol('mm_early_sellpoint_block').factorCheckArmActivate, []);
  const ep = pol(EARLY_ID).factorCheckArmActivate;
  assert.strictEqual(ep.length, 35);
  assert.deepStrictEqual(ep.slice(-11), ['mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant']);
  assert.deepStrictEqual(ep.slice(ep.indexOf(ARM_A), ep.indexOf(ARM_A) + 2), [ARM_A, ARM_B]);
  assert.ok(!pol(MM_ID).factorCheckArmActivate.includes(ARM_A));
  assert.ok(!pol(MM_ID).factorCheckArmActivate.includes(ARM_B));
});
check('D2 臂 A 真值表：<=0 命中；>0/空值/非有限数 fail-open', () => {
  const arm = FP.armMmHolderRecent4NoGrowth;
  assert.deepStrictEqual(arm({ holderRecent4BlockNetChange: 0 }), { hit: true, holderRecent4BlockNetChange: 0 });
  assert.strictEqual(arm({ holderRecent4BlockNetChange: -2 }).hit, true);
  assert.strictEqual(arm({ holderRecent4BlockNetChange: 1 }).hit, false);
  for (const bad of [null, undefined, NaN, Infinity, '0']) {
    assert.deepStrictEqual(arm({ holderRecent4BlockNetChange: bad }), { hit: false, holderRecent4BlockNetChange: null });
  }
  assert.deepStrictEqual(arm(null), { hit: false, holderRecent4BlockNetChange: null });
});
check('D3 臂 B 真值表：hit=1 ∧ 全部阈值达标才命中；单阈值越界即使 hit=1 也拒；边界含等号', () => {
  const arm = FP.armMmHolderFastDrawdownRebound;
  assert.strictEqual(arm(bMetric()).hit, true);
  assert.strictEqual(arm(bMetric({ holderFastDrawdownAbs: 2 })).hit, false);
  assert.strictEqual(arm(bMetric({ holderFastDrawdownReboundJump: 4 })).hit, false);
  assert.strictEqual(arm(bMetric({ holderFastDrawdownDropBlocks: 4 })).hit, false);
  assert.strictEqual(arm(bMetric({ holderFastDrawdownRecoveryBlocks: 5 })).hit, false);
  assert.strictEqual(arm(bMetric({ holderFastDrawdownRecoveryMs: 2001 })).hit, false);
  assert.strictEqual(arm(bMetric({ holderFastDrawdownHit: 0 })).hit, false);
  assert.strictEqual(arm({ holderFastDrawdownHit: 1 }).hit, false, '缺指标不冒充');
  for (const bad of [null, undefined, NaN, '1']) {
    assert.strictEqual(arm(bMetric({ holderFastDrawdownHit: bad })).hit, false);
  }
  assert.strictEqual(arm(bMetric({ holderFastDrawdownAbs: 3, holderFastDrawdownReboundJump: 5, holderFastDrawdownDropBlocks: 3, holderFastDrawdownRecoveryBlocks: 4, holderFastDrawdownRecoveryMs: 2000 })).hit, true);
});
check('D4 真门层分派：A/B 各自命中拒；非命中/空值通过；普通做市币不激活', () => {
  const p = pol(EARLY_ID);
  let r = viaReg(p, { holderRecent4BlockNetChange: -1 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM_A);
  assert.deepStrictEqual(triple(r, ARM_A), [true, true, true]);
  r = viaReg(p, bMetric());
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM_B);
  assert.deepStrictEqual(triple(r, ARM_B), [true, true, true]);
  for (const tf of [{}, { holderRecent4BlockNetChange: 2 }, bMetric({ holderFastDrawdownHit: 0 }),
    bMetric({ holderFastDrawdownReboundJump: 4 })]) {
    const rr = viaReg(p, tf);
    assert.strictEqual(rr.pass, true, JSON.stringify(tf));
    assert.ok(!rr.arms.includes(ARM_A) && !rr.arms.includes(ARM_B));
  }
  const rm = viaReg(pol(MM_ID), bMetric());
  assert.strictEqual(rm.pass, true);
  assert.deepStrictEqual(triple(rm, ARM_B), [true, false, false]);
});
check('D5 门行 label/value/line/category/source；空值如实 —', () => {
  const p = pol(EARLY_ID);
  const ra = viaReg(p, { holderRecent4BlockNetChange: -2 });
  const ga = row(ra, ARM_A);
  assert.strictEqual(ga.label, '参与结构·最近4个有成交块持有者净不增长');
  assert.ok(ga.value.includes('-2') && ga.line.includes('holderRecent4BlockNetChange <= 0') && ga.line.includes('fail-open'));
  assert.strictEqual(ga.category, 'participation');
  assert.strictEqual(ga.source, 'gate');
  const rb = viaReg(p, bMetric());
  const gb = row(rb, ARM_B);
  assert.strictEqual(gb.label, '参与结构·持有者快速深回撤又拉回');
  assert.ok(gb.value.includes('3') && gb.value.includes('+5') && gb.value.includes('2000ms'), gb.value);
  assert.ok(gb.line.includes('holderFastDrawdownHit == 1') && gb.line.includes('fail-open'));
  assert.strictEqual(gb.category, 'participation');
  const none = viaReg(p, {});
  assert.strictEqual(row(none, ARM_A).value, '最近4块持有者净变化 —');
  assert.strictEqual(row(none, ARM_B).value, '回撤 —｜单块回升 —｜拉回 —');
});
check('D6 信号页镜像/模板版本≥491/FactorBuilder 七键直传/getFactorKeys 含七键/FA 源码锁', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  const fa = fs.readFileSync(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'), 'utf8');
  const fb = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'), 'utf8');
  assert.ok(/mm_holder_recent4_no_growth:\s*'participation'/.test(js));
  assert.ok(/mm_holder_fast_drawdown_rebound:\s*'participation'/.test(js));
  const v = Number(/experiment_signals\.js\?v=(\d+)/.exec(html)[1]);
  assert.ok(v >= 491, `模板 ${v}`);
  for (const k of KEYS) {
    assert.ok(fb.includes(`${k}: factorResults.${k} ?? null`), 'FactorBuilder 缺 ' + k);
    assert.ok(fa.includes(`'${k}'`), 'FA 常量缺 ' + k);
  }
  const keys = new Set(newFA().getFactorKeys());
  for (const k of KEYS) assert.ok(keys.has(k), 'getFactorKeys 缺 ' + k);
  assert.ok(fp.includes('function armMmHolderRecent4NoGrowth(tf)'));
  assert.ok(fp.includes('function armMmHolderFastDrawdownRebound(tf)'));
  assert.ok(fa.includes('_recordHolderHistoryDirect(state, blockNumber, tick.timestamp);'));
  assert.ok(fa.includes('_recordHolderHistoryDeferred(state, blockNumber, tick.timestamp, walletAddr, isBuy, tokenAmount);'));
  // 既有 holderTrend 8 点契约源码锁仍逐字在位
  assert.ok(/this\._pushHolderSeriesPoint\(state, blockNumber\);/.test(fa));
  assert.ok(/state\._holderSeries\.push\(\{ block: blockNumber, count: state\.holderCount \}\);/.test(fa));
});
check('D7 FactorBuilder 快照直传七键（函数体源码锁）', () => {
  const fb = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'), 'utf8');
  const start = fb.indexOf('function buildFactorValuesForTimeSeries');
  const end = fb.indexOf('\n}', start);
  const body = fb.slice(start, end);
  for (const k of KEYS) assert.ok(new RegExp(`${k}: factorResults\\.${k} \\?\\? null`).test(body), k);
});

console.log(`\n_test_mm_holder_history_gates: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
