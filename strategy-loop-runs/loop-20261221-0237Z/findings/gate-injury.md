# 已有 pointType 门/因子误伤审计（gate-injury-scan）

- 生成时间：2026-12-21T02:52:33.283Z
- 输入：strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w0.jsonl.gz, strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w1.jsonl.gz, strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w2.jsonl.gz, strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w3.jsonl.gz, strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w4.jsonl.gz
- 统计：records=5718，blocked=5369，arms=62，高误伤嫌疑信号=1832

## 按 pointType × 门臂（按误伤嫌疑分排序）

### high_hold_retail
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| high_hold_long_gap | 流动性·买前长断档 | 169 | 0/169 | 80 | w0:21 w1:31 w2:35 w3:53 w4:29 | 7.5465 | -0.002 | 49.11% | 24 | 98.105 |
| high_hold_thin_turnover | 活跃度流动性·高市值低换手空心 | 184 | 13/171 | 139 | w0:26 w1:45 w2:39 w3:30 w4:44 | 5.3789 | 1.4765 | 52.72% | 10 | 72.963 |
| high_hold_gap90 | 流动性·交易途中90秒空窗 | 479 | 21/458 | 200 | w0:63 w1:99 w2:79 w3:118 w4:120 | 3.1989 | -1.941 | 44.47% | 35 | 70.011 |
| high_hold_thin_roundtrip | 反作弊识别·原数往返微单撑线 | 132 | 14/118 | 93 | w0:26 w1:30 w2:33 w3:22 w4:21 | 0.4995 | -2.2085 | 43.18% | 6 | 5.739 |
| high_hold_peak_dry | 点位形态·冲高后流动性缩水 | 582 | 42/540 | 318 | w0:99 w1:105 w2:115 w3:161 w4:102 | 0.2168 | -2.3425 | 45.36% | 35 | 5.23 |
| stuffing_gate | BP77·同块等额塞单 | 157 | 1/156 | 57 | w0:24 w1:21 w2:33 w3:36 w4:43 | -0.8628 | -6.898 | 35.67% | 23 | -10.811 |
| high_hold_launch_mcap_dump | 点位形态·首笔高市值回落 | 5 | 0/5 | 2 | w2:5 | -8.672 | -6.898 | 20% | 0 | -19.391 |
| high_hold_mean180_premium | 点位形态·近180秒均价升水过高 | 525 | 23/502 | 351 | w0:72 w1:88 w2:92 w3:164 w4:109 | -1.787 | -8.381 | 37.33% | 60 | -40.945 |
| high_hold_anchor_whale_buy | 参与结构·买点前15秒单笔大额买单 | 758 | 14/744 | 522 | w0:83 w1:137 w2:136 w3:229 w4:173 | -1.5104 | -10.8905 | 37.34% | 85 | -41.584 |
| high_hold_near_peak_high_cap | 点位形态·高市值贴近峰顶 | 273 | 6/267 | 180 | w0:40 w1:50 w2:47 w3:78 w4:58 | -3.1766 | -8.44 | 37.36% | 29 | -52.486 |
| high_hold_sell_tick_heavy | 参与结构·卖笔数占比偏高 | 871 | 13/858 | 382 | w0:100 w1:157 w2:195 w3:238 w4:181 | -4.0275 | -10.503 | 34.9% | 70 | -118.862 |
| high_hold_ma60_deep_fall | 点位形态·买前1分钟均价深跌反抽 | 480 | 0/480 | 333 | w0:47 w1:88 w2:111 w3:138 w4:96 | -5.6116 | -16.2005 | 30.21% | 45 | -122.944 |
| high_hold_act90_heavy | 点位形态·90秒成交额高位放量后降温 | 578 | 4/574 | 330 | w0:71 w1:101 w2:114 w3:169 w4:123 | -5.238 | -17.2675 | 30.8% | 68 | -125.93 |
| high_hold_holder_shrink | 参与结构·峰后持币人数净减少 | 722 | 9/713 | 406 | w0:65 w1:142 w2:173 w3:199 w4:143 | -5.3542 | -11.4575 | 33.8% | 54 | -143.868 |
| high_hold_net_buy_negative | 卖压出货·高点净买比转负 | 913 | 14/899 | 485 | w0:104 w1:167 w2:205 w3:248 w4:189 | -4.8209 | -11.756 | 35.16% | 69 | -145.668 |
| high_hold_60s_band | 点位形态·60秒涨幅不在缓慢抬升带 | 1482 | 52/1430 | 756 | w0:191 w1:302 w2:281 w3:435 w4:273 | -4.0887 | -12.0785 | 34.82% | 146 | -157.402 |

### market_maker_regular_pit
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_giant_buy_block | 组织性·巨大购买块 | 70 | 0/70 | 34 | w0:13 w1:11 w2:16 w3:24 w4:6 | 20.6284 | -38.582 | 28.57% | 22 | 172.59 |
| mm_burst_then_dry | 点位形态·短时突拉后流动性消减 | 227 | 0/227 | 138 | w0:32 w1:39 w2:68 w3:68 w4:20 | 9.8706 | -33.497 | 32.6% | 57 | 148.716 |
| mm_notorious_holder | famous 行为·臭名昭著钱包重仓 | 257 | 0/257 | 125 | w0:29 w1:49 w2:43 w3:81 w4:55 | 5.2224 | -43.74 | 26.85% | 64 | 83.721 |
| mm_big_block_buy | 点位形态·单块大买单拉盘 | 915 | 0/915 | 375 | w0:94 w1:162 w2:227 w3:286 w4:146 | 2.4844 | -40.576 | 26.89% | 229 | 75.151 |
| mm_double_giant_block | 组织性·双大捆绑块 | 642 | 0/642 | 268 | w0:54 w1:118 w2:180 w3:204 w4:86 | 2.798 | -39.9115 | 26.48% | 159 | 70.895 |
| mm_heavy_sell_pressure | 砸盘出货·买前卖压偏重 | 142 | 0/142 | 114 | w0:14 w1:32 w2:32 w3:51 w4:13 | 5.3757 | -40.2065 | 28.17% | 33 | 64.059 |
| mm_fast_block_pull | 点位形态·区块角度拉盘过快 | 315 | 6/309 | 271 | w0:31 w1:71 w2:76 w3:84 w4:53 | 3.5196 | -39.434 | 29.21% | 96 | 62.467 |
| mm_micro_bundle_streak | 组织性协同·连续小额多钱包捆绑块 | 21 | 0/21 | 9 | w1:4 w2:11 w3:6 | 10.6283 | 29.172 | 57.14% | 12 | 48.705 |
| mm_big_buyer_dumping | 出货·大单钱包已开始出货 | 33 | 0/33 | 21 | w0:7 w1:5 w2:8 w3:11 w4:2 | -1.6958 | -42.687 | 27.27% | 7 | -9.742 |
| mm_first_block_pump_fade | 点位形态·首块急拉后买盘衰减 | 159 | 1/158 | 112 | w0:18 w1:21 w2:31 w3:54 w4:35 | -1.6859 | -36.313 | 23.27% | 32 | -21.258 |
| stuffing_gate | BP77·同块等额塞单 | 67 | 1/66 | 33 | w0:1 w1:15 w2:21 w3:13 w4:17 | -3.1804 | -36.305 | 29.85% | 16 | -26.033 |
| mm_tail_quiet | 活跃度流动性·买点前尾窗买盘空白 | 24 | 0/24 | 24 | w0:2 w1:6 w2:11 w3:4 w4:1 | -5.9755 | -15.149 | 37.5% | 5 | -29.274 |
| mm_reg_effective_buyers_thin | 参与结构·有效独立买家过少 | 194 | 12/182 | 167 | w0:20 w1:28 w2:46 w3:63 w4:37 | -2.5538 | -37.548 | 21.65% | 42 | -35.57 |
| mm_machine_net_buy_heavy | 组织性协同·买前机器净买过重 | 673 | 6/667 | 386 | w0:48 w1:81 w2:186 w3:244 w4:114 | -1.696 | -39.434 | 25.11% | 157 | -43.998 |
| mm_reg_post_gap_buy_thin | 点位形态·上涨腿断档后买盘薄 | 375 | 3/372 | 324 | w0:33 w1:67 w2:83 w3:128 w4:64 | -2.431 | -40.033 | 25.07% | 89 | -47.076 |
| mm_holder_stall | 参与结构·持有人增长停滞 | 213 | 0/213 | 188 | w0:21 w1:40 w2:48 w3:75 w4:29 | -9.018 | -42.24 | 20.66% | 39 | -131.613 |
| mm_thin_main_blocks | 组织性·前期主买波次超小额多钱包捆绑 | 47 | 0/47 | 24 | w1:25 w2:11 w3:2 w4:9 | -22.6535 | -53.129 | 14.89% | 12 | -155.305 |
| mm_uniform_buy_amount | 组织性协同·买单额度同区间（单庄分仓） | 16 | 0/16 | 14 | w0:2 w1:4 w2:2 w3:6 w4:2 | -39.2034 | -41.836 | 6.25% | 2 | -156.814 |
| mm_multi_wallet_bundle | 参与结构·小额多钱包捆绑买盘占比过高 | 340 | 8/332 | 193 | w0:36 w1:96 w2:83 w3:84 w4:41 | -9.0212 | -41.7145 | 25% | 97 | -166.343 |
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 117 | 0/117 | 64 | w0:13 w1:23 w2:36 w3:35 w4:10 | -16.5515 | -46.031 | 26.5% | 23 | -179.032 |
| mm_exact_roundtrip | 反作弊识别·原数买回原数卖回 | 192 | 1/191 | 115 | w0:19 w1:49 w2:39 w3:56 w4:29 | -14.2225 | -39.508 | 19.79% | 37 | -197.073 |
| mm_low_block_liquidity | 活跃度流动性·单块成交额过小弱庄 | 290 | 1/289 | 173 | w0:36 w1:61 w2:62 w3:104 w4:27 | -12.553 | -40.508 | 22.41% | 52 | -213.77 |
| mm_reg_act15s_overheated | 点位形态·临近买点成交过热 | 1779 | 21/1758 | 792 | w0:195 w1:320 w2:394 w3:567 w4:303 | -5.8105 | -41.726 | 23.55% | 405 | -245.076 |
| mm_pulse_leg | 点位形态·上涨腿一跳成形 | 605 | 7/598 | 460 | w0:72 w1:101 w2:141 w3:193 w4:98 | -10.0279 | -38.173 | 22.31% | 132 | -246.654 |
| mm_holder_recent4_weak | 参与结构·最近4块持有者上涨步数不足 | 916 | 3/913 | 632 | w0:104 w1:157 w2:192 w3:308 w4:155 | -10.1049 | -42.6685 | 21.18% | 189 | -305.83 |
| mm_reg_blk_net_buy_weak | 卖压出货·最近9秒净买不占优 | 1332 | 5/1327 | 724 | w0:157 w1:234 w2:303 w3:425 w4:213 | -9.9844 | -41.9045 | 22.07% | 286 | -364.396 |

### mm_early_confirm
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_double_giant_block | 组织性·双大捆绑块 | 193 | 3/190 | 119 | w0:24 w1:39 w2:42 w3:62 w4:26 | 16.2043 | -35.059 | 31.09% | 49 | 225.117 |
| mm_notorious_holder | famous 行为·臭名昭著钱包重仓 | 64 | 4/60 | 51 | w0:8 w1:7 w2:12 w3:22 w4:15 | 20.3333 | -36.3005 | 23.44% | 22 | 162.666 |
| mm_giant_buy_block | 组织性·巨大购买块 | 27 | 0/27 | 14 | w0:7 w1:10 w2:5 w3:1 w4:4 | 28.2714 | -22.406 | 44.44% | 5 | 146.903 |
| mm_early_wave_crowd | 参与结构·早买首波钱包拥挤 | 172 | 12/160 | 109 | w0:27 w1:33 w2:40 w3:40 w4:32 | 9.7085 | -29.4735 | 31.4% | 32 | 127.326 |
| mm_early_high_ath | 点位形态·早买点历史最高已涨过高 | 341 | 12/329 | 236 | w0:42 w1:74 w2:79 w3:84 w4:62 | 5.1909 | -35.961 | 26.98% | 92 | 95.856 |
| mm_big_buyer_dumping | 出货·大单钱包已开始出货 | 21 | 0/21 | 10 | w0:6 w1:8 w2:2 w3:2 w4:3 | 19.0542 | 2.649 | 52.38% | 6 | 87.317 |
| mm_early_holders_crowded | 参与结构·早买诚实持币钱包拥挤 | 146 | 12/134 | 108 | w0:16 w1:64 w2:25 w3:26 w4:15 | 4.3773 | -38.6995 | 29.45% | 53 | 52.891 |
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 34 | 0/34 | 26 | w0:2 w1:7 w2:11 w3:9 w4:5 | 7.3891 | -37.831 | 23.53% | 7 | 43.085 |
| mm_heavy_sell_pressure | 砸盘出货·买前卖压偏重 | 20 | 0/20 | 19 | w0:4 w1:7 w2:3 w3:2 w4:4 | 7.4353 | -31.405 | 40% | 6 | 33.252 |
| mm_early_never_dipped_floor | 点位形态·早买全程高溢价未回踩 | 118 | 2/116 | 84 | w0:11 w1:32 w2:39 w3:19 w4:17 | 0.8545 | -30.152 | 19.49% | 21 | 9.282 |
| mm_burst_then_dry | 点位形态·短时突拉后流动性消减 | 69 | 0/69 | 53 | w0:9 w1:18 w2:14 w3:19 w4:9 | -0.2221 | -36.124 | 30.43% | 12 | -1.845 |
| stuffing_gate | BP77·同块等额塞单 | 15 | 1/14 | 14 | w1:6 w2:6 w3:2 w4:1 | -2.492 | -40.037 | 33.33% | 5 | -9.651 |
| mm_uniform_buy_amount | 组织性协同·买单额度同区间（单庄分仓） | 12 | 3/9 | 11 | w0:1 w1:3 w2:2 w3:2 w4:4 | -9.0649 | -30.0555 | 16.67% | 2 | -31.402 |
| mm_micro_bundle_streak | 组织性协同·连续小额多钱包捆绑块 | 4 | 0/4 | 4 | w1:2 w2:2 | -17.4402 | -42.8905 | 25% | 2 | -34.88 |
| mm_launch_break_big_age | 点位形态·破发且首个大买入块距今过久 | 11 | 0/11 | 6 | w0:3 w1:5 w2:3 | -12.4319 | -48.381 | 27.27% | 3 | -41.232 |
| mm_no_buyer_after_first_wave | 参与结构·首时点大买入后无像样买家 | 20 | 5/15 | 16 | w0:1 w1:8 w2:6 w3:4 w4:1 | -11.0401 | -28.1285 | 15% | 3 | -49.373 |
| mm_first_big_buy_stale | 点位形态·首个大买入块距今过久 | 58 | 0/58 | 45 | w0:12 w1:12 w2:12 w3:15 w4:7 | -6.5464 | -36.166 | 24.14% | 9 | -49.856 |
| mm_early_low_block_net_buy | 卖压出货·早买块净买薄 | 89 | 4/85 | 75 | w0:12 w1:23 w2:16 w3:20 w4:18 | -5.9459 | -32.447 | 23.6% | 17 | -56.094 |
| mm_holder_recent4_no_growth | 参与结构·最近4个有成交块持有者净不增长 | 96 | 3/93 | 86 | w0:9 w1:29 w2:22 w3:23 w4:13 | -6.4042 | -27.593 | 22.92% | 19 | -62.748 |
| mm_holder_fast_drawdown_rebound | 参与结构·持有者快速深回撤又拉回 | 8 | 2/6 | 6 | w1:4 w2:1 w3:3 | -23.3477 | -34.6855 | 12.5% | 1 | -66.037 |
| mm_holder_stall | 参与结构·持有人增长停滞 | 72 | 3/69 | 71 | w0:6 w1:15 w2:19 w3:27 w4:5 | -9.2019 | -28.0565 | 19.44% | 14 | -78.081 |
| mm_first_big_buy_blocks | 活跃度·首个大买入块后有交易块数不足 | 129 | 25/104 | 125 | w0:10 w1:36 w2:34 w3:25 w4:24 | -7.3949 | -34.029 | 20.16% | 34 | -83.99 |
| mm_fast_block_pull | 点位形态·区块角度拉盘过快 | 45 | 3/42 | 40 | w0:5 w1:20 w2:6 w3:7 w4:7 | -14.6796 | -41.272 | 15.56% | 13 | -98.474 |
| mm_early_first_block_pump | 点位形态·早买首块脉冲追高 | 142 | 3/139 | 102 | w0:18 w1:36 w2:40 w3:27 w4:21 | -8.3328 | -31.3955 | 20.42% | 25 | -99.297 |
| mm_early_low_exact_sell | 参与结构·早买前原数卖回占比过低 | 163 | 21/142 | 139 | w0:17 w1:42 w2:43 w3:32 w4:29 | -9.4553 | -36.529 | 21.47% | 34 | -120.717 |
| mm_early_post_peak_liq_high | 点位形态·早买无主导启动峰 | 101 | 14/87 | 94 | w0:8 w1:21 w2:24 w3:21 w4:27 | -12.9885 | -37.91 | 17.82% | 22 | -130.533 |
| mm_early_weak_momentum | 点位形态·早买出生后无跟涨 | 72 | 3/69 | 65 | w0:6 w1:20 w2:24 w3:11 w4:11 | -16.7697 | -25.264 | 12.5% | 7 | -142.296 |
| mm_post_peak_dry | 点位形态·峰后流动性枯竭 | 182 | 13/169 | 154 | w0:27 w1:37 w2:39 w3:45 w4:34 | -12.0017 | -34.1145 | 24.73% | 29 | -161.912 |
| mm_thin_main_blocks | 组织性·前期主买波次超小额多钱包捆绑 | 19 | 1/18 | 16 | w1:15 w2:1 w3:2 w4:1 | -41.6904 | -49.532 | 10.53% | 7 | -181.724 |
| mm_early_real_holders_thin | 参与结构·早买真实持币者过少 | 134 | 12/122 | 126 | w0:7 w1:25 w2:28 w3:45 w4:29 | -19.1499 | -32.367 | 11.94% | 21 | -221.676 |

### high_momentum_cool_turnover
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_early_low_exact_sell | 参与结构·早买前原数卖回占比过低 | 21 | 11/10 | 20 | w0:1 w1:5 w2:4 w3:5 w4:6 | 62.1594 | -8.201 | 47.62% | 11 | 284.85 |
| mm_giant_buy_block | 组织性·巨大购买块 | 10 | 2/8 | 10 | w0:1 w1:4 w2:1 w3:3 w4:1 | 73.0629 | -6.0105 | 40% | 4 | 231.045 |
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 2 | 0/2 | 2 | w2:1 w4:1 | 80.6605 | 80.6605 | 50% | 1 | 114.071 |
| mm_holder_recent4_no_growth | 参与结构·最近4个有成交块持有者净不增长 | 3 | 0/3 | 3 | w1:2 w3:1 | 53.0193 | -71.224 | 33.33% | 1 | 91.832 |
| stuffing_gate | BP77·同块等额塞单 | 3 | 1/2 | 3 | w2:2 w4:1 | 49.4983 | -35.887 | 33.33% | 1 | 85.734 |
| dev_unwound | 参与结构·dev 自买未清仓 | 16 | 6/10 | 15 | w0:1 w1:2 w2:4 w3:3 w4:6 | 19.569 | -58.382 | 25% | 5 | 78.276 |
| mm_exact_roundtrip | 反作弊识别·原数买回原数卖回 | 10 | 7/3 | 9 | w1:3 w3:5 w4:2 | 23.4393 | -56.411 | 30% | 3 | 74.122 |
| mm_big_buyer_dumping | 出货·大单钱包已开始出货 | 2 | 0/2 | 2 | w1:1 w3:1 | -39.206 | -39.206 | 0% | 0 | -55.446 |

### market_maker_late_pit
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 1 | 0/1 | 1 | w0:1 | 29.266 | 29.266 | 100% | 0 | 29.266 |
| mm_recent_block_rise | 点位形态·近期单块急拉 | 7 | 4/3 | 7 | w0:1 w1:2 w2:1 w3:2 w4:1 | -3.0541 | -38.878 | 28.57% | 2 | -8.08 |
| mm_micro_bundle_streak | 组织性协同·连续小额多钱包捆绑块 | 3 | 1/2 | 3 | w0:1 w2:2 | -11.725 | -46.977 | 33.33% | 0 | -20.308 |
| mm_late_weak_rebound_pit | 点位形态·坑底弱反弹（承接未确认） | 27 | 12/15 | 25 | w0:4 w1:5 w2:6 w3:6 w4:6 | -8.1034 | -19.32 | 37.04% | 6 | -42.107 |
| stuffing_gate | BP77·同块等额塞单 | 7 | 2/5 | 7 | w0:3 w2:1 w4:3 | -20.4629 | -43.163 | 28.57% | 0 | -54.14 |
| mm_exact_roundtrip | 反作弊识别·原数买回原数卖回 | 6 | 2/4 | 6 | w1:2 w2:1 w3:2 w4:1 | -24.1543 | -26.59 | 16.67% | 0 | -59.166 |
| mm_top2_bundle_hold_low | 参与结构·前两大捆绑簇持仓过低 | 34 | 14/20 | 32 | w0:5 w1:6 w2:7 w3:6 w4:10 | -17.0891 | -45.202 | 26.47% | 6 | -99.646 |

### mm_early_organic_momentum
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_exact_roundtrip | 反作弊识别·原数买回原数卖回 | 6 | 6/0 | 4 | w1:4 w3:2 | 50.592 | -32.0875 | 33.33% | 2 | 123.925 |
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 4 | 4/0 | 4 | w1:4 | 30.471 | -35.387 | 25% | 2 | 60.942 |
| mm_big_buyer_dumping | 出货·大单钱包已开始出货 | 1 | 0/1 | 1 | w1:1 | 6.862 | 6.862 | 100% | 0 | 6.862 |
| mm_giant_buy_block | 组织性·巨大购买块 | 8 | 5/3 | 5 | w1:6 w2:2 | -2.3684 | -65.092 | 37.5% | 2 | -6.699 |
| mm_holder_stall | 参与结构·持有人增长停滞 | 2 | 0/2 | 2 | w1:1 w4:1 | -53.3975 | -53.3975 | 0% | 0 | -75.515 |
| mm_holder_recent4_no_growth | 参与结构·最近4个有成交块持有者净不增长 | 2 | 0/2 | 2 | w1:1 w4:1 | -53.3975 | -53.3975 | 0% | 0 | -75.515 |
| mm_thin_main_blocks | 组织性·前期主买波次超小额多钱包捆绑 | 2 | 2/0 | 2 | w1:2 | -53.9125 | -53.9125 | 0% | 0 | -76.244 |
| mm_heavy_sell_pressure | 砸盘出货·买前卖压偏重 | 2 | 0/2 | 1 | w1:2 | -69.1585 | -69.1585 | 0% | 0 | -97.805 |

### market_maker_rhythm_pit
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_thin_main_blocks | 组织性·前期主买波次超小额多钱包捆绑 | 1 | 1/0 | 1 | w2:1 | -69.968 | -69.968 | 0% | 0 | -69.968 |

## 高误伤嫌疑信号样例（ret300 正 / max600≥100）
| 窗口 | pointType | 票 | 信号 | sole | 拦截臂 | ret300 | max600 |
|---|---|---|---|---|---|---:|---:|
| w4 | market_maker_regular_pit | 暖橘猫 0x4cf7ef4460ac251ec40cbe8ff5317c9221a07777 | 3d01a1d0-d872-486d-9a26-80faf000c82d | false | mm_machine_net_buy_heavy,mm_reg_effective_buyers_thin | 688.51 | 688.51 |
| w4 | mm_early_confirm | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | b276b456-57df-47ab-bce5-8393b5054386 | true | mm_early_high_ath | 646.045 | 646.045 |
| w4 | market_maker_regular_pit | 暖橘猫 0x4cf7ef4460ac251ec40cbe8ff5317c9221a07777 | 0646ad77-dfa7-4e28-844c-09d0e4aab89d | false | mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 625.059 | 625.059 |
| w3 | market_maker_regular_pit | SOLAR 0xfa278efd9214abe6e93e9be73d230842adc37777 | 2f734333-5a6b-4494-840f-025f10360a28 | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 614.767 | 614.767 |
| w4 | mm_early_confirm | 贪吃猫 0x3c9216145cda86e362ac12b7029a93fbe7b47777 | 93197db6-b697-4148-93cc-3ed338eb4564 | false | mm_first_big_buy_blocks,mm_early_wave_crowd | 610.717 | 610.717 |
| w4 | market_maker_regular_pit | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | 656c8cca-d421-4e1a-8242-81fc89eb0d4b | false | mm_big_block_buy,mm_reg_act15s_overheated | 599.637 | 599.637 |
| w3 | market_maker_regular_pit | 羊羔子 0x6c7094720bd9cfff495071e8e105e7a6b9117777 | cb612b75-2885-4126-8833-62dac0d848fa | false | mm_fast_block_pull,mm_multi_wallet_bundle,mm_holder_recent4_weak | 559.83 | 559.83 |
| w3 | market_maker_regular_pit | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | 998b9132-de17-4949-b577-85870b507298 | false | mm_double_giant_block,mm_big_block_buy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 559.679 | 559.679 |
| w1 | mm_early_confirm | 嗅嗅 0x7221bc8bd0230c1c021e372320bc98f62ab57777 | 59a04c4c-2861-4843-995a-84e747b59589 | false | mm_notorious_holder,mm_early_high_ath,mm_early_low_exact_sell,mm_dev_partial_sell,mm_first_big_buy_blocks,mm_early_never_dipped_floor | 555.647 | 555.647 |
| w2 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | cd2aef99-308a-47cd-af50-9128960af866 | false | mm_double_giant_block,mm_early_wave_crowd,mm_early_low_block_net_buy | 553.663 | 553.663 |
| w4 | market_maker_regular_pit | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | 5fe4604d-d11d-455a-b817-628f5f7b381d | false | mm_big_block_buy,mm_reg_act15s_overheated | 549.85 | 549.85 |
| w1 | mm_early_confirm | SPACE SHEEP 0x4f1e81a9d5b9212ebb8542657bff153592f77777 | 035e0011-4631-4a27-b100-54d831fe9170 | false | mm_early_low_exact_sell,mm_early_holders_crowded | 542.065 | 542.065 |
| w3 | mm_early_confirm | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | cf48ba2b-f8ba-4e75-a8bd-11a5be610fe2 | false | mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd | 536.803 | 536.803 |
| w2 | market_maker_regular_pit | 比比安慕希 0xc3963d544e6a948d16e1efa7808650f787887777 | 61179e8c-2c5d-4128-b11a-a7a4896ce9d4 | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_low_block_liquidity,mm_reg_act15s_overheated | 526.981 | 526.981 |
| w2 | mm_early_confirm | K线人生 0xc8a5de34db05b19d9e5eb92b7bffd70a22dd7777 | 2be5ca88-60ba-416d-8a37-e445e58eae8b | false | mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_early_high_ath | 523.272 | 523.272 |
| w1 | mm_early_confirm | BOME 0x396f7fbe81815b88f9e469d011dfe5bfd7b47777 | bd714e50-0c90-480a-bb07-d82c37ac24ae | false | mm_fast_block_pull,mm_early_high_ath,mm_early_holders_crowded | 520.238 | 520.238 |
| w3 | market_maker_regular_pit | 碰面 0x0e3522f9ad1b92c9eca26935ccf141dfdef57777 | f03973a3-e42f-4691-9821-1684d26003ac | false | mm_notorious_holder,mm_big_block_buy,mm_first_block_pump_fade,mm_low_block_liquidity,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 517.925 | 517.925 |
| w3 | market_maker_regular_pit | 碰面 0x0e3522f9ad1b92c9eca26935ccf141dfdef57777 | c89cc818-5259-46df-a280-c1a89b78a392 | false | mm_notorious_holder,mm_big_block_buy,mm_first_block_pump_fade,mm_low_block_liquidity,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_effective_buyers_thin | 514.264 | 514.264 |
| w3 | market_maker_regular_pit | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | 85a338ce-9628-4c3e-ac70-7a9f448b249a | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 507.293 | 507.293 |
| w2 | mm_early_confirm | K线人生 0x11a97563bd9fdd8637fd00730796bc8fbc8b7777 | 86620e3a-25b6-4e25-b746-2ca502cdb880 | false | mm_double_giant_block,mm_burst_then_dry,mm_early_high_ath,mm_dev_partial_sell,mm_post_peak_dry | 506.417 | 506.417 |
| w4 | market_maker_regular_pit | Пампух 0x32e7ef8608b51db0acd08959543a7521839f7777 | b34db98f-d5d4-4eeb-b087-4eb4bcdf18b9 | false | mm_heavy_sell_pressure,mm_double_giant_block,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 506.165 | 506.165 |
| w2 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | d8002819-4443-4b7e-be95-28170382cfef | false | mm_double_giant_block,mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_wave_crowd,mm_early_first_block_pump,mm_early_never_dipped_floor | 496.535 | 496.535 |
| w2 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | 4fba937b-ab3c-45b2-9cb9-efe943579d01 | false | mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd,mm_early_first_block_pump,mm_early_never_dipped_floor,mm_early_post_peak_liq_high | 486.725 | 486.725 |
| w3 | mm_early_confirm | DUI 0xeef72b445fccc437d5125bd35c0856c2575c7777 | 2cd36ddf-0fe6-4354-91dc-8f9e71d7be43 | false | mm_double_giant_block,mm_early_wave_crowd | 469.741 | 469.741 |
| w3 | high_hold_retail | 夯 0xecc4de4955430cd5239e25c48d617af9199e7777 | d806dd4f-a049-4530-8f88-2d1d565cad20 | true | high_hold_peak_dry | 460.072 | 460.072 |
| w1 | market_maker_regular_pit | ZERODAY 0xaf6c607cc11588837f56a43a39ffc7bdec9b7777 | 9a3e9fc4-20fb-4932-a5a6-8932330897b9 | false | mm_multi_wallet_bundle,mm_reg_act15s_overheated | 457.552 | 457.552 |
| w1 | market_maker_regular_pit | 建 0x937f51b3761b85176f4317157d7b5111a3207777 | 11d68b3e-7c2d-44ae-be5f-eb2df21e4ab1 | false | mm_notorious_holder,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 447.529 | 447.529 |
| w3 | market_maker_regular_pit | SOLAR 0xfa278efd9214abe6e93e9be73d230842adc37777 | 702dd67c-aa90-4166-89a9-a56fbee0c0af | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_act15s_overheated | 443.153 | 443.153 |
| w4 | mm_early_confirm | 中式英语 0x4bb4522fa0881d36d15ebe28e6de8477562d7777 | d6dc178f-2484-4c17-b27f-de3b5a68faae | false | mm_early_high_ath,mm_first_big_buy_stale,mm_early_holders_crowded | 439.427 | 439.427 |
| w3 | market_maker_regular_pit | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | 2b33e53e-d67e-4668-9ecb-3eb5b1c888fb | false | mm_notorious_holder,mm_double_giant_block,mm_fast_block_pull,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 438.292 | 438.292 |

## 说明与红线
- 误伤嫌疑分（injurySuspectScore）仅用于排序线索，不是放行/拆门裁决；须结合核心样本、逐窗（近期优先）、sole/多臂、机制与全局 A/B 验证。
- ret300/max600 为信号反事实前瞻收益（audit 口径）；被拦信号数量大且 ret300 均值正/大涨幅样例多 => 该门/阈值可能有误伤，进入「放宽阈值 / 拆门 / 豁免分支」候选评估。
- 被多臂共同拦的信号（multiSignals）不能单独归因给某一臂；拆臂前须做 sole / primary / 多臂拆分与去掉本臂后仍被谁拦的核验。
- 近期窗口优先（w0/w1）；旧窗好不能抵消近期退化；任何候选仍必须进入 skeptic pre_ab + 全局五窗 A/B（不是只跑金狗或子集）。
