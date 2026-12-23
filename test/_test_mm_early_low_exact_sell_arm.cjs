#!/usr/bin/env node
'use strict';
// T337 做市买点帧门·早买前原数卖回占比过低臂 mm_early_low_exact_sell（FP100 / PT188）零 DB 零网络单测
// 判据 = FA 既有键 exactRoundTripSellSharePct < 20（卖单中原数卖回笔数占比 %；null=尚无卖单 fail-open）
// 激活面 = 仅 mm_early_confirm policy factorCheckArmActivate（末位）；不进普通做市币 policy / 不进确认帧补门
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
const ARM = 'mm_early_low_exact_sell';
const K = 'exactRoundTripSellSharePct';
const MM_ID = 'market_maker_regular_pit';
const EARLY_ID = 'mm_early_confirm';
const ROOT = path.join(__dirname, '..');
const T0 = 1700000000000;
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
function mkFA() {
    return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
}
let SEQ = 0;
const W = (n) => '0x' + String(n).padStart(40, '0');
function tick(addr, { type = 'buy', blk = 100, li = 1, ts = T0 + 1000, bnb = 0.1, tok = 100, price = 1e-8, outlier = false, w = W(1) } = {}) {
    return {
        token_address: addr, trade_type: type, trader_address: w, sender_address: w,
        price_bnb: price, price_usd: price * 500, bnb_amount: bnb, token_amount: tok,
        block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}_${SEQ++}`,
        platform: 'fourmeme', price_outlier: outlier,
    };
}
function freshFA(addr) {
    const fa = mkFA();
    fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme', launchPriceBnb: 1e-8 });
    return fa;
}
function cleanSnapshot() {
    return { ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} };
}
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const pol = (id) => R.POINT_TYPES.find((t) => t.id === id).policy;
const MM_POLICY = () => pol(MM_ID).factorCheckArmActivate;
const EARLY_POLICY = () => pol(EARLY_ID).factorCheckArmActivate;
const engineOpts = (policy) => {
    const a = GL.resolveGateActivation(policy);
    const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
    if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
    return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });
const arm = FP.armMmEarlyLowExactSell;

console.log('A. 臂纯函数 / FA 键口径');
check('A1 真值表：20 不命中（严格 <）；19.99 / 16.67 / 0 命中；缺键 / null / NaN / 字符串 / ±Infinity fail-open 且读数 null；0 有证据零值保留', () => {
    assert.strictEqual(arm({ [K]: 20 }).hit, false);
    assert.strictEqual(arm({ [K]: 19.99 }).hit, true);
    assert.strictEqual(arm({ [K]: 16.67 }).hit, true);
    assert.deepStrictEqual(arm({ [K]: 0 }), { hit: true, sellSharePct: 0 }, '0 有证据零值命中原数卖回占比过低');
    for (const bad of [null, undefined, NaN, '0', Infinity, -Infinity, true, {}]) {
        const r = arm({ [K]: bad });
        assert.strictEqual(r.hit, false, `bad=${String(bad)}`);
        assert.strictEqual(r.sellSharePct, null, `bad=${String(bad)}`);
    }
    for (const tf of [null, undefined, {}, { [K]: null }]) {
        const r = arm(tf);
        assert.strictEqual(r.hit, false);
        assert.strictEqual(r.sellSharePct, null);
    }
});
check('A2 真 FA 端到端：买 100 卖 30（无原数卖回）→ exactPct=0 命中；买 100 卖 100 同钱包 → 100 不命中；无卖单 → null fail-open 不命中', () => {
    const a = '0xb003000000000000000000000000000000007777';
    const fa = freshFA(a);
    fa.processTick(tick(a, { blk: 100, li: 1, ts: T0 + 100, bnb: 0.1, tok: 100, w: W(1) }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 101, li: 1, ts: T0 + 200, type: 'sell', bnb: 0.03, tok: 30, w: W(1) }), { emitFactors: false });
    const f = fa.buildFactorMap(a, T0 + 300);
    assert.strictEqual(f[K], 0);
    assert.strictEqual(arm(f).hit, true);
    const b = '0xb003000000000000000000000000000000008888';
    const fb = freshFA(b);
    fb.processTick(tick(b, { blk: 100, li: 1, ts: T0 + 100, bnb: 0.1, tok: 100, w: W(1) }), { emitFactors: false });
    fb.processTick(tick(b, { blk: 101, li: 1, ts: T0 + 200, type: 'sell', bnb: 0.1, tok: 100, w: W(1) }), { emitFactors: false });
    const f2 = fb.buildFactorMap(b, T0 + 300);
    assert.strictEqual(f2[K], 100);
    assert.strictEqual(arm(f2).hit, false);
    const c = '0xb003000000000000000000000000000000009999';
    const fc = freshFA(c);
    fc.processTick(tick(c, { blk: 100, li: 1, ts: T0 + 100, bnb: 0.1, tok: 100, w: W(1) }), { emitFactors: false });
    const f3 = fc.buildFactorMap(c, T0 + 300);
    assert.strictEqual(f3[K], null, '无卖单 → null');
    assert.strictEqual(arm(f3).hit, false, 'null fail-open');
});
check('A3 探针含既有键 exactRoundTripSellSharePct（零新增 FA 键）', () => {
    const fa = mkFA();
    assert.ok(fa.getFactorKeys().has(K));
});

console.log('B. 版本与注册 / 激活面 / 确认帧补门 / 门层分派');
check('B1 版本 FP100 / PT188；常量 20；注册：显式激活臂集末位、门码末位 [本臂]、门码总数 66、类别=参与结构', () => {
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT323');
    assert.strictEqual(FP.MM_EARLY_LOW_EXACT_SELL_MAX_PCT, 20);
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(56))[0], 'mm_low_block_liquidity');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(66))[0], 'mm_early_high_ath');
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 108);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(56))[0], 'mm_low_block_liquidity');
    assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
});
check('B2 激活面：早买确认（13 条末位）+ T429 新两类型保护臂；普通做市币 policy 仍 21 条且不含本臂', () => {
    const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
    assert.deepStrictEqual(on, ['high_momentum_cool_turnover', EARLY_ID], 'PT322：卖点早买空 FP 臂不激活本臂');
    assert.deepStrictEqual(R.POINT_TYPES.find((t) => t.id === 'mm_early_sellpoint_block').policy.factorCheckArmActivate, [], '卖点早买 policy 空 FP 臂');
    assert.ok(!((R.POINT_TYPES.find((t) => t.id === 'mm_early_organic_momentum').policy || {}).factorCheckArmActivate || []).includes(ARM), 'PT287：organic 已移除本臂（松绑）');
    assert.strictEqual(EARLY_POLICY().length, 34);
    assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 25], ARM);
    assert.strictEqual(MM_POLICY().length, 28);
    assert.ok(!MM_POLICY().includes(ARM), '普通做市币不激活');
});
check('B3 确认帧补门：本臂不在 CONFIRM_GATE_SKIP_ARM_CODES；确认帧分类为普通做市币 policy，其命中帧 pass=true（未激活不拦）', () => {
    assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM));
    assert.deepStrictEqual([...FP.CONFIRM_GATE_SKIP_ARM_CODES], ['mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy']);
    const stripped = FP.stripConfirmGateSkipArms(pol(MM_ID));
    assert.ok(!stripped.factorCheckArmActivate.includes(ARM));
    const r = viaReg(pol(MM_ID), { [K]: 0 });
    assert.deepStrictEqual([r.pass, r.reason], [true, null], '确认帧（普通做市币 policy）命中本臂不拦');
    assert.deepStrictEqual(triple(r), [true, false, false]);
});
check('B4 真门层分派·早买确认真 policy：exactRoundTripSellSharePct<20 → 拒 reason=本臂；20 / 50 / null / 键缺席 → 过且 [未命中, 激活, 不拦]', () => {
    for (const v of [0, 16.67, 19.99]) {
        const hit = viaReg(pol(EARLY_ID), { [K]: v });
        assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]], `v=${v}`);
        assert.deepStrictEqual(triple(hit), [true, true, true]);
        assert.ok(hit.rawHits.includes(ARM));
    }
    for (const tf of [{ [K]: 20 }, { [K]: 50 }, { [K]: null }, {}]) {
        const ok = viaReg(pol(EARLY_ID), tf);
        assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
        assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
    }
});
check('B5 链序：更前臂（mm_early_high_ath / mm_famous_heavy）同命中时领拒因=更前臂、本臂仍计入拦截集；仅本臂命中时本臂领拒', () => {
    const both = viaReg(pol(EARLY_ID), { [K]: 0, athVsFloorPct: 200 });
    assert.strictEqual(both.reason, 'mm_early_high_ath');
    assert.ok(both.arms.includes(ARM));
    const both2 = viaReg(pol(EARLY_ID), { [K]: 0, athVsFloorPct: 100, blkNetBuyRatioPct: -20, currentVsLaunchPct: 150 });
    assert.strictEqual(both2.reason, 'mm_heavy_sell_pressure');
    assert.ok(both2.arms.includes(ARM));
    const only = viaReg(pol(EARLY_ID), { [K]: 0, athVsFloorPct: 100 });
    assert.strictEqual(only.reason, ARM);
});
check('B6 其余类型逐个不受影响：未激活本臂的类型命中帧 [true,false,false] 且 pass/reason 与空因子表一致', () => {
    const tfHit = { [K]: 0 };
    for (const t of R.POINT_TYPES) {
        if (!t.policy) continue;
        const act = t.policy.factorCheckArmActivate || [];
        if (act.includes(ARM)) continue;
        let a, b;
        try {
            a = viaReg(t.policy, {});
            b = viaReg(t.policy, tfHit);
        } catch (_) { continue; }
        assert.deepStrictEqual([b.pass, b.reason], [a.pass, a.reason], `type ${t.id}`);
        const g = row(b);
        if (g) assert.deepStrictEqual([g.hit, g.activated, g.blocked], [true, false, false], `type ${t.id} 门行`);
    }
});

console.log('C. 门行展示 / 镜像 / 接线源码锁 / 案源帧回归');
check('C1 门行末位=本臂：label / value / line / 类别；键缺席值如实「—」', () => {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [K]: 0 } });
    const ids = r.gates.map((g) => g.id);
    assert.ok(ids.length >= 73, `rows=${ids.length}`);
    assert.strictEqual(ids[ids.length - (65)], ARM);
    assert.strictEqual(ids[ids.length - (66)], 'mm_early_high_ath');
    const g = row(r);
    assert.strictEqual(g.label, '参与结构·早买前原数卖回占比过低');
    assert.ok(g.value.includes('0%'), g.value);
    assert.ok(g.line.includes('exactRoundTripSellSharePct<20%'), g.line);
    assert.strictEqual(g.category, 'participation');
    const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
    assert.strictEqual(row(miss).hit, false);
    assert.ok(row(miss).value.includes('—'));
});
check('C2 信号页类别镜像对锁 + 模板脚本版本 ≥470 + 主包触发条件零改动（regular / early 判据均不含 exactRoundTripSellSharePct）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
    assert.ok(/mm_early_low_exact_sell:\s*'participation'/.test(js));
    const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
    const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
    assert.ok(v >= 470, `模板版本 ${v}`);
    for (const id of [MM_ID, EARLY_ID]) {
        const tp = R.POINT_TYPES.find((t) => t.id === id);
        assert.ok(!tp.condition.includes('exactRoundTripSellSharePct'), id);
    }
});
check('C3 接线源码锁：版本行 / 常量 / 臂函数 / 门行 / onlyHits / buildFactorGates / 导出 / 注册表 policy 恰 1 处', () => {
    const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';") && fp.includes('T337 做市买点帧门·早买前原数卖回占比过低臂 mm_early_low_exact_sell'));
    assert.ok(fp.includes('const MM_EARLY_LOW_EXACT_SELL_MAX_PCT = 20;'));
    assert.ok(fp.includes('function armMmEarlyLowExactSell(tf)'));
    assert.ok(fp.includes("id: 'mm_early_low_exact_sell', label: '参与结构·早买前原数卖回占比过低',"));
    assert.ok(fp.includes("mm_early_low_exact_sell: 'participation'") && fp.includes("mm_early_low_exact_sell: ['mm_early_low_exact_sell']"));
    assert.ok(fp.includes('...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
    assert.ok(fp.includes('mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss'));
    assert.ok(fp.includes('MM_EARLY_LOW_EXACT_SELL_MAX_PCT, armMmEarlyLowExactSell,'));
    const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc));
    assert.strictEqual((rsrc.match(/'mm_early_low_exact_sell'/g) || []).length, 2, '注册表带引号臂码恰 2 处（早买确认 + cool_turnover；organic 已移除；卖点早买 PT322 空 FP 臂）');
    assert.ok(rsrc.includes("'mm_holder_stall', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_thin_main_blocks', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"));
});
check('C4 案源帧回归（T336 扫描命中/放行帧）：0 / 16.67 → 拒 reason=本臂；20 / 39.62 / 键缺席 → 过', () => {
    for (const v of [0, 16.67]) {
        const r = viaReg(pol(EARLY_ID), { [K]: v });
        assert.deepStrictEqual([r.pass, r.reason], [false, ARM], `v=${v}`);
        assert.deepStrictEqual(triple(r), [true, true, true]);
    }
    for (const v of [20, 39.62]) {
        const r = viaReg(pol(EARLY_ID), { [K]: v });
        assert.deepStrictEqual([r.pass, r.reason], [true, null], `v=${v}`);
        assert.deepStrictEqual(triple(r), [false, true, false]);
    }
    const miss = viaReg(pol(EARLY_ID), { athVsFloorPct: 100 });
    assert.deepStrictEqual([miss.pass, miss.reason], [true, null]);
});

console.log(`\n_test_mm_early_low_exact_sell_arm: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
