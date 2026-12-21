# 已有 pointType 门/因子误伤审计（gate-injury-scan）

- 生成时间：2026-12-21T00:32:30.886Z
- 输入：strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w0.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w1.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w2.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w3.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w4.jsonl.gz
- 统计：records=5666，blocked=5281，arms=59，高误伤嫌疑信号=1810

## 按 pointType × 门臂（按误伤嫌疑分排序）

### high_hold_retail
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| high_hold_long_gap | 流动性·买前长断档 | 165 | 0/165 | 78 | w0:18 w1:28 w2:41 w3:48 w4:30 | 5.9483 | 0 | 49.7% | 22 | 76.407 |
| high_hold_thin_turnover | 活跃度流动性·高市值低换手空心 | 178 | 14/164 | 135 | w0:25 w1:41 w2:39 w3:32 w4:41 | 5.2943 | 2.1205 | 53.93% | 9 | 70.635 |
| high_hold_gap90 | 流动性·交易途中90秒空窗 | 471 | 20/451 | 196 | w0:60 w1:96 w2:84 w3:119 w4:112 | 3.0281 | -2.11 | 44.37% | 34 | 65.717 |
| high_hold_thin_roundtrip | 反作弊识别·原数往返微单撑线 | 125 | 15/110 | 88 | w0:22 w1:28 w2:36 w3:19 w4:20 | 2.0866 | -2.01 | 45.6% | 6 | 23.329 |
| stuffing_gate | BP77·同块等额塞单 | 154 | 2/152 | 56 | w0:21 w1:21 w2:33 w3:39 w4:40 | -0.0308 | -6.8405 | 36.36% | 22 | -0.382 |
| high_hold_peak_dry | 点位形态·冲高后流动性缩水 | 580 | 56/524 | 316 | w0:103 w1:99 w2:118 w3:162 w4:98 | -0.6683 | -2.3425 | 45.34% | 32 | -16.095 |
| high_hold_launch_mcap_dump | 点位形态·首笔高市值回落 | 5 | 0/5 | 2 | w2:5 | -8.672 | -6.898 | 20% | 0 | -19.391 |
| high_hold_anchor_whale_buy | 参与结构·买点前15秒单笔大额买单 | 754 | 12/742 | 518 | w0:86 w1:134 w2:137 w3:225 w4:172 | -1.4089 | -10.78 | 37.53% | 84 | -38.687 |
| high_hold_mean180_premium | 点位形态·近180秒均价升水过高 | 519 | 23/496 | 346 | w0:71 w1:88 w2:92 w3:158 w4:110 | -1.8603 | -8.928 | 37.19% | 60 | -42.381 |
| high_hold_near_peak_high_cap | 点位形态·高市值贴近峰顶 | 272 | 6/266 | 180 | w0:40 w1:48 w2:46 w3:77 w4:61 | -3.4611 | -10.03 | 37.5% | 29 | -57.082 |
| high_hold_ma60_deep_fall | 点位形态·买前1分钟均价深跌反抽 | 482 | 1/481 | 335 | w0:49 w1:84 w2:119 w3:129 w4:101 | -5.4668 | -16.2005 | 30.29% | 45 | -120.021 |
| high_hold_sell_tick_heavy | 参与结构·卖笔数占比偏高 | 861 | 17/844 | 380 | w0:99 w1:144 w2:202 w3:232 w4:184 | -4.3319 | -10.862 | 34.84% | 68 | -127.11 |
| high_hold_act90_heavy | 点位形态·90秒成交额高位放量后降温 | 586 | 6/580 | 333 | w0:72 w1:98 w2:122 w3:163 w4:131 | -5.3106 | -17.2675 | 30.55% | 67 | -128.556 |
| high_hold_holder_shrink | 参与结构·峰后持币人数净减少 | 719 | 18/701 | 402 | w0:74 w1:128 w2:182 w3:192 w4:143 | -5.7601 | -11.571 | 33.8% | 50 | -154.452 |
| high_hold_60s_band | 点位形态·60秒涨幅不在缓慢抬升带 | 1482 | 73/1409 | 757 | w0:198 w1:293 w2:295 w3:415 w4:281 | -4.2975 | -12.0785 | 34.75% | 142 | -165.44 |

### market_maker_regular_pit
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_giant_buy_block | 组织性·巨大购买块 | 70 | 0/70 | 34 | w0:14 w1:10 w2:16 w3:24 w4:6 | 20.6284 | -38.582 | 28.57% | 22 | 172.59 |
| mm_burst_then_dry | 点位形态·短时突拉后流动性消减 | 223 | 0/223 | 135 | w0:30 w1:37 w2:68 w3:69 w4:19 | 10.7698 | -33.497 | 33.18% | 56 | 160.827 |
| mm_big_block_buy | 点位形态·单块大买单拉盘 | 905 | 0/905 | 370 | w0:87 w1:160 w2:226 w3:289 w4:143 | 2.9226 | -40.642 | 27.18% | 226 | 87.921 |
| mm_heavy_sell_pressure | 砸盘出货·买前卖压偏重 | 138 | 0/138 | 111 | w0:12 w1:31 w2:34 w3:48 w4:13 | 7.2609 | -35.947 | 28.99% | 33 | 85.296 |
| mm_notorious_holder | famous 行为·臭名昭著钱包重仓 | 257 | 0/257 | 125 | w0:29 w1:49 w2:43 w3:81 w4:55 | 5.2224 | -43.74 | 26.85% | 64 | 83.721 |
| mm_double_giant_block | 组织性·双大捆绑块 | 636 | 0/636 | 265 | w0:49 w1:117 w2:180 w3:207 w4:83 | 3.2704 | -39.653 | 26.73% | 158 | 82.476 |
| mm_fast_block_pull | 点位形态·区块角度拉盘过快 | 311 | 6/305 | 268 | w0:29 w1:73 w2:74 w3:82 w4:53 | 4.0668 | -39.434 | 29.58% | 96 | 71.719 |
| mm_micro_bundle_streak | 组织性协同·连续小额多钱包捆绑块 | 21 | 0/21 | 9 | w1:4 w2:11 w3:6 | 10.6283 | 29.172 | 57.14% | 12 | 48.705 |
| mm_big_buyer_dumping | 出货·大单钱包已开始出货 | 32 | 0/32 | 20 | w0:6 w1:5 w2:8 w3:11 w4:2 | -0.2436 | -35.927 | 28.13% | 7 | -1.378 |
| mm_first_block_pump_fade | 点位形态·首块急拉后买盘衰减 | 158 | 6/152 | 111 | w0:18 w1:22 w2:31 w3:53 w4:34 | -1.4672 | -36.3155 | 23.42% | 32 | -18.442 |
| mm_reg_post_gap_buy_thin | 点位形态·上涨腿断档后买盘薄 | 370 | 5/365 | 320 | w0:32 w1:68 w2:81 w3:126 w4:63 | -1.2197 | -39.8015 | 25.41% | 89 | -23.461 |
| stuffing_gate | BP77·同块等额塞单 | 67 | 1/66 | 33 | w0:1 w1:15 w2:21 w3:13 w4:17 | -3.1804 | -36.305 | 29.85% | 16 | -26.033 |
| mm_machine_net_buy_heavy | 组织性协同·买前机器净买过重 | 667 | 7/660 | 383 | w0:46 w1:82 w2:189 w3:237 w4:113 | -1.1256 | -39.363 | 25.49% | 156 | -29.07 |
| mm_tail_quiet | 活跃度流动性·买点前尾窗买盘空白 | 24 | 0/24 | 24 | w0:2 w1:7 w2:10 w3:4 w4:1 | -5.9755 | -15.149 | 37.5% | 5 | -29.274 |
| mm_holder_stall | 参与结构·持有人增长停滞 | 209 | 0/209 | 184 | w0:19 w1:39 w2:50 w3:71 w4:30 | -7.9089 | -41.561 | 21.05% | 40 | -114.338 |
| mm_multi_wallet_bundle | 参与结构·小额多钱包捆绑买盘占比过高 | 332 | 6/326 | 189 | w0:33 w1:94 w2:81 w3:81 w4:43 | -6.3578 | -40.0415 | 26.2% | 98 | -115.845 |
| mm_thin_main_blocks | 组织性·前期主买波次超小额多钱包捆绑 | 47 | 0/47 | 24 | w1:25 w2:11 w3:2 w4:9 | -22.6535 | -53.129 | 14.89% | 12 | -155.305 |
| mm_uniform_buy_amount | 组织性协同·买单额度同区间（单庄分仓） | 16 | 0/16 | 14 | w0:2 w1:4 w2:2 w3:6 w4:2 | -39.2034 | -41.836 | 6.25% | 2 | -156.814 |
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 117 | 0/117 | 64 | w0:13 w1:23 w2:36 w3:35 w4:10 | -16.5515 | -46.031 | 26.5% | 23 | -179.032 |
| mm_exact_roundtrip | 反作弊识别·原数买回原数卖回 | 188 | 1/187 | 112 | w0:19 w1:46 w2:40 w3:54 w4:29 | -13.4047 | -39.243 | 20.21% | 37 | -183.796 |
| mm_low_block_liquidity | 活跃度流动性·单块成交额过小弱庄 | 291 | 3/288 | 174 | w0:37 w1:60 w2:64 w3:101 w4:29 | -11.7503 | -40.067 | 23.02% | 53 | -200.445 |
| mm_pulse_leg | 点位形态·上涨腿一跳成形 | 590 | 12/578 | 448 | w0:70 w1:99 w2:139 w3:184 w4:98 | -8.5043 | -38.1995 | 22.88% | 132 | -206.569 |
| mm_reg_act15s_overheated | 点位形态·临近买点成交过热 | 1755 | 21/1734 | 779 | w0:186 w1:320 w2:394 w3:553 w4:302 | -5.0556 | -41.629 | 23.82% | 405 | -211.793 |
| mm_holder_recent4_weak | 参与结构·最近4块持有者上涨步数不足 | 905 | 5/900 | 624 | w0:99 w1:156 w2:194 w3:301 w4:155 | -9.5615 | -42.65 | 21.33% | 188 | -287.641 |
| mm_reg_blk_net_buy_weak | 卖压出货·最近9秒净买不占优 | 1319 | 7/1312 | 715 | w0:151 w1:232 w2:306 w3:418 w4:212 | -9.3262 | -41.789 | 22.29% | 285 | -338.709 |

### mm_early_confirm
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_double_giant_block | 组织性·双大捆绑块 | 193 | 3/190 | 119 | w0:24 w1:39 w2:42 w3:62 w4:26 | 16.2043 | -35.059 | 31.09% | 49 | 225.117 |
| mm_notorious_holder | famous 行为·臭名昭著钱包重仓 | 64 | 4/60 | 51 | w0:8 w1:7 w2:12 w3:22 w4:15 | 20.3333 | -36.3005 | 23.44% | 22 | 162.666 |
| mm_giant_buy_block | 组织性·巨大购买块 | 27 | 0/27 | 14 | w0:7 w1:10 w2:5 w3:1 w4:4 | 28.2714 | -22.406 | 44.44% | 5 | 146.903 |
| mm_early_wave_crowd | 参与结构·早买首波钱包拥挤 | 172 | 15/157 | 109 | w0:28 w1:32 w2:40 w3:40 w4:32 | 9.7085 | -29.4735 | 31.4% | 32 | 127.326 |
| mm_early_high_ath | 点位形态·早买点历史最高已涨过高 | 341 | 15/326 | 236 | w0:42 w1:75 w2:79 w3:85 w4:60 | 5.1909 | -35.961 | 26.98% | 92 | 95.856 |
| mm_big_buyer_dumping | 出货·大单钱包已开始出货 | 21 | 0/21 | 10 | w0:6 w1:8 w2:2 w3:2 w4:3 | 19.0542 | 2.649 | 52.38% | 6 | 87.317 |
| mm_early_holders_crowded | 参与结构·早买诚实持币钱包拥挤 | 146 | 12/134 | 108 | w0:16 w1:64 w2:26 w3:25 w4:15 | 4.3773 | -38.6995 | 29.45% | 53 | 52.891 |
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 34 | 0/34 | 26 | w0:2 w1:7 w2:11 w3:9 w4:5 | 7.3891 | -37.831 | 23.53% | 7 | 43.085 |
| mm_heavy_sell_pressure | 砸盘出货·买前卖压偏重 | 20 | 0/20 | 19 | w0:4 w1:7 w2:3 w3:2 w4:4 | 7.4353 | -31.405 | 40% | 6 | 33.252 |
| mm_early_never_dipped_floor | 点位形态·早买全程高溢价未回踩 | 118 | 2/116 | 84 | w0:11 w1:32 w2:39 w3:21 w4:15 | 0.8545 | -30.152 | 19.49% | 21 | 9.282 |
| mm_burst_then_dry | 点位形态·短时突拉后流动性消减 | 69 | 0/69 | 53 | w0:9 w1:18 w2:14 w3:19 w4:9 | -0.2221 | -36.124 | 30.43% | 12 | -1.845 |
| stuffing_gate | BP77·同块等额塞单 | 15 | 1/14 | 14 | w1:6 w2:6 w3:2 w4:1 | -2.492 | -40.037 | 33.33% | 5 | -9.651 |
| mm_uniform_buy_amount | 组织性协同·买单额度同区间（单庄分仓） | 12 | 5/7 | 11 | w0:1 w1:3 w2:2 w3:2 w4:4 | -9.0649 | -30.0555 | 16.67% | 2 | -31.402 |
| mm_micro_bundle_streak | 组织性协同·连续小额多钱包捆绑块 | 4 | 0/4 | 4 | w1:2 w2:2 | -17.4402 | -42.8905 | 25% | 2 | -34.88 |
| mm_launch_break_big_age | 点位形态·破发且首个大买入块距今过久 | 11 | 0/11 | 6 | w0:3 w1:5 w2:3 | -12.4319 | -48.381 | 27.27% | 3 | -41.232 |
| mm_no_buyer_after_first_wave | 参与结构·首时点大买入后无像样买家 | 20 | 5/15 | 16 | w0:1 w1:8 w2:6 w3:4 w4:1 | -11.0401 | -28.1285 | 15% | 3 | -49.373 |
| mm_first_big_buy_stale | 点位形态·首个大买入块距今过久 | 58 | 0/58 | 45 | w0:12 w1:12 w2:13 w3:14 w4:7 | -6.5464 | -36.166 | 24.14% | 9 | -49.856 |
| mm_early_low_block_net_buy | 卖压出货·早买块净买薄 | 89 | 4/85 | 75 | w0:12 w1:23 w2:16 w3:20 w4:18 | -5.9459 | -32.447 | 23.6% | 17 | -56.094 |
| mm_holder_recent4_no_growth | 参与结构·最近4个有成交块持有者净不增长 | 96 | 3/93 | 86 | w0:9 w1:29 w2:22 w3:23 w4:13 | -6.4042 | -27.593 | 22.92% | 19 | -62.748 |
| mm_holder_fast_drawdown_rebound | 参与结构·持有者快速深回撤又拉回 | 8 | 2/6 | 6 | w1:4 w2:1 w3:3 | -23.3477 | -34.6855 | 12.5% | 1 | -66.037 |
| mm_first_big_buy_blocks | 活跃度·首个大买入块后有交易块数不足 | 130 | 35/95 | 126 | w0:10 w1:39 w2:32 w3:24 w4:25 | -6.5282 | -33.995 | 20.77% | 35 | -74.433 |
| mm_holder_stall | 参与结构·持有人增长停滞 | 72 | 3/69 | 71 | w0:6 w1:15 w2:19 w3:27 w4:5 | -9.2019 | -28.0565 | 19.44% | 14 | -78.081 |
| mm_fast_block_pull | 点位形态·区块角度拉盘过快 | 45 | 3/42 | 40 | w0:5 w1:20 w2:6 w3:7 w4:7 | -14.6796 | -41.272 | 15.56% | 13 | -98.474 |
| mm_early_first_block_pump | 点位形态·早买首块脉冲追高 | 142 | 4/138 | 102 | w0:19 w1:35 w2:40 w3:29 w4:19 | -8.3328 | -31.3955 | 20.42% | 25 | -99.297 |
| mm_early_low_exact_sell | 参与结构·早买前原数卖回占比过低 | 163 | 25/138 | 139 | w0:17 w1:43 w2:42 w3:32 w4:29 | -9.4553 | -36.529 | 21.47% | 34 | -120.717 |
| mm_early_weak_momentum | 点位形态·早买出生后无跟涨 | 72 | 3/69 | 65 | w0:6 w1:21 w2:23 w3:11 w4:11 | -16.7697 | -25.264 | 12.5% | 7 | -142.296 |
| mm_post_peak_dry | 点位形态·峰后流动性枯竭 | 182 | 13/169 | 154 | w0:27 w1:38 w2:39 w3:44 w4:34 | -12.0017 | -34.1145 | 24.73% | 29 | -161.912 |
| mm_thin_main_blocks | 组织性·前期主买波次超小额多钱包捆绑 | 19 | 1/18 | 16 | w1:15 w2:1 w3:2 w4:1 | -41.6904 | -49.532 | 10.53% | 7 | -181.724 |
| mm_early_real_holders_thin | 参与结构·早买真实持币者过少 | 134 | 22/112 | 126 | w0:7 w1:26 w2:28 w3:44 w4:29 | -19.1499 | -32.367 | 11.94% | 21 | -221.676 |

### market_maker_late_pit
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 1 | 0/1 | 1 | w0:1 | 29.266 | 29.266 | 100% | 0 | 29.266 |
| mm_micro_bundle_streak | 组织性协同·连续小额多钱包捆绑块 | 3 | 1/2 | 3 | w0:1 w2:2 | -11.725 | -46.977 | 33.33% | 0 | -20.308 |
| mm_late_weak_rebound_pit | 点位形态·坑底弱反弹（承接未确认） | 27 | 12/15 | 25 | w0:4 w1:5 w2:6 w3:6 w4:6 | -8.1034 | -19.32 | 37.04% | 6 | -42.107 |
| stuffing_gate | BP77·同块等额塞单 | 7 | 2/5 | 7 | w0:3 w2:1 w4:3 | -20.4629 | -43.163 | 28.57% | 0 | -54.14 |
| mm_exact_roundtrip | 反作弊识别·原数买回原数卖回 | 6 | 2/4 | 6 | w1:2 w2:1 w3:2 w4:1 | -24.1543 | -26.59 | 16.67% | 0 | -59.166 |
| mm_recent_block_rise | 点位形态·近期单块急拉 | 6 | 3/3 | 6 | w1:2 w2:2 w3:1 w4:1 | -27.585 | -40.465 | 16.67% | 1 | -67.569 |
| mm_top2_bundle_hold_low | 参与结构·前两大捆绑簇持仓过低 | 35 | 15/20 | 33 | w0:5 w1:6 w2:7 w3:6 w4:11 | -17.9325 | -45.719 | 25.71% | 6 | -106.09 |

### high_momentum_cool_turnover
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_early_low_exact_sell | 参与结构·早买前原数卖回占比过低 | 21 | 11/10 | 20 | w0:1 w1:5 w2:4 w3:5 w4:6 | 62.1594 | -8.201 | 47.62% | 11 | 284.85 |
| mm_giant_buy_block | 组织性·巨大购买块 | 10 | 2/8 | 10 | w0:1 w1:4 w2:1 w3:3 w4:1 | 73.0629 | -6.0105 | 40% | 4 | 231.045 |
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 2 | 0/2 | 2 | w2:1 w4:1 | 80.6605 | 80.6605 | 50% | 1 | 114.071 |
| dev_unwound | 参与结构·dev 自买未清仓 | 15 | 5/10 | 14 | w1:2 w2:4 w3:3 w4:6 | 25.05 | -57.524 | 26.67% | 5 | 97.018 |
| mm_holder_recent4_no_growth | 参与结构·最近4个有成交块持有者净不增长 | 3 | 0/3 | 3 | w1:2 w3:1 | 53.0193 | -71.224 | 33.33% | 1 | 91.832 |
| stuffing_gate | BP77·同块等额塞单 | 3 | 1/2 | 3 | w2:2 w4:1 | 49.4983 | -35.887 | 33.33% | 1 | 85.734 |
| mm_exact_roundtrip | 反作弊识别·原数买回原数卖回 | 10 | 7/3 | 9 | w1:3 w3:5 w4:2 | 23.4393 | -56.411 | 30% | 3 | 74.122 |
| mm_big_buyer_dumping | 出货·大单钱包已开始出货 | 2 | 0/2 | 2 | w1:1 w3:1 | -39.206 | -39.206 | 0% | 0 | -55.446 |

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
| w4 | market_maker_regular_pit | 暖橘猫 0x4cf7ef4460ac251ec40cbe8ff5317c9221a07777 | a3c8166a-8255-4401-b501-400c4dc21c03 | true | mm_machine_net_buy_heavy | 688.51 | 688.51 |
| w4 | mm_early_confirm | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | 87618982-629e-4e82-aba8-37eb733da1da | true | mm_early_high_ath | 646.045 | 646.045 |
| w4 | market_maker_regular_pit | 暖橘猫 0x4cf7ef4460ac251ec40cbe8ff5317c9221a07777 | 2e20b443-78cb-4201-b936-c2ae3ce18ce9 | false | mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 625.059 | 625.059 |
| w3 | market_maker_regular_pit | SOLAR 0xfa278efd9214abe6e93e9be73d230842adc37777 | 5d3dd011-9845-4759-8959-33b6f30be105 | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 614.767 | 614.767 |
| w4 | mm_early_confirm | 贪吃猫 0x3c9216145cda86e362ac12b7029a93fbe7b47777 | 512d243e-57e0-4807-8834-c2ecedf2794d | false | mm_first_big_buy_blocks,mm_early_wave_crowd | 610.717 | 610.717 |
| w4 | market_maker_regular_pit | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | bc508801-a9cc-43c1-aa06-13ba078dbb9e | false | mm_big_block_buy,mm_reg_act15s_overheated | 599.637 | 599.637 |
| w3 | market_maker_regular_pit | 羊羔子 0x6c7094720bd9cfff495071e8e105e7a6b9117777 | 6b3895e4-05fe-46aa-892b-ac2125373a1b | false | mm_fast_block_pull,mm_multi_wallet_bundle,mm_holder_recent4_weak | 559.83 | 559.83 |
| w3 | market_maker_regular_pit | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | 00f716ff-b9fb-44f7-a45a-6b005558c552 | false | mm_double_giant_block,mm_big_block_buy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 559.679 | 559.679 |
| w1 | mm_early_confirm | 嗅嗅 0x7221bc8bd0230c1c021e372320bc98f62ab57777 | d03f26cc-a85e-4735-8967-380c0162fd1c | false | mm_notorious_holder,mm_early_high_ath,mm_early_low_exact_sell,mm_dev_partial_sell,mm_first_big_buy_blocks,mm_early_never_dipped_floor | 555.647 | 555.647 |
| w2 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | 83c1f82b-0c48-447d-a044-45bc253718ba | false | mm_double_giant_block,mm_early_wave_crowd,mm_early_low_block_net_buy | 553.663 | 553.663 |
| w4 | market_maker_regular_pit | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | 641b9894-e228-4687-9dd4-b1a3f88a9276 | false | mm_big_block_buy,mm_reg_act15s_overheated | 549.85 | 549.85 |
| w1 | mm_early_confirm | SPACE SHEEP 0x4f1e81a9d5b9212ebb8542657bff153592f77777 | 3816a89a-e946-474a-b44b-3ec235e2f2a7 | false | mm_early_low_exact_sell,mm_early_holders_crowded | 542.065 | 542.065 |
| w3 | mm_early_confirm | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | 838f44fa-aee1-4800-8de7-1d4c624911a0 | false | mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd | 536.803 | 536.803 |
| w2 | market_maker_regular_pit | 比比安慕希 0xc3963d544e6a948d16e1efa7808650f787887777 | d53c2fd8-412c-48f3-a02c-6cf655cea1d8 | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_low_block_liquidity,mm_reg_act15s_overheated | 526.981 | 526.981 |
| w2 | mm_early_confirm | K线人生 0xc8a5de34db05b19d9e5eb92b7bffd70a22dd7777 | c3f8d380-7fba-46c9-b3b7-8a06ea7d55af | false | mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_early_high_ath | 523.272 | 523.272 |
| w1 | mm_early_confirm | BOME 0x396f7fbe81815b88f9e469d011dfe5bfd7b47777 | f7b6fe57-8365-4004-bbf5-449a19dd0367 | false | mm_fast_block_pull,mm_early_high_ath,mm_early_holders_crowded | 520.238 | 520.238 |
| w3 | market_maker_regular_pit | 碰面 0x0e3522f9ad1b92c9eca26935ccf141dfdef57777 | f169c377-3f86-44f2-a0cb-11f24b0b88ca | false | mm_notorious_holder,mm_big_block_buy,mm_first_block_pump_fade,mm_low_block_liquidity,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 517.925 | 517.925 |
| w3 | market_maker_regular_pit | 碰面 0x0e3522f9ad1b92c9eca26935ccf141dfdef57777 | f11610c8-824b-4f7a-85ac-842a08114907 | false | mm_notorious_holder,mm_big_block_buy,mm_first_block_pump_fade,mm_low_block_liquidity,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 514.264 | 514.264 |
| w3 | market_maker_regular_pit | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | 406d349e-3207-4e4a-89e3-d43bd2aca1e3 | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 507.293 | 507.293 |
| w2 | mm_early_confirm | K线人生 0x11a97563bd9fdd8637fd00730796bc8fbc8b7777 | 99d1d618-e8ae-4f9c-95b2-7fe6bfe9e18f | false | mm_double_giant_block,mm_burst_then_dry,mm_early_high_ath,mm_dev_partial_sell,mm_post_peak_dry | 506.417 | 506.417 |
| w4 | market_maker_regular_pit | Пампух 0x32e7ef8608b51db0acd08959543a7521839f7777 | 795ca0e0-b1ab-43f2-b911-bbea68accabb | false | mm_heavy_sell_pressure,mm_double_giant_block,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 506.165 | 506.165 |
| w2 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | 19c8a23d-6510-4412-bdd7-25fc5ce4aa61 | false | mm_double_giant_block,mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_wave_crowd,mm_early_first_block_pump,mm_early_never_dipped_floor | 496.535 | 496.535 |
| w2 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | a1c8e4ef-07a4-4277-ac91-90781934dbd3 | false | mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd,mm_early_first_block_pump,mm_early_never_dipped_floor | 486.725 | 486.725 |
| w3 | mm_early_confirm | DUI 0xeef72b445fccc437d5125bd35c0856c2575c7777 | d1d2a229-0e7d-4482-a96f-be7aa5019ad6 | false | mm_double_giant_block,mm_early_wave_crowd | 469.741 | 469.741 |
| w1 | market_maker_regular_pit | ZERODAY 0xaf6c607cc11588837f56a43a39ffc7bdec9b7777 | 09190484-8705-4fa1-8c87-4eae0918d4eb | false | mm_multi_wallet_bundle,mm_reg_act15s_overheated | 457.552 | 457.552 |
| w1 | market_maker_regular_pit | 建 0x937f51b3761b85176f4317157d7b5111a3207777 | 8a60cf59-b334-46f5-95e1-2cb5e88148f9 | false | mm_notorious_holder,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 447.529 | 447.529 |
| w3 | market_maker_regular_pit | SOLAR 0xfa278efd9214abe6e93e9be73d230842adc37777 | 21a217e1-614e-4bf3-bca1-76455b6b958f | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_act15s_overheated | 443.153 | 443.153 |
| w4 | mm_early_confirm | 中式英语 0x4bb4522fa0881d36d15ebe28e6de8477562d7777 | d519842c-fec2-45a2-8891-8e4cef51e51b | false | mm_early_high_ath,mm_first_big_buy_stale,mm_early_holders_crowded | 439.427 | 439.427 |
| w3 | market_maker_regular_pit | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | b9b0db11-95ce-4cad-a20a-ea39595c9656 | false | mm_notorious_holder,mm_double_giant_block,mm_fast_block_pull,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 438.292 | 438.292 |
| w2 | market_maker_regular_pit | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | 637ca056-dd2a-47db-88a8-4e00537e4542 | false | mm_double_giant_block,mm_pulse_leg,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 429.369 | 429.369 |
| w2 | market_maker_regular_pit | 人生曲线 0xcec2f0df970cbd6103e57942fea11d57b3d47777 | ceedbe8b-f77d-4182-b09d-612264f9141f | false | mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 426.557 | 426.557 |
| w2 | market_maker_regular_pit | 比比安慕希 0xc3963d544e6a948d16e1efa7808650f787887777 | 20cebaf1-629e-4b24-97dd-e1fef46cbe52 | false | mm_double_giant_block,mm_fast_block_pull,mm_burst_then_dry,mm_big_block_buy,mm_low_block_liquidity,mm_machine_net_buy_heavy,mm_reg_act15s_overheated | 422.475 | 422.475 |
| w4 | mm_early_confirm | Пампух 0x32e7ef8608b51db0acd08959543a7521839f7777 | aeaec9b2-91a4-45ab-8a4a-dcacd79394c2 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_early_low_exact_sell | 420.781 | 420.781 |
| w2 | market_maker_regular_pit | K线人生 0x11a97563bd9fdd8637fd00730796bc8fbc8b7777 | 66e95f75-7324-4a0e-9608-75fc449daf8c | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 420.038 | 420.038 |
| w2 | mm_early_confirm | 羴 0x4270d2c3fb26e79881b7563f58201f01f7ae7777 | ff539442-c06c-495d-9410-a58b48a19606 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_first_big_buy_blocks,mm_early_holders_crowded | 419.654 | 419.654 |
| w4 | market_maker_regular_pit | Пампух 0x32e7ef8608b51db0acd08959543a7521839f7777 | a9067be7-a3ce-47b0-8373-30b7baca7de0 | false | mm_notorious_holder,mm_double_giant_block,mm_big_block_buy,mm_reg_act15s_overheated | 418.893 | 418.893 |
| w2 | market_maker_regular_pit | 人生曲线 0xcec2f0df970cbd6103e57942fea11d57b3d47777 | 0e6b9cbd-b049-4141-b970-02ced9f628a0 | false | mm_heavy_sell_pressure,mm_giant_buy_block,mm_double_giant_block,mm_holder_stall,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 414.807 | 414.807 |
| w1 | mm_early_confirm | 美绵绵祥绵绵善绵绵 0xbd3ae345835ed2e668373bcddac595c9511b7777 | f0a2a59e-7752-4467-b106-ef349359ed1f | false | mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_early_high_ath,mm_early_never_dipped_floor | 408.37 | 408.37 |
| w3 | high_hold_retail | 我们 0x2a80053e85f6ab91a86fabb67e183044a4cd7777 | 524f971b-c32d-4963-8187-4112969c4fc0 | true | high_hold_act90_heavy | 404.622 | 404.622 |
| w3 | market_maker_regular_pit | 羊羔子 0x6c7094720bd9cfff495071e8e105e7a6b9117777 | afd64c1c-f39a-4f97-a34c-d536f1ad33cf | false | mm_fast_block_pull,mm_pulse_leg,mm_multi_wallet_bundle,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_act15s_overheated,stuffing_gate | 404.255 | 404.255 |
| w2 | market_maker_regular_pit | K线人生 0x11a97563bd9fdd8637fd00730796bc8fbc8b7777 | 83e03646-cc60-4f1a-9282-90005944b476 | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 402.763 | 402.763 |
| w1 | market_maker_regular_pit | 嗅嗅 0x7221bc8bd0230c1c021e372320bc98f62ab57777 | ed6e69cf-4022-4cd7-b528-2af174922659 | false | mm_notorious_holder,mm_double_giant_block,mm_pulse_leg,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_act15s_overheated | 401.036 | 401.036 |
| w3 | market_maker_regular_pit | SOLAR 0xfa278efd9214abe6e93e9be73d230842adc37777 | 765b8f37-ee89-4dff-a49a-d5eb03d80d3c | false | mm_double_giant_block,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 400.917 | 400.917 |
| w1 | market_maker_regular_pit | Pampuh 0x6c06a8122ee5c637914028b349d60bea0dd87777 | 21124300-0d61-409f-ab6c-6b02b7224298 | false | mm_heavy_sell_pressure,mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_holder_stall,mm_multi_wallet_bundle,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 396.096 | 396.096 |
| w2 | market_maker_regular_pit | 人生曲线 0xcec2f0df970cbd6103e57942fea11d57b3d47777 | 249e1b50-92b6-4df4-8db2-4fc90374cb05 | false | mm_pulse_leg,mm_machine_net_buy_heavy,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 394.057 | 394.057 |
| w3 | market_maker_regular_pit | Soyjak 0xc84ba00dc95a842c57fdfec4ed94df3a4f637777 | 3ace1055-b466-49c2-9b8d-18e42b314352 | false | mm_double_giant_block,mm_fast_block_pull,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 393.822 | 393.822 |
| w1 | market_maker_regular_pit | 建 0x937f51b3761b85176f4317157d7b5111a3207777 | be9bbb70-dfc6-425e-b203-9e0b0b295f72 | false | mm_notorious_holder,mm_pulse_leg,mm_reg_act15s_overheated | 391.469 | 391.469 |
| w1 | market_maker_regular_pit | Capybara 0x77e59957efa4509639726bc7c4865994fbc57777 | 14495186-a154-4b41-ab63-26671338c5a7 | false | mm_fast_block_pull,mm_pulse_leg,mm_big_block_buy,mm_first_block_pump_fade,mm_reg_act15s_overheated | 382.061 | 382.061 |
| w3 | market_maker_regular_pit | 碰面 0x0e3522f9ad1b92c9eca26935ccf141dfdef57777 | 12ac0222-ab6e-49ff-9fce-e79522257810 | false | mm_notorious_holder,mm_big_block_buy,mm_low_block_liquidity | 379.727 | 379.727 |
| w1 | market_maker_regular_pit | Pampuh 0x6c06a8122ee5c637914028b349d60bea0dd87777 | 48b538f1-f50a-42f0-b828-c282e6dc12b7 | false | mm_heavy_sell_pressure,mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 378.956 | 378.956 |

## 说明与红线
- 误伤嫌疑分（injurySuspectScore）仅用于排序线索，不是放行/拆门裁决；须结合核心样本、逐窗（近期优先）、sole/多臂、机制与全局 A/B 验证。
- ret300/max600 为信号反事实前瞻收益（audit 口径）；被拦信号数量大且 ret300 均值正/大涨幅样例多 => 该门/阈值可能有误伤，进入「放宽阈值 / 拆门 / 豁免分支」候选评估。
- 被多臂共同拦的信号（multiSignals）不能单独归因给某一臂；拆臂前须做 sole / primary / 多臂拆分与去掉本臂后仍被谁拦的核验。
- 近期窗口优先（w0/w1）；旧窗好不能抵消近期退化；任何候选仍必须进入 skeptic pre_ab + 全局五窗 A/B（不是只跑金狗或子集）。
