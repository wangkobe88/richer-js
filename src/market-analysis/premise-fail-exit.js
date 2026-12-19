'use strict';
/**
 * T367 早买前提失效因子卖腿（2026-12-17）。
 *
 * 背景（用户看回测 dfe3d767 第0窗票 0x84ab1280…7777 早买前提离场后 +98.7% 裁定）：
 *   ① 「只改早买确认判据即可」——mm_early_confirm.premise.confirmCondition = 普通做市币判据去掉
 *      tradedBlkCount>=8 / minMaxBlockSpan>=8 两条累积子句（T418 再放宽 act>=2.1 / tps>=1.3 / gap>=75 / curVs>=75；
 *      普通做市币类型与 P26 腿判据不动）；
 *   ② 「把早买确认判据判定做市币不成立的时候改为发出一个由因子组成的卖出交易信号 / 做成因子卖腿（走正常信号）」——
 *      原引擎硬出口 premiseExit 退役，改为策略包普通卖腿 `premiseFailExit`：condition 由 FA 因子
 *      `entryPremiseFailed == 1` 组成（FA buildFactorMap 现算：待确认 ∧ 未确认 ∧〔now 严格超过
 *      sinceMs+timeoutMs ∨ 确认腿门拒置 failed〕），经正常卖信号链路（卖出点位类型 → 卖出过滤门 →
 *      信号落库 → 成交）触发全清；无 tick 的票由 1s 时限扫描调用正常卖路径兜住。
 *
 * 腿形态：全清（cards:'all'）、立即卖（bypassDebounce:true——「前提不成立快速卖出」；仍走卖信号
 * 正常三层：卖点类型归类 + 卖出过滤门恒算 + 信号 metadata 留痕）、无冷却（卖出失败/被门拦后下个
 * tick/1s 扫描重试）。追加卖腿数组末位（index 19 → 位置 id sell_19_0；既有位置 id 零漂移）。
 * 卖出成功分支按签名（condition 含 entryPremiseFailed）撤回本轮「已完成交易对」并复位入场锚
 *（T319 续二 续语义保留：前提没成立=这一轮不算数，该票对首买腿/普通做市腿重新可见）。
 */
const { PREMISE_FAIL_FACTOR } = require('../trading-engine/core/entry-premise');

/** 卖腿触发条件：纯因子表达式（FA 因子 entryPremiseFailed 在 buildFactorMap 随 now 现算） */
const PREMISE_FAIL_EXIT_CONDITION = `${PREMISE_FAIL_FACTOR} == 1`;

/** 卖腿定义（部署脚本追加卖腿数组末位；normalizeSellLegDebounce 二选一：bypassDebounce:true） */
const PREMISE_FAIL_EXIT_SELL_LEG = Object.freeze({
    id: 'premiseFailExit',
    name: '早买前提失效-超时全清',
    action: 'sell',
    cards: 'all',
    priority: 0,
    condition: PREMISE_FAIL_EXIT_CONDITION,
    bypassDebounce: true,
    cooldownSec: null,
    maxExecutions: null,
    description: '【T367 早买前提失效因子卖腿】condition = entryPremiseFailed == 1：FA 因子（buildFactorMap 现算）'
        + '= 早买待确认仓位（买入点类型带 premise，如 mm_early_confirm）∧ 未确认 ∧（now 严格超过 sinceMs+timeoutMs'
        + ' ∨ 确认腿在确认帧门拒置 failed）→ 1；无前提 / 已确认 / 未超时 = 0。经正常卖信号链路全清'
        + '（卖点类型归类 + 卖出过滤门恒算 + 信号 metadata 留痕，condition 与因子 chips 在信号页可查）；'
        + 'bypassDebounce 立即卖、cards:all 全清、无冷却（被拦/失败下个 tick 或 1s 时限扫描重试）。'
        + '卖出成功按签名撤回本轮已完成交易对并复位入场锚（前提没成立=这一轮不算数）。'
        + '替代原引擎硬出口 premiseExit（T319 续二 落地、T367 退役）；确认判据由 mm_early_confirm.premise.confirmCondition'
        + ' 覆盖（T367 普通做市币判据去掉 tradedBlkCount>=8 与 minMaxBlockSpan>=8；T418 再放宽 act>=2.1 / tps>=1.3 / gap>=75 / curVs>=75）。',
});

module.exports = {
    PREMISE_FAIL_EXIT_CONDITION,
    PREMISE_FAIL_EXIT_SELL_LEG,
};
