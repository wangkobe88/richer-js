#!/usr/bin/env node
'use strict';
/**
 * P-20261223-0157-epr-abs-mcap-from-peak-high 单测（零 DB 零网络）：
 *   epr_absorption 新增显式激活臂 epr_abs_mcap_from_peak_high = mcapFromPeakPct >= 40（拒；null/非有限 fail-open）
 *   覆盖：注册表/版本（PT321/FP174/SPT8）、policy 追加、trigger 不变两层同文、臂边界（39.99/40/40.01/0/null）、
 *   注册全链（GATE_ARM_CODES/ACTIVATION_ONLY/category/门行 106/前端 mirror）、armed 门行为与不变量、
 *   P30<P33/临时包 21买40卖 validatePack、模板版本。
 *
 * 用法：node test/_test_epr_absorption_arms.cjs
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
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
const { PACK_DEFINITION, ENTRY_NAME } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
const { validatePack, validateLegs } = require(path.join(ROOT, 'src', 'web', 'services', 'StrategyLibraryService.js'));

const ID = 'epr_absorption';
const ARM = 'epr_abs_mcap_from_peak_high';
const ARM_FALL = 'epr_abs_fall_stale';
const COND = 'tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 AND upLegNetBnb >= 6 AND waveBuyerStillLongPct >= 65 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0';
const POLICY = {
    factorCheckArms: 'skip',
    factorCheckArmActivate: [ARM_FALL, ARM],
    actFront: 'pass',
    cheatCheck: 'skip',
    buyPoint: 'stuffingOnly',
};

let pass = 0, fail = 0;
function check(name, fn) {
    try { fn(); pass++; console.log('  ✓', name); }
    catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ce = new ConditionEvaluator();
const T = R.POINT_TYPES.find((t) => t.id === ID);
const cleanSnap = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
const viaPolicy = (tf) => FP.evaluateFactorPreBuy(cleanSnap(), { armAllow: GL.resolveGateActivation(POLICY).fpActiveArms, trendFactors: tf, pruneInactiveArms: true });
const rowOf = (r, id) => { const g = r.gates.find((x) => x.id === id); assert.ok(g, `缺门行 ${id}`); return g; };
const triple = (r, id) => { const g = rowOf(r, id); return [g.hit, g.activated, g.blocked]; };

console.log('A. 注册表 / version / policy');
check('A1 PT321 / FP174 / SPT8；27 类型；epr_absorption 位置 index 23 不变', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT321');
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP174');
    assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
    assert.strictEqual(R.POINT_TYPES.length, 27);
    assert.strictEqual(R.POINT_TYPES.findIndex((t) => t.id === ID), 23);
});
check('A2 policy 原 [fall] 追加为 [fall, peak]；active:false；label/condition 不变；非 MM 类型', () => {
    assert.strictEqual(T.active, false);
    assert.deepStrictEqual(T.policy, POLICY);
    assert.deepStrictEqual(T.policy.factorCheckArmActivate, [ARM_FALL, ARM]);
    assert.strictEqual(T.condition, COND);
    assert.strictEqual(T.condition, R.EPR_ABSORPTION_CONDITION);
    assert.ok(!MM.isMarketMakerBuyType(ID));
    assert.ok(!Object.prototype.hasOwnProperty.call(T, 'premise'));
});
check('A3 仅 epr_absorption 激活本臂；assertPointTypesValid 过；resolveGateActivation fpActiveArms=[fall,peak]', () => {
    const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
    assert.deepStrictEqual(on, [ID]);
    const keys = new FA({}).getFactorKeys();
    assert.doesNotThrow(() => R.assertPointTypesValid(keys));
    assert.strictEqual(ce.validateCondition(ce.parseCondition(T.condition), keys).valid, true);
    const act = GL.resolveGateActivation(T.policy);
    assert.strictEqual(act.fp, 'skip');
    assert.deepStrictEqual(act.fpActiveArms, [ARM_FALL, ARM]);
    assert.strictEqual(GL.gateUsage(act).fp, true);
});

console.log('B. condition 两层同文 / 触发不变');
check('B1 14 纯 AND / 0 OR；P30 leg condition 逐字 ≡ 注册表 ≡ 导出常量', () => {
    assert.strictEqual(T.condition.split(' AND ').length, 14);
    assert.ok(!/\bOR\b/.test(T.condition));
    const p30 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === ID);
    assert.ok(p30);
    assert.strictEqual(p30.condition, T.condition);
    assert.strictEqual(p30.condition, R.EPR_ABSORPTION_CONDITION);
});
check('B2 临时包 21 买/40 卖；PACK 腿 seq 不变；validatePack / validateLegs 过；modules 不变', () => {
    assert.strictEqual(ENTRY_NAME, 'trading-standard-v1');
    assert.strictEqual(PACK_DEFINITION.buyLegs.length, 21);
    assert.strictEqual(PACK_DEFINITION.sellLegs.length, 40);
    assert.deepStrictEqual(PACK_DEFINITION.buyLegs.map((l) => l.priority), [20, 22, 23, 26, 27, 29, 31, 32, 21, 24, 25, 33, 34, 28, 35, 36, 37, 38, 39, 40, 30]);
    assert.deepStrictEqual(PACK_DEFINITION.modules, { factorCheck: 'v1', cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', pointType: 'v1' });
    assert.strictEqual(validatePack(PACK_DEFINITION).valid, true, JSON.stringify(validatePack(PACK_DEFINITION).errors));
    assert.strictEqual(validateLegs('buy', PACK_DEFINITION.buyLegs).valid, true, JSON.stringify(validateLegs('buy', PACK_DEFINITION.buyLegs).errors));
    assert.strictEqual(validateLegs('sell', PACK_DEFINITION.sellLegs).valid, true);
    const p30 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === ID);
    assert.strictEqual(p30.priority, 30);
    assert.strictEqual(p30.buyPhase, 'first');
    assert.strictEqual(p30.cards, 4);
    assert.strictEqual(p30.maxExecutions, null);
    const p33 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === 'early_pullback_hold_refined' && l.buyPhase === 'first');
    assert.deepStrictEqual(p30.signalGate, p33.signalGate);
    assert.ok(p30.priority < p33.priority);
});

console.log('C. 臂函数边界 / 0/null 语义');
check('C1 常量 40 与臂函数导出；无新 FA 键（mcapFromPeakPct 既有）', () => {
    assert.strictEqual(FP.EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT, 40);
    assert.strictEqual(typeof FP.armEprAbsMcapFromPeakHigh, 'function');
    const keys = new FA({}).getFactorKeys();
    assert.ok(keys.has('mcapFromPeakPct'));
});
check('C2 边界：39.99 false / 40 true / 40.01 true / 0 false（创新高有证据零值放行）', () => {
    const f = (tf) => FP.armEprAbsMcapFromPeakHigh(tf);
    assert.deepStrictEqual(f({ mcapFromPeakPct: 39.99 }), { hit: false, mcapFromPeakPct: 39.99 });
    assert.deepStrictEqual(f({ mcapFromPeakPct: 40 }), { hit: true, mcapFromPeakPct: 40 });
    assert.strictEqual(f({ mcapFromPeakPct: 40.01 }).hit, true);
    assert.strictEqual(f({ mcapFromPeakPct: 0 }).hit, false);
    assert.strictEqual(f({ mcapFromPeakPct: 0.0001 }).hit, false);
});
check('C3 null / 缺键 / NaN / Infinity / 字符串 fail-open（hit=false, mcapFromPeakPct=null）', () => {
    const f = (tf) => FP.armEprAbsMcapFromPeakHigh(tf);
    for (const tf of [{ mcapFromPeakPct: null }, {}, { mcapFromPeakPct: NaN }, { mcapFromPeakPct: Infinity }, { mcapFromPeakPct: -Infinity }, { mcapFromPeakPct: '40' }, { mcapFromPeakPct: '0' }, null, undefined]) {
        const r = f(tf);
        assert.strictEqual(r.hit, false, JSON.stringify(tf));
        assert.strictEqual(r.mcapFromPeakPct, null, JSON.stringify(tf));
    }
});

console.log('D. 注册全链 / 镜像 / 门行计数');
check('D1 GATE_ARM_CODES 首键=ARM 单码·次键=fall；ACTIVATION_ONLY 首位；size 104 / keys 106；category entry', () => {
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[0], ARM);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[1], ARM_FALL);
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][0], ARM);
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][1], ARM_FALL);
    assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 104);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 106);
    assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
});
check('D2 门行 106 行；ARM 行 label/line/hit/value 形状；40/39.99 判定；fall 行仍在', () => {
    const r = FP.evaluateFactorPreBuy(cleanSnap());
    assert.strictEqual(r.gates.length, 106);
    const g = rowOf(r, ARM);
    assert.strictEqual(g.label, '回踩承接买点帧门·距峰值回撤过深');
    assert.strictEqual(g.category, 'entry');
    assert.strictEqual(g.hit, false);
    assert.strictEqual(typeof g.value, 'string');
    assert.ok(g.line.includes('mcapFromPeakPct >= 40'));
    const r40 = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { mcapFromPeakPct: 40 } });
    assert.strictEqual(rowOf(r40, ARM).hit, true);
    assert.ok(rowOf(r40, ARM).value.includes('40'));
    const r3999 = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { mcapFromPeakPct: 39.99 } });
    assert.strictEqual(rowOf(r3999, ARM).hit, false);
    assert.ok(rowOf(r, ARM_FALL));
});
check('D3 前端 mirror 与后端 FACTOR_GATE_CATEGORY_BY_ID 逐键一致（含新臂 entry）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
    const m = js.match(/\/\* FACTOR_GATE_CATEGORY_BY_ID:BEGIN \*\/([\s\S]*?)\/\* FACTOR_GATE_CATEGORY_BY_ID:END \*\//);
    assert.ok(m);
    const expr = m[1].slice(m[1].indexOf('=') + 1).trim().replace(/;$/, '');
    const jsMap = Function(`"use strict"; return (${expr});`)();
    assert.deepStrictEqual(jsMap, { ...FP.FACTOR_GATE_CATEGORY_BY_ID });
    assert.strictEqual(jsMap[ARM], 'entry');
});
check('D4 源码接线锁：版本行 / 常量 / 臂函数 / evalArm / onlyHits push / buildFactorGates 行 / 导出 / router policy', () => {
    const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP174';"));
    assert.ok(fp.includes('const EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT = 40;'));
    assert.ok(fp.includes('function armEprAbsMcapFromPeakHigh(tf)'));
    assert.ok(fp.includes(`evalArm('${ARM}', () => armEprAbsMcapFromPeakHigh(opts.trendFactors || null))`));
    assert.ok(fp.includes('if (eprAbsMcapFromPeakHighCode.length) onlyHits.push(...eprAbsMcapFromPeakHighCode);'));
    assert.ok(fp.includes(`id: '${ARM}'`));
    assert.ok(fp.includes('EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT, armEprAbsMcapFromPeakHigh,'));
    const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT321';"));
    assert.ok(rsrc.includes(`factorCheckArmActivate: ['${ARM_FALL}', '${ARM}'],`));
});

console.log('E. armed 门行为 / 不变量');
check('E1 policy 下 39.99/0/null 放行；40/40.01 拒 reason=ARM arms=[ARM]；门行三元组全真；line 阈值', () => {
    for (const tf of [{ mcapFromPeakPct: 39.99 }, { mcapFromPeakPct: 0 }, { mcapFromPeakPct: null }, {}]) {
        const r = viaPolicy(tf);
        assert.strictEqual(r.pass, true, JSON.stringify(tf));
        assert.strictEqual(r.reason, null);
        assert.deepStrictEqual(r.arms, []);
    }
    const hit = viaPolicy({ mcapFromPeakPct: 40 });
    assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
    assert.deepStrictEqual(triple(hit, ARM), [true, true, true]);
    assert.strictEqual(viaPolicy({ mcapFromPeakPct: 40.01 }).pass, false);
});
check('E2 allow-only：无 armAllow 时原始 hit 只展示不拦；其它类型不激活本臂', () => {
    const raw = FP.evaluateFactorPreBuy(cleanSnap(), { trendFactors: { mcapFromPeakPct: 45 } });
    assert.strictEqual(raw.pass, true);
    assert.deepStrictEqual(triple(raw, ARM), [true, false, false]);
    const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
    assert.deepStrictEqual(on, [ID]);
});
check('E3 blocked-but-executed=0 不变量（含两臂同帧）：pass === !blocked-any；blocked ⇒ hit ∧ activated', () => {
    const frames = [
        { mcapFromPeakPct: 0 }, { mcapFromPeakPct: 39.99 }, { mcapFromPeakPct: 40 }, { mcapFromPeakPct: 40.01 },
        { mcapFromPeakPct: null }, { mcapFromPeakPct: NaN }, {}, { fallLegSec: 9 }, { fallLegSec: 9, mcapFromPeakPct: 40 },
    ];
    let blocked = 0;
    for (const tf of frames) {
        const r = viaPolicy(tf);
        assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked), JSON.stringify(tf));
        for (const g of r.gates) {
            if (g.blocked) {
                blocked++;
                assert.strictEqual(g.hit, true);
                assert.strictEqual(g.activated, true);
                assert.strictEqual(r.pass, false);
            }
        }
    }
    assert.ok(blocked >= 4, `blocked 帧 ${blocked}`);
});

console.log('F. 模板 / 短名');
check('F1 短名 27 键不变（回踩承接）；experiment_signals.html ?v=524；experiment_token_returns.html ?v=6.25', () => {
    const rjs = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_token_returns.js'), 'utf8');
    assert.ok(/epr_absorption:\s*'回踩承接'/.test(rjs));
    const h1 = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_token_returns.html'), 'utf8');
    const h2 = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
    assert.ok(h1.includes('experiment_token_returns.js?v=6.25'));
    assert.ok(h2.includes('experiment_signals.js?v=524'));
    assert.ok(!h2.includes('experiment_signals.js?v=523'));
});

console.log(`\n_test_epr_absorption_arms: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
