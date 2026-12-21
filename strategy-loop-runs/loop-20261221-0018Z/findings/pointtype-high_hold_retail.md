# high_hold_retail · Track A1 收紧分析（loop-20261221-0018Z）

- 生成：`loop-pointtype-analyst`（A1 收紧子流程）；runId=`loop-20261221-0018Z`；目标 pointType=`high_hold_retail`
- 基线：PT286 / FP144 / SPT6 / 主包 `trading-standard-v1` v175，commit `151f4740`，anchor `2026-12-21T00:00:00Z`（新五窗 w0 12-19~12-21 / w1 12-17~12-19 / w2 12-15~12-17 / w3 12-13~12-15 / w4 12-11~12-13）
- 数据：`analysis.json`（316 扫描键全量）+ `audit/audit-0018-w0..w4.jsonl.gz`（82 个 HHR 成交回合、全 BUY 信号）；补数据 182 只读查询（trades + SELL metadata，FIFO 回合离场腿/持仓）。逐位对账：82 回合 / 46 胜 / `+4.068478B` / 成本 `16.4B` 与 analysis.json 一致。
- 输出：`findings/pointtype-high_hold_retail.json`（完整 factorReview 316 键 / excludedFactors 44 / improvementIdeas 228 / candidates 5）；本文件为摘要报告。

## 0. 结论速览

- 类型健康：全五窗 **82 回合 / 46 胜 / 56.10% / ROI 24.81% / +4.0685B**（成本 16.4B）；近期 **w0/w1 26 回合 / 14 胜 / 53.85% / ROI 6.10% / +0.3171B**（w0 15 回合 1.18%、w1 11 回合 12.81%）。weak 原因仅为 `recent(w0/w1) roiPct 6.10 < 15`；`recentWeak=true`，`thinSample=false`。
- 盈利高度依赖右尾：`graduationSell` 4 回合 +2.5044B（占类型净额 61.6%）、`profitLockExit` 10 回合 +1.3918B（90% 胜）；bigWinner(ROI>=100) 8 回合 +3.5264B；top5 贡献 2.7721B（68.14%）；非 big 74 回合 ROI 仅 +3.66%。近期 w0/w1 无毕业、无 bigWinner。
- 正式候选 **5 条**（均原子单因子单阈值、零新 FA 键、仅 HHR policy 显式激活臂 / 既有臂阈值收紧、缺失 fail-open、不写触发腿）：

| id | 臂/动作 | 条件 | DROP n | DROP ROI | KEEP ROI | ΔROI | 逐窗负 | recent ΔROI | T1 / T2+ | top5/big |
|---|---|---|---:|---:|---:|---:|---:|---:|---|---|
| P-20261221-hhr-1 | high_hold_net_buy_negative（add_gate_arm） | `tradesNetBuyRatioLongWin <= 0` | 12 | -12.23% | 31.16% | +43.39pt | 5/5 | +27.57pt | -12.17% / -12.27% | 0/0 |
| P-20261221-hhr-2 | high_hold_ma60_deep_fall（criterion_tighten） | `priceMa60SlopePct < -9.5` | 11 | -7.05% | 29.74% | +36.79pt | 4/4 | +11.17pt | -9.58% / -4.00% | 0/0 |
| P-20261221-hhr-3 | high_hold_slow_rise_leg（add_gate_arm） | `riseConcentrationPct <= 34.5` | 7 | -12.59% | 28.30% | +40.89pt | 4/4 | +17.97pt | -15.29% / -10.56% | 0/0 |
| P-20261221-hhr-4 | high_hold_block_dump_history（add_gate_arm） | `maxBlockDropPct >= 21.5` | 7 | -6.52% | 27.73% | +34.25pt | 4/5 | +24.18pt | -15.50% / 15.94% | 0/0 |
| P-20261221-hhr-5 | high_hold_recent_holder_inrush（add_gate_arm） | `holderRecent4BlockNetChange >= 4` | 16 | -3.37% | 31.64% | +35.01pt | 4/5 | +16.98pt | 3.17% / -8.45% | 0/0 |

其余高 ΔROI 切片多数因**阈值贴近大赢家（cliff）**、**台账已否证/用户裁定排除**、右尾误伤或近期退化而降级/排除，详见 §5。

## 1. 基线健康与近期亏损诊断

### 1.1 分窗表现（官方 analysis.json）

| 窗口 | 时间 | 回合 | 胜 | 胜率 | 净额(B) | 成本(B) | ROI | 中位 ROI | 均值赢 | 均值亏 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 2026-12-19~2026-12-21 | 15 | 8 | 53.33% | +0.0353B | 3.0 | 1.18% | 0.14% | 17.83% | -17.85% |
| w1 | 2026-12-17~2026-12-19 | 11 | 6 | 54.55% | +0.2818B | 2.2 | 12.81% | 0.30% | 36.74% | -15.92% |
| w2 | 2026-12-15~2026-12-17 | 15 | 7 | 46.67% | +0.6945B | 3.0 | 23.15% | -0.84% | 73.37% | -20.79% |
| w3 | 2026-12-13~2026-12-15 | 21 | 12 | 57.14% | +1.1258B | 4.2 | 26.80% | 8.47% | 62.44% | -20.71% |
| w4 | 2026-12-11~2026-12-13 | 20 | 13 | 65.00% | +1.9311B | 4.0 | 48.28% | 15.02% | 81.08% | -12.64% |
| **近期 w0+w1** | — | 26 | 14 | 53.85% | +0.3171B | 5.2 | 6.10% | 0.22% | 25.93% | -17.04% |
| **全五窗** | — | 82 | 46 | 56.10% | +4.0685B | 16.4 | 24.81% | 2.63% | 58.26% | -17.94% |

- 全五窗整体大盘对照：385 回合 / 47.53% / ROI 24.84% / +19.1232B（HHR 占 82 回合、净额 21.3%）。
- 持仓：中位 243.475s，均值 366.59s；ROI 分桶：[-1000000000,-20) n=17；[-20,-10) n=9；[-10,0) n=10；[0,20) n=22；[20,50) n=10；[50,100) n=6；[100,1000000000) n=8。

### 1.2 离场腿结构（按回合最大卖出 BNB 归因；全窗 / 近期）

| 离场腿 | 全窗 n | 全窗胜率 | 全窗 ROI | 全窗净额 | 近期 n | 近期胜率 | 近期 ROI | 近期净额 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| downtrendStopA（下跌止损A-趋势确认全清） | 33 | 36.36% | -4.62% | -0.3052B | 8 | 25.00% | -6.88% | -0.1101B |
| stallStop（断流止损-无成交超时55s全清（稀疏盘豁免：没热∧没人卖∧人少 → 120s）） | 27 | 62.96% | 6.09% | +0.3288B | 13 | 69.23% | 7.58% | +0.1971B |
| profitLockExit（高点回撤锁利-即刻全清） | 10 | 90.00% | 69.59% | +1.3918B | 1 | 100.00% | 83.32% | +0.1666B |
| downtrendStopF（下跌止损F-短腿快确认全清） | 2 | 100.00% | 31.75% | +0.1270B | 2 | 100.00% | 31.75% | +0.1270B |
| downtrendStopB（下跌止损B-短腿深跌全清） | 3 | 0.00% | -18.97% | -0.1138B | 2 | 0.00% | -15.89% | -0.0635B |
| graduationSell（毕业事件全清） | 4 | 100.00% | 313.05% | +2.5044B | 0 | — | — | — |
| bundlePumpExit（捆绑拉盘-作弊离场全清） | 2 | 100.00% | 50.28% | +0.2011B | 0 | — | — | — |
| hardStopLoss（硬止损-浮亏30%全清(兜底)） | 1 | 0.00% | -32.81% | -0.0656B | 0 | — | — | — |

- 主负：`downtrendStopA` 全窗 33 回合 36.36% / ROI -4.62% / -0.3052B（近期 8 回合 2 胜 -6.88% / -0.1101B）；`downtrendStopB` 3 回合全负 -18.97%（-0.1138B，近期 2 回合全负 -15.89%）。`stallStop` 27 回合 62.96% / +6.09% 为正（近期 13 回合 69.23% / +7.58%）。
- 盈利腿：`graduationSell` 4 回合 100% / ROI +313.05%（+2.5044B）；`profitLockExit` 10 回合 90% / +69.59%（+1.3918B）；`bundlePumpExit` 2 回合 100% / +50.28%（+0.2011B）。

### 1.3 触发序 T1 / T2+ 与近期亏损覆盖

| 分组 | 回合 | 胜 | 胜率 | ROI | 净额(B) | 成本(B) |
|---|---:|---:|---:|---:|---:|---:|
| T1 全窗 | 43 | 24 | 55.81% | 40.64% | +3.4949B | 8.6 |
| T2+ 全窗 | 39 | 22 | 56.41% | 7.35% | +0.5736B | 7.8 |
| T1 近期 | 12 | 5 | 41.67% | 6.30% | +0.1511B | 2.4 |
| T2+ 近期 | 14 | 9 | 64.29% | 5.93% | +0.1660B | 2.8 |

- 近期(w0+w1) 12 个亏损回合合计 -0.4091B：5 候选并集覆盖 8/12；未覆盖 INUTILITY、羊光大道、QFLAP、CLAUDE；逐回合覆盖：嗅嗅→P-20261221-hhr-1+P-20261221-hhr-5；屎壳郎银行→P-20261221-hhr-1+P-20261221-hhr-2+P-20261221-hhr-3+P-20261221-hhr-4；孤独小人→P-20261221-hhr-5；INUTILITY→无；奶里奥→P-20261221-hhr-5；羊羊得亿→P-20261221-hhr-5；羊光大道→无；QFLAP→无；发财羊→P-20261221-hhr-4；Hooke→P-20261221-hhr-4；CLAUDE→无；TSLA1000→P-20261221-hhr-5。
- 近期亏损回合明细（12 个，按亏损额）：嗅嗅（w1 -30.79%，downtrendStopA，ord 2，pnl -0.0616B）；屎壳郎银行（w0 -28.66%，downtrendStopA，ord 1，pnl -0.0573B）；孤独小人（w1 -27.03%，downtrendStopB，ord 1，pnl -0.0541B）；INUTILITY（w0 -25.32%，downtrendStopA，ord 1，pnl -0.0506B）；奶里奥（w0 -25.21%，stallStop，ord 2，pnl -0.0504B）；羊羊得亿（w0 -15.34%，stallStop，ord 3，pnl -0.0307B）；羊光大道（w0 -14.79%，downtrendStopA，ord 2，pnl -0.0296B）；QFLAP（w1 -13.03%，stallStop，ord 1，pnl -0.0261B）；发财羊（w0 -12.48%，stallStop，ord 1，pnl -0.0250B）；Hooke（w1 -4.74%，downtrendStopB，ord 1，pnl -0.0095B）；CLAUDE（w1 -3.99%，downtrendStopA，ord 1，pnl -0.0080B）；TSLA1000（w0 -3.15%，downtrendStopA，ord 2，pnl -0.0063B）。
- 近期回吐观察（audit oc.max600 反事实）：600s 峰值 ≥50% 的回合 25 个（合 +4.6519B）；其中实现 ROI<20% 的 5 个（+0.0550B）：喜羊羊 峰69.89%→实现11.96%(profitLockExit)；吉羊•如意 峰62.97%→实现-12.44%(downtrendStopA)；モエ 峰74.58%→实现17.10%(downtrendStopA)；羊富贵 峰82.86%→实现-3.66%(stallStop)；BabyTeslaSI 峰74.35%→实现14.54%(profitLockExit)。属卖侧/右尾议题，不混入本轮买点门。

### 1.4 赢家保护与集中度

- top5（按 pnl）：ISO13133 +0.7429B / 371.45%（graduationSell，w4）；黑羊 +0.6621B / 331.03%（graduationSell，w3）；CHAINWORKS +0.5522B / 276.12%（graduationSell，w4）；夯 +0.5472B / 273.60%（graduationSell，w2）；QARC +0.2677B / 133.86%（profitLockExit，w4）；合计 +2.7721B / 68.14%。
- bigWinner(ROI>=100) 8 回合：夯 273.60%(+0.5472B)；BCASH 125.55%(+0.2511B)；蝴蝶羊你啊 121.11%(+0.2422B)；黑羊 331.03%(+0.6621B)；滚雪球 130.49%(+0.2610B)；CHAINWORKS 276.12%(+0.5522B)；ISO13133 371.45%(+0.7429B)；QARC 133.86%(+0.2677B)；合计 +3.5264B。
- 非 big 74 回合：胜率 51.35% / ROI 3.66% / +0.5421B。
- 5 条正式候选全部 bigWinnerDrop=0 / top5Drop=0：8 个大赢家（夯 273.6% / BCASH 125.55% / 蝴蝶羊你啊 121.11% / 黑羊 331.03% / 滚雪球 130.49% / CHAINWORKS 276.12% / ISO13133 371.45% / QARC 133.86%）对应关键键极值均在门槛外：tradesNetBuyRatioLongWin 最低 QARC +2.86(>0)；priceMa60SlopePct 最深 BCASH -9.11(>-9.5)；riseConcentrationPct 最小 CHAINWORKS 39.32(>34.5)；maxBlockDropPct 最大 QARC 19.33(<21.5)；holderRecent4BlockNetChange 最大 夯/BCASH/黑羊 3(<4)。

## 2. 全因子覆盖审计

| 项 | 值 |
|---|---|
| totalFactorKeys | 360 |
| scannedKeyCount | 316 |
| excludedKeyCount | 44（constant_value 26 / excluded_key 4 / observation_only 14） |
| 阈值模式 | full（每键最多 120 阈值；29856 掩码） |
| eligibleKeysCount（analysis） | 248 |
| directionEligible 侧 | 213（低 76 / 高 137；覆盖 181 键） |
| candidatesTotalBeforeLimit / candidatesReturned | 447 / 25（candidatesTruncated=true；已用 factorSummaries 覆盖截断外全部键） |
| factorReview | 316 键逐键 verdict：candidate 5 / backlog 37 / rejected 139 / no_signal 135（0 静默跳过） |
| improvementIdeas | 228 条：candidate 5 / backlog 41 / rejected 182（factor_filter 215 + 非因子结构 13） |

**excludedFactors 逐类（44 键）**：
- `constant_value`（26）：`anchorTickIsBuy`、`buyPrice`、`buyPriceBnb`、`cheatBlocked`、`cheatStrongbackerLike`、`cheatUnhealthyGrades`、`dataCollectionRound`、`entryBundleBuyClusters`、`entryPremiseFailed`、`factorPreBuyBlocked`、`fallLegSec`、`gmgnEntryChecked`、`holdDuration`、`holderFastDrawdownHit`、`holderTrendConsecutiveDecreases`、`holderTrendDataPoints`、`holderTrendDataPointsExSniper`、`narrativeRetryDue`、`narrativeRounds`、`profitPercent`、`realHoldDuration`、`smartBotCount`、`sniperHolderShare`、`trendDataPoints`、`tvl`、`tweetAuthorType`
- `observation_only`（14）：`marketActiveBuyers10m`、`marketActiveSellers10m`、`marketActiveWallets10m`、`marketAvgTradeBnb10m`、`marketBnbPerWallet10m`、`marketBuyBnb10m`、`marketDeathRate30m`、`marketFlowBsRatio10m`、`marketNewbornCount1h`、`marketRocketRate30m`、`marketSellBnb10m`、`marketTotalBnb10m`、`marketTradeCount10m`、`marketYoungMeanRet30m`
- `excluded_key`（4）：`currentPrice`、`firstPriceBnb`、`gmgnProfiledBuyerPct`、`highestPriceTimestamp`

**factorReview 判定逻辑**：对每个扫描键双方向 bestLow/bestHigh 全部留档（含覆盖率、null 数、DROP/KEEP、逐窗、近期、T1/T2+、top5/bigWinner、阈值悬崖距离、置换 p（若 analysis topN 有））；无方向过 directionEligible → `no_signal`；存在硬伤（bigWinnerDrop≥1 / top5Drop≥1 / 近期退化 / DROP 净额非负 / 覆盖<30% / DROP n<4 / 台账已否证 / 贴大赢家 cliff）→ `rejected`；其余可解释方向 → `backlog` 或正式 `candidate`。

## 3. 正式候选（5 条）

### P-20261221-hhr-1 · 高点站住新增显式激活臂 high_hold_net_buy_negative（最近100笔主趋势净买比 <= 0 拒）

- **track/subflow/direction**：`existing_pointtype_improvement` / `tighten` / `add_gate_arm`；**type**：`gate_arm`；**source**：`factor_filter`；**targetType**：`high_hold_retail`；factor：`tradesNetBuyRatioLongWin`（low）
- **条件**：`tradesNetBuyRatioLongWin <= 0（键缺席/null/非有限数 fail-open 不命中）`；**阈值**：`0`（0（自然符号线；扫描最优 -0.97 与 0 选中同一 DROP 集合 12 回合——区间 (-0.97, 2.86) 无样本；2.86 为大赢家 QARC））
- **条件形状**：`atomic`，conditionCount=1，independentClauseCount=1；零新 FA 键；仅 high_hold_retail 激活；不写触发腿/不改主包。
- **因子含义**：tradesNetBuyRatioLongWin = 最近 100 笔主趋势成交里 (Σ买BNB − Σ卖BNB) ÷ Σ买BNB × 100（T88 尾窗，来自 FA 活动事件环；环空=null→fail-open；尾窗全卖=-100 有证据零值）。<=0 表示卖额已≥买额（净卖压压倒买盘），正值表示净买入仍占优；值只反映实时资金净流，不依赖未来信息。
- **机制**：高点站住（high_hold_retail）的核心前提是「拉升后长时间站住高位、散户/名单钱包持续承接」。买点前最近 100 笔主趋势成交里卖额已经 ≥ 买额（净买比 <= 0），说明这段高位横住其实是被派发：早盘低位获利盘/做市方在高位持续卖出，而买盘只是被近 5 秒翻正（chg5Pct>=0）或 anchorTickIsBuy==1 吸引来的零散接盘。买点后没有足够净买接力，12 个 DROP 回合里 8 个被 downtrendStopA、1 个 downtrendStopF、3 个 stallStop 截断，无毕业/大右尾（bigWinnerDrop=0/top5Drop=0）。谁在卖=低位筹码持有者/做市方；谁在买=被短时反抽吸引的追高散户；为什么可事前识别=fire 帧 FA 活动事件环即可算 100 笔尾窗净买比，零新 FA 键；与 HHR 现行 14 条激活臂无同键重叠（tradesNetBuyRatioLongWin 在其它类型/历史门臂中曾以 <=50 宽阈值使用〔mm_heavy_sell_pressure 旧口径〕；HHR 未引用，本臂 <=0 是「净卖压」独立窄档）。
- **改法解释**：在 factor-pre-buy-check.js 新增 ACTIVATION_ONLY 显式激活臂 high_hold_net_buy_negative（tradesNetBuyRatioLongWin 为有限数且 <= 0 时 hit）；point-type-router.js 的 high_hold_retail.policy.factorCheckArmActivate 末位追加该码；experiment_signals.js 镜像类别（dumping）。仅 high_hold_retail 激活、触发帧当场拒；键缺失/null/非有限数 fail-open；零新 FA 键、不改主包触发腿与类型判据。拦掉「高位已被净卖出派发、靠短时反抽触发的买点」，放过净买入仍占优而站住的票。
- **改动文件**：`src/market-analysis/factor-pre-buy-check.js`、`src/market-analysis/point-type-router.js`、`src/web/static/js/experiment_signals.js`；**实现注记**：仅新增原子显式激活臂 + HHR policy 末位追加；trigger 腿/主包/其余类型零改动；category=dumping；单测覆盖真值表/恰线0/缺键 fail-open/门行三元组。

| 指标 | 全窗 DROP | 全窗 KEEP | KEEP 相对基线 |
|---|---:|---:|---:|
| 回合数 | 12 | 70 | 基准 82 回合 |
| 胜率 | 33.33% | 60.00% | — |
| ROI | -12.23% | 31.16% | Δ+43.39pt（基准 24.81%） |
| 净额 BNB | -0.2936B | +4.3621B | 基准 +4.0685B |
| 中位 ROI | -14.71% | 5.97% | — |
| 均值赢 / 均值亏 | 6.75% / -21.72% | 63.17% / -16.86% | — |
| 覆盖 / null | 100% / 0 回合 | — | fail-open |

**逐窗 DROP**：

| 窗口 | DROP n | 胜率 | DROP ROI | DROP 净额(B) | 该窗基线 ROI |
|---|---:|---:|---:|---:|---:|
| w0 | 2 | 50.00% | -12.04% | -0.0482B | 2.46% |
| w1 | 1 | 0.00% | -30.79% | -0.0616B | 27.41% |
| w2 | 1 | 0.00% | -22.65% | -0.0453B | 17.51% |
| w3 | 5 | 60.00% | -6.73% | -0.0673B | 40.11% |
| w4 | 3 | 0.00% | -11.87% | -0.0712B | 23.53% |

**近期 w0/w1**：baseline n=26 / 6.10% / +0.3171B；DROP n=3 / 胜率 33.33% / ROI -18.29% / -0.1097B；KEEP n=23 / 胜率 56.52% / ROI 9.28% / +0.4268B；ΔROI **+27.57pt**；近期逐窗：w0 n=2 ROI -12.04%；w1 n=1 ROI -30.79%。

**T1 / T2+ 分列**：T1 DROP n=5 胜率 20.00% ROI -12.17% -0.1217B / T2+ DROP n=7 胜率 42.86% ROI -12.27% -0.1718B；T1 KEEP ROI 47.59% / T2+ KEEP ROI 11.65%。

**右尾/置换/缩量**：top5Drop=0，bigWinnerDrop=0；置换 p=0.001（自有候选级标签置换 1000 次（按 audit 82 回合 tf 补算；全族 max-stat 未校准）；analysis.json 仅 top10 候选有 p，本掩码不在其列）；缩量 14.6%（12/82 回合，契约注：DROP 组净额 -0.2936B）；投影后类型（KEEP）ROI 31.16% / 胜率 60.00% / +4.3621B。

**风险披露**：
- DROP 12 回合中仍有 4 个正收益小赢（红太狼 +4.58%、似狼不是羊 +3.38%、熊走 +8.73%、Desk +10.29%），合计 +0.0540B；缩量 14.6% 带走少量正收益。
- 近期 DROP 仅 3 回合（1 胜 2 负，ROI -18.29%），薄样本；recent ΔROI +27.57pt 由 3 回合构成，极端值敏感。
- 阈值 0 是自然符号线；但 -0.97 的 Desk 与 +2.86 的 QARC 间隔 3.83pt 是唯一保护带，若未来样本在 0~2 间出现正收益票需重看阈值。
- in-sample 线索；候选级置换 p=0.001 未做全族 max-stat 校正，仍须全局五窗引擎 A/B 与完整性三条全 0 验证。

**tradeThesis**：盈利来源=高点站住的利润来自慢热延续/毕业右尾；净买比仍为正说明买盘愿意持续接住高位筹码。；对手方=卖方=低位获利盘/做市方在高位持续净卖；买方=被 chg5Pct>=0 短时反抽吸引的零散散户。；为何亏=净买比 <=0 的 12 回合 ROI -12.23%，平均每回合 -0.0245B，主要是买后无净买接力，被 downtrendStopA/stallStop 止损截断。；为何可事前识别=FA 活动事件环最后 100 笔买卖 BNB 在 fire 帧已可得，不依赖 sender 解析与未来信息。；失效边界=若市场整体进入强普涨或该票突然出现外部利好注入新买盘，DROP 组可能翻转；以五窗 A/B overall/recent/逐窗/大赢家误伤为准。

### P-20261221-hhr-2 · 收紧既有显式激活臂 high_hold_ma60_deep_fall：priceMa60SlopePct 阈值 -15 → -9.5（买前1分钟均价跌超9.5%即拒）

- **track/subflow/direction**：`existing_pointtype_improvement` / `tighten` / `criterion_tighten`；**type**：`criterion_change`；**source**：`factor_filter`；**targetType**：`high_hold_retail`；factor：`priceMa60SlopePct`（low）
- **条件**：`priceMa60SlopePct < -9.5（键缺席/null/非有限数 fail-open 不命中；收紧既有 high_hold_ma60_deep_fall 的 HIGH_HOLD_MA60_DEEP_FALL_PCT 常量 -15 → -9.5）`；**阈值**：`-9.5`（-9.5（数值空档 (-9.67, -9.11) 内；保留 BCASH -9.11/+125.55% 大赢家，纳入 -9.67 屎壳郎银行/-9.96/-9.98/-10.27 等 11 回合；扫描最优 -2.97 会纳入 BCASH 且 T1 转正，不采用））
- **条件形状**：`atomic`，conditionCount=1，independentClauseCount=1；零新 FA 键；仅 high_hold_retail 激活；不写触发腿/不改主包。
- **因子含义**：priceMa60SlopePct = (近 60s 可靠成交价均值 ÷ 前 60s 均值 − 1)×100（FA _priceMaSlopeOf，两位小数）；未满 120s / 缺可靠价=null→fail-open。负值=买点前 1 分钟均笔价仍在走弱、较前一分钟下跌；值越小跌幅越深。
- **机制**：高点站住要求买点是在高位站稳后的回踩承接，而不是下跌途中反抽。既有 high_hold_ma60_deep_fall（<-15）在 PT286 新五窗 82 回合里 0 命中（最深仅 -14.6），说明原阈值离实际分布过远、机制休眠。收紧到 -9.5 后，正确覆盖「买前 1 分钟均价已经跌超 9.5%、仅靠近 5 秒 chg5Pct>=0 反弹触发」的接刀票：11 个 DROP 回合 ROI -7.05%（-0.155B），4/4 有 drop 窗口净负，T1 -9.58% / T2 -4.00% 双层负，bigWinnerDrop=0/top5Drop=0（大赢家 BCASH -9.11 刚好在门外）。谁在卖=高位获利盘在 1 分钟尺度持续派发；谁在买=看到 5 秒反弹的追高散户；为什么可事前识别=FA fire 因子表已有 priceMa60SlopePct，零新 FA 键；沿用既有已 A/B 批准臂与同一机制语义（下跌途中反抽），只收紧阈值。
- **改法解释**：只改 factor-pre-buy-check.js 中 HIGH_HOLD_MA60_DEEP_FALL_PCT 常量 -15 → -9.5（armHighHoldMa60DeepFall 仍为 priceMa60SlopePct < 常量；键缺席/null/非有限数 fail-open），同步注释/门行文案与单测；point-type-router.js HHR policy 激活清单不变（该臂已激活）；其他类型/主包/触发腿零改动。拦掉「1 分钟均价跌超 9.5% 后的短时反抽」，放过均线站稳或仅小幅回踩的高位站住票。
- **改动文件**：`src/market-analysis/factor-pre-buy-check.js`；**实现注记**：criterion_tighten：既有已激活臂阈值常量 -15→-9.5；不改 policy 激活清单、不新增臂码、不改主包；需更新臂注释/门行 label 文案与相关单测阈值断言。

| 指标 | 全窗 DROP | 全窗 KEEP | KEEP 相对基线 |
|---|---:|---:|---:|
| 回合数 | 11 | 71 | 基准 82 回合 |
| 胜率 | 45.45% | 57.75% | — |
| ROI | -7.05% | 29.74% | Δ+36.79pt（基准 24.81%） |
| 净额 BNB | -0.1550B | +4.2235B | 基准 +4.0685B |
| 中位 ROI | -3.74% | 4.28% | — |
| 均值赢 / 均值亏 | 6.57% / -18.39% | 64.56% / -17.85% | — |
| 覆盖 / null | 100% / 0 回合 | — | fail-open |

**逐窗 DROP**：

| 窗口 | DROP n | 胜率 | DROP ROI | DROP 净额(B) | 该窗基线 ROI |
|---|---:|---:|---:|---:|---:|
| w0 | 3 | 66.67% | -3.78% | -0.0227B | 2.46% |
| w2 | 2 | 0.00% | -23.80% | -0.0952B | 17.51% |
| w3 | 3 | 66.67% | -3.82% | -0.0230B | 40.11% |
| w4 | 3 | 33.33% | -2.36% | -0.0141B | 23.53% |

**近期 w0/w1**：baseline n=26 / 6.10% / +0.3171B；DROP n=3 / 胜率 66.67% / ROI -3.78% / -0.0227B；KEEP n=23 / 胜率 52.17% / ROI 7.39% / +0.3398B；ΔROI **+11.17pt**；近期逐窗：w0 n=3 ROI -3.78%。

**T1 / T2+ 分列**：T1 DROP n=6 胜率 33.33% ROI -9.58% -0.1150B / T2+ DROP n=5 胜率 60.00% ROI -4.00% -0.0400B；T1 KEEP ROI 48.78% / T2+ KEEP ROI 9.02%。

**右尾/置换/缩量**：top5Drop=0，bigWinnerDrop=0；置换 p=0.001（自有候选级标签置换 1000 次（按 audit 82 回合 tf 补算；全族 max-stat 未校准）；analysis.json 仅 top10 候选有 p，本掩码不在其列）；缩量 13.4%（11/82 回合，契约注：DROP 组净额 -0.1550B）；投影后类型（KEEP）ROI 29.74% / 胜率 57.75% / +4.2235B。

**风险披露**：
- 阈值 -9.5 距离大赢家 BCASH(-9.11, ROI +125.55%, +0.251B) 仅约 4.1% 相对距离；若把阈值抬到 -9.11 或更高会纳入 BCASH 并使 DROP ROI 转正（+4.00%）。
- 近期 DROP 仅 3 回合（2 胜 1 负，ROI -3.78%），样本薄且胜率不低；recent 证据弱于全窗。
- DROP 内 5 胜收益较小（红太狼 +4.58%、似狼 +3.38%、Desk +10.29%、Declaude +12.73%、屎壳郎病毒 +1.88%），本质是低质量小赢；缩量 11/82=13.4%。
- 阈值 -10 附近仍负（-5.69%）但 recent 翻正（+8.65%，含 2 小赢），说明近期样本对阈值敏感；A/B 须重点看 w0/w1 与 BCASH 是否被正确保留。

**tradeThesis**：盈利来源=慢热票在 1 分钟均价走平/上升时的回踩才是有效站住信号，延续/毕业右尾概率更高。；对手方=卖方=1 分钟尺度持续减仓的早期获利盘；买方=被 5 秒反弹诱导的接刀盘。；为何亏=DROP 11 回合 ROI -7.05%，买点处在下跌途中反抽，买后继续探底被 downtrendStopA/stallStop/profitLock 截断。；为何可事前识别=priceMa60SlopePct 由 FA 可靠价序列在 fire 帧直接计算，既有臂已激活，只调阈值。；失效边界=若短期市场深跌后集体V反，收紧阈值会错过反抽起点；以五窗 A/B 的 w0/w1 单窗回落与缩量审计为准。

### P-20261221-hhr-3 · 高点站住新增显式激活臂 high_hold_slow_rise_leg（上涨腿最大10s桶涨幅占比 <= 34.5 拒）

- **track/subflow/direction**：`existing_pointtype_improvement` / `tighten` / `add_gate_arm`；**type**：`gate_arm`；**source**：`factor_filter`；**targetType**：`high_hold_retail`；factor：`riseConcentrationPct`（low）
- **条件**：`riseConcentrationPct <= 34.5（键缺席/null/非有限数 fail-open 不命中）`；**阈值**：`34.5`（34.5（数值空档 33.52~36.19 内任取同集合；取 34.5 远离两端；扫描最优 33.52 选中同一 7 回合 DROP））
- **条件形状**：`atomic`，conditionCount=1，independentClauseCount=1；零新 FA 键；仅 high_hold_retail 激活；不写触发腿/不改主包。
- **因子含义**：riseConcentrationPct = 当前上涨腿内最大 10 秒桶涨幅 ÷ 全腿涨幅 × 100（FA _trendCognitionFactors ③，腿无涨幅/无腿=null→fail-open）。高值=涨幅集中在单个 10s 桶（一波集中买盘把价格顶上去）；低值=涨幅分散在多个 10s 桶（慢慢磨上去，单波买盘力度弱）。
- **机制**：高点站住要求的是有真实集中买盘顶上去后、高位横住换手的票。riseConcentrationPct <= 34.5 表示整条上涨腿（≥7%）是在多个 10 秒桶里慢慢磨上去的，没有一波集中的增量买盘把价格顶穿筹码区；这类高位横住往往只是薄量挂单/零星买盘撑出来的，买点后缺乏承接，7 个 DROP 回合里 1 胜 6 负、ROI -12.59%（-0.176B），T1 -15.29% / T2+ -10.56%，bigWinnerDrop=0/top5Drop=0；大赢家全部 riseConcentrationPct>=39.32。谁在卖=在慢磨上涨中不断减持的早期筹码；谁在买=看到缓涨曲线的跟风散户；为什么可事前识别=FA 因子表已有 riseConcentrationPct（fire 帧上涨腿结构），零新 FA 键；HHR 未引用此键（普通做市币 mm_pulse_leg 用的是高侧 >=98，方向不同、不冲突）。
- **改法解释**：在 factor-pre-buy-check.js 新增 ACTIVATION_ONLY 显式激活臂 high_hold_slow_rise_leg（riseConcentrationPct 为有限数且 <= 34.5 时 hit）；point-type-router.js 的 high_hold_retail.policy.factorCheckArmActivate 末位追加该码；experiment_signals.js 镜像类别（entry，点位形态·上涨腿无单波集中买盘）。仅 high_hold_retail 激活、触发帧当场拒；键缺失/null/非有限数 fail-open；零新 FA 键、不改主包触发腿与类型判据。拦掉「慢磨分散上涨后撑住高位」的票，放过有集中 10s 买盘拉起的站住票。
- **改动文件**：`src/market-analysis/factor-pre-buy-check.js`、`src/market-analysis/point-type-router.js`、`src/web/static/js/experiment_signals.js`；**实现注记**：仅新增原子显式激活臂 + HHR policy 末位追加；category=entry；trigger 腿/主包/其余类型零改动；单测覆盖阈值空档等价/恰线 34.5/缺键 fail-open/门行三元组。

| 指标 | 全窗 DROP | 全窗 KEEP | KEEP 相对基线 |
|---|---:|---:|---:|
| 回合数 | 7 | 75 | 基准 82 回合 |
| 胜率 | 14.29% | 60.00% | — |
| ROI | -12.59% | 28.30% | Δ+40.89pt（基准 24.81%） |
| 净额 BNB | -0.1762B | +4.2447B | 基准 +4.0685B |
| 中位 ROI | -14.76% | 4.28% | — |
| 均值赢 / 均值亏 | 7.67% / -15.96% | 59.39% / -18.33% | — |
| 覆盖 / null | 100% / 0 回合 | — | fail-open |

**逐窗 DROP**：

| 窗口 | DROP n | 胜率 | DROP ROI | DROP 净额(B) | 该窗基线 ROI |
|---|---:|---:|---:|---:|---:|
| w0 | 2 | 50.00% | -10.49% | -0.0420B | 2.46% |
| w2 | 1 | 0.00% | -17.16% | -0.0343B | 17.51% |
| w3 | 2 | 0.00% | -8.61% | -0.0345B | 40.11% |
| w4 | 2 | 0.00% | -16.37% | -0.0655B | 23.53% |

**近期 w0/w1**：baseline n=26 / 6.10% / +0.3171B；DROP n=2 / 胜率 50.00% / ROI -10.49% / -0.0420B；KEEP n=24 / 胜率 54.17% / ROI 7.48% / +0.3591B；ΔROI **+17.97pt**；近期逐窗：w0 n=2 ROI -10.49%。

**T1 / T2+ 分列**：T1 DROP n=3 胜率 0.00% ROI -15.29% -0.0918B / T2+ DROP n=4 胜率 25.00% ROI -10.56% -0.0845B；T1 KEEP ROI 44.83% / T2+ KEEP ROI 9.40%。

**右尾/置换/缩量**：top5Drop=0，bigWinnerDrop=0；置换 p=0.001（自有候选级标签置换 1000 次（按 audit 82 回合 tf 补算；全族 max-stat 未校准）；analysis.json 仅 top10 候选有 p，本掩码不在其列）；缩量 8.5%（7/82 回合，契约注：DROP 组净额 -0.1762B）；投影后类型（KEEP）ROI 28.30% / 胜率 60.00% / +4.2447B。

**风险披露**：
- 薄样本：DROP 仅 7 回合（1 胜 6 负）；近期 DROP 仅 2 回合（who -29.08%、羊富贵 -3.66%，合计 -10.49%），证据弱于大样本候选。
- 机制略反直觉（低集中度=慢磨上涨）；需 skeptic 审机制可解释性；同键在普通做市币 mm_pulse_leg 用高侧 >=98，跨类型方向不同但需在注释说明。
- 阈值 34.5 上方 36.19 的未央央 ROI +48.82%（+0.098B，非大赢家/非 top5），阈值抬到 36.19 会使 DROP ROI 收窄至 -4.91% 且 recent 翻正（+9.28%）；必须守住空档低侧。
- in-sample 线索；候选级置换 p=0.001 未做全族 max-stat 校正；须五窗 A/B 与完整性三条全 0。

**tradeThesis**：盈利来源=集中买盘顶上去的高位站住票，筹码被快速锁仓，容易延续/毕业。；对手方=卖方=慢磨上涨中持续小单派发的早期筹码；买方=追逐缓涨行情的零散跟风盘。；为何亏=慢磨上涨缺单波增量买盘，买在横住高位后继续无量回落：exit 以 downtrendStopA（6/7）为主。；为何可事前识别=riseConcentrationPct 由 ticks 上涨腿在 fire 帧直接计算，零新键。；失效边界=慢磨但基本面强/市场普涨的票会被错杀（未央央在门外）；以 A/B 放行带 ROI 与近期窗口验证。

### P-20261221-hhr-4 · 高点站住新增显式激活臂 high_hold_block_dump_history（全史单块最大跌幅 >= 21.5 拒）

- **track/subflow/direction**：`existing_pointtype_improvement` / `tighten` / `add_gate_arm`；**type**：`gate_arm`；**source**：`factor_filter`；**targetType**：`high_hold_retail`；factor：`maxBlockDropPct`（high）
- **条件**：`maxBlockDropPct >= 21.5（键缺席/null/非有限数 fail-open 不命中）`；**阈值**：`21.5`（21.5（数值空档 21.208~21.631 内；与扫描最优 21.6309 同 DROP 集合 7 回合；大赢家最大 19.33 QARC 在门槛下 10%））
- **条件形状**：`atomic`，conditionCount=1，independentClauseCount=1；零新 FA 键；仅 high_hold_retail 激活；不写触发腿/不改主包。
- **因子含义**：maxBlockDropPct = 全史单块最大跌幅 %（相邻可靠价块收盘对或块内可靠价最大跌幅，FA 全史锁存；null=无跌幅证据；0=无下跌有证据零值）。高值=该币历史上出现过某个区块内急砸 ≥21.5%（曾有大户/庄家一次性砸盘离场），低值=历史上从未发生单块暴力砸盘。
- **机制**：高点站住买点买的是「高位横住、没有大卖家砸盘」的票。全史曾出现单块 >=21.5% 的急砸（maxBlockDropPct 高）说明盘里曾有大额筹码在单块内集中出货/砸盘并成功砸穿价格；现在虽在更高价横住，但同一筹码结构（大户/机器人的单块出货能力）仍在，高位再被砸一次的概率高，且承接盘无力吸收。7 个 DROP 回合里 6 负 1 胜（唯一正收益「4」+49.04% 且 T2；净 -0.091B / ROI -6.52%），近期 3 回合全负（-15.29%），T1 -15.50%，bigWinnerDrop=0/top5Drop=0（8 个大赢家 maxBlockDropPct 最高 19.33）。谁在卖=曾单块砸盘的大户/庄家；谁在买=看到横住形态的散户；为什么可事前识别=maxBlockDropPct 为 FA 全史锁存键，fire 帧直接可取，零新 FA 键；HHR 现有 14 条激活臂均未引用 maxBlockDropPct。
- **改法解释**：在 factor-pre-buy-check.js 新增 ACTIVATION_ONLY 显式激活臂 high_hold_block_dump_history（maxBlockDropPct 为有限数且 >= 21.5 时 hit）；point-type-router.js 的 high_hold_retail.policy.factorCheckArmActivate 末位追加该码；experiment_signals.js 镜像类别（entry，点位形态·历史单块暴力砸盘）。仅 high_hold_retail 激活、触发帧当场拒；键缺失/null/非有限数 fail-open；零新 FA 键、不改主包触发腿与类型判据。拦掉「历史有大户单块砸盘前科」的高位票，放过历史走势平滑的站住票。
- **改动文件**：`src/market-analysis/factor-pre-buy-check.js`、`src/market-analysis/point-type-router.js`、`src/web/static/js/experiment_signals.js`；**实现注记**：仅新增原子显式激活臂 + HHR policy 末位追加；category=entry；trigger 腿/主包/其余类型零改动；单测覆盖空档等价/恰线 21.5/缺键 fail-open/门行三元组。

| 指标 | 全窗 DROP | 全窗 KEEP | KEEP 相对基线 |
|---|---:|---:|---:|
| 回合数 | 7 | 75 | 基准 82 回合 |
| 胜率 | 14.29% | 60.00% | — |
| ROI | -6.52% | 27.73% | Δ+34.25pt（基准 24.81%） |
| 净额 BNB | -0.0912B | +4.1597B | 基准 +4.0685B |
| 中位 ROI | -12.48% | 4.28% | — |
| 均值赢 / 均值亏 | 49.04% / -15.78% | 58.47% / -18.37% | — |
| 覆盖 / null | 100% / 0 回合 | — | fail-open |

**逐窗 DROP**：

| 窗口 | DROP n | 胜率 | DROP ROI | DROP 净额(B) | 该窗基线 ROI |
|---|---:|---:|---:|---:|---:|
| w0 | 2 | 0.00% | -20.57% | -0.0823B | 2.46% |
| w1 | 1 | 0.00% | -4.74% | -0.0095B | 27.41% |
| w2 | 1 | 0.00% | -17.16% | -0.0343B | 17.51% |
| w3 | 2 | 0.00% | -15.81% | -0.0632B | 40.11% |
| w4 | 1 | 100.00% | 49.04% | +0.0981B | 23.53% |

**近期 w0/w1**：baseline n=26 / 6.10% / +0.3171B；DROP n=3 / 胜率 0.00% / ROI -15.29% / -0.0918B；KEEP n=23 / 胜率 60.87% / ROI 8.89% / +0.4089B；ΔROI **+24.18pt**；近期逐窗：w0 n=2 ROI -20.57%；w1 n=1 ROI -4.74%。

**T1 / T2+ 分列**：T1 DROP n=5 胜率 0.00% ROI -15.50% -0.1550B / T2+ DROP n=2 胜率 50.00% ROI 15.94% +0.0638B；T1 KEEP ROI 48.02% / T2+ KEEP ROI 6.89%。

**右尾/置换/缩量**：top5Drop=0，bigWinnerDrop=0；置换 p=0.001（自有候选级标签置换 1000 次（按 audit 82 回合 tf 补算；全族 max-stat 未校准）；analysis.json 仅 top10 候选有 p，本掩码不在其列）；缩量 8.5%（7/82 回合，契约注：DROP 组净额 -0.0912B）；投影后类型（KEEP）ROI 27.73% / 胜率 60.00% / +4.1597B。

**风险披露**：
- 薄样本：DROP 仅 7 回合；T2+ 仅 2 回合且合 ROI +15.94%（其中「4」+49.04% / +0.098B 是正收益，抵消部分亏损）；近期 3 回合全负但仅 3 回合。
- 阈值 21.5 下方 21.12 的病毒2027 ROI +40.35%（+0.081B）与 21.208 富贵羊 +19.76%（+0.040B）紧邻；阈值降到 21.12 会使 DROP ROI 翻正（+1.61%）；空档保护带约 1.8%。
- 阈值 25.37 以上又转正（含「4」+49%），阈值不可抬；只能守 21.2~21.6 区间。
- 缩量 7/82=8.5%；in-sample 线索，候选级置换 p=0.001 未做全族 max-stat 校正；须五窗 A/B 与完整性三条全 0。

**tradeThesis**：盈利来源=从未出现单块暴力砸盘的票，筹码结构更稳，高位站住后延续/毕业右尾更可靠。；对手方=卖方=曾在单块集中砸盘的大户/庄家（有前科，仍可能再次集中出货）；买方=高位站住的散户承接盘。；为何亏=有砸盘前科的票在高位被再次集中派发：6 负回合中 downtrendStopA 3 个、stallStop/profitLockExit/downtrendStopB 各 1 个，平均 ROI -6.52%。；为何可事前识别=maxBlockDropPct 是全史锁存 FA 键，fire 帧毫秒级读取。；失效边界=单块跌幅可能由正常洗盘造成，误伤健康票；「4」是反例，需 A/B 看放行带整体与近期。

### P-20261221-hhr-5 · 高点站住新增显式激活臂 high_hold_recent_holder_inrush（最近4个有成交块持币人数净增 >= 4 拒）

- **track/subflow/direction**：`existing_pointtype_improvement` / `tighten` / `add_gate_arm`；**type**：`gate_arm`；**source**：`factor_filter`；**targetType**：`high_hold_retail`；factor：`holderRecent4BlockNetChange`（high）
- **条件**：`holderRecent4BlockNetChange >= 4（键缺席/null/非有限数 fail-open 不命中）`；**阈值**：`4`（4（整数离散阈值；8 个大赢家最大为 3，门槛上方立即进入 DROP；>=5 仅 11 回合且混合正收益，4 是最佳也唯一稳定线））
- **条件形状**：`atomic`，conditionCount=1，independentClauseCount=1；零新 FA 键；仅 high_hold_retail 激活；不写触发腿/不改主包。
- **因子含义**：holderRecent4BlockNetChange = 最近 4 个有成交块的持币者数净变化 = 最新块持有者数 − 4 块前持有者数（FA _holderHistorySnapshots 块级快照；不足 5 个块点=null→fail-open；整数档）。高值=买点前最后 4 个交易块里净新增 ≥4 个持币钱包（新散户/跟风盘短时涌入）；低/负值=持币人数稳定或净减少。
- **机制**：高点站住的健康形态是早已换手完成、持币人数在 4 个块里基本稳定。holderRecent4BlockNetChange >= 4 表示就在买点前 4 个有成交块内突然新增 ≥4 个持币钱包（相对 HHR tokenAgeSec>=180 的慢热节奏是异常急促的涌入）：典型是高位最后一批散户 FOMO 抢筹、早期持有者借机派发筹码给新进者；这批新持币者成本高、筹码分散，买点后一有回撤即集中止损，缺乏承接。16 个 DROP 回合 31.25% 胜 / ROI -3.37%（-0.108B），近期 8 回合 3 胜 ROI -5.66%（-0.091B），T2+ 9 回合 -8.45%，bigWinnerDrop=0/top5Drop=0（大赢家最大净变化仅 3）。谁在卖=借最后涌入派发的早期低位筹码；谁在买=高位追进的最后一批散户；为什么可事前识别=FA 块级持币者快照在 fire 帧可读，零新 FA 键；HHR 现有 14 条激活臂未引用该键（mm_early_confirm 的 mm_holder_recent4_no_growth 用低侧 <=0，方向不同且仅早买激活）。
- **改法解释**：在 factor-pre-buy-check.js 新增 ACTIVATION_ONLY 显式激活臂 high_hold_recent_holder_inrush（holderRecent4BlockNetChange 为有限数且 >= 4 时 hit）；point-type-router.js 的 high_hold_retail.policy.factorCheckArmActivate 末位追加该码；experiment_signals.js 镜像类别（participation，参与结构·最近4块持币者突增）。仅 high_hold_retail 激活、触发帧当场拒；键缺失/null/非有限数 fail-open；零新 FA 键、不改主包触发腿与类型判据。拦掉「高位最后几块散户突然涌入接盘」的票，放过持币结构稳定换手完成的高位站住票。
- **改动文件**：`src/market-analysis/factor-pre-buy-check.js`、`src/market-analysis/point-type-router.js`、`src/web/static/js/experiment_signals.js`；**实现注记**：仅新增原子显式激活臂 + HHR policy 末位追加；category=participation；trigger 腿/主包/其余类型零改动；单测覆盖离散阈值 4/缺键 fail-open/门行三元组。

| 指标 | 全窗 DROP | 全窗 KEEP | KEEP 相对基线 |
|---|---:|---:|---:|
| 回合数 | 16 | 66 | 基准 82 回合 |
| 胜率 | 31.25% | 62.12% | — |
| ROI | -3.37% | 31.64% | Δ+35.01pt（基准 24.81%） |
| 净额 BNB | -0.1077B | +4.1762B | 基准 +4.0685B |
| 中位 ROI | -4.47% | 6.04% | — |
| 均值赢 / 均值亏 | 22.25% / -15.01% | 62.65% / -19.23% | — |
| 覆盖 / null | 100% / 0 回合 | — | fail-open |

**逐窗 DROP**：

| 窗口 | DROP n | 胜率 | DROP ROI | DROP 净额(B) | 该窗基线 ROI |
|---|---:|---:|---:|---:|---:|
| w0 | 5 | 40.00% | -6.29% | -0.0629B | 2.46% |
| w1 | 3 | 33.33% | -4.61% | -0.0277B | 27.41% |
| w2 | 2 | 0.00% | -12.89% | -0.0516B | 17.51% |
| w3 | 2 | 50.00% | -0.24% | -0.0010B | 40.11% |
| w4 | 4 | 25.00% | 4.42% | +0.0354B | 23.53% |

**近期 w0/w1**：baseline n=26 / 6.10% / +0.3171B；DROP n=8 / 胜率 37.50% / ROI -5.66% / -0.0906B；KEEP n=18 / 胜率 61.11% / ROI 11.32% / +0.4077B；ΔROI **+16.98pt**；近期逐窗：w0 n=5 ROI -6.29%；w1 n=3 ROI -4.61%。

**T1 / T2+ 分列**：T1 DROP n=7 胜率 28.57% ROI 3.17% +0.0444B / T2+ DROP n=9 胜率 33.33% ROI -8.45% -0.1521B；T1 KEEP ROI 47.92% / T2+ KEEP ROI 12.09%。

**右尾/置换/缩量**：top5Drop=0，bigWinnerDrop=0；置换 p=0.001（自有候选级标签置换 1000 次（按 audit 82 回合 tf 补算；全族 max-stat 未校准）；analysis.json 仅 top10 候选有 p，本掩码不在其列）；缩量 19.5%（16/82 回合，契约注：DROP 组净额 -0.1077B）；投影后类型（KEEP）ROI 31.64% / 胜率 62.12% / +4.1762B。

**风险披露**：
- T1 DROP 7 回合 ROI +3.17%（AGI +43.99%、🧲 +43.03% 两胜拖正）；效应主要在 T2+（9 回合 -8.45%）；T1/T2 分层不完全一致。
- 阈值平台脆弱：>=5 的 11 回合合 ROI +2.83%（正），即负效应集中在「恰好=4」的 5 回合（全负：奶里奥/TSLA1000/羊羊得亿/DARKBNB/ISO 同名票）；离散整数线上有样本波动风险。
- 近期 8 回合中含 3 个正收益（红太狼/羊/AGI）但合计仍 -5.66%；w4 窗口 DROP ROI +4.42% 为正（4/5 窗负）。
- 缩量 16/82=19.5%（五候选中最大）；in-sample 线索，候选级置换 p=0.001 未做全族 max-stat 校正；须五窗 A/B 与完整性三条全 0。

**tradeThesis**：盈利来源=早已完成换手、近 4 块持币人数稳定或缓慢增长的高位票，筹码锁定好，延续/毕业概率高。；对手方=卖方=借最后一批新散户涌入派发的早期获利盘；买方=最后冲进高位接盘的弱势散户。；为何亏=新涌入的持币者成本高且分散，买后无新增接力即被 downtrendStopA/stallStop 止损失败；T2+ 更明显（-8.45%）。；为何可事前识别=块级 holder 快照是 FA 既有全史状态，fire 帧直接可得，零新键。；失效边界=新股迅速扩散也可能是真实共识升温的赢家（AGI/🧲 为反例）；以 A/B 整体与 T1/T2 分层决定去留。

## 4. 候选联合静态投影（仅预测，禁合并为单提案）

- 5 候选并集：DROP **37 回合 / 胜率 29.73% / ROI -6.60% / -0.4885B**（成本 7.4B）；KEEP **45 回合 / 胜率 77.78% / ROI 50.63% / +4.5569B**；近期 KEEP 14 回合 / 71.43% / ROI 16.93% / +0.4740B；top5/big 误伤 0/0。
- 各臂独立 A/B，不合并；同 pointType 收紧臂与 A2 放宽/拆门臂绝不合并（Lead/A2 边界）。

## 5. Backlog 与 Rejected 重点

### 5.1 Backlog（可解释方向但本轮未入正式候选）

共 37 条（factor_filter）；按 analysis score 序摘录关键项：

| 因子 | 方向 | 阈值 | DROP n | DROP ROI | KEEP ROI | ΔROI | 近期 Δ | 逐窗负 | top5/big | caveats/理由 |
|---|---|---:|---:|---:|---:|---:|---:|---|---|---|
| `launchPostFirstSecondMaxWalletBuyBnb` | high | 0.9581 | 4 | -11.63% | 26.68% | +1.87 | +1.39 | 3/3 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -11.63%（-0.093071B） vs KEEP 26.68%，Δ+1.87pt，近期 Δ1.39pt，逐窗负 3/3，top5=0/big=0；caveats: 中等偏薄 n=4（<6）；近期 DROP n=1（<2） |
| `surgeStartSec` | low | 5.4 | 4 | -12.07% | 26.70% | +1.89 | +0.86 | 2/3 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -12.07%（-0.096547B） vs KEEP 26.7%，Δ+1.89pt，近期 Δ0.86pt，逐窗负 2/3，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/3；中等偏薄 n=4（<6） |
| `sybilClusterHolderCircPct` | high | 18.7 | 12 | -0.61% | 29.17% | +4.36 | +3.63 | 4/5 | 0/0 | 可考虑但本轮未入选：DROP n=12 ROI -0.61%（-0.014691B） vs KEEP 29.17%，Δ+4.36pt，近期 Δ3.63pt，逐窗负 4/5，top5=0/big=0；caveats: 无（位次优先） |
| `uniqueTraderCount` | low | 11 | 7 | -4.69% | 27.56% | +2.75 | +1.18 | 5/5 | 0/0 | 可考虑但本轮未入选：DROP n=7 ROI -4.69%（-0.065618B） vs KEEP 27.56%，Δ+2.75pt，近期 Δ1.18pt，逐窗负 5/5，top5=0/big=0；caveats: 无（位次优先） |
| `bundle2WalletBnbSharePct` | low | 22.26 | 4 | -10.18% | 26.60% | +1.79 | +2.65 | 1/2 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -10.18%（-0.081479B） vs KEEP 26.6%，Δ+1.79pt，近期 Δ2.65pt，逐窗负 1/2，top5=0/big=0；caveats: 逐窗 DROP 负仅 1/2；中等偏薄 n=4（<6） |
| `buyWallets` | low | 38 | 12 | -3.15% | 29.60% | +4.79 | +2.94 | 3/5 | 0/0 | 可考虑但本轮未入选：DROP n=12 ROI -3.15%（-0.075651B） vs KEEP 29.6%，Δ+4.79pt，近期 Δ2.94pt，逐窗负 3/5，top5=0/big=0；caveats: 无（位次优先） |
| `gmgnRouterBuySharePct` | low | 29.82 | 4 | -2.60% | 27.03% | +2.22 | +2.43 | 2/3 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -2.6%（-0.020797B） vs KEEP 27.03%，Δ+2.22pt，近期 Δ2.43pt，逐窗负 2/3，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/3；中等偏薄 n=4（<6）；近期 DROP n=1（<2）；null 组 ROI |
| `gmgnUserPct` | low | 14.87 | 6 | -6.49% | 27.28% | +2.47 | +3.32 | 3/4 | 0/0 | 可考虑但本轮未入选：DROP n=6 ROI -6.49%（-0.077906B） vs KEEP 27.28%，Δ+2.47pt，近期 Δ3.32pt，逐窗负 3/4，top5=0/big=0；caveats: 无（位次优先） |
| `riseLegTailJumpSharePct` | high | 83.39 | 12 | -5.64% | 30.03% | +5.22 | +1.66 | 4/5 | 0/0 | 可考虑但本轮未入选：DROP n=12 ROI -5.64%（-0.135386B） vs KEEP 30.03%，Δ+5.22pt，近期 Δ1.66pt，逐窗负 4/5，top5=0/big=0；caveats: 无（位次优先） |
| `tradesPerSecSinceFirstBigBuy05` | high | 1.38 | 4 | -30.51% | 28.39% | +3.58 | +2.48 | 3/3 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -30.51%（-0.244078B） vs KEEP 28.39%，Δ+3.58pt，近期 Δ2.48pt，逐窗负 3/3，top5=0/big=0；caveats: 中等偏薄 n=4（<6）；null 组 ROI +18.66%（fail-open 会保留正收益） |
| `swingDirSwitchN` | low | 2 | 6 | -0.96% | 26.84% | +2.03 | +1.13 | 2/4 | 0/0 | 可考虑但本轮未入选：DROP n=6 ROI -0.96%（-0.011506B） vs KEEP 26.84%，Δ+2.03pt，近期 Δ1.13pt，逐窗负 2/4，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/4 |
| `famousHoldSharePct` | high | 6.04 | 8 | -5.55% | 28.09% | +3.28 | +2.1 | 3/5 | 0/0 | 可考虑但本轮未入选：DROP n=8 ROI -5.55%（-0.088778B） vs KEEP 28.09%，Δ+3.28pt，近期 Δ2.1pt，逐窗负 3/5，top5=0/big=0；caveats: 无（位次优先） |
| `buyAmountCoreRatio` | high | 48.48 | 6 | -7.36% | 27.35% | +2.54 | +2.7 | 2/4 | 0/0 | 可考虑但本轮未入选：DROP n=6 ROI -7.36%（-0.088314B） vs KEEP 27.35%，Δ+2.54pt，近期 Δ2.7pt，逐窗负 2/4，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/4 |
| `chg10Pct` | low | -1.28 | 8 | -3.20% | 27.84% | +3.03 | +2.26 | 2/4 | 0/0 | 可考虑但本轮未入选：DROP n=8 ROI -3.2%（-0.051198B） vs KEEP 27.84%，Δ+3.03pt，近期 Δ2.26pt，逐窗负 2/4，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/4 |
| `chg60Pct` | low | 1 | 5 | -7.85% | 26.93% | +2.12 | +1.72 | 3/5 | 0/0 | 可考虑但本轮未入选：DROP n=5 ROI -7.85%（-0.078465B） vs KEEP 26.93%，Δ+2.12pt，近期 Δ1.72pt，逐窗负 3/5，top5=0/big=0；caveats: 中等偏薄 n=5（<6） |
| `firstBlockRiseFromLaunchPct` | high | 55.86 | 6 | -1.89% | 26.92% | +2.11 | +2.43 | 3/4 | 0/0 | 可考虑但本轮未入选：DROP n=6 ROI -1.89%（-0.022631B） vs KEEP 26.92%，Δ+2.11pt，近期 Δ2.43pt，逐窗负 3/4，top5=0/big=0；caveats: 无（位次优先） |
| `actTotalBnb30s` | low | 0.14804287903562438 | 10 | -5.20% | 28.98% | +4.17 | +1.13 | 3/5 | 0/0 | 可考虑但本轮未入选：DROP n=10 ROI -5.2%（-0.103925B） vs KEEP 28.98%，Δ+4.17pt，近期 Δ1.13pt，逐窗负 3/5，top5=0/big=0；caveats: 无（位次优先） |
| `burstWaveSellBnb` | high | 2.775831331383102 | 8 | -7.55% | 28.31% | +3.5 | +1.7 | 2/3 | 0/0 | 可考虑但本轮未入选：DROP n=8 ROI -7.55%（-0.120721B） vs KEEP 28.31%，Δ+3.5pt，近期 Δ1.7pt，逐窗负 2/3，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/3 |
| `legPrePostBuyRatioPct` | high | 998.56 | 7 | -3.91% | 28.79% | +3.98 | +0.95 | 3/3 | 0/0 | 可考虑但本轮未入选：DROP n=7 ROI -3.91%（-0.054676B） vs KEEP 28.79%，Δ+3.98pt，近期 Δ0.95pt，逐窗负 3/3，top5=0/big=0；caveats: null 组 ROI +14.87%（fail-open 会保留正收益） |
| `riseConcentrationEndPct` | low | 32.17 | 5 | -13.91% | 27.32% | +2.51 | +1.39 | 4/4 | 0/0 | 可考虑但本轮未入选：DROP n=5 ROI -13.91%（-0.139124B） vs KEEP 27.32%，Δ+2.51pt，近期 Δ1.39pt，逐窗负 4/4，top5=0/big=0；caveats: 中等偏薄 n=5（<6）；近期 DROP n=1（<2） |
| `actTradersPerBnb` | high | 26.53 | 4 | -10.05% | 27.62% | +2.81 | +0.06 | 2/3 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -10.05%（-0.080413B） vs KEEP 27.62%，Δ+2.81pt，近期 Δ0.06pt，逐窗负 2/3，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/3；中等偏薄 n=4（<6）；近期 DROP n=1（<2）；null 组 R |
| `trendRecentDownCount` | high | 3 | 5 | -10.53% | 27.10% | +2.29 | +1.59 | 3/4 | 0/0 | 可考虑但本轮未入选：DROP n=5 ROI -10.53%（-0.105299B） vs KEEP 27.1%，Δ+2.29pt，近期 Δ1.59pt，逐窗负 3/4，top5=0/big=0；caveats: 中等偏薄 n=5（<6） |
| `trendRecentDownRatio` | high | 0.75 | 5 | -10.53% | 27.10% | +2.29 | +1.59 | 3/4 | 0/0 | 可考虑但本轮未入选：DROP n=5 ROI -10.53%（-0.105299B） vs KEEP 27.1%，Δ+2.29pt，近期 Δ1.59pt，逐窗负 3/4，top5=0/big=0；caveats: 中等偏薄 n=5（<6） |
| `maxBlockBuyWallets` | high | 11 | 5 | -13.86% | 27.32% | +2.51 | +1.39 | 3/3 | 0/0 | 可考虑但本轮未入选：DROP n=5 ROI -13.86%（-0.138567B） vs KEEP 27.32%，Δ+2.51pt，近期 Δ1.39pt，逐窗负 3/3，top5=0/big=0；caveats: 中等偏薄 n=5（<6）；近期 DROP n=1（<2） |
| `actTotalBnb60Ex15Buy` | high | 1.6897738000000004 | 4 | -7.06% | 26.44% | +1.63 | +1.83 | 2/3 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -7.06%（-0.056514B） vs KEEP 26.44%，Δ+1.63pt，近期 Δ1.83pt，逐窗负 2/3，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/3；中等偏薄 n=4（<6） |
| `actTotalBnb60s` | high | 3.8396833028957045 | 4 | -7.06% | 26.44% | +1.63 | +1.83 | 2/3 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -7.06%（-0.056514B） vs KEEP 26.44%，Δ+1.63pt，近期 Δ1.83pt，逐窗负 2/3，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/3；中等偏薄 n=4（<6） |
| `counterpartyOverlapRate` | low | 0.21621621621621623 | 6 | -5.99% | 27.24% | +2.43 | +1.14 | 3/4 | 0/0 | 可考虑但本轮未入选：DROP n=6 ROI -5.99%（-0.071872B） vs KEEP 27.24%，Δ+2.43pt，近期 Δ1.14pt，逐窗负 3/4，top5=0/big=0；caveats: 无（位次优先） |
| `actSellers` | high | 4 | 7 | -4.18% | 27.51% | +2.7 | +1.22 | 2/4 | 0/0 | 可考虑但本轮未入选：DROP n=7 ROI -4.18%（-0.058484B） vs KEEP 27.51%，Δ+2.7pt，近期 Δ1.22pt，逐窗负 2/4，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/4 |
| `famousCopyWalletSupplyPct` | high | 1.7646576661884992 | 9 | -1.14% | 28.01% | +3.2 | +0.76 | 2/4 | 0/0 | 可考虑但本轮未入选：DROP n=9 ROI -1.14%（-0.020498B） vs KEEP 28.01%，Δ+3.2pt，近期 Δ0.76pt，逐窗负 2/4，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/4；近期 DROP n=1（<2） |
| `tradedBlkWin30s` | low | 1 | 5 | -8.38% | 26.96% | +2.15 | +1.04 | 2/3 | 0/0 | 可考虑但本轮未入选：DROP n=5 ROI -8.38%（-0.083786B） vs KEEP 26.96%，Δ+2.15pt，近期 Δ1.04pt，逐窗负 2/3，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/3；中等偏薄 n=5（<6） |
| `washWalletCount` | low | 7 | 5 | -5.87% | 26.80% | +1.99 | +0.86 | 3/4 | 0/0 | 可考虑但本轮未入选：DROP n=5 ROI -5.87%（-0.058704B） vs KEEP 26.8%，Δ+1.99pt，近期 Δ0.86pt，逐窗负 3/4，top5=0/big=0；caveats: 中等偏薄 n=5（<6）；近期 DROP n=1（<2） |
| `actSellBnb` | high | 0.665298071915564 | 4 | -0.02% | 26.08% | +1.27 | +1.44 | 2/4 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -0.02%（-0.00015B） vs KEEP 26.08%，Δ+1.27pt，近期 Δ1.44pt，逐窗负 2/4，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/4；中等偏薄 n=4（<6） |
| `firstBlockBuySupplyPct` | high | 21.2079 | 4 | -4.90% | 26.33% | +1.52 | +0.86 | 3/3 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -4.9%（-0.039176B） vs KEEP 26.33%，Δ+1.52pt，近期 Δ0.86pt，逐窗负 3/3，top5=0/big=0；caveats: 中等偏薄 n=4（<6）；近期 DROP n=1（<2） |
| `buyVolumeBnbExSybil` | low | 3.8117864244475594 | 4 | -6.83% | 26.43% | +1.62 | +0.76 | 3/3 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -6.83%（-0.054666B） vs KEEP 26.43%，Δ+1.62pt，近期 Δ0.76pt，逐窗负 3/3，top5=0/big=0；caveats: 中等偏薄 n=4（<6）；近期 DROP n=1（<2） |
| `crowdWallets30s` | low | 1 | 4 | -3.94% | 26.62% | +1.81 | +0.91 | 2/3 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -3.94%（-0.031538B） vs KEEP 26.62%，Δ+1.81pt，近期 Δ0.91pt，逐窗负 2/3，top5=0/big=0；caveats: 逐窗 DROP 负仅 2/3；中等偏薄 n=4（<6）；null 组 ROI +0.3%（fail-ope |
| `firstBlockBuyMaxWalletBnb` | high | 1.5 | 4 | -4.90% | 26.51% | +1.7 | +0.62 | 3/3 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -4.9%（-0.039176B） vs KEEP 26.51%，Δ+1.7pt，近期 Δ0.62pt，逐窗负 3/3，top5=0/big=0；caveats: 中等偏薄 n=4（<6）；近期 DROP n=1（<2）；null 组 ROI +12.73%（fail-op |
| `tradesPerSecSinceFirstBigBuy08` | high | 1.393 | 4 | -16.70% | 26.29% | +1.48 | +0.6 | 3/3 | 0/0 | 可考虑但本轮未入选：DROP n=4 ROI -16.7%（-0.133606B） vs KEEP 26.29%，Δ+1.48pt，近期 Δ0.6pt，逐窗负 3/3，top5=0/big=0；caveats: 覆盖偏低 68.3%（null 26 回合 fail-open，null 组 ROI 28.22%）；中等偏 |

代表性 backlog（完整见 JSON）：`uniqueTraderCount<=11`（5/5 窗负、T1/T2+均负，但效应小 ROI -4.69% 且阈值 12 即失稳）、`riseLegTailJumpSharePct>=83.39`（近期弱、T2+ 正）、`actTotalBnb30s<=0.148`（T1 正、逐窗 3/5）、`chg60Pct<=1`（紧贴 QARC 1.18）、`top2BlockBuyBnb>=3.1`（T1/T2+ 均负、4/4 窗负，但与 maxBlockRisePct DROP 重叠 6/8 且距 QARC 3.5%）、`launchBigBuyBnb>=9.0153`（4 回合全负 0 胜但 n=4 且距 QARC 4.6%）。

### 5.2 Rejected 关键类（全量 139 键见 JSON factorReview）

- **阈值悬崖贴近大赢家（cliff）**（37 键）：`riseSpeed`（阈值贴近大赢家 黑羊(v=43.83838357962749,ROI 331.03%,距阈 3.245%)）；`tradedBlkCountSinceFirstBigBuy08`（阈值贴近大赢家 ISO13133(v=42,ROI 371.45%,距阈 2.439%)）；`tradedBlkCountSinceFirstBigBuy05`（阈值贴近大赢家 ISO13133(v=42,ROI 371.45%,距阈 2.439%)）；`quietExitVsLaunchPct`（阈值贴近大赢家 CHAINWORKS(v=86,ROI 276.12%,距阈 0.544%)）；`launchConstVsPct`（阈值贴近大赢家 QARC(v=252.92,ROI 133.86%,距阈 0.118%)）；`maxBlockRisePct`（阈值贴近大赢家 QARC(v=51.5,ROI 133.86%,距阈 3.774%)）；`exactRoundTripWalletSharePct`（阈值贴近大赢家 QARC(v=49.47,ROI 133.86%,距阈 1.06%)）；`top2BlockBuyBnb`（阈值贴近大赢家 QARC(v=2.996,ROI 133.86%,距阈 0.143%)）；`blockLiquidityMedBnb`（阈值贴近大赢家 CHAINWORKS(v=0.1858,ROI 276.12%,距阈 3.88%)）；`currentVsFloorPct`（阈值贴近大赢家 QARC(v=252.91,ROI 133.86%,距阈 0.944%)）；`currentVsLaunchPct`（阈值贴近大赢家 QARC(v=252.91,ROI 133.86%,距阈 0.944%)）；`rsi14Sec`（阈值贴近大赢家 ISO13133(v=45.559123942826886,ROI 371.45%,距阈 0.009%)）；`buyCount`（阈值贴近大赢家 蝴蝶羊你啊(v=46,ROI 121.11%,距阈 4.545%)）；`tradesPerSecSinceLaunch`（阈值贴近大赢家 滚雪球(v=1.2469,ROI 130.49%,距阈 4.511%)）；`exactRoundTripSellSharePct`（阈值贴近大赢家 QARC(v=47.12,ROI 133.86%,距阈 0.964%)）；`launchBigBuyBnb`（阈值贴近大赢家 QARC(v=8.6157,ROI 133.86%,距阈 4.432%)）；`actAvgTradeBnb`（阈值贴近大赢家 CHAINWORKS(v=0.198,ROI 276.12%,距阈 1.049%)）；`graduationProgress`（阈值贴近大赢家 蝴蝶羊你啊(v=0.1507618166382347,ROI 121.11%,距阈 3.688%)）；`holdersExDust`（阈值贴近大赢家 CHAINWORKS(v=21,ROI 276.12%,距阈 5%)）；`relTrades180s`（阈值贴近大赢家 滚雪球(v=199,ROI 130.49%,距阈 3.398%)）；`actTotalBnb90Ex60Buy`（阈值贴近大赢家 黑羊(v=1.9243413235482647,ROI 331.03%,距阈 3.225%)）；`tradesRouterPct`（阈值贴近大赢家 滚雪球(v=27.94,ROI 130.49%,距阈 0.83%)）；`tokenAgeSecSinceFirstBigBuy05`（阈值贴近大赢家 夯(v=227.9,ROI 273.6%,距阈 0.729%)）；`maxBlockBuyCircPct`（阈值贴近大赢家 CHAINWORKS(v=24.6,ROI 276.12%,距阈 2.381%)）；`maxCopyWalletHolderCircPct`（阈值贴近大赢家 CHAINWORKS(v=5.070026627276214,ROI 276.12%,距阈 0.89%)）。
- **台账已否证/用户裁定排除/样本内观测**（15 键）：`famousScalperSinceBuySec`、`trendTotalReturn`、`famousSwingBuyBnb`、`maxBlockBuyBnb`、`max5sRisePct`、`famousSwingHoldSharePct`、`famousSwingBuyN`、`famousHolderBuyBnb`、`famousHolderBuyN`、`famousHolderHoldSharePct`、`famousPartialHoldSharePct`、`machineNetBuy180`、`famousScalperHoldSharePct`、`famousPartialBuyN`、`famousPartialBuyBnb`。
- **右尾误伤（bigWinnerDrop/top5Drop≥1）**：见 JSON 逐键 flags（如 trendSlope low/tradedBlkChg20Pct low 含 BCASH、buyAmountCoreCount 含 QARC、legMaxGapSec 含滚雪球等）；一律不入选。
- **近期窗口退化**：`bundle4WalletPerWalletMedianBnb`、`firstBlockBuyShare`、`top2HolderCircPct`、`minCurVs180sPct` low、`holders`、`graduationProgress`、`dumpingBuyerLastSellSec`、`launchBundleClusterSharePct`、`top1HolderCircPct` 等（近期 DROP 已转正或 ΔROI≤0）。
- **覆盖不足/fail-open 风险**：`tradedBlkCountSinceFirstBigBuy08`（cov 68.3%，null 26 回合 ROI +28.22%）、`tradedBlkCountSinceFirstBigBuy05`（cov 92.7%，null 6 回合 +18.66%）、`tradesPerSecSinceFirstBigBuy05`、`tradesPerSecSinceFirstBigBuy08`、`famousSellPendingSec`（cov 23.2%）、`quietExitVsLaunchPct`（cov 25.6%）等。
- **历史已否证/不重提**：`maxBlockBuyBnb`、`max5sRisePct`（T317 续四 net-harm）、`trendTotalReturn`（T400 用户裁定排除）、`high_hold_peak_dry` 8→5（G-P-4 五窗 A/B 否决）/8→4（GD-P-1 否决）、`high_hold_anchor_whale_buy`（P-10 已落定，不重复）。
- **上轮/台账对照**：上轮 P-10 `high_hold_anchor_whale_buy` 已落定（PT285/FP143，本新基线已生效）不重复；P-11 `hhrHardStop12` 为卖侧硬止损（post_ab 待裁，不属 A1 买点门臂）；P-13 `high_hold_top2_holder_thin` 在本新基线近期 DROP ROI +10.12% 已退化（recent_window_regression）不再支持；GD-P-2 为 ma60 放宽 (-20,-15] 已否决，本轮 P-hhr-2 为同键收紧方向（-15→-9.5）不冲突；T384 停用的 famous 臂、T317 续四 maxBlockBuyBnb/max5sRisePct、T400 trendTotalReturn、famous 行为分组键均不重提。

### 5.3 非因子改进思路（13 条，全留痕）

| id | source/kind | verdict | 标题 | 理由 |
|---|---|---|---|---|
| LA-hhr-1 | sell_side/sell_leg_config | backlog | 卖侧：HHR 主负离场 downtrendStopA/B 提前离场或调参评估 | 全窗 downtrendStopA 33 回合 ROI -4.62%（-0.305B）但含 12 胜 +; 卖侧改动与买侧门交互大；交 loop-sell-analyst/下一轮卖侧专项 |
| LA-hhr-2 | sell_side/sell_leg_config | rejected | 卖侧：HHR 利润回吐/锁利腿调整（profitLockExit） | profitLockExit 是 HHR 主力盈利腿（+1.392B，90% 胜），无任何静态证据支持收紧；回吐为右尾保护成本 |
| LA-hhr-3 | loss_anatomy/criterion_change | rejected | HHR 重触发（T2+）限买/降额/砍单 | T2+ 全窗与近期均为正收益且胜率不低于 T1；按「多次触发配额不回退」纪律不砍；右尾依赖应通过买点结构门（本轮 5 候选）处理 |
| LA-hhr-4 | policy/policy_change | backlog | 【额度激进选项】high_hold_retail cardQuota 1 → 0.5（半额）供 Lead/Boss 决策（非 A1 门臂候选） | 非本次 A1 收紧门臂正式候选（任务要求正式候选为门/判据）；w0/w1 近期弱且右尾依赖，交 Lead/Boss 决策；不建议直接停用 active |
| LA-hhr-5 | other/policy_change | backlog | 五条正式候选的联合拦截投影（仅预测，禁叠加为单提案） | 多变量联合静态预测不作落地依据；各臂独立 A/B 后再由 Lead 决定组合 |
| LA-hhr-6 | other/criterion_change | rejected | 重提 high_hold_peak_dry 阈值收紧/豁免（8→5 或 8→4） | 本轮台账已否证：G-P-20261220-4（8→5）五窗 A/B overall -1.00pt/HHR -4.06pt；GD-P-1（8→4）overall -1.12pt/HHR -3.51pt；不再重提 |
| LA-hhr-8 | other/gate_arm | rejected | 重复提交已落定的 high_hold_anchor_whale_buy（P-10）或同键共线臂 | P-10 已落定并在新基线中生效；无新增证据支持改线或重复提交 |
| LA-hhr-9 | other/policy_change | rejected | A2 误伤/放宽/拆门方向（与 A1 收紧独立） | 归属 A2 loop-pointtype-injury-analyst 子流程，本轮不重复分析/不产冲突候选 |
| LA-hhr-10 | other/new_factor_code | rejected | 新增 FA 因子键（如短窗净卖压加速度/持币突增标准化） | 存量键已覆盖可解释亏损结构；新增键扩大实现/回测风险且无必要；留待未来证据 |
| LA-hhr-11 | other/gate_arm | rejected | famous 行为分组相关键（famousSwingBuyBnb 等）门控 | 按纪律 famous 行为分组为样本内纯观测键；扫描虽 top 但不得入门 |
| LA-hhr-12 | other/gate_arm | rejected | observation_only / 市场截面观察键（market*14 键）门控 | 红线：市场截面观察键不得用于门控/前视风险 |
| LA-hhr-13 | other/gate_arm | rejected | cliff/薄样本/已否证高 ΔROI 候选降级清单（rsi14Sec/exactRoundTripWalletSharePct/trendCV/actAvgTradeBnb/maxBlockRisePct/top2BlockBuyBnb/launchBigBuyBnb/tradesPerSecSinceLaunch/maxBlockBuyBnb/max5sRisePct 等） | 阈值悬崖/大赢家贴线/样本过薄/台账已否证；静态 ΔROI 高是切片假象 |
| LA-hhr-14 | other/policy_change | backlog | 维护既有 HHR 已激活 14 臂不变（除 P2 阈值收紧） | 保留现状；本轮只新增/收紧候选，不批量改已批准臂 |

## 6. 与 A2 的边界 / 卖侧观察

- 本轮为 A1 收紧子流程，**不包含放宽/拆门/豁免**；A2（`loop-pointtype-injury-analyst`）的结论以 `findings/pointtype-injury-high_hold_retail.json` 为准，两侧候选独立登记、独立 A/B，不合并处理臂。
- 卖侧：本轮不产卖侧提案（`downtrendStopA/B` 调参、回吐/锁利交给 loop-sell-analyst / 后续卖侧专项）；买点门控 5 候选用于前置剔除弱结构。

## 7. 局限与证据口径

- 所有静态证据均为 **in-sample 线索**；分析含 82 回合、29856 掩码的多重扫描，候选级置换 p=0.001 为自有 1000 次标签置换（单候选、未做全族 max-stat 校正）；不得作为落地依据，必须走 skeptic pre_ab → 全局五窗引擎 A/B → 完整性三条（`[ERROR]` / `落库失败` / `因子门异常`）全 0 → post_ab。
- 基线严格取 `analysis.json` / `baseline-run.json`（PT286/FP144/SPT6/v175，commit 151f4740）；T1/T2+、逐票离场腿、持仓秒数、近期亏损覆盖由 182 只读查询 + audit jsonl 补算，已与官方逐位对账。若本地工作树有基线之后的未提交改动（如 FP145 清理），不属本报告基线；实现须以 Lead 指定隔离分支为准。
- 候选 2 为既有臂阈值收紧（`criterion_change` / `criterion_tighten`），不改 policy 激活清单/不新增臂码；其余 4 条为新增原子显式激活臂（仅 HHR policy 末位追加）；全部零新 FA 键、单条件、缺失 fail-open、不写触发腿。

## 8. 自检清单（playbook）

- [x] 全因子覆盖：316 扫描键逐键 factorReview（bestLow/bestHigh 双向 + T1/T2+ 补算 + verdict/reason）；44 excluded 键逐条原因（constant 26 / observation 14 / excluded_key 4）。
- [x] 双向 full 阈值/低方差/低覆盖标记：analysis thresholdMode=full（29856 掩码），低覆盖键已标 null 组与 fail-open 风险；candidatesTruncated=true 已用 factorSummaries 覆盖 top25 外全部键。
- [x] 完整改进思路：improvementIdeas 228 条（factor_filter 215 + 非因子 13），candidate/backlog/rejected 全留痕，全部含 factorMeaning/changeExplanation。
- [x] 近期窗口优先：w0/w1 作为主判据；每个候选 staticEvidence.recent 含 baseline/DROP/KEEP/ΔROI/逐窗；近期退化项降级/排除。
- [x] 薄样本/缩量/右尾披露：候选 n=7~16 全部披露；top5Drop/bigWinnerDrop 全 0；置换 p 与 caveats 写明；maxBlockDropPct T2+ 正、holderRecent4 T1 正、ma60 阈值贴近 BCASH 全部写明。
- [x] 机制卡：每条候选含 factorMeaning（通俗口径/高低值）+ changeExplanation（拦哪类/放过哪类）+ 谁买/谁卖/为什么亏/为什么可事前识别/失效边界。
- [x] 台账核对：已排除 G-P-4/GD-P-1/GD-P-2、T317 续四 maxBlockBuyBnb/max5sRisePct、T400 trendTotalReturn、T345 machineNetBuy180、P-10 已落定臂、famous 行为分组样本内键。
- [x] 门控简单原则：5 条候选均为原子单因子单阈值（conditionShape=atomic, conditionCount=1, independentClauseCount=1），无 OR 复合臂；独立条件拆条；不写触发腿；零新 FA 键；缺失 fail-open。
- [x] 只读：未改代码/注册表/策略包/台账/库/git；仅写 findings 两份文件。

