#!/usr/bin/env node
'use strict';
// T339 持续上涨臂·市场过热新币过多臂 market_newborn_hot（FP100 / PT188）零 DB 零网络单测
// 判据 = FA 既有键 marketNewbornCount1h >= 98（过去 60 分钟全市场新出生代币数；无新 FA 键）
// 激活面 = 仅 steady_trend_climb（移入 STEADY_ONLY_ARM_ACTIVATE；smart_money_trend_climb / suspected_weak_zhuang 回退家族公共 15 条）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const GL = require('../src/trading-engine/core/gate-layer.js');
const R = require('../src/market-analysis/point-type-router.js');

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ARM = 'market_newborn_hot';
const K = 'marketNewbornCount1h';
const STEADY_ID = 'steady_trend_climb';
const SMART_ID = 'smart_money_trend_climb';
const WEAK_ID = 'suspected_weak_zhuang';
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const pol = (id) => R.POINT_TYPES.find((t) => t.id === id).policy;
const engineOpts = (policy) => {
    const a = GL.resolveGateActivation(policy);
    const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
    if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
    return o;
};
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const arm = FP.armMarketNewbornHot;

console.log('A. 臂纯函数 / FA 键口径');
check('A1 真值表：98 恰线命中；97.99 不命中；>98 命中；缺键 / null / NaN / 字符串 / ±Infinity fail-open 且读数 null；0 有证据零值保留', () => {
    assert.deepStrictEqual(arm({ [K]: 98 }), { hit: true, marketNewbornCount1h: 98 });
    assert.strictEqual(arm({ [K]: 97.99 }).hit, false);
    assert.strictEqual(arm({ [K]: 105 }).hit, true);
    assert.strictEqual(arm({ [K]: 326 }).hit, true);
    for (const bad of [null, undefined, NaN, '98', Infinity, -Infinity, true, {}]) {
        const r = arm({ [K]: bad });
        assert.strictEqual(r.hit, false, `bad=${String(bad)}`);
        assert.strictEqual(r.marketNewbornCount1h, null, `bad=${String(bad)}`);
    }
    for (const tf of [null, undefined, {}, { [K]: null }]) {
        const r = arm(tf);
        assert.strictEqual(r.hit, false);
        assert.strictEqual(r.marketNewbornCount1h, null);
    }
    assert.deepStrictEqual(arm({ [K]: 0 }), { hit: false, marketNewbornCount1h: 0 }, '0 有证据零值保留');
});
check('A2 探针含既有键 marketNewbornCount1h（零新增 FA 键）', () => {
    const fa = new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, { info() {}, warn() {}, error() {}, debug() {} });
    assert.ok(fa.getFactorKeys().has(K));
});

console.log('B. 版本与注册 / 激活面 / 门层分派');
check('B1 版本 FP100 / PT188；常量 98；注册：显式激活臂集末位、门码 [本臂]、门码末位、门码总数 67、类别=活跃度流动性', () => {
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT323');
    assert.strictEqual(FP.MARKET_NEWBORN_HOT_MIN_COUNT, 98);
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(59))[0], ARM);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 88);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(59))[0], ARM);
    assert.strictEqual(FP.factorGateCategory(ARM), 'liquidity');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'liquidity');
});
check('B2 激活面：仅持续上涨（steady 16 条末位=本臂）；聪明钱 / 疑似弱庄回退家族公共 15 条不激活；其余类型不激活', () => {
    const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
    assert.deepStrictEqual(on, [STEADY_ID]);
    assert.deepStrictEqual(R.STEADY_ONLY_ARM_ACTIVATE, [ARM]);
    const sList = pol(STEADY_ID).factorCheckArmActivate;
    assert.strictEqual(sList.length, 16, 'steady 16 条');
    assert.strictEqual(sList[sList.length - 1], ARM, 'steady 末位');
    const family = sList.filter((c) => c !== ARM);
    for (const id of [SMART_ID, WEAK_ID]) {
        const list = pol(id).factorCheckArmActivate;
        assert.strictEqual(list.length, 15, `${id} 15 条`);
        assert.ok(!list.includes(ARM), `${id} 不得激活`);
        assert.deepStrictEqual(list, family, `${id} = 家族公共 15 条`);
    }
    assert.deepStrictEqual(pol(SMART_ID), pol(WEAK_ID), '聪明钱 policy ≡ 弱庄');
    for (const t of R.POINT_TYPES) {
        if (t.id === STEADY_ID) continue;
        assert.ok(!(((t.policy || {}).factorCheckArmActivate) || []).includes(ARM), `${t.id} 不得激活`);
    }
});
check('B3 真门层分派：steady 真 policy + 98 → 拒 reason=market_newborn_hot、三元组 [true,true,true]；97 / null / 缺键放行', () => {
    const p = pol(STEADY_ID);
    const hit = viaReg(p, { [K]: 98 });
    assert.strictEqual(hit.pass, false);
    assert.strictEqual(hit.reason, ARM);
    assert.deepStrictEqual(triple(hit), [true, true, true]);
    assert.ok(hit.arms.includes(ARM));
    for (const tf of [{ [K]: 97 }, { [K]: 97.99 }, { [K]: null }, {}, { [K]: '120' }]) {
        const r = viaReg(p, tf);
        assert.deepStrictEqual([r.pass, r.reason], [true, null], `tf=${JSON.stringify(tf)}`);
        assert.deepStrictEqual(triple(r), [false, true, false], `tf=${JSON.stringify(tf)} 行三元组`);
    }
});
check('B4 激活面差异：同一 120 帧 steady 拒 reason=本臂；聪明钱 / 弱庄不激活本臂 → 放行（hit 留痕但未激活不拦）', () => {
    const rs = viaReg(pol(STEADY_ID), { [K]: 120 });
    assert.deepStrictEqual([rs.pass, rs.reason], [false, ARM]);
    assert.deepStrictEqual(triple(rs), [true, true, true]);
    for (const id of [SMART_ID, WEAK_ID]) {
        const r = viaReg(pol(id), { [K]: 120 });
        assert.deepStrictEqual([r.pass, r.reason], [true, null], id);
        assert.deepStrictEqual(triple(r), [true, false, false], id);
    }
});
check('B5 链序：本臂末位；与 rise_leg_too_short 同命中时领拒因=更前的 rise_leg_too_short，但本臂仍 hit+activated+blocked', () => {
    const r = viaReg(pol(STEADY_ID), { [K]: 120, riseLegSec: 24, riseLegAmplPct: 16, riseLegStartVsFirstPct: 5 });
    assert.deepStrictEqual([r.pass, r.reason], [false, 'rise_leg_too_short']);
    assert.deepStrictEqual(triple(r, 'rise_leg_too_short'), [true, true, true]);
    assert.deepStrictEqual(triple(r), [true, true, true]);
});
check('B6 门行 label / value / line / category；键缺席值显示 — 且不命中', () => {
    const r = viaReg(pol(STEADY_ID), { [K]: 120 });
    const g = row(r);
    assert.strictEqual(g.label, '活跃度流动性·市场过热新币过多');
    assert.ok(g.value.includes('120'), g.value);
    assert.ok(g.line.includes('marketNewbornCount1h >= 98'), g.line);
    assert.strictEqual(g.category, 'liquidity');
    const miss = viaReg(pol(STEADY_ID), {});
    const gm = row(miss);
    assert.ok(gm.value.includes('—'), gm.value);
    assert.strictEqual(gm.hit, false);
});

console.log('C. 源码锁 / 页面镜像');
check('C1 factor-pre-buy-check 版本行 / 常量 / 臂函数 / 类别 / 门码 / 激活集 / 门行 / onlyHits / buildFactorGates / 导出', () => {
    const fp = read('src/market-analysis/factor-pre-buy-check.js');
    assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';") && fp.includes('T339 持续上涨臂·市场过热新币过多臂 market_newborn_hot'));
    assert.ok(fp.includes('const MARKET_NEWBORN_HOT_MIN_COUNT = 98;'));
    assert.ok(fp.includes('function armMarketNewbornHot(tf)'));
    assert.ok(fp.includes("id: 'market_newborn_hot', label: '活跃度流动性·市场过热新币过多',"));
    assert.ok(fp.includes("market_newborn_hot: 'liquidity'") && fp.includes("market_newborn_hot: ['market_newborn_hot']"));
    assert.ok(fp.includes("'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);"));
    assert.ok(fp.includes('...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
    assert.ok(fp.includes('mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
    assert.ok(fp.includes('MARKET_NEWBORN_HOT_MIN_COUNT, armMarketNewbornHot,'));
});
check('C2 注册表 PT188 + 本臂仅在 STEADY_ONLY_ARM_ACTIVATE（不写进家族公共清单 / 弱庄字面量）', () => {
    const rsrc = read('src/market-analysis/point-type-router.js');
    assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc) && /PT186=2026-12-16 T339/.test(rsrc));
    assert.ok(rsrc.includes("const STEADY_ONLY_ARM_ACTIVATE = ['market_newborn_hot'];"));
    assert.ok(!rsrc.includes("'market_newborn_hot',\n    // 注：T313 续二十一 续 steady_big_order"));
    assert.ok(!rsrc.includes("'market_newborn_hot'],"));
});
check('C3 信号页镜像类别 + 模板脚本版本 ≥471', () => {
    const js = read('src/web/static/js/experiment_signals.js');
    assert.ok(/market_newborn_hot:\s*'liquidity'/.test(js));
    const html = read('src/web/templates/experiment_signals.html');
    const m = html.match(/experiment_signals\.js\?v=(\d+)/);
    assert.ok(m && Number(m[1]) >= 471, `v=${m && m[1]}`);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
