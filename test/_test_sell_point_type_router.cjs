#!/usr/bin/env node
/**
 * 单测：卖出点位类型注册表（SPT2=按市值五档，T261；SPT3=加做市币首档，2026-12-04；SPT4=做市币首档认两个做市买入类型，
 * T313 2026-12-10 做市识别两版并存）——零 DB 零网络。
 *
 *   A 注册表（五档阶梯 / normal 末位 / policy 分档门控 / 线常量 / 美元备注）
 *   B 分类真值表（线的边界值；marketCap 不可得 → 兜底；快照只含 marketCap；备注随产物）
 *   C 实验级激活覆盖（T242 对应物：脏覆盖 throw；停用类型回落后续类型=门控杠杆）
 *   D 启动防线 assertSellPointTypesValid
 *   E 源码锁
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const R = require('../src/market-analysis/sell-point-type-router');
const SGL = require('../src/trading-engine/core/sell-gate-layer');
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
const T = () => Object.fromEntries(R.SELL_POINT_TYPES.map((t) => [t.id, t]));
const PRESENCE = ['famousHold', 'smartHold', 'machineHold'];

// ── A. 注册表形状 ────────────────────────────────────────────────────────────
console.log('A. 注册表形状');
{
    const types = R.SELL_POINT_TYPES;
    const byId = T();
    ok(R.SELL_POINT_TYPE_VERSION === 'SPT6', 'A1 版本常量 SPT6（SPT6=极高市值档 marketCap>=40 三在场门 skip，2026-12-15 用户裁定；SPT5=做市币止损档认三个做市买入类型）');
    ok(types.map((t) => t.id).join(',') === 'market_maker_loss,mega_cap,ultra_cap,high_cap,mid_cap,low_cap,normal', 'A2 阶梯顺序（首匹配：做市币→极高≥40→超高≥27→高→中等→低→地板兜底；SPT3 做市币档前置；SPT6 极高档排超高档前）');
    ok(types[types.length - 1].id === 'normal' && types[types.length - 1].condition === null, 'A3 normal 兜底末位且无判据');
    ok(types.every((t) => t.active === true), 'A4 全类型 active 布尔且初版全激活');
    // T265 续（SG2）：超高 / 高市值 policy 只多一个对象维度 strongDowntrend（第六门「强下跌趋势」的强度线）——
    // 在场门仍全激活（无任何 'skip'）
    ok(Object.keys(byId.ultra_cap.policy).join(',') === 'strongDowntrend' && Object.keys(byId.high_cap.policy).join(',') === 'strongDowntrend'
        && byId.ultra_cap.policy.strongDowntrend === R.STRONG_DOWNTREND_LINES.ultra_cap
        && byId.high_cap.policy.strongDowntrend === R.STRONG_DOWNTREND_LINES.high_cap,
        'A5 超高 / 高市值 = 在场门全激活（famous+聪明钱+机器在场门都拦，无 skip）+ 强下跌趋势线');
    // SPT6（2026-12-15 用户裁定「如果市值过了 40 BNB，不因为 famous 等阻挡卖出，因为价格已经足够高了」）
    ok(byId.mega_cap.condition() === "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_low_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'late_pit_shakeout_reclaim') AND marketCap >= 40 AND tokenAgeAtMcap40Sec <= 180"
        && R.MEGA_CAP_FIRST_REACH_MAX_AGE_SEC === 180
        && byId.mega_cap.label === '极高市值（价格已经足够高）'
        && PRESENCE.every((k) => byId.mega_cap.policy[k] === 'skip')
        && byId.mega_cap.policy.strongDowntrend === R.STRONG_DOWNTREND_LINES.mega_cap
        && R.STRONG_DOWNTREND_LINES.mega_cap.minLegSec === 30 && R.STRONG_DOWNTREND_LINES.mega_cap.minDepthPct === 30
        && !('recoveryHold' in byId.mega_cap.policy),
        'A5c ★SPT6 极高市值（≥40 BNB ∧ 首达 40 时票龄 ≤180 秒〔SPT6 续二〕）：三个在场门不激活（skip）+ 强下跌趋势线沿用超高档 30s·30%；低位回涨门照旧（未列=激活）');
    ok(R.STRONG_DOWNTREND_LINES.ultra_cap.minLegSec === 30 && R.STRONG_DOWNTREND_LINES.ultra_cap.minDepthPct === 30
        && R.STRONG_DOWNTREND_LINES.high_cap.minLegSec === 30 && R.STRONG_DOWNTREND_LINES.high_cap.minDepthPct === 20
        && R.STRONG_DOWNTREND_LINES.mid_cap.minLegSec === 15 && R.STRONG_DOWNTREND_LINES.mid_cap.minDepthPct === 15
        && R.STRONG_DOWNTREND_LINES.mid_cap.blockIfUptrend === true
        && !('blockIfUptrend' in R.STRONG_DOWNTREND_LINES.ultra_cap) && !('blockIfUptrend' in R.STRONG_DOWNTREND_LINES.high_cap)
        && !('blockIfUptrend' in R.STRONG_DOWNTREND_LINES.mega_cap)
        && ['low_cap', 'normal'].every((id) => !('strongDowntrend' in byId[id].policy))
        && !('low_cap' in R.STRONG_DOWNTREND_LINES) && !('normal' in R.STRONG_DOWNTREND_LINES),
        'A5b 强下跌趋势线：极高 / 超高市值 30s·30%、高市值 30s·20%（T265 续，待调初值）；中等市值 15s·15% + blockIfUptrend（T265 续二）；低 / 地板不设=门不激活（要的是快）');
    const skip = (p, keys) => Object.keys(p).sort().join(',') === keys.slice().sort().join(',')
        && Object.values(p).every((v) => v === 'skip');
    ok(Object.keys(byId.mid_cap.policy).sort().join(',') === 'machineHold,smartHold,strongDowntrend'
        && byId.mid_cap.policy.smartHold === 'skip' && byId.mid_cap.policy.machineHold === 'skip'
        && byId.mid_cap.policy.strongDowntrend === R.STRONG_DOWNTREND_LINES.mid_cap
        && !('activityHold' in byId.mid_cap.policy),
        'A6 中等市值 = 不激活 聪明钱 / 机器（famous 在场照拦——用户裁定「中等市值只被 famous 临近买入 block」）+ 强下跌线 15s·15%（第八门缺省关闭、未列——T265 续三）');
    ok(skip(byId.low_cap.policy, PRESENCE) && skip(byId.normal.policy, PRESENCE),
        'A7 低市值 / 地板市值 = 不激活 famous / 聪明钱 / 机器三门');
    ok(skip(byId.market_maker_loss.policy, PRESENCE),
        'A7b SPT3 做市币 = 不激活 famous / 聪明钱 / 机器三门（做市币冲内盘，破位/止损卖出不受大户在场门拦）');
    ok(byId.low_cap.policy !== byId.normal.policy, 'A8 低 / 地板 policy 是各自独立对象（防改一处连带）');
    ok(types.every((t) => !('recoveryHold' in t.policy)),
        'A9 低位回涨门五档全保留（用户裁定——不出现在任何档的 skip 里）');
    ok(Object.keys(R.SELL_POLICY_VALUE_DOMAIN).sort().join(',') === 'famousHold,machineHold,recoveryHold,smartHold,spikeExempt,stallQuietHold'
        && Object.values(R.SELL_POLICY_VALUE_DOMAIN).every((v) => v.length === 1 && v[0] === 'skip'),
        'A10 policy 开关维度白名单=四门 + 第七门 stallQuietHold + T269 spikeExempt、仅 skip（对象维度 strongDowntrend / stallQuietHold / activityHold 参数由 validatePolicyDims 单独校验）');
    ok(R.SELL_CAP_LINES.megaCapBnb === 40
        && R.SELL_CAP_LINES.ultraCapBnb === 27 && R.SELL_CAP_LINES.highCapBnb === 13.4
        && R.SELL_CAP_LINES.midCapBnb === 8.1 && R.SELL_CAP_LINES.lowCapBnb === 6,
        'A11 市值线（BNB）= 40（SPT6 极高，2026-12-15 用户裁定）/ 27 / 13.4 / 8.1 / 6（2026-11-29 用户裁定）');
    ok(R.SELL_CAP_USD_PER_BNB === 745, 'A12 美元备注换算率 745（T84 换算率；只作备注）');
    ok(R.sellCapUsdNote(40) === '$29.8K' && R.sellCapUsdNote(27) === '$20.1K' && R.sellCapUsdNote(13.4) === '$10K'
        && R.sellCapUsdNote(8.1) === '$6K' && R.sellCapUsdNote(6) === '$4.5K',
        'A13 美元备注：40→$29.8K · 27→$20.1K · 13.4→$10K · 8.1→$6K · 6→$4.5K');
    ok(R.sellPointTypeConditionText(byId.mega_cap) === "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_low_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'late_pit_shakeout_reclaim') AND marketCap >= 40 AND tokenAgeAtMcap40Sec <= 180"
        && R.sellPointTypeConditionText(byId.ultra_cap) === 'marketCap >= 27'
        && R.sellPointTypeConditionText(byId.high_cap) === 'marketCap >= 13.4'
        && R.sellPointTypeConditionText(byId.mid_cap) === 'marketCap >= 8.1'
        && R.sellPointTypeConditionText(byId.low_cap) === 'marketCap >= 6'
        && R.sellPointTypeConditionText(byId.normal) === null
        && R.sellPointTypeConditionText(byId.market_maker_loss) === "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_low_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'late_pit_shakeout_reclaim') AND profitPercent <= -25",
        'A14 判据文本=FA marketCap（BNB 市值）——用户裁定「因子表达式使用 BNB 市值」；做市币止损档=买入点位类型 ∈ 四个做市类型（SPT5，T319 续二 落地 + T363 后段做市）∧ 亏损≥25%');
    ok(types.every((t) => typeof t.note === 'string')
        && ['mega_cap', 'ultra_cap', 'high_cap', 'mid_cap', 'low_cap', 'normal'].every((id) => byId[id].note.includes('BNB') && byId[id].note.includes('≈ $')),
        'A15 每档带美元备注（含 BNB 与 ≈ $ 两段）——用户裁定「备注中补充一下美元市值」；SPT3 做市币档无市值备注（判据=买入点位类型）');
    const labels = types.map((t) => t.label).join('|');
    ok(['极高市值', '超高市值', '高市值', '中等市值', '低市值', '地板市值'].every((w) => labels.includes(w)),
        `A16 名称用用户口径：${labels}`);
    // 分档门控总表（policy → 门激活集），与用户裁定的矩阵逐格对锁
    const act = (id) => SGL.resolveSellGateActivation(byId[id].policy);
    const on = (a, k) => a[k] === 'active';
    ok(['ultra_cap', 'high_cap'].every((id) => PRESENCE.every((k) => on(act(id), k))),
        'A17 超高 / 高：famous · 聪明钱 · 机器 三门全激活');
    ok(PRESENCE.every((k) => !on(act('mega_cap'), k)),
        'A17b ★SPT6 极高市值（≥40 BNB）：famous · 聪明钱 · 机器 三门全不激活（价格已足够高，不因在场门阻挡卖出）');
    ok(on(act('mid_cap'), 'famousHold') && !on(act('mid_cap'), 'smartHold') && !on(act('mid_cap'), 'machineHold'),
        'A18 中等：只激活 famous');
    ok(['low_cap', 'normal', 'mega_cap'].every((id) => PRESENCE.every((k) => !on(act(id), k))),
        'A19 低 / 地板 / 极高（SPT6）：在场门全不激活');
    ok(PRESENCE.every((k) => !on(act('market_maker_loss'), k)),
        'A19b SPT3 做市币：在场门（famous/聪明钱/机器）全不激活——破位/止损卖出不因大户在场被拦');
    ok(types.every((t) => on(act(t.id), 'recoveryHold')),
        'A20 五档的低位回涨门恒激活');
    // ── T265 续二：中等市值强度线 / 低·地板不设线 / 第七门缺省激活 ──
    ok(['ultra_cap', 'high_cap', 'mid_cap'].every((id) => on(act(id), 'strongDowntrend')) && ['low_cap', 'normal'].every((id) => !on(act(id), 'strongDowntrend')),
        'A21 ★ 强下跌趋势门激活集：超高 / 高 / 中等 激活；低 / 地板 未设线=不激活（下跌止损 A/B/F 在低·地板市值不过滤）');
    ok(types.every((t) => !on(act(t.id), 'stallQuietHold')) && types.every((t) => !('stallQuietHold' in t.policy)),
        'A22 ★ 第七门「低活跃度断流过滤」缺省全类型关闭（对象维度缺席=不激活，与 strongDowntrend 同款——A/B 否证：集合窗 filter −1.24pt / extend −0.78pt；显式写参数才启用）');
    ok(R.STALL_QUIET_HOLD_MODES.join(',') === 'filter,extend'
        && R.STALL_QUIET_HOLD_DEFAULTS.lowActBnb30s === 0.49 && R.STALL_QUIET_HOLD_DEFAULTS.maxDrawdownPct === 3
        && R.STALL_QUIET_HOLD_DEFAULTS.mode === 'filter' && R.STALL_QUIET_HOLD_DEFAULTS.extendIdleSec === 120
        && Object.isFrozen(R.STALL_QUIET_HOLD_DEFAULTS),
        'A23 第七门缺省参数：买入点位前 30s 成交 <0.49 BNB（=买入侧 activity_mid 线）∧ 距买入后峰值回撤 ≤3% = 价格基本未跌；filter；extend 需断流 ≥120s');
    ok(R.effectivePolicyObject(byId.normal.policy, 'stallQuietHold', R.STALL_QUIET_HOLD_DEFAULTS).mode === 'filter'
        && R.effectivePolicyObject({ stallQuietHold: { mode: 'extend' } }, 'stallQuietHold', R.STALL_QUIET_HOLD_DEFAULTS).extendIdleSec === 120
        && R.effectivePolicyObject({ stallQuietHold: { mode: 'extend' } }, 'stallQuietHold', R.STALL_QUIET_HOLD_DEFAULTS).lowActBnb30s === 0.49
        && R.effectivePolicyObject({ stallQuietHold: 'skip' }, 'stallQuietHold', R.STALL_QUIET_HOLD_DEFAULTS) === 'skip'
        && R.effectivePolicyObject({}, 'strongDowntrend', null) === null,
        'A24 effectivePolicyObject：未列=缺省；列了缺键补缺省；skip 原样；无缺省的对象维度缺席=null（门不激活）');
    // ── T265 续三：第八门「活跃度尚在不小亏离场」（用户裁定「活跃度失去了，卖了也对；活跃度尚在则不应该接受小亏离场」）──
    ok(types.every((t) => !on(act(t.id), 'activityHold')) && types.every((t) => !('activityHold' in t.policy)),
        'A22b ★ 第八门「活跃度尚在不小亏离场」缺省全类型关闭（对象维度缺席=不激活——续三引擎 A/B 否证：只开中等市值 −0.14pt〔变好 0 / 变差 4〕、全类型 −0.43pt〔9 / 35〕；显式写参数才启用）');
    ok(R.ACTIVITY_HOLD_DEFAULTS.minActBnb30s === 0.49 && R.ACTIVITY_HOLD_DEFAULTS.maxLossPct === 10 && Object.isFrozen(R.ACTIVITY_HOLD_DEFAULTS)
        && R.ACTIVITY_HOLD_DEFAULTS.minActBnb30s === R.STALL_QUIET_HOLD_DEFAULTS.lowActBnb30s && SGL.ACTIVITY_HOLD_DEFAULTS === R.ACTIVITY_HOLD_DEFAULTS,
        'A23b 第八门缺省参数：卖出评估时刻近 30s 成交 ≥0.49 BNB=活跃度尚在（与第七门 / 买入侧 activity_mid 同一把尺）∧ 浮盈在 (−10%, 0)=小亏；门层与路由同一常量对象');
}

// ── B. 分类真值表 ────────────────────────────────────────────────────────────
console.log('B. 分类真值表');
{
    // SPT6 续二：mega_cap 还要求 tokenAgeAtMcap40Sec <= 180（FA 键：首达 40 BNB 市值时 token 年龄秒数）
    // SPT6 续三：mega_cap 只认做市系买入票（marketMakerBuyTypeCondition）——其它买入类型落 ultra_cap 原规则
    const MM_BPTS = ['market_maker_rhythm_pit', 'market_maker_low_pit', 'market_maker_regular_pit', 'mm_early_confirm'];
    const expectedOf = (cap, age, bpt) => (isNum(cap) && cap >= 40 && MM_BPTS.includes(bpt) && isNum(age) && age <= 180) ? 'mega_cap'
        : (isNum(cap) && cap >= 27) ? 'ultra_cap'
        : (isNum(cap) && cap >= 13.4) ? 'high_cap'
            : (isNum(cap) && cap >= 8.1) ? 'mid_cap'
                : (isNum(cap) && cap >= 6) ? 'low_cap' : 'normal';
    const caps = [undefined, null, NaN, 0, -1, 5.99, 6, 6.01, 7.5, 8.099, 8.1, 8.11, 10, 13.39, 13.4, 13.41, 20, 26.99, 27, 27.01, 39.99, 40, 40.01, 55, 100];
    const secs = [undefined, null, NaN, 0, 10, 180, 180.01, 1000, -5];
    const bpts = [undefined, ...MM_BPTS, 'high_hold_retail', 'steady_trend_climb'];
    let allOk = true; let frames = 0; let bad = null;
    for (const cap of caps) for (const sec of secs) for (const bpt of bpts) {
        const f = {}; if (cap !== undefined) f.marketCap = cap; if (sec !== undefined) f.tokenAgeAtMcap40Sec = sec; if (bpt !== undefined) f.boughtByPointType = bpt;
        frames++;
        const c = R.classifySellPointType(f);
        if (c.type !== expectedOf(cap, sec, bpt) || c.version !== 'SPT6' || c.label !== T()[c.type].label
            || c.policy !== T()[c.type].policy || c.note !== T()[c.type].note) { allOk = false; bad = cap + '/' + sec + '/' + bpt; break; }
    }
    ok(allOk, `B1 分类真值表 ${frames} 帧（市值 25 档 × 首达 9 值 × 买入类型 6 种：含 null / NaN / 0 / 负数与各线两侧；mega_cap 只认做市系买入票）${bad !== null ? '：cap/sec/bpt=' + bad : ''}`);
    const at = (cap) => R.classifySellPointType({ marketCap: cap }).type;
    const atS = (cap, age, bpt = 'market_maker_regular_pit') => R.classifySellPointType({ marketCap: cap, tokenAgeAtMcap40Sec: age, boughtByPointType: bpt }).type;
    ok(at(5.99) === 'normal' && at(6) === 'low_cap' && at(8.099) === 'low_cap' && at(8.1) === 'mid_cap'
        && at(13.39) === 'mid_cap' && at(13.4) === 'high_cap' && at(26.99) === 'high_cap' && at(27) === 'ultra_cap'
        && at(39.99) === 'ultra_cap' && at(40) === 'ultra_cap'
        && atS(40, 0) === 'mega_cap' && atS(40, 180) === 'mega_cap' && atS(40, 180.01) === 'ultra_cap'
        && atS(40, 1000) === 'ultra_cap' && atS(40, null) === 'ultra_cap' && atS(39.99, 10) === 'ultra_cap'
        && atS(40.01, 179.9) === 'mega_cap'
        && atS(40, 10, 'high_hold_retail') === 'ultra_cap' && atS(40, 10, 'steady_trend_climb') === 'ultra_cap'
        && atS(40, 10, 'market_maker_rhythm_pit') === 'mega_cap' && atS(40, 10, 'mm_early_confirm') === 'mega_cap',
        'B2 五条线边界（线值归上一档 >=）+ SPT6 续二首达票龄 180 秒子句 + 续三做市买入类型约束：做市系 ∧ 市值≥40 ∧ 首达票龄≤180 → mega_cap（恰线 180 归 mega_cap）；180.01 / 键缺席 / null / 票龄超窗 / 市值<40 / 非做市买入类型（高点站住、持续上涨 等）→ 回落 ultra_cap 原规则');
    ok(at(0) === 'normal' && R.classifySellPointType({}).type === 'normal'
        && R.classifySellPointType(null).type === 'normal' && R.classifySellPointType(undefined).type === 'normal'
        && R.classifySellPointType({ marketCap: 'abc' }).type === 'normal',
        'B3 市值不可得（0 / 缺键 / 因子表 null / 非数值）→ 地板兜底，不受在场门拦');
    const c = R.classifySellPointType({ marketCap: 12.3, profitPercent: 5, currentVsLaunchPct: 80 });
    ok(Object.keys(c.snapshot).length === 1 && c.snapshot.marketCap === 12.3, 'B4 快照只含判据引用键 marketCap（值=因子表原值）');
    ok(Object.keys(R.classifySellPointType({ marketCap: 3 }).snapshot).length === 0, 'B5 兜底档快照为空');
    ok(c.note === T().mid_cap.note && typeof c.note === 'string', 'B6 美元备注随分类产物返回（落 metadata.sellPointType.note）');
    ok(!('thresholds' in c), 'B7 分类产物不再带 thresholds（线=注册表常量，不读实验配置）');
    ok(R.classifySellPointType({ profitPercent: 500, currentVsLaunchPct: 900 }).type === 'normal',
        'B8 浮盈 / 现价较发行价不再参与分类（SPT1 口径已取代——只看市值）');
    ok(R.classifySellPointType({ marketCap: 12 }, { activeById: R.effectiveSellPointTypeActive(null) }).type === 'mid_cap',
        'B9 有效激活表（全激活）≡ 注册表缺省');
    // ── SPT3 做市币止损档（boughtByPointType==market_maker_rhythm_pit ∧ profitPercent≤-25 → 首匹配，与市值无关）──
    const mm = R.classifySellPointType({ boughtByPointType: 'market_maker_rhythm_pit', profitPercent: -30, marketCap: 10 });
    ok(mm.type === 'market_maker_loss' && mm.policy.famousHold === 'skip' && mm.policy.smartHold === 'skip' && mm.policy.machineHold === 'skip',
        'B10 SPT3 做市币止损：boughtByPointType==market_maker_rhythm_pit ∧ 亏损≥25% 首匹配（市值 10 本会落 mid_cap）；policy 在场门全 skip');
    ok(R.classifySellPointType({ boughtByPointType: 'market_maker_rhythm_pit', profitPercent: -30, marketCap: 100 }).type === 'market_maker_loss',
        'B11 SPT3 做市币止损：市值 100 也仍归做市币（与市值无关）');
    ok(R.classifySellPointType({ boughtByPointType: 'steady_trend_climb', profitPercent: -30, marketCap: 10 }).type === 'mid_cap'
        && R.classifySellPointType({ marketCap: 10 }).type === 'mid_cap'
        && R.classifySellPointType({ boughtByPointType: null, profitPercent: -30, marketCap: 10 }).type === 'mid_cap'
        && R.classifySellPointType({ boughtByPointType: 'market_maker_rhythm_pit', profitPercent: -30, marketCap: null }).type === 'market_maker_loss'
        && R.classifySellPointType({ boughtByPointType: 'market_maker_rhythm_pit', profitPercent: -24.99, marketCap: 10 }).type === 'mid_cap'
        && R.classifySellPointType({ boughtByPointType: 'market_maker_rhythm_pit', profitPercent: -25, marketCap: 10 }).type === 'market_maker_loss',
        'B12 SPT3 其它买入类型 / 无 boughtByPointType / null → 回落市值档；做市币止损即便 marketCap 缺失也归做市币；亏损 <25%（洗盘）→ 回落市值档（护赢家）；恰线 -25 归做市币');
    ok(Object.keys(mm.snapshot).join(',') === 'boughtByPointType,profitPercent', 'B13 SPT3 做市币快照含判据引用键 boughtByPointType + drawdownFromHighestSinceLastBuy');
    // ── SPT4（T313 做市识别两版并存）：「强势做市币」market_maker_rhythm_pit 与「普通做市币」market_maker_regular_pit 同等对待 ──
    {
        const NEW = 'market_maker_regular_pit';
        const frames = [];
        for (const bpt of ['market_maker_rhythm_pit', 'market_maker_low_pit', NEW, 'mm_early_confirm']) for (const pp of [-40, -25, -24.99, -10, 0, 12, null, NaN]) for (const cap of [null, undefined, 3, 5.99, 6, 8, 13, 27, 100, NaN]) frames.push([bpt, pp, cap]);
        let bad = null;
        for (const [bpt, pp, cap] of frames) {
            const a = R.classifySellPointType({ boughtByPointType: bpt, profitPercent: pp, marketCap: cap });
            const b = R.classifySellPointType({ boughtByPointType: NEW, profitPercent: pp, marketCap: cap });
            // 两版做市类型在每一帧上：类型 / policy / 版本 / 备注完全相同（只换买入类型 id）
            if (JSON.stringify({ ...a, snapshot: {} }) !== JSON.stringify({ ...b, snapshot: {} })) { bad = bpt + ' ' + pp + ' ' + cap; break; }
            const wantMM = typeof pp === 'number' && Number.isFinite(pp) && pp <= -25;
            if (wantMM ? a.type !== 'market_maker_loss' : a.type === 'market_maker_loss') { bad = '落档 ' + bpt + ' ' + pp + ' ' + cap + ' → ' + a.type; break; }
            if (a.type === 'market_maker_loss' && a.snapshot.boughtByPointType !== bpt) { bad = '做市币止损档快照 boughtByPointType 未如实回传 ' + bpt; break; } // 回落市值档的产物快照只带 marketCap
        }
        ok(bad === null, `B14 ★SPT5 三个做市买入类型逐帧等价：${frames.length} 帧（三版 × 盈亏 8 档 × 市值 10 档）——亏损≥25% 归做市币止损、否则回落市值档；两版的分类产物（除快照里的买入类型 id）逐位相同${bad ? '｜bad=' + bad : ''}`);
        const nm = R.classifySellPointType({ boughtByPointType: NEW, profitPercent: -30, marketCap: 10 });
        ok(nm.type === 'market_maker_loss' && JSON.stringify(nm.policy) === JSON.stringify(mm.policy),
            'B15 ★SPT4 普通做市币深亏：归做市币止损档、policy（在场门全不激活）与强势做市币相同');
        ok(R.classifySellPointType({ boughtByPointType: 'steady_trend_climb', profitPercent: -30, marketCap: 10 }).type === 'mid_cap',
            'B16 ★非做市买入类型深亏仍回落市值档（SPT5 只认做市类型清单，不扩到别的类型）');
        const em = R.classifySellPointType({ boughtByPointType: 'mm_early_confirm', profitPercent: -25, marketCap: 10 });
        ok(em.type === 'market_maker_loss' && JSON.stringify(em.policy) === JSON.stringify(mm.policy),
            'B17 ★SPT5 早买待确认深亏：归做市币止损档、policy（在场门全不激活）与两版做市币相同');
    }
}

// ── C. 实验级激活覆盖 ────────────────────────────────────────────────────────
console.log('C. 实验级激活覆盖');
{
    ok(R.resolveSellPointTypeOverride(undefined) === null && R.resolveSellPointTypeOverride(null) === null, 'C1 无覆盖段 → null');
    throws(() => R.resolveSellPointTypeOverride([]), /须为对象/, 'C2 数组 → throw');
    throws(() => R.resolveSellPointTypeOverride({ foo: 1 }), /未知键 foo/, 'C3 未知顶层键 → throw');
    throws(() => R.resolveSellPointTypeOverride({ active: {} }), /为空/, 'C4 空覆盖 → throw');
    throws(() => R.resolveSellPointTypeOverride({ active: { nope: true } }), /未知类型 "nope"/, 'C5 未知类型 id → throw');
    throws(() => R.resolveSellPointTypeOverride({ active: { big_profit: true } }), /未知类型 "big_profit"/,
        'C6 SPT1 旧类型 id（big_profit）→ throw（不留静默失效的旧覆盖段）');
    throws(() => R.resolveSellPointTypeOverride({ active: { mid_cap: 1 } }), /须为布尔/, 'C7 非布尔 → throw');
    throws(() => R.resolveSellPointTypeOverride({ active: { normal: false } }), /normal 兜底类型不可停用/, 'C8 停用 normal → throw');
    const ov = R.resolveSellPointTypeOverride({ active: { mid_cap: false } });
    ok(ov && ov.mid_cap === false, 'C9 合法覆盖原样返回');
    const eff = R.effectiveSellPointTypeActive(ov);
    ok(R.SELL_POINT_TYPES.every((t) => typeof eff[t.id] === 'boolean') && eff.mid_cap === false
        && eff.ultra_cap === true && eff.normal === true,
        'C10 有效激活表=注册表每类型恰一键，覆盖优先');
    ok(R.SELL_POINT_TYPES.every((t) => R.effectiveSellPointTypeActive(null)[t.id] === true), 'C11 无覆盖=注册表缺省全激活');
    // 停用中等档：8.1~13.4 的卖信号回落低市值档（在场门全不激活）——门控杠杆，非纯留痕开关
    const lever = R.classifySellPointType({ marketCap: 10 }, { activeById: eff });
    ok(lever.type === 'low_cap' && lever.policy.famousHold === 'skip',
        'C12 停用 mid_cap：市值 10 回落低市值档（famous 门也不再拦）——停用类型=门控杠杆');
    // 停用超高档：≥27 回落高档（门控相同，只变分类）
    const eff2 = R.effectiveSellPointTypeActive({ ultra_cap: false });
    ok(R.classifySellPointType({ marketCap: 30 }, { activeById: eff2 }).type === 'high_cap', 'C13 停用 ultra_cap：回落 high_cap（门控相同）');
    ok(R.classifySellPointType({ marketCap: 40, tokenAgeAtMcap40Sec: 10, boughtByPointType: 'market_maker_regular_pit' }, { activeById: R.effectiveSellPointTypeActive({ mega_cap: false }) }).type === 'ultra_cap',
        'C13b 停用 mega_cap：做市票 市值 40 ∧ 首达票龄 10s 回落 ultra_cap（在场门恢复拦截）——新档可停用=门控杠杆');
    // ── T265 续二：实验级类型 policy 覆盖（config.sellPointTypes.policy）——对拍只差实验 config ──
    ok(R.resolveSellPointTypePolicyOverride(undefined) === null && R.resolveSellPointTypePolicyOverride(null) === null, 'C14 无 policy 覆盖 → null');
    throws(() => R.resolveSellPointTypePolicyOverride([]), /须为对象/, 'C15 policy 非对象 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride({}), /为空/, 'C16 policy 空对象 → throw（无覆盖请删除该键）');
    throws(() => R.resolveSellPointTypePolicyOverride({ big_profit: { famousHold: 'skip' } }), /未知类型或通配 "big_profit"/, 'C17 policy 未知类型 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride({ mid_cap: {} }), /为空对象/, 'C18 某类型空对象 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { nope: 'skip' } }), /未知维度 nope/, 'C19 未知维度 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { famousHold: 'off' } }), /非法值 "off"/, 'C20 开关维度值域外 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { stallQuietHold: { mode: 'hold' } } }), /mode 非法值 "hold"/, 'C21 第七门模式非法 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { stallQuietHold: { lowActBnb30s: -1 } } }), /非法值/, 'C22 第七门参数负数 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { stallQuietHold: { extendIdleSec: 0 } } }), /extendIdleSec 非法值/, 'C23 extendIdleSec 须 >0（≤ 断流腿线 55s 的延长没有「更长」含义）');
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { stallQuietHold: { foo: 1 } } }), /未知键 "foo"/, 'C24 第七门未知键 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride({ high_cap: { strongDowntrend: { minLegSec: 30, minDepthPct: 20, blockIfUptrend: 'yes' } } }), /strongDowntrend 非法/, 'C25 强度线 blockIfUptrend 非布尔 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride({ high_cap: { strongDowntrend: { minLegSec: '20', minDepthPct: 18 } } }), /strongDowntrend 非法/, 'C25b 强度线数值写成字符串 → throw（只认真数）');
    const pol = R.resolveSellPointTypePolicyOverride({ '*': { stallQuietHold: 'skip' }, mid_cap: { strongDowntrend: { minLegSec: 20, minDepthPct: 18, blockIfUptrend: true } } });
    ok(!!pol && pol['*'].stallQuietHold === 'skip' && pol.mid_cap.strongDowntrend.minLegSec === 20 && pol.mid_cap.strongDowntrend.blockIfUptrend === true,
        'C26 合法覆盖归一返回', pol);
    // 有效 policy：注册表 ← '*' ← 类型专属；无覆盖=注册表对象原样
    const effMid = R.effectiveSellPointTypePolicy(T().mid_cap, pol);
    ok(effMid.smartHold === 'skip' && effMid.machineHold === 'skip' && effMid.strongDowntrend.minLegSec === 20 && effMid.stallQuietHold === 'skip'
        && effMid !== T().mid_cap.policy && T().mid_cap.policy.strongDowntrend.minLegSec === 15,
        'C27 ★ 有效 policy=注册表 ∪ 覆盖（注册表对象不被改动）');
    ok(R.effectiveSellPointTypePolicy(T().mid_cap, null) === T().mid_cap.policy, 'C28 无覆盖 → 注册表 policy 对象原样');
    const cls = R.classifySellPointType({ marketCap: 10 }, { policyById: pol });
    const clsLow = R.classifySellPointType({ marketCap: 7 }, { policyById: pol });
    ok(cls.type === 'mid_cap' && cls.policy.strongDowntrend.minLegSec === 20 && cls.policy.stallQuietHold === 'skip'
        && clsLow.type === 'low_cap' && clsLow.policy.famousHold === 'skip' && clsLow.policy.stallQuietHold === 'skip'
        && R.classifySellPointType({ marketCap: 10 }).policy === T().mid_cap.policy,
        'C29 ★ 分类产物带有效 policy（门层各判据读它）：类型专属覆盖 + * 通配；不带覆盖=注册表');
    // 只给 policy：激活表无覆盖（null）——审计 source 不误标；顶层未知键照拦
    ok(R.resolveSellPointTypeOverride({ policy: { '*': { stallQuietHold: 'skip' } } }) === null
        && R.resolveSellPointTypeOverride({ active: {}, policy: { '*': { stallQuietHold: 'skip' } } }) === null,
        'C30 只覆盖 policy → 激活覆盖 null（激活表=注册表缺省）');
    throws(() => R.resolveSellPointTypePolicyOverride({}), /为空/, 'C31 policy 空对象（引擎随后调 policy 解析）→ throw');
    throws(() => R.resolveSellPointTypeOverride({ active: { mid_cap: true }, foo: 1 }), /未知键 foo/, 'C32 激活+policy 段携带其它键 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride('x'), /须为对象/, 'C33 policy 非对象 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { stallQuietHold: 'active' } }), /stallQuietHold 非法/, 'C34 第七门不是开关维度（只认对象或 skip）→ throw');
    // T265 续三：第八门对象维度（与第七门同款校验出口）
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { activityHold: 'active' } }), /activityHold 非法/, 'C34b 第八门不是开关维度（只认对象或 skip）→ throw');
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { activityHold: { maxLossPct: 100 } } }), /activityHold 非法/, 'C34c 第八门小亏上界须 <100 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { activityHold: { minActBnb30s: 0 } } }), /activityHold 非法/, 'C34d 第八门活跃线须 >0 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { activityHold: { maxLossPct: '10' } } }), /activityHold 非法/, 'C34e 第八门数值写成字符串 → throw（只认真数）');
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { activityHold: { foo: 1 } } }), /activityHold 非法/, 'C34f 第八门未知键 → throw');
    const polA = R.resolveSellPointTypePolicyOverride({ '*': { activityHold: {} }, low_cap: { activityHold: 'skip' } });
    const clsA = R.classifySellPointType({ marketCap: 7 }, { policyById: polA });
    const clsA2 = R.classifySellPointType({ marketCap: 5 }, { policyById: polA });
    const clsA3 = R.classifySellPointType({ marketCap: 10 }, { policyById: polA });
    ok(!!polA['*'].activityHold && typeof polA['*'].activityHold === 'object' && Object.keys(polA['*'].activityHold).length === 0
        && clsA.policy.activityHold === 'skip' && SGL.resolveSellGateActivation(clsA.policy).activityHold === 'skip'
        && !!clsA2.policy.activityHold && clsA2.policy.activityHold.minActBnb30s === undefined
        && SGL.resolveSellGateActivation(clsA2.policy).activityHold === 'active'
        && clsA3.type === 'mid_cap' && SGL.resolveSellGateActivation(clsA3.policy).activityHold === 'active'
        && !('activityHold' in T().mid_cap.policy) && !('activityHold' in T().low_cap.policy)
        && SGL.resolveSellGateActivation(T().mid_cap.policy).activityHold === 'skip',
        'C35 ★ 第八门实验级覆盖（注册表缺省关闭）：{activityHold:{}}=全类型启用（缺键取门层缺省）；类型专属 skip 只关该档；分类产物带有效 policy（注册表对象不被改动）');

    // ── T269（2026-11-30 用户两条裁定）：直线砸盘豁免线 dumpDropPct（第六门强度线可选键）+ 冲高落袋腿豁免开关 spikeExempt ──
    const LINE_H = { minLegSec: 30, minDepthPct: 20 };
    const pDump = R.resolveSellPointTypePolicyOverride({ high_cap: { strongDowntrend: { ...LINE_H, dumpDropPct: 25 } } });
    ok(!!pDump && pDump.high_cap.strongDowntrend.minLegSec === 30 && pDump.high_cap.strongDowntrend.dumpDropPct === 25
        && !('blockIfUptrend' in pDump.high_cap.strongDowntrend),
        'C36 T269 dumpDropPct 合法（真数 >0 且 <100）：归一保留；blockIfUptrend 未写不凭空补键');
    let dumpBad = 0;
    for (const b of [0, -1, 100, 100.5, '25', null, true, [25]]) {
        try { R.resolveSellPointTypePolicyOverride({ high_cap: { strongDowntrend: { ...LINE_H, dumpDropPct: b } } }); } catch (e) { if (/strongDowntrend 非法/.test(e.message)) dumpBad++; }
    }
    ok(dumpBad === 8, `C36b T269 dumpDropPct 非法形状（0 / 负数 / ≥100 / 字符串 / null / 布尔 / 数组）8 种一律 throw 拒启`, dumpBad);
    throws(() => R.resolveSellPointTypePolicyOverride({ high_cap: { strongDowntrend: { ...LINE_H, dumpPct: 25 } } }), /strongDowntrend 非法/, 'C36c 强度线未知键仍拒（dumpDropPct 之外的键名不认）');
    ok(R.effectiveSellPointTypePolicy(T().high_cap, pDump).strongDowntrend.dumpDropPct === 25
        && !('dumpDropPct' in T().high_cap.policy.strongDowntrend),
        'C36d ★ 缺省关闭：注册表现行强度线未写 dumpDropPct（直线砸盘豁免不生效）；实验级覆盖写在线上才启用');
    const pSpike = R.resolveSellPointTypePolicyOverride({ '*': { spikeExempt: 'active' } });
    ok(!!pSpike && pSpike['*'].spikeExempt === 'active'
        && R.effectiveSellPointTypePolicy(T().mid_cap, pSpike).spikeExempt === 'active'
        && !('spikeExempt' in T().mid_cap.policy),
        'C37 T269 spikeExempt：active 合法并随实验级覆盖进有效 policy；注册表五档皆未列=缺省关闭（冲高落袋腿照常受在场门拦）');
    ok(R.resolveSellPointTypePolicyOverride({ '*': { spikeExempt: 'skip' } })['*'].spikeExempt === 'skip', 'C37b spikeExempt skip 合法（显式关）');
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { spikeExempt: 'on' } }), /spikeExempt 非法值 "on"/, 'C37c spikeExempt 值域外 → throw');
    throws(() => R.resolveSellPointTypePolicyOverride({ '*': { spikeExempt: true } }), /spikeExempt 非法值/, 'C37d spikeExempt 非字符串 → throw');

    // ── T270（2026-11-30 用户「下跌止损……至少不要卖在『买入』点位/价格超短期上涨上」）：第六门过滤臂 blockIfBuyTick + 强度线两键可同缺 ──
    const pArm = R.resolveSellPointTypePolicyOverride({ '*': { strongDowntrend: { blockIfUptrend: true, blockIfBuyTick: true } } });
    const effLow = R.effectiveSellPointTypePolicy(T().low_cap, pArm);
    ok(!!pArm && JSON.stringify(pArm['*'].strongDowntrend) === '{"blockIfUptrend":true,"blockIfBuyTick":true}'
        && JSON.stringify(effLow.strongDowntrend) === '{"blockIfUptrend":true,"blockIfBuyTick":true}' && effLow.famousHold === 'skip'
        && SGL.resolveSellGateActivation(effLow).strongDowntrend === 'active' && SGL.resolveSellGateActivation(T().low_cap.policy).strongDowntrend === 'skip'
        && !('strongDowntrend' in T().low_cap.policy),
        "C38 T270 只开过滤臂（未设强度线）：合法；'*' 覆盖进低市值有效 policy（在场门 skip 原样）→ 第六门由不激活变激活；注册表对象不被改动");
    const pMidArm = R.resolveSellPointTypePolicyOverride({ mid_cap: { strongDowntrend: { minLegSec: 15, minDepthPct: 15, blockIfUptrend: true, blockIfBuyTick: true } } });
    ok(JSON.stringify(R.effectiveSellPointTypePolicy(T().mid_cap, pMidArm).strongDowntrend) === '{"minLegSec":15,"minDepthPct":15,"blockIfUptrend":true,"blockIfBuyTick":true}',
        'C38b 强度线 + 两臂四键齐全归一保留');
    let armBad = 0;
    for (const b of [{}, { blockIfUptrend: false }, { blockIfBuyTick: false }, { blockIfBuyTick: 'true' }, { blockIfBuyTick: 1 }, { dumpDropPct: 25 },
        { minLegSec: 15, blockIfBuyTick: true }, { minLegSec: null, minDepthPct: 15, blockIfBuyTick: true }]) {
        try { R.resolveSellPointTypePolicyOverride({ '*': { strongDowntrend: b } }); } catch (e) { if (/strongDowntrend 非法/.test(e.message)) armBad++; }
    }
    ok(armBad === 8, `C38c ★ T270 非法形状 8 种一律 throw（空对象 / 两臂各写 false / 非布尔臂 / 只写豁免线 / 强度线只写一键 / 线值 null）——「激活但永不命中」的空门不得静默生效`, armBad);
    ok(R.SELL_POINT_TYPES.every((t) => !(t.policy.strongDowntrend && 'blockIfBuyTick' in t.policy.strongDowntrend)),
        'C38d ★ 缺省关闭：注册表五档强度线皆未写 blockIfBuyTick（T270 买入臂不生效；启用=类型 policy 或实验级覆盖显式写）');
}

// ── D. 启动防线 ──────────────────────────────────────────────────────────────
console.log('D. 启动防线 assertSellPointTypesValid');
{
    const faKeys = new FourMemeFactorAggregator({}).getFactorKeys();
    let threw = null;
    try { R.assertSellPointTypesValid(faKeys); } catch (e) { threw = e; }
    ok(threw === null, `D1 FA 真键集全过（${faKeys.size} 键，含 marketCap）${threw ? '：' + threw.message : ''}`);
    threw = null;
    try { R.assertSellPointTypesValid(new Set(['tokenAgeSec'])); } catch (e) { threw = e; }
    ok(threw !== null && /condition 非法/.test(threw.message), 'D2 缺 marketCap 键 → throw 拒启');
    const t0 = R.SELL_POINT_TYPES[0];
    const saved = { policy: t0.policy, active: t0.active, note: t0.note };
    try {
        t0.policy = { nope: 'skip' };
        threw = null;
        try { R.assertSellPointTypesValid(faKeys); } catch (e) { threw = e; }
        ok(threw !== null && /未知维度 nope/.test(threw.message), 'D3 policy 未知维度 → throw');
        t0.policy = { famousHold: 'off' };
        threw = null;
        try { R.assertSellPointTypesValid(faKeys); } catch (e) { threw = e; }
        ok(threw !== null && /非法值 "off"/.test(threw.message), 'D4 policy 值域外 → throw');
        t0.policy = saved.policy;
        t0.active = 1;
        threw = null;
        try { R.assertSellPointTypesValid(faKeys); } catch (e) { threw = e; }
        ok(threw !== null && /缺 active 布尔字段/.test(threw.message), 'D5 active 非布尔 → throw');
        t0.active = saved.active;
        t0.note = '';
        threw = null;
        try { R.assertSellPointTypesValid(faKeys); } catch (e) { threw = e; }
        ok(threw !== null && /缺 note/.test(threw.message), 'D6 缺美元备注 → throw（用户裁定每档须补美元市值）');
    } finally {
        t0.policy = saved.policy;
        t0.active = saved.active;
        t0.note = saved.note;
    }
    let okAfter = true;
    try { R.assertSellPointTypesValid(faKeys); } catch (e) { okAfter = false; }
    ok(okAfter, 'D7 还原后重新通过（篡改反证不留痕）');
    // D8 T265 续：strongDowntrend 强度线形状——非法一律 throw（静默生效=门形同虚设或恒拦）
    {
        const hp = R.SELL_POINT_TYPES.find((t) => t.id === 'high_cap').policy;
        const saved = hp.strongDowntrend;
        const bads = [null, {}, { minLegSec: 0, minDepthPct: 20 }, { minLegSec: 30 }, { minLegSec: 30, minDepthPct: 'x' }, [30, 20]];
        let nThrew = 0; let first = null;
        try {
            for (const b of bads) {
                hp.strongDowntrend = b;
                try { R.assertSellPointTypesValid(faKeys); } catch (e) { nThrew++; if (!first) first = e.message; }
            }
            hp.strongDowntrend = { minLegSec: 25, minDepthPct: 25 };
            let okV = true;
            try { R.assertSellPointTypesValid(faKeys); } catch (e) { okV = false; }
            ok(nThrew === bads.length && /policy\.strongDowntrend 非法/.test(first || '') && okV,
                'D8 强度线形状非法（null/空/0/缺键/字符串/数组）→ throw 拒启；合法线通过', first);
        } finally { hp.strongDowntrend = saved; }
    }
    ok(faKeys.has('entryActTotalBnb30s') && faKeys.has('drawdownFromHighestSinceLastBuy') && faKeys.has('idleSecSinceLastSubstantialTick')
        && faKeys.has('fallLegSec') && faKeys.has('chg5Pct') && faKeys.has('actBuyBnb') && faKeys.has('actSellBnb')
        && faKeys.has('actTotalBnb30s') && faKeys.has('profitPercent'),
        'D10 FA 探针收键：entryActTotalBnb30s（第七门判据源，T265 续二新增）/ actTotalBnb30s + profitPercent（第八门判据源，T265 续三新增）与门层读取的其余键全在因子集');
    // D9 T265 续二：启动防线对**全部类型**（含无判据的 normal）跑 policy 维度校验——第七门参数非法 throw，还原后通过
    {
        const np = R.SELL_POINT_TYPES.find((t) => t.id === 'normal').policy;
        const savedPolicy = { ...np };
        let nThrew = 0;
        try {
            for (const bad of [{ stallQuietHold: { mode: 'x' } }, { stallQuietHold: 7 }, { strongDowntrend: 'skip', stallQuietHold: { extendIdleSec: 0 } },
                { activityHold: 'on' }, { activityHold: { maxLossPct: 0 } }]) {
                Object.keys(np).forEach((k) => { delete np[k]; });
                Object.assign(np, savedPolicy, bad);
                try { R.assertSellPointTypesValid(faKeys); } catch (e) { nThrew++; }
            }
        } finally {
            Object.keys(np).forEach((k) => { delete np[k]; });
            Object.assign(np, savedPolicy);
        }
        let okAgain = true;
        try { R.assertSellPointTypesValid(faKeys); } catch (e) { okAgain = false; }
        ok(nThrew === 5 && okAgain, 'D9 ★ 启动防线对全部类型（含无判据的 normal）跑 policy 维度校验：第七门 / 第八门参数非法 → throw；还原后通过', nThrew);
    }
}

// ── E. 源码锁 ────────────────────────────────────────────────────────────────
console.log('E. 源码锁');
{
    const src = fs.readFileSync(path.join(__dirname, '..', 'src/market-analysis/sell-point-type-router.js'), 'utf8');
    ok(!/Date\.now\s*\(/.test(src), 'E1 纯模块无 Date.now（回测 as-of 由上游因子表透传）');
    ok(/module\.exports = \{[\s\S]*classifySellPointType[\s\S]*assertSellPointTypesValid[\s\S]*resolveSellPointTypeOverride[\s\S]*effectiveSellPointTypeActive[\s\S]*\};/.test(src),
        'E2 导出面齐全（引擎/克隆脚本/web 路由消费点）');
    // 市值五档的判据尺=marketCap（不看自己的盈亏）；SPT3 做市币止损档另用 drawdownFromHighestSinceLastBuy（只圈回撤过半的输家）
    const capTypes = R.SELL_POINT_TYPES.filter((t) => t.id !== 'market_maker_loss');
    ok(!/profitPercent|currentVsLaunchPct/.test(capTypes.map((t) => R.sellPointTypeConditionText(t) || '').join(' ')),
        'E3 市值五档判据文本不含 profitPercent / currentVsLaunchPct（分类尺=市值，不是自己的盈亏；SPT3 做市币止损档另用 profitPercent≤-25 圈输家）');
}

console.log(`\n卖出点位类型注册表单测：${pass} 通过, ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
