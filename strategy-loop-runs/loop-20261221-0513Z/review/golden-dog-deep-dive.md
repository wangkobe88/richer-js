# 金狗深度归因（w0 + w1，loop-20261221-0513Z）

- runId：`loop-20261221-0513Z`；agent：`loop-golden-dog-analyst`；生成时间：`2026-12-21T06:20:43.747Z`；状态：`ok`。
- 基线：**PT289 / FP148 / SPT6→SPT7（卖侧）/ 主包 trading-standard-v1 v176**（w0/w1 深挖包均解析 v176；T438 commit `4fba7ee0` 仅卖侧改动，买侧 7 条买腿/age 并集/8 激活类型一致；快出内盘口径修正 commit `0c865b46` FAST_GRADUATION_BELOW_BLOCKS=4；五窗 anchor `2026-12-21T05:00:00Z`）。
- 覆盖窗口：**w0 2026-12-19T05:00Z~12-21T05:00Z（exp `f75bb97d`）+ w1 2026-12-17T05:00Z~12-19T05:00Z（exp `79dcecaa`）**，各 48h；**w2~w4 未补 profile/未扫描，不计漏买**。
- 金狗定义（2026-12-21 用户修正）：最高涨幅 ≥500% ∧ category 在场 ∉ {wash, high_mcap_wash, pump_dump} ∧ 仅 `token_create` 块→`graduation` 块跨度 **<4 块**不算金狗；**4~100 块均算金狗**（w0/w1 无 <4 块票，剔除 0 只）。
- profile 补全：w0 16,546 token（bsc-v3，491,767 ticks；low_activity 14592 / low_quality 1385 / wash 236 / normal 130 / quality 106 / high_mcap 92 / pump_dump 3 / high_mcap_wash 2）；w1 19,491 token（bsc-v3，695,918 ticks；low_activity 16476 / low_quality 2240 / wash 355 / normal 181 / quality 122 / high_mcap 108 / pump_dump 9）；两窗金狗分类全部 `high_mcap`。
- 快出内盘口径修正：修正后仅 <4 块不算金狗，w0/w1 均无 <4 块票（剔除 0 只）；较上版 ≤100 块口径回归 12 只：w0 2 只（活出个羊 51 块 1083.9%、表弟 49 块 1013.3%）、w1 10 只（电子羊 50 块、美祥善 22 块、量子 20 块、YZ 67 块、埃隆皇帝 37 块、埃隆· 32 块、美绵绵祥绵绵善绵绵 18 块、Capybara 62 块、K线上羊 33 块、美祥善 34 块）。12 只中 A3（活出个羊/量子/埃隆皇帝）、B3（埃隆·/美绵绵祥绵绵善绵绵 0xbd3…/Capybara）、D3 6（表弟/电子羊/美祥善×2/YZ/K线上羊）；详见 goldenDefinition.reIncludedFromPrevDefinition。
- 版本核对：w0/w1 本轮深挖（golden-dog-miss / golden-block / golden-shapes）解析的策略包均为 trading-standard-v1 v176（T438 commit 4fba7ee0 已并行部署；仅改卖侧：删除 strong_downtrend_hold、强度线并入下跌止损 A/B/F 卖腿、SPT6→SPT7；factor-pre-buy-check.js 零改动、FourMemeFactorAggregator 仅注释改动，主包买腿 7/11、age 并集 [0.05m, Infinitym]、8 个激活类型一致），故 w0/w1 买侧口径一致可比。快出内盘口径已由 commit 0c865b46 修正：FAST_GRADUATION_BELOW_BLOCKS=4（仅 create→graduation 跨度 <4 块不算金狗；4~100 块均算金狗），w0/w1 按修正口径重扫。基线 w0/w1 实验成交与 audit 仍为同一批信号（686/1084 BUY，PT289/FP148）。

## 0. 结论速览

- **分桶（w0 / w1 / 合并，修正口径）**：w0 **56 只 = A 7 / B 26 / D3 23**；w1 **78 只 = A 15 / B 43 / D3 20**；合并 **134 只 = A 22 / B 69 / C 0 / D3 43 / D4 0**（两窗地址零重叠；回归 12 只已计入）。
- **w0 概述**：金狗 56 只；A 桶 7 只实际成交等权 ROI **59.38%**、胜率 85.71%（6/7）、pnl +0.8313B/成本 1.4B（分类 {"sell_leg_truncated":6,"failed_stop_loss_reversal":1}）；B 桶 26 只全部 primaryGate=fp；D3 23 只全部 replayHits=[]；w0 低 ROI：w0 37 回合计 +1.0442B / 成本 7.4B / ROI 14.11% / 胜率 45.95%。
- **w1 概述**：金狗 78 只；A 桶 15 只实际成交等权 ROI **95.61%**、胜率 73.33%（11/15）、pnl +2.8684B/成本 3B（分类 {"sell_leg_truncated":10,"failed_stop_loss_reversal":4,"real_capture":1}）；B 桶 43 只全部 primaryGate=fp；D3 20 只全部 replayHits=[]；w1 低 ROI：w1 57 回合计 +3.1331B / 成本 11.4B / ROI 27.48% / 胜率 49.12%。
- **合并 A 桶 22 只**：等权 ROI **84.08%**、胜率 77.27%（17/22）、+3.6997B / 成本 4.4B、中位 ROI 68.5%、ex-top1 77.3% / ex-top2 70.6%；分类 {"sell_leg_truncated":16,"failed_stop_loss_reversal":5,"real_capture":1}。
- **B 桶合并 69 只**：全部 primaryGate=fp；w0 主拒族 HHR臂 22 / 做市保护臂 3 / 早买保护臂 1；w1 HHR臂 26 / 做市保护臂 16 / 早买保护臂 1；合并 57 条拦金狗臂逐臂审核：keep 54 / needs_evidence 3（high_hold_gap90、high_hold_thin_turnover、mm_recent_block_rise）/ exempt_candidate 0 / remove_candidate 0。
- **D3 合并 43 只**（w0 23/w1 20）：全部 replayHits=[]；合并首60s 中位 20 笔/2.29 BNB/18 钱包/+23.17%，见顶 3616s；活跃度类 {"low_activity_longtail":16,"high_activity_spike_ladder":15,"mid_high_pullback":5,"low_activity_slow_heat":4,"mid_high_steady":3}。
- **w0+w1 合并候选 = 0**：无任何臂两窗同时 sole 正收益且 AF1 可通过、非已 A/B 否决方向；六形态全部不立项。详见 §5/§7 与 proposals JSON。

## 1. 分桶汇总（w0 / w1 / 合并）

| 窗口 | 金狗 | A | B | C | D3 | D4 | <4 块剔除 | 基线回合 / 胜率 / ROI |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| w0 | 56 | 7 | 26 | 0 | 23 | 0 | 0 | 37 / 45.95% / 14.11% |
| w1 | 78 | 15 | 43 | 0 | 20 | 0 | 0 | 57 / 49.12% / 27.48% |
| **合并** | **134** | **22** | **69** | **0** | **43** | **0** | **0** | **94 / 47.87% / 22.22%** |

## 2. A 桶逐只归因（w0 7 只 + w1 15 只 = 合并 22 只）

### 2.1 w0 A 桶 7 只

| 代币（地址） | 形态 | 买点类型 / 腿 | 信号时刻 | 已实现 ROI / PnL | 卖腿（exitLeg） | entryVsAth | peakRelEntry | postExitToPeak | 分类 |
|---|---|---|---|---|---|---:|---:|---:|---|
| **活出个羊** `0x2544def4a1b0c22367bb6aea0ad35ae7a02a7777` | 首2分钟急拉见顶 | high_momentum_cool_turnover / buy_6_25 | 2026-12-20T05:32:07.9+00:00 | **165.28%** / +0.330555B | 毕业事件全清 | -76.49% | 16s | 0s | sell_leg_truncated |
| **Skill Pad** `0x5c2e50bc3775468c5c740969ae469f3bc9df7777` | 回调后再启动（多段拉升） | high_hold_retail / buy_2_27 | 2026-12-20T09:16:32.7+00:00 | **83.32%** / +0.166632B | 收益100%止盈-回踩落袋1卡 (sell_7_7) ×2；高点回撤锁利-即刻全清 (sell_17_0) | -76.14% | 12211s | 11027s | sell_leg_truncated |
| **RYNDER** `0xb5e933721170fd8741a43e56e1be747e27877777` | 快速阶梯拉升 | mm_early_organic_momentum / buy_5_24 | 2026-12-20T13:07:45+00:00 | **69.76%** / +0.139529B | 下跌止损F-短腿快确认全清 (sell_8_1) | -79.06% | 563s | 370s | sell_leg_truncated |
| **币安人不打烊** `0xd02c8c10f15e5d60daaeda5f1ad9d89187807777` | 回调后再启动（多段拉升） | mm_early_organic_momentum / buy_5_24 | 2026-12-20T20:04:33.55+00:00 | **64.39%** / +0.128784B | 断流止损-无成交超时全清 (sell_0_0) | -58.56% | 11814s | 10970s | sell_leg_truncated |
| **Djungelskog** `0x709473264a2d819c744c81985f73322a0d867777` | 回调后再启动（多段拉升） | mm_early_organic_momentum / buy_5_24 | 2026-12-19T16:21:16.95+00:00 | **36.36%** / +0.072718B | 高点回撤锁利-即刻全清 (sell_17_0) | -81.97% | 2339s | 2302s | sell_leg_truncated |
| **fist** `0xc503d214d41d6d3a788dbd789cc58a9794a87777` | 回调后再启动（多段拉升） | mm_early_organic_momentum / buy_5_24 | 2026-12-20T15:18:44.05+00:00 | **12.35%** / +0.024691B | 下跌止损A-趋势确认全清 (sell_2_1) | -82.62% | 3339s | 2984s | sell_leg_truncated |
| **E/Skill** `0x238a0b307d1beeb56b94eb9fea9f0d346c2c7777` | 回调后再启动（多段拉升） | mm_early_organic_momentum / buy_5_24 | 2026-12-19T20:49:29.2+00:00 | **-15.81%** / -0.031629B | 下跌止损A-趋势确认全清 (sell_2_1) | -67.03% | 10507s | 10454s | failed_stop_loss_reversal |

**w0 汇总**：7 只、成本 1.4B、+0.8313B、等权 ROI 59.38%、胜率 85.71%、中位 ROI 64.39%；ex-top1 41.73%、ex-top2 33.41%；分类 {"sell_leg_truncated":6,"failed_stop_loss_reversal":1}。

### 2.2 w1 A 桶 15 只

| 代币（地址） | 形态 | 买点类型 / 腿 | 信号时刻 | 已实现 ROI / PnL | 卖腿（exitLeg） | entryVsAth | peakRelEntry | postExitToPeak | 分类 |
|---|---|---|---|---|---|---:|---:|---:|---|
| **SPACE SHEEP** `0x4f1e81a9d5b9212ebb8542657bff153592f77777` | 首2分钟急拉见顶 | mm_early_organic_momentum / buy_5_24 | 2026-12-18T12:34:34.95+00:00 | **226.57%** / +0.453133B | 尖刺上涨-冲高落袋1卡；毕业事件全清 | -82.68% | 105s | 0s | sell_leg_truncated |
| **美绵绵祥绵绵善绵绵** `0xb065ff9a1092773070edb295cb665ed596497777` | 首2分钟急拉见顶 | mm_early_organic_momentum / buy_5_24 | 2026-12-17T10:21:41.65+00:00 | **211.38%** / +0.422753B | 收益100%止盈-回踩落袋1卡；毕业事件全清 | -83.49% | 78s | 0s | real_capture |
| **大孜然** `0x806c8c6027205654392eae85f99aea3843887777` | 首2分钟急拉见顶 | mm_early_organic_momentum / buy_5_24 | 2026-12-18T06:24:09.7+00:00 | **201.77%** / +0.40354B | 尖刺上涨-冲高落袋1卡；毕业事件全清 | -80.77% | 46s | 0s | sell_leg_truncated |
| **BOME** `0x396f7fbe81815b88f9e469d011dfe5bfd7b47777` | 快速阶梯拉升 | market_maker_regular_pit / buy_1_26 | 2026-12-17T14:47:06.35+00:00 | **189.57%** / +0.379137B | 尖刺上涨-冲高落袋1卡；收益100%止盈-回踩落袋1卡；毕业事件全清 | -82.42% | 179s | 0s | sell_leg_truncated |
| **FLOOR** `0x3ee70b611952c6fcf1dcc8511263395f90897777` | 稳步爬升 | mm_early_organic_momentum / buy_5_24 | 2026-12-18T10:36:16.55+00:00 | **187.05%** / +0.374094B | 尖刺上涨-冲高落袋1卡；毕业止盈①-进度90%卖半；收益100%止盈-回踩落袋1卡 | -75.42% | 824s | 321s | sell_leg_truncated |
| **埃隆皇帝** `0xa31cc8b2a910696f11ca2ebdeb059befeccf7777` | 首2分钟急拉见顶 | mm_early_organic_momentum / buy_5_24 | 2026-12-18T23:08:18.85+00:00 | **146.46%** / +0.292926B | 尖刺上涨-冲高落袋1卡；毕业事件全清 | -75.86% | 10s | 0s | sell_leg_truncated |
| **量子** `0x4fd661c094cee5fdbf461f814c2344ce17357777` | 首2分钟急拉见顶 | mm_early_organic_momentum / buy_5_24 | 2026-12-17T12:33:09.55+00:00 | **131.68%** / +0.263354B | 尖刺上涨-冲高落袋1卡；毕业事件全清 | -70.17% | 5s | 0s | sell_leg_truncated |
| **ARTEX** `0xf82200fd4b9c5f24040ee8d42feec0a5d4e17777` | 回调后再启动（多段拉升） | mm_early_organic_momentum / buy_5_24 | 2026-12-17T23:02:53.7+00:00 | **123.74%** / +0.247487B | 尖刺上涨-冲高落袋1卡；收益100%止盈-回踩落袋1卡；高点回撤锁利-即刻全清 | -84.14% | 485s | 452s | sell_leg_truncated |
| **alife** `0x203d214702980d2d759cddbdd051b6d7cb9e7777` | 快速阶梯拉升 | high_momentum_cool_turnover / buy_6_25 | 2026-12-18T11:18:35.35+00:00 | **67.24%** / +0.134472B | 高点回撤锁利-即刻全清 | -76.03% | 274s | 198s | sell_leg_truncated |
| **吉祥羊** `0x9f393c9f6906df84c3b3bae85333b32169727777` | 回调后再启动（多段拉升） | mm_early_organic_momentum / buy_5_24 | 2026-12-17T05:38:36.55+00:00 | **35.79%** / +0.071572B | 断流止损-无成交超时全清 | -82.32% | 178435s | 177641s | sell_leg_truncated |
| **BIBI** `0xa7759cb35cdc7c021b4788da2576b819cea67777` | 回调后再启动（多段拉升） | mm_early_confirm / buy_3_29 | 2026-12-18T17:36:42+00:00 | **16.98%** / +0.033953B | 高点回撤锁利-即刻全清 | -82.76% | 3472s | 3141s | sell_leg_truncated |
| **Hooke** `0xf3be3196a5cdedac9e11a5052e7e48a320ad7777` | 回调后再启动（多段拉升） | high_hold_retail / buy_2_27 | 2026-12-17T16:37:09+00:00 | **-4.74%** / -0.009475B | 下跌止损B-短腿深跌全清 | -80.55% | 14937s | 14781s | failed_stop_loss_reversal |
| **APARTMENT** `0x983f44a976eb43ec1fc5e6ef7f54b0b263cc7777` | 快速阶梯拉升 | mm_early_organic_momentum / buy_5_24 | 2026-12-19T04:56:18+00:00 | **-30.97%** / -0.061937B | 高点回撤锁利-即刻全清 | -63.32% | 318s | 310s | failed_stop_loss_reversal |
| **psyopcat** `0x3636b425cf1ae63b3460ded96566e5c65d2d7777` | 回调后再启动（多段拉升） | mm_early_organic_momentum / buy_5_24 | 2026-12-18T00:55:17.55+00:00 | **-32.99%** / -0.065982B | 高点回撤锁利-即刻全清 | -79.08% | 780s | 771s | failed_stop_loss_reversal |
| **Pampuh** `0x6c06a8122ee5c637914028b349d60bea0dd87777` | 首2分钟急拉见顶 | mm_early_organic_momentum / buy_5_24 | 2026-12-18T15:10:31.15+00:00 | **-35.29%** / -0.070578B | 高点回撤锁利-即刻全清 | -74.38% | 71s | 52s | failed_stop_loss_reversal |

**w1 汇总**：15 只、成本 3B、+2.8684B、等权 ROI 95.61%、胜率 73.33%、中位 ROI 123.74%；ex-top1 86.26%、ex-top2 76.64%；分类 {"sell_leg_truncated":10,"failed_stop_loss_reversal":4,"real_capture":1}。

**合并 A 桶 22 只**：成本 4.4B、+3.6997B、ROI **84.08%**、胜率 **77.27%**（17/22）、中位 ROI 68.5%；ex-top1 77.3%、ex-top2 70.6%；分类 {"sell_leg_truncated":16,"failed_stop_loss_reversal":5,"real_capture":1}。

> 说明：`real_capture`=持仓内达到 ≥500% 且盈利退出；`sell_leg_truncated`=盈利但持仓内未达 ≥500% 或峰在卖出后，被卖腿提前终止；`failed_stop_loss_reversal`=亏损离场（含高点回撤锁利在亏损位触发/下跌止损）。w1 15 只中分类 {"sell_leg_truncated":10,"failed_stop_loss_reversal":4,"real_capture":1}；w0 7 只中分类 {"sell_leg_truncated":6,"failed_stop_loss_reversal":1}。

## 3. B 桶逐只详细原因（w0 26 只 + w1 43 只；合并 69 只）

### 3.1 合并总览表（69 只，按窗口）

| 窗口 | 代币（地址） | 最高涨幅 | 形态 | 信号数 | primaryArm（首信号） | sole 释放臂 |
|---|---|---:|---|---:|---|---|
| w0 | **大头** `0x044843d5524586d2a848a6b7d68ee591fccc7777` | 1176.6% | 回调后再启动（多段拉升） | 3 | `high_hold_60s_band` | — |
| w0 | **屁菇** `0x37cdfe89ead78838c51f453d44257f70cf777777` | 1166.9% | 回调后再启动（多段拉升） | 3 | `high_hold_60s_band` | — |
| w0 | **Ultimate** `0x191fcc522ad3a8339e5803b8eecadd593c977777` | 1156.7% | 回调后再启动（多段拉升） | 3 | `high_hold_peak_dry` | — |
| w0 | **OG** `0x8853c669311ed655ab1a16ecaaa75a32d4a57777` | 1152.1% | 回调后再启动（多段拉升） | 7 | `high_hold_peak_dry` | `mm_early_wave_crowd`, `mm_reg_post_gap_buy_thin` |
| w0 | **Bridge** `0x18796ebfd6598b1f04938a8c33706ca88cf07777` | 1048.7% | 回调后再启动（多段拉升） | 3 | `high_hold_60s_band` | — |
| w0 | **量子羊** `0x15f178819349de92b49f2a8f6f51a17d2d657777` | 1033.2% | 回调后再启动（多段拉升） | 3 | `mm_fast_block_pull` | — |
| w0 | **MOONCAT** `0x80c5c3e6d1fe5a5f0a130db5749eb88fb6497777` | 980.8% | 快速阶梯拉升 | 1 | `mm_recent_block_rise` | `mm_recent_block_rise` |
| w0 | **美羊羊** `0x085e2ba99b3af1838c5ba7207f3d2f6b5a477777` | 922.3% | 回调后再启动（多段拉升） | 3 | `high_hold_peak_dry` | — |
| w0 | **ZC** `0xe3e2ade9d4419c53a06c0cc726e11698e1b27777` | 919.9% | 回调后再启动（多段拉升） | 6 | `high_hold_60s_band` | — |
| w0 | **CZ** `0xd6efae653dc3b30cee61e330766126d6f2bd7777` | 893.9% | 稳步爬升 | 3 | `high_hold_peak_dry` | — |
| w0 | **理财羊** `0x53b3929e93ff8a75a181a690f57ae132bd0f7777` | 821.7% | 回调后再启动（多段拉升） | 4 | `high_hold_peak_dry` | `high_hold_peak_dry` |
| w0 | **ElonGoat** `0x9c654e07f0f657d202a57564c325976506007777` | 741.9% | 首2分钟急拉见顶 | 2 | `high_hold_peak_dry` | — |
| w0 | **SOMA** `0xbea372d5baa3b5b35813e0a8a3dab7db51267777` | 735.6% | 稳步爬升 | 3 | `high_hold_peak_dry` | `high_hold_peak_dry` |
| w0 | **BIBI** `0xc8cd5243dc5eccf89cd5f3cab69d7a342912ffff` | 734.9% | 稳步爬升 | 3 | `high_hold_peak_dry` | — |
| w0 | **如意羊** `0x9f7bebee37d4b4bf2e303b6e948157821f827777` | 697.1% | 回调后再启动（多段拉升） | 3 | `high_hold_thin_roundtrip` | — |
| w0 | **Bifold** `0x8af22e11a79b9590362374b3ccb61e9c3d8c7777` | 672.4% | 回调后再启动（多段拉升） | 7 | `mm_early_high_ath` | `mm_early_low_exact_sell`, `high_hold_near_peak_high_cap` |
| w0 | **月亮猫** `0x350ea5268f25777070bf73b854a4a09dbc377777` | 649.8% | 回调后再启动（多段拉升） | 3 | `high_hold_60s_band` | — |
| w0 | **뚜비** `0x8af0b04f4d6339cc7272a4db7f3395f7307a7777` | 626.9% | 回调后再启动（多段拉升） | 3 | `high_hold_60s_band` | `high_hold_60s_band` |
| w0 | **One** `0x225a5091e05b48e4772bc04a223330af04697777` | 586.6% | 稳步爬升 | 7 | `mm_double_giant_block` | — |
| w0 | **恶俗大叔** `0xaf262cf943d513582534a2353289ab1316657777` | 584.5% | 首2分钟急拉见顶 | 7 | `high_hold_60s_band` | — |
| w0 | **树懒** `0x004646adf281376c3eede8558fc68cea16747777` | 577.1% | 稳步爬升 | 8 | `high_hold_sell_tick_heavy` | `mm_early_block_liq_uniform` |
| w0 | **Fsoul** `0x410c436566de602735fce487de9cb5840ee07777` | 576.5% | 回调后再启动（多段拉升） | 6 | `high_hold_60s_band` | `high_hold_peak_dry` |
| w0 | **LOCKIN** `0xb4790f64afac17510a9617a2d86b31c399f97777` | 524.5% | 快速阶梯拉升 | 3 | `high_hold_60s_band` | — |
| w0 | **红太狼** `0x7b2f5e88aec3a829e3cfe1676fa2406ea5807777` | 514.8% | 回调后再启动（多段拉升） | 3 | `high_hold_60s_band` | `high_hold_net_buy_negative` |
| w0 | **燃烧王** `0xab7a8c1beece57c289cbfa96975a6482ebe47777` | 511.7% | 回调后再启动（多段拉升） | 5 | `high_hold_peak_dry` | — |
| w0 | **LMEOW** `0xc7238553384e4240ee034e9e09be1f3f2cc37777` | 505.6% | 震荡上行（回撤大/方向反复） | 6 | `high_hold_60s_band` | — |
| w1 | **ANON** `0xa1496185ccd9618b35531f48a205488a5683ffff` | 1390.6% | 回调后再启动（多段拉升） | 3 | `high_hold_60s_band` | — |
| w1 | **WAJ** `0xd4ff7c3292af3868c9c12077481fbb9f20acffff` | 1364.5% | 回调后再启动（多段拉升） | 3 | `high_hold_peak_dry` | — |
| w1 | **豆豆** `0xa7fb28baeaf44d0dbd343a0668076add4a5c7777` | 1181.6% | 回调后再启动（多段拉升） | 3 | `mm_double_giant_block` | — |
| w1 | **祥绵绵** `0x90f697349ff65ab2c49f7e499a1227c4df937777` | 1163.4% | 回调后再启动（多段拉升） | 3 | `high_hold_60s_band` | — |
| w1 | **goat** `0x91acc7cf552ca9b435c166bda41d81a3a2e37777` | 1155.2% | 回调后再启动（多段拉升） | 1 | `mm_heavy_sell_pressure` | — |
| w1 | **BRRRRR** `0xf15e27d17351a1817fef895e6675b6bab1b07777` | 1128.0% | 首2分钟急拉见顶 | 3 | `mm_early_low_exact_sell` | `mm_early_low_exact_sell` |
| w1 | **回首羊** `0x2cb3259147c06e9a10d408e009875ad0cf5c7777` | 1109.8% | 回调后再启动（多段拉升） | 3 | `mm_pulse_leg` | — |
| w1 | **建** `0x937f51b3761b85176f4317157d7b5111a3207777` | 1083.9% | 稳步爬升 | 3 | `mm_notorious_holder` | — |
| w1 | **ZERODAY** `0xaf6c607cc11588837f56a43a39ffc7bdec9b7777` | 1081.3% | 快速阶梯拉升 | 3 | `mm_multi_wallet_bundle` | — |
| w1 | **CHEPE** `0x89a2b755de7dd7a4623e7da16d412bab83e17777` | 1031.6% | 回调后再启动（多段拉升） | 3 | `high_hold_peak_dry` | `high_hold_peak_dry` |
| w1 | **ZGOAT** `0x43235d66062a28f8ead3c9d04b81f7b9f9f94444` | 1017.1% | 回调后再启动（多段拉升） | 7 | `mm_fast_block_pull` | — |
| w1 | **嗅嗅** `0x7221bc8bd0230c1c021e372320bc98f62ab57777` | 999.1% | 首2分钟急拉见顶 | 4 | `mm_notorious_holder` | — |
| w1 | **币安链不打羊** `0x8f0c2b67ace1bae745c2dc48200773bae44b7777` | 986.6% | 回调后再启动（多段拉升） | 3 | `high_hold_gap90` | — |
| w1 | **埃隆·** `0xf30d2a828bbd8e9bf46fbaf8a814c23dc6907777` | 977.3% | 首2分钟急拉见顶 | 1 | `mm_dev_partial_sell` | `mm_dev_partial_sell` |
| w1 | **美绵绵祥绵绵善绵绵** `0xbd3ae345835ed2e668373bcddac595c9511b7777` | 926.0% | 首2分钟急拉见顶 | 2 | `mm_notorious_holder` | — |
| w1 | **GalaxyCoin** `0x83677d2895c4d735eac5c4fbb62ed998b194ffff` | 923.5% | 回调后再启动（多段拉升） | 3 | `high_hold_60s_band` | — |
| w1 | **美绵绵** `0x3a32137136ef378789b35e788bf58985808f7777` | 922.9% | 回调后再启动（多段拉升） | 3 | `high_hold_long_gap` | — |
| w1 | **BOUNTYLAUNCH** `0x5f262deb44c4d8ae133281c6578296cc00fe7777` | 917.6% | 回调后再启动（多段拉升） | 3 | `high_hold_peak_dry` | — |
| w1 | **Capybara** `0x77e59957efa4509639726bc7c4865994fbc57777` | 869.4% | 首2分钟急拉见顶 | 3 | `mm_fast_block_pull` | — |
| w1 | **我羊你啊** `0x242f83567a1deca5b43205b89163062f24357777` | 856.4% | 回调后再启动（多段拉升） | 6 | `mm_tail_quiet` | — |
| w1 | **福咩咩** `0x88d10602b22f49245f0147efd7bfd1dacce14444` | 845.5% | 回调后再启动（多段拉升） | 3 | `high_hold_peak_dry` | — |
| w1 | **KATAKANA** `0xcaa0386fe5553bf5385888ae3ce1bb86a6b27777` | 805.9% | 回调后再启动（多段拉升） | 3 | `high_hold_peak_dry` | — |
| w1 | **燃烧羊2027** `0x25b33363a99b8a6663cc4b8d19be92710ac37777` | 797.9% | 回调后再启动（多段拉升） | 3 | `high_hold_thin_turnover` | `high_hold_thin_turnover`, `high_hold_60s_band` |
| w1 | **祥绵绵** `0x3f8285aac987c74295f6d97e799f8e6d556c7777` | 749.1% | 回调后再启动（多段拉升） | 3 | `high_hold_thin_roundtrip` | — |
| w1 | **旺柴** `0x17d7c0e676019b1e511ba1ed13782861454d7777` | 742.2% | 回调后再启动（多段拉升） | 3 | `high_hold_peak_dry` | — |
| w1 | **PIGGYBANK** `0x47cc2f989849987855c8eacbb9c134ba51977777` | 730.3% | 回调后再启动（多段拉升） | 7 | `mm_pulse_leg` | — |
| w1 | **笨笨** `0x2b457029a3e06fa619b84a5ef97a2e5128bf7777` | 695.6% | 回调后再启动（多段拉升） | 3 | `high_hold_60s_band` | `high_hold_near_peak_high_cap` |
| w1 | **BurnKing** `0x4d1fecbca6d74a967df57f75ddec19ebb04d7777` | 671.6% | 回调后再启动（多段拉升） | 3 | `high_hold_peak_dry` | — |
| w1 | **善绵绵** `0x72cf4057aeebcf1af0d9dec0b44e5436864cffff` | 661.5% | 回调后再启动（多段拉升） | 3 | `high_hold_holder_shrink` | — |
| w1 | **QUTA** `0x4a49f968ab650c87adda2001f3cbe4df236b7777` | 659.0% | 回调后再启动（多段拉升） | 5 | `mm_burst_then_dry` | — |
| w1 | **恶魔小猫** `0xb47c50e7a2b125daa7d6a4c464fa306a75967777` | 636.7% | 回调后再启动（多段拉升） | 3 | `high_hold_peak_dry` | — |
| w1 | **NPC** `0x83c4686c98ca07a0b1f7d6b31ae436488185ffff` | 619.5% | 快速阶梯拉升 | 3 | `high_hold_sell_tick_heavy` | — |
| w1 | **WAJ** `0x94d4cc4597c5074d7bee37a3ecdb034167587777` | 612.7% | 快速阶梯拉升 | 5 | `mm_reg_blk_net_buy_weak` | — |
| w1 | **SpaceCapy** `0x06357161db7707285b7d6f3202730ee3e0747777` | 597.9% | 首2分钟急拉见顶 | 5 | `mm_notorious_holder` | — |
| w1 | **橘宝** `0x92135af55eab002ea6c1542c6b9215659c637777` | 588.2% | 回调后再启动（多段拉升） | 5 | `mm_notorious_holder` | `mm_late_weak_rebound_pit` |
| w1 | **BurnKing** `0xa9ee6eb01ecd8e797397bf761519329513507777` | 575.4% | 稳步爬升 | 3 | `high_hold_peak_dry` | — |
| w1 | **NPC** `0x246d1eca396273d691ad9827d582f7c8c3387777` | 566.9% | 回调后再启动（多段拉升） | 7 | `high_hold_60s_band` | — |
| w1 | **OI** `0xfa7fdffb86a2d22c135d69b568f0195154bc7777` | 546.1% | 首2分钟急拉见顶 | 6 | `high_hold_ma60_deep_fall` | — |
| w1 | **Intismeran** `0x2d1421c73f164b6a402c24c645e55cb3ca497777` | 532.1% | 回调后再启动（多段拉升） | 3 | `high_hold_thin_turnover` | — |
| w1 | **我在北京** `0x3679d962fee8f06deeab175a0f760e522b3e7777` | 512.7% | 快速阶梯拉升 | 9 | `high_hold_peak_dry` | `mm_giant_buy_block` |
| w1 | **🛡️** `0x356077f114cb353b75418a3ae5371be085fbffff` | 511.8% | 快速阶梯拉升 | 3 | `high_hold_60s_band` | — |
| w1 | **NARRATIVE** `0xa0e5f543b06b3d6141046515f886dca95e6b7777` | 502.0% | 慢热低早期活跃（长时爬升） | 3 | `high_hold_60s_band` | — |
| w1 | **一只羊** `0x5f4678fa113498893ca115426903a2b3a5187777` | 501.4% | 快速阶梯拉升 | 3 | `high_hold_60s_band` | — |

### 3.2 w0 B 桶逐只逐信号明细

#### 大头 `0x044843d5524586d2a848a6b7d68ee591fccc7777`
- 桶 **B**｜最高涨幅 1176.61%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 10 笔/0.73 BNB/7 钱包/+11.81%｜见顶 1769s（1m 第 29 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-20T13:54:36.1+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 6｜静态 ret300 12.658% / max600 78.524% / min600 -30.466%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 30.35%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 15%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 24.21766297541681B｜距峰回撤 10.74%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 103s｜famous累计买入 0**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 9.454779796140198B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.3439561907447068B**
- 信号 2026-12-20T13:53:39.85+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 23.934% / max600 117.756% / min600 -15.185%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -9.87%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 103s｜famous累计买入 0**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 7.213795774622874B**
- 信号 2026-12-20T14:00:40.8+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 75.551% / max600 158.08% / min600 -4.796%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -28.02%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -25.83%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 55.42%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 12.020010187070561B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -13.33%**

#### 屁菇 `0x37cdfe89ead78838c51f453d44257f70cf777777`
- 桶 **B**｜最高涨幅 1166.90%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 17 笔/1.36 BNB/12 钱包/+19.59%｜见顶 1763s（1m 第 29 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-20T04:25:23.75+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 2｜静态 ret300 -5.91% / max600 18.467% / min600 -32.092%｜AF act=mid path=mid_full
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -4.75%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -62.17%**
- 信号 2026-12-20T04:20:13.65+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 -11.1% / max600 19.703% / min600 -22.995%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 26.58%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 45.59%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 22.221939906494143B｜距峰回撤 0%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.7370001184573177B**
- 信号 2026-12-20T04:24:47.3+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 2｜静态 ret300 10.704% / max600 24.789% / min600 -28.469%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -6.4%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -59.3%**

#### Ultimate `0x191fcc522ad3a8339e5803b8eecadd593c977777`
- 桶 **B**｜最高涨幅 1156.68%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 10 笔/1.12 BNB/9 钱包/+14.1%｜见顶 2314s（1m 第 38 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry；soleArms=无（全为多臂共拦）
- 信号 2026-12-20T02:28:10.8+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 5｜静态 ret300 45.832% / max600 215.567% / min600 -14.679%｜AF act=mid path=mid_full
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 4.72%｜历史最高较首价 121.69%｜近60s笔数 3**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 22.78%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 22.67%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 20.475459477049743B｜距峰回撤 0%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 1.1962595154976814B**
- 信号 2026-12-20T02:31:51.3+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 2｜静态 ret300 103.492% / max600 295.214% / min600 0%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 4.72%｜历史最高较首价 140.25%｜近60s笔数 14**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 20.407024804077068B｜距峰回撤 8.04%**
- 信号 2026-12-20T02:28:55.8+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 3｜静态 ret300 35.878% / max600 266.443% / min600 -12.433%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 4.72%｜历史最高较首价 140.25%｜近60s笔数 25**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 31.19%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 21.708812065186105B｜距峰回撤 2.17%**

#### OG `0x8853c669311ed655ab1a16ecaaa75a32d4a57777`
- 桶 **B**｜最高涨幅 1152.08%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 101 笔/8.32 BNB/64 钱包/+167.18%｜见顶 1142s（1m 第 19 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail/mm_early_confirm/market_maker_regular_pit；legs=buy_2_27/buy_3_29/buy_1_26；primaryGate=fp；primaryArms=high_hold_peak_dry, mm_early_wave_crowd, mm_heavy_sell_pressure, mm_reg_post_gap_buy_thin, mm_fast_block_pull；soleArms=mm_early_wave_crowd, mm_reg_post_gap_buy_thin
- 信号 2026-12-20T08:57:56.05+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 3｜静态 ret300 19.912% / max600 105.695% / min600 0%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 5.69%｜历史最高较首价 189.73%｜近60s笔数 20**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -2.57%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.45880375053035205B**
- 信号 2026-12-20T08:54:52.45+00:00｜mm_early_confirm/buy_3_29 T1｜primaryGate=fp primaryArm=`mm_early_wave_crowd`（factor_gate_mm_early_wave_crowd）｜sole=是｜拦截臂数 1｜静态 ret300 49.88% / max600 98.232% / min600 -6.082%｜AF act=high path=high_skip
  - `mm_early_wave_crowd`（participation·参与结构·早买首波钱包拥挤）：**首波钱包数 14**
- 信号 2026-12-20T08:55:10+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_heavy_sell_pressure`（factor_gate_mm_heavy_sell_pressure）｜sole=否｜拦截臂数 5｜静态 ret300 49.689% / max600 82.108% / min600 -12.783%｜AF act=high path=high_skip
  - `mm_heavy_sell_pressure`（dumping·砸盘出货·买前卖压偏重）：**块窗净额失衡度-6.67% 买点价较发行价118.56%**
  - `mm_holder_stall`（participation·参与结构·持有人增长停滞）：**持有人数中位数 未上升**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 1/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 -6.67%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 4.073836631381788B**
- 信号 2026-12-20T08:54:52.9+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_reg_post_gap_buy_thin`（factor_gate_mm_reg_post_gap_buy_thin）｜sole=是｜拦截臂数 1｜静态 ret300 47.849% / max600 95.546% / min600 -7.355%｜AF act=high path=high_skip
  - `mm_reg_post_gap_buy_thin`（entry·点位形态·上涨腿断档后买盘薄）：**空档后买入 0.2594B（空档 2s）**
- 信号 2026-12-20T08:54:56.5+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_fast_block_pull`（factor_gate_mm_fast_block_pull）｜sole=否｜拦截臂数 2｜静态 ret300 39.778% / max600 84.871% / min600 -12.413%｜AF act=high path=high_skip
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 80.39%**
  - `mm_low_block_liquidity`（liquidity·活跃度流动性·单块成交额过小弱庄）：**块成交额中位 0.2077B｜买笔占比 95.24%｜0.19B级买家 6**
- 信号 2026-12-20T08:58:34.3+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 3｜静态 ret300 20.103% / max600 87.96% / min600 0%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 4.45%｜历史最高较首价 189.73%｜近60s笔数 14**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.297B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -1.36%**
- 信号 2026-12-20T08:59:58.45+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 3｜静态 ret300 25.386% / max600 88.247% / min600 -11.195%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 4.37%｜历史最高较首价 205.73%｜近60s笔数 12**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 17.77%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.297B**

#### Bridge `0x18796ebfd6598b1f04938a8c33706ca88cf07777`
- 桶 **B**｜最高涨幅 1048.65%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 127 笔/15.74 BNB/74 钱包/+336.26%｜见顶 1281s（1m 第 21 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band, high_hold_peak_dry；soleArms=无（全为多臂共拦）
- 信号 2026-12-19T07:46:19.65+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 16.045% / max600 71.75% / min600 -16.701%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 48.72%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 15.63%**
  - `high_hold_sybil_cluster_overhang`（participation·参与结构·Sybil 大簇持仓过重）：**Sybil大簇持仓占流通 21.7%**
- 信号 2026-12-19T07:45:49.5+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 4｜静态 ret300 37.132% / max600 115.413% / min600 0%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 6.6%｜历史最高较首价 401.03%｜近60s笔数 22**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -3.04%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -27.69%**
  - `high_hold_sybil_cluster_overhang`（participation·参与结构·Sybil 大簇持仓过重）：**Sybil大簇持仓占流通 22.5%**
- 信号 2026-12-19T07:47:19.05+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 -16.947% / max600 47.973% / min600 -28.232%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 23.13%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 30.12%**
  - `high_hold_sybil_cluster_overhang`（participation·参与结构·Sybil 大簇持仓过重）：**Sybil大簇持仓占流通 23%**

#### 量子羊 `0x15f178819349de92b49f2a8f6f51a17d2d657777`
- 桶 **B**｜最高涨幅 1033.16%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 96 笔/8.43 BNB/65 钱包/+149.06%｜见顶 3032s（1m 第 50 根）｜末价相对峰值 0%
- pointTypes=market_maker_regular_pit；legs=buy_1_26；primaryGate=fp；primaryArms=mm_fast_block_pull, mm_pulse_leg；soleArms=无（全为多臂共拦）
- 信号 2026-12-20T13:37:26.9+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_fast_block_pull`（factor_gate_mm_fast_block_pull）｜sole=否｜拦截臂数 4｜静态 ret300 78.432% / max600 164.75% / min600 -19.186%｜AF act=high path=high_skip
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 98.1%**
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 4.427989091302733B**
  - `mm_reg_post_gap_buy_thin`（entry·点位形态·上涨腿断档后买盘薄）：**空档后买入 0.495B（空档 2s）**
- 信号 2026-12-20T13:37:30.05+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_fast_block_pull`（factor_gate_mm_fast_block_pull）｜sole=否｜拦截臂数 2｜静态 ret300 86.02% / max600 172.245% / min600 -16.898%｜AF act=high path=high_skip
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 62.11%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 5.1331241253661855B**
- 信号 2026-12-20T13:37:21.95+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_pulse_leg`（factor_gate_mm_pulse_leg）｜sole=否｜拦截臂数 2｜静态 ret300 161.362% / max600 288.821% / min600 0%｜AF act=high path=high_skip
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_reg_effective_buyers_thin`（participation·参与结构·有效独立买家过少）：**300s有效独立买家 13 / 60s买入笔 14**

#### MOONCAT `0x80c5c3e6d1fe5a5f0a130db5749eb88fb6497777`
- 桶 **B**｜最高涨幅 980.77%｜分类 high_mcap｜平台 flap｜形态 快速阶梯拉升｜首60s 25 笔/2.32 BNB/21 钱包/+33.1%｜见顶 485s（1m 第 8 根）｜末价相对峰值 0%
- pointTypes=market_maker_late_pit；legs=buy_4_31；primaryGate=fp；primaryArms=mm_recent_block_rise；soleArms=mm_recent_block_rise
- 信号 2026-12-21T01:01:46.2+00:00｜market_maker_late_pit/buy_4_31 T1｜primaryGate=fp primaryArm=`mm_recent_block_rise`（factor_gate_mm_recent_block_rise）｜sole=是｜拦截臂数 1｜静态 ret300 144.131% / max600 321.304% / min600 -18.517%｜AF act=mid path=mid_full
  - `mm_recent_block_rise`（entry·点位形态·近期单块急拉）：**近30s最大单块涨幅 58.88%｜全史最大 58.88%**

#### 美羊羊 `0x085e2ba99b3af1838c5ba7207f3d2f6b5a477777`
- 桶 **B**｜最高涨幅 922.27%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 7 笔/1.24 BNB/4 钱包/+0%｜见顶 17542s（1m 第 292 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry, high_hold_thin_turnover；soleArms=无（全为多臂共拦）
- 信号 2026-12-19T08:58:04.65+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 2｜静态 ret300 26.189% / max600 38.014% / min600 -3.908%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 4%｜历史最高较首价 103.12%｜近60s笔数 14**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 161s｜famous累计买入 0**
- 信号 2026-12-19T08:57:30.45+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_thin_turnover`（factor_gate_high_hold_thin_turnover）｜sole=否｜拦截臂数 2｜静态 ret300 25.002% / max600 41.959% / min600 0%｜AF act=low path=reject_low
  - `high_hold_thin_turnover`（liquidity·活跃度流动性·高市值低换手空心）：**市值 13.379941776999999B｜近60s成交额 0.3088637914107145B｜60s换手 2.31%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 161s｜famous累计买入 0**
- 信号 2026-12-19T08:58:43.8+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 4｜静态 ret300 18.256% / max600 47.182% / min600 -5.772%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 4%｜历史最高较首价 107.13%｜近60s笔数 15**
  - `high_hold_thin_roundtrip`（anti_cheat·反作弊识别·原数往返微单撑线）：**原数卖回占比 95.83%｜跨地址同额配对 12 笔｜笔均/全市场笔均 16.4%**
  - `high_hold_thin_turnover`（liquidity·活跃度流动性·高市值低换手空心）：**市值 14.609448114B｜近60s成交额 0.38450455946478823B｜60s换手 2.63%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 161s｜famous累计买入 0**

#### ZC `0xe3e2ade9d4419c53a06c0cc726e11698e1b27777`
- 桶 **B**｜最高涨幅 919.91%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 367 笔/16.34 BNB/104 钱包/+154.46%｜见顶 844s（1m 第 14 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail/market_maker_regular_pit；legs=buy_2_27/buy_1_26；primaryGate=fp；primaryArms=high_hold_60s_band, mm_multi_wallet_bundle, mm_notorious_holder, mm_pulse_leg；soleArms=无（全为多臂共拦）
- 信号 2026-12-20T15:47:25.4+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 8.391% / max600 205.007% / min600 -15.478%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -10.76%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 44.56%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -22.52%**
- 信号 2026-12-20T15:48:34.7+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 40.302% / max600 217.525% / min600 -12.009%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -10.26%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 45.22%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.3030908637169773B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -0.02%**
- 信号 2026-12-20T15:42:30.65+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_multi_wallet_bundle`（factor_gate_mm_multi_wallet_bundle）｜sole=否｜拦截臂数 3｜静态 ret300 67.51% / max600 104.558% / min600 -0.53%｜AF act=high path=high_skip
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 65.52%｜每钱包买额中位 0.1134B**
  - `mm_dev_partial_sell`（participation·参与结构·dev 自买仓已部分减持（留存 50%~75%））：**dev 自买 12.65%｜当前留存 9.49%｜留存比 75%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 5.433993644831335B**
- 信号 2026-12-20T15:42:33.8+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 6｜静态 ret300 39.953% / max600 70.386% / min600 -13.042%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通10.094445620975929% 占供应量5.248528034679585%**
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 76.91%**
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_dev_partial_sell`（participation·参与结构·dev 自买仓已部分减持（留存 50%~75%））：**dev 自买 12.65%｜当前留存 9.49%｜留存比 75%**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.4763B**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 7.858950925215561B**
- 信号 2026-12-20T15:42:36.95+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_pulse_leg`（factor_gate_mm_pulse_leg）｜sole=否｜拦截臂数 5｜静态 ret300 17.965% / max600 39.418% / min600 -27.978%｜AF act=high path=high_skip
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_dev_partial_sell`（participation·参与结构·dev 自买仓已部分减持（留存 50%~75%））：**dev 自买 12.65%｜当前留存 7.11%｜留存比 56.25%**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.8787B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 42.78%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 11.467953654914005B**
- 信号 2026-12-20T15:46:04.4+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 -0.796% / max600 101.146% / min600 -18.682%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -9.5%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 43.71%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 9.71448455826327B**

#### CZ `0xd6efae653dc3b30cee61e330766126d6f2bd7777`
- 桶 **B**｜最高涨幅 893.94%｜分类 high_mcap｜平台 flap｜形态 稳步爬升｜首60s 42 笔/4.76 BNB/29 钱包/+64.63%｜见顶 2526s（1m 第 42 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry, high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-21T03:11:15.05+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 2｜静态 ret300 -10.6% / max600 2.525% / min600 -17.619%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 6.22%｜历史最高较首价 257.09%｜近60s笔数 13**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 23.436638596999998B｜距峰回撤 9.53%**
- 信号 2026-12-21T03:08:29.9+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 -9.221% / max600 6.731% / min600 -17.017%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 22.39%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 19.63%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 23.266392847B｜距峰回撤 10.18%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 7.327801982576846B**
- 信号 2026-12-21T03:09:05+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 -8.965% / max600 12.082% / min600 -12.856%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -7.51%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 22.155648388B｜距峰回撤 14.47%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 7.477885370790765B**

#### 理财羊 `0x53b3929e93ff8a75a181a690f57ae132bd0f7777`
- 桶 **B**｜最高涨幅 821.69%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 105 笔/8.77 BNB/73 钱包/+82.19%｜见顶 10127s（1m 第 168 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail/market_maker_regular_pit；legs=buy_2_27/buy_1_26；primaryGate=fp；primaryArms=high_hold_peak_dry, mm_double_giant_block；soleArms=high_hold_peak_dry
- 信号 2026-12-19T09:08:58.3+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 2｜静态 ret300 11.288% / max600 30.879% / min600 -10.852%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 3.51%｜历史最高较首价 118.49%｜近60s笔数 13**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -0.93%**
- 信号 2026-12-19T09:10:40.9+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 3｜静态 ret300 15.18% / max600 42.804% / min600 0%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 2.97%｜历史最高较首价 118.49%｜近60s笔数 8**
  - `high_hold_thin_turnover`（liquidity·活跃度流动性·高市值低换手空心）：**市值 15.864554732999999B｜近60s成交额 0.45505928979043236B｜60s换手 2.87%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.2976B**
- 信号 2026-12-19T09:05:21.15+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 6｜静态 ret300 -1.382% / max600 44.504% / min600 -14.655%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和3.04B**
  - `mm_burst_then_dry`（entry·点位形态·短时突拉后流动性消减）：**最大单块买额 1.84B｜峰后流动性比 13.21%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.84B**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.5053B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 38.12%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 4.766347510530625B**
- 信号 2026-12-19T09:08:22.3+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=是｜拦截臂数 1｜静态 ret300 11.817% / max600 33.008% / min600 -9.402%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 3.68%｜历史最高较首价 118.49%｜近60s笔数 22**

#### ElonGoat `0x9c654e07f0f657d202a57564c325976506007777`
- 桶 **B**｜最高涨幅 741.91%｜分类 high_mcap｜平台 flap｜形态 首2分钟急拉见顶｜首60s 179 笔/31.80 BNB/113 钱包/+565.77%｜见顶 76s（1m 第 1 根）｜末价相对峰值 -85.96%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry；soleArms=无（全为多臂共拦）
- 信号 2026-12-20T00:39:38.95+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 6｜静态 ret300 -5.819% / max600 4.96% / min600 -10.305%｜AF act=mid path=mid_full
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 2.37%｜历史最高较首价 741.91%｜近60s笔数 7**
  - `high_hold_long_gap`（liquidity·流动性·买前长断档）：**买前最长 tick 静默 803s｜上次长断档结束距今 8.95s**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 803s｜famous累计买入 0.9887157103162746**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 55.39%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.34419540371467794B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -100.31%**
- 信号 2026-12-20T00:09:42.9+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 5｜静态 ret300 -7.02% / max600 0% / min600 -7.02%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 2.37%｜历史最高较首价 741.91%｜近60s笔数 2**
  - `high_hold_thin_turnover`（liquidity·活跃度流动性·高市值低换手空心）：**市值 24.26999406963851B｜近60s成交额 0.06152462727645501B｜60s换手 0.25%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 803s｜famous累计买入 0.9887157103162746**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 55.86%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -43.09%**

#### SOMA `0xbea372d5baa3b5b35813e0a8a3dab7db51267777`
- 桶 **B**｜最高涨幅 735.63%｜分类 high_mcap｜平台 flap｜形态 稳步爬升｜首60s 85 笔/9.62 BNB/53 钱包/+175.27%｜见顶 775s（1m 第 12 根）｜末价相对峰值 -87.53%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry, high_hold_60s_band；soleArms=high_hold_peak_dry
- 信号 2026-12-20T08:21:51.65+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=是｜拦截臂数 1｜静态 ret300 126.392% / max600 196.91% / min600 0%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 2.57%｜历史最高较首价 226.36%｜近60s笔数 14**
- 信号 2026-12-20T08:23:21.2+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=是｜拦截臂数 1｜静态 ret300 116.46% / max600 150.191% / min600 -7.031%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 2.16%｜历史最高较首价 241.84%｜近60s笔数 22**
- 信号 2026-12-20T08:22:22.25+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 2｜静态 ret300 97.884% / max600 150.132% / min600 -8.61%｜AF act=mid path=mid_full
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 26.78%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 16.36%**

#### BIBI `0xc8cd5243dc5eccf89cd5f3cab69d7a342912ffff`
- 桶 **B**｜最高涨幅 734.92%｜分类 high_mcap｜平台 fourmeme｜形态 稳步爬升｜首60s 15 笔/1.46 BNB/10 钱包/+20.2%｜见顶 851s（1m 第 14 根）｜末价相对峰值 -85.51%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry；soleArms=无（全为多臂共拦）
- 信号 2026-12-20T23:19:34.9+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 7｜静态 ret300 -0.83% / max600 0% / min600 -6.65%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 3.97%｜历史最高较首价 734.92%｜近60s笔数 4**
  - `high_hold_long_gap`（liquidity·流动性·买前长断档）：**买前最长 tick 静默 778s｜上次长断档结束距今 168.9s**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -0.7%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 16.65%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 91 → 现 82（Δ-9 / -9.89%）**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 778s｜famous累计买入 0**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -56.09%**
- 信号 2026-12-20T23:17:33.85+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 8｜静态 ret300 10.104% / max600 10.875% / min600 0%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 3.97%｜历史最高较首价 734.92%｜近60s笔数 10**
  - `high_hold_long_gap`（liquidity·流动性·买前长断档）：**买前最长 tick 静默 778s｜上次长断档结束距今 47.85s**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 55.47%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 13.28%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 91 → 现 82（Δ-9 / -9.89%）**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 778s｜famous累计买入 0**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.4852941176470588B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -60.41%**
- 信号 2026-12-20T23:16:52+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 8｜静态 ret300 14.408% / max600 15.209% / min600 -5.723%｜AF act=mid path=mid_full
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 3.97%｜历史最高较首价 734.92%｜近60s笔数 7**
  - `high_hold_long_gap`（liquidity·流动性·买前长断档）：**买前最长 tick 静默 778s｜上次长断档结束距今 6s**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 49.62%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 12.53%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 91 → 现 83（Δ-8 / -8.79%）**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 778s｜famous累计买入 0**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.3639705882352941B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -64.08%**

#### 如意羊 `0x9f7bebee37d4b4bf2e303b6e948157821f827777`
- 桶 **B**｜最高涨幅 697.11%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 37 笔/3.65 BNB/31 钱包/+45.05%｜见顶 4251s（1m 第 70 根）｜末价相对峰值 -78.97%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_thin_roundtrip, high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-20T13:00:41.55+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_thin_roundtrip`（factor_gate_high_hold_thin_roundtrip）｜sole=否｜拦截臂数 3｜静态 ret300 -13.776% / max600 10.652% / min600 -15.219%｜AF act=low path=reject_low
  - `high_hold_thin_roundtrip`（anti_cheat·反作弊识别·原数往返微单撑线）：**原数卖回占比 90.03%｜跨地址同额配对 377 笔｜笔均/全市场笔均 4.1%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 1601s｜famous累计买入 0**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 53.67%**
- 信号 2026-12-20T12:58:05.85+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 13.825% / max600 22.097% / min600 -6.45%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -20.53%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -19.88%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 1601s｜famous累计买入 0**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 53.48%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -168.58%**
- 信号 2026-12-20T13:00:10.95+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 -14.231% / max600 11.056% / min600 -14.91%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -0.87%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 1601s｜famous累计买入 0**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 53.66%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.2999788636853232B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -26.49%**

#### Bifold `0x8af22e11a79b9590362374b3ccb61e9c3d8c7777`
- 桶 **B**｜最高涨幅 672.40%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 121 笔/9.60 BNB/65 钱包/+135.93%｜见顶 2564s（1m 第 42 根）｜末价相对峰值 -85.3%
- pointTypes=mm_early_confirm/high_hold_retail/high_momentum_cool_turnover；legs=buy_3_29/buy_2_27/buy_6_25；primaryGate=fp；primaryArms=mm_early_high_ath, high_hold_60s_band, mm_early_low_exact_sell, high_hold_near_peak_high_cap；soleArms=mm_early_low_exact_sell, high_hold_near_peak_high_cap
- 信号 2026-12-20T11:43:06.25+00:00｜mm_early_confirm/buy_3_29 T1｜primaryGate=fp primaryArm=`mm_early_high_ath`（factor_gate_mm_early_high_ath）｜sole=否｜拦截臂数 2｜静态 ret300 44.519% / max600 77.786% / min600 -36.049%｜AF act=high path=high_skip
  - `mm_early_high_ath`（entry·点位形态·早买点历史最高已涨过高）：**历史最高较发行地板 180.24%**
  - `mm_early_wave_crowd`（participation·参与结构·早买首波钱包拥挤）：**首波钱包数 15**
- 信号 2026-12-20T11:46:29.1+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 -43.471% / max600 12.797% / min600 -48.082%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 15.82%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 27.35%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 21.719418952B｜距峰回撤 5.93%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 8.8661239933134B**
- 信号 2026-12-20T11:43:02.65+00:00｜high_momentum_cool_turnover/buy_6_25 T1｜primaryGate=fp primaryArm=`mm_early_low_exact_sell`（factor_gate_mm_early_low_exact_sell）｜sole=是｜拦截臂数 1｜静态 ret300 10.304% / max600 59.134% / min600 -42.758%｜AF act=high path=high_skip
  - `mm_early_low_exact_sell`（participation·参与结构·早买前原数卖回占比过低）：**卖单原数卖回占比 0%**
- 信号 2026-12-20T11:43:34.6+00:00｜mm_early_confirm/buy_3_29 T3｜primaryGate=fp primaryArm=`mm_early_high_ath`（factor_gate_mm_early_high_ath）｜sole=否｜拦截臂数 4｜静态 ret300 24.657% / max600 95.765% / min600 -9.894%｜AF act=high path=high_skip
  - `mm_early_high_ath`（entry·点位形态·早买点历史最高已涨过高）：**历史最高较发行地板 180.24%**
  - `mm_post_peak_dry`（entry·点位形态·峰后流动性枯竭）：**峰后流动性比 10.03%**
  - `mm_first_big_buy_stale`（entry·点位形态·首个大买入块距今过久）：**首大买入(0.8B)距今 35.6s**
  - `mm_early_wave_crowd`（participation·参与结构·早买首波钱包拥挤）：**首波钱包数 15**
- 信号 2026-12-20T11:47:25.35+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_near_peak_high_cap`（factor_gate_high_hold_near_peak_high_cap）｜sole=是｜拦截臂数 1｜静态 ret300 -31.146% / max600 14.968% / min600 -47.083%｜AF act=high path=high_skip
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 21.309362677B｜距峰回撤 7.7%**
- 信号 2026-12-20T11:48:06.3+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 -22.17% / max600 2.011% / min600 -46.464%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -0.65%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 8.146636323868663B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.3564B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -3.15%**
- 信号 2026-12-20T11:43:30.1+00:00｜mm_early_confirm/buy_3_29 T2｜primaryGate=fp primaryArm=`mm_early_high_ath`（factor_gate_mm_early_high_ath）｜sole=否｜拦截臂数 4｜静态 ret300 33.73% / max600 73.275% / min600 -20.245%｜AF act=high path=high_skip
  - `mm_early_high_ath`（entry·点位形态·早买点历史最高已涨过高）：**历史最高较发行地板 180.24%**
  - `mm_post_peak_dry`（entry·点位形态·峰后流动性枯竭）：**峰后流动性比 10.24%**
  - `mm_first_big_buy_stale`（entry·点位形态·首个大买入块距今过久）：**首大买入(0.8B)距今 31.1s**
  - `mm_early_wave_crowd`（participation·参与结构·早买首波钱包拥挤）：**首波钱包数 15**

#### 月亮猫 `0x350ea5268f25777070bf73b854a4a09dbc377777`
- 桶 **B**｜最高涨幅 649.80%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 43 笔/4.94 BNB/28 钱包/+88.1%｜见顶 393s（1m 第 6 根）｜末价相对峰值 -86.5%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band, high_hold_peak_dry；soleArms=无（全为多臂共拦）
- 信号 2026-12-21T01:10:21.2+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 -53.991% / max600 6.423% / min600 -63.118%｜AF act=mid path=mid_full
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -55.81%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -39.27%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 8.570952187227295B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -105.21%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 8 钱包**
- 信号 2026-12-21T01:11:06.2+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 4｜静态 ret300 -56.896% / max600 10.33% / min600 -61.764%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 5.49%｜历史最高较首价 649.8%｜近60s笔数 17**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -26.95%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -93.81%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 8 钱包**
- 信号 2026-12-21T01:06:20.25+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 -19.828% / max600 124.09% / min600 -68.231%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -31.3%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 75 → 现 60（Δ-15 / -20%）**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 11.659201092375463B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.65934B**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 8 钱包**

#### 뚜비 `0x8af0b04f4d6339cc7272a4db7f3395f7307a7777`
- 桶 **B**｜最高涨幅 626.89%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 40 笔/3.40 BNB/24 钱包/+11.03%｜见顶 33917s（1m 第 565 根）｜末价相对峰值 -84.24%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band；soleArms=high_hold_60s_band
- 信号 2026-12-19T13:11:13.1+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 -24.45% / max600 42.049% / min600 -36.919%｜AF act=mid path=mid_full
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -6.92%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 21.304602509134437B｜距峰回撤 8.14%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 8.059147095346741B**
- 信号 2026-12-19T13:12:57.5+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=是｜拦截臂数 1｜静态 ret300 -13.176% / max600 70.564% / min600 -24.256%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -3.06%**
- 信号 2026-12-19T13:12:26.45+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 -12.789% / max600 93.388% / min600 -14.12%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -23.39%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 9.175073797510365B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -41.87%**

#### One `0x225a5091e05b48e4772bc04a223330af04697777`
- 桶 **B**｜最高涨幅 586.61%｜分类 high_mcap｜平台 flap｜形态 稳步爬升｜首60s 273 笔/20.40 BNB/145 钱包/+272.38%｜见顶 668s（1m 第 11 根）｜末价相对峰值 -84.56%
- pointTypes=mm_early_confirm/high_hold_retail/market_maker_regular_pit；legs=buy_3_29/buy_2_27/buy_1_26；primaryGate=fp；primaryArms=mm_double_giant_block, high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-19T10:12:32.2+00:00｜mm_early_confirm/buy_3_29 T1｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 2｜静态 ret300 64.43% / max600 163.326% / min600 -6.475%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和3.37B**
  - `mm_early_low_exact_sell`（participation·参与结构·早买前原数卖回占比过低）：**卖单原数卖回占比 0%**
- 信号 2026-12-19T10:18:14.2+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 80.354% / max600 82.044% / min600 0%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -5.97%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 56.69%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.3260860268899856B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -0.82%**
- 信号 2026-12-19T10:12:32.65+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 4｜静态 ret300 52.529% / max600 144.266% / min600 -13.244%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和3.37B**
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 2.28B**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 5.292285762228614B**
- 信号 2026-12-19T10:12:38.95+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 5｜静态 ret300 38.16% / max600 137.238% / min600 -15.741%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和3.87B**
  - `mm_big_buyer_dumping`（dumping·出货·大单钱包已开始出货）：**最大单笔买入1.5B 最近一笔卖出距今6s**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 2.28B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 18.98%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 12.956409071082335B**
- 信号 2026-12-19T10:16:00.1+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 43.863% / max600 70.126% / min600 -12.879%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -5.88%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 22.742948301000002B｜距峰回撤 19.16%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -24.47%**
- 信号 2026-12-19T10:12:35.8+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 7｜静态 ret300 26.91% / max600 103.239% / min600 -27.816%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和3.87B**
  - `mm_big_buyer_dumping`（dumping·出货·大单钱包已开始出货）：**最大单笔买入1.5B 最近一笔卖出距今2.8s**
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 97.68%**
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 61.7%｜每钱包买额中位 0.1175B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 2.28B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 47.04%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 10.902145231625235B**
- 信号 2026-12-19T10:17:06.25+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 40.221% / max600 72.807% / min600 -11.507%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -8.51%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 56.39%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 6.846108654555159B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -31.27%**

#### 恶俗大叔 `0xaf262cf943d513582534a2353289ab1316657777`
- 桶 **B**｜最高涨幅 584.46%｜分类 high_mcap｜平台 flap｜形态 首2分钟急拉见顶｜首60s 455 笔/34.21 BNB/183 钱包/+537.83%｜见顶 52s（1m 第 0 根）｜末价相对峰值 -85.71%
- pointTypes=high_hold_retail/market_maker_regular_pit/mm_early_confirm；legs=buy_2_27/buy_1_26/buy_3_29；primaryGate=fp；primaryArms=high_hold_60s_band, mm_double_giant_block；soleArms=无（全为多臂共拦）
- 信号 2026-12-20T15:09:14.35+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 -14.447% / max600 16.373% / min600 -32.455%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -0.39%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 48.15%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**
- 信号 2026-12-20T15:01:30.55+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 6｜静态 ret300 62.494% / max600 213.414% / min600 -15.341%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和3.04B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.98B**
  - `mm_first_block_pump_fade`（entry·点位形态·首块急拉后买盘衰减）：**首块较发行价涨幅 58.26%｜首块买额占全部买入 28.01%**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.5005B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 44.78%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 6.903741753301249B**
- 信号 2026-12-20T15:01:33.7+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 5｜静态 ret300 49.107% / max600 202.393% / min600 -18.351%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和3.04B**
  - `mm_burst_then_dry`（entry·点位形态·短时突拉后流动性消减）：**最大单块买额 1.98B｜峰后流动性比 14.26%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.98B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 36.18%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 8.672518513195703B**
- 信号 2026-12-20T15:01:36.85+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 5｜静态 ret300 -17.423% / max600 150.146% / min600 -32.458%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和3.26B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.98B**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 2/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 37.18%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 11.29473066971271B**
- 信号 2026-12-20T15:09:44.95+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 -20.496% / max600 1.395% / min600 -41.149%｜AF act=ultra path=reject_ultra
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 21.51%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 15.14%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 48.43%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.33220670339540787B**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**
- 信号 2026-12-20T15:08:04.75+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 6｜静态 ret300 -2.63% / max600 21.538% / min600 -23.744%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -12.73%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -19.25%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 47.63%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 10.40677305497656B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -5.28%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**
- 信号 2026-12-20T15:01:29.2+00:00｜mm_early_confirm/buy_3_29 T1｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 4｜静态 ret300 111.603% / max600 290.387% / min600 0%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和2.77B**
  - `mm_early_high_ath`（entry·点位形态·早买点历史最高已涨过高）：**历史最高较发行地板 181.36%**
  - `mm_early_low_exact_sell`（participation·参与结构·早买前原数卖回占比过低）：**卖单原数卖回占比 0%**
  - `mm_early_first_block_pump`（entry·点位形态·早买首块脉冲追高）：**首块较发行价 95.38%**

#### 树懒 `0x004646adf281376c3eede8558fc68cea16747777`
- 桶 **B**｜最高涨幅 577.10%｜分类 high_mcap｜平台 flap｜形态 稳步爬升｜首60s 179 笔/11.39 BNB/71 钱包/+68.81%｜见顶 932s（1m 第 15 根）｜末价相对峰值 -76.14%
- pointTypes=high_hold_retail/market_maker_regular_pit/market_maker_late_pit/mm_early_confirm；legs=buy_2_27/buy_1_26/buy_4_31/buy_3_29；primaryGate=fp；primaryArms=high_hold_sell_tick_heavy, mm_notorious_holder, high_hold_60s_band, mm_recent_block_rise, mm_early_block_liq_uniform；soleArms=mm_early_block_liq_uniform
- 信号 2026-12-19T09:57:40.25+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_sell_tick_heavy`（factor_gate_high_hold_sell_tick_heavy）｜sole=否｜拦截臂数 3｜静态 ret300 180.362% / max600 266.333% / min600 0%｜AF act=high path=high_skip
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 53.27%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.29741688707004144B**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 10 钱包**
- 信号 2026-12-19T09:53:15.65+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 3｜静态 ret300 57.893% / max600 214.307% / min600 -41.386%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通17.46997774487553% 占供应量6.042138822188811%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.36B**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 5.74056090463628B**
- 信号 2026-12-19T09:53:18.8+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 6｜静态 ret300 33.157% / max600 160.623% / min600 -51.397%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通13.475725082002723% 占供应量6.042138822188811%**
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 58.37%**
  - `mm_exact_roundtrip`（anti_cheat·反作弊识别·原数买回原数卖回）：**原数卖回卖单占比 60%｜跨地址同额配对 2 笔｜同钱包往返钱包占比 14.29%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.36B**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 2/4**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 8.198532594927295B**
- 信号 2026-12-19T10:12:48.4+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 7｜静态 ret300 -13.417% / max600 10.451% / min600 -25.372%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -24.93%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -17.29%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 215 → 现 196（Δ-19 / -8.84%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 55.87%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 7.532805488461821B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -41.25%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 10 钱包**
- 信号 2026-12-19T09:57:47.9+00:00｜market_maker_late_pit/buy_4_31 T1｜primaryGate=fp primaryArm=`mm_recent_block_rise`（factor_gate_mm_recent_block_rise）｜sole=否｜拦截臂数 2｜静态 ret300 53.134% / max600 83.195% / min600 -36.433%｜AF act=mid path=mid_full
  - `mm_recent_block_rise`（entry·点位形态·近期单块急拉）：**近30s最大单块涨幅 44.74%｜全史最大 44.74%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 10 钱包**
- 信号 2026-12-19T09:53:22.4+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 7｜静态 ret300 36.703% / max600 181.232% / min600 -47.554%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通14.215619668232685% 占供应量6.042138822188811%**
  - `mm_holder_stall`（participation·参与结构·持有人增长停滞）：**持有人数中位数 未上升**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.36B**
  - `mm_low_block_liquidity`（liquidity·活跃度流动性·单块成交额过小弱庄）：**块成交额中位 0.1537B｜买笔占比 60%｜0.19B级买家 16**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 1/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 25.28%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 8.679110129152289B**
- 信号 2026-12-19T09:58:46.85+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_sell_tick_heavy`（factor_gate_high_hold_sell_tick_heavy）｜sole=否｜拦截臂数 5｜静态 ret300 52.365% / max600 117.437% / min600 -28.729%｜AF act=high path=high_skip
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 53.69%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 23.21864143496472B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.4458563065513067B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -27.06%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 10 钱包**
- 信号 2026-12-19T09:53:14.75+00:00｜mm_early_confirm/buy_3_29 T1｜primaryGate=fp primaryArm=`mm_early_block_liq_uniform`（factor_gate_mm_early_block_liq_uniform）｜sole=是｜拦截臂数 1｜静态 ret300 73.874% / max600 246.119% / min600 -35.453%｜AF act=high path=high_skip
  - `mm_early_block_liq_uniform`（liquidity·流动性·早买各块成交额过于均匀）：**块成交额变异系数 0.321**

#### Fsoul `0x410c436566de602735fce487de9cb5840ee07777`
- 桶 **B**｜最高涨幅 576.53%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 226 笔/17.33 BNB/116 钱包/+149.26%｜见顶 1309s（1m 第 21 根）｜末价相对峰值 -85.65%
- pointTypes=high_hold_retail/market_maker_regular_pit；legs=buy_2_27/buy_1_26；primaryGate=fp；primaryArms=high_hold_60s_band, mm_pulse_leg, mm_multi_wallet_bundle, high_hold_peak_dry, mm_notorious_holder；soleArms=high_hold_peak_dry
- 信号 2026-12-19T14:54:45.85+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 54.45% / max600 110.956% / min600 -23.626%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 46.41%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 24.41%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 56.67%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 7.543922437943492B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.297B**
- 信号 2026-12-19T14:48:19.3+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_pulse_leg`（factor_gate_mm_pulse_leg）｜sole=否｜拦截臂数 6｜静态 ret300 -22.979% / max600 61.381% / min600 -44.975%｜AF act=high path=high_skip
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_burst_then_dry`（entry·点位形态·短时突拉后流动性消减）：**最大单块买额 1.61B｜峰后流动性比 10.74%**
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 69.23%｜每钱包买额中位 0.055B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.61B**
  - `mm_uniform_buy_amount`（organized·组织性协同·买单额度同区间（单庄分仓））：**核心带买额比 2.02×｜核心带笔数 14**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 4.271234718194526B**
- 信号 2026-12-19T14:55:32.65+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 31.155% / max600 136.213% / min600 -8.445%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -10.71%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 12.87645998260289B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.34825B**
- 信号 2026-12-19T14:48:26.95+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_multi_wallet_bundle`（factor_gate_mm_multi_wallet_bundle）｜sole=否｜拦截臂数 4｜静态 ret300 -46.766% / max600 11.291% / min600 -62.054%｜AF act=high path=high_skip
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 65.31%｜每钱包买额中位 0.095B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.61B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 41.98%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 10.879407411341328B**
- 信号 2026-12-19T14:56:41.95+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=是｜拦截臂数 1｜静态 ret300 23.046% / max600 127.159% / min600 -0.716%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 5.31%｜历史最高较首价 253.65%｜近60s笔数 17**
- 信号 2026-12-19T14:48:23.8+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 5｜静态 ret300 -14.721% / max600 78.682% / min600 -39.076%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通13.922111469681377% 占供应量5.348911167027431%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.61B**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 2/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 45.81%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 7.203674829542248B**

#### LOCKIN `0xb4790f64afac17510a9617a2d86b31c399f97777`
- 桶 **B**｜最高涨幅 524.48%｜分类 high_mcap｜平台 flap｜形态 快速阶梯拉升｜首60s 94 笔/9.11 BNB/56 钱包/+53.94%｜见顶 302s（1m 第 5 根）｜末价相对峰值 -85.6%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band, high_hold_peak_dry；soleArms=无（全为多臂共拦）
- 信号 2026-12-20T00:07:49.5+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 4.398% / max600 34.569% / min600 -22.708%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -41.66%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -35.9%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 56.16%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 8.666436601481738B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -117.36%**
- 信号 2026-12-20T00:08:20.55+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 15.037% / max600 42.812% / min600 -17.974%｜AF act=mid path=mid_full
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -0.73%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -31.22%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 9.811704416924721B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -127.29%**
- 信号 2026-12-20T00:09:52.35+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 4｜静态 ret300 26.79% / max600 41.426% / min600 -18.035%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 1.93%｜历史最高较首价 524.48%｜近60s笔数 20**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 79 → 现 74（Δ-5 / -6.33%）**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.42884656434831336B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -35.42%**

#### 红太狼 `0x7b2f5e88aec3a829e3cfe1676fa2406ea5807777`
- 桶 **B**｜最高涨幅 514.81%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 59 笔/4.16 BNB/41 钱包/+69.5%｜见顶 57553s（1m 第 959 根）｜末价相对峰值 -68.31%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band, high_hold_net_buy_negative；soleArms=high_hold_net_buy_negative
- 信号 2026-12-20T10:51:36.5+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 2｜静态 ret300 12.562% / max600 41.422% / min600 -26.861%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -12.37%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 8.341064783561478B**
- 信号 2026-12-20T10:52:13.4+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_net_buy_negative`（factor_gate_high_hold_net_buy_negative）｜sole=是｜拦截臂数 1｜静态 ret300 33.88% / max600 47.378% / min600 -23.78%｜AF act=high path=high_skip
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -6.79%**
- 信号 2026-12-20T10:52:43.55+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_net_buy_negative`（factor_gate_high_hold_net_buy_negative）｜sole=是｜拦截臂数 1｜静态 ret300 28.706% / max600 33.36% / min600 -31.03%｜AF act=mid path=mid_full
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -3.06%**

#### 燃烧王 `0xab7a8c1beece57c289cbfa96975a6482ebe47777`
- 桶 **B**｜最高涨幅 511.68%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 96 笔/7.72 BNB/77 钱包/+76.04%｜见顶 3974s（1m 第 66 根）｜末价相对峰值 -66.08%
- pointTypes=high_hold_retail/market_maker_regular_pit；legs=buy_2_27/buy_1_26；primaryGate=fp；primaryArms=high_hold_peak_dry, high_hold_60s_band, mm_double_giant_block；soleArms=无（全为多臂共拦）
- 信号 2026-12-20T06:40:23.05+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 2｜静态 ret300 -2.793% / max600 28.317% / min600 -15.423%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 4.62%｜历史最高较首价 148.61%｜近60s笔数 18**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 23.32%**
- 信号 2026-12-20T06:39:35.35+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 3｜静态 ret300 7.465% / max600 49.952% / min600 -1.162%｜AF act=mid path=mid_full
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 4.62%｜历史最高较首价 131.59%｜近60s笔数 6**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -3.22%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.3861B**
- 信号 2026-12-20T06:41:01.3+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 -16.732% / max600 0.247% / min600 -28.738%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 27.6%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 22.963702526B｜距峰回撤 7.51%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 102 → 现 95（Δ-7 / -6.86%）**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.3046690695646998B**
- 信号 2026-12-20T06:35:52.15+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 7｜静态 ret300 32.308% / max600 43.91% / min600 -21.483%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和2.83B**
  - `mm_burst_then_dry`（entry·点位形态·短时突拉后流动性消减）：**最大单块买额 1.53B｜峰后流动性比 2.43%**
  - `mm_exact_roundtrip`（anti_cheat·反作弊识别·原数买回原数卖回）：**原数卖回卖单占比 71.43%｜跨地址同额配对 2 笔｜同钱包往返钱包占比 3.17%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.53B**
  - `mm_dev_partial_sell`（participation·参与结构·dev 自买仓已部分减持（留存 50%~75%））：**dev 自买 18.70%｜当前留存 10.60%｜留存比 56.68%**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.5931B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 5.9%**
- 信号 2026-12-20T06:35:58+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 6｜静态 ret300 51.652% / max600 64.336% / min600 -10.339%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和2.83B**
  - `mm_burst_then_dry`（entry·点位形态·短时突拉后流动性消减）：**最大单块买额 1.53B｜峰后流动性比 3.09%**
  - `mm_exact_roundtrip`（anti_cheat·反作弊识别·原数买回原数卖回）：**原数卖回卖单占比 66.67%｜跨地址同额配对 2 笔｜同钱包往返钱包占比 4.41%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.53B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 21.59%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 4.4823096558797495B**

#### LMEOW `0xc7238553384e4240ee034e9e09be1f3f2cc37777`
- 桶 **B**｜最高涨幅 505.62%｜分类 high_mcap｜平台 flap｜形态 震荡上行（回撤大/方向反复）｜首60s 304 笔/25.80 BNB/167 钱包/+245.73%｜见顶 795s（1m 第 13 根）｜末价相对峰值 -85.19%
- pointTypes=high_hold_retail/market_maker_regular_pit；legs=buy_2_27/buy_1_26；primaryGate=fp；primaryArms=high_hold_60s_band, mm_double_giant_block；soleArms=无（全为多臂共拦）
- 信号 2026-12-20T14:36:29.8+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 6｜静态 ret300 1.556% / max600 72.743% / min600 -14.568%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -32.21%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -21.83%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 173 → 现 149（Δ-24 / -13.87%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 49.41%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 10.150307163248188B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -73.9%**
- 信号 2026-12-20T14:30:50.15+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 7｜静态 ret300 87.535% / max600 138.573% / min600 -15.363%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和2.79B**
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 57.61%**
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 99.34%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 2B**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 2/4**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.4952B**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 6.597990210184348B**
- 信号 2026-12-20T14:30:57.35+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 4｜静态 ret300 18.624% / max600 122.553% / min600 -7.898%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和2.79B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 2B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 49.28%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 6.192586359512742B**
- 信号 2026-12-20T14:30:53.3+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 4｜静态 ret300 65.79% / max600 147.265% / min600 0%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和2.79B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 2B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 41.24%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 7.1378177862901895B**
- 信号 2026-12-20T14:41:35.55+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 -7.592% / max600 58.879% / min600 -25.34%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -24.18%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 173 → 现 153（Δ-20 / -11.56%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 50.5%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -9.92%**
- 信号 2026-12-20T14:45:37.35+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 7｜静态 ret300 -0.462% / max600 18.798% / min600 -47.769%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -36.12%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -29.3%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 181 → 现 175（Δ-6 / -3.31%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 52.04%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 10.538893991172216B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.297B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -51.73%**

### 3.3 w1 B 桶逐只逐信号明细

#### ANON `0xa1496185ccd9618b35531f48a205488a5683ffff`
- 桶 **B**｜最高涨幅 1390.57%｜分类 high_mcap｜平台 fourmeme｜形态 回调后再启动（多段拉升）｜首60s 83 笔/5.87 BNB/52 钱包/+170.29%｜见顶 1697s（1m 第 28 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T14:14:40.05+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 -3.537% / max600 39.564% / min600 -41.842%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 98.85%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 40.29%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 23.61050545197947B｜距峰回撤 2.31%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 15.59540857321599B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.31892168424541806B**
- 信号 2026-12-18T14:19:38.05+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 -4.931% / max600 48.346% / min600 -38.183%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -14.44%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.5814191936446207B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -17.54%**
- 信号 2026-12-18T14:17:30.25+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 41.61% / max600 50.481% / min600 -37.293%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -20.63%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -22.07%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -72.58%**

#### WAJ `0xd4ff7c3292af3868c9c12077481fbb9f20acffff`
- 桶 **B**｜最高涨幅 1364.52%｜分类 high_mcap｜平台 fourmeme｜形态 回调后再启动（多段拉升）｜首60s 3 笔/0.47 BNB/3 钱包/+10.61%｜见顶 1392s（1m 第 23 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry, high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-19T04:26:26.15+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 3｜静态 ret300 76.826% / max600 293.985% / min600 -6.906%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 6.44%｜历史最高较首价 177.73%｜近60s笔数 12**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 26.27%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 28.55%**
- 信号 2026-12-19T04:27:11.15+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 3｜静态 ret300 99.646% / max600 256.389% / min600 -16.309%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 5.95%｜历史最高较首价 208.94%｜近60s笔数 19**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 30.18%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 23.3%**
- 信号 2026-12-19T04:29:26.6+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 126.428% / max600 256.029% / min600 -1.001%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -9.92%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -21.49%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 9.737050793290495B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.4852941176470588B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -38.72%**

#### 豆豆 `0xa7fb28baeaf44d0dbd343a0668076add4a5c7777`
- 桶 **B**｜最高涨幅 1181.61%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 188 笔/15.93 BNB/96 钱包/+354.12%｜见顶 1328s（1m 第 22 根）｜末价相对峰值 0%
- pointTypes=market_maker_regular_pit；legs=buy_1_26；primaryGate=fp；primaryArms=mm_double_giant_block；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T07:09:17.6+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 7｜静态 ret300 94.462% / max600 148.437% / min600 -3.168%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和3.82B**
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 87.1%｜每钱包买额中位 0.0685B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 2.83B**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 2/4**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.6531B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 37.04%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 13.072571359230045B**
- 信号 2026-12-18T07:09:14.45+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 7｜静态 ret300 83.702% / max600 148.522% / min600 -14.717%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和3.76B**
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 55.45%**
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 85.45%｜每钱包买额中位 0.0694B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 2.83B**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.6531B**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 10.26382611049643B**
  - `mm_reg_post_gap_buy_thin`（entry·点位形态·上涨腿断档后买盘薄）：**空档后买入 0.0496B（空档 2s）**
- 信号 2026-12-18T07:09:10.4+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 5｜静态 ret300 128.513% / max600 199.566% / min600 0%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和3.76B**
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 156.55%**
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 91.67%｜每钱包买额中位 0.0713B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 2.83B**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 6.483402819538418B**

#### 祥绵绵 `0x90f697349ff65ab2c49f7e499a1227c4df937777`
- 桶 **B**｜最高涨幅 1163.45%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 10 笔/0.61 BNB/6 钱包/+3.79%｜见顶 321677s（1m 第 5361 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band, high_hold_gap90；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T10:43:04.15+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 2｜静态 ret300 -28.181% / max600 0% / min600 -30.86%｜AF act=mid path=mid_full
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 48.38%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 117s｜famous累计买入 0.3297353932865523**
- 信号 2026-12-17T10:43:45.1+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_gap90`（factor_gate_high_hold_gap90）｜sole=否｜拦截臂数 2｜静态 ret300 -26.822% / max600 0.67% / min600 -28.204%｜AF act=high path=high_skip
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 117s｜famous累计买入 0.3297353932865523**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 7.212485986865362B**
- 信号 2026-12-17T10:42:34+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 -21.507% / max600 15.745% / min600 -21.507%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 31.52%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 18.8%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 117s｜famous累计买入 0.3297353932865523**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.49945301215704313B**

#### goat `0x91acc7cf552ca9b435c166bda41d81a3a2e37777`
- 桶 **B**｜最高涨幅 1155.19%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 157 笔/15.82 BNB/109 钱包/+385.18%｜见顶 3303s（1m 第 55 根）｜末价相对峰值 0%
- pointTypes=market_maker_regular_pit；legs=buy_1_26；primaryGate=fp；primaryArms=mm_heavy_sell_pressure；soleArms=无（全为多臂共拦）
- 信号 2026-12-19T00:02:40.5+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_heavy_sell_pressure`（factor_gate_mm_heavy_sell_pressure）｜sole=否｜拦截臂数 10｜静态 ret300 73.755% / max600 122.33% / min600 -7.864%｜AF act=high path=high_skip
  - `mm_heavy_sell_pressure`（dumping·砸盘出货·买前卖压偏重）：**块窗净额失衡度-25.41% 买点价较发行价284.32%**
  - `mm_giant_buy_block`（organized·组织性·巨大购买块）：**最大单块买额7.03B**
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和9.08B**
  - `mm_burst_then_dry`（entry·点位形态·短时突拉后流动性消减）：**最大单块买额 7.03B｜峰后流动性比 1.63%**
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 70.94%｜每钱包买额中位 0.1287B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 7.03B**
  - `mm_low_block_liquidity`（liquidity·活跃度流动性·单块成交额过小弱庄）：**块成交额中位 0.1287B｜买笔占比 63.05%｜0.19B级买家 36**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 1/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 -25.41%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 5.2262938831992924B**

#### BRRRRR `0xf15e27d17351a1817fef895e6675b6bab1b07777`
- 桶 **B**｜最高涨幅 1128.02%｜分类 high_mcap｜平台 flap｜形态 首2分钟急拉见顶｜首60s 273 笔/23.74 BNB/145 钱包/+679.27%｜见顶 94s（1m 第 1 根）｜末价相对峰值 0%
- pointTypes=high_momentum_cool_turnover/market_maker_regular_pit；legs=buy_6_25/buy_1_26；primaryGate=fp；primaryArms=mm_early_low_exact_sell, mm_double_giant_block；soleArms=mm_early_low_exact_sell
- 信号 2026-12-17T16:18:31.4+00:00｜high_momentum_cool_turnover/buy_6_25 T1｜primaryGate=fp primaryArm=`mm_early_low_exact_sell`（factor_gate_mm_early_low_exact_sell）｜sole=是｜拦截臂数 1｜静态 ret300 336.724% / max600 336.724% / min600 -5.28%｜AF act=high path=high_skip
  - `mm_early_low_exact_sell`（participation·参与结构·早买前原数卖回占比过低）：**卖单原数卖回占比 0%**
- 信号 2026-12-17T16:18:34.55+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 5｜静态 ret300 239.84% / max600 239.84% / min600 -8.26%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和3.04B**
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 103.73%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.8B**
  - `mm_first_block_pump_fade`（entry·点位形态·首块急拉后买盘衰减）：**首块较发行价涨幅 65.72%｜首块买额占全部买入 25.76%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 7.9579238441420115B**
- 信号 2026-12-17T16:18:38.6+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 5｜静态 ret300 249.344% / max600 249.344% / min600 -5.694%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和3.04B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.8B**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 1/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 46.62%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 9.536242043768898B**

#### 回首羊 `0x2cb3259147c06e9a10d408e009875ad0cf5c7777`
- 桶 **B**｜最高涨幅 1109.82%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 115 笔/11.50 BNB/70 钱包/+230.85%｜见顶 1433s（1m 第 23 根）｜末价相对峰值 0%
- pointTypes=market_maker_regular_pit；legs=buy_1_26；primaryGate=fp；primaryArms=mm_pulse_leg, mm_tail_quiet；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T04:40:24.8+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_pulse_leg`（factor_gate_mm_pulse_leg）｜sole=否｜拦截臂数 2｜静态 ret300 242.695% / max600 306.64% / min600 -2.56%｜AF act=high path=high_skip
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 4.091987096297186B**
- 信号 2026-12-18T04:40:30.2+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_tail_quiet`（factor_gate_mm_tail_quiet）｜sole=否｜拦截臂数 2｜静态 ret300 237.246% / max600 265.514% / min600 -12.414%｜AF act=high path=high_skip
  - `mm_tail_quiet`（liquidity·活跃度流动性·买点前尾窗买盘空白）：**近6s买盘 0.7599B｜近4s买盘 0.0494B｜末块间隔 7块/4s**
  - `mm_reg_post_gap_buy_thin`（entry·点位形态·上涨腿断档后买盘薄）：**空档后买入 0.0494B（空档 4s）**
- 信号 2026-12-18T04:40:47.75+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_pulse_leg`（factor_gate_mm_pulse_leg）｜sole=否｜拦截臂数 2｜静态 ret300 148.852% / max600 162.51% / min600 -14.336%｜AF act=high path=high_skip
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 5.171499824999758B**

#### 建 `0x937f51b3761b85176f4317157d7b5111a3207777`
- 桶 **B**｜最高涨幅 1083.91%｜分类 high_mcap｜平台 flap｜形态 稳步爬升｜首60s 355 笔/26.30 BNB/175 钱包/+432%｜见顶 150s（1m 第 2 根）｜末价相对峰值 0%
- pointTypes=market_maker_regular_pit；legs=buy_1_26；primaryGate=fp；primaryArms=mm_notorious_holder；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T14:36:12.95+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 5｜静态 ret300 373.453% / max600 373.453% / min600 -15.939%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通19.97576435959273% 占供应量8.768482926746191%**
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 99.01%**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 29.55%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 6.047000105877316B**
  - `mm_reg_post_gap_buy_thin`（entry·点位形态·上涨腿断档后买盘薄）：**空档后买入 0.2266B（空档 3s）**
- 信号 2026-12-17T14:36:17+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 4｜静态 ret300 447.529% / max600 447.529% / min600 0%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通22.564801858878518% 占供应量8.768482926746191%**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 2/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 28.16%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 5.573911512330462B**
- 信号 2026-12-17T14:36:09.8+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 3｜静态 ret300 391.469% / max600 391.469% / min600 -12.74%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通20.565738918265616% 占供应量8.768482926746191%**
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 98.88%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 6.252122506206956B**

#### ZERODAY `0xaf6c607cc11588837f56a43a39ffc7bdec9b7777`
- 桶 **B**｜最高涨幅 1081.30%｜分类 high_mcap｜平台 flap｜形态 快速阶梯拉升｜首60s 238 笔/19.06 BNB/121 钱包/+232.79%｜见顶 265s（1m 第 4 根）｜末价相对峰值 0%
- pointTypes=market_maker_regular_pit；legs=buy_1_26；primaryGate=fp；primaryArms=mm_multi_wallet_bundle, mm_machine_net_buy_heavy, mm_fast_block_pull；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T09:08:47.8+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_multi_wallet_bundle`（factor_gate_mm_multi_wallet_bundle）｜sole=否｜拦截臂数 2｜静态 ret300 457.552% / max600 457.552% / min600 -13.372%｜AF act=low path=reject_low
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 83.87%｜每钱包买额中位 0.1349B**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 4.923528671200828B**
- 信号 2026-12-17T09:08:55.45+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_machine_net_buy_heavy`（factor_gate_mm_machine_net_buy_heavy）｜sole=否｜拦截臂数 2｜静态 ret300 310.157% / max600 310.157% / min600 -36.273%｜AF act=high path=high_skip
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.6926B**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 8.327637218209395B**
- 信号 2026-12-17T09:08:51.4+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_fast_block_pull`（factor_gate_mm_fast_block_pull）｜sole=否｜拦截臂数 4｜静态 ret300 372.146% / max600 372.146% / min600 -26.641%｜AF act=low path=reject_low
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 81.61%**
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 65%｜每钱包买额中位 0.1349B**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 6.045476203681327B**
  - `mm_reg_post_gap_buy_thin`（entry·点位形态·上涨腿断档后买盘薄）：**空档后买入 0.0198B（空档 2s）**

#### CHEPE `0x89a2b755de7dd7a4623e7da16d412bab83e17777`
- 桶 **B**｜最高涨幅 1031.61%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 6 笔/0.77 BNB/4 钱包/+5.25%｜见顶 1044s（1m 第 17 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry, high_hold_60s_band；soleArms=high_hold_peak_dry
- 信号 2026-12-18T16:27:12.7+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 5｜静态 ret300 7.64% / max600 259.191% / min600 -13.143%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 4.14%｜历史最高较首价 216.94%｜近60s笔数 12**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 16.34%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 24.17%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 20.073569347B｜距峰回撤 0.6%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.34825B**
- 信号 2026-12-18T16:25:07.15+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 2｜静态 ret300 64.695% / max600 343.75% / min600 0%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 30.85%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 15.94%**
- 信号 2026-12-18T16:26:41.2+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=是｜拦截臂数 1｜静态 ret300 13.661% / max600 307.582% / min600 -1.441%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 4.14%｜历史最高较首价 177.64%｜近60s笔数 10**

#### ZGOAT `0x43235d66062a28f8ead3c9d04b81f7b9f9f94444`
- 桶 **B**｜最高涨幅 1017.15%｜分类 high_mcap｜平台 fourmeme｜形态 回调后再启动（多段拉升）｜首60s 260 笔/19.28 BNB/136 钱包/+310.51%｜见顶 81956s（1m 第 1365 根）｜末价相对峰值 -81.17%
- pointTypes=market_maker_regular_pit/high_hold_retail/mm_early_confirm；legs=buy_1_26/buy_2_27/buy_3_29；primaryGate=fp；primaryArms=mm_fast_block_pull, high_hold_60s_band, mm_heavy_sell_pressure, mm_multi_wallet_bundle, mm_early_high_ath；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T13:08:57.5+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_fast_block_pull`（factor_gate_mm_fast_block_pull）｜sole=否｜拦截臂数 6｜静态 ret300 3.582% / max600 128.072% / min600 -41.56%｜AF act=high path=high_skip
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 122.61%**
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 65.71%｜每钱包买额中位 0.1146B**
  - `mm_thin_main_blocks`（organized·组织性·前期主买波次超小额多钱包捆绑）：**前期捆绑波次 3 个｜最早两波次最小钱包 8 钱包｜最早两波次单钱包最大买额 0.12B**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 5.568177743780311B**
  - `mm_reg_post_gap_buy_thin`（entry·点位形态·上涨腿断档后买盘薄）：**空档后买入 0.1964B（空档 2s）**
- 信号 2026-12-18T13:14:59.8+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 6｜静态 ret300 0.625% / max600 84.75% / min600 -17.628%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 19.12%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 12.03%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 102 → 现 93（Δ-9 / -8.82%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 55.69%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.32970616934195607B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -7.69%**
- 信号 2026-12-18T13:14:29.2+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 47.184% / max600 127.6% / min600 -0.287%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -6.67%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -22.14%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 102 → 现 89（Δ-13 / -12.75%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 54.99%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -29.9%**
- 信号 2026-12-18T13:15:32.65+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 15.219% / max600 91.552% / min600 -10.207%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 16.9%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 55.29%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -4.62%**
- 信号 2026-12-18T13:09:18.2+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_heavy_sell_pressure`（factor_gate_mm_heavy_sell_pressure）｜sole=否｜拦截臂数 8｜静态 ret300 -12.815% / max600 117.174% / min600 -44.352%｜AF act=mid path=mid_full
  - `mm_heavy_sell_pressure`（dumping·砸盘出货·买前卖压偏重）：**块窗净额失衡度-46.4% 买点价较发行价270.11%**
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_holder_stall`（participation·参与结构·持有人增长停滞）：**持有人数中位数 未上升**
  - `mm_thin_main_blocks`（organized·组织性·前期主买波次超小额多钱包捆绑）：**前期捆绑波次 4 个｜最早两波次最小钱包 8 钱包｜最早两波次单钱包最大买额 0.12B**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 1/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 -46.4%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 7.0151817193188535B**
  - `mm_reg_post_gap_buy_thin`（entry·点位形态·上涨腿断档后买盘薄）：**空档后买入 0.3929B（空档 1s）**
- 信号 2026-12-18T13:08:53.45+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_multi_wallet_bundle`（factor_gate_mm_multi_wallet_bundle）｜sole=否｜拦截臂数 2｜静态 ret300 8.104% / max600 138.029% / min600 -39.008%｜AF act=high path=high_skip
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 79.31%｜每钱包买额中位 0.1146B**
  - `mm_thin_main_blocks`（organized·组织性·前期主买波次超小额多钱包捆绑）：**前期捆绑波次 3 个｜最早两波次最小钱包 8 钱包｜最早两波次单钱包最大买额 0.12B**
- 信号 2026-12-18T13:08:53+00:00｜mm_early_confirm/buy_3_29 T1｜primaryGate=fp primaryArm=`mm_early_high_ath`（factor_gate_mm_early_high_ath）｜sole=否｜拦截臂数 4｜静态 ret300 20.571% / max600 165.478% / min600 -31.975%｜AF act=high path=high_skip
  - `mm_early_high_ath`（entry·点位形态·早买点历史最高已涨过高）：**历史最高较发行地板 202.77%**
  - `mm_thin_main_blocks`（organized·组织性·前期主买波次超小额多钱包捆绑）：**前期捆绑波次 2 个｜最早两波次最小钱包 8 钱包｜最早两波次单钱包最大买额 0.12B**
  - `mm_first_big_buy_blocks`（liquidity·活跃度·首个大买入块后有交易块数不足）：**0.5B块起块数 7｜0.8B块起块数 4**
  - `mm_early_post_peak_liq_high`（entry·点位形态·早买无主导启动峰）：**峰后流动性比 87.99%**

#### 嗅嗅 `0x7221bc8bd0230c1c021e372320bc98f62ab57777`
- 桶 **B**｜最高涨幅 999.11%｜分类 high_mcap｜平台 flap｜形态 首2分钟急拉见顶｜首60s 562 笔/38.33 BNB/213 钱包/+464.86%｜见顶 65s（1m 第 1 根）｜末价相对峰值 0%
- pointTypes=market_maker_regular_pit/mm_early_confirm；legs=buy_1_26/buy_3_29；primaryGate=fp；primaryArms=mm_notorious_holder；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T11:30:54.7+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 5｜静态 ret300 362.011% / max600 362.011% / min600 0%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通20.517262857859777% 占供应量9.798213468498279%**
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和4.27B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 2.74B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 40.72%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 12.049449349690008B**
- 信号 2026-12-18T11:30:47.05+00:00｜mm_early_confirm/buy_3_29 T1｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 6｜静态 ret300 555.647% / max600 555.647% / min600 -14.49%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通20.585156663868943% 占供应量6.638053992704491%**
  - `mm_early_high_ath`（entry·点位形态·早买点历史最高已涨过高）：**历史最高较发行地板 183.87%**
  - `mm_early_low_exact_sell`（participation·参与结构·早买前原数卖回占比过低）：**卖单原数卖回占比 0%**
  - `mm_dev_partial_sell`（participation·参与结构·dev 自买仓已部分减持（留存 50%~75%））：**dev 自买 9.18%｜当前留存 6.89%｜留存比 75%**
  - `mm_first_big_buy_blocks`（liquidity·活跃度·首个大买入块后有交易块数不足）：**0.5B块起块数 7｜0.8B块起块数 2**
  - `mm_early_never_dipped_floor`（entry·点位形态·早买全程高溢价未回踩）：**历史最低较地板 69.33%**
- 信号 2026-12-18T11:30:51.55+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 7｜静态 ret300 328.873% / max600 328.873% / min600 -10.05%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通20.159036436833222% 占供应量9.798213468498279%**
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和4.27B**
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 52.88%**
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 65.12%｜每钱包买额中位 0.1237B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 2.74B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 50.39%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 11.248554678283732B**
- 信号 2026-12-18T11:30:48.4+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 6｜静态 ret300 401.036% / max600 401.036% / min600 0%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通23.263767348300725% 占供应量9.798213468498279%**
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和4.27B**
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 2.74B**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 2/4**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 8.031239988223547B**

#### 币安链不打羊 `0x8f0c2b67ace1bae745c2dc48200773bae44b7777`
- 桶 **B**｜最高涨幅 986.57%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 75 笔/2.18 BNB/43 钱包/+39.99%｜见顶 50422s（1m 第 840 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_gap90, high_hold_thin_roundtrip；soleArms=无（全为多臂共拦）
- 信号 2026-12-19T01:51:29.4+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_gap90`（factor_gate_high_hold_gap90）｜sole=否｜拦截臂数 2｜静态 ret300 2.131% / max600 8.977% / min600 -16.642%｜AF act=low path=reject_low
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 246s｜famous累计买入 0**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 54.22%**
- 信号 2026-12-19T01:52:00.45+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_gap90`（factor_gate_high_hold_gap90）｜sole=否｜拦截臂数 2｜静态 ret300 -1.781% / max600 5.919% / min600 -18.981%｜AF act=low path=reject_low
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 246s｜famous累计买入 0**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 54.44%**
- 信号 2026-12-19T01:50:59.25+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_thin_roundtrip`（factor_gate_high_hold_thin_roundtrip）｜sole=否｜拦截臂数 3｜静态 ret300 10.031% / max600 15.953% / min600 -11.305%｜AF act=low path=reject_low
  - `high_hold_thin_roundtrip`（anti_cheat·反作弊识别·原数往返微单撑线）：**原数卖回占比 95.72%｜跨地址同额配对 195 笔｜笔均/全市场笔均 10.3%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 246s｜famous累计买入 0**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 54.03%**

#### 埃隆· `0xf30d2a828bbd8e9bf46fbaf8a814c23dc6907777`
- 桶 **B**｜最高涨幅 977.33%｜分类 high_mcap｜平台 flap｜形态 首2分钟急拉见顶｜首60s 196 笔/33.27 BNB/75 钱包/+977.33%｜见顶 14s（1m 第 0 根）｜末价相对峰值 0%
- pointTypes=mm_early_organic_momentum；legs=buy_5_24；primaryGate=fp；primaryArms=mm_dev_partial_sell；soleArms=mm_dev_partial_sell
- 信号 2026-12-18T23:07:59.5+00:00｜mm_early_organic_momentum/buy_5_24 T1｜primaryGate=fp primaryArm=`mm_dev_partial_sell`（factor_gate_mm_dev_partial_sell）｜sole=是｜拦截臂数 1｜静态 ret300 251.303% / max600 251.303% / min600 -3.663%｜AF act=high path=high_skip
  - `mm_dev_partial_sell`（participation·参与结构·dev 自买仓已部分减持（留存 50%~75%））：**dev 自买 9.93%｜当前留存 6.95%｜留存比 70%**

#### 美绵绵祥绵绵善绵绵 `0xbd3ae345835ed2e668373bcddac595c9511b7777`
- 桶 **B**｜最高涨幅 926.04%｜分类 high_mcap｜平台 flap｜形态 首2分钟急拉见顶｜首60s 75 笔/25.11 BNB/55 钱包/+926.04%｜见顶 9s（1m 第 0 根）｜末价相对峰值 0%
- pointTypes=market_maker_regular_pit/mm_early_confirm；legs=buy_1_26/buy_3_29；primaryGate=fp；primaryArms=mm_notorious_holder；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T10:18:38.95+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 8｜静态 ret300 252.774% / max600 252.774% / min600 0%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通31.550010663611605% 占供应量19.245784377398103%**
  - `mm_giant_buy_block`（organized·组织性·巨大购买块）：**最大单块买额4.17B**
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和6B**
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 91.89%｜每钱包买额中位 0.0688B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 4.17B**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 2/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 48.7%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 15.275268721895776B**
- 信号 2026-12-17T10:18:37.15+00:00｜mm_early_confirm/buy_3_29 T1｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 5｜静态 ret300 408.37% / max600 408.37% / min600 0%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通34.50322938538377% 占供应量15.898962141433145%**
  - `mm_giant_buy_block`（organized·组织性·巨大购买块）：**最大单块买额4.17B**
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和5.17B**
  - `mm_early_high_ath`（entry·点位形态·早买点历史最高已涨过高）：**历史最高较发行地板 361.17%**
  - `mm_early_never_dipped_floor`（entry·点位形态·早买全程高溢价未回踩）：**历史最低较地板 62.59%**

#### GalaxyCoin `0x83677d2895c4d735eac5c4fbb62ed998b194ffff`
- 桶 **B**｜最高涨幅 923.53%｜分类 high_mcap｜平台 fourmeme｜形态 回调后再启动（多段拉升）｜首60s 181 笔/11.82 BNB/84 钱包/+261.81%｜见顶 305s（1m 第 5 根）｜末价相对峰值 -88.24%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band, high_hold_peak_dry；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T12:20:44.8+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 6｜静态 ret300 -6.679% / max600 11.005% / min600 -34.941%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -46.53%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -24.87%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 54.11%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 7.28879114450675B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.44132100929267615B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -117.66%**
- 信号 2026-12-17T12:12:37.9+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 275.814% / max600 369.131% / min600 -1.441%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -10.04%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 53.72%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -68.98%**
- 信号 2026-12-17T12:23:48.85+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 4｜静态 ret300 -14.508% / max600 1.32% / min600 -30.145%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 6.44%｜历史最高较首价 923.53%｜近60s笔数 25**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -1.79%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 54.13%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -96.11%**

#### 美绵绵 `0x3a32137136ef378789b35e788bf58985808f7777`
- 桶 **B**｜最高涨幅 922.95%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 4 笔/0.87 BNB/2 钱包/+-18.89%｜见顶 241817s（1m 第 4030 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_long_gap；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T10:42:33.1+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_long_gap`（factor_gate_high_hold_long_gap）｜sole=否｜拦截臂数 3｜静态 ret300 -2.11% / max600 10.3% / min600 -19.32%｜AF act=low path=reject_low
  - `high_hold_long_gap`（liquidity·流动性·买前长断档）：**买前最长 tick 静默 428s｜上次长断档结束距今 449.1s**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 17.61%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 106s｜famous累计买入 0**
- 信号 2026-12-17T10:41:34.6+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_long_gap`（factor_gate_high_hold_long_gap）｜sole=否｜拦截臂数 3｜静态 ret300 7.684% / max600 19.038% / min600 -12.928%｜AF act=high path=high_skip
  - `high_hold_long_gap`（liquidity·流动性·买前长断档）：**买前最长 tick 静默 428s｜上次长断档结束距今 390.6s**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -2.93%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 106s｜famous累计买入 0**
- 信号 2026-12-17T10:43:03.7+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_long_gap`（factor_gate_high_hold_long_gap）｜sole=否｜拦截臂数 4｜静态 ret300 -7.264% / max600 4.492% / min600 -27.898%｜AF act=low path=reject_low
  - `high_hold_long_gap`（liquidity·流动性·买前长断档）：**买前最长 tick 静默 428s｜上次长断档结束距今 479.7s**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 13.79%**
  - `high_hold_thin_turnover`（liquidity·活跃度流动性·高市值低换手空心）：**市值 16.390969188832017B｜近60s成交额 0.3745669975749567B｜60s换手 2.29%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 106s｜famous累计买入 0**

#### BOUNTYLAUNCH `0x5f262deb44c4d8ae133281c6578296cc00fe7777`
- 桶 **B**｜最高涨幅 917.57%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 50 笔/5.09 BNB/33 钱包/+39.17%｜见顶 4978s（1m 第 82 根）｜末价相对峰值 -89.58%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry, high_hold_long_gap；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T08:59:26.45+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 3｜静态 ret300 39.776% / max600 94.96% / min600 0%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 5.71%｜历史最高较首价 260.98%｜近60s笔数 18**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 13.39%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 300s｜famous累计买入 0**
- 信号 2026-12-17T09:15:35.5+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 6｜静态 ret300 -0.105% / max600 11.059% / min600 -36.398%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 5.71%｜历史最高较首价 571.13%｜近60s笔数 18**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -16.46%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 140 → 现 113（Δ-27 / -19.29%）**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 300s｜famous累计买入 0**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.594B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -88.51%**
- 信号 2026-12-17T08:58:56.3+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_long_gap`（factor_gate_high_hold_long_gap）｜sole=否｜拦截臂数 4｜静态 ret300 50.039% / max600 104.173% / min600 0%｜AF act=high path=high_skip
  - `high_hold_long_gap`（liquidity·流动性·买前长断档）：**买前最长 tick 静默 300s｜上次长断档结束距今 589.3s**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 16.49%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 14.95%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 300s｜famous累计买入 0**

#### Capybara `0x77e59957efa4509639726bc7c4865994fbc57777`
- 桶 **B**｜最高涨幅 869.43%｜分类 high_mcap｜平台 flap｜形态 首2分钟急拉见顶｜首60s 190 笔/25.67 BNB/107 钱包/+869.43%｜见顶 28s（1m 第 0 根）｜末价相对峰值 0%
- pointTypes=market_maker_regular_pit/high_momentum_cool_turnover；legs=buy_1_26/buy_6_25；primaryGate=fp；primaryArms=mm_fast_block_pull, dev_unwound, mm_double_giant_block；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T15:01:22.1+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_fast_block_pull`（factor_gate_mm_fast_block_pull）｜sole=否｜拦截臂数 5｜静态 ret300 382.061% / max600 382.061% / min600 -8.269%｜AF act=high path=high_skip
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 91.66%**
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.48B**
  - `mm_first_block_pump_fade`（entry·点位形态·首块急拉后买盘衰减）：**首块较发行价涨幅 53.42%｜首块买额占全部买入 29.26%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 6.100019206367328B**
- 信号 2026-12-18T15:01:25.7+00:00｜high_momentum_cool_turnover/buy_6_25 T1｜primaryGate=fp primaryArm=`dev_unwound`（factor_gate_dev_unwound）｜sole=否｜拦截臂数 2｜静态 ret300 234.932% / max600 234.932% / min600 -15.384%｜AF act=high path=high_skip
  - `dev_unwound`（participation·参与结构·dev 自买未清仓）：**创建时自买15.105722156766339% 当前持仓13.595149941089705% 留存90%**
  - `mm_early_low_exact_sell`（participation·参与结构·早买前原数卖回占比过低）：**卖单原数卖回占比 17.65%**
- 信号 2026-12-18T15:01:31.6+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 5｜静态 ret300 234.242% / max600 234.242% / min600 -15.558%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和4.42B**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 2.94B**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 1/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 21.63%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 12.71370455420437B**

#### 我羊你啊 `0x242f83567a1deca5b43205b89163062f24357777`
- 桶 **B**｜最高涨幅 856.39%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 108 笔/6.80 BNB/57 钱包/+50.88%｜见顶 237173s（1m 第 3952 根）｜末价相对峰值 0%
- pointTypes=market_maker_regular_pit/high_hold_retail；legs=buy_1_26/buy_2_27；primaryGate=fp；primaryArms=mm_tail_quiet, high_hold_60s_band, high_hold_thin_roundtrip, mm_multi_wallet_bundle；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T07:35:04.3+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_tail_quiet`（factor_gate_mm_tail_quiet）｜sole=否｜拦截臂数 4｜静态 ret300 11.811% / max600 91.843% / min600 -31.273%｜AF act=high path=high_skip
  - `mm_tail_quiet`（liquidity·活跃度流动性·买点前尾窗买盘空白）：**近6s买盘 0.393B｜近4s买盘 0.3483B｜末块间隔 7块/4s**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 2/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 40.59%**
  - `mm_reg_post_gap_buy_thin`（entry·点位形态·上涨腿断档后买盘薄）：**空档后买入 0.3483B（空档 4s）**
- 信号 2026-12-18T07:40:55.75+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 6｜静态 ret300 63.538% / max600 114.684% / min600 -1.414%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -5.98%**
  - `high_hold_thin_roundtrip`（anti_cheat·反作弊识别·原数往返微单撑线）：**原数卖回占比 67.95%｜跨地址同额配对 114 笔｜笔均/全市场笔均 25.3%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 89 → 现 84（Δ-5 / -5.62%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 55.17%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.2976B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -27.9%**
- 信号 2026-12-18T07:41:56.5+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_thin_roundtrip`（factor_gate_high_hold_thin_roundtrip）｜sole=否｜拦截臂数 2｜静态 ret300 55.087% / max600 92.588% / min600 0%｜AF act=high path=high_skip
  - `high_hold_thin_roundtrip`（anti_cheat·反作弊识别·原数往返微单撑线）：**原数卖回占比 70.54%｜跨地址同额配对 135 笔｜笔均/全市场笔均 15.8%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 55.29%**
- 信号 2026-12-18T07:34:57.55+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_multi_wallet_bundle`（factor_gate_mm_multi_wallet_bundle）｜sole=否｜拦截臂数 3｜静态 ret300 31.943% / max600 117.729% / min600 -21.999%｜AF act=high path=high_skip
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 68.18%｜每钱包买额中位 0.1139B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 39.87%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 4.88651994630212B**
- 信号 2026-12-18T07:41:26.35+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_thin_roundtrip`（factor_gate_high_hold_thin_roundtrip）｜sole=否｜拦截臂数 3｜静态 ret300 73.338% / max600 110.158% / min600 -0.058%｜AF act=low path=reject_low
  - `high_hold_thin_roundtrip`（anti_cheat·反作弊识别·原数往返微单撑线）：**原数卖回占比 68.85%｜跨地址同额配对 121 笔｜笔均/全市场笔均 11.7%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 55.23%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -15.86%**
- 信号 2026-12-18T07:35:00.7+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_multi_wallet_bundle`（factor_gate_mm_multi_wallet_bundle）｜sole=否｜拦截臂数 3｜静态 ret300 25.232% / max600 106.782% / min600 -25.921%｜AF act=high path=high_skip
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 60%｜每钱包买额中位 0.1139B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 33.27%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 5.234498551628892B**

#### 福咩咩 `0x88d10602b22f49245f0147efd7bfd1dacce14444`
- 桶 **B**｜最高涨幅 845.49%｜分类 high_mcap｜平台 fourmeme｜形态 回调后再启动（多段拉升）｜首60s 585 笔/35.90 BNB/235 钱包/+469.4%｜见顶 175s（1m 第 2 根）｜末价相对峰值 -91.03%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry, high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T09:05:40.85+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 4｜静态 ret300 -0.315% / max600 12.609% / min600 -23.842%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 7.15%｜历史最高较首价 845.49%｜近60s笔数 14**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 51.47%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -97.66%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**
- 信号 2026-12-17T09:02:47.15+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 -7.13% / max600 1.495% / min600 -16.663%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -18.66%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -19.77%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 51.61%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -116.92%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**
- 信号 2026-12-17T08:40:38.3+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 41.811% / max600 45.034% / min600 -0.269%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -28.97%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -21.81%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 51.34%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -86.21%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**

#### KATAKANA `0xcaa0386fe5553bf5385888ae3ce1bb86a6b27777`
- 桶 **B**｜最高涨幅 805.92%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 89 笔/10.83 BNB/48 钱包/+227.08%｜见顶 874s（1m 第 14 根）｜末价相对峰值 -88.57%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry, high_hold_60s_band, high_hold_ma60_deep_fall；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T22:46:39.45+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 4｜静态 ret300 4.723% / max600 10.219% / min600 -5.205%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 4.29%｜历史最高较首价 805.92%｜近60s笔数 18**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -4.46%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.3992622388346188B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -157.26%**
- 信号 2026-12-17T21:37:50.35+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 101.558% / max600 282.123% / min600 -0.029%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -33.94%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -34.19%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 19.09794935448879B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.39405941744578965B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -50.15%**
- 信号 2026-12-17T21:38:27.25+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_ma60_deep_fall`（factor_gate_high_hold_ma60_deep_fall）｜sole=否｜拦截臂数 3｜静态 ret300 105.694% / max600 235.608% / min600 -0.153%｜AF act=high path=high_skip
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -18.7%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 15.560946081107321B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.34776625049864457B**

#### 燃烧羊2027 `0x25b33363a99b8a6663cc4b8d19be92710ac37777`
- 桶 **B**｜最高涨幅 797.90%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 38 笔/4.46 BNB/32 钱包/+46.11%｜见顶 12243s（1m 第 204 根）｜末价相对峰值 0%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_thin_turnover, high_hold_60s_band；soleArms=high_hold_thin_turnover, high_hold_60s_band
- 信号 2026-12-18T06:16:05.7+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_thin_turnover`（factor_gate_high_hold_thin_turnover）｜sole=是｜拦截臂数 1｜静态 ret300 13.841% / max600 18.607% / min600 -6.168%｜AF act=low path=reject_low
  - `high_hold_thin_turnover`（liquidity·活跃度流动性·高市值低换手空心）：**市值 14.853858401B｜近60s成交额 0.199B｜60s换手 1.34%**
- 信号 2026-12-18T06:15:04.95+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=是｜拦截臂数 1｜静态 ret300 23.249% / max600 23.249% / min600 -2.496%｜AF act=low path=reject_low
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -4.27%**
- 信号 2026-12-18T06:18:24.75+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_thin_turnover`（factor_gate_high_hold_thin_turnover）｜sole=是｜拦截臂数 1｜静态 ret300 2.423% / max600 17.598% / min600 -2.012%｜AF act=low path=reject_low
  - `high_hold_thin_turnover`（liquidity·活跃度流动性·高市值低换手空心）：**市值 14.981292018B｜近60s成交额 0.17395B｜60s换手 1.16%**

#### 祥绵绵 `0x3f8285aac987c74295f6d97e799f8e6d556c7777`
- 桶 **B**｜最高涨幅 749.11%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 52 笔/0.84 BNB/16 钱包/+7.44%｜见顶 106579s（1m 第 1776 根）｜末价相对峰值 -86.53%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_thin_roundtrip, high_hold_long_gap；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T07:26:43.35+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_thin_roundtrip`（factor_gate_high_hold_thin_roundtrip）｜sole=否｜拦截臂数 4｜静态 ret300 1.052% / max600 10.237% / min600 -0.056%｜AF act=low path=reject_low
  - `high_hold_thin_roundtrip`（anti_cheat·反作弊识别·原数往返微单撑线）：**原数卖回占比 91.83%｜跨地址同额配对 1043 笔｜笔均/全市场笔均 2.2%**
  - `high_hold_thin_turnover`（liquidity·活跃度流动性·高市值低换手空心）：**市值 20.938728999000002B｜近60s成交额 0.15416693648449098B｜60s换手 0.74%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 534s｜famous累计买入 0**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 53.1%**
- 信号 2026-12-18T07:25:41.7+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_long_gap`（factor_gate_high_hold_long_gap）｜sole=否｜拦截臂数 5｜静态 ret300 2.222% / max600 11.513% / min600 0%｜AF act=high path=high_skip
  - `high_hold_long_gap`（liquidity·流动性·买前长断档）：**买前最长 tick 静默 534s｜上次长断档结束距今 546.7s**
  - `high_hold_thin_roundtrip`（anti_cheat·反作弊识别·原数往返微单撑线）：**原数卖回占比 91.7%｜跨地址同额配对 1016 笔｜笔均/全市场笔均 26.8%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 534s｜famous累计买入 0**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 53.11%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -206.17%**
- 信号 2026-12-18T07:26:13.2+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_long_gap`（factor_gate_high_hold_long_gap）｜sole=否｜拦截臂数 5｜静态 ret300 1.266% / max600 10.47% / min600 -0.029%｜AF act=low path=reject_low
  - `high_hold_long_gap`（liquidity·流动性·买前长断档）：**买前最长 tick 静默 534s｜上次长断档结束距今 578.2s**
  - `high_hold_thin_roundtrip`（anti_cheat·反作弊识别·原数往返微单撑线）：**原数卖回占比 91.76%｜跨地址同额配对 1030 笔｜笔均/全市场笔均 2.4%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 534s｜famous累计买入 0**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 53.11%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -145.19%**

#### 旺柴 `0x17d7c0e676019b1e511ba1ed13782861454d7777`
- 桶 **B**｜最高涨幅 742.21%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 47 笔/4.92 BNB/28 钱包/+54.72%｜见顶 413s（1m 第 6 根）｜末价相对峰值 -84.74%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T07:47:16+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 5｜静态 ret300 -3.024% / max600 11.135% / min600 -5.839%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 3.48%｜历史最高较首价 742.21%｜近60s笔数 2**
  - `high_hold_thin_turnover`（liquidity·活跃度流动性·高市值低换手空心）：**市值 24.641954446759556B｜近60s成交额 0.2081132216506978B｜60s换手 0.84%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 226 → 现 203（Δ-23 / -10.18%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 52.93%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -31.13%**
- 信号 2026-12-18T06:50:22.95+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 4｜静态 ret300 24.636% / max600 35.382% / min600 -2.708%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 3.48%｜历史最高较首价 742.21%｜近60s笔数 7**
  - `high_hold_thin_turnover`（liquidity·活跃度流动性·高市值低换手空心）：**市值 24.829060063547555B｜近60s成交额 0.5733436550355855B｜60s换手 2.31%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 53.11%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -31.66%**
- 信号 2026-12-18T06:49:44.7+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 3｜静态 ret300 6.671% / max600 34.763% / min600 -3.153%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 3.48%｜历史最高较首价 742.21%｜近60s笔数 17**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 53.11%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -23.49%**

#### PIGGYBANK `0x47cc2f989849987855c8eacbb9c134ba51977777`
- 桶 **B**｜最高涨幅 730.30%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 162 笔/9.20 BNB/80 钱包/+196.95%｜见顶 547s（1m 第 9 根）｜末价相对峰值 -88.44%
- pointTypes=market_maker_regular_pit/high_hold_retail/mm_early_confirm；legs=buy_1_26/buy_2_27/buy_3_29；primaryGate=fp；primaryArms=mm_pulse_leg, high_hold_60s_band, mm_micro_bundle_streak, mm_fast_block_pull；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T05:38:26.7+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_pulse_leg`（factor_gate_mm_pulse_leg）｜sole=否｜拦截臂数 5｜静态 ret300 45.444% / max600 290.164% / min600 -30.294%｜AF act=low path=reject_low
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 69.23%｜每钱包买额中位 0.0639B**
  - `mm_micro_bundle_streak`（organized·组织性协同·连续小额多钱包捆绑块）：**连续小额多钱包块 3 块**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.4578B**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**
- 信号 2026-12-18T05:43:25.05+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 2｜静态 ret300 122.509% / max600 176.082% / min600 -1.162%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 28.84%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**
- 信号 2026-12-18T05:38:25.8+00:00｜mm_early_confirm/buy_3_29 T1｜primaryGate=fp primaryArm=`mm_micro_bundle_streak`（factor_gate_mm_micro_bundle_streak）｜sole=否｜拦截臂数 3｜静态 ret300 61.446% / max600 333.091% / min600 -22.625%｜AF act=high path=high_skip
  - `mm_micro_bundle_streak`（organized·组织性协同·连续小额多钱包捆绑块）：**连续小额多钱包块 3 块**
  - `mm_first_big_buy_blocks`（liquidity·活跃度·首个大买入块后有交易块数不足）：**0.5B块起块数 3｜0.8B块起块数 2**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**
- 信号 2026-12-18T05:38:30.75+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_fast_block_pull`（factor_gate_mm_fast_block_pull）｜sole=否｜拦截臂数 7｜静态 ret300 80.73% / max600 366.327% / min600 -16.687%｜AF act=high path=high_skip
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 75.33%**
  - `mm_multi_wallet_bundle`（participation·参与结构·小额多钱包捆绑买盘占比过高）：**多钱包捆绑块参与钱包占比 66.67%｜每钱包买额中位 0.0639B**
  - `mm_low_block_liquidity`（liquidity·活跃度流动性·单块成交额过小弱庄）：**块成交额中位 0.2167B｜买笔占比 84.91%｜0.19B级买家 5**
  - `mm_micro_bundle_streak`（organized·组织性协同·连续小额多钱包捆绑块）：**连续小额多钱包块 3 块**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 1/4**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 4.375584166486817B**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**
- 信号 2026-12-18T05:42:32.85+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 6｜静态 ret300 213.412% / max600 224.471% / min600 0%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -2.47%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -15.43%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 11.231529580078352B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.47984883388761634B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -3.51%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**
- 信号 2026-12-18T05:38:56.4+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_micro_bundle_streak`（factor_gate_mm_micro_bundle_streak）｜sole=否｜拦截臂数 3｜静态 ret300 53.185% / max600 264.095% / min600 -2.667%｜AF act=high path=high_skip
  - `mm_micro_bundle_streak`（organized·组织性协同·连续小额多钱包捆绑块）：**连续小额多钱包块 3 块**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 47.27%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**
- 信号 2026-12-18T05:41:52.35+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 84.388% / max600 164.845% / min600 -29.199%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -4.67%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 14.212315460407288B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.297B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -35.58%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**

#### 笨笨 `0x2b457029a3e06fa619b84a5ef97a2e5128bf7777`
- 桶 **B**｜最高涨幅 695.57%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 23 笔/3.16 BNB/14 钱包/+-7.83%｜见顶 8914s（1m 第 148 根）｜末价相对峰值 -87.9%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band, high_hold_near_peak_high_cap；soleArms=high_hold_near_peak_high_cap
- 信号 2026-12-17T23:30:49.6+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 -41.537% / max600 9.423% / min600 -52.744%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 46.06%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 34.34%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 23.490590733526762B｜距峰回撤 0%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.681296680532952B**
- 信号 2026-12-17T23:32:38.05+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 2｜静态 ret300 -19.031% / max600 30.016% / min600 -40.587%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -20.25%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -17.63%**
- 信号 2026-12-17T23:31:43.15+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_near_peak_high_cap`（factor_gate_high_hold_near_peak_high_cap）｜sole=是｜拦截臂数 1｜静态 ret300 -34.234% / max600 2.453% / min600 -50.748%｜AF act=high path=high_skip
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 20.834312424536478B｜距峰回撤 18.95%**

#### BurnKing `0x4d1fecbca6d74a967df57f75ddec19ebb04d7777`
- 桶 **B**｜最高涨幅 671.64%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 35 笔/1.97 BNB/27 钱包/+25.32%｜见顶 28604s（1m 第 476 根）｜末价相对峰值 -4.41%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T05:54:04.5+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 3｜静态 ret300 -0.096% / max600 0.181% / min600 -10.843%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 6.22%｜历史最高较首价 475.23%｜近60s笔数 8**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 263s｜famous累计买入 0**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -59.09%**
- 信号 2026-12-18T05:29:18.65+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 6｜静态 ret300 26.625% / max600 58.411% / min600 0%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 6.22%｜历史最高较首价 263.12%｜近60s笔数 15**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 18.85%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 14.97%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 22.073678010000002B｜距峰回撤 0%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 263s｜famous累计买入 0**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.497B**
- 信号 2026-12-18T05:53:24.45+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 3｜静态 ret300 -0.015% / max600 2.828% / min600 -8.487%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 6.22%｜历史最高较首价 475.23%｜近60s笔数 13**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 263s｜famous累计买入 0**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -100.67%**

#### 善绵绵 `0x72cf4057aeebcf1af0d9dec0b44e5436864cffff`
- 桶 **B**｜最高涨幅 661.50%｜分类 high_mcap｜平台 fourmeme｜形态 回调后再启动（多段拉升）｜首60s 22 笔/2.16 BNB/8 钱包/+26.72%｜见顶 1422s（1m 第 23 根）｜末价相对峰值 -88.42%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_holder_shrink, high_hold_60s_band, high_hold_thin_turnover；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T10:53:41.5+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_holder_shrink`（factor_gate_high_hold_holder_shrink）｜sole=否｜拦截臂数 3｜静态 ret300 14.497% / max600 244.705% / min600 0%｜AF act=low path=reject_low
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 68 → 现 60（Δ-8 / -11.76%）**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 147s｜famous累计买入 0.4640829970413253**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**
- 信号 2026-12-17T10:49:41.5+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 6｜静态 ret300 -17.822% / max600 149.785% / min600 -32.27%｜AF act=low path=reject_low
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 28.7%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 22.58%**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 147s｜famous累计买入 0.4640829970413253**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.47944513243380577B**
  - `high_hold_sybil_cluster_overhang`（participation·参与结构·Sybil 大簇持仓过重）：**Sybil大簇持仓占流通 22.9%**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**
- 信号 2026-12-17T10:52:34+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_thin_turnover`（factor_gate_high_hold_thin_turnover）｜sole=否｜拦截臂数 4｜静态 ret300 85.773% / max600 269.899% / min600 0%｜AF act=mid path=mid_full
  - `high_hold_thin_turnover`（liquidity·活跃度流动性·高市值低换手空心）：**市值 13.584517971865367B｜近60s成交额 0.33905902428734935B｜60s换手 2.50%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 68 → 现 55（Δ-13 / -19.12%）**
  - `high_hold_gap90`（liquidity·流动性·交易途中90秒空窗）：**前期20笔后最长空窗 147s｜famous累计买入 0.4640829970413253**
  - `stuffing_gate`（organized·BP77·同块等额塞单）：**同块等额买入最大簇 11 钱包**

#### QUTA `0x4a49f968ab650c87adda2001f3cbe4df236b7777`
- 桶 **B**｜最高涨幅 659.04%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 86 笔/7.11 BNB/50 钱包/+123.77%｜见顶 994s（1m 第 16 根）｜末价相对峰值 -87.54%
- pointTypes=market_maker_regular_pit/high_hold_retail；legs=buy_1_26/buy_2_27；primaryGate=fp；primaryArms=mm_burst_then_dry, high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T09:40:23.15+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_burst_then_dry`（factor_gate_mm_burst_then_dry）｜sole=否｜拦截臂数 5｜静态 ret300 59.881% / max600 119.167% / min600 -12.501%｜AF act=high path=high_skip
  - `mm_burst_then_dry`（entry·点位形态·短时突拉后流动性消减）：**最大单块买额 1.61B｜峰后流动性比 14.74%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.61B**
  - `mm_low_block_liquidity`（liquidity·活跃度流动性·单块成交额过小弱庄）：**块成交额中位 0.1186B｜买笔占比 61.21%｜0.19B级买家 25**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 40.34%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 4.201252196197369B**
- 信号 2026-12-18T09:46:57.35+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 6｜静态 ret300 29.506% / max600 100.492% / min600 0%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -17.98%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -27.14%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 142 → 现 137（Δ-5 / -3.52%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 53.65%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 14.035483506740265B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.396B**
- 信号 2026-12-18T09:40:26.75+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_burst_then_dry`（factor_gate_mm_burst_then_dry）｜sole=否｜拦截臂数 6｜静态 ret300 64.475% / max600 126.514% / min600 -9.568%｜AF act=high path=high_skip
  - `mm_burst_then_dry`（entry·点位形态·短时突拉后流动性消减）：**最大单块买额 1.61B｜峰后流动性比 14.91%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.61B**
  - `mm_low_block_liquidity`（liquidity·活跃度流动性·单块成交额过小弱庄）：**块成交额中位 0.1229B｜买笔占比 56.39%｜0.19B级买家 26**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 0/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 25.45%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 5.120720955375873B**
- 信号 2026-12-18T10:16:47.9+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 -18.108% / max600 5.089% / min600 -38.376%｜AF act=mid path=mid_full
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -35.37%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -30.63%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.594B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -68.29%**
- 信号 2026-12-18T10:17:59.9+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 19.04% / max600 91.741% / min600 -8.365%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -32.56%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -22.58%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 191 → 现 179（Δ-12 / -6.28%）**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 9.14571097503013B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -115.46%**

#### 恶魔小猫 `0xb47c50e7a2b125daa7d6a4c464fa306a75967777`
- 桶 **B**｜最高涨幅 636.73%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 16 笔/2.21 BNB/12 钱包/+50.16%｜见顶 12151s（1m 第 202 根）｜末价相对峰值 -82.34%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry, high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-19T01:03:09.15+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 4｜静态 ret300 47.658% / max600 143.539% / min600 -12.075%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 4.77%｜历史最高较首价 120.77%｜近60s笔数 25**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 32.29%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 19.44%**
  - `high_hold_sybil_cluster_overhang`（participation·参与结构·Sybil 大簇持仓过重）：**Sybil大簇持仓占流通 19.9%**
- 信号 2026-12-19T01:01:29.7+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 42.945% / max600 181.791% / min600 -21.449%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 23.44%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 7.149862226357847B**
  - `high_hold_sybil_cluster_overhang`（participation·参与结构·Sybil 大簇持仓过重）：**Sybil大簇持仓占流通 25.2%**
- 信号 2026-12-19T01:02:12+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 2｜静态 ret300 96.022% / max600 216.047% / min600 -2.07%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -13.91%**
  - `high_hold_sybil_cluster_overhang`（participation·参与结构·Sybil 大簇持仓过重）：**Sybil大簇持仓占流通 25.7%**

#### NPC `0x83c4686c98ca07a0b1f7d6b31ae436488185ffff`
- 桶 **B**｜最高涨幅 619.50%｜分类 high_mcap｜平台 fourmeme｜形态 快速阶梯拉升｜首60s 74 笔/4.38 BNB/27 钱包/+80.62%｜见顶 405s（1m 第 6 根）｜末价相对峰值 -85.3%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_sell_tick_heavy, high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T07:04:56.3+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_sell_tick_heavy`（factor_gate_high_hold_sell_tick_heavy）｜sole=否｜拦截臂数 3｜静态 ret300 18.046% / max600 126.492% / min600 -5.604%｜AF act=high path=high_skip
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 51.34%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 14.438200789363902B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -31.05%**
- 信号 2026-12-17T07:10:15.8+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 14.017% / max600 57.49% / min600 -5.629%｜AF act=mid path=mid_full
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -34.98%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -23.8%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 42.16%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 10.592281758473215B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -137.93%**
- 信号 2026-12-17T07:05:50.75+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 9.85% / max600 89.475% / min600 -8.18%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 26.16%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 23.002976061000002B｜距峰回撤 12.43%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 51.28%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 13.469177748820078B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.4852941176470588B**

#### WAJ `0x94d4cc4597c5074d7bee37a3ecdb034167587777`
- 桶 **B**｜最高涨幅 612.75%｜分类 high_mcap｜平台 flap｜形态 快速阶梯拉升｜首60s 184 笔/15.92 BNB/98 钱包/+290.16%｜见顶 205s（1m 第 3 根）｜末价相对峰值 -83.84%
- pointTypes=market_maker_regular_pit/high_hold_retail；legs=buy_1_26/buy_2_27；primaryGate=fp；primaryArms=mm_reg_blk_net_buy_weak, mm_exact_roundtrip, high_hold_60s_band, mm_fast_block_pull；soleArms=无（全为多臂共拦）
- 信号 2026-12-19T04:52:41.55+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_reg_blk_net_buy_weak`（factor_gate_mm_reg_blk_net_buy_weak）｜sole=否｜拦截臂数 2｜静态 ret300 88.037% / max600 169.945% / min600 -26.39%｜AF act=high path=high_skip
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 39.86%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 6.7857347433009325B**
- 信号 2026-12-19T04:52:34.8+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_exact_roundtrip`（factor_gate_mm_exact_roundtrip）｜sole=否｜拦截臂数 3｜静态 ret300 172.493% / max600 269.458% / min600 0%｜AF act=high path=high_skip
  - `mm_exact_roundtrip`（anti_cheat·反作弊识别·原数买回原数卖回）：**原数卖回卖单占比 88.89%｜跨地址同额配对 3 笔｜同钱包往返钱包占比 21.74%**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 2/4**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 5.277875133819206B**
- 信号 2026-12-19T04:59:54+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 -27.123% / max600 2.062% / min600 -42.022%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -21.19%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -20.99%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 119 → 现 106（Δ-13 / -10.92%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 50.24%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -51.41%**
- 信号 2026-12-19T04:58:35.25+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 -39.037% / max600 0.357% / min600 -54.17%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -19.33%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 50.79%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.3149330999193787B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -31.96%**
- 信号 2026-12-19T04:52:38.4+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_fast_block_pull`（factor_gate_mm_fast_block_pull）｜sole=否｜拦截臂数 5｜静态 ret300 120.523% / max600 200.007% / min600 -18.192%｜AF act=high path=high_skip
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 53.58%**
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_exact_roundtrip`（anti_cheat·反作弊识别·原数买回原数卖回）：**原数卖回卖单占比 81.82%｜跨地址同额配对 4 笔｜同钱包往返钱包占比 14.71%**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 49.92%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 4.823472933621547B**

#### SpaceCapy `0x06357161db7707285b7d6f3202730ee3e0747777`
- 桶 **B**｜最高涨幅 597.86%｜分类 high_mcap｜平台 flap｜形态 首2分钟急拉见顶｜首60s 222 笔/29.18 BNB/110 钱包/+394.49%｜见顶 65s（1m 第 1 根）｜末价相对峰值 -88.08%
- pointTypes=market_maker_regular_pit/high_hold_retail；legs=buy_1_26/buy_2_27；primaryGate=fp；primaryArms=mm_notorious_holder, mm_dev_partial_sell, high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T15:04:17.65+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 3｜静态 ret300 74.949% / max600 276.9% / min600 -55.27%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通18.363608820763% 占供应量7.394702233914756%**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.5264B**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 6.080553960913106B**
- 信号 2026-12-18T15:04:20.8+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_dev_partial_sell`（factor_gate_mm_dev_partial_sell）｜sole=否｜拦截臂数 4｜静态 ret300 56.217% / max600 236.545% / min600 -60.059%｜AF act=high path=high_skip
  - `mm_dev_partial_sell`（participation·参与结构·dev 自买仓已部分减持（留存 50%~75%））：**dev 自买 10.16%｜当前留存 7.41%｜留存比 72.9%**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 1.2359B**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 8.721837921561251B**
  - `mm_reg_post_gap_buy_thin`（entry·点位形态·上涨腿断档后买盘薄）：**空档后买入 0.5057B（空档 1s）**
- 信号 2026-12-18T15:10:50.05+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 -38.342% / max600 0% / min600 -38.373%｜AF act=low path=reject_low
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -19.68%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -48.61%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 105 → 现 69（Δ-36 / -34.29%）**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 9.098557386011688B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -147.57%**
- 信号 2026-12-18T15:04:24.4+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_dev_partial_sell`（factor_gate_mm_dev_partial_sell）｜sole=否｜拦截臂数 4｜静态 ret300 34.559% / max600 230.316% / min600 -60.798%｜AF act=high path=high_skip
  - `mm_dev_partial_sell`（participation·参与结构·dev 自买仓已部分减持（留存 50%~75%））：**dev 自买 10.16%｜当前留存 7.41%｜留存比 72.9%**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 1.2359B**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 28.6%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 11.982430189115776B**
- 信号 2026-12-18T15:10:18.1+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 -37.327% / max600 1.647% / min600 -37.358%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -59.18%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -39.17%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 105 → 现 70（Δ-35 / -33.33%）**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 9.520813191399002B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -113.84%**

#### 橘宝 `0x92135af55eab002ea6c1542c6b9215659c637777`
- 桶 **B**｜最高涨幅 588.16%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 66 笔/7.57 BNB/48 钱包/+111.11%｜见顶 691s（1m 第 11 根）｜末价相对峰值 -82.94%
- pointTypes=market_maker_regular_pit/high_hold_retail/market_maker_late_pit；legs=buy_1_26/buy_2_27/buy_4_31；primaryGate=fp；primaryArms=mm_notorious_holder, high_hold_60s_band, high_hold_near_peak_high_cap, mm_late_weak_rebound_pit；soleArms=mm_late_weak_rebound_pit
- 信号 2026-12-18T04:17:07.1+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_notorious_holder`（factor_gate_mm_notorious_holder）｜sole=否｜拦截臂数 6｜静态 ret300 95.695% / max600 215.212% / min600 -3.524%｜AF act=high path=high_skip
  - `mm_notorious_holder`（famous·famous 行为·臭名昭著钱包重仓）：**臭名钱包合计持仓占流通22.819222663056106% 占供应量5.999871622036713%**
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_first_block_pump_fade`（entry·点位形态·首块急拉后买盘衰减）：**首块较发行价涨幅 68.86%｜首块买额占全部买入 32.26%**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 33.23%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 4.854318701546977B**
  - `mm_reg_effective_buyers_thin`（participation·参与结构·有效独立买家过少）：**300s有效独立买家 14 / 60s买入笔 14**
- 信号 2026-12-18T04:22:11.75+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 2｜静态 ret300 42.376% / max600 134.037% / min600 -41.556%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 15.9%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 23.684348188526855B｜距峰回撤 7.71%**
- 信号 2026-12-18T04:20:11.15+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_near_peak_high_cap`（factor_gate_high_hold_near_peak_high_cap）｜sole=否｜拦截臂数 3｜静态 ret300 27.967% / max600 150.193% / min600 -37.522%｜AF act=high path=high_skip
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 22.15495379504854B｜距峰回撤 13.67%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 9.361046311584028B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.49013822950074615B**
- 信号 2026-12-18T04:21:40.7+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 90.939% / max600 190.572% / min600 -27.438%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -6.65%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -17.77%**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 54.75%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.527723185694326B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -16.95%**
- 信号 2026-12-18T04:24:13.7+00:00｜market_maker_late_pit/buy_4_31 T1｜primaryGate=fp primaryArm=`mm_late_weak_rebound_pit`（factor_gate_mm_late_weak_rebound_pit）｜sole=是｜拦截臂数 1｜静态 ret300 98.692% / max600 142.487% / min600 -3.052%｜AF act=mid path=mid_full
  - `mm_late_weak_rebound_pit`（entry·点位形态·坑底弱反弹（承接未确认））：**5秒自低点反弹 1.65%**

#### BurnKing `0xa9ee6eb01ecd8e797397bf761519329513507777`
- 桶 **B**｜最高涨幅 575.40%｜分类 high_mcap｜平台 flap｜形态 稳步爬升｜首60s 18 笔/1.17 BNB/16 钱包/+15.42%｜见顶 1086s（1m 第 18 根）｜末价相对峰值 -84.19%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_peak_dry；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T03:42:58.25+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 5｜静态 ret300 29.745% / max600 85.934% / min600 -0.039%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 7.42%｜历史最高较首价 282.12%｜近60s笔数 8**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -2.06%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 28.74%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 20.781851964999998B｜距峰回撤 4.94%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.396B**
- 信号 2026-12-18T03:43:30.65+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 4｜静态 ret300 28.308% / max600 80.023% / min600 0%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 7%｜历史最高较首价 282.12%｜近60s笔数 9**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 22.81%**
  - `high_hold_thin_roundtrip`（anti_cheat·反作弊识别·原数往返微单撑线）：**原数卖回占比 78.79%｜跨地址同额配对 3 笔｜笔均/全市场笔均 20.4%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 21.464226543B｜距峰回撤 1.82%**
- 信号 2026-12-18T03:44:02.6+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 4｜静态 ret300 14.437% / max600 64.527% / min600 -3.462%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 7%｜历史最高较首价 310.51%｜近60s笔数 8**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 20.56%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 23.485803371B｜距峰回撤 0%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.2982B**

#### NPC `0x246d1eca396273d691ad9827d582f7c8c3387777`
- 桶 **B**｜最高涨幅 566.92%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 147 笔/10.38 BNB/72 钱包/+87.85%｜见顶 479s（1m 第 7 根）｜末价相对峰值 -85.59%
- pointTypes=high_hold_retail/market_maker_late_pit/mm_early_confirm；legs=buy_2_27/buy_4_31/buy_3_29；primaryGate=fp；primaryArms=high_hold_60s_band, mm_top2_bundle_hold_low, mm_double_giant_block；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T08:07:01.8+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 21.939% / max600 111.201% / min600 -40.563%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -1.22%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -18.97%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 9.466617570063818B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.2985B**
- 信号 2026-12-18T08:03:13.15+00:00｜market_maker_late_pit/buy_4_31 T1｜primaryGate=fp primaryArm=`mm_top2_bundle_hold_low`（factor_gate_mm_top2_bundle_hold_low）｜sole=否｜拦截臂数 2｜静态 ret300 61.74% / max600 123.98% / min600 -16.111%｜AF act=high path=high_skip
  - `mm_top2_bundle_hold_low`（participation·参与结构·前两大捆绑簇持仓过低）：**前两大捆绑簇持仓占流通 16.1%｜famous买入 0.43 BNB**
  - `mm_late_weak_rebound_pit`（entry·点位形态·坑底弱反弹（承接未确认））：**5秒自低点反弹 9.46%**
- 信号 2026-12-18T08:01:13+00:00｜mm_early_confirm/buy_3_29 T3｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 4｜静态 ret300 78.682% / max600 296.669% / min600 -23.49%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和2.83B**
  - `mm_holder_stall`（participation·参与结构·持有人增长停滞）：**持有人数中位数 未上升**
  - `mm_early_high_ath`（entry·点位形态·早买点历史最高已涨过高）：**历史最高较发行地板 189.25%**
  - `mm_holder_recent4_no_growth`（participation·参与结构·最近4个有成交块持有者净不增长）：**最近4块持有者净变化 -2**
- 信号 2026-12-18T08:06:31.65+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 63.551% / max600 126.318% / min600 -36.308%｜AF act=mid path=mid_full
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -20.29%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -20.73%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 11.559481673593556B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.2976B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -2.57%**
- 信号 2026-12-18T08:01:09.85+00:00｜mm_early_confirm/buy_3_29 T2｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 7｜静态 ret300 45.845% / max600 197.307% / min600 -42.655%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和2.83B**
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 79.19%**
  - `mm_burst_then_dry`（entry·点位形态·短时突拉后流动性消减）：**最大单块买额 1.94B｜峰后流动性比 13.28%**
  - `mm_early_high_ath`（entry·点位形态·早买点历史最高已涨过高）：**历史最高较发行地板 189.25%**
  - `mm_early_low_exact_sell`（participation·参与结构·早买前原数卖回占比过低）：**卖单原数卖回占比 0%**
  - `mm_dev_partial_sell`（participation·参与结构·dev 自买仓已部分减持（留存 50%~75%））：**dev 自买 11.23%｜当前留存 6.38%｜留存比 56.86%**
  - `mm_post_peak_dry`（entry·点位形态·峰后流动性枯竭）：**峰后流动性比 13.28%**
- 信号 2026-12-18T08:05:59.2+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 42.665% / max600 92.946% / min600 -27.735%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -10.98%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 8.84952637293511B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -27.29%**
- 信号 2026-12-18T08:01:06.7+00:00｜mm_early_confirm/buy_3_29 T1｜primaryGate=fp primaryArm=`mm_double_giant_block`（factor_gate_mm_double_giant_block）｜sole=否｜拦截臂数 4｜静态 ret300 51.416% / max600 213.238% / min600 -39.582%｜AF act=high path=high_skip
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和2.83B**
  - `mm_early_high_ath`（entry·点位形态·早买点历史最高已涨过高）：**历史最高较发行地板 189.25%**
  - `mm_early_low_exact_sell`（participation·参与结构·早买前原数卖回占比过低）：**卖单原数卖回占比 0%**
  - `mm_first_big_buy_blocks`（liquidity·活跃度·首个大买入块后有交易块数不足）：**0.5B块起块数 9｜0.8B块起块数 4**

#### OI `0xfa7fdffb86a2d22c135d69b568f0195154bc7777`
- 桶 **B**｜最高涨幅 546.07%｜分类 high_mcap｜平台 flap｜形态 首2分钟急拉见顶｜首60s 128 笔/11.90 BNB/84 钱包/+342.65%｜见顶 31s（1m 第 0 根）｜末价相对峰值 -84.48%
- pointTypes=high_hold_retail/market_maker_regular_pit；legs=buy_2_27/buy_1_26；primaryGate=fp；primaryArms=high_hold_ma60_deep_fall, mm_pulse_leg, high_hold_60s_band, mm_fast_block_pull；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T13:52:51.1+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_ma60_deep_fall`（factor_gate_high_hold_ma60_deep_fall）｜sole=否｜拦截臂数 3｜静态 ret300 25.249% / max600 66.204% / min600 -30.75%｜AF act=high path=high_skip
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -31.49%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 10.584720708735713B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -62.71%**
- 信号 2026-12-17T13:49:01.15+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_pulse_leg`（factor_gate_mm_pulse_leg）｜sole=否｜拦截臂数 4｜静态 ret300 -27.933% / max600 86.877% / min600 -47.461%｜AF act=high path=high_skip
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.36B**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.6681B**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 4.65796490170207B**
- 信号 2026-12-17T13:52:08.8+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 26.012% / max600 42.344% / min600 -28.26%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -43.88%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -27.78%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 12.129168612224262B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -101.68%**
- 信号 2026-12-17T13:53:27.1+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 2｜静态 ret300 15.847% / max600 59.65% / min600 -44.009%｜AF act=low path=reject_low
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -9.46%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -24.91%**
- 信号 2026-12-17T13:48:53.5+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_fast_block_pull`（factor_gate_mm_fast_block_pull）｜sole=否｜拦截臂数 4｜静态 ret300 3.577% / max600 168.587% / min600 -24.489%｜AF act=high path=high_skip
  - `mm_fast_block_pull`（entry·点位形态·区块角度拉盘过快）：**近 10 个有交易块涨幅 140.54%**
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.36B**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.6681B**
- 信号 2026-12-17T13:48:49.45+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_pulse_leg`（factor_gate_mm_pulse_leg）｜sole=否｜拦截臂数 3｜静态 ret300 5.435% / max600 173.406% / min600 -23.134%｜AF act=high path=high_skip
  - `mm_pulse_leg`（entry·点位形态·上涨腿一跳成形）：**腿内最大 10 秒桶涨幅占全腿 100%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 1.36B**
  - `mm_machine_net_buy_heavy`（organized·组织性协同·买前机器净买过重）：**买前180s机器钱包净买入 0.6681B**

#### Intismeran `0x2d1421c73f164b6a402c24c645e55cb3ca497777`
- 桶 **B**｜最高涨幅 532.11%｜分类 high_mcap｜平台 flap｜形态 回调后再启动（多段拉升）｜首60s 19 笔/2.83 BNB/13 钱包/+25.11%｜见顶 926s（1m 第 15 根）｜末价相对峰值 -85%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_thin_turnover, high_hold_holder_shrink, high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T12:15:35.2+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_thin_turnover`（factor_gate_high_hold_thin_turnover）｜sole=否｜拦截臂数 4｜静态 ret300 17.229% / max600 55.418% / min600 -6.183%｜AF act=low path=reject_low
  - `high_hold_thin_turnover`（liquidity·活跃度流动性·高市值低换手空心）：**市值 24.681695667922497B｜近60s成交额 0.6349473437533734B｜60s换手 2.57%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 156 → 现 118（Δ-38 / -24.36%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 48.79%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -10.85%**
- 信号 2026-12-17T12:14:26.8+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_holder_shrink`（factor_gate_high_hold_holder_shrink）｜sole=否｜拦截臂数 3｜静态 ret300 -0.931% / max600 61.418% / min600 -2.561%｜AF act=high path=high_skip
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 156 → 现 116（Δ-40 / -25.64%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 48.45%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -21.94%**
- 信号 2026-12-17T12:16:08.5+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 25.519% / max600 54.864% / min600 -6.517%｜AF act=low path=reject_low
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -1.62%**
  - `high_hold_thin_turnover`（liquidity·活跃度流动性·高市值低换手空心）：**市值 24.76995250328733B｜近60s成交额 0.4988027468426062B｜60s换手 2.01%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 156 → 现 119（Δ-37 / -23.72%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 48.85%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -3.54%**

#### 我在北京 `0x3679d962fee8f06deeab175a0f760e522b3e7777`
- 桶 **B**｜最高涨幅 512.73%｜分类 high_mcap｜平台 flap｜形态 快速阶梯拉升｜首60s 221 笔/24.89 BNB/121 钱包/+283.87%｜见顶 485s（1m 第 8 根）｜末价相对峰值 -82.11%
- pointTypes=high_hold_retail/mm_early_organic_momentum/market_maker_regular_pit/high_momentum_cool_turnover；legs=buy_2_27/buy_5_24/buy_1_26/buy_6_25；primaryGate=fp；primaryArms=high_hold_peak_dry, mm_giant_buy_block, mm_heavy_sell_pressure；soleArms=mm_giant_buy_block
- 信号 2026-12-17T16:16:32.15+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 4｜静态 ret300 -11.178% / max600 29.393% / min600 -12.734%｜AF act=low path=reject_low
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 2.05%｜历史最高较首价 512.73%｜近60s笔数 12**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 123 → 现 96（Δ-27 / -21.95%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 56.68%**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -38.05%**
- 信号 2026-12-17T15:58:02+00:00｜mm_early_organic_momentum/buy_5_24 T1｜primaryGate=fp primaryArm=`mm_giant_buy_block`（factor_gate_mm_giant_buy_block）｜sole=是｜拦截臂数 1｜静态 ret300 22.639% / max600 105.035% / min600 -1.291%｜AF act=high path=high_skip
  - `mm_giant_buy_block`（organized·组织性·巨大购买块）：**最大单块买额4.99B**
- 信号 2026-12-17T15:58:07.4+00:00｜mm_early_organic_momentum/buy_5_24 T2｜primaryGate=fp primaryArm=`mm_giant_buy_block`（factor_gate_mm_giant_buy_block）｜sole=否｜拦截臂数 2｜静态 ret300 6.862% / max600 85.818% / min600 -9.293%｜AF act=high path=high_skip
  - `mm_giant_buy_block`（organized·组织性·巨大购买块）：**最大单块买额4.99B**
  - `mm_big_buyer_dumping`（dumping·出货·大单钱包已开始出货）：**最大单笔买入1.99B 最近一笔卖出距今2.4s**
- 信号 2026-12-17T15:58:32.15+00:00｜market_maker_regular_pit/buy_1_26 T2｜primaryGate=fp primaryArm=`mm_heavy_sell_pressure`（factor_gate_mm_heavy_sell_pressure）｜sole=否｜拦截臂数 10｜静态 ret300 -6.271% / max600 57.371% / min600 -23.18%｜AF act=high path=high_skip
  - `mm_heavy_sell_pressure`（dumping·砸盘出货·买前卖压偏重）：**块窗净额失衡度-53.11% 买点价较发行价293.38%**
  - `mm_giant_buy_block`（organized·组织性·巨大购买块）：**最大单块买额4.99B**
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和6.72B**
  - `mm_big_buyer_dumping`（dumping·出货·大单钱包已开始出货）：**最大单笔买入1.99B 最近一笔卖出距今2.1s**
  - `mm_burst_then_dry`（entry·点位形态·短时突拉后流动性消减）：**最大单块买额 4.99B｜峰后流动性比 5.82%**
  - `mm_holder_stall`（participation·参与结构·持有人增长停滞）：**持有人数中位数 未上升**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 4.99B**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 0/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 -53.11%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 7.970791527790215B**
- 信号 2026-12-17T16:11:46.4+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 5｜静态 ret300 15.439% / max600 40.365% / min600 -8.098%｜AF act=mid path=mid_full
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 2.05%｜历史最高较首价 512.73%｜近60s笔数 23**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -31.76%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -25.86%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 123 → 现 100（Δ-23 / -18.7%）**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -85.07%**
- 信号 2026-12-17T16:15:55.7+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_peak_dry`（factor_gate_high_hold_peak_dry）｜sole=否｜拦截臂数 6｜静态 ret300 -7.558% / max600 36.108% / min600 -8.205%｜AF act=high path=high_skip
  - `high_hold_peak_dry`（entry·点位形态·冲高后流动性缩水）：**峰后流动性比 2.05%｜历史最高较首价 512.73%｜近60s笔数 20**
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -2.11%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 123 → 现 94（Δ-29 / -23.58%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 56.33%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.45400390127772006B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -62.24%**
- 信号 2026-12-17T15:58:13.7+00:00｜market_maker_regular_pit/buy_1_26 T1｜primaryGate=fp primaryArm=`mm_giant_buy_block`（factor_gate_mm_giant_buy_block）｜sole=否｜拦截臂数 8｜静态 ret300 -2.603% / max600 69.309% / min600 -17.352%｜AF act=high path=high_skip
  - `mm_giant_buy_block`（organized·组织性·巨大购买块）：**最大单块买额4.99B**
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和6.27B**
  - `mm_big_buyer_dumping`（dumping·出货·大单钱包已开始出货）：**最大单笔买入1.99B 最近一笔卖出距今1.7s**
  - `mm_burst_then_dry`（entry·点位形态·短时突拉后流动性消减）：**最大单块买额 4.99B｜峰后流动性比 5.72%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 4.99B**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 1/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 14.66%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 16.99078619457828B**
- 信号 2026-12-17T15:58:39.35+00:00｜market_maker_regular_pit/buy_1_26 T3｜primaryGate=fp primaryArm=`mm_heavy_sell_pressure`（factor_gate_mm_heavy_sell_pressure）｜sole=否｜拦截臂数 9｜静态 ret300 3.169% / max600 60.066% / min600 -21.865%｜AF act=high path=high_skip
  - `mm_heavy_sell_pressure`（dumping·砸盘出货·买前卖压偏重）：**块窗净额失衡度-28.1% 买点价较发行价286.75%**
  - `mm_giant_buy_block`（organized·组织性·巨大购买块）：**最大单块买额4.99B**
  - `mm_double_giant_block`（organized·组织性·双大捆绑块）：**两最大块买额和6.72B**
  - `mm_big_buyer_dumping`（dumping·出货·大单钱包已开始出货）：**最大单笔买入1.99B 最近一笔卖出距今2.4s**
  - `mm_burst_then_dry`（entry·点位形态·短时突拉后流动性消减）：**最大单块买额 4.99B｜峰后流动性比 5.07%**
  - `mm_big_block_buy`（entry·点位形态·单块大买单拉盘）：**最大单块买额 4.99B**
  - `mm_holder_recent4_weak`（participation·参与结构·最近4块持有者上涨步数不足）：**最近4块上涨步数 2/4**
  - `mm_reg_blk_net_buy_weak`（dumping·卖压出货·最近9秒净买不占优）：**块窗净买占比 -28.1%**
  - `mm_reg_act15s_overheated`（entry·点位形态·临近买点成交过热）：**15s总成交额 6.124127789385137B**
- 信号 2026-12-17T15:58:10.55+00:00｜high_momentum_cool_turnover/buy_6_25 T1｜primaryGate=fp primaryArm=`mm_giant_buy_block`（factor_gate_mm_giant_buy_block）｜sole=否｜拦截臂数 2｜静态 ret300 -4.195% / max600 67.045% / min600 -18.457%｜AF act=high path=high_skip
  - `mm_giant_buy_block`（organized·组织性·巨大购买块）：**最大单块买额4.99B**
  - `mm_big_buyer_dumping`（dumping·出货·大单钱包已开始出货）：**最大单笔买入1.99B 最近一笔卖出距今2.5s**

#### 🛡️ `0x356077f114cb353b75418a3ae5371be085fbffff`
- 桶 **B**｜最高涨幅 511.79%｜分类 high_mcap｜平台 fourmeme｜形态 快速阶梯拉升｜首60s 31 笔/3.90 BNB/23 钱包/+95.77%｜见顶 294s（1m 第 4 根）｜末价相对峰值 -84.15%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-17T07:02:35.9+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 -33.294% / max600 67.489% / min600 -56.07%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -13.74%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 16.14%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 9.10266494056242B**
- 信号 2026-12-17T07:05:13.85+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 6｜静态 ret300 -6.49% / max600 26.589% / min600 -47.09%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -43.01%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -47.14%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 133 → 现 107（Δ-26 / -19.55%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 51.64%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 11.457453712359477B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -81.15%**
- 信号 2026-12-17T07:05:45.8+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 -47.502% / max600 11.543% / min600 -53.512%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 15.86%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -24.34%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 133 → 现 111（Δ-22 / -16.54%）**
  - `high_hold_sell_tick_heavy`（participation·参与结构·卖笔数占比偏高）：**买笔占比 52.24%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 9.7965874324106B**

#### NARRATIVE `0xa0e5f543b06b3d6141046515f886dca95e6b7777`
- 桶 **B**｜最高涨幅 501.97%｜分类 high_mcap｜平台 flap｜形态 慢热低早期活跃（长时爬升）｜首60s 6 笔/1.16 BNB/4 钱包/+0.01%｜见顶 612s（1m 第 10 根）｜末价相对峰值 -85.23%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T01:06:35.4+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 6｜静态 ret300 -40.374% / max600 57.693% / min600 -41.999%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -46.15%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -50.75%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 90 → 现 72（Δ-18 / -20%）**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 15.384186397611474B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.297B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -35.15%**
- 信号 2026-12-18T01:01:35.1+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 4｜静态 ret300 -34.815% / max600 59.104% / min600 -61.979%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 66.6%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 30.21%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 24.612909281B｜距峰回撤 13.63%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 10.533344938499212B**
- 信号 2026-12-18T01:07:09.15+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 -34.438% / max600 47.87% / min600 -45.612%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 -18.35%**
  - `high_hold_ma60_deep_fall`（entry·点位形态·买前1分钟均价深跌反抽）：**近60s均笔价较前60s -16.61%**
  - `high_hold_holder_shrink`（participation·参与结构·峰后持币人数净减少）：**峰值秒持币 90 → 现 74（Δ-16 / -17.78%）**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 13.887068634591147B**
  - `high_hold_net_buy_negative`（dumping·卖压出货·高点净买比转负）：**主趋势净买比 -1.43%**

#### 一只羊 `0x5f4678fa113498893ca115426903a2b3a5187777`
- 桶 **B**｜最高涨幅 501.41%｜分类 high_mcap｜平台 flap｜形态 快速阶梯拉升｜首60s 23 笔/2.06 BNB/19 钱包/+45.03%｜见顶 456s（1m 第 7 根）｜末价相对峰值 -80.43%
- pointTypes=high_hold_retail；legs=buy_2_27；primaryGate=fp；primaryArms=high_hold_60s_band；soleArms=无（全为多臂共拦）
- 信号 2026-12-18T03:30:01.3+00:00｜high_hold_retail/buy_2_27 T1｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 124.019% / max600 146.288% / min600 0%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 20.75%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 18.74%**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.3913091857528387B**
- 信号 2026-12-18T03:31:14.65+00:00｜high_hold_retail/buy_2_27 T3｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 3｜静态 ret300 54.36% / max600 83.439% / min600 -17.583%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 16.06%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 36.82%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 24.15293360541698B｜距峰回撤 0%**
- 信号 2026-12-18T03:30:44.5+00:00｜high_hold_retail/buy_2_27 T2｜primaryGate=fp primaryArm=`high_hold_60s_band`（factor_gate_high_hold_60s_band）｜sole=否｜拦截臂数 5｜静态 ret300 78.043% / max600 107.563% / min600 -1.693%｜AF act=high path=high_skip
  - `high_hold_60s_band`（entry·点位形态·60秒涨幅不在缓慢抬升带）：**60秒涨幅 25.43%**
  - `high_hold_mean180_premium`（entry·点位形态·近180秒均价升水过高）：**较近180s均笔价升水 30.77%**
  - `high_hold_near_peak_high_cap`（entry·点位形态·高市值贴近峰顶）：**市值 21.345789529027176B｜距峰回撤 0%**
  - `high_hold_act90_heavy`（entry·点位形态·90秒成交额高位放量后降温）：**90s总成交额 7.387520423056165B**
  - `high_hold_anchor_whale_buy`（participation·参与结构·买点前15秒单笔大额买单）：**买前15s最大单笔买入 0.33349453276022833B**

### 3.4 合并 B 桶汇总特征（w0 / w1 / 合并）

| 指标（中位） | w0 B（26） | w1 B（43） | 合并 B（69） |
|---|---:|---:|---:|
| 首60s 成交笔数 | 95 | 83 | 86 |
| 首60s 买额 BNB | 8.38 | 7.11 | 7.72 |
| 首60s 钱包数 | 60 | 50 | 53 |
| 首60s 价格涨幅 | +79.12% | +111.11% | +88.1% |
| 见顶时间 | 1295s | 874s | 994s |
| 1m 峰位 / 5m 峰位 | 第 21 / 4 根 | 第 14 / 2 根 | 第 16 / 3 根 |
| 末价相对峰值 | -72.22% | -82.11% | -80.43% |

- **w1 B 主拒族（按首信号 primaryArm）**：HHR臂 26 / 做市保护臂 16 / 早买保护臂 1（w0：HHR臂 22 / 做市保护臂 3 / 早买保护臂 1）。w1 B 信号 pointTypes 与主拒臂 TOP 见 `findings/golden-dog.json#windows.w1.bucketSummary`。
- **sole 可释放**：w1 7 只 = BRRRRR(mm_early_low_exact_sell)、CHEPE(high_hold_peak_dry)、埃隆·(mm_dev_partial_sell)、燃烧羊2027(high_hold_thin_turnover/high_hold_60s_band)、笨笨(high_hold_near_peak_high_cap)、橘宝(mm_late_weak_rebound_pit)、我在北京(mm_giant_buy_block)；w0 9 只 = OG(mm_early_wave_crowd/mm_reg_post_gap_buy_thin)、MOONCAT(mm_recent_block_rise)、理财羊(high_hold_peak_dry)、SOMA(high_hold_peak_dry)、Bifold(mm_early_low_exact_sell/high_hold_near_peak_high_cap)、뚜비(high_hold_60s_band)、树懒(mm_early_block_liq_uniform)、Fsoul(high_hold_peak_dry)、红太狼(high_hold_net_buy_negative)。

## 4. D3 零信号逐只/逐类描述（w0 23 只 + w1 20 只 = 合并 43 只）

两窗 D3 共 43 只全部 `replayHits=[]`：7 条有效激活买腿（buy_0_20 rhythm / buy_1_26 regular / buy_2_27 high_hold_retail / buy_3_29 early_confirm / buy_4_31 late_pit / buy_5_24 organic / buy_6_25 cool_turnover）condition 在各自窗内从未命中。

### 4.1 活跃度类 × 窗口

| 窗口 | 活跃度类 | n | 形态 | 首60s 中位 | 见顶中位 | 峰前回撤中位 |
|---|---|---:|---|---|---:|---:|
| w0 | low_activity_longtail | 9 | pullback_relaunch×5、steady_climb×3、choppy_wave×1 | 15 笔/1.03 BNB/14 钱包/+3.71% | 5986s（1m 第 99 根） | 20.96% |
| w0 | high_activity_spike_ladder | 6 | pullback_relaunch×4、instant_spike×2 | 122.5 笔/12.58 BNB/68.5 钱包/+244.65% | 422.5s（1m 第 6.5 根） | 25.59% |
| w0 | mid_high_pullback | 4 | pullback_relaunch×4 | 34.5 笔/2.69 BNB/23 钱包/+42.39% | 26808.5s（1m 第 446.5 根） | 45.97% |
| w0 | mid_high_steady | 2 | steady_climb×2 | 94 笔/4.39 BNB/64 钱包/+174.93% | 32236s（1m 第 536.5 根） | 11.46% |
| w0 | low_activity_slow_heat | 2 | slow_heat×2 | 5 笔/1.57 BNB/4.5 钱包/+2.5% | 885s（1m 第 14 根） | 11.25% |
| w1 | high_activity_spike_ladder | 9 | instant_spike×6、fast_ladder×2、pullback_relaunch×1 | 103 笔/16.66 BNB/62 钱包/+652.95% | 30s（1m 第 0 根） | 0% |
| w1 | low_activity_longtail | 7 | pullback_relaunch×6、steady_climb×1 | 4 笔/0.25 BNB/3 钱包/+2.78% | 74060s（1m 第 1234 根） | 30.86% |
| w1 | low_activity_slow_heat | 2 | slow_heat×2 | 1.5 笔/0.52 BNB/1.5 钱包/+7.71% | 33096.5s（1m 第 551.5 根） | 23.8% |
| w1 | mid_high_pullback | 1 | pullback_relaunch×1 | 38 笔/7.13 BNB/28 钱包/+79.55% | 998s（1m 第 16 根） | 38.7% |
| w1 | mid_high_steady | 1 | steady_climb×1 | 45 笔/2.06 BNB/23 钱包/+11.57% | 3616s（1m 第 60 根） | 15.66% |
| **合并** | low_activity_longtail | 16（{"w0":9,"w1":7}） | pullback_relaunch×11、steady_climb×4、choppy_wave×1 | 5 笔/0.86 BNB/5 钱包/+3.25% | 14343s（1m 第 238.5 根） | 26.1% |
| **合并** | high_activity_spike_ladder | 15（{"w1":9,"w0":6}） | instant_spike×8、pullback_relaunch×5、fast_ladder×2 | 103 笔/13.12 BNB/62 钱包/+287.67% | 105s（1m 第 1 根） | 0% |
| **合并** | mid_high_pullback | 5（{"w0":4,"w1":1}） | pullback_relaunch×5 | 36 笔/4.21 BNB/28 钱包/+73.15% | 8230s（1m 第 137 根） | 44.69% |
| **合并** | low_activity_slow_heat | 4（{"w0":2,"w1":2}） | slow_heat×4 | 2.5 笔/0.94 BNB/2.5 钱包/+2.5% | 1074.5s（1m 第 17.5 根） | 16.93% |
| **合并** | mid_high_steady | 3（{"w0":2,"w1":1}） | steady_climb×3 | 61 笔/3.48 BNB/47 钱包/+108.29% | 4473s（1m 第 74 根） | 15.66% |

### 4.2 w0 D3 逐只明细（23 只）

- **币安人不打羊 `0x32e51de0ff6c307371ceac7383aec04ee0d87777`**｜稳步爬升｜mid_high_steady｜涨幅 1179.9%｜首60s 61 笔/3.48 BNB/47 钱包/+108.29%｜见顶 4473s（1m 第 74 根 / 5m 第 14 根）｜峰前回撤 19.52%｜post60 到峰 +514.49%｜tickCount 3481｜replayHits=[]｜**触发层零命中**
- **羊光大道 `0x801f48c3ee85b65f2541faa9ed026d3e9d907777`**｜回调后再启动（多段拉升）｜low_activity_longtail｜涨幅 1088.1%｜首60s 5 笔/0.80 BNB/5 钱包/+8.34%｜见顶 69473s（1m 第 1157 根 / 5m 第 231 根）｜峰前回撤 47.82%｜post60 到峰 +996.62%｜tickCount 5506｜replayHits=[]｜**触发层零命中**
- **ZGOAT `0x0b00494577c64b852a3530bd2069ea88e1b67777`**｜回调后再启动（多段拉升）｜mid_high_pullback｜涨幅 1068.7%｜首60s 29 笔/4.21 BNB/16 钱包/+73.15%｜见顶 3828s（1m 第 63 根 / 5m 第 12 根）｜峰前回撤 44.69%｜post60 到峰 +574.94%｜tickCount 1093｜replayHits=[]｜**触发层零命中**
- **善绵绵人生 `0xbd726d00f56aa33b36c616cec814861c95ebffff`**｜稳步爬升｜mid_high_steady｜涨幅 1024.6%｜首60s 127 笔/5.30 BNB/81 钱包/+241.57%｜见顶 59999s（1m 第 999 根 / 5m 第 199 根）｜峰前回撤 3.41%｜post60 到峰 +239.45%｜tickCount 1668｜replayHits=[]｜**触发层零命中**
- **表弟 `0x7e2319a09206b63e22333e9d3d8053b9c2d47777`**｜首2分钟急拉见顶｜high_activity_spike_ladder｜涨幅 1013.3%｜首60s 320 笔/30.44 BNB/149 钱包/+1013.26%｜见顶 22s（1m 第 0 根 / 5m 第 0 根）｜峰前回撤 0%｜post60 到峰 +0%｜tickCount 320｜replayHits=[]｜**触发层零命中**
- **C2 `0xe03ef8e90b02f048b7091a706b65cb8f35717777`**｜回调后再启动（多段拉升）｜high_activity_spike_ladder｜涨幅 998.6%｜首60s 142 笔/14.03 BNB/79 钱包/+269.65%｜见顶 176s（1m 第 2 根 / 5m 第 0 根）｜峰前回撤 28.52%｜post60 到峰 +197.21%｜tickCount 326｜replayHits=[]｜**触发层零命中**
- **温暖小羊 `0x47e7138d311bb42ef7e620eebcca4f83a9fe7777`**｜稳步爬升｜low_activity_longtail｜涨幅 936.9%｜首60s 15 笔/1.04 BNB/14 钱包/+8.31%｜见顶 3368s（1m 第 56 根 / 5m 第 11 根）｜峰前回撤 8.09%｜post60 到峰 +857.37%｜tickCount 145｜replayHits=[]｜**触发层零命中**
- **三羊开泰 `0xb7ff523c6aa747871e28e090617c251acf587777`**｜震荡上行（回撤大/方向反复）｜low_activity_longtail｜涨幅 933.9%｜首60s 16 笔/0.92 BNB/14 钱包/+2.13%｜见顶 31820s（1m 第 530 根 / 5m 第 106 根）｜峰前回撤 18.05%｜post60 到峰 +912.38%｜tickCount 241｜replayHits=[]｜**触发层零命中**
- **活出个羊来 `0x3b441885bf0935ee23c99091c9b3e4cee1d77777`**｜回调后再启动（多段拉升）｜mid_high_pullback｜涨幅 927.0%｜首60s 36 笔/1.17 BNB/18 钱包/+5.21%｜见顶 48010s（1m 第 800 根 / 5m 第 160 根）｜峰前回撤 26.83%｜post60 到峰 +876.16%｜tickCount 2140｜replayHits=[]｜**触发层零命中**
- **Djungelskog `0x0d3a335ae5257b57511dc2f7a05712f6d75e7777`**｜慢热低早期活跃（长时爬升）｜low_activity_slow_heat｜涨幅 927.0%｜首60s 3 笔/0.85 BNB/3 钱包/+1.4%｜见顶 768s（1m 第 12 根 / 5m 第 2 根）｜峰前回撤 2.69%｜post60 到峰 +912.79%｜tickCount 121｜replayHits=[]｜**触发层零命中**
- **哭哭羊 `0x13f010de9bd8bcd9dd4d2d92151817cb2fe97777`**｜稳步爬升｜low_activity_longtail｜涨幅 927.0%｜首60s 18 笔/1.03 BNB/17 钱包/+3.71%｜见顶 8528s（1m 第 142 根 / 5m 第 28 根）｜峰前回撤 11%｜post60 到峰 +890.23%｜tickCount 379｜replayHits=[]｜**触发层零命中**
- **SPACESHEEP `0x1143b5f1519658091c77284bf22e32e2503d7777`**｜回调后再启动（多段拉升）｜high_activity_spike_ladder｜涨幅 882.8%｜首60s 65 笔/12.03 BNB/51 钱包/+380.08%｜见顶 3763s（1m 第 62 根 / 5m 第 12 根）｜峰前回撤 54.52%｜post60 到峰 +104.72%｜tickCount 703｜replayHits=[]｜**触发层零命中**
- **币安信羊 `0xbe575b344574eb0f2bc8e11d910aa72162837777`**｜回调后再启动（多段拉升）｜high_activity_spike_ladder｜涨幅 872.2%｜首60s 103 笔/7.53 BNB/58 钱包/+219.66%｜见顶 1424s（1m 第 23 根 / 5m 第 4 根）｜峰前回撤 22.66%｜post60 到峰 +204.14%｜tickCount 1375｜replayHits=[]｜**触发层零命中**
- **WAJ `0xa411a9d93dc4b02ab695453729927fab61057777`**｜回调后再启动（多段拉升）｜low_activity_longtail｜涨幅 866.8%｜首60s 1 笔/1.00 BNB/1 钱包/+0%｜见顶 4752s（1m 第 79 根 / 5m 第 15 根）｜峰前回撤 45.67%｜post60 到峰 +866.76%｜tickCount 434｜replayHits=[]｜**触发层零命中**
- **活出个羊 `0x1781aba1f1f388df6a3b908cef2c465173db7777`**｜回调后再启动（多段拉升）｜low_activity_longtail｜涨幅 818.7%｜首60s 10 笔/1.40 BNB/8 钱包/+1.03%｜见顶 10946s（1m 第 182 根 / 5m 第 36 根）｜峰前回撤 20.96%｜post60 到峰 +809.32%｜tickCount 603｜replayHits=[]｜**触发层零命中**
- **祥绵绵 `0x3b2bc58f5172d8fbe164b9b90b8652c3af157777`**｜稳步爬升｜low_activity_longtail｜涨幅 803.5%｜首60s 20 笔/3.05 BNB/18 钱包/+52.39%｜见顶 667s（1m 第 11 根 / 5m 第 2 根）｜峰前回撤 14.14%｜post60 到峰 +492.89%｜tickCount 145｜replayHits=[]｜**触发层零命中**
- **羊财神 `0x030ed8addb753aa35a01b2c0bd67211263f17777`**｜回调后再启动（多段拉升）｜mid_high_pullback｜涨幅 786.3%｜首60s 33 笔/6.38 BNB/30 钱包/+107.71%｜见顶 45387s（1m 第 756 根 / 5m 第 151 根）｜峰前回撤 48.78%｜post60 到峰 +326.72%｜tickCount 2337｜replayHits=[]｜**触发层零命中**
- **ZC `0x583ad04e43d15423b7cd5b9c4816c68677807777`**｜回调后再启动（多段拉升）｜low_activity_longtail｜涨幅 694.3%｜首60s 18 笔/2.90 BNB/16 钱包/+25.68%｜见顶 2049s（1m 第 34 根 / 5m 第 6 根）｜峰前回撤 21.06%｜post60 到峰 +532.02%｜tickCount 213｜replayHits=[]｜**触发层零命中**
- **美绵绵 `0x2aa1a576743e9f600cda2b37b0cf8397c4897777`**｜慢热低早期活跃（长时爬升）｜low_activity_slow_heat｜涨幅 669.2%｜首60s 7 笔/2.29 BNB/6 钱包/+3.61%｜见顶 1002s（1m 第 16 根 / 5m 第 3 根）｜峰前回撤 19.81%｜post60 到峰 +642.38%｜tickCount 159｜replayHits=[]｜**触发层零命中**
- **Flap不打羊 `0xbb5efca18c3c101a27f54acc6208d79921687777`**｜回调后再启动（多段拉升）｜mid_high_pullback｜涨幅 586.9%｜首60s 67 笔/0.64 BNB/28 钱包/+11.63%｜见顶 8230s（1m 第 137 根 / 5m 第 27 根）｜峰前回撤 47.24%｜post60 到峰 +515.35%｜tickCount 16686｜replayHits=[]｜**触发层零命中**
- **Santa `0xb497dd1b52eeec89c2b35270730487cb70607777`**｜回调后再启动（多段拉升）｜low_activity_longtail｜涨幅 552.4%｜首60s 1 笔/0.72 BNB/1 钱包/+0%｜见顶 5986s（1m 第 99 根 / 5m 第 19 根）｜峰前回撤 21.49%｜post60 到峰 +552.38%｜tickCount 1131｜replayHits=[]｜**触发层零命中**
- **赚一个太羊 `0xcf52979f48170e5d8ace0683855e27edbda87777`**｜首2分钟急拉见顶｜high_activity_spike_ladder｜涨幅 519.0%｜首60s 19 笔/6.29 BNB/19 钱包/+87.47%｜见顶 102s（1m 第 1 根 / 5m 第 0 根）｜峰前回撤 0%｜post60 到峰 +230.2%｜tickCount 57｜replayHits=[]｜**触发层零命中**
- **HAV `0x5d7fe7151a6a32813445876ff36058fbc6357777`**｜回调后再启动（多段拉升）｜high_activity_spike_ladder｜涨幅 514.1%｜首60s 204 笔/13.12 BNB/111 钱包/+183.4%｜见顶 669s（1m 第 11 根 / 5m 第 2 根）｜峰前回撤 36.99%｜post60 到峰 +116.7%｜tickCount 2074｜replayHits=[]｜**触发层零命中**

### 4.3 w1 D3 逐只明细（20 只）

- **喜气洋洋 `0x79da8e49da3c4068c633404947e56c7151ed4444`**｜回调后再启动（多段拉升）｜low_activity_longtail｜涨幅 1317.3%｜首60s 1 笔/0.26 BNB/1 钱包/+0%｜见顶 74060s（1m 第 1234 根 / 5m 第 246 根）｜峰前回撤 56.6%｜post60 到峰 +1317.25%｜tickCount 640｜replayHits=[]｜**触发层零命中**
- **币安不打烊 `0x3b2b0439b755faf88e10d8c96ecbbf2dfc147777`**｜回调后再启动（多段拉升）｜low_activity_longtail｜涨幅 1195.9%｜首60s 3 笔/0.06 BNB/3 钱包/+1.72%｜见顶 20444s（1m 第 340 根 / 5m 第 68 根）｜峰前回撤 45.17%｜post60 到峰 +1174.09%｜tickCount 9721｜replayHits=[]｜**触发层零命中**
- **马始皇 `0x02eac8bca758e3f1176c7892ec5fb658ce9a7777`**｜回调后再启动（多段拉升）｜high_activity_spike_ladder｜涨幅 1192.2%｜首60s 69 笔/6.70 BNB/36 钱包/+23.17%｜见顶 529s（1m 第 8 根 / 5m 第 1 根）｜峰前回撤 21.88%｜post60 到峰 +949.07%｜tickCount 663｜replayHits=[]｜**触发层零命中**
- **电子羊 `0x8538cdd6fd820cee7d89a39673c34f6fda007777`**｜首2分钟急拉见顶｜high_activity_spike_ladder｜涨幅 1176.6%｜首60s 73 笔/20.81 BNB/58 钱包/+1176.62%｜见顶 22s（1m 第 0 根 / 5m 第 0 根）｜峰前回撤 0%｜post60 到峰 +0%｜tickCount 73｜replayHits=[]｜**触发层零命中**
- **你放羊过来 `0xce257a2d3af5b854c918781309bb57e1bff47777`**｜快速阶梯拉升｜high_activity_spike_ladder｜涨幅 1169.1%｜首60s 103 笔/11.73 BNB/62 钱包/+287.67%｜见顶 211s（1m 第 3 根 / 5m 第 0 根）｜峰前回撤 0%｜post60 到峰 +227.37%｜tickCount 662｜replayHits=[]｜**触发层零命中**
- **Plink `0xc423edb39a6ca119d747b0ed5174e532dc2e7777`**｜快速阶梯拉升｜high_activity_spike_ladder｜涨幅 1130.5%｜首60s 115 笔/12.82 BNB/64 钱包/+279.3%｜见顶 213s（1m 第 3 根 / 5m 第 0 根）｜峰前回撤 0%｜post60 到峰 +224.41%｜tickCount 273｜replayHits=[]｜**触发层零命中**
- **美祥善 `0xf6e92c8e808979bbc470f3d0dd54f29b2e7a7777`**｜首2分钟急拉见顶｜high_activity_spike_ladder｜涨幅 1122.0%｜首60s 145 笔/30.05 BNB/92 钱包/+1122.04%｜见顶 10s（1m 第 0 根 / 5m 第 0 根）｜峰前回撤 0%｜post60 到峰 +0%｜tickCount 145｜replayHits=[]｜**触发层零命中**
- **善绵绵 `0x59b97c48fb0bdf6bc43c4152ca3b0ca9f4b87777`**｜回调后再启动（多段拉升）｜mid_high_pullback｜涨幅 1050.4%｜首60s 38 笔/7.13 BNB/28 钱包/+79.55%｜见顶 998s（1m 第 16 根 / 5m 第 3 根）｜峰前回撤 38.7%｜post60 到峰 +540.71%｜tickCount 583｜replayHits=[]｜**触发层零命中**
- **YZ `0x8b03369ced70662b26b06cbf5f771e00b2e67777`**｜首2分钟急拉见顶｜high_activity_spike_ladder｜涨幅 1049.7%｜首60s 105 笔/16.66 BNB/103 钱包/+1049.72%｜见顶 30s（1m 第 0 根 / 5m 第 0 根）｜峰前回撤 0%｜post60 到峰 +0%｜tickCount 105｜replayHits=[]｜**触发层零命中**
- **不打羊就不打烊 `0x35af26380c7261a77b27d7e56b57c88f1a587777`**｜回调后再启动（多段拉升）｜low_activity_longtail｜涨幅 1010.6%｜首60s 5 笔/1.47 BNB/5 钱包/+25.29%｜见顶 17038s（1m 第 283 根 / 5m 第 56 根）｜峰前回撤 30.86%｜post60 到峰 +786.45%｜tickCount 1199｜replayHits=[]｜**触发层零命中**
- **春晚不打羊 `0xe413ef33afae62b434cdb5c1435ac69bc82c7777`**｜回调后再启动（多段拉升）｜low_activity_longtail｜涨幅 991.3%｜首60s 1 笔/0.00 BNB/1 钱包/+0%｜见顶 159623s（1m 第 2660 根 / 5m 第 532 根）｜峰前回撤 36.92%｜post60 到峰 +1001.52%｜tickCount 4748｜replayHits=[]｜**触发层零命中**
- **美绵绵祥绵绵善绵绵 `0x0ca370ec2eb339e9e6b98be18f8b1382642c7777`**｜首2分钟急拉见顶｜high_activity_spike_ladder｜涨幅 922.3%｜首60s 9 笔/1.30 BNB/7 钱包/+-21.35%｜见顶 105s（1m 第 1 根 / 5m 第 0 根）｜峰前回撤 0%｜post60 到峰 +1199.81%｜tickCount 63｜replayHits=[]｜**触发层零命中**
- **K线上羊 `0xf36eaafe8d5150d2f3d3bdeb6a92ceebc1637777`**｜首2分钟急拉见顶｜high_activity_spike_ladder｜涨幅 753.0%｜首60s 58 笔/17.14 BNB/56 钱包/+752.99%｜见顶 15s（1m 第 0 根 / 5m 第 0 根）｜峰前回撤 0%｜post60 到峰 +0%｜tickCount 58｜replayHits=[]｜**触发层零命中**
- **祥绵绵 `0xd257a47be9b7c7534573b5191863364e18487777`**｜稳步爬升｜low_activity_longtail｜涨幅 737.9%｜首60s 19 笔/0.25 BNB/16 钱包/+6.06%｜见顶 11648s（1m 第 194 根 / 5m 第 38 根）｜峰前回撤 18.9%｜post60 到峰 +690.09%｜tickCount 9222｜replayHits=[]｜**触发层零命中**
- **美祥善 `0x045556c6b2444e16387ea75065f4de24e0cc7777`**｜首2分钟急拉见顶｜high_activity_spike_ladder｜涨幅 652.9%｜首60s 139 笔/26.96 BNB/76 钱包/+652.95%｜见顶 15s（1m 第 0 根 / 5m 第 0 根）｜峰前回撤 0%｜post60 到峰 +0%｜tickCount 139｜replayHits=[]｜**触发层零命中**
- **ニャアちゃん `0x15d761e9a449ba2c64a188e6afdd1fe87c5b7777`**｜回调后再启动（多段拉升）｜low_activity_longtail｜涨幅 631.2%｜首60s 4 笔/0.62 BNB/3 钱包/+9.56%｜见顶 222223s（1m 第 3703 根 / 5m 第 740 根）｜峰前回撤 30.72%｜post60 到峰 +567.37%｜tickCount 1291｜replayHits=[]｜**触发层零命中**
- **春晚不打羊 `0x25c7b164fb515490ce7fb5647b5406386cc27777`**｜慢热低早期活跃（长时爬升）｜low_activity_slow_heat｜涨幅 551.8%｜首60s 1 笔/0.00 BNB/1 钱包/+0%｜见顶 65046s（1m 第 1084 根 / 5m 第 216 根）｜峰前回撤 33.55%｜post60 到峰 +553.85%｜tickCount 594｜replayHits=[]｜**触发层零命中**
- **领头羊 `0xbf9efbf34f06b82bde896f59cdb29468a4e97777`**｜回调后再启动（多段拉升）｜low_activity_longtail｜涨幅 542.4%｜首60s 4 笔/0.18 BNB/4 钱包/+2.78%｜见顶 186761s（1m 第 3112 根 / 5m 第 622 根）｜峰前回撤 30.75%｜post60 到峰 +525.07%｜tickCount 1524｜replayHits=[]｜**触发层零命中**
- **善绵绵 `0x8c404241312bcb2bad68033f26403472d07d7777`**｜慢热低早期活跃（长时爬升）｜low_activity_slow_heat｜涨幅 537.9%｜首60s 2 笔/1.03 BNB/2 钱包/+15.42%｜见顶 1147s（1m 第 19 根 / 5m 第 3 根）｜峰前回撤 14.06%｜post60 到峰 +452.69%｜tickCount 791｜replayHits=[]｜**触发层零命中**
- **薅羊毛 `0xc5dbaea572235704c91dc2dc008912c1a2417777`**｜稳步爬升｜mid_high_steady｜涨幅 532.4%｜首60s 45 笔/2.06 BNB/23 钱包/+11.57%｜见顶 3616s（1m 第 60 根 / 5m 第 12 根）｜峰前回撤 15.66%｜post60 到峰 +466.83%｜tickCount 8140｜replayHits=[]｜**触发层零命中**

## 5. 逐臂评估（合并 57 条拦金狗臂 = 56 拦金狗B + 1 仅拦金狗A共拦）

| 臂 | verdict | 金狗B票/信号 | 金狗sole/prim | 合并池拦截/sole | w0 sole ROI(ex2) | w1 sole ROI(ex2) | 合并 sole ROI(ex2) | AF放行sole | 0237Z 5w sole ROI(ex2) | 历史/说明 |
|---|---|---:|---:|---:|---|---|---|---:|---|---|
| `high_hold_60s_band` | **keep** | 52/114 | 2/43 | 481/22 | 19.18%(7.48%) | -7.32%(-11.57%) | -1.3%(-5.1%) | 17 | 1.2%(-5.1%) | GD-IP-5 已关闭上沿；下沿 (−5,0) 窄带跨窗与 0237Z 五窗均不稳，不构成候选。 w0+w1 审核：w0: 金狗B 22票/49信号（sole 1票/1信号,primary 18票）；池拦截 187信号（… |
| `high_hold_net_buy_negative` | **keep** | 40/81 | 1/1 | 263/4 | 4.47%(-49.17%) | -44.19% | -7.69%(-46.68%) | 3 | -13.03%(-20.41%) | 0018Z G1 刚经 A/B 落定阈值 0；合并 sole 为负且 ex-top2 极负，不重提。 w0+w1 审核：w0: 金狗B 17票/32信号（sole 1票/2信号,primary 1票）；池拦截 103信号… |
| `high_hold_anchor_whale_buy` | **keep** | 40/55 | 0/0 | 217/4 | 11.32% | -20.22%(-49.85%) | -12.33%(-44.39%) | 4 | -9.01%(-16.83%) | 合并 sole 负、ex-top2 −44%；金狗全共拦。 w0+w1 审核：w0: 金狗B 18票/24信号（sole 0票/0信号,primary 0票）；池拦截 86信号（sole 1），sole 静态 n=1 R… |
| `high_hold_act90_heavy` | **keep** | 29/52 | 0/0 | 171/1 | — | 3.18% | 3.18% | 1 | 88.63%(-26.65%) | w0+w1 审核：w0: 金狗B 13票/23信号（sole 0票/0信号,primary 0票）；池拦截 71信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 16票/29信号（sole 0票… |
| `mm_reg_act15s_overheated` | **keep** | 28/61 | 0/0 | 509/8 | -30.1%(-51.95%) | 9.62%(-67.92%) | -15.21%(-49.51%) | 8 | -11.65%(-24.44%) | w0+w1 审核：w0: 金狗B 10票/23信号（sole 0票/0信号,primary 0票）；池拦截 198信号（sole 5），sole 静态 n=5 ROI -30.1%/ex-top2 -51.95%，AF放… |
| `high_hold_mean180_premium` | **keep** | 26/36 | 0/0 | 163/7 | -14.08%(-20.5%) | 0.37%(-34.59%) | -7.89%(-18.32%) | 4 | -4.06%(-14.02%) | w0+w1 审核：w0: 金狗B 11票/14信号（sole 0票/0信号,primary 0票）；池拦截 70信号（sole 4），sole 静态 n=4 ROI -14.08%/ex-top2 -20.5%，AF放行… |
| `high_hold_ma60_deep_fall` | **keep** | 25/37 | 0/2 | 127/0 | — | — | — | 0 | — | w0+w1 审核：w0: 金狗B 7票/10信号（sole 0票/0信号,primary 0票）；池拦截 42信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 18票/27信号（sole 0票/… |
| `mm_reg_blk_net_buy_weak` | **keep** | 24/38 | 0/1 | 384/2 | — | -53.56% | -53.56% | 2 | -7.63%(-52.56%) | w0+w1 审核：w0: 金狗B 9票/15信号（sole 0票/0信号,primary 0票）；池拦截 158信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 15票/23信号（sole 0票… |
| `high_hold_sell_tick_heavy` | **keep** | 24/57 | 0/2 | 256/3 | -19.07%(-34.59%) | — | -19.07%(-34.59%) | 2 | -4.3%(-9.65%) | w0+w1 审核：w0: 金狗B 10票/22信号（sole 0票/0信号,primary 1票）；池拦截 97信号（sole 3），sole 静态 n=3 ROI -19.07%/ex-top2 -34.59%，AF放… |
| `high_hold_peak_dry` | **keep** | 24/47 | 4/24 | 202/13 | 50.45%(14.96%) | -6.01%(-13.73%) | 20.05%(1.61%) | 5 | 21.38%(7.79%) | GD-P-1 / G-P-20261220-4 / P-20261221-hhr-relax-1 三度五窗 A/B reject 并 closed；w0 正、w1 方向反转，不重提。 w0+w1 审核：w0: 金狗B 1… |
| `mm_holder_recent4_weak` | **keep** | 18/21 | 0/0 | 258/2 | — | -18.49% | -18.49% | 2 | -34.75%(-67.26%) | w0+w1 审核：w0: 金狗B 5票/6信号（sole 0票/0信号,primary 0票）；池拦截 106信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 13票/15信号（sole 0票/… |
| `high_hold_holder_shrink` | **keep** | 18/32 | 0/2 | 199/0 | — | — | — | 0 | -6.1%(-11.45%) | w0+w1 审核：w0: 金狗B 6票/10信号（sole 0票/0信号,primary 0票）；池拦截 62信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 12票/22信号（sole 0票/… |
| `high_hold_near_peak_high_cap` | **keep** | 17/27 | 2/3 | 95/2 | -31.15% | -34.23% | -32.69% | 2 | -18.86%(-31.06%) | 合并 sole 全负（0 胜）。 w0+w1 审核：w0: 金狗B 8票/13信号（sole 1票/1信号,primary 1票）；池拦截 48信号（sole 1），sole 静态 n=1 ROI -31.15%/ex-… |
| `mm_big_block_buy` | **keep** | 16/38 | 0/0 | 248/0 | — | — | — | 0 | — | w0+w1 审核：w0: 金狗B 7票/18信号（sole 0票/0信号,primary 0票）；池拦截 96信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 9票/20信号（sole 0票/0… |
| `mm_fast_block_pull` | **keep** | 16/18 | 0/8 | 125/4 | 3.95% | -26.22%(-48.57%) | -18.68%(-34.62%) | 4 | -22.99%(-33.07%) | w0+w1 审核：w0: 金狗B 6票/7信号（sole 0票/0信号,primary 2票）；池拦截 36信号（sole 1），sole 静态 n=1 ROI 3.95%/ex-top2 —%，AF放行 1；w1: 金… |
| `mm_pulse_leg` | **keep** | 14/21 | 0/6 | 166/5 | -36.38%(-49.96%) | -52.72% | -39.65%(-50.88%) | 5 | -35.87%(-46.83%) | w0+w1 审核：w0: 金狗B 5票/7信号（sole 0票/0信号,primary 3票）；池拦截 72信号（sole 4），sole 静态 n=4 ROI -36.38%/ex-top2 -49.96%，AF放行 … |
| `mm_double_giant_block` | **keep** | 13/32 | 0/9 | 229/1 | — | -45.36% | -45.36% | 1 | -44.51%(-51.56%) | w0+w1 审核：w0: 金狗B 5票/14信号（sole 0票/0信号,primary 5票）；池拦截 78信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 8票/18信号（sole 0票/0… |
| `high_hold_gap90` | **needs_evidence** | 12/34 | 0/2 | 150/8 | -1.3%(-5.58%) | — | -1.3%(-5.58%) | 2 | 8.54%(2.81%) | w0 sole 为负、w1 无 sole；0237Z 90~180 sole ex-top2 负 → needs_evidence。 w0+w1 审核：w0: 金狗B 5票/13信号（sole 0票/0信号,primar… |
| `mm_multi_wallet_bundle` | **keep** | 11/18 | 0/5 | 127/5 | -50.58% | -57.48%(-58.85%) | -56.1%(-58.73%) | 3 | -53.9%(-56.31%) | w0+w1 审核：w0: 金狗B 3票/4信号（sole 0票/0信号,primary 2票）；池拦截 33信号（sole 1），sole 静态 n=1 ROI -50.58%/ex-top2 —%，AF放行 1；w1:… |
| `mm_machine_net_buy_heavy` | **keep** | 10/16 | 0/1 | 121/1 | -42.45% | — | -42.45% | 1 | -18.92%(-31.72%) | w0+w1 审核：w0: 金狗B 5票/6信号（sole 0票/0信号,primary 0票）；池拦截 45信号（sole 1），sole 静态 n=1 ROI -42.45%/ex-top2 —%，AF放行 1；w1:… |
| `mm_reg_post_gap_buy_thin` | **keep** | 9/10 | 1/1 | 98/1 | 47.85% | — | 47.85% | 1 | -1.56%(-26.69%) | P-20261220-5 已 A/B 否决；仅 w0 sole1、w1 无 sole。 w0+w1 审核：w0: 金狗B 2票/2信号（sole 1票/1信号,primary 1票）；池拦截 34信号（sole 1），s… |
| `high_hold_thin_turnover` | **needs_evidence** | 9/13 | 1/4 | 69/6 | 68.56% | 18.8%(8.13%) | 35.39%(18.8%) | 0 | 10.12%(-0.51%) | 合并 sole 6/6 胜但 6/6 AF1 path=reject_low（拆臂也不放行）+仅 3 票集中；0237Z 五窗 sole ex-top2 为负、w2/w3 负 → needs_evidence。 w0+w… |
| `mm_notorious_holder` | **keep** | 8/16 | 0/8 | 93/1 | 128.15% | — | 128.15% | 1 | -3.78%(-49.55%) | 合并 sole 仅 1 条（Mask 非金狗）；金狗全共拦。 w0+w1 审核：w0: 金狗B 3票/5信号（sole 0票/0信号,primary 3票）；池拦截 39信号（sole 1），sole 静态 n=1 RO… |
| `mm_burst_then_dry` | **keep** | 8/12 | 0/1 | 89/0 | — | — | — | 0 | — | w0+w1 审核：w0: 金狗B 4票/5信号（sole 0票/0信号,primary 0票）；池拦截 42信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 4票/7信号（sole 0票/0信号… |
| `mm_early_low_exact_sell` | **keep** | 7/8 | 2/2 | 65/7 | -25.69%(-48.89%) | 49.84%(-47.11%) | 17.47%(-44.95%) | 5 | -1.77%(-22.66%) | GD-IP-6 已 closed；合并 ex-top2 极负、BRRRRR 单票驱动。 w0+w1 审核：w0: 金狗B 3票/3信号（sole 1票/1信号,primary 1票）；池拦截 18信号（sole 3），s… |
| `mm_early_high_ath` | **keep** | 6/10 | 0/2 | 116/3 | — | -19.16%(-60.37%) | -19.16%(-60.37%) | 3 | 54.2%(-9.4%) | w0+w1 审核：w0: 金狗B 2票/4信号（sole 0票/0信号,primary 1票）；池拦截 42信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 4票/6信号（sole 0票/0信号… |
| `stuffing_gate` | **keep** | 6/23 | 0/0 | 73/2 | -42.13% | 14.11% | -14.01% | 2 | -16.32%(-41.27%) | w0+w1 审核：w0: 金狗B 3票/10信号（sole 0票/0信号,primary 0票）；池拦截 38信号（sole 1），sole 静态 n=1 ROI -42.13%/ex-top2 —%，AF放行 1；w1… |
| `mm_dev_partial_sell` | **keep** | 6/9 | 1/2 | 52/4 | — | 30.47%(-53.09%) | 30.47%(-53.09%) | 4 | 30.47%(-53.09%) | GD-IP-4 已 closed；新口径新增金狗B 埃隆·（sole）；合并 sole ex-top2 −53.09%。 w0+w1 审核：w0: 金狗B 2票/4信号（sole 0票/0信号,primary 0票）；池… |
| `high_hold_thin_roundtrip` | **keep** | 6/10 | 0/4 | 52/6 | 22.4% | -1.98%(-12.62%) | 2.08%(-6.31%) | 0 | 8.26%(2.93%) | 反作弊臂；合并 sole ex-top2 负、AF 放行 0/6。 w0+w1 审核：w0: 金狗B 2票/2信号（sole 0票/0信号,primary 1票）；池拦截 24信号（sole 1），sole 静态 n=1… |
| `mm_low_block_liquidity` | **keep** | 5/6 | 0/0 | 96/1 | -55.25% | — | -55.25% | 1 | -55.25%(—%) | w0+w1 审核：w0: 金狗B 2票/2信号（sole 0票/0信号,primary 0票）；池拦截 35信号（sole 1），sole 静态 n=1 ROI -55.25%/ex-top2 —%，AF放行 1；w1:… |
| `mm_holder_stall` | **keep** | 5/5 | 0/0 | 80/0 | — | — | — | 0 | 60.51%(-47.01%) | w0+w1 审核：w0: 金狗B 2票/2信号（sole 0票/0信号,primary 0票）；池拦截 26信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 3票/3信号（sole 0票/0信号… |
| `high_hold_long_gap` | **keep** | 5/10 | 0/3 | 49/0 | — | — | — | 0 | — | w0+w1 审核：w0: 金狗B 2票/4信号（sole 0票/0信号,primary 0票）；池拦截 21信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 3票/6信号（sole 0票/0信号… |
| `mm_heavy_sell_pressure` | **keep** | 4/5 | 0/4 | 57/0 | — | — | — | 0 | — | w0+w1 审核：w0: 金狗B 1票/1信号（sole 0票/0信号,primary 1票）；池拦截 17信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 3票/4信号（sole 0票/0信号… |
| `mm_first_big_buy_blocks` | **keep** | 4/4 | 0/0 | 40/6 | -20.9% | -37.43%(-41.34%) | -31.92%(-41.36%) | 6 | -20.87%(-31.14%) | w0+w1 审核：w0: 金狗B 0票/0信号（sole 0票/0信号,primary 0票）；池拦截 10信号（sole 2），sole 静态 n=2 ROI -20.9%/ex-top2 —%，AF放行 2；w1: … |
| `mm_first_block_pump_fade` | **keep** | 4/4 | 0/0 | 39/1 | — | -48.58% | -48.58% | 1 | -48.58%(—%) | w0+w1 审核：w0: 金狗B 1票/1信号（sole 0票/0信号,primary 0票）；池拦截 18信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 3票/3信号（sole 0票/0信号… |
| `mm_exact_roundtrip` | **keep** | 3/5 | 0/1 | 78/7 | 58.19% | -18.11%(-60.69%) | -7.21%(-57.74%) | 7 | 40.03%(2.8%) | w0+w1 审核：w0: 金狗B 2票/3信号（sole 0票/0信号,primary 0票）；池拦截 21信号（sole 1），sole 静态 n=1 ROI 58.19%/ex-top2 —%，AF放行 1；w1: … |
| `mm_giant_buy_block` | **keep** | 3/9 | 1/1 | 45/2 | — | -21.19% | -21.19% | 2 | 108.43%(22.5%) | 0237Z G3 已落定 3→3.2B；新口径 w1 金狗B 3 票/9 信号、sole 仍仅我在北京 +22.64%；合并 sole n=2 −21.19%/ex-top1 −65.03%。 w0+w1 审核：w0: … |
| `high_hold_sybil_cluster_overhang` | **keep** | 3/7 | 0/0 | 41/5 | -27.87%(-30.31%) | -17.93% | -23.9%(-27.87%) | 4 | — | w0+w1 审核：w0: 金狗B 1票/3信号（sole 0票/0信号,primary 0票）；池拦截 23信号（sole 3），sole 静态 n=3 ROI -27.87%/ex-top2 -30.31%，AF放行 … |
| `mm_post_peak_dry` | **keep** | 2/3 | 0/0 | 59/5 | 12.51% | -25.7%(-48.3%) | -18.06%(-37.21%) | 5 | -10.88%(-30.56%) | w0+w1 审核：w0: 金狗B 1票/2信号（sole 0票/0信号,primary 0票）；池拦截 29信号（sole 1），sole 静态 n=1 ROI 12.51%/ex-top2 —%，AF放行 1；w1: … |
| `mm_early_wave_crowd` | **keep** | 2/4 | 1/1 | 52/5 | -7.23%(-47.35%) | -1.42% | -4.91%(-42.04%) | 5 | -17.06%(-30.62%) | 合并 sole 与 ex-top2 均负；14 带与 15~19 带均负。 w0+w1 审核：w0: 金狗B 2票/4信号（sole 1票/1信号,primary 1票）；池拦截 27信号（sole 3），sole 静态… |
| `mm_reg_effective_buyers_thin` | **keep** | 2/2 | 0/0 | 47/6 | -18.41%(-49.69%) | -13.89% | -16.91%(-33.96%) | 6 | -8.3%(-23.74%) | w0+w1 审核：w0: 金狗B 1票/1信号（sole 0票/0信号,primary 0票）；池拦截 20信号（sole 4），sole 静态 n=4 ROI -18.41%/ex-top2 -49.69%，AF放行 … |
| `mm_early_never_dipped_floor` | **keep** | 2/2 | 0/0 | 43/1 | — | 3.2% | 3.2% | 1 | -21.58%(—%) | w0+w1 审核：w0: 金狗B 0票/0信号（sole 0票/0信号,primary 0票）；池拦截 11信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 2票/2信号（sole 0票/0信号… |
| `mm_big_buyer_dumping` | **keep** | 2/7 | 0/0 | 28/0 | — | — | — | 0 | — | w0+w1 审核：w0: 金狗B 1票/2信号（sole 0票/0信号,primary 0票）；池拦截 13信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 1票/5信号（sole 0票/0信号… |
| `mm_late_weak_rebound_pit` | **keep** | 2/2 | 1/1 | 8/4 | 9.07% | 0.14%(-58.6%) | 2.37%(-49.14%) | 4 | 2.51%(-18.96%) | 仅橘宝 sole +98.69%；合并 sole ex-top2 −49.14%，单票驱动。 w0+w1 审核：w0: 金狗B 0票/0信号（sole 0票/0信号,primary 0票）；池拦截 3信号（sole 1）… |
| `mm_tail_quiet` | **keep** | 2/2 | 0/2 | 7/0 | — | — | — | 0 | — | w0+w1 审核：w0: 金狗B 0票/0信号（sole 0票/0信号,primary 0票）；池拦截 2信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 2票/2信号（sole 0票/0信号,… |
| `mm_recent_block_rise` | **needs_evidence** | 2/2 | 1/2 | 4/3 | 144.13% | -5.22% | 44.56%(-38.88%) | 3 | 31.8%(-22.68%) | w0+w1 审核：w0: 金狗B 2票/2信号（sole 1票/1信号,primary 2票）；池拦截 2信号（sole 1），sole 静态 n=1 ROI 144.13%/ex-top2 —%，AF放行 1；w1: … |
| `mm_early_first_block_pump` | **keep** | 1/1 | 0/0 | 54/1 | — | -46.75% | -46.75% | 1 | -26.67%(-46.75%) | w0+w1 审核：w0: 金狗B 1票/1信号（sole 0票/0信号,primary 0票）；池拦截 18信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 0票/0信号（sole 0票/0信号… |
| `mm_thin_main_blocks` | **keep** | 1/4 | 0/0 | 43/3 | -49.65% | -53.91% | -52.49%(-71.81%) | 2 | -55.02%(-70.89%) | w0+w1 审核：w0: 金狗B 0票/0信号（sole 0票/0信号,primary 0票）；池拦截 2信号（sole 1），sole 静态 n=1 ROI -49.65%/ex-top2 —%，AF放行 1；w1: … |
| `mm_holder_recent4_no_growth` | **keep** | 1/1 | 0/0 | 38/2 | — | -15.07% | -15.07% | 2 | -25.12%(-45.22%) | w0+w1 审核：w0: 金狗B 0票/0信号（sole 0票/0信号,primary 0票）；池拦截 9信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 1票/1信号（sole 0票/0信号,… |
| `mm_early_post_peak_liq_high` | **keep** | 1/1 | 0/0 | 27/2 | -7.81% | — | -7.81% | 2 | -31.61%(-40.82%) | w0+w1 审核：w0: 金狗B 0票/0信号（sole 0票/0信号,primary 0票）；池拦截 8信号（sole 2），sole 静态 n=2 ROI -7.81%/ex-top2 —%，AF放行 2；w1: 金… |
| `mm_first_big_buy_stale` | **keep** | 1/2 | 0/0 | 25/0 | — | — | — | 0 | — | w0+w1 审核：w0: 金狗B 1票/2信号（sole 0票/0信号,primary 0票）；池拦截 11信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 0票/0信号（sole 0票/0信号… |
| `mm_early_block_liq_uniform` | **keep** | 1/1 | 1/1 | 16/4 | 3.45%(-33.93%) | -34.55% | -6.05%(-34.24%) | 4 | — | 0237Z G1 刚落定（五窗 A/B 正）；0.35~0.423 带全负。 w0+w1 审核：w0: 金狗B 1票/1信号（sole 1票/1信号,primary 1票）；池拦截 10信号（sole 3），sole 静… |
| `mm_top2_bundle_hold_low` | **keep** | 1/1 | 0/1 | 9/1 | — | -31.82% | -31.82% | 1 | -9.63%(-37.78%) | w0+w1 审核：w0: 金狗B 0票/0信号（sole 0票/0信号,primary 0票）；池拦截 4信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 1票/1信号（sole 0票/0信号,… |
| `mm_uniform_buy_amount` | **keep** | 1/1 | 0/0 | 8/0 | — | — | — | 0 | 49.43%(-35.15%) | w0+w1 审核：w0: 金狗B 1票/1信号（sole 0票/0信号,primary 0票）；池拦截 3信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 0票/0信号（sole 0票/0信号,… |
| `mm_micro_bundle_streak` | **keep** | 1/4 | 0/1 | 7/0 | — | — | — | 0 | -51.25%(—%) | w0+w1 审核：w0: 金狗B 0票/0信号（sole 0票/0信号,primary 0票）；池拦截 1信号（sole 0），sole 静态 n=0，AF放行 0；w1: 金狗B 1票/4信号（sole 0票/0信号,… |
| `dev_unwound` | **keep** | 1/1 | 0/1 | 3/2 | -62.65% | -65.09% | -63.87% | 2 | -59.5%(-64.36%) | dev 减持臂；新口径 w1 Capybara 信号被其 primary 拦截（与 mm_early_low_exact_sell 共拦）；合并全池 sole n=2 全负。 w0+w1 审核：w0: 金狗B 0票/0信… |
| `mm_early_holders_crowded` | **keep** | 0/0 | 0/0 | 81/9 | -1.33% | -54.25%(-55.79%) | -42.49%(-54.25%) | 7 | -1.81%(-27.52%) | 仅与金狗A共拦；合并 sole 负、ex-top2 −54%。 w0+w1 审核：w0: 金狗B 0票/0信号（sole 0票/0信号,primary 0票）；池拦截 15信号（sole 2），sole 静态 n=2 R… |

> 逐臂完整条件表达式、全池 any/sole 静态与逐窗 perWindow 明细见 `findings/golden-dog.json#blockingArmAssessments`（w0/w1/合并）。

## 6. 关键阈值带扫描（w0+w1 合并；供复核）

- `high_hold_thin_turnover`（合并 sole n=6 全部 6 胜）: 换手 1~2% 带 sole n=4 ROI +18.80%/ex-top2 +8.13%（仅 w1）；2~3% sole n=1 +57.49%（w0）；0~1% sole n=1 +79.62%（w0）——**全部 6 条 AF1 path=reject_low（afPassSole=0）**，拆臂不放行；且仅 3 票集中。
- `high_hold_peak_dry`: w0 sole n=6 ROI +50.45%/ex-top2 +14.96% vs w1 sole n=7 −6.01%/ex-top2 −13.73%；合并 n=13 +20.05%/ex-top2 +1.61%；同臂 8→5/8→4/ATH100→300 已三度 A/B reject。
- `high_hold_60s_band`: 合并 sole n=22 ROI −1.30%/ex-top2 −5.10%（w0 +19.18% vs w1 −7.32%）；下沿 (−5,0) 合并 ALL n=103 ROI −0.91%/ex-top2 −4.34%（w0 +2.38 vs w1 −3.08），sole n=10 +9.41%/ex-top2 +2.57% 但 0237Z 五窗 sole −1.87%/ex-top2 −6.41%；上沿 15~25 ALL −2.79%/ex-top2 −5.50%。
- `high_hold_net_buy_negative`: 合并 sole n=4 ROI −7.69%/ex-top2 −46.68%；(-10,0] ALL n=54 ROI +6.97%/ex-top2 +0.60%（w0 +12.51/w1 +2.85）但 w1 无 sole；(-5,0] ALL n=28 +19.79%/ex-top2 +8.04% 但 sole 仅 1（w0 红太狼 +28.71）；0237Z 5w (−10,0] ALL −1.10%/ex-top2 −4.11%。
- `high_hold_gap90`: w0 sole n=8 −1.30%/ex-top2 −5.58%；w1 sole 0；0237Z 5w 90~180 sole n=9 +0.89%/ex-top2 −10.30%。
- `mm_early_low_exact_sell`: 合并 sole n=7 ROI +17.47% 但 ex-top2 −44.95%（w1 BRRRRR 单票 +336.7 支撑；w0 −25.69%）。
- `mm_recent_block_rise`: 合并 sole n=3 ROI +44.56%/ex-top2 −38.88%（w0 MOONCAT +144.13；w1 CZ +28.43、叠甲狗 −38.88），总命中 4 条。
- `mm_early_block_liq_uniform`: 合并 sole n=4 −6.05%/ex-top2 −34.24%；0.35~0.423 带合并 11 信号 0 胜 ROI −31.48%。
- `mm_giant_buy_block`: 修正口径 w1 金狗B 3 票/9 信号（新增美绵绵祥绵绵善绵绵 2 信号共拦；我在北京 sole +22.64%），合并 sole n=2 −21.19%/ex-top1 −65.03%；3→3.2 已落定。
- `mm_late_weak_rebound_pit`: w1 橘宝 sole +98.69%，合并 sole n=4 +2.37%/ex-top2 −49.14%。

## 7. 两窗低 ROI 根因与 A 桶放行归因

### 7.1 w0 低 ROI 根因

w0 37 回合计 +1.0442B / 成本 7.4B / ROI 14.11% / 胜率 45.95%。A 桶金狗 7 只贡献 +0.8313B（79.6% 利润，成本占比 18.9%，ROI 59.38%、6/7 胜）；本轮修正口径（仅 <4 块不算金狗，4~100 块均算）下无被剔快出内盘成交票（原 ≤100 块口径剔除的票已回归金狗，实际成交者并入 A 桶）；余下 30 笔普通交易仅 +0.2129B / 成本 6B / ROI 3.55%（11/30 胜）。剔 Top1 单票后 ROI 9.91%，剔 Top2 后 7.81%。分类型：high_momentum_cool_turnover n=2 ROI 115.42%/胜率 100%（利润占比 44.2%）；mm_early_organic_momentum n=13 ROI 12.76%/胜率 53.85%（利润占比 31.8%）；high_hold_retail n=10 ROI 11.04%/胜率 60%（利润占比 21.1%）；mm_early_confirm n=10 ROI 2.53%/胜率 20%（利润占比 4.8%）；弱项（ROI<15%）：mm_early_organic_momentum n=13 ROI 12.76%/胜率 53.85%；high_hold_retail n=10 ROI 11.04%/胜率 60%；mm_early_confirm n=10 ROI 2.53%/胜率 20%；market_maker_rhythm_pit n=1 ROI -3.93%/胜率 0%；market_maker_regular_pit n=1 ROI -6.29%/胜率 0%。卖侧：A 桶金狗 7 只实际等权 ROI 59.38%、中位 ROI 64.39%，分类 {"sell_leg_truncated":6,"failed_stop_loss_reversal":1}；entryVsAth 中位 -76.49%。结论：w0 利润高度依赖少数 A 桶金狗，普通交易池 ROI 仅 3.55%（接近手续费/磨损），提升 ROI 重点在买点筛选与卖侧持有，不在放宽金狗门臂。

| 类型 | n | 胜率 | PnL(B) | 成本(B) | ROI | 中位ROI | 利润占比 |
|---|---:|---:|---:|---:|---:|---:|---:|
| high_momentum_cool_turnover | 2 | 100% | +0.4617 | 0.4 | 115.42% | 65.57% | 44.2% |
| mm_early_organic_momentum | 13 | 53.85% | +0.3317 | 2.6 | 12.76% | 9.11% | 31.8% |
| high_hold_retail | 10 | 60% | +0.2207 | 2 | 11.04% | 7.67% | 21.1% |
| mm_early_confirm | 10 | 20% | +0.0505 | 2 | 2.53% | -16.59% | 4.8% |
| market_maker_rhythm_pit | 1 | 0% | -0.0079 | 0.2 | -3.93% | -3.93% | -0.8% |
| market_maker_regular_pit | 1 | 0% | -0.0126 | 0.2 | -6.29% | -6.29% | -1.2% |

### 7.2 w1 低 ROI 根因

w1 57 回合计 +3.1331B / 成本 11.4B / ROI 27.48% / 胜率 49.12%。A 桶金狗 15 只贡献 +2.8684B（91.6% 利润，成本占比 26.3%，ROI 95.61%、11/15 胜）；本轮修正口径（仅 <4 块不算金狗，4~100 块均算）下无被剔快出内盘成交票（原 ≤100 块口径剔除的票已回归金狗，实际成交者并入 A 桶）；余下 42 笔普通交易仅 +0.2647B / 成本 8.4B / ROI 3.15%（17/42 胜）。剔 Top1 单票后 ROI 23.93%，剔 Top2 后 20.52%。分类型：mm_early_organic_momentum n=29 ROI 33.23%/胜率 44.83%（利润占比 61.5%）；high_momentum_cool_turnover n=4 ROI 49.08%/胜率 75%（利润占比 12.5%）；market_maker_regular_pit n=5 ROI 27.82%/胜率 40%（利润占比 8.9%）；high_hold_retail n=9 ROI 14.08%/胜率 66.67%（利润占比 8.1%）；弱项（ROI<15%）：high_hold_retail n=9 ROI 14.08%/胜率 66.67%；mm_early_confirm n=7 ROI 13.43%/胜率 42.86%；market_maker_rhythm_pit n=1 ROI -35.12%/胜率 0%。卖侧：A 桶金狗 15 只实际等权 ROI 95.61%、中位 ROI 123.74%，分类 {"sell_leg_truncated":10,"failed_stop_loss_reversal":4,"real_capture":1}；entryVsAth 中位 -80.55%。结论：w1 利润高度依赖少数 A 桶金狗，普通交易池 ROI 仅 3.15%（接近手续费/磨损），提升 ROI 重点在买点筛选与卖侧持有，不在放宽金狗门臂。

| 类型 | n | 胜率 | PnL(B) | 成本(B) | ROI | 中位ROI | 利润占比 |
|---|---:|---:|---:|---:|---:|---:|---:|
| mm_early_organic_momentum | 29 | 44.83% | +1.9272 | 5.8 | 33.23% | -11.39% | 61.5% |
| high_momentum_cool_turnover | 4 | 75% | +0.3926 | 0.8 | 49.08% | 3.72% | 12.5% |
| market_maker_regular_pit | 5 | 40% | +0.2782 | 1 | 27.82% | -25.83% | 8.9% |
| high_hold_retail | 9 | 66.67% | +0.2535 | 1.8 | 14.08% | 0.3% | 8.1% |
| mm_early_confirm | 7 | 42.86% | +0.188 | 1.4 | 13.43% | -5.64% | 6% |
| market_maker_late_pit | 2 | 50% | +0.1638 | 0.4 | 40.94% | -7.57% | 5.2% |
| market_maker_rhythm_pit | 1 | 0% | -0.0702 | 0.2 | -35.12% | -35.12% | -2.2% |

### 7.3 合并低 ROI 根因（w0+w1）

w0+w1 合并 94 回合计 +4.1773B / 成本 18.8B / ROI 22.22% / 胜率 47.87%（w0 37 回合 ROI 14.11%；w1 57 回合 ROI 27.48%）。A 桶金狗 22 只贡献 +3.6997B（88.6% 利润，成本占比 23.4%，ROI 84.08%、17/22 胜）；本轮修正口径（仅 <4 块不算金狗，4~100 块均算）下无被剔快出内盘成交票；余下 72 笔普通交易仅 +0.4776B / 成本 14.4B / ROI 3.32%（28/72 胜）。剔 Top1 后 ROI 20.02%、剔 Top2 后 17.94%。两窗共同结论：利润高度集中在少数 A 桶金狗，普通交易池 ROI 仅 3.32%（接近磨损）；提升 ROI 应优先买点质量与卖侧持有，不在放宽金狗门臂。

| 类型 | n | 胜率 | PnL(B) | 成本(B) | ROI | 中位ROI | 利润占比 | w0 ROI | w1 ROI |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| mm_early_organic_momentum | 42 | 47.62% | +2.2589 | 8.4 | 26.89% | -6.26% | 54.1% | 12.76% | 33.23% |
| high_momentum_cool_turnover | 6 | 83.33% | +0.8543 | 1.2 | 71.19% | 65.57% | 20.5% | 115.42% | 49.08% |
| high_hold_retail | 19 | 63.16% | +0.4743 | 3.8 | 12.48% | 4.28% | 11.4% | 11.04% | 14.08% |
| market_maker_regular_pit | 6 | 33.33% | +0.2656 | 1.2 | 22.14% | -25.83% | 6.4% | -6.29% | 27.82% |
| mm_early_confirm | 17 | 29.41% | +0.2385 | 3.4 | 7.02% | -8.69% | 5.7% | 2.53% | 13.43% |
| market_maker_late_pit | 2 | 50% | +0.1638 | 0.4 | 40.94% | -7.57% | 3.9% | —% | 40.94% |
| market_maker_rhythm_pit | 2 | 0% | -0.0781 | 0.4 | -19.52% | -35.12% | -1.9% | -3.93% | -35.12% |

- 合并集中度：A 桶金狗 22 只 +3.6997B（84.08% ROI，88.6% 利润）；本轮修正口径无被剔 <4 块成交票（原 ≤100 块口径回归 12 只，其中 A3 并入 A 桶：活出个羊/量子/埃隆皇帝）；余 72 笔普通交易 +0.4776B / ROI 3.32%。
- 卖侧：w0 A 桶 7 只等权 ROI 59.38%（6/7 胜，{"sell_leg_truncated":6,"failed_stop_loss_reversal":1}）；w1 A 桶 15 只等权 ROI 95.61%（11/15 胜，{"sell_leg_truncated":10,"failed_stop_loss_reversal":4,"real_capture":1}）；合并 22 只 ROI 84.08%（17/22 胜）、ex-top1 77.3%/ex-top2 70.6%；两窗 entryVsAth 中位约 -79.07%，卖腿提前于最终 ATH。
- 合并 Top 赢家：w1:SPACE SHEEP(mm_early_organic_momentum,+0.453133B/226.57%,金狗A)；w1:美绵绵祥绵绵善绵绵(mm_early_organic_momentum,+0.422753B/211.38%,金狗A)；w1:大孜然(mm_early_organic_momentum,+0.40354B/201.77%,金狗A)；w1:BOME(market_maker_regular_pit,+0.379137B/189.57%,金狗A)；w1:FLOOR(mm_early_organic_momentum,+0.374094B/187.05%,金狗A)；w0:活出个羊(high_momentum_cool_turnover,+0.330555B/165.28%,金狗A)；w1:美祥善(high_momentum_cool_turnover,+0.325062B/162.53%)；w1:埃隆皇帝(mm_early_organic_momentum,+0.292926B/146.46%,金狗A)
- 合并 Top 亏损：w1:我们都是好羊的(mm_early_organic_momentum,-0.126923B/-63.46%)；w1:AURO(mm_early_organic_momentum,-0.121443B/-60.72%)；w1:MEME(mm_early_organic_momentum,-0.100311B/-50.16%)；w1:以下犯上(mm_early_organic_momentum,-0.086743B/-43.37%)；w0:FakeCZ(mm_early_organic_momentum,-0.084598B/-42.3%)；w1:黄帽(high_momentum_cool_turnover,-0.074353B/-37.18%)

## 8. 交叉核验、版本与口径限制

- w0/w1 本轮深挖（golden-dog-miss / golden-block / golden-shapes）解析的策略包均为 trading-standard-v1 v176（T438 commit 4fba7ee0 已并行部署；仅改卖侧：删除 strong_downtrend_hold、强度线并入下跌止损 A/B/F 卖腿、SPT6→SPT7；factor-pre-buy-check.js 零改动、FourMemeFactorAggregator 仅注释改动，主包买腿 7/11、age 并集 [0.05m, Infinitym]、8 个激活类型一致），故 w0/w1 买侧口径一致可比。快出内盘口径已由 commit 0c865b46 修正：FAST_GRADUATION_BELOW_BLOCKS=4（仅 create→graduation 跨度 <4 块不算金狗；4~100 块均算金狗），w0/w1 按修正口径重扫。基线 w0/w1 实验成交与 audit 仍为同一批信号（686/1084 BUY，PT289/FP148）。
- w0+w1 两窗金狗地址零重叠（0/134）；均 PT289/FP148 买侧口径，本轮 w0/w1 深挖包均解析 v176（T438 仅卖侧差异，买 7/11 腿、age 并集、8 激活类型相同）。
- 跨窗稳健性反证用 0237Z 五窗审计（PT288/FP146，锚 02:00Z；w0/w1 与当前窗重叠、w2~w4 独立）写入每臂 `crossWindow0237Z`；不替代本轮五窗引擎 A/B。
- 主题/模板集中警告：w0 56 只全 high_mcap、54/56 flap、3 只同 927.0118%（活出个羊来/Djungelskog/哭哭羊）；w1 78 只全 high_mcap、69/78 flap、2 只同 1159.0707%（大孜然/SPACE SHEEP）——两窗都是 flap/高市值/羊主题密集窗（w0 17/56、w1 15/78 名称含羊/Sheep），任何形态/阈值结论均不得直接定案。
- 全部静态仅 in-sample 线索；本轮无 recallProposals 进入 A/B；未做引擎五窗 A/B 的方向不得称有效。

