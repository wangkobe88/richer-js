# 金狗漏买归因 — w0（loop-20261220-1355Z，PT284/FP142/SPT6/v175）

- 实验：`b79cff33-fd14-493b-8830-4cfac5e6bb58`；窗口 `2026-12-18T01:30:00Z ~ 2026-12-20T01:30:00Z`；commit `e1b9d2bc`；182 只读 `/home/ubuntu/richer-js-loop-1355`。
- 金狗：58 只；A 11 / B 32 / C 0 / D3 15 / D4 0；深挖失败 0、partial=false。

## A 桶（已买入金狗）

- 票数 11，胜率 63.64%（7 胜），均 ROI 72.49%，中位 ROI 36.36%，总净 1.5947 BNB；ex-top1 ROI 78.04%；ex-top2 ROI 64.29%；分类 {"sell_leg_truncated": 3, "real_capture": 5, "failed_stop_loss_reversal": 3}。

| 代币 | 地址 | 分类 | ROI | MFE | entryVsAth | exitLeg | 形态 | 买点类型 |
|---|---|---|---:|---:|---:|---|---|---|
| BIBI | `0xa7759cb35cdc7c021b4788da2576b819cea67777` | sell_leg_truncated | 16.98% | 115.92% | -83.06% | 高点回撤锁利-即刻全清 | pullback_relaunch | mm_early_confirm |
| 大孜然 | `0x806c8c6027205654392eae85f99aea3843887777` | real_capture | 201.77% | 420.07% | -80.77% | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | instant_spike | mm_early_organic_momentum |
| SPACE SHEEP | `0x4f1e81a9d5b9212ebb8542657bff153592f77777` | real_capture | 226.57% | 477.35% | -82.68% | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | instant_spike | mm_early_confirm |
| FLOOR | `0x3ee70b611952c6fcf1dcc8511263395f90897777` | real_capture | 187.05% | 237.26% | -74.43% | 尖刺上涨-冲高落袋1卡 + 毕业止盈①-进度90%卖半 + 收益100%止盈-回踩落袋1卡 | steady_climb | mm_early_organic_momentum |
| alife | `0x203d214702980d2d759cddbdd051b6d7cb9e7777` | real_capture | 67.24% | 83.68% | -70.3% | 高点回撤锁利-即刻全清 | fast_ladder | high_momentum_cool_turnover |
| 埃隆皇帝 | `0xa31cc8b2a910696f11ca2ebdeb059befeccf7777` | real_capture | 146.46% | 314.3% | -75.86% | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | instant_spike | mm_early_organic_momentum |
| Djungelskog | `0x709473264a2d819c744c81985f73322a0d867777` | sell_leg_truncated | 36.36% | 91.34% | -81.97% | 高点回撤锁利-即刻全清 | pullback_relaunch | market_maker_regular_pit |
| E/Skill | `0x238a0b307d1beeb56b94eb9fea9f0d346c2c7777` | failed_stop_loss_reversal | -15.81% | 17.16% | -66.25% | 下跌止损A-趋势确认全清 | pullback_relaunch | mm_early_organic_momentum |
| APARTMENT | `0x983f44a976eb43ec1fc5e6ef7f54b0b263cc7777` | failed_stop_loss_reversal | -30.97% | 1.34% | -59.7% | 高点回撤锁利-即刻全清 | fast_ladder | mm_early_organic_momentum |
| 橘宝 | `0x92135af55eab002ea6c1542c6b9215659c637777` | failed_stop_loss_reversal | -2.84% | 0.14% | -58.76% | 做市币无新买盘离场(成交后 5.3s 累计外部买 0.012B) | pullback_relaunch | market_maker_regular_pit |
| 树懒 | `0x004646adf281376c3eede8558fc68cea16747777` | sell_leg_truncated | -35.42% | 45.45% | -72.71% | 高点回撤锁利-即刻全清 | steady_climb | mm_early_confirm |

## B 桶（有信号被门链拒）

共 32 只。逐只逐信号明细与条件值见 `findings/golden-dog.md` §1.2 或 `findings/golden-dog.json#bCases`。

| 代币 | 地址 | 最高涨幅% | 点型 | primaryArm | sole 臂 | 被拦信号 | 全部拦截臂 | 形态 |
|---|---|---:|---|---|---|---:|---|---|
| ANON | `0xa1496185ccd9618b35531f48a205488a5683ffff` | 1390.57 | high_hold_retail | `high_hold_60s_band` | high_hold_60s_band | 3 | high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_act90_heavy,high_hold_ma60_deep_fall | pullback_relaunch |
| WAJ | `0xd4ff7c3292af3868c9c12077481fbb9f20acffff` | 1364.52 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_act90_heavy,high_hold_peak_dry,high_hold_mean180_premium | pullback_relaunch |
| 豆豆 | `0xa7fb28baeaf44d0dbd343a0668076add4a5c7777` | 1181.61 | market_maker_regular_pit | `mm_double_giant_block` | — | 3 | mm_double_giant_block,mm_multi_wallet_bundle,mm_big_block_buy,mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_fast_block_pull,mm_reg_post_gap_buy_thin | pullback_relaunch |
| goat | `0x91acc7cf552ca9b435c166bda41d81a3a2e37777` | 1155.19 | market_maker_regular_pit | `mm_heavy_sell_pressure` | — | 1 | mm_heavy_sell_pressure,mm_giant_buy_block,mm_double_giant_block,mm_burst_then_dry,mm_multi_wallet_bundle,mm_big_block_buy,mm_low_block_liquidity,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | pullback_relaunch |
| Pampuh | `0x6c06a8122ee5c637914028b349d60bea0dd87777` | 1120.81 | market_maker_regular_pit,high_momentum_cool_turnover,mm_early_organic_momentum | `mm_heavy_sell_pressure` | mm_giant_buy_block | 5 | mm_heavy_sell_pressure,mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_burst_then_dry,mm_holder_stall,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_holder_recent4_no_growth,mm_multi_wallet_bundle | instant_spike |
| 回首羊 | `0x2cb3259147c06e9a10d408e009875ad0cf5c7777` | 1109.82 | market_maker_regular_pit | `mm_pulse_leg` | — | 3 | mm_pulse_leg,mm_reg_act15s_overheated,mm_tail_quiet,mm_reg_post_gap_buy_thin | pullback_relaunch |
| Bridge | `0x18796ebfd6598b1f04938a8c33706ca88cf07777` | 1048.65 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_mean180_premium,high_hold_peak_dry | pullback_relaunch |
| CHEPE | `0x89a2b755de7dd7a4623e7da16d412bab83e17777` | 1031.61 | high_hold_retail | `high_hold_60s_band` | high_hold_peak_dry | 3 | high_hold_60s_band,high_hold_mean180_premium,high_hold_peak_dry,high_hold_near_peak_high_cap | pullback_relaunch |
| ZGOAT | `0x43235d66062a28f8ead3c9d04b81f7b9f9f94444` | 1017.15 | high_hold_retail,market_maker_regular_pit,mm_early_confirm | `high_hold_60s_band` | — | 7 | high_hold_60s_band,high_hold_sell_tick_heavy,mm_multi_wallet_bundle,mm_thin_main_blocks,mm_fast_block_pull,mm_pulse_leg,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin,high_hold_mean180_premium,high_hold_holder_shrink,high_hold_ma60_deep_fall,mm_heavy_sell_pressure,mm_holder_stall,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_early_high_ath,mm_first_big_buy_blocks | pullback_relaunch |
| 嗅嗅 | `0x7221bc8bd0230c1c021e372320bc98f62ab57777` | 999.11 | mm_early_confirm,market_maker_regular_pit | `mm_notorious_holder` | — | 4 | mm_notorious_holder,mm_early_high_ath,mm_early_low_exact_sell,mm_dev_partial_sell,mm_first_big_buy_blocks,mm_double_giant_block,mm_big_block_buy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_pulse_leg,mm_holder_recent4_weak,mm_fast_block_pull,mm_multi_wallet_bundle | instant_spike |
| 币安链不打羊 | `0x8f0c2b67ace1bae745c2dc48200773bae44b7777` | 986.57 | high_hold_retail | `high_hold_gap90` | — | 3 | high_hold_gap90,high_hold_sell_tick_heavy,high_hold_thin_roundtrip | pullback_relaunch |
| 埃隆· | `0xf30d2a828bbd8e9bf46fbaf8a814c23dc6907777` | 977.33 | mm_early_organic_momentum | `mm_dev_partial_sell` | mm_dev_partial_sell | 1 | mm_dev_partial_sell | instant_spike |
| 美羊羊 | `0x085e2ba99b3af1838c5ba7207f3d2f6b5a477777` | 922.27 | high_hold_retail | `high_hold_peak_dry` | — | 3 | high_hold_peak_dry,high_hold_thin_roundtrip,high_hold_thin_turnover,high_hold_gap90 | pullback_relaunch |
| Capybara | `0x77e59957efa4509639726bc7c4865994fbc57777` | 869.43 | market_maker_regular_pit,high_momentum_cool_turnover | `mm_double_giant_block` | — | 3 | mm_double_giant_block,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_fast_block_pull,mm_pulse_leg,mm_first_block_pump_fade,dev_unwound,mm_early_low_exact_sell | instant_spike |
| 理财羊 | `0x53b3929e93ff8a75a181a690f57ae132bd0f7777` | 821.69 | high_hold_retail,market_maker_regular_pit | `high_hold_peak_dry` | high_hold_peak_dry | 4 | high_hold_peak_dry,high_hold_60s_band,mm_double_giant_block,mm_burst_then_dry,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,high_hold_thin_turnover | pullback_relaunch |
| 燃烧羊2027 | `0x25b33363a99b8a6663cc4b8d19be92710ac37777` | 797.9 | high_hold_retail | `high_hold_60s_band` | high_hold_60s_band,high_hold_thin_turnover | 3 | high_hold_60s_band,high_hold_thin_turnover | pullback_relaunch |
| 祥绵绵 | `0x3f8285aac987c74295f6d97e799f8e6d556c7777` | 749.11 | high_hold_retail | `high_hold_long_gap` | — | 3 | high_hold_long_gap,high_hold_thin_roundtrip,high_hold_gap90,high_hold_sell_tick_heavy,high_hold_thin_turnover | pullback_relaunch |
| 旺柴 | `0x17d7c0e676019b1e511ba1ed13782861454d7777` | 742.21 | high_hold_retail | `high_hold_peak_dry` | — | 3 | high_hold_peak_dry,high_hold_thin_turnover,high_hold_holder_shrink,high_hold_sell_tick_heavy | pullback_relaunch |
| ElonGoat | `0x9c654e07f0f657d202a57564c325976506007777` | 741.91 | high_hold_retail | `high_hold_peak_dry` | — | 2 | high_hold_peak_dry,high_hold_long_gap,high_hold_gap90,high_hold_sell_tick_heavy,high_hold_thin_turnover | instant_spike |
| PIGGYBANK | `0x47cc2f989849987855c8eacbb9c134ba51977777` | 730.3 | market_maker_regular_pit,high_hold_retail,mm_early_confirm | `mm_pulse_leg` | — | 7 | mm_pulse_leg,mm_multi_wallet_bundle,mm_micro_bundle_streak,mm_machine_net_buy_heavy,stuffing_gate,high_hold_60s_band,high_hold_act90_heavy,mm_fast_block_pull,mm_low_block_liquidity,mm_holder_recent4_weak,mm_reg_act15s_overheated,mm_reg_blk_net_buy_weak,mm_first_big_buy_blocks,high_hold_ma60_deep_fall | pullback_relaunch |
| BurnKing | `0x4d1fecbca6d74a967df57f75ddec19ebb04d7777` | 671.64 | high_hold_retail | `high_hold_peak_dry` | — | 3 | high_hold_peak_dry,high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_gap90 | pullback_relaunch |
| QUTA | `0x4a49f968ab650c87adda2001f3cbe4df236b7777` | 659.04 | high_hold_retail,market_maker_regular_pit | `high_hold_60s_band` | — | 5 | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_act90_heavy,mm_burst_then_dry,mm_big_block_buy,mm_low_block_liquidity,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_holder_recent4_weak | pullback_relaunch |
| 恶魔小猫 | `0xb47c50e7a2b125daa7d6a4c464fa306a75967777` | 636.73 | high_hold_retail | `high_hold_60s_band` | high_hold_60s_band | 3 | high_hold_60s_band,high_hold_act90_heavy,high_hold_peak_dry,high_hold_mean180_premium | pullback_relaunch |
| 뚜비 | `0x8af0b04f4d6339cc7272a4db7f3395f7307a7777` | 626.89 | high_hold_retail | `high_hold_60s_band` | high_hold_60s_band | 3 | high_hold_60s_band,high_hold_act90_heavy,high_hold_near_peak_high_cap | pullback_relaunch |
| WAJ | `0x94d4cc4597c5074d7bee37a3ecdb034167587777` | 612.75 | high_hold_retail,market_maker_regular_pit | `high_hold_60s_band` | — | 6 | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_sell_tick_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_exact_roundtrip,mm_holder_recent4_weak,mm_fast_block_pull,mm_pulse_leg,high_hold_peak_dry | fast_ladder |
| SpaceCapy | `0x06357161db7707285b7d6f3202730ee3e0747777` | 597.86 | high_hold_retail,market_maker_regular_pit | `high_hold_60s_band` | — | 5 | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_act90_heavy,mm_dev_partial_sell,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_notorious_holder,mm_reg_post_gap_buy_thin | instant_spike |
| One | `0x225a5091e05b48e4772bc04a223330af04697777` | 586.61 | high_hold_retail,market_maker_regular_pit,mm_early_confirm | `high_hold_60s_band` | — | 7 | high_hold_60s_band,high_hold_sell_tick_heavy,high_hold_near_peak_high_cap,mm_double_giant_block,mm_pulse_leg,mm_big_block_buy,mm_reg_act15s_overheated,mm_big_buyer_dumping,mm_reg_blk_net_buy_weak,mm_fast_block_pull,mm_multi_wallet_bundle,mm_early_low_exact_sell,high_hold_act90_heavy | steady_climb |
| Fsoul | `0x410c436566de602735fce487de9cb5840ee07777` | 576.53 | market_maker_regular_pit,high_hold_retail | `mm_notorious_holder` | high_hold_peak_dry | 6 | mm_notorious_holder,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_multi_wallet_bundle,high_hold_peak_dry,high_hold_60s_band,high_hold_mean180_premium,high_hold_sell_tick_heavy,high_hold_act90_heavy,mm_pulse_leg,mm_burst_then_dry,mm_uniform_buy_amount | pullback_relaunch |
| BurnKing | `0xa9ee6eb01ecd8e797397bf761519329513507777` | 575.4 | high_hold_retail | `high_hold_peak_dry` | — | 3 | high_hold_peak_dry,high_hold_mean180_premium,high_hold_thin_roundtrip,high_hold_near_peak_high_cap,high_hold_60s_band | steady_climb |
| NPC | `0x246d1eca396273d691ad9827d582f7c8c3387777` | 566.92 | mm_early_confirm,high_hold_retail,market_maker_late_pit | `mm_double_giant_block` | mm_top2_bundle_hold_low | 7 | mm_double_giant_block,mm_fast_block_pull,mm_burst_then_dry,mm_early_high_ath,mm_early_low_exact_sell,mm_dev_partial_sell,mm_post_peak_dry,high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_act90_heavy,mm_first_big_buy_blocks,mm_holder_stall,mm_holder_recent4_no_growth,mm_top2_bundle_hold_low | pullback_relaunch |
| LOCKIN | `0xb4790f64afac17510a9617a2d86b31c399f97777` | 524.48 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_act90_heavy,high_hold_sell_tick_heavy,high_hold_peak_dry,high_hold_holder_shrink | fast_ladder |
| 一只羊 | `0x5f4678fa113498893ca115426903a2b3a5187777` | 501.41 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_act90_heavy | fast_ladder |

## D3 桶（零信号）

共 15 只，全部 replayHits=[]。

| 代币 | 地址 | 最高涨幅% | 形态 | 活跃度细分 | 首60s 笔/买BNB/钱包 | 见顶s | tickCount |
|---|---|---:|---|---|---|---:|---:|
| 币安不打烊 | `0x3b2b0439b755faf88e10d8c96ecbbf2dfc147777` | 1195.94 | 回调后再启动（多段拉升） | low_activity_pullback | 3/0.06/3 | 20444 | 9721 |
| 马始皇 | `0x02eac8bca758e3f1176c7892ec5fb658ce9a7777` | 1192.19 | 回调后再启动（多段拉升） | mid_high_pullback | 69/6.7/36 | 529 | 663 |
| 币安人不打羊 | `0x32e51de0ff6c307371ceac7383aec04ee0d87777` | 1179.91 | 稳步爬升 | mid_high_steady | 61/3.48/47 | 4473 | 3481 |
| 电子羊 | `0x8538cdd6fd820cee7d89a39673c34f6fda007777` | 1176.62 | 首2分钟急拉见顶 | high_activity_spike_ladder | 73/20.81/58 | 22 | 73 |
| Plink | `0xc423edb39a6ca119d747b0ed5174e532dc2e7777` | 1130.5 | 快速阶梯拉升 | high_activity_spike_ladder | 115/12.82/64 | 213 | 273 |
| ZGOAT | `0x0b00494577c64b852a3530bd2069ea88e1b67777` | 1068.69 | 回调后再启动（多段拉升） | mid_high_pullback | 29/4.21/16 | 3828 | 1093 |
| 善绵绵 | `0x59b97c48fb0bdf6bc43c4152ca3b0ca9f4b87777` | 1050.4 | 回调后再启动（多段拉升） | mid_high_pullback | 38/7.13/28 | 998 | 583 |
| 不打羊就不打烊 | `0x35af26380c7261a77b27d7e56b57c88f1a587777` | 1010.6 | 回调后再启动（多段拉升） | low_activity_pullback | 5/1.47/5 | 17038 | 1197 |
| Djungelskog | `0x0d3a335ae5257b57511dc2f7a05712f6d75e7777` | 927.01 | 慢热低早期活跃（长时爬升） | low_activity_slow_heat | 3/0.85/3 | 768 | 121 |
| SPACESHEEP | `0x1143b5f1519658091c77284bf22e32e2503d7777` | 882.85 | 回调后再启动（多段拉升） | mid_high_pullback | 65/12.03/51 | 3763 | 703 |
| WAJ | `0xa411a9d93dc4b02ab695453729927fab61057777` | 866.76 | 回调后再启动（多段拉升） | low_activity_pullback | 1/1/1 | 4752 | 434 |
| 币安不打羊 | `0x1ba6cf2480a1d5e6388844ed954b7f1468557777` | 758.79 | 稳步爬升 | mid_high_steady | 27/7.99/27 | 86286 | 667 |
| 羊光大道 | `0x801f48c3ee85b65f2541faa9ed026d3e9d907777` | 634.57 | 回调后再启动（多段拉升） | low_activity_pullback | 5/0.8/5 | 69473 | 5506 |
| Flap不打羊 | `0xbb5efca18c3c101a27f54acc6208d79921687777` | 586.91 | 回调后再启动（多段拉升） | mid_high_pullback | 67/0.64/28 | 8230 | 16512 |
| Santa | `0xb497dd1b52eeec89c2b35270730487cb70607777` | 552.38 | 回调后再启动（多段拉升） | low_activity_pullback | 1/0.72/1 | 5986 | 999 |

## 形态扫描分布

- summary: {"total": 58, "byShape": {"pullback_relaunch": 35, "steady_climb": 6, "instant_spike": 10, "fast_ladder": 6, "slow_heat": 1}, "byBucketShape": {"B:pullback_relaunch": 21, "D:pullback_relaunch": 10, "A:pullback_relaunch": 4, "D:steady_climb": 2, "D:instant_spike": 1, "A:instant_spike": 3, "A:steady_climb": 2, "A:fast_ladder": 2, "D:fast_ladder": 1, "B:instant_spike": 6, "D:slow_heat": 1, "B:fast_ladder": 3, "B:steady_climb": 2}, "failed": 0}
