# high_hold_retail · Track A1 收紧分析（loop-20261221-0237Z）

- 生成：`loop-pointtype-analyst`（A1 收紧子流程）；runId=`loop-20261221-0237Z`；目标 pointType=`high_hold_retail`
- 基线：PT288 / FP146 / SPT6 / 主包 `trading-standard-v1` v175，commit `891b7a51`，anchor `2026-12-21T02:00:00Z`（五窗 w0 12-19~12-21 / w1 12-17~12-19 / w2 12-15~12-17 / w3 12-13~12-15 / w4 12-11~12-13）
- 数据：`analysis.json`（316 扫描键全量，factorSummaries 双向全阈值）+ 本地只读 `audit/audit-0237-w0..w4.jsonl.gz`（high_hold_retail 2411 条信号，72 执行回合 / 2339 被拦）+ `gate-injury-high_hold_retail.json` + 注册表/FP 源码/交易台账。逐位对账：72 回合 / 43 胜 / 59.72% / +4.3612B / 成本 14.40B 与 analysis.json 一致。
- 口径：静态证据只作候选筛选线索；所有门/阈值/判据/卖腿改动必须走 skeptic pre_ab → 全局五窗引擎 A/B → 完整性三条全 0。本轮只读不改代码/注册表/策略包/台账/DB、不 git 写；未做 182 DB 重查询（本地 audit 已含 fire 因子表与 oc 反事实，无需离场腿归因）。

## 0. 结论速览

high_hold_retail 本轮 PT288/FP146/SPT6/v175（commit 891b7a51，anchor 2026-12-21T02:00Z）新五窗基线：72 回合 / 43 胜 / 胜率 59.72% / ROI 30.29% / +4.3612B（成本 14.40B）；近期 w0/w1：24 回合 / 13 胜 / 54.17% / ROI 8.21% / +0.3939B（w0 14 回合 57.14% / 4.71%，w1 10 回合 50% / 13.11%），仍列 weak 因 recent ROI 8.21%<15%。右尾依赖：top5 5 回合 +2.7989B（64.18%）、bigWinner(ROI>=100) 8 回合 +3.5023B（80.31%）、非 big 64 回合 ROI 仅 6.71%；近期无 bigWinner/top5，11 个亏损回合合计 -0.3376B，oc.max600 均 <50%（无先涨后回吐）。本轮 72 回合=72 唯一 token（全 T1，无 T2+）。全因子覆盖：360 键=316 扫描键+44 排除键（constant 26/excluded_key 4/observation_only 14）；316 键双向 full 阈值扫描（26260 掩码）；factorReview 316 键逐键留痕（candidate 5 / backlog 16 / rejected 121 / no_signal 174，0 静默跳过）；improvementIdeas 共 176 条（candidate 5 / backlog 24 / rejected 147；含 factor_filter 与非因子结构），含全量 factorMeaning/changeExplanation。5 条正式候选（均原子单条件、零新 FA 键、仅 HHR policy 显式激活臂、缺失 fail-open、不写触发腿）：① P-20261221-0237-hhr-1 high_hold_sybil_cluster_overhang（sybilClusterHolderCircPct >= 18.8）：DROP 11 / ROI -2.66% vs KEEP 36.23%（Δ+5.94pt），4/5 窗负，recent 4 回合全亏 -22.25%（recent Δ+6.09pt，投影 w0 4.71→9.57%、w1 13.11→21.39%），top5/big 0；距 big/top5 CHAINWORKS(17.7) 5.85%；② P-20261221-0237-hhr-2 high_hold_block_liquidity_heavy（blockLiquidityMedBnb >= 0.1988）：DROP 7 / 14.29% / ROI -6.40% vs KEEP 34.24%（Δ+3.95pt），3/3 有命中窗负，recent 6 回合 -6.23%（recent Δ+4.81pt，投影 w0 7.41%、w1 21.84%），top5/big 0；③ P-20261221-0237-hhr-3 high_hold_20blk_bleed（tradedBlkChg20Pct <= -8.0）：DROP 6 / 0% 胜 / ROI -16.70% vs KEEP 34.56%（Δ+4.27pt），3/3 窗负，recent 2 回合 -20.0%（recent Δ+2.56pt，投影 w0 8.82%），permP 0.004，top5/big 0（薄样本）；④ P-20261221-0237-hhr-4 high_hold_never_shaken_out（max10sDropPct <= 9.15）：DROP 8 / 37.5% / ROI -2.19% vs KEEP 34.35%（Δ+4.06pt），3/4 窗负，recent 3 回合全亏 -14.07%（recent Δ+3.18pt，投影 w0 9.82%），top5/big 0（薄样本、含 3 小赢）；⑤ P-20261221-0237-hhr-5 high_hold_bundle4_large_per_wallet（bundle4WalletPerWalletMedianBnb >= 0.1238）：DROP 17 / 41.18% / ROI -2.60% vs KEEP 40.45%（Δ+10.16pt），3/5 窗负，recent 8 回合 -2.58%（非-null recent Δ+6.45pt / fail-open 投影 Δ+5.39pt，投影 w0 10.56%、w1 17.50%），null 12 回合 fail-open（含 BCASH/蝴蝶羊你啊）、top5/big 0（近期混合、阈值带窄）。所有候选含风险披露；静态证据仅线索，须 skeptic pre_ab + 全局五窗引擎 A/B + 完整性三条全 0 验证。

| id | 臂 / 动作 | 条件（仅 high_hold_retail.policy 显式激活臂） | DROP n | DROP 胜率 / ROI | KEEP ROI | ΔROI | 逐窗负 | recent DROP | recent ΔROI | 投影 w0 / w1 | top5/big | 置换 p | 风险 flags |
|---|---|---|---:|---:|---:|---:|---:|---|---:|---|---:|---:|---|
| hhr-1 | high_hold_sybil_cluster_overhang（add_gate_arm） | `sybilClusterHolderCircPct >= 18.8` | 11 | 36.36% / -2.66% | +36.23% | +5.94pt | 4/5 | 4 回合 -22.25% | +6.09pt | +9.57% / +21.39% | 0/0 | 0.027 | thin_sample, recent_thin_sample, threshold_cliff, tail_risk |
| hhr-2 | high_hold_block_liquidity_heavy（add_gate_arm） | `blockLiquidityMedBnb >= 0.1988` | 7 | 14.29% / -6.40% | +34.24% | +3.95pt | 3/3 | 6 回合 -6.23% | +4.81pt | +7.41% / +21.84% | 0/0 | 0.037 | thin_sample, threshold_cliff, recent_thin_sample |
| hhr-3 | high_hold_20blk_bleed（add_gate_arm） | `tradedBlkChg20Pct <= -8` | 6 | 0% / -16.70% | +34.56% | +4.27pt | 3/3 | 2 回合 -20.00% | +2.56pt | +8.82% / +13.11% | 0/0 | 0.004 | thin_sample, recent_thin_sample, threshold_cliff |
| hhr-4 | high_hold_never_shaken_out（add_gate_arm） | `max10sDropPct <= 9.15` | 8 | 37.5% / -2.19% | +34.35% | +4.06pt | 3/4 | 3 回合 -14.07% | +3.18pt | +9.82% / +13.11% | 0/0 | 0.066 | thin_sample, recent_thin_sample, threshold_cliff, tail_risk |
| hhr-5 | high_hold_bundle4_large_per_wallet（add_gate_arm） | `bundle4WalletPerWalletMedianBnb >= 0.1238` | 17 | 41.18% / -2.60% | +42.96% | +12.67pt | 3/5 | 8 回合 -2.58% | +6.45pt | +10.56% / +17.50% | 0/0 | 0.007 | threshold_cliff, recent_window_mixed, null_coverage, volume_drop |

- 5 条候选均为**原子单条件**（conditionShape=atomic、1 条独立条件）、**零新 FA 键**、**只追加 HHR policy 显式激活臂**（不改主包触发腿/类型判据/其它类型）、键缺席/null/非有限数 fail-open；符合门控简单原则与 A1 只收紧边界。
- 候选并集静态投影（仅预测，禁作为多变量单一提案）：DROP 31/72（43.1%），覆盖近期 11 个亏损中的 9 个（漏 INUTILITY、发财羊）；keep 41 回合 ROI 54.15%，recent keep 12 回合 ROI 22.06%，top5/big 误伤 0。

## 1. 基线健康与近期亏损诊断

### 1.1 分窗表现（HHR 72 回合）

| 窗口 | 时间 | 回合 | 胜 | 胜率 | 净额(B) | 成本(B) | ROI | 中位 ROI | 均值赢 | 均值亏 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 2026-12-19~2026-12-21 | 14 | 8 | 57.14% | +0.1317B | 2.8 | 4.71% | 2.21% | 21.67% | -17.92% |
| w1 | 2026-12-17~2026-12-19 | 10 | 5 | 50.00% | +0.2622B | 2.0 | 13.11% | -1.85% | 38.48% | -12.25% |
| w2 | 2026-12-15~2026-12-17 | 14 | 7 | 50.00% | +0.2488B | 2.8 | 8.89% | -0.28% | 38.29% | -20.52% |
| w3 | 2026-12-13~2026-12-15 | 16 | 9 | 56.25% | +1.5061B | 3.2 | 47.07% | 9.66% | 98.16% | -18.62% |
| w4 | 2026-12-11~2026-12-13 | 18 | 14 | 77.78% | +2.2124B | 3.6 | 61.45% | 25.13% | 82.79% | -13.22% |
| **近期 w0+w1** | — | 24 | 13 | 54.17% | +0.3939B | 4.8 | 8.21% | 0.22% | 28.14% | -15.34% |
| **全五窗** | — | 72 | 43 | 59.72% | +4.3612B | 14.4 | 30.29% | 5.97% | 62.24% | -17.09% |

- 全窗整体基线（全 pointType 349 回合 / 49.57% / ROI 28.80%）：HHR 全窗 ROI 30.29% 高于整体，但近期 w0 ROI 4.71% < 整体 w0 6.66%，且近期 24 回合 ROI 8.21% < 15 阈值 → 列 weak。
- **右尾与集中度**：top5（ISO13133 +0.7429B/371.45%、黑羊 +0.6621B/331.03%、夯 +0.5740B/286.99%、CHAINWORKS +0.5522B/276.12%、QARC +0.2677B/133.86%）合计 +2.7989B / 占类型净额 64.18%；bigWinner(ROI≥100) 8 回合 +3.5023B / 80.31%；**非 big 64 回合胜率 54.69% / ROI 仅 6.71% / +0.8589B**。近期 24 回合无 top5 / 无 bigWinner。
- **触发序 T1/T2+**：本轮 72 回合对应 72 个唯一 token（每 token 仅 1 回合，ordinal=1），**T1=72 / T2+=0**；不存在重触发样本，T1/T2+ 分层不做差异结论。
- **离场结构**：本轮仅本地只读 audit（不含 trades/SELL metadata 入场腿），未做 182 DB 重查询；oc 反事实显示近期 11 个亏损回合 `oc.max600` 均 <50%（最高 孤独小人 20.6%、CLAUDE 15.6%、奶里奥 11.8%），无「买后先涨后回吐」大幅回吐样本，主要矛盾在买点质量而非卖点晚卖。

### 1.2 近期（w0+w1）11 个亏损回合明细与候选覆盖

| 窗口 | 票 | ROI | 净额(B) | oc.max600 | oc.ret300 | 被哪条候选拦 |
|---|---|---:|---:|---:|---:|---|
| w1 | 孤独小人 | -27.03% | -0.0541B | 20.6% | -22.8% | hhr-1、hhr-5 |
| w0 | INUTILITY | -25.32% | -0.0506B | 1.8% | -21.0% | 无（5 候选并集未覆盖） |
| w0 | 奶里奥 | -25.21% | -0.0504B | 11.8% | -27.9% | hhr-1、hhr-2、hhr-3、hhr-5 |
| w0 | 竹海飞人 | -23.71% | -0.0474B | 3.8% | -25.4% | hhr-1、hhr-4、hhr-5 |
| w0 | 羊羊得亿 | -15.34% | -0.0307B | 1.3% | -15.2% | hhr-4 |
| w0 | 羊光大道 | -14.79% | -0.0296B | 1.7% | -20.0% | hhr-3 |
| w1 | QFLAP | -13.03% | -0.0261B | 2.5% | -13.0% | hhr-1、hhr-2 |
| w1 | 发财羊 | -12.48% | -0.0250B | 12.4% | -13.4% | 无（5 候选并集未覆盖） |
| w1 | Hooke | -4.74% | -0.0095B | 32.6% | -37.6% | hhr-2、hhr-5 |
| w1 | CLAUDE | -3.99% | -0.0080B | 15.6% | -17.7% | hhr-2 |
| w0 | TSLA1000 | -3.15% | -0.0063B | 32.6% | 11.7% | hhr-2、hhr-4、hhr-5 |

近期 13 个盈利回合（按净额）：Skill Pad(w0, +83.32%, +0.1666B)；麦穗与羊(w1, +58.92%, +0.1178B)；未央央(w1, +48.82%, +0.0976B)；AGI(w1, +43.99%, +0.0880B)；病毒2027(w1, +40.35%, +0.0807B)；百天讲坛(w0, +35.35%, +0.0707B)；富贵羊(w0, +19.76%, +0.0395B)；Declaude(w0, +12.73%, +0.0255B)；CHUD(w0, +10.14%, +0.0203B)；羊(w0, +7.67%, +0.0154B)；不打羊矿机(w0, +4.28%, +0.0086B)；领头羊2027(w1, +0.30%, +0.0006B)；羊羴羴(w0, +0.14%, +0.0003B)。

- 全部 5 条候选并集静态覆盖 9/11 近期亏损；未覆盖 INUTILITY(-25.32%)、发财羊(-12.48%)。候选之间重叠：A∩B 2、A∩C 2、A∩D 1、A∩G 6、B∩C 1、B∩D 1、B∩G 4、C∩D 0、C∩G 4、D∩G 3（按回合计）。

### 1.3 被拦信号背景（gate-injury 摘要）

- HHR 五窗 2411 条 BUY 信号：被拦 2339 / 执行 72 / 唯一票 946；被拦信号 ret300 均值 -1.51%、中位 -7.21%、胜率 38.73%。16 个门臂（15 条 HHR 专属臂 + stuffing_gate）；逐臂被拦数见 gate-injury-high_hold_retail.md。
- A2（loop-pointtype-injury-analyst）对本类型另有误伤/放宽/拆门审计与候选（与本 A1 收紧方向独立，不混合同一处理臂）；本报告不重复承担 A2 结论。

## 2. 全因子覆盖审计

| 项 | 值 |
|---|---|
| totalFactorKeys | 360 |
| scannedKeyCount | 316 |
| excludedKeyCount | 44（constant_value 26 / excluded_key 4 / observation_only 14） |
| 阈值模式 | full（每键全唯一阈值，上限 120；masksTested=26260） |
| eligibleKeysCount（analysis） | 249 |
| directionEligible 侧 | 153（低 50 / 高 103，覆盖 141 键） |
| candidatesTotalBeforeLimit / candidatesReturned | 135 / 25（candidatesTruncated=true；用 factorSummaries 覆盖 top25 之外全部键） |
| factorReview | 316 键逐键 verdict：candidate 5 / backlog 16 / rejected 121 / no_signal 174（0 静默跳过） |
| improvementIdeas | 176 条：candidate 5 / backlog 24 / rejected 147（factor_filter 思路 154 条 + 非因子结构思路 22 条；全量 factorMeaning/changeExplanation） |

**excludedFactors 逐类（44 键）**：
- `constant_value`（26）：`anchorTickIsBuy`、`buyPrice`、`buyPriceBnb`、`cheatBlocked`、`cheatStrongbackerLike`、`cheatUnhealthyGrades`、`dataCollectionRound`、`entryBundleBuyClusters`、`entryPremiseFailed`、`factorPreBuyBlocked`、`fallLegSec`、`gmgnEntryChecked`、`holdDuration`、`holderFastDrawdownHit`、`holderTrendConsecutiveDecreases`、`holderTrendDataPoints`、`holderTrendDataPointsExSniper`、`narrativeRetryDue`、`narrativeRounds`、`profitPercent`、`realHoldDuration`、`smartBotCount`、`sniperHolderShare`、`trendDataPoints`、`tvl`、`tweetAuthorType`
- `observation_only`（14）：`marketActiveBuyers10m`、`marketActiveSellers10m`、`marketActiveWallets10m`、`marketAvgTradeBnb10m`、`marketBnbPerWallet10m`、`marketBuyBnb10m`、`marketDeathRate30m`、`marketFlowBsRatio10m`、`marketNewbornCount1h`、`marketRocketRate30m`、`marketSellBnb10m`、`marketTotalBnb10m`、`marketTradeCount10m`、`marketYoungMeanRet30m`
- `excluded_key`（4）：`currentPrice`、`firstPriceBnb`、`gmgnProfiledBuyerPct`、`highestPriceTimestamp`

**factorReview 判定逻辑**：每个扫描键双向 bestLow/bestHigh 全部留档（阈值、drop/keep n/胜率/ROI、逐窗、近期、T1/T2+、top5/bigWinner、阈值悬崖 nearestKeep、null 组）；无方向过 directionEligible → `no_signal`；存在硬伤（bigWinnerDrop/top5Drop≥1 / 近期窗口退化或无近期样本 / 覆盖<30%或低覆盖low_coverage / DROP n<4 / 台账已否证或 famous 行为分组观测键 / 贴大赢家 cliff≤15%）→ `rejected`；其余可解释方向 → `backlog` 或正式 `candidate`。本轮 316 键处理结果：candidate 5 / backlog 16 / rejected 121 / no_signal 174。

## 3. 正式候选（5 条）

> 全部为**新增显式激活臂**：`src/market-analysis/factor-pre-buy-check.js` 新增 ACTIVATION_ONLY 臂 + `src/market-analysis/point-type-router.js` 的 `high_hold_retail.policy.factorCheckArmActivate` 末位追加 + `src/web/static/js/experiment_signals.js` 镜像类别；`change.conditionShape='atomic'`、1 个独立条件、零新 FA 键、不写触发腿、不改主包/其它类型；键缺席/null/非有限数 fail-open 不命中。

### 3.1 P-20261221-0237-hhr-1 · high_hold_sybil_cluster_overhang（参与结构·Sybil 大簇持仓过重）

- **改法**：`sybilClusterHolderCircPct >= 18.8（键缺席/null/非有限数 fail-open 不命中）`；类型 gate_arm / direction add_gate_arm / track existing_pointtype_improvement / subflow tighten；category=`participation`；扫描 best=18.8（按空档与大赢家距离重选，见阈值说明）。

**机制卡**
- **因子含义**：sybilClusterHolderCircPct = sybil 大簇钱包（config/rosters/sybil-clusters.json 名单并集，按强协同买入/同步卖出/等额买卖连通成簇）在本票的「合计正净持仓 ÷ 流通量 × 100」（FA 钱包段净持仓聚合，fire 帧可得；名单缺失/无命中=0，0 语义放行）。高值=近两成流通筹码集中在协同簇手里，低值=筹码分散。
- **改法解释**：在 factor-pre-buy-check.js 新增 ACTIVATION_ONLY 显式激活臂 high_hold_sybil_cluster_overhang（sybilClusterHolderCircPct 为有限数且 >= 18.8 时 hit）；point-type-router.js 的 high_hold_retail.policy.factorCheckArmActivate 末位追加该码；experiment_signals.js 镜像类别（participation）。仅 high_hold_retail 激活、触发帧当场拒；键缺席/null/非有限数 fail-open 不命中；零新 FA 键、不改主包触发腿与类型判据。拦掉「高位筹码被协同簇把持、靠短时翻红派发」的买点；放过筹码分散/簇未重仓的站住票。
- **谁买/谁卖/为什么亏/为什么可事前识别/失效边界/共线**：高点站住（high_hold_retail）要买的是「拉升后长时间站住高位、由分散散户/名单钱包承接」的票。sybilClusterHolderCircPct >= 18.8 说明流通盘近 1/5 由协同钱包簇持有：高位横盘并非散户自然沉淀，而是簇内早盘筹码的「待派发过顶」。簇内钱包低买后停手，等 5 秒翻红（chg5Pct>=0）/anchor 买单吸引散户接盘再分批卖出；一旦簇开始出货，薄盘（市值 10–25 BNB）无真实承接，买点后迅速跌破（w0 竹海飞人 20.2→-23.71%、奶里奥 26.9→-25.21%；w1 孤独小人 18.8→-27.03%、QFLAP 22.7→-13.03%）。谁在卖=sybil 簇/早盘同伙；谁在买=被短时翻红与 anchor 买单吸引来的追高散户；为什么可事前识别=fire 帧 FA 已按钱包净持仓实时算簇合计持仓，零新 FA 键、非前视；失效边界=名单为静态快照（新簇/未入册同伙看不到）；w4 仍有 2 只簇持仓高的票继续走强（大羊线 +33.15%、🧲 +43.03%）属误伤；样本薄（DROP 11 回合）；与 top1/top2HolderCircPct 低相关（-0.22/-0.25），不会与既有高集中度臂重复。
- **拟落形式**：仅新增原子显式激活臂 + high_hold_retail.policy.factorCheckArmActivate 末位追加；trigger 腿/主包/其余类型零改动；category=participation；单测覆盖真值表/恰线/缺键 fail-open/门行三元组。
- **阈值说明**：阈值 18.8（样本值=孤独小人 18.8/-27.03%；扫描最优=18.8）。安全区间 (17.7, 18.8] 全部同 11 个 DROP；17.7 为 CHAINWORKS（big/top5，+276.12%）——阈值不得降到 17.7，否则误删大赢家且 DROP 桶转正（+20.57%）。距最近大赢家 5.85%；相邻 19.2 丢孤独小人(-27.03%) 仍 10 DROP/-0.22%（近期 3 回合 -20.65%）、19.6 为 9 DROP/-1.57%。

**静态证据（仅线索）**

- 全窗：DROP n=11（15.3%）胜率 36.36% / ROI -2.66% / 净额 -0.0584B / 成本 2.2B vs KEEP（非 null）n=61 ROI +36.23%；ΔROI +5.94pt（扫描口径）；null 0 回合 fail-open（覆盖 100%）；置换 p=0.027（候选级置换 1000 次（全族 max-stat 未校准，仅排序参考））。
- T1/T2+：T1=11 回合（ROI -2.66%）/ T2+=0（本轮全 T1，见 §1）。
- 近期(w0+w1)：基线 24 回合 +8.21%；DROP n=4 / ROI -22.25% / 净额 -0.1780B vs KEEP（非 null）n=20 / ROI +14.30%；recent ΔROI +6.09pt。
- top5Drop=0 / bigWinnerDrop=0；近期 DROP 回合：奶里奥(w0, -25.21%, v=26.9)；竹海飞人(w0, -23.71%, v=20.2)；孤独小人(w1, -27.03%, v=18.8)；QFLAP(w1, -13.03%, v=22.7)。
- 全窗 DROP 损益分解：亏损 7 回合 -0.2349B / 盈利 4 回合 +0.1764B。
- 投影（保留 null 的 fail-open 实际桶）：n=61 / 胜率 63.93% / ROI +36.23% / 净额 +4.4196B / 成本 12.2B；recent n=20 / ROI +14.30%。

| 窗口 | 基线回合 | 基线 ROI | DROP n | DROP 胜率 | DROP ROI | DROP 净额 | 门后 keep 回合 | 门后 keep ROI |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 14 | +4.71% | 2 | 0.00% | -24.46% | -0.0978B | 12 | +9.57% |
| w1 | 10 | +13.11% | 2 | 0.00% | -20.03% | -0.0801B | 8 | +21.39% |
| w2 | 14 | +8.89% | 1 | 0.00% | -0.84% | -0.0017B | 13 | +9.63% |
| w3 | 16 | +47.07% | 3 | 33.33% | -5.22% | -0.0313B | 13 | +59.13% |
| w4 | 18 | +61.45% | 3 | 100.00% | +25.42% | +0.1525B | 15 | +68.66% |

**阈值空档与邻阈稳定性**

| 阈值 | DROP n | DROP 胜率 | DROP ROI | DROP 净额 | ΔROI | 逐窗负 | 近期 DROP n/ROI | recent ΔROI | top5/big |
|---|---:|---:|---:|---:|---:|---:|---|---:|---:|
| 17.7 | 12 | 41.67% | +20.57% | +0.4938B | +1.94pt | 4/5 | 4 / -22.25% | +6.09pt | 1/1 |
| 18.8 | 11 | 36.36% | -2.66% | -0.0584B | +5.94pt | 4/5 | 4 / -22.25% | +6.09pt | 0/0 |
| 19.2 | 10 | 40% | -0.22% | -0.0044B | +4.92pt | 4/5 | 3 / -20.65% | +4.12pt | 0/0 |
| 19.6 | 9 | 33.33% | -1.57% | -0.0283B | +4.55pt | 4/5 | 3 / -20.65% | +4.12pt | 0/0 |
| 20.2 | 8 | 37.5% | +1.37% | +0.0220B | +3.61pt | 4/5 | 3 / -20.65% | +4.12pt | 0/0 |
| 22.7 | 7 | 42.86% | +4.96% | +0.0694B | +2.72pt | 4/5 | 2 / -19.12% | +2.48pt | 0/0 |

**风险与 flags**（thin_sample, recent_thin_sample, threshold_cliff, tail_risk）
- DROP 11 回合中 w4 有 2 个正收益（大羊线 +33.15%、🧲 +43.03%）+ 喜羊羊 +11.96%（w3），缩量 15.3%；w4 DROP 桶 ROI +25.42%，仅 4/5 窗负。
- 近期 DROP 仅 4 回合（0 胜 4 负，ROI -22.25%），薄样本；recent ΔROI +6.09pt（keep 20 回合 ROI 14.30%）由 4 个亏损回合贡献，单票/极端值敏感。
- 阈值 18.8 距 big/top5 大赢家 CHAINWORKS（sybil=17.7，+276.12%）仅 5.85%；不得下调阈值。
- sybil 名单为静态快照（config/rosters/sybil-clusters.json），新形成/未入册的协同簇漏检；w4 显示高簇持仓不代表必跌。
- in-sample 线索；候选级置换 p≈0.027（1000 次，未做全族 max-stat 校正）；须全局五窗引擎 A/B 与完整性三条全 0 验证。

### 3.2 P-20261221-0237-hhr-2 · high_hold_block_liquidity_heavy（流动性·每块成交额中位过高（高位频繁换手/派发））

- **改法**：`blockLiquidityMedBnb >= 0.1988（键缺席/null/非有限数 fail-open 不命中）`；类型 gate_arm / direction add_gate_arm / track existing_pointtype_improvement / subflow tighten；category=`liquidity`；扫描 best=0.1933（按空档与大赢家距离重选，见阈值说明）。

**机制卡**
- **因子含义**：blockLiquidityMedBnb = 全史每个有交易块（买入+卖出 BNB 合计）成交额的中位数（FA _blockLiqMap，4 位小数；无交易块=null）。高值=中位块也有约 0.2 BNB 以上换手（每块都被大额买卖推动）；低值=静默慢横/单块成交稀薄。
- **改法解释**：新增显式激活臂 high_hold_block_liquidity_heavy（blockLiquidityMedBnb 为有限数且 >= 0.1988 时 hit），仅 high_hold_retail.policy.factorCheckArmActivate 末位追加；触发帧当场拒；缺键/null fail-open；零新 FA 键、不改主包/其它类型。拦掉「高位每块大额频繁换手」的票，放过安静慢横/low 块额站住的票。
- **谁买/谁卖/为什么亏/为什么可事前识别/失效边界/共线**：HHR 的理想形态是「拉升后高位横住、散户慢热承接」，对应低换手的平稳站住。市值仅 10–25 BNB 的小盘上，全史每块成交额中位数 >= 0.1988 BNB 意味着筹码在高位被高频倒手、每块都有可观大单进出（派发/对倒/做市带节奏），并非安静沉淀；此时 5 秒翻红触发的买单正接在「每块都被大单喂量」的派发末段。近期 DROP 6 回合中 5 亏（奶里奥 0.2428→-25.21%、QFLAP 0.2286→-13.03%、Hooke 0.224→-4.74%、CLAUDE 0.1988→-3.99%、TSLA1000 0.2921→-3.15%；仅 Declaude 0.2446→+12.73%），ROI -6.23%；全窗 7 DROP 6 亏（ROI -6.40%，胜率 14.29%），3/3 有命中窗全负（w0/w1/w2）。谁在卖=高位大额换手的派发盘/做市对敲；谁在买=追 5s 翻红的散户；为什么可事前识别=fire 帧从 _blockLiqMap 取全史块成交额中位，零新键零前视；失效边界=阈值邻域样本密集（0.198–0.1991），0.1982 的 モエ（+17.10%）与 0.1933 的 ISO13133（-16.39%）、0.1858 的 CHAINWORKS（big/top5 +276.12%）都很近；w3/w4 无 DROP 回合；与 tradedBlkCount 相关系数 -0.51、与 sybil +0.15，与既有 HHR 臂不重叠。
- **拟落形式**：仅新增原子显式激活臂 + high_hold_retail.policy.factorCheckArmActivate 末位追加；trigger 腿/主包/其余类型零改动；category=liquidity；单测覆盖真值表/恰线/缺键 fail-open/门行三元组。
- **阈值说明**：阈值 0.1988（=CLAUDE 值；样本邻簇 0.198/0.1982/0.1988/0.1991）。扫描最优 0.1933 距大赢家 CHAINWORKS(0.1858,+276.12%) 仅 3.88% 且 2/4 窗负（前轮已 cliff 拒）；上移到 0.1988 后距 CHAINWORKS 6.95%，DROP 7/3 窗全负。最近 keep=モエ 0.1982(+17.10%，距阈 0.30%)；0.1982 桶 DROP 8 ROI -3.46%、0.196 桶 11 回合 ROI -0.74%、0.1933 桶 12 回合 ROI -2.04%；0.1991 桶 6 回合 ROI -6.80% 仍有效（门槛稳定在 0.198–0.1991 窄簇内）。

**静态证据（仅线索）**

- 全窗：DROP n=7（9.7%）胜率 14.29% / ROI -6.40% / 净额 -0.0895B / 成本 1.4B vs KEEP（非 null）n=65 ROI +34.24%；ΔROI +3.95pt（扫描口径）；null 0 回合 fail-open（覆盖 100%）；置换 p=0.037（候选级置换 1000 次（全族 max-stat 未校准，仅排序参考））。
- T1/T2+：T1=7 回合（ROI -6.40%）/ T2+=0（本轮全 T1，见 §1）。
- 近期(w0+w1)：基线 24 回合 +8.21%；DROP n=6 / ROI -6.23% / 净额 -0.0748B vs KEEP（非 null）n=18 / ROI +13.02%；recent ΔROI +4.81pt。
- top5Drop=0 / bigWinnerDrop=0；近期 DROP 回合：Declaude(w0, +12.73%, v=0.2446)；奶里奥(w0, -25.21%, v=0.2428)；TSLA1000(w0, -3.15%, v=0.2921)；Hooke(w1, -4.74%, v=0.224)；CLAUDE(w1, -3.99%, v=0.1988)；QFLAP(w1, -13.03%, v=0.2286)。
- 全窗 DROP 损益分解：亏损 6 回合 -0.1150B / 盈利 1 回合 +0.0255B。
- 投影（保留 null 的 fail-open 实际桶）：n=65 / 胜率 64.62% / ROI +34.24% / 净额 +4.4507B / 成本 13.0B；recent n=18 / ROI +13.02%。

| 窗口 | 基线回合 | 基线 ROI | DROP n | DROP 胜率 | DROP ROI | DROP 净额 | 门后 keep 回合 | 门后 keep ROI |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 14 | +4.71% | 3 | 33.33% | -5.21% | -0.0313B | 11 | +7.41% |
| w1 | 10 | +13.11% | 3 | 0.00% | -7.25% | -0.0435B | 7 | +21.84% |
| w2 | 14 | +8.89% | 1 | 0.00% | -7.38% | -0.0148B | 13 | +10.14% |
| w3 | 16 | +47.07% | 0 | — | — | — | 16 | +47.07% |
| w4 | 18 | +61.45% | 0 | — | — | — | 18 | +61.45% |

**阈值空档与邻阈稳定性**

| 阈值 | DROP n | DROP 胜率 | DROP ROI | DROP 净额 | ΔROI | 逐窗负 | 近期 DROP n/ROI | recent ΔROI | top5/big |
|---|---:|---:|---:|---:|---:|---:|---|---:|---:|
| 0.1858 | 13 | 38.46% | +19.36% | +0.5033B | +2.40pt | 2/4 | 6 / -6.23% | +4.81pt | 1/1 |
| 0.1933 | 12 | 33.33% | -2.04% | -0.0490B | +6.46pt | 2/4 | 6 / -6.23% | +4.81pt | 0/0 |
| 0.196 | 11 | 36.36% | -0.74% | -0.0162B | +5.59pt | 2/4 | 6 / -6.23% | +4.81pt | 0/0 |
| 0.1979 | 10 | 30% | -2.36% | -0.0472B | +5.26pt | 2/4 | 6 / -6.23% | +4.81pt | 0/0 |
| 0.1982 | 8 | 25% | -3.46% | -0.0553B | +4.21pt | 3/4 | 6 / -6.23% | +4.81pt | 0/0 |
| 0.1988 | 7 | 14.29% | -6.40% | -0.0895B | +3.95pt | 3/3 | 6 / -6.23% | +4.81pt | 0/0 |
| 0.1991 | 6 | 16.67% | -6.80% | -0.0816B | +3.37pt | 3/3 | 5 / -6.68% | +3.91pt | 0/0 |
| 0.224 | 5 | 20% | -6.68% | -0.0668B | +2.75pt | 2/2 | 5 / -6.68% | +3.91pt | 0/0 |

**风险与 flags**（thin_sample, threshold_cliff, recent_thin_sample）
- DROP 仅 7 回合（近期 6 回合含 1 正收益 Declaude +12.73%），薄样本；缩量 9.7%。
- 阈值簇敏感：最近 keep モエ(0.1982, +17.10%) 距阈 0.30%；若下调至 0.196 会纳入 CALYPSO(+15.51%) 等稀释为 -0.74%，若下调至 0.1858 会误删 CHAINWORKS(+276.12%)。
- 仅 w0/w1/w2 有 DROP（w3/w4 零命中），近期证据 6/7 回合来自 w0/w1；w4 无检验。
- in-sample 线索；候选级置换 p≈0.037（1000 次，未做全族校正）；须五窗 A/B + 完整性三条全 0。

### 3.3 P-20261221-0237-hhr-3 · high_hold_20blk_bleed（点位形态·20 个有交易块价格已明显回落（阴跌中继））

- **改法**：`tradedBlkChg20Pct <= -8（键缺席/null/非有限数 fail-open 不命中）`；类型 gate_arm / direction add_gate_arm / track existing_pointtype_improvement / subflow tighten；category=`entry`；扫描 best=-3.06（按空档与大赢家距离重选，见阈值说明）。

**机制卡**
- **因子含义**：tradedBlkChg20Pct = 最近 20 个「有交易的块」的区间涨幅 %（链尾有交易块末价 ÷ 20 块前末价 − 1；有交易块不足 21 个=null）。≤ -8% 表示过去约 20 个成交块价格已回落 8% 以上（中期结构已走弱），正值表示仍在抬升/横住。
- **改法解释**：新增显式激活臂 high_hold_20blk_bleed（tradedBlkChg20Pct 有限且 <= -8.0 时 hit），仅 HHR policy 显式激活；缺键/null fail-open；零新 FA 键、不改主包/其它类型。拦掉「20 个成交块已明显走弱、只靠 5s 微反抽触发」的高位站住票，放过 20 块仍平稳/上行的站住票。
- **谁买/谁卖/为什么亏/为什么可事前识别/失效边界/共线**：HHR 触发只要求 chg5Pct>=0、fallLegSec<15（非当前下跌腿）——5 秒微反抽就能触发，但 20 个有交易块已经跌 ≥8% 说明「高位站住」的中期结构实际已破：这是缓慢阴跌/派发后的下跌中继，买点只是短暂反抽诱多；买后没有趋势延续，继续滑落。全窗 6 个 DROP 回合 0 胜全亏（羊光大道 -15.06→-14.79%、奶里奥 -17.7→-25.21%、ゆるナキン -9.43→-30.74%、DARKBNB -9.8→-24.94%、GALAXYCOIN -11.62→-0.84%、羊富贵 -15.14→-3.66%），ROI -16.70%，3/3 有命中窗全负（w0/w2/w4），近期 2 回合均亏 -20.0%；top5/big 0。谁在卖=高位派发/止损离场盘；谁在买=看 5s 翻红接反弹的散户；为什么可事前识别=fire 帧链上块价链直接算 20 块涨跌，零新键、非前视；失效边界=近期只覆盖 2/11 亏损（其余亏损 20 块涨幅为正），DROP n=6 薄；阈值若放宽到 -6.76 会纳入大赢家 BCASH(-6.76,+125.55%) 并翻正；与 priceVsMean180Pct 相关 +0.49、tradesNetBuy +0.31，与现有 HHR 臂无同键。
- **拟落形式**：仅新增原子显式激活臂 + high_hold_retail.policy.factorCheckArmActivate 末位追加；trigger 腿/主包/其余类型零改动；category=entry；单测覆盖真值表/恰线/缺键 fail-open/门行三元组。
- **阈值说明**：阈值 -8.0 位于天然空档 (-9.43, -7.34) 内（该区间无样本，DROP 集完全相同 6 回合）；距下一 keep 咪菇(-7.34,-3.74%) 8.25%，距大赢家 BCASH(-6.76,+125.55%) 15.5%（阈值不得 >= -6.76，否则 DROP 桶翻正）；邻阈 -7.34 桶 7 回合 -14.85% / -6.98 桶 8 回合 -16.63%（仍全负），-6.76 桶 9 回合 -0.83% 且含 BCASH；收紧到 -9.43 仍 6 回合全亏。

**静态证据（仅线索）**

- 全窗：DROP n=6（8.3%）胜率 0.00% / ROI -16.70% / 净额 -0.2004B / 成本 1.2B vs KEEP（非 null）n=66 ROI +34.56%；ΔROI +4.27pt（扫描口径）；null 0 回合 fail-open（覆盖 100%）；置换 p=0.004（候选级置换 1000 次（全族 max-stat 未校准，仅排序参考））。
- T1/T2+：T1=6 回合（ROI -16.70%）/ T2+=0（本轮全 T1，见 §1）。
- 近期(w0+w1)：基线 24 回合 +8.21%；DROP n=2 / ROI -20.00% / 净额 -0.0800B vs KEEP（非 null）n=22 / ROI +10.77%；recent ΔROI +2.56pt。
- top5Drop=0 / bigWinnerDrop=0；近期 DROP 回合：羊光大道(w0, -14.79%, v=-15.06)；奶里奥(w0, -25.21%, v=-17.7)。
- 全窗 DROP 损益分解：亏损 6 回合 -0.2004B / 盈利 0 回合 +0.0000B。
- 投影（保留 null 的 fail-open 实际桶）：n=66 / 胜率 65.15% / ROI +34.56% / 净额 +4.5615B / 成本 13.2B；recent n=22 / ROI +10.77%。

| 窗口 | 基线回合 | 基线 ROI | DROP n | DROP 胜率 | DROP ROI | DROP 净额 | 门后 keep 回合 | 门后 keep ROI |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 14 | +4.71% | 2 | 0.00% | -20.00% | -0.0800B | 12 | +8.82% |
| w1 | 10 | +13.11% | 0 | — | — | — | 10 | +13.11% |
| w2 | 14 | +8.89% | 3 | 0.00% | -18.84% | -0.1130B | 11 | +16.45% |
| w3 | 16 | +47.07% | 0 | — | — | — | 16 | +47.07% |
| w4 | 18 | +61.45% | 1 | 0.00% | -3.66% | -0.0073B | 17 | +65.28% |

**阈值空档与邻阈稳定性**

| 阈值 | DROP n | DROP 胜率 | DROP ROI | DROP 净额 | ΔROI | 逐窗负 | 近期 DROP n/ROI | recent ΔROI | top5/big |
|---|---:|---:|---:|---:|---:|---:|---|---:|---:|
| -9.43 | 6 | 0% | -16.70% | -0.2004B | +4.27pt | 3/3 | 2 / -20.00% | +2.56pt | 0/0 |
| -8 | 6 | 0% | -16.70% | -0.2004B | +4.27pt | 3/3 | 2 / -20.00% | +2.56pt | 0/0 |
| -7.34 | 7 | 0% | -14.85% | -0.2078B | +4.86pt | 3/3 | 2 / -20.00% | +2.56pt | 0/0 |
| -6.98 | 8 | 0% | -16.63% | -0.2661B | +5.86pt | 4/4 | 2 / -20.00% | +2.56pt | 0/0 |
| -6.76 | 9 | 11.11% | -0.83% | -0.0150B | +4.44pt | 3/4 | 2 / -20.00% | +2.56pt | 0/1 |

**风险与 flags**（thin_sample, recent_thin_sample, threshold_cliff）
- DROP 仅 6 回合（全窗）；近期 DROP 仅 2 回合（奶里奥、羊光大道，均在 w0），w1/w3 无命中，近期证据薄、只覆盖 2/11 近期亏损。
- 未覆盖「20 块仍为正/横住」的近期亏损（孤独小人 -5.97、INUTILITY +20.36、QFLAP +21.63 等 9 个亏损不被拦）。
- 阈值灵敏度：若放宽越过 -6.76 会误删大赢家 BCASH(+125.55%) 使 DROP 桶转正。
- in-sample 线索；候选级置换 p≈0.004（1000 次，未做全族 max-stat 校正）；须五窗 A/B + 完整性三条全 0。

### 3.4 P-20261221-0237-hhr-4 · high_hold_never_shaken_out（点位形态·全史从未出现 10 秒急跌（未经历洗盘测试））

- **改法**：`max10sDropPct <= 9.15（键缺席/null/非有限数 fail-open 不命中）`；类型 gate_arm / direction add_gate_arm / track existing_pointtype_improvement / subflow tighten；category=`entry`；扫描 best=9.64（按空档与大赢家距离重选，见阈值说明）。

**机制卡**
- **因子含义**：max10sDropPct = 全史任意 ≤10 秒窗口内、自窗口内最高可靠价到窗末价的最大跌幅 %（FA _relPriceTrend 单调锁存；0=全史无急跌/有可靠价链的有证据零值）。≤9.15% 表示这只票从上线到买点从未出现过约 10% 的短时急跌。
- **改法解释**：新增显式激活臂 high_hold_never_shaken_out（max10sDropPct 有限且 <= 9.15 时 hit），仅 HHR policy 显式激活；缺键/null fail-open；零新 FA 键、不改主包/其它类型。拦掉「从未经历过 10s 急跌洗盘的脆弱高位」票，放过历史上已有过急跌换手/承接的站住票。
- **谁买/谁卖/为什么亏/为什么可事前识别/失效边界/共线**：健康的「高点站住」通常在拉升途中经历过一次急跌洗盘又收复——那证明盘中存在真实承接与换手。全史从未出现过 ≥9% 的 10 秒急跌的票，是被平静/受控地逐块托上高位的：浮盈筹码没有经过真实抛压测试，散户成本分布高且密，流动性薄；买点之后第一笔较大卖单就能打出首波急跌，缺少承接继续下杀。近期 3 个 DROP（竹海飞人 7.52→-23.71%、羊羊得亿 9.15→-15.34%、TSLA1000 8.65→-3.15%，全在 w0）全部亏损，ROI -14.07%；全窗 8 DROP（5 亏 3 小赢：有些动物 +28.10%、屎壳郎矿机 +10.85%、BabyTesla +14.54%）ROI -2.19%，3/4 有命中窗负（w2 正收益来自有些动物）。谁在卖=高位首批兑现盘；谁在买=以为「稳」的追高散户；为什么可事前识别=fire 帧读全史锁存 max10sDropPct，零新键；失效边界=DROP n=8 偏薄、含 3 个正收益，w2 桶正；阈值 9.67 的未央央(+48.82%)距阈 5.7%，阈值 >=9.67 会翻正；与 tradesNetBuyRatioLongWin(-0.54)/buyCountRatioPct(-0.47)/tradedBlkCount(+0.47) 相关，但与现有 HHR 臂无同键；0 语义含「缺可靠价链」极端票方向一致（fail-closed 拦）。
- **拟落形式**：仅新增原子显式激活臂 + high_hold_retail.policy.factorCheckArmActivate 末位追加；trigger 腿/主包/其余类型零改动；category=entry；单测覆盖真值表/恰线/缺键 fail-open/门行三元组。
- **阈值说明**：阈值 9.15（=羊羊得亿 9.15/-15.34%）；安全上界 <9.67（未央央 9.67,+48.82% 若纳入则 DROP 桶由 -2.19% 转 +3.55%）；相邻 8.65 桶 7 回合 ROI -0.32%（近期 2 回合），9.64 桶 9 回合 -1.47%（含不打羊 +4.28% 小赢），9.67 桶 10 回合 +3.55% 失效。距 9.67 大赢家 5.68%（rel）。

**静态证据（仅线索）**

- 全窗：DROP n=8（11.1%）胜率 37.50% / ROI -2.19% / 净额 -0.0351B / 成本 1.6B vs KEEP（非 null）n=64 ROI +34.35%；ΔROI +4.06pt（扫描口径）；null 0 回合 fail-open（覆盖 100%）；置换 p=0.066（候选级置换 1000 次（全族 max-stat 未校准，仅排序参考））。
- T1/T2+：T1=8 回合（ROI -2.19%）/ T2+=0（本轮全 T1，见 §1）。
- 近期(w0+w1)：基线 24 回合 +8.21%；DROP n=3 / ROI -14.07% / 净额 -0.0844B vs KEEP（非 null）n=21 / ROI +11.39%；recent ΔROI +3.18pt。
- top5Drop=0 / bigWinnerDrop=0；近期 DROP 回合：羊羊得亿(w0, -15.34%, v=9.15)；TSLA1000(w0, -3.15%, v=8.65)；竹海飞人(w0, -23.71%, v=7.52)。
- 全窗 DROP 损益分解：亏损 5 回合 -0.1421B / 盈利 3 回合 +0.1070B。
- 投影（保留 null 的 fail-open 实际桶）：n=64 / 胜率 62.50% / ROI +34.35% / 净额 +4.3963B / 成本 12.8B；recent n=21 / ROI +11.39%。

| 窗口 | 基线回合 | 基线 ROI | DROP n | DROP 胜率 | DROP ROI | DROP 净额 | 门后 keep 回合 | 门后 keep ROI |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 14 | +4.71% | 3 | 0.00% | -14.07% | -0.0844B | 11 | +9.82% |
| w1 | 10 | +13.11% | 0 | — | — | — | 10 | +13.11% |
| w2 | 14 | +8.89% | 1 | 100.00% | +28.10% | +0.0562B | 13 | +7.41% |
| w3 | 16 | +47.07% | 2 | 50.00% | -0.80% | -0.0032B | 14 | +53.90% |
| w4 | 18 | +61.45% | 2 | 50.00% | -0.93% | -0.0037B | 16 | +69.25% |

**阈值空档与邻阈稳定性**

| 阈值 | DROP n | DROP 胜率 | DROP ROI | DROP 净额 | ΔROI | 逐窗负 | 近期 DROP n/ROI | recent ΔROI | top5/big |
|---|---:|---:|---:|---:|---:|---:|---|---:|---:|
| 8.65 | 7 | 42.86% | -0.32% | -0.0044B | +3.29pt | 3/4 | 2 / -13.43% | +1.96pt | 0/0 |
| 9.15 | 8 | 37.5% | -2.19% | -0.0351B | +4.06pt | 3/4 | 3 / -14.07% | +3.18pt | 0/0 |
| 9.64 | 9 | 44.44% | -1.47% | -0.0265B | +4.53pt | 3/4 | 4 / -9.48% | +3.53pt | 0/0 |
| 9.67 | 10 | 50% | +3.55% | +0.0711B | +4.31pt | 3/5 | 5 / +2.18% | +1.58pt | 0/0 |

**风险与 flags**（thin_sample, recent_thin_sample, threshold_cliff, tail_risk）
- DROP 8 回合含 3 个正收益（有些动物 +28.10%、BabyTesla +14.54%、屎壳郎矿机 +10.85%），w2 DROP 桶 ROI +28.10% 为正；全窗 ROI -2.19% 较浅。
- 近期 DROP 仅 3 回合（全在 w0，均亏），w1 零命中；薄样本。
- 阈值窗口窄：9.15 与失效点 9.67（未央央 +48.82%）相距 5.68%；0 值同时覆盖无可靠价链极端票（方向一致但需 A/B 观察）。
- in-sample 线索；候选级置换 p≈0.066（1000 次，未做全族校正）；须五窗 A/B + 完整性三条全 0。

### 3.5 P-20261221-0237-hhr-5 · high_hold_bundle4_large_per_wallet（参与结构·多钱包捆绑块每钱包买额中位偏高）

- **改法**：`bundle4WalletPerWalletMedianBnb >= 0.1238（键缺席/null/非有限数 fail-open 不命中）`；类型 gate_arm / direction add_gate_arm / track existing_pointtype_improvement / subflow tighten；category=`participation`；扫描 best=0.1119（按空档与大赢家距离重选，见阈值说明）。

**机制卡**
- **因子含义**：bundle4WalletPerWalletMedianBnb = 全史所有「同块 ≥4 个买入钱包」的块里，把每个钱包在该块的累计买入 BNB 合并取中位数（FA _blockBuyWalletBnbAll，4 位）；无 ≥4 钱包块=null（fail-open）。高值=多钱包捆绑买入中每个钱包下注都较大（≥0.1238 BNB/钱包，组织化大额捆绑）；低值/缺席=没有大额多钱包捆绑盘。
- **改法解释**：新增显式激活臂 high_hold_bundle4_large_per_wallet（bundle4WalletPerWalletMedianBnb 有限且 >= 0.1238 时 hit），仅 HHR policy 显式激活；缺键/null fail-open；零新 FA 键、不改主包/其它类型。拦掉「高位由组织化大额多钱包捆绑盘维持」的票，放过多钱包块每钱包买额小/无大额捆绑的散户票。
- **谁买/谁卖/为什么亏/为什么可事前识别/失效边界/共线**：HHR 假设高位买盘是「散户共识承接」。但若历史多钱包同块捆绑的每钱包买额中位 >= 0.1238 BNB，说明维持高位的是组织化的大额捆绑钱包（团队/庄/协同组），不是散户几笔小单；这类票的高位价格由少数协同资金控节奏，一旦转卖单笔 0.12+ BNB，mcap 10–25 BNB 的盘子接不住。DROP 19→17 回合（阈值 0.1238）：全窗 17 回合 ROI -2.60%（keep ROI 40.45%，Δ+10.16pt），w0 5 回合 -5.84%、w2 3 回合 -18.84%、w3 3 回合 -10.06%、w1 +2.86%、w4 +21.06%；近期 8 回合 -2.58%（5 亏 3 赢），非-null keep 11 回合 ROI 14.66%（recent Δ+6.45pt；fail-open 保留 5 个近期 null 后 keep 16 回合 ROI 13.60%，投影 Δ+5.39pt），投影 w0 keep ROI 10.56%、w1 keep ROI 17.50%；top5/big 0。谁在卖=组织化捆绑买方高位派发；谁在买=被短期翻红吸引的散户；为什么可事前识别=fire 帧读 _blockBuyWalletBnbAll 全史聚合，零新键；失效边界=近期 8 回合含 3 个赢家（病毒2027 +40.35%、Declaude +12.73%、CHUD +10.14%），w1 DROP 桶为正 +2.86%；12 回合 null fail-open（含 BCASH +125.55%、蝴蝶羊你啊 +121.11% 等大赢家与 AGI +43.99% 等正票，null 组 ROI 31.45%）；阈值带窄：0.1363 起近期 DROP 转正（+0.44%），最近 keep PNUT(0.1213,+51.52%) 距阈 2.06%、BSC不打烊(0.1188,+50.70%) 距阈 4.0%；与 blockLiquidityMedBnb/其它因子相关低（0.15）。
- **拟落形式**：仅新增原子显式激活臂 + high_hold_retail.policy.factorCheckArmActivate 末位追加；trigger 腿/主包/其余类型零改动；category=participation；单测覆盖真值表/恰线/缺键 fail-open/门行三元组。
- **阈值说明**：阈值 0.1238（样本值=竹海飞人 0.1238/-23.71%）。0.1119/0.1188 桶 DROP 桶为正（+0.90%/+1.13%，含 PNUT 0.1213+51.52% 与 BSC不打烊 0.1188+50.70%）；0.1213 桶 19 回合 ROI -1.48%（含 PNUT）、0.1238 桶 17 回合 ROI -2.60%（保留 PNUT，纳入竹海）；0.1363 桶 16 回合 ROI -1.28%，但近期 DROP 转正 +0.44%（排除竹海）；有效带仅 0.1213–0.1238（窄）。

**静态证据（仅线索）**

- 全窗：DROP n=17（23.6%）胜率 41.18% / ROI -2.60% / 净额 -0.0883B / 成本 3.4B vs KEEP（非 null）n=43 ROI +42.96%；ΔROI +12.67pt（扫描口径）；null 12 回合 fail-open（null 组 ROI +31.45%）；置换 p=0.007（候选级置换 1000 次（全族 max-stat 未校准，仅排序参考））。
- T1/T2+：T1=17 回合（ROI -2.60%）/ T2+=0（本轮全 T1，见 §1）。
- 近期(w0+w1)：基线 24 回合 +8.21%；DROP n=8 / ROI -2.58% / 净额 -0.0412B vs KEEP（非 null）n=11 / ROI +14.66%；recent ΔROI +6.45pt（fail-open 保留 null 后投影 +5.39pt，keepWithNulls n=16 ROI +13.60%）。
- top5Drop=0 / bigWinnerDrop=0；近期 DROP 回合：CHUD(w0, +10.14%, v=0.1992)；Declaude(w0, +12.73%, v=0.223)；奶里奥(w0, -25.21%, v=0.1721)；TSLA1000(w0, -3.15%, v=0.1363)；竹海飞人(w0, -23.71%, v=0.1238)；病毒2027(w1, +40.35%, v=0.2079)；Hooke(w1, -4.74%, v=0.3254)；孤独小人(w1, -27.03%, v=0.1532)。
- 全窗 DROP 损益分解：亏损 10 回合 -0.3893B / 盈利 7 回合 +0.3010B。
- 投影（保留 null 的 fail-open 实际桶）：n=55 / 胜率 65.45% / ROI +40.45% / 净额 +4.4494B / 成本 11.0B；recent n=16 / ROI +13.60%。

| 窗口 | 基线回合 | 基线 ROI | DROP n | DROP 胜率 | DROP ROI | DROP 净额 | 门后 keep 回合 | 门后 keep ROI |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 14 | +4.71% | 5 | 40.00% | -5.84% | -0.0584B | 9 | +10.56% |
| w1 | 10 | +13.11% | 3 | 33.33% | +2.86% | +0.0171B | 7 | +17.50% |
| w2 | 14 | +8.89% | 3 | 0.00% | -18.84% | -0.1130B | 11 | +16.45% |
| w3 | 16 | +47.07% | 3 | 33.33% | -10.06% | -0.0604B | 13 | +60.25% |
| w4 | 18 | +61.45% | 3 | 100.00% | +21.06% | +0.1264B | 15 | +69.53% |

**阈值空档与邻阈稳定性**

| 阈值 | DROP n | DROP 胜率 | DROP ROI | DROP 净额 | ΔROI | 逐窗负 | 近期 DROP n/ROI | recent ΔROI | top5/big |
|---|---:|---:|---:|---:|---:|---:|---|---:|---:|
| 0.1119 | 21 | 42.86% | +0.90% | +0.0380B | +15.46pt | 2/5 | 8 / -2.58% | +6.45pt | 0/0 |
| 0.1188 | 20 | 45% | +1.13% | +0.0453B | +14.22pt | 2/5 | 8 / -2.58% | +6.45pt | 0/0 |
| 0.1213 | 19 | 42.11% | -1.48% | -0.0561B | +14.37pt | 3/5 | 8 / -2.58% | +6.45pt | 0/0 |
| 0.1238 | 17 | 41.18% | -2.60% | -0.0883B | +12.67pt | 3/5 | 8 / -2.58% | +6.45pt | 0/0 |
| 0.1363 | 16 | 43.75% | -1.28% | -0.0408B | +11.16pt | 3/5 | 7 / +0.44% | +3.25pt | 0/0 |
| 0.1485 | 15 | 46.67% | -1.15% | -0.0345B | +10.16pt | 3/5 | 6 / +1.04% | +2.13pt | 0/0 |

**风险与 flags**（threshold_cliff, recent_window_mixed, null_coverage, volume_drop）
- 近期 DROP 8 回合中 3 个正收益（病毒2027 +40.35%、Declaude +12.73%、CHUD +10.14%），w1 DROP 桶 ROI +2.86% 为正；近期收益为混合信号。
- 阈值带极窄（0.1213–0.1238，0.1363 即近期转正）；最近 keep PNUT(0.1213,+51.52%) 距阈 2.06%、BSC不打烊(0.1188,+50.70%) 距阈 4.0%。
- null 覆盖 12/72=16.7%（fail-open 保留 BCASH/蝴蝶羊你啊/AGI/百天讲坛等），null 组 ROI +31.45% 与基线相当；DROP 胜率 41.18%、ROI 仅 -2.60%。
- 缩量 23.6%；in-sample 线索；候选级置换 p≈0.007（1000 次，未做全族校正）；须五窗 A/B + 完整性三条全 0。

## 4. 备选 / Backlog 与高 ΔROI 降级清单

### 4.1 factorReview backlog（可解释但本轮未入选）

| 键 | 最佳侧 / 阈值 | DROP n / ROI | KEEP ROI | ΔROI | 近期 ΔROI | 逐窗负 | 主要 caveats |
|---|---|---:|---:|---:|---:|---|---|
| actNetBnb | low <= -0.053390327860515785 | 6 / -0.59% | +33.09% | +2.80pt | +2.11pt | 3/5 | 逐窗 DROP 负仅 3/5 |
| actSellers | high >= 4 | 6 / -5.64% | +33.55% | +3.26pt | +1.39pt | 2/4 | 逐窗 DROP 负仅 2/4 |
| actTotalBnb30s | low <= 0.14804287903562438 | 9 / -3.15% | +35.06% | +4.77pt | +1.43pt | 2/5 | 逐窗 DROP 负仅 2/5 |
| actTotalBnb60Ex15Buy | high >= 1.6897738000000004 | 4 / -7.06% | +32.48% | +2.19pt | +2.19pt | 2/3 | 中等偏薄 n=4（<6）；逐窗 DROP 负仅 2/3 |
| bundle2WalletBnbSharePct | low <= 22.26 | 4 / -10.18% | +32.67% | +2.38pt | +3.20pt | 2/3 | 中等偏薄 n=4（<6）；逐窗 DROP 负仅 2/3 |
| burstWaveBuyN | high >= 43 | 9 / -4.07% | +35.19% | +4.90pt | +2.00pt | 2/5 | 逐窗 DROP 负仅 2/5 |
| buyAmountCoreRatio | high >= 48.48 | 5 / -3.10% | +32.78% | +2.49pt | +1.43pt | 2/4 | 中等偏薄 n=5（<6）；邻近正收益 未央央(v=48.39,ROI 48.82%,距阈 0.186%)；逐窗 DROP 负仅 2/4 |
| chg10Pct | low <= -1.28 | 6 / -6.74% | +33.65% | +3.36pt | +2.60pt | 3/4 | 逐窗 DROP 负仅 3/4 |
| chg60Pct | low <= 1 | 5 / -7.85% | +33.13% | +2.84pt | +2.07pt | 3/5 | 中等偏薄 n=5（<6）；逐窗 DROP 负仅 3/5 |
| gmgnUserPct | low <= 14.87 | 5 / -1.63% | +32.67% | +2.38pt | +1.98pt | 3/4 | 中等偏薄 n=5（<6）；逐窗 DROP 负仅 3/4 |
| legPrePostBuyRatioPct | high >= 1303.26 | 5 / -8.16% | +31.02% | +0.73pt | +2.72pt | 3/3 | 中等偏薄 n=5（<6）；null 组 ROI +48.88%（fail-open 会保留正收益） |
| maxBlockDropPct | high >= 21.63088576109338 | 6 / -2.83% | +33.30% | +3.01pt | +1.53pt | 3/4 | 逐窗 DROP 负仅 3/4 |
| maxBlockRisePct | high >= 60.04 | 6 / -11.26% | +34.06% | +3.77pt | +1.30pt | 3/4 | 逐窗 DROP 负仅 3/4 |
| swingDirSwitchN | low <= 2 | 6 / -0.96% | +33.13% | +2.84pt | +1.43pt | 2/4 | 逐窗 DROP 负仅 2/4 |
| tradedBlkWin30s | low <= 1 | 4 / -4.57% | +32.34% | +2.05pt | +1.32pt | 2/3 | 中等偏薄 n=4（<6）；逐窗 DROP 负仅 2/3 |
| uniqueTraderCount | low <= 13 | 11 / -1.24% | +35.97% | +5.68pt | +1.33pt | 3/5 | 逐窗 DROP 负仅 3/5 |

### 4.2 高 ΔROI 但被硬伤/台账/悬崖降级的典型（factorReview rejected 摘选）

| 键 | 方向 / 阈值 | DROP n / ROI | ΔROI | 近期 ΔROI | 降级理由（硬伤） |
|---|---|---:|---:|---:|---|
| tradedBlkCountSinceFirstBigBuy05 | low <= 41 | 14 / -2.86% | +10.26pt | +9.48pt | 低侧最佳阈值 41 存在硬伤：阈值贴近大赢家 ISO13133(v=42,ROI 371.45%,距阈 2.439%)（DROP n=14 ROI -2.86% vs KEEP 40.55%，Δ10.26pt，近期 Δ9.48pt） |
| legMaxGapSec | low <= 3 | 14 / -2.72% | +4.49pt | +6.39pt | 低侧最佳阈值 3 存在硬伤：bigWinnerDrop=1（滚雪球 w4 +105.02%）（DROP n=14 ROI -2.72% vs KEEP 34.78%，Δ4.49pt，近期 Δ6.39pt） |
| actAvgTradeBnb | high >= 0.2001 | 6 / -11.78% | +5.77pt | +2.50pt | 高侧最佳阈值 0.2001 存在硬伤：阈值贴近大赢家 CHAINWORKS(v=0.198,ROI 276.12%,距阈 1.049%)（DROP n=6 ROI -11.78% vs KEEP 36.06%，Δ5.77pt，近期 Δ2.5pt） |
| maxCopyWalletHolderCircPct | high >= 5.206184601079898 | 8 / -3.77% | +4.25pt | +1.61pt | 高侧最佳阈值 5.206184601079898 存在硬伤：阈值贴近大赢家 CHAINWORKS(v=5.070026627276214,ROI 276.12%,距阈 2.615%)（DROP n=8 ROI -3.77% vs KEEP 34.54%，Δ4.25pt，近期 Δ1.61pt） |
| trendSlope | high >= 0.02132613275613404 | 7 / -8.13% | +4.13pt | +1.92pt | 高侧最佳阈值 0.02132613275613404 存在硬伤：阈值贴近大赢家 黑羊(v=0.021057821843756243,ROI 331.03%,距阈 1.258%)（DROP n=7 ROI -8.13% vs KEEP 34.42%，Δ4.13pt，近期 Δ1.92pt） |
| maxBlockBuyBnb | high >= 1.9132 | 10 / -2.58% | +5.30pt | +0.08pt | 高侧最佳阈值 1.9132 存在硬伤：台账 T317 续四 已否证：maxBlockBuyBnb>=2 拦 116 票净 +3.44B 属净伤害，别再提；近期窗口退化（recent DROP n=4 PnL 0.062471 ΔROI 0.08）（DROP n=10 ROI -2.58% vs KEEP 35.59%，Δ5.3pt，近期 Δ0.08pt） |
| max5sRisePct | high >= 85.59 | 4 / -3.98% | +2.01pt | +0.95pt | 高侧最佳阈值 85.59 存在硬伤：台账 T317 续四 已否证：max5sRisePct>=80 拦 178 票净 +6.44B 属净伤害，别再提（DROP n=4 ROI -3.98% vs KEEP 32.3%，Δ2.01pt，近期 Δ0.95pt） |
| trendTotalReturn | low <= -2.9293272353007405 | 5 / -6.40% | +2.73pt | +2.48pt | 低侧最佳阈值 -2.9293272353007405 存在硬伤：台账 T400 续 用户裁定排除（短龄票 2 点半/相位相关/小样本胖尾/多重检验），不建议重启；阈值贴近大赢家 夯(v=-2.619720977048845,ROI 286.99%,距阈 10.569%)（DROP n=5 ROI -6.4% vs KEEP 33.02%，Δ2.73pt，近期 Δ2.48pt） |
| priceMa60SlopePct | high >= 13.32 | 5 / -14.28% | +3.32pt | +1.53pt | 高侧最佳阈值 13.32 存在硬伤：近期 DROP n=1（<2）；阈值贴近大赢家 ISO13133(v=13.29,ROI 371.45%,距阈 0.225%)（DROP n=5 ROI -14.28% vs KEEP 33.61%，Δ3.32pt，近期 Δ1.53pt） |
| riseConcentrationPct | low <= 33.52 | 6 / -9.91% | +3.65pt | +0.02pt | 低侧最佳阈值 33.52 存在硬伤：近期窗口退化（recent DROP n=1 PnL 0.01535 ΔROI 0.02）；近期 DROP n=1（<2）（DROP n=6 ROI -9.91% vs KEEP 33.94%，Δ3.65pt，近期 Δ0.02pt） |
| firstPrice | low <= 0.000001968066763856662 | 1 / -32.81% | +0.88pt | +0.00pt | 低侧最佳阈值 0.000001968066763856662 存在硬伤：DROP 样本不足 n=1；近期窗口退化（recent DROP n=0 PnL 0 ΔROI 0）（DROP n=1 ROI -32.81% vs KEEP 31.17%，Δ0.88pt，近期 Δ0pt） |
| collectionPrice | low <= 0.000001968066763856662 | 1 / -32.81% | +0.88pt | +0.00pt | 低侧最佳阈值 0.000001968066763856662 存在硬伤：DROP 样本不足 n=1；近期窗口退化（recent DROP n=0 PnL 0 ΔROI 0）（DROP n=1 ROI -32.81% vs KEEP 31.17%，Δ0.88pt，近期 Δ0pt） |
| launchPrice | low <= 0.000001968066763856662 | 1 / -32.81% | +0.88pt | +0.00pt | 低侧最佳阈值 0.000001968066763856662 存在硬伤：DROP 样本不足 n=1；近期窗口退化（recent DROP n=0 PnL 0 ΔROI 0）（DROP n=1 ROI -32.81% vs KEEP 31.17%，Δ0.88pt，近期 Δ0pt） |

- 说明：`tradedBlkCountSinceFirstBigBuy05` 本轮低侧 <=41 DROP 14 / ROI -2.86% / 近期 8 回合 -9.99%（数据强），但阈值 41 距大赢家 ISO13133(v=42，+371.45%) 仅 2.44%，且 null 6 回合 fail-open 组 ROI +18.66%，与前轮同样 cliff 理由降级；若改阈值 40（ISO 距 5%）仍紧贴大赢家且近期最大亏损孤独小人/INUTILITY（值 43）恰好漏掉，不提案。
- `bundle4WalletPerWalletMedianBnb` 的扫描最优 0.1119 桶 DROP 桶为正（+0.90%），不适合直接提案；本轮以 0.1238 作为正式候选（见 §3.5）并披露窄阈值带与近期混合。
- `buyVolumeBnbSinceFirstBigBuy05` 最佳侧不满足 directionEligible（drop PnL 非负/覆盖不足），其 4.25 桶虽 DROP ROI -7.36% 但距 🧲(4.314,+43.03%) 仅 1.5% 且含小赢，降级不提案。

## 5. 非因子结构思路与全量留痕（improvementIdeas 摘录）

| id | 来源 / 类型 | 标题 | 裁决 | 理由 / 下一步 |
|---|---|---|---|---|
| LA-hhr-1 | sell_side / sell_leg_config | 卖侧：HHR 近期亏损回合的离场时机评估（downtrendStopA/B/stall 等） | backlog | 近期亏损回合 oc 反事实峰值多数很低（11 回合中 max600>=50 为 0），卖侧提前离场空间有限；卖侧改动与买侧门交互大，交卖侧专项/下一轮 |
| LA-hhr-2 | sell_side / sell_leg_config | 卖侧：利润回吐/锁利腿调整（profitLockExit） | rejected | 右尾依赖型类型，利润回吐是右尾保护成本；无静态证据支持收紧，改动可能砍掉毕业/大赢家 |
| LA-hhr-3 | loss_anatomy / criterion_change | HHR 重触发（T2+）限买/降额/砍单 | rejected | 本轮基线 HHR 72 回合全为 T1（无 T2+ 样本），按「多次触发配额不回退」纪律不砍 |
| LA-hhr-4 | policy_change / policy_change | 【额度备选】high_hold_retail cardQuota 1 → 0.5（半额）供 Lead/Boss 决策（非 A1 门臂候选） | backlog | 非 A1 收紧门臂正式候选；HHR 全窗为正且不可在无 A/B 下减仓；交 Lead/Boss 决策（不建议停用 active） |
| LA-hhr-5 | policy_change / policy_change | 五条正式候选的联合拦截投影（仅预测，禁叠加为单提案） | backlog | 多变量联合静态预测不作落地依据；各臂独立 A/B |
| LA-hhr-6 | policy_change / criterion_change | 重提 high_hold_peak_dry 阈值收紧（8→5 / 8→4） | rejected | 台账已否证：G-P-20261220-4（8→5）五窗 A/B overall -1.00pt/HHR -4.06pt；GD-P-1（8→4）overall -1.12pt/HHR -3.51pt；不重提 |
| LA-hhr-7 | loss_anatomy / criterion_change | 收紧既有臂 high_hold_gap90 阈值（maxTickGapAfter20TradesSec 90→60） | rejected | 全窗静态 DROP 桶为正（含 CHAINWORKS +276.12%、PNUT +51.52%、CALYPSO +15.51% 等，ROI +46.4%）；且 gate-injury 高误伤嫌疑（422 非 sole，ret300 均值 +3.2）；不收紧 |
| LA-hhr-8 | policy_change / gate_arm | 重复提交已落定/已激活臂（high_hold_anchor_whale_buy / high_hold_net_buy_negative 等）或同键共线臂 | rejected | 已落定并在新基线生效；本轮无新增证据支持改线或重复提交 |
| LA-hhr-9 | policy_change / policy_change | A2 误伤/放宽/拆门方向（与 A1 收紧独立） | rejected | 归属 A2 子流程，本轮不重复分析/不产冲突候选 |
| LA-hhr-10 | new_factor_code / new_factor_code | 新增 FA 因子键（sybil 簇卖出加速度 / 非簇真实买家广度 / 高位换手衰减） | backlog | 存量键已覆盖可解释亏损结构；新增 FA 键扩大实现/回测风险；如现有键 A/B 不足再立项 |
| LA-hhr-11 | factor_filter / gate_arm | famous 行为分组相关键（famousSwingBuyN / famousScalperBuyBnb 等）门控 | rejected | 按纪律 famous 行为分组为样本内纯观测键，不得入条件/门臂 |
| LA-hhr-12 | factor_filter / gate_arm | observation_only / excluded 键（market* 14 键、currentPrice 等）门控 | rejected | 红线：市场截面观察键不得用于门控（前视/截面风险）；excluded_key 不在 fire 因子快照 |
| LA-hhr-13 | factor_filter / gate_arm | 高 ΔROI 但 cliff / 薄样本 / 台账已否证键降级清单（maxBlockBuyBnb、max5sRisePct、trendTotalReturn、actAvgTradeBnb、tradedBlkCountSinceFirstBigBuy05、legMaxGapSec、maxCopyWalletHolderCircPct、tradedBlkChg10Pct、tradedBlkChg5Pct、trendSlope 等） | rejected | 逐一核对：maxBlockBuyBnb/max5sRisePct 台账 T317 续四已否证；trendTotalReturn T400 用户裁定排除；actAvgTradeBnb 距 CHAINWORKS 1.05%；tradedBlkCountSinceFirstBigBuy05 距 ISO13133 2.4%（本轮 41 阈值）/null 6 正收益；legMaxGapSec bigWinnerDrop=滚雪球 105%；maxCopyWalletHolderCircPct 距 CHAINWORKS 2.7% |
| LA-hhr-14 | policy_change / policy_change | 维护既有 HHR 已激活 15 臂不变（本轮只新增候选，不批量改已批准臂） | backlog | 保留现状；A2 可能在审既有臂放宽/拆门，A1 不与其冲突 |
| LA-hhr-15 | loss_anatomy / criterion_change | HHR 类型判据收紧 firstBlockBuySupplyPct <29 → <21.2 | backlog | DROP 仅 4 回合（薄样本）、近期仅 1 回合；改判据牵连 preFilter 并集/两层同文，不优先；留 backlog |
| LA-hhr-16 | loss_anatomy / criterion_change | HHR 类型判据分支收紧 maxBlockBuyWallets <15 → <11（收紧到 >=11 拒） | backlog | DROP 4 回合、近期 0 命中、含 1 正收益 +24.1%；薄样本；留 backlog |
| LA-hhr-17 | loss_anatomy / criterion_change | HHR 类型判据收紧 minMcap180s 下界 10 → >10.385 或高侧 >=16.17 | rejected | 低侧近期 DROP 为正（recent regression）；高侧 n=3 薄且非单调；不改判据 |
| LA-hhr-18 | loss_anatomy / criterion_change | HHR 类型判据分支收紧 maxBlockBuyCircPct <50 → <25.2 | rejected | 近期窗口退化（recent DROP ROI +3.49%、含正收益 +48.8%）；不改 |
| LA-hhr-19 | factor_filter / criterion_change | 收紧既有臂 high_hold_ma60_deep_fall 阈值 -15 → -9.5（前轮 P-20261221-hhr-2） | rejected | 近期窗口退化：recent DROP 仅 Declaude +12.73% 为正；且 BCASH big 大赢家 -9.11 仅 4% 安全距；不收紧 |
| LA-hhr-20 | factor_filter / gate_arm | 重提前轮候选 riseConcentrationPct <= 34.5（high_hold_slow_rise_leg） | rejected | 阈值收紧至 33.52 仍 recent n=1 为正；近期窗口退化（上轮 pre_ab 通过但未 A/B，本轮新基线不再成立） |
| LA-hhr-21 | factor_filter / gate_arm | 重提前轮候选 holderRecent4BlockNetChange >= 4（high_hold_recent_holder_inrush） | rejected | DROP 桶正 ROI（+0.92%）且近期 DROP 为正（+2.33%），过滤无正期望 |
| LA-hhr-22 | factor_filter / gate_arm | 重提前轮候选 maxBlockDropPct >= 21.5（high_hold_block_dump_history） | backlog | 可解释且近期负，但 DROP 6 薄、阈值贴近富贵羊(+19.76%) 与羊(21.12) 交界；留 backlog 可后续复核 |

- 全量 improvementIdeas 共 176 条（candidate 5 / backlog 24 / rejected 147），每条均带 factorMeaning/changeExplanation/staticSummary/staticEvidence（factor_filter 侧），candidate/backlog/rejected 全量留痕于 JSON 的 `improvementIdeas` / `backlog` / `rejected`。

## 6. 台账核对（未否证 / 已否证）

- **本轮候选核对**：`sybilClusterHolderCircPct` 在交易台账 T66/T72/T89 有「sybil 高=关联簇拉盘形状」历史反证（删 sybil<35 新增 14 票全亏均值 -24.6%）；前轮 HHR 为 backlog（18.7 桶 DROP 12/-0.61%，近期 Δ+3.63pt），本轮新基线 18.8 桶更强且无大赢家误伤；`blockLiquidityMedBnb` 前轮 0.1933 因 cliff 被拒，本轮上移 0.1988 后 3/3 窗负、近期 -6.23%；`tradedBlkChg20Pct` 前轮 -3.06 含大赢家 BCASH 被拒，本轮天然空档内 -8.0 后 6 回合全亏；`max10sDropPct` 前轮高侧 n=2 无信号，本轮低侧 9.15 近期 3 回合全亏；`bundle4WalletPerWalletMedianBnb` 前轮 0.1119 近期 DROP 为正被拒，本轮 0.1238 跌破近期负桶，但阈值带窄/近期混合已披露。
- **明确已否证/裁定排除（不重提）**：`maxBlockBuyBnb`、`max5sRisePct`（T317 续四 净伤害）、`trendTotalReturn`（T400 续 用户裁定排除）、`high_hold_peak_dry` 8→5/8→4（G-P-20261220-4 / GD-P-1 A/B 否决）、`high_hold_gap90` 90→60（全窗 DROP 桶为正且 gate-injury 高误伤）、famous 行为分组键（v18 样本内纯观测，纪律禁入门）、market* 14 观察键（红线）、A2 放宽/拆门方向（另子流程）。
- **前轮 5 候选在本基线状态**：hhr-1 `high_hold_net_buy_negative<=0` 已作为 T436 G1 落定并包含在本基线 15 臂内；hhr-2 ma60 -15→-9.5、hhr-3 riseConcentration<=34.5、hhr-4 maxBlockDrop>=21.5、hhr-5 holderRecent4>=4 在新基线均不成立（近期退化/DROP 转正，见 §4/§5），不重复提案。

## 7. 风险、局限与下一步

1. **仅静态 in-sample 线索**：所有候选 ΔROI/近期增益均基于 72 个已执行 HHR 回合；置换 p 为候选级 1000 次未做全族 max-stat 校正；必须走 skeptic pre_ab → 全局五窗引擎 A/B（共享对照、同提交同窗、完整性三条全 0）后才可判断。
2. **近期优先/远窗护栏**：按 2026-12-21 用户口径，w0 最高优先、w1 次之；投影中 A 把 w0 由 4.71%→9.57%、w1 由 13.11%→21.39%；D 把 w0→9.82%；G 把 w0→10.56%、w1→17.50%；但各候选在 w2~w4 仍有正 DROP 窗口（A w4 +25.42%、G w1 +2.86%/w4 +21.06%、D w2 +28.10% 等），A/B 须核对远窗回落 ≤ 护栏（不得用全窗掩盖近窗退化，也不得用远窗正收益掩盖单窗回落）。
3. **薄样本与尾部**：DROP n=6~17（C=6、B=7、D=8、A=11、G=17），近期 DROP n=2~8；A 距 big/top5 CHAINWORKS 5.85%、B 距 モエ 0.30%/CHAINWORKS 6.95%、C 距 BCASH 15.5%、D 距 未央央 5.68%、G 距 PNUT 2.06%；C 只覆盖 2/11 近期亏损，G 近期含 3 个正收益且阈值带窄（0.1238 有效，0.1363 起近期转正）；A/B/C/D/G 的 DROP 桶都存在少量正收益回吐（缩量 8%~24%），A/B 应以放行带整体 + 金狗/毕业单独对账。
4. **未做逐票离场腿重查询**：本轮仅本地 audit，未连 182 查 trades/SELL metadata；卖侧（downtrendStop/stall/profitLock）只以 oc 反事实提示无大回吐，未作为候选；卖侧专项另行评估。
5. **A2 并行独立**：A2（gate-injury 放宽/拆门）与本 A1 收紧候选不得合并到同一处理臂（流程红线）；同一 pointType 的 A1/A2 若冲突由 post_ab/Boss 裁决。
6. **下一步**：① Lead 合并 A1/A2 → skeptic pre_ab；② 选 3–5 条（建议优先 A、B、C，次选 D、G）走全局五窗引擎 A/B（对照 PT288/FP146/v175 新基线，不共享跨 pointType combo）；③ 完整性三条全 0 后按 w0/w1 主判据 + 远窗护栏自动决策/裁定；④ 落定后同步交易台账与当前最优策略，并更新单测（臂真值表/恰线/缺键 fail-open/门行三元组）。

## 8. 输出物与复现口径

- 完整 JSON：`strategy-loop-runs/loop-20261221-0237Z/findings/pointtype-high_hold_retail.json`（factorCoverage 316 扫描键 + 44 excludedFactors、factorReview 316、improvementIdeas 176、candidates 5、unionProjection、rejected/backlog）。
- 本报告：`strategy-loop-runs/loop-20261221-0237Z/findings/pointtype-high_hold_retail.md`。
- 读入口径：`analysis.json` + `audit/audit-0237-w0..w4.jsonl.gz` 的 `type==='high_hold_retail'` 记录（exec=true 72 条；因子值取 `tf`）；无本地/远程 DB 重查询、未修改仓库代码/注册表/策略包/台账。
