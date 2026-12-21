# mm_early_confirm 详析（Track A1 收紧子流程 · loop-20261221-0635Z）

- 生成时间：2026-12-21T07:03:12.169Z
- 基线：anchor 2026-12-21T06:00:00Z，main 88d1673b，PT289 / FP148 / SPT7 / 主包 trading-standard-v1 v176；五窗 w0 2026-12-19T06:00Z~12-21T06:00Z、w1 12-17~12-19、w2 12-15~12-17、w3 12-13~12-15、w4 12-11~12-13（各 48h）
- 样本：mm_early_confirm 已成交回合 84（每票 1 回合，逐位对账 analysis.json 基线一致），成本 0.2 BNB/回合
- 角色：loop-pointtype-analyst（A1 tighten）；只读分析；不涉及代码/注册表/策略包/台账/库改动

## 一、核心结论

mm_early_confirm（PT289/FP148/SPT7/主包 v176 新五窗基线 anchor 2026-12-21T06:00:00Z）：全窗 84 回合 40 胜 47.62% / +5.8878B / 成本 16.8 / ROI 35.05%；近期 w0+w1 18 回合 6 胜 33.33% / +0.4014B / ROI 11.15%（w0 11 回合 3 胜 27.27% / +0.1657B / ROI 7.53%；w1 7 回合 3 胜 42.86% / +0.2356B / ROI 16.83%）。右尾依赖：14 个大赢家(≥100%) +5.4601B（92.7% 净额）、非 big 70 回合 ROI 3.06%、top5 占 51.5%、T2+ 4 回合 0 胜 -16.27%（T1 80 回合 50%/ROI 37.61%）。损失解剖：近期亏损票买后 1 分钟内即回落（ret60<0 占 9/13 近期亏损回合、近期赢家 6/6 ret60 正），问题在买点缺后续接力，不在卖侧回吐。全因子覆盖 348 键=292 扫描+56 排除，factorReview 292 键全审、excludedFactors 56 条原因全列、improvementIdeas 320 条全量枚举（candidate 4 / backlog 17 / rejected 297 / needs_evidence 2）。按「原子单因子单阈值/近窗 w0 优先/不压缩近窗交易数换 ROI」提出 4 条正式候选（均仅 mm_early_confirm policy 新增 1 条件显式激活臂、零新 FA 键、top5/bigWinnerDrop=0）：#1 mm_early_age_since_first_big_buy_recent（tokenAgeSecSinceFirstBigBuy05<=3.8；DROP 5/0%/-17.73%，4/4 有命中窗负，w0 11→10/ROI 7.53→10.38%，w1 不变，p=0.0097）；#2 mm_early_low_router_flow（tradesRouterPct<=5.5；DROP 4/0%/-18.51%，4/4 窗各 1 全亏，w0 11→10/ROI 7.53→10.92%，w1 不变，p=0.0318）；#3 mm_early_real_buy_volume_thin（buyVolumeBnbExSybil<=1.95；DROP 6/0%/-15.85%，w0 11→10/ROI 7.53→8.95%，w1 不变，p=0.003）；#4 mm_early_slow_after_first_big_buy（tradesPerSecSinceFirstBigBuy05<=1.61；DROP 4/25%/-6.07% 含 1 赢家，w0 11→9/ROI 7.53→13.64%，w1 不变，p=0.1945）。所有候选静态仅 in-sample 线索，须 skeptic pre_ab + 五窗引擎 A/B；已按要求报告 w0/w1 的 n/胜率/ROI 与缩量（w0 −1~−2 回合=−9.1%/−18.2%；无任何候选放量——A1 收紧子流程无法增加交易数，交易次数目标需交 A2 放宽/Case 分析）。既有未激活臂 mm_early_first_block_share_high（前轮 A/B 净额负且 w0 −27.3% 压缩）与 mm_early_micro_bundle_single（前轮 A/B 待裁）不重复提案；backlog 含 minMaxBlockSpanSinceFirstBigBuy05<=4、maxTickGapSec>=7、legPrePostBuyRatioPct>=264.51、top1/top2HolderSupplyPct low、bundleClusterHoldCircPct/maxBlockBuyCircPct>=51.5、tradesRouterPct/crash三键等。

## 二、健康指标（n / 胜率 / ROI 优先）

| 窗口 | n | 胜 | 胜率 | 净额(B) | 成本(B) | ROI | 中位ROI | 均赢ROI | 均亏ROI |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 11 | 3 | 27.27% | 0.1657 | 2.20 | 7.53% | -8.94% | 69.19% | -15.59% |
| w1 | 7 | 3 | 42.86% | 0.2356 | 1.40 | 16.83% | -5.64% | 58.53% | -14.44% |
| w2 | 16 | 5 | 31.25% | 0.1178 | 3.20 | 3.68% | -10.25% | 48.12% | -16.52% |
| w3 | 33 | 24 | 72.73% | 4.4863 | 6.60 | 67.97% | 18.11% | 99.22% | -15.35% |
| w4 | 17 | 5 | 29.41% | 0.8824 | 3.40 | 25.95% | -10.12% | 125.43% | -15.5% |
| **全窗** | **84** | **40** | **47.62%** | **5.8878** | **16.8** | **35.05%** | -2.64% | 90.8% | -15.64% |
| 近期 w0+w1 | 18 | 6 | 33.33% | 0.4014 | 3.6 | 11.15% | -7.67% | 63.86% | -15.21% |

- 右尾依赖：14 个大赢家（ROI≥100%）+5.4601B = 净额 92.7%，占成本仅 2.8；非 big 70 回合胜率 37.14% / ROI +3.06%；top5（Nihao +403% / 喜羊羊 +355% / BWBF +264% / DOGE +259% / 汤圆 +235%）合计 +3.0315B = 51.5%。
- 触发序：T1 80 回合 50.0% / ROI 37.61% / +6.018B；T2+ 4 回合 0/4 胜 / ROI −16.27% / −0.1301B（CBWF w0、HEARTBEAT w2、财来 w4、CYBERCAT w4）。**用户已裁定「多次触发配额不回退」（点位由因子定义）→ 只留档不立项。**
- 样本标注：84 回合非薄样本，但近期仅 18 回合、w0 仅 11 回合 → w0 单回合变动即 ±~1.1pp ROI，候选均须引擎 A/B 定论。

## 三、损失解剖（w0/w1 为什么亏）

w0/w1 亏损票核心特征=买后 1 分钟内即快速回落（ret60<0 占 9/13 近期亏损回合；全窗 44 亏损回合中 ret60<-20 占 20/44、min600<=-40 占 19/44），且近期赢家 6/6 ret60 全部为正(+29%~+117%)；说明近期亏损不是卖侧回吐，而是买点缺后续接力。候选均围绕「事前可见的无接力/假量能/追大单刚落地」设计。

- 失败回合 44 个合计 −1.3765B；ret60<0 占 34/44（77.3%）、ret60<−20 占 20/44、min600≤−40 占 19/44；max600≥100 但最终仍亏 3 回合。
- 近期赢家 6/6 ret60 全部为正（+29%~+117%）；近期亏损 13 回合中 9 回合 ret60<0（例外：CBWF +2.7 → ret300 +14.95 后回落；JINYANG +5.7 → ret300 −42.95；富贵 +12.2 → ret300 −32.2）。
- 结论：近期亏损主因不是卖侧回吐，而是**买点缺后续接力**（买后 ~1 分钟即回落）；因此 A1 收紧方向集中在「事前可见的无接力/假量能/追大单刚落地」。
- 注：本轮 audit 无卖腿/最终离场 leg 字段，卖侧归因留待卖侧/下轮分析；ret60/ret300 等买后观测严禁作为买门/卖门条件。

### 近期（w0+w1）亏损/赢家明细

| 窗口 | 票 | 净额(B) | ROI | ret60 | max600 | min600 |
|---|---|---:|---:|---:|---:|---:|
| w0 | NPC | -0.0108 | -5.4% | -46.5 | 2.263 | -51.277 |
| w0 | CBWF | -0.0179 | -8.9% | 2.675 | 86.646 | -38.707 |
| w0 | 表弟 | -0.0363 | -18.2% | -40.475 | 55.971 | -45.56 |
| w0 | 皇堡 | -0.0435 | -21.7% | -12.509 | 36.984 | -39.623 |
| w0 | JINYANG | -0.0332 | -16.6% | 5.74 | 20.456 | -47.521 |
| w0 | Runequest | -0.0526 | -26.3% | -13.726 | 0 | -48.939 |
| w0 | 小胖 | -0.0419 | -20.9% | -25.353 | 2.057 | -31.053 |
| w0 | 好吃 | -0.0133 | -6.7% | -28.146 | 0.079 | -28.146 |
| w1 | 忧郁蛙 | -0.0270 | -13.5% | -35.911 | 4.732 | -40.068 |
| w1 | 绵绵吉祥 喜气洋洋 | -0.0113 | -5.6% | -5.645 | 35.293 | -17.993 |
| w1 | 富贵 | -0.0174 | -8.7% | 12.214 | 32.768 | -35.319 |
| w1 | SAFU | -0.0599 | -29.9% | -48.257 | 17.004 | -48.257 |

赢家：

| 窗口 | 票 | 净额(B) | ROI | ret60 | max600 |
|---|---|---:|---:|---:|---:|
| w0 | 方方羊 | 0.1412 | 70.6% | 89.293 | 223.436 |
| w0 | BSC | 0.1587 | 79.4% | 117.098 | 199.055 |
| w0 | 中国量化交易员 | 0.1152 | 57.6% | 86.93 | 116.541 |
| w1 | BIBI | 0.0340 | 17% | 85.201 | 112.161 |
| w1 | 小牛 | 0.0419 | 20.9% | 29.452 | 45.677 |
| w1 | GEORGE | 0.2753 | 137.7% | 42.029 | 211.041 |

## 四、全因子扫描覆盖（强制全审）

- 因子键总数 348 = 扫描 292 + 排除 56；thresholdMode=full（每键全唯一阈值/上限 120），masksTested=22522，candidatesTotalBeforeLimit=54（candidatesTruncated=true → 未只看 top25，已回读全部 292 键 factorSummaries 逐键审计）。
- 排除原因分布：{"constant_value":38,"excluded_key":4,"observation_only":14}
- factorReview 判定分布：candidate 4 / no_signal 119 / rejected 169（292 键每键一条，含 bestLow/bestHigh 双向最优阈值/覆盖/eligible/ledger）。
- improvementIdeas 全量枚举：320 条（candidate 4 / backlog 17 / rejected 297 / needs_evidence 2）；145 个 directionEligible 键/方向全部有对应条目，292 扫描键无一静默跳过。
- 统计注意：扫描 options permutations=300、候选级置换 p 仅排序参考；本报告 staticEvidence 另用窗内标签置换 2000~4000 次（保留每窗 n 与逐回合成本、fixed keep mask）复算候选级 p，**仍未做全空间 max-stat 校准**，所有静态证据仅是 in-sample 线索，禁止当预期收益。

### 排除键（56 条，逐条原因见 JSON excludedFactors）

- **本池 84 回合恒常量（uniq=1）**（38）：actTotalBnb90Ex60, actTotalBnb90Ex60Buy, burstStallMs, burstWaveBuyBnb, burstWaveBuyN, burstWaveSellBnb, buyPrice, buyPriceBnb, cheatBlocked, cheatCrewBuyBnb, cheatCrewWallets, cheatStrongbackerLike, cheatUnhealthyGrades, dataCollectionRound, entryBundleBuyClusters, entryPremiseFailed, factorPreBuyBlocked, gmgnEntryChecked, holdDuration, holderFastDrawdownHit, holderTrendHolderCountUp, holderTrendMedianUp, mmShapeBrokenSec, mmShapeBrokenStrictSec, narrativeRetryDue, narrativeRounds, profitPercent, quietSpanMs, quietSurgeBuyBnb, quietSurgeSellBnb, realHoldDuration, rsi14Sec, smartBotCount, sniperHolderShare, trendMedianUp, trendPriceUp, tvl, tweetAuthorType
- **红线前视/占位键（EXCLUDED_KEYS）**（4）：currentPrice, firstPriceBnb, gmgnProfiledBuyerPct, highestPriceTimestamp
- **市场截面观察键（OBSERVATION_ONLY_KEYS，红线不得进门）**（14）：marketActiveBuyers10m, marketActiveSellers10m, marketActiveWallets10m, marketAvgTradeBnb10m, marketBnbPerWallet10m, marketBuyBnb10m, marketDeathRate30m, marketFlowBsRatio10m, marketNewbornCount1h, marketRocketRate30m, marketSellBnb10m, marketTotalBnb10m, marketTradeCount10m, marketYoungMeanRet30m

## 五、正式候选（4 条，全部原子单因子单阈值 / 零新 FA 键 / 仅 mm_early_confirm policy 新增显式激活臂）

| # | 候选 / 臂名 | 条件（fire 帧当场拒） | DROP n/胜率/ROI/净额 | KEEP(fail-open) n/胜率/ROI | ΔROI | 近期 w0+w1 DROP n → KEEP ROI | w0 后 n/胜率/ROI | w1 后 n/胜率/ROI | 逐窗 DROP 净额 w0..w4 | top5/bigW | 置换 p |
|---|---|---|---:|---|---:|---|---|---|---|---|---:|
| 1 | A1-0635-early-1 / `mm_early_age_since_first_big_buy_recent` | `tokenAgeSecSinceFirstBigBuy05 <= 3.8` | 5/0%/-17.73%/-0.1773B | 79/50.63%/38.39% | +3.34pt | 1 → 13.04% (基线 11.15%, Δ1.89pt) | 10/30%/10.38% (-9.1%) | 7/42.86%/16.83% (0%) | w0:1/-0.0419 w1:0/0.0000 w2:1/-0.0073 w3:2/-0.1042 w4:1/-0.0239 | 0/0 | 0.0097 |
| 2 | A1-0635-early-2 / `mm_early_low_router_flow` | `tradesRouterPct <= 5.5` | 4/0%/-18.51%/-0.1481B | 80/50%/37.72% | +2.67pt | 1 → 13.35% (基线 11.15%, Δ2.2pt) | 10/30%/10.92% (-9.1%) | 7/42.86%/16.83% (0%) | w0:1/-0.0526 w1:0/0.0000 w2:1/-0.0433 w3:1/-0.0116 w4:1/-0.0406 | 0/0 | 0.0318 |
| 3 | A1-0635-early-3 / `mm_early_real_buy_volume_thin` | `buyVolumeBnbExSybil <= 1.95` | 6/0%/-15.85%/-0.1902B | 78/51.28%/38.96% | +3.91pt | 1 → 12.2% (基线 11.15%, Δ1.05pt) | 10/30%/8.95% (-9.1%) | 7/42.86%/16.83% (0%) | w0:1/-0.0133 w1:0/0.0000 w2:1/-0.0213 w3:4/-0.1556 w4:0/0.0000 | 0/0 | 0.003 |
| 4 | A1-0635-early-4 / `mm_early_slow_after_first_big_buy` | `tradesPerSecSinceFirstBigBuy05 <= 1.61` | 4/25%/-6.07%/-0.0486B | 80/48.75%/37.1% | +2.05pt | 2 → 15.04% (基线 11.15%, Δ3.89pt) | 9/33.33%/13.64% (-18.2%) | 7/42.86%/16.83% (0%) | w0:2/-0.0798 w1:0/0.0000 w2:1/-0.0050 w3:1/0.0362 w4:0/0.0000 | 0/0 | 0.1945 |

> 说明：「w0/w1 后」= 应用该门后保留回合的 n/胜率/ROI（null 按 fail-open 保留）；「w0 后 n（change%）」即近窗交易次数变化。4 条候选均只删 w0 亏损回合（各 1~2 个），w0 三名赢家（方方羊/BSC/中国量化交易员）全保留；无任何候选放量——A1 收紧子流程无法提升交易总次数，交易次数目标需 A2 放宽/Case 分析承担。

## 六、候选机制卡

### 候选 1：A1-0635-early-1 — mm_early_age_since_first_big_buy_recent

- **条件（原子 1 条件）**：`tokenAgeSecSinceFirstBigBuy05 <= 3.8`（atomic / conditionCount=1）；因子键 `tokenAgeSecSinceFirstBigBuy05`（既有 FA 键，零新键；null fail-open，本池 null 3 回合）
- **因子通俗口径**：tokenAgeSecSinceFirstBigBuy05：代币年龄（秒）减去「首个买入额 ≥0.5 BNB 的区块」首笔时刻 = 第一个大买入块距今秒数；越小=大买单刚落地（0~3.8s），越大=大单已过去较久；无 ≥0.5 BNB 大买入块=null。
- **谁在买 / 为什么亏 / 为什么可事前识别**：早买确认票若在「首个 ≥0.5 BNB 大买入块」刚出现 ≤3.8 秒就触发，等于在大买单刚落地、还没经过 2~3 个块承接确认的瞬间追进；这类买点靠单笔大单撑着，后续没有连续跟单买盘，表现为买后 1 分钟内即回落（近期 w0/w1 亏损票 9/13 ret60<0）。事前可识别：tokenAgeSecSinceFirstBigBuy05 为 FA 已有键（T402 续四首大买入块族），fire 帧由块买入额聚合直接可得，实盘两阶段喂食下同帧可得；无 ≥0.5B 大买入块或数据不足=null（3/84 回合）按 fail-open 放行。
- **改法（拦哪类票/放过哪类票）**：仅 mm_early_confirm 的 policy.factorCheckArmActivate 末位新增一条原子显式激活臂：fire 帧 tokenAgeSecSinceFirstBigBuy05 <= 3.8 即当场拒（拦「大单刚落地就追」的早买票）；>3.8 或 null 的票、其它 pointType 与主包 P29 触发腿全部不动。
- **静态证据（in-sample 线索）**：DROP 5 回合 0% 胜 / ROI -17.73% / 净额 -0.1773B；KEEP（fail-open）79 回合 50.63% / ROI 38.39%（ΔROI +3.34pt）；有命中窗净负 4/4；T1 DROP 5 回合 ROI -17.73% / T2+ DROP n=0；top5 误伤 0 / 大赢家误伤 0；置换 p=0.0097（候选级置换 4000 次（窗内打乱 pnl 标签、保留每窗 n 与逐回合成本；未做全空间 max-stat 校准））。
- **近期窗口（主判据）**：w0+w1 基线 18 回合 33.33% / ROI 11.15%；DROP 1 回合（-0.0419B / ROI -20.93%）→ KEEP 17 回合 35.29% / ROI 13.04%（Δ+1.89pt）。w0：删 1 回合（小胖:-0.0419）→ 10 回合 30% / ROI 10.38%（交易数 -9.1%）；w1：删 0 回合（无）→ 7 回合 42.86% / ROI 16.83%（交易数 0%）。
- **逐窗 DROP**：w0 n=1 pnl=-0.0419 (小胖:-0.042)；w1 n=0 pnl=0.0000 ；w2 n=1 pnl=-0.0073 (幸运小羊:-0.007)；w3 n=2 pnl=-0.1042 (零:-0.076, ENERGY:-0.028)；w4 n=1 pnl=-0.0239 (フォクすけ:-0.024)
- **阈值空档与敏感性**：ENERGY(w3 亏 -0.0281) → **阈值 3.8** → 羊命(w4 亏 -0.0047)。天然空档 3.50→4.05（宽 0.55s）：阈值落 (3.5,4.05) 任意值 DROP 集合完全相同（5 回合全亏）；下一赢家 4.10 SAFELIFE(+78.5%)、咪咪仙人 4.30(+123.8%)、GEORGE 4.35(+137.7%) 均 >4.10，余量 0.30~0.55s。避开前轮 4.25 阈值（会纳入多名赢家）。
- **风险/反证 flags**：thin_sample, recent_thin_sample, multiple_testing, w0_drops_only_1_round, w1_zero_hits, w0_roi_still_below_15, small_w0_trade_contraction_-9.1pct
- **台账/历史核查**：T402 续四定义首大买入块族键；T427 旧池候选 `tokenAgeSecSinceFirstBigBuy05 <= 4.25`（31 回合 5/5 窗负但 4.4 起翻正、边界脆）；前轮 loop-20261221-0237Z PF-early-085 同键 4.25 列 backlog（含正票+紧贴咪咪仙人 4.30/GEORGE 4.35）。本轮 3.8 落在 3.50–4.05 宽空档、DROP 5/5 全亏 4/4 命中窗负，是该同机制线索的稳健阈值版本。（该键 ledger：{"mentions":3,"caution":true}）
- **拟落形式**：仅 `mm_early_confirm.policy.factorCheckArmActivate` 末位追加 `mm_early_age_since_first_big_buy_recent`；FP 新增常量+纯函数 arm + 门码/显式激活臂/类别/门行/导出；PT 仅该 policy 变更并 bump；主包 P29 condition 与触发腿零改动；信号页镜像+模板版本；单测与版本锁同步。
- **A/B 设计**：单变量 gate_arm：对照 = 当前 main 五窗基线（PT289/FP148/SPT7/主包 v176，exp ids 见 baseline）；处理 = 同提交 + 仅新增本臂并入 mm_early_confirm.policy.factorCheckArmActivate 末位（主包/其它类型零改动）；五窗同树/同集合/FROZEN 缓存；主验收 w0 ROI/胜率不降且提升（w0 目标 ROI≥10%）、w0 交易次数不塌缩；护栏：top5/bigWinner 误伤 0、完整性三条全 0、买信号未匹配 0、FIFO 对账。

### 候选 2：A1-0635-early-2 — mm_early_low_router_flow

- **条件（原子 1 条件）**：`tradesRouterPct <= 5.5`（atomic / conditionCount=1）；因子键 `tradesRouterPct`（既有 FA 键，零新键；null fail-open，本池 null 0 回合）
- **因子通俗口径**：tradesRouterPct：全史买入中经聚合路由（GMGN 等 9 个 AGGREGATOR_ROUTER_ADDRS，trader 层）买入 BNB 占总买入 BNB 的百分比；高=大量买单来自公开聚合路由，低（≤5.5%）≈买单几乎全部不经公开路由、来自直连合约钱包（机器人/内部/捆绑）；0=有买入但零路由买盘。
- **谁在买 / 为什么亏 / 为什么可事前识别**：tradesRouterPct ≤5.5% 表示买入盘几乎全部不经公开聚合路由（GMGN 等 9 个 router）——没有公开路由带来的散户跟单买盘，买单来自直连合约的钱包（机器人/内部/同伙）；买后缺少分散散户接力，回落概率高。4 个命中回合分落 w0/w2/w3/w4 四窗各 1 且全亏，与「无散户路由流量=买后无接力」一致。事前可得：tradesRouterPct 为 FA 已有全史累计键（T70），fire 帧实时值、覆盖 84/84。
- **改法（拦哪类票/放过哪类票）**：仅 mm_early_confirm 的 policy.factorCheckArmActivate 末位新增一条原子显式激活臂：fire 帧 tradesRouterPct <= 5.5 当场拒（拦「无公开路由散户流量」的早买票）；>5.5 的票与其它类型照旧；不改触发腿/主包。
- **静态证据（in-sample 线索）**：DROP 4 回合 0% 胜 / ROI -18.51% / 净额 -0.1481B；KEEP（fail-open）80 回合 50% / ROI 37.72%（ΔROI +2.67pt）；有命中窗净负 4/4；T1 DROP 4 回合 ROI -18.51% / T2+ DROP n=0；top5 误伤 0 / 大赢家误伤 0；置换 p=0.0318（候选级置换 4000 次（窗内打乱 pnl 标签、保留每窗 n 与逐回合成本；未做全空间 max-stat 校准））。
- **近期窗口（主判据）**：w0+w1 基线 18 回合 33.33% / ROI 11.15%；DROP 1 回合（-0.0526B / ROI -26.3%）→ KEEP 17 回合 35.29% / ROI 13.35%（Δ+2.2pt）。w0：删 1 回合（Runequest:-0.0526）→ 10 回合 30% / ROI 10.92%（交易数 -9.1%）；w1：删 0 回合（无）→ 7 回合 42.86% / ROI 16.83%（交易数 0%）。
- **逐窗 DROP**：w0 n=1 pnl=-0.0526 (Runequest:-0.053)；w1 n=0 pnl=0.0000 ；w2 n=1 pnl=-0.0433 (CLANK:-0.043)；w3 n=1 pnl=-0.0116 (QC:-0.012)；w4 n=1 pnl=-0.0406 (WAGMI:-0.041)
- **阈值空档与敏感性**：WAGMI(w4 亏 -0.0406) → **阈值 5.5** → GEORGE(w1 赢 +137.7%)。空档 5.12→6.34（宽 1.22%）：阈值落 (5.12,6.34) 任意值 DROP 集合相同（4 回合全亏，分布 w0/w2/w3/w4 各 1）；下一值 6.34=GEORGE 大赢家，距 5.5 余量 0.84。
- **风险/反证 flags**：thin_sample, recent_thin_sample, multiple_testing, single_round_per_window, prior_T251b_router_theme_caution, w0_roi_below_15
- **台账/历史核查**：前轮 loop-20261221-0237Z PF-early-105 同键低侧 5.12 列 backlog（当时 DROP n=5、近期仅 1 回合、Wn3/4，疑与 T251b 路由方向张力；T251b 旧池注记 routerBuyPct<5 仅 3 票）。本轮新 5 窗池中 4 回合全亏且 4/4 命中窗负、perm p≈0.032，仍为薄样本单回合/窗，需 skeptic 复核是否构成新证据。（该键 ledger：{"mentions":15,"caution":false}）
- **拟落形式**：仅 `mm_early_confirm.policy.factorCheckArmActivate` 末位追加 `mm_early_low_router_flow`；FP 新增常量+纯函数 arm + 门码/显式激活臂/类别/门行/导出；PT 仅该 policy 变更并 bump；主包 P29 condition 与触发腿零改动；信号页镜像+模板版本；单测与版本锁同步。
- **A/B 设计**：单变量 gate_arm：对照=当前 main 五窗基线（PT289/FP148/SPT7/v176）；处理=同提交 + 仅新增本臂并入 mm_early_confirm.policy.factorCheckArmActivate 末位；五窗同树/同集合/FROZEN；主验收 w0 ROI/胜率提升（目标 w0 ROI≥10%）、w0 n 不塌缩；护栏 top5/bigWinner 误伤 0、完整性三条全 0、FIFO 对账。

### 候选 3：A1-0635-early-3 — mm_early_real_buy_volume_thin

- **条件（原子 1 条件）**：`buyVolumeBnbExSybil <= 1.95`（atomic / conditionCount=1）；因子键 `buyVolumeBnbExSybil`（既有 FA 键，零新键；null fail-open，本池 null 0 回合）
- **因子通俗口径**：buyVolumeBnbExSybil：全史买入总额扣除 sybil 大簇名单钱包买入后的「真实外部买入 BNB」；低=剔除关联/女巫簇后几乎没有真实外部买盘，盘面量能靠小圈子自买堆出。
- **谁在买 / 为什么亏 / 为什么可事前识别**：buyVolumeBnbExSybil（剔除 sybil 大簇后全史真实外部买入额）≤1.95 BNB = 几乎没有独立外部买家，盘面量能主要靠小圈子/女巫簇自买堆出；买后没有外部接力盘，容易回落。6 个命中回合全亏（0/6 胜，ROI -15.85%），覆盖 w0/w2/w3（w3 集中 4 回合）；事前可得：FA 已有键，全史累计覆盖 84/84。
- **改法（拦哪类票/放过哪类票）**：仅 mm_early_confirm 的 policy.factorCheckArmActivate 末位新增一条原子显式激活臂：fire 帧 buyVolumeBnbExSybil <= 1.95 当场拒（拦「真实外部买盘过薄」的早买票）；>1.95 的票与其它类型照旧；不改触发腿/主包。
- **静态证据（in-sample 线索）**：DROP 6 回合 0% 胜 / ROI -15.85% / 净额 -0.1902B；KEEP（fail-open）78 回合 51.28% / ROI 38.96%（ΔROI +3.91pt）；有命中窗净负 3/3；T1 DROP 6 回合 ROI -15.85% / T2+ DROP n=0；top5 误伤 0 / 大赢家误伤 0；置换 p=0.003（候选级置换 4000 次（窗内打乱 pnl 标签、保留每窗 n 与逐回合成本；未做全空间 max-stat 校准））。
- **近期窗口（主判据）**：w0+w1 基线 18 回合 33.33% / ROI 11.15%；DROP 1 回合（-0.0133B / ROI -6.65%）→ KEEP 17 回合 35.29% / ROI 12.2%（Δ+1.05pt）。w0：删 1 回合（好吃:-0.0133）→ 10 回合 30% / ROI 8.95%（交易数 -9.1%）；w1：删 0 回合（无）→ 7 回合 42.86% / ROI 16.83%（交易数 0%）。
- **逐窗 DROP**：w0 n=1 pnl=-0.0133 (好吃:-0.013)；w1 n=0 pnl=0.0000 ；w2 n=1 pnl=-0.0213 (汤圆:-0.021)；w3 n=4 pnl=-0.1556 (GM:-0.027, 零:-0.076, 羊羔:-0.024, ENERGY:-0.028)；w4 n=0 pnl=0.0000 
- **阈值空档与敏感性**：零(w3 亏 -0.0760) → **阈值 1.95** → 羊命(w4 亏 -0.0047)；再上 1.9849 羊线(亏)、1.9887 猫(w2 赢 +107.7%)、2.0001 方方羊(w0 赢 +70.6%)。阈值 1.95 落在 (1.9313,1.974) 空档中部，DROP 6 全亏；前轮 1.9806 距猫 1.9887 仅 0.0081 悬崖，本轮下调到 1.95 把距猫余量拉到 0.039。1.9806 变体可多拦羊命(-0.0023，w4) 但贴猫悬崖；不建议。
- **风险/反证 flags**：thin_sample, recent_thin_sample, multiple_testing, threshold_cliff_near_cat_1.9887_and_fangfangyang_2.0001, w0_roi_below_10, far_window_concentrated_w3, prior_candidate_not_ab_yet
- **台账/历史核查**：前轮 loop-20261221-0237Z A1-early-2（同键阈值 1.9806）候选后列 backlog 未 A/B（DROP 8? 当时 n=8/0%/-15.46%，近期 2/0% -16.47%，阈值平台仅 0.0085、距猫 0.0081 悬崖）。本轮改为 1.95 落天然空档、DROP 6/0%/-15.85%，继续作为候选提交 A/B。（该键 ledger：{"mentions":4,"caution":false}）
- **拟落形式**：仅 `mm_early_confirm.policy.factorCheckArmActivate` 末位追加 `mm_early_real_buy_volume_thin`；FP 新增常量+纯函数 arm + 门码/显式激活臂/类别/门行/导出；PT 仅该 policy 变更并 bump；主包 P29 condition 与触发腿零改动；信号页镜像+模板版本；单测与版本锁同步。
- **A/B 设计**：单变量 gate_arm：对照=当前 main 五窗基线；处理=同提交+仅新增本臂并入 mm_early_confirm.policy；五窗同树/同集合/FROZEN；主验收 w0/w1 不退化且提升、w0 n 不塌缩；护栏 top5/bigWinner 0、猫/方方羊等大赢家不可触及（阈值距 1.9887）、完整性三条全 0。

### 候选 4：A1-0635-early-4 — mm_early_slow_after_first_big_buy

- **条件（原子 1 条件）**：`tradesPerSecSinceFirstBigBuy05 <= 1.61`（atomic / conditionCount=1）；因子键 `tradesPerSecSinceFirstBigBuy05`（既有 FA 键，零新键；null fail-open，本池 null 3 回合）
- **因子通俗口径**：tradesPerSecSinceFirstBigBuy05：自首个 ≥0.5 BNB 大买入块起到买点的平均每秒成交笔数；低=大单后交易节奏转慢/无人跟单，高=大单后持续有成交跟进；无大买入块=null。
- **谁在买 / 为什么亏 / 为什么可事前识别**：首个 ≥0.5 BNB 大买入块落地后，交易节奏（每秒成交笔数）≤1.61 低于触发判据地板 1.5 附近——大单之后没有形成连续成交节奏，买盘没有跟上；这类早买票靠单笔大单撑着，买后迅速失速（w0 表弟/皇堡两亏损票均在此带）。事前可得：FA 已有键（首大买入块族），fire 帧可得；无大买入块 null（3/84，含 w1 赢家 BIBI）fail-open 保留。
- **改法（拦哪类票/放过哪类票）**：仅 mm_early_confirm 的 policy.factorCheckArmActivate 末位新增一条原子显式激活臂：fire 帧 tradesPerSecSinceFirstBigBuy05 <= 1.61 当场拒（拦「大单后节奏没跟上」的早买票）；>1.61 或 null 的票照旧放行；不改触发腿（与把触发判据 tradesPerSecSinceLaunch 1.5→1.61 的 criterion_change 方案相比：不推迟触发，且 BIBI 在 FirstBigBuy05 键为 null 不会被误伤）。
- **静态证据（in-sample 线索）**：DROP 4 回合 25% 胜 / ROI -6.07% / 净额 -0.0486B；KEEP（fail-open）80 回合 48.75% / ROI 37.1%（ΔROI +2.05pt）；有命中窗净负 2/3；T1 DROP 4 回合 ROI -6.07% / T2+ DROP n=0；top5 误伤 0 / 大赢家误伤 0；置换 p=0.1945（候选级置换 4000 次（窗内打乱 pnl 标签、保留每窗 n 与逐回合成本；未做全空间 max-stat 校准））。
- **近期窗口（主判据）**：w0+w1 基线 18 回合 33.33% / ROI 11.15%；DROP 2 回合（-0.0798B / ROI -19.96%）→ KEEP 16 回合 37.5% / ROI 15.04%（Δ+3.89pt）。w0：删 2 回合（表弟:-0.0363, 皇堡:-0.0435）→ 9 回合 33.33% / ROI 13.64%（交易数 -18.2%）；w1：删 0 回合（无）→ 7 回合 42.86% / ROI 16.83%（交易数 0%）。
- **逐窗 DROP**：w0 n=2 pnl=-0.0798 (表弟:-0.036, 皇堡:-0.043)；w1 n=0 pnl=0.0000 ；w2 n=1 pnl=-0.0050 (橘宝:-0.005)；w3 n=1 pnl=0.0362 (熊走:+0.036)；w4 n=0 pnl=0.0000 
- **阈值空档与敏感性**：表弟(w0 亏 -0.0363) → **阈值 1.61** → 喜洋洋(w2 亏 -0.0269)；再上 1.699 QC(亏)、1.705 财来(亏)、1.718 中国量化(w0 赢 +0.1152)。空档 1.588→1.631（宽 0.043 笔/s）：阈值 1.61 居中，DROP 4（表弟/皇堡/橘宝/熊走）；前轮阈值 1.705 在 1.705→1.718 只有 0.013 间隙且紧贴 w0 赢家中国量化，本轮改为 1.61 以避开悬崖；1.665 变体可多拦喜洋洋(亏)并保持距 1.699 0.034 / 距 1.588 0.077。
- **风险/反证 flags**：thin_sample, recent_thin_sample, multiple_testing, drop_contains_1_winner_xiongzou_w3_+0.0362, threshold_cliff_to_w0_winner_zhongguo_1.718, w0_trade_contraction_-18.2pct, w0_roi_strength_depends_on_2_dropped_losses, prior_candidate_0237Z_not_ab
- **台账/历史核查**：前轮 loop-20261221-0237Z A1-early-3 `mm_early_slow_after_first_big_buy`（阈值 1.705）为正式候选但未进入 A/B（backlog）。本轮新池 1.705 距 w0 赢家中国量化 1.718 仅 0.013，故下调到 1.61（天然空档）；w0/w1 效果与 1.705 相同（w0 11→9、ROI 13.64%；w1 不变）。（该键 ledger：{"mentions":2,"caution":false}）
- **拟落形式**：仅 `mm_early_confirm.policy.factorCheckArmActivate` 末位追加 `mm_early_slow_after_first_big_buy`；FP 新增常量+纯函数 arm + 门码/显式激活臂/类别/门行/导出；PT 仅该 policy 变更并 bump；主包 P29 condition 与触发腿零改动；信号页镜像+模板版本；单测与版本锁同步。
- **A/B 设计**：单变量 gate_arm：对照=当前 main 五窗基线；处理=同提交+仅新增本臂并入 mm_early_confirm.policy；五窗同树/同集合/FROZEN；主验收 w0 ROI/胜率提升且 w0 交易次数缩量受控（预计 w0 11→9=−18.2%）、w1 不变；护栏 top5/bigWinner 0、完整性三条全 0、买信号未匹配 0、FIFO 对账。

## 七、重点否决 / backlog 思路（完整 320 条见 JSON improvementIdeas[]）

| 因子/键 | 方向 | DROP n/胜率/ROI | 近期 dropN/Δ | 判定 | 理由（详见 JSON factorReview / improvementIdeas） |
|---|---|---:|---|---|---|
| athVsFloorPct | low T=91.49 | 14/28.57%/1.02% | 2/3.57 | rejected | 既有激活臂 mm_early_high_ath 已用 athVsFloorPct>=150；高侧 147.57 只是贴既有线边界（DROP n=3 含 1 赢家），非独立机制；T427 已评估该臂阈值敏感/单票驱动，不建议动线。 |
| bundleClusterAmountRatio | high T=10.042198586639914 | 11/9.09%/-6.87% | 3/4.92 | rejected | 用户裁定观察键：FA 注释明确「bundleClusterAmountRatio 观察键不进门——用户裁定等额非捆绑必要条件」；高侧 10.04~12.14 数据虽 11/9.1%/-6.87%（5 窗中 4 负、p≈0.02）但不得进 condition/门臂；前轮 PF-early-088 已同裁，不重提。若用户愿翻案须先改观察键裁定。 |
| bundleClusterHoldCircPct | high T=51.5 | 5/40%/-2.45% | 2/2.77 | backlog | 高侧 >=51.5 命中 5 回合 2 胜 ROI -2.45%（w4 含 Chainwheel +11.5% 正票），与 maxBlockBuyCircPct 完全同集合；前轮 PF-early-123 rejected / PF-early-124 backlog；样本薄与台账口径警戒（T85/T91b），列 backlog。 |
| crashSpeedPctPerSec | low T=-5.103162563749705 | 3/33.33%/-3.25% | 2/2.3 | backlog | 与 drawdownFromHighest/mcapFromPeakPct 同源三键；低侧命中 3 回合 1 胜 ROI -3.25%（CBWF w0、绵绵吉祥 w1 等），w0 ROI 9.2%、样本薄含赢家；列 backlog。 |
| currentVsLaunchPct | low T=87.22 | 14/42.86%/17.5% | 2/2.88 | rejected | 与触发判据 currentVsLaunchPct∈[80,300] 同源边界；收紧上/下界 T385/T427 已证切右尾或改变触发动力学，不立项。 |
| firstBlockBuyAmountSharePct | high T=37.66 | 10/40%/0.8% | 4/8.77 | backlog | 既有未激活臂 mm_early_first_block_share_high（firstBlockBuyAmountSharePct >= 37.62，FP147 定义）；前轮 P-20261221-0237-early-4 已五窗 A/B ab_done（ΔROI +1.34pt 但 ΔPnl −0.030B、移除 11 票含 5 赢家、volume −4.58%，Boss 选 G1+G3 未落 G2 deferred）；本轮 w0  |
| gmgnUserPct | low T=70.35 | 61/40.98%/14.75% | 14/1.38 | rejected | 与 tradesRouterPct 在本池命中同一 4 回合（全亏），但口径为「GMGN 路由买入钱包当前正净持仓占比」（持仓加权），机制不如 tradesRouterPct 直接且依赖持仓演化；已由 A1-0635-early-2 承接，不重复立项。 |
| highestPrice | high T=0.000006155306219337672 | 4/25%/-5.78% | 2/3.31 | rejected | 绝对价格键跨票/跨期尺度不可比（无经济含义）；低侧 0 阈值 DROP 43 回合方向不成立、高侧 4 回合；前轮 PF-early-078 rejected，不立项。 |
| legPrePostBuyRatioPct | high T=264.51 | 9/22.22%/-3.48% | 1/10.77 | backlog | 高侧 >=264.51 命中 9 回合 2 胜 ROI -3.48%（w0/w2/w3/w4 各窗净负，4/4），机制=上涨腿最大块间空档后买盘枯竭；但覆盖仅 71.4%（24 回合 null fail-open，null 组 ROI +48.6% 含 DOGE/汤圆/BWBF/PQS/¥/猫 等大赢家），w0 仅 JINYANG 且 w0 ROI 9.95%，DROP 含 AGI/Rune 赢家；列 backlog。 |
| maxBlockBuyCircPct | low T=0 | 1/0%/-20.93% | 1/1.89 | backlog | 与 bundleClusterHoldCircPct 同集合（5 回合 2 胜 ROI -2.45%，含 w4 正票），高侧样本薄、w0 仅 NPC/JINYANG；前轮 PF-early-124 backlog；低侧 n=1；列 backlog。 |
| maxBlockBuyCircPct | high T=51.5 | 5/40%/-2.45% | 2/2.77 | backlog | 与 bundleClusterHoldCircPct 同集合（5 回合 2 胜 ROI -2.45%，含 w4 正票），高侧样本薄、w0 仅 NPC/JINYANG；前轮 PF-early-124 backlog；低侧 n=1；列 backlog。 |
| maxBlockRisePct | low T=20.43 | 39/38.46%/7.97% | 11/6.63 | rejected | 前轮 early-5 maxBlockRisePct<=10.41 本轮在 w1 误伤小牛(+20.9%)、w0 仅 JINYANG（ROI 7.53→9.95%）、DROP 7 含 2 赢家；较前轮退化，不重提。 |
| maxTickGapSec | high T=8 | 2/0%/-21.34% | 2/4.06 | backlog | 高侧 >=7/8 命中 2 回合（皇堡 9s、小胖 8s）均 w0 亏损 -21.34%，机制=早期 8~9s 整段断流/重启；但 n=2 且 100% 集中单窗 w0（无跨窗证据），前轮 PF-early-079 已列 backlog；待扩窗验证再议。 |
| microBundleBlockStreak | high T=1 | 7/42.86%/-2.36% | 1/1.89 | rejected | 既有未激活臂 mm_early_micro_bundle_single（FP146 定义）；前轮 P-20261221-early-2 已五窗 A/B（ΔROI +0.99pt <1、recent +0.61pt，ab_done 待用户裁定）；本轮方向弱（DROP 7 回合 3 胜 ROI -2.36%），不重复立项。 |
| minMaxBlockSpanSinceFirstBigBuy05 | low T=4 | 4/0%/-6.99% | 2/2.12 | backlog | 低侧 <=4 命中 4 回合全亏（w0 好吃/w1 富贵/w3 包羊我啊/w4 财来，4/4 命中窗负，top5/bigW 0），机制=首个 ≥0.5B 大买入块后价格在 ≤4 块内无趋势展开；但 n=4 薄、候选级置换 p≈0.16、w0 ROI 仅 7.53→8.95%，列 backlog 待扩窗/引擎 A/B 取舍。 |
| riseConcentrationEndPct | high T=59.28 | 54/44.44%/26.19% | 8/21.92 | rejected | T290（2026-12-02 用户裁定）：明确保留为观察键、不落门、不起引擎 A/B；低侧 36.37 与 riseConcentrationPct 同集合（JINYANG/小胖等 4 回合全亏），但受用户裁定约束，不立项。 |
| riseConcentrationPct | low T=53.49 | 11/36.36%/5.36% | 5/18.9 | rejected | T290（2026-12-02 用户裁定）：riseConcentrationEndPct/riseConcentrationPct 保留为观察键、不落门、不起引擎 A/B；覆盖 82.1%（15 null fail-open）且与 mm_pulse_leg(>=98) 同键族，不立项。 |
| top1HolderSupplyPct | low T=2.971453390247787 | 8/25%/-3.35% | 2/3.54 | rejected | T302 续三：纯池内口径四 top 键无稳定判别力（嵌套留一窗 p 0.089~0.61）；本轮低侧 2.9715 阈值距下一值熊走 2.9773 仅 0.006（悬崖）+ DROP 含 2 赢家（AGI +38%、🤘 +21%）；前轮 PF-early-089 已拒，不重提。 |
| top2HolderSupplyPct | low T=5.565948571591045 | 8/25%/-3.74% | 2/3.54 | rejected | T302 续三：纯池内口径四 top 键无稳定判别力；本轮低侧 5.5659 距下一值 🤘 5.5790 仅 0.013 悬崖 + DROP 含 AGI/🤘 两赢家；前轮 PF-early-090 已拒，不重提。 |
| tradesPerSecSinceLaunch | low T=1.6993 | 7/28.57%/-3.8% | 3/3.76 | backlog | 低侧 1.6993 与触发判据 tradesPerSecSinceLaunch>=1.5 同源（收紧属 criterion_change 会推迟触发、改变触发动力学）；本轮<=1.61 变体还会误伤 w1 赢家 BIBI(+17%，其 tradesPerSecSinceFirstBigBuy05 为 null)；改用候选 A1-0635-early-4 门臂规避；T427 已证逐子句收紧无稳健口袋。列 backlog 替代方案。 |
| tradesRouterPct | low T=5.12 | 4/0%/-18.51% | 1/2.2 | candidate | 本轮正式候选 A1-0635-early-2（tradesRouterPct low 5.5）：DROP ≤5.5 命中 tradesRouterPct 的 fire 帧即拒；静态 DROP/KEEP/近期/误伤与置换 p 详见 candidates[] 与 staticEvidence（in-sample 线索，须引擎 A/B）。（高侧 directionEligible 若为真则见 improvementIdeas 中对应 reje |
| tradesRouterPct | high T=79.75 | 4/25%/-3.76% | 0/0 | rejected | 同键另一方向（high侧）不立项：DROP n=4/25%/ROI -3.76%/1.94pt、recentDropN=0；本键正式候选为 low 侧 5.5（A1-0635-early-2）。 |
| tradesPerSecSinceLaunch | - T=- | -/-%/-% | -/null | backlog | 候选 A1-0635-early-4 的门臂（tradesPerSecSinceFirstBigBuy05<=1.61）同效果且不误伤 BIBI、不改变触发时机；criterion_change 需两层同文+主包部署，收益无增量，列 backlog 备选。 |
| maxBlockRisePct | - T=- | 7/28.57%/-5.21% | 2/null | rejected | 本轮 w1 误伤赢家（小牛 +20.9%）、DROP 含 2 赢家，相对前轮退化；机制被 A1-0635-early-1/4（首大买入块族）更直接覆盖。 |
| firstBlockBuyAmountSharePct | - T=- | 9/33.33%/-0.4% | 4/null | backlog | 前轮五窗 A/B 已 ab_done approve_land 但被 Boss 以 tradeoff 未落（deferred）；本轮再提案与用户「禁止压缩近窗交易数换 ROI」冲突且需要重新开启已裁决取舍；列 backlog 待用户明确取舍。 |
| microBundleBlockStreak | - T=- | 7/42.86%/-2.36% | 1/null | rejected | 既有臂已 A/B 待裁 + 本轮方向失效（DROP 含 3 赢家、ROI −2.36%）；不重复。 |
| bundleClusterAmountRatio | - T=- | 11/9.09%/-6.87% | 3/null | rejected | 用户既有裁定（等额非捆绑必要条件）将本键列为观察键不进门；本轮不重提（前轮 PF-early-088 同裁）。 |

### 结构性 / 上游改进思路

- **S-early-sell-1**（sell_leg_config / needs_evidence）：近期亏损票买后 1 分钟内即回落（ret60<0 占 13/18 近期回合、20/44 全窗失败回合 ret60<-20）——卖侧/前提离场逐票审计需求 — 本轮 A1 仅收紧买侧；卖侧/前提离场需要卖信号明细（本轮 audit 无卖腿字段），不足以出候选；历史上做市币快止损（T313 续二十三）/卖门放宽（T412/T417）均已有否证结论，不重提。
- **S-early-sell-2**（sell_leg_config / rejected）：早买持仓快速止损（60 秒内/首次浮亏 -X% 全清）——已否证，不再重提 — 台账 T313 续二十三已否证（做市币买入后 60 秒内浮亏≤−15% 全清等三项不落）；早买确认 3s 前提离场已提供快速失败出口，不重叠新增。
- **S-early-trigger-1**（criterion_change / backlog）：mm_early_confirm 触发判据 tradesPerSecSinceLaunch 下界 1.5→1.61（criterion_change 替代方案） — 候选 A1-0635-early-4 的门臂（tradesPerSecSinceFirstBigBuy05<=1.61）同效果且不误伤 BIBI、不改变触发时机；criterion_change 需两层同文+主包部署，收益无增量，列 backlog 备选。
- **S-early-trigger-2**（criterion_change / rejected）：T2+ 重触发 4 回合全亏（ROI -16.27%）——maxTriggers 回退已被用户裁定禁止 — 用户裁定（多次触发配额不回退）：不因 T2 子集差回退 maxTriggers/triggerCooldown；记录观察，不立项。
- **S-early-policy-1**（policy_change / backlog）：全部候选均以「仅 mm_early_confirm policy 新增显式激活臂」落地（不动主包 P29/触发腿/其它类型） — 候选实现路径的统一约定（非独立行为改动）。
- **S-early-newfactor-1**（new_factor_code / needs_evidence）：新因子构想：首个大买入块后的「次波有效承接买家数 / 次波买额」 — 现有 FA 键已覆盖该语义（tradesPerSecSinceFirstBigBuy05 / buyVolumeBnbExSybil / tradesRouterPct / minMaxBlockSpanSinceFirstBigBuy05），无需新因子；等现有候选 A/B 结果再定缺口。
- **S-early-upstream-1**（gate_arm / backlog）：复核前轮 A1-early-2（buyVolumeBnbExSybil<=1.9806）：本轮下调阈值到 1.95 并继续候选 — 继续作为正式候选（A1-0635-early-3），阈值更稳健。
- **S-early-upstream-2**（gate_arm / backlog）：复核前轮 A1-early-3（tradesPerSecSinceFirstBigBuy05<=1.705）：本轮 1.705 贴 w0 赢家 1.718，改为 1.61 继续候选 — 继续作为正式候选（A1-0635-early-4），阈值改为空档中部 1.61。
- **S-early-upstream-3**（gate_arm / rejected）：复核前轮 A1-early-5（maxBlockRisePct<=10.41）：本轮 w1 误伤小牛(+20.9%)、w0 仅 JINYANG，不重提 — 本轮 w1 误伤赢家（小牛 +20.9%）、DROP 含 2 赢家，相对前轮退化；机制被 A1-0635-early-1/4（首大买入块族）更直接覆盖。
- **S-early-upstream-4**（gate_arm / backlog）：复核前轮 P-20261221-0237-early-4（mm_early_first_block_share_high 已 ab_done deferred）：本轮不重复提案 — 前轮五窗 A/B 已 ab_done approve_land 但被 Boss 以 tradeoff 未落（deferred）；本轮再提案与用户「禁止压缩近窗交易数换 ROI」冲突且需要重新开启已裁决取舍；列 backlog 待用户明确取舍。
- **S-early-upstream-5**（gate_arm / rejected）：复核前轮 P-20261221-early-2（microBundleBlockStreak>=1 已 ab_done pending）：本轮方向失效不重复 — 既有臂已 A/B 待裁 + 本轮方向失效（DROP 含 3 赢家、ROI −2.36%）；不重复。
- **S-early-combo-1**（gate_arm / rejected）：四候选并集上界示意（禁止直接合并落地；仅用于说明逐臂 A/B 必要性与缩量代价） — 并集使 w0 交易数 11→6（−45.5%），明显违反「禁止压缩近窗交易数换 ROI」；且多臂合并不可归因。仅作上界参考，不可落。
- **S-early-upstream-6**（exempt / rejected）：用户裁定复核请求（仅记录，不提案）：bundleClusterAmountRatio 高侧在本池再次出现 11/9%/-6.87%（5 窗 4 负） — 用户既有裁定（等额非捆绑必要条件）将本键列为观察键不进门；本轮不重提（前轮 PF-early-088 同裁）。

## 八、方法学与约束披露

- 候选级置换 p（窗内打乱 pnl 标签、保留每窗 n 与逐回合成本，fixed keep mask；2000~4000 次）仅作排序参考，未做全空间（22522 掩码）max-stat 校准；84 回合/全空间扫描下任何单因子都可能被噪声产生，本轮所有候选标为 **in-sample 线索**，必须 skeptic pre_ab + 五窗引擎 A/B。
- 近窗优先：候选排序与推荐以 w0（最高优先）/w1 为主判据；w2~w4 仅稳健性背景。4 条候选均不伤 top5/bigWinner（top5=0/bigWinner=0）、未触及方方羊/BSC/中国量化/GEORGE 等近期/全窗大赢家。
- 交易次数约束：A1 收紧子流程只能减少交易；本轮候选 w0 交易缩量 −9.1%（删 1 亏损回合）或 −18.2%（删 2 亏损回合），w1 除候选 5/backlog 外均不变；**四候选并集上界**（仅示意，禁止打包）：DROP 17 回合（1 胜，ROI −13.53%）→ w0 11→6（ROI 29.44%、缩量 −45.5%）、w1 7→7（16.83%）——明确违反「禁止压缩近窗交易数换 ROI」，逐臂单独 A/B 才可接受。
- 与 A2 的关系：本文件只含 tighten/add_gate_arm/backlog，不含 relax/remove_gate/exempt；A2（loop-pointtype-injury-analyst）产出独立互不合并。
- 可复用经验（lessons）：
  - w0 只有 11 回合时，收缩型候选必须逐条报 w0/w1 n、缩量% 与具体被删票：本轮 4 条候选分别只删 1~2 个 w0 亏损票（−9.1%/−18.2%），并用「4/4 或 3/3 命中窗净负 + top5/bigWinner 0 + 宽天然空档阈值」做门槛；并集 4 臂虽 w0 ROI 29.4% 但删 5/11 回合（−45.5%），直接违反禁止压缩近窗交易数换 ROI——并集只能当上界，不可打包。
  - 同族首大买入块键 (tokenAgeSecSinceFirstBigBuy05 / tradesPerSecSinceFirstBigBuy05 / minMaxBlockSpanSinceFirstBigBuy05 / 08 锚族) 应选「天然空档中部的干净阈值」而不是扫描最优阈值：阈值 4.25/1.705 都紧贴赢家（咪咪仙人 4.30/GEORGE 4.35、中国量化 1.718），下调到 3.8/1.61 后 DROP 反而全亏或缩量更小、可解释性更强；08 锚族覆盖仅 67.9%（27 null fail-open）直接排除。
  - 「有路由流量」的反方向（tradesRouterPct/ gmgnUserPct 低侧）在早买池 4 回合分落 4 窗全亏（w0 Runequest/w2 CLANK/w3 QC/w4 WAGMI），但每窗只有 1 回合且 1 条 T251b 旧池 caution；此类跨窗一致但每窗 n=1 的候选应明确标 thin/recent_thin_sample 交 skeptic 与 A/B，而不是靠堆窗数夸成强证据。

## 九、输出文件

- 结构化：`strategy-loop-runs/loop-20261221-0635Z/findings/pointtype-mm_early_confirm.json`（292 factorReview / 56 excludedFactors / 320 improvementIdeas / 4 candidates）
- 人读：`strategy-loop-runs/loop-20261221-0635Z/findings/pointtype-mm_early_confirm.md`
