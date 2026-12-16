#!/usr/bin/env node
'use strict';
// T339 持续上涨臂·市场过热新币过多臂 market_newborn_hot（FP96 / PT185）零 DB 零网络单测
// 判据 = FA 既有键 marketNewbornCount1h >= 98（过去 60 分钟全市场新出生代币数；无新 FA 键）
// 激活面 = 持续上涨 / 聪明钱持续上涨 / 疑似弱庄三个类型（同一份 STEADY_TREND_CLIMB_POLICY，家族同进同出）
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
const ARM = 'market_newborn_hot';
const K = 'marketNewbornCount1h';
const STEADY_ID = 'steady_trend_climb';
const SMART_ID = 'smart_money_trend_climb';
const WEAK_ID = 'suspected_weak_zhuang';
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const pol = (id) => R.POINT_TYPES.find((t) => t.id === id).policy;
const engineOpts = (policy) => {
    const a = GL.resolveGateActivation(policy);
    const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
    if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
    return o;
};
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const arm = FP.armMarketNewbornHot;

console.log('A. 臂纯函数 / FA 键口径');
check('A1 真值表：98 恰线命中；97.99 不命中；>98 命中；缺键 / null / NaN / 字符串 / ±Infinity fail-open 且读数 null；0 有证据零值保留', () => {
    assert.deepStrictEqual(arm({ [K]: 98 }), { hit: true, marketNewbornCount1h: 98 });
    assert.strictEqual(arm({ [K]: 97.99 }).hit, false);
    assert.strictEqual(arm({ [K]: 105 }).hit, true);
    assert.strictEqual(arm({ [K]: 326 }).hit, true);
    for (const bad of [null, undefined, NaN, '98', Infinity, -Infinity, true, {}]) {
        const r = arm({ [K]: bad });
        assert.strictEqual(r.hit, false, `bad=${String(bad)}`);
        assert.strictEqual(r.marketNewbornCount1h, null, `bad=${String(bad)}`);
    }
    for (const tf of [null, undefined, {}, { [K]: null }]) {
        const r = arm(tf);
        assert.strictEqual(r.hit, false);
        assert.strictEqual(r.marketNewbornCount1h, null);
    }
    assert.deepStrictEqual(arm({ [K]: 0 }), { hit: false, marketNewbornCount1h: 0 }, '0 有证据零值保留');
});
check('A2 探针含既有键 marketNewbornCount1h（零新增 FA 键）', () => {
    const fa = new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, { info() {}, warn() {}, error() {}, debug() {} });
    assert.ok(fa.getFactorKeys().has(K));
});

console.log('B. 版本与注册 / 激活面 / 门层分派');
check('B1 版本 FP96 / PT185；常量 98；注册：显式激活臂集末位、门码 [本臂]、门码末位、门码总数 67、类别=活跃度流动性', () => {
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP96');
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT185');
    assert.strictEqual(FP.MARKET_NEWBORN_HOT_MIN_COUNT, 98);
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
    assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].pop(), ARM);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 67);
    assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).pop(), ARM);
    assert.strictEqual(FP.factorGateCategory(ARM), 'liquidity');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'liquidity');
});
check('B2 激活面：持续上涨 / 聪明钱持续上涨 / 疑似弱庄三类型（稳态清单 16 条末位=本臂）；其余类型不激活', () => {
    const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
    assert.deepStrictEqual(on.sort(), [SMART_ID, STEADY_ID, WEAK_ID].sort());
    for (const id of [STEADY_ID, SMART_ID, WEAK_ID]) {
        const list = pol(id).factorCheckArmActivate;
        assert.strictEqual(list.length, 16, `${id} 16 条`);
        assert.strictEqual(list[list.length - 1], ARM, `${id} 末位`);
    }
    assert.deepStrictEqual(pol(SMART_ID), pol(STEADY_ID), '聪明钱 policy ≡ steady');
    assert.deepStrictEqual(pol(WEAK_ID), pol(STEADY_ID), '弱庄 policy ≡ steady');
    for (const t of R.POINT_TYPES) {
        if ([STEADY_ID, SMART_ID, WEAK_ID].includes(t.id)) continue;
        assert.ok(!(((t.policy || {}).factorCheckArmActivate) || []).includes(ARM), `${t.id} 不得激活`);
    }
});
check('B3 真门层分派：steady 真 policy + 98 → 拒 reason=market_newborn_hot、三元组 [true,true,true]；97 / null / 缺键放行', () => {
    const p = pol(STEADY_ID);
    const hit = viaReg(p, { [K]: 98 });
    assert.strictEqual(hit.pass, false);
    assert.strictEqual(hit.reason, ARM);
    assert.deepStrictEqual(triple(hit), [true, true, true]);
    assert.ok(hit.arms.includes(ARM));
    for (const tf of [{ [K]: 97 }, { [K]: 97.99 }, { [K]: null }, {}, { [K]: '120' }]) {
        const r = viaReg(p, tf);
        assert.deepStrictEqual([r.pass, r.reason], [true, null], `tf=${JSON.stringify(tf)}`);
        assert.deepStrictEqual(triple(r), [false, true, false], `tf=${JSON.stringify(tf)} 行三元组`);
    }
});
check('B4 三类型共享同一 policy 结论：同一 120 帧三个类型都拒且 reason=本臂', () => {
    for (const id of [STEADY_ID, SMART_ID, WEAK_ID]) {
        const r = viaReg(pol(id), { [K]: 120 });
        assert.deepStrictEqual([r.pass, r.reason], [false, ARM], id);
        assert.deepStrictEqual(triple(r), [true, true, true], id);
    }
});
check('B5 链序：本臂末位；与 rise_leg_too_short 同命中时领拒因=更前的 rise_leg_too_short，但本臂仍 hit+activated+blocked', () => {
    const r = viaReg(pol(STEADY_ID), { [K]: 120, riseLegSec: 24, riseLegAmplPct: 16, riseLegStartVsFirstPct: 5 });
    assert.deepStrictEqual([r.pass, r.reason], [false, 'rise_leg_too_short']);
    assert.deepStrictEqual(triple(r, 'rise_leg_too_short'), [true, true, true]);
    assert.deepStrictEqual(triple(r), [true, true, true]);
});
check('B6 门行 label / value / line / category；键缺席值显示 — 且不命中', () => {
    const r = viaReg(pol(STEADY_ID), { [K]: 120 });
    const g = row(r);
    assert.strictEqual(g.label, '活跃度流动性·市场过热新币过多');
    assert.ok(g.value.includes('120'), g.value);
    assert.ok(g.line.includes('marketNewbornCount1h >= 98'), g.line);
    assert.strictEqual(g.category, 'liquidity');
    const miss = viaReg(pol(STEADY_ID), {});
    const gm = row(miss);
    assert.ok(gm.value.includes('—'), gm.value);
    assert.strictEqual(gm.hit, false);
});

console.log('C. 源码锁 / 页面镜像');
check('C1 factor-pre-buy-check 版本行 / 常量 / 臂函数 / 类别 / 门码 / 激活集 / 门行 / onlyHits / buildFactorGates / 导出', () => {
    const fp = read('src/market-analysis/factor-pre-buy-check.js');
    assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP96';") && fp.includes('T339 持续上涨臂·市场过热新币过多臂 market_newborn_hot'));
    assert.ok(fp.includes('const MARKET_NEWBORN_HOT_MIN_COUNT = 98;'));
    assert.ok(fp.includes('function armMarketNewbornHot(tf)'));
    assert.ok(fp.includes("id: 'market_newborn_hot', label: '活跃度流动性·市场过热新币过多',"));
    assert.ok(fp.includes("market_newborn_hot: 'liquidity'") && fp.includes("market_newborn_hot: ['market_newborn_hot']"));
    assert.ok(fp.includes("'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot']);"));
    assert.ok(fp.includes('...mmEarlyLowExactSellCode, ...marketNewbornHotCode];'));
    assert.ok(fp.includes('mmEarlyLowExactSell, marketNewbornHot, holderTrendLoss,'));
    assert.ok(fp.includes('MARKET_NEWBORN_HOT_MIN_COUNT, armMarketNewbornHot,'));
});
check('C2 注册表 PT185 + steady policy 末位含本臂（家族三类型同进同出）', () => {
    const rsrc = read('src/market-analysis/point-type-router.js');
    assert.ok(/const POINT_TYPE_VERSION = 'PT185';/.test(rsrc) && /PT185=2026-12-16 T339/.test(rsrc));
    assert.ok(rsrc.includes("'mm_holder_stall',\n    // T339 持续上涨臂·市场过热新币过多"));
    assert.ok(rsrc.includes("'market_newborn_hot',\n    // 注：T313 续二十一 续 steady_big_order"));
});
check('C3 信号页镜像类别 + 模板脚本版本 ≥471', () => {
    const js = read('src/web/static/js/experiment_signals.js');
    assert.ok(/market_newborn_hot:\s*'liquidity'/.test(js));
    const html = read('src/web/templates/experiment_signals.html');
    const m = html.match(/experiment_signals\.js\?v=(\d+)/);
    assert.ok(m && Number(m[1]) >= 471, `v=${m && m[1]}`);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
