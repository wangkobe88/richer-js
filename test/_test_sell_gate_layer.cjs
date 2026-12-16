#!/usr/bin/env node
/**
 * 单测：卖出过滤门层决策核 + 引擎入口（SG1）——零 DB 零网络。
 *
 *   A 门注册表与激活解析
 *   B 判据对拍：五门判据与合成逻辑 vs factor-sell-filter.judgeFactorSellFilter（旧链原函数=
 *     对拍基线）。SPT2（T261）起默认策略按市值五档分档、与旧链**不再**等价，故由测试侧按旧链
 *     管辖规则注入 policy（pp≥min ∨ curVs≥almost → 在场门激活）——核心键全交叉 +
 *     种子随机帧 × 配置变体 × 腿变体，blocked 与 rule 逐位相同；另锁「对拍抓得住」（注入偏差必报）
 *   C SPT2 策略真值表：市值五档 × 在场组合的预期结论（经引擎入口 judgeSellGateLayer，缺省注册表）
 *     + 与旧链的差异方向留证 + 实验配置 pp/curVs 管辖线不再参与门控
 *   D 不变式：pass === !rows.some(blocked)；blocked === hit ∧ activated；类型 policy 只改
 *     activated 不改 hit
 *   E 现场反证：T233 断流腿冻结帧 / T246 GLEAF 帧 / T257b 帧 / T257 腿签名 / T219 低价建仓
 *     止盈 / T246 线值行为探针
 *   F 引擎包装层：配置关无留痕；拦截落行带两新段；去重；实验级类型停用杠杆；手构 res 零污染
 *   G 接线源码锁：四挂点 / 两处 _emitSellSignal / 包装层决策来源唯一 / 旧模块原样
 *   H 行为级端到端接线（两引擎：评估 → 门层 → _emitSellSignal → 落库 metadata）
 *   I 强下跌趋势门（SG2，T265 续）：注册表强度线 / 真值表（高·超高市值下下跌止损信号须够强）/ 只增一行不改旧行 /
 *     门行文案 / 引擎包装层拦截留痕 / 冷却联动 / 启动防线形状；T265 续二：中等市值补线 + blockIfUptrend
 *   J 第七门「低活跃度断流过滤」（SG3，T265 续二）：**缺省关闭（A/B 否证：集合窗 filter −1.24pt / extend −0.78pt；
 *     用户举例的 FLAP人生 开门后 +0.004 → −0.043 B）=对象维度缺席不激活，显式写参数才启用**；启用后的真值表 /
 *     filter·extend 两模式 / 门行文案 / 只增一行不改旧行 / 两引擎行为（被拦不发卖信号 + 起腿冷却；价格跌了即放行）/ 包装层透传
 *   K 第八门「活跃度尚在不小亏离场」（SG4，T265 续三）：**缺省关闭（续三 A/B 否证：只开中等市值 −0.14pt / 全类型 −0.43pt）**
 *     =五档注册表皆未列，显式写参数才启用**；启用后的真值表（下跌止损腿 ∧ 卖出评估时刻近 30s 成交 ≥ 线 ∧ 浮盈在小亏带 → 过滤；
 *     活跃度失去 / 亏得更多 / 缺证据 → 放行）/ 参数与开关（实验级覆盖）/ 只增一行不改旧行 / 链序 / 门行文案 / 两引擎行为
 *     （显式启用被拦；缺省照常）/ 启动防线 / 现场帧（CCTV）
 *   L T269 两条判据内豁免（2026-11-30 用户逐票复盘两条裁定）：**缺省关闭**——① 直线砸盘腿不过强下跌趋势门（强度线可选键
 *     dumpDropPct：腿内任意 3 秒跌幅 ≥ 线 → 第六门不拦，随腿锁存；牛牛 0x115f…7777）② 冲高落袋腿（尖刺上涨 1 卡）不受
 *     famous/聪明钱/机器在场门拦（policy.spikeExempt='active'；Gigacz 0x6aa1…7777）：真值表 / 只改豁免行 / 门行文案 / 包装层透传 /
 *     两引擎行为（8 秒确认窗后重评仍豁免）/ 缺省现场反证
 *   M T270 下跌止损「不卖在买入 / 超短期上涨上」（2026-11-30 用户看实验 4fba02a1 票 0xb96de1cf…7777）：第六门过滤臂 blockIfBuyTick
 *     （最近一笔 tick 是买入——FA anchorTickIsBuy）+ 强度线两键可同缺（低 / 地板市值可只开过滤臂）；**缺省关闭**（注册表未列）：真值表 23 例 /
 *     两臂互补 / 只改第六门一行 / 文案 / 直线砸盘豁免覆盖买入臂 / 包装层透传 / 两引擎行为 / 启动防线 8 合法·17 非法形状 / 缺省现场反证 /
 *     案源帧边界（门拦不住陈旧快照上的零证据强制 fire）/ 源码锁；D 段随机 policy 加未设强度线的过滤臂形状
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Legacy = require('../src/trading-engine/core/factor-sell-filter');
const SGL = require('../src/trading-engine/core/sell-gate-layer');
const SPTR = require('../src/market-analysis/sell-point-type-router');

const ROOT = path.resolve(__dirname, '..');
const SRC = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
function ok(cond, name) {
    if (cond) { pass++; } else { fail++; console.error(`❌ ${name}`); }
}
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const norm = (raw) => {
    const r = Legacy.normalizeFactorSellFilterConfig(raw);
    assert.strictEqual(r.error, undefined, `夹具配置非法: ${r.error}`);
    return r.normalized;
};
// 判据测试夹具：machineHold **显式开**（T300 D7 后段缺席=缺省关；C4/C5/D 段对拍测的是开着时的
// 判据与门行三元组——缺省关的门行留痕见 C 段末 M 系列）
const CFG = norm({ enabled: true, machineHold: { enabled: true } });
/** T269 冲高落袋腿（主包尖刺上涨腿同款条件；只混进 D 段随机腿，不进 B 段对拍帧集） */
const SPIKE_LEG = { id: 'spike', conditionText: 'chg5Pct >= 30 AND profitPercent >= 20' };
const STALL_TXT = 'idleSecSinceLastSubstantialTick >= 55 AND (currentVsLaunchPct > 10 OR currentVsLaunchPct IS NULL)';
const FALL_TXT = "boughtByPointType == 'steady_trend_climb' AND fallLegSec >= 15 AND fallLegDepthPct >= 12";

// 种子随机（mulberry32）——可复现
function rng(seed) {
    let a = seed >>> 0;
    return () => {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const POOLS = {
    profitPercent: [undefined, -30, -0.01, 0, 0.01, 20, 49.9, 50, 50.01, 92.8],
    currentVsLaunchPct: [undefined, 5, 9.9, 10, 15, 40, 40.1, 71],
    peakProfitPct: [undefined, 20, 79, 80, 118],
    chg5Pct: [undefined, -0.5, 0, 0.5, 3],
    chg30Pct: [undefined, -1, 0, 1],
    sinceLastFamousBigBuySec: [undefined, 1, 180, 180.1],
    recentFamousSellBnb: [undefined, 0, 0.39, 0.4],
    famousCopyWalletCircPct: [undefined, 0, 2.5],
    sinceLastFamousAnyBuySec: [undefined, 10, 180, 200],
    sinceEntryFamousNearLaunchBuyBnb: [undefined, 0.1, 0.25],
    sinceLastSmartBigBuySec: [undefined, 2, 200],
    recentSmartSellBnb: [undefined, 0, 0.4],
    smartCopyWalletCircPct: [undefined, 0, 1.2],
    sinceLastSmartAnyBuySec: [undefined, 5, 190],
    machineNetBuy180: [undefined, 0, 0.2, 1],
    boughtByPointType: [undefined, 'market_maker_rhythm_pit', 'steady_trend_climb'],
    blockGapLe1Pct64: [undefined, 60, 74.99, 75, 84],
    idleSecSinceLastSubstantialTick: [undefined, 30, 54.99, 55, 60, 119.99, 120],
    fallLegSecAfterEntry: [undefined, 4.99, 5, 9, 14.99, 15, 29.99, 30, 45],
    fallLegDepthPctAfterEntry: [undefined, 9.99, 10, 11, 12, 14.99, 15, 19.99, 20, 25, 29.99, 30, 35],
    // T265 续二：第七门 / blockIfUptrend 读取的键（前五门不读——只走新门臂的代码路径；对拍夹具显式关掉两新门）
    entryActTotalBnb30s: [undefined, 0, 0.3, 0.4899, 0.49, 1],
    // T268 通过门 weak_zhuang domain 键（null=未锁存 / 0=非弱庄 / 1=弱庄）
    entryWeakZhuangShape: [undefined, 0, 1],
    drawdownFromHighestSinceLastBuy: [undefined, 0, -2.99, -3, -5, -20],
    actBuyBnb: [undefined, 0, 0.1, 0.5],
    actSellBnb: [undefined, 0, 0.1, 0.5],
};
const POOL_KEYS = Object.keys(POOLS);

function randomFrame(rnd) {
    const f = {};
    for (const k of POOL_KEYS) {
        const pool = POOLS[k];
        const v = pool[Math.floor(rnd() * pool.length)];
        if (v !== undefined) f[k] = v;
    }
    return f;
}

const CFG_VARIANTS = [
    null,
    undefined,
    {},
    { famousHold: { ...Legacy.FACTOR_SELL_FILTER_DEFAULTS } },
    norm({ enabled: true }),
    norm({ enabled: true, famousHold: { minProfitPct: 100 } }),
    norm({ enabled: true, famousHold: { almostLaunchPct: 0 } }),
    norm({ enabled: true, famousHold: { almostLaunchPct: 40 } }),
    norm({ enabled: true, famousHold: { releaseNoBuySec: 0 } }),
    norm({ enabled: true, famousHold: { cheapExitBuyBnb: 0 } }),
    norm({ enabled: true, famousHold: { maxSinceBuySec: 300, sellReleaseBnb: 0.2 } }),
    norm({ enabled: true, smartHold: { enabled: false } }),
    norm({ enabled: true, machineHold: { enabled: false } }),
    norm({ enabled: true, recoveryHold: { enabled: false } }),
    norm({ enabled: true, smartHold: { enabled: false }, machineHold: { enabled: false }, recoveryHold: { enabled: false } }),
    norm({ enabled: true, recoveryHold: { minPeakProfitPct: 20, maxLaunchPct: 60, minChg5Pct: -1 }, machineHold: { minNetBuyBnb: 0.05, maxChg30Pct: 0.5 }, smartHold: { maxSinceBuySec: 60, sellReleaseBnb: 0.2, releaseNoBuySec: 60 } }),
    norm({ enabled: false }),
];
const LEG_VARIANTS = [
    null,
    undefined,
    { id: 'p7', condition: 'profitPercent > 100 AND chg5Pct < 0 AND chg30Pct < 0' },
    { id: 'ast-plain', condition: { type: 'and' }, conditionText: 'peakProfitPct >= 10 AND drawdownFromHighestSinceLastBuy <= -25' },
    { id: 'stall-str', condition: STALL_TXT },
    { id: 'stall-ast', condition: {}, conditionText: STALL_TXT },
    { id: 'fall-str', condition: FALL_TXT },
    { id: 'fall-ast', condition: {}, conditionText: FALL_TXT },
    { id: 'stop', condition: 'profitPercent <= -30' },
    // T268 弱庄时间触发腿（签名=entryWeakZhuangShape；str/ast 两形状）
    { id: 'wz-str', condition: 'entryWeakZhuangShape == 1 AND realHoldDuration >= 60' },
    { id: 'wz-ast', condition: {}, conditionText: 'entryWeakZhuangShape == 1 AND profitPercent >= 50' },
];

/** 测试侧按旧链管辖规则注入 policy（T260 的 SPT1 等价口径）：pp≥minProfitPct ∨ curVs≥almostLaunchPct
 *  → 三在场门激活，否则跳过。SPT2 起默认策略已按市值五档分档，不再与旧链等价——
 *  本函数只用于锁「五门判据与合成逻辑没被改坏」。 */
function legacyPolicy(cfg, factors, leg) {
    const fh = cfg && cfg.famousHold;
    if (!fh) return null;
    const pp = factors && factors.profitPercent;
    const cur = factors && factors.currentVsLaunchPct;
    const governed = (isNum(pp) && pp >= fh.minProfitPct) || (isNum(cur) && cur >= fh.almostLaunchPct);
    // T265 续二：第七门（低活跃度断流过滤）与强下跌趋势门是旧链没有的新门——对拍时显式关掉，本段只锁
    // 「前五门判据与合成逻辑没被改坏」（新门的判据另由 I / J / K 段真值表锁）；随机帧仍带它们读取的键=代码路径被走到
    // T265 续三：第八门（活跃度尚在不小亏离场）同款显式关掉——B 段对拍帧集不带市值键，显式 skip 让本段与注册表怎么演进无关
    return governed ? { stallQuietHold: 'skip', strongDowntrend: 'skip', activityHold: 'skip' }
        : { famousHold: 'skip', smartHold: 'skip', machineHold: 'skip', stallQuietHold: 'skip', strongDowntrend: 'skip', activityHold: 'skip' };
}

/** 判据对拍：注入旧管辖 policy 的决策核 vs 旧链原函数——blocked 与 rule 逐位比较 + 不变式 */
function same(cfg, factors, leg) {
    const l = Legacy.judgeFactorSellFilter(cfg, factors, leg);
    const n = SGL.decideSellGateLayer({ cfg, factors, leg, policy: legacyPolicy(cfg, factors, leg) });
    if (l.blocked === n.pass || l.rule !== n.rule) return false;
    if (n.pass !== !n.rows.some((r) => r.blocked)) return false;
    if (l.blocked && !n.rows.some((r) => r.blocked && r.id === l.rule)) return false;
    return true;
}

// ── A. 门注册表与激活解析 ────────────────────────────────────────────────────
console.log('A. 门注册表与激活解析');
{
    ok(SGL.SELL_GATE_CHAIN.join(',') === 'weak_zhuang,famous_hold,smart_hold,machine_hold,recovery_hold,stall_quiet_hold,strong_downtrend_hold,activity_hold'
        && SGL.SELL_GATE_LAYER_VERSION === 'SG7',
        'A1 门链序与留痕版本（SG7=删泵失衡臂门 pump_arm_hold（T113/T183/T186 整族退役）；此前 SG6=T29X 卖出信号二分类：通过门 weak_zhuang 排链首——检测信号「未检出」是首要拦因，先于七过滤门；SG5 的第九门 weak_zhuang_heat_hold 已改为通过门）');
    ok(SGL.SELL_GATE_CHAIN.every((id) => SGL.SELL_GATES[id] && SGL.SELL_GATES[id].label), 'A2 每门有注册表条目与名称');
    const keys = SGL.SELL_GATE_CHAIN.map((id) => SGL.SELL_GATES[id].policyKey).sort().join(',');
    ok(keys === 'activityHold,famousHold,machineHold,,recoveryHold,smartHold,stallQuietHold,strongDowntrend'
        && ['famous_hold', 'smart_hold', 'machine_hold', 'recovery_hold'].every((id) => SGL.SELL_GATES[id].policyKey in CFG)
        && SGL.SELL_GATES.weak_zhuang.policyKey === null && SGL.SELL_GATES.weak_zhuang.kind === 'pass'
        && SGL.SELL_GATES.strong_downtrend_hold.policyKey === 'strongDowntrend' && !('strongDowntrend' in CFG)
        && SGL.SELL_GATES.stall_quiet_hold.policyKey === 'stallQuietHold' && !('stallQuietHold' in CFG)
        && SGL.SELL_GATES.activity_hold.policyKey === 'activityHold' && !('activityHold' in CFG),
        'A3 policy 维度键：前四过滤门=实验级配置段名各一；通过门 weak_zhuang 无 policy 维度（policyKey=null、kind=pass，恒开随检测腿 binding）；强下跌趋势门 / 低活跃度断流过滤门 / 活跃度尚在不小亏离场门=类型 policy 维度 strongDowntrend / stallQuietHold / activityHold（无实验级配置段，恒开随类型）');
    const a0 = SGL.resolveSellGateActivation(null);
    ok(Object.entries(a0).filter(([k]) => k !== 'strongDowntrend' && k !== 'stallQuietHold' && k !== 'activityHold').every(([, v]) => v === 'active')
        && a0.strongDowntrend === 'skip' && a0.stallQuietHold === 'skip' && a0.activityHold === 'skip',
        'A4 空 policy=前四门全激活；强下跌趋势门 / 第七门 / 第八门（三个对象维度）未激活（缺席=不激活——第七门 A/B 否证后缺省关闭；第八门=类型未列）');
    const a1 = SGL.resolveSellGateActivation({ famousHold: 'skip', recoveryHold: 'skip', nope: 'skip' });
    ok(a1.famousHold === 'skip' && a1.recoveryHold === 'skip' && a1.smartHold === 'active'
        && a1.machineHold === 'active' && !('nope' in a1),
        'A5 skip 只作用于列出的门；未知维度不进激活集');
    const a2 = SGL.resolveSellGateActivation({ stallQuietHold: 'skip', strongDowntrend: { minLegSec: 15, minDepthPct: 15, blockIfUptrend: true } });
    ok(a2.stallQuietHold === 'skip' && a2.strongDowntrend === 'active' && a2.famousHold === 'active' && Object.keys(a2).length === 7,
        'A6 T265 续二：第七门写 skip=关；强度线对象（含 blockIfUptrend）=激活；对象维度的参数不进激活集（恰 7 键——T265 续三起含第八门 activityHold）');
    const a2b = SGL.resolveSellGateActivation({ activityHold: { minActBnb30s: 0.49, maxLossPct: 10 }, famousHold: 'skip' });
    ok(a2b.activityHold === 'active' && a2b.famousHold === 'skip' && a2b.strongDowntrend === 'skip' && Object.keys(a2b).length === 7,
        'A6b T265 续三：第八门带参数对象=激活；参数不进激活集；不影响其余对象维度（恰 7 键）');
    const a2c = SGL.resolveSellGateActivation({ activityHold: 'skip', strongDowntrend: { minLegSec: 15, minDepthPct: 15 } });
    ok(a2c.activityHold === 'skip' && a2c.strongDowntrend === 'active', 'A6c T265 续三：第八门写 skip=只关它自己（强度线对象仍激活）');
    const a3 = SGL.resolveSellGateActivation({ stallQuietHold: { mode: 'extend', extendIdleSec: 120 }, strongDowntrend: 'skip' });
    ok(a3.stallQuietHold === 'active' && a3.strongDowntrend === 'skip', 'A7 T265 续二：第七门带参数对象=显式启用（激活）；强度线写 skip=关');
    const a3b = SGL.resolveSellGateActivation({ strongDowntrend: { minLegSec: 30, minDepthPct: 20 } });
    ok(a3b.stallQuietHold === 'skip', 'A7b ★ 第七门缺省关闭：policy 只写强度线、不写 stallQuietHold → 不激活（A/B 否证后的缺省；事故现场反证=改回「未列=激活」即复现 FLAP人生 +0.004 → −0.043）');
}

// ── B. 判据对拍 ──────────────────────────────────────────────────────────────
console.log('B. 判据对拍（注入旧管辖 policy 的决策核 vs 旧链 judgeFactorSellFilter）');
{
    // B1 核心键全交叉（famous 时间窗/状态臂 × 低位回涨三键 × 盈亏/价格尺）
    const pps = [-30, 0, 20, 49.9, 50, 92.8];
    const curs = [undefined, 5, 9.9, 10, 40, 40.1, 71];
    const since = [undefined, 1, 180, 180.1];
    const sells = [undefined, 0, 0.39, 0.4];
    const circs = [undefined, 0, 2.5];
    const anys = [undefined, 10, 180, 200];
    const peaks = [undefined, 20, 79, 80, 118];
    const chg5s = [undefined, -0.5, 0, 0.5, 3];
    let frames = 0;
    let allSame = true;
    let firstBad = null;
    outer:
    for (const pp of pps) for (const cur of curs) for (const s of since) for (const sel of sells)
        for (const circ of circs) for (const any of anys) for (const peak of peaks) for (const c5 of chg5s) {
            const f = { profitPercent: pp };
            if (cur !== undefined) f.currentVsLaunchPct = cur;
            if (s !== undefined) f.sinceLastFamousBigBuySec = s;
            if (sel !== undefined) f.recentFamousSellBnb = sel;
            if (circ !== undefined) f.famousCopyWalletCircPct = circ;
            if (any !== undefined) f.sinceLastFamousAnyBuySec = any;
            if (peak !== undefined) f.peakProfitPct = peak;
            if (c5 !== undefined) f.chg5Pct = c5;
            frames++;
            if (!same(CFG, f, null)) { allSame = false; firstBad = f; break outer; }
        }
    ok(allSame, `B1 核心键全交叉 ${frames} 帧 blocked+rule 与旧链逐位相同（五门判据与合成逻辑未被 SPT2 改动）${firstBad ? '：' + JSON.stringify(firstBad) : ''}`);
    console.log(`   覆盖：B1 核心键全交叉 ${frames.toLocaleString('en-US')} 帧`);

    // B2 种子随机帧 × 配置变体 × 腿变体
    const rnd = rng(20261129);
    const N = 400000;
    let mism = 0;
    let badSample = null;
    let blockedCount = 0;
    for (let i = 0; i < N; i++) {
        const cfg = CFG_VARIANTS[Math.floor(rnd() * CFG_VARIANTS.length)];
        const leg = LEG_VARIANTS[Math.floor(rnd() * LEG_VARIANTS.length)];
        const f = randomFrame(rnd);
        const l = Legacy.judgeFactorSellFilter(cfg, f, leg);
        if (l.blocked) blockedCount++;
        if (!same(cfg, f, leg)) {
            mism++;
            if (!badSample) badSample = { cfg, f, leg };
        }
    }
    ok(mism === 0, `B2 随机 ${N} 帧（${CFG_VARIANTS.length} 配置 × ${LEG_VARIANTS.length} 腿；含拦截 ${blockedCount} 帧）逐位相同${badSample ? '：' + JSON.stringify(badSample) : ''}`);
    ok(blockedCount > N * 0.05, `B3 对拍样本有肉（拦截帧占比 ${(100 * blockedCount / N).toFixed(1)}%，四类 rule 均须出现）`);
    const rulesSeen = new Set();
    for (let i = 0; i < 60000; i++) {
        const cfg = CFG_VARIANTS[Math.floor(rnd() * CFG_VARIANTS.length)];
        const leg = LEG_VARIANTS[Math.floor(rnd() * LEG_VARIANTS.length)];
        const l = Legacy.judgeFactorSellFilter(cfg, randomFrame(rnd), leg);
        if (l.blocked) rulesSeen.add(l.rule);
    }
    ok(rulesSeen.size === 4, `B4 四类拦截 rule 全覆盖（出现：${[...rulesSeen].join(',')}）`);
    console.log(`   覆盖：B2 随机 ${N.toLocaleString('en-US')} 帧 × ${CFG_VARIANTS.length} 配置 × ${LEG_VARIANTS.length} 腿（拦截 ${blockedCount.toLocaleString('en-US')} 帧 = ${(100 * blockedCount / N).toFixed(1)}%）· B4 rule 分布 ${[...rulesSeen].join('/')}`);

    // B5 对拍抓得住（常驻反证）：给决策核注入一个偏差（machine_hold 命中时误放行），
    // 对拍必须报出分歧——只在自己失败时才说话的测试，须证明它真的会失败
    {
        const origDecide = SGL.decideSellGateLayer;
        let injected = 0;
        let detected = 0;
        const rnd2 = rng(7);
        SGL.decideSellGateLayer = (input) => {
            const d = origDecide(input);
            if (d.rule === 'machine_hold') { injected++; return { ...d, pass: true, rule: null }; }
            return d;
        };
        try {
            for (let i = 0; i < 40000; i++) {
                const f = { machineNetBuy180: [0.3, 0][Math.floor(rnd2() * 2)], chg30Pct: [-2, 1][Math.floor(rnd2() * 2)], currentVsLaunchPct: rnd2() * 50 };
                if (!same(CFG, f, null)) detected++;
            }
        } finally {
            SGL.decideSellGateLayer = origDecide;
        }
        ok(injected > 0 && detected === injected,
            `B5 对拍抓得住：注入偏差 ${injected} 次 → 对拍报出 ${detected} 次（零漏报）`);
    }
}

// ── C. SPT2 策略真值表 ───────────────────────────────────────────────────────
console.log('C. SPT2 策略真值表（经引擎入口 judgeSellGateLayer，缺省注册表）');
{
    const rowOf = (res, id) => res.gateLayer.rows.find((r) => r.id === id);
    const FAME = { sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 };
    const SMART = { sinceLastSmartBigBuySec: 5, recentSmartSellBnb: 0 };
    const MACHINE = { machineNetBuy180: 0.5, chg30Pct: -2 };
    const GATE = { famous: 'famous_hold', '聪明钱': 'smart_hold', '机器': 'machine_hold' };
    const at = (cap, extra, leg) => SGL.judgeSellGateLayer(CFG, { marketCap: cap, ...extra }, leg);

    ok(at(5.99, {}).pointType.type === 'normal' && at(6, {}).pointType.type === 'low_cap'
        && at(8.1, {}).pointType.type === 'mid_cap' && at(13.4, {}).pointType.type === 'high_cap'
        && at(27, {}).pointType.type === 'ultra_cap',
        'C1 线值归类：5.99 地板 / 6 低 / 8.1 中等 / 13.4 高 / 27 超高');
    for (const cap of [5, 7]) {
        for (const [name, ev] of [['famous', FAME], ['聪明钱', SMART], ['机器', MACHINE]]) {
            const r = at(cap, ev, null);
            const row = rowOf(r, GATE[name]);
            ok(!r.blocked && row.hit === true && row.activated === false && row.offBy.join() === 'policy_skip',
                `C2 市值 ${cap}（${r.pointType.type}）${name}在场 → 放行（判据命中但本档未激活该门）`);
        }
    }
    for (const cap of [8.1, 10, 13.39]) {
        const rf = at(cap, FAME, null), rs = at(cap, SMART, null), rm = at(cap, MACHINE, null);
        ok(rf.blocked && rf.rule === 'famous_hold' && !rs.blocked && !rm.blocked
            && rowOf(rs, 'smart_hold').hit === true && rowOf(rs, 'smart_hold').activated === false,
            `C3 市值 ${cap}（中等）：famous 在场拦 / 聪明钱在场放行 / 机器在场放行`);
    }
    for (const cap of [13.4, 20, 27, 39.99]) {
        ok(at(cap, FAME, null).rule === 'famous_hold' && at(cap, SMART, null).rule === 'smart_hold'
            && at(cap, MACHINE, null).rule === 'machine_hold',
            `C4 市值 ${cap}：famous → famous_hold / 聪明钱 → smart_hold / 机器 → machine_hold`);
    }
    // ── SPT6（2026-12-15 用户裁定「如果市值过了 40 BNB，不因为 famous 等阻挡卖出，因为价格已经足够高了」）──
    // SPT6 续二：mega_cap 还要求首达 40 BNB 时票龄 ≤180 秒（FA 键 tokenAgeAtMcap40Sec）
    // SPT6 续三：mega_cap 只认做市系买入票（boughtByPointType ∈ 三个做市类型）
    const REACHED_FAST = { tokenAgeAtMcap40Sec: 0, boughtByPointType: 'market_maker_regular_pit' };
    for (const cap of [40, 40.01, 55, 100]) {
        ok(at(cap, REACHED_FAST).pointType.type === 'mega_cap'
            && !at(cap, { ...REACHED_FAST, ...FAME }, null).blocked && at(cap, { ...REACHED_FAST, ...FAME }, null).rule === null
            && rowOf(at(cap, { ...REACHED_FAST, ...FAME }, null), 'famous_hold').activated === false
            && !at(cap, { ...REACHED_FAST, ...SMART }, null).blocked && rowOf(at(cap, { ...REACHED_FAST, ...SMART }, null), 'smart_hold').activated === false
            && !at(cap, { ...REACHED_FAST, ...MACHINE }, null).blocked && rowOf(at(cap, { ...REACHED_FAST, ...MACHINE }, null), 'machine_hold').activated === false
            && ['famous_hold', 'smart_hold', 'machine_hold'].every((id) => rowOf(at(cap, { ...REACHED_FAST, ...FAME, ...SMART, ...MACHINE }, null), id).hit === true),
            `C4b ★SPT6 市值 ${cap}（mega_cap，首达票龄≤180s）：famous / 聪明钱 / 机器三个在场门不激活→放行（判据照算 hit 留痕、offBy=policy_skip）；<40 照旧拦（C4）`);
    }
    // SPT6 续二反证：后期才首达 40 BNB（首达票龄 >180 秒）或键缺席（null 比较恒 false）→ 落 ultra_cap 原规则，famous 照拦
    for (const extra of [{ tokenAgeAtMcap40Sec: 180.01 }, { tokenAgeAtMcap40Sec: 1000 }, {}]) {
        const frame = { boughtByPointType: 'market_maker_regular_pit', ...extra, ...FAME };
        const rLate = at(50, frame, null);
        ok(rLate.pointType.type === 'ultra_cap' && rLate.blocked && rLate.rule === 'famous_hold'
            && rowOf(rLate, 'famous_hold').activated === true,
            `C4b2 ★SPT6 续二「后期到达 40 BNB 保持原规则」（做市票，${JSON.stringify(extra)}，市值 50 + famous 在场）→ 落 ultra_cap、famous_hold 照拦`);
    }
    // SPT6 续三 ★（2026-12-16 用户「这个策略是只针对做市票的吗？上涨占住臂应该不被影响才对」）：
    // 非做市买入类型（高点站住 / 持续上涨 / 买入类型缺失）即使市值 50 ∧ 首达票龄 0s 也落 ultra_cap、famous 照拦
    for (const bpt of ['high_hold_retail', 'steady_trend_climb', null]) {
        const frame = { tokenAgeAtMcap40Sec: 0, ...FAME };
        if (bpt !== null) frame.boughtByPointType = bpt;
        const rNon = at(50, frame, null);
        ok(rNon.pointType.type === 'ultra_cap' && rNon.blocked && rNon.rule === 'famous_hold'
            && rowOf(rNon, 'famous_hold').activated === true,
            `C4b3 ★SPT6 续三 非做市买入类型 ${bpt === null ? '（缺失）' : bpt} ∧ 市值 50 ∧ 首达票龄 0s ∧ famous 在场 → 落 ultra_cap、famous_hold 照拦（不受 mega_cap 豁免影响）`);
    }
    // SPT6 下强下跌趋势门仍激活（只放开在场门）——下跌止损腿帧（leg 引用 fallLegSec）同 30s·30% 线
    {
        const rWeakSD = at(50, { ...REACHED_FAST, marketCap: 50, profitPercent: 30, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 12 },
            { id: 'tls', condition: 'fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15' });
        ok(rWeakSD.pointType.type === 'mega_cap' && rWeakSD.blocked && rWeakSD.rule === 'strong_downtrend_hold'
            && rowOf(rWeakSD, 'strong_downtrend_hold').activated === true,
            'C4c ★SPT6 mega_cap 强下跌趋势门照旧激活（30s·30% 线，沿用超高档）：弱下跌腿仍被过滤（只放开在场门）');
    }
    ok(at(10, { ...FAME, ...SMART }, null).rule === 'famous_hold', 'C5 中等档 famous 与聪明钱同时在场：链序 famous 先');
    // ── M1~M4 ★T300 D7 machineHold 缺省关在门层的事故现场反证（2026-12-04 用户裁定）──
    {
        const DEF = norm({ enabled: true }); // 段缺席=缺省关（C4 夹具是显式开的，这里不能用 CFG）
        const rm = SGL.judgeSellGateLayer(DEF, { marketCap: 27, ...MACHINE }, null);
        const row = rowOf(rm, 'machine_hold');
        ok(rm.blocked === false && rm.rule === null, 'M1 ★缺省配置下超高市值（policy 激活该门）+ 机器净买 0.5 ∧ chg30 −2 → 不拦（C4 同帧显式开=拦；改回缺省开即复现拦截）');
        ok(row && row.hit === true && row.activated === false && row.blocked === false && row.offBy.join() === 'config_off',
            'M2 门行三元组如实留痕：hit=true（判据照算）/ activated=false / blocked=false / offBy=config_off（页面「命中·未参与决策」）', row && { hit: row.hit, act: row.activated, off: row.offBy });
        ok(DEF.machineHold.enabled === false && DEF.smartHold.enabled === true && DEF.recoveryHold.enabled === true,
            'M3 缺省关只动 machineHold（smartHold / recoveryHold 缺省仍开）');
        const rOn = SGL.judgeSellGateLayer(norm({ enabled: true, machineHold: {} }), { marketCap: 27, ...MACHINE }, null);
        ok(rOn.blocked === true && rOn.rule === 'machine_hold', 'M4 显式写空段 {machineHold:{}} = 开（段在场即开，阈值缺省 0.2/0）→ 照拦');
    }
    const frozen = { peakProfitPct: 118, currentVsLaunchPct: 20, chg5Pct: 3 };
    ok(at(5, frozen, null).rule === 'recovery_hold' && at(7, frozen, null).rule === 'recovery_hold'
        && rowOf(at(7, frozen, null), 'recovery_hold').activated === true,
        'C6 低位回涨门在地板 / 低市值档同样激活并拦截（用户裁定五档保留）');
    const cfgNoSmart = norm({ enabled: true, smartHold: { enabled: false } });
    const r8 = SGL.judgeSellGateLayer(cfgNoSmart, { marketCap: 20, ...SMART }, null);
    ok(!r8.blocked && rowOf(r8, 'smart_hold').hit === true && rowOf(r8, 'smart_hold').offBy.join() === 'config_off',
        'C8 实验级 smartHold.enabled:false：高市值档聪明钱在场也放行（offBy=config_off）');
    const lowD = { marketCap: 7, profitPercent: 80, currentVsLaunchPct: 5, ...FAME };
    ok(Legacy.judgeFactorSellFilter(CFG, lowD, null).blocked === true
        && SGL.judgeSellGateLayer(CFG, lowD, null).blocked === false,
        'C9 行为变更留证：市值 7 + 浮盈 80% + famous 在场——旧链按浮盈拦，SPT2 按市值放行');
    const midD = { marketCap: 10, profitPercent: -10, currentVsLaunchPct: 80, ...SMART };
    ok(Legacy.judgeFactorSellFilter(CFG, midD, null).rule === 'smart_hold'
        && SGL.judgeSellGateLayer(CFG, midD, null).blocked === false,
        'C10 行为变更留证：市值 10 + 仅聪明钱在场——旧链拦，SPT2 中等档放行');
    const cfgLines = norm({ enabled: true, famousHold: { minProfitPct: 100, almostLaunchPct: 200 } });
    const rLow = SGL.judgeSellGateLayer(cfgLines, { marketCap: 7, ...FAME }, null);
    const rHigh = SGL.judgeSellGateLayer(cfgLines, { marketCap: 20, ...FAME }, null);
    ok(!rLow.blocked && rHigh.blocked && rLow.pointType.type === 'low_cap' && rHigh.pointType.type === 'high_cap',
        'C11 famousHold.minProfitPct / almostLaunchPct 不再影响卖出门控（只看市值）');
    ok(SGL.SELL_GATE_LAYER_VERSION === 'SG7' && SPTR.SELL_POINT_TYPE_VERSION === 'SPT6' // SPT6=极高市值档；SPT4=T313 做市币止损档认两个做市买入类型
        && at(20, {}, null).gateLayer.sellPointType.version === 'SPT6',
        'C12 版本：门层留痕形状 SG7（通过门 weak_zhuang + 七过滤门），分类版本 SPT2 随 sellGateLayer.sellPointType 落档');
}

// ── D. 不变式 ────────────────────────────────────────────────────────────────
console.log('D. 不变式（随机 policy 下）');
{
    const DIMS = ['famousHold', 'smartHold', 'machineHold', 'recoveryHold'];
    // T29X：检测腿变体（通过门 weak_zhuang 的 binding）——只混进 D 段不变式帧，不进 LEG_VARIANTS（B 段对拍锁的是
    // 前五门判据与合成逻辑，通过门是 B 段对拍之外的新门；检测腿在旧链恒不拦，混进 B 段会破坏对拍）
    const DETECTION_LEGS = [
        { id: 'wz-det', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' },
        { id: 'wz-det-other', sellKind: 'detection', passGate: 'other_form', condition: 'realHoldDuration >= 60' },
    ];
    // T265 续三：第八门读取的键（市值档 + 卖出评估时刻近 30s 成交额 + 小亏带浮盈）只加进 D 段随机帧——B 段对拍帧集不变
    const CAPS = [undefined, 5, 7, 8.1, 10, 13.39, 13.4, 27];
    const ACT30 = [undefined, 0, 0.4899, 0.49, 1, 3];
    const PPS = [-9.99, -5, -1, -10, -10.01, -15];
    const rnd = rng(1129);
    const N = 300000;
    let invFail = 0;
    let hitDrift = 0;
    let checkedBlocked = 0;
    for (let i = 0; i < N; i++) {
        const cfg = CFG_VARIANTS[Math.floor(rnd() * CFG_VARIANTS.length)];
        let leg = (rnd() < 0.2)
            ? DETECTION_LEGS[Math.floor(rnd() * DETECTION_LEGS.length)]
            : LEG_VARIANTS[Math.floor(rnd() * LEG_VARIANTS.length)];
        const f = randomFrame(rnd);
        // T269：冲高落袋腿（尖刺上涨签名）以固定概率混进腿变体（B 段对拍帧集不变）
        if (rnd() < 0.2) leg = rnd() < 0.7 ? SPIKE_LEG : { id: 'spk-down', conditionText: 'profitPercent > 100 AND chg5Pct < 0 AND chg30Pct < 0' };
        // T29X：通过门判据读取键（弱庄 latch / 近 30s 成交额）随机注入——检测腿走通过门 hit/blocked 两分支
        const wzv = [undefined, 0, 1][Math.floor(rnd() * 3)];
        if (wzv !== undefined) f.entryWeakZhuangShape = wzv;
        // T269：直线砸盘豁免读取的键（腿内任意 3 秒窗口最大跌幅）
        const d3 = [undefined, 0, 5, 19.99, 20, 24.99, 25, 27.3, 40][Math.floor(rnd() * 9)];
        if (d3 !== undefined) f.fallLegMaxDrop3sPct = d3;
        // T270：最近一笔 tick 是否买入（第六门 blockIfBuyTick 读；B 段对拍帧集不变）
        const tb = [undefined, 0, 1][Math.floor(rnd() * 3)];
        if (tb !== undefined) f.anchorTickIsBuy = tb;
        const cap = CAPS[Math.floor(rnd() * CAPS.length)];
        if (cap !== undefined) f.marketCap = cap;
        const a30 = ACT30[Math.floor(rnd() * ACT30.length)];
        if (a30 !== undefined) f.actTotalBnb30s = a30;
        if (rnd() < 0.3) f.profitPercent = PPS[Math.floor(rnd() * PPS.length)];
        const SD = [{ minLegSec: 15, minDepthPct: 15 }, { minLegSec: 30, minDepthPct: 20 }, { minLegSec: 30, minDepthPct: 30 }];
        // T270：未设强度线的过滤臂形状（注册表缺省未列——显式写才启用；随机帧只锁不变式）
        const SDA = [{ blockIfUptrend: true }, { blockIfBuyTick: true }, { blockIfUptrend: true, blockIfBuyTick: true }];
        // T265 续二：第七门参数 / 强度线 blockIfUptrend 也随机
        const SQ = [{ mode: 'filter' }, { mode: 'extend', extendIdleSec: 120 }, { mode: 'extend', extendIdleSec: 90 }, { lowActBnb30s: 1, maxDrawdownPct: 5 }];
        const mkPolicy = () => {
            const p = {};
            for (const d of DIMS) if (rnd() < 0.4) p[d] = 'skip';
            if (rnd() < 0.5) p.strongDowntrend = SD[Math.floor(rnd() * SD.length)];
            if (rnd() < 0.4) p.stallQuietHold = 'skip';
            else if (rnd() < 0.5) p.stallQuietHold = SQ[Math.floor(rnd() * SQ.length)];
            if (p.strongDowntrend && rnd() < 0.5) p.strongDowntrend = { ...p.strongDowntrend, blockIfUptrend: true };
            // T270：未设强度线只开过滤臂（低 / 地板市值形状）+ 最近一笔买入臂也随机
            if (rnd() < 0.25) p.strongDowntrend = SDA[Math.floor(rnd() * SDA.length)];
            if (p.strongDowntrend && p.strongDowntrend !== 'skip' && rnd() < 0.5) p.strongDowntrend = { ...p.strongDowntrend, blockIfBuyTick: true };
            // T265 续三：第八门开关 / 参数也随机
            const AH = [{ minActBnb30s: 0.49, maxLossPct: 10 }, { minActBnb30s: 0.99, maxLossPct: 5 }, { maxLossPct: 20 }, { minActBnb30s: 0.3 }];
            if (rnd() < 0.4) p.activityHold = 'skip';
            else if (rnd() < 0.6) p.activityHold = AH[Math.floor(rnd() * AH.length)];
            // T269：直线砸盘豁免线 / 冲高落袋腿豁免开关也随机
            if (p.strongDowntrend && p.strongDowntrend !== 'skip' && rnd() < 0.5) p.strongDowntrend = { ...p.strongDowntrend, dumpDropPct: [20, 25, 30][Math.floor(rnd() * 3)] };
            if (rnd() < 0.5) p.spikeExempt = rnd() < 0.6 ? 'active' : 'skip';
            return p;
        };
        const p1 = mkPolicy(); const p2 = mkPolicy();
        const d1 = SGL.decideSellGateLayer({ cfg, factors: f, leg, policy: p1 });
        const d2 = SGL.decideSellGateLayer({ cfg, factors: f, leg, policy: p2 });
        const rows = d1.rows;
        const good = d1.pass === !rows.some((r) => r.blocked)
            && rows.length === 8
            && rows.every((r, k) => r.id === SGL.SELL_GATE_CHAIN[k]
                && (r.kind === 'pass' ? (r.blocked === (r.activated && !r.hit)) : (r.blocked === (r.hit && r.activated)))
                && (!r.exempt || r.hit === false))
            && (d1.rule === (rows.find((r) => r.blocked) || { id: null }).id)
            && d1.summary.total === 8
            && d1.summary.blocked === rows.filter((r) => r.blocked).length
            && d1.summary.activated === rows.filter((r) => r.activated).length
            && d1.summary.hit === rows.filter((r) => r.hit).length
            && d1.summary.exempt === rows.filter((r) => r.exempt).length
            // 通过门（第 0 行）判据与 policy 无关；famous/聪明钱/机器（第 1~3 行）在冲高落袋腿上
            // 随 spikeExempt 开关改变 hit；recovery（第 4 行）与 policy 无关；第七门（第 5 行）依赖断流过滤参数、
            // 强下跌趋势门（第 6 行）依赖强度线、第八门（第 7 行）依赖 activityHold 参数——对应维度相同的两次随机才要求该门 hit 相同
            && rows.every((r, k) => r.hit === d2.rows[k].hit
                || (k === 5 && JSON.stringify(p1.stallQuietHold) !== JSON.stringify(p2.stallQuietHold))
                || (k === 6 && JSON.stringify(p1.strongDowntrend) !== JSON.stringify(p2.strongDowntrend))
                || (k === 7 && JSON.stringify(p1.activityHold) !== JSON.stringify(p2.activityHold))
                // T269：三个在场门（第 1~3 行）在冲高落袋腿上随 spikeExempt 开关改变 hit
                || (k >= 1 && k <= 3 && p1.spikeExempt !== p2.spikeExempt));
        if (!good) { invFail++; if (checkedBlocked === 0 && rows.some((r) => r.blocked)) checkedBlocked = -1; }
        if (rows.some((r) => r.blocked)) checkedBlocked++;
        // 引擎入口 judgeSellGateLayer ≡ decideSellGateLayer(本帧归类类型的注册表 policy)：七门 hit 逐门相同
        // （前四门判据与 policy 无关；第六~八门取该类型的 policy 参数）
        if (i % 97 === 0 && cfg && cfg.famousHold) {
            const j = SGL.judgeSellGateLayer(cfg, f, leg);
            const pt = SPTR.classifySellPointType(f);
            const dd = SGL.decideSellGateLayer({ cfg, factors: f, leg, policy: pt ? pt.policy : null });
            if (j.gateLayer && j.gateLayer.rows.some((r, k) => r.hit !== dd.rows[k].hit)) hitDrift++;
        }
    }
    ok(invFail === 0, `D1 ${N} 帧随机 policy（含第七门开关/模式/参数、blockIfUptrend、第八门开关/参数、T269 直线砸盘豁免线与冲高落袋腿豁免开关、T270 未设强度线的过滤臂与 blockIfBuyTick、T29X 检测腿与通过门判据键；腿含冲高落袋腿与检测腿）：pass===!some(blocked) / 过滤门 blocked===hit∧activated·通过门 blocked===activated∧!hit / 豁免行不计命中 / 链序首拦=rule / 汇总自洽 / 八门不变式（通过门·recovery 与 policy 无关；第 1~3 行只在 spikeExempt 不同时可变；第 5~7 行依赖各自维度）（失败 ${invFail}）`);
    ok(hitDrift === 0, 'D2 引擎入口（注册表 policy）与决策核直调（同一 policy）八门 hit 逐门相同');
    ok(checkedBlocked > 0, `D3 不变式样本含拦截帧（${checkedBlocked}）`);
}

// ── E. 现场反证 ──────────────────────────────────────────────────────────────
console.log('E. 现场反证');
{
    const rowOf = (res, id) => res.gateLayer.rows.find((r) => r.id === id);
    const FAME = { sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 };
    const SMART = { sinceLastSmartBigBuySec: 5, recentSmartSellBnb: 0 };
    const at = (cap, extra, leg) => SGL.judgeSellGateLayer(CFG, { marketCap: cap, ...extra }, leg);
    // E1 T233：断流期价格键冻结的「峰≥80 ∧ 低位 ∧ 回涨」帧——普通腿被低位回涨门拦，断流腿不被拦
    const frozen = { marketCap: 7, profitPercent: 20.25, peakProfitPct: 118, currentVsLaunchPct: 20, chg5Pct: 3 };
    const rNorm = at(7, frozen, { id: 'p11', condition: 'peakProfitPct >= 80' });
    const rStall = at(7, frozen, { id: 'stall', condition: STALL_TXT });
    ok(rNorm.blocked && rNorm.rule === 'recovery_hold' && rowOf(rNorm, 'recovery_hold').blocked === true,
        'E1a 普通腿冻结帧 → recovery_hold 拦（低市值档低位回涨门仍激活）');
    ok(!rStall.blocked && rowOf(rStall, 'recovery_hold').hit === false
        && rowOf(rStall, 'recovery_hold').activated === true
        && /T233/.test(rowOf(rStall, 'recovery_hold').triggerRule),
        'E1b 断流腿同帧 → 不拦（门仍激活，判据内按腿签名豁免并留痕 T233）');
    // E2 SPT3 GLEAF 帧：做市币深回撤档（boughtByPointType==mm ∧ drawdown≤-50）→ famous/聪明钱/机器 三门不激活=skip → 破位卖不因大户在场被拦
    const gleaf = { boughtByPointType: 'market_maker_rhythm_pit', profitPercent: -64.09, drawdownFromHighestSinceLastBuy: -64, idleSecSinceLastSubstantialTick: 90,
        currentVsLaunchPct: 30, ...FAME, ...SMART };
    const rg = at(20, gleaf, { id: 'p11', condition: 'peakProfitPct >= 80' });
    ok(!rg.blocked && rg.pointType.type === 'market_maker_loss'
        && rowOf(rg, 'famous_hold').activated === false && rowOf(rg, 'smart_hold').activated === false
        && rowOf(rg, 'machine_hold').activated === false,
        'E2 SPT3 GLEAF 帧：做市币深回撤档（famous/聪明钱/机器 三门不激活=skip）→ 破位卖不因大户在场被拦');
    // E2b ★SPT4（T313 做市识别两版并存）：同一帧换成「普通做市币」market_maker_regular_pit → 逐位相同（做市专属档对两版一视同仁）
    const gleafNew = { ...gleaf, boughtByPointType: 'market_maker_regular_pit' };
    const rgNew = at(20, gleafNew, { id: 'p11', condition: 'peakProfitPct >= 80' });
    const rowKey = (r) => [r.id, r.hit, r.activated, r.blocked, r.exempt || null];
    ok(!rgNew.blocked && rgNew.pointType.type === 'market_maker_loss' && rgNew.pointType.version === 'SPT6'
        && rowOf(rgNew, 'famous_hold').activated === false && rowOf(rgNew, 'smart_hold').activated === false
        && rowOf(rgNew, 'machine_hold').activated === false
        && JSON.stringify(rgNew.gateLayer.rows.map(rowKey)) === JSON.stringify(rg.gateLayer.rows.map(rowKey)),
        'E2b ★SPT4 普通做市币同帧：同样落做市币止损档、八行 hit/activated/blocked/exempt 与强势做市币逐位相同');
    // E2c 反证：同一帧换成非做市买入类型 → 不落做市币档、在场门照常激活（做市专属档只认做市类型清单）
    const rgOther = at(20, { ...gleaf, boughtByPointType: 'steady_trend_climb' }, { id: 'p11', condition: 'peakProfitPct >= 80' });
    ok(rgOther.pointType.type !== 'market_maker_loss' && rowOf(rgOther, 'famous_hold').activated === true && rowOf(rgOther, 'smart_hold').activated === true,
        'E2c ★非做市买入类型同帧：不落做市币止损档、famous/聪明钱在场门照常激活（SPT4 只扩做市类型清单）');
    // E3 T257b：下跌趋势确认 ∧ 亏损 → 无签名腿的 famous/聪明钱不拦
    const dt = { profitPercent: -15, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, ...FAME, currentVsLaunchPct: 15 };
    const rd = at(20, dt, { id: 'p11', condition: 'peakProfitPct >= 80' });
    ok(!rd.blocked && rd.pointType.type === 'high_cap' && rowOf(rd, 'famous_hold').activated === true
        && rowOf(rd, 'famous_hold').hit === false && rowOf(rd, 'famous_hold').exempt === 'downtrend_confirmed',
        'E3 T257b 帧：高市值档已激活 famous 门，仍被「下跌趋势确认 ∧ 亏损」豁免');
    // E3b T265 线值边界（深度线 12→15，与包内下跌止损A 腿同线）：14.99 照拦 / 15 豁免 / 旧线 12 照拦
    for (const [depth, exempt] of [[14.99, false], [12, false], [15, true]]) {
        const rb = at(20, { ...dt, fallLegDepthPctAfterEntry: depth }, { id: 'p11', condition: 'peakProfitPct >= 80' });
        ok(rb.pointType.type === 'high_cap' && rowOf(rb, 'famous_hold').activated === true
            && (exempt ? (!rb.blocked && rowOf(rb, 'famous_hold').exempt === 'downtrend_confirmed')
                : (rb.blocked && rowOf(rb, 'famous_hold').hit === true && rowOf(rb, 'famous_hold').exempt === null)),
            `E3b T265 T257b 深度线：fallLegDepthPct ${depth} → ${exempt ? '豁免' : '照拦 famous_hold'}`);
    }
    // E4 T257 腿签名：下跌趋势确认腿本身不被 famous/聪明钱门拦（SG2 起超高市值档另有强下跌趋势门——
    // 本帧给够强的下跌腿 40s·35%，使放行只归因于 T257 豁免；I 段专测强下跌趋势门）
    const rf = at(30, { profitPercent: 105, ...FAME, fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 35 }, { id: 'tls', condition: FALL_TXT });
    ok(!rf.blocked && rf.pointType.type === 'ultra_cap' && rowOf(rf, 'famous_hold').hit === false
        && /T257/.test(rowOf(rf, 'famous_hold').triggerRule),
        'E4 T257 下跌趋势确认腿：超高市值档仍不被 famous 门拦（判据内按腿签名豁免；下跌腿 40s·35% 够强）');
    const rfWeak = at(30, { profitPercent: 105, ...FAME, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 12 }, { id: 'tls', condition: FALL_TXT });
    ok(rfWeak.blocked === true && rfWeak.rule === 'strong_downtrend_hold' && rowOf(rfWeak, 'famous_hold').blocked === false
        && rowOf(rfWeak, 'famous_hold').hit === false,
        'E4b 同帧弱下跌（15s·12%）：超高市值档被强下跌趋势门过滤（SG2）——famous 门照旧不拦 T257 腿');
    // E5 T219 低价建仓止盈（高市值档 famous 门激活，仍豁免）
    const ce = { profitPercent: 30, sinceEntryFamousNearLaunchBuyBnb: 0.25, recentFamousSellBnb: 0.1, sinceLastFamousBigBuySec: 5 };
    const rc = at(20, ce, null);
    ok(!rc.blocked && rowOf(rc, 'famous_hold').exempt === 'famous_cheap_exit', 'E5 T219 famous 低价建仓止盈豁免留痕（高市值档）');
    // E7 T246 线值行为探针（market_maker_loss 停用 → 回落高市值档 famous 门激活；T246 豁免兜底仍生效）
    const actNoMM = SPTR.effectiveSellPointTypeActive({ market_maker_loss: false });
    const atNoMM = (cap, extra, leg) => SGL.judgeSellGateLayer(CFG, { marketCap: cap, ...extra }, leg, actNoMM);
    const base = { boughtByPointType: 'market_maker_rhythm_pit', profitPercent: -5, currentVsLaunchPct: 15, ...FAME };
    const probe = (extra) => atNoMM(20, { ...base, ...extra }, null).blocked;
    ok(probe({ blockGapLe1Pct64: 75 }) === true && probe({ blockGapLe1Pct64: 74.99 }) === false
        && probe({ idleSecSinceLastSubstantialTick: 55 }) === false && probe({ idleSecSinceLastSubstantialTick: 54.99 }) === true,
        'E7 T246 线值（market_maker_loss 停用回落高市值档时兜底生效）：gap64=75 不豁免/74.99 豁免；idle=55 豁免/54.99 不豁免');
    // E8 留痕段形状
    const rn = at(7, FAME, null);
    const g = rn.gateLayer;
    ok(g.v === 'SG7' && g.pass === true && g.primary === null && Array.isArray(g.rows) && g.rows.length === 8
        && g.sellPointType.type === 'low_cap' && g.sellPointType.version === 'SPT6'
        && rn.pointType.note.includes('BNB') && rn.pointType.snapshot.marketCap === 7
        && rn.pointType.policy === SPTR.SELL_POINT_TYPES.find((t) => t.id === 'low_cap').policy
        && g.activation && g.summary.total === 8 && g.rows.every((r) => typeof r.value === 'string' && typeof r.line === 'string'
            && typeof r.label === 'string' && Array.isArray(r.offBy)),
        'E8 metadata.sellGateLayer 形状（v=SG7/pass/primary/sellPointType(SPT2，带有效 policy)/activation/summary/rows 八行带 label·value·line·offBy；分类产物带美元备注与 marketCap 快照）');
    // E9 配置关/缺段：恒放行无留痕
    const r0 = SGL.judgeSellGateLayer(null, { marketCap: 7, ...FAME }, null);
    const r0b = SGL.judgeSellGateLayer({}, { marketCap: 7, ...FAME }, null);
    const r0c = SGL.judgeSellGateLayer(norm({ enabled: false }), { marketCap: 7, ...FAME }, null);
    ok(!r0.blocked && r0.rule === null && r0.info === null && r0.gateLayer === null && r0.pointType === null
        && !r0b.blocked && r0b.gateLayer === null && !r0c.blocked && r0c.gateLayer === null,
        'E9 配置 null / 缺 famousHold 段 / enabled:false → 恒放行且无留痕段');
}

// ── F. 引擎包装层 ────────────────────────────────────────────────────────────
console.log('F. 引擎包装层');
{
    const { AbstractTradingEngine } = require('../src/trading-engine/core/AbstractTradingEngine');
    const logs = [];
    const warns = [];
    const persisted = [];
    const eng = Object.create(AbstractTradingEngine.prototype);
    eng._experimentId = 'test-sg';
    // 刻意只给 info / warn（与既有单测的裸对象同款）——包装层不得调用 this.logger.error 或 this 上的其它方法
    eng.logger = { info: (...a) => logs.push(a.join(' ')), warn: (...a) => warns.push(a.join(' ')) };
    eng._persistFactorSellFilterSignal = async (token, strategy, factors, res, nowTs) => { persisted.push({ res, nowTs }); };
    const token = { token: '0xabc', symbol: 'TST' };
    const leg = { id: 'sell_3_7', name: 'P7', condition: 'profitPercent > 100' };
    const hitF = { marketCap: 20, profitPercent: 105.6, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 };

    eng._factorSellFilterCfg = null;
    const off = eng._factorSellFilterEvaluate(token, leg, hitF, 1);
    ok(off.blocked === false && off.rule === null && off.info === null && !('gateLayer' in off) && !('pointType' in off)
        && persisted.length === 0,
        'F1 配置关：返回形状与旧包装层逐键相同，无 gateLayer / pointType 键');

    eng._factorSellFilterCfg = CFG;
    const b1 = eng._factorSellFilterEvaluate(token, leg, hitF, 123456);
    ok(b1.blocked && b1.rule === 'famous_hold' && b1.gateLayer.pass === false && b1.gateLayer.primary.gate === 'famous_hold'
        && b1.pointType.type === 'high_cap' && b1.info && b1.info.recentFamousSellBnb === 0.287,
        'F2 拦截：blocked/rule 出新核，info 为旧形状，带 pointType + gateLayer');
    ok(persisted.length === 1 && persisted[0].res.gateLayer === b1.gateLayer && persisted[0].nowTs === 123456
        && logs.length === 1 && logs[0].includes('famous_hold'),
        'F3 首次拦截：落行桩收到带门层的 res（虚拟时钟透传）+ 一条日志');
    eng._factorSellFilterEvaluate(token, leg, hitF, 124000);
    eng._factorSellFilterEvaluate(token, leg, hitF, 125000);
    ok(persisted.length === 1 && logs.length === 1, 'F4 持续拦截去重（日志+落行同 key）');
    const p1 = eng._factorSellFilterEvaluate(token, leg, { ...hitF, marketCap: 7 }, 130000);
    ok(p1.blocked === false && p1.gateLayer.pass === true && p1.pointType.type === 'low_cap'
        && logs.length === 1 && persisted.length === 1 && warns.length === 0,
        'F5 放行：带门层留痕，日志/落行条数不变（放行路径零日志）');
    eng._factorSellFilterEvaluate(token, leg, hitF, 140000);
    ok(persisted.length === 2 && logs.length === 2, 'F6 放行后重置，再拦截重落（去重键被放行清除）');

    // F7 实验级类型停用=门控杠杆：停用 high_cap 后市值 20 的聪明钱在场不再拦（回落中等档，只被 famous 拦）
    const leverF = { marketCap: 20, profitPercent: -10, sinceLastSmartBigBuySec: 2, recentSmartSellBnb: 0 };
    eng._sellPointTypeActiveById = SPTR.effectiveSellPointTypeActive({ high_cap: false });
    const lv = eng._factorSellFilterEvaluate(token, leg, leverF, 200000);
    eng._sellPointTypeActiveById = SPTR.effectiveSellPointTypeActive(null);
    const lvDefault = eng._factorSellFilterEvaluate(token, leg, leverF, 200001);
    ok(!lv.blocked && lv.pointType.type === 'mid_cap' && lvDefault.blocked && lvDefault.rule === 'smart_hold',
        'F7 实验级停用 high_cap：同帧由拦变放（类型 policy 生效）；恢复缺省即拦');

    // F7b T265 续二：实验级类型 policy 覆盖（config.sellPointTypes.policy）经包装层透传——同一断流信号第七门由拦变放
    const quietF = { marketCap: 7, profitPercent: 1, idleSecSinceLastSubstantialTick: 60, entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1 };
    const quietLeg = { id: 'sell_0_0', name: '断流止损', condition: STALL_TXT };
    eng._sellPointTypePolicyById = null;
    const qDefault = eng._factorSellFilterEvaluate(token, quietLeg, quietF, 299999); // 缺省：第七门关（A/B 否证）
    eng._sellPointTypePolicyById = SPTR.resolveSellPointTypePolicyOverride({ '*': { stallQuietHold: { mode: 'filter' } } });
    const qOn = eng._factorSellFilterEvaluate(token, quietLeg, quietF, 300000);
    eng._sellPointTypePolicyById = SPTR.resolveSellPointTypePolicyOverride({ '*': { stallQuietHold: 'skip' } });
    const qOff = eng._factorSellFilterEvaluate(token, quietLeg, quietF, 300001);
    const qMid = eng._factorSellFilterEvaluate(token, { id: 'sell_2_1', condition: 'fallLegSec >= 15 AND fallLegDepthPct >= 15' },
        { marketCap: 10, profitPercent: 5, fallLegSecAfterEntry: 25, fallLegDepthPctAfterEntry: 20, chg5Pct: 3 }, 300002);
    eng._sellPointTypePolicyById = SPTR.resolveSellPointTypePolicyOverride({ mid_cap: { strongDowntrend: { minLegSec: 15, minDepthPct: 15 } } });
    const qMid2 = eng._factorSellFilterEvaluate(token, { id: 'sell_2_1', condition: 'fallLegSec >= 15 AND fallLegDepthPct >= 15' },
        { marketCap: 10, profitPercent: 5, fallLegSecAfterEntry: 25, fallLegDepthPctAfterEntry: 20, chg5Pct: 3 }, 300003);
    eng._sellPointTypePolicyById = null;
    ok(qOn.blocked && qOn.rule === 'stall_quiet_hold' && !qOff.blocked && qOff.rule === null
        && qOff.gateLayer.activation.stallQuietHold === 'skip' && qOff.pointType.policy.stallQuietHold === 'skip'
        && qOn.pointType.policy.stallQuietHold.mode === 'filter',
        'F7b ★ 实验级 policy 覆盖经包装层透传：同一低活跃未跌的断流信号——显式启用（filter）被第七门拦、覆盖 skip 后放行（分类产物带有效 policy）');
    ok(!qDefault.blocked && qDefault.rule === null && qDefault.gateLayer.activation.stallQuietHold === 'skip'
        && qDefault.gateLayer.rows.find((r) => r.id === 'stall_quiet_hold').hit === true
        && qDefault.gateLayer.rows.find((r) => r.id === 'stall_quiet_hold').offBy.join(',') === 'policy_skip',
        'F7b2 ★ 缺省（无覆盖）：第七门不激活——断流止损照常放行；原始判定照算留痕（命中·未激活）');
    ok(qMid.blocked && qMid.rule === 'strong_downtrend_hold' && !qMid2.blocked && qMid2.rule === null
        && qMid2.pointType.policy.strongDowntrend.blockIfUptrend === undefined,
        'F7c ★ 实验级覆盖强度线（对象维度整体覆盖）：中等市值 25s·20% 短线在涨——注册表线（带 blockIfUptrend）拦、覆盖成不带 blockIfUptrend 的线后放行');

    // F8 _persistFactorSellFilterSignal：新段落行 + 手构 res 零污染
    const tsPath = require.resolve('../src/trading-engine/entities/TradeSignal');
    const origTS = require.cache[tsPath];
    const saved = [];
    require.cache[tsPath] = { id: tsPath, filename: tsPath, loaded: true,
        exports: { TradeSignal: class FakeTS { constructor(d) { saved.push(d); } async save() {} } } };
    try {
        const eng2 = Object.create(AbstractTradingEngine.prototype);
        eng2._experimentId = 'test-sg';
        const res = SGL.judgeSellGateLayer(CFG, hitF, leg);
        // _persist 内 TradeSignal 构造在首个 await 之前同步执行——调用后即可断言 saved；
        // 返回的 promise（桩 save）挂 catch 防未处理拒绝
        eng2._persistFactorSellFilterSignal(token, leg, hitF, res, 999).catch(() => {});
        ok(saved[0].metadata.sellGateLayer === res.gateLayer && saved[0].metadata.sellPointType === res.pointType
            && saved[0].metadata.factorSellFilter === res.info && saved[0].metadata.execution_status === 'blocked'
            && saved[0].metadata.strategyId === 'sell_3_7' && saved[0].executed === false,
            'F8a 拦截行同时带 sellPointType / sellGateLayer 与旧 factorSellFilter 段');
        eng2._persistFactorSellFilterSignal(token, { id: 'x', condition: 'profitPercent > 1' }, hitF, { rule: 'famous_hold', info: {} }, 1000).catch(() => {});
        ok(!('sellGateLayer' in saved[1].metadata) && !('sellPointType' in saved[1].metadata)
            && saved[1].metadata.factorSellFilter !== undefined,
            'F8b 手构 res（无门层）不落新键——历史形状零污染');
    } finally {
        if (origTS) require.cache[tsPath] = origTS; else delete require.cache[tsPath];
    }
}

// ── G. 接线源码锁 ────────────────────────────────────────────────────────────
console.log('G. 接线源码锁');
{
    const FM = SRC('src/trading-engine/implementations/FourMemeWssTradingEngine.js');
    const BT = SRC('src/trading-engine/implementations/BacktestEngine.js');
    const AB = SRC('src/trading-engine/core/AbstractTradingEngine.js');
    const count = (s, sub) => s.split(sub).length - 1;
    // T263：两挂点在第 5（回测第 6）参门层产物之后多带去抖留痕尾参（旁路 {mode:'bypass'} / 确认窗 trace）
    ok(count(FM, '_emitSellSignal(token, strategy, factors, tick, fsf, sellDebounceBypassTrace())') === 1
        && count(FM, '_emitSellSignal(token, strategy, factors, null, fsf, trace)') === 1,
        'G1 实时引擎两挂点（首评旁路路径 + fire 重评）把门层结果与去抖留痕传进 _emitSellSignal');
    ok(count(BT, '_emitSellSignal(token, strategy, factors, nowTs, tick, fsf, sellDebounceBypassTrace())') === 1
        && count(BT, '_emitSellSignal(token, strategy, factors, nowTs, null, fsf, trace)') === 1,
        'G2 回测引擎两挂点同款');
    const metaLine = 'sellPointType: sellGate.pointType, sellGateLayer: sellGate.gateLayer';
    const traceLine = '...(debounce ? { sellDebounce: debounce } : {})';
    ok(FM.includes('async _emitSellSignal(token, strategy, factors, tick, sellGate = null, debounce = null)') && FM.includes(metaLine)
        && FM.includes(traceLine),
        'G3 实时 _emitSellSignal：可选尾参 + signal.metadata 透传两段 + T263 去抖留痕段');
    ok(BT.includes('async _emitSellSignal(token, strategy, factors, nowTs, tick, sellGate = null, debounce = null)') && BT.includes(metaLine)
        && BT.includes(traceLine),
        'G4 回测 _emitSellSignal：可选尾参 + 显式 metadata 白名单透传两段 + T263 去抖留痕段');
    // T263 源码锁：引擎级卖确认去抖缺省已退役——两引擎不再读 ws 段三键、不再有 effective 回落函数；
    // 分流唯一出口=resolveSellLegDebounce（腿级显式配置）
    const retiredRe = /_sellDebounceMs\b|_sellDebounceMinTicks\b|_sellDebounceMaxWaitMs\b|_effectiveSellDebounceParams|wsConfig\.sellDebounce(Ms|MinTicks|MaxWaitMs)/;
    ok(!retiredRe.test(FM) && !retiredRe.test(BT), 'G12 T263：两引擎零引擎级卖确认去抖缺省残留（ws 三键 / 实例字段 / effective 回落函数）');
    ok(count(FM, 'resolveSellLegDebounce(strategy, this._sellDebounceTypeKey(factors, fsf, strategy))') === 1
        && count(BT, 'resolveSellLegDebounce(strategy, this._sellDebounceTypeKey(factors, fsf, strategy))') === 1
        && count(FM, 'resolveSellLegDebounce(') === 1 && count(BT, 'resolveSellLegDebounce(') === 1
        && FM.includes('this._sellConfirmDebouncer.touch(tokenAddress, tick, sd.typeKey ? { ...sd.params, typeKey: sd.typeKey } : sd.params)')
        && BT.includes('this._sellConfirmDebouncer.touch(tokenAddress, tick, sd.typeKey ? { ...sd.params, typeKey: sd.typeKey } : sd.params)'),
        'G13 T263：两引擎卖腿分流唯一出口=resolveSellLegDebounce，touch 第三参=腿级三键（T265 续二：按本信号卖出点位类型取覆盖窗并带 typeKey）');
    const evalStart = AB.indexOf('_factorSellFilterEvaluate(token, strategy, factors, nowTs) {');
    const evalEnd = AB.indexOf('async _persistFactorSellFilterSignal(', evalStart);
    const evalBody = AB.slice(evalStart, evalEnd);
    ok(evalStart > 0 && evalEnd > evalStart
        && evalBody.includes('judgeSellGateLayer(this._factorSellFilterCfg, factors, strategy, this._sellPointTypeActiveById, this._sellPointTypePolicyById)')
        && !evalBody.includes('judgeFactorSellFilter(') && !AB.includes('judgeFactorSellFilter('),
        'G5 包装层决策来源唯一=judgeSellGateLayer（基类不再直接调旧判定函数；T265 续二：实验级类型 policy 覆盖随第 5 参透传）');
    ok(AB.includes('this._sellPointTypePolicyById = resolveSellPointTypePolicyOverride(cfg.sellPointTypes && cfg.sellPointTypes.policy);')
        && AB.includes('policyOverride: this._sellPointTypePolicyById,')
        && /_sellDebounceTypeKey\(factors, fsf, strategy\) \{[\s\S]*?if \(!strategy \|\| !strategy\.sellDebounceByType\) return null;[\s\S]*?fsf\.pointType && typeof fsf\.pointType\.type === 'string'[\s\S]*?classifySellPointType\(factors \|\| \{\}, \{ activeById: this\._sellPointTypeActiveById \}\)/.test(AB),
        'G14 T265 续二 接线：实验级 policy 覆盖解析（脏覆盖 throw 拒启）+ 审计 policyOverride + 去抖类型解析（门层分类产物优先、无产物现分类）');
    ok(AB.includes('resolveSellPointTypePolicyOverride(cfg.sellPointTypes && cfg.sellPointTypes.policy)') === AB.includes('this._sellPointTypePolicyById = resolveSellPointTypePolicyOverride')
        && AB.includes('signalRegisteredAt: p.registeredAt'),
        'G15 T265 续二 接线：续跑携带原信号登记时刻（回测续跑成交点的买入点位锚与实盘 signal.timestamp 对齐）');
    ok(AB.includes('_spPolicyNote(effectiveSellPointTypePolicy(t, this._sellPointTypePolicyById))')
        && AB.includes('｜ 实验级 policy 覆盖: ${JSON.stringify(this._sellPointTypePolicyById)}'),
        'G16 T265 续二 启动日志：卖出点位类型行逐类型打有效 policy（注册表 ∪ 实验级覆盖）并附覆盖原文——部署核对锚');
    ok(AB.includes('...(res.pointType ? { sellPointType: res.pointType } : {})')
        && AB.includes('...(res.gateLayer ? { sellGateLayer: res.gateLayer } : {})'),
        'G6 拦截行 metadata 两新段（仅在场时落）');
    ok(AB.includes('resolveSellPointTypeOverride(cfg.sellPointTypes)') && AB.includes('sellPointTypes: sellPtAudit'),
        'G7 实验级覆盖解析 + 审计落 strategyResolved.sellPointTypes');
    ok(AB.includes('assertSellPointTypesValid(new (require(\'../../services/FourMemeFactorAggregator\'))({}).getFactorKeys())'),
        'G8 卖出过滤启用时跑注册表启动防线');
    // 既有 _test_manual_trade_queue 的签名锁（该单测在到达本锁前即因基线问题中止——此处独立再锁）
    const emitIdx = FM.indexOf('async _emitSellSignal(token, strategy, factors, tick');
    const emitLockIdx = FM.indexOf('this._manualSellLocks.has(tokenAddress)', emitIdx);
    ok(emitIdx > 0 && emitLockIdx > emitIdx && emitLockIdx < emitIdx + 800,
        'G9 _emitSellSignal 唯一卖漏斗的停止卖出锁拦截仍在签名后 800 字符内');
    const sgl = SRC('src/trading-engine/core/sell-gate-layer.js');
    ok(!/Date\.now\s*\(/.test(sgl), 'G10 决策核无 Date.now');
    const legacySrc = SRC('src/trading-engine/core/factor-sell-filter.js');
    ok(legacySrc.includes('function judgeFactorSellFilter(config, factors, leg)') && legacySrc.includes('module.exports = {')
        && /module\.exports = \{[\s\S]*normalizeFactorSellFilterConfig,[\s\S]*judgeFactorSellFilter,[\s\S]*\};/.test(legacySrc),
        'G11 旧模块原样在场（对拍基线 + 配置归一化 + info 来源）');
}

// ── H. 行为级端到端接线（两引擎：评估 → 门层 → _emitSellSignal → 落库 metadata）────────
// G 段是源码锁；本段用桩对象真跑引擎方法，验证留痕确实沿链路流到了信号 metadata
(async () => {
console.log('H. 行为级端到端接线');
{
    const { FourMemeWssTradingEngine } = require('../src/trading-engine/implementations/FourMemeWssTradingEngine');
    const { BacktestEngine } = require('../src/trading-engine/implementations/BacktestEngine');
    const leg = { id: 'sell_3_7', name: '卖出策略 P7', conditionText: 'profitPercent > 100', bypassDebounce: true };
    const hitF = { marketCap: 20, profitPercent: 105.6, currentVsLaunchPct: 60, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0 };
    const passF = { marketCap: 20, profitPercent: 105.6, currentVsLaunchPct: 60, sinceLastFamousBigBuySec: 200, recentFamousSellBnb: 0 };
    // 真实 _emitSellSignal 入口有「无有效价格」早退——H6/H7 夹具带 currentPrice
    const execF = { ...passF, currentPrice: 1.2e-8 };
    const tok = { token: '0xt', symbol: 'TST', chain: 'bsc', status: 'bought' };
    const silent = { info() {}, warn() {}, error() {} };
    const mkLive = (cfg) => {
        const calls = { emitted: [], cleared: 0, touched: 0 };
        const eng = Object.create(FourMemeWssTradingEngine.prototype);
        Object.assign(eng, {
            _experimentId: 't', logger: silent, _manualSellLocks: new Set(), _sellingTokens: new Set(), _buyingTokens: new Set(),
            _tokenPool: { getToken: () => tok },
            _strategyEngine: { evaluate: () => leg },
            _sellConfirmDebouncer: { clear() { calls.cleared++; }, touch() { calls.touched++; } },
            _factorSellFilterCfg: cfg,
            _emitSellSignal: async (...a) => { calls.emitted.push(a); return { success: true }; },
        });
        return { eng, calls };
    };
    const mkBt = (cfg) => {
        const calls = { emitted: [], cleared: 0, touched: 0 };
        const eng = Object.create(BacktestEngine.prototype);
        Object.assign(eng, {
            _experimentId: 't', logger: silent, _sellingTokens: new Set(), _buyingTokens: new Set(),
            _strategyEngine: { evaluate: () => leg },
            _sellConfirmDebouncer: { clear() { calls.cleared++; }, touch() { calls.touched++; } },
            _factorSellFilterCfg: cfg,
            _emitSellSignal: async (...a) => { calls.emitted.push(a); return { success: true }; },
        });
        return { eng, calls };
    };
    const tick = { timestamp: 1000 };

    // H1 实时：首评拦截 → 清确认窗、不进卖漏斗
    {
        const { eng, calls } = mkLive(CFG);
        const r = await eng._evaluateSellPath('0xt', hitF, tick);
        ok(r.success === false && r.reason === '因子卖出过滤拦截（famous_hold）' && calls.emitted.length === 0 && calls.cleared === 1,
            'H1 实时首评被拦：清确认窗，不进卖漏斗');
    }
    // H2 实时：首评放行 → 卖漏斗第 5 参=带门层的门层产物
    {
        const { eng, calls } = mkLive(CFG);
        await eng._evaluateSellPath('0xt', passF, tick);
        const a = calls.emitted[0];
        ok(a && a.length === 6 && a[0] === tok && a[1] === leg && a[2] === passF && a[3] === tick
            && a[4] && a[4].gateLayer && a[4].gateLayer.pass === true && a[4].pointType.type === 'high_cap'
            && a[5] && a[5].mode === 'bypass',
            'H2 实时首评放行：_emitSellSignal(token, strategy, factors, tick, 门层产物, 去抖留痕{mode:bypass})');
    }
    // H3 实时：fire 重评放行 → 第 5 参同款
    {
        const { eng, calls } = mkLive(CFG);
        await eng._reconfirmAndSell(tok, passF);
        const a = calls.emitted[0];
        ok(a && a[3] === null && a[4] && a[4].gateLayer && a[4].gateLayer.sellPointType.type === 'high_cap',
            'H3 实时 fire 重评放行：_emitSellSignal(…, null, 门层产物)');
    }
    // H4 实时：卖出过滤未启用 → 第 5 参为无门层的旧形状（下游不留段）
    {
        const { eng, calls } = mkLive(null);
        await eng._evaluateSellPath('0xt', passF, tick);
        const a = calls.emitted[0];
        ok(a[4] && a[4].blocked === false && !('gateLayer' in a[4]) && !('pointType' in a[4]),
            'H4 实时卖出过滤未启用：透传对象无 gateLayer / pointType 键');
    }
    // H5 回测：首评拦截 / 放行 / fire 重评
    {
        const { eng, calls } = mkBt(CFG);
        const r = await eng._evaluateSellPath(tok, hitF, tick);
        ok(r.success === false && r.reason === '因子卖出过滤拦截（famous_hold）' && calls.emitted.length === 0 && calls.cleared === 1,
            'H5a 回测首评被拦：清确认窗，不进卖漏斗');
        await eng._evaluateSellPath(tok, passF, tick);
        let a = calls.emitted[0];
        ok(a && a.length === 7 && a[3] === 1000 && a[4] === tick && a[5] && a[5].gateLayer.pass === true && a[6] && a[6].mode === 'bypass',
            'H5b 回测首评放行：_emitSellSignal(token, strategy, factors, nowTs, tick, 门层产物, 去抖留痕{mode:bypass})');
        await eng._reconfirmAndSell(tok, passF, 2500);
        a = calls.emitted[1];
        ok(a[3] === 2500 && a[4] === null && a[5] && a[5].gateLayer && a[5].gateLayer.sellPointType.type === 'high_cap',
            'H5c 回测 fire 重评放行：_emitSellSignal(…, nowTs, null, 门层产物)');
    }
    // H6 真实 _emitSellSignal（实时）：processSignal 收到的 signal.metadata 带两新段 / 未启用不留
    {
        const mk = (cfg) => {
            const eng = Object.create(FourMemeWssTradingEngine.prototype);
            const st = { captured: null };
            Object.assign(eng, {
                _experimentId: 't', logger: silent, _manualSellLocks: new Set(), _sellingTokens: new Set(),
                _isLive: false, _sellCooldownUntil: new Map(), _cardsEnabled: false, _getHolding: () => null,
                _tokenPool: { recordStrategyExecution() {} }, _sellConfirmDebouncer: { clear() {} },
                _factorAggregator: { markLastExitKind() {} },
                _cumLossTotals: new Map(), _cumLossLockPct: null, _tokenLocks: new Set(),
                _factorSellFilterCfg: cfg,
                processSignal: async (signal) => { st.captured = signal; return { success: true }; },
            });
            return { eng, st };
        };
        const withGate = SGL.judgeSellGateLayer(CFG, execF, leg);
        const a = mk(CFG);
        const ra = await a.eng._emitSellSignal(tok, leg, execF, tick, withGate);
        ok(ra.success === true && a.st.captured.metadata.sellGateLayer === withGate.gateLayer
            && a.st.captured.metadata.sellPointType === withGate.pointType,
            'H6a 实时 _emitSellSignal：signal.metadata 带 sellPointType + sellGateLayer（processSignal 展开落库）');
        const b = mk(null);
        const rb = await b.eng._emitSellSignal(tok, leg, execF, tick, { blocked: false, rule: null, info: null });
        ok(rb.success === true && !('sellGateLayer' in b.st.captured.metadata) && !('sellPointType' in b.st.captured.metadata),
            'H6b 实时 _emitSellSignal：卖出过滤未启用不留两段');
        const c = mk(CFG);
        await c.eng._emitSellSignal(tok, leg, execF, null); // 硬出口形态：不传门层产物
        ok(!('sellGateLayer' in c.st.captured.metadata) && !('sellPointType' in c.st.captured.metadata),
            'H6c 实时 _emitSellSignal：硬出口（不传）不留两段');
    }
    // H7 真实 _emitSellSignal（回测）：显式白名单落两新段 / 未启用不留
    {
        const tsPath = require.resolve('../src/trading-engine/entities/TradeSignal');
        const origTS = require.cache[tsPath];
        const saved = [];
        require.cache[tsPath] = { id: tsPath, filename: tsPath, loaded: true,
            exports: { TradeSignal: class FakeTS { constructor(d) { saved.push(d); } get id() { return 'sig-1'; } async save() {} } } };
        try {
            const mk = (cfg) => {
                const eng = Object.create(BacktestEngine.prototype);
                Object.assign(eng, {
                    _experimentId: 't', logger: silent, _sellingTokens: new Set(), _cardsEnabled: false, _getHolding: () => null,
                    _tokenPool: { recordStrategyExecution() {} }, _sellConfirmDebouncer: { clear() {} },
                    _factorAggregator: { markLastExitKind() {} },
                    _cumLossTotals: new Map(), _cumLossLockPct: null, _tokenLocks: new Set(), _loopCount: 0,
                    _writeBufferEnabled: false, metrics: {}, _bufferSignalUpdate() {},
                    _executeSell: async () => ({ success: true }),
                });
                return eng;
            };
            const withGate = SGL.judgeSellGateLayer(CFG, execF, leg);
            await mk(CFG)._emitSellSignal(tok, leg, execF, 1000, tick, withGate);
            ok(saved[0] && saved[0].metadata.sellGateLayer === withGate.gateLayer && saved[0].metadata.sellPointType === withGate.pointType
                && saved[0].metadata.strategyId === 'sell_3_7',
                'H7a 回测 _emitSellSignal：信号行 metadata 白名单带 sellPointType + sellGateLayer');
            await mk(null)._emitSellSignal(tok, leg, execF, 1000, tick, { blocked: false, rule: null, info: null });
            ok(saved[1] && !('sellGateLayer' in saved[1].metadata) && !('sellPointType' in saved[1].metadata),
                'H7b 回测 _emitSellSignal：卖出过滤未启用不留两段');
            await mk(CFG)._emitSellSignal(tok, leg, execF, 1000, null);
            ok(saved[2] && !('sellGateLayer' in saved[2].metadata) && !('sellPointType' in saved[2].metadata),
                'H7c 回测 _emitSellSignal：硬出口（不传）不留两段');
        } finally {
            if (origTS) require.cache[tsPath] = origTS; else delete require.cache[tsPath];
        }
    }
    // ── I. 强下跌趋势门（SG2，T265 续 2026-11-30 用户裁定「给高市值增加一个『强下跌趋势』的因子门，如果这个门检测到
    //    下跌趋势不够，那么就把这个信号过滤掉。还是维持 信号触发是触发，过滤是过滤的原则」）────────────
    console.log('I. 强下跌趋势门（SG2，T265 续）：注册表强度线 / 真值表 / 只增一行不改旧行 / 门行文案 / 引擎包装层 / 启动防线');
    {
        const A = { id: 'sell_2_1', name: '下跌止损A-趋势确认全清', cooldownSec: 10, bypassDebounce: false,
            sellDebounce: { debounceMs: 2500, minTicks: 3, maxWaitMs: 60000 }, conditionText: 'fallLegSec >= 15 AND fallLegDepthPct >= 15' };
        const BL = { id: 'sell_3_1', name: '下跌止损B-短腿深跌全清', cooldownSec: 10, conditionText: 'fallLegSec >= 0 AND fallLegDepthPct >= 25' };
        const FL = { id: 'sell_9_1', name: '下跌止损F-短腿快跌全清', cooldownSec: 10, conditionText: 'fallLegSec >= 5 AND fallLegDepthPct >= 10' };
        const TP = { id: 'sell_7_7', name: '收益100%止盈-回踩落袋1卡', cooldownSec: 60, conditionText: 'profitPercent > 100 AND fallLegDepthPct >= 5' };
        const base = { profitPercent: 60, currentVsLaunchPct: 200, peakProfitPct: 70, chg5Pct: -3, chg30Pct: -9 };
        const at = (cap, f, leg) => SGL.judgeSellGateLayer(CFG, { ...base, marketCap: cap, ...f }, leg, null);
        const rowOf = (res, id) => res.gateLayer.rows.find((r) => r.id === id);
        const L = SPTR.STRONG_DOWNTREND_LINES;
        const byId = Object.fromEntries(SPTR.SELL_POINT_TYPES.map((t) => [t.id, t]));
        ok(L.ultra_cap.minLegSec === 30 && L.ultra_cap.minDepthPct === 30 && L.high_cap.minLegSec === 30 && L.high_cap.minDepthPct === 20,
            'I1 注册表强度线初值：高市值 30s·20%、超高市值 30s·30%（待调初值，用户看回测数据后逐档调整）');
        ok(byId.ultra_cap.policy.strongDowntrend === L.ultra_cap && byId.high_cap.policy.strongDowntrend === L.high_cap
            && byId.mid_cap.policy.strongDowntrend === L.mid_cap && L.mid_cap.blockIfUptrend === true
            && ['low_cap', 'normal'].every((id) => !('strongDowntrend' in byId[id].policy)),
            'I2 强度线：高 / 超高市值 30s·20% / 30s·30%（T265 续）；中等市值 15s·15% + blockIfUptrend（T265 续二）；低 / 地板未设=门不激活（下跌止损 A/B/F 照常放行）');
        // I3 真值表
        const cases = [
            ['高市值 A 15s·15%（=腿触发线，不够强）', 16, { fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }, A, true],
            ['高市值 A 29.99s·25%（腿龄差一点）', 16, { fallLegSecAfterEntry: 29.99, fallLegDepthPctAfterEntry: 25 }, A, true],
            ['高市值 A 30s·19.99%（深度差一点）', 16, { fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 19.99 }, A, true],
            ['高市值 A 30s·20%（恰线=够强）', 16, { fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 20 }, A, false],
            ['高市值 B 闪跌 10s·35%（腿龄不够）', 16, { fallLegSecAfterEntry: 10, fallLegDepthPctAfterEntry: 35 }, BL, true],
            ['高市值 B 40s·25%（够强）', 16, { fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 25 }, BL, false],
            ['超高市值 A 40s·29.99%（<30）', 27, { fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 29.99 }, A, true],
            ['超高市值 A 40s·30%（恰线）', 27, { fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 30 }, A, false],
            ['高市值 A 因子缺失（无证据不算强）', 16, { fallLegSecAfterEntry: null, fallLegDepthPctAfterEntry: null }, A, true],
            ['高市值 A 腿龄缺失 · 深度 40%', 16, { fallLegDepthPctAfterEntry: 40 }, A, true],
            ['高市值 收益100%止盈腿（非下跌止损腿，不管）', 16, { fallLegSecAfterEntry: 3, fallLegDepthPctAfterEntry: 6, profitPercent: 120 }, TP, false],
            ['中等市值 A 15s·15%（=线，未在涨）', 10, { fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }, A, false],
            ['中等市值 A 15s·15% 短线在涨（chg5Pct>0）', 10, { fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, chg5Pct: 0.5 }, A, true],
            ['中等市值 A 30s·25% 主动买占优（10s 买额>卖额）', 10, { fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 25, actBuyBnb: 0.5, actSellBnb: 0.1 }, A, true],
            ['中等市值 A 15s·15% chg5=0 ∧ 买卖相等（不算在涨）', 10, { fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, chg5Pct: 0, actBuyBnb: 0.1, actSellBnb: 0.1 }, A, false],
            ['中等市值 A 15s·15% chg5 缺席 ∧ 买卖键缺席（无证据不算在涨）', 10, { fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, chg5Pct: null, actBuyBnb: null, actSellBnb: null }, A, false],
            ['中等市值 B 闪跌 5s·30%（腿龄不够 15s）', 10, { fallLegSecAfterEntry: 5, fallLegDepthPctAfterEntry: 30 }, BL, true],
            ['高市值 A 40s·22% 短线在涨（blockIfUptrend 只在中等市值）', 16, { fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 22, chg5Pct: 3 }, A, false],
            ['低市值 F 闪跌 5s·10%（未设线=不过滤）', 7, { fallLegSecAfterEntry: 5, fallLegDepthPctAfterEntry: 10 }, FL, false],
            ['低市值 B 闪跌 3s·30%（未设线=深跌不看腿龄的原意保留）', 7, { fallLegSecAfterEntry: 3, fallLegDepthPctAfterEntry: 30 }, BL, false],
            ['低市值 亏损 A 15s·15%（未设线）', 7, { fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, profitPercent: -5, currentVsLaunchPct: 5 }, A, false],
            ['地板 A 15s·15%（未设线）', 5, { fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }, A, false],
            ['高市值 A 亏损 15s·15%（亏损票也要够强）', 16, { fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, profitPercent: -5, currentVsLaunchPct: 150 }, A, true],
        ];
        let bad = null;
        for (const [name, cap, f, leg, expBlocked] of cases) {
            const r = at(cap, f, leg); const w = rowOf(r, 'strong_downtrend_hold');
            const expAct = cap >= 8.1 && leg !== null; // 高 / 超高 / 中等市值设了强度线=激活；低 / 地板未设
            const isDtLeg = leg !== TP;
            const expHit = expAct && isDtLeg && expBlocked;
            if (r.blocked !== expBlocked || r.rule !== (expBlocked ? 'strong_downtrend_hold' : null) || w.activated !== expAct
                || w.blocked !== expBlocked || w.hit !== expHit) { bad = `${name} → ${JSON.stringify({ blocked: r.blocked, rule: r.rule, hit: w.hit, act: w.activated, blk: w.blocked })}`; break; }
        }
        ok(bad === null, `I3 真值表 ${cases.length} 例（拦=rule strong_downtrend_hold；放行=rule null；未激活类型 hit/activated/blocked 全假；非下跌止损腿 hit 恒假）${bad ? '：' + bad : ''}`);
        // I4 只增一行不改旧行
        {
            const f = { ...base, marketCap: 16, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 };
            const withLine = SGL.decideSellGateLayer({ cfg: CFG, factors: f, leg: TP, policy: { strongDowntrend: L.high_cap } });
            const noLine = SGL.decideSellGateLayer({ cfg: CFG, factors: f, leg: TP, policy: {} });
            const strip = (d) => d.rows.filter((r) => r.id !== 'strong_downtrend_hold').map((r) => [r.id, r.hit, r.activated, r.blocked, r.exempt, r.value, r.line]);
            ok(JSON.stringify(strip(withLine)) === JSON.stringify(strip(noLine)) && withLine.rows.length === 8 && noLine.rows.length === 8
                && withLine.rows[6].id === 'strong_downtrend_hold' && withLine.rows[6].activated === true && noLine.rows[6].activated === false
                && noLine.rows[6].offBy.join(',') === 'policy_skip'
                && withLine.rows[5].id === 'stall_quiet_hold' && withLine.rows[5].hit === false
                && withLine.rows[7].id === 'activity_hold' && withLine.rows[7].hit === false && withLine.rows[7].value === '触发腿=非下跌止损腿'
                && withLine.rows[0].id === 'weak_zhuang' && withLine.rows[0].value.startsWith('触发腿=非检测信号'),
                'I4 强下跌趋势门只增一行不改旧行：同一帧下其余七门 hit/activated/blocked/exempt/值/线 与「无强度线」逐位相同（触发是触发，过滤是过滤——腿与其余门不受影响）');
        }
        // I5 门行文案
        {
            const r = at(16, { fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }, A);
            const w = rowOf(r, 'strong_downtrend_hold');
            ok(r.blocked === true && r.rule === 'strong_downtrend_hold' && r.gateLayer.primary && r.gateLayer.primary.gate === 'strong_downtrend_hold' && r.gateLayer.primary.code === 'strong_downtrend_hold'
                && w.value === '买入后腿龄=15s · 买入后新增跌幅=15% · 强度=不够'
                && w.line === '下跌止损腿须达到本类型强度线：腿龄 ≥30s ∧ 腿内跌幅 ≥20%（不够强=过滤掉该卖信号）'
                && rowOf(r, 'famous_hold').triggerRule === 'T257 下跌趋势确认腿：不受本门管'
                && r.gateLayer.summary.total === 8 && r.gateLayer.summary.blocked === 1 && r.gateLayer.v === 'SG7'
                && r.gateLayer.activation.strongDowntrend === 'active',
                'I5 门行文案：值=腿龄·腿内跌幅·强度；线=本类型强度线；被拦行 code/primary=strong_downtrend_hold；留痕 v=SG7', w && w.value);
            // I5d T265 续二：中等市值行的值列带短线 / 主动买卖证据，线列带 blockIfUptrend 说明
            const rm = at(10, { fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, chg5Pct: 0.5, actBuyBnb: 0.2, actSellBnb: 0.35 }, A);
            const wm = rowOf(rm, 'strong_downtrend_hold');
            ok(rm.blocked && rm.rule === 'strong_downtrend_hold'
                && wm.value === '买入后腿龄=15s · 买入后新增跌幅=15% · 强度=够 · 短线=上涨 · 主动买/卖10s=0.2/0.35B'
                && wm.line === '下跌止损腿须达到本类型强度线：腿龄 ≥15s ∧ 腿内跌幅 ≥15%（不够强=过滤掉该卖信号）；短线在涨或主动买占优时同样过滤',
                'I5d ★ 中等市值门行文案：强度够但短线在涨 → 仍过滤（值列带「短线=上涨 · 主动买/卖10s」；线列带 blockIfUptrend 说明）', wm && wm.value);
            const r2 = at(7, { fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }, A);
            const w2 = rowOf(r2, 'strong_downtrend_hold');
            ok(w2.hit === false && w2.activated === false && w2.value.includes('强度=—') && w2.line === '本类型未设下跌强度线（该门不激活）'
                && r2.gateLayer.activation.strongDowntrend === 'skip',
                'I5b 未设强度线的类型：门行如实写「未设强度线（该门不激活）」，activation.strongDowntrend=skip');
            const r3 = at(16, { fallLegSecAfterEntry: 3, fallLegDepthPctAfterEntry: 6, profitPercent: 120 }, TP);
            ok(rowOf(r3, 'strong_downtrend_hold').value === '触发腿=非下跌止损腿' && rowOf(r3, 'strong_downtrend_hold').hit === false && r3.blocked === false,
                'I5c 非下跌止损腿：值列=触发腿=非下跌止损腿，hit 恒假（门管不到它）');
        }
        // I6 引擎包装层（实时 + 回测）：被强下跌趋势门过滤 → 不发卖信号 + 拦截行留痕一次（同 key 去重）+ 起腿冷却；强度够了放行
        {
            const { FourMemeWssTradingEngine } = require('../src/trading-engine/implementations/FourMemeWssTradingEngine');
            const { BacktestEngine } = require('../src/trading-engine/implementations/BacktestEngine');
            const tok = { token: '0xt265', symbol: 'T265', chain: 'bsc', status: 'bought' };
            const weak = { ...base, marketCap: 16, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 };
            const strong = { ...base, marketCap: 16, fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 22 };
            const mk = (Proto) => {
                const calls = { touch: [], persist: 0, emitted: 0, touched: 0 };
                const eng = Object.create(Proto.prototype);
                Object.assign(eng, {
                    _experimentId: 't', logger: { info() {}, warn() {}, error() {}, debug() {} },
                    _manualSellLocks: new Set(), _sellingTokens: new Set(), _buyingTokens: new Set(),
                    _tokenPool: { getToken: () => tok, touchStrategyCooldown: (...a) => { calls.touch.push(a); return true; } },
                    _strategyEngine: { evaluate: () => A },
                    _sellConfirmDebouncer: { clear() {}, touch() { calls.touched++; } },
                    _factorSellFilterCfg: CFG, _sellPointTypeActiveById: null,
                    _persistFactorSellFilterSignal: async () => { calls.persist++; },
                    _emitSellSignal: async () => { calls.emitted++; return { success: true }; },
                });
                return { eng, calls };
            };
            const lv = mk(FourMemeWssTradingEngine);
            const r1 = await lv.eng._evaluateSellPath('0xt265', weak, { timestamp: 1000 });
            const r1b = await lv.eng._evaluateSellPath('0xt265', weak, { timestamp: 1500 });
            ok(r1.success === false && r1.reason === '因子卖出过滤拦截（strong_downtrend_hold）' && r1b.reason === r1.reason
                && lv.calls.emitted === 0 && lv.calls.persist === 1 && lv.calls.touch.length === 2 && lv.calls.touch[0][2] === 'sell_2_1'
                && lv.calls.touch[0][0] === '0xt265' && lv.calls.touch[0][1] === 'bsc' && lv.calls.touched === 0,
                'I6a 实时引擎：高市值弱下跌止损信号被强下跌趋势门过滤——不发卖信号、拦截行留痕一次（同 key 去重）、每次被拦起腿冷却（10s 后重试）、不进去抖',
                { r1, calls: lv.calls });
            const r2 = await lv.eng._evaluateSellPath('0xt265', strong, { timestamp: 5000 });
            ok(r2.success === false && r2.reason === '卖出确认去抖中' && lv.calls.touched === 1 && lv.calls.touch.length === 2 && lv.calls.emitted === 0,
                'I6b 实时引擎：同一腿强度够了（40s·22%）→ 过门进去抖（腿不动，只是过滤判据变了；放行不起冷却）', { r2, calls: lv.calls });
            const bt = mk(BacktestEngine);
            const r3 = await bt.eng._evaluateSellPath(tok, weak, { timestamp: 1000 });
            const r4 = await bt.eng._reconfirmAndSell(tok, weak, 2500);
            ok(r3.success === false && r3.reason === '因子卖出过滤拦截（strong_downtrend_hold）' && r4.success === false && r4.reason === r3.reason
                && bt.calls.touch.map((a) => a[3]).join(',') === '1000,2500' && bt.calls.emitted === 0 && bt.calls.persist === 1,
                'I6c 回测引擎：首评 + fire 重评同款被过滤（fire 重评时强度不够=不卖），冷却时刻=虚拟时钟', { r3, r4, calls: bt.calls });
            const r5 = await bt.eng._reconfirmAndSell(tok, strong, 9000);
            ok(r5.success === true && bt.calls.emitted === 1 && bt.calls.touch.length === 2, 'I6d 回测引擎 fire 重评：强度够了放行卖出');
            // 中等市值：同一弱下跌信号不被这道门管（未被别的门拦=进去抖）
            const mid = { ...weak, marketCap: 10 };
            const r6 = await bt.eng._evaluateSellPath(tok, mid, { timestamp: 20000 });
            ok(r6.reason === '卖出确认去抖中' && bt.calls.touch.length === 2 && bt.calls.emitted === 1, 'I6e 中等市值（线=腿线 15s·15% 且未在涨）：同一信号照常过门进去抖', r6);
            // I6f T265 续二：中等市值同一条线但短线在涨 / 主动买占优 → 被 blockIfUptrend 过滤（不发卖信号 + 起腿冷却）；涨势过去再放行
            const midUp = { ...weak, marketCap: 10, chg5Pct: 2 };
            const r7 = await bt.eng._evaluateSellPath(tok, midUp, { timestamp: 30000 });
            const midBuy = { ...weak, marketCap: 10, actBuyBnb: 0.5, actSellBnb: 0.1 };
            const r8 = await bt.eng._evaluateSellPath(tok, midBuy, { timestamp: 31000 });
            const r9 = await bt.eng._evaluateSellPath(tok, mid, { timestamp: 60000 });
            ok(r7.success === false && r7.reason === '因子卖出过滤拦截（strong_downtrend_hold）' && r8.reason === r7.reason
                && bt.calls.touch.map((a) => a[3]).join(',').endsWith('30000,31000') && bt.calls.emitted === 1
                && r9.reason === '卖出确认去抖中' && bt.calls.emitted === 1 && bt.calls.touch.length === 4,
                'I6f ★ 中等市值：下跌止损信号短线在涨 / 主动买占优 → 过滤（「卖出的时候不能是买入/或者短线上涨趋势」，被拦=起腿冷却）；涨势过去（chg5≤0 且买≤卖）→ 放行进去抖',
                { r7: r7 && r7.reason, r8: r8 && r8.reason, r9: r9 && r9.reason, touch: bt.calls.touch.map((a) => a[3]) });
        }
        // I7 启动防线：强度线形状
        {
            const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator');
            const faKeys = new FourMemeFactorAggregator({}).getFactorKeys();
            const hp = byId.high_cap.policy; const saved = hp.strongDowntrend;
            const bads = [null, {}, { minLegSec: 0, minDepthPct: 20 }, { minLegSec: 30 }, { minLegSec: '30', minDepthPct: 20 }, [30, 20], { minLegSec: 30, minDepthPct: -5 }];
            let threw = 0; let first = null;
            try {
                for (const b of bads) {
                    hp.strongDowntrend = b;
                    try { SPTR.assertSellPointTypesValid(faKeys); } catch (e) { threw++; if (!first) first = e.message; }
                }
                hp.strongDowntrend = { minLegSec: 25, minDepthPct: 25 };
                let okV = true; try { SPTR.assertSellPointTypesValid(faKeys); } catch (e) { okV = false; first = first || e.message; }
                ok(threw === bads.length && /policy\.strongDowntrend 非法/.test(first || '') && okV,
                    `I7 启动防线：强度线形状非法（null/空对象/0/缺键/字符串/数组/负数）${bads.length} 种一律 throw 拒启；合法线通过`, first);
            } finally { hp.strongDowntrend = saved; }
        }
    }

    // ── J. 第七门「低活跃度断流过滤」（SG3，T265 续二 2026-11-30 用户裁定「增加一个低活跃度代币断流信号过滤门，如果代币在
    //    买入点位之前，活跃度就很低，那么它的断流在价格基本不降的前提下，就要宽松些。价格不降低直接过滤断流信号（或者只
    //    接纳时间更长的断流卖出，需要数据支持），价格如果降低明显，则接受断流卖出」）──────────────────
    console.log('J. 第七门「低活跃度断流过滤」（SG3）：真值表 / 两模式 / 文案 / 只增一行不改旧行 / 两引擎行为');
    {
        const STALL = { id: 'sell_0_0', name: '断流止损-无成交超时55s全清', cooldownSec: 10, bypassDebounce: true, conditionText: STALL_TXT };
        const FL = { id: 'sell_9_1', name: '下跌止损F-短腿快跌全清', cooldownSec: 10, conditionText: 'fallLegSec >= 5 AND fallLegDepthPct >= 10' };
        const base = { marketCap: 7, profitPercent: 1, peakProfitPct: 3, currentVsLaunchPct: 5, chg5Pct: -0.2, chg30Pct: -0.5,
            idleSecSinceLastSubstantialTick: 60, entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -1 };
        const rowOf = (res, id) => res.gateLayer.rows.find((r) => r.id === id);
        const ON = SPTR.resolveSellPointTypePolicyOverride({ '*': { stallQuietHold: { mode: 'filter' } } }); // 显式启用（第七门缺省关闭）
        const J = (f, leg, policyById) => SGL.judgeSellGateLayer(CFG, { ...base, ...f }, leg === undefined ? STALL : leg, null, policyById === undefined ? ON : policyById);
        // J0 缺省关闭（A/B 否证：集合窗 filter −1.24pt / extend −0.78pt；FLAP人生 0x7955…7777 开门后 +0.004 → −0.043 B）
        {
            const d = SGL.judgeSellGateLayer(CFG, { ...base }, STALL, null, null); // 无任何覆盖=注册表缺省
            const w = rowOf(d, 'stall_quiet_hold');
            ok(!d.blocked && d.rule === null && w.hit === true && w.activated === false && w.blocked === false && w.offBy.join(',') === 'policy_skip'
                && w.line === '本类型未启用低活跃度断流过滤（该门不激活）' && d.gateLayer.activation.stallQuietHold === 'skip'
                && SPTR.SELL_POINT_TYPES.every((t) => SGL.resolveSellGateActivation(t.policy).stallQuietHold === 'skip'),
                'J0 ★★ 第七门缺省关闭（五档注册表皆不激活）：同一「买入前低活跃 ∧ 价格未跌」的断流信号照常放行；原始判定照算只展示不拦（命中·未激活，线列如实写未启用）', { d: d.blocked, hit: w.hit, act: w.activated });
            const dOn = SGL.judgeSellGateLayer(CFG, { ...base }, STALL, null, ON);
            ok(dOn.blocked && dOn.rule === 'stall_quiet_hold', 'J0b 实验级显式启用（{mode:filter}）→ 同一信号被拦（开关量=这道门的全部贡献）');
        }
        // J1 真值表（显式启用、filter 模式）
        const cases = [
            ['买入前低活跃（0.3<0.49）∧ 价格未跌（−1%>−3%）∧ 断流 60s', {}, true],
            ['买入前活跃度恰线 0.49（不算低）', { entryActTotalBnb30s: 0.49 }, false],
            ['买入前活跃度 1.0', { entryActTotalBnb30s: 1 }, false],
            ['活跃度未锁存 null（手工买 / 重启恢复=证据不足不生效）', { entryActTotalBnb30s: null }, false],
            ['价格已跌 −3%（恰线=跌了→接受断流卖出）', { drawdownFromHighestSinceLastBuy: -3 }, false],
            ['价格已跌 −5%', { drawdownFromHighestSinceLastBuy: -5 }, false],
            ['回撤证据 null（无证据不拦）', { drawdownFromHighestSinceLastBuy: null }, false],
            ['回撤恰在线内 −2.99%', { drawdownFromHighestSinceLastBuy: -2.99 }, true],
            ['回到峰值上方（回撤 0%）', { drawdownFromHighestSinceLastBuy: 0 }, true],
            ['非断流腿（下跌止损F）同帧不管', { fallLegSecAfterEntry: 6, fallLegDepthPctAfterEntry: 11 }, false, FL],
            ['超高市值同样生效（缺省全类型激活）', { marketCap: 40 }, true],
            ['中等市值同样生效', { marketCap: 10 }, true],
        ];
        let bad = null;
        for (const [name, f, expBlocked, leg] of cases) {
            const r = J(f, leg); const w = rowOf(r, 'stall_quiet_hold');
            if (r.blocked !== expBlocked || r.rule !== (expBlocked ? 'stall_quiet_hold' : null) || w.hit !== expBlocked || w.blocked !== expBlocked
                || w.activated !== true) { bad = `${name} → ${JSON.stringify({ blocked: r.blocked, rule: r.rule, hit: w.hit, act: w.activated, blk: w.blocked })}`; break; }
        }
        ok(bad === null, `J1 ★ 真值表 ${cases.length} 例：买入点位前 30s 成交 <0.49B ∧ 距买入后峰值回撤 >−3% → 断流信号被过滤（rule stall_quiet_hold）；活跃度不低 / 未锁存 / 价格已跌 / 非断流腿 → 不拦${bad ? '：' + bad : ''}`, bad);
        // J2 两模式（实验级覆盖 config.sellPointTypes.policy）
        const EXT = { '*': { stallQuietHold: { mode: 'extend' } } };
        const ext = [
            ['filter 模式（显式启用）：断流 200s 仍过滤（无上界）', { idleSecSinceLastSubstantialTick: 200 }, { '*': { stallQuietHold: { mode: 'filter' } } }, true],
            ['未写 stallQuietHold（缺省关闭）：同帧不拦、原始判定照算', {}, { '*': { famousHold: 'active' } }, false, true],
            ['extend：断流 60s', {}, EXT, true],
            ['extend：断流 119.99s', { idleSecSinceLastSubstantialTick: 119.99 }, EXT, true],
            ['extend：断流 120s（恰线=够长→放行）', { idleSecSinceLastSubstantialTick: 120 }, EXT, false],
            ['extend：断流 300s', { idleSecSinceLastSubstantialTick: 300 }, EXT, false],
            ['extend：价格已跌 → 不等 120s 直接放行', { drawdownFromHighestSinceLastBuy: -4 }, EXT, false],
            ['extend：买入前活跃度不低 → 不拦', { entryActTotalBnb30s: 2 }, EXT, false],
            ['extend 自定义 180s：断流 150s 仍过滤', { idleSecSinceLastSubstantialTick: 150 }, { '*': { stallQuietHold: { mode: 'extend', extendIdleSec: 180 } } }, true],
            ['自定义低活跃线 0.2：0.3 不算低 → 不拦', {}, { '*': { stallQuietHold: { lowActBnb30s: 0.2 } } }, false],
            ['自定义未跌线 0.5%：回撤 −1% 已算跌 → 不拦', {}, { '*': { stallQuietHold: { maxDrawdownPct: 0.5 } } }, false],
            ['类型关闭 skip：同帧不拦（原始判定照算只展示）', {}, { '*': { stallQuietHold: 'skip' } }, false, true],
            ['全类型启用、只关中等市值：中等市值本身不拦（原始判定照算）', { marketCap: 10 }, { '*': { stallQuietHold: { mode: 'filter' } }, mid_cap: { stallQuietHold: 'skip' } }, false, true],
            ['全类型启用、只关中等市值：低市值照拦', { marketCap: 7 }, { '*': { stallQuietHold: { mode: 'filter' } }, mid_cap: { stallQuietHold: 'skip' } }, true],
        ];
        bad = null;
        for (const [name, f, pol, expBlocked, expHitIn] of ext) {
            const r = J(f, undefined, pol); const w = rowOf(r, 'stall_quiet_hold');
            const expHit = expHitIn === undefined ? expBlocked : expHitIn; // 缺省：原始判定=结论；skip 时判定照算只是不拦
            if (r.blocked !== expBlocked || w.hit !== expHit || w.blocked !== expBlocked || (expBlocked && r.rule !== 'stall_quiet_hold')) { bad = `${name} → ${JSON.stringify({ blocked: r.blocked, rule: r.rule, hit: w.hit, blk: w.blocked })}`; break; }
        }
        ok(bad === null, `J2 ★ 两模式（实验级覆盖）：filter=未跌即过滤（无上界）；extend=断流 ≥120s 才放行（价格已跌 / 活跃度不低=不等）；线可调；skip=关${bad ? '：' + bad : ''}`, bad);
        // J3 只增一行不改旧行：同一断流帧开关第七门，其余七门 hit/activated/blocked/豁免/特例/值/线 逐位相同
        {
            const on = J({});
            const off = J({}, undefined, { '*': { stallQuietHold: 'skip' } });
            const strip = (d) => d.rows.filter((r) => r.id !== 'stall_quiet_hold').map((r) => [r.id, r.hit, r.activated, r.blocked, r.exempt, r.triggerRule, r.value, r.line]);
            ok(JSON.stringify(strip(on.gateLayer)) === JSON.stringify(strip(off.gateLayer)) && on.gateLayer.rows.length === 8
                && rowOf(off, 'stall_quiet_hold').hit === true && rowOf(off, 'stall_quiet_hold').blocked === false && rowOf(off, 'stall_quiet_hold').offBy.join(',') === 'policy_skip'
                && on.gateLayer.rows.map((r) => r.id).join(',') === SGL.SELL_GATE_CHAIN.join(','),
                'J3 第七门只增一行不改旧行：开关第七门，其余七门逐位相同（未激活=算了只展示不拦；触发是触发、过滤是过滤）');
        }
        // J4 门行文案
        {
            const r = J({}); const w = rowOf(r, 'stall_quiet_hold');
            ok(r.blocked && r.gateLayer.primary.gate === 'stall_quiet_hold' && r.gateLayer.primary.code === 'stall_quiet_hold' && r.gateLayer.v === 'SG7'
                && r.gateLayer.summary.total === 8 && r.gateLayer.summary.blocked === 1 && r.gateLayer.activation.stallQuietHold === 'active'
                && w.label === '低活跃度断流过滤（价格未跌先不卖）'
                && w.value === '买点前30s成交=0.3B · 距买入后峰值=-1% · 断流=60s'
                && w.line === '买入点位前 30s 成交 <0.49B ∧ 断流时价格未跌（距买入后峰值回撤 ≤3%）→ 过滤断流信号（价格跌了才放行）',
                'J4 门行文案：值=买点前30s成交·距买入后峰值·断流秒数；线=判据；被拦行 code/primary；留痕 v=SG7 八门', w && w.value);
            const weRow = rowOf(J({}, undefined, EXT), 'stall_quiet_hold');
            ok(weRow.line.endsWith('；断流 ≥120s 才放行') && weRow.blocked === true, 'J4b extend 模式线文案：…；断流 ≥120s 才放行', weRow.line);
            const wnRow = rowOf(J({ fallLegSecAfterEntry: 6, fallLegDepthPctAfterEntry: 11 }, FL), 'stall_quiet_hold');
            ok(wnRow.value === '触发腿=非断流腿' && wnRow.hit === false && wnRow.line.includes('买入点位前 30s 成交 <0.49B'),
                'J4c 非断流腿：值列=触发腿=非断流腿，hit 恒假（线列照写判据）');
            const wsRow = rowOf(J({}, undefined, { '*': { stallQuietHold: 'skip' } }), 'stall_quiet_hold');
            ok(wsRow.line === '本类型未启用低活跃度断流过滤（该门不激活）' && wsRow.activated === false, 'J4d 类型关闭：线=本类型未启用（该门不激活）');
        }
        // J5 两引擎行为：低活跃未跌的断流信号被过滤——不发卖信号、拦截行留痕一次、清 pending、起腿冷却；价格跌了 → 放行立即卖
        {
            const { FourMemeWssTradingEngine } = require('../src/trading-engine/implementations/FourMemeWssTradingEngine');
            const { BacktestEngine } = require('../src/trading-engine/implementations/BacktestEngine');
            const tok = { token: '0xq7', symbol: 'Q7', chain: 'bsc', status: 'bought' };
            const quiet = { ...base };
            const dropped = { ...base, drawdownFromHighestSinceLastBuy: -6 };
            const mk = (Proto) => {
                const calls = { touch: [], persist: 0, emitted: [], cleared: 0 };
                const eng = Object.create(Proto.prototype);
                Object.assign(eng, {
                    _experimentId: 't', logger: { info() {}, warn() {}, error() {}, debug() {} },
                    _manualSellLocks: new Set(), _sellingTokens: new Set(), _buyingTokens: new Set(),
                    _tokenPool: { getToken: () => tok, touchStrategyCooldown: (...a) => { calls.touch.push(a); return true; } },
                    _strategyEngine: { evaluate: () => STALL },
                    _sellConfirmDebouncer: { clear() { calls.cleared++; }, touch() { throw new Error('断流腿=旁路，不得 touch 去抖器'); } },
                    _factorSellFilterCfg: CFG, _sellPointTypeActiveById: null,
                    // 第七门缺省关闭——J5a~d 验「显式启用后的引擎行为」；J5e 验缺省
                    _sellPointTypePolicyById: SPTR.resolveSellPointTypePolicyOverride({ '*': { stallQuietHold: { mode: 'filter' } } }),
                    _persistFactorSellFilterSignal: async () => { calls.persist++; },
                    _emitSellSignal: async (...a) => { calls.emitted.push(a); return { success: true }; },
                });
                return { eng, calls };
            };
            const lv = mk(FourMemeWssTradingEngine);
            const a1 = await lv.eng._evaluateSellPath('0xq7', quiet, null);
            const a2 = await lv.eng._evaluateSellPath('0xq7', quiet, null);
            ok(a1.success === false && a1.reason === '因子卖出过滤拦截（stall_quiet_hold）' && a2.reason === a1.reason && lv.calls.emitted.length === 0
                && lv.calls.persist === 1 && lv.calls.touch.length === 2 && lv.calls.touch[0][2] === 'sell_0_0' && lv.calls.cleared === 2,
                'J5a ★ 实时引擎：买入前低活跃 ∧ 价格未跌的断流信号被第七门过滤——不发卖信号（保命腿被门拦=按腿冷却 10s 后重试）、拦截行留痕一次、清 pending', { a1, calls: lv.calls });
            const a3 = await lv.eng._evaluateSellPath('0xq7', dropped, null);
            ok(a3.success === true && lv.calls.emitted.length === 1 && lv.calls.emitted[0][0] === tok && lv.calls.emitted[0][1] === STALL
                && lv.calls.emitted[0][4].rule === null && lv.calls.emitted[0][4].pointType.type === 'low_cap' && lv.calls.emitted[0][5].mode === 'bypass'
                && lv.calls.touch.length === 2,
                'J5b ★ 实时引擎：价格跌了（距买入后峰值 −6%）→ 接受断流卖出（旁路腿立即发卖信号，带门层留痕；放行不起冷却）', { a3, calls: lv.calls });
            const bt = mk(BacktestEngine);
            const b1 = await bt.eng._evaluateSellPathAt(tok, quiet, 1000, null);
            const b2 = await bt.eng._evaluateSellPathAt(tok, { ...quiet, entryActTotalBnb30s: null }, 2000, null);
            ok(b1.success === false && b1.reason === '因子卖出过滤拦截（stall_quiet_hold）' && bt.calls.touch.map((x) => x[3]).join(',') === '1000'
                && b2.success === true && bt.calls.emitted.length === 1 && bt.calls.emitted[0][3] === 2000 && bt.calls.emitted[0][4] === null,
                'J5c ★ 回测引擎同款（断流驱动 tick=null）：被过滤=起腿冷却（时刻=虚拟时钟）不发卖信号；活跃度未锁存 null=门不生效照常卖', { b1, b2, calls: bt.calls });
            // 实验级 policy 覆盖经引擎字段生效：extend 模式下断流 60s 仍拦、120s 放行
            bt.eng._sellPointTypePolicyById = SPTR.resolveSellPointTypePolicyOverride(EXT);
            const b3 = await bt.eng._evaluateSellPathAt(tok, { ...quiet, idleSecSinceLastSubstantialTick: 119 }, 3000, null);
            const b4 = await bt.eng._evaluateSellPathAt(tok, { ...quiet, idleSecSinceLastSubstantialTick: 120 }, 4000, null);
            bt.eng._sellPointTypePolicyById = null;
            ok(b3.success === false && b3.reason === '因子卖出过滤拦截（stall_quiet_hold）' && b4.success === true && bt.calls.emitted.length === 2
                && bt.calls.emitted[1][4] === null && bt.calls.emitted[1][5].gateLayer.rows.find((r) => r.id === 'stall_quiet_hold').hit === false,
                'J5d ★ 回测引擎：实验级 policy 覆盖（extend 模式）经 _sellPointTypePolicyById 生效——断流 119s 仍过滤、120s 放行', { b3, b4, calls: bt.calls });
            // J5e 缺省（无覆盖=第七门关）：同一「买入前低活跃 ∧ 价格未跌」的断流信号照常立即卖出（A/B 否证后的缺省行为）
            const b5 = await bt.eng._evaluateSellPathAt(tok, quiet, 5000, null);
            ok(b5.success === true && bt.calls.emitted.length === 3 && bt.calls.emitted[2][3] === 5000
                && bt.calls.emitted[2][5].gateLayer.activation.stallQuietHold === 'skip'
                && bt.calls.emitted[2][5].gateLayer.rows.find((r) => r.id === 'stall_quiet_hold').hit === true,
                'J5e ★ 缺省（无覆盖）：第七门不激活——断流止损照常立即卖出（留痕行：命中·未激活）', { b5, calls: bt.calls });
        }
    // ── K. 第八门「活跃度尚在不小亏离场」（SG4，T265 续三 2026-11-30 用户裁定「『中等市值卖早了』，如果活跃度失去了，我认为
    //    卖了也对，但是活跃度尚在则不应该接受小亏离场」）：管辖=下跌止损腿（A/B/F）∧ 活跃度尚在（卖出评估时刻近 30s 成交额 ≥
    //    类型线）∧ 小亏（浮盈在 0~−上界）→ 过滤该卖信号；活跃度失去 / 亏得更多 / 缺证据 → 照常放行。
    //    触发是触发、过滤是过滤：门控配置不进策略包，落成卖出点位类型 policy 的对象维度 activityHold。
    //    ★ 缺省关闭（注册表五档皆未列）——续三引擎 A/B 否证：只开中等市值 −0.14pt（变好 0 / 变差 4）、全类型 −0.43pt（9 / 35）；
    //    启用须类型 policy 或实验级覆盖显式写参数（本段判据用例除缺省项外，经实验级 policy 显式启用中等市值后验证）。──────
    console.log('K. 第八门「活跃度尚在不小亏离场」（SG4）：注册表缺省关闭 / 真值表 / 参数与开关 / 只增一行不改旧行 / 链序 / 文案 / 两引擎行为 / 启动防线 / 现场帧');
    {
        const A = { id: 'sell_2_1', name: '下跌止损A-趋势确认全清', cooldownSec: 10, bypassDebounce: false,
            sellDebounce: { debounceMs: 2500, minTicks: 3, maxWaitMs: 60000 }, conditionText: 'fallLegSec >= 15 AND fallLegDepthPct >= 15' };
        const BL = { id: 'sell_3_1', name: '下跌止损B-短腿深跌全清', cooldownSec: 10, conditionText: 'fallLegSec >= 0 AND fallLegDepthPct >= 25' };
        const FL = { id: 'sell_9_1', name: '下跌止损F-短腿快确认全清', cooldownSec: 10, conditionText: 'fallLegSec >= 5 AND fallLegDepthPct >= 15' };
        const STALL = { id: 'sell_0_0', name: '断流止损', bypassDebounce: true, conditionText: STALL_TXT };
        const rowOf = (res, id) => res.gateLayer.rows.find((r) => r.id === id);
        const byId = Object.fromEntries(SPTR.SELL_POINT_TYPES.map((t) => [t.id, t]));
        const isMid = (cap) => cap >= 8.1 && cap < 13.4;
        // 基准帧：中等市值、下跌止损 A 20s·20%（过强下跌线 15s·15%、短线不在涨、主动买不占优）、小亏 −5%、近 30s 成交 1.14B（活跃度尚在）
        const base = { marketCap: 10, profitPercent: -5, currentVsLaunchPct: 60, peakProfitPct: 12, chg5Pct: -1, chg30Pct: -6,
            fallLegSecAfterEntry: 20, fallLegDepthPctAfterEntry: 20, actTotalBnb30s: 1.14 };
        // 显式启用=实验级 policy 覆盖只开中等市值（缺键取门层缺省）；on=false 且无覆盖=注册表缺省（关）
        const MIDON = { mid_cap: { activityHold: {} } };
        const K = (f, leg, policyById, on = true) => {
            const pol = policyById || (on ? MIDON : null);
            return SGL.judgeSellGateLayer(CFG, { ...base, ...f }, leg === undefined ? A : leg, null,
                pol ? SPTR.resolveSellPointTypePolicyOverride(pol) : null);
        };
        // K0 注册表：缺省关闭
        const D = SPTR.ACTIVITY_HOLD_DEFAULTS;
        ok(D.minActBnb30s === 0.49 && D.maxLossPct === 10 && Object.isFrozen(D) && SGL.ACTIVITY_HOLD_DEFAULTS === D
            && D.minActBnb30s === SPTR.STALL_QUIET_HOLD_DEFAULTS.lowActBnb30s
            && SPTR.SELL_POINT_TYPES.every((t) => !('activityHold' in t.policy)),
            'K0 注册表：第八门缺省参数 0.49B/30s（与第七门同一把尺）· 小亏上界 10%；★★ 缺省关闭——五档皆未列 activityHold（续三引擎 A/B 否证）；门层与路由同一常量对象');
        const d0 = SGL.judgeSellGateLayer(CFG, { ...base }, A); // 无任何覆盖=注册表缺省
        ok(!d0.blocked && d0.rule === null && d0.pointType.type === 'mid_cap'
            && rowOf(d0, 'activity_hold').hit === true && rowOf(d0, 'activity_hold').activated === false && rowOf(d0, 'activity_hold').blocked === false
            && rowOf(d0, 'activity_hold').offBy.join(',') === 'policy_skip'
            && rowOf(d0, 'activity_hold').line === '本类型未启用「活跃度尚在不小亏离场」（该门不激活）'
            && d0.gateLayer.activation.activityHold === 'skip'
            && SPTR.SELL_POINT_TYPES.every((t) => SGL.resolveSellGateActivation(t.policy).activityHold === 'skip'),
            'K0b ★★ 缺省关闭：中等市值「小亏 ∧ 活跃度尚在」的下跌止损信号照常放行；原始判定照算只展示不拦（命中·未激活，线列如实写未启用）', { blocked: d0.blocked });
        // K0c 缺省现场反证：把 activityHold 写回中等市值注册表 policy（=首版缺省开启的形状）→ 同一帧即被拦——缺省值就是这道门的全部开关量
        {
            const mp = byId.mid_cap.policy; const saved = mp.activityHold;
            let on = null; let threw = null;
            try { mp.activityHold = { ...D }; on = SGL.judgeSellGateLayer(CFG, { ...base }, A); }
            catch (e) { threw = e; }
            finally { if (saved === undefined) delete mp.activityHold; else mp.activityHold = saved; }
            ok(!threw && on && on.blocked && on.rule === 'activity_hold' && !d0.blocked && !('activityHold' in byId.mid_cap.policy),
                'K0c ★ 缺省现场反证：注册表中等市值写回 activityHold（首版缺省开启的形状）→ 同一帧被拦；还原后未列（事故现场=首版缺省开启在集合窗 −0.14pt、变好 0 / 变差 4）', threw && threw.message);
        }
        // K1 真值表（显式只启用中等市值）
        const cases = [
            ['中等市值 A 小亏 −5% ∧ 近30s成交 1.14B', {}, true],
            ['中等市值 A 刚转亏 −0.01%', { profitPercent: -0.01 }, true],
            ['中等市值 A 小亏 −9.99%（带内）', { profitPercent: -9.99 }, true],
            ['中等市值 A 亏 −10%（恰线=超出小亏带 → 接受离场）', { profitPercent: -10 }, false],
            ['中等市值 A 亏 −12%', { profitPercent: -12 }, false],
            ['中等市值 A 浮盈 0（保本不算小亏）', { profitPercent: 0 }, false],
            ['中等市值 A 浮盈 +3%', { profitPercent: 3 }, false],
            ['中等市值 A 活跃度恰线 0.49B（尚在）', { actTotalBnb30s: 0.49 }, true],
            ['中等市值 A 活跃度失去 0.4899B', { actTotalBnb30s: 0.4899 }, false],
            ['中等市值 A 活跃度失去 0B', { actTotalBnb30s: 0 }, false],
            ['中等市值 A 成交额证据 null（缺证据=不算尚在 → 放行）', { actTotalBnb30s: null }, false],
            ['中等市值 A 成交额键缺席', { actTotalBnb30s: undefined }, false],
            ['中等市值 B 腿 5s·26% 小亏：先被强下跌趋势门拦（链序在前）', { fallLegSecAfterEntry: 5, fallLegDepthPctAfterEntry: 26 }, true, BL, null, 'strong_downtrend_hold'],
            ['中等市值 B 腿：关掉强度线后由第八门拦（同受管）', { fallLegSecAfterEntry: 5, fallLegDepthPctAfterEntry: 26 }, true, BL, { mid_cap: { strongDowntrend: 'skip', activityHold: {} } }, 'activity_hold'],
            ['中等市值 F 腿 8s·16% 小亏：关掉强度线后由第八门拦', { fallLegSecAfterEntry: 8, fallLegDepthPctAfterEntry: 16 }, true, FL, { mid_cap: { strongDowntrend: 'skip', activityHold: {} } }, 'activity_hold'],
            ['断流腿同帧（小亏 ∧ 成交尚在）不受管——断流归第七门', { idleSecSinceLastSubstantialTick: 60 }, false, STALL],
            ['低市值同帧（未启用；原始判定照算只展示）', { marketCap: 7 }, false, A, null, null, true],
            ['地板市值同帧', { marketCap: 5 }, false, A, null, null, true],
            ['高市值同帧（腿 35s·25% 过强度线；第八门未启用）', { marketCap: 16, fallLegSecAfterEntry: 35, fallLegDepthPctAfterEntry: 25 }, false, A, null, null, true],
            ['超高市值同帧（腿 35s·32%）', { marketCap: 27, fallLegSecAfterEntry: 35, fallLegDepthPctAfterEntry: 32 }, false, A, null, null, true],
        ];
        let bad = null;
        for (const [name, f, expBlocked, leg, policyById, expRuleIn, expHitIn] of cases) {
            const r = K(f, leg, policyById); const w = rowOf(r, 'activity_hold');
            const cap = f.marketCap === undefined ? base.marketCap : f.marketCap;
            const off = policyById && policyById.mid_cap && policyById.mid_cap.activityHold === 'skip';
            const expAct = isMid(cap) && !off;
            const expRule = expRuleIn !== undefined ? expRuleIn : (expBlocked ? 'activity_hold' : null);
            const expHit = expHitIn !== undefined ? expHitIn : expBlocked;
            if (r.blocked !== expBlocked || r.rule !== expRule || w.hit !== expHit || w.blocked !== (expHit && expAct) || w.activated !== expAct) {
                bad = `${name} → ${JSON.stringify({ blocked: r.blocked, rule: r.rule, hit: w.hit, act: w.activated, blk: w.blocked })}`; break;
            }
        }
        ok(bad === null, `K1 ★ 真值表 ${cases.length} 例（显式只启用中等市值）：下跌止损腿 ∧ 近30s成交 ≥0.49B ∧ 浮盈在 (−10%, 0) → 过滤（rule activity_hold）；亏到 −10% 及以上 / 保本盈利 / 活跃度失去 / 缺证据 / 非下跌止损腿 → 不拦；其余市值档未启用=算了只展示不拦${bad ? '：' + bad : ''}`, bad);
        // K2 参数与开关（实验级覆盖 config.sellPointTypes.policy；pol=null 即注册表缺省）
        const ext = [
            ['缺省（无任何覆盖）：同帧不拦（原始判定照算）——A/B 否证后的缺省', {}, null, false, true],
            ['中等市值显式启用 {}：同帧拦', {}, { mid_cap: { activityHold: {} } }, true, true],
            ['全类型启用 {activityHold:{}}：低市值同帧也拦', { marketCap: 7 }, { '*': { activityHold: {} } }, true, true],
            ['全类型启用：高市值同帧（腿 35s·25%）也拦', { marketCap: 16, fallLegSecAfterEntry: 35, fallLegDepthPctAfterEntry: 25 }, { '*': { activityHold: {} } }, true, true],
            ['全类型启用：地板市值同帧也拦', { marketCap: 5 }, { '*': { activityHold: {} } }, true, true],
            ['全类型启用、只关低市值：低市值不拦', { marketCap: 7 }, { '*': { activityHold: {} }, low_cap: { activityHold: 'skip' } }, false, true],
            ['自定义小亏上界 20%：亏 −12% 也拦', { profitPercent: -12 }, { '*': { activityHold: { maxLossPct: 20 } } }, true, true],
            ['自定义小亏上界 5%：亏 −5% 恰线=不算小亏 → 不拦', {}, { '*': { activityHold: { maxLossPct: 5 } } }, false, false],
            ['自定义活跃线 1.5B：1.14B 不算尚在 → 不拦', {}, { '*': { activityHold: { minActBnb30s: 1.5 } } }, false, false],
            ['只给小亏上界（活跃线取缺省 0.49）：1.14B 尚在', {}, { mid_cap: { activityHold: { maxLossPct: 20 } } }, true, true],
        ];
        bad = null;
        for (const [name, f, pol, expBlocked, expHit] of ext) {
            const r = K(f, undefined, pol, false); const w = rowOf(r, 'activity_hold');
            if (r.blocked !== expBlocked || w.hit !== expHit || w.blocked !== expBlocked || (expBlocked && r.rule !== 'activity_hold')) {
                bad = `${name} → ${JSON.stringify({ blocked: r.blocked, rule: r.rule, hit: w.hit, blk: w.blocked })}`; break;
            }
        }
        ok(bad === null, `K2 ★ 参数与开关（实验级覆盖）：缺省关；'*'=全类型启用、逐类型可单独启用或 skip 只关该档；小亏上界 / 活跃线可调（未写的键取缺省）；对象维度整体覆盖${bad ? '：' + bad : ''}`, bad);
        // K3 只增一行不改旧行
        {
            const on = K({});
            const off = K({}, undefined, null, false); // 注册表缺省（关）
            const strip = (d) => d.rows.filter((r) => r.id !== 'activity_hold').map((r) => [r.id, r.hit, r.activated, r.blocked, r.exempt, r.triggerRule, r.value, r.line]);
            ok(on.blocked && on.rule === 'activity_hold' && JSON.stringify(strip(on.gateLayer)) === JSON.stringify(strip(off.gateLayer))
                && off.blocked === false && off.rule === null && on.gateLayer.rows.length === 8
                && rowOf(off, 'activity_hold').hit === true && rowOf(off, 'activity_hold').blocked === false
                && rowOf(off, 'activity_hold').offBy.join(',') === 'policy_skip' && rowOf(off, 'activity_hold').line === '本类型未启用「活跃度尚在不小亏离场」（该门不激活）'
                && on.gateLayer.rows.map((r) => r.id).join(',') === SGL.SELL_GATE_CHAIN.join(','),
                'K3 ★ 只增一行不改旧行：开关第八门，其余七门逐位相同；关闭时原始判定照算只展示（触发是触发，过滤是过滤——腿与其余门不受影响）');
        }
        // K4 链序：弱下跌腿 ∧ 活跃尚在 ∧ 小亏——两门同时命中，primary=链序首拦
        {
            const r = K({ fallLegSecAfterEntry: 10, fallLegDepthPctAfterEntry: 18 });
            ok(r.blocked && r.rule === 'strong_downtrend_hold' && r.gateLayer.primary.gate === 'strong_downtrend_hold'
                && rowOf(r, 'strong_downtrend_hold').blocked === true && rowOf(r, 'activity_hold').hit === true && rowOf(r, 'activity_hold').blocked === true
                && r.gateLayer.summary.blocked === 2 && r.gateLayer.rows[7].id === 'activity_hold' && r.gateLayer.rows[0].id === 'weak_zhuang',
                'K4 链序：弱下跌腿（10s·18%，未达中等市值强度线）∧ 活跃度尚在 ∧ 小亏——两门同时命中，primary=strong_downtrend_hold（第八门排第七行，通过门弱庄排链首且非检测腿不参与）；汇总 blocked=2');
        }
        // K5 门行文案
        {
            const r = K({ actTotalBnb30s: 0.49, profitPercent: -5 }); const w = rowOf(r, 'activity_hold');
            ok(r.blocked && r.rule === 'activity_hold' && r.gateLayer.primary.gate === 'activity_hold' && r.gateLayer.primary.code === 'activity_hold'
                && r.gateLayer.v === 'SG7' && r.gateLayer.summary.total === 8 && r.gateLayer.activation.activityHold === 'active'
                && w.label === '活跃度尚在不小亏离场'
                && w.value === '近30s成交=0.49B · 活跃度=尚在 · 浮盈=-5%'
                && w.line === '活跃度尚在（近 30s 成交 ≥0.49B）且小亏（浮盈在 -10%~0）→ 不接受下跌止损离场；活跃度失去或亏损超过 -10% 才放行',
                'K5 门行文案：值=近30s成交·活跃度·浮盈；线=判据；被拦行 code/primary=activity_hold；留痕 v=SG7 八门', w && w.value);
            const wl = rowOf(K({ actTotalBnb30s: 0.2 }), 'activity_hold');
            ok(wl.hit === false && wl.blocked === false && wl.value === '近30s成交=0.2B · 活跃度=失去 · 浮盈=-5%' && wl.line.includes('活跃度尚在（近 30s 成交 ≥0.49B）'),
                'K5b 活跃度失去：值列如实写「失去」，不拦（线列照写判据）', wl && wl.value);
            const wn = rowOf(K({ actTotalBnb30s: null }), 'activity_hold');
            ok(wn.hit === false && wn.value === '近30s成交=—B · 活跃度=— · 浮盈=-5%', 'K5c 成交额缺证据：值列写「—」（不算尚在）', wn && wn.value);
            const wt = rowOf(K({}, STALL), 'activity_hold');
            ok(wt.hit === false && wt.value === '触发腿=非下跌止损腿', 'K5d 非下跌止损腿：值列=触发腿=非下跌止损腿，hit 恒假');
            const w7 = rowOf(K({ marketCap: 7 }), 'activity_hold');
            ok(w7.hit === true && w7.activated === false && w7.blocked === false && w7.offBy.join(',') === 'policy_skip'
                && w7.line === '本类型未启用「活跃度尚在不小亏离场」（该门不激活）',
                'K5e 未启用的类型：线列=本类型未启用（该门不激活）；原始判定照算只展示');
            const wp = rowOf(K({}, undefined, { '*': { activityHold: { minActBnb30s: 1, maxLossPct: 20 } } }), 'activity_hold');
            ok(wp.blocked === true && wp.line === '活跃度尚在（近 30s 成交 ≥1B）且小亏（浮盈在 -20%~0）→ 不接受下跌止损离场；活跃度失去或亏损超过 -20% 才放行',
                'K5f 自定义参数：线列随有效参数');
            const wd = rowOf(K({}, undefined, null, false), 'activity_hold');
            ok(wd.value === '近30s成交=1.14B · 活跃度=尚在 · 浮盈=-5%' && wd.line === '本类型未启用「活跃度尚在不小亏离场」（该门不激活）' && wd.hit === true && wd.blocked === false,
                'K5g ★ 缺省关闭的门行：证据照出（近30s成交 1.14B · 活跃度 尚在 · 浮盈 -5%）、线列如实写「本类型未启用」、命中·未激活', wd && wd.value);
        }
        // K6 两引擎行为（显式启用中等市值）：被过滤 → 不发卖信号 + 拦截行留痕一次 + 清 pending + 起腿冷却；活跃度失去 / 亏得更多 → 放行
        {
            const { FourMemeWssTradingEngine } = require('../src/trading-engine/implementations/FourMemeWssTradingEngine');
            const { BacktestEngine } = require('../src/trading-engine/implementations/BacktestEngine');
            const tok = { token: '0xk8', symbol: 'K8', chain: 'bsc', status: 'bought' };
            const smallLoss = { ...base };                           // 活跃度尚在 ∧ 小亏 → 拦
            const lostActivity = { ...base, actTotalBnb30s: 0.2 };   // 活跃度失去 → 卖了也对 → 放行
            const deeperLoss = { ...base, profitPercent: -11 };      // 亏得更多 → 放行
            const mk = (Proto, policyById) => {
                const calls = { touch: [], persist: 0, emitted: [], touched: 0, cleared: 0 };
                const eng = Object.create(Proto.prototype);
                Object.assign(eng, {
                    _experimentId: 't', logger: { info() {}, warn() {}, error() {}, debug() {} },
                    _manualSellLocks: new Set(), _sellingTokens: new Set(), _buyingTokens: new Set(),
                    _tokenPool: { getToken: () => tok, touchStrategyCooldown: (...a) => { calls.touch.push(a); return true; } },
                    _strategyEngine: { evaluate: () => A },
                    _sellConfirmDebouncer: { clear() { calls.cleared++; }, touch() { calls.touched++; } },
                    _factorSellFilterCfg: CFG, _sellPointTypeActiveById: null,
                    // 注册表缺省=第八门关——判据用例经实验级 policy 显式启用；缺省行为见 K6c2 / K6h
                    _sellPointTypePolicyById: policyById ? SPTR.resolveSellPointTypePolicyOverride(policyById) : null,
                    _persistFactorSellFilterSignal: async () => { calls.persist++; },
                    _emitSellSignal: async (...a) => { calls.emitted.push(a); return { success: true }; },
                });
                return { eng, calls };
            };
            const lv = mk(FourMemeWssTradingEngine, MIDON);
            const a1 = await lv.eng._evaluateSellPath('0xk8', smallLoss, { timestamp: 1000 });
            const a2 = await lv.eng._evaluateSellPath('0xk8', smallLoss, { timestamp: 4000 });
            ok(a1.success === false && a1.reason === '因子卖出过滤拦截（activity_hold）' && a2.reason === a1.reason && lv.calls.emitted.length === 0
                && lv.calls.persist === 1 && lv.calls.touch.length === 2 && lv.calls.touch[0][2] === 'sell_2_1'
                && lv.calls.touch[0][0] === '0xk8' && lv.calls.touch[0][1] === 'bsc' && lv.calls.touched === 0 && lv.calls.cleared === 2,
                'K6a ★ 实时引擎（显式启用）：中等市值小亏 ∧ 活跃度尚在的下跌止损信号被第八门过滤——不发卖信号、拦截行留痕一次（同 key 去重）、每次被拦起腿冷却（10s 后重试）、清 pending、不进去抖',
                { a1, calls: lv.calls });
            const a3 = await lv.eng._evaluateSellPath('0xk8', lostActivity, { timestamp: 5000 });
            ok(a3.success === false && a3.reason === '卖出确认去抖中' && lv.calls.touched === 1 && lv.calls.touch.length === 2 && lv.calls.emitted.length === 0,
                'K6b ★ 实时引擎：活跃度失去 → 同一信号放行进去抖（腿不动；放行不起冷却）', { a3, calls: lv.calls });
            lv.eng._sellPointTypePolicyById = SPTR.resolveSellPointTypePolicyOverride({ mid_cap: { activityHold: 'skip' } });
            const a4 = await lv.eng._evaluateSellPath('0xk8', smallLoss, { timestamp: 6000 });
            ok(a4.reason === '卖出确认去抖中' && lv.calls.touched === 2 && lv.calls.touch.length === 2,
                'K6c ★ 实时引擎：实验级覆盖 skip 经 _sellPointTypePolicyById 生效——同一帧由拦变放（A/B 杠杆=实验只差这一段）', { a4 });
            // K6c2 ★ 缺省（无覆盖=第八门关）：同一「小亏 ∧ 活跃度尚在」帧照常进去抖（实盘引擎缺省行为不变）
            lv.eng._sellPointTypePolicyById = null;
            const a5 = await lv.eng._evaluateSellPath('0xk8', smallLoss, { timestamp: 7000 });
            ok(a5.reason === '卖出确认去抖中' && lv.calls.touched === 3 && lv.calls.touch.length === 2 && lv.calls.persist === 1,
                'K6c2 ★ 缺省（无覆盖=第八门关）：实时引擎同一「小亏 ∧ 活跃度尚在」帧照常进去抖——不拦、不起冷却、不留拦截行', { a5 });
            const bt = mk(BacktestEngine, MIDON);
            const b1 = await bt.eng._evaluateSellPathAt(tok, smallLoss, 1000, null);
            const b2 = await bt.eng._reconfirmAndSell(tok, smallLoss, 2500); // 确认窗进行中价格仍在小亏带、成交尚在 → fire 重评仍被拦
            ok(b1.success === false && b1.reason === '因子卖出过滤拦截（activity_hold）' && b2.success === false && b2.reason === b1.reason
                && bt.calls.touch.map((x) => x[3]).join(',') === '1000,2500' && bt.calls.emitted.length === 0 && bt.calls.persist === 1,
                'K6d ★ 回测引擎（显式启用）：首评 + fire 重评同款被过滤（冷却时刻=虚拟时钟）', { b1, b2, calls: bt.calls });
            const b3 = await bt.eng._reconfirmAndSell(tok, lostActivity, 9000);
            ok(b3.success === true && bt.calls.emitted.length === 1 && bt.calls.touch.length === 2
                && bt.calls.emitted[0][3] === 9000 && bt.calls.emitted[0][4] === null
                && bt.calls.emitted[0][5].rule === null && bt.calls.emitted[0][5].gateLayer.pass === true
                && bt.calls.emitted[0][5].gateLayer.activation.activityHold === 'active'
                && bt.calls.emitted[0][5].gateLayer.rows.find((r) => r.id === 'activity_hold').hit === false,
                'K6e ★ 回测引擎 fire 重评：活跃度失去 → 放行卖出（留痕：门激活、未命中）', { b3, calls: bt.calls });
            const b4 = await bt.eng._evaluateSellPathAt(tok, deeperLoss, 20000, null);
            ok(b4.reason === '卖出确认去抖中' && bt.calls.touch.length === 2 && bt.calls.emitted.length === 1,
                'K6f ★ 回测引擎：亏得更多（−11%，超出小亏带）→ 放行进去抖（不拿小亏线一直扛；硬止损 −30 仍是兜底）', { b4 });
            const b5 = await bt.eng._evaluateSellPathAt(tok, { ...base, marketCap: 7 }, 30000, null);
            ok(b5.reason === '卖出确认去抖中' && bt.calls.touch.length === 2,
                'K6g ★ 回测引擎：同一帧落在低市值（未启用）→ 放行进去抖', { b5 });
            bt.eng._sellPointTypePolicyById = null;
            const b6 = await bt.eng._evaluateSellPathAt(tok, smallLoss, 40000, null);
            ok(b6.reason === '卖出确认去抖中' && bt.calls.touch.length === 2 && bt.calls.persist === 1,
                'K6h ★ 缺省（无覆盖=第八门关）：回测引擎同一帧照常进去抖——不拦、不起冷却、不留拦截行', { b6 });
        }
        // K7 启动防线：对象维度形状
        {
            const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator');
            const faKeys = new FourMemeFactorAggregator({}).getFactorKeys();
            const mp = byId.mid_cap.policy; const saved = mp.activityHold; // 缺省关闭：注册表未列（undefined）
            const bads = [null, 'on', true, [], { minActBnb30s: 0 }, { minActBnb30s: -1 }, { minActBnb30s: '0.49' }, { maxLossPct: 0 }, { maxLossPct: 100 }, { maxLossPct: 10, nope: 1 }];
            let threw = 0; let first = null; let okForms = 0;
            try {
                for (const b of bads) {
                    mp.activityHold = b;
                    try { SPTR.assertSellPointTypesValid(faKeys); } catch (e) { threw++; if (!first) first = e.message; }
                }
                for (const g of [{}, { maxLossPct: 20 }, { minActBnb30s: 1 }, { minActBnb30s: 1, maxLossPct: 20 }]) {
                    mp.activityHold = g;
                    let okV = true; try { SPTR.assertSellPointTypesValid(faKeys); } catch (e) { okV = false; first = first || e.message; }
                    if (okV) okForms++;
                }
            } finally { if (saved === undefined) delete mp.activityHold; else mp.activityHold = saved; } // 还原须删键：留一个 undefined 值的键会被启动防线判非法
            ok(threw === bads.length && /类型 mid_cap policy\.activityHold 非法/.test(first || '') && okForms === 4 && !('activityHold' in mp),
                `K7 启动防线：activityHold 形状非法（null/字符串/布尔/数组/0/负数/字符串数值/越界/未知键）${bads.length} 种一律 throw 拒启；空对象与部分给出 ${okForms}/4 通过；篡改反证还原后注册表未列`, first);
            let threw2 = 0; let star = null;
            for (const b of bads) { try { SPTR.resolveSellPointTypePolicyOverride({ '*': { activityHold: b } }); } catch (e) { threw2++; } }
            star = SPTR.resolveSellPointTypePolicyOverride({ '*': { activityHold: { maxLossPct: 15 } } });
            ok(threw2 === bads.length && star['*'].activityHold.maxLossPct === 15 && !('minActBnb30s' in star['*'].activityHold),
                'K7b 实验级覆盖同款校验（clone --sell-policy）：非法形状 throw 拒启；合法形状归一保留给出的键');
        }
        // K8 现场帧（续三对拍臂 actmid / actall〔@915a8b75：第八门显式启用〕vs 同代码基线 actoff 8cee1f2f，工具 tmp-t265c-activity-hold-trace.cjs；
        //    成交额 / 浮盈取自拦截行值列；腿龄·腿内跌幅取满足腿条件的代表值）
        {
            // ★ CCTV 0x5cb5…7777：+87s 下跌止损B 在中等市值、浮盈 −0.2%、近 30s 成交 1.39B 被第八门拦 → +193s 由下跌止损F 以 −24.7% 卖出
            //   （同代码基线：+95s 下跌止损A 以 +0.2% 卖出）——只开中等市值臂变差最多的一张（−0.050 B）
            const cctv = { marketCap: 10, profitPercent: -0.2, chg5Pct: -3, actTotalBnb30s: 1.39, fallLegSecAfterEntry: 20, fallLegDepthPctAfterEntry: 18 };
            const rc = SGL.judgeSellGateLayer(CFG, cctv, A);
            const rcOn = SGL.judgeSellGateLayer(CFG, cctv, A, null, SPTR.resolveSellPointTypePolicyOverride(MIDON));
            ok(rcOn.blocked && rcOn.rule === 'activity_hold' && rowOf(rcOn, 'strong_downtrend_hold').blocked === false
                && rowOf(rcOn, 'activity_hold').value === '近30s成交=1.39B · 活跃度=尚在 · 浮盈=-0.2%',
                'K8a ★ 现场帧 CCTV 0x5cb5…7777（−0.2% 被拦、约 100s 后 −24.7% 卖出——「活跃度尚在」实为出货进行中）：显式启用后第八门拦下这个卖信号');
            ok(!rc.blocked && rc.rule === null && rowOf(rc, 'activity_hold').hit === true && rowOf(rc, 'activity_hold').activated === false,
                'K8a2 ★ 同一帧在缺省（关）下照常放行——这就是缺省关闭的理由（只开中等市值 −0.14pt：变好 0 / 变差 4）');
            // 草台班子 0x6e86…7777：−9.4% 卖出时已是低市值（卖后 30 分钟 +21.4%、最高 +111.8%）——全类型启用才拦得到
            const caotai = { marketCap: 7, profitPercent: -9.4, chg5Pct: -8.7, actBuyBnb: 0, actSellBnb: 0.33, actTotalBnb30s: 1.07, fallLegSecAfterEntry: 20, fallLegDepthPctAfterEntry: 18 };
            const r2 = SGL.judgeSellGateLayer(CFG, caotai, A);
            const r3 = SGL.judgeSellGateLayer(CFG, caotai, A, null, SPTR.resolveSellPointTypePolicyOverride({ '*': { activityHold: {} } }));
            ok(!r2.blocked && r2.rule === null && rowOf(r2, 'activity_hold').hit === true && rowOf(r2, 'activity_hold').activated === false
                && r3.blocked && r3.rule === 'activity_hold',
                'K8b 现场帧 草台班子 0x6e86…7777（−9.4% 卖出时已是低市值）：缺省不拦（命中·未激活）；全类型启用后拦');
        }
    }

    // ── L. T269 两条判据内豁免（2026-11-30 用户看缺省臂实验 c1f5ccc9 逐票复盘后的两条裁定）：
    //    ① 直线砸盘腿不被强下跌趋势门过滤——牛牛 0x115f…7777：一笔 1.27B 卖单 3 秒把价格从 +62.5% 砸到 +18.2%，
    //       下跌止损 B/F/A 三次被第六门以「腿龄不够」拦下，最后 −2.4% 离场（用户「这种作弊倾向的直线砸盘，不要被强下跌趋势门过滤」）
    //    ② 冲高落袋腿不受在场门拦——Gigacz 0x6aa1…7777：+82s 尖刺上涨腿触发、被 famous_hold 拦下，峰值 +128% 最后 +70.4% 离场
    //       （用户「这种快速拉升点位，要卖一张卡」）
    //    两条都**缺省关闭**——类型 policy / 实验级覆盖显式写才启用（启用与否以引擎 A/B 裁定）。────────────────────────
    console.log('L. T269 判据内豁免：直线砸盘腿不过强下跌趋势门 / 冲高落袋腿不受在场门拦（缺省关闭；真值表 / 只改豁免行 / 文案 / 包装层 / 两引擎行为 / 现场帧）');
    {
        const A = { id: 'sell_2_1', name: '下跌止损A-趋势确认全清', cooldownSec: 10, bypassDebounce: false,
            sellDebounce: { debounceMs: 2500, minTicks: 3, maxWaitMs: 60000 }, conditionText: 'fallLegSec >= 15 AND fallLegDepthPct >= 15' };
        const BL = { id: 'sell_3_1', name: '下跌止损B-短腿深跌全清', cooldownSec: 10, bypassDebounce: false,
            sellDebounce: { debounceMs: 2500, minTicks: 3, maxWaitMs: 60000 }, conditionText: 'fallLegSec >= 0 AND fallLegDepthPct >= 25' };
        const FL = { id: 'sell_9_1', name: '下跌止损F-短腿快确认全清', cooldownSec: 10, bypassDebounce: false,
            sellDebounce: { debounceMs: 1000, minTicks: 1, maxWaitMs: 3000 }, conditionText: 'fallLegSec >= 5 AND fallLegDepthPct >= 15' };
        const SPK = { id: 'sell_6_5', name: '尖刺上涨-冲高落袋1卡', cards: 1, cooldownSec: 60, bypassDebounce: false,
            sellDebounce: { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 }, conditionText: 'chg5Pct >= 30 AND profitPercent >= 20' };
        const TP = { id: 'sell_7_7', name: '收益100%止盈-回踩落袋1卡', cooldownSec: 60, conditionText: 'profitPercent > 100 AND fallLegDepthPct >= 5' };
        const rowOf = (res, id) => res.gateLayer.rows.find((r) => r.id === id);
        const byId = Object.fromEntries(SPTR.SELL_POINT_TYPES.map((t) => [t.id, t]));
        const L = SPTR.STRONG_DOWNTREND_LINES;
        const withDump = (pct) => ({
            ultra_cap: { strongDowntrend: { ...L.ultra_cap, dumpDropPct: pct } },
            high_cap: { strongDowntrend: { ...L.high_cap, dumpDropPct: pct } },
            mid_cap: { strongDowntrend: { ...L.mid_cap, dumpDropPct: pct } },
        });
        // 牛牛现场帧（+145s 那笔 1.27B 砸盘后的第一个评估点）：中等市值、浮盈 +16.6%、下跌腿龄 3s、腿内跌幅 27.3%（全部在起点后 3s 内砸出）
        const niuniu = { marketCap: 10, profitPercent: 16.6, currentVsLaunchPct: 60, peakProfitPct: 61.5, chg5Pct: -30, chg30Pct: -20,
            actBuyBnb: 0, actSellBnb: 1.3, fallLegSecAfterEntry: 3, fallLegDepthPctAfterEntry: 27.3, fallLegMaxDrop3sPct: 27.3 };
        const J = (f, leg, pol) => SGL.judgeSellGateLayer(CFG, { ...niuniu, ...f }, leg, null, pol ? SPTR.resolveSellPointTypePolicyOverride(pol) : null);

        // L0 缺省关闭（两条都是）
        ok(SGL.SPIKE_LEG_SIGNATURE_RE.test(SPK.conditionText) && !SGL.SPIKE_LEG_SIGNATURE_RE.test('profitPercent > 100 AND chg5Pct < 0 AND chg30Pct < 0')
            && !SGL.SPIKE_LEG_SIGNATURE_RE.test(TP.conditionText) && !SGL.SPIKE_LEG_SIGNATURE_RE.test(A.conditionText),
            'L0 冲高落袋腿签名=条件含 chg5Pct >=（主包尖刺上涨腿）；`chg5Pct < 0` 的旧腿与其它腿不匹配');
        ok(SPTR.SELL_POINT_TYPES.every((t) => !(t.policy.strongDowntrend && 'dumpDropPct' in t.policy.strongDowntrend))
            && SPTR.SELL_POINT_TYPES.every((t) => !('spikeExempt' in t.policy)),
            'L0b ★★ 缺省关闭：注册表各档强度线未写 dumpDropPct、各档 policy 未列 spikeExempt（两条豁免都不生效——现行卖侧行为不变）');
        const d0 = J({}, BL);
        ok(d0.blocked && d0.rule === 'strong_downtrend_hold' && rowOf(d0, 'strong_downtrend_hold').exempt === null
            && !rowOf(d0, 'strong_downtrend_hold').value.includes('腿内3秒最大跌幅'),
            'L0c ★ 牛牛现场帧在缺省下照旧被强下跌趋势门拦下（事故现场：腿龄 3s < 中等市值线 15s）；未启用豁免时门行不出「腿内3秒最大跌幅」chip', d0.rule);

        // L1 直线砸盘豁免真值表（显式写 dumpDropPct 后）
        const cases = [
            ['中等市值 B 3s·27.3%，腿内 3 秒窗口跌 27.3', {}, BL, withDump(25), false, 'straight_dump'],
            ['高市值 F 4s·27%（线 30s·20%），任意 3 秒窗口跌 27', { marketCap: 16, fallLegSecAfterEntry: 4, fallLegDepthPctAfterEntry: 27, fallLegMaxDrop3sPct: 27 }, FL, withDump(25), false, 'straight_dump'],
            ['超高市值 B 2s·40%（线 30s·30%），任意 3 秒窗口跌 40', { marketCap: 27, fallLegSecAfterEntry: 2, fallLegDepthPctAfterEntry: 40, fallLegMaxDrop3sPct: 40 }, BL, withDump(25), false, 'straight_dump'],
            ['中等市值 B 3s·27.3% 但腿内任意 3 秒窗口最多只跌 20（27.3 是 10 秒里跌出来的）', { fallLegMaxDrop3sPct: 20 }, BL, withDump(25), true, null],
            ['中等市值 B 3s·27.3% 但 3 秒窗口跌幅证据 null', { fallLegMaxDrop3sPct: null }, BL, withDump(25), true, null],
            ['豁免线 35：3 秒窗口跌 27.3 不够', {}, BL, withDump(35), true, null],
            ['豁免线 25：3 秒窗口恰 24.99 不够', { fallLegMaxDrop3sPct: 24.99 }, BL, withDump(25), true, null],
            ['锁存：中等市值 A 腿龄 12s·27.3%（3 秒窗口跌 27.3）且短线在涨 chg5 +2', { fallLegSecAfterEntry: 12, chg5Pct: 2 }, A, withDump(25), false, 'straight_dump'],
            ['慢跌：中等市值 A 20s·20%（任意 3 秒最多跌 5）且短线在涨', { fallLegSecAfterEntry: 20, fallLegDepthPctAfterEntry: 20, fallLegMaxDrop3sPct: 5, chg5Pct: 2 }, A, withDump(25), true, null],
            ['非下跌止损腿（收益100%止盈）同帧不管', { profitPercent: 120, fallLegSecAfterEntry: 3, fallLegDepthPctAfterEntry: 6 }, TP, withDump(25), false, null],
        ];
        let bad = null;
        for (const [name, f, leg, pol, expBlocked, expExempt] of cases) {
            const r = J(f, leg, pol); const w = rowOf(r, 'strong_downtrend_hold');
            if (r.blocked !== expBlocked || (expBlocked && r.rule !== 'strong_downtrend_hold') || w.exempt !== expExempt || w.blocked !== expBlocked) {
                bad = `${name} → ${JSON.stringify({ blocked: r.blocked, rule: r.rule, exempt: w.exempt, blk: w.blocked })}`; break;
            }
        }
        ok(bad === null, `L1 ★ 直线砸盘豁免真值表 ${cases.length} 例（显式 dumpDropPct）：腿内任意 3 秒跌幅 ≥ 线 → 第六门不拦（强度线 / blockIfUptrend 都不再管，随腿锁存）；3 秒窗口跌幅不够 / 缺证据 / 慢跌 → 照常按强度线判${bad ? '：' + bad : ''}`, bad);
        {
            const on = J({}, BL, withDump(25)); const w = rowOf(on, 'strong_downtrend_hold');
            ok(!on.blocked && on.rule === null && on.pointType.type === 'mid_cap' && w.hit === false && w.activated === true && w.blocked === false
                && w.exempt === 'straight_dump' && SGL.SELL_GATE_EXEMPT_LABELS.straight_dump === '直线砸盘腿（T269）'
                && w.triggerRule === 'T269 直线砸盘腿：不受本门管'
                && w.value === '买入后腿龄=3s · 买入后新增跌幅=27.3% · 强度=不够 · 短线=未涨 · 主动买/卖10s=0/1.3B · 腿内3秒最大跌幅=27.3%'
                && w.line === '下跌止损腿须达到本类型强度线：腿龄 ≥15s ∧ 腿内跌幅 ≥15%（不够强=过滤掉该卖信号）；短线在涨或主动买占优时同样过滤；直线砸盘（腿内任意 3 秒跌幅 ≥25%）不过滤',
                'L1b ★ 牛牛现场帧启用后：直线砸盘腿放行——门行如实写「强度=不够 · 腿内3秒最大跌幅=27.3%」+ 豁免码 straight_dump + 线列带豁免说明');
        }
        // L2 只改豁免行：同一帧开 / 关直线砸盘豁免，其余七门逐位相同
        {
            const off = J({}, BL); const on = J({}, BL, withDump(25));
            const strip = (d) => d.gateLayer.rows.filter((r) => r.id !== 'strong_downtrend_hold').map((r) => [r.id, r.hit, r.activated, r.blocked, r.exempt, r.triggerRule, r.value, r.line]);
            ok(JSON.stringify(strip(off)) === JSON.stringify(strip(on)) && off.blocked && !on.blocked
                && off.gateLayer.summary.exempt === 0 && on.gateLayer.summary.exempt === 1,
                'L2 ★ 直线砸盘豁免只改第六门这一行：其余七门 hit/activated/blocked/豁免/特例/值/线 逐位相同；汇总「豁免 1」');
        }
        // L3 引擎包装层透传（实验级 policyById）
        {
            const { AbstractTradingEngine } = require('../src/trading-engine/core/AbstractTradingEngine');
            const eng = Object.create(AbstractTradingEngine.prototype);
            eng._experimentId = 'test-sg'; eng.logger = { info() {}, warn() {}, error() {} };
            eng._persistFactorSellFilterSignal = async () => {};
            eng._factorSellFilterCfg = CFG; eng._sellPointTypeActiveById = null;
            const token = { token: '0xnn', symbol: 'NN' };
            eng._sellPointTypePolicyById = null;
            const r0 = eng._factorSellFilterEvaluate(token, BL, niuniu, 1);
            eng._sellPointTypePolicyById = SPTR.resolveSellPointTypePolicyOverride(withDump(25));
            const r1 = eng._factorSellFilterEvaluate(token, BL, niuniu, 2);
            eng._sellPointTypePolicyById = SPTR.resolveSellPointTypePolicyOverride({ mid_cap: { strongDowntrend: L.mid_cap } }); // 覆盖回不带豁免线的原值
            const r2 = eng._factorSellFilterEvaluate(token, BL, niuniu, 3);
            eng._sellPointTypePolicyById = null;
            ok(r0.blocked && r0.rule === 'strong_downtrend_hold' && !r1.blocked && r1.rule === null && r1.pointType.type === 'mid_cap'
                && r1.gateLayer.rows.find((r) => r.id === 'strong_downtrend_hold').exempt === 'straight_dump' && r2.blocked,
                'L3 ★ 包装层透传：同一帧——缺省拦 → 实验级强度线写 dumpDropPct 后放行 → 覆盖回不带豁免线的原值又拦（对拍=两个实验只差 config.sellPointTypes.policy）');
        }

        // L4 冲高落袋腿豁免在场门（Gigacz 现场帧：高市值、浮盈 +92.9%、chg5 +35%，famous 42s 前大买）
        const SPK_ON = { '*': { spikeExempt: 'active' } };
        const gigacz = { marketCap: 20, profitPercent: 92.9, currentVsLaunchPct: 150, peakProfitPct: 95, chg5Pct: 35, chg30Pct: 40,
            sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.1 };
        const G = (f, leg, pol) => SGL.judgeSellGateLayer(CFG, { ...gigacz, ...f }, leg === undefined ? SPK : leg, null, pol ? SPTR.resolveSellPointTypePolicyOverride(pol) : null);
        const g0 = G({});
        ok(g0.blocked && g0.rule === 'famous_hold' && rowOf(g0, 'famous_hold').exempt === null,
            'L4 ★ Gigacz 现场帧在缺省下被 famous_hold 拦下（事故现场：尖刺上涨腿触发，famous 在场不卖）', g0.rule);
        const scases = [
            ['尖刺上涨腿 ∧ famous 在场（42s 前大买、60s 卖 0.1）', {}, SPK_ON, false],
            ['尖刺上涨腿 ∧ 聪明钱 + 机器同时在場', { sinceLastSmartBigBuySec: 5, recentSmartSellBnb: 0, machineNetBuy180: 0.5, chg30Pct: -2 }, SPK_ON, false],
            ['尖刺上涨腿 ∧ spikeExempt=skip（显式关）', {}, { '*': { spikeExempt: 'skip' } }, true],
            ['非冲高腿（收益100%止盈）∧ famous 在场：豁免不扩散', { profitPercent: 115, fallLegDepthPctAfterEntry: 6 }, SPK_ON, true, TP],
            ['`chg5Pct < 0` 的旧腿（下跌才卖）不算冲高落袋腿', {}, SPK_ON, true, { id: 'p7', conditionText: 'profitPercent > 100 AND chg5Pct < 0 AND chg30Pct < 0' }],
            ['冲高落袋腿 ∧ 低位回涨门命中（峰值 ≥80 ∧ 低位 ∧ chg5>0）：该门不豁免', { peakProfitPct: 118, currentVsLaunchPct: 20, chg5Pct: 3 }, SPK_ON, true],
            ['低市值档：在场门本就不激活', { marketCap: 7 }, SPK_ON, false],
        ];
        bad = null;
        for (const [name, f, pol, expBlocked, leg] of scases) {
            const r = G(f, leg, pol);
            const expRule = expBlocked ? (leg ? 'famous_hold' : (f.peakProfitPct === 118 ? 'recovery_hold' : 'famous_hold')) : null;
            if (r.blocked !== expBlocked || r.rule !== expRule) { bad = `${name} → ${JSON.stringify({ blocked: r.blocked, rule: r.rule })}`; break; }
        }
        ok(bad === null, `L4b ★ 冲高落袋腿豁免真值表 ${scases.length} 例（显式 spikeExempt=active）：尖刺上涨腿不被 famous / 聪明钱 / 机器在场门拦；skip / 非冲高腿 / 低位回涨门照拦${bad ? '：' + bad : ''}`, bad);
        {
            const g1 = G({ sinceLastSmartBigBuySec: 5, recentSmartSellBnb: 0, machineNetBuy180: 0.5, chg30Pct: -2 }, undefined, SPK_ON);
            ok(!g1.blocked && ['famous_hold', 'smart_hold', 'machine_hold'].every((id) => rowOf(g1, id).exempt === 'spike_trim' && rowOf(g1, id).hit === false && rowOf(g1, id).blocked === false)
                && SGL.SELL_GATE_EXEMPT_LABELS.spike_trim === '冲高落袋 1 卡腿（T269）' && g1.gateLayer.summary.exempt === 3,
                'L4c ★ 三个在场门同时有证据：三行都是「⏭ 豁免：冲高落袋 1 卡腿（T269）」、汇总豁免 3、信号放行');
            const off = G({}); const on = G({}, undefined, SPK_ON);
            const strip = (d) => d.gateLayer.rows.filter((r) => !['famous_hold', 'smart_hold', 'machine_hold'].includes(r.id)).map((r) => [r.id, r.hit, r.activated, r.blocked, r.exempt, r.triggerRule, r.value, r.line]);
            ok(JSON.stringify(strip(off)) === JSON.stringify(strip(on)),
                'L4d 冲高落袋腿豁免只改三个在场门行：其余五门逐位相同（低位回涨门 / 强下跌趋势门 / 第七·八·九门不受影响）');
        }
        // L5 两引擎行为（显式启用后）
        {
            const { FourMemeWssTradingEngine } = require('../src/trading-engine/implementations/FourMemeWssTradingEngine');
            const { BacktestEngine } = require('../src/trading-engine/implementations/BacktestEngine');
            const tok = { token: '0xl9', symbol: 'L9', chain: 'bsc', status: 'bought' };
            const mk = (Proto, leg, policyById) => {
                const calls = { touch: [], persist: 0, emitted: [], touched: 0 };
                const eng = Object.create(Proto.prototype);
                Object.assign(eng, {
                    _experimentId: 't', logger: { info() {}, warn() {}, error() {}, debug() {} },
                    _manualSellLocks: new Set(), _sellingTokens: new Set(), _buyingTokens: new Set(),
                    _tokenPool: { getToken: () => tok, touchStrategyCooldown: (...a) => { calls.touch.push(a); return true; } },
                    _strategyEngine: { evaluate: () => leg },
                    _sellConfirmDebouncer: { clear() {}, touch() { calls.touched++; } },
                    _factorSellFilterCfg: CFG, _sellPointTypeActiveById: null,
                    _sellPointTypePolicyById: policyById ? SPTR.resolveSellPointTypePolicyOverride(policyById) : null,
                    _persistFactorSellFilterSignal: async () => { calls.persist++; },
                    _emitSellSignal: async (...a) => { calls.emitted.push(a); return { success: true }; },
                });
                return { eng, calls };
            };
            // ② 冲高落袋腿：实时引擎——缺省被 famous_hold 拦（起腿冷却 60s）；启用后进去抖
            const lv0 = mk(FourMemeWssTradingEngine, SPK, null);
            const s0 = await lv0.eng._evaluateSellPath('0xl9', gigacz, { timestamp: 1000 });
            const lv1 = mk(FourMemeWssTradingEngine, SPK, SPK_ON);
            const s1 = await lv1.eng._evaluateSellPath('0xl9', gigacz, { timestamp: 1000 });
            ok(s0.success === false && s0.reason === '因子卖出过滤拦截（famous_hold）' && lv0.calls.touched === 0 && lv0.calls.touch.length === 1
                && s1.success === false && s1.reason === '卖出确认去抖中' && lv1.calls.touched === 1 && lv1.calls.touch.length === 0 && lv1.calls.persist === 0,
                'L5a ★ 实时引擎：尖刺上涨腿缺省被 famous_hold 拦（起腿冷却）；启用后过门进确认窗（不拦、不起冷却、不留拦截行）', { s0: s0.reason, s1: s1.reason });
            // ① 直线砸盘腿：回测引擎——首评（腿龄 3s）与 8 秒确认窗后的重评（腿龄 12s、短线已开始反弹）两处都要豁免（腿级锁存）
            const bt0 = mk(BacktestEngine, BL, null);
            const b0 = await bt0.eng._evaluateSellPathAt(tok, niuniu, 1000, null);
            const bt1 = mk(BacktestEngine, BL, withDump(25));
            const b1 = await bt1.eng._evaluateSellPathAt(tok, niuniu, 1000, null);
            // 确认窗（中等市值 8000ms）后重评：腿内跌幅仍是那 27.3，但腿龄已 12s、价格开始小幅反弹（chg5 +2）——blockIfUptrend 本会拦
            const later = { ...niuniu, fallLegSecAfterEntry: 12, chg5Pct: 2, chg30Pct: -10 };
            const b2 = await bt1.eng._reconfirmAndSell(tok, later, 9000);
            const bt2 = mk(BacktestEngine, BL, null);
            const b3 = await bt2.eng._evaluateSellPathAt(tok, later, 9000, null);
            ok(b0.success === false && b0.reason === '因子卖出过滤拦截（strong_downtrend_hold）'
                && b1.success === false && b1.reason === '卖出确认去抖中' && bt1.calls.touched === 1 && bt1.calls.touch.length === 0
                && b2.success === true && bt1.calls.emitted.length === 1 && bt1.calls.emitted[0][5].gateLayer.rows.find((r) => r.id === 'strong_downtrend_hold').exempt === 'straight_dump'
                && b3.success === false && b3.reason === '因子卖出过滤拦截（strong_downtrend_hold）',
                'L5b ★★ 回测引擎：直线砸盘腿——缺省首评即被拦；启用后首评过门进 8 秒确认窗，重评时（腿龄 12s、短线反弹 chg5 +2）仍凭腿级锁存豁免并卖出；缺省下同一重评帧被拦（事故现场反证=不锁存则中等市值 8 秒窗后重评仍被 blockIfUptrend 拦）',
                { b0: b0.reason, b1: b1.reason, b2: b2.success, b3: b3.reason });
        }
        // L6 缺省现场反证：把豁免写进注册表即改变行为（缺省值就是两条豁免的全部开关量）
        {
            const hpolicy = byId.high_cap.policy; const savedLine = hpolicy.strongDowntrend; // 线常量是冻结对象——整条替换而不是改键
            const mp = byId.high_cap.policy; const savedSpike = mp.spikeExempt; // Gigacz 帧是高市值档——开关写在该档 policy 上
            let onDump = null; let onSpike = null; let threw = null;
            try {
                hpolicy.strongDowntrend = { ...savedLine, dumpDropPct: 25 };
                onDump = SGL.judgeSellGateLayer(CFG, { ...niuniu, marketCap: 16 }, FL, null);
                mp.spikeExempt = 'active';
                onSpike = SGL.judgeSellGateLayer(CFG, gigacz, SPK, null);
            } catch (e) { threw = e; }
            finally {
                hpolicy.strongDowntrend = savedLine;
                if (savedSpike === undefined) delete mp.spikeExempt; else mp.spikeExempt = savedSpike;
            }
            ok(!threw && d0.blocked && !onDump.blocked && g0.blocked && !onSpike.blocked
                && byId.high_cap.policy.strongDowntrend === savedLine && !('dumpDropPct' in savedLine) && !('spikeExempt' in byId.high_cap.policy),
                'L6 ★ 缺省现场反证：注册表强度线写回 dumpDropPct / 高市值 policy 写回 spikeExempt=active → 同两帧由拦变放；还原后未列（缺省关闭）', threw && threw.message);
        }
    }

    // ── M. T270 下跌止损「不卖在买入 / 超短期上涨上」（2026-11-30 用户看实验 4fba02a1 票 0xb96de1cf…7777：「下跌止损……在
    //    debounce 的时候，价格已经开始回升了。给下跌止损带上一些限制吧，至少不要卖在『买入』点位/价格超短期上涨上」）：
    //    第六门过滤臂 blockIfBuyTick（最近一笔 tick 是买入）+ 强度线两键可同缺（低 / 地板市值可只开过滤臂）；**缺省关闭**
    //    （注册表五档未写 blockIfBuyTick、低 / 地板未列 strongDowntrend）——显式写才启用，启用与否以引擎 A/B 裁定。
    //    案源另一半（零证据到上限的强制 fire 按陈旧快照卖）不在门里——由策略包确认窗上限承担（机制复现见
    //    _test_sell_debounce_mechanisms.cjs T270 段）。──
    console.log('M. T270 下跌止损过滤臂（最近一笔是买入 / 短线在涨；缺省关闭；真值表 / 只改第六门一行 / 文案 / 包装层 / 两引擎行为 / 启动防线 / 现场帧）');
    {
        const A = { id: 'sell_2_1', name: '下跌止损A-趋势确认全清', cooldownSec: 10, bypassDebounce: false,
            sellDebounce: { debounceMs: 1000, minTicks: 1, maxWaitMs: 3000 }, conditionText: 'fallLegSec >= 15 AND fallLegDepthPct >= 15' };
        const BL = { id: 'sell_3_1', name: '下跌止损B-短腿深跌全清', cooldownSec: 10, bypassDebounce: false,
            sellDebounce: { debounceMs: 1000, minTicks: 1, maxWaitMs: 3000 }, conditionText: 'fallLegSec >= 0 AND fallLegDepthPct >= 25' };
        const FL = { id: 'sell_9_1', name: '下跌止损F-短腿快确认全清', cooldownSec: 10, bypassDebounce: false,
            sellDebounce: { debounceMs: 1000, minTicks: 1, maxWaitMs: 3000 }, conditionText: 'fallLegSec >= 5 AND fallLegDepthPct >= 15' };
        const TP = { id: 'sell_7_7', name: '收益100%止盈-回踩落袋1卡', cooldownSec: 60, conditionText: 'profitPercent > 100 AND fallLegDepthPct >= 5' };
        const rowOf = (res, id) => res.gateLayer.rows.find((r) => r.id === id);
        const byId = Object.fromEntries(SPTR.SELL_POINT_TYPES.map((t) => [t.id, t]));
        const L = SPTR.STRONG_DOWNTREND_LINES;
        // 案源帧（实验 4fba02a1 卖信号 94910868 留痕 trendFactors 原值 = 零证据强制 fire 重评的陈旧快照）：低市值 6.57、
        // 浮盈 +9.19%、峰值 +30.0%、现价较发行价 +51.97%、下跌腿 17s·16.02%、chg5 −16.02%、10s 主动买 0 / 卖 0.5261、最近一笔=卖出
        const scene = { marketCap: 6.5676, profitPercent: 9.1939, currentVsLaunchPct: 51.97, peakProfitPct: 30.0165, chg5Pct: -16.02, chg30Pct: 22.83,
            actBuyBnb: 0, actSellBnb: 0.5261, anchorTickIsBuy: 0, fallLegSecAfterEntry: 17, fallLegDepthPctAfterEntry: 16.02 };
        // 深跌 + 最新一笔是小买入：腿 17s·27.3%，chg5 仍 −9.5、10s 买 0.30 < 卖 0.53——「短线在涨 / 主动买占优」都不成立，
        // 只有「最近一笔=买入」成立（一笔小买在 chg5 里被前几秒的跌幅盖住）
        const smallBuy = { ...scene, fallLegDepthPctAfterEntry: 27.3, chg5Pct: -9.5, actBuyBnb: 0.30, actSellBnb: 0.53, anchorTickIsBuy: 1 };
        const ARMS = { blockIfUptrend: true, blockIfBuyTick: true };
        const P_ALL = {
            '*': { strongDowntrend: ARMS },
            mid_cap: { strongDowntrend: { ...L.mid_cap, blockIfBuyTick: true } },
            high_cap: { strongDowntrend: { ...L.high_cap, ...ARMS } },
            ultra_cap: { strongDowntrend: { ...L.ultra_cap, ...ARMS } },
        };
        const P_BUY = { '*': { strongDowntrend: { blockIfBuyTick: true } } };
        const P_UP = { '*': { strongDowntrend: { blockIfUptrend: true } } };
        const J = (f, leg, pol) => SGL.judgeSellGateLayer(CFG, f, leg, null, pol ? SPTR.resolveSellPointTypePolicyOverride(pol) : null);

        // M0 缺省关闭
        ok(SGL.BUY_TICK_ARM_POLICY_KEY === 'blockIfBuyTick'
            && ['low_cap', 'normal'].every((id) => !('strongDowntrend' in byId[id].policy))
            && SPTR.SELL_POINT_TYPES.every((t) => !(t.policy.strongDowntrend && 'blockIfBuyTick' in t.policy.strongDowntrend))
            && L.mid_cap.blockIfUptrend === true && Object.keys(L.mid_cap).join(',') === 'minLegSec,minDepthPct,blockIfUptrend',
            'M0 ★★ 缺省关闭：注册表五档强度线皆未写 blockIfBuyTick、低 / 地板市值仍未列 strongDowntrend（现行卖侧行为不变）；中等市值线原样');
        // M0b 事故现场：案源帧缺省放行（+9.19% 全卖在坑底）；显式启用后同一帧**仍放行**——门拦不住陈旧快照上的零证据强制 fire
        const s0 = J(scene, A);
        const w0 = rowOf(s0, 'strong_downtrend_hold');
        ok(!s0.blocked && s0.rule === null && s0.pointType.type === 'low_cap' && w0.activated === false && w0.hit === false
            && w0.value === '买入后腿龄=17s · 买入后新增跌幅=16.02% · 强度=—' && w0.line === '本类型未设下跌强度线（该门不激活）'
            && s0.gateLayer.activation.strongDowntrend === 'skip' && s0.gateLayer.v === 'SG7',
            'M0b ★ 事故现场：案源帧（强制 fire 的陈旧快照：腿 17s·16.02%、最近一笔=卖、chg5 −16%）缺省放行——低市值未设线，下跌止损A 按 +9.19% 全卖（之后两分钟 +141%）', w0 && w0.value);
        const s0on = J(scene, A, P_ALL);
        const w0on = rowOf(s0on, 'strong_downtrend_hold');
        ok(!s0on.blocked && s0on.rule === null && w0on.activated === true && w0on.hit === false && w0on.blocked === false
            && w0on.value === '买入后腿龄=17s · 买入后新增跌幅=16.02% · 强度=— · 短线=未涨 · 主动买/卖10s=0/0.5261B · 最近一笔=卖出',
            'M0c ★ 边界如实：同一帧显式启用两条过滤臂后仍放行——门在陈旧快照上看到的是「最近一笔=卖出、短线未涨」，拦不住零证据强制 fire（那一半由策略包确认窗上限承担）', w0on && w0on.value);

        // M1 真值表
        const noCap = { ...smallBuy }; delete noCap.marketCap;
        const sellTick = { ...smallBuy, anchorTickIsBuy: 0 };
        const cases = [
            ['低市值 B 17s·27.3% 最新一笔小买入（chg5 −9.5、买<卖）——缺省', smallBuy, BL, null, false],
            ['同上——两臂全开', smallBuy, BL, P_ALL, true],
            ['同上——只开「最近一笔是买入」臂', smallBuy, BL, P_BUY, true],
            ['同上——只开「短线在涨/主动买占优」臂（小买被前几秒跌幅盖住，不拦）', smallBuy, BL, P_UP, false],
            ['低市值 F 12s·16%（案源首次成立的那条腿）最新一笔买入——两臂全开', { ...smallBuy, fallLegSecAfterEntry: 12, fallLegDepthPctAfterEntry: 16.02 }, FL, P_ALL, true],
            ['低市值 B 短线在涨 chg5 +0.5、最近一笔=卖出——只开买入臂', { ...sellTick, chg5Pct: 0.5 }, BL, P_BUY, false],
            ['同上——只开短线臂', { ...sellTick, chg5Pct: 0.5 }, BL, P_UP, true],
            ['同上——两臂全开', { ...sellTick, chg5Pct: 0.5 }, BL, P_ALL, true],
            ['低市值 B 主动买占优（0.5/0.1）、最近一笔=卖出、chg5 −3——只开买入臂', { ...sellTick, actBuyBnb: 0.5, actSellBnb: 0.1, chg5Pct: -3 }, BL, P_BUY, false],
            ['同上——只开短线臂', { ...sellTick, actBuyBnb: 0.5, actSellBnb: 0.1, chg5Pct: -3 }, BL, P_UP, true],
            ['低市值 B 最近一笔=卖出、chg5=0、买=卖（无涨无买）——两臂全开', { ...sellTick, chg5Pct: 0, actBuyBnb: 0.1, actSellBnb: 0.1 }, BL, P_ALL, false],
            ['低市值 B anchorTickIsBuy 缺席（无证据不算买入）、chg5 −3——两臂全开', { ...smallBuy, anchorTickIsBuy: null, chg5Pct: -3 }, BL, P_ALL, false],
            ['地板市值（cap 5）B 最新一笔买入——两臂全开', { ...smallBuy, marketCap: 5 }, BL, P_ALL, true],
            ['地板市值（市值键缺失→兜底）B 最新一笔买入——两臂全开', noCap, BL, P_ALL, true],
            ['中等市值 注册表缺省（线 15s·15% + 短线臂、无买入臂）：B 20s·27.3% 最新一笔小买——放行（既有判定一字不改）', { ...smallBuy, marketCap: 10, fallLegSecAfterEntry: 20 }, BL, null, false],
            ['中等市值 两臂全开：同上', { ...smallBuy, marketCap: 10, fallLegSecAfterEntry: 20 }, BL, P_ALL, true],
            ['中等市值 两臂全开：B 5s·27.3%（腿龄不够线）', { ...smallBuy, marketCap: 10, fallLegSecAfterEntry: 5 }, BL, P_ALL, true],
            ['高市值 注册表缺省（线 30s·20%、无臂）：A 40s·22% 最新一笔买入——放行', { ...smallBuy, marketCap: 16, fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 22 }, A, null, false],
            ['高市值 两臂全开：同上', { ...smallBuy, marketCap: 16, fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 22 }, A, P_ALL, true],
            ['超高市值 注册表缺省（线 30s·30%）：A 40s·31% 最新一笔买入——放行', { ...smallBuy, marketCap: 27, fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 31 }, A, null, false],
            ['超高市值 两臂全开：同上', { ...smallBuy, marketCap: 27, fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 31 }, A, P_ALL, true],
            ['高市值 两臂全开：A 17s·27.3%（强度不够线）', { ...smallBuy, marketCap: 16 }, A, P_ALL, true],
            ['非下跌止损腿（收益100%止盈）最新一笔买入——两臂全开：不管', { ...smallBuy, marketCap: 16, profitPercent: 120 }, TP, P_ALL, false],
        ];
        let bad = null;
        for (const [name, f, leg, pol, expBlocked] of cases) {
            const r = J(f, leg, pol); const w = rowOf(r, 'strong_downtrend_hold');
            const cap = f.marketCap;
            const expAct = pol ? true : (cap !== undefined && cap >= 8.1); // 注册表：高 / 超高 / 中等设了强度线=激活；低 / 地板未设
            const isDtLeg = leg !== TP;
            const expHit = expAct && isDtLeg && expBlocked;
            if (r.blocked !== expBlocked || r.rule !== (expBlocked ? 'strong_downtrend_hold' : null) || w.activated !== expAct
                || w.blocked !== expBlocked || w.hit !== expHit) {
                bad = `${name} → ${JSON.stringify({ blocked: r.blocked, rule: r.rule, hit: w.hit, act: w.activated, blk: w.blocked })}`; break;
            }
        }
        ok(bad === null, `M1 ★ 真值表 ${cases.length} 例：最新一笔是买入 / 短线在涨 / 主动买占优 → 下跌止损信号过滤（rule strong_downtrend_hold）；两臂互补（小买入只有买入臂认得、卖出 tick 上的上涨只有短线臂认得）；缺证据不算；注册表缺省下低 / 地板不拦、中 / 高 / 超高判定与此前逐位相同${bad ? '：' + bad : ''}`, bad);

        // M2 只改第六门一行：同一帧开 / 关两臂，其余七门逐位相同
        {
            const off = J(smallBuy, BL); const on = J(smallBuy, BL, P_ALL);
            const strip = (d) => d.gateLayer.rows.filter((r) => r.id !== 'strong_downtrend_hold').map((r) => [r.id, r.hit, r.activated, r.blocked, r.exempt, r.triggerRule, r.value, r.line]);
            ok(JSON.stringify(strip(off)) === JSON.stringify(strip(on)) && !off.blocked && on.blocked
                && off.gateLayer.summary.activated === 1 && on.gateLayer.summary.activated === 2 && on.gateLayer.summary.blocked === 1
                && on.gateLayer.rows.length === 8 && rowOf(on, 'famous_hold').triggerRule === 'T257 下跌趋势确认腿：不受本门管',
                'M2 ★ 过滤臂只改第六门这一行：其余七门 hit/activated/blocked/豁免/特例/值/线 逐位相同；门数仍 8、留痕 v 仍 SG5；激活 1 → 2');
        }
        // M3 门行文案
        {
            const on = J(smallBuy, BL, P_ALL); const w = rowOf(on, 'strong_downtrend_hold');
            ok(w.blocked && w.code === 'strong_downtrend_hold' && on.gateLayer.primary.code === 'strong_downtrend_hold'
                && w.value === '买入后腿龄=17s · 买入后新增跌幅=27.3% · 强度=— · 短线=未涨 · 主动买/卖10s=0.3/0.53B · 最近一笔=买入'
                && w.line === '本类型未设强度线（不按强度过滤）；短线在涨或主动买占优时过滤；最近一笔是买入时过滤',
                'M3 ★ 门行文案（只开过滤臂）：值=腿龄·腿内跌幅·强度 —（未设线）· 短线 · 主动买/卖 · 最近一笔=买入；线=「本类型未设强度线（不按强度过滤）；…时过滤」', w && w.value);
            const wb = rowOf(J(smallBuy, BL, P_BUY), 'strong_downtrend_hold');
            const wu = rowOf(J(smallBuy, BL, P_UP), 'strong_downtrend_hold');
            ok(wb.value === '买入后腿龄=17s · 买入后新增跌幅=27.3% · 强度=— · 最近一笔=买入' && wb.line === '本类型未设强度线（不按强度过滤）；最近一笔是买入时过滤'
                && wu.value === '买入后腿龄=17s · 买入后新增跌幅=27.3% · 强度=— · 短线=未涨 · 主动买/卖10s=0.3/0.53B' && wu.line === '本类型未设强度线（不按强度过滤）；短线在涨或主动买占优时过滤' && wu.hit === false,
                'M3b 单臂文案：只开买入臂 / 只开短线臂各出各的证据 chip 与线列');
            const wm = rowOf(J({ ...smallBuy, marketCap: 10, fallLegSecAfterEntry: 20 }, BL, P_ALL), 'strong_downtrend_hold');
            ok(wm.value === '买入后腿龄=20s · 买入后新增跌幅=27.3% · 强度=够 · 短线=未涨 · 主动买/卖10s=0.3/0.53B · 最近一笔=买入' && wm.blocked
                && wm.line === '下跌止损腿须达到本类型强度线：腿龄 ≥15s ∧ 腿内跌幅 ≥15%（不够强=过滤掉该卖信号）；短线在涨或主动买占优时同样过滤；最近一笔是买入时同样过滤',
                'M3c 设了强度线 + 两臂：既有线列文案原样、后接「最近一笔是买入时同样过滤」');
            const wn = rowOf(J({ ...smallBuy, anchorTickIsBuy: undefined }, BL, P_BUY), 'strong_downtrend_hold');
            ok(wn.value.endsWith('最近一笔=—') && wn.hit === false, 'M3d 最近一笔键缺失：值列写「—」，不算买入不拦');
            // 直线砸盘豁免（T269）管的是整道门——买入臂同样不再管
            const P_DUMP = { '*': { strongDowntrend: { ...ARMS, dumpDropPct: 25 } } };
            const dOn = J({ ...smallBuy, fallLegSecAfterEntry: 3, fallLegMaxDrop3sPct: 27.3 }, BL, P_DUMP);
            const wd = rowOf(dOn, 'strong_downtrend_hold');
            ok(!dOn.blocked && wd.hit === false && wd.exempt === 'straight_dump' && wd.triggerRule === 'T269 直线砸盘腿：不受本门管'
                && wd.line === '本类型未设强度线（不按强度过滤）；短线在涨或主动买占优时过滤；最近一笔是买入时过滤；直线砸盘（腿内任意 3 秒跌幅 ≥25%）不过滤'
                && J({ ...smallBuy, fallLegSecAfterEntry: 3, fallLegMaxDrop3sPct: 5 }, BL, P_DUMP).blocked,
                'M3e 直线砸盘豁免覆盖买入臂（豁免的是整道门）：腿内 3 秒跌 ≥ 线 → 最新一笔是买入也放行；不够线 → 照拦');
        }
        // M4 引擎包装层透传（实验级 policyById；对拍=两个实验只差 config.sellPointTypes.policy）
        {
            const { AbstractTradingEngine } = require('../src/trading-engine/core/AbstractTradingEngine');
            const eng = Object.create(AbstractTradingEngine.prototype);
            eng._experimentId = 'test-sg'; eng.logger = { info() {}, warn() {}, error() {} };
            eng._persistFactorSellFilterSignal = async () => {};
            eng._factorSellFilterCfg = CFG; eng._sellPointTypeActiveById = null;
            const token = { token: '0xb96d', symbol: 'T270' };
            eng._sellPointTypePolicyById = null;
            const r0 = eng._factorSellFilterEvaluate(token, BL, smallBuy, 1);
            eng._sellPointTypePolicyById = SPTR.resolveSellPointTypePolicyOverride(P_ALL);
            const r1 = eng._factorSellFilterEvaluate(token, BL, smallBuy, 2);
            eng._sellPointTypePolicyById = SPTR.resolveSellPointTypePolicyOverride(P_BUY);
            const r2 = eng._factorSellFilterEvaluate(token, BL, { ...sellTick, chg5Pct: 0.5 }, 3);
            eng._sellPointTypePolicyById = null;
            ok(!r0.blocked && r0.rule === null && r1.blocked && r1.rule === 'strong_downtrend_hold' && r1.pointType.type === 'low_cap'
                && r1.gateLayer.rows.find((r) => r.id === 'strong_downtrend_hold').line.includes('最近一笔是买入时过滤')
                && !r2.blocked && r2.rule === null,
                'M4 ★ 包装层透传：同一帧——缺省放行 → 实验级两臂启用后拦 → 换成只开买入臂（该帧短线在涨但最近一笔=卖出）又放行');
        }
        // M5 两引擎行为（显式启用后；被拦不发卖信号 + 起腿冷却；下一笔是卖出 tick 才进确认窗 / 卖出）
        {
            const { FourMemeWssTradingEngine } = require('../src/trading-engine/implementations/FourMemeWssTradingEngine');
            const { BacktestEngine } = require('../src/trading-engine/implementations/BacktestEngine');
            const tok = { token: '0xb96d', symbol: 'T270', chain: 'bsc', status: 'bought' };
            const mk = (Proto, leg, policyById) => {
                const calls = { touch: [], persist: 0, emitted: [], touched: 0 };
                const eng = Object.create(Proto.prototype);
                Object.assign(eng, {
                    _experimentId: 't', logger: { info() {}, warn() {}, error() {}, debug() {} },
                    _manualSellLocks: new Set(), _sellingTokens: new Set(), _buyingTokens: new Set(),
                    _tokenPool: { getToken: () => tok, touchStrategyCooldown: (...a) => { calls.touch.push(a); return true; } },
                    _strategyEngine: { evaluate: () => leg },
                    _sellConfirmDebouncer: { clear() {}, touch() { calls.touched++; } },
                    _factorSellFilterCfg: CFG, _sellPointTypeActiveById: null,
                    _sellPointTypePolicyById: policyById ? SPTR.resolveSellPointTypePolicyOverride(policyById) : null,
                    _persistFactorSellFilterSignal: async () => { calls.persist++; },
                    _emitSellSignal: async (...a) => { calls.emitted.push(a); return { success: true }; },
                });
                return { eng, calls };
            };
            // 实时：低市值 + 两臂全开——证据 tick 是买入 → 拦（不发卖信号、起腿冷却）；下一笔是卖出 tick → 进确认窗
            const lv = mk(FourMemeWssTradingEngine, FL, P_ALL);
            const a1 = await lv.eng._evaluateSellPath('0xb96d', smallBuy, { timestamp: 1000 });
            const snap1 = { emitted: lv.calls.emitted.length, touched: lv.calls.touched, touch: lv.calls.touch.length, cooldownLeg: lv.calls.touch[0] && lv.calls.touch[0][2], persist: lv.calls.persist };
            const a2 = await lv.eng._evaluateSellPath('0xb96d', sellTick, { timestamp: 2000 });
            ok(a1.success === false && a1.reason === '因子卖出过滤拦截（strong_downtrend_hold）' && snap1.emitted === 0 && snap1.touched === 0
                && snap1.touch === 1 && snap1.cooldownLeg === 'sell_9_1' && snap1.persist === 1
                && a2.reason === '卖出确认去抖中' && lv.calls.touched === 1 && lv.calls.touch.length === 1 && lv.calls.emitted.length === 0,
                'M5a ★ 实时引擎：确认窗内那笔证据是买入 → 第六门拦（不发卖信号、拦截行留痕一次、起腿冷却 10s）；下一笔是卖出 tick → 过门进确认窗',
                { a1: a1.reason, a2: a2.reason, touch: lv.calls.touch.length, touched: lv.calls.touched });
            // 实时 fire 重评：快照里最新一笔仍是买入 → 不卖
            const lv2 = mk(FourMemeWssTradingEngine, FL, P_ALL);
            const a3 = await lv2.eng._reconfirmAndSell(tok, smallBuy, { startTs: 0, ticksSeen: 1, debounceMs: 1000, minTicks: 1, maxWaitMs: 3000 });
            ok(a3.success === false && a3.reason === '因子卖出过滤拦截（strong_downtrend_hold）' && lv2.calls.emitted.length === 0 && lv2.calls.touch.length === 1,
                'M5b 实时引擎 fire 重评：最新一笔是买入 → 不卖（条件仍真也不卖）', a3.reason);
            // 缺省（无覆盖）：同一帧照常进确认窗 / 照常卖（缺省现场）
            const lv0 = mk(FourMemeWssTradingEngine, FL, null);
            const b1 = await lv0.eng._evaluateSellPath('0xb96d', smallBuy, { timestamp: 3000 });
            const b2 = await lv0.eng._reconfirmAndSell(tok, smallBuy, null);
            ok(b1.reason === '卖出确认去抖中' && lv0.calls.touched === 1 && b2.success === true && lv0.calls.emitted.length === 1 && lv0.calls.touch.length === 0 && lv0.calls.persist === 0,
                'M5c ★ 缺省现场：无覆盖时同一帧照常进确认窗、fire 重评照常卖出（事故现场的缺省表现）');
            // 回测：首评 + fire 重评同款被拦；卖出 tick 的重评放行
            const bt = mk(BacktestEngine, FL, P_ALL);
            const c1 = await bt.eng._evaluateSellPathAt(tok, smallBuy, 1000, null);
            const c2 = await bt.eng._reconfirmAndSell(tok, smallBuy, 2000);
            const snap2 = { emitted: bt.calls.emitted.length, cooldownAt: bt.calls.touch.map((a) => a[3]).join(',') };
            const c3 = await bt.eng._reconfirmAndSell(tok, sellTick, 3000);
            ok(c1.success === false && c1.reason === '因子卖出过滤拦截（strong_downtrend_hold）' && c2.reason === c1.reason
                && snap2.emitted === 0 && snap2.cooldownAt === '1000,2000'
                && c3.success === true && bt.calls.emitted.length === 1 && bt.calls.touch.length === 2
                && bt.calls.emitted[0][5].gateLayer.rows.find((r) => r.id === 'strong_downtrend_hold').hit === false
                && bt.calls.emitted[0][5].gateLayer.rows.find((r) => r.id === 'strong_downtrend_hold').value.endsWith('最近一笔=卖出'),
                'M5d ★ 回测引擎：首评 + fire 重评同款被拦（冷却时刻=虚拟时钟）；下一笔卖出 tick 的重评放行卖出、留痕值列「最近一笔=卖出」',
                { c1: c1.reason, c2: c2.reason, c3: c3.success });
        }
        // M6 启动防线：policy 形状（强度线两键同在同缺；未设线时至少写一条过滤臂）+ FA 键 + 注册表可配形状
        {
            const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator');
            const faKeys = new FourMemeFactorAggregator({}).getFactorKeys();
            ok(faKeys.has('anchorTickIsBuy'), 'M6a FA 因子集含 anchorTickIsBuy（最近一笔 tick 是否买入——买入侧 T223 既有键，T270 卖侧复用；未知因子三防线自动认得）');
            const V = (v) => { try { SPTR.validatePolicyDims({ strongDowntrend: v }, 'x'); return null; } catch (e) { return e.message; } };
            const good = [{ blockIfUptrend: true }, { blockIfBuyTick: true }, ARMS, { blockIfBuyTick: true, dumpDropPct: 25 },
                { ...L.mid_cap, blockIfBuyTick: true }, { minLegSec: 30, minDepthPct: 20 }, { blockIfUptrend: false, blockIfBuyTick: true }, 'skip'];
            const bad = [null, {}, [30, 20], { minLegSec: 30 }, { minDepthPct: 20 }, { minLegSec: 0, minDepthPct: 20 },
                { minLegSec: null, minDepthPct: 15, blockIfBuyTick: true }, { minLegSec: '30', minDepthPct: 20 },
                { blockIfUptrend: false }, { blockIfBuyTick: false }, { blockIfUptrend: false, blockIfBuyTick: false }, { dumpDropPct: 25 },
                { blockIfBuyTick: 'true' }, { blockIfBuyTick: 1 }, { blockIfBuyTick: true, nope: 1 }, { blockIfBuyTick: true, dumpDropPct: 0 }, { blockIfBuyTick: true, dumpDropPct: 100 }];
            const badMsgs = bad.map(V);
            ok(good.every((g) => V(g) === null) && badMsgs.every((m) => /strongDowntrend 非法/.test(m || '')),
                `M6b ★ 启动防线：合法形状 ${good.length} 种通过（只开一臂 / 两臂 / 带直线砸盘线 / 强度线 + 臂 / 'skip'）；非法 ${bad.length} 种一律 throw 拒启（空对象 / 只写强度线一键 / 非法线值 / 两臂都 false / 只写 dumpDropPct / 非布尔臂 / 未知键 / 豁免线越界）`,
                badMsgs.find((m) => !/strongDowntrend 非法/.test(m || '')));
            ok(JSON.stringify(SPTR.validatePolicyDims({ strongDowntrend: { blockIfBuyTick: true } }, 'x')) === '{"strongDowntrend":{"blockIfBuyTick":true}}'
                && JSON.stringify(SPTR.validatePolicyDims({ strongDowntrend: { ...L.mid_cap, blockIfBuyTick: true } }, 'x'))
                    === '{"strongDowntrend":{"minLegSec":15,"minDepthPct":15,"blockIfUptrend":true,"blockIfBuyTick":true}}',
                'M6c 归一产物：未写的键不补（只开买入臂不带强度线键）；强度线 + 臂四键齐全');
            // 实验级覆盖解析同口径 + 分类产物带有效 policy
            const pol = SPTR.resolveSellPointTypePolicyOverride(P_ALL);
            const ptLow = SPTR.classifySellPointType(smallBuy, { policyById: pol });
            const ptMid = SPTR.classifySellPointType({ ...smallBuy, marketCap: 10 }, { policyById: pol });
            ok(JSON.stringify(ptLow.policy.strongDowntrend) === JSON.stringify(ARMS)
                && JSON.stringify(ptMid.policy.strongDowntrend) === JSON.stringify({ ...L.mid_cap, blockIfBuyTick: true })
                && ptLow.policy.famousHold === 'skip',
                "M6d 实验级覆盖：'*' 只开两臂 → 低市值有效 policy=两臂（在场门 skip 原样保留）；中等市值专属条目整条重写（线 + 三键）");
            let threw = null; try { SPTR.resolveSellPointTypePolicyOverride({ '*': { strongDowntrend: { blockIfBuyTick: false } } }); } catch (e) { threw = e; }
            ok(!!threw && /strongDowntrend 非法/.test(threw.message), 'M6e 实验级覆盖写「两臂都 false」=空门 → 克隆 / 启动阶段拒启（不静默生效）', threw && threw.message);
            // 注册表类型 policy 写成只开过滤臂 → 启动防线通过（缺省现场反证：写进注册表即改变行为；还原后未列）
            const saved = byId.low_cap.policy;
            let onReg = null; let offReg = null; let vThrew = null;
            try {
                byId.low_cap.policy = { ...saved, strongDowntrend: ARMS };
                try { SPTR.assertSellPointTypesValid(faKeys); } catch (e) { vThrew = e; }
                onReg = SGL.judgeSellGateLayer(CFG, smallBuy, BL, null);
            } finally { byId.low_cap.policy = saved; }
            offReg = SGL.judgeSellGateLayer(CFG, smallBuy, BL, null);
            ok(!vThrew && onReg.blocked && onReg.rule === 'strong_downtrend_hold' && !offReg.blocked
                && !('strongDowntrend' in byId.low_cap.policy),
                'M6f ★★ 缺省现场反证：注册表低市值 policy 写入两臂 → 启动防线通过、同一帧由放行变拦；还原后未列（缺省关闭的全部开关量就是这一处）', vThrew && vThrew.message);
        }
        // M7 源码锁：判据口径 + 启动防线 + 页面标签与版本号 + 启动日志
        {
            const gsrc = SRC('src/trading-engine/core/sell-gate-layer.js');
            ok(/const lastTickBuy = f\.anchorTickIsBuy;/.test(gsrc) && /const latestTickIsBuy = lastTickBuy === 1;/.test(gsrc)
                && gsrc.includes('(blockIfBuyTick && latestTickIsBuy)') && gsrc.includes('(blockIfUptrend && uptrendOrBuying)')
                && /const strengthWeak = hasStrengthLine && downtrendStrong !== true;/.test(gsrc)
                && gsrc.includes("'最近一笔是买入时'") && gsrc.includes('${t}同样过滤') && gsrc.includes('${t}过滤'),
                'M7a 源码锁：买入臂读 FA anchorTickIsBuy、严格 ===1（0/null/缺失都不算买入）；强度判定只在设了线时参与');
            const rsrc = SRC('src/market-analysis/sell-point-type-router.js');
            ok(/const lineShapeOk = \(hasLeg === hasDepth\) && \(!hasLeg \|\| hasLine\);/.test(rsrc) && /!\(hasLine \|\| hasArm\)/.test(rsrc)
                && /v\.blockIfUptrend === true \|\| v\.blockIfBuyTick === true/.test(rsrc),
                'M7b 源码锁：启动防线——强度线两键同在同缺 + 至少一条过滤臂');
            const psrc = SRC('src/web/static/js/experiment_signals.js');
            ok(/下跌止损过滤（未设强度线）/.test(psrc) && /最近一笔是买入同样过滤/.test(psrc)
                && SRC('src/web/templates/experiment_signals.html').includes('/static/js/experiment_signals.js?v='),
                'M7c 源码锁：信号页 ⓪ 类型卡只开过滤臂的标签 + 臂后缀');
            const esrc = SRC('src/trading-engine/core/AbstractTradingEngine.js');
            ok(/下跌止损过滤\(未设强度线\)/.test(esrc) && esrc.includes("'+买入tick不卖'"), 'M7d 源码锁：启动日志逐类型打有效 policy（未设强度线 / 买入臂）');
        }
    }
    }

}
})().catch((e) => { fail++; console.error(`❌ H/I 段执行异常: ${(e && e.stack) || e}`); }).then(() => {
    console.log(`\n卖出过滤门层单测：${pass} 通过, ${fail} 失败`);
    process.exit(fail > 0 ? 1 : 0);
});
