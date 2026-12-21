# mm_early_confirm · Track A1 收紧分析（loop-20261221-0018Z）

- 生成时间：2026-12-21T00:44:35.154Z
- 点类型：`mm_early_confirm`；版本：PT286 / FP144 / 主包 v175
- Track：`existing_pointtype_improvement` · subflow：`tighten`（A1 收紧，与 A2 放宽/拆门/豁免独立，不合并）
- 输入：`analysis.json`（PT286/FP144 新五窗基线）、`audit-0018-w0..w4.jsonl.gz`、`gate-injury-mm_early_confirm.json`（A2 只读）、注册表/因子门源码、台账/backlog/上一轮 findings（仅背景）
- 只读：未改代码/注册表/台账/库、未执行 git 写；不删除任何实验行

## 0. 本轮结论（TL;DR）

mm_early_confirm（PT286/FP144 新五窗基线）：全窗 104 回合 44 胜 42.31% / +5.1081B / ROI 24.56%；近期 w0/w1 27 回合 7 胜 25.93% / -0.0067B / ROI -0.12%（w0 15 回合 20% / -5.94%；w1 12 回合 33.33% / +7.15%）；右尾依赖：14 个大赢家(≥100%) +5.382B、非 big 90 回合 ROI -1.52%、T2+ 5 回合 0 胜 -16.6%。全因子覆盖 348 键=292 扫描+56 排除，292 键 factorReview 全审、improvementIdeas 321 条全留痕。按「原子单因子/近期优先/保护右尾」提出 4 条正式候选（均仅 mm_early_confirm policy 新增单条件显式激活臂、零新 FA 键、bigWinnerDrop=0/top5Drop=0）：#1 mm_early_post_peak_liq_high（postPeakLiqPct>=56.8；DROP 14/21.4%/-15.86%/-0.444B，近期 DROP 4/-21.19%，KEEP含null 90/+30.85%，4/5 窗负，p=0.01）；#2 mm_early_micro_bundle_single（microBundleBlockStreak>=1；DROP 11/36.4%/-8.86%/-0.195B，近期 DROP 2/-19.42%，Wn3/4，承接前轮 P-12）；#3 mm_early_first_block_share_high（firstBlockBuyAmountSharePct>=38.0，扫描 37.66 上移至自然空档避开 GEORGE 37.58；DROP 12/41.7%/-3.75%，近期 DROP 5/-18.26%，Δ+3.69pt）；#4 mm_early_block_liq_uniform（blockLiquidityCv<=0.423，弃扫描 0.438 避开 PQS 0.439 0.001 贴线；DROP 11/27.3%/-7.53%，近期 DROP 6/0%/-20.58%，Δ+3.79pt）。近期最强但右尾误伤重的 tinyBuySharePct60s<=6.67（近期 DROP 12/0%/-18.68%，Δ+14.84pt；但 bigWinnerDrop=2 PQS/马上有¥、缩量 47.1%、全窗 DROP ROI -0.62%）列 backlog；maxBlockDropPct/holderTrendCV/top2HolderSupplyPct/smart 族等列 rejected 并注明台账/边界伪信号理由。全部静态证据仅线索，须 skeptic pre_ab + 五窗引擎 A/B；与 A2 放宽/拆门独立。

## 1. 基线与近期健康度

| 范围 | n | 胜 | 胜率 | 净额 BNB | 成本 BNB | ROI | 中位 ROI | 均值赢 | 均值亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 全窗（5 窗） | 104 | 44 | 42.31% | 5.1081 | 20.8 | 24.56% | -5.72% | 82.61% | -18.01% |
| 近期 w0+w1 | 27 | 7 | 25.93% | -0.0067 | 5.4 | -0.12% | -8.94% | 48.81% | -17.25% |
| w0 | 15 | 3 | 20% | -0.1783 | 3 | -5.94% | -16.59% | 50.71% | -20.11% |
| w1 | 12 | 4 | 33.33% | 0.1716 | 2.4 | 7.15% | -4.21% | 47.38% | -12.97% |
| w2 | 16 | 6 | 37.5% | 0.1556 | 3.2 | 4.86% | -10.25% | 43.05% | -18.05% |
| w3 | 41 | 27 | 65.85% | 4.5796 | 8.2 | 55.85% | 13.9% | 94.87% | -19.41% |
| w4 | 20 | 4 | 20% | 0.3797 | 4 | 9.49% | -11.83% | 118.33% | -17.72% |

**近期弱判据**：recent(w0/w1) roiPct -0.12 < 15；recent(w0/w1) winRatePct 25.93 < 30。overall n=104≥30；但近期 w0/w1 合计 27 回合（w1=12、w0=15）且单窗 n=12~20，窗口级样本偏薄须披露（近期 DROP n 多为 2~6）

**右尾/集中度**：大赢家(≥100%) 14 回合 +5.3816B（占总净额 105.35%）；top5 净额 3.0307B（占 59.33%）；非 big 90 回合 n=90 / 胜30（33.33%）/ -0.2735B / ROI -1.52%。
**触次序**：T1 n=99 / 胜44（44.44%）/ 5.2741B / ROI 26.64%；T2+ n=5 / 胜0（0%）/ -0.166B / ROI -16.6%。

### 亏损解剖
- 近期 w0/w1 27 回合仅 7 胜（25.93%）ROI -0.12%（w0 15 回合 20% -5.94% / w1 12 回合 33.33% +7.15%），w0 为全窗最差；w0/w1 亏损集中在启动后无接力/被派发的票（CAIMAO -41.52%、树懒 -35.42%、HY -27.48%、丸子 -26.29%、SAFU -29.94% 等）
- 整体右尾依赖：14 个 ≥100% 大赢家合计 +5.382B（占总净额 105.4%），非 big 90 回合 -0.274B（ROI -1.52%）——近期缺少大赢家（recent ≥100% 仅 1 个 GEORGE +116.76% w1）导致近期收益转负
- T2+ 重触发 5 回合 0 胜 -16.6%（-0.166B），T1 99 回合 44.4% +26.64%（+5.274B）；亏损以 T1 为主（近期 w0）
- 胜率与盈亏比：均值赢 +82.61% vs 均值亏 -18.01%，中位 ROI -5.73%——多数票小亏，靠少数大赢家支撑；近期 20 回合亏损单笔成本 0.2B 固定
- 近期亏损票买点前共性（候选 drop 集合特征）：启动峰不明显（postPeakLiqPct 高 4 回合 0 胜为主）、均匀块无大买块（blockLiquidityCv 低 5 回合 0 胜）、首块买额占比过高（≥38 5 回合 1 胜 -18.26%）、小额多钱包捆绑块（2 回合 0 胜）

**top5 赢家（全保留）**：Nihao、喜羊羊、BWBF、DOGE、汤圆

**top12 赢家**：Nihao(w3 +402.96%/0.806B)、喜羊羊(w3 +354.72%/0.709B)、BWBF(w4 +264.17%/0.528B)、DOGE(w3 +258.92%/0.518B)、汤圆(w3 +234.56%/0.469B)、羴(w3 +169.69%/0.339B)、PQS(w3 +155.79%/0.312B)、wojak(w3 +147.33%/0.295B)、马上有¥(w3 +139.75%/0.28B)、CHAINWORKS(w4 +133.21%/0.266B)、GEORGE(w1 +116.76%/0.234B)、猫(w2 +107.65%/0.215B)

**bottom12 输家**：CAIMAO(w0 -41.52%/-0.083B)、Parity(w4 -40.99%/-0.082B)、BI(w3 -39.3%/-0.079B)、零(w3 -38.01%/-0.076B)、Chaingacha(w4 -37.06%/-0.074B)、树懒(w0 -35.42%/-0.071B)、HEARTBEAT(w2 -32.64%/-0.065B)、ONE(w2 -31.48%/-0.063B)、可可(w3 -31.42%/-0.063B)、SAFU(w1 -29.94%/-0.06B)、Arcadepad(w3 -29.77%/-0.06B)、HOLD(w2 -28.54%/-0.057B)

**近期最差 10**：CAIMAO(w0 -41.52%)、树懒(w0 -35.42%)、SAFU(w1 -29.94%)、HY(w1 -27.48%)、Runequest(w0 -26.3%)、丸子(w0 -26.29%)、皇堡(w0 -21.74%)、小胖(w0 -20.93%)、BTC(w0 -17.92%)、JINYANG(w0 -16.59%)

**近期最好 8**：GEORGE(w1 +116.76%)、BSC(w0 +79.37%)、方方羊(w0 +70.61%)、AGI(w1 +37.98%)、小牛(w1 +17.82%)、BIBI(w1 +16.98%)、ZSHEEP(w0 +2.15%)

**成交路径代理（oc 前瞻收益中位）**：赢家 medRet60 43.74% / medMax600 180.2%；输家 medRet60 -22.21% / medRet300 -33.9% / medMax600 13.56%；近期输家 medRet60 -27.21% / medMax600 9.11%。

> 说明：audit 记录不含卖出腿字段，本轮不做卖腿归因（A1 聚焦买侧收紧）；卖侧候选见 `OTHER-early-03`（T313 续二十三 已否证快止损/时间退出，不重提）。

## 2. 方法与全因子覆盖

- 全因子：348 键 = 292 扫描 + 56 排除（constant_value 38 / excluded_key 4 / observation_only 14）
- 扫描模式：thresholdMode=full / maxThresholdsPerKey=120 / masksTested=27008 / eligibleKeys=211 / directionEligibleSides=166 / candidatesTotalBeforeLimit=198（truncated=true）
- factorReview：292 条（每 scanned key 1 条，含 bestLow/bestHigh/逐窗/recent/top5/bigWinner/directionEligible/ledger/verdict/reason；无静默跳过）
- improvementIdeas：321 条（candidate 4 / backlog 10 / rejected 304 / needs_evidence 3）
- 因子口径：audit-0018 已成交 BUY 信号 fire 帧 `tf` 因子快照；ROI = 单回合 pnl/cost×100；DROP=命中拟拦规则组，KEEP=其余；近期主判据=w0/w1（baseline recent ROI -0.12% / 25.93%）。
- null/缺失处理：扫描 DROP/KEEP 仅统计非 null 行；引擎 fail-open 不拦 null。本报告对含缺失的候选同时列 `keep`（含 null，引擎口径）、`keepNonNull`（扫描口径）与 `nullGroup`，ΔROI 同时给扫描口径 `deltaRoiPt` 与引擎口径 `engineDeltaRoiPt`。
- 置换：analysis `permutationP` 为候选级 300 次置换（全族 max-stat 未校准）；本报告对未给 p 的候选另算 1000 次标签置换 `permutationPRaw`（保留 DROP n，未校准）并明示来源。**T427 在旧池全族 max-stat 校准得 p 0.16~0.90**，故一切静态仅线索，必须五窗引擎 A/B。
- 基线前置校验：新基线 104 回合对 P-7 6 原子臂阈值及既有共享臂 `mm_micro_bundle_streak>=3` / `mm_post_peak_dry<16` / `mm_uniform_buy_amount<=2.2∧count>=10` 命中数均=0，确认基线跑在 PT286/FP144 且 6 臂生效。

## 3. 正式候选（4 条，原子单因子单阈值显式激活臂，零新 FA 键）

| ID | 臂名 | 条件 | DROP（n/胜率/ROI/净额） | KEEP含null（n/胜率/ROI/净额） | ΔROI scan（engine） | 近期 DROP | 近期 KEEP | 近期 Δ | 逐窗DROP负 | top5/big | 置换p | 缩量 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A1-early-1 | `mm_early_post_peak_liq_high` | `postPeakLiqPct >= 56.8` | 14/21.43%/-15.86%/-0.444B | 90/45.56%/30.85%/5.552B | +5.49（engine 6.29） | 4/25%/-21.19%/-0.17B | 23/26.09%/3.54%/0.163B | +8.9pt | 4/5 | 0/0 | 0.01 | 13.5% |
| A1-early-2 | `mm_early_micro_bundle_single` | `microBundleBlockStreak >= 1` | 11/36.36%/-8.86%/-0.195B | 93/43.01%/28.51%/5.303B | +3.95（engine 3.95） | 2/0%/-19.42%/-0.078B | 25/28%/1.42%/0.071B | +1.54pt | 3/4 | 0/0 | 0.035 | 10.6% |
| A1-early-3 | `mm_early_first_block_share_high` | `firstBlockBuyAmountSharePct >= 38.0` | 12/41.67%/-3.75%/-0.09B | 92/42.39%/28.25%/5.198B | +3.69（engine 3.69） | 5/20%/-18.26%/-0.183B | 22/27.27%/4%/0.176B | +4.12pt | 3/4 | 0/0 | 0.0689 | 11.5% |
| A1-early-4 | `mm_early_block_liq_uniform` | `blockLiquidityCv <= 0.423` | 11/27.27%/-7.53%/-0.166B | 93/44.09%/28.35%/5.274B | +3.79（engine 3.79） | 6/0%/-20.58%/-0.247B | 21/33.33%/5.72%/0.24B | +5.84pt | 3/5 | 0/0 | 0.046 | 10.6% |

> 注：ΔROI 列=扫描口径（KEEP 非 null − 基线 24.56%），括号 engine=含 null fail-open KEEP − 基线；近期 Δ 为近期 KEEP_nonNull ROI − 基线近期 −0.12%（含 null 口径见各候选详情）。四条候选 `bigWinnerDrop=0`、`top5Drop=0`。

### A1-early-1 · mm_early_post_peak_liq_high（优先级 1）

**标题**：mm_early_confirm 新增显式激活臂 mm_early_post_peak_liq_high：postPeakLiqPct >= 56.8 拒

**改法**：在 factor-pre-buy-check.js 新增显式激活臂 mm_early_post_peak_liq_high（单条件 postPeakLiqPct >= 56.8；null/非有限数 fail-open 不命中），仅在 point-type-router.js 的 mm_early_confirm.policy.factorCheckArmActivate 末位追加；触发判据/主包/卖侧/其它类型零改动；零新 FA 键；bump FP/PT 版本并配单测。拦掉「启动峰不明显、逐秒均匀高成交」的早买票（近期占 4 回合全为负向/小正，整体 14 回合 21.4% 胜 -15.86%），放过有主导启动峰或峰值就在当下的票（含 18 个 null 好回合与 汤圆等大赢家）。

**机制**：早买确认在票龄约 4~10s 时介入，买点前的逐秒成交量若没有一枝独秀的启动峰、峰后各活跃秒成交额中位数仍达峰值秒的 ≥56.8%（流量在开头几秒均匀摊开，中位 currentVsLaunchPct≈116%、首块买额占比≈13% 已偏高、同块成对钱包买额占比≈90.7%），更像是成对钱包/多地址在持续均匀派发，缺乏集中主买把价格推出下一台阶；其 3 秒内确认成普通做市币的概率低，买后 60s 中位已 -17.0%（KEEP +0.5%），300s 中位 -43.0%（KEEP -16.9%）。拒绝这类无主导启动峰的均匀流量票，只保留有明确峰值/回调节奏的票。

**因子含义**：postPeakLiqPct（峰后流动性比 %，FA 既有键）：自首笔 tick 起逐秒统计成交额（买+卖 BNB，只累计首 600 秒），取峰值秒之后所有有成交秒的成交额中位数 ÷ 峰值秒成交额 ×100。高值=最大一波成交量并不突出、后续每秒都能维持峰值的相当比例（均匀持续成交，无主导启动波）；低值=峰值后迅速枯竭（已有激活臂 mm_post_peak_dry<16 拦）；null=峰值秒之后尚无任何成交秒（峰值就在当前买点秒，流动性正集中在此刻，属好形状）→ 键缺失/非有限数 fail-open 不拦。

**change 字段**：armName=mm_early_post_peak_liq_high；condition=postPeakLiqPct >= 56.8；threshold=56.8；conditionShape=atomic；conditionCount=1；independentClauseCount=1；files=src/market-analysis/factor-pre-buy-check.js, src/market-analysis/point-type-router.js；gateSimplicityCheck.ok=true。

**阈值说明**：仅 mm_early_confirm.policy.factorCheckArmActivate 新增 1 条原子显式激活臂（单因子单阈值）；触发判据/主包 P29/卖侧/其它类型零改动；零新 FA 键；键缺失/非有限数 fail-open；阈值 56.8 为 analysis 扫描高侧最优（candidate p=0.01）；56.8~67.4 平台均显著负（ROI -13%~-17%），唯一跳变在下方 56.59（汤圆 +234.56% 恰好 0.21 之下被保留）；若 skeptic 要求更大边界余量可改 57.72（DROP n=12/16.7%/-15.41%/-0.370B，近期 3 回合 0 胜 -28.97%，Δ+4.18pt）。

**静态证据（audit-0018 fire 帧，in-sample 线索）**

| 组 | n | 胜率 | ROI | 净额 BNB | 成本 BNB | 中位 ROI | 均值赢 | 均值亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| DROP | 14 | 21.43% | -15.86% | -0.4442 | 2.8 | -20.84% | 21.38% | -26.02% |
| KEEP（含 null，引擎） | 90 | 45.56% | 30.85% | 5.5523 | 18 | -3.23% | 87.09% | -16.21% |
| KEEP 非 null（扫描） | 72 | 43.06% | 30.05% | 4.3279 | 14.4 | -5.72% | — | — |
| NULL（fail-open） | 18 | 55.56% | 34.01% | 1.2244 | 3.6 | 11.37% | — | — |

ΔROI：扫描口径 +5.49pt / 引擎口径 +6.29pt；逐窗 DROP 净额负 4/5；T1 DROP 13/23.08%/-15.71%/-0.408B；T2+ DROP 1/0%/-17.92%/-0.036B；top5Drop=0；bigWinnerDrop=0；置换 p=0.01（analysis.json candidates 候选级置换 300 次（全族 max-stat 未校准））；缩量 13.5%。

**近期（w0/w1 主判据）**

- baseline：n=27 / 胜7（25.93%）/ -0.0067B / ROI -0.12%
- 近期 DROP：n=4 / 胜1（25%）/ -0.1696B / ROI -21.19%
- 近期 KEEP（含 null / 引擎）：n=23 / 胜6（26.09%）/ 0.1628B / ROI 3.54%；非 null：n=17 / 胜6（35.29%）/ 0.2985B / ROI 8.78%；null：n=6 / 胜0（0%）/ -0.1357B / ROI -11.31%
- 近期 ΔROI：扫描口径 +8.9pt / 引擎口径 +3.66pt；近期 DROP 负窗 2/2

**逐窗 DROP / KEEP（含 null） / baseline**

| 窗 | DROP n/胜率/ROI/净额 | KEEP n/胜率/ROI/净额 | baseline ROI | KEEP−baseline |
|---|---:|---:|---:|---:|
| w0 | 3/33.33%/-19.1%/-0.115B | 12/16.67%/-2.65%/-0.064B | -5.94% | +3.29pt |
| w1 | 1/0%/-27.48%/-0.055B | 11/36.36%/10.3%/0.227B | 7.15% | +3.15pt |
| w2 | 2/50%/6.69%/0.027B | 14/35.71%/4.6%/0.129B | 4.86% | -0.26pt |
| w3 | 5/20%/-12.97%/-0.13B | 36/72.22%/65.41%/4.709B | 55.85% | +9.56pt |
| w4 | 3/0%/-28.61%/-0.172B | 17/23.53%/16.22%/0.551B | 9.49% | +6.73pt |

**风险**
- 阈值 56.8 距大赢家汤圆(+234.56%)的 56.59 仅 0.21；阈值一旦低于 56.59 会把它纳入 DROP 使 DROP ROI 翻正（阈值边界敏感，须 A/B 验证）
- 与既有激活臂 mm_post_peak_dry(postPeakLiqPct<16) 同键两侧截断：中间带 [16,56.8) 保留，已核查中间带 KEEP_nonNull 72 回合 43.06%/+30.05% 与 null 18 回合 55.56%/+34.01% 均为正，无压扁中间段
- 覆盖 82.7%，18 个 null 回合 fail-open 保留：全窗 18 回合 55.56%/+34.01%（正向），但近期 6 回合 0 胜/-11.31%——近期 fail-open 组不占优（engine 近期 KEEP 含 null 23 回合 +3.54%，仍优于基线 -0.12%）
- 多重检验：analysis 候选级置换 p=0.01 为单候选 300 次未做全族 max-stat 校准（T427 教训：旧池全族校准 p 0.16~0.90）；须五窗引擎 A/B 确认
- 整体样本薄：DROP n=14、近期 DROP n=4（其中 1 小赢家 ZSHEEP +2.15%），近期结论受少数票影响

**Trade thesis**
- 为什么赚钱：保留的是「启动期有一波主导放量（或有峰后快速收敛）」的票——集中买盘/做市对手盘在启动秒完成定价、后续筹码有序释放，早买 3 秒确认成做市币后能吃到主升；被拒票的启动峰值不突出、流量均匀铺开，缺少把价格推上台阶的集中买盘。
- 对手方：被拒票的对手方是成对钱包/多地址的均匀持续派发方（买额同块成对占比中位 90.7%、首块买额占比 13.0%、currentVsLaunchPct 中位 116%）——他们把买单摊在高位、用均匀成交制造活跃假象，早买接盘后无人承接。
- 为什么亏：早买前提（3 秒内确认成普通做市币）未成立即触发 premise 失败离场；买后 60s 中位 -17.0%、max600 中位 17.1%（KEEP 48.9%），属于买入即被派发、几乎无反弹。
- 为什么可事前识别：postPeakLiqPct 只用买点前逐秒成交额计算（fire 帧现成 FA 键，无前视/无观察名单/零新键）；在买点前就能看到峰值秒与后续秒中位数的比值。
- 失效边界：若某票启动峰不明显但后续走出真主升（如汤圆 56.59 恰在阈值下沿），会被本臂拦掉；阈值对 56.59 边界极敏感；低活跃/成交稀薄的票峰后秒数少，postPeakLiqPct 可能偏高而误伤（但近期/全窗保留组为正）。
- 共线性：与 mm_post_peak_dry 同键另一尾；与 blockLiquidityCv 部分相关（drop 交叠 4/14）；与 blockLiquidityMedBnb/holderTrendSlope 正相关；与 P-7 6 原子臂键不重叠。
- 拟落形式：仅 mm_early_confirm policy 新增 1 条原子显式激活臂（factorCheckArmActivate 末位）；不进触发判据/主包；单测覆盖阈值、null fail-open、恰线 56.8 命中。

### A1-early-2 · mm_early_micro_bundle_single（优先级 2）

**标题**：mm_early_confirm 新增显式激活臂 mm_early_micro_bundle_single：microBundleBlockStreak >= 1 拒

**改法**：在 factor-pre-buy-check.js 新增显式激活臂 mm_early_micro_bundle_single（单条件 microBundleBlockStreak >= 1；null/非有限数 fail-open），仅在 mm_early_confirm.policy.factorCheckArmActivate 末位追加；既有共享臂 mm_micro_bundle_streak>=3 原样不动（其它类型零影响）；不改触发判据/主包/卖侧；零新 FA 键；bump FP/PT 并配单测。

**机制**：买点前已有至少 1 个「小额多钱包捆绑块」（同块 ≥6 个买入钱包 ∧ 每钱包买入额中位 ≤0.08 BNB）——即启动之初就出现批量钱包脚本按小额度同步扫单。被拦票中位 tradesPerSecSinceLaunch 3.82（KEEP 2.75）、actTotalBnb 3.82（KEEP 3.16）、earlyReturn 78.3%（KEEP 61.9%）、launchFirstWaveWallets 9（KEEP 7），呈现「多钱包齐买把量能撑高、价格快速拉起」的假活跃；买后 60s 中位 -25.4%（KEEP -0.2%）、300s 中位 -41.4%（KEEP -16.9%）。共享臂 mm_micro_bundle_streak 当前阈值 ≥3（连续 3 块）；本臂在早买类型把判定降到 ≥1（单块即拒），只影响 mm_early_confirm。

**因子含义**：microBundleBlockStreak（FA 既有键）：块号严格相邻（bn+1）的「小额多钱包块」最长连续数；小额多钱包块=同一区块内买入钱包数（wallet=sender||trader）≥6 ∧ 该块每钱包买入额中位 ≤0.08 BNB（FA 常量 MICRO_BUNDLE_LINES）。≥1=买点前出现过批量钱包脚本小额扫单块（哪怕只有 1 个块）；0=从未出现。键缺失/非有限数 fail-open。

**change 字段**：armName=mm_early_micro_bundle_single；condition=microBundleBlockStreak >= 1；threshold=1；conditionShape=atomic；conditionCount=1；independentClauseCount=1；files=src/market-analysis/factor-pre-buy-check.js, src/market-analysis/point-type-router.js；gateSimplicityCheck.ok=true。

**阈值说明**：仅 mm_early_confirm.policy.factorCheckArmActivate 新增 1 条原子显式激活臂（单因子单阈值）；触发判据/主包 P29/卖侧/其它类型零改动；零新 FA 键；键缺失/非有限数 fail-open；键在现行早买池仅取 0/1 两值（≥3 已被共享臂拦掉；≥2 无样本）；阈值即二值切分、无阈值悬崖。上一轮 P-20261220-12 同名候选（skeptic pre_ab approve_for_ab）在本轮新基线 PT286 复算仍成立。

**静态证据（audit-0018 fire 帧，in-sample 线索）**

| 组 | n | 胜率 | ROI | 净额 BNB | 成本 BNB | 中位 ROI | 均值赢 | 均值亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| DROP | 11 | 36.36% | -8.86% | -0.195 | 2.2 | -13.51% | 19.59% | -25.12% |
| KEEP（含 null，引擎） | 93 | 43.01% | 28.51% | 5.3031 | 18.6 | -5.39% | 88.91% | -17.07% |
| KEEP 非 null（扫描） | 93 | 43.01% | 28.51% | 5.3031 | 18.6 | -5.39% | — | — |

ΔROI：扫描口径 +3.95pt / 引擎口径 +3.95pt；逐窗 DROP 净额负 3/4；T1 DROP 10/40%/-7.96%/-0.159B；T2+ DROP 1/0%/-17.92%/-0.036B；top5Drop=0；bigWinnerDrop=0；置换 p=0.035（本报告候选级标签置换 1000 次（保留 DROP n，未做全族 max-stat 校准））；缩量 10.6%。

**近期（w0/w1 主判据）**

- baseline：n=27 / 胜7（25.93%）/ -0.0067B / ROI -0.12%
- 近期 DROP：n=2 / 胜0（0%）/ -0.0777B / ROI -19.42%
- 近期 KEEP（含 null / 引擎）：n=25 / 胜7（28%）/ 0.071B / ROI 1.42%
- 近期 ΔROI：扫描口径 +1.54pt / 引擎口径 +1.54pt；近期 DROP 负窗 1/1

**逐窗 DROP / KEEP（含 null） / baseline**

| 窗 | DROP n/胜率/ROI/净额 | KEEP n/胜率/ROI/净额 | baseline ROI | KEEP−baseline |
|---|---:|---:|---:|---:|
| w0 | 2/0%/-19.42%/-0.078B | 13/23.08%/-3.87%/-0.101B | -5.94% | +2.07pt |
| w1 | — | 12/33.33%/7.15%/0.172B | 7.15% | +0pt |
| w2 | 1/100%/27.51%/0.055B | 15/33.33%/3.35%/0.101B | 4.86% | -1.51pt |
| w3 | 6/33.33%/-9.45%/-0.113B | 35/71.43%/67.04%/4.693B | 55.85% | +11.19pt |
| w4 | 2/50%/-14.72%/-0.059B | 18/16.67%/12.18%/0.439B | 9.49% | +2.69pt |

**风险**
- 样本薄：DROP n=11（全窗 ROI -8.86%/-0.195B），近期 DROP n=2（w0 小胖 -20.93 / BTC -17.92）→ recent_thin_sample；w1 无命中
- 被拦 11 回合中仍有 4 张正收益票（PQB +27.51%、Qverix +35.49%、Chainwheel +11.54%、Moose +3.81%），合计小赢 +0.060B，存在误伤
- 与 mm_micro_bundle_streak 同键共线（仅阈值 3→1 早买专属）；若后续共享臂阈值调整需同步复核
- 低方差键在扫描中 eligibleForTopCandidates=false；候选级原样置换 p≈0.035（1000 次，未做全族校准），须五窗引擎 A/B

**Trade thesis**
- 为什么赚钱：放过的票没有出现脚本化小额多钱包同步扫单块，活跃度来自相对自然的买盘分布；被拒票的「每块有交易/多钱包」是做市机器人/工作室脚本堆出来的量能，一旦脚本停手或反向卖出，早买仓位直接暴露在集中抛压前。
- 对手方：被拒票对手方=批量脚本钱包群（同块 ≥6 钱包、每钱包中位 ≤0.08 BNB 的同步小额买入；案源 T383 能源币同批钱包后续同块 25 笔集体卖出）。
- 为什么亏：脚本在启动块用小额多钱包拉出「活跃」假象；早买确认在 1~3 秒后介入，脚本停止/同批钱包卖出→价格塌陷（买后 60s 中位 -25.4%、300s -41.4%），触发做市破位/止损离场。
- 为什么可事前识别：microBundleBlockStreak 完全由买点前 tick 的块级钱包数与人均买额算出（fire 帧 FA 键现成、无前视/无新键），区块链号与钱包归属在买点前已知。
- 失效边界：单块小额多钱包也可能是真实散户热票（4 张正收益误伤，最高 +35%）；若出现连续≥2 块会被共享臂覆盖、本臂主要抓单块；阈值不能再降到「同块钱包≥5 或中位≤0.10」（T383 记录会放进赢家）。
- 共线性：与 mm_micro_bundle_streak(>=3) 同键；与 microBundleBlockCount 同源（count≥1 同子集）；与 firstBlockBuyAmountSharePct/bundle2WalletBnbSharePct 部分相关（drop 交叠 3/11）；与 P-7 6 臂键不重叠。
- 拟落形式：仅 mm_early_confirm policy 新增 1 条原子显式激活臂；共享臂阈值不动；单测覆盖 streak 0/1/3 边界与缺失 fail-open。

### A1-early-3 · mm_early_first_block_share_high（优先级 3）

**标题**：mm_early_confirm 新增显式激活臂 mm_early_first_block_share_high：firstBlockBuyAmountSharePct >= 38 拒

**改法**：在 factor-pre-buy-check.js 新增显式激活臂 mm_early_first_block_share_high（单条件 firstBlockBuyAmountSharePct >= 38.0；null/非有限数 fail-open），仅追加进 mm_early_confirm.policy.factorCheckArmActivate；不激活 2-条件 arm mm_first_block_pump_fade（其需要 rise>=50∧share>=25，在早买池 DROP 含大赢家 马上有¥+139.75%、DROP ROI +4.27% 正，已实测不宜激活）；不改触发判据/主包/其它类型；零新 FA 键。

**机制**：早买票的累计买入额里首块（第一个成交块）占比 ≥38%——买盘高度前置，首块已经把价拉完、后续块买盘稀薄（被拦票中位 firstBlockBuySupplyPct 17.2% vs 保留 9.8%、首块最大单笔买额中位 1.18B vs 0.93B、bundle2WalletBnbSharePct 中位 94.4% vs 88.4%）。首块脉冲/成对钱包买完后，后续接力不足，早买 3 秒确认失败或直接回落：买后 300s 中位 -46.6%（保留 -16.9%）、max600 中位 26.6%（保留 46.6%）。

**因子含义**：firstBlockBuyAmountSharePct（FA 既有键）：首个成交块（blockNumber === firstBlockNumber）买入 BNB 总额 ÷ 截至买点的累计买入 BNB 总额 ×100（后续买入会摊薄该占比）。高值=首块吃掉绝大部分买盘、首块之后买入/流动性明显衰减；低值=后续块还在持续贡献买盘。无首块或总买入为 0 → null fail-open。

**change 字段**：armName=mm_early_first_block_share_high；condition=firstBlockBuyAmountSharePct >= 38.0；threshold=38；conditionShape=atomic；conditionCount=1；independentClauseCount=1；files=src/market-analysis/factor-pre-buy-check.js, src/market-analysis/point-type-router.js；gateSimplicityCheck.ok=true。

**阈值说明**：仅 mm_early_confirm.policy.factorCheckArmActivate 新增 1 条原子显式激活臂（单因子单阈值）；触发判据/主包 P29/卖侧/其它类型零改动；零新 FA 键；键缺失/非有限数 fail-open；analysis 扫描高侧最优阈值 37.66（DROP n=14/-4.27%/Δ+4.48pt）距大赢家 GEORGE(+116.76%) 的 37.58 仅 0.08；本提案刻意上移到自然空档 38.0（37.79→38.21 之间，GEORGE 边界余量 0.42），DROP n=12/41.7%/-3.75%/-0.090B、近期 5 回合 20%/-18.26%、Δ+3.69pt/近期 Δ+4.12pt，保留全部 top5/大赢家；代价是 w3 单窗 DROP ROI +11.25% 非负。若坚持扫描 37.66 需在 A/B 中接受贴线风险。

**静态证据（audit-0018 fire 帧，in-sample 线索）**

| 组 | n | 胜率 | ROI | 净额 BNB | 成本 BNB | 中位 ROI | 均值赢 | 均值亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| DROP | 12 | 41.67% | -3.75% | -0.09 | 2.4 | -9.45% | 24.57% | -23.98% |
| KEEP（含 null，引擎） | 92 | 42.39% | 28.25% | 5.1981 | 18.4 | -5.72% | 90.05% | -17.22% |
| KEEP 非 null（扫描） | 92 | 42.39% | 28.25% | 5.1981 | 18.4 | -5.72% | — | — |

ΔROI：扫描口径 +3.69pt / 引擎口径 +3.69pt；逐窗 DROP 净额负 3/4；T1 DROP 12/41.67%/-3.75%/-0.09B；T2+ DROP 0/—%/—%/0B；top5Drop=0；bigWinnerDrop=0；置换 p=0.0689（本报告候选级标签置换 1000 次（保留 DROP n，未做全族 max-stat 校准））；缩量 11.5%。

**近期（w0/w1 主判据）**

- baseline：n=27 / 胜7（25.93%）/ -0.0067B / ROI -0.12%
- 近期 DROP：n=5 / 胜1（20%）/ -0.1826B / ROI -18.26%
- 近期 KEEP（含 null / 引擎）：n=22 / 胜6（27.27%）/ 0.1759B / ROI 4%
- 近期 ΔROI：扫描口径 +4.12pt / 引擎口径 +4.12pt；近期 DROP 负窗 2/2

**逐窗 DROP / KEEP（含 null） / baseline**

| 窗 | DROP n/胜率/ROI/净额 | KEEP n/胜率/ROI/净额 | baseline ROI | KEEP−baseline |
|---|---:|---:|---:|---:|
| w0 | 4/25%/-15.34%/-0.123B | 11/18.18%/-2.53%/-0.056B | -5.94% | +3.41pt |
| w1 | 1/0%/-29.94%/-0.06B | 11/36.36%/10.52%/0.231B | 7.15% | +3.37pt |
| w2 | 2/50%/-4.98%/-0.02B | 14/35.71%/6.27%/0.175B | 4.86% | +1.41pt |
| w3 | 5/60%/11.25%/0.112B | 36/66.67%/62.04%/4.467B | 55.85% | +6.19pt |
| w4 | — | 20/20%/9.49%/0.38B | 9.49% | +0pt |

**风险**
- 阈值 37.66（扫描最优）贴大赢家 GEORGE 37.58 仅 0.08；本提案用 38.0 缓解但仍在 37.79~38.21 窄空档，且 37.9~40 的阈值曲线摆动（38.25 起 DROP ROI 接近 0，39.26 翻正）→ 阈值较脆
- 逐窗不稳定：w3 DROP ROI +11.25%（含 ¥+85.87%、牛回 +12.24%、奇思 +10.94% 三张小赢家），仅 3/5 窗负；近期样本薄：DROP n=5（w0 4 / w1 1）→ recent_thin_sample
- 全窗 DROP 净额仅 -0.090B（-3.75%），收益主要来自近期（w0 -15.34%、w1 -29.94%）
- 多重检验未校准（原样置换 p≈0.069，1000 次，未做全族校准）
- 与已落 P-7 mm_early_first_block_pump（firstBlockRiseFromLaunchPct>=71.84）键不同但同属首块形态族，需核对叠加拦截

**Trade thesis**
- 为什么赚钱：放过首块后仍有后续买盘接力摊薄的票——启动块只是一部分资金，后续块继续有真实买盘；被拒票首块买额占全部买入近四成、首块买入供应 17%（保留 9.8%），首块完成拉升后买盘递减，后续没有接力。与普通做市币已落地的 T334 mm_first_block_pump_fade 同机制（首块急拉后买盘衰减），本臂在早买确认用单因子 share 版本。
- 对手方：被拒票对手方=首块完成建仓/拉盘的早期买家（同块成对钱包占比 94.4%、首块单钱包最大买额 1.18B），他们在首块高位卖给后续追高者；早买确认在首块后 5~6s 介入正好当接盘方。
- 为什么亏：首块买盘衰减意味着边际买盘枯竭，早买 3 秒无法确认成普通做市币→premise 失败离场；买后 300s 中位 -46.6%、max600 仅 26.6%，几乎没有像样反弹。
- 为什么可事前识别：firstBlockBuyAmountSharePct 由首块买入额与累计买入额相除（fire 帧 FA 既有键，买点前可得、无前视、零新键）；首块与累计买入在 fire 帧同时已知。
- 失效边界：若某票首块占比高但后续其实有强主升（如 ¥ 85.87%、牛回 +12.24% 在 w3 被误拦），会损失；阈值对 GEORGE 这类大赢家边界极敏感；首块 buy 很强但后续接力正常的票可能被误杀。
- 共线性：与 firstBlockBuySupplyPct（触发判据）、firstBlockRiseFromLaunchPct（已激活 mm_early_first_block_pump >=71.84）、bundle2WalletBnbSharePct 部分共线（drop 中位 94.4% vs 88.4%）；与 postPeakLiqPct 交叠 3/14；与 blockLiquidityCv 交叠 1/12。
- 拟落形式：仅 mm_early_confirm policy 新增 1 条原子显式激活臂；单测覆盖阈值 38、null fail-open、恰线。

### A1-early-4 · mm_early_block_liq_uniform（优先级 4）

**标题**：mm_early_confirm 新增显式激活臂 mm_early_block_liq_uniform：blockLiquidityCv <= 0.423 拒

**改法**：在 factor-pre-buy-check.js 新增显式激活臂 mm_early_block_liq_uniform（单条件 blockLiquidityCv <= 0.423；null/非有限数 fail-open），仅追加进 mm_early_confirm.policy.factorCheckArmActivate；不改触发判据/主包/其它类型；零新 FA 键。扫描候选 0.438 距大赢家 PQS(+155.79%) 的 0.439 仅 0.001，故回退到 0.423（距 PQS 0.016，同处 0.35~0.438 全负平台）。

**机制**：买点前各「有交易块」的成交额（买+卖 BNB）变异系数极低（≤0.423）——每个块的成交额几乎一样（均匀小额刷量/逐块恒定量），没有一块出现像样的大额买盘或高潮。被拦票中位 maxBlockBuyBnb 0.79B（保留 1.0B）、tradesPerSec 2.66（保留 2.83）、buyCount60s 20（保留 17），每块成交额均一却无大资金进场；同时首块涨幅中位 49%（保留 42%）、当前涨幅并不低，属于「均匀小单把量能铺平，却没有主买接力」的弱结构：买后 60s 中位 -26.3%（保留 +0.5%）、max600 中位 7.3%（保留 46.6%），几乎无反弹。

**因子含义**：blockLiquidityCv（FA 既有键）：全史各「有交易块」买卖合计成交额（BNB）的总体变异系数（标准差 ÷ 均值，保留 3 位小数）；<2 个有交易块或均值 0 → null。低值=每个有交易块的成交额几乎相等（均匀、无爆量块）；高值=块间成交额差异大（有突出的大成交块/间隙）。键缺失/非有限数 fail-open。

**change 字段**：armName=mm_early_block_liq_uniform；condition=blockLiquidityCv <= 0.423；threshold=0.423；conditionShape=atomic；conditionCount=1；independentClauseCount=1；files=src/market-analysis/factor-pre-buy-check.js, src/market-analysis/point-type-router.js；gateSimplicityCheck.ok=true。

**阈值说明**：仅 mm_early_confirm.policy.factorCheckArmActivate 新增 1 条原子显式激活臂（单因子单阈值）；触发判据/主包 P29/卖侧/其它类型零改动；零新 FA 键；键缺失/非有限数 fail-open；扫描候选 0.438（DROP n=12/25%/-7.92%/Δ+4.23pt/Wn4/5）因距 PQS 0.439 仅 0.001 风险过大；本提案取扫描次优候选 0.423（DROP n=11/27.27%/-7.53%/-0.166B/Δ+3.79pt，近期 6 回合 0 胜 -20.58%/-0.247B，保留 21 回合 33.33%/+5.72%，Δ近期 +5.84pt）。0.38~0.438 整段低侧均为负（0.38 -3.18% / 0.4 -5.03% / 0.42 -6.93% / 0.423 -7.53% / 0.438 -7.92%），0.45 起因放进 PQS 等大赢家翻正。

**静态证据（audit-0018 fire 帧，in-sample 线索）**

| 组 | n | 胜率 | ROI | 净额 BNB | 成本 BNB | 中位 ROI | 均值赢 | 均值亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| DROP | 11 | 27.27% | -7.53% | -0.1657 | 2.2 | -13.57% | 22.21% | -18.68% |
| KEEP（含 null，引擎） | 93 | 44.09% | 28.35% | 5.2738 | 18.6 | -5.39% | 87.03% | -17.91% |
| KEEP 非 null（扫描） | 93 | 44.09% | 28.35% | 5.2738 | 18.6 | -5.39% | — | — |

ΔROI：扫描口径 +3.79pt / 引擎口径 +3.79pt；逐窗 DROP 净额负 3/5；T1 DROP 10/30%/-6.49%/-0.13B；T2+ DROP 1/0%/-17.92%/-0.036B；top5Drop=0；bigWinnerDrop=0；置换 p=0.046（本报告候选级标签置换 1000 次（保留 DROP n，未做全族 max-stat 校准））；缩量 10.6%。

**近期（w0/w1 主判据）**

- baseline：n=27 / 胜7（25.93%）/ -0.0067B / ROI -0.12%
- 近期 DROP：n=6 / 胜0（0%）/ -0.2469B / ROI -20.58%
- 近期 KEEP（含 null / 引擎）：n=21 / 胜7（33.33%）/ 0.2402B / ROI 5.72%
- 近期 ΔROI：扫描口径 +5.84pt / 引擎口径 +5.84pt；近期 DROP 负窗 2/2

**逐窗 DROP / KEEP（含 null） / baseline**

| 窗 | DROP n/胜率/ROI/净额 | KEEP n/胜率/ROI/净额 | baseline ROI | KEEP−baseline |
|---|---:|---:|---:|---:|
| w0 | 4/0%/-23.3%/-0.186B | 11/27.27%/0.37%/0.008B | -5.94% | +6.31pt |
| w1 | 2/0%/-15.13%/-0.061B | 10/40%/11.6%/0.232B | 7.15% | +4.45pt |
| w2 | 3/66.67%/13.63%/0.082B | 13/30.77%/2.84%/0.074B | 4.86% | -2.02pt |
| w3 | 1/100%/10.94%/0.022B | 40/65%/56.97%/4.558B | 55.85% | +1.12pt |
| w4 | 1/0%/-11.22%/-0.022B | 19/21.05%/10.58%/0.402B | 9.49% | +1.09pt |

**风险**
- 阈值边界仍靠近大赢家 PQS(+155.79%, 0.439) 0.016；0.438 候选仅 0.001 已弃用；须在 A/B 观察右尾
- 近期 DROP n=6（w0 4 回合 0 胜 -23.3% / w1 2 回合 0 胜 -15.13%）→ recent_thin_sample；全窗 DROP n=11
- 逐窗仅 3/5 窗负：w2 +13.63%（PQB+27.51、BPrice+28.18 两赢）、w3 +10.94%（奇思+10.94）正；w4 仅 1 回合 -11.22%
- 与 T427 旧池历史记录冲突：旧池 blockLiquidityCv 低侧（≤0.531 51 条）净额 +1.45B 为正（当时口径/池不同），新基线为 P-7 落定后 104 回合；属近期/新总体线索，须 A/B
- 机制与「好票流动性逐步均匀释放」的用户理念表面有张力——本臂拦的是「首 10 秒内每块成交额几乎一样且无大买块」的机械化均匀刷量，不是中后期的均匀释放；需 skeptic 复核
- 原样置换 p≈0.046（1000 次，未做全族校准）

**Trade thesis**
- 为什么赚钱：放过块成交额有明显起伏、出现过大额主买块的票——说明有像样资金愿意在单块集中买入；被拒票每块成交额几乎等量（CV≤0.423），没有哪一块出现大买单，是多钱包/脚本匀速小额把量能做平的形状，早买确认的 3 秒做市确认缺少真正的主买驱动。
- 对手方：被拒票对手方=匀速小额刷量/脚本（每块成交额均一、块内买单多而小、无大额买块）；买后 60s 即 -26% 中位，卖出方在启动后立刻出货。
- 为什么亏：无集中主买→价格无向上动量，早买 3 秒确认失败或买后直接阴跌（max600 中位仅 7.3%，几乎没有给反弹机会）。
- 为什么可事前识别：blockLiquidityCv 由买点前各块成交额直接算出（fire 帧 FA 既有键、无前视、零新键）。
- 失效边界：均匀块也可能是真实稳定成交/做市盘（PQB/BPrice/奇思等正收益被误拦；PQS 0.439 大赢家紧贴阈值）；旧池该因子低侧曾为正（T427），可能随市场周期翻转；阈值必须保持在 PQS 以下且不在 0.45+。
- 共线性：与 postPeakLiqPct 交叠 4/12；与 microBundleBlockStreak 交叠 2/12；与 maxBlockBuyBnb/blockLiquidityMedBnb 同族；与 P-7 6 臂键不重叠。
- 拟落形式：仅 mm_early_confirm policy 新增 1 条原子显式激活臂；单测覆盖阈值 0.423、null fail-open、恰线命中。

## 4. Backlog 与 Rejected 重点（含原因）

### 4.1 Backlog（不进本轮正式候选 / 未送 A/B）

| key / 来源 | 方向/阈值 | 证据摘要 | 原因/下一步 |
|---|---|---|---|
| tinyBuySharePct60s | ≤ 6.67 | DROP n=49/胜28.57%/ROI -0.62% (-0.061B) vs KEEP ROI 46.99%；近期 DROP 12/-18.68%、Δ 14.84pt；top5/big 0/2 | backlog（近期最强线索但右尾代价重：DROP n=49/28.57%/-0.62%/-0.061B vs KEEP 55/54.55%/+46.99%；近期 DROP 12 回合 0 胜 -18.68%/-0.448B 且 w0/w1 双窗 DROP 0 胜，近期 Δ +14.84pt；但 bigWinnerDrop=2（PQS 155.79%@0 / 马上有¥ 139.75%@4.76，均 w3）、缩量 47.1%、全窗 DROP ROI 仅 -0.62%、≤4 段全窗 ROI 还略正 +0.71%、7.69 处有 汤圆/CHAINWORKS/BWBF 大赢家悬崖 → tail_ris |
| athVsFloorPct | ≤ 91.49 | DROP n=16/胜31.25%/ROI -1.23% (-0.039B) vs KEEP ROI 29.25%；近期 DROP 2/-15.03%、Δ 1.19pt；top5/big 0/0 | backlog（ATH 仅较发行地板涨<1.91x=未走出行情；DROP n=16/31.3%/-1.23%/-0.039B，Wn4/5，top5/big=0，但 DROP ROI 仅 -1.23%、近期仅 2 回合 -15.03%（thin），且与已激活 mm_early_high_ath(>=150) 同键形成两侧截断，中间带 [91.5,150) 需另审 → backlog） |
| anchor15sMaxBuyBnb | ≥ 0.92468 | DROP n=5/胜20%/ROI -16.02% (-0.16B) vs KEEP ROI 26.61%；近期 DROP 2/-23.58%、Δ 1.87pt；top5/big 0/0 | backlog（单一大户 15s 内最大买入额过高=上方集中抛压；DROP n=5/20%/-16.02%/-0.160B，近期 2 回合 0 胜 -23.58%，Wn4/5，top5/big=0；样本薄 n=5/recent2 → thin_sample，需扩窗证据再排 A/B） |
| top3BundleClusterHoldCircPct | ≥ 92 | DROP n=11/胜18.18%/ROI -4.91% (-0.108B) vs KEEP ROI 28.04%；近期 DROP 6/-4.63%、Δ 1.28pt；top5/big 0/0 | backlog（前三大捆绑簇持仓占流通 ≥92%；DROP n=11/18.2%/-4.91%/-0.108B，Wn2/4 仅 2/4 窗负、近期 6 回合 -4.63%/Δ+1.28pt 偏弱 → backlog） |
| tradesPerSecSinceFirstBigBuy05 | ≤ 1.727 | DROP n=10/胜30%/ROI -1.41% (-0.028B) vs KEEP ROI 28.33%；近期 DROP 3/-12.56%、Δ 0.87pt；top5/big 0/0 | backlog：方向/近期/右尾均过线但机制与阈值未入本轮正式候选（余量/共线待复核）——low@1.727 DROP n=10 ROI -1.41% 近期 Δ0.87pt |
| riseLegTailJumpSharePct | ≤ 45.35 | DROP n=8/胜12.5%/ROI -10.93% (-0.175B) vs KEEP ROI 27.52%；近期 DROP 3/-2.01%、Δ 1.63pt；top5/big 0/0 | backlog（上涨腿尾段跳涨占比低；DROP n=8/12.5%/-10.93%/-0.175B，Wn4/5，top5/big=0，但近期 3 回合 33.3%/-2.01% 仅略负、近期 Δ +1.63pt 弱；覆盖 89.4%（11 空值）→ 近期证据不足，列 backlog） |
| gmgnUserPct | ≤ 4.77 | DROP n=6/胜33.33%/ROI -10.16% (-0.122B) vs KEEP ROI 26.68%；近期 DROP 2/-12.08%、Δ 0.95pt；top5/big 0/0 | backlog（与 tradesRouterPct low 5.12 为同一 6 回合子集（DROP n=6/33.3%/-10.16%/-0.122B，近期 2 回合 -12.08%）；GMGN 用户交易缺席；薄样本 + 与聚合路由族共线 → backlog） |
| tradesRouterPct | ≤ 5.12 | DROP n=6/胜33.33%/ROI -10.16% (-0.122B) vs KEEP ROI 26.68%；近期 DROP 2/-12.08%、Δ 0.95pt；top5/big 0/0 | backlog（聚合路由交易占比极低=无散户聚合器流量、多为直接/机器人；DROP n=6/33.3%/-10.16%/-0.122B，近期 2 回合 -12.08%，Wn3/4，top5/big=0；薄样本 n=6/recent2，与 gmgnUserPct 完全同子集，且与 T251b 路由方向存在张力 → backlog） |
| firstBlockBuyShare | ≤ 0.20621709345278114 | DROP n=6/胜33.33%/ROI -0.09% (-0.001B) vs KEEP ROI 26.07%；近期 DROP 3/-4.3%、Δ 0.52pt；top5/big 0/0 | backlog：方向/近期/右尾均过线但机制与阈值未入本轮正式候选（余量/共线待复核）——low@0.20621709345278114 DROP n=6 ROI -0.09% 近期 Δ0.52pt |

### 4.2 重点 Rejected（避免重提已否证方向）

- **maxBlockDropPct**（low ≤8.02）：阈值边界数据挖掘：≤6 +8.84%、≤8.02 -3.33%、≤9 +5.99%（Nihao +402.96% 在 8.098 恰好保住）；误伤 GEORGE；T427 旧池同侧为正 → 不立项
- **holderTrendCV**（high ≥0.566）：台账 T14 已否决同名同向；DROP ROI 仅 -0.11%、误伤大赢家 马上有¥(+139.75%)；仅近期 7 回合 -18.39% → 不重提
- **top1/top2HolderSupplyPct**（high 14.23 / low 5.71）：T302 creator 预留口径作废/实盘只计池内买家与回测不一致、处置待用户裁定；近期样本 2~5 回合 → 不重提
- **bundleClusterAmountRatio**（high ≥10.04）：用户裁定观察键（等额非捆绑必要条件）→ 不重提
- **bundleClusterSharePct**（low ≤27.1）：已被 bundleClusterHoldCircPct 替换的旧流量键；误伤大赢家 1 → 不重提
- **smartCopyWalletCircPct / smartBigPosRemainPct**（high）：smart 名单（GMGN 30d 快照）前视风险，T228/T411 记录不采用 → 不立项
- **buyAmountCoreRatio**（low ≤2.93 / high ≥11.3）：低侧误伤大赢家 1 且与已激活 mm_uniform_buy_amount(<=2.2∧count>=10) 同键同侧双阈值叠切；高侧近期无样本/两尾截断 → 不立项
- **highestPrice**（low）：绝对价格跨票尺度不可比 → 不立项
- **bundle4WalletPerWalletMedianBnb / launchPostFirstSecondMaxWalletBuyBnb / legPreGapBuyBnb / postSweepMedBlockBuyBnb**（—）：DROP n=1~3 样本极薄 → 观察/不立项
- **tradedBlkChg10Pct / trendCV / trendTotalReturn / holderTrendSlopeExSniper / holderFastDrawdown* / fallLeg* / FirstBigBuy08 家族**（—）：覆盖低(12.5%~65.4%)/样本薄/误伤大赢家/近期方向反 → 不立项
- **famous* / cheat* / 触发判据 10 键**（—）：famous 观测/名单前视、cheat 键恒 null、触发判据已含（收紧属 criterion_change）→ 不立项/不改判据

### 4.3 结构性/卖侧/判据思路（OTHER-early-*）

- **OTHER-early-01** [policy_change] verdict=backlog：mm_early_confirm 仓位半额（cardQuota 0.5）
  - 因子/键：config.pointTypes.cardQuota.mm_early_confirm；cardQuota 为点位类型卡牌额度（1=全额，0.5=半额），实验级配置不改策略代码/腿。
  - 改法：next-strategy 配置：config.pointTypes.cardQuota.mm_early_confirm=0.5；不改买卖腿/注册表/主包。
  - 判据/结论：backlog：前轮已提（P-early-2）；属仓位风险管理而非买点质量改进，本轮主攻 4 条原子门控；不单独占本轮 A/B 槽位
- **OTHER-early-02** [policy_change] verdict=rejected：mm_early_confirm 停用评估（active:false）
  - 因子/键：pointTypes.active.mm_early_confirm；pointType active 开关（注册表/实验级 pointTypes.active）：停用后信号回落后续类型门控/不交易本类型。
  - 改法：实验级停用：config.pointTypes.active.mm_early_confirm=false（不删有数据实验/不删代码/不改注册表）。
  - 判据/结论：不立项：全窗与 4/5 窗为正、右尾 14 大赢家贡献 5.382B；仅近期 27 回合弱样本，停用等于放弃该类型覆盖，优先门控收紧而非停用
- **OTHER-early-03** [sell_leg_config] verdict=rejected：mm_early_confirm 卖出侧快止损 / 60s 时间退出
  - 因子/键：sellLeg.fastStopLoss, sellLeg.timeExit60s；卖出腿配置（bypassDebounce/确认窗/触发条件）；非买侧因子。
  - 改法：需在策略包卖腿/引擎硬出口新增按 boughtByPointType==mm_early_confirm 的止损或时间退出；本轮不改卖侧。
  - 判据/结论：rejected：T313 续二十三 同类（做市币/早买快止损、时间退出）已否证且右尾代价大；premiseFailExit 已在确认失败时兜底；不重提
- **OTHER-early-04** [criterion_change] verdict=rejected：mm_early_confirm 触发判据逐子句收紧
  - 因子/键：triggerCondition；触发判据 12 子句（tokenAgeSec/actTotalBnb/tradesPerSecSinceLaunch/blockGapLe1Pct16/bundle2WalletBnbSharePct/firstBlockBuySupplyPct/launchBundleClusterSharePct/currentVsLaunchPct/tradedBlkCount/minMaxBlockSpan）；两层同文（主包 P29 腿 + 注册表）。
  - 改法：改判据需两层同文+age preFilter 并集+版本 bump+单测；与显式激活臂（触发后校验）语义不等价，会推迟触发/减量。
  - 判据/结论：rejected：T427 已证逐子句收紧无稳健亏损口袋（或切右尾/窗间反号）；本轮新基线也不把收紧触发判据作为候选，统一走 policy 显式激活臂
- **OTHER-early-05** [policy_change] verdict=rejected：早买确认帧补门 confirmGate=true（确认成立时再过统一门层）
  - 因子/键：mm_early_confirm.premise.confirmGate；premise.confirmGate（缺省 true；false=确认帧不过统一门层/因子过滤门臂）。
  - 改法：将 mm_early_confirm.premise.confirmGate 置 true 并在 _premiseConfirmGate 走统一门层；属引擎机制变更。
  - 判据/结论：rejected：用户裁定 T354 明确关闭，不反悔重提
- **OTHER-early-07** [criterion_change] verdict=rejected：进一步收紧已落 P-7 6 条原子臂阈值
  - 因子/键：P-7 6 atomic arms thresholds；6 臂分别用 launchFirstWaveWallets/firstBlockRiseFromLaunchPct/earlyReturn/launchMinVsFloorPct/blkNetBuyRatioPct/holdersExDust。
  - 改法：改 6 条既有臂常量阈值。
  - 判据/结论：rejected：已有 6 臂覆盖后，残余区间继续收紧均误伤大赢家或反而放大量能正票；保持 6 臂不动
- **OTHER-early-08** [new_factor_code] verdict=needs_evidence：上游新因子：早买前块级买盘集中度/重复钱包率
  - 因子/键：newFactor:early_block_buyer_concentration；拟新增 FA 键（非现有键）：买点前各块最大单钱包买额占比、跨块重复买入钱包率等。
  - 改法：需在 FourMemeFactorAggregator 新增写点（price/wallet 段）、_buildFactorMap 键、getFactorKeys、单测与新键白名单。
  - 判据/结论：needs_evidence：零新 FA 键优先原则下不立即立新因子；先 A/B 现有 blockLiquidityCv/microBundle 两臂，若方向成立再补因子解释机制
- **OTHER-early-10** [policy_change] verdict=needs_evidence：早买确认前提 timeoutSec 3s→2s
  - 因子/键：mm_early_confirm.premise.timeoutSec；premise.timeoutSec=买入后允许确认成立的时间上限（秒）；超时未确认=硬出口全清。
  - 改法：改 point-type-router.js mm_early_confirm.premise.timeoutSec 3→2；属引擎机制/注册表改动，需五窗 A/B。
  - 判据/结论：needs_evidence：缺逐 tick 确认时序证据，且右尾风险高；本轮不立候选
- **OTHER-early-11** [policy_change] verdict=rejected：既有门臂放宽/拆门/豁免（A2 误伤子流程）
  - 因子/键：mm_early_low_exact_sell, A2 injury_relax；见 A2 gate-injury-mm_early_confirm.json。
  - 改法：不属 A1 范围；不得与 A1 收紧候选合并到同一处理臂。
  - 判据/结论：out_of_scope：由 A2 独立产出与独立 A/B（流程规定同 pointType 收紧与放宽绝不合并）

### 4.4 台账/backlog/上一轮核对

- T14 holderTrendCV 门否决（2026-10-03，231 票） → 高 CV≠对倒、火热票高 CV 为常态、旧案全类每档翻负 → 本轮 holderTrendCV 高侧不重提（rejected）
- T293 tiny_buy_crowd / tinyBuySharePct60s（FP63→64，仅 steady/弱庄） → 既有臂拦高侧（≥75%），本轮低侧 6.67 与既有臂不冲突但右尾误伤 2 大赢家+缩量 47% → 列 backlog（tail_risk）
- T302 top2HolderSupplyPct（creator 预留口径作废待裁） → 实盘/虚拟只计池内买家与回测语义不一致，主结论作废、处置待用户裁定 → top1/top2HolderSupplyPct 不重提（rejected）
- T313 续二十三 做市币买入后快止损/止盈类否证 → 不重提快止损/60s 时间退出等卖侧方向（OTHER-early-03 rejected）
- T334 mm_first_block_pump_fade（普通做市币 2 条件臂 rise>=50∧share>=25） → 本轮实测对早买 104 回合 DROP ROI +4.27% 正、误伤马上有¥ → 不激活既有 2 条件臂；改为单因子 firstBlockBuyAmountSharePct>=38 候选
- T354 用户裁定 confirmGate=false → 不重提确认帧补门（OTHER-early-05 rejected）
- T368 豁免已回滚（豁全部门） → 本轮 A1 只做收紧/新增门，不触碰任何豁免（A2 负责且已回滚方向不重开）
- T383 mm_micro_bundle_streak>=3（做市系四类型共享，含早买） → 早买基线 104 回合已无 streak≥3；本轮候选 mm_early_micro_bundle_single >=1 为早买专属同键收紧，共享臂不动；与上一轮 P-20261220-12（skeptic approve_for_ab）同思路新基线复算
- T402 续三 mm_post_peak_dry（postPeakLiqPct<16，仅早买激活） → 同键低侧已激活；本轮候选高侧 >=56.8 为另一尾，已核查中间带 [16,56.8) KEEP 72 回合 +30.05% 与 null 18 回合 +34.01% 均正，无中间段压扁
- T427 mm_early_confirm T424b 五窗因子过滤分析（204 回合，全族 max-stat 校准 p 0.16~0.90） → 旧池无稳健口袋；其中 maxBlockDropPct 低侧旧池为正、blockLiquidityCv 低侧旧池为正 → 本轮 maxBlockDropPct 列 rejected；blockLiquidityCv 候选风险披露该历史冲突；本轮所有候选仍需引擎 A/B 且注意 multiple_testing
- T428 普通做市币 tinyBuySharePct60s<=5.45 线索 → 仅普通做市币 in-sample 线索，未落地；本轮早买低侧同键列 backlog
- T433 / PT285→PT286 P-7 6 原子臂拆分 → 6 条原子臂已落定并在新基线生效（104 回合经 104 条全部 0 命中校验）；本轮不再提任何多条件 OR 复合臂
- docs/strategy-loop-backlog.md（loop-20261220-1355Z 等） → G-P-4 否决、GD-IP-6 维持 mm_early_low_exact_sell、P-20261220-12 micro bundle 为下一轮候选、SELL-1/3 留档：本轮 A1 不重提已否证方向；仅承接 P-20261220-12 为候选 #2
- A2 产物 findings/gate-injury-mm_early_confirm.json（29 臂误伤审计） → A2 负责放宽/拆门/豁免，本轮 A1 新增加紧臂与之独立；同 pointType 收紧与放宽不合并同一处理臂（由 Lead 分别规划 A/B）

## 5. 因子审查全表（292 scanned keys，压缩）

> 完整 bestLow/bestHigh（含逐窗/近期/T1/T2+/置换 p/ledger）见 JSON `factorReview[]`；下表为逐键审计摘要。

**verdict 统计**：rejected 191 / no_signal 88 / backlog 9 / candidate 4。**排除键 56**（constant_value 38 / excluded_key 4 / observation_only 14）。

| key | 覆盖% | 唯一值 | bestLow (th / DROP n / DROP ROI / dirElig) | bestHigh (th / DROP n / DROP ROI / dirElig) | verdict | 原因摘要 |
|---|---:|---:|---|---|---|---|
| blockLiquidityCv | 100 | 93 | 0.642 / 57 / 2.41% / N | 0.92 / 3 / -10.94% / Y | candidate | candidate（本轮正式候选 #4）：拟落显式激活臂 mm_early_block_liq_uniform（仅 mm_early_confirm，零新 FA 键）——blockLiquidityCv ≤ 0.423；DROP n=11 胜率 27.27% ROI -7.53% (-0.165676B) vs KEE |
| firstBlockBuyAmountSharePct | 100 | 102 | 1.38 / 2 / 1.45% / N | 37.66 / 14 / -4.27% / Y | candidate | candidate（本轮正式候选 #3）：拟落显式激活臂 mm_early_first_block_share_high（仅 mm_early_confirm，零新 FA 键）——firstBlockBuyAmountSharePct ≥ 38；DROP n=12 胜率 41.67% ROI -3.75% (-0.09 |
| microBundleBlockStreak | 100 | 2 | 0 / 93 / 28.51% / N | 1 / 11 / -8.86% / Y | candidate | candidate（本轮正式候选 #2）：拟落显式激活臂 mm_early_micro_bundle_single（仅 mm_early_confirm，零新 FA 键）——microBundleBlockStreak ≥ 1；DROP n=11 胜率 36.36% ROI -8.86% (-0.195001B) vs |
| postPeakLiqPct | 82.7 | 86 | 16.82 / 2 / -3.07% / N | 56.8 / 14 / -15.86% / Y | candidate | candidate（本轮正式候选 #1）：拟落显式激活臂 mm_early_post_peak_liq_high（仅 mm_early_confirm，零新 FA 键）——postPeakLiqPct ≥ 56.8；DROP n=14 胜率 21.43% ROI -15.86% (-0.444181B) vs KEEP |
| anchor15sMaxBuyBnb | 100 | 90 | 0.22961908282457225 / 2 / -12.94% / Y | 0.92468 / 5 / -16.02% / Y | backlog | backlog（单一大户 15s 内最大买入额过高=上方集中抛压；DROP n=5/20%/-16.02%/-0.160B，近期 2 回合 0 胜 -23.58%，Wn4/5，top5/big=0；样本薄 n=5/recent2 → thin_sample，需扩窗证据再排 A/B） |
| athVsFloorPct | 100 | 104 | 91.49 / 16 / -1.23% / Y | 140.37 / 16 / 5.22% / N | backlog | backlog（ATH 仅较发行地板涨<1.91x=未走出行情；DROP n=16/31.3%/-1.23%/-0.039B，Wn4/5，top5/big=0，但 DROP ROI 仅 -1.23%、近期仅 2 回合 -15.03%（thin），且与已激活 mm_early_high_ath(>=150) 同键形成两侧 |
| firstBlockBuyShare | 100 | 104 | 0.20621709345278114 / 6 / -0.09% / Y | 0.8778954954339689 / 6 / 13.89% / N | backlog | backlog：方向/近期/右尾均过线但机制与阈值未入本轮正式候选（余量/共线待复核）——low@0.20621709345278114 DROP n=6 ROI -0.09% 近期 Δ0.52pt |
| gmgnUserPct | 100 | 98 | 4.77 / 6 / -10.16% / Y | 89.89 / 4 / 97.8% / N | backlog | backlog（与 tradesRouterPct low 5.12 为同一 6 回合子集（DROP n=6/33.3%/-10.16%/-0.122B，近期 2 回合 -12.08%）；GMGN 用户交易缺席；薄样本 + 与聚合路由族共线 → backlog） |
| riseLegTailJumpSharePct | 89.4 | 41 | 45.35 / 8 / -10.93% / Y | 70.12 / 70 / 22.26% / N | backlog | backlog（上涨腿尾段跳涨占比低；DROP n=8/12.5%/-10.93%/-0.175B，Wn4/5，top5/big=0，但近期 3 回合 33.3%/-2.01% 仅略负、近期 Δ +1.63pt 弱；覆盖 89.4%（11 空值）→ 近期证据不足，列 backlog） |
| tinyBuySharePct60s | 100 | 43 | 7.14 / 55 / 1.05% / N | 41.18 / 3 / 1.82% / N | backlog | backlog（近期最强线索但右尾代价重：DROP n=49/28.57%/-0.62%/-0.061B vs KEEP 55/54.55%/+46.99%；近期 DROP 12 回合 0 胜 -18.68%/-0.448B 且 w0/w1 双窗 DROP 0 胜，近期 Δ +14.84pt；但 bigWinnerDr |
| top3BundleClusterHoldCircPct | 100 | 90 | 24.4 / 1 / 16.98% / N | 92 / 11 / -4.91% / Y | backlog | backlog（前三大捆绑簇持仓占流通 ≥92%；DROP n=11/18.2%/-4.91%/-0.108B，Wn2/4 仅 2/4 窗负、近期 6 回合 -4.63%/Δ+1.28pt 偏弱 → backlog） |
| tradesPerSecSinceFirstBigBuy05 | 96.2 | 96 | 1.727 / 10 / -1.41% / Y | 2.824 / 54 / 6.14% / N | backlog | backlog：方向/近期/右尾均过线但机制与阈值未入本轮正式候选（余量/共线待复核）——low@1.727 DROP n=10 ROI -1.41% 近期 Δ0.87pt |
| tradesRouterPct | 100 | 100 | 5.12 / 6 / -10.16% / Y | 79.75 / 5 / 2.62% / N | backlog | backlog（聚合路由交易占比极低=无散户聚合器流量、多为直接/机器人；DROP n=6/33.3%/-10.16%/-0.122B，近期 2 回合 -12.08%，Wn3/4，top5/big=0；薄样本 n=6/recent2，与 gmgnUserPct 完全同子集，且与 T251b 路由方向存在张力 → bac |
| actAvgTradeBnb | 100 | 97 | 0.0943 / 3 / -3.51% / Y | 0.2752 / 4 / -15.65% / Y | rejected | rejected：DROP n=4、近期 1 回合 → 样本薄 |
| actBuyBnb | 100 | 104 | 1.8271542241715115 / 3 / 110.48% / N | 6.164356861813631 / 1 / -13.67% / Y | rejected | 台账关键词命中警戒(caution, mentions=11)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| actBuyers | 100 | 16 | 10 / 3 / 25.66% / N | 30 / 1 / -13.67% / Y | rejected | 台账关键词命中警戒(caution, mentions=3)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| actNetBnb | 100 | 104 | 0.37499899683080407 / 1 / 354.72% / N | 2.305977317877522 / 55 / 5.24% / N | rejected | 台账关键词命中警戒(caution, mentions=2)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| actNewTraders | 100 | 18 | 10 / 2 / 164.21% / N | 25 / 2 / -21.72% / Y | rejected | 台账关键词命中警戒(caution, mentions=13)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| actSellBnb | 100 | 83 | 0 / 22 / 17.4% / N | 3.2229554553113555 / 1 / -13.67% / Y | rejected | 台账关键词命中警戒(caution, mentions=19)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| actSellers | 100 | 12 | 0 / 22 / 17.4% / N | 10 / 2 / 66.83% / N | rejected | 台账关键词命中警戒(caution, mentions=3)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| actTotalBnb | 100 | 104 | 2.100683615315166 / 1 / 354.72% / N | 9.387312317124987 / 1 / -13.67% / Y | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| actTotalBnb15s | 100 | 104 | 5.216992836823313 / 94 / 13.55% / N | 10.60549874132728 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| actTotalBnb300s | 100 | 104 | 5.216992836823313 / 93 / 9.89% / N | 10.60549874132728 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| actTotalBnb30s | 100 | 104 | 3.9726068431543986 / 73 / 8.12% / N | 10.60549874132728 / 1 / -13.67% / Y | rejected | 台账关键词命中警戒(caution, mentions=39)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| actTotalBnb60Ex15 | 100 | 6 | 2.7297772882828726 / 103 / 21.35% / N | 1.3135081699364166 / 4 / 84.66% / N | rejected | 台账关键词命中警戒(caution, mentions=10)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| actTotalBnb60s | 100 | 104 | 5.216992836823313 / 93 / 9.89% / N | 10.60549874132728 / 1 / -13.67% / Y | rejected | 台账关键词命中警戒(caution, mentions=18)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| actTotalBnb90s | 100 | 104 | 5.216992836823313 / 93 / 9.89% / N | 10.60549874132728 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| actTraders | 100 | 17 | 10 / 1 / -26.3% / Y | 25 / 2 / -21.72% / Y | rejected | 台账关键词命中警戒(caution, mentions=16)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| actTradersPerBnb | 100 | 89 | 3.08 / 4 / -2.32% / Y | 10.41 / 1 / -13.44% / Y | rejected | DROP 样本薄（n=4<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| actTrades | 100 | 21 | 10 / 1 / -26.3% / Y | 46 / 1 / -13.67% / Y | rejected | 台账关键词命中警戒(caution, mentions=36)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| actTradesPerSec | 100 | 21 | 1 / 1 / -26.3% / Y | 4.6 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期 DROP 样本过薄（n=1） |
| actTradesPerSec30s | 100 | 22 | 0.3333 / 1 / -26.3% / Y | 1.6 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期 DROP 样本过薄（n=1） |
| age | 100 | 72 | 0.10833333333333334 / 57 / 3.5% / N | 0.27666666666666667 / 5 / 71.12% / N | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| anchorTickIsBuy | 100 | 2 | 0 / 12 / 32.55% / N | 1 / 92 / 23.52% / N | rejected | 台账关键词命中警戒(caution, mentions=47)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| bigBuyersCount | 100 | 13 | 2 / 1 / -11.63% / Y | 14 / 3 / 120.76% / N | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| bigHolderPresent | 100 | 3 | 0 / 102 / 25.23% / N | 1 / 2 / -9.62% / Y | rejected | DROP 样本薄（n=2<6）；唯一值少（3）；扫描不可达 top 候选（low_variance）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| bigHolderShare | 100 | 3 | 0 / 102 / 25.23% / N | 0.15371197538288922 / 2 / -9.62% / Y | rejected | DROP 样本薄（n=2<6）；唯一值少（3）；扫描不可达 top 候选（low_variance）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| bigHolderTotal | 100 | 3 | 0 / 102 / 25.23% / N | 1 / 2 / -9.62% / Y | rejected | DROP 样本薄（n=2<6）；唯一值少（3）；扫描不可达 top 候选（low_variance）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| blockGapLe1Pct16 | 100 | 15 | 80 / 5 / 56.55% / N | 100 / 3 / 28.21% / N | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| bundle2WalletBnbSharePct | 100 | 82 | 61.47 / 2 / -17.14% / Y | 99.66 / 21 / 25.29% / N | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| bundle2WalletBnbShareWin32Pct | 100 | 82 | 61.47 / 2 / -17.14% / Y | 99.66 / 21 / 25.29% / N | rejected | DROP 样本薄（n=2<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| bundle2WalletBnbShareWinPct | 100 | 82 | 61.47 / 2 / -17.14% / Y | 99.66 / 21 / 25.29% / N | rejected | DROP 样本薄（n=2<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| bundle4WalletPerWalletMedianBnb | 88.5 | 89 | 0.0644 / 5 / 9.38% / N | 0.3085 / 2 / -7.22% / Y | rejected | rejected（needs_evidence）：DROP n=2（1 胜 1 负，近期 2 回合）、覆盖 88.5%（12 空值）→ 样本薄；留档观察 |
| bundleBlockDensityPct | 87.5 | 20 | 33.33 / 11 / 5.91% / N | 83.33 / 11 / 28.85% / N | rejected | 台账关键词命中警戒(caution, mentions=27)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| bundleClusterAmountRatio | 100 | 101 | 0 / 2 / 25.8% / N | 10.042198586639914 / 10 / -6.77% / Y | rejected | rejected：用户裁定观察键（「等额非捆绑必要条件」）；高侧 10.04 DROP n=10/-6.77% 不因扫描命中重新立项 |
| bundleClusterHoldCircPct | 100 | 86 | 21.8 / 2 / 7.03% / N | 51.1 / 8 / -2.66% / Y | rejected | rejected：台账 caution（集中度/捆绑簇保证金族，T302/T311 实盘口径敏感）；高侧 51.1 DROP n=8/-2.66% 近期 3 回合 -6.61% 偏弱 → 不立项 |
| bundleClusterSameTrader | 100 | 12 | 16.7 / 4 / -20.36% / Y | 88.9 / 36 / 45.56% / N | rejected | DROP 样本薄（n=4<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| bundleClusterSharePct | 100 | 85 | 27.1 / 20 / -0.38% / Y | 51.1 / 2 / 138.2% / N | rejected | rejected：已被替换的旧流量口径键（bundleClusterHoldCircPct 替代，台账注）；低侧 27.1 DROP n=20/-0.38% 且误伤大赢家 1 → 不重提 |
| bundledAvgTradeBnb300 | 100 | 101 | 0.1425 / 4 / -11.78% / Y | 0.3871 / 2 / 36.39% / N | rejected | DROP 样本薄（n=4<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| bundledEffBuyers300 | 100 | 18 | 15 / 72 / 9.6% / N | 28 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| buyAmountCoreRatio | 100 | 91 | 2.93 / 20 / -2.49% / Y | 11.3 / 7 / -16.26% / Y | rejected | rejected：低侧 2.93 误伤大赢家 1（咪咪仙人 +103.96%）且与已激活共享臂 mm_uniform_buy_amount（<=2.2 ∧ coreN>=10）同键同侧共线（再加 2.2~2.93 属双阈值叠切，T317 续四/前轮已否决 bigWinnerDrop>0）；高侧 11.3 近期无样本（r |
| buyCount | 100 | 22 | 10 / 1 / -26.3% / Y | 42 / 1 / 16.98% / N | rejected | DROP 样本薄（n=1<6）；近期 DROP 样本过薄（n=1） |
| buyCount60s | 100 | 21 | 10 / 1 / -26.3% / Y | 42 / 1 / 16.98% / N | rejected | DROP 样本薄（n=1<6）；近期 DROP 样本过薄（n=1） |
| buyVolumeBnb | 100 | 104 | 4.030571899132012 / 94 / 9.34% / N | 7.382543286015929 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| buyVolumeBnbExSybil | 100 | 104 | 3.0633804481208284 / 69 / 6.21% / N | 6.581934407009904 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| buyVolumeBnbSinceFirstBigBuy05 | 96.2 | 100 | 3.9034 / 88 / 10.38% / N | 7.3825 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.78%）：仅少亏不构成正期望 |
| buyVolumeBnbSinceFirstBigBuy08 | 65.4 | 68 | 1.6585 / 4 / -4.06% / Y | 7.3825 / 1 / -13.67% / Y | rejected | rejected：覆盖 65.4% 低 + 样本 ≤4 → 证据不足 |
| chg10Pct | 100 | 104 | 8.73 / 1 / 354.72% / N | 110.1 / 3 / -0.04% / Y | rejected | 台账关键词命中警戒(caution, mentions=11)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| chg300Pct | 100 | 104 | 32.45 / 1 / -10.63% / Y | 132.64 / 1 / 78.47% / N | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| chg30Pct | 100 | 104 | 32.45 / 2 / 172.05% / N | 132.64 / 1 / 78.47% / N | rejected | 台账关键词命中警戒(caution, mentions=48)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| chg3Pct | 100 | 103 | -15.61 / 1 / -8.94% / Y | 51.82 / 6 / 18.51% / N | rejected | rejected：DROP n=1 → 样本极薄 |
| chg5Pct | 100 | 104 | -4.01 / 3 / 106.53% / N | 24.51 / 75 / 9.35% / N | rejected | 台账关键词命中警戒(caution, mentions=37)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| chg60Pct | 100 | 104 | 32.45 / 1 / -10.63% / Y | 132.64 / 1 / 78.47% / N | rejected | 台账关键词命中警戒(caution, mentions=11)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| collectionPrice | 100 | 104 | 0.0000025430440862538537 / 6 / 59.26% / N | 0.000003894533332484976 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| crashSpeedPctPerSec | 100 | 32 | -5.103162563749705 / 3 / -3.25% / Y | -0.32187601375086416 / 76 / 17.68% / N | rejected | rejected：DROP n=3 → 样本薄 |
| crowdWallets30s | 100 | 20 | 9 / 3 / 16.92% / N | 38 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| currentVsFloorPct | 100 | 104 | 80.63 / 2 / 18.74% / N | 132.88 / 16 / 12.51% / N | rejected | 台账关键词命中警戒(caution, mentions=7)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| currentVsLaunchPct | 100 | 104 | 80.63 / 2 / 18.74% / N | 132.88 / 16 / 12.51% / N | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| dipPreHighMcap | 36.5 | 38 | 11.0792 / 23 / 14.66% / N | 13.6981 / 2 / -11.3% / Y | rejected | rejected：覆盖 36.5% 低 + DROP n=2 → 样本薄 |
| drawdownFromHighest | 100 | 32 | -15.309487691249114 / 3 / -3.25% / Y | -1.4967234639415186 / 77 / 17.11% / N | rejected | rejected：DROP n=3、ledger caution → 样本薄 |
| earlyReturn | 100 | 104 | 32.45065472381323 / 1 / -10.63% / Y | 132.63964691506672 / 1 / 78.47% / N | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| evenClusterHoldCircPct | 100 | 32 | 2.3 / 72 / 18.7% / N | 31.8 / 8 / 22.08% / N | rejected | 台账关键词命中警戒(caution, mentions=7)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| fallLegDepthPct | 10.6 | 11 | 10.45 / 8 / 36.69% / N | 17.26 / 2 / -7.29% / Y | rejected | rejected：覆盖 10.6%、DROP n=2 → 样本极薄 |
| fallLegDepthPctFlex | 3.8 | 4 | 8.34 / 1 / -9.86% / Y | 17.26 / 2 / -7.29% / Y | rejected | rejected：覆盖 3.8%、DROP n=2/1 → 样本极薄 |
| fallLegMaxDrop3sPct | 10.6 | 11 | 10.45 / 8 / 36.69% / N | 19.81 / 2 / -7.29% / Y | rejected | rejected：覆盖 10.6%、DROP n=2 → 样本极薄 |
| fallLegSec | 79.8 | 12 | 3 / 80 / 22.38% / N | 3.6 / 2 / 62.14% / N | rejected | 台账关键词命中警戒(caution, mentions=50)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| famousBuySharePct | 100 | 28 | 19.5 / 103 / 20.88% / N | 5.5 / 24 / 12.67% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousCopyWalletCircPct | 100 | 26 | 10.87751495580232 / 95 / 17.75% / N | 15.566995668040754 / 2 / -25.42% / Y | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousCopyWalletSupplyPct | 100 | 26 | 3.398244771257666 / 95 / 17.75% / N | 4.736789099802152 / 3 / 8.68% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousEarlyBuySharePct | 100 | 24 | 19.5 / 103 / 20.88% / N | 5.5 / 22 / 15.42% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousFollowSlotMaxWallets | 100 | 14 | 4 / 85 / 24.4% / N | 11 / 5 / -16.05% / Y | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousHolderBuyBnb | 100 | 3 | 0 / 102 / 25.38% / N | 0.1986 / 2 / -17.2% / Y | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousHolderBuyN | 100 | 2 | 0 / 102 / 25.38% / N | 1 / 2 / -17.2% / Y | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousHolderHoldSharePct | 100 | 3 | 0 / 102 / 25.38% / N | 9.53 / 2 / -17.2% / Y | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousHolderSinceBuySec | 1.9 | 2 | 2.1 / 1 / -13.47% / N | 3.4 / 1 / -20.93% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousHoldSharePct | 100 | 26 | 10.88 / 95 / 17.75% / N | 15.57 / 3 / 32.16% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousLifetimeBuyBnb | 100 | 26 | 0.6979607117021361 / 102 / 21.04% / N | 0.8514 / 1 / 4.82% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousLifetimeBuyN | 100 | 3 | 0 / 77 / 21.75% / N | 2 / 1 / 147.33% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousPartialBuyBnb | 100 | 6 | 0 / 99 / 18.61% / N | 0.8514 / 1 / 4.82% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousPartialBuyN | 100 | 2 | 0 / 99 / 18.61% / N | 1 / 5 / 142.33% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousPartialHoldSharePct | 100 | 5 | 0 / 100 / 18.47% / N | 15.57 / 2 / -25.42% / Y | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousPartialSinceBuySec | 4.8 | 5 | 4.5 / 3 / -15.34% / Y | 13.1 / 1 / 402.96% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousParticipantWallets | 100 | 3 | 1 / 103 / 23.37% / N | 2 / 1 / 147.33% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousScalperBuyBnb | 100 | 11 | 0.414 / 102 / 22.89% / N | 0.594 / 1 / 72.41% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousScalperBuyN | 100 | 2 | 0 / 91 / 26.1% / N | 1 / 13 / 13.75% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousScalperHoldSharePct | 100 | 13 | 13.71 / 103 / 23.37% / N | 6.52 / 10 / 6.83% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousScalperSinceBuySec | 12.5 | 12 | 0.7 / 1 / -25.19% / N | 1.1 / 11 / 4.38% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousSellPendingSec | 2.9 | 3 | 2 / 2 / -11.29% / Y | 2 / 2 / 187.78% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousSwingBuyBnb | 100 | 9 | 0.2468 / 101 / 23.84% / N | 0.3465 / 2 / -0.79% / Y | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousSwingBuyN | 100 | 2 | 0 / 96 / 24.83% / N | 1 / 8 / 21.28% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| famousSwingHoldSharePct | 100 | 9 | 10.88 / 102 / 23.65% / N | 14.17 / 1 / -5.39% / Y | rejected | rejected：famous 行为分组观测键（v18 四窗样本内统计产物、存在前视风险）+ DROP n=1 → 不立项 |
| famousSwingSinceBuySec | 7.7 | 7 | 1.1 / 5 / 4.32% / N | 5 / 2 / 0.66% / N | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| firstBlockBuyMaxWalletBnb | 100 | 88 | 0.1362 / 3 / -3.11% / Y | 0.7 / 10 / 5.41% / N | rejected | DROP 样本薄（n=3<6）；近期窗口退化（recent ΔROI -0.66pt ≤ 0）；近期 KEEP ROI 仍为负（-0.78%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| firstBlockBuySupplyPct | 100 | 103 | 0.3895 / 2 / 1.45% / N | 19.1835 / 3 / -15.79% / Y | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| firstBlockBuyTotalBnb | 100 | 101 | 0.0299 / 2 / 1.45% / N | 1.3 / 3 / -15.79% / Y | rejected | DROP 样本薄（n=3<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| firstBlockRiseFromLaunchPct | 100 | 102 | 0.32 / 1 / 16.98% / N | 70.83 / 1 / 37.98% / N | rejected | 台账关键词命中警戒(caution, mentions=10)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| firstPrice | 100 | 104 | 0.0000025430440862538537 / 6 / 59.26% / N | 0.000003894533332484976 / 1 / -13.67% / Y | rejected | 台账关键词命中警戒(caution, mentions=22)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| graduationProgress | 100 | 104 | 0.10195821639768074 / 20 / 3.76% / N | 0.24666631782385548 / 1 / -13.67% / Y | rejected | 台账关键词命中警戒(caution, mentions=7)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| highestPrice | 100 | 104 | 0.000004707887287029034 / 17 / -5.34% / Y | 0.00000602134590280375 / 10 / 2.09% / N | rejected | rejected：绝对价格键跨票/跨期尺度不可比（无经济含义）；低侧 4.7e-6 DROP n=17 阈值任意且 ledger caution → 不立项 |
| holderFastDrawdownAbs | 18.3 | 4 | 1 / 12 / 78.4% / N | 3 / 4 / -23.91% / Y | rejected | rejected：覆盖 18.3%、DROP n=4、近期 Δ 为负（-13.26）→ 不立项 |
| holderFastDrawdownDropBlocks | 18.3 | 3 | 1 / 9 / 17.74% / N | 3 / 6 / 33.12% / N | rejected | 台账关键词命中警戒(caution, mentions=4)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| holderFastDrawdownReboundJump | 18.3 | 4 | 2 / 9 / 93.12% / N | 4 / 2 / -12.44% / Y | rejected | rejected：覆盖 18.3%、DROP n=2、近期 Δ -13.32 → 不立项 |
| holderFastDrawdownRecoveryBlocks | 18.3 | 4 | 2 / 10 / 16.69% / N | 4 / 4 / -16.96% / Y | rejected | rejected：覆盖 18.3%、DROP n=4、近期 Δ -13.4 → 不立项 |
| holderTrendConsecutiveDecreases | 100 | 3 | 0 / 98 / 24.02% / N | 2 / 1 / -2.48% / Y | rejected | DROP 样本薄（n=1<6）；唯一值少（3）；扫描不可达 top 候选（low_variance）；近期 KEEP ROI 仍为负（-0.03%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| holderTrendCV | 100 | 104 | 0.07713080907803255 / 1 / 354.72% / N | 0.566316224265578 / 19 / -0.11% / Y | rejected | rejected：台账 T14 已否决同名同向（高 CV≠对倒；火热票 holder 快速涌入本身就是高 CV，旧案全类每档翻负）；本轮高侧 0.566 DROP n=19 仅 -0.11%/-0.004B（几近零）、仍误伤大赢家 马上有¥(+139.75%)，仅近期 7 回合 0 胜 -18.39% → 不重提 |
| holderTrendRecentDecreaseCount | 100 | 3 | 0 / 76 / 16.8% / N | 2 / 2 / -10.2% / Y | rejected | rejected：低方差、DROP n=2 → 样本薄 |
| holderTrendRecentDecreaseRatio | 100 | 3 | 0 / 76 / 16.8% / N | 0.5 / 2 / -10.2% / Y | rejected | rejected：低方差、DROP n=2 → 样本薄 |
| holderTrendRiseRatio | 100 | 10 | 0.5 / 1 / -28.54% / Y | 1 / 30 / 7.33% / N | rejected | 台账关键词命中警戒(caution, mentions=10)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| holderTrendSlope | 100 | 102 | 0.08721804511278196 / 5 / 59.62% / N | 0.22169811320754718 / 43 / 5.58% / N | rejected | 台账关键词命中警戒(caution, mentions=26)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| holderTrendSlopeExSniper | 35.6 | 37 | 0 / 2 / -18.17% / Y | 0.3794871794871795 / 1 / -40.99% / Y | rejected | rejected：覆盖 35.6%、DROP n=2 样本过薄 → 证据不足 |
| holderTrendStrengthScore | 100 | 10 | 70 / 1 / -28.54% / Y | 80 / 30 / 7.33% / N | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| idleSecSinceLastSubstantialTick | 100 | 22 | 0.25 / 8 / 8.97% / N | 1.6 / 2 / 1.64% / N | rejected | 台账关键词命中警戒(caution, mentions=11)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| launchBigBuyBnb | 100 | 104 | 2.5644 / 70 / 6.42% / N | 6.4536 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| launchBundleClusterSharePct | 100 | 83 | 14.9 / 5 / 64.58% / N | 38.7 / 6 / 6.36% / N | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| launchEqualClusterBnb | 100 | 20 | 0.05 / 81 / 19.68% / N | 1.188 / 1 / -8.94% / Y | rejected | rejected：DROP n=1 → 样本极薄 |
| launchEqualClusterWallets | 100 | 5 | 0 / 80 / 19.48% / N | 6 / 1 / -8.94% / Y | rejected | rejected：DROP n=1、低方差 → 样本薄 |
| launchFirstBlockWallets | 100 | 6 | 0 / 1 / 16.98% / N | 5 / 2 / 117.13% / N | rejected | 台账关键词命中警戒(caution, mentions=13)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| launchFirstSecondBuyBnb | 100 | 102 | 1.2307 / 78 / 13.6% / N | 2.1172 / 1 / -31.48% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| launchFirstWaveWallets | 100 | 13 | 1 / 5 / -0.8% / Y | 13 / 2 / 59.97% / N | rejected | 台账关键词命中警戒(caution, mentions=13)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| launchMaxPullbackPct | 100 | 73 | 8.02 / 56 / 11.41% / N | 19.24 / 2 / -0.41% / Y | rejected | DROP 样本薄（n=2<6）；近期 DROP 样本过薄（n=1） |
| launchPostFirstSecondMaxWalletBuyBnb | 100 | 89 | 0.15 / 2 / -21.53% / Y | 0.8514 / 3 / -14.12% / Y | rejected | rejected（needs_evidence）：DROP n=3 → 样本薄 |
| launchPrice | 100 | 104 | 0.0000025430440862538537 / 6 / 59.26% / N | 0.000003894533332484976 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| launchToFirstBigBuy05Sec | 96.2 | 8 | 6 / 98 / 24.35% / N | 8 / 1 / -20.93% / Y | rejected | rejected：DROP n=1 → 样本极薄 |
| launchToFirstBigBuy08Sec | 65.4 | 7 | 0 / 52 / 15.72% / N | 6 / 2 / -15.34% / Y | rejected | rejected（needs_evidence）：覆盖仅 65.4%、DROP n=2（0 胜 -15.34%）样本过薄，且 FirstBigBuy08 家族 null fail-open 会让无数据好回合被保留 → 列观察 |
| legMaxGapSec | 80.8 | 9 | 0 / 7 / 32.85% / N | 8 / 1 / 18.11% / N | rejected | 台账关键词命中警戒(caution, mentions=10)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| legPostGapBuyBnb | 100 | 78 | 0.2329 / 35 / 32.06% / N | 1.239 / 25 / 15.59% / N | rejected | 台账关键词命中警戒(caution, mentions=2)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| legPreGapBuyBnb | 100 | 78 | 0.072 / 31 / 35.64% / N | 2.1879 / 2 / -36.5% / Y | rejected | rejected：DROP n=2（1 回合近期）→ 样本薄 |
| lifetimeBuyVolumeBnb | 100 | 104 | 4.030571899132012 / 94 / 9.34% / N | 7.382543286015929 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| lifetimeTradeVolumeBnb | 100 | 104 | 5.216992836823313 / 93 / 9.89% / N | 10.605498741327285 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| machineNetBuy180 | 100 | 71 | -0.0207 / 1 / -2.8% / Y | 0.5316 / 7 / -4.86% / Y | rejected | 台账关键词命中警戒(caution, mentions=50)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| max5sRisePct | 100 | 102 | 46.32 / 30 / 0.26% / N | 132.64 / 1 / 78.47% / N | rejected | 台账关键词命中警戒(caution, mentions=20)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| maxBlockBuyBnb | 100 | 100 | 0.6076 / 8 / 3.58% / N | 1.4218 / 2 / 142.69% / N | rejected | 台账关键词命中警戒(caution, mentions=42)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| maxBlockBuyCircPct | 100 | 91 | 0 / 1 / -20.93% / Y | 48.2 / 11 / 0.95% / N | rejected | rejected：DROP n=1 → 样本极薄 |
| maxBlockDropPct | 76.9 | 80 | 8.02179614844359 / 39 / -3.33% / Y | 20.550873129660495 / 1 / -5.64% / N | rejected | rejected：阈值边界数据挖掘——低侧 ≤8.02 DROP n=39/-3.33% vs ≤6 反而 +8.84% 正、≤9 翻 +5.99%（大赢家 Nihao +402.96% 在 8.098 恰在阈值外 0.08）、误伤大赢家 GEORGE(+116.76%)；T427 旧池 ≤8.15 净额也为正（+1. |
| maxCopyWalletHolderCircPct | 100 | 57 | 0.13891039278039072 / 50 / 16.96% / N | 15.566995668040754 / 2 / -11.04% / Y | rejected | 台账关键词命中警戒(caution, mentions=8)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| maxTickGapSec | 100 | 9 | 1 / 28 / 2.31% / N | 8 / 2 / -21.34% / Y | rejected | rejected：DROP n=2（近期 2 回合）→ 样本极薄 |
| mcapFromPeakPct | 100 | 32 | 1.5 / 77 / 17.11% / N | 15.31 / 3 / -3.25% / Y | rejected | rejected：DROP n=3 → 样本薄 |
| microBundleBlockCount | 100 | 3 | 1 / 103 / 25.09% / N | 1 / 11 / -8.86% / Y | rejected | rejected：与 microBundleBlockStreak 同源共线（块总数 vs 连续数；本轮 streak>=1 候选已覆盖 count>=1 的全部 11 回合子集），不另建重复臂 |
| minMaxBlockSpan | 100 | 11 | 5 / 29 / 22.08% / N | 22 / 1 / 16.98% / N | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| minMaxBlockSpanSinceFirstBigBuy05 | 96.2 | 10 | 4 / 4 / -6.99% / Y | 9 / 5 / 74.68% / N | rejected | DROP 样本薄（n=4<6）；近期窗口退化（recent ΔROI -0.09pt ≤ 0）；近期 KEEP ROI 仍为负（-0.21%）：仅少亏不构成正期望 |
| minMaxBlockSpanSinceFirstBigBuy08 | 65.4 | 8 | 3 / 8 / 36.43% / N | 13 / 1 / -12.44% / Y | rejected | rejected：覆盖 65.4% 低 + DROP n=1 → 证据不足 |
| notoriousWalletCircPct | 100 | 5 | 8.983762791851476 / 102 / 21.19% / N | 15.566995668040754 / 1 / -9.86% / Y | rejected | DROP 样本薄（n=1<6）；扫描不可达 top 候选（low_variance）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| notoriousWalletSupplyPct | 100 | 5 | 3.398244771257666 / 102 / 21.19% / N | 4.67487874920882 / 1 / -9.86% / Y | rejected | DROP 样本薄（n=1<6）；扫描不可达 top 候选（low_variance）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| postSweepMedBlockBuyBnb | 79.8 | 81 | 0.0094 / 1 / -9.86% / Y | 0.7175 / 6 / 9.64% / N | rejected | rejected：DROP n=1（单票）→ 样本极薄 |
| prevTickGapBlocks | 100 | 7 | 0 / 66 / 17.71% / N | 9 / 1 / -9.82% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| prevTickGapSec | 100 | 5 | 0 / 81 / 20.03% / N | 4 / 1 / -9.82% / Y | rejected | DROP 样本薄（n=1<6）；扫描不可达 top 候选（low_variance）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| priceVsMean180Pct | 100 | 103 | 0.92 / 1 / -5.64% / Y | 37.27 / 3 / 25.96% / N | rejected | rejected：DROP n=1、与已否证价格位置门族同向 → 样本极薄 |
| reboundFromLow5sPct | 100 | 103 | 0 / 1 / -2.48% / Y | 58.64 / 35 / 3.2% / N | rejected | DROP 样本薄（n=1<6）；近期 KEEP ROI 仍为负（-0.03%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| recentBlockDropPct | 100 | 63 | 0 / 39 / 10.65% / N | 20.55 / 1 / -5.64% / Y | rejected | rejected：DROP n=1 → 样本极薄 |
| relTrades180s | 100 | 24 | 10 / 1 / -26.3% / Y | 48 / 2 / 170.53% / N | rejected | 台账关键词命中警戒(caution, mentions=12)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| relTrades60s | 100 | 24 | 10 / 1 / -26.3% / Y | 48 / 2 / 170.53% / N | rejected | DROP 样本薄（n=1<6）；近期 DROP 样本过薄（n=1） |
| riseConcentrationEndPct | 85.6 | 45 | 36.37 / 5 / -7.84% / N | 58.68 / 70 / 15.41% / N | rejected | 台账关键词命中警戒(caution, mentions=9)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| riseConcentrationPct | 85.6 | 47 | 53.72 / 16 / 1.98% / N | 58.68 / 67 / 13.47% / N | rejected | 台账关键词命中警戒(caution, mentions=28)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| riseLegAmplPct | 89.4 | 93 | 9.39 / 3 / -6.56% / N | 59.72 / 23 / 2.73% / N | rejected | 台账关键词命中警戒(caution, mentions=37)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| riseLegSec | 100 | 68 | 0.95 / 12 / 42.97% / N | 13.9 / 2 / -1.82% / Y | rejected | rejected：DROP n=2 → 样本薄 |
| riseLegStartVsFirstPct | 89.4 | 64 | 33.7 / 69 / 9.23% / N | 58.21 / 11 / 17.32% / N | rejected | 台账关键词命中警戒(caution, mentions=9)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| riseSpeed | 100 | 104 | 237.40346251322345 / 8 / 36.16% / N | 819.4350191555875 / 28 / 0.58% / N | rejected | 台账关键词命中警戒(caution, mentions=15)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| sinceFirstTradeSec | 100 | 73 | 6.5 / 57 / 3.5% / N | 16.6 / 5 / 71.12% / N | rejected | 台账关键词命中警戒(caution, mentions=27)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| sinceLaunchTrades | 100 | 22 | 10 / 1 / -26.3% / Y | 48 / 2 / 170.53% / N | rejected | 台账关键词命中警戒(caution, mentions=34)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| singleSellerBlockSellBnb | 100 | 81 | 0.9257 / 91 / 10.81% / N | 1.6125 / 2 / 194.64% / N | rejected | 台账关键词命中警戒(caution, mentions=4)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| smartBigPosRemainPct | 10.6 | 2 | 0 / 2 / 275.14% / N | 100 / 9 / -8.41% / Y | rejected | rejected：smart 名单前视风险（同 smartCopyWalletCircPct）；覆盖仅 10.6%、DROP 与 smartCopyWalletCircPct 完全同集 → 不立项 |
| smartBigPosWallets | 100 | 3 | 0 / 93 / 22.36% / N | 2 / 1 / -13.51% / Y | rejected | smart 名单（GMGN 30d 快照）存在前视风险，T228/T411 已记记录不采用 → 不立项 |
| smartCopyWalletCircPct | 100 | 10 | 9.531309440528378 / 101 / 25.49% / N | 5.039315419799299 / 9 / -8.41% / Y | rejected | rejected：smart 名单（GMGN 30d 快照）存在前视风险，T228/T411 已记「记录但不采用」；与 smartBigPosRemainPct / famousCopyWalletCircPct 同子集 → 不立项 |
| smartInflowReady | 100 | 2 | 0 / 103 / 23.37% / N | 1 / 1 / 147.33% / N | rejected | smart 名单（GMGN 30d 快照）存在前视风险，T228/T411 已记记录不采用 → 不立项 |
| smartLifetimeBuyN | 100 | 3 | 0 / 92 / 19.73% / N | 2 / 1 / -13.51% / Y | rejected | smart 名单（GMGN 30d 快照）存在前视风险，T228/T411 已记记录不采用 → 不立项 |
| splitBuyBnb90 | 100 | 4 | 0.5942 / 103 / 24.63% / N | 0.4976 / 3 / -3.59% / Y | rejected | DROP 样本薄（n=3<6）；唯一值少（4）；扫描不可达 top 候选（low_variance）；近期窗口退化（recent ΔROI -0.66pt ≤ 0）；近期 KEEP ROI 仍为负（-0.78%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| splitBuySharePct90 | 100 | 4 | 27.38 / 103 / 24.63% / N | 6.74 / 3 / -3.59% / Y | rejected | DROP 样本薄（n=3<6）；唯一值少（4）；扫描不可达 top 候选（low_variance）；近期窗口退化（recent ΔROI -0.66pt ≤ 0）；近期 KEEP ROI 仍为负（-0.78%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| splitBuyWallets90 | 100 | 4 | 3 / 103 / 24.63% / N | 2 / 3 / -3.59% / Y | rejected | DROP 样本薄（n=3<6）；唯一值少（4）；扫描不可达 top 候选（low_variance）；近期窗口退化（recent ΔROI -0.66pt ≤ 0）；近期 KEEP ROI 仍为负（-0.78%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| surgeStartSec | 100 | 70 | 1.25 / 3 / -1.84% / Y | 14.6 / 2 / -2.38% / Y | rejected | rejected：DROP n=2（1 胜 1 负）→ 样本薄 |
| tailBuyBnb4s | 100 | 102 | 0 / 2 / -6.15% / Y | 2.6796 / 3 / 18.5% / N | rejected | DROP 样本薄（n=2<6）；近期 KEEP ROI 仍为负（-0.03%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| tailBuyBnb6s | 100 | 104 | 0 / 1 / -2.48% / Y | 2.3929 / 43 / 2.77% / N | rejected | DROP 样本薄（n=1<6）；近期 KEEP ROI 仍为负（-0.03%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| tokenAgeSec | 100 | 72 | 6.5 / 57 / 3.5% / N | 16.6 / 5 / 71.12% / N | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| tokenAgeSecSinceFirstBigBuy05 | 96.2 | 72 | 4.25 / 15 / -3.14% / Y | 16.6 / 4 / 84.66% / N | rejected | rejected：覆盖 96.2% 但 FirstBigBuy05 家族空值 fail-open、阈值 4.25 边界脆且误伤/方向弱（近期 Δ+0.38）→ 不立项 |
| top1HolderCircPct | 100 | 104 | 10.6110968643418 / 6 / -3.13% / Y | 33.48865533174754 / 7 / 12.35% / N | rejected | rejected：台账 caution（集中度门族 T302/T311 观察/口径敏感）；低侧 10.61 DROP n=6/-3.13% 近期 2 回合 → 不立项 |
| top1HolderSupplyPct | 100 | 100 | 3.0494380900772535 / 11 / -3.97% / Y | 8.933864490612367 / 14 / 6.97% / N | rejected | rejected：与 top2HolderSupplyPct 同族（T302/T94 观察键、实盘 creator 预留口径不一致、待用户裁定）；低侧 3.05 DROP n=11/-3.97% Wn2/4 → 不重提 |
| top2BlockBuyBnb | 100 | 104 | 0.8742 / 2 / -12.83% / Y | 2.4318 / 2 / 50.29% / N | rejected | 台账关键词命中警戒(caution, mentions=11)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| top2BundleClusterHoldCircPct | 100 | 90 | 40.4 / 3 / 10.35% / N | 85 / 1 / 85.87% / N | rejected | 台账关键词命中警戒(caution, mentions=20)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| top2HolderCircPct | 100 | 104 | 19.862848064886336 / 6 / -3.5% / Y | 50.896892893352664 / 3 / -16.4% / Y | rejected | rejected：台账 caution（集中度门族 T302/T311）；低侧 19.86 DROP n=6/-3.5% 近期 2 回合、高侧 50.9 n=3 → 不立项 |
| top2HolderSupplyPct | 100 | 102 | 5.710364157457079 / 11 / -3.97% / Y | 14.228232904853517 / 12 / -3.92% / Y | rejected | rejected：台账 T302 主结论作废（creator 预留实为 dev 自买重复计数）且实盘/虚拟口径只计池内买家、与回测语义不一致，处置待用户裁定；本轮高侧 14.23 DROP n=12/-3.92% 近期仅 2 回合、低侧 5.71 Wn2/4 均薄 → 不重提 |
| top5HolderShare | 100 | 104 | 0.1250428951063341 / 16 / 0.1% / N | 0.28123182281418385 / 4 / -10.4% / Y | rejected | rejected：DROP n=4、近期 1 回合 → 样本薄 |
| tradeCount | 100 | 22 | 10 / 1 / -26.3% / Y | 48 / 2 / 170.53% / N | rejected | 台账关键词命中警戒(caution, mentions=50)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| tradedBlkChg10Pct | 12.5 | 13 | 20.15 / 4 / 34.27% / N | 28.67 / 6 / -8.15% / Y | rejected | rejected：覆盖仅 12.5%（13/104）、ledger caution、DROP n=6 → 证据不足 |
| tradedBlkChg5Pct | 84.6 | 87 | -12.11 / 2 / -0.41% / Y | 47.17 / 15 / 8.8% / N | rejected | DROP 样本薄（n=2<6）；近期窗口退化（recent ΔROI -3.17pt ≤ 0）；近期 KEEP ROI 仍为负（-3.29%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| tradedBlkConcPct | 89.4 | 82 | 21.68 / 6 / 4.59% / N | 97.5 / 13 / 28.14% / N | rejected | 台账关键词命中警戒(caution, mentions=20)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| tradedBlkCount | 100 | 15 | 8 / 76 / 7.48% / N | 34 / 1 / 354.72% / N | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| tradedBlkCountSinceFirstBigBuy08 | 65.4 | 10 | 8 / 59 / 17.4% / N | 19 / 1 / -13.67% / Y | rejected | rejected：覆盖 65.4% 低 + DROP n=1 → 证据不足 |
| tradesNetBuyRatioLongWin | 100 | 83 | 41.66 / 1 / 354.72% / N | 76.64 / 66 / 7.7% / N | rejected | 台账关键词命中警戒(caution, mentions=21)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| tradesNetBuyRatioShortWin | 100 | 73 | -112.93 / 1 / -13.57% / Y | 100 / 32 / 14.04% / N | rejected | rejected：DROP n=1 → 样本极薄 |
| tradesNetBuyShortWinBnb | 100 | 104 | 0.4528 / 1 / -13.57% / Y | 2.2469 / 17 / 15.03% / N | rejected | rejected：DROP n=1 → 样本极薄 |
| tradesPerSecSinceFirstBigBuy08 | 65.4 | 64 | 1.727 / 4 / 1.35% / N | 3.012 / 36 / -0.08% / Y | rejected | rejected：覆盖 65.4% 低 + 误伤大赢家 1 + 近期 DROP ROI +2.06%（方向反）→ 不立项 |
| tradesPerSecSinceLaunch | 100 | 101 | 1.727 / 10 / 1.27% / N | 2.8235 / 52 / 3.32% / N | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| trendCV | 56.7 | 59 | 0.049362249128195645 / 12 / -10.3% / Y | 0.24557578641103517 / 3 / -0.83% / Y | rejected | rejected：覆盖 56.7%、低侧 12 回合 -10.3% 但误伤大赢家 1、近期仅 2 回合；与 trendTotalReturn 完全同集 → 不立项 |
| trendTotalReturn | 56.7 | 59 | 10.385080769815179 / 12 / -10.3% / Y | 65.10283789614233 / 4 / 3.62% / N | rejected | rejected：与 trendCV 同集（覆盖 56.7%、误伤大赢家 1、近期 2 回合）→ 不立项 |
| txVolumeU24h | 100 | 104 | 2433.2956179589587 / 95 / 12.03% / N | 4765.927029047667 / 1 / -13.67% / Y | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| actNewTradersRatio | 100 | 18 | 38.89 / 1 / 354.72% / N | 76.47 / 102 / 19.02% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| actTotalBnb60Ex15Buy | 100 | 6 | 2.184220667695901 / 103 / 21.35% / N | 1.3135081699364175 / 4 / 84.66% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| athVsLaunchPct | 100 | 104 | 46.39 / 19 / 0.6% / N | 141.94 / 1 / 16.98% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| bigBuyersHeldDust | 100 | 12 | 3 / 10 / 2.6% / N | 12 / 2 / 3.77% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| blkNetBuyRatioPct | 100 | 83 | 15.87 / 1 / 354.72% / N | 62.81 / 65 / 8.1% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| blockGapLe1Pct64 | 100 | 40 | 71.43 / 1 / 402.96% / N | 93.33 / 13 / 13.54% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| blockLiquidityMedBnb | 100 | 100 | 0.1699 / 2 / 1.45% / N | 0.7722 / 13 / 3.68% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| bundle4WalletBuyerSharePct | 100 | 54 | 0 / 12 / 11.2% / N | 78.57 / 12 / 2.49% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| bundleClusterEvenGap | 100 | 2 | 0 / 56 / 20.01% / N | 1 / 48 / 29.86% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| bundleClusterSize | 100 | 11 | 1 / 2 / 25.8% / N | 11 / 1 / 264.17% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| buyAmountCoreCount | 100 | 19 | 9 / 15 / 8.73% / N | 33 / 1 / 354.72% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| buyCountRatioPct | 100 | 49 | 57.97 / 1 / 354.72% / N | 93.33 / 37 / 10.33% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| buyWallets | 100 | 21 | 11 / 6 / 16.96% / N | 32 / 2 / 170.53% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| counterpartyOverlapRate | 100 | 42 | 0.06666666666666667 / 55 / 16.95% / N | 0.5714285714285714 / 1 / 354.72% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| counterpartyOverlapVolume | 100 | 62 | 0.08642294053256616 / 49 / 16.54% / N | 0.7220324177398841 / 1 / 354.72% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| crossWalletExactSellCount | 100 | 3 | 0 / 54 / 15.02% / N | 2 / 6 / 55.66% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| currentPriceBnb | 100 | 104 | 1.001837031e-8 / 2 / 18.74% / N | 1.291633734643729e-8 / 15 / 15.1% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| devHoldSupplyPct | 100 | 76 | 1.2910603642405145 / 32 / 45.01% / N | 8.933864490612367 / 11 / 1.05% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| devSelfBuySupplyPct | 100 | 90 | 0 / 6 / 32.98% / N | 9.836522352182218 / 10 / 3.9% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| dipActive | 100 | 2 | 0 / 66 / 13.49% / N | 1 / 38 / 43.78% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| dipReboundPct | 100 | 37 | 13.74 / 73 / 14.65% / N | 65.5 / 3 / 28.79% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| dipTriggerDropPct | 100 | 36 | -25.19 / 1 / 4.82% / N | -12.66 / 71 / 11.26% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| dumpingBuyerLastSellSec | 13.5 | 13 | 1.6 / 5 / 40.03% / N | 6.9 / 3 / 119.79% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| dumpingBuyerMaxBuyBnb | 100 | 14 | 0 / 90 / 11.71% / N | 0.5 / 6 / 5.42% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| evenClusterGroups | 100 | 4 | 1 / 93 / 18.33% / N | 3 / 3 / 119.21% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| evenClusterWallets | 100 | 7 | 7 / 103 / 21.35% / N | 11 / 1 / 354.72% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| exactRoundTripSellSharePct | 79.8 | 14 | 25 / 3 / 23.33% / N | 42.86 / 68 / 16.09% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| exactRoundTripWalletSharePct | 100 | 41 | 7.14 / 66 / 13.24% / N | 45.83 / 1 / 147.33% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| fallLegSecFlex | 100 | 5 | 2.25 / 103 / 22.52% / N | 1.35 / 4 / 52.53% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| fdv | 100 | 104 | 10.01837031 / 2 / 18.74% / N | 12.91633734643729 / 15 / 15.1% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| firstBigBuyerHoldPct | 84.6 | 7 | 100 / 87 / 26.99% / N | 42.25 / 75 / 15.1% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| freshWalletHoldPct | 100 | 76 | 0 / 28 / 29.95% / N | 57.1 / 16 / 15.15% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| gmgnRouterBuySharePct | 95.2 | 47 | 90.66 / 24 / 0.13% / N | 99.64 / 53 / 19.47% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| holderFastDrawdownRecoveryMs | 18.3 | 3 | 1000 / 13 / 7.95% / N | 2000 / 6 / 162.71% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| holderRecent4BlockNetChange | 100 | 17 | 1 / 3 / 64.53% / N | 14 / 12 / 10.36% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| holders | 100 | 16 | 10 / 4 / 13.51% / N | 24 / 5 / 112.4% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| holdersExDust | 100 | 16 | 9 / 4 / 23.62% / N | 23 / 1 / 264.17% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| holdersExSybil | 100 | 14 | 10 / 11 / 6.2% / N | 20 / 9 / 19.29% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| holderTrendDataPoints | 100 | 4 | 7 / 67 / 6.94% / N | 6 / 89 / 25.56% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| holderTrendDataPointsExSniper | 100 | 8 | 3 / 67 / 6.94% / N | 7 / 13 / 84.98% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| holderTrendGrowthRatio | 100 | 48 | 21.052631578947366 / 1 / 16.98% / N | 1400 / 5 / 9.5% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| holderTrendRecent4RiseCount | 100 | 3 | 2 / 14 / 41.18% / N | 4 / 41 / 8.53% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| idleSecSinceLastTick | 100 | 20 | 0.25 / 8 / 8.97% / N | 1.15 / 6 / 43.87% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| launchBundleClusterSize | 100 | 9 | 3 / 16 / 10.62% / N | 11 / 1 / 264.17% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| launchBundleWaveMaxBnb | 100 | 13 | 1.2837 / 103 / 22.23% / N | 1.584 / 1 / 264.17% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| launchBundleWaveMaxWalletBnb | 100 | 13 | 0.5 / 103 / 22.23% / N | 0.594 / 1 / 264.17% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| launchBundleWaveMinWallets | 100 | 4 | 6 / 102 / 21.08% / N | 6 / 3 / 131.67% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| launchBuyBundleDominancePct | 100 | 49 | 14.6 / 50 / 21.33% / N | 60.4 / 4 / 19.74% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| launchBuyBundleWaves | 100 | 4 | 0 / 49 / 22.13% / N | 3 / 3 / 84.12% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| launchConstVsPct | 100 | 104 | 80.63 / 2 / 18.74% / N | 132.88 / 16 / 12.51% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| launchMinVsFloorPct | 100 | 94 | 0.96 / 3 / 88.18% / N | 52.3 / 3 / 18.02% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| launchPullbackN | 100 | 9 | 0 / 28 / 17.47% / N | 12 / 1 / 354.72% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| launchSellBundleClusterSize | 100 | 8 | 0 / 23 / 24.31% / N | 7 / 1 / 155.79% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| legGapRatioPct | 80.8 | 61 | 31.75 / 25 / 14.17% / N | 71.43 / 11 / 4.72% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| legPrePostBuyRatioPct | 74 | 77 | 12.08 / 10 / -0.62% / N | 224.15 / 10 / -7.28% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| marketCap | 100 | 104 | 10.01837031 / 2 / 18.74% / N | 12.91633734643729 / 15 / 15.1% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| max10sDropPct | 100 | 81 | 15 / 81 / 4.81% / N | 31.74 / 2 / 53.17% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| maxBlockBuyWallets | 100 | 9 | 3 / 12 / 11.2% / N | 11 / 1 / 264.17% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| maxBlockRisePct | 100 | 100 | 20.43 / 54 / 0.59% / N | 34.77 / 4 / 63.78% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| maxTickGapAfter20TradesSec | 18.3 | 4 | 3 / 18 / 64.29% / N | 5 / 1 / 354.72% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| minVsFirstPricePct | 100 | 3 | -15.83 / 1 / 139.75% / N | 0 / 102 / 21.13% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| recentFamousSellBnb | 100 | 4 | 0.2978 / 102 / 21.04% / N | 0.8915 / 1 / 4.82% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| recentMaxBlockRisePct | 100 | 100 | 20.43 / 54 / 0.59% / N | 34.77 / 4 / 63.78% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| recentSmartSellBnb | 100 | 4 | 0 / 101 / 17.22% / N | 0.2154 / 1 / 147.33% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| sellCount | 100 | 12 | 2 / 68 / 11.23% / N | 29 / 1 / 354.72% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| shakeoutReclaim | 100 | 2 | 0 / 76 / 14.83% / N | 1 / 28 / 50.96% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| sinceLastFamousAnyBuySec | 26 | 21 | 8.9 / 25 / 4.85% / N | 13.1 / 1 / 402.96% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| sinceLastFamousBigBuySec | 25 | 21 | 8.9 / 24 / 2.37% / N | 13.1 / 1 / 402.96% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| sinceLastSmartAnyBuySec | 11.5 | 11 | 9.2 / 10 / 7.16% / N | 14.1 / 1 / 402.96% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| sinceLastSmartBigBuySec | 10.6 | 10 | 9.2 / 10 / 7.16% / N | 14.1 / 1 / 402.96% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| swingDirSwitchN | 100 | 9 | 0 / 21 / 19.26% / N | 6 / 3 / 120.76% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| sybilClusterHolderCircPct | 100 | 58 | 0 / 39 / 15.37% / N | 41.5 / 3 / 43.89% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| tokenAgeSecSinceFirstBigBuy08 | 65.4 | 54 | 5.4 / 31 / 7.79% / N | 17.95 / 2 / 2.83% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| top3HolderShare | 100 | 103 | 0.07769488802501075 / 11 / 2.46% / N | 0.1975672537732691 / 7 / 0.61% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| tradedBlkChg20Pct | 1.9 | 2 | 37.76 / 1 / 354.72% / N | 89.5 / 1 / 16.98% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| tradedBlkCountSinceFirstBigBuy05 | 96.2 | 14 | 7 / 71 / 9.6% / N | 19 / 2 / 170.53% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| tradedBlkWin30s | 100 | 15 | 7 / 67 / 6.94% / N | 24 / 1 / 354.72% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| tradedBlkWin60s | 100 | 15 | 7 / 67 / 6.94% / N | 34 / 1 / 354.72% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| trendConsecutiveDowns | 56.7 | 2 | 0 / 53 / 29.42% / N | 1 / 6 / 73.14% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| trendDataPoints | 100 | 5 | 1 / 45 / 12.36% / N | 5 / 1 / 354.72% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| trendDrawdownFromWindowHigh | 56.7 | 7 | -8.599348133607958 / 2 / 172.89% / N | -8.599348133607958 / 58 / 28.33% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| trendRecentDownCount | 56.7 | 3 | 1 / 58 / 28.33% / N | 2 / 1 / 354.72% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| trendRecentDownRatio | 56.7 | 4 | 0 / 52 / 29.64% / N | 1 / 3 / 25.35% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| trendRiseRatio | 56.7 | 4 | 0 / 3 / 25.35% / N | 1 / 52 / 29.64% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| trendSlope | 1.9 | 2 | 0.0956046582580012 / 1 / 354.72% / N | 0.1958733205218185 / 1 / 16.98% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| trendStrengthScore | 1.9 | 2 | 70 / 1 / 354.72% / N | 73.33333333333333 / 1 / 16.98% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| uniqueTraderCount | 100 | 18 | 3 / 11 / 14.46% / N | 15 / 5 / 47.75% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| washWalletCount | 100 | 10 | 0 / 44 / 20.44% / N | 18 / 1 / 354.72% / N | no_signal | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |

## 6. 改进思路全量清单（improvementIdeas 索引）

> JSON `improvementIdeas[]` 共 321 条，每条含 id/source/kind/factor|keys/direction/threshold/title/mechanismBusiness/factorMeaning/changeExplanation/staticSummary/staticEvidence/verdict/reason/nextAction。下表按 verdict 汇总索引（数字/完整证据见 JSON）：

| id | source | kind | factor/key | dir | th | verdict | reason摘要 |
|---|---|---|---|---|---:|---|---|
| PF-early-002 | factor_filter | gate_arm | famousSellPendingSec | low | 2 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-004 | factor_filter | gate_arm | sinceLastSmartBigBuySec | low | 9.2 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-006 | factor_filter | gate_arm | famousPartialSinceBuySec | low | 4.5 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-008 | factor_filter | gate_arm | sinceLastFamousAnyBuySec | low | 8.9 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-010 | factor_filter | gate_arm | sinceLastFamousBigBuySec | low | 8.9 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-012 | factor_filter | gate_arm | tradedBlkChg20Pct | high | 89.5 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-014 | factor_filter | gate_arm | trendSlope | high | 0.1958733205218185 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-016 | factor_filter | gate_arm | trendStrengthScore | high | 73.33333333333333 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-018 | factor_filter | gate_arm | sinceLastSmartAnyBuySec | low | 9.2 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-020 | factor_filter | gate_arm | smartBigPosRemainPct | high | 100 | rejected | rejected：smart 名单前视风险（同 smartCopyWalletCircPct）；覆盖仅 10.6%、DROP 与 smartCopyWalletCircPct 完全同集 → 不立项 |
| PF-early-022 | factor_filter | gate_arm | buyVolumeBnb | high | 7.382543286015929 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-024 | factor_filter | gate_arm | lifetimeBuyVolumeBnb | high | 7.382543286015929 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-026 | factor_filter | gate_arm | tradedBlkChg10Pct | high | 28.67 | rejected | rejected：覆盖仅 12.5%（13/104）、ledger caution、DROP n=6 → 证据不足 |
| PF-early-028 | factor_filter | gate_arm | actTotalBnb300s | high | 10.60549874132728 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-030 | factor_filter | gate_arm | actTotalBnb60s | high | 10.60549874132728 | rejected | 台账关键词命中警戒(caution, mentions=18)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-032 | factor_filter | gate_arm | actTotalBnb90s | high | 10.60549874132728 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-034 | factor_filter | gate_arm | lifetimeTradeVolumeBnb | high | 10.605498741327285 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-036 | factor_filter | gate_arm | dumpingBuyerLastSellSec | high | 6.9 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-038 | factor_filter | gate_arm | buyVolumeBnbSinceFirstBigBuy05 | high | 7.3825 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.78%）：仅少亏不构成正期望 |
| PF-early-040 | factor_filter | gate_arm | holderFastDrawdownRecoveryMs | low | 1000 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-042 | factor_filter | gate_arm | fallLegDepthPctFlex | low | 8.34 | rejected | rejected：覆盖 3.8%、DROP n=2/1 → 样本极薄 |
| PF-early-044 | factor_filter | gate_arm | fallLegDepthPctFlex | high | 17.26 | rejected | rejected：覆盖 3.8%、DROP n=2/1 → 样本极薄 |
| PF-early-046 | factor_filter | gate_arm | buyVolumeBnbExSybil | high | 6.581934407009904 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-048 | factor_filter | gate_arm | launchBigBuyBnb | high | 6.4536 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-050 | factor_filter | gate_arm | max10sDropPct | low | 15 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-052 | factor_filter | gate_arm | launchFirstSecondBuyBnb | high | 2.1172 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-054 | factor_filter | gate_arm | holderTrendSlopeExSniper | low | 0 | rejected | rejected：覆盖 35.6%、DROP n=2 样本过薄 → 证据不足 |
| PF-early-056 | factor_filter | gate_arm | holderTrendSlopeExSniper | high | 0.3794871794871795 | rejected | rejected：覆盖 35.6%、DROP n=2 样本过薄 → 证据不足 |
| PF-early-057 | factor_filter | gate_arm | tinyBuySharePct60s | low | 6.67 | backlog | backlog（近期最强线索但右尾代价重：DROP n=49/28.57%/-0.62%/-0.061B vs KEEP 55/54.55%/+46.99%；近期 DROP 12 回合 0 胜 -18.68%/-0.44 |
| PF-early-059 | factor_filter | gate_arm | tradesPerSecSinceFirstBigBuy08 | high | 3.012 | rejected | rejected：覆盖 65.4% 低 + 误伤大赢家 1 + 近期 DROP ROI +2.06%（方向反）→ 不立项 |
| PF-early-061 | factor_filter | gate_arm | dipPreHighMcap | high | 13.6981 | rejected | rejected：覆盖 36.5% 低 + DROP n=2 → 样本薄 |
| PF-early-063 | factor_filter | gate_arm | txVolumeU24h | high | 4765.927029047667 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-065 | factor_filter | gate_arm | holderFastDrawdownRecoveryBlocks | high | 4 | rejected | rejected：覆盖 18.3%、DROP n=4、近期 Δ -13.4 → 不立项 |
| PF-early-067 | factor_filter | gate_arm | famousScalperSinceBuySec | high | 1.1 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-068 | factor_filter | gate_arm | blockLiquidityCv | low | 0.423 | candidate | 正式候选 #4：mm_early_confirm 新增显式激活臂 mm_early_block_liq_uniform：blockLiquidityCv <= 0.423 拒；扫描候选 0.438（DROP n=12/2 |
| PF-early-070 | factor_filter | gate_arm | holderFastDrawdownDropBlocks | low | 1 | rejected | 台账关键词命中警戒(caution, mentions=4)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-072 | factor_filter | gate_arm | chg5Pct | high | 24.51 | rejected | 台账关键词命中警戒(caution, mentions=37)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-074 | factor_filter | gate_arm | maxBlockDropPct | low | 8.02179614844359 | rejected | rejected：阈值边界数据挖掘——低侧 ≤8.02 DROP n=39/-3.33% vs ≤6 反而 +8.84% 正、≤9 翻 +5.99%（大赢家 Nihao +402.96% 在 8.098 恰在阈值外 0. |
| PF-early-076 | factor_filter | gate_arm | maxBlockRisePct | low | 20.43 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-078 | factor_filter | gate_arm | recentMaxBlockRisePct | low | 20.43 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-080 | factor_filter | gate_arm | singleSellerBlockSellBnb | low | 0.9257 | rejected | 台账关键词命中警戒(caution, mentions=4)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-082 | factor_filter | gate_arm | actTotalBnb30s | high | 10.60549874132728 | rejected | 台账关键词命中警戒(caution, mentions=39)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-084 | factor_filter | gate_arm | riseLegStartVsFirstPct | low | 33.7 | rejected | 台账关键词命中警戒(caution, mentions=9)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-086 | factor_filter | gate_arm | holderFastDrawdownAbs | high | 3 | rejected | rejected：覆盖 18.3%、DROP n=4、近期 Δ 为负（-13.26）→ 不立项 |
| PF-early-088 | factor_filter | gate_arm | tradedBlkCount | low | 8 | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| PF-early-090 | factor_filter | gate_arm | tokenAgeSecSinceFirstBigBuy08 | low | 5.4 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-092 | factor_filter | gate_arm | holderTrendDataPoints | low | 7 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-094 | factor_filter | gate_arm | holderTrendDataPointsExSniper | low | 3 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-096 | factor_filter | gate_arm | tradedBlkWin30s | low | 7 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-098 | factor_filter | gate_arm | tradedBlkWin60s | low | 7 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-099 | factor_filter | gate_arm | postPeakLiqPct | high | 56.8 | candidate | 正式候选 #1：mm_early_confirm 新增显式激活臂 mm_early_post_peak_liq_high：postPeakLiqPct >= 56.8 拒；阈值 56.8 为 analysis 扫描高侧最 |
| PF-early-101 | factor_filter | gate_arm | fallLegDepthPct | high | 17.26 | rejected | rejected：覆盖 10.6%、DROP n=2 → 样本极薄 |
| PF-early-103 | factor_filter | gate_arm | fallLegMaxDrop3sPct | high | 19.81 | rejected | rejected：覆盖 10.6%、DROP n=2 → 样本极薄 |
| PF-early-105 | factor_filter | gate_arm | holderTrendSlope | high | 0.22169811320754718 | rejected | 台账关键词命中警戒(caution, mentions=26)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-107 | factor_filter | gate_arm | tradedBlkCountSinceFirstBigBuy05 | low | 7 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-109 | factor_filter | gate_arm | trendCV | low | 0.049362249128195645 | rejected | rejected：覆盖 56.7%、低侧 12 回合 -10.3% 但误伤大赢家 1、近期仅 2 回合；与 trendTotalReturn 完全同集 → 不立项 |
| PF-early-111 | factor_filter | gate_arm | trendCV | high | 0.24557578641103517 | rejected | rejected：覆盖 56.7%、低侧 12 回合 -10.3% 但误伤大赢家 1、近期仅 2 回合；与 trendTotalReturn 完全同集 → 不立项 |
| PF-early-113 | factor_filter | gate_arm | trendTotalReturn | low | 10.385080769815179 | rejected | rejected：与 trendCV 同集（覆盖 56.7%、误伤大赢家 1、近期 2 回合）→ 不立项 |
| PF-early-115 | factor_filter | gate_arm | launchToFirstBigBuy08Sec | high | 6 | rejected | rejected（needs_evidence）：覆盖仅 65.4%、DROP n=2（0 胜 -15.34%）样本过薄，且 FirstBigBuy08 家族 null fail-open 会让无数据好回合被保留 → 列 |
| PF-early-117 | factor_filter | gate_arm | famousSwingSinceBuySec | low | 1.1 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-119 | factor_filter | gate_arm | actTotalBnb15s | high | 10.60549874132728 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-121 | factor_filter | gate_arm | postSweepMedBlockBuyBnb | low | 0.0094 | rejected | rejected：DROP n=1（单票）→ 样本极薄 |
| PF-early-123 | factor_filter | gate_arm | gmgnRouterBuySharePct | low | 90.66 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-124 | factor_filter | gate_arm | firstBlockBuyAmountSharePct | high | 38 | candidate | 正式候选 #3：mm_early_confirm 新增显式激活臂 mm_early_first_block_share_high：firstBlockBuyAmountSharePct >= 38 拒；analysis  |
| PF-early-126 | factor_filter | gate_arm | max5sRisePct | low | 46.32 | rejected | 台账关键词命中警戒(caution, mentions=20)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-128 | factor_filter | gate_arm | holderTrendCV | high | 0.566316224265578 | rejected | rejected：台账 T14 已否决同名同向（高 CV≠对倒；火热票 holder 快速涌入本身就是高 CV，旧案全类每档翻负）；本轮高侧 0.566 DROP n=19 仅 -0.11%/-0.004B（几近零）、仍 |
| PF-early-130 | factor_filter | gate_arm | buyVolumeBnbSinceFirstBigBuy08 | low | 1.6585 | rejected | rejected：覆盖 65.4% 低 + 样本 ≤4 → 证据不足 |
| PF-early-132 | factor_filter | gate_arm | buyVolumeBnbSinceFirstBigBuy08 | high | 7.3825 | rejected | rejected：覆盖 65.4% 低 + 样本 ≤4 → 证据不足 |
| PF-early-134 | factor_filter | gate_arm | holderTrendRiseRatio | low | 0.5 | rejected | 台账关键词命中警戒(caution, mentions=10)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-136 | factor_filter | gate_arm | holderTrendStrengthScore | low | 70 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-138 | factor_filter | gate_arm | holderFastDrawdownReboundJump | high | 4 | rejected | rejected：覆盖 18.3%、DROP n=2、近期 Δ -13.32 → 不立项 |
| PF-early-140 | factor_filter | gate_arm | tradedBlkCountSinceFirstBigBuy08 | high | 19 | rejected | rejected：覆盖 65.4% 低 + DROP n=1 → 证据不足 |
| PF-early-142 | factor_filter | gate_arm | minMaxBlockSpanSinceFirstBigBuy08 | high | 13 | rejected | rejected：覆盖 65.4% 低 + DROP n=1 → 证据不足 |
| PF-early-143 | factor_filter | gate_arm | athVsFloorPct | low | 91.49 | backlog | backlog（ATH 仅较发行地板涨<1.91x=未走出行情；DROP n=16/31.3%/-1.23%/-0.039B，Wn4/5，top5/big=0，但 DROP ROI 仅 -1.23%、近期仅 2 回合 - |
| PF-early-145 | factor_filter | gate_arm | tailBuyBnb6s | low | 0 | rejected | DROP 样本薄（n=1<6）；近期 KEEP ROI 仍为负（-0.03%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| PF-early-147 | factor_filter | gate_arm | reboundFromLow5sPct | low | 0 | rejected | DROP 样本薄（n=1<6）；近期 KEEP ROI 仍为负（-0.03%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| PF-early-149 | factor_filter | gate_arm | bundleClusterSharePct | low | 27.1 | rejected | rejected：已被替换的旧流量口径键（bundleClusterHoldCircPct 替代，台账注）；低侧 27.1 DROP n=20/-0.38% 且误伤大赢家 1 → 不重提 |
| PF-early-151 | factor_filter | gate_arm | top2HolderSupplyPct | low | 5.710364157457079 | rejected | rejected：台账 T302 主结论作废（creator 预留实为 dev 自买重复计数）且实盘/虚拟口径只计池内买家、与回测语义不一致，处置待用户裁定；本轮高侧 14.23 DROP n=12/-3.92% 近期仅 |
| PF-early-153 | factor_filter | gate_arm | top2HolderSupplyPct | high | 14.228232904853517 | rejected | rejected：台账 T302 主结论作废（creator 预留实为 dev 自买重复计数）且实盘/虚拟口径只计池内买家、与回测语义不一致，处置待用户裁定；本轮高侧 14.23 DROP n=12/-3.92% 近期仅 |
| PF-early-155 | factor_filter | gate_arm | tradesNetBuyRatioLongWin | high | 76.64 | rejected | 台账关键词命中警戒(caution, mentions=21)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-157 | factor_filter | gate_arm | holderTrendRecent4RiseCount | high | 4 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-159 | factor_filter | gate_arm | maxTickGapSec | high | 8 | rejected | rejected：DROP n=2（近期 2 回合）→ 样本极薄 |
| PF-early-161 | factor_filter | gate_arm | highestPrice | low | 0.000004707887287029034 | rejected | rejected：绝对价格键跨票/跨期尺度不可比（无经济含义）；低侧 4.7e-6 DROP n=17 阈值任意且 ledger caution → 不立项 |
| PF-early-163 | factor_filter | gate_arm | top5HolderShare | high | 0.28123182281418385 | rejected | rejected：DROP n=4、近期 1 回合 → 样本薄 |
| PF-early-165 | factor_filter | gate_arm | athVsLaunchPct | low | 46.39 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-167 | factor_filter | gate_arm | top3HolderShare | high | 0.1975672537732691 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-169 | factor_filter | gate_arm | age | low | 0.10833333333333334 | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| PF-early-171 | factor_filter | gate_arm | sinceFirstTradeSec | low | 6.5 | rejected | 台账关键词命中警戒(caution, mentions=27)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-173 | factor_filter | gate_arm | tokenAgeSec | low | 6.5 | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| PF-early-175 | factor_filter | gate_arm | smartCopyWalletCircPct | high | 5.039315419799299 | rejected | rejected：smart 名单（GMGN 30d 快照）存在前视风险，T228/T411 已记「记录但不采用」；与 smartBigPosRemainPct / famousCopyWalletCircPct 同子集 |
| PF-early-177 | factor_filter | gate_arm | bundle4WalletPerWalletMedianBnb | high | 0.3085 | rejected | rejected（needs_evidence）：DROP n=2（1 胜 1 负，近期 2 回合）、覆盖 88.5%（12 空值）→ 样本薄；留档观察 |
| PF-early-179 | factor_filter | gate_arm | actNetBnb | high | 2.305977317877522 | rejected | 台账关键词命中警戒(caution, mentions=2)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-181 | factor_filter | gate_arm | legPrePostBuyRatioPct | high | 224.15 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-183 | factor_filter | gate_arm | tokenAgeSecSinceFirstBigBuy05 | low | 4.25 | rejected | rejected：覆盖 96.2% 但 FirstBigBuy05 家族空值 fail-open、阈值 4.25 边界脆且误伤/方向弱（近期 Δ+0.38）→ 不立项 |
| PF-early-185 | factor_filter | gate_arm | maxBlockBuyCircPct | low | 0 | rejected | rejected：DROP n=1 → 样本极薄 |
| PF-early-187 | factor_filter | gate_arm | microBundleBlockCount | high | 1 | rejected | rejected：与 microBundleBlockStreak 同源共线（块总数 vs 连续数；本轮 streak>=1 候选已覆盖 count>=1 的全部 11 回合子集），不另建重复臂 |
| PF-early-188 | factor_filter | gate_arm | microBundleBlockStreak | high | 1 | candidate | 正式候选 #2：mm_early_confirm 新增显式激活臂 mm_early_micro_bundle_single：microBundleBlockStreak >= 1 拒；键在现行早买池仅取 0/1 两值（≥ |
| PF-early-190 | factor_filter | gate_arm | buyAmountCoreRatio | low | 2.93 | rejected | rejected：低侧 2.93 误伤大赢家 1（咪咪仙人 +103.96%）且与已激活共享臂 mm_uniform_buy_amount（<=2.2 ∧ coreN>=10）同键同侧共线（再加 2.2~2.93 属双阈 |
| PF-early-192 | factor_filter | gate_arm | buyAmountCoreRatio | high | 11.3 | rejected | rejected：低侧 2.93 误伤大赢家 1（咪咪仙人 +103.96%）且与已激活共享臂 mm_uniform_buy_amount（<=2.2 ∧ coreN>=10）同键同侧共线（再加 2.2~2.93 属双阈 |
| PF-early-194 | factor_filter | gate_arm | riseConcentrationPct | low | 53.72 | rejected | 台账关键词命中警戒(caution, mentions=28)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-196 | factor_filter | gate_arm | bundleClusterAmountRatio | high | 10.042198586639914 | rejected | rejected：用户裁定观察键（「等额非捆绑必要条件」）；高侧 10.04 DROP n=10/-6.77% 不因扫描命中重新立项 |
| PF-early-198 | factor_filter | gate_arm | blkNetBuyRatioPct | high | 62.81 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-199 | factor_filter | gate_arm | anchor15sMaxBuyBnb | high | 0.92468 | backlog | backlog（单一大户 15s 内最大买入额过高=上方集中抛压；DROP n=5/20%/-16.02%/-0.160B，近期 2 回合 0 胜 -23.58%，Wn4/5，top5/big=0；样本薄 n=5/rec |
| PF-early-201 | factor_filter | gate_arm | top1HolderSupplyPct | low | 3.0494380900772535 | rejected | rejected：与 top2HolderSupplyPct 同族（T302/T94 观察键、实盘 creator 预留口径不一致、待用户裁定）；低侧 3.05 DROP n=11/-3.97% Wn2/4 → 不重提 |
| PF-early-202 | factor_filter | gate_arm | top3BundleClusterHoldCircPct | high | 92 | backlog | backlog（前三大捆绑簇持仓占流通 ≥92%；DROP n=11/18.2%/-4.91%/-0.108B，Wn2/4 仅 2/4 窗负、近期 6 回合 -4.63%/Δ+1.28pt 偏弱 → backlog） |
| PF-early-204 | factor_filter | gate_arm | tradesPerSecSinceFirstBigBuy05 | low | 1.727 | backlog | backlog：方向/近期/右尾均过线但机制与阈值未入本轮正式候选（余量/共线待复核）——low@1.727 DROP n=10 ROI -1.41% 近期 Δ0.87pt |
| PF-early-206 | factor_filter | gate_arm | currentVsFloorPct | high | 132.88 | rejected | 台账关键词命中警戒(caution, mentions=7)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-208 | factor_filter | gate_arm | currentVsLaunchPct | high | 132.88 | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| PF-early-210 | factor_filter | gate_arm | launchConstVsPct | high | 132.88 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-212 | factor_filter | gate_arm | trendRecentDownRatio | high | 1 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-214 | factor_filter | gate_arm | trendRiseRatio | low | 0 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-216 | factor_filter | gate_arm | tradesPerSecSinceLaunch | high | 2.8235 | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| PF-early-218 | factor_filter | gate_arm | devHoldSupplyPct | high | 8.933864490612367 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-220 | factor_filter | gate_arm | bundle4WalletBuyerSharePct | high | 78.57 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-222 | factor_filter | gate_arm | legGapRatioPct | low | 31.75 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-224 | factor_filter | gate_arm | riseConcentrationEndPct | low | 36.37 | rejected | 台账关键词命中警戒(caution, mentions=9)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-226 | factor_filter | gate_arm | devSelfBuySupplyPct | high | 9.836522352182218 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-228 | factor_filter | gate_arm | launchPostFirstSecondMaxWalletBuyBnb | low | 0.15 | rejected | rejected（needs_evidence）：DROP n=3 → 样本薄 |
| PF-early-230 | factor_filter | gate_arm | launchPostFirstSecondMaxWalletBuyBnb | high | 0.8514 | rejected | rejected（needs_evidence）：DROP n=3 → 样本薄 |
| PF-early-231 | factor_filter | gate_arm | riseLegTailJumpSharePct | low | 45.35 | backlog | backlog（上涨腿尾段跳涨占比低；DROP n=8/12.5%/-10.93%/-0.175B，Wn4/5，top5/big=0，但近期 3 回合 33.3%/-2.01% 仅略负、近期 Δ +1.63pt 弱；覆盖 |
| PF-early-233 | factor_filter | gate_arm | maxTickGapAfter20TradesSec | low | 3 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-234 | factor_filter | gate_arm | gmgnUserPct | low | 4.77 | backlog | backlog（与 tradesRouterPct low 5.12 为同一 6 回合子集（DROP n=6/33.3%/-10.16%/-0.122B，近期 2 回合 -12.08%）；GMGN 用户交易缺席；薄样本  |
| PF-early-235 | factor_filter | gate_arm | tradesRouterPct | low | 5.12 | backlog | backlog（聚合路由交易占比极低=无散户聚合器流量、多为直接/机器人；DROP n=6/33.3%/-10.16%/-0.122B，近期 2 回合 -12.08%，Wn3/4，top5/big=0；薄样本 n=6/r |
| PF-early-237 | factor_filter | gate_arm | top2HolderCircPct | low | 19.862848064886336 | rejected | rejected：台账 caution（集中度门族 T302/T311）；低侧 19.86 DROP n=6/-3.5% 近期 2 回合、高侧 50.9 n=3 → 不立项 |
| PF-early-239 | factor_filter | gate_arm | top2HolderCircPct | high | 50.896892893352664 | rejected | rejected：台账 caution（集中度门族 T302/T311）；低侧 19.86 DROP n=6/-3.5% 近期 2 回合、高侧 50.9 n=3 → 不立项 |
| PF-early-241 | factor_filter | gate_arm | famousFollowSlotMaxWallets | high | 11 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-243 | factor_filter | gate_arm | legPreGapBuyBnb | high | 2.1879 | rejected | rejected：DROP n=2（1 回合近期）→ 样本薄 |
| PF-early-245 | factor_filter | gate_arm | top1HolderCircPct | low | 10.6110968643418 | rejected | rejected：台账 caution（集中度门族 T302/T311 观察/口径敏感）；低侧 10.61 DROP n=6/-3.13% 近期 2 回合 → 不立项 |
| PF-early-247 | factor_filter | gate_arm | chg10Pct | high | 110.1 | rejected | 台账关键词命中警戒(caution, mentions=11)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-249 | factor_filter | gate_arm | bundleClusterHoldCircPct | high | 51.1 | rejected | rejected：台账 caution（集中度/捆绑簇保证金族，T302/T311 实盘口径敏感）；高侧 51.1 DROP n=8/-2.66% 近期 3 回合 -6.61% 偏弱 → 不立项 |
| PF-early-251 | factor_filter | gate_arm | riseSpeed | high | 819.4350191555875 | rejected | 台账关键词命中警戒(caution, mentions=15)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-253 | factor_filter | gate_arm | tradedBlkConcPct | low | 21.68 | rejected | 台账关键词命中警戒(caution, mentions=20)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-255 | factor_filter | gate_arm | machineNetBuy180 | low | -0.0207 | rejected | 台账关键词命中警戒(caution, mentions=50)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-257 | factor_filter | gate_arm | machineNetBuy180 | high | 0.5316 | rejected | 台账关键词命中警戒(caution, mentions=50)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-259 | factor_filter | gate_arm | famousHolderBuyBnb | high | 0.1986 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-261 | factor_filter | gate_arm | famousHolderBuyN | high | 1 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-263 | factor_filter | gate_arm | famousHolderHoldSharePct | high | 9.53 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-265 | factor_filter | gate_arm | launchFirstWaveWallets | low | 1 | rejected | 台账关键词命中警戒(caution, mentions=13)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-267 | factor_filter | gate_arm | riseLegAmplPct | high | 59.72 | rejected | 台账关键词命中警戒(caution, mentions=37)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-269 | factor_filter | gate_arm | launchBundleClusterSharePct | high | 38.7 | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| PF-early-271 | factor_filter | gate_arm | dumpingBuyerMaxBuyBnb | low | 0 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-273 | factor_filter | gate_arm | legPostGapBuyBnb | high | 1.239 | rejected | 台账关键词命中警戒(caution, mentions=2)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-275 | factor_filter | gate_arm | graduationProgress | high | 0.24666631782385548 | rejected | 台账关键词命中警戒(caution, mentions=7)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-277 | factor_filter | gate_arm | buyCountRatioPct | high | 93.33 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-279 | factor_filter | gate_arm | holderTrendGrowthRatio | high | 1400 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-281 | factor_filter | gate_arm | minMaxBlockSpanSinceFirstBigBuy05 | low | 4 | rejected | DROP 样本薄（n=4<6）；近期窗口退化（recent ΔROI -0.09pt ≤ 0）；近期 KEEP ROI 仍为负（-0.21%）：仅少亏不构成正期望 |
| PF-early-283 | factor_filter | gate_arm | currentPriceBnb | high | 1.291633734643729e-8 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-285 | factor_filter | gate_arm | fdv | high | 12.91633734643729 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-287 | factor_filter | gate_arm | marketCap | high | 12.91633734643729 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-289 | factor_filter | gate_arm | firstBlockBuyShare | low | 0.20621709345278114 | backlog | backlog：方向/近期/右尾均过线但机制与阈值未入本轮正式候选（余量/共线待复核）——low@0.20621709345278114 DROP n=6 ROI -0.09% 近期 Δ0.52pt |
| PF-early-291 | factor_filter | gate_arm | actAvgTradeBnb | low | 0.0943 | rejected | rejected：DROP n=4、近期 1 回合 → 样本薄 |
| PF-early-293 | factor_filter | gate_arm | actAvgTradeBnb | high | 0.2752 | rejected | rejected：DROP n=4、近期 1 回合 → 样本薄 |
| PF-early-295 | factor_filter | gate_arm | blockLiquidityMedBnb | high | 0.7722 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-297 | factor_filter | gate_arm | holderRecent4BlockNetChange | high | 14 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-299 | factor_filter | gate_arm | holderTrendRecentDecreaseCount | high | 2 | rejected | rejected：低方差、DROP n=2 → 样本薄 |
| PF-early-301 | factor_filter | gate_arm | holderTrendRecentDecreaseRatio | high | 0.5 | rejected | rejected：低方差、DROP n=2 → 样本薄 |
| PF-early-303 | factor_filter | gate_arm | firstBlockBuyMaxWalletBnb | low | 0.1362 | rejected | DROP 样本薄（n=3<6）；近期窗口退化（recent ΔROI -0.66pt ≤ 0）；近期 KEEP ROI 仍为负（-0.78%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| PF-early-305 | factor_filter | gate_arm | sellCount | low | 2 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-307 | factor_filter | gate_arm | actTraders | low | 10 | rejected | 台账关键词命中警戒(caution, mentions=16)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-309 | factor_filter | gate_arm | actTraders | high | 25 | rejected | 台账关键词命中警戒(caution, mentions=16)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-311 | factor_filter | gate_arm | actTrades | low | 10 | rejected | 台账关键词命中警戒(caution, mentions=36)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-313 | factor_filter | gate_arm | actTrades | high | 46 | rejected | 台账关键词命中警戒(caution, mentions=36)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-315 | factor_filter | gate_arm | actTradesPerSec | low | 1 | rejected | DROP 样本薄（n=1<6）；近期 DROP 样本过薄（n=1） |
| PF-early-317 | factor_filter | gate_arm | actTradesPerSec | high | 4.6 | rejected | DROP 样本薄（n=1<6）；近期 DROP 样本过薄（n=1） |
| PF-early-319 | factor_filter | gate_arm | actTradesPerSec30s | low | 0.3333 | rejected | DROP 样本薄（n=1<6）；近期 DROP 样本过薄（n=1） |
| PF-early-321 | factor_filter | gate_arm | actTradesPerSec30s | high | 1.6 | rejected | DROP 样本薄（n=1<6）；近期 DROP 样本过薄（n=1） |
| PF-early-323 | factor_filter | gate_arm | buyCount | low | 10 | rejected | DROP 样本薄（n=1<6）；近期 DROP 样本过薄（n=1） |
| PF-early-325 | factor_filter | gate_arm | buyCount60s | low | 10 | rejected | DROP 样本薄（n=1<6）；近期 DROP 样本过薄（n=1） |
| PF-early-327 | factor_filter | gate_arm | freshWalletHoldPct | high | 57.1 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-329 | factor_filter | gate_arm | relTrades180s | low | 10 | rejected | 台账关键词命中警戒(caution, mentions=12)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-331 | factor_filter | gate_arm | relTrades60s | low | 10 | rejected | DROP 样本薄（n=1<6）；近期 DROP 样本过薄（n=1） |
| PF-early-333 | factor_filter | gate_arm | sinceLaunchTrades | low | 10 | rejected | 台账关键词命中警戒(caution, mentions=34)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-335 | factor_filter | gate_arm | tradeCount | low | 10 | rejected | 台账关键词命中警戒(caution, mentions=50)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-337 | factor_filter | gate_arm | crashSpeedPctPerSec | low | -5.103162563749705 | rejected | rejected：DROP n=3 → 样本薄 |
| PF-early-339 | factor_filter | gate_arm | drawdownFromHighest | low | -15.309487691249114 | rejected | rejected：DROP n=3、ledger caution → 样本薄 |
| PF-early-341 | factor_filter | gate_arm | mcapFromPeakPct | high | 15.31 | rejected | rejected：DROP n=3 → 样本薄 |
| PF-early-343 | factor_filter | gate_arm | bundledAvgTradeBnb300 | low | 0.1425 | rejected | DROP 样本薄（n=4<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-345 | factor_filter | gate_arm | bundleClusterSameTrader | low | 16.7 | rejected | DROP 样本薄（n=4<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-347 | factor_filter | gate_arm | riseLegSec | high | 13.9 | rejected | rejected：DROP n=2 → 样本薄 |
| PF-early-349 | factor_filter | gate_arm | famousScalperHoldSharePct | high | 6.52 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-351 | factor_filter | gate_arm | firstBlockBuySupplyPct | high | 19.1835 | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| PF-early-353 | factor_filter | gate_arm | firstBlockBuyTotalBnb | high | 1.3 | rejected | DROP 样本薄（n=3<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-355 | factor_filter | gate_arm | uniqueTraderCount | low | 3 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-357 | factor_filter | gate_arm | launchToFirstBigBuy05Sec | high | 8 | rejected | rejected：DROP n=1 → 样本极薄 |
| PF-early-359 | factor_filter | gate_arm | bigBuyersHeldDust | low | 3 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-361 | factor_filter | gate_arm | famousCopyWalletCircPct | high | 15.566995668040754 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-363 | factor_filter | gate_arm | famousPartialHoldSharePct | high | 15.57 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-365 | factor_filter | gate_arm | actNewTraders | high | 25 | rejected | 台账关键词命中警戒(caution, mentions=13)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-367 | factor_filter | gate_arm | tradesNetBuyRatioShortWin | low | -112.93 | rejected | rejected：DROP n=1 → 样本极薄 |
| PF-early-369 | factor_filter | gate_arm | tradesNetBuyShortWinBnb | low | 0.4528 | rejected | rejected：DROP n=1 → 样本极薄 |
| PF-early-371 | factor_filter | gate_arm | famousCopyWalletSupplyPct | high | 4.736789099802152 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-373 | factor_filter | gate_arm | bundle2WalletBnbSharePct | low | 61.47 | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| PF-early-375 | factor_filter | gate_arm | bundle2WalletBnbShareWin32Pct | low | 61.47 | rejected | DROP 样本薄（n=2<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-377 | factor_filter | gate_arm | bundle2WalletBnbShareWinPct | low | 61.47 | rejected | DROP 样本薄（n=2<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-379 | factor_filter | gate_arm | tailBuyBnb4s | low | 0 | rejected | DROP 样本薄（n=2<6）；近期 KEEP ROI 仍为负（-0.03%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| PF-early-381 | factor_filter | gate_arm | maxCopyWalletHolderCircPct | high | 15.566995668040754 | rejected | 台账关键词命中警戒(caution, mentions=8)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-383 | factor_filter | gate_arm | exactRoundTripSellSharePct | low | 25 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-385 | factor_filter | gate_arm | actTradersPerBnb | low | 3.08 | rejected | DROP 样本薄（n=4<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-387 | factor_filter | gate_arm | actTradersPerBnb | high | 10.41 | rejected | DROP 样本薄（n=4<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-389 | factor_filter | gate_arm | maxBlockBuyBnb | low | 0.6076 | rejected | 台账关键词命中警戒(caution, mentions=42)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-391 | factor_filter | gate_arm | chg3Pct | low | -15.61 | rejected | rejected：DROP n=1 → 样本极薄 |
| PF-early-393 | factor_filter | gate_arm | launchEqualClusterBnb | high | 1.188 | rejected | rejected：DROP n=1 → 样本极薄 |
| PF-early-395 | factor_filter | gate_arm | launchEqualClusterWallets | high | 6 | rejected | rejected：DROP n=1、低方差 → 样本薄 |
| PF-early-397 | factor_filter | gate_arm | launchMaxPullbackPct | high | 19.24 | rejected | DROP 样本薄（n=2<6）；近期 DROP 样本过薄（n=1） |
| PF-early-399 | factor_filter | gate_arm | famousSwingBuyBnb | high | 0.3465 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-401 | factor_filter | gate_arm | surgeStartSec | low | 1.25 | rejected | rejected：DROP n=2（1 胜 1 负）→ 样本薄 |
| PF-early-403 | factor_filter | gate_arm | surgeStartSec | high | 14.6 | rejected | rejected：DROP n=2（1 胜 1 负）→ 样本薄 |
| PF-early-405 | factor_filter | gate_arm | launchBuyBundleDominancePct | high | 60.4 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-407 | factor_filter | gate_arm | top2BlockBuyBnb | low | 0.8742 | rejected | 台账关键词命中警戒(caution, mentions=11)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-409 | factor_filter | gate_arm | priceVsMean180Pct | low | 0.92 | rejected | rejected：DROP n=1、与已否证价格位置门族同向 → 样本极薄 |
| PF-early-411 | factor_filter | gate_arm | recentBlockDropPct | high | 20.55 | rejected | rejected：DROP n=1 → 样本极薄 |
| PF-early-413 | factor_filter | gate_arm | famousSwingHoldSharePct | high | 14.17 | rejected | rejected：famous 行为分组观测键（v18 四窗样本内统计产物、存在前视风险）+ DROP n=1 → 不立项 |
| PF-early-415 | factor_filter | gate_arm | bigHolderPresent | high | 1 | rejected | DROP 样本薄（n=2<6）；唯一值少（3）；扫描不可达 top 候选（low_variance）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-417 | factor_filter | gate_arm | bigHolderShare | high | 0.15371197538288922 | rejected | DROP 样本薄（n=2<6）；唯一值少（3）；扫描不可达 top 候选（low_variance）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-419 | factor_filter | gate_arm | bigHolderTotal | high | 1 | rejected | DROP 样本薄（n=2<6）；唯一值少（3）；扫描不可达 top 候选（low_variance）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-421 | factor_filter | gate_arm | idleSecSinceLastSubstantialTick | high | 1.6 | rejected | 台账关键词命中警戒(caution, mentions=11)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-423 | factor_filter | gate_arm | holderTrendConsecutiveDecreases | high | 2 | rejected | DROP 样本薄（n=1<6）；唯一值少（3）；扫描不可达 top 候选（low_variance）；近期 KEEP ROI 仍为负（-0.03%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| PF-early-425 | factor_filter | gate_arm | actBuyBnb | high | 6.164356861813631 | rejected | 台账关键词命中警戒(caution, mentions=11)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-427 | factor_filter | gate_arm | actBuyers | high | 30 | rejected | 台账关键词命中警戒(caution, mentions=3)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-429 | factor_filter | gate_arm | actSellBnb | high | 3.2229554553113555 | rejected | 台账关键词命中警戒(caution, mentions=19)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-431 | factor_filter | gate_arm | actTotalBnb | high | 9.387312317124987 | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| PF-early-433 | factor_filter | gate_arm | bundledEffBuyers300 | high | 28 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-435 | factor_filter | gate_arm | collectionPrice | high | 0.000003894533332484976 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-437 | factor_filter | gate_arm | crowdWallets30s | high | 38 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-439 | factor_filter | gate_arm | firstPrice | high | 0.000003894533332484976 | rejected | 台账关键词命中警戒(caution, mentions=22)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-441 | factor_filter | gate_arm | launchPrice | high | 0.000003894533332484976 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-443 | factor_filter | gate_arm | smartBigPosWallets | high | 2 | rejected | smart 名单（GMGN 30d 快照）存在前视风险，T228/T411 已记记录不采用 → 不立项 |
| PF-early-445 | factor_filter | gate_arm | smartLifetimeBuyN | high | 2 | rejected | smart 名单（GMGN 30d 快照）存在前视风险，T228/T411 已记记录不采用 → 不立项 |
| PF-early-447 | factor_filter | gate_arm | bigBuyersCount | low | 2 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-449 | factor_filter | gate_arm | chg300Pct | low | 32.45 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-451 | factor_filter | gate_arm | chg60Pct | low | 32.45 | rejected | 台账关键词命中警戒(caution, mentions=11)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-453 | factor_filter | gate_arm | earlyReturn | low | 32.45065472381323 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-455 | factor_filter | gate_arm | notoriousWalletCircPct | high | 15.566995668040754 | rejected | DROP 样本薄（n=1<6）；扫描不可达 top 候选（low_variance）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-457 | factor_filter | gate_arm | notoriousWalletSupplyPct | high | 4.67487874920882 | rejected | DROP 样本薄（n=1<6）；扫描不可达 top 候选（low_variance）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-459 | factor_filter | gate_arm | prevTickGapBlocks | high | 9 | rejected | DROP 样本薄（n=1<6）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-461 | factor_filter | gate_arm | prevTickGapSec | high | 4 | rejected | DROP 样本薄（n=1<6）；扫描不可达 top 候选（low_variance）；近期无 DROP 样本；近期 KEEP ROI 仍为负（-0.12%）：仅少亏不构成正期望 |
| PF-early-463 | factor_filter | gate_arm | launchMinVsFloorPct | high | 52.3 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-465 | factor_filter | gate_arm | splitBuyBnb90 | high | 0.4976 | rejected | DROP 样本薄（n=3<6）；唯一值少（4）；扫描不可达 top 候选（low_variance）；近期窗口退化（recent ΔROI -0.66pt ≤ 0）；近期 KEEP ROI 仍为负（-0.78%）：仅少亏 |
| PF-early-467 | factor_filter | gate_arm | splitBuySharePct90 | high | 6.74 | rejected | DROP 样本薄（n=3<6）；唯一值少（4）；扫描不可达 top 候选（low_variance）；近期窗口退化（recent ΔROI -0.66pt ≤ 0）；近期 KEEP ROI 仍为负（-0.78%）：仅少亏 |
| PF-early-469 | factor_filter | gate_arm | splitBuyWallets90 | high | 2 | rejected | DROP 样本薄（n=3<6）；唯一值少（4）；扫描不可达 top 候选（low_variance）；近期窗口退化（recent ΔROI -0.66pt ≤ 0）；近期 KEEP ROI 仍为负（-0.78%）：仅少亏 |
| PF-early-471 | factor_filter | gate_arm | dipTriggerDropPct | low | -25.19 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-473 | factor_filter | gate_arm | famousLifetimeBuyBnb | high | 0.8514 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-475 | factor_filter | gate_arm | famousPartialBuyBnb | high | 0.8514 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-477 | factor_filter | gate_arm | recentFamousSellBnb | high | 0.8915 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-479 | factor_filter | gate_arm | bundleClusterSize | low | 1 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-481 | factor_filter | gate_arm | top2BundleClusterHoldCircPct | low | 40.4 | rejected | 台账关键词命中警戒(caution, mentions=20)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-483 | factor_filter | gate_arm | famousScalperBuyBnb | high | 0.594 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-485 | factor_filter | gate_arm | actSellers | low | 0 | rejected | 台账关键词命中警戒(caution, mentions=3)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-487 | factor_filter | gate_arm | chg30Pct | high | 132.64 | rejected | 台账关键词命中警戒(caution, mentions=48)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-489 | factor_filter | gate_arm | launchBundleClusterSize | low | 3 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-491 | factor_filter | gate_arm | famousScalperBuyN | high | 1 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-493 | factor_filter | gate_arm | firstBlockRiseFromLaunchPct | low | 0.32 | rejected | 台账关键词命中警戒(caution, mentions=10)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-495 | factor_filter | gate_arm | launchFirstBlockWallets | low | 0 | rejected | 台账关键词命中警戒(caution, mentions=13)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-497 | factor_filter | gate_arm | minMaxBlockSpan | high | 22 | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| PF-early-499 | factor_filter | gate_arm | legMaxGapSec | high | 8 | rejected | 台账关键词命中警戒(caution, mentions=10)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-501 | factor_filter | gate_arm | blockGapLe1Pct64 | high | 93.33 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-503 | factor_filter | gate_arm | idleSecSinceLastTick | low | 0.25 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-505 | factor_filter | gate_arm | famousSwingBuyN | high | 1 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-507 | factor_filter | gate_arm | maxBlockBuyWallets | low | 3 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-509 | factor_filter | gate_arm | swingDirSwitchN | low | 0 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-511 | factor_filter | gate_arm | tradedBlkChg5Pct | low | -12.11 | rejected | DROP 样本薄（n=2<6）；近期窗口退化（recent ΔROI -3.17pt ≤ 0）；近期 KEEP ROI 仍为负（-3.29%）：仅少亏不构成正期望；近期 DROP 样本过薄（n=1） |
| PF-early-513 | factor_filter | gate_arm | fallLegSec | high | 3.6 | rejected | 台账关键词命中警戒(caution, mentions=50)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-515 | factor_filter | gate_arm | blockGapLe1Pct16 | high | 100 | rejected | 类型触发判据已含该键：直接收紧属 criterion_change（两层同文+preFilter 并集+版本 bump），非本条 A1 显式激活臂候选；T427 已复核逐子句收紧无稳健口袋 |
| PF-early-517 | factor_filter | gate_arm | famousHoldSharePct | high | 15.57 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-519 | factor_filter | gate_arm | dipReboundPct | high | 65.5 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-521 | factor_filter | gate_arm | sybilClusterHolderCircPct | high | 41.5 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-523 | factor_filter | gate_arm | bundleBlockDensityPct | low | 33.33 | rejected | 台账关键词命中警戒(caution, mentions=27)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-525 | factor_filter | gate_arm | minVsFirstPricePct | low | -15.83 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-527 | factor_filter | gate_arm | holdersExSybil | low | 10 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-529 | factor_filter | gate_arm | exactRoundTripWalletSharePct | high | 45.83 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-531 | factor_filter | gate_arm | famousLifetimeBuyN | high | 2 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-533 | factor_filter | gate_arm | famousParticipantWallets | high | 2 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-535 | factor_filter | gate_arm | recentSmartSellBnb | high | 0.2154 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-537 | factor_filter | gate_arm | smartInflowReady | high | 1 | rejected | smart 名单（GMGN 30d 快照）存在前视风险，T228/T411 已记记录不采用 → 不立项 |
| PF-early-539 | factor_filter | gate_arm | launchSellBundleClusterSize | high | 7 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-541 | factor_filter | gate_arm | launchBuyBundleWaves | high | 3 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-543 | factor_filter | gate_arm | buyWallets | low | 11 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-545 | factor_filter | gate_arm | holders | low | 10 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-547 | factor_filter | gate_arm | holdersExDust | low | 9 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-549 | factor_filter | gate_arm | buyAmountCoreCount | low | 9 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-551 | factor_filter | gate_arm | trendDrawdownFromWindowHigh | high | -8.599348133607958 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-553 | factor_filter | gate_arm | trendRecentDownCount | low | 1 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-555 | factor_filter | gate_arm | crossWalletExactSellCount | high | 2 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-557 | factor_filter | gate_arm | launchPullbackN | low | 0 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-559 | factor_filter | gate_arm | firstBigBuyerHoldPct | high | 42.25 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-561 | factor_filter | gate_arm | counterpartyOverlapVolume | low | 0.08642294053256616 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-563 | factor_filter | gate_arm | counterpartyOverlapRate | low | 0.06666666666666667 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-565 | factor_filter | gate_arm | washWalletCount | low | 0 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-567 | factor_filter | gate_arm | famousHolderSinceBuySec | high | 3.4 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-569 | factor_filter | gate_arm | actNewTradersRatio | high | 76.47 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-571 | factor_filter | gate_arm | famousBuySharePct | low | 19.5 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-573 | factor_filter | gate_arm | famousEarlyBuySharePct | low | 19.5 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-575 | factor_filter | gate_arm | fallLegSecFlex | high | 1.35 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-577 | factor_filter | gate_arm | evenClusterHoldCircPct | high | 31.8 | rejected | 台账关键词命中警戒(caution, mentions=7)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-579 | factor_filter | gate_arm | trendConsecutiveDowns | high | 1 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-581 | factor_filter | gate_arm | actTotalBnb60Ex15 | high | 1.3135081699364166 | rejected | 台账关键词命中警戒(caution, mentions=10)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-583 | factor_filter | gate_arm | actTotalBnb60Ex15Buy | high | 1.3135081699364175 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-585 | factor_filter | gate_arm | dipActive | low | 0 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-587 | factor_filter | gate_arm | anchorTickIsBuy | low | 0 | rejected | 台账关键词命中警戒(caution, mentions=47)：涉及已否证/易误伤/观察口径，未通过台账审查 |
| PF-early-589 | factor_filter | gate_arm | launchBundleWaveMaxBnb | high | 1.584 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-591 | factor_filter | gate_arm | launchBundleWaveMaxWalletBnb | high | 0.594 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-593 | factor_filter | gate_arm | evenClusterWallets | high | 11 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-595 | factor_filter | gate_arm | trendDataPoints | high | 5 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-597 | factor_filter | gate_arm | evenClusterGroups | high | 3 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-599 | factor_filter | gate_arm | launchBundleWaveMinWallets | high | 6 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-601 | factor_filter | gate_arm | shakeoutReclaim | low | 0 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-603 | factor_filter | gate_arm | famousPartialBuyN | high | 1 | rejected | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用；名单前视风险）→ 不立项 |
| PF-early-605 | factor_filter | gate_arm | bundleClusterEvenGap | low | 0 | rejected | 双向最优均无方向性（ΔROI≤0 或 DROP 净额≥0），无因子过滤信号。 |
| PF-early-606 | factor_filter | gate_arm | blockLiquidityCv | high | 0.92 | rejected | rejected：原扫描方向（high@0.92）DROP n=3 ROI -10.94%、近期 ΔROI 0pt（近期 DROP n=0）→ 样本薄/近期无改善，不立项 |
| PF-early-607 | factor_filter | gate_arm | anchor15sMaxBuyBnb | low | 0.22961908282457225 | rejected | rejected：原扫描方向（low@0.22961908282457225）DROP n=2 ROI -12.94%、近期 ΔROI 0pt（近期 DROP n=0）→ 样本薄/近期无改善，不立项 |
| OTHER-early-01 | other | policy_change | config.pointTypes.cardQuota.mm_early_confirm | position_sizing | 0.5 | backlog | backlog：前轮已提（P-early-2）；属仓位风险管理而非买点质量改进，本轮主攻 4 条原子门控；不单独占本轮 A/B 槽位 |
| OTHER-early-02 | other | policy_change | pointTypes.active.mm_early_confirm | disable_type | active:false | rejected | 不立项：全窗与 4/5 窗为正、右尾 14 大赢家贡献 5.382B；仅近期 27 回合弱样本，停用等于放弃该类型覆盖，优先门控收紧而非停用 |
| OTHER-early-03 | sell_side | sell_leg_config | sellLeg.fastStopLoss+sellLeg.timeExit60s | sell_exit | 60s / -10% | rejected | rejected：T313 续二十三 同类（做市币/早买快止损、时间退出）已否证且右尾代价大；premiseFailExit 已在确认失败时兜底；不重提 |
| OTHER-early-04 | other | criterion_change | triggerCondition | trigger_tighten | clauses | rejected | rejected：T427 已证逐子句收紧无稳健亏损口袋（或切右尾/窗间反号）；本轮新基线也不把收紧触发判据作为候选，统一走 policy 显式激活臂 |
| OTHER-early-05 | other | policy_change | mm_early_confirm.premise.confirmGate | premise_confirm_gate | false→true | rejected | rejected：用户裁定 T354 明确关闭，不反悔重提 |
| OTHER-early-06 | factor_filter | policy_change | firstBlockRiseFromLaunchPct+firstBlockBuyAmountSharePct | activate_existing_arm | rise>=50 AND share>=25 | rejected | rejected：2 条件 AND 在早买池 DROP 净额为正（把赢家也拦了）+误伤大赢家，且不符合本轮单因子简单原则；改为单因子 firstBlockBuyAmountSharePct>=38 候选 |
| OTHER-early-07 | other | criterion_change | P-7 6 atomic arms thresholds | existing_arm_tighten | 6 arms | rejected | rejected：已有 6 臂覆盖后，残余区间继续收紧均误伤大赢家或反而放大量能正票；保持 6 臂不动 |
| OTHER-early-08 | other | new_factor_code | newFactor:early_block_buyer_concentration | new_factor | — | needs_evidence | needs_evidence：零新 FA 键优先原则下不立即立新因子；先 A/B 现有 blockLiquidityCv/microBundle 两臂，若方向成立再补因子解释机制 |
| OTHER-early-09 | factor_filter | gate_arm | microBundleBlockStreak | high | 2 | needs_evidence | needs_evidence：无样本（基线已被共享臂 >=3 截断）；若共享臂阈值上调再评估 |
| OTHER-early-10 | other | policy_change | mm_early_confirm.premise.timeoutSec | shorten_premise_timeout | 3s→2s | needs_evidence | needs_evidence：缺逐 tick 确认时序证据，且右尾风险高；本轮不立候选 |
| OTHER-early-11 | other | policy_change | mm_early_low_exact_sell+A2 injury_relax | out_of_scope | — | rejected | out_of_scope：由 A2 独立产出与独立 A/B（流程规定同 pointType 收紧与放宽绝不合并） |

## 7. 备注与下步

- 【结论】本轮基于 PT286/FP144 新五窗基线（w0 2026-12-19~12-21 / w1 12-17~12-19 / w2 12-15~12-17 / w3 12-13~12-15 / w4 12-11~12-13；anchor 2026-12-21T00:00:00Z）重算：mm_early_confirm 全窗 104 回合 44 胜 42.31% / +5.1081B / ROI 24.56%；近期 w0/w1 27 回合 7 胜 25.93% / -0.0067B / ROI -0.12%（w0 15 回合 20% -5.94% / w1 12 回合 33.33% +7.15%）。右尾依赖重：14 个 ≥100% 大赢家合计 +5.382B（105.4%），非 big 90 回合 -0.274B（ROI -1.52%）。
- 【全因子覆盖】348 键=292 扫描+56 排除（constant_value 38 / observation_only 14 / excluded_key 4）；292 键 factorReview 逐键 1 条（bestLow/bestHigh 双向最优阈值、逐窗、recent、top5/bigWinner、directionEligible、verdict+reason），零静默跳过；improvementIdeas 全量枚举（321 条：candidate/backlog/rejected/needs_evidence 全留痕，含 factorMeaning/changeExplanation；所有 directionEligible 侧与所有 candidates[] 均有对应条目）。
- 【正式候选 4 条（均单因子单阈值原子显式激活臂、零新 FA 键、仅 mm_early_confirm policy）】#1 A1-early-1 mm_early_post_peak_liq_high = postPeakLiqPct >= 56.8（DROP 14 回合 21.43%/-15.86%/-0.444B vs KEEP 含 null 90 回合 45.56%/+30.85%/+5.552B；近期 DROP 4 回合 25%/-21.19%/-0.170B vs 近期 KEEP 23 回合 26.09%/+3.54%/+0.163B；4/5 窗 DROP 负；top5/big 0；置换 p=0.01；缩量 13.5%）；#2 A1-early-2 mm_early_micro_bundle_single = microBundleBlockStreak >= 1（DROP 11/36.36%/-8.86%/-0.195B vs KEEP 93/43.01%/+28.51%；近期 DROP 2/0%/-19.42%；Wn3/4；top5/big 0；原样 p≈0.035；缩量 10.6%）；#3 A1-early-3 mm_early_first_block_share_high = firstBlockBuyAmountSharePct >= 38.0（阈值由扫描 37.66 上移到自然空档 38.0 以离大赢家 GEORGE 37.58 留 0.42 余量；DROP 12/41.67%/-3.75%/-0.090B vs KEEP 92/42.39%/+28.25%；近期 DROP 5/20%/-18.26%/-0.183B vs KEEP 22/27.27%/+4.00%；Wn3/4；top5/big 0；原样 p≈0.069；缩量 11.5%）；#4 A1-early-4 mm_early_block_liq_uniform = blockLiquidityCv <= 0.423（阈值取扫描次优 0.423，避开 0.438 距大赢家 PQS 0.439 仅 0.001 的贴线；DROP 11/27.27%/-7.53%/-0.166B vs KEEP 93/44.09%/+28.35%；近期 DROP 6/0%/-20.58%/-0.247B vs KEEP 21/33.33%/+5.72%；Wn3/5；top5/big 0；原样 p≈0.046；缩量 10.6%）。四条候选 bigWinnerDrop=0 / top5Drop=0（14 大赢家全保留），每条均配完整机制卡/tradeThesis/risks/逐窗/近期/T1·T2+/null fail-open 披露。
- 【backlog 高优先】tinyBuySharePct60s <= 6.67（低侧）：近期改善为全表最强（DROP 12 回合 0 胜 -18.68%/-0.448B，近期 Δ+14.84pt，w0/w1 DROP 双窗 0 胜；全窗 DROP 49 回合 -0.62%/-0.061B vs KEEP 55 回合 54.55%/+46.99%），但 bigWinnerDrop=2（PQS +155.79%@0、马上有¥ +139.75%@4.76）、缩量 47.1%、全窗 DROP ROI 仅 -0.62% → 按「不重创右尾」原则列 backlog（tail_risk/volume_drop），不是 rejected。其余 backlog：anchor15sMaxBuyBnb>=0.92468、riseLegTailJumpSharePct<=45.35、tradesRouterPct<=5.12/gmgnUserPct<=4.77（同子集）、top3BundleClusterHoldCircPct>=92、athVsFloorPct<=91.49。
- 【rejected 重点】maxBlockDropPct 低侧（阈值边界数据挖掘：≤8.02 -3.33% 但 ≤6 +8.84%、≤9 +5.99%，Nihao +402.96% 在 8.098 恰好保住；误伤 GEORGE +116.76%；T427 旧池同侧为正）、holderTrendCV 高侧（T14 已否决 + 误伤马上有¥ + DROP ROI -0.11% 近零）、top1/2HolderSupplyPct 族（T302 口径作废待裁）、smart 名单族（前视）、bundleClusterAmountRatio（用户裁定观察键）、bundleClusterSharePct（已替换旧流量键）、buyAmountCoreRatio（bigWinner+与 mm_uniform_buy_amount 双尾）、highestPrice（绝对价格）、bundle4WalletPerWalletMedianBnb/launchPostFirstSecondMaxWalletBuyBnb（薄样本）等；另 10 个触发判据键（tokenAgeSec/actTotalBnb/...）标记「判据已含该键」。
- 【事件/两尾/边界披露】① postPeakLiqPct 与已激活 mm_post_peak_dry(<16) 同键两侧截断，中间带 [16,56.8) + null 均为正；阈值 56.8 距大赢家汤圆 56.59 仅 0.21（备选 57.72）。② blockLiquidityCv 0.423 距 PQS(0.439) 仅 0.016（弃用扫描 0.438）；与 T427 旧池低侧正净额历史冲突已披露。③ firstBlockBuyAmountSharePct 阈值上移 37.66→38.0 以避开 GEORGE(37.58) 贴线，但 w3 DROP ROI +11.25% 为正。④ 微观捆绑块键在现行池仅 0/1 两值（≥3 已被共享臂拦），若 A/B 后要放宽共享臂阈值需同步复核。⑤ 本轮所有置换 p 为候选级未做全族 max-stat 校准（T427 旧池全族校准 p 0.16~0.90 警示），必须五窗引擎 A/B；近期 DROP n=2~6 属薄样本（recent_thin_sample 披露）。
- 【只读与分工】本报告只读分析，不改代码/注册表/策略包/台账/库、不执行 git 写；不删除任何实验行。与 A2（gate-injury-mm_early_confirm.json / loop-pointtype-injury-analyst 的放宽/拆门/豁免）严格独立，不合并收紧与放宽。
- 【实验前置校验】已核对新基线 104 回合对 P-7 6 原子臂阈值（launchFirstWaveWallets>=14 / firstBlockRiseFromLaunchPct>=71.84 / earlyReturn<=32.45 / launchMinVsFloorPct>=59.83 / blkNetBuyRatioPct<=15.56 / holdersExDust>=24）及既有共享臂命中均=0，确认基线确实跑在 PT286/FP144 且 6 臂已生效。

**经验教训**
- 新五窗 PT286/FP144 基线只剩 104 回合：P-7 6 原子臂落地后旧的 157 回合口径全部作废，必须按新基线重算，不得沿用上一轮数字；同时 104 回合里单窗 n=12~20、近期 DROP n=2~6 普遍薄，所有候选需带 recent_thin_sample/volume_drop 披露。
- 右尾依赖型（14 大赢家 +5.382B 占 105.4%）的类型里，单因子门必须同时报 bigWinnerDrop 与「阈值到最近大赢家的距离」：本轮扫描 top 的 tinyBuySharePct60s(0~4.76) 与 maxBlockDropPct(阈值 8.02 距 Nihao 8.098 仅 0.077)、blockLiquidityCv 0.438 距 PQS 0.439 仅 0.001、firstBlock 37.66 距 GEORGE 37.58 仅 0.08 全是贴线/边界伪信号；正式候选须回退到自然空档并披露备选阈值。
- 同键反尾/双尾截断要审中间段：postPeakLiqPct 已有 mm_post_peak_dry(<16)，新增高侧 >=56.8 前必须验证中间带 [16,56.8) 与 null fail-open 组的 ROI/pnl 均为正（本轮 72 回合 +30.05% / 18 null +34.01% 通过）。
- FA 缺失/null 键必须单独报 null 组与 engine keep：postPeakLiqPct 18 个 null 为「峰值就在当下」的好形状（+34.01%），fail-open 方向安全；maxBlockDropPct 24 个 null（无下跌证据）与低值同向，写进 rejected 原因。
- 台账/旧轮冲突要并列披露而不是隐藏：blockLiquidityCv 旧池 T427 低侧曾为正（+1.45B）、holderTrendCV 有 T14 否决、top2HolderSupplyPct 有 T302 口径作废——新基线方向与旧结论相反时只能列线索/backlog 或带风险披露送 A/B，不能静默重提。
- 置换校准：analysis 的 permutationP 是候选级 300 次未做全族 max-stat；T427 在旧池全族校准下 p 0.16~0.90，故本轮所有候选仅是 in-sample 线索，必须五窗引擎 A/B，且报告中同时给原样置换 p（1000 次）供比照。
- 上一轮 P-7 6-OR 复合臂已被用户裁定拆为 6 条原子臂，本轮严格遵守单因子单阈值（conditionCount=1/conditionShape=atomic）；新候选不得打包「主条件+多个理由」，多条独立有效条件拆成多条独立臂；已落 6 臂残余区间继续收紧均误伤右尾（实测），不动。

**下步（给 Lead/skeptic）**：4 条候选均为单变量、单因子、单阈值、仅 `mm_early_confirm.policy.factorCheckArmActivate` 新增一条显式激活臂，零新 FA 键，可直接按 `proposal-schema.md` 进入 skeptic pre_ab → 单变量五窗引擎 A/B（共享对照 1 套，每条独立处理臂）；与 A2 放宽/拆门候选分别独立 A/B，不合并。
