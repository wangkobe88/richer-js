# 已有 pointType 门/因子误伤审计（gate-injury-scan）

- 生成时间：2026-12-21T02:52:37.790Z
- 输入：strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w0.jsonl.gz, strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w1.jsonl.gz, strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w2.jsonl.gz, strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w3.jsonl.gz, strategy-loop-runs/loop-20261221-0237Z/audit/audit-0237-w4.jsonl.gz
- 统计：records=2411，blocked=2339，arms=16，高误伤嫌疑信号=920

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

## 高误伤嫌疑信号样例（ret300 正 / max600≥100）
| 窗口 | pointType | 票 | 信号 | sole | 拦截臂 | ret300 | max600 |
|---|---|---|---|---|---|---:|---:|
| w3 | high_hold_retail | 夯 0xecc4de4955430cd5239e25c48d617af9199e7777 | d806dd4f-a049-4530-8f88-2d1d565cad20 | true | high_hold_peak_dry | 460.072 | 460.072 |
| w3 | high_hold_retail | 我们 0x2a80053e85f6ab91a86fabb67e183044a4cd7777 | 5d8fc468-fd41-4b8f-b690-c2d48b2a618f | true | high_hold_act90_heavy | 404.622 | 404.622 |
| w3 | high_hold_retail | 早安暴富 0x12e0d5e4df69dfbadadc37d9576c97e9dcfe7777 | d0abc3bd-f369-49a4-bfb9-5db7d6d3da7b | false | high_hold_ma60_deep_fall,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_anchor_whale_buy | 350.564 | 350.564 |
| w3 | high_hold_retail | PQSH 0x3f357c40f5d23ccc4fd02446a02e33b816ff7777 | 7704cc32-a0da-4fc4-8776-f95da2c43798 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_anchor_whale_buy | 334.449 | 334.449 |
| w3 | high_hold_retail | 早安暴富 0x12e0d5e4df69dfbadadc37d9576c97e9dcfe7777 | 07856372-c79c-4be1-99dc-7b0d018fcdaf | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_anchor_whale_buy,high_hold_net_buy_negative | 329.068 | 329.068 |
| w3 | high_hold_retail | 我们 0x2a80053e85f6ab91a86fabb67e183044a4cd7777 | c3616e56-6c5b-42c3-a438-9c501cf947cd | false | high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_act90_heavy,high_hold_anchor_whale_buy | 315.06 | 315.06 |
| w3 | high_hold_retail | PQSH 0x3f357c40f5d23ccc4fd02446a02e33b816ff7777 | f13e0b8a-3925-483a-af09-50788b8ca66f | false | high_hold_60s_band,high_hold_holder_shrink,high_hold_act90_heavy,high_hold_anchor_whale_buy | 305.873 | 305.873 |
| w3 | high_hold_retail | 早安暴富 0x12e0d5e4df69dfbadadc37d9576c97e9dcfe7777 | fd317caa-73fe-4de3-80bd-c24888b81f40 | false | high_hold_60s_band,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_anchor_whale_buy | 284.002 | 284.002 |
| w1 | high_hold_retail | GalaxyCoin 0x83677d2895c4d735eac5c4fbb62ed998b194ffff | e181f337-c61f-4cf0-b85f-c1af816f5203 | false | high_hold_60s_band,high_hold_sell_tick_heavy,high_hold_net_buy_negative | 275.814 | 369.131 |
| w3 | high_hold_retail | 羊高 0xb49274723d24e650e86252ff98129b63e79b7777 | 55077d23-8504-4486-a36f-29edc3dc7e23 | true | high_hold_60s_band | 220.999 | 299.838 |
| w3 | high_hold_retail | QI 0x1786cf07cfa60aa0591f27ecec12ac2cd9937777 | 3ca0f90a-d3ba-404c-91b9-03afd96d6a7e | false | high_hold_act90_heavy,high_hold_anchor_whale_buy | 219.866 | 219.866 |
| w1 | high_hold_retail | PIGGYBANK 0x47cc2f989849987855c8eacbb9c134ba51977777 | 31208e4e-03f8-4558-8b93-7c9ae21528e4 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_act90_heavy,high_hold_anchor_whale_buy,high_hold_net_buy_negative,stuffing_gate | 213.412 | 224.471 |
| w4 | high_hold_retail | Alice Smith 0x06972eb1b38538a4df8fa4e6cef1382d89fb7777 | d4d217b4-d91a-4e57-ac1f-7cf6f22253a3 | false | high_hold_60s_band,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_net_buy_negative | 199.918 | 199.918 |
| w3 | high_hold_retail | lingdex 0x141729106d56068dd4f8b3f74f8c8c64703e7777 | 7cbccd18-ae66-4590-b3b6-e714578089d2 | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_act90_heavy,high_hold_anchor_whale_buy | 190.61 | 190.61 |
| w4 | high_hold_retail | 悟空 0x0ab913e1282818b70a5576f463f7a3b178537777 | 1f996f17-fdf8-4b04-ad1f-77ef3243d97d | false | high_hold_60s_band,high_hold_sell_tick_heavy,high_hold_net_buy_negative | 184.873 | 220.103 |
| w2 | high_hold_retail | 羊羊得亿 0x6f9dbe90d3e02c06aa7db89b4d0dbe7b35184444 | ca465834-a3f3-4775-a3f4-764e340877ea | false | high_hold_60s_band,high_hold_gap90,high_hold_anchor_whale_buy | 172.323 | 244.53 |
| w3 | high_hold_retail | GPU 0x3db2e10cb214d551622df5ace7e0f765f5a27777 | e83d75c5-4671-48de-aec4-cfa403f8ef43 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_net_buy_negative | 165.394 | 194.987 |
| w4 | high_hold_retail | 悟空 0x0ab913e1282818b70a5576f463f7a3b178537777 | 634b53bb-d752-4d96-9d85-87459000d116 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_sell_tick_heavy | 163.288 | 186.224 |
| w4 | high_hold_retail | DJUNGELSKOG 0x426b644324b29862238fb8a840df0534df127777 | f002d608-5f75-43ba-97f5-20d0e382ccc0 | true | high_hold_mean180_premium | 150.778 | 161.207 |
| w3 | high_hold_retail | 모두아이 0x114d91a753055e78658efe74429caa8d25207777 | d2d9f31c-8c89-4df6-b3a1-02267e7b1f92 | false | high_hold_long_gap,high_hold_60s_band,high_hold_near_peak_high_cap,high_hold_act90_heavy | 149.394 | 440.496 |
| w0 | high_hold_retail | Ultimate 0x5eb465bf1c380245ae9c415272043245a03e7777 | a516c58f-3812-461e-9a3f-c973bebfef5b | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_gap90,high_hold_act90_heavy | 149.383 | 194.619 |
| w2 | high_hold_retail | MoonCoin 0xe927a4375d0c9e04a36692bbc4b73fafc5957777 | b12969eb-2a8d-4b7a-b92b-bc567db9187d | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_gap90 | 146.674 | 244.509 |
| w4 | high_hold_retail | 짤코인 0x94ae7c0321754bb3b6cfcc3305cef7b751ff7777 | cc0bb401-fb69-4ba4-baf9-c1056d4f843e | false | high_hold_long_gap,high_hold_gap90 | 146.203 | 189.612 |
| w1 | high_hold_retail | ZecPad 0x4f7ded63c808ec9a08a37407f367e1b9fd4e4444 | cc91d467-f04c-44ea-9f30-481ea10c5643 | false | high_hold_peak_dry,high_hold_60s_band,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_net_buy_negative | 131.773 | 181.304 |
| w0 | high_hold_retail | WAJ 0xd4ff7c3292af3868c9c12077481fbb9f20acffff | 392e5b0d-17c9-4ab6-b396-2f144b5e686c | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_act90_heavy,high_hold_anchor_whale_buy,high_hold_net_buy_negative | 126.428 | 256.029 |
| w0 | high_hold_retail | SOMA 0xbea372d5baa3b5b35813e0a8a3dab7db51267777 | d6595509-b362-4bed-8036-2a216bc8084e | true | high_hold_peak_dry | 126.392 | 196.91 |
| w2 | high_hold_retail | Modu-i 0x10a24ea7b5663800946754fc85215f35f91e7777 | 9e26604e-d137-4010-8d8f-b7526c7a069c | false | high_hold_peak_dry,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_anchor_whale_buy,high_hold_net_buy_negative | 125.799 | 200.218 |
| w3 | high_hold_retail | 모두아이 0x114d91a753055e78658efe74429caa8d25207777 | 21a08b4b-298b-455f-bfb6-01ec6e46e16c | false | high_hold_long_gap,high_hold_mean180_premium,high_hold_near_peak_high_cap | 124.449 | 411.696 |
| w3 | high_hold_retail | BINYA 0xd37646a2a4430bd67db90fef6e3ef65ee7888888 | 0ee0b7a2-a667-44fd-b678-c11ada776061 | false | high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_net_buy_negative | 124.298 | 156.957 |
| w1 | high_hold_retail | CHEPE 0x3b18f717f1156195aa1eb34993d0521e6d657777 | 6672db5d-ed16-4e45-b72a-7c6805369256 | false | high_hold_mean180_premium,high_hold_gap90,high_hold_sell_tick_heavy,high_hold_act90_heavy | 124.1 | 152.998 |

## 说明与红线
- 误伤嫌疑分（injurySuspectScore）仅用于排序线索，不是放行/拆门裁决；须结合核心样本、逐窗（近期优先）、sole/多臂、机制与全局 A/B 验证。
- ret300/max600 为信号反事实前瞻收益（audit 口径）；被拦信号数量大且 ret300 均值正/大涨幅样例多 => 该门/阈值可能有误伤，进入「放宽阈值 / 拆门 / 豁免分支」候选评估。
- 被多臂共同拦的信号（multiSignals）不能单独归因给某一臂；拆臂前须做 sole / primary / 多臂拆分与去掉本臂后仍被谁拦的核验。
- 近期窗口优先（w0/w1）；旧窗好不能抵消近期退化；任何候选仍必须进入 skeptic pre_ab + 全局五窗 A/B（不是只跑金狗或子集）。
