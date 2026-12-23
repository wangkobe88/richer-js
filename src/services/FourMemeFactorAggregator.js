/**
 * FourMeme FactorAggregator（事件驱动增量因子器）
 *
 * 输入：FourMemeAnkrWsCollector 解码的 tick 流（或 BacktestEngine 从 wss_price_ticks 回放的 tick 流），
 * 每 tick O(1) 增量维护 per-token 状态，实时构建策略因子。
 *
 * ★ 因子键契约：与现役 VirtualTradingEngine._buildFactors 的键名/单位逐字对齐
 *   （age=分钟、holdDuration=秒、earlyReturn/profitPercent=百分比），
 *   StrategyEngine/ConditionEvaluator/既有策略配置零改动。
 *   原 AVE 轮询因子在 WSS 事件流下的口径替代：
 *   - holders       → 内盘净持仓 wallet 计数（sender||trader，GMGN 案 B 2026-10-01；曲线内每笔持仓变化都发事件，毕业前精确）
 *   - txVolumeU24h  → 累计成交额（totalBuyBnb+totalSellBnb）× BNB/USD（观察窗内代币全生命周期）
 *   - tvl           → 最近一笔事件的 curve funds × BNB/USD
 *   - fdv/marketCap → currentPriceBnb × totalSupply（TokenCreate 事件；T84 起 BNB 域，
 *     2026-10-28 全量纲切换裁定）
 *   - trend 族 → 10s 时间桶价格序列（8 点窗，TrendDetector 消费）
 *   - holderTrend 族 → blockNumber 桶持有者序列（8 块窗 ≈4s，HolderTrendDetector 消费；
 *     2026-10-14 改造：适配新盘秒级节奏，旧 10s 桶 80s 窗对新 meme 币出值太慢）
 *
 * 价格以 BNB 为原生单位追踪（决策因子均为比值，免汇率漂移）；USD 值在 buildFactorMap
 * 时用最近 tick 的隐含 BNB/USD（price_usd/price_bnb）换算。
 *
 * ═══════════════ pumpfun 回迁批 1（2026-09，68 新键）═══════════════
 *
 * 母版：pumpfun-wss-trader FactorAggregator（2799 行）。口径纪律=结构/语义逐字对齐母版，
 * 窗宽/阈值按 BSC 节奏定初值（slot≈400ms → block≈3s，~7.5×；FACTOR_PARAM_DEFAULTS
 * 逐项注明母版值，全部待 wss_price_ticks 回测校准；config fourmemeWs.factorParams 可覆盖）。
 *
 * 命名规则（键名承载口径）：
 *   - 单位替换必改名：Sol→Bnb、slot→block
 *   - 窗宽类跟窗改名：firstSecBuyShare→firstBlockBuyShare
 *   - 纯结构类逐字保留：counterpartyOverlap*、top3/top5HolderShare、bigHolder*、rsi*
 *
 * ★ priceReliable（新链专用可靠价门，母版 sol>=minTickSol 的 BSC 适配）：
 *   priceBnb > 0 && !priceOutlier && bnbAmount >= minPriceUpdateBnb。
 *   既有价格行为（任意非离群接受价更新 currentPriceBnb/firstPrice/highestPriceBnb/series/
 *   per-pos SinceBuy 峰值）零改动——新链全部挂在可靠价链 _relPriceBnb/_relHighestPriceBnb
 *   （与既有 highestPriceBnb 双轨并行：旧键 drawdownFromHighest 等保持任意接受价口径）。
 *   crashSpeed 因此用 _relPriceBnb（母版 currentPriceUsd 本身就是可靠价链产物，
 *   此为对齐而非偏离）。
 *
 * 与母版的已裁定偏离（其余逐字对齐）：
 *   1. shares 族分母 = totalSupply（TokenCreate），缺失(=0) → null fail-closed；
 *      母版用常数 1e9 分母（BSC 有真实 totalSupply，不用近似常数）
 *   2. _recentTicks 保留 richer-js 5min 摊销窗（母版 60s 硬窗）；新链扫描一律按各自
 *      cutoff 过滤，窗内语义等价
 *   3. USD 输出经 state.lastImpliedBnbUsd（price/tvl/txVolume 族），市值族 T84 起 BNB 域
 *
 * 不迁（母版特定装置）：zz25、w0ShareB/_w0bWin、k0 latch、maxEarlyBuySol、afterFirst3s、
 * _cumulativeBuy/SellTokens、preFilter、ML/GMGN、smartBot/sniper（批 3.3）。
 * TPA 注入装置已随 2026-11-29 重构整体迁出 FA（TPA=统一门层独立门段，门评估产物
 * 落信号 metadata.tpaFactors 快照，不再回填 FA）：setHoldingFactors/setRetentionBasis/
 * setAsofMs/_walletMaxNetTokens/TPAPre_* 因子键全部删除。保留：_walletRoutedBuyBnb
 * 恒维护（FA 自身 gmgnUserPct 因子 + TPA 门 gmgnFilter 判定共用的原料）。
 *
 * ═══════════════ 买腿重构 C84（2026-10-17）═══════════════
 *
 * 新链路：腿带 narrativeTriggerCondition（叙事分析发起条件，因子表达式）→ 引擎按
 * tick 因子评估发起/重试后台叙事分析 → 回填 setNarrativeFactors → buildFactorMap 注入
 * narrativeRating/narrativeRounds/narrativeRetryDue → 单一买条件（含
 * `narrativeRating == 2 OR == 3`）→ GMGN 第二层。earlyTrades* 族（C84 同批迁入 FA
 * 出生锚定 90s 冻结窗）**已于 T71（2026-10-26）整族删除**——冻结窗对慢热票结构性
 * 失真（智子/币安1986 案），净买/路由门换全史实时键 tradesNetBuyRatio/tradesRouterPct；
 * legacy 腿 preBuy 语境仍走 EarlyParticipantCheckService DB 版（DB 宿主独立存续）。
 * 与 legacy DB 版的口径 delta（有意，台账 C84）：
 *   delta① 照计语义：无 price_outlier=false / price_usd 非空过滤（与 tradeCount/
 *     _recentTicks/activityEvents 同口径）——毒价行/零 USD 行照样入窗；
 *   delta② 出生锚=firstTickAt（首 tick 到达序 write-once）而非 launchAt（TokenCreate
 *     块时间）；两锚正常相差 <1s，late-discovered 票本就被 tokenAgeSec<90 门拦；
 *   delta③ 出窗冻结=完整首窗终值（观测友好），legacy uncovered=0 值放行——新链路
 *     条件自带 tokenAgeSec<90，出窗票不产生信号，两语义无行为交集。
 * 叙事注入与因子键均为 buildFactorMap 无条件字面量（getFactorKeys 探针
 * 自动收录；未回填 rating=null → 条件恒 false fail-closed）。
 */

const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const TrendDetector = require('../trading-engine/TrendDetector');
const HolderTrendDetector = require('../trading-engine/HolderTrendDetector');
// 公共聚合路由地址集（GMGN 等）——_walletRoutedBuyBnb（GMGN 用户判定）的写入判据，
// 与 EarlyParticipantCheckService routerPct 因子同层同源（trader=msg.sender 层）
const { AGGREGATOR_ROUTER_ADDRS, GMGN_ROUTER_ADDR } = require('../trading-engine/pre-check/aggregator-routers');
// G1 作弊盘因子化：grade 档位→数值出口映射（levelsFromObservation 同源表；无环——market-analysis 不反向 require FA）
const { CHEAT_LEVEL_SCORES: _CHEAT_LEVEL_SCORES } = require('../market-analysis/cheat-grade');
const { resolveLaunchPriceBnb: _resolveLaunchPriceBnb, floorLaunchPriceBnb: _floorLaunchPriceBnb, fitFlapP0Bnb: _fitFlapP0Bnb } = require('../market-analysis/launch-price');
const { BURST_COOLDOWN_DEFAULTS, BURST_CREW_RING_MAX, buildBurstCooldownView } = require('../trading-engine/core/burst-cooldown-exit');
// 上涨趋势认知因子族（T245 计划「上涨趋势认知」）：zigzag 摆动检测纯函数复用（BP8
// 圣诞树同款事实原料——阈值化峰谷交替，纯事实不判形状；无环：buy-point-snapshot
// 不反向 require FA）
const { detectSwings } = require('../market-analysis/buy-point-snapshot');
// T323 续二：首达 40 BNB 市值时票龄键（tokenAgeAtMcap40Sec）的市值线单一真相源=
// SPT 卖出点位类型注册表（SELL_CAP_LINES.megaCapBnb=40；无环：router 不反向 require FA）
const { SELL_CAP_LINES: _SELL_CAP_LINES } = require('../market-analysis/sell-point-type-router');
const _MEGA_CAP_MCAP_BNB = _SELL_CAP_LINES.megaCapBnb;
// T390 做市币形态持续监测（宽松形态判据；破位时长因子 mmShapeBrokenSec 原料；无环：monitor 不反向 require FA）
const { isMmShapeAliveLoose: _isMmShapeAliveLoose, isMmShapeAliveStrict: _isMmShapeAliveStrict } = require('../market-analysis/mm-shape-monitor');
// T443 买入后小额捆绑砸盘确认离场事件参数（单一真相源：FA 事件判定与策略包卖腿条件/门层签名共用）
const {
    ENTRY_SMALL_SELL_BUNDLE: _ENTRY_SMALL_SELL_BUNDLE,
    ENTRY_SMALL_SELL_BUNDLE_LOOSE05: _ENTRY_SMALL_SELL_BUNDLE_LOOSE05,
} = require('../market-analysis/entry-small-sell-bundle-exit');
// PROTOCOL_ADDRS import 已随 earlyTrades* top1 剔除删除（T71 2026-10-26）——FA 内
// 已无消费者；legacy preBuy 层自持引用（sniper-detector 单一真相源不动）

// 趋势序列时间桶宽度（价格臂）：8 点 × 10s ≈ 旧轮询时代（10s 采样 × 8 点）窗口语义
const SERIES_BUCKET_SEC = 10;
const SERIES_MAX_POINTS = 8;
// 持有者趋势序列窗口（holderTrend 族，2026-10-14 用户裁定）：blockNumber 桶 × 8 块
// ≈ 4s 窗（BSC 出块 0.5s 中位；48h 全量 6000 盘数据定长：区分度 23.1pp 最高点、翻转率
// 较 4 块窗减半）。★与 HolderTrendDetector._confirmDirection/_calculateTrendStrength 内部
// maxPoints=8 保持一致——改一处必须同改另一处。
const HOLDER_SERIES_MAX_POINTS = 8;
// 剔狙击段 slot 数（holderTrendSlopeExSniper，2026-10-29 用户裁定）：有交易后前 4 个
// slot（=前 4 个有 tick 的不同 block）视为狙击手段不进趋势——是否真有流动性涌入看后面；
// ExSniper 序列=第 5 个不同 block 起的 _holderSeries 子集（≤8 点滑动），slope 门槛 ≥4 点
const HOLDER_TREND_SKIP_SLOTS = 4;
// T185 可靠价短窗动量原料窗（chg5Pct/chg10Pct/chg30Pct，2026-11-18 recoveryHold
// 「正在回涨」判据载体）：65s=最长动量窗 30s 的 2× 余量，_pruneRelPriceTrend 摊销
// 裁剪同窗（2×65s 头段出局）；与 BP snapshot chgOf 口径逐字同源（现价 vs W 秒前
// 最近可靠价，窗内无更早价自序列首价起算）。T239 priceMa60SlopePct 同原料
// （2026-11-25 持续趋势类型）：需要 (t-120,t-60] 窗故 2×65s 保留恰够——勿缩短
const CHG_TREND_WINDOW_MS = 65 * 1000;
// T240 v6 长窗趋势（2026-11-27 用户裁定「1 分钟/5 分钟趋势全正」）：chg60Pct/chg300Pct
// 需要 300s 前窗（_relPriceTrend 保留窗 2× 本常量）；年轻票无前窗 → _chgOfWindow
// 回落首可靠价=「出生以来趋势」（拒绝破发/首价以下的接刀盘）
const CHG_LONG_TREND_WINDOW_MS = 300 * 1000;

// ── 上涨趋势认知因子族常量（T245 计划 2026-11-28 用户裁定「对上涨趋势进行更加全面
// 的理解与描述」；steady_trend_climb 趋势质量维度真空补齐）──
// 趋势分段 zigzag 摆动阈值 %（BP 圣诞树 20 对 steady 趋势过粗；初值 10——2026-11-28
// 全票校准 5/8/10/12/15 扫档定 5：riseLegSec AUC 0.61 最高〔8/10/12 档 0.60、15 档
// 0.59〕+未定向最少 77 票+上涨腿识别最多 466；案源中国龙 0x0400…7777「买前约 30s
// 上涨」=回调 −23.5% 后 +8.7% 缓爬段——10% 阈值首摆不确认恒判下跌腿，5% 识别为
// 38s 上涨腿与用户视角吻合）
const TREND_SWING_PCT = 5;
// T269 直线砸盘窗（2026-11-30 用户裁定「作弊倾向的直线砸盘，不要被强下跌趋势门过滤」；案源 牛牛 0x115f…7777：
// 一笔 1.27B 卖单把价格从 +62.5% 砸到 +18.2%）：当前下跌腿内**任意 ≤本窗**的窗口上的最大跌幅 %——FA `fallLegMaxDrop3sPct`
// （腿级锁存：腿内出现过直线砸盘，不随腿龄增长消失；原强下跌趋势门 T269 豁免判据源——门已于 2026-12-21 T438 删除，键保留观察）。
// 按「腿内任意窗口」而不是「自腿起点起算的固定窗」：牛牛那笔砸单出现在腿起点（一个 +63.7% 的小买单）之后 8 秒——
// 自起点起算的 3 秒窗看不到它
const FALL_DUMP_WINDOW_MS = 3000;
// T279 全史急跌窗（2026-12-01 用户看完「再点火回补」D 版 20 张形态后的意见「这种在第二次购入前，出现了作弊式砸盘，
// 不要买」；案源 重生之我在币安广场赚了100个亿 0x640a…7777〔1.9B 卖单 10 秒 −43.6%〕/ 币安分红 0x7c1e…7777〔1.64B 单笔 −35.9%〕/
// 진돗개 0xde54…7777〔几笔 0.3~0.38B 分散在多个块、10 秒 −37.2%——单块最大跌幅只有 9.25%，maxBlockDropPct 挡不住〕）：
// **任意 ≤本窗**的时间窗内自窗内最高价到窗内末价的最大跌幅 %——FA `max10sDropPct`（全史锁存不回退）。
// 与 T269 fallLegMaxDrop3sPct（当前下跌腿内 3 秒）的区别=窗宽 10 秒 ∧ 不限腿 ∧ 全史；与 maxBlockDropPct（单块）的区别=跨块的几秒级急跌也算
const MAX_DROP_WINDOW_MS = 10000;
// T253 对倒钱包写点尘门（2026-11-28 用户裁定「≥0.02B wash≥4」：单笔 ≥0.02B 才记方向——小额边角去噪）
const WASH_TICK_MIN_BNB = 0.02;
// T326 原数买回原数卖回（精确往返 / 跨地址同额配对）口径常量与纯函数：
//   · 同钱包累计买/卖 token 量近似相等（相对 1e-9——defer 乱序累加的浮点序差容差）
//   · tick 级 token 量精确匹配：按 10 位有效数字量化成桶（相对 1e-10；同量精确相等/浮点噪声内同桶）
const RT_WALLET_MATCH_REL_TOL = 1e-9;
const RT_AMOUNT_KEY_PRECISION = 10;
function rtApproxEq(a, b) {
    return a > 0 && b > 0 && Math.abs(a - b) <= Math.max(a, b) * RT_WALLET_MATCH_REL_TOL;
}
function rtAmountKey(tokenAmount) {
    return tokenAmount.toPrecision(RT_AMOUNT_KEY_PRECISION);
}
// 2026-12-22 实验 Case 立门（E/Skill 0x238a0b30…7777，T-candidate P-20261222-238a-postwash）：
// 同块卖→买「精确同额 BNB 对倒对」——块内按 log_index 序，卖单 bnb_amount 与之后买单 bnb_amount
// 满足 |ln(buy/sell)| <= 1e-6（精确同额档，刻意区别于 cheat-snapshot D3.28 的 ±2% 带 + 无序配对）。
// 写点=价格段（只用 trade_type/bnb_amount/block_number/log_index，不依赖 sender）；每卖至多配一次；
// 块表只保留最近 KEEP_BLOCKS 个块（chainLate 旧行落在窗口内照常可配）。
// 持仓后差值读点 getPostFillWashStats：硬出口 postFillWashExit = 做市系 6 类型 ∧ 成交后新增
// 精确同额对倒对 >=3（Boss 裁定 k=3）∧ profitPercent < 5（未拉起）→ 立即全清。
const SB_EQ_BNB_PAIR_BAND_LN = 1e-6;
const SB_EQ_BNB_PAIR_KEEP_BLOCKS = 16;
const POST_FILL_WASH_MIN_PAIRS = 3;
const POST_FILL_WASH_MAX_PROFIT_PCT = 5;
// 2026-12-22 实验 Case 立门（JINYANG 金羊 0x4163be6b…7777，P-20261222-4163-rtwave，Boss 裁定 k=4）：
// 做市系持仓后·成交后 ≤10s 内「同块进→同块原数卖回」波次——复用 T326 同钱包原数卖回 own 口径
// （token 量量化桶 buyMin.ord < 卖单 ord，ord=block*1e7+log_index），按 (买入块, 卖出块) 分组计数；
// 持仓对象 pos 上维护本仓成交后 _pwRtWaveGroups（`${buyBlk}|${sellBlk}` → 笔数）与 _pwRtWaveMax
// （setBuyState 重建 pos 即重锚 → 只计成交后卖单）。硬出口 postFillRtWaveExit = 做市系 6 类型 ∧
// rtWaveMax >= 4 ∧ 成交后 elapsedMs ∈ [0, 10000] ∧ profitPercent < 5 → 立即全清。
const POST_FILL_RT_WAVE_MIN_COUNT = 4;
const POST_FILL_RT_WAVE_WINDOW_MS = 10000;
const POST_FILL_RT_WAVE_MAX_PROFIT_PCT = 5;
// T333 首块买入钱包清仓硬出口（卖侧，2026-12-16 用户裁定）：普通做市币持仓后 WINDOW 内，任一
//   「首块（首笔非尘 tick 所在块）内买入 ≥ MIN_BNB 且买前仍持有」的钱包卖到累计买≈卖（净≈0）→ 引擎硬出口全清。
//   静态依据：w48 三窗 Δ +0.6414 B（救 15/伤 2，逐窗 +0.232/+0.246/+0.164）+ 旧窗 pt155/w4
//   +0.3466/+0.2532（全窗正）；首 X 块扩展 / 早买待确认均否证（T332 续）。
const FIRST_BLOCK_BUYER_MIN_BNB = 0.1;
const FIRST_BLOCK_BUYER_EXIT_WINDOW_MS = 3000;
// T361 首块买入钱包清仓硬出口·下跌趋势确认（2026-12-17 用户裁定「需要形成一定的下跌趋势，就是倾向于清仓，
//   但是如果无下跌趋势就不要做」）：当前下跌腿（T257 下跌趋势两键）已成形——腿龄 ≥1s ∧ 腿深 ≥5%（摆动门
//   TREND_SWING_PCT）∧ 近 3 秒涨跌 chg3Pct < 0（3 秒净下跌：仍在上涨 / 单跳回落不算下跌趋势）——才允许
//   firstBlockExit 硬出口；不满足=本次清仓不做（引擎清掉本次锁存，同仓后续其它首块钱包清仓可重新评估）。
const FIRST_BLOCK_BUYER_EXIT_DOWNTREND = Object.freeze({
    minLegSec: 1, minDepthPct: 5, maxChg3Pct: 0,
});
// T347 做市币「成交后无新买盘」硬出口（卖侧，2026-12-16 用户裁定）：做市三类型（普通做市币 / 早买待确认 /
//   强势做市币）买入成交后 [MIN_WAIT_MS, WINDOW_MS] 内，任一 tick 到达时若「成交后累计外部买入额 < MAX_BUY_BNB」
//   → 引擎硬出口立即全清（不过卖确认窗 / 卖出过滤门）。静态依据（w48 四窗 158 做市回合，成交后锚点）：
//   Δ +0.2438 B（10 回合全亏，逐窗 +0.1517/+0.0392/+0.0502/+0.0027）；等待 1s +0.3147 B（20 回合）/
//   阈值放宽到 0.05 翻负；无差别早卖对照 −4.3~−5.5 B。
// T364（2026-12-17）：累计起点改「成交锚所在整秒的下一秒」（成交当秒买单不计——回测亚秒成交后同秒
//   后续块 tick 带整秒 timestamp 曾把入场瞬间 0.1188B 买盘算成「成交后新买盘」掩盖无新买盘；w0 案源）。
// T408（2026-12-19 用户裁定「2.5秒有点太短了，我拍一个，改成 5 秒吧」）：minWaitMs 2000 → 5000
//   （任一 tick 判定窗 [5000, 8000] 内；windowMs / maxBuyBnb 不变）。
const MM_NO_BUY_EXIT_MIN_WAIT_MS = 5000;
const MM_NO_BUY_EXIT_WINDOW_MS = 8000;
const MM_NO_BUY_EXIT_MAX_BUY_BNB = 0.02;
// T379 早期做市「单块砸盘太狠 + 没有像样承接 → 立即全清」硬出口（卖侧；2026-12-18 用户裁定「好，这么落吧」；
//   静态依据 T374 / T374 续 五窗：早期做市三类型（mm_early_confirm / market_maker_regular_pit /
//   market_maker_rhythm_pit）∧ 票龄 ≤30s ∧ 砸盘块前全史非尘成交额 ≤20BNB 时，单块累计卖出 ≥0.8BNB ∧
//   块内最大单卖方 ≥0.3BNB ∧ 最新价自块前价跌 ≥15% → 观察 2s，期间承接买额 / 砸盘额 <50% → 立即全清。
//   静态：n=11 五窗 Δ净 +0.1986 B（逐窗非负）。参数单一真相源=SLAM_NO_COVER。
const SLAM_NO_COVER = Object.freeze({
    maxTokenAgeSec: 30,       // 票龄上限（用户「票龄小」）
    maxPreVolBnb: 20,         // 砸盘块前全史非尘成交额上限（用户「前期交易额小」）
    minBlockSellBnb: 0.8,     // 砸盘块累计卖出下限（极端单块砸盘）
    minTopSellerBnb: 0.3,     // 块内最大单卖方卖出下限（大户走了）
    minDropPct: 15,           // 自块前价跌幅下限 %
    observeMs: 2000,          // 砸盘后观察窗（承接判定）
    maxCoverRatio: 0.5,       // 观察窗承接买额 / 砸盘额 < 0.5 → 没有像样承接
    minDustBnb: 0.001,        // 与非尘 tick 门同线（回测缺省 minTickBnb）
    ringMaxMs: 65000,         // 事件环只保留票龄 ≤65s 的早期 tick（规则只活跃在 ≤30s 段）
    ringMaxLen: 5000,
});
const SLAM_NO_COVER_TYPES = Object.freeze(['mm_early_confirm', 'market_maker_regular_pit', 'market_maker_rhythm_pit', 'market_maker_low_pit', 'mm_early_sellpoint_block', 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint']);
// T383 做市买点帧门·连续小额多钱包捆绑块（2026-12-18 用户看 t380 五窗 w0 票 能源币 0xdbee62e4…7777
//   「买入前形态极差，属于超小额捆绑买入占比极高」→ 读 ticks 后用户「捆绑数量多/额度小到不正常…重新设计门…
//   同一区块内买入钱包数 >= 4 跟当前形态还是有点差异，把 4 改大一些」）——
//   「小额多钱包块」= 块内买入钱包数 >= 6 ∧ 该块每钱包买入额中位 <= 0.08 BNB（原料=state._blockBuyWalletBnbAll，
//   全史不裁、乱序回推收敛，与 bundle4WalletPerWalletMedianBnb 同源同写点）；
//   microBundleBlockStreak = 块号严格相邻（bn+1）的小额多钱包块最长连续数；microBundleBlockCount = 总块数。
//   五窗 t380 753 个已执行买票买点前全量扫描（K6/M0.08/连续 3 块）：命中 2 票全负（能源币 −0.053 / 买入 亏死没事
//   −0.044）Σ −0.097、0 正收益误伤；K5/K7/K8/K9 与 M 0.06/0.10 邻域全负无误伤；放宽到连续 2 块或允许空块
//   会放进赢家（R2 42 票 +0.294；块差≤2 13 票含 BPQW +0.07）→ 必须严格相邻且 ≥3 块。
const MICRO_BUNDLE_MIN_WALLETS = 6;
const MICRO_BUNDLE_MAX_PER_WALLET_MEDIAN_BNB = 0.08;
// T446 做市买点帧门·小额多钱包买入块买入占比过高臂 mm_small_bundle_share_high 判据原料（2026-12-21 用户看
//   T443-ctl 五窗 (80,100] 12 张后裁定「把占比超过 6 成的全部干掉，可以豁免有大额参与的票」；豁免口径=
//   单笔最大买入 >=0.5 BNB ∧ top1 持仓 <=20%）：
//   「小额多钱包买入块」= 同块买入钱包数 >= SMALL_BUNDLE_BLOCK_MIN_WALLETS(5) ∧ 块内每钱包平均买入额
//   （块买入 BNB 合计 ÷ 块买入钱包数）< SMALL_BUNDLE_BLOCK_MAX_PER_WALLET_AVG_BNB(0.2 BNB)；
//   smallBundle5WalletBuyerSharePct = 在这些合格块里买过的钱包并集 ÷ 全史买入钱包数 ×100
//   （全史不裁；含当前开放块；与 bundle4WalletBuyerSharePct 同源钱包段，按块资格增量维护计数、任意到达序收敛）；
//   maxSingleBuyTickBnb = 全史单笔最大买入 BNB（钱包段唯一汇合点，每 tick 恰一次；豁免判据键）。
const SMALL_BUNDLE_BLOCK_MIN_WALLETS = 5;
const SMALL_BUNDLE_BLOCK_MAX_PER_WALLET_AVG_BNB = 0.2;
// T389 做市买点帧门·买单额度同区间（单庄分仓）两键原料口径（2026-12-18 用户看 t384-w0 票 666
//   0x8e4862f8b3659c47d323d4690426c55be5957777 信号页「所有的买入额度，基本上都在一个区间，这种单庄币的味道
//   非常浓」）——「核心带」= 去尘买单（bnb_amount >= 0.01）中金额 >= 中位买额 × 0.5 的部分；
//   buyAmountCoreCount = 核心带买单笔数；buyAmountCoreRatio = 核心带最大买额 ÷ 最小买额（核心带 <2 笔 → null
//   fail-open）。原料 state._buyAmountsAll（全史买单金额列表，钱包段唯一汇合点恰计一次、序无关）。
const BUY_AMOUNT_CORE_DUST_BNB = 0.01;
const BUY_AMOUNT_CORE_HALF_MEDIAN_FACTOR = 0.5;
// T387 后段做市「坑位反弹」状态机（market_maker_late_pit 判据键载体）：
//   可靠价流上维护 15s 滚动最高（单调队列）；自滚动高点急跌 <= -12% 触发一次「坑位事件」，
//   事件 15s 内跟踪坑底与自坑底反弹 %；两次触发间隔 60s 冷却（与静态研究口径一致）。
//   因子四键：dipActive（事件存活 1/否则 0）/ dipTriggerDropPct（触发时较 15s 高点跌幅 %）/
//   dipPreHighMcap（触发时 15s 高点价 × totalSupply，BNB 市值）/ dipReboundPct（自坑底反弹 %）。
const DIP_WINDOW_MS = 15000;
const DIP_EPISODE_MS = 15000;
const DIP_COOLDOWN_MS = 60000;
const DIP_TRIGGER_DROP_PCT = -12;
// T387 方案A「洗盘后收复」：坑位事件触发后跟踪价格是否重新收复坑前高点（15s 滚动高点）；
// 触发后 SHAKEOUT_RECLAIM_WINDOW_MS 内收复 → 记录 reclaimedAt，随后 SHAKEOUT_RECLAIM_HOLD_MS 内
// 且现价仍站在坑前高点上方时 shakeoutReclaim=1（其余 0 fail-closed；不改变已有 dip* 四键语义）。
const SHAKEOUT_RECLAIM_WINDOW_MS = 300000;
const SHAKEOUT_RECLAIM_HOLD_MS = 60000;
const _DIP_FACTOR_KEYS = ['dipActive', 'dipTriggerDropPct', 'dipPreHighMcap', 'dipReboundPct', 'shakeoutReclaim'];
/** T326 增量维护用：桶 buyMin 变化后重扫最小序两件（与 rtBookContribution 扫描序一致） */
function _rtBookRefreshMin(bk) {
    let min1 = Infinity, w1 = null, min2 = Infinity;
    for (const [w, ord] of bk.buyMin) {
        if (ord < min1) { min2 = min1; min1 = ord; w1 = w; }
        else if (ord < min2) min2 = ord;
    }
    bk.min1 = min1;
    bk.min2 = min2;
    bk.w1 = w1;
}

/** T326 单桶贡献（纯函数，零副作用）：对某 token 量桶内全部卖单，按链上序判定原数卖回/跨地址同额配对。
 *  buyMin: Map<wallet, 最小买入链上序>；sells: [{w, ord, bnb?}]。
 *  same=卖单之前同钱包有同量买入；cross=卖单之前另一钱包有同量买入（取全体买入序最小的两个不同钱包：
 *  own 钱包若不是最小序钱包则取 min1，否则取 min2——O(1) 判定）。返回 {same, cross, exact}（exact=同/跨并集）。 */
function rtBookContribution(bk) {
    if (!bk || bk.buyMin.size === 0 || bk.sells.length === 0) return { same: 0, cross: 0, exact: 0 };
    let min1 = Infinity, w1 = null, min2 = Infinity;
    for (const [w, ord] of bk.buyMin) {
        if (ord < min1) { min2 = min1; min1 = ord; w1 = w; }
        else if (ord < min2) min2 = ord;
    }
    let same = 0, cross = 0, exact = 0;
    for (const sl of bk.sells) {
        const ownOrd = bk.buyMin.get(sl.w);
        const own = ownOrd !== undefined && ownOrd < sl.ord;
        const otherOrd = w1 !== sl.w ? min1 : min2;
        const oth = otherOrd < sl.ord;
        if (own) same++;
        if (oth) cross++;
        if (own || oth) exact++;
    }
    return { same, cross, exact };
}
// T249 有交易块窗键族（2026-11-28 用户裁定「要看买点之前有交易的 10 个块增长情况……不能只看时间」）：
// 块链保留上限/摊销触发线（chg20 需 21 块，40 留 2× 余量；>60 才裁防高频 splice）
const TRADED_BLOCK_KEEP = 40;
const TRADED_BLOCK_PRUNE_AT = 60;
// T402 续四 首个较大买入块锚定因子（2026-12-19 用户「按照 0.5/0.8 各增加一套因子，使用
// tradedBlkCountSinceFirstBigBuy（0.5/0.8）>=5 增加一个门」）：首个大买入块 = 链序上首个
// 买入额 ≥ 阈值（0.5 / 0.8 BNB）的块；以其块首笔 tick 为锚计算币龄/有交易块数/笔速/块跨度/
// 启动到首大买入延迟/同期买入额。原料=_blockBuyBnbAll（全史买入额）+ _blockFirstTsAll /
// _blockTickCountAll（价格段写点）+ _tradedBlockPrices（有交易块链）。键缺席/null fail-open。
const FIRST_BIG_BUY_BLOCK_MIN_BNB_05 = 0.5;
const FIRST_BIG_BUY_BLOCK_MIN_BNB_08 = 0.8;
const _FIRST_BIG_BUY_FACTOR_KEYS = [
    'tokenAgeSecSinceFirstBigBuy05', 'tradedBlkCountSinceFirstBigBuy05', 'tradesPerSecSinceFirstBigBuy05',
    'minMaxBlockSpanSinceFirstBigBuy05', 'launchToFirstBigBuy05Sec', 'buyVolumeBnbSinceFirstBigBuy05',
    'tokenAgeSecSinceFirstBigBuy08', 'tradedBlkCountSinceFirstBigBuy08', 'tradesPerSecSinceFirstBigBuy08',
    'minMaxBlockSpanSinceFirstBigBuy08', 'launchToFirstBigBuy08Sec', 'buyVolumeBnbSinceFirstBigBuy08',
];
// T363 做市币-后段做市（market_maker_late_pit）窗口化原料：
//   - tradedBlkWin30s = 近 30 秒内有成交的 distinct 块数（活动事件环同源块号，写点维护）
//   - bundle2WalletBnbShareWinPct = 最近 16 个已闭合买入块（排除当前最大未闭合块）的双钱包块 BNB 占比
const TRADED_BLK_WIN30S_MS = 30000;
const TRADED_BLK_WIN60S_MS = 60000;
// T363 修订：闭合买入块窗口环容量 32（WinPct 仍取最近 16 块；Win32Pct 取最近 32 块）
const BUY_BLOCK_WIN_N = 32;
// 均匀性浓度桶宽（秒）：当前上涨腿按 10s 桶分桶算「最大桶涨幅占比」
const TREND_CONC_BUCKET_SEC = 10;
// 均匀性出值下限：当前上涨腿总涨幅 <5% 时浓度无意义（防除零噪声）→ null
const TREND_CONC_MIN_LEG_RISE_PCT = 5;
// T289 上涨腿「涨幅不平衡」窗口（2026-12-02 用户：「『腿的涨幅有一半以上发生在买入前最后 3 秒』这就是我的
// 涨幅不平衡的问题」）：买入前最后 3 秒内完成的涨幅占整条当前上涨腿涨幅的百分比 riseLegTailJumpSharePct。
// unfired 臂现行成交 43 张里全部 5 张大亏都出在占比 ≥50% 的买点上（整条腿的涨幅就是最后这一跳）。
const RISE_LEG_TAIL_WINDOW_MS = 3000;
// 明确性方向切换计数窗（秒）：swingDirSwitchN 只数最近 300s 内的段
const TREND_SWITCH_WIN_SEC = 300;
// 钱包密度分母下限（BNB）：10s 窗成交额 <0.05B 时比值失真 → null（缺证据）
const ACT_DENSITY_MIN_BNB = 0.05;
// T259b 拆单撑盘带（2026-11-29 用户裁定链：GMGN 捆绑研究第七线唯一跨窗存活信号）：
// 90s 窗内单钱包买笔 ≥N 的钱包=拆单者；占比 [15,30)=拆单撑盘（机器式买盘无压倒
// 主力）；N=3 由双窗扫描校准（w90×[15,30) 双窗一致净负 26 票 −0.399B；≥5 档命中面
// 过小无分离）。
const SPLIT_BUY_MIN_N = 3;
// T259b 复流重锚保留（2026-11-29 0xab53f52e 案）：T249 块链/块数契约=全史有交易块
// （块窗键专为冷票设计），但 P17 prune 清 token state 后复流重注册把链清零——
// 开盘 4 块 + 112min 静默 + 5 拉升块的票在引擎里只剩 5 块（blk5 null、tradedBlkCount=5）
// 而 FA 重放应有 9 块 blk5=51.14。决策级影响：steady 腿 T249/T250 三门（bc<60 /
// c5∈[0,40) / c5≥40∧bc≥60）在复流票上吃残缺链。
// 实例级 Map（2026-12-04 由模块级迁入构造函数 this._tradedBlockChainsByToken /
// this._tradedBlockCountsByToken）：模块级按 tokenAddress 键控=同进程第二个 FA 实例
// 注册同票时拿到第一实例数组引用并共享计数（污染双实例对拍单测）；prune 只删 this._states
// → 跨 prune 存活与单实例语义逐位不变。

/**
 * T185 短窗价格动量（纯函数）：arr=[{ts,price}] 链序可靠价时序，返回末价相对
 * W 秒前最近可靠价的涨跌 %。cutoff 基准=**序列末 ts**（非调用方 now——断流票
 * 动量冻结在末 tick 时刻=无新证据不冒充「正在回涨」，recoveryHold fail-open
 * 方向安全）；窗内无更早价 → 自序列首价起算（BP snapshot chgOf「可得最早价
 * 以来动量」同语义）；空序列/非正价 → null（裸比较恒 false 不拦）。
 */
function _chgOfWindow(arr, winSec) {
    if (!arr || arr.length === 0) return null;
    const last = arr[arr.length - 1];
    if (!(last.price > 0)) return null;
    const cutoff = last.ts - winSec * 1000;
    let prev = null;
    for (const p of arr) {
        if (p.ts <= cutoff) prev = p.price; // 链序遍历取最后一个 ≤cutoff 的=最近价
    }
    if (prev === null) prev = arr[0].price;
    if (!(prev > 0)) return null;
    return parseFloat(((last.price / prev - 1) * 100).toFixed(2));
}

/**
 * T299 续六 近期低点反弹幅度（纯函数，2026-12-04 用户「止损的时候，价格已经回弹，并且是买入，这不行」）：
 * 最近 winSec 秒可靠价窗口（ts ∈ [末ts - winSec*1000, 末ts]）内，当前可靠价相对窗口最低价的
 * 反弹百分比 `(last / min - 1) * 100`（≥0）。
 * 口径（与 _chgOfWindow 逐字同源）：
 *   - 原料=_relPriceTrend（chainLate/outlier/尘不进，链序升序）
 *   - cutoff 基准=序列末 ts（断流票冻结=不随 now 漂移，零 Date.now 防前视）
 *   - 窗外更早的低点不计入（避免更早一次深插针把后续正常阴跌永久锁住）
 *   - 空序列/非正价 → null（fail-closed：裸比较 `< N` 恒 false）
 */
function _reboundFromWindowLow(arr, winSec) {
    if (!arr || arr.length === 0) return null;
    const last = arr[arr.length - 1];
    if (!(last.price > 0)) return null;
    const cutoff = last.ts - winSec * 1000;
    let minPrice = Infinity;
    for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i].ts < cutoff) break;
        if (arr[i].price > 0 && arr[i].price < minPrice) minPrice = arr[i].price;
    }
    if (!(minPrice > 0) || !Number.isFinite(minPrice)) return null;
    return parseFloat(((last.price / minPrice - 1) * 100).toFixed(2));
}

/**
 * T317 滚动时间窗地板统计（纯函数，2026-12-14「高点站住的散户票」`high_hold_retail` 原料）：
 * 计算 `[now - winSec*1000, now]` 整个时间窗内（含进入窗口时刻的延续价）可靠价的最低值
 * 以及 `(now - winSec*1000, now]` 窗内实际发生的可靠成交笔数。
 *
 * 数学等价性：「价格已连续至少 W 秒未跌穿底线 X」⟺ 窗口内（含进入窗口时刻的延续价）最低值 >= X
 * 且票首笔可靠价早于或等于 `now - W`。底线值留给策略条件串配置，后续调线零 FA 改动。
 *
 * 口径：
 *   - 原料=_relPriceTrend（chainLate/outlier/尘不进，链序到达=ts 非降，写点在价格段=两阶段喂食恰计一次）
 *   - lastPruned=_relPriceTrendLastPruned（_pruneRelPriceTrend splice 头段前保存的最后一个被剪点，
 *     保证停滞超过 600s 保留窗再复苏时进入窗口的延续价仍精确）
 *   - 严格因果：now 由 buildFactorMap(state, now) 传入，忽略 ts > now 的点（零前视、禁 Date.now）
 *   - 覆盖性防线：必须存在 ts <= cutoff 的延续价锚点（在 arr 或 lastPruned 中）；未满 winSec →
 *     minPrice=null（fail-closed：裸比较 `>= X` 恒 false，年轻票绝不伪命中）
 *   - relTrades=窗口 (cutoff, now] 内实际发生的可靠成交笔数（整数 ≥0；无行=0）
 */
function windowFloorStats(arr, lastPruned, now, winSec) {
    if (!(now > 0) || !(winSec > 0)) return { minPrice: null, relTrades: 0 };
    const cutoff = now - winSec * 1000;
    let minPrice = Infinity;
    let relTrades = 0;
    let hasAnchor = false;
    if (arr && arr.length > 0) {
        for (let i = arr.length - 1; i >= 0; i--) {
            const pt = arr[i];
            if (pt.ts > now) continue;
            if (pt.ts > cutoff) {
                if (pt.price > 0) {
                    relTrades++;
                    if (pt.price < minPrice) minPrice = pt.price;
                }
            } else {
                if (pt.price > 0) {
                    if (pt.price < minPrice) minPrice = pt.price;
                    hasAnchor = true;
                    break;
                }
            }
        }
    }
    if (!hasAnchor && lastPruned && lastPruned.ts <= cutoff && lastPruned.price > 0) {
        if (lastPruned.price < minPrice) minPrice = lastPruned.price;
        hasAnchor = true;
    }
    return {
        minPrice: (hasAnchor && Number.isFinite(minPrice)) ? minPrice : null,
        relTrades,
    };
}

/**
 * T317 单趟同时计算 180s（3 分钟）与 300s（5 分钟）两窗地板统计，与分别调用两次
 * `windowFloorStats(..., 180)` / `windowFloorStats(..., 300)` 逐位等价（零新数组分配，热路径 O(k)）。
 * T317 续七（2026-12-15）：同趟多计一个 60s 可靠成交笔数 cnt60（窗口 (now-60s, now]，与
 * windowFloorStats 的 relTrades 同口径——只数 price>0 的点、忽略 ts>now 的未来点）→ 发射
 * relTrades60s（高点站住臂因子门臂 high_hold_peak_dry 的判据键之一）。
 * T317 续九（2026-12-16）：同趟累加 180s 窗内可靠价总和 sum180 → mean180（窗口 (now-180s, now]
 * 内可靠成交价的简单均笔价；cnt180=0 → null fail-closed）→ 发射 priceVsMean180Pct
 * （高点站住臂因子门臂 high_hold_mean180_premium 的判据键）。
 */
function _dualWindowFloorStats(arr, lastPruned, now) {
    if (!(now > 0)) return { min180: null, cnt180: 0, mean180: null, min300: null, cnt300: 0, cnt60: 0 };
    const cut60 = now - 60000;
    const cut180 = now - 180000;
    const cut300 = now - 300000;
    let min180 = Infinity, cnt180 = 0, has180 = false;
    let min300 = Infinity, cnt300 = 0, has300 = false;
    let cnt60 = 0;
    let sum180 = 0;
    if (arr && arr.length > 0) {
        for (let i = arr.length - 1; i >= 0; i--) {
            const pt = arr[i];
            if (pt.ts > now) continue;
            const p = pt.price;
            if (!(p > 0)) continue;
            if (pt.ts > cut60) cnt60++;
            if (pt.ts > cut180) {
                cnt180++;
                cnt300++;
                sum180 += p;
                if (p < min180) min180 = p;
                if (p < min300) min300 = p;
            } else {
                if (!has180) {
                    if (p < min180) min180 = p;
                    has180 = true;
                }
                if (pt.ts > cut300) {
                    cnt300++;
                    if (p < min300) min300 = p;
                } else {
                    if (p < min300) min300 = p;
                    has300 = true;
                    break;
                }
            }
        }
    }
    if (lastPruned && lastPruned.price > 0) {
        if (!has180 && lastPruned.ts <= cut180) {
            if (lastPruned.price < min180) min180 = lastPruned.price;
            has180 = true;
        }
        if (!has300 && lastPruned.ts <= cut300) {
            if (lastPruned.price < min300) min300 = lastPruned.price;
            has300 = true;
        }
    }
    return {
        min180: (has180 && Number.isFinite(min180)) ? min180 : null,
        cnt180,
        mean180: cnt180 > 0 ? sum180 / cnt180 : null,
        min300: (has300 && Number.isFinite(min300)) ? min300 : null,
        cnt300,
        cnt60,
    };
}

/**
 * T317 续四「捆绑块扫筹 → 拿着不卖 → 小单托价」两键（纯函数；2026-12-14 用户「一个 20~35 钱包的块把筹码
 * 扫走，然后这伙人拿着不卖、用小单把价格托住，能针对性识别吗」→ 12-15「落吧」；high_hold_retail 判据载体）。
 *   原料=两张全史不裁的按块聚合表（钱包段写点维护：Set.add 幂等 / 金额累加 → defer 乱序回推收敛）：
 *     walletsByBlk  Map<块号, 该块全部买家钱包 Set>（_blockBuyWalletsAll，既有）
 *     bnbByBlk      Map<块号, 该块买入额 BNB 合计>（_blockBuyBnbAll，本案新增；**无尘埃门**——「小单托价」
 *                   的单子本身就 <0.01B，带 0.01B 尘埃门的 _buyBlocks 块表会把它们整块滤掉、中位数虚高）
 *   maxBlockBuyWallets      = 全史单块买入钱包数最大值（无买入块 → 0，有证据零值）
 *   扫筹块（sweep）          = 钱包数最多的买入块；并列取买入额大者、再取块号小者（全序比较 → 与遍历序无关）
 *   postSweepMedBlockBuyBnb = 扫筹块之后（块号更大）各买入块的买入额中位数（升序取第 floor(n/2) 个，四位小数）；
 *                              扫筹块之后没有任何买入块 → null（缺证据）。非单调（后续大单会把中位数抬高）
 *                              ——写进触发层=「小单托价期间不买」，不是永久剔除。
 *   读点每次构建全量扫两张表（O(块数)、无内层循环）——与 bundleClusterHoldCircPct 同款读法。
 */
function _sweepBlockStats(walletsByBlk, bnbByBlk) {
    let maxWallets = 0, sweepBlk = null, sweepBnb = -1, postBlkN = 0;
    if (walletsByBlk && walletsByBlk.size) {
        for (const [bn, ws] of walletsByBlk) {
            const n = ws ? ws.size : 0;
            if (n > maxWallets) {
                maxWallets = n;
                sweepBlk = bn;
                sweepBnb = -1; // 惰性取：只有出现并列时才需要本块的买入额
            } else if (n === maxWallets && n > 0 && sweepBlk !== null && bn !== sweepBlk) {
                const b = (bnbByBlk && bnbByBlk.get(bn)) || 0;
                if (sweepBnb < 0) sweepBnb = (bnbByBlk && bnbByBlk.get(sweepBlk)) || 0;
                if (b > sweepBnb || (b === sweepBnb && bn < sweepBlk)) {
                    sweepBlk = bn;
                    sweepBnb = b;
                }
            }
        }
    }
    let medPostBuyBnb = null;
    if (sweepBlk !== null && bnbByBlk && bnbByBlk.size) {
        const post = [];
        for (const [bn, b] of bnbByBlk) if (bn > sweepBlk && b > 0) post.push(b);
        postBlkN = post.length;
        if (post.length) {
            post.sort((a, b) => a - b);
            medPostBuyBnb = parseFloat(post[Math.floor(post.length / 2)].toFixed(4));
        }
    }
    return { maxWallets, sweepBlk, postBlkN, medPostBuyBnb };
}

/**
 * T239 持续趋势斜率（纯函数，2026-11-25 金狗「上涨趋势形成后一直拉盘/散户慢速
 * 拉升盘」两分类提案——用户方法「价格均值回归线：线往上，拒绝太陡也拒绝太平」）：
 * MA60 = 最近 60s 可靠价均值；键值 = MA60(末) 较 MA60(末-60s) 的涨跌 %
 * （=60s 均线在 60s 地平线上的斜率，校准带 [5,60]）。
 * 口径（与 182 校准脚本 tmp-jg-trend-calib.cjs 逐字同源）：
 *   - 现窗 (末ts-60s, 末ts] / 前窗 (末ts-120s, 末ts-60s]，半开闭
 *   - 窗内 ≥1 行即算（部分覆盖接受——校准同口径：年轻票前窗自序列首行起算）
 *   - cutoff 基准=序列末 ts（断流票斜率冻结=无新证据不冒充「趋势还在走」）
 *   - 任一窗空/均线非正价 → null fail-closed（裸比较恒 false：新类型恒不命中）
 *   - 原料=_relPriceTrend（chainLate/outlier/尘不进）；保留窗 2×65s=130s ≥120s
 *     （本键需要前窗，_pruneRelPriceTrend 勿缩短）
 */
function _max5sRiseOf(arr, curMax) {
    // PT45（2026-11-25 用户裁定「只控拉升斜率」+famous 主导豁免组合）：5 秒窗
    // min→max 涨幅历史最大（单调 max）——陡升检测原料；单调 deque 维护窗内
    // 最低价 O(n)；curMax 传入持久化历史值（写点单调不回退）
    let best = curMax || 0;
    const dq = [];
    for (const pt of arr) {
        while (dq.length && pt.ts - dq[0].ts > 5000) dq.shift();
        if (dq.length && dq[0].price > 0) {
            const rise = pt.price / dq[0].price - 1;
            if (rise > best) best = rise;
        }
        while (dq.length && dq[dq.length - 1].price >= pt.price) dq.pop();
        dq.push(pt);
    }
    return best;
}

/**
 * 2026-12-17 回测提速：_max5sRiseOf 的增量式等价（processTick 写点每次刚 push 完
 * 新可靠价点——此前所有窗的涨幅已并入 curMax，只需算「以末点为窗尾」的 5s 窗）：
 * 向前扫到 ts 差 >5000ms 即停（O(窗内点数)，不再每 tick 全扫 600s 保留数组）。
 * 与旧全量实现同口径：含 0/负价的窗与旧 deque 一样跳过；返回历史单调 max。
 */
function _max5sRiseOfLast(arr, curMax) {
    let best = curMax || 0;
    if (!arr || arr.length === 0) return best;
    const last = arr[arr.length - 1];
    if (!(last.price > 0)) return best;
    let minPrice = last.price;
    for (let i = arr.length - 2; i >= 0; i--) {
        const p = arr[i];
        if (last.ts - p.ts > 5000) break;
        if (p.price < minPrice) minPrice = p.price;
    }
    if (minPrice > 0) {
        const rise = last.price / minPrice - 1;
        if (rise > best) best = rise;
    }
    return best;
}

/**
 * T279 全史急跌窗（纯函数）：任意 ≤MAX_DROP_WINDOW_MS 的时间窗内「窗内最高价 → 窗内末价」的最大跌幅 %
 * （curMax 传入持久化历史值=全史锁存，单调不回退）。任一窗口的跌幅都在该窗末点定型——写点每笔可靠价只需
 * 以本笔为窗末评估一次（自序列末倒扫窗内最高价，遇首个出窗点即停 O(k)，k=窗内点数）；早于本笔的窗口
 * 已在当时评估并锁存，不随 _relPriceTrend 裁剪丢失。
 * 口径：窗含端点（末点 ts − 点 ts ≤ 窗）；原料=_relPriceTrend 可靠价（chainLate/outlier/尘不进；按链序
 * 到达=ts 非降——与 _max5sRiseOf deque 出窗判断同款前提）；窗内无更早价（首笔）=跌幅 0 有证据零值；
 * 序列空/末价非正=原值透传。
 */
function _max10sDropOf(arr, curMax) {
    let best = curMax || 0;
    const last = arr.length ? arr[arr.length - 1] : null;
    if (!last || !(last.price > 0)) return best;
    let hi = last.price;
    for (let i = arr.length - 2; i >= 0; i--) {
        const p = arr[i];
        if (last.ts - p.ts > MAX_DROP_WINDOW_MS) break; // 出窗即停
        if (p.price > hi) hi = p.price;
    }
    const drop = (1 - last.price / hi) * 100;
    return drop > best ? drop : best;
}

function _priceMaSlopeOf(arr) {
    if (!arr || arr.length === 0) return null;
    const last = arr[arr.length - 1];
    if (!(last.price > 0)) return null;
    const t = last.ts;
    let sumNow = 0, nNow = 0, sumPrev = 0, nPrev = 0;
    for (const p of arr) {
        if (p.ts > t - 60000) { sumNow += p.price; nNow++; }
        if (p.ts > t - 120000 && p.ts <= t - 60000) { sumPrev += p.price; nPrev++; }
    }
    if (!(nNow > 0) || !(nPrev > 0)) return null;
    const maNow = sumNow / nNow, maPrev = sumPrev / nPrev;
    if (!(maPrev > 0)) return null;
    return parseFloat(((maNow / maPrev - 1) * 100).toFixed(2));
}

/**
 * 上涨趋势认知（T245 计划 2026-11-28）：zigzag 摆动检测适配器——_relPriceTrend
 * {ts,price} → detectSwings 入参 {dt,priceBnb}（字段名唯一差异，map 一次）。
 * detectSwings 语义依赖（buy-point-snapshot.js:151-182）：lastDir==1 时 points 末
 * 元素必为 kind='low' 的确认低点=当前上升腿起点；legs 含未完成段（末候选 ext）；
 * dir==0 未定向期首摆点由 rel[0] 起双向追踪。纯读零副作用。
 */
/**
 * 2026-12-17 回测提速：detectSwings 的免映射版（直接吃 {ts, price} 数组——不再每次
 * 全量 map 出新 {dt, priceBnb} 对象数组；算法/阈值/浮点算式与 detectSwings 逐字同序，
 * 返回形状同 detectSwings：points[{dt,price,kind}] / legs / lastDir / ext）。
 */
function _detectSwingsOnArr(arr, thrPct) {
    if (!arr || arr.length < 2) return { points: [], legs: [], lastDir: null, ext: null };
    const points = [];
    let dir = 0;
    let ext = arr[0];
    let runMax = arr[0], runMin = arr[0];
    for (let i = 1; i < arr.length; i++) {
        const t = arr[i];
        const p = t.price;
        if (dir === 0) {
            if (p >= runMax.price) { runMax = t; ext = t; }
            else if (p <= runMin.price) { runMin = t; ext = t; }
            else {
                const fromMax = (p / runMax.price - 1) * 100;
                const fromMin = (p / runMin.price - 1) * 100;
                if (fromMax <= -thrPct) { points.push({ dt: runMax.ts, price: runMax.price, kind: 'high' }); dir = -1; ext = t; }
                else if (fromMin >= thrPct) { points.push({ dt: runMin.ts, price: runMin.price, kind: 'low' }); dir = 1; ext = t; }
            }
        } else if (dir === 1) {
            if (p >= ext.price) ext = t;
            else if ((p / ext.price - 1) * 100 <= -thrPct) { points.push({ dt: ext.ts, price: ext.price, kind: 'high' }); dir = -1; ext = t; }
        } else {
            if (p <= ext.price) ext = t;
            else if ((p / ext.price - 1) * 100 >= thrPct) { points.push({ dt: ext.ts, price: ext.price, kind: 'low' }); dir = 1; ext = t; }
        }
    }
    const seq = points.map((p) => ({ dt: p.dt, price: p.price }));
    seq.push({ dt: ext.ts, price: ext.price });
    const legs = [];
    for (let i = 1; i < seq.length; i++) {
        legs.push({ fromDt: seq[i - 1].dt, toDt: seq[i].dt, amplPct: +(((seq[i].price / seq[i - 1].price) - 1) * 100).toFixed(2) });
    }
    return { points, legs, lastDir: dir, ext: { dt: ext.ts, priceBnb: ext.price } };
}

function _trendSwingsOf(arr) {
    return _detectSwingsOnArr(arr, TREND_SWING_PCT);
}
// T147 锚后等额捆绑买入簇检测（Echo 二案 2026-11-16 用户裁定「买入后又出现异常现象
// （大量捆绑买入），需要立即卖出」）：卖臂 bundle-wave-exit 原料——同 block 内等额
// （toFixed(4)，T74 evenCluster 同款）买入钱包数 ≥8（BP77 塞单门同线同值：同一形状
// 同一根线——买点前=塞单门拦买，买入后涌现=拉抬阵列拉高出货前兆，立即全清）。
const EQUAL_BUNDLE_EXIT_MIN_WALLETS = 8;
// 簇内单钱包尘门（CD405 burst 捆绑收割臂同线 0.01）：尘埃单堆凑的钱包数不构成组织性
const EQUAL_BUNDLE_WALLET_DUST_BNB = 0.01;
// T280g 捆绑拉盘簇（卖腿 bundlePumpExit 原料，2026-12-01 用户裁定 0x8ea194 案「买入后有非常明显的作弊行为，
// 两次连续大数量捆绑买入（应该立即卖出）」——案源两簇各 9 钱包、间隔 2s）：持仓期间「同块买入钱包数 ≥ 下限
// ∧ 簇合计 ≥ 下限」的簇。
// T288（2026-12-02 用户裁定「这两个捆绑块，需要间隔很近，并且捆绑钱包数量再大一些」——铁匠 0x39ed13cc…7777 案：
// 8/9 钱包两簇间隔 213s，首版规则不问间距 → 卖在 +129%、之后又涨一倍多）：
//   ① 间距：新键 entryBundlePairGapSec（相邻两簇首笔时刻的最小间距）+ 卖腿条件里的间距线（线归策略包）；
//   ② 钱包数线做成 FA 参数 FACTOR_PARAM_DEFAULTS.bundlePumpMinWallets（实验级 factorParams 可覆盖——调线 / 对拍不改代码）。
//   ⚠ 缺省维持首版的 5，不是 8：22 票小集合（这条腿在三窗 / 69 票集合回测里实际卖掉的票）七臂引擎对拍——
//   钱包数线 5→6 / 7 / 8（间距线 30s 不变）净额 +6.9170 → +6.1831 / +5.7232 / +5.7232 B，抬得越高越差：
//   这条腿卖对的票多数是 5~6 钱包的近邻簇（梗 6→9、WEIPAY 5→5、章鱼 5→5、牛屁 5→6、Gigacz 5→7），
//   线一抬这些票不再触发、被别的腿在更低价位卖掉（梗 +207% → +53%、WEIPAY +165% → +4%）。
//   「再大一些」的取值待用户看完对拍裁定；裁定为 N 时改本常量（或部署时写进实验级 factorParams）。
const BUNDLE_PUMP_MIN_WALLETS = 5;
const BUNDLE_PUMP_MIN_TOTAL_BNB = 0.2;
// ── T315 续七 峰后流动性比 postPeakLiqPct（%）（2026-12-09 用户拆子类型「强流动性均匀释放」：
//    「好票的流动性是逐步释放的，就是每个区块都比较饱满……流动性不能集中在购买前」）：自首笔 tick
//    起逐秒成交额（买+卖 BNB）里，峰值那一秒之后、有成交各秒成交额的中位数 ÷ 峰值秒成交额 ×100
//    = 「最大的一波过去之后，每一秒还剩峰值的多少」。逐秒变异系数 / 基尼等「均匀度」在两窗 + 留出窗
//    方向不一致（不可用），本量三窗同向（T315 续五）。
//    null = 峰值秒之后没有任何有成交的秒（流动性正集中在此刻）→ 裸比较恒 false = fail-closed 不买；
//    之后各秒继续有成交才出值（非单调：后续再出现更大的峰值会重算）。
const POST_PEAK_LIQ_MAX_SEC = 600;   // 只累计首 10 分钟（买点因子；之后冻结不再累计）
// ── T448 峰后买入流动性质量（postPeakBuyBnb / postPeakSmallBuyShareBnbPct / postPeakSmallBuyShareCntPct）
//   2026-12-21 用户（实盘 59090132 票 躺 0xca58…7777「上涨到最高点后买入衰竭」）：postPeakLiqPct 只看峰后成交额，
//   再辨峰后买盘质量——峰后买单若全由小额单凑成，流动性实质等于没有。
//   口径：峰=可靠价链首次达到全时最高可靠价（_relHighestPriceBnb/_relHighestAt 更新点）→ 新峰清零重计（峰 tick 本身不计）；
//   峰后=链序在峰 tick 之后、非 chainLate、喂入 FA 的 buy tick（价格段唯一写点，defer 两阶段恰计一次），只累计首 600s
//   （与 postPeakLiqPct 同窗）；小单线：金额口径单笔 < 0.08 BNB、笔数口径单笔 < 0.1 BNB。
//   无峰后买单 / 无峰 → 两份额键 null（fail-open）。做市买点帧门 mm_post_peak_small_buy_dominant 判据源。
const POST_PEAK_SMALL_BUY_BNB_LINE = 0.08;
const POST_PEAK_SMALL_BUY_CNT_LINE = 0.1;
/** 峰后流动性比纯函数：secVol = 以「距首笔 tick 的整秒」为下标的逐秒成交额稀疏数组（缺项 = 该秒无成交） */
function postPeakLiqPctOf(secVol) {
    if (!Array.isArray(secVol)) return null;
    let peak = 0, peakIdx = -1;
    for (let i = 0; i < secVol.length; i++) { const v = secVol[i]; if (v > peak) { peak = v; peakIdx = i; } }
    if (peakIdx < 0 || peak <= 0) return null;
    const after = [];
    for (let i = peakIdx + 1; i < secVol.length; i++) if (secVol[i] > 0) after.push(secVol[i]);
    if (!after.length) return null;
    after.sort((a, b) => a - b);
    const n = after.length;
    const median = n % 2 ? after[(n - 1) / 2] : (after[n / 2 - 1] + after[n / 2]) / 2;
    return parseFloat((median / peak * 100).toFixed(2));
}
// T288 买入块表上限（裁剪最老的块——早已闭合；实时两阶段喂食下钱包段回填在秒级内完成，远小于此）
const BUNDLE_PUMP_BLOCK_KEEP = 256;
// T288 已计簇首笔时刻留存上限（相邻间距取最小值锁存，移出最老的不影响已锁存的 min）
const BUNDLE_PUMP_CLUSTER_TS_KEEP = 64;
// T293 最后一分钟超小额买单簇两键（FP64 tiny_buy_crowd 判据源；2026-12-02 用户看 w1102 实验 a47a80a9 票 链上领头羊
// 0xc2867c3e…7777 信号页：「3 个大额交易，加上一大堆的小交易……能不能用『腿内后期全部都是超小额』拦一下」→「或者说
// 大多数都是超小额」→「那就按照 原始笔数 >=5 落吧」）：买前 TINY_BUY_CROWD_WIN_MS 内、单笔 ≥ TINY_BUY_CROWD_DUST_BNB
// 的买入笔数 buyCount60s，与其中单笔 < TINY_BUY_CROWD_TINY_BNB 的占比 tinyBuySharePct60s（≥5 笔 ∧ 占比 ≥75% 拦——
// 线值与判据在 factor-pre-buy-check.js armTinyBuyCrowd）。全档=交易台账 T293 +「上涨腿内钱包数 × 结果诊断·续」。
//   · 原始笔数口径：不去重钱包、不合并同块同额捆绑（用户裁定「原始笔数 >=5」；捆绑合一 ≥8 的口径三窗 13 张 Σ −0.1891 B
//     同向，见诊断）。
//   · 尘线 0.0029（用户「minTickBnb = 0.001 感觉可以稍微大一点」「在这个因子里头」）：collector 的尘 tick（< minTickBnb 0.001）
//     实时不进因子、回放主循环却对全部行调 processTick → 活动环在两端形状不同；本键自带「≥ 尘线」过滤=回放≡实时。
//     含尘口径三窗 20 张 Σ −0.3343 B → 尘线 0.001 为 13 张 −0.2285 B → 0.0029 为 12 张 −0.1916 B（三窗皆负、0 大赢）——
//     尘线每抬一档只少拦亏票，被挡在外面的是靠 0.001~0.003 尘买单凑笔数的票。
//   · 三线皆模块常量（调线=改常量 + bump FP 版本，T280e crowdWallets30s 同款；静态挂载 TINY_BUY_CROWD_LINES 供单测与对锁）。
const TINY_BUY_CROWD_WIN_MS = 60000;
const TINY_BUY_CROWD_DUST_BNB = 0.0029;
const TINY_BUY_CROWD_TINY_BNB = 0.049;

// 滑窗速率窗口（分钟）
const RATE_WINDOW_MS = 5 * 60 * 1000;

// 局部离群价剔除：偏离最近 5 笔已接受价中位 >1000× 判为毒价
//（真实轨迹逐笔 <2×；打包 tx 尘量 token_amount 会产生 e7 倍假价——Phase 0 母版同款阈值）
const OUTLIER_RATIO = 1000;

/**
 * 回迁批 1 因子参数默认值（BSC 初值；逐项注明母版值，待回测校准）。
 * config fourmemeWs.factorParams 子对象可覆盖（实验级经 _mergedWsConfig 浅合并后，
 * 此处 Object.assign 再垫默认值——部分覆盖有效）。
 */
const FACTOR_PARAM_DEFAULTS = {
    minPriceUpdateBnb: 0.002,    // 可靠价尘门（母版 minTickSol 0.005 SOL；BSC tradeAmount 0.1 的 1/50）
    firstBlockWindowMs: 3000,    // 首块脉冲窗（母版首秒 1000ms；BSC 1 block≈3s）
    trendWindowMs: 30000,        // 趋势窗（母版 5000ms）
    trendMinReliableTicks: 5,    // 主窗最少 reliable tick（母版同）
    trendAbsMinTicks: 3,         // widened fallback 最少总数（母版同）
    crashSpeedWindowMs: 10000,   // 砸速窗（母版 2500ms）
    crashSpeedMinDtMs: 3000,     // 砸速分母下限（母版 500ms≈1 slot；BSC≈1 block）
    flexFallSwingPct: 8,         // T313 续六 卖侧块级柔性下跌腿反弹容忍 %（同块末价归并抗夹子 + <本值轻度回弹不重置下跌腿）
    bigHolderMinCumBuyBnb: 1.0,  // 大户门槛=累计买入（母版 2.9 SOL；BSC tradeAmount 0.1 的 10×）
    secRsiMaxBars: 60,           // 秒收盘环形窗（母版同）
    // ── 市场截面 cohort 三参数（回迁批 2.6；母版 config 顶层级，此处并入 factorParams 统一覆盖）──
    marketCohortWinMs: 40 * 60 * 1000,  // cohort 出生窗上沿：birth∈[t−40m, t−10m] 计分母
    marketMatureMs: 10 * 60 * 1000,     // cohort 成熟下沿：出生后 ≥10m 才计分母（<10m 未成熟）
    marketMinCohort: 30,                // 分母 < 此数 → 三个 cohort 率全 null fail-closed
    // ── 分类器轨迹参数（回迁批 3.1；与 classifier-constants OPB_DEFAULTS 对齐，供 FA state 维护用）──
    clsFirstWindowMs: 9000,       // afterFirst9s 基准窗（母版扣前3s=7.5 slot；BSC 3 block）
    clsBigTickBnb: 0.05,          // 大额 tick 门槛（母版 SIGNIFICANT_SOL 0.1≈$15；0.05 BNB 同量级待校准）
    clsTicksWindowMs: 60 * 1000,  // 分类器轨迹最小窗（母版 recentTicksWindowMs 同值）
    clsTicksMaxPerToken: 1500,    // 分类器轨迹上限（母版 maxRecentTicksPerToken 同值）
    // ── 名单因子（回迁批 3.3；smartBotMinBuyBnb=母版 smartBotMinBuySol 0.05 SOL 的 BSC 重校，
    //    对齐挖掘参与门 0.02 BNB；sniper 阈值是口径常量 SNIPER_TOKEN_COUNT_THR 不在此）──
    smartBotMinBuyBnb: 0.02,
    // ── E5 卖侧参数（2026-09-24）──
    graduationAnchorBnb: 72,     // 毕业市值锚（BNB 口径，four.meme 专用）：four.meme 毕业市值 $50,585；
                                 // 0x47da 实测断流前 max 7.21e-8×1e9=72.1 BNB 吻合。progress=priceBnb*totalSupply/此值
    // flap 资金口径毕业进度（2026-10-24 豆皮/水案裁定，替换旧价格锚）：旧锚=首市值×12.5
    // （R=毕业市值/首市值恒比假设）实证不成立——豆皮/水 R=9.0/9.4，progress 峰值仅
    // 0.716/0.754，0.9/0.98 毕业臂全程够不着（死臂）。资金口径=池净入金
    // Σ(0.98×buy) − Σ(1.0204×sell) ÷ 毕业阈值：BNB 盘四池回归精确（16.3246 买入 →
    // 15.9981 毕业线），quote 盘 BNB 域累积含 ±3% 汇率换算噪声
    graduationFundsBnb: 15.99808481559237, // flap 毕业池资金阈值（BNB 域）：182 wss_events 实测
                                 //   BNB 盘毕业 funds 恒此值（14 位小数内一致）；per-quote 学习值优先
    graduationBuyKeep: 0.98,     // 买腿入池系数：flap 1% 协议费+1% 曲线费 → 池实收 0.98×buy（实测精确）
    graduationSellTake: 1.0204,  // 卖腿出池系数：池实付 1.0204×sell（实测精确，含出池费）
    bar5mRsiMaxBars: 30,         // 5m bar 收盘环形窗（30 根=2.5h；rsi9Bar5mRt 原料）
    riseMinTicks: 8,             // 针臂稀疏窗门（5min 窗内可靠 tick 数 < 此数 → null fail-closed；
                                 //   rich-js minTicks=窗口分钟数，tick 秒级更密故起步 8）
    riseMinElapsedMin: 0.1,      // 针臂速度分母下限（分钟；rich-js 钳 1min 是 1m bar 粒度，tick 秒级可小；
                                 //   谷=最新 tick 时防除零）
    // ── 交易活跃度滑窗（2026-10-15，取代同日删除的 cycle 分桶路由）──
    activityWinMs: 10000,        // act* 8 键窗口（用户裁定：新发布 Meme，10s 已不小）；
                                 //   原料 _activityEvents 事件环，读点 _activityFactors 单趟派生
    activityWinLongMs: 360000,   // T218 多粒度冷窗保留窗（actTotalBnb300s 300s 窗 +
                                 //   60s 裁剪余量）——_pruneActivityEvents cutoff 取
                                 //   max(2×activityWinMs, 本值)，环内存上限随之放大
    // ── T137 KOL HOLD 两键（2026-11-13 KOL 研究：pp≥100 ∧ famous 仍在入场 →
    //    延缓该卡卖出吃到高点；V2 触发口径「120s 内有 ≥0.1B famous 买」+2.32）──
    machineFlowWinMs: 180000,    // T228k machineNetBuy180 窗（180s——流轴探针口径）
    machineFlowMarginMs: 60000,  // T228k 机器流环裁剪余量（窗+60s）
    famousBigBuyBnb: 0.09,       // sinceLastFamousBigBuySec 的 famous 大买判定线（BNB）；
    //   T226 0.1→0.09（用户裁定「有时候需要付 gas」）：famous 发 0.1 意愿单经路由/
    //   gas 后链上净额常见 0.098x——0xa38b…7777 案源 0.09836 差 1.6% 没续上 HOLD 窗；
    bigBuyerCohortMinBnb: 0.19,  // T213 黄金坑大买家队列线：累计买入 ≥ 此值（BNB）入队；
                                 //   T231 0.2→0.19（2026-11-24 用户裁定：类整数额度线会被
                                 //   GAS 压线错过——0x4509…7777 双胞胎回场累计 0.1975 差
                                 //   0.0025 被 0.2 卡在队列外；同族先例 T226 famousBigBuyBnb）
                                 //   研究口径 fb 收集同线；factorParams 可覆盖
    famousSellWinMs: 60000,      // recentFamousSellBnb 滑窗（释放臂「60s 内 famous 卖出
                                 //   合计 ≥0.2」的原料窗）
    // ── T183 聪明钱流两参数（smartHold 卖出过滤臂原料；名单=
    //    config/rosters/smartmoney-accum.json，见 loadSmartMoneyWallets）──
    smartBigBuyBnb: 0.02,        // sinceLastSmartBigBuySec 的聪明钱大买判定线（BNB）。
                                 //   刻意低于 famous（0.09）：GMGN smartmoney 流钱包单笔
                                 //   规模小于 KOL（立法案 0x2f17 唯一窗内命中 0.0494，
                                 //   0.1 线漏拦）；与 smartBotMinBuyBnb 参与线同值 0.02
    smartSellWinMs: 60000,       // recentSmartSellBnb 滑窗（释放臂原料窗，famous 同款 60s）
    // ── T318 聪明钱「大持仓」线（卖出过滤 smart_hold「大持仓基本卖完就放行」臂的原料键；臂缺省关、
    //    键恒算供留痕 / 对拍）：smart 钱包在本票的持仓成本峰值（净持仓 × 平均价的运行峰值，BNB）
    //    ≥ 此值才算「大持仓钱包」；smartBigPosRemainPct = 这些钱包此刻 Σ净持仓 token ÷ Σ峰值净持仓 token ×100 ──
    smartUnwindBigPosBnb: 0.1,
    // ── T184 聪明钱涌入状态机六参数（smart-inflow 备选策略腿原料；名单=
    //    famous-copy-wallets ∪ smartmoney-accum 并集，判据=2026-11-18 涌入研究
    //    事件定义 bit 复现：≥3 实体 600s 接力 ∧ 链额帽，union 140 票 +3.1B/36h）──
    inflowMinFirstBnb: 0.05,     // 实体=名单钱包首笔 ≥ 此额买入（研究线 0.05B）
    inflowWindowMs: 600000,      // 接力链时间窗（先于链尾的实体在此窗内计入链）
    inflowPriceTol: 0.02,        // strict 接力容差：后实体首买价 ≥ 前实体 ×(1-此值)
    inflowMaxChainBnb: 5,        // 链额帽（超帽=机器对偶盘排除；研究 >10B 桶正率 0%）
    inflowReadyHoldMs: 60000,    // 事件后 smartInflowReady=1 保持窗（评估链起效窗）
    inflowMirrorAmtTol: 0.01,    // 镜像合并：同块 ∧ 金额相对差 <此值 = 同一实体
    inflowPresenceMinRatio: 0,   // SI-5 在场腿残值线：链尾首买时刻前序实体净持仓 ≥
                                  //   首买 token 量×此值才算「仍在场」（已清仓=链断）。
                                  //   缺省 0=关（用户裁定「以时间共现版为最优」——引擎
                                  //   对照 bt-v151 共现 151 票 +2.16B/39.07% vs bt-v152
                                  //   在场腿 113 票 +1.38B/38.05%，被筛「前者已走」面
                                  //   +0.79B 更肥）；显式 0.05 可恢复在场腿口径
    // ── T388 块窗净额失衡度 blkNetBuyRatioPct（T313 续四 卖压偏重臂 mm_heavy_sell_pressure 换指标）：
    //    最近 netBuyWinBlocks 个块号（BSC ~0.45s/块 → 20 块 ≈ 9s，与 activityWinMs 10s 对齐）内
    //    (Σ买BNB − Σ卖BNB) ÷ (Σ买BNB + Σ卖BNB) ×100，∈[-100,100]；0=买卖均衡，<0=净卖压；窗内无成交 → null
    //    fail-open。与 tradesNetBuyRatioLongWin（T88 笔数窗）不同：固定时长窗、归一化有界、不受开盘大单滚出影响。
    netBuyWinBlocks: 20,
    netBuyWinTrades: 20,        // tradesNetBuyRatioShortWin 净买短窗笔数（T87 2026-10-28
                                 //   0xdf7a 案用户裁定「10 秒窗口换交易数窗口——慢热票 10s 内
                                 //   无行情」：T77 时间窗的 null fail-closed 对慢热票缺证据；
                                 //   换最近 N 笔尾窗。N=20=两案票决策帧最强（MUSK2028 87.1/
                                 //   0xdf7a 82.0）+全量池 197 活跃票 peak≤0 最低 11%；N=10 含
                                 //   集中卖压形状（0xdf7a fire 帧 -531）排除）；复用
                                 //   _activityEvents 事件环，裁剪须条数保底（见 _pruneActivityEvents）
    // ── T288 捆绑拉盘簇钱包数线（2026-12-02 用户裁定「捆绑钱包数量再大一些」；T280g 首版 5）：卖腿 bundlePumpExit 的簇判据之一；
    //    实验级覆盖用于调线 / 对拍（如 5=只留间距线）；间距线 entryBundlePairGapSec <= N 在策略包腿条件里 ──
    bundlePumpMinWallets: BUNDLE_PUMP_MIN_WALLETS,
    holderDustBnb: 0.015,       // holdersExDust 尘埃门 BNB 值（T98 2026-10-29 用户裁定
                                 //   「极小持仓者剔除——这样不会让假活跃票进门」；同日追裁定
                                 //   0.002→0.015——Jenner 0xa3362c21…7777 实查 16 钱包仅 4 个
                                 //   ≥0.2 BNB、$10 以下钱包 7 个，$10.5 档以下不算有效承接）：
                                 //   净持仓按首可靠价折算 < 此值的钱包不算持有人；
                                 //   显式 0=不剔
                                 //   （holdersExDust 恒等 holders）。factorParams 可覆盖
    netBuyWinLongTrades: 100,   // tradesNetBuyRatioLongWin 净买长窗笔数（T88 2026-10-28
                                 //   用户裁定「全量买卖比没必要，检测一个趋势」——全史键
                                 //   tradesNetBuyRatio 断代换最近 M 笔尾窗；M=100 用户拍板
                                 //   （「先定 100 吧」——20:100=5 倍配比平衡「两个窗差异
                                 //   过大」的直觉质疑）。回放三套数据：叙事通过池 234 活跃
                                 //   票 M=50~300 六档买点完全同帧（197/197 满足早 0 晚 0——
                                 //   tN 票龄中位 7 笔，M≥票龄即全史）=买点行为零代价实证；
                                 //   fire 302 决策帧翻车面 50/80/100/150/300=15/5/4/2/0
                                 //   （翻车票全为近期砸盘+长史强净比的第二波大赢家 peak
                                 //   235-487%，n=495~1485 长命票）=已知接受的 1.3% 误拦面；
                                 //   全量池 208 纯新增全档=0（换轨不创造新买点）。语义分工：
                                 //   短窗 20=即时流、长窗 100=主趋势；M>n 时长窗=全史值
                                 //   （中小票 bit 一致最小干预）；重启自愈=M 笔后口径恢复
                                 //   （全史键重启清零后永久「重启后史」）
    // ── 同 block 首买簇捆绑检测（2026-10-16 BITCAT 案）──
    bundleWinMs: 10000,          // bundle* 6 键窗口（对齐 act*；扫描 Phase 2 对比 10s/30s/60s
                                 //   后再定默认值）；原料 _bundleEvents/_blockBuyAgg/_circTokens
    slowDevAvgWinMs: 300000,     // T236 缓慢发育点位 bundledAvgTradeBnb300 窗（300s：目标
                                 //   形状锚龄 60-200s，窗≈全史；原料 _slowDevBuyRing）
    // ── uniform 尘埃门（launch* 复用——earlyTrades* 族已随 T71 2026-10-26 删除）──
    earlyUniformDustBnb: 0.01,   // uniform 簇尘埃门（launch uniform 等额臂唯一消费者）
    // ── launch* 出生锚定捆绑簇（2026-10-17 Agentum 案方向 C：10s 滑窗在 fire+61s 时
    //    创建块捆绑簇已滑出（Konasu 时序洗白同根因），出生锚定窗让出生期指纹在任意
    //    迟到 fire 时刻可见；窗宽 90s）──
    launchBundleWinMs: 90000,    // 出生窗宽（首买簇累计+冻结）
    // ── T117 信号源 t7 静默段（2026-11-05 买入策略整体调整：跌到底沉寂后突然放量）──
    quietThresholdMs: 60000,     // 静默段判定阈：相邻 tick 间隔 ≥ 此值 = 一段沉寂
    substantialTickBnb: 0.01,    // T233 stall 卖腿足额水位门（替代 stallClose.minTickBnb；
                                 //   0.01=现包值；0/负=关 → 水位恒 null → stall 腿死
                                 //   fail-closed「关=放弃断流保护」）
                                 //   （quietSpanMs 定格 + surge 波重置）；factorParams 可覆盖
    // ── T214 强庄胚子臂原料（2026-11-22 LAB 0x1a08…7777 案）：首笔大买家 latch 线 ──
    firstBigBuyerMinBnb: 0.3,    // 首笔 ≥ 此值的 BUY write-once latch 为「首笔大买家」
                                 //   （firstBigBuyerHoldPct 分母基准；与 FP 侧 0.3 级像样
                                 //   买方同线）；factorParams 可覆盖
    // ── T225 出口快照窗（2026-11-23 用户时序版独舞：买→卖→死透→留仓→拉）──
    quietExitActiveWinMs: 600000, // 活跃段窗（唯一大户统计：窗内累计买 ≥ firstBigBuyerMinBnb
                                  //   的钱包数）；factorParams 可覆盖
    quietExitTailWinMs: 180000,   // 尾窗（卖收尾后无新买跟进的判定窗；剔除 latch 自买）；可覆盖
};

// 出生窗首买 map 防御帽（launch 系复用；对倒作业票 90s 内 <1 千钱包；超帽只停
// 新钱包入册，已入册钱包照常更新——尾部批发钱包丢粒度，保内存上限；
// earlyTrades* 族删除〔T71 2026-10-26〕后 launch* 是唯一消费者）
const _LAUNCH_MAX_WALLETS = 5000;

// T141 首两波臂时间窗（2026-11-15）：首块后「第一个有交易块」的块首行时间差上限。
// X=2s=用户裁定形状（「早期买入太多都是狙击手，后面流动性都来自它们离场」——间隔
// 太久就不符理念；182 两窗 154 票扫描 0.75s/1s/1.5s/2s/3s/5s 中 X=2s ∧ f0≥2 最优：
// 净 −0.406 止血型，止血 15/+0.407 误伤仅 1 张近零）。块首行时间差口径（同块行
// block_time 相同 → set 即块首；min 更新乱序收敛）
const LAUNCH_FIRST_WAVE_MS = 2000;
// T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入波数键：同块「尘线以上钱包」
// 买入 ≥5 个才算一波（<5 的同块多买=开盘自然拥挤，有机分布 waves≥2 的 11 票低占比
// 域全放行——分离轴见 dominance 键）。案源波幅 7/5 钱包。
const LAUNCH_BUNDLE_WAVE_MIN_WALLETS = 5;

// ── 市场截面 regime 观测（market* 5 键，回迁批 2.6；pumpfun 08-30 观察版口径）──
// 既有因子全部 per-token，市场整体状态=真实盲区；本组把市场状态做成截面因子（同快照同值
// 注入所有 token）。★红线：观察版——任何交易策略 condition 不得引用 market* 键
// （audit-strategy-factor-keys.js 对引用报错；null 过 ConditionEvaluator 恒 false 是二道保险）。
// 模块级单例（跨 FA 实例共享，pruneStaleTokens 不清）。
// ⚠market* 截面写路径显式 opt-in：仅两引擎（Wss/Backtest）构 FA 后调 setMarketFeedEnabled(true)——
//   web 侧裸 FA 实例不 feed → 读恒 null，零污染零误计；引擎 stop 关 feed 清单例（防同进程下一实验继承）。
// （注：lifetime* 三键的跨 prune 全史累计 Map 原声明于此处，2026-12-04 迁入构造函数实例字段
//   this._lifetimeVolumes，消除同进程双 FA 实例串扰；其写路径在 processTick 计数段无条件累计，
//   不受 _marketFeedEnabled 门控，pruneStaleTokens 只删 this._states 故仍跨 prune 存活。）
// 新钱包判定画像集（2026-11-26 用户裁定「无 GMGN 画像/胜率为 0 全部视为新钱包」）：
// addr -> winrate（gmgn_wallet_profiles 30d 快照，引擎启动一次性注入）；
// fresh = 集内无该地址 ∨ winrate===0。⚠注入必须在首 tick 之前（增量维护依赖归属不变，
// 注入晚于喂数=存量钱包 fresh 归属错）。未注入 → freshWalletHoldPct 发射 null
// fail-closed（条件裸比较恒 false 不触发）。
const _freshWalletWinrates = new Map(); // addr -> winrate
let _freshProfilesInjected = false;
// 出生锚 = state.createdAtMs（live=TokenCreate 块时间 / 回测=experiment_tokens discovered_at，
// 与 age 同基准；母版 firstTickAt 本身是墓碑/DB discovered_at 证据链≈创建时间，语义对齐）。
// 距出生已 >40m 的老票不入册（防引擎中途启动把存量票当 newborn 灌满截面；richer-js FA 无 DB
// 证据链，未见 TokenCreate 的存量票无法识别——视作新生，≈40m 内自愈出 cohort 窗，此残留存案）。
// registry 只进 newborn：断流死票【保留在册】（death 率口径含死亡票=无幸存者偏差），仅按 birth
// 龄写时裁剪（TTL=65m ≥ newborn 1h 窗 60m + 余量；FIFO 写时裁剪 O(1) 摊销）。
let _marketFeedEnabled = false;
let _marketRegime = null;
// ── 名单因子（回迁批 3.3；母版 smartBotCount/sniperHolderShare 口径）──
// 两份名单=模块级单例（跨 FA 实例共享，prune 不清，引擎 stop 不清——同进程下一实验直接复用；
// 名单是挖掘管线的静态产物，运行中不重载，182 更新名单后重启生效，与母版同款）。
// null 语义方向相反（设计意图，勿"统一"）：
//   _smartBotWallets=null → smartBotCount 恒 0（fail-open 观察：无名单≠无 bot，不拦交易）；
//   _sniperWallets=null  → sniperHolderShare 恒 null（fail-closed：null 过 ConditionEvaluator 恒
//     false=引用键的门不放行——进买腿门的键证据不足必须关，与 smartBot 方向相反）。
let _smartBotWallets = null;
let _smartBotLoadPromise = null;   // 在途去重（并发调用复用同一 promise）
let _sniperWallets = null;
let _sniperLoadPromise = null;
// ── 跟单簇名单（2026-10-16 FLY 案用户正式方案）──
// 来源=config/rosters/copy-wallet-roster.json（scripts/scan-copy-trade-clusters.cjs 离线
// 扫描产物，182 重跑 --commit → git push → 重启进程生效——静态快照语义与 sniper 名单同款）。
// 读文件非 DB：名单与代码同仓库同部署（182 pull 即得，杜绝手动同步），零 RLS 坑。
// null 语义 fail-closed（对齐 _sniperWallets 方向）：maxCopyWalletHolderCircPct 恒 null →
// ConditionEvaluator 恒 false = 引用键的门不放行（名单缺失=证据不足必须拦，宁可错过）。
// 空 Set=有证据零值 0（名单在但无命中钱包=放行）。
let _copyWallets = null;
let _copyLoadPromise = null;
// ── GMGN 画像钱包集合（2026-11-27 T240 做市臂「散户包场保护」原料）──
// 来源=config/rosters/gmgn-profiled-wallets.json（gmgn_wallet_profiles 表全量地址快照，
// 182 上 scripts/tmp-build-gmgn-roster.cjs 生成后 commit；静态快照更新须重启进程）。
// fail-open 同 famous：文件缺失 → 空 Set → 因子恒 0（保护门全开=未启用零影响）；
// schema 不符（wallets 非数组）才抛错。⚠回测前视声明：快照是「现在」的 30d 画像库，
// 历史窗口回测引用有前视面——与 copy/famous/smart 名单「启动加载当前态」同款已接受
// 近似；实盘无此问题。
let _gmgnProfiledWallets = null;
let _gmgnProfiledLoadPromise = null;
// ── 极著名钱包子集（2026-10-18 币安人生案用户点名）──
// 来源=config/rosters/famous-copy-wallets.json（用户裁定集合，独立文件——scan
// --commit 重写主名单不影响它）。famousCopyWalletCircPct 因子原料：被跟单特别
// 重的钱包（跟单大军放大实际控盘度），单独更紧的门（<15）。null 语义 fail-open
// （刻意与主名单 fail-closed 相反）：文件缺失/空集合 → 因子恒 null → 条件串
// IS NULL 臂放行——famous 是收紧门不是防线，未启用=零影响（存量 bit 一致）；
// 非空集合 → 0 起（有证据零值，与主名单同款）。
let _famousCopyWallets = null;
let _famousCopyLoadPromise = null;

// ── T221 famous 跟单拥挤键常量（0x2a05 案，见 _noteFollowCrowd）──
// 跟单窗=2s 闭窗（「famous 买入后 1-2 个 slot」）；锚数量界=16（无时间闭合，
// 见写点注释——数量界只影响最旧锚的闭合时机，不影响已并入 max 的单调性）
const FOLLOW_WIN_MS = 2000;
const FOLLOW_ANCHOR_MAX = 16;

// ── 臭名昭著钱包集合（T222 2026-11-23 用户点名「BSC 链上真的用户看到就想躲的
//   钱包」首个=bf00 大割——0xbf004bff…ced4903）──
// 来源=config/rosters/notorious-wallets.json（用户维护的特殊集合，先只放一个）。
// notoriousWalletCircPct 因子原料：集合钱包**合计**正净持仓 ÷ 流通 ×100
// （「总流通持仓占比」=合计口径非单钱包 max——集合是「一个团伙印象」的整体）。
// 0 语义（2026-10-22 用户裁定去 NULL 同款）：文件缺失/空集合/无命中 → 0 放行。
let _notoriousWallets = null;
let _notoriousLoadPromise = null;
// ── 聪明钱名单（T183 2026-11-18 bt-v150 0x2f17 案用户立法「卖出过滤除 famous 外
// 也把聪明钱买入放进去」）──
// 来源=config/rosters/smartmoney-accum.json（GMGN /v1/user/smartmoney 流快照 union
// 累积，scripts/gmgn-kol/tmp-smartmoney-accumulate.cjs 182 持续采集；signals 页
// 🧠聪明钱标记 /api/rosters/smart-money-wallets 同源单一真相）。sources.smartmoney
// 键集（sources.kol 是对照流计数刻意不进——KOL 载体=famous roster 防双语义）。
// ⚠data/ 不进 git：实验进程所在机须有该文件（182 同机天然在；缺席=空 Set fail-open
// ——smartHold 恒放行不锁死卖出，与 web 端点 file_missing 同款语义）。静态快照
// 语义（进程启动加载一次，累积器更新须重启实验进程，famous roster 同款）。
let _smartMoneyWallets = null;
/** T318 smart 持仓峰值表：每个 smart 钱包未压实的尾部事件保留数（尾部到达它的 2 倍时把最旧的压实进 base） */
const SMART_POS_KEEP_EVTS = 128;
/** T320 famous 行为分组（2026-12-15 用户「先在 famous 名单中加入备注，然后完成各个类型 famous 命中的因子」）：
 *  roster behavior 段（钱包 → 分组 id；分组定义 behaviorTaxonomy，生成脚本 scripts/famous-quality-study/13-build-behavior-roster.cjs）
 *  的四组 id（因子键名里的 <Scalper|Swing|Holder|Partial>）与中文名；unknown = 样本不足，不进任何分组因子 */
const FAMOUS_BEHAVIOR_GROUPS = Object.freeze(['scalper', 'swing', 'holder', 'partial']);
const FAMOUS_BEHAVIOR_LABELS = Object.freeze({ scalper: '极短收割', swing: '中短波段', holder: '长持', partial: '快进不清仓', unknown: '样本不足' });
const FAMOUS_GRP_ZERO = Object.freeze({ buyN: 0, buyBnb: 0, hold: 0, since: null });   // 未启用 / 该组无人买过
let _famousBehaviorGroups = null;      // null=未加载；Map(小写钱包 → 分组 id)；空 Map=名单无 behavior 段=未启用
let _famousBehaviorLoadPromise = null;
let _machineWallets = null;
let _machineWalletsLoadPromise = null;   // T228k 机器钱包名单（config/rosters/machine-wallets.json 静态快照；T345 v2 = gmgn_wallet_profiles tags={arbitrager,sandwich_bot} 1558 址，见 loadMachineWallets）
let _smartMoneyLoadPromise = null;
// ── sybil 大簇钱包并集（2026-10-20 乌龟案用户裁定；簇合计口径）──
// 来源=config/rosters/sybil-clusters.json（scripts/build-sybil-clusters.cjs 从
// copy-trade-pairs 缓存建「强边连通分量 size>=3」，182 --commit 生成；独立文件，
// 重扫主名单/重跑 scan 不影响它）。sybilClusterHolderCircPct 因子原料 = **簇内钱包
// 合计**净持仓 ÷ 流通 ×100——补主名单「单钱包最大」口径盲区：多钱包 sybil 簇把仓位
// 分到四五个地址后单钱包过不了 20/15 门，但合计可达 40-70%（乌龟案四钱包 fire 时
// 38.9%，c3 口径 72.9%）。
// null 语义 fail-open（与 famous 同向、与主名单 fail-closed 相反）：文件缺失/空集合
// → 因子恒 null → 条件串 IS NULL 臂放行（新门未启用=存量零影响）；非空 → 0 起
// （有证据零值，簇钱包在场但那票没持仓=0）。
let _sybilClusterWallets = null;
let _sybilClusterLoadPromise = null;
// ── 做市/作弊团队黑名单（T179 2026-11-18 bt-v147 瞬时V案用户裁定「作弊钱包名单
//    迟早要做……找出它们来，加入到黑名单然后控住」）──
// 来源=config/rosters/cheat-crew-wallets.json（用户裁定集合，独立文件）。cheatCrewBuyBnb
// 因子原料：名单钱包在本 token 的累计买入（K 组 _buyerVolume 读时扫——famous/sybil
// 同款零写点，回放/defer 天然安全）。案源=「砸盘砸到底→无时间间隔→立即拉起」流水线
// 团队（拉升三件套跨票金额逐笔复现，40 票足迹我们 -0.42 vs 其余 +2.00）；只收 pull
// 角色（openers/churn/跟单生态刻意不收——openers-only 面净正含大赢家、churn-only 面为正）。
// 0 语义（famous 去 NULL 同款方向）：文件缺失/空集合/无命中 → 恒 0 → 条件串
// `cheatCrewBuyBnb == 0` 裸比较放行（未启用=零影响）；非空集合有命中 → >0 拒。
// 名单随仓库部署，增删由用户裁定（钱包数周轮换，维护=182 pair 缓存定期扩簇，先例
// roster v10 苏琳镜像址案）。
let _cheatCrewWallets = null;
let _cheatCrewLoadPromise = null;
// ── TPA 持仓因子回填缓存（回迁批 4；母版 :56-70 同款装置）──
// ── 叙事触发模型因子缓存（2026-10-17 买腿重构 C84）──
// 新链路腿（带 narrativeTriggerCondition）：引擎按触发条件（因子表达式，如
// `buyVolumeBnb >= 0.5 OR narrativeRetryDue == 1`）发起/重试叙事分析，
// NarrativeDirectCaller.getRating 返回后经 setNarrativeFactors 回填，buildFactorMap
// 无条件注入 narrativeRating/narrativeRounds/narrativeRetryDue——单一买条件里的
// `narrativeRating == 2 OR == 3` 对 null（未完成）/1（low）/9（失败超时归一
// + C269 背景信息严重不足无法理解，叙事侧三域 unrated）恒 false =「分析未完成
// 或不通过或不参与信号生成」由条件表达式天然保证（9 不拉黑不补轮，与 low 刻意分开）。
// 模块级单例（web 裸 FA 不回填 → rating 恒 null fail-closed；引擎 stop 逐 token 清）。★retryDue 的 now 由 buildFactorMap
// 入参传入（FA 周期判定禁 Date.now 红线）。
let _narrativeFactorOverrides = null;
// C162 零语料臂（corpusEmpty）节奏键：间隔 10s/上限 10 轮=100s 窗（2026-10-25
// 感染者案用户裁定收紧：60s 固定节奏下宣告推 33s 到位仍要等满 60s，抢跑票买点
// 白丢 ~40s；原 60s×8=8 分钟窗的「宣告推晚 4min」形状不再覆盖，翻正机会收窄）；
// 与 accountOnly 臂（10s×3）互斥分流，实验级 fourmemeWs.narrativeRetry.noCorpus* 可覆盖
const _NARRATIVE_FACTOR_DEFAULTS = { intervalMs: 10000, maxAnalyses: 3, noCorpusIntervalMs: 10000, noCorpusMaxAnalyses: 10 };
let _narrativeFactorConfig = { ..._NARRATIVE_FACTOR_DEFAULTS };
// C166 账号信息复检注入（引擎 AccountHealthMonitor 回填；_narrativeFactorOverrides
// 同款模块级单例——无回填恒 null → 卖臂条件 `issuerAccountState == 'deleted'` 恒
// false = fail-closed 不误卖；引擎 stop 逐 token 清）
let _accountHealthOverrides = null;
// T116 GMGN 进场验证注入（引擎 GmgnEntryCheckService 持仓检查点回填；母版=
// _accountHealthOverrides 同款模块级单例——无回填恒 null/0 → 卖臂条件
// `gmgnEntryChecked == 1 AND gmgnEntryPresent == 0` 恒 false = fail-open 不误卖；
// 引擎 stop/清仓/再买入重置清）
let _gmgnEntryOverrides = null;
// G1 作弊盘检测分级注入（2026-11-01 用户裁定升级为买门；引擎 _cheatGateEvaluate
// 单写者，_narrativeFactorOverrides 同款模块级单例——无回填恒 null/0 → 纯观测键
// 不进条件串（分级行为走引擎硬门）；引擎 stop 逐 token 清）
let _cheatFactorOverrides = null;
// CD381 almost_launch 重检锚（per token：自上次作弊门链评估以来 currentVsLaunchPct
// 轨迹最小值；引擎门链评估点 markCheatGateEvaluated 重锚，stop 逐 token 清）。
// 配套因子 priceBackToAlmostLaunch：min ≤ ALMOST_LAUNCH_PCT → 1（价格回到过
// almost_launch=无论上次结果如何须重检，cheat 拉黑可翻案）；无锚（未检测过）
// → null fail-closed（裸比较恒 false 不触发重检）
let _cheatGatePriceAnchor = null;
// T143 因子购买前检查门投影（FP1，per token 最近一次纯代码门判定 blocked/reason；
// **独立通道**——不共用 _cheatFactorOverrides（cheat 门 _projectCheatFactors 整包
// set 会覆盖因子键）；引擎 stop 逐 token 清（clearFactorPreBuyFactors））
let _factorPreBuyOverrides = null;
// almost_launch 价格级别定义（用户裁定 2026-11-09 由 20 收紧至 10：「黄金点位的
// 意义在于：代币已经基本再次归零了……20% 代入了太多正常的波动」）——
// 定义非调参，改=改口径须同步 BP 题面 price_level 分界与 CD/BP 两侧 reset 判据
const ALMOST_LAUNCH_PCT = 10;
// sniper 判据：wallets.token_count ≥ 此值（母版 wallet-scorer ZR_SNIPER_TOKENCOUNT_THR=300 的
// BSC 重校——four.meme 历史短参与基数小，计划批 3.3 裁定 50 待校准。定义非调参，改=改口径）。
// token_count 写入方=mine-smart-wallets.cjs --apply（入榜钱包 rawTotalRun）。⚠口径边界：当前
// 名单 ⊆ 挖掘入榜钱包（非全史画像），全量 rawTotal 画像源待后续离线管线；fail-closed 方向下
// 名单偏小=门更保守，安全侧。
const SNIPER_TOKEN_COUNT_THR = 50;
// T244 burst 波静默阈（ms）：相邻 tick 间隔 ≥ 此值 = 一段沉寂，苏醒第一笔开新波。与
// cheat-snapshot burst 族同线（BURST_STALL_GAP_SEC=30 / CD422）；刻意独立于 quiet 族
// 的 factorParams.quietThresholdMs（缺省 60000，T225 独舞腿/类型消费——不为 burst 调低）
const BURST_STALL_GAP_MS = 30000;
// T392 长断档结束时刻记录线：相邻有效 tick 间隔 ≥300s（与 T280c maxTickGapSec / high_hold_long_gap 同线）
// ——记录「最近一次长断档结束（恢复第一笔 tick）的 ts」供恢复期豁免键 secSinceLastLongTickGap 现算。
const LONG_TICK_GAP_RECORD_MIN_SEC = 300;
// T405（FP134/PT266）高点站住臂·交易途中 90 秒空窗门原料：空窗前累计交易 ≤20 笔属前期薄盘豁免，
// 只统计「空窗开始前累计交易 >20 笔」的相邻有效 tick 间隔；恢复首笔 tick 进入时 state.tradeCount
// 已在 processTick 顶部自增（含当前笔），故空窗前累计笔数 = state.tradeCount - 1。
const TICK_GAP_AFTER_EARLY_TRADES = 20;
// T395 近期单块急拉门（做市买点帧门 mm_recent_block_rise）近窗：只统计买点前 30s 内已结算块的最大单块涨幅 %
// （相邻可靠价块收盘对涨幅；与 maxBlockDropPct 同结算点同口径；W=30s——t384 五窗 late_pit 静态 20~40s 均负）
const BLOCK_RISE_RECENT_WINDOW_MS = 30000;
// 窗口常量（定义非调参——改=改口径，须同步 _test_market_regime.cjs；cohort 三参数在
// FACTOR_PARAM_DEFAULTS，可经 factorParams 覆盖）：
const MARKET_NEWBORN_WIN_MS = 60 * 60 * 1000;      // marketNewbornCount1h：trailing 60m 出生数
const MARKET_REGISTRY_TTL_MS = 65 * 60 * 1000;     // registry 出生龄上限（≥ newborn 窗 + 余量）
const MARKET_ROCKET_REL_PCT = 100;                 // marketRocketRate30m：峰值相对首可靠价 ≥ +100% 记火箭
const MARKET_DEATH_IDLE_MS = 540 * 1000;           // marketDeathRate30m：now−lastTs ≥ 540s 记断流死（母版 180s；BSC 出块 3s 节奏 ×3）
const MARKET_FLOW_RING_LEN = 11;                   // marketFlowBsRatio10m：分钟环长（10m 窗 + 当前分钟）
const MARKET_FLOW_MIN_SELL_BNB = 1;                // 流向比 Σsell < 1 BNB → null fail-closed（母版 5 SOL，同名义档）
const MARKET_NEWBORN_MAX_AGE_MS = 40 * 60 * 1000;  // 出生注册门：首 tick 距 birth > 此值不入册（老票）
// T340 市场总体活跃度因子（观察版）：10m 分钟环同时累积全市场成交额/笔数/参与钱包
// （buy/sell 分列；钱包集合按分钟桶存 Map<wallet, mask:1买|2卖>，快照跨桶并集去重）。
// 钱包写入口径两阶段：直推/回测=价格段（deferWallet false）；实时 defer=wallet 段
// （applyWalletTick，真实 sender 定值后）恰计一次——价格段 defer 时 sender 为空回退
// trader=路由地址，不得计入钱包参与度。流量/笔数恒在价格段（每 tick 恰一次）。


// ── 回测/实时买触发评估因子子集构建键组（2026-12-15 回测提速第二批）──
// BacktestEngine 去抖 fire 时只构建买腿 condition 引用的因子键（neededKeys），
// 跳过仅卖腿/门层/观察消费的昂贵计算；触发后再补建完整因子表供门层/信号使用。
const _MARKET_SNAPSHOT_FACTOR_KEYS = [
    'marketNewbornCount1h', 'marketRocketRate30m', 'marketYoungMeanRet30m',
    'marketDeathRate30m', 'marketFlowBsRatio10m',
    'marketBuyBnb10m', 'marketSellBnb10m', 'marketTotalBnb10m', 'marketTradeCount10m',
    'marketActiveWallets10m', 'marketActiveBuyers10m', 'marketActiveSellers10m',
    'marketAvgTradeBnb10m', 'marketBnbPerWallet10m',
];
const _SCAN_RECENT_FACTOR_KEYS = ['crashSpeedPctPerSec', 'risePct5m', 'riseVel5m'];
const _TINY_BUY_CROWD_FACTOR_KEYS = ['buyCount60s', 'tinyBuySharePct60s'];
const _FLEX_FALL_FACTOR_KEYS = [
    'fallLegSecFlex', 'fallLegDepthPctFlex', 'fallLegSecFlexAfterEntry', 'fallLegDepthPctFlexAfterEntry',
];
const _NET_BUY_WIN_FACTOR_KEYS = [
    'tradesNetBuyRatioShortWin', 'tradesNetBuyShortWinBnb', 'tradesNetBuyRatioLongWin',
];
const _BUNDLE_CLUSTER_FACTOR_KEYS = [
    'bundleClusterSize', 'bundleClusterSharePct', 'bundleClusterAmountRatio',
    'bundleClusterEvenGap', 'bundleClusterSameTrader', 'maxBlockBuyCircPct',
    'bundleClusterHoldCircPct', 'top2BundleClusterHoldCircPct',
    'top3BundleClusterHoldCircPct', 'evenClusterHoldCircPct',
    'evenClusterWallets', 'evenClusterGroups',
];
const _BUNDLE_CLUSTER_ZERO = Object.freeze({
    bundleClusterSize: 0, bundleClusterSharePct: 0, bundleClusterAmountRatio: 0,
    bundleClusterEvenGap: 0, bundleClusterSameTrader: 0, maxBlockBuyCircPct: 0,
    bundleClusterHoldCircPct: 0, top2BundleClusterHoldCircPct: 0,
    top3BundleClusterHoldCircPct: 0, evenClusterHoldCircPct: 0,
    evenClusterWallets: 0, evenClusterGroups: 0,
});
const _BUNDLED_AVG_FACTOR_KEYS = ['bundledAvgTradeBnb300', 'bundledEffBuyers300'];
const _LAUNCH_BUNDLE_FACTOR_KEYS = [
    'launchBundleClusterSize', 'launchBundleClusterSharePct', 'launchEqualClusterWallets',
    'launchEqualClusterBnb', 'launchFirstBlockWallets', 'launchFirstWaveWallets',
    'launchBigBuyBnb', 'launchSellBundleClusterSize', 'launchBuyBundleWaves',
    'launchBuyBundleDominancePct', 'launchBundleWaveMinWallets', 'launchBundleWaveMaxBnb',
    'launchBundleWaveMaxWalletBnb', 'launchFirstSecondBuyBnb',
    'launchPostFirstSecondMaxWalletBuyBnb',
];
const _LAUNCH_BUNDLE_ZERO = Object.freeze({
    launchBundleClusterSize: 0, launchBundleClusterSharePct: 0, launchEqualClusterWallets: 0,
    launchEqualClusterBnb: 0, launchFirstBlockWallets: 0, launchFirstWaveWallets: 0,
    launchBigBuyBnb: 0, launchSellBundleClusterSize: 0, launchBuyBundleWaves: 0,
    launchBuyBundleDominancePct: 0, launchBundleWaveMinWallets: 0, launchBundleWaveMaxBnb: 0,
    launchBundleWaveMaxWalletBnb: 0, launchFirstSecondBuyBnb: 0,
    launchPostFirstSecondMaxWalletBuyBnb: 0,
});
const _SWEEP_BLOCK_FACTOR_KEYS = ['maxBlockBuyWallets', 'postSweepMedBlockBuyBnb'];
const _BIG_HOLDER_FACTOR_KEYS = ['bigHolderPresent', 'bigHolderTotal', 'bigHolderShare'];
const _COUNTERPARTY_FACTOR_KEYS = ['counterpartyOverlapRate', 'counterpartyOverlapVolume'];
const _RSI_FACTOR_KEYS = ['rsi14Sec', 'rsi9Bar5mRt'];
const _FAMOUS_GROUP_FACTOR_KEYS = [
    'famousScalperBuyN', 'famousScalperBuyBnb', 'famousScalperHoldSharePct', 'famousScalperSinceBuySec',
    'famousSwingBuyN', 'famousSwingBuyBnb', 'famousSwingHoldSharePct', 'famousSwingSinceBuySec',
    'famousHolderBuyN', 'famousHolderBuyBnb', 'famousHolderHoldSharePct', 'famousHolderSinceBuySec',
    'famousPartialBuyN', 'famousPartialBuyBnb', 'famousPartialHoldSharePct', 'famousPartialSinceBuySec',
];
const _SYBIL_FACTOR_KEYS = ['sybilClusterHolderCircPct', 'holdersExSybil', 'buyVolumeBnbExSybil'];
const _TREND_FACTOR_KEYS = [
    'trendDataPoints', 'trendTotalReturn', 'trendRiseRatio', 'trendCV',
    'trendRecentDownCount', 'trendRecentDownRatio', 'trendConsecutiveDowns',
    'trendDrawdownFromWindowHigh', 'trendPriceUp', 'trendMedianUp', 'trendSlope', 'trendStrengthScore',
];
const _HOLDER_TREND_FACTOR_KEYS = [
    'holderTrendDataPoints', 'holderTrendGrowthRatio', 'holderTrendRiseRatio', 'holderTrendCV',
    'holderTrendRecentDecreaseCount', 'holderTrendRecentDecreaseRatio',
    'holderTrendConsecutiveDecreases', 'holderTrendHolderCountUp', 'holderTrendMedianUp',
    'holderTrendSlope', 'holderTrendStrengthScore', 'holderTrendDataPointsExSniper',
    'holderTrendSlopeExSniper', 'holderTrendRecent4RiseCount',
];
// T404（2026-12-19 用户「绝对回撤≥3 ∧ 最大单块回升≥5 ∧ 回撤≤3块 ∧ 拉回≤4块（≤2s），再结合最近 4 块净不增长，立两个门」）：
// 全史块级持有者快照因子（独立于 8 块窗 holderTrend 系列，不改变 holderTrend 契约）：
//   - holderRecent4BlockNetChange：最近 4 个有成交块净变化 c[-1]-c[-5]（不足 5 个块点=null fail-open）
//   - holderFastDrawdownHit：存在 running-peak 峰→首次收回前高的回撤 episode 同时满足
//       绝对回撤≥3 ∧ 回撤≤3 真实区块 ∧ 拉回≤4 真实区块且≤2000ms ∧ 谷底→收回窗口内最大单块回升≥5；
//       块点<2=null、否则 0/1（空值 fail-open）
//   - holderFastDrawdown* 五键：速度过关 episode 的读数（命中态取满足全条件中绝对回撤最大者；无命中取速度过关中绝对回撤最大者；无候选=null）
const HOLDER_HISTORY_FACTOR_KEYS = [
    'holderRecent4BlockNetChange',
    'holderFastDrawdownHit',
    'holderFastDrawdownAbs',
    'holderFastDrawdownDropBlocks',
    'holderFastDrawdownRecoveryBlocks',
    'holderFastDrawdownRecoveryMs',
    'holderFastDrawdownReboundJump',
];
const HOLDER_HISTORY_RECENT_BLOCKS = 4;
const HOLDER_FAST_DRAWDOWN_MIN_ABS = 3;
const HOLDER_FAST_DRAWDOWN_MAX_DROP_BLOCKS = 3;
const HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_BLOCKS = 4;
const HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_MS = 2000;
const HOLDER_FAST_DRAWDOWN_MIN_REBOUND_JUMP = 5;
const _TREND_COG_FACTOR_KEYS = [
    'riseLegSec', 'surgeStartSec', 'riseLegAmplPct', 'riseConcentrationPct',
    'riseConcentrationEndPct', 'launchPullbackN', 'launchMaxPullbackPct',
    'riseLegStartVsFirstPct', 'riseLegTailJumpSharePct', 'swingDirSwitchN', 'tradedBlkConcPct',
    'fallLegSec', 'fallLegDepthPct', 'fallLegSecAfterEntry', 'fallLegDepthPctAfterEntry',
    'fallLegMaxDrop3sPct', 'legMaxGapSec', 'legGapRatioPct', 'legPreGapBuyBnb',
    'legPostGapBuyBnb', 'legPrePostBuyRatioPct',
];

// ── 回测提速第三批：去抖 fire 低成本预筛因子键组（2026-12-15）──
// 去抖 fire 先只用这组「直接读 per-token 标量状态」的便宜键构建因子表，配合
// ConditionEvaluator.evaluateTri（三值逻辑：known=false 的键→UNKNOWN，AND/OR 短路）
// 判断是否可能触发任一生效买腿；全部腿都确定 false 时跳过触发子集构建。
// 只收标量直接可读键（不含活动环/趋势扫描/钱包循环/启动簇/扫块统计等昂贵 helper）。
const _WINDOW_FLOOR_FACTOR_KEYS = [
    'minMcap180s', 'minCurVs180sPct', 'minMcap300s', 'minCurVs300sPct',
    'relTrades180s', 'relTrades60s', 'priceVsMean180Pct',
];
const _ACTIVITY_FACTOR_KEYS = [
    'actBuyBnb', 'actSellBnb', 'actNetBnb', 'actTotalBnb', 'actTotalBnb15s',
    'actTotalBnb30s', 'actTotalBnb60s', 'actTotalBnb60Ex15', 'actTotalBnb90s',
    'actTotalBnb90Ex60', 'actTotalBnb60Ex15Buy', 'actTotalBnb90Ex60Buy',
    'splitBuyBnb90', 'splitBuyWallets90', 'splitBuySharePct90', 'actTotalBnb300s',
    'anchorTickIsBuy', 'anchor15sMaxBuyBnb', 'buyTickBnb', 'actTrades', 'actTraders',
    'actBuyers', 'actSellers', 'actNewTraders', 'actTradersPerBnb',
    'actNewTradersRatio', 'actAvgTradeBnb', 'actTradesPerSec', 'actTradesPerSec30s',
    // T358 做市买点帧门 mm_tail_quiet 载体：最近 4/6 秒买单额（活动环纯读；窗 [now-W, ∞) 无上界同 act 族）
    'tailBuyBnb4s', 'tailBuyBnb6s',
];
const _ACTIVITY_FACTOR_EMPTY = Object.freeze({
    actBuyBnb: 0, actSellBnb: 0, actNetBnb: 0, actTotalBnb: 0, actTotalBnb15s: 0,
    actTotalBnb30s: 0, actTotalBnb60s: 0, actTotalBnb60Ex15: 0, actTotalBnb90s: 0,
    actTotalBnb90Ex60: 0, actTotalBnb60Ex15Buy: 0, actTotalBnb90Ex60Buy: 0,
    splitBuyBnb90: 0, splitBuyWallets90: 0, splitBuySharePct90: null, actTotalBnb300s: 0,
    anchorTickIsBuy: 0, anchor15sMaxBuyBnb: 0, buyTickBnb: null, actTrades: 0, actTraders: 0,
    actBuyers: 0, actSellers: 0, actNewTraders: 0, actTradersPerBnb: null,
    actNewTradersRatio: null, actAvgTradeBnb: null, actTradesPerSec: 0, actTradesPerSec30s: 0,
    tailBuyBnb4s: 0, tailBuyBnb6s: 0,
});
// T447（P-20261221-1208-early-pullback-hold-refined）early_pullback_hold_refined 新 pointType 五新键：
// 价格段（postPeakLowAgeSec / reboundFromPostPeakLowPct / maxDrawdownFromPeakPct / upLegNetBnb）+ wallet 段
// （waveBuyerStillLongPct）；第六键 buyTickBnb 归活动环族（_ACTIVITY_FACTOR_KEYS）。
// 可靠价定义统一=acceptPrice(±1000×最近中位) ∧ bnb>=minPriceUpdateBnb(0.002) ∧ !chainLate ∧ !price_outlier；
// 数据面（upLegNetBnb/waveBuyerStillLongPct）=非尘 bnb>=0.001 ∧ price>0 ∧ !price_outlier 行（含非可靠价行）。
const EPR_DUST_BNB = 0.001;
const EPR_WAVE_WINDOW_MS = 180000;
const _EARLY_PULLBACK_HOLD_FACTOR_KEYS = [
    'postPeakLowAgeSec', 'reboundFromPostPeakLowPct', 'maxDrawdownFromPeakPct',
    'upLegNetBnb', 'waveBuyerStillLongPct',
];
const _EARLY_PULLBACK_HOLD_EMPTY = Object.freeze({
    postPeakLowAgeSec: null, reboundFromPostPeakLowPct: null, maxDrawdownFromPeakPct: null,
    upLegNetBnb: null, waveBuyerStillLongPct: null,
});
// P-20261222-0625-sellpoint-buy（mm_early_sellpoint_block）当前块四键：
// curBlockChgPct / curBlockTotalBnb / curBlockSellSharePct（price 段状态 _blkCur/_prevClosedBlkClose 读点）
// + curBlockSellBundleDump（读点复合：_blkCur.bn 引用 + wallet 段 _entrySmallSellBlocks.perW/_walletFirstBuyBlock）。
const _CUR_BLOCK_FACTOR_KEYS = [
    'curBlockChgPct', 'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockSellBundleDump', 'curBlockBuyBnb',
];
// P-20261222-0625-sellpoint-buy Round0e 新四键：
//   peakMcapBnb（price 段纯读 _relHighestPriceBnb*totalSupply）；
//   prevBlockSellSharePct/prevBlockChgPct/sellStreakBlocks（price 段块 rollover 结算状态）。
const _SELLPOINT_BLOCK_EXTRA_KEYS = [
    'peakMcapBnb', 'prevBlockSellSharePct', 'prevBlockChgPct', 'sellStreakBlocks',
];
const _CIRC_DEN_FACTOR_KEYS = [
    'top1HolderCircPct', 'top2HolderCircPct',
    'maxCopyWalletHolderCircPct', 'notoriousWalletCircPct', 'notoriousWalletSupplyPct',
    'famousCopyWalletCircPct', 'famousCopyWalletSupplyPct',
    'famousHoldSharePct', 'smartCopyWalletCircPct',
    'sybilClusterHolderCircPct',
    ..._BUNDLE_CLUSTER_FACTOR_KEYS,
    ..._FAMOUS_GROUP_FACTOR_KEYS,
];
// P-20261223-0927-mm-early-organic-absorption：新 FA 形状记忆键 secSinceOrganicShape 依赖的
// organic 14 子句 12 个唯一既有键（mm_early_organic_momentum 判据 = MM_EARLY_ORGANIC_MOMENTUM_CONDITION）。
// 子集/cheap 快路径必须在同一「有效键集」（neededKeys ∪ 本清单）上驱动 need / needAny / helper 入参——
// 其中 actTotalBnb 与 launchBundleClusterSharePct 不在 _TRIGGER_CHEAP_KEY_LIST，漏物化会让 organicMatched
// 恒 false / latch 不推进。单测 _test_organic_shape_memory H/I 逐键 Object.is 对拍锁。
const _ORGANIC_SHAPE_DEPENDENCY_KEYS = [
    'tokenAgeSec', 'actTotalBnb', 'tradesPerSecSinceLaunch', 'blockGapLe1Pct16',
    'bundle2WalletBnbSharePct', 'firstBlockBuySupplyPct', 'launchBundleClusterSharePct',
    'currentVsLaunchPct', 'tradedBlkCount', 'minMaxBlockSpan', 'gmgnRouterBuySharePct', 'riseSpeed',
];
const _TRIGGER_CHEAP_KEY_LIST = [
    'platform', 'age', 'tokenAgeSec', 'sinceFirstTradeSec', 'earlyReturn', 'riseSpeed',
    'currentPrice', 'currentPriceBnb', 'firstPrice', 'firstPriceBnb', 'highestPrice',
    'drawdownFromHighest', 'marketCap', 'mcapFromPeakPct', 'athVsLaunchPct', 'athVsFloorPct',
    'holders', 'holdersExDust', 'tradeCount', 'buyCount', 'sellCount', 'uniqueTraderCount',
    'buyVolumeBnb', 'lifetimeBuyVolumeBnb', 'lifetimeTradeVolumeBnb', 'sinceLaunchTrades',
    'tradesPerSecSinceLaunch', 'buyWallets', 'freshWalletHoldPct', 'tradesRouterPct',
    'gmgnRouterBuySharePct', 'txVolumeU24h', 'tvl',
    'boughtByPointType', 'lastExitKind', 'secSinceLastExit', 'rebought',
    'lastExitWeakZhuang', 'entryWeakZhuangShape', 'entryActTotalBnb30s',
    'bigBuyersCount', 'bigBuyersHeldDust',
    'quietSpanMs', 'quietSurgeBuyBnb', 'quietSurgeSellBnb', 'quietSurgeSec',
    'quietExitVsLaunchPct', 'quietExitBigBuyers', 'quietExitOthersBuyBnb',
    'quietExitTailBuyBnbEx', 'quietExitEndWithSell', 'quietExitLatchHoldPct',
    'blockGapLe1Pct16', 'blockGapLe1Pct64', 'bundleBlockDensityPct',
    'bundle2WalletBnbSharePct', 'maxBlockBuyBnb', 'top2BlockBuyBnb',
    'maxBlockDropPct', 'max5sRisePct', 'max10sDropPct', 'maxTickGapSec',
    'entryBundleBuyClusters', 'entryBundlePairGapSec',
    'firstBlockBuyShare', 'firstBlockBuySupplyPct',
    'firstBlockRiseFromLaunchPct', 'firstBlockBuyAmountSharePct',
    'famousLifetimeBuyBnb', 'famousLifetimeBuyN', 'famousParticipantWallets',
    'smartLifetimeBuyN', 'famousFollowSlotMaxWallets', 'famousEarlyBuySharePct',
    'famousBuySharePct', 'sinceLastFamousBigBuySec', 'devSelfBuySupplyPct',
    'launchMinVsFloorPct', 'launchConstVsPct', 'currentVsFloorPct', 'currentVsLaunchPct',
    'tradedBlkCount', 'tradedBlkChg5Pct', 'tradedBlkChg10Pct', 'tradedBlkChg20Pct',
    'minMaxBlockSpan',
    // T387 高市值坑位反弹四键（标量状态直读——便宜预筛可判确定 false）
    'dipActive', 'dipTriggerDropPct', 'dipPreHighMcap', 'dipReboundPct', 'shakeoutReclaim',
    // T447 early_pullback_hold_refined 六新键（标量直读；buyTickBnb 活动环同趟）
    'postPeakLowAgeSec', 'reboundFromPostPeakLowPct', 'maxDrawdownFromPeakPct',
    'upLegNetBnb', 'waveBuyerStillLongPct', 'buyTickBnb',
    // P-20261222-0625-sellpoint-buy 当前块键（_blkCur 标量直读 / dump 读点按当前块 wallet 行小扫；Round0f +curBlockBuyBnb）
    'curBlockChgPct', 'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockSellBundleDump', 'curBlockBuyBnb',
    // Round0d mm_early_sellpoint_famous 条件新引用键（T137 现有 wallet 段键，子集/预筛支持）
    'recentFamousSellBnb',
    // Round0e peakcap/absorption 条件新引用键（_relHighestPriceBnb 纯读 / rollover 块状态标量直读）
    'peakMcapBnb', 'prevBlockSellSharePct', 'prevBlockChgPct', 'sellStreakBlocks',
    // P-20261223-0927-mm-early-organic-absorption 形状记忆键（cheap 预筛请求本键时子集路径强制物化 12 有机依赖键）
    'secSinceOrganicShape',
    // P-20261223-0157-near-grad-mm：标量直读键（state.platform / poolInflowBnb 与 state.quoteToken），
    // 进 cheap 预筛让 P41 在 platform/进度/quote 盘维度即可确定 false 短路（actTotalBnb30s 属活动环
    // 扫描族刻意不进 cheap；P41 全触发键集已全部落在 _SUBSET_FAST_KEY_LIST → 子集快路径不回落完整构建）
    'graduationProgress', 'quoteToken',
];
const _TRIGGER_CHEAP_KEY_SET = new Set(_TRIGGER_CHEAP_KEY_LIST);

// ── 回测提速第四批（2026-12-17）：买触发子集因子真正的「只造被引用键」快速路径 ──
// 旧 buildTriggerFactorMap(neededKeys) 走 _buildFactorMap 的完整 ~400 键对象字面量
// （未引用键全部求值/占位）：1.42M 次 cheap fire 每次仍分配 384 键大对象 + 多个无条件
// IIFE。此清单 = 当前主包全部买腿 condition 引用键（92）∪ TRIGGER_CHEAP_KEYS（86）∪
// 窗口地板组 7 键。neededKeys 全部落在此清单内时才走 _buildSubsetFactorMap（只计算并
// 返回被引用键，逐键值与 _buildFactorMap 完全一致，单测逐键 Object.is 对拍）；含清单外
// 键时显式回退原 _buildFactorMap({neededKeys})（慢路径，语义不变）。
const _SUBSET_FAST_KEY_LIST = [
    'actTotalBnb', 'actTotalBnb15s', 'actTotalBnb300s', 'actTotalBnb30s', 'actTotalBnb60Ex15',
    'actTotalBnb60Ex15Buy', 'actTotalBnb60s', 'actTotalBnb90Ex60Buy', 'actTotalBnb90s', 'age',
    'actTradesPerSec', 'actTradesPerSec30s', 'tradedBlkWin30s', 'tradedBlkWin60s',
    'anchor15sMaxBuyBnb', 'anchorTickIsBuy', 'athVsFloorPct', 'athVsLaunchPct', 'bigBuyersCount',
    'bigBuyersHeldDust', 'blockGapLe1Pct16', 'blockGapLe1Pct64', 'blockLiquidityCv', 'blockLiquidityMedBnb', 'boughtByPointType',
    'bundle2WalletBnbSharePct', 'bundle2WalletBnbShareWinPct', 'bundle2WalletBnbShareWin32Pct', 'bundleBlockDensityPct', 'buyCount', 'buyVolumeBnb', 'buyWallets',
    'cheatCrewBuyBnb', 'chg10Pct', 'chg30Pct', 'chg5Pct', 'currentPrice', 'currentPriceBnb',
    'currentVsFloorPct', 'currentVsLaunchPct', 'devHoldSupplyPct', 'devSelfBuySupplyPct',
    'drawdownFromHighest', 'earlyReturn', 'entryActTotalBnb30s', 'entryBundleBuyClusters',
    'entryBundlePairGapSec', 'entryWeakZhuangShape', 'fallLegSec', 'famousBuySharePct',
    'famousCopyWalletCircPct', 'famousEarlyBuySharePct', 'famousFollowSlotMaxWallets',
    'famousHoldSharePct', 'famousLifetimeBuyBnb', 'famousLifetimeBuyN', 'famousParticipantWallets',
    'firstBlockBuyAmountSharePct', 'firstBlockBuyShare', 'firstBlockBuySupplyPct',
    'firstBlockRiseFromLaunchPct', 'firstPrice', 'firstPriceBnb', 'freshWalletHoldPct',
    'gmgnRouterBuySharePct', 'highestPrice', 'holders', 'holdersExDust', 'lastExitKind',
    'lastExitWeakZhuang', 'launchBundleClusterSharePct', 'launchBundleClusterSize',
    'launchBuyBundleDominancePct', 'launchBuyBundleWaves', 'launchConstVsPct',
    'launchFirstBlockWallets', 'launchFirstWaveWallets', 'launchMinVsFloorPct',
    'launchSellBundleClusterSize', 'lifetimeBuyVolumeBnb', 'lifetimeTradeVolumeBnb', 'marketCap',
    'max10sDropPct', 'max5sRisePct', 'maxBlockBuyBnb', 'maxBlockBuyCircPct', 'maxBlockBuyWallets',
    'maxBlockDropPct', 'maxTickGapSec', 'mcapFromPeakPct', 'minCurVs180sPct', 'minCurVs300sPct',
    'minMaxBlockSpan', 'minMcap180s', 'minMcap300s', 'notoriousWalletCircPct', 'notoriousWalletSupplyPct', 'platform',
    'postSweepMedBlockBuyBnb', 'priceMa60SlopePct', 'priceVsMean180Pct', 'quietExitBigBuyers',
    'quietExitEndWithSell', 'quietExitLatchHoldPct', 'quietExitOthersBuyBnb', 'quietExitTailBuyBnbEx',
    'quietExitVsLaunchPct', 'quietSpanMs', 'quietSurgeBuyBnb', 'quietSurgeSec', 'quietSurgeSellBnb',
    'rebought', 'relTrades180s', 'relTrades60s', 'riseConcentrationPct', 'riseLegAmplPct',
    'riseLegSec', 'riseSpeed', 'secSinceLastExit', 'sellCount', 'sinceFirstTradeSec',
    'sinceLastFamousBigBuySec', 'sinceLaunchTrades', 'smartLifetimeBuyN', 'surgeStartSec',
    'tokenAgeSec', 'top1HolderSupplyPct', 'top2BlockBuyBnb', 'top2HolderCircPct', 'tradeCount',
    'tradedBlkChg10Pct', 'tradedBlkChg20Pct', 'tradedBlkChg5Pct', 'tradedBlkConcPct',
    'tradedBlkCount', 'tradesPerSecSinceLaunch', 'tradesRouterPct', 'tvl', 'txVolumeU24h',
    'uniqueTraderCount',
    'dipActive', 'dipTriggerDropPct', 'dipPreHighMcap', 'dipReboundPct', 'shakeoutReclaim',
    // T429 补齐：市场截面 14 键（_MARKET_SNAPSHOT_FACTOR_KEYS）——T416 P20 condition 引用
    // marketBnbPerWallet10m 但清单漏列导致主包买触发子集整体回落完整路径；子集路径按完整路径同式输出。
    'marketNewbornCount1h', 'marketRocketRate30m', 'marketYoungMeanRet30m',
    'marketDeathRate30m', 'marketFlowBsRatio10m',
    'marketBuyBnb10m', 'marketSellBnb10m', 'marketTotalBnb10m', 'marketTradeCount10m',
    'marketActiveWallets10m', 'marketActiveBuyers10m', 'marketActiveSellers10m',
    'marketAvgTradeBnb10m', 'marketBnbPerWallet10m',
    // T447 early_pullback_hold_refined 六新键（子集快路径同式输出）
    'postPeakLowAgeSec', 'reboundFromPostPeakLowPct', 'maxDrawdownFromPeakPct',
    'upLegNetBnb', 'waveBuyerStillLongPct', 'buyTickBnb',
    // P-20261222-0625-sellpoint-buy 当前块键（子集快路径同式输出；Round0f +curBlockBuyBnb）
    'curBlockChgPct', 'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockSellBundleDump', 'curBlockBuyBnb',
    // Round0d mm_early_sellpoint_famous 条件新引用键（子集快路径同式输出）
    'recentFamousSellBnb',
    // Round0e peakcap/absorption 条件新引用键（子集快路径同式输出）
    'peakMcapBnb', 'prevBlockSellSharePct', 'prevBlockChgPct', 'sellStreakBlocks',
    // P-20261223-0927-mm-early-organic-absorption 形状记忆键（子集快路径同式输出；12 有机依赖键已全在表内）
    'secSinceOrganicShape',
    // P-20261223-0157-near-grad-mm 新增键 quoteToken（子集快路径同式输出）
    'quoteToken',
    // P-20261223-0157-near-grad-mm 新增键 graduationProgress（子集快路径同式输出）
    'graduationProgress',
];
const _SUBSET_FAST_KEY_SET = new Set(_SUBSET_FAST_KEY_LIST);

// ── P-20261223-0927-mm-early-organic-absorption：新 FA 键 secSinceOrganicShape 谓词 ──
// organic 14 子句（mm_early_organic_momentum 形状条件 MM_EARLY_ORGANIC_MOMENTUM_CONDITION）全真判定；
// 任一侧 null/缺失/非有限 → 该子句 false（镜像 ConditionEvaluator：null 比较恒 false；禁止 JS 隐式 0 比较）。
// 14 子句 / 12 唯一键逐字：
//   tokenAgeSec >= 3 ∧ actTotalBnb >= 2.1 ∧ tradesPerSecSinceLaunch >= 1.5
//   ∧ blockGapLe1Pct16 >= 80 ∧ bundle2WalletBnbSharePct >= 60 ∧ firstBlockBuySupplyPct < 25
//   ∧ launchBundleClusterSharePct <= 40 ∧ currentVsLaunchPct >= 80 ∧ currentVsLaunchPct <= 300
//   ∧ tradedBlkCount >= 5 ∧ tradedBlkCount <= 70 ∧ minMaxBlockSpan >= 5
//   ∧ gmgnRouterBuySharePct <= 60 ∧ riseSpeed >= 450
function _finiteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
}
function _isOrganicShapeMatched(factors) {
    if (!factors) return false;
    const tokenAgeSec = factors.tokenAgeSec;
    if (!_finiteNum(tokenAgeSec) || !(tokenAgeSec >= 3)) return false;
    const actTotalBnb = factors.actTotalBnb;
    if (!_finiteNum(actTotalBnb) || !(actTotalBnb >= 2.1)) return false;
    const tradesPerSecSinceLaunch = factors.tradesPerSecSinceLaunch;
    if (!_finiteNum(tradesPerSecSinceLaunch) || !(tradesPerSecSinceLaunch >= 1.5)) return false;
    const blockGapLe1Pct16 = factors.blockGapLe1Pct16;
    if (!_finiteNum(blockGapLe1Pct16) || !(blockGapLe1Pct16 >= 80)) return false;
    const bundle2WalletBnbSharePct = factors.bundle2WalletBnbSharePct;
    if (!_finiteNum(bundle2WalletBnbSharePct) || !(bundle2WalletBnbSharePct >= 60)) return false;
    const firstBlockBuySupplyPct = factors.firstBlockBuySupplyPct;
    if (!_finiteNum(firstBlockBuySupplyPct) || !(firstBlockBuySupplyPct < 25)) return false;
    const launchBundleClusterSharePct = factors.launchBundleClusterSharePct;
    if (!_finiteNum(launchBundleClusterSharePct) || !(launchBundleClusterSharePct <= 40)) return false;
    const currentVsLaunchPct = factors.currentVsLaunchPct;
    if (!_finiteNum(currentVsLaunchPct) || !(currentVsLaunchPct >= 80) || !(currentVsLaunchPct <= 300)) return false;
    const tradedBlkCount = factors.tradedBlkCount;
    if (!_finiteNum(tradedBlkCount) || !(tradedBlkCount >= 5) || !(tradedBlkCount <= 70)) return false;
    const minMaxBlockSpan = factors.minMaxBlockSpan;
    if (!_finiteNum(minMaxBlockSpan) || !(minMaxBlockSpan >= 5)) return false;
    const gmgnRouterBuySharePct = factors.gmgnRouterBuySharePct;
    if (!_finiteNum(gmgnRouterBuySharePct) || !(gmgnRouterBuySharePct <= 60)) return false;
    const riseSpeed = factors.riseSpeed;
    if (!_finiteNum(riseSpeed) || !(riseSpeed >= 450)) return false;
    return true;
}

class FourMemeFactorAggregator extends EventEmitter {
    /**
     * @param {Object} config - 全局配置（读取 config.fourmemeWs 段）
     * @param {Object} logger
     */
    constructor(config = {}, logger = null) {
        super();
        this._config = (config.fourmemeWs || {});
        this._logger = logger;
        this._maxTrackedTokens = this._config.maxTrackedTokens || 300;

        // 回迁批 1 因子参数（默认值 ← config.factorParams 覆盖）
        this._fp = Object.assign({}, FACTOR_PARAM_DEFAULTS, this._config.factorParams || {});

        // T118/T233 断流足额门水位：阈值 factorParams.substantialTickBnb 自注入
        //   （缺省 0.01；引擎 stallClose.minTickBnb 旧调用 P1 期间后调覆盖，值相同）。
        //   仅 advance lastSubstantialTickAt 水位——lastTickAt 全量口径零变化，
        //   idleSecSinceLastTick/act* 滑窗等所有既有消费者不受影响
        this._substantialTickBnb = null;
        this.setSubstantialTickBnb(this._fp.substantialTickBnb);

        // T189 burst 承接冷盘 ring 开关（默认 false=零记录零开销）：引擎
        //   burstCooldown 段在场时注入 true——per-token 最近 60s wallet 终态行环
        //   （{ms,side,w,bnb}），承接视图检查点回溯计算（无累计状态，defer 乱序容忍）
        this._bcRingEnabled = false;

        // P2b 死重维护开关（2026-10-12 回测性能案）：默认 true = 存量零变化。
        //   maintainClassifierTracks=false → 跳过 OPB 专用维护（_clsTicks push/prune、
        //     _lastBigTickAt、_relHighestPriceUsd 快照、afterFirst9s 族）——OPB enabled=false
        //     时 start/扫描早退对 cls 字段零读，维护纯死重（BacktestEngine 结构性不嵌 OPB 恒关；
        //     Wss 引擎按 onlineProfile.enabled 判定）。★不在跳过清单：_relHighestPriceBnb/
        //     _relHighestAt（crashSpeed/OPB peakTime 核心因子原料）、
        //     uniqueTraders（因子键 uniqueTraderCount + classifier metrics 契约）
        //   （maintainTpaTracks 旗标已随 TPA 重构 2026-11-29 删除：_walletRoutedBuyBnb 恒维护
        //     ——FA 自身 gmgnUserPct 因子与 TPA 门 gmgnFilter 判定共用原料；_walletMaxNetTokens
        //     随 retention 机制整体删除）
        this._maintainCls = config.maintainClassifierTracks !== false;

        // 每票真实发行价 P₀ 忽略开关（回测 A/B 对比用）：true=恒回落平台常量，
        // 模拟「旧口径」——_perTokenLaunch 不看 launchPriceBnb、flap 惰性拟合不跑。
        this._ignoreLaunchPriceBnb = config.ignoreLaunchPriceBnb === true;
        // 2026-12-17 回测提速：flap 惰性 P₀ 拟合结果跨进程缓存（可选；BacktestEngine
        // 注入缓存文件路径；同窗口 A/B 两臂/重跑同票同输入直接命中，P₀ 逐位相同）。
        // 键=SHA1(版本串 + 首 35 笔输入逐值全精度字符串)；未配置路径=纯函数直算（单测/live 不变）。
        this._flapP0CachePath = config.flapP0CachePath || null;
        this._flapP0Cache = null;

        this._states = new Map(); // tokenAddress → state
        // 跨 prune 存活的实例级 Map（pruneStaleTokens 只删 this._states，单实例语义逐位不变；
        // 2026-12-04 由模块级迁入实例，消除同进程双 FA 实例注册同票时的数组引用/计数串扰）：
        // - _tradedBlockChainsByToken / _tradedBlockCountsByToken（T259b 块链/块数）
        // - _lifetimeVolumes（2026-11-26 캐시덕 0xe48e 案：lifetime* 全史累计，addr -> { buy, sell }）
        this._tradedBlockChainsByToken = new Map();
        this._tradedBlockCountsByToken = new Map();
        this._lifetimeVolumes = new Map();

        // flap 资金口径毕业阈值学习表（2026-10-24）：quoteToken(小写|null=BNB盘) → 毕业时刻
        // fundsBnb 快照，noteGraduation write-once 首次毕业定格（实测同 quote 恒值）。
        // gang 不入此表——阈值由 Created gradAmt 终态携带（state.graduationThresholdBnb）
        this._gradFundsThresholds = new Map();

        // preFilter（pumpfun 回迁，回测专属默认关）：age 区间数组（并集语义），
        // 未持仓 token 的 age 落在全部区间外 → _buildFactorMap 跳过因子构建。
        // null = 不过滤（live/回测未开启时的恒常态，零行为变化）
        this._preFilter = null;
        this._preFilterSkipped = 0;

        // 趋势检测器（与 VirtualTradingEngine 相同的构造参数，保证算法口径一致）
        this._trendDetector = new TrendDetector({
            minDataPoints: 6,
            maxDataPoints: Infinity,
            cvThreshold: 0.005,
            scoreThreshold: 30,
            totalReturnThreshold: 5,
            riseRatioThreshold: 0.5,
        });
        this._holderTrendDetector = new HolderTrendDetector({
            minDataPoints: 6,
            maxDataPoints: Infinity,
            cvThreshold: 0.02,
            scoreThreshold: 30,
            growthRatioThreshold: 3,
            riseRatioThreshold: 0.5,
        });

        this._stats = {
            ticksProcessed: 0,
            pricesAccepted: 0,
            pricesRejectedOutlier: 0,
            factorsEmitted: 0,
            tokensRegistered: 0,
            prunedTokens: 0,
        };
    }

    // ═══════════════ 注册与查询 ═══════════════

    /**
     * TokenCreate 事件注册（代币年龄基准 = 创建事件块时间；totalSupply 供 marketCap）。
     * Buy 先于 Create 到达的乱序场景：迟到注册时若已有 state，仅回填更早的 createdAt
     * （首市值锚有效性门因此自动生效：回填更早 createdAt 后首 tick 距创建变大 → 超 60s 窗退 72 锚）。
     */
    registerToken(tokenAddress, info = {}) {
        if (!tokenAddress) return;
        let state = this._states.get(tokenAddress);
        if (!state) {
            state = this._createEmptyState(tokenAddress, info.createdAtMs || Date.now());
            this._states.set(tokenAddress, state);
        }
        // T259b 复流重锚保留：prune 后重注册回填 T249 块链/块数（实例级 Map 跨 prune
        // 存活；首注时把 state 引用登记进 Map——此后 push/splice 原地同步）
        {
            const saved = this._tradedBlockChainsByToken.get(tokenAddress);
            if (saved) {
                state._tradedBlockPrices = saved;
                state._tradedBlockCount = this._tradedBlockCountsByToken.get(tokenAddress) || 0;
            } else {
                this._tradedBlockChainsByToken.set(tokenAddress, state._tradedBlockPrices);
                this._tradedBlockCountsByToken.set(tokenAddress, state._tradedBlockCount);
            }
        }
        state.registered = true;
        if (info.createdAtMs && info.createdAtMs < state.createdAtMs) {
            state.createdAtMs = info.createdAtMs; // TokenCreate 块时间是权威年龄锚点
        }
        if (info.totalSupply > 0) state.totalSupply = info.totalSupply;
        if (info.name) state.name = info.name;
        if (info.symbol) state.symbol = info.symbol;
        if (info.creatorAddress) state.creatorAddress = info.creatorAddress;
        // T304 dev 筹码两键原料（2026-12-05 用户裁定两处都落——持续上涨 / 弱庄显式激活臂 + 做市判据子句）：
        // 创建交易哈希=dev 自买识别锚（write-once：首个非空值胜出——创建时刻不可变事实，重复注册幂等）；
        // dev 钱包集合种子=creator（token_create 的 creator 字段）。创建交易内买入 tick 的钱包在
        // _applyWalletAggregation 并入集合（真实 sender 的唯一汇合点）。缺键（旧行 / 源实验通道无
        // txHash）→ 两键 devSelfBuySupplyPct 恒 0=规则不命中（fail-open 放行）。
        if (typeof info.createTxHash === 'string' && info.createTxHash && !state.createTxHash) {
            state.createTxHash = info.createTxHash;
        }
        if (info.creatorAddress) state._devWallets.add(String(info.creatorAddress).toLowerCase());
        if (info.platform) state.platform = info.platform; // 平台维度（flap/gang 资金口径毕业进度/阈值学习门用；write-once 语义，平台不变）
        // 每票真实发行价 P₀（write-once：创建后不变，重复注册幂等；>0 才覆盖默认 0）
        if (typeof info.launchPriceBnb === 'number' && info.launchPriceBnb > 0 && !(state.launchPriceBnb > 0)) {
            state.launchPriceBnb = info.launchPriceBnb;
        }
        // gang 毕业阈值 BNB 化（2026-10-27 gang 接入）：Created gradAmt 事件硬性携带
        //（WNB 盘=gradAmt/1e18 实测恒 15；非 WNB 盘 collector refPair/三级源换算一次，
        // 失败传 null → _graduationFundsThreshold 侧 ?? 15 兜底）。set-once：重复
        // registerToken（回测 preload/重启恢复）同值幂等，null 不覆盖已有值
        if (state.graduationThresholdBnb == null
            && typeof info.graduationThresholdBnb === 'number'
            && info.graduationThresholdBnb > 0) {
            state.graduationThresholdBnb = info.graduationThresholdBnb;
        }
        this._stats.tokensRegistered++;
    }

    /**
     * flap/gang 资金口径毕业进度分母：
     * - gang（2026-10-27 接入）：state.graduationThresholdBnb（Created gradAmt 事件终态
     *   携带，registerToken set-once）?? 15（WNB 盘 gradAmt 实测恒 15e18；协议常量
     *   字面量非调参）。无需学习——gradAmt 在 Created 硬性携带，非 WNB 盘换算失败才落 null。
     * - flap：per-quote 毕业事件学习值（noteGraduation write-once）?? 全局常量
     *   graduationFundsBnb。quote 盘阈值=毕业时刻换算 BNB 域快照，吸收 per-quote
     *   系统性汇率偏移。
     * four.meme 不用资金口径（72 市值锚原路径）。
     */
    _graduationFundsThreshold(state) {
        if (state.platform === 'gang') {
            return state.graduationThresholdBnb ?? 15;
        }
        const learned = this._gradFundsThresholds.get(state.quoteToken);
        return (learned != null && learned > 0) ? learned : this._fp.graduationFundsBnb;
    }

    /** flap 资金口径毕业进度（2026-10-24）：池净入金 / 毕业阈值。零价格依赖（quote 盘
     *  断价也出值——价格锚路径须 _relPriceBnb>0，断流票读 null）；累积器进程内存态，
     *  重启后从 0 起（跨重启池进度低估 → 毕业臂可能不触发，live 兜底=毕业事件人工/
     *  PCS 处置，virtual/backtest=毕业全清链）。 */
    _graduationFundsProgress(state) {
        const threshold = this._graduationFundsThreshold(state);
        return threshold > 0 ? state.poolInflowBnb / threshold : null;
    }

    getTrackedTokens() {
        return [...this._states.keys()];
    }

    getTokenState(tokenAddress) {
        return this._states.get(tokenAddress) || null;
    }

    /**
     * 每票发行价锚（优先真实 P₀，缺席回落平台常量）。
     * currentVsLaunchPct 族换锚点：把「统一常量」升级为「每票真实 P₀」，地板 min(P₀, 滚动最低) 保留。
     * @param {object} state per-token state
     * @returns {number|null} 发行价（BNB）；P₀ 缺席且平台无常量 → null（旧口径首可靠价）
     */
    _perTokenLaunch(state) {
        if (this._ignoreLaunchPriceBnb) return _resolveLaunchPriceBnb(state.platform, state.quoteToken);
        if (state.launchPriceBnb > 0) return state.launchPriceBnb;
        return _resolveLaunchPriceBnb(state.platform, state.quoteToken);
    }

    /**
     * flap 惰性 P₀ 拟合入口（2026-12-17 回测提速）：配置了缓存路径时先查跨进程缓存
     * （键=SHA1('flap-fit-v1|' + 35 笔输入全精度串)），未命中调纯函数并把结果追加到
     * 缓存文件。缓存只做加速、不改变任何输出（同输入同 P₀，单测对拍锁定）。
     * 注：改 fitFlapP0Bnb 算法（输出会变时）必须改缓存文件名/版本串，防读到旧结果。
     */
    _fitFlapP0(ticks) {
        if (!this._flapP0CachePath) return _fitFlapP0Bnb(ticks);
        if (this._flapP0Cache === null) this._loadFlapP0Cache();
        let fp = 'flap-fit-v1|' + ticks.length + '|';
        for (let i = 0; i < ticks.length; i++) {
            const t = ticks[i];
            fp += t.trade_type + ',' + t.bnb_amount + ',' + t.token_amount + ',' + t.price_bnb + '|';
        }
        const hash = crypto.createHash('sha1').update(fp).digest('hex');
        const hit = this._flapP0Cache.get(hash);
        if (hit !== undefined) return hit;
        const p0 = _fitFlapP0Bnb(ticks);
        if (p0 != null && p0 > 0) {
            this._flapP0Cache.set(hash, p0);
            try {
                fs.appendFileSync(this._flapP0CachePath, `${hash} ${p0}\n`);
            } catch (e) {
                if (this._logger && this._logger.warn) {
                    this._logger.warn(`flap P0 拟合缓存写入失败（不影响本次结果）: ${e.message}`);
                }
            }
        }
        return p0;
    }

    _loadFlapP0Cache() {
        const map = new Map();
        try {
            fs.mkdirSync(path.dirname(this._flapP0CachePath), { recursive: true });
        } catch (e) {
            if (this._logger && this._logger.warn) {
                this._logger.warn(`flap P0 拟合缓存目录创建失败: ${e.message}`);
            }
        }
        try {
            const txt = fs.readFileSync(this._flapP0CachePath, 'utf8');
            for (const line of txt.split('\n')) {
                if (line.length < 43 || line[40] !== ' ') continue;
                const hash = line.slice(0, 40);
                const v = Number(line.slice(41));
                if (!Number.isFinite(v) || !(v > 0)) continue;
                map.set(hash, v);
            }
        } catch (e) {
            if (e.code !== 'ENOENT' && this._logger && this._logger.warn) {
                this._logger.warn(`flap P0 拟合缓存读取失败（按空缓存继续）: ${e.message}`);
            }
        }
        this._flapP0Cache = map;
    }

    /**
     * live 每票真实发行价 P₀ 回填（four.meme collector 链上读 fire-and-forget 后写）。
     * write-once：首个 >0 值胜出（P₀ 创建后不变，重复写幂等）。
     * @param {string} tokenAddress 归一化代币地址
     * @param {number} p0Bnb 真实发行价（BNB 域）
     */
    setLaunchPriceBnb(tokenAddress, p0Bnb) {
        if (!tokenAddress || !(p0Bnb > 0)) return;
        const state = this._states.get(tokenAddress);
        if (state && !(state.launchPriceBnb > 0)) {
            state.launchPriceBnb = p0Bnb;
        }
    }

    // getEarlyTopBuyers（C89 GMGN 钱包画像层数据口）已随 earlyTrades* 族删除（T71
    // 2026-10-26）——early 出生窗原料整族退役，gwp 引擎接线同步删除；将来重启 gwp
    // 层须换全史数据源（台账 T71 记档）

    getStats() {
        return {
            ...this._stats,
            trackedTokens: this._states.size,
        };
    }

    // ═══════════════ 市场截面 regime（回迁批 2.6，模块级单例）═══════════════

    /**
     * 市场 feed 显式 opt-in（仅两引擎调用；web 裸 FA 不调 → 读恒 null，零污染）。
     * 关 feed 即清单例（防 main.js 同进程起下一实验继承旧截面）。
     * @param {boolean} on
     */
    static setMarketFeedEnabled(on) {
        _marketFeedEnabled = !!on;
        if (_marketFeedEnabled && !_marketRegime) {
            _marketRegime = {
                startedAt: null,        // 首 feed tick ts（fedAgeMs 诊断口径；backtest=回放首 tick）
                registry: new Map(),    // token → {birth, firstPrice, lastPrice, lastRelPct, peakRelPct, lastTs}
                fifo: [],               // 注册序 token 队列（按 birth 龄写时裁剪的游标）
                ringFlow: Array.from({ length: MARKET_FLOW_RING_LEN }, () => ({ k: 0, b: 0, s: 0, n: 0, w: new Map() })),  // 分钟桶 Σ买/Σ卖 BNB + 笔数 + 钱包活跃 Map<wallet, mask>
                snapMinute: null,       // 快照 memo：分钟桶键（同分钟跨 token 恒同值=截面一致性由构造保证）
                snap: null,
            };
        }
        if (!_marketFeedEnabled) _marketRegime = null;
    }

    static isMarketFeedEnabled() { return _marketFeedEnabled; }
    static getMarketRegistrySize() { return _marketRegime ? _marketRegime.registry.size : 0; }

    // ═══════════════ 名单因子（回迁批 3.3，模块级单例）═══════════════

    /**
     * 启动时从 wallets.category 加载聪明Bot名单到模块级单例（id 游标分页 1000/页 4 次重试）。
     * 幂等：已加载直接返回；在途复用同一 promise。失败抛错（不落缓存，下次调用可重试），
     * 调用方（两引擎钩子）自行 try/catch fail-open（名单 null → 因子恒 0）。
     * ★BSC：母版查 wallets 不带链过滤（单链仓库）；本表多链共存，必须 .eq('chain','bsc')。
     */
    static async loadSmartBotWallets(supabase, category = 'smart_bot') {
        if (!supabase) throw new Error('[FourMemeFA] loadSmartBotWallets: 缺少 supabase client');
        if (_smartBotWallets) return _smartBotWallets;
        if (_smartBotLoadPromise) return _smartBotLoadPromise;
        _smartBotLoadPromise = (async () => {
            const pageSize = 1000;
            let lastId = 0;
            const addresses = [];
            while (true) {
                let data = null, error = null;
                for (let attempt = 1; attempt <= 4; attempt++) {
                    ({ data, error } = await supabase
                        .from('wallets')
                        .select('id, address')
                        .eq('chain', 'bsc')
                        .eq('category', category)
                        .gt('id', lastId)
                        .order('id', { ascending: true })
                        .limit(pageSize));
                    if (!error && data) break;
                    if (attempt < 4) {
                        this._logWarn(`smart_bot 名单分页查询失败 ${attempt}/4: ${error?.message || error}，重试...`);
                        await new Promise(r => setTimeout(r, 2000 * attempt));
                    }
                }
                if (error) throw error;
                if (!data || data.length === 0) break;
                for (const row of data) addresses.push(row.address);
                lastId = data[data.length - 1].id;
                if (data.length < pageSize) break;
            }
            _smartBotWallets = new Set(addresses);
            this._logInfo(`加载 smart_bot（聪明Bot）名单: ${_smartBotWallets.size} 个（chain='bsc', category='${category}'）`);
            return _smartBotWallets;
        })();
        try {
            return await _smartBotLoadPromise;
        } finally {
            // 结束（成功/失败）后清引用：成功路径 _smartBotWallets 已落、后续调用首行快返回；失败路径允许重试
            _smartBotLoadPromise = null;
        }
    }

    /**
     * sniper 名单（sniperHolderShare 因子原料）：wallets.token_count ≥ SNIPER_TOKEN_COUNT_THR，
     * 服务端过滤+id 游标（普通 INT 列，母版绕 jsonb 谓词的理由不适用）。失败抛错，调用方决定
     * fail-open/fail-fast（两引擎统一 fail-open，见引擎侧注释）。
     */
    static async loadSniperWallets(supabase) {
        if (!supabase) throw new Error('[FourMemeFA] loadSniperWallets: 缺少 supabase client');
        if (_sniperWallets) return _sniperWallets;
        if (_sniperLoadPromise) return _sniperLoadPromise;
        _sniperLoadPromise = (async () => {
            const pageSize = 1000;
            let lastId = 0;
            const addresses = [];
            while (true) {
                let data = null, error = null;
                for (let attempt = 1; attempt <= 4; attempt++) {
                    ({ data, error } = await supabase
                        .from('wallets')
                        .select('id, address')
                        .eq('chain', 'bsc')
                        .gte('token_count', SNIPER_TOKEN_COUNT_THR)
                        .gt('id', lastId)
                        .order('id', { ascending: true })
                        .limit(pageSize));
                    if (!error && data) break;
                    if (attempt < 4) {
                        this._logWarn(`sniper 名单分页查询失败 ${attempt}/4: ${error?.message || error}，重试...`);
                        await new Promise(r => setTimeout(r, 2000 * attempt));
                    }
                }
                if (error) throw error;
                if (!data || data.length === 0) break;
                for (const row of data) addresses.push(row.address);
                lastId = data[data.length - 1].id;
                if (data.length < pageSize) break;
            }
            _sniperWallets = new Set(addresses);
            this._logInfo(`加载 sniper（早期快速买入类）名单: ${_sniperWallets.size} 个（chain='bsc', token_count≥${SNIPER_TOKEN_COUNT_THR}）`);
            return _sniperWallets;
        })();
        try {
            return await _sniperLoadPromise;
        } finally {
            _sniperLoadPromise = null;
        }
    }

    /** 测试专用：直接注入 smart_bot 名单 Set（绕过 DB；探针零 DB 断言用）。传 null 还原「未加载」态。 */
    static setSmartBotWalletsForTest(setOrNullOrUndefined) {
        _smartBotWallets = setOrNullOrUndefined ?? null;
    }

    /** 测试专用：直接注入 sniper 名单 Set（绕过 DB；探针零 DB 断言用）。传 null 还原「未加载」态（因子恢复恒 null fail-closed）。 */
    static setSniperWalletsForTest(setOrNullOrUndefined) {
        _sniperWallets = setOrNullOrUndefined ?? null;
    }

    /**
     * 跟单簇名单（maxCopyWalletHolderCircPct 因子原料）：读 config/rosters/copy-wallet-roster.json
     * （scan-copy-trade-clusters.cjs 扫描产物）。幂等+在途去重（对齐 loadSniperWallets 模板）。
     * 文件缺失/损坏/解析失败 → 保持 null 抛错（调用方 warn + fail-closed：因子恒 null=门拦）。
     * 无需 supabase 参数——文件读与 DB 无关；幂等返回后名单只增不改（静态快照）。
     */
    static async loadCopyWalletRoster() {
        if (_copyWallets) return _copyWallets;
        if (_copyLoadPromise) return _copyLoadPromise;
        _copyLoadPromise = (async () => {
            const fs = require('fs');
            const path = require('path');
            const rosterPath = path.resolve(__dirname, '..', '..', 'config', 'rosters', 'copy-wallet-roster.json');
            const raw = fs.readFileSync(rosterPath, 'utf8');
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.wallets)) {
                throw new Error(`[FourMemeFA] loadCopyWalletRoster: 名单 schema 不符（${rosterPath}）`);
            }
            const addresses = [];
            for (const w of parsed.wallets) {
                if (w && typeof w.address === 'string' && w.address) addresses.push(w.address.toLowerCase());
            }
            _copyWallets = new Set(addresses);
            this._logInfo(`加载跟单簇名单: ${_copyWallets.size} 个（${rosterPath}，generatedAt=${parsed.generatedAt || '?'}）`);
            return _copyWallets;
        })();
        try {
            return await _copyLoadPromise;
        } finally {
            _copyLoadPromise = null;
        }
    }

    /** 测试专用：直接注入跟单簇名单 Set（注入侧统一 toLowerCase 归一——名单唯一规范形=小写，
     * 与 loader 同口径）。传 null 还原「未加载」态（因子恢复恒 null fail-closed）。 */
    static setCopyWalletsForTest(setOrNullOrUndefined) {
        _copyWallets = setOrNullOrUndefined
            ? new Set([...setOrNullOrUndefined].map(a => String(a).toLowerCase()))
            : null;
    }

    /**
     * 极著名钱包子集（famousCopyWalletCircPct 因子原料）：读
     * config/rosters/famous-copy-wallets.json（用户点名集合）。幂等+在途去重
     * （loadCopyWalletRoster 模板）。与主名单两处刻意不同：①文件缺失 → 不抛错，
     * 解析为空 Set（fail-open：收紧门未启用=零影响，非部署异常）②返回的是
     * 「是否启用 + 名单」——空 Set 时因子恒 0（2026-10-22 用户裁定去 NULL：未启用
     * =无著名钱包持仓，最低 0，与放行语义一致）。schema 不符（wallets 非数组）才抛错。
     */
    static async loadFamousCopyWallets() {
        if (_famousCopyWallets) return _famousCopyWallets;
        if (_famousCopyLoadPromise) return _famousCopyLoadPromise;
        _famousCopyLoadPromise = (async () => {
            const fs = require('fs');
            const path = require('path');
            const rosterPath = path.resolve(__dirname, '..', '..', 'config', 'rosters', 'famous-copy-wallets.json');
            let parsed = null;
            try {
                parsed = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
            } catch (e) {
                if (e.code === 'ENOENT') {
                    // 文件不存在=功能未启用（用户点名集合尚未建立），非异常
                    this._logInfo(`极著名钱包名单未配置（${rosterPath} 缺失），famousCopyWalletCircPct 恒 null=未启用`);
                    _famousCopyWallets = new Set();
                    return _famousCopyWallets;
                }
                throw e;
            }
            if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.wallets)) {
                throw new Error(`[FourMemeFA] loadFamousCopyWallets: 名单 schema 不符（${rosterPath}）`);
            }
            _famousCopyWallets = new Set(parsed.wallets
                .filter(w => typeof w === 'string' && w)
                .map(w => w.toLowerCase()));
            this._logInfo(`加载极著名钱包名单: ${_famousCopyWallets.size} 个（${rosterPath}）`);
            return _famousCopyWallets;
        })();
        try {
            return await _famousCopyLoadPromise;
        } finally {
            _famousCopyLoadPromise = null;
        }
    }

    /**
     * T320 famous 行为分组（roster behavior 段：{钱包: 分组id}）——famous<Scalper|Swing|Holder|Partial>{BuyN,BuyBnb,
     * HoldSharePct,SinceBuySec} 十六键的原料。与 loadFamousCopyWallets 读**同一个文件**；两引擎启动时各加载一次（静态快照，
     * 名单改了要重启实验进程才生效——famous 名单同款惯例）。
     * - 缺 behavior 段（旧版名单）/ 文件缺失 → 空 Map = 未启用：十六键恒 0 / null（裸比较不拦，fail-open 同 famous 族）
     * - schema 防线（throw）：behavior 不是对象 / 分组 id 不在定义里——拼错的分组 id 会让该钱包的命中因子静默永不发射，
     *   必须拒启而不是悄悄少算（单测 _test_famous_behavior_factors 另锁名单文件本身：每个在册钱包都有合法分组）
     * - 分组 unknown（样本不足）的钱包不进任何组；不在 wallets 里的 behavior 键只告警忽略
     */
    static async loadFamousBehaviorGroups() {
        if (_famousBehaviorGroups) return _famousBehaviorGroups;
        if (_famousBehaviorLoadPromise) return _famousBehaviorLoadPromise;
        _famousBehaviorLoadPromise = (async () => {
            const fs = require('fs');
            const path = require('path');
            const rosterPath = path.resolve(__dirname, '..', '..', 'config', 'rosters', 'famous-copy-wallets.json');
            let parsed = null;
            try {
                parsed = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
            } catch (e) {
                if (e.code === 'ENOENT') {
                    this._logInfo(`极著名钱包名单未配置（${rosterPath} 缺失），famous 行为分组因子恒 0 / null=未启用`);
                    _famousBehaviorGroups = new Map();
                    return _famousBehaviorGroups;
                }
                throw e;
            }
            const m = FourMemeFactorAggregator._parseFamousBehaviorSection(parsed ? parsed.behavior : null, {
                rosterPath, famousWallets: _famousCopyWallets, log: (msg) => this._logInfo(msg), warn: (msg) => this._logWarn(msg),
            });
            _famousBehaviorGroups = m;
            return _famousBehaviorGroups;
        })();
        try {
            return await _famousBehaviorLoadPromise;
        } finally {
            _famousBehaviorLoadPromise = null;
        }
    }

    /**
     * behavior 段 → Map(小写钱包 → 分组 id)（纯函数，加载器与单测共用）。
     *   raw == null（旧版名单没有这一段）→ 空 Map（未启用）并打一行说明；
     *   raw 不是对象 → throw；分组 id 不在定义里 → throw（拼错 = 该钱包命中因子静默永不发射）；
     *   分组 unknown（样本不足）→ 跳过；不在 famous 名单 wallets 里的键 → 告警跳过
     * @param {Object|null} raw 名单文件的 behavior 段
     * @param {{rosterPath:string, famousWallets:Set|null, log:Function, warn:Function}} opts
     */
    static _parseFamousBehaviorSection(raw, opts) {
        const { rosterPath, famousWallets, log, warn } = opts;
        if (raw == null) {
            log(`极著名钱包名单无 behavior 段（${rosterPath}），famous 行为分组因子恒 0 / null=未启用`);
            return new Map();
        }
        if (typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error(`[FourMemeFA] loadFamousBehaviorGroups: behavior 段 schema 不符（须为 {钱包: 分组id}，${rosterPath}）`);
        }
        const known = new Set([...FAMOUS_BEHAVIOR_GROUPS, 'unknown']);
        const m = new Map();
        const cnt = {};
        for (const [addr, g] of Object.entries(raw)) {
            if (typeof g !== 'string' || !known.has(g)) {
                throw new Error(`[FourMemeFA] loadFamousBehaviorGroups: 钱包 ${addr} 的分组 "${g}" 不在定义里（${rosterPath}；已定义：${[...known].join('/')}）`);
            }
            if (g === 'unknown') continue;
            const a = String(addr).toLowerCase();
            if (famousWallets && famousWallets.size > 0 && !famousWallets.has(a)) {
                warn(`famous 行为分组：behavior 段里的 ${a} 不在名单 wallets 里（忽略）`);
                continue;
            }
            m.set(a, g);
            cnt[g] = (cnt[g] || 0) + 1;
        }
        log(`加载 famous 行为分组: ${m.size} 个钱包（${FAMOUS_BEHAVIOR_GROUPS.map((g) => `${FAMOUS_BEHAVIOR_LABELS[g]} ${cnt[g] || 0}`).join(' / ')}；${rosterPath}）`);
        return m;
    }

    /** 测试注入：传 Map / 普通对象（键统一转小写）；null=未加载（十六键恒 0 / null）；不传=读取当前值 */
    static setFamousBehaviorGroupsForTest(mapOrNullOrUndefined) {
        if (mapOrNullOrUndefined === undefined) return _famousBehaviorGroups;
        _famousBehaviorGroups = mapOrNullOrUndefined === null
            ? null
            : new Map([...mapOrNullOrUndefined].map(([a, g]) => [String(a).toLowerCase(), g]));
        return _famousBehaviorGroups;
    }

    /** 测试专用：注入极著名钱包集合（loader 同口径小写归一）。传 null 还原「未加载」
     * 态；空 Set=「已加载但未启用」（因子恒 null）。 */
    static setFamousCopyWalletsForTest(setOrNullOrUndefined) {
        _famousCopyWallets = setOrNullOrUndefined === null
            ? null
            : new Set([...setOrNullOrUndefined].map(a => String(a).toLowerCase()));
    }

    /**
     * 臭名昭著钱包集合（notoriousWalletCircPct 因子原料，T222）：读
     * config/rosters/notorious-wallets.json（用户维护的特殊集合——「真的用户看到
     * 就想躲的地址」，首个成员=bf00 大割 0xbf004bff…）。loadFamousCopyWallets
     * 模板：幂等+在途去重；文件缺失 → 空 Set（fail-open：收紧门未启用=零影响，
     * 非部署异常）；schema 不符（wallets 非数组）才抛错。键=集合**合计**正净持仓
     * ÷ 流通 ×100（合计口径——「总流通持仓占比」，与 sybil 簇同构）。
     */
    static async loadNotoriousWallets() {
        if (_notoriousWallets) return _notoriousWallets;
        if (_notoriousLoadPromise) return _notoriousLoadPromise;
        _notoriousLoadPromise = (async () => {
            const fs = require('fs');
            const path = require('path');
            const rosterPath = path.resolve(__dirname, '..', '..', 'config', 'rosters', 'notorious-wallets.json');
            let parsed = null;
            try {
                parsed = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
            } catch (e) {
                if (e.code === 'ENOENT') {
                    this._logInfo(`臭名昭著钱包集合未配置（${rosterPath} 缺失），notoriousWalletCircPct 恒 0=未启用`);
                    _notoriousWallets = new Set();
                    return _notoriousWallets;
                }
                throw e;
            }
            if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.wallets)) {
                throw new Error(`[FourMemeFA] loadNotoriousWallets: 名单 schema 不符（${rosterPath}）`);
            }
            _notoriousWallets = new Set(parsed.wallets
                .filter(w => typeof w === 'string' && w)
                .map(w => w.toLowerCase()));
            this._logInfo(`加载臭名昭著钱包集合: ${_notoriousWallets.size} 个（${rosterPath}）`);
            return _notoriousWallets;
        })();
        try {
            return await _notoriousLoadPromise;
        } finally {
            _notoriousLoadPromise = null;
        }
    }

    /** 测试专用：注入臭名昭著钱包集合（loader 同口径小写归一）。传 null 还原
     * 「未加载」态；空 Set=「已加载但未启用」（因子恒 0）。 */
    static setNotoriousWalletsForTest(setOrNullOrUndefined) {
        _notoriousWallets = setOrNullOrUndefined === null
            ? null
            : new Set([...setOrNullOrUndefined].map(a => String(a).toLowerCase()));
    }

    /**
     * 聪明钱名单（T183 smartHold 卖出过滤臂原料）：读
     * config/rosters/smartmoney-accum.json 的 sources.smartmoney 键集（GMGN
     * smartmoney 流快照 union 累积，182 持续采集；2026-12-03 起随其他 roster 进 git——
     * 此前在 data/kol-study/ 不进 git 致本地/182 名单漂移、因子值两机不一致）。幂等+在途去重（loadFamousCopyWallets
     * 模板）。两处刻意语义：①文件缺失 → 不抛错解析为空 Set（研究工件非必配，
     * 实验机没有该文件=功能未启用——smartHold 恒放行 fail-open 不锁死卖出）；
     * ②schema 不符（parsed 非 object / sources.smartmoney 非 object）才抛错（调用方
     * fail-open warn）。名单为静态快照：进程启动加载一次，累积器更新须重启实验进程。
     */
    static async loadSmartMoneyWallets() {
        if (_smartMoneyWallets) return _smartMoneyWallets;
        if (_smartMoneyLoadPromise) return _smartMoneyLoadPromise;
        _smartMoneyLoadPromise = (async () => {
            const fs = require('fs');
            const path = require('path');
            const dataPath = path.resolve(__dirname, '..', '..', 'config', 'rosters', 'smartmoney-accum.json');
            let parsed = null;
            try {
                parsed = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
            } catch (e) {
                if (e.code === 'ENOENT') {
                    this._logInfo(`聪明钱名单未配置（${dataPath} 缺失），smartHold 卖出过滤臂恒放行`);
                    _smartMoneyWallets = new Set();
                    return _smartMoneyWallets;
                }
                throw e;
            }
            const src = parsed && typeof parsed === 'object' && parsed.sources && typeof parsed.sources === 'object'
                ? parsed.sources : null;
            const sm = src && src.smartmoney && typeof src.smartmoney === 'object' ? src.smartmoney : null;
            if (!src) {
                throw new Error(`[FourMemeFA] loadSmartMoneyWallets: 名单 schema 不符（${dataPath} 无 sources 段）`);
            }
            _smartMoneyWallets = new Set(Object.keys(sm || {})
                .filter(w => typeof w === 'string' && w)
                .map(w => w.toLowerCase()));
            this._logInfo(`加载聪明钱名单: ${_smartMoneyWallets.size} 个（${dataPath}，snapshots=${parsed.snapshots ?? '?'}）`);
            return _smartMoneyWallets;
        })();
        try {
            return await _smartMoneyLoadPromise;
        } finally {
            _smartMoneyLoadPromise = null;
        }
    }

    /**
     * T228k 机器钱包名单加载（config/rosters/machine-wallets.json，{wallets:[]} 静态快照——
     * 2026-11-24 用户观察+流轴探针立法：机器净吸筹（回调中接货）hold 臂原料。
     * T345（2026-12-16）v2 = gmgn_wallet_profiles tags={arbitrager,sandwich_bot} 1558 址快照（由 scripts/build-machine-wallets-roster.cjs 再生）。
     * 文件缺失=空 Set（恒放行 fail-open）；schema 不符 throw（调用方 warn）。
     */
    static async loadMachineWallets() {
        if (_machineWallets) return _machineWallets;
        if (_machineWalletsLoadPromise) return _machineWalletsLoadPromise;
        _machineWalletsLoadPromise = (async () => {
            const fs = require('fs');
            const path = require('path');
            const dataPath = path.resolve(__dirname, '..', '..', 'config', 'rosters', 'machine-wallets.json');
            let parsed = null;
            try {
                parsed = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
            } catch (e) {
                if (e.code === 'ENOENT') {
                    this._logInfo(`机器钱包名单未配置（${dataPath} 缺失），machineHold 卖出过滤臂恒放行`);
                    _machineWallets = new Set();
                    return _machineWallets;
                }
                throw e;
            }
            if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.wallets)) {
                throw new Error(`[FourMemeFA] loadMachineWallets: 名单 schema 不符（${dataPath} 无 wallets 数组）`);
            }
            _machineWallets = new Set(parsed.wallets.filter(w => typeof w === 'string' && w).map(w => w.toLowerCase()));
            this._logInfo(`加载机器钱包名单: ${_machineWallets.size} 个（${dataPath}，v${parsed.version ?? '?'}）`);
            return _machineWallets;
        })();
        try {
            return await _machineWalletsLoadPromise;
        } finally {
            _machineWalletsLoadPromise = null;
        }
    }

    /** 测试专用：注入聪明钱集合（loader 同口径小写归一）。传 null 还原「未加载」态；
     * 空 Set=「已加载但名单为空」（smart 流键恒 null → smartHold 不命中）。 */
    static setSmartMoneyWalletsForTest(setOrNullOrUndefined) {
        _smartMoneyWallets = setOrNullOrUndefined === null
            ? null
            : new Set([...setOrNullOrUndefined].map(a => String(a).toLowerCase()));
    }

    /** T228k 机器名单 test setter（smart 同款——单测复位防污染）。 */
    static setMachineWalletsForTest(setOrNullOrUndefined) {
        _machineWallets = setOrNullOrUndefined === null
            ? null
            : new Set([...setOrNullOrUndefined].map(a => String(a).toLowerCase()));
    }

    /**
     * GMGN 画像钱包集合加载（gmgnProfiledBuyerPct 因子原料；2026-11-27 T240
     * 做市臂「散户包场保护」）：读 config/rosters/gmgn-profiled-wallets.json
     * （gmgn_wallet_profiles 表全量地址快照，182 生成后 commit）。
     * fail-open 同 machine：文件缺失 → 空 Set（保护门全开=零影响）；schema 不符
     * 才抛错（调用方 warn）。快照刷新=重跑生成脚本 commit → 重启实验进程生效。
     */
    static async loadGmgnProfiledWallets() {
        if (_gmgnProfiledWallets) return _gmgnProfiledWallets;
        if (_gmgnProfiledLoadPromise) return _gmgnProfiledLoadPromise;
        _gmgnProfiledLoadPromise = (async () => {
            const fs = require('fs');
            const path = require('path');
            const dataPath = path.resolve(__dirname, '..', '..', 'config', 'rosters', 'gmgn-profiled-wallets.json');
            let parsed = null;
            try {
                parsed = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
            } catch (e) {
                if (e.code === 'ENOENT') {
                    this._logInfo(`GMGN 画像钱包名单未配置（${dataPath} 缺失），散户包场保护门恒放行`);
                    _gmgnProfiledWallets = new Set();
                    return _gmgnProfiledWallets;
                }
                throw e;
            }
            if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.wallets)) {
                throw new Error(`[FourMemeFA] loadGmgnProfiledWallets: 名单 schema 不符（${dataPath} 无 wallets 数组）`);
            }
            _gmgnProfiledWallets = new Set(parsed.wallets
                .filter(w => w && typeof w.address === 'string' && w.address)
                .map(w => w.address.toLowerCase()));
            this._logInfo(`加载 GMGN 画像钱包名单: ${_gmgnProfiledWallets.size} 个（${dataPath}，generatedAt=${parsed.generatedAt || '?'}）`);
            return _gmgnProfiledWallets;
        })();
        try {
            return await _gmgnProfiledLoadPromise;
        } finally {
            _gmgnProfiledLoadPromise = null;
        }
    }

    /** 测试专用：注入 GMGN 画像钱包集合（loader 同口径小写归一）。传 null 还原
     * 「未加载」态；空 Set=「已加载但名单为空」（保护门全开）。 */
    static setGmgnProfiledWalletsForTest(setOrNullOrUndefined) {
        _gmgnProfiledWallets = setOrNullOrUndefined === null
            ? null
            : new Set([...setOrNullOrUndefined].map(a => String(a).toLowerCase()));
    }

    /**
     * sybil 大簇钱包并集（sybilClusterHolderCircPct 因子原料）：读
     * config/rosters/sybil-clusters.json（build-sybil-clusters.cjs 产物）。
     * 语义模板=loadFamousCopyWallets：文件缺失 → 空 Set（未启用，因子恒 null，IS NULL
     * 臂放行），schema 不符才抛错。簇明细（clusters 数组）保留在文件里供审计，FA 只
     * 消费 wallets 并集。
     */
    static async loadSybilClusters() {
        if (_sybilClusterWallets) return _sybilClusterWallets;
        if (_sybilClusterLoadPromise) return _sybilClusterLoadPromise;
        _sybilClusterLoadPromise = (async () => {
            const fs = require('fs');
            const path = require('path');
            const rosterPath = path.resolve(__dirname, '..', '..', 'config', 'rosters', 'sybil-clusters.json');
            let parsed = null;
            try {
                parsed = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
            } catch (e) {
                if (e.code === 'ENOENT') {
                    this._logInfo(`sybil 大簇名单未配置（${rosterPath} 缺失），sybilClusterHolderCircPct 恒 null=未启用`);
                    _sybilClusterWallets = new Set();
                    return _sybilClusterWallets;
                }
                throw e;
            }
            if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.wallets)) {
                throw new Error(`[FourMemeFA] loadSybilClusters: 名单 schema 不符（${rosterPath}）`);
            }
            _sybilClusterWallets = new Set(parsed.wallets
                .filter(w => typeof w === 'string' && w)
                .map(w => w.toLowerCase()));
            // 人工锚定名单（2026-10-26 0x2fe5 团伙案用户裁定）：铁指纹镜像对——pair 判据
            // 咬得住但 size=2 被 minSize 剪掉 / 新号 pair 数据不足。build --commit 不覆盖
            // 该文件（famous-copy-wallets 同款惯例）；缺失=无人工锚定（常态），schema 错才抛
            const manualPath = path.resolve(__dirname, '..', '..', 'config', 'rosters', 'sybil-clusters-manual.json');
            let manualCount = 0;
            try {
                const manual = JSON.parse(fs.readFileSync(manualPath, 'utf8'));
                if (!manual || typeof manual !== 'object' || !Array.isArray(manual.wallets)) {
                    throw new Error(`[FourMemeFA] loadSybilClusters: manual 名单 schema 不符（${manualPath}）`);
                }
                for (const w of manual.wallets) {
                    if (typeof w === 'string' && w) { _sybilClusterWallets.add(w.toLowerCase()); manualCount++; }
                }
            } catch (e) {
                if (e.code !== 'ENOENT') throw e;
            }
            this._logInfo(`加载 sybil 大簇名单: ${_sybilClusterWallets.size} 个（主名单 ${parsed.wallets.length} + 人工锚定 ${manualCount}，${rosterPath}，generatedAt=${parsed.generatedAt || '?'}）`);
            return _sybilClusterWallets;
        })();
        try {
            return await _sybilClusterLoadPromise;
        } finally {
            _sybilClusterLoadPromise = null;
        }
    }

    /**
     * 做市/作弊团队黑名单（cheatCrewBuyBnb 因子原料，T179 2026-11-18）：读
     * config/rosters/cheat-crew-wallets.json（用户裁定集合，famous 同款独立文件）。
     * 语义模板=loadFamousCopyWallets：文件缺失 → 空 Set（未启用，因子恒 0=裸比较
     * `cheatCrewBuyBnb == 0` 放行，部署零影响）；schema 不符（wallets 非数组）才抛错。
     */
    static async loadCheatCrewWallets() {
        if (_cheatCrewWallets) return _cheatCrewWallets;
        if (_cheatCrewLoadPromise) return _cheatCrewLoadPromise;
        _cheatCrewLoadPromise = (async () => {
            const fs = require('fs');
            const path = require('path');
            const rosterPath = path.resolve(__dirname, '..', '..', 'config', 'rosters', 'cheat-crew-wallets.json');
            let parsed = null;
            try {
                parsed = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
            } catch (e) {
                if (e.code === 'ENOENT') {
                    this._logInfo(`做市/作弊团队名单未配置（${rosterPath} 缺失），cheatCrewBuyBnb 恒 0=未启用`);
                    _cheatCrewWallets = new Set();
                    return _cheatCrewWallets;
                }
                throw e;
            }
            if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.wallets)) {
                throw new Error(`[FourMemeFA] loadCheatCrewWallets: 名单 schema 不符（${rosterPath}）`);
            }
            // v3 起元素支持两形状：string | {address, role}（role=作弊方式备注，用户裁定
            // 2026-11-18「作弊方式备注在钱包列表中」）。非法元素 throw fail-loud——静默滤空
            // 会让 G5 veto 静默失效（危险方向），宁拒启不冒充。
            const addrOf = w => {
                if (typeof w === 'string') return w;
                if (w && typeof w === 'object' && typeof w.address === 'string') return w.address;
                throw new Error(`[FourMemeFA] loadCheatCrewWallets: 名单元素形状非法（${JSON.stringify(w).slice(0, 80)}，须 string 或 {address, role}）`);
            };
            _cheatCrewWallets = new Set(parsed.wallets.map(addrOf).map(w => w.toLowerCase()));
            this._logInfo(`加载做市/作弊团队名单: ${_cheatCrewWallets.size} 个（${rosterPath}，version=${parsed.version ?? '?'}）`);
            return _cheatCrewWallets;
        })();
        try {
            return await _cheatCrewLoadPromise;
        } finally {
            _cheatCrewLoadPromise = null;
        }
    }

    /** 测试专用：注入团队名单集合（loader 同口径小写归一）。传 null 还原「未加载」
     * 态；空 Set=「已加载但未启用」（因子恒 0）。 */
    static setCheatCrewWalletsForTest(setOrNullOrUndefined) {
        _cheatCrewWallets = setOrNullOrUndefined === null
            ? null
            : new Set([...setOrNullOrUndefined].map(a => String(a).toLowerCase()));
    }

    /** 测试专用：注入 sybil 大簇钱包集合（loader 同口径小写归一）。null=「未加载」
     * 态；空 Set=「已加载但未启用」（因子恒 null）。 */
    static setSybilClustersForTest(setOrNullOrUndefined) {
        _sybilClusterWallets = setOrNullOrUndefined === null
            ? null
            : new Set([...setOrNullOrUndefined].map(a => String(a).toLowerCase()));
    }

    /** static 上下文的日志出口（无实例 logger 时落 console；与母版 console.log 口径一致） */
    static _logInfo(msg) { console.log(`[FourMemeFactorAggregator] ${msg}`); }
    static _logWarn(msg) { console.warn(`[FourMemeFactorAggregator] ${msg}`); }

    /**
     * 当前因子体系的全量因子 key 集合（权威单一事实源，空 state 产出即全量键）。
     * Phase 3 策略 condition 键审计用：策略引用键 ∉ 此集合 = 会被静默封死买入。
     * 注：trend/holderTrend 明细键需 ≥2/≥4 个序列点才出现（与旧契约一致：数据不足保持 undefined），
     * 此处显式并入全集，避免审计误报；回迁批 1 的 68 新键在 _buildFactorMap 字面量无条件出现，
     * 探针自动收录。
     */
    getFactorKeys() {
        const state = this._createEmptyState('__FACTOR_KEY_PROBE__', Date.now());
        const factors = this._buildFactorMap(state, Date.now());
        const keys = new Set(Object.keys(factors || {}));
        for (const k of [
            'trendTotalReturn', 'trendRiseRatio', 'trendCV', 'trendRecentDownCount', 'trendRecentDownRatio',
            'trendConsecutiveDowns', 'trendDrawdownFromWindowHigh',
            'trendPriceUp', 'trendMedianUp', 'trendSlope', 'trendStrengthScore',
            'holderTrendGrowthRatio', 'holderTrendRiseRatio', 'holderTrendCV',
            'holderTrendRecentDecreaseCount', 'holderTrendRecentDecreaseRatio', 'holderTrendConsecutiveDecreases',
            'holderTrendHolderCountUp', 'holderTrendMedianUp', 'holderTrendSlope', 'holderTrendStrengthScore',
            'holderTrendSlopeExSniper', 'holderTrendRecent4RiseCount',
        ]) {
            keys.add(k);
        }
        return keys;
    }

    // ═══════════════ 核心：tick 增量处理 ═══════════════

    /**
     * 处理一笔 tick（实时或回放共用入口）。
     * @param {Object} tick - { token_address, trade_type, trader_address, sender_address, price_bnb, price_usd,
     *                          bnb_amount, token_amount, offers, funds_bnb, block_number, timestamp(ms), tx_hash, log_index }
     * @param {Object} [opts] - { emitFactors: true } 回放场景可置 false 只累计状态不触发决策；
     *                          { deferWallet: true } 两阶段喂食（2026-10-14 鸡蛋案）：只跑价格/流量段，
     *                          wallet 聚合段由 collector 在 sender 回查完成后经 applyWalletTick 补——
     *                          价格零回查依赖（fire 价失真/lastTickAt 回拨根除），holders 用真 sender 精确计数。
     *                          回放路径（行 sender 已定值）不 defer，行为与旧版 bit 一致。
     * @returns {{factors: Object|null, priceAccepted: boolean, priceOutlier: boolean}|null}
     */
    processTick(tick, opts = {}) {
        const emitFactors = opts.emitFactors !== false;
        const deferWallet = opts.deferWallet === true;
        const tokenAddress = tick.token_address;
        if (!tokenAddress || !tick.timestamp) return null;
        this._stats.ticksProcessed++;

        // 钱包口径单点 COALESCE（2026-10-01 GMGN 案 B + 2026-10-10 二期 TPA 整链同批切换）：
        // 公共聚合路由（GMGN 0x1de460，flap 27.9% 行）把 N 个真实买家在 trader 层合并成
        // 单一地址——holders/K 组/滑窗/名单族全部失真（该票 holders 6 vs 独立钱包 48）。
        // 二期起 TPA 画像口径（_walletNetTokens 等）与画像库 wallet_offline_profiles
        // 同批切 sender 口径。仍刻意保留 trader 口径的仅剩
        // uniqueTraders（classifier metrics 契约字段，与离线 classifyToken/
        // token-classifier 口径锁定）。
        const walletAddr = tick.sender_address || tick.trader_address || null;

        const ts = tick.timestamp;
        let state = this._states.get(tokenAddress);
        if (!state) {
            state = this._createEmptyState(tokenAddress, ts);
            this._states.set(tokenAddress, state);
        }
        state.tickCount++;
        if (state.firstTickAt === null) {
            state.firstTickAt = ts; // 首 tick 锚点（滑窗 span/trend age/脉冲期口径）
            // 市场截面：新出生注册（write-once；registry 已在册的 prune 复活票不重计，S3 口径）
            this._marketRegisterBirth(tokenAddress, state, ts);
        }
        if (state.firstBlockNumber === null && tick.block_number != null) {
            state.firstBlockNumber = Number(tick.block_number); // bigHolder early 判定基准 s0（write-once）
        }

        const isBuy = tick.trade_type === 'buy';
        const bnbAmount = tick.bnb_amount || 0;
        const priceBnb = tick.price_bnb || 0;
        const tokenAmount = tick.token_amount || 0;
        const blockNumber = tick.block_number != null ? Number(tick.block_number) : null;

        // ── T347 做市币成交后无新买盘硬出口原料：成交后累计外部买入额（价格段写点——isBuy/bnbAmount
        //    不依赖 sender 真值，直推 / 两阶段 defer 的价格段每 tick 恰计一次且先于 factorsUpdated 发射；
        //    写进 wallet 段会受 sender 回查延迟拖后、让评估读到旧计数）。记账起点=成交锚所在整秒的
        //    **下一秒**（T364 2026-12-17）：成交当秒的买单不计——回测在 fireTs 成交（亚秒，如 19.3s），
        //    tick.timestamp 只有整秒，fire 后同秒后续块（如 19.45s 的下一块）也带 19.0s；旧口径
        //    floor(anchor) 把它们算成「成交后新买盘」——w0 回测 区块链不打羊 10:56:19.3 成交、同秒
        //    blk139669053 一笔 0.1188B 把 2~8s 累计撑过 0.02 → 无新买盘硬出口未触发、拖到下跌止损B −39%。
        //    成交当秒的买盘属入场 burst（真实主在成交前到达；fill tick 自己的价格段早于 setBuyState），
        //    成交次秒起才是「成交后新买盘」证据（实时/回测同口径）
        if (isBuy && bnbAmount > 0 && state._positions.size > 0) {
            const _nbPos = state._positions.get(state._lastPositionKey);
            if (_nbPos && _nbPos._nbAnchorMs != null) {
                const _nbAnchorNextSec = Math.floor(_nbPos._nbAnchorMs / 1000) * 1000 + 1000;
                if (ts >= _nbAnchorNextSec) _nbPos._nbCumBnb = (_nbPos._nbCumBnb || 0) + bnbAmount;
            }
        }
        // ── 同块卖→买精确同额 BNB 对倒对（post-fill wash exit 原料；价格段写点——只用
        //    trade_type/bnb_amount/block_number/log_index，不依赖 sender；直推/defer 每 tick 恰计一次）
        if (bnbAmount > 0) this._noteSameBlockEqBnbPair(state, tick, isBuy, bnbAmount, blockNumber);

        // ── T237 做市节奏块间隔环（2026-11-25 用户提案「做市痕迹票识别」）：全量
        //    tick 无 skip 每行恰推一个 gap（chainLate 旧行照推——节奏证据与价格接受链
        //    无关，流量段语义）；负间隔（乱序回推）钳 0；环尾裁剪 64──
        if (blockNumber != null) {
            if (state._blockGapLast !== null) {
                const _gapBlocks = Math.max(0, blockNumber - state._blockGapLast);
                state._blockGapRing.push(_gapBlocks);
                if (state._blockGapRing.length > 64) state._blockGapRing.shift();
                // T358 最近一个块间隔（当前 tick 与上一 tick 的块号差；同块=0；空 k 块= k+1）
                // ——做市买点帧门 mm_tail_quiet 展示键（买点前空块数；与 _blockGapRing 同写点同口径）
                state._lastTickGapBlocks = _gapBlocks;
            }
            state._blockGapLast = blockNumber;
        }

        // 隐含 BNB/USD（tick 已带 USD 价时刷新，供 buildFactorMap 换算）
        if (tick.price_usd > 0 && priceBnb > 0) {
            state.lastImpliedBnbUsd = tick.price_usd / priceBnb;
        }
        if (tick.funds_bnb > 0) state.lastFundsBnb = tick.funds_bnb;
        if (tick.offers > 0) state.lastOffers = tick.offers;

        // ── flap/gang 毕业资金口径累积（2026-10-24 豆皮/水案立、2026-10-27 gang 接入）：
        //    每行恰好计一次（processTick 每行单调；chainLate 只跳价格接受链不跳流量）。
        //    platform 回填兜底 registerToken 晚到（tick 平台字段先到）。尘 tick live 侧
        //    collector 门拦（不进 FA），回测侧原样喂 → 回测含尘 ~+0.2% 偏差（方向=回测
        //    略早触臂，接受）。gang 系数恒 1.0：tick 的 bnb_amount 已是事件费后净额
        //   （dw0=净入金/dw3=净收款），与 gradAmt 阈值同净额域，无 flap 0.98/1.0204
        //    经验系数问题──
        if (!state.platform && tick.platform) state.platform = tick.platform;
        if (tick.quote_token && !state.quoteToken) {
            state.quoteToken = String(tick.quote_token).toLowerCase();
        }
        if (state.platform === 'flap' || tick.platform === 'flap') {
            state.poolInflowBnb += isBuy
                ? bnbAmount * this._fp.graduationBuyKeep
                : -bnbAmount * this._fp.graduationSellTake;
        } else if (state.platform === 'gang' || tick.platform === 'gang') {
            state.poolInflowBnb += isBuy ? bnbAmount : -bnbAmount;
        }

        // ── 计数与地址统计（全量 tick，无 skip）──
        state.tradeCount++;
        if (isBuy) state.buyCount++; else state.sellCount++;
        // ── T253 对倒钱包写点（2026-11-28 用户裁定「买笔占比>80 ∧ ≥0.02B wash≥4」
        //    门）：单笔 ≥0.02B 才记方向（小额去噪）；wallet=sender||trader；defer
        //    价格段 walletAddr 假值（NULL 回退 trader=聚合路由）跳过、applyWalletTick
        //    用真 sender 补跑恰一次（famous 计数同款双段）──
        if (!deferWallet && bnbAmount >= WASH_TICK_MIN_BNB && walletAddr) {
            let wd = state._washDirs.get(walletAddr);
            if (!wd) { wd = { b: false, s: false }; state._washDirs.set(walletAddr, wd); }
            if (isBuy) wd.b = true; else wd.s = true;
        }
        state.totalBuyBnb += isBuy ? bnbAmount : 0;
        state.totalSellBnb += isBuy ? 0 : bnbAmount;
        if (isBuy) state.totalBuyTokens += tokenAmount; else state.totalSellTokens += tokenAmount;
        // 跨 prune 全史累计（lifetime* 键原料，2026-11-26 캐시덕 案——实例级 Map 跨 prune 存活）
        {
            const lv = this._lifetimeVolumes.get(state.tokenAddress) || { buy: 0, sell: 0 };
            if (isBuy) lv.buy += bnbAmount; else lv.sell += bnbAmount;
            this._lifetimeVolumes.set(state.tokenAddress, lv);
        }
        // ── T315 续七 峰后流动性比原料（postPeakLiqPct）：自首笔 tick 起逐秒成交额（买+卖 BNB）累计。
        //    写点在价格段、不依赖 sender 真值 → 直推与两阶段喂食（deferWallet）每 tick 恰计一次
        //    （累加=订单无关，乱序回推收敛）；chainLate 旧行照计（流量段语义）。只累计首 10 分钟。
        //    ⚠prune 复流重注册 / 进程重启后首笔锚重置 → 逐秒表从零起（买点因子，买前短窗内评估）。
        if (bnbAmount > 0) {
            const sec = Math.floor((ts - state.firstTickAt) / 1000);
            if (sec >= 0 && sec <= POST_PEAK_LIQ_MAX_SEC) {
                if (!state._secVol) state._secVol = [];
                state._secVol[sec] = (state._secVol[sec] || 0) + bnbAmount;
            }
        }
        // ── T227d 任意买键推进（全量区写点——尘门豁免）：价格段 priceReliable 尘门
        //    （minPriceUpdateBnb 0.002）会把 famous 尘埃买整段滤掉（개구리씨 0xa38b 案
        //    03:38:08~03:39:08 六笔 0.00098 全丢 → anyBuy 停在 03:38:03 → 03:41:12 评估
        //    189s>180 出窗放走），而「只要有新入场」语义不限金额——挂全量区。defer 行
        //    walletAddr=假值（NULL 回退 trader=聚合路由）不在 roster=不误记，真 sender
        //    由 applyWalletTick 补跑段推进（幂等单调 max 双写无害）──
        if (isBuy && _famousCopyWallets && _famousCopyWallets.size > 0
            && walletAddr && _famousCopyWallets.has(walletAddr)) {
            if (state._famousAnyBuyLastAt === null || ts > state._famousAnyBuyLastAt) {
                state._famousAnyBuyLastAt = ts;
            }
        }
        // ── T228 smart 任意买键推进（T227d 逐行镜像——尘门豁免全量区）：smartHold
        //    状态臂「新入场」判据不限金额（smart 小单 0.02 以下更常见）──
        if (isBuy && _smartMoneyWallets && _smartMoneyWallets.size > 0
            && walletAddr && _smartMoneyWallets.has(walletAddr)) {
            if (state._smartAnyBuyLastAt === null || ts > state._smartAnyBuyLastAt) {
                state._smartAnyBuyLastAt = ts;
            }
        }
        // ── T228k 机器流环写点注：挂 _applyWalletAggregation（恰计一次段——直推
        //    路径 processTick !deferWallet 直调、defer 路径 applyWalletTick 补调，
        //    同段两次挂点会双写符号流）──
        // 全史路由买入累计（tradesRouterPct 分子，T70）：恒累计无窗无冻结——买点时刻
        // 实时值，慢热票 90s 后散户路由买盘照样抬升占比（与 early 窗冻结版对照）
        if (isBuy && tick.trader_address
            && AGGREGATOR_ROUTER_ADDRS.has(String(tick.trader_address).toLowerCase())) {
            state.totalRouterBuyBnb += bnbAmount;
            // T251b 纯 GMGN 形状门（2026-11-28 用户裁定「=100 纯 GMGN 的干掉」）：
            // GMGN 主路由买入额（gmgnRouterBuySharePct 分子）——router 买入全走
            // GMGN=单一入口包场（=100 形状，51 票零和烂票）；trader 层同源同写点
            if (String(tick.trader_address).toLowerCase() === GMGN_ROUTER_ADDR) {
                state.gmgnRouterBuyBnb += bnbAmount;
            }
        }

        // （earlyTrades* trader 层原料已随 T71 2026-10-26 删除——冻结窗慢热票失真，
        //  消费键换 tradesNetBuyRatio/tradesRouterPct 全史实时对）

        // 首块脉冲（母版首秒脉冲的 BSC 适配：首买 anchor 起 firstBlockWindowMs 窗内买入累计，
        // firstBlockBuyShare 原料；窗口冻结后才出值，防早期读数误导）
        if (isBuy) {
            if (state._firstBuyAt === null) state._firstBuyAt = ts;
            if (ts - state._firstBuyAt < this._fp.firstBlockWindowMs) state._firstBlockBuyBnb += bnbAmount;
        }
        // T313 续三 首块买入占总供应量 % 原料（2026-12-08 用户「拒绝第一个块买太多，能不能用供应量占比？」）：
        //   只在首个成交块（state.firstBlockNumber）的买入 tick 上累计 token 量——首块闭合即永久锁死、
        //   绝不随时间稀释（不会像 firstBlockBuyShare 那样写成触发条件后把买点推迟）。写点在价格段、
        //   不依赖 sender 真值 → 直推与两阶段喂食（deferWallet）每 tick 恰计一次且零回查延迟。
        if (isBuy && blockNumber !== null && blockNumber === state.firstBlockNumber) {
            state._firstBlockBuyTokens += Number(tokenAmount) || 0;
            // T334 首块买入额累计（BNB 口径；firstBlockBuyAmountSharePct 分子——首块买入额 ÷ 截至买点总买入额 ×100，
            //      与 firstBlockBuySupplyPct 同写点/同块口径；分母 totalBuyBnb 随后续买入增长=首块后买盘衰减）
            state._firstBlockBuyBnbAmount += bnbAmount;
        }
        if (tick.trader_address) {
            state.uniqueTraders.add(tick.trader_address);
            // uniqueTraders 是 classifier metrics 契约字段（与离线 classifyToken/
            // token-classifier 口径锁定）——刻意保留 trader 口径，勿混 wallet 聚合
        }
        // ── T280g/T288 担绑拉盘簇·价格段（直推 / defer 两路径都走：价格段按到达序喂，块闭合判据放这里）──
        //    买入 tick 所在块登记首笔时刻并推进「已见过的最大买入块号」；块号 < 最大买入块号 = 已闭合。
        //    钱包与金额在钱包段写入（_applyWalletAggregation——真实 sender 的唯一汇合点）。簇的判定
        //    「已闭合 ∧ 首笔 ≥ 首买锚 ∧ 钱包数/合计过线」在两个时点各判一次（块闭合时 / 钱包段更新时），幂等。
        if (isBuy && blockNumber !== null) this._bundleTrackBlock(state, blockNumber, ts);

        // ── T351 做市典型票豁免原料：每块总成交额（买+卖 BNB）累计（价格段写点——不依赖 sender 真值，
        //    直推 / 两阶段 defer 每 tick 恰计一次；同块累加序无关；链上迟到旧行照计=流量段语义）。
        //    读点=blockLiquidityMedBnb / blockLiquidityCv（_buildFactorMap）；mm_pure_pair_share 豁免判据源──
        if (blockNumber !== null && bnbAmount > 0) {
            if (!state._blockLiqMap) state._blockLiqMap = new Map();
            state._blockLiqMap.set(blockNumber, (state._blockLiqMap.get(blockNumber) || 0) + bnbAmount);
        }
        // ── P-20261222-0625-sellpoint-buy 当前块状态（curBlock* 四键）：价格段唯一写点、不依赖
        //    sender 真值（直推 / defer 每 tick 恰计一次）；流量口径同 _blockLiqMap（chainLate/outlier
        //    照计、只认当前/更大块号——迟到旧块 tick 不进当前块）；收盘只在 priceReliable 处更新。──
        this._updateCurBlockTick(state, blockNumber, isBuy, bnbAmount, ts);
        // ── T402 续四 首个大买入块锚定因子原料（价格段写点；每 tick 恰计一次）：块首笔 ts（min）+ 块 tick 计数 ──
        if (blockNumber !== null) {
            const _bfs = state._blockFirstTsAll;
            const _prevTs = _bfs.get(blockNumber);
            if (_prevTs === undefined || ts < _prevTs) _bfs.set(blockNumber, ts);
            state._blockTickCountAll.set(blockNumber, (state._blockTickCountAll.get(blockNumber) || 0) + 1);
        }

        // ── 链上序迟到判据（2026-10-14 鸡蛋案）：resolver 回查乱序让 FA 先吃晚块再吃早块，
        //    迟到旧价覆盖 currentPrice=fire 价 61% 低锚的根因。blockNumber+logIndex 复合水位
        //    （同块内 block_time 相同判不出倒挂——li=547 先喂 li=393 后到的 20ms 倒挂实测）；
        //    迟到 tick 计流量/滑窗照旧，跳过 outlier 判定与价格接受链；链证据缺失 fail-open ──
        //    T447：本块/priceOutlier 计算前移至 wallet 聚合段之前——新键数据面（非尘 ∧ !price_outlier）
        //    在唯一钱包段汇合点需要先拿到 outlier 判定；两段均不读 _recentPrices/_lastChainBlock，既有键逐位不变。
        const logIdx = tick.log_index != null ? Number(tick.log_index) : null;
        let chainLate = false;
        if (blockNumber !== null && logIdx !== null) {
            if (state._lastChainBlock !== null
                && (blockNumber < state._lastChainBlock
                    || (blockNumber === state._lastChainBlock && logIdx <= state._lastChainLogIdx))) {
                chainLate = true;
                this._stats.chainLateTicks = (this._stats.chainLateTicks || 0) + 1;
            } else {
                state._lastChainBlock = blockNumber;
                state._lastChainLogIdx = logIdx;
            }
        }

        // ── T184 聪明钱涌入状态机（smart-inflow 备选策略原料，写点①，SI-5 二修
        //    双向喂入）：famous∪smartmoney 名单钱包首笔 ≥inflowMinFirstBnb 买入建
        //    实体（同块同额镜像并入），卖出行扣减实体持仓（在场腿原料——用户语义
        //    「后者明知前者仍持仓接盘」：前序实体在链尾首买时刻净持仓 <首买量×
        //    inflowPresenceMinRatio=已离场，链断）。实体链达标（≥3 实体 ∧ 窗内 ∧
        //    strict 接力 ∧ 在场腿 ∧ 链额帽）锁存事件。实体价=行价（研究口径全量行），
        //    刻意挂在 chainLate 域外=迟到行照建实体（T133/T137/T183 在价格可靠块内
        //    会被迟到跳过，本状态机不依赖可靠价链）。T183 同款双段：defer 行
        //    walletAddr 假值跳过，wallet 段补跑恰一次 ──
        if (!deferWallet && blockNumber !== null
            && (isBuy ? bnbAmount >= this._fp.inflowMinFirstBnb : bnbAmount > 0)
            && walletAddr && this._isInflowWallet(walletAddr)) {
            this._noteSmartInflow(state, walletAddr, priceBnb, bnbAmount, tokenAmount, ts, blockNumber, isBuy);
        }

        // ── 价格离群判定（_acceptPrice 副作用窗：recentPrices 推窗；chainLate 跳过）──
        const priceOutlier = !chainLate && priceBnb > 0 && !this._acceptPrice(state, priceBnb);
        const priceReliable = !chainLate && priceBnb > 0 && !priceOutlier && bnbAmount >= this._fp.minPriceUpdateBnb;
        // P-20261222-0625-sellpoint-buy：当前块可靠价收盘（仅 priceReliable tick 更新；同块后到可靠价胜）
        if (priceReliable) this._updateCurBlockReliable(state, blockNumber, priceBnb, logIdx);

        // ── T447 early_pullback_hold_refined 数据面/可靠价判定 + 五新键价格段写点 ──
        // rowOutlier：行情行自带 price_outlier 布尔（回测/落库行）为权威；缺字段（实时 collector 行）
        // 用本引擎刚算出的 priceOutlier（与即将落库的 flag 同源）。显式 false + 本引擎 acceptPrice 拒绝行
        // 仍计入数据面（与静态扫描 prefBuy/prefSell 口径一致），但不进新键可靠价链（priceReliable 已拦）。
        const _eprRowOutlier = tick.price_outlier === true
            ? true
            : (priceOutlier === true && tick.price_outlier !== false);
        const _eprDataPlane = !_eprRowOutlier && priceBnb > 0 && bnbAmount >= EPR_DUST_BNB;
        const _eprReliable = priceReliable && !_eprRowOutlier;
        let _eprRowSeq = -1;
        if (_eprDataPlane) {
            _eprRowSeq = this._eprOnPriceRow(state, tick, { isBuy, bnbAmount, ts, priceBnb, newReliable: _eprReliable });
        }

        // ── wallet 聚合段（2026-10-14 鸡蛋案两阶段喂食抽出 → _applyWalletAggregation）：holders/
        //    K 组/TPA 基准/GMGN routedBuy/holderTrend 桶——全部依赖 sender 真值。defer 时整段
        //    推迟到 applyWalletTick 补喂（collector sender 回查完成后），价格段零 wallet 依赖 ──
        if (!deferWallet) {
            this._applyWalletAggregation(state, tick, {
                isBuy, bnbAmount, tokenAmount, blockNumber,
                eprDataPlane: _eprDataPlane, eprRowSeq: _eprRowSeq,
            });
        } else if (_eprDataPlane) {
            const _eprKey = this._eprTickKey(tick);
            if (!state._eprPendingWallet.has(_eprKey)) {
                state._eprPendingWallet.set(_eprKey, _eprRowSeq);
                state._eprPendingCount++;
            }
        }

        // ── 价格追踪（离群剔除；chainLate 时跳过——priceOutlier/_acceptPrice 已在 wallet 段前定值）──
        // pending fire 峰（2026-10-15 双口径）：与持仓峰同门同价流——任意接受价轨在此块、
        // 可靠价轨在下方 priceReliable 块；outlier/chainLate 天然不推进
        const _pend = state._pendingBuyFire;
        let priceAccepted = false;
        if (!chainLate && priceBnb > 0 && !priceOutlier) {
            priceAccepted = true;
            this._stats.pricesAccepted++;
            if (!state.firstPriceBnb) {
                state.firstPriceBnb = priceBnb; // 首 tick 价格 = earlyReturn 基准（旧契约 firstPrice 语义）
            }
            state.currentPriceBnb = priceBnb;
            state.lastPriceAt = ts;
            if (priceBnb > state.highestPriceBnb) {
                state.highestPriceBnb = priceBnb;
                state.highestPriceAt = ts;
            }
            // 持仓中的代币：推进 per-position 峰值（SinceLastBuy 族）
            for (const pos of state._positions.values()) {
                if (priceBnb > pos.highestPriceSinceBuyBnb) {
                    pos.highestPriceSinceBuyBnb = priceBnb;
                    pos.highestPriceSinceBuyAt = ts;
                }
                // T323 续二（2026-12-16 用户「希望放行的是代币刚发布不久，大型 fomo 后形成的尖刺」）：
                // 首次达到 40 BNB 市值（峰价×totalSupply）时的 token 年龄秒数（ts − createdAtMs）——
                // 写一次锁存（后续回落/再涨不覆写）；从未到达=null fail-closed。价格段任意接受价轨
                // （与 highestPriceSinceBuyBnb 同门同价流；outlier/chainLate 不推进）
                if (pos.mcap40TokenAgeSec == null && state.totalSupply > 0
                    && pos.highestPriceSinceBuyBnb * state.totalSupply >= _MEGA_CAP_MCAP_BNB) {
                    pos.mcap40TokenAgeSec = Math.max(0, (ts - state.createdAtMs) / 1000);
                }
                if (state.holderCount > pos.highestHoldersSinceBuy) {
                    pos.highestHoldersSinceBuy = state.holderCount;
                    pos.highestHoldersSinceBuyAt = ts;
                }
            }
            // fire→成交窗冲高（任意接受价轨 → highestPriceSinceBuyBnb 回填原料）
            if (_pend && priceBnb > _pend.peakAnyBnb) {
                _pend.peakAnyBnb = priceBnb;
                _pend.peakAnyAt = ts;
            }
            this._pushPriceSeriesPoint(state, ts);
        } else if (priceOutlier) {
            this._stats.pricesRejectedOutlier++;
        }

        // ── 可靠价链（回迁批 1：priceReliable 驱动秒桶/宽bar/峰值链/dd/ddConfirm/块链；
        //    chainLate 迟到 tick 不进链——秒桶/宽bar/峰值/块链全部只吃链上序递进的新价）──
        // T379 早期砸盘硬出口原料：直推路径（回测 / 非 defer 虚拟）在此记一笔全量 tick（含真 sender）；
        //   defer 路径价格段 sender 未定值，由 applyWalletTick 回推时补记（两条路径每 tick 恰记一次）
        if (!deferWallet) {
            this._noteSlamEvent(state, ts, blockNumber, logIdx, isBuy, bnbAmount, walletAddr, priceAccepted ? priceBnb : null);
        }
        let _postPeakReset = false; // T448 本 tick 若是新的可靠价全时峰 → 峰后买入累计器清零（峰 tick 本身不计）
        if (priceReliable) {
            state._relPriceBnb = priceBnb;
            // T334 首块最后一个可靠价（firstBlockNumber 块内末笔可靠价；firstBlockRiseFromLaunchPct 分子）
            if (blockNumber !== null && blockNumber === state.firstBlockNumber) {
                state._firstBlockLastRelPriceBnb = priceBnb;
            }
            if (state._relFirstPriceBnb === 0) { // 涨幅基准：首值冻结（priceBnb>0 由 priceReliable 保证，0 哨兵安全）
                state._relFirstPriceBnb = priceBnb;
                // T98 尘埃门固化：holderDustBnb ÷ 首可靠价 = token 域常量（此后不变——增量
                // 维护归纳等价的前提；按首价折算=「投入」口径，价格涨跌不扰动 holder 计数）。
                // 固化前已有钱包按 T=0 计数 → 此刻一次性全 map 重数纠正（每 token 一生恰一次
                // O(map)，P2a 每 tick 重数热点不受影响；_walletNetTokens 全史不裁 map 完整）。
                // holderDustBnb=0 显式关 → 不固化不重扫，恒等 holders
                if (this._fp.holderDustBnb > 0) {
                    state._holderDustTokens = this._fp.holderDustBnb / priceBnb;
                    state.holderCountExDust = 0;
                    for (const _net of state._walletNetTokens.values()) {
                        if (_net > state._holderDustTokens) state.holderCountExDust++;
                    }
                }
            }

            // T130 地板补丁（2026-11-09，67ad68e0/6efa11ce 案）：首笔买入可靠价
            // write-once 冻结——currentVsLaunchPct 的 launch 锚取 min(平台常量, 首买价)
            // （floorLaunchPriceBnb）。低开票首买价低于平台常量时以常量为地板会把
            // 整票涨幅系统性抬高（首 tick 即 +20%=low 档），位置门/价格门失真。
            // 只计 buy 腿；priceReliable 已滤尘/离群/chainLate——首买=首个过门可靠买价。
            // defer 两段喂食价格段同步到达（WSS 到达即喂）无乱序竞态；回放任意序
            // write-once 冻结收敛（与本块首可靠价同性质）。
            if (state._firstBuyPriceBnb === 0 && isBuy) {
                state._firstBuyPriceBnb = priceBnb;
                // T149 首笔交易时刻 write-once（ladder v23 首两波门年龄因子原料）：
                // 与 _firstBuyPriceBnb 同块同 write-once 语义（首个过门可靠买价时刻）。
                // 用当前 tick ts 而非 lastTickAt——后者在链上序推进段（后文）才更新，
                // 首 tick 时刻此处仍为 null
                state._firstTradeAtMs = ts;
            }

            // ── T134 滚动地板（2026-11-11 v100 族一 9/9 案 + launch 三方案调研，
            //    用户方案三「出现价格更低以其为准」）：launch 锚地板原料从 T130 的
            //    「首笔买入可靠价」推广为「≤t 滚动最低可靠价」——族一案主体是首买
            //    后运行期跌出新低而锚不动（idx2 -29.3%/idx192 -31.7%/idx180 -27.9%
            //    均 min 在首买后）。不限 BUY（sell 低价同样是真实成交价）；min 更新
            //    幂等 → defer 双段喂食（价格段 WSS 到达即喂，链序）与任意序回放
            //    均收敛；_minRelPriceBnb ≤ _firstBuyPriceBnb 恒成立（首买价也是
            //    可靠价之一）。发射点=currentVsLaunchPct / famous near_launch 计数
            //    （两处必须同锚，T133 立法）──
            if (state._minRelPriceBnb === 0 || priceBnb < state._minRelPriceBnb) {
                state._minRelPriceBnb = priceBnb;
            }

            // flap 惰性发行价拟合（live 新票缺口闭环）：launchPriceBnb 未注入（回填/registerToken 都无）时，
            // 攒首 ~35 笔可靠 tick（买+卖，priceReliable 已滤尘/离群/chainLate）→ 曲线反解 P₀ 落 state。
            // 每票一生只跑一次（launchPriceBnb 落定后条件恒 false）；four.meme 走 collector 链上读、
            // gang 无 P₀ 口径，这里只看 flap。token_amount>0 守卫（拟合除它）。
            if (!this._ignoreLaunchPriceBnb && state.platform === 'flap' && !(state.launchPriceBnb > 0)
                && state._launchFitTicks.length < 35 && tokenAmount > 0) {
                state._launchFitTicks.push({
                    trade_type: tick.trade_type,
                    bnb_amount: bnbAmount,
                    token_amount: tokenAmount,
                    price_bnb: priceBnb,
                });
                if (state._launchFitTicks.length >= 35) {
                    const p0 = this._fitFlapP0(state._launchFitTicks);
                    state._launchFitTicks = [];
                    if (p0 != null && p0 > 0) state.launchPriceBnb = p0;
                }
            }

            // ── T185 可靠价短窗动量原料（2026-11-18 用户立法 recoveryHold「正在
            //    回涨」判据载体：debounce 确认后低位+回涨=买点不卖）：可靠价链时序
            //    push（chainLate/outlier/尘已在 priceReliable 滤除=链序到达；defer
            //    只迟 wallet 段，价格段 WSS 到达即喂不受影响）。读点发射
            //    chg5Pct/chg10Pct/chg30Pct；_pruneRelPriceTrend 摊销裁剪（65s 窗
            //    三键共用原料，2× 窗余量）──
            state._relPriceTrend.push({ ts, price: priceBnb, blk: blockNumber });
            // T387 坑位反弹状态机更新（可靠价流；写点价格段=直推/defer 每 tick 恰计一次）
            this._updateDipState(state, ts, priceBnb);
            // ── T249 有交易块末价链（2026-11-28 用户裁定「要看买点之前有交易的 10 个块
            //    增长情况……不能只看时间」——时间窗对冷票失真：0x5287 案 fire 前 30s
            //    只有 3 笔买、时间窗 chg30=+13.9 照过，块窗键 null fail-closed 拦）：
            //    同块多笔只更新末价、新块 push；末价语义=块内到达序最后一笔可靠价
            //    （与 _relPriceTrend 到达序同款——defer 价格段 WSS 到达即喂≈链序）；
            //    摊销裁剪保留最近 TRADED_BLOCK_KEEP 块（chg20 需 21 块，2× 余量）──
            {
                const blkChain = state._tradedBlockPrices;
                const lastB = blkChain.length ? blkChain[blkChain.length - 1] : null;
                if (lastB && lastB.blockNumber === blockNumber) {
                    lastB.ts = ts;
                    lastB.price = priceBnb;
                } else {
                    blkChain.push({ blockNumber, ts, price: priceBnb });
                    state._tradedBlockCount++;
                    this._tradedBlockCountsByToken.set(tokenAddress, state._tradedBlockCount);
                    if (blkChain.length > TRADED_BLOCK_PRUNE_AT) {
                        blkChain.splice(0, blkChain.length - TRADED_BLOCK_KEEP);
                    }
                }
            }
            // PT45 陡升历史最大（写点单调 max——历史陡升不随窗滑出回退）
            state._max5sRisePct = _max5sRiseOfLast(state._relPriceTrend, state._max5sRisePct);
            // T279 全史急跌窗最大跌幅 %（写点单调 max——以本笔为窗末评估一次，全史锁存不回退）
            state._max10sDropPct = _max10sDropOf(state._relPriceTrend, state._max10sDropPct);
            this._pruneRelPriceTrend(state, ts);
            // T245 回调族增量（drawdown 口径，写点单调累计——zigzag legs 依赖
            // _relPriceTrend 保留窗（600s），币安伙伴案 4 段回调发生在 fire 前
            // 11 小时早被裁剪致 pullN=0；本累计不随窗滑出）：峰回撤 ≥TREND_SWING_PCT
            // 计一次回调并重置峰=当前价（下次创新高再开新峰）
            if (state._trendRunMaxPrice > 0 && priceBnb < state._trendRunMaxPrice) {
                const dd = ((state._trendRunMaxPrice - priceBnb) / state._trendRunMaxPrice) * 100;
                if (dd >= TREND_SWING_PCT) {
                    state._trendPullbackN++;
                    if (dd > state._trendMaxPullbackPct) state._trendMaxPullbackPct = Math.round(dd * 100) / 100;
                    state._trendRunMaxPrice = priceBnb;
                }
            }
            if (priceBnb > state._trendRunMaxPrice) state._trendRunMaxPrice = priceBnb;

            // ── 名单因子（回迁批 3.3）：smart_bot 名单内地址的可靠买额累计
            //   （参与=累计 buyBnb ≥ smartBotMinBuyBnb，对齐挖掘 qualify 口径；母版 _smartBotBuySol→BNB。
            //    只累不减：卖出不清——"参与过"留痕；名单 null（未加载/失败）整段跳过=因子恒 0 fail-open）
            //   defer 时价格段 walletAddr=sender 未知的假值（NULL 回退 trader）——跳过，
            //   由 wallet 段 applyWalletTick 用真 sender + price_accepted 透传补跑
            if (!deferWallet && isBuy && _smartBotWallets && walletAddr && _smartBotWallets.has(walletAddr)) {
                state._smartBotBuyBnb.set(walletAddr,
                    (state._smartBotBuyBnb.get(walletAddr) || 0) + bnbAmount);
            }

            // ── T133 famous near_launch 入场计数（2026-11-10 用户立法「买入后有
            //    famous 钱包在 near_launch 区间内入场，立即全部卖出」——卖臂
            //    sinceEntryFamousNearLaunchBuys 的全史计数器写点①）：famous roster
            //    钱包的可靠价买入，且该笔价格落在 near_launch 区间（curVs ∈
            //    (+10,+40]，BP43 六桶界）才计数。defer 行 walletAddr=sender 未知的
            //    假值——跳过，由 wallet 段 applyWalletTick 补跑（smartBot 同款双段）。
            //    直推路径（回放/回测）sender 已在行上=本段直计，补跑段不触发
            //   （smartBotEligible 仅 defer 路径置位）→ 每 tick 恰计一次 ──
            if (!deferWallet && isBuy && _famousCopyWallets && _famousCopyWallets.size > 0
                && walletAddr && _famousCopyWallets.has(walletAddr)) {
                this._countFamousNearLaunchBuy(state, priceBnb, bnbAmount);
            }

            // ── T137 famous 大买/卖出流（KOL HOLD 两键原料，写点①）：famous roster
            //    钱包买入 ≥famousBigBuyBnb 记最后时刻（sinceLastFamousBigBuySec——
            //    HOLD 触发口径「120s 内有 ≥0.1B 买」的载体）；famous 卖行进事件环
            //    （recentFamousSellBnb——释放臂「60s 内卖出合计 ≥0.2」原料）。
            //    T133 同款双段：defer 行 walletAddr 假值跳过，wallet 段补跑恰一次 ──
            if (!deferWallet && _famousCopyWallets && _famousCopyWallets.size > 0
                && walletAddr && _famousCopyWallets.has(walletAddr)) {
                this._noteFamousFlow(state, isBuy, bnbAmount, ts);
                // T161 famous 发行价上方域流（famous-trim 两段减仓卖臂原料，写点①；
                // priceBnb=本块可靠价——区间判定与 T133 同锚同呈现口径）
                this._noteFamousLaunchZoneFlow(state, priceBnb, isBuy, bnbAmount);
            }

            // ── T183 聪明钱大买/卖出流（smartHold 卖出过滤臂原料，写点①）：smartmoney
            //    roster 钱包买入 ≥smartBigBuyBnb（0.02，刻意低于 famous 0.1——GMGN
            //    smartmoney 流钱包单笔规模小于 KOL）记最后时刻；卖行进事件环。
            //    T133/T137 同款双段：defer 行 walletAddr 假值跳过，wallet 段补跑恰一次。
            //    不依赖价格区间（HOLD 关心「还在入场」行为本身，_noteFamousFlow 同款）──
            if (!deferWallet && _smartMoneyWallets && _smartMoneyWallets.size > 0
                && walletAddr && _smartMoneyWallets.has(walletAddr)) {
                this._noteSmartFlow(state, isBuy, bnbAmount, ts);
            }

            // ── famous_departure_pit（PT37）臂 A 写点①（2026-11-25 用户裁定）：
            //    famous 名单全史累计买入（不判价——低价参与即证据）；defer 行
            //    walletAddr=sender 未知假值跳过，wallet 段补跑恰一次（T133 同款
            //    双段防双计）──
            if (!deferWallet && isBuy && walletAddr) {
                this._noteFamousLifetimeBuy(state, walletAddr, bnbAmount, ts);
                this._noteSmartLifetimeBuy(state, walletAddr, bnbAmount);
                // PT45 前 10s 买额累计（famous 早期占比原料；defer 行 walletAddr 假值
                // 跳过，wallet 段补跑恰一次——T133 同款双段防双计）
                if (tick.timestamp - state.createdAtMs <= 10000) {
                    state._earlyBuyBnb = (state._earlyBuyBnb || 0) + bnbAmount;
                    if (_famousCopyWallets && _famousCopyWallets.has(walletAddr)) {
                        state._earlyFamousBuyBnb = (state._earlyFamousBuyBnb || 0) + bnbAmount;
                    }
                }
            }

            // ── 分类器 running 标量（回迁批 3.1：OPB 专用；与 token-classifier computeTickMetrics 同口径）──
            // USD 峰快照：仅在新 BNB 峰 tick 覆写（对齐离线「highestPriceUsd 在 BNB 峰 tick 处快照」；
            // 峰 tick 缺 USD → 0，其后非峰 tick 不回填——保守方向与离线一致）
            // P2b：该 if 只写 USD 快照不写 Bnb 峰（BNB 峰链在下方可靠价峰值链，因子原料不动）
            if (this._maintainCls && priceBnb > state._relHighestPriceBnb) {
                state._relHighestPriceUsd = Number(tick.price_usd) > 0 ? tick.price_usd : 0;
            }
            // afterFirst9s（ts ≥ firstTickAt+9s；母版扣前3s=7.5 slot 的 BSC 3 block 版）达标 tick 的
            // peak + 峰值前 min（砸盘地板在峰值后不计入 min；创新高时锁定 running min 为分母）
            // P2b：afterFirst9s 族仅 OPB 分类路径消费（high_mcap_wash ratio），零读跳过
            if (this._maintainCls && state.firstTickAt !== null
                && ts - state.firstTickAt >= this._fp.clsFirstWindowMs) {
                state._afterFirst9sReliableCount++;
                if (priceBnb < state._runningMinAfterFirst9sBnb) state._runningMinAfterFirst9sBnb = priceBnb;
                if (priceBnb > state._afterFirst9sPeakPriceBnb) {
                    state._afterFirst9sPeakPriceBnb = priceBnb;
                    state._beforeFirst9sPeakMinBnb = state._runningMinAfterFirst9sBnb;
                }
            }

            // 墙钟秒收盘桶（空秒跳过；已闭合秒序列 = 因果口径 RSI 原料）
            const _sec = Math.floor(ts / 1000);
            if (state._secCurrent === null) {
                state._secCurrent = { sec: _sec, close: priceBnb };
            } else if (_sec > state._secCurrent.sec) {
                state._secCloses.push(state._secCurrent.close);
                if (state._secCloses.length > this._fp.secRsiMaxBars) state._secCloses.shift();
                state._secCurrent = { sec: _sec, close: priceBnb };
            } else if (_sec === state._secCurrent.sec) {
                state._secCurrent.close = priceBnb; // 同秒末笔覆盖
            }

            // 宽 bar（5m）收盘桶（E5 RSI 阶梯：5m=rich-js RSI 卖臂同档节奏。
            // 三段式：开桶/闭桶推 close/同桶末笔覆盖；Rt 实时口径由读取侧拼 _barNmCurrent.close）
            const _bar5m = Math.floor(_sec / 300);
            if (state._bar5mCurrent === null) {
                state._bar5mCurrent = { bar: _bar5m, close: priceBnb };
            } else if (_bar5m > state._bar5mCurrent.bar) {
                state._bar5mCloses.push(state._bar5mCurrent.close);
                if (state._bar5mCloses.length > this._fp.bar5mRsiMaxBars) state._bar5mCloses.shift();
                state._bar5mCurrent = { bar: _bar5m, close: priceBnb };
            } else if (_bar5m === state._bar5mCurrent.bar) {
                state._bar5mCurrent.close = priceBnb;
            }

            // 可靠价峰值链（新链专用；与既有 highestPriceBnb 任意接受价口径双轨并行。
            // _relHighestAt/_relHighestPriceBnb 供 OPB peakTime、cls prune、crashSpeed/秒速回撤族消费）
            if (priceBnb > state._relHighestPriceBnb) {
                state._relHighestPriceBnb = priceBnb;
                state._relHighestAt = ts;
                // T448 新峰 → 峰后买入流动性累计器清零重计（峰 tick 本身不计入峰后）
                state._postPeakBuyBnb = 0;
                state._postPeakBuyCnt = 0;
                state._postPeakSmallBuyBnb08 = 0;
                state._postPeakSmallBuyCnt10 = 0;
                _postPeakReset = true;
            }
            // fire→成交窗冲高（可靠价轨 → peakProfitPct 回填原料；0 哨兵起算只吃窗内可靠价）
            if (_pend && priceBnb > _pend.peakRelBnb) {
                _pend.peakRelBnb = priceBnb;
            }

            // ── 单块跌幅链（相邻块收盘对 + 块内瞬时；block 单调 guard，迟到/回退 tick 忽略）──
            if (blockNumber !== null) {
                if (state._curBlock === null || blockNumber > state._curBlock) {
                    if (state._curBlock !== null) {
                        // 结算上一对相邻块收盘跌幅（两收盘都在才成立；断链 _prevBlockClose=null 跳过）
                        if (state._curBlockClose !== null && state._prevBlockClose !== null
                            && state._prevBlockClose > 0) {
                            const _blockDrop = (state._prevBlockClose - state._curBlockClose)
                                / state._prevBlockClose * 100;
                            if (_blockDrop > 0
                                && (state._maxBlockDropPct === null || _blockDrop > state._maxBlockDropPct)) {
                                state._maxBlockDropPct = _blockDrop;
                            }
                        }
                        // T395 单块涨幅（相邻块收盘对：正涨幅更新全史最大值 + 记入近窗环；
                        //   与 _blockDrop 同结算点同口径，环内时间戳=本笔（结算时刻）ts，
                        //   读取侧按 now 过滤 BLOCK_RISE_RECENT_WINDOW_MS——as-of 禁 Date.now）
                        if (state._curBlockClose !== null && state._prevBlockClose !== null
                            && state._prevBlockClose > 0) {
                            const _blockRise = (state._curBlockClose - state._prevBlockClose)
                                / state._prevBlockClose * 100;
                            if (_blockRise > 0) {
                                if (state._maxBlockRisePct === null || _blockRise > state._maxBlockRisePct) {
                                    state._maxBlockRisePct = _blockRise;
                                }
                                state._blockRiseRing.push({ ts, pct: _blockRise });
                            }
                        }
                        {
                            const _riseCutoff = ts - BLOCK_RISE_RECENT_WINDOW_MS;
                            while (state._blockRiseRing.length && state._blockRiseRing[0].ts < _riseCutoff) {
                                state._blockRiseRing.shift();
                            }
                        }
                        state._prevBlockClose = state._curBlockClose;
                        // T117 块收盘环（recentBlockDropPct 原料，2026-11-05）：结算上块时
                        // push 已闭合收盘，保最近 4 块；无可靠价块（收盘 null）不入环
                        if (state._curBlockClose !== null) {
                            state._blockCloseRing.push(state._curBlockClose);
                            if (state._blockCloseRing.length > 4) state._blockCloseRing.shift();
                        }
                    }
                    state._curBlock = blockNumber;
                    state._curBlockClose = null;
                    state._curBlockHigh = null;
                }
                if (blockNumber === state._curBlock) {
                    state._curBlockClose = priceBnb;
                    if (state._curBlockHigh === null || priceBnb > state._curBlockHigh) {
                        state._curBlockHigh = priceBnb;
                    } else if (state._curBlockHigh > 0) {
                        // 块内瞬时回落（同块高点→当前）
                        const _intraDrop = (state._curBlockHigh - priceBnb) / state._curBlockHigh * 100;
                        if (state._maxBlockDropPct === null || _intraDrop > state._maxBlockDropPct) {
                            state._maxBlockDropPct = _intraDrop;
                        }
                    }
                }
            }
        }

        // ── T448 峰后买入流动性质量原料（价格段唯一写点、不依赖 sender 真值 → 直推 / defer 每 tick 恰计一次）：
        //   峰 tick（新可靠价最高点）不计；之后非 chainLate 的买单累计至首 600s（与 postPeakLiqPct 同窗）。
        if (!chainLate && !_postPeakReset && state._relHighestPriceBnb > 0 && isBuy && bnbAmount > 0
            && state.firstTickAt !== null && ts - state.firstTickAt <= POST_PEAK_LIQ_MAX_SEC * 1000) {
            state._postPeakBuyBnb += bnbAmount;
            state._postPeakBuyCnt += 1;
            if (bnbAmount < POST_PEAK_SMALL_BUY_BNB_LINE) state._postPeakSmallBuyBnb08 += bnbAmount;
            if (bnbAmount < POST_PEAK_SMALL_BUY_CNT_LINE) state._postPeakSmallBuyCnt10 += 1;
        }

        // ── 滑窗速率原料（附价可靠性/块号，供 trend/crash 窗扫描；既有 5min 摊销窗不变）──
        state._recentTicks.push({ ts, isBuy, bnb: bnbAmount, priceBnb, priceReliable, blockNumber });
        this._pruneRecentTicks(state, ts);

        // ── 分类器轨迹（回迁批 3.1：OPB/离线挖掘共用 slim shape，全量 tick 记录——
        //    大额断流/活跃度判定需全 tick，价格判定由消费方按 priceReliable 过滤。
        //    母版 recentTicks 同构：peak 后动态保留（见 _pruneClsTicks），与速率滑窗分离互不干扰）──
        // P2b：分类器轨迹维护仅 OPB 消费（idle/bigTickIdle 触发 + 分类时刻读 _clsTicks），
        // 关闭时跳过 push/lastBigTickAt/prune（含窗满后 slice(1500) 新数组分配）
        if (this._maintainCls) {
            state._clsTicks.push({
                ts, isBuy, bnbAmount, priceBnb,
                priceUsd: Number(tick.price_usd) > 0 ? tick.price_usd : null,
                blockNumber, priceReliable,
            });
            if (bnbAmount >= this._fp.clsBigTickBnb) state._lastBigTickAt = ts;
            this._pruneClsTicks(state, ts);
        }

        // ── 市场截面：全量 tick 口径累积（流量环 + 笔数 + 参与钱包 + registry 价格/存活推进 +
        //    FIFO 写时裁剪；市场状态与挂载策略无关。尘 tick 计流量不计价——priceReliable 守卫，S8。
        //    实时两阶段喂食价格段 defer：sender 未定（walletAddr 回退 trader=路由），钱包集合
        //    不计，由 applyWalletTick 的 _marketOnWalletTick 用真 sender 补计恰一次）──
        this._marketOnTick(tokenAddress, ts, isBuy, bnbAmount, priceBnb, priceReliable,
            deferWallet ? null : walletAddr);

        // ── T117 t7 静默段状态机（2026-11-05）：跌到底沉寂后突然放量。本段与价格段
        //    同点（两阶段喂食 wallet 段不进此——每笔链上 tick 恰一次），刻意在
        //    lastTickAt 更新**前**判 gap（更新后 ts−max 恒 ≤0 永不触发）。gap ≥ 阈值
        //    即定格 quietSpanMs + 重置 surge 波（起点=本笔苏醒 ts，本笔买入随后计入）；
        //    不达标 gap 不覆盖旧段证据（沉寂过的票隔几笔小活动再评仍可见「最近一次
        //    长静默段」）。surge 累计带 ts guard：defer 乱序晚到的旧行（ts < 波起点）
        //    不污染新波 ──
        if (state.lastTickAt !== null && ts - state.lastTickAt >= this._fp.quietThresholdMs) {
            state._quietSpanMs = ts - state.lastTickAt;
            state._quietSurgeStartTs = ts;
            state._quietSurgeBuyBnb = 0;
            state._quietSurgeSellBnb = 0;
            // T214（2026-11-22 LAB 案）：定格出口行（=本笔苏醒 tick）可靠价——
            // quietExitVsLaunchPct 分子。价格族仅可靠价：出口行 outlier/无可靠价 →
            // null（宁 null 不冒充，该段出口价不可知）
            state._quietExitPriceBnb = (priceReliable === true && priceBnb > 0) ? priceBnb : null;
            // T225（2026-11-23 用户时序版独舞快照）：出口时刻四键定格——活跃段唯一大户
            // /尾窗新买(剔 latch 自买)/卖收尾/latch 留仓。原料=_walletEvents 环
            // （wallet 段 per-tick 恰一次 push，600s 裁剪）；latch 此刻可能未建
            // （defer 价格段先行）→ 留仓/剔除逻辑按 null 容忍（fail-closed 方向）。
            state._quietExitSnap = this._snapshotQuietExit(state, ts);
        }
        if (state._quietSurgeStartTs !== null && ts >= state._quietSurgeStartTs) {
            // T225 四修：波内买入/卖出分开累计（对倒拦截：拉盘买单与卖单同 slot 绑定
            // =ZEC 0x5bd4…7777 案用户裁定「这种形态应该被拦截」）
            if (isBuy) state._quietSurgeBuyBnb += bnbAmount;
            else state._quietSurgeSellBnb += bnbAmount;
        }

        // ── T244 burst 波状态机（活跃度 pointType 原料，2026-11-26）：静默阈 30s（CD422
        //    burst 族同线）——与上面 t7 quiet 族（阈 quietThresholdMs 缺省 60s）是两套独立
        //    状态：quiet 族的阈值/波重置被 T225 独舞腿与类型消费，不能为 burst 调低；标定
        //    实证 Jev burst 票约四成静默不足 60s，60s 阈只能召回一半。判 gap 同样在
        //    lastTickAt 更新前；ts guard 同款（defer 乱序晚到旧行不污染新波）──
        if (state.lastTickAt !== null && ts - state.lastTickAt >= BURST_STALL_GAP_MS) {
            state._burstStallMs = ts - state.lastTickAt;
            state._burstWaveStartTs = ts;
            state._burstWaveBuyBnb = 0;
            state._burstWaveSellBnb = 0;
            state._burstWaveBuyN = 0;
        }
        if (state._burstWaveStartTs !== null && ts >= state._burstWaveStartTs) {
            if (isBuy) {
                state._burstWaveBuyBnb += bnbAmount;
                state._burstWaveBuyN += 1;
            } else {
                state._burstWaveSellBnb += bnbAmount;
            }
        }

        // Math.max 防回拨（2026-10-14 鸡蛋案）：迟到旧 tick 的 ts 会把 lastTickAt 拉回
        // （实测 50.0→48.0 → idleSecSinceLastTick 虚高 3.593 假断流触发 P11 全清）
        const _prevTickAt = state.lastTickAt;
        state.lastTickAt = state.lastTickAt === null ? ts : Math.max(state.lastTickAt, ts);
        // T280c 全史最长 tick 静默（2026-12-01 用户裁定冷寂坑形状「本质上临近买入存在一段
        // [≥5 分钟断流] 就可以。但是这些票，我觉得一半根本没空窗，就是活跃度降低了」——
        // 近窗活跃度键（act15/30/60）只量「现在冷」，量不出「曾经死寂过」；本键=fire 前
        // 历史上任意一段最长 tick 间隔的单调锁存（防回拨：只认 ts > lastTickAt 的新 tick
        // 的间隔——迟到旧 tick 不产生假 gap）。首笔 tick 无前笔 → 不更新（保持 null）
        // T358 最近一个 tick 间隔秒数（当前 tick 与上一 tick 的 ts 差；同秒=0；乱序回推
        // 的迟到旧 tick 不更新——防假 gap）。做市买点帧门 mm_tail_quiet 展示键
        if (_prevTickAt !== null && ts >= _prevTickAt) state._lastTickGapSec = (ts - _prevTickAt) / 1000;
        if (_prevTickAt !== null && ts > _prevTickAt) {
            const _gapSec = (ts - _prevTickAt) / 1000;
            if (state._maxTickGapSec === null || _gapSec > state._maxTickGapSec) state._maxTickGapSec = _gapSec;
            // T405：空窗开始前累计交易 >20 笔才计入（前 20 笔内为前期薄盘豁免）；state.tradeCount 已含当前恢复笔
            if ((state.tradeCount - 1) > TICK_GAP_AFTER_EARLY_TRADES
                && (state._maxTickGapAfter20TradesSec === null || _gapSec > state._maxTickGapAfter20TradesSec)) {
                state._maxTickGapAfter20TradesSec = _gapSec;
            }
            // T392：≥300s 长断档结束时刻（本笔=恢复首笔 tick）；high_hold_long_gap 恢复期豁免原料
            if (_gapSec >= LONG_TICK_GAP_RECORD_MIN_SEC) state._lastLongTickGapEndAt = ts;
        }

        // ── T118/T233 断流足额门水位（0x48ce 案 2026-11-05 用户指令「这个级别的交易就
        //    给忽略掉吧，至少 0.02 吧」+ 2026-12-03 用户「断流判定改一下，55 秒窗口出现的
        //    交易总额大于一定阈值即可，不一定非要一个交易」）：微量成交不算流动性证据——
        //    从上次推水位后累计 bnbAmount（buy+sell 都算），累计 ≥ 阈值才推 lastSubstantialTickAt
        //    并重置累计（小交易凑够也算有交易流，不再要求单笔达标）。与 lastTickAt 同点同
        //    Math.max 防回拨；阈值 null（缺省）= 水位恒 null，零消费者零影响 ──
        if (this._substantialTickBnb != null) {
            // 累计窗口过期（超过 55s 未达标）→ 重置累计，避免跨窗凑额（严格「55 秒窗口」语义）
            if (state._recentCumStartTs != null && ts - state._recentCumStartTs > 55000) {
                state._recentCumBnb = 0;
                state._recentCumStartTs = ts;
            }
            state._recentCumBnb = (state._recentCumBnb || 0) + bnbAmount;
            if (state._recentCumStartTs == null) state._recentCumStartTs = ts;
            if (state._recentCumBnb >= this._substantialTickBnb) {
                state.lastSubstantialTickAt = state.lastSubstantialTickAt === null
                    ? ts : Math.max(state.lastSubstantialTickAt, ts);
                state._recentCumBnb = 0;
                state._recentCumStartTs = ts;
            }
        }

        // ── 因子构建与事件发射 ──
        let factors = null;
        if (emitFactors) {
            factors = this._buildFactorMap(state, ts);
            if (factors) {
                this._stats.factorsEmitted++;
                this.emit('factorsUpdated', {
                    tokenAddress,
                    factors,
                    tick: {
                        token_address: tokenAddress,
                        trade_type: tick.trade_type,
                        price_bnb: priceBnb,
                        price_usd: tick.price_usd || null,
                        block_number: blockNumber, // TPA blocks 时间门用（回迁批 4；null=本 tick 无块证据）
                        timestamp: ts,
                        // 链上标识透传（T109 卖确认 tick 去重）：两段喂食（价格段/wallet 段）
                        // 对同一笔 tick 各 emit 一次，消费侧按 tx_hash:log_index 去重防证据双计
                        tx_hash: tick.tx_hash || null,
                        log_index: tick.log_index != null ? tick.log_index : null,
                    },
                    tokenState: state,
                });
            }
        }

        return { factors, priceAccepted, priceOutlier };
    }

    /**
     * wallet 聚合段（2026-10-14 鸡蛋案两阶段喂食自 processTick 抽出，逐行原样迁移）：
     * holders 净持仓/holderCount（P2a 增量维护单写点）/TPA 双 map/GMGN routedBuy/
     * K 组/holderTrend 桶——全部依赖 sender 真值（wallet 口径，sender||trader）。
     * 两个调用方：processTick 非 defer（行序与抽出前 bit 一致——wallet 段先于价格段）；
     * applyWalletTick defer 补喂（blockNumber 归桶，晚到不错桶；holderCount 任意序重放
     * 收敛同终值——P2a 归纳等价性保证）。
     * @param {Object} vars - { isBuy, bnbAmount, tokenAmount, blockNumber, smartBotEligible, deferred }
     *   smartBotEligible：defer 补跑时 true=价格段跳过的 smartBot 累计在此补（priceReliable
     *   由 applyWalletTick 按 price_accepted 透传重算）；非 defer 调用恒 undefined=不跑（价格段原位已跑）。
     *   deferred：true=defer 补喂（holderTrend 走事件缓冲+重放）；缺省=非 defer 正序路径
     */
    /**
     * 买入块表（T298 bundleBlockDensityPct / T299 续 bundle2WalletBnbSharePct 的共同原料）——按块号闭合、
     * 订单无关（T313 续十九，2026-12-11；候选 C 臂 mm_pure_pair_share 落地前修）。
     * 原实现 = 「当前打开块」标量（块号 / 钱包 Set / 合计 BNB / 含大额）：钱包段到达的块号一变就闭合当前块。
     * 直推路径（回测 / 无 resolver）下钱包段按链上序到达，没有问题；实时两阶段喂食下 sender 解析有快慢路，
     * 相邻块的钱包段会交错到达（块 101 的钱包段晚于块 102）→ 链上最新块被提前闭合（只带了先到的那部分钱包）、
     * 真正较早的块反而成了「开着的块」永不计入：同一批 tick，链上序读 40、乱序回推读 66.67（事故现场反证在
     * test/_test_mm_pure_pair_arm.cjs B8）。而 bundle2WalletBnbSharePct >= 60 是普通做市币类型判据的子句、
     * >= 92 是 mm_pure_pair_share 臂的判据——实盘 / 虚拟读数与回测有差。
     * 现行：per-token 块表 Map<块号, {bnb, wallets, large, judged, bundle, two}> + 最大买入块号。
     *   - 更大的买入块号到达 → 此前的最大块闭合（判定一次并计入累计）；与原实现「新块号到达即闭合上一块」同刻。
     *   - 块号 < 最大买入块的 tick（晚到的钱包段）落在已闭合的块里：本块已计过 → 按当前内容重判并做差量修正；
     *     没计过（它从没当过最大块）→ 立即闭合计一次。
     *   - 闭合块 = 块号 < 最大买入块；最大买入块本身开着不计（与原实现相同）。
     *   直推 / 链上序下每块的判定时刻、内容与累计的加法序列同原实现逐位相同（回测结果不变）。
     *   ⚠块表不裁剪（与 _blockBuyWalletsAll 同款全史不裁）：裁掉老块后再来极晚的钱包段会把它当新块重计一次
     *   （块数与 BNB 双计）；一个 token 的买入块数有限，内存可接受。
     *   写点只在钱包段（_applyWalletAggregation——直推 / defer 补喂的唯一汇合点），只认买入额 >=
     *   earlyUniformDustBnb 的买单（原门槛不变）。
     */
    _buyBlockTrack(state, bn, walletAddr, bnbAmount) {
        if (!state._buyBlocks) {
            state._buyBlocks = new Map();
            state._buyMaxBlock = null;
            state._buyBlockWinRing = [];
        }
        if (state._buyMaxBlock === null || bn > state._buyMaxBlock) {
            const prev = state._buyMaxBlock;
            state._buyMaxBlock = bn;
            if (prev !== null) this._buyBlockJudge(state, prev);
        }
        let e = state._buyBlocks.get(bn);
        if (!e) {
            e = { bnb: 0, wallets: new Set(), large: false, judged: false, bundle: false, two: false };
            state._buyBlocks.set(bn, e);
        }
        const before = e.judged ? this._buyBlockContrib(e) : null;
        e.bnb += bnbAmount;
        e.wallets.add(walletAddr);
        if (bnbAmount >= 0.3) e.large = true;
        if (bn < state._buyMaxBlock) {
            // 晚到的钱包段落在已闭合的块里
            if (!e.judged) {
                e.judged = true;
                const c = this._buyBlockContrib(e);
                e.bundle = c.bundle; e.two = c.two;
                this._buyBlockApply(state, c, null);
                this._registerClosedBuyBlock(state, bn);
            } else {
                const after = this._buyBlockContrib(e);
                this._buyBlockApply(state, after, before);
                e.bundle = after.bundle; e.two = after.two;
            }
        }
    }

    _buyBlockJudge(state, bn) {
        const e = state._buyBlocks.get(bn);
        if (!e || e.judged) return;
        e.judged = true;
        const c = this._buyBlockContrib(e);
        e.bundle = c.bundle; e.two = c.two;
        this._buyBlockApply(state, c, null);
        this._registerClosedBuyBlock(state, bn);
    }

    /** T363 已闭合买入块窗口登记：按块号升序维护最近 BUY_BLOCK_WIN_N 个闭合买入块（订单无关：
     *  只按块号排序，晚到钱包段对已入环块的值修正由读点现读 _buyBlocks 活值体现，无需额外更新）。 */
    _registerClosedBuyBlock(state, bn) {
        const b = Number(bn);
        if (!Number.isFinite(b)) return;
        const ring = state._buyBlockWinRing || (state._buyBlockWinRing = []);
        if (ring.includes(b)) return;
        if (ring.length >= BUY_BLOCK_WIN_N && b <= ring[0]) return;
        ring.push(b);
        ring.sort((a, c) => a - c);
        while (ring.length > BUY_BLOCK_WIN_N) ring.shift();
    }

    /** T363 bundle2WalletBnbShareWinPct：最近 BUY_BLOCK_WIN_N 个已闭合买入块（排除当前最大未闭合块）
     *  中「同块 ≥2 钱包」块的 BNB 占比 ×100；无闭合买入块 → null（fail-closed）。块内金额/钱包数
     *  现读 _buyBlocks 活值（晚到钱包段差量修正自然反映）。O(16)。 */
    _buyBlockWinSharePct(state, windowN = 16) {
        const ring = state._buyBlockWinRing;
        if (!ring || !ring.length || !state._buyBlocks) return null;
        const use = ring.length > windowN ? ring.slice(ring.length - windowN) : ring;
        let tot = 0, two = 0;
        for (const bn of use) {
            const e = state._buyBlocks.get(bn);
            if (!e) continue;
            tot += e.bnb;
            if (e.wallets.size >= 2) two += e.bnb;
        }
        return tot > 0 ? parseFloat((100 * two / tot).toFixed(2)) : null;
    }

    /** T363 tradedBlkWin30s：近 30 秒内有（非尘）成交的 distinct 块数。原料 _actBlockTs
     *  （活动事件环同写点：块号→最近事件 ts；写点摊销裁剪 >60s 旧块）；now 由调用方传入
     *  （禁 Date.now）；空 → 0（有证据零值，裸比较 <8 为 false fail-closed）。 */
    _tradedBlkWin30s(state, now) {
        return this._tradedBlkWin(state, now, TRADED_BLK_WIN30S_MS);
    }

    /** T363 修订：近 60 秒内有（非尘）成交的 distinct 块数（窗口加长版）；空 → 0 fail-closed */
    _tradedBlkWin60s(state, now) {
        return this._tradedBlkWin(state, now, TRADED_BLK_WIN60S_MS);
    }

    _tradedBlkWin(state, now, windowMs) {
        const m = state._actBlockTs;
        if (!m || m.size === 0) return 0;
        const cutoff = now - windowMs;
        let n = 0;
        for (const ts of m.values()) if (ts >= cutoff) n++;
        return n;
    }

    /** 一个买入块对累计的贡献：块数 / 合计 BNB / 是否做市块（大额单 >=0.3B ∨ 同块 >=3 钱包）/ 是否同块 >=2 钱包块 */
    _buyBlockContrib(e) {
        return { n: 1, bnb: e.bnb, bundle: e.wallets.size >= 3 || e.large, two: e.wallets.size >= 2 };
    }

    /** 把一个块的当前贡献计入累计；before=该块上一次计入时的贡献（null=第一次计入）→ 累计 = 差量修正 */
    _buyBlockApply(state, after, before) {
        state._buyBlockCount += after.n - (before ? before.n : 0);
        state._bundleBlockCount += (after.bundle ? 1 : 0) - (before && before.bundle ? 1 : 0);
        state._totalBuyBlockBnb += after.bnb - (before ? before.bnb : 0);
        state._bundle2WalletBnb += (after.two ? after.bnb : 0) - (before && before.two ? before.bnb : 0);
    }

    /**
     * T280g/T288 捆绑拉盘簇（卖腿 bundlePumpExit 原料）。订单无关的两段式实现：
     *   价格段 _bundleTrackBlock：登记买入块首笔时刻、推进最大买入块号；块号前进 → 判定所有「已闭合且未计过」的块。
     *   钱包段（_applyWalletAggregation）：写入该块的钱包与金额，再判一次本块（晚到钱包段把已闭合块推过线时补计）。
     *   簇 = 已闭合 ∧ 首笔时刻 ≥ 首买锚（_bundleCountingSince）∧ 钱包数 ≥ factorParams.bundlePumpMinWallets（缺省 8）∧ 合计 ≥ BUNDLE_PUMP_MIN_TOTAL_BNB。
     *   直推路径（回测 / 无 resolver）下每块的判定时刻 = 下一块首笔买入 tick（与 T280g 首版 flush 时刻逐位相同）。
     *   entryBundlePairGapSec = 相邻两簇（按首笔时刻排序）的最小间距，单调锁存取小——评估顺序≠块序时
     *   （晚到钱包段让较早的块后成簇）结果不变。
     */
    _bundleTrackBlock(state, bn, ts) {
        if (!state._bundleBlocks) state._bundleBlocks = new Map();
        if (!state._bundleBlocks.has(bn)) state._bundleBlocks.set(bn, { firstTs: ts, wallets: new Set(), total: 0, counted: false });
        if (state._bundleMaxBuyBlock == null || bn > state._bundleMaxBuyBlock) {
            const prevMax = state._bundleMaxBuyBlock;
            state._bundleMaxBuyBlock = bn;
            // 2026-12-17 回测提速：新闭合的只有上一最大块（此前更早的块在各自推进最大块时
            // 已判过/乱序晚到的块在其钱包段补判）→ 免去每次新块全表遍历（上限 256）
            if (prevMax !== null) {
                const pe = state._bundleBlocks.get(prevMax);
                if (pe) this._bundleEvalBlock(state, prevMax, pe);
            }
        }
        if (state._bundleBlocks.size > BUNDLE_PUMP_BLOCK_KEEP) {
            // 裁剪最老的块（早已闭合）：已计的簇不可撤销；未过线的块此后再来晚到的钱包段也不再补判
            // 2026-12-17 回测提速：原实现每次新建块都对全部 keys 排序+复制数组（>256 块的热票
            // 每 tick 一次）→ 每次只删超出数的最小块号（语义与「保留最大 KEEP 个块号」逐位相同）
            const excess = state._bundleBlocks.size - BUNDLE_PUMP_BLOCK_KEEP;
            for (let e = 0; e < excess; e++) {
                let minK = null;
                for (const k of state._bundleBlocks.keys()) {
                    if (minK === null || k < minK) minK = k;
                }
                if (minK !== null) state._bundleBlocks.delete(minK);
            }
        }
    }

    _bundleEvalBlock(state, bn, e) {
        if (!e || e.counted) return;
        if (state._bundleMaxBuyBlock == null || bn >= state._bundleMaxBuyBlock) return; // 未闭合
        if (state._bundleCountingSince == null || e.firstTs < state._bundleCountingSince) return; // 首买前的块不计
        if (e.wallets.size < this._fp.bundlePumpMinWallets || e.total < BUNDLE_PUMP_MIN_TOTAL_BNB) return;
        e.counted = true;
        state._entryBundleBuyClusters = (state._entryBundleBuyClusters || 0) + 1;
        if (!state._bundleClusterTs) state._bundleClusterTs = [];
        const arr = state._bundleClusterTs; let i = arr.length;
        while (i > 0 && arr[i - 1] > e.firstTs) i--;
        arr.splice(i, 0, e.firstTs);
        for (const j of [i - 1, i + 1]) {
            if (j < 0 || j >= arr.length) continue;
            const gapSec = Math.abs(arr[j] - e.firstTs) / 1000;
            if (state._entryBundlePairMinGapSec == null || gapSec < state._entryBundlePairMinGapSec) state._entryBundlePairMinGapSec = gapSec;
        }
        if (arr.length > BUNDLE_PUMP_CLUSTER_TS_KEEP) arr.shift(); // 最老的簇时间移出（它参与过的相邻间距已锁存进 min）
    }

    /** T313 续十 出货钱包资格：单笔最大买入之后又卖出 ≥2 笔（最近两笔卖出都排在那笔大买之后）。
     *  资格值 = { mb: 单笔最大买入额, lastSellTs: 最近一笔卖出时刻 }；不够格 = null。 */
    _dumpQualOf(r) {
        if (!r || !(r.mb > 0) || !r.s1 || !r.s2) return null;
        if (!(r.s1.seq > r.ms && r.s2.seq > r.ms)) return null;
        return { mb: r.mb, lastSellTs: r.s1.ts };
    }

    /** 「最佳出货钱包」全序：单笔买入额大者优先，等额按钱包地址升序（与到达顺序无关的确定性全序）。 */
    static _dumpBetter(q, wallet, best) {
        return !best || q.mb > best.mb || (q.mb === best.mb && wallet < best.wallet);
    }

    /** 全量重扫（只在当前最佳钱包失去资格时发生 = 它又出现更大单笔买入）：单测的对拍参照实现。 */
    _dumpScan(state) {
        let best = null;
        for (const [addr, r] of state._walletDump) {
            const q = this._dumpQualOf(r);
            if (q && FourMemeFactorAggregator._dumpBetter(q, addr, best)) best = { wallet: addr, mb: q.mb, lastSellTs: q.lastSellTs };
        }
        return best;
    }

    /** 某钱包的记录刚被改写后维护 state._dumpBest（O(1)）——读点直接读指针，不再每次构建因子表都全量扫钱包表
     *  （★首版每次 buildFactorMap 扫一遍全钱包：因子表热路径的线性热点；更糟的是当时把两个键用对象展开
     *  插进因子表字面量中间——整张几百键的因子表退化成字典对象，FA 热路径慢约 7 倍，回放慢 3~4 倍）。
     *  不变量：每次写入后 _dumpBest = 全部资格钱包按 _dumpBetter 全序的最大者。
     *    · 写的是当前最佳：仍够格 → 就地刷新（它的 mb 只增不减、仍是最大）；失去资格 → 全量重扫；
     *    · 写的是别的钱包：够格且严格更优 → 顶替；否则不变。
     *  各钱包记录本身与到达顺序无关（链上序键定序）→ 任意序回放后指针相同（单测暴力对拍）。 */
    _dumpTouch(state, addr) {
        const q = this._dumpQualOf(state._walletDump.get(addr));
        const best = state._dumpBest;
        if (best && best.wallet === addr) {
            if (q) { best.mb = q.mb; best.lastSellTs = q.lastSellTs; }
            else state._dumpBest = this._dumpScan(state);
            return;
        }
        if (q && FourMemeFactorAggregator._dumpBetter(q, addr, best)) {
            state._dumpBest = { wallet: addr, mb: q.mb, lastSellTs: q.lastSellTs };
        }
    }

    /** 同块卖→买精确同额 BNB 对倒对写点（价格段每 tick 恰计一次；不依赖 sender）：
     *  - 卖单：block 卖单队列追加 { li, bnb, used:false }；_sbEqBnbSellCount++
     *  - 买单：在同块卖单队列中找首个（未配对 ∧ 卖 li < 买 li ∧ |ln(buy/sell)| <= 1e-6）配对 →
     *    标记 used、_sbEqBnbPairCount++（每卖至多配一次）
     *  - li 缺失回落到到达序号（1e12+seq）保证同块先卖后买可配；块号缺失不参与。
     *  - 块表只保留最近 SB_EQ_BNB_PAIR_KEEP_BLOCKS 个块号。 */
    _noteSameBlockEqBnbPair(state, tick, isBuy, bnbAmount, blockNumber) {
        if (blockNumber === null || blockNumber === undefined) return;
        if (!(bnbAmount > 0)) return;
        const bn = Number(blockNumber);
        if (!Number.isFinite(bn)) return;
        const rawLi = tick && tick.log_index != null ? Number(tick.log_index) : null;
        const li = rawLi !== null && Number.isFinite(rawLi)
            ? rawLi
            : (1e12 + (state._sbEqBnbArrivalSeq = (state._sbEqBnbArrivalSeq || 0) + 1));
        let arr = state._sbEqBnbBlockSells.get(bn);
        if (!arr) {
            arr = [];
            state._sbEqBnbBlockSells.set(bn, arr);
            if (state._sbEqBnbBlockSells.size > SB_EQ_BNB_PAIR_KEEP_BLOCKS) {
                const minKeep = bn - SB_EQ_BNB_PAIR_KEEP_BLOCKS;
                for (const k of state._sbEqBnbBlockSells.keys()) {
                    if (k < minKeep) state._sbEqBnbBlockSells.delete(k);
                }
            }
        }
        if (isBuy) {
            let best = null;
            for (const s of arr) {
                if (s.used) continue;
                if (!(s.li < li)) continue;
                if (Math.abs(Math.log(bnbAmount / s.bnb)) > SB_EQ_BNB_PAIR_BAND_LN) continue;
                if (best === null || s.li < best.li) best = s;
            }
            if (best) {
                best.used = true;
                state._sbEqBnbPairCount = (state._sbEqBnbPairCount || 0) + 1;
            }
            return;
        }
        state._sbEqBnbSellCount = (state._sbEqBnbSellCount || 0) + 1;
        arr.push({ li, bnb: bnbAmount, used: false });
    }

    /** T326 原数买回原数卖回原料写点（直推 / defer 唯一汇合点：钱包段每 tick 恰计一次）：
     *  ① 钱包级：累计买入 token 量 / 累计卖出 token 量（_rtWalletBuyTok/_rtWalletSellTok），
     *     _rtWalletExactCount = 累计买卖相等（精确往返平仓）的钱包数——每 tick 重判该钱包是否跨界。
     *  ② tick 级：_rtAmtBook 按 token 量量化键记录买入钱包的最小链上序（buyMin）与卖单列表（sells）；
     *     每 tick 重算该桶贡献（rtBookContribution）并差量更新全局计数——链上序键 (block, log_index)
     *     定序，defer 乱序回推结果不变；全史不裁（与 _blockBuyWalletsAll/_evenBuyBuckets 同款）。 */
    _roundTripNoteTick(state, walletAddr, isBuy, tokenAmount, blockNumber, tick) {
        // ① 钱包级精确往返（累计买 ≈ 累计卖）
        const prevB = state._rtWalletBuyTok.get(walletAddr) || 0;
        const prevS = state._rtWalletSellTok.get(walletAddr) || 0;
        const wasExact = rtApproxEq(prevB, prevS);
        const nb = isBuy ? prevB + tokenAmount : prevB;
        const ns = isBuy ? prevS : prevS + tokenAmount;
        state._rtWalletBuyTok.set(walletAddr, nb);
        state._rtWalletSellTok.set(walletAddr, ns);
        const isExact = rtApproxEq(nb, ns);
        if (wasExact !== isExact) state._rtWalletExactCount += isExact ? 1 : -1;

        // ② tick 级原数卖回 / 跨地址同额配对（2026-12-17 回测提速：增量维护桶贡献，
        // 仅当一笔买以不晚于既有卖单的链上序改写了 buyMin 时才回退全量重算——
        // 链上序直推下恒走 O(1) 增量；乱序回推收敛结果与 rtBookContribution 全量
        // 重算逐位相同，单测乱序排列/暴力对拍锁定）
        const key = rtAmountKey(tokenAmount);
        let bk = state._rtAmtBook.get(key);
        if (!bk) {
            bk = {
                buyMin: new Map(), sells: [], c: { same: 0, cross: 0, exact: 0 },
                min1: Infinity, min2: Infinity, w1: null, maxSellOrd: -Infinity,
            };
            state._rtAmtBook.set(key, bk);
        }
        const ord = blockNumber !== null && blockNumber !== undefined
            ? Number(blockNumber) * 1e7 + (tick.log_index != null ? Number(tick.log_index) : 0)
            : (state._rtArrivalSeq = (state._rtArrivalSeq || 0) + 1);
        if (isBuy) {
            const prevOrd = bk.buyMin.get(walletAddr);
            if (prevOrd === undefined || ord < prevOrd) {
                const sellsMayChange = bk.sells.length > 0 && ord <= bk.maxSellOrd;
                bk.buyMin.set(walletAddr, ord);
                if (sellsMayChange) {
                    // 早于既有卖单的买 → 可能翻转既有卖单的 own/cross：全量重算（等价旧实现）
                    const c = rtBookContribution(bk);
                    if (c.exact !== bk.c.exact) state._rtExactSellCount += c.exact - bk.c.exact;
                    if (c.cross !== bk.c.cross) state._rtCrossExactSellCount += c.cross - bk.c.cross;
                    bk.c = c;
                    _rtBookRefreshMin(bk);
                } else if (prevOrd === undefined) {
                    // 新钱包：增量维护 min1/min2/w1（同 rtBookContribution 扫描序）
                    if (ord < bk.min1) {
                        bk.min2 = bk.min1;
                        bk.min1 = ord;
                        bk.w1 = walletAddr;
                    } else if (ord < bk.min2) {
                        bk.min2 = ord;
                    }
                } else {
                    // 已有钱包更早序覆盖：罕见（乱序回推），重扫买表刷最小序两件
                    _rtBookRefreshMin(bk);
                }
            }
        } else {
            bk.sells.push({ w: walletAddr, ord });
            state._rtTotalSells++;
            if (ord > bk.maxSellOrd) bk.maxSellOrd = ord;
            let same = 0, cross = 0, exact = 0;
            if (bk.buyMin.size > 0) {
                const ownOrd = bk.buyMin.get(walletAddr);
                const own = ownOrd !== undefined && ownOrd < ord;
                const otherOrd = bk.w1 !== walletAddr ? bk.min1 : bk.min2;
                const oth = otherOrd < ord;
                if (own) same++;
                if (oth) cross++;
                if (own || oth) exact++;
            }
            bk.c.same += same;
            bk.c.cross += cross;
            bk.c.exact += exact;
            if (cross) state._rtCrossExactSellCount += cross;
            if (exact) state._rtExactSellCount += exact;
            // post-fill rt wave（P-20261222-4163-rtwave）：同钱包原数卖回 own 且买卖序均为块序时，
            // 按 (买入块, 卖出块) 累加每个在场仓位 pos 的「成交后 ≤10s 早窗」同组笔数并刷新
            // _pwRtWaveMax（pos 由 setBuyState 新建 → 只计成交后卖单；无仓位不记）。
            // 事件时刻=回测虚拟块时钟 tick.vt（与 pos.buyTime=fireTs 同域，禁 Date.now）；live 无 vt
            // 时退回落 tick.timestamp（链上块时；与 buyTime=Date.now() 的少量时钟偏斜只会少计=漏触发方向）。
            // 早窗窗口语义在此处折进状态（不满足 [0, POST_FILL_RT_WAVE_WINDOW_MS] 的卖单不进组）。
            if (same > 0 && state._positions && state._positions.size > 0) {
                const ownOrdWave = bk.buyMin.get(walletAddr);
                if (ownOrdWave !== undefined && ownOrdWave >= 1e7 && ord >= 1e7) {
                    const _evTs = (tick && typeof tick.vt === 'number' && Number.isFinite(tick.vt))
                        ? tick.vt
                        : (tick && typeof tick.timestamp === 'number' && Number.isFinite(tick.timestamp) ? tick.timestamp : null);
                    if (_evTs !== null) {
                        const wk = `${Math.floor(ownOrdWave / 1e7)}|${Math.floor(ord / 1e7)}`;
                        for (const _pos of state._positions.values()) {
                            if (!_pos._pwRtWaveGroups || _pos.buyTime == null) continue;
                            const _elapsed = _evTs - _pos.buyTime;
                            if (!(_elapsed >= 0 && _elapsed <= POST_FILL_RT_WAVE_WINDOW_MS)) continue;
                            const wc = (_pos._pwRtWaveGroups.get(wk) || 0) + 1;
                            _pos._pwRtWaveGroups.set(wk, wc);
                            if (wc > (_pos._pwRtWaveMax || 0)) _pos._pwRtWaveMax = wc;
                        }
                    }
                }
            }
        }
    }

    /**
     * T446 小额多钱包买入块（同块买入钱包 >= SMALL_BUNDLE_BLOCK_MIN_WALLETS ∧ 块内每钱包平均买入 <
     *   SMALL_BUNDLE_BLOCK_MAX_PER_WALLET_AVG_BNB BNB）资格增量维护：
     *   按块聚合后的状态重判合格与否（不依赖到达序）；跨线/掉线/新钱包分别维护 wallet → 合格块计数，
     *   计数 0 即移出 Map。块内每钱包平均 = 块买入 BNB 合计 ÷ 块内不同买入钱包数。
     */
    _trackSmallBundle5Block(state, blockNumber, walletBnbMap, walletAddr, wasInBlock) {
        if (!state._smallBundle5BlockQualified) state._smallBundle5BlockQualified = new Set();
        if (!state._smallBundle5WalletBlockCount) state._smallBundle5WalletBlockCount = new Map();
        const qualified = state._smallBundle5BlockQualified;
        const counts = state._smallBundle5WalletBlockCount;
        const wasQ = qualified.has(blockNumber);
        let total = 0;
        for (const v of walletBnbMap.values()) total += v;
        const nowQ = walletBnbMap.size >= SMALL_BUNDLE_BLOCK_MIN_WALLETS
            && (total / walletBnbMap.size) < SMALL_BUNDLE_BLOCK_MAX_PER_WALLET_AVG_BNB;
        const inc = (w) => counts.set(w, (counts.get(w) || 0) + 1);
        const dec = (w) => {
            const n = (counts.get(w) || 0) - 1;
            if (n > 0) counts.set(w, n);
            else counts.delete(w);
        };
        if (wasQ && !nowQ) {
            for (const w of walletBnbMap.keys()) dec(w);
            qualified.delete(blockNumber);
        } else if (!wasQ && nowQ) {
            for (const w of walletBnbMap.keys()) inc(w);
            qualified.add(blockNumber);
        } else if (wasQ && nowQ && !wasInBlock) {
            inc(walletAddr);
        }
    }

    _applyWalletAggregation(state, tick, vars) {
        const walletAddr = tick.sender_address || tick.trader_address || null;
        const { isBuy, bnbAmount, tokenAmount, blockNumber } = vars;

        // T447 early_pullback_hold_refined waveBuyerStillLongPct：wallet 段唯一汇合点（真 sender）——
        // 直推路径 processTick 传 eprDataPlane/eprRowSeq；defer 路径 applyWalletTick 由 pending map 还原。
        if (vars.eprDataPlane === true) {
            this._eprOnWalletRow(state, tick, vars);
        }

        // T446 全史单笔最大买入 BNB（wallet 段唯一汇合点，每 tick 恰一次；直推 / defer 同源）
        if (isBuy && bnbAmount > state._maxSingleBuyTickBnb) state._maxSingleBuyTickBnb = bnbAmount;

        // T443 买入后小额捆绑砸盘事件原料（wallet 段唯一汇合点；直推 / defer 恰一次）：
        //   买方记首次买入块号（min）；卖方按块累计每钱包卖额并维护候选块 Set。
        if (walletAddr && bnbAmount > 0) {
            this._trackEntrySmallSellBundle(state, walletAddr, isBuy, bnbAmount, blockNumber, tick);
        }

        // T333 首块买入钱包清仓硬出口原料：首块内买单累计钱包买入额（wallet 段唯一汇合点；直推 / defer 恰一次）
        if (isBuy && walletAddr && bnbAmount > 0 && blockNumber !== null && blockNumber !== undefined
            && state.firstBlockNumber !== null && Number(blockNumber) === state.firstBlockNumber) {
            state._firstBlockBuyerBnb.set(walletAddr, (state._firstBlockBuyerBnb.get(walletAddr) || 0) + bnbAmount);
        }

        // ── T352 mm_pure_pair_share 豁免原料（大额单卖方块）：单卖方块累计卖出 BNB ──
        //    判据 =「同块仅 1 个卖出钱包（允许同块有买入）」的块卖出 BNB 合计 >= 0.8（说明有散户玩、只是行为
        //    跟别人放进一个区块 —— 不是纯老鼠仓地址自拉自卖）。挂钱包段唯一汇合点（真 sender；直推 / defer
        //    恰计一次；同块同钱包多笔卖单只算一个卖方钱包，金额照累加；Set.add 幂等 → 乱序回推序无关）。
        if (!isBuy && bnbAmount > 0 && blockNumber !== null && blockNumber !== undefined) {
            if (!state._sellBlockMap) state._sellBlockMap = new Map();
            const _sbn = Number(blockNumber);
            let _se = state._sellBlockMap.get(_sbn);
            if (!_se) { _se = { bnb: 0, wallets: new Set() }; state._sellBlockMap.set(_sbn, _se); }
            _se.bnb += bnbAmount;
            if (walletAddr) _se.wallets.add(String(walletAddr).toLowerCase());
        }

        // ── T280g/T288 担绑拉盘簇·钱包段（直推 / defer 唯一汇合点：真实 sender 到这里才齐）──
        //    块表由价格段登记（_bundleTrackBlock，同一 tick 的价格段必先于钱包段——两阶段契约）；
        //    写入钱包与金额后立刻判一次本块：实时两阶段下晚到的钱包段可能把「已闭合但此前没过线」
        //    的块推过线，此刻补计（直推路径块闭合时钱包数据已齐，这里恒 no-op）。
        if (isBuy && blockNumber !== null) {
            const e = state._bundleBlocks && state._bundleBlocks.get(blockNumber);
            if (!e) throw new Error(`[FA] 捆绑拉盘簇：钱包段先于价格段登记（token ${tick.token_address} 块 ${blockNumber} 不在块表）——两阶段喂食契约被破坏`);
            if (walletAddr) e.wallets.add(walletAddr);
            e.total += bnbAmount;
            this._bundleEvalBlock(state, blockNumber, e);
        }

        // ── T304 dev 筹码两键·原料写点（直推 / defer 唯一汇合点：每 tick 钱包段恰一次）──
        //    创建交易（tick.tx_hash === 创建 txHash）内的买入 = dev（创建者侧）自买：token 量累计进
        //    _devSelfBuyTokens（devSelfBuySupplyPct 分子），钱包并入 _devWallets（devHoldSupplyPct
        //    按钱包净持仓读取点聚合）。口径注记：经发币服务合约创建的票 creator 字段是合约地址，
        //    真实 dev 钱包 = 该笔买入的 sender（tx.from）——走这里并入集合；尘 tick（< minTickBnb）
        //    实时不喂、回放照喂（dev 自买量级远在尘线之上，两端一致）。prune 后复流重注册：
        //    _devSelfBuyTokens 从 0 起（创建交易已过去不再有该 tx 的 tick）→ devSelfBuySupplyPct
        //    恒 0 = 规则不命中（fail-open 方向；steady 买点前被 prune 的票=断流 30min，极罕见）。
        if (isBuy && state.createTxHash && tick.tx_hash === state.createTxHash) {
            state._devSelfBuyTokens += tokenAmount;
            if (walletAddr) state._devWallets.add(String(walletAddr).toLowerCase());
        }

        // ── T236 缓慢发育点位原料（2026-11-24 用户提案）：本函数是直推/defer 两路径
        //    唯一汇合点每行恰计一次。总笔数单调计数（序无关）；买环供捆绑平均交易额
        //    读点（wallet null 行不进环——捆绑并钱包是钱包维；环内行为「买行」全收，
        //    读点按钱包去重保最早）──
        state._totalTrades++;
        if (isBuy && walletAddr) {
            state._slowDevBuyRing.push({
                ts: tick.timestamp,
                blk: blockNumber,
                li: tick.log_index != null ? Number(tick.log_index) : null,
                w: walletAddr,
                bnb: bnbAmount,
            });
            // 摊销裁剪（_pruneBundleEvents 同款）：长度 >128 且头部滑出 2×窗才批量
            // splice；defer 晚到旧行插尾非单调，读点 ts 过滤容错
            const _sRing = state._slowDevBuyRing;
            if (_sRing.length > 128) {
                const _sCut = tick.timestamp - 2 * this._fp.slowDevAvgWinMs;
                let _sI = 0;
                while (_sI < _sRing.length && _sRing[_sI].ts < _sCut) _sI++;
                if (_sI > 0) _sRing.splice(0, _sI);
            }
        }

        // T225 出口快照原料（wallet 真值口径每行恰一次；defer 两段喂食同 latch 防双计——
        // 本段 per-tick 恰一次）。600s 裁剪（单调 ts 头部丢弃；defer 晚到旧行插尾非单调，
        // 读时窗过滤容错）。钱包 null 行不计（独舞判据是钱包维）。
        if (walletAddr && bnbAmount > 0) {
            state._walletEvents.push({ ts: tick.timestamp, w: walletAddr, buy: isBuy === true, bnb: bnbAmount });
            const _cut = tick.timestamp - this._fp.quietExitActiveWinMs;
            let _i = 0;
            while (_i < state._walletEvents.length && state._walletEvents[_i].ts < _cut) _i++;
            if (_i > 0) state._walletEvents.splice(0, _i);
        }

        // T189 burst 承接冷盘 ring（wallet 终态口径每行恰一次——defer 两段喂食下
        // 价格段先到 sender 可能仍 null，挂本段保证 wallet 真值；机制关=零记录）。
        //   FIFO 上限保护（乱序晚到行少量，查询按 ms 过滤不依赖边界精确）
        if (this._bcRingEnabled) {
            let ring = state._bcRing;
            if (!ring) { ring = []; state._bcRing = ring; }
            ring.push({ ms: tick.timestamp, side: isBuy ? 'buy' : 'sell', w: walletAddr, bnb: bnbAmount });
            if (ring.length > BURST_CREW_RING_MAX) ring.splice(0, ring.length - BURST_CREW_RING_MAX);
        }

        // T147 等额捆绑簇检测（bundle-wave-exit 卖臂原料；wallet 终态行——defer 两段
        // 喂食下与 smartBot 同挂点每 tick 恰计一次）
        if (isBuy) this._trackEqualBundleBuy(state, { isBuy, bnbAmount, blockNumber, walletAddr });

        if (walletAddr) {
            if (tokenAmount > 0) {
                const delta = isBuy ? tokenAmount : -tokenAmount;
                const _prev = state._walletNetTokens.get(walletAddr) || 0;
                const _cur = _prev + delta;
                state._walletNetTokens.set(walletAddr, _cur);
                // T326 原数买回原数卖回原料（直推 / defer 唯一汇合点；每 tick 恰一次）
                this._roundTripNoteTick(state, walletAddr, isBuy, tokenAmount, blockNumber, tick);
                // T333 首块买入钱包清仓硬出口：持仓后 3 秒内，watch 集内的首块买入钱包卖到累计买≈卖（净≈0）
                //（用 T326 钱包累计买/卖 token 量判等，rtApproxEq 相对 1e-9 同款；事件读点=getFirstBlockBuyerExit）
                if (!isBuy && state._positions.size > 0) {
                    const _fbPos = state._positions.get(state._lastPositionKey);
                    if (_fbPos && _fbPos._fbExitAt == null && _fbPos._fbExitWatch && _fbPos._fbExitWatch.has(walletAddr)) {
                        const _fbBuy = state._rtWalletBuyTok.get(walletAddr) || 0;
                        const _fbSell = state._rtWalletSellTok.get(walletAddr) || 0;
                        if (_fbSell > 0 && rtApproxEq(_fbBuy, _fbSell)) {
                            const _fbEntryAt = (typeof _fbPos.buySignalAt === 'number' && Number.isFinite(_fbPos.buySignalAt))
                                ? _fbPos.buySignalAt : _fbPos.buyTime;
                            const _fbTs = tick.timestamp;
                            if (typeof _fbEntryAt === 'number' && Number.isFinite(_fbEntryAt)
                                && typeof _fbTs === 'number' && _fbTs >= _fbEntryAt
                                && _fbTs - _fbEntryAt <= FIRST_BLOCK_BUYER_EXIT_WINDOW_MS) {
                                _fbPos._fbExitAt = _fbTs;
                                _fbPos._fbExitWallet = walletAddr;
                            }
                        }
                    }
                }
                // 新钱包持仓占比（freshWalletHoldPct）增量维护（2026-11-26 用户裁定
                // 「无 GMGN 画像/胜率为 0 全部视为新钱包」+「砍 ≥80% 一刀」）：
                // 正净持仓合计与 holderCount 同款跨界维护；fresh 归属由画像集判定
                // （生命周期内不变→增量归纳等价）；任意序重放收敛（只依赖单钱包序列）
                if (state._allHoldTokens === undefined) state._allHoldTokens = 0;
                if (state._freshHoldTokens === undefined) state._freshHoldTokens = 0;
                state._allHoldTokens += Math.max(0, _cur) - Math.max(0, _prev);
                if (this._isFreshWallet(walletAddr)) {
                    state._freshHoldTokens += Math.max(0, _cur) - Math.max(0, _prev);
                }
                // T318 聪明钱大持仓峰值（smartHold「大持仓基本卖完就放行」臂原料）：写点=钱包段唯一汇合点——
                // 直推 / defer 两阶段喂食下每 tick 恰计一次（写进价格段=计两次）；只收 smart 名单钱包
                if (_smartMoneyWallets && _smartMoneyWallets.size > 0 && _smartMoneyWallets.has(walletAddr.toLowerCase())) {
                    const _spSeq = blockNumber !== null
                        ? blockNumber * 1e7 + (tick.log_index != null ? Number(tick.log_index) : 0)
                        : (state._smartPosArrivalSeq = (state._smartPosArrivalSeq || 0) + 1);
                    this._noteSmartPosition(state, walletAddr, isBuy, bnbAmount, tokenAmount, _spSeq);
                }
                // T320 famous 行为分组在场筹码：该钱包所属分组的正净持仓合计（增量维护：只在跨 0 时变，任意序收敛）。
                // 键域小写对齐 famousHoldSharePct 读点（_walletNetTokens 键=sender||trader 原样，命中侧 toLowerCase）——
                // 这样「四组之和 ≡ famousHoldSharePct 分子」对任何大小写的键都成立。分组表未启用时零开销
                if (_famousBehaviorGroups !== null && _famousBehaviorGroups.size > 0
                    && _famousCopyWallets && _famousCopyWallets.size > 0) {
                    const _wlc = walletAddr.toLowerCase();
                    const _g = _famousCopyWallets.has(_wlc) ? _famousBehaviorGroups.get(_wlc) : null;
                    if (_g) {
                        const _b0 = _prev > 0 ? _prev : 0, _c0 = _cur > 0 ? _cur : 0;
                        if (_c0 !== _b0) {
                            if (!state._famousGrpPosNet) state._famousGrpPosNet = {};
                            state._famousGrpPosNet[_g] = (state._famousGrpPosNet[_g] || 0) + _c0 - _b0;
                        }
                    }
                }
                // holderCount 增量维护（P2a 2026-10-12 回测性能案）：跨 0 边界 ±1，
                // 与全 map 重数 #{net>0} 逐 tick 等价（归纳：每步只动一个钱包的净持仓，
                // 正↔正/负↔负 计数不变；holderCount 单写点在此、初值 0）——替代每
                // tick 清零重数 O(map)（130 万 tick 回放 x 万钱包 map 的线性热点）
                if (_prev <= 0 && _cur > 0) state.holderCount++;
                else if (_prev > 0 && _cur <= 0) state.holderCount--;
                // T98 尘埃口径人气：净持仓 > 尘门（token 域常量）才算持有人——刷 holder
                // 的尘埃钱包（单笔刚过 tick 尘门的买入残余）不计入。与跨 0 边界同构：
                // 门常量 → 本钱包变动不影响他钱包跨界，归纳等价成立；T=0（未固化）时
                // _prev<=0&&_cur>0 与上式逐字一致 = 退化 holders fail-open（宁多计不放大
                // 门拦截力）。任意序重放收敛（判定只依赖单钱包净持仓序列）
                const _d = state._holderDustTokens;
                if (_prev <= _d && _cur > _d) state.holderCountExDust++;
                else if (_prev > _d && _cur <= _d) state.holderCountExDust--;
                // T213 黄金坑大买家队列 held 计数（增量）：队列成员净持仓跨尘门 ±1——
                // 与 holderCountExDust 同门同构（token 域常量尘线，判定只依赖单钱包
                // 净持仓序列=任意序重放收敛）；本 tick 才入队的钱包此处尚未入 Set，
                // 由 K 组入队点一次性初评（两处合计每跨界恰计一次，无重复计数）
                if (state._bigBuyerCohort.has(walletAddr)) {
                    if (_prev <= _d && _cur > _d) state.bigBuyersHeldDust++;
                    else if (_prev > _d && _cur <= _d) state.bigBuyersHeldDust--;
                }
                if (isBuy) {
                    // T214 强庄胚子臂原料（2026-11-22 LAB 0x1a08…7777 案）：首笔大买家
                    // write-once latch（首笔 ≥ firstBigBuyerMinBnb 的 BUY，记钱包与该笔
                    // tokens 量为底仓基准；后续该钱包加减仓改 firstBigBuyerHoldPct 读值，
                    // latch 本身不动）。挂 wallet 段（defer 两段喂食 per-tick 恰一次，
                    // sender 真值口径）。「首笔大买家」=开盘扛价者语义：底仓仍在 =
                    // 冷却期砸不穿的价格支撑（LAB：creator 首笔 0.75B，冷却末减仓 1/3
                    // 后仍 61% 底仓扛价，散户全出清价格稳在发行价上方）
                    if (!state._firstBigBuyer && bnbAmount >= this._fp.firstBigBuyerMinBnb) {
                        state._firstBigBuyer = { wallet: walletAddr, tokens: tokenAmount };
                    }
                    // GMGN 用户判定原料（2026-10-11 用户裁定）：本盘经聚合路由买入的 BNB 按钱包归集。
                    // trader 层判定与 EarlyParticipantCheckService routerPct 因子同层同源（AGGREGATOR_ROUTER_ADDRS
                    // 单一真相源；Set 条目小写，trader 归一 lower-case 后比对——checksum 形态行不漏记）；
                    // sender NULL 回退行 walletAddr=trader=路由地址 → routedBuy 记到路由地址名下
                    //（TPA 剔除判定天然涵盖路由地址本身的残留合并像）。卖腿不记：「参与者」= 买入者。
                    // 消费：FA gmgnUserPct 因子 + TPA 门 gmgnFilter（top20 剔除 + 主导盘豁免）。
                    // ★恒维护（TPA 重构 2026-11-29：maintainTpaTracks 旗标删除——gmgnUserPct
                    //   是 FA 自身因子，无论 TPA 门是否激活都须可算）
                    if (tick.trader_address
                        && AGGREGATOR_ROUTER_ADDRS.has(String(tick.trader_address).toLowerCase())) {
                        state._walletRoutedBuyBnb.set(walletAddr,
                            (state._walletRoutedBuyBnb.get(walletAddr) || 0) + bnbAmount);
                    }
                }
            }
        }

        // ── K 组：双边地址/累计量（对敲重叠族原料，全史 Sets/Maps；wallet 口径——
        //    对倒是同一 EOA 自买自卖，trader 口径下经路由的对倒反成「GMGN 买 GMGN 卖」假重叠）──
        if (walletAddr) {
            const addr = walletAddr;
            if (isBuy) {
                state._buyerAddresses.add(addr);
                state._buyerVolume.set(addr, (state._buyerVolume.get(addr) || 0) + bnbAmount);
                // GMGN 画像率增量维护（gmgnProfiledBuyerPct 原料；名单空 Set=保护门
                // 全开分子恒 0；名单 null（未加载）=分子照计但因子 emit 时判 null 语义）
                if (!state._gmgnBuyerSeen.has(addr)) {
                    state._gmgnBuyerSeen.add(addr);
                    if (_gmgnProfiledWallets && _gmgnProfiledWallets.has(addr)) {
                        state._gmgnBuyerProfiled++;
                    }
                }
                // T213 黄金坑大买家队列入队（write-once，累计买单调不减=只进不出）：
                // 累计买入首次 ≥ bigBuyerCohortMinBnb（默认 0.19 BNB）→ bigBuyersCount+1，
                // 并以入队时刻净持仓一次性初评 held（> 尘门 → bigBuyersHeldDust+1）；
                // 后续加减仓的跨界由 wallet 段队列成员门接手。卖不入队（累计买不减）
                if (!state._bigBuyerCohort.has(addr)
                    && (state._buyerVolume.get(addr) || 0) >= this._fp.bigBuyerCohortMinBnb) {
                    state._bigBuyerCohort.add(addr);
                    state.bigBuyersCount++;
                    if ((state._walletNetTokens.get(addr) || 0) > state._holderDustTokens) {
                        state.bigBuyersHeldDust++;
                    }
                }
            } else {
                state._sellerAddresses.add(addr);
                state._sellerVolume.set(addr, (state._sellerVolume.get(addr) || 0) + bnbAmount);
            }
        }

        // ── T313 续十 大单钱包出货两键原料（直推 / defer 唯一汇合点：钱包段每 tick 恰一次）──
        //    2026-12-10 用户看 AI / SAFUPILL：「单个钱包买太多了，而且在持续卖出」。per 钱包只留四样：
        //    mb=单笔最大买入额、ms=那一笔的链上序键、s1/s2=最近两笔卖出（[seq, ts]，按链上序键取最近）。
        //    判据「单笔大买之后又卖了 ≥2 笔」= 最近两笔卖出都排在那笔大买之后（s.seq > ms）——
        //    链上序键 (block_number, log_index) 定序，defer 乱序回推结果不变；大买之前卖的、以及
        //    后来又出现更大单笔买入之前的卖出都不算（锚随新的最大单笔走）。线值（≥1.5B / 最近一笔
        //    卖出距今 ≤10s）在因子门臂 mm_big_buyer_dumping，这里只出原料。
        //    ⚠锚必须是「最大单笔买入」，不是首笔大买家 latch（_firstBigBuyer）——SAFUPILL 同块两笔
        //    大买单（链上序在前的 1.97B 没卖、在后的 4.00B 在卖），latch 锁在前者会把后者漏掉。
        if (walletAddr && bnbAmount > 0) {
            const _seq = blockNumber !== null
                ? blockNumber * 1e7 + (tick.log_index != null ? Number(tick.log_index) : 0)
                : (state._dumpArrivalSeq = (state._dumpArrivalSeq || 0) + 1);
            let _r = state._walletDump.get(walletAddr);
            if (!_r) { _r = { mb: 0, ms: -Infinity, s1: null, s2: null }; state._walletDump.set(walletAddr, _r); }
            if (isBuy) {
                // 等额并列取链上序更早的那笔（★只写「> 」会在乱序回推下随到达顺序变：后到的更早那笔等额买单
                //   不替换，锚落在后一笔上——单测暴力对拍抓到；真实数据里同一钱包连买几笔同额很常见）
                if (bnbAmount > _r.mb || (bnbAmount === _r.mb && _seq < _r.ms)) { _r.mb = bnbAmount; _r.ms = _seq; }
            } else {
                const _s = { seq: _seq, ts: tick.timestamp };
                if (!_r.s1 || _seq > _r.s1.seq) { _r.s2 = _r.s1; _r.s1 = _s; }
                else if (!_r.s2 || _seq > _r.s2.seq) { _r.s2 = _s; }
            }
            this._dumpTouch(state, walletAddr);
        }

        // ── smartBot 补跑（defer 专属）：价格段 deferWallet 跳过的名单累计在此用真 sender 补。
        //    priceReliable 重算不碰 _acceptPrice（副作用窗）——按价格段已定值的 price_outlier
        //    flag（collector 回写行透传）等价还原：priceBnb>0 && !outlier && bnb≥minPriceUpdateBnb ──
        if (vars.smartBotEligible === true && isBuy
            && _smartBotWallets && walletAddr && _smartBotWallets.has(walletAddr)) {
            state._smartBotBuyBnb.set(walletAddr,
                (state._smartBotBuyBnb.get(walletAddr) || 0) + bnbAmount);
        }

        // ── T133 famous near_launch 入场计数写点②（defer 专属补跑）：价格段
        //    deferWallet 跳过的计数在此用真 sender 补（priceReliable 等价重算=
        //    vars.smartBotEligible，直推路径该 flag 缺省不跑防双计）。写点①在
        //    processTick 价格段可靠价块（!deferWallet 门）──
        if (vars.smartBotEligible === true && isBuy
            && _famousCopyWallets && _famousCopyWallets.size > 0
            && walletAddr && _famousCopyWallets.has(walletAddr)) {
            this._countFamousNearLaunchBuy(state, tick.price_bnb || 0, bnbAmount);
        }

        // ── T253 对倒钱包写点②（defer 专属补跑段：价格段 deferWallet 跳过 wallet
        //    聚合、此处用真 sender 记方向；直推路径写点①已在 processTick 价格段
        //    记过——deferred 门防双写，布尔置位幂等无计数风险）──
        if (vars.deferred === true && bnbAmount >= WASH_TICK_MIN_BNB && walletAddr) {
            let wd = state._washDirs.get(walletAddr);
            if (!wd) { wd = { b: false, s: false }; state._washDirs.set(walletAddr, wd); }
            if (isBuy) wd.b = true; else wd.s = true;
        }

        // ── T137 famous 流写点②（defer 专属补跑，T133 同款防双计：smartBotEligible
        //    仅 defer 路径置位；直推路径价格段已计，本段不跑）。买/卖都补（写点①同构，
        //    isBuy 分支在 _noteFamousFlow 内部）──
        if (vars.smartBotEligible === true
            && _famousCopyWallets && _famousCopyWallets.size > 0
            && walletAddr && _famousCopyWallets.has(walletAddr)) {
            this._noteFamousFlow(state, isBuy, bnbAmount, tick.timestamp);
            // T161 域流写点②（defer 补跑，防双计同款）：tick.price_bnb=该行可靠价
            this._noteFamousLaunchZoneFlow(state, tick.price_bnb || 0, isBuy, bnbAmount);
        }

        // ── T227d 任意买键补跑（刻意不挂 smartBotEligible 门——尘行 priceReliable
        //    重算 false，恰恰是最需要补的行；幂等单调 max 与全量区写点双写无害）──
        if (isBuy && _famousCopyWallets && _famousCopyWallets.size > 0
            && walletAddr && _famousCopyWallets.has(walletAddr)) {
            if (state._famousAnyBuyLastAt === null || tick.timestamp > state._famousAnyBuyLastAt) {
                state._famousAnyBuyLastAt = tick.timestamp;
            }
        }

        // ── T183 聪明钱流写点②（defer 专属补跑，T137 同款防双计：smartBotEligible
        //    仅 defer 路径置位；直推路径价格段已计，本段不跑）。买/卖都补（isBuy
        //    分支在 _noteSmartFlow 内部）──
        if (vars.smartBotEligible === true
            && _smartMoneyWallets && _smartMoneyWallets.size > 0
            && walletAddr && _smartMoneyWallets.has(walletAddr)) {
            this._noteSmartFlow(state, isBuy, bnbAmount, tick.timestamp);
        }

        // ── famous_departure_pit（PT37）臂 A 写点②（defer 专属补跑，T133 同款防
        //    双计：smartBotEligible 仅 defer 路径置位；直推路径价格段已计本段不跑）──
        if (vars.smartBotEligible === true && isBuy && walletAddr) {
            this._noteFamousLifetimeBuy(state, walletAddr, bnbAmount, tick.timestamp);
            this._noteSmartLifetimeBuy(state, walletAddr, bnbAmount);
            if (tick.timestamp - state.createdAtMs <= 10000) {
                state._earlyBuyBnb = (state._earlyBuyBnb || 0) + bnbAmount;
                if (_famousCopyWallets && _famousCopyWallets.has(walletAddr)) {
                    state._earlyFamousBuyBnb = (state._earlyFamousBuyBnb || 0) + bnbAmount;
                }
            }
        }

        // ── T228 smart 任意买键补跑（T227d 镜像：不挂 smartBotEligible 门——尘行
        //    priceReliable 重算 false 恰是最需补的行；幂等单调 max 双写无害）──
        if (isBuy && _smartMoneyWallets && _smartMoneyWallets.size > 0
            && walletAddr && _smartMoneyWallets.has(walletAddr)) {
            if (state._smartAnyBuyLastAt === null || tick.timestamp > state._smartAnyBuyLastAt) {
                state._smartAnyBuyLastAt = tick.timestamp;
            }
        }

        // ── T228k 机器流环写点（_applyWalletAggregation 恰计一次段：直推路径
        //    processTick !deferWallet 直调、defer 路径 applyWalletTick 补调——本段
        //    是两路径唯一汇合点，天然恰计一次；尘行也收〔探针口径全行〕）──
        if (_machineWallets && _machineWallets.size > 0
            && walletAddr && _machineWallets.has(walletAddr) && bnbAmount > 0) {
            const ring = state._machineFlowRing;
            ring.push({ ts: tick.timestamp, b: isBuy ? bnbAmount : -bnbAmount });
            const cutoff = tick.timestamp - (this._fp.machineFlowWinMs + this._fp.machineFlowMarginMs);
            let i = 0;
            while (i < ring.length && ring[i].ts < cutoff) i++;
            if (i > 0) ring.splice(0, i);
        }

        // ── T184 涌入状态机写点②（defer 专属补跑，T183 同款防双计：smartBotEligible
        //    仅 defer 路径置位；直推路径价格段已计，本段不跑）。SI-5 二修双向喂入
        //    （买+卖）。tick.price_bnb=行价与研究口径一致；vars.blockNumber 已 Number 化 ──
        if (vars.smartBotEligible === true && vars.blockNumber != null
            && (isBuy ? bnbAmount >= this._fp.inflowMinFirstBnb : bnbAmount > 0)
            && walletAddr && this._isInflowWallet(walletAddr)) {
            this._noteSmartInflow(state, walletAddr, tick.price_bnb || 0, bnbAmount,
                tick.token_amount || 0, tick.timestamp, vars.blockNumber, isBuy);
        }

        // ── holderTrend 原料（2026-10-14 slot 化改造）：blockNumber 桶持有者序列——
        //    与价格接受链解耦（离群/零价 tick 照样推进持有者桶）；blockNumber 缺失不推进
        //    （collector null 丢行/回测透传恒非空，不造兜底）。非 defer（正序）走覆盖快照
        //    （链序即喂序）；defer 乱序回推走事件缓冲+读取时重放（覆盖写=未来 holderCount
        //    前视、delta 前缀和的跨 0 事件集也随回放序漂移——重放是唯一序无关解）──
        if (blockNumber !== null) {
            if (vars.deferred === true) {
                this._recordHolderEvent(state, blockNumber, tokenAmount > 0 ? walletAddr : null, isBuy, tokenAmount);
                this._recordHolderHistoryDeferred(state, blockNumber, tick.timestamp, walletAddr, isBuy, tokenAmount);
            } else {
                this._pushHolderSeriesPoint(state, blockNumber);
                this._recordHolderHistoryDirect(state, blockNumber, tick.timestamp);
            }
        }

        // （T280g 捆绑拉盘簇的顺序聚合器原在此处〔钱包段〕：块号一变即 flush——位置对（真实 sender 在钱包段
        //   才齐），但实时两阶段喂食下钱包段是乱序回推的：不同块的 tick 交错到达时，同一个块会被拆进
        //   两个聚合器（4+4 钱包）而漏计。T288 起改为订单无关的块表：_bundleTrackBlock〔价格段〕登记块、
        //   _applyWalletAggregation 顶部〔钱包段〕写钱包与金额，见那两处。）

        // ── act* 8 键原料（2026-10-15 交易活跃度滑窗，取代已删的 cycle 分桶路由）：
        //    到达序 push + 首见 min 更新 + 摊销裁剪。照计语义（无 priceReliable/chainLate
        //    过滤，与 tradeCount/_recentTicks 同口径——活跃度看的是「有人动了」）；
        //    wallet null 行照计交易量、不进人数集。本方法每 tick 恰跑一次（直推或 defer
        //    回推），事件不重不漏 ──
        // T280e：bn=块号（crowdWallets30s「买前涌入钱包过多」的同块等额捆绑合一判定原料——
        //        事件环此前无块号；只加字段不动消费方=act* 族 bit 不变）
        // T291：li=logIndex（anchorTickIsBuy 同秒并列按块号、块内按 logIndex 定序的原料——
        //        三 collector _feedFa/_feedWallet 与回测 tick 恒带；同样只加字段不动其它消费方）
        state._activityEvents.push({ ts: tick.timestamp, w: walletAddr, buy: isBuy, bnb: bnbAmount, bn: tick.block_number, li: tick.log_index });
        // T388 块窗净额失衡度原料（同写点恰计一次，直推 / defer 回推均恰一次）：块号 → {b,s} 累计
        if (blockNumber !== null && blockNumber !== undefined) {
            const _bfn = Number(blockNumber);
            if (Number.isFinite(_bfn)) {
                let _bf = state._blkFlow.get(_bfn);
                if (!_bf) { _bf = { b: 0, s: 0 }; state._blkFlow.set(_bfn, _bf); }
                if (isBuy) _bf.b += bnbAmount; else _bf.s += bnbAmount;
                if (_bfn > state._blkFlowMax) state._blkFlowMax = _bfn;
                if (state._blkFlow.size > 96) {
                    const _lim = state._blkFlowMax - 64;
                    for (const k of state._blkFlow.keys()) if (k <= _lim) state._blkFlow.delete(k);
                }
            }
        }
        // T363 tradedBlkWin30s 原料（同写点恰计一次）：块号→最近事件 ts；>64 块时摊销清理 60s 外旧块
        if (tick.block_number != null) {
            const _ab = Number(tick.block_number);
            if (Number.isFinite(_ab)) {
                let _m = state._actBlockTs;
                if (!_m) _m = state._actBlockTs = new Map();
                const _prev = _m.get(_ab);
                if (_prev === undefined || tick.timestamp > _prev) _m.set(_ab, tick.timestamp);
                if (_m.size > 64) {
                    const _cut = Math.max(tick.timestamp, state.lastTickAt || 0) - 60000;
                    for (const [k, v] of _m) if (v < _cut) _m.delete(k);
                }
            }
        }
        if (walletAddr) {
            const _fs = state._walletFirstSeenTs.get(walletAddr);
            if (_fs === undefined || tick.timestamp < _fs) {
                state._walletFirstSeenTs.set(walletAddr, tick.timestamp);
            }
        }
        // T221 famous 跟单拥挤键写点（_activityEvents push 之后——锚创建时扫环补收
        // 同块已到行依赖本行已入环；本方法每 tick 恰跑一次=事件不重不漏同环）
        this._noteFollowCrowd(state, walletAddr, isBuy, tick.timestamp);
        this._pruneActivityEvents(state, tick.timestamp);

        // （earlyTrades* wallet 层原料已随 T71 2026-10-26 删除——perWallet/top1/uniform
        //  冻结窗族整族退役，见文件头注释与台账 T71）
        // launch 窗推进（首买 map 写点/分母累计均在后——触发出窗行不入窗）
        this._launchWindowAdvance(state, tick.timestamp);

        // ── bundle* 6 键原料（2026-10-16 BITCAT 案：5 bundler 同 block 首买 52.5% 窗内
        //    买盘推价，引擎 fire 峰顶买入后同 block 清仓 -35.8%；gmgnBundlerWalletRatio
        //    个数口径 27.8 未拦）：流通 = Σ买−Σ卖 双腿进出（加减交换律 → defer 乱序收敛）；
        //    block 买量含非首买行；首买事件仅 wallet 非空行入环（null wallet 无法按钱包
        //    聚簇，其买盘照计 sharePct 分母）。首买判定 = 全史 min 替换（不是 Set 到达序
        //    判重——乱序回推下晚到的更早首买要顶掉先记的伪首买，读点再按钱包去重保最早）──
        state._circTokens += isBuy ? tokenAmount : -tokenAmount;
        if (isBuy) {
            // T389 买单额度同区间原料：全史买入 tick 的 BNB 金额（钱包段唯一汇合点恰计一次；只追加、序无关）
            if (bnbAmount > 0) state._buyAmountsAll.push(bnbAmount);
            if (blockNumber !== null) {
                const _bb = state._blockBuyAgg.get(blockNumber);
                if (_bb) {
                    _bb.b += tokenAmount;
                    _bb.bnbB = (_bb.bnbB || 0) + bnbAmount; // T259b 空窗分界形状（块级买额 BNB）
                    if (walletAddr) _bb.wallets.add(walletAddr);
                } else {
                    state._blockBuyAgg.set(blockNumber, {
                        t: tick.timestamp, b: tokenAmount, bnbB: bnbAmount,
                        wallets: new Set(walletAddr ? [walletAddr] : []),
                    });
                }
                // T317 续四「小单托价」原料：全史 blk → 买入额（BNB）合计，**无尘埃门**、全史不裁
                // （与 _blockBuyWalletsAll 同款：_blockBuyAgg 会被滑窗淘汰、_buyBlocks 只收 >=0.01B 的单，
                // 「小单」本身 <0.01B 不能用它们）。读点 _sweepBlockStats 取扫筹块之后各块买入额中位数。
                state._blockBuyBnbAll.set(blockNumber, (state._blockBuyBnbAll.get(blockNumber) || 0) + bnbAmount);
                // 全史最大单 block 买量（2026-10-20 乌龟案由滚动 10s 窗改为全史）：块聚合
                // 按到达序只增，任一时刻的 _bb.b 都是该块已见累计 → 单调 max 更新即可，
                // 不随窗口滑出遗忘（乌龟 0xb2782a4a…fe7777 同块 4 钱包 0.59BNB/7.70e7 token
                // 在滚动版 +18s 后归零，全史版保留）。
                // ★分子口径修正（2026-10-20 用户二次裁定，가나디 0xa270…7777 120.5% 案）：
                // 因子分子 = 该块**买家钱包集合的当前净持仓**，不是块的毛买入量——毛买入
                // 单调不减，而卖出会把流通分母压缩，导致「买 127.5M 全卖光」的票仍显
                // 120.5%（分子 127.5M > fire 时净流通 105.8M）。改为当前持仓后：该块买家
                // 清仓 → 分子归 0 → 因子归 0（卖掉的筹码不再算控盘）。_maxBuyBlockWallets
                // 与 _blockBuyAgg 里的 Set 同一引用，块内后续买家自动并入；块继续增长时
                // 单调 max 判定不变（B 超过 A → 集合切到 B）。
                const _bbCur = state._blockBuyAgg.get(blockNumber);
                if (_bbCur.b > state._maxBlockBuyTokens) {
                    state._maxBlockBuyTokens = _bbCur.b;
                    state._maxBlockBuyBlk = blockNumber;
                    state._maxBuyBlockWallets = _bbCur.wallets;
                }
                // ── T313 续七 巨大购买块原料（2026-12-10 用户看 SAFUPILL 0x3c0e…7777：首笔后 1s 同块
                //    两笔大买单 1.97B+4.00B 把价格一口气拉 76%、同块另两个钱包各三笔共六笔出货 3.70B
                //    「一下子拉盘的形态一般会导致亏损，不能搞」→ 裁定「单块买额 >= 3 B 先干掉这种极端形态」）：
                //    全史单区块买入额（BNB）最大值。按块号聚合的 _bb.bnbB 只增 → 单调 max、永不遗忘
                //    （_blockBuyAgg 条目被滑窗淘汰后同块晚到行会新建条目从 0 起算——max 已锁存不受影响）。
                //    读取点发射 maxBlockBuyBnb；臂在因子过滤门层（mm_giant_buy_block，显式激活臂）。
                //    与上面 token 量的 _maxBlockBuyTokens 口径刻意分开：那是 token 数（块规模判定基准），
                //    本键是 BNB 金额——flap 非 BNB 计价盘两者不成比例。尘 tick（< minTickBnb）实时
                //    不喂 FA、回放尘门缺省开，两端同口径（写点在 processTick 的 isBuy 段，喂到才计）──
                //    与 _maxBlockBuyBnb 同写点、同「块号去重」语义：块买入额只增，但同一块会被多笔 tick 反复更新——
                //    直接「if 超 top2 就顶替」会把同一个块的中间值当第二块，故按块号去重维护 top1/top2 两个块 ──
                {
                    const _curBnbB = _bbCur.bnbB;
                    if (blockNumber === state._maxBlockBuyBnbBlk) {
                        // 当前块就是 top1 的块 → top1 增长，top2 不变（两值分属不同块）
                        state._maxBlockBuyBnb = _curBnbB;
                    } else if (_curBnbB > state._maxBlockBuyBnb) {
                        // 当前块（非 top1）超过 top1 → 旧 top1 降为 top2
                        state._secondBlockBuyBnb = state._maxBlockBuyBnb;
                        state._secondBlockBuyBlk = state._maxBlockBuyBnbBlk;
                        state._maxBlockBuyBnb = _curBnbB;
                        state._maxBlockBuyBnbBlk = blockNumber;
                    } else if (blockNumber === state._secondBlockBuyBlk) {
                        // 当前块就是 top2 的块 → top2 增长
                        state._secondBlockBuyBnb = _curBnbB;
                    } else if (_curBnbB > state._secondBlockBuyBnb) {
                        // 当前块（非 top1、非 top2）超过 top2 → 成为新 top2
                        state._secondBlockBuyBnb = _curBnbB;
                        state._secondBlockBuyBlk = blockNumber;
                    }
                }
                // 存量口径原料（2026-10-25 bundleClusterHoldCircPct，A/B 对比用户裁定）：
                // 全史 blk→买家 Set。刻意不与 _blockBuyAgg 的 wallets 共引用——该条目被
                // _pruneBundleEvents 滑窗淘汰后，同块晚到回推行会新建条目新 Set，同引用
                // 语义断裂；本 Map 全史不裁，Set.add 幂等 → 乱序回推收敛
                if (walletAddr) {
                    let _bw = state._blockBuyWalletsAll.get(blockNumber);
                    if (!_bw) {
                        _bw = new Set();
                        state._blockBuyWalletsAll.set(blockNumber, _bw);
                    }
                    const _bwBefore = _bw.size;
                    _bw.add(walletAddr);
                    // T325 多钱包捆绑买盘钱包占比原料（bundle4WalletBuyerSharePct）：
                    // 块买家钱包数 >=4 时，该块全部钱包并入「多钱包捆绑买家」并集。
                    // 跨线（3→4）时把已有 4 个钱包一并补入；过线后的新钱包直接并入。
                    // Set.add 幂等 → defer 乱序回推收敛（块钱包集合只增）。
                    if (_bw.size >= 4) {
                        if (_bwBefore < 4) {
                            for (const _mw of _bw) state._multiWalletBlockBuyers.add(_mw);
                        } else {
                            state._multiWalletBlockBuyers.add(walletAddr);
                        }
                    }
                    // T366 多钱包块内每钱包买额中位原料（bundle4WalletPerWalletMedianBnb）：
                    // 写点=_blockBuyWalletsAll 同处（wallet 段、真 sender、每行恰一次）；累加=交换律、
                    // 全史不裁 → defer 乱序回推收敛。写入时点不判断块是否过线——过线后读点按块内
                    // 钱包数 >=4 过滤；3→4 跨线时此前 3 个钱包的金额已在表中，无需补录。
                    let _bwb = state._blockBuyWalletBnbAll.get(blockNumber);
                    if (!_bwb) {
                        _bwb = new Map();
                        state._blockBuyWalletBnbAll.set(blockNumber, _bwb);
                    }
                    const _bwbHas = _bwb.has(walletAddr);
                    _bwb.set(walletAddr, (_bwb.get(walletAddr) || 0) + bnbAmount);
                    // T446 小额多钱包买入块（同块 >=5 钱包 ∧ 块内每钱包平均买入 < 0.2 BNB）原料：
                    //   按块聚合状态重判资格、增量维护 wallet→合格块计数（任意到达序收敛）
                    this._trackSmallBundle5Block(state, blockNumber, _bwb, walletAddr, _bwbHas);
                }
            }
            // ── 等额买簇原料（T74 2026-10-26 0x8c4a…7777 对倒案）：amountKey → 同额买入
            //    钱包 Set，跨块金额维度聚合（不依赖 blockNumber）；含非首买买盘行（分批
            //    分额是团伙形状）；尘埃门 earlyUniformDustBnb 以下不入桶（launch 等额臂
            //    同款参数——0.0001 级等额撞桶纯噪声）；Set.add 幂等 → defer 乱序回推收敛。
            //    ★T78（2026-10-27 历史回放反证）：amountKey=四位舍入（0.0001 BNB 精度），
            //    原 toFixed(6) 严格相等对微差规避形状结构性失效——本案 25 档 distinct 金额
            //    11 个间隔 <0.001（0.16471/0.16474 式刻意微差），6 位键下 fire 时三档簇
            //    (0.1647×6/0.2470×6/0.1314×3) 全部 size<3 不成桶=键对案票恒 0；四位舍入
            //    三档全中（回放 scripts/replay-observation-factors.cjs 实证）。浮点安全：
            //    Math.round(b*1e4)/1e4 数值归一后 toFixed(4)，规避 0.1+0.2 类累加误差形状 ──
            if (walletAddr && bnbAmount >= this._fp.earlyUniformDustBnb) {
                const _ek = (Math.round(bnbAmount * 1e4) / 1e4).toFixed(4);
                let _ew = state._evenBuyBuckets.get(_ek);
                if (!_ew) {
                    _ew = new Set();
                    state._evenBuyBuckets.set(_ek, _ew);
                }
                _ew.add(walletAddr);
                // ── T298 做市同块捆绑钱包块密度原料（2026-12-03 用户「有些做市者不用等额捆绑，
                //    就是捆绑钱包；等额捆绑是明显特征，但非等额捆绑也没问题」→ 做市块 =
                //    大额单（≥0.3B）∨ 同块 ≥3 钱包（等额非等额都算，即机器钱包簇）。
                //    新买入块号到达即闭合上一块判定（T313 续十九起块表按块号闭合、订单无关——见 _buyBlockTrack）──
                if (blockNumber != null) {
                    // T313 续十九（2026-12-11）：块表改为按块号闭合、订单无关（_buyBlockTrack）——原「当前打开块」
                    // 标量在实时两阶段喂食钱包段乱序回推时不收敛；直推 / 链上序下逐块读数逐位相同
                    this._buyBlockTrack(state, Number(blockNumber), walletAddr, bnbAmount);
                }
            }
            if (walletAddr) {
                // T151 出生窗累计买入（大户判据原料——与首买 map 分开：分单 0.15+0.15 也累计；
                // 刻意在 _pb 首买 ts 守卫外=每笔买入都累计；窗关停写=冻结语义）
                if (!state._launchWindowClosed) {
                    state._launchWalletBuys.set(walletAddr,
                        (state._launchWalletBuys.get(walletAddr) || 0) + bnbAmount);
                    // T178（2026-11-18 0xa025b8d8…7777 案 bt-v147，用户裁定「2 次超过钱包
                    // 捆绑买入且占总流动性比例太高→控不住就加因子过滤」）两波捆绑买入波数
                    // 原料：出生窗每块 per-wallet 买入（raw 逐块**含复购**——案源第二波是
                    // 同组 7 钱包在相邻块复购，首买簇键结构性看不见；窗推进已先行——触发
                    // 出窗行不入窗，与 _launchWalletBuys/_launchBuyBnb 对称）。null wallet 行
                    // 已被外层 if 挡住不入（解析缺失 router 归一少计宁漏）。
                    if (blockNumber !== null) {
                        let _lb = state._launchBlockBuys.get(blockNumber);
                        if (!_lb) {
                            _lb = new Map();
                            state._launchBlockBuys.set(blockNumber, _lb);
                        }
                        _lb.set(walletAddr, (_lb.get(walletAddr) || 0) + bnbAmount);
                    }
                }
                const _pb = state._walletFirstBuyTs.get(walletAddr);
                if (_pb === undefined || tick.timestamp < _pb) {
                    state._walletFirstBuyTs.set(walletAddr, tick.timestamp);
                    state._bundleEvents.push({
                        ts: tick.timestamp,
                        blk: blockNumber,
                        li: tick.log_index != null ? Number(tick.log_index) : null,
                        w: walletAddr,
                        bnb: bnbAmount,
                        trader: tick.trader_address || null,
                    });
                    // launch 首买（出生窗内；挂本 min 替换判定点=仅首买行入 map，更早
                    // 首买晚到覆盖 → defer 乱序序无关收敛；_LAUNCH_MAX_WALLETS 帽。
                    // 窗推进已在上文先行——触发出窗行不入 map）
                    if (!state._launchWindowClosed
                        && (state._launchFirstBuys.size < _LAUNCH_MAX_WALLETS
                            || state._launchFirstBuys.has(walletAddr))) {
                        state._launchFirstBuys.set(walletAddr, {
                            ts: tick.timestamp,
                            blk: blockNumber,
                            li: tick.log_index != null ? Number(tick.log_index) : null,
                            w: walletAddr,
                            bnb: bnbAmount,
                            trader: tick.trader_address || null,
                        });
                    }
                }
            }
        }

        // ── launch* 4 键分母（2026-10-17 Agentum 案方向 C：出生锚定捆绑簇）：出生窗内
        //    总买入 BNB（null wallet 行照计——本方法每 tick 恰跑一次，与 _activityEvents
        //    同到达面；对齐现行 bundleClusterSharePct 分母语义）。窗推进在 early advance
        //    旁已调（early 同构：触发冻结的出窗行不进窗=分子分母对称）──
        if (!state._launchWindowClosed && isBuy) state._launchBuyBnb += bnbAmount;
        // ── launch 出生窗同块卖出簇原料（T177 2026-11-18 0x65104a55…7777 案用户立法
        //    「在代币早期交易中，出现 10 个或以上的捆绑，无论买入还是砸盘，都不要买了」）：
        //    wallet → 出生窗累计卖出 BNB（尘线判据）+ blk → 卖出钱包 Set（同块簇计数）。
        //    窗推进已在 _launchWindowAdvance 先行——触发出窗行不入窗（与 _launchBuyBnb/
        //    首买 map 对称）；null wallet 行无法按钱包聚簇不入（本方法两段喂食均以
        //    resolver 终态行到达——sender 缺失回退 trader=路由归一 → 少计宁漏）。──
        if (!state._launchWindowClosed && !isBuy && walletAddr) {
            state._launchWalletSells.set(walletAddr,
                (state._launchWalletSells.get(walletAddr) || 0) + bnbAmount);
            if (blockNumber !== null) {
                let _sw = state._launchBlockSellWallets.get(blockNumber);
                if (!_sw) {
                    _sw = new Set();
                    state._launchBlockSellWallets.set(blockNumber, _sw);
                }
                _sw.add(walletAddr);
            }
        }
        // ── launch 首两波活跃块原料（T141 2026-11-15）：出生窗内每个块记首行 ts
        //    （尘门后任意 trade 行——buy/sell 都算「有交易」；写点在窗推进后 →
        //    触发出窗行不入窗，与 _launchBuyBnb/首买 map 对称）。min 更新幂等 →
        //    defer 乱序序无关收敛；块号/时间双键判「首块后 ≤2s 第一个有交易块」──
        if (!state._launchWindowClosed && blockNumber !== null) {
            const _lt = state._launchBlkFirstTs.get(blockNumber);
            if (_lt === undefined || tick.timestamp < _lt) {
                state._launchBlkFirstTs.set(blockNumber, tick.timestamp);
            }
        }
        this._pruneBundleEvents(state, tick.timestamp);
    }

    /**
     * 两阶段喂食第二段（2026-10-14 鸡蛋案）：collector sender 回查完成后补喂 wallet 聚合段。
     * 价格段已由 processTick({deferWallet:true}) 即时喂过（价格/流量/滑窗/市场截面），
     * 此处只补 wallet 段 + smartBot（price_accepted 透传重算）+ holderTrend 桶，再发一次
     * factorsUpdated（引擎买腿 debounce 天然合并双发，价格版先到先评）。
     * @param {Object} tick - 同 processTick 形状，另带 price_accepted（价格段 faResult 透传，
     *                          smartBot 补跑资格=priceReliable 等价重算的原料；缺省不补跑 smartBot）
     * @returns {Object|null} 补喂后的因子快照
     */
    applyWalletTick(tick, opts = {}) {
        const tokenAddress = tick.token_address;
        if (!tokenAddress || !tick.timestamp) return null;
        // fail-loud：wallet 段先于价格段=调用序错乱（两阶段契约被破坏），绝不静默建裸 state
        // （裸 state 无价格史 → currentPrice null → 消费侧全线失真）
        const state = this._states.get(tokenAddress);
        if (!state) {
            throw new Error(`[FA] applyWalletTick: token ${tokenAddress} 无 state——价格段必须先行（processTick deferWallet）`);
        }
        this._stats.walletDeferredApplied = (this._stats.walletDeferredApplied || 0) + 1;

        const isBuy = tick.trade_type === 'buy';
        const bnbAmount = tick.bnb_amount || 0;
        const tokenAmount = tick.token_amount || 0;
        const blockNumber = tick.block_number != null ? Number(tick.block_number) : null;
        const priceBnb = tick.price_bnb || 0;
        // smartBot 补跑资格 = 价格段 priceReliable 的等价重算。priceReliable = priceAccepted
        // && bnb≥minPriceUpdateBnb（priceAccepted 已含 !chainLate && !outlier && priceBnb>0）——
        // 价格段 faResult.priceAccepted 经 collector 透传，flag 缺省不跑（保守，观察因子）
        const smartBotEligible = tick.price_accepted === true
            && bnbAmount >= this._fp.minPriceUpdateBnb;

        // T340 市场总体活跃度：两阶段喂食的真 sender 钱包参与度补计（恰计一次；流量/笔数在价格段）
        this._marketOnWalletTick(tick.timestamp, isBuy, tick.sender_address || tick.trader_address || null);

        // T447 early_pullback_hold_refined：价格段把数据面行登记在 _eprPendingWallet（tickKey→rowSeq）；
        // 本段按 tickKey 取回并出队——命中=该 tick 属数据面、eprRowSeq 与价格段一致（乱序回推也按链序键
        // (block_number,log_index)≤P1 边界合并）；未命中=非数据面（outlier/尘/price<=0）跳过新键钱包写点。
        let _eprDataPlane = false;
        let _eprRowSeq = -1;
        if (state._eprPendingWallet.has(this._eprTickKey(tick))) {
            const _eprKey = this._eprTickKey(tick);
            _eprRowSeq = state._eprPendingWallet.get(_eprKey);
            state._eprPendingWallet.delete(_eprKey);
            if (state._eprPendingCount > 0) state._eprPendingCount--;
            _eprDataPlane = true;
        }

        this._applyWalletAggregation(state, tick,
            { isBuy, bnbAmount, tokenAmount, blockNumber, smartBotEligible, deferred: true,
              eprDataPlane: _eprDataPlane, eprRowSeq: _eprRowSeq });

        // T379 早期砸盘硬出口原料：defer 路径在钱包段回推时记一笔（真 sender 已定值；priceAccepted 经 collector 透传）
        this._noteSlamEvent(state, tick.timestamp, blockNumber, tick.log_index, isBuy, bnbAmount,
            tick.sender_address || tick.trader_address || null, tick.price_accepted === true && priceBnb > 0 ? priceBnb : null);

        let factors = null;
        if (opts.emitFactors !== false) {
            factors = this._buildFactorMap(state, tick.timestamp);
            if (factors) {
                this._stats.factorsEmitted++;
                this.emit('factorsUpdated', {
                    tokenAddress,
                    factors,
                    tick: {
                        token_address: tokenAddress,
                        trade_type: tick.trade_type,
                        price_bnb: priceBnb,
                        price_usd: tick.price_usd || null,
                        block_number: blockNumber,
                        timestamp: tick.timestamp,
                        // 链上标识透传（T109 卖确认 tick 去重，同 processTick emit 段注）
                        tx_hash: tick.tx_hash || null,
                        log_index: tick.log_index != null ? tick.log_index : null,
                    },
                    tokenState: state,
                });
            }
        }
        return factors;
    }

    /**
     * 构建某 token 当前因子快照（不推进状态；引擎 30s 时序快照/卖腿评估用）
     */
    buildFactorMap(tokenAddress, now = Date.now()) {
        const state = this._states.get(tokenAddress);
        if (!state) return null;
        return this._buildFactorMap(state, now);
    }

    /**
     * 买触发评估专用因子快照（2026-12-15 回测提速第二批）：只构建 neededKeys 引用
     * 的因子键（买腿 condition AST 收集的键集），跳过仅卖腿/门层/观察消费的昂贵计算。
     * 条件触发后由引擎再调 buildFactorMap 补建完整因子表；全量走 buildFactorMap 路径零变化。
     */
    buildTriggerFactorMap(tokenAddress, now = Date.now(), neededKeys = null) {
        const state = this._states.get(tokenAddress);
        if (!state) return null;
        if (!neededKeys) return this._buildFactorMap(state, now);
        const keySet = neededKeys instanceof Set ? neededKeys : new Set(neededKeys);
        // 快速路径（2026-12-17 回测提速第四批）：neededKeys 全部在支持清单内且未持仓
        // → 只算被引用键（跳过 400+ 键大对象分配）。持仓票/含清单外键 → 原完整路径。
        if (state._positions.size === 0 && this._canUseSubsetFactorMap(keySet)) {
            // 复用单一判定谓词（preFilter 出窗计数与返回 null 同点——不复制判定式，源码锁 D3 两处同形）
            if (this.shouldSkipTickBuild.call(this, tokenAddress, now)) return null;
            return this._buildSubsetFactorMap(state, now, keySet);
        }
        return this._buildFactorMap(state, now, { neededKeys: keySet });
    }

    /**
     * 注入 buy condition age 区间粗筛（pumpfun 回迁；引擎侧注入——BacktestEngine
     * 2026-10-12 默认开；实时引擎批次 6（2026-10-15）平移同默认开，
     * fourmemeWs.faPreFilter===false / backtest.faPreFilter===false 显式关闭）。
     * 多买策略并行：传区间数组（每策略一个，从各自 buy condition AST 提取），
     * token 落在【任一】区间内即计算（并集）；数组元素字段缺省填 0/Infinity；
     * 传 null/undefined/空数组清除（不过滤）。
     *
     * ⚠语义边界：跳过 = buildFactorMap 返回 null → 引擎侧超龄未持仓 token 的
     * 策略评估一并跳过（token 已出买窗永不再买）；买卖零影响由
     * AND 链出 age 区间必 false 保证；双跑对拍臂 pf0（69b43310）验证中
     * @param {Array<{minAgeMinutes?:number, maxAgeMinutes?:number}>|null} ranges
     */
    /**
     * T118 断流足额门阈值注入（引擎 ctor 从 stallClose.minTickBnb 读入；缺省 null=关）：
     * 开启后 processTick 价格段对 bnbAmount >= v 的 tick 另推 lastSubstantialTickAt 水位
     * （Math.max 防回拨，与 lastTickAt 同点同防）；微量成交（0.001 ≤ bnb < v，过尘门
     * 进 FA 但不够格）只推进 lastTickAt 不算流动性证据。v 非正数视为关（与引擎侧
     * Number.isFinite && > 0 同判）。
     * @param {number|null} v BNB 阈值
     */
    setSubstantialTickBnb(v) {
        this._substantialTickBnb = Number.isFinite(v) && v > 0 ? v : null;
    }

    // ── T189 burst 承接冷盘（2026-11-19）：ring 开关 + arm/view/clear 三接口 ──
    //   状态=state._bcArm {t0Ms, ownWallets:Set}（检查点回溯视图，无累计态）；
    //   clearBuyState 同步清理（卖出/清仓解除观测）

    /** 引擎 burstCooldown 段在场时注入 true（ring 才开始记录；关=零开销） */
    setBurstCrewRingEnabled(v) {
        this._bcRingEnabled = v === true;
    }

    /**
     * 买入成交点登记观测（引擎买成功分支调用；t0=成交时刻——实时墙钟/回测虚拟 tickTs）
     * @param {string} tokenAddress
     * @param {number} t0Ms
     * @param {string[]|Set<string>} [ownWallets] 自己的钱包（live 链上自己的买 tick
     *   不得计入承接——0.2B 会直接豁免；虚拟/回测无自己链上 tick 传空）
     */
    armBurstCooldown(tokenAddress, t0Ms, ownWallets = []) {
        const state = this._states.get(tokenAddress);
        if (!state || !Number.isFinite(t0Ms)) return false;
        const own = new Set([...(ownWallets || [])].map(w => String(w).toLowerCase()).filter(Boolean));
        state._bcArm = { t0Ms, ownWallets: own };
        return true;
    }

    /**
     * 承接视图（引擎扫描点调用；内部=locateBurstCrew 回溯 + 承接分桶——纯查询）
     * @returns {object|null} 无 arm/ring → null
     */
    getBurstCooldownView(tokenAddress, cfg) {
        const state = this._states.get(tokenAddress);
        if (!state || !state._bcArm) return null;
        return buildBurstCooldownView(state._bcRing || [], state._bcArm, cfg || BURST_COOLDOWN_DEFAULTS);
    }

    /** 解除观测（30s 存活解除/清仓；幂等） */
    clearBurstCooldown(tokenAddress) {
        const state = this._states.get(tokenAddress);
        if (state) state._bcArm = null;
    }

    setPreFilter(ranges) {
        if (!ranges || (Array.isArray(ranges) && ranges.length === 0)) {
            this._preFilter = null;
            return;
        }
        this._preFilter = (Array.isArray(ranges) ? ranges : [ranges]).map(r => ({
            // 无下界子句（如 tokenAgeSec < 90 单上界）缺省 -Infinity 而非 0：age 锚是
            // experiment_tokens.created_at（发现墙钟，晚于链上首 tick）→ 负 age tick 真实
            // 普遍存在且 tokenAgeSec<90 对负值为真——填 0 会误杀出生头几秒的 fire 评估
            // （2026-10-12 perf 臂 17da408e vs v0 5517e3db 信号 2s 漂移事故：SJ 0x0474…7777
            // 锚+1.57s，li225→li719 首真漂移，双版本对拍归因）。-Infinity 时判定
            // age < r.minAgeMinutes 恒 false = 零跳过，语义精确等价「无下界」
            minAgeMinutes: r.minAgeMinutes ?? -Infinity,
            maxAgeMinutes: r.maxAgeMinutes ?? Infinity,
        }));
    }

    /** preFilter 跳过计数（回测收尾探针） */
    getPreFilterSkipped() {
        return this._preFilterSkipped;
    }

    /**
     * preFilter 出窗纯判定（P18 tick 路径 build 条件化配套，2026-10-13 回测性能案）：
     * 逐字复刻 _buildFactorMap 内 preFilter 判定（age 算式 + inAnyRange 同形），skip 时
     * 与 build-null 路径同点累计 _preFilterSkipped（探针口径不变）。引擎侧
     * backtest.tickBuildSkip 开启时，未持仓票先走本谓词——出窗票免掉整次 build 调用
     * （等价性：谓词 true ⇔ buildFactorMap 返回 null，单测对拍锁定）。
     * state 缺失 / preFilter 未注入 / 持仓票 → false（交回 buildFactorMap 的
     * state-null / 内部判定现状路径）。live 引擎不调用（批次 6 平移后 live 出窗票
     * 经 _buildFactorMap 返回 null 不 emit——同族副作用序列，无需本谓词）。
     */
    shouldSkipTickBuild(tokenAddress, now) {
        if (!this._preFilter) return false;
        const state = this._states.get(tokenAddress);
        if (!state || state._positions.size > 0) return false;
        const age = state.createdAtMs ? (now - state.createdAtMs) / 60000 : 0;
        const inAnyRange = this._preFilter.some(r => !(age < r.minAgeMinutes || age > r.maxAgeMinutes));
        if (!inAnyRange) {
            this._preFilterSkipped++;
            return true;
        }
        return false;
    }

    // ═══════════════ 持仓状态（per-position）═══════════════

    /**
     * 买信号 fire 时刻标记（引擎 _runBuyEvaluation fire 价捕获后调用，2026-10-15 双口径
     * 裁定）：开启 fire→成交窗的峰值追踪——preBuy/GMGN 检查窗（live 实测 10-17s）内的
     * 冲高由双轨推进点记账，买入成功 setBuyState 消费回填（信号口径峰值从 fire 起算，
     * 0xc7fe…7777 案：preBuy 窗 +23.6% 冲高漏计致 P11 回撤臂永不具资格）。
     * 覆写式单槽——同 token 再次 fire 自然重置（上次失败窗的残峰不跨 fire）；引擎
     * finally clearBuyFire 兜底清理。peakAny 轨以 fire 价初始化（fire 价=已接受价链
     * 产物）；peakRel 轨 0 哨兵——严格只吃 priceReliable tick，不注入未经尘门的 fire 价。
     */
    markBuyFire(tokenAddress, firePriceBnb) {
        const state = this._states.get(tokenAddress);
        if (!state) return;
        state._pendingBuyFire = {
            peakAnyBnb: Math.max(firePriceBnb || 0, state.currentPriceBnb || 0),
            peakAnyAt: null,
            peakRelBnb: 0,
        };
    }

    /** 清除 pending fire 峰（买路径失败/异常兜底；泄漏本身无害——只被 setBuyState 消费） */
    clearBuyFire(tokenAddress) {
        const state = this._states.get(tokenAddress);
        if (!state) return;
        state._pendingBuyFire = null;
    }

    /**
     * 引擎买入成功后登记持仓（买入价/时间锚点，takeProfit/stopLoss 因子原料）。
     * @param {string} tokenAddress
     * @param {{buyPriceBnb: number, buyPriceUsd: number|null, buyTime: number,
     *          buySignalAt?: number, buyExecutedPriceBnb?: number|null}} buyState
     *   - buySignalAt：信号（fire）时刻 ms——holdDuration 因子起算锚，缺省回落 buyTime
     *     （旧调用形状 bit 一致：手工交易/重启恢复锚点/回测无延迟场景）
     *   - buyExecutedPriceBnb：执行口径 BNB 价（live=余额差法成交价；虚拟/回测执行=信号
     *     价无独立真相 → null）
     * @param {string} [positionKey] - 多仓键（默认 'default'）；最新仓决定顶层 buyPrice 族因子
     */
    /**
     * T240 做市专属卖腿（2026-11-27 用户裁定「走这一臂的，一旦明显失去了做市商
     * 形态，就得卖出」）：标记本仓买入臂的 pointType（买成交点引擎调用）。
     * 写一次：首买臂定终身（buyPhase first 每票只买一次；补买/换臂不覆盖）；
     * pointType 非字符串/空串 → no-op（不写脏值）。boughtByPointType 因子键由
     * buildFactorMap 发射（null=未买/非 pointType 路径——卖腿 == 比较恒 false 惰性）。
     */
    markBoughtByPointType(tokenAddress, pointType) {
        const state = this._states.get(tokenAddress);
        if (!state) return;
        if (state._boughtByPointType != null) return; // 写一次
        if (typeof pointType !== 'string' || !pointType) return;
        state._boughtByPointType = pointType;
    }

    /**
     * T265 续二 低活跃度断流过滤门（2026-11-30 用户裁定「增加一个低活跃度代币断流信号过滤门，
     * 如果代币在买入点位之前，活跃度就很低，那么它的断流在价格基本不降的前提下，就要宽松些」）：
     * 锁存**买入点位时刻**（asOfMs=买信号 fire 时刻）前 30s 成交额 actTotalBnb30s → 因子键
     * entryActTotalBnb30s（卖出门层判「买入前活跃度就很低」的判据源）。写一次：首买定终身
     * （与 markBoughtByPointType 同构，clearBuyState 不重置——buyPhase first 每票只买一次）。
     * 纯读事件环（as-of 窗 [asOf−30s, asOf] 严格上下界，防前视：now 由调用方传入，禁 Date.now）；
     * asOfMs 非有限数 → no-op（不写脏值）。**只有策略买成交点调用**（两引擎同款）——手工买 /
     * 重启恢复持仓不锁存 = null = 门层不生效（断流止损照常，宁按旧行为卖也不拿残缺证据放宽）。
     * @param {string} tokenAddress
     * @param {number} asOfMs - 买信号 fire 时刻（ms；实时=signal.timestamp、回测=成交虚拟时刻）
     */
    markEntryActivity(tokenAddress, asOfMs) {
        const state = this._states.get(tokenAddress);
        if (!state) return;
        if (state._entryActTotalBnb30s != null) return; // 写一次
        if (typeof asOfMs !== 'number' || !Number.isFinite(asOfMs)) return;
        // as-of 严格上界：窗 = [asOf−30s, asOf]（下界与 _activityFactors 的 actTotalBnb30s 同口径、含 fire tick 本身）。
        // 不直接调 _activityFactors——它只设下界（其读点「未来行不可达」成立），而本函数在**买成交点**调用、
        // 晚于 fire：实盘里环上可能已有 ts > fire 的成交，不设上界会被算进「买入点位前 30s」
        const lo = asOfMs - 30000;
        let act30 = 0;
        for (const e of state._activityEvents) {
            if (e.ts >= lo && e.ts <= asOfMs) act30 += e.bnb;
        }
        if (Number.isFinite(act30)) state._entryActTotalBnb30s = act30;
    }

    /**
     * T268 疑似弱庄币 latch（2026-11-30 用户裁定「把这一类代币从持续爬升中拆分出去，
     * 作为疑似弱庄币」——卖侧消费：弱庄检测腿 + 通过门 weak_zhuang）：
     * 锁存**买入成交信号**的 pointType 是否 suspected_weak_zhuang → 因子键
     * entryWeakZhuangShape（1=弱庄 / 0=非弱庄）。写一次：首买定终身（与
     * markBoughtByPointType/markEntryActivity 同构，clearBuyState 不重置）。**只有策略
     * 买成交点调用**（两引擎同款）——手工买 / 重启恢复持仓不锁存 = null = 时间腿
     * 不触发、门不生效（宁按旧行为也不拿残缺证据）。isWeak 非布尔 → no-op（不写脏值）。
     */
    markEntryWeakZhuang(tokenAddress, isWeak) {
        const state = this._states.get(tokenAddress);
        if (!state) return;
        if (state._entryWeakZhuangShape != null) return; // 写一次
        if (typeof isWeak !== 'boolean') return;
        state._entryWeakZhuangShape = isWeak ? 1 : 0;
    }

    /**
     * T319 续二 买入前提确认锁存（2026-12-15 用户「我们买入是因为它是"做市币"，但如果这个前提不成立了，
     * 那么确实应该快速卖出而不是一直拿着」）。**策略买成交点**调用（两引擎同款，引擎 _premiseArmAtFill）：
     *   premise 非空 = { confirmTypeId, sinceMs, timeoutMs } → 置「待确认」（confirmed=false）；
     *   null = 买入类型不带 premise → 清。
     * 覆盖写（每个仓位各自一份——早买离场后同一票被普通做市腿再买 = 新仓位无前提；与 _boughtByPointType /
     * _entryActTotalBnb30s 的「写一次首买定终身」刻意不同）；clearBuyState 仓位全清即清（与 burst 承接冷盘
     * _bcArm 同款——防陈旧前提作用到下一个仓位〔手工买 / 重启恢复持仓不经策略买成交点 = null = 机制不生效〕）。
     * 形状非法 → no-op 返回 false（不写脏值）。T367：前提状态投影为因子键 `entryPremiseFailed`（buildFactorMap
     * 现算：待确认 ∧ 未确认 ∧〔failed=true ∨ now > sinceMs+timeoutMs〕→ 1，否则 0），由策略包因子卖腿消费。
     * @param {string} tokenAddress
     * @param {{confirmTypeId:string, sinceMs:number, timeoutMs:number, confirmGate?:boolean, confirmCondition?:string}|null} premise
     * @returns {boolean} 是否写入
     */
    setEntryPremise(tokenAddress, premise) {
        const state = this._states.get(tokenAddress);
        if (!state) return false;
        if (premise === null || premise === undefined) { state._entryPremise = null; return true; }
        const { confirmTypeId, sinceMs, timeoutMs, confirmGate, confirmCondition } = premise || {};
        if (typeof confirmTypeId !== 'string' || !confirmTypeId
            || typeof sinceMs !== 'number' || !Number.isFinite(sinceMs)
            || typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return false;
        if (confirmCondition !== undefined && confirmCondition !== null
            && (typeof confirmCondition !== 'string' || !confirmCondition.trim())) return false;
        state._entryPremise = {
            confirmTypeId, sinceMs, timeoutMs, confirmGate: confirmGate !== false,
            confirmCondition: typeof confirmCondition === 'string' ? confirmCondition : null,
            failed: false, confirmed: false, confirmedAtMs: null, checking: false,
        };
        return true;
    }

    /**
     * T367：确认腿在确认帧门拒 = 前提判失效（终态，写一次；此前已确认 / 无前提 / 未注册 → false）。
     * 置位后 entryPremiseFailed 因子恒 1（即便之后因子表短暂满足确认判据也不再翻案），由因子卖腿离场。
     */
    markEntryPremiseFailed(tokenAddress) {
        const state = this._states.get(tokenAddress);
        const p = state ? state._entryPremise : null;
        if (!p || p.confirmed || p.failed) return false;
        p.failed = true;
        return true;
    }

    /** T319 续二：本仓前提锁存的只读副本（null=无前提 / 未注册） */
    getEntryPremise(tokenAddress) {
        const state = this._states.get(tokenAddress);
        const p = state ? state._entryPremise : null;
        return p ? { ...p } : null;
    }

    /**
     * T319 续二 续三：前提离场撤回回合时，把「首买锚」类入场态一并复位——这一轮不算数，下一次买入重新成为这一票的首买。
     * ★为什么：入场锚定的单调计数（T280g 捆绑拉盘簇 `_entryBundleBuyClusters` / 首买锚 `_bundleCountingSince` / 相邻簇间距）
     *   与写一次的买入臂锁存（`_boughtByPointType` / `_entryActTotalBnb30s` / `_entryWeakZhuangShape`）只在「首买」写、全清不重置——
     *   前提离场后再买回来的仓位会继承早买那一轮的锚：早买到再买之间的簇被算进「入场后」，捆绑拉盘离场腿在再买仓位上
     *   误触发（第二轮对拍金狗 190 `0xbdbc5a1b`：再买 13 秒后被全清 +5%，基线拿到毕业 +264%）。
     * 已计簇的块标记不动（它们早于新的首买锚，不会重计）。**只有引擎在前提离场撤回回合成功后调用**。
     */
    revertEntryAnchors(tokenAddress) {
        const state = this._states.get(tokenAddress);
        if (!state) return false;
        state._bundleCountingSince = null;
        state._entryBundleBuyClusters = 0;
        state._entryBundlePairMinGapSec = null;
        state._bundleClusterTs = null;
        state._boughtByPointType = null;
        state._entryActTotalBnb30s = null;
        state._entryWeakZhuangShape = null;
        return true;
    }

    /**
     * T319 续二 续二：标记「确认帧补门评估中」（前提条件刚成立、统一门层正在按确认类型的 policy 评估）。写一次：
     * 待确认 ∧ 未在评估 → true；已在评估 / 已确认 / 无前提 → false（防同一票重复评估）。评估期间 _premiseObserve 恒 none
     *（既不重复发起、也不按时限离场——等这次评估的结论）。
     */
    markEntryPremiseChecking(tokenAddress) {
        const state = this._states.get(tokenAddress);
        const p = state ? state._entryPremise : null;
        if (!p || p.confirmed || p.checking) return false;
        p.checking = true;
        return true;
    }

    /** T319 续二 续二：确认帧补门评估结束（通过 / 离场 / 异常）后解除「评估中」；无前提或已确认 → no-op */
    releaseEntryPremiseChecking(tokenAddress) {
        const state = this._states.get(tokenAddress);
        const p = state ? state._entryPremise : null;
        if (p) p.checking = false;
    }

    /**
     * T319 续二：前提条件成立 → 待确认变已确认（写一次；已确认 / 无前提 / 未注册 → false）。
     * @param {string} tokenAddress
     * @param {number} atMs - 确认时刻（实时=墙钟、回测=虚拟时钟——调用方传入，禁 Date.now）
     */
    confirmEntryPremise(tokenAddress, atMs) {
        const state = this._states.get(tokenAddress);
        const p = state ? state._entryPremise : null;
        if (!p || p.confirmed) return false;
        p.confirmed = true;
        p.confirmedAtMs = typeof atMs === 'number' && Number.isFinite(atMs) ? atMs : null;
        return true;
    }

    /**
     * 纠正过错式买入（2026-12-02 用户「如果是因为止损卖出，那么就因为涨势恢复买入，
     * 如果是因为断流卖出，那么就因为交易流恢复买入」）：锁存**最近一次策略卖出成交**的
     * 离场腿 kind → 因子键 lastExitKind（'stall' 断流 / 'downtrend' 下跌止损 /
     * 'weak_zhuang' 弱庄时间 / 'mm_exit' 做市专属卖腿〔做市形态破位·做市币止损·做市币破位，T353〕/
     * 'other' 止盈·毕业·尖刺·硬止损等）。**覆盖写**
     * （与 markBoughtByPointType 写一次不同）：取「最后一次卖出腿」=离场原因（首回合
     * 全清前可能多条腿参与，最后归零的那条才是离场原因）。补仓后再次离场会覆盖，但
     * rebought 已置位、回补腿不再触发（跨腿每票补一次去重）。kind 由引擎 classifyExitKind
     * （stall-sell-leg.js）按卖腿 condition 签名判定；非白名单字符串 → no-op（不写脏值）。
     * @param {string} tokenAddress
     * @param {string|null} kind - 'stall' | 'downtrend' | 'weak_zhuang' | 'mm_exit' | 'other'
     */
    markLastExitKind(tokenAddress, kind, atMs) {
        const state = this._states.get(tokenAddress);
        if (!state) return;
        if (kind !== 'stall' && kind !== 'downtrend' && kind !== 'weak_zhuang' && kind !== 'mm_exit' && kind !== 'other') return;
        state._lastExitKind = kind;
        if (typeof atMs === 'number' && Number.isFinite(atMs)) state._lastExitAt = atMs;
    }

    /**
     * 纠正过错式买入·续三（2026-12-03 用户「断流卖出时若确认弱庄无承接就不再买回」）：
     * 锁存**最近一次断流卖出**时弱庄无承接通过门（weak_zhuang pass gate）是否命中——
     * 因子键 lastExitWeakZhuang（1=弱庄无承接命中 / 0=未命中 / null=未发生过断流卖出）。
     * 只在断流卖出成交点调用（引擎按 classifyExitKind==='stall' 判断）；覆盖写。
     * 弱庄无承接门 hit 由引擎从卖出过滤门层产物 sellGate.gateLayer.rows 提取（weak_zhuang 门 hit）。
     * @param {string} tokenAddress
     * @param {boolean} hit - weak_zhuang 通过门是否命中（弱庄无承接）
     */
    markLastExitWeakZhuang(tokenAddress, hit) {
        const state = this._states.get(tokenAddress);
        if (!state) return;
        state._lastExitWeakZhuang = hit ? 1 : 0;
    }

    /**
     * 纠正过错式买入：锁存「已回补」→ 因子键 rebought（1=已回补 / null=未回补）。写一次：
     * 回补腿成交点调用（两引擎同款）；跨腿每票补一次去重（臂1 止损后回补 / 臂2 断流后回补
     * 各自 maxExecutions 只数本腿，同一票可能先臂1 后臂2 各补一次——两条回补腿 condition
     * 前置 rebought == null 拦截第二次）。非回补成交（首买/其它腿）不调用=恒 null 不拦截。
     */
    markRebought(tokenAddress) {
        const state = this._states.get(tokenAddress);
        if (!state) return;
        if (state._rebought != null) return; // 写一次
        state._rebought = 1;
    }

    setBuyState(tokenAddress, buyState, positionKey = 'default') {
        const state = this._states.get(tokenAddress);
        if (!state) return;
        // pending fire 峰消费：highest（任意接受价轨）吃 peakAny、peakProfitPct（可靠价轨）
        // 吃 peakRel；无标记（回测串行/手工/恢复锚点/旧调用形状）三项逐位退化为旧行为
        // （回测 parity 红线：无 mark 的 setBuyState 与旧版 bit 一致）
        const pend = state._pendingBuyFire || null;
        const anchorBnb = buyState.buyPriceBnb || 0;
        const prevPos = state._positions.get(positionKey) || null;
        const initBuyTime = buyState.buyTime || Date.now();
        const initHighSinceBuyBnb = Math.max(anchorBnb, state.currentPriceBnb || 0, pend ? pend.peakAnyBnb : 0);
        // T323 续二：入仓即（含 fire→成交窗冲高）已 ≥ 40 BNB 市值 → 首达 40 时票龄初值（冲高时刻 − createdAtMs）
        const initMcap40TokenAgeSec = (state.totalSupply > 0 && initHighSinceBuyBnb * state.totalSupply >= _MEGA_CAP_MCAP_BNB)
            ? Math.max(0, (((pend && pend.peakAnyAt) || initBuyTime) - state.createdAtMs) / 1000)
            : null;
        const pos = {
            buyPriceBnb: anchorBnb,
            buyPriceUsd: buyState.buyPriceUsd || null,
            buyTime: initBuyTime,
            buySignalAt: buyState.buySignalAt ?? buyState.buyTime ?? null,
            buyExecutedPriceBnb: buyState.buyExecutedPriceBnb ?? null,
            // T84 入场市值锚（2026-10-28 早期叙事臂）：本仓**首买** fire 价口径市值
            // （anchorBnb × totalSupply，BNB 域与 marketCap 同批）——卖腿豁免臂
            // `entryMarketCap >= X`（T79 地板/衰竭腿免误杀）与早期臂专属腿
            // `entryMarketCap < X` 域限定的判据源。补买不覆盖（臂身份=首买锚定，
            // clearBuyState 全清后才重置）；锚/总量缺失 → null fail-closed（豁免臂
            // 恒 false=原腿照管、专属臂恒 false=不触发，两侧退回现行卖腿保护）；
            // 重启恢复锚点继承 buyPriceBnb 的「重启后首价近似」语义
            entryMarketCapBnb: (prevPos && prevPos.entryMarketCapBnb != null)
                ? prevPos.entryMarketCapBnb
                : (anchorBnb > 0 && state.totalSupply > 0 ? anchorBnb * state.totalSupply : null),
            // T133 famous near_launch 入场锚快照（2026-11-10 卖臂）：登记时刻的
            // famous near_launch 区间买入计数（全史单调计数器），差值=「本仓入场
            // 以来 famous 在 near_launch 新进了几笔」——单调 latch，入场前的 famous
            // 进场不计。补买轮各自重锚（T113 同款）
            entryFamousNearLaunchBuys: state._famousNearLaunchBuys || 0,
            // T136 金额锚快照（卖臂 v2 金额门）：同计数锚并行的 BNB 累计（差值 latch 同款）
            entryFamousNearLaunchBuyBnb: state._famousNearLaunchBuyBnb || 0,
            // T161 famous 发行价上方域锚快照（famous-trim 两段减仓卖臂）：买/卖双累计
            // 各自差值 latch（补买轮各自重锚，T113 同款）
            entryFamousLaunchZoneBuyBnb: state._famousLaunchZoneBuyBnb || 0,
            entryFamousLaunchZoneSellBnb: state._famousLaunchZoneSellBnb || 0,
            // T147 等额捆绑簇（bundle-wave-exit 卖臂）：**入场清零**（per-仓计数器语义=
            // 「本仓入场以来涌现的最大等额捆绑簇钱包数」——max 型计数器差值会被入场前
            // 更大历史簇淹没〔入场后 5 簇在历史 9 簇下不可见，C1 夹具反证〕，清零直读
            // 消灭该缺陷；未持仓段无消费者、补买轮各自重锚=每仓独立。锚快照留审计轨迹
            entryMaxEqualBundleWallets: state._maxEqualBundleWallets || 0,
            highestPriceSinceBuyBnb: initHighSinceBuyBnb,
            highestPriceSinceBuyAt: (pend && pend.peakAnyAt) || buyState.buyTime || Date.now(),
            // T323 续二：首次达到 40 BNB 市值时的 token 年龄秒数（写一次；从未到达=null）——mega_cap 档
            // 只覆盖「刚发布不久（≤180s）就冲到 40 BNB」的持仓（后期到达走 ultra_cap 原规则）
            mcap40TokenAgeSec: initMcap40TokenAgeSec,
            highestHoldersSinceBuy: state.holderCount || 0,
            highestHoldersSinceBuyAt: buyState.buyTime || Date.now(),
            // 回迁批 1 H 组：峰值利润 running max（新仓归零；fire 窗内有可靠价冲高则
            // 直接以回填值起步——peakProfitPct 语义=信号口径峰值利润，从 fire 起算）
            peakProfitPct: (pend && pend.peakRelBnb > 0 && anchorBnb > 0)
                ? Math.max(0, (Math.max(anchorBnb, pend.peakRelBnb) / anchorBnb - 1) * 100)
                : 0,
            // T333 首块买入钱包清仓硬出口：入场时快照「首块内买入 ≥0.1 BNB 且此刻仍持有」的钱包集；
            // 持仓后 3 秒内其中任一钱包清仓（累计买≈卖）→ _fbExitAt 锁存（读点 getFirstBlockBuyerExit）
            _fbExitWatch: (() => {
                const watch = new Set();
                if (state._firstBlockBuyerBnb && state._firstBlockBuyerBnb.size > 0) {
                    for (const [w, b] of state._firstBlockBuyerBnb) {
                        if (b >= FIRST_BLOCK_BUYER_MIN_BNB && (state._walletNetTokens.get(w) || 0) > 0) watch.add(w);
                    }
                }
                return watch;
            })(),
            _fbExitAt: null,
            _fbExitWallet: null,
            // T347 做市币成交后无新买盘硬出口：成交锚（ms，新仓=成交时刻；重启恢复=原 buyTime → 已过窗不触发）
            // + 成交后累计外部买入额（价格段写点；新仓归零）
            _nbAnchorMs: initBuyTime,
            _nbCumBnb: 0,
            // post-fill wash exit：成交时刻同块精确同额对倒对累计快照（差值锚；补买/新仓各自重锚，
            // 重启恢复取恢复时点计数 → 只计恢复后新对）
            _pwPairCountAtFill: state._sbEqBnbPairCount || 0,
            // post-fill rt wave（P-20261222-4163-rtwave）：本仓成交后「同块进→同块原数卖回」分组计数
            // （新 pos 即重锚 → 只计成交后卖单；补买/新仓/重启恢复各自从 0 起）
            _pwRtWaveGroups: new Map(),
            _pwRtWaveMax: 0,
        };
        // T147 等额捆绑簇入场清零（per-仓计数器语义：本仓入场以来最大簇——max 型
        // 差值会被入场前历史簇淹没，C1 夹具反证；清零点先于 set，本仓读数从 0 起）
        state._maxEqualBundleWallets = 0;
        // T280e：捆绑拉盘簇计数起点（首买锚——之前的簇不计）
        if (state._bundleCountingSince == null) state._bundleCountingSince = pos.buyTime || Date.now();
        state._positions.set(positionKey, pos);
        state._lastPositionKey = positionKey;
        state._pendingBuyFire = null; // 消费即清（失败重 fire 由引擎 finally clearBuyFire 兜底）
    }

    /**
     * 清除持仓（卖出完成/止损后）
     */
    clearBuyState(tokenAddress, positionKey = 'default') {
        const state = this._states.get(tokenAddress);
        if (!state) return;
        state._positions.delete(positionKey);
        if (state._lastPositionKey === positionKey) {
            const remaining = [...state._positions.keys()];
            state._lastPositionKey = remaining.length > 0 ? remaining[remaining.length - 1] : null;
        }
        // T189 burst 承接冷盘：仓位全清同步解除观测（再买由买成功点重新 arm）
        if (state._positions.size === 0) state._bcArm = null;
        // T319 续二 买入前提确认：仓位全清同步清除（陈旧前提不得作用到下一个仓位；再买由买成交点重新锁存）
        if (state._positions.size === 0) state._entryPremise = null;
    }

    /**
     * T333 首块买入钱包清仓硬出口读点（引擎持仓路径调用）：本仓入场后 3 秒内首块买入钱包清仓 → 返回事件
     * { atMs, wallet }；无 / 未触发 / 无持仓 → null。仓位全清（clearBuyState）随 pos 删除自然清除。
     */
    /**
     * T379 早期单块砸盘无承接硬出口·原料记一笔（直推 / defer 钱包段各恰一次）：
     *   仅票龄 ≤ringMaxMs 的早期 tick 入环（_slamRing）；环内按链上真序 (bn, li) 读点重放（与喂食序无关）。
     *   p=该 tick 经价格接受（priceAccepted: !chainLate ∧ 非 outlier ∧ p>0）的价格，否则 null（承接价用最近接受价）。
     */
    _noteSlamEvent(state, ts, bn, li, isBuy, bnb, wallet, priceAcceptedBnb) {
        if (!state || !Number.isFinite(ts)) return;
        const base = Number.isFinite(state.createdAtMs) ? state.createdAtMs : state.firstTickAt;
        if (Number.isFinite(base) && ts - base > SLAM_NO_COVER.ringMaxMs) {
            if (state._slamRing && state._slamRing.length) state._slamRing = null;
            return;
        }
        const bnN = bn != null && Number.isFinite(Number(bn)) ? Number(bn) : null;
        const liN = li != null && Number.isFinite(Number(li)) ? Number(li) : null;
        let ring = state._slamRing;
        if (!ring) { ring = state._slamRing = []; }
        ring.push({
            ts,
            bn: bnN,
            li: liN,
            buy: isBuy === true,
            bnb: bnb > 0 ? bnb : 0,
            w: wallet ? String(wallet).toLowerCase() : null,
            p: priceAcceptedBnb > 0 ? priceAcceptedBnb : null,
        });
        if (ring.length > SLAM_NO_COVER.ringMaxLen) ring.splice(0, ring.length - SLAM_NO_COVER.ringMaxLen);
    }

    /**
     * T379 早期单块砸盘无承接硬出口·读点（纯函数重放 _slamRing，全量逐 tick 链上序；不含钱包聚合之外的副作用）：
     *   逐 tick 按链上真序 (bn, li) 重放：块参考价=进入该块前最近接受价；slam = 本块累计卖出（非尘）≥0.8 BNB ∧
     *   块内最大单卖方 ≥0.3 BNB ∧ 最新价自块前价跌幅 ≥15% ∧ 块前全史成交额 ≤20 BNB；slam 后观察 2s：期间累计买额 /
     *   砸盘额 <0.5 → 命中（命中 tick=观察判定 tick 的接受价）。只认「命中发生在环内最后一个事件」= as-of 当前 tick；
     *   观察期承接达标 → 取消该次 slam 等待下一次。非早期/无 slam → null。
     */
    getSlamNoCoverExit(tokenAddress, nowMs) {
        const state = this._states.get(tokenAddress);
        if (!state || !state._slamRing || state._slamRing.length < 2) return null;
        // 票龄门在引擎侧按 factors.tokenAgeSec 判；这里只需环存在（环只在早期记）
        const evs = state._slamRing.slice().sort((a, b) => {
            if (a.bn != null && b.bn != null && a.bn !== b.bn) return a.bn - b.bn;
            if (a.bn != null && b.bn != null && a.li != null && b.li != null && a.li !== b.li) return a.li - b.li;
            return a.ts - b.ts;
        });
        const C = SLAM_NO_COVER;
        const pos = state._positions && state._positions.get(state._lastPositionKey || 'default');
        const entryMs = pos ? (pos.buySignalAt ?? pos.buyTime ?? null) : null;
        let entered = false;
        let curBn = null, blk = null, lastRel = null, cumVol = 0, pending = null, hit = null;
        for (let i = 0; i < evs.length; i++) {
            const t = evs[i];
            if (!entered) {
                if (Number.isFinite(entryMs) && t.ts < entryMs) {
                    // 入场前：只推进最近接受价与全史成交额（volBefore 口径），不检测 slam（静态口径=fire tick 之后）
                    if (t.p != null && t.p > 0) lastRel = t.p;
                    if (t.bnb >= C.minDustBnb) cumVol += t.bnb;
                    continue;
                }
                entered = true;
                curBn = null; blk = null; // 自入场后首 tick 起按新段重放（块参考价=入场前最近接受价）
            }
            if (t.bn !== curBn) {
                curBn = t.bn;
                blk = { ref: lastRel, sellBnb: 0, sellers: new Map(), volBefore: cumVol };
            }
            if (t.p != null && t.p > 0) lastRel = t.p;
            const dust = !(t.bnb >= C.minDustBnb);
            if (!dust) cumVol += t.bnb;
            if (!dust && t.w && !t.buy) {
                blk.sellBnb += t.bnb;
                blk.sellers.set(t.w, (blk.sellers.get(t.w) || 0) + t.bnb);
            }
            const price = lastRel;
            if (pending) {
                if (!dust && t.buy) pending.cumBuy += t.bnb;
                if (t.ts >= pending.ts + C.observeMs && price > 0) {
                    const cover = pending.sellBnb > 0 ? (pending.cumBuy / pending.sellBnb) : Infinity;
                    if (cover < C.maxCoverRatio) {
                        hit = {
                            hitMs: t.ts, hitBn: t.bn, hitLi: t.li, price,
                            sellBnb: pending.sellBnb, topSellerBnb: pending.topSellerBnb,
                            dropPct: pending.dropPct, volBefore: pending.volBefore,
                            cumBuyBnb: pending.cumBuy, cover, delayMs: t.ts - pending.ts,
                            slamBlock: pending.slamBlock,
                        };
                        break;
                    }
                    pending = null;
                }
            }
            if (!pending && !hit && blk.sellBnb >= C.minBlockSellBnb && price > 0 && blk.ref > 0) {
                let maxSel = 0;
                for (const v of blk.sellers.values()) if (v > maxSel) maxSel = v;
                const drop = (price / blk.ref - 1) * 100;
                if (maxSel >= C.minTopSellerBnb && drop <= -C.minDropPct && blk.volBefore <= C.maxPreVolBnb) {
                    pending = {
                        ts: t.ts, sellBnb: blk.sellBnb, topSellerBnb: maxSel, dropPct: drop,
                        volBefore: blk.volBefore, cumBuy: 0, slamBlock: t.bn,
                    };
                }
            }
        }
        // as-of：只认命中在环内最后事件（等价于该 tick 到达当刻评估）；否则不返回旧命中
        if (!hit) return null;
        const last = evs[evs.length - 1];
        if (hit.hitMs !== last.ts || hit.hitBn !== last.bn || hit.hitLi !== last.li) {
            // 同秒/同位并列时允许以事件对象身份放宽：命中必须是最后事件本身
            return null;
        }
        return hit;
    }

    getFirstBlockBuyerExit(tokenAddress, positionKey = 'default') {
        const state = this._states.get(tokenAddress);
        if (!state) return null;
        const pos = state._positions.get(positionKey)
            || (state._lastPositionKey ? state._positions.get(state._lastPositionKey) : null);
        if (!pos || pos._fbExitAt == null) return null;
        return { atMs: pos._fbExitAt, wallet: pos._fbExitWallet };
    }

    /**
     * T361 下跌趋势确认门不通过时清除本次清仓锁存（引擎 _firstBlockExitHit 调用）：本次首块钱包清仓不做硬出口；
     * 同仓后续其它首块买入钱包再清仓时可重新锁存、按当刻因子重新评估。
     */
    clearFirstBlockBuyerExit(tokenAddress, positionKey = 'default') {
        const state = this._states.get(tokenAddress);
        if (!state) return;
        const pos = state._positions.get(positionKey)
            || (state._lastPositionKey ? state._positions.get(state._lastPositionKey) : null);
        if (!pos) return;
        pos._fbExitAt = null;
        pos._fbExitWallet = null;
    }

    /**
     * T347 做市币成交后无新买盘硬出口读点（引擎持仓路径调用）：本仓成交锚与成交后累计外部买入额
     * （价格段写点）。无持仓 / 无锚 → null。仓位全清（clearBuyState）随 pos 删除自然清除。
     */
    getPostFillBuyStats(tokenAddress, positionKey = 'default') {
        const state = this._states.get(tokenAddress);
        if (!state) return null;
        const pos = state._positions.get(positionKey)
            || (state._lastPositionKey ? state._positions.get(state._lastPositionKey) : null);
        if (!pos || pos._nbAnchorMs == null) return null;
        return { anchorMs: pos._nbAnchorMs, cumBuyBnb: pos._nbCumBnb || 0 };
    }

    /**
     * post-fill wash exit 读点（引擎持仓路径调用）：本仓成交后新增的同块卖→买精确同额 BNB 对倒对数
     * = 当前全史 pairCount − setBuyState 锚快照（_pwPairCountAtFill）。无持仓 / 无锚 → null；仓位全清随
     * pos 删除自然清除。成交前已配的对（两腿都在成交前）已含快照不计；卖在成交前、买在成交后同块
     * 配对在买单 tick 到达时计入差值。
     */
    getPostFillWashStats(tokenAddress, positionKey = 'default') {
        const state = this._states.get(tokenAddress);
        if (!state) return null;
        const pos = state._positions.get(positionKey)
            || (state._lastPositionKey ? state._positions.get(state._lastPositionKey) : null);
        if (!pos || pos._pwPairCountAtFill == null) return null;
        return {
            anchorMs: pos.buyTime ?? null,
            pairCountDelta: Math.max(0, (state._sbEqBnbPairCount || 0) - pos._pwPairCountAtFill),
        };
    }

    /**
     * post-fill rt wave 读点（引擎持仓路径调用）：本仓成交后 ≤10s 早窗内「同块进→同块原数卖回」波次
     * 最大同组笔数（pos._pwRtWaveMax；写点只把事件时刻 ∈ [buyTime, buyTime+windowMs] 的 own 原数卖回
     * 计入组，setBuyState 新建 pos 即重锚）+ 成交锚 anchorMs=pos.buyTime。
     * nowMs 传入时按早窗过期：elapsed=nowMs-anchorMs 不 ∈ [0, windowMs] → rtWaveMax 归零（早窗波次只在
     * 成交后 10s 内有效；nowMs 非有限 → null fail-closed）。无持仓（仓位全清随 pos 删除）→ null；
     * 无波次 → rtWaveMax=0（有证据零值 fail-closed）。
     */
    getPostFillRtWaveStats(tokenAddress, positionKey = 'default', nowMs = undefined) {
        const state = this._states.get(tokenAddress);
        if (!state) return null;
        const pos = state._positions.get(positionKey)
            || (state._lastPositionKey ? state._positions.get(state._lastPositionKey) : null);
        if (!pos || pos.buyTime == null) return null;
        let rtWaveMax = pos._pwRtWaveMax || 0;
        if (nowMs !== undefined) {
            if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return null;
            const elapsed = nowMs - pos.buyTime;
            if (!(elapsed >= 0 && elapsed <= POST_FILL_RT_WAVE_WINDOW_MS)) rtWaveMax = 0;
        }
        return {
            anchorMs: pos.buyTime,
            rtWaveMax,
        };
    }

    /**
     * 取某持仓的持仓期因子子集（卖腿 per-position 评估）
     */
    getHolderFactors(tokenAddress, positionKey = 'default', now = Date.now()) {
        const state = this._states.get(tokenAddress);
        if (!state) return null;
        const pos = state._positions.get(positionKey);
        if (!pos) return null;
        return this._positionFactors(state, pos, now);
    }

    getOpenPositions(tokenAddress) {
        const state = this._states.get(tokenAddress);
        if (!state) return [];
        return [...state._positions.entries()].map(([key, pos]) => ({
            positionKey: key, ...this._positionFactors(state, pos, Date.now()),
        }));
    }

    /**
     * 毕业事件登记（2026-10-24 资金口径，取代旧 markGraduated——生产调用点已全迁）：
     * 置 graduated + 学习 per-quote 毕业资金阈值。
     * 学习门=state.platform==='flap'（four.meme 毕业金额口径不同混学会污染 BNB 键
     * 阈值；gang 也不学——gradAmt 在 Created 事件硬性携带无需学习，混入反而污染
     * 共享阈值表）+ fundsBnb>0（quote 盘换算不可得时 collector 传 null=诚实无值不学）。
     * write-once 首次毕业定格（同 quote 实测恒值；重复毕业事件幂等）。state 缺失
     * no-op（回测「事件先于首 tick」边缘由消费点后补）
     */
    noteGraduation({ token, fundsBnb, quoteToken } = {}) {
        const state = this._states.get(token);
        if (!state) return;
        state.graduated = true;
        if (state.platform !== 'flap' || !(Number(fundsBnb) > 0)) return;
        const key = quoteToken ? String(quoteToken).toLowerCase() : null;
        if (!this._gradFundsThresholds.has(key)) {
            this._gradFundsThresholds.set(key, Number(fundsBnb));
        }
    }

    // ═══════════════ 清理 ═══════════════

    /**
     * 清理陈旧 token 状态（有持仓/受保护集合内的不清理）。
     * @param {number} maxAgeMs - 最后 tick 距今超过此值的清理
     * @param {Set<string>} heldTokens - 引擎持仓地址集合（额外保护）
     * @param {number} [nowMs] - 判定时钟（P17 回测虚拟时钟 prune，2026-10-13）：回放
     *   传入 tick 虚拟时刻，缺省墙钟——实时 setInterval 调用点不传零变化（同
     *   buildFactorMap(state, asOf) 的禁 Date.now 前视红线家族）
     */
    /**
     * 注入新钱包判定画像集（2026-11-26 用户裁定「无 GMGN 画像/胜率为 0 全部视为
     * 新钱包」）——引擎启动一次性调用（首 tick 前；gmgn_wallet_profiles 30d 快照）。
     * @param {Map<string, number>} winrates addr(小写) -> winrate（0~1）
     */
    setFreshWalletProfiles(winrates) {
        _freshWalletWinrates.clear();
        for (const [a, w] of winrates || []) _freshWalletWinrates.set(String(a).toLowerCase(), Number(w) || 0);
        _freshProfilesInjected = true;
    }

    /** 新钱包判定（无画像 ∨ 胜率 0）——注入缺失时恒 false（键发射 null 的兜底语义） */
    _isFreshWallet(w) {
        if (!_freshProfilesInjected || !w) return false;
        if (!_freshWalletWinrates.has(w)) return true;
        return _freshWalletWinrates.get(w) === 0;
    }

    pruneStaleTokens(maxAgeMs, heldTokens = new Set(), nowMs) {
        const now = nowMs != null ? nowMs : Date.now();
        let pruned = 0;
        for (const [addr, state] of this._states) {
            if (state._positions.size > 0) continue;
            if (heldTokens.has(addr)) continue;
            const lastAlive = Math.max(state.lastTickAt || 0, state.createdAtMs || 0);
            if (now - lastAlive > maxAgeMs) {
                this._states.delete(addr);
                pruned++;
            }
        }

        // 容量上限：超限时按最久未动优先清（持仓保护同上）
        if (this._states.size > this._maxTrackedTokens) {
            const candidates = [];
            for (const [addr, state] of this._states) {
                if (state._positions.size > 0 || heldTokens.has(addr)) continue;
                candidates.push([addr, Math.max(state.lastTickAt || 0, state.createdAtMs || 0)]);
            }
            candidates.sort((a, b) => a[1] - b[1]);
            const excess = this._states.size - this._maxTrackedTokens;
            for (let i = 0; i < Math.min(excess, candidates.length); i++) {
                this._states.delete(candidates[i][0]);
                pruned++;
            }
        }

        this._stats.prunedTokens += pruned;
        return pruned;
    }

    // ═══════════════ 内部实现 ═══════════════

    _createEmptyState(tokenAddress, createdAtMs) {
        return {
            tokenAddress,
            registered: false,
            createdAtMs: createdAtMs || Date.now(),
            totalSupply: 0,
            name: null,
            symbol: null,
            creatorAddress: null,
            // T304 dev 筹码两键原料：创建交易哈希 / 创建交易内 dev 自买 token 累计 / dev 钱包集合（小写）
            createTxHash: null,
            _devSelfBuyTokens: 0,
            _devWallets: new Set(),
            platform: null,
            graduated: false,
            quoteToken: null,      // flap 非 BNB 计价盘 quote（write-once，tick 捕获）：PCS 二跳路由/毕业阈值学习键
            launchPriceBnb: 0,     // 每票真实发行价 P₀（write-once，registerToken 注入；0=未注入 → currentVsLaunchPct 回落平台常量）
            _launchFitTicks: [],   // flap 惰性 P₀ 拟合缓冲（首 ~35 笔可靠 tick；launchPriceBnb 落定后不再用）
            poolInflowBnb: 0,      // flap/gang 毕业资金口径累积器（flap: Σ(0.98×buy)−Σ(1.0204×sell)；gang: Σbuy−Σsell 净额直计，BNB 域）
            graduationThresholdBnb: null, // gang 毕业阈值 BNB 化（registerToken set-once；flap 不用——学习表路径）

            firstTickAt: null,
            firstBlockNumber: null, // 首 tick 所在块（bigHolder early 判定基准 s0，write-once）
            _firstBlockBuyTokens: 0, // T313 续三 首个成交块（firstBlockNumber）内买入 token 量累计（firstBlockBuySupplyPct 分子；首块闭合即锁定）
            _firstBlockBuyBnbAmount: 0, // T334 首块买入 BNB 累计（firstBlockBuyAmountSharePct 分子）
            _firstBlockLastRelPriceBnb: 0, // T334 首块最后一个可靠价（firstBlockRiseFromLaunchPct 分子）
            _secVol: [], // T315 续七 自首笔 tick 起逐秒成交额稀疏数组（下标=距首笔的整秒；postPeakLiqPct 原料；只累计首 10 分钟）
            // T448 峰后买入流动性质量原料（价格段增量；新可靠价峰清零重计；只累计首 600s）
            _postPeakBuyBnb: 0,      // 峰后买单 BNB 合计
            _postPeakBuyCnt: 0,      // 峰后买单笔数
            _postPeakSmallBuyBnb08: 0, // 峰后买单中单笔 < 0.08 BNB 的 BNB 合计（金额占比分子）
            _postPeakSmallBuyCnt10: 0, // 峰后买单中单笔 < 0.1 BNB 的笔数（笔数占比分子）
            lastTickAt: null,
            _maxTickGapSec: null, // T280c 全史最长 tick 静默秒（单调锁存；首笔前 null）
            _maxTickGapAfter20TradesSec: null, // T405 交易途中(空窗前累计交易>20笔)最长 tick 静默秒（单调锁存；首笔前/前20笔内 null）
            _lastLongTickGapEndAt: null, // T392 最近一次 ≥300s tick 断档结束（恢复首笔 tick）的 ts（首笔前/无长断档 null）
            _lastTickGapSec: null, // T358 最近一个 tick 间隔秒（当前 tick 与上一 tick 的 ts 差；首笔前 null）
            _lastTickGapBlocks: null, // T358 最近一个块间隔（当前 tick 与上一 tick 块号差；首笔前 null）
            _entryBundleBuyClusters: 0, // T280g 入场后捆绑买入拉盘簇计数（单调；判据 ≥2 触发卖腿）
            _bundleCountingSince: null, // T280g 首买时刻（setBuyState 写入；之前的簇不计）
            _bundleBlocks: null, // T288 买入块表 Map<块号, { firstTs, wallets, total, counted }>（价格段登记、钱包段写入；上限 BUNDLE_PUMP_BLOCK_KEEP）
            _bundleMaxBuyBlock: null, // T288 已见过的最大买入块号（块闭合判据：块号 < 它 = 已闭合）
            _entryBundlePairMinGapSec: null, // T288 相邻两簇首笔时刻的最小间距（秒；不足两簇 null；单调锁存取小）
            _bundleClusterTs: null, // T288 已计簇的首笔时刻（升序；评估顺序≠块序时插入排序保证相邻间距口径不变）
            lastSubstantialTickAt: null, // T118 断流足额门水位（≥ stallClose.minTickBnb 的最近 tick；阈值未注入恒 null）
            tickCount: 0,

            // 价格（BNB 原生）
            firstPriceBnb: 0,
            currentPriceBnb: 0,
            highestPriceBnb: 0,
            highestPriceAt: null,
            lastPriceAt: null,
            lastImpliedBnbUsd: 0,
            lastFundsBnb: 0,
            lastOffers: 0,

            _recentPrices: [],   // 最近 5 笔已接受价（离群中位基准）
            _priceSeries: [],    // 10s 桶价格序列（trend* 因子，8 点）
            _relPriceTrend: [],  // 可靠价时序 {ts,price}（T185 chg5/10/30 短窗动量原料；链序 push+摊销裁剪，见 _pruneRelPriceTrend）
            _relPriceTrendLastPruned: null, // T317 _pruneRelPriceTrend 裁掉的最后一个点 {ts,price}（超 600s 停滞再复苏时的窗口延续价锚）
            _dipHighDeque: [],   // T387 15s 滚动最高可靠价单调队列 {ts,price}
            _dipState: null,     // T387 当前坑位事件 {trigTs,preHighPrice,dropPct,troughPrice,reboundPct}
            _dipLastTriggerTs: null, // T387 上次坑位触发时刻 ms（60s 冷却）
            _shakeoutState: null, // T387 方案A 洗盘后收复跟踪 {trigTs,preHighPrice,reclaimedAt,holdUntil,lastPrice}
            _mmShapeBrokenSinceMs: null, // T390 做市形态连续破位起点 ms（null=形态仍在/证据不足）
            _mmShapeLastEvalMs: null,    // T390 上次形态监测评估时刻 ms（单调守卫：乱序/历史 as-of 不倒退）
            _mmShapeStrictBrokenSinceMs: null, // T399 强势做市币严格形态连续破位起点 ms（null=严格线内/证据不足）
            _mmShapeStrictLastEvalMs: null,    // T399 严格形态监测上次评估时刻 ms（单调守卫）
            // P-20261223-0927-mm-early-organic-absorption 新 FA 键 secSinceOrganicShape 状态（token 级入场前属性；
            // clearBuyState 不重置）：_organicShapeLastMs=最近一次因子构建帧满足 organic 14 子句的时刻（永不清零）；
            // _organicShapeLastEvalMs=上次有效评估时刻（as-of 单调守卫：now < lastEval 跳过不倒退）
            _organicShapeLastMs: null,
            _organicShapeLastEvalMs: null,
            _tradedBlockPrices: [], // T249 有交易块末价链 {blockNumber,ts,price}（块窗键原料；同块末笔更新/push 新块；保留最近 40 块）
            _tradedBlockCount: 0, // T249 全史有交易块数（观察键——「撑不起趋势」的块数不足形状）
            _max5sRisePct: 0,  // PT45 陡升历史最大（5s 窗 min→max 涨幅单调 max——开源圣人 2s +74% 垂直拉案；famous 主导豁免原料）
            _max10sDropPct: 0, // T279 全史急跌窗最大跌幅 %（任意 ≤10s 窗 窗内最高→末价；全史锁存——再点火回补腿「作弊式砸盘不买」判据）
            _earlyBuyBnb: 0,   // PT45 前 10s 总买额（famous 早期占比分母）
            _earlyFamousBuyBnb: 0, // PT45 前 10s famous 买额（占比分子）
            _holderSeries: [],   // blockNumber 桶持有者序列（holderTrend* 因子，8 块 ≈4s，2026-10-14 slot 化）
            _holderExSniperStartBlock: null, // 剔狙击段边界（write-once）：第 5 个有 tick 的不同 block（ExSniper 序列起点）
            _holderDistinctBlocks: 0,        // 非 defer 路径已见不同 block 计数（仅边界定型前有意义）
            // T404 全史块级持有者序列（独立于 8 块窗 holderTrend；乱序 defer 免疫）：
            //   _holderHistorySnapshots 非 defer 路径逐块快照 [{block,count,ts}]（正序追加/同块覆盖）
            //   _holderHistoryBlocksMap defer 路径块号→{block,ts,deltas:Map<wallet,netTokenDelta>}（读取时按块号排序重放）
            _holderHistorySnapshots: [],
            _holderHistoryBlocksMap: null,
            _holderHistoryDirty: false,
            _holderHistoryDeferred: false,

            // 计数
            tradeCount: 0,
            buyCount: 0,
            sellCount: 0,
            totalBuyBnb: 0,
            totalSellBnb: 0,
            totalBuyTokens: 0,
            totalSellTokens: 0,
            totalRouterBuyBnb: 0, // 全史聚合路由买入 BNB（tradesRouterPct 分子；T70 与 early 冻结版对照的实时层）
            gmgnRouterBuyBnb: 0, // T251b 全史 GMGN 主路由买入 BNB（gmgnRouterBuySharePct 分子）
            _washDirs: new Map(), // T253 对倒钱包方向表 wallet→{b,s}（≥0.02B 单笔；读点=双向交集计数）
            uniqueTraders: new Set(),
            _walletNetTokens: new Map(), // wallet(sender||trader) → 净持仓（holders/holderTrend/P 组集中度原料；GMGN 合并修正）
            _walletRoutedBuyBnb: new Map(), // wallet → 本盘经聚合路由（GMGN 等）买入 BNB（FA gmgnUserPct 因子 + TPA 门 gmgnFilter 共用原料，2026-10-11 用户裁定；写入判据=trader 层 AGGREGATOR_ROUTER_ADDRS）
            _smartBotBuyBnb: new Map(), // wallet → 名单内累计可靠买额 BNB（回迁批 3.3；只累不减——参与留痕）
            holderCount: 0,
            _holderDustTokens: 0,  // T98 尘埃门 token 域常量：holderDustBnb ÷ 首可靠价，首价
                                   // 冻结时固化（此后不变=增量维护归纳等价前提）；0=未固化
                                   // （无可靠价票/显式关门）→ 口径退回 holders fail-open
            holderCountExDust: 0,  // 净持仓 > _holderDustTokens 的钱包数（T98 跨尘门边界 ±1
                                   // 增量维护，与 holderCount 跨 0 同构同点）
            _bigBuyerCohort: new Set(), // T213 黄金坑大买家队列：累计买 ≥ bigBuyerCohortMinBnb
                                   // 的钱包（write-once 只进不出——累计买单调不减）
            bigBuyersCount: 0,     // T213 队列人数（buyVolumeBnb 分母以外的「0.19B 级买家数」）
            bigBuyersHeldDust: 0,  // T213 队列中净持仓 > 尘门（_holderDustTokens 同线）的人数
                                   // （入队点初评 + wallet 段队列成员跨尘门 ±1，两处合计恰一次）

            // ── T236 缓慢发育点位原料（2026-11-24 用户提案「前期币没涨过，慢速的
            //    相对大额交易」；bundledAvgTradeBnb300/sinceLaunchTrades 两键）──
            _totalTrades: 0,       // 全史总笔数（买+卖；_applyWalletAggregation 每行恰计一次——
                                   //   计数与序无关 defer 乱序天然收敛；单调不减）
            _slowDevBuyRing: [],   // 买入事件环 {ts, blk, li, w, bnb}（到达序 push；读点按钱包
                                   //   去重保链序最早=defer 乱序免疫；摊销裁剪 2×slowDevAvgWinMs）

            // ── T237 做市节奏块间隔环（2026-11-25 用户提案「做市痕迹票识别」）──
            _blockGapRing: [],     // 相邻 tick 块间隔序列（到达序 push 截尾 64；processTick
                                   //   每行恰推一个——链序喂入时=块间隔真相，乱序回推=到达序
                                   //   近似（act* 同款序列不可重建语义，FactorBuilder 快照透传）；
                                   //   首 tick 无前件不推）。T298 的 blockGapLe1Pct16 从末尾 16 个取）
            _blockGapLast: null,   // 上一 tick 块号（间隔基准；null=无前件）

            // ── T298 做市同块捆绑钱包块密度（2026-12-03 用户「有些做市者不用等额捆绑，就是
            //    捆绑钱包；等额捆绑是明显特征，但非等额捆绑也没问题」→ 捆绑+大额一切算比例）：
            //    做市块 = 大额单（≥0.3B）∨ 同块 ≥3 钱包（等额非等额都算）。块闭合判定——
            //    新买入块号到达即闭合上一块（defer 乱序回推=到达序近似，与 _blockGapLast 同款）──
            _buyBlockCount: 0,     // 已闭合买入块数（distinct buy block）
            _bundleBlockCount: 0,  // 其中「做市块」（大额单 或 同块 ≥3 钱包捆绑）的块数
            // T313 续十九：买入块表（T298 bundleBlockDensityPct / T299 续 bundle2WalletBnbSharePct 的共同原料）
            //   惰性建表：Map<块号, {bnb, wallets, large, judged, bundle, two}> + 最大买入块号（见 _buyBlockTrack）
            _buyBlocks: null,
            _buyMaxBlock: null,
            _buyBlockWinRing: null, // T363 最近 16 个已闭合买入块块号（升序；bundle2WalletBnbShareWinPct 原料）
            _bundle2WalletBnb: 0,  // 已闭合「同块 ≥2 钱包」块的合计 BNB（分子）
            _totalBuyBlockBnb: 0,  // 已闭合买入块的合计 BNB（分母）
            // T351 mm_pure_pair_share 豁免原料（典型做市票）：块号 → 该块总成交额（买+卖 BNB，价格段累计）
            //   惰性建表、全史不裁（与 _buyBlocks 同款：做市票龄短、块数有限）；读点 blockLiquidityMedBnb/Cv
            _blockLiqMap: null,
            // T352 mm_pure_pair_share 豁免原料（单卖方块）：块号 → { bnb, wallets }（卖出 BNB 合计 + 卖出钱包集合，
            //   钱包段累计=真 sender，直推 / defer 恰一次；Set.add 幂等 → 任意到达序收敛）；读点 singleSellerBlockSellBnb
            _sellBlockMap: null,
            // T443 买入后小额捆绑砸盘事件原料（wallet 段写点）：block → { bn, ts, perW:Map, qualCount }；
            //   只保留最近 ~120s（30s 卖腿窗 4× 余量）；候选块 Set 仅含曾达 ≥MIN_WALLETS 的块（读点再验前买占比）
            _entrySmallSellBlocks: null,
            _entrySmallSellBundleCandidateBlocks: null,
            _entrySmallSellBundlePruneAt: 0,
            // T443 卖方「此前是否买过本票」原料：钱包（小写）→ 首次买入块号（min 序无关；全史不裁同 _walletFirstBuyTs）
            _walletFirstBuyBlock: null,
            // P-20261222-0625-sellpoint-buy 当前块四键原料（price 段唯一写点；独立于既有 _curBlock 链零漂移）：
            //   _blkCur = null | { bn, buyBnb, sellBnb, buyTrades, sellTrades, relClose, relLogIdx, lastTs }
            //   _prevClosedBlkClose = 上一已闭合块收盘（无可靠价块沿用更早收盘 carry-forward）
            _blkCur: null,
            _prevClosedBlkClose: null,
            // Round0e 上一闭合块统计（最近有 tick 块）与连续卖主块计数（>=50% 口径；无上一块 null / 0）
            _prevBlockStat: null,
            _sellStreakBlocks: 0,

            // ── T447 early_pullback_hold_refined 五新键原料（price 段 O(1) 标量/有限 deque + wallet 段真 sender 汇合）──
            _eprHasPeak: false,        // 是否已见首个可靠价（无可靠价 → 三价键 null fail-closed）
            _eprPeakPrice: 0,          // 可靠价全时峰 P1（严格 > 才刷新；相等不刷新）
            _eprPeakAt: 0,             // P1 时刻 ms
            _eprPeakSeq: -1,           // P1 的数据面行序号（审计/测试）
            _eprPeakKey: null,         // P1 链序键 {bn, li, ts, seq}——waveBuyerSet 边界（首波集合 = 0..P1Idx）
            _eprPostPeakLow: 0,        // 峰后最低可靠价（strict < 才刷新；相等低点不重置）
            _eprPostPeakLowAt: 0,      // 峰后最低可靠价时刻 ms（postPeakLowAgeSec 起点）
            _eprRowSeq: 0,             // 数据面行序号（非尘非 outlier price>0 行；prefix/区间边界）
            _eprCumBuy: 0,             // 数据面行全史累计买入 BNB（upLegNet 区间和原料）
            _eprCumSell: 0,            // 数据面行全史累计卖出 BNB
            _eprRelDeque: [],          // 180s 可靠价单调递增 deque {ts,price,seq,cumBuyBefore,cumSellBefore}（并列取最晚）
            _eprUpLegNetBnb: null,     // 新可靠峰时重算锁存的主升段净买 BNB（round4；无峰 null）
            _eprPendingWallet: new Map(), // defer 两阶段：价格段已计入数据面但 wallet 段尚未 Apply 的 tickKey→rowSeq
            _eprPendingCount: 0,       // 上述待补 wallet 段计数（>0 → waveBuyerStillLongPct null fail-closed）
            _eprWalletNet: new Map(),  // 数据面 walletNet（小写 wallet → 净 token 持仓；排除 outlier 行；随钱包段累计）
            _eprWalletFirstBuyKey: new Map(), // 小写 wallet → 最早数据面买入行链序键（waveBuyerSet 判定）
            _eprWaveMembers: new Set(),// 当前 P1 边界内的首波买入钱包集合（小写）
            _eprWaveBuyerCount: 0,     // |waveBuyerSet|（分母）
            _eprWaveStillLongCount: 0, // 集合内 walletNet>0 数量（分子）
            _eprPendingHeap: [],       // 未入集合钱包的 firstBuyKey 最小堆（惰性条目 {w,key}；新峰/边界前进时晋升）

            _recentTicks: [],    // 滑窗速率原料 {ts, isBuy, bnb, priceBnb, priceReliable, blockNumber}
            _activityEvents: [], // act* 8 键原料 {ts, w, buy, bnb, bn, li, ...}（到达序 push，读点按 ts 过滤容忍
                                 // defer 乱序回推；摊销裁剪 _pruneActivityEvents，2026-10-15；bn=块号〔T280e〕
                                 // / li=logIndex〔T291〕=锚 tick 同秒并列定序原料）
            _blkFlow: new Map(), // T388 块窗净额失衡度原料：块号 → { b: 买入BNB, s: 卖出BNB }（钱包段唯一汇合点
                                 // 每 tick 恰计一次；与 _activityEvents 同源；只保留最近 ~64 块，读点按
                                 // 块号 > _blkFlowMax − netBuyWinBlocks 过滤）
            _blkFlowMax: -1,     // T388 _blkFlow 已见最大块号（迟到旧块行不回拨）
            _actBlockTs: null,   // T363 tradedBlkWin30s 原料：块号 → 该块最近一笔活动事件 ts（Map 惰性建；写点活动环 push 处）
            _walletFirstSeenTs: new Map(), // wallet → 首次参与时刻（min 语义保链上真相；actNewTraders 判据）

            // ── bundle* 6 键原料（2026-10-16 BITCAT 案同 block 首买簇捆绑检测）──
            _bundleEvents: [],       // 首买事件环 {ts, blk, li, w, bnb, trader}（到达序 push + min
                                     //   替换：更早首买晚到时追加推送，读点按钱包去重保最早——defer
                                     //   乱序免疫；摊销裁剪 _pruneBundleEvents）
            _walletFirstBuyTs: new Map(), // wallet → 首买时刻（全史 min，永不裁剪——事件环可裁而此
                                     //   Map 不可：裁后同钱包再买会被误判为新首买混进簇）
            _blockBuyAgg: new Map(), // blk → {t, b, wallets}（单 block 买入 token 累计，含非首买行；
                                     //   b = _maxBlockBuyTokens 的增量来源；t = 该 block 行
                                     //   的 block_time，只服务 _pruneBundleEvents 裁剪；
                                     //   wallets = 该块买家钱包集合（maxBlockBuyCircPct 分子原料）
            _maxBlockBuyTokens: 0, // 全史单 block 买入 token 最大值（**块规模判定基准**——哪个块
                                   //   算「最大块」；不再直接进因子分子，2026-10-20 二次裁定；
                                   //   写点同 _blockBuyAgg，单调 max 永不遗忘）
            _maxBlockBuyBnb: 0,    // T313 续七 全史单 block 买入额（BNB）最大值（maxBlockBuyBnb 原料；
                                   //   巨大购买块臂 mm_giant_buy_block 的判据源；写点同 _blockBuyAgg 单调 max）
            _maxBlockBuyBlk: null, // 取到全史 max 的 block 号（审计/观察，不进门）
            _maxBlockBuyBnbBlk: null, // T313 续三十六 取到 BNB 额 top1 的 block 号（top2 块号去重原料——刻意
                                   //   与 token 量的 _maxBlockBuyBlk 分开：token 量最大块 ≠ BNB 额最大块）
            _secondBlockBuyBnb: 0,  // T313 续三十六 全史第二大单 block 买入额（BNB；top2BlockBuyBnb = _maxBlockBuyBnb + 本值；
                                     //   做市币「两个最大捆绑块买入总和」门 mm_double_giant_block 的判据源）
            _secondBlockBuyBlk: null, // 第二大单 block 的 block 号（审计/观察，不进门）
            _maxBuyBlockWallets: null, // 全史最大单 block 的买家钱包集合（Set，与 _blockBuyAgg
                                   //   同块条目同一引用——块内后续买家自动并入）；maxBlockBuyCircPct
                                   //   分子 = 该集合**当前净持仓**之和（用户裁定：分子分母都随
                                   //   卖出/流通变化，毛买入量不再作分子）。prune 删 _blockBuyAgg
                                   //   条目不影响本引用（Set 仍被 state 持有）
            _blockBuyWalletsAll: new Map(), // blk → 该块全部买家钱包 Set（bundleClusterHoldCircPct
                                     //   分子原料，2026-10-25 A/B 对比用户裁定存量口径）；全史
                                     //   不裁、刻意不进 _pruneBundleEvents（_blockBuyAgg 条目被
                                     //   滑窗淘汰后晚到回推行会新建条目，同引用语义断裂——本 Map
                                     //   独立维护，Set.add 幂等 → defer 乱序序无关收敛）；含非首买
                                     //   买盘行，wallet 非空才入 Set（null wallet 无法归簇）
            _blockBuyBnbAll: new Map(),  // T317 续四 blk → 该块买入额（BNB）合计，无尘埃门、全史不裁
                                     //   （postSweepMedBlockBuyBnb 原料；写点在 _blockBuyAgg 的 isBuy 段）
            _blockFirstTsAll: new Map(), // T402 续四 首个大买入块锚定因子：blk → 该块首笔 tick ts（min；价格段写点）
            _blockTickCountAll: new Map(), // T402 续四 首个大买入块锚定因子：blk → 该块 tick 数（价格段每 tick 恰计一次）
            _multiWalletBlockBuyers: new Set(), // T325 多钱包捆绑买盘钱包占比（bundle4WalletBuyerSharePct 分子）：
                                     //   在任一「同块 >=4 个买入钱包」的块里买过的钱包并集；全史不裁、
                                     //   写点=_blockBuyWalletsAll 同处（wallet 段），Set.add 幂等 → defer 乱序收敛
            _blockBuyWalletBnbAll: new Map(), // T366 多钱包块内每钱包买额中位原料：blk → Map(买入钱包 → 该块累计买入 BNB)；
                                     //   全史不裁（与 _blockBuyWalletsAll 同款）、写点同处（wallet 段，真 sender）、
                                     //   累加=交换律 → defer 乱序回推收敛；读点取「块内买入钱包数 >=4」各块里
                                     //   每个钱包的该块累计买额的合并中位数（bundle4WalletPerWalletMedianBnb）
            // T446 小额多钱包买入块（同块 >=5 钱包 ∧ 块内每钱包平均买入 < 0.2 BNB）买入钱包并集原料：
            //   qualified=当前合格块号 Set；walletBlockCount=钱包 → 参与合格块数（>0 计入并集，删 0 项）
            //   写点=_blockBuyWalletBnbAll 同处（wallet 段，真 sender）；按块聚合状态重判资格 → 任意到达序收敛
            _smallBundle5BlockQualified: null,
            _smallBundle5WalletBlockCount: null,
            _maxSingleBuyTickBnb: 0, // T446 全史单笔最大买入 BNB（wallet 段写点，每 tick 恰一次）
            _buyAmountsAll: [],   // T389 买单额度同区间原料：全史买入 tick 的 BNB 金额列表（钱包段唯一汇合点
                                  //   恰计一次；只追加、读点统计与序无关 → defer 乱序回推收敛）；去尘在读点按
                                  //   BUY_AMOUNT_CORE_DUST_BNB 过滤
            _rtWalletBuyTok: new Map(),   // T326 原数往返（钱包级）：wallet → 累计买入 token 量
            _rtWalletSellTok: new Map(),  // T326 原数往返（钱包级）：wallet → 累计卖出 token 量
            _rtWalletExactCount: 0,       // T326 累计买 ≈ 累计卖（精确往返）的钱包数
            _rtAmtBook: new Map(),        // T326 原数卖回（tick 级）：token 量量化键 → { buyMin, sells, c }
            _rtTotalSells: 0,             // T326 卖出 tick 总数（exactRoundTripSellSharePct 分母）
            _rtExactSellCount: 0,         // T326 原数卖回卖单数（同钱包往返 ∨ 跨地址同额配对）
            _rtCrossExactSellCount: 0,    // T326 跨地址同额配对卖单数
            // 同块卖→买精确同额 BNB 对倒对原料（价格段写点；见 _noteSameBlockEqBnbPair）
            _sbEqBnbPairCount: 0,         // 全史精确同额对倒配对数（每卖至多配一次）
            _sbEqBnbSellCount: 0,         // 全史卖单 tick 数（share 分母）
            _sbEqBnbBlockSells: new Map(), // blockNumber → [{ li, bnb, used }]（保留最近 KEEP_BLOCKS 块）
            _sbEqBnbArrivalSeq: 0,        // log_index 缺失时的到达序回落
            _evenBuyBuckets: new Map(),  // amountKey(6 位小数) → 同额买入钱包 Set（evenCluster*
                                     //   三键原料，T74 2026-10-26 0x8c4a…7777 对倒案观察键）；
                                     //   跨块金额维度聚合（对 bundle 单块口径的分批稀释免疫）；
                                     //   全史不裁、Set.add 幂等 → defer 乱序序无关收敛
            _circTokens: 0,          // 流通 = Σ买入 − Σ卖出 token（净流出池子筹码；全史增量累计
                                     //   永不裁剪，加减法交换律 → defer 乱序收敛；creator 初始持仓
                                     //   未经买入不计入——口径与 BITCAT 重放对拍一致 63.3%）

            // （earlyTrades* 8 键原料已随 T71 2026-10-26 删除——冻结窗族整族退役）

            // ── launch* 4 键原料（2026-10-17 Agentum 案方向 C：出生锚定捆绑簇——10s 滑窗
            //    在迟到 fire 下结构性漏创建块簇；同块臂+跨块等额臂，出窗冻结 _launchFrozen）──
            _launchWindowClosed: false, // 出窗冻结标记（冻结后首买行照推 _walletFirstBuyTs 但不入 map）
            _launchFrozen: null,        // 出窗冻结的六键输出（_launchBundleFactors 直读）
            _launchWalletBuys: new Map(),  // T151 wallet → 出生窗累计买入 BNB（大户判据用——分单小队 0.15+0.15 不漏；窗关停写=冻结语义）
            _launchFirstBuys: new Map(), // wallet → 首买行 {ts, blk, li, bnb, trader}（窗内；
                                         //   覆盖式 min 替换保最早=defer 乱序收敛；_LAUNCH_MAX_WALLETS 帽）
            _launchBuyBnb: 0,           // 出生窗内总买入 BNB（sharePct 分母，含非首买/null wallet 行）
            _launchBlkFirstTs: new Map(), // blk → 该块首行 ts（出生窗内尘门后任意 trade 行——buy/sell
                                         //   都算「有交易」；min 更新 → defer 乱序序无关收敛；窗关闭后
                                         //   停止累计。launchFirstBlockWallets/launchFirstWaveWallets
                                         //   两键活跃块判定原料，2026-11-15 T141）
            _launchWalletSells: new Map(), // T177 wallet → 出生窗累计卖出 BNB（同块卖出簇尘线判据
                                         //   原料；窗关停写=冻结语义；加法交换律 → defer 乱序收敛）
            _launchBlockSellWallets: new Map(), // T177 blk → 出生窗内该块卖出钱包 Set（同块捆绑
                                         //   砸盘计数原料；Set.add 幂等 → defer 乱序收敛；null wallet
                                         //   行不入簇=解析缺失 router 归一少计宁漏不误充）
            _launchBlockBuys: new Map(), // T178 blk → Map(wallet → 出生窗该块买入 BNB)（两波捆绑
                                         //   买入波数键原料——raw 逐块含复购，第二波同组钱包复购
                                         //   正是 0xa025 案指纹、首买簇键结构性看不见；窗关停写=
                                         //   冻结语义；Map 累加交换律 → defer 乱序收敛）

            // 持仓（positionKey → pos）
            _positions: new Map(),
            _lastPositionKey: null,
            // T333 首块买入钱包清仓硬出口原料：wallet → 首块内累计买入 BNB（wallet 段写点；setBuyState 快照 watch 集）
            _firstBlockBuyerBnb: new Map(),
            // T379 早期单块砸盘无承接硬出口原料：票龄 ≤65s 的早期 tick 环（{ts,bn,li,buy,bnb,w,p}；读点纯函数重放）
            _slamRing: null,
            // pending fire 峰（2026-10-15 双口径裁定，0xc7fe 案）：fire→成交窗内的冲高
            // 追踪，setBuyState 消费回填 highest/peakProfitPct 后即清；null=无进行中 fire
            _pendingBuyFire: null,        // T240 做市专属卖腿原料：本仓买入臂的 pointType（写一次，首买臂定终身——
        // 补买不覆盖；null=未买/非 pointType 路径）。卖侧做市专属逻辑按 market-maker-types.js 的做市类型清单判臂
        _boughtByPointType: null,
        // T265 续二 低活跃度断流过滤门原料：买入点位（信号 fire 时刻）前 30s 成交额
        // （actTotalBnb30s，写一次——首买定终身；null=未锁存/非策略买路径）。卖出门层
        // stall_quiet_hold 按它判「买入前活跃度就很低」（markEntryActivity）
        _entryActTotalBnb30s: null,
        // T268 疑似弱庄币原料：买入成交信号的 pointType 是否 suspected_weak_zhuang
        // （写一次——首买定终身；null=未锁存/非策略买路径）。弱庄检测腿条件与
        // 通过门 weak_zhuang 的 domain 键（markEntryWeakZhuang）
        _entryWeakZhuangShape: null,
        // T319 续二 买入前提确认：本仓「待确认 / 已确认」的前提（策略买成交点覆盖写 setEntryPremise；
        // 仓位全清即清）。null=无前提（手工买 / 重启恢复 / 买入类型不带 premise）。T367 起投影为因子键
        // entryPremiseFailed（buildFactorMap 现算，条件表达式直接消费）
        _entryPremise: null,
        // 纠正过错式买入（2026-12-02）：最近一次策略卖出腿 kind（覆盖写 markLastExitKind，
        // 'stall'/'downtrend'/'weak_zhuang'/'mm_exit'/'other'；null=从未策略卖出）。回补腿 condition
        // 按它区分「止损后回补」vs「断流后回补」vs「做市离场后回补」（T353）。
        _lastExitKind: null,
        // 纠正过错式买入：最近一次策略卖出成交时刻（ms；markLastExitKind 同点覆盖写——
        // 卖出后秒数 secSinceLastExit 的现算原料：纠错式回补要求「卖出后很快买回」，
        // 间隔太久=不是纠错是另一次判断。null=从未策略卖出）。
        _lastExitAt: null,
        // 纠正过错式买入：已回补标志（写一次 markRebought，1=已回补/null=未回补）。
        // 跨腿每票补一次去重。
        _rebought: null,
        // 纠正过错式买入·续三：最近一次断流卖出时弱庄无承接通过门命中（覆盖写
        // markLastExitWeakZhuang，1=弱庄无承接/null=未发生过断流卖出）。断流回补腿
        // 据此排除「卖出时确认弱庄无承接」的票。
        _lastExitWeakZhuang: null,


            // ── 回迁批 1 状态 ──
            _firstBuyAt: null,        // 首笔买 anchor（首块脉冲窗起算）
            _firstBlockBuyBnb: 0,     // 首块脉冲窗内买入累计

            _buyerAddresses: new Set(),   // K 组：全史买方地址
            _sellerAddresses: new Set(),  // K 组：全史卖方地址
            _gmgnBuyerSeen: new Set(),    // GMGN 画像率分母：全史买家钱包（首次见即入）
            _gmgnBuyerProfiled: 0,        // GMGN 画像率分子：买家中有库内画像的钱包数
            _buyerVolume: new Map(),      // addr → 累计买入 BNB（bigHolder W 门槛）
            _sellerVolume: new Map(),     // addr → 累计卖出 BNB
            _walletDump: new Map(),       // addr → { mb, ms, s1, s2 }（T313 续十 大单钱包出货两键原料：单笔最大买入额 /
                                          //   那一笔的链上序键 / 最近两笔卖出 [seq, ts]；写点同 K 组钱包段）
            _dumpArrivalSeq: 0,           // 上面链上序键的无块号回退（到达序计数）
            _dumpBest: null,               // 当前「最佳出货钱包」{ wallet, mb, lastSellTs } | null（写入时增量维护，读点 O(1)）

            _secCurrent: null,          // 当前墙钟秒收盘（未闭合）
            _secCloses: [],             // 已闭合秒收盘（secRsiMaxBars 环形）
            _bar5mCurrent: null,        // 当前 5m bar 收盘（未闭合；E5 RSI 阶梯臂）
            _bar5mCloses: [],           // 已闭合 5m bar 收盘（bar5mRsiMaxBars 环形）

            _relPriceBnb: 0,            // 最近可靠价（新链专用）
            _relFirstPriceBnb: 0,       // 首个可靠价（涨幅基准 base，OPB 与离线 computeTickMetrics.firstUsablePriceBnb 同口径；不能用 firstPriceBnb——那只过离群门没过尘门）
            _firstBuyPriceBnb: 0,       // T130 首笔买入可靠价 write-once（launch 锚 min(常量, 首买价) 地板补丁原料；0=未见首买）
            _firstTradeAtMs: 0,         // T149 首笔交易时刻 write-once（ladder v23 sinceFirstTradeSec 原料；0=未见首买）
            _minRelPriceBnb: 0,         // T134 滚动最低可靠价（launch 地板原料：min(常量, 首买, ≤t 最低可靠价)；min 更新幂等=任意序回放收敛；0=未见可靠价）
            _famousNearLaunchBuys: 0,   // T133 famous near_launch 入场计数（全史单调计数器；写点=价格段/wallet 段补跑双段，见 _countFamousNearLaunchBuy）
            _famousNearLaunchBuyBnb: 0, // T136 同判据金额累计（BNB；卖臂 v2 金额门原料，见 _countFamousNearLaunchBuy）
            _famousLaunchZoneBuyBnb: 0,  // T161 famous 发行价上方域 (+10,+60] 买入累计（BNB；famous-trim 两段减仓卖臂原料，见 _noteFamousLaunchZoneFlow）
            _famousLaunchZoneSellBnb: 0, // T161 同域 famous 卖出累计（「全部砸光」判定=域内卖 ≥ 域内买；砸存量老底仓同计=净撤退语义）
            // T147 锚后等额捆绑簇（bundle-wave-exit 卖臂原料）：单调 max=史上最大
            // 同块等额买入簇钱包数（settle 于块切换；setBuyState 快照+持仓期差值投影
            // sinceEntryEqualBundleWallets）；pending=当前未结算块的等额桶
            _maxEqualBundleWallets: 0,
            _pendingBundleBlock: null,
            _famousBigBuyLastAt: null,  // T137 famous 大买（≥famousBigBuyBnb）最后时刻 ms（null=从未 → sinceLastFamousBigBuySec null → HOLD 不触发 fail-open；写点=价格段/wallet 段补跑双段，见 _noteFamousFlow）
            _famousAnyBuyLastAt: null,  // T227d 任意金额 famous 买最后时刻 ms（sinceLastFamousAnyBuySec 原料——状态窗「新入场」判据不限金额：止盈后小买回归也算入场，개구리씨 03:48:03 买 0.132 案）
            _famousSellEvents: [],      // T137 famous 卖出事件环 [{ts,bnb}]（recentFamousSellBnb 原料；求和交换律=defer 乱序回推无害；摊销裁剪保 5×窗）
            _famousSellPendAt: null,    // T227 状态窗卖出挂起时刻 ms：最后 famous 卖出后未被买入续命（famous 买入清 null）——famousSellPendingSec 原料；单调推进防乱序回拨，晚到买（ts<挂起）不清（见 _noteFamousFlow）
            // T221 famous 跟单拥挤键原料（famousFollowSlotMaxWallets=全生命周期单调
            // max——「看到了就不敢上」=污点不洗；0x2a05 案簇 t+23s/fire t+411s，读环
            // 6min 保留会把簇剪掉故不走读环）：_famousFollowAnchors=活跃 famous 买锚
            // [{ts,set}]（数量界 16、无时间闭合——迟到行恒找到锚；新 famous 买挤满时
            // 逐出最旧锚并入 max。逐出锚的 2s 窗必已闭合：16 个更晚 famous 买到达的
            // 时间 ≥ 窗尾，同块 16 famous 极端形状由同窗兄弟锚覆盖计数）
            _famousFollowMaxWallets: 0,
            _famousFollowAnchors: [],
            // famous_departure_pit（PT37）臂 A 原料：famous 名单钱包全史累计买入额
            // （不判价不判尘——尘已被 tick 层挡；「参与过」口径，单调累计不随卖出
            // 回退；与 famousCopyWalletCircPct≤1 联立=「参与过但已基本离场」）。
            // 写点=_noteFamousLifetimeBuy 双段（价格段 !deferWallet / wallet 段
            // smartBotEligible）每 tick 恰计一次；0=无命中/名单未启用（0 语义）
            _famousLifetimeBuyBnb: 0,
            // PT39（2026-11-25 用户裁定「豁免 famous 特别多的（5 个或以上）」）：
            // 参与钱包数（独立地址 Set，与上式同写点同口径单调累计）——famous
            // ≥5 票豁免锚买盘门（famous 众多=最强买盘确认，比等一笔 0.03B 买单强）
            _famousLifetimeBuyWallets: new Set(),
            // T280d：剔 notorious 后的 famous 参与钱包 Set（同 famous 买入写点；冷寂坑判据 ≥2）
            _famousBuyWalletsExNotorious: new Set(),
            // T320 famous 行为分组命中原料（惰性建表；写点=_noteFamousLifetimeBuy 同点 + _walletNetTokens 写点；prune 复流后从空起）
            _famousGrpBuyWallets: null,    // { 分组id: Set(钱包) }——该组已买过的钱包（全史单调）
            _famousGrpBuyBnb: null,        // { 分组id: BNB }——该组累计买入额（与 famousLifetimeBuyBnb 同触发同口径）
            _famousGrpLastBuyAt: null,     // { 分组id: ms }——该组最近一笔买入时刻（Math.max 单调，乱序无害）
            _famousGrpPosNet: null,        // { 分组id: token }——该组钱包正净持仓合计（增量维护，任意序收敛）
            // PT43（2026-11-25 用户裁定「N 为 2 的话，看看聪明钱的购买数量，如果
            // 超过 2，也可以豁免」）：smart 名单全史参与钱包数（独立地址单调累计，
            // 同 famousLifetimeBuyN 口径）——famous N=2 ∧ smart N≥3 时 N 必要条件
            // 豁免（小狗山案：24s 时 famous N=2 但 smart 3 钱包已参与）
            _smartLifetimeBuyWallets: new Set(),
            _smartPosPeak: new Map(),     // T318 smart 钱包持仓峰值表 wallet→{base,cur,evs,lastSeq}（见 _noteSmartPosition：pk=净持仓 token 运行峰值 / pc=持仓成本运行峰值 BNB；写点=_applyWalletAggregation 钱包段唯一汇合点；只收 smart 名单钱包）
            _smartPosArrivalSeq: 0,       // T318 无块号 tick 的到达序（链上序键兜底；有块号的 tick 恒用 block×1e7+logIndex）
            _smartBigBuyLastAt: null,   // T183 聪明钱大买（≥smartBigBuyBnb）最后时刻 ms（null=从未/名单空 → sinceLastSmartBigBuySec null → smartHold 不命中 fail-open；双段写点同 famous，见 _noteSmartFlow）
            _smartSellEvents: [],       // T183 聪明钱卖出事件环 [{ts,bnb}]（recentSmartSellBnb 原料；求和交换律=乱序无害；摊销裁剪保 5×窗）
            _smartAnyBuyLastAt: null,   // T228 任意金额 smart 买最后时刻 ms（smartHold 状态臂「新入场」判据——T227d 镜像：小买/尘买也推进，写点=全量区尘门豁免+applyWalletTick 无门补跑）
            _machineFlowRing: [],       // T228k 机器钱包流环 [{ts,b}]（b=±bnb 符号流，machineNetBuy180 原料；写点=全量区+applyWalletTick 无门补跑〔defer 价格段 wallet=路由不在名单=天然跳过，恰计一次〕；摊销裁剪 180s 窗+60s 余量）
            _inflowEntities: new Map(), // T184 涌入实体表 wallet→entity（首笔 ≥inflowMinFirstBnb 的名单钱包买入建实体；同块同额镜像成员共享实体引用=镜像簇；entity={ts,blk,price,amt,firstTok,boughtTok,soldTok}——SI-5 在场腿原料）
            _inflowEventAt: null,       // T184 首个达标事件时刻 ms（write-once 锁存幂等；null=未达标/名单未加载）
            _relHighestPriceBnb: 0,     // 可靠价全时峰（与 highestPriceBnb 双轨）
            _relHighestAt: 0,

            _curBlock: null,            // 单块跌幅链：当前块
            _curBlockClose: null,
            _curBlockHigh: null,
            _prevBlockClose: null,      // 前块收盘（相邻对结算；断链=null）
            _maxBlockDropPct: null,     // 单块最大跌幅 %（null=从无跌幅证据）
            _maxBlockRisePct: null,     // T395 单块最大涨幅 %（相邻已闭合可靠价块收盘对，正涨幅取最大；null=从无涨幅证据）
            _blockRiseRing: [],         // T395 近期已结算块涨幅事件环 [{ts, pct}]（ts=结算时刻；保留 ≤BLOCK_RISE_RECENT_WINDOW_MS）

            // ── T117 信号源 t5/t7 原料（2026-11-05 买入策略整体调整）──
            _blockCloseRing: [],        // 最近 ≤4 个已闭合块收盘价（recentBlockDropPct 原料；
                                         //   结算上块时 push，块号单调 guard 免疫迟到乱序；
                                         //   无可靠价块不入环——环内收盘间可能隔无价块）
            _quietSpanMs: 0,            // 最近完成的静默段时长 ms（T117 t7：gap ≥ quietThresholdMs
                                         //   定格，非进行中——fire 由 tick 驱动评估时刻必在苏醒后；
                                         //   值域 {0}∪[quietThresholdMs,∞)，0=从无静默证据）
            _quietSurgeStartTs: null,   // 当前 surge 波起点 ts（静默段后苏醒第一笔；null=从未开波）
            _quietSurgeBuyBnb: 0,       // 当前 surge 波累计买入 BNB（新静默段开新波时清零）
            _quietSurgeSellBnb: 0,       // T225 四修：当前 surge 波累计卖出 BNB（对倒拦截
                                         //   载体——ZEC 案同 slot 买 0.6∧卖 0.508 绑定；fire
                                         //   时刻读=波内到此刻的卖出）
            // ── T244 burst 波五键原料（活跃度 pointType）：静默阈 30s 的独立状态机，
            //    与 t7 quiet 族互不干扰（见 processTick 段注）──
            _burstStallMs: 0,            // 最近完成的 ≥30s 静默段时长 ms（0=从无静默证据）
            _burstWaveStartTs: null,     // 当前 burst 波起点 ts（静默后苏醒第一笔；null=从未开波）
            _burstWaveBuyBnb: 0,         // 当前波累计买入 BNB / 笔数 / 卖出 BNB（新静默段清零）
            _burstWaveSellBnb: 0,
            _burstWaveBuyN: 0,
            // T245 回调族 drawdown 累计（写点单调；0=从无 ≥5% 回调的有证据零值）
            _trendRunMaxPrice: 0,
            _trendPullbackN: 0,
            _trendMaxPullbackPct: 0,
            _quietExitPriceBnb: null,   // T214：最近静默段出口行（苏醒第一笔）可靠价——
                                         //   quietExitVsLaunchPct 分子；null=从未定格/出口行
                                         //   无可靠价（价格族仅可靠价，宁 null 不冒充）
            _firstBigBuyer: null,       // T214：首笔大买家 latch {wallet, tokens}（首笔 ≥
                                         //   firstBigBuyerMinBnb 的 BUY，write-once，wallet 真值
                                         //   口径 sender||trader）；null=从未出现该量级首买
            _walletEvents: [],          // T225：wallet 事件环 {ts,w,buy,bnb}（出口快照原料；
                                         //   活跃窗 600s 裁剪，晚到旧行读时窗过滤容错）
            _quietExitSnap: null,       // T225：最近静默段出口时刻独舞快照
                                         //   {big,tailBuyEx,endSell,latchHold}；null=从未定格

            _lastChainBlock: null,      // 链上序迟到水位（2026-10-14 鸡蛋案）：已见的最大
            _lastChainLogIdx: null,     // (blockNumber, log_index)——早于此的 tick 判 chainLate 不进价格链

            _holderEvents: [],          // holderTrend 事件缓冲（defer 乱序回推路径）：{block,wallet,buy,amt}
            _holderSeriesDirty: false,  // 重放脏标记（buildFactorMap 消费前刷新）

            // ── 分类器轨迹与 running 标量（回迁批 3.1：OPB 专用，不进因子键/时序存储。
            //    口径 = scripts/shared/token-classifier.js computeTickMetrics，两处修改须同步）──
            _clsTicks: [],             // 分类器轨迹 {ts,isBuy,bnbAmount,priceBnb,priceUsd,blockNumber,priceReliable}
                                       // （母版 recentTicks 同构：peak 后动态保留，与速率滑窗 _recentTicks 分离）
            _relHighestPriceUsd: 0,    // BNB 峰 tick 的 USD 价快照（离线 computeTickMetrics 同口径；OPB maxMarketCap = ×totalSupply）
            _afterFirst9sPeakPriceBnb: 0,       // afterFirst9s 区间峰（high_mcap_wash ratio 分子；母版 afterFirst3s 的 BSC 9s 版）
            _runningMinAfterFirst9sBnb: Infinity, // afterFirst9s 区间 running min（ratio 分母原料）
            _beforeFirst9sPeakMinBnb: Infinity,  // 到峰为止锁定的 min（ratio 分母；Infinity=未锁定）
            _afterFirst9sReliableCount: 0,       // afterFirst9s 达标 tick 数（<2 → ratio null）
            _lastBigTickAt: null,      // 最近大额（≥clsBigTickBnb）tick 时间（OPB bigTickIdle 触发）

            dataCollectionRound: 1, // 引擎 30s 时序快照轮次
        };
    }

    /**
     * Q 组：creator 前作 registry 推进（processTick 可靠价路径调用，回迁批 2.5）。
     * 新 token 首个可靠价登记 {firstTs, firstPb, maxPb}（首值 write-once）；老 token 只涨 maxPb。
     * 剪枝摊销：仅在该 creator 登记新 token 时扫一遍，弃 firstTs 龄 >26h 的条目（已滑出 24h 前作窗，
     * 无论死活不再可及）；creator 条目清空即删键。因果性由回放顺序保证：决策 t 时 registry 只含 ts<t 的折叠。
     */
    /**
     * 市场截面：新出生注册（processTick 首 tick 分支调用，write-once）。
     * birth=state.createdAtMs（TokenCreate/回测 discovered_at，与 age 同基准）；
     * 老票（ts−birth > 40m）不入册；已在册（prune 复活重建 state）不重计。
     */
    _marketRegisterBirth(tokenAddress, state, ts) {
        if (!_marketFeedEnabled || !_marketRegime) return;
        const M = _marketRegime;
        if (M.startedAt === null) M.startedAt = ts;
        if (M.registry.has(tokenAddress)) return;                       // prune 复活不重计（S3）
        const birth = state.createdAtMs;
        if (!(birth > 0) || ts - birth > MARKET_NEWBORN_MAX_AGE_MS) return;  // 老票不入册
        M.registry.set(tokenAddress, {
            birth, firstPrice: null, lastPrice: null, lastRelPct: null, peakRelPct: null, lastTs: ts,
        });
        M.fifo.push(tokenAddress);
    }

    /**
     * 市场截面：分钟桶取槽（monotonic guard——迟到超过整环的旧行返回 null 不污染当前槽；
     * 新分钟首次触达时清空旧槽的 b/s/n/w）。
     */
    _marketBucket(M, mk) {
        const slot = M.ringFlow[mk % MARKET_FLOW_RING_LEN];
        if (slot.k === mk) return slot;
        if (slot.k && mk < slot.k) return null;
        slot.k = mk;
        slot.b = 0;
        slot.s = 0;
        slot.n = 0;
        slot.w = new Map();
        return slot;
    }

    _marketNoteWallet(slot, walletAddr, isBuy) {
        if (!walletAddr) return;
        const w = String(walletAddr).toLowerCase();
        const prev = slot.w.get(w) || 0;
        const next = prev | (isBuy ? 1 : 2);
        if (next !== prev) slot.w.set(w, next);
    }

    /**
     * 市场截面：每 tick 累积（processTick 滑窗后调用，全量口径）：
     * 流向环（全 token Σ买/Σ卖 BNB + 笔数）+ registry 价格/存活推进 + FIFO 按 birth 龄写时裁剪。
     * 死票保留在册（death 口径含死亡票）；尘 tick 计流量不计价（priceReliable 守卫，S8）。
     * marketWalletAddr：直推/回测路径传真实钱包（sender||trader）计参与钱包；
     * 实时 defer 价格段传 null（sender 未定，由 applyWalletTick 的 _marketOnWalletTick 计）。
     */
    _marketOnTick(tokenAddress, ts, isBuy, bnbAmount, priceBnb, priceReliable, marketWalletAddr = null) {
        if (!_marketFeedEnabled || !_marketRegime) return;
        const M = _marketRegime;
        const mk = Math.floor(ts / 60000);
        const fs = this._marketBucket(M, mk);
        if (fs) {
            if (isBuy) fs.b += bnbAmount; else fs.s += bnbAmount;
            fs.n++;
            this._marketNoteWallet(fs, marketWalletAddr, isBuy);
        }
        const rec = M.registry.get(tokenAddress);
        if (rec) {
            rec.lastTs = ts;
            if (priceReliable && priceBnb > 0) {
                if (rec.firstPrice === null) rec.firstPrice = priceBnb;
                rec.lastPrice = priceBnb;
                const rel = (priceBnb / rec.firstPrice - 1) * 100;
                rec.lastRelPct = rel;
                if (rel > rec.peakRelPct) rec.peakRelPct = rel;
            }
        }
        // FIFO 按 birth 龄写时裁剪（环残差由 ring k 检查天然过期）
        while (M.fifo.length) {
            const head = M.fifo[0];
            const hr = M.registry.get(head);
            if (hr && ts - hr.birth <= MARKET_REGISTRY_TTL_MS) break;
            M.registry.delete(head);
            M.fifo.shift();
        }
    }

    /**
     * 市场截面：实时两阶段喂食 wallet 段（applyWalletTick 调用，真实 sender 定值后）。
     * 只计参与钱包集合；流量/笔数已在价格段计过，不重计。迟到超过整环的旧行忽略。
     */
    _marketOnWalletTick(ts, isBuy, walletAddr) {
        if (!_marketFeedEnabled || !_marketRegime || !walletAddr) return;
        const mk = Math.floor(ts / 60000);
        const fs = this._marketBucket(_marketRegime, mk);
        if (fs) this._marketNoteWallet(fs, walletAddr, isBuy);
    }

    /**
     * 市场截面快照（分钟桶 memo：同分钟同值，跨 token 一致性由构造保证）。
     * now=决策时钟（回测传回放 tick ts / live 墙钟——冻结时钟纪律；分钟键回退即重算，回测无前视）。
     * @returns {null|{minuteKey,fedAgeMs,newborn1h,cohortN,rocketRate,youngMeanRetPct,deathRate,flowBuyBnb,flowSellBnb,flowBsRatio,totalBnb,tradeCount,activeWallets,activeBuyers,activeSellers,avgTradeBnb,bnbPerWallet}}
     */
    _getMarketSnapshot(now) {
        if (!_marketFeedEnabled || !_marketRegime) return null;
        const M = _marketRegime;
        const mk = Math.floor(now / 60000);
        if (M.snapMinute === mk && M.snap) return M.snap;
        const cohortWin = this._fp.marketCohortWinMs;
        const matureMs = this._fp.marketMatureMs;
        const minCohort = this._fp.marketMinCohort;
        let newborn1h = 0, cohortN = 0, rockets = 0, deathN = 0, retSum = 0, retN = 0;
        for (const rec of M.registry.values()) {
            const age = now - rec.birth;
            if (age <= MARKET_NEWBORN_WIN_MS) newborn1h++;
            if (age >= matureMs && age <= cohortWin) {
                cohortN++;
                if (rec.peakRelPct !== null && rec.peakRelPct >= MARKET_ROCKET_REL_PCT) rockets++;
                if (rec.lastRelPct !== null) { retSum += rec.lastRelPct; retN++; }
                if (now - rec.lastTs >= MARKET_DEATH_IDLE_MS) deathN++;
            }
        }
        // 10m 流向环求和：槽距当前分钟 < 环长即在窗内；≥环长的陈槽被 k 差检查排除（写时同槽复用已清零）
        let fb = 0, fsv = 0, tradeCount = 0;
        const _walletSet = new Set();
        const _buyerSet = new Set();
        const _sellerSet = new Set();
        for (const s of M.ringFlow) {
            if (s.k > 0 && mk - s.k < MARKET_FLOW_RING_LEN) {
                fb += s.b;
                fsv += s.s;
                tradeCount += s.n || 0;
                if (s.w && s.w.size) {
                    for (const [w, mask] of s.w) {
                        _walletSet.add(w);
                        if (mask & 1) _buyerSet.add(w);
                        if (mask & 2) _sellerSet.add(w);
                    }
                }
            }
        }
        const totalBnb = fb + fsv;
        const activeWallets = _walletSet.size;
        const snap = {
            minuteKey: mk,
            fedAgeMs: M.startedAt === null ? 0 : now - M.startedAt,
            newborn1h,
            cohortN,
            rocketRate: cohortN >= minCohort ? rockets / cohortN : null,
            youngMeanRetPct: cohortN >= minCohort && retN > 0 ? retSum / retN : null,
            deathRate: cohortN >= minCohort ? deathN / cohortN : null,
            flowBuyBnb: fb,
            flowSellBnb: fsv,
            flowBsRatio: fsv >= MARKET_FLOW_MIN_SELL_BNB ? fb / fsv : null,
            totalBnb,
            tradeCount,
            activeWallets,
            activeBuyers: _buyerSet.size,
            activeSellers: _sellerSet.size,
            avgTradeBnb: tradeCount > 0 ? totalBnb / tradeCount : null,
            bnbPerWallet: activeWallets > 0 ? totalBnb / activeWallets : null,
        };
        M.snapMinute = mk;
        M.snap = snap;
        return snap;
    }

    /**
     * 公开快照入口（引擎 60s 落表计时器 / web 观察 / 单测用；未 feed 返回 null）。
     * @param {number} [now] 不传用墙钟
     */
    computeMarketSnapshot(now) {
        return this._getMarketSnapshot(now ?? Date.now());
    }

    /**
     * 局部离群价剔除：偏离最近 5 笔已接受价中位 >1000× 判毒。
     * 前几笔（<3 个基准）直接接受。
     */
    _acceptPrice(state, priceBnb) {
        const recent = state._recentPrices;
        if (recent.length >= 3) {
            // 2026-12-17 回测提速：免分配中位数（_recentPrices 长度 3~5，原实现每 tick
            // 复制+sort 一次小数组；排序网络/公式与 sorted[floor(n/2)] 全排列验证一致）
            let mid;
            if (recent.length === 3) {
                const a = recent[0], b = recent[1], c = recent[2];
                mid = a < b ? (b < c ? b : (a < c ? c : a)) : (a < c ? a : (b < c ? c : b));
            } else if (recent.length === 4) {
                let a = recent[0], b = recent[1], c = recent[2], d = recent[3], t;
                if (a > b) { t = a; a = b; b = t; }
                if (c > d) { t = c; c = d; d = t; }
                if (a > c) { t = a; a = c; c = t; }
                if (b > d) { t = b; b = d; d = t; }
                if (b > c) { t = b; b = c; c = t; }
                mid = c;
            } else {
                let a = recent[0], b = recent[1], c = recent[2], d = recent[3], e = recent[4], t;
                if (a > b) { t = a; a = b; b = t; }
                if (d > e) { t = d; d = e; e = t; }
                if (c > e) { t = c; c = e; e = t; }
                if (c > d) { t = c; c = d; d = t; }
                if (a > d) { t = a; a = d; d = t; }
                if (a > c) { t = a; a = c; c = t; }
                if (b > e) { t = b; b = e; e = t; }
                if (b > d) { t = b; b = d; d = t; }
                if (b > c) { t = b; b = c; c = t; }
                mid = c;
            }
            if (mid > 0 && (priceBnb > mid * OUTLIER_RATIO || priceBnb < mid / OUTLIER_RATIO)) {
                return false;
            }
        }
        recent.push(priceBnb);
        if (recent.length > 5) recent.shift();
        return true;
    }

    /** 10s 时间桶推进价格序列（trend* 因子；同桶后写覆盖，新桶追加，8 点封顶） */
    _pushPriceSeriesPoint(state, ts) {
        const bucket = Math.floor(ts / 1000 / SERIES_BUCKET_SEC);
        const lastP = state._priceSeries[state._priceSeries.length - 1];
        if (lastP && lastP.bucket === bucket) {
            lastP.price = state.currentPriceBnb;
        } else {
            state._priceSeries.push({ bucket, price: state.currentPriceBnb });
            if (state._priceSeries.length > SERIES_MAX_POINTS) state._priceSeries.shift();
        }
    }

    /**
     * blockNumber 桶推进持有者序列（holderTrend* 因子；2026-10-14 slot 化改造）：
     * 同块后写覆盖（块内末笔 tick 时刻的 holderCount 快照），新块追加，8 块封顶（≈4s 窗，
     * BSC 出块 0.5s 中位）。与价格臂的 10s 时间桶机制互不相关——本方法只消费 holderCount，
     * 调用方负责 blockNumber 非空守卫（缺失不推进，不造兜底）。
     * ⚠ 仅非 defer（正序喂）路径调用：回测=链上真序、live 无 resolver=WSS 推送序，
     * blockNumber 单调 → 覆盖快照即链序快照。defer 两阶段的 wallet 段按回查完成序
     * 乱序回推——覆盖写会把未来 holderCount 写进旧块桶（前视），由 _recordHolderEvent
     * 事件缓冲 + _rebuildHolderSeries 读取时重放接管（见 _applyWalletAggregation）。
     */
    _pushHolderSeriesPoint(state, blockNumber) {
        const lastH = state._holderSeries[state._holderSeries.length - 1];
        if (lastH && lastH.block === blockNumber) {
            lastH.count = state.holderCount;
        } else {
            // 新不同 block（非 defer 正序路径 block 单调）：推进剔狙击段边界 write-once——
            // 第 SKIP+1 个不同 block = 首个计费 slot（ExSniper 序列起点；定型后计数器退役）
            state._holderDistinctBlocks++;
            if (state._holderExSniperStartBlock === null
                && state._holderDistinctBlocks === HOLDER_TREND_SKIP_SLOTS + 1) {
                state._holderExSniperStartBlock = blockNumber;
            }
            state._holderSeries.push({ block: blockNumber, count: state.holderCount });
            if (state._holderSeries.length > HOLDER_SERIES_MAX_POINTS) state._holderSeries.shift();
        }
    }

    /**
     * holderTrend 事件入环形缓冲（defer 两阶段路径，2026-10-14 鸡蛋案）：wallet 段
     * 乱序回推下「覆盖快照」会前视、delta 前缀和的跨 0 事件集也随回放序变化（数学上
     * per-block 净 delta 不收敛）——唯一序无关解=存原始事件、读取时按 block 重放。
     * 事件含无 wallet 变动的占位（wallet=null：该块有 tick 出现过，桶集口径与非 defer
     * 一致）。缓冲按块裁剪（保最近 HOLDER_SERIES_MAX_POINTS+2 块），重放在
     * _rebuildHolderSeries（脏标记驱动，buildFactorMap 消费前刷新）。
     */
    _recordHolderEvent(state, blockNumber, walletAddr, isBuy, tokenAmount) {
        const events = state._holderEvents;
        events.push({ block: blockNumber, wallet: walletAddr, buy: isBuy, amt: tokenAmount });
        // 裁剪：按 block 降序保窗（+2 块余量），一次前缀扫描 O(n) 摊销
        if (events.length > 64) {
            const blocksSeen = new Set();
            let cutAt = events.length;
            for (let i = events.length - 1; i >= 0; i--) {
                blocksSeen.add(events[i].block);
                if (blocksSeen.size > HOLDER_SERIES_MAX_POINTS + 2) { cutAt = i + 1; break; }
            }
            if (cutAt > 0) events.splice(0, cutAt);
        }
        state._holderSeriesDirty = true;
    }

    /**
     * 重放 holderTrend 序列（脏标记驱动）：窗前态 = P2a 收敛的终态 holderCount +
     * _walletNetTokens 逆向撤销窗内事件（只动 touched 钱包，O(窗内事件)），再按 block
     * 正放得每块末快照——与回推序完全无关。块内事件顺序无关（块末快照=块内事件
     * map 终态），排序键 block 单字段即可。
     */
    _rebuildHolderSeries(state) {
        const events = state._holderEvents;
        if (events.length === 0) { state._holderSeriesDirty = false; return; }
        // 稳定排序按 block（同 block 保到达序——块内顺序不影响块末快照）
        events.sort((a, b) => a.block - b.block);
        // 剔狙击段边界 write-once（defer 路径）：排序后正数第 SKIP+1 个不同 block（含
        // wallet=null 占位行——口径与非 defer 的 per-tick 推进一致）。环裁剪先于边界定型
        // 在时序上不可达（重放挂 buildFactorMap 消费点逐 tick 执行，事件只在 tick 处理中
        // 入环）；万一发生 → 边界偏晚 = 多剔 = 门更严（fail-closed 方向，不静默放宽）
        if (state._holderExSniperStartBlock === null) {
            let seenBlocks = 0, prevBlock = null;
            for (const e of events) {
                if (e.block !== prevBlock) { seenBlocks++; prevBlock = e.block; }
                if (seenBlocks === HOLDER_TREND_SKIP_SLOTS + 1) {
                    state._holderExSniperStartBlock = e.block;
                    break;
                }
            }
        }
        // 窗=最近 HOLDER_SERIES_MAX_POINTS 个不同 block
        const blocksDesc = [];
        for (let i = events.length - 1; i >= 0; i--) {
            if (blocksDesc.length === 0 || events[i].block !== blocksDesc[blocksDesc.length - 1]) {
                blocksDesc.push(events[i].block);
                if (blocksDesc.length >= HOLDER_SERIES_MAX_POINTS) break;
            }
        }
        const windowMinBlock = blocksDesc[blocksDesc.length - 1];
        // 窗内事件 + touched 钱包
        const winEvents = events.filter(e => e.block >= windowMinBlock && e.wallet);
        const touched = new Map(); // wallet → 窗内事件累计 token（正向）
        for (const e of winEvents) {
            touched.set(e.wallet, (touched.get(e.wallet) || 0) + (e.buy ? e.amt : -e.amt));
        }
        // 窗前态：终态 map 逆向撤销 touched 钱包的窗内事件；起点 count 同步修正
        let startCount = state.holderCount;
        const startNet = new Map();
        for (const [w, deltaWin] of touched) {
            const finalNet = state._walletNetTokens.get(w) || 0;
            const before = finalNet - deltaWin;
            startNet.set(w, before);
            if (finalNet > 0) startCount--;
            if (before > 0) startCount++;
        }
        // 正放：按 block 分组推进
        const series = [];
        const netNow = new Map(startNet);
        let cnt = startCount;
        let curBlock = null;
        const flushBlock = () => {
            if (curBlock !== null) series.push({ block: curBlock, count: cnt });
        };
        for (const e of events) {
            if (e.block < windowMinBlock) continue;
            if (e.block !== curBlock) { flushBlock(); curBlock = e.block; }
            if (!e.wallet) continue;
            const prev = netNow.get(e.wallet) || 0;
            const cur = prev + (e.buy ? e.amt : -e.amt);
            netNow.set(e.wallet, cur);
            if (prev <= 0 && cur > 0) cnt++;
            else if (prev > 0 && cur <= 0) cnt--;
        }
        flushBlock();
        if (series.length > HOLDER_SERIES_MAX_POINTS) series.splice(0, series.length - HOLDER_SERIES_MAX_POINTS);
        state._holderSeries = series;
        state._holderSeriesDirty = false;
    }

    /**
     * T404 全史块级持有者快照·非 defer 正序路径写点：每 tick 钱包段更新 holderCount 后
     * 覆盖当前块快照/新块追加。与 _holderSeries（8 块窗）并存，互不改动。
     */
    _recordHolderHistoryDirect(state, blockNumber, ts) {
        state._holderHistoryDeferred = false;
        const arr = state._holderHistorySnapshots;
        const tsv = (typeof ts === 'number' && Number.isFinite(ts)) ? ts : null;
        const last = arr.length ? arr[arr.length - 1] : null;
        if (last && last.block === blockNumber) {
            last.count = state.holderCount;
            if (tsv !== null && (last.ts === null || tsv < last.ts)) last.ts = tsv;
            return;
        }
        if (!last || blockNumber > last.block) {
            arr.push({ block: blockNumber, count: state.holderCount, ts: tsv });
            return;
        }
        // 非 defer 路径理论上链序单调（与 _pushHolderSeriesPoint 同假设）；若乱序迟到行
        // 出现则按块号有序放置，保持新因子原料有序（不改 holderTrend 8 块序列行为）。
        for (let i = arr.length - 1; i >= 0; i--) {
            if (arr[i].block === blockNumber) {
                arr[i].count = state.holderCount;
                if (tsv !== null && (arr[i].ts === null || tsv < arr[i].ts)) arr[i].ts = tsv;
                return;
            }
            if (arr[i].block < blockNumber) {
                arr.splice(i + 1, 0, { block: blockNumber, count: state.holderCount, ts: tsv });
                return;
            }
        }
        arr.unshift({ block: blockNumber, count: state.holderCount, ts: tsv });
    }

    /**
     * T404 全史块级持有者快照·defer 乱序回推路径写点：按块号聚合每钱包净 token 变动 +
     * 块时间戳（取最早 tick ts），读取时按块号升序重放得每块末 holderCount（与回推序无关）。
     * 无钱包/零 tokenAmount 行也登记空块占位（与 holderTrend 桶集口径一致）。
     */
    _recordHolderHistoryDeferred(state, blockNumber, ts, walletAddr, isBuy, tokenAmount) {
        state._holderHistoryDeferred = true;
        let map = state._holderHistoryBlocksMap;
        if (!map) map = state._holderHistoryBlocksMap = new Map();
        let rec = map.get(blockNumber);
        if (!rec) {
            rec = { block: blockNumber, ts: null, deltas: new Map() };
            map.set(blockNumber, rec);
        }
        if (typeof ts === 'number' && Number.isFinite(ts) && (rec.ts === null || ts < rec.ts)) rec.ts = ts;
        if (walletAddr && tokenAmount > 0) {
            const delta = isBuy ? tokenAmount : -tokenAmount;
            rec.deltas.set(walletAddr, (rec.deltas.get(walletAddr) || 0) + delta);
        }
        state._holderHistoryDirty = true;
    }

    /** T404 defer 路径全史快照重放（按块号升序，块末钱包净持仓跨界计数）：与回推序无关。 */
    _rebuildHolderHistory(state) {
        const map = state._holderHistoryBlocksMap;
        const snapshots = [];
        if (map && map.size > 0) {
            const blocks = [...map.values()].sort((a, b) => a.block - b.block);
            const nets = new Map();
            let count = 0;
            for (const rec of blocks) {
                for (const [wallet, delta] of rec.deltas) {
                    const prev = nets.get(wallet) || 0;
                    const cur = prev + delta;
                    nets.set(wallet, cur);
                    if (prev <= 0 && cur > 0) count++;
                    else if (prev > 0 && cur <= 0) count--;
                }
                snapshots.push({ block: rec.block, count, ts: rec.ts });
            }
        }
        state._holderHistorySnapshots = snapshots;
        state._holderHistoryDirty = false;
    }

    /**
     * T404 持有者形态因子（两门各自载体）：
     *   holderRecent4BlockNetChange = 最近 4 个有成交块净变化 c[-1]-c[-5]（<5 块点 null fail-open）
     *   holderFastDrawdownHit = 任一 running-peak 回撤 episode 同时满足
     *     绝对回撤≥3 ∧ 回撤≤3 真实区块 ∧ 谷底→首次收回前高(>=peak) ≤4 区块且≤2000ms ∧
     *     谷底→收回窗口内最大单块回升≥5；块点<2 null、否则 1/0
     *   五键指标=速度过关 episode（命中取满足全条件中回撤最大者；未命中取速度过关中回撤最大者）。
     */
    _holderHistoryFactors(state) {
        if (state._holderHistoryDeferred && state._holderHistoryDirty) this._rebuildHolderHistory(state);
        const snaps = state._holderHistorySnapshots || [];
        const out = {
            holderRecent4BlockNetChange: null,
            holderFastDrawdownHit: snaps.length >= 2 ? 0 : null,
            holderFastDrawdownAbs: null,
            holderFastDrawdownDropBlocks: null,
            holderFastDrawdownRecoveryBlocks: null,
            holderFastDrawdownRecoveryMs: null,
            holderFastDrawdownReboundJump: null,
        };
        if (snaps.length >= HOLDER_HISTORY_RECENT_BLOCKS + 1) {
            out.holderRecent4BlockNetChange =
                snaps[snaps.length - 1].count - snaps[snaps.length - 1 - HOLDER_HISTORY_RECENT_BLOCKS].count;
        }
        if (snaps.length >= 2) {
            let runMax = -1;
            let bestHit = null, bestSpeed = null;
            const maxLookBlocks = HOLDER_FAST_DRAWDOWN_MAX_DROP_BLOCKS + HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_BLOCKS;
            for (let p = 0; p < snaps.length; p++) {
                const cp = snaps[p].count;
                const isRunningMax = cp >= runMax;
                if (cp > runMax) runMax = cp;
                if (!isRunningMax) continue;
                let recIdx = -1, troughIdx = -1, minC = Infinity;
                for (let j = p + 1; j < snaps.length; j++) {
                    if (snaps[j].block - snaps[p].block > maxLookBlocks) break;
                    if (snaps[j].count >= cp) { recIdx = j; break; }
                    if (snaps[j].count < minC) { minC = snaps[j].count; troughIdx = j; }
                }
                if (recIdx < 0 || troughIdx < 0) continue;
                const abs = cp - minC;
                const dropBlocks = snaps[troughIdx].block - snaps[p].block;
                const recoveryBlocks = snaps[recIdx].block - snaps[troughIdx].block;
                const t0 = snaps[troughIdx].ts, t1 = snaps[recIdx].ts;
                const recoveryMs = (typeof t0 === 'number' && Number.isFinite(t0)
                    && typeof t1 === 'number' && Number.isFinite(t1)) ? (t1 - t0) : null;
                if (recoveryMs === null || recoveryMs < 0) continue;
                let jump = 0;
                for (let j = troughIdx + 1; j <= recIdx; j++) {
                    const dj = snaps[j].count - snaps[j - 1].count;
                    if (dj > jump) jump = dj;
                }
                if (dropBlocks > HOLDER_FAST_DRAWDOWN_MAX_DROP_BLOCKS
                    || recoveryBlocks > HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_BLOCKS
                    || recoveryMs > HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_MS) continue;
                const cand = { abs, dropBlocks, recoveryBlocks, recoveryMs, jump, peakBlock: snaps[p].block };
                if (!bestSpeed || abs > bestSpeed.abs
                    || (abs === bestSpeed.abs && cand.peakBlock < bestSpeed.peakBlock)) {
                    bestSpeed = cand;
                }
                if (abs >= HOLDER_FAST_DRAWDOWN_MIN_ABS && jump >= HOLDER_FAST_DRAWDOWN_MIN_REBOUND_JUMP) {
                    out.holderFastDrawdownHit = 1;
                    if (!bestHit || abs > bestHit.abs
                        || (abs === bestHit.abs && cand.peakBlock < bestHit.peakBlock)) {
                        bestHit = cand;
                    }
                }
            }
            const chosen = bestHit || bestSpeed;
            if (chosen) {
                out.holderFastDrawdownAbs = chosen.abs;
                out.holderFastDrawdownDropBlocks = chosen.dropBlocks;
                out.holderFastDrawdownRecoveryBlocks = chosen.recoveryBlocks;
                out.holderFastDrawdownRecoveryMs = chosen.recoveryMs;
                out.holderFastDrawdownReboundJump = chosen.jump;
            }
        }
        return out;
    }

    _pruneRecentTicks(state, now) {
        const ticks = state._recentTicks;
        if (ticks.length === 0) return;
        // 摊销：只在尾部越过窗口且长度超阈值时批量裁剪
        if (ticks.length > 64 && now - ticks[0].ts > RATE_WINDOW_MS) {
            while (ticks.length > 0 && now - ticks[0].ts > RATE_WINDOW_MS) ticks.shift();
        }
    }

    /**
     * act* 原料裁剪（2026-10-15 交易活跃度滑窗）：摊销——长度越过 floor+32
     * （floor=max(netBuyWinTrades, 32)）且头部已滑出 2×activityWinMs 才批量
     * splice，且**环尾 floor 笔永不裁**（maxCut 上限；T87 笔数窗原料无时间界：
     * 稀疏票尾 N 笔可跨数分钟，纯时间界会把慢热票证据裁穿——每 tick 裁头部后
     * 环恒剩 ~2×activityWinMs 内的行）；act* 读点按 ts 过滤，保底滞留的旧行
     * 天然不可见无损。32 余量：defer 乱序回推行晚到数秒仍落余量带不误删。
     */
    _pruneActivityEvents(state, now) {
        // T88 起长窗 100 笔入 floor（max(short, long, 32)）——纯时间界会把稀疏票
        // 尾窗证据裁穿；act* 读点按 ts 过滤对滞留旧行天然不可见，多留无副作用
        const evts = state._activityEvents;
        const floor = Math.max(this._fp.netBuyWinTrades, this._fp.netBuyWinLongTrades, 32);
        if (evts.length <= floor + 32) return;
        const cutoff = now - Math.max(2 * this._fp.activityWinMs, this._fp.activityWinLongMs);
        let i = 0;
        const maxCut = evts.length - floor;
        while (i < maxCut && evts[i].ts < cutoff) i++;
        if (i > 0) evts.splice(0, i);
    }

    /**
     * T293 最后一分钟超小额买单簇原料（FP64 tiny_buy_crowd 判据源）：买前 TINY_BUY_CROWD_WIN_MS 内单笔
     * ≥ TINY_BUY_CROWD_DUST_BNB 的买入笔数 count，与其中单笔 < TINY_BUY_CROWD_TINY_BNB 的占比 tinySharePct（%）。
     * 原料=_activityEvents（照计语义：无 priceReliable / chainLate 过滤——「谁在买」看的是成交本身）；
     * now=buildFactorMap 入参（禁 Date.now）；窗口=ts ≥ now−窗（下界闭），**无上界**——实时买评估的 now 是墙钟、
     * tick.ts 是区块时间，墙钟略滞后时上界会把刚到达的 fire tick 自己排除（act* 窗同款「无上界容忍」；
     * 回放 now=当前 tick 时刻、环内恒无更晚的行，对回放零变化）。
     *   · 原始笔数：不去重钱包、不合并同块同额捆绑。
     *   · 尘线过滤在键内而不只靠 collector：实时 collector 对 < minTickBnb(0.001) 的尘 tick 不喂 FA、回放主循环
     *     对全部行调 processTick——两端活动环形状不同；键内统一按「≥ 尘线」过滤后回放≡实时。
     *   · 占比：窗内 0 笔=null（缺证据）；否则 parseFloat(toFixed(2))。
     */
    _tinyBuyCrowdFactors(state, now) {
        const lo = now - TINY_BUY_CROWD_WIN_MS;
        let count = 0;
        let tiny = 0;
        for (const e of state._activityEvents) {
            // 无上界（与 act* 窗同款「无上界容忍」，不照 crowdWallets30s 的 e.ts > now）：实时买评估走
            // buildFactorMap(token, Date.now())——now 是墙钟，tick.ts 是区块时间；墙钟略滞后时带 上界会把
            // 刚到达的 fire tick 自己排除（本键比回测少数笔）。环里只有已到达的行（不存在前视）：回放按链序
            // 逐行喂、now=当前 tick 时刻，环内恒无更晚的行 → 去上界对回放零变化。
            if (!e.buy || e.ts < lo) continue;
            const b = Number(e.bnb);
            if (!(b >= TINY_BUY_CROWD_DUST_BNB)) continue; // NaN / 尘买单 / 缺金额行一律不计
            count++;
            if (b < TINY_BUY_CROWD_TINY_BNB) tiny++;
        }
        return { count, tinySharePct: count > 0 ? parseFloat((tiny / count * 100).toFixed(2)) : null };
    }

    /**
     * bundle* 原料裁剪（2026-10-16，_pruneActivityEvents 同款摊销）：
     * - _bundleEvents：长度>64 且头部 ts 已滑出 2×bundleWinMs 才批量 splice（从头连续判，
     *   遇首个未出局即停——min 替换追加的更早事件可停在尾部，滞留无害：读点 ts 过滤
     *   不可见）。_walletFirstBuyTs 全史 Map 不裁（裁=同钱包再买误判新首买混进簇）。
     * - _blockBuyAgg：size>64 时删 t 已滑出 2× 窗的 block 条目（Map 迭代中删除安全；
     *   _circTokens 是全史标量，不在此列）。
     */
    _pruneBundleEvents(state, now) {
        const evts = state._bundleEvents;
        if (evts.length > 64) {
            const cutoff = now - 2 * this._fp.bundleWinMs;
            let i = 0;
            while (i < evts.length && evts[i].ts < cutoff) i++;
            if (i > 0) evts.splice(0, i);
        }
        if (state._blockBuyAgg.size > 64) {
            const cutoff = now - 2 * this._fp.bundleWinMs;
            for (const [blk, agg] of state._blockBuyAgg) {
                if (agg.t < cutoff) state._blockBuyAgg.delete(blk);
            }
        }
    }

    /**
     * _relPriceTrend 摊销裁剪（T185，_pruneBundleEvents 同款）：长度>64 且头部 ts
     * 已滑出 2×CHG_TREND_WINDOW_MS(65s) 才批量 splice（从头连续判，遇首个未出局
     * 即停）。chg5/chg10/chg30 三窗共用原料，65s=最长窗 30s 的 2× 余量；被裁掉的
     * 头段对三键读点均不可见（cutoff 基准=序列末 ts，裁后仍保末 65s 完整）。
     */
    /**
     * T387 高市值后程票「坑位反弹」状态机（写点=价格段可靠价流，updateDipState）：
     *   - 15s 滚动最高价单调队列（O(1) 摊还）；
     *   - 无事件时：距上次触发 >60s 冷却 ∧ 现价较 15s 最高跌 <= -12% → 建事件（记录触发时高点/跌幅/坑底）；
     *   - 事件存活 15s（自触发时刻起）：持续更新坑底价与自坑底反弹 %；超时清除；
     *   - 与静态研究口径一致：事件内不重复触发、结束后 60s 冷却。
     */
    _updateDipState(state, ts, priceBnb) {
        const dq = state._dipHighDeque || (state._dipHighDeque = []);
        while (dq.length && dq[dq.length - 1].price <= priceBnb) dq.pop();
        dq.push({ ts, price: priceBnb });
        while (dq.length && ts - dq[0].ts > DIP_WINDOW_MS) dq.shift();
        const high15 = dq[0].price;
        let st = state._dipState;
        if (st && ts - st.trigTs > DIP_EPISODE_MS) {
            state._dipState = null;
            st = null;
        }
        if (!st && high15 > 0) {
            const cooldownOk = state._dipLastTriggerTs === null
                || ts - state._dipLastTriggerTs > DIP_COOLDOWN_MS;
            if (cooldownOk) {
                const dropPct = (priceBnb / high15 - 1) * 100;
                if (dropPct <= DIP_TRIGGER_DROP_PCT) {
                    st = { trigTs: ts, preHighPrice: high15, dropPct, troughPrice: priceBnb, reboundPct: 0 };
                    state._dipState = st;
                    state._dipLastTriggerTs = ts;
                    state._shakeoutState = { trigTs: ts, preHighPrice: high15, reclaimedAt: null, holdUntil: null, lastPrice: priceBnb };
                }
            }
        }
        if (st) {
            if (priceBnb < st.troughPrice) st.troughPrice = priceBnb;
            st.reboundPct = st.troughPrice > 0 ? (priceBnb / st.troughPrice - 1) * 100 : 0;
        }
        let sh = state._shakeoutState;
        if (sh) {
            if (sh.reclaimedAt === null) {
                if (ts - sh.trigTs > SHAKEOUT_RECLAIM_WINDOW_MS) {
                    state._shakeoutState = null; sh = null;
                } else {
                    sh.lastPrice = priceBnb;
                    if (priceBnb >= sh.preHighPrice) {
                        sh.reclaimedAt = ts;
                        sh.holdUntil = ts + SHAKEOUT_RECLAIM_HOLD_MS;
                    }
                }
            } else if (ts > sh.holdUntil) {
                state._shakeoutState = null; sh = null;
            } else {
                sh.lastPrice = priceBnb;
            }
        }
    }

    /**
     * T390 做市形态持续监测状态机（「已经破位的时间长度」原料；写点=完整因子构建 `_buildFactorMap` 尾部，
     * 用本帧产物因子表评估——实时 / 虚拟 / 回测同源；`neededKeys` 子集路径只读不推进，持仓 / 卖出评估 /
     * 公开 buildFactorMap 恒走完整构建）。
     *   - 宽松形态判据全过（alive=true）→ 破位计时清零；
     *   - 任一子句跌破（alive=false）→ 首次破位锁存起点（now），持续期间保持起点 = 连续破位时长；
     *   - 证据不足（alive=null）→ 清零（fail-closed 于豁免：缺证据不累计破位时长）；
     *   - 单调守卫：now 回退（乱序回推 / 历史 as-of 调用）不推进不倒退；
     *     now 相同（实时 defer 价格段 + 钱包段两次构建 / 同秒多 tick）重复评估、最后一次生效。
     */
    _noteMmShapeState(state, now, factors) {
        if (typeof now !== 'number' || !Number.isFinite(now)) return;
        if (state._mmShapeLastEvalMs !== null && now < state._mmShapeLastEvalMs) return;
        const alive = _isMmShapeAliveLoose(factors);
        if (alive === true) {
            state._mmShapeBrokenSinceMs = null;
        } else if (alive === false) {
            if (state._mmShapeBrokenSinceMs === null) state._mmShapeBrokenSinceMs = now;
        } else {
            state._mmShapeBrokenSinceMs = null;
        }
        state._mmShapeLastEvalMs = now;
    }

    /** T390 破位时长读数（秒，1 位小数；未破位 / 证据不足 / now 早于破位起点 → 0） */
    _mmShapeBrokenSecAt(state, now) {
        const since = state._mmShapeBrokenSinceMs;
        if (since === null || since === undefined) return 0;
        if (typeof now !== 'number' || !Number.isFinite(now) || now < since) return 0;
        return parseFloat(((now - since) / 1000).toFixed(1));
    }

    /**
     * T399 强势做市币严格形态持续监测状态机：与 `_noteMmShapeState` 同构（锁存/持续/恢复清零/缺证据清零/
     * 单调守卫/同刻重评最后一次生效），只是用严格形态线 `isMmShapeAliveStrict`（介于强势做市买入判据
     * 与 T390 宽松线之间）。独立字段 `_mmShapeStrictBrokenSinceMs` / `_mmShapeStrictLastEvalMs`，不影响
     * T390 `mmShapeBrokenSec`（famous 豁免）状态。
     */
    _noteMmShapeStrictState(state, now, factors) {
        if (typeof now !== 'number' || !Number.isFinite(now)) return;
        if (state._mmShapeStrictLastEvalMs !== null && now < state._mmShapeStrictLastEvalMs) return;
        const alive = _isMmShapeAliveStrict(factors);
        if (alive === true) {
            state._mmShapeStrictBrokenSinceMs = null;
        } else if (alive === false) {
            if (state._mmShapeStrictBrokenSinceMs === null) state._mmShapeStrictBrokenSinceMs = now;
        } else {
            state._mmShapeStrictBrokenSinceMs = null;
        }
        state._mmShapeStrictLastEvalMs = now;
    }

    /** T399 严格形态破位时长读数（秒，1 位小数；未破位 / 证据不足 / now 早于破位起点 → 0） */
    _mmShapeBrokenStrictSecAt(state, now) {
        const since = state._mmShapeStrictBrokenSinceMs;
        if (since === null || since === undefined) return 0;
        if (typeof now !== 'number' || !Number.isFinite(now) || now < since) return 0;
        return parseFloat(((now - since) / 1000).toFixed(1));
    }

    /**
     * P-20261223-0927-mm-early-organic-absorption：新 FA 键 secSinceOrganicShape 唯一写点（因子构建读点）。
     * 读已物化 organic 12 依赖键的 factors 表判定 14 子句形状 → as-of 单调守卫推进 state latch → 返回秒数（2 位小数）。
     *   - now 非有限 → 不推进、返回 null；
     *   - now < _organicShapeLastEvalMs（迟到/历史 as-of 调用）→ 不推进不倒退（仍按读键公式出值）；
     *   - organicMatched=true → _organicShapeLastMs = now（只写最近一次匹配时刻，永不清零）；
     *   - 相同 now 重复评估允许（实时 defer 价格段/钱包段同刻重评，最后一次生效）；
     *   - 先更新 latch 再读键：当前帧满足输出 0.0；从未满足 / now < lastMs → null fail-closed。
     * 禁墙上时钟（now=asOf 由调用方传入）。live 时钟域说明：live 引擎部分 build 调用传引擎墙上时钟、
     * processTick 传 tick.timestamp 块时间，二者同为 epoch-ms 单水位单调守卫——墙钟 build 可能把
     * _organicShapeLastEvalMs 推前，令随后 ts 更早的 tick-ts build 跳过状态推进（不倒退、不覆写；其 ts 追平
     * 水位后恢复推进）；live 买腿触发消费的 _runBuyEvaluation 引擎时钟全程同一墙钟域自洽。
     * live parity/defer 审计留上线门（pass=null, gate=false）。
     */
    _noteOrganicShapeState(state, now, factors) {
        if (!_finiteNum(now)) return null;
        if (state._organicShapeLastEvalMs === null || now >= state._organicShapeLastEvalMs) {
            if (_isOrganicShapeMatched(factors)) state._organicShapeLastMs = now;
            state._organicShapeLastEvalMs = now;
        }
        const lastMs = state._organicShapeLastMs;
        if (lastMs === null || lastMs === undefined || !_finiteNum(now) || now < lastMs) return null;
        return Math.round(((now - lastMs) / 1000) * 100) / 100;
    }

    _pruneRelPriceTrend(state, now) {
        const arr = state._relPriceTrend;
        if (arr.length <= 64) return;
        // T240 v6（2026-11-27 用户裁定「1 分钟/5 分钟趋势全正」）：保留窗
        // 2×65s→2×300s——chg300Pct 需要 300s 前窗；chg5/10/30 与 MA60 斜率
        // 需求不变（65s/120s ⊂ 600s 窗语义位不变）；内存先例=act* 6min 保留
        const cutoff = now - 2 * CHG_LONG_TREND_WINDOW_MS;
        let i = 0;
        while (i < arr.length && arr[i].ts < cutoff) i++;
        if (i > 0) {
            // T317：记录被裁掉的最后一个有效点，避免停滞超 600s 后窗前延续价丢失
            const lastCut = arr[i - 1];
            if (lastCut && lastCut.price > 0) {
                state._relPriceTrendLastPruned = { ts: lastCut.ts, price: lastCut.price };
            }
            arr.splice(0, i);
        }
    }

    /**
     * _recentTicks 单趟扫描（P2c，2026-10-12 回测性能案）：各读取方原先自行遍历
     * （5min 窗过滤 / crashSpeed 窗高点 / risePct5m 谷 /
     * reliable 提取）——百万 tick 回放下每 tick 多趟是固定
     * 成本大头。本方法单趟产出共享中间结构，消费方判定逻辑逐字搬入（对拍等价红线）：
     *
     * - reliable：全数组（非 5min 窗）priceReliable && priceBnb>0 的 {t,p}，原序收集
     *   ——trend 的 widened 全历史分支要用全量 reliable，不可预切窗；sort 留在消费方
     *   （V8 稳定排序，输入序不变 → 与旧「提取后 sort」bit-identical）
     * - csWh/csWhT：crashSpeed 窗（crashSpeedWindowMs，窄于 5min 窗）高点与首达时刻
     * - rise 谷三件：rsCut = max(now-5min, buyTs)；buyTs<=0 → Infinity 哨兵（旧代码
     *   `if (_buyTs > 0)` 整块跳过，等价于不累积任何谷样本）
     * - 窗口全部读取时 now 相关（防前视红线：now 由 buildFactorMap(state, asOf) 传入；
     *   禁 Date.now / 禁移到 processTick 写入侧）
     * - winTicks 已删（2026-10-15 批次 5c）：cycle 分桶 2026-10-15 删除后 FA 内零
     *   消费方，子数组物化=纯死产出；后续若需 5min 窗内序列请自遍 _recentTicks
     *   （同式 now - t.ts <= RATE_WINDOW_MS 保原序），勿复活本产出
     */
    _scanRecentTicks(state, now, buyTs) {
        const rateCut = now - RATE_WINDOW_MS;
        const csCut = now - this._fp.crashSpeedWindowMs;
        const rsCut = buyTs > 0 ? Math.max(rateCut, buyTs) : Infinity;
        const ticks = state._recentTicks;
        const reliable = [];
        let csWh = 0, csWhT = 0;
        let riseTrough = Infinity, riseTroughTs = 0, riseRn = 0;
        for (const tk of ticks) {
            // reliable 提取（原趋势窗提取循环逐字）
            if (tk.priceReliable && Number(tk.priceBnb) > 0) {
                reliable.push({ t: Number(tk.ts), p: Number(tk.priceBnb) });
            }
            // crashSpeed 窗高点（原：!priceReliable || ts < cut → continue；`>` 严格大于=首达优先）
            if (tk.priceReliable && tk.ts >= csCut) {
                const _p = Number(tk.priceBnb);
                if (_p > csWh) { csWh = _p; csWhT = tk.ts; }
            }
            // rise 谷（原：ts < rsCut → continue；!priceReliable || !(p>0) → continue；
            // `<=` = 最近触及；_rn 计数在谷判定前）
            if (tk.ts >= rsCut && tk.priceReliable && Number(tk.priceBnb) > 0) {
                riseRn++;
                if (Number(tk.priceBnb) <= riseTrough) { riseTrough = Number(tk.priceBnb); riseTroughTs = tk.ts; }
            }
        }
        // trend 升序归一（b24879e0 乱序崩案修复的排序假设）：与旧实现「原序收集 →
        // sort」同式稳定排序，逐元素恒等；共享结构恒以时间升序终态存在（消费方
        // 直接用，无「首个消费方原地 sort 污染」的隐性状态依赖）
        reliable.sort((a, b) => a.t - b.t);
        return { reliable, csWh, csWhT, riseTrough, riseTroughTs, riseRn };
    }

    /**
     * T133 famous near_launch 入场计数（2026-11-10 用户立法）：famous roster 钱包的
     * 可靠价买入逐笔过 near_launch 区间门（curVs ∈ (+10,+40]——BP43 六桶 near_launch
     * 界，含 40 不含 10）计数。launch 锚与 currentVsLaunchPct 同源=_floorLaunchPriceBnb
     * (平台常量, 首买价)（T130 地板）；锚不可得（gang/未知平台且无首可靠价兜底）→
     * 不计数（宁漏不冒充——卖臂 `>=1` 恒 false 不触发）。单调递增全史计数器 →
     * sinceEntryFamousNearLaunchBuys 差值天然事件 latch（入场后新出现才 >0）。
     * 回放任意序：计数只依赖单笔 tick 价与 write-once 锚（锚冻结早于计数写点①
     * 同块），乱序回推下晚到行各自独立判定收敛。
     */
    _countFamousNearLaunchBuy(state, priceBnb, bnbAmount = 0) {
        if (!(priceBnb > 0)) return;
        // T134：地板原料换滚动最低可靠价（与 currentVsLaunchPct 同锚立法不变）；
        // `_minRelPriceBnb || _firstBuyPriceBnb` 后者实为 0 兜底（min 恒 ≤ 首买价），
        // 价格段滚动更新先于本计数写点（同块序）→ 同 tick 锚已含本笔价
        const launch = _floorLaunchPriceBnb(
            this._perTokenLaunch(state),
            state._minRelPriceBnb || state._firstBuyPriceBnb,
        ) ?? state._relFirstPriceBnb;
        if (!(launch > 0)) return;
        // toFixed(2) 与 currentVsLaunchPct 发射口径同源（裸浮点在边界 10% 处
        // P0*1.1/P0 残差 >10 会误计——区间判据必须吃系统统一呈现值）
        const curVs = parseFloat((100 * (priceBnb / launch - 1)).toFixed(2));
        if (curVs > 10 && curVs <= 40) {
            state._famousNearLaunchBuys++;
            // T136 金额累计（2026-11-12 bt-v106 来财案：roster v2 38 址下新增址
            // 0.276 BNB 一笔 near_launch 买入即触发出场卖臂全清，+0.51 仓位 43s
            // 被清在第二波拉盘前 0 秒——用户裁定「famous 进场撤离要像样规模」）：
            // 同判据下并行累计金额，卖臂 v2 换金额门 `>= 0.5`（单笔 0.2~0.3 级
            // 常见交易档不构成「famous 进场确认」；两笔像样单或一笔 0.5+ 大单才撤离）
            state._famousNearLaunchBuyBnb = (state._famousNearLaunchBuyBnb || 0) + (bnbAmount || 0);
        }
    }

    /**
     * T147 锚后等额捆绑买入簇流式检测（Echo 二案 2026-11-16：锚+3s blk 131209704
     * 9 钱包各 0.076 + 锚+7s 同批 9 钱包再各 0.033 双连块拉抬后砸——塞单门
     * exactEqualBlockMaxWallets 只看买点前锚窗，锚后涌现唯一防线=本检测→卖臂
     * bundle-wave-exit 立即全清）。挂点=_applyWalletAggregation 头部（buy 行，
     * wallet=sender||trader 终态）；块切换时结算上一块取最大桶。
     * 乱序鲁棒：defer 回推乱序下 pending 块可能被晚到行提前切换结算=计数低估
     * ——单调 max 低估=不触发卖出=方向安全（宁漏不冒充）；实时直推/回测正序精确。
     * 尘门 0.01（CD405 同线）剔路由（拉抬阵列=直连分仓钱包）；等额 key=toFixed(4)。
     */
    _trackEqualBundleBuy(state, { isBuy, bnbAmount = 0, blockNumber, walletAddr }) {
        if (!isBuy || !blockNumber || !walletAddr) return;
        if (bnbAmount < EQUAL_BUNDLE_WALLET_DUST_BNB) return;
        const w = String(walletAddr).toLowerCase();
        if (AGGREGATOR_ROUTER_ADDRS.has(w)) return;
        let pb = state._pendingBundleBlock;
        if (!pb || pb.block !== blockNumber) {
            if (pb) this._settleEqualBundleBlock(state, pb);
            pb = { block: blockNumber, buckets: new Map() };
            state._pendingBundleBlock = pb;
        }
        const key = bnbAmount.toFixed(4);
        let s = pb.buckets.get(key);
        if (!s) { s = new Set(); pb.buckets.set(key, s); }
        s.add(w);
    }

    /** T147 块结算：最大等额桶钱包数 → 单调 max 计数器 */
    _settleEqualBundleBlock(state, pb) {
        let mx = 0;
        for (const s of pb.buckets.values()) if (s.size > mx) mx = s.size;
        if (mx > (state._maxEqualBundleWallets || 0)) state._maxEqualBundleWallets = mx;
    }

    /**
     * T221 famous 跟单拥挤键写点（2026-11-23 0x2a05…7777 案用户裁定「跟单算 famous
     * 买入后 1-2 个 slot 即可，远期的买入算是健康的，可以不管」）：每个 famous
     * 买入行开 2s 闭窗锚（含同块同行 ts），窗内非 famous 买入钱包去重计数；锚
     * 闭合时并入 _famousFollowMaxWallets=**全生命周期单调 max**（「看到了就不敢
     * 上」=污点不洗——0x2a05 案簇 t+23s、fire t+411s，_activityEvents 环 6min
     * 保留会把簇剪掉故不走读环扫描）。同块同行（ts 相等）在锚创建前已到达的跟单
     * 行：建锚时扫环补收（本行已 push 在前，见调用点）——先到/后到两侧合恰一次。
     * 锚数量界 FOLLOW_ANCHOR_MAX=16、无时间闭合（乱序回推迟到行恒找到锚——时间
     * 闭合会被迟到行踩空）；新 famous 买挤满时逐出最旧锚并入 max（逐出锚的 2s
     * 窗必已闭合：16 个更晚 famous 买到达时间 ≥ 窗尾；同块 16 famous 的极端形状
     * 由同窗兄弟锚覆盖计数）。名单未启用（null/空）→ 整段空操作=键恒 0 fail-open。
     */
    _noteFollowCrowd(state, walletAddr, isBuy, ts) {
        if (!isBuy || !walletAddr || !_famousCopyWallets || _famousCopyWallets.size === 0) return;
        const w = walletAddr.toLowerCase();
        const anchors = state._famousFollowAnchors;
        if (_famousCopyWallets.has(w)) {
            // famous 买：先处理容量（逐出最旧并入 max），再建锚+扫环补收同窗已到行
            if (anchors.length >= FOLLOW_ANCHOR_MAX) {
                const a = anchors.shift();
                if (a.set.size > state._famousFollowMaxWallets) state._famousFollowMaxWallets = a.set.size;
            }
            const set = new Set();
            for (const e of state._activityEvents) {
                if (!e.buy || !e.w) continue;
                if (_famousCopyWallets.has(e.w.toLowerCase())) continue;
                if (e.ts >= ts && e.ts - ts <= FOLLOW_WIN_MS) set.add(e.w.toLowerCase());
            }
            anchors.push({ ts, set });
        } else {
            // 非 famous 买：落入所有含它的锚窗（去重）
            for (const a of anchors) {
                if (ts >= a.ts && ts - a.ts <= FOLLOW_WIN_MS) a.set.add(w);
            }
        }
    }

    /**
     * famous_departure_pit（PT37）臂 A 写点：famous 名单钱包全史累计买入额
     * （2026-11-25 用户裁定新类型「famous 低价参与后离场的坑」）——不判价不判尘
     * （低价参与即构成「参与过」证据；尘已被 tick 层挡），单调累计不随卖出回退。
     * 双段写点（价格段 !deferWallet / wallet 段 smartBotEligible）T133 同款每 tick
     * 恰计一次。名单未启用/空 → 空操作=键恒 0 fail-open（0 语义同 famousCopy
     * WalletCircPct 族；与 famousCopyWalletCircPct <= 1 联立=参与过但基本离场，
     * 单用不构成证据）。
     */
    _noteFamousLifetimeBuy(state, walletAddr, bnbAmount, ts) {
        if (!_famousCopyWallets || !_famousCopyWallets.size) return;
        if (!(bnbAmount > 0)) return;
        const w = walletAddr.toLowerCase();
        if (!_famousCopyWallets.has(w)) return;
        state._famousLifetimeBuyBnb = (state._famousLifetimeBuyBnb || 0) + bnbAmount;
        // PT39：参与钱包数（独立地址单调累计——famous ≥5 豁免锚买盘门）
        if (!state._famousLifetimeBuyWallets) state._famousLifetimeBuyWallets = new Set();
        state._famousLifetimeBuyWallets.add(w);
        // T280d（2026-12-01 用户裁定冷寂坑「去除臭名昭著钱包，至少要有 2 个 famous 参与」）：
        // 剔除 notorious 名单后的 famous 参与钱包数（独立 Set 同点追加——臭名钱包与 famous
        // 重叠时不计入本键；notorious 集合未加载=null 视为空集不剔）
        if (!state._famousBuyWalletsExNotorious) state._famousBuyWalletsExNotorious = new Set();
        if (_notoriousWallets === null || !_notoriousWallets.has(w)) state._famousBuyWalletsExNotorious.add(w);
        // T320 famous 行为分组命中（roster behavior 段）：按组累计参与钱包 / 买入额 / 最近买入时刻——挂在同一写点、同一触发，
        // 所以各组之和恒 ≤ famousLifetimeBuyN / famousLifetimeBuyBnb（名单里每个在册钱包都有分组时相等）。
        // 求和与 Set 交换律=乱序回推无害；最近买入时刻 Math.max 单调（与 _famousAnyBuyLastAt 同构）
        if (_famousBehaviorGroups !== null && _famousBehaviorGroups.size > 0) {
            const g = _famousBehaviorGroups.get(w);
            if (g) {
                if (!state._famousGrpBuyWallets) { state._famousGrpBuyWallets = {}; state._famousGrpBuyBnb = {}; state._famousGrpLastBuyAt = {}; }
                if (!state._famousGrpBuyWallets[g]) state._famousGrpBuyWallets[g] = new Set();
                state._famousGrpBuyWallets[g].add(w);
                state._famousGrpBuyBnb[g] = (state._famousGrpBuyBnb[g] || 0) + bnbAmount;
                if (ts != null && (!(g in state._famousGrpLastBuyAt) || ts > state._famousGrpLastBuyAt[g])) state._famousGrpLastBuyAt[g] = ts;
            }
        }
    }

    /**
     * PT43 smart 全史参与钱包数写点（2026-11-25 用户裁定「N 为 2 的话，看看聪明钱
     * 的购买数量，如果超过 2，也可以豁免」）：smart 名单成员买入时计数（独立地址
     * 单调累计，不判价不判尘；双段写点每 tick 恰计一次同 famousLifetimeBuyN 族）。
     * 名单未启用/空 → 空操作=键恒 0 fail-open（0 语义）。
     */
    _noteSmartLifetimeBuy(state, walletAddr, bnbAmount) {
        if (!_smartMoneyWallets || !_smartMoneyWallets.size) return;
        if (!(bnbAmount > 0)) return;
        const w = walletAddr.toLowerCase();
        if (!_smartMoneyWallets.has(w)) return;
        if (!state._smartLifetimeBuyWallets) state._smartLifetimeBuyWallets = new Set();
        state._smartLifetimeBuyWallets.add(w);
    }

    /**
     * T137 famous 大买/卖出流登记（2026-11-13 KOL HOLD 研究）：famous roster 钱包
     * 行为流原始登记，双段喂食（价格段 deferWallet 门 + wallet 段 smartBotEligible
     * 补跑——T133 同款每 tick 恰计一次）。
     *   买腿 bnb ≥ famousBigBuyBnb → 记 _famousBigBuyLastAt（Math.max 防回拨——
     *     defer 乱序回推晚到行 ts 更小不回退；lastAt=null 语义=从未有大买）；
     *   卖腿 bnb>0 全量进 _famousSellEvents 事件环（不设单笔阈值——释放臂是
     *     「窗内合计 ≥0.2」，小额累计也是 famous 撤离证据；求和交换律=乱序无害）。
     * 不依赖价格区间（与 _countFamousNearLaunchBuy 的 near_launch 门不同——
     * HOLD 关心的是「还在入场」这个行为本身，任何价位的大买都构成 HOLD 依据）。
     */
    _noteFamousFlow(state, isBuy, bnbAmount, ts) {
        if (isBuy) {
            // T227 状态窗续命：不早于挂起时刻的 famous 买入撤销卖出挂起（「有持续
            // 入场的话，famous 卖就没关系」——개구리씨 0xa38b 案 03:44:15 卖 0.16 后
            // 03:45:04 买 0.025 续命，保住后续 +34% 段）。乱序晚到买（ts<挂起）不清。
            if (state._famousSellPendAt !== null && ts >= state._famousSellPendAt) {
                state._famousSellPendAt = null;
            }
            // T227d 任意金额 famous 买最后时刻（新入场判据——在大买线 early-return
            // 之前推进，止盈后小买回归也算入场；乱序同构 Math.max 单调）
            if (state._famousAnyBuyLastAt === null || ts > state._famousAnyBuyLastAt) {
                state._famousAnyBuyLastAt = ts;
            }
            if (!(bnbAmount >= this._fp.famousBigBuyBnb)) return;
            if (state._famousBigBuyLastAt === null || ts > state._famousBigBuyLastAt) {
                state._famousBigBuyLastAt = ts;
            }
        } else {
            // T227 卖出挂起单调推进（乱序晚到卖行不回拨——与 _famousBigBuyLastAt 同构）
            if (state._famousSellPendAt === null || ts > state._famousSellPendAt) {
                state._famousSellPendAt = ts;
            }
            if (!(bnbAmount > 0)) return;
            const evs = state._famousSellEvents;
            evs.push({ ts, bnb: bnbAmount });
            // 摊销裁剪（_pruneActivityEvents 同式）：>64 条才批量裁头部，保 5×窗
            // 余量（60s 窗 ×5=300s；famous 卖稀疏，>64 条=长命票极端态才触发）
            if (evs.length > 64) {
                const cutoff = ts - 5 * this._fp.famousSellWinMs;
                let i = 0;
                while (i < evs.length && evs[i].ts < cutoff) i++;
                if (i > 0) evs.splice(0, i);
            }
        }
    }

    /**
     * T137 recentFamousSellBnb 窗内合计（famousSellWinMs 窗，now 由
     * buildFactorMap 传入——禁 Date.now 防前视红线）。空环/窗内无事件=0
     * （有证据零值：「famous 没在卖」是有效证据，`>= 0.2` 恒 false 不误触发释放）。
     */
    _famousSellWindowBnb(state, now) {
        const cutoff = now - this._fp.famousSellWinMs;
        let s = 0;
        for (const e of state._famousSellEvents) {
            if (e.ts > cutoff) s += e.bnb;
        }
        return s;
    }

    /**
     * T318 聪明钱大持仓峰值登记（2026-12-14 用户假设「famous/聪明钱已经把大持仓基本都卖出了，恐怕还是
     * 跟着卖更好」的 smart 侧载体；smartHold「大持仓基本卖完就放行」臂的原料）。
     * 每 smart 名单钱包在本票上按**链上序**维护四个量（全部由该钱包自己的买卖 tick 序列决定）：
     *   bt / bb = 累计买入 token / BNB（平均买入成本 = bb ÷ bt）
     *   pk     = 净持仓 token 的运行峰值（净持仓 = 买入 − 卖出，负值按 0）
     *   pc     = 持仓成本的运行峰值 = 净持仓 × 当时的平均买入成本（BNB）——「大持仓」判据的原料
     * 读点（_buildFactorMap）：持仓成本峰值 ≥ factorParams.smartUnwindBigPosBnb 的钱包算「大持仓钱包」，
     * smartBigPosRemainPct = 它们此刻 Σ净持仓 ÷ Σpk ×100；一个都没有 = null（缺证据，释放臂恒不命中）。
     * 写点=_applyWalletAggregation 的 _walletNetTokens 写点之后（直推 / defer 唯一汇合点，每 tick 钱包段恰一次；
     * 尘 tick 引擎不喂——与回测尘 tick 门同口径）。
     * ★运行峰值依赖顺序——按链上序键（block×1e7+logIndex，无块号退到达序）定序，与到达序无关：
     *   按序到达 = O(1) 增量；迟到行（序键小于本钱包已见的最大序键——实时两阶段喂食下同一钱包的钱包段
     *   乱序回推）= 把未压实的尾部事件按序键重排后从头重放（T313 续十 _walletDump 同款做法；回测=链上真序
     *   直推，永不触发）。尾部事件上限 2×SMART_POS_KEEP_EVTS，超出把最旧的压实进 base（base=已按链上序
     *   重放过的前缀终态）；唯一近似=某行迟到到「本钱包其后已超过 SMART_POS_KEEP_EVTS 笔」之后（压不进
     *   原位，按到达序重放）。
     * ⚠prune 复流重注册后表从空起：此前的大持仓峰值丢失 → 新峰=当前持仓 → 剩余比≈100 → 不释放
     *   （=现行行为，fail 方向保守）。
     */
    _noteSmartPosition(state, walletAddr, isBuy, bnbAmount, tokenAmount, seq) {
        const key = String(walletAddr).toLowerCase();   // 键域小写对齐（同一钱包大小写不同的行并进一条记录）
        let p = state._smartPosPeak && state._smartPosPeak.get(key);
        if (!p) {
            if (!state._smartPosPeak) state._smartPosPeak = new Map();
            p = { base: { net: 0, pk: 0, pc: 0, bt: 0, bb: 0 }, cur: { net: 0, pk: 0, pc: 0, bt: 0, bb: 0 }, evs: [], lastSeq: -Infinity };
            state._smartPosPeak.set(key, p);
        }
        p.evs.push({ s: seq, d: isBuy ? tokenAmount : -tokenAmount, t: isBuy ? tokenAmount : 0, b: isBuy ? bnbAmount : 0 });
        const late = seq < p.lastSeq;
        if (seq > p.lastSeq) p.lastSeq = seq;
        if (late || p.evs.length > SMART_POS_KEEP_EVTS * 2) {
            if (late) p.evs.sort((x, y) => x.s - y.s);   // 稳定排序：序键相同保到达序
            this._smartPosReplay(p);
            if (p.evs.length > SMART_POS_KEEP_EVTS * 2) {
                // 压实最旧的一段（evs 已按序键有序）：从 base 起重放到切点，结果即新 base
                const cut = p.evs.length - SMART_POS_KEEP_EVTS;
                const nb = { net: p.base.net, pk: p.base.pk, pc: p.base.pc, bt: p.base.bt, bb: p.base.bb };
                this._smartPosStep(nb, p.evs, 0, cut);
                p.base = nb;
                p.evs = p.evs.slice(cut);
            }
            return;
        }
        this._smartPosStep(p.cur, p.evs, p.evs.length - 1, p.evs.length);
    }

    /** T318：从游标 c 起按 evs[from,to) 顺序推进（游标字段就地改写；单钱包序列，序键已定序） */
    _smartPosStep(c, evs, from, to) {
        for (let i = from; i < to; i++) {
            const e = evs[i];
            c.net += e.d;
            if (e.t > 0) { c.bt += e.t; c.bb += e.b; }
            const pos = c.net > 0 ? c.net : 0;
            if (pos > c.pk) c.pk = pos;
            const pc = pos * (c.bt > 0 ? c.bb / c.bt : 0);
            if (pc > c.pc) c.pc = pc;
        }
    }

    /** T318：cur ← 从 base 起按 evs（须已按序键有序）全量重放 */
    _smartPosReplay(p) {
        const c = { net: p.base.net, pk: p.base.pk, pc: p.base.pc, bt: p.base.bt, bb: p.base.bb };
        this._smartPosStep(c, p.evs, 0, p.evs.length);
        p.cur = c;
    }

    /**
     * T183 聪明钱大买/卖出流登记（2026-11-18 bt-v150 0x2f17…7777 案用户立法
     * 「卖出过滤除 famous 外也把聪明钱的买入行为放进去」）：_noteFamousFlow 逐行
     * 镜像，仅两处刻意不同——①名单=smartmoney roster（data/kol-study/
     * smartmoney-accum.json，模块级 _smartMoneyWallets）；②大买线=smartBigBuyBnb
     * 0.02（GMGN smartmoney 流钱包单笔规模小于 KOL，0.1 线漏拦立法案）。
     *   买腿 bnb ≥ smartBigBuyBnb → 记 _smartBigBuyLastAt（Math.max 防回拨）；
     *   卖腿 bnb>0 全量进 _smartSellEvents 事件环（小额累计也是撤离证据）。
     * 双段喂食（价格段 deferWallet 门 + wallet 段 smartBotEligible 补跑——
     * 每 tick 恰计一次）。不依赖价格区间（「还在入场」行为本身即 HOLD 依据）。
     */
    _noteSmartFlow(state, isBuy, bnbAmount, ts) {
        if (isBuy) {
            // T228 任意买键推进（大买线 early-return 之前——T227d 镜像：止盈后小买
            // 回归也算新入场；乱序 Math.max 单调）
            if (state._smartAnyBuyLastAt === null || ts > state._smartAnyBuyLastAt) {
                state._smartAnyBuyLastAt = ts;
            }
            if (!(bnbAmount >= this._fp.smartBigBuyBnb)) return;
            if (state._smartBigBuyLastAt === null || ts > state._smartBigBuyLastAt) {
                state._smartBigBuyLastAt = ts;
            }
        } else {
            if (!(bnbAmount > 0)) return;
            const evs = state._smartSellEvents;
            evs.push({ ts, bnb: bnbAmount });
            // 摊销裁剪（_noteFamousFlow 同式）：>64 条才批量裁头部，保 5×窗余量
            if (evs.length > 64) {
                const cutoff = ts - 5 * this._fp.smartSellWinMs;
                let i = 0;
                while (i < evs.length && evs[i].ts < cutoff) i++;
                if (i > 0) evs.splice(0, i);
            }
        }
    }

    /**
     * T183 recentSmartSellBnb 窗内合计（smartSellWinMs 窗，now 由 buildFactorMap
     * 传入——禁 Date.now 防前视红线）。空环/窗内无事件=0（有证据零值：
     * 「聪明钱没在卖」是有效证据，释放臂 `>= sellReleaseBnb` 恒 false 不误触发）。
     */
    _smartSellWindowBnb(state, now) {
        const cutoff = now - this._fp.smartSellWinMs;
        let s = 0;
        for (const e of state._smartSellEvents) {
            if (e.ts > cutoff) s += e.bnb;
        }
        return s;
    }

    /** T184 涌入名单判定：famous ∪ smartmoney 并集（任一名单已加载且含该址） */
    _isInflowWallet(walletAddr) {
        if (_famousCopyWallets && _famousCopyWallets.size > 0 && _famousCopyWallets.has(walletAddr)) return true;
        if (_smartMoneyWallets && _smartMoneyWallets.size > 0 && _smartMoneyWallets.has(walletAddr)) return true;
        return false;
    }

    /**
     * T184 聪明钱涌入状态机喂入（smart-inflow 备选策略原料；SI-5 二修双向）：
     * 买单——名单钱包首笔 ≥inflowMinFirstBnb 建实体；同块 ∧ 金额相对差
     * <inflowMirrorAmtTol 的后来钱包并入首见实体（链额/首买 token 相加、首买价/
     * 时刻=首见者——镜像簇语义，0x3472+0x95b9 同秒同额对倒并为一实体）；已建实体
     * 钱包的后续买入只累计持仓。卖单——实体成员钱包卖出扣减持仓（在场腿原料；
     * 非实体钱包的卖忽略）。实体表变化后重评事件（首事件 write-once 锁存幂等；
     * defer 乱序晚到卖未到=在场高估，回测正序无此问题——方向=宁放不冒充）。
     */
    _noteSmartInflow(state, wallet, priceBnb, bnbAmount, tokenAmount, ts, blockNumber, isBuy) {
        if (!(priceBnb > 0) || blockNumber === null) return;
        const ents = state._inflowEntities;
        if (isBuy) {
            if (ents.has(wallet)) {
                ents.get(wallet).boughtTok += tokenAmount; // 已建实体：只累计持仓不重评首买
                return;
            }
            for (const e of new Set(ents.values())) {
                if (e.blk === blockNumber
                    && Math.abs(e.amt - bnbAmount) / Math.max(e.amt, bnbAmount) < this._fp.inflowMirrorAmtTol) {
                    e.amt += bnbAmount;
                    e.firstTok += tokenAmount;
                    e.boughtTok += tokenAmount;
                    ents.set(wallet, e); // 镜像成员共享实体引用
                    this._evalInflowEvent(state);
                    return;
                }
            }
            const e = { ts, blk: blockNumber, price: priceBnb, amt: bnbAmount, firstTok: tokenAmount, boughtTok: tokenAmount, soldTok: 0 };
            ents.set(wallet, e);
            this._evalInflowEvent(state);
        } else {
            const e = ents.get(wallet);
            if (e) e.soldTok += tokenAmount;
        }
    }

    /**
     * T184 涌入事件判定（2026-11-18 涌入研究判据；SI-5 二修加在场腿）：实体按首买
     * 时刻排序（Map 值去重——镜像成员共享引用），对每个链尾 j≥2，prior=j 前全部
     * inflowWindowMs 窗内实体；chain=prior+链尾需 ①strict 接力（相邻实体首买价 ≥
     * 前者 ×(1-inflowPriceTol)）②**在场腿（用户语义核心：链尾首买时刻全部前序实体
     * 净持仓 boughtTok−soldTok ≥ firstTok×inflowPresenceMinRatio——前者已清仓离场=
     * 后者非「明知接盘」，链断）** ③链额 ≤inflowMaxChainBnb；首个达标链锁存（事件
     * 时刻=链尾实体首买时刻）。实体不足/链额超帽/价格断崖/
     * 前序离场=不触发（宁漏不冒充）。
     */
    _evalInflowEvent(state) {
        if (state._inflowEventAt !== null) return;
        const ents = [...new Set(state._inflowEntities.values())].sort((a, b) => a.ts - b.ts);
        for (let j = 2; j < ents.length; j++) {
            const e = ents[j];
            const prior = ents.slice(0, j).filter(x => e.ts - x.ts <= this._fp.inflowWindowMs);
            if (prior.length < 2) continue;
            const chain = [...prior, e];
            const strict = chain.every((x, i) => i === 0
                || x.price >= chain[i - 1].price * (1 - this._fp.inflowPriceTol));
            if (!strict) continue;
            if (this._fp.inflowPresenceMinRatio > 0) {
                const present = prior.every(x => (x.boughtTok - x.soldTok) >= x.firstTok * this._fp.inflowPresenceMinRatio);
                if (!present) continue;
            }
            const amt = chain.reduce((s, x) => s + x.amt, 0);
            if (amt > this._fp.inflowMaxChainBnb) continue;
            state._inflowEventAt = e.ts;
            return;
        }
    }

    /**
     * T161 famous 发行价上方域流（2026-11-17 Qmini 0x7008466b…7777 案，famous-trim
     * 两段减仓卖臂原料）：famous roster 钱包在 (+10,+60] 域（near_launch∪low 下段，
     * 地板锚口径）的买入/卖出分别累计 BNB。案源形状：famous 0xd216cf8e 入场后 29s
     * 买 0.3456 BNB@地板锚 +52.0%（T133 旧域 (+10,+40] 零命中——低开票地板=首买价
     * 抬高 curVs ~12.6pp，拉升段 famous 进场是旧域结构性盲区）→ 55s 后域内全砸
     * 0.3576@+45.1%（净清仓）→ 盘面阴跌 −6→−19.5% 四段止损离场。
     * 域上界 60（用户裁定「保守一点」——首版 80 收窄：>+60 的 famous 进场视为正常
     * 接力不计，防把好票提前卖了）；与 T133（(10,40] 买向计数）刻意并存两套域：
     * 旧 famous-entry-exit 0.5 全清门不动（用户裁定），新域独立累计。
     * 「全部砸光」=域内卖 ≥ 域内买（消费侧 NetBnb ≤ 0）；砸存量老底仓同计（净
     * 撤退语义——famous 买 0.25 后砸老仓 1.0 也是撤离）。锚与呈现口径同 T133：
     * _floorLaunchPriceBnb(常量, 滚动最低||首买价) ?? 首可靠价 + curVs toFixed(2)；
     * 锚不可得不计数（宁漏不冒充）。单调累计 → sinceEntry 差值天然事件 latch。
     * 回放任意序：单笔 tick 价 × write-once 锚独立判定收敛（T133 同款）。
     */
    _noteFamousLaunchZoneFlow(state, priceBnb, isBuy, bnbAmount = 0) {
        if (!(priceBnb > 0) || !(bnbAmount > 0)) return;
        const launch = _floorLaunchPriceBnb(
            this._perTokenLaunch(state),
            state._minRelPriceBnb || state._firstBuyPriceBnb,
        ) ?? state._relFirstPriceBnb;
        if (!(launch > 0)) return;
        const curVs = parseFloat((100 * (priceBnb / launch - 1)).toFixed(2));
        if (!(curVs > 10 && curVs <= 60)) return;
        if (isBuy) {
            state._famousLaunchZoneBuyBnb = (state._famousLaunchZoneBuyBnb || 0) + bnbAmount;
        } else {
            state._famousLaunchZoneSellBnb = (state._famousLaunchZoneSellBnb || 0) + bnbAmount;
        }
    }

    /**
     * T225 出口时刻独舞快照（quiet 定格点调用；纯读 _walletEvents/_walletNetTokens/
     * _firstBigBuyer，零副作用——「唯一大户/尾窗新买剔自买/卖收尾/latch 留仓」四键定格）。
     * 用户时序画像（2026-11-23）：「开盘大户小户买→大户小户卖→(大户留仓)沉寂→拉盘，
     * 盘面干净=卖出潮后无新资金跟进」。defer 边界：价格段先行时 latch 可能未建 →
     * latchHold=null/tailBuyEx 不剔除（fail-closed 方向，快照键裸比较恒 false）。
     */
    _snapshotQuietExit(state, ts) {
        const actCut = ts - this._fp.quietExitActiveWinMs;
        const tailCut = ts - this._fp.quietExitTailWinMs;
        // 上界=定格前一瞬（state.lastTickAt 此时仍是上一笔 ts，更新在 quiet 分支之后）：
        // 排除苏醒本笔（拉盘动作不是「买入阶段」；非 defer 下 wallet 段已先 push 本笔）
        const hi = state.lastTickAt;
        const latchW = state._firstBigBuyer ? state._firstBigBuyer.wallet : null;
        const buyByW = new Map();
        let tailBuyEx = 0, lastBuyTs = null, lastSellTs = null;
        for (const e of state._walletEvents) {
            if (e.ts > hi) continue;
            if (e.ts >= actCut && e.buy) buyByW.set(e.w, (buyByW.get(e.w) || 0) + e.bnb);
            if (e.ts >= tailCut && e.buy && e.w !== latchW) tailBuyEx += e.bnb;
            if (e.buy) { if (lastBuyTs === null || e.ts > lastBuyTs) lastBuyTs = e.ts; }
            else { if (lastSellTs === null || e.ts > lastSellTs) lastSellTs = e.ts; }
        }
        let big = 0, othersBuy = 0;
        for (const [w, b] of buyByW) { if (b >= this._fp.firstBigBuyerMinBnb) big++; if (w !== latchW) othersBuy += b; }
        let latchHold = null;
        if (state._firstBigBuyer && state._firstBigBuyer.tokens > 0) {
            latchHold = Math.round(((state._walletNetTokens.get(state._firstBigBuyer.wallet) || 0)
                / state._firstBigBuyer.tokens) * 10000) / 100;
        }
        return {
            big,
            tailBuyEx: Math.round(tailBuyEx * 10000) / 10000,
            endSell: (lastSellTs !== null && (lastBuyTs === null || lastSellTs > lastBuyTs)) ? 1 : 0,
            latchHold,
            // T225 二修（用户指令「记录一下大户之外的总买入，不能超过一个线」——湖南
            // 案：其它买入已经不少=庄控盘纯度维度）：活跃窗(600s)非 latch 钱包买入合计
            othersBuy: Math.round(othersBuy * 10000) / 10000,
        };
    }

    // ═══════════════ T447 early_pullback_hold_refined 新键（price/wallet 段）═══════════════

    /** T447 链序键：block_number/log_index 可用时用 (bn,li,ts,seq)；否则回落 (ts,seq) */
    _eprChainKey(tick, ts, seq) {
        const bnRaw = tick && tick.block_number != null && tick.block_number !== '' ? Number(tick.block_number) : NaN;
        const liRaw = tick && tick.log_index != null && tick.log_index !== '' ? Number(tick.log_index) : NaN;
        const hasChain = Number.isFinite(bnRaw) && Number.isFinite(liRaw);
        return { bn: hasChain ? bnRaw : null, li: hasChain ? liRaw : null, ts, seq };
    }

    /** T447 链序键比较（≤0 表示 a 不晚于 b；链坐标双全用 bn→li→ts→seq，否则 ts→seq） */
    _eprKeyCmp(a, b) {
        if (!a || !b) return a === b ? 0 : (a ? 1 : -1);
        const ac = a.bn !== null && a.li !== null;
        const bc = b.bn !== null && b.li !== null;
        if (ac && bc) {
            if (a.bn !== b.bn) return a.bn - b.bn;
            if (a.li !== b.li) return a.li - b.li;
            if (a.ts !== b.ts) return a.ts - b.ts;
            return a.seq - b.seq;
        }
        if (a.ts !== b.ts) return a.ts - b.ts;
        return a.seq - b.seq;
    }

    _eprHeapPush(state, entry) {
        const h = state._eprPendingHeap;
        h.push(entry);
        let i = h.length - 1;
        while (i > 0) {
            const parent = (i - 1) >> 1;
            if (this._eprKeyCmp(h[parent].key, h[i].key) <= 0) break;
            const tmp = h[parent]; h[parent] = h[i]; h[i] = tmp;
            i = parent;
        }
    }

    _eprHeapPop(state) {
        const h = state._eprPendingHeap;
        const top = h[0];
        const last = h.pop();
        if (h.length > 0) {
            h[0] = last;
            let i = 0;
            for (;;) {
                const l = i * 2 + 1;
                const r = l + 1;
                let m = i;
                if (l < h.length && this._eprKeyCmp(h[l].key, h[m].key) < 0) m = l;
                if (r < h.length && this._eprKeyCmp(h[r].key, h[m].key) < 0) m = r;
                if (m === i) break;
                const tmp = h[i]; h[i] = h[m]; h[m] = tmp;
                i = m;
            }
        }
        return top;
    }

    /** P1 边界前进：把 firstBuyKey ≤ 当前 P1 链序键的待晋升钱包并入 waveBuyerSet（序无关） */
    _eprSyncWaveMembers(state) {
        const pk = state._eprPeakKey;
        if (!pk) return;
        const heap = state._eprPendingHeap;
        while (heap.length > 0 && this._eprKeyCmp(heap[0].key, pk) <= 0) {
            const top = this._eprHeapPop(state);
            const cur = state._eprWalletFirstBuyKey.get(top.w);
            if (!cur || cur !== top.key) continue; // 惰性失效条目（firstBuyKey 已更新）
            if (state._eprWaveMembers.has(top.w)) continue;
            state._eprWaveMembers.add(top.w);
            state._eprWaveBuyerCount++;
            if ((state._eprWalletNet.get(top.w) || 0) > 0) state._eprWaveStillLongCount++;
        }
    }

    /** T447 defer 两阶段 pending 键（tx_hash+log_index 优先；同 tick 价格段/wallet 段一致） */
    _eprTickKey(tick) {
        const tx = tick.tx_hash != null ? String(tick.tx_hash) : '';
        const li = tick.log_index != null ? String(tick.log_index) : '';
        const bn = tick.block_number != null ? String(tick.block_number) : '';
        if (tx) return 't|' + tx + '|' + li;
        if (bn !== '' && li !== '') return 'b|' + bn + '|' + li;
        return 'f|' + bn + '|' + li + '|' + tick.timestamp + '|' + (tick.trade_type || '')
            + '|' + (tick.bnb_amount || 0) + '|' + (tick.token_amount || 0);
    }

    /**
     * T447 价格段写点（数据面行：非尘 bnb>=0.001 ∧ price>0 ∧ !price_outlier）：
     *  - 全史累计 buy/sell BNB（upLegNetBnb 区间和原料）
     *  - 可靠价（newReliable）单调 deque 180s（并列取最晚=pop >=）+ 首次/新峰锁存 upLegNetBnb
     *  - postPeakLow 严格更低才刷新（相等低点不重置）；相等高点不刷新峰、不重置 low/age
     * 禁 Date.now：now 仅在读点以 buildFactorMap 入参 asOf 参与 postPeakLowAgeSec 计算。
     */
    _eprOnPriceRow(state, tick, { isBuy, bnbAmount, ts, priceBnb, newReliable }) {
        const seq = state._eprRowSeq++;
        const cumBuyBefore = state._eprCumBuy;
        const cumSellBefore = state._eprCumSell;
        if (isBuy) state._eprCumBuy += bnbAmount; else state._eprCumSell += bnbAmount;
        const cumBuyAfter = state._eprCumBuy;
        const cumSellAfter = state._eprCumSell;
        if (!newReliable) return seq;
        const key = this._eprChainKey(tick, ts, seq);
        const dq = state._eprRelDeque;
        // 单调递增 deque：价格并列 pop 旧点（保留最晚）→ 并列最低取最晚（静态 pop>= 同款）
        while (dq.length > 0 && dq[dq.length - 1].price >= priceBnb) dq.pop();
        dq.push({ ts, price: priceBnb, seq, cumBuyBefore, cumSellBefore, key });
        while (dq.length > 0 && dq[0].ts < ts - EPR_WAVE_WINDOW_MS) dq.shift();
        if (!state._eprHasPeak) {
            state._eprHasPeak = true;
            state._eprPeakPrice = priceBnb;
            state._eprPeakAt = ts;
            state._eprPeakSeq = seq;
            state._eprPeakKey = key;
            state._eprPostPeakLow = priceBnb;
            state._eprPostPeakLowAt = ts;
            const wb = dq[0];
            state._eprUpLegNetBnb = parseFloat(((cumBuyAfter - wb.cumBuyBefore) - (cumSellAfter - wb.cumSellBefore)).toFixed(4));
            this._eprSyncWaveMembers(state);
        } else if (priceBnb > state._eprPeakPrice) {
            state._eprPeakPrice = priceBnb;
            state._eprPeakAt = ts;
            state._eprPeakSeq = seq;
            state._eprPeakKey = key;
            state._eprPostPeakLow = priceBnb;
            state._eprPostPeakLowAt = ts;
            const wb = dq[0];
            state._eprUpLegNetBnb = parseFloat(((cumBuyAfter - wb.cumBuyBefore) - (cumSellAfter - wb.cumSellBefore)).toFixed(4));
            this._eprSyncWaveMembers(state);
        } else if (priceBnb < state._eprPostPeakLow) {
            state._eprPostPeakLow = priceBnb;
            state._eprPostPeakLowAt = ts;
        }
        return seq;
    }

    /**
     * T447 wallet 段写点（仅 _applyWalletAggregation 真 sender 汇合点调用；禁 price 段回退 trader/router）：
     *  - walletNet(w)：数据面行累计 buy−sell token_amount（wallet 非空 && token_amount>0；排除 outlier）
     *  - waveBuyerSet：数据面买行（wallet 非空）里最早链序键 ≤ P1 链序键的钱包集合（0..P1Idx 双闭）
     *  - 乱序回推按链序键 {bn,li,ts,seq} min + 最小堆惰性晋升 → 任意到达序重放收敛
     */
    _eprOnWalletRow(state, tick, vars) {
        const walletRaw = tick.sender_address || tick.trader_address || null;
        if (!walletRaw) return;
        const w = String(walletRaw).toLowerCase();
        const key = this._eprChainKey(tick, tick.timestamp, vars.eprRowSeq);
        const net = state._eprWalletNet;
        const first = state._eprWalletFirstBuyKey;
        const members = state._eprWaveMembers;
        const netBefore = net.get(w) || 0;
        const wasMember = members.has(w);
        const wasLong = wasMember && netBefore > 0;
        if (vars.isBuy === true) {
            const fk = first.get(w);
            if (!fk || this._eprKeyCmp(key, fk) < 0) {
                first.set(w, key);
                const pk = state._eprPeakKey;
                if (!wasMember && pk && this._eprKeyCmp(key, pk) <= 0) {
                    members.add(w);
                    state._eprWaveBuyerCount++;
                } else if (!wasMember) {
                    this._eprHeapPush(state, { w, key });
                }
            }
        }
        if (vars.tokenAmount > 0) {
            const delta = vars.isBuy === true ? vars.tokenAmount : -vars.tokenAmount;
            net.set(w, netBefore + delta);
        }
        const nowNet = net.get(w) || 0;
        const nowMember = members.has(w);
        const nowLong = nowMember && nowNet > 0;
        if (nowLong !== wasLong) state._eprWaveStillLongCount += nowLong ? 1 : -1;
    }

    /**
     * T447 五新键读点（O(1)：仅标量 + 计数；now=buildFactorMap 入参 asOf；禁 Date.now）。
     * null 语义：无可靠价/无峰 → 三价键 + upLegNetBnb null fail-closed；有证据零值=0。
     * waveBuyerStillLongPct：defer 两阶段 pendingCount>0（锚点及之前 wallet 段未 Apply 完）或集合空 → null；
     * 有证据零值=0（集合非空且净持仓>0 钱包数 0）。
     */
    _earlyPullbackHoldFactors(state, now) {
        const out = {
            postPeakLowAgeSec: null,
            reboundFromPostPeakLowPct: null,
            maxDrawdownFromPeakPct: null,
            upLegNetBnb: null,
            waveBuyerStillLongPct: null,
        };
        if (state._eprHasPeak) {
            const peak = state._eprPeakPrice;
            const low = state._eprPostPeakLow;
            out.postPeakLowAgeSec = parseFloat(Math.max(0, (now - state._eprPostPeakLowAt) / 1000).toFixed(2));
            out.reboundFromPostPeakLowPct = (low > 0 && state._relPriceBnb > 0)
                ? parseFloat(((state._relPriceBnb / low - 1) * 100).toFixed(2)) : null;
            out.maxDrawdownFromPeakPct = peak > 0
                ? parseFloat(((peak - low) / peak * 100).toFixed(2)) : null;
            out.upLegNetBnb = state._eprUpLegNetBnb;
        }
        if (state._eprPendingCount === 0 && state._eprWaveBuyerCount > 0) {
            out.waveBuyerStillLongPct = parseFloat(
                (100 * state._eprWaveStillLongCount / state._eprWaveBuyerCount).toFixed(1));
        }
        return out;
    }

    /**
     * act* 9 键派生（2026-10-15 交易活跃度滑窗，取代同日删除的 cycle 分桶路由）：
     * activityWinMs（默认 10s，factorParams 可覆盖）窗内单趟全扫。
     *   actBuyBnb/actSellBnb/actNetBnb —— 窗内买/卖/净 BNB 量；
     *   actTotalBnb —— 窗内总成交额 buy+sell（T133 2026-11-10「低活跃度」单一因子
     *     表达：买腿量门 `actTotalBnb >= 0.1` + 卖臂 low 区死寂清仓 `< 0.1` 的
     *     判据键——金额吞吐比笔数更重要（CD 法则 1 BNB/min 死寂线，10s 窗折算）；
     *   actTrades   —— 窗内笔数（含 wallet null 行，照计）；
     *   actTraders/actBuyers/actSellers —— 窗内独立钱包数（sender||trader 口径；
     *     null wallet 行计量不计人）；
     *   actNewTraders —— 窗内钱包中「首次参与时刻也落窗内」者（_walletFirstSeenTs
     *     是全史 min，先于窗参与过的钱包不算新；per-wallet 恰计一次）。
     * 纯函数读取：无 latch/无副作用 → 与 backtest.tickBuildSkip 天然无互斥（写点在
     * _applyWalletAggregation 每 tick 照跑，build 跳过的只是本读点，重建时数据完整）。
     * ★防前视红线：禁 Date.now——now 由 buildFactorMap(state, asOf) 传入。
     * 空/空窗全 0（有证据零值非 null——「窗内无交易」是有效证据）。
     */
    _activityFactors(state, now, neededKeys = null) {
        const cutoff = now - this._fp.activityWinMs;
        const _needSet = !neededKeys || [
            'actTrades', 'actTraders', 'actBuyers', 'actSellers', 'actNewTraders',
            'actTradersPerBnb', 'actNewTradersRatio', 'actAvgTradeBnb', 'actTradesPerSec', 'actTradesPerSec30s',
        ].some((k) => neededKeys.has(k));
        const _needSplit = !neededKeys || [
            'splitBuyBnb90', 'splitBuyWallets90', 'splitBuySharePct90',
        ].some((k) => neededKeys.has(k));
        let buyBnb = 0, sellBnb = 0, trades = 0, newTraders = 0;
        const traders = _needSet ? new Set() : null;
        const buyers = _needSet ? new Set() : null;
        const sellers = _needSet ? new Set() : null;
        // T218 多粒度冷窗（2026-11-23 用户提案「分时间活跃度因子」）：同环单趟累计
        // 15/30/60/300s 四窗买卖合计金额——「买点前 15/30/1min 均 low=冷却经过考验」
        // 条件载体（300s=观察键）；窗口半开 [now-W, now)；四窗累计先于 10s 窗
        // 过滤（300s 窗需要 10s 外的行）。e.ts 未来行不可达（defer 乱序回推行 ts
        // 恒=链上过去时刻），与 act 10s 窗同款无上界容忍
        let t15 = 0, t30 = 0, t60 = 0, t90 = 0, t300 = 0;
        let t30Trades = 0; // T363 修订：近 30s 笔数（actTradesPerSec30s 原料）
        // T232 补 3 买侧累计（2026-11-24 用户裁定「区分一下买卖行为」：差额上界只计
        // 买入——离场卖单=坑位回撤本身不拦，买入=热度）
        let t15Buy = 0, t60Buy = 0, t90Buy = 0;
        const W15 = now - 15000, W30 = now - 30000, W60 = now - 60000, W90 = now - 90000, W300 = now - 300000;
        // T358 做市买点帧门 mm_tail_quiet 载体：最近 4/6 秒买单额（窗 [now-W, ∞) 无上界
        // 同 act 族——未来行不可达；now 由 buildFactorMap 入参传入（禁墙上时钟）；只计买入，
        // 空窗/无买=0 有证据零值；与 act 累计同趟扫描零额外成本）
        let tailBuy4s = 0, tailBuy6s = 0;
        const W4 = now - 4000, W6 = now - 6000;
        // T223 锚点买盘存在两键（2026-11-23 用户提案「买入点是个买入 或 15s 内有
        // 一笔还算说的过去的买入 → 完全死寂不回弹概率大降」；用户后续点明机制
        // 精髓=「所有后面要上涨的币都需要有买入」——被挡票在更晚点位重 fire 即
        // 「等第一笔像样买盘落地再买」的反弹确认等价形式）：anchorTickIsBuy=环中
        // 链上最新一笔（=锚 tick）是买入 1/0（无行=0 fail-closed）；
        // anchor15sMaxBuyBnb=15s 窗内最大单笔买入额（0=无买有证据零值）。同趟
        // 扫描零额外成本；乱序回推无害（max ts/最大值均为序无关聚合）
        // **T291 锚 tick 定序（2026-12-02，GCB 0x0f06…7777「买点由同秒砸盘卖单触发」案）**：原
        // `e.ts > maxTsSeen` 严格大于在「同一秒多笔 tick」——BSC 亚秒出块下是常态——取的是该秒
        // **先入环的一笔**而不是链上最新一笔：买→卖同秒报「买入」（GCB：块 131253818 买单见顶、
        // 块 131253819 同秒砸 0.34B，fire 帧 anchorTickIsBuy=1 → 持续趋势臂的
        // `anchorTickIsBuy == 1` 子句过关，买在下跌腿起点，−33.8%）；卖→买同秒反过来报「卖出」
        // （该买的不买）。现行：ts 最大；同秒并列按块号、块内按 logIndex（事件 bn/li）；完全同位
        // =后入环者胜（回放喂序即链序）；无坐标行（单测裸 tick）不抢带坐标行。defer 乱序回推下
        // bn/li 在场即序无关。单测 _test_anchor_tick_chain_order
        let t15MaxBuy = 0, maxTsBuy = 0, maxTsSeen = -Infinity, anchorBlk = -Infinity, anchorLog = -Infinity;
        let maxTsBuyBnb = null;
        for (const e of state._activityEvents) {
            const eb = Number.isFinite(e.bn) ? e.bn : -Infinity, el = Number.isFinite(e.li) ? e.li : -Infinity;
            if (e.ts > maxTsSeen
                || (e.ts === maxTsSeen && (eb > anchorBlk || (eb === anchorBlk && el >= anchorLog)))) {
                maxTsSeen = e.ts; anchorBlk = eb; anchorLog = el; maxTsBuy = e.buy ? 1 : 0;
                // T447 buyTickBnb：同一锚 tick（ts→bn→li 定序完全同 anchorTickIsBuy）的 bnb_amount 原值；
                // 非买单/缺失/0 → null fail-closed（与 anchor15sMaxBuyBnb 15s 最大买单语义不同，不可互换）
                maxTsBuyBnb = (e.buy && Number.isFinite(e.bnb) && e.bnb > 0) ? e.bnb : null;
            }
            if (e.buy && e.ts >= W15 && e.bnb > t15MaxBuy) t15MaxBuy = e.bnb;
            if (e.buy) {
                if (e.ts >= W4) tailBuy4s += e.bnb;
                if (e.ts >= W6) tailBuy6s += e.bnb;
            }
            if (e.ts >= W300) {
                t300 += e.bnb;
                if (e.ts >= W90) {
                    t90 += e.bnb;
                    if (e.buy) t90Buy += e.bnb;
                    if (e.ts >= W60) {
                        t60 += e.bnb;
                        if (e.buy) t60Buy += e.bnb;
                        if (e.ts >= W30) {
                            t30 += e.bnb;
                            t30Trades++;
                            if (e.ts >= W15) { t15 += e.bnb; if (e.buy) t15Buy += e.bnb; }
                        }
                    }
                }
            }
            if (e.ts < cutoff) continue;
            if (e.buy) buyBnb += e.bnb; else sellBnb += e.bnb;
            if (!_needSet) continue;
            trades++;
            if (e.w === null) continue;
            // 新钱包 per-wallet 恰计一次（首个窗内事件时判）；firstSeen 缺失（不可达）
            // → undefined >= cutoff 为 false 不计新，保守方向
            if (!traders.has(e.w) && state._walletFirstSeenTs.get(e.w) >= cutoff) newTraders++;
            traders.add(e.w);
            if (e.buy) buyers.add(e.w); else sellers.add(e.w);
        }
        // T259b 拆单撑盘带三键（2026-11-29 用户裁定链：GMGN 捆绑研究第七线唯一
        // 跨窗存活信号「连续买入判捆绑」→扫描定位 w90×占比[15,30) 双窗一致净负）：
        // 90s 窗内单钱包买笔 ≥SPLIT_BUY_MIN_N 的钱包合计买额/钱包数/占窗内买额
        // 占比——[15,30)=拆单撑盘（机器式买盘无压倒主力）、≥30=强庄持续拆单吸筹
        // （跟单群形状正）。单趟第二遍（环 ≤300s 保真零额外取数）；e.w null
        // （sender 未解析）不计；share null=窗内无买 fail-closed
        let splitBuyBnb90 = 0, splitBuyWallets90 = 0;
        if (_needSplit) {
            const perW = new Map();
            for (const e of state._activityEvents) {
                if (e.ts < W90 || !e.buy || e.w === null) continue;
                let c = perW.get(e.w);
                if (!c) { c = { n: 0, bnb: 0 }; perW.set(e.w, c); }
                c.n++;
                c.bnb += e.bnb;
            }
            for (const c of perW.values()) {
                if (c.n >= SPLIT_BUY_MIN_N) { splitBuyWallets90++; splitBuyBnb90 += c.bnb; }
            }
        }
        const splitBuySharePct90 = _needSplit && t90Buy > 0 ? parseFloat((splitBuyBnb90 / t90Buy * 100).toFixed(2)) : null;
        return {
            actBuyBnb: buyBnb,
            actSellBnb: sellBnb,
            actNetBnb: buyBnb - sellBnb,
            actTotalBnb: buyBnb + sellBnb,
            // T358 尾窗买盘两键（mm_tail_quiet 载体）：最近 4/6 秒买入额（BNB，四位小数）
            tailBuyBnb4s: parseFloat(tailBuy4s.toFixed(4)),
            tailBuyBnb6s: parseFloat(tailBuy6s.toFixed(4)),
            actTotalBnb15s: t15,
            actTotalBnb30s: t30,
            actTotalBnb60s: t60,
            // T225 用户口径（2026-11-23「活跃度都集中在 15 秒内（买入点位），其它扣除
            // 15 秒基本为 0 即可（一分钟活跃度等于 15 秒活跃度）」）：fire 前 (15s,60s]
            // 段成交合计=t60−t15——死而复生形状「卖完后死透、直到拉盘这一刻」的直接
            // 表达（LAB/개구리씨=0：283s/112s 拉盘首笔都落在 15s 窗内；替代
            // quietExitTailBuyBnbEx 固定 180s 尾窗的周期重叠假阳性）
            actTotalBnb60Ex15: t60 - t15,
            actTotalBnb90s: t90,
            // T232 段值键（2026-11-24 用户裁定「90s 也应该有个上界」）：fire 前
            // (60s,90s] 段成交合计=t90−t60——60Ex15 的 90s 版：热起前一分半都基本冷
            actTotalBnb90Ex60: t90 - t60,
            // T232 补 3 买侧差额键（2026-11-24 用户裁定「区分买卖」）：fire 前
            // (15s,60s] / (60s,90s] 段**买入**合计——热度只看买；卖=回撤照放
            actTotalBnb60Ex15Buy: t60Buy - t15Buy,
            actTotalBnb90Ex60Buy: t90Buy - t60Buy,
            // T259b 拆单撑盘带三键（2026-11-29；SPLIT_BUY_MIN_N=3——见第二遍注释）
            // bnb 取 4 位小数（浮点累计 0.30000000000000004 展示脏）
            splitBuyBnb90: parseFloat(splitBuyBnb90.toFixed(4)),
            splitBuyWallets90,
            splitBuySharePct90,
            actTotalBnb300s: t300,
            // T223 锚点买盘存在两键（见循环内注释；条件载体= `anchorTickIsBuy == 1
            // OR anchor15sMaxBuyBnb >= 0.03`）
            anchorTickIsBuy: maxTsBuy,
            buyTickBnb: maxTsBuy === 1 ? maxTsBuyBnb : null,
            anchor15sMaxBuyBnb: t15MaxBuy,
            actTrades: _needSet ? trades : 0,
            actTraders: _needSet ? traders.size : 0,
            actBuyers: _needSet ? buyers.size : 0,
            actSellers: _needSet ? sellers.size : 0,
            actNewTraders: _needSet ? newTraders : 0,
            // T245 上涨趋势认知密度三键（2026-11-28 计划：钱包密度真空补齐；同环
            // 单趟零额外扫描——T218 多粒度先例）。null=缺证据 fail-closed：
            // ①actTradersPerBnb=10s 窗每 BNB 独立钱包数（量<0.05B 比值失真→null；
            //   「密度超高」=小额多钱包散户抢筹、「低密度」=大额少钱包庄对倒）
            // ②actNewTradersRatio=窗内新钱包占比 %（「过热钱包太多」标签；无独立
            //   钱包→null；有量零钱包的 null-wallet 行被 traders 过滤）
            // ③actAvgTradeBnb=窗内笔均成交额 BNB（无交易→null；与①互补的两口径）
            actTradersPerBnb: _needSet && (buyBnb + sellBnb) >= ACT_DENSITY_MIN_BNB
                ? parseFloat((traders.size / (buyBnb + sellBnb)).toFixed(2)) : null,
            actNewTradersRatio: _needSet && traders.size > 0
                ? parseFloat((newTraders / traders.size * 100).toFixed(2)) : null,
            actAvgTradeBnb: _needSet && trades > 0
                ? parseFloat(((buyBnb + sellBnb) / trades).toFixed(4)) : null,
            // T363 做市币-后段做市：窗内笔数 ÷ 窗长（笔/秒）——activityWinMs 同窗（缺省 10s），
            // 「tradesPerSecSinceLaunch 的滚动窗口版」（被早期空窗/静默稀释的 since-launch 平均）
            actTradesPerSec: _needSet && this._fp.activityWinMs > 0
                ? parseFloat((trades * 1000 / this._fp.activityWinMs).toFixed(4)) : 0,
            // T363 修订：近 30 秒窗内笔速（笔/秒）——形成窗口加长版（10s 瞬时爆发放行 → 30s 持续笔速）
            actTradesPerSec30s: _needSet ? parseFloat((t30Trades * 1000 / 30000).toFixed(4)) : 0,
        };
    }

    /**
     * 上涨趋势认知 7 键（T245 计划 2026-11-28 用户裁定「对上涨趋势进行更加全面的
     * 理解与描述」——steady_trend_climb 趋势质量真空补齐：趋势长度/均匀性/发出后
     * 回调/明确性强化）。纯读聚合零新状态：原料=_relPriceTrend 链序可靠价环
     * （{ts,price}；defer 只迟 wallet 段、价格段 WSS 到达即喂 → zigzag 序无关
     * 免疫）+ _relFirstPriceBnb；一次 detectSwings 派生全部。
     * 可见历史=_relPriceTrend 保留窗 2×CHG_LONG_TREND_WINDOW_MS=600s——长度四桶
     * （超长≥300s/长/中/短）全在封顶内；老票超长腿起点被裁剪→读数封顶≈600s。
     * ★防前视红线：禁 Date.now——now 由 buildFactorMap(state, asOf) 传入（quiet/
     * burst 同款：断流期腿龄随虚拟钟走，与「趋势仍在」语义一致）。
     * null 语义=缺证据 fail-closed；有证据零值（下跌腿/从无回调/300s 单向）照出。
     */
    /**
     * PT131 从最低价块到最高价块的块跨度（有交易块链里「最低价块 ↔ 最高价块」，含两端）。
     * 原料=_tradedBlockPrices（T249 有交易块末价链——同块末笔更新、新块 push、保留 40 块）。
     * 慢涨票=底早峰晚、跨度大；破发后一秒爆拉票=底峰相邻、跨度小。
     * 块 <2 → null（证据不足 fail-closed）。
     */
    _blockRiseLegFactors(state) {
        const chain = state._tradedBlockPrices;
        const out = { minMaxBlockSpan: null };
        if (!Array.isArray(chain) || chain.length < 2) return out;
        let minIdx = 0, maxIdx = 0;
        for (let i = 1; i < chain.length; i++) {
            if (chain[i].price < chain[minIdx].price) minIdx = i;
            if (chain[i].price > chain[maxIdx].price) maxIdx = i;
        }
        out.minMaxBlockSpan = Math.abs(maxIdx - minIdx) + 1;
        return out;
    }

    /**
     * T402 续四 首个较大买入块锚定因子（0.5 / 0.8 BNB 两套）：
     *   - 首个大买入块 = 链序块号最小、该块买入额 ≥ 阈值（0.5 / 0.8）的块（原料 _blockBuyBnbAll 全史）
     *   - tokenAgeSecSinceFirstBigBuy：该块首笔 tick → now（秒）
     *   - tradedBlkCountSinceFirstBigBuy：该块起（含）有交易块数（_tradedBlockPrices 链；<2 块 span=null；
     *     该块已滑出保留链时用保留链内后缀计数=下界，≥40 远大于门限 5）
     *   - tradesPerSecSinceFirstBigBuy：该块起 tick 数 ÷ 币龄秒；minMaxBlockSpanSinceFirstBigBuy：块末价
     *     最低/最高块索引跨度（同 minMaxBlockSpan 口径，仅取该块起子链；块<2 → null）
     *   - launchToFirstBigBuySec：首笔 tick → 大买入块首笔 tick 秒数；buyVolumeBnbSinceFirstBigBuy：该块起买入额合计
     *   无大买入块时全部 null（fail-open 语义由消费侧门臂决定）；对 defer 乱序回推序无关（Map 求和/min/计数）。
     */
    _firstBigBuySinceFactors(state, now) {
        const out = {
            tokenAgeSecSinceFirstBigBuy05: null, tradedBlkCountSinceFirstBigBuy05: null,
            tradesPerSecSinceFirstBigBuy05: null, minMaxBlockSpanSinceFirstBigBuy05: null,
            launchToFirstBigBuy05Sec: null, buyVolumeBnbSinceFirstBigBuy05: null,
            tokenAgeSecSinceFirstBigBuy08: null, tradedBlkCountSinceFirstBigBuy08: null,
            tradesPerSecSinceFirstBigBuy08: null, minMaxBlockSpanSinceFirstBigBuy08: null,
            launchToFirstBigBuy08Sec: null, buyVolumeBnbSinceFirstBigBuy08: null,
        };
        const buyMap = state._blockBuyBnbAll;
        if (!(buyMap instanceof Map) || buyMap.size === 0) return out;
        let a05 = null, a08 = null;
        for (const [blk, buy] of buyMap) {
            const b = Number(blk), v = Number(buy);
            if (!Number.isFinite(b) || !Number.isFinite(v) || v <= 0) continue;
            if (v >= FIRST_BIG_BUY_BLOCK_MIN_BNB_05 && (a05 === null || b < a05)) a05 = b;
            if (v >= FIRST_BIG_BUY_BLOCK_MIN_BNB_08 && (a08 === null || b < a08)) a08 = b;
        }
        if (a05 === null && a08 === null) return out;
        const chain = Array.isArray(state._tradedBlockPrices) ? state._tradedBlockPrices : [];
        const fill = (tag, anchor) => {
            if (anchor === null) return;
            const firstTs = state._blockFirstTsAll ? state._blockFirstTsAll.get(anchor) : undefined;
            const hasTs = firstTs !== undefined && firstTs !== null && Number.isFinite(firstTs);
            const ageSec = hasTs ? parseFloat(Math.max(0, (now - firstTs) / 1000).toFixed(2)) : null;
            const launchSec = (hasTs && state.firstTickAt !== null && state.firstTickAt !== undefined)
                ? parseFloat(Math.max(0, (firstTs - state.firstTickAt) / 1000).toFixed(2)) : null;
            const since = chain.filter((x) => x.blockNumber >= anchor);
            const spanned = since.length >= 2;
            let span = null;
            if (spanned) {
                let minI = 0, maxI = 0;
                for (let i = 1; i < since.length; i++) {
                    if (since[i].price < since[minI].price) minI = i;
                    if (since[i].price > since[maxI].price) maxI = i;
                }
                span = Math.abs(maxI - minI) + 1;
            }
            let ticks = 0;
            if (state._blockTickCountAll) {
                for (const [blk, c] of state._blockTickCountAll) {
                    const b = Number(blk);
                    if (Number.isFinite(b) && b >= anchor && Number.isFinite(c)) ticks += c;
                }
            }
            const tps = (ageSec !== null && ageSec > 0) ? parseFloat((ticks / ageSec).toFixed(3)) : null;
            let buySince = 0;
            for (const [blk, buy] of buyMap) {
                const b = Number(blk), v = Number(buy);
                if (Number.isFinite(b) && b >= anchor && Number.isFinite(v)) buySince += v;
            }
            if (tag === '05') {
                out.tokenAgeSecSinceFirstBigBuy05 = ageSec;
                out.tradedBlkCountSinceFirstBigBuy05 = since.length;
                out.tradesPerSecSinceFirstBigBuy05 = tps;
                out.minMaxBlockSpanSinceFirstBigBuy05 = span;
                out.launchToFirstBigBuy05Sec = launchSec;
                out.buyVolumeBnbSinceFirstBigBuy05 = parseFloat(buySince.toFixed(4));
            } else {
                out.tokenAgeSecSinceFirstBigBuy08 = ageSec;
                out.tradedBlkCountSinceFirstBigBuy08 = since.length;
                out.tradesPerSecSinceFirstBigBuy08 = tps;
                out.minMaxBlockSpanSinceFirstBigBuy08 = span;
                out.launchToFirstBigBuy08Sec = launchSec;
                out.buyVolumeBnbSinceFirstBigBuy08 = parseFloat(buySince.toFixed(4));
            }
        };
        fill('05', a05);
        fill('08', a08);
        return out;
    }

    /**
     * T313 续六 块级柔性下跌腿四键（2026-12-08 用户看 AI 0x6f01 卖晚案「核心问题还是下跌腿被重置了，
     * 能不能使用一个 flexible 的算法，轻度回弹不要重置」）：
     *   1) 同块末价归并（同 blk 保留最后一笔可靠价，天然免疫同区块 MEV 夹子先买后卖造成的虚假反弹）；
     *   2) 摆动阈值取 factorParams.flexFallSwingPct（缺省 8%，轻度回弹 <8% 不断腿、≥8% 实质反弹才重置）；
     *   3) 不动既有 fallLeg* / riseLeg* 键（买侧上涨趋势认知 100% 零影响）；
     *   4) AfterEntry 两键与 T277 fallLeg*AfterEntry 完全同构（新腿全腿算、旧腿延续只算买入后新增、无锚 null、上涨中 Sec=0/Depth=null）。
     */
    _flexFallLegFactors(state, now) {
        const out = {
            fallLegSecFlex: null,
            fallLegDepthPctFlex: null,
            fallLegSecFlexAfterEntry: null,
            fallLegDepthPctFlexAfterEntry: null,
        };
        const arr = state._relPriceTrend;
        if (!Array.isArray(arr) || arr.length < 2) return out;
        // 1. 按块号归并同块末价（无 blk 的点原样保留，兼容无块号夹具）
        const blkArr = [];
        for (const p of arr) {
            if (blkArr.length && p.blk != null && blkArr[blkArr.length - 1].blk === p.blk) {
                blkArr[blkArr.length - 1] = p;
            } else {
                blkArr.push(p);
            }
        }
        if (blkArr.length < 2) return out;
        const swingPct = (typeof this._fp.flexFallSwingPct === 'number' && Number.isFinite(this._fp.flexFallSwingPct) && this._fp.flexFallSwingPct > 0)
            ? this._fp.flexFallSwingPct : 8;
        const sw = _detectSwingsOnArr(blkArr, swingPct);
        if (sw.lastDir === null) return out;

        const lastP = blkArr[blkArr.length - 1];
        if (sw.lastDir === -1) {
            const hp = sw.points[sw.points.length - 1];
            out.fallLegSecFlex = Math.max(0, parseFloat(((now - hp.dt) / 1000).toFixed(2)));
            if (hp.price > 0 && lastP.price < hp.price) {
                out.fallLegDepthPctFlex = parseFloat(((1 - lastP.price / hp.price) * 100).toFixed(2));
            }
        } else if (sw.lastDir === 0) {
            if (lastP.price > blkArr[0].price) {
                out.fallLegSecFlex = 0;
            } else {
                let maxP = blkArr[0];
                for (const p of blkArr) if (p.price > maxP.price) maxP = p;
                out.fallLegSecFlex = Math.max(0, parseFloat(((now - maxP.ts) / 1000).toFixed(2)));
                if (maxP.price > 0 && lastP.price < maxP.price) {
                    out.fallLegDepthPctFlex = parseFloat(((1 - lastP.price / maxP.price) * 100).toFixed(2));
                }
            }
        } else {
            // sw.lastDir === 1：上涨中，有证据零值
            out.fallLegSecFlex = 0;
        }

        // 买入后有效腿换算（与 T277 applyFallAfterEntry 同构）
        const _pos = state._lastPositionKey ? state._positions.get(state._lastPositionKey) : null;
        const buyAt = _pos ? (_pos.buySignalAt ?? _pos.buyTime ?? null) : null;
        const buyPxBnb = (_pos && typeof _pos.buyPriceBnb === 'number' && Number.isFinite(_pos.buyPriceBnb) && _pos.buyPriceBnb > 0)
            ? _pos.buyPriceBnb : null;
        if (out.fallLegSecFlex != null && buyAt != null && typeof now === 'number' && Number.isFinite(now) && now >= buyAt) {
            const holdSec = Math.max(0, parseFloat(((now - buyAt) / 1000).toFixed(2)));
            const isNewLeg = out.fallLegSecFlex <= holdSec;
            out.fallLegSecFlexAfterEntry = parseFloat(Math.min(out.fallLegSecFlex, holdSec).toFixed(2));
            if (out.fallLegDepthPctFlex != null && Number.isFinite(out.fallLegDepthPctFlex)) {
                if (isNewLeg) {
                    out.fallLegDepthPctFlexAfterEntry = out.fallLegDepthPctFlex;
                } else if (buyPxBnb != null && out.fallLegDepthPctFlex < 100 && lastP.price > 0) {
                    const fallStartPrice = lastP.price / (1 - out.fallLegDepthPctFlex / 100);
                    if (fallStartPrice > 0) {
                        const depthAtBuy = (1 - buyPxBnb / fallStartPrice) * 100;
                        out.fallLegDepthPctFlexAfterEntry = parseFloat((out.fallLegDepthPctFlex - depthAtBuy).toFixed(2));
                    }
                }
            }
        }
        return out;
    }

    _trendCognitionFactors(state, now, neededKeys = null) {
        const _need = (k) => !neededKeys || neededKeys.has(k);
        const arr = state._relPriceTrend;
        const sw = _trendSwingsOf(arr);
        // T269 直线砸盘：当前下跌腿内任意 ≤FALL_DUMP_WINDOW_MS 的窗口上的最大跌幅 %——腿内每个点取「其后窗内最低价」
        // （右往左单调双端队列=滑动窗口最小值，O(n)；窗含端点：ts 差 ≤ 窗）。只增不减=腿级锁存：腿内出现过直线砸盘，
        // 之后腿龄增长、确认窗（中等市值 8 秒）后重评仍成立。无后续点=0 有证据零值（有腿就有值）
        const fallMaxDropWithin = (startTs) => {
            let lo = arr.length;
            while (lo > 0 && arr[lo - 1].ts >= startTs) lo--;
            const n = arr.length - lo;
            if (n <= 0) return null;
            // 单调双端队列（滑动窗口最小值的「右往左」镜像）：队首=时间上最远（最先出窗）且价格最低，队尾=时间上最近（刚进窗）；
            // 价格从前到后递增。当前点 i 进窗时：先让出窗的点从队首出，再把它之后窗内最低价（=队首）与它比，最后从队尾弹掉
            // 被它支配的旧点（出窗更早 ∧ 价格更高——这些点对之后的窗口再也不可能是最低价），自己入队尾
            const dq = [];
            let maxDrop = 0;
            for (let i = n - 1; i >= 0; i--) {
                const pi = arr[lo + i];
                while (dq.length && arr[lo + dq[0]].ts - pi.ts > FALL_DUMP_WINDOW_MS) dq.shift(); // 出窗（最远）
                const minP = dq.length ? arr[lo + dq[0]].price : pi.price; // 当前点之后窗内最低价（窗含端点：ts 差 ≤ 窗）
                if (pi.price > 0) {
                    const d = (1 - minP / pi.price) * 100;
                    if (d > maxDrop) maxDrop = d;
                }
                while (dq.length && arr[lo + dq[dq.length - 1]].price >= pi.price) dq.pop(); // 被当前点支配
                dq.push(i);
            }
            return parseFloat(maxDrop.toFixed(2));
        };
        const out = {
            riseLegSec: null,
            surgeStartSec: null,
            riseLegAmplPct: null,
            riseConcentrationPct: null,
            // T290 涨幅聚焦度·终点切：与 riseConcentrationPct 同口径的镜像（桶自链上末价点往回切；null 条件逐项相同）
            riseConcentrationEndPct: null,
            launchPullbackN: null,
            launchMaxPullbackPct: null,
            riseLegStartVsFirstPct: null,
            // T289 买入前最后 RISE_LEG_TAIL_WINDOW_MS 内完成的涨幅占整条腿涨幅的百分比（无上涨腿 / 腿无涨幅=null）
            riseLegTailJumpSharePct: null,
            swingDirSwitchN: null,
            tradedBlkConcPct: null,
            // T257 下跌趋势认知两键（上涨腿镜像，2026-11-28 用户提案「把识别上涨趋势的
            // 经验用到卖出侧」）：fallLegSec=当前下跌腿已持续秒数 / fallLegDepthPct=
            // 当前下跌腿自最近确认高点累计跌幅 %（正数；无腿=null 缺证据 fail-closed）
            fallLegSec: null,
            fallLegDepthPct: null,
            // T277 买入后有效腿两键（2026-12-01 用户裁定「本质上就是买入点位不能在下跌
            // 腿里，下跌必须是新一轮下跌，或者持续下跌」——w1019 问·九天 0xa7d0fe…7777
            // 案：信念坑抄底买点天然处于旧腿中，fire 时 fallLegSec=4.2/深度 20.45% 全是
            // 买入前跌出来的，持有 2.8s 腿龄凑满 F 腿线即平盘止损、39s 后 +122%）：
            // fallLegSecAfterEntry=买入时刻之后的腿龄=min(fallLegSec, 持有时长)——腿起
            // 点在买入后（新一轮下跌）=整条腿、腿起点在买入前（买入点在腿里）=只计买入后
            // 部分；fallLegDepthPctAfterEntry=买入时刻之后的新增跌幅——新腿=全腿跌幅、
            // 旧腿延续=全腿跌幅−买入时刻已存在的跌幅（fire 价锚→(1−buyPxBnb/腿起点价)
            // ×100，腿起点价由全腿跌幅反推）；买入后继续跌（持续下跌）为正、停滞≈0、
            // 反弹为负。持仓锚缺失（buySignalAt/buyPriceBnb 缺或 ≤0）或 now<锚 → 两键
            // null——与 profit 族同款降级（锚缺失下止损腿不触发，硬止损 −30 仍兜底）；
            // 无下跌腿（fallLegSec null）→ null；上涨中（fallLegSec=0）→ 0 有证据零值
            fallLegSecAfterEntry: null,
            fallLegDepthPctAfterEntry: null,
            // T269 直线砸盘：当前下跌腿内任意 3 秒窗口的最大跌幅 %（腿级锁存；无下跌腿=null）
            fallLegMaxDrop3sPct: null,
            // T259b 空窗分界形状四键（2026-11-29 用户裁定「落 45s/75%/1.5×」）：
            // 腿内最大块间空窗秒/占腿时长%/空窗前段买额/后段买额（块<2 → 前两键
            // null fail-closed；前后买额 0 有证据零值）
            legMaxGapSec: null,
            legGapRatioPct: null,
            legPreGapBuyBnb: 0,
            legPostGapBuyBnb: 0,
            // 前/后买比 %（后段=0 → null fail-closed；条件比较不用乘法）
            legPrePostBuyRatioPct: null,
        };
        if (arr.length < 2 || sw.lastDir === null) {
            // 回调族=drawdown 写点累计（与 zigzag 无关）：点数不足时仍有证据零值
            out.launchPullbackN = state._trendPullbackN;
            out.launchMaxPullbackPct = state._trendMaxPullbackPct;
            return out;
        }
        // dir==0 未定向（detectSwings 单调序列无中间价时永不确认首摆点——纯涨/纯跌
        // 序列 lastDir 恒 0）：整体上涨（末价>首价）→ 视为早期上涨趋势，腿起点=序列
        // 最低点（首摆未确认前的谷）；整体不涨 → 全 null（无上涨证据）。
        const lastP = arr[arr.length - 1];
        // T277 买入后有效腿两键：持仓锚与「腿起点是否在买入后」的判定/换算（见 out 注释）。
        // 主仓锚取法 = positionFactors 同款（state._lastPositionKey）；buySignalAt 缺失回落
        // buyTime（重启恢复锚=恢复时刻近似，与 holdDuration 口径一致）
        const _pos = state._lastPositionKey ? state._positions.get(state._lastPositionKey) : null;
        const buyAt = _pos ? (_pos.buySignalAt ?? _pos.buyTime ?? null) : null;
        const buyPxBnb = (_pos && typeof _pos.buyPriceBnb === 'number' && Number.isFinite(_pos.buyPriceBnb) && _pos.buyPriceBnb > 0)
            ? _pos.buyPriceBnb : null;
        const applyFallAfterEntry = () => {
            if (out.fallLegSec == null || buyAt == null || typeof now !== 'number' || !Number.isFinite(now) || now < buyAt) return;
            const holdSec = Math.max(0, parseFloat(((now - buyAt) / 1000).toFixed(2)));
            // 腿起点在买入后 ⟺ fallLegSec ≤ holdSec（腿起点晚于买入 → 腿龄必 < 持有时长）；
            // 恰等边界（腿起点=买入 tick）两分支无缝衔接：旧腿臂的「买入时刻已存在跌幅」此时=全腿跌幅
            const isNewLeg = out.fallLegSec <= holdSec;
            out.fallLegSecAfterEntry = parseFloat(Math.min(out.fallLegSec, holdSec).toFixed(2));
            if (out.fallLegDepthPct != null && Number.isFinite(out.fallLegDepthPct)) {
                if (isNewLeg) {
                    out.fallLegDepthPctAfterEntry = out.fallLegDepthPct;
                } else if (buyPxBnb != null && out.fallLegDepthPct < 100 && lastP.price > 0) {
                    // 旧腿延续：腿起点价 = 现价 ÷ (1 − 全腿跌幅/100) 反推；深度 100%（现价=0）不可反推 → null 不冒充
                    const fallStartPrice = lastP.price / (1 - out.fallLegDepthPct / 100);
                    if (fallStartPrice > 0) {
                        const depthAtBuy = (1 - buyPxBnb / fallStartPrice) * 100;
                        out.fallLegDepthPctAfterEntry = parseFloat((out.fallLegDepthPct - depthAtBuy).toFixed(2));
                    }
                }
            }
        };
        let legStart = null;
        if (sw.lastDir === 1) {
            const lp = sw.points[sw.points.length - 1]; // 最近确认低点 {dt,price,kind}
            legStart = { ts: lp.dt, price: lp.price };
        } else if (sw.lastDir === 0) {
            if (!(lastP.price > arr[0].price)) {
                out.launchPullbackN = state._trendPullbackN;
                out.launchMaxPullbackPct = state._trendMaxPullbackPct;
                // T257 下跌趋势：整体下跌（末价<首价、未定向）→ 视为早期下跌趋势，
                // 腿起点=序列最高点（与整体上涨的 rise 早期分支镜像）
                let maxP = arr[0];
                for (const p of arr) if (p.price > maxP.price) maxP = p;
                out.fallLegSec = Math.max(0, parseFloat(((now - maxP.ts) / 1000).toFixed(2)));
                if (maxP.price > 0 && lastP.price < maxP.price) {
                    out.fallLegDepthPct = parseFloat(((1 - lastP.price / maxP.price) * 100).toFixed(2));
                }
                if (_need('fallLegMaxDrop3sPct')) {
                    out.fallLegMaxDrop3sPct = fallMaxDropWithin(maxP.ts); // T269：整体下跌的早期腿起点=序列最高点，同款口径
                }
                if (_need('fallLegSecAfterEntry') || _need('fallLegDepthPctAfterEntry')) {
                    applyFallAfterEntry(); // T277：早期下跌腿同样换算买入后有效腿两键
                }
                return out;
            }
            let minP = arr[0];
            for (const p of arr) if (p.price < minP.price) minP = p;
            legStart = minP;
        } else {
            // lastDir==-1：当前处于下跌腿 → riseLegSec=0 有证据零值（无进行中上涨）；
            // 回调族/切换计数照算（历史腿统计与当前方向无关）
            out.riseLegSec = 0;
        }
        // ①riseLegSec/②riseLegAmplPct/⑥riseLegStartVsFirstPct：当前上涨腿族
        if (legStart) {
            out.riseLegSec = Math.max(0, parseFloat(((now - legStart.ts) / 1000).toFixed(2)));
            if (legStart.price > 0) {
                out.riseLegAmplPct = parseFloat(((lastP.price / legStart.price - 1) * 100).toFixed(2));
                if (state._relFirstPriceBnb > 0) {
                    out.riseLegStartVsFirstPct = parseFloat(((legStart.price / state._relFirstPriceBnb - 1) * 100).toFixed(2));
                }
            }
            // ③riseConcentrationPct：腿内按 10s 桶分桶的最大桶涨幅占比（均匀性主键）
            if (_need('riseConcentrationPct') && out.riseLegAmplPct !== null && out.riseLegAmplPct >= TREND_CONC_MIN_LEG_RISE_PCT) {
                const legStartTs = legStart.ts;
                const lastTs = lastP.ts;
                let maxBucketRise = null;
                const W = TREND_CONC_BUCKET_SEC * 1000;
                const K = lastTs > legStartTs ? Math.ceil((lastTs - legStartTs) / W) : 0;
                // 桶 k = 半开区间 (legStartTs + k*W, legStartTs + (k+1)*W]；桶涨幅=
                // (桶末价/桶起价-1)×100，桶起价=该桶起点前的最近价（首桶回落 legStart 价）
                if (arr.length > 64 && K > 1) {
                    // 2026-12-17 回测提速：原实现每桶全扫一遍 arr（O(桶数×点数)，长腿
                    // 热票可达数万次/次 fire）→ 单趟按每点影响的桶区间收集最大下标价
                    // （「数组序最后一个 ts≤界的点」与旧直线扫描逐位等价）+ 逐桶前缀取 max 下标
                    const endIdx = new Int32Array(K).fill(-1);
                    const endPx = new Float64Array(K);
                    const baseIdx = new Int32Array(K).fill(-1);
                    const basePx = new Float64Array(K);
                    for (let i = 0; i < arr.length; i++) {
                        const p = arr[i];
                        const rel = p.ts - legStartTs;
                        let kBase = Math.ceil(rel / W);
                        if (kBase < 0) kBase = 0;
                        let kEnd = kBase - 1;
                        if (kEnd < 0) kEnd = 0;
                        if (kBase < K) { baseIdx[kBase] = i; basePx[kBase] = p.price; }
                        if (kEnd < K) { endIdx[kEnd] = i; endPx[kEnd] = p.price; }
                    }
                    let bI = -1, bP = 0, eI = -1, eP = 0;
                    for (let k = 0; k < K; k++) {
                        if (baseIdx[k] > bI) { bI = baseIdx[k]; bP = basePx[k]; }
                        if (endIdx[k] > eI) { eI = endIdx[k]; eP = endPx[k]; }
                        const base = bI >= 0 ? bP : legStart.price;
                        const end = eI >= 0 ? eP : null;
                        if (end === null) break;
                        if (base > 0) {
                            const rise = parseFloat(((end / base - 1) * 100).toFixed(2));
                            if (maxBucketRise === null || rise > maxBucketRise) maxBucketRise = rise;
                        }
                    }
                } else {
                    for (let k = 0; ; k++) {
                        const lo = legStartTs + k * TREND_CONC_BUCKET_SEC * 1000;
                        const hi = lo + TREND_CONC_BUCKET_SEC * 1000;
                        if (lastTs <= lo) break;
                        let base = legStart.price;
                        let end = null;
                        for (const p of arr) {
                            if (p.ts <= lo) base = p.price; // 链序取 ≤lo 最近价
                            if (p.ts <= hi) end = p.price;
                        }
                        if (end === null) break;
                        // 桶末端价取 ≤hi 的最近价（上面 end）；最后一桶半窗截断也照算
                        if (base > 0) {
                            const rise = parseFloat(((end / base - 1) * 100).toFixed(2));
                            if (maxBucketRise === null || rise > maxBucketRise) maxBucketRise = rise;
                        }
                        if (hi >= lastTs) break;
                    }
                }
                if (maxBucketRise !== null && out.riseLegAmplPct > 0) {
                    out.riseConcentrationPct = parseFloat((maxBucketRise / out.riseLegAmplPct * 100).toFixed(2));
                }
            }
            // ③'riseConcentrationEndPct（T290 涨幅聚焦度·终点切，2026-12-02 用户「用两种算法，一种从腿起点算，
            //    一种从腿终点算，两个结合着用，算法应该更加 solid 一些」）：与③同口径的镜像——桶从**链上末价点
            //    往回**切：桶 k=[末价点−(k+1)W, 末价点−kW)，越过腿起点的那一桶半窗截断（桶起价=腿起点时刻现价）；
            //    桶涨幅=(桶末现价/桶起现价−1)×100，现价=≤该时刻的最近一笔（与③「≤lo / ≤hi 最近价」同款）。
            //    ③的桶自腿起点起切：腿起点后先断流再一波流时，桶边界落在一波流中间把它切成两段（案源 김마니
            //    0xaea8666d…7777：低点后断流 33s、9.2s 内 8 笔买入拉完 +50.3%——③=77.83 <85 放行；终点切=100）
            //    ——读数随「断流时长 mod 10s」摆动；本键最后一个桶恒对齐末价点（≤10s 且贴着买点的一波流恒 100）。
            //    两键各是一个相位采样，取大仍不是全相位上的确界（一波流在腿中段时两边都可能切在中间）。
            //    锚=末价点 lastP.ts 而不是 now（评估延迟 / 断流走钟不改读数）；null/出值条件与③逐项相同。
            if (_need('riseConcentrationEndPct') && out.riseLegAmplPct !== null && out.riseLegAmplPct >= TREND_CONC_MIN_LEG_RISE_PCT) {
                const W = TREND_CONC_BUCKET_SEC * 1000;
                const lastTs = lastP.ts;
                // 节点时刻自末价点往回到腿起点（降序入列）：末价点、末价点−W、…、腿起点（末节点=截断桶的起点）
                const nodes = [];
                for (let t = lastTs; t > legStart.ts; t -= W) nodes.push(t);
                nodes.push(legStart.ts);
                const priceAtNode = (t) => {
                    let lo = 0, hi = arr.length - 1, ans = -1;
                    while (lo <= hi) {
                        const mid = (lo + hi) >> 1;
                        if (arr[mid].ts <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
                    }
                    return ans >= 0 ? arr[ans].price : null;
                };
                let maxBucketRise = null;
                for (let k = 0; k + 1 < nodes.length; k++) {
                    const end = priceAtNode(nodes[k]); // 桶终点（不含）时刻现价
                    const base = priceAtNode(nodes[k + 1]); // 桶起点（含）时刻现价
                    if (!(end > 0) || !(base > 0)) continue;
                    const rise = parseFloat(((end / base - 1) * 100).toFixed(2));
                    if (maxBucketRise === null || rise > maxBucketRise) maxBucketRise = rise;
                }
                if (maxBucketRise !== null && out.riseLegAmplPct > 0) {
                    out.riseConcentrationEndPct = parseFloat((maxBucketRise / out.riseLegAmplPct * 100).toFixed(2));
                }
            }
            // ⑦riseLegTailJumpSharePct（T289「涨幅不平衡」）：窗口=[末价点−3s, 末价点]（锚在链上末价点而不是
            //    now——评估延迟 / 断流走钟不改变读数；买入价=末价），取窗内最低价 m，占比=(末价−m)÷(末价−腿起点价)×100，
            //    夹 [0,100]。腿龄不足 3 秒 → 窗覆盖整条腿 → 100（整条腿的涨幅全在最后 3 秒内）。腿无涨幅=null。
            //    与 ③riseConcentrationPct 的区别：③量「整条腿是不是一个 10 秒桶拉起来的」，不分桶在腿头还是腿尾；
            //    ⑦专量涨幅压在**买入点前最后一跳**上的比例。
            if (_need('riseLegTailJumpSharePct') && lastP.price > legStart.price) {
                const winStart = lastP.ts - RISE_LEG_TAIL_WINDOW_MS;
                let minTail = Infinity;
                for (const p of arr) {
                    if (p.ts < winStart) continue;
                    if (p.ts > lastP.ts) break;
                    if (p.price > 0 && p.price < minTail) minTail = p.price;
                }
                if (minTail !== Infinity) {
                    out.riseLegTailJumpSharePct = parseFloat(Math.max(0, Math.min(100, (lastP.price - minTail) / (lastP.price - legStart.price) * 100)).toFixed(2));
                }
            }
        }
        // ── T257 下跌趋势两键（riseLeg 镜像；与上涨腿互斥同刻取一）──
        // lastDir==-1（下跌中）：腿起点=最近确认高点（sw.points 末点 kind='high'）；
        // lastDir==0（未定向）：整体下跌（末价<首价）→ 视为早期下跌趋势，腿起点=
        // 序列最高点；整体不跌 → 全 null（无下跌证据）——与 rise 的 dir==0 分支镜像。
        {
            let fallStart = null;
            if (sw.lastDir === -1) {
                const hp = sw.points[sw.points.length - 1];
                fallStart = { ts: hp.dt, price: hp.price };
            } else if (sw.lastDir === 1) {
                // lastDir==1：上涨腿中 → fallLegSec=0 有证据零值（无进行中下跌）
                out.fallLegSec = 0;
            }
            // lastDir==0：已在上方 dir==0 早退分支处理（整体下跌=早期下跌趋势有值；
            // 整体上涨=无下跌证据保持 null——与本块互斥不可达）
            if (fallStart) {
                out.fallLegSec = Math.max(0, parseFloat(((now - fallStart.ts) / 1000).toFixed(2)));
                if (fallStart.price > 0 && lastP.price < fallStart.price) {
                    out.fallLegDepthPct = parseFloat(((1 - lastP.price / fallStart.price) * 100).toFixed(2));
                }
                if (_need('fallLegMaxDrop3sPct')) {
                    out.fallLegMaxDrop3sPct = fallMaxDropWithin(fallStart.ts); // T269 直线砸盘（腿级锁存）
                }
                if (_need('fallLegSecAfterEntry') || _need('fallLegDepthPctAfterEntry')) {
                    applyFallAfterEntry(); // T277：买入后有效腿两键（见 out 注释——「新一轮下跌」全腿算、「旧腿延续」只算买入后新增）
                }
            } else if (out.fallLegSec === 0) {
                // lastDir==1 上涨中：fallLegSec=0（有证据零值）→ SecAfterEntry=min(0, hold)=0、DepthAfterEntry=null
                if (_need('fallLegSecAfterEntry') || _need('fallLegDepthPctAfterEntry')) applyFallAfterEntry();
            }
        }
        // surgeStartSec：最近拉升段起点距今秒数（2026-11-28 用户语义校准——「腿」=
        // 最近明显拉升段而非技术谷：-32° 案 32 分钟横盘后 11:00:25 放量突破=腿起点
        // （突破前 50s 静默=苏醒首笔）；中国龙案连续缓爬 38s=腿起点）。口径=从 fire
        // 往回找「最近苏醒首笔」（与前一笔 gap ≥30s 且至末价涨幅 ≥8%）与「苏醒前的
        // 最近阶段低点」（价 ≤ 其后所有点 ∧ 至末价涨幅 ≥8%），取更晚者——苏醒段内
        // 的低点让位给苏醒首笔（-32° 案 7.3923 次低点不抢 7.1755 苏醒首笔）。
        if (_need('surgeStartSec')) {
            const last = arr[arr.length - 1];
            // ①最近苏醒首笔
            let wakeTs = null;
            for (let i = 1; i < arr.length; i++) {
                const p = arr[i];
                const gap = p.ts - arr[i - 1].ts;
                if (gap >= 30000 && p.price > 0 && last.price > 0
                    && ((last.price / p.price - 1) * 100) >= 8) {
                    wakeTs = p.ts;
                }
            }
            // ②苏醒点之前的最近局部谷（倒扫维护后缀 min；只扫 wakeTs 之前）——
            // 「局部谷」=前一笔价更高（或序列首点）且价 ≤ 其后所有点（A2 案 106
            // 是阶段低点但非谷——其前 100 更低，不让位）
            let lowTs = null;
            const hiBound = wakeTs !== null ? wakeTs : last.ts;
            let afterMin = last.price;
            for (let i = arr.length - 2; i >= 0; i--) {
                const p = arr[i];
                if (p.ts >= hiBound) { if (p.price < afterMin) afterMin = p.price; continue; }
                const isValley = i === 0 || arr[i - 1].price > p.price;
                if (isValley && p.price <= afterMin && p.price > 0 && last.price > 0
                    && ((last.price / p.price - 1) * 100) >= 8) {
                    lowTs = p.ts;
                    break;
                }
                if (p.price < afterMin) afterMin = p.price;
            }
            const startTs = wakeTs !== null && (lowTs === null || wakeTs > lowTs) ? wakeTs : lowTs;
            if (startTs !== null) out.surgeStartSec = Math.max(0, parseFloat(((now - startTs) / 1000).toFixed(2)));
        }
        // ④launchPullbackN/⑤launchMaxPullbackPct：发出后回调族——**写点单调累计**
        // （drawdown 口径，见可靠价写点；不再从 legs 算——zigzag legs 依赖 600s
        // 保留窗，币安伙伴案 fire 前 11 小时的 4 段回调被裁剪致 0）。0=从无回调
        // （有证据零值）；点数 <2 时无可靠价证据=累计也必为 0（首点无峰可回撤）。
        out.launchPullbackN = state._trendPullbackN;
        out.launchMaxPullbackPct = state._trendMaxPullbackPct;
        // ⑦swingDirSwitchN：最近 300s 方向切换次数（明确性强化；0=单向明确）
        if (_need('swingDirSwitchN')) {
            let switchN = 0;
            for (const leg of sw.legs) {
                if (leg.fromDt >= now - TREND_SWITCH_WIN_SEC * 1000) switchN++;
            }
            out.swingDirSwitchN = switchN;
        }
        // ⑧tradedBlkConcPct：块版集中度（T249 用户裁定「集中度等指标的计算，也要
        //   基于这个新理念搞一下」——时间桶对活跃度不均的票失真：0x732b 案 9s
        //   +42.7% 时间版 conc=80.1 虚高，块口径下最大单块只占 25.7%）。口径=当前
        //   zigzag 腿（legStart 起）对应的块段内「单块涨幅 / 腿总涨幅」×100；块段
        //   首块前价=腿起点价；单块段=100（全部涨幅在一个块=真集中）；无腿
        //   （dir==-1 下跌腿）或无块段/腿涨幅≤0 = null（无证据不评）
        if (_need('tradedBlkConcPct') && legStart) {
            const blkChain = state._tradedBlockPrices;
            const seg = blkChain.filter(b => b.ts >= legStart.ts);
            if (seg.length >= 1 && out.riseLegAmplPct !== null && out.riseLegAmplPct > 0) {
                let maxBlkRise = null;
                let prev = legStart.price;
                for (const b of seg) {
                    if (prev > 0 && b.price > 0) {
                        const r = parseFloat(((b.price / prev - 1) * 100).toFixed(2));
                        if (maxBlkRise === null || r > maxBlkRise) maxBlkRise = r;
                    }
                    prev = b.price;
                }
                if (maxBlkRise !== null) {
                    out.tradedBlkConcPct = parseFloat((maxBlkRise / out.riseLegAmplPct * 100).toFixed(2));
                }
            }
        }
        // T259b 空窗分界形状四键（2026-11-29 用户三步裁定「落 45s/75%/1.5×」语义：
        //   前期上涨后停滞、后期微涨突破到买点——临近买点已无动量、涨幅主体在前期、
        //   盘面异常）：原料=_blockBuyAgg（全史块聚合 {t,bnbB}，无保留窗问题）。
        //   腿内块<2 → sec/ratio null（fail-closed 不触发）；前后买额 0 有证据零值。
        if ((_need('legMaxGapSec') || _need('legGapRatioPct') || _need('legPreGapBuyBnb')
             || _need('legPostGapBuyBnb') || _need('legPrePostBuyRatioPct')) && legStart) {
            const legStartTs = legStart.ts;
            const blkArr = [];
            for (const [, bb] of state._blockBuyAgg) {
                if (typeof bb.t === 'number' && bb.t >= legStartTs - 1 && bb.t <= now) {
                    blkArr.push({ t: bb.t, buyBnb: bb.bnbB || 0 });
                }
            }
            blkArr.sort((a, b) => a.t - b.t);
            if (blkArr.length >= 2) {
                let maxGap = 0, gapIdx = -1;
                for (let i = 1; i < blkArr.length; i++) {
                    const g = blkArr[i].t - blkArr[i - 1].t;
                    if (g > maxGap) { maxGap = g; gapIdx = i; }
                }
                const legDur = now - legStartTs;
                if (legDur > 0) {
                    out.legMaxGapSec = parseFloat((maxGap / 1000).toFixed(2));
                    out.legGapRatioPct = parseFloat((maxGap / legDur * 100).toFixed(2));
                    // gapIdx<1=最大间隔为 0（相邻块同时间戳）——无分界可言，前/后买额
                    // 保持缺省（0/0、比值 null）不越界
                    if (gapIdx >= 1) {
                        const gapStart = blkArr[gapIdx - 1].t;
                        let pre = 0, post = 0;
                        for (const b of blkArr) {
                            if (b.t <= gapStart) pre += b.buyBnb; else post += b.buyBnb;
                        }
                        out.legPreGapBuyBnb = parseFloat(pre.toFixed(4));
                        out.legPostGapBuyBnb = parseFloat(post.toFixed(4));
                        out.legPrePostBuyRatioPct = post > 0 ? parseFloat((pre / post * 100).toFixed(2)) : null;
                    }
                }
            }
        }
        return out;
    }

    /**
     * T249 有交易块窗涨幅族（2026-11-28 用户裁定「要看买点之前有交易的 10 个块增长
     * 情况……不能只看时间」+「集中度等指标的计算，也要基于这个新理念」）：时间窗
     * （chg5/10/30s）对冷票失真——0x5287 案 fire 前 30s 仅 3 笔买、chg30=+13.9 照过
     * 「撑不起上涨趋势」；块窗=按有交易的块计数，交易稀薄的票块数不足=null
     * fail-closed。三键 chg5/10/20 = 最近 5/10/20 个有交易块的区间涨幅（N 块区间
     * 需 N+1 个点；链尾=最后有交易块末价≈fire 价）；tradedBlkCount=全史有交易块数
     * （观察键）。纯读零副作用。
     */
    _tradedBlockChgFactors(state) {
        const chain = state._tradedBlockPrices;
        const out = {
            tradedBlkChg5Pct: null,
            tradedBlkChg10Pct: null,
            tradedBlkChg20Pct: null,
            tradedBlkCount: state._tradedBlockCount,
        };
        if (!chain.length) return out;
        const last = chain[chain.length - 1].price;
        const chgOf = (N) => {
            if (chain.length < N + 1) return null;
            const base = chain[chain.length - 1 - N].price;
            if (!(base > 0) || !(last > 0)) return null;
            return parseFloat(((last / base - 1) * 100).toFixed(2));
        };
        out.tradedBlkChg5Pct = chgOf(5);
        out.tradedBlkChg10Pct = chgOf(10);
        out.tradedBlkChg20Pct = chgOf(20);
        return out;
    }

    /**
     * 净买窗三键（T77 2026-10-27 MUSK2028 案立 10s 时间窗；T87 2026-10-28 换轨「最近
     * N 笔」短窗=netBuyWinTrades 20——慢热票 10s 内常无行情，时间窗 null fail-closed
     * 恰好掐掉目标形状；T88 2026-10-28 全史键 tradesNetBuyRatio 断代换长窗
     * netBuyWinLongTrades 100——用户裁定「全量买卖比没必要，检测一个趋势」，全史被
     * 前期砸盘卖量永久拖低（MUSK2028 砸盘后真恢复票全史 467s 才过线=买局部顶）。
     *   公式同款（Σ买−Σ卖）÷Σ买×100 保留 2 位：ShortWin 取到达序环尾 20 笔、
     *   LongWin 取环尾 100 笔（factorParams 可覆盖）；环空 = null（缺证据
     *   fail-closed，`>= 40` 恒 false）——尾窗全卖 wb=0 = -100 有证据零值（T87 后
     *   三键 null 语义统一）；ShortWinBnb=短窗买量观察键（进场证据量审计，刻意
     *   不进条件串）。M>n 时长窗=全史值（中小票 bit 一致=换轨最小干预）。
     *   复用 _activityEvents 事件环（求和交换律 → defer 乱序回推无害；尾 N 笔按
     *   到达序=GMGN 路由行回推 1-3s 落环尾，竞速缝隙与 famous/act* 同款已知形状）。
     *   与时间无关——读点不消费 now（T87 换轨后零周期判定，天然免 Date.now）。
     */
    _netBuyWinFactors(state) {
        const evts = state._activityEvents;
        if (!evts.length) {
            return { tradesNetBuyRatioShortWin: null, tradesNetBuyShortWinBnb: 0, tradesNetBuyRatioLongWin: null };
        }
        let wb = 0, sellBnb = 0;
        for (let j = Math.max(0, evts.length - this._fp.netBuyWinTrades); j < evts.length; j++) {
            if (evts[j].buy) wb += evts[j].bnb; else sellBnb += evts[j].bnb;
        }
        let lb = 0, lsell = 0;
        for (let j = Math.max(0, evts.length - this._fp.netBuyWinLongTrades); j < evts.length; j++) {
            if (evts[j].buy) lb += evts[j].bnb; else lsell += evts[j].bnb;
        }
        return {
            tradesNetBuyShortWinBnb: +wb.toFixed(4),
            tradesNetBuyRatioShortWin: wb > 0
                ? parseFloat(((wb - sellBnb) / wb * 100).toFixed(2))
                : -100,
            tradesNetBuyRatioLongWin: lb > 0
                ? parseFloat(((lb - lsell) / lb * 100).toFixed(2))
                : -100,
        };
    }

    /**
     * T388 块窗净额失衡度 blkNetBuyRatioPct：最近 netBuyWinBlocks（默认 20 ≈ 9s）个块号内
     * (Σ买BNB − Σ卖BNB) ÷ (Σ买BNB + Σ卖BNB) × 100，∈[-100,100]；0=买卖均衡，<0=卖额>买额（净卖压）。
     * 窗口 = 块号 ∈ (_blkFlowMax − N, _blkFlowMax]（空块占时间、含 fire 块）；原料 state._blkFlow
     * （与 _activityEvents 同写点：喂 FA 的非尘 tick，无 priceReliable/chainLate 过滤；块内买卖
     * 累加序无关 → defer 乱序回推收敛）；窗内无成交或尚无块号证据 → null（缺证据 fail-open）。
     * 纯读零副作用、不消费 now（与笔数窗旧键 tradesNetBuyRatioLongWin 并存、旧键语义不动）。
     */
    _blkNetBuyRatioPct(state) {
        const map = state._blkFlow;
        if (!map || map.size === 0) return null;
        const maxBn = state._blkFlowMax;
        if (!(maxBn >= 0)) return null;
        const N = this._fp.netBuyWinBlocks;
        const lo = maxBn - N;
        let b = 0, s = 0;
        for (const [bn, v] of map) {
            if (bn > lo && bn <= maxBn) { b += v.b; s += v.s; }
        }
        const tot = b + s;
        if (!(tot > 0)) return null;
        return parseFloat(((b - s) / tot * 100).toFixed(2));
    }

    // _earlyWindowAdvance（出窗冻结）与 _earlyTradesFactors（10 键派生）已随 T71
    // 2026-10-26 删除——冻结窗族整族退役（慢热票失真，消费键换 trades* 实时对；
    // 消费口径历史见台账 C84 立案/T71 退役）

    /**
     * 同 block 首买簇 6 键（2026-10-16 BITCAT 案捆绑检测）：
     *   bundleClusterSize       —— 窗内最大「同 block 首买簇」钱包数（空窗 0 有证据零值）
     *   bundleClusterSharePct   —— 该簇合计 BNB ÷ 窗内总买入 BNB ×100（分母含非首买买盘，
     *                              扫 _activityEvents；BITCAT 真簇 52.5 vs 散户簇 11.9）
     *   bundleClusterAmountRatio —— 簇内 max/min 首买金额比（等额≈1；观察键不进门——
     *                              用户裁定等额非捆绑必要条件；size<2 或 min≤0 → 0）
     *   bundleClusterEvenGap    —— 簇内 log_index 排序后差分等间隔 0/1（观察键；li 缺失 → 0）
     *   bundleClusterSameTrader —— 簇内模态 trader_address 占比 ×100（BITCAT 5 行全
     *                              GMGN 聚合路由=100；tx 级同 calldata 的 tick 层代理）
     *   maxBlockBuyCircPct      —— 全史最大单 block 的**买家钱包当前净持仓合计** ÷ 读取
     *                              时刻累计流通 ×100（流通=_circTokens Σ买−Σ卖；用户裁定
     *                              新增——修正 pre-check 侧 maxBlockBuyRatio 除总供应 1e9
     *                              被稀释的硬伤；分母含该 block 及其后已喂买入，读取时刻
     *                              口径 defer 乱序收敛；流通≤0 → 0）
     *                              **2026-10-20 口径断代（乌龟案用户裁定）**：分子由「10s
     *                              滚动窗内最大」改为「全史最大」（_maxBlockBuyTokens，
     *                              单调不减）。滚动版在大块滑出窗后立即归零、只能当冷却；
     *                              全史版把「出生期出现过过大单块」作为票的固有属性保留
     *                              （乌龟同块 4 钱包 7.70e7 token：滚动版 +18s 归零，全史版
     *                              持续可见）。本键历史快照/扫描值与新口径不可比。
     *                              **★二次口径修正（同日，가나디 0xa270…7777 120.5% 案）**：
     *                              分子 = 该块买家集合**当前**净持仓（_maxBuyBlockWallets ×
     *                              _walletNetTokens），不再用块毛买入量——毛买入单调不减而
     *                              卖出压缩分母，会出现「买 127.5M 后全卖光仍显 120.5%」的
     *                              虚高（该钱包 7 秒清仓后不该再算控盘）。改为当前持仓后：
     *                              买家清仓 → 分子归 0；分子分母都随持仓/流通变化。
     *                              （块规模判定仍用 _maxBlockBuyTokens——哪个块「最大」）
     *                              本键历史快照/扫描值与新口径不可比。
     *   bundleClusterHoldCircPct —— 全史 max over 块(该块买家集合**当前正净持仓**合计) ÷
     *                              读取时刻累计流通 ×100（2026-10-25 两口径 A/B 对比用户
     *                              裁定：替换 bundleClusterSharePct 的门位——流量口径拦
     *                              「10s 内簇主导买盘」误伤快进快出交易簇，存量口径拦
     *                              「簇真持仓≥阈值」）。与 maxBlockBuyCircPct 同分子分母
     *                              口径，唯一区别=选块标准：本键按当前净持仓合计最大选块
     *                              （恒 ≥ maxBlockBuyCircPct——后者只扫毛买入最大块）；
     *                              买后清仓的簇本键回落（交易簇放行），真囤簇持续可见
     *                              （对真囤簇更晚放=已知盲区，用户裁定接受）。原料
     *                              _blockBuyWalletsAll 全史不裁（不进 prune）；无买入块/
     *                              流通≤0 → 0（有证据零值非 null）。
     * 簇选取（2026-10-16 FLY 案用户裁定改金额优先）：簇 BNB 金额最大者优先，并列取
     * size 大者、再取 blk 小者（确定性）。旧「size 优先」漏等额镜像对——FLY 案
     * 0xbf00+0xd6ab395c 同 block 等额 0.3705×2=0.741 BNB（占窗内买盘 60%）输给
     * size=4 散户簇 0.271 BNB 只显 22%；金额优先下单巨鲸（size=1 大额簇）与多钱包
     * 团伙簇（size≥2）统一为「买盘集中度」一个语义。★历史断代：share/size 键值
     * 与旧口径不可比（v19 起门用新口径）。
     * 纯函数读取：无 latch/无副作用 → 与 backtest.tickBuildSkip 天然无互斥（写点在
     * _applyWalletAggregation 每 tick 照跑，build 跳过的只是本读点，重建时数据完整）。
     * defer 乱序免疫：窗内事件按钱包去重保最早（ts→blk→li 链序真值），min 替换可能在
     * 环里留同钱包双事件，去重是唯一序无关解。★防前视红线：禁 Date.now——now 由
     * buildFactorMap(state, asOf) 传入。空/空窗全 0（有证据零值非 null）。
     */

    /**
     * T236 缓慢发育点位捆绑平均交易额（2026-11-24 用户提案「前期币没涨过，慢速的
     * 相对大额交易」三刀之第三刀）：300s 窗（slowDevAvgWinMs）内 Σ买入 BNB ÷ 捆绑
     * 有效实体数。捆绑口径=同 block+金额 2% 带宽+≥2 钱包并为一个实体（D3.53 精确
     * 等额簇同参数：0.0001 BNB 舍入格 + 2% 邻格合并；<0.001 BNB 尘买不进簇检测但
     * 算独立实体）。分子=窗内全部买行 Σbnb（含复购）；分母=去重钱包数 − 簇成员
     * 钱包 + 簇数（下限 1）。
     * 纯函数读取（_bundleClusterFactors 同款约束）：defer 乱序免疫=环内按钱包去重保
     * 链序最早（ts→blk→li）；防前视=now 由 buildFactorMap(state, asOf) 传入；空窗
     * avg=0（有证据零值非 null——≥0.13 门恒 false 天然不命中）。
     * @returns {{winBuyBnb:number, nBuyers:number, bundleEntities:number, effBuyers:number}}
     */
    _bundledAvgTradeFactors(state, now) {
        const cutoff = now - this._fp.slowDevAvgWinMs;
        const perWallet = new Map();
        for (const e of state._slowDevBuyRing) {
            if (e.ts < cutoff) continue;
            const prev = perWallet.get(e.w);
            const earlier = prev === undefined
                || e.ts < prev.ts
                || (e.ts === prev.ts && e.blk !== null && prev.blk !== null
                    && (e.blk < prev.blk || (e.blk === prev.blk
                        && e.li !== null && prev.li !== null && e.li < prev.li)));
            if (earlier) perWallet.set(e.w, e);
        }
        // 分子=窗内全部买行（含复购；defer 乱序序无关求和）
        let winBuyBnb = 0;
        for (const e of state._slowDevBuyRing) {
            if (e.ts >= cutoff) winBuyBnb += e.bnb;
        }
        // 同块等额合并（D3.53 口径：0.0001 舍入 + 2% 邻格合并，≥2 钱包=簇）
        const byBlock = new Map();
        for (const e of perWallet.values()) {
            if (e.blk === null || e.bnb < 0.001) continue;
            if (!byBlock.has(e.blk)) byBlock.set(e.blk, []);
            byBlock.get(e.blk).push(e);
        }
        let bundleEntities = 0;
        const bundleWallets = new Set();
        for (const [, arr] of byBlock) {
            const groups = new Map();
            for (const x of arr) {
                const k = Math.round(x.bnb * 10000);
                if (!groups.has(k)) groups.set(k, []);
                groups.get(k).push(x);
            }
            const gkeys = [...groups.keys()].sort((a, b) => a - b);
            const merged = [];
            for (const k of gkeys) {
                const hit = merged.find(m => Math.abs(m.k - k) / Math.max(m.k, k) <= 0.02);
                if (hit) hit.rows.push(...groups.get(k));
                else merged.push({ k, rows: [...groups.get(k)] });
            }
            for (const m of merged) {
                if (m.rows.length >= 2) {
                    bundleEntities++;
                    for (const x of m.rows) bundleWallets.add(x.w);
                }
            }
        }
        const nBuyers = perWallet.size;
        const effBuyers = Math.max(nBuyers - bundleWallets.size + bundleEntities, 1);
        return { winBuyBnb, nBuyers, bundleEntities, effBuyers };
    }

    _bundleClusterFactors(state, now, circDen, out) {
        const cutoff = now - this._fp.bundleWinMs;
        // 窗内首买事件 → 按钱包去重（保链序最早）
        const perWallet = new Map();
        for (const e of state._bundleEvents) {
            if (e.ts < cutoff) continue;
            const prev = perWallet.get(e.w);
            const earlier = prev === undefined
                || e.ts < prev.ts
                || (e.ts === prev.ts && e.blk !== null && prev.blk !== null
                    && (e.blk < prev.blk || (e.blk === prev.blk
                        && e.li !== null && prev.li !== null && e.li < prev.li)));
            if (earlier) perWallet.set(e.w, e);
        }
        // 按 block 聚簇（blk 缺失行无法聚簇——不造兜底）
        const byBlock = new Map();
        for (const e of perWallet.values()) {
            if (e.blk === null) continue;
            let c = byBlock.get(e.blk);
            if (!c) { c = { bnb: 0, rows: [] }; byBlock.set(e.blk, c); }
            c.bnb += e.bnb;
            c.rows.push(e);
        }
        let best = null;
        for (const [blk, c] of byBlock) {
            if (best === null
                || c.bnb > best.c.bnb
                || (c.bnb === best.c.bnb
                    && (c.rows.length > best.c.rows.length
                        || (c.rows.length === best.c.rows.length && blk < best.blk)))) {
                best = { blk, c };
            }
        }
        // sharePct 分母：窗内总买入 BNB（含非首买买盘与 null wallet 行；扫 act* 事件环）
        let winBuyBnb = 0;
        for (const e of state._activityEvents) {
            if (e.ts >= cutoff && e.buy) winBuyBnb += e.bnb;
        }
        const rows = best ? best.c.rows : [];
        const size = rows.length;
        const sharePct = best && winBuyBnb > 0 ? best.c.bnb / winBuyBnb * 100 : 0;
        // 金额比 max/min（size<2 或 min≤0 → 0 无证据零值）
        let amountRatio = 0;
        if (size >= 2) {
            let mn = Infinity, mx = 0;
            for (const r of rows) { if (r.bnb < mn) mn = r.bnb; if (r.bnb > mx) mx = r.bnb; }
            if (mn > 0) amountRatio = mx / mn;
        }
        // log_index 等间隔（排序在读取时做，defer 乱序免疫；任一 li 缺失 → 0）
        let evenGap = 0;
        if (size >= 2) {
            const lis = rows.map(r => r.li);
            if (lis.every(v => v !== null)) {
                lis.sort((a, b) => a - b);
                evenGap = 1;
                for (let i = 2; i < lis.length; i++) {
                    if (lis[i] - lis[i - 1] !== lis[1] - lis[0]) { evenGap = 0; break; }
                }
            }
        }
        // 模态 trader 占比（trader 全 null 时模态计数=行数 → 100；wallet 口径与 trader 层
        // 刻意并存：sameTrader 观察的是「同一执行路由」，null trader 视为同一未知执行者）
        let sameTrader = 0;
        if (size >= 1) {
            const cnt = new Map();
            for (const r of rows) cnt.set(r.trader, (cnt.get(r.trader) || 0) + 1);
            let mode = 0;
            for (const v of cnt.values()) if (v > mode) mode = v;
            sameTrader = mode / size * 100;
        }
        // 单 block 吞噬率：全史最大 block 的**买家钱包当前净持仓合计** ÷ 读取时刻累计流通
        // （2026-10-20 乌龟案用户裁定：由「10s 滚动窗最大」改为「全史最大」——滚动版在
        //  大块滑出窗后立即归零，只能当冷却用；全史版把「出生期出现过过大单块」作为票的
        //  固有属性保留。同日二次修正（가나디 120.5% 案）：分子由块毛买入量改为该块买家
        //  的**当前持仓**——毛买入单调不减、卖出压缩分母会虚高；买家清仓后分子归 0。
        //  口径断代：本键值不可与 2026-10-20 前的快照/扫描结果直接比较）
        let maxBlkHold = 0;
        if (state._maxBuyBlockWallets) {
            for (const w of state._maxBuyBlockWallets) {
                const v = state._walletNetTokens.get(w);
                if (v > 0) maxBlkHold += v;
            }
        }
        const circPct = maxBlkHold > 0 && circDen > 0 ? maxBlkHold / circDen * 100 : 0;
        // bundleClusterHoldCircPct（2026-10-25 A/B 对比用户裁定替换流量口径门位）：全史 max
        // over 块(该块买家集合当前正净持仓合计) ÷ 累计流通 ×100。纯函数读取同上——原料
        // _blockBuyWalletsAll（全史不裁）× _walletNetTokens（当前净持仓），任一序收敛；
        // 数学恒 ≥ maxBlockBuyCircPct（后者只扫毛买入最大块，前者扫全部块取 max）
        // top2BundleClusterHoldCircPct（同日 AIFLY 0x0bae…7777 案用户裁定新增第二道门）：
        // 持仓口径最大两块买家集合【并集去重】当前正净持仓合计 ÷ 流通 ×100——同一钱包
        // 在两块复买只计一份筹码（相加口径对重叠钱包双计，可虚超 100%）；不足两块时
        // 并集退化为单块集 = top1 值。tie 任取其二（Map 插入序确定性，边缘形状阈值不敏感）
        // top3BundleClusterHoldCircPct（2026-10-26 同族第三块观察键）：最大三块并集
        // 去重；不足三块退化=top2；恒 ≥ top2 ≥ top1（并集域单调扩）
        let maxAllBlkHold = 0, _top2Sum = -1, _top3Sum = -1;
        let _top1Ws = null, _top2Ws = null, _top3Ws = null;
        for (const _ws of state._blockBuyWalletsAll.values()) {
            let _s = 0;
            for (const _w of _ws) {
                const _v = state._walletNetTokens.get(_w);
                if (_v > 0) _s += _v;
            }
            if (_s > maxAllBlkHold) {
                _top3Sum = _top2Sum; _top3Ws = _top2Ws;
                _top2Sum = maxAllBlkHold; _top2Ws = _top1Ws;
                maxAllBlkHold = _s; _top1Ws = _ws;
            } else if (_top1Ws !== null && _s > _top2Sum) {
                _top3Sum = _top2Sum; _top3Ws = _top2Ws;
                _top2Sum = _s; _top2Ws = _ws;
            } else if (_top1Ws !== null && _s > _top3Sum) {
                _top3Sum = _s; _top3Ws = _ws;
            }
        }
        const holdCircPct = maxAllBlkHold > 0 && circDen > 0
            ? maxAllBlkHold / circDen * 100 : 0;
        let top2UnionHold = maxAllBlkHold;
        if (_top2Ws) {
            for (const _w of _top2Ws) {
                if (_top1Ws.has(_w)) continue;
                const _v = state._walletNetTokens.get(_w);
                if (_v > 0) top2UnionHold += _v;
            }
        }
        let top3UnionHold = top2UnionHold;
        if (_top3Ws) {
            for (const _w of _top3Ws) {
                // 事故修复（2026-10-26 v39 崩溃案）：恰两块票第二块持仓和=0（买家全清仓）时，
                // 级联第三分支 `_s(0) > _top3Sum(-1)` 恒真——零和块抢占 _top3Ws 而 _top2Ws 仍为
                // null（T68 现场堆栈 2400:48 null has 崩进程×2：v38@3914763/v39 首启 TickDebouncer
                // 无 catch 直接 uncaught）。null 安全守卫零语义变化：零和块买家净持仓非正，
                // `_v > 0` 守卫下占哪个槽并集分子贡献都是 0
                if (_top1Ws.has(_w) || (_top2Ws !== null && _top2Ws.has(_w))) continue;
                const _v = state._walletNetTokens.get(_w);
                if (_v > 0) top3UnionHold += _v;
            }
        }
        const top2HoldPct = top2UnionHold > 0 && circDen > 0
            ? top2UnionHold / circDen * 100 : 0;
        const top3HoldPct = top3UnionHold > 0 && circDen > 0
            ? top3UnionHold / circDen * 100 : 0;
        // 等额买簇三键（T74 2026-10-26 0x8c4a…7777 对倒案，纯观察不进条件串——阈值须
        // 票池分布裁定）：bundle 门按块/时间聚合，对「每块 2-3 钱包、跨 5 块 5 档金额」
        // 的分批形状结构性稀释（案发 fire 时 holdCircPct=32.4/top2=52.1/top3=69.7 全部
        // 擦线放行、sybil 名单只盖 8/30 新钱包 → 23.4），等额指纹一把聚合 81.6%。
        // 合格桶 = size≥3 金额桶（<3 钱包等额 = 常见巧合，launch 等额臂同款裁定）；
        // 分子 = 合格桶钱包【并集去重】当前正净持仓合计（复买跨桶只计一份筹码——
        // 与 top2/top3 并集口径同族）；分母 = _circTokens；证据在买入当刻可见，
        // 不受「延迟卖出」节奏化掩护（两栖判据软肋本案实证：fire 时仅 39%）。
        // 0 = 无合格桶 / 流通≤0（有证据零值非 null）
        let _evenUnion = null;
        let _evenGroups = 0;
        for (const _ws of state._evenBuyBuckets.values()) {
            if (_ws.size < 3) continue;
            _evenGroups++;
            if (!_evenUnion) _evenUnion = new Set();
            for (const _w of _ws) _evenUnion.add(_w);
        }
        let _evenHold = 0;
        if (_evenUnion) {
            for (const _w of _evenUnion) {
                const _v = state._walletNetTokens.get(_w);
                if (_v > 0) _evenHold += _v;
            }
        }
        const evenClusterHoldCircPct = _evenHold > 0 && circDen > 0
            ? _evenHold / circDen * 100 : 0;
        // 可选簇明细（扫描脚本对拍 B 用：簇钱包名单 → GMGN bundler 地址库 precision/recall）；
        // 引擎路径不传 out，零变化
        if (out) {
            out.blk = best ? best.blk : null;
            out.wallets = rows.map(r => r.w);
            out.windowBuyBnb = winBuyBnb;
            out.circTokens = state._circTokens;
            out.maxBlockBuyTokens = state._maxBlockBuyTokens;   // 块规模（判定用毛买入）
            out.maxBlockBuyBlk = state._maxBlockBuyBlk;
            out.maxBlockBuyHoldTokens = maxBlkHold;             // 因子分子（买家当前净持仓）
            out.maxAllBlockHoldTokens = maxAllBlkHold;          // 存量口径因子分子（全块 max）
            out.top2UnionHoldTokens = top2UnionHold;            // top2 门分子（最大两块并集去重）
            out.top3UnionHoldTokens = top3UnionHold;            // top3 观察键分子（最大三块并集去重）
            out.evenUnionHoldTokens = _evenHold;                // 等额簇分子（合格桶并集去重正净持仓）
        }
        return {
            bundleClusterSize: size,
            bundleClusterSharePct: Math.round(sharePct * 10) / 10,
            bundleClusterAmountRatio: amountRatio,
            bundleClusterEvenGap: evenGap,
            bundleClusterSameTrader: Math.round(sameTrader * 10) / 10,
            maxBlockBuyCircPct: Math.round(circPct * 10) / 10,
            bundleClusterHoldCircPct: Math.round(holdCircPct * 10) / 10,
            top2BundleClusterHoldCircPct: Math.round(top2HoldPct * 10) / 10,
            top3BundleClusterHoldCircPct: Math.round(top3HoldPct * 10) / 10,
            evenClusterHoldCircPct: Math.round(evenClusterHoldCircPct * 10) / 10,
            evenClusterWallets: _evenUnion ? _evenUnion.size : 0,
            evenClusterGroups: _evenGroups,
        };
    }

    /**
     * launch* 出生窗推进（仅 wallet 层调用——原料全在 wallet 段）：
     * 首个 ts−firstTickAt > launchBundleWinMs 的行触发一次冻结（幂等——后到调用者见
     * _launchWindowClosed 直接返回），按当前状态算出六键快照存 _launchFrozen；触发行自身
     * 不入窗（early 同构）。★防前视红线：ts 由 tick 传入，禁 Date.now。
     */
    _launchWindowAdvance(state, ts) {
        if (state._launchWindowClosed) return;
        if (ts - state.firstTickAt <= this._fp.launchBundleWinMs) return;
        state._launchWindowClosed = true;
        state._launchFrozen = this._launchBundleFactors(state);
    }

    /**
     * launch* 出生锚定捆绑簇 6 键（2026-10-17 Agentum 案方向 C，用户裁定；T141 2026-11-15
     * 增首两波两键）：
     *   launchBundleClusterSize     —— 出生窗（firstTickAt+launchBundleWinMs）内最大
     *                                  「同 block 首买簇」钱包数（10s 滑窗的出生期结构版）
     *   launchBundleClusterSharePct —— 该簇 BNB ÷ 出生窗总买入 BNB ×100（分母含非首买/
     *                                  null wallet 行，与现行 bundleClusterSharePct 分母
     *                                  同语义；Agentum 现场复算：簇 A 0.7239/2.5283=28.6）
     *   launchEqualClusterWallets   —— 出生窗内最大「等额首买簇」钱包数（★跨块——把同块
     *                                  放宽到出生窗短窗，拦时序洗白；相邻相对差<1e-5 链式
     *                                  聚簇，尘埃门 earlyUniformDustBnb 以下不参与；<3 → 0：
     *                                  2 钱包等额常见巧合且 FLY 形状由现行 10s 臂管）
     *   launchEqualClusterBnb       —— 该等额簇合计 BNB（观察键；wallets<3 → 0）
     *   launchFirstBlockWallets     —— 首块（firstBlockNumber，首 tick 所在块 write-once）
     *                                  首买钱包数 f0（T141 首两波臂：狙击小队先头在首块）
     *   launchFirstWaveWallets      —— f0 + 首块后 ≤2s（块首行时间差，LAUNCH_FIRST_WAVE_MS）
     *                                  **内全部块**（buy/sell 都算活跃）的首买钱包数
     *                                  ——「狙击小队先头在首块+同波续单在后续块」合并计数；
     *                                  首买语义跨块天然去重。两键均纯事实计数（不内建 f0≥2
     *                                  提纯——门串组合表达），空窗/锚缺失全 0 有证据零值。
     *   launchSellBundleClusterSize —— 出生窗内最大「同块卖出簇」钱包数（T177 2026-11-18
     *                                  0x6510…7777 案用户立法：≥10 捆绑无论买入砸盘都不买）
     *                                  ——砸盘侧捆绑指纹，买入侧首买簇键漏「分批建仓后同块
     *                                  合砸」形状由本键独立接住；尘线=每钱包出生窗累计卖出
     *                                  ≥ holderDustBnb（T162 买入尘线同线，显式 0=raw 人头）；
     *                                  null wallet 行不入簇（解析缺失 router 归一少计宁漏）。
     *                                  T150（2026-11-16 用户立法「抛压理念」）：①f0/wave/
     *                                  clu 三键计数剔小额参与钱包（★T162 2026-11-17 用户
     *                                  修正措辞与方向：本意「前期的小额**买入**不要计在
     *                                  钱包里头」——买入额 < holderDustBnb 尘线的钱包不计；
     *                                  净持仓口径否证：小队清仓=抛压已砸给接盘方、盘面
     *                                  已坏，恰是需要冷却的信号而非放行理由，已清仓照计）；
     *                                  ②波窗从「第一个有交易块」扩为 2s 内全部块（0x6e3a 案
     *                                  0.0385×3 三连买在第二块漏计）；③clu 选优 BNB→钱包数
     *                                  （0.594 鲸单劫持退化案）。等额簇两键不滤（金额指纹
     *                                  纯观察语义）。
     * 与现行 bundle* 6 键双臂并存：10s 滑窗管「当下对敲」（FLY 形状），launch* 管「出生期
     * 捆绑指纹」（Konasu/鲸元卷同块等额、Agentum 0.1485×3 跨块等额——迟至 fire 时刻簇
     * 已完成即可见；fire 早于簇完成的快枪形状（Agentum fire+61s 第三笔+70s 才到）天然
     * 拦不住，非本族目标）。出窗后恒返回 _launchFrozen 冻结快照（断流票读现值=终值）。
     * 纯读取无副作用（tickBuildSkip 无互斥）；首买 map 覆盖式 min 替换 → defer 乱序收敛。
     * ★防前视红线：禁 Date.now（本方法无时参依赖——全部累计态，冻结由 write 侧 ts 推进）。
     * 空/空窗全 0（有证据零值非 null）。
     */
    _launchBundleFactors(state) {
        if (state._launchFrozen) return state._launchFrozen;
        const rows = [...state._launchFirstBuys.values()];
        // T162 买入额过滤（2026-11-17 用户修正 T150：「小额持仓」措辞应为「小额买入」——
        // 前期小额买入的钱包不计入 f0/wave/clu 计数；净持仓口径否证撤销：小队清仓=抛压
        // 已经砸给接盘方、盘子已经往坏了走——恰是需要冷却的信号而非放行理由（0x1dc9 案：
        // 首块 3 钱包 5~19s 全出货，净持仓过滤 f0 崩 0 放行 −0.023）。尘线=holderDustBnb
        // （BNB 域直接可比，显式 0=关=raw 人头计数）；判据=出生窗累计买入 _launchWalletBuys
        // （T151 同源累计口径——分单小额拆买不漏计）。**不随卖出回落**（清仓照计=冷却语义）。
        // 等额簇两键刻意**不滤**（0.0385×3 出货后金额指纹仍在——纯观察键，出生期取证语义）。
        const buyDust = this._fp.holderDustBnb || 0;
        const sized = buyDust > 0
            ? rows.filter(e => (state._launchWalletBuys.get(e.w) || 0) >= buyDust)
            : rows;
        // T151 大户合计买入（累计口径：出生窗每钱包累计 ≥0.19B 者合计其全部累计买入——
        // 与预扫验证口径一致；首买 only 口径漏分单小队（天仔 0.75→1.34 过线案））。
        // T169（2026-11-17 用户裁定 0.2→0.19）：0.19~0.2 视同 0.2 级——BP19 大户参与
        // 同惯例（贴线单 0.1973 案 0x6fc2…7777：0.2 线下漏计致合计 0.86<1 推迟门放行）。
        // T172（2026-11-18 用户提案 bt-v143 案 0x683165bf…7777）：同块等额首买=同一
        // 实体分仓 → 视为单用户买入——首买同 block ∧ 金额四位归一全等
        // （Math.round(b*1e4)/1e4，_evenBuyBuckets 同款浮点安全口径；案源
        // 0.13582946/0.13580056 相对差 2e-4 不满足旧 eq 簇 1e-5 链式判据但四位全等）
        // ∧ ≥ earlyUniformDustBnb 的 ≥2 钱包组，组内 _launchWalletBuys 累计合并为
        // 一个「用户」过 0.19 线计入（组内钱包不再单独计，防重复；组指纹=首买行、
        // 金额=全量累计，T151 分单不漏语义保留）。案源现场：三笔大户 0.8460 +
        // 等额对合并 0.2716 = 1.1177 ≥1 推迟门由放行翻推迟（原口径 2×0.1358 均
        // 在 0.19 线下漏计 → 0.846<1 放行 21s 买入 40s 断流止损）。
        const eqGroups = new Map(); // `${blk}|${四位金额}` -> [w,…]（首买指纹分组）
        const grouped = new Set();
        const dust = this._fp.earlyUniformDustBnb; // （原等额簇段声明上移——T172 段先用）
        for (const e of rows) {
            if (e.blk === null || e.bnb < dust) continue;
            const k = e.blk + '|' + (Math.round(e.bnb * 1e4) / 1e4);
            let arr = eqGroups.get(k);
            if (!arr) { arr = []; eqGroups.set(k, arr); }
            arr.push(e.w);
        }
        for (const arr of eqGroups.values()) {
            if (arr.length >= 2) for (const w of arr) grouped.add(w);
        }
        let bigBuySum = 0;
        for (const [w, v] of state._launchWalletBuys) {
            if (grouped.has(w)) continue;
            if (v >= 0.19) bigBuySum += v;
        }
        for (const arr of eqGroups.values()) {
            if (arr.length < 2) continue;
            let merged = 0;
            for (const w of arr) merged += state._launchWalletBuys.get(w) || 0;
            if (merged >= 0.19) bigBuySum += merged;
        }
        // 同块簇（T150 选优改钱包数优先：BNB 选优被鲸单劫持——0x6e3a 案 0.594 鲸买
        // 单钱包簇压住 6 钱包簇/0.1155 三连买簇致 clu=1 退化，簇键语义=同块钱包数）
        const byBlock = new Map();
        for (const e of sized) {
            if (e.blk === null) continue;
            let c = byBlock.get(e.blk);
            if (!c) { c = { bnb: 0, n: 0 }; byBlock.set(e.blk, c); }
            c.bnb += e.bnb;
            c.n++;
        }
        let best = null;
        for (const [blk, c] of byBlock) {
            if (best === null
                || c.n > best.c.n
                || (c.n === best.c.n
                    && (c.bnb > best.c.bnb || (c.bnb === best.c.bnb && blk < best.blk)))) {
                best = { blk, c };
            }
        }
        const size = best ? best.c.n : 0;
        const sharePct = best && state._launchBuyBnb > 0 ? best.c.bnb / state._launchBuyBnb * 100 : 0;
        // 等额簇（跨块短窗臂）：尘埃门以上首买金额排序，相邻相对差<1e-5 链式归簇
        const eq = rows.filter(r => r.bnb >= dust).sort((a, b) => a.bnb - b.bnb);
        let eqN = 0, eqBnb = 0;
        let i = 0;
        while (i < eq.length) {
            let j = i + 1, bnb = eq[i].bnb;
            while (j < eq.length
                && Math.abs(eq[j].bnb - eq[j - 1].bnb) / Math.max(eq[j - 1].bnb, 1e-12) < 1e-5) {
                bnb += eq[j].bnb;
                j++;
            }
            if (j - i > eqN || (j - i === eqN && bnb > eqBnb)) { eqN = j - i; eqBnb = bnb; }
            i = j;
        }
        if (eqN < 3) { eqN = 0; eqBnb = 0; } // <3 钱包非簇（2 钱包等额=常见巧合，FLY 由 10s 臂管）
        // 首两波（T141 2026-11-15；T150 双修：①计数吃站立抛压过滤（见上 standing）
        // ②波窗扩为首块后 ≤2s **全部块**——原只数「第一个有交易块」，0x6e3a 案
        // 0.0385×3 三连买在第二块漏计，用户立法「2 秒以内都可以放进去」）。首块锚
        // 缺失（firstBlockNumber null）→ 两键 0 fail-open 放行（与 cluster 空窗 0
        // 同向）；fbTs 缺失（首块行未进活跃块 map——不可达防御）→ fNext 不算。
        const fb = state.firstBlockNumber;
        let f0 = 0, fNext = 0;
        if (fb !== null) {
            for (const e of sized) if (e.blk === fb) f0++;
            const fbTs = state._launchBlkFirstTs.get(fb);
            if (fbTs !== undefined) {
                const waveBlks = new Set();
                for (const [blk, ts] of state._launchBlkFirstTs) {
                    if (blk > fb && ts - fbTs <= LAUNCH_FIRST_WAVE_MS) waveBlks.add(blk);
                }
                for (const e of sized) if (waveBlks.has(e.blk)) fNext++;
            }
        }
        // T151 前期买入太多载体（2026-11-16 用户课题「前期买入太多→推迟买入」）：
        // 出生窗内累计买入 ≥0.19B（T169 起 0.2→0.19，0.19~0.2 视同 0.2 级）的大户（分单
        // 小队不漏）合计买入 BNB。窗内（launchBundleWinMs）为
        // 出生窗内首买累计 ≥0.19B 的大户合计买入 BNB（全量 rows 口径——与 f0/wave 的
        // 站立过滤刻意分开：「前期买入太多」是历史事实载体，不吃抛压过滤）；
        // 出窗后随 _launchFrozen 冻结。ladder v25 推迟臂
        // (launchBigBuyBnb < 3 OR sinceFirstTradeSec > 60) 的判据——「60 秒应该
        // 足够它们卖出了」（用户裁定，t* 中位 +15~90s）。
        // T177（2026-11-18 0x65104a556200d2ac4fc0462c14b240e3ca307777 案，bt-v147 AF1
        // 复盘，用户裁定「在代币早期交易中，出现 10 个或以上的捆绑，无论买入还是砸盘，
        // 都不要买了」）：出生窗最大同块**卖出**钱包数——砸盘侧捆绑指纹。买入侧
        // launchBundleClusterSize 只覆盖首买簇（分批建仓后同块合砸的形状买入键漏），
        // 卖出键独立计。案源现场：10 钱包 t+1s 同块买 0.99B（launchBundleClusterSize=10）
        // → 拉到 +69.7% → 同 10 钱包 t+24s 同块砸 0.87B 块内 −24.5% → 砸后 12s 反弹
        // 洗白全门链买入 → 93s 流动性止损 −62.4%。尘线=每钱包出生窗累计卖出
        // ≥ holderDustBnb 才计（T162 买入尘线同线——尘埃卖出不构成捆绑砸盘证据；
        // 显式 0=raw 人头计数）。空窗 0 有证据零值；出窗随 _launchFrozen 冻结
        // （token 属性永久可见——锚窗滑动洗不掉，与砸后反弹竞速结构性无关）。
        const sellDust = this._fp.holderDustBnb || 0;
        let sellClusterSize = 0;
        for (const ws of state._launchBlockSellWallets.values()) {
            let n = 0;
            for (const w of ws) {
                if ((state._launchWalletSells.get(w) || 0) >= sellDust) n++;
            }
            if (n > sellClusterSize) sellClusterSize = n;
        }
        // T178（2026-11-18 0xa025b8d8…7777 案 bt-v147，用户裁定「2 次超过钱包捆绑买入，
        // 且占总流动性比例太高」→「控不住就加个因子过滤」）：两波捆绑买入波数两键——
        // 出生窗内「≥LAUNCH_BUNDLE_WAVE_MIN_WALLETS(5) 个尘线钱包同块买入」的块数 +
        // 这些块的尘线钱包买入合计 ÷ 出生窗总买入 ×100。raw 逐块口径（刻意非首买——
        // 案源第二波是同组 7 钱包相邻块复购 0.98B，launchBundleClusterSize 首买簇键
        // 结构性看不见；全案：t+3s 7 钱包同块 0.92B → t+7s 同组相邻两块复购 0.98B →
        // t+16-17s 同组两相邻块全清砸 2.08B（9 户）→ t+19/25s 双信号放行买入 −6.7%，
        // FP15 全臂未中〔cd403 卖方 6<8 承接比 0.30 双贴线、cd414 净 +0.51 被承接翻正、
        // pvp 大买方=操纵者自己〕+ AF1 act=high_skip 跳 cheat + BP 过——门链全放行）。
        // 尘线=每钱包出生窗累计买入 ≥ holderDustBnb（T177 卖键同线判据，read 时对
        // _launchWalletBuys 评——live 部分窗值+出窗冻结终值，与卖键同时态）；显式 0=
        // raw 人头。同窗 203 成交票对照：waves≥2 ∧ dom≥30 恰 3 命中（本案 2 波/33.2%/
        // −0.0133 + 0x51d9e3 10 波/32.9%/−0.0485 + 0xfacf70 同形状 2 波/30.4%/+0.0195
        // 唯一正票小额）；waves≥2 低占比域 11 票有机热门盘全放行（dom 分离：≥30% 3 票
        // vs 下一档 25%）。ladder v31 G4 绝对 veto 载体（无年龄放行无破发豁免——T177
        // 同形；案源信号 t+19s 两波已成形，live 部分窗值即拦）。空窗 0 有证据零值；
        // null wallet 行不入（少计宁漏）。
        // T357（2026-12-17 回本猴 0xd3ef1879…7777 案，用户裁定「2 个最前期主买区块，都是
        // 超小额超多钱包捆绑」）：在两波捆绑买入判据（n≥5 尘线钱包同块买入）之上，取
        // **最早两个波次块**（按块号升序前两块）的较小钱包数与较大尘线钱包买入额——
        // 「前期主买区块金额过小」不能看全史 maxBlockBuyBnb/top2BlockBuyBnb：案源后期
        // 有 0.31/0.37/0.20 的单笔大额买入（钱包数仅 2，不成捆绑波次）会把全史键拉高，
        // 而最前期两个主买波次块（blk 139804562 10 户 0.7224 B / blk 139804573 10 户
        // 0.6386 B）都是每钱包 ~0.065B 的超小额超多钱包捆绑。不足两波 → 0（fail-open
        // 方向由门臂判据决定）；块买入额四位小数与 launchEqualClusterBnb 同款。
        const waveDust = this._fp.holderDustBnb || 0;
        // T391（2026-12-18 t384-w0 票 BUBBLECOIN 0x2b71615b…7777，用户「3 个 小额超大量钱包
        // 捆绑入场，盘面形态极度难看，一眼作弊盘」）：追加 launchBundleWaveMaxWalletBnb =
        // 最早两个波次块（按块号升序前两块）中「块内单钱包买入额最大值」的较大者（四位小数；
        // 口径=每钱包在块内累计买入，只数尘线合格钱包；不足两波 → 0）。原 launchBundleWaveMaxBnb
        // 是块总额：14 钱包×0.067 的波次块总额 0.99 B 会越过 0.79 总额线——按总额判会因钱包多反而
        // 漏拦「超多钱包×每钱包超小额」；每钱包最大值口径（同 T382 firstBlockBuyMaxWalletBnb）
        // 不受钱包数与块总额干扰。
        let buyWaves = 0, waveBnb = 0;
        const waveBlocks = [];
        for (const [blk, bm] of state._launchBlockBuys) {
            let n = 0, bnb = 0, maxWallet = 0;
            for (const [w, v] of bm) {
                if ((state._launchWalletBuys.get(w) || 0) >= waveDust) {
                    n++; bnb += v;
                    if (v > maxWallet) maxWallet = v;
                }
            }
            if (n >= LAUNCH_BUNDLE_WAVE_MIN_WALLETS) {
                buyWaves++;
                waveBnb += bnb;
                waveBlocks.push({ blk, n, bnb, maxWallet });
            }
        }
        let waveMinWallets = 0, waveMaxBnb = 0, waveMaxWalletBnb = 0;
        if (waveBlocks.length >= 2) {
            waveBlocks.sort((a, b) => a.blk - b.blk);
            const firstTwo = waveBlocks.slice(0, 2);
            waveMinWallets = Math.min(firstTwo[0].n, firstTwo[1].n);
            waveMaxBnb = parseFloat(Math.max(firstTwo[0].bnb, firstTwo[1].bnb).toFixed(4));
            waveMaxWalletBnb = parseFloat(Math.max(firstTwo[0].maxWallet, firstTwo[1].maxWallet).toFixed(4));
        }
        const waveDomPct = state._launchBuyBnb > 0 ? waveBnb / state._launchBuyBnb * 100 : 0;
        // T393（2026-12-18 用户看 t384-w0 票 Catfooding 0xc42514cb…7777「在首 block 外没有任何像样的
        //   买家……单纯首 block 大，似乎并不是坏事」→「首block大 + 无后续正常买家」）：首时点买入额 +
        //   首时点外最大单钱包买入额两键。
        //   「首时点」= 首块所在 block_time 秒（信号页 tick 图 x 轴以 block_time 秒计，同秒块在图上同位）
        //   —— 取 _launchBlkFirstTs 与首块差 <1000ms 的全部块；本案块 139661119/139661120 同为 09:56:47。
        //   launchFirstSecondBuyBnb = 首时点块内买入 BNB 合计（_launchBlockBuys 逐钱包求和；无首块/无 ts → 0）。
        //   launchPostFirstSecondMaxWalletBuyBnb = 首买块不在首时点块集合内的钱包（_launchFirstBuys.blk 判定）
        //   出生窗累计买入额（_launchWalletBuys）的最大值（无此类钱包 → 0）——「首波之后有没有像样买家」。
        let firstSecondBuyBnb = 0;
        let postFirstSecondMaxWalletBnb = 0;
        if (fb !== null) {
            const fbTs = state._launchBlkFirstTs.get(fb);
            if (fbTs !== undefined) {
                const firstSecondBlocks = new Set();
                for (const [blk, ts] of state._launchBlkFirstTs) {
                    if (ts - fbTs < 1000) firstSecondBlocks.add(blk);
                }
                for (const blk of firstSecondBlocks) {
                    const bm = state._launchBlockBuys.get(blk);
                    if (!bm) continue;
                    for (const v of bm.values()) firstSecondBuyBnb += v;
                }
                const firstSecondWallets = new Set();
                for (const e of rows) {
                    if (e.blk !== null && firstSecondBlocks.has(e.blk)) firstSecondWallets.add(e.w);
                }
                for (const [w, v] of state._launchWalletBuys) {
                    if (firstSecondWallets.has(w)) continue;
                    if (v > postFirstSecondMaxWalletBnb) postFirstSecondMaxWalletBnb = v;
                }
            }
        }
        return {
            launchBundleClusterSize: size,
            launchBundleClusterSharePct: Math.round(sharePct * 10) / 10,
            launchEqualClusterWallets: eqN,
            launchEqualClusterBnb: parseFloat(eqBnb.toFixed(4)),
            launchFirstBlockWallets: f0,
            launchFirstWaveWallets: f0 + fNext,
            launchBigBuyBnb: parseFloat(bigBuySum.toFixed(4)),
            launchSellBundleClusterSize: sellClusterSize,
            launchBuyBundleWaves: buyWaves,
            launchBuyBundleDominancePct: Math.round(waveDomPct * 10) / 10,
            launchBundleWaveMinWallets: waveMinWallets,
            launchBundleWaveMaxBnb: waveMaxBnb,
            launchBundleWaveMaxWalletBnb: waveMaxWalletBnb,
            launchFirstSecondBuyBnb: parseFloat(firstSecondBuyBnb.toFixed(4)),
            launchPostFirstSecondMaxWalletBuyBnb: parseFloat(postFirstSecondMaxWalletBnb.toFixed(4)),
        };
    }

    /**
     * 分类器轨迹修剪（回迁批 3.1，母版 _pruneRecentTicks 动态窗同构）：
     * 有可靠价峰时从峰起保留全部（供 OPB 闪崩检测看完整 peak→crash 路径——修固定短窗
     * 「crash 不落在分类时刻窗口内就漏判闪崩」），无峰时用最小窗口兜底；超上限截断。
     * 独立于 _recentTicks（速率滑窗原料，固定短窗）——两套窗口语义不同不可复用。
     */
    _pruneClsTicks(state, now) {
        const ticks = state._clsTicks;
        if (ticks.length === 0) return;
        const minCutoff = now - this._fp.clsTicksWindowMs;
        const peakCutoff = state._relHighestAt || 0;
        const cutoff = peakCutoff ? Math.min(minCutoff, peakCutoff) : minCutoff;
        while (ticks.length > 0 && ticks[0].ts < cutoff) ticks.shift();
        if (ticks.length > this._fp.clsTicksMaxPerToken) {
            state._clsTicks = ticks.slice(-this._fp.clsTicksMaxPerToken);
        }
    }

    /** 中位数（排序副本，不改动原数组） */
    _median(arr) {
        const s = [...arr].sort((a, b) => a - b);
        const m = Math.floor(s.length / 2);
        return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
    }

    /** 标准 OLS 斜率（m<2 或分母<=0 返回 0——母版同款） */
    _olsSlope(pts) {
        const m = pts.length;
        if (m < 2) return 0;
        let sx = 0, sy = 0, sxy = 0, sxx = 0;
        for (const p of pts) {
            sx += p.t; sy += p.y; sxy += p.t * p.y; sxx += p.t * p.t;
        }
        const den = m * sxx - sx * sx;
        if (den <= 0) return 0;
        return (m * sxy - sx * sy) / den;
    }

    /**
     * Wilder RSI（无状态全量重算；n<=period → null warmup fail-closed；avgLoss=0 → 100）。
     * 首周期简单平均，其后 avg=(avg*(period-1)+d)/period。
     */
    _rsi(closes, period) {
        const n = closes.length;
        if (n <= period) return null;
        let ag = 0, al = 0;
        for (let i = 1; i <= period; i++) {
            const d = closes[i] - closes[i - 1];
            if (d > 0) ag += d; else al -= d;
        }
        let avgG = ag / period;
        let avgL = al / period;
        for (let i = period + 1; i < n; i++) {
            const d = closes[i] - closes[i - 1];
            const g = d > 0 ? d : 0;
            const l = d < 0 ? -d : 0;
            avgG = (avgG * (period - 1) + g) / period;
            avgL = (avgL * (period - 1) + l) / period;
        }
        if (avgL === 0) return 100;
        return 100 - 100 / (1 + avgG / avgL);
    }

    /**
     * T443 买入后小额捆绑砸盘事件原料写点（wallet 段唯一汇合点，每 tick 恰一次；直推 / defer 同源）：
     *   - 买方：记录钱包（小写）首次买入块号 min（序无关；全史 Map）；
     *   - 卖方：按块记录每钱包累计卖额（perW）与「块内卖额落在 [MIN_WALLET_BNB, MAX_WALLET_BNB] 的钱包数」qualCount；
     *     qualCount 首达 MIN_WALLETS → 块号进候选 Set（读点再按前买占比二次判）。
     *   只保留最近 ~120s 块（30s 卖腿窗 4× 余量；摊销裁剪 30s 一次）；块号缺失不参与。
     */
    _trackEntrySmallSellBundle(state, walletAddr, isBuy, bnbAmount, blockNumber, tick) {
        const w = String(walletAddr || '').toLowerCase();
        if (!w) return;
        const bnRaw = blockNumber != null ? Number(blockNumber) : NaN;
        if (!Number.isFinite(bnRaw)) return;
        const bn = bnRaw;
        if (isBuy) {
            if (!state._walletFirstBuyBlock) state._walletFirstBuyBlock = new Map();
            const prev = state._walletFirstBuyBlock.get(w);
            if (prev === undefined || bn < prev) state._walletFirstBuyBlock.set(w, bn);
            return;
        }
        const ts = tick && Number.isFinite(tick.timestamp) ? tick.timestamp : null;
        if (ts === null) return;
        if (!state._entrySmallSellBlocks) state._entrySmallSellBlocks = new Map();
        let e = state._entrySmallSellBlocks.get(bn);
        if (!e) {
            e = { bn, ts, perW: new Map(), qualCount: 0 };
            state._entrySmallSellBlocks.set(bn, e);
        }
        if (ts < e.ts) e.ts = ts; // min（defer 乱序序无关）
        const prev = e.perW.get(w) || 0;
        const next = prev + bnbAmount;
        e.perW.set(w, next);
        const lo = _ENTRY_SMALL_SELL_BUNDLE.MIN_WALLET_BNB;
        const hi = _ENTRY_SMALL_SELL_BUNDLE.MAX_WALLET_BNB + 1e-9;
        const wasIn = prev >= lo && prev <= hi;
        const nowIn = next >= lo && next <= hi;
        if (!wasIn && nowIn) {
            e.qualCount++;
            if (e.qualCount >= _ENTRY_SMALL_SELL_BUNDLE.MIN_WALLETS) {
                if (!state._entrySmallSellBundleCandidateBlocks) state._entrySmallSellBundleCandidateBlocks = new Set();
                state._entrySmallSellBundleCandidateBlocks.add(bn);
            }
        } else if (wasIn && !nowIn) {
            e.qualCount = Math.max(0, e.qualCount - 1);
            if (e.qualCount < _ENTRY_SMALL_SELL_BUNDLE.MIN_WALLETS && state._entrySmallSellBundleCandidateBlocks) {
                state._entrySmallSellBundleCandidateBlocks.delete(bn);
            }
        }
        // 摊销裁剪：每 30s 墙钟/tick 时间最多扫一次；保留最近 120s 块
        if (!state._entrySmallSellBundlePruneAt || ts - state._entrySmallSellBundlePruneAt >= 30000) {
            state._entrySmallSellBundlePruneAt = ts;
            if (state._entrySmallSellBlocks.size > 64) {
                const cutoff = ts - 120000;
                for (const [b, ent] of state._entrySmallSellBlocks) {
                    if (ent.ts < cutoff) {
                        state._entrySmallSellBlocks.delete(b);
                        if (state._entrySmallSellBundleCandidateBlocks) state._entrySmallSellBundleCandidateBlocks.delete(b);
                    }
                }
            }
        }
    }

    /**
     * P-20261222-0625-sellpoint-buy（Boss BR-20261222-1）当前块状态·价格段写点（每 tick 恰一次；
     * 直推 / defer 价格段同源；不依赖 sender 真值、禁 Date.now——只用 tick 入参 ts/block_number）。
     *   - blockNumber 缺失/非法：不创建不推进（_blkCur 保持 null 或既有块 → 无块时四键 null fail-closed）；
     *   - 更大块号：结算上一块收盘（relClose 缺可靠价则沿用 _prevClosedBlkClose carry-forward）后开新块；
     *   - 更小块号（迟到旧块）：整段忽略（不污染当前块流量/收盘）；
     *   - 同块：累计买/卖 BNB（流量口径同 _blockLiqMap——chainLate/outlier 照计；bnbAmount>0 才入桶）与
     *     笔数；收盘由 _updateCurBlockReliable 在 priceReliable 处更新。
     */
    _updateCurBlockTick(state, blockNumber, isBuy, bnbAmount, ts) {
        if (blockNumber === null || blockNumber === undefined) return;
        const bn = Number(blockNumber);
        if (!Number.isFinite(bn)) return;
        let cur = state._blkCur;
        if (!cur) {
            cur = { bn, buyBnb: 0, sellBnb: 0, buyTrades: 0, sellTrades: 0, relClose: null, relLogIdx: null, lastTs: null };
            state._blkCur = cur;
        } else if (bn > cur.bn) {
            // Round0e：结算上一块统计（先于覆盖 _prevClosedBlkClose——prevChgPct 须用旧前收；
            //   carry-forward 同 curBlockChgPct：旧块无可靠收盘沿用更早收盘）
            const _oldTotal = cur.buyBnb + cur.sellBnb;
            const _prevSellSharePct = _oldTotal > 0
                ? parseFloat((100 * cur.sellBnb / _oldTotal).toFixed(2))
                : null;
            const _prevPrevClose = state._prevClosedBlkClose;
            const _closingClose = cur.relClose !== null ? cur.relClose : state._prevClosedBlkClose;
            const _prevChgPct = (_closingClose !== null && _closingClose !== undefined
                && _prevPrevClose !== null && _prevPrevClose !== undefined && _prevPrevClose > 0)
                ? parseFloat(((_closingClose / _prevPrevClose - 1) * 100).toFixed(2))
                : null;
            const _streak = (_prevSellSharePct !== null && _prevSellSharePct >= 50)
                ? ((state._sellStreakBlocks || 0) + 1) : 0;
            state._sellStreakBlocks = _streak;
            state._prevBlockStat = {
                bn: cur.bn,
                sellSharePct: _prevSellSharePct,
                chgPct: _prevChgPct,
                sellStreakBlocks: _streak,
            };
            // 结算上一块收盘：无可靠价块沿用更早收盘（T4 block 表 carry-forward 口径）
            state._prevClosedBlkClose = cur.relClose !== null ? cur.relClose : state._prevClosedBlkClose;
            cur = { bn, buyBnb: 0, sellBnb: 0, buyTrades: 0, sellTrades: 0, relClose: null, relLogIdx: null, lastTs: null };
            state._blkCur = cur;
        } else if (bn < cur.bn) {
            return; // 迟到旧块 tick 不进当前块（流量与收盘都不计）
        }
        if (Number.isFinite(ts)) cur.lastTs = ts;
        if (isBuy) cur.buyTrades++; else cur.sellTrades++;
        if (bnbAmount > 0) {
            if (isBuy) cur.buyBnb += bnbAmount; else cur.sellBnb += bnbAmount;
        }
    }

    /** P-20261222-0625-sellpoint-buy：当前块可靠价收盘（仅 priceReliable tick；同块后到可靠价胜）。 */
    _updateCurBlockReliable(state, blockNumber, priceBnb, logIdx) {
        const cur = state._blkCur;
        if (!cur || blockNumber === null || blockNumber === undefined) return;
        const bn = Number(blockNumber);
        if (!Number.isFinite(bn) || bn !== cur.bn) return;
        cur.relClose = priceBnb;
        cur.relLogIdx = logIdx !== null && logIdx !== undefined && Number.isFinite(Number(logIdx))
            ? Number(logIdx) : null;
    }

    /**
     * P-20261222-0625-sellpoint-buy 当前块三价格/量键读点（O(1)，纯读；full/subset 共用同式）：
     *   curBlockChgPct = round2((curRelClose / prevClosedBlkClose - 1) * 100)；
     *   curBlockTotalBnb = round4(cur.buyBnb + cur.sellBnb)；
     *   curBlockSellSharePct = round2(100 * cur.sellBnb / total)。无块/缺前收/总量 0 → null fail-closed。
     */
    _curBlockPriceFactors(state) {
        const cur = state._blkCur;
        if (!cur) return { curBlockChgPct: null, curBlockTotalBnb: null, curBlockSellSharePct: null, curBlockBuyBnb: null };
        const prev = state._prevClosedBlkClose;
        const curBlockChgPct = (cur.relClose !== null && cur.relClose !== undefined
            && prev !== null && prev !== undefined && prev > 0)
            ? parseFloat(((cur.relClose / prev - 1) * 100).toFixed(2))
            : null;
        const total = cur.buyBnb + cur.sellBnb;
        const curBlockTotalBnb = parseFloat(total.toFixed(4));
        const curBlockSellSharePct = total > 0
            ? parseFloat((100 * cur.sellBnb / total).toFixed(2))
            : null;
        const curBlockBuyBnb = parseFloat(cur.buyBnb.toFixed(4));
        return { curBlockChgPct, curBlockTotalBnb, curBlockSellSharePct, curBlockBuyBnb };
    }

    /** Round0e：上一闭合块三键读点（O(1)，纯读；无上一块 prev 两键 null fail-closed / streak 恒 0）。 */
    _prevBlockPriceFactors(state) {
        const st = state._prevBlockStat;
        return {
            prevBlockSellSharePct: st ? st.sellSharePct : null,
            prevBlockChgPct: st ? st.chgPct : null,
            sellStreakBlocks: state._sellStreakBlocks ?? 0,
        };
    }

    /** Round0e：peakMcapBnb = round4(_relHighestPriceBnb * totalSupply)；证据缺失 → null fail-closed。 */
    _peakMcapFactor(state) {
        if (!(state._relHighestPriceBnb > 0) || !(state.totalSupply > 0)) return null;
        return parseFloat((state._relHighestPriceBnb * state.totalSupply).toFixed(4));
    }

    /**
     * P-20261222-0625-sellpoint-buy curBlockSellBundleDump 读点复合（纯读；数值 0/1，无当前块 null）：
     *   块号 = price 段 _blkCur.bn；逐卖方钱包 v=_entrySmallSellBlocks.get(bn).perW.get(w)，
     *   prior-buy = _walletFirstBuyBlock.get(w)；undefined 或 > bn = 无前买（同块首买保守算前买）。
     *   (A) T443 exact：v∈[0.015,0.15] 钱包数 q>=10 ∧ (q-qNoPrior)/q <= 0.2+1e-9 → 1；
     *   (B) T4 loose05：卖方钱包数 n>=5 ∧ 每钱包卖额中位 <= 0.055 ∧ 无前买占比 >= 0.80-1e-9
     *       ∧ _blkCur.sellBnb > _blkCur.buyBnb → 1；
     *   否则 0。无当前块→null；e 缺失/perW 空→0（缺 wallet 证据 fail-open，不冒充 dump）。
     *   注：ConditionEvaluator `==` 是严格 ===，故恒返回数值 0/1（不是 boolean）。
     */
    _curBlockSellBundleDump(state) {
        const cur = state._blkCur;
        if (!cur) return null;
        const e = state._entrySmallSellBlocks ? state._entrySmallSellBlocks.get(cur.bn) : null;
        if (!e || !e.perW || e.perW.size === 0) return 0;
        const bn = cur.bn;
        const fbMap = state._walletFirstBuyBlock || null;
        const exact = _ENTRY_SMALL_SELL_BUNDLE;
        const loose = _ENTRY_SMALL_SELL_BUNDLE_LOOSE05;
        const lo = exact.MIN_WALLET_BNB;
        const hi = exact.MAX_WALLET_BNB + 1e-9;
        const vals = [];
        let q = 0;
        let qNoPrior = 0;
        let noPriorAll = 0;
        for (const [w, v] of e.perW) {
            vals.push(v);
            const fb = fbMap ? fbMap.get(w) : undefined;
            const noPrior = fb === undefined || fb > bn;
            if (noPrior) noPriorAll++;
            if (v >= lo && v <= hi) {
                q++;
                if (noPrior) qNoPrior++;
            }
        }
        // (A) T443 exact
        if (q >= exact.MIN_WALLETS && (q - qNoPrior) / q <= exact.MAX_PRIOR_BUY_SHARE + 1e-9) return 1;
        // (B) T4 loose05
        const n = e.perW.size;
        if (n >= loose.MIN_WALLETS
            && noPriorAll / n >= loose.MIN_NO_PRIOR_BUY_SHARE - 1e-9
            && cur.sellBnb > cur.buyBnb) {
            vals.sort((a, b) => a - b);
            const med = n % 2 === 1 ? vals[(n - 1) / 2] : (vals[n / 2 - 1] + vals[n / 2]) / 2;
            if (med <= loose.MAX_MEDIAN_BNB) return 1;
        }
        return 0;
    }

    /**
     * T443 入场后小额捆绑砸盘读点（纯读；as-of 用 now 入参，禁 Date.now）：
     *   只认事件块 ts ∈ [pos 入场锚 buySignalAt??buyTime, now]；合格判据=
     *     块内卖额 ∈ [0.015, 0.15] BNB 的卖方钱包数 ≥ 10 ∧
     *     其中「此前无本票买入（首次买入块号 > 该卖出块号 或从未买入）」占比 ≥ 80%（前买占比 ≤20%）。
     *   返回 { secSinceEntrySmallSellBundle, entrySmallSellBundleWallets }：
     *     - secSince = now − 最近一次合格事件块 ts（秒；无合格事件=null fail-closed）；
     *     - wallets = 合格事件块内合格卖方最大钱包数（0=无）。
     *   前买判定用块号（首次买入块号 ≤ 卖出块号=前买，含同块先买后卖保守归前买）；min 聚合 → 任意到达序收敛。
     */
    _entrySmallSellBundleFactors(state, pos, now) {
        const anchor = pos.buySignalAt ?? pos.buyTime;
        const empty = { secSinceEntrySmallSellBundle: null, entrySmallSellBundleWallets: 0 };
        if (!Number.isFinite(anchor) || !Number.isFinite(now)) return empty;
        const cset = state._entrySmallSellBundleCandidateBlocks;
        if (!cset || cset.size === 0 || !state._entrySmallSellBlocks) return empty;
        const lo = _ENTRY_SMALL_SELL_BUNDLE.MIN_WALLET_BNB;
        const hi = _ENTRY_SMALL_SELL_BUNDLE.MAX_WALLET_BNB + 1e-9;
        let latestTs = null;
        let maxW = 0;
        for (const bn of cset) {
            const e = state._entrySmallSellBlocks.get(bn);
            if (!e || e.qualCount < _ENTRY_SMALL_SELL_BUNDLE.MIN_WALLETS) continue;
            if (!Number.isFinite(e.ts) || e.ts < anchor || e.ts > now) continue;
            let q = 0, noPrior = 0;
            for (const [w, v] of e.perW) {
                if (v < lo || v > hi) continue;
                q++;
                const fb = state._walletFirstBuyBlock ? state._walletFirstBuyBlock.get(w) : undefined;
                if (fb === undefined || fb > bn) noPrior++;
            }
            if (q < _ENTRY_SMALL_SELL_BUNDLE.MIN_WALLETS) continue;
            const priorShare = (q - noPrior) / q;
            if (priorShare > _ENTRY_SMALL_SELL_BUNDLE.MAX_PRIOR_BUY_SHARE + 1e-9) continue;
            if (latestTs === null || e.ts > latestTs) latestTs = e.ts;
            if (q > maxW) maxW = q;
        }
        return {
            secSinceEntrySmallSellBundle: latestTs !== null ? parseFloat(Math.max(0, (now - latestTs) / 1000).toFixed(2)) : null,
            entrySmallSellBundleWallets: maxW,
        };
    }

    /** per-position 持仓期因子 */
    _positionFactors(state, pos, now) {
        const currentBnb = state.currentPriceBnb || 0;
        // 双时长（2026-10-15 用户裁定）：holdDuration=信号（fire）时刻起算（条件触发口径，
        // 与成本锚 fire 价同一语义）；realHoldDuration=成交时刻起算（物理持有时长）。
        // buySignalAt 缺省（手工/恢复锚点/回测无延迟）回落 buyTime → 两值相等=旧公式 bit 一致
        const holdAnchor = pos.buySignalAt ?? pos.buyTime;
        const holdDuration = holdAnchor ? (now - holdAnchor) / 1000 : 0;
        const realHoldDuration = pos.buyTime ? (now - pos.buyTime) / 1000 : 0;
        let profitPercent = 0;
        if (pos.buyPriceBnb > 0 && currentBnb > 0) {
            profitPercent = ((currentBnb - pos.buyPriceBnb) / pos.buyPriceBnb) * 100;
        }
        let drawdownFromHighestSinceLastBuy = null;
        if (pos.highestPriceSinceBuyBnb > 0 && currentBnb > 0) {
            drawdownFromHighestSinceLastBuy =
                ((currentBnb - pos.highestPriceSinceBuyBnb) / pos.highestPriceSinceBuyBnb) * 100;
        }
        let holderDrawdownFromHighestSinceLastBuy = null;
        if (pos.highestHoldersSinceBuy > 0) {
            holderDrawdownFromHighestSinceLastBuy =
                ((state.holderCount - pos.highestHoldersSinceBuy) / pos.highestHoldersSinceBuy) * 100;
        }
        // T133 famous near_launch 入场差值（2026-11-10 用户立法卖臂主键）：当前全史
        // 计数 −setBuyState 锚快照=本仓入场以来 famous 在 near_launch 区间的新进场
        // 笔数（单调 latch，≥1 即事件发生过；Math.max(0,·) 防锚竞态瞬时负——计数
        // 器只增不减，负值仅出现在快照晚于计数回推的竞态窗，收敛后差值正确）
        const sinceEntryFamousNearLaunchBuys = Math.max(0,
            (state._famousNearLaunchBuys || 0) - (pos.entryFamousNearLaunchBuys || 0));
        // T136 金额差值（卖臂 v2 主键）：本仓入场以来 famous 在 near_launch 区间的
        // 新进场 BNB 累计（单调 latch 同款；0=无进场有证据零值，非 null）
        const sinceEntryFamousNearLaunchBuyBnb = Math.max(0,
            (state._famousNearLaunchBuyBnb || 0) - (pos.entryFamousNearLaunchBuyBnb || 0));
        // T161 famous 发行价上方域 (+10,+60] 差值三键（famous-trim 两段减仓卖臂）：
        // Buy=本仓入场以来域内 famous 买额（腿 A 门 ≥0.2）；Sell=域内卖额（观察键，
        // 净额原料）；Net=Buy−Sell 可负（≤0=famous 域内全部砸光=腿 B 触发——砸存量
        // 老底仓同计=净撤退语义）。Math.max(0,·) 同 T133 防锚竞态瞬时负；Net 由两
        // 差值相减，竞态窗内可能瞬时偏移、收敛后正确（同 T113 ratio 口径）
        const sinceEntryFamousLaunchZoneBuyBnb = Math.max(0,
            (state._famousLaunchZoneBuyBnb || 0) - (pos.entryFamousLaunchZoneBuyBnb || 0));
        const sinceEntryFamousLaunchZoneSellBnb = Math.max(0,
            (state._famousLaunchZoneSellBnb || 0) - (pos.entryFamousLaunchZoneSellBnb || 0));
        const sinceEntryFamousLaunchZoneNetBnb =
            sinceEntryFamousLaunchZoneBuyBnb - sinceEntryFamousLaunchZoneSellBnb;
        // T147 等额捆绑簇（bundle-wave-exit 卖臂主键）：本仓入场以来涌现的最大同块
        // 等额买入簇钱包数——setBuyState 入场清零后直读（0=无新簇有证据零值）
        const sinceEntryEqualBundleWallets = state._maxEqualBundleWallets || 0;
        // T443 入场后小额捆绑砸盘事件（卖腿 entrySmallSellBundleExit 主键；null=无事件/未持仓 fail-closed）
        const entrySmallSellBundle = this._entrySmallSellBundleFactors(state, pos, now);
        return {
            // T133 卖臂主键（0=入场以来无 famous near_launch 进场，有证据零值非 null）
            sinceEntryFamousNearLaunchBuys,
            // T136 卖臂 v2 金额主键（v1 计数键降观察；0 同语义）
            sinceEntryFamousNearLaunchBuyBnb,
            // T161 famous 发行价上方域三键（famous-trim 卖臂：A 门=Buy≥0.2 卖 2 卡；
            // B=Buy≥0.2 ∧ Net≤0 再卖 2 卡——域内全部砸光；Sell 纯观察）
            sinceEntryFamousLaunchZoneBuyBnb,
            sinceEntryFamousLaunchZoneSellBnb,
            sinceEntryFamousLaunchZoneNetBnb,
            // T147 卖臂主键（bundle-wave-exit：入场后涌现等额捆绑簇钱包数）
            sinceEntryEqualBundleWallets,
            // T443 入场后小额捆绑砸盘：距最近一次合格事件块秒数（null=无事件 fail-closed）+ 观察键
            secSinceEntrySmallSellBundle: entrySmallSellBundle.secSinceEntrySmallSellBundle,
            entrySmallSellBundleWallets: entrySmallSellBundle.entrySmallSellBundleWallets,
            buyPrice: pos.buyPriceUsd || pos.buyPriceBnb, // USD 优先（买入时点锁定），缺 USD 时退 BNB（比值因子不受影响）
            buyPriceBnb: pos.buyPriceBnb,
            buyTime: pos.buyTime,
            // 执行口径键（2026-10-15 双口径）：buySignalAt=fire 时刻（holdDuration 起算锚）、
            // buyExecutedAt=成交时刻、buyExecutedPriceBnb=live 余额差法成交价（虚拟/回测 null）
            buySignalAt: pos.buySignalAt ?? pos.buyTime ?? null,
            buyExecutedAt: pos.buyTime ?? null,
            buyExecutedPriceBnb: pos.buyExecutedPriceBnb ?? null,
            holdDuration,
            realHoldDuration,
            profitPercent,
            highestPriceSinceLastBuy: pos.highestPriceSinceBuyBnb * (state.lastImpliedBnbUsd || 0),
            highestPriceSinceLastBuyBnb: pos.highestPriceSinceBuyBnb,
            drawdownFromHighestSinceLastBuy,
            // T84 入场市值锚（BNB 域）：卖腿条件键（豁免臂 `>= X` / 早期臂专属腿
            // `< X` 域限定）；getHolderFactors 同源输出
            entryMarketCap: pos.entryMarketCapBnb ?? null,
            // 拱形止损（2026-10-06）：持仓期峰值市值——峰价与 drawdownFromHighestSinceLastBuy
            // 同源（pos.highestPriceSinceBuyBnb，离群剔除链）；totalSupply 缺失 → null
            // fail-closed（拱形腿引用 null 比较恒 false 不触发，退回 stopLoss 段保护）。
            // T84 量纲切换（2026-10-28）：USD→BNB 域（×bnbUsd 移除，与 marketCap 同批）
            peakMarketCapSinceLastBuy: pos.highestPriceSinceBuyBnb > 0 && state.totalSupply > 0
                ? pos.highestPriceSinceBuyBnb * state.totalSupply
                : null,
            highestHolderCountSinceLastBuy: pos.highestHoldersSinceBuy,
            holderDrawdownFromHighestSinceLastBuy,
            // 回迁批 1 H 组（可靠价链口径）
            peakProfitPct: pos.peakProfitPct || 0,          // running max，_buildFactorMap 先推进后读取
            // T97 高点停滞减仓臂载体：距持仓期峰值秒数（峰推进在 priceAccepted 块=任意
            // 接受价轨：outlier 不推峰、尘 tick 不卡尘门——与 peakProfitPct 可靠价轨分轨，
            // 尘价新高可重置计时但不可武装；创新高归零重计）；now=buildFactorMap 入参（回测=虚拟时钟）
            secSincePeak: pos.highestPriceSinceBuyAt ? Math.max(0, (now - pos.highestPriceSinceBuyAt) / 1000) : null,
            // T107 持仓期化三键（2026-11-09 用户裁定「mcapPeakBnb/secSinceMcapPeak/
            // mcapRiseHalfSec 改为持有后的 Peak（其它的类似臂也要换）。否则如果 Peak
            // 在持有之前，会很快卖出」）：拱形时间臂从 token 全生命口径换持仓期轨道——
            // mcapPeakBnb=入场后峰市值（与 peakMarketCapSinceLastBuy 同源同值）、
            // secSinceMcapPeak=距入场后峰秒数（与 secSincePeak 同源同锚）、
            // mcapRiseHalfSec=（入场→峰时刻）/2000（buyTime=成交锚；fire→成交窗冲高
            // 回填使峰时刻可早于 buyTime → max(0,·)=0=「入场即峰」拱形完成即清，忠实
            // 口径）。峰推进任意接受价轨（outlier/chainLate 不推、尘价照推，T97 同门）；
            // 入场即峰 X=0 → secSinceMcapPeak >= 0 恒真：过市值门即清（G 案同判）。
            // 事故形状反证：持有前大峰+入场市值未过门（如 12 BNB）→ 持仓期峰 12 不过
            // 20.1 门 → 不再秒卖（旧全生命口径拿持有前峰 30 过门即刻清仓——单测锁）。
            // 无持仓 → null fail-closed（marketCap 族惯例，卖腿仅持仓期评估零影响）
            mcapPeakBnb: pos.highestPriceSinceBuyBnb > 0 && state.totalSupply > 0
                ? pos.highestPriceSinceBuyBnb * state.totalSupply : null,
            secSinceMcapPeak: pos.highestPriceSinceBuyAt ? Math.max(0, (now - pos.highestPriceSinceBuyAt) / 1000) : null,
            mcapRiseHalfSec: pos.highestPriceSinceBuyAt != null && pos.buyTime
                ? Math.max(0, (pos.highestPriceSinceBuyAt - pos.buyTime) / 2000) : null,
            // T323 续二：首达 40 BNB 市值时的 token 年龄秒数（写一次锁存；从未到达=null fail-closed——
            // SPT mega_cap 条件 `tokenAgeAtMcap40Sec <= 180` 对 null 恒 false → 回落 ultra_cap）
            tokenAgeAtMcap40Sec: pos.mcap40TokenAgeSec ?? null,
        };
    }

    /** neededKeys 是否全部落在子集快速路径支持清单内（任一未支持键 → 回退完整路径） */
    _canUseSubsetFactorMap(keySet) {
        for (const k of keySet) {
            if (!_SUBSET_FAST_KEY_SET.has(k)) return false;
        }
        return true;
    }

    /**
     * 买触发子集因子快速路径（2026-12-17 回测提速第四批）：只计算并返回 neededKeys
     * 实际引用的键（≠ 旧路径建 400+ 键大对象再塞回所需键）。每个键的计算式与
     * _buildFactorMap 逐字同形（单测逐键 Object.is 对拍锁定）。
     * 前置条件（调用方保证）：neededKeys ⊆ _SUBSET_FAST_KEY_SET；
     * state._positions.size === 0（持仓票走完整路径保留峰值推进等副作用）。
     */
    _buildSubsetFactorMap(state, now, neededKeys) {
        // P-20261223-0927-mm-early-organic-absorption：请求 secSinceOrganicShape 时构造统一有效键集
        // （neededKeys ∪ 12 个 organic 依赖键）同时驱动 need / needAny 与传给 _activityFactors /
        // _trendCognitionFactors 的键集——确保 cheap/子集路径也物化 actTotalBnb / launchBundleClusterSharePct
        // （不在 _TRIGGER_CHEAP_KEY_LIST）。未请求本键 → _effNeeded === neededKeys 零额外计算。
        const _wantOrganicShape = neededKeys.has('secSinceOrganicShape');
        const _effNeeded = _wantOrganicShape
            ? new Set([...neededKeys, ..._ORGANIC_SHAPE_DEPENDENCY_KEYS])
            : neededKeys;
        const need = (k) => _effNeeded.has(k);
        const needAny = (ks) => {
            for (const k of ks) if (_effNeeded.has(k)) return true;
            return false;
        };
        const factors = {};
        const bnbUsd = state.lastImpliedBnbUsd || 0;
        const currentPriceBnb = state.currentPriceBnb || 0;
        const firstPriceBnb = state.firstPriceBnb || currentPriceBnb;
        const currentPrice = bnbUsd > 0 ? currentPriceBnb * bnbUsd : 0;
        const firstPrice = bnbUsd > 0 ? firstPriceBnb * bnbUsd : 0;
        const _ageMs = now - state.createdAtMs;
        const age = state.createdAtMs ? _ageMs / 60000 : 0;
        const tokenAgeSec = state.createdAtMs ? _ageMs / 1000 : 0;
        const sinceFirstTradeSec = state._firstTradeAtMs > 0 ? (now - state._firstTradeAtMs) / 1000 : null;
        const earlyReturn = (firstPriceBnb > 0 && currentPriceBnb > 0)
            ? ((currentPriceBnb - firstPriceBnb) / firstPriceBnb) * 100 : 0;
        const riseSpeed = age > 0 ? earlyReturn / age : 0;
        const drawdownFromHighest = (state.highestPriceBnb > 0 && currentPriceBnb > 0)
            ? ((currentPriceBnb - state.highestPriceBnb) / state.highestPriceBnb) * 100 : 0;

        if (need('platform')) factors.platform = state.platform || null;
        if (need('quoteToken')) factors.quoteToken = state.quoteToken ? String(state.quoteToken).toLowerCase() : null;
        if (need('graduationProgress')) {
            // 与 _buildFactorMap 字面量逐字同式（flap/gang 资金口径 _graduationFundsProgress；four.meme 可靠价市值/锚）
            factors.graduationProgress = state.platform === 'flap' || state.platform === 'gang'
                ? this._graduationFundsProgress(state)
                : (state.totalSupply > 0 && state._relPriceBnb > 0)
                    ? (state._relPriceBnb * state.totalSupply) / this._fp.graduationAnchorBnb
                    : null;
        }
        if (need('age')) factors.age = age;
        if (need('tokenAgeSec')) factors.tokenAgeSec = tokenAgeSec;
        if (need('sinceFirstTradeSec')) factors.sinceFirstTradeSec = sinceFirstTradeSec;
        if (need('currentPrice')) factors.currentPrice = currentPrice;
        if (need('currentPriceBnb')) factors.currentPriceBnb = currentPriceBnb;
        if (need('firstPrice')) factors.firstPrice = firstPrice;
        if (need('firstPriceBnb')) factors.firstPriceBnb = firstPriceBnb;
        if (need('earlyReturn')) factors.earlyReturn = earlyReturn;
        if (need('riseSpeed')) factors.riseSpeed = riseSpeed;
        if (need('highestPrice')) factors.highestPrice = bnbUsd > 0 ? state.highestPriceBnb * bnbUsd : 0;
        if (need('drawdownFromHighest')) factors.drawdownFromHighest = drawdownFromHighest;
        // T429 市场截面 14 键（与完整路径 _buildFactorMap 同式：_getMarketSnapshot 分钟桶 memo；未 feed → null）
        if (needAny(_MARKET_SNAPSHOT_FACTOR_KEYS)) {
            const _mkt = this._getMarketSnapshot(now);
            if (need('marketNewbornCount1h')) factors.marketNewbornCount1h = _mkt ? _mkt.newborn1h : null;
            if (need('marketRocketRate30m')) factors.marketRocketRate30m = _mkt ? _mkt.rocketRate : null;
            if (need('marketYoungMeanRet30m')) factors.marketYoungMeanRet30m = _mkt ? _mkt.youngMeanRetPct : null;
            if (need('marketDeathRate30m')) factors.marketDeathRate30m = _mkt ? _mkt.deathRate : null;
            if (need('marketFlowBsRatio10m')) factors.marketFlowBsRatio10m = _mkt ? _mkt.flowBsRatio : null;
            if (need('marketBuyBnb10m')) factors.marketBuyBnb10m = _mkt ? _mkt.flowBuyBnb : null;
            if (need('marketSellBnb10m')) factors.marketSellBnb10m = _mkt ? _mkt.flowSellBnb : null;
            if (need('marketTotalBnb10m')) factors.marketTotalBnb10m = _mkt ? _mkt.totalBnb : null;
            if (need('marketTradeCount10m')) factors.marketTradeCount10m = _mkt ? _mkt.tradeCount : null;
            if (need('marketActiveWallets10m')) factors.marketActiveWallets10m = _mkt ? _mkt.activeWallets : null;
            if (need('marketActiveBuyers10m')) factors.marketActiveBuyers10m = _mkt ? _mkt.activeBuyers : null;
            if (need('marketActiveSellers10m')) factors.marketActiveSellers10m = _mkt ? _mkt.activeSellers : null;
            if (need('marketAvgTradeBnb10m')) factors.marketAvgTradeBnb10m = _mkt ? _mkt.avgTradeBnb : null;
            if (need('marketBnbPerWallet10m')) factors.marketBnbPerWallet10m = _mkt ? _mkt.bnbPerWallet : null;
        }
        // T387 坑位反弹四键（与完整路径同式；无事件=dipActive 0 / dipReboundPct 0 / dipPreHighMcap null）
        if (needAny(_DIP_FACTOR_KEYS)) {
            const _dipRaw = state._dipState;
            // 事件存活期按 now 入参判定（回测虚拟时钟；无可靠价 tick 期间不读陈旧事件）
            const _dipSt = (_dipRaw && !(typeof now === 'number' && Number.isFinite(now) && now - _dipRaw.trigTs > DIP_EPISODE_MS))
                ? _dipRaw : null;
            if (need('dipActive')) factors.dipActive = _dipSt ? 1 : 0;
            if (need('dipTriggerDropPct')) factors.dipTriggerDropPct = _dipSt ? parseFloat(_dipSt.dropPct.toFixed(2)) : 0;
            if (need('dipPreHighMcap')) factors.dipPreHighMcap = (_dipSt && state.totalSupply > 0)
                ? parseFloat((_dipSt.preHighPrice * state.totalSupply).toFixed(4)) : null;
            if (need('dipReboundPct')) factors.dipReboundPct = _dipSt ? parseFloat((_dipSt.reboundPct || 0).toFixed(2)) : 0;
            if (need('shakeoutReclaim')) {
                const _sh = state._shakeoutState;
                const _nowOk = typeof now === 'number' && Number.isFinite(now);
                factors.shakeoutReclaim = (_sh && _sh.reclaimedAt !== null && _nowOk
                    && now >= _sh.reclaimedAt && now <= _sh.holdUntil && _sh.lastPrice >= _sh.preHighPrice) ? 1 : 0;
            }
        }

        // T445 续二：强势做市币 P20 condition 引用 blockLiquidityMedBnb/Cv（famous 形态豁免）→ 子集快速路径补算两键
        // （与完整路径 _buildFactorMap 同式：中位=升序 floor(n/2)；CV=总体标准差÷均值；无块 null / 单块 CV null）
        if (needAny(['blockLiquidityMedBnb', 'blockLiquidityCv'])) {
            let _liqMed = null;
            let _liqCv = null;
            if (state._blockLiqMap && state._blockLiqMap.size > 0) {
                const _liqVals = [...state._blockLiqMap.values()];
                const _liqSorted = _liqVals.slice().sort((a, b) => a - b);
                _liqMed = parseFloat(_liqSorted[Math.floor(_liqSorted.length / 2)].toFixed(4));
                if (_liqVals.length >= 2) {
                    const _liqMean = _liqVals.reduce((s, v) => s + v, 0) / _liqVals.length;
                    if (_liqMean > 0) {
                        let _sq = 0;
                        for (const v of _liqVals) _sq += (v - _liqMean) * (v - _liqMean);
                        _liqCv = parseFloat((Math.sqrt(_sq / _liqVals.length) / _liqMean).toFixed(3));
                    }
                }
            }
            if (need('blockLiquidityMedBnb')) factors.blockLiquidityMedBnb = _liqMed;
            if (need('blockLiquidityCv')) factors.blockLiquidityCv = _liqCv;
        }

        // ── 市值 / 发行价锚族 ──
        if (need('marketCap')) {
            factors.marketCap = state.totalSupply > 0 && currentPriceBnb > 0 ? currentPriceBnb * state.totalSupply : 0;
        }
        if (need('mcapFromPeakPct')) {
            factors.mcapFromPeakPct = (state.totalSupply > 0 && currentPriceBnb > 0 && state.highestPriceBnb > 0)
                ? parseFloat((100 * (1 - currentPriceBnb / state.highestPriceBnb)).toFixed(2)) : null;
        }
        if (need('athVsLaunchPct')) {
            factors.athVsLaunchPct = (state._relHighestPriceBnb > 0 && state._relFirstPriceBnb > 0)
                ? parseFloat(((state._relHighestPriceBnb / state._relFirstPriceBnb - 1) * 100).toFixed(2)) : null;
        }
        // currentVsLaunchPct：T117 作弊重检锚推进副作用也要保持（原 _buildFactorMap 每
        // 次构建都会无条件走下方锚块）——neededKeys 未必含该键，但锚在册时现算一次
        let _curVsLaunchVal;
        const _needCurVsLaunch = need('currentVsLaunchPct');
        const _hasCheatAnchor = !!(state.tokenAddress && _cheatGatePriceAnchor && _cheatGatePriceAnchor.has(state.tokenAddress));
        if (_needCurVsLaunch || _hasCheatAnchor) {
            if (!(state._relPriceBnb > 0)) {
                _curVsLaunchVal = null;
            } else {
                const launch = _floorLaunchPriceBnb(
                    this._perTokenLaunch(state),
                    state._minRelPriceBnb || state._firstBuyPriceBnb,
                ) ?? state._relFirstPriceBnb;
                _curVsLaunchVal = (launch > 0)
                    ? parseFloat((100 * (state._relPriceBnb / launch - 1)).toFixed(2)) : null;
            }
        }
        if (_needCurVsLaunch) factors.currentVsLaunchPct = _curVsLaunchVal;
        if (_hasCheatAnchor) {
            const _anchor = _cheatGatePriceAnchor.get(state.tokenAddress);
            if (_curVsLaunchVal != null) {
                _anchor.minVsLaunch = _anchor.minVsLaunch == null ? _curVsLaunchVal : Math.min(_anchor.minVsLaunch, _curVsLaunchVal);
            }
        }
        if (need('athVsFloorPct')) {
            if (!(state._relHighestPriceBnb > 0)) {
                factors.athVsFloorPct = null;
            } else {
                const launch = _floorLaunchPriceBnb(
                    this._perTokenLaunch(state),
                    state._minRelPriceBnb || state._firstBuyPriceBnb,
                ) ?? state._relFirstPriceBnb;
                factors.athVsFloorPct = (launch > 0)
                    ? parseFloat((100 * (state._relHighestPriceBnb / launch - 1)).toFixed(2)) : null;
            }
        }
        if (need('launchConstVsPct')) {
            if (!(state._relPriceBnb > 0)) {
                factors.launchConstVsPct = null;
            } else {
                const c = _resolveLaunchPriceBnb(state.platform, state.quoteToken);
                factors.launchConstVsPct = (c > 0)
                    ? parseFloat((100 * (state._relPriceBnb / c - 1)).toFixed(2)) : null;
            }
        }
        if (need('launchMinVsFloorPct')) {
            if (!(state._minRelPriceBnb > 0)) {
                factors.launchMinVsFloorPct = null;
            } else {
                const floor = _floorLaunchPriceBnb(this._perTokenLaunch(state), state._firstBuyPriceBnb);
                factors.launchMinVsFloorPct = (floor > 0)
                    ? parseFloat((100 * (state._minRelPriceBnb / floor - 1)).toFixed(2)) : null;
            }
        }
        if (need('currentVsFloorPct')) {
            if (!(state._relPriceBnb > 0)) {
                factors.currentVsFloorPct = null;
            } else {
                const floor = _floorLaunchPriceBnb(this._perTokenLaunch(state), state._firstBuyPriceBnb);
                factors.currentVsFloorPct = (floor > 0)
                    ? parseFloat((100 * (state._relPriceBnb / floor - 1)).toFixed(2)) : null;
            }
        }
        // T402 续六 破发历史事实锚（2026-12-19 用户「破发 + bigAgeSec 大于某阈值 为门的条件」）：
        // 历史最低可靠价 vs 首笔成交价 firstPriceBnb %（<0=曾跌破首笔成交价=破发；0=首笔即最低未破发；
        // null=无可靠价/无首价 fail-open）。供 FP 臂 mm_launch_break_big_age 与 B0=0.8 bigAgeSec 合取。
        if (need('minVsFirstPricePct')) {
            if (!(state._minRelPriceBnb > 0) || !(state.firstPriceBnb > 0)) {
                factors.minVsFirstPricePct = null;
            } else {
                factors.minVsFirstPricePct = parseFloat((100 * (state._minRelPriceBnb / state.firstPriceBnb - 1)).toFixed(2));
            }
        }

        // ── 人气 / 计数 / 量 ──
        if (need('holders')) factors.holders = state.holderCount;
        if (need('holdersExDust')) factors.holdersExDust = state.holderCountExDust;
        if (need('tradeCount')) factors.tradeCount = state.tradeCount;
        if (need('buyCount')) factors.buyCount = state.buyCount;
        if (need('sellCount')) factors.sellCount = state.sellCount;
        if (need('uniqueTraderCount')) factors.uniqueTraderCount = state.uniqueTraders.size;
        if (need('buyVolumeBnb')) factors.buyVolumeBnb = state.totalBuyBnb;
        if (need('lifetimeBuyVolumeBnb') || need('lifetimeTradeVolumeBnb')) {
            const lv = this._lifetimeVolumes.get(state.tokenAddress);
            if (need('lifetimeBuyVolumeBnb')) factors.lifetimeBuyVolumeBnb = lv ? lv.buy : 0;
            if (need('lifetimeTradeVolumeBnb')) factors.lifetimeTradeVolumeBnb = lv ? lv.buy + lv.sell : 0;
        }
        if (need('freshWalletHoldPct')) {
            factors.freshWalletHoldPct = _freshProfilesInjected
                ? ((state._allHoldTokens || 0) > 0 ? parseFloat(((state._freshHoldTokens || 0) / state._allHoldTokens * 100).toFixed(2)) : 0)
                : null;
        }
        if (need('buyWallets')) factors.buyWallets = state._buyerAddresses.size;
        if (need('txVolumeU24h')) factors.txVolumeU24h = bnbUsd > 0 ? (state.totalBuyBnb + state.totalSellBnb) * bnbUsd : 0;
        if (need('tvl')) factors.tvl = bnbUsd > 0 ? state.lastFundsBnb * bnbUsd : 0;
        if (need('tradesRouterPct')) {
            factors.tradesRouterPct = state.totalBuyBnb > 0
                ? parseFloat((state.totalRouterBuyBnb / state.totalBuyBnb * 100).toFixed(2)) : 0;
        }
        if (need('gmgnRouterBuySharePct')) {
            factors.gmgnRouterBuySharePct = state.totalRouterBuyBnb > 0
                ? parseFloat((state.gmgnRouterBuyBnb / state.totalRouterBuyBnb * 100).toFixed(2)) : null;
        }
        if (need('bigBuyersCount')) factors.bigBuyersCount = state.bigBuyersCount;
        if (need('bigBuyersHeldDust')) factors.bigBuyersHeldDust = state.bigBuyersHeldDust;

        // ── 买前/入场锚锁存键 ──
        if (need('boughtByPointType')) factors.boughtByPointType = state._boughtByPointType != null ? state._boughtByPointType : null;
        if (need('entryActTotalBnb30s')) factors.entryActTotalBnb30s = state._entryActTotalBnb30s != null ? state._entryActTotalBnb30s : null;
        if (need('entryWeakZhuangShape')) factors.entryWeakZhuangShape = state._entryWeakZhuangShape != null ? state._entryWeakZhuangShape : null;
        if (need('lastExitKind')) factors.lastExitKind = state._lastExitKind != null ? state._lastExitKind : null;
        if (need('secSinceLastExit')) {
            factors.secSinceLastExit = (state._lastExitAt != null && typeof now === 'number' && Number.isFinite(now))
                ? Math.max(0, parseFloat(((now - state._lastExitAt) / 1000).toFixed(2))) : null;
        }
        if (need('rebought')) factors.rebought = state._rebought != null ? state._rebought : null;
        if (need('lastExitWeakZhuang')) factors.lastExitWeakZhuang = state._lastExitWeakZhuang != null ? state._lastExitWeakZhuang : null;

        // ── 静默 / 独舞出口 / 首块 / 捆绑节奏 ──
        if (need('quietSpanMs')) factors.quietSpanMs = state._quietSpanMs;
        if (need('quietSurgeBuyBnb')) factors.quietSurgeBuyBnb = state._quietSurgeBuyBnb;
        if (need('quietSurgeSellBnb')) factors.quietSurgeSellBnb = state._quietSurgeSellBnb;
        if (need('quietSurgeSec')) {
            factors.quietSurgeSec = state._quietSurgeStartTs !== null
                ? Math.max(0, (now - state._quietSurgeStartTs) / 1000) : null;
        }
        if (need('quietExitVsLaunchPct')) {
            if (!(state._quietExitPriceBnb > 0)) {
                factors.quietExitVsLaunchPct = null;
            } else {
                const floor = _floorLaunchPriceBnb(this._perTokenLaunch(state), state._firstBuyPriceBnb);
                factors.quietExitVsLaunchPct = (floor > 0)
                    ? parseFloat((100 * (state._quietExitPriceBnb / floor - 1)).toFixed(2)) : null;
            }
        }
        if (need('quietExitBigBuyers')) factors.quietExitBigBuyers = state._quietExitSnap ? state._quietExitSnap.big : null;
        if (need('quietExitOthersBuyBnb')) factors.quietExitOthersBuyBnb = state._quietExitSnap ? state._quietExitSnap.othersBuy : null;
        if (need('quietExitTailBuyBnbEx')) factors.quietExitTailBuyBnbEx = state._quietExitSnap ? state._quietExitSnap.tailBuyEx : null;
        if (need('quietExitEndWithSell')) factors.quietExitEndWithSell = state._quietExitSnap ? state._quietExitSnap.endSell : null;
        if (need('quietExitLatchHoldPct')) factors.quietExitLatchHoldPct = state._quietExitSnap ? state._quietExitSnap.latchHold : null;
        if (need('blockGapLe1Pct16')) {
            factors.blockGapLe1Pct16 = state._blockGapRing.length >= 2
                ? parseFloat((100 * state._blockGapRing.slice(-16).reduce((acc, g) => acc + (g <= 1 ? 1 : 0), 0) / state._blockGapRing.slice(-16).length).toFixed(2))
                : null;
        }
        if (need('blockGapLe1Pct64')) {
            factors.blockGapLe1Pct64 = state._blockGapRing.length >= 2
                ? parseFloat((100 * state._blockGapRing.reduce((acc, g) => acc + (g <= 1 ? 1 : 0), 0) / state._blockGapRing.length).toFixed(2))
                : null;
        }
        if (need('bundleBlockDensityPct')) {
            factors.bundleBlockDensityPct = state._buyBlockCount >= 4
                ? parseFloat((100 * state._bundleBlockCount / state._buyBlockCount).toFixed(2)) : null;
        }
        if (need('bundle2WalletBnbSharePct')) {
            factors.bundle2WalletBnbSharePct = state._totalBuyBlockBnb > 0
                ? parseFloat((100 * state._bundle2WalletBnb / state._totalBuyBlockBnb).toFixed(2)) : null;
        }
        if (need('bundle2WalletBnbShareWinPct')) {
            factors.bundle2WalletBnbShareWinPct = this._buyBlockWinSharePct(state);
        }
        if (need('bundle2WalletBnbShareWin32Pct')) {
            factors.bundle2WalletBnbShareWin32Pct = this._buyBlockWinSharePct(state, 32);
        }
        if (need('tradedBlkWin30s')) {
            factors.tradedBlkWin30s = this._tradedBlkWin30s(state, now);
        }
        if (need('tradedBlkWin60s')) {
            factors.tradedBlkWin60s = this._tradedBlkWin60s(state, now);
        }
        if (need('maxBlockBuyBnb')) {
            factors.maxBlockBuyBnb = state._maxBlockBuyBnb > 0 ? parseFloat(state._maxBlockBuyBnb.toFixed(4)) : 0;
        }
        if (need('top2BlockBuyBnb')) {
            factors.top2BlockBuyBnb = state._maxBlockBuyBnb > 0
                ? parseFloat((state._maxBlockBuyBnb + (state._secondBlockBuyBnb || 0)).toFixed(4)) : 0;
        }
        if (need('maxBlockDropPct')) factors.maxBlockDropPct = state._maxBlockDropPct;
        if (need('max5sRisePct')) factors.max5sRisePct = state._max5sRisePct ? parseFloat((state._max5sRisePct * 100).toFixed(2)) : 0;
        if (need('max10sDropPct')) factors.max10sDropPct = state._max10sDropPct ? parseFloat(state._max10sDropPct.toFixed(2)) : 0;
        if (need('maxTickGapSec')) factors.maxTickGapSec = state._maxTickGapSec != null ? parseFloat(state._maxTickGapSec.toFixed(2)) : null;
        if (need('maxTickGapAfter20TradesSec')) factors.maxTickGapAfter20TradesSec = state._maxTickGapAfter20TradesSec != null ? parseFloat(state._maxTickGapAfter20TradesSec.toFixed(2)) : null;
        if (need('entryBundleBuyClusters')) factors.entryBundleBuyClusters = state._entryBundleBuyClusters || 0;
        if (need('entryBundlePairGapSec')) {
            factors.entryBundlePairGapSec = state._entryBundlePairMinGapSec == null
                ? null : parseFloat(state._entryBundlePairMinGapSec.toFixed(2));
        }
        if (need('sinceLaunchTrades')) factors.sinceLaunchTrades = state._totalTrades;
        if (need('tradesPerSecSinceLaunch')) {
            factors.tradesPerSecSinceLaunch = tokenAgeSec > 0
                ? parseFloat((state._totalTrades / tokenAgeSec).toFixed(4)) : null;
        }
        if (need('firstBlockBuyShare')) {
            factors.firstBlockBuyShare = (state._firstBuyAt !== null
                && (now - state._firstBuyAt) >= this._fp.firstBlockWindowMs
                && state.totalBuyBnb > 0)
                ? state._firstBlockBuyBnb / state.totalBuyBnb
                : null;
        }
        if (need('firstBlockBuySupplyPct')) {
            factors.firstBlockBuySupplyPct = (state.totalSupply > 0 && state.firstBlockNumber !== null)
                ? parseFloat((state._firstBlockBuyTokens / state.totalSupply * 100).toFixed(4))
                : null;
        }
        if (need('firstBlockBuyAmountSharePct')) {
            factors.firstBlockBuyAmountSharePct = (state.firstBlockNumber !== null && state.totalBuyBnb > 0)
                ? parseFloat((100 * state._firstBlockBuyBnbAmount / state.totalBuyBnb).toFixed(2)) : null;
        }

        // ── 窗口地板（180s/300s）与首块急拉涨幅（共用 _wfLaunch）──
        const _needWf = needAny(_WINDOW_FLOOR_FACTOR_KEYS);
        const _needWfLaunch = _needWf || need('firstBlockRiseFromLaunchPct');
        let _wfLaunch = null;
        if (_needWfLaunch) {
            _wfLaunch = _floorLaunchPriceBnb(
                this._perTokenLaunch(state),
                state._minRelPriceBnb || state._firstBuyPriceBnb,
            ) ?? state._relFirstPriceBnb;
        }
        if (need('firstBlockRiseFromLaunchPct')) {
            factors.firstBlockRiseFromLaunchPct = (state._firstBlockLastRelPriceBnb > 0 && _wfLaunch > 0)
                ? parseFloat((100 * (state._firstBlockLastRelPriceBnb / _wfLaunch - 1)).toFixed(2)) : null;
        }
        if (_needWf) {
            const _wf = _dualWindowFloorStats(state._relPriceTrend, state._relPriceTrendLastPruned, now);
            if (need('minMcap180s')) {
                factors.minMcap180s = (state.totalSupply > 0 && _wf.min180 !== null) ? _wf.min180 * state.totalSupply : null;
            }
            if (need('minCurVs180sPct')) {
                factors.minCurVs180sPct = (_wfLaunch > 0 && _wf.min180 !== null)
                    ? parseFloat((100 * (_wf.min180 / _wfLaunch - 1)).toFixed(2)) : null;
            }
            if (need('relTrades180s')) factors.relTrades180s = _wf.cnt180;
            if (need('minMcap300s')) {
                factors.minMcap300s = (state.totalSupply > 0 && _wf.min300 !== null) ? _wf.min300 * state.totalSupply : null;
            }
            if (need('minCurVs300sPct')) {
                factors.minCurVs300sPct = (_wfLaunch > 0 && _wf.min300 !== null)
                    ? parseFloat((100 * (_wf.min300 / _wfLaunch - 1)).toFixed(2)) : null;
            }
            if (need('relTrades60s')) factors.relTrades60s = _wf.cnt60;
            if (need('priceVsMean180Pct')) {
                factors.priceVsMean180Pct = (_wf.mean180 > 0 && state.currentPriceBnb > 0)
                    ? parseFloat(((state.currentPriceBnb / _wf.mean180 - 1) * 100).toFixed(2)) : null;
            }
        }

        // ── 动量 / 趋势认知 / 有交易块窗 ──
        if (need('chg5Pct')) factors.chg5Pct = _chgOfWindow(state._relPriceTrend, 5);
        if (need('chg10Pct')) factors.chg10Pct = _chgOfWindow(state._relPriceTrend, 10);
        if (need('chg30Pct')) factors.chg30Pct = _chgOfWindow(state._relPriceTrend, 30);
        if (need('priceMa60SlopePct')) factors.priceMa60SlopePct = _priceMaSlopeOf(state._relPriceTrend);
        if (need('minMaxBlockSpan')) factors.minMaxBlockSpan = this._blockRiseLegFactors(state).minMaxBlockSpan;
        if (needAny(_TREND_COG_FACTOR_KEYS)) {
            const trendCog = this._trendCognitionFactors(state, now, _effNeeded);
            for (const k of _TREND_COG_FACTOR_KEYS) if (need(k)) factors[k] = trendCog[k];
        }
        if (needAny(['tradedBlkChg5Pct', 'tradedBlkChg10Pct', 'tradedBlkChg20Pct', 'tradedBlkCount'])) {
            const blkChg = this._tradedBlockChgFactors(state);
            if (need('tradedBlkChg5Pct')) factors.tradedBlkChg5Pct = blkChg.tradedBlkChg5Pct;
            if (need('tradedBlkChg10Pct')) factors.tradedBlkChg10Pct = blkChg.tradedBlkChg10Pct;
            if (need('tradedBlkChg20Pct')) factors.tradedBlkChg20Pct = blkChg.tradedBlkChg20Pct;
            if (need('tradedBlkCount')) factors.tradedBlkCount = blkChg.tradedBlkCount;
        }

        // ── T447 early_pullback_hold_refined 五新键（与完整路径同式）──
        if (needAny(_EARLY_PULLBACK_HOLD_FACTOR_KEYS)) {
            const _epr = this._earlyPullbackHoldFactors(state, now);
            for (const k of _EARLY_PULLBACK_HOLD_FACTOR_KEYS) if (need(k)) factors[k] = _epr[k];
        }

        // ── 活跃度滑窗 ──
        if (needAny(_ACTIVITY_FACTOR_KEYS)) {
            const activity = this._activityFactors(state, now, _effNeeded);
            for (const k of _ACTIVITY_FACTOR_KEYS) if (need(k)) factors[k] = activity[k];
        }

        // ── 出生锚定捆绑簇 ──
        if (needAny(_LAUNCH_BUNDLE_FACTOR_KEYS)) {
            const launch = this._launchBundleFactors(state);
            for (const k of _LAUNCH_BUNDLE_FACTOR_KEYS) if (need(k)) factors[k] = launch[k];
        }

        // ── 集中度分母 + 钱包环扫描族（名单 / 偏置）──
        let _posNetSum = 0;
        if (needAny(_CIRC_DEN_FACTOR_KEYS)) {
            for (const _v of state._walletNetTokens.values()) if (_v > 0) _posNetSum += _v;
        }
        const _circDen = Math.max(state._circTokens, _posNetSum);

        if (need('maxBlockBuyCircPct')) {
            let maxBlkHold = 0;
            if (state._maxBuyBlockWallets) {
                for (const w of state._maxBuyBlockWallets) {
                    const v = state._walletNetTokens.get(w);
                    if (v > 0) maxBlkHold += v;
                }
            }
            const circPct = maxBlkHold > 0 && _circDen > 0 ? maxBlkHold / _circDen * 100 : 0;
            factors.maxBlockBuyCircPct = Math.round(circPct * 10) / 10;
        }
        if (needAny(_SWEEP_BLOCK_FACTOR_KEYS)) {
            const _sweep = _sweepBlockStats(state._blockBuyWalletsAll, state._blockBuyBnbAll);
            if (need('maxBlockBuyWallets')) factors.maxBlockBuyWallets = _sweep.maxWallets;
            if (need('postSweepMedBlockBuyBnb')) factors.postSweepMedBlockBuyBnb = _sweep.medPostBuyBnb;
        }

        let _top1Net = 0;
        if (need('top1HolderSupplyPct')) {
            for (const v of state._walletNetTokens.values()) if (v > _top1Net) _top1Net = v;
        }
        const _top20Sub = [];
        let _posTotal = 0, _gmgnPos = 0, _devHoldNet = 0;
        const _hasDev = state._devWallets.size > 0;
        if (needAny(['top2HolderCircPct', 'top2HolderSupplyPct', 'top3HolderShare', 'top5HolderShare',
            'sniperHolderShare', 'gmgnUserPct', 'devHoldSupplyPct'])) {
            for (const [addr, v] of state._walletNetTokens) {
                if (v <= 0) continue;
                _posTotal += v;
                if (_hasDev && state._devWallets.has(String(addr).toLowerCase())) _devHoldNet += v;
                if ((state._walletRoutedBuyBnb.get(addr) || 0) > 0) _gmgnPos += v;
                let i = _top20Sub.length;
                while (i > 0 && _top20Sub[i - 1][1] < v) i--;
                if (i >= 20) continue;
                _top20Sub.splice(i, 0, [addr, v]);
                if (_top20Sub.length > 20) _top20Sub.pop();
            }
        }
        const _nASub = _top20Sub[0] ? _top20Sub[0][1] : 0;
        const _nBSub = _top20Sub[1] ? _top20Sub[1][1] : 0;
        if (need('top2HolderCircPct')) factors.top2HolderCircPct = _circDen > 0 ? (_nASub + _nBSub) / _circDen * 100 : 0;
        if (need('top1HolderSupplyPct')) factors.top1HolderSupplyPct = state.totalSupply > 0 ? _top1Net / state.totalSupply * 100 : null;
        if (need('devSelfBuySupplyPct')) factors.devSelfBuySupplyPct = state.totalSupply > 0 ? state._devSelfBuyTokens / state.totalSupply * 100 : null;
        if (need('devHoldSupplyPct')) factors.devHoldSupplyPct = state.totalSupply > 0 ? _devHoldNet / state.totalSupply * 100 : null;

        let famousCopyWalletCircPct = 0;
        let famousBuySharePct = 0;
        let famousHoldSharePct = 0;
        if (needAny(['famousCopyWalletCircPct', 'famousCopyWalletSupplyPct', 'famousBuySharePct', 'famousHoldSharePct'])
            && _famousCopyWallets && _famousCopyWallets.size > 0) {
            if (need('famousCopyWalletCircPct') || need('famousCopyWalletSupplyPct')) {
                let _famousNet = 0;
                for (const [addr, v] of state._walletNetTokens) {
                    if (v > _famousNet && v > 0 && _famousCopyWallets.has(addr.toLowerCase())) _famousNet = v;
                }
                famousCopyWalletCircPct = _circDen > 0 ? _famousNet / _circDen * 100 : 0;
            }
        }
        if (_famousCopyWallets && _famousCopyWallets.size > 0) {
            if (need('famousBuySharePct') && state.totalBuyBnb > 0) {
                famousBuySharePct = parseFloat(((state._famousLifetimeBuyBnb || 0) / state.totalBuyBnb * 100).toFixed(2));
            }
            if (need('famousHoldSharePct') && _posNetSum > 0) {
                let _famousHoldNet = 0;
                for (const [addr, v] of state._walletNetTokens) {
                    if (v > 0 && _famousCopyWallets.has(addr.toLowerCase())) _famousHoldNet += v;
                }
                famousHoldSharePct = parseFloat((_famousHoldNet / _posNetSum * 100).toFixed(2));
            }
        }
        if (need('famousCopyWalletCircPct')) factors.famousCopyWalletCircPct = famousCopyWalletCircPct;
        if (need('famousBuySharePct')) factors.famousBuySharePct = famousBuySharePct;
        if (need('famousHoldSharePct')) factors.famousHoldSharePct = famousHoldSharePct;

        if (need('notoriousWalletCircPct') || need('notoriousWalletSupplyPct')) {
            let notoriousWalletCircPct = 0;
            let notoriousWalletSupplyPct = 0;
            if (_notoriousWallets && _notoriousWallets.size > 0) {
                let _notNet = 0;
                for (const [addr, v] of state._walletNetTokens) {
                    if (v > 0 && _notoriousWallets.has(addr.toLowerCase())) _notNet += v;
                }
                notoriousWalletCircPct = _circDen > 0 ? _notNet / _circDen * 100 : 0;
                // T407 总供应量占比（同 famousCopyWalletSupplyPct 口径）：分母 totalSupply；
                // 缺失 → null（缺证据 fail-open——门臂两键都须有限数才判）
                notoriousWalletSupplyPct = state.totalSupply > 0 ? _notNet / state.totalSupply * 100 : null;
            }
            if (need('notoriousWalletCircPct')) factors.notoriousWalletCircPct = notoriousWalletCircPct;
            if (need('notoriousWalletSupplyPct')) factors.notoriousWalletSupplyPct = notoriousWalletSupplyPct;
        }
        if (need('cheatCrewBuyBnb')) {
            let cheatCrewBuyBnb = 0;
            if (_cheatCrewWallets && _cheatCrewWallets.size > 0) {
                for (const [addr, v] of state._buyerVolume) {
                    if (v > 0 && _cheatCrewWallets.has(addr.toLowerCase())) cheatCrewBuyBnb += v;
                }
                cheatCrewBuyBnb = Math.round(cheatCrewBuyBnb * 1e4) / 1e4;
            }
            factors.cheatCrewBuyBnb = cheatCrewBuyBnb;
        }
        if (need('famousFollowSlotMaxWallets')) {
            let mx = state._famousFollowMaxWallets || 0;
            for (const a of state._famousFollowAnchors) {
                if (a.set.size > mx) mx = a.set.size;
            }
            factors.famousFollowSlotMaxWallets = mx;
        }
        if (need('famousLifetimeBuyBnb')) factors.famousLifetimeBuyBnb = state._famousLifetimeBuyBnb || 0;
        if (need('famousLifetimeBuyN')) factors.famousLifetimeBuyN = state._famousLifetimeBuyWallets ? state._famousLifetimeBuyWallets.size : 0;
        if (need('famousParticipantWallets')) factors.famousParticipantWallets = state._famousBuyWalletsExNotorious ? state._famousBuyWalletsExNotorious.size : 0;
        if (need('smartLifetimeBuyN')) factors.smartLifetimeBuyN = state._smartLifetimeBuyWallets ? state._smartLifetimeBuyWallets.size : 0;
        if (need('famousEarlyBuySharePct')) {
            factors.famousEarlyBuySharePct = state._earlyBuyBnb > 0
                ? parseFloat(((state._earlyFamousBuyBnb || 0) / state._earlyBuyBnb * 100).toFixed(2)) : 0;
        }
        if (need('sinceLastFamousBigBuySec')) {
            factors.sinceLastFamousBigBuySec = state._famousBigBuyLastAt === null ? null
                : Number(((now - state._famousBigBuyLastAt) / 1000).toFixed(1));
        }
        if (need('recentFamousSellBnb')) factors.recentFamousSellBnb = Number(this._famousSellWindowBnb(state, now).toFixed(4));
        // T404 全史持有者块级形态因子（两门载体；与完整 _buildFactorMap 同源 helper）
        if (needAny(HOLDER_HISTORY_FACTOR_KEYS)) {
            const _hhf = this._holderHistoryFactors(state);
            for (const k of HOLDER_HISTORY_FACTOR_KEYS) if (need(k)) factors[k] = _hhf[k];
        }
        // P-20261222-0625-sellpoint-buy 当前块键（与完整路径共享 helper，逐键 Object.is 一致；Round0f +curBlockBuyBnb）
        if (needAny(_CUR_BLOCK_FACTOR_KEYS)) {
            const _curBlock = this._curBlockPriceFactors(state);
            if (need('curBlockChgPct')) factors.curBlockChgPct = _curBlock.curBlockChgPct;
            if (need('curBlockTotalBnb')) factors.curBlockTotalBnb = _curBlock.curBlockTotalBnb;
            if (need('curBlockSellSharePct')) factors.curBlockSellSharePct = _curBlock.curBlockSellSharePct;
            if (need('curBlockSellBundleDump')) factors.curBlockSellBundleDump = this._curBlockSellBundleDump(state);
            if (need('curBlockBuyBnb')) factors.curBlockBuyBnb = _curBlock.curBlockBuyBnb;
        }
        // Round0e peakcap/absorption 四键（与完整路径共享 helper，逐键 Object.is 一致）
        if (needAny(_SELLPOINT_BLOCK_EXTRA_KEYS)) {
            const _pb = this._prevBlockPriceFactors(state);
            if (need('peakMcapBnb')) factors.peakMcapBnb = this._peakMcapFactor(state);
            if (need('prevBlockSellSharePct')) factors.prevBlockSellSharePct = _pb.prevBlockSellSharePct;
            if (need('prevBlockChgPct')) factors.prevBlockChgPct = _pb.prevBlockChgPct;
            if (need('sellStreakBlocks')) factors.sellStreakBlocks = _pb.sellStreakBlocks;
        }
        // ── P-20261223-0927-mm-early-organic-absorption：新 FA 键 secSinceOrganicShape ──
        // 仅当请求本键时经同一 _noteOrganicShapeState 推进 latch 并发射（与完整路径逐位同源）。
        if (_wantOrganicShape) {
            factors.secSinceOrganicShape = this._noteOrganicShapeState(state, now, factors);
        }
        return factors;
    }

    /**
     * 因子图构建（键契约对齐 VirtualTradingEngine._buildFactors + 回迁批 1 的 68 新键）
     */
    _buildFactorMap(state, now, opts = null) {
        const _rawNeededKeys = opts && opts.neededKeys
            ? (opts.neededKeys instanceof Set ? opts.neededKeys : new Set(opts.neededKeys))
            : null;
        // P-20261223-0927-mm-early-organic-absorption：新 FA 键 secSinceOrganicShape 的有效键集——
        // 完整路径（无 opts.neededKeys）恒算并推进；opts.neededKeys 路径仅当含 secSinceOrganicShape
        // 时并入 12 个 organic 依赖键推进并发射本键；不含（含 ctl 臂）→ 原 neededKeys 原样、零额外计算零状态变化。
        const _needOrganicShape = !_rawNeededKeys || _rawNeededKeys.has('secSinceOrganicShape');
        const _neededKeys = (_rawNeededKeys && _needOrganicShape)
            ? new Set([..._rawNeededKeys, ..._ORGANIC_SHAPE_DEPENDENCY_KEYS])
            : _rawNeededKeys;
        const _need = (k) => !_neededKeys || _neededKeys.has(k);
        const _needAny = (ks) => !_neededKeys || ks.some((k) => _neededKeys.has(k));
        const bnbUsd = state.lastImpliedBnbUsd || 0;
        const currentPriceBnb = state.currentPriceBnb || 0;
        const firstPriceBnb = state.firstPriceBnb || currentPriceBnb;
        const currentPrice = bnbUsd > 0 ? currentPriceBnb * bnbUsd : 0;
        const firstPrice = bnbUsd > 0 ? firstPriceBnb * bnbUsd : 0;

        // age：分钟（契约口径：创建时间锚点，非收集时间）
        const age = state.createdAtMs ? (now - state.createdAtMs) / 60000 : 0;
        // tokenAgeSec：秒（同一 createdAtMs 锚点；秒级买窗 condition 用）
        const tokenAgeSec = state.createdAtMs ? (now - state.createdAtMs) / 1000 : 0;
        // T149 sinceFirstTradeSec：距首笔可靠买价的秒数（ladder v23 首两波门年龄
        // 因子——「当前距离第一个交易的时间」用户裁定；null=未见首买 fail-closed
        // 裸比较恒 false → 首两波门不因年龄放行=宁拦；与 tokenAgeSec（创建锚）刻意
        // 分开——创建晚交易的票首两波组织性进场窗随交易起点而非创建起点）
        const sinceFirstTradeSec = state._firstTradeAtMs > 0 ? (now - state._firstTradeAtMs) / 1000 : null;

        // ── preFilter：未持仓且 age 落在【全部】买策略区间并集外 → 跳过因子构建（纯提效）──
        // 阈值由引擎从各买腿 condition AST 提取注入（setPreFilter）；严格小于下界/严格
        // 大于上界才跳过，对 < 与 <= operator 都不漏买（边界值交回 condition 评估——age
        // 与 condition 里的 age 是同一算式产物，出区间 ⇒ AND 链 condition 必 false）。
        // 持仓 token（_positions 非空）永不跳过——卖腿/止损需实时因子
        if (this._preFilter && state._positions.size === 0) {
            const inAnyRange = this._preFilter.some(r => !(age < r.minAgeMinutes || age > r.maxAgeMinutes));
            if (!inAnyRange) {
                this._preFilterSkipped++;
                return null;
            }
        }

        // earlyReturn / riseSpeed：BNB 比值（=USD 比值，免汇率）
        let earlyReturn = 0;
        if (firstPriceBnb > 0 && currentPriceBnb > 0) {
            earlyReturn = ((currentPriceBnb - firstPriceBnb) / firstPriceBnb) * 100;
        }
        const riseSpeed = age > 0 ? earlyReturn / age : 0;

        let drawdownFromHighest = 0;
        if (state.highestPriceBnb > 0 && currentPriceBnb > 0) {
            drawdownFromHighest = ((currentPriceBnb - state.highestPriceBnb) / state.highestPriceBnb) * 100;
        }

        // ═══ 回迁批 1：H 组推进（先推进后读取，对齐母版顺序）═══
        // peakProfitPct running max（全 positions，可靠价链）
        for (const _pos of state._positions.values()) {
            if (_pos.buyPriceBnb > 0 && state._relPriceBnb > 0) {
                const _profitPct = ((state._relPriceBnb - _pos.buyPriceBnb) / _pos.buyPriceBnb) * 100;
                if (_profitPct > _pos.peakProfitPct) _pos.peakProfitPct = _profitPct;
            }
        }

        // 顶层持仓因子 = 最新仓（契约口径：token.buyPrice 单槽覆写语义）
        let positionFactors = {
            buyPrice: 0,
            buyPriceBnb: 0,
            buyTime: null,
            buySignalAt: null,
            buyExecutedAt: null,
            buyExecutedPriceBnb: null,
            holdDuration: 0,
            realHoldDuration: 0,
            profitPercent: 0,
            highestPriceSinceLastBuy: null,
            highestPriceSinceLastBuyBnb: 0,
            drawdownFromHighestSinceLastBuy: null,
            peakMarketCapSinceLastBuy: null,
            entryMarketCap: null,
            entryActTotalBnb30s: null,
            highestHolderCountSinceLastBuy: null,
            holderDrawdownFromHighestSinceLastBuy: null,
            peakProfitPct: null,
            secSincePeak: null,
            // T107 持仓期化三键（2026-11-09）：未持仓 → null fail-closed
            //（_positionFactors 持仓票覆盖；旧 token 全生命口径已退役）
            mcapPeakBnb: null,
            secSinceMcapPeak: null,
            mcapRiseHalfSec: null,
            // T323 续二：未持仓 → null fail-closed（首达 40 时票龄——持仓期键）
            tokenAgeAtMcap40Sec: null,
            // T133 famous near_launch 入场差值（未持仓 → null fail-closed）
            sinceEntryFamousNearLaunchBuys: null,
            // T136 金额差值（未持仓 → null fail-closed）
            sinceEntryFamousNearLaunchBuyBnb: null,
            // T161 famous 发行价上方域三键（未持仓 → null fail-closed）
            sinceEntryFamousLaunchZoneBuyBnb: null,
            sinceEntryFamousLaunchZoneSellBnb: null,
            sinceEntryFamousLaunchZoneNetBnb: null,
            // T147 等额捆绑簇差值（未持仓 → null fail-closed）
            sinceEntryEqualBundleWallets: null,
            // T443 买入后小额捆绑砸盘事件（未持仓 → null/0 fail-closed）
            secSinceEntrySmallSellBundle: null,
            entrySmallSellBundleWallets: 0,
        };
        if (state._lastPositionKey && state._positions.has(state._lastPositionKey)) {
            positionFactors = this._positionFactors(
                state, state._positions.get(state._lastPositionKey), now);
        }

        // ═══ 回迁批 2.6：市场截面快照（模块级单例分钟桶 memo；未 feed → null → 5 键全 null）═══
        const _mkt = _needAny(_MARKET_SNAPSHOT_FACTOR_KEYS) ? this._getMarketSnapshot(now) : null;

        // ═══ 回迁批 1：读取时聚合族（pumpfun 模式，避免 per-tick 全遍历）═══

        // 单趟合并（2026-10-15 批次 5b）：P 组 top3/top5 + GMGN 实时占比 + sniper top20
        // 旧实现三趟全遍历 _walletNetTokens——本段合一（bigHolder 遍 _buyerVolume / K 组遍
        // 双边地址集是不同 map 保持独立）。top20 槽无条件构建（P 组 top3/top5 从降序前缀
        // 派生：值多重集合与五变量插入排序恒同——两算法均严格 > 稳定插入，仅消费值求和，
        // 降序左结合同序 → bit 一致）；_posTotal/_gmgnPos/_sum20/_sumSn 累加链次序逐字保持
        // P 组口径：净持仓集中度（v<=0 跳过——净口径免疫拆单；wallet 口径 _walletNetTokens
        // ——trader 口径下 GMGN 盘全员合并成单一巨户，集中度虚高）
        const _top20 = [];
        let _posTotal = 0, _gmgnPos = 0, _devHoldNet = 0; // T304：dev 钱包集合正净持仓合计（同循环累加，序无关）
        const _hasDev = state._devWallets.size > 0;
        if (_needAny(['top2HolderCircPct', 'top2HolderSupplyPct', 'top3HolderShare', 'top5HolderShare',
            'sniperHolderShare', 'gmgnUserPct', 'devHoldSupplyPct'])) {
            for (const [addr, v] of state._walletNetTokens) {
                if (v <= 0) continue;
                _posTotal += v;
                if (_hasDev && state._devWallets.has(String(addr).toLowerCase())) _devHoldNet += v;
                if ((state._walletRoutedBuyBnb.get(addr) || 0) > 0) _gmgnPos += v;
                let i = _top20.length;
                while (i > 0 && _top20[i - 1][1] < v) i--;
                if (i >= 20) continue;
                _top20.splice(i, 0, [addr, v]);
                if (_top20.length > 20) _top20.pop();
            }
        }
        const _nA = _top20[0] ? _top20[0][1] : 0;
        const _nB = _top20[1] ? _top20[1][1] : 0;
        const _nC = _top20[2] ? _top20[2][1] : 0;
        const _nD = _top20[3] ? _top20[3][1] : 0;
        const _nE = _top20[4] ? _top20[4][1] : 0;
        const _holderTop3 = _nA + _nB + _nC;
        const _holderTop5 = _nA + _nB + _nC + _nD + _nE;

        // GMGN 用户实时占比（2026-10-14 小王子案用户裁定）：Σ(GMGN 用户 net>0)/Σ(net>0)×100，
        // 量加权——公式与 TPA 门 _gmgnShareStats 逐字一致。此处每 tick 实时重算。
        // ★TPA 重构 2026-11-29 起恒可算（routed map 恒维护——此前无 TPA 段实验恒 null 的
        // 语义已废止；条件串引用本键须带 IS NULL 臂的存量实验，行为从 null→数值，见台账）
        let _gmgnUserPct = _posTotal > 0 ? Number(((_gmgnPos / _posTotal) * 100).toFixed(2)) : 0;

        // 名单因子（回迁批 3.3）：sniperHolderShare = top20 净持仓中 sniper 占比×100
        // （分母=_sum20 top20 净和【非 totalSupply】——母版口径；creator 豁免；
        //   名单 null 或 _sum20<=0 → null fail-closed=引用键的门不放行）
        let _sniperHolderShare = null;
        if (_need('sniperHolderShare') && _sniperWallets) {
            let _sum20 = 0, _sumSn = 0;
            for (const [addr, v] of _top20) {
                _sum20 += v;
                if (addr !== state.creatorAddress && _sniperWallets.has(addr)) _sumSn += v;
            }
            if (_sum20 > 0) _sniperHolderShare = _sumSn / _sum20 * 100;
        }

        // 大户群体（W = 累计买入 >= bigHolderMinCumBuyBnb）：present=严格净持仓>0
        let _bhTotal = 0, _bhPresent = 0;
        let _bhShareTok = 0;
        if (_needAny(_BIG_HOLDER_FACTOR_KEYS)) {
            for (const [_addr, _vol] of state._buyerVolume) {
                if (_vol < this._fp.bigHolderMinCumBuyBnb) continue;
                _bhTotal++;
                const _net = state._walletNetTokens.get(_addr) || 0;
                if (_net > 0) {
                    _bhPresent++;
                    _bhShareTok += _net;
                }
            }
        }

        // K 组：对敲重叠（双边地址并集上的两栖占比；量口径抗人头稀释）
        // 两趟无分配遍历（2026-10-15 批次 5a）：旧 new Set([...buyers,...sellers]) 物化
        // 并集每 build 一次纯分配浪费。迭代序与旧 Set 迭代序恒同（buyers 插入序 →
        // sellers 中非 buyer 插入序），_v 取值表达式逐字不变 → 浮点加法链 bit 一致；
        // 并集大小=计数。依赖键集不变式 _buyerVolume≡_buyerAddresses /
        // _sellerVolume≡_sellerAddresses（processTick 同点成对写）
        let counterpartyOverlapRate = 0, counterpartyOverlapVolume = 0;
        if (_needAny(_COUNTERPARTY_FACTOR_KEYS)) {
            let _overlap = 0, _unionCount = 0, _unionVol = 0, _interVol = 0;
            for (const _addr of state._buyerAddresses) {
                const _v = (state._buyerVolume.get(_addr) || 0) + (state._sellerVolume.get(_addr) || 0);
                _unionCount++;
                _unionVol += _v;
                if (state._sellerAddresses.has(_addr)) {
                    _overlap++;
                    _interVol += _v;
                }
            }
            for (const _addr of state._sellerAddresses) {
                if (state._buyerAddresses.has(_addr)) continue; // 两栖地址已入第一趟
                const _v = (state._buyerVolume.get(_addr) || 0) + (state._sellerVolume.get(_addr) || 0);
                _unionCount++;
                _unionVol += _v;
            }
            if (_unionCount > 0) {
                counterpartyOverlapRate = _overlap / _unionCount;
                counterpartyOverlapVolume = _unionVol > 0 ? _interVol / _unionVol : 0;
            }
        }

        // 秒级桶 RSI（墙钟秒收盘，空秒跳过；观察层快照键）
        let rsi14Sec = null;
        if (_need('rsi14Sec') && state._secCloses.length >= 2) {
            rsi14Sec = this._rsi(state._secCloses, 14);
        }
        // 宽 bar（5m）RSI Rt 版（E5 卖侧，DB 现役引用）：闭合序列拼当前未闭合 bar close
        // （rich-js 实时触发口径：最后一根进行中、close=最新可靠价，不等收盘）。warmup：RSI9 需
        // 10 根闭合 5m bar≈首 tick 后 50min——正是 fail-closed 的前期窗口
        let rsi9Bar5mRt = null;
        if (_need('rsi9Bar5mRt') && state._bar5mCloses.length >= 2 && state._bar5mCurrent !== null) {
            const _rt5 = state._bar5mCloses.concat([state._bar5mCurrent.close]);
            rsi9Bar5mRt = this._rsi(_rt5, 9);
        }

        // P2c 单趟扫描（2026-10-12 回测性能案）：本函数内原先多个消费方各自遍历
        // _recentTicks（5min 窗过滤、crashSpeed 窗高点、risePct5m 谷、trend
        // reliable 提取）合并为一趟；rise 的 buyTs 在此提前解析（纯读 state._positions）
        let _rsBuyTs = 0;
        let _scan = null;
        if (_needAny(_SCAN_RECENT_FACTOR_KEYS)) {
            const _rsPos = state._lastPositionKey ? state._positions.get(state._lastPositionKey) : null;
            _rsBuyTs = Number(_rsPos?.buyTime) || 0;
            _scan = this._scanRecentTicks(state, now, _rsBuyTs);
        }

        // 近期砸速 %/s：crashSpeedWindowMs 窗内自「窗内高点」的下跌速度。无暴跌/横盘/
        // 反弹收复 → 0（2026-10-22 用户裁定去 NULL：无暴跌=速度 0，门侧裸比较
        // crashSpeedPctPerSec > -10 放行与原 IS NULL 臂逐输入等价）。
        // 分母钳 >= crashSpeedMinDtMs/1000 防同块毫秒连砸把速度放大到不可解释量级。
        // 现价用 _relPriceBnb（母版 currentPriceUsd 本身就是可靠价链产物）。
        let crashSpeedPctPerSec = 0;
        if (_scan) {
            const _wh = _scan.csWh, _whT = _scan.csWhT;
            if (_wh > 0 && _whT > 0 && now > _whT) {
                const _ddW = ((state._relPriceBnb - _wh) / _wh) * 100;
                if (_ddW < 0) {
                    crashSpeedPctPerSec = _ddW / Math.max((now - _whT) / 1000, this._fp.crashSpeedMinDtMs / 1000);
                }
            }
        }

        // 针臂原料（E5 卖侧，rich-js RiseSpeed tick 模式搬运）：5min 窗谷→现价涨幅+速度。
        // 持仓口径（E5b 修正）：窗下界 = max(now-5min, 买入时间)——谷/tick 计数只取买入后。
        // 市场口径（含买前涨幅）+ 动量买门会在买入瞬间即成立 → 100% 秒卖（E5 实测 4 轮
        // 全部 hold 0-2s 被 P2 猛档全清）；rich-js 原版语义本就是「持仓期间的拉升针」。
        // 买入时间取最新仓（_lastPositionKey，与顶层 buyPrice 族因子同口径）；无仓/
        // 无有效 buyTime → null fail-closed（买腿评估期天然 null，零污染）。
        // 谷用 <=（最近触及——防横盘反复触谷稀释 elapsed）；现价=_relPriceBnb（可靠价，
        // 尘价不触发）；窗内可靠 tick 不足 riseMinTicks → null fail-closed（买入后头几个
        // tick 不构成针）；速度分母钳 riseMinElapsedMin（谷=最新 tick 时防除零）。
        // risePct5m 可为负（现价贴谷）——条件都是 > 阈值，fail-closed 方向安全。
        let risePct5m = null, riseVel5m = null;
        if (_scan) {
            const _buyTs = _rsBuyTs;
            if (_buyTs > 0) {
                const _trough = _scan.riseTrough, _troughTs = _scan.riseTroughTs, _rn = _scan.riseRn;
                if (_rn >= this._fp.riseMinTicks && _trough > 0 && _troughTs > 0
                    && state._relPriceBnb > 0) {
                    risePct5m = (state._relPriceBnb / _trough - 1) * 100;
                    const _elapsedMin = Math.max((now - _troughTs) / 60000, this._fp.riseMinElapsedMin);
                    riseVel5m = risePct5m / _elapsedMin;
                }
            }
        }


        // 交易活跃度滑窗（act* 8 键，2026-10-15；取代已删的 cycle 分桶路由）
        const activity = _needAny(_ACTIVITY_FACTOR_KEYS)
            ? this._activityFactors(state, now, _neededKeys) : _ACTIVITY_FACTOR_EMPTY;
        // T293 最后一分钟超小额买单簇两键（FP64 tiny_buy_crowd 判据源）：活动环纯读，一次遍历
        const tinyBuyCrowd = _needAny(_TINY_BUY_CROWD_FACTOR_KEYS)
            ? this._tinyBuyCrowdFactors(state, now) : { count: 0, tinySharePct: null };
        // T245 上涨趋势认知 7 键（2026-11-28 计划）：纯读聚合零新状态——一次 zigzag
        // 摆动检测派生（趋势长度/均匀性/发出后回调/明确性强化）；null=缺证据 fail-closed
        const trendCog = _needAny(_TREND_COG_FACTOR_KEYS)
            ? this._trendCognitionFactors(state, now, _neededKeys)
            : { riseLegSec: null, surgeStartSec: null, riseLegAmplPct: null, riseConcentrationPct: null,
                riseConcentrationEndPct: null, launchPullbackN: null, launchMaxPullbackPct: null,
                riseLegStartVsFirstPct: null, riseLegTailJumpSharePct: null, swingDirSwitchN: null,
                tradedBlkConcPct: null, fallLegSec: null, fallLegDepthPct: null,
                fallLegSecAfterEntry: null, fallLegDepthPctAfterEntry: null, fallLegMaxDrop3sPct: null,
                legMaxGapSec: null, legGapRatioPct: null, legPreGapBuyBnb: 0, legPostGapBuyBnb: 0,
                legPrePostBuyRatioPct: null };
        const flexFall = _needAny(_FLEX_FALL_FACTOR_KEYS)
            ? this._flexFallLegFactors(state, now)
            : { fallLegSecFlex: null, fallLegDepthPctFlex: null, fallLegSecFlexAfterEntry: null, fallLegDepthPctFlexAfterEntry: null };
        const blockRiseLeg = _need('minMaxBlockSpan')
            ? this._blockRiseLegFactors(state) : { minMaxBlockSpan: null };
        const blkChg = _needAny(['tradedBlkChg5Pct', 'tradedBlkChg10Pct', 'tradedBlkChg20Pct', 'tradedBlkCount'])
            ? this._tradedBlockChgFactors(state)
            : { tradedBlkChg5Pct: null, tradedBlkChg10Pct: null, tradedBlkChg20Pct: null, tradedBlkCount: 0 };

        // 滚动净买窗两键（T77 MUSK2028 案 W=10s；OR 臂早进场载体）
        const netBuyWin = _needAny(_NET_BUY_WIN_FACTOR_KEYS)
            ? this._netBuyWinFactors(state)
            : { tradesNetBuyShortWinBnb: 0, tradesNetBuyRatioShortWin: null, tradesNetBuyRatioLongWin: null };
        // T388 块窗净额失衡度（mm_heavy_sell_pressure 臂新判据键；先算成标量再写普通键）
        const _blkNetBuyRatioVal = _need('blkNetBuyRatioPct') ? this._blkNetBuyRatioPct(state) : null;

        // ── T91a 流通分母口径修复（2026-10-28 孙权 0x3b1b…7777 top3=114% 案用户裁定
        //    「无论如何都要解决大于 100 的问题」）：全部 ÷circ 键的分母统一取
        //    max(_circTokens, Σ正净持仓)。病根：零买入纯卖出钱包（flap 税币接收方/
        //    初始筹码分配——Sell 事件在、Buy 事件永无）把 _circTokens=Σ买−Σ卖 压到
        //    低于真实在外筹码（孙权 40 纯卖钱包 Σ−226M≈22.6% 供给，fire 前拦截窗
        //    top3 虚高 114 拦 163s）。恒等式：所有 ÷circ 键分子只计正净持仓
        //    （top1/名单族/块簇并集/even 并集 ⊆ Σ正净持仓）→ 分母取 max 后恒 ≤100；
        //    正常票（无纯卖钱包）Σnet(买入钱包)=circ ⇒ Σ正 ≤ circ ⇒ max 恒取
        //    circ = 逐输入 bit 不变（four.meme 全量历史键值零扰动）。读取点单趟求和
        //    序无关（_walletNetTokens 任意序收敛前提同 top1），写点零改动 ──
        let _posNetSum = 0;
        if (_needAny(_CIRC_DEN_FACTOR_KEYS)) {
            for (const _v of state._walletNetTokens.values()) if (_v > 0) _posNetSum += _v;
        }
        const _circDen = Math.max(state._circTokens, _posNetSum);

        // 同 block 首买簇捆绑检测（bundle* 6 键，2026-10-16 BITCAT 案；Phase 1 纯观察键）
        const bundle = (() => {
            if (_neededKeys) {
                const _needBundleFull = _neededKeys.has('bundleClusterSize')
                    || _neededKeys.has('bundleClusterSharePct')
                    || _neededKeys.has('bundleClusterAmountRatio')
                    || _neededKeys.has('bundleClusterEvenGap')
                    || _neededKeys.has('bundleClusterSameTrader')
                    || _neededKeys.has('bundleClusterHoldCircPct')
                    || _neededKeys.has('top2BundleClusterHoldCircPct')
                    || _neededKeys.has('top3BundleClusterHoldCircPct')
                    || _neededKeys.has('evenClusterHoldCircPct')
                    || _neededKeys.has('evenClusterWallets')
                    || _neededKeys.has('evenClusterGroups');
                if (!_needBundleFull) {
                    if (!_neededKeys.has('maxBlockBuyCircPct')) return _BUNDLE_CLUSTER_ZERO;
                    let maxBlkHold = 0;
                    if (state._maxBuyBlockWallets) {
                        for (const w of state._maxBuyBlockWallets) {
                            const v = state._walletNetTokens.get(w);
                            if (v > 0) maxBlkHold += v;
                        }
                    }
                    const circPct = maxBlkHold > 0 && _circDen > 0 ? maxBlkHold / _circDen * 100 : 0;
                    return { ..._BUNDLE_CLUSTER_ZERO, maxBlockBuyCircPct: Math.round(circPct * 10) / 10 };
                }
            }
            return this._bundleClusterFactors(state, now, _circDen);
        })();

        // T236 缓慢发育点位捆绑平均交易额（2026-11-24 用户提案第三刀；纯读无副作用）
        const bundledAvg = _needAny(_BUNDLED_AVG_FACTOR_KEYS)
            ? this._bundledAvgTradeFactors(state, now) : { winBuyBnb: 0, effBuyers: 1 };

        // 出生锚定捆绑簇（launch* 4 键，2026-10-17 Agentum 案方向 C；出窗后恒返回冻结快照）
        const launch = _needAny(_LAUNCH_BUNDLE_FACTOR_KEYS)
            ? this._launchBundleFactors(state) : _LAUNCH_BUNDLE_ZERO;

        // T302 回撤（2026-12-05 用户裁定）：T259d「creator 预留筹码并入」整链退场——回填键
        // creatorReserveRaw 实为 dev 创建交易内的自买量（同交易内有 TokenBought/TokenPurchase
        // 事件=有 tick，本就在 _walletNetTokens 里），并入=同一笔筹码计两次、且 dev 卖出后仍按
        // 创建时的量静态计入。下四键恒为纯池内买家净持仓口径（= 实时/虚拟路径一直以来的值）。
        // ⚠本口径不跟踪普通转账（同伙钱包间归集/分发不是买卖事件、不进 tick）。

        // TOP1 持仓集中度（2026-10-16 用户裁定：门键，单巨鲸/团伙囤筹拦截；
        // maxBlockBuyCircPct 的存量替代——不受「早期流通分母小」的流量假象污染）：
        // 链上买入者最大净持仓 ÷ 流通(_circTokens)×100。口径注意：creator 预 mint 无
        // buy tick 不进 _walletNetTokens（测的是交易者集中度非全持有人）；负净持仓
        // （净卖者）自然出局；单趟扫 max 序无关（_walletNetTokens 任意序收敛前提）
        let _top1Net = 0;
        if (_need('top1HolderCircPct') || _need('top1HolderSupplyPct')) {
            for (const v of state._walletNetTokens.values()) if (v > _top1Net) _top1Net = v;
        }
        const top1HolderCircPct = _circDen > 0 ? _top1Net / _circDen * 100 : 0;

        // T92 top2 持有人门（2026-10-29 BI/Meecot 迟买案用户裁定「top2 块簇门改为
        // top2 持有者的门」）：前两大净持仓**合计** ÷ 同一 _circDen ×100——与 top1 同
        // 口径同分母，恒 ≥ top1HolderCircPct、恒 ≤100（T91a 恒等式：分子 ⊆ Σ正净 ⊆
        // 分母）。原料复用上方 top20 降序前缀 _nA/_nB（与 _top1Net 单趟扫 max 的
        // bit 一致性=top20 段注释不变量，仅消费值求和序无关）；<2 个正持仓持有人时
        // _nB=0 退化=top1 值（bundle top2「不足两块退化 top1」同款语义）；0=有证据
        // 零值非 null；负净持仓（净卖者）自然出局（_walletNetTokens 口径同 top1）
        const top2HolderCircPct = _circDen > 0 ? (_nA + _nB) / _circDen * 100 : 0;

        // 前 1/2 大净持仓占**总量**比例（2026-10-29 用户裁定「先新增占总量比例的因子
        // 再观察一段时间」，纯观察键不进条件串，阈值待票池分布裁定——T74/T76 先例）：
        // 与 top1/top2HolderCircPct 同分子（_top1Net / _nA+_nB），分母换 state.totalSupply
        // （TokenCreate 终态；flap/gang 恒 1e9）。动机：早期流通分母小，circ 口径占比
        // 天然虚高（Binancians 0x04c1…7777 早期窗 top1 50-63/top2 79-99 全因流通未铺开），
        // supply 口径度量「买到总量的多大比例」不受流通进度污染。supply 缺失(=0) → null
        // （marketCap/shares 族同惯例 fail-closed）；恒 ≤ 同名 circ 键（supply ≥ _circDen）；
        // 恒 ≤100（正净钱包持仓源自池内买入，Σ正净 ⊆ 池累计流出 ≤ supply）
        const top1HolderSupplyPct = state.totalSupply > 0 ? _top1Net / state.totalSupply * 100 : null;
        const top2HolderSupplyPct = state.totalSupply > 0 ? (_nA + _nB) / state.totalSupply * 100 : null;

        // ═══ T304 dev 筹码两键（2026-12-05 用户裁定「两处都落」）═══
        //   devSelfBuySupplyPct = 创建交易内 dev 自买 token ÷ totalSupply×100（单调累计、不随卖出回退）
        //   devHoldSupplyPct    = dev 钱包集合（creator ∪ 创建交易内买入钱包）当前正净持仓合计
        //                         ÷ totalSupply×100（随 dev 卖出下降；清仓=0）
        //   依据（T302 续三/续四，现行三窗持续上涨 208 票 / 历史 260 票）：旧口径 top1/top2 的判别力来自
        //   修正项把 dev 创建时自买叠进持仓——「dev 创建时自买 ≥7.5% ∧ 到买点仍未清仓」现行 25 张 /
        //   历史 31 张零大赢、嵌套留一窗 p 0.007 / 0.003；纯持仓集中度不区分最大持仓者是谁（非 dev
        //   大户持有多不预测亏损）。分母缺失（totalSupply=0）→ null；无创建交易信息 / dev 未自买
        //   → 0（有证据零值）。⚠不跟踪普通转账（同伙钱包间归集 / 分发不是买卖事件——tick 口径
        //   的固有边界，与 top1/top2 四键同）。
        const devSelfBuySupplyPct = state.totalSupply > 0 ? state._devSelfBuyTokens / state.totalSupply * 100 : null;
        const devHoldSupplyPct = state.totalSupply > 0 ? _devHoldNet / state.totalSupply * 100 : null;

        // 最大跟单钱包持仓（2026-10-16 FLY 案用户正式方案）：名单钱包（协同簇：持续有
        // 跟单、同步买/卖）在当前票的**单钱包最大**净持仓 ÷ 流通 ×100。刻意取 max 而非
        // 名单合计——热门票聪明钱都参与，合计误伤；单钱包持仓才反映控盘度（FLY：0xbf00
        // 单持 ~25%+镜像 22%，一砸砸死）。名单 null → 恒 null（fail-closed：门
        // maxCopyWalletHolderCircPct < 20 恒 false=拒买）；空 Set → 0 放行。键域小写
        // （scan 脚本 toLowerCase 落盘；_walletNetTokens 键=wallet=sender||trader 原样，
        // 命中侧 toLowerCase 对齐）。纯读单趟扫 max，序无关（乱序 parity 同 top1 前提）
        let maxCopyWalletHolderCircPct = null;
        if (_need('maxCopyWalletHolderCircPct') && _copyWallets) {
            let _maxCopyNet = 0;
            for (const [addr, v] of state._walletNetTokens) {
                if (v > _maxCopyNet && v > 0 && _copyWallets.has(addr.toLowerCase())) _maxCopyNet = v;
            }
            maxCopyWalletHolderCircPct = _circDen > 0 ? _maxCopyNet / _circDen * 100 : 0;
        }

        // 极著名钱包单钱包最大净持仓（2026-10-18 币安人生案用户点名）：与上键同公式
        // 换名单=用户点名集合（被跟单特别重，跟单大军放大控盘度）→ 单独更紧的门
        // （<15，主门 20 不变）。名单未加载/未启用（文件缺失或空集合）/无命中 → 0
        // （2026-10-22 用户裁定去 NULL「最低是 0」：0 < 15 放行与原 IS NULL 臂逐输入
        // 等价，条件串裸比较不再带 IS NULL 前置臂）。
        let famousCopyWalletCircPct = 0;
        let famousCopyWalletSupplyPct = 0;
        // T221 famous 跟单拥挤键（全生命周期单调 max——写时累积见 _noteFollowCrowd；
        // 「看到了就不敢上」=污点不洗：0x2a05 案簇 t+23s/fire t+411s 读环 6min 保留
        // 会剪掉故不走读环。读点=max(已并入〔锚逐出时〕, 活跃锚)——活跃锚数 ≤16
        // O(16) 读；0=无 famous 买/名单未启用 fail-open）
        const famousFollowSlotMaxWallets = (() => {
            let mx = state._famousFollowMaxWallets || 0;
            for (const a of state._famousFollowAnchors) {
                if (a.set.size > mx) mx = a.set.size;
            }
            return mx;
        })();
        // famous_departure_pit（PT37）臂 A 键：famous 名单全史累计买入额（「参与过」
        // 口径单调累计；0=无命中/名单未启用 fail-open——与 famousCopyWalletCircPct
        // <= 1 联立=参与过但基本离场，单用不构成证据）
        const famousLifetimeBuyBnb = state._famousLifetimeBuyBnb || 0;
        // PT39（2026-11-25 用户裁定）：famous 全史参与钱包数（独立地址单调累计；
        // 0=无命中 fail-open）——famous ≥5 票豁免 p18 锚买盘门
        const famousLifetimeBuyN = state._famousLifetimeBuyWallets ? state._famousLifetimeBuyWallets.size : 0;
        // T280d 剔 notorious 后的 famous 参与钱包数（0=无命中 fail-open——同 famousLifetimeBuyN 族）
        const famousParticipantWallets = state._famousBuyWalletsExNotorious ? state._famousBuyWalletsExNotorious.size : 0;
        // PT43（2026-11-25 用户裁定）：smart 名单全史参与钱包数（0=无命中 fail-open）
        const smartLifetimeBuyN = state._smartLifetimeBuyWallets ? state._smartLifetimeBuyWallets.size : 0;
        // T222 臭名昭著钱包总流通持仓占比（2026-11-23 用户点名「真的用户看到就想
        // 躲的钱包」首个=bf00 大割）：集合钱包**合计**正净持仓 ÷ 流通(_circDen)
        // ×100——合计口径（集合=一个团伙印象的整体，与 sybil 簇同构非单钱包 max）。
        // 0 语义：名单未启用/空/无命中 → 0 放行（「持仓不多还行」=0 与放行同侧；
        // 负净持仓自然出局——只计正持仓，净卖光的地址不占额度）
        let notoriousWalletCircPct = 0;
        // T407 臭名昭著钱包总供应量持仓占比（同 famousCopyWalletSupplyPct 口径）：
        // 同一分母族新键——集合钱包合计正净持仓 ÷ totalSupply ×100；0 语义同流通版
        //（名单未启用/空/无命中 → 0 放行），totalSupply 缺失 → null（缺证据 fail-open）
        let notoriousWalletSupplyPct = 0;
        if ((_need('notoriousWalletCircPct') || _need('notoriousWalletSupplyPct'))
            && _notoriousWallets && _notoriousWallets.size > 0) {
            let _notNet = 0;
            for (const [addr, v] of state._walletNetTokens) {
                if (v > 0 && _notoriousWallets.has(addr.toLowerCase())) _notNet += v;
            }
            notoriousWalletCircPct = _circDen > 0 ? _notNet / _circDen * 100 : 0;
            notoriousWalletSupplyPct = state.totalSupply > 0 ? _notNet / state.totalSupply * 100 : null;
        }
        if (_needAny(['famousCopyWalletCircPct', 'famousCopyWalletSupplyPct', 'famousBuySharePct', 'famousHoldSharePct'])
            && _famousCopyWallets && _famousCopyWallets.size > 0) {
            let _famousNet = 0;
            if (_need('famousCopyWalletCircPct') || _need('famousCopyWalletSupplyPct')) {
                for (const [addr, v] of state._walletNetTokens) {
                    if (v > _famousNet && v > 0 && _famousCopyWallets.has(addr.toLowerCase())) _famousNet = v;
                }
                famousCopyWalletCircPct = _circDen > 0 ? _famousNet / _circDen * 100 : 0;
                // T220 famous 总供应占比**观察键**（2026-11-23 0x37d131 案 bf00 持
                // 6.95% supply / 22.94% 流通〔小流通盘放大〕提出、3%/5% 帽随金鲨号案
                // 否证不立法——0x7a2363a4 持 9.81% 是最大赢家；按钱包分离同样无结论
                // 〔bf00 三票结局混杂〕，用户裁定「针对某个钱包的策略还有点早」先不搞。
                // 只发键不进门，供复盘：supply 口径=绝对筹码垄断不随流通收缩虚高）。
                // 0 语义同流通版（名单空/无命中 → 0 放行）；totalSupply 缺失 → 0
                famousCopyWalletSupplyPct = state.totalSupply > 0 ? _famousNet / state.totalSupply * 100 : 0;
            }
        }
        // ── T299 续五 famous 占比两键（2026-12-04 用户「对 famous，也可以计算当前持仓比例」
        //    +「famous 占比 >20% … 也可以上」；做市买点「famous 占比特别大」极端控制的载体）──
        //    famousBuySharePct  = famous 名单钱包全史累计买入额 ÷ 全史总买入额 ×100
        //      （流量口径：到目前为止的买入里有多少是 famous 买的；单调累计不随卖出回退）
        //    famousHoldSharePct = famous 名单钱包**合计**正净持仓 ÷ 全部钱包正净持仓合计 ×100
        //      （存量口径：当前在场筹码里 famous 占多少；随 famous 卖出下降——买过已清仓的不计）
        //    0 语义（两键同 famousLifetimeBuyBnb / famousCopyWalletCircPct 族）：名单未加载/
        //    空/无命中/分母为 0 → 0（裸比较；`> 20` 恒 false=不拦）。持仓口径分母=_posNetSum
        //    （T91a 同一个 Σ正净持仓，上方单趟已算）；负净持仓（净卖者）分子分母都不计。
        //    键域小写对齐（_walletNetTokens 键=sender||trader 原样，命中侧 toLowerCase）。
        //    单测 test/_test_famous_share_factors.cjs。
        let famousBuySharePct = 0;
        let famousHoldSharePct = 0;
        if (_famousCopyWallets && _famousCopyWallets.size > 0) {
            if (_need('famousBuySharePct') && state.totalBuyBnb > 0) {
                famousBuySharePct = parseFloat(((state._famousLifetimeBuyBnb || 0) / state.totalBuyBnb * 100).toFixed(2));
            }
            if (_need('famousHoldSharePct') && _posNetSum > 0) {
                let _famousHoldNet = 0;
                for (const [addr, v] of state._walletNetTokens) {
                    if (v > 0 && _famousCopyWallets.has(addr.toLowerCase())) _famousHoldNet += v;
                }
                famousHoldSharePct = parseFloat((_famousHoldNet / _posNetSum * 100).toFixed(2));
            }
        }
        // ── T228 smart 持仓占比（famousCopyWalletCircPct 逐行镜像，smartHold 状态臂
        //    持仓腿）：smart 名单钱包**单钱包最大**正净持仓 ÷ 流通 ×100。0 语义同
        //    famous（名单未加载/空/无命中 → 0 放行；负净持仓自然出局）──
        let smartCopyWalletCircPct = 0;
        if (_need('smartCopyWalletCircPct') && _smartMoneyWallets && _smartMoneyWallets.size > 0) {
            let _smartNet = 0;
            for (const [addr, v] of state._walletNetTokens) {
                if (v > _smartNet && v > 0 && _smartMoneyWallets.has(addr.toLowerCase())) _smartNet = v;
            }
            smartCopyWalletCircPct = _circDen > 0 ? _smartNet / _circDen * 100 : 0;
        }
        // ── T318 smart 大持仓剩余比（smartHold「大持仓基本卖完就放行」臂原料）：大持仓钱包 =
        //    持仓成本峰值 ≥ factorParams.smartUnwindBigPosBnb 的 smart 钱包（峰值单调——到过线恒算）；
        //    smartBigPosRemainPct = 它们此刻 Σ正净持仓 token ÷ Σ峰值净持仓 token ×100（100=一点没卖、
        //    0=全卖完）。null=名单未加载 / 本票从未有过大持仓的 smart 钱包 = 缺证据（释放臂恒不命中——
        //    不能给 0：0 会被「≤ 线」判成已卖完）。表由名单命中侧建（见 _noteSmartPosition），不读墙钟
        let smartBigPosRemainPct = null;
        let smartBigPosWallets = 0;
        if (_needAny(['smartBigPosRemainPct', 'smartBigPosWallets'])
            && _smartMoneyWallets && _smartMoneyWallets.size > 0 && state._smartPosPeak && state._smartPosPeak.size > 0) {
            const _sbLine = this._fp.smartUnwindBigPosBnb;
            let _sbPk = 0, _sbNet = 0;
            for (const p of state._smartPosPeak.values()) {
                const _c = p.cur;
                if (!(_c.pc >= _sbLine) || !(_c.pk > 0)) continue;
                smartBigPosWallets++;
                _sbPk += _c.pk;
                if (_c.net > 0) _sbNet += _c.net;
            }
            if (smartBigPosWallets > 0 && _sbPk > 0) smartBigPosRemainPct = Number((_sbNet / _sbPk * 100).toFixed(1));
        }
        // ── T320 famous 行为分组命中四键 × 四组（极短收割 / 中短波段 / 长持 / 快进不清仓；分组=名单 behavior 段）──
        //    BuyN=该组已买过的 famous 钱包数（全史单调）/ BuyBnb=该组累计买入额 / HoldSharePct=该组此刻正净持仓合计 ÷
        //    Σ正净持仓 ×100（T91a 同一个分母 _posNetSum，随卖出下降）/ SinceBuySec=距该组最近一笔买入的秒数（null=从未买）。
        //    0 语义同 famousLifetimeBuyN 族：名单无 behavior 段 / 未加载 / 该组没人买过 → 0 / null（裸比较不拦）
        //    （分组表只在写点判一次——四张原料表「存在」即「分组表启用过」；读点不重复判模块级表）
        let _fGrp = null;
        if (_needAny(_FAMOUS_GROUP_FACTOR_KEYS) && state._famousGrpBuyWallets) {
            const _gb = state._famousGrpBuyBnb || {}, _gw = state._famousGrpBuyWallets, _gl = state._famousGrpLastBuyAt || {}, _gp = state._famousGrpPosNet || {};
            _fGrp = FAMOUS_BEHAVIOR_GROUPS.map((g) => ({
                buyN: _gw[g] ? _gw[g].size : 0,
                buyBnb: Number((_gb[g] || 0).toFixed(4)),
                hold: _posNetSum > 0 ? Number(((_gp[g] || 0) / _posNetSum * 100).toFixed(2)) : 0,
                since: _gl[g] != null ? Number(((now - _gl[g]) / 1000).toFixed(1)) : null,
            }));
        }
        // 算好存 const 再写普通键（因子表字面量里不展开——FA 热路径回归锁 _test_fa_factor_map_hot_path）
        const _fScalper = _fGrp ? _fGrp[0] : FAMOUS_GRP_ZERO;
        const _fSwing = _fGrp ? _fGrp[1] : FAMOUS_GRP_ZERO;
        const _fHolder = _fGrp ? _fGrp[2] : FAMOUS_GRP_ZERO;
        const _fPartial = _fGrp ? _fGrp[3] : FAMOUS_GRP_ZERO;

        // sybil 大簇合计净持仓占比（2026-10-20 乌龟案用户裁定）：簇内钱包
        // （sybil-clusters.json 并集）**合计**净持仓 ÷ 流通 ×100——刻意合计非最大：
        // 单钱包口径对「四五个地址分仓的 sybil 簇」天然漏检（乌龟案四钱包 fire 时
        // 单钱包 10.4% 过 famous 15 门，合计 38.9%）。负净持仓（净卖者）不计入；
        // 名单未启用（文件缺失/空集合）或簇钱包无持仓 → 0（2026-10-22 用户裁定去
        // NULL：0 < 35 放行与原 IS NULL 臂逐输入等价，条件串裸比较）。
        // 回放定档（v22-v24 111 票，2026-10-20）：X=35 拦 26 票（误伤 5 正票 +0.0011），
        // 被拦净 -0.0217 = 总亏损 -0.0373 的 58%，且 v22/23 与 v24 两个子集断崖一致。
        let sybilClusterHolderCircPct = 0;
        const _needSybil = _needAny(_SYBIL_FACTOR_KEYS);
        const _sybilRosterActive = _needSybil && !!_sybilClusterWallets && _sybilClusterWallets.size > 0;
        let _sybilClusterBuyBnb = 0;   // 簇钱包全史买入 BNB 合计（buyVolumeBnbExSybil 扣除原料）
        let _sybilClusterHolderN = 0;  // 簇钱包正净持仓钱包数（holdersExSybil 扣除原料）
        if (_sybilRosterActive) {
            let _clusterNet = 0;
            for (const [addr, v] of state._walletNetTokens) {
                if (v > 0 && _sybilClusterWallets.has(addr.toLowerCase())) { _clusterNet += v; _sybilClusterHolderN++; }
            }
            sybilClusterHolderCircPct = _circDen > 0
                ? Math.round(_clusterNet / _circDen * 1000) / 10
                : 0;
            for (const [addr, v] of state._buyerVolume) {
                if (_sybilClusterWallets.has(addr.toLowerCase())) _sybilClusterBuyBnb += v;
            }
        }

        // 做市/作弊团队黑名单累计买入（T179 2026-11-18 bt-v147 瞬时V案）：名单钱包在
        // 本 token 的累计买入 BNB（K 组 _buyerVolume 读时扫——famous/sybil 同款零写点，
        // defer/回放/乱序天然安全）。ladder v31 G5（同车 T178+T179） 绝对 veto 载体（`cheatCrewBuyBnb == 0`
        // 裸比较）：名单缺失/空集合/无命中 → 0 放行（famous 去 NULL 同方向——未启用=
        // 零影响）；名单钱包买入（任意过尘门行，价格可靠性无关——在场即毒标记）→ >0 拒。
        // 累计不冻结不回退（团队钱包任何时候进场都标记本票）；cheatCrewWallets=命中
        // 成员数（观察键，signals 页 chip/维护扫描用）。键域小写对齐 famous 命中侧。
        let cheatCrewBuyBnb = 0;
        let cheatCrewWallets = 0;
        if (_needAny(['cheatCrewBuyBnb', 'cheatCrewWallets']) && _cheatCrewWallets && _cheatCrewWallets.size > 0) {
            for (const [addr, v] of state._buyerVolume) {
                if (v > 0 && _cheatCrewWallets.has(addr.toLowerCase())) {
                    cheatCrewBuyBnb += v;
                    cheatCrewWallets++;
                }
            }
            cheatCrewBuyBnb = Math.round(cheatCrewBuyBnb * 1e4) / 1e4;
        }

        // trend*：10s 桶价格序列（8 点窗，与 TrendDetector 固定窗口口径一致）
        const _needTrend = _needAny(_TREND_FACTOR_KEYS);
        const prices = _needTrend ? state._priceSeries.map(p => p.price) : [];
        // T317 滚动窗口地板 6 键（180s / 300s 最低市值、最低较发行价涨幅、可靠成交笔数）：
        // 先单趟预计算成标量再写普通键进字面量（严禁对象展开，保 V8 热路径，见 _test_fa_factor_map_hot_path）
        const _wfLaunch = _floorLaunchPriceBnb(
            this._perTokenLaunch(state),
            state._minRelPriceBnb || state._firstBuyPriceBnb,
        ) ?? state._relFirstPriceBnb;
        const _wf = _needAny(_WINDOW_FLOOR_FACTOR_KEYS)
            ? _dualWindowFloorStats(state._relPriceTrend, state._relPriceTrendLastPruned, now)
            : { min180: null, cnt180: 0, mean180: null, min300: null, cnt300: 0, cnt60: 0 };
        // T317 续九 买点价较近 180s 可靠成交均笔价的升水 %（high_hold_mean180_premium 判据源）：
        // 分子=currentPriceBnb（fire tick 接受价，与 mcapFromPeakPct/marketCap 同源）；分母=mean180
        //（_relPriceTrend 在 (now-180s, now] 的可靠价简单均值，与 relTrades180s 同窗）；缺证据 → null fail-closed
        const _priceVsMean180Pct = (_need('priceVsMean180Pct') && _wf.mean180 > 0 && state.currentPriceBnb > 0)
            ? parseFloat(((state.currentPriceBnb / _wf.mean180 - 1) * 100).toFixed(2)) : null;
        // T334 做市买点帧门·首块急拉后买盘衰减两键（mm_first_block_pump_fade 判据源）：
        //   firstBlockRiseFromLaunchPct = 首块末可靠价 ÷ 发布价锚 − 1 ×100（与 currentVsLaunchPct 同锚：
        //     floorLaunchPriceBnb(平台常量, 滚动最低可靠价) ?? 首可靠价；首块无可靠价/锚缺失 → null fail-closed）
        //   firstBlockBuyAmountSharePct = 首块买入 BNB 总额 ÷ 截至买点总买入 BNB ×100（首块后买盘/流动性衰减；
        //     后续块买入会摊薄此比值；无首块/无买入 → null fail-closed）
        const _firstBlockRiseFromLaunchPct = (_need('firstBlockRiseFromLaunchPct')
            && state._firstBlockLastRelPriceBnb > 0 && _wfLaunch > 0)
            ? parseFloat((100 * (state._firstBlockLastRelPriceBnb / _wfLaunch - 1)).toFixed(2)) : null;
        const _firstBlockBuyAmountSharePct = (_need('firstBlockBuyAmountSharePct')
            && state.firstBlockNumber !== null && state.totalBuyBnb > 0)
            ? parseFloat((100 * state._firstBlockBuyBnbAmount / state.totalBuyBnb).toFixed(2)) : null;
        const _minMcap180s = (state.totalSupply > 0 && _wf.min180 !== null) ? _wf.min180 * state.totalSupply : null;
        const _minCurVs180sPct = (_wfLaunch > 0 && _wf.min180 !== null)
            ? parseFloat((100 * (_wf.min180 / _wfLaunch - 1)).toFixed(2)) : null;
        const _minMcap300s = (state.totalSupply > 0 && _wf.min300 !== null) ? _wf.min300 * state.totalSupply : null;
        const _minCurVs300sPct = (_wfLaunch > 0 && _wf.min300 !== null)
            ? parseFloat((100 * (_wf.min300 / _wfLaunch - 1)).toFixed(2)) : null;
        // T313 续十 最佳出货钱包指针（见 _dumpTouch）——先取出来再进字面量：
        // ★因子表字面量（几百键）中间不能放对象展开：V8 会放弃字面量快路径、把整张表退化成字典对象，热路径慢约 7 倍
        const _dumpBest = state._dumpBest;
        // T317 续四「捆绑块扫筹 → 小单托价」两键（先算成标量再写普通键；见 _sweepBlockStats）
        const _sweep = _needAny(_SWEEP_BLOCK_FACTOR_KEYS)
            ? _sweepBlockStats(state._blockBuyWalletsAll, state._blockBuyBnbAll)
            : { maxWallets: 0, medPostBuyBnb: null };
        const _maxBlkBuyWallets = _sweep.maxWallets;
        const _postSweepMedBuy = _sweep.medPostBuyBnb;
        // T351 mm_pure_pair_share 豁免原料（典型做市票）：每块成交额（买+卖 BNB，价格段累计）的中位数与 CV。
        //   中位 = 升序第 floor(n/2) 个（与 postSweepMedBlockBuyBnb 同口径）；CV = 总体标准差 ÷ 均值；
        //   无有交易块 → med/cv null；仅 1 块 → CV null（缺证据，豁免 fail-closed）
        let _blockLiquidityMedBnb = null;
        let _blockLiquidityCv = null;
        if (_needAny(['blockLiquidityMedBnb', 'blockLiquidityCv']) && state._blockLiqMap && state._blockLiqMap.size > 0) {
            const _liqVals = [...state._blockLiqMap.values()];
            const _liqSorted = _liqVals.slice().sort((a, b) => a - b);
            _blockLiquidityMedBnb = parseFloat(_liqSorted[Math.floor(_liqSorted.length / 2)].toFixed(4));
            if (_liqVals.length >= 2) {
                const _liqMean = _liqVals.reduce((s, v) => s + v, 0) / _liqVals.length;
                if (_liqMean > 0) {
                    let _sq = 0;
                    for (const v of _liqVals) _sq += (v - _liqMean) * (v - _liqMean);
                    _blockLiquidityCv = parseFloat((Math.sqrt(_sq / _liqVals.length) / _liqMean).toFixed(3));
                }
            }
        }
        // T352 mm_pure_pair_share 豁免原料（单卖方块）：卖出钱包恰 1 个的块累计卖出 BNB（4 位小数；无此类块=0
        //   有证据零值，阈值 >=0.8 恒不命中）
        let _singleSellerBlockSellBnb = 0;
        if (_needAny(['singleSellerBlockSellBnb']) && state._sellBlockMap && state._sellBlockMap.size > 0) {
            let _soloSell = 0;
            for (const _se of state._sellBlockMap.values()) if (_se.wallets.size === 1) _soloSell += _se.bnb;
            _singleSellerBlockSellBnb = parseFloat(_soloSell.toFixed(4));
        }
        // P-20261222-0625-sellpoint-buy 当前块键（先算成 const 再写普通键——禁对象展开保字面量快路径；Round0f +curBlockBuyBnb）
        let _curBlockChgPct = null;
        let _curBlockTotalBnb = null;
        let _curBlockSellSharePct = null;
        let _curBlockSellBundleDump = null;
        let _curBlockBuyBnb = null;
        if (_needAny(_CUR_BLOCK_FACTOR_KEYS)) {
            const _curBlock = this._curBlockPriceFactors(state);
            if (_need('curBlockChgPct')) _curBlockChgPct = _curBlock.curBlockChgPct;
            if (_need('curBlockTotalBnb')) _curBlockTotalBnb = _curBlock.curBlockTotalBnb;
            if (_need('curBlockSellSharePct')) _curBlockSellSharePct = _curBlock.curBlockSellSharePct;
            if (_need('curBlockSellBundleDump')) _curBlockSellBundleDump = this._curBlockSellBundleDump(state);
            if (_need('curBlockBuyBnb')) _curBlockBuyBnb = _curBlock.curBlockBuyBnb;
        }
        // Round0e peakcap/absorption 四键（先算 const 再写普通键——禁对象展开保字面量快路径）
        let _peakMcapBnb = null;
        let _prevBlockSellSharePct = null;
        let _prevBlockChgPct = null;
        let _sellStreakBlocks = 0;
        if (_needAny(_SELLPOINT_BLOCK_EXTRA_KEYS)) {
            const _pb = this._prevBlockPriceFactors(state);
            if (_need('peakMcapBnb')) _peakMcapBnb = this._peakMcapFactor(state);
            if (_need('prevBlockSellSharePct')) _prevBlockSellSharePct = _pb.prevBlockSellSharePct;
            if (_need('prevBlockChgPct')) _prevBlockChgPct = _pb.prevBlockChgPct;
            if (_need('sellStreakBlocks')) _sellStreakBlocks = _pb.sellStreakBlocks;
        }
        // T325 多钱包捆绑买盘钱包占比（先算成标量再写普通键；分母=_buyerAddresses 全史买入钱包）
        const _bundle4WalletBuyerSharePct = state._buyerAddresses.size > 0
            ? parseFloat((100 * state._multiWalletBlockBuyers.size / state._buyerAddresses.size).toFixed(2))
            : null;
        // T446 小额多钱包买入块（同块 >=5 钱包 ∧ 块内每钱包平均买入 < 0.2 BNB）买入钱包占比 %（先算成标量再写普通键；
        //   分子=_smallBundle5WalletBlockCount 正计数钱包数（参与过任一合格块的钱包并集），分母=_buyerAddresses 全史买入钱包）
        const _smallBundle5WalletBuyerSharePct = state._buyerAddresses.size > 0
            ? parseFloat((100 * (state._smallBundle5WalletBlockCount ? state._smallBundle5WalletBlockCount.size : 0)
                / state._buyerAddresses.size).toFixed(2))
            : null;
        // T446 全史单笔最大买入 BNB（4 位小数；无买单=0 有证据零值）
        const _maxSingleBuyTickBnb = parseFloat((Number(state._maxSingleBuyTickBnb) || 0).toFixed(4));
        // T448 峰后买入流动性质量三键（先算成标量再写普通键；无峰后买单 → 两份额 null fail-open）
        const _postPeakBuyBnb = parseFloat((Number(state._postPeakBuyBnb) || 0).toFixed(4));
        const _postPeakBuyCnt = Number(state._postPeakBuyCnt) || 0;
        const _postPeakSmallBuyShareBnbPct = _postPeakBuyCnt > 0 && state._postPeakBuyBnb > 0
            ? parseFloat((state._postPeakSmallBuyBnb08 / state._postPeakBuyBnb * 100).toFixed(2))
            : null;
        const _postPeakSmallBuyShareCntPct = _postPeakBuyCnt > 0
            ? parseFloat((state._postPeakSmallBuyCnt10 / _postPeakBuyCnt * 100).toFixed(2))
            : null;
        // T382 修订 首块多钱包超小额捆绑两键（BNB）：
        //   firstBlockBuyTotalBnb = 首块（firstBlockNumber）买单 BNB 合计（_firstBlockBuyBnbAmount，价格段
        //     累计、每 tick 恰计一次；无首块=null；4 位小数）——「这批小额捆绑的总额度足够大」的总额键；
        //   firstBlockBuyMaxWalletBnb = 首块内各买入钱包在该块累计买入额（_firstBlockBuyerBnb，钱包段唯一
        //     写点、真 sender、直推 / defer 恰一次）的最大值（无买入钱包=null；4 位小数）——用最大值不用
        //     中位：一批钱包全部超小额才算该形态，一个大额钱包混着两个超小额不误伤（OSKAK 0.5B 混 2×0.116B）；
        //   做市买点帧门 mm_first_block_small_bundle 判据键（仅强势做市币激活）。need 守护：触发子集不含时跳过。
        let _firstBlockBuyTotalBnb = null;
        let _firstBlockBuyMaxWalletBnb = null;
        if (_need('firstBlockBuyTotalBnb')) {
            _firstBlockBuyTotalBnb = state.firstBlockNumber !== null
                ? parseFloat((state._firstBlockBuyBnbAmount || 0).toFixed(4)) : null;
        }
        if (_need('firstBlockBuyMaxWalletBnb')) {
            let _fbMaxWallet = -1;
            for (const _fbPwV of state._firstBlockBuyerBnb.values()) if (_fbPwV > _fbMaxWallet) _fbMaxWallet = _fbPwV;
            if (_fbMaxWallet >= 0) _firstBlockBuyMaxWalletBnb = parseFloat(_fbMaxWallet.toFixed(4));
        }
        // T366 多钱包块内每钱包买额中位（BNB）：块内买入钱包数 >=4 的块，取块内每个钱包在该块的累计
        // 买入额（_blockBuyWalletBnbAll），全部多钱包块的钱包买额合并后取中位数（偶数取中间两数均值，
        // 4 位小数）；无 >=4 钱包块 → null（缺证据 fail-open）。need 守护：回测触发子集构建不含本键时跳过遍历
        let _bundle4WalletPerWalletMedianBnb = null;
        if (_need('bundle4WalletPerWalletMedianBnb')) {
            const _pwVals = [];
            for (const _pwMap of state._blockBuyWalletBnbAll.values()) {
                if (_pwMap.size >= 4) for (const _pwV of _pwMap.values()) _pwVals.push(_pwV);
            }
            if (_pwVals.length > 0) {
                _pwVals.sort((a, b) => a - b);
                const _pwMid = _pwVals.length >> 1;
                const _pwMed = _pwVals.length % 2 === 1 ? _pwVals[_pwMid] : (_pwVals[_pwMid - 1] + _pwVals[_pwMid]) / 2;
                _bundle4WalletPerWalletMedianBnb = parseFloat(_pwMed.toFixed(4));
            }
        }
        // T383 连续小额多钱包捆绑块（先算成标量再写普通键；判据常量=MICRO_BUNDLE_MIN_WALLETS /
        //   MICRO_BUNDLE_MAX_PER_WALLET_MEDIAN_BNB）：小块 = 块内买入钱包数 >= MICRO_BUNDLE_MIN_WALLETS 且
        //   块内每钱包买入额中位 <= MICRO_BUNDLE_MAX_PER_WALLET_MEDIAN_BNB；streak = 块号严格相邻（bn+1）
        //   的小块最长连续数。原料=_blockBuyWalletBnbAll（T366 同源全史 Map，乱序回推收敛）。
        let _microBundleBlockStreak = 0;
        let _microBundleBlockCount = 0;
        if (_needAny(['microBundleBlockStreak', 'microBundleBlockCount'])) {
            const _microBns = [];
            for (const [_mbn, _mwMap] of state._blockBuyWalletBnbAll) {
                if (_mwMap.size < MICRO_BUNDLE_MIN_WALLETS) continue;
                const _mvals = [..._mwMap.values()].sort((a, b) => a - b);
                const _mmid = _mvals.length >> 1;
                const _mmed = _mvals.length % 2 === 1 ? _mvals[_mmid] : (_mvals[_mmid - 1] + _mvals[_mmid]) / 2;
                if (_mmed <= MICRO_BUNDLE_MAX_PER_WALLET_MEDIAN_BNB) _microBns.push(Number(_mbn));
            }
            _microBns.sort((a, b) => a - b);
            _microBundleBlockCount = _microBns.length;
            let _mrun = 0;
            let _mprev = null;
            for (const _mbn of _microBns) {
                _mrun = (_mprev !== null && _mbn - _mprev === 1) ? _mrun + 1 : 1;
                if (_mrun > _microBundleBlockStreak) _microBundleBlockStreak = _mrun;
                _mprev = _mbn;
            }
        }
        // T389 买单额度同区间两键（先算成标量再写普通键；原料 state._buyAmountsAll 全史买单金额列表，
        //   去尘 >= BUY_AMOUNT_CORE_DUST_BNB；核心带 = 去尘买单中金额 >= 中位买额 × 0.5 的部分）：
        //   buyAmountCoreCount = 核心带买单笔数（无去尘买单=0 有证据零值）；
        //   buyAmountCoreRatio = 核心带最大买额 ÷ 最小买额（核心带 <2 笔=null 缺证据 fail-open）。
        //   排序 O(n log n) 只在 _needAny 命中时跑（门层按需/回测子集裁剪时跳过）。
        let _buyAmountCoreCount = 0;
        let _buyAmountCoreRatio = null;
        if (_needAny(['buyAmountCoreCount', 'buyAmountCoreRatio'])) {
            const _baVals = [];
            for (const _bav of state._buyAmountsAll) {
                if (_bav >= BUY_AMOUNT_CORE_DUST_BNB) _baVals.push(_bav);
            }
            if (_baVals.length > 0) {
                _baVals.sort((a, b) => a - b);
                const _baMid = _baVals.length >> 1;
                const _baMed = _baVals.length % 2 === 1
                    ? _baVals[_baMid]
                    : (_baVals[_baMid - 1] + _baVals[_baMid]) / 2;
                const _baCoreLo = _baMed * BUY_AMOUNT_CORE_HALF_MEDIAN_FACTOR;
                let _baCoreMin = Infinity;
                let _baCoreMax = 0;
                for (const _bav of _baVals) {
                    if (_bav < _baCoreLo) continue;
                    _buyAmountCoreCount++;
                    if (_bav < _baCoreMin) _baCoreMin = _bav;
                    if (_bav > _baCoreMax) _baCoreMax = _bav;
                }
                if (_buyAmountCoreCount >= 2 && _baCoreMin > 0) {
                    _buyAmountCoreRatio = parseFloat((_baCoreMax / _baCoreMin).toFixed(2));
                }
            }
        }
        // T326 原数买回原数卖回三键（先算成标量再写普通键；分母/缺证据口径见各键注）
        const _exactRoundTripWalletSharePct = state._buyerAddresses.size > 0
            ? parseFloat((100 * state._rtWalletExactCount / state._buyerAddresses.size).toFixed(2))
            : null;
        const _exactRoundTripSellSharePct = state._rtTotalSells > 0
            ? parseFloat((100 * state._rtExactSellCount / state._rtTotalSells).toFixed(2))
            : null;
        const _crossWalletExactSellCount = state._rtCrossExactSellCount;
        // 同块卖→买精确同额 BNB 对倒两键（先算标量再写普通键；无卖单 share=null fail-open）
        const _sbEqBnbPairCount = state._sbEqBnbPairCount || 0;
        const _sbEqBnbPairSellSharePct = (state._sbEqBnbSellCount || 0) > 0
            ? parseFloat((100 * _sbEqBnbPairCount / state._sbEqBnbSellCount).toFixed(2))
            : null;
        // T367 买入前提失效因子（策略包因子卖腿 premiseFailExit 的触发条件 `entryPremiseFailed == 1`）：
        // 待确认 ∧ 未确认 ∧（确认腿门拒置 failed=true ∨ now 严格超过 sinceMs+timeoutMs）→ 1，否则 0
        //（无前提 / 已确认 / 未超时 → 0 有证据零值；随 now 入参走钟，回测禁 Date.now 口径不变）
        const _epSt = state._entryPremise;
        const _entryPremiseFailed = (_epSt && !_epSt.confirmed
            && (_epSt.failed === true
                || (typeof now === 'number' && Number.isFinite(now) && now > _epSt.sinceMs + _epSt.timeoutMs)))
            ? 1 : 0;
        // T387 坑位反弹四键（状态机字段现读；无事件=有证据零值：dipActive 0 / dipTriggerDropPct 0 /
        //   dipReboundPct 0 / dipPreHighMcap null 缺证据 fail-closed；与 _buildSubsetFactorMap 同式）
        let _dipActive = 0, _dipTriggerDropPct = 0, _dipPreHighMcap = null, _dipReboundPct = 0, _shakeoutReclaim = 0;
        if (_needAny(_DIP_FACTOR_KEYS)) {
            const _dipRaw = state._dipState;
            const _dipSt = (_dipRaw && !(typeof now === 'number' && Number.isFinite(now) && now - _dipRaw.trigTs > DIP_EPISODE_MS))
                ? _dipRaw : null;
            if (_dipSt) {
                _dipActive = 1;
                _dipTriggerDropPct = parseFloat(_dipSt.dropPct.toFixed(2));
                _dipPreHighMcap = state.totalSupply > 0
                    ? parseFloat((_dipSt.preHighPrice * state.totalSupply).toFixed(4)) : null;
                _dipReboundPct = parseFloat((_dipSt.reboundPct || 0).toFixed(2));
            }
            const _sh = state._shakeoutState;
            if (_sh && _sh.reclaimedAt !== null && typeof now === 'number' && Number.isFinite(now)
                && now >= _sh.reclaimedAt && now <= _sh.holdUntil && _sh.lastPrice >= _sh.preHighPrice) {
                _shakeoutReclaim = 1;
            }
        }
        // T447 early_pullback_hold_refined 五新键（先算 const 再写普通键；字面量禁对象展开）
        const _epr = _needAny(_EARLY_PULLBACK_HOLD_FACTOR_KEYS)
            ? this._earlyPullbackHoldFactors(state, now) : _EARLY_PULLBACK_HOLD_EMPTY;
        // P-20261223-0157-near-grad-mm 新增 FA 键 quoteToken（先算 const 再写普通键；字面量禁对象展开）：
        // state.quoteToken = processTick 价格段自 tick.quote_token 首个非空值 write-once 小写串（null=BNB 盘/非 flap/缺失）。
        const _quoteToken = state.quoteToken ? String(state.quoteToken).toLowerCase() : null;
        const factors = {
            age,
            tokenAgeSec,
            sinceFirstTradeSec,
            // 平台标签（'fourmeme'/'flap'；registerToken 传入，未注册路径 null）——
            // 供 condition 字符串等值分门（platform != 'flap'，2026-10-02 router 平台豁免）；
            // 2026-10-17 C84 起进快照白名单（单一买条件分门 + signals 页 chip 直读）
            platform: state.platform || null,
            quoteToken: _quoteToken,
            currentPrice,
            firstPrice,
            collectionPrice: firstPrice,   // 兼容旧前端
            launchPrice: firstPrice,       // 兼容旧前端
            currentPriceBnb,
            firstPriceBnb,
            earlyReturn,
            riseSpeed,

            buyPrice: positionFactors.buyPrice,
            buyPriceBnb: positionFactors.buyPriceBnb, // 成本锚 BNB（fire 价口径；快照审计键，2026-10-15 补映射）
            holdDuration: positionFactors.holdDuration,
            profitPercent: positionFactors.profitPercent,

            highestPrice: bnbUsd > 0 ? state.highestPriceBnb * bnbUsd : 0,
            highestPriceTimestamp: state.highestPriceAt,
            drawdownFromHighest,
            highestPriceSinceLastBuy: positionFactors.highestPriceSinceLastBuy,
            drawdownFromHighestSinceLastBuy: positionFactors.drawdownFromHighestSinceLastBuy,
            peakMarketCapSinceLastBuy: positionFactors.peakMarketCapSinceLastBuy,
            // T84 入场市值锚（BNB 域）：首买市值（无仓 → null）
            entryMarketCap: positionFactors.entryMarketCap ?? null,
            highestHolderCountSinceLastBuy: positionFactors.highestHolderCountSinceLastBuy,
            holderDrawdownFromHighestSinceLastBuy: positionFactors.holderDrawdownFromHighestSinceLastBuy,
            // T97 高点停滞减仓臂：距持仓期峰值秒数（无持仓 → null，`> N` 恒 false fail-closed）
            secSincePeak: positionFactors.secSincePeak ?? null,
            // T133 famous near_launch 入场差值（2026-11-10 卖臂主键；无持仓 → null）
            sinceEntryFamousNearLaunchBuys: positionFactors.sinceEntryFamousNearLaunchBuys ?? null,
            // T136 金额差值（2026-11-12 卖臂 v2 主键；无持仓 → null）
            sinceEntryFamousNearLaunchBuyBnb: positionFactors.sinceEntryFamousNearLaunchBuyBnb ?? null,
            // T161 famous 发行价上方域三键（2026-11-17 famous-trim 两段减仓卖臂；
            // Buy=腿 A 门 / Net≤0=腿 B 全部砸光判定 / Sell 纯观察；无持仓 → null）
            sinceEntryFamousLaunchZoneBuyBnb: positionFactors.sinceEntryFamousLaunchZoneBuyBnb ?? null,
            sinceEntryFamousLaunchZoneSellBnb: positionFactors.sinceEntryFamousLaunchZoneSellBnb ?? null,
            sinceEntryFamousLaunchZoneNetBnb: positionFactors.sinceEntryFamousLaunchZoneNetBnb ?? null,
            // T147 等额捆绑簇差值（2026-11-16 bundle-wave-exit 卖臂主键；无持仓 → null）
            sinceEntryEqualBundleWallets: positionFactors.sinceEntryEqualBundleWallets ?? null,
            // T443 买入后小额捆绑砸盘确认离场卖腿两键（secSince=null → 比较恒 false fail-closed）
            secSinceEntrySmallSellBundle: positionFactors.secSinceEntrySmallSellBundle ?? null,
            entrySmallSellBundleWallets: positionFactors.entrySmallSellBundleWallets ?? 0,

            // ── T107 市值拱形时间全清臂（2026-10-29 立法；2026-11-09 用户裁定持仓期化
            // 「mcapPeakBnb/secSinceMcapPeak/mcapRiseHalfSec 改为持有后的 Peak（其它的
            // 类似臂也要换）。否则如果 Peak 在持有之前，会很快卖出」）── 峰值市值超
            // 15K USD（=20.1 BNB @T84 换算率 745）后距峰已流逝 ≥ 入场→峰耗时/2 秒且
            // 未再破新高 → 全清。三键改持仓期轨道（_positionFactors 同源：峰=
            // pos.highestPriceSinceBuyBnb×totalSupply 任意接受价轨——outlier/chainLate
            // 不推、尘价照推，与 secSincePeak/peakMarketCapSinceLastBuy 同门同价流；
            // X=（峰时刻−buyTime 成交锚）/2000）。无持仓 → null（marketCap 族
            // fail-closed 惯例，条件恒 false 不卖）。入场即峰 → X=0 → 恒真：过市值门
            // 即清（忠实用户口径）。旧 token 级全生命口径退役（峰在持有前的票不再被
            // 持有前峰秒杀——事故形状反证单测锁定；全生命形状=state.highestPrice* 键
            // 仍在（highestPrice/drawdownFromHighest 族），历史口径见 git 历史）。
            mcapPeakBnb: positionFactors.mcapPeakBnb ?? null,
            secSinceMcapPeak: positionFactors.secSinceMcapPeak ?? null,
            mcapRiseHalfSec: positionFactors.mcapRiseHalfSec ?? null,
            // T323 续二：首达 40 BNB 市值时 token 年龄秒数（SPT mega_cap 只覆盖首达票龄 ≤180 秒；
            // 无持仓 / 从未到达 → null，条件 `<= 180` 恒 false fail-closed）
            tokenAgeAtMcap40Sec: positionFactors.tokenAgeAtMcap40Sec ?? null,

            // ── WSS 事件流口径的「AVE 替代」因子 ──
            holders: state.holderCount,
            // T98 剔尘埃口径人气（2026-10-29 用户裁定「极小持仓者剔除——这样不会让假活跃
            // 票进门」）：净持仓按首可靠价折算 ≥ holderDustBnb（默认 0.002=2× tick 尘门+单卡
            // 仓位）的钱包数；刷 holder 的尘埃钱包不计入。无可靠价票退化=holders fail-open；
            // defer 回推滞后 1-3s 与 holders/holdersExSybil 同窗（fire 就绪度缝隙族内一致）
            holdersExDust: state.holderCountExDust,
            // 人气门去簇口径（2026-10-22 用户裁定：buyVolumeBnb >= 1.25 OR holders >= 10
            // 扣除协同簇钱包）：簇钱包正净持仓者不计入人气持有者数（现状口径，与
            // sybilClusterHolderCircPct 同门同 map）；名单未启用（文件缺失/空集合）→
            // 不扣=原值（fail-open：无 sybil 证据不减人气，与 0 语义同方向）；defer
            // 路径 wallet 段回推滞后 1-3s 与 famous/sybil 族同窗（fire 就绪度缝隙族内一致）
            holdersExSybil: _sybilRosterActive ? state.holderCount - _sybilClusterHolderN : state.holderCount,
            // GMGN 用户净持仓占比实时值（小写无前缀=FA 实时层；TPA 门评估快照在信号 metadata.tpaFactors）
            gmgnUserPct: _gmgnUserPct,
            txVolumeU24h: bnbUsd > 0 ? (state.totalBuyBnb + state.totalSellBnb) * bnbUsd : 0,
            tvl: bnbUsd > 0 ? state.lastFundsBnb * bnbUsd : 0,
            fdv: 0,        // 见下（与 marketCap 同值）
            // T84 量纲切换（2026-10-28 用户裁定）：市值全域换 BNB 域 = priceBnb ×
            // totalSupply（原 USD 域 ×lastImpliedBnbUsd 随 BNB 价漂移严重）。条件
            // 阈值全部随批换算——库条目/实验快照须同批更新，旧 USD 数字配新 BNB 域
            // 因子=市值门恒死（上线红线：先改库再换进程）
            marketCap: state.totalSupply > 0 && currentPriceBnb > 0 ? currentPriceBnb * state.totalSupply : 0,
            // T117 信号源 t6/t7 市值回撤键（2026-11-05 买入策略整体调整）：当前市值较
            // 峰值市值回撤 %（0=恰在峰顶；正数=回撤深度）。与 T107 mcapPeakBnb 同峰
            // 同价轨（highestPriceBnb 任意接受价轨）——totalSupply 约分后=现价/峰价。
            // null=峰值/现价/totalSupply 任一缺失 fail-closed（与 marketCap 缺 supply
            // =0 的口径刻意不同：本键是「回撤深度」证据键，无峰无据不评不冒充）
            mcapFromPeakPct: (state.totalSupply > 0 && currentPriceBnb > 0 && state.highestPriceBnb > 0)
                ? parseFloat((100 * (1 - currentPriceBnb / state.highestPriceBnb)).toFixed(2)) : null,
            // T447 early_pullback_hold_refined 五新键（可靠价链峰/峰后低点/主升净买/首波买方留存）
            postPeakLowAgeSec: _epr.postPeakLowAgeSec,
            reboundFromPostPeakLowPct: _epr.reboundFromPostPeakLowPct,
            maxDrawdownFromPeakPct: _epr.maxDrawdownFromPeakPct,
            upLegNetBnb: _epr.upLegNetBnb,
            waveBuyerStillLongPct: _epr.waveBuyerStillLongPct,
            // T213 黄金坑三键（2026-11-23 JG-41 用户形状）：athVsLaunchPct=可靠价全时峰
            // 较首可靠价涨幅 %（与 cheat 快照 athVsLaunchPct 键同名同情，但本键为 FA 实时
            // 层、回测可重放；null=未见可靠价 fail-closed）。bigBuyers 两键=0.19B 级买家
            // 队列（bigBuyersCount 分母/bigBuyersHeldDust 尘线在场数，增量维护任意序收敛；
            // 尘线=holderDustBnb 同线 token 域常量——与研究的锚点现价折算略有出入，稳定性优先）
            athVsLaunchPct: (state._relHighestPriceBnb > 0 && state._relFirstPriceBnb > 0)
                ? parseFloat(((state._relHighestPriceBnb / state._relFirstPriceBnb - 1) * 100).toFixed(2)) : null,
            bigBuyersCount: state.bigBuyersCount,
            bigBuyersHeldDust: state.bigBuyersHeldDust,
            // 现价较发行价涨幅 %（T122 接近发行价臂，2026-11-07 用户裁定「参考购买前
            // 检测中『接近发布价』的判断」）：分母=平台 curve 初始价常量（2026-11-08
            // 发行价口径修正——four.meme 主流档 4.496173469e-9/flap 主力档
            // 5.546e-9，用户裁定「主流档即可」；2026-11-09 起 quote 盘同 FL 常量；
            // gang/未知平台=回落旧口径首可靠价 _relFirstPriceBnb），分子=可靠价链现价（与 BP snapshot 的
            // arc.last 同源）；near_launch 判据=≤+50% 含破发。null=未见可靠价
            // fail-closed（裸比较恒 false 不触发=宁拦不冒充）
            currentVsLaunchPct: (() => {
                if (!(state._relPriceBnb > 0)) return null;
                // T130 地板补丁（2026-11-09，67ad68e0/6efa11ce 低开票案）：常量锚先过
                // floorLaunchPriceBnb=min(常量, 首笔买入可靠价)——首买价低于常量时
                // 地板改为首买价（防低开票涨幅整体抬高位置门失真）；
                // T134（2026-11-11 族一 9/9 案）：地板原料推广为滚动最低可靠价
                // _minRelPriceBnb（运行期新低同修——sell 低价也算；min 恒 ≤ 首买价）
                const launch = _floorLaunchPriceBnb(
                    this._perTokenLaunch(state),
                    state._minRelPriceBnb || state._firstBuyPriceBnb,
                ) ?? state._relFirstPriceBnb;
                return (launch > 0)
                    ? parseFloat((100 * (state._relPriceBnb / launch - 1)).toFixed(2)) : null;
            })(),
            // T234 六修（2026-11-24 用户裁定「athVsLaunchPct 的相对价格应该跟
            // currentVsLaunchPct 保持一致，否则首买入价太高就会允许太高的买入点位
            // ——或者换个因子」→ 换新键）：历史最高涨幅**地板口径**版——分子=可靠价
            // 全时峰（athVsLaunchPct 同源 _relHighestPriceBnb），分母=与
            // currentVsLaunchPct 逐字同源的 T139 地板（min(平台常量, 首买价, 滚动
            // 最低可靠价)；地板 null 回落首可靠价=旧口径）。与 T213 athVsLaunchPct
            // （首可靠价锚，golden pit 已锁口径）刻意并存——新类型用本键、黄金坑不动；
            // 首买价太高时本键如实放大涨幅（0x28ea 132.09→137.6、0x2ee9 113.92→
            // 114.8，均仍 ≤140 线内）。null=无峰/无地板 fail-closed。
            athVsFloorPct: (() => {
                if (!(state._relHighestPriceBnb > 0)) return null;
                const launch = _floorLaunchPriceBnb(
                    this._perTokenLaunch(state),
                    state._minRelPriceBnb || state._firstBuyPriceBnb,
                ) ?? state._relFirstPriceBnb;
                return (launch > 0)
                    ? parseFloat((100 * (state._relHighestPriceBnb / launch - 1)).toFixed(2)) : null;
            })(),
            // T317 滚动窗口地板 6 键（2026-12-14「高点站住的散户票」high_hold_retail 载体）：
            // 过去 180s / 300s 完整窗口（含进入窗口时刻的延续价）的最低市值（BNB）、最低较发行价涨幅 %
            // 及窗口内实际发生的可靠成交笔数。未满窗 → minMcap* / minCurVs*Pct 恒 null（fail-closed）；
            // 底线值留给策略条件串配置，调线零 FA 改动。
            minMcap180s: _minMcap180s,
            minCurVs180sPct: _minCurVs180sPct,
            relTrades180s: _wf.cnt180,
            minMcap300s: _minMcap300s,
            minCurVs300sPct: _minCurVs300sPct,
            // T317 续七 最近 60s 可靠成交笔数（窗口 (now-60s, now]，同 relTrades180s/300s 口径——
            // 高点站住臂因子门臂 high_hold_peak_dry 的判据键之一；零新数组分配，同趟计数）
            relTrades60s: _wf.cnt60,
            // T387 后段做市「坑位反弹」四键（market_maker_late_pit 判据键；状态机见 _updateDipState）
            dipActive: _dipActive,
            dipTriggerDropPct: _dipTriggerDropPct,
            dipPreHighMcap: _dipPreHighMcap,
            dipReboundPct: _dipReboundPct,
            // T387 方案A 洗盘后收复：15s 内急跌≤-12% 事件后 5min 内收复坑前高点且现价仍站稳其上 → 1，否则 0
            shakeoutReclaim: _shakeoutReclaim,
            // T317 续九 买点价较近 180s 可靠成交均笔价升水 %（currentPriceBnb/mean180 − 1）×100；
            // 高点站住臂因子门臂 high_hold_mean180_premium 判据键；无 180s 可靠成交 → null fail-closed
            priceVsMean180Pct: _priceVsMean180Pct,
            // T185 价格动量短窗三键（2026-11-18 recoveryHold「正在回涨」判据载体，
            // 案源 bt-v153 0x89aa…7777 闪砸 V 反被 bypass 卖在半山腰）：口径与 BP
            // snapshot chgOf 逐字同源（末可靠价 vs W 秒前最近可靠价，窗内无更早价
            // 自序列首价起算）；原料=可靠价链时序 _relPriceTrend（chainLate/outlier/
            // 尘不进）；cutoff 基准=序列末 ts（断流票动量冻结=无回涨证据不冒充）。
            // chg5Pct=recoveryHold 主判据；chg10Pct/chg30Pct 纯观察（阈值待分布
            // 裁定）；序列空=未见可靠价 null fail-closed（裸比较恒 false 不拦）
            chg5Pct: _need('chg5Pct') ? _chgOfWindow(state._relPriceTrend, 5) : null,
            // T299 续六 5 秒低点反弹幅度 %（≥0；与 chg5Pct 同源 _relPriceTrend，
            // 末价即 5s 最低价时=0，先砸后弹时为正；无可靠价=null fail-closed）
            reboundFromLow5sPct: _need('reboundFromLow5sPct') ? _reboundFromWindowLow(state._relPriceTrend, 5) : null,
            // T240 v9 微观动量（2026-11-27 用户裁定「临近买入的数秒在暴跌，或者
            // 买入时在暴跌」）：3s 窗动量——fire 时刻秒级暴跌形状的唯一分离键
            // （正票中位 +11.4 vs 负票 −3.0；地板 −5 切 18 票零正票）。
            // 年轻票无前窗回落首可靠价（与 chg60/300 同口径）
            chg3Pct: _need('chg3Pct') ? _chgOfWindow(state._relPriceTrend, 3) : null,
            chg10Pct: _need('chg10Pct') ? _chgOfWindow(state._relPriceTrend, 10) : null,
            chg30Pct: _need('chg30Pct') ? _chgOfWindow(state._relPriceTrend, 30) : null,
            // T240 v6 长窗趋势两键（2026-11-27 用户裁定「1 分钟/5 分钟趋势全正，
            // 拒绝接刀」——亏损最大票=短期反弹但长窗仍跌势）：60s/300s 窗动量，
            // 年轻票（无前窗）回落首可靠价=出生以来涨幅口径；null=无可靠价
            // fail-closed（裸比较恒 false 不触发）
            chg60Pct: _need('chg60Pct') ? _chgOfWindow(state._relPriceTrend, 60) : null,
            chg300Pct: _need('chg300Pct') ? _chgOfWindow(state._relPriceTrend, 300) : null,
            // T239 持续趋势斜率（2026-11-25 金狗「上涨趋势形成后一直拉盘/散户慢速
            // 拉升盘」两分类——用户方法「价格均值回归线往上，拒绝太陡也拒绝太平」）：
            // MA60 均线在 60s 地平线上的涨跌 %，校准带 [5,60]（bt 校准：域内点斜率
            // <5=太平、>60=垂直发射）；前窗空=未见足量可靠价 null fail-closed
            // （新类型条件恒不命中）。详见 _priceMaSlopeOf
            priceMa60SlopePct: _need('priceMa60SlopePct') ? _priceMaSlopeOf(state._relPriceTrend) : null,
            // ── T245 上涨趋势认知 7 键（2026-11-28 计划；口径/null 语义见
            // _trendCognitionFactors；TREND_SWING_PCT=10 摆动阈值 phase 2 校准）──
            riseLegSec: trendCog.riseLegSec,
            // ── PT131 从最低价块到最高价块的块跨度（破发后一秒爆拉票跨度小；慢涨票跨度大）──
            minMaxBlockSpan: blockRiseLeg.minMaxBlockSpan,
            fallLegSec: trendCog.fallLegSec,
            fallLegDepthPct: trendCog.fallLegDepthPct,
            // T277 买入后有效腿两键（止损 A/B/F 腿与第六门/T257b 豁免判据现行键——「买入点位
            // 不能在下跌腿里」：腿龄只计买入后、深度只算买入后新增；null 语义见 _trendCognitionFactors）
            fallLegSecAfterEntry: trendCog.fallLegSecAfterEntry,
            fallLegDepthPctAfterEntry: trendCog.fallLegDepthPctAfterEntry,
            // T313 续六 块级柔性下跌腿四键（同块末价抗夹子 + 轻度回弹 <flexFallSwingPct 不重置）
            fallLegSecFlex: flexFall.fallLegSecFlex,
            fallLegDepthPctFlex: flexFall.fallLegDepthPctFlex,
            fallLegSecFlexAfterEntry: flexFall.fallLegSecFlexAfterEntry,
            fallLegDepthPctFlexAfterEntry: flexFall.fallLegDepthPctFlexAfterEntry,
            fallLegMaxDrop3sPct: trendCog.fallLegMaxDrop3sPct, // T269 直线砸盘（腿内任意 3 秒窗口最大跌幅；第六门豁免判据源）
            surgeStartSec: trendCog.surgeStartSec,
            riseLegAmplPct: trendCog.riseLegAmplPct,
            riseConcentrationPct: trendCog.riseConcentrationPct,
            // T290 涨幅聚焦度·终点切（桶自末价点往回切的最大桶涨幅占比——riseConcentrationPct 的镜像）
            riseConcentrationEndPct: trendCog.riseConcentrationEndPct,
            launchPullbackN: trendCog.launchPullbackN,
            launchMaxPullbackPct: trendCog.launchMaxPullbackPct,
            riseLegStartVsFirstPct: trendCog.riseLegStartVsFirstPct,
            // T289 买入前最后 3 秒完成的涨幅占当前上涨腿涨幅的百分比（FP62 spike_end_entry 判据键）
            riseLegTailJumpSharePct: trendCog.riseLegTailJumpSharePct,
            swingDirSwitchN: trendCog.swingDirSwitchN,
            tradedBlkConcPct: trendCog.tradedBlkConcPct,
            // ── T249 有交易块窗族（2026-11-28 用户裁定「不能只看时间」）：块窗
            // 涨幅三键+块数观察键——口径/null 语义见 _tradedBlockChgFactors ──
            tradedBlkChg5Pct: blkChg.tradedBlkChg5Pct,
            tradedBlkChg10Pct: blkChg.tradedBlkChg10Pct,
            tradedBlkChg20Pct: blkChg.tradedBlkChg20Pct,
            tradedBlkCount: blkChg.tradedBlkCount,
            // T142 破发豁免锚（2026-11-15 ASTER 0x31e2…7777 案，用户裁定「价格已经
            // 完全破发，这种情况理应豁免」）：现价 vs 平台常量发行价——**纯常量、
            // 刻意不吃 T130/T134 地板**（地板锚被砸穿后反弹会掩盖「已破发」事实：
            // ASTER 被砸到 −24% 后买点地板锚 +19% 而常量锚 −13%）。**T145（同日
            // 语义修正）起退出 ladder 门串改纯观察**——现价口径回答「此刻是否破发」，
            // 而立法本意是「价格**经历过**破发=前期买入者已离场」的历史事实锚
            // （ASTER 触发时恰仍在水下 −17%~−21% 故当时验证未暴露；深砸后反弹
            // 回发行价上方再触发的同形状票会被现价口径漏豁免），消费点移交
            // launchMinVsFloorPct。
            launchConstVsPct: (() => {
                if (!(state._relPriceBnb > 0)) return null;
                const c = _resolveLaunchPriceBnb(state.platform, state.quoteToken);
                return (c > 0)
                    ? parseFloat((100 * (state._relPriceBnb / c - 1)).toFixed(2)) : null;
            })(),
            // T145 「经历过破发」豁免锚（ladder v22 首两波门豁免臂 `OR
            // launchMinVsFloorPct < 0`，2026-11-15 用户三裁定「小于参照锚即可；
            // min(常量, 首买价)；替换」）：**历史最低可靠价**（T134 `_minRelPriceBnb`
            // 滚动最低，BUY/SELL 皆算）vs **T130 口径地板**=min(平台常量, 首笔买入
            // 可靠价)——分母刻意**不含** T134 滚动最低（分子已是滚动最低，分母再含
            // 则 ≤0 恒真=豁免臂无条件真废掉首两波门）。语义：价格**曾**低于发行锚
            // （正常票=跌破常量；低开票=跌破首买价=首批买入者被套离场）——与 f0/
            // wave 同族的出生后历史事实锚，非当下状态锚。严格 `< 0` 才豁免（=0
            // 为首笔即最低从未破位，不豁免）；null=未知平台无常量/未见可靠价 →
            // 裸比较恒 false 不豁免（宁拦不冒充）。知情取舍（用户裁定）：阈值取 0
            // 意味着低开票盘中创过**任意**新低即豁免首两波门（浅破也算「经历过」）
            launchMinVsFloorPct: (() => {
                if (!(state._minRelPriceBnb > 0)) return null;
                const floor = _floorLaunchPriceBnb(
                    this._perTokenLaunch(state),
                    state._firstBuyPriceBnb,
                );
                return (floor > 0)
                    ? parseFloat((100 * (state._minRelPriceBnb / floor - 1)).toFixed(2)) : null;
            })(),
            // T170b 破发档断流延长锚（2026-11-18 用户裁定「如果是已经相对 配置/首买
            // 价格 -5% 以上，也就是破发，则延长到 3 分钟」）：**现价** vs **T130 地板**
            // =min(平台常量, 首笔买入可靠价)——分母刻意**不含** T134 滚动最低（用户
            // 点名口径：「currentVsLaunchPct 是相对于配置价/首买价/已经历的最低价的
            // 上涨幅度，而这里必须要去掉已经历的最低价，否则如果之前就破发过，这里
            // 就只能比之前的破发价还要低，这不行」——历史破发回弹票的滚动最低垫低
            // T139 地板使 curVs 显示高涨幅，真实破发位置被掩盖）。与 launchMinVsFloor
            // Pct 同分母（T130 地板）不同分子（本键=现价当下状态锚，彼键=滚动最低
            // 历史事实锚）。null=未见可靠价/未知平台无锚 → 破发臂 fail-closed 不触发
            // （stallClose almost 档照常吃 currentVsLaunchPct，两臂独立）。
            currentVsFloorPct: (() => {
                if (!(state._relPriceBnb > 0)) return null;
                const floor = _floorLaunchPriceBnb(
                    this._perTokenLaunch(state),
                    state._firstBuyPriceBnb,
                );
                return (floor > 0)
                    ? parseFloat((100 * (state._relPriceBnb / floor - 1)).toFixed(2)) : null;
            })(),
            // T402 续六 破发历史事实锚：历史最低可靠价 vs 首笔成交价 %（<0=曾跌破首笔成交价=破发；
            // 0=首笔即最低未破发；null=无可靠价/无首价 fail-open）。供 FP 臂 mm_launch_break_big_age。
            minVsFirstPricePct: (() => {
                if (!(state._minRelPriceBnb > 0) || !(state.firstPriceBnb > 0)) return null;
                return parseFloat((100 * (state._minRelPriceBnb / state.firstPriceBnb - 1)).toFixed(2));
            })(),
            // 毕业进度（E5 卖侧）：four.meme = 可靠价市值 / 72 锚（实测 11 token 收敛 72.1）；
            // flap/gang = 资金口径 池净入金 / 毕业阈值（flap 2026-10-24 替换价格锚：R 恒比
            // 假设实证不成立，豆皮/水 0.716/0.754 峰值够不着 0.9/0.98 死臂；gang 2026-10-27
            // 同口径——阈值链在 _graduationFundsThreshold 内分平台：flap=per-quote 学习值
            // ?? 常量，gang=graduationThresholdBnb ?? 15）。four.meme 用 _relPriceBnb 而非
            // currentPrice——V1 实证尘价/异常巨量 tick 可把任意价口径推到 >1 假触发
            graduationProgress: state.platform === 'flap' || state.platform === 'gang'
                ? this._graduationFundsProgress(state)
                : (state.totalSupply > 0 && state._relPriceBnb > 0)
                    ? (state._relPriceBnb * state.totalSupply) / this._fp.graduationAnchorBnb
                    : null,

            tweetAuthorType: 0, // 叙事已解耦，恒 0
            dataCollectionRound: state.dataCollectionRound,

            // ── tick 原生活跃度因子 ──
            tradeCount: state.tradeCount,
            buyCount: state.buyCount,
            sellCount: state.sellCount,
            uniqueTraderCount: state.uniqueTraders.size,
            buyVolumeBnb: state.totalBuyBnb,
            // 跨 prune 全史累计三键（2026-11-26 캐시덕 0xe48e 案：冷寂重启票 prune 重建
            // 后 buyVolumeBnb 只含重启后量，「生命周期结束」判据需要全史口径——存实例级
            // this._lifetimeVolumes，prune 不清；有证据零值语义（0=累计至今确为 0）
            lifetimeBuyVolumeBnb: (this._lifetimeVolumes.get(state.tokenAddress) || { buy: 0 }).buy,
            lifetimeTradeVolumeBnb: (() => {
                const lv = this._lifetimeVolumes.get(state.tokenAddress);
                return lv ? lv.buy + lv.sell : 0;
            })(),
            // 新钱包持仓占比（2026-11-26 用户裁定「无 GMGN 画像/胜率为 0 全部视为新钱包」
            // +「砍 ≥80% 一刀」——机器盘新钱包持仓占比高）：新钱包正净持仓 token ÷ 全部
            // 钱包正净持仓 token ×100。画像集未注入 → null fail-closed（条件裸比较恒
            // false 不触发）；无持仓 → 0（有证据零值）。增量维护见 _applyWalletAggregation
            freshWalletHoldPct: _freshProfilesInjected
                ? ((state._allHoldTokens || 0) > 0 ? parseFloat(((state._freshHoldTokens || 0) / state._allHoldTokens * 100).toFixed(2)) : 0)
                : null,
            // 独立买入钱包数（T76 2026-10-27 注意力空转观测键原料）：K 组对敲族
            // _buyerAddresses 全史 Set 的 size——曾买入即计入（清仓不回退），与
            // buyVolumeBnb 同刻同源；GMGN 层 gmgnVisitorsPerBuyer 比值的分母
            buyWallets: state._buyerAddresses.size,
            // 本仓买入臂 pointType（T240 做市专属卖腿判臂键）：null=未买/非 pointType
            // 路径；写一次（markBoughtByPointType）。卖侧做市专属逻辑（做市币止损档 /
            // 做市形态破位 / 做市币止损腿 / 硬止损排除 / 亏损形态失去豁免）按 market-maker-types.js
            // 的做市类型清单判臂（T313 起两个做市类型）——重启恢复由引擎从 trade metadata 回填
            boughtByPointType: state._boughtByPointType != null ? state._boughtByPointType : null,
            // T367 买入前提失效（1=待确认∧未确认∧已超时/确认腿门拒；0=无前提/已确认/未超时）——
            // 策略包因子卖腿 premiseFailExit 触发条件；随 now 走钟
            entryPremiseFailed: _entryPremiseFailed,
            // 买入点位时刻前 30s 成交额（T265 续二 低活跃度断流过滤门判据源；写一次
            // markEntryActivity；null=未锁存=门层不生效——断流止损照常）
            entryActTotalBnb30s: state._entryActTotalBnb30s != null ? state._entryActTotalBnb30s : null,
            // T268 疑似弱庄币 latch（写一次 markEntryWeakZhuang；1=买入信号点分类
            // suspected_weak_zhuang / 0=非弱庄 / null=未锁存=时间腿不触发、门不生效）
            entryWeakZhuangShape: state._entryWeakZhuangShape != null ? state._entryWeakZhuangShape : null,
            // 纠正过错式买入：最近一次策略卖出腿 kind（覆盖写 markLastExitKind；
            // 'stall'/'downtrend'/'weak_zhuang'/'other'/null）。回补腿按它区分触发源。
            lastExitKind: state._lastExitKind != null ? state._lastExitKind : null,
            // 纠正过错式买入：卖出后秒数（现算 = now − 卖出成交时刻；null=从未策略卖出）。
            // 纠错式回补要求「卖出后很快买回」——间隔太久不是纠错是另一次判断。
            secSinceLastExit: (state._lastExitAt != null && typeof now === 'number' && Number.isFinite(now))
                ? Math.max(0, parseFloat(((now - state._lastExitAt) / 1000).toFixed(2))) : null,
            // 纠正过错式买入：已回补标志（写一次 markRebought；1=已回补/null=未回补）。
            // 跨腿每票补一次去重（两回补腿 condition 前置 rebought == null）。
            rebought: state._rebought != null ? state._rebought : null,
            // 纠正过错式买入·续三：最近一次断流卖出时弱庄无承接通过门命中（覆盖写
            // markLastExitWeakZhuang；1=弱庄无承接/null=未发生过断流卖出）。断流回补腿
            // 据此排除「卖出时确认弱庄无承接」的票。
            lastExitWeakZhuang: state._lastExitWeakZhuang != null ? state._lastExitWeakZhuang : null,
            // GMGN 画像买家占比（2026-11-27 T240 做市臂「散户包场保护」原料）：
            // 全史买家中库内画像钱包数占比 %（wallet=sender||trader 同 K 组口径；
            // 名单空 Set=保护门全开恒 0；无买家=null——条件须带 IS NULL 臂 fail-open）。
            // ⚠回测前视声明：名单=「现在」的 30d 画像库快照，历史窗口引用有前视面
            gmgnProfiledBuyerPct: state._gmgnBuyerSeen.size > 0
                ? parseFloat((100 * state._gmgnBuyerProfiled / state._gmgnBuyerSeen.size).toFixed(2)) : null,
            // 去簇人气量：totalBuyBnb − 簇钱包全史买入合计（_buyerVolume 钱包段 K 组
            // 原料，sender 真值口径）。买入是历史量只增不减——簇钱包拉过盘再砸盘的量
            // 照扣（对倒垫出的人气假象正是本键要剔除的）；null wallet 买入行无法归集
            // → 留在分子（照计量不冒充归属）；名单未启用 → 不扣=原值
            buyVolumeBnbExSybil: _sybilRosterActive ? state.totalBuyBnb - _sybilClusterBuyBnb : state.totalBuyBnb,
            // ── T70→T88 路由占比键（2026-10-26 智子/币安1986 案：early 90s 冻结窗
            //    对慢热票结构性失真——币安1986 前 90s 仅 dev 自倒 routerPct 冻结 0、
            //    90-300s 散户蜂拥 110 笔也改不了冻结值）。routerPct=买点时刻全史
            //    实时值，判 trader 层 AGGREGATOR_ROUTER_ADDRS（GMGN 等）只计买腿，
            //    口径对齐 early 同名臂。（同族全史净比键 tradesNetBuyRatio 已随 T88
            //    2026-10-28 断代——换 tradesNetBuyRatioLongWin 尾 100 笔；本键维持
            //    全史：路由占比无「砸盘拖低」形状，分子分母同源无时漂）──
            tradesRouterPct: state.totalBuyBnb > 0
                ? parseFloat((state.totalRouterBuyBnb / state.totalBuyBnb * 100).toFixed(2)) : 0,
            // ── T251b GMGN 路由占 router 买入比（2026-11-28 用户裁定「=100 纯 GMGN
            //    的干掉」——router 买入全部走 GMGN 主路由=单一入口包场形状；fire 前
            //    全史累计，与 tradesRouterPct 同写点同口径；null=无 router 买入
            //    fail-open 放行；0=有 router 买零 GMGN 有证据零值）──
            gmgnRouterBuySharePct: state.totalRouterBuyBnb > 0
                ? parseFloat((state.gmgnRouterBuyBnb / state.totalRouterBuyBnb * 100).toFixed(2)) : null,
            // ── T253 对倒门两键（2026-11-28 用户裁定「买笔占比>80 ∧ ≥0.02B
            //    wash≥4」）：买笔占比=全量 tick 计数比；对倒钱包数=≥0.02B 单笔
            //    双向钱包交集（机器对倒盘：高买占比外表下同批钱包自买自卖）──
            buyCountRatioPct: state.tradeCount > 0
                ? parseFloat((state.buyCount / state.tradeCount * 100).toFixed(2)) : null,
            washWalletCount: _need('washWalletCount') ? (() => {
                let c = 0;
                for (const d of state._washDirs.values()) if (d.b && d.s) c++;
                return c;
            })() : 0,
            // ── T77→T87→T88 净买窗三键（T77 立短窗；T87 0xdf7a 案换轨最近 N 笔；
            //    T88 全史键断代换长窗 M 笔——用户裁定「全量买卖比没必要，检测一个
            //    趋势」）。ShortWin=尾 20 笔即时流；LongWin=尾 100 笔主趋势（环空
            //    null fail-closed，全卖 -100 有证据零值）；ShortWinBnb=短窗买量
            //    观察键（进场证据量审计，刻意不进条件串）──
            tradesNetBuyRatioShortWin: netBuyWin.tradesNetBuyRatioShortWin,
            tradesNetBuyShortWinBnb: netBuyWin.tradesNetBuyShortWinBnb,
            tradesNetBuyRatioLongWin: netBuyWin.tradesNetBuyRatioLongWin,
            // T388 块窗净额失衡度（最近 netBuyWinBlocks 个块号 (买−卖)/(买+卖)×100；<0=净卖压；
            // 窗内无成交 null fail-open）——mm_heavy_sell_pressure 臂新判据键（旧盘口笔数窗
            // tradesNetBuyRatioLongWin 保留不动，其它条件串照旧引用）
            blkNetBuyRatioPct: _blkNetBuyRatioVal,

            // ── T137 KOL HOLD 两键（2026-11-13 KOL 研究：pp≥100 ∧ famous 仍在
            //    入场 → 延缓该卡卖出吃到高点）。token 级（未持仓也发射——观察用）：
            //    sinceLastFamousBigBuySec=距最后 ≥famousBigBuyBnb famous 买的秒数
            //    （null=从未有/roster 未加载 → 裸比较恒 false → HOLD 不触发 fail-open，
            //    无 famous 的票零影响）；recentFamousSellBnb=famousSellWinMs 窗内
            //    famous 卖出合计（释放臂原料；0=无卖出有证据零值非 null）──
            sinceLastFamousBigBuySec: state._famousBigBuyLastAt === null ? null
                : Number(((now - state._famousBigBuyLastAt) / 1000).toFixed(1)),
            recentFamousSellBnb: Number(this._famousSellWindowBnb(state, now).toFixed(4)),
            // T227d 状态窗新入场判据：距最近任意金额 famous 买的秒数（null=从未有
            // famous 买 → 配合 circPct=0 状态臂不命中 fail-open）。用户裁定「止盈也
            // 很常见……只要有新入场的即可」——释放只看本键出窗，不看卖出金额。
            sinceLastFamousAnyBuySec: state._famousAnyBuyLastAt === null ? null
                : Number(((now - state._famousAnyBuyLastAt) / 1000).toFixed(1)),
            // T227 状态窗卖出挂起秒数（famousHold 状态臂释放载体）：null=无挂起
            //（famous 未卖过/买入已续命）→ 状态臂继续 HOLD；数值 ≥ stateNoRebuySec
            //（缺省 60）=卖出后无 famous 新买满窗 → 释放放行卖出。now 由入参传入。
            famousSellPendingSec: state._famousSellPendAt === null ? null
                : Number(Math.max(0, (now - state._famousSellPendAt) / 1000).toFixed(1)),
            // ── T183 聪明钱流两键（2026-11-18 bt-v150 0x2f17 案：smartHold 卖出
            //    过滤臂原料，T137 逐行镜像）。token 级发射：null=从未有聪明钱大买/
            //    roster 未加载 → smartHold 不命中 fail-open（无聪明钱的票零影响）；
            //    0=窗内无卖出有证据零值非 null ──
            sinceLastSmartBigBuySec: state._smartBigBuyLastAt === null ? null
                : Number(((now - state._smartBigBuyLastAt) / 1000).toFixed(1)),
            recentSmartSellBnb: Number(this._smartSellWindowBnb(state, now).toFixed(4)),
            // ── T228k 机器净买窗键（machineHold 卖出过滤臂原料，2026-11-24 流轴探针
            //    立法）：180s 机器钱包净买 BNB（买正卖负，符号流环求和）。0=窗内无机器
            //    行/净额归零（有证据零值）；roster 未加载 → 本键恒 0（名单空 Set 语义
            //    同 smart——文件缺失 fail-open 放行不锁死卖出）──
            machineNetBuy180: _need('machineNetBuy180') ? (() => {
                const cutoff = now - this._fp.machineFlowWinMs;
                let net = 0;
                for (const e of state._machineFlowRing) {
                    if (e.ts >= cutoff) net += e.b;
                }
                return Number(net.toFixed(4));
            })() : 0,
            // ── T228 smartHold 状态臂键族（T227d 逐行镜像）：smartCopyWalletCircPct=
            //    smart 单钱包最大正净持仓 ÷ 流通（0=名单空/无命中放行）；smartAnyBuy=
            //    距最近任意金额 smart 买的秒数（null=从未买 → 状态臂不命中 fail-open；
            //    小买/尘买也推进=全量区写点）。「止盈也很常见，只要有新入场的即可」
            //    语义自 famous 扩到 smart——卖出金额不构成释放，唯一释放判据=出窗 ──
            smartCopyWalletCircPct: smartCopyWalletCircPct,
            sinceLastSmartAnyBuySec: state._smartAnyBuyLastAt === null ? null
                : Number(((now - state._smartAnyBuyLastAt) / 1000).toFixed(1)),
            // ── T318 smart 大持仓剩余比两键（smartHold「大持仓基本卖完就放行」臂原料；上方已算好）：
            //    smartBigPosRemainPct = 大持仓钱包此刻 Σ正净持仓 ÷ Σ峰值净持仓 ×100（null=缺证据）；
            //    smartBigPosWallets = 大持仓钱包数（0 语义：名单未加载 / 无）──
            smartBigPosRemainPct: smartBigPosRemainPct,
            smartBigPosWallets: smartBigPosWallets,
            // ── T320 famous 行为分组命中四键 × 四组（上方已算好）：分组 = 名单 behavior 段；
            //    BuyN 已买过的钱包数 / BuyBnb 累计买入额 / HoldSharePct 此刻持仓占比 / SinceBuySec 距最近买入秒数 ──
            famousScalperBuyN: _fScalper.buyN,
            famousScalperBuyBnb: _fScalper.buyBnb,
            famousScalperHoldSharePct: _fScalper.hold,
            famousScalperSinceBuySec: _fScalper.since,
            famousSwingBuyN: _fSwing.buyN,
            famousSwingBuyBnb: _fSwing.buyBnb,
            famousSwingHoldSharePct: _fSwing.hold,
            famousSwingSinceBuySec: _fSwing.since,
            famousHolderBuyN: _fHolder.buyN,
            famousHolderBuyBnb: _fHolder.buyBnb,
            famousHolderHoldSharePct: _fHolder.hold,
            famousHolderSinceBuySec: _fHolder.since,
            famousPartialBuyN: _fPartial.buyN,
            famousPartialBuyBnb: _fPartial.buyBnb,
            famousPartialHoldSharePct: _fPartial.hold,
            famousPartialSinceBuySec: _fPartial.since,

            // ── 交易活跃度滑窗 act* 9 键（2026-10-15；取代已删的 cycle 分桶路由。
            //    全史口径 tradeCount 族之外的短窗维度；0=空窗有证据零值非 null；
            //    actTotalBnb=T133 2026-11-10「低活跃度」判据键（buy+sell））──
            actBuyBnb: activity.actBuyBnb,
            // T358 尾窗买盘两键（做市买点帧门 mm_tail_quiet 载体）：最近 4/6 秒买单额（BNB，
            // 四位小数；窗 [now-W, ∞) 无上界同 act 族；0=窗内无买单有证据零值）——口径见 _activityFactors
            tailBuyBnb4s: activity.tailBuyBnb4s,
            tailBuyBnb6s: activity.tailBuyBnb6s,
            actSellBnb: activity.actSellBnb,
            actNetBnb: activity.actNetBnb,
            actTotalBnb: activity.actTotalBnb,
            // T218 多粒度冷窗四键（2026-11-23 用户提案：15/30/60s 三窗均 low=
            // 冷却经过考验——黄金坑腿条件载体；300s=观察键不进条件）
            actTotalBnb15s: activity.actTotalBnb15s,
            actTotalBnb30s: activity.actTotalBnb30s,
            // T280e 买前涌入钱包过多（2026-12-01 用户裁定「作为 BP 过滤因子，就说 买前涌入钱包过多」）：
            // 买前 30s 买入参与钱包数，**捆绑合一**（同块+同额的多地址算 1 个参与者——有组织扫筹
            // 不冒充散户蜂拥）。分组键 (bn, bnb.toFixed(6)) 与诊断口径一致（steady 三窗 16 票负桶
            // 按此口径标定线值 12：仅 1 赢家、三窗全负、大亏率 80%）。null=窗内无买入（无涌入证据）
            crowdWallets30s: _need('crowdWallets30s') ? (() => {
                const lo = now - 30000;
                const grp = new Map();
                for (const e of state._activityEvents) {
                    if (!e.buy || e.ts < lo || e.ts > now || e.bn == null) continue;
                    const k = e.bn + '|' + Number(e.bnb).toFixed(6);
                    if (!grp.has(k)) grp.set(k, new Set());
                    if (e.w != null) grp.get(k).add(e.w);
                }
                return grp.size > 0 ? grp.size : null;
            })() : null,
            // T293 最后一分钟超小额买单簇两键（FP64 tiny_buy_crowd 判据源）：buyCount60s=买前 60s 内单笔 ≥ 尘线
            // （TINY_BUY_CROWD_DUST_BNB）的买入笔数——原始笔数口径、有证据零值（窗内 0 笔=0）；
            // tinyBuySharePct60s=其中单笔 <0.049B 的占比 %（窗内 0 笔=null 缺证据，臂 fail-open 不冒充）
            buyCount60s: tinyBuyCrowd.count,
            tinyBuySharePct60s: tinyBuyCrowd.tinySharePct,
            actTotalBnb60s: activity.actTotalBnb60s,
            // T225 段值键（用户口径「一分钟活跃度≈15 秒活跃度」：拉盘点前 (15s,60s]
            // 段成交≈0=卖完后死透直到此刻；独舞腿/pointType 条件载体）
            actTotalBnb60Ex15: activity.actTotalBnb60Ex15,
            actTotalBnb90s: activity.actTotalBnb90s,
            actTotalBnb90Ex60: activity.actTotalBnb90Ex60,
            actTotalBnb60Ex15Buy: activity.actTotalBnb60Ex15Buy,
            actTotalBnb90Ex60Buy: activity.actTotalBnb90Ex60Buy,
            // T259b 拆单撑盘带三键（2026-11-29）：90s 拆单买额/钱包数/占比——
            // 门 split_buy_mid（占比 [15,30)）原料；null=窗内无买 fail-closed
            splitBuyBnb90: activity.splitBuyBnb90,
            // T259b 空窗分界形状四键（2026-11-29 用户裁定「落 45s/75%/1.5×」）：
            // steady 腿条件子句原料；null=腿内块<2 fail-closed
            legMaxGapSec: trendCog.legMaxGapSec,
            legGapRatioPct: trendCog.legGapRatioPct,
            legPreGapBuyBnb: trendCog.legPreGapBuyBnb,
            legPostGapBuyBnb: trendCog.legPostGapBuyBnb,
            legPrePostBuyRatioPct: trendCog.legPrePostBuyRatioPct,
            splitBuyWallets90: activity.splitBuyWallets90,
            splitBuySharePct90: activity.splitBuySharePct90,
            actTotalBnb300s: activity.actTotalBnb300s,
            anchorTickIsBuy: activity.anchorTickIsBuy,
            buyTickBnb: activity.buyTickBnb,
            anchor15sMaxBuyBnb: activity.anchor15sMaxBuyBnb,
            actTrades: activity.actTrades,
            actTradesPerSec: activity.actTradesPerSec,
            actTradesPerSec30s: activity.actTradesPerSec30s,
            tradedBlkWin30s: _need('tradedBlkWin30s') ? this._tradedBlkWin30s(state, now) : 0,
            tradedBlkWin60s: _need('tradedBlkWin60s') ? this._tradedBlkWin60s(state, now) : 0,
            actTraders: activity.actTraders,
            actBuyers: activity.actBuyers,
            actSellers: activity.actSellers,
            actNewTraders: activity.actNewTraders,
            // ── T245 上涨趋势认知密度三键（2026-11-28 计划；快变量 10s 窗——
            // 分析用落库 fire 因子现算，线值以引擎 A/B 定）──
            actTradersPerBnb: activity.actTradersPerBnb,
            actNewTradersRatio: activity.actNewTradersRatio,
            actAvgTradeBnb: activity.actAvgTradeBnb,

            // ── T236 缓慢发育点位两键（2026-11-24 用户提案「前期币没涨过，慢速的
            //    相对大额交易」pointType slow_develop_early 三刀之②③）：
            //    sinceLaunchTrades=全史总笔数（买+卖；0=有证据零值）；
            //    bundledAvgTradeBnb300=300s 窗捆绑口径平均交易额（0=空窗有证据零值；
            //    口径见 _bundledAvgTradeFactors 注释）；effBuyers=观察键──
            sinceLaunchTrades: state._totalTrades,
            bundledAvgTradeBnb300: Number((bundledAvg.winBuyBnb / bundledAvg.effBuyers).toFixed(4)),
            bundledEffBuyers300: bundledAvg.effBuyers,

            // ── T237 做市节奏两键（2026-11-25 用户提案「做市痕迹票识别」）：
            //    tradesPerSecSinceLaunch=全史总笔数÷秒龄（做市票 ≥1.5 级 vs 对照
            //    ≤0.57 级；null=龄为 0 fail-closed）；
            //    blockGapLe1Pct64=最近 64 个相邻 tick 块间隔 ≤1 的占比 %（做市票
            //    ≥85 级 vs 对照 ~61；null=环不足 2 个间隔=证据不足 fail-closed——
            //    节奏键是「每 block 都有交易」的因子化）──
            tradesPerSecSinceLaunch: tokenAgeSec > 0
                ? parseFloat((state._totalTrades / tokenAgeSec).toFixed(4)) : null,
            blockGapLe1Pct64: state._blockGapRing.length >= 2
                ? parseFloat((100 * state._blockGapRing.reduce((acc, g) => acc + (g <= 1 ? 1 : 0), 0) / state._blockGapRing.length).toFixed(2))
                : null,
            // ── T298 做市近期节奏键（2026-12-03 用户「前期允许更大比例空缺，做市也要启动阶段，
            //    形态形成后没有太大空缺就好」=低价区空缺豁免）：blockGapLe1Pct16=最近 16 个相邻
            //    tick 块间隔 ≤1 的占比 %——只看近期节奏，把启动阶段的空窗滚出窗口（否则 SIF/cz4/1/.AI
            //    这类「启动有空窗、成形后无空窗」的做市票被 64 窗里的早期空窗误拦）。从同一 ring 的
            //    末尾 16 个取（ring 上限 64 不裁小，旧键 blockGapLe1Pct64 语义不变）──
            blockGapLe1Pct16: state._blockGapRing.length >= 2
                ? parseFloat((100 * state._blockGapRing.slice(-16).reduce((acc, g) => acc + (g <= 1 ? 1 : 0), 0) / state._blockGapRing.slice(-16).length).toFixed(2))
                : null,
            // ── T298 做市同块捆绑钱包块密度（2026-12-03 用户「有些做市者不用等额捆绑，就是
            //    捆绑钱包；等额捆绑是明显特征，但非等额捆绑也没问题」→ 捆绑+大额一切算比例）：
            //    做市块（大额单≥0.3B ∨ 同块≥3钱包）÷ 买入块数。null=闭合块<阈值 证据不足 fail-closed
            //    （阈值=密度稳定最小块数；2026-12-03 用户「看看能不能尽量提前」→ 8→4 试测，
            //     离线重建证 114/121 票密度在第 3 块就 ≥50%，8 块门槛过度保守；但 57 票会振荡掉回）──
            bundleBlockDensityPct: state._buyBlockCount >= 4
                ? parseFloat((100 * state._bundleBlockCount / state._buyBlockCount).toFixed(2))
                : null,

            // ── T299 续 bundle2WalletBnbSharePct（PT132）：同块 ≥2 钱包块的合计 BNB ÷
            //    全部已闭合买入块合计 BNB ×100。BNB 加权口径——块数口径不分离（热散户票
            //    单笔大额单 0.4~1.0B 的 BNB 占比高，几个大额单就把捆绑比例稀释掉）；
            //    「捆绑≥2钱包 BNB 占比 <63」= 超活跃散户（大额单主导、捆绑缺失），
            //    做市币逐块多钱包协同 ≥63。null=无已闭合买入块 证据不足 fail-closed ──
            bundle2WalletBnbSharePct: state._totalBuyBlockBnb > 0
                ? parseFloat((100 * state._bundle2WalletBnb / state._totalBuyBlockBnb).toFixed(2))
                : null,
            // T363 窗口化同块双钱包占比：最近 16 个已闭合买入块（排除当前最大未闭合块）
            bundle2WalletBnbShareWinPct: _need('bundle2WalletBnbShareWinPct') ? this._buyBlockWinSharePct(state) : null,
            // T363 修订 窗口化同块双钱包占比（32 个已闭合买入块）
            bundle2WalletBnbShareWin32Pct: _need('bundle2WalletBnbShareWin32Pct') ? this._buyBlockWinSharePct(state, 32) : null,
            // T313 续七 全史单区块买入额最大值（BNB）：巨大购买块臂 mm_giant_buy_block 的判据源
            // （SAFUPILL 0x3c0e…7777 案：同块两笔 1.97B+4.00B = 5.97B）。全史单调 max、永不遗忘；
            // 0=尚无买入（有证据零值；裸比较恒不命中）。尘 tick 不喂故不计（实时/回放尘门两端同口径）
            maxBlockBuyBnb: state._maxBlockBuyBnb > 0
                ? parseFloat(state._maxBlockBuyBnb.toFixed(4)) : 0,
            // T313 续三十六 两个最大单块买入额之和（BNB）：做市币「两个大捆绑块分两次拉高」门
            // mm_double_giant_block 的判据源。= top1 + top2 两个不同块的买入额之和；0=不足两个有买入的块。
            top2BlockBuyBnb: state._maxBlockBuyBnb > 0
                ? parseFloat((state._maxBlockBuyBnb + (state._secondBlockBuyBnb || 0)).toFixed(4)) : 0,
            // T351 mm_pure_pair_share 豁免原料（典型做市票）：blockLiquidityMedBnb=每块成交额中位（BNB；
            //   有交易块 买入+卖出 合计，升序第 floor(n/2) 个——与 postSweepMedBlockBuyBnb 同口径）；
            //   blockLiquidityCv=每块成交额变异系数（总体标准差 ÷ 均值；<2 个有交易块或均值 0 → null
            //   缺证据 fail-closed）
            blockLiquidityMedBnb: _blockLiquidityMedBnb,
            blockLiquidityCv: _blockLiquidityCv,
            // P-20261222-0625-sellpoint-buy 当前块四键（mm_early_sellpoint_block 判据载体；先算 const 写普通键）
            curBlockChgPct: _curBlockChgPct,
            curBlockTotalBnb: _curBlockTotalBnb,
            curBlockSellSharePct: _curBlockSellSharePct,
            curBlockSellBundleDump: _curBlockSellBundleDump,
            curBlockBuyBnb: _curBlockBuyBnb,
            peakMcapBnb: _peakMcapBnb,
            prevBlockSellSharePct: _prevBlockSellSharePct,
            prevBlockChgPct: _prevBlockChgPct,
            sellStreakBlocks: _sellStreakBlocks,
            // T352 mm_pure_pair_share 豁免原料（单卖方块）：块内卖出钱包恰 1 个（允许同块有买入）的块累计卖出 BNB
            //   （钱包段真 sender 累计；0=无此类块有证据零值）
            singleSellerBlockSellBnb: _singleSellerBlockSellBnb,
            // T313 续十 大单钱包出货两键（原料与口径见 _applyWalletAggregation 写点）：
            //   「单笔最大买入之后又卖出 ≥2 笔」的钱包里取单笔买入额最大的那个——
            //   dumpingBuyerMaxBuyBnb = 它的单笔最大买入额（0=无此类钱包=有证据零值，裸比较恒不命中）；
            //   dumpingBuyerLastSellSec = 它最近一笔卖出距评估时刻的秒数（null=无此类钱包）。
            //   线值不在键里：因子门臂 mm_big_buyer_dumping（≥1.5B ∧ 距今 ≤10s）。
            dumpingBuyerMaxBuyBnb: _dumpBest ? parseFloat(_dumpBest.mb.toFixed(4)) : 0,
            dumpingBuyerLastSellSec: _dumpBest ? parseFloat(Math.max(0, (now - _dumpBest.lastSellTs) / 1000).toFixed(1)) : null,

            // （首窗累计 earlyTrades* 10 键已随 T71 2026-10-26 删除——冻结窗族整族退役，
            //  净买/路由消费键换 tradesNetBuyRatio/tradesRouterPct 全史实时对；legacy
            //  preBuy DB 宿主独立存续）

            // ── 同 block 首买簇捆绑检测 bundle* 6 键（2026-10-16 BITCAT 案：
            //    5 bundler 同 block 首买 52.5% 窗内买盘，fire 峰顶买入后同 block 清仓
            //    -35.8%。Phase 1 纯观察键不进任何条件；0=空窗有证据零值非 null；
            //    语义/口径详见 _bundleClusterFactors 注释）──
            bundleClusterSize: bundle.bundleClusterSize,
            bundleClusterSharePct: bundle.bundleClusterSharePct,
            bundleClusterAmountRatio: bundle.bundleClusterAmountRatio,
            bundleClusterEvenGap: bundle.bundleClusterEvenGap,
            bundleClusterSameTrader: bundle.bundleClusterSameTrader,
            maxBlockBuyCircPct: bundle.maxBlockBuyCircPct,
            // 存量口径簇集中度（2026-10-25 A/B 对比用户裁定进条件门，替换
            // bundleClusterSharePct 门位；恒 ≥ maxBlockBuyCircPct；0=无买入块/
            // 流通≤0 有证据零值非 null；口径见 _bundleClusterFactors 注释）
            bundleClusterHoldCircPct: bundle.bundleClusterHoldCircPct,
            // 第二道存量门（同日 AIFLY 0x0bae…7777 案用户裁定）：最大两块买家并集去重
            // 正净持仓 ÷ 流通；恒 ≥ bundleClusterHoldCircPct；口径见 _bundleClusterFactors 注释
            top2BundleClusterHoldCircPct: bundle.top2BundleClusterHoldCircPct,
            // 第三块观察键（2026-10-26 同族扩展）：最大三块并集去重；不足三块退化=top2；
            // 恒 ≥ top2 ≥ top1；纯观察不进条件串（阈值裁定另议）
            top3BundleClusterHoldCircPct: bundle.top3BundleClusterHoldCircPct,
            // 等额买簇三键（T74 0x8c4a…7777 对倒案观察键）：跨块同额买入并集去重正净
            // 持仓 ÷ 流通；对分批跨块形状免疫（bundle 单块口径被稀释、sybil 名单滞后）；
            // 纯观察不进条件串（阈值须票池分布裁定）；0=无合格桶/流通≤0；
            // 口径见 _bundleClusterFactors 注释
            evenClusterHoldCircPct: bundle.evenClusterHoldCircPct,
            evenClusterWallets: bundle.evenClusterWallets,
            evenClusterGroups: bundle.evenClusterGroups,
            // ── 出生锚定捆绑簇 launch* 6 键（2026-10-17 Agentum 案方向 C：10s 滑窗迟到
            //    fire 漏创建块簇；同块臂+跨块等额臂，出窗冻结；T141 2026-11-15 增首两波
            //    两键（首块首买数/首块+≤2s 首个活跃块首买数）；口径见 _launchBundleFactors）──
            launchBundleClusterSize: launch.launchBundleClusterSize,
            launchBundleClusterSharePct: launch.launchBundleClusterSharePct,
            launchEqualClusterWallets: launch.launchEqualClusterWallets,
            launchEqualClusterBnb: launch.launchEqualClusterBnb,
            launchBigBuyBnb: launch.launchBigBuyBnb,
            // T315 续七 峰后流动性比（%）：峰值秒之后有成交各秒成交额中位数 ÷ 峰值秒成交额 ×100
            //   （流动性不是集中在购买前的一瞬间）；峰值秒之后没有有成交的秒 → null（fail-closed）
            postPeakLiqPct: _need('postPeakLiqPct') ? postPeakLiqPctOf(state._secVol) : null,
            // T448 峰后买入流动性质量三键（与 postPeakLiqPct 同窗的可靠价峰后口径）：
            //   postPeakBuyBnb = 峰后买单 BNB 合计（4 位小数；无峰后买单=0）；
            //   postPeakSmallBuyShareBnbPct = 峰后买单中单笔 < 0.08 BNB 的金额占比 %（无峰后买单=null fail-open）；
            //   postPeakSmallBuyShareCntPct = 峰后买单中单笔 < 0.1 BNB 的笔数占比 %（无峰后买单=null fail-open）。
            //   做市买点帧门 mm_post_peak_small_buy_dominant 判据源。
            postPeakBuyBnb: _postPeakBuyBnb,
            postPeakSmallBuyShareBnbPct: _postPeakSmallBuyShareBnbPct,
            postPeakSmallBuyShareCntPct: _postPeakSmallBuyShareCntPct,
            launchFirstBlockWallets: launch.launchFirstBlockWallets,
            launchFirstWaveWallets: launch.launchFirstWaveWallets,
            // T177（2026-11-18 0x6510…7777 案用户立法）出生窗最大同块卖出簇钱包数——
            // ≥10 捆绑砸盘绝对 veto 载体（ladder v30 条件串消费）；口径见 _launchBundleFactors
            launchSellBundleClusterSize: launch.launchSellBundleClusterSize,
            // T178（2026-11-18 0xa025…7777 案两波捆绑买入）波数+占流动性比两键——
            // ladder v31 G4 绝对 veto 载体；口径见 _launchBundleFactors
            launchBuyBundleWaves: launch.launchBuyBundleWaves,
            launchBuyBundleDominancePct: launch.launchBuyBundleDominancePct,
            // T357（2026-12-17 回本猴案）最早两个捆绑波次块的最小钱包数 / 最大块买入额——
            // 做市买点帧门 mm_thin_main_blocks 载体；T391 追加最早两波次块内单钱包买入额
            // 最大值 launchBundleWaveMaxWalletBnb（每钱包超小额口径）；口径见 _launchBundleFactors
            launchBundleWaveMinWallets: launch.launchBundleWaveMinWallets,
            launchBundleWaveMaxBnb: launch.launchBundleWaveMaxBnb,
            launchBundleWaveMaxWalletBnb: launch.launchBundleWaveMaxWalletBnb,
            // T393 首时点买入额 / 首时点外最大单钱包买入额——做市买点帧门
            // mm_no_buyer_after_first_wave 载体（首block大 + 无后续正常买家）；口径见 _launchBundleFactors
            launchFirstSecondBuyBnb: launch.launchFirstSecondBuyBnb,
            launchPostFirstSecondMaxWalletBuyBnb: launch.launchPostFirstSecondMaxWalletBuyBnb,
            // TOP1 持仓集中度（2026-10-16 用户裁定门键；0=无持仓证据零值非 null；
            // 口径=链上交易者集中度，creator 预 mint 不在分子，见上方注释）
            top1HolderCircPct,
            // T92 top2 持有人门（前两大净持仓合计 ÷ 同 _circDen；0=有证据零值非 null，
            // 口径=链上交易者集中度同 top1，见上方注释块）
            top2HolderCircPct,
            // 前 1/2 大净持仓占总量比例（2026-10-29 观察键，不进条件串）：分母 totalSupply
            // （不受流通进度污染）；supply 缺失 → null fail-closed，见上方注释块
            top1HolderSupplyPct,
            top2HolderSupplyPct,
            // T304 dev 筹码两键（创建交易内 dev 自买 ÷ 总量 / dev 钱包集合当前净持仓 ÷ 总量；口径见计算段）
            devSelfBuySupplyPct, devHoldSupplyPct,
            maxCopyWalletHolderCircPct,
            // 极著名钱包单钱包最大净持仓占比（2026-10-18 用户点名集合；null=未启用
            // IS NULL 臂放行 / 0 起=有证据零值；见上方注释块）
            famousCopyWalletCircPct,
            // T220 famous 总供应占比观察键（0 语义同流通版；3%/5% 帽随金鲨号案
            // 否证不立法，只发不进门——见计算处注释块）
            famousCopyWalletSupplyPct,
            // T299 续五 famous 占比两键（买额流量口径 / 当前持仓存量口径；0=名单未启用/
            // 无命中/分母为 0——见计算处注释块；单测 _test_famous_share_factors.cjs）
            famousBuySharePct, famousHoldSharePct,
            // T221 famous 跟单拥挤键（famous 买后 2s 窗非 famous 买入钱包数，
            // 全生命周期单调 max；0=无 famous 买 fail-open——见计算处注释块）
            famousFollowSlotMaxWallets,
            // famous_departure_pit（PT37）臂 A 键：famous 名单全史累计买入额
            // （0=无命中/名单未启用 fail-open——见计算处注释块）
            famousLifetimeBuyBnb,
            // PT39（2026-11-25 用户裁定「豁免 famous 特别多的（5 个或以上）」）：
            // famous 全史参与钱包数（独立地址单调累计；0=无命中 fail-open）
            famousLifetimeBuyN,
            famousParticipantWallets,
            // PT43（2026-11-25 用户裁定「N 为 2 的话，看看聪明钱的购买数量」）：
            // smart 名单全史参与钱包数（0=无命中 fail-open）
            smartLifetimeBuyN,
            // PT45（2026-11-25 用户裁定「只控拉升斜率」）：5s 窗历史最大涨幅 %
            // （单调 max 不回退；0=无可靠价基线 fail-open）
            max5sRisePct: state._max5sRisePct ? parseFloat((state._max5sRisePct * 100).toFixed(2)) : 0,
            // T279（2026-12-01 用户意见「这种在第二次购入前，出现了作弊式砸盘，不要买」）：任意 ≤10 秒窗
            // 自窗内最高价的最大跌幅 %（全史锁存不回退；0=无下跌 有证据零值）——与 maxBlockDropPct（单块）
            // 的区别=跨块的几秒级急跌也算（진돗개 10 秒 −37.2% 分散在多个块、单块最大跌幅仅 9.25%）
            max10sDropPct: state._max10sDropPct ? parseFloat(state._max10sDropPct.toFixed(2)) : 0,
            // PT45 famous 早期占比：前 10s famous 买额 ÷ 前 10s 总买额 ×100
            // （0=早期无买/无 famous 买——「占比低」=野拉盘 fail-closed 拦）
            famousEarlyBuySharePct: state._earlyBuyBnb > 0
                ? parseFloat(((state._earlyFamousBuyBnb || 0) / state._earlyBuyBnb * 100).toFixed(2)) : 0,
            // T222 臭名昭著钱包总流通持仓占比（集合合计正净持仓 ÷ 流通；0=未启用/
            // 无命中 fail-open——见计算处注释块）
            notoriousWalletCircPct,
            // T407 臭名昭著钱包总供应量持仓占比（集合合计正净持仓 ÷ totalSupply；0=未启用/
            // 无命中 fail-open；totalSupply 缺失 → null）
            notoriousWalletSupplyPct,
            // sybil 大簇钱包合计净持仓占比（2026-10-20 乌龟案用户裁定；null=未启用
            // IS NULL 臂放行 / 0 起=有证据零值；口径=合计非单钱包最大，见上方注释）
            sybilClusterHolderCircPct,
            // 做市/作弊团队名单累计买入两键（T179 bt-v147 瞬时V案；cheatCrewBuyBnb=
            // ladder v31 G5（同车 T178+T179） 绝对 veto 载体，0=名单未启用/无命中放行；cheatCrewWallets=
            // 命中成员数观察键；见上方注释块）
            cheatCrewBuyBnb,
            cheatCrewWallets,

            trendDataPoints: prices.length,

            // ═══ pumpfun 回迁批 1（全部 BNB 原生口径，null fail-closed 见各注释）═══

            // K 组：对敲重叠（0=无两栖地址；新 state 无双边证据=0）
            counterpartyOverlapRate,
            counterpartyOverlapVolume,

            // P 组：持仓集中度（净持仓口径免疫拆单。
            // 分母=totalSupply（TokenCreate），缺失(=0) → null fail-closed——与母版常数 1e9 分母的裁定偏离）
            top3HolderShare: state.totalSupply > 0 ? _holderTop3 / state.totalSupply : null,
            top5HolderShare: state.totalSupply > 0 ? _holderTop5 / state.totalSupply : null,

            // 名单因子（回迁批 3.3）：
            // smartBotCount=累计买额 ≥ smartBotMinBuyBnb 的名单地址数（观察因子；名单 null 恒 0 fail-open，
            //   与母版同构只累不减——卖光仍计数）；
            // sniperHolderShare=top20 净持仓 sniper 占比%（设计上进买腿门；名单 null 恒 null fail-closed
            //   =null 过 ConditionEvaluator 恒 false 门不放行。分母=top20 净和非 totalSupply）
            smartBotCount: (() => { let n = 0; for (const v of state._smartBotBuyBnb.values()) if (v >= this._fp.smartBotMinBuyBnb) n++; return n; })(),
            sniperHolderShare: _sniperHolderShare,

            // 大户群体（W=累计买入 >= bigHolderMinCumBuyBnb；present=严格净持仓>0）
            bigHolderPresent: _bhPresent,
            bigHolderTotal: _bhTotal,
            bigHolderShare: state.totalSupply > 0 ? _bhShareTok / state.totalSupply : null,

            // P 组防砸盘（maxBlockDropPct null=从无跌幅证据）
            maxBlockDropPct: state._maxBlockDropPct,
            // T395 单块价格涨幅两键：maxBlockRisePct=全史最大相邻可靠价块收盘涨幅 %（正涨幅取最大，
            //   null=无涨幅证据）；recentMaxBlockRisePct=近 BLOCK_RISE_RECENT_WINDOW_MS 内已结算块
            //   最大单块涨幅 %（做市买点帧门 mm_recent_block_rise 判据键；无近窗正向涨幅块=null
            //   fail-open；as-of 走 now 禁 Date.now，结算时刻=后一块首可靠 tick ts）
            maxBlockRisePct: state._maxBlockRisePct != null ? parseFloat(state._maxBlockRisePct.toFixed(2)) : null,
            recentMaxBlockRisePct: (() => {
                let _m = null;
                const _cut = now - BLOCK_RISE_RECENT_WINDOW_MS;
                for (const _e of state._blockRiseRing) {
                    if (_e.ts >= _cut && (_m === null || _e.pct > _m)) _m = _e.pct;
                }
                return _m !== null ? parseFloat(_m.toFixed(2)) : null;
            })(),
            // ── T117 信号源 t5/t7 键（2026-11-05 买入策略整体调整）──
            // t5 连续区块跌幅：最近 ≤5 时点价格（≤4 已闭合块收盘环+当前块实时收盘）内
            //   窗宽 1/2/3 块的最深跌幅 %（正数=跌幅，与 maxBlockDropPct 同号；后者是
            //   全史最大单对跌幅、本键是「刚刚正在发生的连续砸盘」近窗形状）。
            //   <2 时点 → null（无跌幅证据 fail-closed）；0=有价格对但无下跌
            recentBlockDropPct: _need('recentBlockDropPct') ? (() => {
                const closes = state._blockCloseRing.slice();
                if (state._curBlockClose !== null) closes.push(state._curBlockClose);
                if (closes.length < 2) return null;
                let maxDrop = 0;
                for (let w = 1; w <= 3; w++) {
                    for (let i = 0; i + w < closes.length; i++) {
                        if (closes[i] > 0) {
                            const drop = (closes[i] - closes[i + w]) / closes[i] * 100;
                            if (drop > maxDrop) maxDrop = drop;
                        }
                    }
                }
                return maxDrop > 0 ? parseFloat(maxDrop.toFixed(2)) : 0;
            })() : null,
            // t7 静默段三键：quietSpanMs=最近完成的静默段时长（值域 {0}∪[quietThresholdMs,∞)，
            //   0=从无静默证据）；quietSurgeBuyBnb=当前波累计买入（新静默段清零重开）；
            //   quietSurgeSec=波已持续秒数（now=buildFactorMap 入参，禁 Date.now——回测
            //   虚拟时钟同源；从未开波 → null）
            quietSpanMs: state._quietSpanMs,
            quietSurgeBuyBnb: state._quietSurgeBuyBnb,
            // T225 四修：波内卖出累计（fire 时刻读；0=纯买拉盘，>线=对倒绑定）
            quietSurgeSellBnb: state._quietSurgeSellBnb,
            quietSurgeSec: state._quietSurgeStartTs !== null
                ? Math.max(0, (now - state._quietSurgeStartTs) / 1000) : null,
            // T244 burst 波五键（活跃度 pointType 原料；FA 状态机不可离线重算，不落库即丢）：
            //   burstStallMs=最近完成的 ≥30s 静默段时长（值域 {0}∪[30000,∞)，0=从无静默证据）；
            //   burstWaveSec=波已持续秒数（now 入参，禁 Date.now；从未开波 null）；
            //   burstWaveBuyBnb/SellBnb/BuyN=当前波累计（新静默段开新波时清零）
            burstStallMs: state._burstStallMs,
            burstWaveSec: state._burstWaveStartTs !== null
                ? Math.max(0, (now - state._burstWaveStartTs) / 1000) : null,
            burstWaveBuyBnb: state._burstWaveBuyBnb,
            burstWaveSellBnb: state._burstWaveSellBnb,
            burstWaveBuyN: state._burstWaveBuyN,
            // T214 强庄胚子两键（2026-11-22 LAB 0x1a08…7777 案，ladder v35 强庄重启臂
            // 原料）——形状判据「散户出清 ∧ 价格未破发 ∧ 首笔大买家底仓仍在 + 长期
            // 沉寂 + 流量涌入」：
            //   quietExitVsLaunchPct = 最近静默段出口行价 vs **T130 地板**
            //   min(常量, 首笔买入可靠价)——刻意不含 T134 滚动最低（T170b 用户裁定
            //   同款口径：「必须去掉已经历的最低价，否则之前破发过就只能比破发价还低」
            //   ——历史砸穿票滚动最低垫低锚会洗白「未破发」判定）；null=从未定格静默段/
            //   出口行无可靠价/无锚 fail-closed（裸比较恒 false 宁拦不冒充）
            quietExitVsLaunchPct: (() => {
                if (!(state._quietExitPriceBnb > 0)) return null;
                const floor = _floorLaunchPriceBnb(
                    this._perTokenLaunch(state),
                    state._firstBuyPriceBnb,
                );
                return (floor > 0)
                    ? parseFloat((100 * (state._quietExitPriceBnb / floor - 1)).toFixed(2)) : null;
            })(),
            //   firstBigBuyerHoldPct = 首笔大买家当前净持仓 ÷ 其首笔买入 tokens ×100
            //   （可 >100=底仓上加仓；负=已卖超首笔量）；null=无 latch（从未出现 ≥0.3B
            //   首段大买）fail-closed——「无大买家扛价的真空冷却盘」不适用本臂
            firstBigBuyerHoldPct: (() => {
                const b = state._firstBigBuyer;
                if (!b || !(b.tokens > 0)) return null;
                const net = state._walletNetTokens.get(b.wallet) || 0;
                return parseFloat((100 * net / b.tokens).toFixed(2));
            })(),
            // T225 出口时刻独舞四键（快照定格 read-only；null=从未定格静默段 fail-closed）：
            //   quietExitBigBuyers=活跃窗累计买 ≥0.3B 钱包数（=1 唯一大户）
            //   quietExitTailBuyBnbEx=尾窗新买 BNB（剔 latch 自买；≈0=卖收尾后无新资金跟进）
            //   quietExitEndWithSell=出口前最后动作是卖（1/0）
            //   quietExitLatchHoldPct=出口时刻 latch 留仓 %（latch 未建=null）
            quietExitBigBuyers: state._quietExitSnap ? state._quietExitSnap.big : null,
            // T225 二修：活跃窗非 latch 买入合计（庄控盘纯度；湖南案用户指令）
            quietExitOthersBuyBnb: state._quietExitSnap ? state._quietExitSnap.othersBuy : null,
            quietExitTailBuyBnbEx: state._quietExitSnap ? state._quietExitSnap.tailBuyEx : null,
            quietExitEndWithSell: state._quietExitSnap ? state._quietExitSnap.endSell : null,
            quietExitLatchHoldPct: state._quietExitSnap ? state._quietExitSnap.latchHold : null,
            // T184 聪明钱涌入 ready 键（smart-inflow 备选策略原料）：首个达标事件后
            //   inflowReadyHoldMs 窗内为 1（事件时刻=链尾实体首买秒，now=buildFactorMap
            //   入参禁 Date.now——回测虚拟时钟同源）。名单双缺失 → 无实体无事件 → ready
            //   恒 0（宁漏不冒充，与研究同向）
            smartInflowReady: state._inflowEventAt !== null
                && (now - state._inflowEventAt) <= this._fp.inflowReadyHoldMs ? 1 : 0,
            // 首块脉冲占比（母版首秒脉冲防钓鱼票；窗口冻结后才出值，null=窗口未过/无买入）
            firstBlockBuyShare: (state._firstBuyAt !== null
                && (now - state._firstBuyAt) >= this._fp.firstBlockWindowMs
                && state.totalBuyBnb > 0)
                ? state._firstBlockBuyBnb / state.totalBuyBnb
                : null,
            // T313 续三 首块买入占总供应量 %（首个成交块内买入 token 量 ÷ totalSupply × 100；
            // 首块闭合即锁定、永不随时间稀释；totalSupply 缺失或未见带块号 tick → null）
            firstBlockBuySupplyPct: (state.totalSupply > 0 && state.firstBlockNumber !== null)
                ? parseFloat((state._firstBlockBuyTokens / state.totalSupply * 100).toFixed(4))
                : null,
            // T334 首块急拉后买盘衰减两键（首块相对发布价涨幅 % / 首块买入额占截至买点总买入额 %；
            //   mm_first_block_pump_fade 显式激活臂判据源，仅普通做市币激活）
            firstBlockRiseFromLaunchPct: _firstBlockRiseFromLaunchPct,
            firstBlockBuyAmountSharePct: _firstBlockBuyAmountSharePct,
            // T382 修订 首块多钱包超小额捆绑两键（首块买单总额 BNB / 首块内单钱包最大买入额 BNB；无首块=null）；
            //   强势做市币首块多钱包超小额捆绑门 mm_first_block_small_bundle 判据键
            firstBlockBuyTotalBnb: _firstBlockBuyTotalBnb,
            firstBlockBuyMaxWalletBnb: _firstBlockBuyMaxWalletBnb,
            // T317 续四 捆绑块扫筹 → 小单托价两键（口径见 _sweepBlockStats；high_hold_retail 判据载体）：
            // maxBlockBuyWallets=全史单块买入钱包数最大值（无买入块 0）；
            // postSweepMedBlockBuyBnb=钱包数最多的买入块之后各买入块买入额中位数（之后无买入块 null=缺证据）
            maxBlockBuyWallets: _maxBlkBuyWallets,
            postSweepMedBlockBuyBnb: _postSweepMedBuy,
            // T325 多钱包捆绑买盘钱包占比 %：买入钱包中在「同块 >=4 个买入钱包」的块里买过的钱包占比
            // （多钱包捆绑买家并集 ÷ 全史买入钱包数 ×100；块集合全史不裁、含当前开放块；null=尚无买入钱包
            //  fail-closed；有买入钱包但无 >=4 钱包块 = 0 有证据零值）。做市买点帧门 mm_multi_wallet_bundle
            //  的判据键（普通做市币专属）。
            bundle4WalletBuyerSharePct: _bundle4WalletBuyerSharePct,
            // T366 多钱包块内每钱包买额中位（BNB）：同块 >=4 个买入钱包的各块里，每个买入钱包在该块累计
            // 买入额的合并中位数（全史不裁、含当前开放块；无 >=4 钱包块 = null 缺证据）。做市买点帧门
            // mm_multi_wallet_bundle 的「小额捆绑才拦、大额捆绑豁免」金额判据键（仅普通做市币激活）。
            bundle4WalletPerWalletMedianBnb: _bundle4WalletPerWalletMedianBnb,
            // T446 小额多钱包买入块（同块 >=5 买入钱包 ∧ 块内每钱包平均买入 < 0.2 BNB）买入钱包占比 %：
            //   合格块内买过的钱包并集 ÷ 全史买入钱包数 ×100（全史不裁；含当前开放块；null=尚无买入钱包 fail-closed）。
            //   做市买点帧门 mm_small_bundle_share_high 的占比判据键（>60% 拦）。
            smallBundle5WalletBuyerSharePct: _smallBundle5WalletBuyerSharePct,
            // T446 全史单笔最大买入 BNB（0=无买单有证据零值）：mm_small_bundle_share_high 的豁免判据键
            //   （单笔 >= 0.5 BNB ∧ top1HolderCircPct <= 20% → 有大额参与豁免不拦）。
            maxSingleBuyTickBnb: _maxSingleBuyTickBnb,
            // T383 做市买点帧门·连续小额多钱包捆绑块（做市买点帧门 mm_micro_bundle_streak 判据源）：
            // microBundleBlockStreak = 块号严格相邻（bn+1）的「小额多钱包块」（同块买入钱包数 ≥6 ∧ 该块每钱包
            //   买入额中位 ≤0.08 BNB）最长连续数（无块=0 有证据零值）；microBundleBlockCount = 此类块总数。
            //   原料=_blockBuyWalletBnbAll（T366 同源），显式激活臂（ACTIVATION_ONLY）激活方=做市系四类型。
            microBundleBlockStreak: _microBundleBlockStreak,
            microBundleBlockCount: _microBundleBlockCount,
            // T389 做市买点帧门·买单额度同区间（单庄分仓；做市买点帧门 mm_uniform_buy_amount 判据源）：
            // buyAmountCoreCount = 核心带（去尘 >=0.01 且金额 >= 中位买额 0.5 倍）买单笔数（无去尘买单=0）；
            // buyAmountCoreRatio = 核心带最大买额 ÷ 最小买额（核心带 <2 笔=null fail-open）。
            // 原料=_buyAmountsAll（全史买单金额列表，钱包段唯一汇合点）。显式激活臂（ACTIVATION_ONLY）
            // 激活方=做市系四类型。
            buyAmountCoreCount: _buyAmountCoreCount,
            buyAmountCoreRatio: _buyAmountCoreRatio,
            // T326 原数买回原数卖回三键（做市买点帧门 mm_exact_roundtrip / FP88 判据源，仅普通做市币激活）：
            // exactRoundTripWalletSharePct = 累计买入 token ≈ 累计卖出 token 的钱包数 ÷ 全史买入钱包数 ×100
            //   （同钱包精确往返平仓；无买入钱包=null fail-open）
            // exactRoundTripSellSharePct = 卖单中「原数卖回」占比 %——卖出 token 量与此前某笔买入 tick 精确相等
            //   （同钱包原数往返平仓 或 跨地址同额配对）；无卖单=null fail-open
            // crossWalletExactSellCount = 跨地址同额配对卖单数（卖出 token 量精确等于另一钱包此前某笔买入 tick 的 token 量）
            exactRoundTripWalletSharePct: _exactRoundTripWalletSharePct,
            exactRoundTripSellSharePct: _exactRoundTripSellSharePct,
            crossWalletExactSellCount: _crossWalletExactSellCount,
            // 同块卖→买精确同额 BNB 对倒两键（|ln|<=1e-6、块内 log_index 卖先于买、每卖至多配一次；
            // 供 post-fill wash exit 观察/后续门臂；引擎硬出口走 getPostFillWashStats 差值读点）
            sbEqBnbPairCount: _sbEqBnbPairCount,
            sbEqBnbPairSellSharePct: _sbEqBnbPairSellSharePct,

            // R 组：RSI 存留键（已闭合桶=因果；warmup null fail-closed）
            rsi14Sec,
            rsi9Bar5mRt,

            // T 组：峰值后形态（可靠价链；样本不足 → null fail-closed）
            crashSpeedPctPerSec,
            // 针臂（E5 卖侧）：5min 稀疏窗谷→现价涨幅/速度；持仓口径（窗下界含买入时间）；
            // 无仓/样本不足或无可靠价 → null fail-closed
            risePct5m,
            riseVel5m,

            // E 组：断流防御（无 tick 记录 → null）
            idleSecSinceLastTick: state.lastTickAt !== null ? Math.max((now - state.lastTickAt) / 1000, 0) : null,
            // T280c 全史最长 tick 静默秒（单调锁存——fire 前历史里「存在过 ≥N 断流段」的判据键；
            // null=票史不足两笔 tick）
            maxTickGapSec: state._maxTickGapSec != null ? parseFloat(state._maxTickGapSec.toFixed(2)) : null,
            // T405 交易途中(空窗前累计交易>20笔)最长 tick 静默秒（high_hold_gap90 判据键；前 20 笔内空窗不计；无则 null fail-open）
            maxTickGapAfter20TradesSec: state._maxTickGapAfter20TradesSec != null ? parseFloat(state._maxTickGapAfter20TradesSec.toFixed(2)) : null,
            // T392 最近一次 ≥300s 长断档结束（恢复首笔 tick）距 now 秒数（无长断档=null）；
            // high_hold_long_gap 恢复期豁免判据（<600s 未恢复才拦）；as-of 走 now，禁 Date.now
            secSinceLastLongTickGap: state._lastLongTickGapEndAt != null
                ? Math.max(0, parseFloat(((now - state._lastLongTickGapEndAt) / 1000).toFixed(2))) : null,
            // T358 最近一个 tick 间隔两键（做市买点帧门 mm_tail_quiet 展示键，量买点前尾段空窗）：
            // prevTickGapBlocks=当前 tick 与上一 tick 块号差（同块 0；空 k 块=k+1）；
            // prevTickGapSec=与上一 tick 的秒差（整秒 ts 差，同秒 0）。无上一笔 tick → null
            // （fail-closed 不冒充）；写点=价格段（_blockGapRing / _maxTickGapSec 同点）
            prevTickGapBlocks: state._lastTickGapBlocks != null ? state._lastTickGapBlocks : null,
            prevTickGapSec: state._lastTickGapSec != null ? parseFloat(state._lastTickGapSec.toFixed(2)) : null,
            // T280g 入场后捆绑买入拉盘簇计数（0=未出现；判据 ≥2 触发捆绑拉盘撤离腿）
            entryBundleBuyClusters: state._entryBundleBuyClusters || 0,
            // T288 相邻两个捆绑簇首笔时刻的最小间距（秒；不足两簇=null → 裸比较恒 false=不触发 fail-closed）
            entryBundlePairGapSec: state._entryBundlePairMinGapSec == null ? null : parseFloat(state._entryBundlePairMinGapSec.toFixed(2)),
            // T233 stall 卖腿水位键（2026-11-24 stallClose 腿化）：距上笔足额 tick
            // 秒数（lastSubstantialTickAt 水位，阈值=substantialTickBnb factorParam）。
            // 足额口径 2026-12-03 起=累计（从上次推水位后 buy+sell 合计 ≥ 阈值才推，
            // 小交易凑够也算有交易流）。null=水位缺失（阈值未注入/本进程未见足额 tick）
            // → 比较恒 false fail-closed 不触发；断流期随 now 入参走钟（实时墙钟/回测虚拟钟）
            idleSecSinceLastSubstantialTick: state.lastSubstantialTickAt !== null
                ? Math.max((now - state.lastSubstantialTickAt) / 1000, 0) : null,

            // 市场截面 regime（观察版；★红线：不进任何交易策略 condition，audit 报错钉住；
            // 未 feed（web 裸 FA）→ 全 null；fed 下 marketNewbornCount1h 恒数值，率族受 cohort 门槛）
            marketNewbornCount1h: _mkt ? _mkt.newborn1h : null,
            marketRocketRate30m: _mkt ? _mkt.rocketRate : null,
            marketYoungMeanRet30m: _mkt ? _mkt.youngMeanRetPct : null,
            marketDeathRate30m: _mkt ? _mkt.deathRate : null,
            marketFlowBsRatio10m: _mkt ? _mkt.flowBsRatio : null,
            // T340 市场总体活跃度 10m 窗（观察版；未 feed → null；流量/笔数=价格段每 tick 恰一次，
            // 参与钱包=直推价格段 / 实时 defer wallet 段真 sender 恰一次；派生均值无分母=null）
            marketBuyBnb10m: _mkt ? _mkt.flowBuyBnb : null,
            marketSellBnb10m: _mkt ? _mkt.flowSellBnb : null,
            marketTotalBnb10m: _mkt ? _mkt.totalBnb : null,
            marketTradeCount10m: _mkt ? _mkt.tradeCount : null,
            marketActiveWallets10m: _mkt ? _mkt.activeWallets : null,
            marketActiveBuyers10m: _mkt ? _mkt.activeBuyers : null,
            marketActiveSellers10m: _mkt ? _mkt.activeSellers : null,
            marketAvgTradeBnb10m: _mkt ? _mkt.avgTradeBnb : null,
            marketBnbPerWallet10m: _mkt ? _mkt.bnbPerWallet : null,

            // H 组：持仓后（顶层=最新仓，无仓 null）
            peakProfitPct: positionFactors.peakProfitPct,
            // 双口径执行键（2026-10-15 用户裁定；顶层显式映射=getFactorKeys 探针收录的
            // 必要条件——只进 _positionFactors/无仓字面量不映射则策略 condition 引用会被
            // 未知因子防线拒启）：holdDuration=信号口径起算 / realHoldDuration=物理持有；
            // buySignalAt/buyExecutedAt/buyExecutedPriceBnb=两套时间/价格（无仓 null）
            buySignalAt: positionFactors.buySignalAt,
            buyExecutedAt: positionFactors.buyExecutedAt,
            buyExecutedPriceBnb: positionFactors.buyExecutedPriceBnb,
            realHoldDuration: positionFactors.realHoldDuration,
        };
        factors.fdv = factors.marketCap; // 内盘 fdv = 价格 × 总量

        // 渐进式趋势指标（≥2 点起，与旧契约一致；不足保持 undefined → ConditionEvaluator fail-closed）
        if (_needTrend && prices.length >= 2) {
            const first = prices[0];
            const last = prices[prices.length - 1];
            factors.trendTotalReturn = first > 0 ? ((last - first) / first) * 100 : 0;

            let riseCount = 0;
            for (let i = 1; i < prices.length; i++) {
                if (prices[i] >= prices[i - 1]) riseCount++;
            }
            factors.trendRiseRatio = riseCount / Math.max(1, prices.length - 1);
            factors.trendCV = this._trendDetector._calculateCV(prices);

            const checkSize = Math.min(5, prices.length);
            const recentPrices = prices.slice(-checkSize);
            let downCount = 0;
            for (let i = 1; i < recentPrices.length; i++) {
                if (recentPrices[i] < recentPrices[i - 1]) downCount++;
            }
            factors.trendRecentDownCount = downCount;
            factors.trendRecentDownRatio = downCount / Math.max(1, recentPrices.length - 1);

            let consecutiveDowns = 0;
            for (let i = prices.length - 1; i > 0; i--) {
                if (prices[i] < prices[i - 1]) consecutiveDowns++;
                else break;
            }
            factors.trendConsecutiveDowns = consecutiveDowns;

            const windowMax = Math.max(...prices);
            factors.trendDrawdownFromWindowHigh =
                windowMax > 0 ? ((last - windowMax) / windowMax) * 100 : 0;

            if (prices.length >= 4) {
                const direction = this._trendDetector._confirmDirection(prices);
                factors.trendPriceUp = direction.trendPriceUp;
                factors.trendMedianUp = direction.trendMedianUp;
                factors.trendSlope = direction.relativeSlope || 0;
                factors.trendStrengthScore = this._trendDetector._calculateTrendStrength(prices).score;
            }
        }

        // holderTrend*：blockNumber 桶持有者序列（8 块窗 ≈4s，2026-10-14 slot 化；
        // 门槛不变：growthRatio 族 ≥2 点、slope/direction 族 ≥4 点）。
        // defer 路径序列由事件缓冲重放维护（乱序回推免疫）——消费前脏刷新
        if (_needAny(_HOLDER_TREND_FACTOR_KEYS)) {
        if (state._holderSeriesDirty) this._rebuildHolderSeries(state);
        const holderCounts = state._holderSeries.map(h => h.count);
        factors.holderTrendDataPoints = holderCounts.length;
        if (holderCounts.length >= 2) {
            const firstCount = holderCounts[0];
            const lastCount = holderCounts[holderCounts.length - 1];
            factors.holderTrendGrowthRatio =
                firstCount > 0 ? ((lastCount - firstCount) / firstCount) * 100 : 0;

            let hRiseCount = 0;
            for (let i = 1; i < holderCounts.length; i++) {
                if (holderCounts[i] > holderCounts[i - 1]) hRiseCount++;
            }
            factors.holderTrendRiseRatio = hRiseCount / Math.max(1, holderCounts.length - 1);
            // T422 最近 4 次块间变更中严格上涨步数（0..4；不足 5 个块点 = null fail-open）：
            // 与 holderTrendRiseRatio（全 8 点 7 步占比）独立，只看最近 4 步
            if (holderCounts.length >= 5) {
                let recent4Rise = 0;
                for (let i = holderCounts.length - 4; i < holderCounts.length; i++) {
                    if (holderCounts[i] > holderCounts[i - 1]) recent4Rise++;
                }
                factors.holderTrendRecent4RiseCount = recent4Rise;
            } else {
                factors.holderTrendRecent4RiseCount = null;
            }
            factors.holderTrendCV = this._holderTrendDetector._calculateCV(holderCounts);

            const hCheckSize = Math.min(5, holderCounts.length);
            const hRecent = holderCounts.slice(-hCheckSize);
            let decreaseCount = 0;
            for (let i = 1; i < hRecent.length; i++) {
                if (hRecent[i] < hRecent[i - 1]) decreaseCount++;
            }
            factors.holderTrendRecentDecreaseCount = decreaseCount;
            factors.holderTrendRecentDecreaseRatio = decreaseCount / Math.max(1, hRecent.length - 1);

            let consecutiveDecreases = 0;
            for (let i = holderCounts.length - 1; i > 0; i--) {
                if (holderCounts[i] < holderCounts[i - 1]) consecutiveDecreases++;
                else break;
            }
            factors.holderTrendConsecutiveDecreases = consecutiveDecreases;

            if (holderCounts.length >= 4) {
                const hDirection = this._holderTrendDetector._confirmDirection(holderCounts);
                factors.holderTrendHolderCountUp = hDirection.holderCountUp;
                factors.holderTrendMedianUp = hDirection.holderMedianUp;
                factors.holderTrendSlope = hDirection.relativeSlope || 0;
                factors.holderTrendStrengthScore =
                    this._holderTrendDetector._calculateTrendStrength(holderCounts).score;
            }
        }

        // holderTrendSlopeExSniper（2026-10-29 用户裁定）：剔狙击段趋势键——前 4 个有交易
        // 的 slot（首 4 个序列点）不进趋势，ExSniper 序列=边界 block 起的 _holderSeries
        // 子集（边界定型前=空）；slope 门槛 ≥4 点（不足=键不出现，`> 0` 门恒 false 拦买）。
        // 纯新增键，旧 holderTrend* 11 键 bit 不变
        const exSniperCounts = state._holderExSniperStartBlock === null ? [] :
            state._holderSeries.filter(h => h.block >= state._holderExSniperStartBlock).map(h => h.count);
        factors.holderTrendDataPointsExSniper = exSniperCounts.length;
        if (exSniperCounts.length >= 4) {
            const exDirection = this._holderTrendDetector._confirmDirection(exSniperCounts);
            factors.holderTrendSlopeExSniper = exDirection.relativeSlope || 0;
        }
        }

        // ── 叙事触发模型注入（2026-10-17 买腿重构 C84）：narrativeRating（null=未完成/
        //    1=low/2=mid/3=high/9=失败超时归一）+ narrativeRounds（已完成分析轮数）+
        //    narrativeRetryDue（=1 当且仅当 rating===1 ∧（accountOnly ∨ corpusEmpty
        //    （C162 零自有语料臂，走 noCorpus* 独立节奏键））∧ !inFlight ∧
        //    rounds<maxAnalyses（按臂选参）∧ now−completedAt≥intervalMs——重试轮并入
        //    触发条件的因子表达 `... OR narrativeRetryDue == 1`）。未回填（legacy 腿/
        //    web 裸 FA/分析未完成）→ rating null → 条件 (narrativeRating == 2 OR == 3)
        //    恒 false = 不参与信号生成（第二点由条件表达式天然保证）。
        //    ★now 用 build 入参（FA 周期判定禁 Date.now 红线）──
        {
            const _nar = state.tokenAddress && _narrativeFactorOverrides
                ? _narrativeFactorOverrides.get(state.tokenAddress) || null
                : null;
            factors.narrativeRating = _nar ? (_nar.rating ?? null) : null;
            factors.narrativeRounds = _nar ? (_nar.rounds ?? 0) : 0;
            // 叙事类型（2026-10-17 Nightshift 案）：deriveTokenCategory 产物三选一形状
            // （prestage 裸值 / event:X / null）。GMGN 条件层 narrativeCategory 键的
            // 因子源——project/account_based_meme/web3_native_ip_early/event:W 适用
            // issuerTokenCount<=1 门；null（未分析/未分类/legacy 腿）= IS NULL 臂放行
            factors.narrativeCategory = _nar ? (_nar.category ?? null) : null;
            // C88 超级IP两标签（2026-10-18 CZ 出书簇）：触发状态机完成轮投影的
            // superIp/recognizedEntitySlogan（analyzer 零列推导，1/0/null 三态——null=未
            // 分析/旧行无键；条件 ==1 臂对 0/null 天然 false fail-closed）
            factors.narrativeSuperIp = _nar ? (_nar.superIp ?? null) : null;
            factors.narrativeSuperIpSlogan = _nar ? (_nar.recognizedEntitySlogan ?? null) : null;
            factors.narrativeRetryDue = (_nar
                && _nar.rating === 1 && _nar.inFlight !== true
                // C162 补轮第二臂：corpusEmpty（零自有语料=宣告推/GMGN link 晚到竞态）
                // 与 accountOnly 同为「语料晚到可重评」形状；两臂互斥（accountOnly
                // 要求 twitter 桶非空），corpusEmpty 臂走 noCorpus* 独立节奏键——
                // 判据与引擎 _narrativeTriggerCheck 逐字一致（刻意的双侧冗余）
                && (_nar.accountOnly === true || _nar.corpusEmpty === true)
                && _nar.rounds < (_nar.corpusEmpty === true && _nar.accountOnly !== true
                    ? _narrativeFactorConfig.noCorpusMaxAnalyses : _narrativeFactorConfig.maxAnalyses)
                && Number.isFinite(_nar.completedAt)
                && now - _nar.completedAt >= (_nar.corpusEmpty === true && _nar.accountOnly !== true
                    ? _narrativeFactorConfig.noCorpusIntervalMs : _narrativeFactorConfig.intervalMs))
                ? 1 : 0;
        }

        // ── T402 续四 首个较大买入块锚定因子（0.5 / 0.8 BNB 两套；门 mm_first_big_buy_blocks 判据源）──
        if (_needAny(_FIRST_BIG_BUY_FACTOR_KEYS)) {
            const _fbb = this._firstBigBuySinceFactors(state, now);
            for (const k of _FIRST_BIG_BUY_FACTOR_KEYS) if (_need(k)) factors[k] = _fbb[k];
        }

        // ── T404 全史持有者块级形态因子（两门载体；完整图与子集图同源）──
        if (_needAny(HOLDER_HISTORY_FACTOR_KEYS)) {
            const _hhf = this._holderHistoryFactors(state);
            for (const k of HOLDER_HISTORY_FACTOR_KEYS) if (_need(k)) factors[k] = _hhf[k];
        }

        // ── 账号信息复检注入（C166，2026-10-22 一次性专号 rug 家族案）：issuerAccountState
        //    ='active'|'deleted'|'tweets_gone'|null。引擎 AccountHealthMonitor 持仓期
        //    复检宣告账号（删号/宣告推被删/推文清零）回填；null=未检测/无宣告账号/
        //    API 故障（fail-open 不置信号）→ 卖臂条件 == 'deleted' / == 'tweets_gone'
        //    恒 false 不误卖。回测零接线（BacktestEngine 不含复检链路，因子恒 null）
        //    ——动态网络数据对历史 fire 是时序穿越，跳过比穿越诚实（gwp 同款裁定）。
        //    ★本块纯投影无周期判定，不涉及 now（Date.now 红线不适用但保持零调用）──
        {
            const _ah = state.tokenAddress && _accountHealthOverrides
                ? _accountHealthOverrides.get(state.tokenAddress) || null
                : null;
            // unknown（API 故障 fail-open）投影 null——与未检测不可区分是刻意的
            //（故障不该产生任何信号形状）；getAccountHealthFactors 保留原值供审计
            factors.issuerAccountState = _ah && _ah.state !== 'unknown' ? _ah.state : null;
        }

        // ── GMGN 进场验证注入（T116，2026-11-04 用户裁定「持仓 3 分钟无聪明钱/
        //    鲸鱼/KOL 进场全部卖出」）：引擎 GmgnEntryCheckService 持仓 holdSec
        //    检查点查 GMGN wallet_tags_stat（smart/whale/renowned 在场数）回填。
        //    五键：gmgnEntryChecked（1=检查完成有确定结果）/gmgnEntryPresent
        //    （1=三类任一在场 / 0=全零无人接力 / null=未确定）+ 三类计数观测键。
        //    null=未检查/unknown（API 故障 fail-open）→ 卖臂条件
        //    `gmgnEntryChecked == 1 AND gmgnEntryPresent == 0` 恒 false 不误卖
        //    （unknown 刻意不投影——故障不该产生任何信号形状，C166 同款）。
        //    回测零接线（BacktestEngine 无本链路，因子恒 null——动态网络数据对
        //    历史 fire 是时序穿越，gwp/accountHealthCheck 同款裁定）。
        //    ★本块纯投影无周期判定，不涉及 now（Date.now 红线不适用但保持零调用）──
        {
            const _ge = state.tokenAddress && _gmgnEntryOverrides
                ? _gmgnEntryOverrides.get(state.tokenAddress) || null
                : null;
            factors.gmgnEntryChecked = _ge ? 1 : 0;
            factors.gmgnEntryPresent = _ge
                ? (_ge.state === 'entered' ? 1 : _ge.state === 'none' ? 0 : null)
                : null;
            factors.gmgnEntrySmartWallets = _ge && _ge.state !== 'unknown' ? _ge.smartWallets : null;
            factors.gmgnEntryWhaleWallets = _ge && _ge.state !== 'unknown' ? _ge.whaleWallets : null;
            factors.gmgnEntryRenownedWallets = _ge && _ge.state !== 'unknown' ? _ge.renownedWallets : null;
        }

        // ── 作弊盘检测因子注入（G1 因子化，2026-11-01 用户指令「以因子的形式放到
        //    表达式中」）：40 键全数值序（narrativeRating 先例同构）——cheatGrade
        //    （healthy=0/unhealthy=1/cheat=2）+ cheatUnhealthyGrades（unhealthy 真分析
        //    判定次数）+ cheatBlocked（拉黑 1/0）+ 13 题档位键 cheatEqualAmountSplit/
        //    CoordinatedSellBack/CreatorFrontRun/SellDispersion/StallBurstWave/
        //    AmountTiering/SameBlockBuyWave/InsiderSupplySell/SlowGrindPump/WashPair
        //    /HoldingsBalance/ActivityLevel/BundledDominance（四档 none=0/weak=1/
        //    moderate=2/strong=3、sbw 二桶 0/1、act 0-3、dom 0-2；映射表=
        //    market-analysis/cheat-grade.js CHEAT_LEVEL_SCORES，未知档位→null 不冒充；
        //    holdingsBalance=D3.32 持仓均衡题，G7 J 通道同源档位）+ 数值锚十四键
        //    （用户补点「著名钱包掌控/持仓极不均衡」）cheatSameBlockHoldPct/
        //    cheatEqualBandHoldPct/cheatTop1HoldSupplyPct/cheatTop1HoldCircPct（持仓
        //    占比 %，G1 B/C/F 通道 sbHold 与 E 通道 t1 流的同源数值）+
        //    （cheatFamousDominancePct/cheatFamousDominance 两键已随 G20/CD416
        //    cheat 门 famous 锚族退役）+
        //    D3.28 同块对敲三键 cheatWashPairCount/
        //    cheatWashPairSellPct/cheatWashPairBuyPct（配对数/卖占%/买占%，G3 H 通道
        //    同源数值；无配对=null 轴不适用）+ G8 burst 波强度三键
        //    cheatBurstMaxGapSec/cheatBurstWaveBuyBnb/cheatBurstWaveWallets
        //    （最长空窗秒+最密 5s 波 Σ买/钱包数，E 通道弱 burst 臂同源数值）+
        //    cheatNoBuySellPct（零买入纯卖方卖出占全窗总卖 %，K/L 通道同源数值）
        //    + D3.32 持仓分布锚五键
        //    cheatTop2HoldSupplyPct/cheatTop1Top2HoldSupplyPct/
        //    cheatTop1Top2FirstBuyGapSec/cheatClusterHoldSupplyPct/
        //    cheatT1PlusClusterSupplyPct（前二/簇合计/并集占总供应量%+前二首买相差
        //    秒，G7 J 通道 holdings_balance 同源数值；<2 正净持有人/无合格簇/
        //    supply 缺失=null）
        //    + D3.51 三键 cheatBurstSpikeConcentration
        //    cheatSpikeBuyPctInBurst/cheatSpikeHoldPctAll（burst 尖刺集中档位
        //    （G15 A 主判同源）+两锚：尖刺买占簇买%/尖刺钱包正净占全窗正净%）
        //    + D3.52 两键 cheatStrongBackerPressure/cheatAnchorBuySellRatio
        //    （CD159 强庄币锚**观察期**：档位+锚窗买卖比只攒分布，grade 零消费
        //    ——MAIN_IDS 显式排除不进 A 主判，豁免规则攒 case 后再裁）
        //    + D3.39 六键（cheatAbnormalBehaviorRatio 档位 D3.77/CD419 随题退役
        //    恒 null 供存量条件串兼容）+
        //    协同买入参考四键
        //    cheatMaxBlockBuyCount/cheatMaxBlockBuyPct/cheatMaxBlockPreGapSec/
        //    cheatSameAmountWalletPct + cheatCreatorPeakHoldSupplyPct（创建者曾持
        //    峰值占总供应量%；abr/holdings 题退役后四键+峰值锚纯观察留档非门槛）
        //    + D3.62 cheatRouterEntryBuyPct（G17 N 通道源锚：锚窗买入**笔数**走
        //    聚合路由占比——散户入场通道份额，笔数口径防直连单笔大户稀释；
        //    买 <15 笔/零买入 → null 不评 fail-open；router 判定域=
        //    AGGREGATOR_ROUTER_ADDRS 9 址（2026-11-05 扩录））。
        //    写者=引擎（gate 判定/迟到补投影/预触发 onResult）；**值=最近一次判定
        //    投影**（叙事 C84 同构：后台分析完成投影，下一 tick 条件可消费）——
        //    首判未完成/预触发未跑 → 全 null（条件裸比较恒 false fail-closed，未判定
        //    放行须显式 `cheatGrade IS NULL OR` 臂）。回测零接线=键恒 null
        //    （**带 cheat 因子条件的腿回测天然不触发**，validateLegs 不拦=合法键）──
        {
            const _cg = state.tokenAddress && _cheatFactorOverrides
                ? _cheatFactorOverrides.get(state.tokenAddress) || null
                : null;
            const _lv = _cg && _cg.levels ? _cg.levels : null;
            const _an = _cg && _cg.anchors ? _cg.anchors : null;
            factors.cheatGrade = _cg ? _CHEAT_LEVEL_SCORES.grade[_cg.grade] ?? null : null;
            factors.cheatUnhealthyGrades = _cg ? (_cg.unhealthyGrades ?? 0) : 0;
            factors.cheatBlocked = _cg && _cg.blocked === true ? 1 : 0;
            // FP47 影子档位预判（2026-11-24，门侧零消费观察键）：wash_pair/insider
            // 两题的代码档位（0-3 数值序；null=不可评/判定未投影）——与 Jev 档位键
            // cheatWashPair/cheatInsiderSupplySell 并排供对拍
            factors.cheatWashPairCodeLevel = _cg && _cg.codeLevels && _cg.codeLevels.washPair
                ? _cg.codeLevels.washPair.level ?? null : null;
            factors.cheatInsiderSupplyCodeLevel = _cg && _cg.codeLevels && _cg.codeLevels.insiderSupplySell
                ? _cg.codeLevels.insiderSupplySell.level ?? null : null;
            factors.cheatEqualAmountSplit = _lv ? _lv.equalAmountSplit ?? null : null;
            factors.cheatCoordinatedSellBack = _lv ? _lv.coordinatedSellBack ?? null : null;
            factors.cheatCreatorFrontRun = _lv ? _lv.creatorFrontRun ?? null : null;
            factors.cheatSellDispersion = _lv ? _lv.sellDispersion ?? null : null;
            factors.cheatStallBurstWave = _lv ? _lv.stallBurstWave ?? null : null;
            factors.cheatAmountTiering = _lv ? _lv.amountTiering ?? null : null;
            factors.cheatSameBlockBuyWave = _lv ? _lv.sameBlockBuyWave ?? null : null;
            factors.cheatInsiderSupplySell = _lv ? _lv.insiderSupplySell ?? null : null;
            factors.cheatSlowGrindPump = _lv ? _lv.slowGrindPump ?? null : null;
            factors.cheatWashPair = _lv ? _lv.washPair ?? null : null;
            factors.cheatHoldingsBalance = _lv ? _lv.holdingsBalance ?? null : null;
            // D3.51 burst 尖刺集中档位（D3.76/CD418 随题退役：levels 键已移除
            // →恒 null 供存量条件串兼容，holdingsBalance 同款断代）
            factors.cheatBurstSpikeConcentration = _lv ? _lv.burstSpikeConcentration ?? null : null;
            // D3.52 强庄持续买压档位（CD159 立项**观察期**：cheat-grade MAIN_IDS
            // 显式排除不进 A 主判——豁免方向题绝不拉黑，grade 零消费；本键纯观察
            // 攒分布（none=0/weak=1/moderate=2/strong=3），豁免规则（预期作用点=
            // J/R/M/E 等 unhealthy 通道、绝不绕 A）攒 ~10 张干净强庄 case 后再裁）
            factors.cheatStrongBackerPressure = _lv ? _lv.strongBackerPressure ?? null : null;
            factors.cheatActivityLevel = _lv ? _lv.activityLevel ?? null : null;
            factors.cheatBundledDominance = _lv ? _lv.bundledDominance ?? null : null;
            factors.cheatSameBlockHoldPct = _an ? _an.sameBlockHoldPct ?? null : null;
            factors.cheatEqualBandHoldPct = _an ? _an.equalBandHoldPct ?? null : null;
            // D3.41 簇占在场流通两锚（token 域）+ FP47 buyerWalletCount（锚窗买过
            // 钱包数——holder 一人控盘臂分叉判据原料）
            factors.cheatSameBlockHoldCircPct = _an ? _an.sameBlockHoldCircPct ?? null : null;
            factors.cheatEqualBandHoldCircPct = _an ? _an.equalBandHoldCircPct ?? null : null;
            factors.cheatBuyerWalletCount = _an ? _an.buyerWalletCount ?? null : null;
            factors.cheatWashPairCount = _an ? _an.washPairCount ?? null : null;
            factors.cheatWashPairSellPct = _an ? _an.washPairSellPct ?? null : null;
            factors.cheatWashPairBuyPct = _an ? _an.washPairBuyPct ?? null : null;
            factors.cheatTop1HoldSupplyPct = _an ? _an.top1HoldSupplyPct ?? null : null;
            factors.cheatTop1HoldCircPct = _an ? _an.top1HoldCircPct ?? null : null;
            // D3.32 持仓分布锚五键（G7 J 通道 holdings_balance 同源数值）
            factors.cheatTop2HoldSupplyPct = _an ? _an.top2HoldSupplyPct ?? null : null;
            factors.cheatTop1Top2HoldSupplyPct = _an ? _an.top1Top2HoldSupplyPct ?? null : null;
            factors.cheatTop1Top2FirstBuyGapSec = _an ? _an.top1Top2FirstBuyGapSec ?? null : null;
            factors.cheatClusterHoldSupplyPct = _an ? _an.clusterHoldSupplyPct ?? null : null;
            factors.cheatT1PlusClusterSupplyPct = _an ? _an.t1PlusClusterSupplyPct ?? null : null;
            // G8（2026-11-02 批次六）burst 波强度三键 + 零买纯卖占比（E 通道弱
            // burst 代码臂与 K/L 通道同源数值；总卖=0/dt 缺失=null 不冒充）
            factors.cheatBurstMaxGapSec = _an ? _an.burstMaxGapSec ?? null : null;
            factors.cheatBurstWaveBuyBnb = _an ? _an.burstWaveBuyBnb ?? null : null;
            factors.cheatBurstWaveWallets = _an ? _an.burstWaveWallets ?? null : null;
            factors.cheatNoBuySellPct = _an ? _an.noBuySellPct ?? null : null;
            // FP47 影子（2026-11-24）：insider 题判据代码化锚——门侧零消费
            // （对拍 Jev 档位用；条件串可用）
            factors.cheatInsiderSellPct = _an ? _an.insiderSellPct ?? null : null;
            factors.cheatInsiderSellBuyPct = _an ? _an.insiderSellBuyPct ?? null : null;
            factors.cheatInsiderSellWallets = _an ? _an.insiderSellWallets ?? null : null;
            factors.cheatNoBuySellWalletsExCreator = _an ? _an.noBuySellWalletsExCreator ?? null : null;
            factors.cheatNoBuySellVolumePctExCreator = _an ? _an.noBuySellVolumePctExCreator ?? null : null;
            // FP47 holder 观察因子（2026-11-24 用户裁定「A 档四题全搞」第四题）：
            // BP69 holder_concentration 分层线机械翻译（holder-concentration-factor.js
            // 单点）——观察键（chip gate 停用中零门消费；条件串可用，恢复筹码门时
            // 直接消费）。0-3 数值序；null=原料缺失/未判定（裸比较恒 false
            // fail-closed，放行须显式 `IS NULL OR` 臂，cheatGrade 先例）。
            factors.bpHolderConcentration = _an ? (() => {
                const { judgeHolderConcentration } = require('../market-analysis/holder-concentration-factor');
                return judgeHolderConcentration({
                    posHolderCount: _an.posHolderCount ?? null,
                    top1HoldCircPct: _an.top1HoldCircPct ?? null,
                    top1Top2HoldCircPct: _an.top1Top2HoldCircPct ?? null,
                    top3HoldCircPct: _an.top3HoldCircPct ?? null,
                    sameBlockHoldCircPct: _an.sameBlockHoldCircPct ?? null,
                    equalBandHoldCircPct: _an.equalBandHoldCircPct ?? null,
                    buyerWalletCount: _an.buyerWalletCount ?? null,
                }, factors.currentVsLaunchPct ?? null).level;
            })() : null;
            // D3.51 burst 尖刺两锚（D3.76/CD418 随题退役改纯观察留档：
            // 尖刺买入占簇买入%/尖刺钱包正净占全窗正净%；可进条件串）
            factors.cheatSpikeBuyPctInBurst = _an ? _an.spikeBuyPctInBurst ?? null : null;
            factors.cheatSpikeHoldPctAll = _an ? _an.spikeHoldPctAll ?? null : null;
            // D3.52 锚窗买卖比（strong_backer_pressure 题判读原料——CD159 观察
            // 期纯观察键：窗口买入合计÷卖出合计，卖=0 → null 比值不适用）
            factors.cheatAnchorBuySellRatio = _an ? _an.anchorBuySellRatio ?? null : null;
            // CD159 强庄形状观察臂（SB1，§七.5 曾经命中粘滞）：service 每买信号轮
            // 评 strongbackerShapeHit（纯数值规则），任一轮命中即置 1 粘滞——
            // **纯观察键 grade 零消费**（豁免立法攒生产分布后裁，绝不进 G15）；
            // 回测零接线恒 0（同族键同语义）
            factors.cheatStrongbackerLike = _cg && _cg.strongbackerLike === 1 ? 1 : 0;
            // D3.53 精确等额同块簇占比（CD160：同块∧金额四位小数全等∧≥2 钱包
            // 簇买入合计占窗总买 %——题面判读原料，纯观察可进条件串；无合格簇
            // → null 不冒充）
            factors.cheatExactEqualBlockBuyPct = _an ? _an.exactEqualBlockBuyPct ?? null : null;
            // （cheatFamousDominancePct/cheatFamousDominance 两键已随 G20/CD416
            //  cheat 门 famous 锚族退役——库条目与存量实验条件串零引用已核；
            //  旧信号行快照里两键照留档）
            // D3.39 异常行为占比档位（D3.77/CD419 随题退役：levels 键已移除→
            // 恒 null 供存量条件串兼容，G22 R 通道同批退役）+ 协同买入参考四键
            // 与创建者曾持峰值锚（随题退役改纯观察留档可进条件串；
            // 首买块前摇 null=开盘形状证据缺席；创建者无 BUY 行 null=链外转入域
            // swap 不可见，绝不以 0 冒充「从未持有」）
            factors.cheatAbnormalBehaviorRatio = _lv ? _lv.abnormalBehavior ?? null : null;
            factors.cheatMaxBlockBuyCount = _an ? _an.maxBlockBuyCount ?? null : null;
            factors.cheatMaxBlockBuyPct = _an ? _an.maxBlockBuyPct ?? null : null;
            factors.cheatMaxBlockPreGapSec = _an ? _an.maxBlockPreGapSec ?? null : null;
            factors.cheatSameAmountWalletPct = _an ? _an.sameAmountWalletPct ?? null : null;
            factors.cheatCreatorPeakHoldSupplyPct = _an ? _an.creatorPeakHoldSupplyPct ?? null : null;
            // D3.62 聚合路由入口占比（G17 N 通道源锚：锚窗买入**笔数**走聚合路由
            // 占比——散户入场通道份额；买 <15 笔（ROUTER_ENTRY_MIN_BUYS 样本薄
            // 保护）/零买入 → null 不评 fail-open；router 判定域=
            // AGGREGATOR_ROUTER_ADDRS 9 址，头注见 cheat-snapshot）
            factors.cheatRouterEntryBuyPct = _an ? _an.routerEntryBuyPct ?? null : null;
        }

        // ── CD381 重检双键（2026-11-08 用户裁定：cheat 重判条件因子表达式化）──
        // preCheatResult=上次作弊门链检测结果原值（字符串域，重判条件表达式主键
        //   如 `preCheatResult == 'unhealthy'`；复用 _cheatFactorOverrides 通道零
        //   新状态；null=未检测过）
        // priceBackToAlmostLaunch=自上次门链评估以来价格回到过 almost_launch
        //   （currentVsLaunchPct 轨迹 min ≤ ALMOST_LAUNCH_PCT=20）→ 1 / 未回过 → 0；
        //   无锚（该 token 从未过门链）→ null fail-closed（裸比较恒 false 不触发
        //   重检）。min 更新在本发射点（幂等单调，defer 两段喂食/回测乱序重放天然
        //   收敛——min 只减不增）；锚由引擎门链评估点 markCheatGateEvaluated 重置
        {
            const _cgPc = state.tokenAddress && _cheatFactorOverrides
                ? _cheatFactorOverrides.get(state.tokenAddress) || null : null;
            factors.preCheatResult = _cgPc && _cgPc.grade ? _cgPc.grade : null;
            if (state.tokenAddress && _cheatGatePriceAnchor && _cheatGatePriceAnchor.has(state.tokenAddress)) {
                const _anchor = _cheatGatePriceAnchor.get(state.tokenAddress);
                const _vsL = factors.currentVsLaunchPct;
                if (_vsL != null) {
                    _anchor.minVsLaunch = _anchor.minVsLaunch == null ? _vsL : Math.min(_anchor.minVsLaunch, _vsL);
                }
                factors.priceBackToAlmostLaunch = _anchor.minVsLaunch != null
                    ? (_anchor.minVsLaunch <= ALMOST_LAUNCH_PCT ? 1 : 0) : null;
            } else {
                factors.priceBackToAlmostLaunch = null;
            }
        }

        // ── T143 因子购买前检查门投影（FP1，2026-11-15 duanju 案立法）：最近一次
        //    纯代码门判定（PVP 判定树+CD 四臂升格门）——blocked 0/1 + reason 字符串
        //    码。**独立通道**（_factorPreBuyOverrides，不共用 _cheatFactorOverrides
        //    ——cheat 门 _projectCheatFactors 整包 set 会覆盖因子键）。null=未评估
        //    （灰度关/未到门/回测未开）——条件裸比较恒 false fail-closed；stop 逐
        //    token 清（clearFactorPreBuyFactors，与 clearCheatFactors 同点）
        {
            const _fp = state.tokenAddress && _factorPreBuyOverrides
                ? _factorPreBuyOverrides.get(state.tokenAddress) || null : null;
            factors.factorPreBuyBlocked = _fp ? _fp.blocked : null;
            factors.factorPreBuyReason = _fp ? _fp.reason : null;
        }

        // ── T390 做市币形态持续监测·破位时长因子 mmShapeBrokenSec ──
        // 连续破位秒数（0=形态仍在/证据不足 fail-closed）；完整构建（!_neededKeys）按本帧因子表推进
        // 状态机，neededKeys 子集路径只读不推进。读点以 now 现算（无新 tick 时随墙钟/虚拟时钟走）。
        if (!_neededKeys) this._noteMmShapeState(state, now, factors);
        factors.mmShapeBrokenSec = this._mmShapeBrokenSecAt(state, now);

        // ── T399 强势做市币严格形态持续监测·破位时长因子 mmShapeBrokenStrictSec ──
        // 严格线（介于强势做市买入判据与 T390 宽松线之间）连续破位秒数（0=严格线内/证据不足）；
        // 同 T390：完整构建推进状态机，neededKeys 子集路径只读不推进，以 now 现算。
        if (!_neededKeys) this._noteMmShapeStrictState(state, now, factors);
        factors.mmShapeBrokenStrictSec = this._mmShapeBrokenStrictSecAt(state, now);

        // ── P-20261223-0927-mm-early-organic-absorption：新 FA 键 secSinceOrganicShape ──
        // 形状记忆 latch 唯一写点=因子构建读点（不写 processTick/applyWalletTick，避免两阶段半状态）；
        // 完整无 opts 路径恒算/推进；opts.neededKeys 路径仅当请求本键（有效键集已并入 12 依赖键）才推进/发射；
        // 不含（含 ctl 臂）零额外计算零状态变化。字面量区无对象展开（本键在字面量之后普通赋值发射）；
        // 禁墙上时钟（asOf=now 由调用方传入）。
        if (_needOrganicShape) {
            factors.secSinceOrganicShape = this._noteOrganicShapeState(state, now, factors);
        }

        return factors;
    }

    // ═══════════════ 叙事触发模型回填接口（static，2026-10-17 买腿重构 C84）═══════════════

    /**
     * 回填/更新某 token 的叙事分析状态（引擎 _narrativeTriggerStates 单写者；回测
     * preload 后逐 token 注入）。整包替换——调用方持全量状态。
     * @param {string} tokenAddress
     * @param {{rating: number|null, rounds: number, completedAt: number|null,
     *          accountOnly: boolean, corpusEmpty: boolean, inFlight: boolean, category?: string|null}} snapshot
     *   rating ∈ null|1|2|3|9；completedAt=最后一轮完成时刻 ms（retryDue 判据）；
     *   accountOnly=语料只有账号入口（isAccountOnlySource，重试域判据）；
     *   corpusEmpty=零自有语料（hasNoOwnedCorpus，C162 补轮第二臂——宣告推/GMGN
     *   link 晚到竞态形状，与 accountOnly 互斥，noCorpus* 独立节奏）；
     *   inFlight=引擎分析进行中（抑制重复发起）；
     *   category=叙事类型（token_category 同形状，narrativeCategory 因子源）；
     *   superIp/recognizedEntitySlogan=C88 超级IP两标签（1/0/null 三态，narrativeSuperIp/
     *   narrativeSuperIpSlogan 因子源；回测 preload 由 stage1/stage2 JSON 零列推导注入）
     */
    static setNarrativeFactors(tokenAddress, snapshot) {
        if (!tokenAddress) return false;
        if (!_narrativeFactorOverrides) _narrativeFactorOverrides = new Map();
        _narrativeFactorOverrides.set(tokenAddress, snapshot);
        return true;
    }

    /** 取回填的叙事分析状态（无则 null）。 */
    static getNarrativeFactors(tokenAddress) {
        return (_narrativeFactorOverrides && _narrativeFactorOverrides.get(tokenAddress)) || null;
    }

    /** 清除某 token 的叙事回填（引擎 stop 清单例，防同进程下一实验继承）。 */
    static clearNarrativeFactors(tokenAddress) {
        if (!_narrativeFactorOverrides) return false;
        return _narrativeFactorOverrides.delete(tokenAddress);
    }

    // ═══════════════ 账号信息复检回填接口（static，C166；母版=setNarrativeFactors）═══════════════

    /**
     * 回填某 token 的宣告账号健康状态（引擎 AccountHealthMonitor 单写者；
     * 买入成功点重置、stop 逐 token 清）。整包替换。
     * @param {string} tokenAddress
     * @param {{state: 'active'|'deleted'|'tweets_gone'|'unknown'|null, checkedAt?: number}} snapshot
     *   state='unknown'（API 故障 fail-open）投影为 null——卖臂条件恒 false 不误卖，
     *   与「未检测」不可区分是刻意的（故障不该产生任何信号形状）
     */
    static setAccountHealthFactors(tokenAddress, snapshot) {
        if (!tokenAddress) return false;
        if (!_accountHealthOverrides) _accountHealthOverrides = new Map();
        _accountHealthOverrides.set(tokenAddress, snapshot);
        return true;
    }

    /** 取回填的宣告账号健康状态（无则 null）。 */
    static getAccountHealthFactors(tokenAddress) {
        return (_accountHealthOverrides && _accountHealthOverrides.get(tokenAddress)) || null;
    }

    /** 清除某 token 的账号健康回填（引擎 stop / 再买入重置）。 */
    static clearAccountHealthFactors(tokenAddress) {
        if (!_accountHealthOverrides) return false;
        return _accountHealthOverrides.delete(tokenAddress);
    }

    // ═══════════════ GMGN 进场验证回填接口（static，T116；母版=setAccountHealthFactors）═══════════════

    /**
     * 回填某 token 的聪明钱/鲸鱼/KOL 进场检查结果（引擎 GmgnEntryCheckService
     * 单写者；清仓/再买入重置/stop 逐 token 清）。整包替换。
     * @param {string} tokenAddress
     * @param {{state: 'entered'|'none'|'unknown', smartWallets?: number|null,
     *   whaleWallets?: number|null, renownedWallets?: number|null,
     *   topWallets?: number|null, checkedAt?: number}} snapshot
     *   state='unknown'（API 故障 fail-open）投影为 checked=0/present=null——
     *   卖臂条件恒 false 不误卖，与「未检查」不可区分是刻意的
     */
    static setGmgnEntryFactors(tokenAddress, snapshot) {
        if (!tokenAddress) return false;
        if (!_gmgnEntryOverrides) _gmgnEntryOverrides = new Map();
        _gmgnEntryOverrides.set(tokenAddress, snapshot);
        return true;
    }

    /** 取回填的 GMGN 进场检查结果（无则 null）。 */
    static getGmgnEntryFactors(tokenAddress) {
        return (_gmgnEntryOverrides && _gmgnEntryOverrides.get(tokenAddress)) || null;
    }

    /** 清除某 token 的 GMGN 进场回填（引擎 stop / 再买入重置）。 */
    static clearGmgnEntryFactors(tokenAddress) {
        if (!_gmgnEntryOverrides) return false;
        return _gmgnEntryOverrides.delete(tokenAddress);
    }

    // ═══════════════ 作弊盘检测因子回填接口（static，G1 因子化；母版=setNarrativeFactors）═══════════════

    /**
     * 回填某 token 的作弊盘检测分级+题档（引擎写者：_cheatGateEvaluate 判定/
     * 迟到补投影/_cheatPrefetchCheck 预触发 onResult；stop 逐 token 清）。整包替换。
     * @param {string} tokenAddress
     * @param {{grade: 'cheat'|'unhealthy'|'healthy'|null, unhealthyGrades?: number,
     *   blocked?: boolean, levels?: Object|null, anchors?: Object|null,
     *   strongbackerLike?: 0|1}} snapshot
     *   grade=G1 分级（出口数值化 healthy=0/unhealthy=1/cheat=2）；unhealthyGrades=
     *   unhealthy 真分析累计次数；blocked=拉黑；levels=11 题数值档
     *   （levelsFromObservation 产物，出口键 cheatEqualAmountSplit 等 11 键）；
     *   anchors=数值锚六键（持仓占比四键+famous 掌控度数值/档位，出口键
     *   cheatSameBlockHoldPct 等 6 键）；strongbackerLike=CD159 强庄形状观察臂
     *   （SB1 曾经命中粘滞 0/1，出口键 cheatStrongbackerLike 纯观察零门消费）。
     *   投影键**可进条件串**（2026-11-01 用户指令因子化——值=最近一次判定，
     *   首判未完成 null fail-closed，放行须显式 IS NULL 臂；回测恒 null）
     */
    static setCheatFactors(tokenAddress, snapshot) {
        if (!tokenAddress) return false;
        if (!_cheatFactorOverrides) _cheatFactorOverrides = new Map();
        _cheatFactorOverrides.set(tokenAddress, snapshot);
        return true;
    }

    /** 取回填的作弊盘分级（无则 null）。 */
    static getCheatFactors(tokenAddress) {
        return (_cheatFactorOverrides && _cheatFactorOverrides.get(tokenAddress)) || null;
    }

    /**
     * CD381 almost_launch 重检锚重置（引擎写者：作弊门链每次评估点——含粘滞
     * 秒回/拉黑秒回/真判/翻案，检测后价格轨迹从该点重新起算；stop 逐 token 清）。
     * @param {string} tokenAddress
     * @param {number|null} vsLaunchPct 评估时刻 currentVsLaunchPct（null=未见
     *   可靠价——锚置 min:null，之后首个可靠价开始追踪）
     */
    static markCheatGateEvaluated(tokenAddress, vsLaunchPct) {
        if (!tokenAddress) return false;
        if (!_cheatGatePriceAnchor) _cheatGatePriceAnchor = new Map();
        _cheatGatePriceAnchor.set(String(tokenAddress).toLowerCase(),
            { minVsLaunch: Number.isFinite(vsLaunchPct) ? vsLaunchPct : null });
        return true;
    }

    /** 读 almost_launch 重检锚（单测/诊断用；无锚 null）。 */
    static getCheatGatePriceAnchor(tokenAddress) {
        return (_cheatGatePriceAnchor
            && _cheatGatePriceAnchor.get(String(tokenAddress || '').toLowerCase())) || null;
    }

    /** 清除 almost_launch 重检锚（引擎 stop 清单例，防同进程下一实验继承）。 */
    static clearCheatGatePriceAnchor(tokenAddress) {
        if (!_cheatGatePriceAnchor) return false;
        return _cheatGatePriceAnchor.delete(String(tokenAddress || '').toLowerCase());
    }

    /** 清除某 token 的作弊盘分级回填（引擎 stop 清单例，防同进程下一实验继承）。 */
    static clearCheatFactors(tokenAddress) {
        if (!_cheatFactorOverrides) return false;
        return _cheatFactorOverrides.delete(tokenAddress);
    }

    // ═══════════════ T143 因子购买前检查门投影（FP1；独立通道——cheat 门 set 整包
    // 覆盖会冲掉因子键，见 _buildFactorMap 投影段注释）═══════════════

    /** 引擎写者：因子门每次 assessed 评估点投影（blocked 0/1 + reason 字符串码）。 */
    static setFactorPreBuyFactors(tokenAddress, snapshot) {
        if (!tokenAddress) return false;
        if (!_factorPreBuyOverrides) _factorPreBuyOverrides = new Map();
        _factorPreBuyOverrides.set(tokenAddress, snapshot);
        return true;
    }

    /** 读回（单测/诊断用；无则 null）。 */
    static getFactorPreBuyFactors(tokenAddress) {
        return (_factorPreBuyOverrides && _factorPreBuyOverrides.get(tokenAddress)) || null;
    }

    /** 清除（引擎 stop 清单例，与 clearCheatFactors 同点调用）。 */
    static clearFactorPreBuyFactors(tokenAddress) {
        if (!_factorPreBuyOverrides) return false;
        return _factorPreBuyOverrides.delete(tokenAddress);
    }

    /**
     * 重试轮参数（引擎 ctor 注入 narrativeRetry.intervalMs/maxAnalyses + C162 零语料臂
     * noCorpusIntervalMs/noCorpusMaxAnalyses；回测全键 {Infinity, 0} → retryDue 恒 0
     * =禁重试）。部分注入——未带键保持现值（⚠ 引擎侧须各键全传：同进程先跑回测
     * （Infinity/0）再起实时引擎时，部分注入会继承回测值——实时引擎用
     * getNarrativeFactorDefaults 补全）。
     */
    static setNarrativeFactorConfig(cfg) {
        if (!cfg) return;
        if (typeof cfg.intervalMs === 'number' && (cfg.intervalMs === Infinity || cfg.intervalMs > 0)) {
            _narrativeFactorConfig.intervalMs = cfg.intervalMs;
        }
        if (Number.isInteger(cfg.maxAnalyses) && cfg.maxAnalyses >= 0) {
            _narrativeFactorConfig.maxAnalyses = cfg.maxAnalyses;
        }
        if (typeof cfg.noCorpusIntervalMs === 'number' && (cfg.noCorpusIntervalMs === Infinity || cfg.noCorpusIntervalMs > 0)) {
            _narrativeFactorConfig.noCorpusIntervalMs = cfg.noCorpusIntervalMs;
        }
        if (Number.isInteger(cfg.noCorpusMaxAnalyses) && cfg.noCorpusMaxAnalyses >= 0) {
            _narrativeFactorConfig.noCorpusMaxAnalyses = cfg.noCorpusMaxAnalyses;
        }
    }

    /** 重试轮参数默认值（单一真相源：引擎侧补全两键时读，防字面量漂移）。 */
    static getNarrativeFactorDefaults() {
        return { ..._NARRATIVE_FACTOR_DEFAULTS };
    }
}

// 静态挂载：单测用（FACTOR_PARAM_DEFAULTS 默认值对拍；实验级覆盖走 fourmemeWs.factorParams）
FourMemeFactorAggregator.FACTOR_PARAM_DEFAULTS = FACTOR_PARAM_DEFAULTS;
// 静态挂载：T293 最后一分钟超小额买单簇三线（单一真相源——因子门臂文案 / 单测对锁读这里）
FourMemeFactorAggregator.TINY_BUY_CROWD_LINES = Object.freeze({
    windowMs: TINY_BUY_CROWD_WIN_MS, dustBnb: TINY_BUY_CROWD_DUST_BNB, tinyBnb: TINY_BUY_CROWD_TINY_BNB,
});

FourMemeFactorAggregator.postPeakLiqPctOf = postPeakLiqPctOf;   // T315 续七 纯函数（单测直调）
FourMemeFactorAggregator.POST_PEAK_LIQ_MAX_SEC = POST_PEAK_LIQ_MAX_SEC;
// T448 峰后买入流动性质量小单两线（单一真相源——因子门臂文案 / 单测对锁读这里）
FourMemeFactorAggregator.POST_PEAK_SMALL_BUY_LINES = Object.freeze({
    bnbLine: POST_PEAK_SMALL_BUY_BNB_LINE,
    cntLine: POST_PEAK_SMALL_BUY_CNT_LINE,
});
FourMemeFactorAggregator.windowFloorStats = windowFloorStats;   // T317 滚动窗口地板纯函数（单测直调）
FourMemeFactorAggregator._dualWindowFloorStats = _dualWindowFloorStats;
FourMemeFactorAggregator.sweepBlockStats = _sweepBlockStats;   // T317 续四 捆绑块扫筹→小单托价纯函数（单测直调）
FourMemeFactorAggregator.TRIGGER_CHEAP_KEYS = Object.freeze([..._TRIGGER_CHEAP_KEY_LIST]);
// P-20261223-0927-mm-early-organic-absorption：secSinceOrganicShape 谓词/依赖键清单（单一真相源——单测对拍/审计）
FourMemeFactorAggregator.isOrganicShapeMatched = _isOrganicShapeMatched;
FourMemeFactorAggregator.ORGANIC_SHAPE_DEPENDENCY_KEYS = Object.freeze([..._ORGANIC_SHAPE_DEPENDENCY_KEYS]);
// T333 首块买入钱包清仓硬出口参数（单一真相源——引擎 / 单测 / 台账对锁）
FourMemeFactorAggregator.FIRST_BLOCK_BUYER_EXIT = Object.freeze({
    minBnb: FIRST_BLOCK_BUYER_MIN_BNB, windowMs: FIRST_BLOCK_BUYER_EXIT_WINDOW_MS,
});
// T361 首块买入钱包清仓硬出口·下跌趋势确认参数（单一真相源——引擎 / 单测 / 台账对锁）
FourMemeFactorAggregator.FIRST_BLOCK_BUYER_EXIT_DOWNTREND = FIRST_BLOCK_BUYER_EXIT_DOWNTREND;
// T347 做市币成交后无新买盘硬出口参数（单一真相源——引擎 / 单测 / 台账对锁）
FourMemeFactorAggregator.MM_NO_BUY_EXIT = Object.freeze({
    minWaitMs: MM_NO_BUY_EXIT_MIN_WAIT_MS, windowMs: MM_NO_BUY_EXIT_WINDOW_MS, maxBuyBnb: MM_NO_BUY_EXIT_MAX_BUY_BNB,
});
// T379 早期单块砸盘无承接硬出口参数 + 适用买入点类型（单一真相源——引擎 / 单测 / 台账对锁）
FourMemeFactorAggregator.SLAM_NO_COVER = SLAM_NO_COVER;
FourMemeFactorAggregator.SLAM_NO_COVER_TYPES = SLAM_NO_COVER_TYPES;
// post-fill wash exit 参数（单一真相源——引擎 / 单测对锁；Boss 裁定 k=3）
FourMemeFactorAggregator.POST_FILL_WASH_EXIT = Object.freeze({
    minPairs: POST_FILL_WASH_MIN_PAIRS, maxProfitPct: POST_FILL_WASH_MAX_PROFIT_PCT,
});
// post-fill rt wave exit 参数（单一真相源——引擎 / 单测对锁；Boss 裁定 k=4 ∧ 成交后 ≤10s）
FourMemeFactorAggregator.POST_FILL_RT_WAVE_EXIT = Object.freeze({
    minCount: POST_FILL_RT_WAVE_MIN_COUNT, windowMs: POST_FILL_RT_WAVE_WINDOW_MS,
    maxProfitPct: POST_FILL_RT_WAVE_MAX_PROFIT_PCT,
});
// T383 做市买点帧门·连续小额多钱包捆绑块阈值（单一真相源——FA 计算 / 门臂文案 / 单测对锁）
FourMemeFactorAggregator.MICRO_BUNDLE_LINES = Object.freeze({
    minWallets: MICRO_BUNDLE_MIN_WALLETS, maxPerWalletMedianBnb: MICRO_BUNDLE_MAX_PER_WALLET_MEDIAN_BNB,
});
// T389 做市买点帧门·买单额度同区间（单庄分仓）阈值（单一真相源——FA 计算 / 门臂文案 / 单测对锁）
FourMemeFactorAggregator.BUY_AMOUNT_CORE_LINES = Object.freeze({
    dustBnb: BUY_AMOUNT_CORE_DUST_BNB, halfMedianFactor: BUY_AMOUNT_CORE_HALF_MEDIAN_FACTOR,
});
module.exports = FourMemeFactorAggregator;
