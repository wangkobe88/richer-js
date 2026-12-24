#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0625-sellpoint-round0e（E1 peakcap + E3 absorption 共享提交）单测（零 DB 零网络）：
 *   E1 mm_early_sellpoint_peakcap（卖点峰限，active:false，插在 famous 后 / mm_early_confirm 前）
 *   E3 early_sell_absorption_rebound（承接反弹，active:false，非做市，插在 early_pullback_hold_refined 后 / normal 前）
 * 覆盖：
 *   A. 注册表：PT322/FP178/SPT8/23 类型/位置/active:false/label/空 FP 臂 policy/E1 premise vs E3 无 premise/assertPointTypesValid/旧类型不变
 *   B. condition：E1 18 纯 AND（Round0c block 17 逐字 + peakMcapBnb<=50）、E3 14 纯 AND；真值表边界与缺键 fail-closed
 *   C. MM 做市系清单同步 9/7/7（仅 E1）；E3 不进任何 MM 清单/SPT mega_cap
 *   D. PACK_DEFINITION P36/P37：priority/buyPhase/cards/maxExecutions/signalGate 同 P28/condition 两层同文；r0d(15买/39卖)+P36/P37→17买/39卖 validatePack
 *   E. 23 键激活表/分类阶梯
 *   F. UI 短名「卖点峰限」「承接反弹」（≤4 全角宽无拉丁唯一）/23 键/模板 ?v=6.21
 *
 * 用法：node test/_test_sellpoint_round0e_types.cjs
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

const E1_ID = 'mm_early_sellpoint_peakcap';
const E3_ID = 'early_sell_absorption_rebound';
const BLOCK_ID = 'mm_early_sellpoint_block';
const FAMOUS_ID = 'mm_early_sellpoint_famous';
const BLOCK_COND = 'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0';
const E1_COND = BLOCK_COND + ' AND peakMcapBnb <= 50';
const E3_COND = 'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND firstBlockBuySupplyPct < 25 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND prevBlockSellSharePct >= 60 AND prevBlockChgPct <= -5 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 50 AND curBlockChgPct >= 5';
const EMPTY_POLICY = { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly', factorCheckArmActivate: [] };

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ce = new ConditionEvaluator();
const typeOf = (id) => R.POINT_TYPES.find((t) => t.id === id);
const T1 = typeOf(E1_ID);
const T3 = typeOf(E3_ID);
const BLOCK = typeOf(BLOCK_ID);
const FAMOUS = typeOf(FAMOUS_ID);
const GOOD1 = {
    tokenAgeSec: 4, actTotalBnb: 2.1, tradesPerSecSinceLaunch: 1.5, blockGapLe1Pct16: 80,
    bundle2WalletBnbSharePct: 60, firstBlockBuySupplyPct: 24.99, launchBundleClusterSharePct: 40,
    currentVsLaunchPct: 80, tradedBlkCount: 5, minMaxBlockSpan: 5,
    curBlockChgPct: -8.5, curBlockTotalBnb: 0.47, curBlockSellSharePct: 51.8, curBlockSellBundleDump: 0,
    peakMcapBnb: 50,
};
const GOOD3 = {
    tokenAgeSec: 4, actTotalBnb: 2.1, tradesPerSecSinceLaunch: 1.5, firstBlockBuySupplyPct: 24.99,
    currentVsLaunchPct: 80, tradedBlkCount: 5,
    prevBlockSellSharePct: 60, prevBlockChgPct: -5, sellStreakBlocks: 1,
    curBlockTotalBnb: 0.3, curBlockSellSharePct: 50, curBlockChgPct: 5,
};

// ─────────── A. 注册表 ───────────
console.log('A. 注册表');
check('A1 PT322 / FP178 / SPT8；类型数 21→23；block(12)→famous(13)→peakcap(14)→confirm(15)；early_pullback(20)→absorption(21)→normal(22)', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP183');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
    assert.strictEqual(R.POINT_TYPES.length, 29);
    const ids = R.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(ids[13], BLOCK_ID);
    assert.strictEqual(ids[14], FAMOUS_ID);
    assert.strictEqual(ids[15], E1_ID);
    assert.strictEqual(ids[16], 'mm_early_sellpoint_effective_buy');
    assert.strictEqual(ids[17], 'mm_early_absorption_rebound');
    assert.strictEqual(ids[18], 'mm_early_sellpoint');
    assert.strictEqual(ids[19], 'mm_early_confirm');
    assert.strictEqual(ids[23], 'quiet_hold_low_turnover');
    assert.strictEqual(ids[24], 'high_hold_retail');
    assert.strictEqual(ids[25], 'epr_absorption');
    assert.strictEqual(ids[26], 'early_pullback_hold_refined');
    assert.strictEqual(ids[27], E3_ID);
    assert.strictEqual(ids[28], 'normal');
    assert.strictEqual(new Set(ids).size, 29);
});
check('A2 E1 active:false / label 逐字 / 空 FP 臂 policy / premise 复制 block；E3 active:false / label / 空臂 policy / 无 premise', () => {
    assert.strictEqual(T1.active, false);
    assert.strictEqual(T1.label, '做市币-早买·健康卖点回踩（混合卖主块）+ 异常最高市值上限（peakMcapBnb<=50）');
    assert.deepStrictEqual(T1.policy, EMPTY_POLICY);
    assert.deepStrictEqual(T1.premise, BLOCK.premise);
    assert.strictEqual(T1.premise.confirmType, 'market_maker_regular_pit');
    assert.strictEqual(T1.premise.timeoutSec, 3);
    assert.strictEqual(T1.premise.confirmGate, false);
    assert.strictEqual(R.effectivePointTypeActive(null)[E1_ID], false);
    assert.strictEqual(R.effectivePointTypeActive({ [E1_ID]: true })[E1_ID], true);

    assert.strictEqual(T3.active, false);
    assert.strictEqual(T3.label, '持续卖出后承接反弹再买入：连续卖主块后回弹买主块（早期非做市）');
    assert.deepStrictEqual(T3.policy, EMPTY_POLICY);
    assert.ok(!Object.prototype.hasOwnProperty.call(T3, 'premise'), 'E3 不得带 premise 字段');
    assert.strictEqual(T3.premise, undefined);
    assert.strictEqual(R.effectivePointTypeActive(null)[E3_ID], false);
    assert.strictEqual(R.effectivePointTypeActive({ [E3_ID]: true })[E3_ID], true);
});
check('A3 assertPointTypesValid 通过；4 新键为 FA 真键；旧 block/famous/early_pullback/confirm 不变', () => {
    const keys = new FA({}).getFactorKeys();
    for (const k of ['peakMcapBnb', 'prevBlockSellSharePct', 'prevBlockChgPct', 'sellStreakBlocks']) {
        assert.ok(keys.has(k), `FA 键集缺 ${k}`);
    }
    assert.doesNotThrow(() => R.assertPointTypesValid(keys));
    assert.strictEqual(ce.validateCondition(ce.parseCondition(T1.condition), keys).valid, true);
    assert.strictEqual(ce.validateCondition(ce.parseCondition(T3.condition), keys).valid, true);
    assert.strictEqual(BLOCK.condition, BLOCK_COND);
    assert.deepStrictEqual(BLOCK.policy, EMPTY_POLICY);
    assert.strictEqual(FAMOUS.condition, BLOCK_COND + ' AND recentFamousSellBnb <= 0.795');
    assert.deepStrictEqual(FAMOUS.policy, EMPTY_POLICY);
    assert.deepStrictEqual(FAMOUS.premise, BLOCK.premise);
    assert.strictEqual(typeOf('mm_early_confirm').active, true);
    assert.strictEqual(typeOf('early_pullback_hold_refined').active, true);
    assert.strictEqual(typeOf('normal').condition, null);
});

// ─────────── B. condition 逐字 / 边界 ───────────
console.log('B. condition 逐字与真值表');
check('B1 E1 = block 17 子句逐字 + peakMcapBnb <= 50（18 纯 AND / 0 OR）；常量导出逐字', () => {
    assert.strictEqual(T1.condition, E1_COND);
    assert.strictEqual(T1.condition.split(' AND ').length, 18);
    assert.ok(!/\bOR\b/.test(T1.condition));
    assert.strictEqual(R.MM_EARLY_SELLPOINT_PEAKCAP_CONDITION, E1_COND);
    assert.strictEqual(E1_COND, R.MM_EARLY_SELLPOINT_BLOCK_CONDITION + ' AND peakMcapBnb <= 50');
    assert.ok(T1.condition.startsWith(BLOCK_COND + ' AND '));
});
check('B2 E1 真值表边界：peakMcapBnb 50/50.0001/0/null/缺键；继承 block 边界（-8.5/-8.49、51.8/51.79、99/99.01、100）', () => {
    assert.strictEqual(ce.evaluate(E1_COND, GOOD1), true);
    const cases = [
        [{ peakMcapBnb: 0 }, true], [{ peakMcapBnb: 12.3 }, true], [{ peakMcapBnb: 50 }, true],
        [{ peakMcapBnb: 50.0001 }, false], [{ peakMcapBnb: 100 }, false],
        [{ peakMcapBnb: null }, false], [{ peakMcapBnb: undefined }, false],
        [{ tokenAgeSec: 3.99 }, false], [{ tokenAgeSec: 4 }, true],
        [{ curBlockChgPct: -8.49 }, false], [{ curBlockChgPct: -8.5 }, true],
        [{ curBlockTotalBnb: 0.4699 }, false], [{ curBlockTotalBnb: 0.47 }, true],
        [{ curBlockSellSharePct: 51.79 }, false], [{ curBlockSellSharePct: 51.8 }, true],
        [{ curBlockSellSharePct: 99 }, true], [{ curBlockSellSharePct: 99.01 }, false], [{ curBlockSellSharePct: 100 }, false],
        [{ curBlockSellBundleDump: 1 }, false], [{ curBlockSellBundleDump: null }, false],
        [{ currentVsLaunchPct: 79.99 }, false], [{ currentVsLaunchPct: 300 }, true], [{ currentVsLaunchPct: 300.01 }, false],
        [{ tradedBlkCount: 70 }, true], [{ tradedBlkCount: 71 }, false], [{ minMaxBlockSpan: 4 }, false],
    ];
    for (const [ov, want] of cases) {
        assert.strictEqual(ce.evaluate(E1_COND, { ...GOOD1, ...ov }), want, `overrides=${JSON.stringify(ov)} 期望 ${want}`);
    }
    const f = { ...GOOD1 }; delete f.peakMcapBnb;
    assert.strictEqual(ce.evaluate(E1_COND, f), false, '缺键 peakMcapBnb 须 false');
});
check('B3 E3 condition 逐字 14 纯 AND / 0 OR；常量导出逐字；真值表边界/缺键 fail-closed', () => {
    assert.strictEqual(T3.condition, E3_COND);
    assert.strictEqual(E3_COND, R.EARLY_SELL_ABSORPTION_REBOUND_CONDITION);
    assert.strictEqual(T3.condition.split(' AND ').length, 14);
    assert.ok(!/\bOR\b/.test(T3.condition));
    assert.strictEqual(ce.evaluate(E3_COND, GOOD3), true);
    const cases = [
        [{ prevBlockSellSharePct: 59.99 }, false], [{ prevBlockSellSharePct: 60 }, true],
        [{ prevBlockSellSharePct: null }, false],
        [{ prevBlockChgPct: -4.99 }, false], [{ prevBlockChgPct: -5 }, true], [{ prevBlockChgPct: null }, false],
        [{ sellStreakBlocks: 0 }, false], [{ sellStreakBlocks: 1 }, true], [{ sellStreakBlocks: null }, false],
        [{ curBlockTotalBnb: 0.2999 }, false], [{ curBlockTotalBnb: 0.3 }, true],
        [{ curBlockSellSharePct: 50 }, true], [{ curBlockSellSharePct: 50.01 }, false],
        [{ curBlockChgPct: 4.99 }, false], [{ curBlockChgPct: 5 }, true],
        [{ tokenAgeSec: 3.99 }, false], [{ actTotalBnb: 2.09 }, false],
        [{ tradesPerSecSinceLaunch: 1.49 }, false], [{ firstBlockBuySupplyPct: 25 }, false],
        [{ currentVsLaunchPct: 79.99 }, false], [{ currentVsLaunchPct: 300 }, true], [{ currentVsLaunchPct: 300.01 }, false],
        [{ tradedBlkCount: 4 }, false], [{ tradedBlkCount: 70 }, true], [{ tradedBlkCount: 71 }, false],
    ];
    for (const [ov, want] of cases) {
        assert.strictEqual(ce.evaluate(E3_COND, { ...GOOD3, ...ov }), want, `overrides=${JSON.stringify(ov)} 期望 ${want}`);
    }
    for (const k of ['prevBlockSellSharePct', 'prevBlockChgPct', 'sellStreakBlocks', 'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockChgPct']) {
        const f = { ...GOOD3 }; delete f[k];
        assert.strictEqual(ce.evaluate(E3_COND, f), false, `缺键 ${k} 须 false`);
    }
});

// ─────────── C. MM 清单同步 ───────────
console.log('C. MM 做市系清单同步（9 / 7 / 7）');
check('C1 MARKET_MAKER_BUY_TYPES 8→9 append peakcap；MM_SHAPE_EXEMPT 6→7；FA.SLAM_NO_COVER 6→7；E3 均不在', () => {
    const EXPECTED = ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'market_maker_regular_pit', 'mm_early_confirm', BLOCK_ID, 'market_maker_late_pit', FAMOUS_ID, E1_ID, 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint', 'mm_early_organic_absorption'];
    assert.deepStrictEqual([...MM.MARKET_MAKER_BUY_TYPES], EXPECTED);
    assert.strictEqual(MM.MARKET_MAKER_BUY_TYPES.length, 13);
    assert.ok(Object.isFrozen(MM.MARKET_MAKER_BUY_TYPES));
    assert.strictEqual(MM.isMarketMakerBuyType(E1_ID), true);
    assert.strictEqual(MM.isMarketMakerBuyType(E3_ID), false);
    assert.strictEqual(MM.marketMakerBuyTypeCondition(), EXPECTED.map((t) => `boughtByPointType == '${t}'`).join(' OR '));
    assert.strictEqual(MM.notMarketMakerBuyTypeCondition(), EXPECTED.map((t) => `boughtByPointType != '${t}'`).join(' AND '));
    assert.strictEqual(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.length, 10);
    assert.ok(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes(E1_ID));
    assert.ok(!MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes(E3_ID));
    assert.strictEqual(MMS.isMmShapeExemptBuyType(E1_ID), true);
    assert.strictEqual(MMS.isMmShapeExemptBuyType(E3_ID), false);
    assert.deepStrictEqual([...FA.SLAM_NO_COVER_TYPES], ['mm_early_confirm', 'market_maker_regular_pit', 'market_maker_rhythm_pit', 'market_maker_low_pit', BLOCK_ID, FAMOUS_ID, E1_ID, 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint']);
    assert.strictEqual(FA.SLAM_NO_COVER_TYPES.length, 10);
    assert.ok(!FA.SLAM_NO_COVER_TYPES.includes(E3_ID));
    // E3 不进任何 MM 清单；SPT 做市系 mega_cap / 做市币止损条件均不含 E3
    for (const t of SPTR.SELL_POINT_TYPES) {
        const cond = typeof t.condition === 'function' ? t.condition() : String(t.condition || '');
        assert.ok(!cond.includes(E3_ID), `SPT ${t.id} 不得含 E3`);
    }
    const mega = SPTR.SELL_POINT_TYPES.find((t) => t.id === 'mega_cap');
    assert.ok(mega.condition().includes(`boughtByPointType == '${E1_ID}'`), 'mega_cap 随 MM 清单含 peakcap');
});
check('C2 主包卖侧/回补 MM 条件前缀同步 9 类；hardStopLoss != 含 peakcap 且不含 E3', () => {
    const mmC = MM.marketMakerBuyTypeCondition();
    const notC = MM.notMarketMakerBuyTypeCondition();
    const byPrio = (n) => PACK_DEFINITION.buyLegs.find((l) => l.priority === n);
    const byId = (id) => PACK_DEFINITION.sellLegs.find((l) => l.id === id);
    assert.ok(byPrio(22).condition.startsWith(`(${mmC}) AND lastExitKind == 'downtrend'`));
    assert.ok(byPrio(23).condition.startsWith(`(${mmC}) AND lastExitKind == 'stall'`));
    for (const id of ['mmShapeBreak', 'mmBreakdownExit']) assert.ok(byId(id).condition.startsWith(`(${mmC}) AND `), id);
    assert.strictEqual(byId('hardStopLoss').condition, `profitPercent <= -30 AND ((${notC}) OR boughtByPointType IS NULL)`);
    for (const fam of ['A', 'B', 'F']) assert.ok(byId(`downtrendStop${fam}Mm`).condition.includes(`(${mmC}) AND profitPercent <= -25`), fam);
    assert.ok(byId('mmShapeBreak').condition.includes(`boughtByPointType == '${E1_ID}'`));
    assert.ok(byId('hardStopLoss').condition.includes(`boughtByPointType != '${E1_ID}'`));
    assert.ok(!byId('mmShapeBreak').condition.includes(E3_ID));
    assert.ok(!byId('hardStopLoss').condition.includes(E3_ID));
});

// ─────────── D. P36 / P37 与临时包构造 ───────────
console.log('D. P36 / P37 与临时包构造');
const P28 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 28);
const P35 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 35);
const P36 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 36);
const P37 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 37);
check('D1 PACK_DEFINITION：17 买腿（P28 idx13 + P35 idx14 + P36 idx15 + P37 idx16）；P36/P37 字段/signalGate≡P28/condition≡registry 逐字/无 premise', () => {
    assert.strictEqual(PACK_DEFINITION.buyLegs.length, 22);
    assert.strictEqual(PACK_DEFINITION.buyLegs[13].priority, 28);
    assert.strictEqual(PACK_DEFINITION.buyLegs[14].priority, 35);
    assert.strictEqual(PACK_DEFINITION.buyLegs[14], P35);
    assert.strictEqual(PACK_DEFINITION.buyLegs[15], P36);
    assert.strictEqual(PACK_DEFINITION.buyLegs[16], P37);
    const SG = { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 3 };
    for (const [leg, prio, id, cond] of [[P36, 36, E1_ID, E1_COND], [P37, 37, E3_ID, E3_COND]]) {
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
    assert.strictEqual(P36.condition, R.MM_EARLY_SELLPOINT_PEAKCAP_CONDITION);
    assert.strictEqual(P37.condition, R.EARLY_SELL_ABSORPTION_REBOUND_CONDITION);
    assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
});
check('D2 r0d(15 买/39 卖) + append P36/P37 → 17 买/39 卖 validatePack 通过；旧 15 买腿/39 卖腿逐字不变；全腿 condition 合法', () => {
    const r0d = JSON.parse(JSON.stringify(PACK_DEFINITION));
    r0d.sellLegs = r0d.sellLegs.slice(0, 39);
    r0d.buyLegs = r0d.buyLegs.slice(0, 15);
    assert.strictEqual(r0d.buyLegs.length, 15);
    assert.strictEqual(r0d.sellLegs.length, 39);
    const r0e = JSON.parse(JSON.stringify(r0d));
    r0e.buyLegs.push(JSON.parse(JSON.stringify(P36)));
    r0e.buyLegs.push(JSON.parse(JSON.stringify(P37)));
    assert.strictEqual(r0e.buyLegs.length, 17);
    assert.strictEqual(r0e.sellLegs.length, 39);
    assert.strictEqual(validatePack(r0e).valid, true);
    assert.deepStrictEqual(r0e.buyLegs.slice(0, 15), r0d.buyLegs);
    assert.deepStrictEqual(r0e.sellLegs, r0d.sellLegs);
    assert.strictEqual(r0e.buyLegs.filter((l) => l.priority === 36).length, 1, 'P36 恰一条');
    assert.strictEqual(r0e.buyLegs.filter((l) => l.priority === 37).length, 1, 'P37 恰一条');
    assert.strictEqual(r0e.buyLegs.filter((l) => l.priority === 28).length, 1, 'P28 不重复');
    assert.strictEqual(r0e.buyLegs.filter((l) => l.priority === 35).length, 1, 'P35 不重复');
    const keys = new FA({}).getFactorKeys();
    for (const leg of r0e.buyLegs) assert.strictEqual(ce.validateCondition(ce.parseCondition(leg.condition), keys).valid, true, `P${leg.priority}`);
});

// ─────────── E. 23 键激活表 / 分类 ───────────
console.log('E. 23 键激活表与分类');
const BASE_ACTIVE_IDS = ['early_pullback_hold_refined', 'high_hold_retail', 'high_momentum_cool_turnover', 'market_maker_late_pit', 'market_maker_regular_pit', 'market_maker_rhythm_pit', 'mm_early_organic_momentum', 'normal'];
function tableFrom(activeIds) {
    const out = {};
    for (const t of R.POINT_TYPES) out[t.id] = activeIds.includes(t.id);
    return out;
}
check('E1 23 键表写全且 resolvePointTypeOverride 通过；E1/E3 缺省 false；含 E1/E3 两表装配出 P36/P37', () => {
    const tOnly = tableFrom([...BASE_ACTIVE_IDS, E1_ID, E3_ID]);
    assert.strictEqual(Object.keys(tOnly).length, 29);
    assert.deepStrictEqual(Object.keys(tOnly).sort(), R.POINT_TYPES.map((t) => t.id).sort());
    assert.strictEqual(tOnly.normal, true);
    assert.strictEqual(tOnly.mm_early_confirm, false);
    assert.strictEqual(tOnly[E1_ID], true);
    assert.strictEqual(tOnly[E3_ID], true);
    assert.doesNotThrow(() => R.resolvePointTypeOverride({ active: tOnly }));
    const assemble = (tbl) => PACK_DEFINITION.buyLegs.filter((leg) => !(leg.pointType && tbl[leg.pointType] === false));
    const legs = assemble(tOnly);
    assert.deepStrictEqual(legs.map((l) => l.priority), [20, 26, 27, 31, 24, 25, 33, 34, 36, 37]);
    assert.strictEqual(legs.length, 10);
    const defaultActive = R.effectivePointTypeActive(null);
    assert.strictEqual(defaultActive[E1_ID], false);
    assert.strictEqual(defaultActive[E3_ID], false);
});
check('E2 分类阶梯：E1 臂 GOOD1→mm_early_sellpoint_peakcap（peakMcapBnb>50 不落）；E3 臂 GOOD3→early_sell_absorption_rebound（prevBlockChgPct>-5 不落）', () => {
    const r1 = R.classifyPointType(GOOD1, tableFrom(['normal', E1_ID]));
    assert.strictEqual(r1.type, E1_ID);
    assert.strictEqual(r1.version, 'PT334');
    assert.deepStrictEqual(r1.policy, EMPTY_POLICY);
    const r1Over = R.classifyPointType({ ...GOOD1, peakMcapBnb: 50.0001 }, tableFrom(['normal', E1_ID]));
    assert.strictEqual(r1Over.type, 'normal');
    const r3 = R.classifyPointType(GOOD3, tableFrom(['normal', E3_ID]));
    assert.strictEqual(r3.type, E3_ID);
    assert.strictEqual(r3.version, 'PT334');
    assert.deepStrictEqual(r3.policy, EMPTY_POLICY);
    const r3Over = R.classifyPointType({ ...GOOD3, prevBlockChgPct: -4.99 }, tableFrom(['normal', E3_ID]));
    assert.strictEqual(r3Over.type, 'normal');
    // 两类型同时激活互斥形状：GOOD1 不含 E3 键 → E1；GOOD3 不含 E1 键 → E3
    const both = tableFrom(['normal', E1_ID, E3_ID]);
    assert.strictEqual(R.classifyPointType(GOOD1, both).type, E1_ID);
    assert.strictEqual(R.classifyPointType(GOOD3, both).type, E3_ID);
});

// ─────────── F. UI / 模板 ───────────
console.log('F. UI 短名 / 模板');
check('F1 POINT_TYPE_SHORT：peakcap=卖点峰限 / absorption=承接反弹（≤4 全角宽、无拉丁、唯一）；23 键与注册表一一对应；模板 ?v=6.21', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_token_returns.js'), 'utf8');
    for (const [id, want] of [[E1_ID, '卖点峰限'], [E3_ID, '承接反弹']]) {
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
    assert.ok(html.includes('experiment_token_returns.js?v=6.27'), '模板须 ?v=6.21');
    assert.ok(!html.includes('experiment_token_returns.js?v=6.20'));
});

console.log(`\n_test_sellpoint_round0e_types: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
