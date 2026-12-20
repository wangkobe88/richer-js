# 金狗误伤分析（loop-20261220-1355Z）

> 与 `findings/golden-dog.md` §3 同源；机读全量见 `findings/golden-dog-mis-injury.json`。

- 基线：PT284/FP142/SPT6/v175（commit e1b9d2bc）；金狗 B 桶 71 只（w0 32 + w1 39）；五窗全信号审计 5,820 条 BUY 信号（w0 839/w1 1071/w2 1615/w3 1173/w4 1122）。
- 口径：sole = factorCheck.gates 仅本臂 blocked；primary = 门链首个有效拒；hyp300 = 0.2×ret300%/100；ex-top1/ex-top2 剔除单信号最大盈利后重算；in-sample 仅方向，须五窗引擎 A/B。

## 1. 逐臂误伤表

| 臂 | 家族 | 金狗 B 被拦(票/信号) | 金狗 primary 票 | 金狗 sole 票 | 普通票被拦 | 普通中位最高涨幅 | 五窗 any/sole | sole hyp300(B) | sole ROI | sole ex-top1 / ex-top2 | 既往 → 本轮 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| `high_hold_60s_band` | HHR 显式激活保护臂（门控挡住） | 48/100 | 40 | 6 | 717 | 260.11% | 1491/109 | 1.985 | 9.11% | 4.72% / 1.61% | keep → keep |
| `high_hold_peak_dry` | HHR 显式激活保护臂（门控挡住） | 28/53 | 28 | 6 | 280 | 248.52% | 563/69 | 1.301 | 9.42% | 2.8% / 1.57% | keep → exempt_candidate |
| `mm_reg_act15s_overheated` | 做市系显式激活保护臂（门控挡住） | 27/63 | 0 | 0 | 782 | 187.28% | 1845/21 | -0.213 | -5.08% | -15.09% / -20.33% | keep → keep |
| `high_hold_sell_tick_heavy` | HHR 显式激活保护臂（门控挡住） | 25/62 | 1 | 0 | 366 | 259.84% | 891/27 | 0.119 | 2.2% | -1.73% / -4.3% | keep → keep |
| `high_hold_act90_heavy` | HHR 显式激活保护臂（门控挡住） | 24/42 | 0 | 0 | 316 | 329.02% | 620/12 | -0.087 | -3.61% | -25.35% / -29.38% | keep → keep |
| `high_hold_ma60_deep_fall` | HHR 显式激活保护臂（门控挡住） | 24/39 | 4 | 0 | 322 | 324.33% | 495/1 | -0.078 | -39.25% | 0% / 0% | keep → keep |
| `high_hold_holder_shrink` | HHR 显式激活保护臂（门控挡住） | 22/42 | 4 | 0 | 389 | 265.5% | 736/26 | -0.418 | -8.03% | -11.36% / -12.54% | keep → keep |
| `mm_reg_blk_net_buy_weak` | 做市系显式激活保护臂（门控挡住） | 22/38 | 1 | 0 | 726 | 186.97% | 1390/7 | -0.278 | -19.85% | -43.48% / -49.19% | keep → keep |
| `high_hold_mean180_premium` | HHR 显式激活保护臂（门控挡住） | 21/32 | 0 | 0 | 319 | 257.64% | 508/34 | 0.544 | 8.0% | 3.57% / -0.96% | keep → keep |
| `mm_holder_recent4_weak` | 做市系显式激活保护臂（门控挡住） | 18/24 | 1 | 0 | 629 | 178.25% | 943/6 | -0.363 | -30.24% | -36.24% / -43.23% | keep → keep |
| `mm_big_block_buy` | 做市系显式激活保护臂（门控挡住） | 17/40 | 0 | 0 | 369 | 223.01% | 953/0 | 0 | 0% | 0% / 0% | keep → keep |
| `high_hold_thin_turnover` | HHR 显式激活保护臂（门控挡住） | 15/20 | 7 | 2 | 111 | 253.95% | 166/17 | 0.168 | 4.96% | 0.29% / -3.53% | keep → needs_evidence |
| `mm_fast_block_pull` | 做市系显式激活保护臂（门控挡住） | 15/17 | 9 | 0 | 305 | 216.18% | 384/10 | -0.409 | -20.43% | -25.7% / -30.1% | keep → keep |
| `mm_pulse_leg` | 做市系显式激活保护臂（门控挡住） | 15/21 | 8 | 0 | 457 | 168.52% | 621/10 | -0.636 | -31.8% | -35.62% / -38.82% | keep → keep |
| `mm_double_giant_block` | 做市系显式激活保护臂（门控挡住） | 14/37 | 9 | 0 | 325 | 227.52% | 901/14 | 1.588 | 56.7% | 13.2% / -24.66% | keep → keep |
| `high_hold_gap90` | HHR 显式激活保护臂（门控挡住） | 13/35 | 2 | 1 | 191 | 205.24% | 485/32 | 0.848 | 13.25% | 9.43% / 7.2% | keep → needs_evidence |
| `high_hold_near_peak_high_cap` | HHR 显式激活保护臂（门控挡住） | 13/19 | 2 | 1 | 161 | 339.17% | 262/6 | -0.205 | -17.06% | -26.39% / -28.35% | keep → keep |
| `mm_machine_net_buy_heavy` | 做市系显式激活保护臂（门控挡住） | 12/26 | 1 | 0 | 393 | 206.53% | 721/7 | 1.75 | 124.97% | 5.67% / -3.27% | keep → keep |
| `mm_multi_wallet_bundle` | 做市系显式激活保护臂（门控挡住） | 12/21 | 3 | 0 | 185 | 227.11% | 347/6 | -0.571 | -47.61% | -49.44% / -50.33% | keep → keep |
| `mm_burst_then_dry` | 做市系显式激活保护臂（门控挡住） | 10/17 | 1 | 0 | 156 | 218.36% | 297/0 | 0 | 0% | 0% / 0% | keep → keep |
| `mm_reg_post_gap_buy_thin` | 做市系显式激活保护臂（门控挡住） | 8/9 | 0 | 0 | 328 | 173.57% | 388/6 | -0.341 | -28.38% | -32.4% / -35.35% | keep → keep |
| `high_hold_thin_roundtrip` | HHR 显式激活保护臂（门控挡住） | 7/12 | 3 | 0 | 76 | 204.51% | 117/14 | 0.134 | 4.77% | 1.79% / -1.05% | keep → keep |
| `mm_notorious_holder` | 做市系显式激活保护臂（门控挡住） | 7/16 | 6 | 0 | 144 | 219.81% | 332/6 | -0.229 | -19.07% | -29.94% / -38.28% | keep → keep |
| `mm_early_high_ath` | 早买系共享保护臂（门控挡住） | 6/8 | 1 | 0 | 239 | 197.35% | 357/53 | 0.292 | 2.75% | -9.62% / -13.76% | keep → keep |
| `mm_holder_stall` | 做市系显式激活保护臂（门控挡住） | 6/7 | 1 | 0 | 255 | 167.58% | 297/8 | 0.263 | 16.44% | -28.59% / -33.05% | keep → keep |
| `mm_heavy_sell_pressure` | 做市系显式激活保护臂（门控挡住） | 6/9 | 6 | 0 | 126 | 291.61% | 167/0 | 0 | 0% | 0% / 0% | keep → keep |
| `mm_early_low_exact_sell` | 早买系共享保护臂（门控挡住） | 5/6 | 1 | 1 | 153 | 138.17% | 194/46 | 0.426 | 4.63% | -8.28% / -16.5% | keep → keep |
| `mm_first_big_buy_blocks` | 做市系显式激活保护臂（门控挡住） | 5/5 | 1 | 1 | 128 | 145.49% | 139/46 | 0.085 | 0.93% | -12.63% / -15.99% | keep → keep |
| `mm_exact_roundtrip` | 做市系显式激活保护臂（门控挡住） | 5/8 | 2 | 0 | 125 | 192.46% | 226/18 | 1.663 | 46.19% | 21.57% / 3.88% | keep → keep |
| `mm_dev_partial_sell` | 做市系显式激活保护臂（门控挡住） | 5/8 | 2 | 1 | 86 | 184.37% | 159/6 | 0.074 | 6.19% | -41.96% / -51.53% | keep → keep |
| `mm_low_block_liquidity` | 做市系显式激活保护臂（门控挡住） | 5/9 | 1 | 0 | 172 | 177.49% | 291/3 | -0.063 | -10.46% | -22.89% / -28.36% | keep → keep |
| `high_hold_long_gap` | HHR 显式激活保护臂（门控挡住） | 5/10 | 3 | 0 | 73 | 220.68% | 153/2 | -0.044 | -11.03% | -22.76% / 0% | keep → keep |
| `mm_giant_buy_block` | 做市系显式激活保护臂（门控挡住） | 4/14 | 2 | 2 | 44 | 403.91% | 118/7 | 0.533 | 38.09% | -3.95% / -40.79% | keep → keep |
| `mm_post_peak_dry` | 做市系显式激活保护臂（门控挡住） | 3/3 | 0 | 0 | 155 | 136.69% | 183/32 | -0.954 | -14.91% | -21.86% / -25.06% | keep → keep |
| `stuffing_gate` | BP 塞单门（代码门）（门控挡住） | 3/13 | 0 | 0 | 80 | 302.48% | 248/10 | 0.137 | 6.84% | -2.69% / -10.8% | keep → keep |
| `mm_top2_bundle_hold_low` | 做市系显式激活保护臂（门控挡住） | 2/2 | 1 | 1 | 32 | 273.17% | 36/27 | -0.249 | -4.61% | -18.38% / -22.61% | keep → keep |
| `mm_first_block_pump_fade` | 做市系显式激活保护臂（门控挡住） | 2/2 | 0 | 0 | 102 | 113.09% | 150/5 | -0.078 | -7.77% | -29.92% / -35.66% | keep → keep |
| `mm_holder_recent4_no_growth` | 做市系显式激活保护臂（门控挡住） | 2/2 | 0 | 0 | 91 | 138.81% | 104/3 | -0.146 | -24.3% | -40.48% / -50.73% | keep → keep |
| `mm_big_buyer_dumping` | 做市系显式激活保护臂（门控挡住） | 2/7 | 0 | 0 | 26 | 236.17% | 58/0 | 0 | 0% | 0% / 0% | keep → keep |
| `mm_tail_quiet` | 做市系显式激活保护臂（门控挡住） | 2/2 | 1 | 0 | 26 | 186.79% | 28/0 | 0 | 0% | 0% / 0% | keep → keep |
| `mm_uniform_buy_amount` | 做市系显式激活保护臂（门控挡住） | 1/1 | 0 | 0 | 27 | 94.31% | 37/9 | -0.013 | -0.74% | -22.36% / -32.83% | keep → keep |
| `mm_thin_main_blocks` | 做市系显式激活保护臂（门控挡住） | 1/4 | 0 | 0 | 29 | 165.71% | 69/8 | -0.668 | -41.77% | -45.12% / -47.6% | keep → keep |
| `dev_unwound` | dev 弱庄显式激活臂（门控挡住） | 1/1 | 1 | 0 | 13 | 353.76% | 15/5 | -0.519 | -51.88% | -55.55% / -60.02% | keep → keep |
| `mm_holder_fast_drawdown_rebound` | 做市系显式激活保护臂（门控挡住） | 1/1 | 0 | 0 | 6 | 92.26% | 10/2 | -0.104 | -26.07% | -42.07% / 0% | keep → keep |
| `mm_micro_bundle_streak` | 做市系显式激活保护臂（门控挡住） | 1/4 | 1 | 0 | 11 | 282.35% | 28/1 | -0.07 | -34.77% | 0% / 0% | keep → keep |

> 其余臂与逐票 golden tokens 明细见 JSON arms[].bGoldenTokens；普通票被拦数量与中位最高涨幅表明保护臂拦的是整体高波动/高风险票，不只是金狗。

## 2. 变体与误伤修改提案（静态验证）

| 提案/变体 | 臂 | sole n | sole hyp | sole ROI | ex-top1 | ex-top2 | 金狗 sole | any n | any ex-top2 | 状态 |
|---|---|---:|---:|---:|---:|---:|---|---:|---:|---|
| G-P-20261220-1 | `mm_giant_buy_block` | 7 | 0.5332 | 38.09% | -3.95% | -40.79% | Pampuh, 我在北京 | 101 | 2.02% | downgraded_not_recommended |
| G-P-20261220-2 | `high_hold_peak_dry` | 8 | 1.0128 | 63.3% | 6.62% | -6.43% | 串子 | 147 | 1.27% | superseded |
| G-P-20261220-3 | `high_hold_gap90` | 17 | 0.3364 | 9.89% | 2.28% | -2.64% | 未央央 | 234 | 2.56% | backlog_thin_ab |
| G-P-20261220-4 | `high_hold_peak_dry` | 26 | 1.3835 | 26.61% | 9.27% | 6.11% | Fsoul, 串子 | 240 | 2.06% | recommended_next_round_ab |
| G-P-20261220-5 | `high_hold_thin_turnover` | 17 | 0.1685 | 4.96% | 0.29% | -3.53% | 燃烧羊2027, 美善祥 | 132 | 2.76% | backlog_thin_ab |
| ALT-gap90-240 | `high_hold_gap90` | 21 | 0.532 | 12.67% | 6.72% | 3.06% | 未央央 | 266 | 2.47% | rejected/observation |
| ALT-giant-4 | `mm_giant_buy_block` | 4 | 0.747 | 93.37% | 27.72% | -48.53% | Pampuh | 76 | -6.73% | rejected/observation |
| ALT-peak-dry-4-GD-P-1 | `high_hold_peak_dry` | 38 | 1.4512 | 19.09% | 7.18% | 5.02% | CHEPE, Devbuy, Fsoul, 串子 | 338 | 0.01% | rejected/observation |
| REJ-peak-dry-7 | `high_hold_peak_dry` | 4 | 0.9217 | 115.21% | 0.25% | -5.05% | 串子 | 69 | 3.42% | rejected/observation |

### G-P-20261220-4 — high_hold_peak_dry 峰后流动性比阈值 8→5（豁免 (5,8]，保留 0~5 干涸带）

- 状态：`recommended_next_round_ab`；臂：`high_hold_peak_dry`
- 机制：high_hold_peak_dry 拦截 postPeakLiqPct<=8%∧athVsLaunchPct>=100%∧relTrades60s<=25 的「峰后流动性枯竭」买点。全信号静态分桶显示 0~4 带确为拦对（≤4 负），4~5 混合/偏负，5~6 显著转正；将阈值从 8 收到 5 只放行峰后流动性尚有 5~8% 的票，保留 0~5 真正干涸带，区别于 0709Z 已 A/B 否决的 GD-P-1（8→4 会同时放行 4~5 干涸带）。
- 放行 sole：n=26，tok=21，hyp300=1.3835 BNB，ROI=26.61%，ex-top1=9.27%，ex-top2=6.11%，胜率=61.54%，逐窗={"w0": {"n": 5, "hyp": 0.051, "win": 2, "golden": 1}, "w1": {"n": 2, "hyp": -0.0504, "win": 0, "golden": 1}, "w2": {"n": 12, "hyp": 1.2856, "win": 10, "golden": 0}, "w3": {"n": 5, "hyp": 0.2612, "win": 4, "golden": 0}, "w4": {"n": 2, "hyp": -0.164, "win": 0, "golden": 0}}
- 放行 any：n=240，tok=145，hyp300=2.0993 BNB，ROI=4.37%，ex-top2=2.06%
- 金狗放行明细（entryVsAthPct/MFE/exitLeg）：
  - sole | w0 Fsoul `0x410c436566de602735fce487de9cb5840ee07777` | ret300=25.545% MFE600=148.22% MAE600=4.584% entryVsAth=-61.14% peakRel=808.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - sole | w1 串子 `0x6a84438a4b7551529669564022dff424ccd17777` | ret300=-5.04% MFE600=51.054% MAE600=-47.135% entryVsAth=-80.18% peakRel=2838.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w0 BurnKing `0xa9ee6eb01ecd8e797397bf761519329513507777` | ret300=33.365% MFE600=98.97% MAE600=0.275% entryVsAth=-49.74% peakRel=548.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w0 BurnKing `0x4d1fecbca6d74a967df57f75ddec19ebb04d7777` | ret300=37.097% MFE600=71.513% MAE600=8.27% entryVsAth=-56.54% peakRel=26230.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w0 WAJ `0xd4ff7c3292af3868c9c12077481fbb9f20acffff` | ret300=76.826% MFE600=293.985% MAE600=-6.906% entryVsAth=-81.04% peakRel=981.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w0 Bridge `0x18796ebfd6598b1f04938a8c33706ca88cf07777` | ret300=55.009% MFE600=140.899% MAE600=3.306% entryVsAth=-79.09% peakRel=1044.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 金符 `0xa6be430441035aadb0d2e57c091a7d04b4eb7777` | ret300=56.092% MFE600=111.972% MAE600=2.178% entryVsAth=-78.1% peakRel=4481.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 FOS `0xbf72f2c35c4b11a7b591aa66d54cd4595c5a7777` | ret300=6.395% MFE600=23.105% MAE600=2.293% entryVsAth=-75.68% peakRel=-14488.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 ONE `0x3160de2203470e41e10e4df84272d75c4e6a7777` | ret300=3.91% MFE600=29.441% MAE600=-31.354% entryVsAth=-53.33% peakRel=-301.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 BOUNTYLAUNCH `0x5f262deb44c4d8ae133281c6578296cc00fe7777` | ret300=40.928% MFE600=96.567% MAE600=0.824% entryVsAth=-66.45% peakRel=3901.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 福咩咩 `0x88d10602b22f49245f0147efd7bfd1dacce14444` | ret300=3.871% MFE600=17.338% MAE600=-20.644% entryVsAth=-76.47% peakRel=-2629.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 GalaxyCoin `0x83677d2895c4d735eac5c4fbb62ed998b194ffff` | ret300=-12.939% MFE600=3.18% MAE600=-28.863% entryVsAth=-63.21% peakRel=-572.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
- 理由/结论：当前静态最正的 sole 放行带（n26 hyp+1.383B，ex-top1 +9.27% / ex-top2 +6.11%，胜率 61.5%，释放金狗 Fsoul/串子）；但 w2 主导（+1.286B）、w1/w4 小负、且同臂 8→4 已被 A/B 否决 → 高风险高价值候选，建议下一轮 A/B。

### G-P-20261220-3 — high_hold_gap90 空窗阈值 90→180 秒（上一轮提案续评）

- 状态：`backlog_thin_ab`；臂：`high_hold_gap90`
- 机制：前期 20 笔后出现 90~180 秒无成交空窗且 famous<1 的票，被现臂一律拦；空窗 90~180s 多数已恢复（金狗 未央央 132s 放行后 ret300 +63.6% / max600 +118.6%）；上调阈值为 180s 只拦超长空窗。
- 放行 sole：n=17，tok=16，hyp300=0.3364 BNB，ROI=9.89%，ex-top1=2.28%，ex-top2=-2.64%，胜率=52.94%，逐窗={"w0": {"n": 2, "hyp": -0.0601, "win": 0, "golden": 0}, "w1": {"n": 1, "hyp": 0.1523, "win": 1, "golden": 1}, "w2": {"n": 9, "hyp": 0.1313, "win": 4, "golden": 0}, "w3": {"n": 2, "hyp": -0.0009, "win": 1, "golden": 0}, "w4": {"n": 3, "hyp": 0.1138, "win": 3, "golden": 0}}
- 放行 any：n=234，tok=99，hyp300=1.8453 BNB，ROI=3.94%，ex-top2=2.56%
- 金狗放行明细（entryVsAthPct/MFE/exitLeg）：
  - sole | w1 未央央 `0x421505b0319bd66750307a911bf506df4ead7777` | ret300=76.134% MFE600=86.127% MAE600=-2.965% entryVsAth=-68.44% peakRel=1898.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w0 美羊羊 `0x085e2ba99b3af1838c5ba7207f3d2f6b5a477777` | ret300=23.087% MFE600=42.364% MAE600=0.285% entryVsAth=-81.5% peakRel=15411.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 NONCY `0xc4e354f3d57c3f5efad58698def21b58b9337777` | ret300=37.207% MFE600=37.395% MAE600=1.94% entryVsAth=-74.7% peakRel=4980.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 羊羊得亿 `0x6f9dbe90d3e02c06aa7db89b4d0dbe7b35184444` | ret300=97.601% MFE600=234.095% MAE600=-11.622% entryVsAth=-70.07% peakRel=338.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 善绵绵 `0x72cf4057aeebcf1af0d9dec0b44e5436864cffff` | ret300=-17.15% MFE600=151.827% MAE600=-31.716% entryVsAth=-64.15% peakRel=682.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
- 理由/结论：上一轮 G-P-20261220-3 在当前基线仍可复核：any 放行 234 信号 hyp+1.845B / ex-top2 +2.56%，金狗 未央央 放行；但 sole 17 信号 hyp+0.336B / ex-top2 −2.64%、w0/w3 负，且与 T405 证据冲突；建议仅在剩余 A/B 名额时考虑，优先用 90→180 而非任意 240。

### G-P-20261220-5 — high_hold_thin_turnover 最低市值 12→20 BNB（释放 12~20 BNB 低换手带）

- 状态：`backlog_thin_ab`；臂：`high_hold_thin_turnover`
- 机制：「高市值低换手空心」主要风险在更高市值（>=20 BNB）；12~20 BNB 的票即使 60s 换手 <3% 仍可能是早期冷淡而非高位空心；上调最低市值到 20 释放 12~20 带（金狗 燃烧羊2027 14.85B、美善祥 12.30B）。
- 放行 sole：n=17，tok=14，hyp300=0.1685 BNB，ROI=4.96%，ex-top1=0.29%，ex-top2=-3.53%，胜率=41.18%，逐窗={"w0": {"n": 6, "hyp": 0.2281, "win": 4, "golden": 1}, "w1": {"n": 4, "hyp": 0.0681, "win": 2, "golden": 1}, "w2": {"n": 2, "hyp": -0.0192, "win": 0, "golden": 0}, "w3": {"n": 2, "hyp": -0.0263, "win": 1, "golden": 0}, "w4": {"n": 3, "hyp": -0.0822, "win": 0, "golden": 0}}
- 放行 any：n=132，tok=102，hyp300=1.1143 BNB，ROI=4.22%，ex-top2=2.76%
- 金狗放行明细（entryVsAthPct/MFE/exitLeg）：
  - sole | w0 燃烧羊2027 `0x25b33363a99b8a6663cc4b8d19be92710ac37777` | ret300=23.249% MFE600=23.249% MAE600=-2.496% entryVsAth=-80.17% peakRel=12002.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - sole | w1 美善祥 `0x774e0a50c38cc7b405fd46012b651a219a617777` | ret300=-8.377% MFE600=20.768% MAE600=-41.809% entryVsAth=-86.37% peakRel=95699.0s hit500Rel=95699.0s | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w0 美羊羊 `0x085e2ba99b3af1838c5ba7207f3d2f6b5a477777` | ret300=23.087% MFE600=42.364% MAE600=0.285% entryVsAth=-81.5% peakRel=15411.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w0 理财羊 `0x53b3929e93ff8a75a181a690f57ae132bd0f7777` | ret300=21.789% MFE600=50.998% MAE600=5.738% entryVsAth=-79.19% peakRel=9797.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 我踏羊来了 `0x34445d3e72b594bcbb9724cd9b8d5997fc227777` | ret300=8.033% MFE600=9.711% MAE600=2.043% entryVsAth=-76.02% peakRel=155330.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 1比特宇宙 `0xa01c170840022fcf789baddde13f30e9b4a57777` | ret300=20.46% MFE600=37.559% MAE600=-14.471% entryVsAth=-75.11% peakRel=55067.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 FOS `0xbf72f2c35c4b11a7b591aa66d54cd4595c5a7777` | ret300=6.395% MFE600=23.105% MAE600=2.293% entryVsAth=-75.68% peakRel=-14488.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 善绵绵 `0x72cf4057aeebcf1af0d9dec0b44e5436864cffff` | ret300=85.773% MFE600=269.899% MAE600=2.031% entryVsAth=-72.97% peakRel=506.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
- 理由/结论：any 放行 132 信号 exTop2 +2.8%，金狗 2 只；但 sole 17 信号 exTop2 −3.5%，w2/w3/w4 负；属低优先 backlog，不建议占本轮 A/B 名额。

### G-P-20261220-1 — （上一轮）mm_giant_buy_block 单块买入额 3→5 BNB

- 状态：`downgraded_not_recommended`；臂：`mm_giant_buy_block`
- 机制：上一轮提案：释放 3~5 BNB 大单（Pampuh 3.09B、我在北京 4.99B）。
- 放行 sole：n=7，tok=7，hyp300=0.5332 BNB，ROI=38.09%，ex-top1=-3.95%，ex-top2=-40.79%，胜率=42.86%，逐窗={"w0": {"n": 2, "hyp": 0.4447, "win": 1, "golden": 1}, "w1": {"n": 2, "hyp": 0.4057, "win": 2, "golden": 1}, "w2": {"n": 2, "hyp": -0.2405, "win": 0, "golden": 0}, "w4": {"n": 1, "hyp": -0.0766, "win": 0, "golden": 0}}
- 放行 any：n=101，tok=40，hyp300=3.1497 BNB，ROI=15.59%，ex-top2=2.02%
- 金狗放行明细（entryVsAthPct/MFE/exitLeg）：
  - sole | w0 Pampuh `0x6c06a8122ee5c637914028b349d60bea0dd87777` | ret300=290.329% MFE600=290.329% MAE600=-35.376% entryVsAth=-74.38% peakRel=72.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - sole | w1 我在北京 `0x3679d962fee8f06deeab175a0f760e522b3e7777` | ret300=22.639% MFE600=105.035% MAE600=-1.291% entryVsAth=-51.23% peakRel=482.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 美绵绵祥绵绵善绵绵 `0xbd3ae345835ed2e668373bcddac595c9511b7777` | ret300=408.37% MFE600=408.37% MAE600=5.001% entryVsAth=-80.33% peakRel=5.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
- 理由/结论：当前 PT284/FP142 下 sole 7 信号 hyp+0.533B 但 ex-top1 −4.0% / ex-top2 −40.8%（Pampuh 单票撑起，其中 4~5 带 我在北京 等为负）；any 放行 ex-top2 +2.0% 但 w4 −1.55B；上一轮静态正结论不再成立，降级为 keep/observational。

### G-P-20261220-2 — （上一轮）high_hold_peak_dry 阈值 8→6

- 状态：`superseded`；臂：`high_hold_peak_dry`
- 机制：上一轮提案：豁免 (6,8] 窄带。
- 放行 sole：n=8，tok=8，hyp300=1.0128 BNB，ROI=63.3%，ex-top1=6.62%，ex-top2=-6.43%，胜率=62.5%，逐窗={"w1": {"n": 1, "hyp": -0.0101, "win": 0, "golden": 1}, "w2": {"n": 2, "hyp": 0.9482, "win": 2, "golden": 0}, "w3": {"n": 4, "hyp": 0.1823, "win": 3, "golden": 0}, "w4": {"n": 1, "hyp": -0.1076, "win": 0, "golden": 0}}
- 放行 any：n=147，tok=92，hyp300=1.479 BNB，ROI=5.03%，ex-top2=1.27%
- 金狗放行明细（entryVsAthPct/MFE/exitLeg）：
  - sole | w1 串子 `0x6a84438a4b7551529669564022dff424ccd17777` | ret300=-5.04% MFE600=51.054% MAE600=-47.135% entryVsAth=-80.18% peakRel=2838.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w0 BurnKing `0xa9ee6eb01ecd8e797397bf761519329513507777` | ret300=33.365% MFE600=98.97% MAE600=0.275% entryVsAth=-49.74% peakRel=548.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w0 BurnKing `0x4d1fecbca6d74a967df57f75ddec19ebb04d7777` | ret300=37.097% MFE600=71.513% MAE600=8.27% entryVsAth=-56.54% peakRel=26230.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w0 WAJ `0xd4ff7c3292af3868c9c12077481fbb9f20acffff` | ret300=76.826% MFE600=293.985% MAE600=-6.906% entryVsAth=-81.04% peakRel=981.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w0 Bridge `0x18796ebfd6598b1f04938a8c33706ca88cf07777` | ret300=55.009% MFE600=140.899% MAE600=3.306% entryVsAth=-79.09% peakRel=1044.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 金符 `0xa6be430441035aadb0d2e57c091a7d04b4eb7777` | ret300=56.092% MFE600=111.972% MAE600=2.178% entryVsAth=-78.1% peakRel=4481.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 ONE `0x3160de2203470e41e10e4df84272d75c4e6a7777` | ret300=3.91% MFE600=29.441% MAE600=-31.354% entryVsAth=-53.33% peakRel=-301.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 福咩咩 `0x88d10602b22f49245f0147efd7bfd1dacce14444` | ret300=3.871% MFE600=17.338% MAE600=-20.644% entryVsAth=-76.47% peakRel=-2629.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
  - any_co_blocked | w1 GalaxyCoin `0x83677d2895c4d735eac5c4fbb62ed998b194ffff` | ret300=-12.939% MFE600=3.18% MAE600=-28.863% entryVsAth=-63.21% peakRel=-572.0s hit500Rel=Nones | exitLeg=`None`（未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算）
- 理由/结论：当前基线 sole 8 信号 ex-top2 −6.4%（含串子 -37% ret300），仅金狗 串子 1 只 sole；被更宽的 8→5（多覆盖 5~6 正桶）取代，不再单独推荐。

## 3. 上一轮 G-P-1/2/3 复核

- **G-P-20261220-3（high_hold_gap90）→ backlog_thin_ab**：sole n=17 hyp=0.3364B ex-top1=2.28% ex-top2=-2.64%；上一轮 G-P-20261220-3 在当前基线仍可复核：any 放行 234 信号 hyp+1.845B / ex-top2 +2.56%，金狗 未央央 放行；但 sole 17 信号 hyp+0.336B / ex-top2 −2.64%、w0/w3 负，且与 T405 证据冲突；建议仅在剩余 A/B 名额时考虑，优先用 90→180 而非任意 240。
- **G-P-20261220-1（mm_giant_buy_block）→ downgraded_not_recommended**：sole n=7 hyp=0.5332B ex-top1=-3.95% ex-top2=-40.79%；当前 PT284/FP142 下 sole 7 信号 hyp+0.533B 但 ex-top1 −4.0% / ex-top2 −40.8%（Pampuh 单票撑起，其中 4~5 带 我在北京 等为负）；any 放行 ex-top2 +2.0% 但 w4 −1.55B；上一轮静态正结论不再成立，降级为 keep/observational。
- **G-P-20261220-2（high_hold_peak_dry）→ superseded**：sole n=8 hyp=1.0128B ex-top1=6.62% ex-top2=-6.43%；当前基线 sole 8 信号 ex-top2 −6.4%（含串子 -37% ret300），仅金狗 串子 1 只 sole；被更宽的 8→5（多覆盖 5~6 正桶）取代，不再单独推荐。

## 4. 明确不推荐的变体

- G-P-20261220-1（mm_giant_buy_block，上一轮：单块买入额阈值 3→5 BNB）：sole n=7 hyp=0.5332 ex-top1=-3.95% ex-top2=-40.79% 金狗=['Pampuh', '我在北京']；当前 PT284/FP142 下 sole 7 信号 hyp+0.533B 但 ex-top1 −4.0% / ex-top2 −40.8%（Pampuh 单票撑起，其中 4~5 带 我在北京 等为负）；any 放行 ex-top2 +2.0% 但 w4 −1.55B；上一轮静态正结论不再成立，降级为 keep/observational。
- G-P-20261220-2（high_hold_peak_dry，上一轮：峰后流动性比阈值 8→6（豁免 (6,8]））：sole n=8 hyp=1.0128 ex-top1=6.62% ex-top2=-6.43% 金狗=['串子']；当前基线 sole 8 信号 ex-top2 −6.4%（含串子 -37% ret300），仅金狗 串子 1 只 sole；被更宽的 8→5（多覆盖 5~6 正桶）取代，不再单独推荐。
- ALT-gap90-240（high_hold_gap90，阈值敏感性：空窗 90→240 秒）：sole n=21 hyp=0.532 ex-top1=6.72% ex-top2=3.06% 金狗=['未央央']；静态弱/负或不推荐
- ALT-giant-4（mm_giant_buy_block，阈值敏感性：单块买入额 3→4 BNB）：sole n=4 hyp=0.747 ex-top1=27.72% ex-top2=-48.53% 金狗=['Pampuh']；静态弱/负或不推荐
- ALT-peak-dry-4-GD-P-1（high_hold_peak_dry，已否决 GD-P-1：8→4（历史 A/B −1.12pt））：sole n=38 hyp=1.4512 ex-top1=7.18% ex-top2=5.02% 金狗=['CHEPE', 'Devbuy', 'Fsoul', '串子']；静态弱/负或不推荐
- REJ-peak-dry-7（high_hold_peak_dry，阈值敏感性：8→7）：sole n=4 hyp=0.9217 ex-top1=0.25% ex-top2=-5.05% 金狗=['串子']；静态弱/负或不推荐
