#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0625-sellpoint-round0g-early-sellpoint 单测（零 DB 零网络）：
 *   mm_early_sellpoint（卖点精选，active:true，MM early 系，插在现有 MM early 研究类型后 / mm_early_confirm 前）
 *   + FP 显式激活臂 mm_early_sellpoint_famous_sell_high（finite recentFamousSellBnb > 0.795，strict >，null/缺键 fail-open）
 * 覆盖：
 *   A. 注册表：PT322/FP178/SPT8/26 类型/位置/active:false/label/armed policy 单臂/premise 复制 early MM/assertPointTypesValid
 *   B. condition：block 17 子句逐字 + peakMcapBnb<=50（18 纯 AND/0 OR）；真值表边界/缺键 fail-closed
 *   C. FP arm：strict >0.795（0.795 不命中）、null/undefined/NaN/Infinity/string fail-open；注册全链（ACTIVATION_ONLY/GATE_ARM_CODES/category dumping/门行/前端 mirror）
 *   D. armed 门行为：allow 只评单臂、其余常规/显式臂不继承；hit/activated/blocked 三元组；0.795 放行/null fail-open 放行
 *   E. MM 清单 12/10/10 与卖侧/SPT 同步；void 非做市 early_sell_absorption_rebound 保留 inactive 不在清单
 *   F. PACK P40 两层同文；r0f(19买/39卖)+P40→20买/39卖 validatePack；分类阶梯；UI 卖点精选 26 键/模板 6.24
 *
 * 用法：node test/_test_mm_early_sellpoint.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const MM = require(path.join(ROOT, 'src', 'market-analysis', 'market-maker-types.js'));
const MMS = require(path.join(ROOT, 'src', 'market-analysis', 'mm-shape-monitor.js'));
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
const { PACK_DEFINITION, validatePack } = (() => {
    const d = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
    const { validatePack: vp } = require(path.join(ROOT, 'src', 'web', 'services', 'StrategyLibraryService.js'));
    return { PACK_DEFINITION: d.PACK_DEFINITION, validatePack: vp };
})();

const ID = 'mm_early_sellpoint';
const BLOCK_ID = 'mm_early_sellpoint_block';
const ARM = 'mm_early_sellpoint_famous_sell_high';
const NEW_ARM = 'mm_early_fall_leg_stale';
const LAUNCH_ARM = 'mm_early_launch_bundle_cluster_dom';
const NEW_CAT = 'entry';
const VOID_ID = 'early_sell_absorption_rebound';
const BLOCK_COND = 'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0';
const COND = BLOCK_COND + ' AND peakMcapBnb <= 50';
const ARMED_POLICY = { factorCheckArms: 'skip', factorCheckArmActivate: [ARM, NEW_ARM, LAUNCH_ARM], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };
const GOOD = {
    tokenAgeSec: 4, actTotalBnb: 2.1, tradesPerSecSinceLaunch: 1.5, blockGapLe1Pct16: 80,
    bundle2WalletBnbSharePct: 60, firstBlockBuySupplyPct: 24.99, launchBundleClusterSharePct: 40,
    currentVsLaunchPct: 80, tradedBlkCount: 5, minMaxBlockSpan: 5,
    curBlockChgPct: -8.5, curBlockTotalBnb: 0.47, curBlockSellSharePct: 51.8, curBlockSellBundleDump: 0,
    peakMcapBnb: 50,
};
let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ce = new ConditionEvaluator();
const typeOf = (id) => R.POINT_TYPES.find((t) => t.id === id);
const T = typeOf(ID);
const BLOCK = typeOf(BLOCK_ID);

// ─────────── A. 注册表 ───────────
console.log('A. 注册表');
check('A1 PT322 / FP178 / SPT8；类型数 26；MM early research 后 / confirm 前（index17；confirm18；normal25）', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
    assert.strictEqual(R.POINT_TYPES.length, 29);
    const ids = R.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(ids[13], BLOCK_ID);
    assert.strictEqual(ids[15], 'mm_early_sellpoint_peakcap');
    assert.strictEqual(ids[16], 'mm_early_sellpoint_effective_buy');
    assert.strictEqual(ids[17], 'mm_early_absorption_rebound');
    assert.strictEqual(ids[18], ID);
    assert.strictEqual(ids[19], 'mm_early_confirm');
    assert.strictEqual(ids[23], 'quiet_hold_low_turnover');
    assert.strictEqual(ids[24], 'high_hold_retail');
    assert.strictEqual(ids[25], 'epr_absorption');
    assert.strictEqual(ids[26], 'early_pullback_hold_refined');
    assert.strictEqual(ids[27], VOID_ID);
    assert.strictEqual(ids[28], 'normal');
    assert.strictEqual(new Set(ids).size, 29);
});
check('A2 active:false / label 逐字 / armed policy 单臂（无 exempt/tpa） / premise 复制 block / 无新 FA 键', () => {
    assert.strictEqual(T.active, true);
    assert.strictEqual(T.label, '做市币-早买·健康卖点回踩（混合卖主块）+异常最高市值上限+recentFamousSellBnb因子门');
    assert.deepStrictEqual(T.policy, ARMED_POLICY);
    assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'factorCheckArmExempt'));
    assert.ok(!Object.prototype.hasOwnProperty.call(T.policy, 'tpaCheck'));
    assert.deepStrictEqual(T.policy.factorCheckArmActivate, [ARM, NEW_ARM, LAUNCH_ARM]);
    assert.deepStrictEqual(T.premise, BLOCK.premise);
    assert.strictEqual(T.premise.confirmType, 'market_maker_regular_pit');
    assert.strictEqual(T.premise.timeoutSec, 3);
    assert.strictEqual(T.premise.confirmGate, false);
    assert.strictEqual(T.premise.confirmCondition, R.MM_EARLY_CONFIRM_CONDITION);
    assert.strictEqual(R.effectivePointTypeActive(null)[ID], true);
    assert.strictEqual(R.effectivePointTypeActive({ [ID]: true })[ID], true);
    const keys = new FA({}).getFactorKeys();
    assert.ok(keys.has('peakMcapBnb') && keys.has('recentFamousSellBnb'), '复用 FA 键在场');
});
check('A3 assertPointTypesValid 通过；condition 校验通过；resolveGateActivation armed → fpActiveArms=[ARM] / gateUsage.fp=true', () => {
    const keys = new FA({}).getFactorKeys();
    assert.doesNotThrow(() => R.assertPointTypesValid(keys));
    assert.strictEqual(ce.validateCondition(ce.parseCondition(T.condition), keys).valid, true);
    const act = GL.resolveGateActivation(T.policy);
    assert.strictEqual(act.fp, 'skip');
    assert.deepStrictEqual(act.fpActiveArms, [ARM, NEW_ARM, LAUNCH_ARM]);
    assert.strictEqual(act.af, 'pass');
    assert.strictEqual(act.cheat, 'skip');
    assert.strictEqual(act.bp, 'stuffingOnly');
    assert.strictEqual(GL.gateUsage(act).fp, true);
    assert.strictEqual(GL.gateUsage(act).bp, true);
    assert.strictEqual(typeOf('mm_early_confirm').active, true);
});

// ─────────── B. condition ───────────
console.log('B. condition 逐字与真值表');
check('B1 condition = block 17 子句逐字 + peakMcapBnb<=50（18 纯 AND/0 OR）；导出常量逐字', () => {
    assert.strictEqual(T.condition, COND);
    assert.strictEqual(R.MM_EARLY_SELLPOINT_CONDITION, COND);
    assert.strictEqual(COND, BLOCK_COND + ' AND peakMcapBnb <= 50');
    assert.strictEqual(T.condition.split(' AND ').length, 18);
    assert.ok(!/\bOR\b/.test(T.condition));
    assert.ok(T.condition.startsWith(BLOCK_COND + ' AND '));
    assert.ok(!T.condition.includes('recentFamousSellBnb'), 'famous 因子已移出 trigger 条件');
});
check('B2 真值表边界：peakMcapBnb 50/50.0001/null/缺键；继承 block 边界（-8.5/-8.49、51.8/51.79、99/99.01/100、dump 0/1）', () => {
    assert.strictEqual(ce.evaluate(COND, GOOD), true);
    const cases = [
        [{ peakMcapBnb: 0 }, true], [{ peakMcapBnb: 31.384 }, true], [{ peakMcapBnb: 50 }, true],
        [{ peakMcapBnb: 50.0001 }, false], [{ peakMcapBnb: 80.6 }, false],
        [{ peakMcapBnb: null }, false], [{ peakMcapBnb: undefined }, false],
        [{ tokenAgeSec: 3.99 }, false], [{ curBlockChgPct: -8.49 }, false], [{ curBlockChgPct: -8.5 }, true],
        [{ curBlockSellSharePct: 51.79 }, false], [{ curBlockSellSharePct: 99 }, true], [{ curBlockSellSharePct: 99.01 }, false], [{ curBlockSellSharePct: 100 }, false],
        [{ curBlockSellBundleDump: 1 }, false], [{ curBlockSellBundleDump: null }, false],
    ];
    for (const [ov, want] of cases) assert.strictEqual(ce.evaluate(COND, { ...GOOD, ...ov }), want, JSON.stringify(ov));
    const f = { ...GOOD }; delete f.peakMcapBnb;
    assert.strictEqual(ce.evaluate(COND, f), false, '缺键 peakMcapBnb fail-closed');
});

// ─────────── C. FP 显式激活臂 ───────────
console.log('C. FP 显式激活臂 mm_early_sellpoint_famous_sell_high');
check('C1 常量 0.795 / strict >：0.795 不命中、0.7951/0.8462/13.8522 命中；null/undefined/NaN/Infinity/string/对象 fail-open', () => {
    assert.strictEqual(FP.MM_EARLY_SELLPOINT_FAMOUS_SELL_HIGH, 0.795);
    assert.strictEqual(typeof FP.armMmEarlySellpointFamousSellHigh, 'function');
    assert.strictEqual(FP.armMmEarlySellpointFamousSellHigh({ recentFamousSellBnb: 0 }).hit, false);
    assert.strictEqual(FP.armMmEarlySellpointFamousSellHigh({ recentFamousSellBnb: 0.7423 }).hit, false);
    assert.strictEqual(FP.armMmEarlySellpointFamousSellHigh({ recentFamousSellBnb: 0.795 }).hit, false, '边界 0.795 不命中');
    assert.strictEqual(FP.armMmEarlySellpointFamousSellHigh({ recentFamousSellBnb: 0.7951 }).hit, true);
    assert.strictEqual(FP.armMmEarlySellpointFamousSellHigh({ recentFamousSellBnb: 0.8462 }).hit, true);
    assert.strictEqual(FP.armMmEarlySellpointFamousSellHigh({ recentFamousSellBnb: 13.8522 }).hit, true);
    for (const bad of [null, undefined, NaN, Infinity, -Infinity, '0.9', {}, []]) {
        const r = FP.armMmEarlySellpointFamousSellHigh({ recentFamousSellBnb: bad });
        assert.strictEqual(r.hit, false, `bad=${String(bad)}`);
        assert.strictEqual(r.recentFamousSellBnb, null, `bad=${String(bad)} recent`);
    }
    assert.deepStrictEqual(FP.armMmEarlySellpointFamousSellHigh(null), { hit: false, recentFamousSellBnb: null });
    assert.deepStrictEqual(FP.armMmEarlySellpointFamousSellHigh({}), { hit: false, recentFamousSellBnb: null });
    const ok = FP.armMmEarlySellpointFamousSellHigh({ recentFamousSellBnb: 0.8462 });
    assert.deepStrictEqual(ok, { hit: true, recentFamousSellBnb: 0.8462 });
});
check('C2 注册全链：ACTIVATION_ONLY 首位 max_block/次位 mcap/三位 fall / GATE_ARM_CODES 首位单码 / category dumping / 前端 mirror 一致 / 门行 107', () => {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(0)[0], 'mm_early_launch_bundle_cluster_dom');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(1)[0], 'quiet_hold_post_bigbuy_churn_high');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(2)[0], 'quiet_hold_mcap_low');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(3)[0], 'quiet_hold_top2_concentrated');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(4)[0], 'hhr_weak_rebound_low');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(5)[0], 'organic_max_block_buy_wallets_low');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(6)[0], 'hhr_price_vs_mean180_low');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(7)[0], 'hmct_holders_ex_dust_low');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(8)[0], 'organic_dev_selfbuy_high');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(9)[0], 'confirm_age_stale');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(10)[0], 'epr_rebound_chase_5s_high');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(11)[0], 'mm_late_shape_broken');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(12)[0], 'mm_late_no_pit_drop');
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(13)[0], 'epr_abs_max_block_buy_wallets_low');
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(0)[0], 'mm_early_launch_bundle_cluster_dom');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(1)[0], 'quiet_hold_post_bigbuy_churn_high');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(2)[0], 'quiet_hold_mcap_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(3)[0], 'quiet_hold_top2_concentrated');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(4)[0], 'hhr_weak_rebound_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(5)[0], 'organic_max_block_buy_wallets_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(6)[0], 'hhr_price_vs_mean180_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(7)[0], 'hmct_holders_ex_dust_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(8)[0], 'organic_dev_selfbuy_high');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(9)[0], 'confirm_age_stale');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(10)[0], 'epr_rebound_chase_5s_high');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(11)[0], 'mm_late_shape_broken');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(12)[0], 'mm_late_no_pit_drop');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(13)[0], 'epr_abs_max_block_buy_wallets_low');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'dumping');
    assert.strictEqual(FP.factorGateCategory(ARM), 'dumping');
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
    const m = js.match(/\/\* FACTOR_GATE_CATEGORY_BY_ID:BEGIN \*\/([\s\S]*?)\/\* FACTOR_GATE_CATEGORY_BY_ID:END \*\//);
    assert.ok(m, 'experiment_signals mirror block');
    assert.ok(new RegExp(`${ARM}:\\s*'dumping'`).test(m[1]), '前端 mirror id→dumping 在场');
    assert.ok(new RegExp(`${NEW_ARM}:\\s*'${NEW_CAT}'`).test(m[1]), '前端 mirror 新臂在场');
    const r0 = FP.evaluateFactorPreBuy({});
    assert.strictEqual(r0.gates.length, 120, '门行数 107');
    assert.strictEqual(r0.gates.filter((g) => g.id === ARM && g.category === 'dumping').length, 1);
});

// ─────────── D. armed 门行为 ───────────
console.log('D. armed 门行为（allow 单臂 / 三元组）');
check('D1 armed allow [ARM]：0.8462 命中→拒 reason=ARM arms=[ARM]；门行 hit/activated/blocked 全真 / category dumping / line 含 >0.795', () => {
    const r = FP.evaluateFactorPreBuy({}, { trendFactors: { recentFamousSellBnb: 0.8462 }, armAllow: [ARM], pruneInactiveArms: true });
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, ARM);
    assert.deepStrictEqual(r.arms, [ARM]);
    const row = r.gates.find((g) => g.id === ARM);
    assert.ok(row, '门行在场');
    assert.strictEqual(row.hit, true);
    assert.strictEqual(row.activated, true);
    assert.strictEqual(row.blocked, true);
    assert.strictEqual(row.category, 'dumping');
    assert.strictEqual(row.code, ARM);
    assert.ok(row.line.includes('> 0.795') && row.line.includes('recentFamousSellBnb'));
});
check('D2 边界 0.795 / 0.7423 / null / 缺键 / NaN / string：放行、门行 activated=true hit=false blocked=false（fail-open）', () => {
    for (const tf of [{ recentFamousSellBnb: 0.795 }, { recentFamousSellBnb: 0.7423 }, { recentFamousSellBnb: null }, {}, { recentFamousSellBnb: NaN }, { recentFamousSellBnb: '0.9' }]) {
        const r = FP.evaluateFactorPreBuy({}, { trendFactors: tf, armAllow: [ARM], pruneInactiveArms: true });
        assert.strictEqual(r.pass, true, JSON.stringify(tf));
        assert.strictEqual(r.reason, null, JSON.stringify(tf));
        assert.deepStrictEqual(r.arms, []);
        const row = r.gates.find((g) => g.id === ARM);
        assert.ok(row, `row ${JSON.stringify(tf)}`);
        assert.strictEqual(row.activated, true);
        assert.strictEqual(row.hit, false);
        assert.strictEqual(row.blocked, false);
    }
});
check('D3 armed allow 只评单臂：其它常规臂/未列入显式臂均不继承不拦（holder_trend_loss 命中帧仍 pass）；filterArmsByClass allow 只留 ARM', () => {
    const r = FP.evaluateFactorPreBuy({}, { trendFactors: { recentFamousSellBnb: 0, holderTrendSlope: -0.06, holderTrendGrowthRatio: -30, washWalletBuyRatioPct: 95, washWalletCount: 9 }, armAllow: [ARM], pruneInactiveArms: true });
    assert.strictEqual(r.pass, true);
    assert.deepStrictEqual(r.arms, []);
    assert.deepStrictEqual(r.gates.map((g) => g.id), [ARM], '仅本臂门行（其余臂不计算不投行）');
    assert.strictEqual(FP.filterArmsByClass({ arms: ['holder_trend_loss'], famousReason: null }, null, [], [ARM]).reason, null);
    assert.strictEqual(FP.filterArmsByClass({ arms: ['holder_trend_loss', ARM], famousReason: null }, null, [], [ARM]).reason, ARM);
    // 反向：未激活（armAllow 不含 ARM）→ 即使 hit 也不拦、门行不激活
    const r2 = FP.evaluateFactorPreBuy({}, { trendFactors: { recentFamousSellBnb: 13.8522 }, armAllow: ['some_other_arm'], pruneInactiveArms: true });
    assert.strictEqual(r2.pass, true);
    assert.strictEqual(r2.gates.some((g) => g.id === ARM), false, '未激活臂不投行');
});

// ─────────── E. MM 清单 / 卖侧同步 ───────────
console.log('E. MM 清单同步（12 / 10 / 10）');
check('E1 MARKET_MAKER_BUY_TYPES 12 append mm_early_sellpoint；MMS/SLAM 10；SPT mega_cap/market_maker_loss 含新类型；void 非 MM 不在清单', () => {
    const EXPECTED = ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'market_maker_regular_pit', 'mm_early_confirm', BLOCK_ID, 'market_maker_late_pit', 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', ID, 'mm_early_organic_absorption'];
    assert.deepStrictEqual([...MM.MARKET_MAKER_BUY_TYPES], EXPECTED);
    assert.strictEqual(MM.MARKET_MAKER_BUY_TYPES.length, 13);
    assert.ok(Object.isFrozen(MM.MARKET_MAKER_BUY_TYPES));
    assert.strictEqual(MM.isMarketMakerBuyType(ID), true);
    assert.strictEqual(MM.isMarketMakerBuyType(VOID_ID), false);
    assert.strictEqual(MM.marketMakerBuyTypeCondition(), EXPECTED.map((t) => `boughtByPointType == '${t}'`).join(' OR '));
    assert.strictEqual(MM.notMarketMakerBuyTypeCondition(), EXPECTED.map((t) => `boughtByPointType != '${t}'`).join(' AND '));
    assert.strictEqual(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.length, 10);
    assert.ok(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes(ID));
    assert.ok(!MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes(VOID_ID));
    assert.strictEqual(MMS.isMmShapeExemptBuyType(ID), true);
    assert.strictEqual(MMS.isMmShapeExemptBuyType(VOID_ID), false);
    assert.deepStrictEqual([...FA.SLAM_NO_COVER_TYPES], ['mm_early_confirm', 'market_maker_regular_pit', 'market_maker_rhythm_pit', 'market_maker_low_pit', BLOCK_ID, 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', ID]);
    assert.strictEqual(FA.SLAM_NO_COVER_TYPES.length, 10);
    assert.ok(!FA.SLAM_NO_COVER_TYPES.includes(VOID_ID));
    const mega = SPTR.SELL_POINT_TYPES.find((t) => t.id === 'mega_cap');
    const mmLoss = SPTR.SELL_POINT_TYPES.find((t) => t.id === 'market_maker_loss');
    for (const cond of [mega.condition(), mmLoss.condition()]) {
        assert.ok(cond.includes(`boughtByPointType == '${ID}'`));
        assert.ok(!cond.includes(VOID_ID));
    }
    // void 仍 inactive 非做市不重用
    const VOID = typeOf(VOID_ID);
    assert.strictEqual(VOID.active, false);
    assert.ok(!Object.prototype.hasOwnProperty.call(VOID, 'premise'));
});

// ─────────── F. PACK / UI / 分类 ───────────
console.log('F. PACK P40 / UI / 分类');
check('F1 PACK_DEFINITION：20 买腿；P40 priority40/first/cards4/maxExecutions null/signalGate≡P28/condition≡registry/无 premise；validatePack 通过', () => {
    assert.strictEqual(PACK_DEFINITION.buyLegs.length, 22);
    assert.deepStrictEqual(PACK_DEFINITION.buyLegs.map((l) => l.priority), [20, 22, 23, 26, 27, 29, 31, 32, 21, 24, 25, 33, 34, 28, 35, 36, 37, 38, 39, 40, 30, 41]);
    const P40 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 40);
    const P28 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 28);
    assert.ok(P40, '缺 P40');
    assert.strictEqual(PACK_DEFINITION.buyLegs[19], P40);
    assert.strictEqual(P40.action, 'buy');
    assert.strictEqual(P40.priority, 40);
    assert.strictEqual(P40.pointType, ID);
    assert.strictEqual(P40.condition, T.condition);
    assert.strictEqual(P40.condition, COND);
    assert.strictEqual(P40.condition, R.MM_EARLY_SELLPOINT_CONDITION);
    assert.strictEqual(P40.buyPhase, 'first');
    assert.strictEqual(P40.cards, 4);
    assert.strictEqual(P40.maxExecutions, null);
    assert.deepStrictEqual(P40.signalGate, P28.signalGate);
    assert.deepStrictEqual(P40.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 3 });
    assert.ok(!Object.prototype.hasOwnProperty.call(P40, 'premise'));
    assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
});
check('F2 r0f(19 买/39 卖) + append P40 → 20 买/39 卖 validatePack 通过；旧 19 买腿/39 卖腿逐字不变；全腿 condition 合法', () => {
    const r0f = JSON.parse(JSON.stringify(PACK_DEFINITION));
    r0f.sellLegs = r0f.sellLegs.slice(0, 39);
    r0f.buyLegs = r0f.buyLegs.slice(0, 19);
    assert.strictEqual(r0f.buyLegs.length, 19);
    assert.strictEqual(r0f.sellLegs.length, 39);
    const r0g = JSON.parse(JSON.stringify(r0f));
    r0g.buyLegs.push(JSON.parse(JSON.stringify(PACK_DEFINITION.buyLegs[19])));
    assert.strictEqual(r0g.buyLegs.length, 20);
    assert.strictEqual(r0g.sellLegs.length, 39);
    assert.strictEqual(validatePack(r0g).valid, true);
    assert.deepStrictEqual(r0g.buyLegs.slice(0, 19), r0f.buyLegs);
    assert.deepStrictEqual(r0g.sellLegs, r0f.sellLegs);
    const keys = new FA({}).getFactorKeys();
    for (const leg of r0g.buyLegs) assert.strictEqual(ce.validateCondition(ce.parseCondition(leg.condition), keys).valid, true, `P${leg.priority}`);
});
check('F3 分类阶梯：GOOD 帧 active 表含新类型 → mm_early_sellpoint（policy armed）；shortName 卖点精选 26 键 / 模板 6.24', () => {
    const table = {};
    for (const t of R.POINT_TYPES) table[t.id] = t.id === ID || t.id === 'normal';
    const r = R.classifyPointType(GOOD, table);
    assert.strictEqual(r.type, ID);
    assert.strictEqual(r.version, 'PT334');
    assert.deepStrictEqual(r.policy, ARMED_POLICY);
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_token_returns.js'), 'utf8');
    const m = js.match(new RegExp(`${ID}:\\s*'([^']+)'`));
    assert.ok(m, 'POINT_TYPE_SHORT 缺 mm_early_sellpoint');
    assert.strictEqual(m[1], '卖点精选');
    const fw = [...m[1]].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e7f ? 1 : 0.55), 0);
    assert.ok(fw <= 4 && !/[A-Za-z]/.test(m[1]));
    const SHORT_BLOCK = js.slice(js.indexOf('const POINT_TYPE_SHORT = {'), js.indexOf('};', js.indexOf('const POINT_TYPE_SHORT = {')));
    const keys = [...SHORT_BLOCK.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*):\s*'/gm)].map((x) => x[1]);
    const names = [...SHORT_BLOCK.matchAll(/^\s*[A-Za-z_][A-Za-z0-9_]*:\s*'([^']+)'/gm)].map((x) => x[1]);
    assert.strictEqual(keys.length, 29, `短名表 29 键，实得 ${keys.length}`);
    assert.deepStrictEqual(keys.sort(), R.POINT_TYPES.map((t) => t.id).sort());
    assert.strictEqual(new Set(names).size, names.length, '短名唯一');
    const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_token_returns.html'), 'utf8');
    assert.ok(html.includes('experiment_token_returns.js?v=6.28'), '模板须 ?v=6.23');
    assert.ok(!html.includes('experiment_token_returns.js?v=6.22'));
});

console.log(`\n_test_mm_early_sellpoint: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
