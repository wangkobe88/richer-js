#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0625-sellpoint-round0f（F1/F2 effective-buy + F2/F3 mm-absorption 共享提交）单测（零 DB 零网络）：
 *   mm_early_sellpoint_effective_buy（卖点买额，active:false，插 peakcap 后 / mm_early_absorption_rebound 前）
 *   mm_early_absorption_rebound（做市承接，active:false，插 effective_buy 后 / mm_early_confirm 前）
 *   两类型均做市早买系；void early_sell_absorption_rebound 保留 inactive 非 MM 不重用。
 * 覆盖：
 *   A. 注册表：PT322/FP178/SPT8/25 类型/位置/active:false/label/空 FP 臂/premise 复制 block/assertPointTypesValid/旧类型与 void 不变
 *   B. condition：F1 18 纯 AND（block17 + curBlockBuyBnb>=0.05）、F2 20 纯 AND（早形14+承接6；base14+abs6）；边界/缺键 fail-closed
 *   C. MM 清单同步 11/9/9（两新类型均入）；void 非 MM 不在任何清单/SPT mega_cap
 *   D. PACK P38/P39：priority/buyPhase/cards/maxExecutions/signalGate 同 P28/condition 两层同文；r0e(17买/39卖)+P38/P39→19买/39卖 validatePack
 *   E. 25 键激活表/分类阶梯；void 仍 active:false
 *   F. UI 短名「卖点买额」「做市承接」（≤4 全角宽无拉丁唯一）/25 键/模板 ?v=6.22
 *
 * 用法：node test/_test_round0f_types.cjs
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
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
const { PACK_DEFINITION, validatePack } = (() => {
    const d = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
    const { validatePack: vp } = require(path.join(ROOT, 'src', 'web', 'services', 'StrategyLibraryService.js'));
    return { PACK_DEFINITION: d.PACK_DEFINITION, validatePack: vp };
})();

const F1_ID = 'mm_early_sellpoint_effective_buy';
const F2_ID = 'mm_early_absorption_rebound';
const BLOCK_ID = 'mm_early_sellpoint_block';
const FAMOUS_ID = 'mm_early_sellpoint_famous';
const PEAKCAP_ID = 'mm_early_sellpoint_peakcap';
const VOID_ID = 'early_sell_absorption_rebound';
const BLOCK_COND = 'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0';
const F1_COND = BLOCK_COND + ' AND curBlockBuyBnb >= 0.05';
const F2_COND = 'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockSellBundleDump == 0 AND peakMcapBnb <= 50 AND prevBlockSellSharePct >= 60 AND prevBlockChgPct <= -5 AND sellStreakBlocks >= 1 AND curBlockBuyBnb >= 0.2 AND curBlockSellSharePct <= 50 AND curBlockChgPct >= 5';
const VOID_COND = 'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND firstBlockBuySupplyPct < 25 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND prevBlockSellSharePct >= 60 AND prevBlockChgPct <= -5 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 50 AND curBlockChgPct >= 5';
const EMPTY_POLICY = { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly', factorCheckArmActivate: [] };

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ce = new ConditionEvaluator();
const typeOf = (id) => R.POINT_TYPES.find((t) => t.id === id);
const T1 = typeOf(F1_ID);
const T2 = typeOf(F2_ID);
const BLOCK = typeOf(BLOCK_ID);
const VOID = typeOf(VOID_ID);
const GOOD1 = {
    tokenAgeSec: 4, actTotalBnb: 2.1, tradesPerSecSinceLaunch: 1.5, blockGapLe1Pct16: 80,
    bundle2WalletBnbSharePct: 60, firstBlockBuySupplyPct: 24.99, launchBundleClusterSharePct: 40,
    currentVsLaunchPct: 80, tradedBlkCount: 5, minMaxBlockSpan: 5,
    curBlockChgPct: -8.5, curBlockTotalBnb: 0.47, curBlockSellSharePct: 51.8, curBlockSellBundleDump: 0,
    curBlockBuyBnb: 0.05,
};
const GOOD2 = {
    tokenAgeSec: 4, actTotalBnb: 2.1, tradesPerSecSinceLaunch: 1.5, blockGapLe1Pct16: 80,
    bundle2WalletBnbSharePct: 60, firstBlockBuySupplyPct: 24.99, launchBundleClusterSharePct: 40,
    currentVsLaunchPct: 80, tradedBlkCount: 5, minMaxBlockSpan: 5,
    curBlockSellBundleDump: 0, peakMcapBnb: 50,
    prevBlockSellSharePct: 60, prevBlockChgPct: -5, sellStreakBlocks: 1,
    curBlockBuyBnb: 0.2, curBlockSellSharePct: 50, curBlockChgPct: 5,
};

// ─────────── A. 注册表 ───────────
console.log('A. 注册表');
check('A1 PT322 / FP178 / SPT8；类型数 23→25；peakcap(14)→effective_buy(15)→mm_absorption(16)→confirm(17)；void(23)→normal(24)', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP183');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
    assert.strictEqual(R.POINT_TYPES.length, 29);
    const ids = R.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(ids[13], BLOCK_ID);
    assert.strictEqual(ids[14], FAMOUS_ID);
    assert.strictEqual(ids[15], PEAKCAP_ID);
    assert.strictEqual(ids[16], F1_ID);
    assert.strictEqual(ids[17], F2_ID);
    assert.strictEqual(ids[18], 'mm_early_sellpoint');
    assert.strictEqual(ids[19], 'mm_early_confirm');
    assert.strictEqual(ids[20], 'late_pit_shakeout_reclaim');
    assert.strictEqual(ids[23], 'quiet_hold_low_turnover');
    assert.strictEqual(ids[24], 'high_hold_retail');
    assert.strictEqual(ids[25], 'epr_absorption');
    assert.strictEqual(ids[26], 'early_pullback_hold_refined');
    assert.strictEqual(ids[27], VOID_ID);
    assert.strictEqual(ids[28], 'normal');
    assert.strictEqual(new Set(ids).size, 29);
});
check('A2 两新类型 active:false / label 逐字 / 空 FP 臂 policy / premise 复制 block（3s regular confirmGate:false）；void 保持 inactive 14 子句无 premise', () => {
    assert.strictEqual(T1.active, false);
    assert.strictEqual(T1.label, '做市币-早买·健康卖点回踩（混合卖主块）+ 有效买入下限（curBlockBuyBnb>=0.05）');
    assert.deepStrictEqual(T1.policy, EMPTY_POLICY);
    assert.deepStrictEqual(T1.premise, BLOCK.premise);
    assert.deepStrictEqual(T1.premise, { confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmGate: false, confirmCondition: R.MM_EARLY_CONFIRM_CONDITION });
    assert.strictEqual(T2.active, false);
    assert.strictEqual(T2.label, '做市币-早买·持续卖出后承接反弹再买入（早形14子句+承接6子句；做市早期延伸）');
    assert.deepStrictEqual(T2.policy, EMPTY_POLICY);
    assert.deepStrictEqual(T2.premise, BLOCK.premise);
    assert.strictEqual(R.effectivePointTypeActive(null)[F1_ID], false);
    assert.strictEqual(R.effectivePointTypeActive(null)[F2_ID], false);
    assert.strictEqual(R.effectivePointTypeActive({ [F1_ID]: true })[F1_ID], true);
    assert.strictEqual(R.effectivePointTypeActive({ [F2_ID]: true })[F2_ID], true);
    // void 非做市类型保留 inactive 不重用
    assert.ok(VOID);
    assert.strictEqual(VOID.active, false);
    assert.strictEqual(VOID.condition, VOID_COND);
    assert.ok(!Object.prototype.hasOwnProperty.call(VOID, 'premise'));
    assert.strictEqual(R.effectivePointTypeActive(null)[VOID_ID], false);
});
check('A3 assertPointTypesValid 通过；curBlockBuyBnb 为 FA 真键；旧 block/famous/peakcap/confirm 不变', () => {
    const keys = new FA({}).getFactorKeys();
    assert.ok(keys.has('curBlockBuyBnb'), 'FA 键集缺 curBlockBuyBnb');
    assert.doesNotThrow(() => R.assertPointTypesValid(keys));
    assert.strictEqual(ce.validateCondition(ce.parseCondition(T1.condition), keys).valid, true);
    assert.strictEqual(ce.validateCondition(ce.parseCondition(T2.condition), keys).valid, true);
    assert.strictEqual(BLOCK.condition, BLOCK_COND);
    assert.deepStrictEqual(BLOCK.policy, EMPTY_POLICY);
    assert.strictEqual(typeOf(PEAKCAP_ID).condition, BLOCK_COND + ' AND peakMcapBnb <= 50');
    assert.strictEqual(typeOf(FAMOUS_ID).condition, BLOCK_COND + ' AND recentFamousSellBnb <= 0.795');
    assert.strictEqual(typeOf('mm_early_confirm').active, true);
    assert.strictEqual(typeOf('normal').condition, null);
});

// ─────────── B. condition 逐字 / 边界 ───────────
console.log('B. condition 逐字与真值表');
check('B1 F1 = block 17 子句逐字 + curBlockBuyBnb >= 0.05（18 纯 AND / 0 OR）；导出常量逐字', () => {
    assert.strictEqual(T1.condition, F1_COND);
    assert.strictEqual(T1.condition.split(' AND ').length, 18);
    assert.ok(!/\bOR\b/.test(T1.condition));
    assert.strictEqual(R.MM_EARLY_SELLPOINT_EFFECTIVE_BUY_CONDITION, F1_COND);
    assert.strictEqual(F1_COND, R.MM_EARLY_SELLPOINT_BLOCK_CONDITION + ' AND curBlockBuyBnb >= 0.05');
    assert.ok(T1.condition.startsWith(BLOCK_COND + ' AND '));
});
check('B1b F1 真值表边界：curBlockBuyBnb 0.05/0.0499/0/null/缺键；继承 block 边界（-8.5/-8.49、51.8/51.79、99/99.01、100）', () => {
    assert.strictEqual(ce.evaluate(F1_COND, GOOD1), true);
    const cases = [
        [{ curBlockBuyBnb: 0 }, false], [{ curBlockBuyBnb: 0.0499 }, false],
        [{ curBlockBuyBnb: 0.05 }, true], [{ curBlockBuyBnb: 0.2 }, true],
        [{ curBlockBuyBnb: null }, false], [{ curBlockBuyBnb: undefined }, false],
        [{ tokenAgeSec: 3.99 }, false], [{ tokenAgeSec: 4 }, true],
        [{ curBlockChgPct: -8.49 }, false], [{ curBlockChgPct: -8.5 }, true],
        [{ curBlockSellSharePct: 51.79 }, false], [{ curBlockSellSharePct: 51.8 }, true],
        [{ curBlockSellSharePct: 99 }, true], [{ curBlockSellSharePct: 99.01 }, false], [{ curBlockSellSharePct: 100 }, false],
        [{ curBlockSellBundleDump: 1 }, false], [{ curBlockSellBundleDump: null }, false],
        [{ currentVsLaunchPct: 79.99 }, false], [{ currentVsLaunchPct: 300 }, true], [{ currentVsLaunchPct: 300.01 }, false],
        [{ tradedBlkCount: 70 }, true], [{ tradedBlkCount: 71 }, false], [{ minMaxBlockSpan: 4 }, false],
    ];
    for (const [ov, want] of cases) assert.strictEqual(ce.evaluate(F1_COND, { ...GOOD1, ...ov }), want, `F1 ${JSON.stringify(ov)}`);
    const f = { ...GOOD1 }; delete f.curBlockBuyBnb;
    assert.strictEqual(ce.evaluate(F1_COND, f), false, '缺键 curBlockBuyBnb 须 false');
});
check('B2 F2 20 纯 AND / 0 OR；= 早形14（block前12 + dump + peak）+ 承接6（prev3 + buy + sellShare + chg）；常量导出逐字', () => {
    assert.strictEqual(T2.condition, F2_COND);
    assert.strictEqual(R.MM_EARLY_ABSORPTION_REBOUND_CONDITION, F2_COND);
    assert.strictEqual(T2.condition.split(' AND ').length, 20);
    assert.ok(!/\bOR\b/.test(T2.condition));
    const base14 = BLOCK_COND.split(' AND ').slice(0, 12).join(' AND ')
        + ' AND curBlockSellBundleDump == 0 AND peakMcapBnb <= 50';
    const abs6 = 'prevBlockSellSharePct >= 60 AND prevBlockChgPct <= -5 AND sellStreakBlocks >= 1 '
        + 'AND curBlockBuyBnb >= 0.2 AND curBlockSellSharePct <= 50 AND curBlockChgPct >= 5';
    assert.strictEqual(F2_COND, base14 + ' AND ' + abs6, '早形14 + 承接6 逐字拼合');
    assert.strictEqual(ce.evaluate(F2_COND, GOOD2), true);
});
check('B2b F2 真值表边界：buy 0.2/0.1999、peak 50/50.0001、prevShare 60/59.99、prevChg -5/-4.99、streak 1/0、curSellShare 50/50.01、curChg 5/4.99、dump0/1/null、缺键', () => {
    const cases = [
        [{ curBlockBuyBnb: 0.1999 }, false], [{ curBlockBuyBnb: 0.2 }, true], [{ curBlockBuyBnb: null }, false],
        [{ peakMcapBnb: 50 }, true], [{ peakMcapBnb: 50.0001 }, false], [{ peakMcapBnb: null }, false],
        [{ prevBlockSellSharePct: 59.99 }, false], [{ prevBlockSellSharePct: 60 }, true], [{ prevBlockSellSharePct: null }, false],
        [{ prevBlockChgPct: -4.99 }, false], [{ prevBlockChgPct: -5 }, true], [{ prevBlockChgPct: null }, false],
        [{ sellStreakBlocks: 0 }, false], [{ sellStreakBlocks: 1 }, true], [{ sellStreakBlocks: null }, false],
        [{ curBlockSellSharePct: 50 }, true], [{ curBlockSellSharePct: 50.01 }, false],
        [{ curBlockChgPct: 4.99 }, false], [{ curBlockChgPct: 5 }, true],
        [{ curBlockSellBundleDump: 1 }, false], [{ curBlockSellBundleDump: null }, false],
        [{ tokenAgeSec: 3.99 }, false], [{ actTotalBnb: 2.09 }, false],
        [{ tradesPerSecSinceLaunch: 1.49 }, false], [{ blockGapLe1Pct16: 79.99 }, false],
        [{ bundle2WalletBnbSharePct: 59.99 }, false], [{ firstBlockBuySupplyPct: 25 }, false],
        [{ launchBundleClusterSharePct: 40.01 }, false], [{ currentVsLaunchPct: 79.99 }, false],
        [{ currentVsLaunchPct: 300.01 }, false], [{ tradedBlkCount: 4 }, false], [{ tradedBlkCount: 71 }, false],
        [{ minMaxBlockSpan: 4 }, false],
    ];
    for (const [ov, want] of cases) assert.strictEqual(ce.evaluate(F2_COND, { ...GOOD2, ...ov }), want, `F2 ${JSON.stringify(ov)}`);
    for (const k of ['curBlockSellBundleDump', 'peakMcapBnb', 'prevBlockSellSharePct', 'prevBlockChgPct', 'sellStreakBlocks', 'curBlockBuyBnb', 'curBlockSellSharePct', 'curBlockChgPct', 'blockGapLe1Pct16', 'bundle2WalletBnbSharePct', 'launchBundleClusterSharePct', 'minMaxBlockSpan']) {
        const f = { ...GOOD2 }; delete f[k];
        assert.strictEqual(ce.evaluate(F2_COND, f), false, `缺键 ${k} 须 false`);
    }
});

// ─────────── C. MM 清单同步 ───────────
console.log('C. MM 做市系清单同步（11 / 9 / 9）');
check('C1 MARKET_MAKER_BUY_TYPES 9→11 + MMS/SLAM 7→9；两新类型均入；void 非 MM 不在任何清单', () => {
    const EXPECTED = ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'market_maker_regular_pit', 'mm_early_confirm', BLOCK_ID, 'market_maker_late_pit', FAMOUS_ID, PEAKCAP_ID, F1_ID, F2_ID, 'mm_early_sellpoint', 'mm_early_organic_absorption'];
    assert.deepStrictEqual([...MM.MARKET_MAKER_BUY_TYPES], EXPECTED);
    assert.strictEqual(MM.MARKET_MAKER_BUY_TYPES.length, 13);
    assert.ok(Object.isFrozen(MM.MARKET_MAKER_BUY_TYPES));
    assert.strictEqual(MM.isMarketMakerBuyType(F1_ID), true);
    assert.strictEqual(MM.isMarketMakerBuyType(F2_ID), true);
    assert.strictEqual(MM.isMarketMakerBuyType(VOID_ID), false);
    assert.strictEqual(MM.marketMakerBuyTypeCondition(), EXPECTED.map((t) => `boughtByPointType == '${t}'`).join(' OR '));
    assert.strictEqual(MM.notMarketMakerBuyTypeCondition(), EXPECTED.map((t) => `boughtByPointType != '${t}'`).join(' AND '));
    assert.strictEqual(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.length, 10);
    assert.ok(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes(F1_ID) && MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes(F2_ID));
    assert.ok(!MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes(VOID_ID));
    assert.strictEqual(MMS.isMmShapeExemptBuyType(F1_ID), true);
    assert.strictEqual(MMS.isMmShapeExemptBuyType(F2_ID), true);
    assert.strictEqual(MMS.isMmShapeExemptBuyType(VOID_ID), false);
    assert.deepStrictEqual([...FA.SLAM_NO_COVER_TYPES], ['mm_early_confirm', 'market_maker_regular_pit', 'market_maker_rhythm_pit', 'market_maker_low_pit', BLOCK_ID, FAMOUS_ID, PEAKCAP_ID, F1_ID, F2_ID, 'mm_early_sellpoint']);
    assert.strictEqual(FA.SLAM_NO_COVER_TYPES.length, 10);
    assert.ok(!FA.SLAM_NO_COVER_TYPES.includes(VOID_ID));
    for (const t of SPTR.SELL_POINT_TYPES) {
        const cond = typeof t.condition === 'function' ? t.condition() : String(t.condition || '');
        assert.ok(!cond.includes(VOID_ID), `SPT ${t.id} 不得含 void 类型`);
    }
    const mega = SPTR.SELL_POINT_TYPES.find((t) => t.id === 'mega_cap');
    const mmLoss = SPTR.SELL_POINT_TYPES.find((t) => t.id === 'market_maker_loss');
    for (const cond of [mega.condition(), mmLoss.condition()]) {
        assert.ok(cond.includes(`boughtByPointType == '${F1_ID}'`));
        assert.ok(cond.includes(`boughtByPointType == '${F2_ID}'`));
    }
});
check('C2 主包含 11 类 MM 前缀（回补 P22/P23、mmShapeBreak/mmBreakdownExit/downtrendStop*Mm/hardStopLoss 取反）', () => {
    const mmC = MM.marketMakerBuyTypeCondition();
    const notC = MM.notMarketMakerBuyTypeCondition();
    const byPrio = (n) => PACK_DEFINITION.buyLegs.find((l) => l.priority === n);
    const byId = (id) => PACK_DEFINITION.sellLegs.find((l) => l.id === id);
    assert.ok(byPrio(22).condition.startsWith(`(${mmC}) AND lastExitKind == 'downtrend'`));
    assert.ok(byPrio(23).condition.startsWith(`(${mmC}) AND lastExitKind == 'stall'`));
    for (const id of ['mmShapeBreak', 'mmBreakdownExit']) assert.ok(byId(id).condition.startsWith(`(${mmC}) AND `), id);
    assert.strictEqual(byId('hardStopLoss').condition, `profitPercent <= -30 AND ((${notC}) OR boughtByPointType IS NULL)`);
    for (const fam of ['A', 'B', 'F']) assert.ok(byId(`downtrendStop${fam}Mm`).condition.includes(`(${mmC}) AND profitPercent <= -25`), fam);
    assert.ok(byId('mmShapeBreak').condition.includes(`boughtByPointType == '${F1_ID}'`));
    assert.ok(byId('mmShapeBreak').condition.includes(`boughtByPointType == '${F2_ID}'`));
    assert.ok(byId('hardStopLoss').condition.includes(`boughtByPointType != '${F1_ID}'`));
    assert.ok(!byId('mmShapeBreak').condition.includes(VOID_ID));
});

// ─────────── D. P38 / P39 与临时包构造 ───────────
console.log('D. P38 / P39 与临时包构造');
const P28 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 28);
const P38 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 38);
const P39 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 39);
check('D1 PACK_DEFINITION：19 买腿（P28 idx13 / P35 idx14 / P36 idx15 / P37 idx16 / P38 idx17 / P39 idx18）；P38/P39 字段/signalGate≡P28/condition≡registry/无 premise', () => {
    assert.strictEqual(PACK_DEFINITION.buyLegs.length, 22);
    assert.strictEqual(PACK_DEFINITION.buyLegs[13].priority, 28);
    assert.strictEqual(PACK_DEFINITION.buyLegs[14].priority, 35);
    assert.strictEqual(PACK_DEFINITION.buyLegs[15].priority, 36);
    assert.strictEqual(PACK_DEFINITION.buyLegs[16].priority, 37);
    assert.strictEqual(PACK_DEFINITION.buyLegs[17], P38);
    assert.strictEqual(PACK_DEFINITION.buyLegs[18], P39);
    assert.deepStrictEqual(PACK_DEFINITION.buyLegs.map((l) => l.priority), [20, 22, 23, 26, 27, 29, 31, 32, 21, 24, 25, 33, 34, 28, 35, 36, 37, 38, 39, 40, 30, 41]);
    const SG = { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 3 };
    for (const [leg, prio, id, cond] of [[P38, 38, F1_ID, F1_COND], [P39, 39, F2_ID, F2_COND]]) {
        assert.ok(leg, `缺 P${prio}`);
        assert.strictEqual(leg.action, 'buy');
        assert.strictEqual(leg.priority, prio);
        assert.strictEqual(leg.pointType, id);
        assert.strictEqual(leg.condition, cond);
        assert.strictEqual(leg.buyPhase, 'first');
        assert.strictEqual(leg.cards, 4);
        assert.strictEqual(leg.maxExecutions, null);
        assert.deepStrictEqual(leg.signalGate, SG);
        assert.deepStrictEqual(leg.signalGate, P28.signalGate);
        assert.ok(!Object.prototype.hasOwnProperty.call(leg, 'premise'), `P${prio} 买腿不携带 premise`);
    }
    assert.strictEqual(P38.condition, R.MM_EARLY_SELLPOINT_EFFECTIVE_BUY_CONDITION);
    assert.strictEqual(P39.condition, R.MM_EARLY_ABSORPTION_REBOUND_CONDITION);
    assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
});
check('D2 r0e(17 买/39 卖) + append P38/P39 → 19 买/39 卖 validatePack 通过；旧 17 买腿/39 卖腿逐字不变；全腿 condition 合法', () => {
    const r0e = JSON.parse(JSON.stringify(PACK_DEFINITION));
    r0e.sellLegs = r0e.sellLegs.slice(0, 39);
    r0e.buyLegs = r0e.buyLegs.slice(0, 17);
    assert.strictEqual(r0e.buyLegs.length, 17);
    assert.strictEqual(r0e.sellLegs.length, 39);
    const r0f = JSON.parse(JSON.stringify(r0e));
    r0f.buyLegs.push(JSON.parse(JSON.stringify(P38)));
    r0f.buyLegs.push(JSON.parse(JSON.stringify(P39)));
    assert.strictEqual(r0f.buyLegs.length, 19);
    assert.strictEqual(r0f.sellLegs.length, 39);
    assert.strictEqual(validatePack(r0f).valid, true);
    assert.deepStrictEqual(r0f.buyLegs.slice(0, 17), r0e.buyLegs);
    assert.deepStrictEqual(r0f.sellLegs, r0e.sellLegs);
    assert.strictEqual(r0f.buyLegs.filter((l) => l.priority === 38).length, 1);
    assert.strictEqual(r0f.buyLegs.filter((l) => l.priority === 39).length, 1);
    const keys = new FA({}).getFactorKeys();
    for (const leg of r0f.buyLegs) assert.strictEqual(ce.validateCondition(ce.parseCondition(leg.condition), keys).valid, true, `P${leg.priority}`);
});

// ─────────── E. 25 键激活表 / 分类 ───────────
console.log('E. 25 键激活表与分类');
function tableFrom(activeIds) {
    const out = {};
    for (const t of R.POINT_TYPES) out[t.id] = activeIds.includes(t.id);
    return out;
}
check('E1 25 键表写全且 resolvePointTypeOverride 通过；两新类型缺省 false；含两类型时装配出 P38/P39', () => {
    const tAll = tableFrom(['early_pullback_hold_refined', 'high_hold_retail', 'high_momentum_cool_turnover', 'market_maker_late_pit', 'market_maker_regular_pit', 'market_maker_rhythm_pit', 'mm_early_organic_momentum', 'normal', F1_ID, F2_ID]);
    assert.strictEqual(Object.keys(tAll).length, 29);
    assert.deepStrictEqual(Object.keys(tAll).sort(), R.POINT_TYPES.map((t) => t.id).sort());
    assert.strictEqual(tAll.normal, true);
    assert.strictEqual(tAll[F1_ID], true);
    assert.strictEqual(tAll[F2_ID], true);
    assert.strictEqual(tAll[VOID_ID], false);
    assert.doesNotThrow(() => R.resolvePointTypeOverride({ active: tAll }));
    const assemble = (tbl) => PACK_DEFINITION.buyLegs.filter((leg) => !(leg.pointType && tbl[leg.pointType] === false));
    const legs = assemble(tAll);
    assert.deepStrictEqual(legs.map((l) => l.priority), [20, 26, 27, 31, 24, 25, 33, 34, 38, 39]);
    const defaultActive = R.effectivePointTypeActive(null);
    assert.strictEqual(defaultActive[F1_ID], false);
    assert.strictEqual(defaultActive[F2_ID], false);
    assert.strictEqual(defaultActive[VOID_ID], false);
});
check('E2 分类阶梯：F1 臂 GOOD1→mm_early_sellpoint_effective_buy；F2 臂 GOOD2→mm_early_absorption_rebound；越界不落；void 不认领', () => {
    const r1 = R.classifyPointType(GOOD1, tableFrom(['normal', F1_ID]));
    assert.strictEqual(r1.type, F1_ID);
    assert.strictEqual(r1.version, 'PT334');
    assert.deepStrictEqual(r1.policy, EMPTY_POLICY);
    const r1Over = R.classifyPointType({ ...GOOD1, curBlockBuyBnb: 0.0499 }, tableFrom(['normal', F1_ID]));
    assert.strictEqual(r1Over.type, 'normal');
    const r2 = R.classifyPointType(GOOD2, tableFrom(['normal', F2_ID]));
    assert.strictEqual(r2.type, F2_ID);
    assert.strictEqual(r2.version, 'PT334');
    assert.deepStrictEqual(r2.policy, EMPTY_POLICY);
    const r2Over = R.classifyPointType({ ...GOOD2, curBlockBuyBnb: 0.1999 }, tableFrom(['normal', F2_ID]));
    assert.strictEqual(r2Over.type, 'normal');
    const both = tableFrom(['normal', F1_ID, F2_ID]);
    assert.strictEqual(R.classifyPointType(GOOD1, both).type, F1_ID, 'F1 帧 curBlockChg<=-8.5 不满足 F2 chg>=5 → 落 F1');
    assert.strictEqual(R.classifyPointType(GOOD2, both).type, F2_ID, 'F2 帧 buy>=0.2 且 chg>=5 不满足 F1 chg<=-8.5 → 落 F2');
    // void 仍 inactive，无法抢走 F2 帧（即使 active:true 也因缺 MM 子句/不同判据不匹配 GOOD2）
    assert.notStrictEqual(R.classifyPointType(GOOD2, tableFrom(['normal', VOID_ID])).type, F2_ID);
});

// ─────────── F. UI / 模板 ───────────
console.log('F. UI 短名 / 模板');
check('F1 POINT_TYPE_SHORT：effective_buy=卖点买额 / mm_absorption=做市承接（≤4 全角宽、无拉丁、唯一）；25 键与注册表一一对应；模板 ?v=6.22', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_token_returns.js'), 'utf8');
    for (const [id, want] of [[F1_ID, '卖点买额'], [F2_ID, '做市承接']]) {
        const m = js.match(new RegExp(`${id}:\\s*'([^']+)'`));
        assert.ok(m, `POINT_TYPE_SHORT 缺 ${id}`);
        assert.strictEqual(m[1], want);
        const fw = [...m[1]].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e7f ? 1 : 0.55), 0);
        assert.ok(fw <= 4 && !/[A-Za-z]/.test(m[1]), `${id} 短名宽度/拉丁检查`);
    }
    const SHORT_BLOCK = js.slice(js.indexOf('const POINT_TYPE_SHORT = {'), js.indexOf('};', js.indexOf('const POINT_TYPE_SHORT = {')));
    const keys = [...SHORT_BLOCK.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*):\s*'/gm)].map((x) => x[1]);
    const names = [...SHORT_BLOCK.matchAll(/^\s*[A-Za-z_][A-Za-z0-9_]*:\s*'([^']+)'/gm)].map((x) => x[1]);
    assert.strictEqual(keys.length, 29, `短名表 29 键，实得 ${keys.length}`);
    assert.deepStrictEqual(keys.sort(), R.POINT_TYPES.map((t) => t.id).sort());
    assert.strictEqual(new Set(names).size, names.length, '短名唯一');
    const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_token_returns.html'), 'utf8');
    assert.ok(html.includes('experiment_token_returns.js?v=6.27'), '模板须 ?v=6.22');
    assert.ok(!html.includes('experiment_token_returns.js?v=6.21'));
});

console.log(`\n_test_round0f_types: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
