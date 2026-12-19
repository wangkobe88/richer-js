'use strict';
/**
 * T360 / T360 修订 高点回撤锁利卖腿（2026-12-17 用户看 w0 普通做市币 ONE 0x79659c9b…7777 利润从 +179.7%
 * 回吐到 −2.3% 后裁定「增加锁定利润的机制……只做市即可……用市值更加合适，高市值允许的下跌小一些……全卖」；
 * 首版六档（含 8.1~13.4 -25% / 6~8.1 -30% / <6 -40%）五窗引擎 A/B Δ净 −4.2413 B 强负，伤害集中在低档
 * 低浮盈过早离场 → 用户 2026-12-17 修订「≥40 −15% / 27~40 −20% / 13.4~27 −25%，其它区间不增加这个最高点
 * 下跌止损卖出策略」；落定前用户再修订「13.4~27 这个范围可能也有点偏大，我觉得可以提到 15-27，稍微避免一点误伤」
 * → 末档下限 13.4 → 15）。
 *
 * 触发层（策略包卖腿，写进门层签名豁免）：T360 落定续三（2026-12-17 用户裁定「"高点回撤锁利"这个卖腿，
 * 当前所有的策略皆可用」）→ 放开至**全部买入点类型**（条件不再带做市类型前缀；任意持仓只要因子可达即生效）；
 * 分档基准 = **当前市值 `marketCap`**（T360 落定续六 2026-12-19 用户裁定「mcapPeakBnb 改为 当前市值」：
 *   原按持仓期峰市值 `mcapPeakBnb` 分档，卖出判定可能落在与当前市值不符的更严格档位；改为当前市值后，
 *   档位随现价回落自动降档——如峰值 16.35 BNB 跌到当前 9.94 BNB 落 <10 档 −45% 而非 15~27 档 −30%）；
 * 当前市值分五档（档位越高允许回撤越小——高市值回撤更危险、快跑）：
 *   ≥40 −20% / 27~40 −25% / 15~27 −30%（高三档）；10~15 −40% / <10 −45%（低两档）
 * （T360 落定续二 2026-12-17 用户裁定补两档；T360 落定续四 2026-12-18 用户裁定前四档回撤线各放宽 5pt，
 *   <10 −45% 不变）；同峰价轨 `drawdownFromHighestSinceLastBuy` 达本档回撤线 → 立即全清
 * （bypassDebounce + cards:'all'）。两键均已有 FA 因子，零新 FA 键；null 比较恒 false fail-closed
 * （marketCap 缺失不触发）。
 *
 * 门层豁免分档（T360 落定续二 用户裁定；T360 落定续六 基准同步为当前市值 `marketCap`）：
 *   - 低两档（marketCap < 15：10~15 / <10）→ 全部过滤门都不拦（留痕 exempt='profit_lock'）；
 *   - 高三档（marketCap >= 15：≥40 / 27~40 / 15~27）→ 仅币龄 `tokenAgeSec` ≤90s 时豁免
 *     famous_hold / smart_hold / machine_hold 三个在场门；币龄 >90s 后照常被 famous 等门过滤
 *     （tokenAgeSec 缺证据 fail-closed 不豁免）。
 * 旧包（存量实验/回放）条件仍引用 `mcapPeakBnb` → sell-gate-layer 按签名兼容并按 `mcapPeakBnb` 分档；
 * 新条件引用 `marketCap` 与 `drawdownFromHighestSinceLastBuy`（且不含 boughtByPointType）→ 按当前市值分档。
 * T360 落定续三 起类型前缀移除，classifyExitKind 改按同一签名（两键同在）归 `mm_exit`。
 * T371 起 mm_recovery_reentry / P30 已删除（做市形态未破位由后段做市 late 接手），mm_exit 仅留离场分类。
 */

/** 当前市值分档（BNB，与 sell-point-type-router SELL_CAP_LINES 同线）→ 自峰回撤触发线（负百分比 %）：
 *  档位越高（市值越大）允许的下跌越小。T360 落定续二（2026-12-17 用户裁定）补两档低市值：10~15 / <10；
 *  T360 落定续四（2026-12-18 用户裁定）五档线修订为 ≥40 −20% / 27~40 −25% / 15~27 −30% /
 *  10~15 −40% / <10 −45%（前四档各放宽 5pt，末档不变）；T360 落定续六（2026-12-19 用户裁定
 *  「mcapPeakBnb 改为 当前市值」）分档基准由持仓期峰市值 mcapPeakBnb → 当前市值 marketCap。
 *  marketCap 缺失（无可靠价/无 totalSupply）= null → 全部比较恒 false fail-closed。
 *  ⚠门层豁免分档线见 PROFIT_LOCK_HIGH_TIER_MIN_MCAP：<15（低两档）任何过滤门不拦；
 *  ≥15（高三档）仅币龄 ≤ PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC 时豁免 famous/smart/machine 三门。 */
const PROFIT_LOCK_HIGH_TIER_MIN_MCAP = 15;
const PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC = 90;
const PROFIT_LOCK_TIER_MCAP_KEY = 'marketCap';
const PROFIT_LOCK_LEGACY_TIER_MCAP_KEY = 'mcapPeakBnb';
const PROFIT_LOCK_DRAWDOWN_KEY = 'drawdownFromHighestSinceLastBuy';
const PROFIT_LOCK_MCAP_TIERS = Object.freeze([
    Object.freeze({ minMcap: 40, maxMcap: null, drawdownPct: -20, label: '极高市值≥40' }),
    Object.freeze({ minMcap: 27, maxMcap: 40, drawdownPct: -25, label: '超高市值27~40' }),
    Object.freeze({ minMcap: 15, maxMcap: 27, drawdownPct: -30, label: '高市值15~27' }),
    Object.freeze({ minMcap: 10, maxMcap: 15, drawdownPct: -40, label: '中高市值10~15' }),
    Object.freeze({ minMcap: null, maxMcap: 10, drawdownPct: -45, label: '低市值<10' }),
]);

/** 单档条件串：下限 `>=` + 上限 `<`（首档只写下限；末档只写上限），再 ∧ 回撤线 */
function tierClause(t) {
    const parts = [];
    if (t.minMcap != null) parts.push(`${PROFIT_LOCK_TIER_MCAP_KEY} >= ${t.minMcap}`);
    if (t.maxMcap != null) parts.push(`${PROFIT_LOCK_TIER_MCAP_KEY} < ${t.maxMcap}`);
    parts.push(`${PROFIT_LOCK_DRAWDOWN_KEY} <= ${t.drawdownPct}`);
    return `(${parts.join(' AND ')})`;
}

/** 完整卖腿条件：不限定买入点类型（T360 落定续三，全部策略皆可用）∧（按当前市值分档的 自峰回撤 ≥ 档位线） */
function buildProfitLockCondition(tiers = PROFIT_LOCK_MCAP_TIERS) {
    return `(${tiers.map(tierClause).join(' OR ')})`;
}

const PROFIT_LOCK_EXIT_CONDITION = buildProfitLockCondition();

/** 是否高点回撤锁利腿条件（新包=marketCap 分档 + 自峰回撤；旧包=mcapPeakBnb 分档 + 自峰回撤）。
 *  新签名排除同样引用 marketCap+drawdown 的做市卖腿（它们带 boughtByPointType 前缀）。 */
function isProfitLockExitCondition(condText) {
    if (!condText || !condText.includes(PROFIT_LOCK_DRAWDOWN_KEY)) return false;
    if (condText.includes(PROFIT_LOCK_LEGACY_TIER_MCAP_KEY)) return true;
    return condText.includes(PROFIT_LOCK_TIER_MCAP_KEY) && !condText.includes('boughtByPointType');
}

/** 该条件用的分档因子键（旧包 mcapPeakBnb / 新包 marketCap）——门层分档豁免与离场识别共用 */
function profitLockTierBasis(condText) {
    return condText && condText.includes(PROFIT_LOCK_LEGACY_TIER_MCAP_KEY)
        ? PROFIT_LOCK_LEGACY_TIER_MCAP_KEY : PROFIT_LOCK_TIER_MCAP_KEY;
}

/** 卖腿定义（追加卖腿数组末位；T360 落定续五 走卖确认窗 1500ms·3tick·上限 60s 后全清） */
const PROFIT_LOCK_SELL_LEG = Object.freeze({
    id: 'profitLockExit',
    name: '高点回撤锁利-即刻全清',
    action: 'sell',
    cards: 'all',
    priority: 0,
    condition: PROFIT_LOCK_EXIT_CONDITION,
    bypassDebounce: false,
    sellDebounce: { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 },
    cooldownSec: null,
    maxExecutions: null,
    description: '【T360 落定续五 高点回撤锁利（全部策略可用：不限定买入点类型）】当前市值五档容忍自峰回撤：'
        + '≥40 BNB 回撤 ≥20% / 27~40 ≥25% / 15~27 ≥30% / 10~15 ≥40% / <10 ≥45% → 确认窗 1500ms·3tick·上限 60s 后全清'
        + '（T360 落定续五 用户裁定「增加适当的 debounce」）。T360 落定续六（2026-12-19 用户裁定「mcapPeakBnb 改为 当前市值」）：'
        + '分档基准由持仓期峰市值 mcapPeakBnb 改为当前市值 marketCap。门层分档豁免（T360 落定续二 用户裁定，基准同步当前市值）：'
        + '低两档（当前市值 <15：10~15 / <10）任何过滤门都不拦（famous/smart/machine/recovery 等，exempt=profit_lock）；'
        + '高三档（当前市值 ≥15：≥40 / 27~40 / 15~27）仅币龄 tokenAgeSec ≤90s 时豁免 famous/smart/machine 三在场门，'
        + '币龄 >90s 后照常被 famous 等门过滤。触发腿条件引用 marketCap 与 drawdownFromHighestSinceLastBuy，'
        + 'sell-gate-layer 按签名识别；classifyExitKind 按同一签名归 mm_exit。'
        + '高市值允许的下跌更小（档位越高回撤线越紧）。',
});

module.exports = {
    PROFIT_LOCK_TIER_MCAP_KEY,
    PROFIT_LOCK_LEGACY_TIER_MCAP_KEY,
    PROFIT_LOCK_DRAWDOWN_KEY,
    PROFIT_LOCK_HIGH_TIER_MIN_MCAP,
    PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC,
    PROFIT_LOCK_MCAP_TIERS,
    PROFIT_LOCK_EXIT_CONDITION,
    PROFIT_LOCK_SELL_LEG,
    buildProfitLockCondition,
    isProfitLockExitCondition,
    profitLockTierBasis,
    tierClause,
};
