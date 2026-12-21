# 金狗召回形态结论：能召回 vs 不能召回（w0 + w1，loop-20261221-0513Z）

- runId：`loop-20261221-0513Z`；基线：PT289 / FP148 / 卖侧 SPT6→SPT7 / 主包 trading-standard-v1 v175（w0）→v176（w1 扫描解析；T438 仅卖侧改动，买侧 7 条买腿相同）；窗口：**w0（12-19 05:00Z~12-21 05:00Z，exp f75bb97d）+ w1（12-17 05:00Z~12-19 05:00Z，exp 79dcecaa）**；w2~w4 未补 profile/未扫描，不计漏买。
- 样本：w0 54 只（A 6/B 26/D3 22）+ w1 68 只（A 13/B 40/D3 15）= **合并 122 只（A 19 / B 66 / C 0 / D3 37 / D4 0）**；快出内盘剔 w0 2 + w1 10 = 12 只；两窗地址零重叠。
- 口径：**能召回 = 基线实际已买入（A 桶）**；**不能召回 = B 门链拒 + D3 零信号**；形态取自 `golden-shapes-w{0,1}.json` 真实 ticks 前 60s + 1m/5m K 线。
- 数据源：`golden-dog-w{0,1}/golden-dogs.json`、`golden-block-w{0,1}.json`、`golden-shapes-w{0,1}.json`、`audit/audit-0513-w{0,1}.jsonl.gz`、`findings/golden-dog.json`（合并明细 + windows.w0/w1）。

## 0. 一句话结论

- **w0**：金狗 54（A6/B26/D3 22）；A 首60s 中位 99 笔/7.72 BNB/66.5 钱包/+150.68%；B 首60s 中位 95 笔/8.38 BNB/60 钱包/+79.12%；D3 19.5 笔/2.59 BNB/17.5 钱包/+18.66%。A 实际 ROI 41.73%（5/6）。
- **w1**：金狗 68（A13/B40/D3 15）；A 首60s 中位 160 笔/14.45 BNB/109 钱包/+323.26%；B 79 笔/6.33 BNB/48 钱包/+91.81%；D3 5 笔/1.03 BNB/5 钱包/+9.56%。A 实际 ROI 88.93%（9/13），明显高于 w0。
- **合并 122 只**：A 19（15.6%）/B 66（54.1%）/D3 37（30.3%）；A 首60s 中位 135 笔/12.62 BNB/87 钱包/+223%，实际 ROI **74.02%**（14/19），但 1 real_capture / 13 sell_leg_truncated / 5 failed_stop_loss_reversal；B 85.5 笔/7.34 BNB/51 钱包/+85.02% 被既有保护臂拦；D3 18 笔/1.4 BNB/16 钱包/+11.57% 且 replayHits=[]。
- **核心差异**：能否召回=首60s 热度/买额/钱包广度是否被现有早买/高点站住类型接住；B 桶热度够但落入既有 HHR/做市保护臂的坏形状；D3 明显更冷、见顶更晚且 7 条有效买腿零命中（触发层盲区）。
- **两窗共同警告**：w0 54 只全 high_mcap、52/54 flap、3 只同 927.0118% 曲线模板；w1 68 只全 high_mcap、59/68 flap、2 只同 1159.0707% 模板；两窗均 flap/羊主题密集（w0 16/54、w1 13/68 名称含羊/Sheep）。

## 1. 三类金狗核心特征对比（中位数；w0 / w1 / 合并）

| 特征（中位） | A w0（6） | A w1（13） | A 合并（19） | B w0（26） | B w1（40） | B 合并（66） | D3 w0（22） | D3 w1（15） | D3 合并（37） |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 首60s 成交笔数 | 99 | 160 | 135 | 95 | 79 | 85.5 | 19.5 | 5 | 18 |
| 首60s 买额 BNB | 7.72 | 14.45 | 12.62 | 8.38 | 6.33 | 7.34 | 2.59 | 1.03 | 1.4 |
| 首60s 钱包数 | 66.5 | 109 | 87 | 60 | 48 | 51 | 17.5 | 5 | 16 |
| 首60s 区块数 | 53 | 72 | 67 | 49.5 | 47 | 48 | 12 | 3 | 11 |
| 首60s 价格涨幅 % | 150.68 | 323.26 | 223 | 79.12 | 91.81 | 85.02 | 18.66 | 9.56 | 11.57 |
| 首60s 买笔占比 % | 70.74 | 74.53 | 71.68 | 69.65 | 64.45 | 66.67 | 89.28 | 100 | 90 |
| 见顶时间 s | 6926.5 | 324 | 784 | 1295 | 960 | 1065 | 4150.5 | 11648 | 4473 |
| 1m 峰位（根） | 115 | 5 | 13 | 21 | 15.5 | 17.5 | 68.5 | 194 | 74 |
| 5m 峰位（根） | 23 | 1 | 2 | 4 | 3 | 3 | 13 | 38 | 14 |
| 峰前最大回撤 % | 49.72 | 11.51 | 20.1 | 22.88 | 31.29 | 30.3 | 21.27 | 30.72 | 21.88 |
| 末价相对峰值 % | -37.95 | 0 | 0 | -70.25 | -82.64 | -81.27 | 0 | -33.2 | 0 |
| post60 到峰再涨 % | 330.62 | 185.35 | 228.53 | 303.38 | 282 | 300.97 | 542.2 | 567.37 | 553.85 |
| 平台 flap 占比 | 6/6 | 13/13 | 19/19 | 25/26 | 32/40 | 57/66 | 21/22 | 14/15 | 35/37 |

> 注：平台占比来自 windows.w0/w1 与合并 shapeProfiles 统计；w1 全金狗 flap 59/68（fourmeme 9 只：B 8+D 1）。

## 2. 六种形态的召回率（w0 / w1 / 合并）

| 形态 | n w0 | n w1 | n 合并 | A w0/w1/合并 | B w0/w1/合并 | D3 w0/w1/合并 | 召回率 w0 / w1 / 合并 | 合并首60s 中位（笔/BNB/钱包/涨幅） | 合并见顶中位 / 1m / 5m | 一句话 |
|---|---:|---:|---:|---|---|---|---|---|---|---|
| **回调后再启动（多段拉升）** `pullback_relaunch` | 34 | 40 | 74 | 5/5/10 | 16/27/43 | 13/8/21 | 14.7% / 12.5% / **13.5%** | 55.5 笔/5.55 BNB/34.5 钱包/+64.44% | 3631.5s / 第 60 根 / 第 11.5 根 | 数量最大；w0/w1 均主形态；A 10 只已买，B 43 只被 HHR/做市/早买臂拦，D3 21 只零信号 |
| **稳步爬升** `steady_climb` | 10 | 5 | 15 | 0/1/1 | 5/2/7 | 5/2/7 | 0% / 20% / **6.7%** | 45 笔/3.48 BNB/29 钱包/+64.63% | 1086s / 第 18 根 / 第 3 根 | 合并 15 只 A1；B 7 / D3 7 |
| **快速阶梯拉升** `fast_ladder` | 3 | 11 | 14 | 1/3/4 | 2/6/8 | 0/2/2 | 33.3% / 27.3% / **28.6%** | 114 笔/12.27 BNB/69 钱包/+190.88% | 298s / 第 4.5 根 / 第 0.5 根 | 合并 14 只 A4（w0 1 + w1 3）；B 8 / D3 2；见顶短（280s 中位） |
| **首2分钟急拉见顶** `instant_spike` | 3 | 9 | 12 | 0/4/4 | 2/4/6 | 1/1/2 | 0% / 44.4% / **33.3%** | 161 笔/18.71 BNB/111.5 钱包/+429.68% | 78.5s / 第 1 根 / 第 0 根 | 合并 12 只 A4（全在 w1，w0 0）；B 6 / D3 2；首60s 极热、峰 81s |
| **慢热低早期活跃（长时爬升）** `slow_heat` | 2 | 3 | 5 | 0/0/0 | 0/1/1 | 2/2/4 | 0% / 0% / **0%** | 3 笔/1.03 BNB/3 钱包/+1.4% | 1002s / 第 16 根 / 第 3 根 | 合并 5 只（w0 2 全 D3 / w1 3 = B1+D2）；合并 A0/B1/D4；首60s 极低活跃 |
| **震荡上行（回撤大/方向反复）** `choppy_wave` | 2 | 0 | 2 | 0/0/0 | 1/0/1 | 1/0/1 | 0% / —% / **0%** | 160 笔/13.36 BNB/90.5 钱包/+123.93% | 16307.5s / 第 271.5 根 / 第 54 根 | 仅 w0 2 只（LMEOW B / 三羊开泰 D3），w1 0 只 |

## 3. 能召回的金狗是什么样子（A 桶：w0 6 + w1 13 = 合并 19）

### 3.1 w0 A 桶（6 只）

- **点类型 / 买腿**：{"mm_early_organic_momentum":5,"high_hold_retail":1} / {"buy_5_24":5,"buy_2_27":1}；平台 {"flap":6}；形态 {"pullback_relaunch":5,"fast_ladder":1}。
- **首60s 特征**：中位 99 笔（买 73/卖 30.5）、买额 7.72 BNB、66.5 钱包、53 块；60s 涨跌 +150.68%、买笔占比 70.74%。
- **1m/5m 趋势**：见顶中位 6926.5s（1m 第 115 根 / 5m 第 23 根），峰前最大回撤 49.72%，二段拉升占比 100%，首60s 后到峰再涨 330.62%。
- **实际收益**：6 只 5 胜、等权 ROI **41.73%**、+0.5007B / 成本 1.2B、中位 ROI 50.38%、ex-top1 33.41%/ex-top2 24.32%；分类 {"sell_leg_truncated":5,"failed_stop_loss_reversal":1}。

| 代币（地址） | 买点类型 | 形态 | 首60s（笔/BNB/钱包/涨%） | 见顶(s) | 已实现 ROI | 卖腿 | entryVsAth | postExitToPeak | 分类 |
|---|---|---|---|---:|---:|---|---:|---:|---|
| **Skill Pad** `0x5c2e50bc3775468c5c740969ae469f3bc9df7777` | high_hold_retail | pullback_relaunch | 96/7.05/62/+167% | 12605 | 83.32% | 收益100%止盈-回踩落袋1卡 ×2 + 高点回撤锁利-即刻全清 | -76.14% | 11027s | sell_leg_truncated |
| **Djungelskog** `0x709473264a2d819c744c81985f73322a0d867777` | mm_early_organic_momentum | pullback_relaunch | 437/25.67/177/+125% | 2351 | 36.36% | 高点回撤锁利-即刻全清 | -81.97% | 2302s | sell_leg_truncated |
| **RYNDER** `0xb5e933721170fd8741a43e56e1be747e27877777` | mm_early_organic_momentum | fast_ladder | 113/8.37/74/+135% | 574 | 69.76% | 下跌止损F-短腿快确认全清 | -79.06% | 370s | sell_leg_truncated |
| **E/Skill** `0x238a0b307d1beeb56b94eb9fea9f0d346c2c7777` | mm_early_organic_momentum | pullback_relaunch | 97/11.52/57/+174% | 10510 | -15.81% | 下跌止损A-趋势确认全清 | -67.03% | 10454s | failed_stop_loss_reversal |
| **fist** `0xc503d214d41d6d3a788dbd789cc58a9794a87777` | mm_early_organic_momentum | pullback_relaunch | 48/5.54/37/+61% | 3343 | 12.35% | 下跌止损A-趋势确认全清 | -82.62% | 2984s | sell_leg_truncated |
| **币安人不打烊** `0xd02c8c10f15e5d60daaeda5f1ad9d89187807777` | mm_early_organic_momentum | pullback_relaunch | 101/7.07/71/+243% | 11839 | 64.39% | 断流止损-无成交超时全清 | -58.56% | 10970s | sell_leg_truncated |

### 3.2 w1 A 桶（13 只）

- **点类型 / 买腿**：{"mm_early_organic_momentum":9,"market_maker_regular_pit":1,"high_momentum_cool_turnover":1,"mm_early_confirm":1,"high_hold_retail":1} / {"buy_5_24":9,"buy_1_26":1,"buy_6_25":1,"buy_3_29":1,"buy_2_27":1}；平台 {"flap":13}；形态 {"pullback_relaunch":5,"instant_spike":4,"fast_ladder":3,"steady_climb":1}。
- **首60s 特征**：中位 160 笔（买 126/卖 34）、买额 14.45 BNB、109 钱包、72 块；60s 涨跌 +323.26%、买笔占比 74.53%。
- **1m/5m 趋势**：见顶中位 324s（1m 第 5 根 / 5m 第 1 根），峰前最大回撤 11.51%，二段拉升占比 0%，首60s 后到峰再涨 185.35%。
- **实际收益**：13 只 9 胜、等权 ROI **88.93%**、+2.3122B / 成本 2.6B、中位 ROI 67.24%、ex-top1 77.46%/ex-top2 65.29%；分类 {"sell_leg_truncated":8,"failed_stop_loss_reversal":4,"real_capture":1}。

| 代币（地址） | 买点类型 | 形态 | 首60s（笔/BNB/钱包/涨%） | 见顶(s) | 已实现 ROI | 卖腿 | entryVsAth | postExitToPeak | 分类 |
|---|---|---|---|---:|---:|---|---:|---:|---|
| **SPACE SHEEP** `0x4f1e81a9d5b9212ebb8542657bff153592f77777` | mm_early_organic_momentum | instant_spike | 125/9.57/109/+498% | 120 | 226.57% | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | -82.68% | 0s | sell_leg_truncated |
| **美绵绵祥绵绵善绵绵** `0xb065ff9a1092773070edb295cb665ed596497777` | mm_early_organic_momentum | instant_spike | 143/14.09/56/+323% | 91 | 211.38% | 收益100%止盈-回踩落袋1卡 + 毕业事件全清 | -83.49% | 0s | real_capture |
| **大孜然** `0x806c8c6027205654392eae85f99aea3843887777` | mm_early_organic_momentum | instant_spike | 135/12.62/126/+771% | 63 | 201.77% | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | -80.77% | 0s | sell_leg_truncated |
| **BOME** `0x396f7fbe81815b88f9e469d011dfe5bfd7b47777` | market_maker_regular_pit | fast_ladder | 311/16.22/121/+223% | 199 | 189.57% | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 + 毕业事件全清 | -82.42% | 0s | sell_leg_truncated |
| **FLOOR** `0x3ee70b611952c6fcf1dcc8511263395f90897777` | mm_early_organic_momentum | steady_climb | 161/18.05/106/+443% | 828 | 187.05% | 尖刺上涨-冲高落袋1卡 + 毕业止盈①-进度90%卖半 + 收益100%止盈-回踩落袋1卡 | -75.42% | 321s | sell_leg_truncated |
| **ARTEX** `0xf82200fd4b9c5f24040ee8d42feec0a5d4e17777` | mm_early_organic_momentum | pullback_relaunch | 257/22.31/109/+376% | 491 | 123.74% | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 + 高点回撤锁利-即刻全清 | -84.14% | 452s | sell_leg_truncated |
| **alife** `0x203d214702980d2d759cddbdd051b6d7cb9e7777` | high_momentum_cool_turnover | fast_ladder | 160/14.45/123/+426% | 280 | 67.24% | 高点回撤锁利-即刻全清 | -76.03% | 198s | sell_leg_truncated |
| **吉祥羊** `0x9f393c9f6906df84c3b3bae85333b32169727777` | mm_early_organic_momentum | pullback_relaunch | 100/5.63/52/+48% | 178440 | 35.79% | 断流止损-无成交超时全清 | -82.32% | 177641s | sell_leg_truncated |
| **BIBI** `0xa7759cb35cdc7c021b4788da2576b819cea67777` | mm_early_confirm | pullback_relaunch | 93/8.49/55/+262% | 3500 | 16.98% | 高点回撤锁利-即刻全清 | -82.76% | 3141s | sell_leg_truncated |
| **Hooke** `0xf3be3196a5cdedac9e11a5052e7e48a320ad7777` | high_hold_retail | pullback_relaunch | 40/5.56/26/+68% | 15379 | -4.74% | 下跌止损B-短腿深跌全清 | -80.55% | 14781s | failed_stop_loss_reversal |
| **APARTMENT** `0x983f44a976eb43ec1fc5e6ef7f54b0b263cc7777` | mm_early_organic_momentum | fast_ladder | 442/31.36/178/+159% | 324 | -30.97% | 高点回撤锁利-即刻全清 | -63.32% | 310s | failed_stop_loss_reversal |
| **psyopcat** `0x3636b425cf1ae63b3460ded96566e5c65d2d7777` | mm_early_organic_momentum | pullback_relaunch | 218/17.03/87/+129% | 784 | -32.99% | 高点回撤锁利-即刻全清 | -79.08% | 771s | failed_stop_loss_reversal |
| **Pampuh** `0x6c06a8122ee5c637914028b349d60bea0dd87777` | mm_early_organic_momentum | instant_spike | 252/23.33/134/+378% | 81 | -35.29% | 高点回撤锁利-即刻全清 | -74.38% | 52s | failed_stop_loss_reversal |

**合并 A 桶**：19 只、14 胜、等权 ROI **74.02%**、+2.8129B/成本 3.8B、中位 ROI 64.39%、ex-top1 65.55%/ex-top2 56.97%；分类 {"sell_leg_truncated":13,"failed_stop_loss_reversal":5,"real_capture":1}。
**为什么能召回**：首60s 已有较高热度/买额/钱包广度，且早期拉升段命中现有买腿（`mm_early_organic_momentum` 主，w0 5 只 + w1 9 只；`high_hold_retail` 2；`mm_early_confirm` w1 BIBI 1；`high_momentum_cool_turnover` w1 alife 1；`market_maker_regular_pit` w1 BOME 1）。**为什么仍没拿到金狗收益**：合并买入价距最终 ATH 中位约 −79%；1 real_capture、13 sell_leg_truncated（尖刺上涨/收益100%/毕业/断流止损/高点回撤锁利提前终止）、5 failed_stop_loss_reversal（亏损离场），问题在卖侧持有与出场而非买门误伤。

## 4. 不能召回的金狗是什么样子（B 66 只 + D3 37 只 = 103 只）

### 4.1 B 桶（w0 26 + w1 40 = 合并 66 只）— 按主拒族与形态闭合

**w0 B（26 只）**：主拒族（按首信号 primaryArm）{"HHR 保护臂":22,"做市保护臂":3,"早买保护臂":1}；主拒臂（票）{"high_hold_60s_band":11,"high_hold_peak_dry":9,"mm_fast_block_pull":1,"mm_recent_block_rise":1,"high_hold_thin_roundtrip":1,"mm_early_high_ath":1,"mm_double_giant_block":1,"high_hold_sell_tick_heavy":1}；形态×主拒族 {"pullback_relaunch|HHR 保护臂":14,"steady_climb|HHR 保护臂":4,"instant_spike|HHR 保护臂":2,"pullback_relaunch|做市保护臂":1,"fast_ladder|做市保护臂":1,"pullback_relaunch|早买保护臂":1,"steady_climb|做市保护臂":1,"fast_ladder|HHR 保护臂":1,"choppy_wave|HHR 保护臂":1}；sole 可释放 9 只：OG(mm_early_wave_crowd/mm_reg_post_gap_buy_thin)、MOONCAT(mm_recent_block_rise)、理财羊(high_hold_peak_dry)、SOMA(high_hold_peak_dry)、Bifold(mm_early_low_exact_sell/high_hold_near_peak_high_cap)、뚜비(high_hold_60s_band)、树懒(mm_early_block_liq_uniform)、Fsoul(high_hold_peak_dry)、红太狼(high_hold_net_buy_negative)。

**w1 B（40 只）**：主拒族（按首信号 primaryArm）{"HHR 保护臂":26,"做市保护臂":13,"早买保护臂":1}；主拒臂（票）{"high_hold_peak_dry":10,"high_hold_60s_band":8,"mm_notorious_holder":4,"mm_pulse_leg":2,"high_hold_thin_turnover":2,"mm_double_giant_block":1,"mm_heavy_sell_pressure":1,"mm_early_low_exact_sell":1,"mm_multi_wallet_bundle":1,"mm_fast_block_pull":1,"high_hold_gap90":1,"high_hold_long_gap":1,"mm_tail_quiet":1,"high_hold_thin_roundtrip":1,"high_hold_holder_shrink":1,"mm_burst_then_dry":1,"high_hold_sell_tick_heavy":1,"mm_reg_blk_net_buy_weak":1,"high_hold_ma60_deep_fall":1}；形态×主拒族 {"pullback_relaunch|HHR 保护臂":19,"pullback_relaunch|做市保护臂":8,"fast_ladder|HHR 保护臂":4,"fast_ladder|做市保护臂":2,"instant_spike|做市保护臂":2,"instant_spike|早买保护臂":1,"steady_climb|做市保护臂":1,"steady_climb|HHR 保护臂":1,"instant_spike|HHR 保护臂":1,"slow_heat|HHR 保护臂":1}；sole 可释放 6 只：BRRRRR(mm_early_low_exact_sell)、CHEPE(high_hold_peak_dry)、燃烧羊2027(high_hold_thin_turnover/high_hold_60s_band)、笨笨(high_hold_near_peak_high_cap)、橘宝(mm_late_weak_rebound_pit)、我在北京(mm_giant_buy_block)。

合并 B 关键观察：
- 两窗 B 桶都是「看到了但被既有保护臂主动拦」而非触发层失配；w0 只有 9/26 只、w1 只有 6/40 只存在 sole 释放臂，其余 51/66 只全为多臂共拦。
- 合并 56 条拦金狗臂评估：keep 53 / needs_evidence 3（high_hold_gap90、high_hold_thin_turnover、mm_recent_block_rise）/ exempt 0 / remove 0；无跨窗一致的 sole 正收益且 AF1 可通过的放宽候选。
- 典型 B 代表：w0 大头 `0x0448…7777`（pullback，1176.6%，3 信号 primary high_hold_60s_band）；w0 量子羊 `0x15f1…7777`（pullback，1033.2%，primary mm_fast_block_pull/mm_pulse_leg）；w1 ANON `0xa149…ffff`（pullback，1390.6%，primary high_hold_60s_band、5 条共拦臂）；w1 WAJ `0xd4ff…ffff`（pullback，1364.5%，primary high_hold_peak_dry）；w1 豆豆 `0xa7fb…7777`（pullback，1181.6%，primary mm_double_giant_block）。

### 4.2 D3 零信号（w0 22 + w1 15 = 合并 37 只）— 按活跃度类 × 形态闭合

| 活跃度类 | w0 | w1 | 合并 | 合并形态 | 合并首60s 中位 | 合并见顶中位 / 1m根 / 5m根 | 合并峰前回撤 | 代表票 | 为什么不能召回 / 性质 |
|---|---:|---:|---:|---|---|---:|---:|---|---|
| low_activity_longtail | 9 | 7 | 16 | pullback_relaunch×11、steady_climb×4、choppy_wave×1 | 5 笔/0.86 BNB/5 钱包/+3.25% | 14343s / 第 238.5 根 / 第 47 根 | 26.1% | 羊光大道 `0x801f48c3ee85b65f2541faa9ed026d3e9d907777`；温暖小羊 `0x47e7138d311bb42ef7e620eebcca4f83a9fe7777`；三羊开泰 `0xb7ff523c6aa747871e28e090617c251acf587777`；哭哭羊 `0x13f010de9bd8bcd9dd4d2d92151817cb2fe97777` | 首60s 极低活跃/长尾，低于所有早买/动量/做市类型首60s 门槛；之后慢爬至峰，无事前触发（replayHits=[]） |
| high_activity_spike_ladder | 5 | 4 | 9 | pullback_relaunch×5、instant_spike×2、fast_ladder×2 | 103 笔/11.73 BNB/58 钱包/+219.66% | 213s / 第 3 根 / 第 0 根 | 21.88% | C2 `0xe03ef8e90b02f048b7091a706b65cb8f35717777`；SPACESHEEP `0x1143b5f1519658091c77284bf22e32e2503d7777`；币安信羊 `0xbe575b344574eb0f2bc8e11d910aa72162837777`；赚一个太羊 `0xcf52979f48170e5d8ace0683855e27edbda87777` | 首60s 很热（快速阶梯/急拉），峰在 200~700s 内，现有做市/早买/高点站住腿 age/形状/换手/回撤子句全部失配；replayHits=[] |
| mid_high_pullback | 4 | 1 | 5 | pullback_relaunch×5 | 36 笔/4.21 BNB/28 钱包/+73.15% | 8230s / 第 137 根 / 第 27 根 | 44.69% | ZGOAT `0x0b00494577c64b852a3530bd2069ea88e1b67777`；活出个羊来 `0x3b441885bf0935ee23c99091c9b3e4cee1d77777`；羊财神 `0x030ed8addb753aa35a01b2c0bd67211263f17777`；Flap不打羊 `0xbb5efca18c3c101a27f54acc6208d79921687777` | 首60s 中热，随后数十分钟至数小时多段拉升；现有 HHR/做市腿均未命中；replayHits=[] |
| low_activity_slow_heat | 2 | 2 | 4 | slow_heat×4 | 2.5 笔/0.94 BNB/2.5 钱包/+2.5% | 1074.5s / 第 17.5 根 / 第 3 根 | 16.93% | Djungelskog `0x0d3a335ae5257b57511dc2f7a05712f6d75e7777`；美绵绵 `0x2aa1a576743e9f600cda2b37b0cf8397c4897777`；春晚不打羊 `0x25c7b164fb515490ce7fb5647b5406386cc27777`；善绵绵 `0x8c404241312bcb2bad68033f26403472d07d7777` | 首60s 极低活跃慢热长爬升；现有类型全部要求更早活跃度/结构；replayHits=[] |
| mid_high_steady | 2 | 1 | 3 | steady_climb×3 | 61 笔/3.48 BNB/47 钱包/+108.29% | 4473s / 第 74 根 / 第 14 根 | 15.66% | 币安人不打羊 `0x32e51de0ff6c307371ceac7383aec04ee0d87777`；善绵绵人生 `0xbd726d00f56aa33b36c616cec814861c95ebffff`；薅羊毛 `0xc5dbaea572235704c91dc2dc008912c1a2417777` | 首60s 热且稳，但见顶极晚（数十分钟~十小时）；早期触发腿未命中；replayHits=[] |

- **D3 逐只明细**（w0 22 + w1 15 = 37 只，全部 `replayHits=[]`）：见 `review/golden-dog-deep-dive.md §4` 与 `findings/golden-dog.json#windows.w0/w1.d3Cases`、`merged.d3ClassBreakdown`。

## 5. 新形态评估结论（六形态全部不立项）

| 形态 | 合并 n（w0/w1） | A/B/D3 合并（w0/w1 分桶） | 召回率 w0 / w1 / 合并 | 前轮状态 | 结论 |
|---|---:|---|---|---|---|
| **回调后再启动（多段拉升）** `pullback_relaunch` | 74（34/40） | 10/43/21（w0 5/16/13；w1 5/27/8） | 14.7% / 12.5% / **13.5%** | 前轮 0709Z/1130Z/1355Z（GD-SHAPE-1）不立项 | **不立项**（五门槛 G2~G5 不成立；见 `review/shape-viability-evidence.md`） |
| **稳步爬升** `steady_climb` | 15（10/5） | 1/7/7（w0 0/5/5；w1 1/2/2） | 0% / 20% / **6.7%** | 前轮 0709Z（GD-SHAPE-4）不立项 | **不立项**（五门槛 G2~G5 不成立；见 `review/shape-viability-evidence.md`） |
| **快速阶梯拉升** `fast_ladder` | 14（3/11） | 4/8/2（w0 1/2/0；w1 3/6/2） | 33.3% / 27.3% / **28.6%** | 前轮 0709Z（GD-SHAPE-3）不立项 | **不立项**（五门槛 G2~G5 不成立；见 `review/shape-viability-evidence.md`） |
| **首2分钟急拉见顶** `instant_spike` | 12（3/9） | 4/6/2（w0 0/2/1；w1 4/4/1） | 0% / 44.4% / **33.3%** | 前轮 0709Z（GD-SHAPE-2）不立项 | **不立项**（五门槛 G2~G5 不成立；见 `review/shape-viability-evidence.md`） |
| **慢热低早期活跃（长时爬升）** `slow_heat` | 5（2/3） | 0/1/4（w0 0/0/2；w1 0/1/2） | 0% / 0% / **0%** | 前轮 0709Z（GD-SHAPE-5）不立项 | **不立项**（五门槛 G2~G5 不成立；见 `review/shape-viability-evidence.md`） |
| **震荡上行（回撤大/方向反复）** `choppy_wave` | 2（2/0） | 0/1/1（w0 0/1/1；w1 0/0/0） | 0% / —% / **0%** | 前轮 0709Z（GD-SHAPE-6）不立项 | **不立项**（五门槛 G2~G5 不成立；见 `review/shape-viability-evidence.md`） |

详细逐形态 w0/w1/合并五门槛证据、代表票前60s/1m/5m 数字、未来立项条件见 `review/shape-viability-evidence.md`。本轮 `new_point_type` 候选 = **0**。

## 6. 召回提案与两窗对比结论

- `findings/golden-dog-recall-proposals.json`：`recallProposals=[]`、`candidates=[]`；`deferredNeedsEvidence` 3 条（high_hold_gap90、high_hold_thin_turnover、mm_recent_block_rise，仅观察不进 A/B）；合并 56 臂 verdict：keep 53 / needs_evidence 3 / exempt 0 / remove 0。
- 两窗对比：w1 A 召回率 19.1%（13/68）显著高于 w0 11.1%（6/54），且 A 实际 ROI 88.93% vs 41.73%（w1 更多 instant_spike/fast_ladder 且买在更早加速段）；但两窗 B 桶同样以多臂共拦为主，D3 均为触发层盲区；两窗利润均高度集中于金狗 + 被剔快出内盘票（合并占 ~91%），普通池 ROI 3.32%。
- 结论：w0+w1 合并仍无现有门放宽/拆门/豁免候选、无新 pointType 立项；若需改善 ROI，优先方向是买点质量（普通池 ROI 3.32%、mm_early_confirm w0 2.53%）与卖侧持有/截断（A 桶 19 只仅 1 real_capture、13 截断、5 亏损离场），并将 D3 留待 w2+ 补 profile 后再评估。

