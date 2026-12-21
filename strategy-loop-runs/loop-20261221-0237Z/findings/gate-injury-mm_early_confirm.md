# 已有 pointType 门/因子误伤审计（gate-injury-scan）

- 生成时间：2026-12-21T02:52:35.759Z
- 输入：strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w0.jsonl.gz, strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w1.jsonl.gz, strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w2.jsonl.gz, strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w3.jsonl.gz, strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w4.jsonl.gz
- 统计：records=873，blocked=784，arms=30，高误伤嫌疑信号=228

## 按 pointType × 门臂（按误伤嫌疑分排序）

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

## 高误伤嫌疑信号样例（ret300 正 / max600≥100）
| 窗口 | pointType | 票 | 信号 | sole | 拦截臂 | ret300 | max600 |
|---|---|---|---|---|---|---:|---:|
| w4 | mm_early_confirm | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | b276b456-57df-47ab-bce5-8393b5054386 | true | mm_early_high_ath | 646.045 | 646.045 |
| w4 | mm_early_confirm | 贪吃猫 0x3c9216145cda86e362ac12b7029a93fbe7b47777 | 93197db6-b697-4148-93cc-3ed338eb4564 | false | mm_first_big_buy_blocks,mm_early_wave_crowd | 610.717 | 610.717 |
| w1 | mm_early_confirm | 嗅嗅 0x7221bc8bd0230c1c021e372320bc98f62ab57777 | 59a04c4c-2861-4843-995a-84e747b59589 | false | mm_notorious_holder,mm_early_high_ath,mm_early_low_exact_sell,mm_dev_partial_sell,mm_first_big_buy_blocks,mm_early_never_dipped_floor | 555.647 | 555.647 |
| w2 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | cd2aef99-308a-47cd-af50-9128960af866 | false | mm_double_giant_block,mm_early_wave_crowd,mm_early_low_block_net_buy | 553.663 | 553.663 |
| w1 | mm_early_confirm | SPACE SHEEP 0x4f1e81a9d5b9212ebb8542657bff153592f77777 | 035e0011-4631-4a27-b100-54d831fe9170 | false | mm_early_low_exact_sell,mm_early_holders_crowded | 542.065 | 542.065 |
| w3 | mm_early_confirm | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | cf48ba2b-f8ba-4e75-a8bd-11a5be610fe2 | false | mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd | 536.803 | 536.803 |
| w2 | mm_early_confirm | K线人生 0xc8a5de34db05b19d9e5eb92b7bffd70a22dd7777 | 2be5ca88-60ba-416d-8a37-e445e58eae8b | false | mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_early_high_ath | 523.272 | 523.272 |
| w1 | mm_early_confirm | BOME 0x396f7fbe81815b88f9e469d011dfe5bfd7b47777 | bd714e50-0c90-480a-bb07-d82c37ac24ae | false | mm_fast_block_pull,mm_early_high_ath,mm_early_holders_crowded | 520.238 | 520.238 |
| w2 | mm_early_confirm | K线人生 0x11a97563bd9fdd8637fd00730796bc8fbc8b7777 | 86620e3a-25b6-4e25-b746-2ca502cdb880 | false | mm_double_giant_block,mm_burst_then_dry,mm_early_high_ath,mm_dev_partial_sell,mm_post_peak_dry | 506.417 | 506.417 |
| w2 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | d8002819-4443-4b7e-be95-28170382cfef | false | mm_double_giant_block,mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_wave_crowd,mm_early_first_block_pump,mm_early_never_dipped_floor | 496.535 | 496.535 |
| w2 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | 4fba937b-ab3c-45b2-9cb9-efe943579d01 | false | mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd,mm_early_first_block_pump,mm_early_never_dipped_floor,mm_early_post_peak_liq_high | 486.725 | 486.725 |
| w3 | mm_early_confirm | DUI 0xeef72b445fccc437d5125bd35c0856c2575c7777 | 2cd36ddf-0fe6-4354-91dc-8f9e71d7be43 | false | mm_double_giant_block,mm_early_wave_crowd | 469.741 | 469.741 |
| w4 | mm_early_confirm | 中式英语 0x4bb4522fa0881d36d15ebe28e6de8477562d7777 | d6dc178f-2484-4c17-b27f-de3b5a68faae | false | mm_early_high_ath,mm_first_big_buy_stale,mm_early_holders_crowded | 439.427 | 439.427 |
| w4 | mm_early_confirm | Пампух 0x32e7ef8608b51db0acd08959543a7521839f7777 | 84fdb05c-e79b-4378-a439-71fbb77ca713 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_early_low_exact_sell | 420.781 | 420.781 |
| w2 | mm_early_confirm | 羴 0x4270d2c3fb26e79881b7563f58201f01f7ae7777 | a790ca1c-18eb-4ec2-9795-d1574ccd8fb4 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_first_big_buy_blocks,mm_early_holders_crowded | 419.654 | 419.654 |
| w1 | mm_early_confirm | 美绵绵祥绵绵善绵绵 0xbd3ae345835ed2e668373bcddac595c9511b7777 | 1408dbee-c4c0-4cfe-929d-f6fc204579ab | false | mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_early_high_ath,mm_early_never_dipped_floor | 408.37 | 408.37 |
| w2 | mm_early_confirm | GALAXYCOIN 0xcc6b22123b68509f003efb003e078cdbb3f47777 | 4a5d9227-e991-4010-9d04-715343957503 | false | mm_early_high_ath,mm_early_real_holders_thin,mm_early_first_block_pump,mm_early_never_dipped_floor,mm_early_post_peak_liq_high | 351.007 | 379.157 |
| w3 | mm_early_confirm | 牛回 0xb8683085bd7b5f7c34c082379acb72a65a5f7777 | 987a3151-6a36-4156-8218-4e924a66054d | false | mm_double_giant_block,mm_early_high_ath | 336.407 | 336.407 |
| w0 | mm_early_confirm | BURN 0x0fff9688d6423568b71a0d21a02638de79e17777 | 4a317b9f-b74d-444e-a458-32e148756f8e | false | mm_heavy_sell_pressure,mm_giant_buy_block,mm_double_giant_block,mm_big_buyer_dumping,mm_burst_then_dry,mm_holder_stall,mm_early_high_ath,mm_post_peak_dry,mm_first_big_buy_stale,mm_holder_recent4_no_growth,mm_early_wave_crowd,mm_early_low_block_net_buy,mm_early_holders_crowded | 308.731 | 308.731 |
| w2 | mm_early_confirm | GOAT 0x6bbcaf6df66bf3d2103006f9cc97532b837e7777 | c11c963a-12bd-4980-a2e3-572f63910d8f | false | mm_double_giant_block,mm_burst_then_dry,mm_early_high_ath,mm_post_peak_dry,mm_early_holders_crowded,stuffing_gate | 304.553 | 304.553 |
| w3 | mm_early_confirm | BAM 0xfa45245b9c282b9bca96bfb605478d9f6c637777 | e60e1cb6-1828-4269-8db7-34777558381a | false | mm_double_giant_block,mm_fast_block_pull,mm_early_high_ath,mm_early_wave_crowd,mm_early_holders_crowded | 289.201 | 289.201 |
| w4 | mm_early_confirm | 狮子 0x1e121a0c5c5e7c61185911203225566dfc317777 | c8ad641e-9f29-44f3-bf9b-0e64351b1ab9 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_early_low_exact_sell,mm_early_real_holders_thin,mm_early_post_peak_liq_high | 274.547 | 274.547 |
| w3 | mm_early_confirm | 翔 0x570759414e78b49ae860702e7801d28036b07777 | 22095ab9-fba1-4e4d-924b-3e3e209d6937 | true | mm_holder_stall | 262.481 | 466.717 |
| w3 | mm_early_confirm | BAM 0xfa45245b9c282b9bca96bfb605478d9f6c637777 | e97c6c13-7b77-4667-b46a-08bc52eb421f | false | mm_double_giant_block,mm_early_high_ath,mm_early_low_exact_sell,mm_early_wave_crowd,mm_early_holders_crowded | 228.84 | 228.84 |
| w2 | mm_early_confirm | CARDS 0x03a5df0cec593787cbf55b7bb47b1603060d7777 | 5e2db9b0-9f0f-433b-8383-78d630eed01e | false | mm_early_high_ath,mm_first_big_buy_blocks | 224.06 | 351.024 |
| w4 | mm_early_confirm | 羴 0xcef46165ab42adeb9c47fb13aa00f93158447777 | d7e08c87-4f60-428f-ad3d-521eb4b95e99 | false | mm_early_high_ath,mm_early_post_peak_liq_high | 201.641 | 244.841 |
| w2 | mm_early_confirm | 祥祥美美善善 0x7bb9ade749fa6de6adb6e9c6817d021c2cd67777 | db9f0285-facb-4603-aae8-b2e32f919948 | false | mm_double_giant_block,mm_burst_then_dry,mm_early_high_ath,mm_post_peak_dry,mm_early_wave_crowd,mm_early_holders_crowded | 183.888 | 253.785 |
| w4 | mm_early_confirm | UNLOST 0x4abb04c884db5c567046b8111ce0c291f8567777 | 4a10758b-48ad-4f5e-99e9-d90feb1fc379 | true | mm_post_peak_dry | 182.144 | 387.439 |
| w3 | mm_early_confirm | Desk 0x7334cd1f7cac5d486c9fcad491b3fa183dca7777 | 768e48f5-d778-46cb-8f07-66219b379786 | false | mm_early_low_exact_sell,mm_first_big_buy_stale | 166.199 | 278.523 |
| w3 | mm_early_confirm | ¥1 0x6960a4cdcdd9359adddcc804e901dd272e0c7777 | 297337d1-0913-422a-8ffa-7305d7c32bfc | false | mm_holder_stall,mm_no_buyer_after_first_wave,mm_early_first_block_pump | 159.596 | 180.392 |

## 说明与红线
- 误伤嫌疑分（injurySuspectScore）仅用于排序线索，不是放行/拆门裁决；须结合核心样本、逐窗（近期优先）、sole/多臂、机制与全局 A/B 验证。
- ret300/max600 为信号反事实前瞻收益（audit 口径）；被拦信号数量大且 ret300 均值正/大涨幅样例多 => 该门/阈值可能有误伤，进入「放宽阈值 / 拆门 / 豁免分支」候选评估。
- 被多臂共同拦的信号（multiSignals）不能单独归因给某一臂；拆臂前须做 sole / primary / 多臂拆分与去掉本臂后仍被谁拦的核验。
- 近期窗口优先（w0/w1）；旧窗好不能抵消近期退化；任何候选仍必须进入 skeptic pre_ab + 全局五窗 A/B（不是只跑金狗或子集）。
