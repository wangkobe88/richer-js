#!/usr/bin/env node
/**
 * T295 开盘捆绑块占比过高→断头台臂单测（FP66 launch_bundle_dom；2026-12-02 用户看 dom>=30 的
 * steady 成交票信号页：「卧槽，这一个策略居然命中了这么多断头台的票」「所谓断头台就是快速瀑布砸盘」
 * →「形成一个新的因子门控吧，落到持续上涨臂」）——零 DB 零网络。
 *
 * 覆盖：
 *   A. 臂判据真值表：domPct 29.9/30/30.1/0；★不看 wave（与 launch_squad 的分野）；launchSquad 缺失 /
 *      domPct 非数字 / snapshot/buyDerived 缺失 fail-open；命中 domPct 透传
 *   B. 注册锁：ACTIVATION_ONLY_ARM_CODES / LAUNCH_BUNDLE_DOM_MIN_PCT
 *   C. 激活范围：仅 steady / 弱庄 激活（注册表全类型防线）；resolveGateActivation 映射 fp=skip；
 *      经真门层分派拒 reason=launch_bundle_dom；突变撤激活=放行；★wave<8 但 dom 高=本臂拦 launch_squad 不命中（互补）
 *   D. 版本 / 源码口径 / 门行文案对锁 / 信号页镜像
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

console.log('A. armLaunchBundleDom 判据真值表');
{
    const arm = FP.armLaunchBundleDom;
    const snap = (domPct, waveWallets) => ({ buyDerived: { launchSquad: { domPct, waveWallets } } });
    check('A1 domPct=30 恰线 → hit（>=30）', () => assert.strictEqual(arm(snap(30, 5)).hit, true));
    check('A2 domPct=30.1 → hit', () => assert.strictEqual(arm(snap(30.1, 5)).hit, true));
    check('A3 domPct=29.9 → 不拦', () => assert.strictEqual(arm(snap(29.9, 5)).hit, false));
    check('A4 domPct=0 → 不拦（有证据零值）', () => assert.strictEqual(arm(snap(0, 0)).hit, false));
    check('A5 ★不看 wave：domPct=40 但 wave=1 → hit（与 launch_squad 的分野）', () => assert.strictEqual(arm(snap(40, 1)).hit, true));
    check('A6 launchSquad 缺失 → fail-open 不拦', () => assert.deepStrictEqual(arm({ buyDerived: {} }), { hit: false, domPct: null }));
    check('A7 domPct 非数字 → fail-open 不拦', () => assert.deepStrictEqual(arm({ buyDerived: { launchSquad: { domPct: null } } }), { hit: false, domPct: null }));
    check('A8 snapshot / buyDerived 缺失 → fail-open', () => assert.strictEqual(arm(undefined).hit, false));
    check('A9 命中返回 domPct 透传', () => assert.deepStrictEqual(arm(snap(33.1, 11)), { hit: true, domPct: 33.1 }));
}

console.log('B. 注册锁');
{
    check('B1 ACTIVATION_ONLY_ARM_CODES 含 launch_bundle_dom', () => assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('launch_bundle_dom')));
    check('B2 LAUNCH_BUNDLE_DOM_MIN_PCT = 30', () => assert.strictEqual(FP.LAUNCH_BUNDLE_DOM_MIN_PCT, 30));
}

console.log('C. 激活范围 + 门行');
{
    // wave=1 <8：不命中 launch_squad（常规臂），只测本臂显式激活行为——避免常规臂链干扰
    const base = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { launchSquad: { domPct: 33.1, waveWallets: 1 } }, cheatDerived: {} });
    const r1 = FP.evaluateFactorPreBuy(base(), {});
    const s1 = r1.gates.find((g) => g.id === 'launch_bundle_dom');
    check('C1 无 allow：命中照算展示（hit 真）但恒不激活不拦、pass=true、组织性类',
        () => assert.deepStrictEqual([r1.pass, s1.hit, s1.activated, s1.blocked, s1.category, s1.label],
            [true, true, false, false, 'organized', '组织性·开盘捆绑块占比过高（断头台前兆）']));
    const r2 = FP.evaluateFactorPreBuy(base(), { armClass: 'cheat' });
    const s2 = r2.gates.find((g) => g.id === 'launch_bundle_dom');
    check('C2 armClass=cheat：不激活', () => assert.deepStrictEqual([r2.pass, s2.activated, s2.blocked], [true, false, false]));
    const r3 = FP.evaluateFactorPreBuy(base(), { armAllow: ['launch_bundle_dom'] });
    const s3 = r3.gates.find((g) => g.id === 'launch_bundle_dom');
    check('C3 ★★allow 激活：拒 launch_bundle_dom、门行三元组全真',
        () => assert.deepStrictEqual([r3.pass, r3.reason, r3.arms, s3.hit, s3.activated, s3.blocked],
            [false, 'launch_bundle_dom', ['launch_bundle_dom'], true, true, true]));
    const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
    const pts = R.POINT_TYPES;
    check('C4 ★用户裁定防线：launch_bundle_dom 仅 steady / 弱庄 / 聪明钱持续上涨（T305 起 steady 子集类型）激活，其它类型零命中',
        () => {
            for (const pt of pts) {
                if (!pt || !pt.policy) continue;
                const act = pt.policy.factorCheckArmActivate || [];
                if (pt.id === 'smart_money_trend_climb' || pt.id === 'steady_trend_climb' || pt.id === 'suspected_weak_zhuang') assert.ok(act.includes('launch_bundle_dom'), `${pt.id} 必须激活`);
                else assert.ok(!act.includes('launch_bundle_dom'), `类型 ${pt.id} 激活了 launch_bundle_dom`);
            }
        });
    const steady = pts.find((t) => t.id === 'steady_trend_climb').policy;
    const weak = pts.find((t) => t.id === 'suspected_weak_zhuang').policy;
    check('C5 弱庄 policy = 持续上涨去掉仅持续上涨激活的臂（PT149 起 steady_low_density 只在持续上涨）', () => assert.deepStrictEqual(weak, { ...steady, factorCheckArmActivate: steady.factorCheckArmActivate.filter((c) => c !== 'market_newborn_hot') }, '弱庄 = 持续上涨去掉「仅持续上涨激活」的臂（PT149 起 steady_low_density 只在持续上涨）'));
    const act = GL.resolveGateActivation(steady);
    check('C6 policy 映射：steady → fp=skip 且 fpActiveArms 含 launch_bundle_dom',
        () => { assert.strictEqual(act.fp, 'skip'); assert.ok(act.fpActiveArms.includes('launch_bundle_dom')); });
    check('C7 门行展示值：dom 百分比', () => assert.deepStrictEqual([s3.value, s3.category, s3.id], ['捆绑块占开盘买入33.1%', 'organized', 'launch_bundle_dom']));
    const viaReg = (policy) => {
        const a = GL.resolveGateActivation(policy);
        const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
        if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
        return FP.evaluateFactorPreBuy(base(), o);
    };
    const rs = viaReg(steady); const rw = viaReg(weak);
    check('C8 ★注册表真 policy 经真门层分派：steady 拒 / 弱庄拒 reason=launch_bundle_dom',
        () => assert.deepStrictEqual([rs.reason, rw.reason], ['launch_bundle_dom', 'launch_bundle_dom']));
    const noAct = { ...steady, factorCheckArmActivate: steady.factorCheckArmActivate.filter((c) => c !== 'launch_bundle_dom') };
    check('C9 突变：steady 清单撤掉本臂 → 同一帧放行（拦截完全来自注册表激活）',
        () => assert.strictEqual(viaReg(noAct).pass, true));
    const baseLowWave = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { launchSquad: { domPct: 40, waveWallets: 1 } }, cheatDerived: {} });
    const r10 = FP.evaluateFactorPreBuy(baseLowWave(), { armAllow: ['launch_bundle_dom'] });
    check('C10 ★wave<8 但 dom=40：老门 launch_squad 已删（无门行）；本臂命中拦',
        () => assert.deepStrictEqual([r10.reason, r10.gates.some((g) => g.id === 'launch_squad'), r10.gates.find((g) => g.id === 'launch_bundle_dom').hit],
            ['launch_bundle_dom', false, true]));
}

console.log('D. 版本 / 源码口径 / 镜像');
{
    const src = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    check('D1 FP 版本（T304 起钉 FP67；本臂落地时 FP66）', () => assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176'));
    check('D2 源码口径：臂函数 + 接线 + 注册', () => {
        assert.ok(src.includes('const LAUNCH_BUNDLE_DOM_MIN_PCT = 30;'));
        assert.ok(src.includes('function armLaunchBundleDom(snapshot)'));
        assert.ok(src.includes('...dustPaddedCrowdCode, ...launchBundleDomCode, ...devUnwoundCode, ...mmHeavySellPressureCode, ...mmNotoriousHolderCode, ...mmGiantBuyBlockCode, ...mmDoubleGiantBlockCode, ...mmBigBuyerDumpingCode, ...priorBuyersGoneCode, ...mmPurePairShareCode, ...mmFastBlockPullCode, ...mmPulseLegCode, ...mmBurstThenDryCode, ...mmHolderStallCode, ...highHoldPeakDryCode, ...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
        assert.ok(src.includes('dustPaddedCrowd, launchBundleDom, devUnwound') && src.includes('mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,') && src.includes('mmLateWeakReboundPit,'));
        assert.ok(src.includes("launch_bundle_dom: ['launch_bundle_dom']"));
        assert.ok(src.includes("launch_bundle_dom: 'organized'"));
    });
    const srcRouter = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    check('D3 注册表版本（T305 起钉 PT138〔T304 PT137〕；本臂落地时 PT116）+ 臂码各恰出现 2 次（steady + 弱庄）',
        () => {
            assert.strictEqual(require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js')).POINT_TYPE_VERSION, 'PT323');
            assert.strictEqual((srcRouter.match(/'launch_bundle_dom'/g) || []).length, 2);
        });
    const srcWeb = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
    check('D4 信号页镜像：launch_bundle_dom → organized', () => assert.ok(/launch_bundle_dom:\s*'organized'/.test(srcWeb)));
    const line = FP.evaluateFactorPreBuy({ ticks: [{ dt: 400 }], wallets: [{}], buyDerived: { launchSquad: { domPct: 33.1, waveWallets: 11 } }, cheatDerived: {} }, {}).gates.find((g) => g.id === 'launch_bundle_dom').line;
    check('D5 门行文案对锁：判据线含 >=30', () => assert.ok(line.includes(`>=${FP.LAUNCH_BUNDLE_DOM_MIN_PCT}%`)));
}

console.log(`\n开盘捆绑块占比过高→断头台臂单测：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
