# 金狗漏买归因 — w1（loop-20261220-1355Z，PT284/FP142/SPT6/v175）

- 实验：`f7760dd4-c5ea-4683-ae83-566bafd6dcb2`；窗口 `2026-12-16T01:30:00Z ~ 2026-12-18T01:30:00Z`；commit `e1b9d2bc`；182 只读 `/home/ubuntu/richer-js-loop-1355`。
- 金狗：81 只；A 18 / B 39 / C 0 / D3 24 / D4 0；深挖失败 0、partial=false。
- 重试：`0x045556c6b2444e16387ea75065f4de24e0cc7777`（美祥善）首轮 ticks fetch failed → `--only` 重试成功（tickCount=139、replayHits=[] → D3），已合并 `golden-dogs.json` 并重跑 golden-block-w1 / golden-shapes-w1。

## A 桶（已买入金狗）

- 票数 18，胜率 66.67%（12 胜），均 ROI 68.55%，中位 ROI 49.28%，总净 2.4678 BNB；ex-top1 ROI 66.75%；ex-top2 ROI 63.19%；分类 {"sell_leg_truncated": 4, "real_capture": 10, "failed_stop_loss_reversal": 4}。

| 代币 | 地址 | 分类 | ROI | MFE | entryVsAth | exitLeg | 形态 | 买点类型 |
|---|---|---|---:|---:|---:|---|---|---|
| QRM | `0x1e290c1e746ce85098c47f4de49bee78dd327777` | real_capture | 99.12% | 182.7% | -77.82% | 收益100%止盈-回踩落袋1卡 + 高点回撤锁利-即刻全清 | fast_ladder | high_momentum_cool_turnover |
| ARTEX | `0xf82200fd4b9c5f24040ee8d42feec0a5d4e17777` | real_capture | 123.74% | 204.42% | -83.95% | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 + 高点回撤锁利-即刻全清 | pullback_relaunch | mm_early_organic_momentum |
| C20BNB | `0xca5204f98bcd1c57e8b6a34fb2c634244dfc7777` | real_capture | 47.87% | 147.1% | -59.53% | 毕业事件全清 | instant_spike | market_maker_rhythm_pit |
| 量子 | `0x4fd661c094cee5fdbf461f814c2344ce17357777` | real_capture | 131.68% | 128.75% | -56.28% | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | instant_spike | mm_early_organic_momentum |
| Hooke | `0xf3be3196a5cdedac9e11a5052e7e48a320ad7777` | failed_stop_loss_reversal | -4.74% | 32.18% | -80.49% | 下跌止损B-短腿深跌全清 | pullback_relaunch | high_hold_retail |
| 美绵绵祥绵绵善绵绵 | `0xb065ff9a1092773070edb295cb665ed596497777` | real_capture | 211.38% | 505.66% | -83.49% | 收益100%止盈-回踩落袋1卡 + 毕业事件全清 | instant_spike | mm_early_organic_momentum |
| BOME | `0x396f7fbe81815b88f9e469d011dfe5bfd7b47777` | real_capture | 189.57% | 471.68% | -82.51% | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 + 毕业事件全清 | fast_ladder | mm_early_confirm |
| CARDS | `0x03a5df0cec593787cbf55b7bb47b1603060d7777` | real_capture | 133.89% | 212.55% | -83.24% | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 + 高点回撤锁利-即刻全清 | pullback_relaunch | mm_early_confirm |
| NIUNIU | `0x295339d688c22ac33ccd34f36175c9c7bc4e7777` | real_capture | 41.34% | 110.12% | -75.3% | 高点回撤锁利-即刻全清 | fast_ladder | market_maker_regular_pit |
| 币圈不打羊 | `0xd905eecd197349d92695504b7b70955b6e217777` | failed_stop_loss_reversal | -35.45% | -1.61% | -74.64% | 下跌止损A-趋势确认全清 | pullback_relaunch | high_hold_retail |
| 羊你一生 | `0x7533293b6f8ab7e38b017742e20c4e03911d7777` | failed_stop_loss_reversal | -5.19% | 6.63% | -84.77% | 断流止损-无成交超时55s全清（稀疏盘豁免：没热∧没人卖∧人少 → 120s） | pullback_relaunch | mm_early_organic_momentum |
| psyopcat | `0x3636b425cf1ae63b3460ded96566e5c65d2d7777` | failed_stop_loss_reversal | -32.99% | -1.09% | -76.01% | 高点回撤锁利-即刻全清 | pullback_relaunch | mm_early_organic_momentum |
| 吉祥羊 | `0x9f393c9f6906df84c3b3bae85333b32169727777` | sell_leg_truncated | 35.79% | 70.77% | -82.67% | 断流止损-无成交超时55s全清（稀疏盘豁免：没热∧没人卖∧人少 → 120s） | pullback_relaunch | mm_early_organic_momentum |
| 温暖小羊 | `0x2ff4aa9c15c80a16fcd01555892806f38eeb7777` | sell_leg_truncated | -6.31% | 78.81% | -81.76% | 高点回撤锁利-即刻全清 | pullback_relaunch | mm_early_confirm |
| 招财猫 | `0xae4040dc0fc1f5e199b2365b08635b8274c67777` | real_capture | 213.58% | 341.47% | -77.88% | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 | pullback_relaunch | mm_early_organic_momentum |
| BSC不打烊 | `0xdb8bbaa829c1bb72d66345946bb0f9d0a4327777` | sell_leg_truncated | 50.7% | 87.86% | -63.06% | 下跌止损A-趋势确认全清 | pullback_relaunch | high_hold_retail |
| nobodyinc | `0xad72518488bef11567e033c10ec529786fc87777` | sell_leg_truncated | -16.44% | 118.14% | -54.16% | 高点回撤锁利-即刻全清 | instant_spike | market_maker_regular_pit |
| BC | `0x20ea7020dc8ef4904134a293463ac6f71bed7777` | real_capture | 56.37% | 222.59% | -69.0% | 高点回撤锁利-即刻全清 | instant_spike | mm_early_organic_momentum |

## B 桶（有信号被门链拒）

共 39 只。逐只逐信号明细与条件值见 `findings/golden-dog.md` §1.2 或 `findings/golden-dog.json#bCases`。

| 代币 | 地址 | 最高涨幅% | 点型 | primaryArm | sole 臂 | 被拦信号 | 全部拦截臂 | 形态 |
|---|---|---:|---|---|---|---:|---|---|
| 祥祥美美善善 | `0x49966c09341957669dcd21532a3f891f3c6fffff` | 1325.37 | high_hold_retail | `high_hold_near_peak_high_cap` | — | 3 | high_hold_near_peak_high_cap,high_hold_holder_shrink,high_hold_60s_band,high_hold_thin_turnover | pullback_relaunch |
| PEPEOW | `0x8c378067c90994b731929f8dd76dce4abd8f7777` | 1191.35 | mm_early_confirm,market_maker_regular_pit | `mm_first_big_buy_blocks` | mm_first_big_buy_blocks | 3 | mm_first_big_buy_blocks,mm_fast_block_pull,mm_multi_wallet_bundle,mm_tail_quiet,mm_machine_net_buy_heavy,mm_pulse_leg | fast_ladder |
| NONCY | `0xc4e354f3d57c3f5efad58698def21b58b9337777` | 1165.08 | market_maker_regular_pit,high_hold_retail | `mm_fast_block_pull` | — | 3 | mm_fast_block_pull,mm_burst_then_dry,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_act15s_overheated,high_hold_thin_turnover,high_hold_holder_shrink,high_hold_gap90 | pullback_relaunch |
| 宫百万 | `0x9d74ec030bd14e1de82e1564c8732328989d7777` | 1141.67 | market_maker_regular_pit | `mm_low_block_liquidity` | — | 3 | mm_low_block_liquidity,mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_act15s_overheated,mm_pulse_leg,mm_reg_blk_net_buy_weak | fast_ladder |
| 祥祥美美善善 | `0x7bb9ade749fa6de6adb6e9c6817d021c2cd67777` | 1137.32 | market_maker_regular_pit,mm_early_confirm | `mm_double_giant_block` | — | 3 | mm_double_giant_block,mm_fast_block_pull,mm_exact_roundtrip,mm_big_block_buy,mm_reg_act15s_overheated,mm_burst_then_dry,mm_early_high_ath,mm_post_peak_dry | pullback_relaunch |
| 金符 | `0xa6be430441035aadb0d2e57c091a7d04b4eb7777` | 1128.4 | market_maker_regular_pit,high_hold_retail | `mm_holder_stall` | — | 6 | mm_holder_stall,mm_exact_roundtrip,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,high_hold_peak_dry,high_hold_mean180_premium,mm_pulse_leg,mm_machine_net_buy_heavy,high_hold_60s_band,high_hold_holder_shrink,mm_fast_block_pull | pullback_relaunch |
| BRRRRR | `0xf15e27d17351a1817fef895e6675b6bab1b07777` | 1128.02 | market_maker_regular_pit,high_momentum_cool_turnover | `mm_double_giant_block` | mm_early_low_exact_sell | 3 | mm_double_giant_block,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_fast_block_pull,mm_first_block_pump_fade,mm_early_low_exact_sell | instant_spike |
| 串子 | `0x6a84438a4b7551529669564022dff424ccd17777` | 1110.3 | high_hold_retail | `high_hold_peak_dry` | high_hold_peak_dry | 3 | high_hold_peak_dry,high_hold_mean180_premium,high_hold_60s_band,high_hold_holder_shrink,high_hold_sell_tick_heavy | pullback_relaunch |
| 建 | `0x937f51b3761b85176f4317157d7b5111a3207777` | 1083.91 | market_maker_regular_pit | `mm_notorious_holder` | — | 3 | mm_notorious_holder,mm_pulse_leg,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_reg_post_gap_buy_thin,mm_holder_recent4_weak | steady_climb |
| ZERODAY | `0xaf6c607cc11588837f56a43a39ffc7bdec9b7777` | 1081.3 | market_maker_regular_pit | `mm_multi_wallet_bundle` | — | 3 | mm_multi_wallet_bundle,mm_reg_act15s_overheated,mm_machine_net_buy_heavy,mm_fast_block_pull,mm_reg_post_gap_buy_thin | fast_ladder |
| 美绵绵祥绵绵善绵绵 | `0xbd3ae345835ed2e668373bcddac595c9511b7777` | 926.04 | mm_early_confirm,market_maker_regular_pit | `mm_notorious_holder` | — | 2 | mm_notorious_holder,mm_giant_buy_block,mm_double_giant_block,mm_early_high_ath,mm_multi_wallet_bundle,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated | instant_spike |
| GalaxyCoin | `0x83677d2895c4d735eac5c4fbb62ed998b194ffff` | 923.53 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_sell_tick_heavy,high_hold_ma60_deep_fall,high_hold_act90_heavy,high_hold_peak_dry | pullback_relaunch |
| 美善祥 | `0x774e0a50c38cc7b405fd46012b651a219a617777` | 920.52 | high_hold_retail | `high_hold_60s_band` | high_hold_60s_band,high_hold_thin_turnover | 2 | high_hold_60s_band,high_hold_thin_turnover | pullback_relaunch |
| BOUNTYLAUNCH | `0x5f262deb44c4d8ae133281c6578296cc00fe7777` | 917.57 | high_hold_retail | `high_hold_peak_dry` | — | 3 | high_hold_peak_dry,high_hold_60s_band,high_hold_holder_shrink,high_hold_gap90,high_hold_long_gap,high_hold_mean180_premium | pullback_relaunch |
| 1比特宇宙 | `0xa01c170840022fcf789baddde13f30e9b4a57777` | 899.05 | high_hold_retail | `high_hold_peak_dry` | high_hold_peak_dry | 3 | high_hold_peak_dry,high_hold_60s_band,high_hold_thin_turnover,high_hold_holder_shrink | pullback_relaunch |
| 福咩咩 | `0x88d10602b22f49245f0147efd7bfd1dacce14444` | 845.49 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_sell_tick_heavy,stuffing_gate,high_hold_peak_dry | pullback_relaunch |
| Devbuy | `0x870724bf35cd8c773b619e29d95b9b1566327777` | 833.89 | high_hold_retail,market_maker_late_pit | `high_hold_60s_band` | high_hold_peak_dry | 4 | high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_act90_heavy,mm_exact_roundtrip,mm_top2_bundle_hold_low,high_hold_peak_dry,high_hold_thin_turnover | pullback_relaunch |
| Privacymaxxing | `0xa54a73173d35986a8b77f3273c3fa28434e67777` | 817.61 | high_hold_retail | `high_hold_peak_dry` | — | 3 | high_hold_peak_dry,high_hold_sell_tick_heavy,high_hold_60s_band,high_hold_act90_heavy | pullback_relaunch |
| ONE | `0x2d0d1a9374a3e46ca9ee53ab8c28ba5bdd1c7777` | 812.66 | market_maker_regular_pit | `mm_holder_recent4_weak` | — | 3 | mm_holder_recent4_weak,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,mm_heavy_sell_pressure,mm_pulse_leg,mm_reg_post_gap_buy_thin | instant_spike |
| KATAKANA | `0xcaa0386fe5553bf5385888ae3ce1bb86a6b27777` | 805.92 | high_hold_retail | `high_hold_peak_dry` | — | 3 | high_hold_peak_dry,high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_act90_heavy | pullback_relaunch |
| 三阳开泰 | `0x2c1aab2c81b283c58d7c84def3fb9d7d1389ffff` | 715.89 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_act90_heavy | pullback_relaunch |
| SpaceChip | `0x06b2af596ffdefd98c4292990244f2907b4f7777` | 703.72 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_act90_heavy | pullback_relaunch |
| 笨笨 | `0x2b457029a3e06fa619b84a5ef97a2e5128bf7777` | 695.57 | high_hold_retail | `high_hold_60s_band` | high_hold_near_peak_high_cap | 3 | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_near_peak_high_cap,high_hold_mean180_premium | pullback_relaunch |
| 烤了熊 | `0x4c8382a3b1caba4e072b2ae9aaa533be521b7777` | 685.69 | high_hold_retail | `high_hold_peak_dry` | — | 3 | high_hold_peak_dry,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_ma60_deep_fall,high_hold_60s_band,high_hold_act90_heavy | fast_ladder |
| 善绵绵 | `0x72cf4057aeebcf1af0d9dec0b44e5436864cffff` | 661.5 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_mean180_premium,high_hold_gap90,stuffing_gate,high_hold_holder_shrink,high_hold_thin_turnover | pullback_relaunch |
| 我踏羊来了 | `0x34445d3e72b594bcbb9724cd9b8d5997fc227777` | 654.41 | high_hold_retail | `high_hold_peak_dry` | — | 3 | high_hold_peak_dry,high_hold_long_gap,high_hold_thin_roundtrip,high_hold_gap90,high_hold_thin_turnover | pullback_relaunch |
| 羊羊得亿 | `0x6f9dbe90d3e02c06aa7db89b4d0dbe7b35184444` | 633.14 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_mean180_premium,high_hold_gap90,high_hold_ma60_deep_fall | slow_heat |
| NPC | `0x83c4686c98ca07a0b1f7d6b31ae436488185ffff` | 619.5 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_near_peak_high_cap,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_ma60_deep_fall | fast_ladder |
| 人生不打羊 | `0xd31e43089f86bee42f3fbd9663dd8cefd9717777` | 619.32 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_thin_roundtrip,high_hold_gap90,high_hold_sell_tick_heavy,high_hold_ma60_deep_fall | steady_climb |
| 我不打羊 | `0x589c2d7f4bfd928195b070b8d9b57a6167237777` | 612.28 | high_hold_retail | `high_hold_long_gap` | — | 3 | high_hold_long_gap,high_hold_thin_roundtrip,high_hold_gap90,high_hold_sell_tick_heavy | pullback_relaunch |
| FOS | `0xbf72f2c35c4b11a7b591aa66d54cd4595c5a7777` | 597.4 | market_maker_regular_pit,high_hold_retail,mm_early_confirm | `mm_notorious_holder` | — | 7 | mm_notorious_holder,mm_double_giant_block,mm_multi_wallet_bundle,mm_big_block_buy,mm_dev_partial_sell,mm_machine_net_buy_heavy,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,high_hold_holder_shrink,high_hold_sell_tick_heavy,mm_heavy_sell_pressure,high_hold_peak_dry,high_hold_60s_band,high_hold_thin_turnover,mm_early_high_ath | fast_ladder |
| 몰티즈 | `0x72765abf9d8e333ad22bf6d220664b6799087777` | 591.78 | high_hold_retail | `high_hold_holder_shrink` | — | 2 | high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_60s_band,high_hold_ma60_deep_fall | pullback_relaunch |
| 未央央 | `0x421505b0319bd66750307a911bf506df4ead7777` | 552.53 | high_hold_retail | `high_hold_60s_band` | high_hold_gap90 | 3 | high_hold_60s_band,high_hold_gap90,high_hold_peak_dry | pullback_relaunch |
| OI | `0xfa7fdffb86a2d22c135d69b568f0195154bc7777` | 546.07 | market_maker_regular_pit,high_hold_retail | `mm_pulse_leg` | high_hold_60s_band | 6 | mm_pulse_leg,mm_big_block_buy,mm_machine_net_buy_heavy,mm_reg_act15s_overheated,mm_fast_block_pull,high_hold_ma60_deep_fall,high_hold_act90_heavy,high_hold_60s_band | instant_spike |
| Intismeran | `0x2d1421c73f164b6a402c24c645e55cb3ca497777` | 532.11 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_thin_turnover,high_hold_holder_shrink,high_hold_sell_tick_heavy | pullback_relaunch |
| ONE | `0x3160de2203470e41e10e4df84272d75c4e6a7777` | 523.18 | market_maker_regular_pit,high_hold_retail,mm_early_confirm | `mm_double_giant_block` | — | 7 | mm_double_giant_block,mm_burst_then_dry,mm_holder_stall,mm_exact_roundtrip,mm_big_block_buy,mm_low_block_liquidity,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_peak_dry,high_hold_mean180_premium,mm_pulse_leg,mm_reg_post_gap_buy_thin,mm_post_peak_dry,mm_holder_fast_drawdown_rebound | choppy_wave |
| 我在北京 | `0x3679d962fee8f06deeab175a0f760e522b3e7777` | 512.73 | high_hold_retail,mm_early_organic_momentum,market_maker_regular_pit,high_momentum_cool_turnover | `high_hold_peak_dry` | mm_giant_buy_block | 9 | high_hold_peak_dry,high_hold_holder_shrink,high_hold_sell_tick_heavy,mm_giant_buy_block,high_hold_60s_band,mm_heavy_sell_pressure,mm_double_giant_block,mm_big_buyer_dumping,mm_burst_then_dry,mm_holder_stall,mm_big_block_buy,mm_holder_recent4_weak,mm_reg_blk_net_buy_weak,mm_reg_act15s_overheated,high_hold_ma60_deep_fall | fast_ladder |
| 🛡️ | `0x356077f114cb353b75418a3ae5371be085fbffff` | 511.79 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_mean180_premium,high_hold_act90_heavy,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_sell_tick_heavy | fast_ladder |
| NARRATIVE | `0xa0e5f543b06b3d6141046515f886dca95e6b7777` | 501.97 | high_hold_retail | `high_hold_60s_band` | — | 3 | high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_act90_heavy,high_hold_ma60_deep_fall,high_hold_holder_shrink | slow_heat |

## D3 桶（零信号）

共 24 只，全部 replayHits=[]。

| 代币 | 地址 | 最高涨幅% | 形态 | 活跃度细分 | 首60s 笔/买BNB/钱包 | 见顶s | tickCount |
|---|---|---:|---|---|---|---:|---:|
| TWO | `0x14eb8864d4a84a9bdf41e0fd05fd35a693f3ffff` | 1349.49 | 回调后再启动（多段拉升） | mid_high_pullback | 38/9.28/35 | 2924 | 1866 |
| 喜气洋洋 | `0x79da8e49da3c4068c633404947e56c7151ed4444` | 1317.25 | 回调后再启动（多段拉升） | low_activity_pullback | 1/0.26/1 | 74060 | 640 |
| 你放羊过来 | `0xce257a2d3af5b854c918781309bb57e1bff47777` | 1169.11 | 快速阶梯拉升 | high_activity_spike_ladder | 103/11.73/62 | 211 | 662 |
| 恩皮西 | `0xb4230d77bc9b3c520e7fe7dbf6144832c19a7777` | 1163.44 | 慢热低早期活跃（长时爬升） | low_activity_slow_heat | 5/0.15/3 | 833 | 420 |
| SFM | `0xd7ab9513476ec7f2a27b1d5965ddcfe771637777` | 1148.8 | 快速阶梯拉升 | high_activity_spike_ladder | 50/6.84/38 | 221 | 346 |
| 美祥善 | `0xf6e92c8e808979bbc470f3d0dd54f29b2e7a7777` | 1122.04 | 首2分钟急拉见顶 | high_activity_spike_ladder | 145/30.05/92 | 10 | 145 |
| 咩咩羊 | `0xf131160fdce2b0e6a6c4196177fcad5f6a837777` | 1109.31 | 回调后再启动（多段拉升） | low_activity_pullback | 10/0.95/7 | 26611 | 568 |
| 火羊 | `0xa453df7cb863a9422746f63c2b6fda89967a7777` | 1109.18 | 慢热低早期活跃（长时爬升） | low_activity_slow_heat | 1/0.0/1 | 982 | 175 |
| 未央央 | `0x5e1885efd9bce971afee71c1300419abb2e57777` | 1051.47 | 回调后再启动（多段拉升） | mid_high_pullback | 71/3.11/30 | 20233 | 8929 |
| YZ | `0x8b03369ced70662b26b06cbf5f771e00b2e67777` | 1049.72 | 首2分钟急拉见顶 | high_activity_spike_ladder | 105/16.66/103 | 30 | 105 |
| 绵绵吉祥喜气洋洋 | `0x1ecb62fa38df6f2d7fbf08d4b8c2bd8044ff7777` | 1010.45 | 回调后再启动（多段拉升） | low_activity_pullback | 12/4.21/9 | 61652 | 418 |
| 春晚不打羊 | `0xe413ef33afae62b434cdb5c1435ac69bc82c7777` | 991.34 | 回调后再启动（多段拉升） | low_activity_pullback | 1/0.0/1 | 159623 | 4125 |
| 美绵绵祥绵绵善绵绵 | `0x0ca370ec2eb339e9e6b98be18f8b1382642c7777` | 922.31 | 首2分钟急拉见顶 | high_activity_spike_ladder | 9/1.3/7 | 105 | 63 |
| 像素谷 | `0xd03c0244975e27a9cdf1f58f11b8c9ac9f027777` | 910.67 | 回调后再启动（多段拉升） | low_activity_pullback | 1/1.0/1 | 143409 | 613 |
| RSG | `0x79ac9945818c63654fa860f199ff0814de167777` | 850.03 | 慢热低早期活跃（长时爬升） | low_activity_slow_heat | 2/1.2/2 | 55284 | 190 |
| K线上羊 | `0xf36eaafe8d5150d2f3d3bdeb6a92ceebc1637777` | 752.99 | 首2分钟急拉见顶 | high_activity_spike_ladder | 58/17.14/56 | 15 | 58 |
| PI | `0x343bf4189679f77a0a507e3a76f7a4b5ecef7777` | 746.27 | 快速阶梯拉升 | high_activity_spike_ladder | 75/10.69/40 | 134 | 285 |
| 祥绵绵 | `0xd257a47be9b7c7534573b5191863364e18487777` | 737.9 | 稳步爬升 | mid_high_steady | 19/0.25/16 | 11648 | 9183 |
| 最牛逼的不打羊 | `0x6d2d51e04fa66b92267273fb32ef8d5d29ea7777` | 726.23 | 回调后再启动（多段拉升） | mid_high_pullback | 56/0.78/25 | 48393 | 30340 |
| 美祥善 | `0x045556c6b2444e16387ea75065f4de24e0cc7777` | 652.95 | 首2分钟急拉见顶 | high_activity_spike_ladder | 139/26.96/76 | 15 | 139 |
| 春晚不打羊 | `0x25c7b164fb515490ce7fb5647b5406386cc27777` | 551.83 | 慢热低早期活跃（长时爬升） | low_activity_slow_heat | 1/0.0/1 | 65046 | 594 |
| 领头羊 | `0xbf9efbf34f06b82bde896f59cdb29468a4e97777` | 542.41 | 回调后再启动（多段拉升） | low_activity_pullback | 4/0.18/4 | 186761 | 1377 |
| 善绵绵 | `0x8c404241312bcb2bad68033f26403472d07d7777` | 537.93 | 慢热低早期活跃（长时爬升） | low_activity_slow_heat | 2/1.03/2 | 1147 | 787 |
| 薅羊毛 | `0xc5dbaea572235704c91dc2dc008912c1a2417777` | 532.42 | 稳步爬升 | mid_high_steady | 45/2.06/23 | 3616 | 8139 |

## 形态扫描分布

- summary: {"total": 81, "byShape": {"pullback_relaunch": 41, "fast_ladder": 14, "slow_heat": 7, "instant_spike": 14, "steady_climb": 4, "choppy_wave": 1}, "byBucketShape": {"D:pullback_relaunch": 9, "B:pullback_relaunch": 22, "B:fast_ladder": 8, "D:fast_ladder": 3, "D:slow_heat": 5, "A:fast_ladder": 3, "A:pullback_relaunch": 10, "B:instant_spike": 4, "A:instant_spike": 5, "D:instant_spike": 5, "B:steady_climb": 2, "D:steady_climb": 2, "B:slow_heat": 2, "B:choppy_wave": 1}, "failed": 0}
