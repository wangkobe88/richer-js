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
// **loop-20261224-0440Z-sellside（P0 卖侧 S1，主包 v184 → v185，待引擎 A/B）**：
//   ① S2-1 `mmShapeBreak` condition 末尾加 `AND fallLegSecAfterEntry >= 10`（持续下跌腿 ≥10s 确认，抑制 V 底急卖；
//      含 fallLegSec 子串 → T257 下跌腿签名 famous/smart 不拦，主力触发域 pp<0 ∧ gap64<75 已由 T246 mmLossBrokenExempt 豁免，
//      残余仅 mid_cap 正利润回撤分支 / activity_hold〔缺省关〕，单测 `_test_sellside_s2_legs` 锁）；说明见该腿 description。
//   ② S2-2 `mmBreakdownExit` condition 末尾加 `AND anchorTickIsBuy == 0`（不卖在买入 tick 上，与 F 腿/bundlePumpExit 同款因子）。
//   本文件只改包定义，不写 DB/不部署；部署走 182 `node scripts/deploy-trading-strategy.cjs --commit`（自动 v184 → v185）。
// **loop-20261224-1530Z-forder（P-20261224-1530-sell-f-order，主包 v185 → v186，pack-only）**：
//   仅 sellLegs 数组序：downtrendStopF×5 整体前置到 downtrendStopA×5 之前（同 priority 1 → 评估序 F 先于 A，
//   anchorTickIsBuy==0 时由 F 的 1000ms/1tick 快确认首真冻结，而非 A 的 mid_cap 8000ms/5tick 慢窗）。
//   条件 / sellDebounce / priority / cooldown / cards / maxExecutions 逐字不变；F×5 内部序与 A×5/B×5 不变。
//   位置 id 重编号：F=sell_2_1..sell_6_1、A=sell_7_1..sell_11_1、B=sell_12_1..sell_16_1、hardStop=sell_17_2、
//   graduation=sell_18_3、spike=sell_19_5、profitTP=sell_20_7，index≥21 不变。零引擎代码 / 零新 FA 键 / 零 PT/FP/SPT/SG 改动。
//   A/B：同提交共享对照（主包 v185）vs 临时包 v186-full；narrow 变体（仅 FUltra+FHigh 前置）仅作同批临时包。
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
const { PROFIT_LOCK_SELL_LEGS } = require('../src/market-analysis/profit-lock-exit');
const { PREMISE_FAIL_EXIT_SELL_LEG } = require('../src/market-analysis/premise-fail-exit');
const { DIP_BOUNCE_EXIT_SELL_LEG } = require('../src/market-analysis/dip-bounce-exit');
const { ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG } = require('../src/market-analysis/entry-small-sell-bundle-exit');
// P-20261222-0406 卖侧新腿 highProfitNoBackingExit（peakProfitPct>=180 ∧ tokenAgeSec>=30 ∧ famousLifetimeBuyBnb<0.47 → 全清落袋；普通卖腿受卖出门层管辖、无签名豁免）
const { HIGH_PROFIT_NO_BACKING_EXIT_SELL_LEG } = require('../src/market-analysis/high-profit-no-backing-exit');
// T399 强势做市币形态失位卖腿（严格形态线连续破位 >=5s 且 浮盈<=20% 或 回撤>=-10% → 立即全清）
const MM_STRONG_SHAPE_LOST_EXIT_SELL_LEG = {
  "id": "mmStrongShapeLostExit",
  "name": "强势做市币形态失位-持续破位全清",
  "action": "sell",
  "priority": 1,
  "condition": "boughtByPointType == 'market_maker_rhythm_pit' AND mmShapeBrokenStrictSec >= 5 AND (profitPercent <= 20 OR drawdownFromHighestSinceLastBuy <= -10)",
  "cards": "all",
  "maxExecutions": null,
  "cooldownSec": 10,
  "bypassDebounce": true,
  "description": "【T399 强势做市币形态失位卖腿】仅 boughtByPointType == market_maker_rhythm_pit 生效：强势做市币严格形态线（blockGapLe1Pct16>=75 / tradesPerSecSinceLaunch>=1.25 / actTotalBnb>=1.0 / bundle2WalletBnbSharePct>=50 / WinPct>=50 / currentVsLaunchPct>=75）连续破位 >=5 秒（FA mmShapeBrokenStrictSec）且（浮盈 <=20% 或 自最高点回撤 >=10%）→ 立即全清（bypassDebounce、cards:all、冷却 10s）。失去做市币形态后不再等浮亏扩大/强下跌趋势门，提前离场。五窗引擎 A/B（t398 基线，sell-only）：Δ净 +0.5562B / ΔROI +0.29pt / 5/5 窗正；案源 t398-w0 MiMo 0x5925b973 11:30:00 严格破位 37s 时 +55.4% 全清（原 −48.8%）。"
};
// T409 快出内盘强势做市币「内盘交易次数过多全清」卖腿（用户：「如果在内盘交易的次数过多，就说明我们卖出了，就可以卖出了」）
const MM_INNER_TRADES_EXIT_SELL_LEG = {
  "id": "mmInnerTradesExit",
  "name": "强势做市币-内盘交易次数过多全清",
  "action": "sell",
  "priority": 1,
  "condition": "boughtByPointType == 'market_maker_rhythm_pit' AND sinceLaunchTrades >= 120",
  "cards": "all",
  "maxExecutions": null,
  "cooldownSec": 10,
  "bypassDebounce": true,
  "description": "【T409 快出内盘强势做市币·内盘交易次数过多全清】仅 boughtByPointType == market_maker_rhythm_pit（T409 拆分后的快出内盘高 curVs 臂）生效：全史内盘成交笔数 sinceLaunchTrades >= 120 → 立即全清（bypassDebounce、cards:all、冷却 10s）。语义=该臂初衷是「爆拉快速出内盘、不在底部区间停留」；内盘交易次数越攒越多说明拉盘势头耗尽/不是快出内盘票，离场。快出内盘票毕业早（T405 标定四只毕业时笔数 79~184，galaxycoin 82 / C20BNB 79 不触达，牛回 132 / who 184 触达）；182 tick 路径标定 K=100/120/140 待引擎 A/B 定线，首版 K=120。追加在卖腿数组末位（index 21 → 位置 id sell_21_1；既有位置 id 零漂移）。"
};
const STALL_LEG_CONDITION = buildStallLegConditionSparseHold();
// T438（2026-12-21 用户裁定「卖出策略『强下跌趋势（下跌止损信号须够强）』这个门删除，然后把其条件放到
// 卖出条件配置……还不如直接把要求放到卖腿中」）：强下跌趋势门 strong_downtrend_hold 删除，其按卖出点位
// 类型分档的强度线直接并入下跌止损 A / B / F 三条卖腿的 condition（非地板腿；低 / 地板不变）：
//   - 做市币止损档豁免：做市系买入类型 ∧ profitPercent <= -25（原 market_maker_loss policy 不带该门）；
//   - 极高 / 超高市值（marketCap >= 27）：fallLegSecAfterEntry >= 30 ∧ fallLegDepthPctAfterEntry >= 30；
//   - 高市值（>= 13.4 且 < 27）：fallLegSecAfterEntry >= 30 ∧ fallLegDepthPctAfterEntry >= 20；
//   - 中等市值（>= 8.1 且 < 13.4）：15s ∧ 15% + 原 blockIfUptrend（短线在涨 chg5Pct > 0 或 10s 主动买额 >
//     卖额时过滤；条件内写成补集：chg5Pct <= 0 或空 ∧ 主动买 <= 主动卖或空）；
//   - 低市值（>= 6 且 < 8.1）：不设强度线（原低/地板门不激活）。
// 非下跌腿（如高点回撤锁利）不引用 fallLegSec 子串、condition 零改动。
const { SELL_CAP_LINES } = require('../src/market-analysis/sell-point-type-router');
const { EARLY_PULLBACK_HOLD_REFINED_CONDITION, EPR_ABSORPTION_CONDITION, MM_EARLY_ORGANIC_ABSORPTION_CONDITION, MM_EARLY_SELLPOINT_BLOCK_CONDITION, MM_EARLY_SELLPOINT_FAMOUS_CONDITION, MM_EARLY_SELLPOINT_PEAKCAP_CONDITION, MM_EARLY_SELLPOINT_EFFECTIVE_BUY_CONDITION, MM_EARLY_ABSORPTION_REBOUND_CONDITION, EARLY_SELL_ABSORPTION_REBOUND_CONDITION, MM_EARLY_SELLPOINT_CONDITION } = require('../src/market-analysis/point-type-router');
// Boss 落定 B（2026-12-22）：P34 repeat 回补腿 condition = P33 12 子句逐字同文 + rebought/boughtByPointType guards
const EARLY_PULLBACK_REPEAT_CONDITION = EARLY_PULLBACK_HOLD_REFINED_CONDITION + " AND rebought IS NULL AND boughtByPointType != 'early_pullback_hold_refined'";
const { marketMakerBuyTypeCondition, notMarketMakerBuyTypeCondition } = require('../src/market-analysis/market-maker-types');
const MM_TYPE_COND = marketMakerBuyTypeCondition();
const NOT_MM_TYPE_COND = notMarketMakerBuyTypeCondition();
const DOWNTREND_NOT_UPTREND = '(chg5Pct <= 0 OR chg5Pct IS NULL) AND (actBuyBnb <= actSellBnb OR actBuyBnb IS NULL OR actSellBnb IS NULL)';
// T440（2026-12-21 用户裁定「卖出条件……根据当前的买入臂改一下，也拆分一下，不要一大堆放在一起」）：
// T438 写进下跌止损 A/B/F 三条卖腿尾部的大条件（基础条件 AND [做市币止损豁免 OR 超高/高/中等/低市值四档强度线]）
// 按 OR 分支拆成独立卖腿：A/B/F 各 5 条（做市币止损豁免 + 4 个市值档），每条 = 基础条件 ∧ 该分支（化简为合取）——
// 逐帧与原基础条件∧大条件等价（单测 test/_test_t440_sell_split_legs.cjs 穷举对拍）；卖腿数组原位展开
// （保持同优先级评估序 = 原 mmShapeBreak → A → B → F → 地板 → mmBreakdownExit → mmStrongShapeLostExit →
// mmInnerTradesExit 不变）；逐腿继承原腿 debounce / cooldown / priority。
const DOWNTREND_AB_SELL_DEBOUNCE = {
  debounceMs: 2500,
  minTicks: 3,
  maxWaitMs: 60000,
  byType: {
    low_cap: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 },
    mid_cap: { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000 }
  }
};
const DOWNTREND_F_SELL_DEBOUNCE = { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 };

function buildDownTrendSplitLegs(familyKey, familyTitle, baseDesc, debounce, branches) {
  return branches.map((b) => ({
    id: `downtrendStop${familyKey}${b.key}`,
    name: `${familyTitle}·${b.short}`,
    action: 'sell',
    priority: 1,
    condition: b.condition,
    cards: 'all',
    maxExecutions: null,
    cooldownSec: 3,
    bypassDebounce: false,
    sellDebounce: JSON.parse(JSON.stringify(debounce)),
    description: `【T440 下跌止损 ${familyKey} 拆分腿：${b.short}】拆分自 T265/T265 续二/T277/T438 下跌止损 ${familyKey} 腿`
      + `（基础：${baseDesc}）。原单腿条件 = 基础条件 AND ((${MM_TYPE_COND}) AND profitPercent <= -25 OR 四档市值强度线 OR 低档不设线)；`
      + `T440 按分支拆成 5 条独立卖腿，本腿 = 基础条件 ∧ ${b.branchDesc}（写出为等价合取式，逐帧与原腿 union 等价）。`
      + `逐腿继承原 ${familyKey} 腿 priority=1 / cards:'all' / cooldownSec=3 / 原 sellDebounce 配置（等价逐帧，零行为变化）。`
      + (familyKey === 'F' ? '保持 anchorTickIsBuy == 0（不卖在买入 tick 上，T309）。' : '')
  }));
}

const DOWNTREND_STOP_A_LEGS = buildDownTrendSplitLegs('A', '下跌止损A-趋势确认全清',
  '买入后有效下跌腿已持续 ≥15s ∧ 买入后新增跌幅 ≥15%（mcap≥6）', DOWNTREND_AB_SELL_DEBOUNCE, [
    {
      key: 'Mm', short: '做市币止损豁免', branchDesc: '做市系买入臂 ∧ profitPercent <= -25',
      condition: `marketCap >= ${SELL_CAP_LINES.lowCapBnb} AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND (${MM_TYPE_COND}) AND profitPercent <= -25`
    },
    {
      key: 'Ultra', short: `超高市值≥${SELL_CAP_LINES.ultraCapBnb}`, branchDesc: `marketCap >= ${SELL_CAP_LINES.ultraCapBnb} ∧ 30s ∧ 30%`,
      condition: `marketCap >= ${SELL_CAP_LINES.ultraCapBnb} AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 30`
    },
    {
      key: 'High', short: `高市值${SELL_CAP_LINES.highCapBnb}~${SELL_CAP_LINES.ultraCapBnb}`, branchDesc: `marketCap ∈ [${SELL_CAP_LINES.highCapBnb}, ${SELL_CAP_LINES.ultraCapBnb}) ∧ 30s ∧ 20%`,
      condition: `marketCap >= ${SELL_CAP_LINES.highCapBnb} AND marketCap < ${SELL_CAP_LINES.ultraCapBnb} AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 20`
    },
    {
      key: 'Mid', short: `中等市值${SELL_CAP_LINES.midCapBnb}~${SELL_CAP_LINES.highCapBnb}`, branchDesc: `marketCap ∈ [${SELL_CAP_LINES.midCapBnb}, ${SELL_CAP_LINES.highCapBnb}) ∧ 15s ∧ 15% ∧ 短线未涨且主动买≤卖`,
      condition: `marketCap >= ${SELL_CAP_LINES.midCapBnb} AND marketCap < ${SELL_CAP_LINES.highCapBnb} AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND ${DOWNTREND_NOT_UPTREND}`
    },
    {
      key: 'Low', short: `低市值${SELL_CAP_LINES.lowCapBnb}~${SELL_CAP_LINES.midCapBnb}`, branchDesc: `marketCap ∈ [${SELL_CAP_LINES.lowCapBnb}, ${SELL_CAP_LINES.midCapBnb})（不设额外强度线）`,
      condition: `marketCap >= ${SELL_CAP_LINES.lowCapBnb} AND marketCap < ${SELL_CAP_LINES.midCapBnb} AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15`
    },
  ]);

const DOWNTREND_STOP_B_LEGS = buildDownTrendSplitLegs('B', '下跌止损B-短腿深跌全清',
  '买入后新增跌幅 ≥25%（mcap≥6，不看腿龄）', DOWNTREND_AB_SELL_DEBOUNCE, [
    {
      key: 'Mm', short: '做市币止损豁免', branchDesc: '做市系买入臂 ∧ profitPercent <= -25',
      condition: `marketCap >= ${SELL_CAP_LINES.lowCapBnb} AND fallLegSecAfterEntry >= 0 AND fallLegDepthPctAfterEntry >= 25 AND (${MM_TYPE_COND}) AND profitPercent <= -25`
    },
    {
      key: 'Ultra', short: `超高市值≥${SELL_CAP_LINES.ultraCapBnb}`, branchDesc: `marketCap >= ${SELL_CAP_LINES.ultraCapBnb} ∧ 30s ∧ 30%`,
      condition: `marketCap >= ${SELL_CAP_LINES.ultraCapBnb} AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 30`
    },
    {
      key: 'High', short: `高市值${SELL_CAP_LINES.highCapBnb}~${SELL_CAP_LINES.ultraCapBnb}`, branchDesc: `marketCap ∈ [${SELL_CAP_LINES.highCapBnb}, ${SELL_CAP_LINES.ultraCapBnb}) ∧ 30s ∧ 25%（基础深度 25% 支配分支 20%）`,
      condition: `marketCap >= ${SELL_CAP_LINES.highCapBnb} AND marketCap < ${SELL_CAP_LINES.ultraCapBnb} AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 25`
    },
    {
      key: 'Mid', short: `中等市值${SELL_CAP_LINES.midCapBnb}~${SELL_CAP_LINES.highCapBnb}`, branchDesc: `marketCap ∈ [${SELL_CAP_LINES.midCapBnb}, ${SELL_CAP_LINES.highCapBnb}) ∧ 15s ∧ 25%（基础深度 25% 支配分支 15%）∧ 短线未涨且主动买≤卖`,
      condition: `marketCap >= ${SELL_CAP_LINES.midCapBnb} AND marketCap < ${SELL_CAP_LINES.highCapBnb} AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 25 AND ${DOWNTREND_NOT_UPTREND}`
    },
    {
      key: 'Low', short: `低市值${SELL_CAP_LINES.lowCapBnb}~${SELL_CAP_LINES.midCapBnb}`, branchDesc: `marketCap ∈ [${SELL_CAP_LINES.lowCapBnb}, ${SELL_CAP_LINES.midCapBnb})（不设额外强度线）`,
      condition: `marketCap >= ${SELL_CAP_LINES.lowCapBnb} AND marketCap < ${SELL_CAP_LINES.midCapBnb} AND fallLegSecAfterEntry >= 0 AND fallLegDepthPctAfterEntry >= 25`
    },
  ]);

const DOWNTREND_STOP_F_LEGS = buildDownTrendSplitLegs('F', '下跌止损F-短腿快确认全清',
  '买入后有效下跌腿已持续 ≥5s ∧ 买入后新增跌幅 ≥15% ∧ anchorTickIsBuy == 0（mcap≥6）', DOWNTREND_F_SELL_DEBOUNCE, [
    {
      key: 'Mm', short: '做市币止损豁免', branchDesc: '做市系买入臂 ∧ profitPercent <= -25',
      condition: `marketCap >= ${SELL_CAP_LINES.lowCapBnb} AND fallLegSecAfterEntry >= 5 AND fallLegDepthPctAfterEntry >= 15 AND anchorTickIsBuy == 0 AND (${MM_TYPE_COND}) AND profitPercent <= -25`
    },
    {
      key: 'Ultra', short: `超高市值≥${SELL_CAP_LINES.ultraCapBnb}`, branchDesc: `marketCap >= ${SELL_CAP_LINES.ultraCapBnb} ∧ 30s ∧ 30%`,
      condition: `marketCap >= ${SELL_CAP_LINES.ultraCapBnb} AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 30 AND anchorTickIsBuy == 0`
    },
    {
      key: 'High', short: `高市值${SELL_CAP_LINES.highCapBnb}~${SELL_CAP_LINES.ultraCapBnb}`, branchDesc: `marketCap ∈ [${SELL_CAP_LINES.highCapBnb}, ${SELL_CAP_LINES.ultraCapBnb}) ∧ 30s ∧ 20%`,
      condition: `marketCap >= ${SELL_CAP_LINES.highCapBnb} AND marketCap < ${SELL_CAP_LINES.ultraCapBnb} AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 20 AND anchorTickIsBuy == 0`
    },
    {
      key: 'Mid', short: `中等市值${SELL_CAP_LINES.midCapBnb}~${SELL_CAP_LINES.highCapBnb}`, branchDesc: `marketCap ∈ [${SELL_CAP_LINES.midCapBnb}, ${SELL_CAP_LINES.highCapBnb}) ∧ 15s ∧ 15% ∧ 短线未涨且主动买≤卖`,
      condition: `marketCap >= ${SELL_CAP_LINES.midCapBnb} AND marketCap < ${SELL_CAP_LINES.highCapBnb} AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND anchorTickIsBuy == 0 AND ${DOWNTREND_NOT_UPTREND}`
    },
    {
      key: 'Low', short: `低市值${SELL_CAP_LINES.lowCapBnb}~${SELL_CAP_LINES.midCapBnb}`, branchDesc: `marketCap ∈ [${SELL_CAP_LINES.lowCapBnb}, ${SELL_CAP_LINES.midCapBnb})（不设额外强度线）`,
      condition: `marketCap >= ${SELL_CAP_LINES.lowCapBnb} AND marketCap < ${SELL_CAP_LINES.midCapBnb} AND fallLegSecAfterEntry >= 5 AND fallLegDepthPctAfterEntry >= 15 AND anchorTickIsBuy == 0`
    },
  ]);

const ENTRY_NAME = 'trading-standard-v1';
const ENTRY_DESC = 'loop-20261224-1530Z-forder（P-20261224-1530-sell-f-order：主包 v185 → v186，pack-only 卖腿数组序）：downtrendStopF×5（FMm/FUltra/FHigh/FMid/FLow）整体前置到 downtrendStopA×5 之前——同 priority 1 内由 F 的 1000ms/1tick 快确认首真冻结，而非 A 的 mid_cap 8000ms/5tick 确认窗（Raivo 案源 w0 1 例等）；条件/debounce/priority/cooldown/cards/maxExecutions 逐字不变，零引擎代码/零新 FA 键/零 PT/FP/SPT/SG；位置 id 重编号 F=sell_2_1..6_1 / A=sell_7_1..11_1 / B=sell_12_1..16_1 / hardStop=sell_17_2 / graduation=sell_18_3 / spike=sell_19_5 / profitTP=sell_20_7，index≥21 不变；同批 A/B 含 narrow 变体（仅 FUltra+FHigh 前置，保留 mid_cap A/B 8000ms/5tick 与 FMm/FMid/FLow 原位）仅作临时包、不进主包定义。' + 'loop-20261224-0440Z-sellside（P0 卖侧 S1 两处条件：主包 v184 → v185）：① S2-1 mmShapeBreak 条件末尾追加 `AND fallLegSecAfterEntry >= 10`（买后有效下跌腿持续 ≥10s 才确认做市形态破位，过滤 1~5s V 底急卖；全 5 窗 6 次触发中 4 次 V 底 fallSec 0/1/4/5 被抑制、2 次真破位保护 fallSec 36/37 保留；条件含 fallLegSec 子串 → 命中 T257 下跌腿签名 famous/smart 不拦，主力域 pp<0 ∧ gap64<75 本已由 T246 mmLossBrokenExempt 豁免、签名冗余，残余仅 mid_cap 正利润回撤分支与缺省关闭的 activity_hold）；② S2-2 mmBreakdownExit 条件末尾追加 `AND anchorTickIsBuy == 0`（不卖在买入 tick 上；wp 猴股 anchor=1 卖在 −17.4% 后 +567% 被救，其余 8 次 anchor=0 保护照旧；w0 脏大橘/小团子两笔小保护被放走）。' + 'P-20261223-0927-mm-early-organic-absorption（Boss 2026-12-23 S1 L=20 作为新增臂合入 main、先不激活；主包买腿数组末位追加 P41 mm_early_organic_absorption，P24 organic 保留；PT323/FP175/SPT8；7 纯 AND / 0 OR；新 FA 键 secSinceOrganicShape；condition 与注册表逐字同文；active:false 未激活不部署；主包 DB v184 不动）。' + 'loop-20261223-0157Z-sellpoint-crossarm（P-20261223-0157-epr-absorption-v2）：候选分支主包定义买腿数组末位追加 P30 epr_absorption（priority 30 / buyPhase first / cards 4 / maxExecutions null / signalGate maxTriggers 3 · triggerCooldownSec 30 · bpPassLevels [good,neutral] · fpRetry 0 · recheckCondition null）；PT320/FP173/SPT8；零新 FA 键；trigger=EPR 结构 10 子句去 buyTickBnb>=0.1 与 anchorTickIsBuy==1 + 4 条卖后承接子句（sellStreakBlocks>=1 / curBlockTotalBnb>=0.3 / curBlockSellSharePct<=70 / curBlockSellBundleDump==0）= 14 纯 AND / 0 OR；policy armed 单臂 epr_abs_fall_stale（fallLegSec>=9 拒）；active:false 试验期不自动落定/上线；主包 DB v183 未改。' + 'P-20261222-0625-sellpoint-buy Round0g（2026-12-22 候选分支主包定义追加 P40 mm_early_sellpoint priority 40，buyPhase first / cards 4 / maxExecutions null / signalGate 同 P28；PT317/FP171/SPT8；无新 FA 键；trigger=Round0c block 17 子句+peakMcapBnb<=50（18 纯 AND）；policy armed 单臂 mm_early_sellpoint_famous_sell_high（recentFamousSellBnb>0.795 拒）；MM 清单 12/10/10；active:false 试验期不自动落定/上线；主包 DB v182 未改）。' + 'P-20261222-0625-sellpoint-buy Round0f（2026-12-22 候选分支主包定义追加 P38 mm_early_sellpoint_effective_buy priority 38 / P39 mm_early_absorption_rebound priority 39，均 buyPhase first / cards 4 / maxExecutions null / signalGate 同 P29；PT316/FP170/SPT8；新 FA 键 curBlockBuyBnb；判据=注册表逐字同文（F1 18 纯 AND / F2 20 纯 AND）；MM 清单 11/9/9（两新类型均入）；active:false 试验期不自动落定/上线；主包 DB v182 未改）。' + 'P-20261222-0625-sellpoint-buy Round0e（2026-12-22 候选分支主包定义追加 P36 mm_early_sellpoint_peakcap priority 36 / P37 early_sell_absorption_rebound priority 37，均 buyPhase first / cards 4 / maxExecutions null / signalGate 同 P29；PT314/FP169/SPT8；4 新 FA 键 peakMcapBnb/prevBlockSellSharePct/prevBlockChgPct/sellStreakBlocks；判据=注册表逐字同文（E1 18 纯 AND / E3 14 纯 AND）；E1 MM 清单 9/7/7；active:false 试验期不自动落定/上线；主包 DB v182 未改）。' + 'P-20261222-0625-sellpoint-buy（2026-12-22 候选分支主包定义追加 P28 mm_early_sellpoint_block，priority 28 / buyPhase first / cards 4 / maxExecutions null / signalGate 同 P29；PT309/FP168/SPT8；4 新 FA 键 curBlockChgPct/curBlockTotalBnb/curBlockSellSharePct/curBlockSellBundleDump；判据=注册表 mm_early_sellpoint_block 逐字同文（mm_early_confirm 12 子句 + 4 卖点子句 16 纯 AND）；active:false 试验期不自动落定/上线；主包 DB v182 未改）。' + 'P-20261221-1208-early-pullback-hold-refined（2026-12-21 主包 v178→v179 买腿数组末位追加 P33 early_pullback_hold_refined，priority 33 / buyPhase first / cards 4 / maxExecutions null / signalGate maxTriggers 3 · triggerCooldownSec 30 · bpPassLevels [good,neutral] · fpRetry 0；PT295/FP153；6 新 FA 键 postPeakLowAgeSec/reboundFromPostPeakLowPct/maxDrawdownFromPeakPct/upLegNetBnb/waveBuyerStillLongPct/buyTickBnb；registry 判据与 P33 condition 逐字同文含 anchorTickIsBuy==1；active:false 试验期不自动落定/上线）。' + 'T443（2026-12-21 用户提案 + 裁定「好，落吧」：实验 695ed6ee w0 票 FakeCZ 0xb74c7597…7777 买入后 23:42:27 出现 10 钱包同块小额砸盘（9/10 马甲钱包无本票买入、筹码由操作钱包同块分发），原卖腿 profitLockExitMid 直到 23:42:36 才在 −38.1% 全清）：主包 v177 → v178 卖腿数组末位追加 entrySmallSellBundleExit（买入后同块 ≥10 卖方钱包 × 每钱包 0.015~0.15 BNB × ≥80% 卖方此前无本票买入 → 距最近合格事件 secSinceEntrySmallSellBundle ≤30s ∧ drawdownFromHighestSinceLastBuy ≤−20% → 全清；cards:all / bypassDebounce / P0 / 冷却 10s；sell-gate-layer 签名豁免 famous/smart/machine/recovery 四在场门 exempt=small_sell_bundle_exit；FA 新键 secSinceEntrySmallSellBundle / entrySmallSellBundleWallets）。五窗 A/B（同提交 6f52c600 PT292/FP150/SPT8 双包）：对照 319 票/50.47%/+21.5080B/ROI33.71% → 处理 +21.5848B/ROI33.83%（Δ净 +0.0768B / ΔROI +0.12pt，3 窗改善 2 窗持平 0 窗变差；仅 FakeCZ/BPrice/汤圆 3 票触发全为亏损票提前少亏）。' + 'T440（2026-12-21 用户裁定「卖出条件……根据当前的买入臂改一下，也拆分一下，不要一大堆放在一起」+「『从最高点下跌止损臂』中的市值，依然改成买入后最高市值，而不是当前市值，也把这一个卖出臂，拆分成多个」；主包 v176 → v177；PT290 → PT291 / SPT7 → SPT8；FP149 不变）：① 做市买入类型清单按当前在役买入臂重列（market-maker-types.js：rhythm / mm_early_organic_momentum / high_momentum_cool_turnover / regular / early_confirm / late_pit；移出已停用的 market_maker_low_pit / late_pit_shakeout_reclaim；mmShapeBreak / mmBreakdownExit / hardStopLoss 排除 / 卖出点位类型「做市币止损」「极高市值」/ 回补 P22/P23 同步）；② 下跌止损 A/B/F 三条卖腿按分支各拆 5 条（做市币止损豁免 + 超高/高/中等/低市值档；原位展开、逐帧等价、逐腿继承原 debounce；15 条替代原 3 条）；③ 高点回撤锁利 profitLockExit 分档基准改回买入后最高市值 mcapPeakBnb，并按五档拆成 5 条独立卖腿（profitLockExitMega / Ultra / High / Mid / Low；回撤线 −20/−25/−30/−40/−45 不变）。' + 'T438（2026-12-21 用户裁定，主包 v175 → v176；门层 SG7 → SG8 / 卖出点位类型 SPT6 → SPT7）：删除卖出过滤门「强下跌趋势（下跌止损信号须够强）」strong_downtrend_hold，其按市值档的下跌强度线直接并入下跌止损 A / B / F 三条卖腿 condition（做市币止损档豁免；极高·超高 30s·30% / 高 30s·20% / 中等 15s·15% + 短线在涨或主动买占优过滤 / 低·地板不设线；floor 腿零改动）；非下跌腿（如高点回撤锁利）零改动。' + 'T429 续一（2026-12-20 重点优化 B 类，PT280，主包 v174 → v175）：high_momentum_cool_turnover 判据末尾追加 `AND buyCount <= 42`（全史买笔数 ≥43 = 此前已拥挤的老票追高，引擎 B 回合数据分桶单调：0~42 各桶净额全正、43+ 转负；combined 五窗 B 回合 DROP 30/66 净额 −0.892B 逐窗全负、KEEP 36/66 净额 +1.826B ROI 25.4%）+ B policy factorCheckArmActivate 末位追加 `dev_unwound`（dev 自买重仓未清仓/已清仓派发风险臂；再 DROP 额外 4 回合净 −0.283B，合计 DROP 34/66 净额 −1.175B、KEEP 32/66 胜率 53% 净额 +2.109B ROI 32.9%，五窗 KEEP 净额全正）；A mm_early_organic_momentum 及其它类型零改动；主包 P25 condition 两层同文。' + 'T429（2026-12-20 五窗金狗漏放复盘新增两类型，PT279，主包 v174）：注册表新增 mm_early_organic_momentum（做市币-早买·多渠道强动能：早买底形状 age>=3 ∧ gmgnRouterBuySharePct<=60 ∧ riseSpeed>=450）与 high_momentum_cool_turnover（高位强势·换手不过热：同底形状 ∧ chg30Pct>=175 ∧ relTrades180s<=70），两类型 active:false 试验期（实验级 --point-types 启用）、policy 共用九条防派发/弱筹码保护臂；主包买腿数组末位追加 P24/P25 两条同文腿（两层同文、既有腿位置 id 零漂移；卖侧/做市类型清单零改动，A/B 五窗回测待跑）。' + 'T421（2026-12-19 用户「athVsLaunchPct/actTotalBnb/actTradesPerSec/chg30Pct 都可以根据你的建议去落，也都算合理」）：market_maker_late_pit 判据与主包 P31 腿 condition 四条阈值收紧——actTotalBnb >= 1.4→>= 2.5、actTradesPerSec >= 1.5→>= 2.5、chg30Pct >= 0→>= 10、athVsLaunchPct <= 500→<= 300 （其余子句/policy 不动；停用候选臂 late_pit_shakeout_reclaim 不动；PT274；FP 不变 FP136）。' + 'T419（2026-12-19 用户「那就先落 < 7%，直接修改 point Type 判据」）：high_hold_retail 判据与主包 P27 腿 condition 末尾追加 AND riseLegAmplPct >= 7（当前上涨腿振幅不足 7% 不属于高点站住；PT273；FP 不变 FP136）。' + 'T360 落定续六（2026-12-19 用户裁定「mcapPeakBnb 改为 当前市值」）：高点回撤锁利卖腿 profitLockExit 分档基准由持仓期峰市值 mcapPeakBnb → 当前市值 marketCap（五档回撤线 ≥40 −20% / 27~40 −25% / 15~27 −30% / 10~15 −40% / <10 −45% 不变；门层 profit_lock 分档豁免与 classifyExitKind 签名同步改按 marketCap，旧包 mcapPeakBnb 条件兼容）；PT/FP 不变。' + 'PT260/T402 续 早买确认 actTotalBnb 阈值 1.4→2.1（2026-12-19 用户「把 actTotalBnb 阈值设置为 2.1」）：mm_early_confirm 判据与主包 P29 腿 condition actTotalBnb >= 1.4 → >= 2.1；其余子句/policy/premise/confirmCondition 不动（confirmCondition 仍为普通做市币确认线 actTotalBnb>=2.5）；普通做市币及其它类型零改动；PT260。' + 'PT259/T402 早买确认币龄下界 3→4 秒（2026-12-19 用户「先砍一刀，把币龄小于4秒的砍掉」）：mm_early_confirm 判据与主包 P29 腿 condition tokenAgeSec >= 3 → >= 4；其余子句/policy/premise/confirmCondition 不动（confirmCondition 的 tokenAgeSec>=3 在买入后自然满足）；普通做市币及其它类型零改动；PT259。' + 'T387 方案A 续八（2026-12-18 用户「好，试试吧」→ 确认在对象层之上试浅坑+强反弹点位）：P32 late_pit_shakeout_reclaim 点位收紧为 dipTriggerDropPct >= -15 AND <= -12 AND dipReboundPct >= 5（原 <=-12 ∧ >=2），对象初步过滤层与结构核心10条不变；PT256。' + 'T387 方案A 续七（2026-12-18 用户「sinceFirstTradeSec >= 120 跟 lifetimeTradeVolumeBnb >= 8 AND sinceLaunchTrades >= 50 一起，甚至 sinceLaunchTrades >= 50 要再大一些。先把要交易的对象，能找出来，然后再找点位」）：P32 late_pit_shakeout_reclaim 判据加对象初步过滤层 sinceFirstTradeSec >= 120 ∧ lifetimeTradeVolumeBnb >= 8 ∧ sinceLaunchTrades >= 80（50→80），其后结构核心 10 条 ∧ 坑位反弹三键不变；P31 market_maker_late_pit 不动；PT255。' + 'T387 方案A 续六回退（2026-12-18 用户「回退到 ctl（PT251）吧」）：P32 late_pit_shakeout_reclaim 判据回退到 PT251 ctl 口径（做市结构核心 10 条 ∧ 坑位反弹三键；撤掉续六与 P31 持平的 6 条平滑趋势/短窗流速子句）；P31 market_maker_late_pit 保留 PT253 的 [120,450) 年龄窗与 16 条形态不动；PT253 → PT254。' + 'T387 方案A 续五修订二（2026-12-18 用户「market_maker_late_pit 改为 tokenAgeSec ∈ [120,450)」）：P31 年龄窗 120–450s（保留 lifetimeTradeVolumeBnb >= 4.8）；P32 late_pit_shakeout_reclaim 保持不变（90–420s）。T387 方案A 续六（2026-12-18 用户「把要求提高一些，它对于做市形态的检测应该跟 market_maker_late_pit 持平才对」）：P32 late_pit_shakeout_reclaim 判据的做市形态部分提升为与 P31 market_maker_late_pit 完全持平——恢复此前剔除的 6 条平滑趋势/短窗流速子句（actTotalBnb30s >= 2.5 / actTradesPerSec >= 1.5 / actTradesPerSec30s >= 1.5 / blockGapLe1Pct16 >= 80 / priceVsMean180Pct >= 10 / chg30Pct >= 0），判据 = 做市形态 16 条（共享 MM_LATE_PIT_CONDITION）∧ 坑位反弹三键；PT252；零新因子。' + 'T399（2026-12-18 用户看 t398-w0 票 MiMo 0x5925b973…7777：「强势做市币，也要检测做市币形态，检测标准要更严……一旦失去做市币形态，它需要更快卖出」「这个虽然是捆绑交易，但是额度太小了……看看加一个门，不买入最好」→ 裁定「上 卖腿 + 买门」）：卖腿数组末位追加 mmStrongShapeLostExit（强势做市币严格形态线连续破位 >=5s ∧ 浮盈<=20% 或回撤>=-10% → 立即全清；主包卖腿 20→21，位置 id sell_20_1）；买侧强势做市币 policy 激活 mm_thin_main_blocks（PT249）。五窗引擎 A/B：卖侧 sell-only Δ净 +0.5562B/ROI +0.29pt/5窗全正；买门 only Δ净 +0.2182B（拦 MiMo/Rune4 两负票）；两者合并 Δ净 +0.4712B/ROI +0.29pt/胜率 +0.30pt（较 sell-only 少 0.085B：MiMo 经卖腿 +0.1107 > 门拦 0）。' + 'T387 方案A 续五修订（2026-12-18 用户「不要求交易的持续性。把年龄 420 以上的高龄币干掉」）：后段做市双臂 P31/P32 与注册表判据两层同文——撤掉持续热度五子句，加高龄上限 tokenAgeSec < 420 ∧ 全史成交总额基础线 lifetimeTradeVolumeBnb >= 4.8。（2026-12-18 T387 方案A 续三（用户「原先的微涨做市买入臂不变，你增加的波段做市买入臂再加入进去，就是那个有专属卖腿的策略」）：候选 late_pit_shakeout_reclaim 改为独立波段做市买入臂——做市结构核心 10 条 ∧ 坑位反弹确认（dipActive==1 ∧ dipTriggerDropPct<=-12 ∧ dipReboundPct>=2），P32 maxTriggers6/冷却60s；恢复专属卖腿 dipBounceExit（回撤10%移动止盈 / 1800s 上限 / sell-gate-layer dip_bounce_exit 豁免，绑候选类型；卖腿 19→20）；旧微涨趋势 market_maker_late_pit 16 条原样保留并行；主包 v163→v164）（2026-12-18 T387 方案A 续二（用户「好，继续推进」）：候选 late_pit_shakeout_reclaim 改为独立波段形态——做市结构核心 10 条 ∧ shakeoutReclaim==1，剔除旧 late_pit 的 6 条平滑趋势/短窗流速子句（actTotalBnb30s/actTradesPerSec/actTradesPerSec30s/blockGapLe1Pct16/priceVsMean180Pct/chg30Pct）；旧 late_pit 平稳趋势腿原样保留并行；主包 v162→v163）（2026-12-18 T396 做市币破位-失活浮亏全清卖腿 mmBreakdownExit 增加低位门槛 currentVsLaunchPct < 70（用户看 t384-w0 票 NPC 0x83c4686c…7777 信号页「做市失位浮亏全清，应该在低点位进行。或者看一下，如何豁免误伤」→ 裁定选「相对发行价低位 cvs<70」；与 T390 宽松做市形态失位价位带下沿 70 同线；五窗静态 34/92 保留（卖出有效：持有 5min 比卖出多亏 0.65 B）；被豁免 58 例含 NPC 与多例卖后大反弹，持有 5/10min 相对卖出 +0.30/+0.52 B（静态仅方向，含 34 例继续跌 ≥20%）；主包 v161→v162，纯卖腿条件改变、零代码/PT/FP 改动）（2026-12-18 T387 方案A 续（候选做市类型纳入做市清单，卖出策略零新增）：late_pit_shakeout_reclaim 加入 market-maker-types 清单——P22/P23 回补条件与 mmShapeBreak/mmBreakdownExit/hardStopLoss 排除条件同步认候选；卖出仍 19 腿无新策略；主包 v160→v161）（2026-12-18 T387 方案A（用户认可「洗盘后收复」）：恢复 market_maker_late_pit 旧 16 条趋势延续判据 + P31 maxTriggers3/triggerCooldown30；另增独立候选类型 late_pit_shakeout_reclaim（active:false，判据=旧 late_pit 16 条 ∧ shakeoutReclaim==1：FA 15s 滚动高点急跌≤-12% 坑位事件后 5min 内收复坑前高点且现价站稳上方；新增买腿 P32 两层同文）；卖出侧零改动（19 卖腿不变）；主包 v159→v160）（2026-12-18 T387 修订三（用户裁定「卖出侧不动，有一部分代币应该是奔着出内盘去的」）：撤销 T387 修订一/二 的卖侧改动——主包移除 dipBounceExit 卖腿（卖腿回到 19 条、premiseFailExit 末位）、sell-gate-layer 撤销 dip_bounce_exit 豁免；仅保留买入侧修订二（market_maker_late_pit 结构形态核心∧坑位反弹 + P31 maxTriggers6/triggerCooldown60s）；主包 v158→v159）（2026-12-18 T360 落定续五 高点回撤锁利卖腿 profitLockExit 增加卖确认窗（用户裁定「增加适当的 debounce」）：bypassDebounce true → false + sellDebounce {debounceMs:1500, minTicks:3, maxWaitMs:60000}（与尖刺/止盈/弱庄同档）；主包 v157→v158（并行 T387 修订二已先占 v157）；条件/门层豁免不变）（2026-12-18 T387 修订二（用户指示基于分析决定瞬时子句去留 + 覆盖更多机会点位）：后段做市 market_maker_late_pit 判据收敛为结构形态核心（tokenAgeSec>=90 ∧ actTotalBnb>=1.4 ∧ actTotalBnb60s>=4 ∧ blockGapLe1Pct64>=60 ∧ bundle2WalletBnbShareWin32Pct>=60 ∧ firstBlockBuySupplyPct<25 ∧ tradedBlkWin60s>=16 ∧ minMaxBlockSpan>=8 ∧ athVsLaunchPct<=500 ∧ currentVsLaunchPct<=300）+ 坑位反弹三键（dipActive==1 ∧ dipTriggerDropPct<=-12 ∧ dipReboundPct>=2），剔除瞬时趋势/短窗流速子句（priceVsMean180Pct/chg30Pct/actTradesPerSec/actTradesPerSec30s/actTotalBnb30s/blockGapLe1Pct16）；P31 signalGate maxTriggers 3→6、triggerCooldownSec 30→60s；卖腿 dipBounceExit 仍绑定 market_maker_late_pit）（2026-12-18 T360 落定续四 高点回撤锁利卖腿 profitLockExit 五档回撤线修订（用户裁定）：≥40 −15→−20 / 27~40 −20→−25 / 15~27 −25→−30 / 10~15 −35→−40 / <10 −45 不变；主包 v155→v156；门层分档豁免与卖腿形状不变）（2026-12-18 T387 修订（用户纠正「将后阶段做市票的买入策略改成这个思路，不是增加新的 point type。做市币的形态不能丢」）：撤销 T387 首版新增的 high_cap_dip_bounce point type 与 P32 买腿；改为既有 market_maker_late_pit「后段做市」判据末尾追加坑位反弹入场子句 dipActive == 1 AND dipTriggerDropPct <= -12 AND dipReboundPct >= 2（原 16 条做市形态判据一字保留，两层同文）；专属卖腿 dipBounceExit 改绑 boughtByPointType == \'market_maker_late_pit\'（回撤 10% 移动止盈 / 1800s 上限））（2026-12-18 T386 买信号触发层冷却 1→3 秒（用户看 t384-w0 票 ONE 0x3160de…7777 信号页「早期买入策略，冷却时间一秒依然不够，信号发出的太密集」→ 裁定「改为冷却 3 秒」）：normalizeSignalGate.triggerCooldownSec 缺省 1→3 + 主包前期腿 P20/P22/P23/P26/P29 显式 triggerCooldownSec 1→3（P27/P31 显式 30 不变）；主包 v152→v153）（2026-12-18 T385 做市币价格上涨上限收紧（用户看 t380 五窗 w0 实验 e557a819 票 nobodyinc 0xad725184…7777：T376 currentVsLaunchPct 上界 200→600 太高，且后段做市 late_pit 无 currentVsLaunchPct 上限、案源票 curVs=530.18 被 P31 买入 −0.0514B；用户裁定「currentVsLaunchPct <= 200 可以适当扩大，扩大到 600 实在太高了」→ 选档 300）：主包 P26 普通做市币 / P29 早买待确认 condition currentVsLaunchPct <= 600→<= 300；P31 后段做市 condition 末尾追加 currentVsLaunchPct <= 300（保留 athVsLaunchPct<=500）；注册表 PT232 同文；强势做市币 P20 维持 600）（2026-12-18 T372 撤回（用户裁定「好，撤回吧」）：撤销 T372 修订的强势做市币无空块门臂 mm_empty_blk_rate（FP119/PT230 整臂删除，门行/FA 键 emptyBlkRateSinceMcap11Pct 一并删除；主包 P20 条件已为 PT220 原文、逻辑零变化、主包版本不变）（2026-12-18 T376 做市币判据放宽（用户裁定「firstBlockBuySupplyPct < 20 跟 currentVsLaunchPct ∈ [80,200] 都考虑放宽一些，尤其是后者，现在有高点止损机制后，应该对高价格抗性更好」→ curVs≤600 + 首块<25）：主包 P26 普通做市币 / P29 早买待确认 condition：firstBlockBuySupplyPct < 20→< 25、currentVsLaunchPct <= 200→<= 600；P31 后段做市 firstBlockBuySupplyPct < 20→< 25；注册表 PT224 同文（PT223）。）（2026-12-18 T377 用户裁定「买入信号触发层也加一个冷却吧，冷却1秒。触发 5 次改为 3次」（案源 T375 ctl w0 实验 026076af 票 GOAT 0xd4d84cc3…7777 信号页：P29 早买待确认 2.25 秒内触发 5 次——早买腿是前提腿，T110 全局 3 秒发射冷却被前提腿 unanchor 撤回、且前期腿无腿级触发冷却）+ 主包 P20/P26/P29 买腿 signalGate.maxTriggers 5→3（P22/P23/P27/P31 原已 3，全包 7 腿统一 3）+ 前期腿 P20/P22/P23/P26/P29 显式 triggerCooldownSec=1（P27/P31 显式 30 不变）；代码侧 normalizeSignalGate.triggerCooldownSec 缺省 null→1（T377 全局触发层默认冷却 1 秒）；主包 v149→v150）（2026-12-18 T372 修订（用户裁定「这个门只能针对 强势做市币」）：撤销 T372 写进强势做市币判据 / P20 的无空块子句，改由显式激活因子门臂 `mm_empty_blk_rate`〔FP113，`emptyBlkRateSinceMcap11Pct > 60`，仅强势做市币 policy 激活；不改分类不波及其它类型〕承担；主包 P20 条件恢复 PT220 原文，买腿条件仍与注册表条件逐字同文；主包 v148→v149）（2026-12-17 T373 用户裁定「mmStopLoss（做市币止损 ≤−25%）我认为是不合理的，因为有了高点回撤锁利臂（profitLockExit）加入，建议把这个策略删除」：删策略包卖腿 `mmStopLoss`（做市币止损-亏损全清，原 idx16/sell_16_1）；卖腿 20→19，其后 `mmBreakdownExit`/`profitLockExit`/`premiseFailExit` 位置前移一位（sell_16_1/sell_17_0/sell_18_0）；五窗 t370 基线（v144/145）本腿 0 信号零效应；主包 v147→v148）（2026-12-17 T372 强势做市币判据末尾追加无空块子句 `(emptyBlkRateSinceMcap11Pct IS NULL OR emptyBlkRateSinceMcap11Pct <= 60)`（用户「mcap ≥ 11 BNB，空块率 ≤60%，尽量降低误伤」；FA 新键=自首个块末市值 ≥11 BNB 的有交易块起至最新有交易块的空块率 %，distinct 块口径；未达 11 BNB/跨度<8/totalSupply 缺=null 放行）；主包 v146→v147）（2026-12-17 T371 用户裁定「做市回补 mm_recovery_reentry 可以删除，因为有了后段做市 late 这一臂，按道理如果做市币的形态没有破位，那么使用后段做市 late 臂买入更加合适」：删注册表类型 mm_recovery_reentry + 主包 P30 买腿（买腿 8→7，卖腿 20 不变）；主包 v145→v146）（2026-12-17 T360 落定续三 高点回撤锁利卖腿 profitLockExit 放开至全部策略（用户裁定「"高点回撤锁利"这个卖腿，当前所有的策略皆可用」）：卖腿条件去掉做市买入类型前缀 → 任意买入点类型持仓只要持仓期峰市值五档自峰回撤达线即立即全清；五档线/门层分档豁免/classifyExitKind 按签名归 mm_exit（P30 回补路径不变）一律不变；主包 v144 → v145（PT219 不变，纯卖腿条件））（2026-12-17 T370 买腿精简与触发配额：删 P1–P14 ladder 十四腿与 P16/P17/P19 三类停用专属腿，保留 P20/P22/P23/P26/P27/P29/P30/P31 共 8 买腿；signalGate.maxTriggers 前期 P20/P26/P29=5、后期 P27/P31=3、回补 P22/P23/P30=3（maxExecutions 仍 1）；P27/P31 加腿级触发冷却 triggerCooldownSec=30（上次触发后 30s 内本腿不评估，门拒也起算；T110 全局 3s 照旧）；P1–P14 删除后不再产生 normal 丢弃触发）（2026-12-17 T360 落定续二 高点回撤锁利卖腿 profitLockExit 补两档 + 门层分档豁免（用户裁定）：峰市值 10~15 BNB 回撤 ≤−35%、<10 BNB 回撤 ≤−45%，这两低档全部过滤门不拦（famous/smart/machine/recovery 等，留痕 exempt=profit_lock）；高三档（≥40 −15% / 27~40 −20% / 15~27 −25%）仅币龄 tokenAgeSec ≤90s 时豁免 famous/smart/machine 三在场门，币龄 >90s 后照常被 famous 等门过滤（缺证据 fail-closed 不豁免）；T363 续五 late_pit 恢复 famous/smart 拦截保留（低两档 any-gate 优先）；主包 v142 → v143（PT216 不变，纯卖腿条件 + 卖出门层代码））（2026-12-17 T363 续五落定 P31 market_maker_late_pit active:false→true 缺省激活（用户裁定「这一臂很好，先落吧，然后再慢慢优化」）；P31 判据含 athVsLaunchPct<=500 高买上限 + profitLockExit 对 P31 恢复 famous/smart 在场门拦截；主包 v141 → v142；PT214 → PT215）（2026-12-17 T367 早买确认判据改形态 + 前提失效因子卖腿 premiseFailExit：mm_early_confirm.premise.confirmCondition=普通做市币判据去掉 tradedBlkCount>=8 与 minMaxBlockSpan>=8 两条累积子句（普通做市币类型/主包 P26 判据不动）；原引擎硬出口 premiseExit 退役，改为策略包普通因子卖腿 premiseFailExit（condition `entryPremiseFailed == 1`，FA 新键 entryPremiseFailed，全清立即卖、走正常卖信号链路）；追加卖腿数组末位 index 19（位置 id sell_19_0）；卖腿 19 → 20；主包 v140 → v141；PT212 → PT213）（2026-12-17 T360 落定续 回补 P30 mm_recovery_reentry 做市离场后回补价位上限 currentVsLaunchPct 200→300（PT209；P30 腿条件与注册表类型判据两层同文；用户裁定「落cap=300」）：五窗引擎 A/B Δ净 +0.1576B / ΔROI −0.11pt（肥强 +0.1894 / 喜羊羊 +0.0122 / 丁未 +0.0102；新增成本 +1.40B）；随 v140 部署，同批含 T363 修订 P31 窗口加长判据 PT207、P31 active:false 未激活）（2026-12-17 T363 修订 做市币-后段做市 P31 判据窗口加长（PT207：age>=90 / actTotalBnb60s>=4 / actTradesPerSec30s>=1.5 / blockGapLe1Pct64>=60 / bundle2WalletBnbShareWin32Pct>=60 / tradedBlkWin60s>=16）；主包 v139 → v140）（2026-12-17 T360 落定 高点回撤锁利卖腿 profitLockExit（只做市类型；持仓期峰市值三档 ≥40 −15% / 27~40 −20% / 15~27 −25%，<15 不触发；全清立即卖；门层签名豁免 famous/smart/machine；主包 v138 → v139）：2026-12-17 用户裁定落定——近时间两窗（w0 +0.2057B / w1 +0.6537B）占优，否则实盘持续亏损扛不住；五窗 A/B 全量 Δ净 −3.4742B 但近期两窗正，卖飞右尾待扫描回补可能） 做市币-后段做市买入臂 P31 market_maker_late_pit（PT204，active:false 试验臂）：买腿数组末位追加优先级 31 专属腿（condition 与注册表两层同文；策略包 v137 → v138）；FA 新增窗口键 actTradesPerSec / tradedBlkWin30s / bundle2WalletBnbShareWinPct；做市类型清单加入 market_maker_late_pit → P22/P23/mmShapeBreak/mmStopLoss/mmBreakdownExit/hardStopLoss 排除条件同步；policy 全豁+塞单门；详交易台账 T363）2026-12-17 T355 做市币中途断流/下跌回补收窄：P22 downtrend_recovery_reentry 与 P23 stall_recovery_reentry 判据前置由 boughtByPointType IS NOT NULL 改为做市三类型条件——只回补做市币形态（中途断流/下跌卖出且形态未破）；非做市票不再走这两条回补，做市形态已破走 T353 mm_exit→P30；主包 v135 → v136；PT196 → PT197，零 FA/FP/SPT 改动）（2026-12-17 T353 做市离场回补买腿 P30 mm_recovery_reentry：做市专属卖腿（mmShapeBreak/mmStopLoss/mmBreakdownExit，classifyExitKind 新离场 kind mm_exit）清仓后 ≤300s 内重新走出确认上涨腿（P19 同款四道质量门 + riseLegAmplPct>=5 + currentVsLaunchPct 80~200 + max10sDropPct<=30 + 票龄 15s 下界/小盘子豁免）→ 回补一次；buyPhase repeat、rebought 跨腿去重；新类型 mm_recovery_reentry active:true；主包 v134 → v135，买腿 23 → 24；PT194 → PT195，零 FP/SPT 改动）（2026-12-16 T342 做市币破位即卖卖腿 mmBreakdownExit：做市三类型买入仓位 ∧ profitPercent <= -10 ∧（actTotalBnb < 1.4 或〔tradesPerSecSinceLaunch < 1.5 ∧ blockGapLe1Pct16 < 80〕）→ 立即全清（P1、cards all、bypassDebounce:true、冷却 10s）；四窗引擎 A/B Δ净 +0.4164 B / ΔROI +0.60pt / 4 窗全正；主包 v133 → v134，纯策略包追加卖腿、零代码/FA/PT/FP/SPT 改动）（2026-12-16 T338 捆绑拉盘离场腿加高热豁免子句 actTotalBnb15s < 1.9：近 15 秒成交额 ≥1.9 BNB 的热票不触发全清（留仓交其它卖腿）；三窗引擎 A/B Δ净 +0.2523 B / ΔROI +0.35pt / Δ胜率 −0.32pt；主包 v132 → v133）（2026-12-15 T324 做市形态破位卖腿低市值档改看「自买入以来最高价回撤」drawdownFromHighestSinceLastBuy：mid_cap〔8.1 ~ 13.4 BNB〕要求回撤 >=30% 才卖、low_cap/normal〔< 8.1 或市值不可得〕要求 >=40%，high_cap 及以上保持 profitPercent <= -20；案源 b2f2c713 人生曲线 0xcec2f0df…7777 买入 4 秒被洗在 −22.2%、卖后 44 秒 6.8×；主包 v131 → v132）（2026-12-15 其它区域精简：删毕业止盈② graduationTakeProfit2〔全库 0 触发〕→ 卖腿 18→17；删 T315/T321 三条已否证休眠专属买腿 P24 early_liquidity_entry / P25 even_liquidity_release / P28 hot_pullback_low → 买腿 26→23）（2026-12-15 T319 续二 PT171：新增买腿 P29「做市币-早买待确认」mm_early_confirm——active:true 缺省激活（用户「直接激活吧，可以创建一个新的实盘实验」），判据=普通做市币判据逐字只放宽三条证据累积子句（actTotalBnb>=1.4 / tradedBlkCount>=5 / minMaxBlockSpan>=5），premise={confirmType:market_maker_regular_pit, timeoutSec:3}（买入后 3 秒内普通做市币判据不成立即硬出口全清），policy 同普通做市币；买腿 25 → 26；做市类型清单 + mm_early_confirm（三条做市卖腿 mmShapeBreak / mmStopLoss / hardStopLoss 清单文本同步）；卖侧做市币止损档 SPT5；三轮引擎 A/B 四窗 Δ +1.3748 B / 去重 +1.1377 B、样本外 15.5h Δ −0.0163 B）（2026-12-15 T321 PT170：新增买腿 P28「热门票前期大幅回调低点」hot_pullback_low——active:false 试验臂、类型未激活=腿不组装=既有实验零行为变化；判据与注册表两层同文：票龄 40~300s ∧ 入场市值 ≥13B ∧ 回调低点较历史高点回撤 25%~40% ∧ 高点在 150s 内 ∧ 创建→历史高点用时 ≥60s ∧ 最新一笔是买入 ∧ 较回调低点反弹 1%~15%；FA 新键 athPullbackDepthPct / bounceFromPullbackLowPct / secSinceAthPeak / riseToAthSec）（2026-12-15 T317 续六 PT169：高点站住臂 P27 追加「买点前 famous 名单或聪明钱名单至少一个钱包买过」famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1——用户看完 15 张零参与票后裁定「形态非常差……干掉」；数据如实：零参与 177 回合胜率 45.8% / ROI 5.00%≈整体，拦后 ROI 持平、胜率 −2.1pt、净额 −1.77 B）（2026-12-15 T317 续四 PT168：高点站住臂 P27 追加「捆绑块扫筹 → 拿着不卖 → 小单托价」三条件拒：maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027 OR IS NULL；FA 新增 maxBlockBuyWallets / postSweepMedBlockBuyBnb 两键）（2026-12-14 T317 续三 PT167：高点站住臂 P27 追加 firstBlockBuySupplyPct < 29，拒绝首块直接大买拉高形态，连同上限 25 + chg5Pct >= 0 合并验证）（2026-12-14 T317 续二 PT166：高点站住臂 P27 买点市值上限 16 → 放回 25，保留 chg5Pct >= 0）（2026-12-14 T317 续 PT165：高点站住臂 P27 判据两处收紧——买点市值上限 25 → 16 + 新增「近 5 秒不跌」chg5Pct >= 0，条件不变其余腿）（2026-12-14 T317：买腿数组末位追加「高点站住的散户票」专属臂 P27〔pointType=high_hold_retail，默认 active:false 不组装，对既有默认激活实验零行为变化〕，买腿 23 → 24）（2026-12-13 简化清理：删除 famous 参与坑臂 P18〔famous_participation_pit〕与再点火回补腿 P21〔stall_reignition_reentry〕两条专属腿及其对应点位类型，买腿 25 → 23）现行最优交易策略包：ladder v39 十九腿（v34 十四腿+T224 黄金坑臂+T225 独舞臂 priority 17+T238 famous 参与坑臂 priority 18〔已删〕+T239 持续趋势臂 priority 19+T237 做市节奏臂 priority 20〔2026-11-25 用户提案「做市痕迹票：有庄在搞事，一般来讲会很强势」——金狗集合做市/操控 32 票实证 24 张闪电毕业票，节奏键 tradesPerSecSinceLaunch/blockGapLe1Pct64 识别+深砸坑 curVs≤120 入场〔用户裁定「那就取 120% 试试」〕+pointType market_maker_rhythm_pit active:false 迭代期，详见包腿 description 与交易台账 T237〕〔2026-11-25 用户提案「金狗『上涨趋势形成后一直拉盘』『散户慢速拉升盘』两分类单独成立一个 pointType」——steady_trend_climb 类型（PT41；PT47 act30s 3.9→1.9「砍吧」；PT48 athVsFloor<150「先卡」；PT49 chg30≤30+反磨顶「就这么搞吧」）专属自触发腿，域 30~80%+MA60 斜率带 5~60+act30s≤1.9+ath 幅宽门 双管，policy 全豁+stuffingOnly 先豁再收，详见包腿 description 与交易台账 T239〕〔2026-11-25 用户裁定「增加这个新的 pointType」+同日二修「那就不要要求非要完全离场……famous 持有并不是坏事」——famous_participation_pit 类型（PT38）专属自触发腿，案源来财 0xc84a…7777：famous 参与过+坑位+反弹确认形状，详见包腿 description 与金狗台账 JG-39〕；〔2026-11-23 用户裁定「把这个 pointType 对应的策略正式发布，合并到系统当前的交易策略中」——pointType strongbacker_solo_dance（PT19，policy actFront:pass+cheatCheck:g23NoE+臂豁免 fam_holding_thin/oversell_residual）；bt-v224 验证 LAB +225.81%/개구리씨 +138.48%/6 死盘全拦〕〔2026-11-23 用户裁定「把这个策略正式落定成当前策略的一部分」+「跟当前策略合并在一起」——T213~T223 系好散户币黄金坑买腿并入主包 priority 16 兜底臂〔T231：队列线 0.19+龄上界撤除；T232：冷窗 15s 线 0.4〕〕；T214/v35 初版强庄臂（firstBigBuyerHoldPct≥40 线）经 T215 命中面否证已回退留档——终版独舞九键重立为 T225）+ **T229 早回场 OR 臂**〔2026-11-24 用户指令「给常规的所有臂，也增加一个 earlyReturn 的或条件」——十四腿价格门改 (基线 OR (earlyReturn<15 ∧ curVs≤33.5))，GWC 0xb712 重生波回踩 30.26% 一窗错过案（JG-38 第二生命），常量与黄金坑臂同族〕+ 卖 10 腿（**T265 卖出体系重整** 2026-11-30：止盈 3 = 毕业①② + 收益100% 止盈 1 卡 / 止损 4 = 断流 55s + 下跌止损 A/B + 硬止损 −30 兜底 / 特殊 2 = 做市破位 + 尖刺上涨 1 卡；详见本说明末段）+ 五门 v1（FP32/D3.81/AF1/BP69）；T203 fpRetry=2 全买腿（2026-11-22 T203c 用户裁定「重评最多两次，一共 3 次」+「不需要延迟，只要 debounce 过了就行」——FP 拒后门内重评至多两次〔首评+重评共 3 评〕，重评间隔=debounce 节奏 200ms，30s 地平线；原 v2 fpRetry=1+间隔 2s 被 bt-v178 0xb6ee 案源本尊饿死；p18 参与坑臂 fpRetry=0——policy 全豁后 FP 恒过重评无意义）；burstCooldown 段已移除（2026-11-22 用户裁定「对金狗伤害太大」临时关闭 T189 两批卖出——批1/批2 承接窗对慢热承接形状结构性过短〔JG-4/13/19/34 攒批族：ZKind 24s 切+牛屁 29s 切均卖后 ×10 级〕，恢复=definition 加回 burstCooldown:{} 即可）；〔2026-11-26 用户裁定「Jev 已经充值，但系统可以不用再使用了；主包切因子代」（T241 Jev 退役）：cheatCheck/actFrontGate/buyPointCheck 三门 modules 版本键 v1（Jev 代 D3.81/AF1/BP69）→ v2（因子代 CF1/AF2/BPF3〔T243 起 BP 门只评塞单门，crash 形态是因子门 FP48 的一条臂〕，结论出自 factor-responders 纯函数零 Jev；Jev 代代码原样保留——回滚=键改回 v1 重部署）；factorCheck（FP47 本就纯代码）与 pointType 不变〕；〔同日 T242 用户指令「将 pointType 的开关激活改为实验层面可配置项」：专属触发腿 P16~P20 各带 pointType 绑定（腿↔类型绑定是包数据，类型激活是实验 config.pointTypes.active——未激活类型的专属腿不组装）；注册表缺省全激活=本包零行为变化〕；〔2026-11-28 用户提案「把识别上涨趋势的经验用到卖出侧」——T257 下跌趋势确认卖腿 trendLostSell：fallLegSec≥15∧fallLegDepthPct≥8∧（pp≤0∨curVs≤10）全清，bpt=steady 专属、factorSellFilter famous/smart 豁免签名，详见包腿 description 与交易台账 T257〕；〔2026-11-29 用户裁定「debounce 不要搞什么引擎级默认策略，每一个卖腿都要有自己的 debounce 策略跟冻结时间，都得配置，全部作为卖出策略的一部分」——T263：卖腿去抖逐腿显式配置进包（引擎级 sellDebounce* 缺省退役，缺配置即拒启）：立即卖 5 腿=断流双臂/做市破位/高浮盈保护/famous-trim 腿 B（bypassDebounce），确认窗 15 腿=sellDebounce 三键齐全（普通窗 冻结 3500ms·证据 5tick·上限 120s ×12〔含 T257 下跌趋势确认腿——v67~v76 为立即卖，本版改普通窗〕；止损 -30 证据 8tick；pump 失衡 冻结 2000ms·证据 2tick；famous 进场撤离/trim 腿 A 冻结 2000ms 纯时间）；除下跌趋势腿外各腿生效值与 v76 在现行实验配置下逐腿相同，详见交易台账 T263〕；〔2026-11-30 用户裁定「当前，卖出腿杂而乱，尚未形成一个体系，导致卖出点位本质不可控，不可靠，极难改进……将卖出策略分类，落定，不符合当前理念的细节需要修改」——**T265 卖出体系重整，卖腿 20 → 9（主包 v77 → v78）**：止盈 = 毕业止盈①②（不变）+ 收益100% 止盈 1 卡（chg5/chg30 双负动量门 → 下跌臂检测 fallLegDepthPct >= 5，冷却 80→60s，去抖 1500ms·≥3tick·60s）；止损 = 断流止损（双臂并一腿 55s，almost 域 90s 延长退役，冷却 10s——被过滤门拦截后每 10s 重试，引擎 T265 改动：拦截即起腿冷却）+ 下跌止损 A（fallLegSec >= 15 AND fallLegDepthPct >= 15，全部持仓，原 trendLostSell 的 steady 限定与浮亏/低位限定撤销）+ 下跌止损 B（腿内跌幅 >= 25 不看腿龄）+ 硬止损 −30（保留兜底）；特殊情况 = 尖刺上涨（新腿：5 秒涨幅 >= 30% 且浮盈 >= 20% 卖 1 卡，冷却 60s）+ 做市破位（不变）；退役 12 腿 = 回撤保护 6 条（-25 全清/减卡、-35 全清、-15 锁盈、高点停滞、市值拱形）、高浮盈保护、pump 失衡、时间止损、famous 三条；T257b 全腿豁免线同步 12 → 15；**T265 续二（2026-11-30 用户看基线实验逐票复盘后的反馈修正，主包 v78 → v79）**：① 新增下跌止损 F（追加在卖腿数组末尾——priority 1、同优先级内评估序在做市破位/下跌止损 A·B 之后，既有 9 腿位置 id 不变：当前下跌腿持续 >= 5s ∧ 腿内跌幅 >= 15% 全清〔**只缩腿龄不降深度**——用户原话「我觉得对于低市值代币，下跌腿可能 15 秒有点长」说的是腿龄；首版把深度也降到 10%，在 10~15% 的浅回调里把后来的赢家提前卖了（集合窗对拍相对无 F −0.31pt），改回 15% 后 +0.36pt〕，去抖 1000ms·证据 1tick·上限 3s，冷却 10s；「卖出信号发出偏晚，已经没垫背的才卖」）；② 下跌止损 A/B 确认窗按卖出点位类型覆盖 sellDebounce.byType（中等市值 mid_cap 冻结 8000ms·证据 5tick·上限 60s——「卖早了，市值中等，debounce 需要久一点，卖出的时候不能是买入/或者短线上涨趋势」；低市值 low_cap 与地板市值 normal 冻结 1000ms·证据 1tick·上限 3s——成交稀疏票上 3tick 证据凑不齐、60s 上限强制才卖；其余类型基础三键 2500ms·3tick·60s 不变）；门侧（卖出点位类型 policy，不进包——触发是触发、过滤是过滤）：中等市值强下跌线 15s·15% + 短线在涨/主动买占优同样过滤，低/地板市值不设强度线（下跌止损不过滤），新增第七门「低活跃度断流过滤」（买入点位前 30s 成交额低 ∧ 断流时价格基本未跌 → 断流信号过滤/只接纳更长断流；**缺省关闭**——引擎 A/B 两种模式皆负：集合窗 filter −1.24pt / extend −0.78pt，实验级或类型 policy 显式写参数才启用）；本说明前文关于卖腿的描述（卖 18 腿/断流双臂/T257 下跌趋势腿/立即卖 5 腿 确认窗 15 腿等）自 v78 起为历史留档，详见交易台账 T265〕；〔**T270（2026-11-30，主包 v81 → v82）**：下跌止损 A/B 低 / 地板市值 byType 与全类型 F 腿的确认窗等待上限 3s → 60s——零证据不盲卖（窗内零新 tick 不按陈旧快照强制卖，等下一笔 tick 当证据；断流交给断流止损腿 55s）；用户看完八臂对拍后裁定采用：集合窗 ROI 15.16% → 16.07%（+0.92pt / +0.5965 B，变好 15 / 变差 21，收益集中在一张票）。T268 弱庄四腿见各腿说明。详见交易台账 T268 / T270〕〔**T277（2026-12-01，主包 v83 → v84）**：用户裁定「本质上就是买入点位不能在下跌腿里，下跌必须是新一轮下跌，或者持续下跌」——案源 w1019 问·九天 0xa7d0fe…7777（信念坑抄底买点天然处于旧腿中，fire 时腿龄 4.2s/深度 20.45% 全是买入前跌出来的，持有 2.8s 腿龄凑满 F 腿线即平盘止损、39s 后 +122%；9 票信念坑 6 票同形状、买后新增深度 ≈0）+ 用户点名 BIGNANCE 0x2b8afe…7777 同形状确认。下跌止损 A/B/F 三腿判据键换买入后有效腿两键 fallLegSecAfterEntry/fallLegDepthPctAfterEntry（FA `_trendCognitionFactors` 评估时现算零锁存零引擎接线）：SecAfterEntry=min(腿龄, 持有时长)、DepthAfterEntry=新腿（腿起点在买入后）取全腿跌幅 / 旧腿延续取「买入后新增跌幅」（全腿跌幅−买入时刻已存在跌幅，fire 价锚→腿起点价反推）——「新一轮下跌」全腿算、「持续下跌」只算买入后新增、旧腿停滞/反弹恒不过线；持仓锚缺失 → null 不触发（与 profit 族同款降级，硬止损 −30 兜底）。第六门强度线判据与 T257b 豁免判据同批换键（sell-gate-layer/factor-sell-filter 两处同步、对拍转录一致）；腿签名 includes fallLegSec 子串匹配天然兼容两代条件串；收益100%止盈腿不改（浮盈 >100% 必已确认摆动反转、旧腿必已重置）。详见交易台账 T277〕〔**T278（2026-12-01，主包 v84 → v85）**：用户看 9 票小集合对拍 v84 臂 KASUMI 0x13029196…7777 信号页后裁定「地板市值的止损卖出不需要着急了，debounce 可以加一些（都跌到这里了，适当多等一小会儿几乎不会亏，但是可能价格弹回去）。具体修改我觉得可以把触发层的下跌卖出臂，通过市值拆分成两个下跌卖出臂，地板市值 debounce 多一些，至少这个 case 救回来」——下跌卖出臂按市值拆两组：A/B 腿加 marketCap >= 6（byType 去 normal 档）、F 腿加 marketCap >= 6（地板票不快斩——F 的存在理由就是低市值要快）、新增 A 地板臂/B 地板臂追加卖腿数组末位〔条件 (marketCap < 6 OR marketCap IS NULL) ∧ 同线 AfterEntry 判据；确认窗 8000ms·≥5tick·60s 慢窗与中等市值同档〕——地板臂与非地板臂互斥完备（地板 = normal 档 <6 或市值不可得，与 SPT2 归档同口径）；既有位置 id 零漂移。小集合对拍：v84 臂 299b7527 +0.3085 B / ROI 17.14% 为基线，KASUMI 在 v83/v84 均被快窗斩在 −12.4%@25s。详见交易台账 T278〕〔**T279（2026-12-01；本条随下次发版进库）**：再点火回补腿 P21——买过并清仓的票安静 ≥60s 后再点火时回补一次（buyPhase=repeat、每票至多一次），条件=再点火形状 + 两道门（点火 ≥0.09B / 现价 ≤+50%）+ 三条形态门（历史最高位置 ≤+120% / 全史任意 10 秒急跌 ≤30% / 票龄 15~1200s）；pointType 类型 stall_reignition_reentry **active:false 未激活**（2026-12-01 用户裁定「这一臂先把代码落了，但是先不激活（ROI 不到 15% 且收益聚焦，我觉得风险略高，之后再优化一轮再说吧）」）=本腿缺省不组装、现行买卖零行为变化；实验级 --point-types 显式列出才启用。配套 FA 新键 max10sDropPct（全史任意 ≤10 秒窗最大跌幅，只加键零行为变化）。详见交易台账 T279〕〔**T280c（2026-12-01，主包 v85 → v86）**：用户看冷寂坑 14 票信号页后裁定「买入点位之前，应该有足够长的冷寂期。我看好多票，根本谈不上冷寂，至少买入之前，这个票要有5分钟以上断流」+「本质上临近买入存在一段就可以。但是这些票，我觉得一半根本没空窗，就是活跃度降低了」——P16 冷寂坑腿条件加 `maxTickGapSec >= 300`（FA 新键：全史最长 tick 静默单调锁存——fire 前历史任意位置存在过 ≥5 分钟断流段即可，不要求紧贴买点；null=票史不足两笔 fail-closed；防回拨=只认 ts > lastTickAt 的新 tick 间隔）。实证 T276 冷寂坑 14 票：满足 6/14〔下雨了 730s/嘟嘟 13702s/SXSI 18629s/whale 1275s/币安好物 394s/四赤哈阵 370s——唯一大赢家下雨了在保留侧〕；不满足 8 张〔제로 158s/大表哥 30s/WWM 122s/家 59s/お兄ちゃん 227s/Cedric 79s/羊行千里 268s/SI 151s〕全是平盘/微利 Σ+0.04=「假冷寂」（近窗成交额低但从未死寂）正是本线要挡的面。类型判据同串（PT101）。详见交易台账 T280c〕〔**T280g（2026-12-01，主包 v87 → v88）**：用户裁定 0x8ea194 案「买入后有非常明显的作弊行为，两次连续大数量捆绑买入（应该立即卖出），可以增加一个卖腿」——新增捆绑拉盘作弊离场腿 bundlePumpExit 追加卖腿数组末位：条件 `entryBundleBuyClusters >= 2`（FA 新键：入场后「同块 ≥5 钱包买入、簇合计 ≥0.2B」捆绑簇计数，首买锚前不计；不等额也认=补 T147 等额簇检测漏检面）、bypassDebounce 立即全清、P2 与止损同级。案源两簇各 9 钱包 0.991B/0.495B 两秒拉价 +31%、峰值 +48% 未拿住 −2.6% 离场。详见交易台账 T280g〕〔**T310（2026-12-07，主包 v104 → v105）**：三条回补腿（P21 再点火 / P22 下跌回补 / P23 断流回补）「防接盘」门槛 tokenAgeSec 15~1200s → tokenAgeSec>=15 ∧ (tokenAgeSec<=1200 ∨ lifetimeTradeVolumeBnb<=10)（小盘子豁免臂）——CZ人生 0xb08c82…7777 断流卖出时 46min 却仅 35 笔/3.16B 被年龄误判「后期」、卖出后 +956% 未回补；标定三窗 353 离场事件显示「交易额」维度无区分度（该回补票 vol 中位 12.3B 反而高于卖对票 6.6B）→ 保留年龄上限、仅小盘子豁免；线值 10B 覆盖 CZ人生+组2 冷寂坑 5/11。详见交易台账 T310〕+T313 普通做市币臂 priority 26〔2026-12-10 做市识别两版并存：旧做市节奏臂 P20 的类型改名「强势做市币」、缺省不激活=本腿不组装；新臂判据=对拍变体 a2g80f20_sp110_b70_not10 两层同文，类型 policy 显式激活四条做市门臂〔卖压偏重 / 臭名昭著钱包重仓 / 巨大购买块 / 大单钱包已出货〕；做市专属卖侧逻辑两个类型都认〕' + 'Boss 落定 B（2026-12-22，P-20261222-0043-early-pullback-p34-repeat + P-20261222-0043-early-pullback-band140；主包 v181→v182）：early_pullback_hold_refined 注册表 active:false→active:true；买腿数组末位追加 P34 repeat 回补腿（priority 34 / buyPhase repeat / cards 4 / maxExecutions 1 / pointType early_pullback_hold_refined / signalGate 同 P33 maxTriggers 3 · triggerCooldownSec 30 · bpPassLevels [good,neutral] · fpRetry 0 / condition=P33 12 子句逐字同文 + rebought IS NULL + boughtByPointType != early_pullback_hold_refined；P33+P34，买 12→13 腿；运行时 leg id buy_<序>_34 动态组装；rebought IS NULL 跨腿一次去重）；完整栈=C1 epr_gmgn_crowd_high + band140 below_140/above_450 + vol<30 epr_lifetime_volume_high + P34 repeat；PT301/FP159/SPT8；Boss 显式 override 落定 B（非 OOS，探索性五窗 A/B 后 Boss 裁定）。';
const PACK_DEFINITION = {
  "buyLegs": [
    {
      "action": "buy",
      "priority": 20,
      "pointType": "market_maker_rhythm_pit",
      "condition": "tokenAgeSec >= 3 AND (actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100) AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 55 AND firstBlockBuyAmountSharePct < 25 AND tradedBlkCount >= 7 AND minMaxBlockSpan >= 7 AND bundle2WalletBnbSharePct >= 60 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 212 AND currentVsLaunchPct <= 600 AND marketBnbPerWallet10m >= 0.26 AND sinceLaunchTrades <= 80 AND tradedBlkCount <= 20 AND famousBuySharePct <= 20 AND famousHoldSharePct <= 15 AND (famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100 OR (blockLiquidityMedBnb >= 0.83 AND blockLiquidityCv <= 0.72)) AND top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40 AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "做市节奏臂（T240 2026-11-25 用户提案「做市痕迹票：有庄在搞事，一般来讲会很强势」——金狗集合做市/操控 32 票实证，pointType 类型=market_maker_rhythm_pit〔PT50，label「做市节奏盘-每块有交易-机械阶梯拉盘-中途深砸次低价坑-闪电毕业暴拉币」，active:false 迭代期〕）。形状六键：①龄窗 3~60s（★刻意不含全腿 15s 抢速门——bt-v261 实证 32 票 28 张零信号：做市票 15s 时价格已 +200~500% 或已毕业，现行腿结构性够不着；3s 下界=节奏键至少 2 个间隔有据）②tradesPerSecSinceLaunch≥1.5（新 FA 键=全史笔数÷秒龄；做市中位 2.47 vs 对照 0.57，对照最高 1.23）③blockGapLe1Pct64≥85（新 FA 键=最近 64 tick 块间隔 ≤1 占比=「每 block 都有交易」的因子化；做市中位 95.1 vs 对照 61.2）④mcapFromPeakPct≥30（坑=拉盘中途深砸——深度≥30% 谷后回升≥50% 谷深，n=166 坑实证）⑤价格域（**v2 二修 2026-11-25 用户裁定「使用 curVs，阈值可以调整，但 earlyReturn 的定价太依赖首次购买的额度，可以作为辅助」**：主价键 curVs≤200〔平台地板锚稳定；v1=120 实测 bt-v262 闪电票零 fire——引擎口径坑谷分布+回测 debounce 200ms 评估网格双重夹击下单 tick 通过窗撞不上，组合扫描 200/30 档召回 7 张闪电票且假阳性面 10 最小〕OR 辅助臂 earlyReturn≤30〔首价尺救援兜底，扫描实测零边际〕）⑥actTotalBnb≥0.1（ladder 全腿基线）。实证基础（182 case_ticks+graduation 事件）：24 张闪电毕业票 flap 生命 9~72s（MINI CAO 17s +598%/币安生活 9s +955%/BABYSTAR 15s +597%，graduation 事件逐票核实）；节奏三指标与对照干净分离（30min 窗中位 tps 2.47 vs 0.57/blkCov 81% vs 17%/gapLe1 95.1% vs 61.2%）；早期窗（龄 3-60s fire 口径）MM 28/32 命中、对照 2/14（假阳性面以回测对拍定夺）；召回上限 ~10/28〔币安生活/BSI 类坑浅或坑晚于 +300%，任何合理线值接不住=「超快拉盘票不跟」自然边界〕。门链=pointType 全豁 policy（FP skip/AF1 pass/cheat skip/BP stuffingOnly——秒级生命 Jev 门物理赶不上〔awaitMs 15s 级 vs 坑持续 1-3s〕，做市形状天然触发 wash/slow_grind 假阳性〔一姐案 A_strong 同款〕；引擎拉黑短路在门链外层保留；BP67 塞单门零成本兜底；T234 定稿同款论证）。超快票（生命 <5s）live 物理接不住，用户裁定「可以不跟」——virtual 照抓，live 认漏。active:true（2026-11-25 翻 true 对拍 bt-v264 +3.8973 兑现；**v3 收紧 2026-11-27 用户 review 全局 fire 集后「先修一波」**：①坑加深 mcapFP 30→40〔价格再压〕②前期过热否决臂 athVs<400∨chg30>20〔标签 10/10〕③双轨已随 v4 撤销→无条件 chg30Pct≥0∧chg10Pct≥0〔用户裁定「近买点须上涨趋势/出坑再买」；出坑模拟推迟 10.8s/价代价 1.4%/正票率 +3pp〕④极端热帽 actTotalBnb30s≤40；**v5 节奏键深坑冷却豁免臂 gapLe1≥85∨(mcapFP≥50∧gapLe1≥75)**〔DYOR 案出坑时刻节奏键衰减 83~84 被卡〕；**v6 暴跌点位地板 chg5≥-10+长窗趋势 chg60≥0∧chg300≥0**〔用户裁定「1/5 分钟趋势全正拒绝接刀」「买入点位本身是暴跌也不行」；crashSpeed/市值线数据否决〕；**v7 actTotalBnb 0.1→2 已回滚（PT59）〔bt-v316 A/B 净 −0.66 否决；暴跌组/过热组两线数据否决〕**；**v8 龄下界 3→12 已回滚（PT61）〔bt-v317 A/B 否决：13 张 age<12 赢家仅 2 再触发，净 −2.28〕**；**v9 秒级暴跌地板 chg3Pct≥-5 已回滚（PT63）〔「临近买入的数秒在暴跌/买入时在暴跌」；bt-v318 A/B 否决：切 22 票含 7 正 −2.36 vs 15 负只省 +0.90+换点 −0.09 = 净 −1.56——深坑票 chg3 回正时龄窗/节奏键已衰减永久错过，fire 点扫描「切 18 票零正」被引擎打脸；同轮「买入前 block 涨跌」recentBlockDropPct 地板扫描否决——正票 rbd 中位 43.8 比负票 40.4 还深，任何线切 14~16/17 正，深坑入场天然在暴跌块里〕**；**v10 curVs 下界 50（PT64）**〔「做市代币价格前期不会太低」——fire 点扫描正票 curVs 中位 102 vs 负票 58，curVs<50 切 21 票〔2 小正 +0.035 vs 19 负 −0.739〕净 +0.70；出生价维度零分离否决〔bonding floor 恒定，<5e-9 切 4 正 1.87〕、fire 绝对价 <8e-9 否决〔Faceless 6.23e-9 被切〕；语义=离发行价太近的坑不做；bt-v319 A/B 兑现 +0.6608〕**；**v11 actNewTraders≥15 ∧ shortWin≤40（PT65）已回滚（PT66）**〔「因子过滤分析·胜率优先」；bt-v320 A/B 否决：净 −0.145——DYOR 头号赢家 +0.962 fire 点 actNewTraders=14 差 1 钱包被 15 线切掉永不回；面板 dump 漏 DYOR〔信号 strategyName=undefined〕+v315「拒 26(正1)」未查身份；actNewTraders 轴降线 ≤12 待重验〕**；**v12 shortWin≤40 单轴（PT67）已回滚（PT68）**〔「追高盘不接」；bt-v321 A/B 否决：净 −0.4597——DYOR 又被切〔引擎 fire 时刻 shortWin 51.07 vs 重放 23.98，净买环到达序尾 20 笔快变量 fire 点重放无法对齐〕；慢变量键扫描可信、快变量键不可信〕**；**v13 GMGN 画像保护臂 gmgnProfiledBuyerPct≤80（PT69）**〔「GMGN 钱包比例因子作为保护」——FA 新键=全史买家中画像库命中占比〔名单快照 5271 址〕；扫描 ≥86% 4 张全负、赢家天花板 SXSI 74、DYOR 64.3 距线 15.7pt；v10 之上边际 ≈+0.07；引擎 A/B=bt-v322 检验中〕〔买卖合计；T244 部件同款键极端尾部 12 张零正零右尾〕⑤earlyReturn 辅助臂移除）〔**T299 续四（2026-12-04 做市识别重构同步）**：condition 整体对齐 PT133 类型判据——T298/T299 已把做市识别从 T240 节奏/趋势键重构为「捆绑钱包+大额+慢涨+庄有钱」（bundleBlockDensityPct≥55 + bundle2WalletBnbSharePct≥60 + firstBlockBuyAmountSharePct<25（T362 首块口径；原 firstBlockBuyShare<0.25 是首买起 3s 脉冲窗键）+ tradedBlkCount≥8 + minMaxBlockSpan≥8 + 庄无钱门 actTotalBnb≥3.75∨curVs≤100 + curVs∈[80,600] + blockGapLe1Pct16≥85）；本腿旧 condition（T240 v1~v13 的 curVs 50~200/龄窗 3~60s/mcapFP≥40/athVs<400∨chg30>20/gmgnProfiledBuyerPct≤80 等）已退役——否则类型判据命中但专属腿不触发，做市臂实盘/回测空转〕〔T313 2026-12-10 做市两版并存：PT144 起：类型改名「强势做市币」且缺省不激活——本腿保留、缺省不组装（实验级 --point-types 打开旧类型才组装）；新形态识别器见末位 priority 26 普通做市币臂",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 22,
      "pointType": "downtrend_recovery_reentry",
      "condition": "(" + MM_TYPE_COND + ") AND lastExitKind == 'downtrend' AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) AND riseLegAmplPct >= 5 AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) AND secSinceLastExit <= 300 AND currentVsLaunchPct <= 100 AND rebought IS NULL AND max10sDropPct <= 30 AND tokenAgeSec >= 15 AND (tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)",
      "maxExecutions": 1,
      "buyPhase": "repeat",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "纠正过错式买入·臂1「下跌止损后·涨势恢复回补」（T？2026-12-02 用户「如果是因为止损卖出，那么就因为涨势恢复买入」；pointType 类型 downtrend_recovery_reentry active:false 未激活=本腿缺省不组装，实验级 --point-types 显式列出才启用）。形状=下跌止损清仓（lastExitKind=='downtrend'，FA 锁存最近一次策略卖出腿 kind、卖出成交点覆盖写）后，票重新走出确认上涨腿（**T296 续二 PT120**：riseLegSec>=15 OR (chg5/10/30 全正 AND surgeStartSec>=15)——「下跌后恢复上涨」且腿持续一段时间；再叠首买持续上涨臂 P19 同款三道（时间版集中度 riseConcentrationPct<85、块版集中度 tradedBlkConcPct<60、块窗涨幅带 tradedBlkChg5Pct∈[0,40)）四道上涨腿质量门；riseLegAmplPct>=5 保留——无上涨腿 null fail-closed、下跌腿 riseLegSec=0 有证据零值，只认确认上涨，不追还在跌的票）。buyPhase:'repeat'=首回合买→全卖完成后才可见、每票至多一次（maxExecutions:1）；rebought IS NULL=跨腿每票补一次去重（与臂2 共用 rebought 锁存）。门=T279 P21 同款三道（价≤+50% / 未大火 athVsFloorPct≤120 / 无作弊式砸盘 max10sDropPct≤30）+ 票龄 15~1200s 双边（下界 15s=首回合买腿最小下界，preFilter 并集红线）。门控全在本腿条件、类型 policy 全豁+塞单门（回补信号锚前窗天然低活跃，常规门链必拦——T210 停滞再启动同款结构性冲突）。离线探索（通用回补 421 回合）：下跌卖出后回补 181 回合 +1.62B（边际 +4.47%），加「恢复上涨」门 riseLegSec>0 把边际提到 +6.11%（=0 还在跌只有 +1.88%）——引擎 A/B 待跑。详见交易台账〔T310（2026-12-07 用户裁定）小盘子豁免臂：防接盘门槛 tokenAgeSec 15~1200s → tokenAgeSec>=15 ∧ (tokenAgeSec<=1200 ∨ lifetimeTradeVolumeBnb<=10)——CZ人生 0xb08c82…7777 断流卖出时 46min 却仅 35 笔/3.16B（冷寂坑）被年龄误判「后期」、卖出后 +956% 未回补；标定三窗 353 离场事件显示「交易额」维度无区分度（该回补票 vol 中位 12.3B 反而高于卖对票 6.6B）→ 保留年龄上限、仅小盘子豁免；线值 10B。详见交易台账 T310〕",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 23,
      "pointType": "stall_recovery_reentry",
      "condition": "(" + MM_TYPE_COND + ") AND lastExitKind == 'stall' AND (lastExitWeakZhuang != 1 OR lastExitWeakZhuang IS NULL) AND anchorTickIsBuy == 1 AND anchor15sMaxBuyBnb >= 0.09 AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) AND riseLegAmplPct >= 5 AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) AND secSinceLastExit <= 300 AND rebought IS NULL AND max10sDropPct <= 30 AND tokenAgeSec >= 15 AND (tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)",
      "maxExecutions": 1,
      "buyPhase": "repeat",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "纠正过错式买入·臂2「断流后·交易流恢复回补」（T？2026-12-02 用户「如果是因为断流卖出，那么就因为交易流恢复买入」+「断流后恢复的交易趋势是下跌，那么也不行，恢复上涨才买」；pointType 类型 stall_recovery_reentry active:false 未激活）。形状=断流止损清仓（lastExitKind=='stall'）后交易流恢复（quietSpanMs>=60s 安静再点火：最新一笔是买入 ∧ 15s 内最大单笔买 ≥0.09B）且恢复是上涨（**T296 续二 PT120**：riseLegSec>=15 OR (chg5/10/30 全正 AND surgeStartSec>=15) + 时间版/块版集中度 + 块窗涨幅带四道上涨腿质量门，对齐首买 P19；riseLegAmplPct>=5 保留）。相对 T279 P21（stall_reignition_reentry，不区分离场原因）是本腿的收紧版：加 lastExitKind 离场锁存 + 恢复上涨门（T279 的「一根点火买单」形状对应 riseLegSec (0,5]s 桶、离线实测 −8.97%，确认上涨腿才是 +6.2% 桶）。buyPhase:'repeat'/maxExecutions:1/rebought IS NULL 跨腿去重同臂1。门与票龄子句同 P21/P22。离线探索（通用回补 421 回合）：断流卖出后回补 214 回合 +2.44B（边际 +5.70%），加「恢复上涨」门 riseLegAmplPct>=5 边际 +6.41%、>=10 边际 +10.71%（大赢家保留 89%/61%）——引擎 A/B 待跑。详见交易台账〔T310（2026-12-07 用户裁定）小盘子豁免臂：防接盘门槛 tokenAgeSec 15~1200s → tokenAgeSec>=15 ∧ (tokenAgeSec<=1200 ∨ lifetimeTradeVolumeBnb<=10)——CZ人生 0xb08c82…7777 断流卖出时 46min 却仅 35 笔/3.16B（冷寂坑）被年龄误判「后期」、卖出后 +956% 未回补；标定三窗 353 离场事件显示「交易额」维度无区分度（该回补票 vol 中位 12.3B 反而高于卖对票 6.6B）→ 保留年龄上限、仅小盘子豁免；线值 10B。详见交易台账 T310〕",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 26,
      "pointType": "market_maker_regular_pit",
      "condition": "tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 8 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 8",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "普通做市币臂（T313 2026-12-08 ~ 12-10；2026-12-10 用户「整理一下当前正在回测的策略，老的做市臂不要删除，可以给一个\"强势做市币\"的名字，然后再增加一个新的 普通做市币 买入臂，也就是正在迭代的新做市臂」）。pointType 类型=market_maker_regular_pit〔PT144，label「普通做市币-每块有交易-同块钱包成对买入-台阶式拉盘-中途回调次低价坑」，active:true〕——**判据与本腿两层同文**（单测对锁；改判据须同步注册表与本腿并重新部署）。背景=做市币形态换代：9~11 月的「闪电毕业」形态（10 秒 10~50 笔 / 9.8 BNB / 生命 26 秒）在 12 月变成「温和首波 → 控盘持有 → 台阶式二波」（14 笔 / 2.8 BNB / 生命 17 分钟，同块两个钱包等额买入的「钱包对」是主特征），旧识别器在新数据区金狗召回 1/29。判据十一子句：龄 ≥3 秒 ∧ 近 10 秒成交 ≥2.5 BNB ∧ 自发行 ≥1.5 笔/秒 ∧ 近 16 tick 块间隔 ≤1 占比 ≥80（每块都有交易）∧ 同块 ≥2 钱包买入块的 BNB 占比 ≥60（同块钱包对）∧ 首块买入占总供应 <20% ∧ 开盘捆绑簇占比 ≤40 ∧ 现价较发行价 +80% ~ +600% ∧ 有交易块数 8 ~ 70 ∧ 最低价块到最高价块跨度 ≥8。门链=类型 policy（FP 整门直通 + 显式激活四条臂：卖压偏重 mm_heavy_sell_pressure / 臭名昭著钱包重仓 mm_notorious_holder / 巨大购买块 mm_giant_buy_block / 大单钱包已出货 mm_big_buyer_dumping〔PT145 补齐落库计划；PT144 首版只带前两条〕；AF1 直通 / cheat 跳过 / BP 只留塞单门）——「触发是触发、过滤是过滤」：识别只管认出来，买点好坏交给门。对拍（182 同提交对照臂 PGONE，2026-12-10）：金狗 68 集合 26 票 +6.2778 B、两个 36h 窗 119 票 +1.1875 B / 108 票 +4.5114 B。signalGate 同旧做市臂（maxTriggers 1 / fpRetry 0——秒级生命不做门内重评）。全档 docs/做市币识别-新旧形态差异分析与调整方案.md + 交易台账 T313。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 27,
      "pointType": "high_hold_retail",
      "condition": "tokenAgeSec >= 180 AND minMcap180s >= 10 AND relTrades180s >= 6 AND marketCap <= 25 AND holdersExDust >= 15 AND (famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1) AND firstBlockBuySupplyPct < 29 AND (maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027 OR postSweepMedBlockBuyBnb IS NULL) AND actTotalBnb30s <= 4.5 AND anchorTickIsBuy == 1 AND chg5Pct >= 0 AND (fallLegSec < 15 OR fallLegSec IS NULL) AND riseLegAmplPct >= 7",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 30
      },
      "description": "高点站住的散户票臂（T317 2026-12-14 用户裁定新增点位类型 high_hold_retail〔PT164，active:false 试验期不激活〕，追加在买腿数组末位=既有 23 条买腿位置 id 零漂移）。理念=价格拉升后持续长时间不跌穿市值底线（持平/慢跌/微涨/短暂停滞均可）的散户高认可度票，排除拉盘过快高点接盘票；阶段一先在金狗 190 集合（afd3c34f）构建高召回、与普通做市币互补的基线，阶段二在四窗迭代门控。判据与注册表两层同文：龄 ≥180s（不设上界；红线 14 并集不变）∧ 过去连续 180s 最低市值 ≥10 BNB ∧ 180s 内可靠成交 ≥6 笔（排零成交冻结死尸、容忍短暂停滞）∧ 当前市值 ≤25 BNB ∧ 有效持币人 ≥15 ∧ 名单参与（T317 续六 / PT169：买点前 famous 名单或聪明钱名单至少一个钱包买过 famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1，两名单缺席=恒拒）∧ 首块买入占总供应量 <29%（T317 续三 / PT167：拒绝第一个 block 直接拉起来拉很高，首块闭合永久锁死、不随时间稀释、零推迟副作用）∧ 非捆绑块刷盘（T317 续四 / PT168：同块钱包 <15 或 块钱包持仓占流通 <50% 或 块后每块买入中位 >0.027B 或缺证据——「一个 20~35 钱包的块扫走筹码、拿着不卖、用小单托价」三条同时成立才拒）∧ 近 30s 成交 ≤4.5 BNB（不追爆量脉冲）∧ 最新一笔买入 ∧ 近 5 秒不跌（chg5Pct>=0）∧ 非持续下跌腿（fallLegSec<15 或 null）。**T317 续（PT165，2026-12-14）**：曾把市值上限收到 16 并加 chg5Pct >= 0；**T317 续二（PT166）**：引擎 A/B 显示上限 16 净效果≈打平（推迟买 +3.86 B / 少买 −3.08 B，四窗本臂 +7.86 → +5.19 B），用户裁定留 chg5Pct >= 0、把上限放回 25；**T317 续三（PT167）**：用户点名 4 票首块买入 29.65%~38.72% 裁定拒绝首块暴拉，追加 firstBlockBuySupplyPct < 29。**T317 续四（PT168，2026-12-14 用户「一个 20~35 钱包的块把筹码扫走，然后这伙人拿着不卖、用小单把价格托住，能针对性识别吗」→「落吧」）**：判据追加 (maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027 OR postSweepMedBlockBuyBnb IS NULL)——捆绑块扫筹（同块买入钱包数最大值 ≥15）∧ 拿着不卖（该块钱包当前净持仓占流通 ≥50%）∧ 用小单托价（该块之后每块买入额中位数 ≤0.027B）三条同时成立才拒；FA 新增两键 maxBlockBuyWallets / postSweepMedBlockBuyBnb（原料 _blockBuyWalletsAll / _blockBuyBnbAll，全史不裁、读点现算）。模板去重 26 张命中 7 亏 2 平零赢家；V3 池命中恰 4 张（币安英雄 / GOAT / 宝贝狗 / 团结）。**T317 续六（PT169，2026-12-15 用户「把『无 famous/聪明钱参与』的票干掉吧」）**：判据追加 (famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1)；数据与假设方向相反（零参与 177 回合胜率 45.8% / ROI 5.00%≈整体、最差 25 名里只 3 张），用户看完 15 张零参与票的信号页后按形态裁定；静态代价 净额 −1.77 B、胜率 40.1% → 38.0%、ROI 持平。policy=全豁免+塞单门，signalGate 同 P26（maxTriggers 1 / fpRetry 0）。详见交易台账 T317 / T317 续 / 续二 / 续三 / 续四 / 续五 / 续六。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 29,
      "pointType": "mm_early_confirm",
      "condition": "tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "做市币-早买待确认臂（T319 续二 2026-12-15 用户「我们买入是因为它是做市币，但如果这个前提不成立了，那么确实应该快速卖出而不是一直拿着」→ 三轮引擎 A/B 四窗 Δ +1.3748 B / 去重 +1.1377 B（四窗全正：金狗 +0.3697 / w2 +0.1635 / w3 +0.4434 / w4 +0.3982）、样本外 15.5h Δ −0.0163 B 持平略负 → 用户「直接激活吧，可以创建一个新的实盘实验」落地；新增点位类型 mm_early_confirm〔PT171，active:true 缺省激活〕，追加在买腿数组末位 priority 29=既有 25 条买腿位置 id 零漂移）。判据 = 普通做市币判据（P26）逐字，只放宽三条证据累积子句：actTotalBnb >= 2.5→1.4（近 10 秒成交额）/ tradedBlkCount >= 8→5（有交易块数）/ minMaxBlockSpan >= 8→5（最低价块↔最高价块跨度），由注册表普通做市币判据派生（两层同文，单测对锁；改判据须同步注册表与本腿并重新部署）。注册表 premise = {confirmType:'market_maker_regular_pit', timeoutSec:3}：买成交点锁存「待确认」→ 买入后 3 秒内普通做市币判据（严格判据）仍不成立 = 硬出口全清（premiseExit，不过卖确认窗 / 卖出过滤门，成交后撤回该票回合记录并复位入场锚）；成立即确认（确认帧按此刻分类出的类型 policy 过统一门层「确认帧补门」，门拒同样硬出口离场）。早买腿不占该票 3 秒发射冷却、让位确认腿（确认腿已对该票发过信号、被门拒也算，就不再早买）。policy ≡ 普通做市币逐字（factorCheckArms:skip + 十条做市门臂显式激活 + actFront:pass + cheatCheck:skip + buyPoint:stuffingOnly）。排位紧随普通做市币之后：严格判据成立的帧仍归 market_maker_regular_pit，本类型只认严格判据尚未成立的早买帧。卖侧：mm_early_confirm 加入做市类型清单（做市形态破位 / 做市币止损 / 硬止损排除 / 做市币止损档 SPT5 / 做市亏损形态失去豁免 一并生效）。signalGate 同 P26（maxTriggers 1 / fpRetry 0）。详档交易台账 T319 续二。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 31,
      "pointType": "market_maker_late_pit",
      "condition": "tokenAgeSec >= 120 AND tokenAgeSec < 450 AND lifetimeTradeVolumeBnb >= 4.8 AND actTotalBnb >= 2.5 AND actTotalBnb30s >= 2.5 AND actTotalBnb60s >= 4 AND actTradesPerSec >= 2.5 AND actTradesPerSec30s >= 1.5 AND blockGapLe1Pct16 >= 80 AND blockGapLe1Pct64 >= 60 AND bundle2WalletBnbShareWin32Pct >= 60 AND firstBlockBuySupplyPct < 25 AND tradedBlkWin60s >= 16 AND minMaxBlockSpan >= 8 AND priceVsMean180Pct >= 10 AND chg30Pct >= 10 AND athVsLaunchPct <= 300 AND currentVsLaunchPct <= 300",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 30
      },
      "description": "（T387 方案A 2026-12-18：恢复 late_pit 旧 16 条趋势延续判据 + P31 maxTriggers3/triggerCooldown30；洗盘后收复另置独立候选类型/买腿 P32，卖出侧零改动。）（T387 修订三 2026-12-18 用户裁定卖出侧不动：dipBounceExit 已撤出主包，仅买入侧判据/gate 生效。）（T387 修订二 2026-12-18：后段做市保留结构形态核心（票龄/actTotalBnb/actTotalBnb60s/blockGapLe1Pct64/bundle32/firstBlock/tradedBlkWin60s/minMaxBlockSpan/涨幅上限）+ 坑位反弹三键，剔除瞬时趋势与短窗流速冲突子句（priceVsMean180Pct/chg30Pct/actTradesPerSec/actTradesPerSec30s/actTotalBnb30s/blockGapLe1Pct16）；P31 maxTriggers 3→6、triggerCooldownSec 30→60s。）（T387 修订 2026-12-18 用户裁定：后段做市买入策略改为「坑位反弹」入场——原 16 条做市形态判据全保留，末尾追加 dipActive == 1 AND dipTriggerDropPct <= -12 AND dipReboundPct >= 2；卖侧专属 dipBounceExit 绑定 market_maker_late_pit。）（T363 续五落定 PT215：active:true 缺省激活（2026-12-17 用户裁定「这一臂很好，先落吧」）；PT214 判据追加 athVsLaunchPct<=500 高买上限；T363 2026-12-17：理念同做市币，但针对代币发出后一段时间才形成做市形态的票——旧普通做市币判据用自发行起算的 tradesPerSecSinceLaunch / tradedBlkCount<=70 / currentVsLaunchPct∈[80,200]，会系统性漏掉前疏后密/慢启动后成形的票（w0 金狗 SFM 0xd7ab95…7777：08:52:33 起每块钱包对台阶拉盘，08:52:38 形态几何齐全时 curVs 已 231% 越过 200 上界、since-launch 笔速 0.73 被早期静默稀释、tradedBlkCount 08:53:18 超过 70；咩咩羊 0xf13116…7777：7 小时后 10:15 才形成慢台阶做市形态）。pointType 类型=market_maker_late_pit〔PT204，active:false 试验臂〕，追加在买腿数组末位 priority 31=既有买腿位置 id 零漂移；判据与注册表两层同文：龄 ≥45s ∧ 近 10s 成交 ≥1.4 ∧ 近 30s 成交 ≥2.5 ∧ 窗内笔速 actTradesPerSec ≥1.5 ∧ blockGapLe1Pct16 ≥80 ∧ bundle2WalletBnbShareWinPct ≥60（最近 16 个已闭合买入块双钱包买额占比）∧ 首块买入占总供应 <20% ∧ tradedBlkWin30s ≥8（近 30s 有交易块数）∧ minMaxBlockSpan ≥8 ∧ priceVsMean180Pct ≥10 ∧ chg30Pct ≥0。policy=全豁+塞单门（初版不挂普通做市币 17 条全史锚定门臂——SFM 首帧会被 mm_fast_block_pull+mm_big_block_buy 拒、MMY 被 mm_tail_quiet 拒）；signalGate 同 P26（maxTriggers 1 / fpRetry 0）。（T421 2026-12-19：判据四线收紧 actTotalBnb >= 2.5 / actTradesPerSec >= 2.5 / chg30Pct >= 10 / athVsLaunchPct <= 300；PT274；主包 v172→v173。）详档交易台账 T363。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 32,
      "pointType": "late_pit_shakeout_reclaim",
      "condition": "tokenAgeSec >= 90 AND tokenAgeSec < 420 AND sinceFirstTradeSec >= 120 AND lifetimeTradeVolumeBnb >= 8 AND sinceLaunchTrades >= 80 AND actTotalBnb >= 1.4 AND actTotalBnb60s >= 4 AND blockGapLe1Pct64 >= 60 AND bundle2WalletBnbShareWin32Pct >= 60 AND firstBlockBuySupplyPct < 25 AND tradedBlkWin60s >= 16 AND minMaxBlockSpan >= 8 AND athVsLaunchPct <= 500 AND currentVsLaunchPct <= 300 AND dipActive == 1 AND dipTriggerDropPct >= -15 AND dipTriggerDropPct <= -12 AND dipReboundPct >= 5", // T387 方案A 续七（PT255）对象过滤 + 续八（PT256）浅坑[-15,-12]∧反弹>=5 点位
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 6,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 60
      },
      "description": "做市币-后段做市-波段坑位反弹臂（T387 方案A 续八 2026-12-18，PT256；active:true 缺省启用；两层同文）：先筛「要交易的对象」再找点位——对象初步过滤层 sinceFirstTradeSec >= 120 ∧ lifetimeTradeVolumeBnb >= 8 ∧ sinceLaunchTrades >= 80；点位收紧为浅坑 dipTriggerDropPct ∈ [-15,-12] ∧ dipReboundPct >= 5（原 <=-12 ∧ >=2）；其后做市结构核心 10 条（tokenAgeSec ∈ [90,420) ∧ 不含 6 条平滑趋势/短窗流速子句）∧ 坑位反弹确认（dipActive == 1 ∧ dipTriggerDropPct <= -12 ∧ dipReboundPct >= 2；15s 内自高点急跌 ≤−12% 事件存活 15s 内自坑底反弹 ≥2%）；P32 maxTriggers 6 / 冷却 60s；与旧微涨趋势腿 market_maker_late_pit 并行；专属卖腿 dipBounceExit（回撤10%移动止盈 / 1800s 上限 / 卖出门豁免）。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 21,
      "pointType": "market_maker_low_pit",
      "condition": "tokenAgeSec >= 3 AND (actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100) AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 55 AND firstBlockBuyAmountSharePct < 25 AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8 AND bundle2WalletBnbSharePct >= 60 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 100 AND sinceLaunchTrades <= 80 AND tradedBlkCount <= 20 AND famousBuySharePct <= 20 AND famousHoldSharePct <= 15 AND (famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100) AND top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40 AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "低位做市币臂（T409 2026-12-19 用户裁定拆分强势做市币，T405 五窗扫描依据：「curVs ≤ 99.79 这种，前期多块捆绑较多，但是绝非快速拉盘型的，庄偏弱，这种就求一个性价比……以当前策略为基准」）。pointType 类型=market_maker_low_pit〔PT268，label「低位做市币-每块有交易-多块捆绑-庄偏弱-性价比」，active:true〕——判据=原强势做市币判据逐字同文，只把 currentVsLaunchPct 上界 600→100（区间 [80,100]；原 actTotalBnb 放宽臂与 famousLifetimeBuyN 放宽臂在此价格带恒真=保留原策略对低位的放宽）；policy 与强势做市币同一组五臂（mm_micro_bundle_streak / mm_first_block_small_bundle / mm_uniform_buy_amount / mm_dev_partial_sell / mm_thin_main_blocks + actFront:pass + cheatCheck:skip + buyPoint:stuffingOnly）。追加在买腿数组末位（P21，既有腿位置 id 零漂移；评估按 priority 排在 P20 后 P22 前）；两层同文（注册表↔本腿单测对锁）。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 24,
      "pointType": "mm_early_organic_momentum",
      "condition": "tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND gmgnRouterBuySharePct <= 60 AND riseSpeed >= 450",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "做市币-早买·多渠道强动能臂（T429 2026-12-20 t424b 五窗金狗漏放复盘新增；PT279；active:false 试验期，实验级 --point-types 显式启用；主包 v174 买腿数组末位追加，既有腿位置 id 零漂移；评估按 priority 排在 P20-23 之后、P26/P27/P29 之前）。pointType 类型=mm_early_organic_momentum〔label「做市币-早买·多渠道强动能：非GMGN主路由包场-开盘快速拉升」〕。判据=早买确认底形状（mm_early_confirm 判据只把币龄下界 4→3 秒，覆盖普通做市币 age 3~4 帧；其余量能/节奏/形态子句逐字同早买）∧ gmgnRouterBuySharePct <= 60（路由买盘不是 GMGN 主路由单一包场、多渠道分散买盘）∧ riseSpeed >= 450（earlyReturn/age 早期强动能）。被拦信号池静态五窗全正（逐窗 token 级未来 1h 收益均值 w4 +78 / w3 +56 / w2 +24 / w1 +20 / w0 +31，金狗命中 4~11 只/窗）。policy=全豁+塞单门+九条保护臂（卖压偏重 / 巨大购买块 / 大单钱包已出货 / dev 自买仓部分减持 / 原数买回原数卖回 / 主买波次超小额多钱包捆绑 / 持有人增长停滞 / 最近四块持有人无增长 / 早买低原数卖回），跳过候选帧上误杀的块形臂与高位臂（两最大块大买 / 快块拉盘 / 脉冲腿 / 臭名昭著钱包重仓 / 机器净买过重 / 多钱包捆绑 / 单块大买单 / 早买历史最高涨幅过高）。卖侧零改动（不在做市类型清单）。A/B 五窗回测待跑，详见交易台账 T429。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 25,
      "pointType": "high_momentum_cool_turnover",
      "condition": "tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND chg30Pct >= 175 AND relTrades180s <= 70 AND buyCount <= 42",
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "高位强势·换手不过热臂（T429 2026-12-20 t424b 五窗金狗漏放复盘新增；PT279；active:false 试验期，实验级 --point-types 显式启用；主包 v174 买腿数组末位追加，既有腿位置 id 零漂移；评估按 priority 排在 P20-23 之后、P26/P27/P29 之前）。pointType 类型=high_momentum_cool_turnover〔label「高位强势·换手不过热：30秒急涨拉升-近180秒成交笔数克制」〕。判据=与 P24 共享早买底形状（mm_early_confirm 判据币龄下界 4→3）∧ chg30Pct >= 175（近 30s 大幅拉升）∧ relTrades180s <= 70（近 180s 成交笔数克制、非过热拥挤盘）。被拦信号池静态五窗全正（逐窗 token 级未来 1h 收益均值 w4 +91 / w3 +29 / w2 +22 / w1 +67 / w0 +79，金狗命中 7~13 只/窗，与基线已执行信号零重叠=纯增量）。T429 续一（PT280，v175）：判据末尾追加 `AND buyCount <= 42`（全史买笔数过多=已拥挤老票追高）；policy 在 P24 九条保护臂基础上末位追加 dev 自买仓派发风险臂（仅 B 激活、A 不激活，共十条）。卖侧零改动（不在做市类型清单）。A/B 五窗回测待跑，详见交易台账 T429 / T429 续一。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 33,
      "pointType": "early_pullback_hold_refined",
      "condition": EARLY_PULLBACK_HOLD_REFINED_CONDITION,
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 30
      },
      "description": "首波后回落站住再启（强化）臂（P-20261221-1208-early-pullback-hold-refined，2026-12-21；active:false 试验期，实验级 --point-types 显式启用；主包 v178→v179 买腿数组末位追加，既有腿位置 id 零漂移；PT295；condition 与注册表 early_pullback_hold_refined 逐字同文含 anchorTickIsBuy==1；6 新 FA 键 postPeakLowAgeSec/reboundFromPostPeakLowPct/maxDrawdownFromPeakPct/upLegNetBnb/waveBuyerStillLongPct/buyTickBnb；signalGate maxTriggers 3 / triggerCooldownSec 30 / bpPassLevels good,neutral / fpRetry 0；policy 全豁+塞单门）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 34,
      "pointType": "early_pullback_hold_refined",
      "condition": EARLY_PULLBACK_REPEAT_CONDITION,
      "maxExecutions": 1,
      "buyPhase": "repeat",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 30
      },
      "description": "首波后回落站住再启（强化）臂·repeat 回补腿（P34；Boss 落定 B / P-20261222-0043-early-pullback-p34-repeat；priority34/buyPhase repeat/maxExecutions1；仅已完成回合后 repeat 可见；rebought IS NULL + boughtByPointType != early_pullback_hold_refined；condition=12子句+P33逐字同文+guards；运行时 leg id buy_<序>_34 动态组装；同 target policy 四臂；主包 v181→v182 买腿数组末位追加，既有腿位置 id 零漂移；PT301/FP159/SPT8）",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 28,
      "pointType": "mm_early_sellpoint_block",
      "condition": MM_EARLY_SELLPOINT_BLOCK_CONDITION,
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "做市币-早买·健康卖点回踩臂（Boss BR-20261222-1 sellpoint buy；形态B 略大下跌块）。判据与注册表 mm_early_sellpoint_block 逐字同文（Round0c PT311：mm_early_confirm 类型判据 12 子句 + curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0）。P28（空槽，恰在 P29 前）；buyPhase first / cards 4 / maxExecutions null / signalGate 同 P29（maxTriggers 3, triggerCooldownSec 3, fpRetry 0, bpPassLevels [good,neutral]）。卖侧通过做市类型清单同步与 mm_early_confirm 等价；Round0b/0c policy=空 FP 臂诊断臂（factorCheckArms=skip / factorCheckArmActivate=[] / actFront=pass / cheatCheck=skip / buyPoint=stuffingOnly；不继承 mm_early_confirm 旧 34 臂）；premise 逐字继承 mm_early_confirm。active:false 试验期默认不激活，A/B 实验级激活。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 35,
      "pointType": "mm_early_sellpoint_famous",
      "condition": MM_EARLY_SELLPOINT_FAMOUS_CONDITION,
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "做市币-早买·健康卖点回踩（混合卖主块）+ famous近期派发过滤臂（Round0d P-20261222-0625-sellpoint-round0d-famous-sell）。判据与注册表 mm_early_sellpoint_famous 逐字同文 = Round0c mm_early_sellpoint_block 17 子句逐字 + recentFamousSellBnb <= 0.795（18 纯 AND / 0 OR）。P35（追加末位，priority 35）；buyPhase first / cards 4 / maxExecutions null / signalGate 同 P28（maxTriggers 3, triggerCooldownSec 3, fpRetry 0, bpPassLevels [good,neutral]）。policy 空 FP 臂；premise 复制 mm_early_sellpoint_block；active:false 试验期默认不激活，A/B 实验级激活。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 36,
      "pointType": "mm_early_sellpoint_peakcap",
      "condition": MM_EARLY_SELLPOINT_PEAKCAP_CONDITION,
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "做市币-早买·健康卖点回踩（混合卖主块）+ 异常最高市值上限臂（Round0e E1 P-20261222-0625-sellpoint-round0e-peakcap）。判据与注册表 mm_early_sellpoint_peakcap 逐字同文 = Round0c mm_early_sellpoint_block 17 子句逐字 + peakMcapBnb <= 50（18 纯 AND / 0 OR）。P36（追加末位，priority 36 / buyPhase first / cards 4 / maxExecutions null / signalGate 同 P29/P35）；active:false 试验期；不自动落定/上线。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 37,
      "pointType": "early_sell_absorption_rebound",
      "condition": EARLY_SELL_ABSORPTION_REBOUND_CONDITION,
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "持续卖出后承接反弹再买入臂（Round0e E3 P-20261222-0625-sellpoint-round0e-absorption）。判据与注册表 early_sell_absorption_rebound 逐字同文（14 纯 AND / 0 OR）。P37（追加末位，priority 37 / buyPhase first / cards 4 / maxExecutions null / signalGate 同 P29/P35；无 premise）；active:false 试验期；非做市类型；不自动落定/上线。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 38,
      "pointType": "mm_early_sellpoint_effective_buy",
      "condition": MM_EARLY_SELLPOINT_EFFECTIVE_BUY_CONDITION,
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "做市币-早买·健康卖点回踩（混合卖主块）+ 有效买入下限臂（Round0f F1/F2 P-20261222-0625-sellpoint-round0f-effective-buy）。判据与注册表 mm_early_sellpoint_effective_buy 逐字同文 = Round0c mm_early_sellpoint_block 17 子句逐字 + curBlockBuyBnb >= 0.05（18 纯 AND / 0 OR）。P38（追加末位，priority 38 / buyPhase first / cards 4 / maxExecutions null / signalGate 同 P28/P29；active:false 试验期；不自动落定/上线）。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 39,
      "pointType": "mm_early_absorption_rebound",
      "condition": MM_EARLY_ABSORPTION_REBOUND_CONDITION,
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "做市币-早买·持续卖出后承接反弹再买入臂（Round0f F2/F3 P-20261222-0625-sellpoint-round0f-mm-absorption）。判据与注册表 mm_early_absorption_rebound 逐字同文（早形12子句+承接8子句=20 纯 AND / 0 OR）。P39（追加末位，priority 39 / buyPhase first / cards 4 / maxExecutions null / signalGate 同 P28/P29；active:false 试验期；做市系；不自动落定/上线）。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 40,
      "pointType": "mm_early_sellpoint",
      "condition": MM_EARLY_SELLPOINT_CONDITION,
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "做市币-早买·健康卖点回踩（混合卖主块）+异常最高市值上限+recentFamousSellBnb因子门（Round0g P-20261222-0625-sellpoint-round0g-early-sellpoint）。判据与注册表 mm_early_sellpoint 逐字同文（18 纯 AND / 0 OR = Round0c block 17 子句 + peakMcapBnb<=50；famous 因子门走 FP 显式激活臂 mm_early_sellpoint_famous_sell_high，严格 recentFamousSellBnb>0.795 拒）。P40（追加末位，priority 40 / buyPhase first / cards 4 / maxExecutions null / signalGate 同 P28；active:false 试验期；不自动落定/上线）。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 30,
      "pointType": "epr_absorption",
      "condition": EPR_ABSORPTION_CONDITION,
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 30
      },
      "description": "EPR 卖后承接·回踩承接臂（P-20261223-0157-epr-absorption-v2）：EPR 结构 10 子句删 buyTickBnb>=0.1 与 anchorTickIsBuy==1 + 4 条卖后承接子句（sellStreakBlocks>=1 / curBlockTotalBnb>=0.3 / curBlockSellSharePct<=70 / curBlockSellBundleDump==0）= 14 纯 AND / 0 OR；condition 与注册表 epr_absorption 逐字同文；policy armed 单臂 epr_abs_fall_stale；priority 30 < P33(EPR)；active:false。",
      "cards": 4
    },
    {
      "action": "buy",
      "priority": 41,
      "pointType": "mm_early_organic_absorption",
      "condition": MM_EARLY_ORGANIC_ABSORPTION_CONDITION,
      "maxExecutions": null,
      "buyPhase": "first",
      "signalGate": {
        "maxTriggers": 3,
        "recheckCondition": null,
        "fpRetry": 0,
        "bpPassLevels": [
          "good",
          "neutral"
        ],
        "triggerCooldownSec": 3
      },
      "description": "做市币-早买·多渠道强动能·organic形状后20~30s承接帧（P-20261223-0927-mm-early-organic-absorption；Boss 2026-12-23「S1 L=20 作为新增臂可以 merge 到 main，先不激活」；PT323/FP175/SPT8）。追加不替换：P24 organic 保留；本腿主包买腿数组末位追加 P41（priority 41，保守排在现有腿之后）；active:false 未激活不部署（主包 DB v184 不动）。pointType=mm_early_organic_absorption（强动承接）：最近一次 organic 形状满足在 20~30 秒前（新 FA 键 secSinceOrganicShape >= 20 AND <= 30；当前帧已脱离 organic 形状）+ 连续卖主块释放（sellStreakBlocks >= 1）+ 承接块确认（curBlockTotalBnb >= 0.3 ∧ curBlockSellSharePct <= 70 ∧ curBlockSellBundleDump == 0）= 7 纯 AND / 0 OR；condition 与注册表常量 MM_EARLY_ORGANIC_ABSORPTION_CONDITION 逐字同文；policy 与 organic 逐字一致（11 个既有 armed 保护臂）。",
      "cards": 4
    }
  ],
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
      "condition": "(" + MM_TYPE_COND + ") AND blockGapLe1Pct64 < 75 AND ((marketCap >= 13.4 AND profitPercent <= -20) OR (marketCap >= 8.1 AND marketCap < 13.4 AND drawdownFromHighestSinceLastBuy <= -30) OR ((marketCap < 8.1 OR marketCap IS NULL) AND drawdownFromHighestSinceLastBuy <= -40)) AND fallLegSecAfterEntry >= 10",
      "cards": "all",
      "bypassDebounce": true,
      "cooldownSec": null,
      "maxExecutions": null,
      "description": "T324（2026-12-15，案源 b2f2c713 实盘 人生曲线 0xcec2f0df…7777：买入 4 秒被做市形态破位卖在 −22.2%、自买入以来最高价回撤 −22.4%、卖后 44 秒 6.8×；用户「低市值的时候，建议从最高点的下跌幅度需要比较大，否则容易提前卖了」→「使用 drawdownFromHighestSinceLastBuy 吧，mid_cap 允许范围大一点，low_cap 则更大才合理」）——浮亏条件按市值档拆三支：marketCap >= 13.4（high_cap 及以上）保持 profitPercent <= -20；mid_cap（8.1 ~ 13.4 BNB）改为 drawdownFromHighestSinceLastBuy <= -30；low_cap / normal（marketCap < 8.1 或 IS NULL 市值不可得）改为 drawdownFromHighestSinceLastBuy <= -40——低市值档用「自买入以来最高价回撤」替代 profitPercent 浮亏线、不叠加。三窗回测 w48 43 次 mmShapeBreak 触发按 drawdownFromHighestSinceLastBuy 重算：mid_cap 32 笔——-25% 线拦 10 笔（其中卖后 15 分钟反弹 >=1.3× 1 笔 10.5×）/ -30% 线拦 16 笔（10.5×、2.1× 各 1 笔）/ -40% 线拦 24 笔（再 +1.6× 1 笔）；low_cap 三窗触发仅 1 笔（dd −31.8%）样本近零。T240 做市专属卖腿（2026-11-27 用户裁定「走这一臂的，一旦明显失去了做市商形态，就得卖出，不能等流动性彻底枯竭」）：boughtByPointType=本仓买入臂 pointType（FA 写一次键，买成交点引擎标记、重启从 trade metadata 回填；null=非做市臂 → == 比较恒 false 惰性零影响其它臂）∧ blockGapLe1Pct64<60（64-tick 环破位=「每块都有交易」节奏死亡——环要 60+ tick 才衰减到位=天然持续确认）∧ profitPercent≤-20（破位时刻浮亏才卖——赢家洗盘停顿全部发生在浮盈段〔DYOR +65/Faceless +44/币安神学 +122〕，−20 线零误杀：负票 6/7〔Ghost Good −58/mib −54/指哪打哪 −44/企鹅微单 −36/FROGE −33/푸데푸데 −32，Namechanger −12 漏〕价差 +8.6~+40.6%；−10 线会误杀超级智能 −12〔破位持续 345s 后恢复最终 +0.219〕否决）；线 75（bt-v326 后用户质疑范围小——60 线检测滞后于价格崩塌，死票可捞只剩 3~5%/票；75 线扫描负票 10/19 中位 45s 破位价差 +42.1% vs 60 线 16.6%，赢家穿透由 pp 门挡=更早破位价格更高不可能浮亏）；bypassDebounce=true 立即卖（bt-v325 审计：确认窗 2tick 在破位死票上=10~60s 时延——mib 破位 +100s 实际 155s 才卖、Ghost Good 确认失败重来差 96s 反而更晚；gapLe1<60 本身是环级持续形状单 tick 抖动几乎不可能，pp≤−20 挡赢家浮盈停顿，两门即安全）；priority 1=stall 保命腿(0)之后、止损-40(2)之前；null 语义：boughtByPointType/gapLe1 任一 null → 恒 false 不触发（fail-closed）；high_cap 及以上 profitPercent null → 恒 false；mid/low/normal 档 drawdownFromHighestSinceLastBuy null → 恒 false。走 factorSellFilter 统一过滤（pp≤−20<50 管辖不成立恒放行）。【本轮 S2-1（loop-20261224-0440Z-sellside，主包 v184 → v185）】条件末尾追加 `fallLegSecAfterEntry >= 10`：买后有效下跌腿持续 ≥10s 才确认形态破位——全 5 窗 6 次触发中 4 次卖在 1~5s 级 V 底（滚雪球/WANGCAI/X人生/币圈女王 fallLegSec 0/1/4/5，卖后 1s 内即反弹 ≥+5%），2 次真破位保护（股东尿布/CLANK fallLegSec 36/37）保留；wp 金狗币圈女王由 −23.8% 改持有（反事实 +300s +104%/期末 +388%）。注意：条件含 `fallLegSec` 子串 → 天然命中 sell-gate-layer/factor-sell-filter 的 T257 下跌腿签名（famous_hold/smart_hold 不拦、activity_hold 管辖成立）；但 mmShapeBreak 触发域 `blockGapLe1Pct64 < 75 ∧ profitPercent < 0` 本就命中 T246 mmLossBrokenExempt（gap64<75 ∧ pp<0 恒豁免 famous/smart），签名在主力域冗余；残余边=mid_cap 正利润回撤分支（pp≥0 时 famous 由拦转放行）与 activity_hold（缺省全类型关闭）——此副作用已同步单测锁定（_test_sellside_s2_legs）；另 stall-sell-leg classifyExitKind 对「做市正向前缀 ∧ 无 fallLegDepthPct* 的 fallLegSec 腿」优先归 mm_exit（保持 mmShapeBreak 离场分类=做市专属卖腿，不进 downtrend_recovery_reentry 回补；A/B/F/地板腿含 fallLegDepthPct* 仍归 downtrend）"
    },
    ...DOWNTREND_STOP_F_LEGS,
    ...DOWNTREND_STOP_A_LEGS,
    ...DOWNTREND_STOP_B_LEGS,
    {
      "id": "hardStopLoss",
      "name": "硬止损-浮亏30%全清(兜底)",
      "cards": "all",
      "priority": 2,
      "condition": "profitPercent <= -30 AND ((" + NOT_MM_TYPE_COND + ") OR boughtByPointType IS NULL)",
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
      "id": "mmBreakdownExit",
      "name": "做市币破位-失活浮亏全清",
      "action": "sell",
      "priority": 1,
      "condition": "(" + MM_TYPE_COND + ") AND currentVsLaunchPct < 70 AND profitPercent <= -10 AND (actTotalBnb < 1.4 OR (tradesPerSecSinceLaunch < 1.5 AND blockGapLe1Pct16 < 80)) AND anchorTickIsBuy == 0",
      "cards": "all",
      "maxExecutions": null,
      "cooldownSec": 10,
      "bypassDebounce": true,
      "description": "【T342 做市币破位即卖】做市币买入的仓位（boughtByPointType ∈ 做市三类型）∧ 浮亏 ≥10% ∧（近 10 秒成交额 actTotalBnb < 1.4〔跌破做市币最小入场活跃度口径〕或 做市速率+每块有交易节奏同时失效〔tradesPerSecSinceLaunch < 1.5 ∧ blockGapLe1Pct16 < 80〕）→ 立即全清。纯活跃度/节奏崩跌在赢家回调期也会出现（静默后 regain），故须叠加浮亏条件；四窗引擎 A/B Δ净 +0.4164 B / ΔROI +0.60pt / 4 窗全正（逐窗 +0.1571 / +0.1392 / +0.1117 / +0.0084 B；案源 TESLA 0x48e4cfd9…7777 由 −35.7% 提前至 −22.9% 离场）。【T396 做市失位低位门槛】加 `currentVsLaunchPct < 70`（与 T390 宽松做市形态失位价位带下沿同线）——只在现价已跌回发行价低位带（< +70% 较发行价）时做「失活浮亏全清」；案源 t384-w0 NPC 0x83c4686c…7777 买后 7 秒无 tick 使 actTotalBnb 掉到 0.128（30s 仍 2.92 B）在 −12.4% 触发卖出，当时 currentVsLaunchPct=337.9、chg5Pct=+0.85%、最新 tick 是买单、smart_hold 正被 T246 mm_loss_broken 豁免，卖后 2.5 分钟 +93.6%。五窗静态（t384-w0..w4 92 次执行）：保留 34/92（早买 24/普通 6/后段 3/强势 1；5min 持有比卖出多亏 0.65 B）；被豁免 58 例持有 5/10min 相对卖出 +0.30/+0.52 B（但 34 例仍继续跌 ≥20%）。静态只定方向；本次先按静态方向落包，引擎 A/B 未跑（如需对拍按同代码 ctl vs arm 流程补跑）。【本轮 S2-2（loop-20261224-0440Z-sellside，主包 v184 → v185）】条件末尾追加 `anchorTickIsBuy == 0`（与 downtrendStopF / bundlePumpExit 同款因子）：不卖在买入 tick 上——最新一笔链上 tick 是买入时视为承接/反弹进行中，等卖出 tick 或下一帧确认再触发。全 5 窗 9 次触发仅 wp 猴股 anchorTickIsBuy=1（买后 11s 卖在 −17.4%，卖后 60s +38%/+300s +567%/期末 vs 卖价 +738%，金狗转盈）；其余 8 次 anchor=0 保护照旧（w0 脏大橘/小团子两笔 −12/−11% 小保护属 anchor=1 被放走，旧窗影响面最小）；`anchorTickIsBuy` null/缺失 fail-closed 不触发。"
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

// T360 落定（落定续二补低两档 10~15 −35% / <10 −45% 与门层分档豁免；落定续三 放开至全部策略——条件去掉做市类型前缀；落定续四 2026-12-18 五档回撤线修订为 ≥40 −20% / 27~40 −25% / 15~27 −30% / 10~15 −40% / <10 −45%；落定续五 2026-12-18 增加卖确认窗 1500ms·3tick·上限 60s；落定续六 2026-12-19 分档基准 mcapPeakBnb → 当前市值 marketCap，门层分档豁免同步）：高点回撤锁利卖腿 profitLockExit 追加卖腿数组末位（index 18 → 位置 id sell_18_0；不改既有位置 id）
for (const leg of PROFIT_LOCK_SELL_LEGS) PACK_DEFINITION.sellLegs.push(JSON.parse(JSON.stringify(leg)));
// T367 早买前提失效因子卖腿 premiseFailExit 追加卖腿数组末位（index 19 → 位置 id sell_19_0；不改既有位置 id）
PACK_DEFINITION.sellLegs.push(JSON.parse(JSON.stringify(PREMISE_FAIL_EXIT_SELL_LEG)));
// T387 方案A 续三 波段坑位反弹专属卖腿 dipBounceExit 追加卖腿数组末位（index 20 → 位置 id sell_20_0；不改既有位置 id）
PACK_DEFINITION.sellLegs.push(JSON.parse(JSON.stringify(DIP_BOUNCE_EXIT_SELL_LEG)));
// T399 强势做市币形态失位卖腿 mmStrongShapeLostExit 追加卖腿数组末位（index 20 → 位置 id sell_20_1；不改既有位置 id）
PACK_DEFINITION.sellLegs.push(JSON.parse(JSON.stringify(MM_STRONG_SHAPE_LOST_EXIT_SELL_LEG)));
// T409 快出内盘强势做市币内盘交易次数过多卖腿 mmInnerTradesExit 追加卖腿数组末位（index 21 → 位置 id sell_21_1；不改既有位置 id）
PACK_DEFINITION.sellLegs.push(JSON.parse(JSON.stringify(MM_INNER_TRADES_EXIT_SELL_LEG)));
// T443 买入后小额捆绑砸盘确认离场卖腿 entrySmallSellBundleExit 追加卖腿数组末位（index 38 → 位置 id sell_38_0；不改既有位置 id）
PACK_DEFINITION.sellLegs.push(JSON.parse(JSON.stringify(ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG)));
// P-20261222-0406 高点无背书止盈卖腿 highProfitNoBackingExit 追加卖腿数组末位（index 39 → 位置 id sell_39_2；不改既有位置 id）
//   普通卖腿，受卖出门层管辖（无签名豁免）；主包 definition 变化 → 部署后 trading-standard-v1 v182→v183（PT303/FP161/SPT8 不变，零新 FA 键）
PACK_DEFINITION.sellLegs.push(JSON.parse(JSON.stringify(HIGH_PROFIT_NO_BACKING_EXIT_SELL_LEG)));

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
module.exports = { ENTRY_NAME, PACK_DEFINITION, DOWNTREND_STOP_A_LEGS, DOWNTREND_STOP_B_LEGS, DOWNTREND_STOP_F_LEGS };
