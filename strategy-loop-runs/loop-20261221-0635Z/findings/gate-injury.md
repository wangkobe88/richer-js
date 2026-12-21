# 已有 pointType 门/因子误伤审计（gate-injury-scan）

- 生成时间：2026-12-21T07:00:57.275Z
- 输入：strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w0.jsonl.gz, strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w1.jsonl.gz, strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w2.jsonl.gz, strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w3.jsonl.gz, strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w4.jsonl.gz
- 统计：records=5694，blocked=5358，arms=64，高误伤嫌疑信号=1822

## 按 pointType × 门臂（按误伤嫌疑分排序）

### high_hold_retail
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| high_hold_long_gap | 流动性·买前长断档 | 175 | 0/175 | 82 | w0:21 w1:25 w2:41 w3:56 w4:32 | 8.0518 | 0 | 49.71% | 25 | 106.515 |
| high_hold_thin_turnover | 活跃度流动性·高市值低换手空心 | 180 | 13/167 | 137 | w0:27 w1:39 w2:41 w3:27 w4:46 | 5.0991 | 0.6395 | 51.11% | 11 | 68.412 |
| high_hold_gap90 | 流动性·交易途中90秒空窗 | 481 | 25/456 | 199 | w0:67 w1:81 w2:94 w3:117 w4:122 | 2.7643 | -2.11 | 43.66% | 35 | 60.626 |
| stuffing_gate | BP77·同块等额塞单 | 163 | 1/162 | 59 | w0:32 w1:16 w2:36 w3:34 w4:45 | 1.3995 | -6.826 | 36.81% | 25 | 17.868 |
| high_hold_thin_roundtrip | 反作弊识别·原数往返微单撑线 | 129 | 14/115 | 92 | w0:23 w1:26 w2:34 w3:22 w4:24 | 1.274 | -2.01 | 44.19% | 6 | 14.47 |
| high_hold_peak_dry | 点位形态·冲高后流动性缩水 | 572 | 40/532 | 313 | w0:88 w1:114 w2:113 w3:152 w4:105 | 0.2078 | -2.4405 | 45.1% | 35 | 4.97 |
| high_hold_launch_mcap_dump | 点位形态·首笔高市值回落 | 5 | 0/5 | 2 | w2:5 | -8.672 | -6.898 | 20% | 0 | -19.391 |
| high_hold_anchor_whale_buy | 参与结构·买点前15秒单笔大额买单 | 754 | 10/744 | 521 | w0:82 w1:130 w2:136 w3:224 w4:182 | -1.6367 | -11.298 | 36.74% | 87 | -44.942 |
| high_hold_mean180_premium | 点位形态·近180秒均价升水过高 | 525 | 21/504 | 354 | w0:63 w1:97 w2:87 w3:161 w4:117 | -2.3704 | -9.64 | 35.81% | 61 | -54.313 |
| high_hold_near_peak_high_cap | 点位形态·高市值贴近峰顶 | 270 | 5/265 | 179 | w0:45 w1:46 w2:51 w3:66 w4:62 | -4.216 | -10.6005 | 34.81% | 29 | -69.276 |
| high_hold_sybil_cluster_overhang | 参与结构·Sybil 大簇持仓过重 | 229 | 15/214 | 124 | w0:24 w1:18 w2:39 w3:89 w4:59 | -5.2561 | -12.012 | 32.75% | 23 | -79.539 |
| high_hold_sell_tick_heavy | 参与结构·卖笔数占比偏高 | 860 | 13/847 | 378 | w0:91 w1:164 w2:184 w3:238 w4:183 | -3.8373 | -10.3425 | 34.88% | 72 | -112.532 |
| high_hold_ma60_deep_fall | 点位形态·买前1分钟均价深跌反抽 | 471 | 0/471 | 327 | w0:40 w1:88 w2:107 w3:144 w4:92 | -5.6112 | -16.248 | 30.15% | 45 | -121.777 |
| high_hold_act90_heavy | 点位形态·90秒成交额高位放量后降温 | 570 | 4/566 | 330 | w0:71 w1:103 w2:110 w3:171 w4:115 | -5.2908 | -17.075 | 30.53% | 69 | -126.316 |
| high_hold_net_buy_negative | 卖压出货·高点净买比转负 | 900 | 13/887 | 478 | w0:101 w1:164 w2:204 w3:260 w4:171 | -4.54 | -11.653 | 35.44% | 70 | -136.2 |
| high_hold_holder_shrink | 参与结构·峰后持币人数净减少 | 714 | 7/707 | 403 | w0:58 w1:141 w2:162 w3:219 w4:134 | -5.3189 | -11.525 | 33.75% | 54 | -142.125 |
| high_hold_60s_band | 点位形态·60秒涨幅不在缓慢抬升带 | 1480 | 45/1435 | 755 | w0:181 w1:301 w2:283 w3:431 w4:284 | -4.2285 | -12.238 | 34.46% | 147 | -162.674 |

### mm_early_confirm
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_double_giant_block | 组织性·双大捆绑块 | 194 | 3/191 | 120 | w0:19 w1:44 w2:34 w3:65 w4:32 | 15.8043 | -35.131 | 30.93% | 49 | 220.128 |
| mm_notorious_holder | famous 行为·臭名昭著钱包重仓 | 64 | 4/60 | 51 | w0:5 w1:10 w2:12 w3:21 w4:16 | 19.7222 | -39.6385 | 23.44% | 22 | 157.778 |
| mm_early_wave_crowd | 参与结构·早买首波钱包拥挤 | 169 | 12/157 | 106 | w0:27 w1:25 w2:41 w3:43 w4:33 | 10.1553 | -29.418 | 31.36% | 31 | 132.019 |
| mm_early_high_ath | 点位形态·早买点历史最高已涨过高 | 339 | 12/327 | 234 | w0:37 w1:79 w2:68 w3:90 w4:65 | 5.2268 | -35.973 | 26.84% | 91 | 96.236 |
| mm_big_buyer_dumping | 出货·大单钱包已开始出货 | 21 | 0/21 | 10 | w0:6 w1:8 w3:4 w4:3 | 19.0542 | 2.649 | 52.38% | 6 | 87.317 |
| mm_early_holders_crowded | 参与结构·早买诚实持币钱包拥挤 | 147 | 12/135 | 109 | w0:14 w1:67 w2:21 w3:26 w4:19 | 4.0136 | -38.716 | 29.25% | 53 | 48.662 |
| mm_giant_buy_block | 组织性·巨大购买块 | 26 | 0/26 | 13 | w0:4 w1:13 w2:4 w3:1 w4:4 | 9.2329 | -30.5445 | 42.31% | 4 | 47.079 |
| mm_early_block_liq_uniform | 流动性·早买各块成交额过于均匀 | 51 | 7/44 | 47 | w0:7 w1:9 w2:11 w3:14 w4:10 | 6.0783 | -26.869 | 19.61% | 11 | 43.408 |
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 34 | 0/34 | 26 | w0:2 w1:7 w2:7 w3:13 w4:5 | 7.3891 | -37.831 | 23.53% | 7 | 43.085 |
| mm_heavy_sell_pressure | 砸盘出货·买前卖压偏重 | 20 | 0/20 | 19 | w0:4 w1:7 w2:3 w3:2 w4:4 | 7.4353 | -31.405 | 40% | 6 | 33.252 |
| mm_early_never_dipped_floor | 点位形态·早买全程高溢价未回踩 | 117 | 1/116 | 83 | w0:9 w1:34 w2:28 w3:29 w4:17 | 1.0804 | -30.45 | 19.66% | 21 | 11.686 |
| mm_burst_then_dry | 点位形态·短时突拉后流动性消减 | 70 | 0/70 | 54 | w0:7 w1:18 w2:16 w3:19 w4:10 | -1.096 | -37.9125 | 30% | 12 | -9.17 |
| stuffing_gate | BP77·同块等额塞单 | 15 | 1/14 | 14 | w1:6 w2:6 w3:1 w4:2 | -2.492 | -40.037 | 33.33% | 5 | -9.651 |
| mm_uniform_buy_amount | 组织性协同·买单额度同区间（单庄分仓） | 12 | 3/9 | 11 | w1:2 w2:4 w3:2 w4:4 | -9.0649 | -30.0555 | 16.67% | 2 | -31.402 |
| mm_micro_bundle_streak | 组织性协同·连续小额多钱包捆绑块 | 4 | 0/4 | 4 | w1:2 w2:1 w3:1 | -17.4402 | -42.8905 | 25% | 2 | -34.88 |
| mm_launch_break_big_age | 点位形态·破发且首个大买入块距今过久 | 11 | 0/11 | 6 | w0:3 w1:5 w3:3 | -12.4319 | -48.381 | 27.27% | 3 | -41.232 |
| mm_no_buyer_after_first_wave | 参与结构·首时点大买入后无像样买家 | 20 | 5/15 | 16 | w0:1 w1:8 w2:6 w3:4 w4:1 | -11.0401 | -28.1285 | 15% | 3 | -49.373 |
| mm_early_low_block_net_buy | 卖压出货·早买块净买薄 | 88 | 4/84 | 74 | w0:10 w1:25 w2:13 w3:21 w4:19 | -5.6673 | -33.3115 | 23.86% | 17 | -53.164 |
| mm_first_big_buy_stale | 点位形态·首个大买入块距今过久 | 59 | 0/59 | 46 | w0:11 w1:14 w2:12 w3:13 w4:9 | -7.2675 | -37.873 | 23.73% | 9 | -55.823 |
| mm_holder_recent4_no_growth | 参与结构·最近4个有成交块持有者净不增长 | 96 | 3/93 | 86 | w0:9 w1:26 w2:22 w3:23 w4:16 | -6.4042 | -27.593 | 22.92% | 19 | -62.748 |
| mm_holder_fast_drawdown_rebound | 参与结构·持有者快速深回撤又拉回 | 8 | 2/6 | 6 | w1:4 w2:1 w3:3 | -23.3477 | -34.6855 | 12.5% | 1 | -66.037 |
| mm_first_big_buy_blocks | 活跃度·首个大买入块后有交易块数不足 | 126 | 24/102 | 122 | w0:8 w1:32 w2:35 w3:28 w4:23 | -6.6552 | -34.093 | 20.63% | 34 | -74.704 |
| mm_holder_stall | 参与结构·持有人增长停滞 | 72 | 3/69 | 71 | w0:6 w1:13 w2:19 w3:26 w4:8 | -9.2019 | -28.0565 | 19.44% | 14 | -78.081 |
| mm_early_first_block_pump | 点位形态·早买首块脉冲追高 | 139 | 2/137 | 100 | w0:16 w1:38 w2:26 w3:40 w4:19 | -7.8811 | -31.418 | 20.86% | 25 | -92.917 |
| mm_fast_block_pull | 点位形态·区块角度拉盘过快 | 45 | 3/42 | 40 | w0:4 w1:21 w2:6 w3:7 w4:7 | -14.6796 | -41.272 | 15.56% | 13 | -98.474 |
| mm_early_low_exact_sell | 参与结构·早买前原数卖回占比过低 | 161 | 17/144 | 137 | w0:16 w1:43 w2:32 w3:41 w4:29 | -9.1718 | -36.529 | 21.74% | 34 | -116.377 |
| mm_early_post_peak_liq_high | 点位形态·早买无主导启动峰 | 96 | 10/86 | 89 | w0:5 w1:22 w2:22 w3:23 w4:24 | -12.7072 | -38.5625 | 17.71% | 21 | -124.505 |
| mm_early_weak_momentum | 点位形态·早买出生后无跟涨 | 71 | 3/68 | 64 | w0:4 w1:21 w2:17 w3:18 w4:11 | -16.6457 | -25.244 | 12.68% | 7 | -140.259 |
| mm_post_peak_dry | 点位形态·峰后流动性枯竭 | 182 | 13/169 | 154 | w0:26 w1:33 w2:43 w3:46 w4:34 | -12.1618 | -34.715 | 24.73% | 29 | -164.072 |
| mm_thin_main_blocks | 组织性·前期主买波次超小额多钱包捆绑 | 21 | 2/19 | 17 | w0:2 w1:15 w2:1 w3:2 w4:1 | -42.4219 | -49.532 | 9.52% | 7 | -194.402 |
| mm_early_real_holders_thin | 参与结构·早买真实持币者过少 | 133 | 9/124 | 125 | w0:7 w1:23 w2:28 w3:44 w4:31 | -19.1264 | -32.422 | 12.03% | 21 | -220.576 |

### market_maker_regular_pit
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_burst_then_dry | 点位形态·短时突拉后流动性消减 | 223 | 0/223 | 136 | w0:28 w1:36 w2:58 w3:77 w4:24 | 6.6216 | -35.224 | 31.39% | 53 | 98.882 |
| mm_giant_buy_block | 组织性·巨大购买块 | 57 | 0/57 | 28 | w0:10 w1:11 w2:16 w3:17 w4:3 | 12.3321 | -36.752 | 28.07% | 18 | 93.105 |
| mm_fast_block_pull | 点位形态·区块角度拉盘过快 | 315 | 7/308 | 272 | w0:29 w1:71 w2:79 w3:80 w4:56 | 4.125 | -39.306 | 29.52% | 97 | 73.211 |
| mm_big_block_buy | 点位形态·单块大买单拉盘 | 906 | 0/906 | 372 | w0:91 w1:160 w2:199 w3:312 w4:144 | 2.0998 | -40.422 | 27.15% | 229 | 63.204 |
| mm_micro_bundle_streak | 组织性协同·连续小额多钱包捆绑块 | 21 | 0/21 | 9 | w1:4 w2:8 w3:9 | 10.6283 | 29.172 | 57.14% | 12 | 48.705 |
| mm_notorious_holder | famous 行为·臭名昭著钱包重仓 | 255 | 0/255 | 125 | w0:24 w1:54 w2:39 w3:80 w4:58 | 1.8238 | -43.74 | 27.06% | 64 | 29.124 |
| mm_double_giant_block | 组织性·双大捆绑块 | 632 | 0/632 | 265 | w0:50 w1:116 w2:150 w3:231 w4:85 | 1.1252 | -41.1945 | 25.95% | 153 | 28.287 |
| mm_first_block_pump_fade | 点位形态·首块急拉后买盘衰减 | 154 | 2/152 | 109 | w0:19 w1:21 w2:19 w3:64 w4:31 | 0.7463 | -35.883 | 24.68% | 33 | 9.261 |
| mm_big_buyer_dumping | 出货·大单钱包已开始出货 | 33 | 0/33 | 21 | w0:5 w1:7 w2:4 w3:15 w4:2 | -1.6958 | -42.687 | 27.27% | 7 | -9.742 |
| stuffing_gate | BP77·同块等额塞单 | 61 | 1/60 | 31 | w0:1 w1:14 w2:22 w3:13 w4:11 | -2.3556 | -36.305 | 27.87% | 13 | -18.398 |
| mm_reg_effective_buyers_thin | 参与结构·有效独立买家过少 | 188 | 12/176 | 161 | w0:16 w1:31 w2:41 w3:62 w4:38 | -1.3873 | -37.775 | 22.34% | 42 | -19.022 |
| mm_heavy_sell_pressure | 砸盘出货·买前卖压偏重 | 138 | 0/138 | 113 | w0:11 w1:33 w2:27 w3:55 w4:12 | -1.7652 | -40.2065 | 26.81% | 30 | -20.736 |
| mm_tail_quiet | 活跃度流动性·买点前尾窗买盘空白 | 24 | 0/24 | 24 | w0:1 w1:6 w2:12 w3:3 w4:2 | -5.9755 | -15.149 | 37.5% | 5 | -29.274 |
| mm_machine_net_buy_heavy | 组织性协同·买前机器净买过重 | 663 | 5/658 | 381 | w0:41 w1:78 w2:165 w3:256 w4:123 | -1.7326 | -39.37 | 24.89% | 153 | -44.612 |
| mm_reg_post_gap_buy_thin | 点位形态·上涨腿断档后买盘薄 | 369 | 3/366 | 320 | w0:29 w1:69 w2:78 w3:128 w4:65 | -3.5543 | -40.08 | 24.66% | 87 | -68.276 |
| mm_thin_main_blocks | 组织性·前期主买波次超小额多钱包捆绑 | 44 | 0/44 | 23 | w1:24 w2:10 w3:4 w4:6 | -20.336 | -52.05 | 15.91% | 12 | -134.894 |
| mm_uniform_buy_amount | 组织性协同·买单额度同区间（单庄分仓） | 16 | 0/16 | 14 | w0:2 w1:4 w2:2 w3:6 w4:2 | -39.2034 | -41.836 | 6.25% | 2 | -156.814 |
| mm_holder_stall | 参与结构·持有人增长停滞 | 212 | 0/212 | 188 | w0:18 w1:42 w2:42 w3:75 w4:35 | -11.537 | -42.0735 | 20.75% | 39 | -167.981 |
| mm_multi_wallet_bundle | 参与结构·小额多钱包捆绑买盘占比过高 | 337 | 8/329 | 190 | w0:29 w1:99 w2:77 w3:91 w4:41 | -9.8453 | -41.805 | 24.93% | 96 | -180.736 |
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 119 | 0/119 | 65 | w0:15 w1:23 w2:32 w3:36 w4:13 | -17.2161 | -46.168 | 26.05% | 23 | -187.805 |
| mm_low_block_liquidity | 活跃度流动性·单块成交额过小弱庄 | 290 | 1/289 | 173 | w0:32 w1:62 w2:61 w3:98 w4:37 | -12.2268 | -39.905 | 22.76% | 53 | -208.215 |
| mm_exact_roundtrip | 反作弊识别·原数买回原数卖回 | 192 | 1/191 | 116 | w0:15 w1:52 w2:39 w3:59 w4:27 | -15.993 | -39.9935 | 19.27% | 36 | -221.606 |
| mm_pulse_leg | 点位形态·上涨腿一跳成形 | 604 | 8/596 | 458 | w0:62 w1:104 w2:136 w3:195 w4:107 | -9.4838 | -38.142 | 22.85% | 135 | -233.078 |
| mm_reg_act15s_overheated | 点位形态·临近买点成交过热 | 1761 | 21/1740 | 787 | w0:173 w1:335 w2:367 w3:573 w4:313 | -6.4666 | -41.726 | 23.4% | 399 | -271.366 |
| mm_holder_recent4_weak | 参与结构·最近4块持有者上涨步数不足 | 906 | 3/903 | 628 | w0:92 w1:167 w2:176 w3:313 w4:158 | -10.8267 | -42.6685 | 21.08% | 186 | -325.882 |
| mm_reg_blk_net_buy_weak | 卖压出货·最近9秒净买不占优 | 1319 | 5/1314 | 718 | w0:141 w1:245 w2:280 w3:436 w4:217 | -10.7709 | -41.902 | 21.91% | 282 | -391.178 |

### market_maker_late_pit
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 1 | 0/1 | 1 | w0:1 | 29.266 | 29.266 | 100% | 0 | 29.266 |
| mm_recent_block_rise | 点位形态·近期单块急拉 | 8 | 4/4 | 8 | w0:2 w1:2 w2:1 w3:2 w4:1 | 3.9694 | -22.679 | 37.5% | 2 | 11.227 |
| mm_micro_bundle_streak | 组织性协同·连续小额多钱包捆绑块 | 3 | 1/2 | 3 | w0:1 w2:2 | -11.725 | -46.977 | 33.33% | 0 | -20.308 |
| stuffing_gate | BP77·同块等额塞单 | 8 | 2/6 | 8 | w0:5 w2:1 w4:2 | -9.5026 | -38.744 | 37.5% | 0 | -26.877 |
| mm_exact_roundtrip | 反作弊识别·原数买回原数卖回 | 8 | 3/5 | 8 | w0:2 w1:2 w2:1 w3:2 w4:1 | -15.2614 | -26.59 | 25% | 0 | -43.166 |
| mm_late_weak_rebound_pit | 点位形态·坑底弱反弹（承接未确认） | 26 | 12/14 | 24 | w0:3 w1:6 w2:5 w3:7 w4:5 | -9.7252 | -22.349 | 34.62% | 6 | -49.589 |
| mm_top2_bundle_hold_low | 参与结构·前两大捆绑簇持仓过低 | 31 | 12/19 | 29 | w0:4 w1:7 w2:7 w3:7 w4:6 | -21.9679 | -45.719 | 19.35% | 5 | -122.312 |

### high_momentum_cool_turnover
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_early_low_exact_sell | 参与结构·早买前原数卖回占比过低 | 20 | 11/9 | 19 | w0:1 w1:5 w2:4 w3:4 w4:6 | 68.0754 | 1.0515 | 50% | 11 | 304.442 |
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 2 | 0/2 | 2 | w2:1 w4:1 | 80.6605 | 80.6605 | 50% | 1 | 114.071 |
| stuffing_gate | BP77·同块等额塞单 | 3 | 1/2 | 3 | w2:2 w4:1 | 49.4983 | -35.887 | 33.33% | 1 | 85.734 |
| dev_unwound | 参与结构·dev 自买未清仓 | 16 | 6/10 | 15 | w0:1 w1:2 w2:4 w3:3 w4:6 | 19.569 | -58.382 | 25% | 5 | 78.276 |
| mm_exact_roundtrip | 反作弊识别·原数买回原数卖回 | 10 | 7/3 | 9 | w1:3 w3:5 w4:2 | 23.4393 | -56.411 | 30% | 3 | 74.122 |
| mm_big_buyer_dumping | 出货·大单钱包已开始出货 | 2 | 0/2 | 2 | w1:1 w3:1 | -39.206 | -39.206 | 0% | 0 | -55.446 |
| mm_holder_recent4_no_growth | 参与结构·最近4个有成交块持有者净不增长 | 2 | 0/2 | 2 | w1:1 w3:1 | -72.777 | -72.777 | 0% | 0 | -102.922 |
| mm_giant_buy_block | 组织性·巨大购买块 | 6 | 0/6 | 6 | w1:2 w2:1 w3:3 | -48.9613 | -66.9685 | 0% | 0 | -119.93 |

### mm_early_organic_momentum
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_exact_roundtrip | 反作弊识别·原数买回原数卖回 | 6 | 6/0 | 4 | w1:4 w3:1 w4:1 | 50.592 | -32.0875 | 33.33% | 2 | 123.925 |
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | 4 | 4/0 | 4 | w1:4 | 30.471 | -35.387 | 25% | 2 | 60.942 |
| mm_big_buyer_dumping | 出货·大单钱包已开始出货 | 1 | 0/1 | 1 | w1:1 | 6.862 | 6.862 | 100% | 0 | 6.862 |
| mm_holder_stall | 参与结构·持有人增长停滞 | 2 | 0/2 | 2 | w1:1 w4:1 | -53.3975 | -53.3975 | 0% | 0 | -75.515 |
| mm_holder_recent4_no_growth | 参与结构·最近4个有成交块持有者净不增长 | 2 | 0/2 | 2 | w1:1 w4:1 | -53.3975 | -53.3975 | 0% | 0 | -75.515 |
| mm_thin_main_blocks | 组织性·前期主买波次超小额多钱包捆绑 | 2 | 2/0 | 2 | w1:2 | -53.9125 | -53.9125 | 0% | 0 | -76.244 |
| mm_heavy_sell_pressure | 砸盘出货·买前卖压偏重 | 2 | 0/2 | 1 | w1:2 | -69.1585 | -69.1585 | 0% | 0 | -97.805 |
| mm_giant_buy_block | 组织性·巨大购买块 | 7 | 4/3 | 4 | w1:5 w2:2 | -44.1823 | -65.156 | 28.57% | 1 | -116.895 |

### market_maker_rhythm_pit
| 门臂 | 标签 | 被拦信号 | sole/multi | 唯一票 | 逐窗 | ret300均值 | ret300中位 | 正收益占比 | max600≥100 | 误伤嫌疑分 |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| mm_thin_main_blocks | 组织性·前期主买波次超小额多钱包捆绑 | 1 | 1/0 | 1 | w2:1 | -69.968 | -69.968 | 0% | 0 | -69.968 |

## 高误伤嫌疑信号样例（ret300 正 / max600≥100）
| 窗口 | pointType | 票 | 信号 | sole | 拦截臂 | ret300 | max600 |
|---|---|---|---|---|---|---:|---:|
| w4 | market_maker_regular_pit | 暖橘猫 0x4cf7ef4460ac251ec40cbe8ff5317c9221a07777 | 1563f345-6252-48fd-9c9a-8c43262dd550 | false | mm_machine_net_buy_heavy,mm_reg_effective_buyers_thin | 688.51 | 688.51 |
| w4 | mm_early_confirm | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | f6aa5f0f-f14c-4a7b-988a-697ad6a02348 | true | mm_early_high_ath | 646.045 | 646.045 |
| w4 | market_maker_regular_pit | 暖橘猫 0x4cf7ef4460ac251ec40cbe8ff5317c9221a07777 | e495682f-90f9-48c4-b941-23baa97089bc | false | mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 625.059 | 625.059 |
| w3 | market_maker_regular_pit | SOLAR 0xfa278efd9214abe6e93e9be73d230842adc37777 | 70a049d3-7829-4729-ace4-0faf3875479b | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 614.767 | 614.767 |
| w4 | mm_early_confirm | 贪吃猫 0x3c9216145cda86e362ac12b7029a93fbe7b47777 | e80e5098-9847-4b74-a0e4-3cb858d6554f | false | mm_first_big_buy_blocks,mm_early_wave_crowd | 610.717 | 610.717 |
| w4 | market_maker_regular_pit | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | fa661e86-237a-4a4c-a7c2-6ac52a8f9803 | false | mm_big_block_buy,mm_reg_act15s_overheated | 599.637 | 599.637 |
| w3 | market_maker_regular_pit | 羊羔子 0x6c7094720bd9cfff495071e8e105e7a6b9117777 | a95f4246-f587-4395-b85f-f1b928024b24 | false | mm_fast_block_pull,mm_multi_wallet_bundle,mm_holder_recent4_weak | 559.83 | 559.83 |
| w4 | market_maker_regular_pit | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | b141182e-7db8-4970-9556-e548e31043ab | false | mm_double_giant_block,mm_big_block_buy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 559.679 | 559.679 |
| w1 | mm_early_confirm | 嗅嗅 0x7221bc8bd0230c1c021e372320bc98f62ab57777 | 993eeb07-5765-4c86-b89c-53e8c48656a0 | false | mm_notorious_holder,mm_early_high_ath,mm_early_low_exact_sell,mm_dev_partial_sell,mm_first_big_buy_blocks,mm_early_never_dipped_floor | 555.647 | 555.647 |
| w3 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | aa1d8819-6e45-409f-8f22-5a4646995846 | false | mm_double_giant_block,mm_early_wave_crowd,mm_early_low_block_net_buy | 553.663 | 553.663 |
| w4 | market_maker_regular_pit | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | a50bf20b-cb44-4ea2-ac24-db63fc21f1b3 | false | mm_big_block_buy,mm_reg_act15s_overheated | 549.85 | 549.85 |
| w1 | mm_early_confirm | SPACE SHEEP 0x4f1e81a9d5b9212ebb8542657bff153592f77777 | afbc9903-6af7-47cc-9d83-4790d1e2b98a | false | mm_early_low_exact_sell,mm_early_holders_crowded | 542.065 | 542.065 |
| w4 | mm_early_confirm | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | 0637f6fa-6c42-41f7-8ade-7d3e7c9ff781 | false | mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd | 536.803 | 536.803 |
| w2 | market_maker_regular_pit | 比比安慕希 0xc3963d544e6a948d16e1efa7808650f787887777 | 6d4ea401-49ef-438d-8623-d0d6d48abf08 | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_low_block_liquidity,mm_reg_act15s_overheated | 526.981 | 526.981 |
| w2 | mm_early_confirm | K线人生 0xc8a5de34db05b19d9e5eb92b7bffd70a22dd7777 | 0382295e-d426-4f64-b92f-70795c2227c4 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath | 523.272 | 523.272 |
| w1 | mm_early_confirm | BOME 0x396f7fbe81815b88f9e469d011dfe5bfd7b47777 | 44516f58-076c-4128-831d-a8cb4f92c745 | false | mm_fast_block_pull,mm_early_high_ath,mm_early_holders_crowded | 520.238 | 520.238 |
| w3 | market_maker_regular_pit | 碰面 0x0e3522f9ad1b92c9eca26935ccf141dfdef57777 | 841afb56-2261-4b21-823a-e02ace8fde3d | false | mm_notorious_holder,mm_big_block_buy,mm_first_block_pump_fade,mm_low_block_liquidity,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 517.925 | 517.925 |
| w3 | market_maker_regular_pit | 碰面 0x0e3522f9ad1b92c9eca26935ccf141dfdef57777 | 9e44a749-db17-4546-bfbb-9cfa430baf69 | false | mm_notorious_holder,mm_big_block_buy,mm_first_block_pump_fade,mm_low_block_liquidity,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_effective_buyers_thin | 514.264 | 514.264 |
| w4 | market_maker_regular_pit | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | 284dea86-828a-4bc0-8290-b08af634bcad | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 507.293 | 507.293 |
| w2 | mm_early_confirm | K线人生 0x11a97563bd9fdd8637fd00730796bc8fbc8b7777 | ca5b8e2d-0a3a-45d2-9457-0adc0c9a1ad7 | false | mm_double_giant_block,mm_burst_then_dry,mm_early_high_ath,mm_dev_partial_sell,mm_post_peak_dry | 506.417 | 506.417 |
| w4 | market_maker_regular_pit | Пампух 0x32e7ef8608b51db0acd08959543a7521839f7777 | ecd6344d-89b1-48e7-a4d3-dfab8a2398df | false | mm_heavy_sell_pressure,mm_double_giant_block,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 506.165 | 506.165 |
| w3 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | 2c4d7765-371f-4fe8-9d81-6622b2a4b62a | false | mm_double_giant_block,mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_wave_crowd,mm_early_first_block_pump,mm_early_never_dipped_floor | 496.535 | 496.535 |
| w3 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | 072e9188-71c8-407e-8e25-e3635d842fdf | false | mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd,mm_early_first_block_pump,mm_early_never_dipped_floor,mm_early_post_peak_liq_high,mm_early_block_liq_uniform | 486.725 | 486.725 |
| w3 | mm_early_confirm | DUI 0xeef72b445fccc437d5125bd35c0856c2575c7777 | ccb9f095-8787-4886-9c35-39f5564a66cd | false | mm_double_giant_block,mm_early_wave_crowd | 469.741 | 469.741 |
| w3 | high_hold_retail | 夯 0xecc4de4955430cd5239e25c48d617af9199e7777 | 4ee4126f-0e3f-494e-bdac-578abbcc6394 | true | high_hold_peak_dry | 460.072 | 460.072 |
| w1 | market_maker_regular_pit | ZERODAY 0xaf6c607cc11588837f56a43a39ffc7bdec9b7777 | efe1ae6b-5101-4873-8c18-84af78ee4d2a | false | mm_multi_wallet_bundle,mm_reg_act15s_overheated | 457.552 | 457.552 |
| w1 | market_maker_regular_pit | 建 0x937f51b3761b85176f4317157d7b5111a3207777 | 5be8ee40-877f-4c0d-9998-a290a55f2982 | false | mm_notorious_holder,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 447.529 | 447.529 |
| w3 | market_maker_regular_pit | SOLAR 0xfa278efd9214abe6e93e9be73d230842adc37777 | 69d283b9-c65e-4ccb-8adc-b8bbbbd430b9 | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_act15s_overheated | 443.153 | 443.153 |
| w4 | mm_early_confirm | 中式英语 0x4bb4522fa0881d36d15ebe28e6de8477562d7777 | 00bf9e69-5941-4b84-b690-24c282a2fa6e | false | mm_early_high_ath,mm_first_big_buy_stale,mm_early_holders_crowded | 439.427 | 439.427 |
| w4 | market_maker_regular_pit | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | 5c3a3099-8536-4c9c-ae7d-722991e3ce06 | false | mm_notorious_holder,mm_double_giant_block,mm_fast_block_pull,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 438.292 | 438.292 |
| w3 | market_maker_regular_pit | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | ce4faec5-97d1-4ebc-afb4-3903bb5a586b | false | mm_double_giant_block,mm_pulse_leg,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 429.369 | 429.369 |
| w2 | market_maker_regular_pit | 人生曲线 0xcec2f0df970cbd6103e57942fea11d57b3d47777 | e55ac65e-70ca-49f3-bb07-e3db90bd944b | false | mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_effective_buyers_thin | 426.557 | 426.557 |
| w2 | market_maker_regular_pit | 比比安慕希 0xc3963d544e6a948d16e1efa7808650f787887777 | 2dbd9080-105f-44bd-98bf-aa736a84cf6a | false | mm_double_giant_block,mm_fast_block_pull,mm_burst_then_dry,mm_big_block_buy,mm_low_block_liquidity,mm_machine_net_buy_heavy,mm_reg_act15s_overheated | 422.475 | 422.475 |
| w4 | mm_early_confirm | Пампух 0x32e7ef8608b51db0acd08959543a7521839f7777 | dfd5fb58-e853-431d-8fb1-407e0ceb7330 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_early_low_exact_sell | 420.781 | 420.781 |
| w2 | market_maker_regular_pit | K线人生 0x11a97563bd9fdd8637fd00730796bc8fbc8b7777 | 12fd75e9-aed5-4835-97e3-38f38eedaa9d | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 420.038 | 420.038 |
| w2 | mm_early_confirm | 羴 0x4270d2c3fb26e79881b7563f58201f01f7ae7777 | 02db2634-503a-427c-a8a7-91a1d0725b00 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_first_big_buy_blocks,mm_early_holders_crowded | 419.654 | 419.654 |
| w4 | market_maker_regular_pit | Пампух 0x32e7ef8608b51db0acd08959543a7521839f7777 | 7752eed5-6de1-4ecf-b96f-a9aaf484aa4b | false | mm_notorious_holder,mm_double_giant_block,mm_big_block_buy,mm_reg_act15s_overheated | 418.893 | 418.893 |
| w2 | market_maker_regular_pit | 人生曲线 0xcec2f0df970cbd6103e57942fea11d57b3d47777 | 2c3d722d-ca23-43be-9f38-c1dd9f862cb6 | false | mm_heavy_sell_pressure,mm_giant_buy_block,mm_double_giant_block,mm_holder_stall,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 414.807 | 414.807 |
| w1 | mm_early_confirm | 美绵绵祥绵绵善绵绵 0xbd3ae345835ed2e668373bcddac595c9511b7777 | 4cea8cb7-2105-4bb4-8327-cb343bcb48ea | false | mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_early_high_ath,mm_early_never_dipped_floor | 408.37 | 408.37 |
| w3 | high_hold_retail | 我们 0x2a80053e85f6ab91a86fabb67e183044a4cd7777 | 943b63c0-d62d-4875-9cda-0966ed747708 | true | high_hold_act90_heavy | 404.622 | 404.622 |
| w3 | market_maker_regular_pit | 羊羔子 0x6c7094720bd9cfff495071e8e105e7a6b9117777 | af45c832-bc05-422a-bb71-8d8e96e6de0f | false | mm_fast_block_pull,mm_pulse_leg,mm_multi_wallet_bundle,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_act15s_overheated,stuffing_gate | 404.255 | 404.255 |
| w2 | market_maker_regular_pit | K线人生 0x11a97563bd9fdd8637fd00730796bc8fbc8b7777 | 1673fdce-e6a3-4ad1-8082-ab9214504025 | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 402.763 | 402.763 |
| w1 | market_maker_regular_pit | 嗅嗅 0x7221bc8bd0230c1c021e372320bc98f62ab57777 | c4de3ff5-e490-4171-9684-f8ee82183ed8 | false | mm_notorious_holder,mm_double_giant_block,mm_pulse_leg,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_act15s_overheated | 401.036 | 401.036 |
| w3 | market_maker_regular_pit | SOLAR 0xfa278efd9214abe6e93e9be73d230842adc37777 | 43c376de-bd77-463e-ad60-a221c854b9e7 | false | mm_double_giant_block,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 400.917 | 400.917 |
| w2 | market_maker_regular_pit | 人生曲线 0xcec2f0df970cbd6103e57942fea11d57b3d47777 | a11eee14-0700-4157-b333-c44dfb4bb9ef | false | mm_pulse_leg,mm_machine_net_buy_heavy,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin,mm_reg_effective_buyers_thin | 394.057 | 394.057 |
| w3 | market_maker_regular_pit | Soyjak 0xc84ba00dc95a842c57fdfec4ed94df3a4f637777 | ff823da2-9c57-4a34-a6ef-1abd7be79c59 | false | mm_double_giant_block,mm_fast_block_pull,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 393.822 | 393.822 |
| w1 | market_maker_regular_pit | 建 0x937f51b3761b85176f4317157d7b5111a3207777 | f798753b-df1e-4474-b8b6-8a3c477dbf50 | false | mm_notorious_holder,mm_pulse_leg,mm_reg_act15s_overheated | 391.469 | 391.469 |
| w1 | market_maker_regular_pit | Capybara 0x77e59957efa4509639726bc7c4865994fbc57777 | 2230d10b-2940-4b2c-b629-05f8fd6ba8c5 | false | mm_fast_block_pull,mm_pulse_leg,mm_big_block_buy,mm_first_block_pump_fade,mm_reg_act15s_overheated | 382.061 | 382.061 |
| w3 | market_maker_regular_pit | 碰面 0x0e3522f9ad1b92c9eca26935ccf141dfdef57777 | 6b695ed3-c668-44df-9ac0-7f1fd6fbfe07 | false | mm_notorious_holder,mm_big_block_buy,mm_low_block_liquidity | 379.727 | 379.727 |
| w3 | market_maker_regular_pit | Hooke 0x1585cffb0cea0da0a25448c455795b9913587777 | 39744849-f03c-4a4c-aefb-f55b1f8f03c9 | false | mm_pulse_leg,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 376.671 | 376.671 |

## 说明与红线
- 误伤嫌疑分（injurySuspectScore）仅用于排序线索，不是放行/拆门裁决；须结合核心样本、逐窗（近期优先）、sole/多臂、机制与全局 A/B 验证。
- ret300/max600 为信号反事实前瞻收益（audit 口径）；被拦信号数量大且 ret300 均值正/大涨幅样例多 => 该门/阈值可能有误伤，进入「放宽阈值 / 拆门 / 豁免分支」候选评估。
- 被多臂共同拦的信号（multiSignals）不能单独归因给某一臂；拆臂前须做 sole / primary / 多臂拆分与去掉本臂后仍被谁拦的核验。
- 近期窗口优先（w0/w1）；旧窗好不能抵消近期退化；任何候选仍必须进入 skeptic pre_ab + 全局五窗 A/B（不是只跑金狗或子集）。
