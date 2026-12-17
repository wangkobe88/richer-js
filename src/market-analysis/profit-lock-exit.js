'use strict';
/**
 * T360 / T360 修订 高点回撤锁利卖腿（2026-12-17 用户看 w0 普通做市币 ONE 0x79659c9b…7777 利润从 +179.7%
 * 回吐到 −2.3% 后裁定「增加锁定利润的机制……只做市即可……用市值更加合适，高市值允许的下跌小一些……全卖」；
 * 首版六档（含 8.1~13.4 -25% / 6~8.1 -30% / <6 -40%）五窗引擎 A/B Δ净 −4.2413 B 强负，伤害集中在低档
 * 低浮盈过早离场 → 用户 2026-12-17 修订「≥40 −15% / 27~40 −20% / 13.4~27 −25%，其它区间不增加这个最高点
 * 下跌止损卖出策略」；落定前用户再修订「13.4~27 这个范围可能也有点偏大，我觉得可以提到 15-27，稍微避免一点误伤」
 * → 末档下限 13.4 → 15）。
 *
 * 触发层（策略包卖腿，写进门层签名豁免）：做市买入类型（marketMakerBuyTypeCondition：market-maker-types 清单，T363 起含 market_maker_late_pit）；
 * 持仓期峰市值 `mcapPeakBnb` 分档（SPT 上两档同线 40/27；末档下限用户落定前改 15），仅 ≥15 三档启用，档位越高允许回撤越小
 * （高市值回撤更危险、快跑）；同峰价轨 `drawdownFromHighestSinceLastBuy` 达本档回撤线 → 立即全清
 * （bypassDebounce + cards:'all'）；<15 BNB 档不触发（fail-closed 交给既有卖腿/卖出门）。两键均已有 FA
 * 持仓期因子，零新 FA 键；null 比较恒 false fail-closed。
 *
 * 触发腿条件同时引用 `mcapPeakBnb` 与 `drawdownFromHighestSinceLastBuy` → sell-gate-layer 按签名
 * 豁免 famous_hold / smart_hold / machine_hold 三个在场门（留痕 exempt='profit_lock'）；
 * 条件含做市类型正向子句 → classifyExitKind 归 `mm_exit` → 现有 P30 mm_recovery_reentry 可在回补条件
 * 满足时再买回（回升四道质量门 + curVs∈[80,200] + 300s 内 + rebought IS NULL）。
 */
const { marketMakerBuyTypeCondition } = require('./market-maker-types');

/** 持仓期峰市值分档（BNB，与 sell-point-type-router SELL_CAP_LINES 同线）→ 自峰回撤触发线（负百分比 %）：
 *  档位越高（市值越大）允许的下跌越小；<15 BNB 不设档（不触发，其它区间不增加本策略；2026-12-17 用户落定前
 *  把末档下限 13.4 → 15「稍微避免一点误伤」）。
 *  mcapPeakBnb 缺失（totalSupply 不可得）= null → 全部比较恒 false fail-closed。 */
const PROFIT_LOCK_MCAP_TIERS = Object.freeze([
    Object.freeze({ minMcap: 40, maxMcap: null, drawdownPct: -15, label: '极高市值≥40' }),
    Object.freeze({ minMcap: 27, maxMcap: 40, drawdownPct: -20, label: '超高市值27~40' }),
    Object.freeze({ minMcap: 15, maxMcap: 27, drawdownPct: -25, label: '高市值15~27' }),
]);

/** 单档条件串：下限 `>=` + 上限 `<`（首档只写下限；末档只写上限），再 ∧ 回撤线 */
function tierClause(t) {
    const parts = [];
    if (t.minMcap != null) parts.push(`mcapPeakBnb >= ${t.minMcap}`);
    if (t.maxMcap != null) parts.push(`mcapPeakBnb < ${t.maxMcap}`);
    parts.push(`drawdownFromHighestSinceLastBuy <= ${t.drawdownPct}`);
    return `(${parts.join(' AND ')})`;
}

/** 完整卖腿条件：做市三类型 ∧（按持仓期峰市值分档的 自峰回撤 ≥ 档位线） */
function buildProfitLockCondition(tiers = PROFIT_LOCK_MCAP_TIERS) {
    return `(${marketMakerBuyTypeCondition()}) AND (${tiers.map(tierClause).join(' OR ')})`;
}

const PROFIT_LOCK_EXIT_CONDITION = buildProfitLockCondition();

/** 卖腿定义（追加卖腿数组末位；bypassDebounce 立即全清） */
const PROFIT_LOCK_SELL_LEG = Object.freeze({
    id: 'profitLockExit',
    name: '高点回撤锁利-即刻全清',
    action: 'sell',
    cards: 'all',
    priority: 0,
    condition: PROFIT_LOCK_EXIT_CONDITION,
    bypassDebounce: true,
    cooldownSec: null,
    maxExecutions: null,
    description: '【T360 修订 高点回撤锁利（只做市类型）】买入臂 ∈ 做市类型 ∧ 持仓期峰市值三档容忍自峰回撤：'
        + '≥40 BNB 回撤 ≥15% / 27~40 ≥20% / 15~27 ≥25% → 立即全清；<15 BNB 不触发'
        + '（bypassDebounce 立即卖；不经过卖确认窗）。触发腿条件同时引用 mcapPeakBnb 与 drawdownFromHighestSinceLastBuy，'
        + 'sell-gate-layer 按签名豁免 famous/smart/machine 三在场门（留痕 exempt=profit_lock）；'
        + '条件含做市类型正向子句 → classifyExitKind 归 mm_exit，卖后可由现有 P30 mm_recovery_reentry 回补。'
        + '高市值允许的下跌更小（档位越高回撤线越紧）。',
});

module.exports = {
    PROFIT_LOCK_MCAP_TIERS,
    PROFIT_LOCK_EXIT_CONDITION,
    PROFIT_LOCK_SELL_LEG,
    buildProfitLockCondition,
    tierClause,
};
