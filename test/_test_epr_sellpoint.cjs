#!/usr/bin/env node
'use strict';
/**
 * P-20261223-0157-epr-sellpoint + P-20261223-0157-epr-sellpoint-broad 单测（零 DB 零网络）：
 *   epr_sellpoint / epr_sellpoint_broad（EPR 卖点回踩延伸，active:false，插在 high_hold_retail 之后、early_pullback_hold_refined 之前）
 *   + FP 两条原子显式激活臂 epr_sellpoint_fall_stale（finite fallLegSec >= 9 拒）
 *     / epr_sellpoint_anchor_buy_thin（finite anchor15sMaxBuyBnb <= 0.2 拒；0 有证据零值亦拒）
 * 覆盖：
 *   A. 注册表：PT320/FP173/SPT8/28 类型/顺序 strict→broad→EPR/active:false/label/policy armed 两臂/无 exempt·tpa·premise/assertPointTypesValid/不入 MM 清单
 *   B. trigger：strict 14 纯 AND/0 OR、broad 13 纯 AND/0 OR；与 EPR 减两子句+四子句逐字；两层同文；真值表边界/null fail-closed
 *   C. FP 两臂：边界、0 有证据零值语义、null/缺键/非有限 fail-open；注册全链（GATE_ARM_CODES 顶部/ACTIVATION_ONLY/类别/门行 106/前端 mirror）
 *   D. armed 门行为：allow-only 不继承 EPR 5 臂；其它类型不激活；门行三元组；blocked-but-executed=0
 *   E. 阶梯/leg：P30/P30b 字段、priority 30 < 33、signalGate≡P33、分类首匹配
 *   F. 临时包 parity：PACK_DEFINITION 22 买/40 卖，前 20 买腿与 40 卖腿不变，validatePack/validateLegs，互斥激活约束说明
 *   G. 短名/模板/前端镜像
 *
 * 用法：node test/_test_epr_sellpoint.cjs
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

const ID = 'epr_sellpoint';
const BROAD_ID = 'epr_sellpoint_broad';
const ARM_FALL = 'epr_sellpoint_fall_stale';
const ARM_ANCHOR = 'epr_sellpoint_anchor_buy_thin';
const COND = 'tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 AND upLegNetBnb >= 6 AND waveBuyerStillLongPct >= 65 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockTotalBnb >= 0.47 AND curBlockSellBundleDump == 0';
const BROAD_COND = 'tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 AND upLegNetBnb >= 6 AND waveBuyerStillLongPct >= 65 AND curBlockSellSharePct >= 51.8 AND curBlockTotalBnb >= 0.47 AND curBlockSellBundleDump == 0';
const POLICY = {
    factorCheckArms: 'skip',
    factorCheckArmActivate: [ARM_FALL, ARM_ANCHOR],
    actFront: 'pass',
    cheatCheck: 'skip',
    buyPoint: 'stuffingOnly',
};
const GOOD = {
    tokenAgeSec: 45, athVsFloorPct: 100, maxDrawdownFromPeakPct: 25, mcapFromPeakPct: 20,
    postPeakLowAgeSec: 15, reboundFromPostPeakLowPct: 2, upLegNetBnb: 6,
    waveBuyerStillLongPct: 65, curBlockSellSharePct: 51.8, curBlockTotalBnb: 0.47,
    curBlockSellBundleDump: 0,
};

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ce = new ConditionEvaluator();
const typeOf = (id) => R.POINT_TYPES.find((t) => t.id === id);
const T = typeOf(ID);
const B = typeOf(BROAD_ID);
const cleanSnap = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
const engineOpts = (policy, tf) => {
    const a = GL.resolveGateActivation(policy);
    return { ...(a.fp === 'skip' && a.fpActiveArms.length ? { armAllow: a.fpActiveArms } : {}), trendFactors: tf, pruneInactiveArms: true };
};
const viaPolicy = (tf) => FP.evaluateFactorPreBuy(cleanSnap(), engineOpts(POLICY, tf));
const rowOf = (r, id) => { const g = r.gates.find((x) => x.id === id); assert.ok(g, `缺门行 ${id}`); return g; };
const triple = (r, id) => { const g = rowOf(r, id); return [g.hit, g.activated, g.blocked]; };

// ─────────── A. 注册表 ───────────
console.log('A. 注册表');
check('A1 PT320 / FP173 / SPT8；类型数 28；strict(23)→broad(24)→EPR(25)→void(26)→normal(27)', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT320');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP173');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
    assert.strictEqual(R.POINT_TYPES.length, 28);
    const ids = R.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(ids.indexOf(ID), 23);
    assert.strictEqual(ids.indexOf(BROAD_ID), 24);
    assert.strictEqual(ids[25], 'early_pullback_hold_refined');
    assert.strictEqual(ids[26], 'early_sell_absorption_rebound');
    assert.strictEqual(ids[27], 'normal');
    assert.strictEqual(ids[ids.indexOf('high_hold_retail') + 1], ID);
    assert.strictEqual(ids[ids.indexOf(ID) + 1], BROAD_ID);
    assert.strictEqual(ids[ids.indexOf(BROAD_ID) + 1], 'early_pullback_hold_refined');
    assert.strictEqual(new Set(ids).size, 28);
});
check('A2 active:false / label 逐字 / policy armed 两臂 / 无 exempt·tpa·premise / 不入 MM 清单', () => {
    assert.ok(T && B, '注册表缺新类型');
    assert.strictEqual(T.active, false);
    assert.strictEqual(B.active, false);
    assert.strictEqual(T.label, '首波后回落站住·卖主混合回踩块（EPR 卖点延伸：回踩站住+卖主混合块+块成交额+无小额捆绑砸盘）');
    assert.strictEqual(B.label, '首波后回落站住·卖主回踩块（宽版：含纯卖主块）');
    assert.deepStrictEqual(T.policy, POLICY);
    assert.deepStrictEqual(B.policy, POLICY);
    for (const t of [T, B]) {
        assert.ok(!Object.prototype.hasOwnProperty.call(t, 'premise'), '新类型不得带 premise');
        assert.ok(!Object.prototype.hasOwnProperty.call(t.policy, 'factorCheckArmExempt'));
        assert.ok(!Object.prototype.hasOwnProperty.call(t.policy, 'tpaCheck'));
        assert.ok(!MM.isMarketMakerBuyType(t.id));
        assert.ok(!MMS.isMmShapeExemptBuyType(t.id));
        assert.ok(!FA.SLAM_NO_COVER_TYPES.includes(t.id));
    }
    assert.strictEqual(R.effectivePointTypeActive(null)[ID], false);
    assert.strictEqual(R.effectivePointTypeActive(null)[BROAD_ID], false);
});
check('A3 assertPointTypesValid 通过；condition 校验通过；resolveGateActivation armed → fpActiveArms=[两臂] / gateUsage.fp=true,bp=true', () => {
    const keys = new FA({}).getFactorKeys();
    assert.doesNotThrow(() => R.assertPointTypesValid(keys));
    for (const t of [T, B]) {
        assert.strictEqual(ce.validateCondition(ce.parseCondition(t.condition), keys).valid, true, t.id);
        const act = GL.resolveGateActivation(t.policy);
        assert.strictEqual(act.fp, 'skip');
        assert.deepStrictEqual(act.fpActiveArms, [ARM_FALL, ARM_ANCHOR]);
        assert.strictEqual(act.af, 'pass');
        assert.strictEqual(act.cheat, 'skip');
        assert.strictEqual(act.bp, 'stuffingOnly');
        assert.strictEqual(GL.gateUsage(act).fp, true);
        assert.strictEqual(GL.gateUsage(act).bp, true);
    }
});

// ─────────── B. condition ───────────
console.log('B. condition 逐字与真值表');
check('B1 strict 14 纯 AND/0 OR；= EPR 去 buyTickBnb>=0.1 与 anchorTickIsBuy==1 + 四卖主子句；常量≡注册表', () => {
    assert.strictEqual(T.condition, COND);
    assert.strictEqual(R.EPR_SELLPOINT_CONDITION, COND);
    assert.strictEqual(T.condition.split(' AND ').length, 14);
    assert.ok(!/\bOR\b/.test(T.condition));
    const epr = R.EARLY_PULLBACK_HOLD_REFINED_CONDITION;
    assert.strictEqual(epr, 'tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 AND upLegNetBnb >= 6 AND waveBuyerStillLongPct >= 65 AND buyTickBnb >= 0.1 AND anchorTickIsBuy == 1');
    const prefix = epr.replace(' AND buyTickBnb >= 0.1 AND anchorTickIsBuy == 1', '');
    assert.strictEqual(COND, prefix + ' AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockTotalBnb >= 0.47 AND curBlockSellBundleDump == 0');
    assert.ok(!COND.includes('buyTickBnb'));
    assert.ok(!COND.includes('anchorTickIsBuy'));
    assert.strictEqual(COND.split(' AND ').length, prefix.split(' AND ').length + 4);
});
check('B2 broad 13 纯 AND/0 OR；= strict 去掉 curBlockSellSharePct <= 99；常量≡注册表；strict ⊂ broad', () => {
    assert.strictEqual(B.condition, BROAD_COND);
    assert.strictEqual(R.EPR_SELLPOINT_BROAD_CONDITION, BROAD_COND);
    assert.strictEqual(B.condition.split(' AND ').length, 13);
    assert.ok(!/\bOR\b/.test(B.condition));
    assert.strictEqual(BROAD_COND, COND.replace(' AND curBlockSellSharePct <= 99', ''));
    assert.ok(!BROAD_COND.includes('curBlockSellSharePct <= 99'));
});
check('B3 两层同文：注册表 strict/broad condition ≡ PACK_DEFINITION P30/P30b leg.condition 逐字', () => {
    const p30 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === ID);
    const p30b = PACK_DEFINITION.buyLegs.find((l) => l.pointType === BROAD_ID);
    assert.ok(p30 && p30b);
    assert.strictEqual(p30.condition, T.condition);
    assert.strictEqual(p30.condition, R.EPR_SELLPOINT_CONDITION);
    assert.strictEqual(p30b.condition, B.condition);
    assert.strictEqual(p30b.condition, R.EPR_SELLPOINT_BROAD_CONDITION);
});
check('B4 strict 真值表：全满足/恰线 true；各边界越界 false；缺键/null fail-closed', () => {
    assert.strictEqual(ce.evaluate(COND, GOOD), true);
    const cases = [
        [{ tokenAgeSec: 44.99 }, false], [{ tokenAgeSec: 1200 }, true], [{ tokenAgeSec: 1200.01 }, false],
        [{ athVsFloorPct: 99.99 }, false],
        [{ maxDrawdownFromPeakPct: 24.99 }, false], [{ maxDrawdownFromPeakPct: 60 }, true], [{ maxDrawdownFromPeakPct: 60.01 }, false],
        [{ mcapFromPeakPct: 19.99 }, false],
        [{ postPeakLowAgeSec: 14.99 }, false],
        [{ reboundFromPostPeakLowPct: 1.99 }, false],
        [{ upLegNetBnb: 5.99 }, false],
        [{ waveBuyerStillLongPct: 64.99 }, false],
        [{ curBlockSellSharePct: 51.79 }, false], [{ curBlockSellSharePct: 51.8 }, true],
        [{ curBlockSellSharePct: 99 }, true], [{ curBlockSellSharePct: 99.01 }, false], [{ curBlockSellSharePct: 100 }, false],
        [{ curBlockTotalBnb: 0.4699 }, false], [{ curBlockTotalBnb: 0.47 }, true],
        [{ curBlockSellBundleDump: 1 }, false], [{ curBlockSellBundleDump: null }, false],
    ];
    for (const [ov, want] of cases) assert.strictEqual(ce.evaluate(COND, { ...GOOD, ...ov }), want, JSON.stringify(ov));
    for (const k of Object.keys(GOOD)) {
        const f = { ...GOOD }; delete f[k];
        assert.strictEqual(ce.evaluate(COND, f), false, `缺键 ${k} 须 false`);
        assert.strictEqual(ce.evaluate(COND, { ...GOOD, [k]: null }), false, `null ${k} 须 false`);
    }
});
check('B5 broad 真值表：sellShare 99.01/100 仍 true（纯卖主块）；其余边界同 strict；缺键 false', () => {
    assert.strictEqual(ce.evaluate(BROAD_COND, GOOD), true);
    assert.strictEqual(ce.evaluate(BROAD_COND, { ...GOOD, curBlockSellSharePct: 99.01 }), true);
    assert.strictEqual(ce.evaluate(BROAD_COND, { ...GOOD, curBlockSellSharePct: 100 }), true);
    assert.strictEqual(ce.evaluate(BROAD_COND, { ...GOOD, curBlockSellSharePct: 51.79 }), false);
    assert.strictEqual(ce.evaluate(BROAD_COND, { ...GOOD, curBlockTotalBnb: 0.4699 }), false);
    assert.strictEqual(ce.evaluate(BROAD_COND, { ...GOOD, curBlockSellBundleDump: 1 }), false);
    const f = { ...GOOD }; delete f.curBlockSellBundleDump;
    assert.strictEqual(ce.evaluate(BROAD_COND, f), false);
});

// ─────────── C. FP 两臂 ───────────
console.log('C. FP 显式激活臂');
check('C1 常量单一来源：fall 阈值 9 / anchor 阈值 0.2；臂函数导出', () => {
    assert.strictEqual(FP.EPR_SELLPOINT_FALL_LEG_STALE_MIN_SEC, 9);
    assert.strictEqual(typeof FP.armEprSellpointFallLegStale, 'function');
    assert.strictEqual(FP.EPR_SELLPOINT_ANCHOR_BUY_THIN_MAX_BNB, 0.2);
    assert.strictEqual(typeof FP.armEprSellpointAnchorBuyThin, 'function');
});
check('C2 fallLegSec 边界：8.99 false / 9 true / 9.01 true / 0 false（有证据零值不拦）/ null·缺键·NaN·Infinity·string fail-open', () => {
    const f = (tf) => FP.armEprSellpointFallLegStale(tf);
    assert.deepStrictEqual(f({ fallLegSec: 8.99 }), { hit: false, fallLegSec: 8.99 });
    assert.deepStrictEqual(f({ fallLegSec: 9 }), { hit: true, fallLegSec: 9 });
    assert.strictEqual(f({ fallLegSec: 9.01 }).hit, true);
    assert.strictEqual(f({ fallLegSec: 0 }).hit, false);
    for (const tf of [{ fallLegSec: null }, {}, { fallLegSec: NaN }, { fallLegSec: Infinity }, { fallLegSec: -Infinity }, { fallLegSec: '9' }, { fallLegSec: '0.55' }, null]) {
        const r = f(tf);
        assert.strictEqual(r.hit, false, `fall fail-open: ${JSON.stringify(tf)}`);
        assert.strictEqual(r.fallLegSec, null);
    }
});
check('C3 anchor15sMaxBuyBnb 边界：0→hit（有证据零值拒）/0.2→hit/0.2001→false/null·缺键·NaN·Infinity·string fail-open', () => {
    const f = (tf) => FP.armEprSellpointAnchorBuyThin(tf);
    assert.deepStrictEqual(f({ anchor15sMaxBuyBnb: 0 }), { hit: true, anchor15sMaxBuyBnb: 0 });
    assert.strictEqual(f({ anchor15sMaxBuyBnb: 0.2 }).hit, true);
    assert.strictEqual(f({ anchor15sMaxBuyBnb: 0.1999 }).hit, true);
    assert.strictEqual(f({ anchor15sMaxBuyBnb: 0.2001 }).hit, false);
    for (const tf of [{ anchor15sMaxBuyBnb: null }, {}, { anchor15sMaxBuyBnb: NaN }, { anchor15sMaxBuyBnb: Infinity }, { anchor15sMaxBuyBnb: -Infinity }, { anchor15sMaxBuyBnb: '0.2' }, { anchor15sMaxBuyBnb: '0' }, null]) {
        const r = f(tf);
        assert.strictEqual(r.hit, false, `anchor fail-open: ${JSON.stringify(tf)}`);
        assert.strictEqual(r.anchor15sMaxBuyBnb, null);
    }
});
check('C4 注册全链：GATE_ARM_CODES 顶部两键单码 / ACTIVATION_ONLY 前两位 / 类别 entry+participation / 键数 106·104', () => {
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_FALL], [ARM_FALL]);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_ANCHOR], [ARM_ANCHOR]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[0], ARM_FALL);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[1], ARM_ANCHOR);
    assert.deepStrictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(0, 2), [ARM_FALL, ARM_ANCHOR]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 106);
    assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 104);
    assert.strictEqual(FP.factorGateCategory(ARM_FALL), 'entry');
    assert.strictEqual(FP.factorGateCategory(ARM_ANCHOR), 'participation');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM_FALL], 'entry');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM_ANCHOR], 'participation');
});
check('C5 门行形状：106 行；两行 id/label/value(string)/line/hit；未传 trendFactors hit=false value 占位', () => {
    const r = FP.evaluateFactorPreBuy(cleanSnap());
    assert.strictEqual(r.gates.length, 106);
    const gFall = rowOf(r, ARM_FALL);
    const gAnchor = rowOf(r, ARM_ANCHOR);
    for (const g of [gFall, gAnchor]) {
        assert.strictEqual(typeof g.value, 'string');
        assert.strictEqual(typeof g.line, 'string');
        assert.strictEqual(g.hit, false);
        assert.ok(g.label && g.label.startsWith('回踩卖点买点帧门·'));
    }
    assert.strictEqual(gFall.label, '回踩卖点买点帧门·下跌腿已持续过久');
    assert.strictEqual(gAnchor.label, '回踩卖点买点帧门·锚前15秒无有效买盘承接');
    assert.ok(gFall.line.includes('fallLegSec >= 9'));
    assert.ok(gAnchor.line.includes('anchor15sMaxBuyBnb <= 0.2'));
    // trendFactors 传入 → hit 反映原始判定
    const r2 = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { fallLegSec: 9, anchor15sMaxBuyBnb: 0 } });
    assert.strictEqual(rowOf(r2, ARM_FALL).hit, true);
    assert.strictEqual(rowOf(r2, ARM_ANCHOR).hit, true);
    assert.ok(rowOf(r2, ARM_FALL).value.includes('9'));
    assert.ok(rowOf(r2, ARM_ANCHOR).value.includes('0'));
});
check('C6 信号页类别镜像与后端逐键一致（含两新臂）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
    const m = js.match(/\/\* FACTOR_GATE_CATEGORY_BY_ID:BEGIN \*\/([\s\S]*?)\/\* FACTOR_GATE_CATEGORY_BY_ID:END \*\//);
    assert.ok(m, '缺 mirror block');
    const expr = m[1].slice(m[1].indexOf('=') + 1).trim().replace(/;$/, '');
    const jsMap = Function(`"use strict"; return (${expr});`)();
    assert.deepStrictEqual(jsMap, { ...FP.FACTOR_GATE_CATEGORY_BY_ID });
    assert.strictEqual(jsMap[ARM_FALL], 'entry');
    assert.strictEqual(jsMap[ARM_ANCHOR], 'participation');
});

// ─────────── D. armed 门行为 ───────────
console.log('D. armed 门行为（allow-only / 三元组 / 不继承 EPR）');
check('D1 fallLegSec=9 命中拒；9.01 拒；8.99 放；fallLegSec=0 放（有证据零值）；门行 hit/activated/blocked 全真；line 含阈值', () => {
    const hit = viaPolicy({ fallLegSec: 9 });
    assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM_FALL, [ARM_FALL]]);
    assert.deepStrictEqual(triple(hit, ARM_FALL), [true, true, true]);
    assert.deepStrictEqual(triple(hit, ARM_ANCHOR), [false, true, false]);
    assert.strictEqual(hit.pass, !hit.gates.some((g) => g.blocked));
    assert.strictEqual(viaPolicy({ fallLegSec: 9.01 }).pass, false);
    assert.strictEqual(viaPolicy({ fallLegSec: 8.99 }).pass, true);
    assert.strictEqual(viaPolicy({ fallLegSec: 0 }).pass, true);
    assert.strictEqual(viaPolicy({ fallLegSec: null }).pass, true);
    assert.strictEqual(viaPolicy({}).pass, true);
});
check('D2 anchor15sMaxBuyBnb=0 被拒（有证据零值）；0.2 拒；0.2001 放；null/缺键 fail-open；reason/arms/三元组正确', () => {
    for (const v of [0, 0.05, 0.2]) {
        const r = viaPolicy({ anchor15sMaxBuyBnb: v });
        assert.deepStrictEqual([r.pass, r.reason, r.arms], [false, ARM_ANCHOR, [ARM_ANCHOR]], `anchor=${v}`);
        assert.deepStrictEqual(triple(r, ARM_ANCHOR), [true, true, true]);
        assert.deepStrictEqual(triple(r, ARM_FALL), [false, true, false]);
        assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked));
    }
    for (const tf of [{ anchor15sMaxBuyBnb: 0.2001 }, { anchor15sMaxBuyBnb: null }, {}, { anchor15sMaxBuyBnb: NaN }]) {
        const r = viaPolicy(tf);
        assert.strictEqual(r.pass, true, JSON.stringify(tf));
        assert.strictEqual(r.reason, null);
        assert.deepStrictEqual(r.arms, []);
    }
});
check('D3 两臂同帧命中 → 链序先 fall（arms=[fall,anchor] 或仅拦 fall）；两臂都过才放行', () => {
    const r = viaPolicy({ fallLegSec: 10, anchor15sMaxBuyBnb: 0.1 });
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, ARM_FALL);
    assert.ok(r.arms.includes(ARM_FALL) && r.arms.includes(ARM_ANCHOR));
    assert.deepStrictEqual(triple(r, ARM_FALL), [true, true, true]);
    assert.deepStrictEqual(triple(r, ARM_ANCHOR), [true, true, true]);
    const ok = viaPolicy({ fallLegSec: 8.9, anchor15sMaxBuyBnb: 0.21 });
    assert.strictEqual(ok.pass, true);
});
check('D4 allow-only：无 armAllow 时两臂不激活（原始 hit 展示不拦）；只 allow fall 时 anchor 不激活；仅 epr_sellpoint / broad policy 激活这两臂', () => {
    // 无 allow：ACTIVATION_ONLY 不进常规臂链
    const raw = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { fallLegSec: 10, anchor15sMaxBuyBnb: 0 } });
    assert.strictEqual(raw.pass, true);
    assert.deepStrictEqual(triple(raw, ARM_FALL), [true, false, false]);
    assert.deepStrictEqual(triple(raw, ARM_ANCHOR), [true, false, false]);
    // 只 allow fall：anchor 不计算/不激活（prune 后无 anchor 行）
    const onlyFall = FP.evaluateFactorPreBuy(cleanSnap(), { armAllow: [ARM_FALL], trendFactors: { fallLegSec: 8, anchor15sMaxBuyBnb: 0 }, pruneInactiveArms: true });
    assert.strictEqual(onlyFall.pass, true);
    assert.ok(!onlyFall.gates.some((g) => g.id === ARM_ANCHOR), 'prune 后非 allow 臂不出行');
    assert.deepStrictEqual(triple(onlyFall, ARM_FALL), [false, true, false]);
    // 注册表激活方恰为新两类型
    const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).some((c) => c === ARM_FALL || c === ARM_ANCHOR)).map((t) => t.id);
    assert.deepStrictEqual(on, [ID, BROAD_ID]);
});
check('D5 armed allow-only 不继承 EPR 5 臂：EPR 5 臂在 epr_sellpoint policy 下不激活不拦', () => {
    // EPR 5 臂原始命中（取 epr_gmgn_crowd_high: gmgnUserPct>=75），epr_sellpoint policy 下不激活
    const r = viaPolicy({ gmgnUserPct: 80, fallLegSec: 8, anchor15sMaxBuyBnb: 0.3 });
    assert.strictEqual(r.pass, true, 'EPR 5 臂不得继承激活');
    assert.ok(!r.gates.some((g) => g.id === 'epr_gmgn_crowd_high'), 'prune 后 EPR 臂不出行');
    // 对照：EPR policy 下仍有 5 臂且本两臂不激活
    const epr = typeOf('early_pullback_hold_refined');
    assert.deepStrictEqual(epr.policy.factorCheckArmActivate, ['epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump']);
    for (const c of epr.policy.factorCheckArmActivate) assert.ok(!POLICY.factorCheckArmActivate.includes(c));
    // EPR policy allow [5 arms] 下本两臂不得激活
    const eprVia = FP.evaluateFactorPreBuy(cleanSnap(), { armAllow: epr.policy.factorCheckArmActivate, trendFactors: { fallLegSec: 10, anchor15sMaxBuyBnb: 0 }, pruneInactiveArms: true });
    assert.strictEqual(eprVia.pass, true);
    assert.ok(!eprVia.gates.some((g) => g.id === ARM_FALL || g.id === ARM_ANCHOR));
});
check('D6 blocked-but-executed=0 不变量（全帧扫描：pass === !blocked-any；blocked ⇒ hit ∧ activated）', () => {
    const frames = [
        { fallLegSec: 0, anchor15sMaxBuyBnb: 0 },
        { fallLegSec: 8.99, anchor15sMaxBuyBnb: 0.2001 },
        { fallLegSec: 9, anchor15sMaxBuyBnb: 0.2001 },
        { fallLegSec: 8.99, anchor15sMaxBuyBnb: 0.2 },
        { fallLegSec: 9, anchor15sMaxBuyBnb: 0 },
        { fallLegSec: null, anchor15sMaxBuyBnb: null },
        {},
    ];
    let blockedSeen = 0;
    for (const tf of frames) {
        const r = viaPolicy(tf);
        assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked), JSON.stringify(tf));
        for (const g of r.gates) {
            if (g.blocked) {
                blockedSeen++;
                assert.strictEqual(g.hit, true);
                assert.strictEqual(g.activated, true);
                assert.strictEqual(r.pass, false);
            }
        }
    }
    assert.ok(blockedSeen >= 4, `应观测 blocked 帧，实得 ${blockedSeen}`);
});

// ─────────── E. 阶梯 / leg / 分类 ───────────
console.log('E. 买腿 / 分类阶梯');
check('E1 P30 P30b 字段：priority30 / first / cards4 / maxExec null / signalGate≡P33 / pointType / 无 premise；priority 30 < P33; 无其它腿抢 30', () => {
    const p30 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === ID);
    const p30b = PACK_DEFINITION.buyLegs.find((l) => l.pointType === BROAD_ID);
    const p33 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === 'early_pullback_hold_refined' && l.buyPhase === 'first');
    assert.ok(p30 && p30b && p33);
    for (const [leg, typeId] of [[p30, ID], [p30b, BROAD_ID]]) {
        assert.strictEqual(leg.action, 'buy');
        assert.strictEqual(leg.priority, 30);
        assert.strictEqual(leg.pointType, typeId);
        assert.strictEqual(leg.buyPhase, 'first');
        assert.strictEqual(leg.cards, 4);
        assert.strictEqual(leg.maxExecutions, null);
        assert.deepStrictEqual(leg.signalGate, p33.signalGate);
        assert.deepStrictEqual(leg.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 30 });
        assert.ok(!Object.prototype.hasOwnProperty.call(leg, 'premise'));
    }
    assert.strictEqual(p30.priority < p33.priority, true);
    const prios = PACK_DEFINITION.buyLegs.map((l) => l.priority);
    assert.strictEqual(prios.filter((p) => p === 30).length, 2);
});
check('E2 分类首匹配顺序：同帧 strict+broad+EPR 同时成立 → 认领 epr_sellpoint；仅 broad 成立（sellShare 99.5）→ epr_sellpoint_broad；再其次 EPR', () => {
    const frame = { ...GOOD, buyTickBnb: 0.2, anchorTickIsBuy: 1 };
    const allOn = Object.fromEntries(R.POINT_TYPES.map((t) => [t.id, true]));
    const r1 = R.classifyPointType(frame, allOn);
    assert.strictEqual(r1.type, ID);
    assert.deepStrictEqual(r1.policy, POLICY);
    // broad only（sellShare=99.5 不满足 strict，满足 broad 与 EPR；allOn 下同帧 strict 先不中，broad 排在 EPR 前）
    const r2 = R.classifyPointType({ ...frame, curBlockSellSharePct: 99.5 }, allOn);
    assert.strictEqual(r2.type, BROAD_ID);
    assert.deepStrictEqual(r2.policy, POLICY);
    // strict/broad 停用 → EPR 认领（anchor 条件满足）
    const onlyEpr = { early_pullback_hold_refined: true, normal: true };
    const r3 = R.classifyPointType(frame, onlyEpr);
    assert.strictEqual(r3.type, 'early_pullback_hold_refined');
    // strict 激活但条件不中、broad 激活且条件中 → broad
    const broadOn = { epr_sellpoint: true, epr_sellpoint_broad: true, normal: true };
    const r4 = R.classifyPointType({ ...frame, curBlockSellSharePct: 99.5 }, broadOn);
    assert.strictEqual(r4.type, BROAD_ID);
    // 条件均不中 → normal（全表仅两新类型 + normal 激活；curBlockTotalBnb 0.46 不满足两条触发条件）
    const r5Table = Object.fromEntries(R.POINT_TYPES.map((t) => [t.id, t.id === ID || t.id === BROAD_ID || t.id === 'normal']));
    const r5 = R.classifyPointType({ ...frame, curBlockTotalBnb: 0.46 }, r5Table);
    assert.strictEqual(r5.type, 'normal');
});

// ─────────── F. 临时包 parity ───────────
console.log('F. 临时包 parity（PACK_DEFINITION）');
check('F1 PACK_DEFINITION：22 买/40 卖；前 20 买腿优先级序不变，末位追加 P30/P30b；sellLegs 40 不变；modules 不变；validatePack/validateLegs 过', () => {
    assert.strictEqual(ENTRY_NAME, 'trading-standard-v1');
    assert.strictEqual(PACK_DEFINITION.buyLegs.length, 22);
    assert.strictEqual(PACK_DEFINITION.sellLegs.length, 40);
    assert.deepStrictEqual(PACK_DEFINITION.buyLegs.map((l) => l.priority), [20, 22, 23, 26, 27, 29, 31, 32, 21, 24, 25, 33, 34, 28, 35, 36, 37, 38, 39, 40, 30, 30]);
    assert.strictEqual(PACK_DEFINITION.buyLegs[20].pointType, ID);
    assert.strictEqual(PACK_DEFINITION.buyLegs[21].pointType, BROAD_ID);
    assert.deepStrictEqual(PACK_DEFINITION.modules, { factorCheck: 'v1', cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', pointType: 'v1' });
    assert.strictEqual(validatePack(PACK_DEFINITION).valid, true, JSON.stringify(validatePack(PACK_DEFINITION).errors));
    assert.strictEqual(validateLegs('buy', PACK_DEFINITION.buyLegs).valid, true, JSON.stringify(validateLegs('buy', PACK_DEFINITION.buyLegs).errors));
    assert.strictEqual(validateLegs('sell', PACK_DEFINITION.sellLegs).valid, true);
    // 全腿 condition 合法（FA 键集）
    const keys = new FA({}).getFactorKeys();
    for (const leg of PACK_DEFINITION.buyLegs) {
        assert.strictEqual(ce.validateCondition(ce.parseCondition(leg.condition), keys).valid, true, `P${leg.priority}/${leg.pointType}`);
    }
});
check('F2 前 20 买腿/40 卖腿相对基线 v183 零改（结构反证：无新 pointType 绑定的旧腿未污染；卖腿不含 epr_sellpoint）', () => {
    for (const leg of PACK_DEFINITION.buyLegs.slice(0, 20)) {
        assert.ok(leg.pointType !== ID && leg.pointType !== BROAD_ID, `旧买腿 index 不应绑定新类型: ${leg.pointType}`);
    }
    assert.ok(PACK_DEFINITION.sellLegs.every((l) => !(l.condition || '').includes(ID) && !(l.condition || '').includes(BROAD_ID)));
    // 两新类型不入做市类型清单（MM 派生的卖腿零影响）
    for (const l of PACK_DEFINITION.sellLegs) {
        assert.ok(!(l.condition || '').includes(`boughtByPointType == '${ID}'`));
        assert.ok(!(l.condition || '').includes(`boughtByPointType == '${BROAD_ID}'`));
    }
});
check('F3 age 子句与 EPR 逐字同区间 [45,1200]（preFilter 并集不变）', () => {
    const rEpr = ConditionEvaluator.extractBuyRangeFromCondition(R.EARLY_PULLBACK_HOLD_REFINED_CONDITION);
    const rStrict = ConditionEvaluator.extractBuyRangeFromCondition(T.condition);
    const rBroad = ConditionEvaluator.extractBuyRangeFromCondition(B.condition);
    assert.deepStrictEqual(rStrict, rEpr);
    assert.deepStrictEqual(rBroad, rEpr);
});

// ─────────── G. UI / 短名 / 模板 ───────────
console.log('G. UI 短名 / 模板 / 镜像');
check('G1 experiment_token_returns.js 短名：回踩卖点 / 回踩宽版；28 键一一对应；≤4 全角宽且无拉丁、唯一', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_token_returns.js'), 'utf8');
    assert.ok(/epr_sellpoint:\s*'回踩卖点'/.test(js));
    assert.ok(/epr_sellpoint_broad:\s*'回踩宽版'/.test(js));
    const block = js.slice(js.indexOf('const POINT_TYPE_SHORT = {'), js.indexOf('};', js.indexOf('const POINT_TYPE_SHORT = {')));
    const keys = [...block.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*):\s*'/gm)].map((x) => x[1]);
    const names = [...block.matchAll(/^\s*[A-Za-z_][A-Za-z0-9_]*:\s*'([^']+)'/gm)].map((x) => x[1]);
    assert.strictEqual(keys.length, 28, `短名表 28 键，实得 ${keys.length}`);
    assert.deepStrictEqual(keys.sort(), R.POINT_TYPES.map((t) => t.id).sort());
    assert.strictEqual(new Set(names).size, names.length);
    const fwOf = (s) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e7f ? 1 : 0.55), 0);
    assert.ok(names.every((s) => fwOf(s) <= 4 && !/[A-Za-z]/.test(s)), '短名须 ≤4 全角宽且无拉丁');
});
check('G2 模板版本 bump：experiment_token_returns.html ?v=6.25 / experiment_signals.html ?v=523', () => {
    const h1 = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_token_returns.html'), 'utf8');
    const h2 = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
    assert.ok(h1.includes('experiment_token_returns.js?v=6.25'));
    assert.ok(!h1.includes('experiment_token_returns.js?v=6.24'));
    assert.ok(h2.includes('experiment_signals.js?v=523'));
    assert.ok(!h2.includes('experiment_signals.js?v=522'));
});

console.log(`\n_test_epr_sellpoint: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
