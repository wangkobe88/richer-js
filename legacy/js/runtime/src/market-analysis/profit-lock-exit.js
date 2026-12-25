'use strict';
/**
 * 高点回撤锁利卖腿（T360 / T360 修订 / T440 拆分五腿 + 分档基准改回买入后最高市值）。
 *
 * 起源（T360 2026-12-17 用户看 w0 普通做市币 ONE 0x79659c9b…7777 利润从 +179.7% 回吐到 −2.3%
 * 后裁定「增加锁定利润的机制……只做市即可……用市值更加合适，高市值允许的下跌小一些……全卖」）；
 * T360 落定续三（2026-12-17 用户裁定「"高点回撤锁利"这个卖腿，当前所有的策略皆可用」）→ 放开至
 * **全部买入点类型**（条件不带做市类型前缀；任意持仓只要因子可达即生效）；落定续四定五档回撤线
 * ≥40 −20% / 27~40 −25% / 15~27 −30% / 10~15 −40% / <10 −45%；落定续五走卖确认窗 1500ms·3tick·上限 60s。
 *
 * T440（2026-12-21 用户裁定「还有一个『从最高点下跌止损臂』中的市值，依然改成买入后最高市值，而不是
 * 当前市值，也把这一个卖出臂，拆分成多个」）：
 *   ① 分档基准改回**买入后最高市值 `mcapPeakBnb`**（FA 持仓期峰市值 = 入场后最高价×totalSupply，T107 键；
 *      撤销 T360 落定续六的「当前市值 marketCap」基准）——档位按持仓期峰市值分档、不随现价回落自动降档；
 *   ② 原单腿五档 OR 条件拆成 5 条独立卖腿（`PROFIT_LOCK_SELL_LEGS`，一档一腿；全部 priority 0、cards:'all'、
 *      确认窗 1500ms·3tick·上限 60s、无冷却），逐帧条件与原五档 OR 单腿等价（五档互斥、无遗漏）。
 * 五档（mcapPeakBnb 分档；档位越高允许回撤越小——高市值回撤更危险、快跑）：
 *   ≥40 −20% / 27~40 −25% / 15~27 −30%（高三档）；10~15 −40% / <10 −45%（低两档）。
 * 同峰价轨 `drawdownFromHighestSinceLastBuy` 达本档回撤线 → 全清；null 比较恒 false fail-closed
 * （mcapPeakBnb 缺失不触发）。
 *
 * 门层豁免分档（T360 落定续二 用户裁定；T440 起基准同步=该腿条件实际引用的分档因子 mcapPeakBnb）：
 *   - 低两档（分档市值 < 15：10~15 / <10）→ 全部过滤门都不拦（留痕 exempt='profit_lock'）；
 *   - 高三档（分档市值 >= 15：≥40 / 27~40 / 15~27）→ 仅币龄 `tokenAgeSec` ≤90s 时豁免
 *     famous_hold / smart_hold / machine_hold 三个在场门；币龄 >90s 后照常被 famous 等门过滤
 *     （tokenAgeSec 缺证据 fail-closed 不豁免）。market_maker_late_pit 的 famous/smart 拦截保留（T363 续五）。
 * 签名兼容：新包条件引用 `mcapPeakBnb` + `drawdownFromHighestSinceLastBuy`；v176 及之前的存量包/回放条件
 * 引用 `marketCap` + `drawdownFromHighestSinceLastBuy`（无 boughtByPointType）→ sell-gate-layer 按
 * `profitLockTierBasis` 区分分档因子（mcapPeakBnb / marketCap）照常识别与分档。
 * classifyExitKind 按同一签名归 `mm_exit`（T371 起 P30 已删除，mm_exit 仅留离场分类）。
 */

/** 分档市值（BNB，与 sell-point-type-router SELL_CAP_LINES 同线）→ 自峰回撤触发线（负百分比 %）：
 *  档位越高（市值越大）允许的下跌越小。T440 起分档基准=买入后最高市值 mcapPeakBnb。
 *  mcapPeakBnb 缺失（无可靠价/无 totalSupply）= null → 全部比较恒 false fail-closed。
 *  ⚠门层豁免分档线见 PROFIT_LOCK_HIGH_TIER_MIN_MCAP：<15（低两档）任何过滤门不拦；
 *  ≥15（高三档）仅币龄 ≤ PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC 时豁免 famous/smart/machine 三门。 */
const PROFIT_LOCK_HIGH_TIER_MIN_MCAP = 15;
const PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC = 90;
/** 当前（T440 起）分档因子键 = 买入后最高市值 */
const PROFIT_LOCK_TIER_MCAP_KEY = 'mcapPeakBnb';
/** 旧包（v176 及之前，T360 落定续六 ~ T439）分档因子键 = 当前市值（门层与签名兼容用） */
const PROFIT_LOCK_LEGACY_TIER_MCAP_KEY = 'marketCap';
const PROFIT_LOCK_DRAWDOWN_KEY = 'drawdownFromHighestSinceLastBuy';
const PROFIT_LOCK_MCAP_TIERS = Object.freeze([
    Object.freeze({ id: 'profitLockExitMega', key: 'Mega', minMcap: 40, maxMcap: null, drawdownPct: -20, label: '极高市值≥40', nameLabel: '极高市值≥40' }),
    Object.freeze({ id: 'profitLockExitUltra', key: 'Ultra', minMcap: 27, maxMcap: 40, drawdownPct: -25, label: '超高市值27~40', nameLabel: '超高市值27~40' }),
    Object.freeze({ id: 'profitLockExitHigh', key: 'High', minMcap: 15, maxMcap: 27, drawdownPct: -30, label: '高市值15~27', nameLabel: '高市值15~27' }),
    Object.freeze({ id: 'profitLockExitMid', key: 'Mid', minMcap: 10, maxMcap: 15, drawdownPct: -40, label: '中高市值10~15', nameLabel: '中高市值10~15' }),
    Object.freeze({ id: 'profitLockExitLow', key: 'Low', minMcap: null, maxMcap: 10, drawdownPct: -45, label: '低市值<10', nameLabel: '低市值10以下' }),
]);

/** 单档条件串：下限 `>=` + 上限 `<`（首档只写下限；末档只写上限），再 ∧ 回撤线 */
function tierClause(t) {
    const parts = [];
    if (t.minMcap != null) parts.push(`${PROFIT_LOCK_TIER_MCAP_KEY} >= ${t.minMcap}`);
    if (t.maxMcap != null) parts.push(`${PROFIT_LOCK_TIER_MCAP_KEY} < ${t.maxMcap}`);
    parts.push(`${PROFIT_LOCK_DRAWDOWN_KEY} <= ${t.drawdownPct}`);
    return parts.join(' AND ');
}

/** 五档合一条件串（仅供等价性对拍 / 历史引用；现行主包用 PROFIT_LOCK_SELL_LEGS 五条独立腿） */
function buildProfitLockCondition(tiers = PROFIT_LOCK_MCAP_TIERS) {
    return `(${tiers.map((t) => `(${tierClause(t)})`).join(' OR ')})`;
}

/** 是否高点回撤锁利腿条件（T440 起=mcapPeakBnb 分档 + 自峰回撤；旧包=marketCap 分档 + 自峰回撤）。
 *  旧签名排除同样引用 marketCap+drawdown 的做市卖腿（它们带 boughtByPointType 前缀）。 */
function isProfitLockExitCondition(condText) {
    if (!condText || !condText.includes(PROFIT_LOCK_DRAWDOWN_KEY)) return false;
    if (condText.includes(PROFIT_LOCK_TIER_MCAP_KEY)) return true;
    return condText.includes(PROFIT_LOCK_LEGACY_TIER_MCAP_KEY) && !condText.includes('boughtByPointType');
}

/** 该条件用的分档因子键（T440 起 mcapPeakBnb / 旧包 marketCap）——门层分档豁免与离场识别共用 */
function profitLockTierBasis(condText) {
    return condText && condText.includes(PROFIT_LOCK_TIER_MCAP_KEY)
        ? PROFIT_LOCK_TIER_MCAP_KEY : PROFIT_LOCK_LEGACY_TIER_MCAP_KEY;
}

/** 卖腿定义数组：五档各一条独立卖腿（一档一腿；priority 0 全清、确认窗 1500ms·3tick·上限 60s） */
const PROFIT_LOCK_SELL_LEGS = Object.freeze(PROFIT_LOCK_MCAP_TIERS.map((t, i) => Object.freeze({
    id: t.id,
    name: `高点回撤锁利-${t.nameLabel}-即刻全清`,
    action: 'sell',
    cards: 'all',
    priority: 0,
    condition: tierClause(t),
    bypassDebounce: false,
    sellDebounce: { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 },
    cooldownSec: null,
    maxExecutions: null,
    description: `【T440 高点回撤锁利拆分腿 ${i + 1}/5：${t.label} 档】2026-12-21 用户裁定「『从最高点下跌止损臂』中的市值，依然改成买入后最高市值，`
        + `而不是当前市值，也把这一个卖出臂，拆分成多个」——分档基准=买入后最高市值 mcapPeakBnb（FA 持仓期峰市值，T107 键），`
        + `${t.label} 档自峰回撤 drawdownFromHighestSinceLastBuy <= ${t.drawdownPct}% → 确认窗 1500ms·3tick·上限 60s 后全清`
        + `（全策略可用：不限定买入点类型；priority 0 / cards:'all'）。原 T360 五档 OR 单腿 profitLockExit 拆成五条互斥卖腿之一`
        + `（逐帧等价）。门层分档豁免按 mcapPeakBnb：<15 低两档任何过滤门不拦（exempt=profit_lock）；`
        + `≥15 高三档仅币龄 tokenAgeSec ≤90s 时豁免 famous/smart/machine 三在场门（late_pit 的 famous/smart 拦截保留）。`
        + `条件引用 mcapPeakBnb + drawdownFromHighestSinceLastBuy → sell-gate-layer / classifyExitKind 按签名识别（归 mm_exit）。`,
})));

module.exports = {
    PROFIT_LOCK_TIER_MCAP_KEY,
    PROFIT_LOCK_LEGACY_TIER_MCAP_KEY,
    PROFIT_LOCK_DRAWDOWN_KEY,
    PROFIT_LOCK_HIGH_TIER_MIN_MCAP,
    PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC,
    PROFIT_LOCK_MCAP_TIERS,
    PROFIT_LOCK_SELL_LEGS,
    buildProfitLockCondition,
    isProfitLockExitCondition,
    profitLockTierBasis,
    tierClause,
};
