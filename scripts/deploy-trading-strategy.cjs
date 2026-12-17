#!/usr/bin/env node
// 交易策略包部署脚本（T202 策略库二期，2026-11-20 立）——策略库唯一正式部署通道：
// 条目 = 完整交易策略包（买/卖腿〔断流卖出=T233 腿化 stall 卖腿〕 + burstCooldown + 四检测模块版本键）。
//
// 内容来源（provenance，双源烘焙）：
//  * 卖 10 腿 = **T265 卖出体系重整**（2026-11-30 用户裁定：止盈 3〔毕业①② + 收益100% 止盈 1 卡〕/
//    止损 4〔断流 55s + 下跌止损 A/B + 硬止损 −30 兜底〕/ 特殊 2〔做市破位 + 尖刺上涨 1 卡〕——
//    v77 的 20 腿里 12 条退役：回撤保护 6 条、高浮盈保护、pump 失衡、时间止损、famous 三条）
//    + **T265 续二**（2026-11-30 用户看基线实验逐票复盘后的反馈修正，主包 v78 → v79）：
//    新增下跌止损 F〔短腿 5s·15%（只缩腿龄不降深度——用户「下跌腿可能 15 秒有点长」）快窗，追加在卖腿末尾=既有
//    9 腿位置 id 不变〕+ 下跌止损 A/B
//    确认窗按卖出点位类型覆盖 sellDebounce.byType〔中等市值 8000ms·5tick / 低·地板市值
//    1000ms·1tick·上限 3s〕。详见 ENTRY_DESC 末段与交易台账 T265。下方「卖 18 腿」条为 T265 前的历史留档）。
//    + **T270**（2026-11-30 用户看实验 4fba02a1 票 0xb96de1cf…7777「下跌止损……在 debounce 的时候，价格已经开始回升了」，看完八臂对拍后裁定采用「零证据不盲卖」；主包 v81 → v82）：下跌止损 A/B 的低 / 地板市值 byType 与全类型 F 腿的确认窗**等待上限 3s → 60s**——窗内零新 tick 不再按陈旧快照强制卖，等下一笔 tick 当证据再重评（断流交给断流止损腿 55s）。冻结时间 / 证据数 / 其余腿逐键不变。同案的第六门过滤臂「不在买入 / 短线上涨上卖」A/B 三种范围全负、未启用（代码侧缺省关闭，详见交易台账 T270）。
//  * 买 14 腿 = ladder **v39**（v34 十四腿，T201 大户推迟已迁 FP32；v38/T224 黄金坑+v38/T225 独舞两臂并入；v39/T229 十四腿价格门早回场 OR 臂——详见 ENTRY_DESC 与台账 T229）——逐字取自退役前
//    deploy-signal-source-strategies.cjs 的 LEGS 产物（bt-v163 模板仍带 v33 条件串，
//    G2 未迁出，故买腿不走模板提取）；cards:4 为烘焙时按「卡牌张数入包」裁定统一补
//    （旧链由 clone Tier1 自动补，张数恒 4——bt-v163 实跑腿同值，bit 等价）。
//  * 卖 18 腿 + stallClose{55s,足额0.01}（T233 起腿化为 stall 签名卖腿——55s/almost 域 90s）
//    + burstCooldown{} 全默认 = bt-v163-all-arms-48h-
//    win1003（7d60bc05-8c4e-4f0d-993c-6f2d02428ea7，2026-11-20 现行最优模板）config 逐字提取
//    （16 条现行 + T161 famous-trim 两段）；提取规范化一处：卖腿「profitPercent > 100」
//    cards='1'（字符串）烘焙为数字 1（引擎 normalizeCards 等价归一，非策略变化）。
//  * modules 四键 v1 = 模板四门全开形状（FP32/D3.81/AF1/BP69 经 module-registry 解析）。
//    2026-11-26 主包切因子代（T241 Jev 退役，用户裁定）：cheatCheck/actFrontGate/buyPointCheck
//    三键 v1 → v2（CF1/AF2/BPF3）；factorCheck/pointType 仍 v1。专属触发腿 P16~P20 带
//    pointType 绑定（T242 实验级类型激活：未激活类型的专属腿不组装）。
//  * **T313 做市识别两版并存**（2026-12-10 用户「整理一下当前正在回测的策略，老的做市臂不要删除，可以给一个"强势做市币"的
//    名字，然后再增加一个新的 普通做市币 买入臂，也就是正在迭代的新做市臂」；主包 v110 → v111；v112 = PT145 把类型 policy 的
//    激活清单补成四条做市门臂后同步腿说明文本，腿条件不变）：买腿数组**末位**追加
//    普通做市币臂 priority 26（pointType=market_maker_regular_pit，判据与注册表两层同文；类型 policy 显式激活四条做市门臂）；旧做市节奏臂 P20 原样保留
//    （类型改名「强势做市币」、缺省不激活=本腿不组装）；三条做市专属卖腿条件（做市形态破位 / 做市币止损 / 硬止损排除）
//    扩到认两个做市买入类型（boughtByPointType；字面量与 src/market-analysis/market-maker-types.js 对锁）。
//    详见交易台账 T313 续十四。
// docs/当前最优买卖策略.md §二/§三/§四 为核对闸——修改包内容必须同步 docs 与交易台账。
//
// 版本语义：同名 upsert——definition 键序无关深比较无变化 SKIP、有变化 version+1；
// 引用实验「启动时取最新」——部署后重启实验进程生效。
// 卡牌张数在包腿上（cards:4 / 'all' / N）；每卡 BNB（positionManagement.perCardBNB）
// 是实验层配置不进包。门链 ops 旋钮（gate.awaitMs/alwaysRecheck/activityExemptLevels/
// memSource）同属实验层（clone-experiment.cjs LIVE_STD 注入）。
//
// 用法：node scripts/deploy-trading-strategy.cjs [--commit]（缺省 dry-run 本地可跑；
//       --commit 须在 182 跑写库——本地 VPN 写库不可靠）
'use strict';
const { buildStallLegConditionSparseHold } = require('../src/trading-engine/core/stall-sell-leg');
const { PROFIT_LOCK_SELL_LEG } = require('../src/market-analysis/profit-lock-exit');
const { PREMISE_FAIL_EXIT_SELL_LEG } = require('../src/market-analysis/premise-fail-exit');
const STALL_LEG_CONDITION = buildStallLegConditionSparseHold();

const ENTRY_NAME = 'trading-standard-v1';
const ENTRY_DESC = '（2026-12-17 T360 落定续二 高点回撤锁利卖腿 profitLockExit 补两档 + 门层分档豁免（用户裁定）：峰市值 10~15 BNB 回撤 ≤−35%、<10 BNB 回撤 ≤−45%，这两低档全部过滤门不拦（famous/smart/machine/recovery 等，留痕 exempt=profit_lock）；高三档（≥40 −15% / 27~40 −20% / 15~27 −25%）仅币龄 tokenAgeSec ≤90s 时豁免 famous/smart/machine 三在场门，币龄 >90s 后照常被 famous 等门过滤（缺证据 fail-closed 不豁免）；T363 续五 late_pit 恢复 famous/smart 拦截保留（低两档 any-gate 优先）；主包 v142 → v143（PT216 不变，纯卖腿条件 + 卖出门层代码））（2026-12-17 T363 续五落定 P31 market_maker_late_pit active:false→true 缺省激活（用户裁定「这一臂很好，先落吧，然后再慢慢优化」）；P31 判据含 athVsLaunchPct<=500 高买上限 + profitLockExit 对 P31 恢复 famous/smart 在场门拦截；主包 v141 → v142；PT214 → PT215）（2026-12-17 T367 早买确认判据改形态 + 前提失效因子卖腿 premiseFailExit：mm_early_confirm.premise.confirmCondition=普通做市币判据去掉 tradedBlkCount>=8 与 minMaxBlockSpan>=8 两条累积子句（普通做市币类型/主包 P26 判据不动）；原引擎硬出口 premiseExit 退役，改为策略包普通因子卖腿 premiseFailExit（condition `entryPremiseFailed == 1`，FA 新键 entryPremiseFailed，全清立即卖、走正常卖信号链路）；追加卖腿数组末位 index 19（位置 id sell_19_0）；卖腿 19 → 20；主包 v140 → v141；PT212 → PT213）（2026-12-17 T360 落定续 回补 P30 mm_recovery_reentry 做市离场后回补价位上限 currentVsLaunchPct 200→300（PT209；P30 腿条件与注册表类型判据两层同文；用户裁定「落cap=300」）：五窗引擎 A/B Δ净 +0.1576B / ΔROI −0.11pt（肥强 +0.1894 / 喜羊羊 +0.0122 / 丁未 +0.0102；新增成本 +1.40B）；随 v140 部署，同批含 T363 修订 P31 窗口加长判据 PT207、P31 active:false 未激活）（2026-12-17 T363 修订 做市币-后段做市 P31 判据窗口加长（PT207：age>=90 / actTotalBnb60s>=4 / actTradesPerSec30s>=1.5 / blockGapLe1Pct64>=60 / bundle2WalletBnbShareWin32Pct>=60 / tradedBlkWin60s>=16）；主包 v139 → v140）（2026-12-17 T360 落定 高点回撤锁利卖腿 profitLockExit（只做市类型；持仓期峰市值三档 ≥40 −15% / 27~40 −20% / 15~27 −25%，<15 不触发；全清立即卖；门层签名豁免 famous/smart/machine；主包 v138 → v139）：2026-12-17 用户裁定落定——近时间两窗（w0 +0.2057B / w1 +0.6537B）占优，否则实盘持续亏损扛不住；五窗 A/B 全量 Δ净 −3.4742B 但近期两窗正，卖飞右尾待扫描回补可能） 做市币-后段做市买入臂 P31 market_maker_late_pit（PT204，active:false 试验臂）：买腿数组末位追加优先级 31 专属腿（condition 与注册表两层同文；策略包 v137 → v138）；FA 新增窗口键 actTradesPerSec / tradedBlkWin30s / bundle2WalletBnbShareWinPct；做市类型清单加入 market_maker_late_pit → P22/P23/mmShapeBreak/mmStopLoss/mmBreakdownExit/hardStopLoss 排除条件同步；policy 全豁+塞单门；详交易台账 T363）2026-12-17 T355 做市币中途断流/下跌回补收窄：P22 downtrend_recovery_reentry 与 P23 stall_recovery_reentry 判据前置由 boughtByPointType IS NOT NULL 改为做市三类型条件——只回补做市币形态（中途断流/下跌卖出且形态未破）；非做市票不再走这两条回补，做市形态已破走 T353 mm_exit→P30；主包 v135 → v136；PT196 → PT197，零 FA/FP/SPT 改动）（2026-12-17 T353 做市离场回补买腿 P30 mm_recovery_reentry：做市专属卖腿（mmShapeBreak/mmStopLoss/mmBreakdownExit，classifyExitKind 新离场 kind mm_exit）清仓后 ≤300s 内重新走出确认上涨腿（P19 同款四道质量门 + riseLegAmplPct>=5 + currentVsLaunchPct 80~200 + max10sDropPct<=30 + 票龄 15s 下界/小盘子豁免）→ 回补一次；buyPhase repeat、rebought 跨腿去重；新类型 mm_recovery_reentry active:true；主包 v134 → v135，买腿 23 → 24；PT194 → PT195，零 FP/SPT 改动）（2026-12-16 T342 做市币破位即卖卖腿 mmBreakdownExit：做市三类型买入仓位 ∧ profitPercent <= -10 ∧（actTotalBnb < 1.4 或〔tradesPerSecSinceLaunch < 1.5 ∧ blockGapLe1Pct16 < 80〕）→ 立即全清（P1、cards all、bypassDebounce:true、冷却 10s）；四窗引擎 A/B Δ净 +0.4164 B / ΔROI +0.60pt / 4 窗全正；主包 v133 → v134，纯策略包追加卖腿、零代码/FA/PT/FP/SPT 改动）（2026-12-16 T338 捆绑拉盘离场腿加高热豁免子句 actTotalBnb15s < 1.9：近 15 秒成交额 ≥1.9 BNB 的热票不触发全清（留仓交其它卖腿）；三窗引擎 A/B Δ净 +0.2523 B / ΔROI +0.35pt / Δ胜率 −0.32pt；主包 v132 → v133）（2026-12-15 T324 做市形态破位卖腿低市值档改看「自买入以来最高价回撤」drawdownFromHighestSinceLastBuy：mid_cap〔8.1 ~ 13.4 BNB〕要求回撤 >=30% 才卖、low_cap/normal〔< 8.1 或市值不可得〕要求 >=40%，high_cap 及以上保持 profitPercent <= -20；案源 b2f2c713 人生曲线 0xcec2f0df…7777 买入 4 秒被洗在 −22.2%、卖后 44 秒 6.8×；主包 v131 → v132）（2026-12-15 其它区域精简：删毕业止盈② graduationTakeProfit2〔全库 0 触发〕→ 卖腿 18→17；删 T315/T321 三条已否证休眠专属买腿 P24 early_liquidity_entry / P25 even_liquidity_release / P28 hot_pullback_low → 买腿 26→23）（2026-12-15 T319 续二 PT171：新增买腿 P29「做市币-早买待确认」mm_early_confirm——active:true 缺省激活（用户「直接激活吧，可以创建一个新的实盘实验」），判据=普通做市币判据逐字只放宽三条证据累积子句（actTotalBnb>=1.4 / tradedBlkCount>=5 / minMaxBlockSpan>=5），premise={confirmType:market_maker_regular_pit, timeoutSec:3}（买入后 3 秒内普通做市币判据不成立即硬出口全清），policy 同普通做市币；买腿 25 → 26；做市类型清单 + mm_early_confirm（三条做市卖腿 mmShapeBreak / mmStopLoss / hardStopLoss 清单文本同步）；卖侧做市币止损档 SPT5；三轮引擎 A/B 四窗 Δ +1.3748 B / 去重 +1.1377 B、样本外 15.5h Δ −0.0163 B）（2026-12-15 T321 PT170：新增买腿 P28「热门票前期大幅回调低点」hot_pullback_low——active:false 试验臂、类型未激活=腿不组装=既有实验零行为变化；判据与注册表两层同文：票龄 40~300s ∧ 入场市值 ≥13B ∧ 回调低点较历史高点回撤 25%~40% ∧ 高点在 150s 内 ∧ 创建→历史高点用时 ≥60s ∧ 最新一笔是买入 ∧ 较回调低点反弹 1%~15%；FA 新键 athPullbackDepthPct / bounceFromPullbackLowPct / secSinceAthPeak / riseToAthSec）（2026-12-15 T317 续六 PT169：高点站住臂 P27 追加「买点前 famous 名单或聪明钱名单至少一个钱包买过」famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1——用户看完 15 张零参与票后裁定「形态非常差……干掉」；数据如实：零参与 177 回合胜率 45.8% / ROI 5.00%≈整体，拦后 ROI 持平、胜率 −2.1pt、净额 −1.77 B）（2026-12-15 T317 续四 PT168：高点站住臂 P27 追加「捆绑块扫筹 → 拿着不卖 → 小单托价」三条件拒：maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027 OR IS NULL；FA 新增 maxBlockBuyWallets / postSweepMedBlockBuyBnb 两键）（2026-12-14 T317 续三 PT167：高点站住臂 P27 追加 firstBlockBuySupplyPct < 29，拒绝首块直接大买拉高形态，连同上限 25 + chg5Pct >= 0 合并验证）（2026-12-14 T317 续二 PT166：高点站住臂 P27 买点市值上限 16 → 放回 25，保留 chg5Pct >= 0）（2026-12-14 T317 续 PT165：高点站住臂 P27 判据两处收紧——买点市值上限 25 → 16 + 新增「近 5 秒不跌」chg5Pct >= 0，条件不变其余腿）（2026-12-14 T317：买腿数组末位追加「高点站住的散户票」专属臂 P27〔pointType=high_hold_retail，默认 active:false 不组装，对既有默认激活实验零行为变化〕，买腿 23 → 24）（2026-12-13 简化清理：删除 famous 参与坑臂 P18〔famous_participation_pit〕与再点火回补腿 P21〔stall_reignition_reentry〕两条专属腿及其对应点位类型，买腿 25 → 23）现行最优交易策略包：ladder v39 十九腿（v34 十四腿+T224 黄金坑臂+T225 独舞臂 priority 17+T238 famous 参与坑臂 priority 18〔已删〕+T239 持续趋势臂 priority 19+T237 做市节奏臂 priority 20〔2026-11-25 用户提案「做市痕迹票：有庄在搞事，一般来讲会很强势」——金狗集合做市/操控 32 票实证 24 张闪电毕业票，节奏键 tradesPerSecSinceLaunch/blockGapLe1Pct64 识别+深砸坑 curVs≤120 入场〔用户裁定「那就取 120% 试试」〕+pointType market_maker_rhythm_pit active:false 迭代期，详见包腿 description 与交易台账 T237〕〔2026-11-25 用户提案「金狗『上涨趋势形成后一直拉盘』『散户慢速拉升盘』两分类单独成立一个 pointType」——steady_trend_climb 类型（PT41；PT47 act30s 3.9→1.9「砍吧」；PT48 athVsFloor<150「先卡」；PT49 chg30≤30+反磨顶「就这么搞吧」）专属自触发腿，域 30~80%+MA60 斜率带 5~60+act30s≤1.9+ath 幅宽门 双管，policy 全豁+stuffingOnly 先豁再收，详见包腿 description 与交易台账 T239〕〔2026-11-25 用户裁定「增加这个新的 pointType」+同日二修「那就不要要求非要完全离场……famous 持有并不是坏事」——famous_participation_pit 类型（PT38）专属自触发腿，案源来财 0xc84a…7777：famous 参与过+坑位+反弹确认形状，详见包腿 description 与金狗台账 JG-39〕；〔2026-11-23 用户裁定「把这个 pointType 对应的策略正式发布，合并到系统当前的交易策略中」——pointType strongbacker_solo_dance（PT19，policy actFront:pass+cheatCheck:g23NoE+臂豁免 fam_holding_thin/oversell_residual）；bt-v224 验证 LAB +225.81%/개구리씨 +138.48%/6 死盘全拦〕〔2026-11-23 用户裁定「把这个策略正式落定成当前策略的一部分」+「跟当前策略合并在一起」——T213~T223 系好散户币黄金坑买腿并入主包 priority 16 兜底臂〔T231：队列线 0.19+龄上界撤除；T232：冷窗 15s 线 0.4〕〕；T214/v35 初版强庄臂（firstBigBuyerHoldPct≥40 线）经 T215 命中面否证已回退留档——终版独舞九键重立为 T225）+ **T229 早回场 OR 臂**〔2026-11-24 用户指令「给常规的所有臂，也增加一个 earlyReturn 的或条件」——十四腿价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))，GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命），常量与黄金坑臂同族〕+ 卖 10 腿（**T265 卖出体系重整** 2026-11-30：止盈 3 = 毕业①② + 收益100% 止盈 1 卡 / 止损 4 = 断流 55s + 下跌止损 A/B + 硬止损 −30 兜底 / 特殊 2 = 做市破位 + 尖刺上涨 1 卡；详见本说明末段）+ 五门 v1（FP32/D3.81/AF1/BP69）；T203 fpRetry=2 全买腿（2026-11-22 T203c 用户裁定「重评最多两次，一共 3 次」+「不需要延迟，只要 debounce 过了就行」——FP 拒后门内重评至多两次〔首评+重评共 3 评〕，重评间隔=debounce 节奏 200ms，30s 地平线；原 v2 fpRetry=1+间隔 2s 被 bt-v178 0xb6ee 案源本尊饿死；p18 参与坑臂 fpRetry=0——policy 全豁后 FP 恒过重评无意义）；burstCooldown 段已移除（2026-11-22 用户裁定「对金狗伤害太大」临时关闭 T189 两批卖出——批1/批2 承接窗对慢热承接形状结构性过短〔JG-4/13/19/34 攒批族：ZKind 24s 切+牛屁 29s 切均卖后 ×10 级〕，恢复=definition 加回 burstCooldown:{} 即可）；〔2026-11-26 用户裁定「Jev 已经充值，但系统可以不用再使用了；主包切因子代」（T241 Jev 退役）：cheatCheck/actFrontGate/buyPointCheck 三门 modules 版本键 v1（Jev 代 D3.81/AF1/BP69）→ v2（因子代 CF1/AF2/BPF3〔T243 起 BP 门只评塞单门，crash 形态是因子门 FP48 的一条臂〕，结论出自 factor-responders 纯函数零 Jev；Jev 代代码原样保留——回滚=键改回 v1 重部署）；factorCheck（FP47 本就纯代码）与 pointType 不变〕；〔同日 T242 用户指令「将 pointType 的开关激活改为实验层面可配置项」：专属触发腿 P16~P20 各带 pointType 绑定（腿↔类型绑定是包数据，类型激活是实验 config.pointTypes.active——未激活类型的专属腿不组装）；注册表缺省全激活=本包零行为变化〕；〔2026-11-28 用户提案「把识别上涨趋势的经验用到卖出侧」——T257 下跌趋势确认卖腿 trendLostSell：fallLegSec≥15∧fallLegDepthPct≥8∧（pp≤0∨curVs≤10）全清，bpt=steady 专属、factorSellFilter famous/smart 豁免签名，详见包腿 description 与交易台账 T257〕；〔2026-11-29 用户裁定「debounce 不要搞什么引擎级默认策略，每一个卖腿都要有自己的 debounce 策略跟冻结时间，都得配置，全部作为卖出策略的一部分」——T263：卖腿去抖逐腿显式配置进包（引擎级 sellDebounce* 缺省退役，缺配置即拒启）：立即卖 5 腿=断流双臂/做市破位/高浮盈保护/famous-trim 腿 B（bypassDebounce），确认窗 15 腿=sellDebounce 三键齐全（普通窗 冻结 3500ms·证据 5tick·上限 120s ×12〔含 T257 下跌趋势确认腿——v67~v76 为立即卖，本版改普通窗〕；止损 -30 证据 8tick；pump 失衡 冻结 2000ms·证据 2tick；famous 进场撤离/trim 腿 A 冻结 2000ms 纯时间）；除下跌趋势腿外各腿生效值与 v76 在现行实验配置下逐腿相同，详见交易台账 T263〕；〔2026-11-30 用户裁定「当前，卖出腿杂而乱，尚未形成一个体系，导致卖出点位本质不可控，不可靠，极难改进……将卖出策略分类，落定，不符合当前理念的细节需要修改」——**T265 卖出体系重整，卖腿 20 → 9（主包 v77 → v78）**：止盈 = 毕业止盈①②（不变）+ 收益100% 止盈 1 卡（chg5/chg30 双负动量门 → 下跌臂检测 fallLegDepthPct >= 5，冷却 80→60s，去抖 1500ms·≥3tick·60s）；止损 = 断流止损（双臂并一腿 55s，almost 域 90s 延长退役，冷却 10s——被过滤门拦截后每 10s 重试，引擎 T265 改动：拦截即起腿冷却）+ 下跌止损 A（fallLegSec >= 15 AND fallLegDepthPct >= 15，全部持仓，原 trendLostSell 的 steady 限定与浮亏/低位限定撤销）+ 下跌止损 B（腿内跌幅 >= 25 不看腿龄）+ 硬止损 −30（保留兜底）；特殊情况 = 尖刺上涨（新腿：5 秒涨幅 >= 30% 且浮盈 >= 20% 卖 1 卡，冷却 60s）+ 做市破位（不变）；退役 12 腿 = 回撤保护 6 条（-25 全清/减卡、-35 全清、-15 锁盈、高点停滞、市值拱形）、高浮盈保护、pump 失衡、时间止损、famous 三条；T257b 全腿豁免线同步 12 → 15；**T265 续二（2026-11-30 用户看基线实验逐票复盘后的反馈修正，主包 v78 → v79）**：① 新增下跌止损 F（追加在卖腿数组末尾——priority 1、同优先级内评估序在做市破位/下跌止损 A·B 之后，既有 9 腿位置 id 不变：当前下跌腿持续 >= 5s ∧ 腿内跌幅 >= 15% 全清〔**只缩腿龄不降深度**——用户原话「我觉得对于低市值代币，下跌腿可能 15 秒有点长」说的是腿龄；首版把深度也降到 10%，在 10~15% 的浅回调里把后来的赢家提前卖了（集合窗对拍相对无 F −0.31pt），改回 15% 后 +0.36pt〕，去抖 1000ms·证据 1tick·上限 3s，冷却 10s；「卖出信号发出偏晚，已经没垫背的才卖」）；② 下跌止损 A/B 确认窗按卖出点位类型覆盖 sellDebounce.byType（中等市值 mid_cap 冻结 8000ms·证据 5tick·上限 60s——「卖早了，市值中等，debounce 需要久一点，卖出的时候不能是买入/或者短线上涨趋势」；低市值 low_cap 与地板市值 normal 冻结 1000ms·证据 1tick·上限 3s——成交稀疏票上 3tick 证据凑不齐、60s 上限强制才卖；其余类型基础三键 2500ms·3tick·60s 不变）；门侧（卖出点位类型 policy，不进包——触发是触发、过滤是过滤）：中等市值强下跌线 15s·15% + 短线在涨/主动买占优同样过滤，低/地板市值不设强度线（下跌止损不过滤），新增第七门「低活跃度断流过滤」（买入点位前 30s 成交额低 ∧ 断流时价格基本未跌 → 断流信号过滤/只接纳更长断流；**缺省关闭**——引擎 A/B 两种模式皆负：集合窗 filter −1.24pt / extend −0.78pt，实验级或类型 policy 显式写参数才启用）；本说明前文关于卖腿的描述（卖 18 腿/断流双臂/T257 下跌趋势腿/立即卖 5 腿 确认窗 15 腿等）自 v78 起为历史留档，详见交易台账 T265〕；〔**T270（2026-11-30，主包 v81 → v82）**：下跌止损 A/B 低 / 地板市值 byType 与全类型 F 腿的确认窗等待上限 3s → 60s——零证据不盲卖（窗内零新 tick 不按陈旧快照强制卖，等下一笔 tick 当证据；断流交给断流止损腿 55s）；用户看完八臂对拍后裁定采用：集合窗 ROI 15.16% → 16.07%（+0.92pt / +0.5965 B，变好 15 / 变差 21，收益集中在一张票）。T268 弱庄四腿见各腿说明。详见交易台账 T268 / T270〕〔**T277（2026-12-01，主包 v83 → v84）**：用户裁定「本质上就是买入点位不能在下跌腿里，下跌必须是新一轮下跌，或者持续下跌」——案源 w1019 问·九天 0xa7d0fe…7777（信念坑抄底买点天然处于旧腿中，fire 时腿龄 4.2s/深度 20.45% 全是买入前跌出来的，持有 2.8s 腿龄凑满 F 腿线即平盘止损、39s 后 +122%；9 票信念坑 6 票同形状、买后新增深度 ≈0）+ 用户点名 BIGNANCE 0x2b8afe…7777 同形状确认。下跌止损 A/B/F 三腿判据键换买入后有效腿两键 fallLegSecAfterEntry/fallLegDepthPctAfterEntry（FA `_trendCognitionFactors` 评估时现算零锁存零引擎接线）：SecAfterEntry=min(腿龄, 持有时长)、DepthAfterEntry=新腿（腿起点在买入后）取全腿跌幅 / 旧腿延续取「买入后新增跌幅」（全腿跌幅−买入时刻已存在跌幅，fire 价锚→腿起点价反推）——「新一轮下跌」全腿算、「持续下跌」只算买入后新增、旧腿停滞/反弹恒不过线；持仓锚缺失 → null 不触发（与 profit 族同款降级，硬止损 −30 兜底）。第六门强度线判据与 T257b 豁免判据同批换键（sell-gate-layer/factor-sell-filter 两处同步、对拍转录一致）；腿签名 includes fallLegSec 子串匹配天然兼容两代条件串；收益100%止盈腿不改（浮盈 >100% 必已确认摆动反转、旧腿必已重置）。详见交易台账 T277〕〔**T278（2026-12-01，主包 v84 → v85）**：用户看 9 票小集合对拍 v84 臂 KASUMI 0x13029196…7777 信号页后裁定「地板市值的止损卖出不需要着急了，debounce 可以加一些（都跌到这里了，适当多等一小会儿几乎不会亏，但是可能价格弹回去）。具体修改我觉得可以把触发层的下跌卖出臂，通过市值拆分成两个下跌卖出臂，地板市值 debounce 多一些，至少这个 case 救回来」——下跌卖出臂按市值拆两组：A/B 腿加 marketCap >= 6（byType 去 normal 档）、F 腿加 marketCap >= 6（地板票不快斩——F 的存在理由就是低市值要快）、新增 A 地板臂/B 地板臂追加卖腿数组末位〔条件 (marketCap < 6 OR marketCap IS NULL) ∧ 同线 AfterEntry 判据；确认窗 8000ms·≥5tick·60s 慢窗与中等市值同档〕——地板臂与非地板臂互斥完备（地板 = normal 档 <6 或市值不可得，与 SPT2 归档同口径）；既有位置 id 零漂移。小集合对拍：v84 臂 299b7527 +0.3085 B / ROI 17.14% 为基线，KASUMI 在 v83/v84 均被快窗斩在 −12.4%@25s。详见交易台账 T278〕〔**T279（2026-12-01；本条随下次发版进库）**：再点火回补腿 P21——买过并清仓的票安静 ≥60s 后再点火时回补一次（buyPhase=repeat、每票至多一次），条件=再点火形状 + 两道门（点火 ≥0.09B / 现价 ≤+50%）+ 三条形态门（历史最高位置 ≤+120% / 全史任意 10 秒急跌 ≤30% / 票龄 15~1200s）；pointType 类型 stall_reignition_reentry **active:false 未激活**（2026-12-01 用户裁定「这一臂先把代码落了，但是先不激活（ROI 不到 15% 且收益聚焦，我觉得风险略高，之后再优化一轮再说吧）」）=本腿缺省不组装、现行买卖零行为变化；实验级 --point-types 显式列出才启用。配套 FA 新键 max10sDropPct（全史任意 ≤10 秒窗最大跌幅，只加键零行为变化）。详见交易台账 T279〕〔**T280c（2026-12-01，主包 v85 → v86）**：用户看冷寂坑 14 票信号页后裁定「买入点位之前，应该有足够长的冷寂期。我看好多票，根本谈不上冷寂，至少买入之前，这个票要有5分钟以上断流」+「本质上临近买入存在一段就可以。但是这些票，我觉得一半根本没空窗，就是活跃度降低了」——P16 冷寂坑腿条件加 `maxTickGapSec >= 300`（FA 新键：全史最长 tick 静默单调锁存——fire 前历史任意位置存在过 ≥5 分钟断流段即可，不要求紧贴买点；null=票史不足两笔 fail-closed；防回拨=只认 ts > lastTickAt 的新 tick 间隔）。实证 T276 冷寂坑 14 票：满足 6/14〔下雨了 730s/嘟嘟 13702s/SXSI 18629s/whale 1275s/币安好物 394s/四赤哈阵 370s——唯一大赢家下雨了在保留侧〕；不满足 8 张〔제로 158s/大表哥 30s/WWM 122s/家 59s/お兄ちゃん 227s/Cedric 79s/羊行千里 268s/SI 151s〕全是平盘/微利 Σ+0.04=「假冷寂」（近窗成交额低但从未死寂）正是本线要挡的面。类型判据同串（PT101）。详见交易台账 T280c〕〔**T280g（2026-12-01，主包 v87 → v88）**：用户裁定 0x8ea194 案「买入后有非常明显的作弊行为，两次连续大数量捆绑买入（应该立即卖出），可以增加一个卖腿」——新增捆绑拉盘作弊离场腿 bundlePumpExit 追加卖腿数组末位：条件 `entryBundleBuyClusters >= 2`（FA 新键：入场后「同块 ≥5 钱包买入、簇合计 ≥0.2B」捆绑簇计数，首买锚前不计；不等额也认=补 T147 等额簇检测漏检面）、bypassDebounce 立即全清、P2 与止损同级。案源两簇各 9 钱包 0.991B/0.495B 两秒拉价 +31%、峰值 +48% 未拿住 −2.6% 离场。详见交易台账 T280g〕〔**T310（2026-12-07，主包 v104 → v105）**：三条回补腿（P21 再点火 / P22 下跌回补 / P23 断流回补）「防接盘」门槛 tokenAgeSec 15~1200s → tokenAgeSec>=15 ∧ (tokenAgeSec<=1200 ∨ lifetimeTradeVolumeBnb<=10)（小盘子豁免臂）——CZ人生 0xb08c82…7777 断流卖出时 46min 却仅 35 笔/3.16B 被年龄误判「后期」、卖出后 +956% 未回补；标定三窗 353 离场事件显示「交易额」维度无区分度（该回补票 vol 中位 12.3B 反而高于卖对票 6.6B）→ 保留年龄上限、仅小盘子豁免；线值 10B 覆盖 CZ人生+组2 冷寂坑 5/11。详见交易台账 T310〕+T313 普通做市币臂 priority 26〔2026-12-10 做市识别两版并存：旧做市节奏臂 P20 的类型改名「强势做市币」、缺省不激活=本腿不组装；新臂判据=对拍变体 a2g80f20_sp110_b70_not10 两层同文，类型 policy 显式激活四条做市门臂〔卖压偏重 / 臭名昭著钱包重仓 / 巨大购买块 / 大单钱包已出货〕；做市专属卖侧逻辑两个类型都认〕';

const PACK_DEFINITION = {
  "buyLegs": [
    {
      "action": "buy",
      "priority": 1,
      "condition": "tradeCount >= 6 AND buyVolumeBnb >= 1 AND holdersExDust >= 4 AND (currentVsLaunchPct <= 28.5 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND tokenAgeSec >= 15 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 2,
        "recheckCondition": "preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "最早臂（v15/T131 新增——吉祥 ea78 开盘 25 秒窗差一笔错过全窗案；v17/T133：6 笔+两次 Jev——maxTriggers 2 首次门拒后再判一次，单仓语义防双买；cheat/BP minTicks 同线 7→6；v18/T135：加 tokenAgeSec >= 15——bt-v102 因子分析 age<15s 30 票胜率 27% 净 -0.37 开盘 bot 抢速盘，15s 内走完 6 笔=抢速非人气）：6 笔/1 BNB/4 真持有者；价格 ≤+28.5%；10s 窗买卖合计 ≥0.1 BNB（低活跃度不买）；年龄 ≥15s；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 2,
      "condition": "tradeCount >= 9 AND buyVolumeBnb >= 1 AND holdersExDust >= 6 AND (currentVsLaunchPct <= 28.5 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND tokenAgeSec >= 15 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "更早人气臂（v12 新增，用户条件串原文——高大上零触发案：点火即拉飞形状 t0b 十二笔门槛差一笔错过全窗）：9 笔/1 BNB/6 真持有者；价格 ≤+80%（v14 收紧 ≤+27.5%；v17 微放宽 ≤+28.5+actTotalBnb 门；v18/T135 加 tokenAgeSec >= 15 同 t0 抢速门；v15 顺移 p2）；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 3,
      "condition": "tradeCount >= 12 AND buyVolumeBnb >= 1 AND holdersExDust >= 6 AND (currentVsLaunchPct <= 28.5 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "人气臂 b（v5 新增，v12 前为最早臂——t0a 6 笔档 2026-11-07 首跑对照后用户裁定删除、v12 以 9 笔档重生）：12 笔/1 BNB/6 真持有者；v10 加价 ≤+80%、v14 收紧 ≤+27.5%、v17 微放宽 ≤+28.5+actTotalBnb 门、v15 顺移 p3；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 4,
      "condition": "tradeCount >= 16 AND buyVolumeBnb >= 1 AND holdersExDust >= 9 AND (currentVsLaunchPct <= 28.5 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "阶梯 2（v4 原文）：16 笔/1 BNB/9 真持有者；v10 加价 ≤+80%、v14 收紧 ≤+27.5%、v17 微放宽 ≤+28.5+actTotalBnb 门、v15 顺移 p4；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 5,
      "condition": "tradeCount >= 20 AND buyVolumeBnb >= 1.2 AND holdersExDust >= 12 AND (currentVsLaunchPct <= 28.5 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "阶梯 3（v4 原文）：20 笔/1.2 BNB/12 真持有者；v10 加价 ≤+80%、v14 收紧 ≤+27.5%、v17 微放宽 ≤+28.5+actTotalBnb 门、v15 顺移 p5；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 6,
      "condition": "tradeCount >= 24 AND buyVolumeBnb >= 1.5 AND holdersExDust >= 12 AND (currentVsLaunchPct <= 28.5 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "阶梯 4（v4 原文）：24 笔/1.5 BNB/12 真持有者；高热度 unhealthy 粘滞秒回省配额（v10=表达式化）；v10 加价 ≤+80%、v14 收紧 ≤+27.5%、v17 微放宽 ≤+28.5+actTotalBnb 门、v15 顺移 p6；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 7,
      "condition": "tradeCount >= 30 AND buyVolumeBnb >= 1.5 AND holdersExDust >= 12 AND (currentVsLaunchPct <= 28.5 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "热度腿（T119 用户给定条件串原文，v4 原文）：30 笔/1.5 BNB/12 真持有者——阶梯接棒+节流下实际落点由步进节奏决定，慢热票里程碑摊开；v10 加价 ≤+80%、v14 收紧 ≤+27.5%、v17 微放宽 ≤+28.5+actTotalBnb 门、v15 顺移 p7；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 8,
      "condition": "tradeCount >= 36 AND buyVolumeBnb >= 1.5 AND holdersExDust >= 12 AND (currentVsLaunchPct <= 28.5 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "热度腿（T119，v4 原文）：36 笔/1.5 BNB/12 真持有者；v10 加价 ≤+80%、v14 收紧 ≤+27.5%、v17 微放宽 ≤+28.5+actTotalBnb 门、v15 顺移 p8；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 9,
      "condition": "tradeCount >= 45 AND buyVolumeBnb >= 1.5 AND holdersExDust >= 12 AND (currentVsLaunchPct <= 28.5 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "热度腿（T119，v4 原文）：45 笔/1.5 BNB/12 真持有者——极高热度确认，任何节奏的票 45 笔=强活跃；v10 加价 ≤+80%、v14 收紧 ≤+27.5%、v17 微放宽 ≤+28.5+actTotalBnb 门、v15 顺移 p9；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 10,
      "condition": "tradeCount >= 15 AND buyVolumeBnb >= 2.5 AND (currentVsLaunchPct <= 28.5 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "接近发行价臂 a（v8 新增 T122；v9 加 tradeCount>=10；v13 量门提高 15 笔/2.5 BNB——bt-v83 87 票小票放行实证；v14 价格门 50→27.5、v17 微放宽 ≤+28.5+actTotalBnb 门）：现价较发行价 ≤+28.5%（含破发）——热度够+价格贴发行价；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 11,
      "condition": "tradeCount >= 15 AND buyVolumeBnb >= 2.5 AND (currentVsLaunchPct <= 28.5 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "接近发行价臂 b（v8 新增 T122；v9 加 tradeCount>=10；v13 量门提高 15 笔/2.5 BNB；v14 价格门 50→27.5、v17 微放宽 ≤+28.5+actTotalBnb 门）：现价较发行价 ≤+28.5%（含破发）；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 12,
      "condition": "tradeCount >= 15 AND buyVolumeBnb >= 2.5 AND (currentVsLaunchPct <= 28.5 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "接近发行价臂 c（v8 新增 T122；v9 加 tradeCount>=10；v13 量门提高 tradeCount 10→15，量 2.5 不变；v14 价格门 50→27.5、v17 微放宽 ≤+28.5+actTotalBnb 门）：现价较发行价 ≤+28.5%（含破发）——三档中最高热度确认；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 13,
      "condition": "tradeCount >= 15 AND buyVolumeBnb >= 2.5 AND (currentVsLaunchPct <= 20 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "重启臂（v10 新增；v13 量门提高 15 笔/2.5 BNB；v17 加 actTotalBnb 门）：现价较发行价 ≤+20%（含破发）——经历交易量后回到 almost_launch 的重启盘入场点；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 14,
      "condition": "tradeCount >= 15 AND buyVolumeBnb >= 2.5 AND (currentVsLaunchPct <= 10 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5)) AND actTotalBnb >= 0.1 AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR (tokenAgeSec > 60 AND sinceFirstTradeSec > 45) OR launchMinVsFloorPct < -10) AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "深重启臂（v11 新增；v13 量门提高 15 笔/2.5 BNB；v17 加 actTotalBnb 门）：现价较发行价 ≤+10%（含破发）——回到 almost_launch 深半区的更贴发行价入场点；v34/T201 大户推迟门（G2）迁出：自条件串整段撤出至 FP 因子门 big_buy_defer 臂（T180 同款迁移；A 形态=FP 拒消耗 maxTriggers+信号桶知情接受——推迟窗近触发落行可定位；判定线不变 0.79/45s+1/60s+深破<−10；键源 buyDerived.launchDefer=FA launch 键镜像；灰度随 factorCheck.enabled）；v25/T151 前期买入太多推迟门（launchBigBuyBnb<1 OR sinceFirstTradeSec>60——首60s大户合计买≥1B 的票推迟到首笔交易 60s 后入场，t* 中位 +15~90s 抛压释放窗）；v20/T141 首两波扩展门（先头在首块+同波续单在下一块的狙击小队形状簇键抓不到，60s 后放行）；v21/T142+v22/T145 破发豁免臂（launchMinVsFloorPct < 0——历史最低跌破 min(常量,首买价)=经历过破发、首两波收割完成筹码换手完毕的重启位放行，ASTER 案；v22 起 f0/wave 任一达线即挡）；v23/v24/T149 年龄门加 sinceFirstTradeSec > 45（首笔交易起算 45s，与 tokenAgeSec > 60 AND 联立——0x3441cc2a 案创建后静默 50s 首两波满员 72s 单门放行接刀）；v29/T172+T173（2026-11-18 bt-v143 两案）三件：①launchBigBuyBnb 同块等额合并口径（FA 侧——首买同块四位归一全等 ≥2 钱包组累计合并过 0.19 线计入视为单用户，案源 0x683165bf…7777 0.846→1.1177≥1 进 60s 档）②破发豁免线 <0→<−10（浅回落=大额首买抬高锚的噪声非真破发——Ardot −0.96 案首裁 −5、案 3 驴来 0x531ddef1…7777 −8.75 被豁免放行 −0.0625 引出用户深化 −10：−5~−10 带窗内票全负 驴来 G1 clu=3 接住+油宝 −6.3 双门拦，≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免）③大户推迟门加 0.79 档中间窗 45s（驴党 0xf37fe6de…7777 bigBuy=0.7934 36s fire 断流止损 −0.0148 案——0.79~0.8 视同 0.8 级 T169 惯例；45s 与 T149 同线，≥1 档维持 60s；豁免臂 −10 同享两档）；v30/T177（2026-11-18 0x65104a55…7777 案）≥10 捆绑绝对 veto（launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10——早期交易 10+ 钱包捆绑无论买入砸盘一律不买，无年龄放行无破发豁免；案源：10 户同块买 0.99B→同块砸 0.87B 块内 −24.5%→反弹 12s 洗白全链买入 93s 流动性止损 −62.4%）；v31/T178（2026-11-18 0xa025b8d8…7777 案）两波捆绑买入绝对 veto（(launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)——2 次 ≥5 钱包同块捆绑买入且占出生窗买入 ≥30% 不买，raw 含复购波〔G3 首买簇键看不见的形状〕；案源：7 钱包同块 0.92B→同组相邻块复购 0.98B 占窗买 33.2%→同组 9 户两相邻块全清砸 2.08B→双信号放行买入 −6.7%；同窗对照 waves≥2∧dom≥30 恰 3 命中 2 负 1 小正）；v31/T179 同车（2026-11-18 bt-v147 瞬时V案 0x6b03…7777/0x66ca…7777 两案）做市/作弊团队黑名单绝对 veto（cheatCrewBuyBnb == 0——名单钱包〔config/rosters/cheat-crew-wallets.json 用户裁定集合〕本 token 有过买入一律不买；案源=砸盘砸到底→≤2s 瞬时拉起流水线，pull 被门链当「买力在场」放行；形状层否证〔瞬时V面净 +0.24 肥尾在内〕钱包层分离〔三件套足迹 37 票 -0.42 vs 其余 +2.00〕；FA 新键=K 组读时扫 famous 同款，0 语义裸比较放行；roster 只收 pull 角色，openers/churn/跟单生态不收；无年龄放行无破发豁免=身份 veto；被挡不消耗 maxTriggers；⚠名单数周轮换须定期扩簇）；v32/T180 首两波大部队×高占比 veto 首落 ladder 后同日迁移因子过滤模块 FP17 launch_squad_dominance 臂（用户裁定「放到因子过滤模块吧，不要放到信号触发模块了」——判定线不变 wave≥8 ∧ dom≥30，键源 buyDerived.launchSquad；ladder 尾门回 G1~G5）；v39/T229 早回场 OR 臂（2026-11-24 用户指令：价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))——GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命，域内=静默/活跃=出域），常量与黄金坑臂 p16 同族）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 16,
      "pointType": "famous_holder_cold_pit",
      "condition": "tokenAgeSec >= 160 AND buyVolumeBnb >= 4 AND buyVolumeBnb <= 15 AND (currentVsLaunchPct <= 28.5 OR earlyReturn < 15) AND currentVsLaunchPct <= 33.5 AND athVsLaunchPct >= 40 AND athVsLaunchPct <= 100 AND mcapFromPeakPct <= 50 AND bigBuyersCount >= 3 AND bigBuyersHeldDust >= 3 AND actTotalBnb15s <= 0.4 AND actTotalBnb30s <= 0.4 AND actTotalBnb60s <= 0.5 AND actTotalBnb90s <= 1.0 AND actTotalBnb60Ex15Buy <= 0.15 AND actTotalBnb90Ex60Buy <= 0.12 AND famousFollowSlotMaxWallets <= 8 AND notoriousWalletCircPct <= 30 AND maxTickGapSec >= 300 AND famousCopyWalletCircPct >= 5 AND famousParticipantWallets >= 2 AND (anchorTickIsBuy == 1 OR anchor15sMaxBuyBnb >= 0.03)",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": "preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1",
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "黄金坑臂（T224 2026-11-23 用户裁定「把这个策略正式落定成当前策略的一部分」+「跟当前策略合并在一起」——T213~T223 系 retail-good-path-v1 v18 买腿并入主包 priority 16 兜底臂；pointType 类型=famous_holder_cold_pit（旧名 retail_golden_pit）〔label「Famous入场-大户在场-长时间冷寂-有买入的低价坑-二波潜力币」〕）。形状=正常对倒票第一小波（ATH 1.4-2.0x）回撤 30-50% 后的域内坑位：龄 ≥160s 无上界（T231 2026-11-24 用户裁定「年龄没必要要求小于 900——这个模式空窗期长一些根本没关系」：0x4509…7777 案 12 分 10 秒断流把 famous 回场推到 910s——窗口关闭后 10 秒错过的黄金坑；交易了一段时间大户不肯卖）∧ 量 4-15B（早期未交易完）∧ 价格域双尺+硬帽（(地板尺 ≤28.5 ∨ 首价尺 <15) ∧ 地板尺 ≤33.5——接深坑拉回 MOYNOK 波首笔 30.13/8.2 案、不接极端背离 0x2c3fdb 94.12 案）∧ ≥3 个 0.19B 级大买家过尘线在场（T231 队列线 0.2→0.19——类整数线被 GAS 压线错过：0x4509 双胞胎累计 0.1975 差 0.0025） ∧ famous 底仓持有 ∧ 冷窗 15s≤0.4/30s≤0.4/60s≤0.5/90s≤1.0（T232 2026-11-24 用户裁定 15s 0.31→0.4：0x4509 fire 时刻 0.349 被 5s 前离场卖污染——由冷转热第一笔买入可能比较大，大的反而好）∧ 差额上界买侧 60Ex15Buy≤0.15/90Ex60Buy≤0.12（用户裁定「act15s 比较大的时候 60s 与 15s 的差额要控制」+「还有个 90s」+「区分一下买卖行为」——热度只计买入，离场卖=坑位回撤照放；首版 total 口径 0.1 类整数线误伤 MOYNOK fire 带离场卖 0.1022〔−0.4521〕，换买侧后两案源带买都=0 零影响）∧ famous 跟单 ≤8（2s 窗非 famous 买入钱包数全生命周期单调 max，0x2a05 同块 16 钱包挤爆案）∧ notorious ≤30（臭名昭著钱包集合 notorious-wallets.json 先只放 bf00）∧ 锚买门（锚 tick 是买入 ∨ 15s 内 ≥0.03B 买——死寂点不买等第一笔像样买盘落地，「所有后面要上涨的币都需要有买入」）。门链=pointType retail policy（FP cheatOnly+臂豁免〔slow_pump_unload/arb_bot_holdings〕/AF1 pass/CD g23NoSlowGrind/BP stuffingOnly——好散户币通路接纳策略）。刻意不带 ladder 尾部 veto 组（G1/G3/G4/G5/cheatCrew）——出生窗簇键对 160s+ 坑位语义不同、捆绑/作弊由 FP cheatOnly 臂+CD 16 题兜底（T216 裁定）。验证=89 票集合 golden-pit-35 bt-v215 +0.9147/6 票/胜率 83.3%/零亏损；跨窗初验 win1012 30898 票 4 命中 2 正 2 负。⚠buyPhase first 语义：集合票早期多被 ladder t0/t2 族先买——本腿为早期未被买走的票的坑位兜底/重启接棒臂。T280c（2026-12-01 用户裁定「买入点位之前，应该有足够长的冷寂期……至少买入之前，这个票要有5分钟以上断流」+「本质上临近买入存在一段就可以。但是这些票，我觉得一半根本没空窗，就是活跃度降低了」）：条件加 `maxTickGapSec >= 300`（FA 全史最长 tick 静默单调锁存键——fire 前历史任意位置存在过 ≥5 分钟断流段即可，不要求紧贴买点）。实证（T276 冷寂坑 14 票）：满足 6/14〔下雨了 730s/嘟嘟 13702s/SXSI 18629s/whale 1275s/币安好物 394s/四赤哈阵 370s——唯一大赢家下雨了在保留侧〕；不满足 8 张〔제로 158s/大表哥 30s/WWM 122s/家 59s/お兄ちゃん 227s/Cedric 79s/羊行千里 268s/SI 151s〕全是平盘/微利 Σ+0.04=「假冷寂」（近窗成交额低但从未死寂）正是本线要挡的面。类型判据同串（PT101）；ENTRY_DESC T280c 段）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 17,
      "pointType": "strongbacker_solo_dance",
      "condition": "quietSpanMs >= 60000 AND quietSurgeBuyBnb >= 0.4 AND quietSurgeSec <= 30 AND quietExitVsLaunchPct >= 0 AND quietExitVsLaunchPct <= 28.5 AND currentVsLaunchPct > 0 AND currentVsLaunchPct <= 28.5 AND quietExitBigBuyers == 1 AND quietExitLatchHoldPct > 0 AND quietExitEndWithSell == 1 AND actTotalBnb60Ex15 <= 0.05 AND quietExitOthersBuyBnb <= 0.3 AND quietSurgeSellBnb <= 0.05 AND actTotalBnb >= 0.1 AND tokenAgeSec >= 15 AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 2,
        "recheckCondition": "preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1",
        "fpRetry": 2,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "独舞臂（T225 2026-11-23 用户裁定「把这个 pointType 对应的策略正式发布，合并到系统当前的交易策略中」；pointType 类型=strongbacker_solo_dance〔label「一个钱包的独舞：独自持大仓不全卖出的强庄爆拉币」，PT19〕）。用户时序画像：「开盘大户小户买→大户小户卖→(大户留仓)沉寂→拉盘；盘面干净=卖出潮后无新资金跟进」。九键：①quietSpan≥60s 死透沉寂②surge≥0.4∧≤30s 拉盘涌入③出口价∈[0,28.5] 未破发（T130 地板）④现价∈(0,28.5] 低位⑤quietExitBigBuyers==1 活跃段唯一大户（ZKind 1.47B 接力盘切）⑥quietExitLatchHoldPct>0 出口留仓（清仓型切）⑦quietExitEndWithSell==1 卖收尾（从未活过死票切）⑧actTotalBnb60Ex15≤0.05 临门 60s 段成交≈0（用户口径「一分钟活跃度=15秒活跃度」——替代 180s 尾窗周期重叠假阳性）+quietExitOthersBuyBnb≤0.3 大户之外总买入线（湖南 0.597 闪进闪出团伙案）⑨quietSurgeSellBnb≤0.05 拉盘波不绑卖（ZEC 同 slot 买 0.604∧卖 0.5084 对倒案）。门链=pointType 独舞 policy（actFront:pass + cheatCheck:g23NoE〔E 低活跃通道差集——AF1/cheat E 两道同源拒一并豁免〕+ factorCheckArmExempt〔fam_holding_thin/oversell_residual〕——A/L/M/N 真作弊与 BP 照走）。验证=solodance-8 集合 bt-v224（T226 卖出侧）：LAB +225.81%/개구리씨 +138.48%、6 死盘全拦（湖南/ZEC 腿层、Willow/Fomies/庄周/吕吕 FP 层）、净 +0.7286/胜率 100%。前期否证留档：T215 ③线无分离度、出口口径画像修正（latch 占流通 vs 占首笔量）、FP 臂差集 famous/tail/pvp 盲区修复（T225 三修）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 19,
      "pointType": "steady_trend_climb",
      "condition": "tokenAgeSec >= 60 AND currentVsLaunchPct >= 40 AND currentVsLaunchPct <= 60 AND priceMa60SlopePct >= 5 AND priceMa60SlopePct <= 60 AND actTotalBnb30s <= 1.9 AND athVsFloorPct < 150 AND actTotalBnb >= 0.1 AND tokenAgeSec >= 15 AND chg10Pct >= 0 AND chg30Pct >= 0 AND anchorTickIsBuy == 1 AND (mcapFromPeakPct <= 30 OR launchMinVsFloorPct < 0) AND (lifetimeBuyVolumeBnb <= 12 OR launchMinVsFloorPct < 0) AND (sinceLastFamousBigBuySec > 60 OR sinceLastFamousBigBuySec IS NULL) AND (quietSpanMs >= 120000 OR actTotalBnb300s >= 0.5) AND (tokenAgeSec <= 1200 OR quietSpanMs < 300000 OR maxBlockBuyCircPct < 20) AND (tradesRouterPct < 90 OR chg10Pct >= 3 OR chg30Pct >= 3) AND freshWalletHoldPct < 80 AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) AND (famousFollowSlotMaxWallets <= 8 OR launchMinVsFloorPct < -10) AND (gmgnRouterBuySharePct < 100 OR gmgnRouterBuySharePct IS NULL) AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL)",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "持续趋势臂（T239 2026-11-25 用户提案「金狗『上涨趋势形成后一直拉盘』『散户慢速拉升盘』两分类单独成立一个 pointType」+四项裁定：①价格域最多接受 +80%「先看召回」②斜率带 5~60%/60s+act30s≤3.9 双管（类整数线纪律 4→3.9）③policy 先全豁再收紧④前期暴拉断点先跑分布——分布实证无分离度刻意不加；pointType 类型=steady_trend_climb〔PT41，label「趋势成形-中低速持续拉盘-低位域入场-持续上涨币」〕）。用户方法（原话）「价格均值回归线，线是否往上（拒绝太陡峭的向上，也拒绝太平）」：新键 priceMa60SlopePct=MA60 均线在 60s 地平线上的涨跌 %。形状五键：①龄 ≥60s（趋势形成最短年龄——120s 与 curVs≤80 自相矛盾：30~80% 域窗多在前 120s，182 校准实证 age≥120 零候选窗）②域 30~80%（用户裁定「最多接受上涨 80% 的点位」——80 cap 本身即抗暴拉主闸：驴来 v30=134/WISP/PONZI 等快票全被域本身杀掉）③斜率带 5~60（<5=太平死寂、>60=垂直发射接盘期——CZ AI 71~176/BIAGENCY 51~78 全切）④act30s≤1.9（**PT47 二修 2026-11-25 用户裁定「砍吧」：3.9→1.9**——24h 全局 bt-v269 档层实证 [2,3.9) 档 23 票 −0.721/正票率 17.4%=高流量出货段形状；1.9=类整数线纪律 2→1.9；垂直段买量 5~19B/30s 全切、Percy 峰值 6.3 切尾段点知情接受）⑤athVsFloorPct<150（**PT48 三修 2026-11-25 用户裁定「先卡 athVsFloor 小于 150」**——案源 콕 0x42d5：多轮涨跌后回落点 ath 343% 被 MA 斜率惯性误入；严格 <150=历史峰值未超地板 2.5 倍，T234/T238 宽度控制同族）⑥chg30Pct≤30+反磨顶门(secSincePeak<15 OR mcapFromPeakPct>10)（**PT49 四修 2026-11-25 用户裁定「好，那就这么搞吧」**——纯数据优化收刀：暴起门=趋势要摊在时间上〔单变量扫线最优 +0.26，防冷寂后单 slot 拉盘；5s 窗实测杀大赢家不可用〕+反磨顶门=峰值近期或离峰≥10%〔合取净 +0.36，OAO/빵쏭/HSI6900 案源；单变量回撤下界全负=必须合取〕；跨窗验证 10-19/10-21）⑤ladder 全腿基线 actTotalBnb≥0.1+age≥15。182 校准（case_ticks 5s 网格，48 目标票=两标签∪17 反例=快拉标签差集）：召回 14/48（29%）——窗口 +300s 中位 2.00x、30min 内 ≥2x 95%（36/38）、反例渗透 1/17（BNB͏ 0xf8ab 同带黄金坑标签）；cap 扫描 120/150/200/300/500=召回 18/20/23/26/29、渗透 6/8/11/13/15——80 档后每抬档窗口质量缓降（≥2x 95→91→92→86→82→66%），用户裁定先 80 落 V1 跑真实回测再看放宽。门链=pointType 全豁 policy（FP skip/AF1 pass/cheat skip/BP stuffingOnly——慢速低活跃是形状本征，FP act 族/尾段/卸货臂结构性冲突，T236 slow_develop_early 同款论证；slow_grind_pump 即本类型形状本征 cheat 16 题跳过；引擎拉黑短路在门链外层保留；BP67 塞单门零成本兜底；「先全部豁免，然后再看如何收紧」）。⚠已知边界：calib 结局统计有金狗集合幸存者偏差，真实 A/B 以金狗回测对拍为准；已买入对照 我画地为牢/Muu-chan/AGENTINE 从 80 档起命中、RESILIENT/胖五（垂直票）不命中=形状筛选与可买性对齐；**T246 趋势确认门（2026-11-28 用户裁定「砍第一刀试试」+「这一臂被称为上涨趋势确认臂，肯定是必须基于上涨趋势没入的」+「增加过滤条件 riseLegSec 大于一定阈值（存在上涨趋势且持续一段时间），如果 chg5Pct chg10Pct chg30Pct 全正豁免」）**：尾门 AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0))——案源范德彪 0x0fb1542a…7777（fire 22:27:12 落在 +87.67% 暴拉后 −12.93% 回调腿内 riseLegSec=0，但 chg5/10/30 全正 +2.2/+3.8/+9.6=打断后承接回升豁免通过）与蝴蝶人生2.0 0x0136e490…7777（+58.23% 拉升后 −11.77% 单笔 0.505B 大卖打断，fire 1s 后 chg 全正 +6.8/+15.2/+15.3 豁免通过）；N=15 初值=粗筛 579 信号 riseLegSec 分布〔0-5 桶 49 票/5-10 11 票/10-15 20 票/30+ 451 票；非豁免拒绝面 rl≈0 集中 23 票 +0.468B（含 AGI +0.77——存储 rl=0 为 fpRetry 重评快照，fire 时刻 rl=68s 主门通过，A/B 见真章）；5~20 之间非豁免仅 1 票=N 档位几乎无差别，15=「持续一段时间」保守起点〕；豁免臂覆盖 ≈97% 命中信号〔steady 腿固有 chg10>=0∧chg30>=0，豁免实际门槛≈chg5Pct>0=最近 5s 在涨〕；null 语义 fail-closed（riseLegSec/chg 族无可靠价=新门恒假不触发）；**T248 豁免臂加 surge 门槛（2026-11-28 用户裁定「落这个过滤试试」）**：chg 全正豁免再 AND surgeStartSec >= 15——「打断后承接」豁免只给已有 ≥15s 像样拉升段的票（案源范德彪 surge=35.2/蝴蝶 132.2 都过；恶心票 0x9f196c…7777 surge=4.2 第二段脉冲刚启动 4s 被拦——盘面=两个短上涨阶段〔23s+4.2s〕中间下跌、无上涨趋势但判据全过，pnl −0.106）；粗筛=豁免臂 59 票合计 −0.615〔rl<15∧chg 全正〕，surge≥15 门槛拦 35 票 −0.458（误伤 8 张小正票最大 +0.129）；等额捆绑线〔≥9 近似等额簇 ±1%〕同轮扫描仅 3 票命中〔含 1 正 +0.036〕覆盖面否决；surgeStartSec 键语义=最近明显拉升段起点距今秒数〔苏醒首笔 gap≥30s∧涨幅≥8% ∨ 苏醒前局部谷，取更晚；校准=−32° 案 11:00:25 放量突破/蝴蝶 21:35:01/中国龙 38s〕；**T249 块版集中度门（2026-11-28 用户裁定「那就 bc ≥ 60 好了」）**：尾门 AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL)——块版集中度=zigzag 腿段内单块涨幅/腿总涨幅〔有交易块口径，时间版 conc 对活跃度不均的票失真：0x732b 案 9s +42.7% 时间版 80.1 虚高/块口径 16.05「9 秒是上涨区间中比较大的一块」；0x71fe 案 92s 静默+1s 5 笔等额拉盘 bc=100〕；60-90 区 55 票 −0.618 内部 5 档非单调不可再拆〔[60,65) −0.393 最差/[65,70) +0.037 唯一正档〕，bc≥60 整段杀 76 票 −0.868 误伤 18 张小正票〔最大 0x7c79 +0.121〕；IS NULL 臂=无当前上涨腿〔dir==-1 回调中，范德彪/蝴蝶形状〕放行由 T247/T248 门管——bc null 恒假不加臂会误杀豁免臂票；null 语义=腿涨幅≤0/块链缺 fail-closed 放行〔由其它门兜〕；**T250 块窗涨幅 c5 带门（2026-11-28 用户裁定「<0 按照我们理念应该砍，何况不赚就是亏（磨损很大），≥40 砍掉也没问题」）**：尾门 AND (tradedBlkChg5Pct >= 0 AND tradedBlkChg5Pct < 40 OR tradedBlkChg5Pct IS NULL)——只放行 [0,40) 带：<0=最近 5 个有交易块在跌〔0x5287 案 c5=−1.86 时间窗 chg30=+13.9 假阳〕砍、≥40=5 块内暴拉尾端〔12 票 −0.189 正 1〕砍；IS NULL=块数<6 放行〔cnt<6 的 20 票 +0.382 正 6，块数硬门槛已否决〕；c10/c20 不设门〔下端反向：c20<0 37 票 +0.980=深坑反弹买点；上端被 c5≥40 超集覆盖——c5 两端是块窗涨幅唯一可用形状〕；**T250 二修（2026-11-28 用户裁定「上端加 bc 联立：c5≥40 AND bc≥60 才砍，改一下吧，不用回测了」）**：上端改 (c5<40 OR bc<60)——0x209ed159 误伤案〔bt-v346 被砍 9 票唯一正票 +0.169：c5=41.24 但 rl=195s 长腿/bc=27.26 均匀健康，「长腿均匀票尾段加速」被裸 c5 上端误判暴拉〕；bc 联立后只砍「块集中且暴拉」真尾端〔0x71fe 型 bc=100〕；bc null 时 c5≥40 拦〔fail-closed，面极小〕；下端 c5<0 不动；**T251 famous 跟单簇门（2026-11-28 用户裁定「famousFollowSlotMaxWallets <= 8 可以落」）**：尾门 AND famousFollowSlotMaxWallets <= 8——案源 0xbee13de0…7777（pnl −0.090）「famous 同块买入有点大……买入跟单太狠了」：18:56:57 famous 0.598B 大买 → 同块 6 笔跟单〔3 笔名单钱包 0.257B=47%〕+slot 簇 9 钱包；fire 时刻 sinceFamBigBuy=76.2s 恰好出 60s 脉冲门窗〔famous 集中买入 fire 前 116s〕；分布〔bt-v346 512 票〕0-2 449 票 +5.518 / 3-4 24 票 −0.259 / 5-6 18 票 +1.885〔跟单中等=有人带没挤爆=赢家聚集〕/ 7-8 5 票 +0.041 / 9+ 16 票 −0.126——非单调，线放 9〔7-8 档仍正不可下探〕；slot≥9 砍面 16 票 −0.126 误伤 3 张小正票〔最大 0x7c79 +0.081〕；定位筛选〔跟单挤爆≠散户持续拉盘〕而非盈亏分离；黄金坑臂同线；**深破发豁免臂（2026-11-28 用户裁定「深跌破发可以豁免」）**：OR launchMinVsFloorPct < -10（ladder v29 深破发同线）——经历过深破发的重启位〔首两波收割完成筹码换手完毕〕跟单簇不算挤爆；浅破发 −10~0 不豁免；**T251b 纯 GMGN 门（2026-11-28 用户裁定「=100 纯 GMGN 的干掉（看了一下都是些烂票）」+「<20 先不动吧」）**：尾门 AND (gmgnRouterBuySharePct < 100 OR gmgnRouterBuySharePct IS NULL)——新键=GMGN 主路由买入额÷router 总买入额×100〔trader 层、fire 前全史累计、只计买腿；null=无 router 买入 fail-open 放行、0=有 router 买零 GMGN 有证据零值〕；分布〔fire 前口径 504 票〕=100 桶 51 票 +0.005 零和〔用户 review 17 页确认烂票；含 2 张 +0.3 级正票 0x7e14 +0.385〔routerBuyPct 仅 4.9% 偶然路过〕/0x89e4 +0.320 知情接受〕；80-100 桶 145 票 +4.959 均 0.034 最好桶〔GMGN 主导=热度〕、<20 桶 105 票 +1.130 内部全正无负子桶拆不动〔用户裁定先不动〕；router 集中度/身份/钱包画像/形态四维度信息论边界全确认〔作弊票 0x1361/0xe377 全落盈利主体桶〕；**T252 时间版集中度门（2026-11-28 用户裁定「选 tc≥85 吧，每次交易 2% 的折损，3% 的负收益的桶是要砍的」）**：尾门 AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL)——案源 0x6e89e296〔4s 0.191×4 等额阶梯拉盘+慢爬，tc=73.33 时间版漏网〕/0x4651d249〔起步波+来回拉扯 tc=62.14〕；线扫〔bt-v349 480 票，tc≥x ∧ bc<60 互补区间〕：tc≥50 9.19%/≥60 6.18%/≥70 6.48%/≥80 2.15% 全正 → **tc≥85 32 票 −3.08% 翻转**〔≥90 26 票 −5.68%/≥95 24 票 −5.53%〕；85 线砍面 32 票净 −0.197B、误伤 13 小正票〔最大 0x89e4 +0.313 tc=100〕知情接受〔用户按 2% 磨损折损裁定 −3% 桶必砍〕；tc null=无当前上涨腿〔范德彪/蝴蝶回调形状〕放行；两版集中度互补成形〔块版 T249 拦块集中、时间版 T252 拦时间集中〕",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 20,
      "pointType": "market_maker_rhythm_pit",
      "condition": "tokenAgeSec >= 3 AND (actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100) AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 55 AND firstBlockBuyAmountSharePct < 25 AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8 AND bundle2WalletBnbSharePct >= 60 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 AND sinceLaunchTrades <= 80 AND tradedBlkCount <= 20 AND famousBuySharePct <= 20 AND famousHoldSharePct <= 15 AND (famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100) AND top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40 AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "做市节奏臂（T240 2026-11-25 用户提案「做市痕迹票：有庄在搞事，一般来讲会很强势」——金狗集合做市/操控 32 票实证，pointType 类型=market_maker_rhythm_pit〔PT50，label「做市节奏盘-每块有交易-机械阶梯拉盘-中途深砸次低价坑-闪电毕业暴拉币」，active:false 迭代期〕）。形状六键：①龄窗 3~60s（★刻意不含全腿 15s 抢速门——bt-v261 实证 32 票 28 张零信号：做市票 15s 时价格已 +200~500% 或已毕业，现行腿结构性够不着；3s 下界=节奏键至少 2 个间隔有据）②tradesPerSecSinceLaunch≥1.5（新 FA 键=全史笔数÷秒龄；做市中位 2.47 vs 对照 0.57，对照最高 1.23）③blockGapLe1Pct64≥85（新 FA 键=最近 64 tick 块间隔 ≤1 占比=「每 block 都有交易」的因子化；做市中位 95.1 vs 对照 61.2）④mcapFromPeakPct≥30（坑=拉盘中途深砸——深度≥30% 谷后回升≥50% 谷深，n=166 坑实证）⑤价格域（**v2 二修 2026-11-25 用户裁定「使用 curVs，阈值可以调整，但 earlyReturn 的定价太依赖首次购买的额度，可以作为辅助」**：主价键 curVs≤200〔平台地板锚稳定；v1=120 实测 bt-v262 闪电票零 fire——引擎口径坑谷分布+回测 debounce 200ms 评估网格双重夹击下单 tick 通过窗撞不上，组合扫描 200/30 档召回 7 张闪电票且假阳性面 10 最小〕OR 辅助臂 earlyReturn≤30〔首价尺救援兜底，扫描实测零边际〕）⑥actTotalBnb≥0.1（ladder 全腿基线）。实证基础（182 case_ticks+graduation 事件）：24 张闪电毕业票 flap 生命 9~72s（MINI CAO 17s +598%/币安生活 9s +955%/BABYSTAR 15s +597%，graduation 事件逐票核实）；节奏三指标与对照干净分离（30min 窗中位 tps 2.47 vs 0.57/blkCov 81% vs 17%/gapLe1 95.1% vs 61.2%）；早期窗（龄 3-60s fire 口径）MM 28/32 命中、对照 2/14（假阳性面以回测对拍定夺）；召回上限 ~10/28〔币安生活/BSI 类坑浅或坑晚于 +300%，任何合理线值接不住=「超快拉盘票不跟」自然边界〕。门链=pointType 全豁 policy（FP skip/AF1 pass/cheat skip/BP stuffingOnly——秒级生命 Jev 门物理赶不上〔awaitMs 15s 级 vs 坑持续 1-3s〕，做市形状天然触发 wash/slow_grind 假阳性〔一姐案 A_strong 同款〕；引擎拉黑短路在门链外层保留；BP67 塞单门零成本兜底；T234 定稿同款论证）。超快票（生命 <5s）live 物理接不住，用户裁定「可以不跟」——virtual 照抓，live 认漏。active:true（2026-11-25 翻 true 对拍 bt-v264 +3.8973 兑现；**v3 收紧 2026-11-27 用户 review 全局 fire 集后「先修一波」**：①坑加深 mcapFP 30→40〔价格再压〕②前期过热否决臂 athVs<400∨chg30>20〔标签 10/10〕③双轨已随 v4 撤销→无条件 chg30Pct≥0∧chg10Pct≥0〔用户裁定「近买点须上涨趋势/出坑再买」；出坑模拟推迟 10.8s/价代价 1.4%/正票率 +3pp〕④极端热帽 actTotalBnb30s≤40；**v5 节奏键深坑冷却豁免臂 gapLe1≥85∨(mcapFP≥50∧gapLe1≥75)**〔DYOR 案出坑时刻节奏键衰减 83~84 被卡〕；**v6 暴跌点位地板 chg5≥-10+长窗趋势 chg60≥0∧chg300≥0**〔用户裁定「1/5 分钟趋势全正拒绝接刀」「买入点位本身是暴跌也不行」；crashSpeed/市值线数据否决〕；**v7 actTotalBnb 0.1→2 已回滚（PT59）〔bt-v316 A/B 净 −0.66 否决；暴跌组/过热组两线数据否决〕**；**v8 龄下界 3→12 已回滚（PT61）〔bt-v317 A/B 否决：13 张 age<12 赢家仅 2 再触发，净 −2.28〕**；**v9 秒级暴跌地板 chg3Pct≥-5 已回滚（PT63）〔「临近买入的数秒在暴跌/买入时在暴跌」；bt-v318 A/B 否决：切 22 票含 7 正 −2.36 vs 15 负只省 +0.90+换点 −0.09 = 净 −1.56——深坑票 chg3 回正时龄窗/节奏键已衰减永久错过，fire 点扫描「切 18 票零正」被引擎打脸；同轮「买入前 block 涨跌」recentBlockDropPct 地板扫描否决——正票 rbd 中位 43.8 比负票 40.4 还深，任何线切 14~16/17 正，深坑入场天然在暴跌块里〕**；**v10 curVs 下界 50（PT64）**〔「做市代币价格前期不会太低」——fire 点扫描正票 curVs 中位 102 vs 负票 58，curVs<50 切 21 票〔2 小正 +0.035 vs 19 负 −0.739〕净 +0.70；出生价维度零分离否决〔bonding floor 恒定，<5e-9 切 4 正 1.87〕、fire 绝对价 <8e-9 否决〔Faceless 6.23e-9 被切〕；语义=离发行价太近的坑不做；bt-v319 A/B 兑现 +0.6608〕**；**v11 actNewTraders≥15 ∧ shortWin≤40（PT65）已回滚（PT66）**〔「因子过滤分析·胜率优先」；bt-v320 A/B 否决：净 −0.145——DYOR 头号赢家 +0.962 fire 点 actNewTraders=14 差 1 钱包被 15 线切掉永不回；面板 dump 漏 DYOR〔信号 strategyName=undefined〕+v315「拒 26(正1)」未查身份；actNewTraders 轴降线 ≤12 待重验〕**；**v12 shortWin≤40 单轴（PT67）已回滚（PT68）**〔「追高盘不接」；bt-v321 A/B 否决：净 −0.4597——DYOR 又被切〔引擎 fire 时刻 shortWin 51.07 vs 重放 23.98，净买环到达序尾 20 笔快变量 fire 点重放无法对齐〕；慢变量键扫描可信、快变量键不可信〕**；**v13 GMGN 画像保护臂 gmgnProfiledBuyerPct≤80（PT69）**〔「GMGN 钱包比例因子作为保护」——FA 新键=全史买家中画像库命中占比〔名单快照 5271 址〕；扫描 ≥86% 4 张全负、赢家天花板 SXSI 74、DYOR 64.3 距线 15.7pt；v10 之上边际 ≈+0.07；引擎 A/B=bt-v322 检验中〕〔买卖合计；T244 部件同款键极端尾部 12 张零正零右尾〕⑤earlyReturn 辅助臂移除）〔**T299 续四（2026-12-04 做市识别重构同步）**：condition 整体对齐 PT133 类型判据——T298/T299 已把做市识别从 T240 节奏/趋势键重构为「捆绑钱包+大额+慢涨+庄有钱」（bundleBlockDensityPct≥55 + bundle2WalletBnbSharePct≥60 + firstBlockBuyAmountSharePct<25（T362 首块口径；原 firstBlockBuyShare<0.25 是首买起 3s 脉冲窗键）+ tradedBlkCount≥8 + minMaxBlockSpan≥8 + 庄无钱门 actTotalBnb≥3.75∨curVs≤100 + curVs∈[80,600] + blockGapLe1Pct16≥85）；本腿旧 condition（T240 v1~v13 的 curVs 50~200/龄窗 3~60s/mcapFP≥40/athVs<400∨chg30>20/gmgnProfiledBuyerPct≤80 等）已退役——否则类型判据命中但专属腿不触发，做市臂实盘/回测空转〕〔T313 2026-12-10 做市两版并存：PT144 起：类型改名「强势做市币」且缺省不激活——本腿保留、缺省不组装（实验级 --point-types 打开旧类型才组装）；新形态识别器见末位 priority 26 普通做市币臂",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 22,
      "pointType": "downtrend_recovery_reentry",
      "condition": "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit') AND lastExitKind == 'downtrend' AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) AND riseLegAmplPct >= 5 AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) AND secSinceLastExit <= 300 AND currentVsLaunchPct <= 100 AND rebought IS NULL AND max10sDropPct <= 30 AND tokenAgeSec >= 15 AND (tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)",
      "maxExecutions": 1,
      "buyPhase": "repeat",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "纠正过错式买入·臂1「下跌止损后·涨势恢复回补」（T？2026-12-02 用户「如果是因为止损卖出，那么就因为涨势恢复买入」；pointType 类型 downtrend_recovery_reentry active:false 未激活=本腿缺省不组装，实验级 --point-types 显式列出才启用）。形状=下跌止损清仓（lastExitKind=='downtrend'，FA 锁存最近一次策略卖出腿 kind、卖出成交点覆盖写）后，票重新走出确认上涨腿（**T296 续二 PT120**：riseLegSec>=15 OR (chg5/10/30 全正 AND surgeStartSec>=15)——「下跌后恢复上涨」且腿持续一段时间；再叠首买持续上涨臂 P19 同款三道（时间版集中度 riseConcentrationPct<85、块版集中度 tradedBlkConcPct<60、块窗涨幅带 tradedBlkChg5Pct∈[0,40)）四道上涨腿质量门；riseLegAmplPct>=5 保留——无上涨腿 null fail-closed、下跌腿 riseLegSec=0 有证据零值，只认确认上涨，不追还在跌的票）。buyPhase:'repeat'=首回合买→全卖完成后才可见、每票至多一次（maxExecutions:1）；rebought IS NULL=跨腿每票补一次去重（与臂2 共用 rebought 锁存）。门=T279 P21 同款三道（价≤+50% / 未大火 athVsFloorPct≤120 / 无作弊式砸盘 max10sDropPct≤30）+ 票龄 15~1200s 双边（下界 15s=首回合买腿最小下界，preFilter 并集红线）。门控全在本腿条件、类型 policy 全豁+塞单门（回补信号锚前窗天然低活跃，常规门链必拦——T210 停滞再启动同款结构性冲突）。离线探索（通用回补 421 回合）：下跌卖出后回补 181 回合 +1.62B（边际 +4.47%），加「恢复上涨」门 riseLegSec>0 把边际提到 +6.11%（=0 还在跌只有 +1.88%）——引擎 A/B 待跑。详见交易台账〔T310（2026-12-07 用户裁定）小盘子豁免臂：防接盘门槛 tokenAgeSec 15~1200s → tokenAgeSec>=15 ∧ (tokenAgeSec<=1200 ∨ lifetimeTradeVolumeBnb<=10)——CZ人生 0xb08c82…7777 断流卖出时 46min 却仅 35 笔/3.16B（冷寂坑）被年龄误判「后期」、卖出后 +956% 未回补；标定三窗 353 离场事件显示「交易额」维度无区分度（该回补票 vol 中位 12.3B 反而高于卖对票 6.6B）→ 保留年龄上限、仅小盘子豁免；线值 10B。详见交易台账 T310〕",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 23,
      "pointType": "stall_recovery_reentry",
      "condition": "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit') AND lastExitKind == 'stall' AND (lastExitWeakZhuang != 1 OR lastExitWeakZhuang IS NULL) AND anchorTickIsBuy == 1 AND anchor15sMaxBuyBnb >= 0.09 AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) AND riseLegAmplPct >= 5 AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) AND secSinceLastExit <= 300 AND rebought IS NULL AND max10sDropPct <= 30 AND tokenAgeSec >= 15 AND (tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)",
      "maxExecutions": 1,
      "buyPhase": "repeat",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "纠正过错式买入·臂2「断流后·交易流恢复回补」（T？2026-12-02 用户「如果是因为断流卖出，那么就因为交易流恢复买入」+「断流后恢复的交易趋势是下跌，那么也不行，恢复上涨才买」；pointType 类型 stall_recovery_reentry active:false 未激活）。形状=断流止损清仓（lastExitKind=='stall'）后交易流恢复（quietSpanMs>=60s 安静再点火：最新一笔是买入 ∧ 15s 内最大单笔买 ≥0.09B）且恢复是上涨（**T296 续二 PT120**：riseLegSec>=15 OR (chg5/10/30 全正 AND surgeStartSec>=15) + 时间版/块版集中度 + 块窗涨幅带四道上涨腿质量门，对齐首买 P19；riseLegAmplPct>=5 保留）。相对 T279 P21（stall_reignition_reentry，不区分离场原因）是本腿的收紧版：加 lastExitKind 离场锁存 + 恢复上涨门（T279 的「一根点火买单」形状对应 riseLegSec (0,5]s 桶、离线实测 −8.97%，确认上涨腿才是 +6.2% 桶）。buyPhase:'repeat'/maxExecutions:1/rebought IS NULL 跨腿去重同臂1。门与票龄子句同 P21/P22。离线探索（通用回补 421 回合）：断流卖出后回补 214 回合 +2.44B（边际 +5.70%），加「恢复上涨」门 riseLegAmplPct>=5 边际 +6.41%、>=10 边际 +10.71%（大赢家保留 89%/61%）——引擎 A/B 待跑。详见交易台账〔T310（2026-12-07 用户裁定）小盘子豁免臂：防接盘门槛 tokenAgeSec 15~1200s → tokenAgeSec>=15 ∧ (tokenAgeSec<=1200 ∨ lifetimeTradeVolumeBnb<=10)——CZ人生 0xb08c82…7777 断流卖出时 46min 却仅 35 笔/3.16B（冷寂坑）被年龄误判「后期」、卖出后 +956% 未回补；标定三窗 353 离场事件显示「交易额」维度无区分度（该回补票 vol 中位 12.3B 反而高于卖对票 6.6B）→ 保留年龄上限、仅小盘子豁免；线值 10B。详见交易台账 T310〕",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 26,
      "pointType": "market_maker_regular_pit",
      "condition": "tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 20 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 200 AND tradedBlkCount >= 8 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 8",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "普通做市币臂（T313 2026-12-08 ~ 12-10；2026-12-10 用户「整理一下当前正在回测的策略，老的做市臂不要删除，可以给一个\"强势做市币\"的名字，然后再增加一个新的 普通做市币 买入臂，也就是正在迭代的新做市臂」）。pointType 类型=market_maker_regular_pit〔PT144，label「普通做市币-每块有交易-同块钱包成对买入-台阶式拉盘-中途回调次低价坑」，active:true〕——**判据与本腿两层同文**（单测对锁；改判据须同步注册表与本腿并重新部署）。背景=做市币形态换代：9~11 月的「闪电毕业」形态（10 秒 10~50 笔 / 9.8 BNB / 生命 26 秒）在 12 月变成「温和首波 → 控盘持有 → 台阶式二波」（14 笔 / 2.8 BNB / 生命 17 分钟，同块两个钱包等额买入的「钱包对」是主特征），旧识别器在新数据区金狗召回 1/29。判据十一子句：龄 ≥3 秒 ∧ 近 10 秒成交 ≥2.5 BNB ∧ 自发行 ≥1.5 笔/秒 ∧ 近 16 tick 块间隔 ≤1 占比 ≥80（每块都有交易）∧ 同块 ≥2 钱包买入块的 BNB 占比 ≥60（同块钱包对）∧ 首块买入占总供应 <20% ∧ 开盘捆绑簇占比 ≤40 ∧ 现价较发行价 +80% ~ +600% ∧ 有交易块数 8 ~ 70 ∧ 最低价块到最高价块跨度 ≥8。门链=类型 policy（FP 整门直通 + 显式激活四条臂：卖压偏重 mm_heavy_sell_pressure / 臭名昭著钱包重仓 mm_notorious_holder / 巨大购买块 mm_giant_buy_block / 大单钱包已出货 mm_big_buyer_dumping〔PT145 补齐落库计划；PT144 首版只带前两条〕；AF1 直通 / cheat 跳过 / BP 只留塞单门）——「触发是触发、过滤是过滤」：识别只管认出来，买点好坏交给门。对拍（182 同提交对照臂 PGONE，2026-12-10）：金狗 68 集合 26 票 +6.2778 B、两个 36h 窗 119 票 +1.1875 B / 108 票 +4.5114 B。signalGate 同旧做市臂（maxTriggers 1 / fpRetry 0——秒级生命不做门内重评）。全档 docs/做市币识别-新旧形态差异分析与调整方案.md + 交易台账 T313。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 27,
      "pointType": "high_hold_retail",
      "condition": "tokenAgeSec >= 180 AND minMcap180s >= 10 AND relTrades180s >= 6 AND marketCap <= 25 AND holdersExDust >= 15 AND (famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1) AND firstBlockBuySupplyPct < 29 AND (maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027 OR postSweepMedBlockBuyBnb IS NULL) AND actTotalBnb30s <= 4.5 AND anchorTickIsBuy == 1 AND chg5Pct >= 0 AND (fallLegSec < 15 OR fallLegSec IS NULL)",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "高点站住的散户票臂（T317 2026-12-14 用户裁定新增点位类型 high_hold_retail〔PT164，active:false 试验期不激活〕，追加在买腿数组末位=既有 23 条买腿位置 id 零漂移）。理念=价格拉升后持续长时间不跌穿市值底线（持平/慢跌/微涨/短暂停滞均可）的散户高认可度票，排除拉盘过快高点接盘票；阶段一先在金狗 190 集合（afd3c34f）构建高召回、与普通做市币互补的基线，阶段二在四窗迭代门控。判据与注册表两层同文：龄 ≥180s（不设上界；红线 14 并集不变）∧ 过去连续 180s 最低市值 ≥10 BNB ∧ 180s 内可靠成交 ≥6 笔（排零成交冻结死尸、容忍短暂停滞）∧ 当前市值 ≤25 BNB ∧ 有效持币人 ≥15 ∧ 名单参与（T317 续六 / PT169：买点前 famous 名单或聪明钱名单至少一个钱包买过 famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1，两名单缺席=恒拒）∧ 首块买入占总供应量 <29%（T317 续三 / PT167：拒绝第一个 block 直接拉起来拉很高，首块闭合永久锁死、不随时间稀释、零推迟副作用）∧ 非捆绑块刷盘（T317 续四 / PT168：同块钱包 <15 或 块钱包持仓占流通 <50% 或 块后每块买入中位 >0.027B 或缺证据——「一个 20~35 钱包的块扫走筹码、拿着不卖、用小单托价」三条同时成立才拒）∧ 近 30s 成交 ≤4.5 BNB（不追爆量脉冲）∧ 最新一笔买入 ∧ 近 5 秒不跌（chg5Pct>=0）∧ 非持续下跌腿（fallLegSec<15 或 null）。**T317 续（PT165，2026-12-14）**：曾把市值上限收到 16 并加 chg5Pct >= 0；**T317 续二（PT166）**：引擎 A/B 显示上限 16 净效果≈打平（推迟买 +3.86 B / 少买 −3.08 B，四窗本臂 +7.86 → +5.19 B），用户裁定留 chg5Pct >= 0、把上限放回 25；**T317 续三（PT167）**：用户点名 4 票首块买入 29.65%~38.72% 裁定拒绝首块暴拉，追加 firstBlockBuySupplyPct < 29。**T317 续四（PT168，2026-12-14 用户「一个 20~35 钱包的块把筹码扫走，然后这伙人拿着不卖、用小单把价格托住，能针对性识别吗」→「落吧」）**：判据追加 (maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027 OR postSweepMedBlockBuyBnb IS NULL)——捆绑块扫筹（同块买入钱包数最大值 ≥15）∧ 拿着不卖（该块钱包当前净持仓占流通 ≥50%）∧ 用小单托价（该块之后每块买入额中位数 ≤0.027B）三条同时成立才拒；FA 新增两键 maxBlockBuyWallets / postSweepMedBlockBuyBnb（原料 _blockBuyWalletsAll / _blockBuyBnbAll，全史不裁、读点现算）。模板去重 26 张命中 7 亏 2 平零赢家；V3 池命中恰 4 张（币安英雄 / GOAT / 宝贝狗 / 团结）。**T317 续六（PT169，2026-12-15 用户「把『无 famous/聪明钱参与』的票干掉吧」）**：判据追加 (famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1)；数据与假设方向相反（零参与 177 回合胜率 45.8% / ROI 5.00%≈整体、最差 25 名里只 3 张），用户看完 15 张零参与票的信号页后按形态裁定；静态代价 净额 −1.77 B、胜率 40.1% → 38.0%、ROI 持平。policy=全豁免+塞单门，signalGate 同 P26（maxTriggers 1 / fpRetry 0）。详见交易台账 T317 / T317 续 / 续二 / 续三 / 续四 / 续五 / 续六。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 29,
      "pointType": "mm_early_confirm",
      "condition": "tokenAgeSec >= 3 AND actTotalBnb >= 1.4 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 20 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 200 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "做市币-早买待确认臂（T319 续二 2026-12-15 用户「我们买入是因为它是做市币，但如果这个前提不成立了，那么确实应该快速卖出而不是一直拿着」→ 三轮引擎 A/B 四窗 Δ +1.3748 B / 去重 +1.1377 B（四窗全正：金狗 +0.3697 / w2 +0.1635 / w3 +0.4434 / w4 +0.3982）、样本外 15.5h Δ −0.0163 B 持平略负 → 用户「直接激活吧，可以创建一个新的实盘实验」落地；新增点位类型 mm_early_confirm〔PT171，active:true 缺省激活〕，追加在买腿数组末位 priority 29=既有 25 条买腿位置 id 零漂移）。判据 = 普通做市币判据（P26）逐字，只放宽三条证据累积子句：actTotalBnb >= 2.5→1.4（近 10 秒成交额）/ tradedBlkCount >= 8→5（有交易块数）/ minMaxBlockSpan >= 8→5（最低价块↔最高价块跨度），由注册表普通做市币判据派生（两层同文，单测对锁；改判据须同步注册表与本腿并重新部署）。注册表 premise = {confirmType:'market_maker_regular_pit', timeoutSec:3}：买成交点锁存「待确认」→ 买入后 3 秒内普通做市币判据（严格判据）仍不成立 = 硬出口全清（premiseExit，不过卖确认窗 / 卖出过滤门，成交后撤回该票回合记录并复位入场锚）；成立即确认（确认帧按此刻分类出的类型 policy 过统一门层「确认帧补门」，门拒同样硬出口离场）。早买腿不占该票 3 秒发射冷却、让位确认腿（确认腿已对该票发过信号、被门拒也算，就不再早买）。policy ≡ 普通做市币逐字（factorCheckArms:skip + 十条做市门臂显式激活 + actFront:pass + cheatCheck:skip + buyPoint:stuffingOnly）。排位紧随普通做市币之后：严格判据成立的帧仍归 market_maker_regular_pit，本类型只认严格判据尚未成立的早买帧。卖侧：mm_early_confirm 加入做市类型清单（做市形态破位 / 做市币止损 / 硬止损排除 / 做市币止损档 SPT5 / 做市亏损形态失去豁免 一并生效）。signalGate 同 P26（maxTriggers 1 / fpRetry 0）。详档交易台账 T319 续二。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 30,
      "pointType": "mm_recovery_reentry",
      "condition": "boughtByPointType IS NOT NULL AND lastExitKind == 'mm_exit' AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) AND riseLegAmplPct >= 5 AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) AND secSinceLastExit <= 300 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND rebought IS NULL AND max10sDropPct <= 30 AND tokenAgeSec >= 15 AND (tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)",
      "maxExecutions": 1,
      "buyPhase": "repeat",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "做市离场后·涨势恢复回补（T353 2026-12-17 用户看 w48-3-1217 暖橘猫 0x4cf7ef4460ac251ec40cbe8ff5317c9221a07777「恢复上涨后为何没有再次买入？」后裁定「新增针对该离场类型的 repeat 回补腿 / 或者，做市币开启第二次买入也可以」）。pointType 类型 mm_recovery_reentry（active:true 缺省激活，阶梯第三位）。形状=做市专属卖腿清仓（lastExitKind=='mm_exit'：做市形态破位 mmShapeBreak / 做市币止损 mmStopLoss / 做市币破位 mmBreakdownExit——三条做市专属卖腿条件带正向 boughtByPointType == 做市类型子句；classifyExitKind 新增第五类）后 ≤300s 内票重新走出确认上涨腿（**与 P22/P23 同款四道上涨腿质量门**：riseLegSec>=15 OR (chg5/10/30 全正 AND surgeStartSec>=15)；riseConcentrationPct<85；tradedBlkConcPct<60；tradedBlkChg5Pct∈[0,40)；riseLegAmplPct>=5）+ currentVsLaunchPct∈[80,200]（与普通做市币首买 P26 同价位域：回到同一价位域且未追高过 200% 才回补）。buyPhase:'repeat'=全清后才可见、每票至多回补一次（maxExecutions:1）；rebought IS NULL=跨腿每票补一次去重；门=T279 同款 no-cheat-crash max10sDropPct<=30 + 票龄 15s 下界 + T310 小盘子豁免臂（tokenAgeSec<=1200 OR lifetimeTradeVolumeBnb<=10）；下界 15s=首回合买腿最小下界（preFilter 并集红线）。案源暖橘猫：01:08:05 P26 买在 curVs=108%，01:08:25 mmShapeBreak 全清（−11.4%），随后价格回升到买价 +688%；原主包只有 downtrend/stall 两条 repeat 腿（lastExitKind 不匹配）→ 零回补信号；按本腿条件引擎重放该票 ticks：01:09:29 起四道质量门 + ampl>=5 + curVs∈[80,200] + secSinceLastExit<=300 全过 → 可触发。门控全在本腿条件、类型 policy 全豁+塞单门（回补信号锚前窗天然低活跃，常规门链必拦——T210 同款结构性冲突）。",
      "cards": 4
    }
    ,
    {
      "action": "buy",
      "priority": 31,
      "pointType": "market_maker_late_pit",
      "condition": "tokenAgeSec >= 90 AND actTotalBnb >= 1.4 AND actTotalBnb30s >= 2.5 AND actTotalBnb60s >= 4 AND actTradesPerSec >= 1.5 AND actTradesPerSec30s >= 1.5 AND blockGapLe1Pct16 >= 80 AND blockGapLe1Pct64 >= 60 AND bundle2WalletBnbShareWin32Pct >= 60 AND firstBlockBuySupplyPct < 20 AND tradedBlkWin60s >= 16 AND minMaxBlockSpan >= 8 AND priceVsMean180Pct >= 10 AND chg30Pct >= 0 AND athVsLaunchPct <= 500",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 1,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ]
      },
      "description": "做市币-后段做市臂（T363 续五落定 PT215：active:true 缺省激活（2026-12-17 用户裁定「这一臂很好，先落吧」）；PT214 判据追加 athVsLaunchPct<=500 高买上限；T363 2026-12-17：理念同做市币，但针对代币发出后一段时间才形成做市形态的票——旧普通做市币判据用自发行起算的 tradesPerSecSinceLaunch / tradedBlkCount<=70 / currentVsLaunchPct∈[80,200]，会系统性漏掉前疏后密/慢启动后成形的票（w0 金狗 SFM 0xd7ab95…7777：08:52:33 起每块钱包对台阶拉盘，08:52:38 形态几何齐全时 curVs 已 231% 越过 200 上界、since-launch 笔速 0.73 被早期静默稀释、tradedBlkCount 08:53:18 超过 70；咩咩羊 0xf13116…7777：7 小时后 10:15 才形成慢台阶做市形态）。pointType 类型=market_maker_late_pit〔PT204，active:false 试验臂〕，追加在买腿数组末位 priority 31=既有买腿位置 id 零漂移；判据与注册表两层同文：龄 ≥45s ∧ 近 10s 成交 ≥1.4 ∧ 近 30s 成交 ≥2.5 ∧ 窗内笔速 actTradesPerSec ≥1.5 ∧ blockGapLe1Pct16 ≥80 ∧ bundle2WalletBnbShareWinPct ≥60（最近 16 个已闭合买入块双钱包买额占比）∧ 首块买入占总供应 <20% ∧ tradedBlkWin30s ≥8（近 30s 有交易块数）∧ minMaxBlockSpan ≥8 ∧ priceVsMean180Pct ≥10 ∧ chg30Pct ≥0。policy=全豁+塞单门（初版不挂普通做市币 17 条全史锚定门臂——SFM 首帧会被 mm_fast_block_pull+mm_big_block_buy 拒、MMY 被 mm_tail_quiet 拒）；signalGate 同 P26（maxTriggers 1 / fpRetry 0）。详档交易台账 T363。",
      "cards": 4
    }  ],
  "sellLegs": [
    {
      "id": "stallStop",
      "name": "断流止损-无成交超时55s全清（稀疏盘豁免：没热∧没人卖∧人少 → 120s）",
      "action": "sell",
      "priority": 0,
      "condition": STALL_LEG_CONDITION,
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 10,
      "bypassDebounce": true,
      "stalledScanAfterSec": 45,
      "description": "T271 稀疏盘豁免（2026-11-30 用户读票 김여정 0xa1a38fa8…7777 三轮修正后裁定「直接落吧」）：四键形状的票断流阈值 55s→120s——没热（tradesPerSecSinceLaunch≤0.05=自发行平均≥20 秒一笔）∧ 总数量低（sinceLaunchTrades≤30）∧ 没人卖（tradesNetBuyRatioLongWin≥75）∧ 人少（holdersExSybil≤5，捆绑合并后持仓钱包）；三样本命中 3 张全先涨（김여정 +323%/태강 +107%/分红币安支付 +48%），引擎 A/B 集合窗 +0.45pt 由案源一张承载、胜率零代价。T265 断流止损腿（2026-11-30 用户裁定卖出体系重整：「断流止损，只保留一个发出条件，就是 idleSecSinceLastSubstantialTick >= 55 即可，冷却时间 10 秒，也就是如果断流，每 10 秒发出一次全卖信号，这个信号可能被后续的因子过滤拒绝」）：距上笔足额成交（≥0.01 BNB，T118 足额门）满 55s 全清，全部 curVs 域统一 55s——T170/T233 的 almost_launch 域 90s 延长随两臂合并退役（原 stallCloseAlmost/stallCloseBase 双臂）。cooldownSec 10 = 被卖出过滤门拦截后按腿起冷却（引擎 T265 改动：拦截 = 一次已发出的卖信号，冷却中该腿被跳过、低优先级腿可顶上，期满重试——此前被拦的 P0 断流腿每秒重试且一直挡住硬止损）；首次放行即全清，冷却不再起作用。idleSec null（足额门未注入/未见足额成交）fail-closed 不触发；bypassDebounce=true 机制成立前提（空窗零 tick 确认窗永不凑齐）；priority 0 保命方向（T228i 铁律：永久保留只可调参）；stall 签名腿进 factorSellFilter 统一过滤（recoveryHold 豁免防永久拦）；驱动=45s 预扫门+1s 评估（两引擎同款）"
    },
    {
      "id": "mmShapeBreak",
      "name": "做市形态破位-浮亏全清",
      "action": "sell",
      "priority": 1,
      "condition": "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit') AND blockGapLe1Pct64 < 75 AND ((marketCap >= 13.4 AND profitPercent <= -20) OR (marketCap >= 8.1 AND marketCap < 13.4 AND drawdownFromHighestSinceLastBuy <= -30) OR ((marketCap < 8.1 OR marketCap IS NULL) AND drawdownFromHighestSinceLastBuy <= -40))",
      "cards": "all",
      "bypassDebounce": true,
      "cooldownSec": null,
      "maxExecutions": null,
      "description": "T324（2026-12-15，案源 b2f2c713 实盘 人生曲线 0xcec2f0df…7777：买入 4 秒被做市形态破位卖在 −22.2%、自买入以来最高价回撤 −22.4%、卖后 44 秒 6.8×；用户「低市值的时候，建议从最高点的下跌幅度需要比较大，否则容易提前卖了」→「使用 drawdownFromHighestSinceLastBuy 吧，mid_cap 允许范围大一点，low_cap 则更大才合理」）——浮亏条件按市值档拆三支：marketCap >= 13.4（high_cap 及以上）保持 profitPercent <= -20；mid_cap（8.1 ~ 13.4 BNB）改为 drawdownFromHighestSinceLastBuy <= -30；low_cap / normal（marketCap < 8.1 或 IS NULL 市值不可得）改为 drawdownFromHighestSinceLastBuy <= -40——低市值档用「自买入以来最高价回撤」替代 profitPercent 浮亏线、不叠加。三窗回测 w48 43 次 mmShapeBreak 触发按 drawdownFromHighestSinceLastBuy 重算：mid_cap 32 笔——-25% 线拦 10 笔（其中卖后 15 分钟反弹 >=1.3× 1 笔 10.5×）/ -30% 线拦 16 笔（10.5×、2.1× 各 1 笔）/ -40% 线拦 24 笔（再 +1.6× 1 笔）；low_cap 三窗触发仅 1 笔（dd −31.8%）样本近零。T240 做市专属卖腿（2026-11-27 用户裁定「走这一臂的，一旦明显失去了做市商形态，就得卖出，不能等流动性彻底枯竭」）：boughtByPointType=本仓买入臂 pointType（FA 写一次键，买成交点引擎标记、重启从 trade metadata 回填；null=非做市臂 → == 比较恒 false 惰性零影响其它臂）∧ blockGapLe1Pct64<60（64-tick 环破位=「每块都有交易」节奏死亡——环要 60+ tick 才衰减到位=天然持续确认）∧ profitPercent≤-20（破位时刻浮亏才卖——赢家洗盘停顿全部发生在浮盈段〔DYOR +65/Faceless +44/币安神学 +122〕，−20 线零误杀：负票 6/7〔Ghost Good −58/mib −54/指哪打哪 −44/企鹅微单 −36/FROGE −33/푸데푸데 −32，Namechanger −12 漏〕价差 +8.6~+40.6%；−10 线会误杀超级智能 −12〔破位持续 345s 后恢复最终 +0.219〕否决）；线 75（bt-v326 后用户质疑范围小——60 线检测滞后于价格崩塌，死票可捞只剩 3~5%/票；75 线扫描负票 10/19 中位 45s 破位价差 +42.1% vs 60 线 16.6%，赢家穿透由 pp 门挡=更早破位价格更高不可能浮亏）；bypassDebounce=true 立即卖（bt-v325 审计：确认窗 2tick 在破位死票上=10~60s 时延——mib 破位 +100s 实际 155s 才卖、Ghost Good 确认失败重来差 96s 反而更晚；gapLe1<60 本身是环级持续形状单 tick 抖动几乎不可能，pp≤−20 挡赢家浮盈停顿，两门即安全）；priority 1=stall 保命腿(0)之后、止损-40(2)之前；null 语义：boughtByPointType/gapLe1 任一 null → 恒 false 不触发（fail-closed）；high_cap 及以上 profitPercent null → 恒 false；mid/low/normal 档 drawdownFromHighestSinceLastBuy null → 恒 false。走 factorSellFilter 统一过滤（pp≤−20<50 管辖不成立恒放行）"
    },
    {
      "id": "downtrendStopA",
      "name": "下跌止损A-趋势确认全清",
      "action": "sell",
      "priority": 1,
      "condition": "marketCap >= 6 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15",
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 3,
      "bypassDebounce": false,
      "sellDebounce": {
        "debounceMs": 2500,
        "minTicks": 3,
        "maxWaitMs": 60000,
        "byType": {
          "low_cap": { "debounceMs": 1000, "minTicks": 1, "maxWaitMs": 60000 },
          "mid_cap": { "debounceMs": 8000, "minTicks": 5, "maxWaitMs": 60000 }
        }
      },
      "description": "T265 下跌止损腿 A·趋势确认（2026-11-30 用户裁定：「下跌止损卖出：基于下跌检测，检测下跌趋势形成，一旦形成全部卖出；（去抖改为2500ms，冷却时间 10 秒）」+「fallLegSec >= 15 AND fallLegDepthPct >= 15 可以作为第一个（12% 有点小，改成 15% 吧）」）：买入后有效下跌腿已持续 ≥15s ∧ 买入后新增跌幅 ≥15% → 全清。适用全部持仓（原 T257 trendLostSell 腿限 steady 类型且要求「浮亏或低位」——两限制随体系重整撤销；原腿 v67~v76 立即卖、v77 确认窗 3500ms·5tick·120s）。两键 = zigzag（TREND_SWING_PCT=5）下跌趋势认知（T245 上涨趋势认知的镜像）；条件含 fallLegSec → T257 签名豁免（famous/聪明钱门不拦，用户裁定「这个卖出臂，不受 famous/聪明钱 买入影响」）。去抖 2500ms·≥3tick·60s（用户裁定去抖带 tick 证据门槛）；冷却 10s；priority 1 与做市破位/下跌止损 B 同级。null 语义：fall 键缺席或上涨中（fallLegDepthPct null）→ 恒 false 不触发；T257b 全腿豁免线同步抬到 15/15（factor-sell-filter DOWNTREND_CONFIRM_*）。T265 续二（2026-11-30 用户看基线实验逐票复盘后的反馈）：确认窗按卖出点位类型覆盖 sellDebounce.byType（引擎 touch 时按本信号卖出点位类型取三键，无该类型条目=基础三键）——中等市值 mid_cap 冻结 8000ms·证据 5tick·上限 60s（「卖早了，市值中等，debounce 需要久一点」）；低市值 low_cap / 地板市值 normal 冻结 1000ms·证据 1tick·上限 60s（T270 起由 3s 放宽；续二初值 3s 的依据——「卖出信号发出偏晚，已经没垫背的才卖」——基线里 normal 档票腿已触发、但成交稀疏 3tick 证据凑不齐，60s 上限强制才卖在 −22%/−28%）；其余类型基础三键 2500ms·3tick·60s 不变。门侧（卖出点位类型 policy，不进包）：中等市值强下跌线 15s·15% + 短线在涨（chg5Pct>0）/主动买占优（10s 买额>卖额）同样过滤（「卖出的时候不能是买入/或者短线上涨趋势」）；低/地板市值不设强度线=不过滤；高/超高市值 30s·20%/30%（T265 续）。T270（2026-11-30 用户看完八臂对拍后裁定采用「零证据不盲卖」）：低 / 地板市值 byType 的等待上限 3s → 60s——确认窗内零新 tick 时不再按陈旧快照强制卖（案源 U23 0xb96de1cf…7777：最低点那笔 tick 进窗、静默 5 秒后一笔 0.296B 买入拉起 +10% 时到 3s 上限，重评读的是上一笔 tick 的陈旧价，卖在坑底 +9.2%，之后两分钟 +141%），等下一笔 tick 当证据再重评；断流（再无 tick）交给断流止损腿 55s。集合窗引擎 A/B：ROI 15.16% → 16.07%（+0.92pt / +0.5965 B，变好 15 / 变差 21；收益集中在一张票 CUMROCKET +0.582 B，去掉后打平）。同案的「不在买入 / 短线上涨上卖」过滤臂（第六门 blockIfBuyTick）三种范围全负、未启用——下跌趋势里最新一笔是买入恰是止损成交价最好的时刻。详见交易台账 T270。T277（2026-12-01 用户裁定「本质上就是买入点位不能在下跌腿里，下跌必须是新一轮下跌，或者持续下跌」——案源 w1019 问·九天 0xa7d0fe…7777：信念坑抄底买点天然处于旧腿中，fire 时腿龄 4.2s/深度 20.45% 全是买入前跌出来的，持有 2.8s 腿龄凑满即平盘止损〔profit −0.003%〕、39s 后 +122%；9 票信念坑 6 票同形状、买后新增深度 ≈0）：判据键换买入后有效腿两键 fallLegSecAfterEntry/fallLegDepthPctAfterEntry（FA 评估时现算，零锁存零引擎接线）——「新一轮下跌」（腿起点在买入后）全腿算、「持续下跌」（旧腿买入后继续跌）只算买入后新增、旧腿停滞/反弹（买入后没新跌）恒不过线；持仓锚缺失 → null 不触发（与 profit 族同款降级，硬止损 −30 兜底）。第六门强度线判据与 T257b 豁免判据同批换键；腿签名 includes('fallLegSec') 子串匹配天然兼容两代条件串。详见交易台账 T277"
    },
    {
      "id": "downtrendStopB",
      "name": "下跌止损B-短腿深跌全清",
      "action": "sell",
      "priority": 1,
      "condition": "marketCap >= 6 AND fallLegSecAfterEntry >= 0 AND fallLegDepthPctAfterEntry >= 25",
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 3,
      "bypassDebounce": false,
      "sellDebounce": {
        "debounceMs": 2500,
        "minTicks": 3,
        "maxWaitMs": 60000,
        "byType": {
          "low_cap": { "debounceMs": 1000, "minTicks": 1, "maxWaitMs": 60000 },
          "mid_cap": { "debounceMs": 8000, "minTicks": 5, "maxWaitMs": 60000 }
        }
      },
      "description": "T265 下跌止损腿 B·短腿深跌（2026-11-30 用户裁定：「这里恐怕需要一个比较复杂的逻辑，可能是多个腿……例如如果下跌腿很短，但是同样幅度比较大，恐怕也是要卖的，可以慢慢丰富」；B 腿跌幅初值 25% 不看时长——用户选定）：买入后新增跌幅 ≥25% 不看（买入后）腿龄 → 全清，补 A 腿的腿龄盲区（T262 诊断 OPENX 0x2220…8888：10 秒内跌完的闪跌永远够不着 15s 线；该形状当时对拍 +0.1005B）。条件写作 fallLegSecAfterEntry >= 0 AND …：DepthPctAfterEntry 非 null 时 SecAfterEntry 必 ≥0（下跌腿内或 dir=0 整体下跌），语义 = 只看买入后新增深度；带 fallLegSec 子串是为了拿到 T257 签名豁免（famous/聪明钱门不拦），与 A 腿一致。去抖 2500ms·≥3tick·60s；冷却 10s；A 在前 B 在后（深度 ≥25% 且腿龄 ≥15s 时先评 A，两者同为全清无行为差异）。null 语义同 A。T265 续二：sellDebounce.byType 与 A 腿同表（中等市值 8000ms·5tick·60s / 低·地板市值 1000ms·1tick·上限 60s〔T270 前 3s〕），门侧强度线管辖同 A（中等市值线含腿龄 ≥15s——短腿深跌在中等市值须腿龄满 15s 才过强度线，或由 A 腿同刻接管；低/地板市值不过滤=深跌不看腿龄的原意保留）。T270（2026-11-30 用户看完八臂对拍后裁定采用「零证据不盲卖」）：低 / 地板市值 byType 的等待上限 3s → 60s——确认窗内零新 tick 时不再按陈旧快照强制卖（案源 U23 0xb96de1cf…7777：最低点那笔 tick 进窗、静默 5 秒后一笔 0.296B 买入拉起 +10% 时到 3s 上限，重评读的是上一笔 tick 的陈旧价，卖在坑底 +9.2%，之后两分钟 +141%），等下一笔 tick 当证据再重评；断流（再无 tick）交给断流止损腿 55s。集合窗引擎 A/B：ROI 15.16% → 16.07%（+0.92pt / +0.5965 B，变好 15 / 变差 21；收益集中在一张票 CUMROCKET +0.582 B，去掉后打平）。同案的「不在买入 / 短线上涨上卖」过滤臂（第六门 blockIfBuyTick）三种范围全负、未启用——下跌趋势里最新一笔是买入恰是止损成交价最好的时刻。详见交易台账 T270。T277（2026-12-01 用户裁定「本质上就是买入点位不能在下跌腿里，下跌必须是新一轮下跌，或者持续下跌」，案源与联动同 A 腿）：判据键换买入后有效腿两键 fallLegSecAfterEntry/fallLegDepthPctAfterEntry——「短腿深跌」语义收敛为「买入后新增跌幅 ≥25%」：旧腿停滞/反弹（买入后没新跌）恒不过线，旧腿买入后继续急跌照常触发；持仓锚缺失 → null 不触发（硬止损 −30 兜底）。详见交易台账 T277"
    },
    {
      "id": "hardStopLoss",
      "name": "硬止损-浮亏30%全清(兜底)",
      "cards": "all",
      "priority": 2,
      "condition": "profitPercent <= -30 AND ((boughtByPointType != 'market_maker_rhythm_pit' AND boughtByPointType != 'market_maker_regular_pit' AND boughtByPointType != 'mm_early_confirm' AND boughtByPointType != 'market_maker_late_pit') OR boughtByPointType IS NULL)",
      "cooldownSec": null,
      "description": "止损臂-30（T259 自主研究 2026-11-29：-40→-30——持仓期最大浮亏扫描〔wss_price_ticks 重建 378 票〕dd[-40,-30) 桶 22 票 21 终亏 −0.654/仅 1 收复 +0.063，-30 截断正期望；-25 太浅〔误杀面含 +0.627 大收复〕；历史：2026-11-04 用户指令 P0(-50)/P2(-35) 合并为单一 -40）：fire 时刻成本锚起算浮亏达 30% 全清；profitPercent null（无锚）→ 恒 false fail-closed 同 P0 口径；maxExecutions 刻意不设（卖出失败每轮重试直到清仓）；minTicks 8 继承原 -35 主止损确认门；断流冻结票归 stall 断流卖腿（T233 腿化，55s）管。T265（2026-11-30 卖出体系重整）：保留作最后兜底（用户裁定「保留硬止损 −30 作兜底」）——下跌止损 A/B 排在它之前（3 tick 证据门比 8 tick 更快），它是价格下限的最后一道〔T313 2026-12-10 做市两版并存：做市买入类型由一个扩为两个（强势做市币 / 普通做市币）——排除条件同步认两个类型，非做市仓位行为不变",
      "sellDebounce": {
        "debounceMs": 3500,
        "minTicks": 8,
        "maxWaitMs": 120000
      },
      "bypassDebounce": false
    },
    {
      "id": "graduationTakeProfit1",
      "name": "毕业止盈①-进度90%卖半",
      "cards": 2,
      "priority": 3,
      "condition": "graduationProgress >= 0.9",
      "cooldownSec": null,
      "description": "毕业臂①（拱形v2 保留腿）：可靠价市值达毕业锚 90% 卖半（起步 0.9 留尘价余量）；迁移自 6f92e2f9 P3 原文，去 cycle==3 全周期可见（2026-10-06 裁定：17 腿唯 P3/P8 保留）；高价发行票 grad 超界（躺赢案 38.9）恒真触发秒卖——卖后 -49%~-74% 实证歪打正着（T265 卖出体系重整：毕业止盈两臂不需要改动）",
      "maxExecutions": 1,
      "sellDebounce": {
        "debounceMs": 3500,
        "minTicks": 5,
        "maxWaitMs": 120000
      },
      "bypassDebounce": false
    },
    {
      "id": "spikeUpTrim",
      "name": "尖刺上涨-冲高落袋1卡",
      "action": "sell",
      "priority": 5,
      "condition": "chg5Pct >= 30 AND profitPercent >= 20",
      "cards": 1,
      "maxExecutions": null,
      "cooldownSec": 60,
      "bypassDebounce": false,
      "sellDebounce": {
        "debounceMs": 1500,
        "minTicks": 3,
        "maxWaitMs": 60000
      },
      "description": "T265 尖刺上涨腿（2026-11-30 用户裁定特殊情况处理：「尖刺上涨，检测价格出现超短时间大幅度拉升，卖出1卡，去抖改为 1500ms，冷却 60 秒」；判据初值 = 滚动 5 秒涨幅 chg5Pct >= 30 ∧ 浮盈 profitPercent >= 20——浮盈门槛为用户裁定「要求浮盈 ≥20%」：买入时正值拉升的票不得入场即被卖 1 卡）：冲高落袋 1 张卡；maxExecutions 刻意不设（待调初值——60s 冷却下至多 4 次尖刺清仓）；去抖 1500ms·≥3tick·60s；冷却 60s；priority 5 排毕业①之后、收益100%止盈之前。条件不含 fallLegSec（不继承 T257 签名豁免，卖出过滤门照常管）；null 语义：chg5Pct/profitPercent 缺席 → 恒 false"
    },
    {
      "id": "profitTakeProfit100",
      "name": "收益100%止盈-回踩落袋1卡",
      "action": "sell",
      "priority": 7,
      "condition": "profitPercent > 100 AND fallLegDepthPct >= 5",
      "cards": 1,
      "maxExecutions": 2,
      "cooldownSec": 60,
      "bypassDebounce": false,
      "sellDebounce": {
        "debounceMs": 1500,
        "minTicks": 3,
        "maxWaitMs": 60000
      },
      "description": "T265 收益100%止盈腿（2026-11-30 用户裁定：「收益 100% 止盈1卡，将 chg5Pct < 0 AND chg30Pct < 0 替换为下跌臂检测，检测到小幅度的下跌即可，去抖改为 1500ms，冷却时间改为1分钟；（这一臂止盈，主要为了让利润持续但是又不能下跌太多）」；「小幅度下跌」初值 = 出现确认下跌腿 fallLegDepthPct >= 5（zigzag 确认线 = 价格从最近确认高点跌满 5%；用户选定「出现确认下跌腿即可」））：浮盈 >100% 且出现确认下跌腿 → 卖 1 张卡；最多 2 次；冷却 60s（原 80s）；去抖 1500ms·≥3tick·60s。条件刻意不含 fallLegSec——不继承 T257 签名豁免，famous/聪明钱门照常管（保持原收益臂的门控行为）。null 语义：fallLegDepthPct 上涨中为 null → 恒 false。历史：2026-10-14 用户指令「持有收益超过 100% 卖出一个卡」→ 2026-11-24 加 chg5∧chg30 双负动量门 → T265 改下跌臂检测"
    },
    {
      "id": "downtrendStopF",
      "name": "下跌止损F-短腿快确认全清",
      "action": "sell",
      "priority": 1,
      "condition": "marketCap >= 6 AND fallLegSecAfterEntry >= 5 AND fallLegDepthPctAfterEntry >= 15 AND anchorTickIsBuy == 0",
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 3,
      "bypassDebounce": false,
      "sellDebounce": {
        "debounceMs": 1000,
        "minTicks": 1,
        "maxWaitMs": 60000
      },
      "description": "T265 续二 下跌止损腿 F·短腿快确认（2026-11-30 用户看基线实验 0e30e845 逐票复盘后的反馈：「我觉得对于低市值代币，下跌腿可能 15 秒有点长」；「卖出信号发出偏晚，已经没垫背的才卖」——BOOMPIPI 0x3636…7777 / 김마니 0xaea8…7777 两张地板市值票：A 腿触发后 3tick 证据在成交稀疏票上凑不齐、60s 上限强制才卖在 −22%/−28%）：买入后有效下跌腿已持续 ≥5s ∧ 买入后新增跌幅 ≥15% → 全清——**与 A 腿同深度、只把腿龄 15s 缩到 5s**（用户原话说的是「15 秒有点长」=腿龄。首版把深度也降到 10%，引擎 A/B 否证：集合窗对「无 F」−0.31pt / −0.245 B〔变差 26 票 −1.55 B——10~15% 的浅回调里把后来的赢家提前卖了：TEMIR +0.376 → +0.093、不对劲 +0.202 → −0.028〕；改回 15% 后 +0.36pt / +0.284 B〔变好 30 票 +0.552 B / 变差 5 票 −0.268 B / 不变 355〕，修正臂对基线合计 +0.79pt）。去抖 1000ms·≥1tick·上限 3s（快窗——证据门卡的是 tick 数非冻结时间，T263 对拍结论）；冷却 10s。**追加在卖腿数组末尾**（T265 续二）：priority 1，同优先级内评估序=做市破位 → 下跌止损 A → B → F（引擎同优先级按数组序取首条成立腿）——A/B 成立时先评 A/B，F 只在 A/B 都不成立时顶上；排在 A/B 之前会让 F 在中等及以上市值被强下跌门每 10 秒拦一次、把 A 的确认窗清零（被拦=票级清 pending）。既有 9 腿位置 id 不变（v≤v78 实验信号页不漂移），本腿位置 id=sell_9_1。管辖=卖出过滤门「强下跌趋势」（类型 policy，不进包）：中等市值（强度线 15s·15%）与高/超高市值（30s·20%/30%）下本腿须够强才放行（腿龄不够=过滤，被拦=按腿冷却 10s，不挡 A/B）；低/地板市值不设强度线=放行（同深度早 10 秒确认）。条件含 fallLegSec → T257 签名豁免与 A/B 一致；null 语义同 A。T270（2026-11-30 用户裁定采用「零证据不盲卖」）：本腿基础三键的等待上限 3s → 60s（全类型；冻结 1000ms·证据 1tick 不变）——确认窗内零新 tick 时不再按陈旧快照强制卖（案源 U23 0xb96de1cf…7777 正是本腿在最低点 tick 上首次成立、静默 5 秒后到 3s 上限盲卖在坑底），等下一笔 tick 当证据再重评；断流交给断流止损腿 55s。集合窗引擎 A/B（与 A/B 腿 byType 同改）：ROI 15.16% → 16.07%（+0.92pt / +0.5965 B，变好 15 / 变差 21；收益集中在一张票，去掉后打平）。详见交易台账 T270。T277（2026-12-01 用户裁定「本质上就是买入点位不能在下跌腿里，下跌必须是新一轮下跌，或者持续下跌」，案源与联动同 A 腿）：判据键换买入后有效腿两键——本腿正是问·九天案的触发腿（买入点在旧腿里、持有时长=腿龄缺口，买完即触发）；换键后旧腿停滞/反弹（买入后没新跌）恒不过线，「短腿快确认」只对买入后的新下跌生效。详见交易台账 T277。T309（2026-12-06 用户看虚拟实验 560d4528 票 ORANGE 0xb42bbd58…7777 卖出复盘后裁定「不能卖出在买入行为上」）：条件末尾加 `anchorTickIsBuy == 0`（确认窗中途来买单 → 条件翻假 → pending 当场清掉、下一笔成立的卖单 tick 重新起算，无冷却——与做市币止损腿 mmStopLoss 同款先例，T299 续六 S1′）；89 票小集合九臂引擎对拍：只加子句 +0.1428 B（6 好 2 差）≈零代价；**加长窗口否证**（净收益全部来自下雨了一张 +1.2021 B 强度线边界效应、ORANGE 所在低市值组 11~14 张更差）→ 窗口维持 1000ms。详见交易台账 T309"
    },
    {
      "id": "weakZhuangTime60",
      "name": "状态检测-持仓1分钟",
      "action": "sell",
      "priority": 2,
      "condition": "realHoldDuration >= 60",
      "sellKind": "detection",
      "passGate": "weak_zhuang",
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 3600,
      "bypassDebounce": false,
      "sellDebounce": {
        "debounceMs": 1500,
        "minTicks": 3,
        "maxWaitMs": 60000
      },
      "description": "T268 检测腿 ① + T29X 改检测腿（2026-11-30 用户裁定「增加 上涨50%/持仓1/3/5分钟 的卖出触发信号」；2026-12-03 用户裁定卖出信号二分类——condition 去掉 entryWeakZhuangShape 前缀、改 sellKind=detection + passGate=weak_zhuang；同日用户裁定「各只检测一次（或冷却 1 小时），每个代币一般最多四次主动检测」——cooldownSec 60 → 3600）：持仓满 60s → 触发「检测」评估（全清）。触发是触发、检测是检测：管辖=卖出通过门「弱庄币且未变热」（weak_zhuang，kind='pass'）——FA latch entryWeakZhuangShape==1 ∧ 触发时刻近 30s 成交 <0.19B（未热）→ 通过卖出；未检出/变热 → 拦截留痕持有。四个时间触发点（60/180/300/profit50）各只检测一次、被拦=冷却 1 小时不反复重试（留痕最多四次）。priority 2。null 语义：entryWeakZhuangShape null（未锁存/手工买/重启恢复）→ 通过门不过、留痕持有（fail-closed 宁不评估不误卖）。去抖=默认确认窗 1500ms·3tick·60s"
    },
    {
      "id": "weakZhuangTime180",
      "name": "状态检测-持仓3分钟",
      "action": "sell",
      "priority": 2,
      "condition": "realHoldDuration >= 180",
      "sellKind": "detection",
      "passGate": "weak_zhuang",
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 3600,
      "bypassDebounce": false,
      "sellDebounce": {
        "debounceMs": 1500,
        "minTicks": 3,
        "maxWaitMs": 60000
      },
      "description": "T268 检测腿 ② + T29X 改检测腿（2026-11-30 用户裁定「持仓3分钟」评估点）：判据/门控/冷却/去抖与持仓 1 分钟腿同款（详见 weakZhuangTime60）。3min 时点独立评估：1min 被 hold 的票在此重新看形态——形态又冷（通过门过）则放行卖出；仍热继续 hold。与 ① 腿并存时同 priority 数组序评估（① 在前）"
    },
    {
      "id": "weakZhuangTime300",
      "name": "状态检测-持仓5分钟",
      "action": "sell",
      "priority": 2,
      "condition": "realHoldDuration >= 300",
      "sellKind": "detection",
      "passGate": "weak_zhuang",
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 3600,
      "bypassDebounce": false,
      "sellDebounce": {
        "debounceMs": 1500,
        "minTicks": 3,
        "maxWaitMs": 60000
      },
      "description": "T268 检测腿 ③ + T29X 改检测腿（2026-11-30 用户裁定「持仓5分钟」评估点；「hold 只到某时点，之后交给常规卖腿」）：判据/门控/冷却/去抖与持仓 1 分钟腿同款（详见 weakZhuangTime60）。5min 是最后一个时间评估点——四个检测点（60/180/300/profit50）各只检测一次、冷却 1 小时不反复重试，此后仍热的票交给常规卖腿体系自然接管"
    },
    {
      "id": "weakZhuangProfit50",
      "name": "状态检测-上涨50%",
      "action": "sell",
      "priority": 2,
      "condition": "profitPercent >= 50",
      "sellKind": "detection",
      "passGate": "weak_zhuang",
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 3600,
      "bypassDebounce": false,
      "sellDebounce": {
        "debounceMs": 1500,
        "minTicks": 3,
        "maxWaitMs": 60000
      },
      "description": "T268 检测腿 ④ + T29X 改检测腿（2026-11-30 用户裁定「上涨50%」评估点）：浮盈达 +50% → 触发「检测」评估（全清）。判据/门控/冷却/去抖与持仓 1 分钟腿同款（详见 weakZhuangTime60）——浮盈 +50% 时若弱庄且未热（通过门过）→ 卖出落袋；弱庄变热（有人接力）→ hold 拿住（如 0x9cfb +697%）；非弱庄 → 留痕持有。profitPercent null（无锚）→ 恒 false fail-closed"
    },
    {
      "id": "downtrendStopAFloor",
      "name": "下跌止损A地板-趋势确认全清",
      "action": "sell",
      "priority": 1,
      "condition": "(marketCap < 6 OR marketCap IS NULL) AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15",
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 3,
      "bypassDebounce": false,
      "sellDebounce": {
        "debounceMs": 8000,
        "minTicks": 5,
        "maxWaitMs": 60000
      },
      "description": "T278 下跌止损腿 A·地板市值慢窗臂（2026-12-01 用户看 v84 臂 KASUMI 0x13029196…7777 信号页后裁定「地板市值的止损卖出不需要着急了，debounce 可以加一些（都跌到这里了，适当多等一小会儿几乎不会亏，但是可能价格弹回去）。具体修改我觉得可以把触发层的下跌卖出臂，通过市值拆分成两个下跌卖出臂，地板市值 debounce 多一些，至少这个 case 救回来」）：地板市值（marketCap < 6 BNB 或市值不可得——与卖出点位类型 normal 档同口径）的买入后有效下跌腿确认臂。判据与 A 腿同线（AfterEntry 15s·15%），确认窗换慢窗 8000ms·≥5tick·60s（与中等市值慢窗同档——已深亏的票多等几乎不亏、可能弹回；KASUMI 案 v83/v84 在 −12.4%@25s 被快窗 1s·1tick 斩出）。与非地板臂互斥完备：A 腿条件加 marketCap >= 6（T278 起地板票不进 A/B/F，本臂+A地板B 臂接管）；条件含 fallLegSec 子串 → T257 签名豁免与 A 一致；第六门 normal 档无强度线 → 本臂不被强下跌门拦（低/地板不设线原意保留）。**追加在卖腿数组末位**（弱庄四腿之后）——既有全部位置 id 零漂移；与非地板臂条件互斥，同优先级评估序无歧义。null 语义同 A（锚缺失 → AfterEntry null 不触发，硬止损 −30 兜底）。详见交易台账 T278"
    },
    {
      "id": "downtrendStopBFloor",
      "name": "下跌止损B地板-短腿深跌全清",
      "action": "sell",
      "priority": 1,
      "condition": "(marketCap < 6 OR marketCap IS NULL) AND fallLegSecAfterEntry >= 0 AND fallLegDepthPctAfterEntry >= 25",
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 3,
      "bypassDebounce": false,
      "sellDebounce": {
        "debounceMs": 8000,
        "minTicks": 5,
        "maxWaitMs": 60000
      },
      "description": "T278 下跌止损腿 B·地板市值慢窗臂（同 A 地板臂裁定，2026-12-01）：地板市值的买入后新增深跌 ≥25% 臂——判据与 B 腿同线，确认窗换慢窗 8000ms·≥5tick·60s。B 腿加 marketCap >= 6 后地板票归本臂；条件含 fallLegSec 子串 → T257 签名豁免。A 地板臂在前 B 地板臂在后（深度 ≥25% 且腿龄 ≥15s 先评 A，两者同为全清无行为差异）。**追加在卖腿数组末位**——既有位置 id 零漂移。详见交易台账 T278"
    },
    {
      "id": "bundlePumpExit",
      "name": "捆绑拉盘-作弊离场全清",
      "action": "sell",
      "priority": 2,
      "condition": "entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30 AND anchorTickIsBuy == 0 AND actTotalBnb15s < 1.9 AND (marketCap < 27 OR marketCap IS NULL)",
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 10,
      "bypassDebounce": true,
      "description": "T280g 捆绑拉盘作弊离场腿（2026-12-01 用户裁定 0x8ea194 案「买入后有非常明显的作弊行为，两次连续大数量捆绑买入（应该立即卖出），可以增加一个卖腿」——案源形状：买入后 12s/14s 两个 block 各 9 钱包捆绑买入 0.991B/0.495B、两秒内拉价 +31%；现有机制全漏检〔T147 等额簇检测要求同块等额——异额两簇=null〕，尖刺 +30.6% 与断流 +48.2% 两次被卖出过滤门拦、最后 −2.6% 才离场）：入场后出现 ≥2 个捆绑拉盘簇且相邻两簇间隔 ≤30 秒 → 立即全清（bypassDebounce）。FA 键 entryBundleBuyClusters（同块聚合器 flush 单调计数；首买锚 _bundleCountingSince 之前的簇不计）+ entryBundlePairGapSec（相邻两簇首笔时刻的最小间距，秒；不足两簇=null → 裸比较恒 false 不触发）。T315 续六（2026-12-09 用户裁定「那就改为 最新一笔是卖出才离场，这个策略是在 famous 阻挡卖出的前提下搞的，也未必准…不需要探究太多了」；主包 v108 → v109）：回到两簇，加子句 anchorTickIsBuy == 0——最新一笔 tick 是卖出才离场（拉盘后出现回落才认；T309 下跌止损F「不卖在买入 tick 上」同款因子）。依据 = 三臂引擎对拍（新臂全豁免 + famous 卖出冻结关；参照原腿 +12.1938 / +4.8760 / +0.9157 B）：本臂 +12.8284 / +5.2900 / +1.6422 B（Δ +0.63 / +0.41 / +0.73，合计 +1.78 B，三窗皆正）＞ ≥3 簇臂（v108，Δ +0.67 / −0.56 / +0.76，合计 +0.87 B）＞ 原腿；「该腿不触发」+2.97 / −1.78 / +2.25 B。背景：T315 前期流动性充裕新臂上线后本腿只在新臂持仓上触发（基线臂 0 次），冻结关口径 98 笔成交里卖后币价继续创新高 63 笔——触发时最新一笔是买单 / 5 秒在涨的占七成。⚠v108（≥3 簇）只存在了一天即被本版取代（当时用户只看到金狗窗首臂结果就裁定；原案源 0x8ea194「两簇 9 钱包、间隔 2s、之后出现卖出 tick」形状在本版重新触发）。T288（2026-12-02 用户裁定「这两个捆绑块，需要间隔很近，并且捆绑钱包数量再大一些」——铁匠 0x39ed13cc…7777 案：8/9 钱包两簇间隔 213s 被卖在 +129%、之后又涨一倍多）：① 加间距线 ≤30 秒（线在本腿条件里，改线=改包）② 簇的钱包数下限做成 FA 参数 factorParams.bundlePumpMinWallets（簇合计线 BUNDLE_PUMP_MIN_TOTAL_BNB=0.2 不变）——⚠取值待用户裁定：22 票小集合（这条腿实际卖掉的票）七臂引擎对拍，间距 30s 下钱包数线 5 / 6 / 7 / 8 = 净额 +6.9170 / +6.1831 / +5.7232 / +5.7232 B（首版 +6.4013 B），抬得越高越差，缺省暂维持 5。**追加在卖腿数组末位**——既有位置 id 零漂移。null/0 语义=无簇不触发 fail-closed；硬止损 −30 与断流腿照旧兜底。T288 续（2026-12-07 用户裁定「豁免超高市值」）：条件加 `AND (marketCap < 27 OR marketCap IS NULL)`——超高市值（marketCap >= 27 = SPT2 ultra_cap 线、基本确认金狗）不触发本腿：到这一步的票捆绑簇更可能是鲸鱼正常扫货而非作弊，全清会卖飞已确认金狗；市值不可得（marketCap=0 或 null）照触发 fail-open——作弊形状宁抓不纵。；T338（2026-12-16 用户看 0xe2e4…7777 信号页「高热票容易卖飞，建议提高一下卖出条件」→ 三臂三窗引擎 A/B 后裁定「那就落 hot15 吧」，主包 v132 → v133）：条件加 `AND actTotalBnb15s < 1.9`——近 15 秒成交额 ≥1.9 BNB 的热票不触发本腿（留仓交给其它卖腿）。三臂对拍 vs 现行 v132 基线（t336-arm-w48-1/2/3，PT183/FP94，三窗合计 313 票 / 48.56% / +13.6123B / ROI 19.01%）：c3 簇数 ≥3 Δ净 −0.0428 B / ROI −0.06pt；hot15 Δ净 +0.2523 B / ROI +0.35pt / Δ胜率 −0.32pt（逐窗 +0.2126 / −0.0058 / +0.0455 B，变好 4 票含羊高 +0.3708 B、变差 4 票）；off 不触发 Δ净 −0.0150 B（本腿整体净贡献≈0）。详见交易台账 T338"
    },
    {
      "id": "mmStopLoss",
      "name": "做市币止损-亏损全清",
      "action": "sell",
      "priority": 1,
      "condition": "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit') AND profitPercent <= -25 AND anchorTickIsBuy == 0",
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 10,
      "bypassDebounce": false,
      "sellDebounce": {
        "debounceMs": 2500,
        "minTicks": 3,
        "maxWaitMs": 60000
      },
      "description": "T299 续 做市币止损腿（2026-12-04 用户裁定「做市币冲内盘不会长久持平，亏过一定幅度就该止损」+「亏损比例 ≤-25 + 确认窗，本策略不完全针对这一批数据」+「条件满足全清」）：boughtByPointType=本仓买入点类型（=market_maker_rhythm_pit，FA 写一次键）∧ 亏损比例 ≥25% → 全清。浅亏/洗盘 <25% 不卖（出内盘前常有回撤）；亏过 25% 大概率做市者已跑。确认窗 2500ms·≥3tick·上限 60s（适当 debounce 防瞬时砸破 25% 又拉回的误伤——用户「误伤代价偏大、稍微保收益」）；冷却 10s。卖出点类型 market_maker_loss（判据同款 mm∧pp≤-25）跳过 famous/聪明钱/机器三门在场门（做市币止损不因大户在场被拦）。追加卖腿数组末位（位置 id sell_17_1）。null 语义：boughtByPointType 非做市 / profitPercent null → 恒 false 不触发 fail-closed〔T313 2026-12-10 做市两版并存：做市买入类型由一个扩为两个（强势做市币 / 普通做市币）——本腿对两个类型的仓位都生效"
    },
    {
      "id": "mmBreakdownExit",
      "name": "做市币破位-失活浮亏全清",
      "action": "sell",
      "priority": 1,
      "condition": "(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit') AND profitPercent <= -10 AND (actTotalBnb < 1.4 OR (tradesPerSecSinceLaunch < 1.5 AND blockGapLe1Pct16 < 80))",
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 10,
      "bypassDebounce": true,
      "description": "【T342 做市币破位即卖】做市币买入的仓位（boughtByPointType ∈ 做市三类型）∧ 浮亏 ≥10% ∧（近 10 秒成交额 actTotalBnb < 1.4〔跌破做市币最小入场活跃度口径〕或 做市速率+每块有交易节奏同时失效〔tradesPerSecSinceLaunch < 1.5 ∧ blockGapLe1Pct16 < 80〕）→ 立即全清。纯活跃度/节奏崩跌在赢家回调期也会出现（静默后 regain），故须叠加浮亏条件；四窗引擎 A/B Δ净 +0.4164 B / ΔROI +0.60pt / 4 窗全正（逐窗 +0.1571 / +0.1392 / +0.1117 / +0.0084 B；案源 TESLA 0x48e4cfd9…7777 由 −35.7% 提前至 −22.9% 离场）。"
    }
  ],
  "modules": {
    "factorCheck": "v1",
    "cheatCheck": "v2",
    "actFrontGate": "v2",
    "buyPointCheck": "v2",
    "pointType": "v1"
  }
};

// T360 落定（落定续二补低两档 10~15 −35% / <10 −45% 与门层分档豁免）：高点回撤锁利卖腿 profitLockExit 追加卖腿数组末位（index 18 → 位置 id sell_18_0；不改既有位置 id）
PACK_DEFINITION.sellLegs.push(JSON.parse(JSON.stringify(PROFIT_LOCK_SELL_LEG)));
// T367 早买前提失效因子卖腿 premiseFailExit 追加卖腿数组末位（index 19 → 位置 id sell_19_0；不改既有位置 id）
PACK_DEFINITION.sellLegs.push(JSON.parse(JSON.stringify(PREMISE_FAIL_EXIT_SELL_LEG)));

async function main() {
  const { validatePack } = require('../src/web/services/StrategyLibraryService');
  const check = validatePack(PACK_DEFINITION);
  if (!check.valid) {
    console.error('FATAL 包校验失败（不入库）:\n  - ' + check.errors.join('\n  - '));
    process.exit(1);
  }
  const buyN = PACK_DEFINITION.buyLegs.length, sellN = PACK_DEFINITION.sellLegs.length;
  const mods = Object.entries(PACK_DEFINITION.modules).map(([k, v]) => k + ':' + v).join(' ');
  console.log('条目: ' + ENTRY_NAME);
  console.log('内容: 买 ' + buyN + ' 腿 / 卖 ' + sellN + ' 腿 | 断流卖出=stall 卖腿（' +
    (PACK_DEFINITION.sellLegs.some((l) => (l.condition || '').includes('idleSecSinceLastSubstantialTick')) ? '在包' : '不在包') + '）'
    + ' | burstCooldown=' + (PACK_DEFINITION.burstCooldown ? JSON.stringify(PACK_DEFINITION.burstCooldown) : '(关——2026-11-22 金狗伤害临时关闭)') + ' | modules=' + mods);
  for (const [i, l] of PACK_DEFINITION.buyLegs.entries()) {
    console.log('  📈 P' + (l.priority ?? '-') + (l.pointType ? '→' + l.pointType : '') + ' cards=' + (l.cards ?? '-') + ' mt=' + ((l.signalGate && l.signalGate.maxTriggers) ?? '-') + ': ' + (l.condition || '').slice(0, 72));
  }
  // T263：卖腿去抖逐腿打齐（每条卖腿必有显式配置——部署核对锚；不合规 validatePack 已拦）
  const { normalizeSellLegDebounce } = require('../src/strategies/StrategyEngine');
  const sdText = (l) => {
    const n = normalizeSellLegDebounce(l);
    if (n.error) return '⚠去抖未合规';
    return n.bypass ? '去抖=立即卖'
      : `去抖=冻结${n.params.debounceMs}ms/证据${n.params.minTicks}tick/上限${Math.round(n.params.maxWaitMs / 1000)}s`
        + (n.byType ? ' 按类型覆盖[' + Object.entries(n.byType).map(([k, v]) => `${k}:${v.debounceMs}ms·${v.minTicks}tick·${Math.round(v.maxWaitMs / 1000)}s`).join(' / ') + ']' : '');
  };
  for (const [i, l] of PACK_DEFINITION.sellLegs.entries()) {
    console.log('  📉 [' + i + '] P' + (l.priority ?? '-') + (l.id ? '(' + l.id + ')' : '') + ' cards=' + (l.cards ?? '-')
      + ' ' + sdText(l) + ': ' + (l.condition || '').slice(0, 56));
  }

  if (!process.argv.includes('--commit')) {
    console.log('\n[dry] 校验通过，未写库（--commit 在 182 执行写入）');
    return;
  }
  const { StrategyLibraryService } = require('../src/web/services/StrategyLibraryService');
  const svc = new StrategyLibraryService();
  const norm = (o) => JSON.stringify(sortKeys(o));
  function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
      return out;
    }
    return v;
  }
  const existing = await svc.list();
  const cur = existing.find((x) => x.name === ENTRY_NAME);
  if (!cur) {
    const row = await svc.create({ name: ENTRY_NAME, description: ENTRY_DESC, definition: PACK_DEFINITION });
    console.log('\n✅ 已创建: ' + ENTRY_NAME + ' v' + row.version + '（id=' + row.id + '）');
    return;
  }
  const full = await svc.getById(cur.id);
  if (norm(full.definition) === norm(PACK_DEFINITION)) {
    console.log('\nSKIP: ' + ENTRY_NAME + ' v' + full.version + ' definition 无变化');
    return;
  }
  const row = await svc.update(cur.id, {
    name: ENTRY_NAME,
    description: ENTRY_DESC,
    definition: PACK_DEFINITION,
    expectedVersion: full.version,
  });
  console.log('\n✅ 已更新: ' + ENTRY_NAME + ' v' + full.version + ' → v' + row.version + '（引用实验重启生效）');
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
}
module.exports = { ENTRY_NAME, PACK_DEFINITION };
