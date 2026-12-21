# 已有 pointType 门/因子误伤审计（gate-injury-scan）

- 生成时间：2026-12-21T00:32:32.716Z
- 输入：strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w0.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w1.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w2.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w3.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w4.jsonl.gz
- 统计：records=2110，blocked=2080，arms=25，高误伤嫌疑信号=630

## 按 pointType × 门臂（按误伤嫌疑分排序）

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

## 高误伤嫌疑信号样例（ret300 正 / max600≥100）
| 窗口 | pointType | 票 | 信号 | sole | 拦截臂 | ret300 | max600 |
|---|---|---|---|---|---|---:|---:|
| w4 | market_maker_regular_pit | 暖橘猫 0x4cf7ef4460ac251ec40cbe8ff5317c9221a07777 | a3c8166a-8255-4401-b501-400c4dc21c03 | true | mm_machine_net_buy_heavy | 688.51 | 688.51 |
| w4 | market_maker_regular_pit | 暖橘猫 0x4cf7ef4460ac251ec40cbe8ff5317c9221a07777 | 2e20b443-78cb-4201-b936-c2ae3ce18ce9 | false | mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 625.059 | 625.059 |
| w3 | market_maker_regular_pit | SOLAR 0xfa278efd9214abe6e93e9be73d230842adc37777 | 5d3dd011-9845-4759-8959-33b6f30be105 | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 614.767 | 614.767 |
| w4 | market_maker_regular_pit | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | bc508801-a9cc-43c1-aa06-13ba078dbb9e | false | mm_big_block_buy,mm_reg_act15s_overheated | 599.637 | 599.637 |
| w3 | market_maker_regular_pit | 羊羔子 0x6c7094720bd9cfff495071e8e105e7a6b9117777 | 6b3895e4-05fe-46aa-892b-ac2125373a1b | false | mm_fast_block_pull,mm_multi_wallet_bundle,mm_holder_recent4_weak | 559.83 | 559.83 |
| w3 | market_maker_regular_pit | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | 00f716ff-b9fb-44f7-a45a-6b005558c552 | false | mm_double_giant_block,mm_big_block_buy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 559.679 | 559.679 |
| w4 | market_maker_regular_pit | SHEEP 0x668feba10d594242940c6aac46b97b4beb0a7777 | 641b9894-e228-4687-9dd4-b1a3f88a9276 | false | mm_big_block_buy,mm_reg_act15s_overheated | 549.85 | 549.85 |
| w2 | market_maker_regular_pit | 比比安慕希 0xc3963d544e6a948d16e1efa7808650f787887777 | d53c2fd8-412c-48f3-a02c-6cf655cea1d8 | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_low_block_liquidity,mm_reg_act15s_overheated | 526.981 | 526.981 |
| w3 | market_maker_regular_pit | 碰面 0x0e3522f9ad1b92c9eca26935ccf141dfdef57777 | f169c377-3f86-44f2-a0cb-11f24b0b88ca | false | mm_notorious_holder,mm_big_block_buy,mm_first_block_pump_fade,mm_low_block_liquidity,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 517.925 | 517.925 |
| w3 | market_maker_regular_pit | 碰面 0x0e3522f9ad1b92c9eca26935ccf141dfdef57777 | f11610c8-824b-4f7a-85ac-842a08114907 | false | mm_notorious_holder,mm_big_block_buy,mm_first_block_pump_fade,mm_low_block_liquidity,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 514.264 | 514.264 |
| w3 | market_maker_regular_pit | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | 406d349e-3207-4e4a-89e3-d43bd2aca1e3 | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 507.293 | 507.293 |
| w4 | market_maker_regular_pit | Пампух 0x32e7ef8608b51db0acd08959543a7521839f7777 | 795ca0e0-b1ab-43f2-b911-bbea68accabb | false | mm_heavy_sell_pressure,mm_double_giant_block,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 506.165 | 506.165 |
| w1 | market_maker_regular_pit | ZERODAY 0xaf6c607cc11588837f56a43a39ffc7bdec9b7777 | 09190484-8705-4fa1-8c87-4eae0918d4eb | false | mm_multi_wallet_bundle,mm_reg_act15s_overheated | 457.552 | 457.552 |
| w1 | market_maker_regular_pit | 建 0x937f51b3761b85176f4317157d7b5111a3207777 | 8a60cf59-b334-46f5-95e1-2cb5e88148f9 | false | mm_notorious_holder,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 447.529 | 447.529 |
| w3 | market_maker_regular_pit | SOLAR 0xfa278efd9214abe6e93e9be73d230842adc37777 | 21a217e1-614e-4bf3-bca1-76455b6b958f | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_act15s_overheated | 443.153 | 443.153 |
| w3 | market_maker_regular_pit | 菜猫猫 0x53a873800b5f452b2af5d544590c37091e887777 | b9b0db11-95ce-4cad-a20a-ea39595c9656 | false | mm_notorious_holder,mm_double_giant_block,mm_fast_block_pull,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 438.292 | 438.292 |
| w2 | market_maker_regular_pit | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | 637ca056-dd2a-47db-88a8-4e00537e4542 | false | mm_double_giant_block,mm_pulse_leg,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 429.369 | 429.369 |
| w2 | market_maker_regular_pit | 人生曲线 0xcec2f0df970cbd6103e57942fea11d57b3d47777 | ceedbe8b-f77d-4182-b09d-612264f9141f | false | mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 426.557 | 426.557 |
| w2 | market_maker_regular_pit | 比比安慕希 0xc3963d544e6a948d16e1efa7808650f787887777 | 20cebaf1-629e-4b24-97dd-e1fef46cbe52 | false | mm_double_giant_block,mm_fast_block_pull,mm_burst_then_dry,mm_big_block_buy,mm_low_block_liquidity,mm_machine_net_buy_heavy,mm_reg_act15s_overheated | 422.475 | 422.475 |
| w2 | market_maker_regular_pit | K线人生 0x11a97563bd9fdd8637fd00730796bc8fbc8b7777 | 66e95f75-7324-4a0e-9608-75fc449daf8c | false | mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 420.038 | 420.038 |
| w4 | market_maker_regular_pit | Пампух 0x32e7ef8608b51db0acd08959543a7521839f7777 | a9067be7-a3ce-47b0-8373-30b7baca7de0 | false | mm_notorious_holder,mm_double_giant_block,mm_big_block_buy,mm_reg_act15s_overheated | 418.893 | 418.893 |
| w2 | market_maker_regular_pit | 人生曲线 0xcec2f0df970cbd6103e57942fea11d57b3d47777 | 0e6b9cbd-b049-4141-b970-02ced9f628a0 | false | mm_heavy_sell_pressure,mm_giant_buy_block,mm_double_giant_block,mm_holder_stall,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 414.807 | 414.807 |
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
| w3 | market_maker_regular_pit | Hooke 0x1585cffb0cea0da0a25448c455795b9913587777 | fd91ac41-3a02-4a76-993a-ebeb1613e327 | false | mm_pulse_leg,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 376.671 | 376.671 |
| w1 | market_maker_regular_pit | 建 0x937f51b3761b85176f4317157d7b5111a3207777 | 0bafe21e-716e-427e-b3d0-e2bea4ab93a0 | false | mm_notorious_holder,mm_pulse_leg,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 373.453 | 373.453 |
| w1 | market_maker_regular_pit | ZERODAY 0xaf6c607cc11588837f56a43a39ffc7bdec9b7777 | de559321-172f-4a93-972f-116066cc34fa | false | mm_fast_block_pull,mm_multi_wallet_bundle,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 372.146 | 372.146 |
| w2 | market_maker_regular_pit | 모두아이 0x4482c489aca9579748da981a4dce252e1d177777 | 8a2e39b4-0ce5-461e-b1e4-c0c0dd2c1463 | false | mm_fast_block_pull,mm_exact_roundtrip,mm_thin_main_blocks,mm_machine_net_buy_heavy,mm_reg_act15s_overheated | 369.716 | 369.716 |
| w3 | market_maker_regular_pit | BITJAK 0xc4031ddb3eb5d690559bfd84e140f70110ce7777 | bf57884b-8665-46c5-bd3a-91959e944b48 | false | mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_exact_roundtrip,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 369.678 | 369.678 |
| w2 | market_maker_regular_pit | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | a5713015-cf5c-452f-ac06-0b3a2d25c9bd | false | mm_double_giant_block,mm_holder_stall,mm_big_block_buy,mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 369.339 | 369.339 |
| w3 | market_maker_regular_pit | 牛回 0xb8683085bd7b5f7c34c082379acb72a65a5f7777 | a36bd899-b047-489c-a3d6-0b13e771959f | false | mm_double_giant_block,mm_holder_stall,mm_multi_wallet_bundle,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 366.733 | 366.733 |
| w1 | market_maker_regular_pit | 嗅嗅 0x7221bc8bd0230c1c021e372320bc98f62ab57777 | eae74f6a-a2c2-4e59-af58-06cfce61aa5b | false | mm_notorious_holder,mm_double_giant_block,mm_big_block_buy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 362.011 | 362.011 |
| w2 | market_maker_regular_pit | ONE 0x2d0d1a9374a3e46ca9ee53ab8c28ba5bdd1c7777 | 509c87b5-52b9-401c-99f1-18c22d04b7a6 | false | mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 354.029 | 354.029 |
| w3 | market_maker_regular_pit | 羊羔子 0x6c7094720bd9cfff495071e8e105e7a6b9117777 | 4fea456c-5499-4d9c-8b59-5c38c7166e96 | false | mm_fast_block_pull,mm_multi_wallet_bundle,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,stuffing_gate | 344.09 | 344.09 |
| w2 | market_maker_regular_pit | NIUNIU 0x295339d688c22ac33ccd34f36175c9c7bc4e7777 | 110082ac-2660-4465-b647-e95d45ddddf8 | false | mm_notorious_holder,mm_fast_block_pull,mm_exact_roundtrip,mm_reg_act15s_overheated | 342.422 | 342.422 |
| w2 | market_maker_regular_pit | ONE 0x2d0d1a9374a3e46ca9ee53ab8c28ba5bdd1c7777 | 04a3e718-bd88-4fed-9f82-72de88932ba7 | false | mm_pulse_leg,mm_machine_net_buy_heavy,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 332.466 | 332.466 |
| w1 | market_maker_regular_pit | 嗅嗅 0x7221bc8bd0230c1c021e372320bc98f62ab57777 | e7558bfa-0b60-4b1a-b822-9b26f9b5c6ea | false | mm_notorious_holder,mm_double_giant_block,mm_fast_block_pull,mm_multi_wallet_bundle,mm_big_block_buy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 328.873 | 328.873 |
| w2 | market_maker_regular_pit | GALAXYCOIN 0xcc6b22123b68509f003efb003e078cdbb3f47777 | 3acbdc43-6deb-4c20-8191-e293b67c1ef3 | false | mm_pulse_leg,mm_first_block_pump_fade,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 325.329 | 355.145 |
| w2 | market_maker_regular_pit | 모두아이 0x900574c12e28b4dfedf07c9ba40562de02ab7777 | 9f5d69ea-92c0-4360-9ab6-3a74414019df | false | mm_double_giant_block,mm_fast_block_pull,mm_pulse_leg,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 319.218 | 319.218 |
| w2 | market_maker_regular_pit | GALAXYCOIN 0xcc6b22123b68509f003efb003e078cdbb3f47777 | ace35862-e75e-4519-9873-74462aa9309a | false | mm_pulse_leg,mm_first_block_pump_fade,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin | 317.54 | 351.57 |
| w1 | market_maker_regular_pit | Pampuh 0x6c06a8122ee5c637914028b349d60bea0dd87777 | 876021ff-40f5-4221-818e-2797344d3d27 | false | mm_heavy_sell_pressure,mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_burst_then_dry,mm_holder_stall,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | 315.646 | 315.646 |

## 说明与红线
- 误伤嫌疑分（injurySuspectScore）仅用于排序线索，不是放行/拆门裁决；须结合核心样本、逐窗（近期优先）、sole/多臂、机制与全局 A/B 验证。
- ret300/max600 为信号反事实前瞻收益（audit 口径）；被拦信号数量大且 ret300 均值正/大涨幅样例多 => 该门/阈值可能有误伤，进入「放宽阈值 / 拆门 / 豁免分支」候选评估。
- 被多臂共同拦的信号（multiSignals）不能单独归因给某一臂；拆臂前须做 sole / primary / 多臂拆分与去掉本臂后仍被谁拦的核验。
- 近期窗口优先（w0/w1）；旧窗好不能抵消近期退化；任何候选仍必须进入 skeptic pre_ab + 全局五窗 A/B（不是只跑金狗或子集）。
