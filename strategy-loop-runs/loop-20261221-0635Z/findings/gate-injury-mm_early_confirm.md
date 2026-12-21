# 已有 pointType 门/因子误伤审计（gate-injury-scan）

- 生成时间：2026-12-21T07:00:57.891Z
- 输入：strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w0.jsonl.gz, strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w1.jsonl.gz, strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w2.jsonl.gz, strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w3.jsonl.gz, strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w4.jsonl.gz
- 统计：records=869，blocked=785，arms=31，高误伤嫌疑信号=229

## 按 pointType × 门臂（按误伤嫌疑分排序）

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

## 高误伤嫌疑信号样例（ret300 正 / max600≥100）
| 窗口 | pointType | 票 | 信号 | sole | 拦截臂 | ret300 | max600 |
|---|---|---|---|---|---|---:|---:|
| w4 | mm_early_confirm | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | f6aa5f0f-f14c-4a7b-988a-697ad6a02348 | true | mm_early_high_ath | 646.045 | 646.045 |
| w4 | mm_early_confirm | 贪吃猫 0x3c9216145cda86e362ac12b7029a93fbe7b47777 | e80e5098-9847-4b74-a0e4-3cb858d6554f | false | mm_first_big_buy_blocks,mm_early_wave_crowd | 610.717 | 610.717 |
| w1 | mm_early_confirm | 嗅嗅 0x7221bc8bd0230c1c021e372320bc98f62ab57777 | 993eeb07-5765-4c86-b89c-53e8c48656a0 | false | mm_notorious_holder,mm_early_high_ath,mm_early_low_exact_sell,mm_dev_partial_sell,mm_first_big_buy_blocks,mm_early_never_dipped_floor | 555.647 | 555.647 |
| w3 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | aa1d8819-6e45-409f-8f22-5a4646995846 | false | mm_double_giant_block,mm_early_wave_crowd,mm_early_low_block_net_buy | 553.663 | 553.663 |
| w1 | mm_early_confirm | SPACE SHEEP 0x4f1e81a9d5b9212ebb8542657bff153592f77777 | afbc9903-6af7-47cc-9d83-4790d1e2b98a | false | mm_early_low_exact_sell,mm_early_holders_crowded | 542.065 | 542.065 |
| w4 | mm_early_confirm | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | 0637f6fa-6c42-41f7-8ade-7d3e7c9ff781 | false | mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd | 536.803 | 536.803 |
| w2 | mm_early_confirm | K线人生 0xc8a5de34db05b19d9e5eb92b7bffd70a22dd7777 | 0382295e-d426-4f64-b92f-70795c2227c4 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath | 523.272 | 523.272 |
| w1 | mm_early_confirm | BOME 0x396f7fbe81815b88f9e469d011dfe5bfd7b47777 | 44516f58-076c-4128-831d-a8cb4f92c745 | false | mm_fast_block_pull,mm_early_high_ath,mm_early_holders_crowded | 520.238 | 520.238 |
| w2 | mm_early_confirm | K线人生 0x11a97563bd9fdd8637fd00730796bc8fbc8b7777 | ca5b8e2d-0a3a-45d2-9457-0adc0c9a1ad7 | false | mm_double_giant_block,mm_burst_then_dry,mm_early_high_ath,mm_dev_partial_sell,mm_post_peak_dry | 506.417 | 506.417 |
| w3 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | 2c4d7765-371f-4fe8-9d81-6622b2a4b62a | false | mm_double_giant_block,mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_wave_crowd,mm_early_first_block_pump,mm_early_never_dipped_floor | 496.535 | 496.535 |
| w3 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | 072e9188-71c8-407e-8e25-e3635d842fdf | false | mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd,mm_early_first_block_pump,mm_early_never_dipped_floor,mm_early_post_peak_liq_high,mm_early_block_liq_uniform | 486.725 | 486.725 |
| w3 | mm_early_confirm | DUI 0xeef72b445fccc437d5125bd35c0856c2575c7777 | ccb9f095-8787-4886-9c35-39f5564a66cd | false | mm_double_giant_block,mm_early_wave_crowd | 469.741 | 469.741 |
| w4 | mm_early_confirm | 中式英语 0x4bb4522fa0881d36d15ebe28e6de8477562d7777 | 00bf9e69-5941-4b84-b690-24c282a2fa6e | false | mm_early_high_ath,mm_first_big_buy_stale,mm_early_holders_crowded | 439.427 | 439.427 |
| w4 | mm_early_confirm | Пампух 0x32e7ef8608b51db0acd08959543a7521839f7777 | dfd5fb58-e853-431d-8fb1-407e0ceb7330 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_early_low_exact_sell | 420.781 | 420.781 |
| w2 | mm_early_confirm | 羴 0x4270d2c3fb26e79881b7563f58201f01f7ae7777 | 02db2634-503a-427c-a8a7-91a1d0725b00 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_first_big_buy_blocks,mm_early_holders_crowded | 419.654 | 419.654 |
| w1 | mm_early_confirm | 美绵绵祥绵绵善绵绵 0xbd3ae345835ed2e668373bcddac595c9511b7777 | 4cea8cb7-2105-4bb4-8327-cb343bcb48ea | false | mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_early_high_ath,mm_early_never_dipped_floor | 408.37 | 408.37 |
| w2 | mm_early_confirm | GALAXYCOIN 0xcc6b22123b68509f003efb003e078cdbb3f47777 | d27e0fc2-aabf-4150-94b7-ff98800259cb | false | mm_early_high_ath,mm_early_real_holders_thin,mm_early_first_block_pump,mm_early_never_dipped_floor,mm_early_post_peak_liq_high,mm_early_block_liq_uniform | 351.007 | 379.157 |
| w3 | mm_early_confirm | 牛回 0xb8683085bd7b5f7c34c082379acb72a65a5f7777 | 52777170-fc83-46dc-8c88-b65aadd77e07 | false | mm_double_giant_block,mm_early_high_ath | 336.407 | 336.407 |
| w0 | mm_early_confirm | BURN 0x0fff9688d6423568b71a0d21a02638de79e17777 | 55719063-d5f0-4e22-b991-2fe6d2d23cf5 | false | mm_heavy_sell_pressure,mm_giant_buy_block,mm_double_giant_block,mm_big_buyer_dumping,mm_burst_then_dry,mm_holder_stall,mm_early_high_ath,mm_post_peak_dry,mm_first_big_buy_stale,mm_holder_recent4_no_growth,mm_early_wave_crowd,mm_early_low_block_net_buy,mm_early_holders_crowded | 308.731 | 308.731 |
| w2 | mm_early_confirm | GOAT 0x6bbcaf6df66bf3d2103006f9cc97532b837e7777 | deb925c6-9fd6-41bc-a61f-cdd2e1c7ef97 | false | mm_double_giant_block,mm_burst_then_dry,mm_early_high_ath,mm_post_peak_dry,mm_early_holders_crowded,stuffing_gate | 304.553 | 304.553 |
| w3 | mm_early_confirm | BAM 0xfa45245b9c282b9bca96bfb605478d9f6c637777 | 500844ed-dfa5-423f-bd8b-428fdb370e69 | false | mm_double_giant_block,mm_fast_block_pull,mm_early_high_ath,mm_early_wave_crowd,mm_early_holders_crowded,mm_early_block_liq_uniform | 289.201 | 289.201 |
| w4 | mm_early_confirm | 狮子 0x1e121a0c5c5e7c61185911203225566dfc317777 | 7ec1905e-7e10-4041-ba40-0b8d67ab156c | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_early_low_exact_sell,mm_early_real_holders_thin,mm_early_post_peak_liq_high,mm_early_block_liq_uniform | 274.547 | 274.547 |
| w4 | mm_early_confirm | 翔 0x570759414e78b49ae860702e7801d28036b07777 | 4d2932b2-efce-4fcb-9e3d-feeada861eac | true | mm_holder_stall | 262.481 | 466.717 |
| w3 | mm_early_confirm | BAM 0xfa45245b9c282b9bca96bfb605478d9f6c637777 | 794be2a3-b03b-4e04-a022-07e4a9dfa569 | false | mm_double_giant_block,mm_early_high_ath,mm_early_low_exact_sell,mm_early_wave_crowd,mm_early_holders_crowded | 228.84 | 228.84 |
| w2 | mm_early_confirm | CARDS 0x03a5df0cec593787cbf55b7bb47b1603060d7777 | 9e4f366d-a637-4281-9178-dd092532845c | false | mm_early_high_ath,mm_first_big_buy_blocks | 224.06 | 351.024 |
| w4 | mm_early_confirm | 羴 0xcef46165ab42adeb9c47fb13aa00f93158447777 | e1c792a5-c31d-4c1e-9c24-ed5d9914cc21 | false | mm_early_high_ath,mm_early_post_peak_liq_high | 201.641 | 244.841 |
| w2 | mm_early_confirm | 祥祥美美善善 0x7bb9ade749fa6de6adb6e9c6817d021c2cd67777 | cf73af6c-8266-445a-bb60-fcbe21f14f6d | false | mm_double_giant_block,mm_burst_then_dry,mm_early_high_ath,mm_post_peak_dry,mm_early_wave_crowd,mm_early_holders_crowded | 183.888 | 253.785 |
| w4 | mm_early_confirm | UNLOST 0x4abb04c884db5c567046b8111ce0c291f8567777 | 9642ab22-5210-4fd9-a89a-15a75e3049b0 | true | mm_post_peak_dry | 182.144 | 387.439 |
| w4 | mm_early_confirm | Desk 0x7334cd1f7cac5d486c9fcad491b3fa183dca7777 | 1f88f645-5281-4876-8ff8-144bf6a5a410 | false | mm_early_low_exact_sell,mm_first_big_buy_stale | 166.199 | 278.523 |
| w3 | mm_early_confirm | ¥1 0x6960a4cdcdd9359adddcc804e901dd272e0c7777 | 14d8f208-3f09-4804-b0de-7f746f6147cc | false | mm_holder_stall,mm_no_buyer_after_first_wave,mm_early_first_block_pump | 159.596 | 180.392 |
| w3 | mm_early_confirm | GPU 0x3db2e10cb214d551622df5ace7e0f765f5a27777 | fdc7f7f2-a96f-43ae-8410-e919736d9b03 | false | mm_holder_stall,mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_wave_crowd,mm_early_low_block_net_buy | 157.728 | 388.605 |
| w3 | mm_early_confirm | 吴一把 0x44630a2aa80dca60a44cc103cd9e0b09fd8f7777 | 0e1a6e30-d93a-4031-80ec-660f76e35e43 | false | mm_first_big_buy_blocks,mm_early_real_holders_thin | 157.177 | 203.096 |
| w1 | mm_early_confirm | GalaxyCoin 0x5b1f505967c47b0c282d3006bbec7269731d7777 | e4bff7e0-7c92-4c38-be67-f506a913b515 | false | mm_early_high_ath,mm_early_low_exact_sell,mm_early_first_block_pump,mm_early_never_dipped_floor,mm_early_holders_crowded,mm_early_post_peak_liq_high | 149.96 | 293.035 |
| w2 | mm_early_confirm | FOS 0xbf72f2c35c4b11a7b591aa66d54cd4595c5a7777 | 1afb1640-333e-4450-bb9d-d6af59066641 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd,mm_early_holders_crowded | 148.855 | 196.818 |
| w1 | mm_early_confirm | 🛡️ 0xde8768a41d3b0f103fe2de1beb04d0f07269ffff | 29655524-e83a-42d2-ac09-fd23a1d22eb3 | false | mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_first_block_pump,mm_early_weak_momentum,mm_early_never_dipped_floor,mm_early_low_block_net_buy | 133.722 | 284.484 |
| w2 | mm_early_confirm | 淘淘 0x325082d1ba4871fc6924bd257b6ff5195e787777 | 75fbeaf8-20e1-4bfb-8d94-b4957e8121f4 | true | mm_uniform_buy_amount | 132.557 | 192.395 |
| w0 | mm_early_confirm | Mask 0x849ca613b42a63169cc964fe89556f8bd3b97777 | 7f437cf2-15ab-4d7a-b8f1-f6b8ca3e4d37 | false | mm_notorious_holder,mm_holder_recent4_no_growth | 131.641 | 330.134 |
| w3 | mm_early_confirm | 我们 0x2a80053e85f6ab91a86fabb67e183044a4cd7777 | d74147b0-6871-4be7-bd97-2d2438557211 | true | mm_early_holders_crowded | 130.065 | 581.234 |
| w3 | mm_early_confirm | 小北 0xd3f552e09156a05150083d0fd1ae2c7c79677777 | 179cec64-3fb1-4445-8ab9-59421bc2dc49 | false | mm_early_real_holders_thin,mm_early_post_peak_liq_high | 129.748 | 138.906 |
| w0 | mm_early_confirm | Mask 0x849ca613b42a63169cc964fe89556f8bd3b97777 | 167f16f1-a16a-4535-bc05-31a854bd1101 | true | mm_notorious_holder | 128.147 | 322.242 |
| w2 | mm_early_confirm | 温暖小羊 0x2ff4aa9c15c80a16fcd01555892806f38eeb7777 | 152b6628-368d-4929-ad25-48238cb7ba60 | true | mm_early_holders_crowded | 123.421 | 128.652 |
| w3 | mm_early_confirm | GPU 0x3db2e10cb214d551622df5ace7e0f765f5a27777 | c8300f06-0ded-410b-9381-92a925ce95d3 | false | mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_wave_crowd | 117.209 | 311.789 |
| w2 | mm_early_confirm | PNUT 0x00783d7bd512a1e0053691ae7918254270857777 | 4a3a8f04-9488-4738-8bbb-82dbe7c11a7b | false | mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_first_block_pump,mm_early_never_dipped_floor | 115.858 | 134.671 |
| w0 | mm_early_confirm | 恶俗大叔 0xaf262cf943d513582534a2353289ab1316657777 | 79c811f2-66f3-4300-b032-8b11dd61745b | false | mm_double_giant_block,mm_early_high_ath,mm_early_low_exact_sell,mm_early_first_block_pump | 111.603 | 290.387 |
| w2 | mm_early_confirm | CC 0xd1dbe4eaca1a808c6a757ac60cee94b05b567777 | e2911b36-da36-4ea5-b8f4-44435b362796 | true | mm_first_big_buy_blocks | 111.217 | 143.063 |
| w3 | mm_early_confirm | 我们 0x2a80053e85f6ab91a86fabb67e183044a4cd7777 | b5d28404-dbda-43e7-b3eb-f74ec70f597d | true | mm_early_holders_crowded | 107.262 | 591.737 |
| w3 | mm_early_confirm | 小蚂蚁 0xddb6643aa6882b4c7351dbf508c23fc901307777 | fd50f340-9766-4c9e-97dd-88b09430b07a | false | mm_notorious_holder,mm_double_giant_block,mm_early_low_exact_sell,mm_early_low_block_net_buy | 100.335 | 201.827 |
| w1 | mm_early_confirm | 麦穗与羊 0x82ce1bf1e10d0fd4da70044f591e200cf3c87777 | be6586b7-37c2-4108-8461-13a5e94b27e1 | false | mm_double_giant_block,mm_early_high_ath,mm_no_buyer_after_first_wave,mm_early_first_block_pump | 99.707 | 102.641 |
| w4 | mm_early_confirm | 善 0x54d10a21641d50fc6c45580f93c5be3feb9d7777 | 557e1ea8-b733-44e6-a4a0-cba1f44dbeb4 | true | mm_early_high_ath | 98.401 | 162.453 |
| w2 | mm_early_confirm | PNUT 0x00783d7bd512a1e0053691ae7918254270857777 | b63af410-3e76-41d3-bb9b-fe4ca06b24b3 | false | mm_heavy_sell_pressure,mm_holder_stall,mm_early_high_ath,mm_early_first_block_pump,mm_early_never_dipped_floor,mm_early_low_block_net_buy | 97.691 | 127.909 |

## 说明与红线
- 误伤嫌疑分（injurySuspectScore）仅用于排序线索，不是放行/拆门裁决；须结合核心样本、逐窗（近期优先）、sole/多臂、机制与全局 A/B 验证。
- ret300/max600 为信号反事实前瞻收益（audit 口径）；被拦信号数量大且 ret300 均值正/大涨幅样例多 => 该门/阈值可能有误伤，进入「放宽阈值 / 拆门 / 豁免分支」候选评估。
- 被多臂共同拦的信号（multiSignals）不能单独归因给某一臂；拆臂前须做 sole / primary / 多臂拆分与去掉本臂后仍被谁拦的核验。
- 近期窗口优先（w0/w1）；旧窗好不能抵消近期退化；任何候选仍必须进入 skeptic pre_ab + 全局五窗 A/B（不是只跑金狗或子集）。
