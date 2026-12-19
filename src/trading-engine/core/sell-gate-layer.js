/**
 * 卖出过滤门层·决策核 + 引擎入口（SG1，2026-11-29 用户裁定卖信号链路三层归位）
 *
 * 卖信号链路三层（与买侧 T253 三层模型同构）：
 *   ① 卖出触发层——卖腿 condition（FA 因子表达式）决定是否触发（策略包）；
 *   ② 判断层——用同一份卖出评估时刻因子表归类「卖出点位类型」（sell-point-type-router），
 *      其 policy 即本信号的门激活集；
 *   ③ 卖出过滤门层——**每个卖信号恒算全部门**（famous 在场 / 聪明钱在场 /
 *      机器回调吸筹 / 低位回涨），门行三元组 hit / activated / blocked；未激活的门算了只展示
 *      不拦；结论 = 链序首个「激活 ∧ 命中」的门。
 *
 * 本模块零 DB 零网络、禁 Date.now。门的判据是 factor-sell-filter.js
 * `judgeFactorSellFilter` 的逐条转录，判据本身自 T260 起未改（test/_test_sell_gate_layer.cjs
 * B 段：测试侧按旧管辖规则注入 policy，与旧链 201,600+400,000 帧逐位对拍）；旧模块一行不改，
 * 留作对拍基线并继续提供配置归一化与拦截行 info 形状。
 *
 * 门激活集随卖出点位类型版本走：
 *   - SPT1（T260）：类型按浮盈 / 现价较发行价四类，默认激活表下整体决策与旧链逐位等价；
 *   - SPT2（T261，2026-11-29 用户裁定）：类型按**市值区间**五档（FA marketCap，BNB）——
 *     超高(≥27) / 高(≥13.4)：famous+聪明钱+机器在场门拦；中等(≥8.1)：只被 famous 在场拦；
 *     低(≥6) / 地板(兜底)：不被在场门拦；低位回涨门五档全激活。
 *     这是行为变更（非重构），以引擎 A/B 验收。
 *
 * 激活判定：
 *   activated(门) = 类型 policy 激活 ∧ 实验级开关 ∧ 触发腿特例
 *   blocked(门)   = hit ∧ activated        不变式：pass === !rows.some(blocked)
 *
 * 判据里原样保留的两类规则（T260 纯重构裁定，SPT2 未动）：
 *   - 信号态豁免：做市亏损形态失去（T246）、下跌趋势确认 ∧ 亏损（T257b）→ famous/聪明钱不拦；
 *     famous 低价建仓止盈（T219）→ famous 不拦。
 *   - 触发腿特例（按触发腿 condition 签名识别，写在门里、不进策略包）：
 *       · 下跌趋势确认腿不被 famous/聪明钱门拦（T257）；
 *       · 断流腿不被低位回涨门拦（T233——断流期价格键冻结，不豁免会永久拦）。
 *     后两条本质是「分类依赖触发腿」，与按因子归类不同构，所以留在门内；将来是否改成独立
 *     类型另案。
 *
 * 第六门「强下跌趋势」（SG2，T265 续 2026-11-30 用户裁定「给高市值增加一个『强下跌趋势』的
 * 因子门，如果这个门检测到下跌趋势不够，那么就把这个信号过滤掉。还是维持 信号触发是触发，
 * 过滤是过滤的原则」）：
 *   - 管辖=触发腿是下跌止损腿（condition 引用 fallLegSec〔T277 起为 fallLegSecAfterEntry，子串兼容〕：
 *     下跌止损A 15s·15% / 下跌止损B 任意腿龄·25%）；
 *   - 判据=卖出评估时刻的买入后有效腿强度〔T277：`fallLegSecAfterEntry >= minLegSec ∧ fallLegDepthPctAfterEntry
 *     >= minDepthPct`——「买入点位不能在下跌腿里」，旧键全腿口径退役〕，
 *     强度线取自**本信号卖出点位类型的 policy.strongDowntrend**（注册表；未设=本类型不激活该门）；
 *   - 下跌趋势不够强（含因子缺失——无证据不算强）→ 过滤掉该卖信号（被拦=视同腿未触发，
 *     T265 冷却 10s 后重试；强度够了再放行——腿本身不动，触发条件与过滤判据分离）。
 *   - 恒开随类型 policy（无实验级开关——与 famous_hold 同款：是否生效、强度线多少都是类型的事）。
 *   - **T265 续二（2026-11-30 用户看基线数据后的六条反馈）**：中等市值补线 = 腿线 15s·15% +
 *     `blockIfUptrend`（「卖早了，市值中等……卖出的时候不能是买入/或者短线上涨趋势」：短线在涨 chg5Pct > 0 或
 *     最近 10s 主动买额 > 卖额 → 同样过滤）；低 / 地板市值**不设强度线**（门不激活——A/B/F 三条下跌止损腿
 *     都放行，要的是快：「对于低市值代币，下跌腿可能 15 秒有点长」「卖出信号发出偏晚，已经没垫背的才卖」；
 *     快由包侧承担：短腿快跌 F 5s·10% + A/B 的 byType 快窗 1000ms·1tick·上限 3s）。
 *
 * 第七门「低活跃度断流过滤」stall_quiet_hold（T265 续二 2026-11-30 用户裁定「增加一个低活跃度代币断流信号
 * 过滤门，如果代币在买入点位之前，活跃度就很低，那么它的断流在价格基本不降的前提下，就要宽松些。价格不降低
 * 直接过滤断流信号（或者只接纳时间更长的断流卖出，需要数据支持），价格如果降低明显，则接受断流卖出」）：
 *   - 管辖=断流止损腿（condition 引用 idleSecSinceLastSubstantialTick）∧ 买入点位前活跃度低
 *     （FA `entryActTotalBnb30s` < 类型线，缺省 0.49 BNB/30s；未锁存=null=证据不足不生效）∧ 价格基本未跌
 *     （`drawdownFromHighestSinceLastBuy` > −类型线，缺省 −3%）；
 *   - mode='filter'：命中即过滤该断流信号（价格跌了 / 别的腿触发才走）；mode='extend'：只接纳更长的断流
 *     （idle ≥ extendIdleSec 才放行）；
 *   - **缺省关闭（A/B 否证，2026-11-30 集合窗 090d2d6d：filter −1.24pt / 胜率 −8.97pt、extend −0.78pt / −7.18pt；
 *     用户举例的 FLAP人生 0x7955…7777 开门后 +0.004 → −0.043 B——「价格未跌的断流」之后多数继续下跌）**：与
 *     strongDowntrend 同为对象维度，缺席 = 不激活；启用 = 类型 policy 或实验级 config.sellPointTypes.policy 显式写
 *     参数（{mode:'filter'|'extend',…}）。未激活时原始判定照算只展示不拦（行上如实写「未启用」）；参数取
 *     STALL_QUIET_HOLD_DEFAULTS ← 类型 policy ← 实验级覆盖。
 *
 * 第八门「活跃度尚在不小亏离场」activity_hold（T265 续三 2026-11-30 用户裁定「『中等市值卖早了』，如果活跃度失去了，我认为
 * 卖了也对，但是活跃度尚在则不应该接受小亏离场」）：
 *   - 管辖=下跌止损腿（A/B/F，与强下跌趋势门同管辖）∧ 活跃度尚在（FA `actTotalBnb30s` ≥ 类型线，缺省 0.49 BNB/30s
 *     =买入侧 activity_mid 线；缺证据 null=不算尚在）∧ 小亏（`profitPercent` 在 (−maxLossPct, 0)，缺省上界 10%）→ 过滤掉
 *     该卖信号（被拦=T265 冷却 10s 后重试；活跃度失去 / 亏得更多时放行；硬止损 −30 不是下跌止损腿，照常兜底）；
 *   - 对象维度 policy.activityHold {minActBnb30s, maxLossPct}：在场=激活、缺席=不激活（**缺省关闭**，注册表五档皆未列——
 *     续三引擎 A/B 否证：只开中等市值 −0.14pt〔变好 0 / 变差 4〕、全类型 −0.43pt〔9 / 35〕；启用须显式写参数）；
 *     参数 ACTIVITY_HOLD_DEFAULTS ← 类型 policy ← 实验级 config.sellPointTypes.policy。
 *
 * 通过门「弱庄币且未变热」weak_zhuang（T29X 2026-12-03 用户裁定「卖出触发信号分为两类：主动卖出 vs 卖出状态检测」，
 * 把原第九门 weak_zhuang_heat_hold〔变热→拦住〕改为通过门〔弱庄且未变热→通过〕——T268 四腿 condition 去掉
 * `entryWeakZhuangShape == 1 AND` 前缀，改标记 `sellKind:'detection'` + `passGate:'weak_zhuang'`）：
 *   - 通过门语义（kind:'pass'）：`blocked = activated ∧ !hit`——hit=异常检出（弱庄且未热），未检出 → 拦截留痕（持有）；
 *     过滤门语义不变：`blocked = hit ∧ activated`（拒绝）。不变式 `pass === !rows.some(blocked)` 两类统一。
 *   - 判据=弱庄 domain（FA `entryWeakZhuangShape` == 1，买入成交点锁存）∧ 触发时刻近 30s 未再放量
 *     （`actTotalBnb30s` < 0.19 BNB/30s，类整数线纪律 0.2→0.19；act30 缺失 fail-open 归「未热」——与旧 SG5 一致）；
 *   - binding=检测腿（leg.sellKind==='detection'）且 leg.passGate==='weak_zhuang'；主动信号本门不参与（offBy=not_detection_signal）；
 *   - 恒开无 policy 维度、无实验级段、不随 factorSellFilter 配置关闭（检测腿的宽条件须恒过通过门，否则无条件卖出）。
 *
 * T269 两条判据内豁免（2026-11-30 用户看缺省臂实验 c1f5ccc9 逐票复盘后的两条裁定；都是「触发腿 / 下跌腿的身份事实」，
 * 写在门里、不进策略包；是否生效由类型 policy 决定——**两条注册表缺省都关闭**（2026-11-30 用户看完引擎 A/B 后裁定
 *   「都不开」：直线砸盘豁免 A/B −0.48pt；冲高落袋腿豁免 A/B +0.31pt 但变差 5 张全是毕业级大赢家被提前卖卡）：
 *   - **直线砸盘腿不被强下跌趋势门过滤**（用户「这种作弊倾向的直线砸盘，不要被强下跌趋势门过滤」；案源 牛牛 0x115f…7777：
 *     一笔 1.27B 卖单 3 秒把价格从 +62.5% 砸到 +18.2%，下跌止损 B/F/A 三次被第六门以「腿龄不够」拦下，最后 −2.4% 离场）：
 *     判据=FA `fallLegMaxDrop3sPct`（当前下跌腿内任意 3 秒窗口的最大跌幅，腿级锁存）≥ 本类型强度线里的 `dumpDropPct`
 *     （policy.strongDowntrend 可选键；未写=不豁免——五档注册表皆未写=缺省关闭：A/B −0.48pt，同样的形状在强势票上是洗盘）
 *     → 第六门不拦该下跌止损信号（强度线与 blockIfUptrend 都不再管）。
 *     豁免随腿锁存：腿内出现过直线砸盘，之后腿龄增长、确认窗（中等市值 8 秒）后重评仍豁免。
 *   - **冲高落袋腿不受在场门拦**（用户「这种快速拉升点位，要卖一张卡」；案源 Gigacz 0x6aa1…7777：+82s 尖刺上涨腿触发，
 *     被 famous_hold 以「famous 在场不卖」拦下，峰值 +128% 最后 +70.4% 离场）：判据=触发腿是冲高落袋腿（condition 引用
 *     `chg5Pct >=`——短窗上涨签名，主包=尖刺上涨「冲高落袋 1 卡」）∧ 类型 policy `spikeExempt == 'active'`
 *     （引擎 A/B +0.31pt / +0.2046 B，变好 8 / 变差 5；**缺省关闭**——五档注册表皆未列，显式写 'active' 才启用）→
 *     famous / 聪明钱 / 机器三个在场门不拦该卖信号（低位回涨门照常；腿只卖 1 卡，其余仓位仍受全部在场门保护）。
 *
 * smart_hold「大持仓基本卖完就放行」（T318，2026-12-14 用户假设「如果 famous 已经把大持仓基本都卖出了，恐怕还是
 * 跟着卖更好」→「针对 smart_hold 的 R ≤ 0.2 释放跑引擎 A/B」→ 2026-12-15 用户裁定「T318 是否设为缺省开，可以」；
 * **缺省开**——实验级 fourmemeWs.factorSellFilter.smartHold.unwoundReleasePct 缺省 20，显式写 0 才关）：
 *   - 现行状态臂只要「有 smart 仍持仓（净持仓 >0）∧ 180s 内任意买入」就拦——卖到只剩一点也算在场。
 *     T318 加一条释放：本票曾有「大持仓」smart 钱包（持仓成本峰值 ≥ factorParams.smartUnwindBigPosBnb，
 *     缺省 0.1B）且它们此刻合计净持仓 ≤ 峰值的 unwoundReleasePct%（FA smartBigPosRemainPct；null=从未有过
 *     大持仓=缺证据不释放）→ smart_hold 不拦（时间窗臂与状态臂一并让位；豁免码 smart_unwound）。
 *   - 只动 smart_hold 一行：famous_hold 不受 smart 剩余比影响（静态：famous+smart 双拦联合放行为负）。
 *   - 静态依据（PT163 五基线、去重、触发句 as-of）：仅 smart_hold 独拦 ∧ R≤0.2 = 6 条 6 票，4/6 当时卖更好，
 *     ΣΔ +0.43 B（w2 +0.14 / w3 +0.34 / w4 −0.05）；R 0.2~0.5 的 13 条 −2.00 B → 线卡在 0.2。
 *     静态只定方向，落地与否看引擎 A/B。
 *   - 引擎 A/B（代码 1070f21f，PT167 / 主包 v126，两臂只差这一个键）：w1 Δ0 / w2 +0.1660 B / w3 +0.0829 B /
 *     w4（样本外）−0.0128 B / 金狗 190 +0.1380 B〔两张票与 w2 重叠〕；四市场窗 304 票 +13.0951 → +13.3313 B
 *     （+0.2362 B / ROI 18.39% → 18.72%），胜率五窗不变，去重后 7 票变化（5 好 +0.2681 B / 2 差 −0.0320 B）。
 *
 * 实验级 policy 覆盖（T265 续二）：classifySellPointType(opts.policyById) 把实验 config.sellPointTypes.policy
 * 逐类型并入注册表 policy——门层各判据一律读**分类产物里的有效 policy**（本模块零处直接读注册表常量做判定）。
 *
 * T270 下跌止损「不卖在买入 / 超短期上涨上」（2026-11-30 用户看实验 4fba02a1 票 0xb96de1cf…7777：「下跌止损……在
 * debounce 的时候，价格已经开始回升了。给下跌止损带上一些限制吧，至少不要卖在『买入』点位/价格超短期上涨上」）：
 *   - 案源：+30% 见顶后 12 秒砸出 −16%，最低点那笔 tick 下跌止损F 首次成立进确认窗（低市值 1000ms·1tick·上限 3s）→
 *     静默 5 秒零证据 → 一笔 0.296 B 买入拉起 +10% 时到上限强制 fire，重评用的是上一笔 tick 的陈旧快照 → 按 +9.19% 全卖
 *     （信号正好落在那笔买入上），之后两分钟这票走到 +141%；
 *   - 本模块只管过滤臂：第六门加 `blockIfBuyTick`（最近一笔 tick 是买入——FA `anchorTickIsBuy == 1`——→ 过滤），并把
 *     强度线改成可选——未设强度线的类型（低 / 地板市值）也能只启用过滤臂 `{blockIfUptrend, blockIfBuyTick}`；既有
 *     `blockIfUptrend`（chg5Pct>0 或 10s 主动买>卖）判据一字不改。两条臂管的是「fire 时最新一笔就是买入 / 价格在涨」；
 *   - **注册表缺省不变**（五档皆未写 blockIfBuyTick、低 / 地板仍未列 strongDowntrend = 缺省关闭；启用与否以引擎 A/B 裁定）；
 *   - 案源的另一半——零证据到上限的强制 fire 按陈旧快照卖——不在门里：那是触发层确认窗的上限（策略包 sellDebounce.maxWaitMs，
 *     低 / 地板 A/B 与全类型 F 现行 3 秒）；门在强制 fire 时刻看到的仍是陈旧快照（最近一笔=卖、chg5<0），拦不住它。
 */
'use strict';

const Legacy = require('./factor-sell-filter');
const { STALL_SIGNATURE_FACTOR } = require('./stall-sell-leg');
const { classifySellPointType, STALL_QUIET_HOLD_DEFAULTS, ACTIVITY_HOLD_DEFAULTS } = require('../../market-analysis/sell-point-type-router');
const { isMarketMakerBuyType } = require('../../market-analysis/market-maker-types');
const { PROFIT_LOCK_HIGH_TIER_MIN_MCAP, PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC, isProfitLockExitCondition, profitLockTierBasis } = require('../../market-analysis/profit-lock-exit');
const { DIP_BOUNCE_EXIT_BUY_TYPE } = require('../../market-analysis/dip-bounce-exit');
const {
    MM_SHAPE_BROKEN_MIN_SEC, isMmShapeExemptBuyType, isMmDownsideExitLeg,
} = require('../../market-analysis/mm-shape-monitor');

/** 门层留痕形状版本（metadata.sellGateLayer.v；SG2=五门 + 强下跌趋势门，T265 续；SG3=T265 续二起
 *  加第七门「低活跃度断流过滤」；SG4=T265 续三加第八门「活跃度尚在不小亏离场」；SG5=T268 加第九门「弱庄形态变热保持」；
 *  SG6=T29X 卖出信号二分类：第九门改为通过门「弱庄币且未变热」〔过滤门=拒绝 / 通过门=通过 两类〕；
 *  SG7=删泵失衡臂门 pump_arm_hold（T113/T183/T186 整族退役，2026-12-04 用户裁定「因子门没有好效果，去掉」）：
 *  门链从 9 门 → 8 门〔weak_zhuang + famous/smart/machine/recovery/stall_quiet/strong_downtrend/activity〕） */
const SELL_GATE_LAYER_VERSION = 'SG7';
/** 门链序（primary = 链序首个 blocked 门；前七过滤门与旧链留痕序 famous>smart>machine>recovery>stall>downtrend>activity
 *  相同；通过门「weak_zhuang」排**链首**——检测信号「未检出」是首要拦因（弱庄且未热才放行卖出），须先于过滤门；
 *  主动信号下通过门不激活（offBy=not_detection_signal）零影响） */
const SELL_GATE_CHAIN = Object.freeze(['weak_zhuang', 'famous_hold', 'smart_hold', 'machine_hold', 'recovery_hold', 'stall_quiet_hold', 'strong_downtrend_hold', 'activity_hold']);

/** 门注册表：id → 名称 + 类型 policy 维度键 + 门类型（kind:'pass'=通过门 / 缺省='filter'=过滤门）。
 *  前五过滤门=实验级 fourmemeWs.factorSellFilter 段名；strong_downtrend_hold 的维度键=类型
 *  policy.strongDowntrend {minLegSec,minDepthPct}，无实验级段；通过门 weak_zhuang 无 policy 维度
 *  （恒开随检测腿 binding）——policyKey 置 null） */
const SELL_GATES = Object.freeze({
    weak_zhuang: Object.freeze({ label: '弱庄币且未变热（检测通过）', policyKey: null, kind: 'pass' }),
    famous_hold: Object.freeze({ label: 'famous 在场不卖', policyKey: 'famousHold' }),
    smart_hold: Object.freeze({ label: '聪明钱在场不卖', policyKey: 'smartHold' }),
    machine_hold: Object.freeze({ label: '机器回调吸筹不卖', policyKey: 'machineHold' }),
    recovery_hold: Object.freeze({ label: '低位回涨（买点）不卖', policyKey: 'recoveryHold' }),
    strong_downtrend_hold: Object.freeze({ label: '强下跌趋势（下跌止损信号须够强）', policyKey: 'strongDowntrend' }),
    stall_quiet_hold: Object.freeze({ label: '低活跃度断流过滤（价格未跌先不卖）', policyKey: 'stallQuietHold' }),
    activity_hold: Object.freeze({ label: '活跃度尚在不小亏离场', policyKey: 'activityHold' }),
});

/** T257 下跌趋势确认腿签名键（includes 子串匹配——T277 起腿条件换 `fallLegSecAfterEntry`，
 *  含 `fallLegSec` 子串天然命中；旧版腿条件串〔v≤v83 存量实验/重放〕亦命中，两者都算签名腿） */
const DOWNTREND_LEG_SIGNATURE_FACTOR = 'fallLegSec';
/** 通过门 id 白名单（供 loadStrategies/validateLegs 校验检测腿 passGate 引用；与 SELL_GATES 里 kind:'pass' 的门 id 一致） */
const SELL_PASS_GATE_IDS = Object.freeze(['weak_zhuang']);
/** T269 冲高落袋腿签名（condition 引用 `chg5Pct >=`——短窗上涨；主包=尖刺上涨「冲高落袋 1 卡」。
 *  `chg5Pct < 0` 一类「下跌才卖」的旧腿不匹配（正则要求 >= 比较）） */
const SPIKE_LEG_SIGNATURE_RE = /\bchg5Pct\s*>=/;
/** T360 高点回撤锁利腿签名（新包：当前市值 `marketCap` + 自峰回撤 `drawdownFromHighestSinceLastBuy`；
 *  旧包：持仓期峰市值 `mcapPeakBnb` + 自峰回撤；共用 isProfitLockExitCondition）：触发腿身份事实。
 *  **分档豁免（T360 落定续二 2026-12-17 用户裁定；T360 落定续六 2026-12-19 分档基准同步为当前市值）**：
 *   - 低两档（分档市值 < 15：10~15 −40% / <10 −45%）→ 任何过滤门都不拦（famous/smart/machine/recovery 等）；
 *   - 高三档（分档市值 >= 15：≥40 −20% / 27~40 −25% / 15~27 −30%）→ 仅币龄 `tokenAgeSec` ≤90s 时
 *     豁免 famous / 聪明钱 / 机器三在场门；币龄 >90s 后照常被 famous 等门过滤（缺证据 fail-closed 不豁免）。
 *  分档市值 = 该腿条件实际引用的分档因子：旧包 mcapPeakBnb / 新包 marketCap（profitLockTierBasis）。
 *  与 T257 下跌止损腿同款：写在门里、不进策略包 */
/** T363 续五（2026-12-17 用户裁定）：下列买入点类型的 profitLockExit 恢复 famous/smart 两在场门拦截（不再走 profit_lock 签名豁免；machine 仍按原豁免；T360 落定续二低两档 any-gate 豁免优先于本表） */
const PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES = Object.freeze(['market_maker_late_pit']);
/** T269 强下跌趋势门豁免键：policy.strongDowntrend.dumpDropPct（直线砸盘=腿内任意 3 秒窗口跌幅 ≥ 此值；未写=不豁免） */
const STRAIGHT_DUMP_POLICY_KEY = 'dumpDropPct';
/** T270 下跌止损过滤臂键（policy.strongDowntrend 内）：blockIfBuyTick=最近一笔 tick 是买入 → 过滤（未写=不启用） */
const BUY_TICK_ARM_POLICY_KEY = 'blockIfBuyTick';
/** T268 弱庄形态变热线：触发时刻近 30s 成交 ≥0.19 BNB（类整数线纪律 0.2→0.19）——热度持续=有人接力 */
const WEAK_ZHUANG_HEAT_MIN_ACT30_BNB = 0.19;
/** T257b 下跌趋势确认线（与包内下跌趋势腿同线——旧模块导出，单一来源；T265 起包内腿 =
 *  下跌止损A `fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15`〔T277 起换买入后
 *  有效腿键〕，深度线 12 → 15 两处同改；T277 判据键同步换——豁免判据「买入后确认的下跌趋势」） */
const DOWNTREND_CONFIRM_SEC = Legacy.DOWNTREND_CONFIRM_SEC;
const DOWNTREND_CONFIRM_DEPTH_PCT = Legacy.DOWNTREND_CONFIRM_DEPTH_PCT;
/** T246 做市亏损形态失去豁免线——与 factor-sell-filter.js 模块内同值常量一致（旧模块为对拍
 *  基线一行不改、该常量未导出，故此处另立同值；单测用行为探针锁两者相等：gap64=75 不豁免 /
 *  74.99 豁免，idle=55 豁免 / 54.99 不豁免）。改线两处同改。 */
const MM_LOSS_BROKEN_GAP64_PCT = 75;
const MM_LOSS_BROKEN_IDLE_SEC = 55;

/** 豁免码 → 展示文案（信号页直接取用，不另维护镜像） */
const SELL_GATE_EXEMPT_LABELS = Object.freeze({
    mm_loss_broken: '做市亏损形态失去（T246）',
    downtrend_confirmed: '下跌趋势确认且亏损（T257b）',
    famous_cheap_exit: 'famous 低价建仓止盈（T219）',
    spike_trim: '冲高落袋 1 卡腿（T269）',
    straight_dump: '直线砸盘腿（T269）',
    smart_unwound: '聪明钱大持仓已基本卖出（T318）',
    profit_lock: '高点回撤锁利腿（T360）',
    dip_bounce_exit: '波段坑位反弹回撤止盈离场腿（T387）',
    mm_shape_broken: '做市币形态连续破位（T390）',
});

/** 未激活原因码 → 展示文案 */
const SELL_GATE_OFFBY_LABELS = Object.freeze({
    policy_skip: '本类型未激活该门',
    config_off: '实验级配置关闭',
    not_detection_signal: '本信号非检测信号（通过门不参与）',
    bound_to_other_pass_gate: '本信号绑定了其它通过门',
});

/**
 * 腿条件原文读取（factor-sell-filter legConditionText 同款双形状兼容：引擎 loadStrategies
 * 腿对象 condition=AST 对象，原文在 conditionText；字符串腿〔手构/重放〕读 condition）。
 */
function legConditionText(leg) {
    if (leg == null) return null;
    if (typeof leg.condition === 'string') return leg.condition;
    if (typeof leg.conditionText === 'string') return leg.conditionText;
    return null;
}

/**
 * 卖出点位类型 policy → 门激活集。policy 维度=实验级配置段名；值 'skip'=本类型不激活该门，
 * 未列出的维度 = 激活（SELL_POLICY_VALUE_DOMAIN 白名单由 assertSellPointTypesValid 锁）。
 * 第六门 strongDowntrend 是对象维度 {minLegSec,minDepthPct}（本类型的下跌强度线）：在场=激活、
 * 缺席=本类型不激活（该类型下所有下跌止损信号照常放行）。
 * @param {Object|null} policy - classifySellPointType 产物的 policy
 * @returns {{famousHold:…, smartHold:…, machineHold:…, recoveryHold:…,
 *   strongDowntrend:'active'|'skip', stallQuietHold:'active'|'skip'}}（维度键与门注册表 policyKey 同名——页面 chips 按 policyKey 取）
 */
function resolveSellGateActivation(policy) {
    const p = policy || {};
    const state = (k) => (p[k] === 'skip' ? 'skip' : 'active');
    return {
        famousHold: state('famousHold'),
        smartHold: state('smartHold'),
        machineHold: state('machineHold'),
        recoveryHold: state('recoveryHold'),
        strongDowntrend: p.strongDowntrend === 'skip' ? 'skip' : (p.strongDowntrend ? 'active' : 'skip'),
        // 第七门缺省关闭（A/B 否证）：对象维度与 strongDowntrend 同款——在场且非 'skip' 才激活，缺席 = 不激活
        stallQuietHold: p.stallQuietHold && p.stallQuietHold !== 'skip' ? 'active' : 'skip',
        // 第八门（T265 续三）：对象维度缺席=不激活——缺省关闭（五档皆未列，续三 A/B 否证），显式写参数才激活
        activityHold: p.activityHold && p.activityHold !== 'skip' ? 'active' : 'skip',
    };
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
/** 数值守卫：有限数且 ≤ 上限（null/undefined/NaN → false）——旧链 _freshWithin 逐字同款 */
function _freshWithin(value, maxSec) {
    return value != null && typeof value === 'number' && Number.isFinite(value) && value <= maxSec;
}
/** 释放守卫：窗内卖出合计达线（null/非有限数不构成释放）——旧链 _released 逐字同款 */
function _released(recentSell, releaseBnb) {
    return typeof recentSell === 'number' && Number.isFinite(recentSell) && recentSell >= releaseBnb;
}
const fmt = (v) => (isNum(v) ? String(Math.round(v * 1e4) / 1e4) : '—');

/**
 * 五门判据恒算（policy 无关的原始判定 + 证据）。各配置段按缺席守卫——未激活的门也要算判据，
 * 不能因为实验级关了某臂就抛异常。第六门「强下跌趋势」的判据依赖本类型强度线（policy.strongDowntrend），
 * 经第四参传入（缺省 null=无强度线 → 该门 hit 恒假）。
 * @returns {{stallLeg:boolean, downtrendLeg:boolean,
 *   mmLossBrokenExempt:boolean, downtrendConfirmedExempt:boolean,
 *   famous:{hit:boolean,exempt:string|null}, smart:{…}, machine:{hit:boolean,exempt:null},
 *   recovery:{hit:boolean,exempt:null}, strongDowntrend:{hit:boolean,line:Object|null,strong:boolean|null,strengthLine:boolean,
 *   uptrendOrBuying:boolean,blockIfUptrend:boolean,latestTickIsBuy:boolean,blockIfBuyTick:boolean}, stallQuiet:{hit:boolean,params:Object|'skip'|null,
 *   lowActivityAtEntry:boolean,priceNotDropped:boolean,quietLongEnough:boolean}, ev:Object}}
 */
function evaluateSellGateArms(cfg, factors, leg, policy = null) {
    const f = factors || {};
    const fh = cfg && cfg.famousHold;
    const sh = cfg && cfg.smartHold;
    const rh = cfg && cfg.recoveryHold;
    const mh = cfg && cfg.machineHold;

    const pp = f.profitPercent;
    const curVs = f.currentVsLaunchPct;
    const peakPct = f.peakProfitPct;
    const chg5 = f.chg5Pct;
    const chg30 = f.chg30Pct;
    const sinceLast = f.sinceLastFamousBigBuySec;
    const recentSell = f.recentFamousSellBnb;
    const famousCirc = f.famousCopyWalletCircPct;
    const sinceAnyBuy = f.sinceLastFamousAnyBuySec;
    const nearBuy = f.sinceEntryFamousNearLaunchBuyBnb;
    const smartSinceLast = f.sinceLastSmartBigBuySec;
    const smartRecentSell = f.recentSmartSellBnb;
    const smartCirc = f.smartCopyWalletCircPct;
    const smartAnyBuy = f.sinceLastSmartAnyBuySec;
    const smartRemain = f.smartBigPosRemainPct;   // T318：大持仓 smart 钱包此刻合计净持仓 ÷ 峰值 ×100（null=缺证据）
    const machNet = f.machineNetBuy180;
    const boughtPType = f.boughtByPointType;
    const gap64 = f.blockGapLe1Pct64;
    const idleSub = f.idleSecSinceLastSubstantialTick;
    // T277（2026-12-01 用户裁定「本质上就是买入点位不能在下跌腿里，下跌必须是新一轮下跌，
    // 或者持续下跌」——w1019 问·九天 0xa7d0fe…7777：信念坑抄底买点天然处于旧腿中，fire 时
    // 腿龄 4.2s/深度 20.45% 全是买入前跌出来的，持有 2.8s 腿龄凑满 F 腿线即平盘止损、39s 后
    // +122%）：判据换买入后有效腿两键——腿龄只计买入后（新一轮下跌=腿起点在买入后全腿算；
    // 买入点在腿里只算买入后部分）、深度只算买入后新增（旧腿停滞≈0 恒不过线）。旧键
    // fallLegSec/fallLegDepthPct（全腿口径）仍在 factor 表供观察，不再进门判据
    // ── 触发腿签名（腿身份事实：头注「触发腿特例」）──
    const condText = legConditionText(leg);
    const stallLeg = !!(condText && condText.includes(STALL_SIGNATURE_FACTOR));
    const downtrendLeg = !!(condText && condText.includes(DOWNTREND_LEG_SIGNATURE_FACTOR));
    // T313 续六 柔性下跌腿适配：触发腿引用 fallLegSecFlex 时，第六门强下跌趋势与 T257b 确认豁免同步读柔性两键；
    // 存量腿（仍用 fallLegSecAfterEntry）读原两键，行为 100% 不变。
    const useFlexFall = !!(condText && condText.includes('fallLegSecFlex'));
    const fallSec = useFlexFall ? f.fallLegSecFlexAfterEntry : f.fallLegSecAfterEntry;
    const fallDepth = useFlexFall ? f.fallLegDepthPctFlexAfterEntry : f.fallLegDepthPctAfterEntry;
    const fallMaxDrop3s = f.fallLegMaxDrop3sPct;
    const entryAct = f.entryActTotalBnb30s;
    const sinceBuyDd = f.drawdownFromHighestSinceLastBuy;
    const actBuy = f.actBuyBnb;
    const actSell = f.actSellBnb;
    const act30 = f.actTotalBnb30s;
    const entryWeakZhuang = f.entryWeakZhuangShape;
    const lastTickBuy = f.anchorTickIsBuy;
    // 通过门 binding（T29X）：检测腿身份由 strategy 对象字段承载（loadStrategies 装载 sellKind/passGate），
    // 不再用 condition 子串匹配（检测腿 condition 已去掉 entryWeakZhuangShape 前缀）
    const detectionLeg = !!(leg && leg.sellKind === 'detection');
    const passGate = (leg && leg.passGate) || null;
    // T269 冲高落袋腿（短窗上涨签名）∧ 类型 policy spikeExempt='active' → 三个在场门不拦（缺省关闭：注册表五档皆未列；
    // 类型 policy 或实验级覆盖显式写 'active' 才启用）
    const spikeLeg = !!(condText && SPIKE_LEG_SIGNATURE_RE.test(condText));
    const spikeTrimExempt = spikeLeg && !!policy && policy.spikeExempt === 'active';
    // T360 高点回撤锁利腿：触发腿条件引用分档市值与自峰回撤 → 按分档豁免（触发腿身份事实，
    // 与 T257 下跌止损腿同款写在门里、不进策略包；无对应腿时零命中零行为变化）。
    // T360 落定续二（2026-12-17 用户裁定；T360 落定续六 2026-12-19 分档基准改为当前市值 marketCap）：
    //   - 低两档（分档市值 < 15：10~15 −40% / <10 −45%）→ 任何过滤门都不拦（profitLockLowTierExempt）；
    //   - 高三档（分档市值 >= 15）→ 仅币龄 tokenAgeSec ≤90s 豁免 famous/smart/machine 三门，
    //     币龄 >90s 后照常被 famous 等门过滤；tokenAgeSec 缺证据 fail-closed 不豁免。
    // 分档市值 = 该腿条件实际引用的分档因子（旧包 mcapPeakBnb / 新包 marketCap）；缺值/非有限数 → 两档都不成立（不豁免 fail-closed）。
    const profitLockLeg = !!(condText && isProfitLockExitCondition(condText));
    const profitLockTierMcap = profitLockLeg
        ? (profitLockTierBasis(condText) === 'mcapPeakBnb' ? f.mcapPeakBnb : f.marketCap)
        : null;
    const mcapPeak = f.mcapPeakBnb;
    const tokenAgeSec = f.tokenAgeSec;
    const profitLockLowTierExempt = profitLockLeg && isNum(profitLockTierMcap) && profitLockTierMcap < PROFIT_LOCK_HIGH_TIER_MIN_MCAP;
    const profitLockAgeWithin = isNum(tokenAgeSec) && tokenAgeSec <= PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC;
    const profitLockHighTierExempt = profitLockLeg && isNum(profitLockTierMcap)
        && profitLockTierMcap >= PROFIT_LOCK_HIGH_TIER_MIN_MCAP && profitLockAgeWithin;
    // machine（及其它过滤门）：低两档 ∨ 高三档且币龄 ≤90s 豁免
    const profitLockExempt = profitLockLowTierExempt || profitLockHighTierExempt;
    // T363 续五：market_maker_late_pit 的 profitLockExit 恢复 famous/smart 在场门拦截（其它做市类型维持 profit_lock 豁免）；
    // T360 落定续二：低两档（<15）任何门都不拦，优先于本类型表
    const profitLockFsExempt = profitLockLowTierExempt
        || (profitLockHighTierExempt && !PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES.includes(boughtPType));
    // T387 方案A 续三 波段坑位反弹专属卖腿 dipBounceExit：条件含 `boughtByPointType == 'late_pit_shakeout_reclaim'` ∧
    // `drawdownFromHighestSinceLastBuy` → 风险退出腿（回撤止盈/破位），famous/smart/machine/recovery
    // 四个在场门豁免（exempt='dip_bounce_exit'）——「继续深跌则卖出」不被在场证据拖延；其余门对
    // 本腿结构性不适用（strongDowntrend/stall_quiet/activity 仅管下跌/断流腿）。
    const dipBounceExitLeg = !!(condText
        && condText.includes(`boughtByPointType == '${DIP_BOUNCE_EXIT_BUY_TYPE}' AND`)
        && condText.includes('drawdownFromHighestSinceLastBuy'));
    // ── 信号态豁免（T246 做市亏损形态失去 / T257b 下跌趋势确认 ∧ 亏损；null fail-closed 于豁免）──
    const mmLossBrokenExempt = isMarketMakerBuyType(boughtPType) // T313：两个做市买入类型都认（market-maker-types.js）
        && isNum(pp) && pp < 0
        && ((isNum(gap64) && gap64 < MM_LOSS_BROKEN_GAP64_PCT) || (isNum(idleSub) && idleSub >= MM_LOSS_BROKEN_IDLE_SEC));
    // T390 做市币形态连续破位豁免（只豁 famous_hold）：前期做市三类型仓位（rhythm/regular/early_confirm；
    // late_pit 不纳入）∧ FA 因子 mmShapeBrokenSec（宽松做市形态连续破位时长，秒）>= 3s ∧ 触发腿是下跌/破位
    // 卖腿（条件含正向做市 boughtByPointType 子句 ∧ 亏损/回撤子句——现行 mmBreakdownExit / mmShapeBreak；
    // 下跌止损 A/B/F 本就受 T257 豁免 famous，不在本臂管辖）。判据与阈值单一真相源=mm-shape-monitor.js；
    // 缺因子/非有限数 → 不豁免（fail-closed）。
    const mmShapeBrokenSec = f.mmShapeBrokenSec;
    const mmShapeBrokenLongExempt = isMmShapeExemptBuyType(boughtPType)
        && isNum(mmShapeBrokenSec) && mmShapeBrokenSec >= MM_SHAPE_BROKEN_MIN_SEC
        && isMmDownsideExitLeg(leg);
    const downtrendConfirmedExempt = isNum(pp) && pp <= 0
        && isNum(fallSec) && fallSec >= DOWNTREND_CONFIRM_SEC
        && isNum(fallDepth) && fallDepth >= DOWNTREND_CONFIRM_DEPTH_PCT;

    // ── famous_hold（时间窗臂 T157 + 状态臂 T227d；豁免 T246 / T257b / T219 低价建仓止盈）──
    const famousCheapExit = !!fh && fh.cheapExitBuyBnb > 0
        && isNum(nearBuy) && nearBuy >= fh.cheapExitBuyBnb
        && isNum(recentSell) && recentSell > 0;
    const famousStateHit = !!fh && fh.releaseNoBuySec > 0
        && isNum(famousCirc) && famousCirc > 0
        && _freshWithin(sinceAnyBuy, fh.releaseNoBuySec);
    const famousEvidence = !!fh
        && (!_released(recentSell, fh.sellReleaseBnb) || famousStateHit)
        && (_freshWithin(sinceLast, fh.maxSinceBuySec) || famousStateHit);
    const famousExempt = !famousEvidence ? null
        : (dipBounceExitLeg ? 'dip_bounce_exit'
            : (profitLockFsExempt ? 'profit_lock'
            : (spikeTrimExempt ? 'spike_trim'
                : (mmLossBrokenExempt ? 'mm_loss_broken'
                    : (mmShapeBrokenLongExempt ? 'mm_shape_broken'
                        : (downtrendConfirmedExempt ? 'downtrend_confirmed'
                            : (famousCheapExit ? 'famous_cheap_exit' : null)))))));
    const famousHit = famousEvidence && !dipBounceExitLeg && !profitLockFsExempt && !spikeTrimExempt && !mmLossBrokenExempt && !mmShapeBrokenLongExempt && !downtrendConfirmedExempt && !downtrendLeg && !famousCheapExit;

    // ── smart_hold（T183 时间窗臂 + T228 状态臂；豁免 T246 / T257b，无低价建仓镜像）──
    const smartStateHit = !!sh && sh.releaseNoBuySec > 0
        && isNum(smartCirc) && smartCirc > 0
        && _freshWithin(smartAnyBuy, sh.releaseNoBuySec);
    const smartEvidenceRaw = !!sh
        && (!_released(smartRecentSell, sh.sellReleaseBnb) || smartStateHit)
        && (_freshWithin(smartSinceLast, sh.maxSinceBuySec) || smartStateHit);
    // T318 大持仓基本卖完放行（缺省开：unwoundReleasePct 缺省 20；显式 0=关）：本票曾有大持仓 smart 钱包 ∧
    // 它们此刻合计净持仓 ≤ 峰值的 unwoundReleasePct%（恰线=已卖完，≤）→ 本门不拦。smartBigPosRemainPct=null
    // （从未有过大持仓）=缺证据不释放。关着时 smartEvidence ≡ smartEvidenceRaw（逐位不变）
    const smartUnwoundOn = !!sh && isNum(sh.unwoundReleasePct) && sh.unwoundReleasePct > 0;
    const smartUnwound = smartUnwoundOn && isNum(smartRemain) && smartRemain <= sh.unwoundReleasePct;
    const smartEvidence = smartEvidenceRaw && !smartUnwound;
    const smartExempt = !smartEvidenceRaw ? null
        : (dipBounceExitLeg ? 'dip_bounce_exit'
            : (smartUnwound ? 'smart_unwound'
            : (profitLockFsExempt ? 'profit_lock'
                : (spikeTrimExempt ? 'spike_trim'
                    : (mmLossBrokenExempt ? 'mm_loss_broken' : (downtrendConfirmedExempt ? 'downtrend_confirmed' : null))))));
    const smartHit = smartEvidence && !dipBounceExitLeg && !profitLockFsExempt && !spikeTrimExempt && !mmLossBrokenExempt && !downtrendConfirmedExempt && !downtrendLeg;

    // ── machine_hold（T228k）──
    const machineEvidence = !!mh && isNum(machNet) && machNet >= mh.minNetBuyBnb
        && isNum(chg30) && chg30 <= mh.maxChg30Pct;
    const machineExempt = !machineEvidence ? null
        : (dipBounceExitLeg ? 'dip_bounce_exit' : (profitLockExempt ? 'profit_lock' : (spikeTrimExempt ? 'spike_trim' : null)));
    const machineHit = machineEvidence && !dipBounceExitLeg && !profitLockExempt && !spikeTrimExempt;

    // ── recovery_hold（T185 独立管辖；T233 断流腿豁免）──
    const recoveryEvidence = !!rh
        && isNum(peakPct) && peakPct >= rh.minPeakProfitPct
        && isNum(curVs) && curVs <= rh.maxLaunchPct
        && isNum(chg5) && chg5 > rh.minChg5Pct;
    const recoveryHit = recoveryEvidence && !dipBounceExitLeg && !stallLeg && !profitLockLowTierExempt;

    // ── strong_downtrend_hold（SG2：下跌止损腿须达到本类型的下跌强度线；因子缺失=无证据不算强）──
    // T270：强度线两键可同缺——未设强度线的类型可只启用过滤臂（blockIfUptrend / blockIfBuyTick），此时强度不参与判定
    // （strength=null 只展示）；两键同在时与此前逐位相同（strongLine 键集、强度判定、hit 合成都不变）
    const sd = policy && policy.strongDowntrend;
    const hasStrengthLine = !!sd && isNum(sd.minLegSec) && isNum(sd.minDepthPct);
    const wantUptrendArm = !!sd && sd.blockIfUptrend === true;
    const wantBuyTickArm = !!sd && sd.blockIfBuyTick === true;
    const strongLine = sd && (hasStrengthLine || wantUptrendArm || wantBuyTickArm)
        ? {
            ...(hasStrengthLine ? { minLegSec: sd.minLegSec, minDepthPct: sd.minDepthPct } : {}),
            ...(wantUptrendArm ? { blockIfUptrend: true } : {}),
            ...(wantBuyTickArm ? { blockIfBuyTick: true } : {}),
        }
        : null;
    // T269 直线砸盘豁免（用户「作弊倾向的直线砸盘，不要被强下跌趋势门过滤」）：本类型强度线写了 dumpDropPct ∧
    // 当前下跌腿内任意 3 秒窗口跌幅（FA fallLegMaxDrop3sPct，腿级锁存）≥ 该值 → 第六门不拦（强度线与 blockIfUptrend 都不再管；
    // T270：blockIfBuyTick 同样不再管——豁免的是整道门；因子缺失=无证据不算直线砸盘，照常按强度线判）。未写 dumpDropPct=不豁免（缺省关闭）
    const dumpDropPct = strongLine && isNum(sd.dumpDropPct) && sd.dumpDropPct > 0 ? sd.dumpDropPct : null;
    if (strongLine && dumpDropPct !== null) strongLine.dumpDropPct = dumpDropPct;
    const straightDump = downtrendLeg && dumpDropPct !== null && isNum(fallMaxDrop3s) && fallMaxDrop3s >= dumpDropPct;
    const downtrendStrong = !hasStrengthLine ? null
        : (isNum(fallSec) && fallSec >= strongLine.minLegSec && isNum(fallDepth) && fallDepth >= strongLine.minDepthPct);
    // blockIfUptrend（T265 续二，用户「卖出的时候不能是买入/或者短线上涨趋势」）：短线在涨（chg5Pct > 0）或
    // 最近 10s 主动买额 > 卖额——强度够线也不卖（证据缺失=不算在涨，不拦）
    const uptrendOrBuying = (isNum(chg5) && chg5 > 0) || (isNum(actBuy) && isNum(actSell) && actBuy > actSell);
    const blockIfUptrend = !!(strongLine && strongLine.blockIfUptrend === true);
    // blockIfBuyTick（T270，用户「至少不要卖在『买入』点位/价格超短期上涨上」）：最近一笔 tick 是买入（FA anchorTickIsBuy==1）
    // ——下跌趋势里一笔买入单照样把价格往上顶一格，卖在它上面=卖在买入点位；与 blockIfUptrend 互补（一笔小买在 chg5 里
    // 被前几秒的跌幅盖住、10s 主动买也不占优，但「最新一笔是买入」成立）。键缺失/null=无证据不算买入，不拦
    const blockIfBuyTick = !!(strongLine && strongLine.blockIfBuyTick === true);
    const latestTickIsBuy = lastTickBuy === 1;
    const strengthWeak = hasStrengthLine && downtrendStrong !== true;
    const strongDowntrendHit = !!strongLine && downtrendLeg && !straightDump && !profitLockLowTierExempt
        && (strengthWeak || (blockIfUptrend && uptrendOrBuying) || (blockIfBuyTick && latestTickIsBuy));

    // ── stall_quiet_hold（T265 续二：低活跃度断流过滤——买入点位前活跃度低 ∧ 价格基本未跌 → 过滤断流信号；
    //    mode='extend' 时只接纳更长的断流）──
    // 原始判定恒算（本层原则「每个卖信号恒算全部门，未激活的门算了只展示不拦」）：类型 policy 写 'skip' 只关激活，
    // 判据按缺省参数照算留痕——行上值列照出证据、线列如实写「本类型关闭」
    // 维度状态三态：null=未写（缺省关闭）/ 'skip'=显式关 / 对象=显式启用的参数（缺键补缺省）
    const quietDim = policy ? policy.stallQuietHold : undefined;
    const quietPolicy = quietDim === undefined || quietDim === null ? null
        : (quietDim === 'skip' ? 'skip' : { ...STALL_QUIET_HOLD_DEFAULTS, ...quietDim });
    const quietParams = quietPolicy && quietPolicy !== 'skip' ? quietPolicy : { ...STALL_QUIET_HOLD_DEFAULTS };
    const lowActivityAtEntry = isNum(entryAct) && entryAct < quietParams.lowActBnb30s;
    const priceNotDropped = isNum(sinceBuyDd) && sinceBuyDd > -quietParams.maxDrawdownPct;
    const quietLongEnough = isNum(idleSub) && idleSub >= quietParams.extendIdleSec;
    const stallQuietHit = stallLeg && lowActivityAtEntry && priceNotDropped && !profitLockLowTierExempt
        && (quietParams.mode === 'extend' ? !quietLongEnough : true);

    // ── activity_hold（T265 续三：活跃度尚在不小亏离场——下跌止损腿 ∧ 卖出评估时刻近 30s 成交额 ≥ 类型线 ∧ 浮盈在小亏带
    //    → 过滤；活跃度失去 / 亏得更多=放行。原始判定恒算：类型未激活时照算只展示不拦）──
    const actDim = policy ? policy.activityHold : undefined;
    const actPolicy = actDim === undefined || actDim === null ? null : (actDim === 'skip' ? 'skip' : { ...ACTIVITY_HOLD_DEFAULTS, ...actDim });
    const actParams = actPolicy && actPolicy !== 'skip' ? actPolicy : { ...ACTIVITY_HOLD_DEFAULTS };
    const activityPresent = isNum(act30) && act30 >= actParams.minActBnb30s;
    const atSmallLoss = isNum(pp) && pp < 0 && pp > -actParams.maxLossPct;
    const activityHoldHit = downtrendLeg && activityPresent && atSmallLoss && !profitLockLowTierExempt;

    // ── weak_zhuang 通过门（T29X：检测腿「弱庄币且未变热」→ 通过卖出；未检出 → 拦截留痕；
    //    act30 缺失 fail-open 归「未热」——与旧 SG5 一致〔宁卖不冒充热度〕）──
    const weakZhuangDetected = entryWeakZhuang === 1;
    const weakHeatPresent = isNum(act30) && act30 >= WEAK_ZHUANG_HEAT_MIN_ACT30_BNB;
    const weakZhuangPassHit = weakZhuangDetected && !weakHeatPresent;

    return {
        stallLeg, downtrendLeg, spikeLeg, spikeTrimExempt,
        profitLockLeg, profitLockTierMcap, profitLockExempt, profitLockFsExempt, profitLockLowTierExempt, profitLockHighTierExempt,
        dipBounceExitLeg,
        detectionLeg, passGate,
        mmLossBrokenExempt, mmShapeBrokenLongExempt, downtrendConfirmedExempt,
        famous: { hit: famousHit, exempt: famousExempt },
        smart: { hit: smartHit, exempt: smartExempt, unwound: smartUnwound, unwoundOn: smartUnwoundOn },
        machine: { hit: machineHit, exempt: machineExempt },
        recovery: { hit: recoveryHit, exempt: recoveryEvidence && !stallLeg && (dipBounceExitLeg ? 'dip_bounce_exit' : (profitLockLowTierExempt ? 'profit_lock' : null)) },
        strongDowntrend: { hit: strongDowntrendHit, line: strongLine, strong: downtrendStrong, strengthLine: hasStrengthLine, uptrendOrBuying, blockIfUptrend,
            latestTickIsBuy, blockIfBuyTick,
            dumpDropPct, maxDrop3s: fallMaxDrop3s, straightDump },
        stallQuiet: { hit: stallQuietHit, params: quietPolicy, lowActivityAtEntry, priceNotDropped, quietLongEnough },
        activityHold: { hit: activityHoldHit, params: actPolicy, activityPresent, atSmallLoss },
        weakZhuang: { hit: weakZhuangPassHit, detected: weakZhuangDetected, notHot: !weakHeatPresent, heatPresent: weakHeatPresent },
        // 证据值（门行「值」列）
        ev: { pp, curVs, peakPct, chg5, chg30, sinceLast, recentSell, famousCirc, sinceAnyBuy,
            smartSinceLast, smartRecentSell, smartCirc, smartAnyBuy, smartRemain, machNet, fallSec, fallDepth, fallMaxDrop3s,
        entryAct, sinceBuyDd, actBuy, actSell, idleSub, act30, entryWeakZhuang, lastTickBuy,
        mcapPeak, profitLockTierMcap, tokenAgeSec, boughtByPointType: boughtPType, mmShapeBrokenSec },
    };
}

/**
 * 门层决策（五门恒算后的结论合成）。
 *   @param {Object} p
 *   @param {Object|null} p.cfg - normalizeFactorSellFilterConfig 归一化产物
 *   @param {Object} p.factors - 卖出评估时刻 FA 因子表
 *   @param {Object|null} p.leg - 触发卖腿对象
 *   @param {Object|null} p.policy - 卖出点位类型 policy（classifySellPointType 产物）
 *   @returns {{pass:boolean, rule:string|null, primary:{gate:string,code:string}|null,
 *     activation:Object, rows:Array<Object>, summary:{total,activated,hit,exempt,blocked}}}
 */
function decideSellGateLayer({ cfg, factors, leg, policy }) {
    const activation = resolveSellGateActivation(policy);
    const arms = evaluateSellGateArms(cfg, factors, leg, policy);
    const hasCfg = !!(cfg && cfg.famousHold);
    const sec = (k) => (cfg && cfg[k]) || null;
    const policyOn = (gateId) => activation[SELL_GATES[gateId].policyKey] === 'active';

    const offBy = {
        // 通过门：binding=检测腿且绑定本通过门；主动信号 / 绑定其它通过门 → 不参与（诚实 offBy）
        weak_zhuang: [
            ...(!arms.detectionLeg ? ['not_detection_signal'] : []),
            ...(arms.detectionLeg && arms.passGate !== 'weak_zhuang' ? ['bound_to_other_pass_gate'] : []),
        ],
        famous_hold: !policyOn('famous_hold') ? ['policy_skip'] : [],
        smart_hold: [
            ...(!policyOn('smart_hold') ? ['policy_skip'] : []),
            ...(!(sec('smartHold') && sec('smartHold').enabled) ? ['config_off'] : []),
        ],
        machine_hold: [
            ...(!policyOn('machine_hold') ? ['policy_skip'] : []),
            ...(!(sec('machineHold') && sec('machineHold').enabled) ? ['config_off'] : []),
        ],
        recovery_hold: [
            ...(!policyOn('recovery_hold') ? ['policy_skip'] : []),
            ...(!(sec('recoveryHold') && sec('recoveryHold').enabled) ? ['config_off'] : []),
        ],
        // 强下跌趋势门：恒开随类型 policy（无实验级段）——未设强度线=本类型不激活
        strong_downtrend_hold: [
            ...(!policyOn('strong_downtrend_hold') ? ['policy_skip'] : []),
        ],
        // 低活跃度断流过滤门：缺省全类型激活，类型 policy 'skip' 才关（无实验级段）
        stall_quiet_hold: [
            ...(!policyOn('stall_quiet_hold') ? ['policy_skip'] : []),
        ],
        // 第八门：恒开随类型 policy（对象维度在场=激活）
        activity_hold: [
            ...(!policyOn('activity_hold') ? ['policy_skip'] : []),
        ],
    };
    const activated = {
        weak_zhuang: offBy.weak_zhuang.length === 0,
        famous_hold: offBy.famous_hold.length === 0,
        smart_hold: offBy.smart_hold.length === 0,
        machine_hold: offBy.machine_hold.length === 0,
        recovery_hold: offBy.recovery_hold.length === 0,
        strong_downtrend_hold: offBy.strong_downtrend_hold.length === 0,
        stall_quiet_hold: offBy.stall_quiet_hold.length === 0,
        activity_hold: offBy.activity_hold.length === 0,
    };
    // 归一化契约外的配置（缺 famousHold 段）= 过滤门不激活恒放行；通过门不随配置关闭（检测腿宽条件须恒过通过门）
    if (!hasCfg) {
        for (const id of SELL_GATE_CHAIN) {
            if (SELL_GATES[id].kind === 'pass') continue;
            activated[id] = false; offBy[id] = ['config_off'];
        }
    }

    const hits = {
        weak_zhuang: arms.weakZhuang.hit,
        famous_hold: arms.famous.hit,
        smart_hold: arms.smart.hit,
        machine_hold: arms.machine.hit,
        recovery_hold: arms.recovery.hit,
        strong_downtrend_hold: arms.strongDowntrend.hit,
        stall_quiet_hold: arms.stallQuiet.hit,
        activity_hold: arms.activityHold.hit,
    };
    const rows = SELL_GATE_CHAIN.map((id) => {
        const gate = SELL_GATES[id];
        const isPass = gate.kind === 'pass';
        const hit = hits[id];
        const act = activated[id];
        // 过滤门：blocked = hit ∧ activated（拒绝）；通过门：blocked = activated ∧ !hit（未检出 → 拦截留痕）
        const blocked = isPass ? (act && !hit) : (hasCfg && act && hit);
        return {
            id, label: gate.label, group: 'sell', source: 'gate', kind: gate.kind || 'filter',
            value: rowValue(id, cfg, arms),
            line: rowLine(id, cfg, arms),
            hit: isPass ? hit : (hasCfg ? hit : false),
            activated: act,
            blocked,
            offBy: offBy[id],
            exempt: id === 'famous_hold' ? arms.famous.exempt : (id === 'smart_hold' ? arms.smart.exempt
                : (id === 'machine_hold' ? arms.machine.exempt
                    : (id === 'recovery_hold' ? arms.recovery.exempt
                        : (id === 'strong_downtrend_hold' && arms.strongDowntrend.straightDump ? 'straight_dump' : null)))),
            triggerRule: triggerRuleOf(id, arms),
            code: blocked ? id : null,
        };
    });
    const primaryRow = rows.find((r) => r.blocked) || null;
    const primary = primaryRow ? { gate: primaryRow.id, code: primaryRow.id } : null;
    return {
        pass: !primaryRow,
        rule: primaryRow ? primaryRow.id : null,
        primary,
        activation,
        rows,
        summary: summarizeSellGateLayer(rows),
    };
}

/** 触发腿特例留痕（门行用；无特例=null） */
function triggerRuleOf(id, arms) {
    if (id === 'famous_hold' || id === 'smart_hold') {
        if (arms.downtrendLeg) return 'T257 下跌趋势确认腿：不受本门管';
    }
    if (id === 'recovery_hold' && arms.stallLeg) return 'T233 断流腿：不受本门管';
    if (id === 'strong_downtrend_hold' && arms.strongDowntrend && arms.strongDowntrend.straightDump) return 'T269 直线砸盘腿：不受本门管';
    return null;
}

/** 门行「值」列（判据证据：统一「键=值 · 键=值」串——信号页按「 · 」拆成紧凑 chip） */
function rowValue(id, cfg, arms) {
    const e = arms.ev;
    if (id === 'famous_hold') {
        const base = `浮盈=${fmt(e.pp)}% · 现价较发行价=${fmt(e.curVs)}% · 大买距今=${fmt(e.sinceLast)}s · 60s卖出=${fmt(e.recentSell)}B · 持仓占比=${fmt(e.famousCirc)}% · 任意买距今=${fmt(e.sinceAnyBuy)}s`;
        // T390：前期做市仓位恒展示破位时长（阈值与豁免判据见 mm-shape-monitor.js）
        return isMmShapeExemptBuyType(e.boughtByPointType) && isNum(e.mmShapeBrokenSec)
            ? `${base} · 破位时长=${fmt(e.mmShapeBrokenSec)}s` : base;
    }
    if (id === 'smart_hold') {
        // T318：臂开着（unwoundReleasePct>0，缺省即是）才多出「大持仓剩余」一段；显式关（0）时留痕与 T318 之前逐字相同
        return `大买距今=${fmt(e.smartSinceLast)}s · 60s卖出=${fmt(e.smartRecentSell)}B · 持仓占比=${fmt(e.smartCirc)}% · 任意买距今=${fmt(e.smartAnyBuy)}s`
            + (cfg && cfg.smartHold && isNum(cfg.smartHold.unwoundReleasePct) && cfg.smartHold.unwoundReleasePct > 0
                ? ` · 大持仓剩余=${fmt(e.smartRemain)}%${arms && arms.smart && arms.smart.unwound ? '（已基本卖出→放行）' : ''}`
                : '');
    }
    if (id === 'machine_hold') return `180s机器净买=${fmt(e.machNet)}B · chg30=${fmt(e.chg30)}%`;
    if (id === 'strong_downtrend_hold') {
        if (!arms.downtrendLeg) return '触发腿=非下跌止损腿';
        const sda = arms.strongDowntrend;
        // T270：未设强度线（只开过滤臂）时强度不参与判定——如实写「—」（线列说明不按强度过滤）
        // T277：值列换买入后有效腿口径（fallSec/fallDepth 已是 AfterEntry 键）
        let v = `买入后腿龄=${fmt(e.fallSec)}s · 买入后新增跌幅=${fmt(e.fallDepth)}% · 强度=${!sda.strengthLine ? '—' : (sda.strong === true ? '够' : '不够')}`;
        if (sda.blockIfUptrend) {
            v += ` · 短线=${!isNum(e.chg5) ? '—' : (e.chg5 > 0 ? '上涨' : '未涨')} · 主动买/卖10s=${fmt(e.actBuy)}/${fmt(e.actSell)}B`;
        }
        if (sda.blockIfBuyTick) v += ` · 最近一笔=${e.lastTickBuy === 1 ? '买入' : (e.lastTickBuy === 0 ? '卖出' : '—')}`;
        if (sda.dumpDropPct !== null) v += ` · 腿内3秒最大跌幅=${fmt(e.fallMaxDrop3s)}%`;
        return v;
    }
    if (id === 'activity_hold') {
        if (!arms.downtrendLeg) return '触发腿=非下跌止损腿';
        return `近30s成交=${fmt(e.act30)}B · 活跃度=${!isNum(e.act30) ? '—' : (arms.activityHold.activityPresent ? '尚在' : '失去')} · 浮盈=${fmt(e.pp)}%`;
    }
    if (id === 'stall_quiet_hold') {
        if (!arms.stallLeg) return '触发腿=非断流腿';
        return `买点前30s成交=${fmt(e.entryAct)}B · 距买入后峰值=${fmt(e.sinceBuyDd)}% · 断流=${fmt(e.idleSub)}s`;
    }
    if (id === 'weak_zhuang') {
        // 判据值恒展示（即使非检测腿/绑定其它通过门——通过门是「弱庄币且未热」的检测，
        // 用户要求每次卖出都看到它的判据）；触发腿身份作为前缀提示
        const core = `弱庄标记=${e.entryWeakZhuang === 1 ? '是' : (e.entryWeakZhuang === 0 ? '否' : '—')} · 近30s成交=${fmt(e.act30)}B · 热度=${!isNum(e.act30) ? '—' : (arms.weakZhuang.heatPresent ? '变热（持有）' : '未热（卖出）')}`;
        if (!arms.detectionLeg) return `触发腿=非检测信号 · ${core}`;
        if (arms.passGate !== 'weak_zhuang') return `触发腿=绑定其它通过门 · ${core}`;
        return core;
    }
    return `峰值浮盈=${fmt(e.peakPct)}% · 现价较发行价=${fmt(e.curVs)}% · chg5=${fmt(e.chg5)}%`;
}

/** 门行「线」列（判据与阈值；配置段缺席时只给判据骨架。arms=判据产物——强下跌趋势门的强度线
 *  来自本类型 policy，随判据传入） */
function rowLine(id, cfg, arms) {
    const sec = (k) => (cfg && cfg[k]) || null;
    const fh = sec('famousHold');
    const sh = sec('smartHold');
    const mh = sec('machineHold');
    const rh = sec('recoveryHold');
    if (id === 'famous_hold') return fh
        ? `${fh.maxSinceBuySec}s 内大买 ∧ 60s 卖出 <${fh.sellReleaseBnb}；或仍持仓 ∧ ${fh.releaseNoBuySec}s 内任意新入场`
        : 'famous 在场（配置段缺席）';
    if (id === 'smart_hold') return sh
        ? `${sh.maxSinceBuySec}s 内大买 ∧ 60s 卖出 <${sh.sellReleaseBnb}；或仍持仓 ∧ ${sh.releaseNoBuySec}s 内任意新入场`
            + (isNum(sh.unwoundReleasePct) && sh.unwoundReleasePct > 0 ? `；大持仓剩余 ≤${sh.unwoundReleasePct}% 时放行（T318）` : '')
        : '聪明钱在场（配置段缺席）';
    if (id === 'machine_hold') return mh
        ? `180s 机器净买 ≥${mh.minNetBuyBnb} ∧ chg30 ≤${mh.maxChg30Pct}`
        : '机器回调吸筹（配置段缺席）';
    if (id === 'strong_downtrend_hold') {
        const l = arms && arms.strongDowntrend && arms.strongDowntrend.line;
        if (!l) return '本类型未设下跌强度线（该门不激活）';
        // T270：过滤臂说明——设了强度线=「…时同样过滤」；未设强度线（只开过滤臂）=「本类型未设强度线（不按强度过滤）」
        const armText = [
            l.blockIfUptrend === true ? '短线在涨或主动买占优时' : null,
            l.blockIfBuyTick === true ? '最近一笔是买入时' : null,
        ].filter(Boolean);
        return (l.minLegSec !== undefined
            ? `下跌止损腿须达到本类型强度线：腿龄 ≥${l.minLegSec}s ∧ 腿内跌幅 ≥${l.minDepthPct}%（不够强=过滤掉该卖信号）`
                + (armText.length ? `；${armText.map((t) => `${t}同样过滤`).join('；')}` : '')
            : `本类型未设强度线（不按强度过滤）；${armText.map((t) => `${t}过滤`).join('；')}`)
            + (l.dumpDropPct !== undefined ? `；直线砸盘（腿内任意 3 秒跌幅 ≥${l.dumpDropPct}%）不过滤` : '');
    }
    if (id === 'activity_hold') {
        const a = arms && arms.activityHold && arms.activityHold.params;
        if (!a || a === 'skip') return '本类型未启用「活跃度尚在不小亏离场」（该门不激活）';
        return `活跃度尚在（近 30s 成交 ≥${a.minActBnb30s}B）且小亏（浮盈在 -${a.maxLossPct}%~0）→ 不接受下跌止损离场；活跃度失去或亏损超过 -${a.maxLossPct}% 才放行`;
    }
    if (id === 'stall_quiet_hold') {
        const q = arms && arms.stallQuiet && arms.stallQuiet.params;
        if (q == null || q === 'skip') return '本类型未启用低活跃度断流过滤（该门不激活）';
        return `买入点位前 30s 成交 <${q.lowActBnb30s}B ∧ 断流时价格未跌（距买入后峰值回撤 ≤${q.maxDrawdownPct}%）→ 过滤断流信号${q.mode === 'extend' ? `；断流 ≥${q.extendIdleSec}s 才放行` : '（价格跌了才放行）'}`;
    }
    if (id === 'weak_zhuang') {
        return `检测腿绑定本通过门 ∧ 买入点分类=疑似弱庄币 ∧ 触发时刻近 30s 成交 <${WEAK_ZHUANG_HEAT_MIN_ACT30_BNB}B（未热）→ 检测通过=卖出；未检出 / 变热=拦截留痕持有`;
    }
    return rh
        ? `峰值浮盈 ≥${rh.minPeakProfitPct} ∧ 现价较发行价 ≤${rh.maxLaunchPct} ∧ chg5 >${rh.minChg5Pct}`
        : '低位回涨（配置段缺席）';
}

/** 门层汇总（信号页头部一行）。exempt=在场证据成立但被信号态豁免的行数（hit 不计豁免行——
 *  「命中」恒指「若激活则会拦」；豁免数单列，免得表里有豁免行而汇总显示命中 0 造成误读） */
function summarizeSellGateLayer(rows) {
    const list = Array.isArray(rows) ? rows : [];
    return {
        total: list.length,
        activated: list.filter((r) => r.activated === true).length,
        hit: list.filter((r) => r.hit === true).length,
        exempt: list.filter((r) => r.exempt).length,
        blocked: list.filter((r) => r.blocked === true).length,
    };
}

/**
 * metadata.sellGateLayer 段（层级留痕：版本/结论/所用类型/激活集/汇总/门行全集）
 * @param {Object} dec - decideSellGateLayer 产物
 * @param {Object|null} pointType - classifySellPointType 产物
 */
function buildSellGateLayerSection(dec, pointType) {
    return {
        v: SELL_GATE_LAYER_VERSION,
        pass: dec.pass === true,
        sellPointType: pointType
            ? { type: pointType.type, label: pointType.label, version: pointType.version }
            : null,
        activation: dec.activation,
        summary: dec.summary,
        primary: dec.primary,
        rows: dec.rows,
    };
}

/**
 * 引擎唯一入口（AbstractTradingEngine._factorSellFilterEvaluate）：归类卖出点位类型 →
 * 类型 policy 进门层决策；返回形状兼容旧包装层 {blocked, rule, info} 并多带
 * pointType / gateLayer 两个留痕段。
 *   - 决策与 rule 出自本模块决策核；info 取旧函数 judgeFactorSellFilter 的产物（拦截行
 *     metadata.factorSellFilter 形状不变，取证脚本兼容）。SPT2 起两者决策**不再一致**
 *     （类型 policy 按市值五档分档，是设计内的行为变更）；判据层与合成逻辑的等价性由
 *     单测 B 段（注入旧管辖 policy）锁定。
 *   - cfg 须为 normalizeFactorSellFilterConfig 归一化产物（引擎路径恒如此）。
 *   @param {Object|null} cfg - 归一化配置；null / 缺 famousHold 段 = 恒放行无留痕
 *   @param {Object} factors - 卖出评估时刻 FA 因子表
 *   @param {Object|null} leg - 触发卖腿对象
 *   @param {Object|null} [activeById] - 卖出点位类型有效激活表（T242 对应物；缺省=注册表缺省）
 *   @param {Object|null} [policyById] - 实验级类型 policy 覆盖（resolveSellPointTypePolicyOverride 产物；
 *          缺省=注册表 policy）
 * @returns {{blocked:boolean, rule:string|null, info:Object|null,
 *     pointType:Object|null, gateLayer:Object|null}}
 */
function judgeSellGateLayer(cfg, factors, leg, activeById = null, policyById = null) {
    const legacy = Legacy.judgeFactorSellFilter(cfg, factors, leg);
    const fh = cfg && cfg.famousHold;
    const hasDetectionLeg = !!(leg && leg.sellKind === 'detection');
    // 无 famousHold 段（过滤门全不激活）且非检测腿 → 旧早退恒放行无留痕；检测腿即使无配置也须过通过门
    // （宽条件检测腿若不恒过通过门会无条件卖出——通过门是检测腿语义的一部分，不随 factorSellFilter 配置开关）
    if (!fh && !hasDetectionLeg) {
        return { blocked: false, rule: null, info: legacy.info, pointType: null, gateLayer: null };
    }
    // SPT2：按市值五档归类（判据=注册表市值线，BNB；不再读实验配置的 pp / curVs 管辖线）
    const pointType = fh ? classifySellPointType(factors || {}, { activeById, policyById }) : null;
    const dec = decideSellGateLayer({ cfg, factors, leg, policy: pointType ? pointType.policy : null });
    return {
        blocked: !dec.pass,
        rule: dec.rule,
        info: legacy.info,
        pointType,
        gateLayer: buildSellGateLayerSection(dec, pointType),
    };
}

module.exports = {
    SELL_GATE_LAYER_VERSION, SELL_GATE_CHAIN, SELL_GATES,
    SELL_GATE_EXEMPT_LABELS, SELL_GATE_OFFBY_LABELS,
    SELL_PASS_GATE_IDS,
    MM_LOSS_BROKEN_GAP64_PCT, MM_LOSS_BROKEN_IDLE_SEC,
    DOWNTREND_LEG_SIGNATURE_FACTOR, PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES,
    WEAK_ZHUANG_HEAT_MIN_ACT30_BNB,
    SPIKE_LEG_SIGNATURE_RE, STRAIGHT_DUMP_POLICY_KEY, BUY_TICK_ARM_POLICY_KEY,
    STALL_QUIET_HOLD_DEFAULTS,
    ACTIVITY_HOLD_DEFAULTS,
    resolveSellGateActivation, evaluateSellGateArms, decideSellGateLayer,
    summarizeSellGateLayer, buildSellGateLayerSection, judgeSellGateLayer,
};
