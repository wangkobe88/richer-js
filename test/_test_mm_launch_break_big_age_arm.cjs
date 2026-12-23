#!/usr/bin/env node
'use strict';
// T402 续六：破发且首个大买入块距今过久臂 mm_launch_break_big_age（FP140 / PT280）零 DB 零网络单测
// 判据 = FA 新键 minVsFirstPricePct < 0（历史最低可靠价跌破首笔成交价 = 破发）
//        AND tokenAgeSecSinceFirstBigBuy08 > 11（B0=0.8 首个大买入块距今 >11s = 长期交易后破发）
// 区分早期筹码对倒/短时回踩：马上有¥ bigAge7、DOGE bigAge10 放行；HEYI bigAge15 命中。
// T400 五窗 189 回合静态：命中 1 回合 HEYI（破发 −4.69% ∧ bigAge15，胜 0 / ROI −18.34%）；
// 与续四/续五门叠加后保留 144 回合胜 38.9% / ROI 18.30%（基线 189/36.0%/14.44%）。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FA = require('../src/services/FourMemeFactorAggregator.js');

const ARM = 'mm_launch_break_big_age';
const STALE_ARM = 'mm_first_big_buy_stale';
const BLOCKS_ARM = 'mm_first_big_buy_blocks';
const MM_ID = 'market_maker_regular_pit';
const EARLY_ID = 'mm_early_confirm';
const K_M = 'minVsFirstPricePct';
const K_A = 'tokenAgeSecSinceFirstBigBuy08';
const LINE = 11;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmLaunchBreakBigAge;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const EARLY_POLICY = () => pol(EARLY_ID).factorCheckArmActivate;
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), {
  armAllow: policy.factorCheckArmActivate, armExempt: policy.factorCheckArmExempt, trendFactors: tf,
});
const viaArm = (tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: tf });

console.log('A. 纯函数真值表 + 版本与注册');
check('A1 版本 FP140 / PT280；常量 11；注册：显式激活臂集末位、门码 [本臂]、类别=点位形态', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(FP.MM_LAUNCH_BREAK_BIG_AGE_MAX_BIG_AGE_SEC, LINE);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(46))[0], ARM, '显式激活臂集末位');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(46))[0], ARM, '门码表末位');
  assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
});
check('A2 真值表：破发(<0) ∧ age>11 才命中；HEYI 形状(−4.69,15) 命中；age=11 / 0 / 正涨幅不命中', () => {
  assert.deepStrictEqual(arm({ [K_M]: -4.69, [K_A]: 15 }), { hit: true, [K_M]: -4.69, [K_A]: 15 });
  assert.strictEqual(arm({ [K_M]: -0.01, [K_A]: 11.01 }).hit, true);
  assert.strictEqual(arm({ [K_M]: -4.69, [K_A]: 11 }).hit, false, '恰线 11 不命中（严格 >）');
  assert.strictEqual(arm({ [K_M]: 0, [K_A]: 15 }).hit, false, '未破发（0）不命中');
  assert.strictEqual(arm({ [K_M]: 1.5, [K_A]: 20 }).hit, false, '正涨幅不命中');
  // 破发但早期对倒/短时回踩：马上有¥ age7、DOGE age10 放行
  assert.strictEqual(arm({ [K_M]: -15.83, [K_A]: 7 }).hit, false);
  assert.strictEqual(arm({ [K_M]: -0.2, [K_A]: 10 }).hit, false);
});
check('A3 任一键缺席 / null / 非有限数 / 字符串 → fail-open 不命中，读数各自 null', () => {
  for (const tf of [null, undefined, {}, { [K_M]: -5 }, { [K_A]: 15 }, { [K_M]: null, [K_A]: null }]) {
    const r = arm(tf);
    assert.strictEqual(r.hit, false);
  }
  assert.deepStrictEqual(arm({ [K_M]: -5, [K_A]: null }), { hit: false, [K_M]: -5, [K_A]: null });
  assert.deepStrictEqual(arm({ [K_M]: null, [K_A]: 15 }), { hit: false, [K_M]: null, [K_A]: 15 });
  for (const bad of [NaN, Infinity, -Infinity, '-5', true, {}]) {
    assert.deepStrictEqual(arm({ [K_M]: bad, [K_A]: bad }), { hit: false, [K_M]: null, [K_A]: null });
  }
});

console.log('B. 激活面 / 门层分派');
check('B1 激活面=仅 mm_early_confirm（早买清单末位本臂；续五/续四/续三依次倒数）；其它类型不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [EARLY_ID], 'PT322：卖点早买空 FP 臂不激活本臂');
  assert.deepStrictEqual(pol('mm_early_sellpoint_block').factorCheckArmActivate, []);
  assert.strictEqual(EARLY_POLICY().length, 34);
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 16], ARM, '早买待确认清单倒序第五');
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 17], STALE_ARM);
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 18], BLOCKS_ARM);
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 19], 'mm_post_peak_dry');
  assert.ok(!pol(MM_ID).factorCheckArmActivate.includes(ARM), '普通做市币不激活');
  assert.ok(!pol('market_maker_late_pit').factorCheckArmActivate.includes(ARM), '后段做市不激活');
  assert.ok(!pol('market_maker_rhythm_pit').factorCheckArmActivate.includes(ARM), '强势做市不激活');
  assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '不在确认帧补门跳过集');
});
check('B2 真门层分派（早买真 policy）：HEYI 形状 → 拒；age=11/7、未破发、键缺席 → 过 [未命中,激活,不拦]', () => {
  const hit = viaReg(pol(EARLY_ID), { [K_M]: -4.69, [K_A]: 15 });
  assert.strictEqual(hit.pass, false);
  assert.strictEqual(hit.reason, ARM);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  for (const tf of [
    { [K_M]: -4.69, [K_A]: 11 }, { [K_M]: -15.83, [K_A]: 7 }, { [K_M]: 0, [K_A]: 15 },
    {}, { [K_M]: -4.69, [K_A]: null }, { [K_M]: null, [K_A]: 15 },
  ]) {
    const r = viaReg(pol(EARLY_ID), tf);
    assert.strictEqual(r.pass, true, JSON.stringify(tf));
    assert.ok(!r.arms.includes(ARM));
    assert.deepStrictEqual(triple(r), [false, true, false]);
  }
});
check('B3 链序：破发∧age>20 同时命中续五 stale → stale 领拒；块数<5 + 本臂命中 → blocks 领拒；普通做市币不激活本臂', () => {
  const bothStale = viaReg(pol(EARLY_ID), { [K_M]: -4.69, [K_A]: 38 });
  assert.strictEqual(bothStale.reason, STALE_ARM);
  assert.deepStrictEqual(triple(bothStale, STALE_ARM), [true, true, true]);
  assert.deepStrictEqual(triple(bothStale, ARM), [true, true, true]);
  const bothBlocks = viaReg(pol(EARLY_ID), { [K_M]: -4.69, [K_A]: 15, tradedBlkCountSinceFirstBigBuy05: 4 });
  assert.strictEqual(bothBlocks.reason, BLOCKS_ARM);
  const r = viaReg(pol(MM_ID), { [K_M]: -4.69, [K_A]: 15 });
  assert.strictEqual(r.pass, true);
  assert.deepStrictEqual(triple(r), [true, false, false]);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行 label / value / line / 类别；键缺席值如实「—」', () => {
  const r = viaReg(pol(EARLY_ID), { [K_M]: -4.69, [K_A]: 15 });
  const g = row(r);
  assert.strictEqual(g.label, '点位形态·破发且首个大买入块距今过久');
  assert.ok(g.value.includes('-4.69%') && g.value.includes('15s'), g.value);
  assert.ok(g.line.includes('minVsFirstPricePct < 0') && g.line.includes('tokenAgeSecSinceFirstBigBuy08 > 11'), g.line);
  assert.ok(g.line.includes('fail-open'), g.line);
  assert.strictEqual(g.category, 'entry');
  assert.strictEqual(g.source, 'gate');
  const none = viaReg(pol(EARLY_ID), {});
  assert.strictEqual(row(none).value, '最低/首价 —｜B0=0.8块距今 —');
});
check('C2 信号页镜像 + 模板版本 ≥490 + 源码锁（版本/常量/臂函数/门行/onlyHits/buildFactorGates/导出/注册表/FactorBuilder/FA）', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  const fb = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'), 'utf8');
  const fa = fs.readFileSync(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';"));
  assert.ok(fp.includes('const MM_LAUNCH_BREAK_BIG_AGE_MAX_BIG_AGE_SEC = 11;'));
  assert.ok(fp.includes('function armMmLaunchBreakBigAge(tf)'));
  assert.ok(fp.includes("id: 'mm_launch_break_big_age'"));
  assert.ok(fp.includes("const mmLaunchBreakBigAgeCode = mmLaunchBreakBigAge.hit ? ['mm_launch_break_big_age'] : [];"));
  assert.ok(fp.includes('...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes('MM_LAUNCH_BREAK_BIG_AGE_MAX_BIG_AGE_SEC, armMmLaunchBreakBigAge,'));
  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT323';"));
  assert.ok(rsrc.includes("'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"), '注册表早买清单末位');  assert.ok(/mm_launch_break_big_age:\s*'entry'/.test(js));
  const v = Number(/experiment_signals\.js\?v=(\d+)/.exec(html)[1]);
  assert.ok(v >= 491, `模板版本 ${v}`);
  assert.ok(fb.includes('minVsFirstPricePct: factorResults.minVsFirstPricePct ?? null'));
  assert.ok(fa.includes("if (need('minVsFirstPricePct'))"));
  assert.ok(fa.includes('minVsFirstPricePct: (() => {'));
});
check('C3 FA 新键 minVsFirstPricePct 在 getFactorKeys 探针中（含既有 tokenAgeSecSinceFirstBigBuy08）', () => {
  const keys = new Set(new FA({}).getFactorKeys());
  assert.ok(keys.has(K_M), '探针缺 minVsFirstPricePct');
  assert.ok(keys.has(K_A), '探针缺 tokenAgeSecSinceFirstBigBuy08');
});

console.log('D. 真 FA 端到端（首价锚 / 历史最低可靠价 / 阈值边界）');
const T0 = 1797600000000, ADDR = '0xlb0000000000000000000000000000000000002';
function mkTick(sec, blk, li, type, bnb, price, sender) {
  return {
    token_address: ADDR, trade_type: type, trader_address: sender, sender_address: sender,
    price_bnb: price, bnb_amount: bnb, token_amount: bnb / price,
    block_number: blk, log_index: li, timestamp: T0 + sec * 1000,
    tx_hash: `0x${blk}_${li}`, platform: 'fourmeme',
  };
}
function mkFA() {
  const fa = new FA({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'LBG', platform: 'fourmeme' });
  return fa;
}
const BREAK = [
  mkTick(0, 100, 1, 'buy', 0.8, 1e-8, '0xa'),
  mkTick(1, 101, 1, 'sell', 0.1, 0.92e-8, '0xb'),
  mkTick(2, 102, 1, 'buy', 0.05, 0.95e-8, '0xc'),
];
check('D1 真 FA：首价 1e-8 后最低可靠价 0.92e-8 → minVsFirstPricePct=−8；now=10s age10 不命中；now=11.01s 命中；now=15s 命中', () => {
  const fa = mkFA();
  for (const t of BREAK) fa.processTick(t, {});
  const f10 = fa.buildFactorMap(ADDR, T0 + 10000);
  assert.strictEqual(f10[K_M], -8);
  assert.strictEqual(f10[K_A], 10);
  assert.strictEqual(arm(f10).hit, false, 'age10 是早期回踩/对倒形状放行');
  const f1101 = fa.buildFactorMap(ADDR, T0 + 11010);
  assert.strictEqual(f1101[K_M], -8);
  assert.ok(Math.abs(f1101[K_A] - 11.01) < 1e-9, `实际 ${f1101[K_A]}`);
  assert.strictEqual(arm(f1101).hit, true);
  const f15 = fa.buildFactorMap(ADDR, T0 + 15000);
  assert.strictEqual(f15[K_M], -8);
  assert.strictEqual(f15[K_A], 15);
  assert.strictEqual(arm(f15).hit, true);
  const r = viaArm(f15);
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM);
  assert.deepStrictEqual(triple(r), [true, true, true]);
});
check('D2 真 FA：首笔即最低（未破发）→ minVsFirstPricePct=0 → 不命中；真早买 policy 放行', () => {
  const fa = mkFA();
  fa.processTick(mkTick(0, 100, 1, 'buy', 0.8, 1e-8, '0xa'), {});
  fa.processTick(mkTick(1, 101, 1, 'sell', 0.1, 1.01e-8, '0xb'), {});
  fa.processTick(mkTick(2, 102, 1, 'buy', 0.05, 1.02e-8, '0xc'), {});
  const f = fa.buildFactorMap(ADDR, T0 + 15000);
  assert.strictEqual(f[K_M], 0);
  assert.strictEqual(f[K_A], 15);
  assert.strictEqual(arm(f).hit, false);
  const r = viaArm(f);
  assert.strictEqual(r.pass, true);
  assert.deepStrictEqual(triple(r), [false, true, false]);
});
check('D3 真 FA：无可靠价（空状态）→ minVsFirstPricePct=null fail-open', () => {
  const fa = mkFA();
  const f = fa.buildFactorMap(ADDR, T0 + 15000);
  assert.strictEqual(f[K_M], null);
  assert.deepStrictEqual(arm(f), { hit: false, [K_M]: null, [K_A]: null });
});

console.log(`\n_test_mm_launch_break_big_age_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
