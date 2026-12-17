'use strict';
/**
 * T368 做市币形态持续检测（2026-12-17 用户看 w0 回测 `w0-1216-1217`（dfe3d767）票 ONE
 * 0x421b4ef7…7777 信号页：「如果是预做市币买入的，做市币形态已经破了，那么不被 famous 等卖出门管……
 * 我认为要持续的检测做市币的形态，如果发现已经确认不再是做市币（相比买入，要求肯定要放的松一些），
 * 那么下跌卖出信号不要被过滤」）。
 *
 * 买入后持续用「宽松版做市形态」判断当前是否仍算做市币：**跌破任一核心形态子句的宽松线 = 确认
 * 不再是做市币** → sell-gate-layer 豁免全部过滤门（通过门 weak_zhuang 不豁免——那是检测腿语义）。
 * 豁免适用资格在 sell-gate-layer：**首买做市仓位（rebought 非 1）+ 亏损（profitPercent < 0，与 T246
 * 「做市亏损形态失去」同线）**——首轮 A/B 证明回补轮（P30 等）与浮盈回撤期豁免会卖飞/丢回补（−0.89 B）。
 * 宽松线相对做市买入判据（普通做市币 P26 / 早买待确认 P29）全部放宽（「相比买入要求放得松一些」）：
 *   - 每块有交易 `blockGapLe1Pct16`：买入 >= 80 → 宽松 >= 60
 *     （同值=T240 历史形态破位研究线 / T363 后段做市的 blockGapLe1Pct64 >= 60）
 *   - 同块钱包成对买入 `bundle2WalletBnbSharePct`：买入 >= 60 → 宽松 >= 40；
 *     另看近 16 个已闭合买入块窗口 `bundle2WalletBnbShareWinPct` >= 40（T363 键，买点后持续的成对买入）
 *   - 活跃度 `actTotalBnb`（近 10s 成交额）：买入 >= 1.4 / 2.5 → 宽松 >= 0.29（波内买入地板线；近乎无成交）
 *   - 节奏 `tradesPerSecSinceLaunch`：买入 >= 1.5 → 宽松 >= 1.0
 *
 * 口径纪律：
 *   - 纯函数读卖出评估时刻 FA 因子表（无状态、无 Date.now）——三态引擎同源；
 *   - 缺失 / 非有限数不算「已确认失效」（null fail-closed 于豁免——证据缺席照常由门拦）；
 *   - 仅 `boughtByPointType` ∈ 做市买入类型清单（market-maker-types.js 单一真相源）的仓位适用；
 *     买入类型写一次、首买定终身（mm_early_confirm 确认后仍是该类型）。
 */
const { isMarketMakerBuyType } = require('./market-maker-types');

/** 宽松「仍是做市币」线（任一核心形态键存在且严格小于本线 → 确认不再是做市币） */
const MM_SHAPE_LOOSE_FLOORS = Object.freeze({
    blockGapLe1Pct16: 60,
    bundle2WalletBnbSharePct: 40,
    bundle2WalletBnbShareWinPct: 40,
    actTotalBnb: 0.29,
    tradesPerSecSinceLaunch: 1.0,
});

/**
 * 是否已确认不再是做市币（豁免判据；只在做市买入类型仓位上生效）。
 * @param {Object|null} factors - 卖出评估时刻 FA 因子表
 * @returns {boolean}
 */
function isMarketMakerShapeLost(factors) {
    if (!factors || !isMarketMakerBuyType(factors.boughtByPointType)) return false;
    for (const key of Object.keys(MM_SHAPE_LOOSE_FLOORS)) {
        const v = factors[key];
        if (typeof v === 'number' && Number.isFinite(v) && v < MM_SHAPE_LOOSE_FLOORS[key]) return true;
    }
    return false;
}

module.exports = {
    MM_SHAPE_LOOSE_FLOORS,
    isMarketMakerShapeLost,
};
