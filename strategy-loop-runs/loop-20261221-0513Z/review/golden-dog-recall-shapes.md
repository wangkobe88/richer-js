# 金狗召回形态结论：能召回 vs 不能召回（w0 + w1，loop-20261221-0513Z）

- runId：`loop-20261221-0513Z`；基线：PT289 / FP148 / 卖侧 SPT6→SPT7 / 主包 trading-standard-v1 v176（w0/w1 深挖包均解析 v176；T438 仅卖侧改动，买侧 7 条买腿/age 并集/8 激活类型相同；快出内盘口径修正 commit 0c865b46）；窗口：**w0（12-19 05:00Z~12-21 05:00Z，exp f75bb97d）+ w1（12-17 05:00Z~12-19 05:00Z，exp 79dcecaa）**；w2~w4 未补 profile/未扫描，不计漏买。
- 样本（修正口径：仅 <4 块不算金狗，4~100 块均算）：w0 56 只（A 7/B 26/D3 23）+ w1 78 只（A 15/B 43/D3 20）= **合并 134 只（A 22 / B 69 / C 0 / D3 43 / D4 0）**；w0/w1 均无 <4 块票（剔除 0）；较上版回归 12 只（A3/B3/D3 6）；两窗地址零重叠。
- 口径：**能召回 = 基线实际已买入（A 桶）**；**不能召回 = B 门链拒 + D3 零信号**；形态取自 `golden-shapes-w{0,1}.json` 真实 ticks 前 60s + 1m/5m K 线。
- 数据源：`golden-dog-w{0,1}/golden-dogs.json`、`golden-block-w{0,1}.json`、`golden-shapes-w{0,1}.json`、`audit/audit-0513-w{0,1}.jsonl.gz`、`findings/golden-dog.json`（合并明细 + windows.w0/w1）。

## 0. 一句话结论

- **w0**：金狗 56（A7/B26/D3 23）；A 首60s 中位 101 笔/8.37 BNB/71 钱包/+166.81%；B 首60s 中位 95 笔/8.38 BNB/60 钱包/+79.12%；D3 20 笔/2.9 BNB/18 钱包/+25.68%。A 实际 ROI 59.38%（6/7）。
- **w1**：金狗 78（A15/B43/D3 20）；A 首60s 中位 143 笔/16.22 BNB/106 钱包/+375.67%；B 83 笔/7.11 BNB/50 钱包/+111.11%；D3 28.5 笔/1.76 BNB/19.5 钱包/+19.3%。A 实际 ROI 95.61%（11/15），明显高于 w0。
- **合并 134 只**：A 22（16.4%）/B 69（51.5%）/D3 43（32.1%）；A 首60s 中位 130 笔/14.27 BNB/90 钱包/+252.77%，实际 ROI **84.08%**（17/22），分类 {"sell_leg_truncated":16,"failed_stop_loss_reversal":5,"real_capture":1}；B 86 笔/7.72 BNB/53 钱包/+88.1% 被既有保护臂拦；D3 20 笔/2.29 BNB/18 钱包/+23.17% 且 replayHits=[]。
- **核心差异**：能否召回=首60s 热度/买额/钱包广度是否被现有早买/高点站住类型接住；B 桶热度够但落入既有 HHR/做市保护臂的坏形状；D3 明显更冷、见顶更晚且 7 条有效买腿零命中（触发层盲区）。
- **两窗共同警告**：w0 56 只全 high_mcap、54/56 flap、3 只同 927.0118%（活出个羊来/Djungelskog/哭哭羊）；w1 78 只全 high_mcap、69/78 flap、2 只同 1159.0707%（大孜然/SPACE SHEEP）；两窗均 flap/羊主题密集（w0 17/56、w1 15/78 名称含羊/Sheep）。

## 1. 三类金狗核心特征对比（中位数；w0 / w1 / 合并）

| 特征（中位） | A w0（7） | A w1（15） | A 合并（22） | B w0（26） | B w1（43） | B 合并（69） | D3 w0（23） | D3 w1（20） | D3 合并（43） |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 首60s 成交笔数 | 101 | 143 | 130 | 95 | 83 | 86 | 20 | 28.5 | 20 |
| 首60s 买额 BNB | 8.37 | 16.22 | 14.27 | 8.38 | 7.11 | 7.72 | 2.9 | 1.76 | 2.29 |
| 首60s 钱包数 | 71 | 106 | 90 | 60 | 50 | 53 | 18 | 19.5 | 18 |
| 首60s 区块数 | 50 | 68 | 55.5 | 49.5 | 45 | 47 | 13 | 15 | 13 |
| 首60s 价格涨幅 % | 166.81 | 375.67 | 252.77 | 79.12 | 111.11 | 88.1 | 25.68 | 19.3 | 23.17 |
| 首60s 买笔占比 % | 69.79 | 78.49 | 73.11 | 69.65 | 65.06 | 66.67 | 88.89 | 96.51 | 89.66 |
| 见顶时间 s | 3343 | 280 | 532.5 | 1295 | 874 | 994 | 3828 | 1072.5 | 3616 |
| 1m 峰位（根） | 55 | 4 | 8.5 | 21 | 14 | 16 | 63 | 17.5 | 60 |
| 5m 峰位（根） | 11 | 0 | 1 | 4 | 2 | 3 | 12 | 3 | 12 |
| 峰前最大回撤 % | 46.05 | 4.12 | 16.74 | 22.88 | 30.31 | 30.16 | 21.06 | 17.28 | 20.96 |
| 末价相对峰值 % | 0 | 0 | 0 | -72.22 | -82.11 | -80.43 | 0 | 0 | 0 |
| post60 到峰再涨 % | 297.02 | 162.46 | 185.52 | 303.38 | 255.03 | 298.61 | 532.02 | 532.89 | 532.02 |
| 平台 flap 占比 | 7/7 | 15/15 | 22/22 | 25/26 | 35/43 | 60/69 | 22/23 | 19/20 | 41/43 |

> 注：平台占比来自 windows.w0/w1 与合并 shapeProfiles 统计；w1 全金狗 flap 69/78（fourmeme 9 只）；w0 全金狗 flap 54/56（fourmeme 2 只）。

## 2. 六种形态的召回率（w0 / w1 / 合并）

| 形态 | n w0 | n w1 | n 合并 | A w0/w1/合并 | B w0/w1/合并 | D3 w0/w1/合并 | 召回率 w0 / w1 / 合并 | 合并首60s 中位（笔/BNB/钱包/涨幅） | 合并见顶中位 / 1m / 5m | 一句话 |
|---|---:|---:|---:|---|---|---|---|---|---|---|
| **回调后再启动（多段拉升）** `pullback_relaunch` | 34 | 40 | 74 | 5/5/10 | 16/27/43 | 13/8/21 | 14.7% / 12.5% / **13.5%** | 55.5 笔/5.55 BNB/34.5 钱包/+64.44% | 3631.5s / 第 60 根 / 第 11.5 根 | 合并 74（A10/B43/D3 21）；w0 34（A5/B16/D3 13） / w1 40（A5/B27/D3 8） |
| **稳步爬升** `steady_climb` | 10 | 5 | 15 | 0/1/1 | 5/2/7 | 5/2/7 | 0% / 20% / **6.7%** | 45 笔/3.48 BNB/29 钱包/+64.63% | 1086s / 第 18 根 / 第 3 根 | 合并 15（A1/B7/D3 7）；w0 10（A0/B5/D3 5） / w1 5（A1/B2/D3 2） |
| **快速阶梯拉升** `fast_ladder` | 3 | 11 | 14 | 1/3/4 | 2/6/8 | 0/2/2 | 33.3% / 27.3% / **28.6%** | 114 笔/12.27 BNB/69 钱包/+190.88% | 298s / 第 4.5 根 / 第 0.5 根 | 合并 14（A4/B8/D3 2）；w0 3（A1/B2/D3 0） / w1 11（A3/B6/D3 2） |
| **首2分钟急拉见顶** `instant_spike` | 5 | 19 | 24 | 1/6/7 | 2/7/9 | 2/6/8 | 20% / 31.6% / **29.2%** | 141 笔/24.43 BNB/98 钱包/+716.13% | 30.5s / 第 0 根 / 第 0 根 | 合并 24（A7/B9/D3 8）；w0 5（A1/B2/D3 2） / w1 19（A6/B7/D3 6） |
| **慢热低早期活跃（长时爬升）** `slow_heat` | 2 | 3 | 5 | 0/0/0 | 0/1/1 | 2/2/4 | 0% / 0% / **0%** | 3 笔/1.03 BNB/3 钱包/+1.4% | 1002s / 第 16 根 / 第 3 根 | 合并 5（A0/B1/D3 4）；w0 2（A0/B0/D3 2） / w1 3（A0/B1/D3 2） |
| **震荡上行（回撤大/方向反复）** `choppy_wave` | 2 | 0 | 2 | 0/0/0 | 1/0/1 | 1/0/1 | 0% / —% / **0%** | 160 笔/13.36 BNB/90.5 钱包/+123.93% | 16307.5s / 第 271.5 根 / 第 54 根 | 合并 2（A0/B1/D3 1）；w0 2（A0/B1/D3 1） / w1 0（A0/B0/D3 0） |

## 3. 能召回的金狗是什么样子（A 桶：w0 7 + w1 15 = 合并 22）

### 3.1 w0 A 桶（7 只）

- **点类型 / 买腿**：{"mm_early_organic_momentum":5,"high_momentum_cool_turnover":1,"high_hold_retail":1} / {"buy_5_24":5,"buy_6_25":1,"buy_2_27":1}；平台 {"flap":7}；形态 {"pullback_relaunch":5,"instant_spike":1,"fast_ladder":1}。
- **首60s 特征**：中位 101 笔（买 79/卖 32）、买额 8.37 BNB、71 钱包、50 块；60s 涨跌 +166.81%、买笔占比 69.79%。
- **1m/5m 趋势**：见顶中位 3343s（1m 第 55 根 / 5m 第 11 根），峰前最大回撤 46.05%，二段拉升占比 100%，首60s 后到峰再涨 297.02%。
- **实际收益**：7 只 6 胜、等权 ROI **59.38%**、+0.8313B / 成本 1.4B、中位 ROI 64.39%、ex-top1 41.73%/ex-top2 33.41%；分类 {"sell_leg_truncated":6,"failed_stop_loss_reversal":1}。

| 代币（地址） | 买点类型 | 形态 | 首60s（笔/BNB/钱包/涨%） | 见顶(s) | 已实现 ROI | 卖腿 | entryVsAth | postExitToPeak | 分类 |
|---|---|---|---|---:|---:|---|---:|---:|---|
| **活出个羊** `0x2544def4a1b0c22367bb6aea0ad35ae7a02a7777` | high_momentum_cool_turnover | instant_spike | 354/31.53/177/+1084% | 23 | 165.28% | 毕业事件全清 | -76.49% | 0s | sell_leg_truncated |
| **Skill Pad** `0x5c2e50bc3775468c5c740969ae469f3bc9df7777` | high_hold_retail | pullback_relaunch | 96/7.05/62/+167% | 12605 | 83.32% | 收益100%止盈-回踩落袋1卡 ×2 + 高点回撤锁利-即刻全清 | -76.14% | 11027s | sell_leg_truncated |
| **RYNDER** `0xb5e933721170fd8741a43e56e1be747e27877777` | mm_early_organic_momentum | fast_ladder | 113/8.37/74/+135% | 574 | 69.76% | 下跌止损F-短腿快确认全清 | -79.06% | 370s | sell_leg_truncated |
| **币安人不打烊** `0xd02c8c10f15e5d60daaeda5f1ad9d89187807777` | mm_early_organic_momentum | pullback_relaunch | 101/7.07/71/+243% | 11839 | 64.39% | 断流止损-无成交超时全清 | -58.56% | 10970s | sell_leg_truncated |
| **Djungelskog** `0x709473264a2d819c744c81985f73322a0d867777` | mm_early_organic_momentum | pullback_relaunch | 437/25.67/177/+125% | 2351 | 36.36% | 高点回撤锁利-即刻全清 | -81.97% | 2302s | sell_leg_truncated |
| **fist** `0xc503d214d41d6d3a788dbd789cc58a9794a87777` | mm_early_organic_momentum | pullback_relaunch | 48/5.54/37/+61% | 3343 | 12.35% | 下跌止损A-趋势确认全清 | -82.62% | 2984s | sell_leg_truncated |
| **E/Skill** `0x238a0b307d1beeb56b94eb9fea9f0d346c2c7777` | mm_early_organic_momentum | pullback_relaunch | 97/11.52/57/+174% | 10510 | -15.81% | 下跌止损A-趋势确认全清 | -67.03% | 10454s | failed_stop_loss_reversal |

### 3.2 w1 A 桶（15 只）

- **点类型 / 买腿**：{"mm_early_organic_momentum":11,"market_maker_regular_pit":1,"high_momentum_cool_turnover":1,"mm_early_confirm":1,"high_hold_retail":1} / {"buy_5_24":11,"buy_1_26":1,"buy_6_25":1,"buy_3_29":1,"buy_2_27":1}；平台 {"flap":15}；形态 {"instant_spike":6,"pullback_relaunch":5,"fast_ladder":3,"steady_climb":1}。
- **首60s 特征**：中位 143 笔（买 123/卖 20）、买额 16.22 BNB、106 钱包、68 块；60s 涨跌 +375.67%、买笔占比 78.49%。
- **1m/5m 趋势**：见顶中位 280s（1m 第 4 根 / 5m 第 0 根），峰前最大回撤 4.12%，二段拉升占比 0%，首60s 后到峰再涨 162.46%。
- **实际收益**：15 只 11 胜、等权 ROI **95.61%**、+2.8684B / 成本 3B、中位 ROI 123.74%、ex-top1 86.26%/ex-top2 76.64%；分类 {"sell_leg_truncated":10,"failed_stop_loss_reversal":4,"real_capture":1}。

| 代币（地址） | 买点类型 | 形态 | 首60s（笔/BNB/钱包/涨%） | 见顶(s) | 已实现 ROI | 卖腿 | entryVsAth | postExitToPeak | 分类 |
|---|---|---|---|---:|---:|---|---:|---:|---|
| **SPACE SHEEP** `0x4f1e81a9d5b9212ebb8542657bff153592f77777` | mm_early_organic_momentum | instant_spike | 125/9.57/109/+498% | 120 | 226.57% | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | -82.68% | 0s | sell_leg_truncated |
| **美绵绵祥绵绵善绵绵** `0xb065ff9a1092773070edb295cb665ed596497777` | mm_early_organic_momentum | instant_spike | 143/14.09/56/+323% | 91 | 211.38% | 收益100%止盈-回踩落袋1卡 + 毕业事件全清 | -83.49% | 0s | real_capture |
| **大孜然** `0x806c8c6027205654392eae85f99aea3843887777` | mm_early_organic_momentum | instant_spike | 135/12.62/126/+771% | 63 | 201.77% | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | -80.77% | 0s | sell_leg_truncated |
| **BOME** `0x396f7fbe81815b88f9e469d011dfe5bfd7b47777` | market_maker_regular_pit | fast_ladder | 311/16.22/121/+223% | 199 | 189.57% | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 + 毕业事件全清 | -82.42% | 0s | sell_leg_truncated |
| **FLOOR** `0x3ee70b611952c6fcf1dcc8511263395f90897777` | mm_early_organic_momentum | steady_climb | 161/18.05/106/+443% | 828 | 187.05% | 尖刺上涨-冲高落袋1卡 + 毕业止盈①-进度90%卖半 + 收益100%止盈-回踩落袋1卡 | -75.42% | 321s | sell_leg_truncated |
| **埃隆皇帝** `0xa31cc8b2a910696f11ca2ebdeb059befeccf7777` | mm_early_organic_momentum | instant_spike | 122/36.69/78/+1000% | 17 | 146.46% | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | -75.86% | 0s | sell_leg_truncated |
| **量子** `0x4fd661c094cee5fdbf461f814c2344ce17357777` | mm_early_organic_momentum | instant_spike | 112/19.76/93/+1122% | 9 | 131.68% | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | -70.17% | 0s | sell_leg_truncated |
| **ARTEX** `0xf82200fd4b9c5f24040ee8d42feec0a5d4e17777` | mm_early_organic_momentum | pullback_relaunch | 257/22.31/109/+376% | 491 | 123.74% | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 + 高点回撤锁利-即刻全清 | -84.14% | 452s | sell_leg_truncated |
| **alife** `0x203d214702980d2d759cddbdd051b6d7cb9e7777` | high_momentum_cool_turnover | fast_ladder | 160/14.45/123/+426% | 280 | 67.24% | 高点回撤锁利-即刻全清 | -76.03% | 198s | sell_leg_truncated |
| **吉祥羊** `0x9f393c9f6906df84c3b3bae85333b32169727777` | mm_early_organic_momentum | pullback_relaunch | 100/5.63/52/+48% | 178440 | 35.79% | 断流止损-无成交超时全清 | -82.32% | 177641s | sell_leg_truncated |
| **BIBI** `0xa7759cb35cdc7c021b4788da2576b819cea67777` | mm_early_confirm | pullback_relaunch | 93/8.49/55/+262% | 3500 | 16.98% | 高点回撤锁利-即刻全清 | -82.76% | 3141s | sell_leg_truncated |
| **Hooke** `0xf3be3196a5cdedac9e11a5052e7e48a320ad7777` | high_hold_retail | pullback_relaunch | 40/5.56/26/+68% | 15379 | -4.74% | 下跌止损B-短腿深跌全清 | -80.55% | 14781s | failed_stop_loss_reversal |
| **APARTMENT** `0x983f44a976eb43ec1fc5e6ef7f54b0b263cc7777` | mm_early_organic_momentum | fast_ladder | 442/31.36/178/+159% | 324 | -30.97% | 高点回撤锁利-即刻全清 | -63.32% | 310s | failed_stop_loss_reversal |
| **psyopcat** `0x3636b425cf1ae63b3460ded96566e5c65d2d7777` | mm_early_organic_momentum | pullback_relaunch | 218/17.03/87/+129% | 784 | -32.99% | 高点回撤锁利-即刻全清 | -79.08% | 771s | failed_stop_loss_reversal |
| **Pampuh** `0x6c06a8122ee5c637914028b349d60bea0dd87777` | mm_early_organic_momentum | instant_spike | 252/23.33/134/+378% | 81 | -35.29% | 高点回撤锁利-即刻全清 | -74.38% | 52s | failed_stop_loss_reversal |

**合并 A 桶**：22 只、17 胜、等权 ROI **84.08%**、+3.6997B/成本 4.4B、中位 ROI 68.5%、ex-top1 77.3%/ex-top2 70.6%；分类 {"sell_leg_truncated":16,"failed_stop_loss_reversal":5,"real_capture":1}。
**为什么能召回**：首60s 已有较高热度/买额/钱包广度，且早期拉升段命中现有买腿（点类型分布：w0 {"mm_early_organic_momentum":5,"high_momentum_cool_turnover":1,"high_hold_retail":1}；w1 {"mm_early_organic_momentum":11,"market_maker_regular_pit":1,"high_momentum_cool_turnover":1,"mm_early_confirm":1,"high_hold_retail":1}）。**为什么仍没拿到金狗收益**：合并买入价距最终 ATH 中位约 -79.07%；分类 {"sell_leg_truncated":16,"failed_stop_loss_reversal":5,"real_capture":1}（尖刺上涨/收益100%/毕业/断流止损/高点回撤锁利提前终止或亏损离场），问题在卖侧持有与出场而非买门误伤。

## 4. 不能召回的金狗是什么样子（B 69 只 + D3 43 只 = 112 只）

### 4.1 B 桶（w0 26 + w1 43 = 合并 69 只）— 按主拒族与形态闭合

**w0 B（26 只）**：主拒族（按首信号 primaryArm）{"HHR 保护臂":22,"做市保护臂":3,"早买保护臂":1}；主拒臂（票）{"high_hold_60s_band":11,"high_hold_peak_dry":9,"mm_fast_block_pull":1,"mm_recent_block_rise":1,"high_hold_thin_roundtrip":1,"mm_early_high_ath":1,"mm_double_giant_block":1,"high_hold_sell_tick_heavy":1}；形态×主拒族 {"pullback_relaunch|HHR 保护臂":14,"steady_climb|HHR 保护臂":4,"instant_spike|HHR 保护臂":2,"pullback_relaunch|做市保护臂":1,"fast_ladder|做市保护臂":1,"pullback_relaunch|早买保护臂":1,"steady_climb|做市保护臂":1,"fast_ladder|HHR 保护臂":1,"choppy_wave|HHR 保护臂":1}；sole 可释放 9 只：OG(mm_early_wave_crowd/mm_reg_post_gap_buy_thin)、MOONCAT(mm_recent_block_rise)、理财羊(high_hold_peak_dry)、SOMA(high_hold_peak_dry)、Bifold(mm_early_low_exact_sell/high_hold_near_peak_high_cap)、뚜비(high_hold_60s_band)、树懒(mm_early_block_liq_uniform)、Fsoul(high_hold_peak_dry)、红太狼(high_hold_net_buy_negative)。

**w1 B（43 只）**：主拒族（按首信号 primaryArm）{"HHR 保护臂":26,"做市保护臂":16,"早买保护臂":1}；主拒臂（票）{"high_hold_peak_dry":10,"high_hold_60s_band":8,"mm_notorious_holder":5,"mm_pulse_leg":2,"mm_fast_block_pull":2,"high_hold_thin_turnover":2,"mm_double_giant_block":1,"mm_heavy_sell_pressure":1,"mm_early_low_exact_sell":1,"mm_multi_wallet_bundle":1,"high_hold_gap90":1,"mm_dev_partial_sell":1,"high_hold_long_gap":1,"mm_tail_quiet":1,"high_hold_thin_roundtrip":1,"high_hold_holder_shrink":1,"mm_burst_then_dry":1,"high_hold_sell_tick_heavy":1,"mm_reg_blk_net_buy_weak":1,"high_hold_ma60_deep_fall":1}；形态×主拒族 {"pullback_relaunch|HHR 保护臂":19,"pullback_relaunch|做市保护臂":8,"instant_spike|做市保护臂":5,"fast_ladder|HHR 保护臂":4,"fast_ladder|做市保护臂":2,"instant_spike|早买保护臂":1,"steady_climb|做市保护臂":1,"steady_climb|HHR 保护臂":1,"instant_spike|HHR 保护臂":1,"slow_heat|HHR 保护臂":1}；sole 可释放 7 只：BRRRRR(mm_early_low_exact_sell)、CHEPE(high_hold_peak_dry)、埃隆·(mm_dev_partial_sell)、燃烧羊2027(high_hold_thin_turnover/high_hold_60s_band)、笨笨(high_hold_near_peak_high_cap)、橘宝(mm_late_weak_rebound_pit)、我在北京(mm_giant_buy_block)。

合并 B 关键观察：
- 两窗 B 桶都是「看到了但被既有保护臂主动拦」而非触发层失配；w0 有 9/26 只、w1 有 7/43 只存在 sole 释放臂，其余 53/69 只全为多臂共拦。
- 合并 57 条拦金狗臂评估：keep 54 / needs_evidence 3（high_hold_gap90、high_hold_thin_turnover、mm_recent_block_rise）/ exempt 0 / remove 0；无跨窗一致的 sole 正收益且 AF1 可通过的放宽候选。
- **修正口径回归 12 只**：A3 活出个羊(w0,cool_turnover,+165.28%)/量子(w1,organic,+131.68%)/埃隆皇帝(w1,organic,+146.46%)；B3 埃隆·(primary mm_dev_partial_sell, sole, instant_spike)、美绵绵祥绵绵善绵绵 0xbd3…(primary mm_notorious_holder, 2 信号共拦, instant_spike)、Capybara(primary mm_fast_block_pull, 3 信号含 dev_unwound/mm_double_giant_block, instant_spike)；D3 6 表弟/电子羊/美祥善×2/YZ/K线上羊。新增 arm dev_unwound 仅拦 Capybara 1 信号，全池 sole n=2 全负，keep。
- 典型 B 代表（按最高涨幅 top5）：w1 ANON `0xa1496185ccd9618b35531f48a205488a5683ffff`（pullback_relaunch，1390.6%，primary high_hold_60s_band，3 信号）；w1 WAJ `0xd4ff7c3292af3868c9c12077481fbb9f20acffff`（pullback_relaunch，1364.5%，primary high_hold_peak_dry，3 信号）；w1 豆豆 `0xa7fb28baeaf44d0dbd343a0668076add4a5c7777`（pullback_relaunch，1181.6%，primary mm_double_giant_block，3 信号）；w0 大头 `0x044843d5524586d2a848a6b7d68ee591fccc7777`（pullback_relaunch，1176.6%，primary high_hold_60s_band，3 信号）；w0 屁菇 `0x37cdfe89ead78838c51f453d44257f70cf777777`（pullback_relaunch，1166.9%，primary high_hold_60s_band，3 信号）。

### 4.2 D3 零信号（w0 23 + w1 20 = 合并 43 只）— 按活跃度类 × 形态闭合

| 活跃度类 | w0 | w1 | 合并 | 合并形态 | 合并首60s 中位 | 合并见顶中位 / 1m根 / 5m根 | 合并峰前回撤 | 代表票 | 为什么不能召回 / 性质 |
|---|---:|---:|---:|---|---|---:|---:|---|---|
| low_activity_longtail | 9 | 7 | 16 | pullback_relaunch×11、steady_climb×4、choppy_wave×1 | 5 笔/0.86 BNB/5 钱包/+3.25% | 14343s / 第 238.5 根 / 第 47 根 | 26.1% | 羊光大道 `0x801f48c3ee85b65f2541faa9ed026d3e9d907777`；温暖小羊 `0x47e7138d311bb42ef7e620eebcca4f83a9fe7777`；三羊开泰 `0xb7ff523c6aa747871e28e090617c251acf587777`；哭哭羊 `0x13f010de9bd8bcd9dd4d2d92151817cb2fe97777` | 首60s 极低活跃/长尾，低于所有早买/动量/做市类型首60s 门槛；之后慢爬至峰，无事前触发（replayHits=[]） |
| high_activity_spike_ladder | 6 | 9 | 15 | instant_spike×8、pullback_relaunch×5、fast_ladder×2 | 103 笔/13.12 BNB/62 钱包/+287.67% | 105s / 第 1 根 / 第 0 根 | 0% | 表弟 `0x7e2319a09206b63e22333e9d3d8053b9c2d47777`；C2 `0xe03ef8e90b02f048b7091a706b65cb8f35717777`；SPACESHEEP `0x1143b5f1519658091c77284bf22e32e2503d7777`；币安信羊 `0xbe575b344574eb0f2bc8e11d910aa72162837777` | 首60s 很热（快速阶梯/急拉），峰多在数分钟内，现有做市/早买/高点站住腿 age/形状/换手/回撤子句全部失配；replayHits=[] |
| mid_high_pullback | 4 | 1 | 5 | pullback_relaunch×5 | 36 笔/4.21 BNB/28 钱包/+73.15% | 8230s / 第 137 根 / 第 27 根 | 44.69% | ZGOAT `0x0b00494577c64b852a3530bd2069ea88e1b67777`；活出个羊来 `0x3b441885bf0935ee23c99091c9b3e4cee1d77777`；羊财神 `0x030ed8addb753aa35a01b2c0bd67211263f17777`；Flap不打羊 `0xbb5efca18c3c101a27f54acc6208d79921687777` | 首60s 中热，随后数十分钟至数小时多段拉升；现有 HHR/做市腿均未命中；replayHits=[] |
| low_activity_slow_heat | 2 | 2 | 4 | slow_heat×4 | 2.5 笔/0.94 BNB/2.5 钱包/+2.5% | 1074.5s / 第 17.5 根 / 第 3 根 | 16.93% | Djungelskog `0x0d3a335ae5257b57511dc2f7a05712f6d75e7777`；美绵绵 `0x2aa1a576743e9f600cda2b37b0cf8397c4897777`；春晚不打羊 `0x25c7b164fb515490ce7fb5647b5406386cc27777`；善绵绵 `0x8c404241312bcb2bad68033f26403472d07d7777` | 首60s 极低活跃慢热长爬升；现有类型全部要求更早活跃度/结构；replayHits=[] |
| mid_high_steady | 2 | 1 | 3 | steady_climb×3 | 61 笔/3.48 BNB/47 钱包/+108.29% | 4473s / 第 74 根 / 第 14 根 | 15.66% | 币安人不打羊 `0x32e51de0ff6c307371ceac7383aec04ee0d87777`；善绵绵人生 `0xbd726d00f56aa33b36c616cec814861c95ebffff`；薅羊毛 `0xc5dbaea572235704c91dc2dc008912c1a2417777` | 首60s 热且稳，但见顶极晚（数十分钟~十小时）；早期触发腿未命中；replayHits=[] |

- **D3 逐只明细**（w0 23 + w1 20 = 43 只，全部 `replayHits=[]`）：见 `review/golden-dog-deep-dive.md §4` 与 `findings/golden-dog.json#windows.w0/w1.d3Cases`、`merged.d3ClassBreakdown`。

## 5. 新形态评估结论（六形态全部不立项）

| 形态 | 合并 n（w0/w1） | A/B/D3 合并（w0/w1 分桶） | 召回率 w0 / w1 / 合并 | 前轮状态 | 结论 |
|---|---:|---|---|---|---|
| **回调后再启动（多段拉升）** `pullback_relaunch` | 74（34/40） | 10/43/21（w0 5/16/13；w1 5/27/8） | 14.7% / 12.5% / **13.5%** | 前轮 0709Z/1130Z/1355Z（GD-SHAPE-1）不立项 | **不立项**（五门槛 G2~G5 不成立；见 `review/shape-viability-evidence.md`） |
| **稳步爬升** `steady_climb` | 15（10/5） | 1/7/7（w0 0/5/5；w1 1/2/2） | 0% / 20% / **6.7%** | 前轮 0709Z（GD-SHAPE-4）不立项 | **不立项**（五门槛 G2~G5 不成立；见 `review/shape-viability-evidence.md`） |
| **快速阶梯拉升** `fast_ladder` | 14（3/11） | 4/8/2（w0 1/2/0；w1 3/6/2） | 33.3% / 27.3% / **28.6%** | 前轮 0709Z（GD-SHAPE-3）不立项 | **不立项**（五门槛 G2~G5 不成立；见 `review/shape-viability-evidence.md`） |
| **首2分钟急拉见顶** `instant_spike` | 24（5/19） | 7/9/8（w0 1/2/2；w1 6/7/6） | 20% / 31.6% / **29.2%** | 前轮 0709Z（GD-SHAPE-2）不立项 | **不立项**（五门槛 G2~G5 不成立；见 `review/shape-viability-evidence.md`） |
| **慢热低早期活跃（长时爬升）** `slow_heat` | 5（2/3） | 0/1/4（w0 0/0/2；w1 0/1/2） | 0% / 0% / **0%** | 前轮 0709Z（GD-SHAPE-5）不立项 | **不立项**（五门槛 G2~G5 不成立；见 `review/shape-viability-evidence.md`） |
| **震荡上行（回撤大/方向反复）** `choppy_wave` | 2（2/0） | 0/1/1（w0 0/1/1；w1 0/0/0） | 0% / —% / **0%** | 前轮 0709Z（GD-SHAPE-6）不立项 | **不立项**（五门槛 G2~G5 不成立；见 `review/shape-viability-evidence.md`） |

详细逐形态 w0/w1/合并五门槛证据、代表票前60s/1m/5m 数字、未来立项条件见 `review/shape-viability-evidence.md`。本轮 `new_point_type` 候选 = **0**。

## 6. 召回提案与两窗对比结论

- `findings/golden-dog-recall-proposals.json`：`recallProposals=[]`、`candidates=[]`；`deferredNeedsEvidence` 3 条（high_hold_gap90、high_hold_thin_turnover、mm_recent_block_rise，仅观察不进 A/B）；合并 57 臂 verdict：keep 54 / needs_evidence 3 / exempt 0 / remove 0。
- 两窗对比：w1 A 召回率 19.2%（15/78）高于 w0 12.5%（7/56），A 实际 ROI 95.61% vs 59.38%（w1 更多 instant_spike/fast_ladder 且买在更早加速段）；但两窗 B 桶同样以多臂共拦为主，D3 均为触发层盲区；两窗利润均高度集中于 A 桶金狗（合并占 88.6%），普通池 ROI 3.32%。
- 结论：w0+w1 合并仍无现有门放宽/拆门/豁免候选、无新 pointType 立项；若需改善 ROI，优先方向是买点质量（普通池 ROI 3.32%、mm_early_confirm w0 2.53%）与卖侧持有/截断（A 桶 22 只分类 {"sell_leg_truncated":16,"failed_stop_loss_reversal":5,"real_capture":1}），并将 D3 留待 w2+ 补 profile 后再评估。

