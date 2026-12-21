# 已有 pointType 门/因子误伤审计（gate-injury-scan）

- 生成时间：2026-12-21T06:49:16.636Z
- 输入：strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w0.jsonl.gz, strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w1.jsonl.gz, strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w2.jsonl.gz, strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w3.jsonl.gz, strategy-loop-runs/loop-20261221-0635Z/audit/audit-0635-w4.jsonl.gz
- 统计：records=2413，blocked=2351，arms=17，高误伤嫌疑信号=916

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

## 高误伤嫌疑信号样例（ret300 正 / max600≥100）
| 窗口 | pointType | 票 | 信号 | sole | 拦截臂 | ret300 | max600 |
|---|---|---|---|---|---|---:|---:|
| w3 | high_hold_retail | 夯 0xecc4de4955430cd5239e25c48d617af9199e7777 | 4ee4126f-0e3f-494e-bdac-578abbcc6394 | true | high_hold_peak_dry | 460.072 | 460.072 |
| w3 | high_hold_retail | 我们 0x2a80053e85f6ab91a86fabb67e183044a4cd7777 | 943b63c0-d62d-4875-9cda-0966ed747708 | true | high_hold_act90_heavy | 404.622 | 404.622 |
| w3 | high_hold_retail | 早安暴富 0x12e0d5e4df69dfbadadc37d9576c97e9dcfe7777 | e7376c44-a3ea-44f3-8056-c2f8b6003a4c | false | high_hold_ma60_deep_fall,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_anchor_whale_buy | 350.564 | 350.564 |
| w4 | high_hold_retail | PQSH 0x3f357c40f5d23ccc4fd02446a02e33b816ff7777 | 24bcda79-e34c-4c46-bb61-f024206f82f9 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_anchor_whale_buy | 334.449 | 334.449 |
| w3 | high_hold_retail | 早安暴富 0x12e0d5e4df69dfbadadc37d9576c97e9dcfe7777 | cb615d5a-580c-47bb-a0fd-47814a2dab16 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_anchor_whale_buy,high_hold_net_buy_negative | 329.068 | 329.068 |
| w3 | high_hold_retail | 我们 0x2a80053e85f6ab91a86fabb67e183044a4cd7777 | e1b4590f-ca38-4ae2-8c20-4e6cd52c3991 | false | high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_act90_heavy,high_hold_anchor_whale_buy | 315.06 | 315.06 |
| w4 | high_hold_retail | PQSH 0x3f357c40f5d23ccc4fd02446a02e33b816ff7777 | d8b84b2a-1311-49ef-90aa-09a0f6d83ed7 | false | high_hold_60s_band,high_hold_holder_shrink,high_hold_act90_heavy,high_hold_anchor_whale_buy | 305.873 | 305.873 |
| w3 | high_hold_retail | 早安暴富 0x12e0d5e4df69dfbadadc37d9576c97e9dcfe7777 | f45d6578-2815-45c6-a26b-fdd989cc5190 | false | high_hold_60s_band,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_anchor_whale_buy | 284.002 | 284.002 |
| w1 | high_hold_retail | GalaxyCoin 0x83677d2895c4d735eac5c4fbb62ed998b194ffff | 8725acd9-2b8e-4ada-915d-6e7cf42ecb62 | false | high_hold_60s_band,high_hold_sell_tick_heavy,high_hold_net_buy_negative | 275.814 | 369.131 |
| w3 | high_hold_retail | 羊高 0xb49274723d24e650e86252ff98129b63e79b7777 | e83d9e31-956a-46ec-89b6-ed4f7ac6a8d4 | false | high_hold_60s_band,high_hold_sybil_cluster_overhang | 220.999 | 299.838 |
| w4 | high_hold_retail | QI 0x1786cf07cfa60aa0591f27ecec12ac2cd9937777 | b0375c4b-4b37-41c2-96a8-20956f5dc6fb | false | high_hold_act90_heavy,high_hold_anchor_whale_buy | 219.866 | 219.866 |
| w1 | high_hold_retail | PIGGYBANK 0x47cc2f989849987855c8eacbb9c134ba51977777 | 5f4bca3c-4623-4a98-9dcb-ae23938062c3 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_act90_heavy,high_hold_anchor_whale_buy,high_hold_net_buy_negative,stuffing_gate | 213.412 | 224.471 |
| w4 | high_hold_retail | Alice Smith 0x06972eb1b38538a4df8fa4e6cef1382d89fb7777 | e1cb3823-782a-4157-8853-0f66c69c45cc | false | high_hold_60s_band,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_net_buy_negative | 199.918 | 199.918 |
| w3 | high_hold_retail | lingdex 0x141729106d56068dd4f8b3f74f8c8c64703e7777 | ca698fb4-bb34-452b-8dc3-b56e122d3c65 | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_act90_heavy,high_hold_anchor_whale_buy | 190.61 | 190.61 |
| w4 | high_hold_retail | 悟空 0x0ab913e1282818b70a5576f463f7a3b178537777 | 2c464a79-9bd8-4f8c-b11c-237dcfac91af | false | high_hold_60s_band,high_hold_sell_tick_heavy,high_hold_net_buy_negative | 184.873 | 220.103 |
| w0 | high_hold_retail | 树懒 0x004646adf281376c3eede8558fc68cea16747777 | 74de06ca-fb61-4c23-8800-6702c518fb98 | false | high_hold_sell_tick_heavy,high_hold_anchor_whale_buy,stuffing_gate | 180.362 | 266.333 |
| w2 | high_hold_retail | 羊羊得亿 0x6f9dbe90d3e02c06aa7db89b4d0dbe7b35184444 | 0375ce6d-e927-49e7-a230-4aa464ff5839 | false | high_hold_60s_band,high_hold_gap90,high_hold_anchor_whale_buy | 172.323 | 244.53 |
| w3 | high_hold_retail | GPU 0x3db2e10cb214d551622df5ace7e0f765f5a27777 | 3ac90cf0-7340-4fec-897d-fa3b245e96b1 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_net_buy_negative | 165.394 | 194.987 |
| w4 | high_hold_retail | 悟空 0x0ab913e1282818b70a5576f463f7a3b178537777 | 891e8bc3-9a14-4cd9-b03a-3c60504d324f | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_sell_tick_heavy | 163.288 | 186.224 |
| w4 | high_hold_retail | DJUNGELSKOG 0x426b644324b29862238fb8a840df0534df127777 | 5b53acd2-8972-4655-a720-864daa96cd22 | true | high_hold_mean180_premium | 150.778 | 161.207 |
| w3 | high_hold_retail | 모두아이 0x114d91a753055e78658efe74429caa8d25207777 | aa40600b-524a-4847-a333-d54dda9df668 | false | high_hold_long_gap,high_hold_60s_band,high_hold_near_peak_high_cap,high_hold_act90_heavy | 149.394 | 440.496 |
| w0 | high_hold_retail | Ultimate 0x5eb465bf1c380245ae9c415272043245a03e7777 | d436c18e-2494-4f05-aae3-0519ce6d3634 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_gap90,high_hold_act90_heavy | 149.383 | 194.619 |
| w2 | high_hold_retail | MoonCoin 0xe927a4375d0c9e04a36692bbc4b73fafc5957777 | c720eccd-39ec-47a5-8f40-61a981bfd90e | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_gap90 | 146.674 | 244.509 |
| w4 | high_hold_retail | 짤코인 0x94ae7c0321754bb3b6cfcc3305cef7b751ff7777 | ebe5cbb3-12c4-4987-bd73-e618a8b9de1d | false | high_hold_long_gap,high_hold_gap90 | 146.203 | 189.612 |
| w1 | high_hold_retail | ZecPad 0x4f7ded63c808ec9a08a37407f367e1b9fd4e4444 | 5051f33a-de15-4aa3-b762-8ca4270ab292 | false | high_hold_peak_dry,high_hold_60s_band,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_net_buy_negative | 131.773 | 181.304 |
| w1 | high_hold_retail | WAJ 0xd4ff7c3292af3868c9c12077481fbb9f20acffff | 1d19a0b4-26b2-4d5c-a98c-3f02d44d84e9 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_act90_heavy,high_hold_anchor_whale_buy,high_hold_net_buy_negative | 126.428 | 256.029 |
| w0 | high_hold_retail | SOMA 0xbea372d5baa3b5b35813e0a8a3dab7db51267777 | 45e7710f-9271-48d1-bddb-e0b6d0af03d0 | true | high_hold_peak_dry | 126.392 | 196.91 |
| w3 | high_hold_retail | Modu-i 0x10a24ea7b5663800946754fc85215f35f91e7777 | 558efae6-1cb9-418c-96ac-f12697445c3c | false | high_hold_peak_dry,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_anchor_whale_buy,high_hold_net_buy_negative | 125.799 | 200.218 |
| w3 | high_hold_retail | 모두아이 0x114d91a753055e78658efe74429caa8d25207777 | 8df6183a-694e-4eb1-a422-6c7e41093dac | false | high_hold_long_gap,high_hold_mean180_premium,high_hold_near_peak_high_cap | 124.449 | 411.696 |
| w3 | high_hold_retail | BINYA 0xd37646a2a4430bd67db90fef6e3ef65ee7888888 | c703118e-2faf-49d8-bc66-d90e8c2a1b8c | false | high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_net_buy_negative | 124.298 | 156.957 |
| w1 | high_hold_retail | CHEPE 0x3b18f717f1156195aa1eb34993d0521e6d657777 | 4778c941-af01-43c5-acbb-087d5200c676 | false | high_hold_mean180_premium,high_hold_gap90,high_hold_sell_tick_heavy,high_hold_act90_heavy | 124.1 | 152.998 |
| w1 | high_hold_retail | 一只羊 0x5f4678fa113498893ca115426903a2b3a5187777 | 318ff0d8-b893-401e-8ec9-8da5def209ef | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_anchor_whale_buy | 124.019 | 146.288 |
| w4 | high_hold_retail | 짤코인 0x94ae7c0321754bb3b6cfcc3305cef7b751ff7777 | ae005410-fbe5-46d5-901d-20a1231c8edb | false | high_hold_long_gap,high_hold_mean180_premium,high_hold_gap90 | 123.974 | 143.854 |
| w1 | high_hold_retail | PIGGYBANK 0x47cc2f989849987855c8eacbb9c134ba51977777 | 31519afe-6a80-46c9-b728-1742200c18ef | false | high_hold_60s_band,stuffing_gate | 122.509 | 176.082 |
| w1 | high_hold_retail | ZecPad 0x4f7ded63c808ec9a08a37407f367e1b9fd4e4444 | 276f5912-2e3c-4a02-a75e-b50a6ac32351 | false | high_hold_peak_dry,high_hold_60s_band,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_net_buy_negative | 122.464 | 181.772 |
| w4 | high_hold_retail | TOAD 0x1dc9e507da4188a774f0c4e05f3d0ef236faffff | bd21fca6-f1b9-4a9e-be1b-501f3cbc21a8 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_net_buy_negative | 120.994 | 439.213 |
| w2 | high_hold_retail | MoonCoin 0xe927a4375d0c9e04a36692bbc4b73fafc5957777 | 71e10f28-7e23-45f8-9fbb-c27f539b38f4 | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_gap90 | 120.721 | 199.559 |
| w0 | high_hold_retail | MUSK1000 0x0bed4a1526828af84be4be6a08cd8506af7f7777 | 785c30a7-fffb-4537-8f09-a18bac8c9cc3 | false | high_hold_long_gap,high_hold_thin_turnover | 118.622 | 226.642 |
| w0 | high_hold_retail | Dariolong 0xf08495a399fa692b2aabfb9ab3c486d3b0597777 | 568f222d-d809-4b0c-958e-67250b1d0812 | false | high_hold_peak_dry,high_hold_mean180_premium,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_anchor_whale_buy | 116.738 | 116.738 |
| w0 | high_hold_retail | SOMA 0xbea372d5baa3b5b35813e0a8a3dab7db51267777 | 2bac6a98-27e0-4fd4-941c-776ce5a5ffcc | true | high_hold_peak_dry | 116.46 | 150.191 |
| w1 | high_hold_retail | ZecPad 0x4f7ded63c808ec9a08a37407f367e1b9fd4e4444 | 49b32365-1afb-4f91-be9a-3c83f0fbe4c1 | false | high_hold_peak_dry,high_hold_mean180_premium,high_hold_thin_turnover,high_hold_holder_shrink,high_hold_net_buy_negative | 116.025 | 160.209 |
| w1 | high_hold_retail | CHEPE 0x3b18f717f1156195aa1eb34993d0521e6d657777 | 16deba7a-7f16-45c2-881c-ab399285504b | false | high_hold_60s_band,high_hold_gap90,high_hold_sell_tick_heavy | 115.652 | 215.855 |
| w0 | high_hold_retail | Dariolong 0xf08495a399fa692b2aabfb9ab3c486d3b0597777 | 7e957358-bbf5-45d6-812f-8a265d85851c | false | high_hold_60s_band,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_net_buy_negative | 112.164 | 151.817 |
| w3 | high_hold_retail | 六六 0xb55dcd5425fe1a7388d46e40d50e0b2abad37777 | 25ecbb59-6b9c-4574-a55f-800eecb55989 | false | high_hold_mean180_premium,high_hold_anchor_whale_buy | 110.181 | 149.507 |
| w4 | high_hold_retail | 🧲 0x402d4b9a5bfa965416fcb56cf8a205ba60eb7777 | d934c23c-2091-4a74-b322-3e48d697d568 | true | high_hold_sybil_cluster_overhang | 108.778 | 177.132 |
| w4 | high_hold_retail | 老吴 0xf9d289654822355e20d5dacb303bda7198097777 | bfe726b5-c19e-4c19-bfb6-7e1c52f25812 | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_anchor_whale_buy,stuffing_gate | 107.955 | 171.532 |
| w1 | high_hold_retail | KATAKANA 0xcaa0386fe5553bf5385888ae3ce1bb86a6b27777 | 3f5509b4-8904-43a2-a4c1-0f6a59e0e98b | false | high_hold_ma60_deep_fall,high_hold_act90_heavy,high_hold_anchor_whale_buy | 105.694 | 235.608 |
| w4 | high_hold_retail | 悟空 0x0ab913e1282818b70a5576f463f7a3b178537777 | df2f25e9-35ce-4b09-8e32-919460d21671 | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_sell_tick_heavy | 105.437 | 136.279 |
| w3 | high_hold_retail | 六六 0xb55dcd5425fe1a7388d46e40d50e0b2abad37777 | 629ea79c-3780-495e-a4af-cbc2ee62da38 | false | high_hold_60s_band,high_hold_anchor_whale_buy | 105.01 | 159.427 |
| w3 | high_hold_retail | 凌不婉 0x27042dd19914f4fe7a64056bf9bcaaafbe437777 | cb5bded9-a0d0-4bea-bb74-b19b9dc94a8c | false | high_hold_long_gap,high_hold_gap90 | 104.283 | 177.7 |

## 说明与红线
- 误伤嫌疑分（injurySuspectScore）仅用于排序线索，不是放行/拆门裁决；须结合核心样本、逐窗（近期优先）、sole/多臂、机制与全局 A/B 验证。
- ret300/max600 为信号反事实前瞻收益（audit 口径）；被拦信号数量大且 ret300 均值正/大涨幅样例多 => 该门/阈值可能有误伤，进入「放宽阈值 / 拆门 / 豁免分支」候选评估。
- 被多臂共同拦的信号（multiSignals）不能单独归因给某一臂；拆臂前须做 sole / primary / 多臂拆分与去掉本臂后仍被谁拦的核验。
- 近期窗口优先（w0/w1）；旧窗好不能抵消近期退化；任何候选仍必须进入 skeptic pre_ab + 全局五窗 A/B（不是只跑金狗或子集）。
