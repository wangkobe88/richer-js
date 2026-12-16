/**
 * 卖出点位类型辨别（sellPointType / SPT2，2026-11-29 用户裁定「也给卖出制定一个 point Type……
 * 对卖出的信号进行分类，分类之后再对应不同的门控」）——卖信号链路三层的②判断层，
 * 与买入侧 point-type-router.js 逐项同形：
 *
 *   ① 卖出触发层——卖腿 condition（策略包）决定是否触发；
 *   ② 判断层——同一份卖出时刻因子表归类「卖出点位类型」，类型 policy 即本信号的门激活集；
 *   ③ 卖出过滤门层——每个卖信号恒算全部门（core/sell-gate-layer.js），未激活的门算了只展示不拦。
 *
 * 三层分开优化（用户裁定「触发是触发，point Type 分类是分类，门控是门控」）：触发改策略包
 * 卖腿、分类改本注册表阶梯、门控改类型 policy 或门判据——互不牵连。**门控配置不进策略
 * 实体**：策略包里的卖腿只有触发条件，不绑定类型。无包级模块键（用户裁定「代码侧注册表
 * 恒生效」）：卖出类型不依赖 modules 声明，策略包零改动。
 *
 * SPT2＝按**市值区间**五档（2026-11-29 用户裁定「由基于『自己盈利多少』改为不同的市值区间……
 * 因子表达式使用 BNB 市值，但是备注中补充一下美元市值」）：
 *
 *   SPT6（2026-12-15 用户看实盘 b2f2c713 票 0x0e13…7777 后的建议「这个票……如果市值过了 40 BNB，
 *   我的建议是不因为 famous 等阻挡卖出，因为价格已经足够高了」）：最前加「极高市值 >= 40 BNB」一档
 *   （market_maker_loss 之后、ultra_cap 之前）——famous / 聪明钱 / 机器三个在场门不激活（skip），
 *   强下跌趋势线沿用超高档 30s·30%（只放开在场门，其余门照旧）。
 *   **SPT6 续二（2026-12-16 用户「300s 直观上感觉还是有点长……我其实希望放行的，是代币刚发布不久，大型 fomo
 *   后形成的尖刺。你再分析下看看，是不是短一点好」→ 用户选定「首达 40 时票龄 ≤ 180 秒」）**：
 *   mega_cap 判据子句 = `tokenAgeAtMcap40Sec <= 180`（FA 键=首次达到 40 BNB 市值〔最高价×totalSupply〕时的
 *   token 年龄秒数〔ts − createdAtMs〕，写一次锁存；从未到达=null）——只有「刚发布 180 秒内就冲到 40 BNB」
 *   的持仓在信号时刻市值仍 ≥40 时归 mega_cap；首达票龄 > 180s / 未到达 → 不命中 → 回落 ultra_cap（原规则）。
 *   用户确认：信号时市值回落 <40 → 不豁免（照落 ultra_cap）。SPT6 续一（`secToMcap40AfterEntry <= 300`，
 *   买入后首达）已被本次取代（键删除）。
 *   **SPT6 续三（2026-12-16 用户「这个策略是只针对做市票的吗？上涨占住臂应该不被影响才对」）**：
 *   mega_cap 判据加做市买入类型约束 `(${marketMakerBuyTypeCondition()})`（与 market_maker_loss 档同款）——
 *   只有做市系买入票（强势做市币 / 普通做市币 / 早买待确认）在市值 ≥40 ∧ 首达票龄 ≤180 时命中；
 *   其它买入类型（高点站住 high_hold_retail / 持续上涨 等）无论市值票龄如何都落 ultra_cap 原规则（在场门照拦）。
 *
 *   档位     判据（FA marketCap，BNB）   ≈美元（745 USD/BNB，只作备注）   门控
 *   极高     >= 40                       >= $29.8K   价格已经足够高        不被在场门拦（三在场门 skip）+ 强下跌趋势（30s·30%）
 *   超高     >= 27                       $20.1K~$29.8K 基本确认金狗       famous+聪明钱+机器在场门拦 + 强下跌趋势（30s·30%）
 *   高       >= 13.4                     $10K~$20K   已经大涨             同上 + 强下跌趋势（30s·20%）
 *   中等     >= 8.1                      $6K~$10K    小涨幅               只被 famous 在场拦 + 强下跌趋势（15s·15%，短线涨/主动买占优时过滤）
 *   低       >= 6                        $4.5K~$6K   尚未脱离地面         不被在场门拦；下跌止损不过滤（含短腿快跌 F）
 *   地板     兜底（< 6 或市值不可得）      < $4.5K    接近发行价           同上
 *   （全部类型）低活跃度断流过滤门**缺省关闭**（续二引擎 A/B 两模式皆负；显式写参数才启用——买入点位前 30s 成交额
 *    <0.49 BNB ∧ 断流时价格未跌 → 过滤断流信号，参数见 STALL_QUIET_HOLD_DEFAULTS）；实验级可逐类型覆盖
 *    config.sellPointTypes.policy（resolveSellPointTypePolicyOverride）
 *   （全部类型）活跃度尚在不小亏离场门**缺省关闭**（续三引擎 A/B 否证；显式写参数才启用——下跌止损腿 ∧ 卖出评估时刻
 *    近 30s 成交额 ≥0.49 BNB ∧ 浮盈在 0~−10% → 过滤，参数见 ACTIVITY_HOLD_DEFAULTS）
 *
 * T265 续二（2026-11-30 用户看基线实验逐票复盘后的反馈修正）：卖腿「菜单」= 下跌止损 A（15s·15%）/ B（深跌 ≥25%
 * 不看腿龄）/ F（短腿 5s·15%——只缩腿龄不降深度，续二定稿；主包 v80 追加）；各市值档接纳哪些腿由本类型强度线决定——
 *   低 / 地板：**不设强度线**（门不激活）= 三条下跌止损腿都放行（要的是快：「对于低市值代币，下跌腿
 *   可能 15 秒有点长」「卖出信号发出偏晚，已经没垫背的才卖」；B 的「深跌不看腿龄」原意保留）；
 *   中等：15s·15% + blockIfUptrend（F 被过滤；A/B 须短线不在涨、主动买不占优）；
 *   高 / 超高：30s·20% / 30s·30%（F 与未满 30s 的 A/B 都被过滤——「B 是否受管」仍待用户裁定）。
 *
 * T269（2026-11-30 用户看缺省臂实验逐票复盘的两条裁定）：
 *   ① **冲高落袋腿不受在场门拦**（「这种快速拉升点位，要卖一张卡」；Gigacz 0x6aa1…7777 +82s 尖刺上涨腿触发、被 famous_hold 拦下）：
 *      policy.spikeExempt='active'——引擎 A/B 集合窗 ROI 15.16% → 15.47%（+0.31pt / +0.2046 B，变好 8 / 变差 5，
 *      变差 5 张全是毕业级大赢家被提前卖 1~3 卡）。**缺省关闭**（五档注册表皆未列；曾短暂设为三档缺省启用，用户看完
 *      数据后裁定「都不开」——2026-11-30）；启用=类型 policy 或实验级覆盖显式写 'active'。
 *   ② 直线砸盘腿不过强下跌趋势门（「这种作弊倾向的直线砸盘，不要被强下跌趋势门过滤」；牛牛 0x115f…7777）：强度线可选键
 *      dumpDropPct——**缺省关闭**（引擎 A/B −0.48pt / −0.3144 B，变好 3 / 变差 4：同样的形状在强势票上是洗盘，
 *      TEMIR +49% → +188%、阿丑 +219% → 毕业 +546%、宝宝咪 +160% → +221% 都被提前卖出）。
 *
 * T265 续三（2026-11-30 用户裁定「『中等市值卖早了』，如果活跃度失去了，我认为卖了也对，但是活跃度尚在则不应该接受
 * 小亏离场」）：第八门「活跃度尚在不小亏离场」——policy.activityHold = {minActBnb30s, maxLossPct}（对象维度，
 * 缺席=不激活；判据在 core/sell-gate-layer.js）：下跌止损腿 ∧ 卖出评估时刻近 30s 成交额 ≥0.49 BNB ∧ 浮盈在 0~−10% →
 * 下跌止损信号过滤（活跃度失去或亏得更多=照常放行）。**缺省关闭（五档皆未列）**——续三引擎 A/B 否证：只开中等市值
 * −0.14pt（变好 0 / 变差 4）、全类型 −0.43pt（9 / 35）；「活跃度尚在」按成交总额算，识别出的多是单边出货进行中，
 * 被拦后约 20s 价格继续跌到 −13% 才放行。启用须类型 policy 或实验级覆盖显式写参数（clone --sell-policy）。
 *
 * 低位回涨门五档全激活（用户裁定）——它不是「大户在场」类门：低位回涨=
 * 「这是买点不卖」，且只可能在地板/低市值档命中。
 *
 * 第六门「强下跌趋势」（T265 续，2026-11-30 用户裁定「给高市值增加一个『强下跌趋势』的因子门，
 * 如果这个门检测到下跌趋势不够，那么就把这个信号过滤掉。还是维持 信号触发是触发，过滤是
 * 过滤的原则」）：policy.strongDowntrend = {minLegSec, minDepthPct}（本类型的下跌强度线）——
 * 下跌止损腿（condition 引用 fallLegSec）的卖信号须 `fallLegSec >= minLegSec ∧ fallLegDepthPct >=
 * minDepthPct` 才放行，不够强就过滤（判据在 core/sell-gate-layer.js）。现行初值：高市值 30s·20%、
 * 超高市值 30s·30%（用户原话里的三条强度线 30s·20%/25%/30%）；中等市值 15s·15% + blockIfUptrend
 * （T265 续二）；低/地板未设=不激活。线值是待调初值，由用户看回测数据后逐档调整。
 *
 * 线的依据（集合 090d2d6d：382 张成交票 / 725 条卖信号，全档交易台账 T261）：
 *   - 入场市值 p5~p95 = 6.0~9.1（中位 7.5）→ 入场基本落在「低市值」档；6.0 以下 = 跌回发行价
 *     附近（flap 发行市值 5.546 BNB、four.meme 4.496 BNB）；
 *   - 晋级概率：到 27 的票 84% 最终 ≥ 6× 发行（+500%，金狗线）；到 20 的 55%；到 13.4 的票
 *     64% 最终 ≥ 3× 发行（到 10 的只有 35%）——27=「基本确认」，33.3（恰 6×）才是「已确认」；
 *   - 8.1 / 13.4 / 27 是现行卖腿已有的市值线，口径统一。
 *
 * SPT1（T260 初版，按浮盈 / 现价较发行价四类，与旧链逐位等价的最小切分）已被本案取代：
 * 实验配置 famousHold.minProfitPct / almostLaunchPct 自 SPT2 起**不再参与卖出门控**（只留在
 * 归一化与旧 info 里）。这是行为变更而非重构——按「门效果必须引擎 A/B」验收。
 *
 * 每类型带 `active` 布尔；实验级覆盖 config.sellPointTypes.active = {类型 id: 布尔}（T242 对应物：
 * resolveSellPointTypeOverride / effectiveSellPointTypeActive；normal 兜底不可停用）。未激活
 * 类型 = 分类跳过，信号回落后续类型——注意这会改变其信号的门控（落到后续类型的 policy），
 * 是按类型做 A/B 的杠杆，不是纯留痕开关。
 */
'use strict';

const { ConditionEvaluator } = require('../strategies/ConditionEvaluator');
const { marketMakerBuyTypeCondition } = require('./market-maker-types');

const SELL_POINT_TYPE_VERSION = 'SPT6'; // SPT6=新增「极高市值（价格已经足够高）」最前市值档（marketCap >= 40：famous/聪明钱/机器三个在场门不激活，强下跌线沿用超高档 30s·30%；2026-12-15 用户裁定「如果市值过了 40 BNB，不因为 famous 等阻挡卖出，因为价格已经足够高了」）；SPT5=「做市币止损」档认三个做市买入类型（T319 续二 2026-12-15 落地：+ 做市币-早买待确认 mm_early_confirm——确认后就是做市币仓位；清单单一真相源 market-maker-types.js；对存量输入逐位等价于 SPT4）；SPT4=「做市币止损」档认两个做市买入类型（T313 2026-12-10 做市识别两版并存：boughtByPointType ∈ {强势做市币 market_maker_rhythm_pit, 普通做市币 market_maker_regular_pit}——清单单一真相源 market-maker-types.js；对存量输入〔买入类型不是新类型〕逐位等价于 SPT3）；SPT3=加「做市币止损」首档（boughtByPointType==market_maker_rhythm_pit ∧ profitPercent<=-25 → 大户在场门不拦，2026-12-04 用户「给做市币单独卖出 point Type」+「只把输家划分进来」+「亏损比例 ≤-25 + 确认窗」）；浅亏/洗盘 <25% 走市值档照常护盘；SPT2=市值五档（2026-11-29 用户裁定）；SPT1=浮盈/发行价四类（T260 初版）

/** SPT6 续二（2026-12-16 用户「300s 还是有点长……希望放行的是代币刚发布不久，大型 fomo 后形成的尖刺」→
 *  选定「首达 40 时票龄 ≤ 180 秒」）：mega_cap 只覆盖「首次达到 40 BNB 市值发生在代币创建后 ≤ 本秒数」的
 *  持仓（FA 键 `tokenAgeAtMcap40Sec` = 首次到达 megaCapBnb 市值〔最高价×totalSupply〕时 token 年龄秒数；
 *  从未到达=null）。180 秒（3 分钟）= 用户裁定。首达票龄超线 / null → 条件恒 false 不命中 → 回落 ultra_cap。 */
const MEGA_CAP_FIRST_REACH_MAX_AGE_SEC = 180;
/** 市值线（BNB 市值 = FA `marketCap` = 现价 BNB × totalSupply，T84 量纲；改线须同步台账 T261） */
const SELL_CAP_LINES = Object.freeze({
    megaCapBnb: 40,    // 极高：2026-12-15 用户裁定「如果市值过了 40 BNB，不因为 famous 等阻挡卖出，因为价格已经足够高了」
    ultraCapBnb: 27,   // 超高：到线的票 84% 最终 ≥ 6× 发行
    highCapBnb: 13.4,  // 高：到线的票 64% 最终 ≥ 3× 发行
    midCapBnb: 8.1,    // 中等：入场市值 p75（8.16）附近；现行卖腿 P11 族市值线
    lowCapBnb: 6.0,    // 低：入场市值 p5（6.01）；flap 发行市值 +8%
});

/** 美元备注换算率（T84 换算率 745 USD/BNB）——**只用于展示备注**，判据一律 BNB 市值 */
const SELL_CAP_USD_PER_BNB = 745;

/** BNB 市值 → 美元备注（一位小数、去尾零） */
function sellCapUsdNote(bnb) {
    const k = Math.round(bnb * SELL_CAP_USD_PER_BNB / 100) / 10;
    return `$${k}K`;
}

/** policy 维度（维度=卖出过滤门注册表的 policyKey；注册表类型 policy 与实验级 policy 覆盖同口径）：
 *  - 开关维度（famousHold/smartHold/machineHold/recoveryHold/stallQuietHold）：值 'skip'=本类型
 *    不激活该门；未列出 = 激活（实验级覆盖另可写 'active' 显式取消注册表的 skip）。改值域此处+头注同步。
 *  - 对象维度（在场=激活、缺席=不激活；形状由 validatePolicyDims 单独校验，不进开关值域）：
 *      strongDowntrend {minLegSec>0, minDepthPct>0[, blockIfUptrend:布尔][, blockIfBuyTick:布尔][, dumpDropPct>0且<100]}
 *                      第六门「强下跌趋势」本类型判据——三部分任写其一即激活：强度线两键（同在同缺）/ blockIfUptrend
 *                      （T265 续二：短线在涨 chg5Pct>0 或 10s 主动买>卖 → 过滤）/ blockIfBuyTick（T270：最近一笔 tick 是买入
 *                      → 过滤）；dumpDropPct=T269 直线砸盘豁免（腿内任意 3 秒跌幅 ≥ 此值 → 整门不过滤；未写=不豁免，缺省关闭）。
 *                      **T270（2026-11-30 用户「下跌止损……至少不要卖在『买入』点位/价格超短期上涨上」）：强度线两键可同缺**——
 *                      未设强度线的类型（低 / 地板市值）可只写过滤臂 `{blockIfUptrend:true, blockIfBuyTick:true}`；注册表五档
 *                      皆未写 blockIfBuyTick、低 / 地板仍未列 strongDowntrend = **缺省关闭**（启用与否以引擎 A/B 裁定）
 *      stallQuietHold  {lowActBnb30s?, maxDrawdownPct?, mode?, extendIdleSec?}   第七门「低活跃度断流过滤」
 *                      本类型参数（缺键取 STALL_QUIET_HOLD_DEFAULTS）——**对象维度缺席 = 不激活**（与
 *                      strongDowntrend 同款：该门 A/B 否证，缺省关闭；启用须显式写参数）
 *      spikeExempt     'active' | 'skip'   T269 冲高落袋腿豁免在场门（'active'=famous/聪明钱/机器三在场门不拦尖刺上涨 1 卡腿；
 *                      'skip' / 未列=不豁免，照常受拦；注册表五档皆未列=缺省关闭）——开关维度，不是门
 *                      （不出现在类型卡门 chips 里）
 *      activityHold    {minActBnb30s?, maxLossPct?}   第八门「活跃度尚在不小亏离场」本类型参数（缺键取
 *                      ACTIVITY_HOLD_DEFAULTS）——对象维度缺席 = 不激活（**缺省关闭**，五档皆未列；续三 A/B 否证） */
const SELL_POLICY_VALUE_DOMAIN = {
    famousHold: ['skip'],
    smartHold: ['skip'],
    machineHold: ['skip'],
    recoveryHold: ['skip'],
    stallQuietHold: ['skip'],
    // T269：'active'=冲高落袋腿（尖刺上涨 1 卡）不受 famous/聪明钱/机器在场门拦；'skip'/未列=照常受拦
    // （注册表五档皆未列=缺省关闭——引擎 A/B +0.31pt 但用户裁定不开；低 / 地板市值在场门本就不激活）
    spikeExempt: ['skip'],
};

/** 第六门「强下跌趋势」各类型强度线（T265 续起；T265 续二 2026-11-30 用户反馈后中等市值补线——待用户按回测数据逐档调整）：
 *  下跌止损腿的卖信号须 腿龄 ≥ minLegSec ∧ 腿内跌幅 ≥ minDepthPct 才放行。
 *    极高 / 超高 / 高：比腿更严（30s·30% / 30s·30% / 30s·20%——赢家正常回撤不当趋势结束；极高市值档 SPT6 只放开在场门，强下跌线沿用超高档）
 *    中等：=A 腿线 15s·15% + blockIfUptrend（「卖出的时候不能是买入/或者短线上涨趋势」——短线涨 / 主动买占优时过滤）
 *    低 / 地板：**不设**（类型 policy 不带 strongDowntrend=门不激活——三条下跌止损腿都放行，要的是快）
 *  T270（2026-11-30 用户看实验 4fba02a1 票 0xb96de1cf…7777：「下跌止损……在 debounce 的时候，价格已经开始回升了。
 *  给下跌止损带上一些限制吧，至少不要卖在『买入』点位/价格超短期上涨上」）：第六门加过滤臂 blockIfBuyTick（最近一笔 tick
 *  是买入 → 过滤），且强度线两键可同缺——低 / 地板市值可经实验级覆盖只开过滤臂：`--sell-policy '{"*":{"strongDowntrend":
 *  {"blockIfUptrend":true,"blockIfBuyTick":true}}, "mid_cap":{"strongDowntrend":{"minLegSec":15,"minDepthPct":15,"blockIfUptrend":true,
 *  "blockIfBuyTick":true}}, …}`（对象维度整体覆盖，设了强度线的三档须整条重写）。**注册表缺省不变**（未列=关）。
 *  同案的另一半在触发层：零证据到上限的强制 fire 按陈旧快照卖——由策略包确认窗上限（maxWaitMs）承担，不在本注册表。 */
const STRONG_DOWNTREND_LINES = Object.freeze({
    mega_cap: Object.freeze({ minLegSec: 30, minDepthPct: 30 }),
    ultra_cap: Object.freeze({ minLegSec: 30, minDepthPct: 30 }),
    high_cap: Object.freeze({ minLegSec: 30, minDepthPct: 20 }),
    mid_cap: Object.freeze({ minLegSec: 15, minDepthPct: 15, blockIfUptrend: true }),
});

/** 第七门「低活跃度断流过滤」模式（T265 续二 2026-11-30 用户裁定「增加一个低活跃度代币断流信号过滤门，如果代币在
 *  买入点位之前，活跃度就很低，那么它的断流在价格基本不降的前提下，就要宽松些。价格不降低直接过滤断流信号
 *  （或者只接纳时间更长的断流卖出，需要数据支持），价格如果降低明显，则接受断流卖出」）：
 *    filter = 价格未跌即过滤（断流不再触发卖出，直到价格跌或别的腿触发）
 *    extend = 只接纳更长的断流（idle ≥ extendIdleSec 才放行） */
const STALL_QUIET_HOLD_MODES = Object.freeze(['filter', 'extend']);

/** 第七门缺省参数（启用该门时，类型 policy.stallQuietHold 未写的键取本值；未启用时原始判定也按本值算、只展示不拦）：
 *  lowActBnb30s=买入点位时刻前 30s 成交额低于此值=「买入前活跃度就很低」（=买入侧 activity_mid 类型线 0.49
 *  BNB/30s，≈1 BNB/分钟；未锁存=null=证据不足不生效）；maxDrawdownPct=「价格基本不降」=距买入后峰值回撤 ≤3%；
 *  extendIdleSec=extend 模式下放行所需的断流时长（缺省 120s=断流腿线 55s 的约 2 倍——须 > 腿线才有「更长」含义）。
 *  ⚠filter 模式无上界：买入前低活跃 ∧ 价格一直不跌 ∧ 再无足额成交的票会一直持有（实盘=占仓到人工处置） */
const STALL_QUIET_HOLD_DEFAULTS = Object.freeze({ lowActBnb30s: 0.49, maxDrawdownPct: 3, mode: 'filter', extendIdleSec: 120 });

/** 第八门「活跃度尚在不小亏离场」缺省参数（T265 续三；类型 policy.activityHold 未写的键取本值）：
 *  minActBnb30s=卖出评估时刻近 30s 成交额 ≥ 此值=「活跃度尚在」（=买入侧 activity_mid 线 0.49 BNB/30s，与第七门同一把尺；
 *  缺证据 null=不算尚在）；maxLossPct=「小亏」上界——浮盈在 (−maxLossPct, 0) 才拦，亏得更多=下跌止损照常放行
 *  （硬止损 −30 仍是兜底） */
const ACTIVITY_HOLD_DEFAULTS = Object.freeze({ minActBnb30s: 0.49, maxLossPct: 10 });

/** 「不被大户在场门拦」policy（低 / 地板 / 极高（SPT6）共用语义；各自独立字面量防共享引用） */
const NO_PRESENCE_HOLD = () => ({ famousHold: 'skip', smartHold: 'skip', machineHold: 'skip' });

/**
 * 类型注册表（有序=优先级阶梯，首匹配胜出；normal 兜底恒在末位）。
 * condition 读注册表市值线；每条带 note（美元备注，随分类产物落 metadata.sellPointType.note）。
 */
const SELL_POINT_TYPES = [
    {
        id: 'market_maker_loss',
        active: true,
        label: '做市币止损',
        condition: () => `(${marketMakerBuyTypeCondition()}) AND profitPercent <= -25`,
        note: '买入点位类型=做市币（强势做市币 / 普通做市币 / 早买待确认）∧ 亏损比例 ≥25%——大户在场门（famous/聪明钱/机器）不拦（亏过 25% 大概率做市者已跑）',
        // SPT3：只圈「亏损 ≥25%」的做市票（浅亏/洗盘 <25% 不卖、护赢家）；深亏（≥25%）→ 大户在场门不拦
        policy: { ...NO_PRESENCE_HOLD() },
    },
    {
        id: 'mega_cap',
        active: true,
        label: '极高市值（价格已经足够高）',
        // SPT6 续二（2026-12-16 用户选定「首达 40 时票龄 ≤ 180 秒」——代币刚发布不久 fomo 冲出的尖刺才豁免）：
        // 首达 40 BNB 时 token 年龄 ≤ 180 秒才归本档；后期才到 / 从未到达（null 比较恒 false）→ 回落 ultra_cap
        // SPT6 续三（2026-12-16 用户「这个策略是只针对做市票的吗？上涨占住臂应该不被影响才对」）：
        // 只认做市系买入票（marketMakerBuyTypeCondition，与 market_maker_loss 档同款）——其他买入类型
        // （高点站住 / 持续上涨 等）即使市值 ≥40 ∧ 首达票龄 ≤180 也不命中 → 落 ultra_cap 原规则
        condition: () => `(${marketMakerBuyTypeCondition()}) AND marketCap >= ${SELL_CAP_LINES.megaCapBnb} AND tokenAgeAtMcap40Sec <= ${MEGA_CAP_FIRST_REACH_MAX_AGE_SEC}`,
        note: `≥ ${SELL_CAP_LINES.megaCapBnb} BNB ≈ ${sellCapUsdNote(SELL_CAP_LINES.megaCapBnb)}`,
        // SPT6（2026-12-15 用户裁定「如果市值过了 40 BNB，不因为 famous 等阻挡卖出，因为价格已经足够高了」）：
        // 市值足够高 = 浮盈已经够厚，不再等大户先走——famous / 聪明钱 / 机器三个在场门不激活（skip）；
        // 强下跌趋势线沿用超高档 30s·30%（其余门照旧：未列 = 激活）
        policy: { ...NO_PRESENCE_HOLD(), strongDowntrend: STRONG_DOWNTREND_LINES.mega_cap },
    },
    {
        id: 'ultra_cap',
        active: true,
        label: '超高市值（基本确认金狗）',
        condition: () => `marketCap >= ${SELL_CAP_LINES.ultraCapBnb}`,
        note: `${SELL_CAP_LINES.ultraCapBnb} ~ ${SELL_CAP_LINES.megaCapBnb} BNB ≈ ${sellCapUsdNote(SELL_CAP_LINES.ultraCapBnb)} ~ ${sellCapUsdNote(SELL_CAP_LINES.megaCapBnb)}`,
        // 全门激活（未列出的维度 = 该门激活）+ 强下跌趋势门（下跌止损信号须 ≥30s ∧ ≥30%）
        policy: { strongDowntrend: STRONG_DOWNTREND_LINES.ultra_cap },
    },
    {
        id: 'high_cap',
        active: true,
        label: '高市值（已经大涨）',
        condition: () => `marketCap >= ${SELL_CAP_LINES.highCapBnb}`,
        note: `${SELL_CAP_LINES.highCapBnb} ~ ${SELL_CAP_LINES.ultraCapBnb} BNB ≈ ${sellCapUsdNote(SELL_CAP_LINES.highCapBnb)} ~ ${sellCapUsdNote(SELL_CAP_LINES.ultraCapBnb)}`,
        // 全门激活 + 强下跌趋势门（下跌止损信号须 ≥30s ∧ ≥20%）
        policy: { strongDowntrend: STRONG_DOWNTREND_LINES.high_cap },
    },
    {
        id: 'mid_cap',
        active: true,
        label: '中等市值（小涨幅）',
        condition: () => `marketCap >= ${SELL_CAP_LINES.midCapBnb}`,
        note: `${SELL_CAP_LINES.midCapBnb} ~ ${SELL_CAP_LINES.highCapBnb} BNB ≈ ${sellCapUsdNote(SELL_CAP_LINES.midCapBnb)} ~ ${sellCapUsdNote(SELL_CAP_LINES.highCapBnb)}`,
        // 只被 famous 在场拦（用户裁定「中等市值只被 famous 临近买入 block」）+ 强下跌趋势门
        // （=腿线 15s·15%；短线涨 / 主动买占优时过滤）
        // T265 续三：第八门「活跃度尚在不小亏离场」**缺省关闭**（续三引擎 A/B 否证：只开中等市值 −0.14pt、变好 0 / 变差 4——
        // CCTV −0.2% 被拦后 −24.7%、SXSI −7.9% → −25.1%、八嘎狗 −0.6% → −9.0%）；启用须显式写 activityHold 参数
        policy: { smartHold: 'skip', machineHold: 'skip', strongDowntrend: STRONG_DOWNTREND_LINES.mid_cap },
    },
    {
        id: 'low_cap',
        active: true,
        label: '低市值（尚未脱离地面）',
        condition: () => `marketCap >= ${SELL_CAP_LINES.lowCapBnb}`,
        note: `${SELL_CAP_LINES.lowCapBnb} ~ ${SELL_CAP_LINES.midCapBnb} BNB ≈ ${sellCapUsdNote(SELL_CAP_LINES.lowCapBnb)} ~ ${sellCapUsdNote(SELL_CAP_LINES.midCapBnb)}`,
        // 不被在场门拦；不设强下跌线=下跌止损（A/B/F）不过滤（T265 续二：低市值要的是快）
        policy: { ...NO_PRESENCE_HOLD() },
    },
    {
        id: 'normal',
        active: true,
        label: '地板市值（接近发行价）',
        condition: null,
        // 兜底：低于低市值线，或 marketCap 不可得（totalSupply 缺失 → 0 / null）——
        // 条件表达式对 0 / null 比较恒假，自然落本档，不受在场门拦（fail-open 方向与原 pp 尺一致）
        note: `< ${SELL_CAP_LINES.lowCapBnb} BNB ≈ ${sellCapUsdNote(SELL_CAP_LINES.lowCapBnb)} 以下（或市值不可得）`,
        // 不被在场门拦；不设强下跌线=下跌止损（A/B/F）不过滤（T265 续二）
        policy: { ...NO_PRESENCE_HOLD() },
    },
];

/** 类型判据文本（注册表市值线代入后的表达式原文；normal=null）——web 注册表接口与 AST 缓存键共用 */
function sellPointTypeConditionText(type) {
    if (!type || type.condition == null) return null;
    const text = type.condition();
    return typeof text === 'string' ? text : null;
}

// ── 内部：condition 一次性解析缓存（evaluator 无缓存，模块级 Map 防每信号重解析）──
const _evaluator = new ConditionEvaluator();
const _astCache = new Map();
function _astOf(type) {
    const text = sellPointTypeConditionText(type);
    let ast = _astCache.get(text);
    if (ast === undefined) {
        ast = _evaluator.parseCondition(text);
        _astCache.set(text, ast);
    }
    return ast;
}

// condition 引用因子提取（快照用——标识符 token ∩ 传入因子键集）
const _refCache = new Map();
function _refsOf(type) {
    let refs = _refCache.get(type.id);
    if (refs === undefined) {
        const text = sellPointTypeConditionText(type) || '';
        refs = [...new Set((text.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [])
            .filter((t) => !['AND', 'OR', 'IS', 'NOT', 'NULL'].includes(t)))];
        _refCache.set(type.id, refs);
    }
    return refs;
}

/**
 * 启动防线（三防线同款）：全类型 condition 跑 validateCondition——未知因子/语法 throw
 * 拒启（绝不静默恒真/恒假）。引擎 _initFactorSellFilter 在卖出过滤启用时调用。
 * @param {Iterable<string>} factorKeys - FA getFactorKeys() 产物
 */
/**
 * policy 维度逐键校验+归一（注册表类型 policy 与实验级 policy 覆盖同一出口；纯函数）。
 * @param {Object} dims - {维度: 值}
 * @param {string} where - 报错定位串（如 `类型 ultra_cap policy` / `实验 config.sellPointTypes.policy.mid_cap`）
 * @returns {Object} 归一后的新对象（逐键拷贝；原对象不动）
 * @throws {Error} 非对象 / 未知维度 / 值域外 / 对象维度形状非法
 */
function validatePolicyDims(dims, where) {
    if (!dims || typeof dims !== 'object' || Array.isArray(dims)) {
        throw new Error(`[sellPointType] ${where} 须为对象 {维度: 值}，实际 ${JSON.stringify(dims)}`);
    }
    const out = {};
    for (const dim of Object.keys(dims)) {
        const v = dims[dim];
        if (dim === 'strongDowntrend') {
            if (v === 'skip') { out[dim] = 'skip'; continue; }
            // 对象维度（第六门）：非法线静默生效=门形同虚设或恒拦，拒启。
            // T270（2026-11-30 用户「下跌止损……至少不要卖在『买入』点位/价格超短期上涨上」）：强度线两键**可同缺**——
            // 未设强度线的类型（低 / 地板市值）也能只启用过滤臂；两键须同在同缺（只写一个=静默半条线，拒启）；
            // 强度线与两条过滤臂至少写一条（全无=「激活但永不命中」的空门，拒启）；两臂显式 false 不算写
            const num = (x) => typeof x === 'number' && Number.isFinite(x);
            const hasLeg = !!v && typeof v === 'object' && !Array.isArray(v) && v.minLegSec !== undefined;
            const hasDepth = !!v && typeof v === 'object' && !Array.isArray(v) && v.minDepthPct !== undefined;
            const hasLine = hasLeg && hasDepth && num(v.minLegSec) && v.minLegSec > 0 && num(v.minDepthPct) && v.minDepthPct > 0;
            // 强度线两键同缺（都 undefined）或同在且合法——只写一个 / 写了非法值（null / 0 / 字符串）都拒启
            const lineShapeOk = (hasLeg === hasDepth) && (!hasLeg || hasLine);
            const hasArm = !!v && typeof v === 'object' && !Array.isArray(v)
                && (v.blockIfUptrend === true || v.blockIfBuyTick === true);
            if (!v || typeof v !== 'object' || Array.isArray(v)
                || !lineShapeOk
                || Object.keys(v).some((k) => !['minLegSec', 'minDepthPct', 'blockIfUptrend', 'blockIfBuyTick', 'dumpDropPct'].includes(k))
                || (v.blockIfUptrend !== undefined && typeof v.blockIfUptrend !== 'boolean')
                || (v.blockIfBuyTick !== undefined && typeof v.blockIfBuyTick !== 'boolean')
                // T269 直线砸盘豁免线：真数 >0 且 <100（0/负数=静默关闭、≥100=恒不豁免——都拒启）
                || (v.dumpDropPct !== undefined && !(num(v.dumpDropPct) && v.dumpDropPct > 0 && v.dumpDropPct < 100))
                || !(hasLine || hasArm)) {
                throw new Error(`[sellPointType] ${where}.strongDowntrend 非法：须为 {minLegSec>0, minDepthPct>0[, blockIfUptrend:布尔][, blockIfBuyTick:布尔][, dumpDropPct>0且<100]}（强度线两键同在同缺）`
                    + ` 或未设强度线时 {blockIfUptrend:true [, blockIfBuyTick:true][, dumpDropPct>0且<100]} / {blockIfBuyTick:true [, …]}（至少写一条过滤臂）或 'skip'，实际 ${JSON.stringify(v)}`);
            }
            out[dim] = {
                ...(hasLine ? { minLegSec: v.minLegSec, minDepthPct: v.minDepthPct } : {}),
                ...(v.blockIfUptrend !== undefined ? { blockIfUptrend: v.blockIfUptrend } : {}),
                ...(v.blockIfBuyTick !== undefined ? { blockIfBuyTick: v.blockIfBuyTick } : {}),
                ...(v.dumpDropPct !== undefined ? { dumpDropPct: v.dumpDropPct } : {}),
            };
            continue;
        }
        if (dim === 'activityHold') {
            if (v === 'skip') { out[dim] = 'skip'; continue; }
            const num = (x) => typeof x === 'number' && Number.isFinite(x);
            if (!v || typeof v !== 'object' || Array.isArray(v)
                || Object.keys(v).some((k) => !['minActBnb30s', 'maxLossPct'].includes(k))
                || (v.minActBnb30s !== undefined && !(num(v.minActBnb30s) && v.minActBnb30s > 0))
                || (v.maxLossPct !== undefined && !(num(v.maxLossPct) && v.maxLossPct > 0 && v.maxLossPct < 100))) {
                throw new Error(`[sellPointType] ${where}.activityHold 非法：须为 {minActBnb30s>0?, maxLossPct>0且<100?} 或 'skip'，实际 ${JSON.stringify(v)}`);
            }
            out[dim] = { ...(v.minActBnb30s !== undefined ? { minActBnb30s: v.minActBnb30s } : {}), ...(v.maxLossPct !== undefined ? { maxLossPct: v.maxLossPct } : {}) };
            continue;
        }
        if (dim === 'stallQuietHold') {
            if (v === 'skip') { out[dim] = 'skip'; continue; }
            if (!v || typeof v !== 'object' || Array.isArray(v)) {
                throw new Error(`[sellPointType] ${where}.stallQuietHold 非法：须为 {lowActBnb30s?, maxDrawdownPct?, mode?, extendIdleSec?} 或 'skip'，实际 ${JSON.stringify(v)}`);
            }
            const o = {};
            for (const k of Object.keys(v)) {
                const val = v[k];
                const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
                if (k === 'lowActBnb30s' || k === 'maxDrawdownPct') {
                    if (!isNum(val) || val < 0) throw new Error(`[sellPointType] ${where}.stallQuietHold.${k} 非法值 ${JSON.stringify(val)}（须有限数 ≥0）`);
                } else if (k === 'extendIdleSec') {
                    if (!isNum(val) || val <= 0) throw new Error(`[sellPointType] ${where}.stallQuietHold.extendIdleSec 非法值 ${JSON.stringify(val)}（须有限数 >0）`);
                } else if (k === 'mode') {
                    if (!STALL_QUIET_HOLD_MODES.includes(val)) throw new Error(`[sellPointType] ${where}.stallQuietHold.mode 非法值 "${val}"（可用：${STALL_QUIET_HOLD_MODES.join('/')}）`);
                } else {
                    throw new Error(`[sellPointType] ${where}.stallQuietHold 携带未知键 "${k}"（仅支持 lowActBnb30s/maxDrawdownPct/mode/extendIdleSec）`);
                }
                o[k] = val;
            }
            out[dim] = o;
            continue;
        }
        if (!SELL_POLICY_VALUE_DOMAIN[dim]) {
            throw new Error(`[sellPointType] ${where} 携带未知维度 ${dim}`);
        }
        if (typeof v !== 'string' || !([...SELL_POLICY_VALUE_DOMAIN[dim], 'active'].includes(v))) {
            throw new Error(`[sellPointType] ${where}.${dim} 非法值 "${v}"（可用：${[...SELL_POLICY_VALUE_DOMAIN[dim], 'active'].join('/')}）`);
        }
        out[dim] = v;
    }
    return out;
}

/**
 * 启动防线（三防线同款）：全类型 condition 跑 validateCondition——未知因子/语法 throw
 * 拒启（绝不静默恒真/恒假）+ 全类型 policy 逐维校验（含无判据的 normal 兜底）。
 * 引擎 _initFactorSellFilter 在卖出过滤启用时调用。
 * @param {Iterable<string>} factorKeys - FA getFactorKeys() 产物
 */
function assertSellPointTypesValid(factorKeys) {
    const known = new Set(factorKeys);
    for (const type of SELL_POINT_TYPES) {
        if (typeof type.active !== 'boolean') {
            throw new Error(`[sellPointType] 类型 ${type.id} 缺 active 布尔字段`);
        }
        if (typeof type.note !== 'string' || !type.note) {
            throw new Error(`[sellPointType] 类型 ${type.id} 缺 note（美元备注——用户裁定「备注中补充美元市值」）`);
        }
        validatePolicyDims(type.policy, `类型 ${type.id} policy`);
        if (type.condition == null) continue;
        const ast = _astOf(type);
        const v = _evaluator.validateCondition(ast, known);
        if (v && v.valid === false) {
            throw new Error(`[sellPointType] 类型 ${type.id} condition 非法：${(v.errors || []).join('；')}`);
        }
    }
    if (SELL_POINT_TYPES[SELL_POINT_TYPES.length - 1].id !== 'normal') {
        throw new Error('[sellPointType] normal 兜底类型必须位于阶梯末位');
    }
}

/**
 * 实验级激活覆盖解析（纯函数；引擎 _resolveStrategyPack 调用，启动防线同款 throw
 * 拒启——脏覆盖静默生效=实验跑的不是所配的类型集）。T242 resolvePointTypeOverride 的
 * 卖出侧对应物。
 * @param {*} cfgSellPointTypes - 实验 config.sellPointTypes（undefined/null = 无覆盖段）
 * @returns {Object|null} null=无覆盖段；否则=覆盖表 {类型 id: 布尔}（仅实验列出的键）
 * @throws {Error} 形状非法 / 未知键 / 未知类型 id / 非布尔 / normal 停用 / 空覆盖
 */
function resolveSellPointTypeOverride(cfgSellPointTypes) {
    if (cfgSellPointTypes === undefined || cfgSellPointTypes === null) return null;
    if (typeof cfgSellPointTypes !== 'object' || Array.isArray(cfgSellPointTypes)) {
        throw new Error('[sellPointType] 实验 config.sellPointTypes 须为对象 {active: {类型 id: 布尔}, policy: {类型 id 或 *: {维度: 值}}}');
    }
    const unknownKeys = Object.keys(cfgSellPointTypes).filter((k) => k !== 'active' && k !== 'policy');
    if (unknownKeys.length > 0) {
        throw new Error(`[sellPointType] 实验 config.sellPointTypes 携带未知键 ${unknownKeys.join('/')}（仅支持 active/policy）`);
    }
    const hasPolicy = cfgSellPointTypes.policy !== undefined && cfgSellPointTypes.policy !== null;
    const active = cfgSellPointTypes.active;
    if (active === undefined || active === null) {
        if (!hasPolicy) throw new Error('[sellPointType] 实验 config.sellPointTypes 为空（无覆盖请删除该段）');
        return null; // 只覆盖 policy：激活表无覆盖（null=注册表缺省，审计 source 不误标 experiment）
    }
    if (!active || typeof active !== 'object' || Array.isArray(active)) {
        throw new Error('[sellPointType] 实验 config.sellPointTypes.active 须为对象 {类型 id: 布尔}');
    }
    const ids = Object.keys(active);
    if (ids.length === 0) {
        if (!hasPolicy) throw new Error('[sellPointType] 实验 config.sellPointTypes.active 为空（无覆盖请删除该段）');
        return null; // active 显式空对象 + 只覆盖 policy：激活表无覆盖
    }
    const known = SELL_POINT_TYPES.map((t) => t.id);
    for (const id of ids) {
        if (!known.includes(id)) {
            throw new Error(`[sellPointType] 实验 config.sellPointTypes.active 未知类型 "${id}"（可用：${known.join('/')}）`);
        }
        if (typeof active[id] !== 'boolean') {
            throw new Error(`[sellPointType] 实验 config.sellPointTypes.active.${id} 须为布尔，实际 ${JSON.stringify(active[id])}`);
        }
    }
    if (active.normal === false) {
        throw new Error('[sellPointType] normal 兜底类型不可停用——未命中任何类型的卖出信号恒走 normal，'
            + '停用只会丢分类留痕（要停的是各类型时 normal 恒保留）');
    }
    return { ...active };
}

/**
 * 实验级类型 policy 覆盖解析（纯函数；引擎启动解析，启动防线同款 throw 拒启——脏覆盖静默生效=
 * 实验跑的不是所配的门控）。T265 续二（2026-11-30）：卖出过滤门的类型策略（强度线 / 断流过滤门参数 /
 * 各门启停）可在**实验层**逐类型覆盖——对拍 = 两个实验只差 config.sellPointTypes.policy，不必改代码。
 * 形状：`{类型 id 或 '*': {维度: 值}}`——'*' 对全部类型生效（类型专属条目后覆盖）；维度与值域见
 * validatePolicyDims（与注册表类型 policy 同口径）。
 * @param {*} cfgPolicy - 实验 config.sellPointTypes.policy（undefined/null = 无覆盖）
 * @returns {Object|null} null=无覆盖；否则 {类型 id 或 '*': 归一后的维度对象}（仅实验列出的键）
 * @throws {Error} 非对象 / 空 / 未知类型 id / 维度或值非法
 */
function resolveSellPointTypePolicyOverride(cfgPolicy) {
    if (cfgPolicy === undefined || cfgPolicy === null) return null;
    if (typeof cfgPolicy !== 'object' || Array.isArray(cfgPolicy)) {
        throw new Error('[sellPointType] 实验 config.sellPointTypes.policy 须为对象 {类型 id 或 *: {维度: 值}}');
    }
    const entries = Object.entries(cfgPolicy);
    if (entries.length === 0) {
        throw new Error('[sellPointType] 实验 config.sellPointTypes.policy 为空（无覆盖请删除该键）');
    }
    const known = SELL_POINT_TYPES.map((t) => t.id);
    const out = {};
    for (const [id, dims] of entries) {
        if (id !== '*' && !known.includes(id)) {
            throw new Error(`[sellPointType] 实验 config.sellPointTypes.policy 未知类型或通配 "${id}"（可用：*/${known.join('/')}）`);
        }
        const clean = validatePolicyDims(dims, `实验 config.sellPointTypes.policy.${id}`);
        if (Object.keys(clean).length === 0) {
            throw new Error(`[sellPointType] 实验 config.sellPointTypes.policy.${id} 为空对象（无覆盖请删除该键）`);
        }
        out[id] = clean;
    }
    return out;
}

/** 注册表类型 policy ∪ 实验级覆盖（'*' 先、类型专属后）→ 本类型的有效 policy（无覆盖=注册表对象原样） */
function effectiveSellPointTypePolicy(type, policyById) {
    const ov = policyById || null;
    const star = ov && ov['*'];
    const own = ov && Object.prototype.hasOwnProperty.call(ov, type.id) ? ov[type.id] : null;
    if (!star && !own) return type.policy;
    return { ...type.policy, ...(star || {}), ...(own || {}) };
}

/** 有效参数（对象维度）：缺省 ← 类型 policy ← 实验级覆盖。实验级/注册表的对象维度**整体覆盖不逐键
 *  合并**（写了就须自洽——如覆盖 strongDowntrend 须连 blockIfUptrend 一起写），覆盖对象里**缺的键**
 *  取 defaults（STALL_QUIET_HOLD_DEFAULTS）；'skip' 原样返回由调用方处理 */
function effectivePolicyObject(policy, dim, defaults) {
    const v = policy ? policy[dim] : undefined;
    if (v === undefined || v === null) return defaults ? { ...defaults } : null;
    if (v === 'skip') return 'skip';
    return defaults ? { ...defaults, ...v } : { ...v };
}

/**
 * 有效激活表（纯函数）：注册表缺省 ∪ 实验覆盖 → 全注册表类型的布尔表。
 * @param {Object|null} override - resolveSellPointTypeOverride 产物
 * @returns {Object} {类型 id: 布尔}（注册表每个类型恰一键）
 */
function effectiveSellPointTypeActive(override) {
    const out = {};
    for (const type of SELL_POINT_TYPES) {
        out[type.id] = override && Object.prototype.hasOwnProperty.call(override, type.id)
            ? override[type.id] === true
            : type.active !== false;
    }
    return out;
}

/**
 * 卖出点位类型分类（纯函数，卖出评估时刻 FA 因子表求值——回测/虚拟/live 三态同源）。
 *   @param {Object} factorResults - 卖出评估时刻 FA 因子表（与卖腿条件同一张表）
 *   @param {Object} [opts]
 *   @param {Object|null} [opts.activeById] - 有效激活表（effectiveSellPointTypeActive 产物；
 *          省略=注册表缺省）
 *   @returns {{type:string,label:string,policy:Object,version:string,snapshot:Object,note:string}|
 *            null} null=不可达（normal 兜底恒在；仅当调用方传入停用 normal 的手构激活表时
 *            出现——引擎侧 resolveSellPointTypeOverride 拒绝该形状）。
 */
function classifySellPointType(factorResults, opts = {}) {
    const activeById = opts.activeById || null;
    const policyById = opts.policyById || null;
    const f = factorResults || {};
    for (const type of SELL_POINT_TYPES) {
        const active = activeById && Object.prototype.hasOwnProperty.call(activeById, type.id)
            ? activeById[type.id] === true
            : type.active !== false;
        if (!active) continue; // 未激活类型（注册表 active:false / 实验级停用）：不分类不生效
        const snapshot = {};
        let hit = true;
        if (type.condition != null) {
            try {
                hit = _evaluator.evaluate(_astOf(type), f) === true;
            } catch (_e) {
                hit = false; // 评估异常=不命中（宁走后续类型/normal 不误配门控——fail-safe 方向）
            }
        }
        if (hit) {
            for (const k of _refsOf(type)) {
                if (k in f) snapshot[k] = f[k];
            }
            return {
                type: type.id,
                label: type.label,
                policy: effectiveSellPointTypePolicy(type, policyById),
                version: SELL_POINT_TYPE_VERSION,
                snapshot,
                note: type.note,
            };
        }
    }
    return null; // 不可达（normal 兜底恒 active——resolveSellPointTypeOverride 拒绝停用 normal）
}

module.exports = {
    SELL_POINT_TYPE_VERSION, MEGA_CAP_FIRST_REACH_MAX_AGE_SEC,
    SELL_CAP_LINES,
    SELL_CAP_USD_PER_BNB,
    SELL_POLICY_VALUE_DOMAIN,
    STRONG_DOWNTREND_LINES,
    STALL_QUIET_HOLD_MODES,
    STALL_QUIET_HOLD_DEFAULTS,
    ACTIVITY_HOLD_DEFAULTS,
    SELL_POINT_TYPES,
    sellCapUsdNote,
    sellPointTypeConditionText,
    classifySellPointType,
    assertSellPointTypesValid,
    resolveSellPointTypeOverride,
    resolveSellPointTypePolicyOverride,
    effectiveSellPointTypeActive,
    effectiveSellPointTypePolicy,
    effectivePolicyObject,
    validatePolicyDims,
};
