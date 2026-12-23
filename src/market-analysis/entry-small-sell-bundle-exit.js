'use strict';
/**
 * T443 买入后小额捆绑砸盘确认离场卖腿 entrySmallSellBundleExit（2026-12-21 用户提案 +
 * 裁定「可以」：实验 695ed6ee w0 票 FakeCZ 0xb74c7597…7777 买入后 23:42:27 出现 10 钱包
 * 同块小额砸盘，原卖腿 profitLockExitMid 直到 23:42:36 才在 −38.1% 离场）。
 *
 * 事件指纹（FA 计算，见 FourMemeFactorAggregator._noteEntrySmallSellBundle*）：
 *   - 买入后同一 block 内不同卖方钱包（wallet=sender||trader）数 >= 10；
 *   - 每钱包该块卖额 >= 0.015 BNB（尘线）且 <= 0.15 BNB（小额上限）；
 *   - 合格卖方中「此前无本票买入记录（首次买入块号 > 该卖出块号 或 从未买入）」占比 >= 80%
 *     （即前买占比 <= 20%——案源 9/10 马甲钱包从未在二级市场买入，筹码由操作钱包同批分发；
 *      热门票活跃做市钱包同块小额卖（前买 10/10，如 FLAPPY）不命中）。
 *   事件成立后 FA 输出 `secSinceEntrySmallSellBundle`（距最近一次合格事件秒数；无事件/未持仓
 *   = null）与观察键 `entrySmallSellBundleWallets`（合格事件最大钱包数；0=无）。
 *
 * 卖腿条件：`secSinceEntrySmallSellBundle <= 30 AND drawdownFromHighestSinceLastBuy <= -20`
 *   —— 事件完成后 30 秒内，持仓期最高价（滚动峰值，与 profitLockExit 同口径）回撤 ≥20% 即全清。
 *   null（无事件 / 未持仓 / 证据缺失）比较恒 false = fail-closed 不触发。
 *   全清（cards:'all'）、立即卖（bypassDebounce:true）、P0、冷却 10s；追加卖腿数组末位。
 *   卖出过滤门：sell-gate-layer 按签名识别为作弊确认离场腿——famous/smart/machine/recovery
 *   四个在场门豁免（exempt='small_sell_bundle_exit'），其余门对本腿结构性不适用。
 */
const ENTRY_SMALL_SELL_BUNDLE = Object.freeze({
    SIGNATURE_FACTOR: 'secSinceEntrySmallSellBundle',
    WALLETS_FACTOR: 'entrySmallSellBundleWallets',
    MIN_WALLETS: 10,
    MIN_WALLET_BNB: 0.015,
    MAX_WALLET_BNB: 0.15,
    MAX_PRIOR_BUY_SHARE: 0.2,
    WINDOW_SEC: 30,
    DRAWDOWN_PCT: -20,
});

// P-20261222-0625-sellpoint-buy（Boss BR-20261222-1）：T4 loose05 小额多钱包砸盘排除口径常量
// （curBlockSellBundleDump 复合键的 loose 分支；与 T443 exact 常量同宿主单一真相源）。
// 判据：当前块卖方钱包数 >= 5 ∧ 每钱包卖额中位 <= 0.055 BNB ∧ 无前买占比 >= 80% ∧ 块卖 > 块买。
const ENTRY_SMALL_SELL_BUNDLE_LOOSE05 = Object.freeze({
    MIN_WALLETS: 5,
    MAX_MEDIAN_BNB: 0.055,
    MIN_NO_PRIOR_BUY_SHARE: 0.8,
});

const ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION =
    `${ENTRY_SMALL_SELL_BUNDLE.SIGNATURE_FACTOR} <= ${ENTRY_SMALL_SELL_BUNDLE.WINDOW_SEC} `
    + `AND drawdownFromHighestSinceLastBuy <= ${ENTRY_SMALL_SELL_BUNDLE.DRAWDOWN_PCT}`;

const ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG = Object.freeze({
    id: 'entrySmallSellBundleExit',
    name: '买入后小额捆绑砸盘-回撤确认全清',
    action: 'sell',
    cards: 'all',
    priority: 0,
    condition: ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION,
    bypassDebounce: true,
    cooldownSec: 10,
    maxExecutions: null,
    description: '【T443 买入后小额捆绑砸盘确认离场腿】买入后同一 block 内 ≥10 个卖方钱包各卖 0.015~0.15 BNB '
        + '且 ≥80% 卖方此前无本票买入记录（马甲/分发特征；FakeCZ 案 10 钱包含 9 个无前买马甲）→ 事件成立；'
        + '事件完成后 30 秒内持仓期最高点回撤 ≥20%（secSinceEntrySmallSellBundle <= 30 AND '
        + 'drawdownFromHighestSinceLastBuy <= -20）→ 立即全清（cards:all、bypassDebounce、P0、冷却 10s）。'
        + 'sell-gate-layer 按签名豁免 famous/smart/machine/recovery 四个在场门（exempt=small_sell_bundle_exit）。',
});

/** 条件签名：引用 T443 事件因子即认本腿（触发腿身份事实，供卖出门层豁免）。 */
function isEntrySmallSellBundleExitCondition(condText) {
    return typeof condText === 'string'
        && condText.includes(ENTRY_SMALL_SELL_BUNDLE.SIGNATURE_FACTOR);
}

module.exports = {
    ENTRY_SMALL_SELL_BUNDLE,
    ENTRY_SMALL_SELL_BUNDLE_LOOSE05,
    ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION,
    ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG,
    isEntrySmallSellBundleExitCondition,
};
