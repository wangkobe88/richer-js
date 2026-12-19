'use strict';
/**
 * 做市买入点位类型全集（卖侧「做市专属逻辑」按这份清单判）。
 *
 * T313 落地（2026-12-10 用户「整理一下当前正在回测的策略，老的做市臂不要删除，可以给一个"强势做市币"的
 * 名字，然后再增加一个新的 普通做市币 买入臂，也就是正在迭代的新做市臂」；沿用 2026-12-08 裁定「一个旧版本
 * 一个新版本，做市币形态本来就会变化，在系统中长期维持两个版本」）：识别器两版并存——
 *   market_maker_rhythm_pit   「强势做市币」（T240 / T298 一线，闪电毕业形态；PT144 起改名 + 缺省不激活，
 *                              判据一字不动留档，实验级 --point-types 可再打开）
 *   market_maker_regular_pit  「普通做市币」（T313 新形态：温和首波 → 控盘持有 → 台阶式二波；缺省激活）
 *   mm_early_confirm          「做市币-早买待确认」（T319 续二 2026-12-15 落地：普通做市币判据放宽三条证据累积
 *                              子句先买 + 买入后 3 秒内普通做市币判据不成立即硬出口全清；缺省激活；确认后就是做市币仓位）
 *   market_maker_late_pit     「做市币-后段做市」（T363 2026-12-17：滚动窗口版做市识别，针对代币发出后一段时间才形成
 *                              做市形态的票；active:false 试验臂，实验级 pointTypes.active 启用）
 *
 * 买成交点 FA 把买信号的 pointType 写进 boughtByPointType（写一次、首买定终身）。以下「做市专属卖侧逻辑」
 * 一律按本清单判，以后新增做市识别器只改这里 + 注册表 + 包腿：
 *   ① 卖出点位类型「做市币止损」档（sell-point-type-router）；
 *   ② 做市亏损形态失去豁免（factor-sell-filter / sell-gate-layer 的 mmLossBrokenExempt）；
 *   ③ 包内三条卖腿条件（做市形态破位 / 做市币止损 / 硬止损排除）——它们是因子表达式字符串，由
 *      marketMakerBuyTypeCondition / notMarketMakerBuyTypeCondition 生成，单测与包内字面量对锁。
 */
const MARKET_MAKER_BUY_TYPES = Object.freeze(['market_maker_rhythm_pit', 'market_maker_low_pit', 'market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit', 'late_pit_shakeout_reclaim']);
const MARKET_MAKER_BUY_TYPE_SET = new Set(MARKET_MAKER_BUY_TYPES);

/** 买入点位类型是否属于做市（undefined / null / 非字符串 → false） */
function isMarketMakerBuyType(pointTypeId) {
    return MARKET_MAKER_BUY_TYPE_SET.has(pointTypeId);
}

/** 因子表达式：boughtByPointType ∈ 做市类型（boughtByPointType 为 null 时每个 == 恒 false → 整体 false） */
function marketMakerBuyTypeCondition() {
    return MARKET_MAKER_BUY_TYPES.map((t) => `boughtByPointType == '${t}'`).join(' OR ');
}

/** 因子表达式：boughtByPointType 不是任何做市类型（null 时每个 != 恒 false → 整体 false；要放行 null 另配 IS NULL 臂） */
function notMarketMakerBuyTypeCondition() {
    return MARKET_MAKER_BUY_TYPES.map((t) => `boughtByPointType != '${t}'`).join(' AND ');
}

module.exports = {
    MARKET_MAKER_BUY_TYPES,
    MARKET_MAKER_BUY_TYPE_SET,
    isMarketMakerBuyType,
    marketMakerBuyTypeCondition,
    notMarketMakerBuyTypeCondition,
};
