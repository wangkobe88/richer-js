'use strict';
/**
 * 做市买入点位类型全集（卖侧「做市专属逻辑」按这份清单判）。
 *
 * T440（2026-12-21 用户「卖出条件……根据当前的买入臂改一下，也拆分一下」）：清单按当前在役做市系
 * 买入臂重列（6 类）——移除已停用的 market_maker_low_pit（T410 停用）/ late_pit_shakeout_reclaim
 * （T387 方案A 续八后裁定停用，两类在注册表留档、active:false），纳入 T429/T435 缺省激活的两类
 * mm_early_organic_momentum「做市币-早买·多渠道强动能」与 high_momentum_cool_turnover「高位强势·换手不过热」：
 *   market_maker_rhythm_pit     「强势做市币」（T240 / T298 一线；T409 收紧为快出内盘高 curVs 臂）
 *   mm_early_organic_momentum   「做市币-早买·多渠道强动能」（T429 / T435 缺省激活）
 *   high_momentum_cool_turnover 「高位强势·换手不过热」（T429 / T435 缺省激活）
 *   market_maker_regular_pit    「普通做市币」（T313 新形态：温和首波 → 控盘持有 → 台阶式二波；缺省激活）
 *   mm_early_confirm            「做市币-早买待确认」（T319 续二：普通做市币判据放宽三条证据累积子句先买
 *                               + 买入后 3 秒内普通做市币判据不成立即硬出口全清；缺省激活；确认后就是做市币仓位）
 *   mm_early_sellpoint_block    「做市币-早买·健康卖点回踩」（P-20261222-0625-sellpoint-buy：早买底形 +
 *                               略大下跌卖块完成后入场（买在卖点而非买点）；active:false 试验期；卖侧与
 *                               mm_early_confirm 等价）
 *   market_maker_late_pit       「做市币-后段做市」（T363 / T387 方案A：滚动窗口版做市识别；缺省激活）
 *
 * 买成交点 FA 把买信号的 pointType 写进 boughtByPointType（写一次、首买定终身）。以下「做市专属卖侧逻辑」
 * 一律按本清单判，以后新增做市识别器只改这里 + 注册表 + 包腿：
 *   ① 卖出点位类型「做市币止损」档 / 「极高市值」档（sell-point-type-router）；
 *   ② 做市亏损形态失去豁免（factor-sell-filter / sell-gate-layer 的 mmLossBrokenExempt）；
 *   ③ 包内做市专属卖腿条件（做市形态破位 / 做市币破位 / 硬止损排除 / 下跌止损做市币止损豁免分支 /
 *      回补 P22/P23）——它们是因子表达式字符串，由 marketMakerBuyTypeCondition /
 *      notMarketMakerBuyTypeCondition 生成，单测与包内字面量对锁。
 * 注：T390 famous 豁免子集 MM_SHAPE_EXEMPT_BUY_TYPES（mm-shape-monitor）与 T379 硬出口子集
 * SLAM_NO_COVER_TYPES（FA）是各自独立的子集清单，不随本清单变更。
 */
const MARKET_MAKER_BUY_TYPES = Object.freeze([
    'market_maker_rhythm_pit',
    'mm_early_organic_momentum',
    'high_momentum_cool_turnover',
    'market_maker_regular_pit',
    'mm_early_confirm',
    'mm_early_sellpoint_block',
    'market_maker_late_pit',
    'mm_early_sellpoint_famous',
    // Round0e E1：卖点峰限（派生自做市系；8→9）
    'mm_early_sellpoint_peakcap',
    // Round0f F1/F2/F3：卖点买额 + 做市承接（做市早买延伸；9→11）
    'mm_early_sellpoint_effective_buy',
    'mm_early_absorption_rebound',
    // Round0g：卖点精选（MM early 系；11→12）
    'mm_early_sellpoint',
    // P-20261223-0927-mm-early-organic-absorption：强动承接（organic 形状记忆+卖块释放后承接；12→13）
    'mm_early_organic_absorption',
]);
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
