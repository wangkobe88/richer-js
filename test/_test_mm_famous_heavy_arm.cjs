#!/usr/bin/env node
'use strict';
// T335 做市买点帧门·famous 买前参与过重臂 mm_famous_heavy（FP92 / PT181；T381 FP115 / PT225 阈值 10→12）零 DB 零网络单测
// 判据 = FA 既有键 famousBuySharePct >= 12（famous 名单钱包全史累计买入额 ÷ 全史总买入额 ×100；流量口径、不随卖出回退；T381 前 10）
// T381 案源 豹发 0xf8a022f54cae1ec1a64d2e79307501c2b2b87777（t380-w0）：三帧 famousBuySharePct 15.29/12.5/11.83 → 12 线下第 3 帧放行
// 激活面 = market_maker_regular_pit 与 mm_early_confirm 两个 policy（各末位）；确认帧补门跳过（CONFIRM_GATE_SKIP_ARM_CODES）
// 案源 赵财神 0x7e35ba9088398bfd4373af23133d1d68216e7777（w48-2，market_maker_regular_pit）：
//   fire 帧 famousBuySharePct=15.39（famous 买入 4 笔 1.2029 B）、bundle2WalletBnbSharePct=64.06（线 60）→ 21 秒做市币止损 −51.56%。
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
const ARM = 'mm_famous_heavy';
const K = 'famousBuySharePct';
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
    fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme', launchPriceBnb: 5e-9 });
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
const arm = FP.armMmFamousHeavy;

console.log('A. 臂纯函数 / FA 键口径');
check('A1 真值表：12 恰线命中；11.99 不命中；旧线 10 不命中（已放宽）；案源 15.29/12.5/15.39 命中、豹发第 3 帧 11.83 不命中；缺键 / null / NaN / 字符串 / ±Infinity fail-open 且读数 null；0 有证据零值保留', () => {
    assert.deepStrictEqual(arm({ [K]: 12 }), { hit: true, sharePct: 12 });
    assert.strictEqual(arm({ [K]: 11.99 }).hit, false);
    assert.strictEqual(arm({ [K]: 11.83 }).hit, false, 'T381 豹发第 3 帧放行');
    assert.strictEqual(arm({ [K]: 10 }).hit, false, 'T381 前旧线 10 不再命中');
    assert.strictEqual(arm({ [K]: 12.5 }).hit, true, 'T381 豹发第 2 帧仍拦');
    assert.strictEqual(arm({ [K]: 15.29 }).hit, true, 'T381 豹发第 1 帧仍拦');
    assert.strictEqual(arm({ [K]: 15.39 }).hit, true);
    assert.strictEqual(arm({ [K]: 100 }).hit, true);
    for (const bad of [null, undefined, NaN, '10', Infinity, -Infinity, true, {}]) {
        const r = arm({ [K]: bad });
        assert.strictEqual(r.hit, false, `bad=${String(bad)}`);
        assert.strictEqual(r.sharePct, null, `bad=${String(bad)}`);
    }
    for (const tf of [null, undefined, {}, { [K]: null }]) {
        const r = arm(tf);
        assert.strictEqual(r.hit, false);
        assert.strictEqual(r.sharePct, null);
    }
    assert.deepStrictEqual(arm({ [K]: 0 }), { hit: false, sharePct: 0 }, '0 有证据零值保留');
});
check('A2 真 FA 端到端：famous 名单钱包买 0.9 / 非 famous 买 0.1 → famousBuySharePct=90 命中；名单未加载 → 0 不命中', () => {
    FA.setFamousCopyWalletsForTest(new Set([W(9001)]));
    try {
        const a = '0xb001000000000000000000000000000000007777';
        const fa = freshFA(a);
        fa.processTick(tick(a, { blk: 100, li: 1, ts: T0 + 100, bnb: 0.1, w: W(1) }), { emitFactors: false });
        fa.processTick(tick(a, { blk: 100, li: 2, ts: T0 + 200, bnb: 0.9, w: W(9001) }), { emitFactors: false });
        const f = fa.buildFactorMap(a, T0 + 300);
        assert.strictEqual(f[K], 90);
        assert.strictEqual(arm(f).hit, true);
        FA.setFamousCopyWalletsForTest(new Set());
        const f0 = fa.buildFactorMap(a, T0 + 300);
        assert.strictEqual(f0[K], 0, '名单空 → 0（有证据零值）');
        assert.strictEqual(arm(f0).hit, false);
    } finally {
        FA.setFamousCopyWalletsForTest(null);
    }
});
check('A3 探针含既有键 famousBuySharePct（零新增 FA 键）', () => {
    const fa = mkFA();
    assert.ok(fa.getFactorKeys().has(K));
});

console.log('B. 版本与注册 / 激活面 / 确认帧补门 / 门层分派');
check('B1 版本 FP114 / PT224；常量 10；注册：显式激活臂集末位、门码末位 [本臂]、门码总数 74、类别=参与结构', () => {
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(FP.MM_FAMOUS_HEAVY_MIN_BUY_SHARE_PCT, 12);
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(63))[0], ARM);
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(51))[0], 'mm_low_block_liquidity');
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 88);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(63))[0], ARM);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(51))[0], 'mm_low_block_liquidity');
    assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
});
check('B2 ★T384 停用：全注册表无任何类型激活本臂（代码留档休眠）；普通做市币 17 条 / 早买确认 12 条均不含本臂', () => {
    const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
    assert.deepStrictEqual(on, [], 'T384 停用 famous 臂后无激活方');
    assert.strictEqual(MM_POLICY().length, 26);
    assert.ok(!MM_POLICY().includes(ARM));
    assert.strictEqual(EARLY_POLICY().length, 31);
    assert.ok(!EARLY_POLICY().includes(ARM));
    assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 22], 'mm_early_high_ath');
    assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 21], 'mm_early_low_exact_sell');
});
check('B3 确认帧补门跳过集合仍留档案：本臂在 CONFIRM_GATE_SKIP_ARM_CODES；strip 后普通/早买 policy 长度不变（本臂已休眠不在清单）', () => {
    assert.deepStrictEqual([...FP.CONFIRM_GATE_SKIP_ARM_CODES], ['mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', ARM, 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_late_smart_inflow_ready']);
    for (const [id, wantLen] of [[MM_ID, 14], [EARLY_ID, 27]]) {
        const p = pol(id);
        const stripped = FP.stripConfirmGateSkipArms(p);
        assert.strictEqual(stripped.factorCheckArmActivate.length, wantLen, `${id} stripped`);
        assert.ok(!stripped.factorCheckArmActivate.includes(ARM), `${id} stripped 不含本臂`);
        assert.ok(!p.factorCheckArmActivate.includes(ARM), `${id} 原 policy 也不含本臂（T384 已停用）`);
        const r = viaReg(stripped, { [K]: 15.39 });
        assert.deepStrictEqual([r.pass, r.reason], [true, null], `${id} stripped 放行命中帧`);
        assert.deepStrictEqual(triple(r), [true, false, false], `${id} stripped 门行`);
    }
});
check('B4 ★T384 后普通做市币真 policy：famousBuySharePct>=12 命中只展示不拦（pass/arms 不变，门行 hit·未激活·不拦）', () => {
    for (const tf of [{ [K]: 12 }, { [K]: 15.39 }, { [K]: 11.99 }, {}]) {
        const r = viaReg(pol(MM_ID), tf);
        assert.deepStrictEqual([r.pass, r.reason, r.arms], [true, null, []], JSON.stringify(tf));
        assert.deepStrictEqual(triple(r), [tf[K] >= 12, false, false], JSON.stringify(tf));
    }
});
check('B5 ★T384 后早买确认真 policy：famousBuySharePct>=12 命中只展示不拦', () => {
    for (const tf of [{ [K]: 12 }, { [K]: 11.99 }, {}]) {
        const r = viaReg(pol(EARLY_ID), tf);
        assert.deepStrictEqual([r.pass, r.reason, r.arms], [true, null, []], JSON.stringify(tf));
        assert.deepStrictEqual(triple(r), [tf[K] >= 12, false, false], JSON.stringify(tf));
    }
});
check('B6 链序（合成激活 policy 夹具，臂代码留档行为不变）：更前臂同命中时领拒因=更前臂、本臂仍计入拦截集；仅本臂命中时本臂领拒', () => {
    const synth = { factorCheckArms: 'skip', factorCheckArmActivate: ['mm_first_block_pump_fade', ARM], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };
    const both = viaReg(synth, { [K]: 15.39, firstBlockRiseFromLaunchPct: 60, firstBlockBuyAmountSharePct: 30 });
    assert.strictEqual(both.reason, 'mm_first_block_pump_fade');
    assert.ok(both.arms.includes(ARM));
    const only = viaReg(synth, { [K]: 15.39, firstBlockRiseFromLaunchPct: 10, firstBlockBuyAmountSharePct: 10 });
    assert.strictEqual(only.reason, ARM);
});
check('B7 其余类型逐个不受影响：未激活本臂的类型命中帧 [true,false,false] 且 pass/reason 与空因子表一致', () => {
    const tfHit = { [K]: 15.39 };
    for (const t of R.POINT_TYPES) {
        if (!t.policy) continue;
        const act = t.policy.factorCheckArmActivate || [];
        if (act.includes(ARM)) continue;
        // 只对 policy 语义可跑的类型比较（normal/全臂链类型 cleanSnapshot 可能命中其它臂——比较两表结论是否相同）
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
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [K]: 15.39 } });
    const ids = r.gates.map((g) => g.id);
    assert.ok(ids.length >= 71, `rows=${ids.length}`);
    assert.strictEqual(ids[ids.length - (62)], 'high_hold_machine_net_buy');
    assert.strictEqual(ids[ids.length - (61)], 'mm_early_high_ath');
    assert.strictEqual(ids[ids.length - (63)], ARM);
    assert.strictEqual(ids[ids.length - (64)], 'mm_first_block_pump_fade');
    const g = row(r);
    assert.strictEqual(g.label, '参与结构·famous买前参与过重');
    assert.ok(g.value.includes('15.39%'), g.value);
    assert.ok(g.line.includes('famousBuySharePct>=12%'), g.line);
    assert.strictEqual(g.category, 'participation');
    const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
    assert.strictEqual(row(miss).hit, false);
    assert.ok(row(miss).value.includes('—'));
});
check('C2 信号页类别镜像对锁 + 模板脚本版本 ≥467 + 主包触发条件零改动（regular / early 判据均不含 famousBuySharePct）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
    assert.ok(/mm_famous_heavy:\s*'participation'/.test(js));
    const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
    const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
    assert.ok(v >= 467, `模板版本 ${v}`);
    for (const id of [MM_ID, EARLY_ID]) {
        const tp = R.POINT_TYPES.find((t) => t.id === id);
        assert.ok(!tp.condition.includes('famousBuySharePct'), id);
    }
});
check('C3 接线源码锁：版本行 / 常量 / 臂函数 / 门行 / onlyHits / buildFactorGates / 导出 / 注册表两处 policy / 确认帧 skip', () => {
    const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';") && fp.includes('T335 做市买点帧门·famous 买前参与过重臂 mm_famous_heavy'));
    assert.ok(fp.includes('const MM_FAMOUS_HEAVY_MIN_BUY_SHARE_PCT = 12;'));
    assert.ok(fp.includes('function armMmFamousHeavy(tf)'));
    assert.ok(fp.includes("id: 'mm_famous_heavy', label: '参与结构·famous买前参与过重',"));
    assert.ok(fp.includes("mm_famous_heavy: 'participation'") && fp.includes("mm_famous_heavy: ['mm_famous_heavy']"));
    assert.ok(fp.includes('...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
    assert.ok(fp.includes('mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, holderTrendLoss'));
    assert.ok(fp.includes('MM_FAMOUS_HEAVY_MIN_BUY_SHARE_PCT, armMmFamousHeavy,'));
    assert.ok(fp.includes("const CONFIRM_GATE_SKIP_ARM_CODES = new Set(['mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_late_smart_inflow_ready']);"));
    const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc) && /PT181=2026-12-16 T335/.test(rsrc));
    assert.strictEqual((rsrc.match(/'mm_famous_heavy'/g) || []).length, 0, 'T384 停用：注册表带引号臂码 0 处（全类型激活清单已删）');
    assert.ok(rsrc.includes("factorCheckArmActivate: ['mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low'],"), '后段做市激活清单不含本臂');
    assert.ok(rsrc.includes("'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'],"));
    assert.ok(rsrc.includes("'mm_burst_then_dry', 'mm_holder_stall', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_thin_main_blocks', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"));
});
check('C4 案源帧回归（赵财神 w48-2 fire 帧）：真实 policy 下 T384 停用后 15.39 只展示不拦；合成激活夹具仍能复现本臂领拒', () => {
    const r = viaReg(pol(MM_ID), { [K]: 15.39, famousLifetimeBuyN: 4, famousLifetimeBuyBnb: 1.2028647880761605, famousHoldSharePct: 18.04 });
    assert.deepStrictEqual([r.pass, r.reason], [true, null]);
    assert.deepStrictEqual(triple(r), [true, false, false]);
    const ok = viaReg(pol(MM_ID), { [K]: 7.99, famousLifetimeBuyN: 2, famousLifetimeBuyBnb: 0.4 });
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null]);
    const synth = { factorCheckArms: 'skip', factorCheckArmActivate: [ARM], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };
    const s = viaReg(synth, { [K]: 15.39 });
    assert.deepStrictEqual([s.pass, s.reason], [false, ARM]);
    assert.deepStrictEqual(triple(s), [true, true, true]);
});

console.log(`\n_test_mm_famous_heavy_arm: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
