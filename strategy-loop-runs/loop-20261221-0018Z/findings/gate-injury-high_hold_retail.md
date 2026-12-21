# 已有 pointType 门/因子误伤审计（gate-injury-scan）

- 生成时间：2026-12-21T00:32:32.075Z
- 输入：strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w0.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w1.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w2.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w3.jsonl.gz, strategy-loop-runs/loop-20261221-0018Z/audit/audit-0018-w4.jsonl.gz
- 统计：records=2389，blocked=2307，arms=15，高误伤嫌疑信号=909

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

## 高误伤嫌疑信号样例（ret300 正 / max600≥100）
| 窗口 | pointType | 票 | 信号 | sole | 拦截臂 | ret300 | max600 |
|---|---|---|---|---|---|---:|---:|
| w3 | high_hold_retail | 我们 0x2a80053e85f6ab91a86fabb67e183044a4cd7777 | 524f971b-c32d-4963-8187-4112969c4fc0 | true | high_hold_act90_heavy | 404.622 | 404.622 |
| w3 | high_hold_retail | 早安暴富 0x12e0d5e4df69dfbadadc37d9576c97e9dcfe7777 | 6f99e0bf-73a2-4128-ba56-f126f828eba3 | false | high_hold_ma60_deep_fall,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_anchor_whale_buy | 350.564 | 350.564 |
| w3 | high_hold_retail | PQSH 0x3f357c40f5d23ccc4fd02446a02e33b816ff7777 | a0d68a5e-272f-4128-8bc2-3f9f76fea79f | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_anchor_whale_buy | 334.449 | 334.449 |
| w3 | high_hold_retail | 早安暴富 0x12e0d5e4df69dfbadadc37d9576c97e9dcfe7777 | 9807d1f7-e1a7-49cb-9e29-8c7f90712f43 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_anchor_whale_buy | 329.068 | 329.068 |
| w3 | high_hold_retail | 我们 0x2a80053e85f6ab91a86fabb67e183044a4cd7777 | a0068cef-d35f-412f-af98-ddb1a817698c | false | high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_act90_heavy,high_hold_anchor_whale_buy | 315.06 | 315.06 |
| w3 | high_hold_retail | PQSH 0x3f357c40f5d23ccc4fd02446a02e33b816ff7777 | 39db6368-835a-4567-8e0a-d9e2fb9d7df2 | false | high_hold_60s_band,high_hold_holder_shrink,high_hold_act90_heavy,high_hold_anchor_whale_buy | 305.873 | 305.873 |
| w3 | high_hold_retail | 早安暴富 0x12e0d5e4df69dfbadadc37d9576c97e9dcfe7777 | 8cda86c8-ac77-439e-9ce2-6239d28c39df | false | high_hold_60s_band,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_anchor_whale_buy | 284.002 | 284.002 |
| w1 | high_hold_retail | GalaxyCoin 0x83677d2895c4d735eac5c4fbb62ed998b194ffff | 26336d48-2206-461d-b9cd-df86d692924c | false | high_hold_60s_band,high_hold_sell_tick_heavy | 275.814 | 369.131 |
| w3 | high_hold_retail | 羊高 0xb49274723d24e650e86252ff98129b63e79b7777 | 8e0b9e5d-ed21-448d-98a4-b08d7639b0d6 | true | high_hold_60s_band | 220.999 | 299.838 |
| w3 | high_hold_retail | QI 0x1786cf07cfa60aa0591f27ecec12ac2cd9937777 | 5266b7f9-b36e-4829-abb2-162ec3e490a0 | false | high_hold_act90_heavy,high_hold_anchor_whale_buy | 219.866 | 219.866 |
| w1 | high_hold_retail | PIGGYBANK 0x47cc2f989849987855c8eacbb9c134ba51977777 | 514e27fa-fe09-46cb-b97c-35d7074dc4e9 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_act90_heavy,high_hold_anchor_whale_buy,stuffing_gate | 213.412 | 224.471 |
| w4 | high_hold_retail | Alice Smith 0x06972eb1b38538a4df8fa4e6cef1382d89fb7777 | ec227920-e8c6-4233-a050-7e1501c3f318 | false | high_hold_60s_band,high_hold_sell_tick_heavy,high_hold_act90_heavy | 199.918 | 199.918 |
| w3 | high_hold_retail | lingdex 0x141729106d56068dd4f8b3f74f8c8c64703e7777 | 4bc5d48b-f068-44ce-a7a4-8ac1e19ddd89 | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_act90_heavy,high_hold_anchor_whale_buy | 190.61 | 190.61 |
| w4 | high_hold_retail | 悟空 0x0ab913e1282818b70a5576f463f7a3b178537777 | 1a7f8557-2f8e-4ea9-a583-43423f3eba2b | false | high_hold_60s_band,high_hold_sell_tick_heavy | 184.873 | 220.103 |
| w2 | high_hold_retail | 羊羊得亿 0x6f9dbe90d3e02c06aa7db89b4d0dbe7b35184444 | b9e539c4-d96f-4709-a88c-1a945733bb27 | false | high_hold_60s_band,high_hold_gap90,high_hold_anchor_whale_buy | 172.323 | 244.53 |
| w3 | high_hold_retail | GPU 0x3db2e10cb214d551622df5ace7e0f765f5a27777 | cea0b878-eaa2-4489-9bd2-fcab32941f3f | false | high_hold_60s_band,high_hold_ma60_deep_fall | 165.394 | 194.987 |
| w4 | high_hold_retail | 悟空 0x0ab913e1282818b70a5576f463f7a3b178537777 | 9efaea60-f983-41ae-a257-cbbb944f79ba | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_sell_tick_heavy | 163.288 | 186.224 |
| w4 | high_hold_retail | DJUNGELSKOG 0x426b644324b29862238fb8a840df0534df127777 | b7b64527-4734-43e5-8b41-cbd19b5e9bdc | true | high_hold_mean180_premium | 150.778 | 161.207 |
| w3 | high_hold_retail | 모두아이 0x114d91a753055e78658efe74429caa8d25207777 | 11caa34a-93de-4ed2-a23b-e3ba9cac201b | false | high_hold_peak_dry,high_hold_60s_band,high_hold_near_peak_high_cap,high_hold_act90_heavy | 149.394 | 440.496 |
| w0 | high_hold_retail | Ultimate 0x5eb465bf1c380245ae9c415272043245a03e7777 | 1b53117d-307d-496d-be18-dae87a3992b4 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_gap90,high_hold_act90_heavy | 149.383 | 194.619 |
| w2 | high_hold_retail | MoonCoin 0xe927a4375d0c9e04a36692bbc4b73fafc5957777 | 23cdb87e-dbbd-441e-b7f6-02cf2a00a37a | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_gap90 | 146.674 | 244.509 |
| w4 | high_hold_retail | 짤코인 0x94ae7c0321754bb3b6cfcc3305cef7b751ff7777 | 74e73123-1dfe-425e-bf1e-3efbb39ec1f9 | false | high_hold_long_gap,high_hold_gap90 | 146.203 | 189.612 |
| w0 | high_hold_retail | WAJ 0xd4ff7c3292af3868c9c12077481fbb9f20acffff | 0ea3c497-4114-492d-b7d6-dab6a3502ae4 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_act90_heavy,high_hold_anchor_whale_buy | 126.428 | 256.029 |
| w0 | high_hold_retail | SOMA 0xbea372d5baa3b5b35813e0a8a3dab7db51267777 | 1d0825fd-8e66-465f-b04b-b6513208c579 | true | high_hold_peak_dry | 126.392 | 196.91 |
| w2 | high_hold_retail | Modu-i 0x10a24ea7b5663800946754fc85215f35f91e7777 | bec3153a-596a-43b1-af9f-cacb0a95c396 | false | high_hold_peak_dry,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_anchor_whale_buy | 125.799 | 200.218 |
| w3 | high_hold_retail | 모두아이 0x114d91a753055e78658efe74429caa8d25207777 | 0638b5c1-244b-469d-bdd5-41388b23e64f | false | high_hold_mean180_premium,high_hold_near_peak_high_cap | 124.449 | 411.696 |
| w3 | high_hold_retail | BINYA 0xd37646a2a4430bd67db90fef6e3ef65ee7888888 | 6f00e1bd-4684-4ffe-b2fe-e1e678846497 | false | high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_act90_heavy | 124.298 | 156.957 |
| w1 | high_hold_retail | CHEPE 0x3b18f717f1156195aa1eb34993d0521e6d657777 | 994e41c0-89bc-47a9-844b-c9cdc2c3e22d | false | high_hold_mean180_premium,high_hold_gap90,high_hold_sell_tick_heavy,high_hold_act90_heavy | 124.1 | 152.998 |
| w1 | high_hold_retail | 一只羊 0x5f4678fa113498893ca115426903a2b3a5187777 | 7adc4d65-51bb-42bb-a397-a4b57f4b16db | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_anchor_whale_buy | 124.019 | 146.288 |
| w4 | high_hold_retail | 짤코인 0x94ae7c0321754bb3b6cfcc3305cef7b751ff7777 | c3f68a9e-186e-4ef0-83b8-f90dd78e34e6 | false | high_hold_long_gap,high_hold_mean180_premium,high_hold_gap90 | 123.974 | 143.854 |
| w1 | high_hold_retail | PIGGYBANK 0x47cc2f989849987855c8eacbb9c134ba51977777 | 906bad53-111a-4c55-948a-8932022d74fc | false | high_hold_60s_band,stuffing_gate | 122.509 | 176.082 |
| w4 | high_hold_retail | TOAD 0x1dc9e507da4188a774f0c4e05f3d0ef236faffff | 0bad4ff6-4709-4e0b-9947-9b61c4ebfdb9 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_sell_tick_heavy,high_hold_act90_heavy | 120.994 | 439.213 |
| w2 | high_hold_retail | MoonCoin 0xe927a4375d0c9e04a36692bbc4b73fafc5957777 | 24a27fd1-aa57-496d-a5f2-a35387c8a42c | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_near_peak_high_cap,high_hold_gap90 | 120.721 | 199.559 |
| w0 | high_hold_retail | MUSK1000 0x0bed4a1526828af84be4be6a08cd8506af7f7777 | 6ee6cd94-c0ce-47de-9688-e70de20fd0c2 | false | high_hold_long_gap,high_hold_thin_turnover | 118.622 | 226.642 |
| w0 | high_hold_retail | Dariolong 0xf08495a399fa692b2aabfb9ab3c486d3b0597777 | 7663db3e-25be-4930-85a8-93063fd6b478 | false | high_hold_peak_dry,high_hold_mean180_premium,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_anchor_whale_buy | 116.738 | 116.738 |
| w0 | high_hold_retail | SOMA 0xbea372d5baa3b5b35813e0a8a3dab7db51267777 | 238aa52d-0933-4a92-91fe-8e0b77313ca3 | true | high_hold_peak_dry | 116.46 | 150.191 |
| w1 | high_hold_retail | CHEPE 0x3b18f717f1156195aa1eb34993d0521e6d657777 | 721254f5-d4f6-490d-9445-dd038572da9f | false | high_hold_60s_band,high_hold_gap90,high_hold_sell_tick_heavy | 115.652 | 215.855 |
| w0 | high_hold_retail | Dariolong 0xf08495a399fa692b2aabfb9ab3c486d3b0597777 | 32dc4c67-305d-4072-9753-367c6267b8eb | false | high_hold_60s_band,high_hold_holder_shrink,high_hold_sell_tick_heavy | 112.164 | 151.817 |
| w2 | high_hold_retail | 六六 0xb55dcd5425fe1a7388d46e40d50e0b2abad37777 | 727373a8-34cf-4360-a1d4-6ffde4398aa0 | false | high_hold_mean180_premium,high_hold_anchor_whale_buy | 110.181 | 149.507 |
| w3 | high_hold_retail | 老吴 0xf9d289654822355e20d5dacb303bda7198097777 | c4d0c503-431b-437c-af98-5e550635f834 | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_anchor_whale_buy,stuffing_gate | 107.955 | 171.532 |
| w1 | high_hold_retail | KATAKANA 0xcaa0386fe5553bf5385888ae3ce1bb86a6b27777 | 76c02b24-0990-4055-ba51-d668e2a3d6f8 | false | high_hold_ma60_deep_fall,high_hold_act90_heavy,high_hold_anchor_whale_buy | 105.694 | 235.608 |
| w4 | high_hold_retail | 悟空 0x0ab913e1282818b70a5576f463f7a3b178537777 | aec35cb0-23d4-4b8e-b120-74ea77659b25 | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_sell_tick_heavy | 105.437 | 136.279 |
| w2 | high_hold_retail | 六六 0xb55dcd5425fe1a7388d46e40d50e0b2abad37777 | f0c035e4-190b-4d32-b708-c33addefa87e | false | high_hold_60s_band,high_hold_anchor_whale_buy | 105.01 | 159.427 |
| w3 | high_hold_retail | 凌不婉 0x27042dd19914f4fe7a64056bf9bcaaafbe437777 | 33545647-951c-4a81-a44c-03af8eaba7bc | false | high_hold_long_gap,high_hold_gap90 | 104.283 | 177.7 |
| w0 | high_hold_retail | Ultimate 0x191fcc522ad3a8339e5803b8eecadd593c977777 | 2eaec416-fb2d-439f-893d-f003a0c995c4 | false | high_hold_peak_dry,high_hold_near_peak_high_cap | 103.492 | 295.214 |
| w2 | high_hold_retail | Estela 0xdec28088673dbc4c9157fe675f977f5a408c7777 | b3c20ff5-cf4e-46a7-9509-ec18a47bb926 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_act90_heavy | 103.471 | 110.24 |
| w2 | high_hold_retail | 羊羊得亿 0x6f9dbe90d3e02c06aa7db89b4d0dbe7b35184444 | a355fc97-6b91-4279-820c-4d0c37f99d96 | false | high_hold_60s_band,high_hold_mean180_premium,high_hold_gap90,high_hold_anchor_whale_buy | 103.282 | 225.323 |
| w3 | high_hold_retail | BINYA 0xd37646a2a4430bd67db90fef6e3ef65ee7888888 | b544976a-b7c2-426c-9977-dce08255faf9 | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_act90_heavy | 102.008 | 188.493 |
| w0 | high_hold_retail | Dariolong 0xf08495a399fa692b2aabfb9ab3c486d3b0597777 | ed74a90a-a345-4709-a502-6c10008ed67c | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_holder_shrink,high_hold_sell_tick_heavy,high_hold_act90_heavy,high_hold_anchor_whale_buy | 101.66 | 172.604 |
| w1 | high_hold_retail | KATAKANA 0xcaa0386fe5553bf5385888ae3ce1bb86a6b27777 | d9343be2-da7a-4565-846f-7fded01db05c | false | high_hold_60s_band,high_hold_ma60_deep_fall,high_hold_act90_heavy,high_hold_anchor_whale_buy | 101.558 | 282.123 |

## 说明与红线
- 误伤嫌疑分（injurySuspectScore）仅用于排序线索，不是放行/拆门裁决；须结合核心样本、逐窗（近期优先）、sole/多臂、机制与全局 A/B 验证。
- ret300/max600 为信号反事实前瞻收益（audit 口径）；被拦信号数量大且 ret300 均值正/大涨幅样例多 => 该门/阈值可能有误伤，进入「放宽阈值 / 拆门 / 豁免分支」候选评估。
- 被多臂共同拦的信号（multiSignals）不能单独归因给某一臂；拆臂前须做 sole / primary / 多臂拆分与去掉本臂后仍被谁拦的核验。
- 近期窗口优先（w0/w1）；旧窗好不能抵消近期退化；任何候选仍必须进入 skeptic pre_ab + 全局五窗 A/B（不是只跑金狗或子集）。
