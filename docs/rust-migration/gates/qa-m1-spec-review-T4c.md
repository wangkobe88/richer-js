# QA 预审报告：M1-T4c（richer-fa 趋势/价格锚/腿/RSI/holderTrend/history，80 键）spec

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：`093732b3`（tag `rust-migration-base-20261224`）；当前 HEAD `fc7faf67`
  - 已核对 `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/trading-engine/TrendDetector.js src/trading-engine/HolderTrendDetector.js src/market-analysis/buy-point-snapshot.js` 为空（工作区对上述文件无本地改动）。
- 审阅对象：`docs/rust-migration/specs/richer-fa/M1-T4c-spec.md`（1330 行，审阅时已含并发 r2 修订：依据 T4b QA B2 同步 T4b 写点归属；以下行号均为 r2 当前行号）
- 方法：全篇逐节对照 JS 源码（`FourMemeFactorAggregator.js`、`TrendDetector.js`、`HolderTrendDetector.js`、`market-analysis/launch-price.js`、`rich-core::fa_pure_monitors::swings`）与相关 `test/_test_*.cjs`；独立执行零 DB/零网络 Node 探针与 18 个既有单测；不改被测代码/其它 spec、不 commit，只写本报告。
- **r3 复验（2026-12-24，commit `a7a33518`）**：**最终结论 PASS** —— B1–B7 与 §2.2 非阻断勘误均已闭合，无剩余阻断项；详见本报告 §7。§0–§6 为 r1/r2 预审阶段记录（行号按 r2），保留作历史依据。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `M1-T4c-spec.md` | **NEEDS-FIX（r1/r2）→ r3 复验 PASS（见 §7）** | **未发现 80 键清单/sha、逐键公式主体、Detector 类行为、swings 复用、holderTrend 裁剪 quirk、`direction.passed` 死分支、AfterEntry/flex/riseConcentration/priceVsMean180 等语义误抄**（实测与 spec 全部核心锚一致）；但存在 7 项需修正的事实/精确性问题：`_holderDistinctBlocks` 计数描述与 JS 相反、一处「JS 实测」numeric typo、`floorLaunchPriceBnb` 公式脚注留未决问号、`§6.12` 子集快路径成员与 `neededKeys` 默认值陈述与 JS 相反/不准确、`§9.3` 测试锚段号错配（含漏掉 T257 下跌腿行为段）、fixture `patchTokenState` 的 Map 编码要求不自洽。 |

> **实测要点**：`new FourMemeFactorAggregator({}).getFactorKeys()` 490 键 / sha `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`；T4c 80 键 `missing=[]` / sha `62cec88441a81b71ebb77f8a1c331fa24687430a6f568c4907d21b866231fa86`（均与 spec 一致）；空 state 下 57 在场（10 个 0 + 47 个 null）+ 23 渐进键缺席，精确清单逐键一致；Detector/RSI/holderTrend/trend/anchors 示例数值除 §6.4 一处末位 typo 外全部命中。

---

## 0. 本次实测与探针记录（可复现）

### 0.1 JS 探针（零 DB 零网络）

| 探针 | 实测结果 |
|---|---|
| `getFactorKeys()` | 490 键；sha256(sorted.join("\n")) = `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`（与 spec 一致） |
| T4c 80 键 sha | `62cec88441a81b71ebb77f8a1c331fa24687430a6f568c4907d21b866231fa86`；`missing=[]`；与 `pointtype-arm-matrix.json` `factorKeys.keys` 比对 0 缺失 |
| 空 state `_buildFactorMap(state, T0+60000)`（仅 registerToken `createdAtMs=T0,totalSupply=1e9`） | 57 键在场 / 23 键缺席；10 个 0 = `holderTrendDataPoints, holderTrendDataPointsExSniper, launchMaxPullbackPct, launchPullbackN, legPostGapBuyBnb, legPreGapBuyBnb, relTrades180s, relTrades60s, tradedBlkCount, trendDataPoints`；47 个 null 与 §6.12 精确清单逐项一致；23 缺席清单逐项一致 |
| 状态字段初值（`_createEmptyState`） | `_priceSeries [], _trendRunMaxPrice 0, _trendPullbackN 0, _trendMaxPullbackPct 0, _relHighestPriceBnb 0, _relHighestAt 0, _postPeak* 0, _secCurrent null, _secCloses [], _bar5mCurrent null, _bar5mCloses [], _holderSeries [], _holderExSniperStartBlock null, _holderDistinctBlocks 0, _holderEvents [], _holderSeriesDirty false, _holderHistorySnapshots [], _holderHistoryBlocksMap null, _holderHistoryDirty false, _holderHistoryDeferred false, _blockBuyAgg Map, _tradedBlockPrices [], _tradedBlockCount 0, _positions Map, _lastPositionKey null, _relPriceTrend [], _relPriceTrendLastPruned null` — 与 §5.1 全部一致 |
| TrendDetector/HolderTrendDetector 锚（§3.4/§3.5） | `_calculateCV([1..6])=0.48795003647426655`；`_confirmDirection([1..6])={trendPriceUp:1,trendMedianUp:1,relativeSlope:0.2857142857142857}`（Holder 同名键）；`_calculateTrendStrength([1..6]).score=80`；`detect([1..8])` passed firstPassPoint=6 score=80 totalReturn/growthRatio=500 `direction` 键存在且值为 `undefined`；`detect([1..6])` 同；`detect([1,1,1,1,1,1])={passed:false,reason:'not_passed',dataPoints:6,lastStep:1,score:0,totalReturn:0,riseRatio:0,cv:0,direction:0}`；`detect([1,2,3])` dataPoints=3；`detect(null)` dataPoints=0；Holder `calculateDecreaseStats([1,2,3,2,1,0])={3,0.6,3,3,0.75}`、`[3]` 全 0；默认值 Trend `6/Infinity/0.005/30/5/0.5/0.02`、Holder 同构 `cv 0.02/growth 3/minSlope 0.01`；falsy 配置 `0`→6、负数 maxDataPoints 保留；`updateConfig({minDataPoints:null,cvThreshold:0})` → `null/0/minSlope 0` —— 与 spec §3.1–3.5 一致 |
| 9 点 trend 序列 `1e-6*(1..1.8)`（8 点窗滑出首点） | `trendDataPoints=8, trendTotalReturn=63.636363636363626, trendCV=0.15801985155020132, trendSlope=0.0689655172413792, trendStrengthScore=80` —— **spec §6.4 L593 写 `trendCV=0.15801985155020135`（末两位不符，见 B2）** |
| 6 点 trend `1e-6*(1,1.1..1.5)` 10s 桶 | 全部示例值逐字一致（`50.000000000000014 / 0.13662601021279464 / 0.08000000000000007 / 80` 等）；同 1 秒 6 笔 → dp=1 且 trend 渐进键缺席 |
| holderTrend 4 块 [1,2,3,4] / 5 块 [1..5] | 4 块：`DataPoints=4, GrowthRatio=300, RiseRatio=1, CV=0.447213595499958, Slope=0.4, StrengthScore=80, Recent4RiseCount=null, ExSniper=0, SlopeExSniper 缺键`；5 块：`Recent4RiseCount=4, ExSniper=1, SlopeExSniper 缺键` —— 与 spec 一致 |
| RSI 直调 | `[1..15]→100`；递减→`0`；全 5→`100`；14 个→`null`；`[1..15,13]→86.66666666666667` —— 与 spec 一致 |
| `_recordHolderEvent` 裁剪 quirk | 同一 block 65 笔 → `len=0`；5 块×13=65 笔 → `len=0`；11 块×6=66 笔 → `len=60`（10 块） —— spec §1.4 #8/§9.6 Q1 实测一致 |
| `_recordHolderHistoryDirect` 乱序 quirk | 块 105（holderCount=5）后到块 104（holderCount=9）→ snaps `[{block:104,count:9,ts:4000},{block:105,count:5,ts:5000}]`（写入此刻 holderCount） —— spec §1.4 #9 一致 |
| `_holderDistinctBlocks` 真实 tick 9 块 | `distinctBlocks=9, startBlock=104, series=8` —— **与 §5.1 L413「仅边界定型前计数」矛盾（见 B1）** |
| `_SUBSET_FAST_KEY_LIST` 中 T4c 键 | 25 个：`athVsFloorPct, athVsLaunchPct, currentVsFloorPct, currentVsLaunchPct, launchConstVsPct, launchMinVsFloorPct, mcapFromPeakPct, minMcap180s, minMcap300s, minCurVs180sPct, minCurVs300sPct, relTrades180s, relTrades60s, priceVsMean180Pct, riseConcentrationPct, riseLegAmplPct, riseLegSec, surgeStartSec, tradedBlkConcPct, fallLegSec, tradedBlkChg5/10/20Pct, tradedBlkCount, minMaxBlockSpan`；`_ORGANIC_SHAPE_DEPENDENCY_KEYS` 与 T4c 交集：`currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan` — **spec §6.12 L753 称「不含 surge」错误（见 B4）** |
| `neededKeys` 慢路径（`buildTriggerFactorMap` 传集合）探针 | `new Set()`：T4c 在场键全部取默认（anchors IIFE 照算实际值；`launchPullbackN/MaxPullback=null`、`minMcap*=null`、`tradedBlkCount=0`、`minMaxBlockSpan=null`、`trendDataPoints=0`、`holderTrend*` 14 键缺席、`holderHistory*` 7 键缺席）；仅请求 `rsi14Sec`/`fallLegSecFlex`/holderTrend/holderHistory 键时 trendCog/blocks 仍为默认；请求 `swingDirSwitchN` 时 trendCog 运行（非门控键 `riseLegSec/fallLegSec/launchPullback*` 照算）—— **与 §6.12 L752 及 §6.2 L553「不受 `_need` 门控」的笼统表述不符（见 B5）** |
| `floorLaunchPriceBnb(null, 1e-8)` | `null`；`floorLaunchPriceBnb(FL,1.15e-8)=FL`；`minCurVs180sPct` 例 `round2(100*(1.15e-8/FL-1))=107.34` —— **§6.1 L547 公式脚注仍带「?」未决（见 B3）** |
| 既有单测（串行零 DB） | `_test_uptrend_cognition_factors` 75/0；`_test_holder_trend_slot_series` 34/0；`_test_flex_fall_leg` 6/0；`_test_mm_holder_history_gates` 18/0；`_test_current_vs_launch_factor` 40/0；`_test_high_hold_retail` 48/0；`_test_hhr_price_vs_mean180_low_arm` 12/0；`_test_fourmeme_fa_factors` 42/0；`_test_fa_backtest_speedups` 7/0；`_test_block_rise_leg` 4/0；`_test_traded_block_chg` 13/0；`_test_traded_block_prune_survival` 9/0；`_test_leg_gap_split_shape` 13/0；`_test_backtest_trigger_factor_subset` 18/0；`_test_mega_cap_first_reach` 9/0；`_test_holder_series_rebuild` 23/0；`_test_mcap_bnb_domain` 13/1（**F3 源码锁基线红 3!==1**，spec 已注）；`_test_mm_holder_recent4_weak_arm` 10/2（**C1/E1 源码锁基线红**：C1 期望末位 `mm_holder_recent4_weak` 实际 `mm_reg_act15s_overheated`；E1 期望 `PT280` 实际 `PT333`；B1–B4/D1–D3 全过） |

---

## 1. 已核对一致（无需修改的部分）

1. **键清单与 sha**：§1.1 80 键逐条、编号与 plan 一致；sha `62cec884…` 实测一致；80 键 ⊂ `getFactorKeys()` 与 `pointtype-arm-matrix.json`；三片并集 200 = 38+82+57+23 的口径自洽。
2. **空态/渐进键**：57 在场（10×0 + 47×null）/ 23 缺席逐键一致；`getFactorKeys` 探针补 23 键与 §6.12 描述一致；`trendDataPoints`/`holderTrendDataPoints`/`holderTrendDataPointsExSniper` 恒在、`holderTrendRecent4RiseCount` 2–4 显式 null / 0–1 缺席、`holderTrendSlopeExSniper` 仅 ≥4 点发射，均与 JS 逐位一致。
3. **80 键公式主体**：§6.1–§6.11 逐键对照 JS 发射点（L10712–10914、L11391、L11583–11584、L11655–11764、L11813–11816 与各 helper），公式、阈值含端、舍入（`round2/round4`、`Math.round` 仅 pullback 写点）、null/0 语义、`_need` 门控列（§6.8–6.10）与实测一致；`priceVsMean180Pct` 分子用 `currentPriceBnb`（非 `_relPriceBnb`）已明确；`launchMinVsFloorPct` 分母不含滚动最低、`currentVsFloorPct` 分母不含滚动最低、`athVsLaunchPct` 首可靠价锚 vs `athVsFloorPct` 地板锚差异已明确。
4. **写点与顺序**：§5.2–§5.4 与自身 JS 行号及语义准确（`_pushPriceSeriesPoint` 10s 桶/8 上限/同桶覆盖/尘 tick 进 `_priceSeries`；priceReliable 内 pullback 回调族 `Math.round(dd*100)/100`、RSI 秒/5m bar 空秒不闭桶与回退秒忽略、可靠价峰链 `_relHighest*` + `_postPeak*` 清零与 `_postPeakReset` 信号；wallet 段 holderTrend/history 直推/defer 分派）。§5.6 两处 build 期 state 副作用（`_rebuildHolderSeries`/`_rebuildHolderHistory`）准确。
5. **Detector 行为**：§3 全节（构造默认/`||` vs `??` 归一化、`updateConfig` `!== undefined` 与不更新 `minSlopeThreshold`、`_calculateCV` 总体方差、`_calculateLinearRegressionSlope` 下标 0..n-1、`_median`、`_confirmDirection` ≥4/最近 8 点、`_calculateTrendStrength` 系数与方向乘子、`_fourStepMethod` 四步含端、**step2 `direction.passed` undefined 永不拦截**、`detect` 滑动前缀/`firstPassPoint`/`lastStep`/`insufficient_data`/通过结果含 `direction: undefined`、Holder `calculateDecreaseStats`）逐项与 JS 源码及 Node 实测一致；`minSlopeThreshold` 确为死字段。DF（`_fourStepMethod` 第二步、通过 `direction`）已正确列为 quirk 并按 Lead 默认严格复刻。
6. **swings 复用**：§4 与 core spec §4 / `rust/crates/richer-core/src/fa_pure_monitors.rs::detect_swings_core` 实现一致（`ext_index` 强制、FA adapter `ext` 归一两键 `{dt,priceBnb}`、`<2` 空结构、`thrPct` 回落 8 规则、`f64_100_106_100_7_thr5` 无 epsilon 边界、峰优先）；FA 不得缓存复用 `_trendCognitionFactors`/`_flexFallLegFactors` 的 swings 结果正确（阈值不同；注：flex 实际对同块归并后的 `blkArr` 调 swings，非同一 `arr`，见 N 项）。
7. **关键 quirk**：`_recordHolderEvent` >64 且 ≤10 块整环清空（实测一致）；`_recordHolderHistoryDirect` 乱序写入此刻 `holderCount`（实测一致）；`_flexFallLegFactors` 同块归并只合并非 null `blk`、连续 `blk=null` 不合并；`_holderSeriesDirty` 仅 defer 置真；`riseConcentrationPct` 双路径（`arr.length>64 && K>1` 单趟 vs 直扫）与 `_test_fa_backtest_speedups` B1 120 组等价锁定；`riseConcentrationEndPct` 二分假设 ts 有序（Q7）；`legGap` 的 `bb.t >= legStartTs-1 && bb.t <= now`、`gapIdx<1` 保持 0/0/null；`tradedBlkChg` 需 N+1 块、`tradedBlkCount` 用全史计数；`minMaxBlockSpan` 并列取最早。
8. **AfterEntry/flex**：`buyAt = buySignalAt ?? buyTime ?? null`（0 有效）、`buyPxBnb` 校验、`isNewLeg = legSec <= holdSec`、旧腿反推 `fallStartPrice = lastP.price/(1-depth/100)`（depth≥100 不反推）、上涨中 Sec=0/Depth=null、无锚 null —— 与 JS 及 `_test_uptrend_cognition_factors` N 段 / `_test_flex_fall_leg` C 段实测一致。
9. **测试锚/误标**：`_test_holder_series_rebuild`/`_test_price_series_rebuild` 确为 web 重建（前者 A 节用 FA 真身对拍 holderCount 的 web 侧口径，不属 T4c 键验收）；`_test_mega_cap_first_reach` 确属 T4f 键；`_test_mcap_bnb_domain` F3 基线红已在 spec 注明；`_test_leg_gap_split_shape` A 段确用真实 tick 依赖 `_blockBuyAgg`（T4e）—— spec 的 patch 独立验收裁定合理。

---

## 2. 需要修正的问题

### 2.1 Blocking 清单（按 spec 行号）

#### B1. §5.1 L413 `_holderDistinctBlocks` 行为描述错误（与 JS 相反）
- spec：`| _holderDistinctBlocks | 0 | T4c 写（仅直接路径） | 仅边界定型前计数 |`
- JS 事实（`FourMemeFactorAggregator.js` L5963–5978）：`_pushHolderSeriesPoint` 每次遇到与末序列点不同的 `blockNumber` 都 `state._holderDistinctBlocks++`（在 else 分支内、`if (startBlock===null && distinctBlocks===5)` **之外**），边界定型后仍持续自增。
- Node 实测反例：9 个不同块 tick → `_holderDistinctBlocks=9`（startBlock=104，series 8）。§6.5 L617 的文字（`distinctBlocks++` + `===5` 时定型）才是对的，与 §5.1 L413 自相矛盾。
- 风险：Rust 若按「定型前计数」实现，`getTokenState` 观测字段在 A1–A7/多块 fixture 与 JS 不符，直接对拍失败。
- 修正：L413 改为「每次新块（含边界定型后）均自增；`===5` 时 write-once 写 `_holderExSniperStartBlock`，之后计数继续增加但不再使用」。

#### B2. §6.4 L593 「JS 实测」`trendCV` 数值 typo
- spec：9 点 `1e-6*(1,1.1,…,1.8)` → `trendCV=0.15801985155020135`
- JS 实测：同输入（`_priceSeries` 8 点窗滑出 1.0 后为 `[1.1..1.8]e-6`，`TrendDetector._calculateCV`）→ `0.15801985155020132`（`new TD()._calculateCV([1.1..1.8]×1e-6) = 0.15801985155020132`；完整 FA 路径同值）。同句其余值（`trendTotalReturn=63.636363636363626`、`trendSlope=0.0689655172413792`、`trendStrengthScore=80`、`trendDataPoints=8`）均正确。
- 修正：改为实际值 `0.15801985155020132`（fixture 仍按 JS 录制，不由手写值驱动）。

#### B3. §6.1 L547 `floorLaunchPriceBnb` 公式脚注含未决问号，且必须写死 null 回落
- spec L547：「若平台常量 null → 以 minArg 为? ... 常量 null 时返回 minArg? JS 实际返回 null? 以 T4a 已实现及 core spec 为准」——公式说明中留「?」不可接受。
- JS 事实（`src/market-analysis/launch-price.js` L69–76）：`floorLaunchPriceBnb(launchConstBnb, minRelPriceBnb)` 当 `launchConstBnb === null || !(launchConstBnb > 0)` **明确返回 `null`**；不会以 minArg 为地板。Node 实测 `floorLaunchPriceBnb(null, 1e-8) === null`。因此 #1/#4/#13/#14/#17 的 `... ?? state._relFirstPriceBnb` 在 gang/未知平台（`_resolveLaunchPriceBnb` 返回 null）时确实回落到 `_relFirstPriceBnb`。
- 修正：删除问号，写明「常量 null/≤0 → floor 返回 null → `?? _relFirstPriceBnb` 生效（gang/未知平台旧口径）；#3/#6 无 `??` 回落，floor null 时 `floor>0` false → null」。

#### B4. §6.12 L753 子集快路径成员陈述错误（含 organic 依赖扩张漏述）
- spec：「`_SUBSET_FAST_KEY_SET` 仅包含本片一部分键（…；**不含** flex/trend*/holderTrend*/RSI/AfterEntry/legGap/**surge**/tail/endPct/swing 等）」
- JS 事实：`_SUBSET_FAST_KEY_LIST` 含 **25 个 T4c 键**，其中包括 `surgeStartSec`（L1421）、`riseConcentrationPct`、`riseLegAmplPct`、`riseLegSec`、`fallLegSec`、`tradedBlkConcPct`、`minMaxBlockSpan`、`tradedBlkChg5/10/20Pct`、`tradedBlkCount`、锚族（除 `minVsFirstPricePct` 外）与 floor 7 键（实测清单见 §0.1）。确实不在 fast list 的是：`trend*`（含 trendDataPoints）全部、`holderTrend*` 全部、`holderHistory*` 全部、`flex*` 全部、`rsi*`、`AfterEntry*`（`fallLegSecAfterEntry/DepthAfterEntry`）、`legGap*`（4 键 + 比值）、`riseConcentrationEndPct`、`riseLegStartVsFirstPct`、`riseLegTailJumpSharePct`、`swingDirSwitchN`、`minVsFirstPricePct`、`launchPullbackN/MaxPullback`…；`surgeStartSec` 不应列入「不含」。
- 另漏：`_ORGANIC_SHAPE_DEPENDENCY_KEYS`（FA L1339–1343）含 3 个 T4c 键 `currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan`；当 `neededKeys` 含 `secSinceOrganicShape` 时，`_neededKeys`/`_effNeeded` 会并入 12 个依赖键（FA L9197–9200 / L9755–9758），慢路径与子集快路径都会额外物化这 3 个 T4c 键。§6.12 未提，T4i 对拍易漏。
- 修正：按实测给出 25 键清单/准确排除项；补 organic 依赖扩张说明。

#### B5. §6.12 L752 与 §6.2 L553–554 `neededKeys` 默认值/门控陈述与 JS 不符
- spec L752：「blocks/anchors 等字面量键在完整 `_buildFactorMap` 中恒计算（即使未请求；无 `_need` 门控）」；L553–554：「`launchPullbackN`/`launchMaxPullbackPct` … 不受 `_need` 门控」。
- JS 实测（`buildTriggerFactorMap(token, ts, new Set())` 与逐个请求探针，见 §0.1）：
  - anchors 族（`athVs*`、`currentVs*`、`launchConstVsPct`、`launchMinVsFloorPct`、`minVsFirstPricePct`、`mcapFromPeakPct`）确实在字面量 IIFE 无条件计算，即使未请求也输出实际值；
  - **block 键被门控**：`tradedBlkChg5/10/20Pct`、`tradedBlkCount`（L10047–10049 默认 `{null,null,null,0}`）、`minMaxBlockSpan`（L10045–10046 默认 `null`）在未请求时输出默认 `null/0`——实测 `new Set()` 时 `tradedBlkCount=0` 而非 state 历史计数 6、`minMaxBlockSpan=null`；请求 `swingDirSwitchN`（trendCog 组）但未请求 block 键时仍为 `0/null`；
  - `launchPullbackN`/`launchMaxPullbackPct` 在 `_trendCognitionFactors` 内确实非门控（组被请求时照算 state 值；实测请求 `swingDirSwitchN` → `0/0`），但**若 `neededKeys` 不含任何 `_TREND_COG_FACTOR_KEYS`，走 L10033 默认对象，两键输出 `null` 而非 state 值**（实测仅请求 `rsi14Sec`/`fallLegSecFlex` 时均为 `null`）；
  - window floor `_wf` 门控默认（`minMcap*=null, relTrades*=0, priceVsMean180Pct=null`）、`trendDataPoints=0`（`prices=[]`）、flex 4 键默认 null、RSI 两键字面量 null、holderTrend/holderHistory 缺席，均与 spec 一致。
- 修正：把 L752 拆成分组事实（anchors 恒算；blockRise/tradedBlockChg 门控默认；trendCog/flex/windowFloor/RSI 门控默认；holderTrend/holderHistory 缺席），并给 pullback 两键加限定「组被需要时照算；组未需要时默认 null」。

#### B6. §9.3 L1221 `_test_uptrend_cognition_factors.cjs` 测试锚映射错配/漏段
- spec L1221：「… **D 段（act 密度）归 T4b**、E1–E8c（fallMaxDrop3s/随机 E7c）、N0–N8、O0–O8、P0–P7」；重放列：「A/B/C/E/F(=E 段)/N/O/P 全行为重放；D 归 T4b；E3/E8c/O8/P7 源码锁改 Rust 结构断言」。
- JS 实际该文件有**两组 D 段和两组 E 段**（grep `console.log('`）：
  - `D. 密度三键（10s 窗 act 环）` L210（T4b，归 T4b 正确）；
  - `D. T257 下跌趋势两键（fallLegSec/fallLegDepthPct）` L277（**T4c 行为，D1–D7，绝非 T4b**；「D 归 T4b」笼统表述会漏掉此段重放）；
  - `E. 探针 + 快照 + 源码口径` L252（E1 getFactorKeys 探针、E2 FactorBuilder 快照、E3/E4 源码锁 — 现表未提）；
  - `E. T269 fallLegMaxDrop3sPct` L357（E1–E8c，其中 **E3 是行为断言 5.08**，不是源码锁；E8c 才是源码锁）；
  - 另有 `F(=E 段)` 为幽灵段（文件中无 F 段）；`O8`/`P7` 为「探针+快照+源码锁」混合段，不是纯源码锁（其中行为/探针部分可保留）。
- 修正：按实际段名/行号重列（T257 D1–D7 纳入 T4c 行为重放；首组 E1/E2 行为与 E3/E4 源码锁分列；T269 E3 标行为、E8c 标源码锁；删「F(=E 段)」）。

#### B7. §9.1 L1177–1178 fixture `patchTokenState` Map/Set 编码规则不自洽，`_positions` 会直接打爆 JS harness
- spec L1177：`_positions` 最小 shape 写 `{"default": {"buyTime": <ms>, "buySignalAt": <ms|null>, "buyPriceBnb": <f64>}}`；L1178 仅对 `_holderHistoryBlocksMap`/`_blockBuyAgg` 提 `$jsMap` 或普通 JSON 对象，并说 `patchTokenState` 解码按 JS 语义构造 Map/Set。
- 实际 T4a harness（`scripts/rust-parity/fa-t4a-fixture-harness.cjs` L507–517）是 `state[k] = v` 直接赋值（仅 codec 解码）；若 `_positions` 传普通对象，JS 后续 `state._positions.size`/`.values()`/`.get()` 立即抛错；若 `_holderHistoryBlocksMap` 传普通 JSON 对象，键是字符串 `"100"`，`map.get(100)`（数字 key）返回 undefined，重建出空快照（数值类型不匹配）；`_blockBuyAgg` 普通对象同理需数字 key。
- 修正：明确这三个 Map 字段 fixture 一律用 `{"$jsMap":[[100,{...}], ...]}`（`deltas`/`wallets` 嵌套 `$jsMap`/`$jsSet`），或要求在 harness 中按字段名做对象→Map（数字块号键）转换；同时补 `_positions` 的 `$jsMap` 示例（`{"$jsMap":[["default",{"buyTime":...,"buySignalAt":null,"buyPriceBnb":...}]]}`）。否则 T4c 独立验收 fixture 录不起来。

### 2.2 非阻断建议 / 勘误（建议顺手修，不单独阻塞）

1. **§9.3 L1227 `_test_mm_holder_recent4_weak_arm.cjs` 映射/基线红**：B4 实为「键在 `getFactorKeys` + FactorBuilder 白名单接线」（行为/键集，通过），源码锁是 E1；表中「B4 键集/源码锁」应改为「B4 键集；E1 源码锁」；「A/C–F 门层归 M3」无 F 段（文件只有 A–E）。另应注明基线红 2 项（C1 期望末位 `mm_holder_recent4_weak`、实际 `mm_reg_act15s_overheated`；E1 源码锁期望 `PT280`、实际 `PT333`），Rust 验收只重放 B1–B4/D（全过），不要把 C1/E1 当 T4c 回归。
2. **§9.2 L1200 `fa-t4c-swings-001` 覆盖列 typo**：`#44?（legCog 全部）` 中 #44 是 `holderFastDrawdownAbs`（holderHistory 键，属 `fa-t4c-holderhist-001`），应改为「§6.8/§6.9 trendCog 全部」。
3. **§4 L385 表述**：称两处「各自独立计算同一 `arr`」，实际 `_flexFallLegFactors` 用同块归并后的 `blkArr`（`p.blk!=null && last.blk===p.blk` 替换末点；连续 `blk=null` 不合并）而非原始 `arr`；§7.4 已正确，建议 §4 同步以免误导。
4. **§9.3 小错（L1222 holder_trend / L1228 current_vs / L1235 prune_survival / L1232 fa_backtest_speedups）**：`_test_holder_trend_slot_series` C 段还有 `C3b/C3c`；`_test_current_vs_launch_factor` 源码锁段是 G/`I5`（无 K7）；`_test_traded_block_prune_survival` 还有 B1/B2；`_test_fa_backtest_speedups` 还有 C/D/E/F（C 属 T4a flap P0，E 属条件求值器，F 属 T4d 原数往返）。
5. **§3.2 `_median` 空数组**：注「空数组未定义」实为返回 `NaN`（`sorted[-1]+sorted[0]` = `undefined+undefined` → NaN），不是抛异常；建议写实（fixture 不喂空数组即可）。
6. **NaN 语义实现提醒（§3.2 L304 / §9.4）**：spec 正确写出 `Math.min(NaN,100)→NaN`、`Math.max(NaN,0)→NaN`；但 Rust `f64::min/max` 是 IEEE minNum/maxNum（遇 NaN 返回另一参数），与 JS 不同。建议在 §9.4 数值条明确 `min/max` 处用 `jsnum` 语义封装或手写 NaN 传播，尤其 `_calculateTrendStrength`、`fallLegMaxDropWithin`、各处 `Math.max(0,...)`；否则退化输入（avgPrice=0 等）与 `$jsNumber:"NaN"` fixture 会对不上。
7. **§9.3 L1228 源码锁数量措辞**：「含 I5/G/K7 源码锁」中的 K7 应为 `I5/G`（K 段只到 K6 行为/透传）；无功能影响。
8. **§1.4 #6 `_median`/`_olsSlope`「仓库内零调用方」**：在当前 `src/services/FourMemeFactorAggregator.js` 与 `src/` 下确实零调用；但历史临时脚本副本 `scripts/_tmp_baseline_fa.{js,cjs}` 内各有同名实现并有内部调用（非当前 FA）。建议注明「当前 FA/现役 `src/` 零调用方」。
9. **§9.5 第 7 条与 §1.3 T4i 范围表述张力**：§1.3 T4i 行说「本片验收只要求完整路径 + 对拍 helper 可共享（§6.12）」，§9.5 第 7 条把「`neededKeys` 慢路径与子集快路径 T4c 键 … `_test_backtest_trigger_factor_subset` B4 逐键 Object.is 对齐」列进验收清单。建议明确：T4c 验收 = 完整路径 + `_trendCognitionFactors` 等 helper 的 `neededKeys` 逐位对拍（直接调用）；`_buildFactorMap` 慢路径/`_buildSubsetFactorMap` 子集路径的接线与 B4 全量回归归 T4i（除非 Lead 把 T4i 并入本片）。
10. **`§9.2 fa-t4c-default-001` 的 200 键断言依赖 T4b 实现（并核对 r2 的「T4b 已落」表述）**：Rust 当前 main HEAD（`fc7faf67`）只落了 T4a（`richer-fa/src/` 无 T4b 模块，`state.rs` L239 仍是 `_positions: Vec<()>`，无 `PositionSeed`；`get_factor_keys` 现在只有 61 键 = 38+23）；T4c 加入 57 字面量键后若 T4b 仍未落，只有 118 键。该 fixture 写死「Rust 期望 T4a+T4b+T4c=200」意味着 T4c 验收须在 T4b Rust 落地之后（或把 200 键断言标为 T4b 集成门禁）；同理 `_relPriceTrend`/`_relPriceTrendLastPruned` 的 push/prune 归 T4b，T4c 在 T4b 未落前只能用 `patchTokenState` 种状态做独立验收，无法用真实 tick 重放 `_test_uptrend_cognition_factors`/`_test_flex_fall_leg` 的 tick 构造路径。r2 新增的「T4b 已落最小 `PositionSeed{buy_time}` 种子」（§2.4 L203、§9.4 L1270、Q3 L1307）与当前 main 代码不符——若 T4b 在并行 worktree 落地尚未进 main，建议在 spec 写明确切前置提交/任务号并在验收前核对目标分支；否则 T4c 应维持 T4a 占位。这是排期依赖，不是公式错误，但建议在 spec §1.3/§9.2 明确写成前置条件。
11. **`_test_holder_series_rebuild.cjs` 误标澄清**：spec 判断正确——该文件确为 web `holder-series.js` + `/api/tokens/holder-series` + 前端重建测试；A 节用 FA 真身重放校验 `holderCount`（属 T4a 键），B–E 为 web 口径，不纳入 richer-fa T4c 验收；`_test_price_series_rebuild.cjs` 不涉及 FA，跳过正确。
12. **§9.1 `sourceSha256` 列表**：FA 顶部虽 `require('../market-analysis/buy-point-snapshot')` 的 `detectSwings`，但 T4c 实际调用的是内联 `_detectSwingsOnArr`（`detectSwings` 在 FA 内已无调用点）；`sourceSha256` 保留该文件无妨，建议备注「仅作基线哈希留档，T4c 不依赖其运行期符号」。

---

## 3. 跨切片依赖评估（`_blockBuyAgg` / `_positions` / 独立验收）

| 依赖 | spec 处理 | 评估 |
|---|---|---|
| `_relPriceTrend` / `_relPriceTrendLastPruned`（T4b push/prune） | §1.3 归 T4b；T4c 只读；独立对拍 patch | **合理**，但 T4c 大量键（windowFloor 7 键、trendCog 全部、flex 全部、legGap、tradedBlkConc、swings）依赖该原料；T4b 未落地时只能用 `patchTokenState`，**真实 tick 端到端 replay 阻塞到 T4b 落地**（见 N10） |
| `_blockBuyAgg`（T4e 写、T4e prune） | §1.3/§9.6 Q2：T4c 只读；独立验收 patch；不提前实现写入 | **合理，不阻塞** T4c 实现；`_test_leg_gap_split_shape` A 段真实 tick 复现须等 T4e（或 fixture 用 patch `_blockBuyAgg`），Q2 已明示。注意 `patch` 须用数字键 `$jsMap`（B7） |
| `_positions` / `_lastPositionKey`（T4f 写） | §9.6 Q3：T4c 定义最小只读字段（`buySignalAt/buyTime/buyPriceBnb`）；patch 种；T4f 落地后复核。r2 称 T4b 已落最小 `PositionSeed{buy_time}`，但当前 main `state.rs` 仍为 `_positions: Vec<()>`（无 PositionSeed），见 N10 | **合理，不阻塞**；T4c 只需读三字段。但 fixture 若在 `patchTokenState` 种最小 pos 后再调 `processTick`，JS priceAccepted 的 positions 循环会访问 `highestPriceSinceBuyBnb/highestHoldersSinceBuy/mcap40TokenAgeSec`（`undefined` 比较为 false，不抛）；Rust 最小 struct 须确保 processTick 侧无 panic（T4f 插入位置见 §5.2 备注），或 T4c fixture 避免 patch 后再跑 price 段。Q3 已提示以 T4f spec 为准 |
| `_postPeak*` 清零/`_postPeakReset`（T4g 累计） | §1.3/§5.3 (h)(i)：T4c 清零四计数并产出同 tick 局部信号 | **合理**；T4g 未落地时 fixture 只观察清零与状态即可，Q/§9.2 已写；注意 `_postPeakReset` 须跨模块以返回值/局部信号传递，不得让 T4g 重算阈值 |
| `_updateDipState` 调用点（T4g） | §5.3 (a) 留位 | 合理，T4c 不实现 |
| `T4i` `_buildSubsetFactorMap`/`buildTriggerFactorMap` | §1.3/§6.12 | 合理但 §6.12 事实需修（B4/B5），并明确 §9.5 第 7 条归属（N9） |
| `patchTokenState` 白名单/编码 | §9.1 | 白名单 30 字段齐全；但 Map 字段编码规则须补死（B7） |

结论：跨切片依赖设计**总体合理，不阻塞 T4c 核心 helper 实现与 patch 驱动的独立验收**；但存在两个排期前置：T4b 的 `_relPriceTrend` 类型/push 先落（否则真实 tick fixture 与 200 键 getFactorKeys 不能过），以及 T4c fixture harness 的 Map 编码修正（B7）。

---

## 4. 测试锚/误标澄清核对

- `_test_holder_series_rebuild.cjs`：非 T4c FA 验收（web 重建；A 节 FA 真身对拍 holderCount 属 T4a 口径）——**spec 澄清正确**。
- `_test_price_series_rebuild.cjs`：web 价格图，不涉 FA——**正确**。
- `_test_mega_cap_first_reach.cjs`：键属 T4f，T4c 只在 priceAccepted 写点顺序上保留其后位置（`_pushPriceSeriesPoint` L2772 在其后）——**正确**。
- `_test_mcap_bnb_domain.cjs`：13 通过 / 1 基线红（F3 源码锁 `3 !== 1`）——**spec 已注红正确**。
- `_test_uptrend_cognition_factors.cjs`（当前 §9.3 L1221）：需按 B6 重列（T257 D 段是 T4c 行为，不能归 T4b；首组 E 段漏列；E3 歧义；无 F 段）。
- `_test_mm_holder_recent4_weak_arm.cjs`：B1–B4/D 全过；基线红仅 C1/E1 源码锁（门层/版本常量），spec 应注明（N1）。
- `_test_flex_fall_leg.cjs`：A/B/C 行为、D1 门层/D2 键集透传——spec 分级正确。
- `_test_holder_trend_slot_series.cjs`：A/B/D/E 行为 + C 源码锁（C1–C6，另 C3b/C3c）——spec 方向正确；A6 零价解耦、A7 价格 10s 桶、E6 defer 倒序均有实测支持。
- `_test_traded_block_chg.cjs`：A 链维护归 T4a、B/C/D 归 T4c/探针——正确（D1/D2 存在）。
- `_test_backtest_trigger_factor_subset.cjs`：B4 确含 15 个 T4c 键（`fallLegSecFlex/AfterEntry, rsi14Sec, rsi9Bar5mRt, trendTotalReturn, trendSlope, holderTrendGrowthRatio, holderTrendSlopeExSniper, riseConcentrationEndPct, riseLegTailJumpSharePct, swingDirSwitchN, fallLegDepthPctAfterEntry, fallLegMaxDrop3sPct, legMaxGapSec, legGapRatioPct`）——归 T4i 合理。

---

## 5. 复核命令（可复现）

```bash
# 键集/sha/空态（零 DB 零网络）
node -e "const c=require('crypto'),FA=require('./src/services/FourMemeFactorAggregator');const fa=new FA({}, {info(){},warn(){},error(){}});const ks=[...fa.getFactorKeys()];console.log(ks.length,c.createHash('sha256').update(ks.slice().sort().join('\n')).digest('hex'));const T0=1700000000000;fa.registerToken('0xtoken',{createdAtMs:T0,totalSupply:1e9});const f=fa._buildFactorMap(fa._states.get('0xtoken'),T0+60000);console.log(Object.keys(f).length)"

# Detector 锚
node -e "const TD=require('./src/trading-engine/TrendDetector'),HD=require('./src/trading-engine/HolderTrendDetector');const t=new TD(),h=new HD();console.log(t._calculateCV([1,2,3,4,5,6]),t._confirmDirection([1,2,3,4,5,6]),t._calculateTrendStrength([1,2,3,4,5,6]).score,t.detect([1,2,3,4,5,6,7,8]));console.log(h.calculateDecreaseStats([1,2,3,2,1,0]))"

# _holderDistinctBlocks 反例
node -e "const FA=require('./src/services/FourMemeFactorAggregator');const fa=new FA({}, {info(){},warn(){},error(){}});fa.registerToken('t',{createdAtMs:1000,totalSupply:1e9});for(let b=0;b<9;b++)fa.processTick({token_address:'t',trade_type:'buy',sender_address:'0xw'+b,trader_address:'0xw'+b,price_bnb:1e-6,bnb_amount:.1,token_amount:10,block_number:100+b,timestamp:1000+b*1000,tx_hash:'0x'+b,log_index:0},{emitFactors:false});const s=fa._states.get('t');console.log(s._holderDistinctBlocks,s._holderExSniperStartBlock)"

# 9 点 trendCV 实测
node -e "const TD=require('./src/trading-engine/TrendDetector');const t=new TD();console.log(t._calculateCV([1.1,1.2,1.3,1.4,1.5,1.6,1.7,1.8].map(x=>x*1e-6)))"

# 既有行为测试（均零 DB；基线红项见 §0.1）
for t in _test_uptrend_cognition_factors _test_holder_trend_slot_series _test_flex_fall_leg _test_mm_holder_history_gates _test_current_vs_launch_factor _test_high_hold_retail _test_fourmeme_fa_factors _test_fa_backtest_speedups _test_block_rise_leg _test_traded_block_chg _test_traded_block_prune_survival _test_leg_gap_split_shape _test_backtest_trigger_factor_subset; do node test/$t.cjs >/dev/null 2>&1; echo "$t exit=$?"; done
```

---

## 6. 结论

**NEEDS-FIX**（阻断项 B1–B7，均为 spec 精确性/完整性问题，非业务语义翻案；按 Lead 默认「严格逐位复刻 JS、不自行修 JS 遗留」的总体方针已被 spec 正确采纳，`direction.passed`、holderTrend 清环、direct 乱序、flex 合并等 quirk 均要求逐位复刻并入 fixture 留档）。建议 rm-js-archaeologist 修正 B1–B7 与 §2.2 的勘误后复审；核心 80 键公式、锚/腿/RSI/holderTrend/history 语义、Detector 类行为与 swings core 复用经 Node 零 DB 实测与 spec 一致，无阻断性公式误抄。

---

## 7. r3 复验（2026-12-24，commit `a7a33518`）——最终结论 **PASS**

### 7.1 复验基线核对

| 项 | 实测 |
|---|---|
| spec 文件 sha256 | `38159c480735632a57e93809461972aadd99932fe7fb541c76d764d5f206bbbb`（与协调者给定一致；1339 行） |
| 80 键清单 sha256 | `62cec88441a81b71ebb77f8a1c331fa24687430a6f568c4907d21b866231fa86`（从 r3 §1.1 重算与 JS `getFactorKeys()` 一致；80/80 唯一、missing=0；JS 全量 490 键 sha `07d95b24…` 不变） |
| JS 语义基线 | `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/trading-engine/{TrendDetector,HolderTrendDetector}.js src/market-analysis/launch-price.js` 为空（r3 只改 spec，不改 JS） |
| r3 改动范围 | `git show a7a33518` 仅改 `M1-T4c-spec.md`（43+/34-）：B1–B7 + §2.2 勘误；未触碰 §1.1 键表/§6 逐键公式主体/写点契约 |

### 7.2 B1–B7 闭合核对（行号为 r3 当前行号）

| 项 | r3 位置 | 复验证据 | 状态 |
|---|---|---|---|
| B1 `_holderDistinctBlocks` | §5.1 L415 | 已改为「每次新块（含边界定型后）均自增；`===5` 时 write-once 写 `_holderExSniperStartBlock`，之后计数继续增加但不再使用」；重跑 9 不同块探测：`_holderDistinctBlocks=9, startBlock=104, series=8`，与 §6.5 L619 一致 | **闭合** |
| B2 9 点 trendCV | §6.4 L595 | 已改为 `0.15801985155020132`；重测 `TrendDetector._calculateCV([1.1..1.8]×1e-6) = 0.15801985155020132`；并注明 fixture 仍以 JS 录制值为准 | **闭合** |
| B3 floor 脚注 | §6.1 L549 | 已写死 `launchConstBnb===null \|\| !(launchConstBnb>0) → null`、否则 `minRelPriceBnb>0 && < const ? min : const`；重测 `floorLaunchPriceBnb(null,1e-8)===null`、`floorLaunchPriceBnb(FL,1.15e-8)===5.546337995470633e-9`；`?? _relFirstPriceBnb` 仅在 #1/#4/#13/#14/#17，且明示 #3/#6 无回落 | **闭合** |
| B4 子集 fast list / organic | §6.12 L757–L758 | r3 列出的 **25 个 T4c fast-list 键**与程序提取的 `_SUBSET_FAST_KEY_LIST ∩ T4c` **逐键完全一致**（含 `surgeStartSec`，明示「不是不含 surge」）；新增 `_ORGANIC_SHAPE_DEPENDENCY_KEYS` 扩张 3 键（`currentVsLaunchPct/tradedBlkCount/minMaxBlockSpan`，FA L1339–1343/L9197–9200/L9755–9758）说明 | **闭合**（残留 1 条非阻断勘误见 7.4(a)） |
| B5 neededKeys 分组语义 | §6.12 L747–759、§6.2 L555–556 | 已按 JS 探针分组写死 anchors 恒算 / block 键门控默认 / trend / trendCog / flex / window floor / RSI / holderTrend / holderHistory。重跑探针：`_buildFactorMap` 慢路径 `new Set()`（含持仓）下 anchors 实际值、blocks `0/null`、pullback `null`；慢路径请求 `swingDirSwitchN` 时 blocks 仍 `0/null` 而 trendCog 非门控键照算；请求 `rsi14Sec` 时 pullback `null`——全部与 r3 表述一致。pullback 两键已限定「组被需要时照算、组未需要时默认 null」 | **闭合** |
| B6 §9.3 测试锚映射 | §9.3 L1230（+ L1209 覆盖列） | 已按文件真实段名/行号重列：D act 密度 L210 归 T4b；D T257 下跌腿 L277（D1–D7）归 T4c；E L252（E1/E2 探针快照、E3/E4 源码锁）；E L357 T269（E3=行为 5.08、E7c 随机、E8c 源码锁）；N/O/P；明示无 F 段、O8/P7 混合段。逐项与 `grep check('` / `console.log('` 实测一致 | **闭合** |
| B7 fixture Map 编码 | §9.1 L1182–1186 | 已写死 `_holderHistoryBlocksMap`/`_blockBuyAgg`/`_positions` 及所有 Map 字段一律 `$jsMap`（数字键用 JSON number）、Set 用 `$jsSet`，并给出三字段完整示例（`_positions` 改为 `{"$jsMap":[["default",{...}]]}`）；其余字段数组/对象/null；对 T4a harness 直接 `state[k]=v` 语义兼容（codec 递归 decode 支持嵌套 `$jsMap/$jsSet`） | **闭合** |

### 7.3 §2.2 非阻断勘误闭合核对

| # | 位置（r3） | 状态 |
|---|---|---|
| N1 recent4 测试映射/基线红 | §9.3 L1236 | 闭合：B4 改为键集（`getFactorKeys`+FactorBuilder 白名单）、E 为接线源码锁、明示无 F；注明基线 10 过/2 红及 C1/E1 具体差异；验收只重放 B1–B4（D 全过但属门层） |
| N2 `#44?` typo | §9.2 L1209 | 闭合：已改为 T257 D + T269 E +「§6.8/§6.9 trendCog 全部（#53–#63、#66–#70、#76–#80 等）」（见 7.4(c) 轻微措辞） |
| N3 §4「同一 arr」 | §4 L387 | 闭合：明确 `_trendCognitionFactors` 用原始 `arr`、`_flexFallLegFactors` 用同块归并 `blkArr`，不是同一 `arr` |
| N4 测试小错 | §9.3 L1231/L1237/L1241/L1244 | 闭合：holder_trend 补 C3b/C3c；current_vs 去掉 K7；prune_survival 补 B1/B2；speedups 补 C/D/E/F 归属 |
| N5 `_median` 空数组 | §3.2 L266 | 闭合：明确返回 `NaN`（不抛异常），调用方保证 len≥2 |
| N6 NaN min/max 提醒 | §9.4 L1287 | 闭合：新增 JS `Math.min/Math.max` NaN 传播 vs Rust `f64::min/max` minNum/maxNum 差异警告，并点名 `_calculateTrendStrength`/`fallLegMaxDropWithin`/各处 max-min 须用 jsnum 语义封装或手写传播 |
| N7 K7 措辞 | §9.3 L1237 | 闭合：明确 K 段至 K6、无 K7、源码锁在 G/I5 |
| N8 `_median/_olsSlope` 措辞 | §1.4 L146 | 闭合：限定「当前 FA/现役 src 零调用方」，并注明历史临时脚本副本 `scripts/_tmp_baseline_fa.{js,cjs}` 非当前 FA |
| N9 T4i 验收边界 | §6.12 L759、§9.5 L1303、§1.3 L134 | 闭合：三处一致——T4c 验完整路径 + helper 直接调用 neededKeys 逐位对拍；慢路径/子集接线与 B4 全量回归归 T4i（除非 Lead 并入） |
| N10 排期前置 | §1.3 L137、§9.2 L1205、§9.5 L1293 | 大体闭合：已加排期前置与 200 键集成门禁（T4b 落地前用 patch 验收，T4c+T4a=118）。**残留措辞不一致见 7.4(b)**（非阻断） |
| N11 重建测试误标 | §1.4 L143、§9.3 L1232–1233 | 无需改动（原文已正确）；r3 保持 |
| N12 sourceSha256 注明 | §9.1 L1178 | 闭合：已注明 `buy-point-snapshot.js` 仅基线哈希留档，T4c 实际用内联 `_detectSwingsOnArr`、不依赖其运行期 `detectSwings` |

### 7.4 r3 残余非阻断勘误（不影响 PASS）

(a) **§6.12 L757「不在 fast list」散文列枚举漏 1 键**：程序提取 `T4c 80 − fast list 25 = 55` 个不在快路径的键；r3 枚举覆盖 54 个，仅漏 `fallLegMaxDrop3sPct`（不在 `_SUBSET_FAST_KEY_LIST`，请求它会回退慢路径）。不影响 25 键正向清单与实现（§6.12 已给出 25 键精确集），建议在该句补入 `fallLegMaxDrop3sPct`。
(b) **PositionSeed「已落」措辞与当前 main 不符**：r3 L205（§2.4）、L1279（§9.4 `state.rs`）、Q3 L1316 仍写「T4b 已落最小 `PositionSeed{buy_time}` 种子」；当前 main HEAD `a7a33518` 的 `rust/crates/richer-fa/src/state.rs` L239 仍为 `_positions: Vec<()>`，`src/` 无 T4b 模块（r3 自己 L137 的排期前置也说「T4b Rust 落地前」）。**不影响 T4c 实现/验收路径**（L137 已明确 patch 验收、T4b 落地后才跑真实 tick/200 键），建议把这 3 处改为「T4b spec 定义最小 `PositionSeed`；T4b Rust 落地前 T4c 用 T4a 占位 + patchTokenState」以消内部矛盾。
(c) **§9.2 L1209 行文小混**：swings fixture 覆盖列把 `#76–#80`（§6.11 blockRise/tradedBlockChg）挂在「§6.8/§6.9 trendCog 全部」括号里；建议改标「§6.8/§6.9 + §6.11 等」。
(d) **探针提示（非 spec 错）**：`buildTriggerFactorMap(token, now, new Set())` 在未持仓票会走 `_buildSubsetFactorMap` 子集快路径返回 `{}`（不是慢路径默认值）；§6.12 已明确其对象是 `_buildFactorMap(state, now, {neededKeys})` 慢路径，T4c/T4i 对拍慢路径默认值时应直接调 `_buildFactorMap`（或有持仓/含 fast-list 外键）以稳定命中慢路径。

### 7.5 r3 复验命令与结果

```bash
# spec sha / 80 键 sha
shasum -a 256 docs/rust-migration/specs/richer-fa/M1-T4c-spec.md
# => 38159c480735632a57e93809461972aadd99932fe7fb541c76d764d5f206bbbb

node -e "const c=require('crypto'),fs=require('fs');const spec=fs.readFileSync('docs/rust-migration/specs/richer-fa/M1-T4c-spec.md','utf8');const ks=[...spec.match(/### 1\.1[\s\S]*?(?=\n### 1\.2)/)[0].matchAll(/^\d+\. \`([^\`]+)\`/gm)].map(x=>x[1]);const sha=s=>c.createHash('sha256').update(s).digest('hex');console.log(ks.length,new Set(ks).size,sha(ks.slice().sort().join('\n')))"
# => 80 80 62cec88441a81b71ebb77f8a1c331fa24687430a6f568c4907d21b866231fa86

# B1/B2/B3/B5 复验探针（零 DB）
# B1: 9 blocks -> distinct=9/start=104/series=8
# B2: _calculateCV([1.1..1.8]e-6) = 0.15801985155020132
# B3: floorLaunchPriceBnb(null,1e-8) = null; floorLaunchPriceBnb(FL,1.15e-8) = 5.546337995470633e-9
# B4: fast list ∩ T4c = 25 keys（逐键匹配 spec L757）；not-in 55 keys（仅 fallLegMaxDrop3sPct 未列名）
# B5: slow path (with position) empty Set -> anchors actual, blocks 0/null, pullback null;
#     req swingDirSwitchN -> riseLegSec actual/launchPullback 0, blocks 0/null;
#     req rsi14Sec -> launchPullback null, tradedBlkCount 0, minMaxBlockSpan null
```

既有 JS 行为单测串行复跑（零 DB；JS 基线未变）：
- 全绿：`_test_uptrend_cognition_factors` 75/0、`_test_holder_trend_slot_series` 34/0、`_test_flex_fall_leg` 6/0、`_test_mm_holder_history_gates` 18/0、`_test_current_vs_launch_factor` 40/0、`_test_high_hold_retail` 48/0、`_test_fourmeme_fa_factors` 42/0、`_test_fa_backtest_speedups` 7/0、`_test_block_rise_leg` 4/0、`_test_traded_block_chg` 13/0、`_test_traded_block_prune_survival` 9/0、`_test_leg_gap_split_shape` 13/0、`_test_backtest_trigger_factor_subset` 18/0。
- 基线既有红（与 r3 映射表一致，非 T4c 回归）：`_test_mm_holder_recent4_weak_arm` 10 过 / 2 红（C1 末位激活序、E1 PT 版本源码锁；B1–B4/D 全过）；`_test_mcap_bnb_domain` 13 过 / 1 红（F3 源码锁 `3 !== 1`）。

### 7.6 最终结论

**PASS**（commit `a7a33518`，spec sha256 `38159c480735632a57e93809461972aadd99932fe7fb541c76d764d5f206bbbb`）。

- **阻断项 B1–B7：全部闭合**（逐项证据见 7.2）。
- **§2.2 非阻断勘误 N1–N12：已闭合/已注明**（N10 口径见 7.4(b)，不阻断）。
- **剩余阻断项：无**。
- **剩余非阻断建议 4 条**（7.4 a–d）：补 `fallLegMaxDrop3sPct` 到 not-in 枚举；统一 PositionSeed「已落」措辞；修正 swings 覆盖列的 §6.11 标注；T4i/QA 慢路径对拍直接调 `_buildFactorMap`。
- 复核放行条件：T4c 实现与验收须按 spec §1.3 L137 排期前置执行——T4b Rust 落地前用 `patchTokenState` 种 `_relPriceTrend/_blockBuyAgg/_positions` 做完整路径 + helper 对拍；真实 tick 端到端 replay 与 200 键 `get_factor_keys` 断言待 T4b Rust 集成后启用。
