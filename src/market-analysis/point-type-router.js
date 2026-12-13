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
const POINT_TYPE_VERSION = 'PT158'; // PT158=T313 续三十三 普通做市币 policy 因子门激活清单追加第九条臂 mm_holder_stall（持有人增长停滞 holderTrendMedianUp==0；2026-12-13 用户「如果持有者不涨，这个票大概率是不行的」——做市币死单五条否证线索之后唯一有机制支撑的高精度信号，三窗 MedianUp==0 的 9 回合 8 亏 Σ−0.35B）；PT157=回退 PT156（T313 续三十二 anchorTickIsBuy==1 三窗否证：241 票 +11.1805B/胜率 39.4%/ROI 19.47% vs PT155 基线 250 票 +12.0229B/40.0%/20.38%——三窗逐窗全负，少买 9 票避掉的不是死单而是正期望票、推迟到下一笔买入 tick 抬高买点；2026-12-13 用户裁定「回退，不落 PT156」）——内容 ≡ PT155；PT156=T313 续三十二 普通做市币判据加 anchorTickIsBuy==1（「把买入触发局限于买入这一笔」——2026-12-12 用户 review 死单 YES/COME/MEME 三票 fire tick 均落在卖出后裁定「这个得用回测的方式测测试，对拉高砸盘票可能能避免买入，对其它成本略高但还好」；语义=其它 11 子句都满足时还要最新一笔 tick 是买入才触发；三窗回测否证后回退）；PT155=T313 续三十一 普通做市币 curVs 上界收窄 600→200（三窗 125 回合分桶：200~300 段 8 票 7 亏 1 赢 −0.20 B / 中位 −28.2% 明显负区间、300+ 仅 2 票噪声——200 是甜点〔150~200 有 +217%/+257%/+215% 大赢〕与坑〔203 起连续亏到 −57%〕的清晰分界；2026-12-12 用户裁定「200-300 是非常明显的负区间，把阈值调整一下」）；PT154=T313 续三十 回补臂与持续上涨家族 curVs 域收窄（downtrend_recovery_reentry curVs<=120→<=100——三窗回补 4 张 curVs>100 的票 3 亏 1 赢且 3 亏是全窗最重、静态砍掉净 +0.062 B；持续上涨家族〔steady/smart_money/弱庄 判据同文〕curVs 域 30~70→40~60——三窗 147 回合分桶实证 40~60 甜点 ROI 23.5%、两端 30~40/60~70 白干 ROI ~2%、60 是甜点〔55~60 胜率 73%〕与坑〔60~65 胜率 19%〕的清晰分界；2026-12-12 用户裁定「把头部/尾部都砍掉一部分」）；PT153=T313 续二十九 高活跃度回调类型关闭（high_activity_pullback_low active:false——三窗基线 PT152 仅成交 2 票全亏 −0.0429 B、w3 样本外零触发、触发即追高全亏；2026-12-12 用户裁定「去掉这个买入臂」）；PT152=T313 续二十八 断流后新窗 w3（2026-12-10 00:25Z ~ 12-12 04:30Z，52.07h 样本外）四窗全量验证后，回退持续上涨家族两条显式激活臂 steady_big_order（PT148，w3 领拒 18 张 v110 实买票原盈 +0.3520 B）与 steady_low_density（PT149，w3 独拦 4 票 3 盈 1 亏原盈 +0.2149 B，叠 w2 −0.0429 B 连续两窗净负）——用户 2026-12-12 裁定「1.那就「单做市缺省」；2.steady_low_density/steady_big_order 那就先回退（不激活）」。两臂代码/门行在因子门 FP80 原样保留（算了只展示不拦，休眠态，随时可重开），持续上涨 / 聪明钱持续上涨 / 疑似弱庄三份清单恢复逐字相同 = 家族公共 15 条，STEADY_ONLY_ARM_ACTIVATE 置空 []；普通做市币 8 臂与单做市缺省不动；策略包 v112 不动。PT151=T313 续二十七 普通做市币类型的因子门激活清单追加一条臂 mm_burst_then_dry（短时突拉后流动性消减 maxBlockBuyBnb>=1.41 ∧ postPeakLiqPct<15——一个区块的买入总额把价格短时顶上去、峰值那一秒之后每一秒的成交额只剩峰值的不到 15%；2026-12-11 用户看完 LOOP 0xbea9b8e531b1e09f136fdae080915b688d5f7777 的买点后「A/B 同时满足我认为就是一个短时间上涨后流动性消减，把 A/B 同时满足 落成一个门吧」；七条 → 八条、本臂末位；PT150=没有进 main 的对拍版本号——T313 续二十六 的 182 本地对拍提交 ab/t313x26-afpass 给 unfired_low_activity 的 policy 加 actFront:'pass' 时用过，三个对拍实验行的 strategyResolved 里记着它；该案裁定不落〔注册表不动〕，号不回收）；PT149=T313 续二十五 持续上涨类型追加「参与密度低」显式激活臂（买点前 10 秒每 1 B 成交额的独立钱包数 <=6.74——成交由少数钱包贡献、没有散户参与，与大单买入同族；2026-12-11 用户「“actTradersPerBnb <= 6.74” 可以先落一个门」；★仅持续上涨一个类型激活——聪明钱子集类型与弱庄条目的清单不带，自此三份清单不再逐字相同：聪明钱 ≡ 弱庄 = 家族公共 16 条，持续上涨 = 家族公共 16 条 + 仅持续上涨 1 条〔模块级 STEADY_ONLY_ARM_ACTIVATE〕）；PT148=T313 续二十一 续 持续上涨 / 聪明钱持续上涨 / 疑似弱庄三个类型的因子门激活清单各追加一条大单买入臂（买点前 5 分钟买入额 ÷ 捆绑有效实体数 >=0.168 B——买入额度大而整体活跃度不好，参与者往往是弱庄；2026-12-11 用户「落这一个门吧」）；PT147=T313 续十八 普通做市币类型的因子门激活清单追加两条点位形态臂：mm_fast_block_pull（区块角度拉盘过快 tradedBlkChg10Pct>=50）+ mm_pulse_leg（上涨腿一跳成形 riseConcentrationPct>=98）；2026-12-11 用户「从区块角度（不是时间角度），拉盘速度过快的一批币，很容易高点接盘」+「进行继续优化吧」；PT146=T313 续十七 普通做市币类型的因子门激活清单加第五条臂 mm_pure_pair_share（同块成对买入占比过高：bundle2WalletBnbSharePct>=92；2026-12-10 用户问「同块 ≥2 钱包一起买的占累计买额 ≥92% 这个策略，回测了吗？」）；PT145=T313 续十四 普通做市币（market_maker_regular_pit）类型 policy 的因子门激活清单由两条臂补成落库计划里的四条臂：+ 巨大购买块 mm_giant_buy_block（FP73）+ 大单钱包已出货 mm_big_buyer_dumping（FP74）（2026-12-10 落地当晚补齐——首版只带最后一轮对拍变体的两条臂；四臂是 docs/当前最优买卖策略.md 里写明的落库计划；两臂 vs 四臂在新三窗上的对照见交易台账 T313 续十四）。PT144=T313 做市识别两版并存落地（2026-12-10 用户「整理一下当前正在回测的策略，老的做市臂不要删除，可以给一个"强势做市币"的名字，然后再增加一个新的 普通做市币 买入臂，也就是正在迭代的新做市臂」）：旧类型 market_maker_rhythm_pit 改名「强势做市币」+ active:false（判据不动留档），新增 market_maker_regular_pit「普通做市币」（判据=对拍变体 a2g80f20_sp110_b70_not10，缺省激活，专属腿=主包末位 priority 26）；卖侧做市专属逻辑两个类型都认（market-maker-types.js）。PT143=T313 续十三 续二 信念坑（famous_conviction_pit）类型关闭：active:false（2026-12-10 用户看完六个实验 13 次成交〔10 张不同的票〕全部亏损的信号页后裁定「那就关闭这一臂吧」）——分类跳过、回落后续类型走正常门链；条目〔判据/policy〕保留，实验 config.pointTypes.active 可按实验重新启用。PT142=T313 续十三 famous 冷寂坑（famous_holder_cold_pit）与信念坑（famous_conviction_pit）policy 显式激活「前期买家已跑光」臂 prior_buyers_gone（买点前累计买入 ≥0.03B 的钱包 ≥5 个、其中仍持有的占比 <25% → 因子门当帧拒；案源 阿喵特拉斯 0x5b4c79aa…7777；2026-12-10 用户「好，改吧」；FP75）；PT141=T315 续十三 均匀释放类型（even_liquidity_release）policy 加显式激活臂 recent_buy_surge（买点前最近 20 笔成交里的买入额 ≥2.8 B → 因子门当帧拒；2026-12-09 用户「第一条先做成因子门臂，跑对拍看看」；FP72）；PT140=T315 续七「流动性均匀释放」子类型（even_liquidity_release，active:false——2026-12-09 用户拆分前期流动性充裕臂：原臂四子句 + 入场市值 ≥10 B + 峰后流动性比 ≥25%；基线版不带三条亏损标记；排 early_liquidity_entry 之前）；PT139=T315 前期流动性充裕·低位入场类型（early_liquidity_entry，active:false——2026-12-09 用户裁定「不去纠结流动性的来源」：涨 ≥60% ∧ 大户∪捆绑买额占比 ≥30%（低门槛）∧ 累计买额 ≥1B ∧ 票龄 ≥5s，满足即买；policy 正常门链；排 unfired 之后 normal 之前）；PT138=T305 聪明钱买过的持续上涨独立类型（观测拆分，买侧零行为变化）；PT137=T304 dev 自买未清仓（做市判据子句 + steady/弱庄显式激活臂）；PT136=撤回 PT135：downtrend_recovery_reentry 恢复 active:true（2026-12-05 用户「撤回下线吧」——PT135 的下线依据出自逐笔配对脚本的丢笔 bug〔连续两笔卖出丢第二笔，三窗少计 4.17B〕；引擎 FIFO 口径本臂 33 轮 +0.6026B，PT135 三窗实测下线后逐窗变差合计 −0.9229B。PT135 存在于历史但不再有效）；PT134=T299 续六 做市买入规则成熟落定（2026-12-04 151 张集合六步引擎 A/B + 用户逐批 review 裁定）：在 PT133 基础上追加早熟两条（sinceLaunchTrades<=80 ∧ tradedBlkCount<=20）+ famous 双占比极端控制（famousBuySharePct<=20 ∧ famousHoldSharePct<=15）+ famous 参与或低价豁免（famousLifetimeBuyN>=1 OR currentVsLaunchPct<=100）+ 筹码集中度 top1/top2 双控（top1HolderSupplyPct<=15 ∧ top2HolderCircPct<=40）；同步主包 v101 P20 同文 + hardStopLoss 排做市 + mmStopLoss 加 anchorTickIsBuy==0（151 集合 129 票 −1.3849 B → 21 票 +2.6267 B / 胜率 61.9% / ROI +62.54%）；PT133=做市加庄无钱门 actTotalBnb≥3.75 ∨ curVs≤100（用户「弱庄/分仓太小/庄无钱」+「弱庄币+低价也可以」：强庄随便买、弱庄只在低价 curVs∈[80,100] 买——0x5cca 弱庄+低价 +0.422 豁免召回、0x578a/0x3f7e/0xaec0/0x0ec2 弱庄+高价四张全负 −0.261 砍掉；下界 3.75 卡在赢家 0x5867=3.88 之下防误砍）；PT132=做市加捆绑 BNB 占比 bundle2WalletBnbSharePct≥60（用户「代币很热额度大但捆绑交易缺失→超活跃散户也会被选进来」：同块≥2钱包块的 BNB 占比〔BNB 加权，块数口径不分离〕，35 票样本 <63 的 8 张全负合计 −0.645B、引擎实砍 11 张含 1 张边界赢家 0xf8f219cd → 用户裁定线值降到 60）；PT131=做市加块跨度 minMaxBlockSpan≥8（用户「破发后一秒爆拉砍掉」：从最低价块到买点前最高价块的块跨度，NIGGALON 一秒爆拉底峰相邻跨度 5、3 张输家全部跨度 ≤6 净额 −0.136，慢涨票跨度大；tradedBlkCount≥8 不变）；PT130=做市加块数下限 tradedBlkCount≥8（用户「下限定8，落进去」；44 票内 <8 的 6 票 17% 胜率 −0.123 vs ≥16 的 23 票 48% 胜率 +0.666）；PT129=做市改「慢涨强做市」：加 firstBlockBuyShare<0.25 + bundleBlockDensityPct 50→55；PT128=做市 curVs 加下限 ≥80；PT127=做市买入规则重划两条（基于数据：launchBundleClusterSharePct≤40 + currentVsLaunchPct≤600；块级上涨腿两键与 firstBlockBuyShare 放弃）；PT126=撤销做市买入规则三条阈值（回纯识别口径：T299 三规则集合回测 121→3 票、净额 -0.02%，用户裁定「先去掉所有阈值再跑，再基于数据划分阈值」）；PT125=做市买入规则三条（T299：flexibleRiseLegSec≥10 ∧ currentVsLaunchPct≤300 ∧ firstBlockBuyShare≤0.5 ∧ launchBundleClusterSharePct≤40）；PT124=T296 续四 回补两臂开启（downtrend_recovery_reentry/stall_recovery_reentry active:true，落定）；PT123=做市识别改以「捆绑钱包+大额」为本（T298：新键 bundleBlockDensityPct≥50〔做市块=大额单≥0.3B∨同块≥3钱包〕+ blockGapLe1Pct16，tps/act 回退轻量门，AgentS/SHEN/iphone use 剔出正样本）；PT122=T296 续三 断流回补排除弱庄无承接（entryWeakZhuangShape != 1）；PT121=做市节奏盘采集版 actTotalBnb 下界 0.1→2.5（排除开盘首波小票）；PT120=T296 续二 纠错式回补加「上涨腿质量」门（riseLegSec 5→15 带豁免+时间版/块版集中度+块窗涨幅带，对齐首买 P19）；PT119=T296 续 纠错式回补 v2（去 athVs/vsL 门+加 secSinceLastExit≤300 纠错时效）；PT118=做市节奏盘 market_maker_rhythm_pit 采集版（判据改纯节奏键，删深坑/趋势/秒级窗口）；PT117=T296 纠正回补两臂（未激活）；PT116=T295 launch_bundle_dom；PT115=T294 dust_padded_crowd；PT114=T293 最后一分钟涌入的买单大多是超小额臂 tiny_buy_crowd；PT113=T292 持续上涨「高而短的上涨腿」两条显式激活臂 rise_leg_too_short / rise_leg_start_high；PT112=T289 unfired 激活 FP62 spike_end_entry；PT111=T287 续二 高活跃度回调低点加「持续交易中」票龄上限 tokenAgeSec <= 59.9（2026-12-02 用户看完 PT110 小集合 11 票信号页：「0xba6a027e… / 0xf44bf42d… / 0xc993a552… 从我的角度，并不认为它们属于活跃票，就是活跃度出现断档或者总体不算活跃。这一臂的好票，基本就是一直活跃拉盘（我们趁着回调进场），不属于这个趋势的都不行」→ 研究：成交密度类量〔每秒笔数 / 前 30 秒成交额 / 覆盖率 / 连续活跃时长〕在独立样本上方向相反或不稳、断档线 maxTickGapSec 控制票龄后消失=票龄代理；**票龄在两个独立样本上都单调**〔被门拦的同形态买点 2 分钟内曾涨 ≥10% 占比：不足 30s 50%/36%、30~45s 67%/32%、45~60s 60%/25%、60~90s 25%/13%、90~150s 33%/7%、≥150s 14%/7%〕；样本内 PT110 留的 11 票里 6 张赢家票龄 19~53s、4 张输家 84~251s → 11 票变 7 票〔6 赢 + FROGE〕；用户裁定「好，落」）。PT110=T287 续 高活跃度回调低点加「大上涨趋势」背景三子句（2026-12-02 用户读图分组「这个臂针对的应该是大的上涨趋势中的回调点……有的是大上涨趋势失去了：跌破大的上涨趋势 / 下跌不是闪跌在持续了 / 大趋势不上涨……还是盈亏非常分明的，试试看能不能落定成为一个具体策略」+「也可以再读一下它们的 ticks」+ 裁定「落吧，不过先不着急跑 3 窗」「还是先用小集合测试一下」）：high_activity_pullback_low 判据追加 UPTREND_CONTEXT_CONDITION=earlyReturn >= 9.9 AND chg5Pct >= -9.9 AND chg30Pct >= -9.9（大趋势仍在〔买点较首笔成交价仍高约 10%〕/ 回调不是崩盘〔买入前 5 秒跌幅 <10%〕/ 下跌未成势〔买入前 30 秒跌幅 <10%〕；全部是既有 FA 键、零新因子）。样本内（集合 11002ace 新类型 24 票）留 11 票 +1.0753 B / ROI 48.9%、切 13 票 −0.1369 B；独立样本（被门拦下从未成交的同形态买点的事后价格路径：另一批票 292 个 5 分钟末为正 27% 对 11%、阈值网格 63 格 62 格方向成立）支持方向；市值 ≥6 样本内好但独立样本反向=不用。PT109=T287 activity_high 重新激活并改名为「高活跃度票持续交易中的回调低点」（id 同步改 high_activity_pullback_low——用户追加裁定「activity_high 也要改」；旧键=未知键拒启、不设别名，同 T280 先例）（2026-12-02 用户裁定「现在只希望恢复高活跃度 point type，我的直观感受是，高活跃度票的最佳买入点是大上涨趋势中的回调点位，因为已经活跃度较高，交易比较丰富，在回调点位上车更加稳健」+「名字改为：高活跃度票持续交易中的回调低点」+「中活跃度不管」）：active:false → true、判据追加「回调中」子句 riseLegSec == 0 AND fallLegSec > 0（PULLBACK_IN_FALL_LEG 单一真相源——与 FP60 rise_leg_absent 同一谓词、方向相反：那边是 unfired 的拒绝臂，这边是类型的定义子句，**本类型永不激活 rise_leg_absent**）、label 改名；policy 仍 {}（现行全门语义）。上涨腿中的高活跃度买点（已确认反弹=追涨）与未定向整体下跌早期腿不归本类型 → 落 normal 丢弃（T274）；中活跃度/burst 仍下架。PT108=T285 FP60 rise_leg_absent 改在 unfired 激活、steady/弱庄 不再激活（2026-12-01 用户裁定「臂肯定要在 unfired 激活，不在 steady 激活」+「这个迭代跟 steady 没关系，只是借助它的理念」——T283 把臂落在 steady 是错位：证据样本〔PT104 幸存 51 票里 riseLegSec==0∧fallLegSec>0 的 10 票 Σ−0.186/胜率 20%/**同案 steady 侧整体撤回（2026-12-01 用户裁定「这个迭代跟 steady 没关系，只是借助它的理念」+「steady 的 P17 腿需要撤掉」+「不要影响到它」）**：T283 对 steady 的另一项改动——P17 腿与 steady/弱庄 类型判据的 OR 臂 riseLegSec 线 15→30——一并还原为 15（T247「判据=腿全文」两处同改）；主包 v89 → v90（定义回到 v88=T283 之前）。steady/弱庄 的判据与 policy 自此与 T283 之前逐字相同。三窗全负〕100% 是 unfired 分类，steady 激活拦不到任何一张〔ec8655b0 集合回测与 PT105 逐位相同即此因〕）。PT107=T284〔恢复 T281 tradeCount<=35 线〕       // ① T281 的 tradeCount<=35 分类线引擎验证零拦截（69 票全部成交——unfired 票 fire 帧 tc 天然 ≤35；静态分析的 tc>35 是成交后生命周期值/落行帧，
       //    买入时刻不存在→判据删除）②unfired policy 加 factorCheckArmActivate:['crowd_buy_in']（用户 H1 假设「临买入有一波密集成交（钱包多）」=FP59
       //    买前涌入臂对 unfired 激活；线值 12=全局常量、unfired 桶 crowd 中位 2 → 只拦极端蜂拥）。PT104=T281 unfired 第一刀 tradeCount<=35（2026-12-01 用户裁定「第一刀，先砍 tradeCount 大于 35 的，交易数太多，不符合冷寂发育未火票」）：unfired_low_activity 判据加 tradeCount 上界——交易数太多的票不再归本类型（落 normal 丢弃）。实证（T280e 三窗 69 票）：tradeCount 分桶 [15,25) 34.5% 甜蜜点、[35,∞) 递减；20 张差票中位 27、8 张 >35。PT103=T280e steady 加「买前涌入钱包过多」显式激活臂（2026-12-01 用户裁定「作为 BP 过滤因子，就说 买前涌入钱包过多」——steady_trend_climb policy factorCheckArmActivate 加 'crowd_buy_in'；FP59 新臂：FA 新键 crowdWallets30s（买前 30s 买入参与钱包数、同块+同额捆绑合一）≥12 拦。实证 steady 三窗 280 票：merged≥12 的 16 票仅 1 赢家 +0.109、三窗全负（−0.149/−0.149/−0.094）、大亏率 80%、中位 −17.4%；线值 12=分布 p90 外〔p75=7〕；大赢家 0x732bd519（act30=1.53 但 merged<12=大单少钱包）不被误伤。嵌套留一窗基线：FP59 是桶内唯一三窗一致的负桶〔act30 分档非单调、吞吐族 r≈−0.24 弱〕。PT102=T280d 冷寂坑 famous 参与要求收紧（2026-12-01 用户裁定「famousCopyWalletCircPct 大于 5 吧；然后去除臭名昭著钱包，至少要有 2 个 famous 参与」——案源 제로 0x9128ba…7777：famous 钱包 0x3472ccf6 买 0.345B 后当日清仓、剩 0.010B 找零粉尘残留 → famousCopyWalletCircPct=5.9e-15 被 `>0` 判据放行=「famous 还在场」形式满足实质已走）。两改：①famousCopyWalletCircPct >0 → >=5（真在场下界——T276 成交票真在场全部 6~17%、粉尘 5.9e-15 被杀）②新键 famousParticipantWallets>=2（FA 同写点剔 notorious 名单后的 famous 买入参与钱包数——数据验证 T276 成交票剔臭名后：下雨了 2/嘟嘟 2 过线、제로 1/币安好物 1/whale 0 被挡；notorious 集合未加载=null 视为空集）。PT101=T280c 冷寂坑加「买前存在过 ≥5 分钟断流段」（2026-12-01 用户裁定「买入点位之前，应该有足够长的冷寂期……至少买入之前，这个票要有5分钟以上断流」+「本质上临近买入存在一段就可以。但是这些票，我觉得一半根本没空窗，就是活跃度降低了」）：famous_holder_cold_pit 判据加 `maxTickGapSec >= 300`（FA 全史最长 tick 静默单调锁存键——fire 前历史任意位置存在过 ≥300s 断流即可，不要求紧贴买点）。实证 T276 14 票：满足 6/14（下雨了 730s 保留）、不满足 8 张全平盘/微利 Σ+0.04=假冷寂（近窗低但从未死寂）被挡面。PT100=T280b 冷寂坑 FP 门治理对齐（2026-12-01 用户裁定「冷寂坑臂触发的因子门控，对齐低活跃度未火臂。除了最高市值可以高一些，其它一些防御因子项也可以对齐 低活跃度未火臂。但是尽量保证 0x4509204c…7777 能过」）：famous_holder_cold_pit 的 FP 门从 cheatOnly 一刀切换为全门+精准豁免 factorCheckArmExempt:['act_low','holder_trend_loss','slow_pump_unload','arb_bot_holdings']——防御因子臂恢复管辖（pvp/tail_no_buyer/oversell_residual/crash 族等照拦，对齐 unfired_low_activity 的全门纪律），豁免面收窄到形状必需项（act_low=冷寂镜像形状必豁、holder_trend_loss=坑的成因性臂〔第一波跑路→持有者流失→坑〕，实证=T276 下雨了 fire 因子表 61 门行 cheatOnly 下 hit=true ×4、收紧后必拦 ×2）；late_reheat（ACTIVATION_ONLY 仅 steady）与 act_front_low（actFront:'pass'）天然不拦；市值/体量域不收紧（buyVolumeBnb ≤15 等腿域=与 unfired 的合理差异）。PT99=T280 activity_low 名实相符改造（2026-12-01 用户裁定「那何苦不把 ATH<80% 作为 point Type 的触发条件呢，把 point type 由 低活跃度 改为 尚未过火的低活跃度票，然后把低活跃度的因子门在这个臂里头关闭。否则也太别扭了」——治理动机=分类与门行为名实相符：改造前 activity_low 分类（act30<0.49）下 FP act_low 臂仍激活、能否成交取决于 T205 阶段前提（ATH<80% 让位）这条**隐藏条件**——同分类的票「未火过成交/火过被拒」（T276 三窗 68 票成交里 59 未火过 + 反事实下雨了 ATH=99% 五连拒实证）。改造=①分类判据加 `athVsLaunchPct < 80`（与 T205 isColdStage 同线 act-stage.js 单一真相源；null=无证据不冒充未过火 → 落 normal 丢弃，与 T272 两臂不写 IS NULL 臂同纪律）②label 改「尚未过火的低活跃度票」③policy 加 factorCheckArmExempt:['act_low'] （类型内关闭 act_low 臂——分类已声明未过火，门层不再重复拦；对未火过票行为零变化〔T205 本就让位〕，纯语义收口）。影响面：火过又冷的票（ATH≥80 ∧ act30<0.49）不再归本类型 → 落 normal 丢弃（T274 语义）——它们原本也买不进（act_low 拦），成交面零变化、信号统计从「拒行」变「丢弃行」；T276 三窗 68 票里的 9 张火过成交票（Σ+0.1386 B）不再交易。火过又冷的坑由冷寂坑臂接（判据 athVsLaunchPct 40~100 覆盖）。id 同步改名 activity_low → unfired_low_activity（用户裁定「activity_low 名字也改一下哈」；⚠旧实验 config 激活表里的 'activity_low' 键自 PT99 起为未知键=启动防线 fail-fast 拒启，存量 completed 实验不重启不受影响，克隆复现须用新 id）。PT98=T279 再点火回补类型立版（2026-12-01 用户裁定「这一臂先把代码落了，但是先不激活（ROI 不到 15% 且收益聚焦，我觉得风险略高，之后再优化一轮再说吧）」）：新类型 stall_reignition_reentry **active:false**（排阶梯首位；判据=买过并清仓的票安静 ≥60s 后再出现像样买单；policy 全豁+塞单门）+ 主包专属腿 P21（buyPhase:'repeat'，绑定本类型=类型未激活即不组装）——现行买卖零行为变化；实验级 --point-types 显式列出才启用。引擎对拍（未激活前的验证，对拍工作树）：四窗（集合 090d2d6d / w1102 / w1019 / w1003 @ 主包 v83·PT93）回补 107 回合 +2.7797 B、每回合 +13.0%；现行主包现状（T275 之后 542 票集合，主包 v85，落地代码上实验级启用）+0.5124 B / 18 回合、其中 Books 一张 +0.3859——收益聚焦=不激活的原因。⚠专属腿 ③ 票龄子句写成双边 `tokenAgeSec >= 15 AND <= 1200`：FA preFilter 的区间并集决定票出生多少秒后才进因子构建与买腿去抖评估——只有上界把并集下界拉到 -∞、下界 3s 在关掉做市类型的实验里仍把下界从 15s 拉到 3s（w1019 对拍实测两种写法都是 preFilterSkipped 45099 → 0 / 25624、同样 2 张票首回合改变）；下界取首回合买腿的最小 age 下界 15s=并集零变化，对回补逻辑是空条件。PT97=T275 三活动类型下架（2026-12-01 用户裁定「将高活跃度非尖刺/中活跃度/burst 涌入这三臂全部设置为不激活…原因：1.链上交易磨损巨大，如果收益率不够大就没有跑的意义；2.这几个臂属于低价区间但形不成形状，很难进一步优化，先下掉未来再看」）：activity_high / activity_mid / activity_burst → active:false（与 T236 slow_develop_early / T238 famous_participation_pit 同款机制——分类跳过+判据保留+未来翻 true 重启）。三类型历史：PT53 立（T244）→ PT83 burst 豁免 act_low（T254）→ PT94 low 拆出+mid 上界（T272/T274）→ PT97 下架。PT96=T274 四活动类型完全独立化+未捕捉形态丢弃（2026-12-01 用户裁定「没有被任何一个 pointType 捕捉到的形态，丢弃掉，不进行交易。高中低活跃度/burst 是不同的 type point，四个类型有优先级，但是要进行完全独立的判断」）：①activity_mid 判据加显式上界 actTotalBnb30s < 0.99（不再兜住高档吞吐票——独立判断不靠「从 high 落下来」）；②normal 兜底语义自 PT96 起从「全门照走继续交易」改为「丢弃不交易」（引擎在分类=normal 时标 blocked 不进门层不执行，信号照记可观测、触发预算照常消耗；pointType 模块未启用的存量实验不受影响=_ptInfo null 全现行）。影响面（集合 11002ace 541 张成交票）：高吞吐尖刺 63 张（≈打平）+ 高吞吐钱包<4 的 22 张（+0.11 B/ROI 2.57%）不再交易，净额 −≈0.2~0.3 B、ROI 略升；三桶各自纯净：high 64 票 6.70% / mid 回归纯中吞吐 160 票 4.49% / burst 86 票 8.42%。PT95=T273 高活跃度非尖刺子句（2026-12-01 用户指令「高活跃度的票，标准太过空泛……可以将『高活跃度低价票』改为『高活跃度快速上涨低价票』，看看能不能切出一个比较好的盈利状态」+ 看数据后裁定「按不追尖刺切」）：activity_high 判据追加 `max5sRisePct <= 29.9`（30 偏移线，ACTIVITY_LINES.highMax5sRise 单一真相源）。⚠方向与用户初始假设相反——「快速上涨」切桶被数据否定（赢家买前 max5sRise 中位 +18% < 输家 +40%，上涨腿幅度切桶留下 ROI≈0%、利润全在切出侧），唯一留一窗成立的是反方向「不追尖刺」：留下桶 ROI 7.92%（全桶 3.49%）、切出票合计 −0.10 B、三折两折为负（研究=auto-memory acthigh-rise-carve-study）；label 改「高活跃度非尖刺低价票」。判据收紧后不达线的票落 activity_mid（mid 在 burst 之前且 policy 同 {}，无 policy 变化路径=只换标签零行为变化）；max5sRisePct 缺席=无证据不冒充非尖刺 → 落 mid（宁走次类型不误配）。PT94=T272 低活跃度类型（2026-12-01 用户指令「能否给它搞一个 point Type，尽量不要有点位划分不到已经设定的类中」+ 定义「价格低的低活跃度点位（也非 burst）」+ 三选一裁定「只加一类」）：新类型 activity_low=中活跃度线的未达线两臂 OR（actTotalBnb30s < 0.49 OR actTraders < 2）AND 显式非 burst 补集臂（用户追加裁定「不仅仅是优先级，也设定因子将 burst 排除在外吧，因为 burst 有可能下掉（任何一类都在未来都有可能下掉或者不激活）」：burst 五键逐子句取补 + IS NULL 臂，与 burst 判据共用线值 BURST_LINES 单一真相源），排 activity_burst 之后、normal 之前；policy 同 normal={}——只换标签、买卖零行为变化；normal 标签改「普通点位（未归入任何类型的兜底）」。画像=集合基线 f65ff2fb：判据命中成交票 59/59、全部票 1,715/1,716（兜底实际清空）。PT93=T268 疑似弱庄币类型（2026-11-30 用户裁定「把这一类代币，从 持续爬升 这一臂中拆分出去，作为 疑似弱庄币」+「判据=持续爬升的条件加上新的表达式」）：新类型 suspected_weak_zhuang=steady 判据全文 ∧ launchPullbackN==0 ∧ lvb<1.49 ∧ tradedBlkConcPct<30，排 steady 前形状子集优先认领；policy 同 steady。PT92=T267 steady 再激活老票临买复热臂（2026-11-30 用户裁定「把 ≥300s ∧ 近30s热（a30≥0.3）这一批滤掉吧」——ODDCAT 0x84ff…7777 案：老热桶 71 票 100% steady、ROI 2.76%/胜率 40.8% vs steady 其余 288 票 14.73%/53.8%；用户理念「票老且冷（叙事认同范围不大），但是靠临买入一波热度上来的，所以一上来大概率就挂掉」；「只针对持续上涨趋势这一臂」）：factorCheckArmActivate += late_reheat。判据〔类型命中条件〕不变。仅 steady 激活，其它类型零激活。PT91=TPA 持仓因子门接入（2026-11-29 用户裁定重构：TPA 由信号触发层改为独立门段，链序 FP 之后、缺省 skip 观察模式；policy 值域新增 tpaCheck:['active']，registry 全类型不加键=存量零行为零资源；判据〔类型命中条件〕不变）。PT90=T256 top2_extreme 退役（2026-11-29 用户裁定「撤吧」——T259d 预留修正后 top2 双窗全档净正，见 FP57 版本头）：factorCheckArmActivate 撤出 top2_extreme。判据〔类型命中条件〕不变。PT89=T259b steady 再激活空窗分界形状臂（2026-11-29 用户裁定「45s/75%/1.5× 这个我希望落为因子过滤门，不是落到因子表达式里头」——0xab53f52e 十七轴研究收官臂：前期上涨后停滞、后期微涨突破到买点〔腿内最大块间空窗≥45s ∧ 占腿≥75% ∧ 前段买额>1.5×后段〕；判据〔类型命中条件〕不变）：factorCheckArmActivate += gap_split_shape。仅 steady 激活，其它类型零激活。PT88=T259b steady 再激活拆单撑盘带臂（2026-11-29 用户裁定链：GMGN 捆绑研究第七线唯一跨窗存活信号「连续买入判捆绑」→扫描定位 w90×占比[15,30) 双窗一致净负 26 票 20 损 −0.399B——拆单撑盘形状「有机器式买盘无压倒主力」；<15 噪音/≥30 强庄吸筹正形状刻意不拦）：factorCheckArmActivate += split_buy_mid。判据（类型命中条件）不变。**终裁（同日用户「落这个门吧，只针对持续上涨趋势臂……检测上涨是不是来自单极，适合上涨趋势门，并不适合其它臂，例如做市商臂，拆分买入没有一点问题」）**：仅 steady 激活（C5a 防线锁），其它类型零激活。PT87=T258 买入涨幅域收窄 80→70（2026-11-29 用户裁定「切」）：steady 判据 curVs≤80 → ≤70——70-80 桶 53 票 66% 输面（35 损失 −0.594/18 赢 +0.742 其中 16 张 ≤0.066 碎肉+2 中赢 0x0fb1542a +0.253/0xec74ec6b +0.198），ROI 净 −0.148 知情牺牲、胜率 +；桶内 fire 键无差别（信息论边界）；腿条件同改保持判据对齐（T247 铁律）。（PT86 未使用——T258 重入场臂当日撤回：sinceEntryNetBuyRatio 为持仓期键首买恒 null，扫描被卖信号快照污染。）PT85=T256 steady 再激活参与结构三臂（2026-11-28 用户裁定「slope ≤ −0.05 跟 ratio ≤ −25 结合用如何？然后再加 bundle ≥ 70 以及 top2 ≥ 70 吧」）：factorCheckArmActivate += holder_trend_loss（斜率∧增长率双负=持有者流失，44 票/42 损失/2 赢碎肉）+ bundle_extreme（≥70%，19 票/18 损失）+ top2_extreme（≥70%，38 票/36 损失/2 赢 +0.077）。三臂同时进常规臂链（'all' 类型照拦——fire 点扫描 440 票全类型池）。PT84=T255 steady 再激活 fam_holding 臂（2026-11-28 用户裁定「把 fam_holding 加入到拦截吧，这个从道理上也说的通，先不用测试」）：steady factorCheckArmActivate += fam_holding_thin/fam_holding_dumping——漏面分析 A4 决策表唯一净正候选（损失 13 票 −0.576 vs 误伤 2 票 +0.287，87% 精度；fam_harvest 微负不加入）。语义=famous 在场但薄盘/砸落（自卖比<0.7 ∧（总买<3B ∨ chg30<−15%））的 steady 票几乎全是输家——famous 背书盘薄=纯跟风无资金承接。其余候选门（af/pvp/act 族/持筹）误伤面全大于省面（af_act_level 误伤 131 票 +6.4B vs 省 87 票 −3.0B），不激活。PT83=T254 activity_burst 豁免 act_low（2026-11-28 用户裁定「steady_trend_climb 被拦截没问题；但是 activity_burst，被活跃度臂拦这个就扯淡了，burst 豁免 act_low 门的，否则为啥是 burst」）：T244「按桶分别调门」第一步——activity_burst policy {} → {factorCheckArmExempt:['act_low'], actFront:'pass'}。根因=口径不同轴矛盾：类型判据用同一份 fire 因子表（FA burst 五键：95s 静默+16s 波 5 笔 0.428B→burst），而因子门活跃度臂/快照判序（CD422 5s 密集窗 sbw 口径）判 act=low/near_dead（案源 0xc4b0086f P1 09:59:38）——判断层已是权威分类，活跃度臂对 burst 类型是矛盾门；AF3 同撤（actFront:pass，类型自带活跃度语义）。配套修 filterArmsByClass：act 族 reason 同过差集（此前 actLevel 直出 reason 不经 _fx——差集对 act_low 无效）；撤除后链序让位 pvp（0xc4b0086f P1 将被 pvp_no_big_participation 接棒拦——像样买方缺席照拦）。其余臂（作弊类/塞单门）照拦。PT82=T253b 反作弊识别门激活（2026-11-28 用户裁定「落因子过滤门……反作弊识别类别……激活这个门控」）：steady policy 加 factorCheckArmActivate:['wash_wallet_cluster']——买笔占比>80 ∧ ≥0.02B 对倒钱包≥4 拒（机器对倒盘；案源作弊票 0x1361 81.6/wash4、0xe377 87.1/wash8 双命中，19 票栅格 −14.82%/省 0.563B/误伤 3 碎肉）；判据（类型命中条件）不变——门在因子过滤门层（FP49 新臂 wash_wallet_cluster），激活通道=policy 显式激活臂集（'all'/'cheatOnly' 拦截集零变化）；稳态其余 policy 键不动。PT81=T252 时间版集中度门（2026-11-28 用户裁定「选 tc≥85 吧，每次交易 2% 的折损，3% 的负收益的桶是要砍的」）：尾门 AND (riseConcentrationPct < 85 OR IS NULL)——tc≥85∧bc<60 互补区间 32 票 −3.08% 翻转点〔≥90 −5.68%〕；tc null=无当前上涨腿放行；与块版 T249 互补；判据与 p19 腿条件（v66 包）逐字一致维持 // PT80=T251b 纯 GMGN 门（2026-11-28 用户裁定「=100 纯 GMGN 的干掉」+「<20 先不动」）：尾门 AND (gmgnRouterBuySharePct < 100 OR IS NULL)——router 买入全走 GMGN=单一入口包场〔=100 桶 51 票零和烂票；80-100 最好桶=GMGN 主导是热度〕；null=无 router 买入放行；判据与 p19 腿条件（v65 包）逐字一致维持 // PT79=T251 深破发豁免臂（2026-11-28 用户裁定「深跌破发可以豁免」）：跟单簇门 OR launchMinVsFloorPct < -10〔ladder v29 深破发同线——经历深破发的重启位跟单簇不算挤爆〕；判据与 p19 腿条件（v64 包）逐字一致维持 // PT78=T251 famous 跟单簇门（2026-11-28 用户裁定「famousFollowSlotMaxWallets <= 8 可以落」）：尾门 AND famousFollowSlotMaxWallets <= 8——0xbee13de0 案「买入跟单太狠」〔slot 簇 9 钱包+sinceFamBigBuy 76.2s 恰出 60s 脉冲门窗〕；分布非单调〔5-6 档 +1.885 赢家聚集=跟单中等是好形状，线放 9 不可下探 7-8 档仍正〕；slot≥9 砍面 16 票 −0.126 误伤 3 小正票；黄金坑臂同线；判据与 p19 腿条件（v64 包）逐字一致维持 // PT77=T250 二修（2026-11-28 用户裁定「上端加 bc 联立：c5≥40 AND bc≥60 才砍，改一下吧，不用回测了」）：上端改 (c5<40 OR bc<60)——0x209ed159 误伤案〔+0.169 长腿均匀票 bc=27.26 被裸 c5≥40 误判暴拉〕；bc 联立只砍「块集中且暴拉」真尾端；下端 c5<0 不动；判据与 p19 腿条件（v63 包）逐字一致维持 // PT76=T250 块窗涨幅 c5 带门（2026-11-28 用户裁定「<0 按照我们理念应该砍……≥40 砍掉也没问题」）：尾门 AND (tradedBlkChg5Pct >= 0 AND tradedBlkChg5Pct < 40 OR tradedBlkChg5Pct IS NULL)——只放行 [0,40) 带〔<0=最近 5 个有交易块在跌 0x5287 案时间窗假阳纠偏；≥40=5 块内暴拉尾端 12 票 −0.189 正 1〕；IS NULL=块数<6 放行〔cnt<6 20 票 +0.382〕；c10/c20 不设门〔下端反向 c20<0 +0.980 深坑反弹买点、上端被 c5≥40 覆盖〕；判据与 p19 腿条件（v62 包）逐字一致维持 // PT75=T249 块版集中度门（2026-11-28 用户裁定「那就 bc ≥ 60 好了」）：尾门 AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL)——块版集中度=zigzag 腿段内单块涨幅/腿总涨幅〔有交易块口径；0x732b 案时间版 conc 80.1 虚高/块口径 16.05，0x71fe 案单块拉盘 bc=100〕；60-90 区 55 票 −0.618 内部 5 档非单调不可再拆，bc≥60 整段杀 76 票 −0.868 误伤 18 张小正票〔最大 +0.121〕；IS NULL 臂=无当前上涨腿〔范德彪/蝴蝶回调中形状〕放行由 T247/T248 门管；判据与 p19 腿条件（v61 包）逐字一致维持 // PT74=T248 steady 豁免臂加 surge 门槛（2026-11-28 用户裁定「落这个过滤试试」）：chg 全正豁免臂再 AND surgeStartSec>=15——「打断后承接」豁免只给已有 ≥15s 像样拉升段的票（范德彪 surge=35.2/蝴蝶 132.2 过；恶心票 0x9f196c surge=4.2 短脉冲起点拦——盘面=两个短上涨阶段中间下跌、无上涨趋势但判据全过，pnl −0.106）；判据与 p19 腿条件（v60 包）逐字一致维持 // PT73=T247 steady 判据对齐腿条件（2026-11-28 用户指令「点位类型判据要对齐信号触发的因子条件」+「其他的 point Type 判据也要做这个对齐」）：steady_trend_climb 类型判据从六键扩为 p19 腿条件逐字全文〔含 T247 趋势确认门 riseLegSec>=15 OR chg 全正豁免〕——类型命中 ⟺ 腿触发同刻同表，policy 全豁面不再宽于腿会买的形状〔六键判据下「不满足趋势条件」的票也能分类 steady 跳过全门链=全豁误授权〕；其余四专属类型核对已逐字一致零改动〔黄金坑/独舞/参与坑/做市〕、conviction/activity 三类型无专属腿无对齐对象 // PT72=T238 famous 参与坑十二修（2026-11-27 用户裁定「回退到 v332 版本的策略。然后整个这个 pointType 设置为不激活。原因很简单，这个臂的起源是那几个被操盘严重的票，但是其盘形并不常见，通用价值不太行，要召回它们损失票就会太多，先恢复到最好的策略版本吧但是设置为不激活，之后如果再有想法再试试」）：判据回退 PT70 十修版（chg3 短趋势门与 curVs 50 放宽全部撤销——v57 A/B 实证 Δ−1.48B：5 张庄操纵赢家〔ChillGuy/彪弟/躺赢/VETO/超智〕整个生涯无 tick 同时满足趋势翻正+价格域而永不触发，追高口径剩 36 票 5 正 31 负依然 −0.30B 不盈利）+ famous_participation_pit active:true→false（分类跳过+专属腿 P18 不组装，T236 slow_develop_early 同款机制；翻 true 时 bump）——类型经济性不成立：真实分布三窗盈利全靠庄操纵运气票，纪律化后不盈利 // PT71=T238 famous 参与坑十一修（2026-11-27 用户指令「把最近数秒的趋势一样也要改为向上，像 0x4754…7777 明显的下跌趋势票不能接」+「收益最大的几个票都是跌到底后反弹，而且快速拉盘不给低价时间，如果将趋势改为正，很多票会损失，就只能把价格要求放宽」）：短趋势门 `chg3Pct >= 0`（最近 3s 趋势向上硬门——明显下跌票等不到趋势翻正不买；跌到底反弹赢家 fire 后移至反弹中段=低价点位损失知情）+ 价格域放宽 curVs 上限 33.5→50（趋势确认买入点后移价格更高，原域拦死后移点位）；数据=12 正票 fire 点 chg3 全负（−0.76~−28.92，四大赢家全「跌到底瞬间反弹」）而 KI chg3=−32.9——严格正门+域放宽，效果由引擎 A/B 定 // PT70=T238 famous 参与坑十修（2026-11-27 用户指令「给这一个臂增加一下限制条件……至少买入点位，在临近购买点位的趋势，应该是上涨的，而不是下跌的，否则就会接刀太多」+「把所有的命中票，放到一个 case 集合里头，然后通过价格趋势做一下分析」）：两臂 AND 进判据——①反弹下界 max5sRisePct >= 39（与已有 ≤50 陡升门合成 [39,50] 带；三窗 79 命中票〔case 集合 famous参与坑三窗命中 46a11aef〕正票全部经历过 ≥40% 的 5s 暴拉段=famous 拉盘痕迹，9 张负票「没被拉起来」的死票被切 +0.354B 零误伤；正票 p25=51.1 距线 12pt；39=类整数线 40 偏移纪律）②趋势臂 (priceMa60SlopePct IS NULL OR priceMa60SlopePct >= 0)——60s 均线斜率非负=临近买点趋势上涨（T239 steady 腿同款键「价格均值回归线，线是否往上」；null=龄<60s 放行，保住小狗山 24s 案源；切 15 负 +0.326B，误伤猫头鹰 w1003 +0.024 知情接受——ma60 负但反弹成功的正票）——两臂合计切 20 负 +0.565B、误伤仅猫头鹰、边际 +0.541B；分窗 w1003 +0.22/w1019 +0.04/w1102 +0.04 全为正；先例教训=三候选门〔uniqueTraderCount≥12/recentBlockDropPct≥19.5/LongWin≤-5〕在 w1003 零误伤但 w1019 全翻车〔A 切 ChillGuy/B 切彪弟小狗山/C 切 4 大正票——LongWin 极负恰是 famous 快进快出本征〕，本修两键均慢变量〔60s 均线斜率累计/窗口最大拉升单调 max〕且跨三窗方向验证 // PT69=T240 做市类型十八修（2026-11-27 用户提案「GMGN 的钱包比例因子也可以试试，作为一个保护」）：gmgnProfiledBuyerPct≤80 散户包场保护臂（IS NULL 臂放行）——FA 新键=全史买家中 GMGN 画像库命中占比〔wallet=sender||trader；画像地址=gmgn_wallet_profiles 全量快照 config/rosters/gmgn-profiled-wallets.json，5271 址〕；扫描〔v315/v319 fire 点〕≥86% 的 4 张全负〔人生决策 86/抖音 90/WechatSI 95/JACKET 100〕、赢家天花板 SXSI 74、DYOR 全史 64.3 距线 15.7pt；v10 之上的边际≈+0.07〔抖音/JACKET 已被 curVs 切〕；买额口径否决〔SXSI 买额 90 会切头冠〕；⚠回测前视=画像库「现在」快照〔与各名单同款近似〕；引擎 A/B=bt-v322 检验中 // PT68=T240 做市类型十七修·v12 回滚（2026-11-27 bt-v321 A/B 否决：60 票/31.7%/+3.1714 vs v10 +3.6310 = 净 −0.4597——DYOR 又被切：引擎 fire 时刻 shortWin=51.07〔signal metadata trendFactors 实证〕vs 重放 23.98——净买环是到达序尾 20 笔快变量，同毫秒多笔 tick 时尾窗差 2 笔比率翻倍，fire 点重放无法对齐引擎真实 fire tick；慢变量键〔curVs 累计〕扫描可信、快变量键〔净买环〕不可信=结构性教训；回滚后条件=PT64 v10 形状 // PT67=T240 做市类型十六修（2026-11-27 用户裁定「好，落吧」）：shortWin≤40 单轴立法——「追高盘不接」（最近 20 笔净买 >40%=散户追高；赢家 fire 在砸盘尾段中位 −51.8 vs 输家 +29.9）；两窗交叉验证零误伤（v315 拒 9 正 0 +0.86 / v319 拒 8 正 0 +0.78）；DYOR 23.98 距线 16 点；引擎 A/B=bt-v321 检验中 // PT66=T240 做市类型十五修·v11 回滚（2026-11-27 bt-v320 A/B 否决：57 票/33.3%/+3.4859 vs v10 +3.6310 = 净 −0.145——DYOR 头号赢家 +0.962 fire 点 actNewTraders=14 差 1 钱包被 15 线切掉、坑底窗关闭永不再触发；面板 dump 过滤器漏 DYOR〔其信号 strategyName=undefined〕+v315「拒 26(正1)」未查身份两教训；shortWin≤40 轴两窗零误伤保留候选，actNewTraders 轴降线 ≤12 待重验；回滚后条件=PT64 v10 形状 // PT65=T240 做市类型十四修（2026-11-27 开放任务「因子过滤分析·胜率优先」）：actNewTraders ≥15 ∧ tradesNetBuyRatioShortWin ≤40——v319 面板分离度 top〔actNewTraders AUC 0.88 正 29/负 16；shortWin 倒置 正 −51.8/负 +29.9〕；两窗交叉验证〔v319 拒 11 正 0 胜率 55% PnL +1.037 / v315 拒 26 正 1 胜率 52% PnL +0.619〕；语义=死票不做（10s 无新钱包）＋追高不接（20 笔净买 >40%），做市坑正确入场=砸盘尾段 // PT64=T240 做市类型十三修（2026-11-27 用户提案「做市代币价格前期不会太低」）：curVs 下界 50——fire 点扫描正票 curVs 中位 102 vs 负票 58〔curVs<50 切 21 票=2 小正 +0.035 vs 19 负 −0.739，净 +0.70；头冠全安全 Faceless 59/DYOR 58/ZGIVE 121/oddspad 88/SXSI 172；出生价维度零分离否决〔bonding floor 恒定 4~7e-9，<5e-9 切 4 正 1.87〕；fire 绝对价 <8e-9 地板切 23 票净 −0.16 否决〕；语义=「离发行价太近的坑不做——做市商还没把价格做上去的坑是死坑」；推迟语义引擎 A/B=bt-v319 检验中 // PT63=T240 做市类型十二修·v9 回滚（2026-11-27 bt-v318 A/B 否决 chg3Pct≥-5 秒级暴跌地板：切 22 票含 7 正 −2.36〔oddspad +0.824/牛 +0.550/ZGIVE +0.507/BI +0.156/币安神学 +0.118/ERIKAZ +0.080〕vs 15 负只省 +0.90+换点 −0.09 = 净 −1.56——深坑票 chg3 回正时龄窗/节奏键已衰减永久错过，与 v8 龄界同构；fire 点扫描「切 18 票零正」被引擎打脸=扫描只看 fire 时刻不算推迟后窗口关闭；同轮用户提议「买入前 block 的涨跌」= recentBlockDropPct 地板扫描否决〔正票 rbd 中位 43.8 比负票 40.4 还深，任何线切 14~16/17 正——深坑入场天然在暴跌块里，与 PT58 rbd 否决同构，价格速度维度不可分〕；回滚后条件=PT57 v6 形状 // PT62=T240 做市类型十一修（2026-11-27 用户裁定「临近买入的数秒在暴跌，或者买入时在暴跌」）：chg3Pct≥-5 秒级暴跌地板——新键 3s 微观动量〔正票中位 +11.4 vs 负票 −3.0〕，重放扫描切 18 票零正〔蝴蝶飞轮 −46.8/躺赢 −41.7/淘宝 −38.1/抖音 −10.7 点名全切；GLEAF −3.0/SI −3.2 顽固残留=边界〕；保留 39 票含全部 17 赢家 PnL +4.68 // PT61=T240 做市类型十修·v8 回滚（2026-11-27 bt-v317 A/B 否决「好票不会买入不上」：龄下界 12 版 13 张 age<12 赢家仅 2 张再触发〔11 张秒级窗口永久错过〕，砍 27 负票省 +1.61 vs 赢家丢失 −3.44 = 净 −2.28；回滚后条件=PT57 v6 形状 // PT60=T240 做市类型九修（2026-11-27 用户裁定「回测一下年龄控制策略——好票不会买入不上，差票却大概率被砍掉」）：龄下界 3→12 推迟入场版——age<12 的 40 票〔13 正 27 负〕按「延迟非丢失」语义引擎重评，条件持续满足者 12s+ 再触发；fire 点扫描 vs 引擎 A/B 的差异即用户假设的检验 // PT59=T240 做市类型八修·v7 回滚（2026-11-27 bt-v316 A/B 否决：actTotalBnb 2→0.1——v7 推迟 6 票含 1 正+换点连锁净 −0.66〔+2.3086 vs v6 +2.9702〕，胜率微升不抵总额降；回滚后条件=PT57 v6 形状，v6 为当前最优 // PT58=T240 做市类型七修（2026-11-27 用户第二批 review 标签「临近买入大量空窗/做市形态丢失」Taigan 案）：actTotalBnb 基线 0.1→2（10s 窗买卖合计——做市形态在场下限；推迟 6 票 1 正〔Taigan 1.73/实用币 0.67 等〕，金狗票 act10 全部 ≥2.40 零误伤）；同批「买入点位暴跌」组〔近块跌幅 rbd 20~51〕与「过热」组〔athVs 273/340〕两线数据否决——rbd>20 切 42 票含 14 正〔深坑入场天然买在暴跌块里，与赢家同构〕、athVs≥250∧mcapFP<50 切面净 +1.22〔切掉反而丢利润〕；作弊票 指哪打哪式调研 单票留边界 // PT57=T240 做市类型六修（2026-11-27 用户裁定「再增加 1 分钟趋势，5 分钟趋势，需要全部为正，拒绝接刀」+「买入点位本身是个暴跌，这也不行」+「市值非常低的做市代币区间可以试着豁免，但中途接刀太危险」）：①chg5Pct≥-10 暴跌点位地板〔SI −11/STAND −19 案；推迟 26 票 3 正，保留 51 票 PnL +2.5072〕②chg60Pct≥0∧chg300Pct≥0 长窗趋势新键〔年轻票退化首可靠价=earlyReturn 口径；本窗口 3-60s 内恒正惰性=语义保险〕③crashSpeed/市值两线数据否决〔cs 地板切光深坑赢家——坑底天然砸速最高；市值 6~16 无分离度〕——GLEAF 类全键正暴跌反弹接刀留作已知边界〔止损 −0.12 封顶〕 // PT56=T240 做市类型五修（2026-11-27 用户裁定「B 吧」）：节奏键深坑冷却豁免臂——blockGapLe1Pct64≥85 ∨ (mcapFP≥50 ∧ blockGapLe1Pct64≥75)——DYOR 案（全局+金狗双料最大赢家 +1.12）：出坑再买再触发时刻所有趋势键全过、唯独节奏键衰减到 83~84（冷却段稀释 64-tick 环）差 1-2 点被 85 线卡死、v4 引擎零信号；深坑票的「深跌冷却再启动」形状冷却段天然稀释节奏（75 仍远高于对照 61.2），浅坑票保持严格节奏识别 // PT55=T240 做市类型四修（2026-11-27 用户裁定「跟『上涨趋势』pointType 一样，近买入点位需要是上涨趋势，否则接刀就会非常多；错过的好票实际只是推迟入场」+「15 秒趋势也加一个限制」+「10 秒趋势在坑里，可以等出坑再买」）：双轨 (mcapFP≥50∨chg30≥40) 替换为无条件 chg30Pct≥0+chg10Pct≥0——出坑再买模拟（v312 成交 129 票 fire 时 chg10<0 占 114）：推迟中位 10.8s/入场价代价中位 +1.4%/正票率 14.5→17.4%/大赢家几乎无损（DYOR 出坑 fwd 696 vs 原 721/超级汪汪队 379 vs 365）/错过 39% 多为继续阴跌接刀票；金狗兼容性=除 CZ 抢跑票外全过 // PT54=T240 做市类型三修（2026-11-27 用户 review 全局 fire 集后裁定「先修一波」）：条件 v3=①坑加深 mcapFP 30→40〔「价格再压」=更深坑，赢家 dd 中位 −45~−50〕②前期过热否决臂 (athVsLaunchPct<400 OR chg30Pct>20)〔标签 10/10「前期过热/涨太高」坐实；切 BTI/超智/Realcoin/JACKET/BDARK 5 负 2 正零右尾〕③深坑企稳/浅坑动量双轨 (mcapFP≥50 OR chg30≥40)〔防误切 DYOR/memeless 型深坑企稳赢家〕④earlyReturn≤30 辅助臂移除〔扫描零边际〕⑤**极端热帽 actTotalBnb30s≤40**〔2026-11-27 用户裁定「使用修改后的基于因子的活跃度检测部件跑一下」+「不仅仅看买入的 BNB，卖出的一样也要算进去」——T244 部件同款键〔买卖合计〕极端尾部：≥40 的 12 张票零正零右尾〔躺赢×3 最高 4128/大结果 2208/CROCS 1540〕，每秒口径 psTotal≤5 切同族 8 张零正〔2.56~23.5 空档线稳〕；⚠窗级 act 帽〔act30s≤6 等〕经数据否决=赢家 fire 更热，只有极端尾部是纯输家〕——fire 点粗估 PnL −8.83→+3.09〔保留 85 票 19 正 66 负〕；引擎 A/B=bt-v312 集合通道对拍 bt-v311 // PT53=T244 活跃度三类型（2026-11-26 用户指令「之前的 normal，改为因子实现后，需要拆分，活跃度高/中/burst 在当前需要对应 3 个 point Type，这样有利于分开进行优化」）：normal 前加 activity_high（临近 30s 成交额 ≥0.99 ∧ 近 10s 独立交易者 ≥4）/ activity_mid（≥0.49 ∧ ≥2）/ activity_burst（≥30s 静默后 ≤30s 内买入涌入 ≥0.29 BNB ∧ ≥3 笔 ∧ 卖 <0.049；原料=FA 新键 burstStallMs/burstWaveSec/burstWaveBuyBnb/burstWaveSellBnb/burstWaveBuyN，静默阈 30s 独立状态机）；三者 policy={} 同 normal=只拆分类零行为变化；normal 标签改「普通点位（低活跃 / 未进活跃度类型）」；线值=Jev 参考线直译（标定 1361 标签信号三类一致 ~61%，详见类型注释）。PT52=T239 四修回滚（2026-11-25 用户裁定「回滚吧」——chg30≤30+反磨顶门引擎对拍 bt-v281 v33 vs bt-v278 v30：246 票 +3.6771→191 票 +0.2913 = Δ −3.3859 否决；扫描预测 +0.70 失准的机制=门在腿条件上推迟触发点而非删除杀集——快涨期 chg30 恒 >30 的票唯一达标时刻其它键已出窗被永久错过〔SI +0.44/SIGIL +0.23/heyi.ai +0.22/AID +0.21 等合计 +2.7 被切〕+时序扰动新买 35 张负票 ≈−1.2；case 目标虽打中〔大小姐/老板发财/빵쏭 被切〕但代价不可接受；**教训：门效果预测必须引擎级 A/B，fire 点扫描只可粗筛**——PT47/PT48 的引擎 A/B 流程正确、PT49 扫描预测流程翻车） // PT51=T239 四修 G1 暴起门+G4b 反磨顶门（2026-11-25 用户裁定「好，那就这么搞吧」——纯数据优化收刀：chg30Pct≤30〔单变量扫线最优净 +0.262，防冷寂后单 slot 暴起——大小姐 31.4/Kedaengee 64.9 案源；5s 窗实测杀 SI 级大赢家不可用〕+(secSincePeak<15 OR mcapFromPeakPct>10)〔反贴峰久磨，合取净 +0.364——OAO/빵쏭/HSI6900 案源；深回调豁免臂保股城/彪弟〕；两刀杀集重叠小合计 +0.70；⚠案号说明：PT49/PT50 已被并行会话 T240 做市类型二修/三修占用，本条目四修编号顺延 PT51） // PT50=T240 做市类型翻 active:true（2026-11-25 用户裁定「翻 active:true 直接对拍」——bt-v263 实证 v2 识别层兑现：17 fire 含 6 张闪电票全在深砸谷内〔MINI CAO 20:54:54 谷底 curVs=114〕，全被 FP 门拦=全豁 policy 理由逐条实证；翻 true 后全豁实买，bt-v264 对拍 bt-v263 逐票看增量） // PT49=T240 做市类型二修（2026-11-25 用户裁定「使用 curVs，阈值可以调整，但 earlyReturn 的定价太依赖首次购买的额度，可以作为辅助」：价格域改 curVs≤200 主键+earlyReturn≤30 辅助臂——v1=120 实测 bt-v262 闪电票零 fire〔引擎口径坑谷+回测 debounce 200ms 网格双夹击下单 tick 通过窗撞不上〕，组合扫描 200/30 档召回 7 张闪电票且假阳性面 10 最小；案号订正 T237→T240〔T237 已被 Jev 因子化四题占用〕） // PT48=T237 新类型 market_maker_rhythm_pit（2026-11-25 用户提案「做市痕迹票：有庄在搞事，一般来讲会很强势」——金狗集合做市/操控 32 票实证：24 张闪电毕业票 flap 生命 9~72s〔graduation 事件实证〕，节奏三指标与对照干净分离〔tps 中位 2.47 vs 0.57/blkCov 81% vs 17%/gapLe1 95.1% vs 61.2%〕；识别键=tradesPerSecSinceLaunch+blockGapLe1Pct64〔T237 新 FA 键〕；入场价格用户裁定「那就取 120% 试试」〔curVs≤120，坑=拉盘中途深砸 mcapFromPeakPct≥30〕；龄窗 3-60s〔超快票 live 物理接不住，用户裁定「可以不跟」〕；active:false 迭代期，bt 对拍后翻 true 时 bump） // PT47=T239 二修 act30s 上限 3.9→1.9（2026-11-25 用户裁定「砍吧」——24h 全局窗口 bt-v269 档层实证：act30s [2,3.9) 档 23 票合计 −0.721/正票率仅 17.4%（高流量=出货段形状，fire 后多断流被 stallClose 清仓）；用户逐票翻信号页后裁；线取 1.9 非 2.0=类整数线纪律〔0.2→0.19 同族〕，[1.9,2) 实测仅 2 票均非赢家零成本；代价=切 [2,3.9) 档 4 个正票〔케로로 +0.016/코하쿠 +0.055/放屁车 +0.070/진로 두꺼비 +0.165〕知情接受） // PT46=T238 famous_participation_pit 九修：破发豁免臂（2026-11-25 用户裁定「破发豁免吧」）：斜率门加 OR launchMinVsFloorPct < 5——binance 案〔触发@40s 评估时历史最低 vs 地板=+4.22 尚未破发〔键值正确——77s 才砸到 −7.2% 真破发，在触发点之后〕；线 <5=近破发线恰好兜住 40s 点；代价=奶龙中央大学 0 也放行〔漏 1 张 −17% 负票，净账仍正〕；币安之夜 6.95/Fora 8.24/开源圣人 17.45 在首点位仍拦〔其更晚深砸真破发后经本臂换点位重触发〕〕；⚠过程修正：首轮误诊「BNB 域汇率抹平破发」不成立——键无失真，40s 的 +4.22 是时间线真相〔破发在触发后〕 // PT45=T238 famous_participation_pit 八修：陡升+famous 主导豁免组合（2026-11-25 用户裁定「只控拉升斜率」+「可以，就这么落」）：新键 max5sRisePct（5s 窗历史最大涨幅单调 max）+famousEarlyBuySharePct（前 10s famous 买占比）——条件加 (max5sRisePct <= 50 OR famousEarlyBuySharePct >= 30)：开源圣人案 2s +74% 垂直拉∧famous 仅占 30%→拦；来财案 2s +109% 更陡但 famous 占 66%=famous 承认的拉升→放（纯斜率线会先误伤案源——「谁在拉」是真分界）；小狗山 15s +52% 渐进不触发 ✓；Fora/币安之夜 斜率缓不触发（其做市/阴跌判据仍暂缓） // PT44=T238 famous_participation_pit 七修：龄上界 900→300 + 买量下界 buyVolumeBnb≥3（2026-11-25 用户裁定双线「可以」）：①龄上界 300——「famous/聪明钱承认的票回调低点入场，不是吃最后的尾气」（用户原话），24h 扫描 11 票触发分布 24~802s，远尾 KOK 377s〔fwd −6%〕/코하쿠 802s〔fwd −19%〕两负票被砍零误伤，金狗 5 票全 ≤101s 不受影响；②buyVolumeBnb≥3——「没有多少交易量的形态也要拒绝掉」（PinkCare 案：触发@28s buyVol=2.42/trades=19 死盘形状，案源最低小狗山 4.26，2.42~4.26 空档 1.8B 线干净）；⚠快速到峰卸货判据（Fora 案：34s 内 143 行/51 块/ath 182 早期到峰+回撤 54.6%）**暂缓**——用户观察「小狗山 24s 触发 ath 72.6 也是早期快速小峰，到峰速度阈值不好定」，待宽度控制议题一并设计 // PT43=T238 famous_participation_pit 六修：N=2 时 smart 参与众豁免（2026-11-25 用户裁定「N 为 2 的话，看看聪明钱的购买数量，如果超过 2，也可以豁免」）：新键 smartLifetimeBuyN（smart 名单全史参与钱包数，同 famousLifetimeBuyN 口径）——N 必要条件改 (famousLifetimeBuyN>=3 OR (famousLifetimeBuyN==2 AND smartLifetimeBuyN>=3))；小狗山案 24s 时 famous N=2 但 smart 3 钱包已参与（15s 0x1c2b/0x2993/0x8866）→ 解锁；famous=1 不豁免（用户未裁定） // PT42=T238 famous_participation_pit 五修：famous 参与钱包数下界 N≥3 必要条件（2026-11-25 用户纠正「为什么没有限制 famous 的参与者数量？我应该是要求至少为 3 个」——PT37 初版设计遗漏：只放了金额线 0.5B〔沿用 T234 BuyBnb 线〕，N 线仅 PT39 豁免臂〔N≥5〕无下界门槛，T234 conviction 的 N≥3 同款线未移植）：famousLifetimeBuyN>=3 加为必要条件——24h 扫描 74 命中票 N 分布 46/24/3/1，N≥3 收窄到 4 票〔彪弟 N=5 +9.23/binance N=3 +0.555/2 负〕；代价=bibi N=1 右尾票〔f600 +3.84〕被砍+小狗山召回点 24s→31s〔N=2→3，31s 锚 tick 买入仍召回〕+changpengzhao/Pepina 等 N=1/2 右尾被砍——知情接受；5 票专题来财/彪弟/ChillGuy N 均 ≥3 不受影响 // PT41=T239 新类型 steady_trend_climb（2026-11-25 用户提案「金狗『上涨趋势形成后一直拉盘』『散户慢速拉升盘』两分类单独成立一个 pointType」+四项裁定：①价格域最多接受 +80%「先看召回」②斜率带 5~60+act30s≤3.9 双管③policy 先全豁再收紧④前期暴拉断点先跑分布——分布实证无分离度刻意不加；新键 priceMa60SlopePct=MA60 均线 60s 地平线涨跌 %，用户方法「均值回归线往上，拒绝太陡峭也拒绝太平」；182 校准 48 目标票召回 14〔80 档窗口 95% 30min 内翻倍、反例渗透 1/17〕；详见类型注释与交易台账 T239） // PT40=ath 150→200 + 龄下界 30→20（2026-11-25 用户裁定双线放宽）：①ath 线（T234 用户裁 150「保守一点」）抬回 200——ChillGuy 案 190.65 深坑回撤到 +19.9% 价格到位但被 150 拦（用户判据「最高点并不算高；刚放出来暴涨到很高点位才危险」——190 vs 小狗山 580/超汪汪队 357 的分界，200 抬线解锁 ChillGuy 且两票仍拦）；用户预告「涨太高就有死盘，之后还要加宽度控制」留档；②龄下界 30→20——小狗山案 24s 点全过只挂龄（famous 参与 0.554B 已达标+锚 15s 买 0.277B 买盘在场，30s 等待纯误伤；24s 买入后 ath 580=+680%）；15s 抢速门基线不碰（T135 age<15 bot 抢速盘） // PT39=famous 参与众豁免锚买盘门（2026-11-25 用户裁定「豁免 famous 特别多的（5 个或以上）」+「可能过拟合，如果之后发现问题再回退」——知情接受）：新键 famousLifetimeBuyN（famous 全史参与钱包数）≥5 时锚买盘门豁免（famous 众多=最强买盘确认，比等一笔 0.03B 买单强；彪弟案 6 F 钱包快进快出+86s 死寂点锚前 15s 无买=锚门挡死，但 famous 众背书下死寂点是拉盘方起点非死盘）；豁免臂只开锚门（ath 150 线/域/龄等照判） // PT38=famous_departure_pit 二修改名 famous_participation_pit + 删离场门（2026-11-25 用户裁定「那就不要要求非要完全离场。其实如果价格降低到位了，没有离场有什么关系？famous 持有并不是坏事」）：famousCopyWalletCircPct<=1 离场门整段删除——famous 在场持有=背书而非风险（JG-43 补的否证面是「famous 在场作为活跃度豁免的宽口径」，本类型窄口径=参与痕迹+坑位域+反弹确认三锚，坑位域已挡追高）；id 改名审计维度 bump（PT14 先例）；famousLifetimeBuyBnb>=0.5 自身即防「从未参与」票（0 恒 false），离场门删除后联立必要性消失语义安全 // PT37=famous_departure_pit 新类型（2026-11-25 用户裁定「增加这个新的 pointType」——金狗集合 JG 专题：5 票「希望进 famous 坑臂」召回研究归因=现有 famous 两键（净持仓在场/高位重参与）都抓不住「famous 低价参与后离场的坑」形状，新增 famousLifetimeBuyBnb 参与痕迹键；形状三锚=参与痕迹（famous 全史累计买 ≥0.5B）+已离场（famousCopyWalletCircPct ≤1 与上式联立）+坑位域（curVs 双尺/athVsFloor ≤150/mcapFromPeak ≤62）+反弹确认（锚买盘门）；案源=来财 0xc84a…7777 30s 时刻〔famous 3 钱包 1s 买 2.4B 后 4~16s 卖光、curVs=23.07、athVsFloor=148.79 贴 150 线 1.2 点、锚买盘=1，锚后 60s +103%/600s +1200%〕；专属触发腿 priority 18（p16/p17 自触发同款）——ladder 主流腿挂开盘簇门（首波 11 钱包+waves 3）30s 窗口零触发，无腿则类型空转；5 票其余 4 票（彪弟/ChillGuy/超汪汪队/小狗山）形状不符或域外刻意不召回（T210「不求召回」同款定位）；policy 全豁+stuffingOnly（用户裁定 T234 定稿同款——开场 famous 大买大卖形状 act 族必误伤，低活跃风险由三锚兜底） // PT36=类型 active 激活参数（2026-11-25 用户裁定「给 pointType 增加一个是否激活的参数，像这个还在迭代中的，激活为否，不生效」）：每类型带 active 字段，classifyPointType 跳过 active:false 类型（不命中/无 policy/无留痕），assertPointTypesValid 校验 active 必填；slow_develop_early 置 active:false——2026-11-24 OOS 裁定「这一个臂只能处于非激活状态」的延续（触发臂零引用之外，豁免层同样停用；bt-v258 24h 窗实证 37/692 信号〔5.3%，与 OOS 覆盖面同数字〕被三刀形状全豁执行，긴와 0x6862 P1·首买案）；重做三刀〔流量上界〕翻 true 时再 bump // PT35=T236 二修（2026-11-24 用户裁定「holder_quiet_unload 判它大户静默卸货、tail_no_buyer 肯定都是要豁免的，因为这是低速慢热票，其它不合理阻挡的因子门也请先豁免；cheat Jev 检测跟活跃度高的票一样，也是豁免」）：slow_develop_early policy 改全豁+塞单门 {factorCheckArms:'skip', actFront:'pass', cheatCheck:'skip', buyPoint:'stuffingOnly'}（T234 famous_conviction_pit 定稿同款——三刀形状=已验证好票背书：FP 整门直通〔慢速低活跃与 act 族/尾段/卸货臂结构性冲突，逐臂差集会漏〕/cheat 16 题跳过〔一姐案 cheat A_strong coordinated_sell_back+slow_grind_pump 双 strong 即本类型形状本征——引擎拉黑短路在门链外层保留〕/BP 只评塞单门〔BP 活跃度门对 low 形状必拦=放行链必须连坐，塞单门 BP67 明裁机械防线零成本兜底〕） // PT34=T236 新类型 slow_develop_early（2026-11-24 用户提案「前期币没涨过，慢速的相对大额交易」三刀：athVsLaunchPct<60 ∧ sinceLaunchTrades≤40 ∧ bundledAvgTradeBnb300∈[0.13,0.2)——案源 一姐 0xfc23…7777 flap 前期 avgTrade 0.189/26 笔/athVs 39.9 锚后 +499% 毕业；bt-v252 死 cheat A_strong、bt-v254 死 AF1 act=low；两窗+金狗扫描 A 面 84 票基线 中位ATH 4%/≥50% 14% → 三刀全过 22 票 中位 41%/36%〔0.15 下沿误杀 0x5731 +1016/0xbd48 +614、0.2 上沿切 0xf057 +419 留待观察；线值以 A/B 对拍校准〕；policy actFront:'pass' 只豁 AF1——慢速低活跃是形状本征非风险，cheat/BP 照走〔一姐类 A_strong 强庄签名仍拦=知情边界〕） // PT33=T234 九修：athVsFloorPct 线 200→150（用户裁定「保守一点吧」——永生 0x9f70 案：fire 时峰值=配置价 2.86 倍〔+186.15%〕未过 200 线买入后亏 −0.063，用户质疑「过了 2 倍了吧」；线 150=2.5 倍语义：w1003 切 CZCOIN +0.149/与我相关 +0.010 两赢家+永生/梅姿/MEMEROOM/人生决策/JARVIS 等亏票 −0.237 → 9 票 +0.486 vs 200 线 21 票 +0.373；金狗双案源 137.6/114.8 均在 150 内不受影响） // PT32=T234 八修：athVsFloorPct 线 140→200（用户裁定链：小赵=作弊票切掉没问题〔已由龄门 1605s>900 切〕；地板口径 20 票换算=10 票超 140 含 3 赢家〔CZCOIN 198.6/BIGNANCE 140.9/小赵 144.8〕→线 200 保全部赢家、只切加密英雄 235.4〔−0.032 亏票〕；与龄门合算=13 票 +0.606） // PT31=T234 七修：condition 加 tokenAgeSec ≤900 龄上界（2026-11-24 用户裁定「这个策略希望的是 famous 认同明确、流动性潜力没有释放的时候低价入场，肯定偏前期而不是后期」——15 分钟内；w1003 20 票龄分布：≤200s 13 票含全部大赢家〔0x28ea 66s/0x2ee9 72s/CZCOIN 115s/BIGNANCE 74s〕、891~1605s 3 票、3550~4269s 2 票、101832s 福 28h 老票；900s 切 6 票净 +0.012〔代价=切小赵 +0.033〕；金狗双案源均在 900 内不受影响） // PT30=T234 六修：ath 上限换地板口径键 athVsFloorPct（用户裁定「athVsLaunchPct 的相对价格应该跟 currentVsLaunchPct 保持一致，否则首买入价太高就会允许太高的买入点位——或者换个因子」→ 换新键：分母=与 currentVsLaunchPct 逐字同源 T139 地板，首买价太高时如实放大涨幅〔0x28ea 132.09→137.6、0x2ee9 113.92→114.8 均仍 ≤140〕；T213 athVsLaunchPct 首可靠价锚不动〔golden pit 已锁口径〕） // PT29=T234 定稿：policy buyPoint 'skip'→'stuffingOnly'（用户裁定「全豁+stuffingOnly」——塞单门 BP67 明裁机械防线零成本加回，0x28ea 塞单锚 3<8 零影响） // PT28=T234 五修：ath 上限 130→140（0x28ea 贴线误伤案：fire 时 ath=132.09——10× 金狗被 130 帽切出类型〔pt=normal 死 FP〕，2.09 点贴线正是「金额阈值不用类整数线」纪律形状；w1003 分布 130~140 区间空档〔128.36 下一位 141.37〕→抬线零新增死票、唯一新增=0x28ea） // PT27=T234 四修：policy 全豁观察版（2026-11-24 用户裁定「让这一个 pointType 豁免触发后后续的门控，然后回测观察，有一些门可能还是加回来好」：factorCheckArms:'skip'/actFront:'pass'/cheatCheck:'skip'/buyPoint:'skip'——FP 整门直通+cheat 16 题跳过〔引擎拉黑短路在门链外层保留〕+BP 整门直通；观察期形状，结束后按裁定加回或回滚） // PT26=T234 三修：①condition 加 athVsLaunchPct ≤130（2026-11-24 用户裁定「限制代币历史上涨的最大幅度——上涨幅度很大的票流动性已彻底释放、生命周期走完，期望的是小热一把后砸出来的坑」：w1003 全窗 31 类型成交票 fire 时 ath 分布=≥141 死区 16 票 −0.334〔212/190/185/177/169/167/164/163/158/153/151/149/144/141 全亏或碎亏〕vs 赢家聚集带 ≤125〔CZCOIN 122.04/躺赢人生 113.92/小赵 121.5〕；线 130=赢家留 8 点安全距、只多放 FFR/福 −0.014；0x28ea 案 fire 时 ath ~+30 不受影响）②FA 臂 A 剔除臭名昭著钱包（用户裁定「臭名昭著钱包就不算在 famous 命中数量中」：notorious 高位买不构成好票背书——a83b 案；w1003 9 票含 notorious 贡献、剔除后 8 票 N<3 失去匹配免损 +0.165、赢家与我相关 N=5→3 仍过零受损） // PT25=T234 二修：policy cheatCheck g23NoE→g23NoSlowGrind（bt-v241 实证：0x2ee9/0x28ea 两票全被 slowGrindPump=3 唯一 strong 进 A 主判拒 grade=cheat——famous 带量入场形状天然触发 slowGrindPump，黄金坑 g23NoSlowGrind 差集案源 0xa04ee1 同款形状；g23NoSlowGrind=A 主判排 slowGrindPump+去 E 通道两件套正合本类型，差集选型错误修正） // PT24=T234 famous_conviction_pit 新类型（2026-11-24 用户提案「famous/聪明钱强认同健康盘深坑」+裁定：臂 A famous∪smart 高位重参与〔买时 curVs≥+40%、单笔≥0.02B、累计≥0.5B、≥3 钱包〕+深回撤低位坑〔域保留：不开更高 curVs 阈、亏损有限〕+反弹确认+同块跟单≤8 宽松形状门；policy 全套豁免：FP cheatOnly+arb_bot_holdings 豁免〔0x2ee9 死因臂〕/AF1 pass/cheat g23NoE/BP stuffingOnly；案源=躺赢人生 0x2ee9…7777 两信号死 AF1 act_front_low+T198b，锚后 6.9×；四窗探针：域内池臂 A n=333 ge2x 6.9% vs 基线 4.8%、end60mean 1.040 vs 0.995；JG-40「买过」口径否证面由坑底+反弹确认+低位域三锚兜底；域外高 curVs 形状刻意不做〔用户裁定〕） // PT23=T232 补 3 差额键换买侧口径（2026-11-24 用户裁定「是不是区分一下买卖行为」：fire 前 (15,60]/(60,90] 段只计**买入**——MOYNOK 带 0.1022 全为上一波离场卖=坑位回撤本身不该拦，0x4509 带卖 0.25 同族；买侧两案源都=0 零影响；线 0.15/0.12 避开 0.1 类整数） // PT22=T232 补 2 90Ex60 0.1→0.12（bt-v239 回测误伤 MOYNOK 0xc66b：fire 前 60~90s 带 0.1022 全为上一波离场卖单〔rel −71/−69/−67s 三笔 0.0955/0.0051/0.0015〕非热度——黄金坑形状允许的回撤卖压被差额线误拦，−0.4521；0.12 留 17% 余量，仍拦真热形状） // PT21=T232 冷窗 15s 线 0.31→0.4（2026-11-24 用户裁定放宽：0x4509…7777 fire 时刻 15:02:26.2 act15s=0.349 差 0.039——debounce fire +200ms 把 15:02:21 双胞胎离场卖 0.2506 与回场买 0.0988 同窗计入，「由冷转热第一笔买入」本身 0.0988 被离场卖污染；PT10「大于 0.31 再砍」复议兑现；嵌套约束 15s≤30s 在 0.4/0.4 处仍成立）+ 差额上界两线（2026-11-24 用户裁定「act15s 比较大的时候 60s 跟 15s 的差额要控制」→ 60Ex15≤0.15；「应该是还有个 90s」→ 新键 90Ex60≤0.1——火起前一分半都基本冷；MOYNOK 60Ex15=0.108/90Ex60=0、0x4509 两差额=0 零误伤） // PT20=T231 龄上界撤除（2026-11-24 用户裁定「年龄没必要要求小于 900——这个模式空窗期时间长一些根本没关系」：0x4509…7777 案 12 分 10 秒断流把 famous 双胞胎回场推到 910s——窗口关闭后 10 秒错过的黄金坑形状；剩余龄约束=买量带 [4,15B] 事实封顶；同轮 FA 侧 bigBuyerCohortMinBnb 0.2→0.19 类整数线 GAS 裁定） // PT19=T225 五修：condition 加 quietSurgeSellBnb≤0.05（ZEC 0x5bd4…7777 案用户裁定「同一个 slot 上绑着卖出（对倒交易）这种形态应该被拦截」——fire@135s 同秒买 0.604∧卖 0.5084 绑定）+factorCheckArmExempt 加 oversell_residual（用户裁定「也要豁免（不豁免不合理）」） // PT18=T225 三修：condition 加 quietExitOthersBuyBnb≤0.3（用户指令「记录大户之外的总买入不能超过一个线」——湖南 0.597 闪进闪出团伙案；8 票引擎口径：毕业票 max 0.267/湖南 0.597，区间内任意线干净分）+policy factorCheckArmExempt=['fam_holding_thin']（개구리씨 毕业票被 FP3 拦 ×4 案，用户裁定豁免） // PT17=T225 独舞 policy 补 cheatCheck:'g23NoE'（E 通道差集规则集——用户裁定「这一个 pointType 豁免 act=low∧sbw=none」覆盖 AF1 与 cheat E 两道同源拒；不借 T205 全局灰度） // PT16=T225 独舞尾窗口径换 actTotalBnb60Ex15≤0.05（用户裁定 2026-11-23「一分钟活跃度等于 15 秒活跃度」——固定 180s 尾窗对短周期票〔개구리씨 0.1175〕把开盘老买入盖成跟进假阳性；8 票验证 LAB/개구리씨=0、ZEC 1.37 被切、湖南/Willow 等 5 死盘临门段亦 0=死透非胜负手由门链接力筛） // PT15=T225 新类型 strongbacker_solo_dance（用户裁定 2026-11-23「这一个 pointType 豁免 act=low∧sbw=none」）：独舞形态八键（出口快照四键+四件套）+policy={actFront:'pass'} 只豁 AF1（cheat/BP 照走）——bt-v217 实证 LAB 腿触发+FP 过后唯一卡点=AF1 reject_low（T210 stall_restart 同款结构性冲突：死而复生形状锚前窗天然低活跃） // PT14=T224 类型 id 改名（用户裁定「retail_golden_pit 这个名字太泛了」）：retail_golden_pit → famous_holder_cold_pit（label 六要素的 id 化：famous 入场背书+大户在场+冷寂考验+低价坑；「有买入」=机制、「二波潜力」=目标不入 id）——policy/condition 零变化，id 为审计维度 bump // PT13=T223 补 4 curVs 硬上限 33.5（用户裁定 2026-11-23「无论 earlyReturn 多少，curVs 最高 33.5」：挡 0x2c3fdb 94.12/0x94c3cd 38.11 极端背离票——首价尺低但地板尺已拉到天；MOYNOK 30.13 留 3.4 余量，v214 触发面其余全 ≤29.4 零误伤） // PT12=T223 补 3 价格域双尺 OR 线值修正（用户裁定 2026-11-23「那就 earlyReturn < 15」：v16 线 5 实测差 3.2 点——MOYNOK 波首笔引擎真值 earlyReturn=+8.2%〔flap 非 BNB quote 盘换算后口径，−0.9 系我方 quote 域价直除错算〕、地板尺 30.13，两尺背离 22 点；由冷转热第一笔像样买盘不该被地板尺拦） // PT11=T223 补 2 价格域双尺 OR（用户裁定 2026-11-23「给 currentVsLaunchPct 条件增加一个或，如果 earlyReturn 小于 5% 也可以」：地板尺 ≤28.5 ∨ 首价尺 <5——MOYNOK 波首笔案首版线值） // PT10=T223 补 冷窗线放宽（用户裁定 2026-11-23「15 秒窗大于 0.31 再砍好了——由冷转热的第一笔买入可能比较大，如果大的话反而好」+「30 秒窗也得稍微变大一点」：15s 0.12→0.31 / 30s 0.25→0.4——MOYNOK 波首笔 0.13 近失案；嵌套约束 15s≤30s 窗值恒成立故 30s 必须同抬且留余量；60s 0.5/90s 1.0 不动） // PT9=T223 锚点买盘存在门（用户提案「买入点是个买入 或 15s 内有 ≥0.03B 买→死寂不回弹概率大降」+「所有后面要上涨的币都需要有买入」——死寂点不买、等第一笔像样买盘落地〔被挡票更晚点位重 fire=反弹确认等价形式〕；线值用户裁 2026-11-23） // PT8=T222 臭名昭著钱包门 notoriousWalletCircPct≤30（用户点名 bf00 大割「真的用户看到就想躲」；线值用户裁定 2026-11-23：拦 0x37d131 38.9/0xfc305b 43.2/0xcc6b2e 50.3 垄断档，MOYNOK 18.7 距线 11 点安全）+T221 跟单键改全生命周期单调 max 语义（0x2a05 簇 t+23s/fire t+411s 读环剪掉案；≤8 线值不变） // PT7=90s 冷窗 ≤1.0（用户裁定 2026-11-23「是否 1.5 分钟好一些」→选 ≤1.0——0x53691a 盘子刚冷一分钟不够，冷窗扩到 90s 线放宽到 1.0 避过杀正票）+ famous 跟单拥挤门 ≤8（用户裁定「跟单算 famous 买入后 1-2 个 slot」——0x2a05 同块 16 钱包挤爆案，MOYNOK 买点前 4/金鲨号 0 分界） // PT6=v11 冷窗线值收紧（15s≤0.12/30s≤0.25/60s≤0.5——用户裁定「15 秒没有什么特殊的，1 分钟内都要低」；杀 0xa04ee1 类退潮热买） // PT4=v8 裁定 arb_bot_holdings 臂豁免真正落地（PT3 时期该豁免只存在于 commit 信息未写入文件——bt-v202 0xd64e 仍被拦实锤；教训二连：线值改动必须写完跑测试断言全 policy）；PT3=龄 160-900/famous 帽撤除

/**
 * 活跃度线值——单一真相源（T272 起）：高 / 中活跃度判据与低活跃度判据（=中活跃度线的未达线两臂）
 * 都由这一组线值生成。此前 0.49 / 2 在 mid 判据与 low 判据里各写一遍——改 mid 线而漏改 low，
 * 会出现「既不达中线、也不算低活跃」的缝（票静默落兜底）。线值来源见类型注释（Jev 参考线直译）。
 */
const ACTIVITY_LINES = { highBnb: 0.99, highTraders: 4, highMax5sRise: 29.9, midBnb: 0.49, midTraders: 2 };
/**
 * 「回调中」子句——单一真相源（T287 起）：high_activity_pullback_low（原 activity_high）判据的定义子句。
 *   riseLegSec == 0 ∧ fallLegSec > 0 = fire 时刻处于**已确认的下跌腿**中（FA zigzag 摆动阈值
 *   TREND_SWING_PCT=5%：现价较最近确认高点已跌 ≥5%，且自其后的低点尚未确认 ≥5% 的反弹）——
 *   「回调低点」只有事后才知道是低点，可操作的口径=「正在回调、反弹未确认」。
 *   不命中的两种状态刻意不归本类型（落 normal 丢弃，T274）：
 *     riseLegSec > 0（上涨腿中=反弹已确认，买在这里是追涨）；
 *     riseLegSec null ∧ fallLegSec > 0（未定向·整体下跌早期腿——之前没有已确认的上涨，不是回调）。
 *   ⚠与 FP60 rise_leg_absent（factor-pre-buy-check.js armRiseLegAbsent）是同一谓词、方向相反：
 *     那边是 unfired_low_activity 的**拒绝臂**（低活跃度票买在下跌腿=接刀），这边是高活跃度
 *     票的**类型定义**（高活跃度票买在回调=折价）。本类型的 policy 永不激活 rise_leg_absent
 *     （激活=把整个类型拦死；单测锁）。
 *   「大上涨趋势」（用户理念里的前提）**未单独量化进判据**——证据样本不足以再定一条线。
 */
const PULLBACK_IN_FALL_LEG = 'riseLegSec == 0 AND fallLegSec > 0';
/**
 * 「大上涨趋势」背景线值——单一真相源（T287 续起）：high_activity_pullback_low 判据的三条趋势背景子句。
 *   用户理念（2026-12-02）：本臂针对的是「大的上涨趋势中的回调点」——已经活跃度较高、交易比较丰富，
 *   在回调点位上车更稳健；要排除的是「大上涨趋势失去了」的三种形态（读图分组原话）：
 *     ① 跌破大的上涨趋势   → `earlyReturn >= 9.9`：买点较**首笔成交价**仍高约 10%（大趋势仍在）。
 *        earlyReturn=现价/首个被接纳 tick 价−1（FA 既有键；currentVsLaunchPct 是地板锚，分不出
 *        「已回到启动位」的票）；首价缺失时 FA 给 0=不过线（fail-closed）。
 *     ② 回调不是崩盘       → `chg5Pct >= -9.9`：买入前 5 秒跌幅 <10%（3 秒内连续下跌把上一段涨幅全部回吐的
 *        形状，案源 뿌까 0xa2b3b5a7…7777 / Yuki 0x3c83c393…7777）。
 *     ③ 下跌未成势         → `chg30Pct >= -9.9`：买入前 30 秒跌幅 <10%（见顶后已走出一段下跌趋势，
 *        案源 SC 0x2361e9d4…7777 / Bybit AI 0xb4d606eb…7777）。
 *   线值=类整数线纪律（10 → 9.9）。三条都是既有 FA 键，零新因子。
 *   ⚠样本内来源（诚实留档）：线是在集合 11002ace 的 24 张成交票上对照用户 15 张读图分组挑出来的
 *   （留 11 票 +1.0753 B / ROI 48.9%，切 13 票 −0.1369 B）；方向在**独立样本**上成立——被门拦下、
 *   从未成交的同形态买点（另一批票 292 个）事后价格路径：留票 5 分钟末为正 27% 对全体 11%、
 *   2 分钟末中位 −10.9% 对 −21.3%，阈值网格 63 格里 62 格两项占比都不低于全体。
 *   与用户分组不一致（知情边界）：蝴蝶人生2.0 / CMC（用户归 A=深回调到开盘价附近）被 ① 挡；
 *   FROGE（用户归②）买入那一刻与 A 同形、买入后才闪崩，被留。
 *   不采用：`marketCap >= 6`（样本内切掉 9 张全输的地板票，独立样本上方向相反）；`fallLegSec <= 15`
 *   （切掉赢家「1」19s / 蝴蝶 48s）。详档交易台账 T287 续。
 */
const UPTREND_CONTEXT_LINES = { minEarlyReturnPct: 9.9, minChg5Pct: -9.9, minChg30Pct: -9.9 };
const UPTREND_CONTEXT_CONDITION = `earlyReturn >= ${UPTREND_CONTEXT_LINES.minEarlyReturnPct} `
    + `AND chg5Pct >= ${UPTREND_CONTEXT_LINES.minChg5Pct} AND chg30Pct >= ${UPTREND_CONTEXT_LINES.minChg30Pct}`;
/**
 * 「持续交易中」票龄上限——单一真相源（T287 续二起）：high_activity_pullback_low 判据的末位子句。
 *   用户理念（2026-12-02，看完 PT110 小集合 11 票）：本臂的好票「基本就是一直活跃拉盘（我们趁着回调进场）」；
 *   被点名的三张输家「并不认为它们属于活跃票，就是活跃度出现断档或者总体不算活跃」——
 *   金融SI 0xba6a027e…7777（251s：全程稀疏、最长 69 秒无成交后两笔闪一下就买）/ 펭수 0xf44bf42d…7777
 *   （104s：全程每 10~15 秒一笔）/ PETS 0xc993a552…7777（97s：前 59 秒只有 3 笔、32 秒空窗）；同形的
 *   金小川 0x230f3e9c…7777（84s：前 44 秒零成交、最后 30 秒才活跃）。
 *   落成票龄而不是「成交密度」的原因（独立样本=被门拦下从未成交的同形态买点 97 + 292 个的事后价格路径）：
 *     · 密度类量方向相反或不稳——tradesPerSecSinceLaunch（整体活跃）/ 前 30 秒成交额 / 5 秒桶覆盖率 /
 *       连续活跃时长 / 拉盘段 tick 数；样本 B 上「近 30 秒成交占 60 秒比重高（刚热起来）」反而更好；
 *     · 断档线 maxTickGapSec 全样本有效但**控制票龄后消失甚至反向**（老票·无长断档不比老票·有长断档好）
 *       =票龄的代理；样本内的断档票全是老票，被票龄线覆盖，不单独加；
 *     · **票龄在两个独立样本上都单调**（2 分钟内曾涨 ≥10% 占比随票龄递减：A 50→67→60→25→33→14%、
 *       B 36→32→25→13→7→7%），与早期高活跃度研究同向（利润几乎全在买入时票龄 <30 秒的票上）。
 *   语义=「还在第一分钟的连续活跃段」：票的整段生命就是那波活跃拉盘，回调低点是这波拉盘里的回调；
 *   超过一分钟后才出现的高活跃度回调点多是老票再热 / 沉寂后闪一下，不是这个趋势。线值=类整数线纪律（60→59.9）。
 *   ⚠已过趋势三子句的独立子集样本很小（9 / 26 个），票龄方向在其中一份里不稳（老票 7 张反而略好）——
 *     票龄线的依据主要是两批大样本 + 样本内成交票（6 张赢家 19~53s、4 张输家 84~251s）。详档交易台账 T287 续二。
 *   ⚠本子句在**类型判据**里，不在买腿 condition 里——不影响 FA preFilter 的 age 区间并集（红线 14 只管买腿）。
 */
const CONTINUOUS_TRADE_MAX_AGE_SEC = 59.9;
/** burst 五键线值——单一真相源（T272 起）：activity_burst 判据与 activity_low 的「显式排除 burst」补集臂共用 */
const BURST_LINES = [
    { key: 'burstStallMs', op: '>=', line: 30000 },     // 之前完全静默 ≥30s
    { key: 'burstWaveSec', op: '<=', line: 30 },        // 波长 ≤30s
    { key: 'burstWaveBuyBnb', op: '>=', line: 0.29 },   // 波内买 ≥0.29 BNB
    { key: 'burstWaveBuyN', op: '>=', line: 3 },        // 波内买 ≥3 笔
    { key: 'burstWaveSellBnb', op: '<', line: 0.049 },  // 波内卖 <0.049 BNB（纯买涌入）
];
/** burst 正向判据（五子句 AND） */
const BURST_CONDITION = BURST_LINES.map((l) => `${l.key} ${l.op} ${l.line}`).join(' AND ');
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
const STEADY_ONLY_ARM_ACTIVATE = [];

const STEADY_TREND_CLIMB_POLICY = {
  factorCheckArms: 'skip',
  // T253b（2026-11-28 用户裁定「激活这个门控」）：skip 下显式激活反作弊识别臂
  // wash_wallet_cluster（买笔占比>80 ∧ ≥0.02B 对倒钱包≥4）——其余 FP 臂保持全豁
  // （慢速低活跃是形状本征），只有对倒臂可拦。
  // T255（2026-11-28 用户裁定「把 fam_holding 加入到拦截吧」）：再加 famous 在场
  // 薄盘/砸落两臂（fam_holding_thin/fam_holding_dumping——漏面 A4 唯一净正候选，
  // 87% 精度）。判据（类型命中条件）不变。
  factorCheckArmActivate: ['wash_wallet_cluster', 'fam_holding_thin', 'fam_holding_dumping',
    'holder_trend_loss', 'bundle_extreme',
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
    // 注：T313 续二十一 续 steady_big_order（FP78）与续二十五 steady_low_density（FP79）已于 PT152（2026-12-12）经 w3 样本外验证后回退不激活（因子门代码留存休眠）
    ...STEADY_ONLY_ARM_ACTIVATE],
  actFront: 'pass',
  cheatCheck: 'skip',
  buyPoint: 'stuffingOnly',
};

/** 类型注册表（有序=优先级阶梯，首匹配胜出；normal 兜底恒在末位） */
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
        active: true,
        label: '下跌止损后·涨势恢复回补：下跌止损清仓后重新走出确认上涨腿',
        condition: 'boughtByPointType IS NOT NULL AND lastExitKind == \'downtrend\' '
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
        active: true,
        label: '断流后·交易流恢复回补：断流止损清仓后交易流恢复且恢复是上涨',
        condition: 'boughtByPointType IS NOT NULL AND lastExitKind == \'stall\' '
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
        id: 'stall_reignition_reentry',
        // ★active:false = 不激活（2026-12-01 用户裁定「这一臂先把代码落了，但是先不激活（ROI 不到 15%
        // 且收益聚焦，我觉得风险略高，之后再优化一轮再说吧）」）：分类跳过 + 绑定腿（主包 P21）不组装
        // ——现行买卖零行为变化；实验级 --point-types 显式列出本类型才启用（T236 slow_develop_early /
        // T238 famous_participation_pit 同款机制）。重测后翻 true 时 bump POINT_TYPE_VERSION。
        // ⚠排位=阶梯首位（启用时首匹配认领）。判据里的 boughtByPointType IS NOT NULL 把从未买过的票排除
        //   在外，首回合信号不可能命中；但「买过并清仓」的票上，**任何买腿**（不限 P21）满足再点火形状的
        //   信号都会归到本类型并走它的全豁 policy（类型按形态认领、与腿无关）——四个对拍窗口里首回合腿
        //   从不在清仓后再买（回补回合数=回补信号数逐窗相等），实测零影响；这是启用本类型时的机制前提。
        active: false,
        label: '断流再点火回补：买过并清仓的票安静 ≥60 秒后再出现像样买单',
        // T279（2026-12-01 金狗×持续上涨臂研究的落点，详档交易台账 T279）：通用「再点火回补」——首回合
        // 清仓后，票安静 ≥60s（quietSpanMs）再出现点火（波龄 ≤30s、15s 内最大单笔买 ≥0.05B、最新一笔是
        // 买入）。类型判据=形状本身；专属腿 P21 的 condition 在此之上再加五道门（价 ≤+50% / 点火 ≥0.09B /
        // 历史最高位置 ≤+120% / 全史任意 10 秒急跌 ≤30% / 票龄 15~1200s）。
        // policy 全豁+塞单门（T234/T236 定稿同款）：再点火信号锚前窗天然低活跃（AF3 必拒）、价格位置
        // 可能超 BP 统一位置门、因子门常规臂链在冷寂后首笔上必拦（T210 停滞再启动同款结构性冲突）——
        // 门控全部写进腿条件（线值随包可调、改线不必 bump 本注册表）；塞单门=机械防线零成本兜底。
        condition: 'boughtByPointType IS NOT NULL AND quietSpanMs >= 60000 AND quietSurgeSec <= 30 '
            + 'AND anchor15sMaxBuyBnb >= 0.05 AND anchorTickIsBuy == 1',
        policy: {
            factorCheckArms: 'skip',
            actFront: 'pass',
            cheatCheck: 'skip',
            buyPoint: 'stuffingOnly',
        },
    },
    {
        id: 'famous_holder_cold_pit',
        active: true,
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
          factorCheckArmExempt: ['act_low', 'holder_trend_loss', 'slow_pump_unload', 'arb_bot_holdings'],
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
        active: true,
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
        id: 'famous_conviction_pit',
        // ★active:false = 关闭（PT143，2026-12-10 用户裁定「那就关闭这一臂吧」——看完六个实验里本类型
        //   13 次成交〔10 张不同的票〕全部亏损的信号页后）：分类跳过（不命中/无 policy/无留痕），原本落
        //   本类型的信号回落后续类型〔弱庄币/聪明钱持续上涨/持续上涨/做市/高活跃度回调/未火低活〕、按接住
        //   它的那个类型自己的 policy 走门，都不命中则 normal 丢弃；本类型无专属腿，无腿可停。判据与 policy
        //   原样保留（T313 续十三的显式激活臂 prior_buyers_gone 仍在 policy 里），实验 config.pointTypes.active
        //   ={famous_conviction_pit:true} 可按实验重新启用（T242 通道）；重新全局启用时 bump POINT_TYPE_VERSION。
        //   依据：新数据区六个实验 13 次成交 0 盈利 Σ -0.3012 B，买入后 29 秒 ~ 3 分 46 秒内全部止损离场
        //   （断流止损 8 张 / 下跌止损A 1 张 / 下跌止损腿 2 张）；共同点=买点之前那波拉升的参与者大部分
        //   已经走了（像样买家留存 17% ~ 58%），「深坑 + 反弹确认」没等来第二波。
        active: false,
        label: 'Famous/聪明钱高位重参与-深回撤低位坑-反弹确认-二波潜力币',
        // T234（2026-11-24 用户提案「famous/聪明钱强认同健康盘深坑」+裁定）：案源
        // 躺赢人生 0x2ee9…7777——famous 首波高位买入（curVs +64~85%）快速翻手砸坑
        // → 坑底（域内 +28%、坑深 −40%）P1 首买信号 fire → 死 AF1 act_front_low
        // +T198b arbBot 臂，锚后 6.9×。形状三锚：臂 A 高位重参与（买时 curVs≥+40%、
        // 单笔 ≥0.02B、累计 ≥0.5B、≥3 钱包——用户裁定「参与要重」；「买过」口径与
        // JG-40 否证面的分野=坑底+反弹确认+低位域三锚）+ 深坑（拉到 ≥2× 后回撤
        // ≥38%）+ 反弹确认（PT9 锚买盘门）。域裁定（用户原话「不开当前VsLaunchPct
        // 的更高购买阈，确认买在低位，即使亏损也是有限亏损」）：低位域保留（黄金坑
        // PT23 双尺同款），域外高 curVs 坑刻意不做（亏损无界；四窗探针域外池 stall
        // 出血 46%）。跟单门（用户裁定「famous 跟单一般看同区块…尤其是同区块」）=
        // 同块语义 famousFollowBlockMaxWallets ≤8 宽松形状门（域内池线扫中性——
        // 形状定义非胜负手；0x2ee9 同块 max=3，2s 口径 14 是顶部追高段跟单）。
        // 域内池臂 A 探针：n=333 ge2x 6.9% vs 基线 4.8%、end60mean 1.040 vs 0.995。
        // policy 全套豁免（用户裁定）：FP cheatOnly（+slow_pump_unload/arb_bot_holdings
        // 臂豁免——后者=案源死因臂，T198b 流通腿之外的兜底）、AF1 pass（坑时活跃度
        // 天然低=结构性必死）、cheat g23NoSlowGrind（A 主判排 slow_grind_pump+去 E
        // 通道——famous 带量入场天然触发 slowGrindPump 假阳性〔0xa04ee1/0x2ee9 同款〕
        // 且 act=low∧sbw=none 结构性必死；A 其余通道/L/M/N 照判）、BP stuffingOnly
        // （点位评判全豁只留塞单门）。
        condition: 'tokenAgeSec >= 60 AND tokenAgeSec <= 900 '
            + 'AND mcapFromPeakPct <= 62 '
            + 'AND athVsFloorPct <= 150 '
            + 'AND (currentVsLaunchPct <= 28.5 OR earlyReturn < 15) AND currentVsLaunchPct <= 33.5 '
            + 'AND famousSmartHighBuyBnb >= 0.5 AND famousSmartHighBuyN >= 3 '
            + 'AND famousFollowBlockMaxWallets <= 8 '
            + 'AND (anchorTickIsBuy == 1 OR anchor15sMaxBuyBnb >= 0.03)',
        // T234 定稿 policy（2026-11-24 用户裁定「全豁+stuffingOnly」）：famous/聪明钱
        // 重参与=已验证好票背书 → FP 整门直通 / AF1 直通 / cheat 16 题跳过（引擎
        // 拉黑短路在门链外层保留）/ BP 只评塞单门（BP67 用户明裁机械防线零成本兜底
        // ——0x28ea 塞单锚 3<8 不拦兑现票）。逐门估价（w1003+金狗）：cheat 等额簇
        // 通道本样本该豁（拦 kroea 免损 +0.017 vs 拦 0x28ea 错失 +0.134 净 −0.117，
        // 假阳性已被 ath≤140+notorious 剔除收紧吸收）；FP dump 族噪声级（净 ≈−0.03）；
        // 生产/新窗若见等额簇死票成群再议 cheat 差集加回（g23NoEql）。
        // T313 续十三（2026-12-10 用户看 阿喵特拉斯 0x5b4c79aa…7777 的 ticks 页后裁定「好，改吧」）：在「全豁」之上
        // 显式激活「前期买家已跑光」臂 prior_buyers_gone（FP75）——买点前累计买入 >=0.03B 的钱包 >=5 个、
        // 其中仍持有的占比 <25% → 拒（armed 模式：只拦这一条臂，其余照旧全豁）。依据：六个实验里本类型 13 次成交
        // 0 盈利（Σ -0.3012 B），共同点是买点之前那波拉升的参与者大部分已经走了（像样买家留存 17% ~ 58%）；
        // 同提交对照臂上 <25% 命中 纸片猪 / 量子比特猫 两张。
        policy: {
          factorCheckArms: 'skip',
          factorCheckArmActivate: ['prior_buyers_gone'],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
    },
    {
        id: 'famous_participation_pit',
        // ★active:false = 不激活（2026-11-27 用户裁定「整个这个 pointType 设置为不激活。
        // 原因很简单，这个臂的起源是那几个被操盘严重的票，但是其盘形并不常见，通用价值
        // 不太行，要召回它们损失票就会太多，先恢复到最好的策略版本吧但是设置为不激活，
        // 之后如果再有想法再试试」）：分类跳过（不命中/无 policy/无留痕），回落后续
        // 类型走正常门链；P18 专属绑定腿不组装（T242）。翻 true 时 bump POINT_TYPE_VERSION。
        active: false,
        label: 'Famous参与-坑位-反弹确认-二波潜力币',
        // T238（2026-11-25 用户裁定「增加这个新的 pointType」）：金狗集合 JG 专题
        // 5 票「希望进 famous 坑臂」召回研究归因——现有 famous 两键抓不住本形状：
        // famousCopyWalletCircPct（净持仓在场）对「快进快出后离场」恒 0、
        // famousSmartHighBuyBnb/N（买时 curVs≥40% 高位重参与）对「低价段参与」恒 0。
        // 案源=来财 0xc84a…7777（用户标签「famous 离场形成黄金坑+冷却后启动」）：
        // famous 3 钱包 1s 内买 2.4B、4~16s 卖光（快进快出离场）→ 39~42s 坑位
        // 窗口（curVs=26.6/athVsFloor=148.79 贴 150 线 1.2 点/mcapFromPeak=50.5/
        // 锚买盘=1/followBlock=2）→ 锚后 60s +103%/600s +1200%。对拍 bt-v262
        // +1.2966 案源完整兑现（39.2s p18 fire→+648%），SI −0.0013 全豁代价首证。
        // **PT38 二修（2026-11-25 用户裁定「那就不要要求非要完全离场。其实如果
        // 价格降低到位了，没有离场有什么关系？famous 持有并不是坏事」）**：离场门
        // famousCopyWalletCircPct<=1 整段删除——famous 在场持有=背书（JG-43 补的
        // 否证面是「famous 在场作为活跃度豁免的宽口径」，本类型窄口径=参与痕迹+
        // 坑位域+反弹确认三锚，坑位域已挡追高）；id 改名 famous_participation_pit
        // （departure=离场不再贴切，审计维度 bump PT14 先例）。famousLifetimeBuyBnb
        // >=0.5 自身即防「从未参与」票（0 恒 false），联立必要性消失语义安全。
        // **PT39 三修（2026-11-25 用户裁定「豁免 famous 特别多的（5 个或以上）」+
        // 「可能过拟合，如果之后发现问题再回退」——知情接受）**：锚买盘门加 famous
        // 参与众豁免臂——famousLifetimeBuyN≥5 时锚门豁免（famous 众多=最强买盘确认，
        // 比等一笔 0.03B 买单强）。彪弟案：6 F 钱包快进快出、86s 死寂点锚前 15s
        // 无买（0.002<0.03）被锚门挡死——但 5 famous 参与背书下，死寂点是拉盘方
        // 起点而非死盘（锚后 100s +244%/600s +1195%）；T210 stall-restart 同款
        // 结构（信号在静默后首笔 tick 触发，锚前窗天然空）。豁免臂只开锚门
        // （ath 150 线/域/龄等照判——ChillGuy 4 F 钱包<5 不豁免仍挂 ath 线）。
        // **PT40 四修（2026-11-25 用户裁定「都执行」——ath 150→200+龄下界 30→20）**：
        // ①ath 线抬 200：ChillGuy 案 190.65（30s 已 +152%、70s 封顶 190.65——「刚
        // 放出来快速涨但高度不算高」形状）深坑回撤到 +19.9% 价格到位被 150 拦；
        // 用户判据「最高点并不算高；刚放出来暴涨到很高点位（过热/被操盘）才危险」
        // ——200 抬线解锁 ChillGuy，小狗山 580/超汪汪队 357 仍拦；用户预告「涨太高
        // 就有死盘，之后还要加宽度控制」留档。②龄下界 20：小狗山 24s 点全过只挂
        // 龄 30（famous 0.554B 达标+锚 15s 买 0.277B 在场，30s 等待纯误伤；24s
        // 买入后 ath 580=+680%）；15s 抢速门不碰。
        // 形状三锚：①参与痕迹 famousLifetimeBuyBnb ≥0.5B（famous 名单全史累计
        // 买入额，单调「参与过」口径——famous 参与过的盘，离场=坑更干净、在场=
        // 持有背书，两可）②坑位域（curVs 双尺 + athVsFloor ≤200 + mcapFromPeak
        // ≤62，T234 同款线〔ath 线 PT40 抬〕）③反弹确认（PT9 锚买盘门）+ 同块
        // 跟单 ≤8 宽松形状门。
        // 刻意不放 act 冷窗族——开场 famous 大买大卖形状本征 act 窗必高（来财 30s
        // act30s=13.4），低活跃风险由 policy actFront pass + 三锚兜底。刻意不召回
        // 域外/超涨票（超汪汪队 curVs 最低 36.8 域外、ath 357 超线，T210
        // 「给一个好票模式一条通路，不求召回」同款定位）。
        condition: 'tokenAgeSec >= 20 AND tokenAgeSec <= 300 '
            + 'AND buyVolumeBnb >= 3 '
            + 'AND athVsFloorPct <= 200 '
            + 'AND mcapFromPeakPct <= 62 '
            + 'AND (currentVsLaunchPct <= 28.5 OR earlyReturn < 15) AND currentVsLaunchPct <= 33.5 '
            + 'AND famousLifetimeBuyBnb >= 0.5 '
            + 'AND (max5sRisePct <= 50 OR famousEarlyBuySharePct >= 30 OR launchMinVsFloorPct < 5) '
            + 'AND (famousLifetimeBuyN >= 3 OR (famousLifetimeBuyN == 2 AND smartLifetimeBuyN >= 3)) '
            + 'AND famousFollowBlockMaxWallets <= 8 '
            + 'AND (famousLifetimeBuyN >= 5 OR anchorTickIsBuy == 1 OR anchor15sMaxBuyBnb >= 0.03) '
            + 'AND max5sRisePct >= 39 '
            + 'AND (priceMa60SlopePct IS NULL OR priceMa60SlopePct >= 0)',
        // T234 定稿同款全豁+stuffingOnly（用户裁定 2026-11-25）：famous 离场砸盘
        // 形状天然触发 FP dump 族与 cheat slowGrind 假阳性，且 act 族臂对开场
        // famous 大买大卖必误伤——全豁观察版起步，对拍后按数据收（T234 PT27→
        // PT29 同路径）。引擎拉黑短路在门链外层保留；BP67 塞单门零成本兜底。
        policy: {
          factorCheckArms: 'skip',
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
    },
    {
        id: 'suspected_weak_zhuang',
        active: true,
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
            'holder_trend_loss', 'bundle_extreme',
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
            // 注：PT152（2026-12-12）回退 steady_big_order，三份清单恢复逐字相同 = 家族公共 15 条
            'dev_unwound'],
          actFront: 'pass',
          cheatCheck: 'skip',
          buyPoint: 'stuffingOnly',
        },
    },
    {
        id: 'smart_money_trend_climb',
        active: true,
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
        active: true,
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
        id: 'slow_develop_early',
        // ★active:false = 不激活（2026-11-25 用户裁定「像这个还在迭代中的，激活为否，
        // 不生效」+2026-11-24 OOS 裁定「这一个臂只能处于非激活状态」的延续）：分类
        // 跳过（不命中/无 policy/无留痕），回落 normal 走全门链。重做三刀（流量上界
        // 约束慢速）翻 true 时 bump POINT_TYPE_VERSION。
        active: false,
        label: '缓慢发育潜力币早期点位',
        // T236（2026-11-24 用户提案「前期币没涨过，慢速的相对大额交易」三刀）：
        // 案源=一姐 0xfc23…7777（flap）——前期 75s 26 笔/tpm 20.8/捆绑 avgTrade
        // 0.189/athVs 39.9，锚后 +499% 毕业；bt-v252 死 cheat A_strong、bt-v254
        // 死 AF1 act=low。三刀（用户逐条裁定）：
        //   ①买入点位之前没涨过：athVsLaunchPct < 60（锚前最高价较发行价涨幅——
        //     「发布之后没涨过太多」；null=无可靠价 fail-closed 不命中）
        //   ②总交易数量不多（慢速）：sinceLaunchTrades ≤ 40（FA 全史总笔数新键）
        //   ③相对大额：bundledAvgTradeBnb300 ∈ [0.13, 0.2)（FA 捆绑口径新键——同块
        //     等额 ≥2 钱包并一个实体；0.15 下沿会误杀 0x5731 +1016/0xbd48 +614、
        //     0.2 上沿切 0xf057 +419——线值以 A/B 对拍校准，FA 键口径与扫描地板
        //     分母略异）
        // 两窗+金狗扫描：A 面 84 票基线 中位ATH 4%/≥50% 14% → 三刀全过 22 票
        // 中位 41%/≥50% 36%（赢家梯队 0xbd48 +614/一姐 +499/0x824c +487/0x042b
        // +146/0xe637 +98/0x8cf3 +68/0x09f0 +58/0xf6bd +56；代价 ~14 票平庸/死盘）。
        // 排位=著名类型之后（famous 背书票保持更强豁免 policy 优先命中）。
        // policy 全豁+塞单门（PT35 二修，2026-11-24 用户裁定）：三刀形状=已验证好票
        // 背书——FP 整门直通（慢速低活跃与 act 族/尾段/卸货臂结构性冲突，逐臂差集会
        // 漏：对拍 1 面上 act_near_dead/fam_holding/holder_quiet_unload 均命中过类型票）；
        // cheat 16 题跳过（一姐案 A_strong coordinated_sell_back+slow_grind_pump 即本
        // 类型形状本征=用户裁定「跟活跃度高的票一样豁免」；引擎拉黑短路在门链外层
        // 保留）；BP 只评塞单门（BP 活跃度门对 low 形状必拦=放行链必须连坐，
        // BP67 塞单门明裁机械防线零成本兜底——T234 famous_conviction_pit 定稿同款）。
        condition: 'athVsLaunchPct < 60 '
            + 'AND sinceLaunchTrades <= 40 '
            + 'AND bundledAvgTradeBnb300 >= 0.13 AND bundledAvgTradeBnb300 < 0.2',
        policy: {
            factorCheckArms: 'skip',
            actFront: 'pass',
            cheatCheck: 'skip',
            buyPoint: 'stuffingOnly',
        },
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
        active: false,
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
        //   firstBlockBuyShare<0.25（逐块逐步拉盘）+ bundleBlockDensityPct 50→55（强做市）+ tradedBlkCount≥8（块数下限）+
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
            + 'AND firstBlockBuyShare < 0.25 '
            + 'AND tradedBlkCount >= 8 '
            + 'AND minMaxBlockSpan >= 8 '
            + 'AND bundle2WalletBnbSharePct >= 60 '
            + 'AND launchBundleClusterSharePct <= 40 '
            + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 '
            + 'AND sinceLaunchTrades <= 80 AND tradedBlkCount <= 20 '
            + 'AND famousBuySharePct <= 20 AND famousHoldSharePct <= 15 '
            + 'AND (famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100) '
            + 'AND top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40 '
            + 'AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)',
        policy: {
            factorCheckArms: 'skip',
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
        //   ∧ firstBlockBuySupplyPct<20（首块买入占总供应量：A2G80F20，与静态预测逐位全等、零推迟）
        //   ∧ launchBundleClusterSharePct<=40 ∧ currentVsLaunchPct∈[80,600]
        //   ∧ tradedBlkCount∈[8,70]（上限 70=B70 臂）∧ minMaxBlockSpan>=8
        // 「触发是触发、过滤是过滤」：识别只管认出来，买点好坏交给本类型自己的因子门——替换式 armed
        //（factorCheckArms:'skip' + 显式激活两条臂）：
        //   mm_heavy_sell_pressure（A2G80F20_SP110：netLong<=50 ∧ curVs>110 卖压偏重）
        //   mm_notorious_holder（B70_CD3_NOT10：notoriousWalletCircPct>=10 臭名昭著钱包重仓）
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
        condition: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 '
            + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 '
            + 'AND bundle2WalletBnbSharePct >= 60 '
            + 'AND firstBlockBuySupplyPct < 20 '
            + 'AND launchBundleClusterSharePct <= 40 '
            + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 200 '
            + 'AND tradedBlkCount >= 8 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 8',
        policy: {
          factorCheckArms: 'skip',
          factorCheckArmActivate: ['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_big_buyer_dumping', 'mm_pure_pair_share', 'mm_fast_block_pull', 'mm_pulse_leg', 'mm_burst_then_dry', 'mm_holder_stall'],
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
    {
        id: 'high_activity_pullback_low',
        // T287 重新激活 + 改名（2026-12-02 用户裁定「将高活跃度 typepoint 重新设置为激活」+ 理念「高活跃度票的
        // 最佳买入点是大上涨趋势中的回调点位，因为已经活跃度较高，交易比较丰富，在回调点位上车更加稳健，
        // 胜率会更高」+「point type 名字也需要改，改为：高活跃度票持续交易中的回调低点」）：T275 的下架撤销，
        // 判据=三要素对应名字——①「高活跃度票」：T244 高线（临近 30s 成交额 ≥0.99 BNB ∧ 近 10s 独立交易者 ≥4）
        // ②「持续交易中的」：T273 非尖刺上界保留（max5sRisePct ≤29.9——证据样本全部在此线内）
        // ③「回调低点」：PULLBACK_IN_FALL_LEG（买点处于已确认的下跌腿=回调中、反弹未确认；口径与不命中的
        //   两种状态见常量注释）。
        // **id 同步改名** activity_high → high_activity_pullback_low（用户追加裁定「activity_high 也要改」；T280 activity_low →
        // unfired_low_activity 先例）：id=用户命名的 id 化（高活跃度票 + 回调低点）。⚠旧实验 config.pointTypes.active 里的
        // 'activity_high' 键自 PT109 起为未知键=启动防线 fail-fast 拒启（存量 completed 实验不重启不受影响；克隆/复现须用
        // --point-types 显式清单写新 id——12-01 起带显式激活表的实验全部带旧键，原样克隆会拒启）。刻意不设旧键别名（同 T280）。
        // 证据（auto-memory hm-fall-leg-carve-study；⚠盈亏来自主包 v83 回测=早于 T277/T278，现行卖腿下的
        // 真实结果以 T287 引擎对拍为准）：高活跃度真实成交 64 票（三窗去重）按成交时刻腿状态切——
        // 下跌腿 19 票 +0.92 B / ROI 24.3%（5 张大赢家）/ 上涨腿 45 票 −0.12 B / −1.3%，三窗方向一致；
        // 原始形态本身并不好——被门链拦下的 343 个同形态买点 2 分钟内曾涨 ≥+10% 仅 20%，成交的 19 票是
        // 门链筛剩的约 5%：本类型=「高活跃度 ∧ 回调中 ∧ 过现行全门链」，门控一个不加豁免。
        // 不归本类型的高活跃度买点（上涨腿中/未定向下跌/尖刺）→ mid（已下架且上界挡住）→ unfired（活跃度
        // 不达）→ normal 丢弃，与 T275 以来一致。
        // **T287 续（PT110，2026-12-02 用户裁定「落吧」）**：判据再加「大上涨趋势」背景三子句 UPTREND_CONTEXT_CONDITION
        // （earlyReturn >= 9.9 ∧ chg5Pct >= -9.9 ∧ chg30Pct >= -9.9——大趋势仍在 / 回调不是崩盘 / 下跌未成势；
        // 线值、案源与独立样本证据见常量注释）。不达线的回调低点同样落 normal 丢弃。
        // **T287 续二（PT111，2026-12-02 用户裁定「好，落」）**：再加「持续交易中」票龄上限 `AND tokenAgeSec <= 59.9`
        // （CONTINUOUS_TRADE_MAX_AGE_SEC 单一真相源——还在第一分钟的连续活跃段；用户点名 金融SI / 펭수 / PETS
        // 「不算活跃票：活跃度断档或总体不活跃」→ 密度类量不泛化、票龄在两个独立样本上单调；见常量注释）。
        // **T313 续二十九（PT153，2026-12-12 用户裁定「去掉这个买入臂」）**：active:false——三窗基线（PT152）仅成交
        // 2 票全亏（chocho小猫 −0.0147 / SI −0.0282，合 −0.0429 B）、w3 样本外零触发；触发即「高活跃+已涨回调低点」的
        // 追高形状（被 big_buy_defer 拦下的 9 个信号事后也全负），全负期望、命中太少，不值得保留。判据/policy 保留留档，
        // 实验 config.pointTypes.active 可按实验重新启用。
        active: false,
        label: '高活跃度票持续交易中的回调低点',
        condition: `actTotalBnb30s >= ${ACTIVITY_LINES.highBnb} AND actTraders >= ${ACTIVITY_LINES.highTraders} `
            + `AND max5sRisePct <= ${ACTIVITY_LINES.highMax5sRise} `
            + `AND ${PULLBACK_IN_FALL_LEG} `
            + `AND ${UPTREND_CONTEXT_CONDITION} `
            + `AND tokenAgeSec <= ${CONTINUOUS_TRADE_MAX_AGE_SEC}`,
        // policy={}：FP 全臂（常规臂链）→ AF3 → CF1 → BPF3，现行全门语义不加豁免；
        // ⚠factorCheckArmActivate 永不加 'rise_leg_absent'（=本类型的定义子句，激活即拦死整个类型）
        policy: {},
    },
    {
        id: 'activity_mid',
        // T275 下架（2026-12-01 用户裁定「磨损巨大形不成形状先下掉」）：active:false=分类跳过+判据保留；翻 true 重启时 bump 版本
        //（T287 2026-12-02 用户裁定「中活跃度不管」——三类型里只有高活跃度重新激活并改名 high_activity_pullback_low）
        active: false,
        label: '中活跃度低价票：临近买点有持续成交',
        // T274：显式上界 <high 线——完全独立判断（不再隐式兜住「达高档吞吐但其它子句不过」的票；
        // 那些票自 PT96 起不被任何类型捕捉=丢弃不交易）
        condition: `actTotalBnb30s >= ${ACTIVITY_LINES.midBnb} AND actTotalBnb30s < ${ACTIVITY_LINES.highBnb} AND actTraders >= ${ACTIVITY_LINES.midTraders}`,
        policy: {},
    },
    {
        id: 'activity_burst',
        // T275 下架（同 activity_mid：分类跳过+判据保留；翻 true 重启时 bump 版本）
        active: false,
        label: 'burst 涌入低价票：长时间沉寂后秒级买入涌入',
        // T272：判据改由 BURST_LINES 生成（内容与原字面量逐字相同）——线值单一真相源，
        // 与 activity_low 的「显式排除 burst」补集臂联动。
        condition: BURST_CONDITION,
        // T254（2026-11-28 用户裁定「burst 豁免 act_low 门的，否则为啥是 burst」）：
        // 类型判据本身=fire 时刻 burst 波在场（判断层用同一份触发层因子表）——活跃度
        // 语义已由分类给出；快照判序（CD422 5s 密集窗）与 FA burst（30s surge 窗）口径
        // 不同轴会判 low 拦掉真 burst（0xc4b0086f P1 案）。差集撤 act_low 臂 + AF 直通；
        // 其余臂（pvp/作弊类/塞单门）照拦——act_low 撤除后 pvp_no_big_participation
        // 会接棒拦「无像样买家的 burst」（照拦）。
        policy: {
            factorCheckArmExempt: ['act_low'],
            actFront: 'pass',
        },
    },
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
        active: true,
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
    // ── T315 前期流动性充裕·低位入场（2026-12-09 用户裁定）──
    // 理念（用户原话）：「不去纠结『流动性的来源』，现在看来，庄操盘手段各异，流动性来自普通用户
    // 也未尝不可……代币创建过后一段时间，流动性相当部分来自大户/捆绑交易，并且价格上涨一定幅度后
    // 不大降或持续慢速上涨，尽可能寻找一个好的低价点位买入。」——与做市类型（T313：要求节奏形态）
    // 的区别=不检测流动性形态，只看「量大 + 涨过 + 有大户」三个买入时可见的事实。
    // 判据四子句（满足即买，不等待回踩——用户「满足条件即买吧」）：
    //   ① tokenAgeSec >= 5：票龄下限（用户「可以」）——避免刚出生第一两块就触发；**不设上限**。
    //   ② currentVsLaunchPct >= 60：涨幅下限。用户初值 40%（「可以先设置 40%，再调整」）→ 全市场
    //      按块重放（2927 票 / 48 组线值，scripts/mm-shape-study/t30·t30b）后用户改 60%：+40~60% 段
    //      贡献 73% 触发但模拟 ROI 仅 0.8%（638 票 26% 胜），+60~80% 段 ROI 19.5%——「涨了 40%」
    //      信号太弱、多数是刚拉一下就回去。极简离场模拟下 L=60 触发 581 票 29% 胜。
    //   ③ launchBigBuySharePct >= 30：大户∪等额捆绑合计买额占累计买额 ≥30%（FA 键 = launchBigBuyBnb ÷ buyVolumeBnb ×100；
    //      不在判据里写乘法——信号页判据解析器只认「因子 比较运算符 字面量」）。**低门槛**
    //      （用户「那就留个低门槛」）——重放显示 30%→60% 触发 919→756 但净额不变、金狗少 14 只：
    //      市场上只要票涨了大户占比普遍 ~80%，本子句不筛盈亏，只挡「完全没大户、纯散户小单」。
    //      launchBigBuyBnb=出生窗内累计买 ≥0.19B 的钱包 ∪ 同块等额首买组合计（FA T151/T172）。
    //   ④ buyVolumeBnb >= 1：累计买额下限（量能；重放里 T=5/V=1 为固定值）。
    //   「不大降」（距峰回撤上限）用户裁定不要求（重放：回撤 ≤15% 仅 +0.4B、少触发 14 次）。
    // policy：首版 = {}（正常门链，用户「用正常门链」）——首轮引擎对拍 73% 信号死在 big_buy_defer
    //   （见条目内 policy 注释）；**现行 = 全豁免**（用户「先全关，先跑」，见条目内 policy 注释）。
    // **排位**：置 unfired_low_activity 之后、normal 之前——价位域（≥60%）与 steady_trend_climb /
    //   suspected_weak_zhuang（30~70%）重叠，类型靠首匹配认领，必须排在其后以免抢走现行类型的票。
    // active:false（用户「可以把新增的做市买入臂也设置为不激活，然后构建一个策略后试试新的理念」——
    //   实验级 --point-types 可打开）；翻 true 时 bump POINT_TYPE_VERSION。
    // ── T315 续七 「流动性均匀释放」子类型（2026-12-09 用户「可以把新增的这个热门臂再拆分一下，其中之一是我说的
    //    “强流动性均匀释放”…把入场市值拉高，过滤掉这些弱势的币；也增加流动性均匀释放要求」→「我初步采纳你的候选」
    //    →「一步步的做吧，先不加（三条亏损标记）测试一个基线，然后把它们命中的票向我展示几轮，我 review 没问题后
    //    再加上或者调整」）：**基线版** = 原臂四子句 ①~④ + 两条新子句。用户另裁定原臂其余票「暂时就先不买，
    //    这一臂就作为“流动性均匀释放”的一臂」、另一臂「拉盘后价格横住」晚点搞。
    //   ⑤ marketCap >= 10：入场市值（BNB）下限——<9 B 三窗死区（两窗金狗 0 只、买后最高中位 +3% / +10% / +11%）；
    //      9~12 B 是主体；12~15 B 样本内最好但留出窗 −0.69 B → 线取 10（≥11 / ≥12 在 w2 / 留出窗盈亏为负）。
    //   ⑥ postPeakLiqPct >= 25：峰后流动性比（FA 键 = 峰值那一秒之后有成交各秒成交额中位数 ÷ 峰值秒成交额 ×100）
    //      ——「流动性不能集中在购买前」的可量化载体；逐秒变异系数 / 基尼三窗不同向不可用，本量三窗（含留出窗）
    //      同向。null（峰值秒之后还没有成交）→ 不触发，等后续各秒有成交再出值（非单调）。
    //   ⚠基线版不带三条亏损标记（做市块密度 ≥60 / 买前 30s 成交额 ≥4.56 / 快速拉升∧买前回撤 ≥12%）——
    //      用户要先 review 命中票再决定并上或调整。
    // policy（PT141 起）：全豁免（测试口径——用户「测试中先把 famous 买入导致的卖出冻结先关闭」）
    //   + 显式激活臂 recent_buy_surge（T315 续十三，FP72：买点前最近 20 笔成交里的买入额 ≥2.8 B → 触发帧当场拒、不推迟；
    //   用户「第一条先做成因子门臂，跑对拍看看」——T315 续十二 因子扫描的金狗 68 / w1 / w2 + 留出窗三窗同向稳定切片）。
    //   skip + factorCheckArmActivate = 替换式 armed 模式：因子门只评这一臂，其余照旧全豁免。
    // **排位**：early_liquidity_entry **之前**（首匹配认领——本类型判据是它的超集，排后面永远轮不到）。
    // active:false（实验级 --point-types 可打开）。
    {
        id: 'even_liquidity_release',
        active: false,
        label: '前期流动性充裕-流动性均匀释放-低位入场',
        condition: 'tokenAgeSec >= 5 AND currentVsLaunchPct >= 60 AND launchBigBuySharePct >= 30 '
            + 'AND buyVolumeBnb >= 1 AND marketCap >= 10 AND postPeakLiqPct >= 25',
        policy: { factorCheckArms: 'skip', factorCheckArmActivate: ['recent_buy_surge'], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' },
    },
    {
        id: 'early_liquidity_entry',
        active: false,
        label: '前期流动性充裕-涨后站稳-低位入场',
        condition: 'tokenAgeSec >= 5 AND currentVsLaunchPct >= 60 '
            + 'AND launchBigBuySharePct >= 30 AND buyVolumeBnb >= 1',
        // policy（2026-12-09 用户裁定「那我觉得把门链关了吧，先跑裸数据看看情况，金狗召回率太低了」）：
        //   首轮正常门链下新腿信号 73% 死在因子门 big_buy_defer（「刚出现大买单先别追」——与
        //   本类型「大户买额占比 ≥30%」的选票方向直接冲突：新腿挑的正是这条臂要拦的形状），
        //   金狗 68 里 45 张触发未成交。→ 改为与做市类型相同的全豁免（因子门 / 活跃度门 /
        //   作弊门跳过，买点门只留塞单门），先拿裸数据。
        policy: { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' },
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
        for (const dim of Object.keys(type.policy)) {
            if (dim === 'factorCheckArmExempt' || dim === 'factorCheckArmActivate') {
                // T217 FP 臂差集 / T253b skip 下显式激活臂集：非空字符串数组
                // （码域宽松——未知码=无害空操作）
                if (!Array.isArray(type.policy[dim]) || !type.policy[dim].length
                    || !type.policy[dim].every((c) => typeof c === 'string' && c)) {
                    throw new Error(`[pointType] 类型 ${type.id} policy.${dim} 须为非空字符串数组`);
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
        throw new Error('[pointType] 实验 config.pointTypes 须为对象 {active: {类型 id: 布尔}}');
    }
    const unknownKeys = Object.keys(cfgPointTypes).filter((k) => k !== 'active');
    if (unknownKeys.length > 0) {
        throw new Error(`[pointType] 实验 config.pointTypes 携带未知键 ${unknownKeys.join('/')}（仅支持 active）`);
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
    return { ...active };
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
    // T305：持续上涨形状的判据与 policy 单一真相源（供单测对锁：子集类型 ≡ 本常量 + 一条子句 / policy 全等）
    STEADY_TREND_CLIMB_CONDITION,
    STEADY_TREND_CLIMB_POLICY,
    STEADY_ONLY_ARM_ACTIVATE, // T313 续二十五：仅持续上涨一个类型激活的显式激活臂（单测对锁用）
    POINT_TYPES,
    // T272：活跃度 / burst 线值单一真相源与其生成产物（供单测对锁）
    ACTIVITY_LINES,
    BURST_LINES,
    BURST_CONDITION,
    NOT_BURST_CONDITION,
    // T287：activity_high「回调中」子句单一真相源（供单测对锁）
    PULLBACK_IN_FALL_LEG,
    // T287 续：「大上涨趋势」背景三子句线值与生成产物（供单测对锁）
    UPTREND_CONTEXT_LINES,
    UPTREND_CONTEXT_CONDITION,
    // T287 续二：「持续交易中」票龄上限单一真相源（供单测对锁）
    CONTINUOUS_TRADE_MAX_AGE_SEC,
    classifyPointType,
    assertPointTypesValid,
    resolvePointTypeOverride,
    effectivePointTypeActive,
    assertLegPointTypeBindings,
};
