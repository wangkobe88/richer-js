#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0625-sellpoint-buy（Boss BR-20261222-1）新 pointType mm_early_sellpoint_block 单测（零 DB 零网络）：
 *   A. 注册表：PT322（Round0c condition 加 curBlockSellSharePct <= 99；空 FP 臂）/active:false/label/17 纯 AND 判据
 *      （=mm_early_confirm 类型判据 12 子句 + 5 卖点子句）/
 *      policy = 空 FP 臂诊断臂（factorCheckArmActivate=[] ∧ skip·pass·skip·stuffingOnly；其余维度同 mm_early_confirm）/
 *      premise 逐字复制 mm_early_confirm/排位 mm_early_confirm 紧前/assertPointTypesValid/未知因子拒
 *   B. condition 真值表：17 子句边界（-8.5/-8.49、0.47/0.4699、51.8/51.79、99/99.01/100、dump 0/1/null）与 null fail-closed
 *   C. 两层同文：注册表 condition ≡ 主包 P28 condition 逐字；P28 字段（priority 28/buyPhase first/cards 4/
 *      maxExecutions null/signalGate 同 P29）；validatePack 通过；买腿 14 / 卖腿 40（T461 留）；既有腿位置零漂移
 *   D. 红线 14 preFilter：新腿 age 区间 {minAgeMinutes: 4/60}；首回合买腿并集仍 [3s, ∞)（替换/增量同）
 *   E. 做市类型清单同步（7 类）/ MM_SHAPE_EXEMPT（5）/ SLAM_NO_COVER（5）/ SPT 做市币止损档 / 卖腿条件真值表
 *   F. UI 短名「卖点早买」/ 模板版本 6.20 / 版本钉 PT322·FP178·SPT8
 *   G. A/B 激活表（20 键写全）与组装过滤控制/处理差异（替换式 P29 停用 → 后序腿组装序号前移 1；动态 id 不硬编码）
 *
 * 用法：node test/_test_mm_early_sellpoint_block.cjs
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
const EP = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'entry-premise.js'));

const ID = 'mm_early_sellpoint_block';
const BASE_EC = 'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 '
    + 'AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 '
    + 'AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 '
    + 'AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5';
const ADDED = 'curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0';
const COND = BASE_EC + ' AND ' + ADDED;
const NEW_KEYS = ['curBlockChgPct', 'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockSellBundleDump'];

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const TYPE = R.POINT_TYPES.find((t) => t.id === ID);
const EC_TYPE = R.POINT_TYPES.find((t) => t.id === 'mm_early_confirm');
const ce = new ConditionEvaluator();
const GOOD = {
    tokenAgeSec: 4, actTotalBnb: 2.1, tradesPerSecSinceLaunch: 1.5, blockGapLe1Pct16: 80,
    bundle2WalletBnbSharePct: 60, firstBlockBuySupplyPct: 24.99, launchBundleClusterSharePct: 40,
    currentVsLaunchPct: 80, tradedBlkCount: 5, minMaxBlockSpan: 5,
    curBlockChgPct: -8.5, curBlockTotalBnb: 0.47, curBlockSellSharePct: 51.8, curBlockSellBundleDump: 0,
};

// ─────────── A. 注册表 ───────────
console.log('A. 注册表');
check('A1 类型存在 / active:false / label 逐字 / 版本 PT322·FP178·SPT8 不变', () => {
    assert.ok(TYPE, '注册表缺 mm_early_sellpoint_block');
    assert.strictEqual(TYPE.active, false);
    assert.strictEqual(TYPE.label, '做市币-早买·健康卖点回踩：早买底形 + 略大下跌卖块完成后入场（买在卖点而非买点）');
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
});
check('A2 condition 逐字 = 17 子句纯 AND（0 OR）= mm_early_confirm 类型判据 12 子句 + 5 卖点子句（Round0c 加 <= 99）', () => {
    assert.strictEqual(TYPE.condition, COND);
    assert.strictEqual(R.MM_EARLY_SELLPOINT_BLOCK_CONDITION, COND);
    assert.strictEqual(EC_TYPE.condition, BASE_EC, '基底须取 mm_early_confirm 类型 condition 字面量');
    assert.notStrictEqual(R.MM_EARLY_CONFIRM_CONDITION, BASE_EC, 'T418 confirmCondition ≠ 类型判据（不得误用）');
    assert.ok(!/\bOR\b/.test(TYPE.condition), '不得含 OR');
    const clauses = TYPE.condition.split(' AND ');
    assert.strictEqual(clauses.length, 17);
    assert.deepStrictEqual(clauses.slice(0, 12), BASE_EC.split(' AND '));
    assert.deepStrictEqual(clauses.slice(12), ['curBlockChgPct <= -8.5', 'curBlockTotalBnb >= 0.47', 'curBlockSellSharePct >= 51.8', 'curBlockSellSharePct <= 99', 'curBlockSellBundleDump == 0']);
});
check('A3 policy = Round0b 空 FP 臂诊断臂（factorCheckArmActivate=[] ∧ skip/pass/skip/stuffingOnly；其余维度同 mm_early_confirm 不动）；premise 仍逐字复制 mm_early_confirm', () => {
    assert.deepStrictEqual(TYPE.policy, {
        factorCheckArms: 'skip',
        factorCheckArmActivate: [],
        actFront: 'pass',
        cheatCheck: 'skip',
        buyPoint: 'stuffingOnly',
    });
    assert.strictEqual(TYPE.policy.factorCheckArms, 'skip');
    assert.deepStrictEqual(TYPE.policy.factorCheckArmActivate, []);
    assert.strictEqual(TYPE.policy.actFront, 'pass');
    assert.strictEqual(TYPE.policy.cheatCheck, 'skip');
    assert.strictEqual(TYPE.policy.buyPoint, 'stuffingOnly');
    // 其余 target 其它维度不变：mm_early_confirm 仍带 34 臂、四维逐字相同（只有 factorCheckArmActivate 清空）
    assert.strictEqual(EC_TYPE.policy.factorCheckArmActivate.length, 35);
    assert.strictEqual(TYPE.policy.factorCheckArms, EC_TYPE.policy.factorCheckArms);
    assert.strictEqual(TYPE.policy.actFront, EC_TYPE.policy.actFront);
    assert.strictEqual(TYPE.policy.cheatCheck, EC_TYPE.policy.cheatCheck);
    assert.strictEqual(TYPE.policy.buyPoint, EC_TYPE.policy.buyPoint);
    assert.deepStrictEqual(TYPE.premise, EC_TYPE.premise);
    assert.deepStrictEqual(TYPE.premise, {
        confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmGate: false,
        confirmCondition: R.MM_EARLY_CONFIRM_CONDITION,
    });
});
check('A4 排位：mm_early_confirm 紧前（index 12）；Round0d 卖点派发插在 12 后（index 13）；Round0e 卖点峰限 index 14；mm_early_confirm index 15；总数 23；normal 仍末位；id 唯一', () => {
    const ids = R.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(R.POINT_TYPES.length, 29);
    assert.strictEqual(ids.indexOf(ID), 13);
    assert.strictEqual(ids[ids.indexOf(ID) - 1], 'market_maker_regular_pit');
    assert.strictEqual(ids[ids.indexOf(ID) + 1], 'mm_early_sellpoint_famous');
    assert.strictEqual(ids[ids.indexOf('mm_early_sellpoint_famous') + 1], 'mm_early_sellpoint_peakcap');
    assert.strictEqual(ids[ids.indexOf('mm_early_sellpoint_peakcap') + 1], 'mm_early_sellpoint_effective_buy');
    assert.strictEqual(ids[ids.indexOf('mm_early_sellpoint_effective_buy') + 1], 'mm_early_absorption_rebound');
    assert.strictEqual(ids[ids.indexOf('mm_early_absorption_rebound') + 1], 'mm_early_sellpoint');
    assert.strictEqual(ids[ids.indexOf('mm_early_sellpoint') + 1], 'mm_early_confirm');
    assert.strictEqual(ids.indexOf('mm_early_confirm'), 19);
    assert.strictEqual(ids[ids.length - 1], 'normal');
    assert.strictEqual(new Set(ids).size, ids.length);
    assert.strictEqual(R.effectivePointTypeActive(null)[ID], false, '注册表缺省不激活');
    assert.strictEqual(R.effectivePointTypeActive({ [ID]: true })[ID], true, '实验级显式覆盖可激活');
});
check('A5 启动防线：assertPointTypesValid 通过（新键认 / 未知键拒）；registry premise 校验通过', () => {
    const keys = new FA({}).getFactorKeys();
    assert.doesNotThrow(() => R.assertPointTypesValid(keys));
    for (const k of NEW_KEYS) assert.ok(keys.has(k), `FA 键集缺 ${k}`);
    assert.strictEqual(ce.validateCondition(ce.parseCondition(TYPE.condition), keys).valid, true);
    const bad = TYPE.condition.replace('curBlockChgPct', 'noSuchCurBlockKey');
    assert.strictEqual(ce.validateCondition(ce.parseCondition(bad), keys).valid, false);
    assert.strictEqual(EP.normalizePremise(TYPE, R.POINT_TYPES).confirmTypeId, 'market_maker_regular_pit');
    const withPremise = R.POINT_TYPES.filter((t) => t.premise);
    assert.deepStrictEqual(withPremise.map((t) => t.id), [ID, 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint', 'mm_early_confirm'], '现存七类型带 premise（Round0d/Round0e/Round0f/Round0g 插在中间）');
});

// ─────────── B. condition 真值表 ───────────
console.log('B. condition 真值表与边界');
check('B1 全满足 → true；16 子句逐句边界（含 -8.5/-8.49、0.47/0.4699、51.8/51.79、dump 0/1/null）', () => {
    assert.strictEqual(ce.evaluate(COND, GOOD), true);
    const cases = [
        [{ tokenAgeSec: 3.99 }, false], [{ tokenAgeSec: 4 }, true],
        [{ actTotalBnb: 2.09 }, false], [{ actTotalBnb: 2.1 }, true],
        [{ tradesPerSecSinceLaunch: 1.49 }, false], [{ tradesPerSecSinceLaunch: 1.5 }, true],
        [{ blockGapLe1Pct16: 79.99 }, false], [{ blockGapLe1Pct16: 80 }, true],
        [{ bundle2WalletBnbSharePct: 59.99 }, false], [{ bundle2WalletBnbSharePct: 60 }, true],
        [{ firstBlockBuySupplyPct: 25 }, false], [{ firstBlockBuySupplyPct: 24.99 }, true],
        [{ launchBundleClusterSharePct: 40 }, true], [{ launchBundleClusterSharePct: 40.01 }, false],
        [{ currentVsLaunchPct: 79.99 }, false], [{ currentVsLaunchPct: 80 }, true],
        [{ currentVsLaunchPct: 300 }, true], [{ currentVsLaunchPct: 300.01 }, false],
        [{ tradedBlkCount: 4 }, false], [{ tradedBlkCount: 5 }, true],
        [{ tradedBlkCount: 70 }, true], [{ tradedBlkCount: 71 }, false],
        [{ minMaxBlockSpan: 4 }, false], [{ minMaxBlockSpan: 5 }, true],
        [{ curBlockChgPct: -8.5 }, true], [{ curBlockChgPct: -8.49 }, false],
        [{ curBlockTotalBnb: 0.47 }, true], [{ curBlockTotalBnb: 0.4699 }, false],
        [{ curBlockSellSharePct: 51.8 }, true], [{ curBlockSellSharePct: 51.79 }, false],
        [{ curBlockSellSharePct: 99 }, true], [{ curBlockSellSharePct: 99.01 }, false],
        [{ curBlockSellSharePct: 100 }, false],
        [{ curBlockSellBundleDump: 0 }, true], [{ curBlockSellBundleDump: 1 }, false],
        [{ curBlockSellBundleDump: null }, false],
    ];
    for (const [ov, want] of cases) {
        assert.strictEqual(ce.evaluate(COND, { ...GOOD, ...ov }), want,
            `overrides=${JSON.stringify(ov)} 期望 ${want}`);
    }
    // 缺键 / undefined fail-closed
    for (const k of NEW_KEYS) {
        const f = { ...GOOD };
        delete f[k];
        assert.strictEqual(ce.evaluate(COND, f), false, `缺键 ${k} 须 false fail-closed`);
        assert.strictEqual(ce.evaluate(COND, { ...GOOD, [k]: undefined }), false, `undefined ${k} 须 false`);
    }
});
check('B2 基底 12 子句语义与 mm_early_confirm 类型判据一致（GOOD 帧两类型均命中；破坏任一基底子句两类型均不命中）', () => {
    assert.strictEqual(ce.evaluate(EC_TYPE.condition, GOOD), true);
    assert.strictEqual(ce.evaluate(TYPE.condition, GOOD), true);
    for (const ov of [{ tokenAgeSec: 3.5 }, { actTotalBnb: 2.0 }, { tradesPerSecSinceLaunch: 1.4 }, { blockGapLe1Pct16: 79 }, { currentVsLaunchPct: 301 }]) {
        assert.strictEqual(ce.evaluate(EC_TYPE.condition, { ...GOOD, ...ov }), false, `early_confirm ${JSON.stringify(ov)}`);
        assert.strictEqual(ce.evaluate(TYPE.condition, { ...GOOD, ...ov }), false, `sellpoint base ${JSON.stringify(ov)}`);
    }
});

// ─────────── C. 主包 P28 两层同文 ───────────
console.log('C. 主包 P28 两层同文与形状');
const L28 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 28);
const L29 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 29);
check('C1 主包买腿 17 条（P28 index 13 + Round0d P35 index 14 + Round0e P36/P37）；既有腿位置 id 零漂移（P29 保持 index 5）', () => {
    assert.strictEqual(PACK_DEFINITION.buyLegs.length, 22);
    assert.strictEqual(PACK_DEFINITION.buyLegs[13], L28);
    assert.strictEqual(PACK_DEFINITION.buyLegs[14].priority, 35);
    assert.strictEqual(PACK_DEFINITION.buyLegs[5], L29);
    assert.deepStrictEqual(PACK_DEFINITION.buyLegs.map((l) => l.priority), [20, 22, 23, 26, 27, 29, 31, 32, 21, 24, 25, 33, 34, 28, 35, 36, 37, 38, 39, 40, 30, 41]);
    assert.ok(L28, '缺 P28');
    assert.strictEqual(PACK_DEFINITION.sellLegs.length, 40, '卖腿 40 不动（T461 第 40 卖腿保留）');
    assert.strictEqual(PACK_DEFINITION.sellLegs[39].id, 'highProfitNoBackingExit');
});
check('C2 P28 形状：action buy / pointType 新类型 / condition ≡ 注册表逐字 / first / cards 4 / maxExecutions null / signalGate 同 P29', () => {
    assert.strictEqual(L28.action, 'buy');
    assert.strictEqual(L28.pointType, ID);
    assert.strictEqual(L28.condition, TYPE.condition);
    assert.strictEqual(L28.condition, COND);
    assert.strictEqual(L28.buyPhase, 'first');
    assert.strictEqual(L28.cards, 4);
    assert.strictEqual(L28.maxExecutions, null);
    assert.deepStrictEqual(L28.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 3 });
    assert.deepStrictEqual(L28.signalGate, L29.signalGate);
    assert.ok(L28.description.includes('做市币-早买·健康卖点回踩臂') && L28.description.includes(ID));
    assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
});
check('C3 两层同文第二层：注册表 condition 字节等于 P28 condition；P29 及既有腿条件未改；R.assertPointTypesValid 真键集', () => {
    assert.strictEqual(L28.condition, R.MM_EARLY_SELLPOINT_BLOCK_CONDITION);
    assert.strictEqual(L29.condition, EC_TYPE.condition, 'P29 条件保持 mm_early_confirm 类型判据');
    const keys = new FA({}).getFactorKeys();
    assert.doesNotThrow(() => R.assertPointTypesValid(keys));
    for (const leg of PACK_DEFINITION.buyLegs) {
        if (!leg.condition) continue;
        const v = ce.validateCondition(ce.parseCondition(leg.condition), keys);
        assert.strictEqual(v.valid, true, `买腿 P${leg.priority} condition 非法: ${JSON.stringify(v.errors)}`);
    }
});

// ─────────── D. preFilter 红线 14 ───────────
console.log('D. 红线 14 preFilter');
check('D1 新腿 age 区间 = {minAgeMinutes: 4/60}（无上界）；首回合买腿并集仍 [3s, ∞)；替换/增量并集不变', () => {
    const rNew = ConditionEvaluator.extractBuyRangeFromCondition(COND);
    assert.deepStrictEqual(rNew, { minAgeMinutes: 4 / 60 });
    const first = PACK_DEFINITION.buyLegs.filter((l) => l.buyPhase === 'first');
    const unionOf = (legs) => {
        const ranges = legs.map((l) => ConditionEvaluator.extractBuyRangeFromCondition(l.condition)).filter(Boolean);
        return {
            minLo: Math.min(...ranges.map((r) => r.minAgeMinutes ?? -Infinity)),
            maxHi: Math.max(...ranges.map((r) => r.maxAgeMinutes ?? Infinity)),
        };
    };
    const inc = unionOf(first);
    assert.strictEqual(inc.minLo, 0.05, '增量式首回合并集下界仍=3s');
    assert.strictEqual(inc.maxHi, Infinity, '首回合并集上界=∞（开区间腿存在；非 brief 误读的 20min）');
    const replaceLegs = first.filter((l) => l.priority !== 29);
    const rep = unionOf(replaceLegs);
    assert.strictEqual(rep.minLo, 0.05, '替换式去 P29 + P28 同 range → 并集下界不变');
    assert.strictEqual(rep.maxHi, Infinity);
    assert.ok(rNew.minAgeMinutes >= 0.05, '新腿区间 ⊂ [3s, ∞)');
    console.log(`  · preFilter union (首回合买腿) = [${inc.minLo * 60}s, ${inc.maxHi === Infinity ? '∞' : inc.maxHi + 'min'})；新腿 range=${JSON.stringify(rNew)}`);
});

// ─────────── E. 做市清单同步 / 卖侧等价 ───────────
console.log('E. 做市类型清单同步与卖侧等价');
check('E1 MARKET_MAKER_BUY_TYPES 6→7→8→9（Round0d 卖点派发 + Round0e 卖点峰限）；生成文本含新类型', () => {
    const EXPECTED = ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'market_maker_regular_pit', 'mm_early_confirm', ID, 'market_maker_late_pit', 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint', 'mm_early_organic_absorption'];
    assert.deepStrictEqual([...MM.MARKET_MAKER_BUY_TYPES], EXPECTED);
    assert.ok(Object.isFrozen(MM.MARKET_MAKER_BUY_TYPES));
    assert.strictEqual(MM.isMarketMakerBuyType(ID), true);
    assert.strictEqual(MM.marketMakerBuyTypeCondition(), EXPECTED.map((t) => `boughtByPointType == '${t}'`).join(' OR '));
    assert.strictEqual(MM.notMarketMakerBuyTypeCondition(), EXPECTED.map((t) => `boughtByPointType != '${t}'`).join(' AND '));
});
check('E2 MM_SHAPE_EXEMPT_BUY_TYPES 5→7 / FA.SLAM_NO_COVER_TYPES 5→7 均含新类型（与 mm_early_confirm 对齐）', () => {
    assert.strictEqual(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.length, 10);
    assert.ok(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes(ID));
    assert.ok(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes('mm_early_sellpoint_famous'));
    assert.ok(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes('mm_early_sellpoint_peakcap'));
    assert.ok(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes('mm_early_sellpoint_effective_buy'));
    assert.ok(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes('mm_early_absorption_rebound'));
    assert.ok(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes('mm_early_sellpoint'));
    assert.strictEqual(MMS.isMmShapeExemptBuyType(ID), true);
    assert.strictEqual(MMS.isMmShapeExemptBuyType('mm_early_confirm'), true);
    assert.deepStrictEqual([...FA.SLAM_NO_COVER_TYPES], ['mm_early_confirm', 'market_maker_regular_pit', 'market_maker_rhythm_pit', 'market_maker_low_pit', ID, 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint']);
});
check('E3 P22/P23/mmShapeBreak/mmBreakdownExit/hardStopLoss/downtrendStop Mm 条件用 7 类做市文本；新类型与 early_confirm 卖侧逐位等价', () => {
    const mmC = MM.marketMakerBuyTypeCondition();
    const notC = MM.notMarketMakerBuyTypeCondition();
    const byPrio = (n) => PACK_DEFINITION.buyLegs.find((l) => l.priority === n);
    const byId = (id) => PACK_DEFINITION.sellLegs.find((l) => l.id === id);
    assert.ok(byPrio(22).condition.startsWith(`(${mmC}) AND lastExitKind == 'downtrend'`));
    assert.ok(byPrio(23).condition.startsWith(`(${mmC}) AND lastExitKind == 'stall'`));
    for (const id of ['mmShapeBreak', 'mmBreakdownExit']) {
        assert.ok(byId(id).condition.startsWith(`(${mmC}) AND `), `${id} 须用 7 类做市前缀`);
    }
    assert.strictEqual(byId('hardStopLoss').condition, `profitPercent <= -30 AND ((${notC}) OR boughtByPointType IS NULL)`);
    for (const fam of ['A', 'B', 'F']) {
        const c = byId(`downtrendStop${fam}Mm`).condition;
        assert.ok(c.includes(`(${mmC}) AND profitPercent <= -25`), `downtrendStop${fam}Mm 须含 7 类做市豁免`);
    }
    // 卖侧真值表：新类型与 mm_early_confirm 逐位等价
    const shape = { boughtByPointType: null, blockGapLe1Pct64: 70, marketCap: 20, profitPercent: -25, drawdownFromHighestSinceLastBuy: -10, fallLegSecAfterEntry: 10 };
    for (const t of [ID, 'mm_early_confirm']) {
        assert.strictEqual(ce.evaluate(byId('mmShapeBreak').condition, { ...shape, boughtByPointType: t }), true, `${t} mmShapeBreak`);
        assert.strictEqual(ce.evaluate(byId('hardStopLoss').condition, { ...shape, profitPercent: -35, boughtByPointType: t }), false, `${t} hardStopLoss 排除`);
    }
    assert.strictEqual(ce.evaluate(byId('hardStopLoss').condition, { boughtByPointType: 'normal', profitPercent: -35 }), true, '非做市硬止损照兜底');
    const brk = { boughtByPointType: null, currentVsLaunchPct: 50, profitPercent: -15, actTotalBnb: 1.0, anchorTickIsBuy: 0 };
    assert.strictEqual(ce.evaluate(byId('mmBreakdownExit').condition, { ...brk, boughtByPointType: ID }), true, '新类型 mmBreakdownExit 生效');
    assert.strictEqual(ce.evaluate(byId('mmBreakdownExit').condition, { ...brk, boughtByPointType: ID }), ce.evaluate(byId('mmBreakdownExit').condition, { ...brk, boughtByPointType: 'mm_early_confirm' }), 'mmBreakdownExit 与 target 等价');
    const dA = { boughtByPointType: null, marketCap: 16, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, profitPercent: -25 };
    for (const fam of ['A', 'B', 'F']) {
        const cond = byId(`downtrendStop${fam}Mm`).condition;
        const f = fam === 'F' ? { ...dA, anchorTickIsBuy: 0 } : dA;
        assert.strictEqual(ce.evaluate(cond, { ...f, boughtByPointType: ID }), ce.evaluate(cond, { ...f, boughtByPointType: 'mm_early_confirm' }), `downtrendStop${fam}Mm 新类型 ≡ target`);
    }
    // 卖出点位类型「做市币止损」档
    const tNew = SPTR.classifySellPointType({ boughtByPointType: ID, profitPercent: -25, marketCap: 10 }).type;
    const tOld = SPTR.classifySellPointType({ boughtByPointType: 'mm_early_confirm', profitPercent: -25, marketCap: 10 }).type;
    assert.strictEqual(tNew, 'market_maker_loss');
    assert.strictEqual(tNew, tOld);
    const tier = SPTR.SELL_POINT_TYPES.find((t) => t.id === 'market_maker_loss');
    assert.ok(SPTR.sellPointTypeConditionText(tier).includes(`boughtByPointType == '${ID}'`));
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
});

// ─────────── F. UI 短名 / 模板 / 版本 ───────────
console.log('F. UI 短名 / 模板版本');
check('F1 POINT_TYPE_SHORT[id] = 卖点早买（≤4 全角宽、无拉丁、唯一）；模板 ?v=6.20', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_token_returns.js'), 'utf8');
    const m = js.match(new RegExp(`${ID}:\\s*'([^']+)'`));
    assert.ok(m, 'POINT_TYPE_SHORT 缺条目');
    assert.strictEqual(m[1], '卖点早买');
    const fw = [...m[1]].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e7f ? 1 : 0.55), 0);
    assert.ok(fw <= 4 && !/[A-Za-z]/.test(m[1]));
    const names = [...js.matchAll(/^\s*[A-Za-z_][A-Za-z0-9_]*:\s*'([^']+)',/gm)].map((x) => x[1]);
    assert.strictEqual(names.filter((x) => x === '卖点早买').length, 1, '短名唯一');
    const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_token_returns.html'), 'utf8');
    assert.ok(html.includes('experiment_token_returns.js?v=6.28'), '模板脚本版本须 bump 到 6.20');
    assert.ok(!html.includes('experiment_token_returns.js?v=6.18'));
});

// ─────────── G. A/B 激活表与组装控制/处理差异 ───────────
console.log('G. A/B 激活表（20 键写全）与组装过滤差异');
const BASE_ACTIVE_IDS = ['early_pullback_hold_refined', 'high_hold_retail', 'high_momentum_cool_turnover', 'market_maker_late_pit', 'market_maker_regular_pit', 'market_maker_rhythm_pit', 'mm_early_confirm', 'mm_early_organic_momentum', 'normal'];
function tableFrom(activeIds) {
    const out = {};
    for (const t of R.POINT_TYPES) out[t.id] = activeIds.includes(t.id);
    return out;
}
const ACTIVE_CONTROL = tableFrom(BASE_ACTIVE_IDS);
const ACTIVE_REPLACE = { ...ACTIVE_CONTROL, mm_early_confirm: false, [ID]: true };
const ACTIVE_INCREMENTAL = { ...ACTIVE_CONTROL, [ID]: true };
check('G1 三张激活表写全 23 键（high_hold_retail=true / normal=true / 新类型显式）；替换差 2 键、增量差 1 键', () => {
    for (const [name, tbl] of [['control', ACTIVE_CONTROL], ['replace', ACTIVE_REPLACE], ['incremental', ACTIVE_INCREMENTAL]]) {
        assert.strictEqual(Object.keys(tbl).length, 29, `${name} 须写全 29 键`);
        assert.deepStrictEqual(Object.keys(tbl).sort(), R.POINT_TYPES.map((t) => t.id).sort());
        assert.strictEqual(tbl.normal, true);
        assert.strictEqual(tbl.high_hold_retail, true, 'A/B 基线 9 类含 high_hold_retail（注册表 false 但显式 true）');
        assert.strictEqual(tbl[ID], name !== 'control', `${name} 新类型键显式`);
        assert.strictEqual(tbl.mm_early_confirm, name !== 'replace');
        assert.doesNotThrow(() => R.resolvePointTypeOverride({ active: tbl }));
        assert.deepStrictEqual(R.effectivePointTypeActive(tbl), tbl);
        assert.strictEqual(Object.values(tbl).filter(Boolean).length, name === 'incremental' ? 10 : 9);
    }
    const diffKeys = (a, b) => Object.keys(a).filter((k) => a[k] !== b[k]).sort();
    assert.deepStrictEqual(diffKeys(ACTIVE_CONTROL, ACTIVE_REPLACE), ['mm_early_confirm', ID]);
    assert.deepStrictEqual(diffKeys(ACTIVE_CONTROL, ACTIVE_INCREMENTAL), [ID]);
    assert.deepStrictEqual(diffKeys(ACTIVE_REPLACE, ACTIVE_INCREMENTAL), ['mm_early_confirm']);
});
check('G2 分类阶梯：卖点帧 control→mm_early_confirm；incremental/replace→新类型；非卖点帧 replace 不落新类型', () => {
    const cFrame = { ...GOOD };
    const rCtl = R.classifyPointType(cFrame, ACTIVE_CONTROL);
    const rInc = R.classifyPointType(cFrame, ACTIVE_INCREMENTAL);
    const rRep = R.classifyPointType(cFrame, ACTIVE_REPLACE);
    assert.strictEqual(rCtl.type, 'mm_early_confirm');
    assert.strictEqual(rInc.type, ID);
    assert.strictEqual(rRep.type, ID);
    assert.strictEqual(rInc.version, 'PT334');
    assert.strictEqual(rInc.policy, TYPE.policy);
    for (const k of NEW_KEYS) assert.strictEqual(rInc.snapshot[k], GOOD[k]);
    const noSellpoint = { ...GOOD, curBlockChgPct: -1 };
    assert.strictEqual(R.classifyPointType(noSellpoint, ACTIVE_CONTROL).type, 'mm_early_confirm');
    assert.strictEqual(R.classifyPointType(noSellpoint, ACTIVE_INCREMENTAL).type, 'mm_early_confirm');
    const rRep2 = R.classifyPointType(noSellpoint, ACTIVE_REPLACE);
    assert.notStrictEqual(rRep2.type, ID, '非卖点帧不得落新类型');
    assert.notStrictEqual(rRep2.type, 'mm_early_confirm', '替换式停用旧目标');
});
check('G3 组装过滤（同提交同临时包仅激活表差异）：control 9 腿（P28 滤出）/ replace 9 腿（P29 滤出 P28 入）/ incremental 10 腿；替换后序组装序号前移 1', () => {
    const assemble = (tbl) => PACK_DEFINITION.buyLegs
        .filter((leg) => !(leg.pointType && tbl[leg.pointType] === false))
        .map((leg) => leg.priority);
    const ctl = assemble(ACTIVE_CONTROL);
    const rep = assemble(ACTIVE_REPLACE);
    const inc = assemble(ACTIVE_INCREMENTAL);
    assert.deepStrictEqual(ctl, [20, 26, 27, 29, 31, 24, 25, 33, 34]);
    assert.deepStrictEqual(rep, [20, 26, 27, 31, 24, 25, 33, 34, 28]);
    assert.deepStrictEqual(inc, [20, 26, 27, 29, 31, 24, 25, 33, 34, 28]);
    assert.ok(!ctl.includes(28) && ctl.includes(29), 'control 新类型停用 → P28 不组装');
    assert.ok(rep.includes(28) && !rep.includes(29), 'replace 新类型激活 → P28 入、P29 出');
    assert.ok(inc.includes(28) && inc.includes(29), 'incremental 两腿并存（P28 priority 28 先于 P29 评估）');
    // 动态组装序号（勿硬编码运行时 id）：替换式 P29 移除使 P31 组装序号前移 1；P28 位于末位
    const idxCtl31 = ctl.indexOf(31);
    const idxRep31 = rep.indexOf(31);
    assert.strictEqual(idxRep31, idxCtl31 - 1, '替换式停用 P29 → 后序腿组装序号前移 1（无行为影响）');
    assert.strictEqual(rep.indexOf(28), rep.length - 1, 'replace P28 组装在末位（运行时 id 动态 buy_<idx>_28，不硬编码）');
    assert.strictEqual(inc.indexOf(28), inc.length - 1);
    assert.strictEqual(inc.indexOf(29), 3, 'incremental P29 组装序号不变');
    // 绑定启动防线：P28 携带合法 pointType 绑定；包未启用 pointType 模块时拒启
    const bindings = R.assertLegPointTypeBindings(PACK_DEFINITION.buyLegs, true);
    assert.ok(bindings.some((b) => b.priority === 28 && b.pointType === ID));
    assert.throws(() => R.assertLegPointTypeBindings(PACK_DEFINITION.buyLegs, false), /未启用 modules\.pointType/);
});

console.log(`\n_test_mm_early_sellpoint_block: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
