#!/usr/bin/env node
/**
 * 单测：卖出点位类型注册表（SPT1）——零 DB 零网络。
 *
 *   A 注册表形状（四类阶梯 / normal 末位 / policy 值域 / 阈值与旧链同源）
 *   B 分类真值表（前两类并集 ≡ 旧链管辖「pp≥min ∨ curVs≥almost」——逐位等价的前提；阈值
 *     参数化；快照键；实验级停用=回落后续类型）
 *   C 实验级激活覆盖（T242 对应物：脏覆盖 throw）
 *   D 启动防线 assertSellPointTypesValid
 *   E 源码锁（纯模块无 Date.now）
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const R = require('../src/market-analysis/sell-point-type-router');
const Legacy = require('../src/trading-engine/core/factor-sell-filter');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator'); // module.exports = 类本身

let pass = 0;
let fail = 0;
function ok(cond, name) {
    if (cond) { pass++; } else { fail++; console.error(`❌ ${name}`); }
}
function throws(fn, re, name) {
    try {
        fn();
        fail++;
        console.error(`❌ ${name}（未抛）`);
    } catch (e) {
        if (re.test(e.message)) { pass++; } else { fail++; console.error(`❌ ${name}（报错不匹配: ${e.message}）`); }
    }
}
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// ── A. 注册表形状 ────────────────────────────────────────────────────────────
console.log('A. 注册表形状');
{
    const T = R.SELL_POINT_TYPES;
    ok(R.SELL_POINT_TYPE_VERSION === 'SPT1', 'A1 版本常量 SPT1');
    ok(T.map((t) => t.id).join(',') === 'big_profit,above_launch,break_even_near_launch,normal', 'A2 四类阶梯顺序（首匹配）');
    ok(T[T.length - 1].id === 'normal' && T[T.length - 1].condition === null, 'A3 normal 兜底末位且无判据');
    ok(T.every((t) => t.active === true), 'A4 全类型 active 布尔且初版全激活');
    const byId = Object.fromEntries(T.map((t) => [t.id, t]));
    ok(Object.keys(byId.big_profit.policy).length === 0 && Object.keys(byId.above_launch.policy).length === 0,
        'A5 大幅盈利/已拉离发行价 = 全门激活（policy 空）');
    const skip3 = (p) => Object.keys(p).sort().join(',') === 'famousHold,machineHold,smartHold'
        && Object.values(p).every((v) => v === 'skip');
    ok(skip3(byId.break_even_near_launch.policy) && skip3(byId.normal.policy),
        'A6 刚回本/浮亏 = 不激活 famous·聪明钱·机器三门（低位回涨/泵失衡默认拦仍激活）');
    ok(Object.keys(R.SELL_POLICY_VALUE_DOMAIN).sort().join(',') === 'famousHold,machineHold,pumpArmHold,recoveryHold,smartHold'
        && Object.values(R.SELL_POLICY_VALUE_DOMAIN).every((v) => v.length === 1 && v[0] === 'skip'),
        'A7 policy 值域白名单=五门、仅 skip');
    ok(R.SELL_POINT_TYPE_DEFAULT_THRESHOLDS.minProfitPct === Legacy.FACTOR_SELL_FILTER_DEFAULTS.minProfitPct
        && R.SELL_POINT_TYPE_DEFAULT_THRESHOLDS.almostLaunchPct === Legacy.FACTOR_SELL_FILTER_DEFAULTS.almostLaunchPct,
        'A8 判据阈值缺省与 factorSellFilter.famousHold 管辖线同值（分类线=管辖线，单一真相源）');
    ok(R.sellPointTypeConditionText(byId.big_profit) === 'profitPercent >= 50'
        && R.sellPointTypeConditionText(byId.above_launch) === 'currentVsLaunchPct >= 10'
        && R.sellPointTypeConditionText(byId.break_even_near_launch) === 'profitPercent >= 0'
        && R.sellPointTypeConditionText(byId.normal) === null,
        'A9 判据文本（缺省阈值版）');
    const th = { minProfitPct: 100, almostLaunchPct: 0 };
    ok(R.sellPointTypeConditionText(byId.big_profit, th) === 'profitPercent >= 100'
        && R.sellPointTypeConditionText(byId.above_launch, th) === 'currentVsLaunchPct >= 0',
        'A10 判据文本阈值参数化');
}

// ── B. 分类真值表 ────────────────────────────────────────────────────────────
console.log('B. 分类真值表');
{
    const pps = [undefined, null, NaN, -30, -0.01, 0, 0.01, 20, 49.9, 50, 50.01, 92.8];
    const curs = [undefined, null, NaN, 5, 9.9, 10, 10.01, 71];
    let frames = 0;
    let allTypeOk = true;
    let allUnionOk = true;
    let allSnapOk = true;
    let allVerOk = true;
    for (const pp of pps) {
        for (const cur of curs) {
            const f = {};
            if (pp !== undefined) f.profitPercent = pp;
            if (cur !== undefined) f.currentVsLaunchPct = cur;
            frames++;
            const c = R.classifySellPointType(f);
            const expected = (isNum(pp) && pp >= 50) ? 'big_profit'
                : (isNum(cur) && cur >= 10) ? 'above_launch'
                    : (isNum(pp) && pp >= 0) ? 'break_even_near_launch' : 'normal';
            if (c.type !== expected) allTypeOk = false;
            // 前两类并集 ≡ 旧链管辖（factor-sell-filter ppGoverned ∨ curVsGoverned 的判定式）
            const legacyGoverned = (isNum(pp) && pp >= 50) || (isNum(cur) && cur >= 10);
            if ((c.type === 'big_profit' || c.type === 'above_launch') !== legacyGoverned) allUnionOk = false;
            const snap = c.snapshot || {};
            const snapOk = c.type === 'big_profit' ? Object.keys(snap).every((k) => k === 'profitPercent') && (pp === undefined || snap.profitPercent === pp)
                : c.type === 'above_launch' ? Object.keys(snap).every((k) => k === 'currentVsLaunchPct') && (cur === undefined || snap.currentVsLaunchPct === cur)
                    : c.type === 'break_even_near_launch' ? Object.keys(snap).every((k) => k === 'profitPercent') && snap.profitPercent === pp
                        : Object.keys(snap).length === 0;
            if (!snapOk) allSnapOk = false;
            if (c.version !== 'SPT1' || c.label !== R.SELL_POINT_TYPES.find((t) => t.id === c.type).label) allVerOk = false;
        }
    }
    ok(allTypeOk, `B1 分类真值表（${frames} 帧：pp×curVs 含 null/NaN/边界 50·49.9·10·9.9·0）`);
    ok(allUnionOk, `B2 前两类并集 ≡ 旧链管辖「pp≥50 ∨ curVs≥10」（${frames} 帧——逐位等价的前提）`);
    ok(allSnapOk, 'B3 快照只含判据引用键且值=因子表原值');
    ok(allVerOk, 'B4 分类产物带版本与注册表名称');

    const cNull = R.classifySellPointType(null);
    ok(cNull.type === 'normal' && !('thresholds' in cNull), 'B5 因子表 null → normal（null 比较=假，ConditionEvaluator 同向）；缺省阈值不带 thresholds 键');
    ok(R.classifySellPointType(undefined).type === 'normal', 'B6 因子表 undefined → normal');
    ok(R.classifySellPointType({ profitPercent: 'abc' }).type === 'normal', 'B7 非数值因子 → normal（比较不成立）');

    const th = { minProfitPct: 100, almostLaunchPct: 0 };
    const c80 = R.classifySellPointType({ profitPercent: 80 }, { thresholds: th });
    ok(c80.type === 'break_even_near_launch' && c80.thresholds.minProfitPct === 100 && c80.thresholds.almostLaunchPct === 0,
        'B8 阈值参数生效：minProfitPct=100 时 pp=80 不算大幅盈利；非缺省阈值随产物附带');
    ok(R.classifySellPointType({ profitPercent: 80, currentVsLaunchPct: 0.5 }, { thresholds: th }).type === 'above_launch',
        'B9 阈值参数生效：almostLaunchPct=0 时 curVs=0.5 即已拉离');

    const lever = R.classifySellPointType({ profitPercent: 60, currentVsLaunchPct: 5 },
        { activeById: R.effectiveSellPointTypeActive({ big_profit: false }) });
    ok(lever.type === 'break_even_near_launch' && lever.policy.famousHold === 'skip',
        'B10 实验级停用 big_profit：pp=60 回落刚回本类型（policy 跳过 famous 门）——停用类型=门控杠杆非纯留痕');
    const allOn = R.effectiveSellPointTypeActive(null);
    ok(R.classifySellPointType({ profitPercent: 60 }, { activeById: allOn }).type === 'big_profit',
        'B11 有效激活表（全激活）≡ 注册表缺省');
}

// ── C. 实验级激活覆盖 ────────────────────────────────────────────────────────
console.log('C. 实验级激活覆盖');
{
    ok(R.resolveSellPointTypeOverride(undefined) === null && R.resolveSellPointTypeOverride(null) === null, 'C1 无覆盖段 → null');
    throws(() => R.resolveSellPointTypeOverride([]), /须为对象/, 'C2 数组 → throw');
    throws(() => R.resolveSellPointTypeOverride('x'), /须为对象/, 'C3 字符串 → throw');
    throws(() => R.resolveSellPointTypeOverride({ foo: 1 }), /未知键 foo/, 'C4 未知顶层键 → throw');
    throws(() => R.resolveSellPointTypeOverride({}), /须为对象/, 'C5 缺 active → throw');
    throws(() => R.resolveSellPointTypeOverride({ active: [] }), /须为对象/, 'C6 active 非对象 → throw');
    throws(() => R.resolveSellPointTypeOverride({ active: {} }), /为空/, 'C7 空覆盖 → throw');
    throws(() => R.resolveSellPointTypeOverride({ active: { nope: true } }), /未知类型 "nope"/, 'C8 未知类型 id → throw');
    throws(() => R.resolveSellPointTypeOverride({ active: { big_profit: 1 } }), /须为布尔/, 'C9 非布尔 → throw');
    throws(() => R.resolveSellPointTypeOverride({ active: { normal: false } }), /normal 兜底类型不可停用/, 'C10 停用 normal → throw');
    const ov = R.resolveSellPointTypeOverride({ active: { big_profit: false } });
    ok(ov && ov.big_profit === false, 'C11 合法覆盖原样返回');
    const eff = R.effectiveSellPointTypeActive(ov);
    ok(R.SELL_POINT_TYPES.every((t) => typeof eff[t.id] === 'boolean') && eff.big_profit === false
        && eff.above_launch === true && eff.break_even_near_launch === true && eff.normal === true,
        'C12 有效激活表=注册表每类型恰一键，覆盖优先');
    const effDefault = R.effectiveSellPointTypeActive(null);
    ok(R.SELL_POINT_TYPES.every((t) => effDefault[t.id] === true), 'C13 无覆盖=注册表缺省全激活');
}

// ── D. 启动防线 ──────────────────────────────────────────────────────────────
console.log('D. 启动防线 assertSellPointTypesValid');
{
    const faKeys = new FourMemeFactorAggregator({}).getFactorKeys();
    let threw = null;
    try { R.assertSellPointTypesValid(faKeys); } catch (e) { threw = e; }
    ok(threw === null, `D1 FA 真键集全过（${faKeys.size} 键）${threw ? '：' + threw.message : ''}`);
    threw = null;
    try { R.assertSellPointTypesValid(new Set(['tokenAgeSec'])); } catch (e) { threw = e; }
    ok(threw !== null && /condition 非法/.test(threw.message), 'D2 未知因子 → throw 拒启');
    threw = null;
    try { R.assertSellPointTypesValid(new Set(['profitPercent'])); } catch (e) { threw = e; }
    ok(threw !== null && /condition 非法/.test(threw.message), 'D3 缺 currentVsLaunchPct 键 → throw');
    // 注册表内容篡改反证（改完即还原——注册表是模块级可变对象）
    const t0 = R.SELL_POINT_TYPES[0];
    const savedPolicy = t0.policy;
    const savedActive = t0.active;
    try {
        t0.policy = { nope: 'skip' };
        threw = null;
        try { R.assertSellPointTypesValid(faKeys); } catch (e) { threw = e; }
        ok(threw !== null && /未知维度 nope/.test(threw.message), 'D4 policy 未知维度 → throw');
        t0.policy = { famousHold: 'off' };
        threw = null;
        try { R.assertSellPointTypesValid(faKeys); } catch (e) { threw = e; }
        ok(threw !== null && /非法值 "off"/.test(threw.message), 'D5 policy 值域外 → throw');
        t0.policy = savedPolicy;
        t0.active = 1;
        threw = null;
        try { R.assertSellPointTypesValid(faKeys); } catch (e) { threw = e; }
        ok(threw !== null && /缺 active 布尔字段/.test(threw.message), 'D6 active 非布尔 → throw');
    } finally {
        t0.policy = savedPolicy;
        t0.active = savedActive;
    }
    let okAfter = true;
    try { R.assertSellPointTypesValid(faKeys); } catch (e) { okAfter = false; }
    ok(okAfter, 'D7 还原后重新通过（篡改反证不留痕）');
}

// ── E. 源码锁 ────────────────────────────────────────────────────────────────
console.log('E. 源码锁');
{
    const src = fs.readFileSync(path.join(__dirname, '..', 'src/market-analysis/sell-point-type-router.js'), 'utf8');
    ok(!/Date\.now\s*\(/.test(src), 'E1 纯模块无 Date.now（回测 as-of 由上游因子表透传）');
    ok(/module\.exports = \{[\s\S]*classifySellPointType[\s\S]*assertSellPointTypesValid[\s\S]*resolveSellPointTypeOverride[\s\S]*effectiveSellPointTypeActive[\s\S]*\};/.test(src),
        'E2 导出面齐全（引擎/克隆脚本/web 路由消费点）');
}

console.log(`\n卖出点位类型注册表单测：${pass} 通过, ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
