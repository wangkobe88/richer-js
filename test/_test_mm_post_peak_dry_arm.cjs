#!/usr/bin/env node
'use strict';
// T402 续三：做市买点帧门·峰后流动性枯竭臂 mm_post_peak_dry（FP140 / PT280）零 DB 零网络单测
// 判据 = FA 既有键 postPeakLiqPct < 16（峰后流动性比 %：自首笔起逐秒成交额里，峰值秒之后有成交各秒成交额
//   中位数 ÷ 峰值秒 ×100；null=峰值就在此刻/键缺席 → fail-open 不命中）
// 静态依据：T400 五窗 mm_early_confirm（age>=4 ∧ actTotalBnb>=2.1）189 回合，命中 24 回合（胜 3 / 12.5%）
//   净 −0.417B / ROI −8.7%，5 窗全负；24 回合 maxBlockBuyBnb 全部 <1.41（现有 mm_burst_then_dry 未覆盖）；
//   空值 33 回合 +0.776B 被 fail-open 保留。激活方=仅 mm_early_confirm。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator.js');

const ARM = 'mm_post_peak_dry';
const MM_ID = 'market_maker_regular_pit';
const EARLY_ID = 'mm_early_confirm';
const KEY = 'postPeakLiqPct';
const LINE = 16;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmPostPeakDry;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const EARLY_POLICY = () => pol(EARLY_ID).factorCheckArmActivate;
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: policy.factorCheckArmActivate, armExempt: policy.factorCheckArmExempt, trendFactors: tf });

console.log('A. 纯函数真值表 + 版本与注册');
check('A1 版本 FP140 / PT280；常量 16；注册：显式激活臂集末位、门码 [本臂]、类别=点位形态', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(FP.MM_POST_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT, LINE);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(49))[0], ARM, '显式激活臂集末位');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(49))[0], ARM, '门码表末位');
  assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
});
check('A2 真值表：15.94 命中；恰线 16 不命中 / 15.999 命中；返回读数', () => {
  assert.deepStrictEqual(arm({ [KEY]: 15.94 }), { hit: true, postPeakLiqPct: 15.94 });
  assert.strictEqual(arm({ [KEY]: 15.999 }).hit, true);
  assert.strictEqual(arm({ [KEY]: 16 }).hit, false);
  assert.strictEqual(arm({ [KEY]: 16.95 }).hit, false);
  assert.deepStrictEqual(arm({ [KEY]: 16 }), { hit: false, postPeakLiqPct: 16 });
});
check('A3 键缺席 / null / 非有限数 → fail-open 不命中（读数 null）', () => {
  for (const tf of [null, undefined, {}, { [KEY]: null }]) {
    assert.deepStrictEqual(arm(tf), { hit: false, postPeakLiqPct: null });
  }
  for (const bad of [NaN, Infinity, -Infinity, '15', true]) {
    assert.deepStrictEqual(arm({ [KEY]: bad }), { hit: false, postPeakLiqPct: null });
  }
});

console.log('B. 激活面 / 门层分派');
check('B1 激活面=仅 mm_early_confirm（早买待确认清单末位本臂）；普通做市币/后段/强势做市/其余类型一律不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [EARLY_ID], 'PT322：卖点早买空 FP 臂不激活本臂');
  assert.deepStrictEqual(pol('mm_early_sellpoint_block').factorCheckArmActivate, []);
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 19], ARM, '早买待确认清单倒数第三（续四 mm_first_big_buy_blocks 倒数第二）');
  assert.ok(!pol(MM_ID).factorCheckArmActivate.includes(ARM), '普通做市币不激活');
  assert.ok(!pol('market_maker_late_pit').factorCheckArmActivate.includes(ARM), '后段做市不激活');
  assert.ok(!pol('market_maker_rhythm_pit').factorCheckArmActivate.includes(ARM), '强势做市不激活');
  assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '不在确认帧补门跳过集');
});
check('B2 真门层分派（早买待确认真 policy）：15.94 → 拒 factor_gate_mm_post_peak_dry、门行三元组全真；16 / 16.95 / 键缺席 → 过且 [未命中, 激活, 不拦]', () => {
  const hit = viaReg(pol(EARLY_ID), { [KEY]: 15.94 });
  assert.strictEqual(hit.pass, false);
  assert.strictEqual(hit.reason, ARM);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  for (const tf of [{ [KEY]: 16 }, { [KEY]: 16.95 }, {}, { [KEY]: null }]) {
    const r = viaReg(pol(EARLY_ID), tf);
    assert.strictEqual(r.pass, true);
    assert.ok(!r.arms.includes(ARM));
    assert.deepStrictEqual(triple(r), [false, true, false]);
  }
});
check('B3 普通做市币真 policy 不激活本臂：命中帧只展示不拦（pass=true、arms 不含）', () => {
  const r = viaReg(pol(MM_ID), { [KEY]: 15.94 });
  assert.strictEqual(r.pass, true);
  assert.ok(!r.arms.includes(ARM));
  assert.deepStrictEqual(triple(r), [true, false, false]);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行 label / value / line / 类别；键缺席值如实「—（峰值就在此刻 / 键缺席）」', () => {
  const r = viaReg(pol(EARLY_ID), { [KEY]: 15.94 });
  const g = row(r);
  assert.strictEqual(g.label, '点位形态·峰后流动性枯竭');
  assert.ok(g.value.includes('15.94%'), g.value);
  assert.ok(g.line.includes('postPeakLiqPct < 16%'), g.line);
  assert.strictEqual(g.category, 'entry');
  assert.strictEqual(g.source, 'gate');
  const none = viaReg(pol(EARLY_ID), {});
  assert.strictEqual(row(none).value, '峰后流动性比 —（峰值就在此刻 / 键缺席）');
});
check('C2 信号页镜像 + 模板版本 ≥487 + 源码锁（版本/常量/臂函数/门行/onlyHits/buildFactorGates/导出/注册表）', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';"));
  assert.ok(fp.includes('const MM_POST_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT = 16;'));
  assert.ok(fp.includes('function armMmPostPeakDry(tf)'));
  assert.ok(fp.includes("id: 'mm_post_peak_dry'"));
  assert.ok(fp.includes("const mmPostPeakDryCode = mmPostPeakDry.hit ? ['mm_post_peak_dry'] : [];"));
  assert.ok(fp.includes('...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes('MM_POST_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT, armMmPostPeakDry,'));
  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT323';"));
  assert.ok(rsrc.includes("'mm_no_buyer_after_first_wave', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"), '注册表早买清单末位');  assert.ok(/mm_post_peak_dry:\s*'entry'/.test(js));
  const v = Number(/experiment_signals\.js\?v=(\d+)/.exec(html)[1]);
  assert.ok(v >= 491, `模板版本 ${v}`);
});

console.log('D. 真 FA 端到端（逐秒成交额 → postPeakLiqPct → 早买真 policy）');
function mkFA(addr, t0) {
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(addr, { createdAtMs: t0, totalSupply: 1e9, symbol: 'PPD', platform: 'flap' });
  return fa;
}
function mkTick(addr, t0, sec, li, bnb) {
  return { token_address: addr, trade_type: 'buy', trader_address: '0xw' + li, sender_address: '0xw' + li,
    price_bnb: 1e-8, bnb_amount: bnb, token_amount: bnb / 1e-8,
    block_number: 100 + sec, log_index: li, timestamp: t0 + sec * 1000,
    tx_hash: '0xt' + sec + '_' + li, platform: 'flap' };
}
check('D1 峰秒 1 BNB、之后每秒 0.1 BNB → postPeakLiqPct=10%（<16）→ 早买真 policy 拒本臂', () => {
  const T0 = 1797600000000, ADDR = '0xppd1';
  const fa = mkFA(ADDR, T0);
  fa.processTick(mkTick(ADDR, T0, 0, 1, 1), {});
  fa.processTick(mkTick(ADDR, T0, 1, 2, 0.1), {});
  fa.processTick(mkTick(ADDR, T0, 2, 3, 0.1), {});
  const tf = fa.buildFactorMap(ADDR, T0 + 2500);
  assert.strictEqual(tf[KEY], 10);
  assert.strictEqual(arm(tf).hit, true);
  const r = viaReg(pol(EARLY_ID), tf);
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM);
  assert.deepStrictEqual(triple(r), [true, true, true]);
});
check('D2 峰秒 1 BNB、之后每秒 0.2 BNB → postPeakLiqPct=20%（≥16）→ 放行', () => {
  const T0 = 1797600000000, ADDR = '0xppd2';
  const fa = mkFA(ADDR, T0);
  fa.processTick(mkTick(ADDR, T0, 0, 1, 1), {});
  fa.processTick(mkTick(ADDR, T0, 1, 2, 0.2), {});
  fa.processTick(mkTick(ADDR, T0, 2, 3, 0.2), {});
  const tf = fa.buildFactorMap(ADDR, T0 + 2500);
  assert.strictEqual(tf[KEY], 20);
  assert.strictEqual(arm(tf).hit, false);
  // 隔离本臂：清掉续四新臂键（该合成票仅 3 个块，会命中 mm_first_big_buy_blocks）
  const tfNoBig = { ...tf };
  delete tfNoBig.tradedBlkCountSinceFirstBigBuy05;
  delete tfNoBig.tradedBlkCountSinceFirstBigBuy08;
  delete tfNoBig.holdersExSybil;
  const isoPol = { ...pol(EARLY_ID), factorCheckArmActivate: pol(EARLY_ID).factorCheckArmActivate.filter((a) => !['mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip'].includes(a)) };
  const r = viaReg(isoPol, tfNoBig);
  assert.strictEqual(r.pass, true);
  assert.ok(!r.arms.includes(ARM));
});
check('D3 峰值就在此刻（之后无成交）→ postPeakLiqPct=null → fail-open 放行', () => {
  const T0 = 1797600000000, ADDR = '0xppd3';
  const fa = mkFA(ADDR, T0);
  fa.processTick(mkTick(ADDR, T0, 0, 1, 1), {});
  const tf = fa.buildFactorMap(ADDR, T0 + 500);
  assert.strictEqual(tf[KEY], null);
  assert.strictEqual(arm(tf).hit, false);
  const tfNoBig = { ...tf };
  delete tfNoBig.tradedBlkCountSinceFirstBigBuy05;
  delete tfNoBig.tradedBlkCountSinceFirstBigBuy08;
  delete tfNoBig.holdersExSybil;
  const isoPol = { ...pol(EARLY_ID), factorCheckArmActivate: pol(EARLY_ID).factorCheckArmActivate.filter((a) => !['mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip'].includes(a)) };
  const r = viaReg(isoPol, tfNoBig);
  assert.strictEqual(r.pass, true);
  assert.deepStrictEqual(triple(r), [false, true, false]);
});

console.log(`\n_test_mm_post_peak_dry_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
