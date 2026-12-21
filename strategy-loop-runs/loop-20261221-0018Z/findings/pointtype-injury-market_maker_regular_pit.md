# market_maker_regular_pit · Track A2 误伤 / 放宽 / 拆门审计（loop-20261221-0018Z）

- 生成：2026-12-21T00:42:40.238Z · agent=`loop-pointtype-injury-analyst` · runId=`loop-20261221-0018Z` · 只读审计（零代码/库/git 写）
- 目标类型：`market_maker_regular_pit`（普通做市币，PT286 / FP144，主包 trading-standard-v1 v175，SPT6）
- 审计输入：`strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w0..w4.jsonl.gz`（2110 条该类型信号）+ `analysis.json` + 注册表 `point-type-router.js` / 门实现 `factor-pre-buy-check.js` + `docs/交易策略改进与Case台账.md` / `docs/strategy-loop-backlog.md`

## 0. 一句话结论

- **全 24 条已激活门臂 + 12 条触发条件子句 + 1 条 BP 隐门全覆盖**：24/24 逐臂 verdict、12/12 触发子句评估、隐门 `stuffing_gate` 单列；无静默跳过。
- **被拦 2080 / 已成交 30（recent 12）**；被拦中 **sole 仅 80 条（3.85%）**、multi 2000 条（96.2%）——24 臂高度共线，**单臂 remove/放宽/豁免只能放行该臂 sole 信号**（primary 与 blockedGates[0] 逐条一致 2080/2080）。
- **整体拆门方向为负**：sole 合并 ret300 均值 **-13.77%**、中位 -36.86%、胜率 18.75%（recent 30 条均值 -27.24%、胜率 13.33%）；`removalCandidates=[]`。
- **正式候选 2 个**（均单臂豁免分支、零新 FA 键、条件数=2，符合门控简单原则）：
  1. **A2-0018-1** `mm_machine_net_buy_heavy` 豁免 `bundleClusterSize <= 4`：放行 sole **3** 票，ret300 均值 **+233.95%**、中位 +24.25%、胜率 66.7%、**ex-top1 +6.67%**（含 w4 大赢家暖橘猫 +688.51%）；池 overall 均值 44.56→61.77（+17.22）、胜率 43.33→45.45（+2.12pt）、sum +701.85pp。**但 n=3 极薄、近期 w0/w1 无证据、与 T424 旧 A/B 相反——高风险**。
  2. **A2-0018-2** `mm_reg_act15s_overheated` 豁免 `maxBlockBuyBnb <= 0.96`：放行 sole **8** 票，ret300 均值 **+24.27%**、中位 +25.30%、胜率 62.5%、**ex-top1 +6.30%**、recent 2 票 +65.01%（无用 +150.05 / 脏大橘 -20.04）；坏票 3 条（ONE -53.03 / bLIGHTNING -64.14 / 脏大橘 -20.04）；池 均值 44.56→40.29（-4.27 稀释）、胜率 43.33→47.37（+4.04pt）、sum +194.18pp。**阈值位于 0.89~0.97 平台、非自然空档；单票/右尾依赖**。
- **其余 22 臂 keep**（其中 **13 臂 sole=0**：拆/放宽静态放行 0 信号），**5 条 backlog**（含 `mm_reg_post_gap_buy_thin` 豁免 `blkNetBuyRatioPct>=90` 仅放行 1 票 OG 且会使该臂成为 3 条件、违反门控简单原则，留 backlog A2-0018-B3）。

## 1. 样本口径、薄样本与右尾风险披露

| 口径 | n | 胜率 | ROI / ret300 | 中位 | 备注 |
|---|---:|---:|---:|---:|---|
| analysis 基线（成交回合口径） | 30 | 40% | ROI 27.16% / +1.629633B | -7.37% | recent(w0+w1) 12/ROI 8.45%/胜率 41.67% |
| audit 已成交 30 条（ret300 前瞻） | 30 | 43.33% | 均值 +44.5568% / sum +1336.704 | -27.4435% | 去 top1 均值 +27.0817%；去 top2 均值 +11.3107% |
| audit 已成交 recent（w0+w1） | 12 | 41.67% | 均值 +21.0385% | — | 逐窗：w0 5/−23.10、w1 7/+52.57（BOME +468.67 单票主导） |
| audit 被拦（全部门臂） | 2080 | 24.09% | 均值 -5.86% | -40.13% | 2080 条全部 multi 或 sole 命中 |
| audit 被拦 sole 合并 | 80 | 18.75% | 均值 -13.77% | -36.86% | 77 票；recent 30 条均值 -27.24%/胜率 13.33% |

- **样本薄**：本类型五窗仅 **30 回合 / 12 recent**；24 臂 sole 放行集合 0~21 条（正式候选 n=3 和 n=8）。
- **右尾依赖**：audit 已成交 30 条中位 ret300 **-27.44%**（负中位），均值靠右尾：top5 为 FLAPPY +551.3%、BOME +468.7%、中式英语 +388.9%、币安火种 +139.9%、Packz +136.4%；去 top1 后均值 27.08%、去 top2 后 11.31%。任何放行候选均同时报 ex-top1/ex-top2 与坏票反证。
- **审计口径**：`oc.ret300/max600/min600` 是信号价→300s / 600s 的价格前瞻收益（%），不是成交 ROI；逐臂反事实使用同一口径，不混用分析 ROI。

## 2. 分层与全池反事实框架

- blockedGates 分布（单信号命中并拦截的激活臂数）：1臂:80 / 2臂:197 / 3臂:394 / 4臂:384 / 5臂:386 / 6臂:266 / 7臂:177 / 8臂:113 / 9臂:51 / 10臂:25 / 11臂:6 / 12臂:1。
- **sole（1 臂）→ 移除/放宽该臂行为可变化**；**primary（链序首拒）≠ sole**：primary 高的臂（heavy_sell_pressure 138/138、notorious_holder 237/257、double_giant_block 432/636）拆掉仍被共拦臂拦住，**静态放行 0**。
- 全池反事实口径：`放行带 = 处理臂 sole 中满足放宽/豁免条件的信号`；`放行带整体 = 现有 30 条已成交 + 放行带`（唯一会进入执行池的新增）；`globalPoolCounterfactual` 报告 整体/逐窗/recent/ex-top1(按 ret300)/ex-top2/max600≥100/坏票（≤0、≤-20、worst min600）/与已成交 token 重叠。

## 3. 24 条已激活门臂逐臂 verdict

| # | 门臂 | 条件/阈值 | 被拦 | sole | primary | multi | 被拦 ret300 均值 | sole 均值 / 中位 / 胜率 | sole ex-top1 | sole recent (n/均值) | 阈值空档 | verdict | 理由要点 |
|---:|---|---|---:|---:|---:|---:|---:|---|---:|---|---|---|
| 1 | `mm_heavy_sell_pressure` 砸盘出货·买前卖压偏重 | blkNetBuyRatioPct < 0 AND currentVsLaunchPct > 110；豁免：currentVsLaunchPct <= 110 豁免（低价不拦） | 138 | 0 | 138 | 138 | 7.26% | — | — | 0 | blkNetBuyRatioPct < 0 (邻阈差 0.06)；currentVsLaunchPct > 110 | keep | blocked 138 / sole 0 / primary 138（全是链序首拒）/ multi 138；recent 43 均值 +12.14% 但 sole=0（拆/放宽放行 0 信号，全部同时被 reg_blk_net_buy_weak 等共拦 138/138）；阈值 blkNetBuyRatioPct<0 邻域密集（-… |
| 2 | `mm_notorious_holder` famous 行为·臭名昭著钱包重仓 | notoriousWalletCircPct >= 10 AND notoriousWalletSupplyPct >= 5 | 257 | 0 | 237 | 257 | 5.22% | — | — | 0 | notoriousWalletCircPct >= 10 (邻阈差 0.0243)；notoriousWalletSupplyPct >= 5 (邻阈差 0.0351) | keep | blocked 257 / sole 0 / primary 237 / multi 257；recent 78 均值 +28.29% 但 sole=0（primary 237 仍被其它臂共拦，拆本臂放行 0 信号）；阈值 notoriousWalletCircPct>=10 与 Supply>=5 邻域密集（gap 0.024… |
| 3 | `mm_giant_buy_block` 组织性·巨大购买块 | maxBlockBuyBnb >= 3 | 70 | 0 | 31 | 70 | 20.63% | — | — | 0 | maxBlockBuyBnb >= 3 (邻阈差 0.0402) | keep | blocked 70 / sole 0 / primary 31 / multi 70（与 mm_double_giant_block、mm_big_block_buy 70/70 共拦）。被拦 ret300 均值 +20.63%、recent 24 条 +46.13%（误伤嫌疑分高），但 sole=0：拆/放宽本臂静态放行 0… |
| 4 | `mm_double_giant_block` 组织性·双大捆绑块 | top2BlockBuyBnb >= 2.6 | 636 | 0 | 432 | 636 | 3.27% | — | — | 0 | top2BlockBuyBnb >= 2.6 (邻阈差 0.0025) | keep | blocked 636 / sole 0 / primary 432 / multi 636；recent 166 均值 -2.79%，sole=0（拆/放宽放行 0）；阈值 top2BlockBuyBnb>=2.6 邻域密集（2.5985/2.601），keep。 |
| 5 | `mm_big_buyer_dumping` 出货·大单钱包已开始出货 | dumpingBuyerMaxBuyBnb >= 1.5 AND dumpingBuyerLastSellSec <= 10（单笔买入>=1.5B 钱包在那笔后又卖出>=2笔 且 最近卖距今<=10s） | 32 | 0 | 0 | 32 | -0.24% | — | — | 0 | dumpingBuyerMaxBuyBnb >= 1.5 (邻阈差 0.0039)；dumpingBuyerLastSellSec <= 10 (邻阈差 0.2) | keep | blocked 32 / sole 0 / primary 0 / multi 32；recent 11 均值 +13.25% 但 sole=0；阈值 dumpingBuyerMaxBuyBnb>=1.5 邻域密集（1.4986/1.5025），keep。 |
| 6 | `mm_fast_block_pull` 点位形态·区块角度拉盘过快 | tradedBlkChg10Pct >= 50 | 311 | 6 | 186 | 305 | 4.07% | -22.18% / -29.55% / 16.67% | -32.00% | 2 / -29.00% | tradedBlkChg10Pct >= 50 (邻阈差 0.15) | keep | blocked 311 / sole 6 / primary 186 / multi 305。sole 6 均值 -22.18%、中位 -29.55%、胜率 16.67%、ex-top1 -32.00%、recent sole 2 均值 -29.00%（0 赢）。单阈值放宽 tradedBlkChg10Pct 50→72.94 … |
| 7 | `mm_pulse_leg` 点位形态·上涨腿一跳成形 | riseConcentrationPct >= 98 | 590 | 12 | 335 | 578 | -8.50% | -21.95% / -37.09% / 8.33% | -38.61% | 7 / -12.03% | riseConcentrationPct >= 98 (邻阈差 0.17) | keep | blocked 590 / sole 12 / primary 335。sole 12 均值 -21.95%、中位 -37.09%、胜率 8.33%（仅 w0 量子羊 +161.36%）、ex-top1 -38.61%、ex-top2 -41.53%、recent sole 7 均值 -12.03%（胜率 14.29%）；sol… |
| 8 | `mm_burst_then_dry` 点位形态·短时突拉后流动性消减 | maxBlockBuyBnb >= 1.41 AND postPeakLiqPct < 15 | 223 | 0 | 22 | 223 | 10.77% | — | — | 0 | maxBlockBuyBnb >= 1.41 (邻阈差 0.0044)；postPeakLiqPct < 15 (邻阈差 0.05) | keep | blocked 223 / sole 0 / primary 22 / multi 223；recent 67 均值 -0.06%，sole=0；双条件阈值 postPeakLiqPct<15 邻域密集（14.98/15.03）、maxBlockBuyBnb>=1.41 密集（1.4059/1.4103），keep。 |
| 9 | `mm_holder_stall` 参与结构·持有人增长停滞 | holderTrendMedianUp == 0 | 209 | 0 | 59 | 209 | -7.91% | — | — | 0 | holderTrendMedianUp == 0 | keep | blocked 209 / sole 0 / primary 59 / multi 209；recent 58 均值 -4.30%，sole=0；holderTrendMedianUp 取 0/1 离散（全 2110 信号中 0 稿 209 条全部已被拦）、放宽无放行对象，keep。 |
| 10 | `mm_multi_wallet_bundle` 参与结构·小额多钱包捆绑买盘占比过高 | bundle4WalletBuyerSharePct >= 60 AND bundle4WalletPerWalletMedianBnb < 0.14 | 332 | 6 | 90 | 326 | -6.36% | -55.21% / -57.94% / 0.00% | -55.51% | 4 / -57.48% | bundle4WalletBuyerSharePct >= 60 (邻阈差 0.49)；bundle4WalletPerWalletMedianBnb < 0.14 (邻阈差 0.0008) | keep | blocked 332 / sole 6 / primary 90 / multi 326。sole 6 全部亏损（-43.95 ~ -58.88%），均值 -55.21%、中位 -57.94%、胜率 0、ex-top1 -55.51%、recent sole 4 均值 -57.48%；3 条 max600≥100 均为先跌后弹… |
| 11 | `mm_exact_roundtrip` 反作弊识别·原数买回原数卖回 | exactRoundTripSellSharePct >= 60 AND crossWalletExactSellCount >= 2 | 188 | 1 | 46 | 187 | -13.40% | -22.81% / -22.81% / 0.00% | — | 0 | exactRoundTripSellSharePct >= 60 (邻阈差 1.12)；crossWalletExactSellCount >= 2 (邻阈差 2) | keep | blocked 188 / sole 1（COWIF w2 ret300 -22.81%、max600 39.23）/ primary 46 / multi 187；唯一 sole 负、recent blocked 65 均值 -26.95%（胜率 10.77%），keep。 |
| 12 | `mm_big_block_buy` 点位形态·单块大买单拉盘 | maxBlockBuyBnb >= 1.35 | 905 | 0 | 88 | 905 | 2.92% | — | — | 0 | maxBlockBuyBnb >= 1.35 (邻阈差 0.004) | keep | blocked 905 / sole 0 / primary 88 / multi 905；recent 247 均值 -4.43%，sole=0；阈值 maxBlockBuyBnb>=1.35 邻域密集（1.3473/1.3513），keep。 |
| 13 | `mm_first_block_pump_fade` 点位形态·首块急拉后买盘衰减 | firstBlockRiseFromLaunchPct >= 50 AND firstBlockBuyAmountSharePct >= 25 | 158 | 6 | 28 | 152 | -1.47% | -15.53% / -33.99% / 16.67% | -33.12% | 1 / -48.58% | firstBlockRiseFromLaunchPct >= 50 (邻阈差 0.17)；firstBlockBuyAmountSharePct >= 25 (邻阈差 0.05) | keep | blocked 158 / sole 6 / primary 28 / multi 152。sole 6 均值 -15.53%、中位 -33.99%、胜率 16.67%（唯一正 小丑鼻子 +72.41% w2）、ex-top1 -33.12%、recent sole 1 -48.58%。 Relax 任一阈值（firstBloc… |
| 14 | `mm_thin_main_blocks` 组织性·前期主买波次超小额多钱包捆绑 | launchBuyBundleWaves >= 2 AND launchBundleWaveMinWallets >= 8 AND launchBundleWaveMaxWalletBnb <= 0.17 | 47 | 0 | 4 | 47 | -22.65% | — | — | 0 | launchBuyBundleWaves >= 2 (邻阈差 2)；launchBundleWaveMinWallets >= 8 (邻阈差 2)；launchBundleWaveMaxWalletBnb <= 0.17 (邻阈差 0.0006) | keep | blocked 47 / sole 0 / primary 4 / multi 47；recent 25 均值 -50.41%，sole=0；三条件离散阈值，放宽放行 0 信号，keep。 |
| 15 | `mm_tail_quiet` 活跃度流动性·买点前尾窗买盘空白 | tailBuyBnb6s <= 0.99 AND prevTickGapBlocks >= 5 | 24 | 0 | 8 | 24 | -5.97% | — | — | 0 | tailBuyBnb6s <= 0.99 (邻阈差 0.0032)；prevTickGapBlocks >= 5 (邻阈差 2) | keep | blocked 24 / sole 0 / primary 8 / multi 24；recent 9 均值 -4.86%，sole=0；T358 已落定（FP108 误杀收紧版），keep。 |
| 16 | `mm_low_block_liquidity` 活跃度流动性·单块成交额过小弱庄 | blockLiquidityMedBnb <= 0.22；豁免：buyCountRatioPct>=73.9 ∧ bigBuyersCount>=8 豁免（活跃买盘+大户在场） | 291 | 3 | 78 | 288 | -11.75% | -38.85% / -37.35% / 0.00% | -30.66% | 2 / -46.30% | blockLiquidityMedBnb <= 0.22 (邻阈差 0.0005) | keep | blocked 291 / sole 3 / primary 78 / multi 288。sole 3 全亏（-23.97 / -37.35 / -55.25%），均值 -38.85%、ex-top1 -30.66%、recent sole 2 均值 -46.30%；放宽 blockLiquidityMedBnb 0.22→0… |
| 17 | `mm_micro_bundle_streak` 组织性协同·连续小额多钱包捆绑块 | microBundleBlockStreak >= 3 | 21 | 0 | 1 | 21 | 10.63% | — | — | 0 | microBundleBlockStreak >= 3 (邻阈差 2) | keep | blocked 21 / sole 0 / primary 1 / multi 21；recent 4 均值 +31.40%（75% 胜）但 sole=0（拆/放宽放行 0 信号）；T383 落定，keep。 |
| 18 | `mm_uniform_buy_amount` 组织性协同·买单额度同区间（单庄分仓） | buyAmountCoreRatio <= 2.2 AND buyAmountCoreCount >= 10 | 16 | 0 | 3 | 16 | -39.20% | — | — | 0 | buyAmountCoreRatio <= 2.2 (邻阈差 0.02)；buyAmountCoreCount >= 10 (邻阈差 2) | keep | blocked 16 / sole 0 / primary 3 / multi 16；recent 6 均值 -37.08%（0 胜），sole=0，keep。 |
| 19 | `mm_dev_partial_sell` 参与结构·dev 自买仓已部分减持（留存 50%~75%） | devSelfBuySupplyPct >= 7.5 AND devHoldSupplyPct >= 6（且留存比 50%~75%（devHoldSupplyPct 相对 devSelfBuySupplyPct）） | 117 | 0 | 9 | 117 | -16.55% | — | — | 0 | devSelfBuySupplyPct >= 7.5 (邻阈差 0.0278)；devHoldSupplyPct >= 6 (邻阈差 0.0197) | keep | blocked 117 / sole 0 / primary 9 / multi 117；recent 36 均值 -31.70%，sole=0，keep。 |
| 20 | `mm_holder_recent4_weak` 参与结构·最近4块持有者上涨步数不足 | holderTrendRecent4RiseCount < 3 | 905 | 5 | 122 | 900 | -9.56% | -38.30% / -41.15% / 20.00% | -47.88% | 3 / -27.70% | holderTrendRecent4RiseCount < 3 (邻阈差 2) | keep | blocked 905 / sole 5 / primary 122 / multi 900。sole 5：均值 -38.30%、中位 -41.15%、胜率 20%（唯一非负 羊苗 +0.03%）、ex-top1 -47.88%、recent sole 3 均值 -27.70%。阈值 holderTrendRecent4Rise… |
| 21 | `mm_machine_net_buy_heavy` 组织性协同·买前机器净买过重 | machineNetBuy180 >= 0.45 | 667 | 7 | 69 | 660 | -1.13% | 82.14% / -13.82% / 28.57% | -18.92% | 1 / -42.45% | machineNetBuy180 >= 0.45 (邻阈差 0.0012) | **exempt_branch** (A2-0018-1) | 被拦 667 信号中 sole 仅 7 条（其余 660 条多臂共拦，拆此单臂只影响这 7 条）。sole 7 条 ret300 均值 +82.14% 但中位 -13.82%、胜率 28.57%、ex-top1 -18.92%、ex-top2 -27.56%、recent(w0/w1) 仅 1 条 -42.45%——整体正均值完… |
| 22 | `mm_reg_blk_net_buy_weak` 卖压出货·最近9秒净买不占优 | blkNetBuyRatioPct <= 50.59 | 1319 | 7 | 60 | 1312 | -9.33% | -13.78% / -43.35% / 14.29% | -40.83% | 2 / -53.56% | blkNetBuyRatioPct <= 50.59 (邻阈差 0.11) | keep | PT-4 要求的补全审计：blocked 1319 / sole 7 / primary 60 / multi 1312（与 mm_reg_act15s_overheated 共拦 1209、mm_holder_recent4_weak 732、mm_big_block_buy 648、mm_double_giant_block… |
| 23 | `mm_reg_act15s_overheated` 点位形态·临近买点成交过热 | actTotalBnb15s >= 3.9668898916079063 | 1755 | 21 | 28 | 1734 | -5.06% | -13.79% / -36.58% / 33.33% | -21.99% | 7 / -17.01% | actTotalBnb15s >= 3.9668898916079063 (邻阈差 0.01) | **exempt_branch** (A2-0018-2) | 被拦 1755 信号中 sole 21 条（多臂 1734 条）。sole 21 均值 -13.79%、中位 -36.58%、胜率 33.3%、ex-top1 -21.99%、ex-top2 -24.67%，remove_gate 明确反证；同键阈值放宽（3.9669→4.97，放行 9 条）均值仅 +1.51%、ex-top1… |
| 24 | `mm_reg_post_gap_buy_thin` 点位形态·上涨腿断档后买盘薄 | legMaxGapSec > 0 AND legPostGapBuyBnb <= 0.594 | 370 | 5 | 5 | 365 | -1.22% | -18.96% / -26.69% / 20.00% | -35.67% | 1 / 47.85% | legPostGapBuyBnb <= 0.594 (邻阈差 0.0003)；legMaxGapSec > 0 | keep | 被拦 370，sole 5（均值 -18.96%、中位 -26.69%、胜率 20%、ex-top1 -35.67%、recent 100 条均值 -17.72%）——remove_gate/整体放宽阈值均负（legPostGapBuyBnb 0.594→0.1977 放行 4 条均值 -12.99%）。唯一正向子集：豁免 `b… |

### 隐门 / policy 直通

- `stuffing_gate`（buyPoint:stuffingOnly（BP 门，纯代码 exactEqualBlockMaxWallets>=8））：verdict **keep**；blocked 67 / sole 1 / 均值 -3.18%。sole 仅 1 条 QG（w2，ret300 -43.90%，max600 31.41），放行即负；blocked 67 整体均值 -3.18%、胜率 29.85%；keep（非 policy.factorCheckArmActivate，不计入 24 臂）
- `actFront`（）：verdict **keep**。policy.actFront=pass 直通，无拦截、不涉及放行
- `cheatCheck`（）：verdict **keep**。policy.cheatCheck=skip 未启用，无拦截、不涉及放行

## 4. 触发条件 condition 12 条因子子句放宽评估

> 结论：**12/12 verdict=needs_evidence，推荐 keep_current（不改触发腿）**。审计池只含已通过该子句并归入本类型的 2110 条信号，缺阈值另一侧（未触发/被其它类型先认领）的全帧样本，无法静态做「放宽后召回 + 坏票反证」；且该 condition 与主包 P26 买腿两层同文、类型排位先于 mm_early_confirm / 其它类型，放宽属分类/触发腿改动（违反「触发是触发、过滤是过滤」），须独立预扫描 + 引擎 A/B。

| 子句 | 2110 样本 min / p10 / med / p90 / max | 近边界±10% | 已成交均值 | 被拦均值 | 已成交范围 | verdict |
|---|---|---:|---:|---:|---|---|
| `tokenAgeSec >= 3` | 3.35 / 6.80 / 15.50 / 41.50 / 123.85 | 0 | 10.77 | 20.93 | [3.35, 66.10] | needs_evidence（keep_current（不改触发腿；触发是触发、过滤是过滤））|
| `actTotalBnb >= 2.5` | 2.50 / 2.81 / 4.54 / 8.96 / 32.68 | 175 | 2.95 | 5.48 | [2.52, 3.88] | needs_evidence（keep_current（不改触发腿；触发是触发、过滤是过滤））|
| `tradesPerSecSinceLaunch >= 1.5` | 1.50 / 1.69 / 2.79 / 5.51 / 16.22 | 182 | 3.04 | 3.30 | [1.53, 7.16] | needs_evidence（keep_current（不改触发腿；触发是触发、过滤是过滤））|
| `blockGapLe1Pct16 >= 80` | 80.00 / 81.25 / 87.50 / 100.00 / 100.00 | 1226 | 88.41 | 89.29 | [80.00, 100.00] | needs_evidence（keep_current（不改触发腿；触发是触发、过滤是过滤））|
| `bundle2WalletBnbSharePct >= 60` | 60.02 / 64.47 / 79.63 / 94.46 / 100.00 | 284 | 84.15 | 79.34 | [64.28, 99.42] | needs_evidence（keep_current（不改触发腿；触发是触发、过滤是过滤））|
| `firstBlockBuySupplyPct < 25` | 0.06 / 2.79 / 10.05 / 18.06 / 24.96 | 50 | 6.02 | 10.52 | [0.25, 17.45] | needs_evidence（keep_current（不改触发腿；触发是触发、过滤是过滤））|
| `launchBundleClusterSharePct <= 40` | 0.10 / 7.90 / 16.50 / 29.60 / 40.00 | 70 | 25.04 | 17.56 | [8.20, 33.90] | needs_evidence（keep_current（不改触发腿；触发是触发、过滤是过滤））|
| `currentVsLaunchPct >= 80` | 80.05 / 93.49 / 143.56 / 236.94 / 300.00 | 130 | 128.62 | 155.05 | [83.16, 192.11] | needs_evidence（keep_current（不改触发腿；触发是触发、过滤是过滤））|
| `currentVsLaunchPct <= 300` | 80.05 / 93.49 / 143.56 / 236.94 / 300.00 | 96 | 128.62 | 155.05 | [83.16, 192.11] | needs_evidence（keep_current（不改触发腿；触发是触发、过滤是过滤））|
| `tradedBlkCount >= 8` | 8.00 / 9.00 / 18.00 / 42.00 / 70.00 | 211 | 11.07 | 22.07 | [8.00, 51.00] | needs_evidence（keep_current（不改触发腿；触发是触发、过滤是过滤））|
| `tradedBlkCount <= 70` | 8.00 / 9.00 / 18.00 / 42.00 / 70.00 | 33 | 11.07 | 22.07 | [8.00, 51.00] | needs_evidence（keep_current（不改触发腿；触发是触发、过滤是过滤））|
| `minMaxBlockSpan >= 8` | 8.00 / 8.00 / 14.00 / 32.00 / 60.00 | 304 | 11.00 | 17.49 | [8.00, 51.00] | needs_evidence（keep_current（不改触发腿；触发是触发、过滤是过滤））|

## 5. 正式候选（2 个）

### A2-0018-1 — 普通做市币门臂 mm_machine_net_buy_heavy 增加豁免分支：bundleClusterSize <= 4 放行

- **track/subflow/direction**：`existing_pointtype_injury_relax` / `injury_relax` / `exempt` / type `gate_arm` / status `proposed`
- **targetGateArm**：`mm_machine_net_buy_heavy`；**currentThreshold**：`machineNetBuy180 >= 0.45`；**proposedThresholdOrAction**：豁免分支：arm 仅在 machineNetBuy180 >= 0.45 AND bundleClusterSize > 4 时拦（bundleClusterSize <= 4 豁免；键缺失/非有限数不豁免，保持现行拦截）
- **sole/multi**：sole 7 / multi 660；本候选实际放行 **3** 条 sole（multi 仍被其它臂拦→0 放行）
- **auditSource**：{"files":["strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w0.jsonl.gz","...w1","...w2","...w3","...w4"],"pointType":"market_maker_regular_pit","records":2110,"blocked":2080,"executed":30,"recentExecuted":12,"note":"oc.ret300/max600/min600 = audit 信号反事实前瞻收益（信号价→300s/600s 最高最低），非成交 ROI"}

**机制（mechanism）**：普通做市币买点前 180 秒机器名单钱包（静态名单 arbitrager/sandwich_bot）净买入 >=0.45 BNB 时，原本推断为机器先买、短期易被砸/做市方先洗。但其中一类票的 machineNetBuy180 高、而窗口内最大「同 block 首买簇」钱包数 bundleClusterSize 很小（<=4）：净买来自分散的机器流、没有大型同块首买捆绑簇，缺少协同拉盘→集中出货的结构（更接近常规做市接盘，而非被协同机器+捆绑钱包收割）。这类被拦信号在近五窗中反而包含大赢家（暖橘猫 w4 ret300 +688.5%）。

**因子含义（factorMeaning）**：machineNetBuy180 = 买点 fire 帧前 180 秒机器名单（静态名单，T345 v3：arbitrager/sandwich_bot）钱包净买入 BNB（买 + 卖 −），FA 既有键，缺键/非有限数 fail-open；值越大说明机器人短期买入越多。bundleClusterSize = 窗内最大「同 block 首买簇」钱包数（FA 既有键，空窗 0 有证据零值），度量是否有一批钱包在同一区块集中首买（捆绑/协同）；<=4 表示没有大首买簇。两键均事前可得、零新 FA 键。

**改法含义（changeExplanation）**：改在已激活显式门臂 mm_machine_net_buy_heavy 的判定：命中条件由 machineNetBuy180 >= 0.45 变为 machineNetBuy180 >= 0.45 AND bundleClusterSize > 4（即 bundleClusterSize <= 4 时豁免不拦）。不放宽触发腿、不改主包 P26、不改事件类型判据、不改其它类型 policy。净效果：本臂继续拦「机器净买重 + 有大型同块首买簇」的协同票，但放行「机器净买重 + 无大首买簇」的 3 条 sole 信号（w3 1 条 / w4 2 条）。

**静态证据（staticEvidence）**：

| 放行信号 | 窗口 | 时刻 | ret300 | max600 | min600 |
|---|---|---|---:|---:|---:|
| GreatRSI `0x88cba91088b4632892e67ee10aff7c8faddd7777` | w3 | 2026-12-14T13:12:11 | -10.91% | 15.28% | -46.88% |
| 暖橘猫 `0x4cf7ef4460ac251ec40cbe8ff5317c9221a07777` | w4 | 2026-12-12T01:08:05 | 688.51% | 688.51% | -11.44% |
| 波比 `0x9bcc9df5e9320e74cd02db6bf0a1b152811d7777` | w4 | 2026-12-11T03:16:28 | 24.25% | 109.87% | -24.47% |

- 放行带整体：n=3（3 票）、ret300 均值 **233.95%**、中位 24.25%、胜率 66.67%（2/3）、sum +701.85pp、ret600 均值 208.04%、max600≥100 **2** 票、min600 均值 -27.59%（worst -46.88%）、≤-20% 0 条
- ex-top1（按 ret300）: **6.67%**（去掉 0x4cf7ef4460ac251ec40cbe8ff5317c9221a07777）；ex-top2: **-10.91%**
- 逐窗放行：w0 n=0；w1 n=0；w2 n=0；w3 n=1/均值 -10.91%/胜 0.00%；w4 n=2/均值 356.38%/胜 100.00%
- recent(w0+w1) 放行：n=0
- **全池反事实（放行带整体 + 已成交 30）**：n=33、ret300 均值 61.77%（Δ vs 已成交 17.22）、中位 -16.49%、胜率 45.45%（Δ 2.12pt）、sum 2038.55（Δ +701.85pp）
- 整体逐窗：w0 n=5/均值 -23.10%/胜 40.00%；w1 n=7/均值 52.57%/胜 42.86%；w2 n=4/均值 13.87%/胜 25.00%；w3 n=11/均值 51.65%/胜 36.36%；w4 n=6/均值 193.75%/胜 83.33%；recent n=12/均值 21.04%/胜 41.67%
- **top5/bigWinner 误伤**：不新拦任何已成交赢家；top5 已成交与放行集合 token 重叠=[]；放行 bigWinner(max600≥100)：[{"sym":"暖橘猫","window":"w4","ret300":688.51,"max600":688.51},{"sym":"波比","window":"w4","ret300":24.247,"max600":109.874}]
- **坏票反证**：放行中亏损 [{"sym":"GreatRSI","window":"w3","ret300":-10.911,"min600":-46.88}]；≤-20% 0 条；min600 均值 -27.59%、worst -46.88%
- **分支联合命中**：{"totalArmHit":667,"branchHit":383,"sole":3,"multiStillBlocked":380,"multiStillBlockedRet300Mean":-1.4535} — bundleClusterSize<=4 在本臂全部 667 条命中里命中 383 条；其中 380 条仍被其它臂共拦（均值 −1.45%），静态真正放行仅 sole 3 条
- **阈值空档**：[]；{"sweepSoleValues":[{"sym":"HUAN","ret300":-42.453,"bcs":5,"top1":11.286437830438414},{"sym":"뵤","ret300":-40.882,"bcs":5,"top1":14.228850597485035},{"sym":"GreatRSI","ret300":-10.911,"bcs":4,"top1":13.592428055781284},{"sym":"ENERGY","ret300":-29.716,"bcs":6,"top1":9.669304405508628},{"sym":"パンチ","ret300":-13.824,"bcs":6,"top1":8.571416032052118},{"sym":"暖橘猫","ret300":688.51,"bcs":4,"top1":9.100281943954643},{"sym":"波比","ret300":24.247,"bcs":3,"top1":8.485526839262842}],"threshold":4,"gap":"sole bundleClusterSize 取值 3/4/4 vs 5/5/6/6：阈值 4 位于自然空档 4→5；<=5 会纳入 HUAN(-42.45) 与 뵤(-40.88)，均值跌至 +123.7%、ex-top1 翻负(-17.5)；>=5 全部为负"}

**风险 flags**：`thin_sample`、`single_ticket_dependence`、`multiple_testing`、`recent_no_new_evidence`、`conflicts_with_prior_AB(T424 FP140 五窗 +8.3pt / 5/5 窗)`、`tail_event`；放行仅 3 条 sole 信号（3 票）；其中暖橘猫 +688.51% 为单票极值，ex-top1 仅 +6.67%（波比 +24.25 与 GreatRSI -10.91 两票），n 极薄且无置换 p；豁免依赖对 346 个既有因子做单因子切分扫描（multiple testing 风险）；放行票全在 w3/w4，recent(w0/w1) 零信号；该臂 T424 五窗引擎 A/B 曾显示 +8.3pt/5/5 窗/top5 0，本候选为窄豁免（非拆臂）但目前静态证据只覆盖这 3 条，需 skeptic pre_ab 裁量与全局五窗 A/B 验证；bundleClusterSize 口径为窗内最大同块首买簇钱包数（短窗），与「机器净买 180s」时间尺度不同，机制解释需 skeptic 重点审查。

**拟落形式（change）**：`src/market-analysis/factor-pre-buy-check.js`；arm `mm_machine_net_buy_heavy`；condition `machineNetBuy180 >= 0.45 AND bundleClusterSize > 4`；conditionShape `evidence_gated` / conditionCount 2 / independentClauseCount 1；新 FA 键=[]；主包改动=false；只给已激活臂加豁免分支；键缺失/非有限数不豁免（保持现状拦截=fail-closed 不变）。零新 FA 键。预期 FACTOR_PREBUY_VERSION bump，PT 版本不变（注册表判据/清单不变；以实际实现为准）。

**台账/前案核对**：T424 FP140 落定（旧五窗）；按「重复提案需新五窗/新机制证据」：本次为 T424 之后新五窗（PT286/FP144）+ 窄豁免新机制（bundleClusterSize），并披露与旧 A/B 的冲突。

### A2-0018-2 — 普通做市币门臂 mm_reg_act15s_overheated 增加豁免分支：maxBlockBuyBnb <= 0.96 放行

- **track/subflow/direction**：`existing_pointtype_injury_relax` / `injury_relax` / `exempt` / type `gate_arm` / status `proposed`
- **targetGateArm**：`mm_reg_act15s_overheated`；**currentThreshold**：`actTotalBnb15s >= 3.9668898916079063`；**proposedThresholdOrAction**：豁免分支：arm 仅在 actTotalBnb15s >= 3.9668898916079063 AND maxBlockBuyBnb > 0.96 时拦（maxBlockBuyBnb <= 0.96 B 豁免；键缺失/非有限数不豁免，保持现行拦截）
- **sole/multi**：sole 21 / multi 1734；本候选实际放行 **8** 条 sole（multi 仍被其它臂拦→0 放行）
- **auditSource**：{"files":["strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w0.jsonl.gz","...w1","...w2","...w3","...w4"],"pointType":"market_maker_regular_pit","records":2110,"blocked":2080,"executed":30,"recentExecuted":12,"note":"oc.ret300/max600/min600 = audit 信号反事实前瞻收益"}

**机制（mechanism）**：普通做市币买点前 15 秒买+卖总成交额 >=3.9669 B 时，原臂推断为临近买点成交过热/追高段。但「过热」有两种结构：① 单个区块内大买单把价格一下顶上去（maxBlockBuyBnb 高——买点接在拉盘块顶部，真危险）；② 多个区块/多钱包分散成交累积的高换手（maxBlockBuyBnb 低，≤0.96 B，没有单块巨鲸推价）。② 的过热来自参与广度而非单笔冲击，仍可能由散户/多钱包接力承接，不应与单块大单脉冲同罪。豁免 maxBlockBuyBnb <= 0.96 后，该臂只保留「大单块过热」拦截，放行分散成交型过热。

**因子含义（factorMeaning）**：actTotalBnb15s = 买点 fire 帧前 15 秒滑窗内买+卖总成交额（BNB，FA act 族 10s 滑窗的 15s 口径键，写点钱包段），越高=临近买点越热。maxBlockBuyBnb = 全史单个区块内买入总额最大值（BNB，既有 FA 键；与 mm_giant_buy_block / mm_big_block_buy / mm_burst_then_dry 共用），度量是否有单块大买单推价。两键均事前可得、零新 FA 键。

**改法含义（changeExplanation）**：改在已激活显式门臂 mm_reg_act15s_overheated 的判定：命中条件由 actTotalBnb15s >= 3.9669 变为 actTotalBnb15s >= 3.9669 AND maxBlockBuyBnb > 0.96（即 maxBlockBuyBnb <= 0.96 时豁免不拦）。不改触发腿/主包 P26/其它类型 policy。净效果：保留「15s 过热且存在 >0.96B 单块大买单」的追高票拦截，放行 8 条「15s 过热但无单块大买单（分散成交）」的 sole 信号。

**静态证据（staticEvidence）**：

| 放行信号 | 窗口 | 时刻 | ret300 | max600 | min600 |
|---|---|---|---:|---:|---:|
| 脏大橘 `0x015fba2bea41d2acff0727e0dc02664b3a857777` | w0 | 2026-12-20T15:32:19 | -20.04% | 19.13% | -40.17% |
| 无用 `0xd31cab3fb0fcad5d0bcaf5573b84377caf8a7777` | w1 | 2026-12-18T08:20:28 | 150.05% | 198.44% | 0.00% |
| 羴 `0x35b2dbf77ff65e1cf1f0c76746fbd2d8993d7777` | w2 | 2026-12-15T13:17:40 | 61.17% | 114.39% | -12.78% |
| ONE `0x376e66def018365a747341f4024711b6fed4ffff` | w2 | 2026-12-16T14:29:35 | -53.03% | 99.88% | -54.24% |
| 咩咩 `0x37c5a40b5361fe4bc0decb76388f286e5e197777` | w3 | 2026-12-14T11:40:29 | 29.02% | 191.32% | -17.32% |
| 小北 `0xd3f552e09156a05150083d0fd1ae2c7c79677777` | w3 | 2026-12-14T08:34:13 | 21.58% | 56.57% | -33.35% |
| Lee `0xd6d846939d1388f6e59f114a72897d30c0b47777` | w4 | 2026-12-11T11:39:20 | 69.56% | 75.80% | -27.41% |
| bLIGHTNING `0xf828899f5d5791920fff78012cdea58bc3fd7777` | w4 | 2026-12-12T09:17:23 | -64.14% | 12.13% | -64.14% |

- 放行带整体：n=8（8 票）、ret300 均值 **24.27%**、中位 25.30%、胜率 62.50%（5/8）、sum +194.18pp、ret600 均值 -16.04%、max600≥100 **3** 票、min600 均值 -31.18%（worst -64.14%）、≤-20% 3 条
- ex-top1（按 ret300）: **6.30%**（去掉 0xd31cab3fb0fcad5d0bcaf5573b84377caf8a7777）；ex-top2: **-4.24%**；ex-top1（按 max600）: 6.30%
- 逐窗放行：w0 n=1/均值 -20.04%/胜 0.00%；w1 n=1/均值 150.05%/胜 100.00%；w2 n=2/均值 4.07%/胜 50.00%；w3 n=2/均值 25.30%/胜 100.00%；w4 n=2/均值 2.71%/胜 50.00%
- recent(w0+w1) 放行：n=2 / 均值 65.01% / 胜率 50.00%
- **全池反事实（放行带整体 + 已成交 30）**：n=38、ret300 均值 40.29%（Δ vs 已成交 -4.27）、中位 -18.26%、胜率 47.37%（Δ 4.04pt）、sum 1530.88（Δ +194.18pp）
- 整体逐窗：w0 n=6/均值 -22.59%/胜 33.33%；w1 n=8/均值 64.75%/胜 50.00%；w2 n=6/均值 10.60%/胜 33.33%；w3 n=12/均值 52.47%/胜 50.00%；w4 n=6/均值 75.86%/胜 66.67%；recent n=14/均值 27.32%/胜 42.86%
- **top5/bigWinner 误伤**：不新拦任何已成交赢家；top5 已成交与放行集合 token 重叠=[]；放行 bigWinner(max600≥100)：[{"sym":"无用","window":"w1","ret300":150.05,"max600":198.44},{"sym":"羴","window":"w2","ret300":61.17,"max600":114.395},{"sym":"咩咩","window":"w3","ret300":29.02,"max600":191.324}]
- **坏票反证**：放行中亏损 [{"sym":"脏大橘","window":"w0","ret300":-20.035,"min600":-40.175},{"sym":"ONE","window":"w2","ret300":-53.031,"min600":-54.241},{"sym":"bLIGHTNING","window":"w4","ret300":-64.137,"min600":-64.137}]；≤-20% 3 条；min600 均值 -31.18%、worst -64.14%
- **分支联合命中**：{"totalArmHit":1755,"branchHit":238,"sole":8,"multiStillBlocked":230,"multiStillBlockedRet300Mean":-2.9622} — maxBlockBuyBnb<=0.96 在本臂 1755 条命中里命中 238 条；其中 230 条仍被其它臂共拦（均值 -2.96%），静态真正放行仅 sole 8 条
- **阈值空档**：["threshold_dense_no_natural_gap","threshold_cliff(>0.987 ex-top1 转负)"]；{"threshold":0.96,"sweepFromSole":[["<=0.8914",6,25.51,0.6],["<=0.9529/0.96",8,24.27,6.3],["<=0.9714",9,17.64,1.08],["<=0.987",10,10.91,-4.54],["<=1.0",12,10.08,-2.64],["<=1.261",20,-14.1,-22.74]],"nearestBelow":0.9529,"nearestAbove":0.9714,"note":"阈值位于平台带 0.89~0.97（均值 +17.6~+25.5% / ex-top1 +0.6~+10.7%），邻阈敏感非自然空档；>0.987 ex-top1 翻负、>1.26 均值翻负（remove_gate 方向反证）"}

**风险 flags**：`thin_sample`、`multiple_testing`、`threshold_dense_no_natural_gap`、`threshold_cliff(>0.987 ex-top1 转负)`、`single_ticket(无用 +150 主导 recent)`、`right_tail_dependence`、`recent_2_signals_only`；放行仅 8 条 sole 信号（8 票）：均值 +24.27% 但中位 +25.30%、胜率 5/8；ex-top1 +6.30% 正但 ex-top2 -4.24%；recent(w0/w1) 仅 2 条（w0 脏大橘 -20.04、w1 无用 +150.05），recent 正值完全由单票无用贡献；坏票反证 3 条 ≤-20%（ONE -53.03 / bLIGHTNING -64.14 / 脏大橘 -20.04，worst min600 -64.14）；池整体（30→38）：ret300 均值 44.56→40.29（-4.27，稀释）、中位 -27.44→-18.26、胜率 43.33→47.37（+4.04pt）、sum +194.18pp；阈值 0.96 位于密集取值带（邻阈 0.9529/0.9714），且对 346 个因子的单因子扫描产生（multiple testing）；与 T432 P4 落定的原臂效果可能存在交互（需全局五窗 A/B）。

**拟落形式（change）**：`src/market-analysis/factor-pre-buy-check.js`；arm `mm_reg_act15s_overheated`；condition `actTotalBnb15s >= 3.9668898916079063 AND maxBlockBuyBnb > 0.96`；conditionShape `evidence_gated` / conditionCount 2 / independentClauseCount 1；新 FA 键=[]；主包改动=false；只给已激活臂加豁免分支；键缺失/非有限数不豁免（保持现状拦截）。零新 FA 键。预期 FACTOR_PREBUY_VERSION bump，PT 版本不变（以实际实现为准）。

**台账/前案核对**：T432 P4 落定（旧五窗 +2.47pt/5/5 窗/缩量 10.88%/bigWinner 筷子 1）；backlog PT-2 曾被 skeptic reject，要求同键再提须有新机制证据（如 actTotalBnb15s−actTotalBnb10s 或比值）并解决单票依赖/右尾误伤。本候选不改同键阈值，改用新机制因子 maxBlockBuyBnb 作豁免分支，并明确披露单票/右尾/阈值平台风险。

## 6. Backlog / 观察（不进入本轮正式 A/B 优先队列）

| ID | 方向 | 门臂 | 摘要 | 为何 backlog | 核心数字 |
|---|---|---|---|---|---|
| A2-0018-B1 | exempt | `mm_reg_post_gap_buy_thin` | 豁免 blkNetBuyRatioPct >= 90（放行 OG w0 +47.85%） | 门控简单原则：该臂已有 2 条件（legMaxGapSec>0 ∧ legPostGapBuyBnb<=0.594），加豁免成 3 条件超 maxConditions=2；且只放行 1 条单票（OG w0 ret300 +47.85%、max600 95.55%）；需 Lead/skeptic 决定是否拆臂或把豁免并入证据门。 | {"sole":{"n":1,"uniqueTokens":1,"ret300Mean":47.849,"ret300Median":47.849,"ret300Sum":47.849,"ret600Mean":95.546,"winRatePct":100,"posCount":1,"negCount":0,"loserSharePct":0,"leNeg20Count":0,"max600Gte100Count":0,"min600Mean":-7.355,"min600Worst":-7.355,"windo |
| A2-0018-B2 | relax | `mm_reg_act15s_overheated` | 同键阈值放宽 actTotalBnb15s 3.9669 → 4.97（放行 9 条） | 同键重复方向受 backlog PT-2 约束（需新机制证据）；静态放行 9 条均值 +1.51%、中位 -36.58%、ex-top1 -17.06%、recent 3 条 +24.94% 但由单票无用 +150 主导；邻阈 4.9948 均值翻负（-0.64%），阈值悬崖。优先用 A2-0018-2 的新机制豁免分支替代。 | {"releasedN":9,"ret300Mean":1.511,"ret300Median":-36.581,"exTop1":-17.057,"exTop2":-28.232,"recentN":3,"recentMean":24.944,"big100":4,"leNeg20":5,"note":"阈值 4.97 前后分别 4.9684(n9)/4.9948(n10)"} |
| A2-0018-B3 | relax | `mm_fast_block_pull` | 阈值放宽 tradedBlkChg10Pct 50 → 72.94（只放行 1 条 币安领头羊 +26.93%） | knife-edge 阈值悬崖：邻阈 73 即纳入 GOATKING -36.66%，均值翻负（-4.87%）；sole 6 中其余 5 条全亏；T327 已明确不改该臂（盲区放宽否证）、台账 7603 记 50→40 伤两窗与金狗；n=1 过薄且无阈值平台。 | {"releasedAt72_94":[{"sym":"币安领头羊","w":"w2","ret300":26.934,"max600":137.673}],"releasedAt73":[{"sym":"GOATKING","w":"w2","ret300":-36.664},{"sym":"币安领头羊","w":"w2","ret300":26.934}],"meanAt73":-4.865} |
| A2-0018-B4 | remove_gate | `mm_machine_net_buy_heavy` | 整臂移除（放行 sole 7 条）— 不推荐，替代 A2-0018-1 的粗粒度对照 | sole 7 均值 +82.14% 但中位 -13.82%、胜率 2/7、ex-top1 -18.92%、ex-top2 -27.56%、recent 1 条 -42.45%；正均值全靠单票暖橘猫 +688.51%；与 T424 五窗引擎 A/B（+8.3pt/5/5 窗）相反。仅作 A/B 粗对照留档，不建议主推。 | {"released":{"n":7,"uniqueTokens":7,"ret300Mean":82.1387,"ret300Median":-13.824,"ret300Sum":574.971,"ret600Mean":71.403,"winRatePct":28.57,"posCount":2,"negCount":5,"loserSharePct":71.43,"leNeg20Count":3,"max600Gte100Count":2,"min600Mean":-32.6601,"min600Worst |
| A2-0018-B5 | relax | `mm_giant_buy_block` | 阈值放宽 maxBlockBuyBnb 3 → 5（G-P-20261220-1 前案） | 重复否证方向：T433 续复核 sole ex-top2 -40.8% 不成立（已否证）；当前五窗 sole=0（70 条全 multi 共拦），放宽静态放行 0 信号。 | {"sole":0,"blocked":70,"primary":31,"multi":70,"recentMean":46.13} |

## 7. 台账已否证方向核对

- **T106**：旧买腿删集中度门+短窗净买 20（2026-10-29），与本轮做市显式激活臂放宽/豁免无交集；未重提。
- **T313 续二十三**：做市币卖出侧三类改法（快止损/捆绑离场不做做市币/落袋止损免在场门）全部否证；本轮只审买入侧因子门，未触及。
- **T315**：early_liquidity_entry / even_liquidity_release 两试验类型否证停用（PT-174 已删）；不重提、不混入。
- **T368**：做市形态持续检测豁免（首买做市仓位+亏损）两版五窗 A/B 均负已回滚；卖侧，不涉及本轮买入侧豁免。
- **T384**：做市系四类型停用 mm_pure_pair_share / mm_famous_heavy（PT228）；两臂已不在 policy.factorCheckArmActivate（24 臂清单无它们），未重提。
- **T432**：落定 mm_reg_blk_net_buy_weak(P3)/mm_reg_act15s_overheated(P4)/mm_reg_post_gap_buy_thin(P5) 及 HHR 两臂；G-P-4 否证。本轮对 P3/P4/P5 做新五窗误伤审计：P3/P5 keep 为主（P5 留 1 条门控简单冲突 backlog），P4 给出新机制豁免候选 A2-0018-2 并明确 backlog PT-2 约束。
- **T424**：mm_machine_net_buy_heavy FP140 落定（旧五窗 +8.3pt/5/5窗）；候选 A2-0018-1 基于 T424 后新五窗 w4 大赢家暖橘猫被拦 + 新机制 bundleClusterSize 窄豁免，披露与 T424 的冲突，需新 A/B。
- **T327**：mm_fast_block_pull 不足 11 块盲区放宽否证、不改该臂；本轮 50→72.94 列 backlog 而非正式。
- **T341**：mm_pulse_leg 判据替换试跑未采用、维持现行；本轮 keep，不重提。
- **T313 续十八/续十九**：mm_pulse_leg 柔性腿三候选全否证、用户裁定照落；本轮 keep。
- **G-P-20261220-1**：mm_giant_buy_block 3→5 已在 T433 续复核否证（sole ex-top2 -40.8%）；当前 sole=0，不重提。

## 8. 下一步（交 Lead / skeptic）

1. 两个正式候选（A2-0018-1 / A2-0018-2）均为**单臂豁免分支**、零新 FA 键、不改触发腿/主包/注册表 policy 清单；若 Lead 合并进 proposal，请分别作为独立处理臂（不同 pointType 相同/不同均可；同类型不合并）。
2. skeptic pre_ab 重点：A2-0018-1 的 n=3 / 单票依赖 / 与 T424 旧 A/B 冲突 / 180s vs 窗口 bundleClusterSize 口径；A2-0018-2 的阈值平台密集合（0.96 非自然空档）/ 无用单票主导 recent / 3 条坏票。
3. 全局五窗引擎 A/B（对照 = 当前 PT286/FP144 新五窗基线；处理 = 仅候选豁免生效）：核 ROI/胜率/逐窗/recent/缩量/top5/bigWinner/毕业误伤/完整性三条。
4. Backlog A2-0018-B1（post_gap 豁免 blkNet≥90）需先由 Lead/skeptic 裁定门控简单冲突（该臂现有 2 条件 +豁免=3 条件 > maxConditions=2）是否允许拆臂或重构证据门。
5. 结构性事实供后续轮次：本类型 24 臂 sole 仅 3.85%，后续放宽/拆门分析必须先看 sole；大多数被拦信号由多臂共线（主要共拦者：mm_reg_act15s_overheated 1755、mm_reg_blk_net_buy_weak 1319、mm_big_block_buy 905、mm_holder_recent4_weak 905 等）——若要提系统级放宽，需处理多臂组合（不属本轮单臂门控简单范围）。

## 9. 经验（lessons）

- market_maker_regular_pit 24 条显式激活臂高度共线：被拦 2080 条里 sole 仅 80 条（3.85%），拆单臂绝大多数零效果；Track A2 必须先做 sole/primary/multi 分层再谈放宽。
- 被拦集合 ret300 均值正（如 mm_giant_buy_block +20.63%、mm_notorious_holder +5.22%）不能直接判误伤：它们 sole=0 或有 sole 集合 ex-top 为负，全臂拆放 0 或负。
- 单票大赢家（暖橘猫 +688.5%、无用 +150.1%）会扭曲 sole 均值：必须同时报 ex-top1/ex-top2 与坏票反证；候选 A2-0018-1/2 的 ex-top1 已转正但仍属极薄样本。
- 门控简单原则落地：现有 2 条件臂（mm_reg_post_gap_buy_thin）再加豁免会成 3 条件，不能当正式候选，须先拆臂或重构证据门。
