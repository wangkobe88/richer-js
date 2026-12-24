/**
 * 点位类型辨别与对应策略（pointType 模块 / T216，2026-11-23 用户提案「T213b 泛化」）
 *
 * 定位：信号 fire 后、门链（FP→AF1→CD→BP）前的**纯因子分类层**——按优先级阶梯
 * 把当前点位分类，每类型携带一份门控策略（policy：FP 臂集/AF1/cheat 门/BP 门
 * 各自可开可关）。现行普通代币流程收编为 normal 兜底类型（policy={} = 现行全门
 * 语义）；类型注册表全局维护随模块版本走（用户裁定 2026-11-23，像 FP 臂：识别器
 * =全局知识），包经 modules.pointType:'v1' 启用；不启用 = 不分类 = 行为 bit 不变。
 * 每类型带 `active` 布尔字段（用户裁定 2026-11-25「给 pointType 增加一个是否激活的
 * 参数，像这个还在迭代中的，激活为否，不生效」）：active:false = 分类跳过（不命中/
 * 无 policy/无 metadata 留痕，回落后续类型），迭代完成翻 true 时 bump POINT_TYPE_VERSION。
 *
 * T242 实验级激活（2026-11-26 用户指令「将 pointType 的开关激活改为实验层面可配置项」）：
 * 注册表 active = 全局缺省（随代码走）；实验 config.pointTypes.active = {类型 id: 布尔}
 * 逐类型覆盖（未列出的类型沿用注册表缺省）。同一份有效激活表管两处——
 *   ① 分类：classifyPointType 跳过未激活类型（信号回落后续类型/normal 兜底）；
 *   ② 专属触发腿：买腿可携带 `pointType: <类型 id>` 绑定（p16~p20 自触发同款），
 *      类型未激活即该腿不组装（引擎 _buildStrategyConfig 过滤）——只关分类不关腿时，
 *      「关掉类型」只是把它的信号改道 normal 走全门（类型空转、腿照触发），开关量不到
 *      类型本身的贡献。绑定是包数据（策略本体），激活是实验数据（对拍可切）。
 *
 * 形态仿 factor-pre-buy-check.js：CJS 纯函数 + 版本常量；改判定/加类型必 bump
 * POINT_TYPE_VERSION（module-registry v1 键解析本常量落 strategyResolved 审计）。
 * condition 复用腿条件同款 ConditionEvaluator（FA 因子表达式）；启动防线
 * assertPointTypesValid 用 FA getFactorKeys 三防线同款未知因子 throw。
 *
 * policy 值域（StrategyLibraryService.validatePack 白名单镜像——改值域两侧同步）：
 *   factorCheckArms: 'cheatOnly'（FP 只留严重作弊臂）| 'skip'（FP 整门直通）
 *   actFront:        'pass'（AF1 直通，cheat 门照走）
 *   cheatCheck:      'skip'（跳 16 题 Jev 判定——引擎拉黑短路在门链外层保留）
 *   buyPoint:        'stuffingOnly'（BP 只评塞单门）| 'skip'（BP 整门直通）
 * 未列出的维度 = 该门现行行为。
 */
'use strict';

const { ConditionEvaluator } = require('../strategies/ConditionEvaluator');
// T280：activity_low 分类「尚未过火」线 = T205 阶段前提同线（act-stage.js 单一真相源——
// 分类判据与 FP act_low 臂的让位前提共用一条 80% 线，改线两处同步）
const { ACT_STAGE_HOT_MIN_ATH_VS_PCT } = require('./act-stage');
// T319 续二 买入前提确认：类型条目可选字段 premise 的启动防线（纯函数校验，模块自身无状态；
// 「买入后 timeoutSec 秒内 confirmType 的判据须成立，否则硬出口全清」——引擎侧 AbstractTradingEngine._premiseObserve）
const { assertRegistryPremisesValid } = require('../trading-engine/core/entry-premise');
// T355：做市币中途断流/下跌回补——P22/P23 只针对做市币（boughtByPointType ∈ 做市三类型；与包内三条做市专属卖腿同源）
const { marketMakerBuyTypeCondition } = require('./market-maker-types');
const MM_BUY_TYPE_COND = marketMakerBuyTypeCondition();

// PT120=T296 续二 纠错式回补加「上涨腿质量」门（2026-12-02 用户「止损后再次购入的时候，也同样需要检测上涨腿的质量。
//   这个基本理念跟第一次购入一致」）：两回补类型（downtrend_recovery_reentry / stall_recovery_reentry）判据与主包
//   P22/P23 腿条件，把「恢复上涨」从裸 riseLegSec>=5 加严为首买持续上涨臂 P19 同款四道上涨腿质量门——
//   ① riseLegSec>=15 OR (chg5/10/30 全正 AND surgeStartSec>=15)（T246/T248 趋势确认，腿要持续一段时间）
//   ② riseConcentrationPct<85 OR IS NULL（T252 时间版集中度——滤单桶脉冲）③ tradedBlkConcPct<60 OR IS NULL（T249 块版集中度）
//   ④ tradedBlkChg5Pct∈[0,40) OR bc<60 OR IS NULL（T250 块窗涨幅带——滤暴拉尾端）；保留 riseLegAmplPct>=5（回补的恢复上涨确认）。
// PT117=纠正过错式买入两臂（2026-12-02 用户「如果是因为止损卖出，那么就因为涨势恢复买入，如果是因为断流卖出，那么就因为交易流恢复买入」）：新增
//   downtrend_recovery_reentry（下跌止损后·涨势恢复回补）与 stall_recovery_reentry（断流后·交易流恢复回补）两类型，均 active:false
//   未激活（先落码，引擎 A/B 后翻 true）——与 T279 stall_reignition_reentry 同族细分，判据带 lastExitKind 离场锁存 + riseLegAmplPct>=5 恢复上涨门；
// PT114=T293 最后一分钟涌入的买单大多是超小额臂 tiny_buy_crowd（2026-12-02 用户裁定「那就按照 原始笔数 >=5 落吧」+「minTickBnb = 0.001 感觉可以稍微大一点」「在这个因子里头」）；
// PT115=T294 最后一分钟买入多为超小额·靠尘埃单凑够（2026-12-02 用户看完 T293 小集合对拍后裁定「「只靠尘买单凑笔数」那这个情况
//   我觉得再通过一个机制识别并挡住吧」+「挡住尘埃单本来的期望是摒除这种特别小的干扰，但是如果全部都是尘埃单，那就是另一回事了」；
//   全档=交易台账 T294）：steady / 弱庄 policy factorCheckArmActivate += FP65 dust_padded_crowd（T293 同一条判据——买前最后 60 秒
//   买入 ≥5 笔 ∧ 单笔 <0.049B 占比 ≥75%——**连尘埃单一起数**命中、而不计尘埃单的口径〔FP64 tiny_buy_crowd〕未命中=笔数或占比是
//   尘埃单凑够的；两臂互补。三窗 v88 现行仍买 360 张里含尘口径 20 张 5 胜 Σ −0.3343 B，其中 T293 已拦 12 张，本臂增量 8 张 1 胜
//   Σ −0.1427 B 逐窗皆负 0 大赢）。判据〔类型命中条件〕不变；弱庄=steady 子集形状 policy 同 steady；其余类型不激活（与 T293 同激活面）。
//   「3 个大额交易，加上一大堆的小交易……能不能用『腿内后期全部都是超小额』拦一下」→「或者说大多数都是超小额」→
//   「那就按照 原始笔数 >=5 落吧」；全档=交易台账 T293 +「上涨腿内钱包数 × 结果诊断·续」）：steady / 弱庄 policy factorCheckArmActivate
//   += FP64 tiny_buy_crowd（买前最后 60 秒买入 ≥5 笔〔原始笔数，单笔 ≥ 尘线 0.0029B 才计〕∧ 其中 <0.049B 占比 ≥75%——
//   三窗 v88 现行仍买 360 张里 12 张 4 胜 Σ −0.1916 B 三窗皆负 0 大赢）。
//   判据〔类型命中条件〕不变；弱庄=steady 子集形状 policy 同 steady（三窗命中 弱庄 5 张 1 胜 Σ −0.0951 B / steady 7 张 3 胜 Σ −0.0965 B）；
//   未火 / 信念坑 / 高活回调等其余类型不激活（未火类型唯一命中是一张赢家 蝴蝶神火 +8.7%）。
// PT113=T292 持续上涨「高而短的上涨腿」两条显式激活臂（2026-12-02 用户裁定「那就把『腿龄 <30s，不分起点』干掉，以及把腿高度
//   超过 30% 干掉」；全档=交易台账 T292 +「持续上涨臂·『高而短的上涨腿』诊断」）：steady / 弱庄 policy factorCheckArmActivate += FP63
//   rise_leg_too_short（riseLegSec < 30：买点所在上涨腿起点距今不足 30 秒——三窗 v88 持续上涨 260 张里 27 张 6 胜 Σ −0.4729 B
//   三窗皆负、假世界 p<0.001）+ rise_leg_start_high（riseLegStartVsFirstPct > 30：腿起点较首价已涨超 30%——17 张 6 胜 ROI +8.6%）。
//   判据〔类型命中条件〕不变；弱庄=steady 子集形状 policy 同 steady（判据 launchPullbackN==0 使两臂结构性不命中，三窗 61 张 0 命中）。
//   引擎对拍（260 票集合 t292-steady260，主包 v91；对照 ffe517c9 vs 719d07f8）：256 → 219 票、ROI 16.60% → 18.72%、净额 −0.2970 B——
//   腿龄臂 26 张 Σ −0.2138 B、起点臂 11 张 Σ +0.5109 B（三窗全正=第二条叠在第一条上为负，是否撤待用户裁定）。
// PT112=T289 上涨腿「涨幅不平衡」：unfired 激活 FP62 spike_end_entry（买点是腿的最后一跳——买入前最后 3 秒完成的涨幅占当前上涨腿 ≥50%；
//   2026-12-02 用户裁定「激活」「持续上涨臂 不在这里改，先不用动」；引擎对拍 69 票集合 ROI 27.86% → 29.96%、净额 −0.06 B、大亏 5 → 2）
// PT137=T304「dev 自买未清仓」两处落地（2026-12-05 用户裁定「两处都落」）：① 做市类型判据末尾追加子句
// PT138=T305「聪明钱买过的持续上涨」独立点位类型 smart_money_trend_climb（2026-12-05 用户裁定「如果说有聪明钱的币还是效果明显高一截，那可以把聪明钱
//   买过后形成上涨趋势，单独拎出来作为一个 point Type（持续上涨臂的判断条件，增加聪明钱买过作为条件就好），单独进行观测，其它再逐步找优化空间」）：
//   判据=steady 判据全文 ∧ smartLifetimeBuyN >= 1，排疑似弱庄币之后、steady 之前；policy ≡ steady（判据/policy 提为模块级常量
//   STEADY_TREND_CLIMB_CONDITION / STEADY_TREND_CLIMB_POLICY 两类共用）。定位=纯观测拆分，买侧零行为变化（同一条 P19 腿、同一刻分类，
//   只是「聪明钱买过」的 steady 票从此打本类型标签）。现行三窗 mm-v102-t304：steady 首买 184 票 → 聪明钱买过 57 票 ROI 48.1% /
//   未买过 127 票 11.1%（w1019 无差异；亏损率两组相同、差距全在右尾）；★回测窗口早于名单建集=证据带前视，本类型只作前向观测载体。
//   主包不变（P19 腿仍绑 steady_trend_climb：实验级停用 steady = P19 不组装、两类都没信号；停用本类型 = 合并回 steady）。全档=交易台账 T305。
//   `AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)`（dev 在创建交易里自买 ≥7.5% 总量
//   且到买点仍未清仓=不归本类型；null 放行）——151 集合无集中度 35 张里「自买≥7.5 ∧ 仍持有过半」拦 10 张 9 亏 Σ −0.5467 B
//   （静态，口径=仍持有过半）；② steady / 弱庄 policy factorCheckArmActivate += FP67 dev_unwound（现行三窗持续上涨 208 票
//   命中 25 张 8 胜 0 大赢 Σ −0.1278 B、嵌套留一窗 p 0.007；历史 260 票 31 张 10 胜 0 大赢 Σ −0.2751 B、p 0.003）。主包 P20 腿
//   条件同文（deploy 脚本）。
//   背景=T302：T259d「creator 预留并入」回撤后 top1/top2 四键=纯池内口径；旧口径判据的判别力来自修正项把 dev 创建时
//   自买叠进持仓——线值 7.5=旧 top1HolderSupplyPct<=15 的语义等价线（dev 未卖出时旧口径=2×自买）。全档=交易台账 T304。
// PT312=2026-12-22 P-20261222-0625-sellpoint-buy Round0d（Boss 反馈优先：famous 近期派发过滤）：
// 新增 active:false 空 FP 臂类型 mm_early_sellpoint_famous（插在 mm_early_sellpoint_block 紧后、mm_early_confirm 前；
// condition = mm_early_sellpoint_block 17 子句逐字 + AND recentFamousSellBnb <= 0.795（18 纯 AND/0 OR，导出常量
// MM_EARLY_SELLPOINT_FAMOUS_CONDITION 与 P35 两层同文）；policy 空 FP 臂、premise 复制 mm_early_sellpoint_block；
// MM 做市系清单同步 8/6/6（market-maker-types / mm-shape-monitor / FA））；PT311→PT312；FP168/SPT8 不变；主包 v182 未改。
// PT311=2026-12-22 P-20261222-0625-sellpoint-buy Round0c（post_ab Round0b revise 一次性预注册单变量检验）：
// mm_early_sellpoint_block condition 加 curBlockSellSharePct <= 99（在 >= 51.8 后；Boss 形态① 买卖混合以卖为主块，
// 排除纯卖块 share=100；17 纯 AND）；其余 16 子句/policy（空 FP 臂）/premise/P28/MM 清单/其它 19 类型不变；PT310→PT311；
// FP168/SPT8 不变；主包 DB v182 未改。
// PT310=2026-12-22 P-20261222-0625-sellpoint-buy Round0b（post_ab revise requiredChanges）：mm_early_sellpoint_block
// policy 改空 FP 臂——factorCheckArmActivate=[]（factorCheckArms='skip'/actFront='pass'/cheatCheck='skip'/
// buyPoint='stuffingOnly' 不变）；Round0 114/114 信号被继承的 mm_early_confirm 34 臂买点标定 policy 全拦 →
// 本臂定位「触发层纯卖点诊断臂（除 stuffing 门外的因子过滤门全关）」，不是生产落定候选；condition/P28/premise/
// MM 清单/其它 19 类型不变；FP168/SPT8 不变。
// PT309=2026-12-22 P-20261222-0625-sellpoint-buy 新增 pointType mm_early_sellpoint_block（active:false 试验期；
// 4 新 FA 键 curBlockChgPct/curBlockTotalBnb/curBlockSellSharePct/curBlockSellBundleDump；判据=mm_early_confirm
// 类型判据 12 子句 + 4 卖点子句（16 纯 AND）；主包买腿末位 P28 两层同文；FP168；SPT8 不变）
const POINT_TYPE_VERSION = 'PT334'; // PT334=2026-12-24 loop/case-20261224-1510Z-e4c91686（G1 combo）：market_maker_rhythm_pit.policy.factorCheckArmActivate 末位追加既有显式激活臂 mm_early_huge_block_buy（6→7 臂）；market_maker_late_pit.policy.factorCheckArmActivate 末位追加同臂（10→11 臂）；零新代码/零新臂/零新 FA 键；FP183；SPT8 不变；主包 v185 不动 // PT333=2026-12-24 loop-20261224-r2a（A1 refine R2-A 单臂）：quiet_hold_low_turnover.policy.factorCheckArmActivate ['quiet_hold_mcap_low', 'quiet_hold_top2_concentrated'] → ['quiet_hold_post_bigbuy_churn_high']（原 RH1/RH2 从该 policy 移除留档 dormant；保持 factorCheckArms:'skip'/actFront:'pass'/cheatCheck:'skip'/buyPoint:'skip'）；HHR policy 保持 20 臂（hhr_weak_rebound_low 留档 dormant 不激活）；FP183；SPT8 不变；主包 v184 不动） // PT331=2026-12-24 loop-20261224-0440Z-sellside（A1 Round2 quiet_hold_low_turnover 因子过滤三臂）：quiet_hold_low_turnover.policy.factorCheckArmActivate [] → ['quiet_hold_mcap_low', 'quiet_hold_top2_concentrated']（保持 factorCheckArms:'skip'/actFront:'pass'/cheatCheck:'skip'/buyPoint:'skip'）；high_hold_retail.policy.factorCheckArmActivate 末位追加 hhr_weak_rebound_low（20→21 臂）；三臂仅目标 policy 激活；FP182；SPT8 不变；主包 v184 不动） // PT330=2026-12-24 loop-20261224-wp-g1（Golden G1）：新增 active:true 类型 quiet_hold_low_turnover（成熟低位低换手·安静站住；3 纯 AND：tokenAgeSec >= 300 AND minMcap180s >= 10 AND actTotalBnb60s <= 1；插在 unfired_low_activity 之后、high_hold_retail 之前 index 23；28→29 类型；policy 全直通 skip×3+buyPoint:'skip'；无新 FA 键/门臂/专属腿；主包 v184 不动；FP180/SPT8 不变） // PT327=2026-12-24 loop-20261224-0009Z-buyarm-factorgate（A1 organic maxBlockBuyWallets<=4）：mm_early_organic_momentum.policy.factorCheckArmActivate 末位追加显式激活臂 organic_max_block_buy_wallets_low = maxBlockBuyWallets <= 4（12→13 臂；FP179；主包 v184 不动） // PT326=2026-12-23 loop-20261223-1340Z-buyarm-factorgate（combo C1+C2+C3）：high_hold_retail.policy.factorCheckArmActivate 首部加入显式激活臂 hhr_price_vs_mean180_low = priceVsMean180Pct <= 1.56（19→20 臂）；含 C1 organic_dev_selfbuy_high 与 C2 hmct_holders_ex_dust_low；FP178；主包 v184 不动 // PT325=2026-12-23 loop-20261223-1340Z-buyarm-factorgate（combo C1+C2）：high_momentum_cool_turnover.policy.factorCheckArmActivate 末位追加显式激活臂 hmct_holders_ex_dust_low = holdersExDust <= 21（14→15 臂）；含 C1 organic_dev_selfbuy_high；FP177；主包 v184 不动 // PT324=2026-12-23 loop-20261223-1340Z-buyarm-factorgate（P-20261223-1340-organic-dev-selfbuy-high）：mm_early_organic_momentum（及 policy 逐字一致的未激活 mm_early_organic_absorption）policy.factorCheckArmActivate 末位追加显式激活臂 organic_dev_selfbuy_high = devSelfBuySupplyPct >= 7.5（11→12 臂）；FP176；其余 26 类型/主包/触发腿零改动 // PT323=2026-12-23 Boss 裁定 S1 L=20 作为新增臂合入 main、先不激活（P-20261223-0927-mm-early-organic-absorption 改编）：新增 active:false 类型 mm_early_organic_absorption（7 纯 AND，短名「强动承接」；secSinceOrganicShape ∈ [20,30]），插在 high_momentum_cool_turnover 之后、market_maker_regular_pit 之前（index 11；27→28 类型）；新 FA 键 secSinceOrganicShape（形状记忆 30s；FP175 不变，零新门臂）；policy 与 mm_early_organic_momentum 逐字一致（11 臂）、无 premise；MM 清单追加（12→13）；主包买腿末位追加 P41（P24 organic 保留，追加不替换）；主包 DB v184 不动不部署；SPT8 不变 // PT322=2026-12-23 loop-20261223-0157Z-sellpoint-crossarm（P-20261223-0157-epr-absorption-combo）：epr_absorption.policy.factorCheckArmActivate 三臂（epr_abs_fall_stale + epr_abs_max_block_buy_wallets_low + epr_abs_mcap_from_peak_high；FP175）+ 落定上线 epr_absorption.active=true；其余 26 类型/触发腿/卖侧/主包零改动；SPT8 不变 // PT320=2026-12-23 loop-20261223-0157Z-sellpoint-crossarm（P-20261223-0157-epr-absorption-v2）：新增 active:false 类型 epr_absorption（14 纯 AND，短名「回踩承接」），插在 high_hold_retail 之后、early_pullback_hold_refined 之前（27 类型）；policy armed 单臂 epr_abs_fall_stale；FP173/SPT8 不变；主包 v183 不动 // PT319=2026-12-23 T465 补充（Boss「mm_early_sellpoint 不是替换，是增加」）：恢复 mm_early_confirm.active=true，与 mm_early_sellpoint 并存（注册表缺省激活 9 类）；其余类型/触发腿/门臂/主包零改动；FP172/SPT8 不变 // PT318=2026-12-23 P-20261223-0625-sellpoint-round0h-fall-leg-stale（T465 落定并上线实盘：mm_early_sellpoint.active=true；mm_early_sellpoint.policy.factorCheckArmActivate 末位追加显式激活臂 mm_early_fall_leg_stale = fallLegSec >= 0.55；FP172） // PT308=2026-12-22 P-20261222-0400-hmct-chg30-overheat 落定整合（high_momentum_cool_turnover.policy.factorCheckArmActivate 末位追加显式激活臂 hmct_chg30_overextended = chg30Pct >= 211.5（13→14 臂）；其余 19 类型/触发腿/主包零改动；FP167） // PT307=2026-12-22 P-20261222-0400-hmct-sybil-thin 落定整合（high_momentum_cool_turnover.policy.factorCheckArmActivate 末位追加显式激活臂 hmct_sybil_cluster_thin = sybilClusterHolderCircPct <= 7.5 AND holdersExSybil < holders 证据门（12→13 臂）；其余 19 类型/触发腿/主包零改动；FP166） // PT306=2026-12-22 P-20261222-0400-hhr-rise-conc 落定整合（high_hold_retail policy.factorCheckArmActivate 末位追加 high_hold_rise_concentration_low = riseConcentrationEndPct <= 50.1（18→19 臂）；其余 19 类型/主包/触发腿零改动；FP164） // PT305=2026-12-22 P-20261222-0400-hhr-launch-bigbuy-thin 落定整合（high_hold_retail.policy.factorCheckArmActivate 末位追加显式激活臂 high_hold_launch_big_buy_thin = launchBigBuyBnb <= 1.01（17→18 臂）；其余类型/触发腿/主包零改动；FP163） // PT304=2026-12-22 P-20261222-0400-reg-launch-bundle 落定整合（market_maker_regular_pit policy.factorCheckArmActivate 末位追加 mm_reg_launch_bundle_cluster_dom，27→28 臂；其余维度与其它 18 类型零改动；FP162） // PT303=2026-12-22 P-20261222-0335-early-pullback-first-block-pump（early_pullback_hold_refined policy.factorCheckArmActivate 末位追加显式激活臂 epr_first_block_pump = firstBlockRiseFromLaunchPct >= 150，五臂顺序：C1 → below140 → above240 → lifetime_volume_high → first_block_pump；其余维度与其它 18 类型零改动；FP161） // PT302=2026-12-22 P-20261222-0230-early-pullback-ub240（early_pullback_hold_refined policy.factorCheckArmActivate 原上界臂替换为 epr_launch_above_240，精确四臂顺序不变；其余维度与其它 18 类型零改动；FP160） // PT301=2026-12-22 P-20261222-0043-early-pullback-band140（early_pullback_hold_refined policy.factorCheckArmActivate 原 epr_launch_below_200 替换为 epr_launch_below_140，精确四臂顺序不变；其余维度与其它 18 类型零改动；FP159） // PT300=2026-12-22 P-20261222-0006-early-pullback-vol30（early_pullback_hold_refined policy.factorCheckArmActivate 追加 epr_lifetime_volume_high 共四臂，其余维度与其它 18 类型零改动；FP158） // PT299=2026-12-21 P-20261221-2309-early-pullback-band（early_pullback_hold_refined policy.factorCheckArmActivate 追加 epr_launch_below_200 / epr_launch_above_旧上界臂 共三臂（含 C1 epr_gmgn_crowd_high），其余维度与其它 18 类型零改动；FP157） // PT298=2026-12-21 P-20261221-1450-early-pullback-opt-C1（early_pullback_hold_refined policy 追加 factorCheckArmActivate:['epr_gmgn_crowd_high']，其余维度与其它 18 类型零改动；FP156） // PT297=2026-12-21 P-20261221-1450-early-pullback-opt-C1 control base（重放 P-20261221-1208 early_pullback_hold_refined 新类型 active:false + 6 新 FA 键；policy 全豁+塞单门；P33；FP155；无 C1 臂） // PT296=2026-12-21 实验 Case 立门（T448 峰后买入流动性质量臂 mm_post_peak_small_buy_dominant：postPeakLiqPct < 27 ∧ 峰后小单(<0.08 BNB)金额占比 >= 20% ∧ 峰后小单(<0.1 BNB)笔数占比 >= 70%；FP154；激活方=做市系六类型 + 停用 low_pit 同组；主包/触发腿/其余类型零改动） // //  PT295=2026-12-21 T445 续二（用户：「强势做市币……这 3 个条件顺手调整一下，让这个票过（因为太符合形态了），至于 famous 之后再找条件豁免」+ 裁定 famous 现在加「整体大额块」形态豁免）：market_maker_rhythm_pit 判据放宽三条（tradedBlkCount >= 8 → >= 7、minMaxBlockSpan >= 8 → >= 7、currentVsLaunchPct 下界 238.92 → 212，五窗信号空档 204.56~215.58 内）且 famous 子句改为 (famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100 OR (blockLiquidityMedBnb >= 0.83 AND blockLiquidityCv <= 0.72))（与 mm_early_huge_block_buy 形态豁免同线，埃隆皇帝归强势做市币）；主包 P20 腿同文；FP153 // PT294=2026-12-21 实验 Case 立门（T446）：做市系六类型（market_maker_rhythm_pit / mm_early_organic_momentum / high_momentum_cool_turnover / market_maker_regular_pit / mm_early_confirm / market_maker_late_pit）policy factorCheckArmActivate 末位追加显式激活臂 mm_small_bundle_share_high（smallBundle5WalletBuyerSharePct > 60 ∧ 非豁免（豁免 = maxSingleBuyTickBnb >= 0.5 ∧ top1HolderCircPct <= 20），FP152）；主包/触发腿/其余类型零改动 // PT293=2026-12-21 实验 Case 立门（ViceCity 9dab9702，T445）：mm_early_organic_momentum policy factorCheckArmActivate 末位追加显式激活臂 mm_early_huge_block_buy（maxBlockBuyBnb >= 2.42，单块买入额阈值取数据空档 2.3862~2.6247；普通做市币 mm_big_block_buy 1.35 在 organic 帧命中组 ROI +20.7% 反证后按用户裁定抬线）；FP151；主包 v177/触发腿/其余类型零改动 // PT292=2026-12-21 实验 Case 分析立门（小团子 76853db3，T443 候选）：mm_early_confirm policy factorCheckArmActivate 末位追加显式激活臂 mm_early_same_wallet_roundtrip（exactRoundTripSellSharePct >= 60 AND crossWalletExactSellCount <= 0；早买前同钱包原数卖回离场）；FP150；主包 v177/触发腿/其余类型零改动。// PT291=2026-12-21 T440 做市买入类型清单按当前在役买入臂重列（market-maker-types.js：rhythm / mm_early_organic_momentum / high_momentum_cool_turnover / regular / early_confirm / late；移出停用的 market_maker_low_pit、late_pit_shakeout_reclaim）→ P22/P23 回补判据前缀同步；主包 trading-standard-v1 v177 卖出条件拆分（下跌止损 A/B/F 各拆 5 条独立腿 + 高点回撤锁利按买入后最高市值 mcapPeakBnb 五档拆 5 条腿）；FP 不变 FP149；其余类型零改动。// PT290=2026-12-21 loop-20261221-0635Z G1 combo 处理臂（P-20261221-0635-hhr-burst-wave-sell + P-20261221-0635-early-first-big-buy-age；跨互斥 pointType 两臂各仅目标类型激活）：high_hold_retail.policy.factorCheckArmActivate 末位追加 high_hold_burst_wave_sell_heavy（burstWaveSellBnb>=3.02）；mm_early_confirm.policy.factorCheckArmActivate 末位追加 mm_early_age_since_first_big_buy_recent（tokenAgeSecSinceFirstBigBuy05<=3.8）；FP149；主包/触发腿/其余类型零改动。// PT289=2026-12-21 loop-20261221-0237Z 落定合并（G1 combo P-20261221-0237-hhr-1 + P-20261221-0237-early-1 + G3 giant-relax FP148；跨互斥 pointType 两臂各仅目标类型激活：mm_early_confirm.policy 末位 + mm_early_block_liq_uniform（blockLiquidityCv<=0.423）／high_hold_retail.policy 末位 + high_hold_sybil_cluster_overhang（sybilClusterHolderCircPct>=18.8））；FP147/主包/触发腿/其余类型零改动。PT288=2026-12-21 落定 loop-20261221-0018Z G1 combo（P-20261221-early-1 + P-20261221-hhr-1 + P-20261221-reg-4；跨互斥 pointType 三臂各仅目标类型激活：mm_early_confirm.policy 末位 + mm_early_post_peak_liq_high（postPeakLiqPct>=56.8）／high_hold_retail.policy 末位 + high_hold_net_buy_negative（tradesNetBuyRatioLongWin<=0）／market_maker_regular_pit.policy 末位 + mm_reg_effective_buyers_thin（bundledEffBuyers300<=14 AND buyCount60s>=1））并叠加 T435 默认激活（mm_early_organic_momentum / high_momentum_cool_turnover 注册表缺省 active:true）；FP145→FP146；其余判据/主包零改动。PT287=T435 默认激活两类型 / G1 组合臂（两分支各自对 020ee69a 递增）；PT286=2026-12-21 用户裁定行为等价拆分 P-7 mm_early_bad_entry_quality 6-OR 复合臂为 6 条独立原子臂（mm_early_wave_crowd / mm_early_first_block_pump / mm_early_weak_momentum / mm_early_never_dipped_floor / mm_early_low_block_net_buy / mm_early_holders_crowded）。       //    买入时刻不存在→判据删除）②unfired policy 加 factorCheckArmActivate:['crowd_buy_in']（用户 H1 假设「临买入有一波密集成交（钱包多）」=FP59
       //    买前涌入臂对 unfired 激活；线值 12=全局常量、unfired 桶 crowd 中位 2 → 只拦极端蜂拥）。PT104=T281 unfired 第一刀 tradeCount<=35（2026-12-01 用户裁定「第一刀，先砍 tradeCount 大于 35 的，交易数太多，不符合冷寂发育未火票」）：unfired_low_activity 判据加 tradeCount 上界——交易数太多的票不再归本类型（落 normal 丢弃）。实证（T280e 三窗 69 票）：tradeCount 分桶 [15,25) 34.5% 甜蜜点、[35,∞) 递减；20 张差票中位 27、8 张 >35。PT103=T280e steady 加「买前涌入钱包过多」显式激活臂（2026-12-01 用户裁定「作为 BP 过滤因子，就说 买前涌入钱包过多」——steady_trend_climb policy factorCheckArmActivate 加 'crowd_buy_in'；FP59 新臂：FA 新键 crowdWallets30s（买前 30s 买入参与钱包数、同块+同额捆绑合一）≥12 拦。实证 steady 三窗 280 票：merged≥12 的 16 票仅 1 赢家 +0.109、三窗全负（−0.149/−0.149/−0.094）、大亏率 80%、中位 −17.4%；线值 12=分布 p90 外〔p75=7〕；大赢家 0x732bd519（act30=1.53 但 merged<12=大单少钱包）不被误伤。嵌套留一窗基线：FP59 是桶内唯一三窗一致的负桶〔act30 分档非单调、吞吐族 r≈−0.24 弱〕。PT102=T280d 冷寂坑 famous 参与要求收紧（2026-12-01 用户裁定「famousCopyWalletCircPct 大于 5 吧；然后去除臭名昭著钱包，至少要有 2 个 famous 参与」——案源 제로 0x9128ba…7777：famous 钱包 0x3472ccf6 买 0.345B 后当日清仓、剩 0.010B 找零粉尘残留 → famousCopyWalletCircPct=5.9e-15 被 `>0` 判据放行=「famous 还在场」形式满足实质已走）。两改：①famousCopyWalletCircPct >0 → >=5（真在场下界——T276 成交票真在场全部 6~17%、粉尘 5.9e-15 被杀）②新键 famousParticipantWallets>=2（FA 同写点剔 notorious 名单后的 famous 买入参与钱包数——数据验证 T276 成交票剔臭名后：下雨了 2/嘟嘟 2 过线、제로 1/币安好物 1/whale 0 被挡；notorious 集合未加载=null 视为空集）。PT101=T280c 冷寂坑加「买前存在过 ≥5 分钟断流段」（2026-12-01 用户裁定「买入点位之前，应该有足够长的冷寂期……至少买入之前，这个票要有5分钟以上断流」+「本质上临近买入存在一段就可以。但是这些票，我觉得一半根本没空窗，就是活跃度降低了」）：famous_holder_cold_pit 判据加 `maxTickGapSec >= 300`（FA 全史最长 tick 静默单调锁存键——fire 前历史任意位置存在过 ≥300s 断流即可，不要求紧贴买点）。实证 T276 14 票：满足 6/14（下雨了 730s 保留）、不满足 8 张全平盘/微利 Σ+0.04=假冷寂（近窗低但从未死寂）被挡面。PT100=T280b 冷寂坑 FP 门治理对齐（2026-12-01 用户裁定「冷寂坑臂触发的因子门控，对齐低活跃度未火臂。除了最高市值可以高一些，其它一些防御因子项也可以对齐 低活跃度未火臂。但是尽量保证 0x4509204c…7777 能过」）：famous_holder_cold_pit 的 FP 门从 cheatOnly 一刀切换为全门+精准豁免 factorCheckArmExempt:['act_low','holder_trend_loss','slow_pump_unload','arb_bot_holdings']——防御因子臂恢复管辖（pvp/tail_no_buyer/oversell_residual/crash 族等照拦，对齐 unfired_low_activity 的全门纪律），豁免面收窄到形状必需项（act_low=冷寂镜像形状必豁、holder_trend_loss=坑的成因性臂〔第一波跑路→持有者流失→坑〕，实证=T276 下雨了 fire 因子表 61 门行 cheatOnly 下 hit=true ×4、收紧后必拦 ×2）；late_reheat（ACTIVATION_ONLY 仅 steady）与 act_front_low（actFront:'pass'）天然不拦；市值/体量域不收紧（buyVolumeBnb ≤15 等腿域=与 unfired 的合理差异）。PT99=T280 activity_low 名实相符改造（2026-12-01 用户裁定「那何苦不把 ATH<80% 作为 point Type 的触发条件呢，把 point type 由 低活跃度 改为 尚未过火的低活跃度票，然后把低活跃度的因子门在这个臂里头关闭。否则也太别扭了」——治理动机=分类与门行为名实相符：改造前 activity_low 分类（act30<0.49）下 FP act_low 臂仍激活、能否成交取决于 T205 阶段前提（ATH<80% 让位）这条**隐藏条件**——同分类的票「未火过成交/火过被拒」（T276 三窗 68 票成交里 59 未火过 + 反事实下雨了 ATH=99% 五连拒实证）。改造=①分类判据加 `athVsLaunchPct < 80`（与 T205 isColdStage 同线 act-stage.js 单一真相源；null=无证据不冒充未过火 → 落 normal 丢弃，与 T272 两臂不写 IS NULL 臂同纪律）②label 改「尚未过火的低活跃度票」③policy 加 factorCheckArmExempt:['act_low'] （类型内关闭 act_low 臂——分类已声明未过火，门层不再重复拦；对未火过票行为零变化〔T205 本就让位〕，纯语义收口）。影响面：火过又冷的票（ATH≥80 ∧ act30<0.49）不再归本类型 → 落 normal 丢弃（T274 语义）——它们原本也买不进（act_low 拦），成交面零变化、信号统计从「拒行」变「丢弃行」；T276 三窗 68 票里的 9 张火过成交票（Σ+0.1386 B）不再交易。火过又冷的坑由冷寂坑臂接（判据 athVsLaunchPct 40~100 覆盖）。id 同步改名 activity_low → unfired_low_activity（用户裁定「activity_low 名字也改一下哈」；⚠旧实验 config 激活表里的 'activity_low' 键自 PT99 起为未知键=启动防线 fail-fast 拒启，存量 completed 实验不重启不受影响，克隆复现须用新 id）。PT98=T279 再点火回补类型立版（2026-12-01 用户裁定「这一臂先把代码落了，但是先不激活（ROI 不到 15% 且收益聚焦，我觉得风险略高，之后再优化一轮再说吧）」）：新类型 stall_reignition_reentry **active:false**（排阶梯首位；判据=买过并清仓的票安静 ≥60s 后再出现像样买单；policy 全豁+塞单门）+ 主包专属腿 P21（buyPhase:'repeat'，绑定本类型=类型未激活即不组装）——现行买卖零行为变化；实验级 --point-types 显式列出才启用。引擎对拍（未激活前的验证，对拍工作树）：四窗（集合 090d2d6d / w1102 / w1019 / w1003 @ 主包 v83·PT93）回补 107 回合 +2.7797 B、每回合 +13.0%；现行主包现状（T275 之后 542 票集合，主包 v85，落地代码上实验级启用）+0.5124 B / 18 回合、其中 Books 一张 +0.3859——收益聚焦=不激活的原因。⚠专属腿 ③ 票龄子句写成双边 `tokenAgeSec >= 15 AND <= 1200`：FA preFilter 的区间并集决定票出生多少秒后才进因子构建与买腿去抖评估——只有上界把并集下界拉到 -∞、下界 3s 在关掉做市类型的实验里仍把下界从 15s 拉到 3s（w1019 对拍实测两种写法都是 preFilterSkipped 45099 → 0 / 25624、同样 2 张票首回合改变）；下界取首回合买腿的最小 age 下界 15s=并集零变化，对回补逻辑是空条件。PT97=T275 三活动类型下架（2026-12-01 用户裁定「将高活跃度非尖刺/中活跃度/burst 涌入这三臂全部设置为不激活…原因：1.链上交易磨损巨大，如果收益率不够大就没有跑的意义；2.这几个臂属于低价区间但形不成形状，很难进一步优化，先下掉未来再看」）：activity_high / activity_mid / activity_burst → active:false（与 T236 slow_develop_early / T238 famous_participation_pit 同款机制——分类跳过+判据保留+未来翻 true 重启）。三类型历史：PT53 立（T244）→ PT83 burst 豁免 act_low（T254）→ PT94 low 拆出+mid 上界（T272/T274）→ PT97 下架。PT96=T274 四活动类型完全独立化+未捕捉形态丢弃（2026-12-01 用户裁定「没有被任何一个 pointType 捕捉到的形态，丢弃掉，不进行交易。高中低活跃度/burst 是不同的 type point，四个类型有优先级，但是要进行完全独立的判断」）：①activity_mid 判据加显式上界 actTotalBnb30s < 0.99（不再兜住高档吞吐票——独立判断不靠「从 high 落下来」）；②normal 兜底语义自 PT96 起从「全门照走继续交易」改为「丢弃不交易」（引擎在分类=normal 时标 blocked 不进门层不执行，信号照记可观测、触发预算照常消耗；pointType 模块未启用的存量实验不受影响=_ptInfo null 全现行）。影响面（集合 11002ace 541 张成交票）：高吞吐尖刺 63 张（≈打平）+ 高吞吐钱包<4 的 22 张（+0.11 B/ROI 2.57%）不再交易，净额 −≈0.2~0.3 B、ROI 略升；三桶各自纯净：high 64 票 6.70% / mid 回归纯中吞吐 160 票 4.49% / burst 86 票 8.42%。PT95=T273 高活跃度非尖刺子句（2026-12-01 用户指令「高活跃度的票，标准太过空泛……可以将『高活跃度低价票』改为『高活跃度快速上涨低价票』，看看能不能切出一个比较好的盈利状态」+ 看数据后裁定「按不追尖刺切」）：activity_high 判据追加 `max5sRisePct <= 29.9`（30 偏移线，ACTIVITY_LINES.highMax5sRise 单一真相源）。⚠方向与用户初始假设相反——「快速上涨」切桶被数据否定（赢家买前 max5sRise 中位 +18% < 输家 +40%，上涨腿幅度切桶留下 ROI≈0%、利润全在切出侧），唯一留一窗成立的是反方向「不追尖刺」：留下桶 ROI 7.92%（全桶 3.49%）、切出票合计 −0.10 B、三折两折为负（研究=auto-memory acthigh-rise-carve-study）；label 改「高活跃度非尖刺低价票」。判据收紧后不达线的票落 activity_mid（mid 在 burst 之前且 policy 同 {}，无 policy 变化路径=只换标签零行为变化）；max5sRisePct 缺席=无证据不冒充非尖刺 → 落 mid（宁走次类型不误配）。PT94=T272 低活跃度类型（2026-12-01 用户指令「能否给它搞一个 point Type，尽量不要有点位划分不到已经设定的类中」+ 定义「价格低的低活跃度点位（也非 burst）」+ 三选一裁定「只加一类」）：新类型 activity_low=中活跃度线的未达线两臂 OR（actTotalBnb30s < 0.49 OR actTraders < 2）AND 显式非 burst 补集臂（用户追加裁定「不仅仅是优先级，也设定因子将 burst 排除在外吧，因为 burst 有可能下掉（任何一类都在未来都有可能下掉或者不激活）」：burst 五键逐子句取补 + IS NULL 臂，与 burst 判据共用线值 BURST_LINES 单一真相源），排 activity_burst 之后、normal 之前；policy 同 normal={}——只换标签、买卖零行为变化；normal 标签改「普通点位（未归入任何类型的兜底）」。画像=集合基线 f65ff2fb：判据命中成交票 59/59、全部票 1,715/1,716（兜底实际清空）。PT93=T268 疑似弱庄币类型（2026-11-30 用户裁定「把这一类代币，从 持续爬升 这一臂中拆分出去，作为 疑似弱庄币」+「判据=持续爬升的条件加上新的表达式」）：新类型 suspected_weak_zhuang=steady 判据全文 ∧ launchPullbackN==0 ∧ lvb<1.49 ∧ tradedBlkConcPct<30，排 steady 前形状子集优先认领；policy 同 steady。PT92=T267 steady 再激活老票临买复热臂（2026-11-30 用户裁定「把 ≥300s ∧ 近30s热（a30≥0.3）这一批滤掉吧」——ODDCAT 0x84ff…7777 案：老热桶 71 票 100% steady、ROI 2.76%/胜率 40.8% vs steady 其余 288 票 14.73%/53.8%；用户理念「票老且冷（叙事认同范围不大），但是靠临买入一波热度上来的，所以一上来大概率就挂掉」；「只针对持续上涨趋势这一臂」）：factorCheckArmActivate += late_reheat。判据〔类型命中条件〕不变。仅 steady 激活，其它类型零激活。PT91=TPA 持仓因子门接入（2026-11-29 用户裁定重构：TPA 由信号触发层改为独立门段，链序 FP 之后、缺省 skip 观察模式；policy 值域新增 tpaCheck:['active']，registry 全类型不加键=存量零行为零资源；判据〔类型命中条件〕不变）。PT90=T256 top2_extreme 退役（2026-11-29 用户裁定「撤吧」——T259d 预留修正后 top2 双窗全档净正，见 FP57 版本头）：factorCheckArmActivate 撤出 top2_extreme。判据〔类型命中条件〕不变。PT89=T259b steady 再激活空窗分界形状臂（2026-11-29 用户裁定「45s/75%/1.5× 这个我希望落为因子过滤门，不是落到因子表达式里头」——0xab53f52e 十七轴研究收官臂：前期上涨后停滞、后期微涨突破到买点〔腿内最大块间空窗≥45s ∧ 占腿≥75% ∧ 前段买额>1.5×后段〕；判据〔类型命中条件〕不变）：factorCheckArmActivate += gap_split_shape。仅 steady 激活，其它类型零激活。PT88=T259b steady 再激活拆单撑盘带臂（2026-11-29 用户裁定链：GMGN 捆绑研究第七线唯一跨窗存活信号「连续买入判捆绑」→扫描定位 w90×占比[15,30) 双窗一致净负 26 票 20 损 −0.399B——拆单撑盘形状「有机器式买盘无压倒主力」；<15 噪音/≥30 强庄吸筹正形状刻意不拦）：factorCheckArmActivate += split_buy_mid。判据（类型命中条件）不变。**终裁（同日用户「落这个门吧，只针对持续上涨趋势臂……检测上涨是不是来自单极，适合上涨趋势门，并不适合其它臂，例如做市商臂，拆分买入没有一点问题」）**：仅 steady 激活（C5a 防线锁），其它类型零激活。PT87=T258 买入涨幅域收窄 80→70（2026-11-29 用户裁定「切」）：steady 判据 curVs≤80 → ≤70——70-80 桶 53 票 66% 输面（35 损失 −0.594/18 赢 +0.742 其中 16 张 ≤0.066 碎肉+2 中赢 0x0fb1542a +0.253/0xec74ec6b +0.198），ROI 净 −0.148 知情牺牲、胜率 +；桶内 fire 键无差别（信息论边界）；腿条件同改保持判据对齐（T247 铁律）。（PT86 未使用——T258 重入场臂当日撤回：sinceEntryNetBuyRatio 为持仓期键首买恒 null，扫描被卖信号快照污染。）PT85=T256 steady 再激活参与结构三臂（2026-11-28 用户裁定「slope ≤ −0.05 跟 ratio ≤ −25 结合用如何？然后再加 bundle ≥ 70 以及 top2 ≥ 70 吧」）：factorCheckArmActivate += holder_trend_loss（斜率∧增长率双负=持有者流失，44 票/42 损失/2 赢碎肉）+ bundle_extreme（≥70%，19 票/18 损失）+ top2_extreme（≥70%，38 票/36 损失/2 赢 +0.077）。三臂同时进常规臂链（'all' 类型照拦——fire 点扫描 440 票全类型池）。PT84=T255 steady 再激活 fam_holding 臂（2026-11-28 用户裁定「把 fam_holding 加入到拦截吧，这个从道理上也说的通，先不用测试」）：steady factorCheckArmActivate += fam_holding_thin/fam_holding_dumping——漏面分析 A4 决策表唯一净正候选（损失 13 票 −0.576 vs 误伤 2 票 +0.287，87% 精度；fam_harvest 微负不加入）。语义=famous 在场但薄盘/砸落（自卖比<0.7 ∧（总买<3B ∨ chg30<−15%））的 steady 票几乎全是输家——famous 背书盘薄=纯跟风无资金承接。其余候选门（af/pvp/act 族/持筹）误伤面全大于省面（af_act_level 误伤 131 票 +6.4B vs 省 87 票 −3.0B），不激活。PT83=T254 activity_burst 豁免 act_low（2026-11-28 用户裁定「steady_trend_climb 被拦截没问题；但是 activity_burst，被活跃度臂拦这个就扯淡了，burst 豁免 act_low 门的，否则为啥是 burst」）：T244「按桶分别调门」第一步——activity_burst policy {} → {factorCheckArmExempt:['act_low'], actFront:'pass'}。根因=口径不同轴矛盾：类型判据用同一份 fire 因子表（FA burst 五键：95s 静默+16s 波 5 笔 0.428B→burst），而因子门活跃度臂/快照判序（CD422 5s 密集窗 sbw 口径）判 act=low/near_dead（案源 0xc4b0086f P1 09:59:38）——判断层已是权威分类，活跃度臂对 burst 类型是矛盾门；AF3 同撤（actFront:pass，类型自带活跃度语义）。配套修 filterArmsByClass：act 族 reason 同过差集（此前 actLevel 直出 reason 不经 _fx——差集对 act_low 无效）；撤除后链序让位 pvp（0xc4b0086f P1 将被 pvp_no_big_participation 接棒拦——像样买方缺席照拦）。其余臂（作弊类/塞单门）照拦。PT82=T253b 反作弊识别门激活（2026-11-28 用户裁定「落因子过滤门……反作弊识别类别……激活这个门控」）：steady policy 加 factorCheckArmActivate:['wash_wallet_cluster']——买笔占比>80 ∧ ≥0.02B 对倒钱包≥4 拒（机器对倒盘；案源作弊票 0x1361 81.6/wash4、0xe377 87.1/wash8 双命中，19 票栅格 −14.82%/省 0.563B/误伤 3 碎肉）；判据（类型命中条件）不变——门在因子过滤门层（FP49 新臂 wash_wallet_cluster），激活通道=policy 显式激活臂集（'all'/'cheatOnly' 拦截集零变化）；稳态其余 policy 键不动。PT81=T252 时间版集中度门（2026-11-28 用户裁定「选 tc≥85 吧，每次交易 2% 的折损，3% 的负收益的桶是要砍的」）：尾门 AND (riseConcentrationPct < 85 OR IS NULL)——tc≥85∧bc<60 互补区间 32 票 −3.08% 翻转点〔≥90 −5.68%〕；tc null=无当前上涨腿放行；与块版 T249 互补；判据与 p19 腿条件（v66 包）逐字一致维持 // PT80=T251b 纯 GMGN 门（2026-11-28 用户裁定「=100 纯 GMGN 的干掉」+「<20 先不动」）：尾门 AND (gmgnRouterBuySharePct < 100 OR IS NULL)——router 买入全走 GMGN=单一入口包场〔=100 桶 51 票零和烂票；80-100 最好桶=GMGN 主导是热度〕；null=无 router 买入放行；判据与 p19 腿条件（v65 包）逐字一致维持 // PT79=T251 深破发豁免臂（2026-11-28 用户裁定「深跌破发可以豁免」）：跟单簇门 OR launchMinVsFloorPct < -10〔ladder v29 深破发同线——经历深破发的重启位跟单簇不算挤爆〕；判据与 p19 腿条件（v64 包）逐字一致维持 // PT78=T251 famous 跟单簇门（2026-11-28 用户裁定「famousFollowSlotMaxWallets <= 8 可以落」）：尾门 AND famousFollowSlotMaxWallets <= 8——0xbee13de0 案「买入跟单太狠」〔slot 簇 9 钱包+sinceFamBigBuy 76.2s 恰出 60s 脉冲门窗〕；分布非单调〔5-6 档 +1.885 赢家聚集=跟单中等是好形状，线放 9 不可下探 7-8 档仍正〕；slot≥9 砍面 16 票 −0.126 误伤 3 小正票；黄金坑臂同线；判据与 p19 腿条件（v64 包）逐字一致维持 // PT77=T250 二修（2026-11-28 用户裁定「上端加 bc 联立：c5≥40 AND bc≥60 才砍，改一下吧，不用回测了」）：上端改 (c5<40 OR bc<60)——0x209ed159 误伤案〔+0.169 长腿均匀票 bc=27.26 被裸 c5≥40 误判暴拉〕；bc 联立只砍「块集中且暴拉」真尾端；下端 c5<0 不动；判据与 p19 腿条件（v63 包）逐字一致维持 // PT76=T250 块窗涨幅 c5 带门（2026-11-28 用户裁定「<0 按照我们理念应该砍……≥40 砍掉也没问题」）：尾门 AND (tradedBlkChg5Pct >= 0 AND tradedBlkChg5Pct < 40 OR tradedBlkChg5Pct IS NULL)——只放行 [0,40) 带〔<0=最近 5 个有交易块在跌 0x5287 案时间窗假阳纠偏；≥40=5 块内暴拉尾端 12 票 −0.189 正 1〕；IS NULL=块数<6 放行〔cnt<6 20 票 +0.382〕；c10/c20 不设门〔下端反向 c20<0 +0.980 深坑反弹买点、上端被 c5≥40 覆盖〕；判据与 p19 腿条件（v62 包）逐字一致维持 // PT75=T249 块版集中度门（2026-11-28 用户裁定「那就 bc ≥ 60 好了」）：尾门 AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL)——块版集中度=zigzag 腿段内单块涨幅/腿总涨幅〔有交易块口径；0x732b 案时间版 conc 80.1 虚高/块口径 16.05，0x71fe 案单块拉盘 bc=100〕；60-90 区 55 票 −0.618 内部 5 档非单调不可再拆，bc≥60 整段杀 76 票 −0.868 误伤 18 张小正票〔最大 +0.121〕；IS NULL 臂=无当前上涨腿〔范德彪/蝴蝶回调中形状〕放行由 T247/T248 门管；判据与 p19 腿条件（v61 包）逐字一致维持 // PT74=T248 steady 豁免臂加 surge 门槛（2026-11-28 用户裁定「落这个过滤试试」）：chg 全正豁免臂再 AND surgeStartSec>=15——「打断后承接」豁免只给已有 ≥15s 像样拉升段的票（范德彪 surge=35.2/蝴蝶 132.2 过；恶心票 0x9f196c surge=4.2 短脉冲起点拦——盘面=两个短上涨阶段中间下跌、无上涨趋势但判据全过，pnl −0.106）；判据与 p19 腿条件（v60 包）逐字一致维持 // PT73=T247 steady 判据对齐腿条件（2026-11-28 用户指令「点位类型判据要对齐信号触发的因子条件」+「其他的 point Type 判据也要做这个对齐」）：steady_trend_climb 类型判据从六键扩为 p19 腿条件逐字全文〔含 T247 趋势确认门 riseLegSec>=15 OR chg 全正豁免〕——类型命中 ⟺ 腿触发同刻同表，policy 全豁面不再宽于腿会买的形状〔六键判据下「不满足趋势条件」的票也能分类 steady 跳过全门链=全豁误授权〕；其余四专属类型核对已逐字一致零改动〔黄金坑/独舞/参与坑/做市〕、conviction/activity 三类型无专属腿无对齐对象 // PT72=T238 famous 参与坑十二修（2026-11-27 用户裁定「回退到 v332 版本的策略。然后整个这个 pointType 设置为不激活。原因很简单，这个臂的起源是那几个被操盘严重的票，但是其盘形并不常见，通用价值不太行，要召回它们损失票就会太多，先恢复到最好的策略版本吧但是设置为不激活，之后如果再有想法再试试」）：判据回退 PT70 十修版（chg3 短趋势门与 curVs 50 放宽全部撤销——v57 A/B 实证 Δ−1.48B：5 张庄操纵赢家〔ChillGuy/彪弟/躺赢/VETO/超智〕整个生涯无 tick 同时满足趋势翻正+价格域而永不触发，追高口径剩 36 票 5 正 31 负依然 −0.30B 不盈利）+ famous_participation_pit active:true→false（分类跳过+专属腿 P18 不组装，T236 slow_develop_early 同款机制；翻 true 时 bump）——类型经济性不成立：真实分布三窗盈利全靠庄操纵运气票，纪律化后不盈利 // PT71=T238 famous 参与坑十一修（2026-11-27 用户指令「把最近数秒的趋势一样也要改为向上，像 0x4754…7777 明显的下跌趋势票不能接」+「收益最大的几个票都是跌到底后反弹，而且快速拉盘不给低价时间，如果将趋势改为正，很多票会损失，就只能把价格要求放宽」）：短趋势门 `chg3Pct >= 0`（最近 3s 趋势向上硬门——明显下跌票等不到趋势翻正不买；跌到底反弹赢家 fire 后移至反弹中段=低价点位损失知情）+ 价格域放宽 curVs 上限 33.5→50（趋势确认买入点后移价格更高，原域拦死后移点位）；数据=12 正票 fire 点 chg3 全负（−0.76~−28.92，四大赢家全「跌到底瞬间反弹」）而 KI chg3=−32.9——严格正门+域放宽，效果由引擎 A/B 定 // PT70=T238 famous 参与坑十修（2026-11-27 用户指令「给这一个臂增加一下限制条件……至少买入点位，在临近购买点位的趋势，应该是上涨的，而不是下跌的，否则就会接刀太多」+「把所有的命中票，放到一个 case 集合里头，然后通过价格趋势做一下分析」）：两臂 AND 进判据——①反弹下界 max5sRisePct >= 39（与已有 ≤50 陡升门合成 [39,50] 带；三窗 79 命中票〔case 集合 famous参与坑三窗命中 46a11aef〕正票全部经历过 ≥40% 的 5s 暴拉段=famous 拉盘痕迹，9 张负票「没被拉起来」的死票被切 +0.354B 零误伤；正票 p25=51.1 距线 12pt；39=类整数线 40 偏移纪律）②趋势臂 (priceMa60SlopePct IS NULL OR priceMa60SlopePct >= 0)——60s 均线斜率非负=临近买点趋势上涨（T239 steady 腿同款键「价格均值回归线，线是否往上」；null=龄<60s 放行，保住小狗山 24s 案源；切 15 负 +0.326B，误伤猫头鹰 w1003 +0.024 知情接受——ma60 负但反弹成功的正票）——两臂合计切 20 负 +0.565B、误伤仅猫头鹰、边际 +0.541B；分窗 w1003 +0.22/w1019 +0.04/w1102 +0.04 全为正；先例教训=三候选门〔uniqueTraderCount≥12/recentBlockDropPct≥19.5/LongWin≤-5〕在 w1003 零误伤但 w1019 全翻车〔A 切 ChillGuy/B 切彪弟小狗山/C 切 4 大正票——LongWin 极负恰是 famous 快进快出本征〕，本修两键均慢变量〔60s 均线斜率累计/窗口最大拉升单调 max〕且跨三窗方向验证 // PT69=T240 做市类型十八修（2026-11-27 用户提案「GMGN 的钱包比例因子也可以试试，作为一个保护」）：gmgnProfiledBuyerPct≤80 散户包场保护臂（IS NULL 臂放行）——FA 新键=全史买家中 GMGN 画像库命中占比〔wallet=sender||trader；画像地址=gmgn_wallet_profiles 全量快照 config/rosters/gmgn-profiled-wallets.json，5271 址〕；扫描〔v315/v319 fire 点〕≥86% 的 4 张全负〔人生决策 86/抖音 90/WechatSI 95/JACKET 100〕、赢家天花板 SXSI 74、DYOR 全史 64.3 距线 15.7pt；v10 之上的边际≈+0.07〔抖音/JACKET 已被 curVs 切〕；买额口径否决〔SXSI 买额 90 会切头冠〕；⚠回测前视=画像库「现在」快照〔与各名单同款近似〕；引擎 A/B=bt-v322 检验中 // PT68=T240 做市类型十七修·v12 回滚（2026-11-27 bt-v321 A/B 否决：60 票/31.7%/+3.1714 vs v10 +3.6310 = 净 −0.4597——DYOR 又被切：引擎 fire 时刻 shortWin=51.07〔signal metadata trendFactors 实证〕vs 重放 23.98——净买环是到达序尾 20 笔快变量，同毫秒多笔 tick 时尾窗差 2 笔比率翻倍，fire 点重放无法对齐引擎真实 fire tick；慢变量键〔curVs 累计〕扫描可信、快变量键〔净买环〕不可信=结构性教训；回滚后条件=PT64 v10 形状 // PT67=T240 做市类型十六修（2026-11-27 用户裁定「好，落吧」）：shortWin≤40 单轴立法——「追高盘不接」（最近 20 笔净买 >40%=散户追高；赢家 fire 在砸盘尾段中位 −51.8 vs 输家 +29.9）；两窗交叉验证零误伤（v315 拒 9 正 0 +0.86 / v319 拒 8 正 0 +0.78）；DYOR 23.98 距线 16 点；引擎 A/B=bt-v321 检验中 // PT66=T240 做市类型十五修·v11 回滚（2026-11-27 bt-v320 A/B 否决：57 票/33.3%/+3.4859 vs v10 +3.6310 = 净 −0.145——DYOR 头号赢家 +0.962 fire 点 actNewTraders=14 差 1 钱包被 15 线切掉、坑底窗关闭永不再触发；面板 dump 过滤器漏 DYOR〔其信号 strategyName=undefined〕+v315「拒 26(正1)」未查身份两教训；shortWin≤40 轴两窗零误伤保留候选，actNewTraders 轴降线 ≤12 待重验；回滚后条件=PT64 v10 形状 // PT65=T240 做市类型十四修（2026-11-27 开放任务「因子过滤分析·胜率优先」）：actNewTraders ≥15 ∧ tradesNetBuyRatioShortWin ≤40——v319 面板分离度 top〔actNewTraders AUC 0.88 正 29/负 16；shortWin 倒置 正 −51.8/负 +29.9〕；两窗交叉验证〔v319 拒 11 正 0 胜率 55% PnL +1.037 / v315 拒 26 正 1 胜率 52% PnL +0.619〕；语义=死票不做（10s 无新钱包）＋追高不接（20 笔净买 >40%），做市坑正确入场=砸盘尾段 // PT64=T240 做市类型十三修（2026-11-27 用户提案「做市代币价格前期不会太低」）：curVs 下界 50——fire 点扫描正票 curVs 中位 102 vs 负票 58〔curVs<50 切 21 票=2 小正 +0.035 vs 19 负 −0.739，净 +0.70；头冠全安全 Faceless 59/DYOR 58/ZGIVE 121/oddspad 88/SXSI 172；出生价维度零分离否决〔bonding floor 恒定 4~7e-9，<5e-9 切 4 正 1.87〕；fire 绝对价 <8e-9 地板切 23 票净 −0.16 否决〕；语义=「离发行价太近的坑不做——做市商还没把价格做上去的坑是死坑」；推迟语义引擎 A/B=bt-v319 检验中 // PT63=T240 做市类型十二修·v9 回滚（2026-11-27 bt-v318 A/B 否决 chg3Pct≥-5 秒级暴跌地板：切 22 票含 7 正 −2.36〔oddspad +0.824/牛 +0.550/ZGIVE +0.507/BI +0.156/币安神学 +0.118/ERIKAZ +0.080〕vs 15 负只省 +0.90+换点 −0.09 = 净 −1.56——深坑票 chg3 回正时龄窗/节奏键已衰减永久错过，与 v8 龄界同构；fire 点扫描「切 18 票零正」被引擎打脸=扫描只看 fire 时刻不算推迟后窗口关闭；同轮用户提议「买入前 block 的涨跌」= recentBlockDropPct 地板扫描否决〔正票 rbd 中位 43.8 比负票 40.4 还深，任何线切 14~16/17 正——深坑入场天然在暴跌块里，与 PT58 rbd 否决同构，价格速度维度不可分〕；回滚后条件=PT57 v6 形状 // PT62=T240 做市类型十一修（2026-11-27 用户裁定「临近买入的数秒在暴跌，或者买入时在暴跌」）：chg3Pct≥-5 秒级暴跌地板——新键 3s 微观动量〔正票中位 +11.4 vs 负票 −3.0〕，重放扫描切 18 票零正〔蝴蝶飞轮 −46.8/躺赢 −41.7/淘宝 −38.1/抖音 −10.7 点名全切；GLEAF −3.0/SI −3.2 顽固残留=边界〕；保留 39 票含全部 17 赢家 PnL +4.68 // PT61=T240 做市类型十修·v8 回滚（2026-11-27 bt-v317 A/B 否决「好票不会买入不上」：龄下界 12 版 13 张 age<12 赢家仅 2 张再触发〔11 张秒级窗口永久错过〕，砍 27 负票省 +1.61 vs 赢家丢失 −3.44 = 净 −2.28；回滚后条件=PT57 v6 形状 // PT60=T240 做市类型九修（2026-11-27 用户裁定「回测一下年龄控制策略——好票不会买入不上，差票却大概率被砍掉」）：龄下界 3→12 推迟入场版——age<12 的 40 票〔13 正 27 负〕按「延迟非丢失」语义引擎重评，条件持续满足者 12s+ 再触发；fire 点扫描 vs 引擎 A/B 的差异即用户假设的检验 // PT59=T240 做市类型八修·v7 回滚（2026-11-27 bt-v316 A/B 否决：actTotalBnb 2→0.1——v7 推迟 6 票含 1 正+换点连锁净 −0.66〔+2.3086 vs v6 +2.9702〕，胜率微升不抵总额降；回滚后条件=PT57 v6 形状，v6 为当前最优 // PT58=T240 做市类型七修（2026-11-27 用户第二批 review 标签「临近买入大量空窗/做市形态丢失」Taigan 案）：actTotalBnb 基线 0.1→2（10s 窗买卖合计——做市形态在场下限；推迟 6 票 1 正〔Taigan 1.73/实用币 0.67 等〕，金狗票 act10 全部 ≥2.40 零误伤）；同批「买入点位暴跌」组〔近块跌幅 rbd 20~51〕与「过热」组〔athVs 273/340〕两线数据否决——rbd>20 切 42 票含 14 正〔深坑入场天然买在暴跌块里，与赢家同构〕、athVs≥250∧mcapFP<50 切面净 +1.22〔切掉反而丢利润〕；作弊票 指哪打哪式调研 单票留边界 // PT57=T240 做市类型六修（2026-11-27 用户裁定「再增加 1 分钟趋势，5 分钟趋势，需要全部为正，拒绝接刀」+「买入点位本身是个暴跌，这也不行」+「市值非常低的做市代币区间可以试着豁免，但中途接刀太危险」）：①chg5Pct≥-10 暴跌点位地板〔SI −11/STAND −19 案；推迟 26 票 3 正，保留 51 票 PnL +2.5072〕②chg60Pct≥0∧chg300Pct≥0 长窗趋势新键〔年轻票退化首可靠价=earlyReturn 口径；本窗口 3-60s 内恒正惰性=语义保险〕③crashSpeed/市值两线数据否决〔cs 地板切光深坑赢家——坑底天然砸速最高；市值 6~16 无分离度〕——GLEAF 类全键正暴跌反弹接刀留作已知边界〔止损 −0.12 封顶〕 // PT56=T240 做市类型五修（2026-11-27 用户裁定「B 吧」）：节奏键深坑冷却豁免臂——blockGapLe1Pct64≥85 ∨ (mcapFP≥50 ∧ blockGapLe1Pct64≥75)——DYOR 案（全局+金狗双料最大赢家 +1.12）：出坑再买再触发时刻所有趋势键全过、唯独节奏键衰减到 83~84（冷却段稀释 64-tick 环）差 1-2 点被 85 线卡死、v4 引擎零信号；深坑票的「深跌冷却再启动」形状冷却段天然稀释节奏（75 仍远高于对照 61.2），浅坑票保持严格节奏识别 // PT55=T240 做市类型四修（2026-11-27 用户裁定「跟『上涨趋势』pointType 一样，近买入点位需要是上涨趋势，否则接刀就会非常多；错过的好票实际只是推迟入场」+「15 秒趋势也加一个限制」+「10 秒趋势在坑里，可以等出坑再买」）：双轨 (mcapFP≥50∨chg30≥40) 替换为无条件 chg30Pct≥0+chg10Pct≥0——出坑再买模拟（v312 成交 129 票 fire 时 chg10<0 占 114）：推迟中位 10.8s/入场价代价中位 +1.4%/正票率 14.5→17.4%/大赢家几乎无损（DYOR 出坑 fwd 696 vs 原 721/超级汪汪队 379 vs 365）/错过 39% 多为继续阴跌接刀票；金狗兼容性=除 CZ 抢跑票外全过 // PT54=T240 做市类型三修（2026-11-27 用户 review 全局 fire 集后裁定「先修一波」）：条件 v3=①坑加深 mcapFP 30→40〔「价格再压」=更深坑，赢家 dd 中位 −45~−50〕②前期过热否决臂 (athVsLaunchPct<400 OR chg30Pct>20)〔标签 10/10「前期过热/涨太高」坐实；切 BTI/超智/Realcoin/JACKET/BDARK 5 负 2 正零右尾〕③深坑企稳/浅坑动量双轨 (mcapFP≥50 OR chg30≥40)〔防误切 DYOR/memeless 型深坑企稳赢家〕④earlyReturn≤30 辅助臂移除〔扫描零边际〕⑤**极端热帽 actTotalBnb30s≤40**〔2026-11-27 用户裁定「使用修改后的基于因子的活跃度检测部件跑一下」+「不仅仅看买入的 BNB，卖出的一样也要算进去」——T244 部件同款键〔买卖合计〕极端尾部：≥40 的 12 张票零正零右尾〔躺赢×3 最高 4128/大结果 2208/CROCS 1540〕，每秒口径 psTotal≤5 切同族 8 张零正〔2.56~23.5 空档线稳〕；⚠窗级 act 帽〔act30s≤6 等〕经数据否决=赢家 fire 更热，只有极端尾部是纯输家〕——fire 点粗估 PnL −8.83→+3.09〔保留 85 票 19 正 66 负〕；引擎 A/B=bt-v312 集合通道对拍 bt-v311 // PT53=T244 活跃度三类型（2026-11-26 用户指令「之前的 normal，改为因子实现后，需要拆分，活跃度高/中/burst 在当前需要对应 3 个 point Type，这样有利于分开进行优化」）：normal 前加 activity_high（临近 30s 成交额 ≥0.99 ∧ 近 10s 独立交易者 ≥4）/ activity_mid（≥0.49 ∧ ≥2）/ activity_burst（≥30s 静默后 ≤30s 内买入涌入 ≥0.29 BNB ∧ ≥3 笔 ∧ 卖 <0.049；原料=FA 新键 burstStallMs/burstWaveSec/burstWaveBuyBnb/burstWaveSellBnb/burstWaveBuyN，静默阈 30s 独立状态机）；三者 policy={} 同 normal=只拆分类零行为变化；normal 标签改「普通点位（低活跃 / 未进活跃度类型）」；线值=Jev 参考线直译（标定 1361 标签信号三类一致 ~61%，详见类型注释）。PT52=T239 四修回滚（2026-11-25 用户裁定「回滚吧」——chg30≤30+反磨顶门引擎对拍 bt-v281 v33 vs bt-v278 v30：246 票 +3.6771→191 票 +0.2913 = Δ −3.3859 否决；扫描预测 +0.70 失准的机制=门在腿条件上推迟触发点而非删除杀集——快涨期 chg30 恒 >30 的票唯一达标时刻其它键已出窗被永久错过〔SI +0.44/SIGIL +0.23/heyi.ai +0.22/AID +0.21 等合计 +2.7 被切〕+时序扰动新买 35 张负票 ≈−1.2；case 目标虽打中〔大小姐/老板发财/빵쏭 被切〕但代价不可接受；**教训：门效果预测必须引擎级 A/B，fire 点扫描只可粗筛**——PT47/PT48 的引擎 A/B 流程正确、PT49 扫描预测流程翻车） // PT51=T239 四修 G1 暴起门+G4b 反磨顶门（2026-11-25 用户裁定「好，那就这么搞吧」——纯数据优化收刀：chg30Pct≤30〔单变量扫线最优净 +0.262，防冷寂后单 slot 暴起——大小姐 31.4/Kedaengee 64.9 案源；5s 窗实测杀 SI 级大赢家不可用〕+(secSincePeak<15 OR mcapFromPeakPct>10)〔反贴峰久磨，合取净 +0.364——OAO/빵쏭/HSI6900 案源；深回调豁免臂保股城/彪弟〕；两刀杀集重叠小合计 +0.70；⚠案号说明：PT49/PT50 已被并行会话 T240 做市类型二修/三修占用，本条目四修编号顺延 PT51） // PT50=T240 做市类型翻 active:true（2026-11-25 用户裁定「翻 active:true 直接对拍」——bt-v263 实证 v2 识别层兑现：17 fire 含 6 张闪电票全在深砸谷内〔MINI CAO 20:54:54 谷底 curVs=114〕，全被 FP 门拦=全豁 policy 理由逐条实证；翻 true 后全豁实买，bt-v264 对拍 bt-v263 逐票看增量） // PT49=T240 做市类型二修（2026-11-25 用户裁定「使用 curVs，阈值可以调整，但 earlyReturn 的定价太依赖首次购买的额度，可以作为辅助」：价格域改 curVs≤200 主键+earlyReturn≤30 辅助臂——v1=120 实测 bt-v262 闪电票零 fire〔引擎口径坑谷+回测 debounce 200ms 网格双夹击下单 tick 通过窗撞不上〕，组合扫描 200/30 档召回 7 张闪电票且假阳性面 10 最小；案号订正 T237→T240〔T237 已被 Jev 因子化四题占用〕） // PT48=T237 新类型 market_maker_rhythm_pit（2026-11-25 用户提案「做市痕迹票：有庄在搞事，一般来讲会很强势」——金狗集合做市/操控 32 票实证：24 张闪电毕业票 flap 生命 9~72s〔graduation 事件实证〕，节奏三指标与对照干净分离〔tps 中位 2.47 vs 0.57/blkCov 81% vs 17%/gapLe1 95.1% vs 61.2%〕；识别键=tradesPerSecSinceLaunch+blockGapLe1Pct64〔T237 新 FA 键〕；入场价格用户裁定「那就取 120% 试试」〔curVs≤120，坑=拉盘中途深砸 mcapFromPeakPct≥30〕；龄窗 3-60s〔超快票 live 物理接不住，用户裁定「可以不跟」〕；active:false 迭代期，bt 对拍后翻 true 时 bump） // PT47=T239 二修 act30s 上限 3.9→1.9（2026-11-25 用户裁定「砍吧」——24h 全局窗口 bt-v269 档层实证：act30s [2,3.9) 档 23 票合计 −0.721/正票率仅 17.4%（高流量=出货段形状，fire 后多断流被 stallClose 清仓）；用户逐票翻信号页后裁；线取 1.9 非 2.0=类整数线纪律〔0.2→0.19 同族〕，[1.9,2) 实测仅 2 票均非赢家零成本；代价=切 [2,3.9) 档 4 个正票〔케로로 +0.016/코하쿠 +0.055/放屁车 +0.070/진로 두꺼비 +0.165〕知情接受） // PT46=T238 famous_participation_pit 九修：破发豁免臂（2026-11-25 用户裁定「破发豁免吧」）：斜率门加 OR launchMinVsFloorPct < 5——binance 案〔触发@40s 评估时历史最低 vs 地板=+4.22 尚未破发〔键值正确——77s 才砸到 −7.2% 真破发，在触发点之后〕；线 <5=近破发线恰好兜住 40s 点；代价=奶龙中央大学 0 也放行〔漏 1 张 −17% 负票，净账仍正〕；币安之夜 6.95/Fora 8.24/开源圣人 17.45 在首点位仍拦〔其更晚深砸真破发后经本臂换点位重触发〕〕；⚠过程修正：首轮误诊「BNB 域汇率抹平破发」不成立——键无失真，40s 的 +4.22 是时间线真相〔破发在触发后〕 // PT45=T238 famous_participation_pit 八修：陡升+famous 主导豁免组合（2026-11-25 用户裁定「只控拉升斜率」+「可以，就这么落」）：新键 max5sRisePct（5s 窗历史最大涨幅单调 max）+famousEarlyBuySharePct（前 10s famous 买占比）——条件加 (max5sRisePct <= 50 OR famousEarlyBuySharePct >= 30)：开源圣人案 2s +74% 垂直拉∧famous 仅占 30%→拦；来财案 2s +109% 更陡但 famous 占 66%=famous 承认的拉升→放（纯斜率线会先误伤案源——「谁在拉」是真分界）；小狗山 15s +52% 渐进不触发 ✓；Fora/币安之夜 斜率缓不触发（其做市/阴跌判据仍暂缓） // PT44=T238 famous_participation_pit 七修：龄上界 900→300 + 买量下界 buyVolumeBnb≥3（2026-11-25 用户裁定双线「可以」）：①龄上界 300——「famous/聪明钱承认的票回调低点入场，不是吃最后的尾气」（用户原话），24h 扫描 11 票触发分布 24~802s，远尾 KOK 377s〔fwd −6%〕/코하쿠 802s〔fwd −19%〕两负票被砍零误伤，金狗 5 票全 ≤101s 不受影响；②buyVolumeBnb≥3——「没有多少交易量的形态也要拒绝掉」（PinkCare 案：触发@28s buyVol=2.42/trades=19 死盘形状，案源最低小狗山 4.26，2.42~4.26 空档 1.8B 线干净）；⚠快速到峰卸货判据（Fora 案：34s 内 143 行/51 块/ath 182 早期到峰+回撤 54.6%）**暂缓**——用户观察「小狗山 24s 触发 ath 72.6 也是早期快速小峰，到峰速度阈值不好定」，待宽度控制议题一并设计 // PT43=T238 famous_participation_pit 六修：N=2 时 smart 参与众豁免（2026-11-25 用户裁定「N 为 2 的话，看看聪明钱的购买数量，如果超过 2，也可以豁免」）：新键 smartLifetimeBuyN（smart 名单全史参与钱包数，同 famousLifetimeBuyN 口径）——N 必要条件改 (famousLifetimeBuyN>=3 OR (famousLifetimeBuyN==2 AND smartLifetimeBuyN>=3))；小狗山案 24s 时 famous N=2 但 smart 3 钱包已参与（15s 0x1c2b/0x2993/0x8866）→ 解锁；famous=1 不豁免（用户未裁定） // PT42=T238 famous_participation_pit 五修：famous 参与钱包数下界 N≥3 必要条件（2026-11-25 用户纠正「为什么没有限制 famous 的参与者数量？我应该是要求至少为 3 个」——PT37 初版设计遗漏：只放了金额线 0.5B〔沿用 T234 BuyBnb 线〕，N 线仅 PT39 豁免臂〔N≥5〕无下界门槛，T234 conviction 的 N≥3 同款线未移植）：famousLifetimeBuyN>=3 加为必要条件——24h 扫描 74 命中票 N 分布 46/24/3/1，N≥3 收窄到 4 票〔彪弟 N=5 +9.23/binance N=3 +0.555/2 负〕；代价=bibi N=1 右尾票〔f600 +3.84〕被砍+小狗山召回点 24s→31s〔N=2→3，31s 锚 tick 买入仍召回〕+changpengzhao/Pepina 等 N=1/2 右尾被砍——知情接受；5 票专题来财/彪弟/ChillGuy N 均 ≥3 不受影响 // PT41=T239 新类型 steady_trend_climb（2026-11-25 用户提案「金狗『上涨趋势形成后一直拉盘』『散户慢速拉升盘』两分类单独成立一个 pointType」+四项裁定：①价格域最多接受 +80%「先看召回」②斜率带 5~60+act30s≤3.9 双管③policy 先全豁再收紧④前期暴拉断点先跑分布——分布实证无分离度刻意不加；新键 priceMa60SlopePct=MA60 均线 60s 地平线涨跌 %，用户方法「均值回归线往上，拒绝太陡峭也拒绝太平」；182 校准 48 目标票召回 14〔80 档窗口 95% 30min 内翻倍、反例渗透 1/17〕；详见类型注释与交易台账 T239） // PT40=ath 150→200 + 龄下界 30→20（2026-11-25 用户裁定双线放宽）：①ath 线（T234 用户裁 150「保守一点」）抬回 200——ChillGuy 案 190.65 深坑回撤到 +19.9% 价格到位但被 150 拦（用户判据「最高点并不算高；刚放出来暴涨到很高点位才危险」——190 vs 小狗山 580/超汪汪队 357 的分界，200 抬线解锁 ChillGuy 且两票仍拦）；用户预告「涨太高就有死盘，之后还要加宽度控制」留档；②龄下界 30→20——小狗山案 24s 点全过只挂龄（famous 参与 0.554B 已达标+锚 15s 买 0.277B 买盘在场，30s 等待纯误伤；24s 买入后 ath 580=+680%）；15s 抢速门基线不碰（T135 age<15 bot 抢速盘） // PT39=famous 参与众豁免锚买盘门（2026-11-25 用户裁定「豁免 famous 特别多的（5 个或以上）」+「可能过拟合，如果之后发现问题再回退」——知情接受）：新键 famousLifetimeBuyN（famous 全史参与钱包数）≥5 时锚买盘门豁免（famous 众多=最强买盘确认，比等一笔 0.03B 买单强；彪弟案 6 F 钱包快进快出+86s 死寂点锚前 15s 无买=锚门挡死，但 famous 众背书下死寂点是拉盘方起点非死盘）；豁免臂只开锚门（ath 150 线/域/龄等照判） // PT38=famous_departure_pit 二修改名 famous_participation_pit + 删离场门（2026-11-25 用户裁定「那就不要要求非要完全离场。其实如果价格降低到位了，没有离场有什么关系？famous 持有并不是坏事」）：famousCopyWalletCircPct<=1 离场门整段删除——famous 在场持有=背书而非风险（JG-43 补的否证面是「famous 在场作为活跃度豁免的宽口径」，本类型窄口径=参与痕迹+坑位域+反弹确认三锚，坑位域已挡追高）；id 改名审计维度 bump（PT14 先例）；famousLifetimeBuyBnb>=0.5 自身即防「从未参与」票（0 恒 false），离场门删除后联立必要性消失语义安全 // PT37=famous_departure_pit 新类型（2026-11-25 用户裁定「增加这个新的 pointType」——金狗集合 JG 专题：5 票「希望进 famous 坑臂」召回研究归因=现有 famous 两键（净持仓在场/高位重参与）都抓不住「famous 低价参与后离场的坑」形状，新增 famousLifetimeBuyBnb 参与痕迹键；形状三锚=参与痕迹（famous 全史累计买 ≥0.5B）+已离场（famousCopyWalletCircPct ≤1 与上式联立）+坑位域（curVs 双尺/athVsFloor ≤150/mcapFromPeak ≤62）+反弹确认（锚买盘门）；案源=来财 0xc84a…7777 30s 时刻〔famous 3 钱包 1s 买 2.4B 后 4~16s 卖光、curVs=23.07、athVsFloor=148.79 贴 150 线 1.2 点、锚买盘=1，锚后 60s +103%/600s +1200%〕；专属触发腿 priority 18（p16/p17 自触发同款）——ladder 主流腿挂开盘簇门（首波 11 钱包+waves 3）30s 窗口零触发，无腿则类型空转；5 票其余 4 票（彪弟/ChillGuy/超汪汪队/小狗山）形状不符或域外刻意不召回（T210「不求召回」同款定位）；policy 全豁+stuffingOnly（用户裁定 T234 定稿同款——开场 famous 大买大卖形状 act 族必误伤，低活跃风险由三锚兜底） // PT36=类型 active 激活参数（2026-11-25 用户裁定「给 pointType 增加一个是否激活的参数，像这个还在迭代中的，激活为否，不生效」）：每类型带 active 字段，classifyPointType 跳过 active:false 类型（不命中/无 policy/无留痕），assertPointTypesValid 校验 active 必填；slow_develop_early 置 active:false——2026-11-24 OOS 裁定「这一个臂只能处于非激活状态」的延续（触发臂零引用之外，豁免层同样停用；bt-v258 24h 窗实证 37/692 信号〔5.3%，与 OOS 覆盖面同数字〕被三刀形状全豁执行，긴와 0x6862 P1·首买案）；重做三刀〔流量上界〕翻 true 时再 bump // PT35=T236 二修（2026-11-24 用户裁定「holder_quiet_unload 判它大户静默卸货、tail_no_buyer 肯定都是要豁免的，因为这是低速慢热票，其它不合理阻挡的因子门也请先豁免；cheat Jev 检测跟活跃度高的票一样，也是豁免」）：slow_develop_early policy 改全豁+塞单门 {factorCheckArms:'skip', actFront:'pass', cheatCheck:'skip', buyPoint:'stuffingOnly'}（T234 famous_conviction_pit 定稿同款——三刀形状=已验证好票背书：FP 整门直通〔慢速低活跃与 act 族/尾段/卸货臂结构性冲突，逐臂差集会漏〕/cheat 16 题跳过〔一姐案 cheat A_strong coordinated_sell_back+slow_grind_pump 双 strong 即本类型形状本征——引擎拉黑短路在门链外层保留〕/BP 只评塞单门〔BP 活跃度门对 low 形状必拦=放行链必须连坐，塞单门 BP67 明裁机械防线零成本兜底〕） // PT34=T236 新类型 slow_develop_early（2026-11-24 用户提案「前期币没涨过，慢速的相对大额交易」三刀：athVsLaunchPct<60 ∧ sinceLaunchTrades≤40 ∧ bundledAvgTradeBnb300∈[0.13,0.2)——案源 一姐 0xfc23…7777 flap 前期 avgTrade 0.189/26 笔/athVs 39.9 锚后 +499% 毕业；bt-v252 死 cheat A_strong、bt-v254 死 AF1 act=low；两窗+金狗扫描 A 面 84 票基线 中位ATH 4%/≥50% 14% → 三刀全过 22 票 中位 41%/36%〔0.15 下沿误杀 0x5731 +1016/0xbd48 +614、0.2 上沿切 0xf057 +419 留待观察；线值以 A/B 对拍校准〕；policy actFront:'pass' 只豁 AF1——慢速低活跃是形状本征非风险，cheat/BP 照走〔一姐类 A_strong 强庄签名仍拦=知情边界〕） // PT33=T234 九修：athVsFloorPct 线 200→150（用户裁定「保守一点吧」——永生 0x9f70 案：fire 时峰值=配置价 2.86 倍〔+186.15%〕未过 200 线买入后亏 −0.063，用户质疑「过了 2 倍了吧」；线 150=2.5 倍语义：w1003 切 CZCOIN +0.149/与我相关 +0.010 两赢家+永生/梅姿/MEMEROOM/人生决策/JARVIS 等亏票 −0.237 → 9 票 +0.486 vs 200 线 21 票 +0.373；金狗双案源 137.6/114.8 均在 150 内不受影响） // PT32=T234 八修：athVsFloorPct 线 140→200（用户裁定链：小赵=作弊票切掉没问题〔已由龄门 1605s>900 切〕；地板口径 20 票换算=10 票超 140 含 3 赢家〔CZCOIN 198.6/BIGNANCE 140.9/小赵 144.8〕→线 200 保全部赢家、只切加密英雄 235.4〔−0.032 亏票〕；与龄门合算=13 票 +0.606） // PT31=T234 七修：condition 加 tokenAgeSec ≤900 龄上界（2026-11-24 用户裁定「这个策略希望的是 famous 认同明确、流动性潜力没有释放的时候低价入场，肯定偏前期而不是后期」——15 分钟内；w1003 20 票龄分布：≤200s 13 票含全部大赢家〔0x28ea 66s/0x2ee9 72s/CZCOIN 115s/BIGNANCE 74s〕、891~1605s 3 票、3550~4269s 2 票、101832s 福 28h 老票；900s 切 6 票净 +0.012〔代价=切小赵 +0.033〕；金狗双案源均在 900 内不受影响） // PT30=T234 六修：ath 上限换地板口径键 athVsFloorPct（用户裁定「athVsLaunchPct 的相对价格应该跟 currentVsLaunchPct 保持一致，否则首买入价太高就会允许太高的买入点位——或者换个因子」→ 换新键：分母=与 currentVsLaunchPct 逐字同源 T139 地板，首买价太高时如实放大涨幅〔0x28ea 132.09→137.6、0x2ee9 113.92→114.8 均仍 ≤140〕；T213 athVsLaunchPct 首可靠价锚不动〔golden pit 已锁口径〕） // PT29=T234 定稿：policy buyPoint 'skip'→'stuffingOnly'（用户裁定「全豁+stuffingOnly」——塞单门 BP67 明裁机械防线零成本加回，0x28ea 塞单锚 3<8 零影响） // PT28=T234 五修：ath 上限 130→140（0x28ea 贴线误伤案：fire 时 ath=132.09——10× 金狗被 130 帽切出类型〔pt=normal 死 FP〕，2.09 点贴线正是「金额阈值不用类整数线」纪律形状；w1003 分布 130~140 区间空档〔128.36 下一位 141.37〕→抬线零新增死票、唯一新增=0x28ea） // PT27=T234 四修：policy 全豁观察版（2026-11-24 用户裁定「让这一个 pointType 豁免触发后后续的门控，然后回测观察，有一些门可能还是加回来好」：factorCheckArms:'skip'/actFront:'pass'/cheatCheck:'skip'/buyPoint:'skip'——FP 整门直通+cheat 16 题跳过〔引擎拉黑短路在门链外层保留〕+BP 整门直通；观察期形状，结束后按裁定加回或回滚） // PT26=T234 三修：①condition 加 athVsLaunchPct ≤130（2026-11-24 用户裁定「限制代币历史上涨的最大幅度——上涨幅度很大的票流动性已彻底释放、生命周期走完，期望的是小热一把后砸出来的坑」：w1003 全窗 31 类型成交票 fire 时 ath 分布=≥141 死区 16 票 −0.334〔212/190/185/177/169/167/164/163/158/153/151/149/144/141 全亏或碎亏〕vs 赢家聚集带 ≤125〔CZCOIN 122.04/躺赢人生 113.92/小赵 121.5〕；线 130=赢家留 8 点安全距、只多放 FFR/福 −0.014；0x28ea 案 fire 时 ath ~+30 不受影响）②FA 臂 A 剔除臭名昭著钱包（用户裁定「臭名昭著钱包就不算在 famous 命中数量中」：notorious 高位买不构成好票背书——a83b 案；w1003 9 票含 notorious 贡献、剔除后 8 票 N<3 失去匹配免损 +0.165、赢家与我相关 N=5→3 仍过零受损） // PT25=T234 二修：policy cheatCheck g23NoE→g23NoSlowGrind（bt-v241 实证：0x2ee9/0x28ea 两票全被 slowGrindPump=3 唯一 strong 进 A 主判拒 grade=cheat——famous 带量入场形状天然触发 slowGrindPump，黄金坑 g23NoSlowGrind 差集案源 0xa04ee1 同款形状；g23NoSlowGrind=A 主判排 slowGrindPump+去 E 通道两件套正合本类型，差集选型错误修正） // PT24=T234 famous_conviction_pit 新类型（2026-11-24 用户提案「famous/聪明钱强认同健康盘深坑」+裁定：臂 A famous∪smart 高位重参与〔买时 curVs≥+40%、单笔≥0.02B、累计≥0.5B、≥3 钱包〕+深回撤低位坑〔域保留：不开更高 curVs 阈、亏损有限〕+反弹确认+同块跟单≤8 宽松形状门；policy 全套豁免：FP cheatOnly+arb_bot_holdings 豁免〔0x2ee9 死因臂〕/AF1 pass/cheat g23NoE/BP stuffingOnly；案源=躺赢人生 0x2ee9…7777 两信号死 AF1 act_front_low+T198b，锚后 6.9×；四窗探针：域内池臂 A n=333 ge2x 6.9% vs 基线 4.8%、end60mean 1.040 vs 0.995；JG-40「买过」口径否证面由坑底+反弹确认+低位域三锚兜底；域外高 curVs 形状刻意不做〔用户裁定〕） // PT23=T232 补 3 差额键换买侧口径（2026-11-24 用户裁定「是不是区分一下买卖行为」：fire 前 (15,60]/(60,90] 段只计**买入**——MOYNOK 带 0.1022 全为上一波离场卖=坑位回撤本身不该拦，0x4509 带卖 0.25 同族；买侧两案源都=0 零影响；线 0.15/0.12 避开 0.1 类整数） // PT22=T232 补 2 90Ex60 0.1→0.12（bt-v239 回测误伤 MOYNOK 0xc66b：fire 前 60~90s 带 0.1022 全为上一波离场卖单〔rel −71/−69/−67s 三笔 0.0955/0.0051/0.0015〕非热度——黄金坑形状允许的回撤卖压被差额线误拦，−0.4521；0.12 留 17% 余量，仍拦真热形状） // PT21=T232 冷窗 15s 线 0.31→0.4（2026-11-24 用户裁定放宽：0x4509…7777 fire 时刻 15:02:26.2 act15s=0.349 差 0.039——debounce fire +200ms 把 15:02:21 双胞胎离场卖 0.2506 与回场买 0.0988 同窗计入，「由冷转热第一笔买入」本身 0.0988 被离场卖污染；PT10「大于 0.31 再砍」复议兑现；嵌套约束 15s≤30s 在 0.4/0.4 处仍成立）+ 差额上界两线（2026-11-24 用户裁定「act15s 比较大的时候 60s 跟 15s 的差额要控制」→ 60Ex15≤0.15；「应该是还有个 90s」→ 新键 90Ex60≤0.1——火起前一分半都基本冷；MOYNOK 60Ex15=0.108/90Ex60=0、0x4509 两差额=0 零误伤） // PT20=T231 龄上界撤除（2026-11-24 用户裁定「年龄没必要要求小于 900——这个模式空窗期时间长一些根本没关系」：0x4509…7777 案 12 分 10 秒断流把 famous 双胞胎回场推到 910s——窗口关闭后 10 秒错过的黄金坑形状；剩余龄约束=买量带 [4,15B] 事实封顶；同轮 FA 侧 bigBuyerCohortMinBnb 0.2→0.19 类整数线 GAS 裁定） // PT19=T225 五修：condition 加 quietSurgeSellBnb≤0.05（ZEC 0x5bd4…7777 案用户裁定「同一个 slot 上绑着卖出（对倒交易）这种形态应该被拦截」——fire@135s 同秒买 0.604∧卖 0.5084 绑定）+factorCheckArmExempt 加 oversell_residual（用户裁定「也要豁免（不豁免不合理）」） // PT18=T225 三修：condition 加 quietExitOthersBuyBnb≤0.3（用户指令「记录大户之外的总买入不能超过一个线」——湖南 0.597 闪进闪出团伙案；8 票引擎口径：毕业票 max 0.267/湖南 0.597，区间内任意线干净分）+policy factorCheckArmExempt=['fam_holding_thin']（개구리씨 毕业票被 FP3 拦 ×4 案，用户裁定豁免） // PT17=T225 独舞 policy 补 cheatCheck:'g23NoE'（E 通道差集规则集——用户裁定「这一个 pointType 豁免 act=low∧sbw=none」覆盖 AF1 与 cheat E 两道同源拒；不借 T205 全局灰度） // PT16=T225 独舞尾窗口径换 actTotalBnb60Ex15≤0.05（用户裁定 2026-11-23「一分钟活跃度等于 15 秒活跃度」——固定 180s 尾窗对短周期票〔개구리씨 0.1175〕把开盘老买入盖成跟进假阳性；8 票验证 LAB/개구리씨=0、ZEC 1.37 被切、湖南/Willow 等 5 死盘临门段亦 0=死透非胜负手由门链接力筛） // PT15=T225 新类型 strongbacker_solo_dance（用户裁定 2026-11-23「这一个 pointType 豁免 act=low∧sbw=none」）：独舞形态八键（出口快照四键+四件套）+policy={actFront:'pass'} 只豁 AF1（cheat/BP 照走）——bt-v217 实证 LAB 腿触发+FP 过后唯一卡点=AF1 reject_low（T210 stall_restart 同款结构性冲突：死而复生形状锚前窗天然低活跃） // PT14=T224 类型 id 改名（用户裁定「retail_golden_pit 这个名字太泛了」）：retail_golden_pit → famous_holder_cold_pit（label 六要素的 id 化：famous 入场背书+大户在场+冷寂考验+低价坑；「有买入」=机制、「二波潜力」=目标不入 id）——policy/condition 零变化，id 为审计维度 bump // PT13=T223 补 4 curVs 硬上限 33.5（用户裁定 2026-11-23「无论 earlyReturn 多少，curVs 最高 33.5」：挡 0x2c3fdb 94.12/0x94c3cd 38.11 极端背离票——首价尺低但地板尺已拉到天；MOYNOK 30.13 留 3.4 余量，v214 触发面其余全 ≤29.4 零误伤） // PT12=T223 补 3 价格域双尺 OR 线值修正（用户裁定 2026-11-23「那就 earlyReturn < 15」：v16 线 5 实测差 3.2 点——MOYNOK 波首笔引擎真值 earlyReturn=+8.2%〔flap 非 BNB quote 盘换算后口径，−0.9 系我方 quote 域价直除错算〕、地板尺 30.13，两尺背离 22 点；由冷转热第一笔像样买盘不该被地板尺拦） // PT11=T223 补 2 价格域双尺 OR（用户裁定 2026-11-23「给 currentVsLaunchPct 条件增加一个或，如果 earlyReturn 小于 5% 也可以」：地板尺 ≤28.5 ∨ 首价尺 <5——MOYNOK 波首笔案首版线值） // PT10=T223 补 冷窗线放宽（用户裁定 2026-11-23「15 秒窗大于 0.31 再砍好了——由冷转热的第一笔买入可能比较大，如果大的话反而好」+「30 秒窗也得稍微变大一点」：15s 0.12→0.31 / 30s 0.25→0.4——MOYNOK 波首笔 0.13 近失案；嵌套约束 15s≤30s 窗值恒成立故 30s 必须同抬且留余量；60s 0.5/90s 1.0 不动） // PT9=T223 锚点买盘存在门（用户提案「买入点是个买入 或 15s 内有 ≥0.03B 买→死寂不回弹概率大降」+「所有后面要上涨的币都需要有买入」——死寂点不买、等第一笔像样买盘落地〔被挡票更晚点位重 fire=反弹确认等价形式〕；线值用户裁 2026-11-23） // PT8=T222 臭名昭著钱包门 notoriousWalletCircPct≤30（用户点名 bf00 大割「真的用户看到就想躲」；线值用户裁定 2026-11-23：拦 0x37d131 38.9/0xfc305b 43.2/0xcc6b2e 50.3 垄断档，MOYNOK 18.7 距线 11 点安全）+T221 跟单键改全生命周期单调 max 语义（0x2a05 簇 t+23s/fire t+411s 读环剪掉案；≤8 线值不变） // PT7=90s 冷窗 ≤1.0（用户裁定 2026-11-23「是否 1.5 分钟好一些」→选 ≤1.0——0x53691a 盘子刚冷一分钟不够，冷窗扩到 90s 线放宽到 1.0 避过杀正票）+ famous 跟单拥挤门 ≤8（用户裁定「跟单算 famous 买入后 1-2 个 slot」——0x2a05 同块 16 钱包挤爆案，MOYNOK 买点前 4/金鲨号 0 分界） // PT6=v11 冷窗线值收紧（15s≤0.12/30s≤0.25/60s≤0.5——用户裁定「15 秒没有什么特殊的，1 分钟内都要低」；杀 0xa04ee1 类退潮热买） // PT4=v8 裁定 arb_bot_holdings 臂豁免真正落地（PT3 时期该豁免只存在于 commit 信息未写入文件——bt-v202 0xd64e 仍被拦实锤；教训二连：线值改动必须写完跑测试断言全 policy）；PT3=龄 160-900/famous 帽撤除

/**
 * 活跃度线值——单一真相源（T272 起）：高 / 中活跃度判据与低活跃度判据（=中活跃度线的未达线两臂）
 * 都由这一组线值生成。此前 0.49 / 2 在 mid 判据与 low 判据里各写一遍——改 mid 线而漏改 low，
 * 会出现「既不达中线、也不算低活跃」的缝（票静默落兜底）。线值来源见类型注释（Jev 参考线直译）。
 */
const ACTIVITY_LINES = { midBnb: 0.49, midTraders: 2 };
/** burst 五键线值——单一真相源（T272 起）：activity_burst 判据与 activity_low 的「显式排除 burst」补集臂共用 */
const BURST_LINES = [
    { key: 'burstStallMs', op: '>=', line: 30000 },     // 之前完全静默 ≥30s
    { key: 'burstWaveSec', op: '<=', line: 30 },        // 波长 ≤30s
    { key: 'burstWaveBuyBnb', op: '>=', line: 0.29 },   // 波内买 ≥0.29 BNB
    { key: 'burstWaveBuyN', op: '>=', line: 3 },        // 波内买 ≥3 笔
    { key: 'burstWaveSellBnb', op: '<', line: 0.049 },  // 波内卖 <0.049 BNB（纯买涌入）
];
/**
 * 「非 burst」补集（五子句逐条取补 + IS NULL 臂，OR）：NOT (A∧…∧E) = ¬A∨…∨¬E。
 * 求值器不支持 NOT、空值比较恒 false（ConditionEvaluator._evaluateComparison）——某键缺席时 burst
 * 判据对该子句求值为 false（= 不是 burst），补集须由 IS NULL 臂给出 true；漏写 IS NULL 臂 =
 * 该键 null 的票永远进不了 activity_low（T271 断流卖腿补集同款教训）。
 */
const NOT_BURST_CONDITION = BURST_LINES.map((l) => {
    const neg = { '>=': '<', '<=': '>', '<': '>=', '>': '<=' }[l.op];
    return `${l.key} ${neg} ${l.line} OR ${l.key} IS NULL`;
}).join(' OR ');

/**
 * 持续上涨形状的判据与 policy——单一真相源（T305 起，此前内联在 steady_trend_climb 条目里）：
 *   steady_trend_climb（持续上涨币）与它的子集类型 smart_money_trend_climb（聪明钱买过，排 steady 前
 *   优先认领）共用。判据文本逐字=主包 P19 腿 condition（T247「点位类型判据要对齐信号触发的因子条件」）——
 *   改这里须同步主包 P19 腿与 docs/当前最优买卖策略.md；弱庄条目另有一份全文副本（由
 *   单测锁「弱庄=steady 全文∧三键」）。policy 的显式激活臂清单在本文件只出现这一次（弱庄条目自带一份）——
 *   各臂单测按「臂码恰出现 2 次」锁源码；以后给持续上涨加显式激活臂：本清单 + 弱庄条目各加一行。
 *   ★T313 续二十五起：**仅持续上涨一个类型激活**的臂放进模块级 STEADY_ONLY_ARM_ACTIVATE（只追加在本清单末位、臂码恰出现 1 次）——
 *   聪明钱子集类型展开本清单时剔除它、弱庄条目不带；从此聪明钱 ≡ 弱庄 = 家族公共清单，持续上涨 = 家族公共清单 + 仅持续上涨清单。
 */
const STEADY_TREND_CLIMB_CONDITION = 'tokenAgeSec >= 60 '
    + 'AND currentVsLaunchPct >= 40 AND currentVsLaunchPct <= 60 '
    + 'AND priceMa60SlopePct >= 5 AND priceMa60SlopePct <= 60 '
    + 'AND actTotalBnb30s <= 1.9 '
    + 'AND athVsFloorPct < 150 '
    + 'AND actTotalBnb >= 0.1 AND tokenAgeSec >= 15 '
    + 'AND chg10Pct >= 0 AND chg30Pct >= 0 AND anchorTickIsBuy == 1 '
    + 'AND (mcapFromPeakPct <= 30 OR launchMinVsFloorPct < 0) '
    + 'AND (lifetimeBuyVolumeBnb <= 12 OR launchMinVsFloorPct < 0) '
    + 'AND (sinceLastFamousBigBuySec > 60 OR sinceLastFamousBigBuySec IS NULL) '
    + 'AND (quietSpanMs >= 120000 OR actTotalBnb300s >= 0.5) '
    + 'AND (tokenAgeSec <= 1200 OR quietSpanMs < 300000 OR maxBlockBuyCircPct < 20) '
    + 'AND (tradesRouterPct < 90 OR chg10Pct >= 3 OR chg30Pct >= 3) '
    + 'AND freshWalletHoldPct < 80 '
    + 'AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) '
    + 'AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) '
    + 'AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) '
    + 'AND (famousFollowSlotMaxWallets <= 8 OR launchMinVsFloorPct < -10) '
    + 'AND (gmgnRouterBuySharePct < 100 OR gmgnRouterBuySharePct IS NULL) '
    + 'AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL)';

// T313 续二十五（2026-12-11 用户「“actTradersPerBnb <= 6.74” 可以先落一个门」；此前用户问「类型是不是要局限在 持续上涨 这一类上更合适？」——
//   按类型拆：密度低命中 持续上涨 34 回合 32.4% / −6.3%、聪明钱 8 回合 25.0% / −4.3%（两窗方向不一）、疑似弱庄 3 回合全盈 +9.3%；
//   机制：弱庄类型的定义（发行以来无回调 ∧ 累计买入不足 1.49 B ∧ 块集中度低）本身就是「小量、少数人慢拉」，大单 / 低密度是它的
//   本征不是坏信号）：**仅持续上涨一个类型激活**的显式激活臂。聪明钱子集类型展开持续上涨清单时剔除、弱庄条目不带。
//   以后再有「只落在持续上涨、不进子集类型和弱庄」的臂，追加在这里。
//   PT152（2026-12-12 w3 样本外验证后用户裁定「steady_low_density/steady_big_order 那就先回退（不激活）」）：
//   steady_low_density 在 w2（−0.0429 B）与 w3 样本外（独拦 4 票 3 盈 1 亏原盈 +0.2149 B）连续两窗净负，置空休眠（因子门 FP80 代码留存）。
// T339（2026-12-16）：market_newborn_hot 仅持续上涨激活（用户指出分析对象是 steady_trend_climb 臂；三家族同开 A/B 净额 −0.3289 B，smart/weak 子集被拦正 PnL）
const STEADY_ONLY_ARM_ACTIVATE = ['market_newborn_hot'];

const STEADY_TREND_CLIMB_POLICY = {
  factorCheckArms: 'skip',
  // T253b（2026-11-28 用户裁定「激活这个门控」）：skip 下显式激活反作弊识别臂
  // wash_wallet_cluster（买笔占比>80 ∧ ≥0.02B 对倒钱包≥4）——其余 FP 臂保持全豁
  // （慢速低活跃是形状本征），只有对倒臂可拦。
  // T255（2026-11-28 用户裁定「把 fam_holding 加入到拦截吧」）：再加 famous 在场
  // 薄盘/砸落两臂（fam_holding_thin/fam_holding_dumping——漏面 A4 唯一净正候选，
  // 87% 精度）。判据（类型命中条件）不变。
  factorCheckArmActivate: ['wash_wallet_cluster', 'fam_holding_thin', 'fam_holding_dumping',
    'holder_trend_loss',
    // T259b 拆单撑盘带（FP53：90s 拆单占比 [15,30) 双窗一致净负）
    'split_buy_mid',
    // T259b 空窗分界形状（FP55：腿内空窗分界·买点无动量）
    'gap_split_shape',
    // T267 老票临买复热（FP58：票龄≥300s ∧ 近30s成交≥0.3B——老票靠临买入一波
    //   热度上来，大概率挂掉；2026-11-30 用户裁定「只针对持续上涨趋势这一臂」）
    'late_reheat',
    // T280e 买前涌入钱包过多（FP59：买前 30s 捆绑合一参与钱包 ≥12——蜂拥抢筹=
    //   趋势末端散户接盘；2026-12-01 用户裁定「作为 BP 过滤因子，就说 买前涌入
    //   钱包过多」——steady 三窗 16 票仅 1 赢家三窗全负大亏 80%；线值 12=分布 p90 外）
    'crowd_buy_in',
    // T292 上涨腿不足 30 秒（FP63：riseLegSec < 30——腿刚从低点拉起来、还没站住；2026-12-02 用户裁定
    //   「那就把『腿龄 <30s，不分起点』干掉」——三窗 v88 持续上涨 260 张里 27 张 6 胜 Σ −0.4729 B 三窗皆负）
    'rise_leg_too_short',
    // T292 上涨腿起点过高（FP63：riseLegStartVsFirstPct > 30——腿的起点较发行价已涨超 30%、不是从底部
    //   起来的；2026-12-02 用户裁定「以及把腿高度超过 30% 干掉」——17 张 6 胜 ROI +8.6%）
    'rise_leg_start_high',
    // T293 最后一分钟涌入的买单大多是超小额（FP64：买前 60s 买入 ≥5 笔〔原始笔数〕∧ 其中 <0.049B 占比 ≥75%——
    //   案源 链上领头羊 0xc2867c3e…7777；2026-12-02 用户裁定「那就按照 原始笔数 >=5 落吧」；三窗 v88 现行仍买
    //   360 张里 12 张 4 胜 Σ −0.1916 B 三窗皆负 0 大赢，命中票全是 P19 持续上涨腿的信号）
    'tiny_buy_crowd',
    // T294 最后一分钟买入多为超小额·靠尘埃单凑够（FP65：T293 同一条判据连尘埃单〔<0.0029B〕一起数命中、不计尘埃单未命中——
    //   2026-12-02 用户「「只靠尘买单凑笔数」那这个情况我觉得再通过一个机制识别并挡住吧」；增量 8 张 1 胜 Σ −0.1427 B 逐窗皆负，
    //   全部是 P19 持续上涨腿的信号：heyi −22.7% / 豆介 −16.0% / C泡泡 −17.2% / 햄 볶는거야 −18.5% 等）
    'dust_padded_crowd',
    // T295 开盘捆绑块占比过高→断头台（FP66：dom>=30 单轴——开盘团伙扫筹→拉高→瀑布砸盘前兆；2026-12-02 用户裁定
    //   「形成一个新的因子门控吧，落到持续上涨臂」——steady 三窗 dom>=30 的 11 张买入后 10s 窗跌≥15% 9/11、跌≥20% 7/11）
    'launch_bundle_dom',
    // T304 dev 自买未清仓（FP67：同 steady——弱庄 policy 与 steady 同清单不变式）
    'dev_unwound',
    // T313 续三十五 持有人增长停滞（复用 mm_holder_stall 臂，判据 holderTrendMedianUp==0——价格上涨趋势成形
    //   但持有者中位数已停涨/退出=趋势不健康；2026-12-13 用户「如果价格有上涨趋势，但是持有者在负增长，
    //   那么恐怕这个价格上涨趋势也并不健康」。三窗 MedianUp==0 的 7 回合 4 赢 3 亏但赢的苍蝇肉、亏的断头刀
    //   Σ −0.145 B，拦掉后整臂收益率 +10.1% → +12.2%；弱庄零命中无副作用，三清单仍逐字相同）
    'mm_holder_stall',
    // 注：T313 续二十一 续 steady_big_order（FP78）与续二十五 steady_low_density（FP79）已于 PT152（2026-12-12）经 w3 样本外验证后回退不激活（因子门代码留存休眠）
    ...STEADY_ONLY_ARM_ACTIVATE],
  actFront: 'pass',
  cheatCheck: 'skip',
  buyPoint: 'stuffingOnly',
};

/** 普通做市币判据（单一真相源：注册表条目 + 早买确认判据派生 + 单测对锁） */
const MM_REGULAR_PIT_CONDITION = 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 '
    + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 '
    + 'AND bundle2WalletBnbSharePct >= 60 '
    + 'AND firstBlockBuySupplyPct < 25 '
    + 'AND launchBundleClusterSharePct <= 40 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 '
    + 'AND tradedBlkCount >= 8 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 8';

/**
 * 早买待确认的确认判据（T367，2026-12-17 用户裁定「要求 tradedBlkCount>=8、minMaxBlockSpan>=8 没必要，
 * 就是要求做市币形态本身即可；只改早买确认判据」；T418 再放宽四条阈值防误伤）：
 *   基础 = 普通做市币判据去掉两条证据累积子句 `tradedBlkCount >= 8` 与 `minMaxBlockSpan >= 8`
 *   （保留 tradedBlkCount <= 70 与其余全部形态/节奏子句）；
 *   T418 = 再把 `actTotalBnb >= 2.5 → 2.1`、`tradesPerSecSinceLaunch >= 1.5 → 1.3`、
 *          `blockGapLe1Pct16 >= 80 → 75`、`currentVsLaunchPct >= 80 → 75` 放宽
 *   （ordinary 普通做市币判据与主包 P26 腿判据不动——只经 mm_early_confirm.premise.confirmCondition 覆盖）。
 */
function deriveEarlyConfirmCondition(regularCondition = MM_REGULAR_PIT_CONDITION) {
    let c = regularCondition;
    for (const frag of ['tradedBlkCount >= 8 AND ', ' AND minMaxBlockSpan >= 8']) {
        const n = c.split(frag).length - 1;
        if (n !== 1) throw new Error(`[pointType] 早买确认判据派生：片段「${frag}」在普通做市币判据中应恰出现一次，实际 ${n}`);
        c = c.replace(frag, '');
    }
    // T418（2026-12-19 用户「premiseFailExit 的要求可以适当放宽，尽量不要误伤」）：
    // 在「去两条证据累积子句」基础上再放宽四条确认线（T417 误伤分析：25 笔前提失效中
    // act>=2.5 差线 16、gap>=80 10、tps>=1.5 8、curVs>=80 8；放宽后静态可避免约 10 笔离场）。
    for (const [from, to] of [
        ['actTotalBnb >= 2.5', 'actTotalBnb >= 2.1'],
        ['tradesPerSecSinceLaunch >= 1.5', 'tradesPerSecSinceLaunch >= 1.3'],
        ['blockGapLe1Pct16 >= 80', 'blockGapLe1Pct16 >= 75'],
        ['currentVsLaunchPct >= 80', 'currentVsLaunchPct >= 75'],
    ]) {
        const n = c.split(from).length - 1;
        if (n !== 1) throw new Error(`[pointType] 早买确认判据派生：片段「${from}」在普通做市币判据中应恰出现一次，实际 ${n}`);
        c = c.replace(from, to);
    }
    return c;
}
const MM_EARLY_CONFIRM_CONDITION = deriveEarlyConfirmCondition();

// ── T429（2026-12-20）t424b 五窗金狗漏放复盘新增两类型判据（主包买腿 P24/P25 两层同文）──
// 共享底形状 = mm_early_confirm 判据（P29）只把币龄下界 4→3 放宽（覆盖普通做市币 P26 的 age 3~4 帧；
// 其余量能/节奏/形态子句逐字同早买确认判据）。两类型只在底形状上追加不同过滤子句：
//   1) mm_early_organic_momentum：gmgnRouterBuySharePct <= 60（路由买盘不是 GMGN 主路由单一路由包场，
//      多渠道分散买盘）∧ riseSpeed >= 450（earlyReturn/age，开盘早期的快速强动能）。
//   2) high_momentum_cool_turnover：chg30Pct >= 175（近 30s 大幅拉升）∧ relTrades180s <= 70
//      （近 180s 成交笔数克制，非过热拥挤盘）。
// 两条规则均在 t424b 五窗被拦 BUY 信号池（基线已执行信号之外）静态筛得：逐窗 token 级
// 未来 1h 收益均值全正 + 金狗命中覆盖（A 4~11 只/窗、B 7~13 只/窗）；B 与基线已执行信号零重叠。
const MM_ORGANIC_MOMENTUM_BASE_CONDITION = 'tokenAgeSec >= 3 AND actTotalBnb >= 2.1 '
    + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 '
    + 'AND bundle2WalletBnbSharePct >= 60 '
    + 'AND firstBlockBuySupplyPct < 25 '
    + 'AND launchBundleClusterSharePct <= 40 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 '
    + 'AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5';
const MM_EARLY_ORGANIC_MOMENTUM_CONDITION = `${MM_ORGANIC_MOMENTUM_BASE_CONDITION} `
    + 'AND gmgnRouterBuySharePct <= 60 AND riseSpeed >= 450';
// T429 续一（PT280）：B 类追加全史买笔数上限 buyCount <= 42——B 已要求 30s 急涨 ≥175% ∧ 近 180s 换手克制，
// 全史买笔数仍 ≥43 = 此前已累积大量买盘/拥挤的老票追高（引擎 B 回合按买笔数分桶：0~42 各桶净额全正、
// 43+ 各桶净额转负，AB 五窗 buyCount>=43 DROP 30/66 净额 −0.892B 且逐窗全负，KEEP 36/66 净额 +1.826B ROI 25.4%）。
const HIGH_MOMENTUM_COOL_TURNOVER_CONDITION = `${MM_ORGANIC_MOMENTUM_BASE_CONDITION} `
    + 'AND chg30Pct >= 175 AND relTrades180s <= 70 AND buyCount <= 42';
/** 做市币-后段做市共享形状子句（成交总额基础线 + 做市形态 16 条；两类型共享单一真相源，年龄窗各自独立）
 *  T421（PT274，2026-12-19 用户裁定「athVsLaunchPct/actTotalBnb/actTradesPerSec/chg30Pct 都可以根据你的建议去落，也都算合理」）
 *  四线收紧（T421 五窗静态扫描 72 回合 held，只有 market_maker_late_pit 用本常量；停用候选臂 late_pit_shakeout_reclaim
 *  有独立条件字面量、不受影响）：actTotalBnb >= 1.4 → >= 2.5、actTradesPerSec >= 1.5 → >= 2.5、
 *  chg30Pct >= 0 → >= 10、athVsLaunchPct <= 500 → <= 300。其余子句不变。 */
const MM_LATE_PIT_SHAPE_CLAUSES = 'lifetimeTradeVolumeBnb >= 4.8 '
    + 'AND actTotalBnb >= 2.5 AND actTotalBnb30s >= 2.5 AND actTotalBnb60s >= 4 '
    + 'AND actTradesPerSec >= 2.5 AND actTradesPerSec30s >= 1.5 '
    + 'AND blockGapLe1Pct16 >= 80 AND blockGapLe1Pct64 >= 60 '
    + 'AND bundle2WalletBnbShareWin32Pct >= 60 '
    + 'AND firstBlockBuySupplyPct < 25 '
    + 'AND tradedBlkWin60s >= 16 '
    + 'AND minMaxBlockSpan >= 8 '
    + 'AND priceVsMean180Pct >= 10 AND chg30Pct >= 10 '
    + 'AND athVsLaunchPct <= 300 '
    + 'AND currentVsLaunchPct <= 300';
/** 做市币-后段做市判据（market_maker_late_pit）：年龄窗 [120,450)（T387 方案A 续五修订二；小龄易接盘首波涨幅高点、大龄做市方偏弱） */
const MM_LATE_PIT_CONDITION = 'tokenAgeSec >= 120 '
    + 'AND tokenAgeSec < 450 AND ' + MM_LATE_PIT_SHAPE_CLAUSES;
/** T387 方案A 续七（PT255）+ 续八（PT256）：先筛「要交易的对象」再找点位——对象初步过滤层 sinceFirstTradeSec >= 120 ∧ lifetimeTradeVolumeBnb >= 8 ∧ sinceLaunchTrades >= 80；点位=做市结构核心 10 条 ∧ 浅坑反弹确认（dipActive == 1 ∧ dipTriggerDropPct ∈ [-15,-12] ∧ dipReboundPct >= 5）；年龄窗 [90,420) */
const LATE_PIT_SHAKEOUT_RECLAIM_CONDITION = 'tokenAgeSec >= 90 '
    + 'AND tokenAgeSec < 420 '
    + 'AND sinceFirstTradeSec >= 120 '
    + 'AND lifetimeTradeVolumeBnb >= 8 '
    + 'AND sinceLaunchTrades >= 80 '
    + 'AND actTotalBnb >= 1.4 AND actTotalBnb60s >= 4 '
    + 'AND blockGapLe1Pct64 >= 60 '
    + 'AND bundle2WalletBnbShareWin32Pct >= 60 '
    + 'AND firstBlockBuySupplyPct < 25 '
    + 'AND tradedBlkWin60s >= 16 '
    + 'AND minMaxBlockSpan >= 8 '
    + 'AND athVsLaunchPct <= 500 '
    + 'AND currentVsLaunchPct <= 300 '
    + 'AND dipActive == 1 AND dipTriggerDropPct >= -15 AND dipTriggerDropPct <= -12 AND dipReboundPct >= 5';

/** 类型注册表（有序=优先级阶梯，首匹配胜出；normal 兜底恒在末位） */
// T387 修订：坑位反弹入场子句并入市场做市-后段做市类型（见 market_maker_late_pit），不再单独新增 point type。

// T447 P-20261221-1208-early-pullback-hold-refined：early_pullback_hold_refined 判据（两层同文=主包 P33 condition 逐字一致）
const EARLY_PULLBACK_HOLD_REFINED_CONDITION =
    'tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 '
    + 'AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 '
    + 'AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 '
    + 'AND upLegNetBnb >= 6 AND waveBuyerStillLongPct >= 65 AND buyTickBnb >= 0.1 '
    + 'AND anchorTickIsBuy == 1';

// P-20261223-0157-epr-absorption-v2（loop-20261223-0157Z-sellpoint-crossarm）：epr_absorption 判据（两层同文=临时包 P30 逐字一致，导出常量单一真相源）。
// = EPR 既有 condition 删除 buyTickBnb >= 0.1 与 anchorTickIsBuy == 1（替换非追加）
//   + 4 条卖后承接子句（sellStreakBlocks >= 1 / curBlockTotalBnb >= 0.3 / curBlockSellSharePct <= 70 / curBlockSellBundleDump == 0）
//   = 14 纯 AND / 0 OR；全部既有 FA 键（零新 FA 键）。
const EPR_ABSORPTION_CONDITION =
    'tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 '
    + 'AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 '
    + 'AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 '
    + 'AND upLegNetBnb >= 6 AND waveBuyerStillLongPct >= 65 '
    + 'AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0';

// P-20261223-0927-mm-early-organic-absorption（loop-20261223-0927Z-buypoint-switch；Boss 2026-12-23 裁定
// 「S1 L=20 作为新增臂可以 merge 到 main，先不激活」）：mm_early_organic_absorption 判据
// （两层同文=主包买腿末位 P41 condition 逐字一致，导出常量单一真相源）。
// = S1 L=20：最近一次 organic 形状满足在 20~30 秒前（secSinceOrganicShape >= 20 AND secSinceOrganicShape <= 30；
//   当前帧已脱离 organic 形状，等 20~30s 消化后再接承接块；非替换 organic——P24 organic 保留）
//   + 连续卖主块释放（sellStreakBlocks >= 1）
//   + 承接块确认（curBlockTotalBnb >= 0.3 ∧ curBlockSellSharePct <= 70 ∧ curBlockSellBundleDump == 0）
//   = 7 纯 AND / 0 OR；唯一新 FA 键 secSinceOrganicShape，其余 5 键均为既有 FA 键。
const MM_EARLY_ORGANIC_ABSORPTION_CONDITION =
    'tokenAgeSec >= 3 AND secSinceOrganicShape >= 20 AND secSinceOrganicShape <= 30 AND sellStreakBlocks >= 1 '
    + 'AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0';

// P-20261222-0625-sellpoint-buy（Boss BR-20261222-1）：mm_early_sellpoint_block 判据（两层同文=主包 P28 逐字一致）。
// 基底 = mm_early_confirm 类型判据字面量 12 子句逐字（≠ 导出常量 MM_EARLY_CONFIRM_CONDITION——那是 T418 放宽后的
// premise.confirmCondition，四条阈值不同）+ 5 条卖点子句（17 纯 AND / 0 OR；PT311 Round0c 加 curBlockSellSharePct <= 99
// = Boss 形态① 买卖混合以卖为主块，等价排除 share=100 纯卖块）。
// 注：下方 mm_early_confirm 条目的 condition 字面量与 base 逐字相同（单测对锁）。
const MM_EARLY_SELLPOINT_BLOCK_CONDITION =
    'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 '
    + 'AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 '
    + 'AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 '
    + 'AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 '
    + 'AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 '
    + 'AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0';

// P-20261222-0625-sellpoint-buy Round0d（Boss 反馈优先）：mm_early_sellpoint_famous 判据（两层同文=主包 P35 逐字一致）。
// = Round0c mm_early_sellpoint_block 17 子句逐字 + famous 近期派发过滤 recentFamousSellBnb <= 0.795（18 纯 AND / 0 OR）。
const MM_EARLY_SELLPOINT_FAMOUS_CONDITION = MM_EARLY_SELLPOINT_BLOCK_CONDITION + ' AND recentFamousSellBnb <= 0.795';

// P-20261222-0625-sellpoint-buy Round0e（E1 peakcap）：mm_early_sellpoint_peakcap 判据（两层同文=主包 P36 逐字一致）。
// = Round0c mm_early_sellpoint_block 17 子句逐字 + 异常最高市值上限 peakMcapBnb <= 50（18 纯 AND / 0 OR）。
const MM_EARLY_SELLPOINT_PEAKCAP_CONDITION = MM_EARLY_SELLPOINT_BLOCK_CONDITION + ' AND peakMcapBnb <= 50';

// P-20261222-0625-sellpoint-buy Round0g：mm_early_sellpoint 判据（两层同文=主包 P40 逐字一致）。
// = Round0c mm_early_sellpoint_block 17 子句逐字 + 异常最高市值上限 peakMcapBnb <= 50（18 纯 AND / 0 OR）；
// recentFamousSellBnb<=0.795 已移出触发层到 FP 显式激活臂 mm_early_sellpoint_famous_sell_high（strict >0.795 拒）。
const MM_EARLY_SELLPOINT_CONDITION = MM_EARLY_SELLPOINT_BLOCK_CONDITION + ' AND peakMcapBnb <= 50';

// P-20261222-0625-sellpoint-buy Round0f（F1/F2 effective-buy）：mm_early_sellpoint_effective_buy 判据（两层同文=主包 P38 逐字一致）。
// = Round0c mm_early_sellpoint_block 17 子句逐字 + 有效买入下限 curBlockBuyBnb >= 0.05（18 纯 AND / 0 OR）。
const MM_EARLY_SELLPOINT_EFFECTIVE_BUY_CONDITION = MM_EARLY_SELLPOINT_BLOCK_CONDITION + ' AND curBlockBuyBnb >= 0.05';

// P-20261222-0625-sellpoint-buy Round0f（F2/F3 mm-absorption）：mm_early_absorption_rebound 判据（两层同文=主包 P39 逐字一致）。
// 做市早形 12 子句 + curBlockSellBundleDump/peakMcapBnb/prevBlockSellSharePct/prevBlockChgPct/sellStreakBlocks/
// curBlockBuyBnb/curBlockSellSharePct/curBlockChgPct = 20 纯 AND / 0 OR。
const MM_EARLY_ABSORPTION_REBOUND_CONDITION =
    'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 '
    + 'AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 '
    + 'AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 '
    + 'AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 '
    + 'AND curBlockSellBundleDump == 0 AND peakMcapBnb <= 50 '
    + 'AND prevBlockSellSharePct >= 60 AND prevBlockChgPct <= -5 AND sellStreakBlocks >= 1 '
    + 'AND curBlockBuyBnb >= 0.2 AND curBlockSellSharePct <= 50 AND curBlockChgPct >= 5';

// P-20261222-0625-sellpoint-buy Round0e（E3 absorption）：early_sell_absorption_rebound 判据（两层同文=主包 P37 逐字一致）。
// 持续卖出后承接反弹再买入：早期底形 8 子句 + 前一闭合卖主块 3 子句 + 当块回弹买主块 3 子句（14 纯 AND / 0 OR）。
const EARLY_SELL_ABSORPTION_REBOUND_CONDITION =
    'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 '
    + 'AND firstBlockBuySupplyPct < 25 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 '
    + 'AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 '
    + 'AND prevBlockSellSharePct >= 60 AND prevBlockChgPct <= -5 AND sellStreakBlocks >= 1 '
    + 'AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 50 AND curBlockChgPct >= 5';

// Golden G1（loop-20261224-wp-g1）：quiet_hold_low_turnover 判据（3 纯 AND / 0 OR）——
// 成熟（≥300s）、站住低位（前 180s 最低市值 ≥10 BNB）、低换手（近 60s 成交额 ≤1 BNB）。
// 三层键均为既有 FA 键（getFactorKeys 探针可证）；缺键/null 裸比较恒 false → fail-closed 不命中。
const QUIET_HOLD_LOW_TURNOVER_CONDITION =
    'tokenAgeSec >= 300 AND minMcap180s >= 10 AND actTotalBnb60s <= 1';

const POINT_TYPES = [
    {
        id: 'downtrend_recovery_reentry',
        // ★active:true = 激活（2026-12-03 用户「把这个策略落定，回补两臂开启」——三窗引擎 A/B
        // 回补贡献 w1019 +0.36B / w1102 +0.99B / w1003 无回补，方向为正，落定开启）。
        // ⚠PT135 曾短暂下线（active:false，提交 b53ca93f）——下线依据是错的，PT136 撤回：
        //   当时用「逐笔配对」脚本算出本臂 33 轮 −0.1163B，但该脚本遇到连续两笔卖出
        //   （止盈卖 1 卡 / 毕业分两半卖 / 再被回补的形状）会把第二笔卖出静默丢弃，
        //   三窗共少计 4.17B 卖出所得。按引擎 FIFO 口径重算=33 轮 +0.6026B（+9.1%）；
        //   PT135 三窗实测（臂1 关）对基线逐窗全差：w1003 −0.1286 / w1019 −0.5482 /
        //   w1102 −0.2461，合计 −0.9229B，差异全部落在这 33 个回补回合上。
        //   教训：回合归因必须用 calculateTokenPnL 的 FIFO 口径，并逐票与引擎官方对账为 0 才可信。
        // 排位=阶梯首位（比 stall_reignition 更精准：带 lastExitKind 离场锁存）。
        // 判据=下跌止损清仓（lastExitKind=='downtrend'，卖出成交点覆盖写）后，票重新走出
        // 确认上涨腿（riseLegSec>=15 带 chg 全正豁免 + 集中度 + 块窗涨幅带四道质量门，对齐首买 P19）。
        // policy 全豁+塞单门（与 stall_reignition 同款）：回补信号锚前窗天然低活跃、价格位置
        // 可能超 BP 统一位置门，常规门链必拦（T210 停滞再启动同款结构性冲突）——门控写进腿条件。
        // PT258（2026-12-18 用户「stall_recovery_reentry/downtrend_recovery_reentry 可以设置为停用」）：
        // active:true → false 缺省停用（判据/policy/P22 包腿留档不动；实验级 --point-types 仍可显式启用）。
        active: false,
        label: '做市币下跌止损后·涨势恢复回补：做市币被下跌止损清仓后重新走出确认上涨腿',
        condition: '(' + MM_BUY_TYPE_COND + ') AND lastExitKind == \'downtrend\' '
            + 'AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) '
            + 'AND riseLegAmplPct >= 5 '
            + 'AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) '
            + 'AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) '
            + 'AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) '
            + 'AND secSinceLastExit <= 300 AND currentVsLaunchPct <= 100',
        policy: {
            factorCheckArms: 'skip',
            actFront: 'pass',
            cheatCheck: 'skip',
            buyPoint: 'stuffingOnly',
        },
    },
    {
        id: 'stall_recovery_reentry',
        // ★active:true = 激活（2026-12-03 用户「把这个策略落定，回补两臂开启」——三窗引擎 A/B
        // 方向为正，落定开启）。
        // 排位=阶梯次位（比 stall_reignition 更精准）。判据=断流止损清仓（lastExitKind=='stall'）
        // 后，交易流恢复（quietSpanMs>=60s 安静再点火）且恢复是上涨（四道上涨腿质量门，对齐首买 P19）。
        // 相对 T279 stall_reignition（不区分离场原因）是本类型的收紧版：加离场锁存 + 恢复上涨门。
        // T296 续三（2026-12-03 用户「断流卖出时弱庄无承接门通过（确认弱庄）就不再买回」）：
        // 加 lastExitWeakZhuang != 1 排除——断流卖出成交点从卖出过滤门层产物取出 weak_zhuang 通过门
        // hit（弱庄无承接）锁存；断流回补据此排除「卖出时确认弱庄无承接」的票。
        // policy 全豁+塞单门（同款）。
        // PT258（2026-12-18 用户「stall_recovery_reentry/downtrend_recovery_reentry 可以设置为停用」）：
        // active:true → false 缺省停用（判据/policy/P23 包腿留档不动；实验级 --point-types 仍可显式启用）。
        active: false,
        label: '做市币断流后·交易流恢复回补：做市币被断流止损清仓后交易流恢复且恢复是上涨',
        condition: '(' + MM_BUY_TYPE_COND + ') AND lastExitKind == \'stall\' '
            + 'AND (lastExitWeakZhuang != 1 OR lastExitWeakZhuang IS NULL) '
            + 'AND anchorTickIsBuy == 1 '
            + 'AND anchor15sMaxBuyBnb >= 0.05 '
            + 'AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) '
            + 'AND riseLegAmplPct >= 5 '
            + 'AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) '
            + 'AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) '
            + 'AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) '
            + 'AND secSinceLastExit <= 300',
        policy: {
            factorCheckArms: 'skip',
            actFront: 'pass',
            cheatCheck: 'skip',
            buyPoint: 'stuffingOnly',
        },
    },
    {
        id: 'famous_holder_cold_pit',
        active: false, // PT216（2026-12-17 用户裁定）：默认不开启（聚焦做市币/高热币）；实验级显式激活仍可开启
        label: 'Famous入场-大户在场-长时间冷寂-有买入的低价坑-二波潜力币',
        // 迁自 T213b retail-good-path-v1 包 gatePolicy（用户裁定 2026-11-23 迁入模块
        // 作首个类型）：正常对倒票第一小波（ATH 1.4-2.0x）回撤 30-50% 后的域内坑位
        // （首价尺 ≤+28.5%），量 4-15B，≥3 尘线大买家在场 + famous 持有。
        // T280c（2026-12-01 用户裁定「买入点位之前，应该有足够长的冷寂期……至少买入之前，
        // 这个票要有5分钟以上断流」+「本质上临近买入存在一段就可以。但是这些票，我觉得
        // 一半根本没空窗，就是活跃度降低了」）：判据加 `maxTickGapSec >= 300`——fire 前
        // 历史里存在过 ≥5 分钟 tick 断流段（FA 全史最长静默单调锁存键，不要求紧贴买点）。
        // 实证（T276 冷寂坑 14 票）：满足 6/14（下雨了 730s/嘟嘟 13702s/SXSI 18629s/whale
        // 1275s/币安好物 394s/四赤哈阵 370s——唯一大赢家下雨了在保留侧）；不满足 8 张
        // （제로 158s/大表哥 30s/WWM 122s/家 59s/お兄ちゃん 227s/Cedric 79s/羊行千里
        // 268s/SI 151s）在 T276 全是平盘/微利（Σ+0.04）=「假冷寂」（近窗成交额低但从未
        // 死寂）正是本线要挡的面。
        // 与 retail-good-path-v1 买腿条件同款但独立维护（腿=何时触发，类型=触发后
        // 怎么走门——两者演化节奏不同）。
        condition: 'tokenAgeSec >= 160 AND buyVolumeBnb >= 4 AND buyVolumeBnb <= 15 AND (currentVsLaunchPct <= 28.5 OR earlyReturn < 15) AND currentVsLaunchPct <= 33.5 '
            + 'AND athVsLaunchPct >= 40 AND athVsLaunchPct <= 100 '
            + 'AND mcapFromPeakPct <= 50 '
            + 'AND bigBuyersCount >= 3 AND bigBuyersHeldDust >= 3 AND famousCopyWalletCircPct >= 5 AND famousParticipantWallets >= 2 '
            + 'AND actTotalBnb15s <= 0.4 AND actTotalBnb30s <= 0.4 AND actTotalBnb60s <= 0.5 '
            + 'AND actTotalBnb90s <= 1.0 AND actTotalBnb60Ex15Buy <= 0.15 AND actTotalBnb90Ex60Buy <= 0.12 AND famousFollowSlotMaxWallets <= 8 '
            + 'AND notoriousWalletCircPct <= 30 '
            + 'AND maxTickGapSec >= 300 '
            + 'AND (anchorTickIsBuy == 1 OR anchor15sMaxBuyBnb >= 0.03)',
        // T217：cheatCheck 规则集差集（g23NoSlowGrind=A 主判排除 slow_grind_pump+去 E
        // 通道——案源 0xa04ee1ed：唯一 strong=slowGrindPump、famous 在场自然带量入场、
        // max60 9.11x 错过）；FP 同形状臂差集（slow_pump_unload=FP8a 慢拉卸货）
        // T280b（2026-12-01 用户裁定「冷寂坑臂触发的因子门控，对齐低活跃度未火臂。除了最高市值可以高
        // 一些，其它一些防御因子项也可以对齐 低活跃度未火臂。但是尽量保证 0x4509204c…7777 能过」）：
        // FP 门从 cheatOnly 一刀切（只留作弊类臂、其余全撤）改为**全门+精准豁免**（与 unfired_low_activity
        // 同款治理——防御因子臂恢复管辖，豁免面收窄到形状必需项）。实证（T276 下雨了 0x4509…7777
        // fire 因子表 61 门行：cheatOnly 下 hit=true 但 activated=false 的臂 ×4——收紧全门后必拦 ×2）：
        //   act_low「尘埃假活跃」〔买中位 0.049B ∧ 吞吐 0.58B/min——冷寂坑判据 act15/30/60≤0.4 的镜像形状，
        //     必豁；与 unfired 的豁免同项〕
        //   holder_trend_loss「持有者趋势流失」〔slope −0.093 ∧ growthRatio −42.9% 双负——**坑的成因性臂**：
        //     第一波跑路→持有者流失→坑，不豁即拦掉冷寂坑本体形状〕
        //   late_reheat / act_front_low 不需豁免——前者 ACTIVATION_ONLY 仅 steady 激活、后者 actFront:'pass' 直通
        // 其余防御臂（pvp/tail_no_buyer/oversell_residual/crash 族等）恢复管辖照拦（对齐 unfired 的全门纪律）；
        // 市值/体量域不收紧（buyVolumeBnb ≤15 等腿域=冷寂坑与 unfired 的合理差异——「最高市值可以高一些」）。
        // 作弊门 g23NoSlowGrind 与塞单门 stuffingOnly 照走；原 FP8a/ARB 两豁免保留
        // T313 续十三（2026-12-10 用户看 阿喵特拉斯 0x5b4c79aa…7777 的 ticks 页后裁定「好，改吧」）：显式激活
        // 「前期买家已跑光」臂 prior_buyers_gone（FP75）——买点前累计买入 >=0.03B 的钱包 >=5 个、其中仍持有
        // 的占比 <25% → 拒。案源就是本腿买的（票龄 4.2 小时：第一波 4 分钟出完、沉默 3 小时、第二波快进快出、
        // 点火后往我们手里砸；买点前像样买家 44 个只剩 7 个）。holder_trend_loss 豁免的是「块级持有者趋势」
        // （坑的成因性臂），本臂量的是「自发行以来像样买家的留存」，线更硬；新数据区本类型只成交过案源 1 张。
        policy: {
          factorCheckArmExempt: ['act_low', 'holder_trend_loss', 'arb_bot_holdings'],
          factorCheckArmActivate: ['prior_buyers_gone'],
          actFront: 'pass',
          cheatCheck: 'g23NoSlowGrind',
          buyPoint: 'stuffingOnly',
        },
    },
    // ── 未来类型占位（v1 不实现，追加时 bump POINT_TYPE_VERSION）──
    // 'strongbacker_egg'   强庄币雏形：已立（T225，见上 strongbacker_solo_dance）
    // 'strongbacker_pump'  强庄币拉盘前期形态：……
    {
        id: 'strongbacker_solo_dance',
        // T356（2026-12-17 用户「未火低活/独舞 两个买入臂也改为不激活」）：缺省停止激活（分类跳过 + 专属腿 P17 不组装；判据/policy 留档，实验级 --point-types 可再启用）
        active: false,
        label: '一个钱包的独舞：独自持大仓不全卖出的强庄爆拉币',
        // T225（2026-11-23 用户时序版，LAB 0x1a08…7777 案）：「开盘大户小户买→大户
        // 小户卖→(大户留仓)沉寂→拉盘；盘面干净=卖出潮后无新资金跟进」。八键与
        // solodance-test-v1 包独舞买腿同串独立维护（腿=何时触发、类型=触发后怎么走门）。
        // 快照四键=出口时刻（≥60s 静默定格，上界=定格前一笔）：
        //   quietExitBigBuyers==1 活跃窗(600s)唯一大户（累计买 ≥0.3B 钱包数；
        //     ZKind 1.47B 持续接力盘被切）；quietExitLatchHoldPct>0 大户留仓
        //   （LAB 出口 39.85%——清仓型 Fomies 被切）；quietExitEndWithSell==1 卖收尾
        //   （从未活过的死票被切）；quietExitTailBuyBnbEx<=0.1 尾窗(180s)新买剔
        //   latch 自买（LAB=0 死透；湖南/ZEC/Willow 0.3~1.5 持续跟进被切）
        // 门控豁免语义（用户裁定 2026-11-23「这一个 pointType 豁免 act=low∧sbw=none」）：
        //   actFront:'pass'=AF1 直通——独舞形状的信号锚前 60s 窗天然是死寂+重启首波
        //   （几笔），act=low∧sbw=none 是必然而非风险信号（bt-v217 实证：LAB 腿触发
        //   +FP 过后唯一卡点=AF1 reject_low，T210 stall_restart 同款结构性冲突）；
        //   cheat 16 题与 BP 门**照走**——强庄盘的性质由 cheat 门说话，豁免面刻意只到 AF1。
        condition: 'quietSpanMs >= 60000 AND quietSurgeBuyBnb >= 0.4 AND quietSurgeSec <= 30 '
            + 'AND quietExitVsLaunchPct >= 0 AND quietExitVsLaunchPct <= 28.5 '
            + 'AND currentVsLaunchPct > 0 AND currentVsLaunchPct <= 28.5 '
            + 'AND quietExitBigBuyers == 1 AND quietExitLatchHoldPct > 0 '
            + 'AND quietExitEndWithSell == 1 AND actTotalBnb60Ex15 <= 0.05 AND quietExitOthersBuyBnb <= 0.3 AND quietSurgeSellBnb <= 0.05 '
            + 'AND actTotalBnb >= 0.1 AND tokenAgeSec >= 15 '
            + 'AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 '
            + 'AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0',
        policy: {
          actFront: 'pass',
          // T225 二修（用户裁定「聚焦当前方案」，2026-11-23）：E 通道差集规则集
          // g23NoE——豁免封装在本类型 policy（非全局灰度/非 T205 岔路）；A/L/M/N
          // 真作弊通道照判
          cheatCheck: 'g23NoE',
          // T225 三修（用户裁定 2026-11-23「豁免 fam_holding_thin」）：FP 臂差集——
          // 개구리씨 案（毕业票被 FP3 famous 持仓薄臂拦 ×4：独舞形状无 famous 持仓
          // 是常态非风险）；其余 FP 臂（act 族/oversell/对倒族）照判
          factorCheckArmExempt: ['fam_holding_thin', 'oversell_residual'],
          // T225 五修（用户裁定「oversell_residual 也要豁免（不豁免不合理）」）：残局
          // 形状与独舞语义不冲突——庄出货的一部分；ZEC 真正该拦的是同 slot 对倒
          // （quietSurgeSellBnb≤0.05 承接）
        },
    },
    {
        id: 'suspected_weak_zhuang',
        active: false, // PT219（2026-12-17 用户裁定）：默认不开启（PT216 停用 steady/smart/famous 后弱庄无触发源）；实验级显式激活仍可开启
        label: '疑似弱庄币',
        // T268（2026-11-30 用户裁定「把这一类代币，从 持续爬升 这一臂中拆分出去，
        // 作为疑似弱庄币」）：判据=steady 判据全文（T247 对齐 p19 腿 condition）∧
        // 弱庄三键——**形状子集优先认领**（排 steady 前），非弱庄的 steady 票回落
        // 原类型零变化。
        // 弱庄形状（用户 8 案例 0x7955/0x2e0b/0x0ba5/0xa7dd/0xc200/0x3e54/0xe164/0xff98
        // + 集合窗扫描 69 票桶）：单极弱庄缓慢拉盘——无回调（发行以来一次 ≥5% 回调
        // 都没有）、全生命周期成交额极低（lvb<1.5，用很少的钱推高价格）、同块捆绑
        // 极少（tradedBlkConcPct<30——强庄用捆绑隐藏自己，弱庄单块单笔）、买笔占比高。
        // 买入前分不开好坏（fire 时刻信息论边界），拆分类型只为卖出侧消费：
        // latch 键 entryWeakZhuangShape + 时间触发卖腿 + 卖出过滤门「形态持续检测」。
        // 线值：lvb 1.5→1.49 类整数线纪律；conc<30 百分比整数线（项目惯例）。
        // policy 同 steady（全豁+显式激活臂集）——买侧零行为变化，纯分类拆分。
        condition: 'tokenAgeSec >= 60 '
            + 'AND currentVsLaunchPct >= 40 AND currentVsLaunchPct <= 60 '
            + 'AND priceMa60SlopePct >= 5 AND priceMa60SlopePct <= 60 '
            + 'AND actTotalBnb30s <= 1.9 '
            + 'AND athVsFloorPct < 150 '
            + 'AND actTotalBnb >= 0.1 AND tokenAgeSec >= 15 '
            + 'AND chg10Pct >= 0 AND chg30Pct >= 0 AND anchorTickIsBuy == 1 '
            + 'AND (mcapFromPeakPct <= 30 OR launchMinVsFloorPct < 0) '
            + 'AND (lifetimeBuyVolumeBnb <= 12 OR launchMinVsFloorPct < 0) '
            + 'AND (sinceLastFamousBigBuySec > 60 OR sinceLastFamousBigBuySec IS NULL) '
            + 'AND (quietSpanMs >= 120000 OR actTotalBnb300s >= 0.5) '
            + 'AND (tokenAgeSec <= 1200 OR quietSpanMs < 300000 OR maxBlockBuyCircPct < 20) '
            + 'AND (tradesRouterPct < 90 OR chg10Pct >= 3 OR chg30Pct >= 3) '
            + 'AND freshWalletHoldPct < 80 '
            + 'AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) '
            + 'AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) '
            + 'AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) '
            + 'AND (famousFollowSlotMaxWallets <= 8 OR launchMinVsFloorPct < -10) '
            + 'AND (gmgnRouterBuySharePct < 100 OR gmgnRouterBuySharePct IS NULL) '
            + 'AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) '
            + 'AND launchPullbackN == 0 '
            + 'AND lifetimeBuyVolumeBnb < 1.49 '
            + 'AND (tradedBlkConcPct < 30 OR tradedBlkConcPct IS NULL)',
        policy: {
          factorCheckArms: 'skip',
          // T280e：crowd_buy_in 与 steady 同步（弱庄=steady 子集形状——policy 同 steady 断言）
          // T292：rise_leg_too_short / rise_leg_start_high 同步（弱庄判据 launchPullbackN==0=发行以来无回调
          //   → 当前腿起点≈首价、腿龄≈票龄 ≥60s，两臂结构性不命中；列在这里只为 policy 同 steady 的不变式）
          // T293：tiny_buy_crowd 同步（弱庄与 steady 都会命中——三窗 v88 弱庄 5 张 1 胜 Σ −0.0951 B：야ントウ羊头 / 吉羊羊 /
          //   하콩템 等；2026-12-02 用户裁定「那就按照 原始笔数 >=5 落吧」）
          factorCheckArmActivate: ['wash_wallet_cluster', 'fam_holding_thin', 'fam_holding_dumping',
            'holder_trend_loss',
            'split_buy_mid',
            'gap_split_shape',
            'late_reheat',
            'crowd_buy_in',
            'rise_leg_too_short',
            'rise_leg_start_high',
            // T293 最后一分钟涌入的买单大多是超小额（FP64：买前 60s 买入 ≥5 笔 ∧ <0.049B 占比 ≥75%——2026-12-02 用户裁定
            //   「那就按照 原始笔数 >=5 落吧」；三窗 v88 现行仍买 360 张里 12 张 4 胜 Σ −0.1916 B 三窗皆负 0 大赢）
            'tiny_buy_crowd',
            // T294 最后一分钟买入多为超小额·靠尘埃单凑够（FP65：T293 同一条判据连尘埃单一起数命中、不计尘埃单未命中——2026-12-02
            //   用户「「只靠尘买单凑笔数」那这个情况我觉得再通过一个机制识别并挡住吧」；T293 之外增量 8 张 1 胜 Σ −0.1427 B 逐窗皆负）
            'dust_padded_crowd',
            // T295 开盘捆绑块占比过高→断头台（FP66：dom>=30 单轴——开盘团伙扫筹→拉高→瀑布砸盘前兆；2026-12-02 用户裁定
            //   「形成一个新的因子门控吧，落到持续上涨臂」）
            'launch_bundle_dom',
            // T304 dev 自买未清仓（FP67：dev 在创建交易里自买 ≥7.5% 总量 ∧ 到买点仍未清仓——2026-12-05 用户裁定
            //   「两处都落」；旧口径 top1/top2 判别力的正确口径对应物；现行三窗 208 票命中 25 张 8 胜 0 大赢 Σ −0.1278 B）
            // 注：PT152（2026-12-12）回退 steady_big_order；T313 续三十五 再加 mm_holder_stall（持有人增长停滞）；
            // PT186（T339 更正）market_newborn_hot 仅 steady_trend_climb 激活，弱庄保持家族公共 15 条
            'dev_unwound',
            'mm_holder_stall'],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
    },
    {
        id: 'smart_money_trend_climb',
        active: false, // PT216（2026-12-17 用户裁定）：默认不开启（聚焦做市币/高热币）；实验级显式激活仍可开启
        label: '聪明钱已买入-趋势成形-中低速持续拉盘-低位域入场-持续上涨币',
        // T305（2026-12-05 用户看 v102 虚拟实验 幸运羊 0xddac1b96ad14827874763c3d8005a50caa847777〔P19 −35.3%〕
        // + w1102 回测 Qmini 0xbd02010785c4dd5e0899a2c0478c82ed9c517777〔P19 −9.3% → P23 回补 −19.4%〕两张
        // 拉盘团伙票后提问「持续上涨这个策略有个问题，就是它太容易被恶意做市（作弊）团队欺骗，被假上涨
        // 欺骗，能不能用 famous/聪明钱的入场，去缓解一下这种作弊盘的问题」→ 看完三窗数据后裁定「如果说
        // 有聪明钱的币还是效果明显高一截，那可以把聪明钱买过后形成上涨趋势，单独拎出来作为一个 point Type
        // （持续上涨臂的判断条件，增加聪明钱买过作为条件就好），单独进行观测，其它再逐步找优化空间」）。
        // 判据=steady 判据全文 ∧ `smartLifetimeBuyN >= 1`（聪明钱名单钱包〔config/rosters/
        // smartmoney-accum.json，GMGN smartmoney 流快照累积，随 git〕在我方买点之前买过本票——任意金额、买过即算；
        // 名单未加载/空 → 键恒 0 = 不命中，落回 steady）。
        // **排位=疑似弱庄币之后、steady 之前**：弱庄（steady 全文∧三键）保持优先认领不动——弱庄的卖出侧
        // （entryWeakZhuang 锁存 + 时间检测腿 + 卖出过滤通过门）按类型 id 消费，不能被本类型分走。
        // **定位=纯观测拆分，买侧零行为变化**：policy ≡ steady（同一份常量）、同一条 P19 腿触发、同一刻
        // 同一张因子表分类——steady 票里「聪明钱买过」的那一半从此打本类型标签（实验级停用本类型=两类
        // 合并回 steady 原样）；统计 / 信号页 / 收益表按类型分开看，其余 steady 票照旧。
        // 数据（现行三窗 mm-v102-t304，steady 首买 184 票，首回合口径；名单=引擎实际加载的 config/rosters
        // smartmoney 209 址）：聪明钱买过 57 票 ROI 48.1% / +5.4821 B vs 未买过 127 票 11.1% / +2.8107 B
        // （逐窗 72.0 / 22.8 / 53.7 vs 6.8 / 32.0 / 2.0——w1019 无差异）；亏损侧只略轻（≤−10% 19.3% vs 29.9%
        // p=0.15、≤−15% 12.3% vs 15.0%），「秒砸」（首回合 ≤−15% ∧ 60s 内卖出）0/57 vs 8/127 p=0.06（v101
        // 基线 0/61 vs 10/147 p=0.036）；差距主要在右尾（≥+100% 19.3% vs 3.9% p=0.001）= 以右尾标记为主、
        // 兼有「极少被秒砸」；只 famous 买过（无聪明钱）的 12 票 ROI 8.1% ≈ 未买过。
        // ★回测证据带名单前视：三窗（10-03 / 10-19 / 11-02）全部早于名单建集（famous 10-18、smartmoney
        // 11-17 起）——本类型只作前向观测载体，不据此收紧买侧；两类分别调策（仓位 / 门 / 卖腿）待前向样本。
        // 全档=交易台账 T305。
        condition: STEADY_TREND_CLIMB_CONDITION + ' AND smartLifetimeBuyN >= 1',
        policy: {
          ...STEADY_TREND_CLIMB_POLICY,
          // T313 续二十五起：剔除「仅持续上涨激活」的臂（STEADY_ONLY_ARM_ACTIVATE）——本类型 = 家族公共清单
          factorCheckArmActivate: STEADY_TREND_CLIMB_POLICY.factorCheckArmActivate.filter((c) => !STEADY_ONLY_ARM_ACTIVATE.includes(c)),
        },
    },
    {
        id: 'steady_trend_climb',
        active: false, // PT216（2026-12-17 用户裁定）：默认不开启（聚焦做市币/高热币）；实验级显式激活仍可开启
        label: '趋势成形-中低速持续拉盘-低位域入场-持续上涨币',
        // T239（2026-11-25 用户提案「金狗『上涨趋势形成后一直拉盘』『散户慢速拉升盘』
        // 两分类单独成立一个 pointType」+四项裁定）：形状=酝酿后趋势成形、以中低速
        // 持续拉盘、位低价域（用户裁定「最多接受上涨 80% 的点位，先看看召回」）。
        // 用户方法（原话观察）「价格均值回归线，线是否往上（拒绝太陡峭的向上，也
        // 拒绝太平）」→ MA60 斜率带 [5,60] %/60s（新键 priceMa60SlopePct）+ 30s
        // 总流量帽 actTotalBnb30s≤3.9（类整数线纪律 4→3.9——垂直发射段买量 5~19
        // 全切、Percy 峰值 6.3 切尾段点知情接受；用户裁定「双管」）。
        // 182 校准（48 目标票 × 17 反例，case_ticks 5s 网格）：域 30-80/斜率带/双管
        // 下召回 14/48（29%）——窗口 +300s 中位 2.00x、30min 内 ≥2x 95%、反例渗透
        // 仅 1/17（BNB͏ 0xf8ab 同带黄金坑标签）；cap 扫描 120/150/200/300/500 =
        // 召回 18/20/23/26/29 渗透 6/8/11/13/15（80 档后每抬档窗口质量缓降）。
        // **PT47 二修（2026-11-25 用户裁定「砍吧」）**：act30s 上限 3.9→1.9——
        // 24h 全局窗口 bt-v269 档层实证 [2,3.9) 档 23 票 −0.721/正票率 17.4%
        // （高流量=出货段形状）；1.9=类整数线纪律 2→1.9，[1.9,2) 实测 2 票均
        // 非赢家零成本；4 个正票被切知情接受。
        // **PT48 三修（2026-11-25 用户裁定「先卡 athVsFloor 小于 150」）**：
        // 案源 콕——多轮涨跌后回落点被 MA 斜率惯性误入（ath 343%）；athVsFloor
        // <150=「历史峰值未超地板 2.5 倍」与 T234/T238 宽度控制同族（T236 三刀
        // athVsLaunch<60 是更严的「没涨过」口径，本类型允许一定涨幅的持续趋势
        // 但拒绝多轮大振幅）；null=无可靠价 fail-closed 不命中。
        // **PT49 四修（2026-11-25 用户裁定「好，那就这么搞吧」）**：①chg30Pct
        // ≤30 暴起门——「趋势要摊在时间上」：真趋势 30s 匀速（SI 24.1），冷寂后
        // 单 slot 暴起 30s 总量爆表（大小姐 31.4/Kedaengee 64.9）；5s 窗实测杀
        // SI 级大赢家不可用。②反磨顶门 (secSincePeak<15 OR mcapFromPeakPct>10)
        // ——峰值必须近期（15s 内）或价格必须离峰 ≥10%（深回调=合法形状，贴峰
        // 久磨=趋势缺失）；单变量回撤下界全负=合取必要性实证。null=无可靠价
        // fail-closed。
        // 「前期暴拉断点」分布实证无分离度（目标 v60 中位 184.9 vs 反例 184.8）——
        // 80 cap 本身即抗暴拉主闸，断点刻意不加。age≥60s 替代「趋势持续」语义
        // （120s 与 curVs≤80 自相矛盾：30~80% 域窗多在前 120s，校准实证零候选窗）。
        // policy 全豁+stuffingOnly（用户裁定 2026-11-25「先全部豁免，然后再看如何
        // 收紧」）：慢速低活跃是形状本征（FP act 族/尾段/卸货臂结构性冲突，
        // T236 slow_develop_early 同款论证）；cheat 16 题跳过（slow_grind_pump 即
        // 本类型形状本征，引擎拉黑短路在门链外层保留）；BP 只评塞单门（BP67 明裁
        // 机械防线零成本兜底——T234/T236/T238 定稿同款）。
        // 排位=famous 系类型之后（famous 背书票保持更强豁免 policy 优先命中，
        // slow_develop_early 先例）。
        // **T247 判据对齐腿条件（2026-11-28 用户指令「点位类型判据要对齐信号触发的
        // 因子条件」）**：判据逐字=主包 p19 腿 condition 全文（含 T247 趋势确认门）——
        // 类型命中 ⟺ 腿触发同刻同表；policy 全豁面不再宽于腿会买的形状（判据只含
        // 六键时「不满足趋势条件（chg 族/趋势确认门）的票」也能分类 steady 而跳过
        // 全门链=全豁误授权）。
        // T305（2026-12-05）：判据与 policy 提为模块级单一真相源 STEADY_TREND_CLIMB_CONDITION /
        //   STEADY_TREND_CLIMB_POLICY（文本只此一份，逐字=主包 P19 腿 condition 不变）——子集类型
        //   smart_money_trend_climb（聪明钱买过）与本类型共用，杜绝两份文本漂移；上方形状/校准史注不动。
        condition: STEADY_TREND_CLIMB_CONDITION,
        policy: STEADY_TREND_CLIMB_POLICY,
    },
    {
        id: 'market_maker_rhythm_pit',
        // ★★PT144（2026-12-10 用户「整理一下当前正在回测的策略，老的做市臂不要删除，可以给一个"强势做市币"的
        // 名字，然后再增加一个新的 普通做市币 买入臂，也就是正在迭代的新做市臂」；沿用 2026-12-08 裁定「之前的做市币
        // 识别 point Type 不要动，改个名字设置为不激活，然后增加一个新的，一个旧版本一个新版本」）：
        // **改名「强势做市币」+ active:false**——分类跳过、专属腿 P20 不组装；判据与 policy 一字不动留档
        // （id 不改：卖腿 / 卖出点位类型 / 历史信号留痕都按 id 引用），实验级 --point-types 可再打开。
        // 它是 9/24 ~ 11/16「闪电毕业」形态上标定的识别器；12-05 起的新数据区里全量重放只命中 2.3 只/天、
        // 新形态金狗召回 1/29（T313）。新形态识别器 = 紧随其后的 market_maker_regular_pit「普通做市币」；
        // 卖侧「做市专属逻辑」两个类型都认（market-maker-types.js）。
        // 历史：active:true（2026-11-25 用户裁定「翻 active:true 直接对拍」——PT50）：
        // 识别层 bt-v263 已兑现（17 fire 含 6 张闪电票全在深砸谷内），翻 true 后
        // 本类型全豁 policy 生效实买；假阳性面（11 张非 MM fire）以 bt-v264 对拍
        // 逐票验证，如需收紧再 bump。
        // ★T362（2026-12-17 用户「把 P20 那条判据改成首块口径（firstBlockBuyAmountSharePct < 25）并配套单测。我觉得可以的话，就修改后打开强势做市臂吧，在某一些市场场景它是可以盈利的」）：
        //   active:false → true 重新缺省激活（排位在普通做市币之前：同时满足两版判据的票先归强势做市币，
        //   policy 全豁、不走普通做市币那套做市买点帧门）；condition 的 firstBlockBuyShare<0.25 →
        //   firstBlockBuyAmountSharePct<25（首块口径；firstBlockBuyShare 是首买起 3 秒脉冲窗）。
        active: true,
        label: '强势做市币-每块有交易-机械阶梯拉盘-中途深砸次低价坑-闪电毕业暴拉币',
        // T237（2026-11-25 用户提案「做市痕迹票：有庄在搞事，一般来讲会很强势」）：
        // 金狗集合「做市/操控痕迹」32 票实证（case_ticks + graduation 事件，182 跑）——
        // 24 张闪电毕业票：flap 生命 9~72s（MINI CAO 17s/币安生活 9s/BABYSTAR 15s），
        // 节奏三指标与对照干净分离（30min 窗中位：tps 2.47 vs 0.57、blkCov 81% vs
        // 17%、gapLe1 95.1% vs 61.2%）；早期窗（龄 3-60s fire 口径）MM 28/32 命中
        // 对照 2/14。识别键（T237 FA 新键）：
        //   tradesPerSecSinceLaunch=全史笔数÷秒龄 ≥1.5（对照最高 1.23）
        //   blockGapLe1Pct64=最近 64 tick 块间隔 ≤1 占比 ≥85（「每 block 都有交易」）
        // 入场价格（v2 二修 2026-11-25 用户裁定「使用 curVs，阈值可以调整，但
        // earlyReturn 的定价太依赖首次购买的额度，可以作为辅助」）：主价键 curVs
        // ≤200〔平台地板锚稳定；v1=120 实测 bt-v262 闪电票零 fire——组合扫描
        // 200/30 档召回 7 张闪电票且假阳性面 10 最小〕，辅助臂 earlyReturn≤30
        // 〔首价尺救援兜底，扫描实测零边际〕。坑=拉盘中途深砸（深度 ≥30% 谷后
        // 回升 ≥50% 谷深，n=166 个坑谷位分布 −34%~+527% 中位 +148%）。
        // 龄窗 3-60s：做市票 fire 窗口秒级（现行腿 15s 抢速门+价格门结构性够不着，
        // bt-v261 实证 32 票 28 张零信号）；超快票（生命 <5s）live 物理接不住，
        // 用户裁定「可以不跟」——virtual 照抓，live 认漏。
        // policy 全豁+塞单门（同 T234 定稿）：秒级生命 Jev 门物理赶不上（awaitMs
        // 15s 级 vs 坑持续 1-3s），且做市形状天然触发 wash/slow_grind 假阳性
        // （一姐案 A_strong 同款）；引擎拉黑短路在门链外层保留；塞单门 BP67
        // 明裁机械防线零成本兜底。假阳性面=非 MM 落地票（200/30 档 10 张），
        // 以回测对拍验证后定夺线值收紧；召回上限 ~10/28（币安生活/BSI 类坑浅或
        // 坑晚于 +300%——「超快拉盘票不跟」自然边界）。
        // v3 三修（2026-11-27 用户 review 全局 fire 集第一批后「先修一波」）：
        //   ①mcapFP 30→40=「价格再压」的正确实现（降 curVs 帽会切右尾 10/26，
        //     加深坑不伤金狗票——MINI CAO 64.95/BABYSTAR 63.69 全 ≥40）
        //   ②前期过热否决臂 (athVsLaunchPct<400 OR chg30Pct>20)：用户标签 10/10
        //     「前期过热/涨太高」+「已到过高点砸下来不接」；athVs 单键不分离
        //     （赢家中位 234 > 输家 132），与 chg30 联立才是「过热后无反弹」形状
        //   ③双轨 (mcapFP≥50 OR chg30≥40)：深坑企稳型（DYOR chg30=6/memeless
        //     13.7 金狗赢家）免动量要求；浅坑 40-50 需 chg30 确认
        //   ④earlyReturn≤30 辅助臂移除（扫描零边际，v2 遗留）
        //   ⑤极端热帽 actTotalBnb30s≤40（用户裁定「使用修改后的基于因子的活跃度
        //     检测部件跑一下」+「卖出的一样也要算进去」——T244 部件同款键买卖
        //     合计口径的极端尾部：≥40 的 12 张票零正零右尾；窗级帽〔act30s≤6〕
        //     经数据否决=赢家 fire 更热（actBuyBnb 4.8 vs 2.84），只有极端尾部
        //     是纯输家；每秒口径 psTotal≤5 切同族 8 张零正——线 40 覆盖且不加
        //     新键。做市票秒级生命无静默段（quietSpanMs 恒 0），「小冷却」=
        //     深坑本身（mcapFP 承载）。
        // v4 四修（2026-11-27 用户裁定趋势双线）：双轨撤销，chg30Pct≥0 ∧
        //     chg10Pct≥0 无条件——「近买点须上涨趋势否则接刀多」「10 秒趋势在坑
        //     里就等出坑再买」；出坑再买模拟（v312 成交 129 票 fire chg10<0 占
        //     114）：推迟中位 10.8s/价代价 +1.4%/正票率 +3pp/大赢家几乎无损/
        //     错过 39% 多为继续阴跌接刀票；深坑企稳型（卷王/BI/19）按用户
        //     「推迟入场」语义知情接受。
        // v5 五修（2026-11-27 用户裁定「B 吧」）：节奏键深坑冷却豁免臂——
        //     (blockGapLe1Pct64≥85 ∨ (mcapFP≥50 ∧ blockGapLe1Pct64≥75))。DYOR
        //     案：出坑再触发时刻趋势键全过、节奏键衰减到 83~84 被 85 线卡死
        //     （v4 引擎零信号——冷却段稀释 64-tick 间隔环）；深坑票「深跌冷却
        //     再启动」形状冷却段天然稀释节奏，75 线仍远高于对照 61.2。
        // v6 六修（2026-11-27 用户裁定「1 分钟/5 分钟趋势全正，拒绝接刀」+
        //     「买入点位本身是个暴跌，这也不行」）：chg5Pct≥-10 暴跌点位地板
        //     （SI −11/STAND −19 点名案；5s 严格正线太噪 20 正被切、−10 只切
        //     3 正）；chg60Pct/chg300Pct 长窗趋势新键（无前窗回落首可靠价=
        //     出生以来口径；本窗口 3-60s 恒正=惰性语义保险，扩龄窗即生效）；
        //     ⚠crashSpeed 地板数据否决（坑底天然砸速最高，切光深坑赢家）、
        //     低市值豁免数据否决（市值 6~16 无分离度）——GLEAF 类全键正的
        //     暴跌反弹接刀=已知边界（每票止损 −0.12 封顶）。
        // v7 七修（2026-11-27 用户标签「临近买入大量空窗/做市形态丢失」）：
        //     actTotalBnb 基线 0.1→2——bt-v316 A/B 否决回滚（PT59）：推迟 6 票
        //     含 1 正+换点连锁净 −0.66，胜率微升不抵总额降。「买入点位暴跌」
        //     组与「过热」组两线数据否决（见 PT58 版本注）。
        // v8 八修（2026-11-27 用户裁定「回测一下年龄控制策略」）：龄下界 3→12——
        //     bt-v317 A/B 否决回滚（PT61）：13 张 age<12 赢家仅 2 张再触发（11 张
        //     秒级窗口永久错过）。
        // v9 九修（2026-11-27 用户裁定「临近买入的数秒在暴跌，或者买入时在暴跌」）：
        //     chg3Pct≥-5 秒级暴跌地板——bt-v318 A/B 否决回滚（PT63）：切 22 票含
        //     7 正 −2.36（oddspad +0.824/牛 +0.550/ZGIVE +0.507 等）vs 15 负只省
        //     +0.90+换点 −0.09 = 净 −1.56；fire 点扫描「切 18 票零正」被引擎打脸
        //     ——深坑票 chg3 回正时龄窗/节奏键已衰减，推迟=永久错过（与 v8 龄界
        //     同构）。同轮用户提议「买入前 block 的涨跌」= recentBlockDropPct 地板
        //     扫描否决：正票 rbd 中位 43.8 比负票 40.4 还深，任何线值切 14~16/17
        //     正——深坑入场天然就在暴跌块里（与 PT58 rbd 两线否决同构），价格
        //     速度维度（秒级/块级）无法区分坑底入场与接刀。
        // v10 十修（2026-11-27 用户提案「做市代币价格前期不会太低」）：curVs 下界
        //     50——fire 点扫描正票 curVs 中位 102 vs 负票 58：curVs<50 切 21 票
        //     （2 小正 +0.035 vs 19 负 −0.739）净 +0.70，头冠全安全（Faceless 59/
        //     DYOR 58/ZGIVE 121/oddspad 88/SXSI 172）；出生价维度零分离否决
        //     （bonding floor 恒定 4~7e-9，<5e-9 地板切 4 正 1.87 反向）；fire 绝对
        //     价 <8e-9 地板切 23 票净 −0.16 否决（Faceless 6.23e-9 被切）。语义=
        //     「离发行价太近的坑不做——做市商还没把价格做上去的坑是死坑」。
        //     ⚠推迟语义（curVs<50 的票等价格抬到 +50% 再触发=买贵）须引擎 A/B
        //     验证（bt-v319）。
        // v11 十一修（2026-11-27 开放任务「因子过滤分析·胜率优先」用户裁定「收益率
        //     不低但胜率不够理想」）：actNewTraders≥15 ∧ tradesNetBuyRatioShortWin≤40
        //     ——bt-v320 A/B 否决回滚（PT66）：DYOR（全集合头号赢家 +0.962）fire 点
        //     actNewTraders=14 差 1 个钱包被 15 线切掉，引擎里坑底窗关闭永不再触发
        //     （切 9 票含 DYOR +8 小负 vs 换点 +0.04 = 净 −0.145）。教训：①面板 dump
        //     过滤器漏了 DYOR（其买入信号 metadata.strategyName=undefined，写入路径
        //     不同）②v315 交叉验证「拒 26(正1)」那张正票未查身份就部署=贴线误伤
        //     （MOYNOK 0.1022 同族）。shortWin≤40 轴两窗零误伤保留为候选（DYOR
        //     shortWin 23.98 距线 16 点）；actNewTraders 轴需降线至 ≤12 且重验。
        // v12 十二修（2026-11-27 用户裁定「好，落吧」）：shortWin≤40 单轴立法——
        //     bt-v321 A/B 否决回滚（PT68）：DYOR 又被切（引擎 fire 时刻 shortWin
        //     51.07 vs 重放 23.98——净买环到达序尾 20 笔快变量，同毫秒多笔 tick
        //     尾窗差 2 笔比率翻倍，fire 点重放无法对齐引擎真实 fire tick；慢变量
        //     键扫描可信、快变量键不可信=结构性教训）。
        // v13 十三修（2026-11-27 用户提案「GMGN 的钱包比例因子也可以试试，作为一个
        //     保护」）：gmgnProfiledBuyerPct≤80 散户包场保护臂（IS NULL 放行）——
        //     全史买家中画像库命中占比 >80%=散户大量入场死票〔扫描 ≥86% 4 张全负，
        //     赢家天花板 SXSI 74，DYOR 64.3 距线 15.7pt〕；FA 新键+名单快照 5271 址。
        // ★采集版节奏键（2026-12-02 用户裁定「把这几个句子先删掉，先把该是做市商的票找出来」）：只留
        //   tokenAgeSec>=3（下界=节奏键至少 2 个间隔有据，且是 FA preFilter 下界——删掉会抬到 15s 错过秒级做市）
        //   + actTotalBnb>=0.1 + tradesPerSecSinceLaunch>=1.5 + blockGapLe1Pct64>=85（纯做市节奏识别），
        //   删掉深坑 mcapFP>=40 / 趋势 chg 族 / 长窗 chg60/chg300 / 秒级窗口上限 tokenAgeSec<=60 /
        //   价格域 curVs / 过热否决 athVs / GMGN 散户包场 / 热帽 act30s。正式交易策略待采集后重定。
        //   2026-12-03 用户裁定：actTotalBnb 下界 0.1→2.5（排除开盘首波小票——首波 1~5s 密集小额成交
        //   会被节奏键误判为做市；真做市币 fire 时刻近 10s 成交 4.9~15.4 BNB vs 首波票 0.4~2 BNB）。
        //   2026-12-03 做市识别改以「捆绑钱包」为本（T298，用户「有些做市者不用等额捆绑，就是捆绑钱包；
        //   等额捆绑是明显特征，但非等额捆绑也没问题」→ 捆绑+大额一切算比例）：新增 FA 键
        //   bundleBlockDensityPct=做市块（大额单≥0.3B ∨ 同块≥3钱包）÷买入块数（闭合块≥8 才出值，防首几块
        //   1/2=50% 噪声）。tps 3→1.5、actTotalBnb 4→2.5 回退（节奏轻量门）；blockGapLe1Pct16=近期 16 tick
        //   块间隔≤1 占比（启动阶段空窗豁免，形态形成后无空窗）。正样本经用户逐票订正：剔除 AgentS/SHEN/
        //   iphone use，登天猫/WISP 归正；登天猫/heyi(0xec2f) 判定可不召回。密度阈值 60→50（召回 SIF/REPEG/
        //   cz4 边界票）。⚠样本=金狗集合（高涨幅偏置）；「慢涨」价格门仍待加。
        //   2026-12-03 做市买入规则三条（T299）→ 撤销 → 基于数据重划两条（PT127）→ PT128 加 curVs 下限 → PT129 改「慢涨强做市」→ PT130 加块数下限 → PT131 加块跨度 → PT132 加捆绑 BNB 占比 → PT133 加庄无钱门：
        //   用户「把这一臂改成缓慢上涨做市形态币」+「density<55 弱做市砍掉」+「tradedBlkCount>=8」+「破发后一秒爆拉砍掉」+
        //   「代币很热额度大但捆绑交易缺失→超活跃散户也会被选进来」+「弱庄/分仓太小/庄无钱」→
        //   firstBlockBuyAmountSharePct<25（逐块逐步拉盘；T362 前写的是 firstBlockBuyShare<0.25——那是首买起 3s 脉冲窗键、
        //   不是首个区块占比，T362 改成真正首块口径键）+ bundleBlockDensityPct 50→55（强做市）+ tradedBlkCount≥8（块数下限）+
        //   minMaxBlockSpan≥8（从最低价块到最高价块的跨度：破发后一秒爆拉票跨度 5~6、0% 胜率 −0.136，慢涨票跨度大）+
        //   bundle2WalletBnbSharePct≥60（同块≥2钱包块的 BNB 占比，BNB 加权：热散户单笔大额单 0.4~1.0B 的 BNB 占比高、
        //   几个大额单就把捆绑比例稀释 <60；做市币逐块多钱包协同 ≥60）+ actTotalBnb≥3.75 ∨ curVs≤100（庄无钱门：
        //   强庄随便买、弱庄只在低价 curVs∈[80,100] 买——0x5cca 弱庄+低价 +0.422 豁免召回，0x578a/0x3f7e/0xaec0/0x0ec2
        //   弱庄+高价四张全负合计 −0.261 砍掉）。保留 curVs∈[80,600]、4 块门槛。
        //   **PT137=T304「dev 自买未清仓」子句（2026-12-05 用户裁定「两处都落」）**：`(devSelfBuySupplyPct IS NULL OR
        //   devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)`——dev 在创建交易里自买 ≥7.5% 总量、
        //   且到买点仍未清仓=不归本类型（落后续类型）；两键任一 null=缺证据放行。本子句恒等于「FP67 臂 dev_unwound 不命中」
        //   （全输入域逐位等价，单测暴力对锁）——做市走触发层（两层同文，不设门），持续上涨 / 弱庄走显式激活臂。做市票票龄 6~23 秒、dev 刚买完还没动。静态估计（151 集合无集中度
        //   35 张，T302 续三 D.3；估计口径=「自买≥7.5 ∧ 仍持有过半」，与本子句「未清仓」近似——真实效果以引擎 A/B 为准）：
        //   拦 10 张 9 亏 Σ −0.5467 B（只误杀 BI 一张毕业票），留 25 张 14 胜 +2.6359 B / 票均 +52.7%；제로（自买 15.2% 但
        //   已清仓，+359.6%）不被碰。背景=T302：PT134 的 top1/top2 双控在回撤 T259d 重复计数后的正确口径下线值
        //   15/40 不动（151 集合 30 票 +2.5445 B 拦 5 张全亏零毕业误杀）；回撤相对原口径多买的 9 张 = 2 张毕业票 +
        //   7 张亏损票，后 7 张靠本子句拦回。
        condition: 'tokenAgeSec >= 3 AND (actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100) '
            + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 '
            + 'AND bundleBlockDensityPct >= 55 '
            + 'AND firstBlockBuyAmountSharePct < 25 '
            + 'AND tradedBlkCount >= 7 '
            + 'AND minMaxBlockSpan >= 7 '
            + 'AND bundle2WalletBnbSharePct >= 60 '
            + 'AND launchBundleClusterSharePct <= 40 '
            + 'AND currentVsLaunchPct >= 212 AND currentVsLaunchPct <= 600 '
            + 'AND marketBnbPerWallet10m >= 0.26 '
            + 'AND sinceLaunchTrades <= 80 AND tradedBlkCount <= 20 '
            + 'AND famousBuySharePct <= 20 AND famousHoldSharePct <= 15 '
            + 'AND (famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100 OR (blockLiquidityMedBnb >= 0.83 AND blockLiquidityCv <= 0.72)) '
            + 'AND top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40 '
            + 'AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)',
        policy: {
            factorCheckArms: 'skip',
            // T382 修订 首块多钱包超小额捆绑（FP120；launchFirstBlockWallets>=4 ∧ firstBlockBuyMaxWalletBnb<=0.17 ∧ firstBlockBuyTotalBnb>=0.49）
            //   ——用户「给强势币加个因子门」：不改分类 condition，只拦首块本身就是小额多钱包捆绑的穷庄形状
            // T389 买单额度同区间（单庄分仓）（FP122；buyAmountCoreRatio<=2.2 ∧ buyAmountCoreCount>=10；做市系四类型同增、确认帧补门跳过）
            // T399 前期主买波次超小额多钱包捆绑（mm_thin_main_blocks，FP123；普通做市币 + 早买待确认已在激活面）——
            //   强势做市币同增：小额捆绑拍出来的「强势做市币」实为无钱弱庄（案源 t398-w0 MiMo 0x5925b973）
            // T446 小额多钱包买入块占比过高（FP152；smallBundle5WalletBuyerSharePct>60 ∧ 非豁免）
            // PT334（loop/case-20261224-1510Z-e4c91686 G1 combo）：末位追加既有显式激活臂 mm_early_huge_block_buy（6→7 臂）
            factorCheckArmActivate: ['mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_thin_main_blocks', 'mm_small_bundle_share_high', 'mm_early_huge_block_buy'],
            actFront: 'pass',
            cheatCheck: 'skip',
            buyPoint: 'stuffingOnly',
        },
    },
    {
        // ── T409（2026-12-19 用户裁定拆分，T405 五窗扫描依据）──
        // 用户：「这个买入臂……初衷是爆拉快速出内盘的代币，不在底部区间停留，curVs ≥ 238.92 中有一部分是这样的……
        // 第二种，就是 curVs ≤ 99.79 这种，前期多块捆绑较多，但是绝非快速拉盘型的，庄偏弱，这种就求一个性价比，
        // 这一臂跟常规做市币有点像……总体上，我认为可以把这个臂拆分为两个臂，因为本质上，是两种交易对象。」
        // 快出内盘臂沿用 market_maker_rhythm_pit（curVs≥238.92，配 T409 新卖腿 mmInnerTradesExit
        // 「内盘交易次数过多全清」）；本类型 = 低位弱做市臂「以当前策略为基准」（用户：「以当前策略为基准」——
        // 不迁 regular 门臂）：condition 与原 rhythm 判据逐字同文，只把 currentVsLaunchPct 上界 600 → 100
        // （即 [80,100]；原 (actTotalBnb>=3.75 OR curVs<=100) 与 (famousLifetimeBuyN>=1 OR curVs<=100) 在此带
        // 自然恒真=保留原策略对低位的放宽），policy 与 rhythm 同一组五臂。排位紧随 rhythm（两带不相交）、
        // regular 之前：低位带满足 rhythm 形状的票先归本类型（不落 regular）。专属买腿=主包买腿 P21（两层同文）。
        id: 'market_maker_low_pit',
        // T410（2026-12-19 用户「直接去掉 market_maker_low_pit 这一臂吧，设置为不激活」）：active:true → false 留档不激活；
        // 拆分后回测 26 回合 / 27% 胜 / ROI 6.52%（低于 T405 预期：缺 T399 卖腿 + Nihao 归属位移，详见台账 T409 续一）；
        // 判据 / policy / 主包 P21 腿 / 卖侧清单原样留档，实验级 --point-types 可再启用。
        active: false,
        label: '低位做市币-每块有交易-多块捆绑-庄偏弱-性价比',
        condition: 'tokenAgeSec >= 3 AND (actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100) '
            + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 '
            + 'AND bundleBlockDensityPct >= 55 '
            + 'AND firstBlockBuyAmountSharePct < 25 '
            + 'AND tradedBlkCount >= 8 '
            + 'AND minMaxBlockSpan >= 8 '
            + 'AND bundle2WalletBnbSharePct >= 60 '
            + 'AND launchBundleClusterSharePct <= 40 '
            + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 100 '
            + 'AND sinceLaunchTrades <= 80 AND tradedBlkCount <= 20 '
            + 'AND famousBuySharePct <= 20 AND famousHoldSharePct <= 15 '
            + 'AND (famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100) '
            + 'AND top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40 '
            + 'AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)',
        policy: {
            factorCheckArms: 'skip',
            factorCheckArmActivate: ['mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_thin_main_blocks', 'mm_small_bundle_share_high'],
            actFront: 'pass',
            cheatCheck: 'skip',
            buyPoint: 'stuffingOnly',
        },
    },
    // ── T429（PT279）新类型 1：做市币-早买·多渠道强动能（mm_early_organic_momentum；PT287 起缺省 active:true，
    //    主包买腿 P24 两层同文）。排位在普通做市币之前：命中帧先于 regular/early 认领。 ──
    {
        id: 'mm_early_organic_momentum',
        active: true,
        label: '做市币-早买·多渠道强动能：非GMGN主路由包场-开盘快速拉升',
        condition: MM_EARLY_ORGANIC_MOMENTUM_CONDITION,
        policy: {
            factorCheckArms: 'skip',
            // 只保留防派发/弱筹码保护臂（候选帧上误杀的做市块形臂/高位臂不激活）
            // PT282 松绑：移除 mm_early_low_exact_sell（T337 仅对 mm_early_confirm 校准；T430 五窗在 organic 上 over-blocking：
            // sole 34 信号/25 token 静态 hyp300 +0.20、ex-top2 +0.16、胜率65%、4/5 窗正；含 SPACE SHEEP/APARTMENT/Djungelskog/招财猫/吉祥羊/量子 等金狗）
            factorCheckArmActivate: ['mm_heavy_sell_pressure', 'mm_giant_buy_block', 'mm_big_buyer_dumping', 'mm_dev_partial_sell', 'mm_exact_roundtrip', 'mm_thin_main_blocks', 'mm_holder_stall', 'mm_holder_recent4_no_growth', 'mm_early_huge_block_buy', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'organic_dev_selfbuy_high', 'organic_max_block_buy_wallets_low'],
            actFront: 'pass',
            cheatCheck: 'skip',
            buyPoint: 'stuffingOnly',
        },
    },
    // ── T429（PT279）新类型 2：高位强势·换手不过热（high_momentum_cool_turnover；PT287 起缺省 active:true；
    //    主包买腿 P25 两层同文）。与 A 共用底形状与保护臂清单，过滤子句不同（chg30Pct>=175 ∧ relTrades180s<=70）。 ──
    {
        id: 'high_momentum_cool_turnover',
        active: true,
        label: '高位强势·换手不过热：30秒急涨拉升-近180秒成交笔数克制',
        condition: HIGH_MOMENTUM_COOL_TURNOVER_CONDITION,
        policy: {
            factorCheckArms: 'skip',
            // T429 续一（PT280）：B 专属追加 dev_unwound（dev 自买重仓未清仓/已清仓派发风险臂；A 不激活）
            factorCheckArmActivate: ['mm_heavy_sell_pressure', 'mm_giant_buy_block', 'mm_big_buyer_dumping', 'mm_dev_partial_sell', 'mm_exact_roundtrip', 'mm_thin_main_blocks', 'mm_holder_stall', 'mm_holder_recent4_no_growth', 'mm_early_low_exact_sell', 'dev_unwound', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'hmct_holders_ex_dust_low'],
            actFront: 'pass',
            cheatCheck: 'skip',
            buyPoint: 'stuffingOnly',
        },
    },
    // ── P-20261223-0927-mm-early-organic-absorption：mm_early_organic_absorption「强动承接」──
    // Boss 2026-12-23 裁定「S1 L=20 作为新增臂可以 merge 到 main，先不激活」——追加不替换 organic：
    // P24 organic 保留；本臂主包买腿末位追加 P41（priority 41，active:false 未激活不部署）。
    // 判据 = organic 形状后 20~30s 卖块释放承接帧：secSinceOrganicShape >= 20 AND <= 30（最近一次 organic 满足在
    // 20~30 秒前，当前帧已脱离 organic 形状）+ 卖主块释放（sellStreakBlocks>=1）+ 当前块买盘吸收
    // （curBlockTotalBnb>=0.3 ∧ curBlockSellSharePct<=70 ∧ curBlockSellBundleDump==0）= 7 纯 AND / 0 OR。
    // 插在 high_momentum_cool_turnover 之后、market_maker_regular_pit 之前（index 11；28 类型）：
    // HMCT 候选帧仍先归 HMCT（不变），候选帧先于 regular/confirm 认领。
    // active:false 试验期（未激活）；policy 与 mm_early_organic_momentum 逐字一致（11 个既有 armed 保护臂，零新增门臂/不改阈值）；无 premise。
    {
        id: 'mm_early_organic_absorption',
        active: false,
        label: '做市币-早买·多渠道强动能·organic形状后20~30s承接帧（最近一次 organic 满足在20~30秒前 + 连续卖主块 + 承接块：块成交额≥0.3/卖占比≤70/无小额捆绑砸盘）',
        condition: MM_EARLY_ORGANIC_ABSORPTION_CONDITION,
        policy: {
            factorCheckArms: 'skip',
            factorCheckArmActivate: ['mm_heavy_sell_pressure', 'mm_giant_buy_block', 'mm_big_buyer_dumping', 'mm_dev_partial_sell', 'mm_exact_roundtrip', 'mm_thin_main_blocks', 'mm_holder_stall', 'mm_holder_recent4_no_growth', 'mm_early_huge_block_buy', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'organic_dev_selfbuy_high', 'organic_max_block_buy_wallets_low'],
            actFront: 'pass',
            cheatCheck: 'skip',
            buyPoint: 'stuffingOnly',
        },
    },
    {
        id: 'market_maker_regular_pit',
        active: true,
        label: '普通做市币-每块有交易-同块钱包成对买入-台阶式拉盘-中途回调次低价坑',
        // T313 做市币识别·新旧形态差异（2026-12-08 用户「当前的做市币识别策略，来自于一个多月之前的数据，
        // 跟当前的做市币形态已经有一定的不符合……请深入研究」→ 2026-12-10 用户「增加一个新的 普通做市币 买入臂，
        // 也就是正在迭代的新做市臂」落地）。新形态=「温和首波 → 控盘持有 → 台阶式二波」（老形态=闪电毕业：
        // 10 秒 10~50 笔 / 9.8 BNB / +188%，生命 26 秒；新形态 14 笔 / 2.8 BNB / +75%，生命 17 分钟，
        // 同块两个钱包等额买入的「钱包对」是主特征）。全档 docs/做市币识别-新旧形态差异分析与调整方案.md
        // + 交易台账 T313。**排位紧随旧做市类型之后**：旧类型缺省不激活，所以有效阶梯位 = 旧类型原来的位置
        //（形状类型优先认领、活跃度类型之前）。
        // 判据（= 对拍变体 a2g80f20_sp110_b70_not10 逐字）：
        //   tokenAgeSec>=3（同时是 FA preFilter 下界——做市票买点票龄 6~23 秒，不能抬到 15s）
        //   ∧ actTotalBnb>=2.5（近 10 秒成交额：排除开盘首波小票）
        //   ∧ tradesPerSecSinceLaunch>=1.5 ∧ blockGapLe1Pct16>=80（「每块都有交易」；85→80=A2G80 对拍两窗同正、
        //     离线扫 50~85 里唯一甜点）
        //   ∧ bundle2WalletBnbSharePct>=60（同块 ≥2 钱包买入块的 BNB 占比——同块钱包对）
        //   ∧ firstBlockBuySupplyPct<25（首块买入占总供应量：T376 放宽 20→25；原 A2G80F20）
        //   ∧ launchBundleClusterSharePct<=40 ∧ currentVsLaunchPct∈[80,600]（T376 上界 200→600 回到 PT155 收窄前）
        //   ∧ tradedBlkCount∈[8,70]（上限 70=B70 臂）∧ minMaxBlockSpan>=8
        // 「触发是触发、过滤是过滤」：识别只管认出来，买点好坏交给本类型自己的因子门——替换式 armed
        //（factorCheckArms:'skip' + 显式激活两条臂）：
        //   mm_heavy_sell_pressure（A2G80F20_SP110：netLong<=50 ∧ curVs>110 卖压偏重）
        //   mm_notorious_holder（B70_CD3_NOT10；T407 改双条件：notoriousWalletCircPct>=10 ∧ notoriousWalletSupplyPct>=5 臭名昭著钱包重仓）
        // 因子门激活清单共四条臂（落库计划，docs/当前最优买卖策略.md「新版做市识别」一节写明）：上两条 + 巨大购买块
        // mm_giant_buy_block（FP73，maxBlockBuyBnb>=3——用户「先不用回测，因为影响范围小」，未做引擎对拍）+ 大单钱包已出货
        // mm_big_buyer_dumping（FP74，同一提交单变量对拍两窗 +0.1563 / +0.0606 B）。PT144 首版只带前两条，PT145 补齐。
        // 对拍（182 同提交对照臂 PGONE，2026-12-10：集合 26 票 +6.2778 B / w1 119 票 +1.1875 B / w2 108 票
        // +4.5114 B；交易台账 T313 续十三 续）。卖侧做市专属逻辑（做市币止损档 / 做市形态破位 / 做市币止损腿 /
        // 硬止损排除 / 做市亏损形态失去豁免）两个做市类型都认。专属腿 = 主包买腿数组末位追加 priority 26
        //（两层同文，单测对锁）。
        // PT146 / PT147 起清单另有 T313 续十七 ~ 续十九 的三条（mm_pure_pair_share / mm_fast_block_pull / mm_pulse_leg，FP76 / FP77）——共七条；
        // T313 续二十七 追加末位一条 mm_burst_then_dry「短时突拉后流动性消减」（maxBlockBuyBnb>=1.41 ∧ postPeakLiqPct<15，FP80；
        // 2026-12-11 用户看完 LOOP 买点后「把 A/B 同时满足 落成一个门吧」）——共八条；
        // T313 续三十三 追加末位一条 mm_holder_stall「持有人增长停滞」（holderTrendMedianUp==0，FP81——2026-12-13 用户「如果持有者不涨，
        // 这个票大概率是不行的」；高精度低覆盖：三窗 MedianUp==0 的 9 回合 8 亏 Σ−0.35B）——共九条。
        // T313 续三十六 追加末位一条 mm_double_giant_block「两个最大单块买入额之和」（top2BlockBuyBnb>=2.6B，FP83——2026-12-13 用户看
        // YES 0xe6bcb…7777「两个大捆绑块分两次拉高、买入已是高点」；单块 maxBlockBuyBnb 不够醒目、两最大块之和才暴露「分两次拉」形状；
        // 阈值细扫 2.6 最优：16 回合 Σ−0.418B，误伤 4 张中涨 41~77% 无毕业级大赢家）——共十条。
        // PT175：追加第十一条臂 mm_multi_wallet_bundle（多钱包捆绑买盘占比过高——bundle4WalletBuyerSharePct>=60；
        //   T325 / FP86；仅普通做市币激活：早买确认 frame 上同一形状是盈利的，不激活且确认帧补门跳过）。
        // PT177：追加第十二条臂 mm_exact_roundtrip（原数买回原数卖回——exactRoundTripSellSharePct>=60 ∧
        //   crossWalletExactSellCount>=2：卖出 token 量与此前某笔买入 tick 精确相等，同钱包往返/跨地址同额配对；
        //   T326 / FP88；仅普通做市币激活，确认帧补门跳过）。
        // PT180：追加第十四条臂 mm_first_block_pump_fade（首块急拉后买盘衰减——firstBlockRiseFromLaunchPct>=50 ∧
        //   firstBlockBuyAmountSharePct>=25：首块相对发布价锚涨 ≥50% 且首块买入额占截至买点总买入额 ≥25%；
        //   T334 / FP91；仅普通做市币激活，mm_early_confirm 不激活且确认帧补门跳过）。
        // PT181：追加第十五条臂 mm_famous_heavy（famous 买前参与过重——famousBuySharePct>=10：famous 名单钱包全史累计买入额
        //   占全史总买入额 ≥8%、跟单盘把流动性吃掉一块；T335 / FP92；普通做市币 + 早买确认都激活、确认帧补门跳过）。
        // PT178：追加第十三条臂 mm_big_block_buy（单块大买单拉盘——maxBlockBuyBnb>=1.3：单个区块内买入总额全史最大
        //   ≥1.3 BNB「一个块的大买单把价格顶上去、买点接在拉盘块顶部」；T329 / FP89；仅普通做市币激活，
        //   mm_early_confirm 不激活且确认帧补门跳过——早买帧上该条件 14 回合 8 胜 Σ+0.112B 方向不一致）。
        condition: MM_REGULAR_PIT_CONDITION,
        policy: {
          factorCheckArms: 'skip',
          factorCheckArmActivate: ['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_big_buyer_dumping', 'mm_fast_block_pull', 'mm_pulse_leg', 'mm_burst_then_dry', 'mm_holder_stall', 'mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
    },
    // P-20261222-0625-sellpoint-buy（Boss BR-20261222-1）：卖点早买（mm_early_sellpoint_block）——
    // 插在 mm_early_confirm 紧前（index 12）：增量式下卖点帧先归本类型而非被更宽的 mm_early_confirm 抢走；
    // 替换式停用 mm_early_confirm 后占据同阶梯位。判据=mm_early_confirm 类型判据 12 子句 + 4 卖点子句；
    // premise 逐字复制 mm_early_confirm；Round0b（post_ab revise requiredChanges）policy 改空 FP 臂诊断臂——
    // factorCheckArmActivate=[] 清空 Round0 逐字继承的 34 臂（Round0 114/114 信号被买点标定臂全拦），
    // 其余维度 actFront:'pass'/cheatCheck:'skip'/buyPoint:'stuffingOnly' 不变；active:false 试验期（A/B 实验级激活）。
    {
        id: 'mm_early_sellpoint_block',
        active: false,
        label: '做市币-早买·健康卖点回踩：早买底形 + 略大下跌卖块完成后入场（买在卖点而非买点）',
        condition: MM_EARLY_SELLPOINT_BLOCK_CONDITION,
        policy: {
          factorCheckArms: 'skip',
          factorCheckArmActivate: [],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
        premise: { confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmGate: false, confirmCondition: MM_EARLY_CONFIRM_CONDITION },
    },
    // P-20261222-0625-sellpoint-buy Round0d（Boss 反馈优先）：卖点派发（mm_early_sellpoint_famous）——
    // 插在 mm_early_sellpoint_block 紧后、mm_early_confirm 前（同阶梯槽）；active:false 试验期。
    // condition = Round0c mm_early_sellpoint_block 17 子句逐字 + AND recentFamousSellBnb <= 0.795（18 纯 AND / 0 OR）；
    // policy 空 FP 臂；premise 复制 mm_early_sellpoint_block。
    {
        id: 'mm_early_sellpoint_famous',
        active: false,
        label: '做市币-早买·健康卖点回踩（混合卖主块）+ famous近期派发过滤（recentFamousSellBnb<=0.795）',
        condition: MM_EARLY_SELLPOINT_FAMOUS_CONDITION,
        policy: {
          factorCheckArms: 'skip',
          factorCheckArmActivate: [],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
        premise: { confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmGate: false, confirmCondition: MM_EARLY_CONFIRM_CONDITION },
    },
    // P-20261222-0625-sellpoint-buy Round0e（E1 peakcap）：卖点峰限（mm_early_sellpoint_peakcap）——
    // 插在 mm_early_sellpoint_famous 紧后、mm_early_confirm 前（同阶梯槽）；active:false 试验期。
    // condition = Round0c mm_early_sellpoint_block 17 子句逐字 + AND peakMcapBnb <= 50（18 纯 AND / 0 OR）；
    // policy 空 FP 臂；premise 复制 mm_early_sellpoint_block。
    {
        id: 'mm_early_sellpoint_peakcap',
        active: false,
        label: '做市币-早买·健康卖点回踩（混合卖主块）+ 异常最高市值上限（peakMcapBnb<=50）',
        condition: MM_EARLY_SELLPOINT_PEAKCAP_CONDITION,
        policy: {
          factorCheckArms: 'skip',
          factorCheckArmActivate: [],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
        premise: { confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmGate: false, confirmCondition: MM_EARLY_CONFIRM_CONDITION },
    },
    // P-20261222-0625-sellpoint-buy Round0f（F1/F2 effective-buy）：卖点买额（mm_early_sellpoint_effective_buy）——
    // 插在 mm_early_sellpoint_peakcap 紧后、mm_early_absorption_rebound 前（同阶梯槽）；active:false 试验期。
    // condition = Round0c mm_early_sellpoint_block 17 子句逐字 + AND curBlockBuyBnb >= 0.05（18 纯 AND / 0 OR）；
    // policy 空 FP 臂；premise 复制 mm_early_sellpoint_block。
    {
        id: 'mm_early_sellpoint_effective_buy',
        active: false,
        label: '做市币-早买·健康卖点回踩（混合卖主块）+ 有效买入下限（curBlockBuyBnb>=0.05）',
        condition: MM_EARLY_SELLPOINT_EFFECTIVE_BUY_CONDITION,
        policy: {
          factorCheckArms: 'skip',
          factorCheckArmActivate: [],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
        premise: { confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmGate: false, confirmCondition: MM_EARLY_CONFIRM_CONDITION },
    },
    // P-20261222-0625-sellpoint-buy Round0f（F2/F3 mm-absorption）：做市承接（mm_early_absorption_rebound）——
    // 插在 mm_early_sellpoint_effective_buy 紧后、mm_early_confirm 前（早买做市延伸）；active:false 试验期。
    // 判据 20 纯 AND；policy 空 FP 臂；premise 复制 early MM（mm_early_confirm）。
    {
        id: 'mm_early_absorption_rebound',
        active: false,
        label: '做市币-早买·持续卖出后承接反弹再买入（早形14子句+承接6子句；做市早期延伸）',
        condition: MM_EARLY_ABSORPTION_REBOUND_CONDITION,
        policy: {
          factorCheckArms: 'skip',
          factorCheckArmActivate: [],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
        premise: { confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmGate: false, confirmCondition: MM_EARLY_CONFIRM_CONDITION },
    },
    // P-20261222-0625-sellpoint-buy Round0g：卖点精选（mm_early_sellpoint）——
    // 插在现有 MM early 研究类型（effective_buy / mm_early_absorption_rebound）后、mm_early_confirm 前；active:false 试验期。
    // trigger = Round0c block 17 子句逐字 + peakMcapBnb<=50（18 纯 AND）；policy armed 单臂（仅 mm_early_sellpoint_famous_sell_high，
    // 不继承 34 臂）；premise 复制 Round0c/early MM。
    {
        id: 'mm_early_sellpoint',
        active: true,
        label: '做市币-早买·健康卖点回踩（混合卖主块）+异常最高市值上限+recentFamousSellBnb因子门',
        condition: MM_EARLY_SELLPOINT_CONDITION,
        policy: {
          factorCheckArms: 'skip',
          factorCheckArmActivate: ['mm_early_sellpoint_famous_sell_high', 'mm_early_fall_leg_stale'],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
        premise: { confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmGate: false, confirmCondition: MM_EARLY_CONFIRM_CONDITION },
    },
    {
        id: 'mm_early_confirm',
        active: true,
        label: '做市币-早买待确认-同块钱包成对买入-每块有交易-证据未齐先买-3秒内不成做市币即离场',
        // T319 续二（2026-12-15 用户「我们买入是因为它是做市币，但如果这个前提不成立了，那么确实应该快速
        // 卖出而不是一直拿着」→ 三轮引擎 A/B 四窗 Δ +1.3748 B / 去重 +1.1377 B、样本外 15.5h Δ −0.0163 B →
        // 用户「直接激活吧，可以创建一个新的实盘实验」）。
        // 判据 = 普通做市币判据再加年龄下界收紧（PT259：tokenAgeSec >= 3 → >= 4；PT260：actTotalBnb 收紧到 2.1）+ 只改三个数（两层同文 = 主包 P29 腿）：
        //   actTotalBnb >= 2.5 → 2.1（PT260；原 1.4）  近 10 秒成交额（量能证据）
        //   tradedBlkCount >= 8 → 5         有交易块数（节奏证据）
        //   minMaxBlockSpan >= 8 → 5        最低价块↔最高价块跨度（节奏证据）
        // policy = 普通做市币 policy 逐字（做市门臂显式激活 + 塞单门），但 PT189 起 mm_pulse_leg 只对普通做市币激活、早买不激活。
        // premise = {confirmType:'market_maker_regular_pit', timeoutSec:3, confirmGate:false, confirmCondition}——
        // 买成交点锁存「待确认」；买入后 3 秒内确认判据仍不成立 / 确认腿门拒 → FA 因子 entryPremiseFailed=1 →
        // 策略包普通因子卖腿 premiseFailExit 经正常卖信号链路全清（T367：确认判据不再是普通做市币严格判据全文——
        // confirmCondition = 普通做市币判据去掉 tradedBlkCount>=8 与 minMaxBlockSpan>=8 两条累积子句）；成立即确认。★T354（2026-12-17 用户裁定「不要通过因子过滤门臂确认是做市币，就使用做市币的
        // 基本形态/活跃度等信息判断就可以」）：confirmGate:false 关闭确认帧补门——确认只看普通做市币判据成立，
        // 不再按普通做市币 policy 过统一门层/因子过滤门臂（确认腿被门拒只是不加仓，早买仓位继续持有、交由做市卖腿
        // 管理；案源回测 75d65db7 票 0x72427f…7777：0.9s 确认帧 curVs 120.38% 跨过 110 线被 mm_heavy_sell_pressure
        // 门拒 → 0.55s premiseExit）。机制单测 _test_entry_premise；早买腿不占冷却 / 让位确认腿 / 前提离场撤回合并复位入场锚。
        // 排位紧随普通做市币之后：严格判据成立的帧仍归 market_maker_regular_pit；本类型只认严格判据尚未成立的早买帧。
        // 卖侧：加入 market-maker-types.js 做市类型清单（做市形态破位 / 做市币止损 / 硬止损排除 / 做市币止损档 /
        // 做市亏损形态失去豁免 一并生效——确认后就是做市币仓位）。
        condition: 'tokenAgeSec >= 4 AND actTotalBnb >= 2.1 '
            + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 '
            + 'AND bundle2WalletBnbSharePct >= 60 '
            + 'AND firstBlockBuySupplyPct < 25 '
            + 'AND launchBundleClusterSharePct <= 40 '
            + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 '
            + 'AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5',
        policy: {
          factorCheckArms: 'skip',
          factorCheckArmActivate: ['confirm_age_stale', 'mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_big_buyer_dumping', 'mm_fast_block_pull', 'mm_burst_then_dry', 'mm_holder_stall', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_thin_main_blocks', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
        premise: { confirmType: 'market_maker_regular_pit', timeoutSec: 3, confirmGate: false, confirmCondition: MM_EARLY_CONFIRM_CONDITION },
    },
    // ── T387 方案A 候选臂：做市币-后段做市-洗盘后收复（late_pit_shakeout_reclaim，PT257 起 active:false 停用）──
    // 语义（T387 方案A 续七 PT255）：判据 = 对象初步过滤层（sinceFirstTradeSec >= 120 ∧ lifetimeTradeVolumeBnb >= 8 ∧ sinceLaunchTrades >= 80）
    // ∧ 做市结构核心 10 条（PT251 ctl 口径，不含 6 条平滑趋势/短窗流速子句）
    // ∧ 浅坑反弹确认（T387 续八 PT256：FA 15s 滚动高点急跌 ≤−12% 触发事件，触发深度 ∈ [-15,-12]，事件存活 15s 内自坑底反弹 ≥5%）；
    // 平稳趋势腿 market_maker_late_pit 原样并行保留；排位在 late_pit 之前；专属卖腿 dipBounceExit（回撤10%/1800s + 卖出门豁免）。
    {
        id: 'late_pit_shakeout_reclaim',
        active: false,
        label: '做市币-后段做市-波段坑位反弹：做市结构核心 + 急跌坑底反弹确认',
        condition: LATE_PIT_SHAKEOUT_RECLAIM_CONDITION,
        policy: {
          factorCheckArms: 'skip',
          factorCheckArmActivate: ['mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low'],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
    },
    // ── T363 做市币-后段做市（market_maker_late_pit，2026-12-17）──
    // 理念同做市币（每块有交易 + 同块钱包成对买入 + 台阶式拉盘），但针对「代币发出后一段时间才形成做市形态」：
    // 旧普通做市币判据用自发行起算的锚（tradesPerSecSinceLaunch / tradedBlkCount<=70 / currentVsLaunchPct∈[80,200]），
    // 会系统性漏掉前疏后密/慢启动后成形的票（w0 金狗 SFM 0xd7ab95…7777、咩咩羊 0xf13116…7777：形态在 55s~7h 后才出现，
    // 届时 curVs 已 >200%、since-launch 笔速被早期静默稀释、块数 >70）。本类型改用滚动窗口口径：
    //   ★T421（2026-12-19，PT274）：用户裁定四线收紧（T421 五窗静态扫描 72 回合）——actTotalBnb >= 1.4→>= 2.5、
    //     actTradesPerSec >= 1.5→>= 2.5、chg30Pct >= 0→>= 10、athVsLaunchPct <= 500→<= 300
    //     （见 MM_LATE_PIT_SHAPE_CLAUSES；下面各行是 T363 初始线的历史注释，现行线以常量与单测为准）。
    //   ★T363 修订（2026-12-17，PT207）：初版窗口过短→首帧即触发 693 回合（ROI 2.62%），先加长「形态形成窗口」：
    //   tokenAgeSec >= 90（T363 续三 PT212 回退延后分支：PT211 曾放宽 45s 提前于早段触发，五窗 A/B 早段 80 回合 ROI −2.5% 且低价切分全负；保留 PT207 延后分支）
    //   athVsLaunchPct <= 500（T363 续五 PT214 用户裁定：age90 延后分支高买上限——历史最高相对发行价 >5 倍不再触发；淘汰段净负、保留窗口内 ROI 提升）
    //   actTotalBnb >= 1.4（10s）∧ actTotalBnb30s >= 2.5（30s）∧ actTotalBnb60s >= 4（60s 窗口累计成交）
    //   actTradesPerSec >= 1.5（10s 窗笔速）∧ actTradesPerSec30s >= 1.5（30s 窗笔速——瞬时爆发放行/持续笔速）
    //   blockGapLe1Pct16 >= 80 ∧ blockGapLe1Pct64 >= 60（16/64 间隔窗块连续性）
    //   bundle2WalletBnbShareWin32Pct >= 60（最近 32 个已闭合买入块的同块 ≥2 钱包买额占比——16 块窗加长版）
    //   firstBlockBuySupplyPct < 25（首块买入占总供应量上限，防首块暴拉；T376 放宽 20→25；MMY 9.25% 过）
    //   tradedBlkWin60s >= 16（近 60s 有交易块数——30s 窗加长版；上限 70 由窗口自身替代）
    //   minMaxBlockSpan >= 8（有交易块末价链最低↔最高价块跨度；滚动 40 块原料）
    //   priceVsMean180Pct >= 10 ∧ chg30Pct >= 0（滚动价格位置：现价高于近 180s 均笔价 10% 且近 30s 不跌——
    //     currentVsLaunchPct∈[80,200] 的非发行锚替代；不再要求 launch 窗捆绑簇占比 <=40——MMY 为 78.26% 会误杀）
    // policy 初版 = 全豁 + 塞单门（同旧强势做市币类型；不挂普通做市币 17 条帧门——其中 maxBlockBuyBnb / maxBlockBuyBnb 等
    // 全史锚定臂对后段票结构性误杀：SFM 首帧被 mm_fast_block_pull+mm_big_block_buy 拒、MMY 被 mm_tail_quiet 拒）。
    // ★T363 续（2026-12-17，PT208）：参考高点站住臂（high_hold_retail）的「policy skip + factorCheckArmActivate 显式门臂」优化路径：
    //   复盘修订版 P31 309 个已成交信号/297 回合：三臂 mm_heavy_sell_pressure（卖压偏重）、mm_exact_roundtrip（原数买回原数卖回）、
    //   mm_famous_heavy（famous 买前参与过重）并集命中 215/309（70%），其合计 pnl ≈ −0.043 B；留下 94 票胜率 44% / 净 +2.301 B / ROI 12.2%
    //   （未过滤前 36% / +2.258 B / 3.65%），两正例 SFM 与咩咩羊均不被三臂命中；high_hold 系列臂不适合后段（60s_band/mean180 几乎全命中），
    //   上涨趋势因子（priceVsMean180Pct/chg30Pct/priceMa60SlopePct）有区分度但作硬条件会误杀正例且增益弱于三臂 → 先只挂三臂。
    // T363 续五落定（PT215，2026-12-17 用户裁定「这一臂很好，先落吧，然后再慢慢优化」）：active:true 缺省激活。
    {
        id: 'market_maker_late_pit',
        active: true,
        label: '做市币-后段做市-每块有交易-同块钱包成对买入-台阶式拉盘-中途回调次低价坑',
        condition: MM_LATE_PIT_CONDITION,
        policy: {
          factorCheckArms: 'skip',
          // T363 续（PT208）显式激活三条做市门臂（参考 high_hold_retail 优化路径；拦截=触发帧当场拒）
          // PT217（2026-12-17 用户裁定）：删 mm_heavy_sell_pressure（卖压偏重不适用于后段做市币）→ 两臂
          // PT334（loop/case-20261224-1510Z-e4c91686 G1 combo）：末位追加既有显式激活臂 mm_early_huge_block_buy（10→11 臂）
          factorCheckArmActivate: ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_early_huge_block_buy'],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
    },
    // ── T244 活跃度三类型（2026-11-26 用户指令「之前的 normal，改为因子实现后，需要拆分，
    //    活跃度高/中/burst 在当前需要对应 3 个 point Type，这样有利于分开进行优化」）──
    // 定位：把 Jev 退役后「一律 normal」的普通通路按**触发时刻 FA 因子**的活跃度拆成可
    // 分别优化的桶。排在全部形状类型之后（形状类型优先认领）、normal 之前；三者 policy
    // 全部 = {}（与 normal 同一份全门语义）——本次只拆分类、零行为变化，后续按桶分别
    // 调门/调腿。线值=Jev 活跃度题的参考线直译到 FA 窗口键（非拟合：标定集仅 1361 个
    // 带标签信号，拟合线不跨窗）：
    //   高：临近买点 30s 成交额 ≥0.99 BNB（≈2 BNB/分钟——Jev「临近段吞吐可观 ≥2~3 BNB/
    //       分钟」线）∧ 近 10s 独立交易者 ≥4；
    //   中：≥0.49 BNB（≈1 BNB/分钟——Jev「金额死寂 <1 BNB/分钟」线）∧ 独立交易者 ≥2；
    //   burst：≥30s 完全静默后秒级买入涌入（Jev「停滞突发波」形状；静默阈 30s=CD422
    //       burst 族同线；波 ≤30s ∧ 波内买 ≥0.29 BNB ∧ ≥3 笔 ∧ 波内卖 <0.049——纯买涌入）。
    // 类整数线纪律：1.0/0.5/0.3/0.05 → 0.99/0.49/0.29/0.049。
    // 排序 高→中→burst：吞吐达高/中线的强 burst 归高/中（Jev 里 high|burst 走 high_skip、
    // mid|burst 走 mid_full 同理），burst 桶只认领吞吐在中线以下的「沉寂后小涌入」。
    // 落不到三类的 = normal 兜底（≈ Jev 的 low / 极少数 ultra / 因子缺席）——Jev 时代
    // low 被 AF1 拒买，因子代放行；要单独处置低活跃面时优化 normal 桶即可。
    // 标定（1361 个 Jev AF1 带标签信号 × 触发时刻因子，182 act-calib）：T30 对
    // low vs 非 low 的 AUC 0.89~0.93；high vs mid 是连续谱（单因子 AUC 0.6~0.7），三类
    // 总一致约 61%（high 召回 67% / mid 47% / low 68%）——档位语义按本表线值重新定义，
    // 不以复刻 Jev 标签为目标。
    // T272（2026-12-01）：上面「落不到三类的 = normal 兜底」里的低活跃面已立成明确类型
    // activity_low（见下方类型注释）——normal 只剩「因子缺席 / 未归入任何类型」的兜底。
    // T272（2026-12-01 用户指令「那普通点位是不是就是 价格低的低活跃度点位？能否给它搞一个
    // point Type，尽量不要有点位划分不到已经设定的类中」+ 定义「价格低的低活跃度点位（也非
    // burst）」+ 三选一裁定「只加一类」）：把兜底 normal 里「真·低活跃度」的那一面立成明确类型。
    // 判据 = (中活跃度线的**未达线**两臂 OR：买前 30s 成交额 <0.49 BNB，或近 10s 独立交易者 <2)
    // AND (**显式**非 burst 补集臂)。高 / 中活跃度由判据本身排除（未达中线即不可能达高 / 中线，
    // 线值同 ACTIVITY_LINES）；burst **不靠排位排除**——用户追加裁定「不仅仅是优先级，也设定因子
    // 将 burst 排除在外吧，因为 burst 有可能下掉（任何一类都在未来都有可能下掉或者不激活）」：
    // burst 五键全满足的票，即使 activity_burst 被停用 / 下掉，也不进本类型（落 normal 兜底）。
    // 补集臂由 BURST_LINES 生成（逐子句取补 + IS NULL 臂），与 burst 判据共用线值。
    // policy = {}（与 normal 同一份全门语义）：只换标签、买卖零行为变化，后续按桶分别调门 /
    // 调腿（T244「只拆分类」同款）。低活跃度两臂不写 IS NULL 臂：两键都缺席时两个比较恒 false
    // → 落回 normal 兜底（宁走兜底不误配）。价格域不写进判据：全部买腿已限定在
    // currentVsLaunchPct ≤ +28.5% 域内，其余类型判据同样不写价格（「低价票」只在 label 里）。
    // 画像（集合基线 f65ff2fb，2026-12-01；类型加之前的 normal 桶 = 1,716 票 / 成交 59 /
    // ROI 21.25%）：判据命中成交票 59/59、全部票 1,715/1,716（剩 1 张 = fpRetry 重评快照
    // 错位的异常票，未成交）——兜底桶实际清空。桶里 70% 之前有 ≥30s 沉寂（没到 burst 线的
    // 弱涌入：成交 46 票 ROI 25.48%，占桶内 93% 利润；无长沉寂 13 票 ROI 6.27%）；分档与否
    // 用户裁定先不拆。
    {
        id: 'unfired_low_activity',
        // T356（2026-12-17 用户「未火低活/独舞 两个买入臂也改为不激活」）：缺省停止激活（分类跳过；未火低活形状的信号落 normal 丢弃；判据/policy 留档，实验级 --point-types 可再启用）
        active: false,
        // T280 改名（用户裁定「把 point type 由 低活跃度 改为 尚未过火的低活跃度票」）：分类判据加
        // `athVsLaunchPct < 80`（T205 isColdStage 同线）——「尚未过火」进分类，不再靠门层 T205 隐藏条件二分
        label: '尚未过火的低活跃度票：成交稀疏、发行以来从未大涨（也非 burst 涌入）',
        condition: `(actTotalBnb30s < ${ACTIVITY_LINES.midBnb} OR actTraders < ${ACTIVITY_LINES.midTraders}) `
            + `AND (${NOT_BURST_CONDITION}) `
            + `AND athVsLaunchPct < ${ACT_STAGE_HOT_MIN_ATH_VS_PCT} `
            + 'AND tradeCount <= 35',
        // T281 第一刀（2026-12-01 用户裁定「第一刀，先砍 tradeCount 大于 35 的，交易数太多，
        // 不符合冷寂发育未火票」——20 张差票桶内分析 H3「非低调」组全史笔数中位 36 vs 盈利 24
        // 分离最强；tradeCount 分桶 [15,25) 34.5% 甜蜜点、[35,∞) 递减）：判据加 `tradeCount <= 35`
        // （null=无证据不冒充低调 → 落 normal 丢弃，IS NULL 纪律同前）。>35 的票落 normal 丢弃。
        // T280：类型内关闭 FP act_low 臂（用户裁定「把低活跃度的因子门在这个臂里头关闭」）——分类已声明
        // 「尚未过火」，act_low 拦截对该形状是重复且矛盾的条件（改造前靠 T205 让位实现同一效果，纯语义收口；
        // 对未火过票行为零变化）。其余 FP 臂（pvp/对倒族/famous 等）与 AF/cheat/BP 照走
        // T282：激活 FP59 crowd_buy_in（买前涌入钱包过多）——用户 H1 假设「临买入有一波
        // 密集成交（钱包多）」的落地；线值 12=全局臂常量（分布 p90 外）。unfired 桶 crowd
        // 中位 2、线 12 只拦极端蜂拥（误伤面≈0）；引擎验证见 T281 后续 A/B
        // T285（2026-12-01 用户裁定「臂肯定要在 unfired 激活，不在 steady 激活」+「这个迭代跟 steady 没关系，
        // 只是借助它的理念」）：FP60 rise_leg_absent（riseLegSec==0 ∧ fallLegSec>0 买点正在下跌腿）在
        // unfired 激活——借 steady「必须在上涨腿里」的理念。证据=本桶（PT104 幸存 51 票）：命中 10 票
        // 胜率 20%/大亏 50%/三窗全负/0 大赢家、Σ −0.186。crowd_buy_in 保留（零拦截无害）
        // T289（2026-12-02 用户裁定「激活」）：FP62 spike_end_entry（买点是上涨腿的最后一跳——买入前最后 3 秒完成的
        // 涨幅占当前上涨腿 ≥50%，FA riseLegTailJumpSharePct）在 unfired 激活（叠加式）。依据=本桶执行交易的票：
        // 现行 43 张里占比 ≥50% 的 8 张 3 胜 5 大亏（全部大亏）、<50% 的 35 张 0 大亏；引擎对拍（69 票集合）
        // ROI 27.86% → 29.96%、净额 −0.06 B、大亏 5 → 2。⚠steady 不激活（用户裁定「持续上涨臂不在这里改」）——
        // 被拒信号经 fpRetry 重评重新分类成 steady 的那一条路留着。
        policy: { factorCheckArmExempt: ['act_low'], factorCheckArmActivate: ['crowd_buy_in', 'rise_leg_absent', 'spike_end_entry'] },
    },
    // ── T317 高点站住的散户票（2026-12-14 用户裁定）──
    // 理念（用户原话）：「价格拉升到一个位置，不会跌穿一个市值，或者一个增长幅度（持平，慢跌，
    // 微涨均可），而是持续的长时间站住一个较高的位置。这个臂，主要针对有用户高认可度的票，
    // 这种票没有流动性提供方，拉盘往往比较慢，也有可能会出现停滞。如果是散户票并且拉盘很快，
    // 则非常容易高点接盘，就不参与了。高点站住较久意味着散户认同度高，而高点站住较久这个点位，
    // 往往也更加合适买入。」（样例：Troll 0x9115…7777 / 羊墩墩 0xb0b6…7777 / 默 0x7b2e…7777 / QBIT 0x470c…7777）
    // 两阶段路线：阶段一先以金狗 190 集合（afd3c34f）构建高召回、与普通做市币互补的基线臂；
    // 阶段二再在四市场窗（w1/w2/w3 + 留出窗 w4）迭代因子门与线值追求高胜率与收益率。
    // 判据（与主包 P27 专属买腿逐字同文）：
    //   ① tokenAgeSec >= 180：至少走过 3 分钟（与开盘 10~30s 做市节奏错峰；不设上界以兼容慢热/停滞票；
    //      带明确下界严格遵守红线 14——FA preFilter 并集下界 3s/15s 不变）
    //   ② minMcap180s >= 10：过去连续 180s（含进入窗口时刻的延续价）从未跌穿 10 BNB（≈$7.5K）市值底线
    //      （FA 同步暴露 minCurVs180sPct / minMcap300s / minCurVs300sPct，阶段二可零 FA 改动调底线/窗长）
    //   ③ relTrades180s >= 6：站住 3 分钟内至少 6 笔可靠成交（排零交易高位死尸冻结，同时容忍 30~90s 停滞）
    //   ④ marketCap <= 25 ∧ actTotalBnb30s <= 4.5：买点市值上限 ∧ 不追 30s 爆量脉冲
    //      （T317 续曾收紧到 16——用户「不是高位横住，而是普通的位置，性价比高的位置入场」；T317 续二
    //      用户看完 A/B 后裁定放回 25：「根本问题并不是市值多高，或者说市值这一刀等优化到最后再砍吧」）
    //   ⑤ holdersExDust >= 15：真实持币散户共识下限
    //   ⑤c (famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1)（T317 续六 / PT169）：买点之前 famous 名单或聪明钱名单里
    //      至少有一个钱包买过——用户「这种所谓长期价格立住的票，正常的，不可能没有 famous/聪明钱参与的，如果没有，
    //      一般就是票不正常」→ 看完 15 张零参与票后裁定「形态非常差……干掉」。单调累计键=写进触发层即「名单钱包进场前不买」。
    //      ★数据与假设方向相反、用户知情按形态裁定：零参与 177 回合胜率 45.8% / ROI 5.00%（≈整体 5.03%），
    //      最差 25 名里零参与只 3 张；拦后 ROI 持平、胜率 −2.1pt、净额 −1.77 B（两名单缺席=恒拒）。
    //   ⑤b (maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027
    //      OR postSweepMedBlockBuyBnb IS NULL)（T317 续四 / PT168，三条同时成立才拒）= 「一个 20~35 钱包的块把筹码
    //      扫走，然后这伙人拿着不卖、用小单把价格托住」模板（2026-12-14 用户点名 币安英雄 / GOAT / 宝贝狗 / 团结）：
    //      ① 扫筹块=同块买入钱包数最大值 ≥15；② 拿着不卖=该块钱包当前净持仓占流通 ≥50%；③ 用小单托价=该块之后
    //      每块买入额中位数 ≤0.027B（亏票 0.007~0.021B、同模板赢家 ≥0.0335B，线取空档）。
    //      ★「极少的 block 贡献巨大比例的总涨幅」按字面落不了（本臂主流形态：单块占总涨幅中位 34%、前两块 ≥50%
    //      占 64% 带着本臂 69% 利润）；分开亏赢的是「托价单的大小」——同模板赢家扫筹后每块还有 0.034~0.30B 买盘。
    //      ③ 非单调（后续大单会抬高中位数）→ 写进触发层=「小单托价期间不买」；键缺席（之后无买入块）=不拒。
    //   ⑥ firstBlockBuySupplyPct < 29（T317 续三 / PT167）：拒绝「第一个 block 直接拉起来拉很高」形态
    //      （30 钱包同块扫走 30%~39% 总供应量或大单首块直接拉高；首块闭合永久锁死、不随时间稀释、写进触发层零推迟）
    //   ⑦ anchorTickIsBuy == 1 ∧ chg5Pct >= 0 ∧ (fallLegSec < 15 OR fallLegSec IS NULL)：买点这一刻不在跌
    //      （T317 续：近 5 秒价格不跌——持平 / 慢涨 / 急跌后已回稳都放行，只有「此刻还在跌」排除；
    //      用户「买入点位不能是暴跌中」）∧ 不在持续下跌腿中接飞刀
    // 排位：unfired_low_activity 之后、normal 之前（全部现行激活类型之后，不抢现行类型的票；T315/T321 三类型已删）。
    // active:false（试验期默认不激活，实验级 --point-types 开启）。
    // policy：全豁免 + 塞单门（中高位票不能走 BP 28.5% 常规位置门，停滞票不能走 AF 低活跃门；阶段二再按需往
    //   factorCheckArmActivate 加显式激活臂）。
    // Golden G1（loop-20261224-wp-g1，2026-12-24 Lead 决定 active:true 以便引擎 A/B 直接启用）：
    // 安静站住·低换手（成熟低位低换手）——重分类式新类型（无专属触发腿、无新 FA 键/门臂）。
    // 排位：unfired_low_activity 之后、high_hold_retail 之前（命中本条件时优先重分类到本类型；
    //   早于它的 rhythm/organic/HMCT/regular/confirm/late_pit 等不受影响）。非做市类型（不进任何 MM 清单）。
    // policy：全门直通（factorCheckArms:'skip' + 显式激活臂 / actFront:'pass' / cheatCheck:'skip' /
    //   buyPoint:'skip'——Boss 裁定激进拆门：stuffingOnly 仍会拦掉 wp 金狗「猫神」+1228%）。
    // P-20261224-0440Z A1 Round2（PT331 / FP182）：factorCheckArmActivate 加入 quiet_hold_mcap_low
    //   （marketCap <= 15 拒）+ quiet_hold_top2_concentrated（top2HolderCircPct >= 20 拒）；保持 skip/pass/skip/skip 不变。
    // P-20261224-0440Z-r2a A1 refine R2-A（PT333 / FP183）：RH1/RH2 会杀 4 只大赢家（top2 20.19~41.07 / mcap 12.48），
    //   替换为仅单臂 quiet_hold_post_bigbuy_churn_high（tradesPerSecSinceFirstBigBuy05 >= 0.33 拒）；RH1/RH2 留档 dormant；
    //   保持 skip/pass/skip/skip 不变。
    {
        id: 'quiet_hold_low_turnover',
        active: true,
        label: '安静站住·低换手（成熟低位低换手）',
        condition: QUIET_HOLD_LOW_TURNOVER_CONDITION,
        policy: {
            factorCheckArms: 'skip',
            factorCheckArmActivate: ['quiet_hold_post_bigbuy_churn_high'],
            actFront: 'pass',
            cheatCheck: 'skip',
            buyPoint: 'skip',
        },
    },
    {
        id: 'high_hold_retail',
        active: false,
        label: '高点站住的散户票：拉升后长时间不跌穿市值底线、非快拉接盘',
        condition: 'tokenAgeSec >= 180 AND minMcap180s >= 10 AND relTrades180s >= 6 '
            + 'AND marketCap <= 25 AND holdersExDust >= 15 '
            + 'AND (famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1) '
            + 'AND firstBlockBuySupplyPct < 29 '
            + 'AND (maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 '
            + 'OR postSweepMedBlockBuyBnb > 0.027 OR postSweepMedBlockBuyBnb IS NULL) '
            + 'AND actTotalBnb30s <= 4.5 AND anchorTickIsBuy == 1 AND chg5Pct >= 0 '
            + 'AND (fallLegSec < 15 OR fallLegSec IS NULL) AND riseLegAmplPct >= 7',
        policy: {
          factorCheckArms: 'skip',
          // T317 续七（PT172 / FP84）两条显式激活因子门臂：冲高后流动性缩水 + 买前长断档；续八（PT176 / FP87）60 秒涨幅倒 U 带；续九（PT179 / FP90）近 180 秒均价升水过高
          // T344（PT188）追加两条：原数往返微单撑线 high_hold_thin_roundtrip + 高市值低换手空心 high_hold_thin_turnover
          // T345（PT188）移除 high_hold_machine_net_buy（机器名单 v2 1558 址下该键高端是正收益、全阈值域无负桶；代码留档休眠）
          // T348（PT190）追加 high_hold_ma60_deep_fall（priceMa60SlopePct < -15：买点前 1 分钟均价深跌后的反抽）
          // T349（PT191）追加 high_hold_near_peak_high_cap（marketCap >= 20 ∧ mcapFromPeakPct <= 20：高市值贴近峰顶＝高点接盘）
          factorCheckArmActivate: ['hhr_price_vs_mean180_low', 'high_hold_peak_dry', 'high_hold_long_gap', 'high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low'],
          actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
        },
    },
    // P-20261223-0157-epr-absorption-v2（loop-20261223-0157Z-sellpoint-crossarm）：EPR 卖后承接延伸——
    // 插在 high_hold_retail 之后、early_pullback_hold_refined 之前（同帧先认领以套其 policy；同帧 EPR 61% 属替换）。
    // trigger = EPR 结构 10 子句 + 卖后承接 4 子句 = 14 纯 AND / 0 OR；active:false 试验期。
    // policy armed allow-only 三臂 epr_abs_fall_stale + epr_abs_max_block_buy_wallets_low + epr_abs_mcap_from_peak_high（FP175），不继承 EPR 5 臂；无 premise；非做市类型（不进任何 MM 清单）。
    {
        id: 'epr_absorption',
        active: true,
        label: '首波后回落站住·卖后有承接（卖主释放后承接帧入场：EPR 结构+连续卖主块+块成交额+卖占比≤70+无小额捆绑砸盘）',
        condition: EPR_ABSORPTION_CONDITION,
        policy: {
            factorCheckArms: 'skip',
            factorCheckArmActivate: ['epr_abs_fall_stale', 'epr_abs_max_block_buy_wallets_low', 'epr_abs_mcap_from_peak_high'],
            actFront: 'pass',
            cheatCheck: 'skip',
            buyPoint: 'stuffingOnly',
        },
    },
    // T447 P-20261221-1208-early-pullback-hold-refined（2026-12-21）：首波后回落站住再启（强化）——
    // 强首波（athVsFloorPct>=100）→ 回撤 25~60% → 峰后最低可靠价站住 ≥15s 不破 + 自低点抬升 ≥2% →
    // 前期主升净买 ≥6 BNB / 首波买方 ≥65% 仍净持仓 / 再启买单 ≥0.1 BNB（anchorTickIsBuy==1）。
    // 排位：high_hold_retail 之后、normal 之前（全部既有类型之后，不抢现有类型）；active:true（Boss 落定 B，2026-12-22）。
    // policy：全豁 + 塞单门（触发帧 currentVsLaunchPct 中位 342.3%，100% > 常规位置门 28.5%；
    //   回落站住窗 AF1 low/ultra 会拒；新增过滤门臂=0，塞单门 eqWallets>=8 仍兜底）。
    {
        id: 'early_pullback_hold_refined',
        active: true,
        label: '首波后回落站住再启（强化）：强首波→回撤不破关键价格线/筹码留存/资金结构成立→再启买入',
        condition: EARLY_PULLBACK_HOLD_REFINED_CONDITION,
        policy: {
            factorCheckArms: 'skip',
            actFront: 'pass',
            cheatCheck: 'skip',
            buyPoint: 'stuffingOnly',
            factorCheckArmActivate: ['epr_rebound_chase_5s_high', 'epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump'],
        },
    },
    // P-20261222-0625-sellpoint-buy Round0e（E3 absorption）：承接反弹（early_sell_absorption_rebound）——
    // 插在 early_pullback_hold_refined 后、normal 前；active:false 试验期；非做市类型（不进任何 MM 清单/SPT mega_cap）。
    // 判据 14 纯 AND；policy 空 FP 臂；无 premise。
    {
        id: 'early_sell_absorption_rebound',
        active: false,
        label: '持续卖出后承接反弹再买入：连续卖主块后回弹买主块（早期非做市）',
        condition: EARLY_SELL_ABSORPTION_REBOUND_CONDITION,
        policy: {
          factorCheckArms: 'skip',
          factorCheckArmActivate: [],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
    },
    {
        id: 'normal',
        active: true,
        // T272：低活跃面已立成 activity_low——normal 只剩因子缺席 / 未归入任何类型的兜底
        label: '未归入任何类型（丢弃不交易）',
        condition: null, // null=兜底（前面全不中即普通）
        policy: {},      // {}=现行全门语义（FP 全臂→AF1→CD〔g23 规则集〕→BP 全链）
    },
];

/** policy 值域白名单（维度→合法值；改值域此处+头注同步） */
const POLICY_VALUE_DOMAIN = {
    factorCheckArms: ['cheatOnly', 'skip'],
    actFront: ['pass'],
    // T217 观测级门控：CD 门从三态结论门控改为规则集消费原始观测（'full' 退役——
    // g23=现行 G 语义等价迁移；g23NoSlowGrind=retail 差集；skip=跳 16 题）
    cheatCheck: ['g23', 'g23NoSlowGrind', 'g23NoE', 'skip'],
    buyPoint: ['stuffingOnly', 'skip'],
    // TPA 持仓因子门（2026-11-29 用户裁定重构：独立门段，链序 FP 之后）：唯一合法值
    // 'active'（缺键=skip=默认关，观察模式）。测试期开启=目标类型 policy 加本键。
    tpaCheck: ['active'],
};

// ── 内部：condition 一次性解析缓存（evaluator 无缓存，模块级 Map 防每信号重解析）──
const _evaluator = new ConditionEvaluator();
const _astCache = new Map();
function _astOf(type) {
    let ast = _astCache.get(type.id);
    if (ast === undefined) {
        ast = _evaluator.parseCondition(type.condition);
        _astCache.set(type.id, ast);
    }
    return ast;
}

// condition 引用因子提取（快照用——标识符 token ∩ 传入因子键集）
const _refCache = new Map();
function _refsOf(type) {
    let refs = _refCache.get(type.id);
    if (refs === undefined) {
        refs = [...new Set((type.condition.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [])
            .filter((t) => !['AND', 'OR', 'IS', 'NOT', 'NULL'].includes(t)))];
        _refCache.set(type.id, refs);
    }
    return refs;
}

/**
 * 启动防线（三防线同款）：全类型 condition 跑 validateCondition——未知因子/语法
 * throw 拒启（绝不静默恒真/恒假）。引擎 _resolveStrategyPack 在包携带
 * modules.pointType 时调用。
 * @param {Iterable<string>} factorKeys - FA getFactorKeys() 产物
 */
function assertPointTypesValid(factorKeys) {
    const known = new Set(factorKeys);
    // T319 续二：携带 premise 的类型做形状校验（confirmType 须是带判据的另一个类型 / timeoutSec 正有限 ≤60s；
    // 不带 premise 的类型零变化）——脏 premise 静默生效 = 仓位带着永不确认或永不超时的前提
    assertRegistryPremisesValid(POINT_TYPES);
    for (const type of POINT_TYPES) {
        if (typeof type.active !== 'boolean') {
            throw new Error(`[pointType] 类型 ${type.id} 缺 active 布尔字段（2026-11-25 起必填）`);
        }
        if (type.condition == null) continue;
        const ast = _evaluator.parseCondition(type.condition);
        const v = _evaluator.validateCondition(ast, known);
        if (v && v.valid === false) {
            throw new Error(`[pointType] 类型 ${type.id} condition 非法：${(v.errors || []).join('；')}`);
        }
        if (type.premise && typeof type.premise.confirmCondition === 'string') {
            const past = _evaluator.parseCondition(type.premise.confirmCondition);
            const pv = _evaluator.validateCondition(past, known);
            if (pv && pv.valid === false) {
                throw new Error(`[pointType] 类型 ${type.id} premise.confirmCondition 非法：${(pv.errors || []).join('；')}`);
            }
        }
        for (const dim of Object.keys(type.policy)) {
            if (dim === 'factorCheckArmExempt' || dim === 'factorCheckArmActivate') {
                // T217 FP 臂差集 / T253b skip 下显式激活臂集：非空字符串数组
                // （码域宽松——未知码=无害空操作）
                // PT310：factorCheckArmActivate 允许空数组（=无显式激活臂，等价缺键——Round0b 空 FP 臂诊断臂
                // mm_early_sellpoint_block）；factorCheckArmExempt 仍须非空（差集空数组无意义多为笔误）
                if (!Array.isArray(type.policy[dim])
                    || (dim === 'factorCheckArmExempt' && !type.policy[dim].length)
                    || !type.policy[dim].every((c) => typeof c === 'string' && c)) {
                    throw new Error(`[pointType] 类型 ${type.id} policy.${dim} `
                        + (dim === 'factorCheckArmActivate'
                            ? '须为字符串数组（元素非空字符串；可为空数组=无显式激活臂）'
                            : '须为非空字符串数组'));
                }
                continue;
            }
            if (!POLICY_VALUE_DOMAIN[dim]) {
                throw new Error(`[pointType] 类型 ${type.id} policy 携带未知维度 ${dim}`);
            }
            if (!POLICY_VALUE_DOMAIN[dim].includes(type.policy[dim])) {
                throw new Error(`[pointType] 类型 ${type.id} policy.${dim} 非法值 "${type.policy[dim]}"（可用：${POLICY_VALUE_DOMAIN[dim].join('/')}）`);
            }
        }
    }
    if (POINT_TYPES[POINT_TYPES.length - 1].id !== 'normal') {
        throw new Error('[pointType] normal 兜底类型必须位于阶梯末位');
    }
}

/**
 * T242 实验级激活覆盖解析（纯函数；引擎 _resolveStrategyPack 调用，启动防线同款 throw
 * 拒启——脏覆盖静默生效=实验跑的不是所配的类型集）。
 * @param {*} cfgPointTypes - 实验 config.pointTypes（undefined/null = 无覆盖段）
 * @returns {Object|null} null=无覆盖段；否则=覆盖表 {类型 id: 布尔}（仅实验列出的键）
 * @throws {Error} 形状非法 / 未知键 / 未知类型 id / 非布尔 / normal 停用 / 空覆盖
 */
function resolvePointTypeOverride(cfgPointTypes) {
    if (cfgPointTypes === undefined || cfgPointTypes === null) return null;
    if (typeof cfgPointTypes !== 'object' || Array.isArray(cfgPointTypes)) {
        throw new Error('[pointType] 实验 config.pointTypes 须为对象 {active: {类型 id: 布尔}, cardQuota?: {类型 id: 比例}}');
    }
    const unknownKeys = Object.keys(cfgPointTypes).filter((k) => k !== 'active' && k !== 'cardQuota');
    if (unknownKeys.length > 0) {
        throw new Error(`[pointType] 实验 config.pointTypes 携带未知键 ${unknownKeys.join('/')}（仅支持 active / cardQuota）`);
    }
    const active = cfgPointTypes.active;
    if (!active || typeof active !== 'object' || Array.isArray(active)) {
        throw new Error('[pointType] 实验 config.pointTypes.active 须为对象 {类型 id: 布尔}');
    }
    const ids = Object.keys(active);
    if (ids.length === 0) {
        throw new Error('[pointType] 实验 config.pointTypes.active 为空（无覆盖请删除该段）');
    }
    const known = POINT_TYPES.map((t) => t.id);
    for (const id of ids) {
        if (!known.includes(id)) {
            throw new Error(`[pointType] 实验 config.pointTypes.active 未知类型 "${id}"（可用：${known.join('/')}）`);
        }
        if (typeof active[id] !== 'boolean') {
            throw new Error(`[pointType] 实验 config.pointTypes.active.${id} 须为布尔，实际 ${JSON.stringify(active[id])}`);
        }
    }
    if (active.normal === false) {
        throw new Error('[pointType] normal 兜底类型不可停用——未命中任何类型的信号恒走 normal 全门语义，'
            + '停用只会丢分类留痕（要停的是各类型时 normal 恒保留）');
    }
    // 同段可选 cardQuota 一并校验（脏配额静默生效=实盘下单额不是所配额度，启动/克隆阶段拒启）
    resolvePointTypeCardQuota(cfgPointTypes);
    return { ...active };
}

/**
 * 实验级点位类型卡牌额度覆盖解析（2026-12-20 用户裁定：pointType 单独设置卡牌对应的额度）：
 * config.pointTypes.cardQuota = { 类型 id: 比例 }，比例为 (0,1] 的数——1=全额（缺省），0.5=一半交易额。
 * 不激活请用同段 active:false（卡牌配额 0 不允许，避免与激活开关语义混淆）。
 * 执行层只缩放买入金额（perCardBNB×cards×ratio / tradeAmount×ratio）；卡账本仍按腿 cards 记，
 * 保持卖腿 cards 比例语义不变（买半额后卖 1 卡仍是总持仓的 1/legCards）。
 * 纯函数；undefined/null/无 cardQuota → null（无覆盖=全额）；脏值 throw 拒启。
 * @param {*} cfgPointTypes - 实验 config.pointTypes
 * @returns {Object|null} null=无配额覆盖；否则 {类型 id: number(0,1]}
 * @throws {Error}
 */
function resolvePointTypeCardQuota(cfgPointTypes) {
    if (cfgPointTypes === undefined || cfgPointTypes === null) return null;
    if (typeof cfgPointTypes !== 'object' || Array.isArray(cfgPointTypes)) {
        throw new Error('[pointType] 实验 config.pointTypes 须为对象 {active: {...}, cardQuota?: {类型 id: 比例}}');
    }
    const quota = cfgPointTypes.cardQuota;
    if (quota === undefined || quota === null) return null;
    if (typeof quota !== 'object' || Array.isArray(quota)) {
        throw new Error('[pointType] 实验 config.pointTypes.cardQuota 须为对象 {类型 id: 比例(0,1]}');
    }
    const ids = Object.keys(quota);
    if (ids.length === 0) {
        throw new Error('[pointType] 实验 config.pointTypes.cardQuota 为空（无覆盖请删除该键）');
    }
    const known = POINT_TYPES.map((t) => t.id);
    const out = {};
    for (const id of ids) {
        if (!known.includes(id)) {
            throw new Error(`[pointType] 实验 config.pointTypes.cardQuota 未知类型 "${id}"（可用：${known.join('/')}）`);
        }
        const v = quota[id];
        if (typeof v !== 'number' || !Number.isFinite(v) || !(v > 0) || v > 1) {
            throw new Error(`[pointType] 实验 config.pointTypes.cardQuota.${id} 须为 (0,1] 的数（1=全额，0.5=半额；不激活请用 active:false），实际 ${JSON.stringify(v)}`);
        }
        out[id] = v;
    }
    return out;
}

/**
 * 有效激活表（纯函数）：注册表缺省 ∪ 实验覆盖 → 全注册表类型的布尔表。
 * @param {Object|null} override - resolvePointTypeOverride 产物
 * @returns {Object} {类型 id: 布尔}（注册表每个类型恰一键）
 */
function effectivePointTypeActive(override) {
    const out = {};
    for (const type of POINT_TYPES) {
        out[type.id] = override && Object.prototype.hasOwnProperty.call(override, type.id)
            ? override[type.id] === true
            : type.active !== false;
    }
    return out;
}

/**
 * T242 买腿↔点位类型绑定启动防线（纯函数，引擎 _resolveStrategyPack 调用）：携带
 * `pointType` 的腿必须是买腿、绑定注册表内非 normal 类型 id，且策略包启用了
 * modules.pointType（无模块=绑定无消费点）。
 * @param {Array<Object>} buyLegs - 策略包买腿
 * @param {boolean} moduleEnabled - 包是否启用 modules.pointType
 * @returns {Array<{index:number,priority:*,pointType:string}>} 绑定清单
 */
function assertLegPointTypeBindings(buyLegs, moduleEnabled) {
    const known = POINT_TYPES.map((t) => t.id);
    const bindings = [];
    (buyLegs || []).forEach((leg, i) => {
        if (!leg || leg.pointType === undefined || leg.pointType === null) return;
        const id = leg.pointType;
        if (typeof id !== 'string' || id === 'normal' || !known.includes(id)) {
            throw new Error(`[pointType] 买腿[${i}]（P${leg.priority ?? '-'}）pointType 绑定非法 ${JSON.stringify(id)}`
                + `（须为注册表内非 normal 类型 id：${known.join('/')}）`);
        }
        if (!moduleEnabled) {
            throw new Error(`[pointType] 买腿 P${leg.priority} 携带 pointType 绑定 ${id} 但策略包未启用 modules.pointType——`
                + '绑定无消费点（腿↔类型绑定依赖类型路由），拒启');
        }
        bindings.push({ index: i, priority: leg.priority, pointType: id });
    });
    return bindings;
}

/**
 * 点位类型分类（纯函数，信号 fire 时刻 FA 因子表求值——回测/虚拟/live 三态同源）
 * @param {Object} factorResults - fire 时刻 FA 因子表（与腿条件同一张表）
 * @param {Object|null} [activeById] - T242 有效激活表（effectivePointTypeActive 产物；
 *        省略=注册表缺省，存量调用零变化）
 * @returns {{type:string,label:string,policy:Object,version:string,snapshot:Object}|null}
 *          null=未启用模块（调用方=全现行）；normal 兜底恒非 null。
 */
function classifyPointType(factorResults, activeById = null) {
    for (const type of POINT_TYPES) {
        const active = activeById && Object.prototype.hasOwnProperty.call(activeById, type.id)
            ? activeById[type.id] === true
            : type.active !== false;
        if (!active) continue; // 未激活类型（注册表 active:false / T242 实验级停用）：不分类不生效
        if (type.condition == null) {
            // normal 兜底：snapshot 取空（无引用因子）
            return { type: type.id, label: type.label, policy: type.policy, version: POINT_TYPE_VERSION, snapshot: {} };
        }
        let hit = false;
        try {
            hit = _evaluator.evaluate(_astOf(type), factorResults) === true;
        } catch (_e) {
            hit = false; // 评估异常=不命中（宁走 normal 不误配策略——fail-safe 方向=现行门链）
        }
        if (hit) {
            const snapshot = {};
            for (const k of _refsOf(type)) {
                if (k in factorResults) snapshot[k] = factorResults[k];
            }
            return { type: type.id, label: type.label, policy: type.policy, version: POINT_TYPE_VERSION, snapshot };
        }
    }
    return null; // 不可达（normal 兜底恒在）
}

module.exports = {
    POINT_TYPE_VERSION,
    EARLY_PULLBACK_HOLD_REFINED_CONDITION,
    EPR_ABSORPTION_CONDITION,
    MM_EARLY_ORGANIC_ABSORPTION_CONDITION,
    MM_EARLY_SELLPOINT_BLOCK_CONDITION,
    MM_EARLY_SELLPOINT_FAMOUS_CONDITION,
    MM_EARLY_SELLPOINT_PEAKCAP_CONDITION,
    MM_EARLY_SELLPOINT_EFFECTIVE_BUY_CONDITION,
    MM_EARLY_ABSORPTION_REBOUND_CONDITION,
    MM_EARLY_SELLPOINT_CONDITION,
    EARLY_SELL_ABSORPTION_REBOUND_CONDITION,
    QUIET_HOLD_LOW_TURNOVER_CONDITION,
    MM_REGULAR_PIT_CONDITION,
    MM_EARLY_CONFIRM_CONDITION,
    MM_ORGANIC_MOMENTUM_BASE_CONDITION,
    MM_EARLY_ORGANIC_MOMENTUM_CONDITION,
    HIGH_MOMENTUM_COOL_TURNOVER_CONDITION,
    LATE_PIT_SHAKEOUT_RECLAIM_CONDITION,
    deriveEarlyConfirmCondition,
    // T305：持续上涨形状的判据与 policy 单一真相源（供单测对锁：子集类型 ≡ 本常量 + 一条子句 / policy 全等）
    STEADY_TREND_CLIMB_CONDITION,
    STEADY_TREND_CLIMB_POLICY,
    STEADY_ONLY_ARM_ACTIVATE, // T313 续二十五：仅持续上涨一个类型激活的显式激活臂（单测对锁用）
    POINT_TYPES,
    // T272：活跃度 / burst 线值单一真相源与其生成产物（供单测对锁）
    ACTIVITY_LINES,
    BURST_LINES,
    NOT_BURST_CONDITION,
    classifyPointType,
    assertPointTypesValid,
    resolvePointTypeOverride,
    resolvePointTypeCardQuota,
    effectivePointTypeActive,
    assertLegPointTypeBindings,
};
