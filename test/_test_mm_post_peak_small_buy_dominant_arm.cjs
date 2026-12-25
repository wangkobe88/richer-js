#!/usr/bin/env node
'use strict';
// T448 做市买点帧门·峰后流动性枯竭且峰后买单小额主导臂 mm_post_peak_small_buy_dominant（FP178 / PT322）零 DB 零网络单测
//
// 用户原话（2026-12-21，实盘 59090132 票 躺 0xca58…7777「上涨到最高点后买入衰竭」）：
//   「除了 postPeakLiqPct 之外，也辨别一下高点之后买入流动性的质量，小额买入/小额捆绑买入，在峰后占比如果很大，
//     那么这个流动性根没有基本也一样了」→ 用户裁定「给 C ∧ postPeakLiqPct < 27 立门」。
//
// 臂 = postPeakLiqPct < 27 ∧ postPeakSmallBuyShareBnbPct >= 20 ∧ postPeakSmallBuyShareCntPct >= 70
//   FA 新键（价格段增量、新可靠价峰清零重计、只累计首 600s）：
//     postPeakBuyBnb = 峰后买单 BNB 合计（4 位小数；无峰后买单=0）；
//     postPeakSmallBuyShareBnbPct = 峰后买单中单笔 < 0.08 BNB 的金额占比 %（无峰后买单=null fail-open）；
//     postPeakSmallBuyShareCntPct = 峰后买单中单笔 < 0.1 BNB 的笔数占比 %（无峰后买单=null fail-open）。
//   显式激活臂（ACTIVATION_ONLY）+ 不进常规臂链 + 做市系六类型（+停用 low_pit 同组）policy factorCheckArmActivate 激活才拦。
//
// 覆盖：
//   A. 纯函数真值表 + 版本与注册
//   B. FA 新键口径（真实 FA 逐 tick 喂：峰/新峰重置/小额两线边界/非可靠价买单/chainLate/600s 窗/defer 对拍）
//   C. 激活范围 / 真门层分派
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

const ARM = 'mm_post_peak_small_buy_dominant';
const K_PL = 'postPeakLiqPct';
const K_PB = 'postPeakBuyBnb';
const K_SB = 'postPeakSmallBuyShareBnbPct';
const K_SC = 'postPeakSmallBuyShareCntPct';
const MM_TYPES = ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover',
  'market_maker_regular_pit', 'mm_early_confirm', 'mm_early_sellpoint_block', 'market_maker_late_pit', 'market_maker_low_pit', 'mm_early_organic_absorption'];
const T0 = 1700000000000;
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
function mkFA() {
  return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
}
function tick(addr, { type = 'buy', blk, li = 1, ts = T0 + 1000, bnb = 0.1, w = '0xw1', price = 1e-8 } = {}) {
  return {
    token_address: addr, trade_type: type, trader_address: w, sender_address: w,
    price_bnb: price, price_usd: price * 600, bnb_amount: bnb, token_amount: bnb / price,
    block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}`, platform: 'fourmeme',
  };
}
const W = (n) => '0x' + String(n).padStart(40, '0');
const ADDR = '0xca580000000000000000000000000000007777';
/** 直推喂入一组 tick 规格，返回 fire 因子表 */
function feedDirect(specs) {
  const fa = mkFA();
  fa.registerToken(ADDR, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  for (const s of specs) fa.processTick(tick(ADDR, s), { emitFactors: false });
  return fa.buildFactorMap(ADDR, T0 + 1000000);
}
/** 两阶段喂食：价格段全喂 + 钱包段按指定行序回推（本臂新键在价格段，钱包段回推不应二次计入） */
function feedDefer(specs, walletOrder) {
  const fa = mkFA();
  fa.registerToken(ADDR, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  const rows = specs.map((s) => tick(ADDR, s));
  for (const r of rows) fa.processTick(r, { emitFactors: false, deferWallet: true });
  const order = walletOrder || rows.map((_, i) => i);
  for (const i of order) fa.applyWalletTick(rows[i]);
  return fa.buildFactorMap(ADDR, T0 + 1000000);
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
const arm = FP.armMmPostPeakSmallBuyDominant;
check('A1 版本 FP178 / PT322；常量 27 / 20 / 70；注册：显式激活臂集倒数第二（C1 epr_gmgn_crowd_high 末位）、门码 [本臂]、门码总数 93、类别=点位形态', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(FP.MM_POST_PEAK_SMALL_BUY_DOMINANT_MAX_LIQ_PCT, 27);
  assert.strictEqual(FP.MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_BNB_SHARE_PCT, 20);
  assert.strictEqual(FP.MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_CNT_SHARE_PCT, 70);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(11))[0], ARM);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(11))[0], ARM);
  assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
});
check('A2 真值表：三条件同时满足才命中（PL 严格 <27；小额两占比 >=20 / >=70 含恰线）；边界各一档', () => {
  const hit = (pl, sb, sc) => arm({ [K_PL]: pl, [K_SB]: sb, [K_SC]: sc, [K_PB]: 0.3 }).hit;
  // 恰线全过：PL 26.99（<27）、sb 20、sc 70
  assert.strictEqual(hit(26.99, 20, 70), true);
  assert.strictEqual(hit(26.999, 20.01, 70.01), true);
  // PL 恰 27 不中（严格小于）
  assert.strictEqual(hit(27, 20, 70), false);
  assert.strictEqual(hit(27.01, 90, 90), false);
  // 任一占比差一档不中
  assert.strictEqual(hit(26.99, 19.99, 70), false);
  assert.strictEqual(hit(26.99, 20, 69.99), false);
  // 案源 躺：PL 16.66 / <0.08 金额占比 23.8 / <0.1 笔数占比 80 → 命中
  assert.strictEqual(hit(16.66, 23.8, 80), true);
  // 静态命中样本：FakeCZ PL10.03（金额占比 100/笔数 100）；典型未命中：喜羊羊 PL20.82/金额 2.21/笔数 80（金额不足）
  assert.strictEqual(hit(10.03, 100, 100), true);
  assert.strictEqual(hit(20.82, 2.21, 80), false);
  // 典型未命中：汤圆 PL56.59（PL 不低）
  assert.strictEqual(hit(56.59, 100, 100), false);
});
check('A3 缺证据 fail-open：四键任一缺失/非数值 → 不命中（读数 null）；空表全 null', () => {
  for (const v of [null, undefined, NaN, '20', Infinity, -Infinity]) {
    const r = arm({ [K_PL]: 10, [K_SB]: v, [K_SC]: 80, [K_PB]: 0.2 });
    assert.strictEqual(r.hit, false, `sb=${String(v)}`);
    assert.strictEqual(r.smallBuyShareBnbPct, null, `sb=${String(v)}`);
    const r2 = arm({ [K_PL]: 10, [K_SB]: 50, [K_SC]: v, [K_PB]: 0.2 });
    assert.strictEqual(r2.hit, false, `sc=${String(v)}`);
    assert.strictEqual(r2.smallBuyShareCntPct, null, `sc=${String(v)}`);
    const r3 = arm({ [K_PL]: v, [K_SB]: 50, [K_SC]: 80, [K_PB]: 0.2 });
    assert.strictEqual(r3.hit, false, `pl=${String(v)}`);
    assert.strictEqual(r3.postPeakLiqPct, null, `pl=${String(v)}`);
  }
  // postPeakBuyBnb 缺失不影响判定（仅展示键），非有限数读数 null
  assert.strictEqual(arm({ [K_PL]: 10, [K_SB]: 50, [K_SC]: 80 }).hit, true);
  assert.strictEqual(arm({ [K_PL]: 10, [K_SB]: 50, [K_SC]: 80, [K_PB]: NaN }).postPeakBuyBnb, null);
  for (const tf of [null, undefined, {}]) {
    assert.deepStrictEqual(arm(tf), { hit: false, postPeakLiqPct: null, smallBuyShareBnbPct: null, smallBuyShareCntPct: null, postPeakBuyBnb: null });
  }
});

console.log('B. FA 新键 postPeakBuyBnb / postPeakSmallBuyShareBnbPct / postPeakSmallBuyShareCntPct（真实 FA 逐 tick 喂）');
check('B1 峰后买单累计：首笔可靠价=峰（不计）；峰后买计入；两线边界（<0.08 / <0.1 严格小于）；非可靠价买单（0.001）照计；卖出不计', () => {
  const f0 = feedDirect([
    { blk: 100, li: 1, ts: T0, bnb: 0.5, price: 1e-8, w: W(1) },            // 首笔可靠价 → 峰（不计）
    { type: 'sell', blk: 100, li: 2, ts: T0 + 1000, bnb: 0.01, price: 1e-8, w: W(1) },
    { blk: 101, li: 1, ts: T0 + 2000, bnb: 0.05, price: 1e-8, w: W(2) },     // 0.05 < 0.08 ∧ <0.1
    { blk: 101, li: 2, ts: T0 + 3000, bnb: 0.2, price: 1e-8, w: W(3) },      // 0.2 大单
    { blk: 102, li: 1, ts: T0 + 4000, bnb: 0.08, price: 1e-8, w: W(4) },     // 0.08 恰线：不算小额金额（<0.08 假）∧ 算小额笔数（<0.1 真）
    { blk: 102, li: 2, ts: T0 + 5000, bnb: 0.1, price: 1e-8, w: W(5) },      // 0.1 恰线：两线都不算小额
    { blk: 103, li: 1, ts: T0 + 6000, bnb: 0.001, price: 1e-8, w: W(6) },    // 非可靠价（<0.002）但喂 FA 的买单：照计
  ]);
  assert.strictEqual(f0[K_PB], 0.431);          // 0.05+0.2+0.08+0.1+0.001
  assert.strictEqual(f0[K_SB], 11.83);          // (0.05+0.001)/0.431 = 11.8318 → 11.83
  assert.strictEqual(f0[K_SC], 60);             // (0.05,0.08,0.001)=3/5 = 60
});
check('B2 无峰后买单 → postPeakBuyBnb 0、两份额键 null；仅卖出后同款；从未有新峰（无可靠价）→ 同', () => {
  const f = feedDirect([{ blk: 100, li: 1, ts: T0, bnb: 0.5, price: 1e-8, w: W(1) }]);
  assert.strictEqual(f[K_PB], 0);
  assert.strictEqual(f[K_SB], null);
  assert.strictEqual(f[K_SC], null);
  const f2 = feedDirect([
    { blk: 100, li: 1, ts: T0, bnb: 0.5, price: 1e-8, w: W(1) },
    { type: 'sell', blk: 101, li: 1, ts: T0 + 2000, bnb: 0.3, price: 1e-8, w: W(1) },
  ]);
  assert.strictEqual(f2[K_PB], 0);
  assert.strictEqual(f2[K_SB], null);
  assert.strictEqual(f2[K_SC], null);
  // 只有非可靠价买单（0.001 < 0.002）→ 从未建立可靠价峰 → 不计
  const f3 = feedDirect([{ blk: 100, li: 1, ts: T0, bnb: 0.001, price: 1e-8, w: W(1) }]);
  assert.strictEqual(f3[K_PB], 0);
  assert.strictEqual(f3[K_SB], null);
});
check('B3 ★新可靠价峰出现 → 峰后累计清零重计，峰 tick 本身不计；之后买单重新累计', () => {
  const f = feedDirect([
    { blk: 100, li: 1, ts: T0, bnb: 0.5, price: 1e-8, w: W(1) },           // 峰1
    { blk: 101, li: 1, ts: T0 + 2000, bnb: 0.05, price: 1e-8, w: W(2) },   // 峰1 后小买
    { blk: 102, li: 1, ts: T0 + 3000, bnb: 0.3, price: 2e-8, w: W(3) },    // 新峰2（本身不计）
    { blk: 103, li: 1, ts: T0 + 4000, bnb: 0.06, price: 2e-8, w: W(4) },   // 峰2 后小买
    { blk: 104, li: 1, ts: T0 + 5000, bnb: 0.2, price: 2e-8, w: W(5) },    // 峰2 后大买
  ]);
  assert.strictEqual(f[K_PB], 0.26);
  assert.strictEqual(f[K_SB], 23.08);   // 0.06/0.26 = 23.0769
  assert.strictEqual(f[K_SC], 50);      // 1/2
});
check('B4 ★chainLate 迟到旧块买单不计入峰后买（链上序口径）；等价位挂峰（不严格更高）后买单照计', () => {
  const f = feedDirect([
    { blk: 100, li: 1, ts: T0, bnb: 0.5, price: 1e-8, w: W(1) },
    { blk: 105, li: 1, ts: T0 + 2000, bnb: 0.06, price: 1e-8, w: W(2) },   // 同价非新峰 → 计
    { blk: 103, li: 2, ts: T0 + 2500, bnb: 0.5, price: 1e-8, w: W(3) },    // 旧块 late → 不计
  ]);
  assert.strictEqual(f[K_PB], 0.06);
  assert.strictEqual(f[K_SB], 100);
  assert.strictEqual(f[K_SC], 100);
});
check('B5 ★600s 窗：首笔起 >600s 的峰后买单不再累计（与 postPeakLiqPct 同窗）；窗内计入', () => {
  const f = feedDirect([
    { blk: 100, li: 1, ts: T0, bnb: 0.5, price: 1e-8, w: W(1) },
    { blk: 101, li: 1, ts: T0 + 600000, bnb: 0.05, price: 1e-8, w: W(2) },     // 恰 600s 计入
    { blk: 102, li: 1, ts: T0 + 601000, bnb: 0.2, price: 1e-8, w: W(3) },      // >600s 不计
  ]);
  assert.strictEqual(f[K_PB], 0.05);
  assert.strictEqual(f[K_SB], 100);
  assert.strictEqual(f[K_SC], 100);
});
check('B6 ★两阶段喂食（deferWallet）与直推一致；乱序钱包段回推不改变新键（价格段恰计一次）', () => {
  const specs = [
    { blk: 100, li: 1, ts: T0, bnb: 0.5, price: 1e-8, w: W(1) },
    { blk: 101, li: 1, ts: T0 + 2000, bnb: 0.05, price: 1e-8, w: W(2) },
    { blk: 101, li: 2, ts: T0 + 2500, bnb: 0.2, price: 1e-8, w: W(3) },
    { blk: 102, li: 1, ts: T0 + 3000, bnb: 0.3, price: 2e-8, w: W(4) },
    { blk: 103, li: 1, ts: T0 + 4000, bnb: 0.06, price: 2e-8, w: W(5) },
    { blk: 104, li: 1, ts: T0 + 5000, bnb: 0.08, price: 2e-8, w: W(6) },
  ];
  const d = feedDirect(specs);
  const z = feedDefer(specs, null);
  assert.deepStrictEqual([z[K_PB], z[K_SB], z[K_SC]], [d[K_PB], d[K_SB], d[K_SC]]);
  assert.deepStrictEqual([d[K_PB], d[K_SB], d[K_SC]], [0.14, 42.86, 100]); // 0.06+0.08：0.08 不算金额小额、算笔数小额
  const rev = specs.map((_, i) => specs.length - 1 - i);
  const zr = feedDefer(specs, rev);
  assert.deepStrictEqual([zr[K_PB], zr[K_SB], zr[K_SC]], [d[K_PB], d[K_SB], d[K_SC]]);
});
check('B7 getFactorKeys 探针含三键 / FactorBuilder 透传 / ConditionEvaluator 可引用；静态挂载两线', () => {
  const fa = mkFA();
  for (const k of [K_PB, K_SB, K_SC]) {
    assert.ok(fa.getFactorKeys().has(k), k);
    assert.strictEqual(buildFactorValuesForTimeSeries({ [k]: 12.5 })[k], 12.5);
  }
  const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator.js');
  const ev = new ConditionEvaluator();
  assert.strictEqual(ev.validateCondition(`${K_PL} < 27 AND ${K_SB} >= 20 AND ${K_SC} >= 70`, fa.getFactorKeys()).valid, true);
  assert.deepStrictEqual(FA.POST_PEAK_SMALL_BUY_LINES, { bnbLine: 0.08, cntLine: 0.1 });
});

console.log('C. 激活范围 / 真实门层分派');
check('C1 ★激活面 = 做市系六类型 + 停用 low_pit 同组（共 7 类型，每类型本臂末位）；其余类型不激活', () => {
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual([...on].sort(), ['high_momentum_cool_turnover','market_maker_late_pit','market_maker_regular_pit','mm_early_confirm','mm_early_organic_absorption','mm_early_organic_momentum'].sort(), 'GD-1 后 rhythm/low_pit 不再激活本臂');
  assert.deepStrictEqual(pol('mm_early_sellpoint_block').factorCheckArmActivate, []);
  for (const id of ['mm_early_organic_momentum','high_momentum_cool_turnover','mm_early_organic_absorption','market_maker_regular_pit','mm_early_confirm','market_maker_late_pit']) {
    const list = pol(id).factorCheckArmActivate;
    if (id === 'market_maker_regular_pit') {
      // P-20261222-0400：普通做市币 policy 末位追加 mm_reg_launch_bundle_cluster_dom，本臂退居倒数第二
      assert.strictEqual(list[list.length - 2], ARM, `${id} 本臂倒数第二`);
      assert.strictEqual(list[list.length - 1], 'mm_reg_launch_bundle_cluster_dom', `${id} 末位=reg-launch-bundle`);
      assert.strictEqual(list[list.length - 3], 'mm_small_bundle_share_high', `${id} 本臂紧随 T446`);
    } else if (id === 'high_momentum_cool_turnover') {
      assert.strictEqual(list[list.length - 4], ARM, `${id} 本臂倒数第四（P-20261223-1340 追加 hmct_holders_ex_dust_low）`);
      assert.strictEqual(list[list.length - 3], 'hmct_sybil_cluster_thin', `${id} 倒数第三=hmct-sybil-thin`);
      assert.strictEqual(list[list.length - 2], 'hmct_chg30_overextended', `${id} 倒数第二=hmct-chg30-overextended`);
      assert.strictEqual(list[list.length - 1], 'hmct_holders_ex_dust_low', `${id} 末位=hmct-holders-ex-dust-low`);
      assert.strictEqual(list[list.length - 5], 'mm_small_bundle_share_high', `${id} 本臂紧随 T446`);
    } else if (id === 'mm_early_organic_momentum' || id === 'mm_early_organic_absorption') {
      assert.strictEqual(list[list.length - 3], ARM, `${id} 本臂倒数第三（P-20261224 追加 organic_max_block_buy_wallets_low）`);
      assert.strictEqual(list[list.length - 2], 'organic_dev_selfbuy_high', `${id} 倒数第二=organic-dev-selfbuy-high`);
      assert.strictEqual(list[list.length - 1], 'organic_max_block_buy_wallets_low', `${id} 末位=organic-max-block-buy-wallets-low`);
      assert.strictEqual(list[list.length - 4], 'mm_small_bundle_share_high', `${id} 本臂紧随 T446`);
    } else if (id === 'market_maker_late_pit') {
      // PT334（P-20261225-0551-late-famous-sell-pending）：末位追加 mm_late_famous_sell_pending，本臂退居倒数第二
      assert.strictEqual(list[list.length - 2], ARM, `${id} 本臂倒数第二`);
      assert.strictEqual(list[list.length - 3], 'mm_small_bundle_share_high', `${id} 本臂紧随 T446`);
      assert.strictEqual(list[list.length - 1], 'mm_late_famous_sell_pending', `${id} 末位=PT334 新臂`);
    } else {
      assert.strictEqual(list[list.length - 1], ARM, `${id} 本臂末位`);
      assert.strictEqual(list[list.length - 2], 'mm_small_bundle_share_high', `${id} 本臂紧随 T446`);
    }
  }
  for (const t of R.POINT_TYPES) {
    if (MM_TYPES.includes(t.id)) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('C2 ★真门层分派（organic 真 policy）：命中 → 拒 reason=ARM、门行三元组全真、rawHits 含；任一边界不满足 / 键缺席 → 过', () => {
  const p = pol('mm_early_organic_momentum');
  const hit = viaReg(p, { [K_PL]: 16.66, [K_SB]: 23.8, [K_SC]: 80, [K_PB]: 0.455 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  // PL 恰 27 不拦
  const pl27 = viaReg(p, { [K_PL]: 27, [K_SB]: 23.8, [K_SC]: 80 });
  assert.deepStrictEqual([pl27.pass, pl27.reason], [true, null]);
  assert.deepStrictEqual(triple(pl27), [false, true, false]);
  // 金额占比恰 20 / 笔数占比恰 70 → 过（含恰线）
  const atLine = viaReg(p, { [K_PL]: 20, [K_SB]: 20, [K_SC]: 70 });
  assert.deepStrictEqual([atLine.pass, atLine.reason], [false, ARM]);
  assert.strictEqual(viaReg(p, { [K_PL]: 20, [K_SB]: 19.99, [K_SC]: 70 }).reason, null);
  assert.strictEqual(viaReg(p, { [K_PL]: 20, [K_SB]: 20, [K_SC]: 69.99 }).reason, null);
  // 键缺席 → fail-open 不拦
  const missing = viaReg(p, {});
  assert.deepStrictEqual([missing.pass, missing.reason], [true, null]);
  assert.deepStrictEqual(triple(missing), [false, true, false]);
});
check('C3 其余做市类型经各自 policy 也拦；非做市类型不激活；常态（无 allow）只展示不拦', () => {
  for (const id of ['mm_early_organic_momentum','high_momentum_cool_turnover','mm_early_organic_absorption','market_maker_regular_pit','mm_early_confirm','market_maker_late_pit']) {
    const r = viaReg(pol(id), { [K_PL]: 20, [K_SB]: 100, [K_SC]: 100 });
    assert.strictEqual(r.reason, ARM, id);
  }
  for (const id of ['normal', 'high_hold_retail', 'steady_trend_climb']) {
    const r = viaReg(pol(id), { [K_PL]: 20, [K_SB]: 100, [K_SC]: 100 });
    assert.notStrictEqual(r.reason, ARM, id);
  }
  const raw = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [K_PL]: 20, [K_SB]: 100, [K_SC]: 100 } });
  assert.deepStrictEqual([raw.pass, ...triple(raw)], [true, true, false, false]);
});

console.log('D. 门行 / 文案 / 镜像 / 接线源码锁');
check('D1 门行倒数第二=本臂（mm_small_bundle_share_high 之后、C1 epr_gmgn_crowd_high 之前）；label / value / line 写明键与阈值；类别=点位形态', () => {
  const r = viaReg(pol('mm_early_organic_momentum'), { [K_PL]: 16.66, [K_SB]: 23.8, [K_SC]: 80, [K_PB]: 0.455 });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (11)], ARM);
  assert.strictEqual(ids[ids.length - (12)], 'mm_small_bundle_share_high');
  assert.strictEqual(ids[ids.length - (10)], 'epr_gmgn_crowd_high');
  const g = row(r);
  assert.strictEqual(g.label, '点位形态·峰后流动性枯竭且峰后买单小额主导');
  assert.ok(g.value.includes('16.66%') && g.value.includes('23.8%') && g.value.includes('80%') && g.value.includes('0.455B'), g.value);
  assert.ok(g.line.includes(`${K_PL} < 27`) && g.line.includes(`${K_SB} >= 20`) && g.line.includes(`${K_SC} >= 70`) && g.line.includes('0.08 BNB') && g.line.includes('0.1 BNB'), g.line);
  assert.strictEqual(g.category, 'entry');
  // 键缺席读数「—」
  const rNo = viaReg(pol('mm_early_organic_momentum'), {});
  assert.ok(row(rNo).value.includes('—'), row(rNo).value);
});
check('D2 信号页类别镜像 + 模板脚本版本 >=510', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_post_peak_small_buy_dominant:\s*'entry'/.test(js));
  const v = Number((fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8').match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 510, `模板版本 ${v}`);
});
check('D3 接线源码锁：FA 常量/状态/写点/读点/普通键/静态挂载；FP 常量/函数/门行/onlyHits/buildFactorGates/导出；router 七处', () => {
  const fa = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fa.includes('const POST_PEAK_SMALL_BUY_BNB_LINE = 0.08;'));
  assert.ok(fa.includes('const POST_PEAK_SMALL_BUY_CNT_LINE = 0.1;'));
  assert.ok(fa.includes('_postPeakBuyBnb: 0,') && fa.includes('_postPeakBuyCnt: 0,'));
  assert.ok(fa.includes('_postPeakSmallBuyBnb08: 0,') && fa.includes('_postPeakSmallBuyCnt10: 0,'));
  assert.ok(fa.includes('let _postPeakReset = false;'));
  assert.ok(fa.includes('state._postPeakBuyBnb += bnbAmount;'));
  assert.ok(fa.includes('state._postPeakSmallBuyBnb08 += bnbAmount;'));
  assert.ok(fa.includes('state._postPeakSmallBuyCnt10 += 1;'));
  assert.ok(fa.includes('postPeakBuyBnb: _postPeakBuyBnb,'));
  assert.ok(fa.includes('postPeakSmallBuyShareBnbPct: _postPeakSmallBuyShareBnbPct,'));
  assert.ok(fa.includes('postPeakSmallBuyShareCntPct: _postPeakSmallBuyShareCntPct,'));
  assert.ok(fa.includes('FourMemeFactorAggregator.POST_PEAK_SMALL_BUY_LINES = Object.freeze({'));
  const fp = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';"));
  assert.ok(fp.includes('const MM_POST_PEAK_SMALL_BUY_DOMINANT_MAX_LIQ_PCT = 27;'));
  assert.ok(fp.includes('const MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_BNB_SHARE_PCT = 20;'));
  assert.ok(fp.includes('const MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_CNT_SHARE_PCT = 70;'));
  assert.ok(fp.includes('function armMmPostPeakSmallBuyDominant(tf)'));
  assert.ok(fp.includes("id: 'mm_post_peak_small_buy_dominant', label: '点位形态·峰后流动性枯竭且峰后买单小额主导',"));
  assert.ok(fp.includes("mm_post_peak_small_buy_dominant: 'entry'") && fp.includes("mm_post_peak_small_buy_dominant: ['mm_post_peak_small_buy_dominant']"));
  assert.ok(fp.includes('...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'), 'onlyHits 接线');
  assert.ok(fp.includes('mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'), 'buildFactorGates 接线');
  assert.ok(fp.includes('MM_POST_PEAK_SMALL_BUY_DOMINANT_MAX_LIQ_PCT, MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_BNB_SHARE_PCT, MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_CNT_SHARE_PCT, armMmPostPeakSmallBuyDominant,'), '导出');
  const rsrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc));
  assert.strictEqual((rsrc.match(/'mm_post_peak_small_buy_dominant'/g) || []).length, 6, 'GD-1 后仅剩 6 个做市类型激活（rhythm/low_pit 已移除）');
});

console.log(`\n做市买点帧门·峰后流动性枯竭且峰后买单小额主导（T448）单测：${pass} 通过，${fail} 失败`);
process.exitCode = fail > 0 ? 1 : 0;
