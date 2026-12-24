# M1-T4c 实现规格：richer-fa 趋势 / 价格锚 / 抬升-下跌腿 / RSI / holderTrend / holderHistory（80 键）

- 任务：M1-T4c（rm-js-archaeologist 产出；rm-rust-dev 实现；rm-qa 对拍验收）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对 `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/trading-engine/TrendDetector.js src/trading-engine/HolderTrendDetector.js src/market-analysis/buy-point-snapshot.js` 为空
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 crate：`richer-fa`（**只依赖 `richer-core`**；依赖归属见 `docs/rust-migration/design/crate-dependency-adjudication.md`）
- 上游计划：`docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md` §4.F2 / §5.2(M1-T4c) / §6(M1-T4c) / §7 / §8；前序 spec：`M1-T4a-spec.md`、`M1-T4b-spec.md`；core 依赖 spec：`specs/richer-core/fa-pure-monitors.md` §4（swings）、`specs/richer-core/js-numeric.md`、`specs/richer-core/launch-price.md`
- 修订轮次：**r2（2026-12-24）** — 依据 `docs/rust-migration/gates/qa-m1-spec-review-T4b.md` B2（跨切片写点归属）同步：`_relPriceTrend` push/prune、动量纯函数、块收盘/涨跌链与 T4b block gap 归 T4b（T4c 只读 `_relPriceTrend`/`_relPriceTrendLastPruned`，只写 34.2e 回调族，`_relHighestPriceBnb/_relHighestAt`/`_postPeakReset` 信号仍归 T4c）；并依据 `docs/rust-migration/gates/qa-m1-spec-review-T4c.md`（NEEDS-FIX B1–B7 + §2.2 非阻断勘误）修订 `_holderDistinctBlocks`、trendCV 数值、floorLaunchPriceBnb 脚注、§6.12 子集/neededKeys 语义、§9.3 测试锚映射与 §9.1 Map 编码规则；80 键清单 sha256 不变（`62cec88441a81b71ebb77f8a1c331fa24687430a6f568c4907d21b866231fa86`）。
- 本地键数核对（2026-12-24，零 DB）：
  - plan §5.2 `M1-T4c` 列表 **80 键、去重后仍 80**，`sha256(sorted(keys).join("\n")) = 62cec88441a81b71ebb77f8a1c331fa24687430a6f568c4907d21b866231fa86`（与 plan §5.1 一致）；
  - `new FourMemeFactorAggregator({}).getFactorKeys()` 实测 490 键（全量 sha `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`），T4c 80 键 `missing = []`；
  - 空 state 下 T4c 80 键：**57 键显式在场（47 个 `null` + 10 个 `0`）+ 23 个渐进键缺席**（恰等于 `getFactorKeys` L2417–2424 显式补入的 23 键），见 §6.12。T4a+T4b+T4c 三片并集 = **200 键**（T4c 新增 57 个字面量键，另 23 渐进键已在 T4a 探针名单内）。
- 原则：**严格逐位复刻 JS 语义，不改任何策略含义**；发现 JS 古怪/历史遗留（如 holderTrend 事件缓冲 >64 且 ≤10 块时整环清空、Trend/HolderTrendDetector 的 `direction.passed` 为 `undefined` 使第二步永不拦截）默认同样严格复刻，并在 §9.6 标 `OPEN-QUESTION` 交 Lead/用户；只有会改变业务语义的修正才需升级用户。

---

## 1. 范围与切片边界

### 1.1 T4c 负责的 80 键（必须输出且逐键对拍；编号固定，§6 逐键表同编号）

1. `athVsFloorPct`
2. `athVsLaunchPct`
3. `currentVsFloorPct`
4. `currentVsLaunchPct`
5. `launchConstVsPct`
6. `launchMinVsFloorPct`
7. `minVsFirstPricePct`
8. `mcapFromPeakPct`
9. `launchMaxPullbackPct`
10. `launchPullbackN`
11. `minMcap180s`
12. `minMcap300s`
13. `minCurVs180sPct`
14. `minCurVs300sPct`
15. `relTrades180s`
16. `relTrades60s`
17. `priceVsMean180Pct`
18. `trendCV`
19. `trendConsecutiveDowns`
20. `trendDataPoints`
21. `trendDrawdownFromWindowHigh`
22. `trendMedianUp`
23. `trendPriceUp`
24. `trendRecentDownCount`
25. `trendRecentDownRatio`
26. `trendRiseRatio`
27. `trendSlope`
28. `trendStrengthScore`
29. `trendTotalReturn`
30. `holderTrendCV`
31. `holderTrendConsecutiveDecreases`
32. `holderTrendDataPoints`
33. `holderTrendDataPointsExSniper`
34. `holderTrendGrowthRatio`
35. `holderTrendHolderCountUp`
36. `holderTrendMedianUp`
37. `holderTrendRecent4RiseCount`
38. `holderTrendRecentDecreaseCount`
39. `holderTrendRecentDecreaseRatio`
40. `holderTrendRiseRatio`
41. `holderTrendSlope`
42. `holderTrendSlopeExSniper`
43. `holderTrendStrengthScore`
44. `holderFastDrawdownAbs`
45. `holderFastDrawdownDropBlocks`
46. `holderFastDrawdownHit`
47. `holderFastDrawdownReboundJump`
48. `holderFastDrawdownRecoveryBlocks`
49. `holderFastDrawdownRecoveryMs`
50. `holderRecent4BlockNetChange`
51. `rsi14Sec`
52. `rsi9Bar5mRt`
53. `riseConcentrationEndPct`
54. `riseConcentrationPct`
55. `riseLegAmplPct`
56. `riseLegSec`
57. `riseLegStartVsFirstPct`
58. `riseLegTailJumpSharePct`
59. `surgeStartSec`
60. `swingDirSwitchN`
61. `tradedBlkConcPct`
62. `fallLegDepthPct`
63. `fallLegDepthPctAfterEntry`
64. `fallLegDepthPctFlex`
65. `fallLegDepthPctFlexAfterEntry`
66. `fallLegMaxDrop3sPct`
67. `fallLegSec`
68. `fallLegSecAfterEntry`
69. `fallLegSecFlex`
70. `fallLegSecFlexAfterEntry`
71. `legGapRatioPct`
72. `legMaxGapSec`
73. `legPostGapBuyBnb`
74. `legPreGapBuyBnb`
75. `legPrePostBuyRatioPct`
76. `tradedBlkChg10Pct`
77. `tradedBlkChg20Pct`
78. `tradedBlkChg5Pct`
79. `tradedBlkCount`
80. `minMaxBlockSpan`

### 1.2 本片实现的方法 / 常量 / JS 行号

| 类别 | 方法 / 结构 | JS 行号 |
|---|---|---|
| 常量 | `SERIES_BUCKET_SEC=10`、`SERIES_MAX_POINTS=8`、`HOLDER_SERIES_MAX_POINTS=8`、`HOLDER_TREND_SKIP_SLOTS=4`、`TREND_SWING_PCT=5`、`FALL_DUMP_WINDOW_MS=3000`、`TREND_CONC_BUCKET_SEC=10`、`TREND_CONC_MIN_LEG_RISE_PCT=5`、`RISE_LEG_TAIL_WINDOW_MS=3000`、`TREND_SWITCH_WIN_SEC=300` | 107–149, 328–337 |
| 常量 | `HOLDER_HISTORY_RECENT_BLOCKS=4`、`HOLDER_FAST_DRAWDOWN_MIN_ABS=3`、`..._MAX_DROP_BLOCKS=3`、`..._MAX_RECOVERY_BLOCKS=4`、`..._MAX_RECOVERY_MS=2000`、`..._MIN_REBOUND_JUMP=5` | 1253–1258 |
| 常量/键组 | `_FLEX_FALL_FACTOR_KEYS`、`_RSI_FACTOR_KEYS`、`_TREND_FACTOR_KEYS`、`_HOLDER_TREND_FACTOR_KEYS`、`HOLDER_HISTORY_FACTOR_KEYS`、`_TREND_COG_FACTOR_KEYS`、`_WINDOW_FLOOR_FACTOR_KEYS` | 1177–1179, 1217, 1225–1276 |
| 纯函数 | `windowFloorStats`、`_dualWindowFloorStats` | 417–449, 461–517 |
| 纯函数/adapter | `_detectSwingsOnArr`、`_trendSwingsOf`（zigzag 核心经 `richer-core::fa_pure_monitors::swings`） | 671–708；core `detect_swings_core` |
| 外部类 | `TrendDetector`（`src/trading-engine/TrendDetector.js` 305 行）、`HolderTrendDetector`（`src/trading-engine/HolderTrendDetector.js` 361 行） | FA 构造 1557–1572；使用 11665/11688/11692/11725/11744/11749/11761 |
| 写点（价格段） | `_pushPriceSeriesPoint`（调用点 priceAccepted 内） | 5941–5951 / 2772 |
| 写点（价格段） | 回调累计 `_trendRunMaxPrice/_trendPullbackN/_trendMaxPullbackPct` | 2894–2902 |
| 写点（价格段） | RSI 秒收盘桶 `_secCurrent/_secCloses`、5m bar `_bar5mCurrent/_bar5mCloses` | 2988–3010 |
| 写点（价格段） | 可靠价峰值链 `_relHighestPriceBnb/_relHighestAt` + `_postPeak*` 清零与 `_postPeakReset` 信号 | 3012–3023 |
| 写点（钱包段） | holderTrend 桶/事件 + holderHistory 快照/defer 聚合（直推/defer 分支） | 4066–4074 |
| 状态机/构建 | `_pushHolderSeriesPoint`、`_recordHolderEvent`、`_rebuildHolderSeries` | 5963–6076 |
| 状态/构建 | `_recordHolderHistoryDirect`、`_recordHolderHistoryDeferred`、`_rebuildHolderHistory`、`_holderHistoryFactors` | 6082–6235 |
| 构建 helper | `_blockRiseLegFactors`、`_flexFallLegFactors`、`_trendCognitionFactors`、`_tradedBlockChgFactors` | 7433–7444, 7537–7606, 7608–8025, 8036–8056 |
| 构建 helper | `_rsi`（另有 `_median`/`_olsSlope` 死方法无调用方，见 §1.4） | 8757–8799 |
| 键探针 | `getFactorKeys` 显式补入 23 渐进键（11 trend + 12 holderTrend） | 2413–2429 |
| 读点 | `_buildFactorMap` 各键发射/组调用（见 §6/§7） | 9960–9971, 10033–10049, 10366–10398, 10712–10914, 11391, 11583–11584, 11655–11764, 11813–11816 |
| 依赖常量 | `_floorLaunchPriceBnb`/`_resolveLaunchPriceBnb`/`_perTokenLaunch`（T4a 已实现）；`_relPriceTrend/_relPriceTrendLastPruned`（T4b 写）；`_tradedBlockPrices/_tradedBlockCount`（T4a 写）；`_blockBuyAgg`（T4e 写，T4c 只读）；`_positions/_lastPositionKey`（T4f 写，T4c 只读） | — |

### 1.3 本片**不实现**（跨切片依赖；state 字段已在 T4a 预留）

| 归属 | 内容 | 与本片关系 |
|---|---|---|
| T4b（已 spec） | `_relPriceTrend.push`（L2861）、`_updateDipState` 调用点（T4g，L2863）、`_max5sRiseOfLast`/`_max10sDropOf`（L2886/L2888）、`_pruneRelPriceTrend`（L2889/6467–6484）、`_chgOfWindow`/`_reboundFromWindowLow`/`_priceMaSlopeOf`/`_scanRecentTicks`、**块收盘/涨跌链（L3029–3087）** | **T4c 只读 `_relPriceTrend` 与 `_relPriceTrendLastPruned`**；不重复实现、不改其 push/prune 语义（T4b spec §1.3/Q1 裁定）。**JS 固定交错序：`_relPriceTrend.push` → `_updateDipState` → `_tradedBlockPrices`(T4a) → `_max5sRisePct` → `_max10sDropPct` → `_pruneRelPriceTrend` → 本片回调族（34.2e，L2894–2902）**；本片不得在 push/prune 之外改写 `_relPriceTrend`。 |
| T4a（已实现） | `_tradedBlockPrices` 链/`_tradedBlockCount` 写点（L2870–2884）、`_relPriceBnb/_relFirstPriceBnb/_minRelPriceBnb/_firstBuyPriceBnb` 写点、`_perTokenLaunch`、`floorLaunchPriceBnb`、`_pruneRecentTicks/_pruneActivityEvents` 本体 | T4c 纯读并计算锚族/块窗族 |
| T4e | `_blockBuyAgg` 钱包段写点（L4146–4156，`{t,b,bnbB,wallets}`）、`_pruneBundleEvents` 对 `_blockBuyAgg` 的裁剪（L6313–6318） | `legGap*` 5 键原料；T4c 只读；独立对拍用 `patchTokenState` 种 `_blockBuyAgg`（§9.6 Q2） |
| T4f | `_positions` / `_lastPositionKey`、`setBuyState`/`clearBuyState`、`_MEGA_CAP_MCAP_BNB`/`tokenAgeAtMcap40Sec` 写点（L2748–2761 在价格段循环内，归属 T4f 键） | `fallLeg*AfterEntry` 4 键（及 flex 2 键）只读最新仓的 `buySignalAt`/`buyTime`/`buyPriceBnb`；独立对拍用 `patchTokenState` 种最小仓（同 T4b §8.1） |
| T4g | `_postPeakBuyBnb/_postPeakBuyCnt/_postPeakSmallBuyBnb08/_postPeakSmallBuyCnt10` 累计写点（L3092–3098）、`postPeakLiqPct` 等 | T4c 在 `_relHighestPriceBnb` 新峰处清零四计数器并产出 `_postPeakReset` 布尔信号供同 tick 后续 T4g 累计逻辑排除峰 tick（§5.3） |
| T4i | `_buildSubsetFactorMap`、`buildTriggerFactorMap(neededKeys≠null)`、`neededKeys` 慢路径键集/占位、热路径性能锁 | T4c helper 必须接受可选 `neededKeys` 集合，使 `_trendCognitionFactors` 等 helper 的 `_need` 门控与 JS 逐字一致。**验收分工（QA N9）**：T4c 验收 = 完整路径 + helper 的 `neededKeys` 逐位对拍（直接调用）；`_buildFactorMap` 慢路径/`_buildSubsetFactorMap` 子集路径接线与 `_test_backtest_trigger_factor_subset` B4 全量回归归 T4i（除非 Lead 把 T4i 并入本片）。 |
| 停用服务 | 叙事/GMGN 服务/OPB 分类器轨迹 | 本片无投影键；`_relHighestPriceUsd`（L2971–2973，`_maintainCls` 路径）不属 T4c 键，T4a/T4g 负责（T4c 写点顺序须留出该分支位置） |

> **排期前置（QA N10）**：`_relPriceTrend/_relPriceTrendLastPruned` 的 push/prune 与块链归 T4b，`get_factor_keys` 的 T4a+T4b+T4c=200 键也含 T4b 82 键。T4b Rust 落地前，T4c 独立验收用 `patchTokenState` 种 `_relPriceTrend`/`_blockBuyAgg`/`_positions` 做完整路径与 helper 对拍（§9.1/§9.2）；真实 tick 端到端 replay（`_test_uptrend_cognition_factors`/`_test_flex_fall_leg` 的 tick 构造路径）与 200 键 `get_factor_keys` 断言是 **T4b 落地后的集成门禁**（T4c+T4a 仅 118 键）。

### 1.4 plan 与 JS 实际核对偏差 / 澄清（已报告，指引实现）

1. **键集无偏差**：plan T4c 80 键与 JS `getFactorKeys()` 逐键一致，sha 一致；9 切片并集 490，与全量 sha 一致。
2. **纯函数/写点归属（T4b Q1 已裁 + QA T4b B2 同步）**：plan §4.F2/§6 原把 `_chgOfWindow`/`_reboundFromWindowLow`/`_max5sRiseOf*`/`_max10sDropOf`/`_priceMaSlopeOf`/`_pruneRelPriceTrend`（以及块收盘/涨跌链）列在 T4c 范围；T4b spec §1.3/Q1 已裁定：**`_relPriceTrend` push/prune、上述动量纯函数、块收盘/涨跌链（L3029–3087）与 block gap 全部归 T4b 实现**（`_relPriceTrend` 原料与 T4b 动量键直接依赖；T4e 用独立 `_blkCur` 不读 T4b 块链）。本 spec 同步：**T4c 不重写这些 helper/写点**，只消费 `_relPriceTrend` / `_relPriceTrendLastPruned`，并只写 L2894–2902 回调族（34.2e）。`windowFloorStats`/`_dualWindowFloorStats` 归 T4c（T4b 未认领，键在 T4c）。
3. **`_test_holder_series_rebuild.cjs` 不是 FA 测试**：它验证 `src/web/services/holder-series.js` + `/api/tokens/holder-series` + 前端图表（web 重建口径），plan §6 将其列在 T4c 测试清单属误标；T4c 只把其 A 节 FA 重放语义作为 `holderCount` 口径参考，不纳入 `richer-fa` 验收。`_test_price_series_rebuild.cjs` 同理（web 价格图，非 T4c）。
4. **Trend/HolderTrendDetector `direction.passed` 缺陷（JS 事实）**：两类的 `_confirmDirection` 返回 `{trendPriceUp,trendMedianUp,relativeSlope}` / `{holderCountUp,holderMedianUp,relativeSlope}`，**没有 `passed` 属性**；`_fourStepMethod` 的 `if (direction.passed < 2)` 比较 `undefined < 2 === false`，故**第二步永不拦截**；通过时 `detect()` 返回 `direction: undefined`（对象上存在该键、值为 `undefined`）。FA 只调 `_calculateCV/_confirmDirection/_calculateTrendStrength`，不受此分支影响；T4c 必须逐位复刻类行为（§3、§9.6 Q4）。
5. **`minSlopeThreshold` 为死参数**：两类构造器读取并默认（TrendDetector `?? 0.02`、注释却写 0.001；HolderTrendDetector `?? 0.01`），但类内无任何读取点，`updateConfig` 也不更新它。
6. **`_median`/`_olsSlope` 为 FA 死方法**：`FourMemeFactorAggregator.prototype._median`（L8757）/`_olsSlope`（L8764）在当前 FA/现役 `src/` **零调用方**（Detector 各自有私有 `_median`；历史临时脚本副本 `scripts/_tmp_baseline_fa.{js,cjs}` 内有同名实现/调用，非当前 FA）；T4c 可选移植为私有 helper 但不进任何键计算。
7. **`holderTrend` 渐进键缺席**：plan §4.F2 称「同门槛（`growthRatio` 族 ≥2 点、`slope/direction` 族 ≥4 点），缺键不发射」；实测空态 23 个渐进键缺席；`holderTrendDataPoints`/`holderTrendDataPointsExSniper`/`trendDataPoints` 恒存在（0）；`holderTrendRecent4RiseCount` 在 2–4 块时**显式 `null`**、0–1 块时缺席；`holderTrendSlopeExSniper` 仅 `exSniperCounts.length>=4` 时出现。§6 已逐键写死。
8. **`holderTrend` 事件缓冲裁剪 quirk（高危）**：`_recordHolderEvent` L5992–6000 `cutAt` 初始化为 `events.length`；当 `events.length>64` 且不同 block 数 ≤10（`HOLDER_SERIES_MAX_POINTS+2=10`）时循环不设 `cutAt`，随后 `events.splice(0, events.length)` **整环清空**（同一 block 连续 65 笔实测 `len=0`；5 块 65 笔亦 `len=0`）。严格复刻默认，标 §9.6 Q1 交 Lead/用户裁定。
9. **`holderHistory` 直接路径乱序插入用当前 `holderCount`**：`_recordHolderHistoryDirect` 乱序迟到块按块号插入/覆盖时写入的是「此刻」`state.holderCount`（非历史块末值），且非 defer 正常链序下不可达（见注释）；严格复刻并记录。
10. **`_recordHolderHistoryDeferred` 与 holderTrend 的 defer 写点条件不同**：holderTrend 事件为 `tokenAmount > 0 ? walletAddr : null`（token 量 0 也产占位行）；history defer 为 `if (walletAddr && tokenAmount > 0)` 才记 delta（但块记录总是创建）。§7.7 逐字写。
11. **`_holderSeries` 直接路径与 defer 路径互斥形态**：直接路径 `_pushHolderSeriesPoint` 覆盖写（无排序、blockNumber 缺失不推进；同块末笔覆盖、乱序块按到达序 append）；defer 路径 `_recordHolderEvent` + 构建时 `_rebuildHolderSeries` 排序重放（唯一序无关解）。`_holderSeriesDirty` 只由 defer 写点置真。
12. **`_flexFallLegFactors` 同块归并 quirk**：合并条件 `p.blk != null && last.blk === p.blk`；连续 `blk=null` 的点**不合并**（每点保留），非 null 同块保留最后一笔（§7.4）。
13. **`_trendCognitionFactors` 的 `_blockBuyAgg` 时间边界**：`bb.t >= legStartTs - 1 && bb.t <= now`（下界 -1ms 容差，上界受 `now` 约束）；`bb.bnbB || 0`。`legGap` 族在 `gapIdx<1` 时保持默认 0/0/null。
14. **`_trendRunMaxPrice` 写点归属**：T4a spec §1.4 点名 T4c `_relHighestPriceBnb/_relHighestAt` + `_postPeak*` 清零；T4b spec §1.3 item 3 明确 `_trendRunMaxPrice` 回调族归 T4c。本 spec 将两处（L2894–2902、L3012–3023）及 RSI 写点（L2988–3010）、`_pushPriceSeriesPoint` 调用点（L2772）列入 T4c §5。
15. **`_trendCognitionFactors` 早退分支仍读回调累计**：`arr.length<2 || sw.lastDir===null` 时只出 `launchPullbackN/launchMaxPullbackPct`（其余全 null），且 `dir==0` 整体下跌分支同样在 `fallLeg*` 算完后早退（`surgeStartSec/swingDirSwitchN/tradedBlkConcPct` 等保持 null）。见 §7.3。
16. **`riseConcentrationPct` 双路径**：`arr.length>64 && K>1` 的单趟桶化路径与原逐桶全扫在随机序列（含乱序 ts 扰动）下实测 Object.is 等价（`_test_fa_backtest_speedups` B1 120 组）；Rust 必须两条路径等价并保留原路径作为单测参考。
17. **`getFactorKeys` 探针副作用**：T4a 已按实测锁定（空实例 490/sha；preFilter 出窗 23 键 + skipped+1）；T4c 必须在空 state 完整构建中输出 57 个在场键、不把 23 渐进键强塞进构建输出（由 `getFactorKeys` 显式补）。

---

## 2. 输入 / 输出契约（T4c 视角）

### 2.1 tick 字段（T4c 新增/重点依赖；其余同 T4a §2.1）

| 字段 | T4c 读取规则 |
|---|---|
| `token_address` / `timestamp` | 同 T4a：空/`0`/缺 → `processTick` 返回 `null`；`ts` 用于全部时间窗、桶、腿龄、RSI 秒/5m 桶、holderHistory ts |
| `trade_type` | `isBuy = tick.trade_type === 'buy'`；`_trendRunMaxPrice` 与 `_relHighestPriceBnb` 写点**不看**买卖方向（任意可靠价/接受价），只有 T4g 峰后累计看 `isBuy` |
| `price_bnb` | `tick.price_bnb \|\| 0`；`>0` 且非 chainLate/outlier/尘（`bnb_amount >= fp.minPriceUpdateBnb`）才进可靠价链；`>0` 且非 chainLate/outlier 即进 `_priceSeries`（任意接受价轨） |
| `bnb_amount` | 尘门 `minPriceUpdateBnb` 判据；本片不消费金额累计（除 T4a 已写） |
| `token_amount` | holderTrend/history defer 写点的 `tokenAmount > 0` 条件与净 delta 量（正买负卖） |
| `block_number` | `Number(tick.block_number)` 或 `null`；holderTrend/History 写点仅当非 `null`；0 为合法块号 |
| `log_index` | T4c 不读（除 T4a 链序水位） |
| `sender_address` / `trader_address` | `walletAddr = sender \|\| trader \|\| null`（T4a）；holderTrend/history defer 写点 `wallet`（tokenAmount>0 才记） |

`opts` 同 T4a：`emitFactors !== false`、`deferWallet === true`。

### 2.2 时钟注入

- **所有 T4c 读点只消费 `buildFactorMap(state, now)` 的 `now_ms`**：腿龄 (`now - ts`)、`surgeStartSec`、`swingDirSwitchN`（`now - 300000`）、`legGap` 的 `bb.t <= now`、`legDur = now - legStartTs`、`mcap/anchors`（不由 now 计算价格但键值 as-of）、`_trendCognitionFactors` 无 `Date.now`。**禁止库内系统钟**。
- 写点只用 tick 的 `ts`（`timestamp`）作为时间锚；不调用墙钟。
- fixture 固定 `clock.nowMs`；`buildFactorMap` 必传 `now_ms: i64`（T4a Q3 已定）。

### 2.3 数值 / 舍入 / 空值约定

- 全部 IEEE-754 f64；整数计数用 i64 输出为 JS 数值。
- **舍入逐键**（T4c 全部 `parseFloat(x.toFixed(2))`，除注明外）：
  - `round2`：所有锚族百分比（`athVsFloorPct/athVsLaunchPct/currentVsFloorPct/currentVsLaunchPct/launchConstVsPct/launchMinVsFloorPct/minVsFirstPricePct/mcapFromPeakPct`）、`minCurVs180sPct/minCurVs300sPct/priceVsMean180Pct`、`riseLegSec/riseLegAmplPct/riseLegStartVsFirstPct/riseConcentrationPct/riseConcentrationEndPct/riseLegTailJumpSharePct/surgeStartSec/fallLegSec/fallLegDepthPct/fallLegSecAfterEntry/fallLegDepthPctAfterEntry/fallLegMaxDrop3sPct/tradedBlkConcPct/fallLegSecFlex/fallLegDepthPctFlex/fallLegSecFlexAfterEntry/fallLegDepthPctFlexAfterEntry/legMaxGapSec/legGapRatioPct/legPrePostBuyRatioPct/tradedBlkChg5Pct/tradedBlkChg10Pct/tradedBlkChg20Pct`。
  - `round4`：`legPreGapBuyBnb/legPostGapBuyBnb`（`parseFloat(pre.toFixed(4))`）。
  - **JS `Math.round(x*100)/100`（非 toFixed）**：仅写点 `_trendMaxPullbackPct` 更新（`Math.round(dd*100)/100`，dd≥0）；必须走 `richer_core::jsnum::round`。
  - **原始未舍入**：所有比值/评分（`trendTotalReturn/trendRiseRatio/trendCV/trendRecentDownRatio/trendDrawdownFromWindowHigh/trendSlope/trendStrengthScore`、`holderTrendGrowthRatio/.../StrengthScore`）、`holderFastDrawdown*`、`holderRecent4BlockNetChange`、RSI 两键、`minMcap180s/minMcap300s`（`min*totalSupply` 原始乘）、`launchPullbackN/launchMaxPullbackPct`（后者写点已舍）、`swingDirSwitchN/tradedBlkCount/minMaxBlockSpan`（整数）。
- 全部 `toFixed` 必须走 `richer_core::jsnum::to_fixed` + `parse_float`（不得用 Rust `format!`/`f64::round()`）；`jsnum::round` 用于 `Math.round`。
- **缺失 ≠ null**：23 个渐进键在阈值不足时**缺键**（Rust `FactorMap` 不插入），不能补 `null`；其余 57 键完整路径恒在场（空态值见 §6.12）。`neededKeys` 慢路径另有缺席/默认 quirk（§6.12）。
- **NaN/Infinity**：正常 fixture 输入有限；退化输入（如 det类 avgPrice=0）能产 NaN/Infinity，按 T4a §9.1 用 `$jsNumber` 编码；不得静默转 null。

### 2.4 顺序与结构

- `_relPriceTrend`：`Vec<RelPricePoint{ts,price,blk}>` 到达序（T4b 维护）；T4c 读点按数组序扫描（`arr[0]`、`arr[arr.length-1]`、逆扫等语义依赖数组序）。
- `_priceSeries`：`Vec<PriceSeriesPoint{bucket,price}>` 顺序（≤8）；`_holderSeries`：`Vec<HolderSeriesPoint{block,count}>`（≤8）。
- `_holderEvents`：`Vec<HolderEvent{block,wallet:Option<String>,buy,amt}>`；重建前 JS 会**原地稳定排序**（按 block 升序，同块保持到达序）→ Rust 用 `sort_by`（稳定）不得用不稳定排序。
- `_holderHistorySnapshots`：`Vec<HolderHistorySnap{block,count,ts:Option<i64>}>` 按 block 升序（直接路径保持；defer 重放排序后赋值）。
- `_holderHistoryBlocksMap`：`IndexMap<i64, HolderHistoryBlockRec{block,ts:Option<i64>,deltas:IndexMap<String,f64>}>`（插入序/deltas 插入序影响浮点累加与跨 0 判定）。
- `_secCloses`/`_bar5mCloses`：`Vec<f64>` 环形（超上限头删）；`_secCurrent`/`_bar5mCurrent`：`Option<{sec/bar:i64, close:f64}>`。
- `_blockBuyAgg`：`IndexMap<i64, BlockBuyAgg{t,b,bnbB,wallets:IndexSet<String>}>`（T4e 写；T4c 读时按 Map 插入序遍历再按 `t` 稳定升序排序）。
- `_positions`：T4f 生产写（T4b 为 `risePct5m` 定义最小 `PositionSeed{buyTime}` 种子类型，T4f 扩展字段不改形状）；T4c 只读最新仓（`state._lastPositionKey` 指向的 pos）的 `buySignalAt`/`buyTime`/`buyPriceBnb`（字段名与 T4b 最小种子兼容）。

### 2.5 两阶段喂食（defer）下的 T4c 差异

- **价格段（processTick，无论 defer 与否）**：
  - `priceAccepted` 分支：`_pushPriceSeriesPoint(state, ts)`（用 `currentPriceBnb`；**只认任意接受价**，与 defer 无关；直推/defer 都恰一次）。
  - `priceReliable` 分支：`_relPriceTrend.push`（T4b，L2861）→ `_updateDipState`（T4g，L2863）→ `_tradedBlockPrices` 链（T4a，L2870–2884）→ `_max5sRisePct`/`_max10sDropPct`/`_pruneRelPriceTrend`（T4b，L2886–2889）→ `_trendRunMaxPrice` 回调累计（T4c，L2894–2902）→ RSI 秒/5m 桶（T4c）→ `_relHighestPriceBnb/_relHighestAt` + `_postPeak*` 清零（T4c）→ 块收盘/涨跌链（T4b，L3029–3087）。这些在价格段 emit 时即最新；defer 价格段 emit 已含。
- **钱包段（`_applyWalletAggregation`，defer 时在 `applyWalletTick` 才跑）**：holderTrend 桶/事件 + holderHistory 快照/defer 聚合（L4066–4074）依赖真 sender 与 `holderCount`；因此 `processTick(deferWallet=true)` 首次 emit 的 holderTrend/history `holderTrendDataPoints` 等仍为上一条（尚无当前 tick）；`applyWalletTick` 补喂后 emit 更新。直推路径在 `processTick` 内（L2718）先跑钱包段、后跑价格段后半——`holderTrend` 写点用当前 tick 的 `holderCount`，而 `_priceSeries` 在价格段用当前 `currentPriceBnb`；顺序见 §5。
- **乱序回推**：holderTrend 通过 `_holderEvents` 缓冲 + `_rebuildHolderSeries` 重放，与回推序无关（`_test_holder_trend_slot_series` E6、`_test_mm_holder_history_gates` C2）；holderHistory defer 通过块号 Map + 升序重放与回推序无关；`_priceSeries`/`_relPriceTrend`/`_tradedBlockPrices`/`_relHighest` 只在价格段按 WSS/链序更新，不受钱包段乱序影响。
- **恰计一次**：T4c 写点全部挂在价格段（每 tick 一次，defer 不重复）或钱包段（直推/defer 各一次，defer 两段不重复）；`_relPriceTrend`/`_tradedBlockPrices` 属 T4b/T4a 同契约。

---

## 3. TrendDetector / HolderTrendDetector 完整类行为

> 归属：`richer-fa` 私有模块（`trend_detector.rs` / `holder_trend_detector.rs`）；零 I/O、零时钟、零依赖。JS 类包含 `detect`、`_fourStepMethod`、`_calculateCV`、`_calculateLinearRegressionSlope`、`_median`、`_confirmDirection`、`_calculateTrendStrength`、`updateConfig`（Holder 另有 `calculateDecreaseStats`）。FA 只调用 `_calculateCV` / `_confirmDirection` / `_calculateTrendStrength`（不调 `detect`/`updateConfig`），但类必须完整迁移（未来消费者/对拍/测试）。

### 3.1 构造参数与默认值 / 归一化（JS L16–24 / L17–25）

| 字段 | TrendDetector | HolderTrendDetector | 归一化 |
|---|---|---|---|
| `minDataPoints` | `config.minDataPoints \|\| 6` | 同 | **falsy 回落**（0/`NaN`/`null`/`undefined`/`''` → 6） |
| `maxDataPoints` | `config.maxDataPoints \|\| Infinity` | 同 | 0/`NaN`/`null`/`undefined` → `Infinity`；负值保留（真值） |
| `cvThreshold` | `config.cvThreshold ?? 0.005` | `?? 0.02` | nullish 才回落；0 保留 |
| `scoreThreshold` | `config.scoreThreshold ?? 30` | 同 | 0 保留 |
| `totalReturnThreshold` | `config.totalReturnThreshold ?? 5` | — | 0 保留 |
| `growthRatioThreshold` | — | `config.growthRatioThreshold ?? 3` | 0 保留 |
| `riseRatioThreshold` | `config.riseRatioThreshold ?? 0.5` | 同 | 0 保留 |
| `minSlopeThreshold` | `config.minSlopeThreshold ?? 0.02`（**死字段，类内零读取**） | `?? 0.01`（**死字段**） | 0 保留 |

- FA 构造（L1557–1572）：
  - `TrendDetector({minDataPoints:6, maxDataPoints:Infinity, cvThreshold:0.005, scoreThreshold:30, totalReturnThreshold:5, riseRatioThreshold:0.5})` → `minSlopeThreshold` 默认 0.02；
  - `HolderTrendDetector({minDataPoints:6, maxDataPoints:Infinity, cvThreshold:0.02, scoreThreshold:30, growthRatioThreshold:3, riseRatioThreshold:0.5})` → `minSlopeThreshold` 默认 0.01。
- `updateConfig(config)`（L295–302 / L351–358）：仅 `!== undefined` 才写（`null` 会写入！与构造器 `??` 不同）；两类各更新 6 个字段：Trend = `minDataPoints/maxDataPoints/cvThreshold/scoreThreshold/totalReturnThreshold/riseRatioThreshold`；Holder = 同构把 `totalReturnThreshold` 换成 `growthRatioThreshold`；**两类都不更新 `minSlopeThreshold`**；返回 `undefined`。

### 3.2 公共算法（两类的数值逐字相同，只有命名/阈值/评分系数/第四步指标不同）

**`_calculateCV(arr)`**：
```
n = arr.length; if n < 2 return 0
mean = Σ arr[i] / n            // 顺序遍历累加
if mean === 0 return 0
variance = Σ Math.pow(arr[i] - mean, 2) / n
stdDev = Math.sqrt(variance)
return stdDev / mean
```
（注：总体方差 ÷n，不是 ÷(n-1)；`Math.pow(x,2)`。）

**`_calculateLinearRegressionSlope(arr)`**：
```
n = arr.length; if n < 2 return 0
sumX = (n-1)*n/2
sumY = Σ arr[i]
sumXY = Σ i*arr[i]            // i 从 0 起，顺序累加
sumX2 = (n-1)*n*(2*n-1)/6
denominator = n*sumX2 - sumX*sumX
if denominator === 0 return 0
return (n*sumXY - sumX*sumY) / denominator
```
（x 轴=下标 0..n-1 等距。浮点累加顺序即求和顺序；Rust 按同一循环序。）

**`_median(arr)`**：复制后 `sort((a,b)=>a-b)` 数值升序；`mid = Math.floor(len/2)`；奇数 `sorted[mid]`；偶数 `(sorted[mid-1]+sorted[mid])/2`。（空数组：`sorted[-1]`/`sorted[0]` 为 undefined → 返回 `NaN`（不抛异常）；调用方保证 len≥2；fixture 不喂空数组。）

**`_confirmDirection(arr)`**（Trend 返回 `trendPriceUp/trendMedianUp/relativeSlope`；Holder 返回 `holderCountUp/holderMedianUp/relativeSlope`，数值逻辑同构）：
```
if arr.length < 4 return {up:0, medianUp:0, relativeSlope:0}
recent = arr.slice(-8)                       // maxPoints=8 固定窗口
n = recent.length
slope = _calculateLinearRegressionSlope(recent)
avg = Σ recent[i] / n
relativeSlope = avg > 0 ? slope / avg : 0
up = recent[n-1] > recent[0] ? 1 : 0
mid = Math.floor(n/2)
firstHalfMedian = _median(recent.slice(0, mid))
secondHalfMedian = _median(recent.slice(mid))
medianUp = secondHalfMedian > firstHalfMedian ? 1 : 0
return {up, medianUp, relativeSlope}
```
- 门槛：**≥4 点出方向/slope**；>8 点只取最近 8 点；`maxPoints=8` 与 FA `HOLDER_SERIES_MAX_POINTS=8` 强耦合（`_test_holder_trend_slot_series` C6 源码锁要求两处 `maxPoints=8`）。
- 注意 `holderCount` 序列为整数；`avg > 0` 才做除，全 0 序列 `relativeSlope=0`。

**`_calculateTrendStrength(arr)`**：
```
if arr.length < 4 return {score:0, details:{}}
recent = arr.slice(-8); n = recent.length
avg = Σ recent[i] / n
slope = _calculateLinearRegressionSlope(recent)
normalizedSlope = (slope / avg) * 100              // avg=0 → ±Infinity/NaN（JS 原样，无守卫）
第一/末值指标: Trend: totalReturn = ((recent[n-1] - recent[0]) / recent[0]) * 100
               Holder: growthRatio = ((recent[n-1] - recent[0]) / recent[0]) * 100
riseCount = #{i ∈ 1..n-1 : recent[i] > recent[i-1]}   // 严格 >
riseRatio = riseCount / (n - 1)
cv = _calculateCV(recent)
slopeScore     = Math.min(Math.abs(normalizedSlope) * K_slope, 100)   // Trend 1000 / Holder 500
returnScore    = Math.min(Math.abs(metric) * K_metric, 100)           // Trend totalReturn*10 / Holder growthRatio*20
consistencyScore = riseRatio * 100
stabilityScore = Math.max((1 - cv * K_cv) * 100, 0)                   // Trend cv*10 / Holder cv*20
directionMultiplier: metric < 0 → 0.3 ; metric === 0 → 0.1 ; else 1
score = (slopeScore*0.3 + returnScore*0.3 + consistencyScore*0.2 + stabilityScore*0.2) * directionMultiplier
return { score, details:{ normalizedSlope, metric, riseRatio, cv } }   // Trend metric 键名 totalReturn；Holder 键名 growthRatio
```
- 无舍入（原始 double）。NaN 传播如 JS（`Math.min(NaN,100)`→NaN；`Math.max(NaN,0)`→NaN）。

### 3.3 `_fourStepMethod(arr)`（L80–137 / L81–138）

```
step1: cv = _calculateCV(arr)
       if (cv <= cvThreshold) return {passed:false, step:1, details:{cv}}
step2: direction = _confirmDirection(arr)
       if (direction.passed < 2) return {passed:false, step:2, details:{cv, direction: direction.passed}}
       // ★JS 事实：direction.passed 不存在（undefined）→ undefined < 2 === false → 永不拦截；
       //   details.direction === undefined
step3: strength = _calculateTrendStrength(arr)
       if (strength.score < scoreThreshold) return {passed:false, step:3, details:{cv, direction: undefined, score: strength.score}}
step4: if (metric <= metricThreshold || riseRatio <= riseRatioThreshold)
         return {passed:false, step:4, details:{cv, direction: undefined, score, metric, riseRatio}}
       return {passed:true, details:{cv, direction: undefined, score, metric, riseRatio}}
```
- Trend `metric = strength.details.totalReturn`，阈值 `totalReturnThreshold`（`<=` 拦）；Holder `metric = growthRatio`，阈值 `growthRatioThreshold`（`<=` 拦）。
- 边界：`cv === cvThreshold` → 拦（step1）；`score === scoreThreshold` → 通过 step3（仅 `<` 拦）；`metric === threshold` 或 `riseRatio === riseRatioThreshold` → 拦 step4（`<=` 拦，需严格大于）。

### 3.4 `detect(prices)`（L31–73 / L32–74）

```
if (!prices || prices.length < minDataPoints) return {passed:false, reason:'insufficient_data', dataPoints: prices?.length || 0}
   // !prices 对 null/undefined/false/0/'' 为真；dataPoints：prices?.length || 0（0/NaN→0）
maxCheck = Math.min(maxDataPoints, prices.length)
for dp = minDataPoints; dp <= maxCheck; dp++:
   result = _fourStepMethod(prices.slice(0, dp))
   if result.passed return {passed:true, firstPassPoint:dp, score: result.details.score,
       totalReturn/growthRatio: result.details.metric, riseRatio, cv, direction: result.details.direction /* undefined */ }
lastResult = _fourStepMethod(prices.slice(0, maxCheck))
return {passed:false, reason:'not_passed', dataPoints:maxCheck, lastStep:lastResult.step,
   score: lastResult.details?.score || 0, metric: lastResult.details?.metric || 0, riseRatio: ||0, cv: ||0, direction: ||0}
```
- 关键语义：滑动前缀从 `minDataPoints` 到 `maxCheck`（含端）；首个通过即返回，`firstPassPoint=dp`；循环耗尽后对 `slice(0,maxCheck)` 再评一次作调试信息（`lastStep`/`score` 等用 `||0` 归零）。
- `maxCheck < minDataPoints`（如 `maxDataPoints` 配置为小于 `minDataPoints` 的正数）：循环不跑；仍对 `slice(0,maxCheck)` 评测并返回（可能 `lastStep=1`；`dataPoints=maxCheck`）。
- **通过返回对象的 `direction` 键存在且值为 `undefined`**（非 0；JSON stringify 会省略；fixture 编码用 `$jsUndefined`/按 harness 捕获）。
- `minSlopeThreshold` 不参与任何判断。

**Node 实测锚（fixture 必含）**：
- 默认 Trend 配置：`_calculateCV([1,2,3,4,5,6]) = 0.48795003647426655`；`_confirmDirection([1..6]) = {trendPriceUp:1, trendMedianUp:1, relativeSlope:0.2857142857142857}`；`_calculateTrendStrength([1..6]) = {score:80, details:{normalizedSlope:28.57142857142857,totalReturn:500,riseRatio:1,cv:0.48795003647426655}}`；`detect([1..8]) = {passed:true, firstPassPoint:6, score:80, totalReturn:500, riseRatio:1, cv:0.48795003647426655, direction:undefined}`；`detect([1..6])` 同（firstPassPoint 6）；`detect([1,1,1,1,1,1]) = {passed:false, reason:'not_passed', dataPoints:6, lastStep:1, score:0, totalReturn:0, riseRatio:0, cv:0, direction:0}`；`detect([1,2,3]) = {passed:false, reason:'insufficient_data', dataPoints:3}`；`detect(null)= {passed:false, reason:'insufficient_data', dataPoints:0}`。
- 默认 Holder 配置：`_calculateCV([1..6])` 同上；`_confirmDirection([1..6])={holderCountUp:1,holderMedianUp:1,relativeSlope:0.2857142857142857}`；`_calculateTrendStrength([1..6])={score:80, details:{normalizedSlope:28.57142857142857,growthRatio:500,riseRatio:1,cv:0.48795003647426655}}`；`detect([1..8])` 通过 `firstPassPoint:6, growthRatio:500, direction:undefined`。

### 3.5 `calculateDecreaseStats(holderCounts)`（HolderTrendDetector L298–346；FA 不调用，但类必须完整）

```
if (!holderCounts || holderCounts.length < 2) return {decreaseCount:0, decreaseRatio:0, consecutiveDecreases:0, recentDecreaseCount:0, recentDecreaseRatio:0}
n = holderCounts.length; checkSize = Math.min(5, n)
decreaseCount = 0; maxConsecutive = 0; cur = 0
for i=1..n-1: if counts[i] < counts[i-1] { decreaseCount++; cur++; maxConsecutive=max(maxConsecutive,cur) } else cur=0
decreaseRatio = decreaseCount / (n-1)
recent = counts.slice(-checkSize); recentDecreaseCount = #{i∈1..recent.length-1: recent[i] < recent[i-1]}
recentDecreaseRatio = recentDecreaseCount / Math.max(1, recent.length-1)
return {decreaseCount, decreaseRatio, consecutiveDecreases:maxConsecutive, recentDecreaseCount, recentDecreaseRatio}
```
实测 `[1,2,3,2,1,0]` → `{decreaseCount:3, decreaseRatio:0.6, consecutiveDecreases:3, recentDecreaseCount:3, recentDecreaseRatio:0.75}`；`[3]` → 全 0。

### 3.6 与 FA 的交互（只读 helper，不改任何状态）

- `trendCV = this._trendDetector._calculateCV(prices)`；
- `trendPriceUp/trendMedianUp/trendSlope = _confirmDirection(prices)` 的字段（`trendSlope = relativeSlope || 0`）；
- `trendStrengthScore = _calculateTrendStrength(prices).score`；
- `holderTrendCV = this._holderTrendDetector._calculateCV(holderCounts)`；`holderTrendSlopeExSniper = _confirmDirection(exSniperCounts).relativeSlope || 0`；`holderTrendHolderCountUp/MedianUp/Slope/StrengthScore` 同款。
- `prices`/`holderCounts` 长度分别 ≤8（`SERIES_MAX_POINTS=8` / `HOLDER_SERIES_MAX_POINTS=8`），因此类内部的 `slice(-8)` 对 FA 调用恒等价于全数组；但类级测试须覆盖 >8 输入（`detect` 等）。

---

## 4. swings core 复用与 FA 适配

- **算法核心零复制**：直接调用 `richer_core::fa_pure_monitors::swings::detect_swings_core(points: &[(f64,f64)], thr_pct: f64) -> SwingCoreResult`（见 `specs/richer-core/fa-pure-monitors.md` §4.4；`points` 顺序=输入数组顺序，不排序；比较/阈值/`toFixed(2)` 舍入/`ext_index` 规则全由 core 保证）。
- **FA 适配器 `_detectSwingsOnArr(arr, thrPct)`（JS L671–704）**：
  1. `if (!arr || arr.length < 2) return { points: [], legs: [], lastDir: null, ext: null }`（空/缺/1 点 → 空结构；`lastDir` 用 `null`，core 为 `None`）。
  2. 输入映射：`(arr[i].ts, arr[i].price)` → core `(dt, price)`；忽略/丢弃附加键（`blk`）。
  3. 输出：
     - `points`: `Vec<{dt, price, kind:'high'|'low'}>`（直接来自 core；注意 FA 后续代码读 `p.dt`/`p.price`/`p.kind`）；
     - `legs`: `Vec<{fromDt, toDt, amplPct}>`（core；`amplPct` 已 `+(((seq[i].price / seq[i-1].price) - 1) * 100).toFixed(2)` 语义）；
     - `lastDir`: `Option<i32>`（`arr.length>=2` 时 `Some(0|1|-1)`；否则 `None` 对应 JS `null`）；
     - `ext`: `Some((arr[ext_index].ts, arr[ext_index].price))` 映射为 FA 形状 `{dt, priceBnb}`（**仅两键**，不得保留 `blk`）；`None` → `null`。严禁用 `(dt,price)` 反查数组（core `ext_index` 是唯一来源）。
  4. 记录：core 已锁定 `f64_100_106_100_7_thr5`（`-4.999999999999989 > -5` 不确认）、同阈值峰优先、重复 `(dt,price)` ext_index 取后、扩展字段丢弃等；FA 适配器单测/对拍引用 `fa-pure-monitors.json` 的 `swings_fa_adapter_*` 用例 + `_test_uptrend_cognition_factors` E7c 随机对拍。
- `_trendSwingsOf(arr) = _detectSwingsOnArr(arr, TREND_SWING_PCT=5)`（L706–708）。
- `_flexFallLegFactors` 用同一适配器但阈值 `swingPct = (typeof fp.flexFallSwingPct === 'number' && Number.isFinite(fp.flexFallSwingPct) && fp.flexFallSwingPct > 0) ? fp.flexFallSwingPct : 8`（L7556–7557；非 number/NaN/Inf/≤0/缺 → 8）。
- 性能：FA 热路径用 typed `Vec<RelPricePoint>` 直接构造 `(ts,price)` 切片调用 `detect_swings_core`，不构建 JSON `Value`；`detect_swings_fa_value` 仅 fixture/JS 值层入口使用。两次调用各自独立（`_trendCognitionFactors` 用原始 `arr`；`_flexFallLegFactors` 用同块归并后的 `blkArr`——`p.blk != null && last.blk === p.blk` 替换末点、连续 `blk=null` 不合并，见 §7.4；不是同一 `arr`）。不要把其中一个的结果缓存复用给另一个（阈值可不同：5 vs flexFallSwingPct；禁止共享）。

---

## 5. TokenState 字段与写点（T4c 写 / 读）

> T4a `state.rs` 已预留全部字段（`Vec<Value>` 占位）；T4b/T4c 应把本片用到的占位替换为强类型结构并保持编码兼容（T4a/T4b 测试不得回退）。下表字段名 JS 原名 + Rust snake_case 建议。

### 5.1 字段清单与初值（`_createEmptyState` JS L5295–5720）

| JS 字段 | 初值 | T4c 读写 | 备注 |
|---|---|---|---|
| `_priceSeries` | `[]` | T4c 写（`_pushPriceSeriesPoint`）/读（trend*） | `Vec<{bucket:i64,price:f64}>`；≤8 |
| `_relPriceTrend` | `[]` | **T4b 写**；T4c 纯读 | `Vec<{ts,price,blk:Option<i64>}>`；T4b `_relPriceTrendLastPruned` 同 |
| `_relPriceTrendLastPruned` | `null` | **T4b 写**；T4c 读（`_dualWindowFloorStats`） | `Option<{ts,price}>` |
| `_tradedBlockPrices` / `_tradedBlockCount` | `[]` / `0` | **T4a 写**；T4c 读（`tradedBlkChg*`/`tradedBlkConcPct`/`minMaxBlockSpan`） | 链保留最近 40（>60 裁） |
| `_trendRunMaxPrice` | `0` | T4c 写（L2894–2902） | 回调族运行峰 |
| `_trendPullbackN` | `0` | T4c 写 | 单调累计 |
| `_trendMaxPullbackPct` | `0` | T4c 写 | `Math.round(dd*100)/100` |
| `_relHighestPriceBnb` | `0` | T4c 写（L3014–3016） | 可靠价全时峰 |
| `_relHighestAt` | `0` | T4c 写 | 首次达峰 ts（严格 `>` 才更新） |
| `_postPeakBuyBnb/_postPeakBuyCnt/_postPeakSmallBuyBnb08/_postPeakSmallBuyCnt10` | `0/0/0/0` | **T4c 只清零**（L3018–3021）；T4g 累计 | 新峰 tick 清零；`_postPeakReset` 信号同 tick 排除累计 |
| `_secCurrent` | `null` | T4c 写（L2989–2997） | `Option<{sec:i64,close:f64}>` |
| `_secCloses` | `[]` | T4c 写 | 环形上限 `fp.secRsiMaxBars`（默认 60） |
| `_bar5mCurrent` | `null` | T4c 写（L3002–3009） | `Option<{bar:i64,close:f64}>` |
| `_bar5mCloses` | `[]` | T4c 写 | 环形上限 `fp.bar5mRsiMaxBars`（默认 30） |
| `_holderSeries` | `[]` | T4c 写（直接 push / defer rebuild） | `Vec<{block:i64,count:i64}>`；≤8 |
| `_holderExSniperStartBlock` | `null` | T4c 写（write-once，两条路径） | 第 5 个不同 block（`SKIP_SLOTS+1`） |
| `_holderDistinctBlocks` | `0` | T4c 写（仅直接路径） | **每次新块（含边界定型后）均自增**；`===5` 时 write-once 写 `_holderExSniperStartBlock`，之后计数继续增加但不再使用；实测 9 不同块 → `_holderDistinctBlocks=9`、`startBlock=104`、`series=8`（QA B1） |
| `_holderEvents` | `[]` | T4c 写（defer）/读（rebuild） | `Vec<{block,wallet:Option<String>,buy:bool,amt:f64}>` |
| `_holderSeriesDirty` | `false` | T4c 写 | 只 defer 写点置 true；build 消费后 false |
| `_holderHistorySnapshots` | `[]` | T4c 写（直接）/读（factors） | `Vec<{block,count,ts:Option<i64>}>` |
| `_holderHistoryBlocksMap` | `null` | T4c 写（defer） | `Option<IndexMap<i64,{block,ts,deltas:IndexMap<String,f64>}>>` |
| `_holderHistoryDirty` | `false` | T4c 写 | |
| `_holderHistoryDeferred` | `false` | T4c 写（两条路径各自置 false/true） | |
| `_blockBuyAgg` | `Map()` | **T4e 写**；T4c 读（`legGap*`） | 元素 `{t,b,bnbB,wallets}`；`bb.t`=该块首笔买单 tick ts |
| `_positions` / `_lastPositionKey` | `Map()` / `null` | **T4f 写**；T4c 读（AfterEntry 键） | 只读 `buySignalAt ?? buyTime ?? null`、`buyPriceBnb` |

### 5.2 写点①：`processTick` priceAccepted 分支 → `_pushPriceSeriesPoint(state, ts)`（JS L2772；方法 L5941–5951）

```
// 位于 priceAccepted 块末尾（在 currentPriceBnb/lastPriceAt/highestPriceBnb 更新与 positions 峰推进之后：
// JS L2736–2772 整块都在 `if (!chainLate && priceBnb > 0 && !priceOutlier)` 内）
_pushPriceSeriesPoint(state, ts):
    bucket = Math.floor(ts / 1000 / SERIES_BUCKET_SEC)          // SERIES_BUCKET_SEC=10；JS 整数除法先 /1000 再 /10 再 floor
    last = state._priceSeries[last]
    if last && last.bucket === bucket:
        last.price = state.currentPriceBnb                      // 同桶后写覆盖（末笔接受价）
    else:
        state._priceSeries.push({bucket, price: state.currentPriceBnb})
        if len > SERIES_MAX_POINTS(8): shift()
```
- 只认 `priceAccepted`（`!chainLate && priceBnb>0 && !priceOutlier`）；**尘 tick（`bnb_amount < minPriceUpdateBnb`）若过 outlier/xt 仍会进 `_priceSeries`**（它不属价格接受门；这与 `_relPriceTrend` 可靠价不同，fixture 必测）。
- 使用 `state.currentPriceBnb`（刚更新为本笔价格）。
- Rust 插入位置：`process_tick.rs` Step 32 接受分支内，`highest_price_bnb` 更新之后（positions 峰推进与 pending fire 峰在 T4f 插入时须位于本调用**之前**，保持 JS L2748–2771 序）。

### 5.3 写点②：`processTick` priceReliable 分支（JS L2894–2902, L2988–3010, L3012–3023）

全部位于 `if (priceReliable)` 块（`priceReliable = !chainLate && priceBnb>0 && !priceOutlier && bnbAmount >= fp.minPriceUpdateBnb`，L2697）。JS 块内顺序（T4c 相关相对位置）：

```
(a) _relPriceTrend.push({ts, price: priceBnb, blk: blockNumber})           // T4b L2861（前置）
    _updateDipState(state, ts, priceBnb)                                    // T4g L2863（前置；T4c 留位）
(b) _tradedBlockPrices 链更新                                              // T4a L2870–2884
(c) T4b: _max5sRisePct/_max10sDropPct、_pruneRelPriceTrend(state, ts)      // T4b L2886–2889
(d) T4c 回调族（L2894–2902）：
    if state._trendRunMaxPrice > 0 && priceBnb < state._trendRunMaxPrice:
        dd = ((state._trendRunMaxPrice - priceBnb) / state._trendRunMaxPrice) * 100
        if dd >= TREND_SWING_PCT(5):
            state._trendPullbackN++
            if dd > state._trendMaxPullbackPct:
                state._trendMaxPullbackPct = Math.round(dd * 100) / 100     // JS Math.round（非 toFixed）
            state._trendRunMaxPrice = priceBnb
    if priceBnb > state._trendRunMaxPrice:
        state._trendRunMaxPrice = priceBnb
(e) smartBot/famous/smart 等名单写点（T4d）、_maintainCls 的 `_relHighestPriceUsd`（L2971–2973；T4a/T4g 保留位置）
(f) T4c RSI 秒桶（L2988–2997）：
    _sec = Math.floor(ts / 1000)
    if state._secCurrent === null: state._secCurrent = {sec:_sec, close:priceBnb}
    else if _sec > state._secCurrent.sec:
        state._secCloses.push(state._secCurrent.close)
        if len > fp.secRsiMaxBars: shift()
        state._secCurrent = {sec:_sec, close:priceBnb}
    else if _sec === state._secCurrent.sec:
        state._secCurrent.close = priceBnb                                  // 同秒末笔覆盖
    // 注意：_sec < _secCurrent.sec（乱序回退秒）三支都不进（忽略，不覆盖不回退）
(g) T4c 5m bar（L3001–3010）：
    _bar5m = Math.floor(_sec / 300)
    if state._bar5mCurrent === null: state._bar5mCurrent = {bar:_bar5m, close:priceBnb}
    else if _bar5m > state._bar5mCurrent.bar:
        state._bar5mCloses.push(state._bar5mCurrent.close)
        if len > fp.bar5mRsiMaxBars: shift()
        state._bar5mCurrent = {bar:_bar5m, close:priceBnb}
    else if _bar5m === state._bar5mCurrent.bar:
        state._bar5mCurrent.close = priceBnb
    // 注：此处复用 (f) 的 _sec；bar 比较同款「小于忽略」
(h) T4c 可靠价峰值链（L3014–3023）：
    if priceBnb > state._relHighestPriceBnb:
        state._relHighestPriceBnb = priceBnb
        state._relHighestAt = ts
        state._postPeakBuyBnb = 0; state._postPeakBuyCnt = 0
        state._postPeakSmallBuyBnb08 = 0; state._postPeakSmallBuyCnt10 = 0
        _postPeakReset = true                                              // 本 tick 局部信号
(i) pending fire 峰（T4f L3025–3027）、块收盘链（T4b L3029–3087）、T4g 峰后累计（L3092–3098；须收到 `_postPeakReset`）
```
- 秒桶只在 `priceReliable` 写；空秒**不产生**收盘（下一笔 ts 秒 > 当前秒才闭合一次，跨多秒也只 push 一个 close）→ Wilder RSI 的序列是「有可靠价的秒」的收盘序列（不是等距全秒）。
- `_sec === state._secCurrent.sec` 同秒覆盖；`_sec < current.sec`（回退）**不更新**任何桶（保当前）。
- `MA5m` 同理：`_bar5m` 用 `Math.floor(_sec/300)`（整秒→5 分钟桶）。
- `_postPeakReset` 必须作为同 tick 后续 hook 的返回信号/局部变量传给 T4g 块（L3092 条件 `!_postPeakReset`）；T4c 负责清零 4 个 `_postPeak*` 计数器与产生信号。
- Rust 插入位置：`process_tick.rs` Step 34 内。现有 T4a 在 Step 34 先写 `_traded_block_prices` 并**未留** T4b/T4c 槽位；须按 JS 顺序插入 T4b `_rel_price_trend.push`/max5s/prune（若 T4b 未落地则先留空槽）→ T4c (d) 回调族 → T4b/T4d 名单写点位置（已有 T4a 骨架之外）→ T4c RSI (f)(g) → T4c 峰链 (h) → T4b 块收盘链 → T4g 峰后。**不得调换 (h) 与 (i) 的相对顺序。**

### 5.4 写点③：`_applyWalletAggregation` 钱包段（JS L4061–4074；直推/defer 分派）

位置：在 `_walletNetTokens` 更新、`holderCount`/`holderCountExDust` 跨 0 维护（L3788–3870）**之后**、`_activityEvents.push`（L4090）之前（JS 当前代码位置 L4066–4074；注意 L4066 之前还有 T4d 写点，T4c 只插本段）：

```
if blockNumber !== null:
    if vars.deferred === true:
        _recordHolderEvent(state, blockNumber,
                           tokenAmount > 0 ? walletAddr : null, isBuy, tokenAmount)
        _recordHolderHistoryDeferred(state, blockNumber, tick.timestamp, walletAddr, isBuy, tokenAmount)
    else:
        _pushHolderSeriesPoint(state, blockNumber)
        _recordHolderHistoryDirect(state, blockNumber, tick.timestamp)
```
- **`_pushHolderSeriesPoint` 用更新后的 `state.holderCount`**（本 tick 钱包净持仓变化已计入）。
- 直推路径（`processTick` 非 defer）在价格段中段（JS L2718）调用 → 本 tick 的 holder 快照在 `_priceSeries` 之前写入；defer 路径在 `applyWalletTick` 调用（价格段之后）。
- `blockNumber===null` 时两段都不写（不造兜底桶）。
- 即使 `price_bnb=0`/outlier/chainLate/尘（价格臂不推进）也照写（解耦；`_test_holder_trend_slot_series` A6）。
- Rust 插入位置：`wallet.rs::apply_wallet_aggregation` 在 holder_count 更新块之后、`_activity_events` 写点（T4b）之前；`vars.deferred` 已有字段。

### 5.5 写点④：构造期把两个检测器实例挂到 `FactorAggregator`

- Rust `FactorAggregator` 新增字段 `trend_detector: TrendDetector`、`holder_trend_detector: HolderTrendDetector`，`with_logger` 按 §3.1 参数初始化（与 JS L1557–1572 完全一致；`minSlopeThreshold` 取默认）。
- `factor_map.rs` 构建时需要访问这两个实例（可传 `&TrendDetector`/`&HolderTrendDetector` 或 `&FactorAggregator` 内部只读字段）；不得用全局静态实例。
- 构造器不调用检测器方法（无副作用）。

### 5.6 构建期状态副作用（读点内唯一会改 state 的 T4c 逻辑）

- `holderTrend` 读块：`if _needAny(_HOLDER_TREND_FACTOR_KEYS) { if state._holderSeriesDirty { _rebuildHolderSeries(state) } ... }` → 改 `_holderEvents` 顺序（稳定排序）、`_holderSeries`、`_holderExSniperStartBlock`、`_holderSeriesDirty=false`。
- `_holderHistoryFactors`：`if state._holderHistoryDeferred && state._holderHistoryDirty { _rebuildHolderHistory(state) }` → 改 `_holderHistorySnapshots`、`_holderHistoryDirty=false`。
- 其余 T4c 读点纯读（`_trendCognitionFactors`、`_flexFallLegFactors`、`_blockRiseLegFactors`、`_tradedBlockChgFactors`、`_dualWindowFloorStats`、`_rsi` 不改 state）。`buildFactorMap` JS 注释称「不推进状态」仅指无显式推进，实际本片两处 rebuild 会写 state（对拍 state 快照须在 build 后取）。

---

## 6. 80 键逐键规格

> 公共约定：`now` = `buildFactorMap(token, now)` 入参 ms；`fp` = 合并后的 factorParams；`round2(x) = parseFloat(x.toFixed(2))`、`round4(x) = parseFloat(x.toFixed(4))`（走 `richer_core::jsnum`）；`arr = state._relPriceTrend`；`_floor` 指 `floorLaunchPriceBnb(_perTokenLaunch(state), minArg) ?? _relFirstPriceBnb`（具体 minArg 逐键列出）；完整路径 `_need*` 恒真；缺键/`null` 语义逐行标注。

### 6.1 价格/市值锚族（#1–#8，8 键；JS L10712–10914）

| # | 键 | 类型/单位 | 公式（含舍入） | 依赖 / 写点 | null / 边界 | 最小 JS 例（实测/测试） | 测试锚 |
|---:|---|---|---|---|---|---|---|
| 1 | `athVsFloorPct` | number %\|null | `if !(relHighest>0) → null; launch = _floorLaunchPriceBnb(_perTokenLaunch(state), _minRelPriceBnb \|\| _firstBuyPriceBnb) ?? _relFirstPriceBnb; launch>0 ? round2(100*(relHighest/launch - 1)) : null` | `_relHighestPriceBnb`(T4c 写 L3014)、`_minRelPriceBnb/_firstBuyPriceBnb/_relFirstPriceBnb`(T4a)、`_perTokenLaunch` | 无峰/无首可靠价/地板≤0 → null（fail-closed） | 首买 1.0×FM、sell 新低 0.75×FM、回升 0.9×FM：launch=0.75FM；ath=1.0FM → 33.33；测试 I/J 族：1.5×FM→1.2×FM 且无峰更新等见 §7 | `_test_current_vs_launch_factor` I/J/K（floor 锚同源） |
| 2 | `athVsLaunchPct` | number %\|null | `(relHighest>0 && relFirst>0) ? round2((relHighest/relFirst - 1)*100) : null` | `_relHighestPriceBnb`、`_relFirstPriceBnb`(T4a) | **不用地板/T139**（T213 锁首可靠价锚）；无峰/无首可靠价 null | 首可靠价 1e-8、峰 3e-8 → 200 | `_test_current_vs_launch_factor`（源锁）、`_test_mm_late_type` 帧 |
| 3 | `currentVsFloorPct` | number %\|null | `if !(relPriceBnb>0) → null; floor=_floorLaunchPriceBnb(_perTokenLaunch(state), _firstBuyPriceBnb); floor>0 ? round2(100*(relPriceBnb/floor - 1)) : null` | `_relPriceBnb`(T4a)、`_firstBuyPriceBnb`、`_perTokenLaunch` | 分母**不含滚动最低**（T170b 有意）；无 reliable/floor≤0 null | FM 1.0 首买→sell 0.75→0.9：floor=FM → -10（与 currentVsLaunchPct=+20 分叉） | `_test_current_vs_launch_factor` K1–K5 |
| 4 | `currentVsLaunchPct` | number %\|null | `if !(relPriceBnb>0) → null; launch=_floorLaunchPriceBnb(_perTokenLaunch(state), _minRelPriceBnb \|\| _firstBuyPriceBnb) ?? _relFirstPriceBnb; launch>0 ? round2(100*(relPriceBnb/launch - 1)) : null` | `_relPriceBnb`、`_minRelPriceBnb/_firstBuyPriceBnb/_relFirstPriceBnb`、`_perTokenLaunch` | 含 T139 滚动最低（min 越低锚越低）；T130 首买地板；无首可靠价 null（0 tick/仅尘 tick） | fourmeme FM 1.0→1.5 → 50；flap FL 2×→3× → 200；gang 1e-9→2e-9 → 100；低开 0.8FM→1.0FM → 25 | `_test_current_vs_launch_factor` A/B/C/H/I/J |
| 5 | `launchConstVsPct` | number %\|null | `if !(relPriceBnb>0) → null; c=_resolveLaunchPriceBnb(platform, quoteToken); c>0 ? round2(100*(relPriceBnb/c - 1)) : null` | `_relPriceBnb`、`platform/quoteToken` | **纯平台常量，不吃地板/不读 launchPriceBnb**；gang/未知平台 c 为 null → null | 首 tick 2×FM→现 3×FM → 200；flap quote 盘也同 FL 常量 | `_test_current_vs_launch_factor` H（对照）、`_test_mm_late_type` 帧 |
| 6 | `launchMinVsFloorPct` | number %\|null | `if !(_minRelPriceBnb>0) → null; floor=_floorLaunchPriceBnb(_perTokenLaunch(state), _firstBuyPriceBnb); floor>0 ? round2(100*(_minRelPriceBnb/floor - 1)) : null` | `_minRelPriceBnb`、`_floorLaunchPriceBnb(...,_firstBuyPriceBnb)` | 分子=滚动最低；分母**不含**滚动最低（T145 语义：曾破发事实锚）；无 reliable null | 首买 1.0FM → 运行新低 0.75FM：min=0.75, floor=FM → -25 | `_test_current_vs_launch_factor` I/J（同锚形状）、`_test_launch_bundle_factors` |
| 7 | `minVsFirstPricePct` | number %\|null | `(_minRelPriceBnb>0 && firstPriceBnb>0) ? round2(100*(_minRelPriceBnb/firstPriceBnb - 1)) : null` | `_minRelPriceBnb`、`firstPriceBnb`(T4a) | 首价缺失/无 reliable → null；现价不参与 | 首 tick 1e-6 → 新低 8e-7 → -20；首笔即最低 → 0 | `_test_current_vs_launch_factor` 兜底、`_test_mm_launch_break_big_age_arm` 帧 |
| 8 | `mcapFromPeakPct` | number %\|null | `(totalSupply>0 && currentPriceBnb>0 && highestPriceBnb>0) ? round2(100*(1 - currentPriceBnb/highestPriceBnb)) : null` | `currentPriceBnb/highestPriceBnb`(任意接受价轨 T4a)、`totalSupply` | 0=在峰顶；正=回撤深；无峰/无 supply/现价≤0 → null（与 marketCap 缺 supply=0 口径刻意不同） | 峰 2e-6 → 现 1.6e-6 → 20；现=峰 → 0 | `_test_signal_source_factors`、`_test_epr_absorption`（门层帧） |

> 补充（QA B3 写死）：`_floorLaunchPriceBnb(launchConstBnb, minRelPriceBnb)` 当 `launchConstBnb === null || !(launchConstBnb > 0)` **直接返回 `null`**（不以 minArg 为地板）；否则返回 `(minRelPriceBnb != null && minRelPriceBnb > 0 && minRelPriceBnb < launchConstBnb) ? minRelPriceBnb : launchConstBnb`（实测 `floorLaunchPriceBnb(null, 1e-8) === null`；`floorLaunchPriceBnb(FL, 1.15e-8) === FL`）。因此 **#1/#4/#13/#14/#17 的 `?? _relFirstPriceBnb` 仅在 floor 为 null/undefined 时回落**（gang/未知平台 `_resolveLaunchPriceBnb` 返回 null 的旧口径生效）；**#3/#6 无 `??` 回落**，floor 为 null 时 `floor > 0` 为 false → 输出 null（不会以首买/首可靠价冒充地板）。`launchPriceBnb`（真实 P0）经 `_perTokenLaunch` 优先于平台常量（T4a §3.5.3）。

### 6.2 回调累计（#9–#10，2 键；JS L2894–2902 写，L7685/7726/7951 读）

| # | 键 | 类型/单位 | 公式 | 依赖 / 写点 | 边界 | 最小例 | 测试锚 |
|---:|---|---|---|---|---|---|---|
| 9 | `launchMaxPullbackPct` | number % | `state._trendMaxPullbackPct`（直接读，不再舍入；写点已是 `Math.round(dd*100)/100`） | T4c 写点 L2898；`_trendRunMaxPrice/_trendPullbackN` | 无回调 → 0（有证据零值）；在 `_trendCognitionFactors` 早退分支（arr<2/lastDir null、dir0 下跌）也输出；**组内非 `_need` 门控**（任一 `_TREND_COG_FACTOR_KEYS` 被需要时照算 state 值）；**若 neededKeys 不含任何 trendCog 键则走默认对象输出 `null`**（§6.12） | 100→120→108（-10%≥5）→ `launchPullbackN=1`、`launchMaxPullbackPct=10`（测试 A4） | `_test_uptrend_cognition_factors` A2/A4/A5/C1 |
| 10 | `launchPullbackN` | integer | `state._trendPullbackN` | 同上 | 无回调 → 0；每次自 `_trendRunMaxPrice` 回撤 `dd >= 5` 计 1 并重置峰为当前价；之后创新高 `priceBnb > runMax` 更新峰；**组未触发时默认输出 `null`**（同 #9） | C1 三跌腿序列：pullN=4、pullMax=13.64 | 同上 C1 |

写点细节：`_trendRunMaxPrice` 仅在 `priceReliable` 更新；`dd >= 5` **含等**；`dd > _trendMaxPullbackPct` 才覆盖（初始 0；dd 恒 ≥5 或 0）；`Math.round(dd*100)/100`；`_trendRunMaxPrice` 初始 0（首笔可靠价因 `priceBnb > 0` 走第二支设峰）。

### 6.3 滚动窗口地板（#11–#17，7 键；JS 10370–10398/10772–10789）

`_wfLaunch = _floorLaunchPriceBnb(_perTokenLaunch(state), _minRelPriceBnb || _firstBuyPriceBnb) ?? _relFirstPriceBnb`（与 currentVsLaunchPct 同锚，L10370–10373）；`_wf = _dualWindowFloorStats(state._relPriceTrend, state._relPriceTrendLastPruned, now)`（L10374–10376）。`_WINDOW_FLOOR_FACTOR_KEYS` 组任一需要才计算。

| # | 键 | 类型/单位 | 公式（含舍入） | 依赖 | null / 边界 | 最小例（测试 A1–A3） | 测试锚 |
|---:|---|---|---|---|---|---|---|
| 11 | `minMcap180s` | number BNB\|null | `(totalSupply>0 && wf.min180 !== null) ? wf.min180 * totalSupply : null` | `_wf.min180`、`totalSupply` | 未满 180s 无延续锚 → min180 null；supply=0 → null；原始乘不舍入 | 窗口内最低 1.15e-8 × 1e9 → 11.5（A7） | `_test_high_hold_retail` A1–A9 |
| 12 | `minMcap300s` | 同上 | 同 #11 用 `wf.min300` | 同 | 未满 300s → null | 超 600s 裁剪后 lastPruned 1.3e-8 → 13（A8） | 同上 A6–A8 |
| 13 | `minCurVs180sPct` | number %\|null | `(_wfLaunch>0 && wf.min180 !== null) ? round2(100*(wf.min180/_wfLaunch - 1)) : null` | `_wfLaunch`、`_wf.min180` | 锚≤0 或 min null → null | 测试 A7（flap，FL≈5.546337995470633e-9，min=1.15e-8）→ `_wfLaunch=min(FL,1.15e-8)=FL` → round2(107.344…) = 107.34 | 同上 A6/A7（`minCurVs180sPct >100 && <115`） |
| 14 | `minCurVs300sPct` | 同上 | 同 #13 用 `wf.min300` | 同 | 同上 | 同 A8 | 同上 |
| 15 | `relTrades180s` | integer | `res.cnt180`（`(now-180s, now]` 内可靠价 `price>0` 点数，忽略 `ts>now`） | `_relPriceTrend` | 无行 → 0；未满窗也计数（≠min null） | 测试 A7：T0+1000 首笔 1.2e-8 作延续锚（恰 ts=cutoff，不计 relTrades），窗内 10s/20s 两笔 + 后 6 笔 = 8（最低价 1.15e-8） | 同上 A1–A9；`windowFloorStats` 真值表 |
| 16 | `relTrades60s` | integer | `res.cnt60`（`(now-60s, now]`） | 同上 | 无行 → 0 | 恰 `now-60s` 不计（`>` 严格） | 同上 A4 随机对拍（cnt60 同趟） |
| 17 | `priceVsMean180Pct` | number %\|null | `(wf.mean180>0 && currentPriceBnb>0) ? round2((currentPriceBnb/wf.mean180 - 1)*100) : null` | `wf.mean180`（`(now-180s,now]` 简单均值）、**`currentPriceBnb`（任意接受价轨）** | mean180 null（cnt180=0）/现价≤0 → null；分子用 currentPriceBnb 而非 `_relPriceBnb`（口径差异必测） | 均 1.5e-8、现 1.65e-8 → 10 | `_test_hhr_price_vs_mean180_low_arm` 帧、A4 随机 |

`windowFloorStats(arr,lastPruned,now,winSec)` / `_dualWindowFloorStats` 完整语义见 §7.1。

### 6.4 价格趋势序列 `trend*`（#18–#29，12 键；`_priceSeries` 10s 桶派生，JS L11391, L11655–11694）

原料：`prices = state._priceSeries.map(p => p.price)`（`_priceSeries` 由 T4c 写点维护，10s 桶、≤8 点、同桶覆盖）。`_needTrend = _needAny(_TREND_FACTOR_KEYS)`（11 个趋势键 + dataPoints；full path 恒真）；`trendDataPoints = prices.length` 恒在字面量发射（L11391）。`if (prices.length >= 2)` 发射 7 键；`if (prices.length >= 4)` 再发射 4 键。**无舍入**（raw）。

| # | 键 | 类型/单位 | 公式 | 发射门槛 | null / 边界 | 最小例 | 测试锚 |
|---:|---|---|---|---|---|---|---|
| 18 | `trendCV` | number ≥0 | `_trendDetector._calculateCV(prices)`（§3.2） | len≥2 | len<2 缺键；全 0 价 → CV 0（mean=0 支） | [1..6]×1e-6 逐 10s 桶 → 0.13662601021279464 | `_test_fourmeme_fa_factors` 键集、`_test_holder_trend_slot_series`（A7 桶） |
| 19 | `trendConsecutiveDowns` | integer | 从末尾向前数连续 `prices[i] < prices[i-1]` 的次数（遇不降即停） | len≥2 | len<2 缺键；无下跌 0 | 6 点递增 → 0 | 同上 |
| 20 | `trendDataPoints` | integer | `prices.length` | **恒在**（字面量） | 空态 0；只受 `_priceSeries` ≤8 限制 | 6 tick 同一 10s 桶 → 1；6 桶 → 6；9 桶 → 8 | `_test_holder_trend_slot_series` A7 |
| 21 | `trendDrawdownFromWindowHigh` | number %\|0 | `windowMax = Math.max(...prices); windowMax>0 ? ((last-windowMax)/windowMax)*100 : 0` | len≥2 | windowMax≤0 → 0；恒 ≤0 | 递增序列 → 0；峰 120 末 108 → -10 | 同上 |
| 22 | `trendMedianUp` | 0\|1 | `_trendDetector._confirmDirection(prices).trendMedianUp`（后半中位 > 前半中位） | len≥4 | len<4 缺键；重复/相等→0 | [1..6] → 1 | `_test_current_vs_launch_factor`/键集 |
| 23 | `trendPriceUp` | 0\|1 | `_confirmDirection(prices).trendPriceUp`（末 > 首，严格） | len≥4 | len<4 缺键 | [1..6] → 1 | 同上 |
| 24 | `trendRecentDownCount` | integer | 最近 `min(5,len)` 点内严格下降步数（`recent[i] < recent[i-1]`） | len≥2 | len<2 缺键；无下降 0 | 6 点递增 → 0 | 同上 |
| 25 | `trendRecentDownRatio` | number 0..1 | `downCount / Math.max(1, recentPrices.length - 1)` | len≥2 | len<2 缺键；len=2 分母 1 → 0/1 | 递增 → 0 | 同上 |
| 26 | `trendRiseRatio` | number 0..1 | `riseCount / Math.max(1, len-1)`，`riseCount` 数 `prices[i] >= prices[i-1]`（**含等**） | len≥2 | len<2 缺键；平盘全等 → 1 | [1,1,1,1,1,1] → 1 | 同上 |
| 27 | `trendSlope` | number | `_confirmDirection(prices).relativeSlope \|\| 0`（raw；`avg>0 ? slope/avg : 0`） | len≥4 | len<4 缺键；`||0` 把 NaN 归 0（正常不会） | 6 点 10s 桶 1..1.5×1e-6 → 0.08000000000000007 | 同上 |
| 28 | `trendStrengthScore` | number | `_trendDetector._calculateTrendStrength(prices).score`（§3.2） | len≥4 | len<4 缺键 | [1..6] → 80 | `_test_holder_trend_slot_series` B3 族 |
| 29 | `trendTotalReturn` | number % | `first>0 ? ((last-first)/first)*100 : 0`（raw，不舍入） | len≥2 | len<2 缺键；首≤0 → 0 | 1e-6→1.5e-6 6 点 → 50.000000000000014 | 同上 |

> JS 实测（6 点 10s 桶，价 1e-6*(1,1.1,…,1.5)）：`trendDataPoints=6, trendTotalReturn=50.000000000000014, trendRiseRatio=1, trendCV=0.13662601021279464, trendRecentDownCount=0, trendRecentDownRatio=0, trendConsecutiveDowns=0, trendDrawdownFromWindowHigh=0, trendPriceUp=1, trendMedianUp=1, trendSlope=0.08000000000000007, trendStrengthScore=80`；9 点（价 1e-6*(1,1.1,…,1.8)）：`trendDataPoints=8`（首点 1.0 被 8 点上限滑出）、`trendTotalReturn=63.636363636363626`（1.8/1.1−1）、`trendCV=0.15801985155020132, trendSlope=0.0689655172413792, trendStrengthScore=80`（QA B2 实测修正；fixture 仍以 JS 录制值为准）。
> 注意 6 个 1 秒间隔 tick 全部落在同一 10s 桶 → `trendDataPoints=1`，trend 族全部缺键（只有 `trendDataPoints=1`）。fixture 必含此例。

### 6.5 holderTrend 族（#30–#43，14 键；`_holderSeries` 8 块桶派生，JS L11699–11764）

原料：构建入口 `if (_needAny(_HOLDER_TREND_FACTOR_KEYS)) { if (state._holderSeriesDirty) _rebuildHolderSeries(state); holderCounts = _holderSeries.map(h => h.count); }`。`holderTrendDataPoints = holderCounts.length` 恒发射（在该块内）。以下键的"发射门槛"在完整路径与 `neededKeys` 慢路径均一致（块级 `_needAny`，**不按单键过滤**，见 §6.12）。无舍入（raw，除整数计数）。

| # | 键 | 类型 | 公式 | 发射门槛 | null/缺键 | 最小例 | 测试锚 |
|---:|---|---|---|---|---|---|---|
| 32 | `holderTrendDataPoints` | integer | `holderCounts.length`（≤8） | 任 holderTrend 键需要 | 空态 0 | 4 块 → 4；9 块 → 8 | `_test_holder_trend_slot_series` A1–A3/B1–B5 |
| 30 | `holderTrendCV` | number | `_holderTrendDetector._calculateCV(holderCounts)` | len≥2 | 0–1 块缺键 | [1,2,3,4] → 0.447213595499958 | 同上 B1–B5 |
| 31 | `holderTrendConsecutiveDecreases` | integer | 末尾向前连续 `counts[i] < counts[i-1]` 次数 | len≥2 | 0–1 块缺键；无降 0 | [1,2,3,2,1,0] → 3 | 同上 B4 |
| 34 | `holderTrendGrowthRatio` | number % | `first>0 ? ((last-first)/first)*100 : 0` | len≥2 | 0–1 块缺键；first=0 → 0（非 null） | [1,2,3,4] → 300 | 同上 B2 |
| 37 | `holderTrendRecent4RiseCount` | integer\|null | `len>=5 ? #{i: len-4..len-1, counts[i] > counts[i-1]} : null` | len≥2（<5 显式 `null`；0–1 块缺键） | 2–4 块为 `null`（fail-open） | 全升 5 块 [1,2,3,4,5] → 4；测试 flat2 counts [2,3,3,3,4] → 2（riseRatio=2/4=0.5）；测试 one [1,1,1,1,2] → 1；4 块 → null | `_test_mm_holder_recent4_weak_arm` B1/B2/B3 |
| 38 | `holderTrendRecentDecreaseCount` | integer | 最近 `min(5,len)` 点内严格下降步数（`hRecent[i] < hRecent[i-1]`） | len≥2 | 0–1 块缺键；无降 0 | [1,2,3,4] → 0；[1,2,3,2,1] →2 | `_test_holder_trend_slot_series` B 族 |
| 39 | `holderTrendRecentDecreaseRatio` | number 0..1 | `decreaseCount / Math.max(1, hRecent.length-1)` | len≥2 | 0–1 块缺键 | 全降 4 点 3 步 → 1 | 同上 |
| 40 | `holderTrendRiseRatio` | number 0..1 | `#{i≥1: counts[i] > counts[i-1]} / Math.max(1, len-1)`（**严格 >**） | len≥2 | 0–1 块缺键；平盘 → 0（注意与 trendRiseRatio 含等不同） | [1,2,3,4] → 1；flat2 → 0.5 | 同上 B2、`_test_mm_holder_recent4_weak_arm` B1 |
| 35 | `holderTrendHolderCountUp` | 0\|1 | `_holderTrendDetector._confirmDirection(holderCounts).holderCountUp`（末 > 首） | len≥4 | 0–3 块缺键 | [1,2,3,4] → 1；[1,2,3,2,1,0] → 0 | 同上 B3/B4 |
| 36 | `holderTrendMedianUp` | 0\|1 | 同 `_confirmDirection(...).holderMedianUp` | len≥4 | 0–3 块缺键 | [1,2,3,4] → 1 | 同上 |
| 41 | `holderTrendSlope` | number | `_confirmDirection(holderCounts).relativeSlope \|\| 0` | len≥4 | 0–3 块缺键；flat → 0 | [1,2,3,4] → 0.4（slope 1 / avg 2.5）；[1,2,3,2,1,0] <0 | 同上 B3/B4/B5 |
| 43 | `holderTrendStrengthScore` | number | `_holderTrendDetector._calculateTrendStrength(holderCounts).score` | len≥4 | 0–3 块缺键 | [1,2,3,4] → 80 | 同上 B3 |
| 33 | `holderTrendDataPointsExSniper` | integer | `exSniperCounts = startBlock===null ? [] : _holderSeries.filter(h => h.block >= startBlock).map(h=>h.count); length` | 恒发射（在块内） | 空态 0；前 4 个有 tick 不同块全剔 → 0 | 前 4 块 → 0；第 5 块起 → 1；12 块 → 8 | 同上 E1–E6 |
| 42 | `holderTrendSlopeExSniper` | number | `exSniperCounts.length>=4 ? (_holderTrendDetector._confirmDirection(exSniperCounts).relativeSlope \|\| 0) : <缺键>` | exSniper len≥4 才发 | 0–3 点缺键（fail-closed） | 8 块各 1 新钱包：前 4 剔，后 4 `[5,6,7,8]` 斜率 = 1/6.5 = 0.15384615384615385（E3）；狙击爆发+横盘 → 0（E4） | 同上 E1–E6 |

- 边界定型：`_holderExSniperStartBlock` write-once。**直接路径**在 `_pushHolderSeriesPoint` 新块追加时：`state._holderDistinctBlocks++`；当 `null && distinctBlocks === HOLDER_TREND_SKIP_SLOTS+1 (5)` 时置为该 blockNumber（注意：直接路径按「与上一序列点不同」计，乱序回退块也算新 distinct，见 D1 行为）。**defer 路径**在 `_rebuildHolderSeries` 排序后数不同 block（含 `wallet=null` 占位行），第 5 个不同 block 定型；若此前已定型则不再改。
- 8 块窗：直接路径同块末笔覆盖、新块 push、超 8 shift；defer 重放按排序后事件取「最近 8 个不同 block」。`HOLDER_SERIES_MAX_POINTS=8` 与 `HolderTrendDetector` 内部 `maxPoints=8` 同改红线（`_test_holder_trend_slot_series` C6）。
- 实测：4 块各 1 新钱包（counts [1,2,3,4]）：`holderTrendDataPoints=4, GrowthRatio=300, RiseRatio=1, CV=0.447213595499958, RecentDecreaseCount=0, RecentDecreaseRatio=0, ConsecutiveDecreases=0, HolderCountUp=1, MedianUp=1, Slope=0.4, StrengthScore=80, Recent4RiseCount=null, DataPointsExSniper=0, SlopeExSniper 缺键`。
- 5 块各 1 新钱包（counts [1,2,3,4,5]）：`Recent4RiseCount=4, DataPointsExSniper=1, SlopeExSniper 缺键`（第 5 块才定型，仅 1 点）。

### 6.6 holderHistory 形态（#44–#50，7 键；JS L6165–6235，读取 L11813–11816）

原料：`state._holderHistorySnapshots`（直推正序维护 / defer 从 `_holderHistoryBlocksMap` 重放）；`_holderHistoryFactors` 若 `deferred && dirty` 先 `_rebuildHolderHistory`。输出对象 7 键恒在（`_needAny` 块内逐键 `if need` 复制；完整路径 7 键全发）。

| # | 键 | 类型 | 公式 | 边界/null | 最小例（测试） | 测试锚 |
|---:|---|---|---|---|---|---|
| 50 | `holderRecent4BlockNetChange` | integer\|null | `snaps.length >= 5 ? snaps[len-1].count - snaps[len-5].count : null`（`HOLDER_HISTORY_RECENT_BLOCKS=4`） | <5 块点 → null；相等 → 0；可负 | [1,2,3,4] → null；[1,2,3,4,6] → 5；9 点 [9,9,1,2,3,4,5,6,7] → 7-3=4 | `_test_mm_holder_history_gates` A1/A2, C1 |
| 46 | `holderFastDrawdownHit` | 0\|1\|null | 任一 running-peak episode 同时满足：`abs>=3 ∧ jump>=5 ∧ dropBlocks<=3 ∧ recoveryBlocks<=4 ∧ recoveryMs<=2000` 且 `recoveryMs` 非 null/非负 → 1；snaps≥2 无命中 → 0 | 0–1 块点 → null（fail-open）；空态 null | 肌肉羊 counts [3,5,6,4,3,4,4,11,12] blocks [100..104,105,106,108,109] ts 0,450,900,1350,1800,2250,2700,3800,4250 → hit=1, Abs=3, Drop=2, RecBlocks=4, RecMs=2000, Jump=7 | 同上 B1–B7 |
| 44 | `holderFastDrawdownAbs` | integer\|null | 命中态取满足全条件中 abs 最大（并列取 peakBlock 最小）者；无命中取 bestSpeed（速度过关全条件中的 abs 最大，并列 peakBlock 最小）的 `abs = peakCount - troughCount`；无候选 → null | 无 episode/慢速/无回收/ts 缺 → null | B1 → 3；B2 → 3；B4 慢速 → null；B5 → 5 | 同上 |
| 45 | `holderFastDrawdownDropBlocks` | integer\|null | chosen.dropBlocks = `snaps[troughIdx].block - snaps[p].block`（真实区块差） | 同上；>3 不候选 | B1 → 2；B2 → 3；B5 →1 | 同上 |
| 48 | `holderFastDrawdownRecoveryBlocks` | integer\|null | chosen.recoveryBlocks = `snaps[recIdx].block - snaps[troughIdx].block` | 同上；>4 不候选 | B1 → 4；B2 → 2；B5 →1 | 同上 |
| 49 | `holderFastDrawdownRecoveryMs` | number\|null | chosen.recoveryMs = `snaps[recIdx].ts - snaps[troughIdx].ts`（两 ts 都须为有限 number，否则跳过该 episode） | 同上；>2000 不候选；<0 跳过 | B1 → 2000；B2 → 1000；B6 2001 → 不命中 | 同上 B1–B7 |
| 47 | `holderFastDrawdownReboundJump` | integer\|null | chosen.jump = `max_{j=troughIdx+1..recIdx} (snaps[j].count - snaps[j-1].count)`（含收回步） | 同上；阈值 5 | B1 → 7；B2 → 10；B3（收回后 +10 不计）→ 3 且 hit=0 | 同上 |

- 算法：`snaps.length>=2` 时 `runMax=-1; bestHit=null; bestSpeed=null; maxLookBlocks=7 (3+4)`；遍历 `p=0..len-1`：`cp=snaps[p].count; isRunningMax = cp >= runMax; if (cp > runMax) runMax=cp; if (!isRunningMax) continue;`（**平台相等峰也算新峰**，故「从最后一个等于峰的块起算」）；内层 `j=p+1..`：若 `snaps[j].block - snaps[p].block > 7` break；若 `snaps[j].count >= cp` → `recIdx=j` 并 break（收回 ≥ 峰）；否则若 `snaps[j].count < minC`（严格）更新 `minC`/`troughIdx`。`recIdx<0 || troughIdx<0` continue。`t0=snaps[troughIdx].ts, t1=snaps[recIdx].ts`；`recoveryMs = (typeof t0==='number' && isFinite(t0) && typeof t1==='number' && isFinite(t1)) ? t1-t0 : null`；`if (recoveryMs===null || recoveryMs<0) continue`；算 jump（初 0，`if (dj > jump) jump=dj`）。过滤：`dropBlocks>3 || recoveryBlocks>4 || recoveryMs>2000 → continue`。`cand={abs,dropBlocks,recoveryBlocks,recoveryMs,jump,peakBlock:snaps[p].block}`；`bestSpeed` 更新条件 `!bestSpeed || abs>bestSpeed.abs || (abs===bestSpeed.abs && cand.peakBlock < bestSpeed.peakBlock)`；命中条件 `abs>=3 && jump>=5` → `out.hit=1`，`bestHit` 同款比较（并列取 peakBlock 小）。`chosen = bestHit || bestSpeed`；若 chosen 填入 5 指标。
- 快照来源：直接路径 `_recordHolderHistorySnapshots`（`snaps` 顺序按 block 升序，T4c 写点维护）；defer 路径 `_rebuildHolderHistory` 按 block 升序重放全部历史块（从 count=0、nets 从空起）；两者收敛（`_test_mm_holder_history_gates` C2）。

### 6.7 RSI（#51–#52，2 键；JS L9960–9971, L11583–11584, `_rsi` L8780–8799）

| # | 键 | 类型 | 公式 | 依赖 / 门槛 | null / 边界 | 最小例 | 测试锚 |
|---:|---|---|---|---|---|---|---|
| 51 | `rsi14Sec` | number 0..100\|null | `if (_need('rsi14Sec') && state._secCloses.length >= 2) this._rsi(state._secCloses, 14) else null`；`_rsi`: n<=period → null；首 period 差分简单平均；其后 Wilder 平滑；avgL===0 → 100；否则 `100 - 100/(1 + avgG/avgL)` | `_secCloses`（T4c 写点 L2988–2997）；完整路径恒发射（null 默认） | n<=14 → null（warmup fail-closed）；`_secCloses.length>=2` 只是外层优化（n=2..14 仍由 `_rsi` 返回 null）；全平 → avgL=0 → 100 | 15 个递增收盘 [1..15] → 100；递减 → 0；全 5 → 100；14 个 → null；[1..15,13] → 86.66666666666667 | `_test_fourmeme_fa_factors` scenarioRsi（A）；`_rsi` 直调单测 |
| 52 | `rsi9Bar5mRt` | number\|null | `if (_need('rsi9Bar5mRt') && state._bar5mCloses.length >= 2 && state._bar5mCurrent !== null) _rsi(state._bar5mCloses.concat([state._bar5mCurrent.close]), 9) else null` | `_bar5mCloses` + `_bar5mCurrent.close`（T4c 写点 L3001–3010） | 需 `_bar5mCloses.length>=2` 且 current 非 null；`_rsi` 需总长>9，故实际需 ≥9 已闭合 bar + 当前 bar（共 ≥10 根）→ 否则 null | 闭合 9 根 + 当前升序 → 100；闭合 8 根 + 当前 → null（总 9，n<=9） | `_test_fourmeme_fa_factors`、RSI 直调 |
| — | `_rsi(closes, period)`（helper） | number\|null | 见上；实现必须按 JS 累加序：首周期 `for i=1..period` 累加 `ag/al`，其后 `avgG=(avgG*(period-1)+g)/period`、`avgL=(avgL*(period-1)+l)/period`；无舍入 | 纯函数 | `n <= period` 返回 null；`avgL===0` 返回 100（含 avgG===0 全平） | 见上 | `_test_fourmeme_fa_factors` scenarioRsi + 直调 |

- 写点已在 §5.3：`_secCurrent`/`_secCloses`（`fp.secRsiMaxBars` 默认 60）；`_bar5mCurrent`/`_bar5mCloses`（`fp.bar5mRsiMaxBars` 默认 30）；均只在 `priceReliable` 块写；同秒/同 bar 覆盖；回退忽略；**空秒/空 bar 不闭桶**。
- `_bar5m` 由 `_sec = Math.floor(ts/1000)` 得；非 300s 对齐的业务日切分等无额外逻辑（`Math.floor(_sec/300)`）。

### 6.8 上涨腿 / 苏醒 / 切换 / 块集中度（#53–#61，9 键；`_trendCognitionFactors` L7608–8025）

公共前置：`arr = state._relPriceTrend`；`sw = _trendSwingsOf(arr)`（`_detectSwingsOnArr(arr, 5)`）；`if (arr.length < 2 || sw.lastDir === null) { out.launchPullbackN=state._trendPullbackN; out.launchMaxPullbackPct=state._trendMaxPullbackPct; return out; }`（此时 #53–#61 及 fall 族全为初始 null；`launchPullback*` 仅 #9/#10）。`lastP = arr[arr.length-1]`；`dir==0` 且 `lastP.price > arr[0].price` → `legStart = 序列最低价点`（严格 `<` 取最早；`{ts,price}`）；`dir==1` → `legStart = {ts: sw.points[last].dt, price: sw.points[last].price}`（最近确认低点）；`dir==-1` → 无 `legStart`，`riseLegSec=0`（有证据零值）。`dir==0` 且 `!(lastP.price > arr[0].price)` → 早走进 §6.9 下跌分支（`launchPullback*` 照出）。

| # | 键 | 类型 | 公式（含舍入） | 需 `_need`? | 边界/null | 最小例 | 测试锚 |
|---:|---|---|---|---|---|---|---|
| 56 | `riseLegSec` | number s\|0\|null | `legStart ? Math.max(0, round2((now - legStart.ts)/1000)) : (dir==-1 ? 0 : null)` | 否（恒算） | 单点/dir0 不涨 → null；dir==-1 → 0（有证据零值）；断流时随 now 走钟（A2b: now+4s → 15→19） | 100@+1s→106@+6s→112@+11s→120@+16s，now+16s → 15；dir==-1 → 0 | `_test_uptrend_cognition_factors` A1–A5/C2/D1/D4/D5 |
| 55 | `riseLegAmplPct` | number %\|null | `legStart && legStart.price>0 ? round2((lastP.price/legStart.price - 1)*100) : null` | 否 | 无 legStart/起点价≤0 → null；可负（腿内回落） | 100→120 → 20；B1 100→120 → 20 | 同上 A2/B1/B2/B3/B4/C2 |
| 57 | `riseLegStartVsFirstPct` | number %\|null | `legStart && legStart.price>0 && state._relFirstPriceBnb>0 ? round2((legStart.price/_relFirstPriceBnb - 1)*100) : null` | 否 | 无首可靠价/无腿 → null | 腿起点=首价 100 → 0；谷 88 vs 首 100 → -12（C2） | 同上 A2c/C2 |
| 54 | `riseConcentrationPct` | number %\|null | 腿涨幅≥5% 且 legStart：按 10s 桶（自 `legStart.ts` 起切）算每桶涨幅 `round2((end/base - 1)*100)`，取最大桶涨幅 ÷ `out.riseLegAmplPct` ×100 → `round2`；`base = 该桶起点前最近价（首桶回落 legStart.price）`；`end = ≤桶末 hi 的最近价`；桶 k=`(legStartTs+k*W, legStartTs+(k+1)*W]`，W=10000；`lastTs <= lo` 停止；最后一桶若 hi≥lastTs 算完停；`maxBucketRise===null` 或 `riseLegAmplPct<=0` → null。`arr.length>64 && K>1` 走单趟桶化等价路径（§7.3） | **是**（`_need('riseConcentrationPct')`） | 腿幅<5（`TREND_CONC_MIN_LEG_RISE_PCT` 含 5）→ null；无腿/下跌腿 → null；腿起点=末点（K=0 或 lo≥lastTs）→ null；单桶 → 100 | `_test_uptrend` B1/B2/B3/B4：单桶 100；两桶 10/21 → 47.62；腿幅 4.99 → null；5.01 → 100；P1 KMM → 77.83 | `_test_uptrend_cognition_factors` B/P；`_test_fa_backtest_speedups` B |
| 53 | `riseConcentrationEndPct` | number %\|null | 同口径镜像，桶自 `lastP.ts` 往回切：节点 `[lastTs, lastTs-W, …, >legStart.ts, legStart.ts]`；桶 k=[nodes[k+1], nodes[k]]（`base=priceAtNode(nodes[k+1])`，`end=priceAtNode(nodes[k])`，`priceAtNode(t)=arr` 中 `ts<=t` 的最后一点价，二分查找，无则 null）；`end>0 && base>0` 才计；rise=`round2((end/base -1)*100)` 取最大；`ampl>0` → `round2(max/ampl*100)`；门槛/空值条件与 #54 逐项相同 | **是** | 腿幅<5 / 无腿 / 起点=末点（nodes 只用 legStart.ts？`P0 fa5` 腿起点=末点 → nodes=[legStart]，循环 `k+1<1` 无桶 → null）→ null；`_need('riseConcentrationEndPct')` | P1 KMM → 100；P4 腿头一波流 → 48.78；P3 腿长整 10s 倍数时 == riseConcentrationPct（71.45） | `_test_uptrend` P0–P7 |
| 58 | `riseLegTailJumpSharePct` | number %\|null | `_need && lastP.price > legStart.price`：`winStart=lastP.ts-3000`；扫 arr（`p.ts<winStart` skip；`p.ts>lastP.ts` break；`price>0` 取 minTail）；`minTail!==Infinity` → `round2(Math.max(0, Math.min(100, (lastP.price-minTail)/(lastP.price-legStart.price)*100)))` | **是** | 无上涨腿/腿无涨幅 → null；窗内只有末点 → 0；腿龄不足 3s → 100；锚=链上末价点非 now（O6 断流不变） | O1 均匀 → 0；O2 100→…→105→106→112（+22s）→ 58.33；O3 静默一跳 → 0；O4 100(+1s)→108(+2s) → 100；O5 → 33.33 | `_test_uptrend` O0–O8 |
| 59 | `surgeStartSec` | number s\|null | `_need('surgeStartSec')`：① 最近苏醒首笔 `wakeTs`：扫 i=1..，`gap=arr[i].ts-arr[i-1].ts >= 30000 && p.price>0 && last.price>0 && ((last.price/p.price -1)*100)>=8` 时 `wakeTs=p.ts`（后者覆盖前者=最晚）；② 最近局部谷 `lowTs`：`hiBound = wakeTs ?? last.ts`；`afterMin=last.price`；自 `arr.length-2` 倒扫：`if (p.ts >= hiBound) { afterMin=min(afterMin,p.price); continue; }`；`isValley = i===0 || arr[i-1].price > p.price`；若 `isValley && p.price <= afterMin && p.price>0 && last.price>0 && ((last.price/p.price -1)*100)>=8` → `lowTs=p.ts; break`；未 break 时 `if (p.price < afterMin) afterMin=p.price`；`startTs = wakeTs!==null && (lowTs===null || wakeTs > lowTs) ? wakeTs : lowTs`；非 null → `round2((now-startTs)/1000)`（Math.max(0,..)） | **是** | 无苏醒/无局部谷 → null；dir0 整体下跌早退 → null；`last.price<=0` 则无候选 | A2 匀速爬升 100@+1s…120@+16s → surge=15（阶段低点=首点）；A6 横盘50s后苏醒 → 19；A6b 苏醒涨幅不足8% → 回落阶段低点 38；P1 KMM → 9.2 | `_test_uptrend` A2s/A6/A6b/P1 |
| 60 | `swingDirSwitchN` | integer\|0\|null | `_need('swingDirSwitchN')`：统计 `sw.legs` 中 `leg.fromDt >= now - 300000` 的段数（`TREND_SWITCH_WIN_SEC=300`）。`sw.legs` 含未完成末段（points→ext） | **是** | 点不足/早退 → null；无切换 → 0；时间窗窗外不计 | C1 三跌腿序列 now=+19s → 4；now 推 +301s → 0 | `_test_uptrend` C1/C3 |
| 61 | `tradedBlkConcPct` | number %\|null | `_need('tradedBlkConcPct') && legStart`：`seg = state._tradedBlockPrices.filter(b => b.ts >= legStart.ts)`；`seg.length>=1 && out.riseLegAmplPct!==null && out.riseLegAmplPct>0`：`prev=legStart.price`；每块 `if (prev>0 && b.price>0) r=round2((b.price/prev -1)*100)` 取 maxBlkRise；`prev=b.price`（即使 0）；`maxBlkRise!==null` → `round2(maxBlkRise/out.riseLegAmplPct*100)` | **是** | 无 legStart（下跌腿）/ 无块段 / 腿涨幅≤0 → null；块段单块 → 100 | 0x732b 9 块段（6.0675..9.3027）：最大块 13.66%、腿 53.32% → 25.62；单块 100；C3 下跌腿 null；C4 腿起点后只取腿段 100 | `_test_traded_block_chg` C1–C4；`_test_uptrend` 键集 |

- 实现注意：`legStart.ts` 在 dir1 来自 swing point `dt`（与 arr 中同点 ts 相等）；dir0 rising 来自最便宜点 `ts`。`out.riseLegAmplPct` 是已舍入 2 位的值，浓度分母使用该舍入值（JS 原式）。
- `dir==0` 整体不涨分支（早退）：`launchPullbackN/MaxPullback` 输出后进入 §6.9 下跌逻辑并返回（不计算其余）。

### 6.9 下跌腿 + 柔性下跌腿 + 直线砸盘 + AfterEntry（#62–#70，9 键；`_trendCognitionFactors` fall 块 L7882–7908 + `_flexFallLegFactors` L7537–7606）

`fallStart` / `fallLegDepthPct`：
- `lastDir==-1`：`fallStart = {ts: sw.points[last].dt, price: sw.points[last].price}`（最近确认高点）。
- `lastDir==0`（且 `lastP.price <= arr[0].price`，已在 dir0 早退分支处理）：`maxP = arr` 中最高价（严格 `>` 取最早）；`out.fallLegSec=round2((now-maxP.ts)/1000)`（Math.max 0）；`fallLegDepthPct = (maxP.price>0 && lastP.price<maxP.price) ? round2((1-lastP.price/maxP.price)*100) : null`；`fallLegMaxDrop3sPct = _need ? fallMaxDropWithin(maxP.ts) : null`；AfterEntry 若 `_need` 任一 → `applyFallAfterEntry()`；**return out**（不计算 surge/swing/tradedBlkConc/legGap）。
- `lastDir==1`（上涨中）：`out.fallLegSec = 0`（有证据零值）；`fallLegDepthPct` 保持 null；AfterEntry 若被需要 → `applyFallAfterEntry()`（结果 SecAfterEntry=0、DepthAfterEntry=null，见下）。

| # | 键 | 类型 | 公式（含舍入） | `_need` | 边界/null | 最小例 | 测试锚 |
|---:|---|---|---|---|---|---|---|
| 67 | `fallLegSec` | number s\|0\|null | `fallStart ? max(0, round2((now - fallStart.ts)/1000)) : (lastDir==1 ? 0 : null)` | 否 | 无下跌腿/点数不足 → null；上涨中 → 0；dir0 整体跌 → 以 maxP.ts 算 | D1 高点 120@+2s、现 108@+5s、now+6s → 4；D2 上涨中 → 0；D3 dir0 跌 → 3 | `_test_uptrend` D1–D6、E、N |
| 62 | `fallLegDepthPct` | number %\|null | `fallStart && fallStart.price>0 && lastP.price < fallStart.price ? round2((1 - lastP.price/fallStart.price)*100) : null` | 否 | 无下跌腿/上涨中/起点价≤0/末价≥起点价（如反弹）→ null；正值=跌幅 | D1 120→108 → 10；D5/D5b → null；E1 120→87 → 27.5；E2 120→80 → 33.33 | 同上 |
| 66 | `fallLegMaxDrop3sPct` | number %\|null | `_need('fallLegMaxDrop3sPct') && fallStart` → `fallMaxDropWithin(fallStart.ts)`（§7.3；腿内任意 ≤3000ms 窗（含端点）最高→后最低最大跌幅，`round2`）；无更晚点在窗内时返回 0（有证据零值） | **是** | 无下跌腿/上涨中/点数不足 → null；腿起点后 3s 内无后续点 → 0；腿级锁存不随腿龄变化（由历史区间重算，结果单调不减） | E1 120@+2s→87@+5s → 27.5；E2 仍 27.5；E3 慢跌 → 5.08；E4 窗外砸盘 → 0；E5 未满窗 8.33 → E5b 恰 3s 含端 25；E7b 牛牛 117.5→85 距 2.5s → 27.66；E7c 300 随机对拍 | `_test_uptrend` E1–E8c |
| 69 | `fallLegSecFlex` | number\|0\|null | `_flexFallLegFactors`：`blkArr`（同块归并：`p.blk!=null && last.blk===p.blk` 替换末点，其余 push）→ `<2` 全 null；`sw = _detectSwingsOnArr(blkArr, swingPct)`（`swingPct = valid finite >0 ? fp.flexFallSwingPct : 8`）；`sw.lastDir===null` → 全 null；`lastDir==-1`：`hp=sw.points[last]`，`sec = Math.max(0, round2((now-hp.dt)/1000))`；`lastDir==0`：`lastP.price > blkArr[0].price` → `sec=0`，否则 `maxP = blkArr` 最早最高价，`sec = Math.max(0, round2((now-maxP.ts)/1000))`；`lastDir==1` → `sec=0` | 否（独立 helper） | 点数<2 / 归并后<2 / 无定向 → null；上涨 → 0（深度 null）；同块夹子免疫 | A1 AI 夹子：同块买 +9% 卖回 → 柔性 sec=14（深度 50.5）；B1 轻度回弹 +6.5%（<8%）不断腿 sec=12 → 实质 +10% 重置 sec=0；null-blk 三点 2e-6→1.8e-6→1.6e-6 → 3/20 | `_test_flex_fall_leg` A1/B1/B2/C1；§7.4 |
| 64 | `fallLegDepthPctFlex` | number %\|null | 同函数：`lastDir==-1`：`hp.price>0 && lastP.price<hp.price ? round2((1 - lastP.price/hp.price)*100) : null`；`lastDir==0` 且不涨分支：`maxP.price>0 && lastP.price<maxP.price ? round2((1 - lastP.price/maxP.price)*100) : null`；上涨/`lastDir==0` 且 `lastP>blkArr[0].price` → null | 否 | 同 #69 的边界；同块夹子取同块末价 | A1 → 50.5；B1 → 51；C1 pre → 20、post → 30；B1 实质反弹后 → null | 同上 |
| 68 | `fallLegSecAfterEntry` | number s\|null | 仅 `_need('fallLegSecAfterEntry') \|\| _need('fallLegDepthPctAfterEntry')` 时调用 `applyFallAfterEntry()`：`if out.fallLegSec==null \|\| buyAt==null \|\| typeof now!=='number' \|\| !isFinite(now) \|\| now<buyAt → return`（保持 null）；`holdSec = Math.max(0, round2((now-buyAt)/1000))`；`isNewLeg = out.fallLegSec <= holdSec`；`SecAfterEntry = round2(Math.min(out.fallLegSec, holdSec))` | **是**（任一 AfterEntry 键需要） | 无腿/无持仓锚（`_lastPositionKey` 空或 pos 缺失）/now<buyAt → null；上涨中（fallLegSec=0）且 buyAt 有值 → 0；腿起点=买入时刻走新腿（≤ 含等） | N0 无仓 → null；N1 买入后停滞 2s → 2；N2 续跌 7s → 7；N3 反弹确认 → 0；N4 新腿 → 5；N5 fire 价 0 → Sec 照算 7；N6 buySignalAt 缺失回落 buyTime → 5；N7 腿晚于买入 → 5 | `_test_uptrend` N0–N8 |
| 63 | `fallLegDepthPctAfterEntry` | number %\|null | 同 `applyFallAfterEntry`：`if out.fallLegDepthPct==null \|\| !isFinite → 保持 null`；`isNewLeg` → `= out.fallLegDepthPct`；否则 `if buyPxBnb!=null && out.fallLegDepthPct < 100 && lastP.price > 0`：`fallStartPrice = lastP.price / (1 - depth/100)`；若 `>0`：`depthAtBuy = (1 - buyPxBnb/fallStartPrice)*100`；`AfterEntry = round2(depth - depthAtBuy)` | **是** | 旧腿无 fire 价（`buyPriceBnb>0` 且有限才有效）/全腿深度≥100/现价≤0 → null；新腿=全腿深度；旧腿=全腿−买入时刻已存在深度（可负=反弹） | N1 10−10=0；N2 16.67−10=6.67；N3 null；N4 7.69（新腿）；N5 null；N7 10 | 同上 N1–N8 |
| 70 | `fallLegSecFlexAfterEntry` | number s\|null | `_flexFallLegFactors` 内同构换算：`_pos = _lastPositionKey ? _positions.get(...) : null; buyAt = pos ? (buySignalAt ?? buyTime ?? null) : null`；`if sec!=null && buyAt!=null && typeof now==='number' && isFinite(now) && now >= buyAt`：`holdSec = Math.max(0, round2((now-buyAt)/1000))`；`isNewLeg = sec <= holdSec`；`SecAfterEntry = round2(Math.min(sec, holdSec))` | 否（flex helper 恒算） | 无锚 → null；上涨中 sec=0 且有锚 → 0；与 #68 同构（但基于 flex 腿） | A1 → 14；B1 pre → 12；B2（factorParams 12%）→ 10；C1 pre 无仓 null、post → 5；B1 实质反弹后 → 0 | `_test_flex_fall_leg` A1/B1/B2/C1 |
| 65 | `fallLegDepthPctFlexAfterEntry` | number %\|null | 同构：`depth = out.fallLegDepthPctFlex`；若 `depth!=null && isFinite`：`isNewLeg → depth`；否则 `buyPxBnb != null && depth < 100 && lastP.price > 0`：`fallStartPrice=lastP.price/(1-depth/100)`；`>0` → `round2(depth - (1-buyPxBnb/fallStartPrice)*100)` | 否 | 同 #63 的边界（flex 版） | C1 post 全腿 30 − 已跌 20 = 10；B1 实质反弹后 → null | 同上 |

- `buyAt` 取值：`pos.buySignalAt ?? pos.buyTime ?? null`（**nullish coalescing**，与部分 T4f 键 `??` 一致；0 也算有效值）；`buyPxBnb = (typeof pos.buyPriceBnb==='number' && isFinite && >0) ? value : null`。
- `applyFallAfterEntry` 在 dir==-1（fallStart 存在）与 lastDir==1（fallLegSec=0）被调用；dir==0 下跌早退分支也调用；dir0 上涨/早退点不足不调用（保持 null）。
- `fallMaxDropWithin(startTs)` 精确伪代码与单调队列见 §7.3。

### 6.10 腿内空窗分界（#71–#75，5 键；`_trendCognitionFactors` L7989–8023）

`_need` 条件：`_need('legMaxGapSec') || _need('legGapRatioPct') || _need('legPreGapBuyBnb') || _need('legPostGapBuyBnb') || _need('legPrePostBuyRatioPct')` 且 `legStart` 存在（dir0 上涨 / dir1；dir==-1 或早退不进入，保持默认 `pre=0,post=0,其余 null`）。原料 `state._blockBuyAgg`（Map blk→{t,b,bnbB,wallets}，T4e 写）：
```
blkArr = []
for [blk, bb] of state._blockBuyAgg:                       // Map 插入序
    if (typeof bb.t === 'number' && bb.t >= legStart.ts - 1 && bb.t <= now)
        blkArr.push({t: bb.t, buyBnb: bb.bnbB || 0})
blkArr.sort((a,b) => a.t - b.t)                            // 稳定升序
if blkArr.length >= 2:
    maxGap = 0; gapIdx = -1
    for i=1..: g = blkArr[i].t - blkArr[i-1].t; if (g > maxGap) { maxGap = g; gapIdx = i }  // 严格 >
    legDur = now - legStart.ts
    if (legDur > 0):
        out.legMaxGapSec = round2(maxGap / 1000)
        out.legGapRatioPct = round2(maxGap / legDur * 100)
        if (gapIdx >= 1):
            gapStart = blkArr[gapIdx-1].t
            pre = Σ b.buyBnb for b.t <= gapStart
            post = Σ b.buyBnb for b.t > gapStart
            out.legPreGapBuyBnb = round4(pre)
            out.legPostGapBuyBnb = round4(post)
            out.legPrePostBuyRatioPct = post > 0 ? round2(pre / post * 100) : null
```

| # | 键 | 类型 | 公式 | 边界/null | 最小例（测试 A1–A4） | 测试锚 |
|---:|---|---|---|---|---|
| 72 | `legMaxGapSec` | number s\|null | 相邻块 `t` 最大间隔 ms /1000 round2 | 腿内块<2 / legDur≤0 / 无 legStart → null（注意 `legDur<=0` 时连 `legGapRatioPct` 也 null） | ab53：96s；无大空窗 3 块 1s 间隔 → 1；同时间戳 → 0；下跌无腿 → null | `_test_leg_gap_split_shape` A1–A4 |
| 71 | `legGapRatioPct` | number %\|null | `maxGap / (now - legStartTs) *100` round2 | 同上 | ab53：96/101≈95.05；3 块 → 50；同 ts → 0；无腿 → null | 同上 |
| 74 | `legPreGapBuyBnb` | number BNB | 最大空窗前段（`t <= gapStart`）块买额 `Σ bnbB` round4 | 默认 0；块<2 / legDur≤0 / `gapIdx<1`（最大间隔为 0）→ 保持 0（不越界） | ab53：1.2；3 块：最大空窗首二块间 → pre=0.3；同 ts → 0；无腿 → 0 | 同上 |
| 73 | `legPostGapBuyBnb` | number BNB | 后段（`t > gapStart`）sum round4 | 同上 | ab53：0.2；3 块：0.6；同 ts → 0；无腿 → 0 | 同上 |
| 75 | `legPrePostBuyRatioPct` | number %\|null | `post>0 ? round2(pre/post*100) : null` | 默认 null；`gapIdx<1` / post=0 / 无腿 → null | ab53：600；3 块：0.3/0.6→50；同 ts → null；无腿 → null | 同上 |

- 注意 `bb.t >= legStartTs - 1` 的 **-1ms 容差**（JS 原码 L7994）；`bb.t <= now` 上界（as-of 防前视）；`buyBnb = bb.bnbB || 0`（缺失/NaN/0→0）。
- `blkArr` 按 `t` 稳定排序；`gapIdx` 在多个相等最大间隔时取**首个**（严格 `>` 更新）；`gapStart` 为该间隔前块时间；`pre/post` 用时间比较（`<=`/`>`），不是下标（同 ts 多个块会同时归入 pre 或 post，取决于 gapStart）。

### 6.11 有交易块窗 + 块跨度（#76–#80，5 键；JS L8036–8056, L7433–7444）

原料：`state._tradedBlockPrices` 链（T4a 写：每块末可靠价 `{blockNumber, ts, price}`，同块末笔更新、>60 裁到 40；`_tradedBlockCount` 全史计数不回退）与 `state._tradedBlockCount`。

| # | 键 | 类型 | 公式 | 边界/null | 最小例 | 测试锚 |
|---:|---|---|---|---|---|---|
| 76 | `tradedBlkChg10Pct` | number %\|null | `chain.length < 11 ? null : (base=chain[len-1-10].price; last=chain[len-1].price; (base>0 && last>0) ? round2((last/base - 1)*100) : null)` | 块数不足 N+1 → null；基础价/末价≤0 → null（零价可靠 tick 不进链） | 20 点 1.1^k → parseFloat((1.1^10-1)*100)（B1） | `_test_traded_block_chg` B1–B4；`_test_traded_block_prune_survival` A3–A4 |
| 77 | `tradedBlkChg20Pct` | 同上 | `chain.length < 21 ? null : ...（N=20，base=chain[len-21]）` | 同上 | 21 块 1.1^20；20 块（B2）→ null | 同上 |
| 78 | `tradedBlkChg5Pct` | 同上 | `chain.length < 6 ? null : ...（N=5，base=chain[len-6]）` | 同上 | 6 点 1.1 → 61.05；5 点 → null；0x5287 4 块 → null | 同上；`_test_traded_block_prune_survival` |
| 79 | `tradedBlkCount` | integer | `state._tradedBlockCount`（**即使 chain 空也输出**；传 `state._tradedBlockCount`，不读 chain.length） | 空态 0；跨 prune 保留（T4a 实例级 Map 重挂）；裁剪不回退 | 70 块裁剪后 chain 49、count 70（A2）；空态 0 | 同上 A2/B3；`_test_traded_block_prune_survival` |
| 80 | `minMaxBlockSpan` | integer\|null | `_blockRiseLegFactors`: `chain.length < 2 → null`；否则全链扫描 `if price < minPrice → minIdx=i; if price > maxPrice → maxIdx=i`（严格，并列取最早）；返回 `Math.abs(maxIdx - minIdx) + 1` | 块<2 → null；先涨后跌再拉底在峰后也按绝对差 | 慢涨 5 块（1.0→1.8）→ 5；底峰相邻 4 块 → 2；先峰后底再拉 → 3 | `_test_block_rise_leg` 全节 |

### 6.12 渐进键缺席 / `neededKeys`（T4i 对照）

- 空态 80 键形状（实测）：**23 键缺席**（`trendCV, trendConsecutiveDowns, trendDrawdownFromWindowHigh, trendMedianUp, trendPriceUp, trendRecentDownCount, trendRecentDownRatio, trendRiseRatio, trendSlope, trendStrengthScore, trendTotalReturn` + `holderTrendCV, holderTrendConsecutiveDecreases, holderTrendGrowthRatio, holderTrendHolderCountUp, holderTrendMedianUp, holderTrendRecent4RiseCount, holderTrendRecentDecreaseCount, holderTrendRecentDecreaseRatio, holderTrendRiseRatio, holderTrendSlope, holderTrendSlopeExSniper, holderTrendStrengthScore`）= `getFactorKeys` 显式补入的 23 键；
- 其余 57 键在场：**10 个 `0`**：`launchMaxPullbackPct, launchPullbackN, relTrades180s, relTrades60s, trendDataPoints, holderTrendDataPoints, holderTrendDataPointsExSniper, legPostGapBuyBnb, legPreGapBuyBnb, tradedBlkCount`；**47 个 `null`**（实测精确清单）：`athVsFloorPct, athVsLaunchPct, currentVsFloorPct, currentVsLaunchPct, launchConstVsPct, launchMinVsFloorPct, minVsFirstPricePct, mcapFromPeakPct, minMcap180s, minMcap300s, minCurVs180sPct, minCurVs300sPct, priceVsMean180Pct, holderFastDrawdownAbs, holderFastDrawdownDropBlocks, holderFastDrawdownHit, holderFastDrawdownReboundJump, holderFastDrawdownRecoveryBlocks, holderFastDrawdownRecoveryMs, holderRecent4BlockNetChange, rsi14Sec, rsi9Bar5mRt, riseConcentrationEndPct, riseConcentrationPct, riseLegAmplPct, riseLegSec, riseLegStartVsFirstPct, riseLegTailJumpSharePct, surgeStartSec, swingDirSwitchN, tradedBlkConcPct, fallLegDepthPct, fallLegDepthPctAfterEntry, fallLegDepthPctFlex, fallLegDepthPctFlexAfterEntry, fallLegMaxDrop3sPct, fallLegSec, fallLegSecAfterEntry, fallLegSecFlex, fallLegSecFlexAfterEntry, legGapRatioPct, legMaxGapSec, legPrePostBuyRatioPct, tradedBlkChg10Pct, tradedBlkChg20Pct, tradedBlkChg5Pct, minMaxBlockSpan`。
- 渐进激活门槛：trend 族 len≥2 发 7 键、len≥4 再发 4 键；holderTrend 族 len≥2 发 growth/rise/CV/recentDecrease*/consecutiveDecreases + recent4（<5 显式 null）、len≥4 发 direction/slope/strength、exSniper≥4 才发 SlopeExSniper；`holderTrendDataPointsExSniper` 恒发；`holderTrendDataPoints` 恒发；`trendDataPoints` 恒发。
- `neededKeys` 慢路径（`_buildFactorMap(state, now, {neededKeys})`，T4i；QA B5 已按 JS 探针逐组写死）：
  - **anchors 族（恒算，无 `_need` 门控）**：`athVsFloorPct, athVsLaunchPct, currentVsFloorPct, currentVsLaunchPct, launchConstVsPct, launchMinVsFloorPct, minVsFirstPricePct, mcapFromPeakPct` 在 `_buildFactorMap` 字面量 IIFE/表达式无条件计算（即使 neededKeys 未请求也输出实际值）。
  - **block 键（被门控，未请求回默认）**：`tradedBlkChg5/10/20Pct`、`tradedBlkCount`（L10047–10049 门控 `_needAny(['tradedBlkChg5Pct',...,'tradedBlkCount'])`，未请求默认 `{null,null,null,0}`）、`minMaxBlockSpan`（L10045–10046 `_need('minMaxBlockSpan')`，未请求默认 `null`）。实测 `new Set()`：`tradedBlkCount=0`（非 state 历史计数）、`minMaxBlockSpan=null`；仅请求 `swingDirSwitchN`（触发 trendCog）时 block 键仍 `0/null`。
  - **trend**：`_needTrend = _needAny(_TREND_FACTOR_KEYS)`；若 neededKeys 不含任何 trend 键 → `prices=[]`（不读 `_priceSeries`）→ `trendDataPoints=0`（字面量仍输出），渐进 trend 键全部缺席。
  - **trendCog**：`_needAny(_TREND_COG_FACTOR_KEYS)` 为假 → 默认对象（`legPreGapBuyBnb/legPostGapBuyBnb=0`，`launchPullbackN/launchMaxPullbackPct` 及其余均为 null）；为真（如请求 `swingDirSwitchN`）→ 传 `_neededKeys` 给 `_trendCognitionFactors` 做 `_need` 门控，字面量仍输出 21 键；未请求的昂贵键因 `_need` 保持 null；**组内非门控键（`riseLegSec/fallLegSec/launchPullbackN/launchMaxPullbackPct` 等）照算 state 值**。仅请求 `rsi14Sec`/`fallLegSecFlex`/holderTrend/holderHistory 时 trendCog 组未触发 → pullback 两键为 `null`。
  - **flex**：`_needAny(_FLEX_FALL_FACTOR_KEYS)` 为假时默认对象输出 4 个 null（键在场）。
  - **window floor**：`_needAny(_WINDOW_FLOOR_FACTOR_KEYS)` 为假时 `_wf` 不计算，输出默认 `minMcap*=null, relTrades*=0, priceVsMean180Pct=null`。
  - **RSI**：`_need('rsi14Sec')`/`_need('rsi9Bar5mRt')` 为假时字面量输出 null（键在场）。
  - **holderTrend**：块 `if (_needAny(_HOLDER_TREND_FACTOR_KEYS))` → 不含则 14 键全缺席；含则块内**所有**达门槛键输出（无单键过滤）；仅请求 holderTrend 键时 trendCog/blocks 仍为默认。
  - **holderHistory**：`_needAny` 为假 → 7 键缺席。
  - **子集快速路径（`_buildSubsetFactorMap`）的 T4c 成员（QA B4 实测）**：`_SUBSET_FAST_KEY_LIST` 含 **25 个 T4c 键**：`athVsFloorPct, athVsLaunchPct, currentVsFloorPct, currentVsLaunchPct, fallLegSec, launchConstVsPct, launchMinVsFloorPct, mcapFromPeakPct, minCurVs180sPct, minCurVs300sPct, minMaxBlockSpan, minMcap180s, minMcap300s, priceVsMean180Pct, relTrades180s, relTrades60s, riseConcentrationPct, riseLegAmplPct, riseLegSec, surgeStartSec, tradedBlkChg10Pct, tradedBlkChg20Pct, tradedBlkChg5Pct, tradedBlkConcPct, tradedBlkCount`（**含 `surgeStartSec`，不是「不含 surge」**）。**不在 fast list** 的 T4c 键：`trend*`（含 `trendDataPoints`）全部、`holderTrend*` 全部、`holderHistory*` 全部、`flex*` 全部、`rsi*`、`AfterEntry*`（`fallLegSecAfterEntry/fallLegDepthPctAfterEntry`）、`legGap*`（4 键 + `legPrePostBuyRatioPct`）、`fallLegDepthPct`、`riseConcentrationEndPct`、`riseLegStartVsFirstPct`、`riseLegTailJumpSharePct`、`swingDirSwitchN`、`minVsFirstPricePct`、`launchPullbackN/launchMaxPullbackPct`。请求不在 fast list 的键会回退慢路径。
  - **`_ORGANIC_SHAPE_DEPENDENCY_KEYS` 依赖扩张**：FA L1339–1343 的 12 键含 **3 个 T4c 键** `currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan`；当 `neededKeys` 含 `secSinceOrganicShape` 时 `_neededKeys/_effNeeded` 会并入这 12 键（FA L9197–9200 / L9755–9758），慢路径与子集快路径都会额外物化这 3 个 T4c 键（`tradedBlkCount/minMaxBlockSpan` 由默认变为实际值）——T4i 对拍不得漏。
  - **T4i 边界（QA N9）**：T4c 验收 = 完整路径 + `_trendCognitionFactors`/helpers 的 `neededKeys` 逐位对拍（直接调用）；`_buildFactorMap` 慢路径/`_buildSubsetFactorMap` 子集路径的接线与 `_test_backtest_trigger_factor_subset` B4 全量回归归 T4i（除非 Lead 把 T4i 并入本片）。

---

## 7. 相关 helper 逐分支伪代码与行号

### 7.1 `windowFloorStats(arr, lastPruned, now, winSec)`（L417–449）与 `_dualWindowFloorStats(arr, lastPruned, now)`（L461–517）

```
windowFloorStats:
  if !(now > 0) || !(winSec > 0) return {minPrice:null, relTrades:0}
  cutoff = now - winSec*1000
  minPrice = Infinity; relTrades = 0; hasAnchor = false
  if arr:
    for i = len-1 down to 0:
      pt = arr[i]
      if pt.ts > now: continue                      // 严格忽略未来点
      if pt.ts > cutoff:
        if pt.price > 0: relTrades++; minPrice = min(minPrice, pt.price)
      else:
        if pt.price > 0: minPrice = min(minPrice, pt.price); hasAnchor = true; break
        // 注意：遇到 ts<=cutoff 且 price<=0 时不停（循环继续；不会在 0 价点定锚）
  if !hasAnchor && lastPruned && lastPruned.ts <= cutoff && lastPruned.price > 0:
    minPrice = min(minPrice, lastPruned.price); hasAnchor = true
  return { minPrice: (hasAnchor && isFinite(minPrice)) ? minPrice : null, relTrades }

_dualWindowFloorStats:
  if !(now > 0) return {min180:null,cnt180:0,mean180:null,min300:null,cnt300:0,cnt60:0}
  cut60 = now-60000; cut180 = now-180000; cut300 = now-300000
  min180=Infinity,cnt180=0,has180=false; min300=Infinity,cnt300=0,has300=false; cnt60=0; sum180=0
  if arr:
    for i = len-1 down to 0:
      pt = arr[i]
      if pt.ts > now: continue
      p = pt.price
      if !(p > 0): continue
      if pt.ts > cut60: cnt60++
      if pt.ts > cut180:
        cnt180++; cnt300++; sum180 += p
        min180=min(min180,p); min300=min(min300,p)
      else:
        if !has180: min180=min(min180,p); has180=true
        if pt.ts > cut300:
          cnt300++; min300=min(min300,p)
        else:
          min300=min(min300,p); has300=true; break
  if lastPruned && lastPruned.price > 0:
    if !has180 && lastPruned.ts <= cut180: min180=min(min180,lastPruned.price); has180=true
    if !has300 && lastPruned.ts <= cut300: min300=min(min300,lastPruned.price); has300=true
  return { min180: (has180 && isFinite(min180))?min180:null, cnt180, mean180: cnt180>0 ? sum180/cnt180 : null,
           min300: (has300 && isFinite(min300))?min300:null, cnt300, cnt60 }
```
- 窗口为 `(cutoff, now]`（严格 `>` 入窗、`ts<=cutoff` 为延续锚点，**锚价参与 min 但不计 relTrades**）；`windowFloorStats` 逆扫遇首个 `<=cutoff` 正价点即 break；`_dual` 的 else 分支（`!has180`）记录 180 锚，再按 cut300 分派继续扫（若在 300 窗外且未 break 会继续向前，直到遇到 `ts<=cut300` 且正价才 break）——与两次 `windowFloorStats` 逐位等价（200 组随机对拍测试 A4）。`minPrice` 需 `hasAnchor && Number.isFinite`；未满窗无锚 → null；`relTrades/cnt*` 照数（无上界 ts>now 被跳过）。`lastPruned` 仅当 `ts <= cutoff` 且 `price>0` 且对应窗未得锚时补齐。
- Rust 实现纯函数 `window_floor_stats(&[RelPricePoint], Option<&PrunedPoint>, now_ms, win_sec) -> (Option<f64>, i64)`、`dual_window_floor_stats(...) -> DualWindowFloorStats`；`now_ms` 与 `win_sec` 通过 JS 比较语义（`now > 0`、`winSec > 0`；Rust now i64，winSec 常量 180/300）。

### 7.2 `_pushPriceSeriesPoint(state, ts)`（L5941–5951）

见 §5.2；注意 `Math.floor(ts / 1000 / SERIES_BUCKET_SEC)`（先 /1000 得毫秒秒数可能小数，再 /10，再 floor；对非整秒 ts 与 `Math.floor(ts/10000)` 等价，但按 JS 浮点式计算顺序实现最稳）。调用点：`processTick` priceAccepted 分支末尾（L2772）。

### 7.3 `_trendCognitionFactors(state, now, neededKeys = null)`（L7608–8025）

签名：`_need = (k) => !neededKeys || neededKeys.has(k)`；随后 `arr = state._relPriceTrend; sw = _trendSwingsOf(arr)`。输出对象初始化（21 个键；`legPreGapBuyBnb/legPostGapBuyBnb=0` 其余 null；`launchPullbackN/MaxPullback` 初 null 后在早退/末尾填 state 值）。

**`fallMaxDropWithin(startTs)`（L7615–7637）**：
```
lo = arr.length
while (lo > 0 && arr[lo-1].ts >= startTs) lo--      // 找首个 ts>=startTs 的下标（自尾向头）
n = arr.length - lo
if n <= 0 return null
dq = []                                              // 存相对索引 i（0..n-1），价格从前到后递增（队首=时间最远且最低）
maxDrop = 0
for i = n-1 down to 0:
    pi = arr[lo+i]
    while (dq.length && arr[lo+dq[0]].ts - pi.ts > FALL_DUMP_WINDOW_MS(3000)) dq.shift()   // 窗含端点（ts 差<=3000）
    minP = dq.length ? arr[lo+dq[0]].price : pi.price
    if (pi.price > 0):
        d = (1 - minP / pi.price) * 100
        if (d > maxDrop) maxDrop = d
    while (dq.length && arr[lo+dq[dq.length-1]].price >= pi.price) dq.pop()   // 被当前点支配
    dq.push(i)
return round2(maxDrop)
```
（`n=1` 时 dq 空 → minP=pi.price → d=0 → 返回 0；`pi.price<=0` 不更新；E7c 300 条随机序列与朴素 O(n²) 对拍容差 0.011。）

**`applyFallAfterEntry()`（L7700–7719）**：见 §6.9（`_pos` 从 `state._lastPositionKey`；`buyAt = pos ? (pos.buySignalAt ?? pos.buyTime ?? null) : null`；`buyPxBnb` 校验；`now` 为 number 且 finite；`now>=buyAt`；`holdSec=max(0,round2((now-buyAt)/1000))`；`isNewLeg = fallLegSec <= holdSec`；两键换算 + 旧腿反推 `fallStartPrice = lastP.price/(1 - depth/100)`（100% 不可反推 → null）；`depthAtBuy=(1-buyPx/fallStartPrice)*100`；`round2(depth - depthAtBuy)`）。

**主流程**：
```
out = {...§6.8/6.9/6.10 初值...}
if (arr.length < 2 || sw.lastDir === null):
    out.launchPullbackN = state._trendPullbackN; out.launchMaxPullbackPct = state._trendMaxPullbackPct; return out
lastP = arr[arr.length-1]
_pos / buyAt / buyPxBnb 解析（见上）
def applyFallAfterEntry() {...}
// dir==0 且不涨早退
if (sw.lastDir === 0 && !(lastP.price > arr[0].price)):
    out.launchPullbackN = state._trendPullbackN; out.launchMaxPullbackPct = state._trendMaxPullbackPct
    maxP = arr[0]; for p of arr: if p.price > maxP.price: maxP = p
    out.fallLegSec = max(0, round2((now - maxP.ts)/1000))
    if (maxP.price > 0 && lastP.price < maxP.price): out.fallLegDepthPct = round2((1 - lastP.price/maxP.price)*100)
    if (_need('fallLegMaxDrop3sPct')) out.fallLegMaxDrop3sPct = fallMaxDropWithin(maxP.ts)
    if (_need('fallLegSecAfterEntry') || _need('fallLegDepthPctAfterEntry')) applyFallAfterEntry()
    return out
// legStart
legStart = null
if (sw.lastDir === 1):
    lp = sw.points[last]; legStart = {ts: lp.dt, price: lp.price}
else if (sw.lastDir === 0):
    minP = arr[0]; for p of arr: if p.price < minP.price: minP = p; legStart = minP
else: // lastDir === -1
    out.riseLegSec = 0
// ① rise 族（legStart 存在时）
if (legStart):
    out.riseLegSec = max(0, round2((now - legStart.ts)/1000))
    if (legStart.price > 0):
        out.riseLegAmplPct = round2((lastP.price/legStart.price - 1)*100)
        if (state._relFirstPriceBnb > 0) out.riseLegStartVsFirstPct = round2((legStart.price/state._relFirstPriceBnb - 1)*100)
    if (_need('riseConcentrationPct') && ampl !== null && ampl >= 5):
        [起点切桶：见下方两条等价路径；结果 out.riseConcentrationPct = ampl>0 ? round2(maxBucketRise/ampl*100) : null]
    if (_need('riseConcentrationEndPct') && ampl !== null && ampl >= 5):
        [终点切桶：见下方；结果 out.riseConcentrationEndPct = ampl>0 ? round2(maxBucketRise/ampl*100) : null]
    if (_need('riseLegTailJumpSharePct') && lastP.price > legStart.price):
        [窗 [lastP.ts-3000, lastP.ts] 内 minTail>0；值 = round2(clamp(0,100,(lastP.price-minTail)/(lastP.price-legStart.price)*100))]
// ② fall 族
fallStart = null
if (sw.lastDir === -1):
    hp = sw.points[last]; fallStart = {ts: hp.dt, price: hp.price}
else if (sw.lastDir === 1):
    out.fallLegSec = 0
if (fallStart):
    out.fallLegSec = max(0, round2((now - fallStart.ts)/1000))
    if (fallStart.price > 0 && lastP.price < fallStart.price): out.fallLegDepthPct = round2((1 - lastP.price/fallStart.price)*100)
    if (_need('fallLegMaxDrop3sPct')) out.fallLegMaxDrop3sPct = fallMaxDropWithin(fallStart.ts)
    if (_need('fallLegSecAfterEntry') || _need('fallLegDepthPctAfterEntry')) applyFallAfterEntry()
else if (out.fallLegSec === 0):
    if (_need('fallLegSecAfterEntry') || _need('fallLegDepthPctAfterEntry')) applyFallAfterEntry()
// ③ surgeStartSec（_need 见 §6.8）
// ④ out.launchPullbackN/Max = state 值
// ⑤ swingDirSwitchN（_need）
// ⑥ tradedBlkConcPct（_need && legStart）
// ⑦ legGap 族（_need 任一 && legStart）
return out
```

**`riseConcentrationPct` 起点切两条路径（L7762–7823）**：
```
legStartTs = legStart.ts; lastTs = lastP.ts; W = 10000
K = lastTs > legStartTs ? Math.ceil((lastTs - legStartTs) / W) : 0
maxBucketRise = null
if (arr.length > 64 && K > 1):                                  // 单趟优化路径
    endIdx = Int32Array(K).fill(-1); endPx = Float64Array(K)     // 默认 0
    baseIdx = Int32Array(K).fill(-1); basePx = Float64Array(K)
    for i in 0..arr.length-1:
        p = arr[i]; rel = p.ts - legStartTs
        kBase = Math.ceil(rel / W); if (kBase < 0) kBase = 0
        kEnd = kBase - 1; if (kEnd < 0) kEnd = 0
        if (kBase < K) { baseIdx[kBase] = i; basePx[kBase] = p.price }
        if (kEnd < K)  { endIdx[kEnd] = i;  endPx[kEnd] = p.price }
    bI = -1; bP = 0; eI = -1; eP = 0
    for k in 0..K-1:
        if (baseIdx[k] > bI) { bI = baseIdx[k]; bP = basePx[k] }
        if (endIdx[k] > eI)  { eI = endIdx[k];  eP = endPx[k] }
        base = bI >= 0 ? bP : legStart.price
        end = eI >= 0 ? eP : null
        if (end === null) break
        if (base > 0):
            rise = round2((end/base - 1)*100)
            maxBucketRise = maxBucketRise===null || rise > maxBucketRise ? rise : maxBucketRise
else:                                                            // 直扫路径
    for k = 0; ; k++:
        lo = legStartTs + k*10000; hi = lo + 10000
        if (lastTs <= lo) break
        base = legStart.price; end = null
        for p of arr: if (p.ts <= lo) base = p.price; if (p.ts <= hi) end = p.price
        if (end === null) break
        if (base > 0):
            rise = round2((end/base - 1)*100)
            maxBucketRise = maxBucketRise===null || rise > maxBucketRise ? rise : maxBucketRise
        if (hi >= lastTs) break
if (maxBucketRise !== null && out.riseLegAmplPct > 0)
    out.riseConcentrationPct = round2(maxBucketRise / out.riseLegAmplPct * 100)
```
- 直扫路径 `base` 从 `legStart.price` 开始，遍历中每遇 `p.ts <= lo` 都覆盖（链序即最近的）；`end` 取 `p.ts <= hi` 的最后一点（无则 null break）；最后一桶在 `hi < lastTs` 继续，`hi >= lastTs` 算完停；`lastTs <= lo` 立即停（腿起点=末点 → null）。
- 优化路径 `baseIdx/endIdx` 取每桶区间内**数组序最大下标**；前缀 max 下标与直扫等价（含乱序 ts 扰动测试 B1）；`kBase=ceil(rel/W)` 是 R 的桶归属（`(legStartTs+kW, legStartTs+(k+1)W]`），`kEnd=kBase-1` 对应上一个桶终点；边界 `kBase>=K`/`kEnd>=K` 忽略；初始值 -1/0；prefix 从 k=0 递增。
- 两条路径必须逐位等价（`f64` 运算顺序一致）；保留直扫路径作单测参考。

**`riseConcentrationEndPct`（L7833–7859）**：
```
nodes = []; for (t = lastTs; t > legStart.ts; t -= W) nodes.push(t); nodes.push(legStart.ts)
priceAtNode(t): binary search arr 中最后一个 ts <= t 的下标 ans；ans>=0 ? arr[ans].price : null
                                 // ⚠ 依赖 arr 按 ts 非降（_relPriceTrend 链序）；乱序 ts 下与直扫可不同，按 JS 二分原样实现
maxBucketRise = null
for k = 0; k + 1 < nodes.length; k++:
    end = priceAtNode(nodes[k]); base = priceAtNode(nodes[k+1])
    if (!(end > 0) || !(base > 0)) continue
    rise = round2((end/base - 1)*100)
    maxBucketRise = maxBucketRise===null || rise > maxBucketRise ? rise : maxBucketRise
if (maxBucketRise !== null && out.riseLegAmplPct > 0)
    out.riseConcentrationEndPct = round2(maxBucketRise / out.riseLegAmplPct * 100)
```
- 节点降序（`lastTs` 起每次 -W 直到 ≤ legStart.ts，再 push legStart.ts）；桶区间 `[nodes[k+1], nodes[k]]`，`end=priceAtNode(nodes[k])`（≤结尾时刻最近价），`base=priceAtNode(nodes[k+1])`（起点时刻最近价）；半开/截断由节点定义实现（越过腿起点自然只用 legStart 节点）。`P3` 腿长整 10s 倍数 → 两键相等；`P0` 腿起点=末点 → nodes 仅 1 个 → 循环 0 次 → null。

**`riseLegTailJumpSharePct`（L7865–7876）**：
```
winStart = lastP.ts - RISE_LEG_TAIL_WINDOW_MS(3000)
minTail = Infinity
for p of arr:
    if (p.ts < winStart) continue
    if (p.ts > lastP.ts) break
    if (p.price > 0 && p.price < minTail) minTail = p.price
if (minTail !== Infinity):
    out.riseLegTailJumpSharePct = round2(Math.max(0, Math.min(100, (lastP.price - minTail) / (lastP.price - legStart.price) * 100)))
```
（窗含左端 `ts === winStart`；`lastP.price > legStart.price` 才进入；若 arr 非升序 `break` 语义按 JS 原样。）

**`surgeStartSec`（L7915–7946）**与 **`swingDirSwitchN`（L7954–7960）**：见 §6.8（逐行已给）。注意 A6：wakeTs 只由 gap≥30000 且相对末价涨幅≥8% 的点构成（取最后一个/最晚 ts 的，因循环自 i=1 递增覆盖）；低点搜索只扫 `wakeTs` 之前的点（`p.ts >= hiBound` 只更新 afterMin 不判谷）；`startTs` 取两者更晚者（wakeTs>lowTs 取 wakeTs）。

**`tradedBlkConcPct`（L7967–7984）**：见 §6.8（依赖 `legStart` 与 `out.riseLegAmplPct`；`seg` 用 `b.ts >= legStart.ts` 过滤；`prev` 初始 legStart.price 并在每块后无条件更新为 b.price；`maxBlkRise` 仅在 `prev>0 && b.price>0` 时算，否则该块不产 rise 但 prev 仍更新；`seg` 可含无可靠价的块? chain 仅可靠价块）。

**`legGap`（L7989–8023）**：见 §6.10。

### 7.4 `_flexFallLegFactors(state, now)`（L7537–7606）

见 §6.9 #69/#64/#70/#65。关键顺序与边界：
1. 输出 4 键初值 null；`arr = state._relPriceTrend`；非数组或 len<2 → 返回全 null。
2. 同块归并：`blkArr=[]`；for p of arr：`if (blkArr.length && p.blk != null && blkArr[last].blk === p.blk) blkArr[last] = p; else blkArr.push(p)`（**非 null 同块才合并**；保留该块最后一笔；`blk=null` 连续点均保留）。
3. `blkArr.length < 2` → 返回全 null。
4. `swingPct = (typeof fp.flexFallSwingPct === 'number' && isFinite && >0) ? value : 8`。
5. `sw = _detectSwingsOnArr(blkArr, swingPct)`；`if (sw.lastDir === null) return out`（全 null）。
6. `lastP = blkArr[last]`；按 lastDir 三分支计算 sec/depth（-1 用 `sw.points[last]` hp；0 时 `lastP.price > blkArr[0].price` → sec=0 depth null；否则 maxP=最早最高价，sec/ depth；1 时 sec=0 depth null）。
7. `AfterEntry` 两键换算：`_pos = state._lastPositionKey ? state._positions.get(_lastPositionKey) : null`；`buyAt = _pos ? (_pos.buySignalAt ?? _pos.buyTime ?? null) : null`；`buyPx = (_pos && typeof _pos.buyPriceBnb==='number' && isFinite && >0) ? value : null`；`if (out.fallLegSecFlex != null && buyAt != null && typeof now==='number' && isFinite(now) && now >= buyAt)`：holdSec、isNewLeg、SecAfterEntry、DepthAfterEntry（公式同 §6.9；深度条件 `fallLegDepthPctFlex != null && isFinite`）。
8. 返回 4 键对象。

### 7.5 `_blockRiseLegFactors(state)`（L7433–7444）与 `_tradedBlockChgFactors(state)`（L8036–8056）

```
_blockRiseLegFactors(state):
  chain = state._tradedBlockPrices
  out = {minMaxBlockSpan: null}
  if (!Array.isArray(chain) || chain.length < 2) return out
  minIdx = 0; maxIdx = 0
  for i=1..len-1: if (chain[i].price < chain[minIdx].price) minIdx=i
                  if (chain[i].price > chain[maxIdx].price) maxIdx=i
  out.minMaxBlockSpan = Math.abs(maxIdx - minIdx) + 1
  return out

_tradedBlockChgFactors(state):
  chain = state._tradedBlockPrices
  out = { tradedBlkChg5Pct:null, tradedBlkChg10Pct:null, tradedBlkChg20Pct:null, tradedBlkCount: state._tradedBlockCount }
  if (!chain.length) return out
  last = chain[chain.length-1].price
  chgOf(N): if (chain.length < N+1) return null
            base = chain[chain.length-1-N].price
            if (!(base > 0) || !(last > 0)) return null
            return round2((last/base - 1)*100)
  out.tradedBlkChg5Pct=chgOf(5); ...10...; ...20...
  return out
```
（`chain` 元素 `price` 可能为 0 只有当可靠价>0 才入链，所以实际非零；但公式仍保留 `>0` 守卫。`tradedBlkCount` 在空链仍输出。）

### 7.6 holderTrend 写点 / 重建（L5963–6076）

**`_pushHolderSeriesPoint(state, blockNumber)`（直接路径，L5963–5978）**：
```
lastH = state._holderSeries[last]
if (lastH && lastH.block === blockNumber):
    lastH.count = state.holderCount                       // 同块后写覆盖
else:
    state._holderDistinctBlocks++
    if (state._holderExSniperStartBlock === null && state._holderDistinctBlocks === HOLDER_TREND_SKIP_SLOTS + 1):
        state._holderExSniperStartBlock = blockNumber     // write-once：第 5 个（连续不同的）块
    state._holderSeries.push({block: blockNumber, count: state.holderCount})
    if (state._holderSeries.length > HOLDER_SERIES_MAX_POINTS(8)) state._holderSeries.shift()
```
（直接路径乱序迟到块按 append 处理，无重排——`_test_holder_trend_slot_series` D1 锁定。）

**`_recordHolderEvent(state, blockNumber, walletAddr, isBuy, tokenAmount)`（defer 路径，L5988–6002）**：
```
events = state._holderEvents
events.push({block: blockNumber, wallet: walletAddr, buy: isBuy, amt: tokenAmount})
if (events.length > 64):
    blocksSeen = new Set(); cutAt = events.length
    for i = events.length-1 down to 0:
        blocksSeen.add(events[i].block)
        if (blocksSeen.size > HOLDER_SERIES_MAX_POINTS + 2 /*10*/):
            cutAt = i + 1; break
    if (cutAt > 0) events.splice(0, cutAt)
    // ★ quirk：若 events.length>64 且不同 block 数 <=10，cutAt 保持 events.length → 清空全部事件（§9.6 Q1）
state._holderSeriesDirty = true
```
（调用参数：`walletAddr = tokenAmount > 0 ? walletAddr : null`；块号缺失不调用。裁剪：按从尾向前遇到的第 11 个不同 block 的右端边界切掉其及其之前所有事件 → 理论上保留最后 10 个不同 block 的事件；但 ≤10 块时全清空。）

**`_rebuildHolderSeries(state)`（构建消费前，L6010–6076）**：
```
events = state._holderEvents
if (events.length === 0): state._holderSeriesDirty = false; return
events.sort((a,b) => a.block - b.block)                  // 原地稳定排序（同 block 保到达序）
if (state._holderExSniperStartBlock === null):
    seenBlocks = 0; prevBlock = null
    for e of events:
        if (e.block !== prevBlock) { seenBlocks++; prevBlock = e.block }
        if (seenBlocks === HOLDER_TREND_SKIP_SLOTS + 1) { state._holderExSniperStartBlock = e.block; break }
// 窗=最近 8 个不同 block（events 已按 block 升序）
blocksDesc = []; for i = len-1 down to 0: if (!blocksDesc.length || events[i].block !== blocksDesc[last]) { blocksDesc.push(events[i].block); if (blocksDesc.length >= 8) break }
windowMinBlock = blocksDesc[blocksDesc.length-1]
winEvents = events.filter(e => e.block >= windowMinBlock && e.wallet)
touched = new Map()                                       // wallet → 窗内净 delta（插入序）
for e of winEvents: touched.set(e.wallet, (touched.get(e.wallet)||0) + (e.buy ? e.amt : -e.amt))
startCount = state.holderCount
startNet = new Map()
for [w, deltaWin] of touched:                             // touched 插入序
    finalNet = state._walletNetTokens.get(w) || 0
    before = finalNet - deltaWin
    startNet.set(w, before)
    if (finalNet > 0) startCount--
    if (before > 0) startCount++
series = []; netNow = new Map(startNet); cnt = startCount; curBlock = null
flushBlock(): if (curBlock !== null) series.push({block: curBlock, count: cnt})
for e of events:
    if (e.block < windowMinBlock) continue                // 早于窗的点跳过
    if (e.block !== curBlock): flushBlock(); curBlock = e.block     // 无 wallet 占位行也建块
    if (!e.wallet) continue
    prev = netNow.get(e.wallet) || 0
    cur = prev + (e.buy ? e.amt : -e.amt)
    netNow.set(e.wallet, cur)
    if (prev <= 0 && cur > 0) cnt++
    else if (prev > 0 && cur <= 0) cnt--
flushBlock()
if (series.length > HOLDER_SERIES_MAX_POINTS) series.splice(0, series.length - 8)
state._holderSeries = series
state._holderSeriesDirty = false
```
- 数学等价：窗前态 = 终态 `holderCount` 逆向撤销窗内 touched 钱包的累计 delta；再正放窗内事件；块内事件顺序不影响块末计数（净额聚合），但浮点累加序（事件排序后序）须与 JS 一致。
- `state._walletNetTokens` 缺钱包按 0；`before` 可为负/0；跨 0 计数只对 `prev<=0 && cur>0` / `prev>0 && cur<=0`（严格）。
- 注意 `touched` 只含窗内事件钱包；窗外历史钱包不参与 startCount 修正（终态已含它们）。事件缓冲若缺早期事件（裁剪）则 `before` 会偏大，是 JS 既定近似（fail-closed 方向如注释）。
- 事件被清空后 `_rebuildHolderSeries` 走空分支：仅置 dirty=false，**保留旧 `_holderSeries`**。

### 7.7 holderHistory 写点 / 重建 / 因子（L6082–6235）

**`_recordHolderHistoryDirect(state, blockNumber, ts)`（L6082–6110）**：
```
state._holderHistoryDeferred = false
arr = state._holderHistorySnapshots
tsv = (typeof ts === 'number' && Number.isFinite(ts)) ? ts : null
last = arr.length ? arr[last] : null
if (last && last.block === blockNumber):
    last.count = state.holderCount
    if (tsv !== null && (last.ts === null || tsv < last.ts)) last.ts = tsv
    return
if (!last || blockNumber > last.block):
    arr.push({block: blockNumber, count: state.holderCount, ts: tsv}); return
// 乱序迟到块（非 defer 正常链序理论上不可达）：按块号有序插入/覆盖（写入当前 holderCount）
for i = arr.length-1 down to 0:
    if (arr[i].block === blockNumber):
        arr[i].count = state.holderCount
        if (tsv !== null && (arr[i].ts === null || tsv < arr[i].ts)) arr[i].ts = tsv
        return
    if (arr[i].block < blockNumber):
        arr.splice(i+1, 0, {block: blockNumber, count: state.holderCount, ts: tsv}); return
arr.unshift({block: blockNumber, count: state.holderCount, ts: tsv})
```

**`_recordHolderHistoryDeferred(state, blockNumber, ts, walletAddr, isBuy, tokenAmount)`（L6117–6132）**：
```
state._holderHistoryDeferred = true
map = state._holderHistoryBlocksMap || (state._holderHistoryBlocksMap = new Map())
rec = map.get(blockNumber) || (map.set(blockNumber, {block: blockNumber, ts: null, deltas: new Map()}), map.get(blockNumber))
if (typeof ts === 'number' && isFinite(ts) && (rec.ts === null || ts < rec.ts)) rec.ts = ts
if (walletAddr && tokenAmount > 0):
    delta = isBuy ? tokenAmount : -tokenAmount
    rec.deltas.set(walletAddr, (rec.deltas.get(walletAddr) || 0) + delta)
state._holderHistoryDirty = true
```

**`_rebuildHolderHistory(state)`（L6135–6155）**：
```
map = state._holderHistoryBlocksMap; snapshots = []
if (map && map.size > 0):
    blocks = [...map.values()].sort((a,b) => a.block - b.block)
    nets = new Map(); count = 0
    for rec of blocks:
        for [wallet, delta] of rec.deltas:                 // deltas 插入序
            prev = nets.get(wallet) || 0
            cur = prev + delta
            nets.set(wallet, cur)
            if (prev <= 0 && cur > 0) count++
            else if (prev > 0 && cur <= 0) count--
        snapshots.push({block: rec.block, count, ts: rec.ts})
state._holderHistorySnapshots = snapshots
state._holderHistoryDirty = false
```
（defer 重放从 count=0/nets 空起，按块升序全史累计，每块末快照 `ts=rec.ts`（最早有限 ts 或 null）；`rec.deltas` 仅含 `walletAddr && tokenAmount>0` 行。）

**`_holderHistoryFactors(state)`（L6165–6235）**：见 §6.6（先 `if (deferred && dirty) rebuild`；`snaps = state._holderHistorySnapshots || []`；输出 7 键；`recent4` 需 len>=5；drawdown 扫描 p/j 逻辑见 §6.6；`ts` 非有限数 → 跳过该 episode；`bestHit||bestSpeed` 取值；`recoveryMs` 可为 0（`<=2000` 通过、`<0` 跳过；恰 0 可命中）；`t0/t1` 同 ts 允许）。`holderFastDrawdownHit` 在 len>=2 无命中时保持 0（不是 null）；len<2 为 null。

### 7.8 `_rsi` / `_median` / `_olsSlope`（L8757–8799）

- `_rsi(closes, period)`：完整公式见 §6.7；实现要点：
  - `n <= period` → null（严格 ≤；n=period+1 才有值）；注意 `period` 为 JS number，调用恒 14/9，但 helper 接受任意 f64；若 period 非整数/≤0 行为按 JS 循环（fixture 只用正整数）。
  - 首周期：`for i=1..period`：`d=closes[i]-closes[i-1]`；`if (d > 0) ag += d; else al -= d;`（`d===0` 走 else 但减 0；`d<0` 加 `-d`）。
  - 平滑：`avgG=(avgG*(period-1)+g)/period` 同 avgL（`g=d>0?d:0`，`l=d<0?-d:0`）。
  - `avgL === 0`（精确 0；包含全平/全涨）→ `100`；否则 `100 - 100/(1 + avgG/avgL)`（无舍入；-0 可能性：avgG=0 → 100-100/(1+0)=0）。
- `_median`/`_olsSlope`：FA 死代码（无调用方、无键依赖）；不要求暴露；若移植，`_median` 为排序复制中位数（同 §3.2），`_olsSlope(pts)` 用 `p.t/p.y` 标准 OLS，`m<2 || den<=0 → 0`；不得被任何键调用（与 Detector 内同名算法分属不同类）。

---

## 8. 停用服务 / 默认值投影（T4c 相关）

- T4c 无叙事/GMGN/cheat 投影键；停用服务对 T4c 的影响仅限：**23 个渐进键在数据不足时缺键**（不得补 null/0）、**空态 10 个 0 值键**（§6.12）、以及 Trend/HolderTrendDetector 的 `direction: undefined` quirk（§3）。
- `buildFactorMap` 的 `now` 参数是 as-of 唯一时间源；回测/实盘均用调用方传入的虚拟/引擎 `now`，不得用 `Date.now()`。`_priceSeries` 桶、`_holderSeries` 块、`_secCloses` 秒都来自 tick 字段而非墙钟。
- `getFactorKeys()` 探针副作用按 T4a §2.5 原样；T4c 不得改变（空实例输出 490/sha；preFilter 出窗 23 键 + skipped 1）。

---

## 9. 对拍 fixture、测试锚、Rust 结构与验收

### 9.1 Fixture 录制（沿用 T4a schema §9.1 / 编码协议）

- 目录：`rust/fixtures/fa/t4c/`（小 fixture 进 git）；录制脚本建议 `scripts/rust-parity/record-fa-t4c-fixtures.cjs` + `fa-t4c-fixture-harness.cjs`（复用 T4a/T4b harness 与 `core-fixture-codec.cjs`：`$jsNumber`/`$jsUndefined`/`$jsMap`/`$jsSet`/`$jsThrow`）。
- 顶层元数据：`fixtureId, slice:"M1-T4c", schemaVersion:1, baselineCommit:"093732b3", config, clock.nowMs, shared, ops, expect`；加 `projection: {sliceKeys, sliceKeyCount:80, sliceKeySha256:"62cec884...", fullFactorsProjected:false}` 与 `sourceSha256`（`FourMemeFactorAggregator.js`、`TrendDetector.js`、`HolderTrendDetector.js`、`buy-point-snapshot.js`；注：`buy-point-snapshot.js` 仅作基线哈希留档，T4c 实际用内联 `_detectSwingsOnArr`，不依赖其运行期 `detectSwings` 符号）。
- **投影规则（重要）**：T4c 有 23 个渐进键**缺席**；投影时对每个 T4c 键：若 JS `factors` `hasOwnProperty(k)`，写入编码值；否则**省略该键**（不得补 null）。`expect["factors"]` 直接是投影后的对象；Rust harness 同样只比较投影键集（缺失 vs null 严格）。另记录 `projectedPresentCount`/`projectedAbsentKeys`（可选）或由 fixture `factors` 键集推导。全量成熟 fixture（≥8 不同块 + ≥4 个 10s 桶 + 足够 RSI 收盘）应使 80 键全部在场（验证 80 全覆盖）。
- **状态白名单扩展**（T4a harness `ALL_STATE_FIELDS` + `patchTokenState` 白名单新增；供观察/种状态）：
  `_priceSeries`、`_relPriceTrend`、`_relPriceTrendLastPruned`、`_trendRunMaxPrice`、`_trendPullbackN`、`_trendMaxPullbackPct`、`_relHighestPriceBnb`、`_relHighestAt`、`_postPeakBuyBnb`、`_postPeakBuyCnt`、`_postPeakSmallBuyBnb08`、`_postPeakSmallBuyCnt10`、`_secCurrent`、`_secCloses`、`_bar5mCurrent`、`_bar5mCloses`、`_holderSeries`、`_holderExSniperStartBlock`、`_holderDistinctBlocks`、`_holderEvents`、`_holderSeriesDirty`、`_holderHistorySnapshots`、`_holderHistoryBlocksMap`、`_holderHistoryDirty`、`_holderHistoryDeferred`、`_blockBuyAgg`、`_tradedBlockPrices`、`_tradedBlockCount`、`_positions`、`_lastPositionKey`。
  - **Map/Set 字段编码（QA B7 写死；`patchTokenState` 是 `state[k] = v` 直接赋值，普通对象会被 JS 当 Object 打爆）**：`_holderHistoryBlocksMap`、`_blockBuyAgg`、`_positions` 及所有 Map 字段**一律用 `$jsMap`**（数字键用 JSON number 保留，不能用普通对象字符串键）；Set 用 `$jsSet`。**不得**用普通 JSON 对象传这些字段。
    - `_holderHistoryBlocksMap`：`{"$jsMap":[[100, {"block":100,"ts":<ms>,"deltas":{"$jsMap":[["0xw1",12.5],["0xw2",-3.0]]}}], [101, {...}]]}`（key 必须 number，`map.get(100)` 才命中）。
    - `_blockBuyAgg`：`{"$jsMap":[[100, {"t":<ts>,"b":0,"bnbB":0.3,"wallets":{"$jsSet":["0xw1"]}}], [101, {...}]]}`（插入序保留；`legGap` 只读 `t`/`bnbB`）。
    - `_positions` 最小 shape（同 T4b §8.1）：`{"$jsMap":[["default", {"buyTime": <ms>, "buySignalAt": <ms|null>, "buyPriceBnb": <f64>}]]}` + `_lastPositionKey:"default"`；如 T4f 已落可改用 `setBuyState`（两者语义一致；固定用 `patchTokenState` 便于 T4c 独立验收）。若 patch 后继续调 `processTick`，T4f priceAccepted positions 循环会读 `highestPriceSinceBuyBnb/highestHoldersSinceBuy/mcap40TokenAgeSec`（undefined 比较 false 不抛；Rust 最小 struct 须保证无 panic，或 fixture 避免 patch 后再跑 price 段）。
  - 其余字段：`_holderEvents`/`_holderHistorySnapshots`/`_priceSeries`/`_secCloses`/`_bar5mCloses`/`_tradedBlockPrices` 用 JSON 数组；`_secCurrent`/`_bar5mCurrent`/`_relPriceTrendLastPruned` 用对象/null。
  - 若 harness 选择做字段名→Map 转换，须逐字段显式（`_positions`/`_holderHistoryBlocksMap`/`_blockBuyAgg` 且数字块号 key 强转），但本轮统一采用 `$jsMap` 直传，避免隐式转换。
- **ops 扩展/沿用**：沿用 `newFa`、`useInstance`、`resetShared`、`registerToken`、`processTick`、`applyWalletTick`、`buildFactorMap`、`buildTriggerFactorMap(neededKeys=null)`、`getTokenState`、`getInstanceState`、`getStats`、`getFactorKeys`、`patchTokenState`、`setPreFilter`、`setLaunchPriceBnb`、`noteGraduation`、`pruneStaleTokens`、`set*ForTest`、`setFreshWalletProfiles`；新增/需要：
  - `callWindowFloorStats {arr,lastPruned,now,winSec,expectId}` → `{minPrice,relTrades}`；
  - `callDualWindowFloorStats {arr,lastPruned,now,expectId}` → `{min180,cnt180,mean180,min300,cnt300,cnt60}`；
  - `callRsi {closes,period,expectId}` → `_rsi` 结果（null 或数值）；
  - `callFlexFallLegFactors {token,now,expectId}` → 4 键对象（读 state；需先种/喂状态）；
  - `callHolderHistoryFactors {token,expectId}` → 7 键对象（若 deferred dirty 会触发 rebuild 副作用）；
  - `callBlockRiseLegFactors {token,expectId}` / `callTradedBlockChgFactors {token,expectId}`（可选，直接调 helper）；
  - `getDetectors {expectId}` → `{_trendDetector: {minDataPoints,maxDataPoints,cvThreshold,scoreThreshold,totalReturnThreshold,riseRatioThreshold,minSlopeThreshold}, _holderTrendDetector: {...}}`（`$jsNumber` 编码 Infinity）；
  - `callDetector {which:"trend"|"holderTrend", method:"detect"|"calculateCV"|"confirmDirection"|"calculateTrendStrength"|"calculateDecreaseStats"|"linearRegressionSlope"|"median"|"updateConfig"|"fourStepMethod", args/input, duration? , expectId}`（`detect` 返回中 `direction: undefined` 用 `$jsUndefined` 编码；`Infinity` 用 `$jsNumber`；`updateConfig` 后可 `getDetectors` 观察）；或单独 `fa-t4c-detectors-001` 用专用 fixture 格式（同样编码协议）。
  - `pruneRelPriceTrend {token,now,expectId}`（T4b 若已提供 op 则复用；用于 floor lastPruned 测试）。
  - `events` 期望同 T4a/T4b：记录每次 emit 的 `{instance,name,tokenAddress,tick全字段,factors投影}`；`emitFactors:false` 无事件；defer 两段各一条（验证价格段/钱包段 T4c 键差异：价格段已有 trend/腿/RSI/锚，holderTrend 滞后；wallet 段补齐）。
- 所有期望由真实 JS 运行产生（禁手写）；固定 `Date.now`；非有限值 `$jsNumber`；`-0` 用 `$jsNumber:"-0"`；不依赖 `git show` 历史文件。

### 9.2 必含 fixture 清单

| fixture id | 场景 | 关键断言 / 覆盖键 |
|---|---|---|
| `fa-t4c-default-001` | 仅 registerToken（createdAtMs=T0,totalSupply=1e9）后 `buildFactorMap(now=T0+60000)` 无 tick；`getTokenState` 空态；`getFactorKeys` | 57 键在场（47 null + 10 个 0，精确清单 §6.12）+ 23 渐进键缺席；state 各数组/桶初值；`getFactorKeys` JS 490/sha 记录；**Rust 期望 T4a+T4b+T4c=200 键排序 `$jsSet` 是 T4b Rust 落地后的集成门禁**（当前仅 T4a 时 61 / T4c+T4a 时 118；T4c 独立验收阶段先跑 state/FA 键投影，200 键断言随 T4b 集成启用） |
| `fa-t4c-anchors-001` | fourmeme/flap/quote/gang 平台；T130 首买地板、T134 滚动最低、T170b currentVsFloor 不含滚动最低、T145 launchMin、T213 athVsLaunch 首可靠价锚、T234 athVsFloor 地板锚、minVsFirstPrice；0/极小/破发；`quote_token` 盘 | #1–#7 精确值（50/150/-50/12.34/0/25/20/35/86.67/21.43/28.57/-10/-6.25/-5/-25/-20 等，含 `_test_current_vs_launch_factor` A/B/C/H/I/J/K 全部）；无 reliable/尘/outlier 不砸锚；锚间分叉（K2/J1） |
| `fa-t4c-mcap-001` | `_relHighestPriceBnb` 更新/持平/回落；`mcapFromPeakPct`（创新高=0、回撤、无 supply/无峰 null）；`highestPriceBnb` 任意接受价与 `_relHighest` 可靠价双轨差异；`_relHighestAt`；`_postPeak*` 清零 | #8、#1/#2 峰锚；state `_relHighestPriceBnb/_relHighestAt/_postPeak*`；`_postPeakReset` 与 T4g 联动约定（T4g 未落时观察清零即可） |
| `fa-t4c-windowfloor-001` | `windowFloorStats`/`_dualWindowFloorStats` 真值表（A1–A3）+ 200 组随机 reference 对拍（A4）；真 FA 满 180s/未满/满 300s、outlier/尘不进、>600s 裁剪后 lastPruned 延续（A6–A8）；defer 乱序等价（A9）；`priceVsMean180Pct` 分子用 currentPriceBnb（与 relPriceBnb 差异用例）；`relTrades60s` 边界恰 now-60000 不计 | #11–#17；state `_relPriceTrendLastPruned/_sec*` 无关；helper 直接 op 与 FA 键双覆盖 |
| `fa-t4c-swings-001` | zigzag 阈值 5 边界（f64 100/106/100.7、峰优先、单调 dir0、valley、legs toFixed2）；`_test_uptrend` A/B/C + T257 D（fallLegSec/fallLegDepthPct）+ T269 E（fallLegMaxDrop3sPct）+ N/O/P 场景：早期趋势、浅回调、深回调、surge（A6/A6b）、回调/切换、tail jump、起点切/终点切（KMM P1、相位 P2、对称 P3、P4、随机 P5）、AfterEntry（N0–N7）用 patch `_positions` | §6.8/§6.9 trendCog 全部（#53–#63、#66–#70、#76–#80 等）；helper `_detectSwingsOnArr` core 已录用例复用；随机对拍锚 |
| `fa-t4c-leg-gap-001` | `_test_leg_gap_split_shape` A1–A4（ab53 96/95.05/1.2/0.2/600；3 块 1/50/0.3/0.6；下跌无腿；同 ts 0/0/0/0/null）；`bb.t = legStartTs-1` 边界；`t > now` 排除；块 1 个/legDur=0；`bnbB` 缺失走 0 | #71–#75；用 patchTokenState 种 `_blockBuyAgg`（或 T4e 落地后用真实 tick） |
| `fa-t4c-flex-fall-001` | `_test_flex_fall_leg` A1（同块夹子）/B1（+6.5% 不断腿→+10% 重置）/B2（factorParams 12%）/C1（旧腿延续 20%→10%、无锚 null）；`flexFallSwingPct` 非法值回落 8；连续 `blk=null` 不归并 quirk；same-block 归并保留末笔 | #64/#65/#69/#70；`patchTokenState` 种 `_positions` 验 AfterEntry |
| `fa-t4c-trenddet-001` | 两类构造默认/`||` vs `??` 归一化（0/NaN/null/undefined）；`updateConfig`（undefined 连等/null 写入/不更新 minSlopeThreshold）；`_calculateCV`/`_calculateLinearRegressionSlope`/`_median`/`_confirmDirection`/`_calculateTrendStrength`/`_fourStepMethod`/`detect`（不足/通过/未通过/平坦/最后 8 点/`direction:undefined`）；`calculateDecreaseStats` | TrendDetector/HolderTrendDetector 全方法；Node 实测锚 §3.4（分数 80、CV 0.48795…、detect 形状）；边界 `cv==threshold`、`score==threshold`、`metric==threshold`、`riseRatio==threshold` |
| `fa-t4c-trend-001` | `_priceSeries`：同 10s 桶覆盖/跨桶追加/8 点 shift、仅 priceAccepted（outlier/chainLate 不进；尘 tick 进）、currentPriceBnb 取值；trend 6 点（6 桶）与 9 点（8 点窗）精确输出；2–3 点 vs ≥4 点渐进缺席；同 1 秒多点（1 桶 → dp=1 全缺）；全 0 价 CV=0 | #18–#29；state `_priceSeries`；getFactorKeys 探针 |
| `fa-t4c-holdertrend-001` | `_test_holder_trend_slot_series` A1–A7（同块覆盖/新块/8 块 cap/点形状/block null 不推进/零价 tick 推进/价格臂 10s 不变）；B1–B5（1 块只有 dp、2–3 块 growth 族、≥4 全出、跌趋势、4 块秒级）；E1–E6（ExSniper 4 块剔除、间隔块不计数、第 5 块定型、手算 1/6.5、狙击爆发横盘 slope=0、12 块旧键=ExSniper、defer 倒序 bit 一致）；`_test_mm_holder_recent4_weak_arm` B1–B3（recent4RiseCount 全升4/2/1、<5 null、defer） | #30–#43；state `_holderSeries/_holderExSniperStartBlock/_holderDistinctBlocks/_holderEvents/_holderSeriesDirty`；**另含 >64 事件裁剪与 ≤10 块清空 quirk 用例（§9.6 Q1）** |
| `fa-t4c-holderhist-001` | `_test_mm_holder_history_gates` A1/A2/B1–B7（recent4 边界、阈值 3/3/4/2000/5、恰线命中、平台峰、多段取最大、收回后回升不计、慢速无候选）；C1/C2（真 FA 直推 6 块快照、defer 两种乱序逐键一致）；直接路径乱序迟到插入（用 patch/直接调用 op 种）；defer 重复块 min ts 与 delta 聚合 | #44–#50；state `_holderHistorySnapshots/_holderHistoryBlocksMap/_holderHistory*` |
| `fa-t4c-rsi-001` | `_test_fourmeme_fa_factors` scenarioRsi（80 秒随机流闭合序列与全量重算对拍、warmup null）；秒桶跨秒闭合/同秒覆盖/回退秒忽略/空秒不闭桶/环形 `secRsiMaxBars` 60；5m bar 桶 `bar5mRsiMaxBars` 30 + current 拼接、`>=2` 与总长 >9 门槛；直调 `_rsi` 升/降/平/14 warmup/mixed=[1..15,13]→86.666…；参数覆盖 | #51–#52；state `_secCurrent/_secCloses/_bar5mCurrent/_bar5mCloses` |
| `fa-t4c-pullback-001` | `_trendRunMaxPrice` 5% 恰界（dd=5 记/4.99 不记）、重置峰、连续回调计数、创新高更新峰、非 reliable（尘/outlier/chainLate）不更新；`Math.round(dd*100)/100` 舍入边界（如 dd=13.635? 按 JS 实测）；早退分支（单点/dir0 下跌/无点）仍输出 pullN/pullMax；`_test_uptrend` A2/A4/C1/A5 | #9–#10；state `_trendRunMaxPrice/_trendPullbackN/_trendMaxPullbackPct` |
| `fa-t4c-blockchg-001` | `_test_traded_block_chg` A1–A3（链条维护+裁剪 60→40 由 T4a 写，T4c 读）、B1–B4（chg5/10/20 边界、不足 N+1 null、零价/b 空）、C1–C4（conc：0x732b 25.7、单块 100、下跌腿 null、腿起点在链中 100）；`_test_block_rise_leg` 全节（minMaxBlockSpan null/5/2/3）；`_test_traded_block_prune_survival` A1–A4/D1–D3（跨 prune/双实例） | #61、#76–#80；state `_tradedBlockPrices/_tradedBlockCount` |
| `fa-t4c-defer-order-001` | 随机 tick 流（含多块/多钱包/买卖清仓/尘/outlier/chainLate）：直推 vs `deferWallet:true` + 逆序/交错 `applyWalletTick`；整数/布尔/集合/rounded 键精确一致，浮点 compare 容差；events 两段形状与滞后语义；`holderTrend`/`holderHistory` 与 `_test_holder_trend_slot_series` E6、`_test_mm_holder_history_gates` C2 同源 | 80 键投影；`_holderSeries`/`_holderHistorySnapshots` 逐点相等（defer==direct）；`_priceSeries`/`_relHighest`/RSI 在价格段已定值（两段 emit 一致） |
| `fa-t4c-live-trend-001` | 长序列（≥8 不同块、≥8 个 10s 桶、≥15 个秒收盘、≥10 个 5m bar? 若跨 bar 可用 patch/构造）使 80 键全部在场；核验成熟态全键非缺 | 80 键全覆盖门禁；各渐进键门槛同时满足 |
| `fa-t4c-random-001..N` | 确定性 PRNG 200–500 tick：direct/defer+乱序、chainLate/outlier/尘/缺 block、随机 factorParams（flexFallSwingPct/secRsiMaxBars/bar5mRsiMaxBars/minPriceUpdateBnb/holderDustBnb/…）、跨 5% swing/8% flex 阈值、跨 10s 桶/8 点/8 块、跨 RSI warmup、跨 holderHistory 3/3/4/2000/5、patch `_positions`/`_blockBuyAgg`/`_relPriceTrend` | 每检查点 80 键投影全量；边界 fuzz；参考实现对拍（含 `riseConcentrationPct` 双路径、`_dualWindowFloorStats` reference、`fallMaxDropWithin` 朴素 O(n²)） |
| `fa-large-t4c-001`（可选，182） | 历史窗口 1–2 token 全量 tick（链上序 + 随机钱包回推） | 80 键每检查点；大文件不入 git，登记 `fixture-index.json`（182 路径+sha256） |

### 9.3 现有 JS 测试锚（行为重放清单 / 源码锁处理）

> 所有测试零 DB 零网络；JS 源码锁（正则/字符串）改为 Rust 结构/行为断言，不照搬字符串。

| 测试文件 | T4c 段 / 关键断言 | 重放说明 |
|---|---|---|
| `test/_test_uptrend_cognition_factors.cjs` | 实有段（QA B6 按源码行号）：A1–A6b（zigzag/rise/浓度边界/surge）；B1–B4（浓度桶数学）；C1–C3（回调/switchN）；**D（act 密度三键，L210）归 T4b**；**D（T257 下跌趋势两键 fallLegSec/fallLegDepthPct，L277，D1–D7）属 T4c**；**E（L252 探针+快照+源码口径：E1 getFactorKeys 探针、E2 FactorBuilder 快照、E3/E4 源码锁）**；**E（L357 T269 fallLegMaxDrop3sPct：E1–E8c，其中 E3=行为 5.08、E7c 随机、E8c 源码锁）**；N0–N8（AfterEntry）；O0–O8（tailJump/随机；O8 探针+快照+源码锁混合段）；P0–P7（endPct/KMM/相位/对称/随机；P7 混合段）。**无 F 段** | 行为重放 A/B/C + T257 D1–D7 + T269 E1–E8c（含 E3 行为）+ N + O + P；act 密度 D 不归 T4c；首组 E1/E2 探针/快照可保留、E3/E4 源码锁改 Rust 结构断言；T269 E8c 源码锁改结构断言；O8/P7 保留行为/探针部分、源码锁子句改结构断言；随机段作为 fuzz/固定种子用例 |
| `test/_test_holder_trend_slot_series.cjs` | A1–A7（block 桶/8 块/零价解耦/价格 10s 桶回归）；B1–B5（门槛/方向/fail-closed/4 块秒级）；C1–C6 源码锁（另含 C3b/C3c；常量/点形状/两处调用/旧方法零残留/FactorBuilder 白名单/C6 maxPoints=8）；D1（直接乱序 append）；E1–E8（ExSniper） | A/B/D/E 全行为重放；C1–C6（含 C3b/C3c）改结构断言（maxPoints=8 常量一致性、点形状 `{block,count}`、无旧 `_pushSeriesPoint`）；E6 defer 倒序对拍必含 |
| `test/_test_holder_series_rebuild.cjs` | web `holder-series.js` 与 FA `holderCount` 重放对拍 | **非 T4c FA 验收**（web 重建）；仅 `holderCount` 口径参考；不纳入 richer-fa 测试 |
| `test/_test_price_series_rebuild.cjs` | web 价格图重建 | 非 FA 测试；跳过 |
| `test/_test_flex_fall_leg.cjs` | A1/B1/B2/C1（FA 4 键/夹子/回弹/参数/AfterEntry）；D1/D2（sell-gate 适配/探针/透传） | A–C 全行为重放；D2 键集/FactorBuilder 透传部分可保留为键检查，D1 卖出门层归 M3 |
| `test/_test_mm_holder_history_gates.cjs` | A1/A2（netChange）；B1–B7（fast drawdown 全）；C1/C2（真 FA direct/defer）；D1–D7（FP 门臂/注册表/模板） | A/B/C 全行为重放；D 归 M3/门层（仅保留键集/探针命中部分） |
| `test/_test_mm_holder_recent4_weak_arm.cjs` | B1–B3（FA `holderTrendRecent4RiseCount` direct/defer/5 块门槛）、B4 键集（`getFactorKeys` + FactorBuilder 白名单接线）；A 纯函数/注册、C 注册激活面、D 真门层分派、E 接线源码锁（**文件仅 A–E，无 F**）；**基线实测 10 过 / 2 红** | **可重放 B1–B3 + B4 键集（D 段亦全过但属门层）**；**基线红 2 项非 T4c 回归**：C1 源码锁（期望末位 `mm_holder_recent4_weak` 实际 `mm_reg_act15s_overheated`）、E1 源码锁（期望 `PT280` 实际 `PT333`）→ 改结构断言；A 纯函数/注册与 D 门层分派归 M3/门层 |
| `test/_test_current_vs_launch_factor.cjs` | A/B/C/H/I/J/K（锚公式/地板/平台/滚动最低/破发/异常隔离；K 段至 K6 行为/透传，无 K7）；D/E/G 探针/源码锁（源码锁在 G/I5） | 全行为重放（含 I5/G 源码锁改结构断言；无 K7） |
| `test/_test_high_hold_retail.cjs` | A1–A9（floor 纯函数/随机 reference/FA 5 键/裁剪 lastPruned/defer）；B–D 门臂/类型评分 | A 全行为重放（A4 随机 reference 必含）；B–D 不属 T4c FA（键值仅作门层测试上下文） |
| `test/_test_hhr_price_vs_mean180_low_arm.cjs` | `priceVsMean180Pct` 门臂帧与边界 | 仅 `priceVsMean180Pct` 公式/帧值参考（FA 侧由 windowfloor fixture 覆盖） |
| `test/_test_fourmeme_fa_factors.cjs` | scenarioRsi（`rsi14Sec` 全量重算/warmup，L9710 段）、键集白名单（T4c 键登记）、trend/holderTrend/RSI 键存在 | RSI 场景与键集断言重放；不依赖 `git show 7cbbdee` 历史文件；源码锁略 |
| `test/_test_fa_backtest_speedups.cjs` | B1（`riseConcentrationPct` 单趟桶化 ≡ 直扫，120 组随机含乱序 ts）；另有 C/D/E/F 段（C 属 T4a flap P0、E 属条件求值器、F 属 T4d 原数往返；A/D 归其它片） | B 段重放（Rust 双路径等价单测 + 固定随机 fixture）；C/D/E/F 不属 T4c |
| `test/_test_block_rise_leg.cjs` | `minMaxBlockSpan` 全节（null/5/2/3） | 全行为重放 |
| `test/_test_traded_block_chg.cjs` | A1–A3（链维护由 T4a）、B1–B4、C1–C4（conc）、D1–D2 | B/C/D 全行为重放（conc 含 tradedBlkConcPct）；A 链维护归 T4a |
| `test/_test_traded_block_prune_survival.cjs` | A1–A4、B1/B2、D1–D3（跨 prune/双实例 `tradedBlkCount/chg`）、C 源码锁 | 行为断言 A/B/D 重放（链写点 T4a；T4c 验读数跨 prune / 双实例一致）；C 源码锁改结构断言 |
| `test/_test_leg_gap_split_shape.cjs` | A1–A4（5 键 FA 行为）、B（FP 门臂）、C（源码锁） | A 全行为重放（需 `_blockBuyAgg` 种子或 T4e 落地）；B/C 归 M3/结构 |
| `test/_test_mcap_bnb_domain.cjs` | A–E（marketCap 等 T4a）+ D（peakMarketCap T4f）；F 源码锁基线红 | T4c 仅复用 `mcapFromPeakPct` 相关上下文（无直接 T4c 断言）；F3 基线红不归 Rust |
| `test/_test_mega_cap_first_reach.cjs` | A（`tokenAgeAtMcap40Sec` 写点 L2748–2761/T4f 键） | **键归 T4f**；T4c 在 priceAccepted 写点前后保持循环顺序（T4c `_pushPriceSeriesPoint` 在 L2772，位于其之后）；本测试不计 T4c 验收 |
| `test/_test_backtest_trigger_factor_subset.cjs` | B4 含 T4c 键（`fallLegSecFlex`/`rsi14Sec`/`trendTotalReturn`/`holderTrendSlopeExSniper`/`riseConcentrationEndPct` 等）逐键 Object.is | 归 T4i（子集/回退路径）；T4c 仅确保 helper 可共享与 `_need` 门控一致 |
| `test/_test_anchor_tick_chain_order.cjs` | C（`tradedBlkConcPct>=60`/`riseConcentrationPct>=85` 帧） | 该帧为 T4b anchor 测试上下文；T4c 键公式由 sw/fixture 覆盖；不重放 anchor 语义 |
| `test/_test_mm_late_type.cjs` / `_test_mm_shakeout_reclaim.cjs` / `_test_high_hold_*_arm.cjs` / `_test_corrective_reentry.cjs` | 门/类型/臂与策略条件文本，引用 T4c 键作为因子帧 | 不属 T4c FA 行为验收（多为门层回归）；仅保证键存在、键集探针与帧值公式在 T4c fixture 覆盖 |

### 9.4 Rust 模块结构建议（`richer-fa`，扁平模块；与 T4a/T4b 兼容）

> 现有 T4a 为扁平模块（`src/{lib,config,state,shared,types,util,encode,lifecycle,prefilter,flap_p0,process_tick,wallet,factor_map}.rs`）；T4b 计划新增 `activity.rs/flow.rs/quiet_burst.rs/gaps.rs/block_window.rs/momentum.rs/price_back.rs/t4b_factors.rs`。T4c 不新建 `TokenState`、不复制常量/算法；只改既有槽位并新增本片模块（若 T4b 尚未落地，T4c 模块可用 `patchTokenState` 独立验收，集成时再接线）。

```
src/
  trend_detector.rs          # TrendDetector 完整类（§3）：new/with_config、detect、four_step_method、
                             #   calculate_cv、calculate_linear_regression_slope、median、confirm_direction、
                             #   calculate_trend_strength、update_config（含 direction.passed quirk 注释与测试）
  holder_trend_detector.rs   # HolderTrendDetector 完整类（§3）+ calculate_decrease_stats
  swings.rs                  # FA adapter：detect_swings_on_arr(&[RelPricePoint], thr_pct) -> FaSwings
                             #   （内部调 richer_core::fa_pure_monitors::detect_swings_core；ext 仅 {dt,priceBnb}；
                             #    len<2 空结构 last_dir None）；trend_swings_of（thr=5）
  window_floor.rs            # window_floor_stats / dual_window_floor_stats（纯函数 §7.1）
  trend_cognition.rs         # flex_fall_leg_factors、trend_cognition_factors（含 fall_max_drop_within、
                             #   apply_fall_after_entry、concentration 双路径、end_pct、tail_jump、surge、swing、
                             #   traded_blk_conc、leg_gap）、block_rise_leg_factors、traded_block_chg_factors
  holder_trend.rs            # push_holder_series_point、record_holder_event、rebuild_holder_series、
                             #   holder_trend_factors（14 键；progressive 门槛）
  holder_history.rs          # record_holder_history_direct/deferred、rebuild_holder_history、holder_history_factors（7 键）
  rsi.rs                     # rsi(closes, period) + 秒/5m bar 收盘写点 + rsi14_sec/rsi9_bar5m_rt 读点
  t4c_factors.rs             # 80 键发射编排（anchors / mcapFromPeak / pullback / window floor / trend /
                             #   holderTrend / holderHistory / rsi / trendCog / flex / blockRise / tradedBlkChg /
                             #   minMaxBlockSpan）；接受 needed_keys: Option<&IndexSet<String>>（T4i 对照）
  tests/fa_t4c_*.rs          # 单元 + fixture 驱动测试
```
- **既有文件修改点**：
  - `state.rs`：把 T4c 用到的 `Vec<Value>` 占位替换为强类型（`PriceSeriesPoint{bucket,price}`、`HolderSeriesPoint{block,count}`、`HolderEvent{block,wallet,buy,amt}`、`HolderHistorySnap{block,count,ts:Option<i64>}`、`HolderHistoryBlockRec{block,ts:Option<i64>,deltas:IndexMap<String,f64>}`、`SecCurrent{sec,close}: Option`、`Bar5mCurrent{bar,close}: Option`；`_relPriceTrend` 用 T4b `RelPricePoint{ts,price,blk}`；`_relPriceTrendLastPruned: Option<PrunedPoint>`；`_blockBuyAgg: IndexMap<i64, BlockBuyAgg{ t:f64, b:f64, bnb_b:f64, wallets:IndexSet<String> }>`；`_positions` 在 T4b 最小 `PositionSeed{buy_time}` 基础上扩展为 `IndexMap<String, PositionState>` 暴露 `buy_signal_at:Option<i64>, buy_time:Option<i64>, buy_price_bnb:Option<f64>`，编码形状与 T4b §8.1 兼容）。字段名/初值/编码与 T4a §9.1 兼容（`encode.rs` 现有白名单需扩展 T4c state 字段与嵌套结构编码）。
  - `lib.rs`：`FactorAggregator` 增加 `trend_detector: TrendDetector`、`holder_trend_detector: HolderTrendDetector`（`with_logger` 按 §3.1 初始化）；导出模块。
  - `process_tick.rs`：按 §5.2/§5.3 顺序插入 T4c 写点；Step 32 接受分支末尾 `push_price_series_point`；Step 34 内按 JS 序（T4b push/prune → T4c 回调族 → RSI 秒/bar → T4c 峰链/清零 + 返回 `post_peak_reset` 布尔；后续 T4g 峰后累计读取该布尔）。如 T4b 的 `_rel_price_trend.push`/prune 槽位尚未落地，须明确 TODO 交由 T4b 接线（不得在 T4c 重复 push/ prune）。
  - `wallet.rs`：在 holderCount/net tokens 维护之后、activity 事件写点之前插入 §5.4 的 holderTrend/history 直推/defer 分派（`vars.deferred`）。
  - `factor_map.rs`：构建入口扩展为接收 `&TrendDetector`/`&HolderTrendDetector` 或 `&FactorAggregator` 片段；按 JS 读点顺序接入 T4c 各键/组；完整路径发射 57 字面量键 + 按门槛发射渐进键（不补缺席键）；`get_factor_keys` 已并入 `GRADUAL_KEYS`（23）无需改；注意与 T4a/T4b 键的输出顺序无冲突（键序无关）。
  - `types.rs`：`T4C_KEYS` 80 键常量清单（供 fixture/键完整性测试）；`FactorValue` 无需新变体（T4c 只有 Number/Null）。
  - `config.rs`：T4a 现有 `FactorParams` 已含本片所需参数（已核对：`flex_fall_swing_pct` 默认 8、`sec_rsi_max_bars` 默认 60、`bar5m_rsi_max_bars` 默认 30 及各自 `set`/`to_json` 分支）；T4c 直接消费，不再新增参数。
- **Cargo 依赖**：不新增（仅 `richer-core` + serde/serde_json；T4a 已定 indexmap/sha1）；禁止 DB/网络/异步/系统时钟 crate。
- **数值**：全部 f64；`round2/round4` 必须用 `richer_core::jsnum::to_fixed` + `parse_float`；`Math.round`（pullback 写点）用 `jsnum::round`；所有比较用 JS 数值语义（NaN 恒 false→用普通 f64 比较即可，但不得静默兜底为 0）。**⚠ JS `Math.min/Math.max` 遇 NaN 向 NaN 传播**（如 `Math.min(NaN,100)→NaN`、`Math.max(NaN,0)→NaN`），而 Rust `f64::min/max` 是 IEEE minNum/maxNum（遇 NaN 返回另一参数）——`_calculateTrendStrength` 的 score 组、`fallLegMaxDropWithin`、各处 `Math.max(0,...)`/`Math.min(...)` 必须用 `jsnum` 语义封装或手写 NaN 传播（退化输入如 `avgPrice=0` 与 `$jsNumber:"NaN"` fixture 对拍会暴露）。
- **集合**：`IndexMap/IndexSet` 承载 Map/Set 插入序（`_holderHistoryBlocksMap`/deltas、`_blockBuyAgg`、`_holderEvents` 为 Vec 保序）；`_holderEvents.sort_by` 用稳定排序。

### 9.5 验收清单（T4c）

1. `cargo test -p richer-fa` 全绿、零警告；零 DB/零网络；无 `SystemTime::now()`/`std::time::SystemTime`；数值输出无 `format!`/`f64::round()` 替代 `jsnum`（`Math.round` 用 `jsnum::round`）。
2. **键数/哈希**：§1.1 80 键清单 sha 复核 `62cec88441a81b71ebb77f8a1c331fa24687430a6f568c4907d21b866231fa86`；完整 `build_factor_map` 空态输出 57 在场键（47 null + 10 个 0）+ 23 渐进键缺席（§6.12 精确清单）；成熟态 fixture 80 键全在场；`get_factor_keys` 空实例（T4a+T4b+T4c）= 200 键排序 `$jsSet`（JS oracle 记录 490/sha，**T4b Rust 落地后的集成门禁**；当前仅 T4a=61 / T4a+T4c=118，独立验收先用 patch 状态），T4i 最终锁 490；`getFactorKeys` 探针副作用（preFilter 23 键 + skipped+1）不回退。
3. **JS↔Rust 对拍**：§9.2 全部 fixture 经 `compare.cjs` PASS（编码 §9.1；非浮点逐位、浮点 ≤1e-9、rounded 键精确十进制、缺失≠null、events 顺序/全字段）；`fa-t4c-default-001` 空态与 `fa-t4c-live-trend-001` 成熟态门禁通过。
4. **现有 JS 行为 oracle 重放**：§9.3 表格所有 T4c 行为段通过；源码锁改 Rust 结构断言；`_test_holder_series_rebuild`/`_test_price_series_rebuild` 不纳入（web）；`_test_mega_cap_first_reach` 归 T4f。
5. **类精确单测（§3）**：TrendDetector/HolderTrendDetector 默认值与 `||`/`??` 归一化、`updateConfig` 语义、双 `maxPoints=8` 一致性、`_calculateCV`/slope/median/`_confirmDirection`（≥4/最近 8/中位分割）/`_calculateTrendStrength`（分数公式/不同系数/方向乘子）/`_fourStepMethod`（四步阈值含端、**step2 永不拦截 quirk**）/`detect`（滑动前缀/首通过点/未通过 lastStep/insufficient/`direction:undefined`）/`calculateDecreaseStats`；Node 实测锚 §3.4。
6. **swings 与浓度双路径**：`detect_swings_on_arr` 与 core 用例一致（null/len<2、峰优先、f64 无 epsilon、legs toFixed2、ext 仅两键 + `ext_index`）；`riseConcentrationPct` 单趟 vs 直扫等价（120 组随机含乱序 ts，`_test_fa_backtest_speedups` B1 固定种子）；`riseConcentrationEndPct` KMM/相位/对称/随机与朴素镜像逐位；`fallMaxDropWithin` 单调队列 vs 朴素 O(n²)（`_test_uptrend` E7c 300 组）。
7. **写点顺序与 defer**：
   - priceAccepted `_pushPriceSeriesPoint`（10s 桶/8 上限/尘 tick 进 `_priceSeries` 不进 `_relPriceTrend`）；
   - priceReliable 内 (d) pullback (`Math.round(dd*100)/100`) → (f) RSI 秒桶 → (g) 5m bar → (h) `_relHighestPriceBnb/_relHighestAt` + `_postPeak*` 清零与 `_postPeakReset` 信号；乱序/回退秒忽略；`_trendRunMaxPrice` 只吃可靠价；
   - wallet 段 holderTrend/history 直推/defer 分派（块号 null 不写、零价/尘照写）；两段 emit 差异（价格段 holderTrend 滞后、wallet 段补齐）；
   - 两段契约：`processTick(deferWallet=true)` + `applyWalletTick`（含乱序）终态与直推逐位（holderTrend/history 逐点相等；浮点 compare 容差）；
   - `neededKeys`：T4c **验收范围**=helper `_trendCognitionFactors`/`_flexFallLegFactors`/`_blockRiseLegFactors`/`_tradedBlockChgFactors` 接受 `neededKeys` 时的 `_need` 门控与块级 `_needAny` 全量发射 quirk、未请求键缺席/默认（§6.12）逐位对拍；`_buildFactorMap` 慢路径/`_buildSubsetFactorMap` 子集路径（含 25 个 T4c fast-list 键、organic 依赖扩张 3 键）接线与 `_test_backtest_trigger_factor_subset` B4 逐键 Object.is 全量回归**归 T4i**（除非 Lead 并入本片；QA N9）。
8. **holderTrend 专项**：直接路径同块覆盖/乱序 append、8 块 cap、`_holderExSniperStartBlock` 第 5 不同块 write-once；defer 事件缓冲稳定排序 + 重放（含 wallet=null 占位行、块末净额、窗前态逆向撤销）、`events.length>64` 裁剪（含 **≤10 块全清 quirk** 用例，§9.6 Q1）、ExSniper 倒序回推与正序 bit 一致、`holderTrendRecent4RiseCount` 5 块门槛/2–4 显式 null/0–1 缺席。
9. **holderHistory 专项**：直接路径同块覆盖 + ts 取 min + 乱序插入 quirk；defer 块 Map 聚合（min ts、delta 仅 wallet&&tokenAmount>0、重复块累加）+ 升序重放；`holderRecent4BlockNetChange` 5 点门槛；fast drawdown 全阈值边界（abs 2/3、jump 4/5、drop 3/4、recovery 4/5、ms 2000/2001、平台峰、多段取最大、`bestHit||bestSpeed`、`hit` null/0/1）；direct↔defer 快照逐点一致。
10. **边界/反例专项**：锚地板分叉（currentVsLaunch vs currentVsFloor、launchMinVsFloor、athVsLaunch vs athVsFloor）；window floor 恰 cutoff/未来点/lastPruned/outlier/尘/mean180`>` 上界；`priceVsMean180Pct` 用 currentPriceBnb；`legGap` `-1ms` 容差/`t>now` 排除/最大间隔为 0/同 ts；`_flexFallLegFactors` `blk=null` 不合并与非法 `flexFallSwingPct` 回落 8；`fallLegMaxDrop3sPct` 窗含端点/腿级锁存/无后续点 0；`riseLegTailJumpSharePct` 锚末价点/夹 [0,100]/腿幅 0 null；`surgeStartSec` wake 优先/热点涨幅 <8% 回落低点；RSI 秒桶跳过空秒/同秒覆盖/回退忽略/warmup；`tradedBlkChg*` 需 N+1 块、空链、`tradedBlkCount` 不随裁剪回退；`minMaxBlockSpan` 并列取最早。
11. **停用/默认值**：空态 57/23 形状、`getFactorKeys` 探针行为、事件编码（`-0`/`NaN`/`Infinity`/undefined）均通过。
12. **记录/台账**：新发现古怪行为回填本 spec §9.6 与 `divergence.json`；Lead 按 `crate-dependency-adjudication.md` §6 同步 `ledger.json`/`test-matrix.json`（本 spec 不改 JSON；建议补注 T4c 测试清单与 `_test_holder_series_rebuild` 误标）。

### 9.6 OPEN-QUESTIONS（按 Lead 默认「严格逐位复刻 JS」落定；会改变业务语义的由用户裁定）

| # | 问题 | JS 事实（含实测） | 默认裁定（严格复刻） | 需 Lead/用户确认点 |
|---|---|---|---|---|
| Q1 | `_recordHolderEvent` 事件缓冲 >64 且不同块 ≤10 时整环清空 | `cutAt=events.length` 初值；无 `>10` 触发时不改 → `events.splice(0, events.length)` 清空（同块 65 笔 → len=0，实测；5 块 65 笔 → len=0）；随后 `_rebuildHolderSeries` 空事件仅置 dirty=false 保留旧序列，新事件到达后序列从残缺状态重建（影响 defer 路径高频块票 holderTrend 键） | 严格复刻该裁剪代码（含清空 quirk）；fixture 单列此用例锁定 | 是否视为缺陷由用户裁定修复（改 `if (blocksSeen.size > 10)` 才 splice 等）；**未经裁定不得顺手修** |
| Q2 | `_blockBuyAgg` 写点归 T4e，T4c `legGap*` 依赖它 | JS 写点在 `_applyWalletAggregation` L4146–4156（wallet 段，isBuy 且 blockNumber 非 null）与裁剪 L6313–6318（`_pruneBundleEvents`），plan 归 T4e；但 `_test_leg_gap_split_shape` 用真实 tick 流验收 T4c 5 键 | T4c 只读；独立验收用 `patchTokenState` 种 `_blockBuyAgg`（至少 `t`/`bnbB`）；T4e 落地后做端到端复核 | 若 Lead 希望 T4c 阶段就能跑通真实 tick 的 legGap 测试，可把 10 行 `_blockBuyAgg` 写入（不含 `_maxBlockBuy*` 等 T4e 逻辑）前移到 T4c——默认不做，等 T4e |
| Q3 | `fallLeg*AfterEntry` 依赖 T4f 的 `_positions/_lastPositionKey` | Rust T4a 的 `TokenState._positions: Vec<()>` 占位；T4b 已落最小 `PositionSeed{buy_time}` 种子；T4f 才落 `setBuyState`/完整 PositionState | T4c 定义只读访问接口/在 T4b 种子上扩展 `buy_signal_at/buy_time/buy_price_bnb`（与 T4f 一致）；独立验收用 `patchTokenState` 种 `_positions/_lastPositionKey`；T4f 落地后端到端复核 | 若 T4f 的 pos 字段命名/可选性有变，以 T4f spec 为准并同步 T4c |
| Q4 | Detector 第二步 `direction.passed` 为 undefined | `_confirmDirection` 无 `passed` 字段 → `undefined < 2` false，永不拦截；`detect()` 通过结果含 `direction: undefined`；未通过 `direction: 0`（`||0`） | 严格复刻（含 step2 永不拦截与 `direction: undefined` 编码）；FA 只用三个只读 helper 无影响 | 若未来要修 Detector 逻辑属业务语义变更，须用户裁定；本轮不修 |
| Q5 | `holderHistory` 直接路径乱序块用当前 `holderCount` | `_recordHolderHistoryDirect` 对 `blockNumber < last.block` 或中间块插入/覆盖时写当前 `holderCount`（非该块历史值），注释承认仅理论乱序不可达 | 严格复刻；fixture 加乱序直接调用用例记录该 quirk | 是否改为丢弃迟到块/回算由用户裁定；默认不改 |
| Q6 | `holderTrend` 直接路径 `_holderDistinctBlocks` 对乱序块重复计数 | D1（105 后 104）：两不同块都 append 且 distinctBlocks 递增（可能让第 5 个边界提前定型） | 严格复刻（直接路径假设链序单调） | 无（defer 路径重放排序已免疫；直接路径乱序属已知假设） |
| Q7 | `riseConcentrationEndPct` 二分查找假设 ts 有序 | `priceAtNode` 二分查找；`_relPriceTrend` 正常链序 ts 非降；乱序 ts 下与直扫可能不同；JS 原样二分 | 严格按 JS 二分实现（不改为线性扫描/不排序） | 无 |
| Q8 | `_flexFallLegFactors` 的 AfterEntry 与 `_trendCognitionFactors` 重复实现 | 两处公式同构但各自内联（`buyAt=pos.buySignalAt ?? pos.buyTime ?? null`；旧腿反推同式）；数值完全一致 | 可抽共享纯 helper（一份实现，两处调用）但必须逐位等价（同表达式顺序）；不得改公式 | 无（只要等价） |
| Q9 | `holderTrend` 键在 `neededKeys` 路径按块级 `_needAny` 全量发射（非单键过滤），`trend` 同 | `if (_needAny(_HOLDER_TREND_FACTOR_KEYS))` 内部对所有达门槛键赋值、不检查单键；trend 块同理（整组 11 键） | 严格复刻（T4i 需知：子集慢路径可能多出未请求但达门槛的 trend/holderTrend 键；对象含超集键由 `_buildSubsetFactorMap` 路径规避） | 无 |
| Q10 | `tradedBlkChg` 与 `minMaxBlockSpan` 的原料裁剪/跨 prune/双实例隔离 | `_tradedBlockPrices` 实例级 Map 跨 prune 存活、双实例不共享（T4a 已实现并测试）；T4c 只读，`tradedBlkCount` 用全史计数 | 复用 T4a 实现；T4c 不缓存 chain/count 到别处；fixture 复用 prune/双实例断言 | 无 |
| Q11 | `_rsi` 的闭桶序列口径（空秒跳过） | `_secCloses` 只 push 已闭合且有可靠价的秒（跨空秒只闭合一次）；5m bar 同理 | 严格复刻；fixture 覆盖跨空秒/跨空 bar | 无 |

---

## 10. 关联文件（绝对路径）

- 上游计划：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`
- 前序 spec：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`、`M1-T4b-spec.md`
- 依赖裁定：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md`
- 目标 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`
- 依赖 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/TrendDetector.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/HolderTrendDetector.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/buy-point-snapshot.js`（仅 zigzag 算法参考；core 已提纯）
- 前置 core specs：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-core/fa-pure-monitors.md`（§4 swings）、`js-numeric.md`、`launch-price.md`、`fa-shared-constants.md`
- 现有 Rust（T4a）：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-fa/src/{lib,config,state,shared,types,util,encode,lifecycle,prefilter,flap_p0,process_tick,wallet,factor_map}.rs`；`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-core/src/fa_pure_monitors.rs`（swings）
- 测试锚（T4c）：`/Users/nobody1/Desktop/Codes/richer-js/test/_test_uptrend_cognition_factors.cjs`、`_test_holder_trend_slot_series.cjs`、`_test_flex_fall_leg.cjs`、`_test_mm_holder_history_gates.cjs`、`_test_mm_holder_recent4_weak_arm.cjs`、`_test_current_vs_launch_factor.cjs`、`_test_high_hold_retail.cjs`、`_test_hhr_price_vs_mean180_low_arm.cjs`、`_test_fourmeme_fa_factors.cjs`、`_test_fa_backtest_speedups.cjs`、`_test_block_rise_leg.cjs`、`_test_traded_block_chg.cjs`、`_test_traded_block_prune_survival.cjs`、`_test_leg_gap_split_shape.cjs`、`_test_backtest_trigger_factor_subset.cjs`、`_test_mcap_bnb_domain.cjs`、`_test_mega_cap_first_reach.cjs`（T4f 键，仅写点顺序参考）
- 非 T4c（勿误纳）：`/Users/nobody1/Desktop/Codes/richer-js/test/_test_holder_series_rebuild.cjs`、`_test_price_series_rebuild.cjs`（web 重建）；`_test_mm_late_type.cjs`、`_test_mm_shakeout_reclaim.cjs`、`_test_high_hold_gate_arms.cjs`、`_test_high_hold_rise_leg_condition.cjs`、`_test_high_hold_gap90_arm.cjs`、`_test_corrective_reentry.cjs`（门层/策略条件回归）
- 台账同步清单：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md` §6（Lead/PM 执行，本 spec 不改 JSON）
