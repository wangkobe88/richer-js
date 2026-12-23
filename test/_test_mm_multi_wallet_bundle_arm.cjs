#!/usr/bin/env node
'use strict';
// T325 做市买点帧门·多钱包捆绑买盘占比过高臂 mm_multi_wallet_bundle（FP86 / PT175）零 DB 零网络单测
//
// 用户原话（2026-12-15，看实盘 b2f2c713 票 0x33b2c4649a3b720ea000875558652572123a7777 后）：
//   「所有的上涨绝大多数来自多捆绑 block，形态感觉非常差……做市币买入捆绑居多没问题，但是多钱包捆绑占比多，
//    显然是没人参与，能不能控？」→「只能针对 market_maker_regular_pit，增加一个因子门，先干掉 ≥60 的吧」
//
// 臂 = FA 新键 bundle4WalletBuyerSharePct >= 60 ∧ bundle4WalletPerWalletMedianBnb < 0.14（T366：多钱包块内每钱包买额中位——
//   小额捆绑为主才拦，大额捆绑豁免）。sharePct=买入钱包中在「同块 >=4 个买入钱包」的块里买过的钱包占比 %；
//   多钱包捆绑买家并集 ÷ 全史买入钱包数 ×100；块集合全史不裁、含 fire 所在当前开放块；null=尚无买入钱包 fail-open。
//   perWalletMedianBnb=同块 >=4 买入钱包的各块里每个钱包在该块累计买入额的合并中位数（BNB；无多钱包块 null fail-open）。
// 显式激活臂（ACTIVATION_ONLY）末位、不进常规臂链、仅普通做市币 policy factorCheckArmActivate 激活才拦；
//   mm_early_confirm 不激活，且 premise 确认帧补门跳过本臂（CONFIRM_GATE_SKIP_ARM_CODES / stripConfirmGateSkipArms）。
// 静态依据（w48 三窗 a0492195/7cf6f6ec/9715271e，普通做市币 112 回合）：命中 15 回合 1 胜（6.7%）Σ−0.7490 B /
//   ROI −25.0% vs 留集 97 回合 23.7% / +1.6523 B / ROI +8.5%（三窗逐窗命中 ROI 均低于留集）。
//
// 覆盖：
//   A. 纯函数 armMmMultiWalletBundle 真值表 + 版本与注册
//   B. FA 新键 bundle4WalletBuyerSharePct 口径（真实 FA 逐 tick 喂：块 >=4 钱包并集 / 分母全史买入钱包 /
//      0 与 null 语义 / 跨线补入 / 卖出不算 / 重复买不重复计 / 两阶段 defer 乱序回推收敛 / 全排列暴力对拍）
//   C. 激活范围：仅普通做市币一个类型；早买待确认不激活；真门层分派；确认帧补门跳过（strip 纯函数）
//   D. 门行展示 / 文案 / 镜像 / 接线源码锁
'use strict';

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

const ARM = 'mm_multi_wallet_bundle';
const KEY = 'bundle4WalletBuyerSharePct';
const MED = 'bundle4WalletPerWalletMedianBnb';
const SMALL = 0.14;
const MM_ID = 'market_maker_regular_pit';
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
  const fa = mkFA(); const addr = '0xc92000000000000000000000000000000007777';
  fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  let seq = 0;
  for (const [blk, buys] of blocks) {
    let li = 0;
    for (const [w, bnb] of buys) fa.processTick(tick(addr, { blk, li: ++li, ts: T0 + 1000, bnb, w }), { emitFactors: false });
  }
  for (const r of extra) fa.processTick(tick(addr, r), { emitFactors: false });
  return fa.buildFactorMap(addr, T0 + 1000);
}
/** 两阶段喂食：价格段全喂，钱包段按 walletOrder 指定行序回推 */
function feedDefer(blocks, walletOrder) {
  const fa = mkFA(); const addr = '0xc92000000000000000000000000000000007777';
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
function cleanSnapshot() {
  return { ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} };
}
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const pol = (id) => R.POINT_TYPES.find((t) => t.id === id).policy;
const MM_POLICY = () => pol(MM_ID).factorCheckArmActivate;
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });

console.log('A. 纯函数真值表 + 版本与注册');
const arm = FP.armMmMultiWalletBundle;
check('A1 版本 FP111 / PT216；常量 60 / 0.14；注册：显式激活臂集末位、门码 [本臂]、门码总数 74、类别=参与结构', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(FP.MM_MULTI_WALLET_BUNDLE_MIN_SHARE_PCT, 60);
  assert.strictEqual(FP.MM_MULTI_WALLET_BUNDLE_SMALL_PER_WALLET_MEDIAN_BNB, 0.14);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(67))[0], 'mm_exact_roundtrip', '显式激活臂集倒数第七');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(66))[0], 'mm_big_block_buy', '显式激活臂集倒数第六（T329）');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(65))[0], 'high_hold_mean180_premium', '显式激活臂集倒数第五（T317 续九）');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(51))[0], 'mm_low_block_liquidity', '显式激活臂集倒数第二（T357；末位 T383 起=mm_micro_bundle_streak）');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(48))[0], 'mm_uniform_buy_amount', '显式激活臂集末位（T389）');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 91);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(67))[0], 'mm_exact_roundtrip', '门码表倒数第七');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(66))[0], 'mm_big_block_buy', '门码表倒数第六（T329）');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(65))[0], 'high_hold_mean180_premium', '门码表倒数第五（T317 续九）');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(51))[0], 'mm_low_block_liquidity', '门码表倒数第二（T357；末位 T383 起=mm_micro_bundle_streak）');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(48))[0], 'mm_uniform_buy_amount', '门码表末位（T389）');
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
});
check('A2 真值表（T366 双条件）：share>=60 ∧ 每钱包中位<0.14 才命中；share 59.99 不命中；中位 >=0.14 大额豁免不命中；中位恰 0.14 豁免（严格小于）；0 不命中', () => {
  assert.deepStrictEqual(arm({ [KEY]: 60, [MED]: 0.1 }), { hit: true, sharePct: 60, perWalletMedianBnb: 0.1 });
  assert.strictEqual(arm({ [KEY]: 63.64, [MED]: 0.114 }).hit, true, 'T325 案源票 0.114 仍拦');
  assert.strictEqual(arm({ [KEY]: 71.43, [MED]: 0.1633 }).hit, false, 'CARDS 0.163 大额豁免');
  assert.deepStrictEqual(arm({ [KEY]: 59.99, [MED]: 0.1 }), { hit: false, sharePct: 59.99, perWalletMedianBnb: 0.1 });
  assert.deepStrictEqual(arm({ [KEY]: 70, [MED]: SMALL }), { hit: false, sharePct: 70, perWalletMedianBnb: SMALL });
  assert.strictEqual(arm({ [KEY]: 70, [MED]: SMALL + 0.0001 }).hit, false);
  assert.strictEqual(arm({ [KEY]: 70, [MED]: SMALL - 0.0001 }).hit, true);
  assert.deepStrictEqual(arm({ [KEY]: 0, [MED]: 0.05 }), { hit: false, sharePct: 0, perWalletMedianBnb: 0.05 });
});
check('A3 缺证据 fail-open：share 缺/非数值 → 不命中；中位缺/非数值 → 不命中（读数 null）；因子表缺席 → 全 null', () => {
  for (const v of [null, undefined, NaN, '60', Infinity, -Infinity]) {
    const r = arm({ [KEY]: v, [MED]: 0.1 });
    assert.strictEqual(r.hit, false, String(v));
    assert.strictEqual(r.sharePct, null, String(v));
  }
  for (const v of [null, undefined, NaN, '0.1', Infinity, -Infinity]) {
    const r = arm({ [KEY]: 80, [MED]: v });
    assert.strictEqual(r.hit, false, `MED=${String(v)}`);
    assert.strictEqual(r.sharePct, 80);
    assert.strictEqual(r.perWalletMedianBnb, null);
  }
  for (const tf of [null, undefined, {}]) assert.deepStrictEqual(arm(tf), { hit: false, sharePct: null, perWalletMedianBnb: null });
});

console.log('B. FA 新键 bundle4WalletBuyerSharePct（真实 FA，逐 tick 喂）');
check('B1 无买入 → null（缺证据 fail-closed）；只有卖出 → null；有买入但无 >=4 钱包块 → 0（有证据零值，裸比较恒不命中）', () => {
  assert.strictEqual(feedDirect([])[KEY], null);
  assert.strictEqual(feedDirect([], [{ type: 'sell', blk: 100, li: 1, w: W(9), bnb: 0.1 }])[KEY], null);
  // 3 钱包块 + 单钱包块：总买家 4、≥4 钱包块 0 个 → 0/4 = 0
  const f = feedDirect([[100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1]]], [101, [[W(4), 0.1]]]]);
  assert.strictEqual(f[KEY], 0);
});
check('B2 ★基本口径：块 100 是 4 钱包块（w1..w4）+ 块 101 单钱包 w5 → 4/5 = 80.00；同块第 5 个钱包后来买入 → 5/6? 不，w5 同属两块 → 5/5=100', () => {
  const f1 = feedDirect([[100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1]]], [101, [[W(5), 0.1]]]]);
  assert.strictEqual(f1[KEY], 80);
  // 块 100 再加第 5 个钱包 w6、另有一笔 w1 复购（不新增钱包）→ 多钱包买家 {w1..w4,w6}=5 / 总买家 {w1..w6}=6 = 83.33
  const f2 = feedDirect([[100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1], [W(1), 0.05], [W(6), 0.1]]], [101, [[W(5), 0.1]]]]);
  assert.strictEqual(f2[KEY], 83.33);
});
check('B3 ★跨线补入：块 100 先 3 个钱包（不计），第 4 个钱包到达时该块已有 4 个钱包一并并入（含先前 3 个）→ 4/5=80', () => {
  const f = feedDirect([[100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1]]], [101, [[W(5), 0.1]]]]);
  assert.strictEqual(f[KEY], 80);
  // 3 钱包块 → 后续块追加入第 4 个钱包使成 4 钱包块（跨块后到达）：块 100 先 w1..w3，块 102 后 w7（块 100 的 w7 是别的块，不是同一块）
  // 同一块 100 的后到 tick：w1,w2,w3 在块 100，另块 101 单钱包 w4，块 100 再 w5（第 4 个）→ 多钱包 {w1,w2,w3,w5}=4 / 总买家 {w1,w2,w3,w4,w5}=5=80
  const f3 = feedDirect([[100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1]]], [101, [[W(4), 0.1]]], [100, [[W(5), 0.1]]]]);
  assert.strictEqual(f3[KEY], 80);
});
check('B4 卖出不计入：块 102 只有卖出 → 不建块、不计买家；买入块的卖出不改变钱包集合', () => {
  const base = [[100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1]]], [101, [[W(5), 0.1]]]];
  const f = feedDirect(base, [{ type: 'sell', blk: 102, li: 1, w: W(99), bnb: 1 }]);
  assert.strictEqual(f[KEY], 80);
});
check('B5 ★重叠钱包并集去重：块 100 {w1,w2,w3,w4} 与块 101 {w4,w5,w6,w7} → 多钱包买家 {w1..w7}=7 / 总买家 {w1..w7}=7 = 100（w4 不重复计）', () => {
  const f = feedDirect([[100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1]]], [101, [[W(4), 0.1], [W(5), 0.1], [W(6), 0.1], [W(7), 0.1]]]]);
  assert.strictEqual(f[KEY], 100);
});
check('B6 ★当前开放块计入：块 100 单钱包 + 块 101（当前块，4 钱包）→ (3+1? w1..w4 + 单钱包 w0) 4/5=80；闭合块口径会漏掉', () => {
  const f = feedDirect([[100, [[W(0), 0.1]]], [101, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1]]]]);
  assert.strictEqual(f[KEY], 80);
});
check('B7 ★两阶段喂食（deferWallet）乱序回推收敛：6 笔买入（块 100 4 钱包 + 块 101 2 钱包）任意钱包段到达序 → 4/6 = 66.67', () => {
  const blocks = [[100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1]]], [101, [[W(5), 0.1], [W(6), 0.1]]]];
  const expected = 66.67;
  assert.strictEqual(feedDirect(blocks)[KEY], expected);
  assert.strictEqual(feedDefer(blocks, null)[KEY], expected, '两阶段链上序');
  // 全部 6! = 720 种钱包段到达序暴力对拍（含块 100 第 4 个钱包/块 101 钱包先到等）
  const rowsIdx = [0, 1, 2, 3, 4, 5]; let n = 0; const bad = [];
  const permute = (k) => {
    if (k === rowsIdx.length) { n++; const v = feedDefer(blocks, rowsIdx.slice())[KEY]; if (v !== expected) bad.push(rowsIdx.join(',') + '=' + v); return; }
    for (let i = k; i < rowsIdx.length; i++) { [rowsIdx[k], rowsIdx[i]] = [rowsIdx[i], rowsIdx[k]]; permute(k + 1); [rowsIdx[k], rowsIdx[i]] = [rowsIdx[i], rowsIdx[k]]; }
  };
  permute(0);
  assert.strictEqual(n, 720);
  assert.deepStrictEqual(bad.slice(0, 5), [], `${bad.length} 种到达序不收敛`);
});
check('B8 ★晚到钱包把已闭合的 3 钱包块补成 4 钱包块：差量补入该块全部 4 个钱包（含已先到的 3 个）', () => {
  // 块 100 {w1,w2,w3} 先到；块 101 单钱包 w4 后到；块 102 单钱包 w5 最大块；最后钱包段 w6 落回块 100 → 块 100 变 4 钱包
  const blocks = [[100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(6), 0.1]]], [101, [[W(4), 0.1]]], [102, [[W(5), 0.1]]]];
  const expected = +(100 * 4 / 6).toFixed(2); // 多钱包 {w1,w2,w3,w6} / 总 {w1..w6}
  assert.strictEqual(feedDirect(blocks)[KEY], expected);
  // 两阶段：rows 序 [100:w1,100:w2,100:w3,100:w6,101:w4,102:w5] → 钱包段 w6 最后到（行序 0,1,2,4,5,3）
  assert.strictEqual(feedDefer(blocks, [0, 1, 2, 4, 5, 3])[KEY], expected);
  // 再测 3 钱包块 + 2 钱包块：已闭合 2 钱包块补成 4 钱包块时 4 个都并入；总买家 6 → 4/6=66.67（重叠 w2 去重 → 块100{w1,w2,w3,w4} 块101{w2,w5} 总 {w1..w5}=5 → 4/5=80）
  const blocks2 = [[100, [[W(1), 0.1], [W(2), 0.1], [W(3), 0.1], [W(4), 0.1]]], [101, [[W(2), 0.1], [W(5), 0.1]]]];
  assert.strictEqual(feedDirect(blocks2)[KEY], 80);
});
check('B9 getFactorKeys 探针含键 / FactorBuilder 透传 / ConditionEvaluator / 因子表键为普通数值键（无展开）', () => {
  const fa = mkFA();
  assert.ok(fa.getFactorKeys().has(KEY));
  assert.ok(fa.getFactorKeys().has(MED));
  assert.strictEqual(buildFactorValuesForTimeSeries({ [KEY]: 63.64 })[KEY], 63.64);
  assert.ok(buildFactorValuesForTimeSeries({})[KEY] == null);
  const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator.js');
  const ev = new ConditionEvaluator();
  assert.strictEqual(ev.validateCondition(`${KEY} >= 60`, fa.getFactorKeys()).valid, true);
  assert.strictEqual(ev.evaluate(`${KEY} >= 60`, { [KEY]: 60 }), true);
  assert.strictEqual(ev.evaluate(`${KEY} >= 60`, { [KEY]: null }), false);
});


check('B10 ★T366 新键口径：每钱包买额中位 = 同块 >=4 钱包的各块内每钱包该块累计买入额的合并中位数；3 钱包块不计、同钱包同块累加、偶数取均值、无多钱包块 null', () => {
  const f1 = feedDirect([[100, [[W(1), 0.1], [W(2), 0.2], [W(3), 0.3], [W(4), 0.4]]]]);
  assert.strictEqual(f1[MED], 0.25);
  // 3 钱包块（金额再大也不计入）→ 中位仍 0.25
  const f2 = feedDirect([[100, [[W(1), 0.1], [W(2), 0.2], [W(3), 0.3], [W(4), 0.4]]], [101, [[W(5), 5], [W(6), 5], [W(7), 5]]]]);
  assert.strictEqual(f2[MED], 0.25);
  // 同钱包同块多笔累加：w1 0.05+0.05=0.1 → 同 f1
  const f3 = feedDirect([[100, [[W(1), 0.05], [W(1), 0.05], [W(2), 0.2], [W(3), 0.3], [W(4), 0.4]]]]);
  assert.strictEqual(f3[MED], 0.25);
  // 两个 4 钱包块：[0.1..0.4] + [0.5..0.8] → 8 值中位 (0.4+0.5)/2 = 0.45
  const f4 = feedDirect([[100, [[W(1), 0.1], [W(2), 0.2], [W(3), 0.3], [W(4), 0.4]]], [101, [[W(5), 0.5], [W(6), 0.6], [W(7), 0.7], [W(8), 0.8]]]]);
  assert.strictEqual(f4[MED], 0.45);
  // 3→4 跨线：块 100 先 3 钱包，后续第 4 个钱包（另一块之后）到达 → 金额全部计入
  const fCross = feedDirect([[100, [[W(1), 0.1], [W(2), 0.2], [W(3), 0.3]]], [101, [[W(9), 9]]], [100, [[W(4), 0.4]]]]);
  assert.strictEqual(fCross[MED], 0.25);
  // 无 >=4 钱包块 / 无买入 → null
  assert.strictEqual(feedDirect([[100, [[W(1), 0.1], [W(2), 0.2], [W(3), 0.3]]]])[MED], null);
  assert.strictEqual(feedDirect([])[MED], null);
  // 卖出不计入金额（同块卖单不影响）
  const fSell = feedDirect([[100, [[W(1), 0.1], [W(2), 0.2], [W(3), 0.3], [W(4), 0.4]]]], [{ type: 'sell', blk: 100, li: 9, w: W(1), bnb: 9 }]);
  assert.strictEqual(fSell[MED], 0.25);
});
check('B11 ★T366 两阶段喂食乱序回推收敛：新键任意钱包段到达序结果相同（含同块多笔累加）', () => {
  const blocks = [[100, [[W(1), 0.1], [W(2), 0.2], [W(1), 0.3], [W(3), 0.2], [W(4), 0.4]]], [101, [[W(5), 0.05], [W(6), 0.7], [W(7), 0.8], [W(8), 0.9]]]];
  // 块100 每钱包: w1 0.4, w2 0.2, w3 0.2, w4 0.4；块101: 0.05,0.7,0.8,0.9
  // 8 值 [0.05,0.2,0.2,0.4,0.4,0.7,0.8,0.9] → 中位 (0.4+0.4)/2 = 0.4
  const expected = 0.4;
  assert.strictEqual(feedDirect(blocks)[MED], expected);
  const n = blocks[0][1].length + blocks[1][1].length;
  const idx = Array.from({ length: n }, (_, i) => i);
  const order = idx.slice();
  for (let k = 0; k < 24; k++) {
    for (let i = n - 1; i > 0; i--) { const j = (k * 7 + i * 3) % (i + 1); [order[i], order[j]] = [order[j], order[i]]; }
    assert.strictEqual(feedDefer(blocks, order.slice())[MED], expected, `arrival ${order.join(',')}`);
  }
});

console.log('C. 激活范围 / 门层分派 / 确认帧补门跳过');
check('C1 ★激活面：仅 market_maker_regular_pit 一个类型（mm_early_confirm 不激活）；普通做市币清单 11 条本臂末位', () => {
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [MM_ID]);
  assert.deepStrictEqual(MM_POLICY().slice(-(18)), ['mm_holder_stall', ARM, 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant']);
  assert.strictEqual(MM_POLICY().length, 26);
  const early = pol('mm_early_confirm');
  assert.ok(!(early.factorCheckArmActivate || []).includes(ARM), '早买待确认不激活');
  assert.strictEqual(early.factorCheckArmActivate.length, 33);
  assert.ok(!(pol('market_maker_rhythm_pit').factorCheckArmActivate || []).includes(ARM));
  for (const t of R.POINT_TYPES) {
    if (t.id === MM_ID) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('C2 ★真门层分派（普通做市币真 policy）：63.64 → 拒 reason=mm_multi_wallet_bundle、门行三元组全真；59.99 → 过且本臂门行 [未命中, 激活, 不拦]；键缺席 → 过', () => {
  const hit = viaReg(pol(MM_ID), { [KEY]: 63.64, [MED]: 0.114 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  const ok = viaReg(pol(MM_ID), { [KEY]: 59.99, [MED]: 0.1 });
  assert.deepStrictEqual([ok.pass, ok.reason], [true, null]);
  assert.deepStrictEqual(triple(ok), [false, true, false]);
  const missing = viaReg(pol(MM_ID), {});
  assert.deepStrictEqual([missing.pass, missing.reason], [true, null]);
  assert.deepStrictEqual(triple(missing), [false, true, false]);
  // T366 大额捆绑豁免：share 80 但每钱包中位 0.1633 → 不拦、门行 hit=false 读数保留
  const big = viaReg(pol(MM_ID), { [KEY]: 80, [MED]: 0.1633 });
  assert.deepStrictEqual([big.pass, big.reason], [true, null]);
  assert.deepStrictEqual(triple(big), [false, true, false]);
  // 缺新键（旧形状）→ fail-open 不拦
  const noMed = viaReg(pol(MM_ID), { [KEY]: 80 });
  assert.deepStrictEqual([noMed.pass, noMed.reason], [true, null]);
  assert.deepStrictEqual(triple(noMed), [false, true, false]);
});
check('C3 早买待确认真 policy + 确认帧补门跳过：早买帧不激活；普通 policy 经 stripConfirmGateSkipArms 后也不拦（其余 10 臂保留）', () => {
  const early = viaReg(pol('mm_early_confirm'), { [KEY]: 80, [MED]: 0.1 });
  assert.deepStrictEqual([early.pass, early.reason], [true, null]);
  assert.deepStrictEqual(triple(early), [true, false, false], '早买帧本臂只算不激活');
  const stripped = FP.stripConfirmGateSkipArms(pol(MM_ID));
  assert.notStrictEqual(stripped, pol(MM_ID), '返回新对象');
  assert.strictEqual(stripped.factorCheckArmActivate.length, 15);
  assert.ok(!stripped.factorCheckArmActivate.includes(ARM));
  assert.ok(pol(MM_ID).factorCheckArmActivate.includes(ARM), '原 policy 不被原地修改');
  const earlyStripped = FP.stripConfirmGateSkipArms(pol('mm_early_confirm'));
  assert.strictEqual(earlyStripped.factorCheckArmActivate.length, 30);
  assert.ok(!earlyStripped.factorCheckArmActivate.includes('mm_famous_heavy'));
  assert.strictEqual(FP.stripConfirmGateSkipArms(null), null);
  const conf = viaReg(stripped, { [KEY]: 80, [MED]: 0.1 });
  assert.deepStrictEqual([conf.pass, conf.reason], [true, null], '确认帧补门跳过本臂 → 不拦');
  assert.strictEqual(row(conf).activated, false);
  // 其余臂照常拦：旧臂命中仍在确认帧有效
  const oldHit = viaReg(stripped, { [KEY]: 80, [MED]: 0.1, holderTrendMedianUp: 0 });
  assert.strictEqual(oldHit.reason, 'mm_holder_stall');
});
check('C4 cheatOnly 不激活；常规臂链只展示；armExempt 可撤；其余类型逐个放行', () => {
  const cheat = FP.evaluateFactorPreBuy(cleanSnapshot(), { armClass: 'cheat', trendFactors: { [KEY]: 80, [MED]: 0.1 } });
  assert.deepStrictEqual([...triple(cheat), cheat.pass], [true, false, false, true]);
  const raw = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 80, [MED]: 0.1 } });
  assert.deepStrictEqual([raw.pass, ...triple(raw)], [true, true, false, false]);
  const ex = viaReg({ ...pol(MM_ID), factorCheckArmExempt: [ARM] }, { [KEY]: 80, [MED]: 0.1 });
  assert.deepStrictEqual([ex.pass, ...triple(ex)], [true, true, false, false]);
  for (const t of R.POINT_TYPES) {
    if (!t || !t.policy || t.id === MM_ID) continue;
    const r = viaReg(t.policy, { [KEY]: 80, [MED]: 0.1 });
    assert.deepStrictEqual([r.pass, r.reason], [true, null], t.id);
    assert.strictEqual(triple(r)[2], false, `${t.id} 不得拦`);
  }
});
check('C5 ★确认帧补门接线：AbstractTradingEngine._premiseConfirmGate 用 stripConfirmGateSkipArms 包 pointTypePolicy；premise 模型不被改字段', () => {
  const AB = fs.readFileSync(path.join(__dirname, '..', 'src', 'trading-engine', 'core', 'AbstractTradingEngine.js'), 'utf8');
  assert.ok(AB.includes("const { stripConfirmGateSkipArms } = require('../../market-analysis/factor-pre-buy-check');"));
  assert.ok(AB.includes('const pointTypePolicy = stripConfirmGateSkipArms(_ptInfo ? _ptInfo.policy : null);'));
  assert.strictEqual((AB.match(/stripConfirmGateSkipArms\(/g) || []).length, 1, '方法体内调用恰 1 处');
});

console.log('D. 门行 / 文案 / 镜像 / 接线源码锁');
check('D1 门行末位=本臂（high_hold_long_gap 之后）；label / value / line 写明键与 >=60% 与口径；类别=参与结构', () => {
  const r = viaReg(pol(MM_ID), { [KEY]: 63.64, [MED]: 0.114 });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (56)], 'high_hold_ma60_deep_fall');
  assert.strictEqual(ids[ids.length - (57)], 'high_hold_thin_turnover');
  assert.strictEqual(ids[ids.length - (58)], 'high_hold_thin_roundtrip');
  assert.strictEqual(ids[ids.length - (59)], 'market_newborn_hot');
  assert.strictEqual(ids[ids.length - (60)], 'mm_early_low_exact_sell');
  assert.strictEqual(ids[ids.length - (61)], 'mm_early_high_ath');
  assert.strictEqual(ids[ids.length - (62)], 'high_hold_machine_net_buy');
  assert.strictEqual(ids[ids.length - (63)], 'mm_famous_heavy');
  assert.strictEqual(ids[ids.length - (64)], 'mm_first_block_pump_fade');
  assert.strictEqual(ids[ids.length - (65)], 'high_hold_mean180_premium');
  assert.strictEqual(ids[ids.length - (66)], 'mm_big_block_buy');
  assert.strictEqual(ids[ids.length - (67)], 'mm_exact_roundtrip');
  assert.strictEqual(ids[ids.length - (68)], 'high_hold_60s_band');
  assert.strictEqual(ids[ids.length - (69)], ARM);
  assert.strictEqual(ids[ids.length - (70)], 'high_hold_long_gap');
  assert.strictEqual(ids.length, 108);
  const g = row(r);
  assert.strictEqual(g.label, '参与结构·小额多钱包捆绑买盘占比过高');
  assert.ok(g.value.includes('63.64%') && g.value.includes('0.114B'), g.value);
  assert.ok(g.line.includes(`${KEY}>=60%`) && g.line.includes(`${MED}<0.14`) && g.line.includes('同块 >=4 个买入钱包') && g.line.includes('独立散户参与') && g.line.includes('大额捆绑'), g.line);
  assert.strictEqual(g.category, 'participation');
  // 键缺席读数如实「—」
  const rNo = viaReg(pol(MM_ID), {});
  assert.ok(row(rNo).value.includes('—'), row(rNo).value);
});
check('D2 信号页类别镜像 + 模板脚本版本（镜像改了模板版本须涨）', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_multi_wallet_bundle:\s*'participation'/.test(js));
  const v = Number((fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8').match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 460, `模板版本 ${v}`);
});
check('D3 接线源码锁：FA 写点/状态/读点；因子门臂函数/onlyHits/buildFactorGates/导出/常量/门行；注册表仅普通做市币一处', () => {
  const fa = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fa.includes('_multiWalletBlockBuyers: new Set()'), 'FA 状态初始化');
  assert.ok(fa.includes('for (const _mw of _bw) state._multiWalletBlockBuyers.add(_mw);'), 'FA 跨线补入');
  assert.ok(fa.includes('state._multiWalletBlockBuyers.add(walletAddr);'), 'FA 过线后新钱包并入');
  assert.ok(fa.includes("const _bundle4WalletBuyerSharePct = state._buyerAddresses.size > 0"), 'FA 读点标量');
  assert.ok(fa.includes('bundle4WalletBuyerSharePct: _bundle4WalletBuyerSharePct,'), 'FA 普通键（无展开）');
  assert.ok(fa.includes('_blockBuyWalletBnbAll: new Map()'), 'T366 FA 状态初始化');
  assert.ok(fa.includes('bundle4WalletPerWalletMedianBnb: _bundle4WalletPerWalletMedianBnb,'), 'T366 FA 新键普通键（无展开）');
  const fp = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const MM_MULTI_WALLET_BUNDLE_MIN_SHARE_PCT = 60;'));
  assert.ok(fp.includes('const MM_MULTI_WALLET_BUNDLE_SMALL_PER_WALLET_MEDIAN_BNB = 0.14;'));
  assert.ok(fp.includes('function armMmMultiWalletBundle(tf)'));
  assert.ok(fp.includes("id: 'mm_multi_wallet_bundle', label: '参与结构·小额多钱包捆绑买盘占比过高',"));
  assert.ok(fp.includes("mm_multi_wallet_bundle: 'participation'") && fp.includes("mm_multi_wallet_bundle: ['mm_multi_wallet_bundle']"));
  assert.ok(fp.includes('...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'), 'onlyHits 接线');
  assert.ok(fp.includes('highHoldLongGap, mmMultiWalletBundle, highHoldChg60Band, mmExactRoundtrip, mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'), 'buildFactorGates 接线');
  assert.ok(fp.includes('armMmMultiWalletBundle, CONFIRM_GATE_SKIP_ARM_CODES, stripConfirmGateSkipArms,'), '导出');
  assert.ok(fp.includes("const CONFIRM_GATE_SKIP_ARM_CODES = new Set(['mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy']);"));
  const rsrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.strictEqual((rsrc.match(/'mm_multi_wallet_bundle'/g) || []).length, 1, '注册表源码带引号臂码恰 1 处（仅普通做市币清单）');
  assert.ok(rsrc.includes("'mm_holder_stall', 'mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'],"), '普通做市币清单 T326 后加一臂（T384 停 famous 后）');
});

console.log(`\n做市买点帧门·多钱包捆绑买盘占比（T325）单测：${pass} 通过，${fail} 失败`);
process.exitCode = fail > 0 ? 1 : 0;
