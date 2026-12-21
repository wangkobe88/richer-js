# 已有 pointType 门/因子误伤审计（gate-injury-scan）

- 生成时间：2026-12-21T00:32:31.487Z
- 输入：strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w0.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w1.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w2.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w3.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w4.jsonl.gz
- 统计：records=875，blocked=771，arms=29，高误伤嫌疑信号=226

## 按 pointType × 门臂（按误伤嫌疑分排序）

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

## 高误伤嫌疑信号样例（ret300 正 / max600≥100）
| 窗口 | pointType | 票 | 信号 | sole | 拦截臂 | ret300 | max600 |
|---|---|---|---|---|---|---:|---:|
| w4 | mm_early_confirm | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | 87618982-629e-4e82-aba8-37eb733da1da | true | mm_early_high_ath | 646.045 | 646.045 |
| w4 | mm_early_confirm | 贪吃猫 0x3c9216145cda86e362ac12b7029a93fbe7b47777 | 512d243e-57e0-4807-8834-c2ecedf2794d | false | mm_first_big_buy_blocks,mm_early_wave_crowd | 610.717 | 610.717 |
| w1 | mm_early_confirm | 嗅嗅 0x7221bc8bd0230c1c021e372320bc98f62ab57777 | d03f26cc-a85e-4735-8967-380c0162fd1c | false | mm_notorious_holder,mm_early_high_ath,mm_early_low_exact_sell,mm_dev_partial_sell,mm_first_big_buy_blocks,mm_early_never_dipped_floor | 555.647 | 555.647 |
| w2 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | 83c1f82b-0c48-447d-a044-45bc253718ba | false | mm_double_giant_block,mm_early_wave_crowd,mm_early_low_block_net_buy | 553.663 | 553.663 |
| w1 | mm_early_confirm | SPACE SHEEP 0x4f1e81a9d5b9212ebb8542657bff153592f77777 | 3816a89a-e946-474a-b44b-3ec235e2f2a7 | false | mm_early_low_exact_sell,mm_early_holders_crowded | 542.065 | 542.065 |
| w3 | mm_early_confirm | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | 838f44fa-aee1-4800-8de7-1d4c624911a0 | false | mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd | 536.803 | 536.803 |
| w2 | mm_early_confirm | K线人生 0xc8a5de34db05b19d9e5eb92b7bffd70a22dd7777 | c3f8d380-7fba-46c9-b3b7-8a06ea7d55af | false | mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_early_high_ath | 523.272 | 523.272 |
| w1 | mm_early_confirm | BOME 0x396f7fbe81815b88f9e469d011dfe5bfd7b47777 | f7b6fe57-8365-4004-bbf5-449a19dd0367 | false | mm_fast_block_pull,mm_early_high_ath,mm_early_holders_crowded | 520.238 | 520.238 |
| w2 | mm_early_confirm | K线人生 0x11a97563bd9fdd8637fd00730796bc8fbc8b7777 | 99d1d618-e8ae-4f9c-95b2-7fe6bfe9e18f | false | mm_double_giant_block,mm_burst_then_dry,mm_early_high_ath,mm_dev_partial_sell,mm_post_peak_dry | 506.417 | 506.417 |
| w2 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | 19c8a23d-6510-4412-bdd7-25fc5ce4aa61 | false | mm_double_giant_block,mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_wave_crowd,mm_early_first_block_pump,mm_early_never_dipped_floor | 496.535 | 496.535 |
| w2 | mm_early_confirm | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | a1c8e4ef-07a4-4277-ac91-90781934dbd3 | false | mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd,mm_early_first_block_pump,mm_early_never_dipped_floor | 486.725 | 486.725 |
| w3 | mm_early_confirm | DUI 0xeef72b445fccc437d5125bd35c0856c2575c7777 | d1d2a229-0e7d-4482-a96f-be7aa5019ad6 | false | mm_double_giant_block,mm_early_wave_crowd | 469.741 | 469.741 |
| w4 | mm_early_confirm | 中式英语 0x4bb4522fa0881d36d15ebe28e6de8477562d7777 | d519842c-fec2-45a2-8891-8e4cef51e51b | false | mm_early_high_ath,mm_first_big_buy_stale,mm_early_holders_crowded | 439.427 | 439.427 |
| w4 | mm_early_confirm | Пампух 0x32e7ef8608b51db0acd08959543a7521839f7777 | aeaec9b2-91a4-45ab-8a4a-dcacd79394c2 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_early_low_exact_sell | 420.781 | 420.781 |
| w2 | mm_early_confirm | 羴 0x4270d2c3fb26e79881b7563f58201f01f7ae7777 | ff539442-c06c-495d-9410-a58b48a19606 | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_first_big_buy_blocks,mm_early_holders_crowded | 419.654 | 419.654 |
| w1 | mm_early_confirm | 美绵绵祥绵绵善绵绵 0xbd3ae345835ed2e668373bcddac595c9511b7777 | f0a2a59e-7752-4467-b106-ef349359ed1f | false | mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_early_high_ath,mm_early_never_dipped_floor | 408.37 | 408.37 |
| w2 | mm_early_confirm | GALAXYCOIN 0xcc6b22123b68509f003efb003e078cdbb3f47777 | 4bb53dc3-c947-4f68-a7c6-fca97880d124 | false | mm_early_high_ath,mm_early_real_holders_thin,mm_early_first_block_pump,mm_early_never_dipped_floor | 351.007 | 379.157 |
| w3 | mm_early_confirm | 牛回 0xb8683085bd7b5f7c34c082379acb72a65a5f7777 | 08134d58-6bcb-4c5a-a82b-fecdac173731 | false | mm_double_giant_block,mm_early_high_ath | 336.407 | 336.407 |
| w0 | mm_early_confirm | BURN 0x0fff9688d6423568b71a0d21a02638de79e17777 | 0b6b43e9-e3f5-4483-a74e-bc7ac7ab4e65 | false | mm_heavy_sell_pressure,mm_giant_buy_block,mm_double_giant_block,mm_big_buyer_dumping,mm_burst_then_dry,mm_holder_stall,mm_early_high_ath,mm_post_peak_dry,mm_first_big_buy_stale,mm_holder_recent4_no_growth,mm_early_wave_crowd,mm_early_low_block_net_buy,mm_early_holders_crowded | 308.731 | 308.731 |
| w2 | mm_early_confirm | GOAT 0x6bbcaf6df66bf3d2103006f9cc97532b837e7777 | b3ad9753-322d-4ec9-939f-40e386db2486 | false | mm_double_giant_block,mm_burst_then_dry,mm_early_high_ath,mm_post_peak_dry,mm_early_holders_crowded,stuffing_gate | 304.553 | 304.553 |
| w3 | mm_early_confirm | BAM 0xfa45245b9c282b9bca96bfb605478d9f6c637777 | 823d918b-fcc1-44ea-8a60-a5848032a33d | false | mm_double_giant_block,mm_fast_block_pull,mm_early_high_ath,mm_early_wave_crowd,mm_early_holders_crowded | 289.201 | 289.201 |
| w4 | mm_early_confirm | 狮子 0x1e121a0c5c5e7c61185911203225566dfc317777 | 5020a53d-dd85-4f6a-b444-53edd2ef4d3e | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_early_low_exact_sell,mm_early_real_holders_thin | 274.547 | 274.547 |
| w3 | mm_early_confirm | 翔 0x570759414e78b49ae860702e7801d28036b07777 | fb2fd6ca-e186-4c81-ac3d-14381abd6550 | true | mm_holder_stall | 262.481 | 466.717 |
| w3 | mm_early_confirm | BAM 0xfa45245b9c282b9bca96bfb605478d9f6c637777 | f053c411-60ab-4699-a156-5ad0054219a0 | false | mm_double_giant_block,mm_early_high_ath,mm_early_low_exact_sell,mm_early_wave_crowd,mm_early_holders_crowded | 228.84 | 228.84 |
| w1 | mm_early_confirm | CARDS 0x03a5df0cec593787cbf55b7bb47b1603060d7777 | 74b81d02-c968-4d3f-8d51-bdfcf85f18b8 | false | mm_early_high_ath,mm_first_big_buy_blocks | 224.06 | 351.024 |
| w4 | mm_early_confirm | 羴 0xcef46165ab42adeb9c47fb13aa00f93158447777 | 44c825f2-0ff5-4b00-a2d8-e2d2701a7858 | true | mm_early_high_ath | 201.641 | 244.841 |
| w2 | mm_early_confirm | 祥祥美美善善 0x7bb9ade749fa6de6adb6e9c6817d021c2cd67777 | 9e0dbcfd-5858-4c0f-ad66-1c425e3673bc | false | mm_double_giant_block,mm_burst_then_dry,mm_early_high_ath,mm_post_peak_dry,mm_early_wave_crowd,mm_early_holders_crowded | 183.888 | 253.785 |
| w4 | mm_early_confirm | UNLOST 0x4abb04c884db5c567046b8111ce0c291f8567777 | cc340fdc-29b0-4903-96fc-38cbb10ea0f0 | true | mm_post_peak_dry | 182.144 | 387.439 |
| w3 | mm_early_confirm | Desk 0x7334cd1f7cac5d486c9fcad491b3fa183dca7777 | adbaf0b6-c6a3-4028-9197-ca59915431cd | false | mm_early_low_exact_sell,mm_first_big_buy_stale | 166.199 | 278.523 |
| w3 | mm_early_confirm | ¥1 0x6960a4cdcdd9359adddcc804e901dd272e0c7777 | 26f1aefd-42c1-45d2-ab3d-f14bed9d06f2 | false | mm_holder_stall,mm_no_buyer_after_first_wave,mm_early_first_block_pump | 159.596 | 180.392 |
| w3 | mm_early_confirm | GPU 0x3db2e10cb214d551622df5ace7e0f765f5a27777 | f2f5fef6-134b-4b7a-bcce-8f097dcfbe4f | false | mm_holder_stall,mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_wave_crowd,mm_early_low_block_net_buy | 157.728 | 388.605 |
| w3 | mm_early_confirm | 吴一把 0x44630a2aa80dca60a44cc103cd9e0b09fd8f7777 | 5f07d5f2-0389-4ccd-975c-3a52a46ad81e | false | mm_first_big_buy_blocks,mm_early_real_holders_thin | 157.177 | 203.096 |
| w1 | mm_early_confirm | GalaxyCoin 0x5b1f505967c47b0c282d3006bbec7269731d7777 | fd1a743d-10fb-40cf-90f2-cae8e4adb36c | false | mm_early_high_ath,mm_early_low_exact_sell,mm_early_first_block_pump,mm_early_never_dipped_floor,mm_early_holders_crowded | 149.96 | 293.035 |
| w2 | mm_early_confirm | FOS 0xbf72f2c35c4b11a7b591aa66d54cd4595c5a7777 | 88351729-7a72-4502-8e14-46f7828bb6fd | false | mm_notorious_holder,mm_double_giant_block,mm_early_high_ath,mm_early_wave_crowd,mm_early_holders_crowded | 148.855 | 196.818 |
| w1 | mm_early_confirm | 🛡️ 0xde8768a41d3b0f103fe2de1beb04d0f07269ffff | eda84fb8-1c92-4fa4-86d1-d68a598cd305 | false | mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_first_block_pump,mm_early_weak_momentum,mm_early_never_dipped_floor,mm_early_low_block_net_buy | 133.722 | 284.484 |
| w2 | mm_early_confirm | 淘淘 0x325082d1ba4871fc6924bd257b6ff5195e787777 | dee75c8f-9ead-49b2-a192-9c35c6b6dbc6 | true | mm_uniform_buy_amount | 132.557 | 192.395 |
| w0 | mm_early_confirm | Mask 0x849ca613b42a63169cc964fe89556f8bd3b97777 | b6e5bd85-3dee-49fe-a073-4f1e300e2546 | false | mm_notorious_holder,mm_holder_recent4_no_growth | 131.641 | 330.134 |
| w3 | mm_early_confirm | 我们 0x2a80053e85f6ab91a86fabb67e183044a4cd7777 | a35fd94a-dc1e-473a-9fe8-132a3614aab3 | true | mm_early_holders_crowded | 130.065 | 581.234 |
| w3 | mm_early_confirm | 小北 0xd3f552e09156a05150083d0fd1ae2c7c79677777 | f39ee1b0-449c-469a-8313-f4d84be78e0c | true | mm_early_real_holders_thin | 129.748 | 138.906 |
| w0 | mm_early_confirm | Mask 0x849ca613b42a63169cc964fe89556f8bd3b97777 | 3f9b59ac-b2fd-4952-8973-370d8d5c1de5 | true | mm_notorious_holder | 128.147 | 322.242 |
| w2 | mm_early_confirm | 温暖小羊 0x2ff4aa9c15c80a16fcd01555892806f38eeb7777 | f77a01da-e0f4-4bad-b396-98935c1c3f65 | true | mm_early_holders_crowded | 123.421 | 128.652 |
| w3 | mm_early_confirm | GPU 0x3db2e10cb214d551622df5ace7e0f765f5a27777 | a638f4c7-8b63-4e93-9660-674eec6c0bd4 | false | mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_wave_crowd | 117.209 | 311.789 |
| w2 | mm_early_confirm | PNUT 0x00783d7bd512a1e0053691ae7918254270857777 | 73ef9a55-bfbc-4ca8-815b-0aceda0c49ce | false | mm_early_high_ath,mm_holder_recent4_no_growth,mm_early_first_block_pump,mm_early_never_dipped_floor | 115.858 | 134.671 |
| w0 | mm_early_confirm | 恶俗大叔 0xaf262cf943d513582534a2353289ab1316657777 | 5fcb6850-6805-4b7e-8c4a-ca3b48761d7c | false | mm_double_giant_block,mm_early_high_ath,mm_early_low_exact_sell,mm_early_first_block_pump | 111.603 | 290.387 |
| w2 | mm_early_confirm | CC 0xd1dbe4eaca1a808c6a757ac60cee94b05b567777 | 257667eb-653e-4359-a6c4-13127fc66c3f | true | mm_first_big_buy_blocks | 111.217 | 143.063 |
| w3 | mm_early_confirm | 我们 0x2a80053e85f6ab91a86fabb67e183044a4cd7777 | 55df6f8c-1696-4d64-91f8-d358279ff41d | true | mm_early_holders_crowded | 107.262 | 591.737 |
| w4 | mm_early_confirm | 破烂青蛙 0x1643695014fbf1c7cdf3ecef3781419937f37777 | 3d022ab1-1913-49c2-a742-1e797a1c6e3d | true | mm_first_big_buy_blocks | 105.285 | 127.299 |
| w3 | mm_early_confirm | 小蚂蚁 0xddb6643aa6882b4c7351dbf508c23fc901307777 | df3074f7-f404-4c3e-952f-ae1e4517c595 | false | mm_notorious_holder,mm_double_giant_block,mm_early_low_exact_sell,mm_early_low_block_net_buy | 100.335 | 201.827 |
| w1 | mm_early_confirm | 麦穗与羊 0x82ce1bf1e10d0fd4da70044f591e200cf3c87777 | 991f4ac0-81e4-4afe-a83e-e52a287676cf | false | mm_double_giant_block,mm_early_high_ath,mm_no_buyer_after_first_wave,mm_early_first_block_pump | 99.707 | 102.641 |
| w4 | mm_early_confirm | 善 0x54d10a21641d50fc6c45580f93c5be3feb9d7777 | c515b745-77db-4189-966d-567881d3945b | true | mm_early_high_ath | 98.401 | 162.453 |

## 说明与红线
- 误伤嫌疑分（injurySuspectScore）仅用于排序线索，不是放行/拆门裁决；须结合核心样本、逐窗（近期优先）、sole/多臂、机制与全局 A/B 验证。
- ret300/max600 为信号反事实前瞻收益（audit 口径）；被拦信号数量大且 ret300 均值正/大涨幅样例多 => 该门/阈值可能有误伤，进入「放宽阈值 / 拆门 / 豁免分支」候选评估。
- 被多臂共同拦的信号（multiSignals）不能单独归因给某一臂；拆臂前须做 sole / primary / 多臂拆分与去掉本臂后仍被谁拦的核验。
- 近期窗口优先（w0/w1）；旧窗好不能抵消近期退化；任何候选仍必须进入 skeptic pre_ab + 全局五窗 A/B（不是只跑金狗或子集）。
