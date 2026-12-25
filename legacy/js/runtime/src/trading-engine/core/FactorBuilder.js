/**
 * 因子构建器
 * 统一管理所有因子的计算逻辑，供多个引擎共享
 *
 * 职责：
 * 1. 构建常规因子（基础因子 + 趋势因子）用于时序数据
 * 2. 构建精简因子（仅基础数据）用于时序数据存储
 * 3. 构建购买前置检查因子用于信号 metadata
 * 4. 从时序数据反序列化常规因子
 */

/**
 * 构建常规因子对象用于记录时序数据
 * 常规因子：代币状态相关的因子，每个K线都有值
 * @param {Object} factorResults - _buildFactors() 返回的完整因子结果
 * @returns {Object} 适合存储到时序数据的常规因子对象
 */
function buildFactorValuesForTimeSeries(factorResults) {
  if (!factorResults) {
    return {};
  }
  // 2026-11-26 用户裁定「因子有一些在 typepoint 中不使用，但是并不是不需要计算……
  // 只要信号触发，因子是必须都计算的，这样也有利于之后进行观察」：白名单之外的全量
  // FA 因子随信号快照透传（buildFactorMap 在 fire 时刻本就全量计算——此处只是不再
  // 丢弃）；白名单键保持显式 null 语义（旧 FA 无键 → null 不掩盖），新增键按原值
  // 透传（fire 时刻实算值，null=计算为 null 的证据语义由各键自身定义）
  const explicit = {
    // 基础因子
    age: factorResults.age,
    // 秒口径年龄（= age×60 同源；2026-10-01 裁定改落快照——signals 页因子 chip 直读，
    // 旧信号（无此键）由前端 age×60 推导兜底；旧 FA 无键 → null 不掩盖）
    tokenAgeSec: factorResults.tokenAgeSec ?? null,
    sinceFirstTradeSec: factorResults.sinceFirstTradeSec ?? null,
    currentPrice: factorResults.currentPrice,
    collectionPrice: factorResults.firstPrice,  // 兼容旧前端
    launchPrice: factorResults.firstPrice,      // 兼容旧前端
    firstPrice: factorResults.firstPrice,
    earlyReturn: factorResults.earlyReturn,
    riseSpeed: factorResults.riseSpeed,
    buyPrice: factorResults.buyPrice,
    // 双时长（2026-10-15 用户裁定）：holdDuration=信号（fire）时刻起算（条件触发口径）；
    // realHoldDuration=成交时刻起算（物理持有）。旧 FA/无仓 → null 不掩盖
    holdDuration: factorResults.holdDuration,
    realHoldDuration: factorResults.realHoldDuration ?? null,
    // 双口径执行键（2026-10-15）：buySignalAt=fire 时刻 ms / buyExecutedAt=成交时刻 ms /
    // buyExecutedPriceBnb=live 余额差法成交价（虚拟/回测 null=执行价即信号价无独立真相）；
    // 顺手补 peakProfitPct/buyPriceBnb 两审计键（P11 回撤臂复盘需要）
    buySignalAt: factorResults.buySignalAt ?? null,
    buyExecutedAt: factorResults.buyExecutedAt ?? null,
    buyExecutedPriceBnb: factorResults.buyExecutedPriceBnb ?? null,
    peakProfitPct: factorResults.peakProfitPct ?? null,
    buyPriceBnb: factorResults.buyPriceBnb ?? null,
    profitPercent: factorResults.profitPercent,
    highestPrice: factorResults.highestPrice,
    highestPriceTimestamp: factorResults.highestPriceTimestamp,
    drawdownFromHighest: factorResults.drawdownFromHighest,
    // 最近一次购买后的最高价相关因子（用于止损/止盈）
    // 注意：这个因子会保存到时序数据库，但回测时会动态计算（类似 profitPercent）
    highestPriceSinceLastBuy: factorResults.highestPriceSinceLastBuy,
    drawdownFromHighestSinceLastBuy: factorResults.drawdownFromHighestSinceLastBuy,
    // T97 高点停滞减仓臂（2026-10-29）：距持仓期峰值秒数——不落库即丢，
    // 触发复盘（为何卖/为何没卖）需 fire 时刻值；旧 FA/未持仓 → null 不掩盖
    secSincePeak: factorResults.secSincePeak ?? null,
    // T107 市值拱形时间全清臂（2026-10-29）：token 全生命最高市值三键
    // （峰 BNB / 距峰秒数 / 首交易→峰值耗时之半 X/2）——触发复盘需 fire 时刻值，
    // 序列不可重建；旧 FA/无接受价 → null 不掩盖
    mcapPeakBnb: factorResults.mcapPeakBnb ?? null,
    secSinceMcapPeak: factorResults.secSinceMcapPeak ?? null,
    mcapRiseHalfSec: factorResults.mcapRiseHalfSec ?? null,
    // T323 续二 首达 40 BNB 市值时 token 年龄秒数（SPT mega_cap 首达票龄 ≤180 秒子句载体；
    // 持仓期键，旧 FA / 未到达 → null 不掩盖）
    tokenAgeAtMcap40Sec: factorResults.tokenAgeAtMcap40Sec ?? null,
    // T117 信号源 t6/t7 市值回撤键（2026-11-05 买入策略整体调整）：现市值较峰市值
    // 回撤 %——信号源 fire 复盘需落库；旧 FA 无键 → null 不掩盖
    mcapFromPeakPct: factorResults.mcapFromPeakPct ?? null,
    // T213 黄金坑三键（2026-11-23 JG-41 用户形状）：可靠价峰较首可靠价涨幅 % +
    // 0.2B 买家队列两键——黄金坑买腿条件串主键，信号复盘需落库；旧 FA → null 不掩盖
    athVsLaunchPct: factorResults.athVsLaunchPct ?? null,
    bigBuyersCount: factorResults.bigBuyersCount ?? null,
    bigBuyersHeldDust: factorResults.bigBuyersHeldDust ?? null,
    // T122 接近发行价臂（2026-11-07）：现价较首可靠价涨幅 %（BP near_launch 同口径
    // ≤+50% 含破发）——新腿条件串主键，信号复盘需落库；旧 FA/无可靠价 → null 不掩盖
    currentVsLaunchPct: factorResults.currentVsLaunchPct ?? null,
    // T447 early_pullback_hold_refined 六新键（P-20261221-1208-early-pullback-hold-refined）：
    // 可靠价峰后低点年龄/反弹/最大回撤/主升净买/首波买方留存/锚 tick 买单额——FA 状态机现算，
    // 不落库即丢；旧 FA/无证据 → null 不掩盖
    postPeakLowAgeSec: factorResults.postPeakLowAgeSec ?? null,
    reboundFromPostPeakLowPct: factorResults.reboundFromPostPeakLowPct ?? null,
    maxDrawdownFromPeakPct: factorResults.maxDrawdownFromPeakPct ?? null,
    upLegNetBnb: factorResults.upLegNetBnb ?? null,
    waveBuyerStillLongPct: factorResults.waveBuyerStillLongPct ?? null,
    buyTickBnb: factorResults.buyTickBnb ?? null,
    // T185 价格动量短窗三键（2026-11-18 recoveryHold「正在回涨」判据载体）：可靠价
    // 链 5/10/30s 窗动量（序列不可重建）；卖出拦截/触发复盘需 fire 时刻值；
    // chg5Pct=recoveryHold 主判据、chg10/30 观察；旧 FA/无可靠价 → null 不掩盖
    chg5Pct: factorResults.chg5Pct ?? null,
    reboundFromLow5sPct: factorResults.reboundFromLow5sPct ?? null,
    chg10Pct: factorResults.chg10Pct ?? null,
    chg30Pct: factorResults.chg30Pct ?? null,
    // T239 持续趋势斜率（2026-11-25 金狗两分类提案）：MA60 均线 60s 地平线涨跌 %
    // （校准带 [5,60]）——新 pointType/腿条件主键，信号复盘需落库；旧 FA/前窗空
    // → null 不掩盖
    priceMa60SlopePct: factorResults.priceMa60SlopePct ?? null,
    // T245 上涨趋势认知 7 键（2026-11-28 计划）：zigzag 摆动派生——趋势长度/均匀性/
    // 发出后回调/明确性；信号复盘需落库（新判据条件臂主键）；缺证据 → null 不掩盖
    riseLegSec: factorResults.riseLegSec ?? null,
    surgeStartSec: factorResults.surgeStartSec ?? null,
    riseLegAmplPct: factorResults.riseLegAmplPct ?? null,
    riseConcentrationPct: factorResults.riseConcentrationPct ?? null,
    // T290 涨幅聚焦度·终点切（桶自末价点往回切——riseConcentrationPct 的镜像，两键结合判「一波流」）
    riseConcentrationEndPct: factorResults.riseConcentrationEndPct ?? null,
    launchPullbackN: factorResults.launchPullbackN ?? null,
    launchMaxPullbackPct: factorResults.launchMaxPullbackPct ?? null,
    riseLegStartVsFirstPct: factorResults.riseLegStartVsFirstPct ?? null,
    // T289 买入前最后 3 秒完成的涨幅占当前上涨腿涨幅的百分比（「涨幅不平衡」——买点是腿的最后一跳）
    riseLegTailJumpSharePct: factorResults.riseLegTailJumpSharePct ?? null,
    swingDirSwitchN: factorResults.swingDirSwitchN ?? null,
    // T249 有交易块窗族（2026-11-28 用户裁定「不能只看时间」）：块窗涨幅三键+块版
    // 集中度+块数观察键——冷票交易稀薄时块数不足=null 不掩盖
    tradedBlkChg5Pct: factorResults.tradedBlkChg5Pct ?? null,
    tradedBlkChg10Pct: factorResults.tradedBlkChg10Pct ?? null,
    tradedBlkChg20Pct: factorResults.tradedBlkChg20Pct ?? null,
    tradedBlkConcPct: factorResults.tradedBlkConcPct ?? null,
    tradedBlkCount: factorResults.tradedBlkCount ?? null,
    // T402 续四 首个较大买入块锚定因子（0.5 / 0.8 BNB 两套；门 mm_first_big_buy_blocks 判据源）
    tokenAgeSecSinceFirstBigBuy05: factorResults.tokenAgeSecSinceFirstBigBuy05 ?? null,
    tradedBlkCountSinceFirstBigBuy05: factorResults.tradedBlkCountSinceFirstBigBuy05 ?? null,
    tradesPerSecSinceFirstBigBuy05: factorResults.tradesPerSecSinceFirstBigBuy05 ?? null,
    minMaxBlockSpanSinceFirstBigBuy05: factorResults.minMaxBlockSpanSinceFirstBigBuy05 ?? null,
    launchToFirstBigBuy05Sec: factorResults.launchToFirstBigBuy05Sec ?? null,
    buyVolumeBnbSinceFirstBigBuy05: factorResults.buyVolumeBnbSinceFirstBigBuy05 ?? null,
    tokenAgeSecSinceFirstBigBuy08: factorResults.tokenAgeSecSinceFirstBigBuy08 ?? null,
    tradedBlkCountSinceFirstBigBuy08: factorResults.tradedBlkCountSinceFirstBigBuy08 ?? null,
    tradesPerSecSinceFirstBigBuy08: factorResults.tradesPerSecSinceFirstBigBuy08 ?? null,
    minMaxBlockSpanSinceFirstBigBuy08: factorResults.minMaxBlockSpanSinceFirstBigBuy08 ?? null,
    launchToFirstBigBuy08Sec: factorResults.launchToFirstBigBuy08Sec ?? null,
    buyVolumeBnbSinceFirstBigBuy08: factorResults.buyVolumeBnbSinceFirstBigBuy08 ?? null,
    gmgnRouterBuySharePct: factorResults.gmgnRouterBuySharePct ?? null,
    // T253b 反作弊识别臂两键（2026-11-28 用户裁定）：买笔占比（全量 tick 计数比，
    // 零交易 null）+ ≥0.02B 双向成交钱包数——对倒钱包簇门 wash_wallet_cluster 原料
    buyCountRatioPct: factorResults.buyCountRatioPct ?? null,
    washWalletCount: factorResults.washWalletCount ?? null,
    // T259b 拆单撑盘带三键（2026-11-29）：90s 拆单买额/钱包数/占比——门 split_buy_mid 原料
    splitBuyBnb90: factorResults.splitBuyBnb90 ?? null,
    // T259b 空窗分界形状四键（2026-11-29）：steady 腿条件子句原料
    legMaxGapSec: factorResults.legMaxGapSec ?? null,
    legGapRatioPct: factorResults.legGapRatioPct ?? null,
    legPreGapBuyBnb: factorResults.legPreGapBuyBnb ?? null,
    legPostGapBuyBnb: factorResults.legPostGapBuyBnb ?? null,
    legPrePostBuyRatioPct: factorResults.legPrePostBuyRatioPct ?? null,
    splitBuyWallets90: factorResults.splitBuyWallets90 ?? null,
    splitBuySharePct90: factorResults.splitBuySharePct90 ?? null,
    // T257 下跌趋势认知两键（上涨腿镜像；卖腿「趋势丧失全清」原料）
    fallLegSec: factorResults.fallLegSec ?? null,
    fallLegDepthPct: factorResults.fallLegDepthPct ?? null,
    // T280c 全史最长 tick 静默秒（冷寂坑「买前存在过 ≥5 分钟断流段」判据键；单调锁存）
    maxTickGapSec: factorResults.maxTickGapSec ?? null,
    // T405 交易途中(空窗前累计交易>20笔)最长 tick 静默秒（high_hold_gap90 判据键）
    maxTickGapAfter20TradesSec: factorResults.maxTickGapAfter20TradesSec ?? null,
    // T392 最近一次 ≥300s 长断档结束距 now 秒数（high_hold_long_gap 恢复期豁免判据键）
    secSinceLastLongTickGap: factorResults.secSinceLastLongTickGap ?? null,
    // T395 单块价格涨幅两键（mm_recent_block_rise 判据键 + 全史观察键）
    maxBlockRisePct: factorResults.maxBlockRisePct ?? null,
    recentMaxBlockRisePct: factorResults.recentMaxBlockRisePct ?? null,
    // T280d 剔 notorious 后的 famous 参与钱包数（冷寂坑「≥2 个 famous 参与」判据键）
    famousParticipantWallets: factorResults.famousParticipantWallets ?? null,
    // T280g 入场后捆绑买入拉盘簇计数（「两次连续大数量捆绑买入」卖腿判据键）
    entryBundleBuyClusters: factorResults.entryBundleBuyClusters ?? null,
    // T288 相邻两个捆绑簇首笔时刻的最小间距（秒；不足两簇 null——「两次连续」的间距判据键）
    entryBundlePairGapSec: factorResults.entryBundlePairGapSec ?? null,
    // T443 买入后小额捆绑砸盘确认离场两键（secSince=null 时条件比较恒 false；未持仓/旧 FA → null/0 不掩盖）
    secSinceEntrySmallSellBundle: factorResults.secSinceEntrySmallSellBundle ?? null,
    entrySmallSellBundleWallets: factorResults.entrySmallSellBundleWallets ?? 0,
    // T280e 买前 30s 涌入钱包数（捆绑合一；FP59 crowd_buy_in 判据键）
    crowdWallets30s: factorResults.crowdWallets30s ?? null,
    // T293 买前最后 60s 买入笔数（原始笔数、≥ 尘线）与其中超小额（<0.049B）占比（FP64 tiny_buy_crowd 判据键——「最后一分钟大多数买入是超小额」）
    buyCount60s: factorResults.buyCount60s ?? null,
    tinyBuySharePct60s: factorResults.tinyBuySharePct60s ?? null,
    // T277 买入后有效腿两键（2026-12-01）：止损 A/B/F 腿与门判据现行键——腿龄只计买入后、深度只算买入后新增
    fallLegSecAfterEntry: factorResults.fallLegSecAfterEntry ?? null,
    fallLegDepthPctAfterEntry: factorResults.fallLegDepthPctAfterEntry ?? null,
    // T313 续六 块级柔性下跌腿四键（同块末价抗夹子 + 轻度回弹不重置）
    fallLegSecFlex: factorResults.fallLegSecFlex ?? null,
    fallLegDepthPctFlex: factorResults.fallLegDepthPctFlex ?? null,
    fallLegSecFlexAfterEntry: factorResults.fallLegSecFlexAfterEntry ?? null,
    fallLegDepthPctFlexAfterEntry: factorResults.fallLegDepthPctFlexAfterEntry ?? null,
    // T313 续七 全史单区块买入额最大值（BNB）：巨大购买块臂 mm_giant_buy_block 的判据源，信号复盘须落库
    maxBlockBuyBnb: factorResults.maxBlockBuyBnb ?? null,
    // T313 续十 大单钱包出货两键：单笔最大买入之后又卖出 >=2 笔的钱包（取单笔买入额最大者）的单笔买入额
    // 与最近一笔卖出距评估时刻的秒数——因子门臂 mm_big_buyer_dumping 的判据源，信号复盘须落库
    dumpingBuyerMaxBuyBnb: factorResults.dumpingBuyerMaxBuyBnb ?? null,
    dumpingBuyerLastSellSec: factorResults.dumpingBuyerLastSellSec ?? null,
    // T269 直线砸盘（2026-11-30）：下跌腿内任意 3 秒窗口最大跌幅——卖出过滤门第六门豁免判据源；信号复盘须落库
    fallLegMaxDrop3sPct: factorResults.fallLegMaxDrop3sPct ?? null,
    // T245 上涨趋势认知密度三键（2026-11-28 计划）：10s 窗钱包密度——「密度超高」
    // 散户抢筹 vs「低密度」庄对倒；信号复盘需落库；缺证据 → null 不掩盖
    actTradersPerBnb: factorResults.actTradersPerBnb ?? null,
    actNewTradersRatio: factorResults.actNewTradersRatio ?? null,
    actAvgTradeBnb: factorResults.actAvgTradeBnb ?? null,
    // T142 破发豁免锚（2026-11-15）：现价 vs 平台常量发行价（纯常量不吃地板）——
    // T145 起退出 ladder 门串改纯观察（语义修正：「经历过破发」移交
    // launchMinVsFloorPct），信号复盘仍落库；旧 FA/无常量平台 → null 不掩盖
    launchConstVsPct: factorResults.launchConstVsPct ?? null,
    // T145 「经历过破发」豁免锚（2026-11-15）：历史最低可靠价 vs T130 地板
    // （min(常量, 首买价)）——ladder v22 首两波门豁免臂主键，信号复盘须落库；
    // 旧 FA/未见可靠价/无常量平台 → null 不掩盖
    launchMinVsFloorPct: factorResults.launchMinVsFloorPct ?? null,
    // T402 续六 破发历史事实锚（历史最低可靠价较首笔成交价 %；<0=曾破发；FP 臂 mm_launch_break_big_age 原料）
    minVsFirstPricePct: factorResults.minVsFirstPricePct ?? null,
    // T170b 破发档断流延长锚（2026-11-18）：现价 vs T130 地板（min(常量, 首买价)，
    // 无滚动最低）——stallClose 破发档主键，卖出信号复盘须落库；
    // 旧 FA/未见可靠价/无常量平台 → null 不掩盖
    currentVsFloorPct: factorResults.currentVsFloorPct ?? null,
    // T151 前期买入太多推迟臂主键（出生窗大户累计买入；ladder v25 起）
    launchBigBuyBnb: factorResults.launchBigBuyBnb ?? null,
    // CD381 重检双键（2026-11-08）：preCheatResult=上次门链检测结果字符串原值 /
    // priceBackToAlmostLaunch=自上次检测价格回到过 almost_launch（重判条件表达式
    // 主键，signal 复盘须落库）；未检测/无锚 → null 不掩盖
    preCheatResult: factorResults.preCheatResult ?? null,
    priceBackToAlmostLaunch: factorResults.priceBackToAlmostLaunch ?? null,
    // 拱形止损（2026-10-06）：持仓期峰值市值 USD——不可从快照因子推导（需 totalSupply+汇率），
    // 落库供 signals 页复盘；旧 FA/未持仓 → null 不掩盖
    peakMarketCapSinceLastBuy: factorResults.peakMarketCapSinceLastBuy ?? null,
    // T84 入场市值锚（BNB 域，2026-10-28 早期叙事臂）：卖腿豁免/专属臂复盘直读；
    // 旧 FA/无持仓 → null 不掩盖
    entryMarketCap: factorResults.entryMarketCap ?? null,
    // T133 famous near_launch 入场差值（2026-11-10 卖臂主键）：触发复盘（为何
    // 立即清仓/为何没清）需 fire 时刻值，序列不可重建；旧 FA/未持仓 → null 不掩盖
    sinceEntryFamousNearLaunchBuys: factorResults.sinceEntryFamousNearLaunchBuys ?? null,
    sinceEntryFamousNearLaunchBuyBnb: factorResults.sinceEntryFamousNearLaunchBuyBnb ?? null,
    // T161 famous 发行价上方域三键（2026-11-17 Qmini 案 famous-trim 两段减仓卖臂）：
    // Buy（腿 A 门）/Net（腿 B 全部砸光判定 ≤0）/Sell（观察）——触发复盘需 fire
    // 时刻值，序列不可重建；旧 FA/未持仓 → null 不掩盖
    sinceEntryFamousLaunchZoneBuyBnb: factorResults.sinceEntryFamousLaunchZoneBuyBnb ?? null,
    sinceEntryFamousLaunchZoneSellBnb: factorResults.sinceEntryFamousLaunchZoneSellBnb ?? null,
    sinceEntryFamousLaunchZoneNetBnb: factorResults.sinceEntryFamousLaunchZoneNetBnb ?? null,
    sinceEntryEqualBundleWallets: factorResults.sinceEntryEqualBundleWallets ?? null,
    // T137 KOL HOLD 两键（2026-11-13）：famous 大买最后时刻距今秒数（HOLD 触发
    // 口径载体）+60s 窗 famous 卖出合计（释放臂载体）——HOLD 触发/释放复盘需
    // fire 时刻值，序列不可重建；旧 FA/历史信号 → null 不掩盖
    sinceLastFamousBigBuySec: factorResults.sinceLastFamousBigBuySec ?? null,
    recentFamousSellBnb: factorResults.recentFamousSellBnb ?? null,
    // T227 famousHold 状态窗键族（famous 仍持仓 / 任意买新入场判据 / 卖出挂起观察）：
    // HOLD 触发/释放复盘需 fire 时刻值，序列不可重建；旧 FA/历史信号 → null 不掩盖
    famousCopyWalletCircPct: factorResults.famousCopyWalletCircPct ?? null,
    famousSellPendingSec: factorResults.famousSellPendingSec ?? null,
    sinceLastFamousAnyBuySec: factorResults.sinceLastFamousAnyBuySec ?? null,
    // T183 聪明钱流两键（2026-11-18 smartHold 卖出过滤臂载体，T137 镜像）：
    // 聪明钱大买最后时刻距今秒数+60s 窗聪明钱卖出合计——HOLD 复盘需 fire 时刻值
    //（名单=smartmoney-accum.json 静态快照，历史信号行重放兼容 null 不掩盖）
    sinceLastSmartBigBuySec: factorResults.sinceLastSmartBigBuySec ?? null,
    recentSmartSellBnb: factorResults.recentSmartSellBnb ?? null,
    // T228 smartHold 状态臂两键（famous T227d 镜像）：HOLD 触发/释放复盘需 fire
    // 时刻值，序列不可重建；旧 FA/历史信号 → null 不掩盖
    smartCopyWalletCircPct: factorResults.smartCopyWalletCircPct ?? null,
    sinceLastSmartAnyBuySec: factorResults.sinceLastSmartAnyBuySec ?? null,
    // T318 smart 大持仓剩余比两键（smartHold「大持仓基本卖完就放行」臂原料：大持仓钱包此刻 Σ正净持仓 ÷
    // Σ峰值净持仓 ×100〔null=本票从未有过大持仓的 smart 钱包=缺证据〕/ 大持仓钱包数）——释放复盘需
    // fire 时刻值，序列不可重建；历史信号行 null 不掩盖
    smartBigPosRemainPct: factorResults.smartBigPosRemainPct ?? null,
    smartBigPosWallets: factorResults.smartBigPosWallets ?? null,
    // T320 famous 行为分组命中四键 × 四组（极短收割 scalper / 中短波段 swing / 长持 holder / 快进不清仓 partial；
    // 分组 = 名单 behavior 段）：BuyN 已买过的钱包数 / BuyBnb 累计买入额 / HoldSharePct 此刻持仓占比 / SinceBuySec
    // 距最近买入秒数（null=该组从未买）——分组复盘需 fire 时刻值，序列不可重建；历史信号行 null 不掩盖
    famousScalperBuyN: factorResults.famousScalperBuyN ?? null,
    famousScalperBuyBnb: factorResults.famousScalperBuyBnb ?? null,
    famousScalperHoldSharePct: factorResults.famousScalperHoldSharePct ?? null,
    famousScalperSinceBuySec: factorResults.famousScalperSinceBuySec ?? null,
    famousSwingBuyN: factorResults.famousSwingBuyN ?? null,
    famousSwingBuyBnb: factorResults.famousSwingBuyBnb ?? null,
    famousSwingHoldSharePct: factorResults.famousSwingHoldSharePct ?? null,
    famousSwingSinceBuySec: factorResults.famousSwingSinceBuySec ?? null,
    famousHolderBuyN: factorResults.famousHolderBuyN ?? null,
    famousHolderBuyBnb: factorResults.famousHolderBuyBnb ?? null,
    famousHolderHoldSharePct: factorResults.famousHolderHoldSharePct ?? null,
    famousHolderSinceBuySec: factorResults.famousHolderSinceBuySec ?? null,
    famousPartialBuyN: factorResults.famousPartialBuyN ?? null,
    famousPartialBuyBnb: factorResults.famousPartialBuyBnb ?? null,
    famousPartialHoldSharePct: factorResults.famousPartialHoldSharePct ?? null,
    famousPartialSinceBuySec: factorResults.famousPartialSinceBuySec ?? null,
    // T228k machineHold 臂键（180s 机器净买 BNB）：触发/释放复盘需 fire 时刻值，
    // 序列不可重建；旧 FA/历史信号 → null 不掩盖
    machineNetBuy180: factorResults.machineNetBuy180 ?? null,
    // T233 stall 卖腿水位键（距上笔足额 tick 秒数）：触发复盘需 fire 时刻值；
    // 旧 FA/历史信号 → null 不掩盖
    idleSecSinceLastSubstantialTick: factorResults.idleSecSinceLastSubstantialTick ?? null,
    // 最近一次购买后的最高持有者数量相关因子（用于持有者回撤检测）
    highestHolderCountSinceLastBuy: factorResults.highestHolderCountSinceLastBuy,
    holderDrawdownFromHighestSinceLastBuy: factorResults.holderDrawdownFromHighestSinceLastBuy,
    txVolumeU24h: factorResults.txVolumeU24h,
    holders: factorResults.holders,
    // T98 剔尘埃口径人气（净持仓按首价折算 ≥ holderDustBnb 的钱包数；2026-10-29
    // 假活跃票立件）——signals 页买入条件复盘用；旧 FA/历史信号无此键 → null 不掩盖
    holdersExDust: factorResults.holdersExDust ?? null,
    // GMGN 用户净持仓占比实时值（2026-10-14 小王子案：TPAPre 快照不翻案换 FA 实时因子）——
    // signals 页/信号复盘直读；旧 FA 无此键 → null 不掩盖
    gmgnUserPct: factorResults.gmgnUserPct ?? null,
    // 累计买入量 BNB（FA state.totalBuyBnb；买腿 condition 量能主键）——signals 页
    // 买入条件复盘用；旧 FA/历史信号无此键 → null 不掩盖
    buyVolumeBnb: factorResults.buyVolumeBnb ?? null,
    // 独立买入钱包数（T76 2026-10-27 注意力空转观测键原料；GMGN 层
    // gmgnVisitorsPerBuyer 分母）——不落库即丢，旧 FA/历史信号 → null 不掩盖
    buyWallets: factorResults.buyWallets ?? null,
    // 去簇人气两键（2026-10-22 人气门扣协同簇：簇钱包买入/持有者不计人气，
    // 详见 _test_sybil_cluster_factor.cjs H 段）——signals 页买入条件复盘用；
    // 旧 FA/历史信号无此键 → null 不掩盖
    buyVolumeBnbExSybil: factorResults.buyVolumeBnbExSybil ?? null,
    holdersExSybil: factorResults.holdersExSybil ?? null,
    tvl: factorResults.tvl,
    fdv: factorResults.fdv,
    marketCap: factorResults.marketCap,
    // 趋势因子（固定窗口8个点）
    trendCV: factorResults.trendCV,
    trendPriceUp: factorResults.trendPriceUp,
    trendMedianUp: factorResults.trendMedianUp,
    trendStrengthScore: factorResults.trendStrengthScore,
    trendTotalReturn: factorResults.trendTotalReturn,
    trendRiseRatio: factorResults.trendRiseRatio,
    trendSlope: factorResults.trendSlope,
    trendDataPoints: factorResults.trendDataPoints,
    trendRecentDownCount: factorResults.trendRecentDownCount,
    trendRecentDownRatio: factorResults.trendRecentDownRatio,
    trendConsecutiveDowns: factorResults.trendConsecutiveDowns,
    trendDrawdownFromWindowHigh: factorResults.trendDrawdownFromWindowHigh,
    // 持有者趋势因子（固定窗口8个点）
    holderTrendCV: factorResults.holderTrendCV,
    holderTrendHolderCountUp: factorResults.holderTrendHolderCountUp,
    holderTrendMedianUp: factorResults.holderTrendMedianUp,
    holderTrendStrengthScore: factorResults.holderTrendStrengthScore,
    holderTrendGrowthRatio: factorResults.holderTrendGrowthRatio,
    holderTrendRiseRatio: factorResults.holderTrendRiseRatio,
    holderTrendRecent4RiseCount: factorResults.holderTrendRecent4RiseCount ?? null,
    holderTrendSlope: factorResults.holderTrendSlope,
    holderTrendDataPoints: factorResults.holderTrendDataPoints,
    holderTrendRecentDecreaseCount: factorResults.holderTrendRecentDecreaseCount,
    holderTrendRecentDecreaseRatio: factorResults.holderTrendRecentDecreaseRatio,
    holderTrendConsecutiveDecreases: factorResults.holderTrendConsecutiveDecreases,
    // 剔狙击段趋势键（2026-10-29：前 4 个有交易 slot 不进趋势；不足 4 点=undefined 不落）
    holderTrendSlopeExSniper: factorResults.holderTrendSlopeExSniper,
    holderTrendDataPointsExSniper: factorResults.holderTrendDataPointsExSniper,
    // T404 全史块级持有者形态键（两门 mm_holder_recent4_no_growth / mm_holder_fast_drawdown_rebound 载体）
    holderRecent4BlockNetChange: factorResults.holderRecent4BlockNetChange ?? null,
    holderFastDrawdownHit: factorResults.holderFastDrawdownHit ?? null,
    holderFastDrawdownAbs: factorResults.holderFastDrawdownAbs ?? null,
    holderFastDrawdownDropBlocks: factorResults.holderFastDrawdownDropBlocks ?? null,
    holderFastDrawdownRecoveryBlocks: factorResults.holderFastDrawdownRecoveryBlocks ?? null,
    holderFastDrawdownRecoveryMs: factorResults.holderFastDrawdownRecoveryMs ?? null,
    holderFastDrawdownReboundJump: factorResults.holderFastDrawdownReboundJump ?? null,
    // 推文作者类型因子（0=普通, 1=A级SuperIP, 2=S级SuperIP）
    tweetAuthorType: factorResults.tweetAuthorType ?? 0,
    // 数据采集轮数因子
    dataCollectionRound: factorResults.dataCollectionRound ?? 1,
    // pumpfun 回迁批 1 观察子集（12 键；控制时序表体积，其余回测现场重算。
    // 旧引擎（AVE 轮询）无这些键 → null，不掩盖）
    counterpartyOverlapRate: factorResults.counterpartyOverlapRate ?? null,
    counterpartyOverlapVolume: factorResults.counterpartyOverlapVolume ?? null,
    top3HolderShare: factorResults.top3HolderShare ?? null,
    top5HolderShare: factorResults.top5HolderShare ?? null,
    bigHolderPresent: factorResults.bigHolderPresent ?? null,
    bigHolderTotal: factorResults.bigHolderTotal ?? null,
    bigHolderShare: factorResults.bigHolderShare ?? null,
    maxBlockDropPct: factorResults.maxBlockDropPct ?? null,
    // T117 信号源 t5 连续区块跌幅键（2026-11-05）：FA 块收盘环不可离线重算
    // （快照行无块级分辨率），不落库即丢（act* 先例）；旧 FA 无键 → null 不掩盖
    recentBlockDropPct: factorResults.recentBlockDropPct ?? null,
    rsi14Sec: factorResults.rsi14Sec ?? null,
    crashSpeedPctPerSec: factorResults.crashSpeedPctPerSec ?? null,
    idleSecSinceLastTick: factorResults.idleSecSinceLastTick ?? null,
    firstBlockBuyShare: factorResults.firstBlockBuyShare ?? null,
    firstBlockBuySupplyPct: factorResults.firstBlockBuySupplyPct ?? null,
    // T363 窗口化同块双钱包买额占比（最近 16 个已闭合买入块）
    bundle2WalletBnbShareWinPct: factorResults.bundle2WalletBnbShareWinPct ?? null,
    bundle2WalletBnbShareWin32Pct: factorResults.bundle2WalletBnbShareWin32Pct ?? null,
    // T334 首块急拉后买盘衰减两键（mm_first_block_pump_fade 判据源）
    firstBlockRiseFromLaunchPct: factorResults.firstBlockRiseFromLaunchPct ?? null,
    firstBlockBuyAmountSharePct: factorResults.firstBlockBuyAmountSharePct ?? null,
    // T382 修订 首块多钱包超小额捆绑两键（首块买单总额 BNB / 首块内单钱包最大买入额 BNB；门 mm_first_block_small_bundle 判据键）
    firstBlockBuyTotalBnb: factorResults.firstBlockBuyTotalBnb ?? null,
    firstBlockBuyMaxWalletBnb: factorResults.firstBlockBuyMaxWalletBnb ?? null,
    // 名单因子（回迁批 3.3，2 键）——名单依赖型：值取决于加载时的名单快照，离线回放重算
    // 会因名单演进失真，必须在线记录（回测亦走此路径=同名单快照 parity）
    smartBotCount: factorResults.smartBotCount ?? null,
    sniperHolderShare: factorResults.sniperHolderShare ?? null,
    // E5 卖侧观测键（4 键）：毕业进度 + 5m RSI9 实时口径 + 针臂涨幅/速度——卖点信号
    // 可观测、analyze 冻结轮分桶用；旧 FA 无这些键 → null，不掩盖
    graduationProgress: factorResults.graduationProgress ?? null,
    rsi9Bar5mRt: factorResults.rsi9Bar5mRt ?? null,
    risePct5m: factorResults.risePct5m ?? null,
    riseVel5m: factorResults.riseVel5m ?? null,
    // 交易活跃度滑窗 act* 8 键（2026-10-15，原 cycle 4 键位）：FA 内存事件环不可重算
    // （30s 快照行无 tick 级分辨率），不落库即丢（holderTrend 先例）；
    // 0=空窗有证据零值（非 null），旧 FA 无这些键 → null，不掩盖
    actBuyBnb: factorResults.actBuyBnb ?? null,
    actSellBnb: factorResults.actSellBnb ?? null,
    actNetBnb: factorResults.actNetBnb ?? null,
    // T133（2026-11-10）「低活跃度」判据键：10s 窗总成交额 buy+sell（买腿量门
    // >=0.1 / 卖臂 low 区死寂清仓 <0.1）——同 act* 族不落库即丢；旧 FA → null 不掩盖
    actTotalBnb: factorResults.actTotalBnb ?? null,
    // T218 多粒度冷窗四键（黄金坑腿「三窗均 low」条件载体；300s 观察键）
    actTotalBnb15s: factorResults.actTotalBnb15s ?? null,
    actTotalBnb30s: factorResults.actTotalBnb30s ?? null,
    actTotalBnb60s: factorResults.actTotalBnb60s ?? null,
    actTotalBnb90s: factorResults.actTotalBnb90s ?? null,
    // T225 段值键（60Ex15 当时漏登本白名单，T232 补）+ T232 90Ex60 段值键
    actTotalBnb60Ex15: factorResults.actTotalBnb60Ex15 ?? null,
    actTotalBnb90Ex60: factorResults.actTotalBnb90Ex60 ?? null,
    actTotalBnb60Ex15Buy: factorResults.actTotalBnb60Ex15Buy ?? null,
    actTotalBnb90Ex60Buy: factorResults.actTotalBnb90Ex60Buy ?? null,
    actTotalBnb300s: factorResults.actTotalBnb300s ?? null,
    // T223 锚点买盘存在两键（锚 tick 是否买入 + 15s 窗最大单笔买额——「完全死寂
    // 不回弹点」对策：死寂点不买、等第一笔像样买盘落地；与 act 同环同趟不落库即丢）
    anchorTickIsBuy: factorResults.anchorTickIsBuy ?? null,
    anchor15sMaxBuyBnb: factorResults.anchor15sMaxBuyBnb ?? null,
    actTrades: factorResults.actTrades ?? null,
    // T363 做市币-后段做市判据键（窗口化）：窗内笔速 / 近 30s 有交易块数
    actTradesPerSec: factorResults.actTradesPerSec ?? null,
    actTradesPerSec30s: factorResults.actTradesPerSec30s ?? null,
    tradedBlkWin30s: factorResults.tradedBlkWin30s ?? null,
    tradedBlkWin60s: factorResults.tradedBlkWin60s ?? null,
    actTraders: factorResults.actTraders ?? null,
    actBuyers: factorResults.actBuyers ?? null,
    actSellers: factorResults.actSellers ?? null,
    actNewTraders: factorResults.actNewTraders ?? null,
    // T236 缓慢发育点位两键+观察键（2026-11-24；FA 状态机不可离线重算不落库即丢——
    //   signals 页 chip 直读/审计快照；旧 FA 无键 → null 不掩盖）
    sinceLaunchTrades: factorResults.sinceLaunchTrades ?? null,
    bundledAvgTradeBnb300: factorResults.bundledAvgTradeBnb300 ?? null,
    bundledEffBuyers300: factorResults.bundledEffBuyers300 ?? null,
    // T237 做市节奏两键（2026-11-25；FA 状态机不可离线重算不落库即丢——
    //   signals 页 chip 直读/审计快照；旧 FA 无键 → null 不掩盖）
    tradesPerSecSinceLaunch: factorResults.tradesPerSecSinceLaunch ?? null,
    blockGapLe1Pct64: factorResults.blockGapLe1Pct64 ?? null,
    // T240 v6 长窗趋势两键（2026-11-27；状态机不可离线重算不落库即丢）
    chg60Pct: factorResults.chg60Pct ?? null,
    chg300Pct: factorResults.chg300Pct ?? null,
    // T387 后段做市坑位反弹四键（market_maker_late_pit 判据键，FA 状态机现算）
    dipActive: factorResults.dipActive ?? null,
    dipTriggerDropPct: factorResults.dipTriggerDropPct ?? null,
    dipPreHighMcap: factorResults.dipPreHighMcap ?? null,
    dipReboundPct: factorResults.dipReboundPct ?? null,
    shakeoutReclaim: factorResults.shakeoutReclaim ?? null,
    // T390 做市币形态持续监测·连续破位秒数（famous 在场门豁免判据键，FA 状态机现算）
    mmShapeBrokenSec: factorResults.mmShapeBrokenSec ?? null,
    // T399 强势做市币严格形态持续破位秒数（强势做市币形态失位卖腿判据键，FA 状态机现算）
    mmShapeBrokenStrictSec: factorResults.mmShapeBrokenStrictSec ?? null,
    // T240 v9 微观动量（2026-11-27；状态机不可离线重算不落库即丢）
    chg3Pct: factorResults.chg3Pct ?? null,
    // T240 v13 GMGN 画像买家占比（2026-11-27；名单依赖型——值取决于加载时的画像库
    // 快照，离线重算会因快照演进失真，必须在线记录〔回测同名单快照 parity〕）
    gmgnProfiledBuyerPct: factorResults.gmgnProfiledBuyerPct ?? null,
    // T240 做市专属卖腿判臂键（2026-11-27；买成交点写一次，时序快照透传——重启重放
    // 不落库即丢，由引擎恢复路径从 trade metadata 回填）
    boughtByPointType: factorResults.boughtByPointType ?? null,
    // T265 续二 买入点位活跃度锁存键（2026-11-30；买成交点 markEntryActivity 写一次——买信号 fire
    // 时刻前 30s 成交额，卖出过滤门第七门「低活跃度断流过滤」判据源；锁存态不可离线重算，
    // 不落库即丢）；未锁存（手工买 / 重启恢复）→ null 不掩盖
    entryActTotalBnb30s: factorResults.entryActTotalBnb30s ?? null,
    // T268 疑似弱庄币 latch（2026-11-30；买成交点 markEntryWeakZhuang 写一次——1/0；
    // 弱庄检测腿（sellKind=detection + passGate=weak_zhuang）与通过门 weak_zhuang 的 domain 键；锁存态不可
    // 离线重算，不落库即丢）；未锁存（手工买 / 重启恢复）→ null 不掩盖
    entryWeakZhuangShape: factorResults.entryWeakZhuangShape ?? null,
    // 纠正过错式买入三键（2026-12-02；锁存态不可离线重算，不落库即丢）：
    // lastExitKind=最近一次策略卖出腿 kind（覆盖写）/ secSinceLastExit=卖出后秒数（现算）
    // / rebought=已回补标志（写一次）/ lastExitWeakZhuang=断流卖出时弱庄无承接门命中（覆盖写）。
    // 回补腿按它区分触发源 + 纠错时效 + 跨腿去重 + 弱庄无承接排除
    lastExitKind: factorResults.lastExitKind ?? null,
    secSinceLastExit: factorResults.secSinceLastExit ?? null,
    rebought: factorResults.rebought ?? null,
    lastExitWeakZhuang: factorResults.lastExitWeakZhuang ?? null,
    // T117 信号源 t7 静默段三键（2026-11-05 买入策略整体调整）：FA 状态机不可离线
    // 重算（act* 先例），不落库即丢；quietSurgeSec=波持续秒数（fire 时刻值），
    // 旧 FA 无键 → null 不掩盖
    quietSpanMs: factorResults.quietSpanMs ?? null,
    quietSurgeBuyBnb: factorResults.quietSurgeBuyBnb ?? null,
    // T225 四修：surge 波内卖出累计（对倒拦截——ZEC 同 slot 绑卖案）
    quietSurgeSellBnb: factorResults.quietSurgeSellBnb ?? null,
    quietSurgeSec: factorResults.quietSurgeSec ?? null,
    // T244 burst 波五键（活跃度 pointType 分类载体，2026-11-26）：静默阈 30s 的独立
    // 状态机，FA 不可离线重算，不落库即丢；旧 FA 无键 → null 不掩盖
    burstStallMs: factorResults.burstStallMs ?? null,
    burstWaveSec: factorResults.burstWaveSec ?? null,
    burstWaveBuyBnb: factorResults.burstWaveBuyBnb ?? null,
    burstWaveSellBnb: factorResults.burstWaveSellBnb ?? null,
    burstWaveBuyN: factorResults.burstWaveBuyN ?? null,
    // T214 强庄胚子两键（2026-11-22 LAB 案，ladder v35 强庄重启臂原料）：出口价 vs
    // T130 地板 + 首笔大买家底仓留存——FA 状态机/latch 不可离线重算（act* 先例），
    // 不落库即丢；旧 FA 无键 → null 不掩盖
    quietExitVsLaunchPct: factorResults.quietExitVsLaunchPct ?? null,
    firstBigBuyerHoldPct: factorResults.firstBigBuyerHoldPct ?? null,
    // T225 出口时刻独舞四键（2026-11-23 用户时序版：唯一大户/尾窗新买剔自买/卖收尾/
    // latch 留仓）——快照键不可离线重算，不落库即丢；旧 FA 无键 → null 不掩盖
    quietExitBigBuyers: factorResults.quietExitBigBuyers ?? null,
    quietExitOthersBuyBnb: factorResults.quietExitOthersBuyBnb ?? null,
    quietExitTailBuyBnbEx: factorResults.quietExitTailBuyBnbEx ?? null,
    quietExitEndWithSell: factorResults.quietExitEndWithSell ?? null,
    quietExitLatchHoldPct: factorResults.quietExitLatchHoldPct ?? null,
    // 滚动净买窗两键（T77 2026-10-27 MUSK2028 案 W=10s）：RatioWin null=窗内零买缺
    // 近期证据 fail-closed；Bnb=窗买量观察键。FA 内存事件环不可重算（act* 先例），
    // 不落库即丢；旧 FA 无这些键 → null，不掩盖
    tradesNetBuyRatioShortWin: factorResults.tradesNetBuyRatioShortWin ?? null,
    tradesNetBuyShortWinBnb: factorResults.tradesNetBuyShortWinBnb ?? null,
    tradesNetBuyRatioLongWin: factorResults.tradesNetBuyRatioLongWin ?? null,
    // 同 block 首买簇捆绑检测 bundle* 6 键（2026-10-16 BITCAT 案，Phase 1 观察键）：
    // FA 内存事件环/块聚合不可重算（30s 快照行无 tick 级分辨率），不落库即丢
    // （act*/holderTrend 先例）；0=空窗有证据零值（非 null），旧 FA 无这些键 → null，不掩盖
    bundleClusterSize: factorResults.bundleClusterSize ?? null,
    bundleClusterSharePct: factorResults.bundleClusterSharePct ?? null,
    bundleClusterAmountRatio: factorResults.bundleClusterAmountRatio ?? null,
    bundleClusterEvenGap: factorResults.bundleClusterEvenGap ?? null,
    bundleClusterSameTrader: factorResults.bundleClusterSameTrader ?? null,
    maxBlockBuyCircPct: factorResults.maxBlockBuyCircPct ?? null,
    bundleClusterHoldCircPct: factorResults.bundleClusterHoldCircPct ?? null,
    top2BundleClusterHoldCircPct: factorResults.top2BundleClusterHoldCircPct ?? null,
    top3BundleClusterHoldCircPct: factorResults.top3BundleClusterHoldCircPct ?? null,
    // 等额买簇三键（T74 2026-10-26 0x8c4a…7777 对倒案观察键）：FA 全史金额桶不可
    // 离线重算（act* 先例），不落库即丢；0=有证据零值，旧 FA 无键 → null 不掩盖
    evenClusterHoldCircPct: factorResults.evenClusterHoldCircPct ?? null,
    evenClusterWallets: factorResults.evenClusterWallets ?? null,
    evenClusterGroups: factorResults.evenClusterGroups ?? null,
    // 出生锚定捆绑簇 launch* 6 键（2026-10-17 Agentum 案方向 C；T141 2026-11-15 增首两波
    // 两键）：出生窗累计+冻结不可离线重算（act* 先例），不落库即丢；0=空窗有证据零值，
    // 旧 FA 无键 → null 不掩盖
    launchBundleClusterSize: factorResults.launchBundleClusterSize ?? null,
    launchBundleClusterSharePct: factorResults.launchBundleClusterSharePct ?? null,
    launchEqualClusterWallets: factorResults.launchEqualClusterWallets ?? null,
    launchEqualClusterBnb: factorResults.launchEqualClusterBnb ?? null,
    launchFirstBlockWallets: factorResults.launchFirstBlockWallets ?? null,
    launchFirstWaveWallets: factorResults.launchFirstWaveWallets ?? null,
    // T177（2026-11-18 0x6510…7777 案用户立法「≥10 捆绑无论买入砸盘都不买」）：出生窗
    // 最大同块卖出簇钱包数——ladder v30 绝对 veto 载体；同族出生窗累计+冻结不可离线
    // 重算，不落库即丢；0=空窗有证据零值，旧 FA 无键 → null 不掩盖
    launchSellBundleClusterSize: factorResults.launchSellBundleClusterSize ?? null,
    // T178（2026-11-18 0xa025…7777 案两波捆绑买入）：波数（≥5 尘线钱包同块买入的块数，
    // raw 含复购波）+ 占流动性比（这些块买入合计÷出生窗总买入×100）两键——ladder v31
    // G4 绝对 veto 载体；同族出生窗累计+冻结不可离线重算，不落库即丢；0=空窗有证据
    // 零值，旧 FA 无键 → null 不掩盖
    launchBuyBundleWaves: factorResults.launchBuyBundleWaves ?? null,
    launchBuyBundleDominancePct: factorResults.launchBuyBundleDominancePct ?? null,
    // T357（2026-12-17 回本猴案）：最早两个捆绑波次块的最小钱包数 / 最大块买入额——
    // 做市买点帧门 mm_thin_main_blocks 载体；T391 追加最早两波次块内单钱包买入额最大值
    // launchBundleWaveMaxWalletBnb（每钱包超小额口径）；同族出生窗累计+冻结不可离线重算
    launchBundleWaveMinWallets: factorResults.launchBundleWaveMinWallets ?? null,
    launchBundleWaveMaxBnb: factorResults.launchBundleWaveMaxBnb ?? null,
    launchBundleWaveMaxWalletBnb: factorResults.launchBundleWaveMaxWalletBnb ?? null,
    // T393（2026-12-18 Catfooding 案）：首时点（首块所在 block_time 秒内同秒块）买入额 + 首时点外
    // 最大单钱包买入额——做市买点帧门 mm_no_buyer_after_first_wave 载体（首block大 + 无后续正常买家）；
    // 同族出生窗累计+冻结不可离线重算，不落库即丢；旧 FA 无键 → null 不掩盖
    launchFirstSecondBuyBnb: factorResults.launchFirstSecondBuyBnb ?? null,
    launchPostFirstSecondMaxWalletBuyBnb: factorResults.launchPostFirstSecondMaxWalletBuyBnb ?? null,
    // T358（2026-12-17 幸运小羊案买点前空块/购买力空白）：最近 4/6 秒买单额 + 最近一个
    // tick 间隔块/秒——做市买点帧门 mm_tail_quiet 载体；活动环/尾段快变量不可离线重算，
    // 不落库即丢；旧 FA 无键 → null 不掩盖
    tailBuyBnb4s: factorResults.tailBuyBnb4s ?? null,
    tailBuyBnb6s: factorResults.tailBuyBnb6s ?? null,
    prevTickGapBlocks: factorResults.prevTickGapBlocks ?? null,
    prevTickGapSec: factorResults.prevTickGapSec ?? null,
    // T179（2026-11-18 bt-v147 瞬时V案做市团队黑名单）：名单钱包本 token 累计买入
    // （ladder v31 G5（同车 T178+T179） 绝对 veto 载体）+命中成员数（观察）——K 组读时扫不可离线重算，
    // 不落库即丢；0=名单未启用/无命中有证据零值，旧 FA 无键 → null 不掩盖
    cheatCrewBuyBnb: factorResults.cheatCrewBuyBnb ?? null,
    cheatCrewWallets: factorResults.cheatCrewWallets ?? null,
    top1HolderCircPct: factorResults.top1HolderCircPct ?? null,
    // T92 top2 持有人门（2026-10-29）：前两大净持仓合计 ÷ 同 circ 分母，与 top1 同快照
    // 语义（0=有证据零值；旧 FA 无键 → null 不掩盖）
    top2HolderCircPct: factorResults.top2HolderCircPct ?? null,
    // 前 1/2 大净持仓占总量比例（2026-10-29 观察键）：分母 totalSupply；观察键不进
    // 条件串（阈值待票池分布裁定）；supply 缺失 → null；旧 FA 无键 → null 不掩盖
    top1HolderSupplyPct: factorResults.top1HolderSupplyPct ?? null,
    top2HolderSupplyPct: factorResults.top2HolderSupplyPct ?? null,
    // T304 dev 筹码两键（创建交易内 dev 自买 ÷ 总量 / dev 钱包集合当前净持仓 ÷ 总量）——devHoldSupplyPct
    // 不可离线重算（随 dev 卖出下降，读取点聚合），不落库即丢；随快照透传供 signals 页与判据复盘
    devSelfBuySupplyPct: factorResults.devSelfBuySupplyPct ?? null,
    devHoldSupplyPct: factorResults.devHoldSupplyPct ?? null,
    // 跟单簇名单是进程级静态 Set，名单缺失=null（fail-closed 语义随快照透传，不掩盖）
    maxCopyWalletHolderCircPct: factorResults.maxCopyWalletHolderCircPct ?? null,
    // 极著名钱包子集（2026-10-18 用户点名）：null=未启用（IS NULL 臂放行），随快照透传
    famousCopyWalletCircPct: factorResults.famousCopyWalletCircPct ?? null,
    // T220/T221 famous 总供应占比观察键 + 跟单拥挤键（0 语义同流通版；2s 窗非 famous
    // 买入钱包数 max）——不落库即丢（原料 _activityEvents 环），随快照透传
    famousCopyWalletSupplyPct: factorResults.famousCopyWalletSupplyPct ?? null,
    famousFollowSlotMaxWallets: factorResults.famousFollowSlotMaxWallets ?? null,
    // T222 臭名昭著钱包总流通持仓占比（集合合计正净持仓 ÷ 流通；0=未启用/无命中）
    notoriousWalletCircPct: factorResults.notoriousWalletCircPct ?? null,
    // T407 臭名昭著钱包总供应量持仓占比（集合合计正净持仓 ÷ totalSupply；0=未启用/无命中）
    notoriousWalletSupplyPct: factorResults.notoriousWalletSupplyPct ?? null,
    // sybil 大簇合计净持仓（2026-10-20 乌龟案用户裁定）：null=未启用（IS NULL 臂放行），随快照透传
    sybilClusterHolderCircPct: factorResults.sybilClusterHolderCircPct ?? null,
    // 平台标签（2026-10-17 C84 起进快照）：新模型单一买条件 platform != 'flap' 分门 +
    // signals 页因子 chip 直读；旧 FA/历史信号无此键 → null 不掩盖
    platform: factorResults.platform ?? null,
    // （earlyTrades* 首窗 90s 族 10 键透传已随 T71 2026-10-26 删除——FA 冻结窗族整族
    //  退役；历史信号 JSONB 快照中的旧值保留展示）
    // T70 路由占比键（2026-10-26 智子/币安1986 案：early 90s 冻结窗对慢热票失真，
    // 买腿换实时载体）——买点时刻值随快照透传供 signals 页复盘；旧 FA/历史信号无
    // 此键 → null 不掩盖。（同族全史净比键 tradesNetBuyRatio 已随 T88 2026-10-28
    // 断代——历史信号 JSONB 快照中的旧值保留展示；现行三键见上 ShortWin/LongWin 段）
    tradesRouterPct: factorResults.tradesRouterPct ?? null,
    // narrative 三键（2026-10-17 C84 叙事发起条件 + 单一买条件消费）：fire 时刻评级/
    // 轮次/重试到期快照（_narrativeFactorOverrides 投影）；未发起/旧 FA → null 不掩盖
    narrativeRating: factorResults.narrativeRating ?? null,
    narrativeRounds: factorResults.narrativeRounds ?? null,
    narrativeRetryDue: factorResults.narrativeRetryDue ?? null,
    // 账号信息复检（2026-10-22 C166 rug 卖臂消费）：fire/卖出时刻宣告账号状态快照
    //（_accountHealthOverrides 投影，卖腿与买腿同 FA 因子表）；未检测/unknown/回测
    // → null 不掩盖（unknown 投影 null 是刻意语义，见 FA 注入段）
    issuerAccountState: factorResults.issuerAccountState ?? null,
    // T116 GMGN 进场验证五键（2026-11-04 卖臂消费）：checked=1 检查完成 /
    // present=1 三类任一在场 0 全零 / 三类计数观测——未检查/unknown/回测 →
    // null/0 不掩盖（_gmgnEntryOverrides 投影，卖腿与买腿同 FA 因子表）
    gmgnEntryChecked: factorResults.gmgnEntryChecked ?? 0,
    gmgnEntryPresent: factorResults.gmgnEntryPresent ?? null,
    gmgnEntrySmartWallets: factorResults.gmgnEntrySmartWallets ?? null,
    gmgnEntryWhaleWallets: factorResults.gmgnEntryWhaleWallets ?? null,
    gmgnEntryRenownedWallets: factorResults.gmgnEntryRenownedWallets ?? null,
    // G1 作弊盘因子 24 键（2026-11-01 因子化，_cheatFactorOverrides 投影；**可进
    // 条件串**——值=最近一次判定，首判未完成/预触发未跑/回测 → null/0 不掩盖。
    // 数值序：grade healthy=0/unhealthy=1/cheat=2；题档 none=0/weak=1/moderate=2/
    // strong=3（sbw 二桶 0/1、act 0-3、dom 0-2；映射表=cheat-grade.js）。
    // D3.28 加 washPair 题档+同块对敲锚三键（G3 H 通道同源）。
    // D3.32 加 holdingsBalance 题档+持仓分布锚五键（G7 J 通道同源）。
    // G8 加 burst 波三键+纯卖占比（E/K/L 通道同源）。D3.35 加真实参与度档位
    // +协同买入参考四键+创建者曾持峰值（G12 R 通道/holdings_balance 同源）→ 40 键。
    // 快照透传=signal 行研究主数据源（效果改进研究）
    cheatGrade: factorResults.cheatGrade ?? null,
    cheatUnhealthyGrades: factorResults.cheatUnhealthyGrades ?? 0,
    cheatBlocked: factorResults.cheatBlocked ?? 0,
    // CD381 重检双键（2026-11-08）——重判条件表达式主键，signal 复盘须落库
    preCheatResult: factorResults.preCheatResult ?? null,
    priceBackToAlmostLaunch: factorResults.priceBackToAlmostLaunch ?? null,
    // T143 因子购买前检查门投影（FP1）：blocked 0/1 + reason 字符串码（PVP/CD 四臂
    // 纯代码门最近一次判定）；未评估（灰度关/回测未开）→ null 不掩盖
    factorPreBuyBlocked: factorResults.factorPreBuyBlocked ?? null,
    factorPreBuyReason: factorResults.factorPreBuyReason ?? null,
    cheatEqualAmountSplit: factorResults.cheatEqualAmountSplit ?? null,
    cheatCoordinatedSellBack: factorResults.cheatCoordinatedSellBack ?? null,
    cheatCreatorFrontRun: factorResults.cheatCreatorFrontRun ?? null,
    cheatSellDispersion: factorResults.cheatSellDispersion ?? null,
    cheatStallBurstWave: factorResults.cheatStallBurstWave ?? null,
    cheatAmountTiering: factorResults.cheatAmountTiering ?? null,
    cheatSameBlockBuyWave: factorResults.cheatSameBlockBuyWave ?? null,
    cheatInsiderSupplySell: factorResults.cheatInsiderSupplySell ?? null,
    cheatSlowGrindPump: factorResults.cheatSlowGrindPump ?? null,
    cheatWashPair: factorResults.cheatWashPair ?? null,
    cheatHoldingsBalance: factorResults.cheatHoldingsBalance ?? null,
    // D3.51 burst 尖刺（G15 A 主判同源档位+两锚；旧 FA/历史信号无键 → null 不掩盖）
    cheatBurstSpikeConcentration: factorResults.cheatBurstSpikeConcentration ?? null,
    cheatSpikeBuyPctInBurst: factorResults.cheatSpikeBuyPctInBurst ?? null,
    cheatSpikeHoldPctAll: factorResults.cheatSpikeHoldPctAll ?? null,
    // D3.52 强庄持续买压（CD159 观察：档位+锚窗买卖比，grade 零消费纯攒分布；
    // 旧 FA/历史信号无键 → null 不掩盖）
    cheatStrongBackerPressure: factorResults.cheatStrongBackerPressure ?? null,
    cheatAnchorBuySellRatio: factorResults.cheatAnchorBuySellRatio ?? null,
    // CD159 强庄形状观察臂（SB1 曾经命中粘滞 0/1——service strongbackerShapeHit
    // 任一轮命中即置位；纯观察 grade 零消费，豁免立法攒分布后裁）
    cheatStrongbackerLike: factorResults.cheatStrongbackerLike ?? 0,
    cheatActivityLevel: factorResults.cheatActivityLevel ?? null,
    cheatBundledDominance: factorResults.cheatBundledDominance ?? null,
    cheatSameBlockHoldPct: factorResults.cheatSameBlockHoldPct ?? null,
    cheatEqualBandHoldPct: factorResults.cheatEqualBandHoldPct ?? null,
    cheatWashPairCount: factorResults.cheatWashPairCount ?? null,
    cheatWashPairSellPct: factorResults.cheatWashPairSellPct ?? null,
    cheatWashPairBuyPct: factorResults.cheatWashPairBuyPct ?? null,
    cheatTop1HoldSupplyPct: factorResults.cheatTop1HoldSupplyPct ?? null,
    cheatTop1HoldCircPct: factorResults.cheatTop1HoldCircPct ?? null,
    cheatTop2HoldSupplyPct: factorResults.cheatTop2HoldSupplyPct ?? null,
    cheatTop1Top2HoldSupplyPct: factorResults.cheatTop1Top2HoldSupplyPct ?? null,
    cheatTop1Top2FirstBuyGapSec: factorResults.cheatTop1Top2FirstBuyGapSec ?? null,
    cheatClusterHoldSupplyPct: factorResults.cheatClusterHoldSupplyPct ?? null,
    cheatT1PlusClusterSupplyPct: factorResults.cheatT1PlusClusterSupplyPct ?? null,
    cheatBurstMaxGapSec: factorResults.cheatBurstMaxGapSec ?? null,
    cheatBurstWaveBuyBnb: factorResults.cheatBurstWaveBuyBnb ?? null,
    cheatBurstWaveWallets: factorResults.cheatBurstWaveWallets ?? null,
    cheatNoBuySellPct: factorResults.cheatNoBuySellPct ?? null,
    // D3.41 簇占在场流通两锚（token 域）+ FP47 buyerWalletCount（锚窗买过钱包数）
    cheatSameBlockHoldCircPct: factorResults.cheatSameBlockHoldCircPct ?? null,
    cheatEqualBandHoldCircPct: factorResults.cheatEqualBandHoldCircPct ?? null,
    cheatBuyerWalletCount: factorResults.cheatBuyerWalletCount ?? null,
    // FP47 holder 观察因子（0-3 数值序；null=原料缺失/未判定）
    bpHolderConcentration: factorResults.bpHolderConcentration ?? null,
    // FP47 影子（2026-11-24）：insider 题判据代码化锚（门侧零消费对拍用）
    cheatInsiderSellPct: factorResults.cheatInsiderSellPct ?? null,
    cheatInsiderSellBuyPct: factorResults.cheatInsiderSellBuyPct ?? null,
    cheatInsiderSellWallets: factorResults.cheatInsiderSellWallets ?? null,
    cheatNoBuySellWalletsExCreator: factorResults.cheatNoBuySellWalletsExCreator ?? null,
    cheatNoBuySellVolumePctExCreator: factorResults.cheatNoBuySellVolumePctExCreator ?? null,
    // FP47 影子档位预判（0-3 数值序；null=不可评）
    cheatWashPairCodeLevel: factorResults.cheatWashPairCodeLevel ?? null,
    cheatInsiderSupplyCodeLevel: factorResults.cheatInsiderSupplyCodeLevel ?? null,
    cheatFamousDominancePct: factorResults.cheatFamousDominancePct ?? null,
    cheatFamousDominance: factorResults.cheatFamousDominance ?? null,
    // D3.39 异常行为占比档位（D3.77/CD419 随 abr 题退役恒 null 供存量条件串
    // 兼容）+ 协同买入参考四键 + 创建者曾持峰值锚（abr/holdings 题退役后
    // 纯观察留档；首买块前摇 null=开盘形状证据缺席；创建者无 BUY 行
    // null=链外转入域 swap 不可见）；旧 FA/历史信号无键 → null 不掩盖
    cheatAbnormalBehaviorRatio: factorResults.cheatAbnormalBehaviorRatio ?? null,
    cheatMaxBlockBuyCount: factorResults.cheatMaxBlockBuyCount ?? null,
    cheatMaxBlockBuyPct: factorResults.cheatMaxBlockBuyPct ?? null,
    cheatMaxBlockPreGapSec: factorResults.cheatMaxBlockPreGapSec ?? null,
    cheatSameAmountWalletPct: factorResults.cheatSameAmountWalletPct ?? null,
    cheatCreatorPeakHoldSupplyPct: factorResults.cheatCreatorPeakHoldSupplyPct ?? null,
    // D3.53 精确等额同块簇占比（CD160：同块∧四位小数全等∧≥2 钱包簇买入占窗
    // 总买 %——题面判读原料纯观察键；无合格簇 → null）
    cheatExactEqualBlockBuyPct: factorResults.cheatExactEqualBlockBuyPct ?? null,
    // D3.62 聚合路由入口占比（G17 N 通道源锚：锚窗买入笔数走聚合路由 %——
    // 散户入场通道份额；买 <15 笔/零买入 → null；旧 FA/历史信号无键 → null）
    cheatRouterEntryBuyPct: factorResults.cheatRouterEntryBuyPct ?? null,
  };
  for (const [k, v] of Object.entries(factorResults)) {
    if (!(k in explicit)) explicit[k] = v;
  }
  return explicit;
}

/**
 * 构建购买前置检查因子对象用于信号 metadata
 * 购买前置检查因子：只在购买时执行一次，存储在购买信号的 metadata 中
 * @param {Object} preBuyCheckResult - 购买前置检查结果
 * @returns {Object} 购买前置检查因子对象
 */
function buildPreBuyCheckFactorValues(preBuyCheckResult) {
  if (!preBuyCheckResult) {
    return {};
  }

  return {
    // [已停用] 持有者检查因子 — 回测时获取的是最新数据而非历史快照
    // holdersCount: preBuyCheckResult.holdersCount || 0,
    // devHoldingRatio: preBuyCheckResult.devHoldingRatio || 0,
    // maxHoldingRatio: preBuyCheckResult.maxHoldingRatio || 0,
    // holderCanBuy: preBuyCheckResult.holderCanBuy ?? null,
    // 早期交易者黑白名单因子（替代旧的持有者黑白名单）
    earlyTraderBlacklistCount: preBuyCheckResult.earlyTraderBlacklistCount || 0,
    earlyTraderWhitelistCount: preBuyCheckResult.earlyTraderWhitelistCount || 0,
    earlyTraderUniqueParticipants: preBuyCheckResult.earlyTraderUniqueParticipants || 0,
    earlyTraderBlacklistRatio: preBuyCheckResult.earlyTraderBlacklistRatio || 0,
    earlyTraderCanBuy: preBuyCheckResult.earlyTraderCanBuy ?? null,
    // 早期参与者检查因子
    earlyTradesChecked: preBuyCheckResult.earlyTradesChecked || 0,
    earlyTradesCheckTimestamp: preBuyCheckResult.earlyTradesCheckTimestamp || null,
    earlyTradesCheckDuration: preBuyCheckResult.earlyTradesCheckDuration || null,
    earlyTradesCheckTime: preBuyCheckResult.earlyTradesCheckTime || null,
    earlyTradesWindow: preBuyCheckResult.earlyTradesWindow || null,
    earlyTradesExpectedFirstTime: preBuyCheckResult.earlyTradesExpectedFirstTime || null,
    earlyTradesExpectedLastTime: preBuyCheckResult.earlyTradesExpectedLastTime || null,
    earlyTradesDataFirstTime: preBuyCheckResult.earlyTradesDataFirstTime || null,
    earlyTradesDataLastTime: preBuyCheckResult.earlyTradesDataLastTime || null,
    earlyTradesDataCoverage: preBuyCheckResult.earlyTradesDataCoverage || 0,
    earlyTradesActualSpan: preBuyCheckResult.earlyTradesActualSpan || 0,
    earlyTradesRateCalcWindow: preBuyCheckResult.earlyTradesRateCalcWindow || 1,
    earlyTradesNoInnerData: preBuyCheckResult.earlyTradesNoInnerData || 0,
    earlyTradesVolumePerMin: preBuyCheckResult.earlyTradesVolumePerMin || 0,
    earlyTradesCountPerMin: preBuyCheckResult.earlyTradesCountPerMin || 0,
    earlyTradesWalletsPerMin: preBuyCheckResult.earlyTradesWalletsPerMin || 0,
    earlyTradesHighValuePerMin: preBuyCheckResult.earlyTradesHighValuePerMin || 0,
    earlyTradesTotalCount: preBuyCheckResult.earlyTradesTotalCount || 0,
    earlyTradesVolume: preBuyCheckResult.earlyTradesVolume || 0,
    earlyTradesUniqueWallets: preBuyCheckResult.earlyTradesUniqueWallets || 0,
    earlyTradesHighValueCount: preBuyCheckResult.earlyTradesHighValueCount || 0,
    earlyTradesFilteredCount: preBuyCheckResult.earlyTradesFilteredCount || 0,
    // 早期交易新增因子
    earlyTradesFinalLiquidity: preBuyCheckResult.earlyTradesFinalLiquidity ?? null,
    earlyTradesDrawdownFromHighest: preBuyCheckResult.earlyTradesDrawdownFromHighest ?? null,
    // 净流入因子（对倒拦截，共合案 2026-09-27）：covered=0 时 ratio 为通过值 100
    earlyTradesNetBuyRatio: preBuyCheckResult.earlyTradesNetBuyRatio ?? null,
    earlyTradesNetBuyCovered: preBuyCheckResult.earlyTradesNetBuyCovered ?? 0,
    // 同额度簇因子（sybil 批量钱包拦截，作弊票案 2026-09-27）：covered=0 时为 0 值放行
    earlyTradesUniformBuyWallets: preBuyCheckResult.earlyTradesUniformBuyWallets ?? 0,
    earlyTradesUniformBuyClusterN: preBuyCheckResult.earlyTradesUniformBuyClusterN ?? 0,
    earlyTradesUniformBuyClusterRatio: preBuyCheckResult.earlyTradesUniformBuyClusterRatio ?? 0,
    earlyTradesUniformBuyCovered: preBuyCheckResult.earlyTradesUniformBuyCovered ?? 0,
    // 每钱包笔数因子（对倒高频作业拦截，猪五花案 2026-10-15）：缺省 0 值放行
    earlyTradesPerWallet: preBuyCheckResult.earlyTradesPerWallet ?? 0,
    earlyTradesMaxWalletTrades: preBuyCheckResult.earlyTradesMaxWalletTrades ?? 0,
    // GMGN 用户净持仓占比 fire 时点快照（2026-10-16 u40 门挪层进 preBuy）：
    // 信号 metadata 审计直读；null=无 TPA 段（fail-closed 与条件语义一致）
    gmgnUserPct: preBuyCheckResult.gmgnUserPct ?? null,
    // sniper 持仓比例因子（虚假流动性拦截，显化之歌案 2026-09-29）：covered=0 时为 0 值放行
    earlyTradesSniperHoldingPct: preBuyCheckResult.earlyTradesSniperHoldingPct ?? 0,
    earlyTradesSniperWallets: preBuyCheckResult.earlyTradesSniperWallets ?? 0,
    earlyTradesSniperHolders: preBuyCheckResult.earlyTradesSniperHolders ?? 0,
    earlyTradesSniperCovered: preBuyCheckResult.earlyTradesSniperCovered ?? 0,
    // top1 买入集中度因子（单钱包主导拦截，buy-dominance 案 2026-09-29）：covered=0 时为 0 值放行
    earlyTradesTop1BuySharePct: preBuyCheckResult.earlyTradesTop1BuySharePct ?? 0,
    earlyTradesTop1BuyBnb: preBuyCheckResult.earlyTradesTop1BuyBnb ?? 0,
    earlyTradesBuyBnb: preBuyCheckResult.earlyTradesBuyBnb ?? 0,
    earlyTradesTop1BuyCovered: preBuyCheckResult.earlyTradesTop1BuyCovered ?? 0,
    // 聚合路由占比因子（GMGN 主导盘拦截，0x1de460 案 2026-09-30）：covered=0 时为 0 值放行
    earlyTradesRouterPct: preBuyCheckResult.earlyTradesRouterPct ?? 0,
    earlyTradesRouterCovered: preBuyCheckResult.earlyTradesRouterCovered ?? 0,
    // router 门观察史因子（2026-10-03，pre-check/router-gate-state.js）：截至本次 fire
    // 前的历史状态；null=未维护/非 flap（默认 null 非 0——首 fire 语义与 0「全净史」区分）
    earlyTradesRouterLowSideSeen: preBuyCheckResult.earlyTradesRouterLowSideSeen ?? null,
    earlyTradesRouterRejectCount: preBuyCheckResult.earlyTradesRouterRejectCount ?? null,
    // 钱包集中度因子
    walletTop3VolumeRatio: preBuyCheckResult.walletTop3VolumeRatio || 0,
    walletTop1VolumeRatio: preBuyCheckResult.walletTop1VolumeRatio || 0,
    walletTop3TradeRatio: preBuyCheckResult.walletTop3TradeRatio || 0,
    walletTop1TradeRatio: preBuyCheckResult.walletTop1TradeRatio || 0,
    walletDiversityIndex: preBuyCheckResult.walletDiversityIndex || 0,
    oneShotBuyerRatio: preBuyCheckResult.oneShotBuyerRatio || 0,
    // 区块集中买入因子
    maxBlockBuyRatio: preBuyCheckResult.maxBlockBuyRatio || 0,
    maxBlockNumber: preBuyCheckResult.maxBlockNumber || null,
    maxBlockBuyAmount: preBuyCheckResult.maxBlockBuyAmount || 0,
    // 钱包标签因子
    walletLabelHasFresh: preBuyCheckResult.walletLabelHasFresh || 0,
    walletLabelProfitableRatio: preBuyCheckResult.walletLabelProfitableRatio || 0,
    walletLabelBuySellRatio: preBuyCheckResult.walletLabelBuySellRatio || 0,
    walletLabelMatchCount: preBuyCheckResult.walletLabelMatchCount || 0,
    walletLabelOnlyBuyRatio: preBuyCheckResult.walletLabelOnlyBuyRatio || 0,
    // 创建者Dev钱包检查因子
    creatorIsNotBadDevWallet: preBuyCheckResult.creatorIsNotBadDevWallet ?? null,
    // 趋势因子（允许在条件表达式中使用）
    drawdownFromHighest: preBuyCheckResult.drawdownFromHighest ?? null,
    // 多次交易因子
    buyRound: preBuyCheckResult.buyRound ?? 1,
    lastPairReturnRate: preBuyCheckResult.lastPairReturnRate ?? 0,
    // 平台标签（router 平台分门审计，2026-10-02）：求值在 PreBuyCheckService context
    // 直读，此键纯事后分析用——82093ca3 配对分析曾因缺此键无法从 metadata 判平台
    platform: preBuyCheckResult.platform ?? null,
    // 强势交易者持仓因子
    strongTraderNetPositionRatio: preBuyCheckResult.strongTraderNetPositionRatio ?? 0,
    strongTraderTotalBuyRatio: preBuyCheckResult.strongTraderTotalBuyRatio ?? 0,
    strongTraderTotalSellRatio: preBuyCheckResult.strongTraderTotalSellRatio ?? 0,
    strongTraderWalletCount: preBuyCheckResult.strongTraderWalletCount ?? 0,
    strongTraderTradeCount: preBuyCheckResult.strongTraderTradeCount ?? 0,
    strongTraderSellIntensity: preBuyCheckResult.strongTraderSellIntensity ?? 0,
    // 叙事分析评级因子
    narrativeRating: preBuyCheckResult.narrativeRating ?? 9,
    // 早晚票语料滞后秒（0fed29f9 案 2026-10-08）：null=无语料时间（晚票门 fail-closed）
    narrativeCorpusLagSec: preBuyCheckResult.narrativeCorpusLagSec ?? null,
    // fire 因子 earlyReturn 注入（晚票门右臂证据；与 trendFactors.earlyReturn 同值同刻）
    earlyReturn: preBuyCheckResult.earlyReturn ?? null,
    // 同叙事龙头因子（1=同源推文下已有代币峰值涨幅>=5x 且判定时刻在其首达后24h内）
    narrativeLeaderHot: preBuyCheckResult.narrativeLeaderHot ?? 0,
    narrativeLeaderCount: preBuyCheckResult.narrativeLeaderCount ?? 0,
    narrativeLeaderMaxMultiple: preBuyCheckResult.narrativeLeaderMaxMultiple ?? 0,
    // GMGN 风险因子（x-0 案 2026-09-27：直调语境同次 getTokenInfo 带出发币史/捆绑钱包；covered=0=未查放行）
    gmgnIssuerTokenCount: preBuyCheckResult.gmgnIssuerTokenCount ?? 0,
    gmgnBundlerWalletRatio: preBuyCheckResult.gmgnBundlerWalletRatio ?? 0,
    gmgnRiskCovered: preBuyCheckResult.gmgnRiskCovered ?? 0,
    gmgnVisitingCount: preBuyCheckResult.gmgnVisitingCount ?? 0,
    // 推文作者类型因子（0=普通, 1=A级SuperIP, 2=S级SuperIP）
    tweetAuthorType: preBuyCheckResult.tweetAuthorType ?? 0,
    // 数据采集轮数因子
    dataCollectionRound: preBuyCheckResult.dataCollectionRound ?? 0,
    // 严格同名代币因子（AVE 检索；maxFDV=排除自己+过滤虚假数据后的同名最大市值，0=无同名/检查失败）
    strictSameNameTokenCount: preBuyCheckResult.strictSameNameTokenCount ?? 0,
    strictSameNameSearchCount: preBuyCheckResult.strictSameNameSearchCount ?? 0,
    strictSameNameFilteredCount: preBuyCheckResult.strictSameNameFilteredCount ?? 0,
    strictSameNameMaxFDV: preBuyCheckResult.strictSameNameMaxFDV ?? 0,
  };
}

/**
 * 获取所有可用的常规因子ID列表
 * 注意：购买前置检查因子不在此列表中，它们只存储在信号 metadata 中
 *
 * 上述硬编码清单并上 FourMemeFactorAggregator.getFactorKeys()（权威单一事实源）：
 * FA 键集含 tick 原生活跃度键（tradeCount/buyVolumeBnb 等，原硬编码清单一直缺）。
 * 策略 condition 引用键 ∉ 此集合会被
 * StrategyEngine 拒载，并入后新键可直接进条件表达式。
 * @returns {Set<string>} 常规因子ID集合
 */
function getAvailableFactorIds() {
  const ids = new Set([
    // 基础因子
    'age', 'currentPrice', 'firstPrice', 'collectionPrice', 'launchPrice', 'earlyReturn', 'buyPrice',
    'holdDuration', 'profitPercent',
    'highestPrice', 'highestPriceTimestamp', 'drawdownFromHighest',
    // 最近一次购买后的最高价相关因子（用于止损/止盈）
    'highestPriceSinceLastBuy', 'drawdownFromHighestSinceLastBuy',
    // 最近一次购买后的最高持有者数量相关因子（用于持有者回撤检测）
    'highestHolderCountSinceLastBuy', 'holderDrawdownFromHighestSinceLastBuy',
    'txVolumeU24h', 'holders', 'holdersExDust', 'tvl', 'fdv', 'marketCap', 'entryMarketCap',
    // T213 黄金坑三键（2026-11-23）：快照白名单透传（不落库即丢）
    'athVsLaunchPct', 'bigBuyersCount', 'bigBuyersHeldDust',
    // 价格趋势因子（固定窗口8个点）
    'trendCV', 'trendPriceUp', 'trendMedianUp', 'trendStrengthScore',
    'trendTotalReturn', 'trendRiseRatio', 'trendSlope', 'trendDataPoints',
    'trendRecentDownCount', 'trendRecentDownRatio', 'trendConsecutiveDowns', 'trendDrawdownFromWindowHigh',
    // 持有者趋势因子（固定窗口8个点）
    'holderTrendCV', 'holderTrendHolderCountUp', 'holderTrendMedianUp', 'holderTrendStrengthScore',
    'holderTrendGrowthRatio', 'holderTrendRiseRatio', 'holderTrendRecent4RiseCount', 'holderTrendSlope', 'holderTrendDataPoints',
    'holderTrendRecentDecreaseCount', 'holderTrendRecentDecreaseRatio', 'holderTrendConsecutiveDecreases',
    'holderTrendSlopeExSniper', 'holderTrendDataPointsExSniper',
    'holderRecent4BlockNetChange', 'holderFastDrawdownHit',
    'holderFastDrawdownAbs', 'holderFastDrawdownDropBlocks', 'holderFastDrawdownRecoveryBlocks',
    'holderFastDrawdownRecoveryMs', 'holderFastDrawdownReboundJump',
  ]);
  // 惰性 require（函数调用时加载，无循环依赖：FA 不依赖 FactorBuilder）
  const FourMemeFactorAggregator = require('../../services/FourMemeFactorAggregator');
  const fa = new FourMemeFactorAggregator({});
  for (const k of fa.getFactorKeys()) ids.add(k);
  return ids;
}

module.exports = {
  buildFactorValuesForTimeSeries,
  buildPreBuyCheckFactorValues,
  getAvailableFactorIds,
};
