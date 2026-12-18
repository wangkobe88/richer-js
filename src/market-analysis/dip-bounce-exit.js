'use strict';
/**
 * T387 后段做市「波段坑位反弹」专属卖腿 dipBounceExit（2026-12-18 恢复；用户裁定「原先的微涨做市买入臂不变，你增加的波段做市买入臂再加入进去，就是那个有专属卖腿的策略」）。
 *
 * 背景：坑位反弹买入（FA 15s 滚动高点急跌 ≤−12% 触发坑位事件 → 事件内自坑底反弹 ≥2% 确认）
 *   出场应为「如果上涨则拿住，如果继续深跌则卖出」：静态模拟（t384 五窗 tick 缓存 FA 可靠价口径）
 *   自最高点回撤 10% 移动止盈（H=30min）在坑前市值 24~25 组中位 +3.1% / 均值 +5.7% / 胜率 57%，
 *   明显优于无条件长持与固定 −10%/−15% 硬止损；回撤止盈统一表达
 *   「买入后自最高点（含买入价）回撤 ≥ 10% 即全清」= 峰值未过买入价时等价 −10% 硬止损，
 *   峰值抬高后等价 10% 移动止盈。
 *
 * 腿形态：仅 boughtByPointType == 'late_pit_shakeout_reclaim'（独立波段做市买入臂）生效；condition =
 *   drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800（30min 时间上限防死仓）；
 *   全清（cards:'all'）、立即卖（bypassDebounce:true）、无冷却。
 *   追加卖腿数组末位（index 20 → 位置 id sell_19_0；既有位置 id 零漂移）。
 *   卖出过滤门：sell-gate-layer 按签名识别为风险退出腿——famous/smart/machine/recovery 四个
 *   在场门豁免（exempt='dip_bounce_exit'），其余门对本腿结构性不适用。
 */
const DIP_BOUNCE_EXIT_BUY_TYPE = 'late_pit_shakeout_reclaim';
const DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT = -10;
const DIP_BOUNCE_EXIT_MAX_HOLD_SEC = 1800;

const DIP_BOUNCE_EXIT_CONDITION = `boughtByPointType == '${DIP_BOUNCE_EXIT_BUY_TYPE}' AND `
    + `(drawdownFromHighestSinceLastBuy <= ${DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT} `
    + `OR realHoldDuration >= ${DIP_BOUNCE_EXIT_MAX_HOLD_SEC})`;

const DIP_BOUNCE_EXIT_SELL_LEG = Object.freeze({
    id: 'dipBounceExit',
    name: '波段坑位反弹-回撤止盈即刻全清',
    action: 'sell',
    cards: 'all',
    priority: 0,
    condition: DIP_BOUNCE_EXIT_CONDITION,
    bypassDebounce: true,
    cooldownSec: null,
    maxExecutions: null,
    description: '【T387 波段做市买入臂专属回撤止盈腿】仅 boughtByPointType == \'' + DIP_BOUNCE_EXIT_BUY_TYPE + '\' 生效：'
        + '自买入后最高点回撤 >= 10%（drawdownFromHighestSinceLastBuy <= -10，峰值含买入价——未涨过时等价 -10% 硬止损，'
        + '涨过后等价 10% 移动止盈）或持有 >= 1800s（realHoldDuration >= 1800）→ 立即全清。'
        + 'bypassDebounce 立即卖、cards:all 全清、无冷却。sell-gate-layer 按签名豁免 famous/smart/machine/recovery 四个在场门'
        + '（exempt=dip_bounce_exit），退出不被在场证据拖延。',
});

module.exports = {
    DIP_BOUNCE_EXIT_BUY_TYPE,
    DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT,
    DIP_BOUNCE_EXIT_MAX_HOLD_SEC,
    DIP_BOUNCE_EXIT_CONDITION,
    DIP_BOUNCE_EXIT_SELL_LEG,
};
