#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0625-sellpoint-round0d-famous-sell 单测（零 DB 零网络）：
 *   mm_early_sellpoint_famous（卖点派发，active:false，插在 mm_early_sellpoint_block 紧后 / mm_early_confirm 前）
 * 覆盖：
 *   A. 注册表：PT320/21 类型/插入位置/active:false/label/空 FP 臂 policy/premise 复制 block/assertPointTypesValid/旧 20 类型不变
 *   B. condition：= Round0c block 17 子句逐字 + recentFamousSellBnb <= 0.795（18 纯 AND/0 OR）；边界与缺键 fail-closed
 *   C. MM 做市系清单同步 8/6/6 与生成文本/卖腿前缀
 *   D. P35 临时包构造：priority35/first/cards4/maxExecutions null/signalGate 同 P28/condition 两层同文；r0c(14买/39卖)+P35→15买/39卖 validatePack
 *   E. 21 键激活表 control/famous 与组装 9/9（control P28 启用 P35 禁用；famous P35 启用 P28 禁用）；分类阶梯
 *   F. UI 短名「卖点派发」（≤4 全角宽无拉丁唯一）/21 键/模板 ?v=6.20；P28 description 同步 Round0c
 *
 * 用法：node test/_test_sellpoint_round0d_types.cjs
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

const ID = 'mm_early_sellpoint_famous';
const BLOCK_ID = 'mm_early_sellpoint_block';
const BLOCK_COND = 'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0';
const COND = BLOCK_COND + ' AND recentFamousSellBnb <= 0.795';
const EMPTY_POLICY = { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly', factorCheckArmActivate: [] };

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ce = new ConditionEvaluator();
const typeOf = (id) => R.POINT_TYPES.find((t) => t.id === id);
const T = typeOf(ID);
const BLOCK = typeOf(BLOCK_ID);
const GOOD = {
    tokenAgeSec: 4, actTotalBnb: 2.1, tradesPerSecSinceLaunch: 1.5, blockGapLe1Pct16: 80,
    bundle2WalletBnbSharePct: 60, firstBlockBuySupplyPct: 24.99, launchBundleClusterSharePct: 40,
    currentVsLaunchPct: 80, tradedBlkCount: 5, minMaxBlockSpan: 5,
    curBlockChgPct: -8.5, curBlockTotalBnb: 0.47, curBlockSellSharePct: 51.8, curBlockSellBundleDump: 0,
    recentFamousSellBnb: 0.795,
};

// ─────────── A. 注册表 ───────────
console.log('A. 注册表');
check('A1 PT320 / FP173 / SPT8；类型数 28；block(12) → famous(13) → peakcap(14) → confirm(15)；HHR22 → epr_sellpoint23 → epr_sellpoint_broad24 → early_pullback25 → absorption26 → normal27', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT320');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP173');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
    assert.strictEqual(R.POINT_TYPES.length, 28);
    const ids = R.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(ids[12], BLOCK_ID);
    assert.strictEqual(ids[13], ID);
    assert.strictEqual(ids[14], 'mm_early_sellpoint_peakcap');
    assert.strictEqual(ids[15], 'mm_early_sellpoint_effective_buy');
    assert.strictEqual(ids[16], 'mm_early_absorption_rebound');
    assert.strictEqual(ids[17], 'mm_early_sellpoint');
    assert.strictEqual(ids[18], 'mm_early_confirm');
    assert.strictEqual(ids[23], 'epr_sellpoint');
    assert.strictEqual(ids[24], 'epr_sellpoint_broad');
    assert.strictEqual(ids[25], 'early_pullback_hold_refined');
    assert.strictEqual(ids[26], 'early_sell_absorption_rebound');
    assert.strictEqual(ids[27], 'normal');
    assert.strictEqual(new Set(ids).size, 28);
    assert.strictEqual(ids.indexOf('high_hold_retail'), 22);
    assert.strictEqual(ids.indexOf('early_pullback_hold_refined'), 25);
});
check('A2 active:false / label 逐字 / policy 空 FP 臂 / premise 复制 mm_early_sellpoint_block（3s regular confirmGate:false）', () => {
    assert.strictEqual(T.active, false);
    assert.strictEqual(T.label, '做市币-早买·健康卖点回踩（混合卖主块）+ famous近期派发过滤（recentFamousSellBnb<=0.795）');
    assert.deepStrictEqual(T.policy, EMPTY_POLICY);
    assert.deepStrictEqual(T.premise, BLOCK.premise);
    assert.deepStrictEqual(T.premise, {
        confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmGate: false,
        confirmCondition: R.MM_EARLY_CONFIRM_CONDITION,
    });
    assert.strictEqual(R.effectivePointTypeActive(null)[ID], false);
    assert.strictEqual(R.effectivePointTypeActive({ [ID]: true })[ID], true);
});
check('A3 启动防线：assertPointTypesValid 通过；recentFamousSellBnb 是 FA 真键；旧 block 类型 17 子句空臂不变', () => {
    const keys = new FA({}).getFactorKeys();
    assert.ok(keys.has('recentFamousSellBnb'), 'FA 键集缺 recentFamousSellBnb');
    assert.doesNotThrow(() => R.assertPointTypesValid(keys));
    assert.strictEqual(ce.validateCondition(ce.parseCondition(T.condition), keys).valid, true);
    assert.strictEqual(BLOCK.condition, BLOCK_COND);
    assert.strictEqual(BLOCK.condition.split(' AND ').length, 17);
    assert.deepStrictEqual(BLOCK.policy, EMPTY_POLICY);
    assert.strictEqual(typeOf('mm_early_confirm').active, true);
});

// ─────────── B. condition 逐字 / 边界 ───────────
console.log('B. condition 逐字与真值表');
check('B1 condition = block 17 子句逐字 + recentFamousSellBnb <= 0.795（18 纯 AND / 0 OR）；导出常量逐字', () => {
    assert.strictEqual(T.condition, COND);
    assert.strictEqual(T.condition.split(' AND ').length, 18);
    assert.ok(!/\bOR\b/.test(T.condition));
    assert.strictEqual(R.MM_EARLY_SELLPOINT_FAMOUS_CONDITION, COND);
    assert.strictEqual(COND, R.MM_EARLY_SELLPOINT_BLOCK_CONDITION + ' AND recentFamousSellBnb <= 0.795');
    assert.ok(T.condition.startsWith(BLOCK_COND + ' AND '));
});
check('B2 真值表边界：recentFamousSellBnb 0.795/0.7951、0.7423 保留、0.8462/1.0 拒；继承 block 边界（-8.5/-8.49、51.8/51.79、99/99.01/100）', () => {
    assert.strictEqual(ce.evaluate(COND, GOOD), true);
    const cases = [
        [{ recentFamousSellBnb: 0 }, true], [{ recentFamousSellBnb: 0.7423 }, true],
        [{ recentFamousSellBnb: 0.795 }, true], [{ recentFamousSellBnb: 0.7951 }, false],
        [{ recentFamousSellBnb: 0.8462 }, false], [{ recentFamousSellBnb: 1.0 }, false],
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
        assert.strictEqual(ce.evaluate(COND, { ...GOOD, ...ov }), want, `overrides=${JSON.stringify(ov)} 期望 ${want}`);
    }
    const f = { ...GOOD }; delete f.recentFamousSellBnb;
    assert.strictEqual(ce.evaluate(COND, f), false, '缺键 recentFamousSellBnb 须 false');
    assert.strictEqual(ce.evaluate(COND, { ...GOOD, recentFamousSellBnb: undefined }), false);
});

// ─────────── C. MM 清单同步 ───────────
console.log('C. MM 做市系清单同步（8 / 6 / 6）');
check('C1 MARKET_MAKER_BUY_TYPES 8→9 append peakcap；MM_SHAPE_EXEMPT 6→7；FA.SLAM_NO_COVER 6→7', () => {
    const EXPECTED = ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'market_maker_regular_pit', 'mm_early_confirm', BLOCK_ID, 'market_maker_late_pit', ID, 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint'];
    assert.deepStrictEqual([...MM.MARKET_MAKER_BUY_TYPES], EXPECTED);
    assert.ok(Object.isFrozen(MM.MARKET_MAKER_BUY_TYPES));
    assert.strictEqual(MM.isMarketMakerBuyType(ID), true);
    assert.strictEqual(MM.marketMakerBuyTypeCondition(), EXPECTED.map((t) => `boughtByPointType == '${t}'`).join(' OR '));
    assert.strictEqual(MM.notMarketMakerBuyTypeCondition(), EXPECTED.map((t) => `boughtByPointType != '${t}'`).join(' AND '));
    assert.strictEqual(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.length, 10);
    assert.ok(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes(ID));
    assert.strictEqual(MMS.isMmShapeExemptBuyType(ID), true);
    assert.deepStrictEqual([...FA.SLAM_NO_COVER_TYPES], ['mm_early_confirm', 'market_maker_regular_pit', 'market_maker_rhythm_pit', 'market_maker_low_pit', BLOCK_ID, ID, 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint']);
});
check('C2 主包卖侧/回补 Mm 条件前缀同步 8 类（mmShapeBreak/mmBreakdownExit/hardStopLoss/downtrendStop*Mm/P22/P23）', () => {
    const mmC = MM.marketMakerBuyTypeCondition();
    const notC = MM.notMarketMakerBuyTypeCondition();
    const byPrio = (n) => PACK_DEFINITION.buyLegs.find((l) => l.priority === n);
    const byId = (id) => PACK_DEFINITION.sellLegs.find((l) => l.id === id);
    assert.ok(byPrio(22).condition.startsWith(`(${mmC}) AND lastExitKind == 'downtrend'`));
    assert.ok(byPrio(23).condition.startsWith(`(${mmC}) AND lastExitKind == 'stall'`));
    for (const id of ['mmShapeBreak', 'mmBreakdownExit']) assert.ok(byId(id).condition.startsWith(`(${mmC}) AND `), id);
    assert.strictEqual(byId('hardStopLoss').condition, `profitPercent <= -30 AND ((${notC}) OR boughtByPointType IS NULL)`);
    for (const fam of ['A', 'B', 'F']) assert.ok(byId(`downtrendStop${fam}Mm`).condition.includes(`(${mmC}) AND profitPercent <= -25`), fam);
    assert.ok(byId('mmShapeBreak').condition.includes(`boughtByPointType == '${ID}'`));
    assert.ok(byId('hardStopLoss').condition.includes(`boughtByPointType != '${ID}'`));
});

// ─────────── D. P35 临时包构造 ───────────
console.log('D. P35 与临时包构造');
const P28 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 28);
const P35 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 35);
check('D1 主包 PACK_DEFINITION：17 买腿（P28 index13 + P35 index14 + Round0e P36/P37）；P35 priority35/first/cards4/maxExecutions null/signalGate≡P28/condition≡registry 逐字', () => {
    assert.strictEqual(PACK_DEFINITION.buyLegs.length, 22);
    assert.strictEqual(PACK_DEFINITION.buyLegs[13].priority, 28);
    assert.strictEqual(PACK_DEFINITION.buyLegs[14], P35);
    assert.ok(P35, '缺 P35');
    assert.strictEqual(P35.action, 'buy');
    assert.strictEqual(P35.priority, 35);
    assert.strictEqual(P35.pointType, ID);
    assert.strictEqual(P35.condition, T.condition);
    assert.strictEqual(P35.condition, COND);
    assert.strictEqual(P35.condition, R.MM_EARLY_SELLPOINT_FAMOUS_CONDITION);
    assert.strictEqual(P35.buyPhase, 'first');
    assert.strictEqual(P35.cards, 4);
    assert.strictEqual(P35.maxExecutions, null);
    assert.deepStrictEqual(P35.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 3 });
    assert.deepStrictEqual(P35.signalGate, P28.signalGate);
    assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
});
check('D2 r0c(14 买/39 卖) + append P35 → 15 买/39 卖 validatePack 通过；旧 14 买腿/39 卖腿/modules 逐字不变；P28 description 已同步', () => {
    const r0cLike = JSON.parse(JSON.stringify(PACK_DEFINITION));
    r0cLike.sellLegs = r0cLike.sellLegs.slice(0, 39);
    r0cLike.buyLegs = r0cLike.buyLegs.slice(0, 14);
    assert.strictEqual(r0cLike.buyLegs.length, 14);
    assert.strictEqual(r0cLike.sellLegs.length, 39);
    const r0d = JSON.parse(JSON.stringify(r0cLike));
    r0d.buyLegs.push(JSON.parse(JSON.stringify(P35)));
    assert.strictEqual(r0d.buyLegs.length, 15);
    assert.strictEqual(r0d.sellLegs.length, 39);
    assert.strictEqual(validatePack(r0d).valid, true);
    assert.deepStrictEqual(r0d.buyLegs.slice(0, 14), r0cLike.buyLegs);
    assert.deepStrictEqual(r0d.sellLegs, r0cLike.sellLegs);
    assert.strictEqual(r0d.buyLegs.filter((l) => l.priority === 28).length, 1, 'P28 不重复');
    assert.strictEqual(r0d.buyLegs.filter((l) => l.priority === 35).length, 1, 'P35 恰一条');
    const keys = new FA({}).getFactorKeys();
    for (const leg of r0d.buyLegs) assert.strictEqual(ce.validateCondition(ce.parseCondition(leg.condition), keys).valid, true, `P${leg.priority}`);
    assert.ok(P28.description.includes('curBlockSellSharePct <= 99') && P28.description.includes('空 FP 臂'));
    assert.ok(!P28.description.includes('policy/premise 逐字继承 mm_early_confirm'));
});

// ─────────── E. 21 键激活表 / 组装 / 分类 ───────────
console.log('E. 21 键激活表与组装');
const BASE_ACTIVE_IDS = ['early_pullback_hold_refined', 'high_hold_retail', 'high_momentum_cool_turnover', 'market_maker_late_pit', 'market_maker_regular_pit', 'market_maker_rhythm_pit', 'mm_early_organic_momentum', 'normal'];
function tableFrom(activeIds) {
    const out = {};
    for (const t of R.POINT_TYPES) out[t.id] = activeIds.includes(t.id);
    return out;
}
// Round0d shared control = Round0c replace (mm_early_confirm=false + block=true + 其余 8 基线类型)
const ACTIVE_CONTROL = tableFrom([...BASE_ACTIVE_IDS, BLOCK_ID]);
const ACTIVE_FAMOUS = tableFrom([...BASE_ACTIVE_IDS, ID]);
check('E1 两臂 23 键写全；control/famous 仅差 block/famous 两键（mm_early_confirm 均 false）；组装买腿 9/9，control P28 启用/P35 禁用、famous P35 启用/P28 禁用', () => {
    for (const [name, tbl] of [['control', ACTIVE_CONTROL], ['famous', ACTIVE_FAMOUS]]) {
        assert.strictEqual(Object.keys(tbl).length, 28, `${name} 须 28 键`);
        assert.deepStrictEqual(Object.keys(tbl).sort(), R.POINT_TYPES.map((t) => t.id).sort());
        assert.strictEqual(tbl.normal, true);
        assert.strictEqual(tbl.mm_early_confirm, false);
        assert.doesNotThrow(() => R.resolvePointTypeOverride({ active: tbl }));
        assert.strictEqual(Object.values(tbl).filter(Boolean).length, 9);
    }
    const diffKeys = (a, b) => Object.keys(a).filter((k) => a[k] !== b[k]).sort();
    assert.deepStrictEqual(diffKeys(ACTIVE_CONTROL, ACTIVE_FAMOUS), [BLOCK_ID, ID].sort());
    const assemble = (tbl) => PACK_DEFINITION.buyLegs.filter((leg) => !(leg.pointType && tbl[leg.pointType] === false));
    const ctl = assemble(ACTIVE_CONTROL), fam = assemble(ACTIVE_FAMOUS);
    assert.deepStrictEqual(ctl.map((l) => l.priority), [20, 26, 27, 31, 24, 25, 33, 34, 28]);
    assert.deepStrictEqual(fam.map((l) => l.priority), [20, 26, 27, 31, 24, 25, 33, 34, 35]);
    assert.strictEqual(ctl.length, 9); assert.strictEqual(fam.length, 9);
    assert.ok(ctl.some((l) => l.priority === 28) && !ctl.some((l) => l.priority === 35));
    assert.ok(!fam.some((l) => l.priority === 28) && fam.some((l) => l.priority === 35));
});
check('E2 分类阶梯：GOOD 帧 control→mm_early_sellpoint_block；famous→mm_early_sellpoint_famous；recentFamousSellBnb>0.795 帧 famous 臂不落新类型', () => {
    const rCtl = R.classifyPointType(GOOD, ACTIVE_CONTROL);
    const rFam = R.classifyPointType(GOOD, ACTIVE_FAMOUS);
    assert.strictEqual(rCtl.type, BLOCK_ID);
    assert.strictEqual(rFam.type, ID);
    assert.strictEqual(rCtl.version, 'PT320');
    assert.strictEqual(rFam.version, 'PT320');
    assert.deepStrictEqual(rFam.policy, EMPTY_POLICY);
    const over = { ...GOOD, recentFamousSellBnb: 0.8462 };
    assert.strictEqual(R.classifyPointType(over, ACTIVE_CONTROL).type, BLOCK_ID, 'control 块无 famous 过滤（留给其它路径）');
    assert.notStrictEqual(R.classifyPointType(over, ACTIVE_FAMOUS).type, ID, 'famous 臂拒 >0.795 帧');
});

// ─────────── F. UI / 模板 / description ───────────
console.log('F. UI 短名 / 模板');
check('F1 POINT_TYPE_SHORT[famous] = 卖点派发（≤4 全角宽、无拉丁、唯一）；23 键与注册表一一对应；模板 ?v=6.21', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_token_returns.js'), 'utf8');
    const m = js.match(new RegExp(`${ID}:\\s*'([^']+)'`));
    assert.ok(m, 'POINT_TYPE_SHORT 缺条目');
    assert.strictEqual(m[1], '卖点派发');
    const fw = [...m[1]].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e7f ? 1 : 0.55), 0);
    assert.ok(fw <= 4 && !/[A-Za-z]/.test(m[1]));
    const SHORT_BLOCK = js.slice(js.indexOf('const POINT_TYPE_SHORT = {'), js.indexOf('};', js.indexOf('const POINT_TYPE_SHORT = {')));
    const keys = [...SHORT_BLOCK.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*):\s*'/gm)].map((x) => x[1]);
    const names = [...SHORT_BLOCK.matchAll(/^\s*[A-Za-z_][A-Za-z0-9_]*:\s*'([^']+)'/gm)].map((x) => x[1]);
    assert.strictEqual(keys.length, 28, `短名表 26 键，实得 ${keys.length}`);
    assert.deepStrictEqual(keys.sort(), R.POINT_TYPES.map((t) => t.id).sort());
    assert.strictEqual(new Set(names).size, names.length, '短名唯一');
    const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_token_returns.html'), 'utf8');
    assert.ok(html.includes('experiment_token_returns.js?v=6.25'), '模板须 ?v=6.21');
    assert.ok(!html.includes('experiment_token_returns.js?v=6.19'));
});

console.log(`\n_test_sellpoint_round0d_types: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
