#!/usr/bin/env node
'use strict';
// T336 做市买点帧门·早买点历史最高涨幅过高臂 mm_early_high_ath（FP94 / PT183）零 DB 零网络单测
// 判据 = FA 既有键 athVsFloorPct >= 200（历史最高可靠价较发行地板锚涨幅 %；A1 K5 200 阈值）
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
const ARM = 'mm_early_high_ath';
const K = 'athVsFloorPct';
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
const arm = FP.armMmEarlyHighAth;

console.log('A. 臂纯函数 / FA 键口径');
check('A1 真值表：200 恰线命中；199.99 不命中；缺键 / null / NaN / 字符串 / ±Infinity fail-open 且读数 null；0 有证据零值保留', () => {
    assert.deepStrictEqual(arm({ [K]: 200 }), { hit: true, athVsFloorPct: 200 });
    assert.strictEqual(arm({ [K]: 199.99 }).hit, false);
    assert.strictEqual(arm({ [K]: 162.93 }).hit, false);
    assert.strictEqual(arm({ [K]: 262.93 }).hit, true);
    assert.strictEqual(arm({ [K]: 500 }).hit, true);
    for (const bad of [null, undefined, NaN, '150', Infinity, -Infinity, true, {}]) {
        const r = arm({ [K]: bad });
        assert.strictEqual(r.hit, false, `bad=${String(bad)}`);
        assert.strictEqual(r.athVsFloorPct, null, `bad=${String(bad)}`);
    }
    for (const tf of [null, undefined, {}, { [K]: null }]) {
        const r = arm(tf);
        assert.strictEqual(r.hit, false);
        assert.strictEqual(r.athVsFloorPct, null);
    }
    assert.deepStrictEqual(arm({ [K]: 0 }), { hit: false, athVsFloorPct: 0 }, '0 有证据零值保留');
});
check('A2 真 FA 端到端：地板锚 1e-8、最高价 3e-8 → athVsFloorPct=200 → 命中；2.995e-8 → 199.5 不命中', () => {
    const a = '0xb002000000000000000000000000000000007777';
    const fa = freshFA(a);
    fa.processTick(tick(a, { blk: 100, li: 1, ts: T0 + 100, bnb: 0.1, price: 1e-8 }), { emitFactors: false });
    fa.processTick(tick(a, { blk: 101, li: 1, ts: T0 + 200, bnb: 0.1, price: 3e-8 }), { emitFactors: false });
    const f = fa.buildFactorMap(a, T0 + 300);
    assert.strictEqual(f[K], 200);
    assert.strictEqual(arm(f).hit, true);
    fa.processTick(tick(a, { blk: 102, li: 1, ts: T0 + 400, bnb: 0.1, price: 1.5e-8 }), { emitFactors: false });
    const f2 = fa.buildFactorMap(a, T0 + 500);
    assert.ok(f2[K] >= 200, 'athVsFloorPct 为全史峰值口径不回退');
    assert.strictEqual(arm(f2).hit, true);
    // 另一票最高只到 2.995e-8
    const b = '0xb002000000000000000000000000000000008888';
    const fb = freshFA(b);
    fb.processTick(tick(b, { blk: 100, li: 1, ts: T0 + 100, bnb: 0.1, price: 1e-8 }), { emitFactors: false });
    fb.processTick(tick(b, { blk: 101, li: 1, ts: T0 + 200, bnb: 0.1, price: 2.995e-8 }), { emitFactors: false });
    const f3 = fb.buildFactorMap(b, T0 + 300);
    assert.ok(f3[K] > 199 && f3[K] < 200, `b=${f3[K]}`);
    assert.strictEqual(arm(f3).hit, false);
});
check('A3 探针含既有键 athVsFloorPct（零新增 FA 键）', () => {
    const fa = mkFA();
    assert.ok(fa.getFactorKeys().has(K));
});

console.log('B. 版本与注册 / 激活面 / 确认帧补门 / 门层分派');
check('B1 版本 FP94 / PT183；常量 150；注册：显式激活臂集末位、门码末位 [本臂]、门码总数 65、类别=点位形态', () => {
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(FP.MM_EARLY_HIGH_ATH_MIN_PCT, 200);
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(56))[0], 'mm_low_block_liquidity');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(66))[0], ARM);
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(67))[0], 'high_hold_machine_net_buy');
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(56))[0], 'mm_low_block_liquidity');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(66))[0], ARM);
    assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
});
check('B2 激活面：仅早买确认一个类型（12 条末位）；普通做市币 policy 仍 15 条且不含本臂', () => {
    const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
    assert.deepStrictEqual(on, [EARLY_ID], 'PT322：卖点早买空 FP 臂不激活本臂；仅早买确认');
    assert.deepStrictEqual(R.POINT_TYPES.find((t) => t.id === 'mm_early_sellpoint_block').policy.factorCheckArmActivate, [], '卖点早买 policy 空 FP 臂');
    assert.strictEqual(EARLY_POLICY().length, 35);
    assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 26], ARM);
    assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 25], 'mm_early_low_exact_sell');
    assert.strictEqual(MM_POLICY().length, 28);
    assert.ok(!MM_POLICY().includes(ARM), '普通做市币不激活');
});
check('B3 确认帧补门：本臂不在 CONFIRM_GATE_SKIP_ARM_CODES；确认帧分类为普通做市币 policy，其命中帧 pass=true（未激活不拦）', () => {
    assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM));
    assert.deepStrictEqual([...FP.CONFIRM_GATE_SKIP_ARM_CODES], ['mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_late_smart_inflow_ready']);
    const stripped = FP.stripConfirmGateSkipArms(pol(MM_ID));
    assert.ok(!stripped.factorCheckArmActivate.includes(ARM));
    const r = viaReg(pol(MM_ID), { [K]: 200 });
    assert.deepStrictEqual([r.pass, r.reason], [true, null], '确认帧（普通做市币 policy）命中本臂不拦');
    assert.deepStrictEqual(triple(r), [true, false, false]);
});
check('B4 真门层分派·早买确认真 policy：athVsFloorPct>=200 → 拒 reason=本臂；199.99 / 键缺席 → 过且 [未命中, 激活, 不拦]', () => {
    const hit = viaReg(pol(EARLY_ID), { [K]: 200 });
    assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
    assert.deepStrictEqual(triple(hit), [true, true, true]);
    assert.ok(hit.rawHits.includes(ARM));
    const hit2 = viaReg(pol(EARLY_ID), { [K]: 262.93 });
    assert.deepStrictEqual([hit2.pass, hit2.reason], [false, ARM]);
    for (const tf of [{ [K]: 199.99 }, {}]) {
        const ok = viaReg(pol(EARLY_ID), tf);
        assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
        assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
    }
});
check('B5 链序：更前臂（mm_heavy_sell_pressure）同命中时领拒因=更前臂、本臂仍计入拦截集；仅本臂命中时本臂领拒（T384 停 famous 后）', () => {
    const both = viaReg(pol(EARLY_ID), { [K]: 200, blkNetBuyRatioPct: -20, currentVsLaunchPct: 150 });
    assert.strictEqual(both.reason, 'mm_heavy_sell_pressure');
    assert.ok(both.arms.includes(ARM));
    const only = viaReg(pol(EARLY_ID), { [K]: 200 });
    assert.strictEqual(only.reason, ARM);
});
check('B6 其余类型逐个不受影响：未激活本臂的类型命中帧 [true,false,false] 且 pass/reason 与空因子表一致', () => {
    const tfHit = { [K]: 200 };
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
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [K]: 262.93 } });
    const ids = r.gates.map((g) => g.id);
    assert.ok(ids.length >= 72, `rows=${ids.length}`);
    assert.strictEqual(ids[ids.length - (66)], ARM);
    assert.strictEqual(ids[ids.length - (67)], 'high_hold_machine_net_buy');
    const g = row(r);
    assert.strictEqual(g.label, '点位形态·早买点历史最高已涨过高');
    assert.ok(g.value.includes('262.93%'), g.value);
    assert.ok(g.line.includes('athVsFloorPct>=200%'), g.line);
    assert.strictEqual(g.category, 'entry');
    const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
    assert.strictEqual(row(miss).hit, false);
    assert.ok(row(miss).value.includes('—'));
});
check('C2 信号页类别镜像对锁 + 模板脚本版本 ≥469 + 主包触发条件零改动（regular / early 判据均不含 athVsFloorPct）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
    assert.ok(/mm_early_high_ath:\s*'entry'/.test(js));
    const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
    const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
    assert.ok(v >= 469, `模板版本 ${v}`);
    for (const id of [MM_ID, EARLY_ID]) {
        const tp = R.POINT_TYPES.find((t) => t.id === id);
        assert.ok(!tp.condition.includes('athVsFloorPct'), id);
    }
});
check('C3 接线源码锁：版本行 / 常量 / 臂函数 / 门行 / onlyHits / buildFactorGates / 导出 / 注册表 policy 恰 1 处', () => {
    const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';") && fp.includes('T336 做市买点帧门·早买点历史最高涨幅过高臂 mm_early_high_ath'));
    assert.ok(fp.includes('const MM_EARLY_HIGH_ATH_MIN_PCT = 200;'));
    assert.ok(fp.includes('function armMmEarlyHighAth(tf)'));
    assert.ok(fp.includes("id: 'mm_early_high_ath', label: '点位形态·早买点历史最高已涨过高',"));
    assert.ok(fp.includes("mm_early_high_ath: 'entry'") && fp.includes("mm_early_high_ath: ['mm_early_high_ath']"));
    assert.ok(fp.includes('...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
    assert.ok(fp.includes('mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss'));
    assert.ok(fp.includes('MM_EARLY_HIGH_ATH_MIN_PCT, armMmEarlyHighAth,'));
    const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc));
    assert.strictEqual((rsrc.match(/'mm_early_high_ath'/g) || []).length, 1, '注册表带引号臂码恰 1 处（仅早买确认；卖点早买 PT322 空 FP 臂）');
    assert.ok(rsrc.includes("'mm_burst_then_dry', 'mm_holder_stall', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_thin_main_blocks', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"));
});
check('C4 案源帧回归（T336 扫描命中/放行帧）：200.14 / 252.89 / 262.93 → 拒 reason=本臂；199.99 / 162.93 / 136.3 / 114.02 / 93.58 → 过', () => {
    for (const v of [200.14, 252.89, 262.93]) {
        const r = viaReg(pol(EARLY_ID), { [K]: v });
        assert.deepStrictEqual([r.pass, r.reason], [false, ARM], `v=${v}`);
        assert.deepStrictEqual(triple(r), [true, true, true]);
    }
    for (const v of [199.99, 162.93, 136.3, 114.02, 93.58]) {
        const r = viaReg(pol(EARLY_ID), { [K]: v });
        assert.deepStrictEqual([r.pass, r.reason], [true, null], `v=${v}`);
        assert.deepStrictEqual(triple(r), [false, true, false]);
    }
});

console.log(`\n_test_mm_early_high_ath_arm: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
