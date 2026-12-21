# mm_early_confirm · Track A1 收紧分析（loop-20261221-0237Z）

- 生成时间：2026-12-21T03:06:22.456Z
- 点类型：`mm_early_confirm`；版本：PT288 / FP146 / SPT6 / 主包 trading-standard-v1 v175（commit `891b7a51`，已含 T435 两类型默认激活 + G1 combo 三臂）
- Track：`existing_pointtype_improvement` · subflow：`tighten`（A1 收紧，与 A2 放宽/拆门/豁免独立，不合并）
- 五窗 anchor：`2026-12-21T02:00:00Z`（w0 12-19~12-21 / w1 12-17~12-19 / w2 12-15~12-17 / w3 12-13~12-15 / w4 12-11~12-13）
- 输入：`analysis.json`（PT288/FP146 五窗基线）、`audit-0237-w0..w4.jsonl.gz`（5718 BUY 信号 / mm_early_confirm 873 条：89 executed + 784 blocked）、`gate-injury-mm_early_confirm.json`（A2 只读）、注册表/因子门源码、台账/backlog/上轮 findings（仅背景）
- 只读：未改代码/注册表/策略包/台账/库、未执行 git 写；不删除任何实验行

## 0. 本轮结论（TL;DR）

mm_early_confirm（PT288/FP146/SPT6/主包 v175 新五窗基线，anchor 2026-12-21T02:00:00Z）：全窗 89 回合 41 胜 46.07% / +5.5771B / ROI 31.33%；近期 w0+w1 23 回合 6 胜 26.09% / +0.1628B / ROI 3.54%（w0 12 回合 2 胜 16.67% / -2.65%；w1 11 回合 4 胜 36.36% / +10.30%）；右尾依赖：14 个大赢家(≥100%) +5.3816B（占净额 96.5%）、非 big 75 回合 ROI +1.30%、T2+ 4 回合 0 胜 -16.27%。全因子覆盖 348 键=292 扫描+56 排除，292 键 factorReview 全审、improvementIdeas 全量枚举（含他类思路）。按「原子单因子/近窗优先/保护右尾」提出 5 条正式候选（均仅 mm_early_confirm policy 新增 1 条件显式激活臂、零新 FA 键、bigWinnerDrop=0/top5Drop=0）：#1 mm_early_block_liq_uniform（blockLiquidityCv<=0.423；DROP 7/28.6%/-7.26%/-0.102B，近期 DROP 4/0%/-19.51%/-0.156B，Wn3/5，p=0.0625）；#2 mm_early_buy_volume_ex_sybil_thin（buyVolumeBnbExSybil<=1.9806；DROP 8/0%/-15.46%/-0.247B，近期 DROP 2/0%/-16.47%，Wn4/4，p=0.0055；阈值悬崖 猫1.9887/方方羊2.000 已披露）；#3 mm_early_slow_after_first_big_buy（tradesPerSecSinceFirstBigBuy05<=1.705；DROP 6/16.7%/-5.87%/-0.070B，近期 DROP 3/0%/-12.56%/-0.075B，Wn3/4，null4 fail-open，p=0.0975）；#4 mm_early_first_block_share_high（firstBlockBuyAmountSharePct>=37.62，GEORGE 37.58 安全侧空档；近期 DROP 4/0%/-19.56%/-0.156B，但全窗 DROP 净额 +0.038B 为正（w3 误伤 ¥+85.87% 等旧窗正票）与近窗 ΔROI +4.86pt 权衡，p=0.0805）；#5 mm_early_flat_block_rise（maxBlockRisePct<=10.41；DROP 8/25%/-8.23%/-0.132B，近期 DROP 3/33.3%/-8.35% 含小牛 +17.82%，Wn4/5，p=0.0425）。近期最强的 max5sRisePct<=36.56（近期 DROP 5/0%/-15.21%，DROP 8 回合 ROI -10.87%）因台账 T317 续四「别再提按5秒涨幅拦」与 T427 旧池反号 → rejected；maxBlockDropPct<=8.02 误伤 GEORGE 大赢家 → rejected；tinyBuySharePct60s 等列 backlog。全部静态证据仅线索，须 skeptic pre_ab + 五窗引擎 A/B；与 A2 放宽/拆门独立。

### 快速索引

| 候选 | 优先级 | 臂名 | 条件 | 全窗 DROP | 近期 DROP (w0/w1) | 近期 ΔROI | 逐窗负 | top5/big/surge | 置换 p_raw |
|---|---:|---|---|---:|---:|---:|---:|---:|---:|
| A1-early-1 | 1 | `mm_early_block_liq_uniform` | `blockLiquidityCv <= 0.423` | 7/28.57%/-7.26%/-0.102B | 4/0.00%/-19.51%/-0.156B | 4.85pt | 3/5 | 0/0/2 | 0.0625 |
| A1-early-2 | 2 | `mm_early_buy_volume_ex_sybil_thin` | `buyVolumeBnbExSybil <= 1.9806` | 8/0.00%/-15.46%/-0.247B | 2/0.00%/-16.47%/-0.066B | 1.91pt | 4/4 | 0/0/0 | 0.0055 |
| A1-early-3 | 3 | `mm_early_slow_after_first_big_buy` | `tradesPerSecSinceFirstBigBuy05 <= 1.705` | 6/16.67%/-5.87%/-0.070B | 3/0.00%/-12.56%/-0.075B | 1.84pt | 3/4 | 0/0/1 | 0.0975 |
| A1-early-4 | 4 | `mm_early_first_block_share_high` | `firstBlockBuyAmountSharePct >= 37.62` | 11/45.45%/1.72%/0.038B | 4/0.00%/-19.56%/-0.156B | 4.86pt | 3/5 | 0/0/1 | 0.0805 |
| A1-early-5 | 5 | `mm_early_flat_block_rise` | `maxBlockRisePct <= 10.41` | 8/25.00%/-8.23%/-0.132B | 3/33.33%/-8.35%/-0.050B | 1.78pt | 4/5 | 0/0/0 | 0.0425 |

> 所有候选均为 **单因子单阈值原子显式激活臂**（conditionCount=1 / conditionShape=atomic）、**零新 FA 键**、仅追加进 `mm_early_confirm.policy.factorCheckArmActivate`（不影响触发判据/主包 P29/卖侧/其它类型）；`bigWinnerDrop=0` / `top5Drop=0`。静态证据均为 in-sample 线索，必须 skeptic pre_ab + 五窗引擎 A/B。

## 1. 基线与近期健康度

| 范围 | n | 胜 | 胜率 | 净额 BNB | 成本 BNB | ROI | 中位 ROI | 均值赢 | 均值亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 全窗（5 窗） | 89 | 41 | 46.07% | 5.5771 | 17.80 | 31.33% | -2.80% | 87.09% | -16.29% |
| 近期 w0+w1 | 23 | 6 | 26.09% | 0.1628 | 4.60 | 3.54% | -8.69% | 56.59% | -15.18% |
| w0 | 12 | 2 | 16.67% | -0.0637 | 2.40 | -2.65% | -15.08% | 74.99% | -18.18% |
| w1 | 11 | 4 | 36.36% | 0.2265 | 2.20 | 10.30% | -2.77% | 47.38% | -10.90% |
| w2 | 14 | 5 | 35.71% | 0.1288 | 2.80 | 4.60% | -10.25% | 46.02% | -18.41% |
| w3 | 36 | 26 | 72.22% | 4.7093 | 7.20 | 65.41% | 16.30% | 97.22% | -17.30% |
| w4 | 16 | 4 | 25.00% | 0.5763 | 3.20 | 18.01% | -10.50% | 118.34% | -15.44% |

**右尾/集中度**：大赢家(≥100%) 14 回合 +5.3816B（占净额 96.49%）；top5 净额 3.0307B（占 54.34%）；非 big 75 回合 / 胜 27（36.00%）/ 0.1956B / ROI 1.30%。

**触发次序**：T1（triggerNo=1）n=85 / 胜 41（48.24%）/ ROI 33.57%；T2+（triggerNo>1）n=4 / 胜 0 / ROI -16.27%（CBWF/HEARTBEAT/CYBERCAT/财来）。

**近期弱判据**：recent(w0/w1) roiPct 3.54 < 15；recent(w0/w1) winRatePct 26.09 < 30。overall n=89≥30；但近期 w0/w1 合计 23 回合（w0 12 / w1 11）且单窗 n=11~16（w3 36 例外），近期 DROP n 多为 2~4 → 窗口级样本偏薄须披露。

### 亏损解剖

- 全窗右尾依赖：14 个大赢家(≥100%) 合计 +5.3816B（占净额 96.5%）；非 big 75 回合 ROI +1.30%（+0.1956B）；T2+ 重触发 4 回合 0 胜 -16.27%（-0.130B）
- 近期 w0+w1 23 回合 6 胜 26.09% / +0.1628B / ROI 3.54%（w0 12 回合 2 胜 16.67% / -2.65%；w1 11 轮 4 胜 36.36% / +10.30%）：w0 为全窗最差（10 亏 2 赢）
- 近期赢家仅 6 只（GEORGE +116.76%、BSC +79.37%、方方羊 +70.61%、AGI +37.98%、小牛 +17.82%、BIBI +16.98%），亏损 17 只中 8 只单票亏 ≥13%（树懒 -35.42%、SAFU -29.94%、Runequest -26.3%、丸子 -26.29%、皇堡 -21.74%、小胖 -20.93%、JINYANG -16.59%、羊年style -13.57%、喜洋洋 -13.47%、忧郁蛙 -13.28%）
- 近期亏损票买点前共性（候选 DROP 集合特征）：块成交额过于均匀无大买块（blockLiquidityCv 低 4 回合 0 胜）、剔 sybil 真实买盘薄（buyVolumeBnbExSybil 低 2 回合 0 胜）、首块买额占比过高/后续接力衰减（firstBlockBuyAmountSharePct 高 4 回合 0 胜）、首个大买入块后节奏已放缓（tradesPerSecSinceFirstBigBuy05 低 3 回合 0 胜）、全史单块最大涨幅极平（maxBlockRisePct 低 2 亏 1 小赢）
- 近期输家买后 60s 中位 -25.35%、300s -32.21%、max600 中位 10.93%；近期赢家 60s +63.61%、max600 中位 155.61% → 输家普遍无反弹、早期派发

**top5 赢家（全保留）**：Nihao(402.96%)、喜羊羊(354.72%)、BWBF(264.17%)、DOGE(258.92%)、汤圆(234.56%)

**top12 赢家**：Nihao(w3 +402.96%/0.805914B)、喜羊羊(w3 +354.72%/0.709442B)、BWBF(w4 +264.17%/0.528335B)、DOGE(w3 +258.92%/0.517833B)、汤圆(w3 +234.56%/0.469128B)、羴(w3 +169.69%/0.339384B)、PQS(w3 +155.79%/0.311589B)、wojak(w3 +147.33%/0.294652B)、马上有¥(w3 +139.75%/0.279504B)、CHAINWORKS(w4 +133.21%/0.266418B)、GEORGE(w1 +116.76%/0.233514B)、猫(w2 +107.65%/0.215299B)

**bottom12 输家**：零(w3 -38.01%/-0.076016B)、Chaingacha(w4 -37.06%/-0.074117B)、树懒(w0 -35.42%/-0.07085B)、HEARTBEAT(w2 -32.64%/-0.065286B)、ONE(w2 -31.48%/-0.062962B)、可可(w3 -31.42%/-0.062842B)、SAFU(w1 -29.94%/-0.059885B)、Arcadepad(w3 -29.77%/-0.059537B)、HOLD(w2 -28.54%/-0.057077B)、羊币千日(w4 -27.39%/-0.054788B)、Runequest(w0 -26.3%/-0.052597B)、丸子(w0 -26.29%/-0.05258B)

**近期最差**：树懒(w0 -35.42%)、SAFU(w1 -29.94%)、Runequest(w0 -26.3%)、丸子(w0 -26.29%)、皇堡(w0 -21.74%)、小胖(w0 -20.93%)、JINYANG(w0 -16.59%)、羊年style(w0 -13.57%)、喜洋洋(w1 -13.47%)、忧郁蛙(w1 -13.28%)、CBWF(w0 -8.94%)、富贵(w1 -8.69%)、好吃(w0 -6.65%)、绵绵吉祥 喜气洋洋(w1 -5.64%)、NPC(w0 -5.39%)、吉吉羊(w1 -2.77%)、橘宝(w1 -2.48%)

**近期最好**：GEORGE(w1 +116.76%)、BSC(w0 +79.37%)、方方羊(w0 +70.61%)、AGI(w1 +37.98%)、小牛(w1 +17.82%)、BIBI(w1 +16.98%)

**成交路径代理（oc 前瞻收益中位）**：赢家 medRet60 47.93% / medMax600 190.14%；输家 medRet60 -19.99% / medRet300 -31.63% / medMax600 16.59%；近期输家 medRet60 -25.35% / medMax600 10.93%。

> 说明：audit-0237 仅含信号帧与前瞻收益（oc.ret30/60/120/300/600/max600/min600），无卖出腿字段；本 A1 聚焦买侧收紧，不做卖腿归因

## 2. 方法与全因子覆盖

- 全因子：348 键 = 292 扫描 + 56 排除（constant_value 38 / excluded_key 4 / observation_only 14）
- 扫描模式：thresholdMode=full / maxThresholdsPerKey=120 / masksTested=23510 / eligibleKeys=208 / directionEligibleSides=153 / candidatesTotalBeforeLimit=84（truncated=true）
- factorReview：292 条（每 scanned key 1 条，含 bestLow/bestHigh、逐窗、recent、top5/bigWinner、directionEligible、verdict+reason；零静默跳过）
- factorReview 判定分布：candidate 5 / backlog 11 / rejected 187 / no_signal 89
- improvementIdeas：321 条（rejected 302 / candidate 5 / backlog 12 / needs_evidence 2；kind：gate_arm 311 / policy_change 6 / sell_leg_config 1 / criterion_change 2 / new_factor_code 1）
- 因子口径：audit-0237 已成交 BUY 信号 fire 帧 `tf` 因子快照（5718 条全信号，mm_early_confirm 873 条 = 89 executed + 784 blocked）；ROI = 单回合 pnl/cost×100（cost 恒 0.2B）；DROP=命中拟拦规则组，KEEP=其余；近期主判据=w0/w1（baseline recent ROI 3.54% / 26.09%）。
- null/缺失处理：扫描 DROP/KEEP 仅统计非 null 行；引擎 fail-open 不拦 null。候选同时列 `keep`（含 null，引擎口径）、`keepNonNull`（扫描口径）与 `nullGroup`（仅 A1-early-3 有 4 个 null）。
- 阈值口径：**analysis 的 bestLow/bestHigh 按排序分（deltaRoiPt + 2×recentΔ − 5×bigWinner − 100×top5）取最优，会选到覆盖过半且含多个大赢家的宽阈值**（blockLiquidityCv 0.642 含 4 big/45 回合、buyVolumeBnbExSybil 3.007 含 5 big/61 回合、maxBlockRisePct 20.43 含 2 big/44 回合、launchBigBuyBnb 2.5644 含 5 big/60 回合）；本轮对 292 键全部唯一阈值重扫，按「DROP n>=6、drop.pnl<0、ΔROI>0、bigWinnerDrop=0、top5Drop=0、近期 DROP 净额<0 且近期 Δ>0」筛候选，并在 factorReview.chosen 给出候选阈值完整证据。
- 置换：`permutationPRaw` 为本报告 2000 次原样标签置换（保留 DROP n/非空口径，未做全族 max-stat 校准）；analysis 的候选级 permutationP 仅覆盖 top25。**T427 在旧池全族校准得 p 0.16~0.90**，故一切静态仅线索，必须五窗引擎 A/B。
- 基线前置校验：本地用 audit tf 重算 89 回合 baseline（n=89 / 41 胜 / 5.577147B / 成本 17.8 / ROI 31.33%）及 292 键 × 双向 best 阈值统计，与 analysis.json `factorSummaries` 584/584 逐位一致（差额 0）。

**排除键（excludedFactors）按原因**：

- `constant_value`（38）：actTotalBnb90Ex60、actTotalBnb90Ex60Buy、burstStallMs、burstWaveBuyBnb、burstWaveBuyN、burstWaveSellBnb、buyPrice、buyPriceBnb、cheatBlocked、cheatCrewBuyBnb、cheatCrewWallets、cheatStrongbackerLike、cheatUnhealthyGrades、dataCollectionRound、entryBundleBuyClusters、entryPremiseFailed、factorPreBuyBlocked、gmgnEntryChecked、holdDuration、holderFastDrawdownHit、holderTrendHolderCountUp、holderTrendMedianUp、mmShapeBrokenSec、mmShapeBrokenStrictSec、narrativeRetryDue、narrativeRounds、profitPercent、quietSpanMs、quietSurgeBuyBnb、quietSurgeSellBnb、realHoldDuration、rsi14Sec、smartBotCount、sniperHolderShare、trendMedianUp、trendPriceUp、tvl、tweetAuthorType
- `excluded_key`（4）：currentPrice、firstPriceBnb、gmgnProfiledBuyerPct、highestPriceTimestamp
- `observation_only`（14）：marketActiveBuyers10m、marketActiveSellers10m、marketActiveWallets10m、marketAvgTradeBnb10m、marketBnbPerWallet10m、marketBuyBnb10m、marketDeathRate30m、marketFlowBsRatio10m、marketNewbornCount1h、marketRocketRate30m、marketSellBnb10m、marketTotalBnb10m、marketTradeCount10m、marketYoungMeanRet30m

## 3. 正式候选（5 条，原子单因子单阈值显式激活臂，零新 FA 键）

| ID | 臂名 | 条件 | DROP（n/胜率/ROI/净额） | KEEP含null（n/ROI/净额） | ΔROI scan/engine | 近期 DROP（n/胜率/ROI/净额） | 近期 KEEP/Δ | 逐窗DROP负 | T1 / T2+ DROP | top5/big/surge | 缩量 | 置换p |
|---|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|
| A1-early-1 | `mm_early_block_liq_uniform` | `blockLiquidityCv <= 0.423` | 7/28.57%/-7.26%/-0.102B | 82/34.63%/5.679B | 3.30/3.30pt | 4/0.00%/-19.51%/-0.156B | 8.39%/4.85pt | 3/5 | 7/-7.26% / — | 0/0/2 | 7.9% | 0.0625 |
| A1-early-2 | `mm_early_buy_volume_ex_sybil_thin` | `buyVolumeBnbExSybil <= 1.9806` | 8/0.00%/-15.46%/-0.247B | 81/35.95%/5.825B | 4.62/4.62pt | 2/0.00%/-16.47%/-0.066B | 5.45%/1.91pt | 4/4 | 8/-15.46% / — | 0/0/0 | 9.0% | 0.0055 |
| A1-early-3 | `mm_early_slow_after_first_big_buy` | `tradesPerSecSinceFirstBigBuy05 <= 1.705` | 6/16.67%/-5.87%/-0.070B | 83/34.02%/5.648B | 4.18/2.69pt | 3/0.00%/-12.56%/-0.075B | 5.96%/1.84pt | 3/4 | 5/-5.08% / 1/-9.82% | 0/0/1 | 6.7% | 0.0975 |
| A1-early-4 | `mm_early_first_block_share_high` | `firstBlockBuyAmountSharePct >= 37.62` | 11/45.45%/1.72%/0.038B | 78/35.51%/5.539B | 4.18/4.18pt | 4/0.00%/-19.56%/-0.156B | 8.40%/4.86pt | 3/5 | 11/1.72% / — | 0/0/1 | 12.4% | 0.0805 |
| A1-early-5 | `mm_early_flat_block_rise` | `maxBlockRisePct <= 10.41` | 8/25.00%/-8.23%/-0.132B | 81/35.24%/5.709B | 3.91/3.91pt | 3/33.33%/-8.35%/-0.050B | 5.32%/1.78pt | 4/5 | 8/-8.23% / — | 0/0/0 | 9.0% | 0.0425 |

> 注：ΔROI scan = KEEP 非 null ROI − 基线 31.33%；engine = KEEP 含 null（引擎口径）− 基线。近期 Δ 同口径（近期基线 ROI 3.54%）。所有候选中仅 A1-early-3 有 null（4 回合，fail-open）。

### A1-early-1 · mm_early_block_liq_uniform（优先级 1）

**标题**：mm_early_confirm 新增显式激活臂 mm_early_block_liq_uniform：blockLiquidityCv <= 0.423 拒

**改法**：在 factor-pre-buy-check.js 新增显式激活臂 mm_early_block_liq_uniform（单条件 blockLiquidityCv <= 0.423；null/非有限数 fail-open 不命中），仅在 point-type-router.js 的 mm_early_confirm.policy.factorCheckArmActivate 末位追加；触发判据/主包 P29/卖侧/其它类型零改动；零新 FA 键；bump FP/PT 版本并配单测。拦掉「每块成交额几乎一样、无突出大买块」的均匀流量早买票（本轮 7 回合 28.6% 胜 / ROI -7.26% / -0.102B；近期 4/4 全亏 -19.51%，含 w0 树懒 -35.42%、丸子 -26.29%、羊年style -13.57% 与 w1 吉吉羊 -2.77%），放过有明确主买块/块间起伏的票（含 PQS 0.439、咪咪仙人 0.454 等大赢家）。

**机制**：早买确认在票龄约 4~12s 介入；买点前各「有交易块」的成交额（买+卖 BNB）变异系数 ≤0.423——每个块成交额几乎等量（块间标准差极小、没有任何突出的大额成交块/主买波峰）。被拦票中位 blockLiquidityCv 0.36（保留 0.65）、maxBlockRisePct 中位 13.9（保留 18.4）、postPeakLiqPct 中位 48.2（保留 29.4）、同块成对钱包买额占比 85~91%，属于「匀速小额铺量、无集中主买推动」的机械成交形状；买后 60s 中位 -32.2%、max600 中位 6.6%（保留 +2.7%/32.8%），几乎无反弹。拒绝这类均匀块流量的早买票，只保留存在明显大额主买块/块间起伏的票。

**因子含义**：blockLiquidityCv（FA 既有键）：全史各「有交易块」（买+卖成交额合计，价格段累计）的总体变异系数（标准差 ÷ 均值，保留 3 位小数）；<2 个有交易块或均值 0 → null。低值=每块成交额几乎相等（均匀、无爆量块）；高值=块间成交额差异大（有突出大成交块/间隙）。键缺失/非有限数 fail-open 不拦。

**阈值空档 / 邻阈稳定性**：阈值 0.423 为平台 [0.423, 0.438) 下沿，距 PQS(0.439, +155.79% 大赢家) 0.016；0.438 变体（加入羊羔 -12.23%，D n=8/Wn 4/5/pnl -0.126B）距 PQS 仅 0.001 已弃用。同一平台 0.423~0.437 结果一致；0.439 起纳入 PQS 使 DROP ROI 转 +10.3%。

阈值空档：{"prevDistinctValue":0.411,"nextDistinctValue":0.438,"threshold":0.423,"marginBelow":0.012,"marginAbove":0.015,"distinctCount":80,"note":"低侧 <= 0.423：下一更高观测值 0.438（距 0.0150）；边界最下方观测值 0.411"}

**静态证据（audit-0237 fire 帧，in-sample 线索）**

| 组 | n | 胜率 | ROI | 净额 BNB | 成本 BNB | 中位 ROI | 均值赢 | 均值亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| DROP | 7 | 28.57% | -7.26% | -0.101656 | 1.40 | -11.22% | 19.23% | -17.85% |
| KEEP（含 null，引擎） | 82 | 47.56% | 34.63% | 5.678803 | 16.40 | -2.64% | 90.57% | -16.11% |
| KEEP 非 null（扫描） | 82 | 47.56% | 34.63% | 5.678803 | 16.40 | -2.64% | — | — |

ΔROI：扫描口径 3.30pt / 引擎口径 3.30pt；逐窗 DROP 净额负 3/5；T1 DROP 7/28.57%/ROI -7.26%/-0.102B；T2+ DROP —；top5Drop=0；bigWinnerDrop=0；surgeDrop(max600>=100)=2（树懒(w0 -35.42% max600=246.119%)、PQB(w2 27.51% max600=151.355%)）；缩量 7.9%；置换 p_raw=0.0625（2000 次原样标签置换，未校准）。

**近期（w0/w1 主判据）**

- baseline：n=23 / 胜 6（26.09%）/ 0.1628B / ROI 3.54%
- 近期 DROP：n=4 / 胜 0（0.00%）/ -0.1561B / ROI -19.51%；w0=3 / w1=1；近期负窗 2/2
- 近期 KEEP（含 null/引擎）：n=19 / 胜 6（31.58%）/ 0.3189B / ROI 8.39%；非 null：n=19 / 胜 6 / 0.3189B / ROI 8.39%
- 近期 ΔROI：扫描口径 4.85pt / 引擎口径 4.85pt；DROP 列出：树懒(w0 -35.42%)、丸子(w0 -26.29%)、羊年style(w0 -13.57%)、吉吉羊(w1 -2.77%)、PQB(w2 27.51%)、奇思妙想喜羊羊(w3 10.94%)、美国队长(w4 -11.22%)

**逐窗 DROP / KEEP（含 null） / baseline**

| 窗 | DROP n/胜率/ROI/净额 | KEEP n/ROI/净额 | baseline ROI | KEEP−baseline |
|---|---:|---:|---:|---:|
| w0 | 3/0.00%/-25.10%/-0.151B | 9/4.83%/0.087B | -2.65% | 7.48pt |
| w1 | 1/0.00%/-2.77%/-0.006B | 10/11.60%/0.232B | 10.30% | 1.30pt |
| w2 | 1/100.00%/27.51%/0.055B | 13/2.84%/0.074B | 4.60% | -1.76pt |
| w3 | 1/100.00%/10.94%/0.022B | 35/66.96%/4.687B | 65.41% | 1.55pt |
| w4 | 1/0.00%/-11.22%/-0.022B | 15/19.96%/0.599B | 18.01% | 1.95pt |

**邻阈稳定性（同侧阈值曲线）**

| 阈值 | DROP n | DROP ROI | DROP 净额 | ΔROI | 近期 DROP n/净额 | 近期 ΔROI | big/top5/surge |
|---|---:|---:|---:|---:|---:|---:|---|
| 0.404 | 5 | -2.19% | -0.0219B | 2.00pt | 2/-0.0764B | 2.16pt | 0/0/2 |
| 0.411 | 6 | -6.21% | -0.0745B | 2.72pt | 3/-0.1290B | 3.75pt | 0/0/2 |
| 0.423 | 7 | -7.26% | -0.1017B | 3.30pt | 4/-0.1561B | 4.85pt | 0/0/2 |
| 0.43 | 7 | -7.26% | -0.1017B | 3.30pt | 4/-0.1561B | 4.85pt | 0/0/2 |
| 0.437 | 7 | -7.26% | -0.1017B | 3.30pt | 4/-0.1561B | 4.85pt | 0/0/2 |
| 0.438 | 8 | -7.88% | -0.1261B | 3.88pt | 4/-0.1561B | 4.85pt | 0/0/2 |
| 0.439 | 9 | 10.30% | 0.1855B | 2.37pt | 4/-0.1561B | 4.85pt | 1/0/3 |

**风险**
- 阈值 0.423 距大赢家 PQS(0.439,+155.79%) 0.016；0.438 变体（多拦羊羔 -12.23%，Wn 4/5）距 PQS 仅 0.001，若 A/B 调阈值必须保持在 0.439 下方
- 样本薄：全窗 DROP n=7、近期 DROP n=4（w0 3 回合 / w1 1 回合；w2/w3 仅 1 回合且小正）→ recent_thin_sample
- 逐窗仅 3/5 窗 DROP 负：w2 单回合 PQB +27.51%（+0.055B）、w3 单回合 奇思妙想喜羊羊 +10.94%（+0.022B）小正；w0 -25.1%、w1 -2.77%、w4 -11.22%
- 机制与「好票流动性逐步均匀释放」理念表面张力：本臂拦的是早买前首 ~10s 各块成交额几乎相同且无大买块（机械/脚本匀速铺量），不是中后期均匀释放；须 skeptic 复核
- 置换 p=0.0625（2000 次原样标签置换，未做全族校准；T427 旧池全族校准 p 高）→ 静态仅线索须五窗引擎 A/B
- 与既有激活臂不重叠（P-7 6 臂键不同；无同键臂；零新 FA 键）；与上轮候选 #4 同名同阈值（未落地），新基线复算仍成立

**Trade thesis**
- **为什么赚钱**：保留的是买点前有过突出大额主买块、块成交额有明显起伏的票——说明有真实大资金在单块集中买入推动价格台阶，早买后 3 秒确认成普通做市币的概率更高；被拒票不具此特征。
- **对手方**：被拒票对手方是匀速小额铺量方（每块成交额几乎等值、块内多笔小单、无大买块；同块成对钱包买额占比中位 85~91%），通过均匀成交制造活跃假象，缺少把价格推上台阶的集中买盘。
- **为什么亏**：无集中主买→价格无向上动量，早买 3 秒确认失败或买后直接阴跌（买后 60s 中位 -32.2%、300s -31.8%、max600 中位仅 6.6%），几乎没有像样反弹。
- **为什么可事前识别**：blockLiquidityCv 由买点前各块成交额（买+卖 BNB）直接算出，fire 帧 FA 既有键现成、无前视、零新键。
- **失效边界**：均匀块也可能是真实稳定成交/做市盘；PQB/奇思小型正票会被拦；阈值对 PQS(0.439) 敏感，不能放到 0.44+；旧池 T427 该键低侧曾为正（口径/池不同），方向可能随行情翻转。
- **共线性**：与 postPeakLiqPct 部分相关（drop 中位 48 vs keep 29）；与 maxBlockRisePct 同属块级形态族（交叠 1/7 丸子）；与本候选并集其它候选交叠 1/7；与 P-7 6 臂键不重叠。
- **拟落形式**：仅 mm_early_confirm policy 新增 1 条原子显式激活臂（factorCheckArmActivate 末位）；不进触发判据/主包；单测覆盖阈值 0.423、null fail-open、恰线命中与差集可撤。

**门控简单检查**：{"ok":true,"severity":"ok","conditionCount":1,"orCount":1,"andCount":0,"composite":false,"legacyComposite":false,"violations":[],"warnings":[]}

### A1-early-2 · mm_early_buy_volume_ex_sybil_thin（优先级 2）

**标题**：mm_early_confirm 新增显式激活臂 mm_early_buy_volume_ex_sybil_thin：buyVolumeBnbExSybil <= 1.9806 拒

**改法**：在 factor-pre-buy-check.js 新增显式激活臂 mm_early_buy_volume_ex_sybil_thin（单条件 buyVolumeBnbExSybil <= 1.9806；非有限数 fail-open 不命中；sybil 名单未加载时值=总买入额偏大→天然不命中 fail-open），仅在 mm_early_confirm.policy.factorCheckArmActivate 末位追加；触发判据/主包/卖侧/其它类型零改动；零新 FA 键；bump FP/PT 并配单测。

**机制**：全史买入额剔除 sybil 大簇钱包买入后的「真实外部买盘」≤1.9806 BNB——票虽然满足触发活跃度（actTotalBnb>=2.1），但量能中有相当部分来自 sybil 簇/少数地址自买，真实非簇买盘很薄；被拦 8 回合 0 胜全亏（ROI -15.46%，-0.247B），近期 2 回合（好吃 -6.65%、丸子 -26.29%）全亏 -16.47%，且 w0/w2/w3/w4 四个有命中窗口 DROP 净额全负；被拒票中位 buyVolumeBnbExSybil 1.84（保留 2.73）、launchBigBuyBnb 1.85（保留 2.25）、买后 60s 中位 -27.2%、max600 中位 3.4%（保留 72.5%）。拦截真实买盘薄的早买票，只保留非 sybil 真实买入额充足（≥约 2.0 BNB）的票。

**因子含义**：buyVolumeBnbExSybil（FA 既有键）：全史累计买入 BNB 总额减去 sybil 大簇名单（config rosters sybil-clusters.json ∪ manual）内钱包的全史买入 BNB；名单未启用/缺失时等于总买入额；读点全史累计（含场外所有买家）。低值=剔簇后真实买盘很少（量能靠 sybil/捆绑撑）；高值=有足够多非簇真实买盘。

**阈值空档 / 邻阈稳定性**：阈值取自然平台 [1.976340(丸子), 1.984854(羊线)) 中部 1.9806（同 D 集 8 回合全亏）；平台宽仅 0.0085：上沿 1.9849 纳入羊线(-15.75%, D=9/0 胜/pnl -0.279B) 但距大赢家 猫(1.9887,+107.65%) 仅 0.004；1.9806 距 猫 0.0081、距 方方羊(2.000, w0 +70.61%) 0.019。1.9763 以下剔除丸子使近期 DROP 仅剩 1 回合。

阈值空档：{"prevDistinctValue":1.9763401532708555,"nextDistinctValue":1.9848544818754599,"threshold":1.9806,"marginBelow":0.0043,"marginAbove":0.0043,"distinctCount":89,"note":"低侧 <= 1.9806：下一更高观测值 1.9848544818754599（距 0.0043）；边界最下方观测值 1.9763401532708555"}

**静态证据（audit-0237 fire 帧，in-sample 线索）**

| 组 | n | 胜率 | ROI | 净额 BNB | 成本 BNB | 中位 ROI | 均值赢 | 均值亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| DROP | 8 | 0.00% | -15.46% | -0.247421 | 1.60 | -12.87% | — | -15.47% |
| KEEP（含 null，引擎） | 81 | 50.62% | 35.95% | 5.824568 | 16.20 | 3.81% | 87.09% | -16.46% |
| KEEP 非 null（扫描） | 81 | 50.62% | 35.95% | 5.824568 | 16.20 | 3.81% | — | — |

ΔROI：扫描口径 4.62pt / 引擎口径 4.62pt；逐窗 DROP 净额负 4/4；T1 DROP 8/0.00%/ROI -15.46%/-0.247B；T2+ DROP —；top5Drop=0；bigWinnerDrop=0；surgeDrop(max600>=100)=0；缩量 9.0%；置换 p_raw=0.0055（2000 次原样标签置换，未校准）。

**近期（w0/w1 主判据）**

- baseline：n=23 / 胜 6（26.09%）/ 0.1628B / ROI 3.54%
- 近期 DROP：n=2 / 胜 0（0.00%）/ -0.0659B / ROI -16.47%；w0=2 / w1=0；近期负窗 1/1
- 近期 KEEP（含 null/引擎）：n=21 / 胜 6（28.57%）/ 0.2287B / ROI 5.45%；非 null：n=21 / 胜 6 / 0.2287B / ROI 5.45%
- 近期 ΔROI：扫描口径 1.91pt / 引擎口径 1.91pt；DROP 列出：好吃(w0 -6.65%)、丸子(w0 -26.29%)、汤圆(w2 -10.63%)、零(w3 -38.01%)、ENERGY(w3 -14.07%)、GM(w3 -13.51%)、羊羔(w3 -12.23%)、羊命(w4 -2.33%)

**逐窗 DROP / KEEP（含 null） / baseline**

| 窗 | DROP n/胜率/ROI/净额 | KEEP n/ROI/净额 | baseline ROI | KEEP−baseline |
|---|---:|---:|---:|---:|
| w0 | 2/0.00%/-16.47%/-0.066B | 10/0.11%/0.002B | -2.65% | 2.76pt |
| w1 | 0/0.00%/0.00%/0.000B | 11/10.30%/0.227B | 10.30% | 0.00pt |
| w2 | 1/0.00%/-10.63%/-0.021B | 13/5.77%/0.150B | 4.60% | 1.17pt |
| w3 | 4/0.00%/-19.45%/-0.156B | 32/76.01%/4.865B | 65.41% | 10.60pt |
| w4 | 1/0.00%/-2.33%/-0.005B | 15/19.36%/0.581B | 18.01% | 1.35pt |

**邻阈稳定性（同侧阈值曲线）**

| 阈值 | DROP n | DROP ROI | DROP 净额 | ΔROI | 近期 DROP n/净额 | 近期 ΔROI | big/top5/surge |
|---|---:|---:|---:|---:|---:|---:|---|
| 1.9313 | 6 | -15.85% | -0.1902B | 3.41pt | 1/-0.0133B | 0.46pt | 0/0/0 |
| 1.974 | 7 | -13.92% | -0.1948B | 3.87pt | 1/-0.0133B | 0.46pt | 0/0/0 |
| 1.9763 | 7 | -13.92% | -0.1948B | 3.87pt | 1/-0.0133B | 0.46pt | 0/0/0 |
| 1.9806 | 8 | -15.46% | -0.2474B | 4.62pt | 2/-0.0659B | 1.91pt | 0/0/0 |
| 1.9849 | 9 | -15.50% | -0.2789B | 5.27pt | 2/-0.0659B | 1.91pt | 0/0/0 |
| 1.9887 | 10 | -3.18% | -0.0636B | 4.37pt | 2/-0.0659B | 1.91pt | 1/0/1 |
| 1.989 | 10 | -3.18% | -0.0636B | 4.37pt | 2/-0.0659B | 1.91pt | 1/0/1 |

**风险**
- ★阈值平台窄 [1.97634,1.98485) 仅 0.0085：阈值 1.9806 距大赢家 猫(w2 +107.65%, 1.9887) 仅 0.0081、距近期赢家 方方羊(w0 +70.61%, 2.000) 0.019；阈值一旦高于 1.9887 纳入 猫 使 DROP ROI 转 -3.18%/混入 bigWinner 1 → 悬崖风险，须 A/B 验证
- 近期 DROP 仅 2 回合（好吃 w0 -6.65%、丸子 w0 -26.29%），w1 零命中；两者 postPeakLiqPct 均 null → recent_thin_sample
- 全窗 DROP n=8 且 0 胜为强信号，但 w3 占 4 回合（零/ENERGY/GM/羊羔 全亏）——w3 是 36 回合大赢家密集窗，需 A/B 确认不误伤右尾
- 覆盖依赖 sybil 名单静态快照（本轮 89 回合名单生效且全部非 null、exSybil<totalBuyBnb）；名单更新/缺失时键值抬升为总买入额（fail-open 方向安全但可能放行假量票）
- 置换 p=0.0055（2000 次原样标签置换，未做全族校准）；T427 旧池该键 <=1.85 曾 w2 翻正（小丑鼻子/INTACT/小北）→ 方向可能随行情变化；旧池全族校准 p 高

**Trade thesis**
- **为什么赚钱**：放过剔簇后真实买盘 >=2 BNB 的票——买盘来自多源真实外部钱包，早买后有自然接力与承接；被拒票的活跃度只有约 1.2~2.0 BNB 来自非簇地址，其余靠 sybil 簇/少数钱包撑起，流动性是假象。
- **对手方**：被拒票对手方为 sybil 簇/自买地址（同簇多钱包刷量或自成交制造活跃），真实散户/外部买盘薄（launchBigBuyBnb 中位 1.85 vs 保留 2.25），启动后无自然跟风盘。
- **为什么亏**：剔簇后真实买盘薄→早买确认 3 秒内无持续买盘承接，触发 premise 失败离场或直接回落；买后 60s 中位 -27.2%、300s -32.0%、max600 中位 3.4%，全部 8 回合亏。
- **为什么可事前识别**：buyVolumeBnbExSybil 由全史买入额与 sybil 簇名单钱包买入额在 fire 帧直接相减（FA 既有键，无前视、零新键）；sybil 名单为静态快照。
- **失效边界**：若某票靠少数真实大户大额买入（非 sybil）但总额略低于 2 BNB，可能被误拦；猫(1.9887)/方方羊(2.000) 恰在阈值上方，阈值一旦抬高 0.008 即伤人；sybil 名单外的机器人/新簇不扣减，可能放行部分假量票。
- **共线性**：与 launchBigBuyBnb 低侧高度同向（交叠 2/8：好吃/丸子；同源：launch 期大买单少）；与 holdersExSybil/buyCount 类同属薄盘族；与 A1-early-1 blockLiquidityCv 交叠 1/8（丸子）；与 P-7 6 臂键不重叠。
- **拟落形式**：仅 mm_early_confirm policy 新增 1 条原子显式激活臂；零新 FA 键；单测覆盖阈值 1.9806、平台边界 丸子/羊线/猫、恰线与名单缺席 fail-open。

**门控简单检查**：{"ok":true,"severity":"ok","conditionCount":1,"orCount":1,"andCount":0,"composite":false,"legacyComposite":false,"violations":[],"warnings":[]}

### A1-early-3 · mm_early_slow_after_first_big_buy（优先级 3）

**标题**：mm_early_confirm 新增显式激活臂 mm_early_slow_after_first_big_buy：tradesPerSecSinceFirstBigBuy05 <= 1.705 拒

**改法**：在 factor-pre-buy-check.js 新增显式激活臂 mm_early_slow_after_first_big_buy（单条件 tradesPerSecSinceFirstBigBuy05 <= 1.705；null/非有限数 fail-open 不命中），仅在 mm_early_confirm.policy.factorCheckArmActivate 末位追加；零新 FA 键；bump FP/PT 并配单测。拦大单后节奏衰减的晚触发帧（本轮 6 回合 16.7% 胜 / ROI -5.87% / -0.070B；近期 3/3 全亏 -12.56%），放过大买单后仍在持续高节奏成交的票（含 top5 喜羊羊 1.749 以上）。

**机制**：首个较大买入块（全史块级买入额 >=0.5 BNB 的最早块）起、到买点的 tick 数 ÷ 该块首笔 tick 起的秒数 <=1.705 笔/秒——即「大买单出现后成交节奏已经变慢」。触发判据用自发行起算的 tradesPerSecSinceLaunch >=1.5（平均口径），可被开盘瞬间爆量拉高；被拦票买入时距首个大买入块中位 ~11.5s（保留 5.65s）、tokenAge 中位 12.45s（保留 6.2s），说明大买单后票已进入低节奏退潮（多在 10s+ 才勉强触发），买点实为「大单后动能衰减」而非健康做市节奏；被拦 6 回合 16.7% 胜 ROI -5.87%，近期 3/3 全亏（皇堡 -21.74%、喜洋洋 -13.47%、橘宝 -2.48%）-12.56%。拒绝「首个大买块后节奏已经掉到 <=1.7 笔/秒」的早买票。

**因子含义**：tradesPerSecSinceFirstBigBuy05（FA 既有键）：自首个 >=0.5 BNB 买入块（按块号最小）首笔 tick 至 now 的 tick 数 ÷ 该时长秒；无 >=0.5 BNB 买入块 → null（fail-open 不拦）。低值=大买单后成交变得稀疏/接力告急；高值=大买单后仍持续高频交易。

**阈值空档 / 邻阈稳定性**：阈值 1.705 为平台 [1.705,1.749) 下沿（同 D 集 6 回合）；距下一观测值 1.749（top5 大赢家 喜羊羊 +354.72%）0.044——阈值 >=1.749 会纳入 喜羊羊 使 DROP ROI 转 +45.64% 且丢 top5。1.699（排除财来 -9.82）D=5/Wn2/3/Δ3.61 亦全负。

阈值空档：{"prevDistinctValue":1.699,"nextDistinctValue":1.749,"threshold":1.705,"marginBelow":0.006,"marginAbove":0.044,"distinctCount":82,"note":"低侧 <= 1.705：下一更高观测值 1.749（距 0.0440）；边界最下方观测值 1.699"}

**静态证据（audit-0237 fire 帧，in-sample 线索）**

| 组 | n | 胜率 | ROI | 净额 BNB | 成本 BNB | 中位 ROI | 均值赢 | 均值亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| DROP | 6 | 16.67% | -5.87% | -0.070444 | 1.20 | -7.81% | 18.11% | -10.66% |
| KEEP（含 null，引擎） | 83 | 48.19% | 34.02% | 5.647591 | 16.60 | -2.77% | 88.81% | -16.95% |
| KEEP 非 null（扫描） | 79 | 48.10% | 35.51% | 5.609954 | 15.80 | -2.77% | — | — |
| NULL（fail-open） | 4 | 50.00% | 4.70% | 0.037637 | 0.80 | 2.38% | — | — |

ΔROI：扫描口径 4.18pt / 引擎口径 2.69pt；逐窗 DROP 净额负 3/4；T1 DROP 5/20.00%/ROI -5.08%/-0.051B；T2+ DROP 1/0.00%/ROI -9.82%/-0.020B；top5Drop=0；bigWinnerDrop=0；surgeDrop(max600>=100)=1（熊走(w3 18.11% max600=576.974%)）；缩量 6.7%；置换 p_raw=0.0975（2000 次原样标签置换，未校准）。

**近期（w0/w1 主判据）**

- baseline：n=23 / 胜 6（26.09%）/ 0.1628B / ROI 3.54%
- 近期 DROP：n=3 / 胜 0（0.00%）/ -0.0754B / ROI -12.56%；w0=1 / w1=2；近期负窗 2/2
- 近期 KEEP（含 null/引擎）：n=20 / 胜 6（30.00%）/ 0.2382B / ROI 5.96%；非 null：n=19 / 胜 5 / 0.2043B / ROI 5.38%
- 近期 ΔROI：扫描口径 1.84pt / 引擎口径 2.42pt；DROP 列出：皇堡(w0 -21.74%)、橘宝(w1 -2.48%)、喜洋洋(w1 -13.47%)、熊走(w3 18.11%)、QC(w3 -5.81%)、财来(w4 -9.82%)

**逐窗 DROP / KEEP（含 null） / baseline**

| 窗 | DROP n/胜率/ROI/净额 | KEEP n/ROI/净额 | baseline ROI | KEEP−baseline |
|---|---:|---:|---:|---:|
| w0 | 1/0.00%/-21.74%/-0.043B | 11/-0.92%/-0.020B | -2.65% | 1.73pt |
| w1 | 2/0.00%/-7.98%/-0.032B | 9/14.36%/0.258B | 10.30% | 4.06pt |
| w2 | 0/0.00%/0.00%/0.000B | 14/4.60%/0.129B | 4.60% | 0.00pt |
| w3 | 2/50.00%/6.15%/0.025B | 34/68.89%/4.685B | 65.41% | 3.48pt |
| w4 | 1/0.00%/-9.82%/-0.020B | 15/19.86%/0.596B | 18.01% | 1.85pt |

**邻阈稳定性（同侧阈值曲线）**

| 阈值 | DROP n | DROP ROI | DROP 净额 | ΔROI | 近期 DROP n/净额 | 近期 ΔROI | big/top5/surge |
|---|---:|---:|---:|---:|---:|---:|---|
| 1.506 | 1 | -21.74% | -0.0435B | 1.90pt | 1/-0.0435B | 0.56pt | 0/0/0 |
| 1.573 | 3 | -2.04% | -0.0122B | 2.52pt | 2/-0.0484B | 0.89pt | 0/0/1 |
| 1.631 | 4 | -4.90% | -0.0392B | 3.11pt | 3/-0.0754B | 1.84pt | 0/0/1 |
| 1.699 | 5 | -5.08% | -0.0508B | 3.61pt | 3/-0.0754B | 1.84pt | 0/0/1 |
| 1.705 | 6 | -5.87% | -0.0704B | 4.18pt | 3/-0.0754B | 1.84pt | 0/0/1 |
| 1.72 | 6 | -5.87% | -0.0704B | 4.18pt | 3/-0.0754B | 1.84pt | 0/0/1 |
| 1.748 | 6 | -5.87% | -0.0704B | 4.18pt | 3/-0.0754B | 1.84pt | 0/0/1 |
| 1.749 | 7 | 45.64% | 0.6390B | 0.08pt | 3/-0.0754B | 1.84pt | 1/1/2 |

**风险**
- 样本薄：全窗 DROP n=6（含 1 胜 熊走 w3 +18.11% / +0.036B）；近期 DROP n=3（皇堡/橘宝/喜洋洋）；w3 DROP +6.15% 小正、w2 无命中；Wn 3/4
- 覆盖率 95.5%：4 回合无 >=0.5 BNB 买入块 → null fail-open（该 4 回合 ROI +4.7%/pnl +0.038B；近期 0 回合；engine 口径全窗 KEEP ROI 34.02% Δ+2.69pt、近期 KEEP 含 null ROI 5.96% Δ+2.42pt）
- 阈值 1.705 距下一个观测值 1.749（top5 大赢家 喜羊羊 +354.72%）仅 0.044；平台 [1.705,1.748] 同 D 集
- 置换 p=0.0975（未校准）→ 仅线索；DROP 含 熊走 +18.11%（max600 577%）surgeDrop=1
- 与 A1-early-4 tokenAgeSecSinceFirstBigBuy05 同为首大买块后时钟族（高相关）；与 P-7 6 臂键不重叠

**Trade thesis**
- **为什么赚钱**：放过大买单出现后仍保持高成交节奏（>=1.7 笔/秒）的票——大额买盘带来跟风且节奏未断，做市形态有延续性，早买 3s 确认成功率高；被拒票大买单后成交迅速稀薄。
- **对手方**：被拒票对手方是最早那个 >=0.5BNB 大买单的主导方（一把拉高后离场/停手），后续缺乏持续买卖对手盘；剩余少量成交撑不起做市节奏。
- **为什么亏**：大买单后节奏掉到 <=1.7/s（触发线被开盘平均 tradesPerSecSinceLaunch 掩盖），买点处于动能衰竭段；买后 60s 中位 +1.9% 但 300s -12.0%，近期 3 回合全亏（-2.5% ~ -21.7%）。
- **为什么可事前识别**：tradesPerSecSinceFirstBigBuy05 由全史块级买入额 Map 与块 tick 计数在 fire 帧直接算出（FA 既有键，无前视、零新键）；首个 >=0.5BNB 块与 tick 数在买前已知。
- **失效边界**：若无 >=0.5BNB 大买单（null）则 fail-open 不拦（4 回合样本）；若大买单后恰逢短暂停顿但之后放量大涨可能误伤（熊走 +18.11% 被拦，max600 577%）；阈值离 喜羊羊 1.749 仅 0.044，上移会让 top5 进 DROP。
- **共线性**：与 tokenAgeSecSinceFirstBigBuy05 同家族（drop 中位 11.5s vs keep 5.65s）；与 tradesPerSecSinceLaunch 正相关但窗口不同；与 blockLiquidityCv 交叠 0/6；与 P-7 6 臂键不重叠。
- **拟落形式**：仅 mm_early_confirm policy 新增 1 条原子显式激活臂；零新 FA 键；单测覆盖阈值 1.705、null fail-open、恰线 1.705 命中、1.749 喜羊羊放行。

**门控简单检查**：{"ok":true,"severity":"ok","conditionCount":1,"orCount":1,"andCount":0,"composite":false,"legacyComposite":false,"violations":[],"warnings":[]}

### A1-early-4 · mm_early_first_block_share_high（优先级 4）

**标题**：mm_early_confirm 新增显式激活臂 mm_early_first_block_share_high：firstBlockBuyAmountSharePct >= 37.62 拒

**改法**：在 factor-pre-buy-check.js 新增显式激活臂 mm_early_first_block_share_high（单条件 firstBlockBuyAmountSharePct >= 37.62；null/非有限数 fail-open），仅追加进 mm_early_confirm.policy.factorCheckArmActivate；零新 FA 键；不激活既有 2 条件 mm_first_block_pump_fade（regular 专属）；bump FP/PT 并配单测。拦首块买盘占比过高、后续接力衰减的早买票（近期 4/4 全亏 -19.56%/-0.156B），放过首块后仍有后续买盘摊薄的票（含 GEORGE 37.58 及其它大赢家）。

**机制**：早买票累计买入 BNB 中首块（第一个成交块）占比 >=37.62%——买盘高度前置在首块，首块完成后买盘/流动性显著衰减。被拦票中位 firstBlockBuyAmountSharePct 39.76%（保留 23.39%）、同块成对钱包买额占比 94.4%（保留 88.1%）、捆绑簇最大持仓占流通中位 49.1%（保留 36.4%）；近期 4/4 全亏（NPC -5.39%、JINYANG -16.59%、Runequest -26.3%、SAFU -29.94%）ROI -19.56% / -0.156B，买后 300s 中位 -46.9%、max600 中位 24.2%（保留 73.2%），首块后接力枯竭。

**因子含义**：firstBlockBuyAmountSharePct（FA 既有键）：首块（blockNumber === firstBlockNumber）买入 BNB 总额 ÷ 截至买点累计买入 BNB 总额 ×100（后续买入会摊薄）；无首块或总买入 0 → null fail-open。高值=首块吃掉绝大部分买盘、后续块买盘/流动性明显衰减；低值=后续块持续贡献买盘。

**阈值空档 / 邻阈稳定性**：阈值 37.62 位于自然空档 (37.58 GEORGE 大赢家 116.76%, 37.66 Chainwheel) 中部；>=37.62 与 >=37.66 同 D 集（11；含 Chainwheel +11.54%）。重要分界：<=37.58 纳入 GEORGE（近期 DROP 5 回合含 +0.233B 使近期 Δ 转负、bigWinnerDrop=1）；37.67 起排除 Chainwheel（D=10/pnl +0.0147B/Wn3/4）；38.0 只拦 9 回合/近期 3 回合（-0.104B）。

阈值空档：{"prevDistinctValue":37.58,"nextDistinctValue":37.66,"threshold":37.62,"marginBelow":0.04,"marginAbove":0.04,"distinctCount":89,"note":"高侧 >= 37.62：下一更低观测值 37.58（距 0.0400）；边界最上方观测值 37.66"}

**静态证据（audit-0237 fire 帧，in-sample 线索）**

| 组 | n | 胜率 | ROI | 净额 BNB | 成本 BNB | 中位 ROI | 均值赢 | 均值亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| DROP | 11 | 45.45% | 1.72% | 0.037805 | 2.20 | -5.39% | 26.45% | -18.89% |
| KEEP（含 null，引擎） | 78 | 46.15% | 35.51% | 5.539342 | 15.60 | -2.79% | 95.51% | -15.92% |
| KEEP 非 null（扫描） | 78 | 46.15% | 35.51% | 5.539342 | 15.60 | -2.79% | — | — |

ΔROI：扫描口径 4.18pt / 引擎口径 4.18pt；逐窗 DROP 净额负 3/5；T1 DROP 11/45.45%/ROI 1.72%/0.038B；T2+ DROP —；top5Drop=0；bigWinnerDrop=0；surgeDrop(max600>=100)=1（¥(w3 85.87% max600=586.746%)）；缩量 12.4%；置换 p_raw=0.0805（2000 次原样标签置换，未校准）。

**近期（w0/w1 主判据）**

- baseline：n=23 / 胜 6（26.09%）/ 0.1628B / ROI 3.54%
- 近期 DROP：n=4 / 胜 0（0.00%）/ -0.1564B / ROI -19.56%；w0=3 / w1=1；近期负窗 2/2
- 近期 KEEP（含 null/引擎）：n=19 / 胜 6（31.58%）/ 0.3193B / ROI 8.40%；非 null：n=19 / 胜 6 / 0.3193B / ROI 8.40%
- 近期 ΔROI：扫描口径 4.86pt / 引擎口径 4.86pt；DROP 列出：NPC(w0 -5.39%)、JINYANG(w0 -16.59%)、Runequest(w0 -26.3%)、SAFU(w1 -29.94%)、CLANK(w2 -21.63%)、BLOCK(w2 11.67%)、¥(w3 85.87%)、GM(w3 -13.51%)、奇思妙想喜羊羊(w3 10.94%)、牛回(w3 12.24%)、Chainwheel(w4 11.54%)

**逐窗 DROP / KEEP（含 null） / baseline**

| 窗 | DROP n/胜率/ROI/净额 | KEEP n/ROI/净额 | baseline ROI | KEEP−baseline |
|---|---:|---:|---:|---:|
| w0 | 3/0.00%/-16.09%/-0.097B | 9/1.83%/0.033B | -2.65% | 4.48pt |
| w1 | 1/0.00%/-29.94%/-0.060B | 10/14.32%/0.286B | 10.30% | 4.02pt |
| w2 | 2/50.00%/-4.98%/-0.020B | 12/6.20%/0.149B | 4.60% | 1.60pt |
| w3 | 4/75.00%/23.88%/0.191B | 32/70.60%/4.518B | 65.41% | 5.19pt |
| w4 | 1/100.00%/11.54%/0.023B | 15/18.44%/0.553B | 18.01% | 0.43pt |

**邻阈稳定性（同侧阈值曲线）**

| 阈值 | DROP n | DROP ROI | DROP 净额 | ΔROI | 近期 DROP n/净额 | 近期 ΔROI | big/top5/surge |
|---|---:|---:|---:|---:|---:|---:|---|
| 37.58 | 12 | 11.30% | 0.2713B | 3.12pt | 5/0.0771B | -1.16pt | 1/0/2 |
| 37.6 | 11 | 1.72% | 0.0378B | 4.18pt | 4/-0.1564B | 4.86pt | 0/0/1 |
| 37.66 | 11 | 1.72% | 0.0378B | 4.18pt | 4/-0.1564B | 4.86pt | 0/0/1 |
| 37.79 | 10 | 0.74% | 0.0147B | 3.88pt | 4/-0.1564B | 4.86pt | 0/0/1 |
| 38 | 9 | 3.74% | 0.0673B | 3.11pt | 3/-0.1038B | 3.13pt | 0/0/1 |
| 38.53 | 9 | 3.74% | 0.0673B | 3.11pt | 3/-0.1038B | 3.13pt | 0/0/1 |
| 38.66 | 8 | 2.84% | 0.0454B | 2.82pt | 3/-0.1038B | 3.13pt | 0/0/1 |
| 39.26 | 7 | 7.52% | 0.1053B | 2.03pt | 2/-0.0440B | 1.38pt | 0/0/1 |

**风险**
- ★全窗 DROP 净额 +0.0378B（ROI +1.72% 为正 vs 基线 31.33%）——5 条候选中唯一全窗净额为正的臂：w3 误伤 ¥ +85.87%（+0.172B，max600 586.7%）、牛回 +12.24%、奇思 +10.94%、BLOCK +11.67% 与 w4 Chainwheel +11.54% 等旧窗正票抵消近期 4 回合全部亏损；仅在「近窗核心、旧窗可折损」原则下成立（近窗 ΔROI +4.86pt / +0.156B）；若 A/B 以全窗净额或右尾为主可能不过
- 阈值 37.62 紧邻大赢家 GEORGE(37.58,+116.76%) 仅 0.04：阈值一旦 <=37.58（高侧 >=）把 GEORGE 纳入 DROP（近期 DROP 5 回合含 GEORGE +0.233B → 近期 Δ 转负并丢大赢家）
- 逐窗仅 3/5 窗负：w0 -16.09%、w1 -29.94%、w2 -4.98%、w3 +23.88%（正）、w4 +11.54%（正）
- 样本：全窗 DROP n=11（5 胜 45.5%），近期 DROP n=4（0 胜），surge 误伤 ¥（+85.87%, max600 586.7%）；缩量 12.4%；置换 p=0.0805（未校准）
- 机制与既有 regular 臂 mm_first_block_pump_fade（firstBlockRiseFromLaunchPct>=50 ∧ firstBlockBuyAmountSharePct>=25）同源；本轮单因子版本需注意与 P-7 mm_early_first_block_pump（firstBlockRiseFromLaunchPct>=71.84 已激活）叠加覆盖

**Trade thesis**
- **为什么赚钱**：放过首块后仍有后续买盘持续摊薄占比的票——买盘分布在多个块，说明有持续接力；被拒票近四成买入额集中在首块，首块拉完后边际买盘枯竭。
- **对手方**：被拒票对手方主要是首块完成建仓/拉盘的同块成对钱包（同块成对买额占比中位 94.4%、捆绑簇持仓占流通中位 49.1%），他们在首块高位向后续追高者派发；早买在首块后 5~6s 介入正好接盘。
- **为什么亏**：首块后买盘衰减，早买 3 秒无法确认成普通做市币 → premise 失败离场，或直接回落；近期 4 个被拦全亏（-5.4%~-29.9%），买后 300s 中位 -46.9%。
- **为什么可事前识别**：firstBlockBuyAmountSharePct 由首块买入额与累计买入额在 fire 帧相除（FA 既有键，买点前可得、无前视、零新键）。
- **失效边界**：首块占比高但后续走出强主升的票（¥ +85.87%、Chainwheel +11.54% 等）会被误伤；阈值贴 GEORGE 37.58；仅在近窗强度下值得尝试，旧窗有正贡献。
- **共线性**：与 P-7 mm_early_first_block_pump（firstBlockRiseFromLaunchPct>=71.84）同属首块形态；与 firstBlockBuySupplyPct（触发要求 <25）、bundle2WalletBnbSharePct（触发要求 >=60）部分共线；与 blockLiquidityCv 交叠 1/11（奇思妙想喜羊羊）；与 maxBlockRisePct 交叠 2/11（JINYANG/牛回）。
- **拟落形式**：仅 mm_early_confirm policy 新增 1 条原子显式激活臂；零新 FA 键；单测覆盖阈值 37.62、null fail-open、GEORGE 37.58 放行、恰线命中。

**门控简单检查**：{"ok":true,"severity":"ok","conditionCount":1,"orCount":1,"andCount":0,"composite":false,"legacyComposite":false,"violations":[],"warnings":[]}

### A1-early-5 · mm_early_flat_block_rise（优先级 5）

**标题**：mm_early_confirm 新增显式激活臂 mm_early_flat_block_rise：maxBlockRisePct <= 10.41 拒

**改法**：在 factor-pre-buy-check.js 新增显式激活臂 mm_early_flat_block_rise（单条件 maxBlockRisePct <= 10.41；null/非有限数 fail-open），仅在 mm_early_confirm.policy.factorCheckArmActivate 末位追加；零新 FA 键；bump FP/PT 并配单测。拦「每块成交活跃但价格从未被单块拉升（每块涨幅极平）」的机械平推早买票；放过出现过 >=10.4% 单块拉升的票（含 AGI 10.89、方方羊 10.92 等近期赢家）。

**机制**：全史最大相邻可靠价块收盘涨幅 <=10.41%——票虽然每块都有交易（触发要求 blockGapLe1Pct16>=80、tradesPerSecSinceLaunch>=1.5、actTotalBnb>=2.1），但历史上从未出现过一个像样的单块拉升（每块收盘涨幅都很平）。被拦票中位 maxBlockRisePct 8.79（保留 21.06）、同块成对钱包买额占比 96.1%（保留 88.4%）、launchBigBuyBnb 1.29（保留 2.25）、近期 drop 中位 bundle2WalletBnbSharePct 100%——典型的「同块成对钱包把成交刷出来、但每块价格都拉不动」的平推/对倒形状；全窗 8 回合 25% 胜 ROI -8.23% / -0.132B，w0/w2/w3/w4 四窗 DROP 负（w1 因 小牛 +17.82% 为正），近期 3 回合 ROI -8.35%（含 2 亏损 + 小牛小赢）。

**因子含义**：maxBlockRisePct（FA 既有键）：全史相邻「已闭合可靠价块」收盘价的单块涨幅最大正值 %（T395 同源）；null=无涨幅证据 fail-open。低值=历史每块涨幅都很小（没有单块脉冲式拉升）；高值=曾出现明显单块拉升（强势/脉冲资金）。

**阈值空档 / 邻阈稳定性**：阈值 10.41 为平台 [10.41, 10.88] 下沿（同 D 集 8 回合）；上沿 10.89 AGI(w1 +37.98%)、10.92 方方羊(w0 +70.61%) 为近期赢家——阈值必须保持 <10.89；10.41 距 AGI 0.48、方方羊 0.51（余量尚可）；10.0 变体（剔除金羊 -13.44%，D=7/Wn3/5/Δ3.32）亦可用。

阈值空档：{"prevDistinctValue":10,"nextDistinctValue":10.89,"threshold":10.41,"marginBelow":0.41,"marginAbove":0.48,"distinctCount":85,"note":"低侧 <= 10.41：下一更高观测值 10.89（距 0.4800）；边界最下方观测值 10"}

**静态证据（audit-0237 fire 帧，in-sample 线索）**

| 组 | n | 胜率 | ROI | 净额 BNB | 成本 BNB | 中位 ROI | 均值赢 | 均值亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| DROP | 8 | 25.00% | -8.23% | -0.131743 | 1.60 | -12.84% | 15.03% | -15.99% |
| KEEP（含 null，引擎） | 81 | 48.15% | 35.24% | 5.708890 | 16.20 | -2.48% | 90.78% | -16.34% |
| KEEP 非 null（扫描） | 81 | 48.15% | 35.24% | 5.708890 | 16.20 | -2.48% | — | — |

ΔROI：扫描口径 3.91pt / 引擎口径 3.91pt；逐窗 DROP 净额负 4/5；T1 DROP 8/25.00%/ROI -8.23%/-0.132B；T2+ DROP —；top5Drop=0；bigWinnerDrop=0；surgeDrop(max600>=100)=0；缩量 9.0%；置换 p_raw=0.0425（2000 次原样标签置换，未校准）。

**近期（w0/w1 主判据）**

- baseline：n=23 / 胜 6（26.09%）/ 0.1628B / ROI 3.54%
- 近期 DROP：n=3 / 胜 1（33.33%）/ -0.0501B / ROI -8.35%；w0=2 / w1=1；近期负窗 1/2
- 近期 KEEP（含 null/引擎）：n=20 / 胜 5（25.00%）/ 0.2130B / ROI 5.32%；非 null：n=20 / 胜 5 / 0.2130B / ROI 5.32%
- 近期 ΔROI：扫描口径 1.78pt / 引擎口径 1.78pt；DROP 列出：JINYANG(w0 -16.59%)、丸子(w0 -26.29%)、小牛(w1 17.82%)、Festive(w2 -11.63%)、金羊(w3 -13.44%)、羊羔(w3 -12.23%)、牛回(w3 12.24%)、羊线(w4 -15.75%)

**逐窗 DROP / KEEP（含 null） / baseline**

| 窗 | DROP n/胜率/ROI/净额 | KEEP n/ROI/净额 | baseline ROI | KEEP−baseline |
|---|---:|---:|---:|---:|
| w0 | 2/0.00%/-21.44%/-0.086B | 10/1.10%/0.022B | -2.65% | 3.75pt |
| w1 | 1/100.00%/17.82%/0.036B | 10/9.54%/0.191B | 10.30% | -0.76pt |
| w2 | 1/0.00%/-11.63%/-0.023B | 13/5.85%/0.152B | 4.60% | 1.25pt |
| w3 | 3/33.33%/-4.48%/-0.027B | 33/71.76%/4.736B | 65.41% | 6.35pt |
| w4 | 1/0.00%/-15.75%/-0.031B | 15/20.26%/0.608B | 18.01% | 2.25pt |

**邻阈稳定性（同侧阈值曲线）**

| 阈值 | DROP n | DROP ROI | DROP 净额 | ΔROI | 近期 DROP n/净额 | 近期 ΔROI | big/top5/surge |
|---|---:|---:|---:|---:|---:|---:|---|
| 9.03 | 5 | -2.78% | -0.0278B | 2.03pt | 2/0.0025B | 0.28pt | 0/0/0 |
| 9.48 | 6 | -4.36% | -0.0523B | 2.58pt | 2/0.0025B | 0.28pt | 0/0/0 |
| 10 | 7 | -7.49% | -0.1049B | 3.32pt | 3/-0.0501B | 1.78pt | 0/0/0 |
| 10.41 | 8 | -8.23% | -0.1317B | 3.91pt | 3/-0.0501B | 1.78pt | 0/0/0 |
| 10.89 | 9 | -3.10% | -0.0558B | 3.88pt | 4/0.0258B | 0.07pt | 0/0/0 |
| 10.92 | 10 | 4.27% | 0.0854B | 3.43pt | 5/0.1671B | -3.66pt | 0/0/1 |
| 11.5 | 11 | 6.03% | 0.1326B | 3.57pt | 5/0.1671B | -3.66pt | 0/0/1 |

**风险**
- DROP 含 2 个正收益票：小牛(w1 +17.82%, +0.036B，近期赢家) 与 牛回(w3 +12.24%, +0.024B)；w1 窗 DROP ROI +17.82% 为正（Wn 4/5：w0/w2/w3/w4 负）
- 阈值 10.41 位于平台 [10.41, 10.88] 下沿；上沿 10.89 AGI(+37.98%)、10.92 方方羊(w0 +70.61%) 为近期赢家——必须保持 <10.89；10.41 距 AGI 0.48、方方羊 0.51
- 样本薄：全窗 DROP n=8、近期 DROP n=3（JINYANG/丸子/小牛）；recent ΔROI +1.78pt 温和
- 小牛 +17.82% 与 牛回 +12.24% 被误拦；虽非 big/top5 但仍压制近期 Δ
- 置换 p=0.0425（未校准）→ 须五窗 A/B；与 recentMaxBlockRisePct 在本样本几乎同值（早买 age 4~10s 两窗重合），选全史键 maxBlockRisePct（无 30s 窗/结算依赖）避免近窗键口径漂移；与 mm_recent_block_rise（late_pit 专属，recentMaxBlockRisePct>=40）不同尾/不同类型

**Trade thesis**
- **为什么赚钱**：放过买前曾出现过一个明显单块拉升（maxBlockRisePct>=10.4%）的票——证明有资金愿意在单块内快速推价，启动结构健康；被拒票每块涨幅都很平（同块成对钱包占比近 100%），属于机械刷量/平推，没有主升动能。
- **对手方**：被拒票对手方是同块成对钱包/脚本（同块成对买额占比中位 96%、近期中位 100%），通过每块同步小额买卖制造活跃度但价格拉不动；实际无持续拉升买盘。
- **为什么亏**：价格每块微幅波动、无拉升趋势，早买 3s 后确认普通做市币所需动能不足或买后回落；全窗 8 回合 25% 胜、ROI -8.23%，买后 60s 中位 -22.2%、300s -31.7%、max600 中位 18.3%（保留 72.5%）。
- **为什么可事前识别**：maxBlockRisePct 由相邻可靠价块收盘价直接算出（FA 既有键，fire 帧可得、无前视、零新键）。
- **失效边界**：平推票也可能靠持续横盘后突然拉盘（小牛/牛回正收益被拦）；该键衡量历史块级最大涨幅，若早期块有偶发波动但后续结构好会误伤；阈值上沿紧邻 AGI/方方羊。
- **共线性**：与 recentMaxBlockRisePct 高相关（本样本 drop 集相同）；与 firstBlockRiseFromLaunchPct（P-7 臂>=71.84）不同尺度/对象；与 blockLiquidityCv 交叠 1/8（丸子）；与 firstBlockBuyAmountSharePct 交叠 2/8（JINYANG/牛回）；与 P-7 6 臂键不重叠。
- **拟落形式**：仅 mm_early_confirm policy 新增 1 条原子显式激活臂；零新 FA 键；单测覆盖阈值 10.41、null fail-open、恰线命中、AGI/方方羊放行。

**门控简单检查**：{"ok":true,"severity":"ok","conditionCount":1,"orCount":1,"andCount":0,"composite":false,"legacyComposite":false,"violations":[],"warnings":[]}

## 4. Backlog 与 Rejected 重点（含原因）

### 4.1 Backlog（不进本轮正式候选 / 未送 A/B）

| key | 方向/阈值 | 证据摘要 | 原因/下一步 |
|---|---|---|---|
| tinyBuySharePct60s | low ≤ 7.14（~6.67 近期线索） | DROP n=42/33.3% ROI +6.72%/+0.565B 含 3 big；近期 DROP 10 回合 0 胜 -16.72%/Δ+15.58pt；缩量 47.2% | backlog：右尾代价重（bigWinnerDrop=3），维持 backlog 不送本轮 A/B |
| anchor15sMaxBuyBnb | high ≥ 0.9655（0.965 变体 n=4） | DROP n=3（ONE/CYBERCAT/牛回）ROI -10.97%，近期 0；0.965 含绵绵吉祥 -5.64 近期 1；top5/big/surge 0 | backlog：n≤4/recent≤1 薄样本 |
| maxBlockBuyCircPct | high ≥ 51.5 | DROP n=5/40% ROI -2.45%/-0.025B；近期 2（NPC/JINYANG）0 胜 -10.99%；Wn2/3；top5/big/surge 0 | backlog：薄样本 n=5；与 bundleClusterHoldCircPct 同集合（后者 rejected） |
| buyAmountCoreRatio | low ≤ 2.65 | DROP n=10/40% ROI -4.57%/-0.091B；近期 3/3 全亏 -10.85%；Wn3/5；big/top5 0；阈值距咪咪仙人(2.69,+103.96%) 0.04 | backlog：与既有 mm_uniform_buy_amount 同键同向叠切 + 大赢家 cliff |
| tokenAgeSecSinceFirstBigBuy05 | low ≤ 4.25 | DROP n=14/28.6% ROI -1.97%/-0.055B；近期 2/2 全亏 -13.29%；Wn4/5；null4（ROI+4.7%）；阈值距咪咪仙人 0.05/GEORGE 0.10 | backlog：全窗 ROI 仅 -1.97% 含多正票 + big-winner cliff + null4 |
| minMaxBlockSpanSinceFirstBigBuy05 | low < 4 | DROP n=4/0 胜 ROI -6.99%/-0.056B（好吃/富贵/包羊我啊/财来）；近期 2/2 全亏 -7.67%；Wn4/4；null4 | backlog：薄样本 n=4 + 与 A1-early-3 同族 |
| maxTickGapSec | high ≥ 8 | DROP n=2/0 胜 ROI -21.34%/-0.085B（小胖/皇堡 w0）；近期 2/2；Wn1/1 | backlog：n=2 全在单窗，待扩窗 |
| tradesRouterPct | low ≤ 5.12 | DROP n=5/20% ROI -12.62%/-0.126B；近期 1（Runequest -26.3%）；Wn3/4；top5/big/surge 0 | backlog：薄样本 + T251b 路由方向张力 |
| firstBlockBuyShare | low ≤ 0.2062 | DROP n=6/33.3% ROI -0.09%/-0.001B；近期 3 含 BIBI +16.98% 赢家 -4.3%/Δ+1.18pt；Wn2/4 | backlog：全窗净额近零 |
| bundle4WalletBuyerSharePct | high ≥ 81.82 | DROP n=6/16.7% ROI -2.49%/-0.030B；近期 2（富贵/吉吉羊）-5.73%；w2 含 SAFELIFE +78.47% 误伤 | backlog：与普通做市币 mm_multi_wallet_bundle 同键同向 |
| mcapFromPeakPct | high ≥ 15.31 | DROP n=3/33.3% ROI -3.25%/-0.020B（CBWF/绵绵吉祥/Besci）；近期 2/2 -7.29%；Wn2/3 | backlog：薄样本 + 与 crashSpeedPctPerSec/drawdownFromHighest 同集合 |

> 说明：factorReview 中还有 rejected 键 `bundleClusterHoldCircPct`（ledger caution + 与本轮 maxBlockBuyCircPct 完全同 DROP 集合）。其余 factorReview 中的 rejected/no_signal 键逐条理由见 JSON `factorReview[].reason`（187 rejected / 89 no_signal）；改进思路逐条见 `improvementIdeas[]`。

### 4.2 重点 Rejected（避免重提已否证方向）

| key | 方向/阈值 | 证据摘要 | 原因 |
|---|---|---|---|
| max5sRisePct | low ≤36.56~38.49 | 近期 DROP 5/0%/-15.21%，全窗 DROP 8/12.5%/-10.87% （算术上近期最强） | **台账 T317 续四「别再提按 5 秒涨幅拦」（849 票池净伤害）+ T427 旧池同侧反号 + ledger caution(20) → rejected（不因静态强翻案）** |
| maxBlockDropPct | low ≤8.0218 | DROP n=32/28.1%/-0.61%/-0.039B，近期 DROP 13/15.4%/-2.51%；ΔROI +26.03pt（analysis 榜首） | **bigWinnerDrop=1（GEORGE w1 +116.76%）+ surge 7 + Wn3/5 + 阈值贴 Nihao 8.098（上轮已否决）→ rejected** |
| athVsLaunchPct | low ≤46.39 | DROP n=17/23.5%/-0.8%/-0.027B，近期 6/0%/-13.13% | **右尾误伤大赢家 马上有¥(w3 +139.75%, 值 32.73 为 DROP 最低侧，任何低侧阈值都避不开) → rejected** |
| athVsFloorPct | low ≤91.49 / high ≥140.37 | low DROP +0.039B 正/近期 0 命中；high DROP +0.289B 正/Wn2/5/近期 5 含 BIBI +16.98% | **全窗净额为正且误伤旧窗正票 → 较上轮 backlog 降级 rejected** |
| top1HolderSupplyPct / top2HolderSupplyPct | low 3.05 / 5.71 | DROP n=10/30%/-3.48%/-0.070B，近期 5 回合 -7.2% | **T302/T94 creator 预留口径作废待裁 / 观察键 → rejected** |
| bundleClusterAmountRatio | high ≥10.04 | DROP n=10/10%/-6.77%/-0.135B，近期 3 回合 0 胜 -11.9% | **用户裁定观察键（等额非捆绑必要条件）→ rejected** |
| highestPrice / firstPrice / launchPrice / collectionPrice / currentPriceBnb / fdv / marketCap | low/high | — | **绝对价格/市值尺度跨票不可比（或零值占位）→ rejected** |
| smart* / famous* 族 | high/low | — | **smart 名单（GMGN 30d 快照）前视风险 T228/T411；famous 行为分组 v18 为四窗样本内统计产物/纯观测 → rejected** |
| top1HolderCircPct / top2HolderCircPct / bundleClusterHoldCircPct | — | DROP n=5~6 ROI -1~-3% | **集中度门族 ledger caution（T302/T311/T85/T91b）→ rejected** |
| microBundleBlockStreak | high ≥1 | 当前基线 DROP 8/50% ROI +0.09%（方向失效）；上轮 G2 A/B ΔROI +0.99pt/3/5窗/recent 1/2 待用户取舍未落 | **已 A/B 过 + 本轮方向失效 → rejected，不重复立项** |
| postPeakLiqPct | low 16.82 | DROP n=2（橘宝/幸运小羊）；高侧 56.8 已由 mm_early_post_peak_liq_high 落定生效 | **低侧被既有 mm_post_peak_dry(<16) 覆盖；高侧已落定 → rejected** |
| launchBigBuyBnb | low ≤1.1931 | DROP n=6/16.7% ROI -9.87%，近期 2/2 全亏 -16.47% | **阈值 1.1931 距大赢家 马上有¥ 1.194 仅 0.0009 + 与 A1-early-2 同机制子集 → rejected** |
| tradesPerSecSinceLaunch | low ≤1.699 | DROP n=6/33.3% ROI -1.4%，含近期赢家 BIBI +16.98%，Wn1/3 | **触发判据已含 >=1.5（收紧=criterion_change，T427 已否）+ 近期反伤 → rejected** |
| firstBlockRiseFromLaunchPct | high | 残余阈值 70.83 仅 1 回合 AGI +37.98%（反伤） | **已有 P-7 臂 mm_early_first_block_pump(>=71.84) 覆盖 + caution → rejected** |
| reboundFromLow5sPct / tailBuyBnb6s / graduationProgress / top5HolderShare | — | 全窗 DROP 净额均为正（+0.10~+0.60B）+ bigWinner 1~3 | **方向不成立/右尾误伤 → rejected** |
| trendCV / trendTotalReturn / holderFastDrawdownRecoveryBlocks / tradedBlkChg10Pct | — | bigWinner=1 或近期 ΔROI 为负（recent_window_regression）或覆盖 <20% | **recent_window_regression / 右尾 / 覆盖不足 → rejected** |
| launchToFirstBigBuy08Sec / holderTrendSlopeExSniper / postSweepMedBlockBuyBnb 等 | — | DROP n<6 / 覆盖 <65% / 净额为正 | **证据不足 → rejected（详见 JSON factorReview）** |

## 5. 台账核对（ledgerChecks）

- **T427 mm_early_confirm T424b 五窗因子过滤分析（204 回合，全族 max-stat 校准 p 0.16~0.90）**：旧池无稳健口袋；其中 buyVolumeBnbExSybil <=1.85 为旧候选线索（w0-w1 全亏 -0.255B，w2 翻正）、tokenAgeSecSinceFirstBigBuy05<=4.25 为首候选线索、blockLiquidityCv ∈ [0.531,0.634] 区间中段、maxBlockDropPct 低侧旧池为正 → 本轮买量剔簇候选 A1-early-2 以新基线 1.9806 复算（0 胜 8 回合/Wn4/4），tokenAge 降为 backlog（ROI 仅 -1.97%+big-winner cliff），maxBlockDropPct 仍 rejected（GEORGE 大赢家）; 所有候选仍须五窗引擎 A/B 且注意 multiple_testing
- **T317 续四 / T273 max5sRisePct**：台账明确「别再提按 5 秒涨幅拦」（849 票池净伤害；T427 旧池同侧为正）；本轮 max5sRisePct 低侧算术近期 DROP 5 回合 0 胜 -15.21% 仍不立项（rejected）
- **T402 续三 mm_post_peak_dry（postPeakLiqPct<16，仅 mm_early_confirm 激活）**：低侧已激活；本轮低侧 16.82 仅加 2 回合（橘宝/幸运小羊），不另立；高侧 56.8 已由上轮 P-20261221-early-1（mm_early_post_peak_liq_high，PT288/FP146）落定生效 → 本键不重提
- **T310/T293/T325 多钱包捆绑 / 同块成对 / tinyBuySharePct60s**：T293 tiny_buy_crowd 低侧 6.67 右尾误伤重（bigWinnerDrop 3）维持 backlog；bundle4WalletBuyerSharePct 81.82 与普通做市币 mm_multi_wallet_bundle(>=60∧median<0.14) 同键同向列 backlog；T325 仅普通做市币激活不直接套早买
- **T337/T430 mm_early_low_exact_sell / mm_early_real_holders_thin**：两条既有保护臂仍在 PT288 mm_early_confirm policy 激活；A1 不触碰；A2 负责误伤复核（GD-IP-6 已否证豁免）
- **T313 续二十三 做市币买入后快止损/止盈类否证**：不重提快止损/60s 时间退出等卖侧方向（OTHER-early-03 rejected）
- **T354 用户裁定 confirmGate=false**：不重提确认帧补门（OTHER-early-05 rejected）
- **T368 豁免已回滚（豁全部门）**：本轮 A1 只做收紧/新增门，不触碰任何豁免（A2 负责且已回滚方向不重开）
- **T383 mm_micro_bundle_streak>=3（做市系四类型共享，含早买）**：共享臂不动；上轮 P-20261221-early-2 mm_early_micro_bundle_single(>=1) 已做五窗 A/B（G2 ΔROI +0.99pt<1 / 3/5 窗 / recent 1/2 → approve_land+requires_user_tradeoff_decision 待 Boss 裁定，未落 main）；本轮基线 micro=1 仅 8 回合 ROI +0.09%，不重复立项
- **T434/T435/T436 + G1 combo（PT288/FP146/SPT6/v175；commit 891b7a51）**：当前基线已含 T435 两类型默认激活 + G1 三臂（early mm_early_post_peak_liq_high / HHR high_hold_net_buy_negative / regular mm_reg_effective_buyers_thin）；本轮 89 回合为落定后新基线，全部旧轮数字按新基线重算
- **T302/T94 top1/top2HolderSupplyPct + top1/top2HolderCircPct + T85/T91b bundleClusterHoldCircPct**：creator 预留口径作废待用户裁定 / 集中度门族 ledger caution / 早期叙事臂同键口径 → 不重提（top1/top2HolderSupplyPct、top1/top2HolderCircPct、bundleClusterHoldCircPct rejected）；maxBlockBuyCircPct 同集合但为本体系独立键（无 caution）列 backlog
- **T228/T411 smart 名单 / famous 行为分组 v18**：smart 名单（GMGN 30d 快照）与 famous 行为分组（四窗统计样本内）存在前视风险 → 相关键全部 rejected 不立项
- **T321 回调低点臂否证（−2.74B 别再提）/ T317 续九·十三 高开低走等**：reboundFromLow5sPct high、tailBuyBnb6s high 等回调/追高族全窗净额为正/右尾误伤重 → rejected
- **P-7 6 条原子臂（T433 续二，PT286/FP144）+ 既有 29 条 mm_early_confirm policy 臂**：P-7 6 臂阈值进一步收紧实测均伤大赢家/反伤（见 OTHER-early-07）；既有臂不动，本轮候选均为新增独立原子臂，不改既有阈值
- **docs/strategy-loop-backlog.md 前轮（loop-20261221-0018Z）**：上轮 4 候选仅 early-1 落定（G1）、early-2 待 Boss 取舍未落；本轮 blockLiquidityCv（上轮 #4）以 0.423 复算仍成立列 #1；firstBlockBuyAmountSharePct（上轮 #3）以新空档 37.62 复算列 #4（披露全窗净额正风险）；early-relax-2 属 A2 不重提
- **A2 产物 findings/gate-injury-mm_early_confirm.json（五窗 784 被拦/30 臂）**：A2 负责放宽/拆门/豁免，本轮 A1 新增加紧臂与之独立、不合并交付；候选阈值的右尾校验已用 bigWinnerDrop/top5Drop/surgeDrop 三项前置

## 6. 完整改进思路（improvementIdeas 全量枚举）

- 总数 321 条：verdict {"rejected":302,"candidate":5,"backlog":12,"needs_evidence":2}；kind {"gate_arm":311,"policy_change":6,"sell_leg_config":1,"criterion_change":2,"new_factor_code":1}；source {"factor_filter":311,"other":9,"sell_side":1}
- 因子过滤思路（source=factor_filter）覆盖全部 292 scanned keys（每键至少 1 条；双向均 directionEligible 的键各 1 条）+ 1 条复合键（firstBlockRiseFromLaunchPct+firstBlockBuyAmountSharePct，rejected）
- 非因子思路（OTHER-early-01..10）全量留痕：

| ID | kind | verdict | 标题 | 理由摘要 |
|---|---|---|---|---|
| OTHER-early-01 | policy_change | backlog | mm_early_confirm 仓位半额（cardQuota 0.5） | backlog：前轮已提（P-early-2）；属仓位风险管理而非买点质量改进，本轮主攻 5 条原子门控；不单独占本轮 A/B 槽位 |
| OTHER-early-02 | policy_change | rejected | mm_early_confirm 停用评估（active:false） | 不立项：全窗与 4/5 窗为正、右尾 14 大赢家贡献 5.382B（96.5%）；仅近期 23 回合弱样本，停用等于放弃该类型覆盖，优先门控收紧而非停用 |
| OTHER-early-03 | sell_leg_config | rejected | mm_early_confirm 卖出侧快止损 / 60s 时间退出 | rejected：T313 续二十三 同类（做市币/早买快止损、时间退出）已否证且右尾代价大；premiseFailExit 已在确认失败时兜底；不重提 |
| OTHER-early-04 | criterion_change | rejected | mm_early_confirm 触发判据逐子句收紧 | rejected：T427 已证逐子句收紧无稳健亏损口袋（或切右尾/窗间反号）；本轮新基线也不把收紧触发判据作为候选，统一走 policy 显式激活臂 |
| OTHER-early-05 | policy_change | rejected | 早买确认帧补门 confirmGate=true（确认成立时再过统一门层） | rejected：用户裁定 T354 明确关闭，不反悔重提 |
| OTHER-early-06 | policy_change | rejected | 既有激活臂 mm_early_post_peak_liq_high 阈值下移（56.8→≤53） | rejected：下移即把 w1 大赢家 GEORGE(postPeakLiqPct=53.2, +116.76%) 纳入 DROP 丢大赢家；上移属 A2 放宽域。维持 56.8 不动 |
| OTHER-early-07 | criterion_change | rejected | 进一步收紧已落 P-7 6 条原子臂阈值 | rejected：已有 6 臂覆盖后，残余区间继续收紧均误伤大赢家或反而放大量能正票；保持 6 臂不动 |
| OTHER-early-08 | new_factor_code | needs_evidence | 上游新因子：早买前块级买盘集中度/重复钱包率 | needs_evidence：零新 FA 键优先；先 A/B 现有候选臂，机制缺口待确认后再立新因子 |
| OTHER-early-09 | policy_change | needs_evidence | 早买确认前提 timeoutSec 3s→2s | needs_evidence：缺逐 tick 确认时序证据且 3s 已 A/B 正向；本轮不立候选 |
| OTHER-early-10 | policy_change | rejected | 既有门臂放宽/拆门/豁免（A2 误伤子流程） | out_of_scope：由 A2 独立产出与独立 A/B（流程规定同 pointType 收紧与放宽绝不合并） |

> 每条 improvementIdeas 均含 `factorMeaning` / `changeExplanation` / `staticSummary` / `staticEvidence` / `verdict` / `reason` / `nextAction`（完整详见 JSON）。

## 7. 说明、风险与红线

- 【结论】基于 PT288/FP146/SPT6/v175 新五窗基线（w0 12-19~12-21 / w1 12-17~12-19 / w2 12-15~12-17 / w3 12-13~12-15 / w4 12-11~12-13；anchor 2026-12-21T02:00:00Z）重算：mm_early_confirm 全窗 89 回合 41 胜 46.07% / +5.5771B / ROI 31.33%；近期 w0/w1 23 回合 6 胜 26.09% / +0.1628B / ROI 3.54%（w0 12 回合 16.67% / -2.65%；w1 11 回合 36.36% / +10.30%）。右尾依赖重：14 个 >=100% 大赢家合计 +5.3816B（占净额 96.5%）、非 big 75 回合 ROI +1.30%；T2+ 4 回合 0 胜 -16.27%（CBWF/HEARTBEAT/CYBERCAT/财来）。
- 【全因子覆盖】348 键=292 扫描+56 排除（constant_value 38 / observation_only 14 / excluded_key 4）；292 键 factorReview 逐键 1 条（bestLow/bestHigh 双向最优阈值、逐窗、recent、top5/bigWinner、directionEligible、verdict+reason），零静默跳过；improvementIdeas 全量枚举（321 条：candidate/backlog/rejected/needs_evidence 全留痕，含 factorMeaning/changeExplanation；所有 directionEligible 侧与全部 candidates[] 均有对应条目）。
- 【analysis bestLow/bestHigh 口径说明】analysis 的 bestLow/bestHigh 按候选排序分（deltaRoiPt + 2×recentΔ − 5×bigWinner − 100×top5）取最优阈值，会选出「覆盖过半但含大赢家」的宽阈值（如 blockLiquidityCv bestLow=0.642 D45/含4 big、buyVolumeBnbExSybil bestLow=3.007 D61/含5 big、maxBlockRisePct bestLow=20.43 D44/含2 big、launchBigBuyBnb bestLow=2.5644 D60/含5 big）。本轮对 292 键全唯一阈值重扫，按「DROP n>=6、drop.pnl<0、ΔROI>0、bigWinnerDrop=0、top5Drop=0 + 近期 DROP 净额<0 且近期 Δ>0」筛出原子候选，并在 factorReview.chosen 给出候选阈值完整证据。
- 【正式候选 5 条（均原子单因子单阈值显式激活臂、零新 FA 键、仅 mm_early_confirm policy、bigWinnerDrop=0/top5Drop=0）】#1 A1-early-1 mm_early_block_liq_uniform（blockLiquidityCv <= 0.423；DROP 7 回合 28.57% ROI -7.26%/-0.101656B vs KEEP 含 null 82 回合 ROI 34.63%；近期 DROP 4 回合 0% ROI -19.51%/-0.156111B vs 近期 KEEP ROIC 8.39%；近期 ΔROI 4.85pt；逐窗 DROP 负 3/5；缩量 7.9%；置换 p_raw 0.0625）；#2 A1-early-2 mm_early_buy_volume_ex_sybil_thin（buyVolumeBnbExSybil <= 1.9806；DROP 8 回合 0% ROI -15.46%/-0.247421B vs KEEP 含 null 81 回合 ROI 35.95%；近期 DROP 2 回合 0% ROI -16.47%/-0.065878B vs 近期 KEEP ROIC 5.45%；近期 ΔROI 1.91pt；逐窗 DROP 负 4/4；缩量 9%；置换 p_raw 0.0055）；#3 A1-early-3 mm_early_slow_after_first_big_buy（tradesPerSecSinceFirstBigBuy05 <= 1.705；DROP 6 回合 16.67% ROI -5.87%/-0.070444B vs KEEP 含 null 83 回合 ROI 34.02%；近期 DROP 3 回合 0% ROI -12.56%/-0.075389B vs 近期 KEEP ROIC 5.96%；近期 ΔROI 1.84pt；逐窗 DROP 负 3/4；缩量 6.7%；置换 p_raw 0.0975）；#4 A1-early-4 mm_early_first_block_share_high（firstBlockBuyAmountSharePct >= 37.62；DROP 11 回合 45.45% ROI 1.72%/0.037805B vs KEEP 含 null 78 回合 ROI 35.51%；近期 DROP 4 回合 0% ROI -19.56%/-0.156442B vs 近期 KEEP ROIC 8.4%；近期 ΔROI 4.86pt；逐窗 DROP 负 3/5；缩量 12.4%；置换 p_raw 0.0805）；#5 A1-early-5 mm_early_flat_block_rise（maxBlockRisePct <= 10.41；DROP 8 回合 25% ROI -8.23%/-0.131743B vs KEEP 含 null 81 回合 ROI 35.24%；近期 DROP 3 回合 33.33% ROI -8.35%/-0.05012B vs 近期 KEEP ROIC 5.32%；近期 ΔROI 1.78pt；逐窗 DROP 负 4/5；缩量 9%；置换 p_raw 0.0425）。每条均含机制卡（factorMeaning/changeExplanation）/阈值空档与邻阈表/逐窗/近期/T1·T2+/右尾误伤/风险披露。
- 【近期窗口优先与权衡】近窗 w0+w1 23 回合仅 6 胜，近期 17 个亏损票分别被不同候选命中：blockLiquidityCv 低 4 回合（树懒/丸子/羊年style/吉吉羊）、firstBlockBuyAmountSharePct 高 4 回合（NPC/Runequest/JINYANG/SAFU）、tradesPerSecSinceFirstBigBuy05 低 3 回合（皇堡/喜洋洋/橘宝）、maxBlockRisePct 低 2 亏+小牛小赢、buyVolumeBnbExSybil 低 2 回合（好吃/丸子）；多个候选互相只少量交叠（交叠 0~2 回合）。#4 firstBlock 是唯一全窗 DROP 净额为正（+0.038B，w3 误伤 ¥+85.87% 等旧窗正票、w4 Chainwheel +11.54%）但近期 4/4 全亏 -0.156B 的臂——按「近窗核心、旧窗可折损」列候选，但风险已置顶披露。
- 【台账否决与降级】max5sRisePct 低侧（近期 DROP 5/0%/-15.21% 为全表近期最强）按 T317 续四「别再提按 5 秒涨幅拦」+ T427 旧池反号 + caution 列 rejected（不送 A/B）；maxBlockDropPct<=8.02（analysis 榜首 score 32.89）因 bigWinnerDrop=1（GEORGE w1 +116.76%）+ surge 7 列 rejected；athVsFloorPct 较上轮 backlog 降级 rejected（high 侧全窗 DROP +0.289B 为正/Wn2/5/误伤 BIBI 等）；tinyBuySharePct60s（低侧 7.14 含 3 big 大赢家）维持 backlog。
- 【卖侧与引擎机制边界】audit-0237 不含卖出腿字段，不做卖腿归因；T313 续二十三 已否证快止损/时间退出；premiseFailExit 已有；本轮不改卖侧/主包/触发判据/A2 门。
- 【完整性/只读】未改仓库代码/注册表/策略包/台账/DB，未执行 git 写；所有数据来自本地 analysis.json + audit-0237-w0..w4.jsonl.gz 只读；五窗逐窗身份与 analysis.json baseline 逐位一致（n=89/41 胜/5.577147B/17.8 成本；本轮本地重算 584/584 侧 best 统计与 analysis.factorSummaries 逐位相符）。

### 本轮经验/教训（lessons）

- PT288/FP146 新五窗口径只剩 89 回合（G1 early arm postPeakLiqT 56.8 已落定 104→90 再随窗平移 89；w0 12/w1 11/w2 14/w3 36/w4 16），所有上轮数字必须按新基线重算，不得沿用 104 回合口径。
- analysis 的 bestLow/bestHigh 按排序分取最优，会偏好「大覆盖+丢 bigWinner」的宽阈值（blockLiquidityCv 0.642、buyVolumeBnbExSybil 3.007、maxBlockRisePct 20.43、launchBigBuyBnb 2.5644 均如此）；必须用全唯一阈值重扫并强制 bigWinnerDrop=0/top5Drop=0 后取空档阈值，否则会把 4~5 个 big 大赢家当 DROP 送候选。
- 近期最强的因子（max5sRisePct 低侧）可能正是台账已明确否证方向（T317 续四「别再提按 5 秒涨幅拦」）；候选筛选必须台账先行而非数据先行，否则会重提被否方向。
- 右尾依赖型（big 14 回合贡献 96.5% 净额）每次候选都要报最近大赢家距离：本轮 blockLiquidityCv 0.423 距 PQS(0.439) 0.016；buyVolumeBnbExSybil 1.9806 距 猫(1.9887) 0.0081/方方羊(2.000) 0.019；firstBlock 37.62 距 GEORGE(37.58) 0.04；tradesPerSec 1.705 距 喜羊羊(1.749) 0.044；maxBlockRise 10.41 距 AGI(10.89) 0.48。阈值平台窄的（buyVolume 0.0085）须 A/B 观察右尾。
- 窗口 2h 平移+落地一条臂会同时改变基线轮数与逐窗（上轮104→本轮89）；每轮必须从 audit tf 重算全部 292 键（本轮本地重算与 analysis.factorSummaries 584/584 逐位一致，作为口径自检）。
- 「近期 Δ 强但全窗净额为正」的候选（firstBlockBuyAmountSharePct 全窗 DROP +0.038B）不是方向性伪信号，而是近窗/旧窗权衡：按近窗核心原则可送候选但必须把全窗净额正和旧窗误伤票（¥/Chainwheel/牛回）置顶披露，交 skeptic/A/B 裁定。
- 同一机制族（首大买块后时钟：tradesPerSecSinceFirstBigBuy05 / tokenAgeSecSinceFirstBigBuy05 / minMaxBlockSpanSinceFirstBigBuy05）应只挑本轮近期证据最强的一条进候选（tradesPerSec 3/3 近期全亏），其余降 backlog 防共线叠门。
- 只读复核：本地仅小文件读取（analysis.json 13MB 用 node 流解析；audit 五窗 gz 共 ~10MB 解压统计），未跑远程查询/回测，未动代码与 git。

### 红线与下一步

- 只读：本轮未改代码/注册表/策略包/台账/DB、未 git 写；未删除任何实验行；未在本地跑实验/重查询。
- 门控简单原则：5 条候选均为原子单因子单阈值（1 条件）；无多条件 OR 复合臂；多条独立理由不打包。
- 过滤不写进触发腿：全部走 `mm_early_confirm.policy.factorCheckArmActivate` 显式激活臂（零新 FA 键），触发判据/主包 P29/卖侧/其它类型零改动。
- 下一步：Lead 合并 A1 候选 + A2 放宽/拆门候选 → skeptic pre_ab（核右尾/阈值悬崖/共线/机制）→ 五窗引擎 A/B（FROZEN_MODE=all，完整性三条全 0）→ post_ab → 用户裁定落定；所有静态证据仅线索。
