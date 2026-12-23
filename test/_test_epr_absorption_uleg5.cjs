#!/usr/bin/env node
'use strict';
/**
 * P-20261223-0157-epr-abs-up-leg5 单测（零 DB 零网络）：
 *   epr_absorption trigger 单子句 upLegNetBnb 阈值 6→5（唯一变量）
 *   PT320→PT321；FP173 不变（无新臂/无 FA 改动）；门行 105 / ACTIVATION_ONLY 103 不变；
 *   policy / 门臂 epr_abs_fall_stale 不变；两层同文（注册表 condition ≡ P30 leg.condition）；
 *   临时包 PACK_DEFINITION 21 买 / 40 卖 validatePack 通过；零新 FA 键。
 * 用法：node test/_test_epr_absorption_uleg5.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const MM = require(path.join(ROOT, 'src', 'market-analysis', 'market-maker-types.js'));
const MMS = require(path.join(ROOT, 'src', 'market-analysis', 'mm-shape-monitor.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
const { PACK_DEFINITION, ENTRY_NAME } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
const { validatePack, validateLegs } = require(path.join(ROOT, 'src', 'web', 'services', 'StrategyLibraryService.js'));

const ID = 'epr_absorption';
const ARM_FALL = 'epr_abs_fall_stale';
const LABEL = '首波后回落站住·卖后有承接（卖主释放后承接帧入场：EPR 结构+连续卖主块+块成交额+卖占比≤70+无小额捆绑砸盘）';
const COND = 'tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 AND upLegNetBnb >= 5 AND waveBuyerStillLongPct >= 65 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0';
const COND_BASE_GE6 = COND.replace('upLegNetBnb >= 5', 'upLegNetBnb >= 6');
const POLICY = {
    factorCheckArms: 'skip',
    factorCheckArmActivate: [ARM_FALL],
    actFront: 'pass',
    cheatCheck: 'skip',
    buyPoint: 'stuffingOnly',
};
const GOOD = {
    tokenAgeSec: 45, athVsFloorPct: 100, maxDrawdownFromPeakPct: 25, mcapFromPeakPct: 20,
    postPeakLowAgeSec: 15, reboundFromPostPeakLowPct: 2, upLegNetBnb: 5,
    waveBuyerStillLongPct: 65, sellStreakBlocks: 1, curBlockTotalBnb: 0.3,
    curBlockSellSharePct: 70, curBlockSellBundleDump: 0,
};

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ce = new ConditionEvaluator();
const typeOf = (id) => R.POINT_TYPES.find((t) => t.id === id);
const T = typeOf(ID);
const cleanSnap = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
const viaPolicy = (tf) => {
    const a = GL.resolveGateActivation(T.policy);
    return FP.evaluateFactorPreBuy(cleanSnap(), {
        ...(a.fp === 'skip' && a.fpActiveArms.length ? { armAllow: a.fpActiveArms } : {}),
        trendFactors: tf, pruneInactiveArms: true,
    });
};
const rowOf = (r, id) => { const g = r.gates.find((x) => x.id === id); assert.ok(g, `缺门行 ${id}`); return g; };

// ─────────── A. 版本 / 注册表 / 单变量 ───────────
console.log('A. 版本 / 注册表');
check('A1 PT321 / FP173 / SPT8；27 类型顺序不变；epr_absorption 仍 active:false / label / policy 不变', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT321');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP173');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
    assert.strictEqual(R.POINT_TYPES.length, 27);
    const ids = R.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(ids.indexOf(ID), 23);
    assert.strictEqual(ids[22], 'high_hold_retail');
    assert.strictEqual(ids[24], 'early_pullback_hold_refined');
    assert.ok(T, '注册表缺 epr_absorption');
    assert.strictEqual(T.active, false);
    assert.strictEqual(T.label, LABEL);
    assert.deepStrictEqual(T.policy, POLICY);
    assert.ok(!Object.prototype.hasOwnProperty.call(T, 'premise'));
    assert.ok(!MM.isMarketMakerBuyType(ID));
    assert.ok(!MMS.isMmShapeExemptBuyType(ID));
});
check('A2 源码锁：POINT_TYPE_VERSION=PT321；EPR_ABSORPTION_CONDITION 含 upLegNetBnb >= 5；EPR 父条件仍 >= 6', () => {
    const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.ok(/const POINT_TYPE_VERSION = 'PT321';/.test(rsrc));
    assert.ok(!/const POINT_TYPE_VERSION = 'PT320';/.test(rsrc));
    assert.strictEqual(R.EPR_ABSORPTION_CONDITION, COND);
    assert.ok(R.EARLY_PULLBACK_HOLD_REFINED_CONDITION.includes('upLegNetBnb >= 6'), 'EPR 父条件不得被改');
    assert.ok(R.EARLY_PULLBACK_HOLD_REFINED_CONDITION.includes('buyTickBnb >= 0.1'));
});

// ─────────── B. condition 单变量 + 真值表 ───────────
console.log('B. condition 单变量 / 真值表');
check('B1 COND ≡ 基线(≥6) 仅 upLegNetBnb 6→5 一处；14 纯 AND / 0 OR；其余 13 子句逐字不变；注册表 ≡ 导出常量', () => {
    assert.strictEqual(T.condition, COND);
    assert.strictEqual(R.EPR_ABSORPTION_CONDITION, COND);
    assert.strictEqual(T.condition.split(' AND ').length, 14);
    assert.ok(!/\bOR\b/.test(T.condition));
    assert.strictEqual(COND, COND_BASE_GE6.replace('upLegNetBnb >= 6', 'upLegNetBnb >= 5'));
    // 逐子句对拍：仅第 9 子句变化
    const clausesNew = COND.split(' AND ');
    const clausesOld = COND_BASE_GE6.split(' AND ');
    assert.strictEqual(clausesNew.length, clausesOld.length);
    const diff = clausesNew.map((c, i) => (c === clausesOld[i] ? null : i)).filter((i) => i !== null);
    assert.deepStrictEqual(diff, [8]);
    assert.strictEqual(clausesNew[8], 'upLegNetBnb >= 5');
    assert.strictEqual(clausesOld[8], 'upLegNetBnb >= 6');
});
check('B2 真值表：4.99 false / 5 true / 5.01 true / 5.99 true；null/缺键/NaN fail-closed', () => {
    assert.strictEqual(ce.evaluate(COND, GOOD), true);
    for (const [v, want] of [[4.99, false], [5, true], [5.01, true], [5.99, true], [6, true]]) {
        assert.strictEqual(ce.evaluate(COND, { ...GOOD, upLegNetBnb: v }), want, `upLegNetBnb=${v}`);
    }
    assert.strictEqual(ce.evaluate(COND, { ...GOOD, upLegNetBnb: null }), false);
    assert.strictEqual(ce.evaluate(COND, { ...GOOD, upLegNetBnb: NaN }), false);
    const noKey = { ...GOOD }; delete noKey.upLegNetBnb;
    assert.strictEqual(ce.evaluate(COND, noKey), false);
    // 其余 13 子句边界未动（抽样）
    for (const [ov, want] of [
        [{ tokenAgeSec: 44.99 }, false], [{ tokenAgeSec: 1200.01 }, false],
        [{ athVsFloorPct: 99.99 }, false], [{ maxDrawdownFromPeakPct: 24.99 }, false],
        [{ maxDrawdownFromPeakPct: 60.01 }, false], [{ mcapFromPeakPct: 19.99 }, false],
        [{ postPeakLowAgeSec: 14.99 }, false], [{ reboundFromPostPeakLowPct: 1.99 }, false],
        [{ waveBuyerStillLongPct: 64.99 }, false], [{ sellStreakBlocks: 0 }, false],
        [{ curBlockTotalBnb: 0.2999 }, false], [{ curBlockSellSharePct: 70.01 }, false],
        [{ curBlockSellBundleDump: 1 }, false],
    ]) assert.strictEqual(ce.evaluate(COND, { ...GOOD, ...ov }), want, JSON.stringify(ov));
});
check('B3 零新 FA 键：condition 引用键 ⊆ getFactorKeys()；无未知键；键集合 13 键（12 触发 + 无新增）', () => {
    const keys = new FA({}).getFactorKeys();
    assert.strictEqual(ce.validateCondition(ce.parseCondition(T.condition), keys).valid, true);
    const refs = [...T.condition.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)]
        .map((m) => m[0]).filter((w) => !['AND', 'OR', 'IS', 'NULL', 'true', 'false'].includes(w));
    const uniq = [...new Set(refs)];
    assert.deepStrictEqual(uniq.sort(), [
        'athVsFloorPct', 'curBlockSellBundleDump', 'curBlockSellSharePct', 'curBlockTotalBnb',
        'maxDrawdownFromPeakPct', 'mcapFromPeakPct', 'postPeakLowAgeSec', 'reboundFromPostPeakLowPct',
        'sellStreakBlocks', 'tokenAgeSec', 'upLegNetBnb', 'waveBuyerStillLongPct',
    ]);
    for (const k of uniq) assert.ok(keys.has(k), `未知 FA 键 ${k}`);
});

// ─────────── C. 两层同文 ───────────
console.log('C. 两层同文 / P30 / P33');
check('C1 注册表 condition ≡ 导出常量 ≡ PACK_DEFINITION P30 leg.condition 逐字相等', () => {
    const p30 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === ID);
    assert.ok(p30, '缺 P30');
    assert.strictEqual(p30.condition, T.condition);
    assert.strictEqual(p30.condition, R.EPR_ABSORPTION_CONDITION);
    assert.strictEqual(p30.condition, COND);
});
check('C2 P30 字段不变：priority 30 / first / cards 4 / maxExecutions null / signalGate≡P33 / 无 premise；P33 priority 33 且 condition 仍 ≥6', () => {
    const p30 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === ID);
    const p33 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === 'early_pullback_hold_refined' && l.buyPhase === 'first');
    assert.ok(p30 && p33);
    assert.strictEqual(p30.action, 'buy');
    assert.strictEqual(p30.priority, 30);
    assert.strictEqual(p30.buyPhase, 'first');
    assert.strictEqual(p30.cards, 4);
    assert.strictEqual(p30.maxExecutions, null);
    assert.deepStrictEqual(p30.signalGate, p33.signalGate);
    assert.deepStrictEqual(p30.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 30 });
    assert.ok(!Object.prototype.hasOwnProperty.call(p30, 'premise'));
    assert.strictEqual(p30.priority < p33.priority, true);
    assert.strictEqual(p33.priority, 33);
    assert.strictEqual(p33.condition, R.EARLY_PULLBACK_HOLD_REFINED_CONDITION);
    assert.ok(p33.condition.includes('upLegNetBnb >= 6'));
});
check('C3 分类：upLegNetBnb=5 满足 epr_absorption；upLegNetBnb=6 同帧 EPR 同时成立仍先认领 epr_absorption', () => {
    const allOn = Object.fromEntries(R.POINT_TYPES.map((t) => [t.id, true]));
    const r5 = R.classifyPointType({ ...GOOD, buyTickBnb: 0.2, anchorTickIsBuy: 1 }, allOn);
    assert.strictEqual(r5.type, ID);
    assert.deepStrictEqual(r5.policy, POLICY);
    const r6 = R.classifyPointType({ ...GOOD, upLegNetBnb: 6, buyTickBnb: 0.2, anchorTickIsBuy: 1 }, allOn);
    assert.strictEqual(r6.type, ID);
    const rLow = R.classifyPointType({ ...GOOD, upLegNetBnb: 4.99, buyTickBnb: 0.2, anchorTickIsBuy: 1 }, allOn);
    assert.strictEqual(rLow.type, 'normal');
});

// ─────────── D. FP 不变 / 门行 105 / 103 ───────────
console.log('D. FP 不变 / 门行');
check('D1 FP173；GATE_ARM_CODES 105 键 / ACTIVATION_ONLY 103；首键仍 epr_abs_fall_stale；门行 105', () => {
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP173');
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 105);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[0], ARM_FALL);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_FALL], [ARM_FALL]);
    assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 103);
    assert.deepStrictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(0, 1), [ARM_FALL]);
    const r = FP.evaluateFactorPreBuy(cleanSnap());
    assert.strictEqual(r.gates.length, 105);
    assert.ok(rowOf(r, ARM_FALL));
    assert.strictEqual(FP.factorGateCategory(ARM_FALL), 'entry');
});
check('D2 门臂行为不变：fallLegSec 9 拒 / 8.99 放 / 0 放 / null 放；三元组与 allow-only 不变', () => {
    const hit = viaPolicy({ fallLegSec: 9 });
    assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM_FALL, [ARM_FALL]]);
    const g = rowOf(hit, ARM_FALL);
    assert.deepStrictEqual([g.hit, g.activated, g.blocked], [true, true, true]);
    assert.strictEqual(hit.pass, !hit.gates.some((x) => x.blocked));
    for (const tf of [{ fallLegSec: 8.99 }, { fallLegSec: 0 }, { fallLegSec: null }, {}]) {
        const r = viaPolicy(tf);
        assert.strictEqual(r.pass, true, JSON.stringify(tf));
        assert.strictEqual(r.reason, null);
        assert.deepStrictEqual(r.arms, []);
    }
    const raw = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { fallLegSec: 10 } });
    assert.strictEqual(raw.pass, true);
    const rg = rowOf(raw, ARM_FALL);
    assert.deepStrictEqual([rg.hit, rg.activated, rg.blocked], [true, false, false]);
});
check('D3 policy 单臂不变：仅 epr_absorption 激活 epr_abs_fall_stale；EPR 5 臂不继承', () => {
    const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).some((c) => c === ARM_FALL)).map((t) => t.id);
    assert.deepStrictEqual(on, [ID]);
    const r = viaPolicy({ gmgnUserPct: 80, fallLegSec: 8 });
    assert.strictEqual(r.pass, true);
    assert.ok(!r.gates.some((x) => x.id === 'epr_gmgn_crowd_high'));
});

// ─────────── E. 临时包 21/40 validatePack ───────────
console.log('E. 临时包 PACK_DEFINITION');
check('E1 PACK_DEFINITION 21 买 / 40 卖；P30 末位；modules 不变；validatePack/validateLegs 过；全部 condition 合法', () => {
    assert.strictEqual(ENTRY_NAME, 'trading-standard-v1');
    assert.strictEqual(PACK_DEFINITION.buyLegs.length, 21);
    assert.strictEqual(PACK_DEFINITION.sellLegs.length, 40);
    assert.deepStrictEqual(PACK_DEFINITION.buyLegs.map((l) => l.priority), [20, 22, 23, 26, 27, 29, 31, 32, 21, 24, 25, 33, 34, 28, 35, 36, 37, 38, 39, 40, 30]);
    assert.strictEqual(PACK_DEFINITION.buyLegs[20].pointType, ID);
    assert.strictEqual(PACK_DEFINITION.buyLegs[20].condition, COND);
    assert.deepStrictEqual(PACK_DEFINITION.modules, { factorCheck: 'v1', cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', pointType: 'v1' });
    assert.strictEqual(validatePack(PACK_DEFINITION).valid, true, JSON.stringify(validatePack(PACK_DEFINITION).errors));
    assert.strictEqual(validateLegs('buy', PACK_DEFINITION.buyLegs).valid, true, JSON.stringify(validateLegs('buy', PACK_DEFINITION.buyLegs).errors));
    assert.strictEqual(validateLegs('sell', PACK_DEFINITION.sellLegs).valid, true, JSON.stringify(validateLegs('sell', PACK_DEFINITION.sellLegs).errors));
    const keys = new FA({}).getFactorKeys();
    for (const leg of PACK_DEFINITION.buyLegs) {
        assert.strictEqual(ce.validateCondition(ce.parseCondition(leg.condition), keys).valid, true, `P${leg.priority}/${leg.pointType}`);
    }
});
check('E2 age 子句区间与基线一致 [45,1200]（preFilter 并集不变）；卖腿不含 epr_absorption', () => {
    const rEpr = ConditionEvaluator.extractBuyRangeFromCondition(R.EARLY_PULLBACK_HOLD_REFINED_CONDITION);
    const rAbs = ConditionEvaluator.extractBuyRangeFromCondition(T.condition);
    assert.deepStrictEqual(rAbs, rEpr);
    for (const l of PACK_DEFINITION.sellLegs) {
        assert.ok(!(l.condition || '').includes(`boughtByPointType == '${ID}'`));
    }
});

console.log(`\n_test_epr_absorption_uleg5: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
