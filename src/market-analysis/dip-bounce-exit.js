'use strict';
/**
 * T387 后段做市「坑位反弹」专属卖腿 dipBounceExit（2026-12-18；T387 修订：改绑既有 market_maker_late_pit 类型，删除 high_cap_dip_bounce 新类型）。
 *
 * 背景：用户同意 t384 五窗静态研究结论（交易台账 T387）——后段做市票（market_maker_late_pit，原 16 条做市形态判据保留 ∧
 *   坑位反弹入场）15s 内自高点急跌 >= 12% 触发坑位事件、自坑底反弹 >= 2% 确认买入后，
 *   出场应为「如果上涨则拿住，如果继续深跌则卖出」：静态模拟（t384 五窗 tick 缓存 FA 可靠价口径）
 *   自最高点回撤 10% 移动止盈（H=30min）在坑前市值 24~25 组中位 +3.1% / 均值 +5.7% / 胜率 57%
 *   （p10 -9.3% / p90 +35.6%），明显优于无条件长持（60s 后中位回落、50min 中位 -38.8%）与固定
 *   -10%/-15% 硬止损（被正常波动扫损：中位 -10~-15% / 胜率 28~37%）；回撤止盈统一表达
 *   「买入后自最高点（含买入价）回撤 >= 10% 即全清」= 峰值未过买入价时等价 -10% 硬止损，
 *   峰值抬高后等价 10% 移动止盈。
 *
 * 腿形态：仅 boughtByPointType == 'market_maker_late_pit' 生效；condition =
 *   drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800（30min 时间上限防死仓）；
 *   全清（cards:'all'）、立即卖（bypassDebounce:true）、无冷却（失败/被拦下个 tick 重试）。
 *   追加卖腿数组末位（index 19 → 位置 id sell_19_0；既有位置 id 零漂移）。
 *   卖出过滤门：sell-gate-layer 按签名（条件含 boughtByPointType == 'market_maker_late_pit' AND ∧
 *   drawdownFromHighestSinceLastBuy）识别本腿为风险退出腿——famous/smart/machine/recovery 四个
 *   在场门豁免（exempt='dip_bounce_exit'），与静态模拟「退出不被在场证据拖延」一致；
 *   其余门（strongDowntrend/stall_quiet/activity 仅管下跌/断流腿）对本腿结构性不适用。
 */
const DIP_BOUNCE_EXIT_BUY_TYPE = 'market_maker_late_pit';
const DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT = -10;
const DIP_BOUNCE_EXIT_MAX_HOLD_SEC = 1800;

const DIP_BOUNCE_EXIT_CONDITION = `boughtByPointType == '${DIP_BOUNCE_EXIT_BUY_TYPE}' AND `
    + `(drawdownFromHighestSinceLastBuy <= ${DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT} `
    + `OR realHoldDuration >= ${DIP_BOUNCE_EXIT_MAX_HOLD_SEC})`;

const DIP_BOUNCE_EXIT_SELL_LEG = Object.freeze({
    id: 'dipBounceExit',
    name: '坑位反弹-回撤止盈即刻全清',
    action: 'sell',
    cards: 'all',
    priority: 0,
    condition: DIP_BOUNCE_EXIT_CONDITION,
    bypassDebounce: true,
    cooldownSec: null,
    maxExecutions: null,
    description: '【T387 高市值后程票坑位反弹专属回撤止盈腿】仅 boughtByPointType == \'' + DIP_BOUNCE_EXIT_BUY_TYPE + '\' 生效：'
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
