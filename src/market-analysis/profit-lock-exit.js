'use strict';
/**
 * T360 高点回撤锁利卖腿（2026-12-17 用户看 w0 普通做市币 ONE 0x79659c9b…7777 利润从 +179.7% 回吐到 −2.3%
 * 后裁定「增加锁定利润的机制……只做市即可……用市值更加合适，高市值允许的下跌小一些……全卖」）。
 *
 * 触发层（策略包卖腿，写进门层签名豁免）：只做市三类型（marketMakerBuyTypeCondition）；
 * 持仓期峰市值 `mcapPeakBnb` 分档（与 SPT 市值档同线 40/27/13.4/8.1/6），分档越高允许回撤越小
 * （高市值回撤更危险、快跑）；同峰价轨 `drawdownFromHighestSinceLastBuy` 达本档回撤线 → 立即全清
 * （bypassDebounce + cards:'all'）。两键均已有 FA 持仓期因子，零新 FA 键；null 比较恒 false fail-closed。
 *
 * 触发腿条件同时引用 `mcapPeakBnb` 与 `drawdownFromHighestSinceLastBuy` → sell-gate-layer 按签名
 * 豁免 famous_hold / smart_hold / machine_hold 三个在场门（留痕 exempt='profit_lock'）；
 * 条件含做市三类型正向子句 → classifyExitKind 归 `mm_exit` → 现有 P30 mm_recovery_reentry 可在回补条件
 * 满足时再买回（回升四道质量门 + curVs∈[80,200] + 300s 内 + rebought IS NULL）。
 */
const { marketMakerBuyTypeCondition } = require('./market-maker-types');

/** 持仓期峰市值分档（BNB，与 sell-point-type-router SELL_CAP_LINES 同线）→ 自峰回撤触发线（负百分比 %）：
 *  档位越高（市值越大）允许的下跌越小。mcapPeakBnb 缺失（totalSupply 不可得）= null → 全部比较恒 false fail-closed。 */
const PROFIT_LOCK_MCAP_TIERS = Object.freeze([
    Object.freeze({ minMcap: 40, maxMcap: null, drawdownPct: -12, label: '极高市值≥40' }),
    Object.freeze({ minMcap: 27, maxMcap: 40, drawdownPct: -15, label: '超高市值27~40' }),
    Object.freeze({ minMcap: 13.4, maxMcap: 27, drawdownPct: -20, label: '高市值13.4~27' }),
    Object.freeze({ minMcap: 8.1, maxMcap: 13.4, drawdownPct: -25, label: '中等市值8.1~13.4' }),
    Object.freeze({ minMcap: 6, maxMcap: 8.1, drawdownPct: -30, label: '低市值6~8.1' }),
    Object.freeze({ minMcap: null, maxMcap: 6, drawdownPct: -40, label: '地板市值<6' }),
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
    description: '【T360 高点回撤锁利（只做市三类型）】买入臂 ∈ 做市三类型 ∧ 持仓期峰市值分档容忍自峰回撤：'
        + '≥40 BNB 回撤 ≥12% / 27~40 ≥15% / 13.4~27 ≥20% / 8.1~13.4 ≥25% / 6~8.1 ≥30% / <6 ≥40% → 立即全清'
        + '（bypassDebounce 立即卖；不经过卖确认窗）。触发腿条件同时引用 mcapPeakBnb 与 drawdownFromHighestSinceLastBuy，'
        + 'sell-gate-layer 按签名豁免 famous/smart/machine 三在场门（留痕 exempt=profit_lock）；'
        + '条件含做市三类型正向子句 → classifyExitKind 归 mm_exit，卖后可由现有 P30 mm_recovery_reentry 回补。'
        + '高市值允许的下跌更小（档位越高回撤线越紧）。',
});

module.exports = {
    PROFIT_LOCK_MCAP_TIERS,
    PROFIT_LOCK_EXIT_CONDITION,
    PROFIT_LOCK_SELL_LEG,
    buildProfitLockCondition,
    tierClause,
};
