# QA 预审报告：M1-T4f（richer-fa 持仓 / 入场 / 离场状态与硬出口只读 API，36 键）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对
  `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/trading-engine/core/burst-cooldown-exit.js src/market-analysis/entry-small-sell-bundle-exit.js src/market-analysis/sell-point-type-router.js` 为空；
  `FourMemeFactorAggregator.js` SHA-256 = `46a010caab88d5d05682db64fa2cd33a16c92048e11a78b1d5b6c053cfbfb82f`（12,349 行）
- 当前工作区 HEAD：`b0ccbfe6`（审阅期间并行会话推进；本报告全部 JS 实测均针对上述基线文件；Rust 工作树存在并行会话未提交的 T4b 改动）
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4f-spec.md`（1124 行，SHA-256 `02206cf90fd3d68b6ff4635761b1411a78a5d7874e1870218afbdfed867b1fe9`；36 键清单 sha256 `212e9eda0ffb03fb51d73d9d29ae2d46f2303c06265c6fee52fb01edf4eb87e7`）
- 上游参照：`factor-aggregator-plan.md`、`M1-T4a-spec.md`、`M1-T4b-spec.md`、`M1-T4c-spec.md`、`M1-T4d-spec.md`、`M1-T4e-spec.md`、`M1-T4g-spec.md`、`M1-T4h-spec.md`、`M1-T4i-spec.md`、`docs/rust-migration/specs/richer-core/{fa-shared-constants.md,fa-pure-monitors.md}`、`docs/rust-migration/gates/qa-m1-spec-review-T4b.md`
- Lead 先行裁定（本报告按此验收）：
  1. `_entrySmallSellBundleFactors` reader 归 T4f；tracker `_trackEntrySmallSellBundle` 归 T4e（T4e 调用 T4f helper/同式，不得另建字段）。
  2. `_roundTripNoteTick` 属 T4e 但写 T4f pos 字段，须通过 T4f helper/同式实现，不得双份字段。
  3. `FaTick` 补 `vt` 字段为接口补丁（回测虚拟时钟语义）。
  4. 非法/TypeError quirk：能确定性复刻的严格复刻或 Result 错误文案逐字一致；极端合成输入可标 jsOnly 但需说明。
- 方法：逐节对照 JS 源码/单测源码，独立运行零 DB 零网络 Node 探针（v23.4.0），重放全部 T4f 相关 `test/_test_*.cjs`；对照 Rust 现状与 T4a/T4b/T4c/T4d/T4e/T4g/T4i spec 的跨切片契约；只写本报告，不改 spec/代码，不 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `M1-T4f-spec.md` | **NEEDS-FIX** | 36 键清单/sha/矩阵、各 API 公式、写点行号、全部 25+ 个测试锚基线与数值例主体经逐项核对与 JS 一致；但存在**最小数值例自相矛盾**（§0.2 mcap40）、**quirk/TypeError 未按 Lead 裁定收口且 null-bn 误标 jsOnly**、**与 T4e 的时间域类型冲突（i64 vs f64）**、**`_positions` 局部种子/状态快照与 T4b/T4c/T4e/T4i 夹具不兼容**、**跨切片所有权尚存冲突/未签**、**§9.2.6 Step 9 插入槽位与 JS 实际序不符**、以及若干 Rust 模块/函数名/键数事实错误。 |

> 实测要点：36 键与 plan §5.2 / JS `getFactorKeys()`（490，sha `07d95b24…539`）/ `pointtype-arm-matrix.json` 完全一致（0 缺 0 多）；与 T4a 38 键零重叠（并集 74）；`_SUBSET_FAST_KEY_LIST`/`_TRIGGER_CHEAP_KEY_LIST` ∩ T4f 同为 7 键；空态 7 个 0 + 29 个 null（§4.1 逐键一致）；§0.2 除 mcap40 行外全部数值例独立复测一致；§10 全部测试锚计数与基线红均与实测一致。

---

## 0. 本次实测与探针记录（可复现）

### 0.1 键集 / sha / 矩阵 / 清单

| 探针 | 实测结果 | 对照 spec |
|---|---|---|
| plan §5.2 `#### M1-T4f（36）` 解析排序 sha256 | 36 键、去重 36、sha `212e9eda0ffb03fb51d73d9d29ae2d46f2303c06265c6fee52fb01edf4eb87e7` | §0.1/§1.1 一致 |
| spec §1.1 编号清单解析 | 36 键、顺序与 plan 逐项相同，sha 同上 | 一致 |
| `new FourMemeFactorAggregator({}).getFactorKeys()` | 490 键，sha `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`；含 T4f 36 键（0 缺）；不含 `buyTime`/`highestPriceSinceLastBuyBnb` | §0.1 一致 |
| `pointtype-arm-matrix.json.factorKeys.keys` | 490 键，sha 同 JS；含 T4f 36 键（0 缺） | 一致 |
| plan 8 切片并集 | 38+82+80+75+81+36+31+67=490，去重 490 | 一致 |
| T4a 38 ∩ T4f 36 | 0 重叠；并集 74 | §0.1 一致 |
| `_SUBSET_FAST_KEY_LIST` ∩ T4f / `_TRIGGER_CHEAP_KEY_LIST` ∩ T4f | 各 7 键：`entryActTotalBnb30s, entryWeakZhuangShape, boughtByPointType, lastExitKind, secSinceLastExit, lastExitWeakZhuang, rebought`；无 `entryPremiseFailed`/位置键 | §0.1 一致 |

### 0.2 §0.2 数值探针逐项复测

| 探针 | 独立实测 | 对照 spec |
|---|---|---|
| 空仓空态（`registerToken(createdAtMs=T0,totalSupply=1e9)` + 1 tick + `buildFactorMap(T0+2000)`） | 36 键均 own-property；7 键 `0`（`buyPrice,buyPriceBnb,holdDuration,realHoldDuration,profitPercent,entrySmallSellBundleWallets,entryPremiseFailed`），其余 29 键 `null` | §0.2 L32 / §4.1 一致 |
| 基本持仓（§0.2 reproducer） | `buyPrice=7.45e-6, buySignalAt=T0+1000, buyExecutedAt=T0+2000, buyExecutedPriceBnb=1.1e-8, holdDuration=61, realHoldDuration=60, profitPercent=0, highestPriceSinceLastBuy=7.45e-6, drawdown=0, peakMarketCapSinceLastBuy=10, entryMarketCap=10, highestHolderCountSinceLastBuy=1, holderDrawdown=0, peakProfitPct=0, secSincePeak=60, mcapPeakBnb=10, secSinceMcapPeak=60, mcapRiseHalfSec=0, tokenAgeAtMcap40Sec=null, sinceEntry*=0, secSinceEntrySmallSellBundle=null, entrySmallSellBundleWallets=0, entryActTotalBnb30s=null, entryWeakZhuangShape=null, entryPremiseFailed=0, boughtByPointType=null, lastExitKind=null, secSinceLastExit=null, lastExitWeakZhuang=null, rebought=null` | §0.2 L33 一致 |
| 后续可靠价 `1.5e-8@T0+30000`，build `T0+40000` | `profitPercent=49.999999999999986`，`peakProfitPct` 同值，`drawdown=0`，`secSincePeak=10`，`secSinceMcapPeak=10`，`mcapRiseHalfSec=14`，`mcapPeakBnb=14.999999999999998`，`peakMarketCapSinceLastBuy=14.999999999999998`，`highestPriceSinceLastBuy=0.000011174999999999999` | §0.2 L34 一致 |
| fire 峰回填 0xc7fe 比例（fire 100 / 123.6@T0+5000 / 83.9@T0+12000；`buyTime=T0+12000,buySignalAt=T0`；build `T0+15000`） | `peakProfitPct=23.599999999999998, drawdown=-32.119741100323616, profitPercent=-16.099999999999994, highestPriceSinceLastBuy=123.6, peakMarketCapSinceLastBuy=123600000000, mcapPeakBnb=123600000000, secSincePeak=10, mcapRiseHalfSec=0, tokenAgeAtMcap40Sec=5`，消费后 `_pendingBuyFire=null` | §0.2 L35 一致 |
| **`tokenAgeAtMcap40Sec` 入场即 50 BNB（`buyPriceBnb=5e-8,buyTime=T0+5000`）后再 T0+10000 20 BNB、T0+61000 40 BNB** | `setBuyState` 当刻即锁存 `5`；之后 20 BNB tick 仍 `5`、40 BNB tick 仍 `5`；**不会出现 `null`**。能得出 `null → 61` 的是入场市值 <40 BNB 的另一场景（如入场 1e-8=10 BNB）：`T0+10000 2e-8 → null`，`T0+61000 4e-8 → 61`，回落再涨仍 `61` | **§0.2 L36 表述错误（见 B1）；§4.2 #20 公式本身正确** |
| holders 峰/回撤（入场 1 → 2 新钱包买→3 → 2 钱包卖光→1） | 买入后 `3 / 0`；卖出后 `1 / -66.66666666666666` | §0.2 L37 一致 |
| direct vs defer holders（w1 新钱包） | direct `holderCount=2, highest=2`；defer 价格段 `1,1`；`applyWalletTick` 后 `2,1`；下一笔 accepted 直推 tick `3,3` | §0.2 L38 一致 |
| slam A3（pre 0.5+0.5+1.0；入场后 block110 0.1；block111 sell 0.9@8e-9（ts=T0+5000）；block112 0.3@T0+6999；block113 0.1@T0+7000） | `{hitMs:T0+7000,hitBn:113,hitLi:7,price:8.6e-9,sellBnb:0.9,topSellerBnb:0.9,dropPct:-19.999999999999996,volBefore:2.1,cumBuyBnb:0.4,cover:0.4444444444444445,delayMs:2000,slamBlock:111}`；`nowMs=T0+999999` 相同 | §0.2 L39 一致（注：需 slam 块 ts=T0+5000 才成立，见 §3.4） |
| slam 无持仓但环内同序列 | 仍返回同一 hit | §0.2 L40 / §5.7 一致 |
| slam 首条被处理事件 `bn=null` 且环长≥2 | 抛 `TypeError: Cannot read properties of null (reading 'sellBnb')`；经正常 `processTick`（`block_number:null` 两笔，入场后）即可复现（非仅手工 `_noteSlamEvent`） | §0.2 L41 一致 |
| `secSinceEntrySmallSellBundle` 舍入 | dt=0→0；5→0.01；10→0.01；15→0.01；10000→10；30000→30；30010→30.01；30015→30.02 | §0.2 L42 一致 |
| `secSinceLastExit`（`markLastExitKind('stall',T0+1000)`） | build(T0+1000)=0；T0+2234=1.23；T0+500=0；T0+NaN=null | §0.2 L43 一致 |
| `markEntryActivity` 边界（events T0+10000(1),+15000(2),+45000(4),+45001(8)；asOf=T0+45000） | 锁存 6；无事件锁存 0；`clearBuyState` 后不变 | §0.2 L44 一致 |
| 空 `_positions` 但写 8 个 latch | `entryActTotalBnb30s=0.1, entryWeakZhuangShape=0, entryPremiseFailed=1, boughtByPointType='mmm', lastExitKind='other', secSinceLastExit=0, lastExitWeakZhuang=0, rebought=1`；位置键空仓默认（`buyPrice=0, profitPercent=0, peakProfitPct=null`） | §0.2 L45 一致 |
| `setBuyState(null)` / `setBuyState({})` | null → `TypeError: Cannot read properties of null (reading 'buyPriceBnb')`；`{}` 合法（buyTime=Date.now 等默认） | §0.2 L46 一致 |
| 多仓 p1/p2 clear p2；`getHolderFactors` 键数 | 顶层 `buyPriceBnb` 2e-8→1e-8；`_lastPositionKey='p1'`；`getHolderFactors` 30 键（含 `buyTime`/`highestPriceSinceLastBuyBnb`）；未知 key null；`getOpenPositions` 1 项 `positionKey='p1'` | §0.2 L47 一致 |
| burst view/arm/clear/ownWallets | 无 ring+arm(t0) 输出 `{t0Ms:t0,crewSize:0,crewBnb:0,w1Bnb:0,w2Bnb:0,w2SoFarBnb:0,lastAbs1Ms:null,lastAbs2Ms:null}`；clear 后 null；arm(NaN)=false；own `['0xABC','']`→`['0xabc']` | §0.2 L48 一致 |
| JS `toFixed` 边界 | `0.005→0.01`、`0.015→0.01`、`30.005→30.00`、`30.015→30.02`、`1.234→1.23`、`2.345→2.35` | §0.2 L49 一致 |
| premise F1–F7 | 合法/非法（NaN、timeout 0/-1、空 typeId、空白 confirmCondition、非对象）均如 §5.5；`entryPremiseFailed` 严格 `>`（T0+4500→0、+4501→1）；confirm 写一次/confirmedAtMs；failed 写一次/可被 confirm 覆盖；checking 不检查 failed；release 无返回；copy 隔离；clearBuyState 清 premise | §5.5 一致 |
| `markBoughtByPointType`/`markEntryWeakZhuang`/`markLastExitKind`/`markLastExitWeakZhuang`/`markRebought`/`revertEntryAnchors` | 空白串可写、`''` no-op；weak 非 bool no-op、false 锁 0；exitWeak truthy→1、undefined→0；exitKind 白名单覆盖、非法不改 at；revert 恰清 7 字段（不动 `_maxEqualBundleWallets`/`_lastExit*`/`_entryPremise`/positions）返回 true，未知 false | §5.4/§5.5 一致 |
| firstBlockExit 边界（dt=3000 触发 / 3001 不触发；部分卖不触发；clear 后重锁；watch b>=0.1 且 net>0） | 与 spec 一致 | §5.6 一致 |
| postFillBuy（anchor 19.3s：同秒 0.1188 不计、次秒 0.2 计、卖不计）/ rtWave tri-state / washStats | 一致（nowMs undefined→保留、null/NaN/Inf→null、窗 `[buyTime,buyTime+10000]` 含端点） | §5.8/§5.10 一致 |
| entrySmallSellBundle reader（10 钱包；9 钱包；0.015/0.15；0.0149/0.1501；prior 2/10 vs 3/10；同块 fb===bn；anchor/now 闭区间） | 与 §4.2 #27/#28、§5.9 逐值一致 | 一致 |
| 简版 `_positions` 种子（`{buyTime,buySignalAt,buyPriceBnb}`） | `highestPriceSinceLastBuy=NaN`、`highestHolderCountSinceLastBuy=undefined`、`getHolderFactors` 两键 undefined；`getOpenPositions` 每项仍 31 键 | 见 B4 |

### 0.3 JS 单测锚重放（全部实测，`node test/<file>`）

| 测试 | 实测结果 | 与 §10 对照 |
|---|---|---|
| `_test_entry_premise.cjs` | 48 通过 / 1 失败（唯一红 I1：`factorCheckArmActivate` 少 `confirm_age_stale`、多 `mm_small_bundle_share_high`） | 一致 |
| `_test_corrective_reentry.cjs` | 30 通过 / 4 失败（D2/E2/E3/F1） | 一致 |
| `_test_entry_activity_latch.cjs` | 21/0 | 一致 |
| `_test_entry_market_cap.cjs` | 28/0 | 一致 |
| `_test_bought_by_point_type.cjs` | 7/0 | 一致 |
| `_test_first_block_exit.cjs` | 30/0 | 一致 |
| `_test_post_fill_wash_exit.cjs` | 32/0 | 一致 |
| `_test_post_fill_rt_wave_exit.cjs` | 33/0 | 一致 |
| `_test_early_slam_exit.cjs` | 20/0 | 一致 |
| `_test_mm_no_buy_exit.cjs` | 27/0 | 一致 |
| `_test_burst_cooldown_exit.cjs` | 28/0 | 一致 |
| `_test_prebuy_peak_backfill.cjs` | 37/0 | 一致 |
| `_test_sec_since_peak.cjs` | 25/0 | 一致 |
| `_test_mcap_arc_exit.cjs` | 44/0 | 一致 |
| `_test_mega_cap_first_reach.cjs` | 9/0 | 一致 |
| `_test_entry_small_sell_bundle_exit.cjs` | 20/0 | 一致 |
| `_test_since_entry_factors.cjs` | 109/0 | 一致 |
| `_test_since_entry_bundle_wave.cjs` | 11/0 | 一致 |
| `_test_high_profit_no_backing_exit.cjs` | 14/0 | 一致 |
| `_test_weak_zhuang_system.cjs` | 37/0 | 一致 |
| `_test_fa_prefilter.cjs` | 40/0 | 一致 |
| `_test_live_prefilter_parity.cjs` | 24/0 | 一致 |
| `_test_backtest_tick_build_skip.cjs` | 39/0 | 一致 |
| `_test_mcap_bnb_domain.cjs` | 13 通过 / 1 失败（F3：`peakLines.length=3 !== 1`） | 一致（但原因描述不全，见 §3.3） |
| `_test_fourmeme_fa_factors.cjs` | 42/0（确实调用 `git show 7cbbdee`，含 `scenarioPeakProfit`） | 一致 |
| `_test_live_restore_point_type.cjs` | 5/0 | 一致 |
| `_test_graduation_sell_and_anchor.cjs` | 47/0（无真实 T4f 因子调用；仅 stub 字面量出现 `profitPercent/holdDuration`） | 一致 |
| `_test_peak_mcap_factor.cjs` | 6/0（测 `peakMcapBnb` T4e 键 / `_relHighestPriceBnb` T4c；无 T4f 键） | 一致 |
| `_test_mm_strong_shape_lost.cjs` | 71/0（A 判据 / B/C T4g FA 状态机+发射 / D 卖腿条件字面量） | 一致（§1.4 #11 措辞不全，见 §3.2） |
| 跨切片依赖补充：`_test_flex_fall_leg` 6/0、`_test_uptrend_cognition_factors` 75/0、`_test_t280g_bundle_pump_exit` 44/0、`_test_recent_ticks_scan` 25/0 | 全 0 失败 | 一致 |

### 0.4 JS 源码逐段核对

已逐行核对 JS：常量 88–225 / 12320–12340；`_createEmptyState` 持仓与 latch 字段 5541–5579（`_bcRing/_bcArm` 确不在初态，为 undefined；`_entrySmallSellBlocks/_entrySmallSellBundleCandidateBlocks/_walletFirstBuyBlock` 初值 null，`_entrySmallSellBundlePruneAt` 初值 0）；`_roundTripNoteTick` 3542–3641；钱包钩子 3696–3699/3766–3772/3777–3781/3795–3815；burst API 4503–4536；`markBuyFire/clearBuyFire` 4594–4609；`markBoughtByPointType` 4629–4635；`markEntryActivity` 4649–4663；`markEntryWeakZhuang` 4674–4680；premise 4696–4786；`markLastExitKind/Weak` 4801–4822；`markRebought` 4830–4835；`setBuyState/clearBuyState` 4837–4946；`_noteSlamEvent/getSlamNoCoverExit` 4934–5062；firstBlock/postFill getters 5064–5142；`getHolderFactors/getOpenPositions` 5147–5161；`_entrySmallSellBundleFactors` 9025–9056；`_positionFactors` 9059–9175；`_buildSubsetFactorMap` 7 latch 键 9408–9421；`_buildFactorMap` 推进/默认/映射 9782/9803–9856/10589/10633–10663/10962/11642；`processTick` Step 9 2491–2497、价格段 2734–2783、pendingRel 3025–3027、emit 3225；`applyWalletTick` 4372–4446。方法起始行号与 §1.2 表全部吻合。

---

## 1. 已核对一致（无需修改的部分）

1. **36 键清单/sha/矩阵/无重叠**：plan、spec §1.1、JS `getFactorKeys()`、`pointtype-arm-matrix.json` 完全一致；空态 7 零 + 29 null 与 §4.1 逐键一致；`_SUBSET_FAST_KEY_LIST`/`_TRIGGER_CHEAP_KEY_LIST` 交集 7 键如 §0.1。
2. **§4.2 #1–#19、#21–#28 公式**：`_positionFactors` 逐字段（`||`/`??`/`Math.max`/null 语义/raw 不舍入）与 JS 9059–9175 一致；`highestPriceSinceLastBuy`、`peakMarketCapSinceLastBuy`/`mcapPeakBnb`、`mcapRiseHalfSec`、famous 差值族、`entrySmallSellBundle` 两键均精确。
3. **§4.3 #29–#36 状态键**：`entryActTotalBnb30s`/`entryWeakZhuangShape`/`entryPremiseFailed`（严格 `>`、`failed===true`、`confirmed` 覆盖）/`boughtByPointType`/`lastExitKind`/`secSinceLastExit`（toFixed(2)+钳 0+非有限 now null）/`lastExitWeakZhuang`/`rebought` 公式、默认、清仓保留语义均正确；无仓但 latch 已写时照常发射（实测）。
4. **§5.1 setBuyState**：`initBuyTime`（`None`/0→now）、`initHighSinceBuyBnb`、`initMcap40TokenAgeSec`（`(pend&&pend.peakAnyAt)||initBuyTime`）、`entryMarketCapBnb` 保留首锚、famous 四锚重锚、`_fbExitWatch` 快照、`peakProfitPct` pend 回填、`_nbAnchorMs/_nbCumBnb`、`_pw*`、副作用顺序 4923–4928 均逐字一致；多仓/覆写/Map 插入序一致。
5. **§5.2 clearBuyState**：删 key、`_lastPositionKey` 回退剩余末项/null、全清置 `_bcArm=null`/`_entryPremise=null`、不清 `_pendingBuyFire/_firstBlockBuyerBnb/_slamRing/_bcRing` 与 latch 均一致。
6. **§5.3 pending fire**：`markBuyFire` 覆盖单槽、`peakAnyBnb/peakAnyAt/peakRelBnb`；accepted 推进 peakAny（尘照吃/outlier·chainLate 不吃）；priceReliable 推进 peakRel；消费清空；无 mark 退化一致。
7. **§5.4/§5.5 latch 与 premise 状态机**：全部 API 输入校验、返回 boolean/undefined、写一次/覆盖写、无 state 行为、`confirmGate !== false`、`confirmCondition` trim、checking 不检查 failed、release 无返回、atMs 非有限→null 均与 JS 一致（探针见 §0.2）。
8. **§5.6 firstBlockExit**：首块累计条件（`bnb>0`、wallet 真值、`Number(blockNumber)===firstBlockNumber`、无 0.1 门槛、钱包 raw 大小写、跨仓不清）、watch 资格（`b>=0.1 && net>0`）、锁存窗口 `[entryAt, entryAt+3000]` 两端闭、`entryAt` 优先有限 `buySignalAt`、只 lastPositionKey 仓、`rtApproxEq`、清/重锁、fallback 顺序均一致。
9. **§5.7 slam**：`_noteSlamEvent` age 门（`Number.isFinite(createdAtMs)` 0 有限；超龄仅非空环置 null）、`bn/li` Number 化、ring push 字段/小写 wallet/上限 5000、直推与 defer 入口参数；`getSlamNoCoverExit` 稳定排序比较器、entry 前只推 lastRel/cumVol、入场重置块、dust/卖家/跌幅/volBefore/cover 判定、pending 取消同 tick 可开新、as-of 必须等于最后事件、hit 字段顺序均一致。
10. **§5.8 postFillBuy**：`_nbCumBnb` 整秒+1000 起点、只 lastPositionKey、只买且 `bnbAmount>0`、价格段一次、`getPostFillBuyStats` fallback 一致。
11. **§5.9 entrySmallSellBundle reader**：候选集合/qualCount 预门/q 重算/perW 区间 `[0.015, 0.15+1e-9]`、`_walletFirstBuyBlock` 前买判定、priorShare `>0.2+1e-9`、`e.ts ∈ [anchor, now]`、latestTs/maxW、toFixed(2) 舍入均一致（探针全过）。
12. **§5.10 wash/rtWave**：`_pwPairCountAtFill` 锚、`getPostFillWashStats` delta 钳 0；rtWave 写点条件/块键 `buyBlk|sellBlk`/vt 优先/`elapsed ∈ [0,10000]`/全部 positions；`getPostFillRtWaveStats` 第三参三态与窗口一致。
13. **§5.11 写点**：accepted 块持仓峰/mcap40/highestHolders/pendingAny、priceReliable pendingRel、build 头部所有仓 `peakProfitPct` 推进（无 `_need` 守卫；子集路径仅 positions 空可达）与行号均一致。
14. **§5.12 getHolderFactors/getOpenPositions**：30 键清单与顺序、`getHolderFactors` 无 fallback、未知 null、不推进 peakProfitPct、`getOpenPositions` 插入序 + `positionKey` 均一致。
15. **§5.13 burst**：`setBurstCrewRingEnabled` strict true、ring push 字段/raw wallet/上限 2000、`armBurstCooldown` ownWallets 小写去重空串过滤/覆盖写/NaN false、`getBurstCooldownView` `_bcArm` falsy→null/`_bcRing||[]`/`cfg||defaults`、`clearBurstCooldown` 幂等不清 ring、`clearBuyState` 全清 arm；纯函数 `locateBurstCrew`/`buildBurstCooldownView` 契约与 JS 一致。
16. **§6 写点序（除 §9.2.6 Step 9 位置表述见 B6）**：JS 实际序 `钱包聚合(2715)→价格段(2736)→slam 直推(2781)→priceReliable(2785+)/pendingRel(3025→3028)→…→build(3225)`；`_nbCumBnb` 在 2491 早于二者；defer 路径 `applyWalletTick` 钱包聚合→slam(4414)→build(tick.timestamp)(4420)；wallet 槽 4→10→11→13b→13c 顺序与 JS 一致。
17. **§6.3 直推 vs defer 差异表**：`_nbCumBnb`/钱包态/rtWave/价格峰/mcap40/peakProfitPct ≡；slam 依赖 `price_accepted === true`；`highestHolderCountSinceLastBuy` 路径差（实测 direct 2 / defer price-only 1 / apply 后仍 1 / 下一 accepted tick 3）；`_fbExitWatch` 依赖 setBuyState 时刻——均准确。
18. **§8 常量**：`FIRST_BLOCK_BUYER_EXIT`/`_DOWNTREND`、`MM_NO_BUY_EXIT`、`SLAM_NO_COVER`、`SLAM_NO_COVER_TYPES`（10 项顺序）、`POST_FILL_WASH_EXIT`、`POST_FILL_RT_WAVE_EXIT`、`RT_*`、`_MEGA_CAP_MCAP_BNB=40`、`_ENTRY_SMALL_SELL_BUNDLE`、`BURST_COOLDOWN_DEFAULTS`/`2000/60000/5000/5000` 逐值一致；`richer_core::jsnum` 的 `to_fixed/parse_float/round` 存在。
19. **§9.4 fixtures 场景覆盖**：36 键/硬出口/题设分支均覆盖；`_positions` 全形、`_entrySmallSell*` 种子、burst、defer、slam、random 等设计合理（需按 B2/B4 调整）。
20. **§10 测试锚**：全部 25+ 文件计数、基线红归属（`_test_entry_premise` I1、`_test_corrective_reentry` D2/E2/E3/F1、`_test_mcap_bnb_domain` F3）与 `git show` 依赖说明均与实测一致。
21. **停用依赖隔离**：T4f 仅依赖 `burst-cooldown-exit.js`、`entry-small-sell-bundle-exit.js`、`sell-point-type-router.js` 的 `SELL_CAP_LINES`，无 DB/网络/系统钟读取、无叙事/GMGN/cheat 注入键；`_bcRing/_bcArm` 三态（undefined/null/object）在 §3.2/§9.1 已明确，JS 初态确为 undefined。
22. **`T4f` 与 T4a/T4d 钩子一致性**：T4a spec 槽位 4/10/11/13（L746/L752/L753/L760）与 T4d spec L316–328 均与 T4f 一致；`tokenAgeAtMcap40Sec` 写点 T4c 已让出（T4c L132/L205/L423/L1247）；`_firstBlockBuyerBnb` 钱包段钩子 T4d spec 同步。

---

## 2. Blocking 缺口（须修正后再派 rust-dev / 录制 fixture）

### B1. §0.2 L36 `tokenAgeAtMcap40Sec` 探针链自相矛盾（写入错误与写一次冲突）

**位置**：spec §0.2 L36、§4.2 #20 L378。

**实测反例**：
- `registerToken(createdAtMs=T0,totalSupply=1e9)` → `setBuyState({buyPriceBnb:5e-8,buyTime:T0+5000})` → `buildFactorMap` 立刻 `tokenAgeAtMcap40Sec=5`（`initHigh=5e-8`，`5e-8×1e9=50≥40`）。
- 随后 `T0+10000` 20 BNB tick、`T0+61000` 40 BNB tick：仍恒 `5`（`pos.mcap40TokenAgeSec == null` 才写，写一次后不覆写）。
- `null → 61` 只在**入场市值 <40 BNB** 时成立：入场 `buyPriceBnb=1e-8`（10 BNB）→ `T0+10000` 20 BNB 为 `null` → `T0+61000` 40 BNB 为 `61` → 回落再涨仍 `61`。
- 对应 JS 测试 `_test_mega_cap_first_reach.cjs` A2（入场 1e-8 → 首达 60s+）A3（入场 45 BNB 当刻锁存 10）。

**正确期望**：§0.2 L36 拆成两行/两场景：
1. `入场即 50 BNB（buyPriceBnb=5e-8,buyTime=T0+5000,createdAtMs=T0）→ 5；后续 20 BNB tick 仍 5（写一次，不回退 null）`；
2. `未达 40 入场（如 buyPriceBnb=1e-8）：T0+10000 20 BNB → null；T0+61000 40 BNB → 61；回落再涨仍 61`。
§4.2 #20 最小例「首达 40 @T0+61000、created T0 → 61」须补「入场 <40 BNB（如 1e-8）」，避免与「入场即 50 BNB→5」混读。

---

### B2. 非法 / TypeError quirk 未按 Lead 裁定收口；null-bn slam 错标 jsOnly；无仓命中仍为 OPEN

**位置**：spec §5.7 L633–634、§7.25 L895、§9.4 L1030/L1034、§12 Q2 L1105 / Q4 L1107 / Q7 L1110；另 §4.3 #35 L398、§7.6 L876、§9.4 `entry-latches-001` L1027。

**Lead 裁定**：能确定性复刻的严格复刻或 Result 错误文案逐字一致；极端合成输入可标 jsOnly 但需说明。

**JS 实测反例与证据**：
1. **null-bn slam 是真实 tick 序列可达，不是「极端合成输入」**：
   `registerToken` → `setBuyState` 后，两笔 `block_number:null` 的 `processTick`（入场买 0.1 + 后续卖 0.9）→ `_slamRing=[{ts,bn:null,li:1,buy:true,bnb:0.1,...},{ts,bn:null,li:2,buy:false,bnb:0.9,...}]` → `getSlamNoCoverExit` 抛 `TypeError: Cannot read properties of null (reading 'sellBnb')`（实测，非仅 `_noteSlamEvent` 手调）。当前 spec 在 §9.4 L1030/L1034 与 §7.25 L895 将其列入 jsOnly；但夹具编解码已原生支持 `$jsThrow`（`scripts/rust-parity/core-fixture-codec.cjs:47,89,144`）且 harness 对声明 `expectId` 的抛错 op 自动编码（`fa-t4a-fixture-harness.cjs:238–253`），因此必须可对拍：Rust `get_slam_no_cover_exit` 返回 `Result<Option<SlamHit>, FaError>`（或等价）并在该形状返回**逐字** `{name:"TypeError", message:"Cannot read properties of null (reading 'sellBnb')"}`；fixture 用 `expectId` + `$jsThrow` 锁定，不得标 jsOnly。
2. **无仓命中应钉死为严格复刻**：实测无持仓但环内同 slam 序列返回同一 hit（§0.2 L40）；Lead 裁定「确定性严格复刻」→ §5.7/§12 Q2 应删除方案 b（无仓直接 null），改为规范行为，并保留在 `fa-t4f-early-slam-001` 的真值断言中。
3. **`markBuyFire(NaN)` 是 f64 可表示形状**：§5.3 L442 已写 `Math.max(NaN, current||0)=NaN` 传播；Lead 裁定下应严格复刻（Rust f64 支持 NaN；`$jsNumber:"NaN"` 可编码）或明确说明为何 jsOnly；当前 §7.25/Q4 直接列 jsOnly 而未给「极端合成」理由。建议严格复刻并加 fixture（或明确理由）。
4. **`markLastExitWeakZhuang` truthy 语义与 fixture 清单不自洽**：§4.3 #35 L398/§7.6 L876 要求 truthy（`'yes'→1`、`undefined→0`），§9.4 L1027 写「true/false/truthy/覆盖」；但 §9.3 L1002 `mark_last_exit_weak_zhuang(hit: bool)` 与 §7.25 将 `'yes'` 列 jsOnly。须二选一并全文统一：(a) 生产 typed API 取 `bool` → 改 §9.4/§4.3 示例，明确 truthy 非 bool 输入 `jsOnly` 及理由；或 (b) op/API 取 `JsValue` 按真值取 1/0。
5. **`setBuyState(null)` / `markEntryWeakZhuang('yes')` / `getEntryPremise(non-string)` / 字符串 `bn/li` 坐标**：typed Rust 不可表达，可标 jsOnly，但 §7.25/Q4 只笼统列一清单，须逐项给一句可接受理由（如「typed 参数不接受非数值/非布尔，生产路径恒合法」）；其中 `setBuyState(null)` 可像 null-bn 一样用 `expectId`+`$jsThrow` 锁 JS 真值（若 harness 允许传 null 给 op）。
6. **Q2/Q4/Q7 的「请 Lead 裁定」须改为已裁定结论**（本轮 Lead 已给规则）；同时 §12 Q7 的 `bn/li Number()` 强转：`Number("")=0`/`Number("123")=123` 为字符串输入 synthetic → 可 jsOnly（说明清楚），但 `_noteSlamEvent` 对 null/缺失的 Number 化是正常路径须保留。

**要求**：更新 §5.7/§7.25/§9.4/§12 Q2/Q4/Q7 与 §5.3/§9.3/§9.4 相应行；报告级结论：null-bn TypeError 与无仓 hit 走严格复刻/Result 逐字文案 + fixture 真值断言。

---

### B3. 时间域类型与 T4e 冲突（f64 vs i64），与 Lead「vt 接口补丁（回测虚拟时钟语义）」不一致

**位置**：spec §2.1 L182/L185（`vt: Option<f64>`）、§2.2 L191（`now_ms: i64`、`buy_time: Option<i64>`）、§3.3 L288–291（`buyTime: i64`、`buySignalAt: Option<i64>`）、§3.1 L264（`_bundleCountingSince` 未定类型）、§9.3 L967–985（`BuyState.buy_time: Option<i64>`、`EntryPremise.since_ms: i64`、`confirmed_at_ms: Option<i64>`、`SlamEvent.ts: i64`、`SlamHit.hit_ms: i64`）。

**对撞证据**：
- `M1-T4e-spec.md` L405（§3.4.5）明确要求：**`T4f 的 PositionState 需包含 buy_time: Option<f64>、buy_signal_at: Option<f64>、_pwRtWaveGroups: IndexMap<String,i64>、_pwRtWaveMax: i64`**；L147 表格同款。
- `M1-T4e-spec.md` L241（§13 Q3）：JS 回测 `fireTs` 可带亚秒，`pos.buyTime` 可为小数；`now`/`buyTime`/`_bundleCountingSince`/`vt` **用 f64 或显式明确夹具只喂整数；不得静默截断**；`_bundleCountingSince` 字段类型需从 T4a `Option<i64>` 改 `Option<f64>`。
- `M1-T4e-spec.md` L207：BacktestEngine 亚秒块时钟 `tick.vt` 可为小数（`nowTs=fireTs` 也可小数）。
- JS 引擎实证：`BacktestEngine.js:2127` `const tickNow = tick.vt ?? tickTs`；L2999 `const nowTs = fireTs`；L3736/L3739 `setBuyState(...,{buyTime: nowTs, buySignalAt: nowTs})`；即 `buyTime/buySignalAt` 取自虚拟时钟可非整数；`_pwRtWave` 的 `_evTs` 也读 `tick.vt`。
- T4f spec 全文用 `i64 now_ms` / `i64 buyTime`，且 §2.2 L196 `markEntryActivity as_of_ms: f64`、`markLastExitKind at_ms: Option<f64>`、`confirmEntryPremise at_ms: Option<f64>` 与 `setBuyState`/build 的 i64 不一致；`EntryPremise.since_ms`/`confirmed_at_ms`/`SlamEvent.ts`/`SlamHit.hit_ms` 用 i64 会对小数截断，破坏状态快照逐键一致与边界比较。

**要求**：在 T4f spec 明确并统一时间域（需与 T4a/T4e 对齐并由 Lead 签字）：
- 推荐：`buyTime`/`buySignalAt`/`buyExecutedAt`/`EntryPremise.sinceMs`/`confirmedAtMs`/`_lastExitAt`/`SlamEvent.ts`/`SlamHit.hitMs`/`_bundleCountingSince` 至少按 JS number 用 `f64`；`now_ms` 若沿用 T4a i64 则须显式证明/限定「回测虚拟时钟经取整/或所有 fixture 仅整数」，且不得对 `pos.buyTime` 静默截断（T4e L241 明确禁止）。
- 或若 Lead 裁定全链路 integer-ms 契约：T4f/T4e/T4a 同步修改签名，并在 §2.2/§12 写明「`vt` 仅用于相对 elapsed，不进入整数锚/或 `vt` 取整规则」，并把小数用例列 `jsOnly` 且说明；同时统一 `_pwRtWaveGroups/_pwRtWaveMax`（T4e i64 vs T4f f64）以免双类型实现。

---

### B4. `_positions` 局部种子与状态快照形状与 T4b/T4c/T4e/T4i 夹具不兼容

**位置**：spec §3.3 L280/L282–310（PositionState 全字段一次建全）、§9.1 L925（嵌套编码逐字段同构）、§9.2.4 L951、§9.2.6 L955。

**对撞证据**：
- T4b spec L158/L314/L1010/L1011/L1086/L1135：Rust `_positions: IndexMap<String, PositionSeed>`，`PositionSeed` 至少 `buy_time`；`patchTokenState` 的 `$jsMap` 值最小 **`{buyTime}`**；「**T4f 后续扩展字段不改编码形状**」；`fa-t4b-momentum-001` 状态覆盖含 `_positions/_lastPositionKey`。
- T4c spec L1185：`_positions` 最小 shape **`{buyTime, buySignalAt, buyPriceBnb}`**（无 `buyPriceUsd`）；「若 patch 后继续调 processTick，T4f priceAccepted positions 循环会读 `highestPriceSinceBuyBnb/highestHoldersSinceBuy/mcap40TokenAgeSec`（undefined 比较 false 不抛；Rust 最小 struct 须保证无 panic，或 fixture 避免 patch 后再跑 price 段）」。
- T4e spec L405/L1529/L1704：最小 pos **`{buyTime,buySignalAt,buyPriceBnb,_pwRtWaveGroups,_pwRtWaveMax}`**；T4e 独立 fixture 可 `patchTokenState` 种最小 pos。
- T4i spec L187/§14 Q2：T4i 持仓 fixture 依赖 T4f 提供可种 `_positions` 的最小状态/编码面；T4i 投影 445 键**含 T4f 全部键**，且持仓走完整构建路径。
- T4f spec §9.2.4 L951 写的最小字段含 `buyPriceUsd`（与 T4c 最小 shape 不符），且「其余字段缺失时 JS 读取为 undefined（可能 NaN）→ 仅用于 risePct5m/fallLegAfterEntry 等只读字段；T4f fixture 优先用公开 API，patch 时提供完整字段」——未解决 **Rust 强类型 `PositionState` 如何解码局部对象、如何编码 `_positions` 状态快照使其与 JS 仅含已种键的 pos 一致、以及 T4i/T4c 持仓 fixture 的完整投影里 JS 的 `undefined/NaN` 如何表示**。

**JS 实测（见 §0.2 末行）**：以 T4c 最小 shape `{buyTime,buySignalAt,buyPriceBnb}` 种 `_positions` 后 `buildFactorMap`：
- `highestPriceSinceLastBuy = NaN`（`undefined × 0`），`highestHolderCountSinceLastBuy = undefined`，`getHolderFactors` 中 `highestPriceSinceLastBuyBnb`/`highestHolderCountSinceLastBuy` 为 `undefined`；`getOpenPositions` 每项仍 31 键。
- `getTokenState({fields:['_positions']})` 编码的 pos 仅含 3 个键（`$jsMap` 值对象无其它键）。
若 Rust `PositionState` 为全必填字段：`patch_state_field` 解码最小对象需默认值，`encode_state_field` 必定输出全部字段 → **T4b/T4c/T4e/T4i 状态快照与 T4i 445 键投影必然 diff**；且若默认 `highestPriceSinceBuyBnb=0`，T4i 得到的 T4f 键为 0 而 JS 为 NaN/undefined。

**要求**：二选一并同步 T4b/T4c/T4e/T4i：
- (a) Rust 保留「局部种子」语义：`PositionState` 字段用 `Option`/存在标记或 `Value` 嵌套解码，编码仅输出 JS 已存在的键，`_positionFactors` 对缺失字段显式产出 JS 等价（`highestPriceSinceLastBuy=NaN` 需 `$jsNumber` 或 typecast；`highestHolderCountSinceLastBuy=undefined` 编码 `$jsUndefined`），且 processTick 价格循环遇缺失字段不 panic；或
- (b) 明确 T4b/T4c/T4e/T4i 的 `_positions` 最小 patch 在 T4f 集成后迁移为完整 PositionState（或改用 `setBuyState`），同步修订这四份 spec 的 fixture 与状态期望；并在 T4f §9.2.4 列出各切片的实际最小键集合（修正 `buyPriceUsd` 误差）。

---

### B5. 跨切片所有权/契约冲突未随 Lead 裁定闭合（reader/tracker、helper/同式、rtApproxEq、T4e spec 同步）

**位置**：spec §1.2 L117（`RT_WALLET_MATCH_REL_TOL`/`rtApproxEq` 写「T4e 共享」）、§1.3 L151、§1.4 L159–160、§5.10 L724、§9.3 L1015、§12 Q1 L1104；对撞：`M1-T4e-spec.md` L131/L145/L147/L161/L167/L405/L636、`M1-T4e-spec.md` §1.2（`RT_WALLET_MATCH_REL_TOL`/`rtAmountKey`/`rtApproxEq` 列为 T4e 常量/纯函数）、plan §6 T4e 范围（`_roundTripNoteTick`（`rtApproxEq`/`rtAmountKey`））。

**问题**：
1. **Lead 裁定 1（reader 归 T4f）未在 T4e spec 收口**：T4e L145/L161/L774 仍写 `_entrySmallSellBundleFactors`「T4f 实现或调用 T4e 共享 helper，Lead 签 / 默认 T4f 实现；Lead 可裁定共享」，且 T4e §1.2 L131 把该函数列入本片方法表；T4f L159 写「T4e spec 须删除对 reader 的实现声明」「T4e 未落地前」——T4e spec 已落盘（commit `b0ccbfe6`），须改为已裁定：reader 仅 T4f 实现；T4e 只维护三个写状态字段；T4e spec 删/改对应条并注明裁定。
2. **Lead 裁定 2（T4e 调 T4f helper/同式，不得双份字段）表述不一致**：T4f L160 写「T4e 必须调用本片提供的 `note_post_fill_rt_wave(...)`」，而 T4f L724 写「必须调用本片 helper 或在 `_roundTripNoteTick` 同位置逐字实现上述逻辑」；T4e L147/L167/L636 写「T4e `_roundTripNoteTick` 写 pos 字段，T4e 需实现同一函数」，未提 T4f helper。按 Lead 裁定允许 helper/同式，但须在 T4f/T4e 选同一契约（建议：T4e 所有，T4f 只提供字段契约与 `note_post_fill_rt_wave` 为可选 helper；或双方明确由 T4f 导出 helper 且 T4e 必调），并删除「必须调用」与「同位置逐字实现」的互斥表述。
3. **`rtApproxEq` 归属冲突未列 §1.4**：plan §6 T4e 列出 `rtApproxEq`/`rtAmountKey`，T4e spec §1.2/§6.2 将其列为 T4e 纯函数；T4f spec §1.2 L117 把 `rtApproxEq`（`RT_WALLET_MATCH_REL_TOL`）列为本片实现「T4e 共享」，但 §1.4 未签归属。须明确唯一 owner（建议 richer-core 或 T4e；T4f 的 `_fbExitAt` 直接调用同一实现），避免两份 `rtApproxEq` 或边界实现漂移（`a>0 && b>0 && |a-b| <= max*1e-9`）。
4. **字段类型/字段名对齐**：T4e L405 要求 PositionState `buy_time/buy_signal_at: Option<f64>` 与 `_pwRtWaveGroups: IndexMap<String,i64>`/`_pwRtWaveMax: i64`；T4f §3.3/§9.3 为 i64/f64（见 B3）；T4f §1.3/§3.1 未引 T4e 的 `_entrySmallSellBundlePruneAt`（T4f 不读，可以不加，但 §9.2.2 状态白名单若供 T4e 集成需注明）。
5. **T4f §12 Q1/Q2/Q4/Q7 仍写「请 Lead 裁定/需 Lead 签字」**：四个先行裁定已给出，应将裁定结论写入正文（至少 Q1 归属、Q2 quirk 规则、Q4 jsOnly 边界、Q7 typed 坐标），并同步修订 plan/T4e spec/ledger 的对应文字（Q1/Q8）。

---

### B6. §9.2.6 `_nbCumBnb` 插入槽位与 JS 实际序不符（Step 9 vs Step 11/12）

**位置**：spec §6.1 L834、§9.2.6 L958。

**JS 实际序（源码 L2491–2585）**：
1. Step 9 `_nbCumBnb`（L2491–2497）
2. Step 10 `_noteSameBlockEqBnbPair`（T4e，L2500）
3. Step 11 `_blockGapRing`/`_lastTickGapBlocks`/`_blockGapLast`（T4b，L2505–2515）
4. Step 12 `implied/funds/offers`（L2585 附近）
→ 然后 wallet 聚合（L2715）、价格段（L2736）。

**Rust 现状**：spec 基线 `660c3b4e` 的 `process_tick.rs` L136 确实在局部量后直接 Step 12；但当前工作树并行 T4b 已把 Step 11 放在 L137（`gaps::block_gap_ring_update`）先于 Step 12 L140。spec §9.2.6 L958 的指令「当前 Rust 在局部量后直接 Step 12，需在 Step 12 前加 Step 9」若按字面执行（插在 Step 11 与 Step 12 之间）将违背 T4a spec「槽位不得改顺序」与 JS 精确序（虽 `_nbCumBnb` 当前无数据依赖于 gap ring，但验收清单 §11 #6 要求逐槽核对）。

**正确期望**：明确写「T4f Step 9 `_nbCumBnb` 插在 Rust `process_tick` 局部量（`is_buy/bnb_amount/price_bnb/token_amount/block_number`）之后、T4e Step 10 与 T4b Step 11 之前（JS L2491–2497；若 T4b 已落 Step 11 则必须在 Step 11 之前/等价于在 Step 10 槽位之前）」；同时更新 §9.2.6 L955 的 `encode.rs` 函数名与 L959 的断言建议（见 B7/§3）。

---

### B7. Rust 现状/函数名/键数预期事实错误（会误导实现与验收断言）

**位置**：spec §1.4 L158（`richer-core::burst_cooldown_exit`）、§8 L911（`sell_cap_lines`）、§9.2.6 L955（`state_snapshot`）、§12 Q6 L1109（「T4a Rust `get_factor_keys` 目前硬编码 61」）、§13 L1122（`richer-core/src/{burst_cooldown_exit.rs,sell_cap_lines.rs,entry_small_sell_bundle.rs}`）、§9.2.6 L958–959。

**实测事实**：
1. `richer-core/src/lib.rs` 无 `burst_cooldown_exit`/`sell_cap_lines`/`entry_small_sell_bundle` 模块；实际实现为：
   - `richer_core::fa_pure_monitors`：`BurstArm`（L355，`own_wallets: Option<HashSet<String>>`）、`locate_burst_crew`（L541）、`build_burst_cooldown_view`（L631）、`BurstCooldownView`（L362）、`BurstCooldownConfig`（见 fa-pure-monitors.md L264）；
   - `richer_core::fa_shared_constants`：`SELL_CAP_LINES`（L199–212，`mega_cap_bnb: 40.0`）、`ENTRY_SMALL_SELL_BUNDLE`（L312）、`ENTRY_SMALL_SELL_BUNDLE_LOOSE05`（L333）。
   spec 须把模块路径改正（`fa_pure_monitors`/`fa_shared_constants`）。
2. `encode.rs` 实际导出：`DEFAULT_STATE_FIELDS`（L14）、`EXTRA_STATE_FIELDS`（L90）、`is_allowed_state_field`（L97）、`encode_state_field`（L191）、`patch_state_field`（L451）；lifecycle.rs 有 `snapshot_state_encoded`（L546）/`patch_state_encoded`（L573）——**不存在 `state_snapshot` 函数**（T4b QA R2 已纠正过同类错误）。§9.2.6 L955 须改名为实际函数/常量。
3. `get_factor_keys` **不是硬编码 61**：`lifecycle.rs:395–417` 用 `TokenState::new("__FACTOR_KEY_PROBE__")` 调 `build_factor_map_inner` 再 `merge_gradual_keys`；目前返回 61 是因为只实现了 38 literal+23 gradual。硬编码 61 的在 **T4a fixture harness**（`scripts/rust-parity/fa-t4a-fixture-harness.cjs:444–460`，`expectedSorted.length !== 61`）。Q6 须改事实，并明确 T4f 独立验收期望为 T4a+T4f∪GRADUAL=97（若 T4b 已落则按实际并集参数化），harness 参数化是必须项。
4. §9.2.6 L956/L957 提到 `_bc_present` 三态处理，但全文无此字段定义；应明确 `_bcRing: Option<Vec<BcRingEntry>>`（None=undefined，Some(vec)=array）与 `_bcArm` 的 `Option<Option<BurstArm>>`/JsOpt（None=undefined，Some(None)=null，Some(Some(v))=object），且 FA 侧 `ownWallets` 保序（§9.1 要求 `$jsSet` 插入序，`richer_core::BurstArm` 的 `HashSet` 丢序 → FA 状态可用 `IndexSet`/`Vec` 存、调用 core 时转换）。
5. §9.2.6 L959 建议子集 helper「断言 positions.is_empty()」：JS `_buildSubsetFactorMap` 本体无此断言（只由公共入口 `positions.size===0` 保证；直接调 helper 时非空 pos 也仅返回子集键、不 panic）。建议改为「公共入口已保证前置；helper 本身不 panic，保持 JS 行为」，避免与 T4i 直接 helper 测试不一致。
6. §11 item 5 L1093 命令 `cargo test -p richer-fa --workspace` 与 T4a/T4b/T4c 的 `cargo test -p richer-fa` 不一致（`-p` 与 `--workspace` 组合语义冲突/至少不统一）；按 T4a/T4b/T4c 统一为 `cargo test --manifest-path rust/Cargo.toml -p richer-fa`（或 `--workspace`，但固定一种）。

---

## 3. 非阻断勘误与细节建议

### 3.1 §0.2 L39 slam A3 输入缺 slam 块时间戳
结果 `delayMs=2000,hitMs=T0+7000` 仅在 slam 块 ts=`T0+5000` 时成立；建议把 `slam block111 sell 0.9 @8e-9@T0+5000` 与 li 写入探针表（当前已可由 delayMs 反推，不影响结果，但复现不便）。

### 3.2 测试锚描述细节
- §1.4 L168 说 `_test_mm_strong_shape_lost.cjs`「仅以字面量因子表评估卖腿条件（不涉 T4f 实现）」：该测试另有 B/C 段测 T4g `_noteMmShapeStrictState`/`_mmShapeStrictSecAt` 与 FA 因子发射（§10 L1081 描述更准确）；建议 L168 改成「不涉 T4f 实现（仅字面量因子表 + T4g mm 状态机）」。
- §4.3 #33 L396「（基线 4 红见 §9）」应为「见 §10」。
- §10 L1076 `_test_mcap_bnb_domain` F3 原因：源码匹配 `pos.highestPriceSinceBuyBnb * state.totalSupply` 实为 **3 行**：L2759（T4f `mcap40TokenAgeSec` 写入条件 `>= _MEGA_CAP_MCAP_BNB`）、L9144（`peakMarketCapSinceLastBuy`）、L9167（`mcapPeakBnb`）。spec 写「因新增 mcapPeakBnb 等同式共 3 处」漏了 L2759（属 T4f 范围）；建议改写为「L2759 mcap40 条件 + L9144/L9167 两乘式」。
- §1.4 L168 说 `_test_graduation_sell_and_anchor.cjs`「不调用任何 T4f FA 方法/键」：该测试 stub 字面量出现 `profitPercent`/`holdDuration`（仅作引擎卖腿输入，不调用 FA T4f 实现）；建议措辞「不调用 T4f FA 方法、不以 FA 产出 T4f 因子」。

### 3.3 行号/小边界精确化
- §1.4 L161「`_firstBlockBuyerBnb` 3695–3699」：实际语句 3696–3699（3695 为注释）；§1.2 同款可写 3696–3699。`_walletEvents` 实际 push 3766–3772（3763 注释）、`_bcRing` 3777–3781（3774 注释）——如追求精确可调。
- §2.1 L185 写 `FaTick` 用 `serde(default)`：现有 Rust `FaTick` 是手写 `from_json`（types.rs:122–175，无 serde derive）；应写「`FaTick::from_json` 解析 `vt`（数值且有限→Some，否则 None）；serde/fixture schema 可缺省」。
- §2.2 L195 / §5.10 L745：`getPostFillRtWaveStats` 的 `nowMs` 非 `number`（包括字符串）JS 也返回 null（`typeof nowMs !== 'number'`），§2.2/§5.10 只写 null/非有限 number；typed 层无字符串；如需 fixture 字符串 `jsOnly` 说明即可。
- §4.2 #19 L377：公式用 `pos.highestPriceSinceBuyAt != null`（0 可通过！）而 `pos.buyTime` truthy；若 `highestPriceSinceBuyAt=0`（仅 patch 种子可达）结果为 `0` 而非 null；正常 setBuyState 不产生 0（`|| buyTime || Date.now()`）；可在边界注明。
- §5.1 step 2/8 `buySignalAt` 与 Rust `BuyState`：`buy_time: Option<i64>` 传 `Some(0)` 时 `pos.buyTime` 取 `now_ms`，但 `pos.buySignalAt` 须取原始 `buyState.buyTime` 的 `0`（§7.8 已注）；建议在 §3.3 `buySignalAt` 行与 §9.3 `BuyState` 注释再点一次，并在 fixture `position-001` 加 `buyTime=0` 用例验证。
- §5.1 `BuyState` 的 `buyPriceBnb`：JS `buyState.buyPriceBnb || 0`，harness op 中 `buyState` 可缺省该字段；Rust struct 若为必填 `f64`，op 解码须缺省 0（or `Option<f64>` 内部 `unwrap_or(0)`）；建议 §9.2.3 写明。
- §5.13 `getBurstCooldownView` cfg：§9.2.3 op 允许 `cfg?`，但 §5.13 只写 `cfg || BURST_COOLDOWN_DEFAULTS`（整对象兜底，内部 `check1Sec/check2Sec` 用 `||` 逐键兜底）；若 fixture 传部分对象 `{}`/`{check1Sec:0}`，Rust typed `BurstCooldownConfig` 的 fixture 解码需按 `||` 补默认（可复用 richer-core `build_burst_cooldown_view_value` 的语义），建议在 §9.2.3/§5.13 注明「FA typed API 接收完整 config；fixture op 的 cfg 按 richer-core Value 归一规则解码」。
- §9.2.2 状态白名单未列 `_entrySmallSellBundlePruneAt`（T4e 写、初值 0，T4f 读者不读）；若 T4e 夹具复用同一 harness 的 `getTokenState` 快照/状态断言需加入；建议在 §9.2.2 标注「T4f 不需要；T4e 集成时追加」。
- §9.2.4 T4c 最小 shape 写含 `buyPriceUsd`（T4c L1185 实际 `{buyTime,buySignalAt,buyPriceBnb}` 无 `buyPriceUsd`）——随 B4 一并修正。
- §12 Q5 替代方案「fixture 状态快照对 ownWallets 仅单元素/排序约定」与 §9.1「`ownWallets` 为 `$jsSet`（插入序）」冲突；按 §9.1 保序落盘，删除替代方案，仅保留「FA 状态用保序 IndexSet/Vec，调 core 时转换」。
- §1.4 L158 将 pure functions 归 `richer-core::burst_cooldown_exit` 改名 `richer_core::fa_pure_monitors`；§8 L911 `rich-core sell_cap_lines` 改 `fa_shared_constants::SELL_CAP_LINES`；§13 L1122 路径改 `richer-core/src/{fa_pure_monitors.rs,fa_shared_constants.rs}`。
- §5.13 L819 `locateBurstCrew` 平手破除描述「n 大→窗内买 BNB 大→endMs 晚→先遇到保留」与源码一致（`buyBnb` 严格 `>`、`endMs` 严格 `>`）。

### 3.4 preFilter/持仓豁免（T4f 验收项）
§10 列 `_test_fa_prefilter` B3/B3b、`_test_live_prefilter_parity` B5/C3、`_test_backtest_tick_build_skip` A3/A9 依赖 `setBuyState`/`clearBuyState` 使 `_positions.size` 非 0/归 0；spec §11 已列为 T4f 验收但 §9.4 必含 fixture 未单列 `fa-t4f-prefilter-pos-001`（T4a spec L1069 明确把该 fixture 归 T4f）。建议把 T4a L1069 的 `fa-t4f-prefilter-pos-001` 加入 §9.4（持仓出窗不跳过、清仓恢复跳过、preFilterSkipped 计数）。

---

## 4. Fixture / harness 独立对拍能力评估

**可实施部分**：
- 现有 `fa-t4a-fixture-harness.cjs` 具备 `Date.now` 固定、`registerToken/processTick/applyWalletTick/buildFactorMap/buildTriggerFactorMap/getTokenState/patchTokenState/getFactorKeys`、codec `$jsNumber/$jsUndefined/$jsSet/$jsMap/$jsThrow`、`expectId` 抛错自动编码；§9.2.1–§9.2.3 的 slice 参数化、状态字段扩展、T4f op 清单设计可执行（T4b spec 已给出同款参数化方案）。
- §9.4 必含 fixture 场景覆盖度足够：default/position/firebackfill/premise/entry-latches/hardexit-fb/hardexit-postfill/early-slam/esb/burst/defer-order/errors/random。新增 T4f 独立场景（esb 三字段 patch、rtWave pos patch、slam ring 边界）均有可种路径。

**必须补齐/修改的 harness 与 fixture 清单**：
1. **B1**：§0.2 L36 改为两场景；`fa-t4f-firebackfill-001`/§4.2 #20 补「入场 <40→首达 61」与「入场 ≥40 立即锁存且不回退」两个断言（`_test_mega_cap_first_reach` A2/A3 对拍）。
2. **B2**：`fa-t4f-early-slam-001`/`errors-001` 将 null-bn TypeError 从 jsOnly 改为 `expectId` + `$jsThrow`（Rust 返回 Result/等价错误，名称/message 逐字）；无仓 hit 断言为真值；`markBuyFire(NaN)` 按严格复刻或显式说明；`markLastExitWeakZhuang` truthy 用例与 §9.3 签名统一。
3. **B3**：所有 fixture 时间锚类型按最终裁定；若采用 f64，须在 fixture 中加小数 `vt`/`buyTime`/`now` 用例（如 `buyTime=T0+1000.5`, `vt=T0+3000.5`, `signal/rtWave elapsed` 边界），并对拍状态快照的数值（不得截断）。
4. **B4**：harness `patchTokenState` 对 `_positions` 需能区分「完整 PositionState」与「最小种子」；Rust `encode_state_field('_positions')` 必须按最终方案输出与 JS 同形的 `$jsMap` 嵌套（含 `_fbExitWatch` `$jsSet` 插入序、`_pwRtWaveGroups` `$jsMap` 插入序）；若走迁移方案，须列明 T4b/T4c/T4e/T4i 哪些 fixture/状态断言需同步改并重录。T4f 自身 fixture 优先用 `setBuyState`（已写）；T4e esb fixture 用三字段 patch；T4b/T4c/T4i 须在 B4 决策后定。
5. **B5/B6**：更新 §9.2.6 的 Rust 文件/函数名、Step 9 插入槽位（Step 10/11 之前）、`_bcRing/_bcArm` 类型；更新 harness `T4A_KEYS`/`projectFactors`/`getFactorKeys` 参数化（去掉 L454 硬断言 61，按 slice 期望 61/97/143/…，记录 JS 490/sha）；T4f 独立 fixture 的 `getFactorKeys` 期望按实现进度可配置（Q6）。
6. **§9.2.2 状态白名单**：§9.2.2 已覆盖 T4f 全部读写字段（核对 JS `_createEmptyState` 均存在或为惰性 undefined；`_positions` 等 Map 初值/类型需 Rust 对照）；建议补 `_entrySmallSellBundlePruneAt` 注明 T4e 集成用；`getTokenState` 默认白名单需按 slice 参数化，避免 T4a 回归。
7. **fixture 数量与体积**：§9.4 的 12 组 + random 足够；长历史 `fa-large-t4f-001` 按 `fixture-index.json` 登记、不入 git；所有小 fixture 纯 JS 录制（禁手写期望；不依赖 `git show`）。

---

## 5. 未决风险与待 Lead 签字/确认项

1. **Lead 先行裁定落文本**：本报告按任务给出的 4 条裁定验收；T4f spec §1.4/§12 Q1/Q2/Q4/Q7 与 T4e spec L145/L161（reader 归属）、L147/L167/§6.2（roundTrip helper/同式）、L405（PositionState 类型）须同步改写/签字；T4e spec 与 T4f spec 的 helper 归属与时间类型需在同一轮定稿。
2. **Q3（时钟 API）**：`getOpenPositions(token, now_ms)` 显式注入 vs JS `Date.now()`；`getSlamNoCoverExit(token, _now_ms)` 保留未用参数——spec 已给建议，待 Lead 签（影响 §9.3 签名与 fixture op）。
3. **Q5（`_bcArm` 三态 + ownWallets 保序）**：按 §9.1 保序实现（`Option<Option<BurstArm>>` + 保序 ownWallets）；richer-core `BurstArm.own_wallets: Option<HashSet<String>>` 丢序，FA 状态须自存保序并转换；请 Lead 确认（替代方案「仅单元素/排序」建议删除）。
4. **Q6（getFactorKeys 期望键数/projection）**：按实现切片并集参数化（T4a+T4f=97；含 T4b 则 143+…；T4i 490）；修正「Rust 硬编码 61」事实；harness 硬编码 61（L454）必须去硬编码。
5. **Q8（测试锚清单修订）**：plan §6 / ledger / test-matrix 是否同步接受 T4f §1.4 #11/§10 修订（排除 3 个非 T4f 锚、补入 8 个漏列锚）——待 Lead 确认。
6. **并行工作树**：审阅期间 HEAD 前进且 `rust/crates/richer-fa/**`、`scripts/rust-parity/fa-t4b-fixture-harness.cjs` 有并行 T4b 未提交改动；T4f 施工前应按红线 15 固定目标提交并在树内打印版本；本报告 JS 实测均基于基线 `093732b3` 的未变 FA 文件（sha 校验一致）。
7. **跨切片 fixture 回归**：B4 若选保留局部种子，Rust 需在强类型 `PositionState` 上支持「键存在性」语义（编码省略未种字段 / `_positionFactors` 的 undefined/NaN 等价），实现复杂度与逐键快照对拍风险高；建议优先评估「迁移 T4b/T4c/T4e/T4i 的 `_positions` 最小 patch 为完整 PositionState 或改用 `setBuyState`」是否可行并由 Lead 裁定。

---

## 6. 结论与放行条件

**`M1-T4f-spec.md`：NEEDS-FIX。**

36 键清单/sha/矩阵、§4 逐键公式、§5 各 API 精确语义、§6 写点序（除 B6 的 Step 9 位置表述）、§8 常量、§0.2 其余数值例、§10 全部测试锚与基线红均已独立复测通过，可作为实现基础。以下 **7 项 blocking** 必须在 rust-dev 开工与 fixture 录制**前**修正并由 Lead 签字：

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | §0.2 L36 mcap40 探针链自相矛盾（入场 50 BNB 已锁存 5，不可能再变 null）；拆为「入场≥40 立即锁存且不回退」与「入场<40 → null → 首达 40 → 61」两场景，并澄清 §4.2 #20 最小例 | spec L36、L378 |
| B2 | 非法/TypeError quirk 未按 Lead 裁定收口：null-bn slam TypeError 真实可达却标 jsOnly（应 `Result` 逐字错误 + `$jsThrow` fixture）；无仓 hit 钉为严格复刻；markBuyFire(NaN) 严格复刻或说明；markLastExitWeakZhuang truthy 与 typed API/fixture 统一；`setBuyState(null)` 等 jsOnly 逐项说明 | spec L574、L633–634、L895、L1030、L1034、L1105、L1107、L1110、L398、L1027 |
| B3 | 时间域类型与 T4e 冲突：T4e 要求 `buy_time/buy_signal_at: Option<f64>`、`_bundleCountingSince: Option<f64>`、i64/f64 计数类型并禁止截断；T4f 全 i64 且新增 f64 `vt`。须统一为 f64 或明确 integer-ms 契约并同步 T4a/T4e/§3.3/§9.3 | spec L182、L185、L191、L264、L288–291、L967–985；T4e L207/L241/L405；BacktestEngine L2127/L2999/L3736/L3739 |
| B4 | `_positions` 局部种子（T4b `{buyTime}`、T4c `{buyTime,buySignalAt,buyPriceBnb}`、T4e 四项、T4i 最小种子）与全字段 `PositionState` 编码/快照不兼容（JS 最小种子产 NaN/undefined 且仅编码已种键）。须选保留存在性语义或迁移四切片 fixture，并修正 §9.2.4 最小键集合 | spec L280、L282–310、L925、L951、L955；T4b L158/L314/L1010–1011/L1135；T4c L1185；T4e L405/L1529/L1704；T4i L187 |
| B5 | 跨切片所有权/契约未随 Lead 裁定闭合：reader/tracker 裁定未同步 T4e spec；`_roundTripNoteTick` helper/同式表述互斥；`rtApproxEq` 归属冲突未签；T4f §12 Q1/Q2/Q4/Q7 仍为待裁文本 | spec L117、L151、L159–160、L724、L1104；T4e L131/L145/L147/L161/L167/L636 |
| B6 | §9.2.6 `_nbCumBnb` Step 9 插入槽位：JS 序 2491→2500→2505→2585；当前工作树 T4b 已把 Step 11 放在 Step 12 前，须明确插在 Step 10/11 之前（局部量后），并修正「直接 Step 12」表述 | spec L834、L958 |
| B7 | Rust 现状/函数名/键数事实错误：模块应为 `fa_pure_monitors`/`fa_shared_constants`；encode 函数为 `encode_state_field`/`patch_state_field`/`is_allowed_state_field`（无 `state_snapshot`）；`get_factor_keys` 非硬编码 61（硬编码在 T4a harness L454）；`_bc_present` 未定义；subsets 断言建议；cargo 命令统一 | spec L158、L911、L955–959、L1093、L1109、L1122 |

> 修正上述项后建议做一次针对性轻量复审（重点复核 B2 的 quirk/fixture 清单、B3 的时间类型裁定、B4 的局部种子/迁移方案、B5 的 T4e 同步签字、B6 槽位文本即可；§4/§5 公式主体无需重审）。跨切片依赖提醒：`richer-core` 叶子 QA 此前 T4b 报告标注 FAIL（jsnum B1/B2 等）；T4f 的 `toFixed(2)/parse_float` 路径依赖该项闭合状态，验收前须由 Lead 确认。

---

## 8. r2 复验（2026-12-24，commit `3c3dd27d`）

- 复验对象：`docs/rust-migration/specs/richer-fa/M1-T4f-spec.md`（1222 行，SHA-256 `fe59e71f8d915ad6f52bc3664cb0f89b0ae09b7b5223ded2add43f4781c65f81`，与协调消息一致；36 键 sha `212e9eda…eb87e7` 未变）
- 同步对象（工作区查看）：`M1-T4e-spec.md` 工作树有并行会话未提交更新（已写入 Lead 裁定：reader 仅 T4f / `_roundTripNoteTick` helper 或同式 / `TimeMs=f64` / `roundtrip.rs`）；`M1-T4f-spec.md` 自身只改文档。复验时 HEAD 已前进至 `a713760c`（并行 M2/T4g 文档提交），T4f spec 文件未再变动。
- 方法：读取 r2 全文与关键差异；对照基线 JS 源码（sha 未变）与新增/修改段逐条探针复测；检查 T4e/T4c/T4b/T4i 对撞文本；只追加本报告，不改 spec/代码，不 commit。

### 8.1 r2 独立探针记录（Node v23.4.0，零 DB）

| 探针 | 实测结果 | 对照 r2 |
|---|---|---|
| mcap40 场景 A（入场 `5e-8,buyTime=T0+5000,created=T0`；随后 T0+10000 2e-8 / T0+61000 4e-8） | `[5, 5, 5]`（入场当刻锁存，不回退 null） | §0.2 L36 / §4.2 #20 一致（B1 修复正确） |
| mcap40 场景 B（入场 `1e-8,buyTime=T0+1000,created=T0`；T0+10000 2e-8 / T0+61000 4e-8 / 回落 1e-8 / 再涨 5e-8） | `[null, null, 61, 61, 61]` | §0.2 L36 一致 |
| `markBuyFire('tok', NaN)`（current 1e-8 / current 0） | `peakAnyBnb=1e-8` / `0`；`peakAnyAt=null,peakRelBnb=0`（`NaN \|\| 0 = 0`） | §5.3 L501 / §1.4 #17 一致 |
| `markBuyFire('tok', Infinity)` | `peakAnyBnb === Infinity`（编码 `$jsNumber:"Infinity"`，codec L33 支持） | §5.3 / §7.25 一致 |
| `setBuyState(tok,null)` / `setBuyState(tok,undefined)`（已注册 state） | `TypeError: Cannot read properties of null (reading 'buyPriceBnb')` / `...properties of undefined (reading 'buyPriceBnb')` | §5.1 L468 / §2.2 L203 一致 |
| `setBuyState('unknown', null)`（无 state） | **不抛**（无 state 先 return；见 §8.4 R5 措辞） | §5.1 L468 首句「无 → return」与后文冲突 |
| 部分键种子 T4b `{buyTime:T0+1200}` build `T0+62000` | top-level `buyPrice=undefined,buyPriceBnb=undefined,buySignalAt/buyExecutedAt=T0+1200,holdDuration=realHoldDuration=60.8,highestPriceSinceLastBuy=NaN,highestHolderCountSinceLastBuy=undefined`，其余如 §0.2 L48；`getHolderFactors` 30 键中上述 5 键为 `undefined`/`NaN`；`getOpenPositions` 31 键；pos keys=`buyTime`（1 键） | §0.2 L48 / §3.3.1 L352–373 一致 |
| 部分键种子 T4c `{buyTime,buySignalAt,buyPriceBnb}` 与 T4e 5 键 | top-level 除 `buyPrice/buyPriceBnb=1e-8` 外同 T4b 行；T4c/T4e pos keys 分别 3/5 键；`getHolderFactors` 未定义键 3 个（`highestPriceSinceLastBuyBnb`,`highestHolderCountSinceLastBuy` + NaN `highestPriceSinceLastBuy`） | §0.2 L48 / §3.3.1 L372–373 一致 |
| 部分 T4c 种子后 price tick 2e-8@T0+2200 + build `T0+62000` | `profitPercent=100, peakProfitPct=0`（`p > undefined` false），`highestPriceSinceLastBuy=NaN, drawdown=null, highestHolderCount=undefined, tokenAgeAtMcap40Sec=null`；pos 仍 3 键 | §0.2 L49 / §3.3.1 L368 一致 |
| 显式 Null 槽种子（`buySignalAt:null,buyPriceUsd:null,highestPriceSinceBuyBnb:null,highestPriceSinceBuyAt:null,peakProfitPct:null,highestHoldersSinceBuy:null,mcap40TokenAgeSec:null,_nbAnchorMs:null,_pwPairCountAtFill:null,_fbExitAt:null,_pwRtWaveMax:null`） | `buyPrice=1e-8, buySignalAt=T0+1200(回落 buyTime), buyExecutedPriceBnb=null, highestPriceSinceLastBuy=0(null*0), highestHolderCount=null, entryMarketCap=null, peakProfitPct=0`；`getFirstBlockBuyerExit/getPostFillBuyStats/getPostFillWashStats=null`；`getPostFillRtWaveStats={anchorMs:T0+1200,rtWaveMax:0}` | §3.3.1 L352–371/375 主体一致 |
| 显式 `highestPriceSinceBuyBnb:null` 种子 + price tick 5e-8（50 BNB）@T0+2200 | **`highestPriceSinceBuyBnb=5e-8, highestPriceSinceBuyAt=T0+2200, mcap40TokenAgeSec=2.2`**，pos 新增 `highestPriceSinceBuyAt/mcap40TokenAgeSec` 键 | **§3.3.1 L374 写「Null → 0 >=40 false（不写）」错误（见 R1）** |
| 显式 `peakProfitPct:null` 种子 + build（`_relPriceBnb=2e-8`） | `peakProfitPct=100`（`p > null` 即 `p>0` 写入 Value(100)） | §3.3.1 L368 一致 |
| 显式 `clearFirstBlockBuyerExit` 于缺 `_fbExitAt/_fbExitWallet` 的 pos | JS 赋值后 pos 新增 **两个** present null 键：`_fbExitAt:null, _fbExitWallet:null` | §3.3.1 L375 只写 `_fbExitAt`（见 §8.4 R6） |
| `getFirstBlockBuyerExit`（`_fbExitAt` 已设、`_fbExitWallet` 缺失） | 返回对象 own 键 `atMs, wallet`，`wallet=undefined`（编码 `$jsUndefined`） | §3.3.1 L375 一致 |
| JS 行号：`_nbCumBnb` / `_noteSameBlockEqBnbPair` / `_blockGapRing` / implied+funds+offers | L2491–L2497 / L2500 / L2505–L2515 / **L2517–L2522**（`lastImpliedBnbUsd` L2519、funds L2521、offers L2522） | §1.2/§6.1 一致；**§9.2.6 L1030 与 §11 #6 L1178 写 Step 12 L2585 错误（见 R3）** |
| Rust 事实（复核） | `richer_core::fa_pure_monitors` / `fa_shared_constants`；`encode_state_field`/`patch_state_field`/`is_allowed_state_field`；`lifecycle.rs::get_factor_keys` 非硬编码；harness L454 硬编码 61；`FaError::name()` 当前恒 `&'static str`（新增 `JsTypeError` 可返回 `"TypeError"`） | B7 修复一致 |

JS 单测锚在 r2 未涉及行为变化（仅文档改动），r1 已重放的 25+ 个文件结果仍有效（FA 文件 sha 未变 `46a010ca…`）。

### 8.2 B1–B7 闭合状态

| 项 | 状态 | 说明 |
|---|---|---|
| B1 mcap40 探针错误 | **闭合** | §0.2 L36 拆为场景 A/B；§4.2 #20 同步；两场景探针精确复现 `[5,5,5]` 与 `[null,null,61,61,61]` |
| B2 quirk / TypeError / jsOnly 裁定 | **闭合** | null-bn slam 走 `Result<Option<SlamHit>, FaError>` + `FaError::JsTypeError` 逐字文案 + `$jsThrow`（非 jsOnly）；无仓 hit 钉死严格复刻；`markBuyFire(NaN/Inf)` 语义修正为 `\|\| 0` 实义并纳入 fixture；`setBuyState(null/undefined)` `$jsThrow` 文案实测一致；jsOnly 仅保留 typed 不可表达的合成输入并逐项写明理由。文案/可达性经探针与 codec L32–47、harness L238–253 核对可实施 |
| B3 TimeMs=f64 全篇一致 | **部分闭合（残留 R2）** | §2.2/§3.3/§3.3.1/§9.3/§12 主表已统一 `TimeMs=f64`，`_pwRtWave*` 计数 i64 与 T4e 一致；T4e 工作树 spec 已同步 TimeMs。仍残留：L854「`now` 显式传整数 ms」；L196/§9.1 L993 将 `FaTick.timestamp` 固定为 T4a i64、并仅条件性放宽 T4a build now，而 T4e（Lead 裁定）明确要求 `timestamp: Option<TimeMs>`、`now: TimeMs` 且禁止整数回退 |
| B4 JsField 四态与 partial seed | **主体闭合（残留 R1、R6 细节）** | §3.3.1 四态/编码/30 键语义覆盖完整，§0.2 L48/L49 与 T4b/T4c/T4e 种子探针逐值一致；T4i 建议 setBuyState 避免 partial NaN/undefined；`fa-t4f-partial-seed-001` 覆盖缺键 vs null 区分。但 L374 mcap40 Null 分支语义与 JS 实测不符；L375 clearFirstBlock 未列 `_fbExitWallet=null` 同时新增；L374「缺失字段不会被写入/新增键」需限定 Missing/Undefined（显式 Null 会新增伴随键） |
| B5 跨切片所有权 | **T4f 侧闭合** | T4f §1.2/§1.3/§1.4 #2/#3/#14/§5.10/§9.3：reader 仅 T4f、`_roundTripNoteTick` helper/同式单字段源、`rtApproxEq` owner=T4e `richer-fa::roundtrip`（与 T4e 工作树 `roundtrip.rs` 一致）、时间类型与 T4e 一致。T4e spec 同步改动目前在**工作树未提交**（`git status` M），须提交/签收；Q8 的 plan/ledger/test-matrix 同步仍待办 |
| B6 `_nbCumBnb` 精确槽位 | **主体闭合（残留 R3 行号）** | §9.2.6 L1030 明确「局部量后、T4e Step 10 与 T4b Step 11 之前」，与 JS L2491→L2500→L2505→L2517 序一致，且指出并行 T4b Step 11 需插其前；§11 #6 同步。仅 Step 12 行号 L2585 错（实际 L2517–L2522） |
| B7 Rust 事实 | **闭合（残留 §8.4 R7 小项）** | 模块名 `fa_pure_monitors`/`fa_shared_constants`、encode API 实际名（无 `state_snapshot`）、`get_factor_keys` 非硬编码（harness L444–460 硬编码 61 须参数化）、cargo 命令统一、F3 基线红三行原因（L2759/L9144/L9167）、`_bcArm`/`_bcRing` 强类型、subset 不加 assert、`_test_mm_strong_shape_lost` 描述、Q6 期望 97/179 均已修正；§13 L1214 仍多列未使用 `aggregator-routers.js`（非阻断） |

### 8.3 对 r2 新增核心设计的独立核对结论

- **JsField<T> 四态**：`Missing/Undefined/Null/Value` 与 JS 对象缺键/own undefined/null/值四态对应；编码只输出非 Missing 键、`Undefined→$jsUndefined`、`Null→null`、`NaN→$jsNumber` 与 codec/compare 规则一致；25 字段计数准确；T4b/T4c/T4e 最小种子键数 1/3/5 与实测一致；`_positionFactors` 30 键逐项语义（L349–375）除 R1/R6 外均与 JS 表达式一致（含 `peakProfitPct` 对 Missing `p > undefined` 不写、对 Null `p > 0` 写入；`buyPrice`/`highestPriceSinceLastBuy`/`highestHolderCountSinceLastBuy` 无 `??` 顶层透传 `$jsUndefined`/NaN；`mcapRiseHalfSec` 的 Value(0) 特例）。
- **FaError::JsTypeError**：现有 `FaError::name()` 为 `&'static str` 可扩展返回 `"TypeError"`，`message()` 原样；harness 对 `expectId` 抛错自动 `encode(Error)`→`$jsThrow{name,message}`；null-bn 与 `setBuyState(null/undefined)` 两类文案逐字实测一致；fixture 可达。
- **T4e 同步**：T4e 工作树 spec 已写明 reader 仅 T4f、`_roundTripNoteTick` 调 T4f helper 或同式、`TimeMs=f64`、`PositionState` 字段类型与 T4f 对齐、`roundtrip.rs` 宿主，与 T4f r2 一致；但工作树未提交，且 T4e QA 预审结论为 NEEDS-FIX（`5644b87a`），跨文档最终签收须在 T4e 修订提交后复核。

### 8.4 r2 残留阻断（修正后可放行）

#### R1（B4/B3 残留）§3.3.1 L374 部分种子 priceAccepted 循环的 Null 分支语义错误
- **位置**：spec L374。
- **现文**：「`pos.mcap40TokenAgeSec == null`：Missing/Undefined/Null 均 true，接着 `pos.highestPriceSinceBuyBnb * totalSupply` 若 Missing → NaN >=40 false（不写）；**Null → 0 >=40 false**；Value 正常。……缺失字段不会被写入/新增键」。
- **JS 实测反例**：部分种子 `{buyTime,buySignalAt,buyPriceBnb, highestPriceSinceBuyBnb:null, highestPriceSinceBuyAt:null, mcap40TokenAgeSec:null}` + price tick `5e-8`（50 BNB）@T0+2200 → 实测 `highestPriceSinceBuyBnb=5e-8`（第一步 `5e-8 > null` 已更新为 Value）、`highestPriceSinceBuyAt=T0+2200`、**`mcap40TokenAgeSec=2.2`**（锁存），pos 新增 `highestPriceSinceBuyAt`/`mcap40TokenAgeSec` 键；price 2e-8（20 BNB）时 highest 更新为 2e-8、mcap40 仍 null。
- **原因**：JS 同一循环内先执行 `if (priceBnb > pos.highestPriceSinceBuyBnb) { ... }`（L2749–2752），Null 槽在此已被改写为 Value(priceBnb)；紧随其后的 mcap40 判断读到的是**更新后的** `highestPriceSinceBuyBnb`，不是 0。仅 Missing/Undefined（比较 false）保持 NaN 不写。
- **正确期望**：把「Null → 0 >=40 false」改为：Null 槽在第一步即被更新为 `Value(priceBnb)`，随后 `highestPriceSinceBuyBnb*totalSupply` 用更新后的价格判定，`priceBnb*totalSupply >= 40` 时**会写入** `mcap40TokenAgeSec = max(0,(ts-createdAtMs)/1000)`（实测 2.2），并新增 `highestPriceSinceBuyAt`/`mcap40TokenAgeSec` 键；只有 Missing/Undefined 保持 `priceBnb > undefined` false、product NaN>=40 false 且**不新增键**。同时把粗体「缺失字段不会被写入/新增键」限定为「Missing/Undefined 字段；显式 Null 槽可被赋值更新并新增伴随键（如 `highestPriceSinceBuyAt`/`highestHoldersSinceBuyAt`/`mcap40TokenAgeSec`）」。`fa-t4f-partial-seed-001` 须补显式 Null 槽 + 高档 price tick（≥40 BNB）用例。

#### R2（B3 残留）TimeMs=f64 全篇仍有两处不一致（L854 / L196·L993）
- **位置**：spec L854、L196、L993（及 L209 条件式）。
- **现文**：L854「`now` 显式传整数 ms」；L196「T4a 既有 `FaTick.timestamp: Option<i64>` 与 `build_factor_map/build_trigger_factor_map now_ms: i64` 在边界以 `as f64` 无损提升（整数 ms 精确）；若回测虚拟时钟需小数 `now` 进入 build，T4a 边界须放宽为 TimeMs…」；L993「`FaTick.timestamp` 为 T4a i64，`vt`/`buyTime`/`now` 走 TimeMs」；L209「`now_ms: TimeMs`（若 T4a API 保持 i64，边界无损 as f64…）」。
- **矛盾**：T4e（Lead 裁定同步版）L202/L412/§2.4 明确 `tick.timestamp` 必须为 `Option<TimeMs>`、`build_factor_map`/`buildTriggerFactorMap` 的 `now` 统一 `TimeMs`，**禁止整数 ms 截断或「仅整数 fixture」回退**；`as f64` 对小数 i64 前置截断不成立。L854 与 B3 裁定直接冲突。
- **正确期望**：全篇统一「`FaTick.timestamp: Option<TimeMs>`、`build_factor_map/trigger now_ms: TimeMs`（T4a 接口补丁，Lead 已裁，不再有 i64 回退/条件式）」，修正 L196/L209/L993；L854 改为「`now` 显式传 `TimeMs`（可小数）」；`fa-t4f-fractional-time-001` 加 `tick.timestamp` 小数用例（或若 Lead 明确 tick.timestamp 保持 i64，须在 T4e/T4f 两 spec 同步写明例外及原因；目前两 spec 不一致）。

#### R3（B6 残留）`_nbCumBnb` 精确槽位文中 Step 12 行号错误（L2585 应为 L2517–L2522）
- **位置**：spec L1030（§9.2.6）、L1178（§11 #6）。
- **现文**：「… Step 11 `_blockGapRing` L2505–2515 → Step 12 implied/funds/offers **L2585**」/「早于 Step 12（**L2585**）」。
- **JS 实测**：`nl -ba src/services/FourMemeFactorAggregator.js`：Step 9 `_nbCumBnb` L2491–2497；Step 10 `_noteSameBlockEqBnbPair` L2500；Step 11 `_blockGapRing` L2505–2515；Step 12 `implied/funds/offers` **L2517–L2522**（`lastImpliedBnbUsd` L2519、`lastFundsBnb` L2521、`lastOffers` L2522）；L2585 是 famous/smart any-buy 段，与 Step 12 无关。
- **正确期望**：两处 L2585 改为 L2517–L2522。槽位序结论（局部量后、Step 10/11 之前）本身正确，仍建议修正行号以免后续逐槽核对引用错锚点。

#### 其余轻量勘误（非阻断，建议随 R1–R3 一并改）
- **R4** L939「`pos.buyTime=Value(now_idx)`」笔误 → `Value(now_ms)`。
- **R5** L468 首句「无 state → return（不检查 buyState，故 `setBuyState(token, null)` 会因解引用抛…）」自相矛盾：实测**无 state 时不抛、直接 return**，仅**有 state 时** null/undefined 抛 TypeError；改为「有 state 且 buyState 为 null/undefined → TypeError（`$jsThrow`）；无 state → return（不抛）」。
- **R6** L375 `clearFirstBlockBuyerExit` 说明只写 `pos._fbExitAt = null`，实际同时执行 `pos._fbExitWallet = null`：对部分种子两键都会成为 present null（若原缺失则新增两个键），状态快照/`fa-t4f-partial-seed-001` 期望需按两键写。
- **R7** §13 L1214 依赖清单仍列未使用的 `src/trading-engine/pre-check/aggregator-routers.js`（T4f 无 router 因子/依赖）；删除或标注仅上游引用。
- **R8** §9.3 L1043 `BuyState.buy_price_bnb` 注释「None 或 0 → 0（JS `||0`）」：`Some(NaN)` 亦按 `||0` 得 0；`buy_time` 的 `Some(NaN)` 同样为 `Date.now()`（`NaN || Date.now()`）；建议补一句或列 jsOnly（f64 可表示，按 Lead 裁定宜严格复刻）。
- **R9** T4e spec 同步改动当前在工作树未提交（`M docs/rust-migration/specs/richer-fa/M1-T4e-spec.md`），Q8 的 plan/ledger/test-matrix 锚点修订仍待并行完成；T4e QA 预审（`5644b87a`）为 NEEDS-FIX，跨切片最终签收以 T4e 修订提交为准。

### 8.5 r2 复验结论

- **B1 / B2 / B5（T4f 侧）/ B7**：**闭合**（实测探针与源码/工具链事实核对通过；B2 无 jsOnly 偷懒，null-bn `FaError::JsTypeError` 经正常 `processTick(block_number:null)` 可达且文案逐字可对拍）。
- **B3 / B4 / B6**：**主体闭合但各有 1 项残留阻断（R1–R3）**——其中 R1 是可直接复现的 JS 语义反例（Null 槽 + ≥40 BNB price tick 会写 `mcap40TokenAgeSec` 并新增键），R2 使「TimeMs=f64 全篇一致」不成立，R3 使 B6「精确槽位」行号事实不成立。
- **最终结论：`M1-T4f-spec.md` r2 = FAIL / NEEDS-FIX（轻度残留；R1–R3 三项文档级修正即可，无需重审主体公式）。** 修正 R1–R3（并建议顺手改 R4–R8）后，只需核对这三处文本与对应 fixture 清单即可放行；T4e spec 同步变更须完成提交签收（R9）。

---

## 9. r3 复验（2026-12-24，commit `2b85895f`）

- 复验对象：`docs/rust-migration/specs/richer-fa/M1-T4f-spec.md`（SHA-256 `d533d9c1d2a535cb6893d72041a8c570addc9270ad3a25522a82f2a900b797da`，与协调消息一致；36 键 sha `212e9eda…eb87e7` 未变）
- 同步状态：`M1-T4e-spec.md` r2 已提交（`e289fb0a`；QA 复验 PASS `16ada285`；当前 sha `d1c9aab0…`，工作树干净）——其 Lead 裁定同步（reader 仅 T4f / `_roundTripNoteTick` helper 或同式 / `TimeMs=f64` 含 `timestamp: Option<TimeMs>`、`now: TimeMs` / `roundtrip.rs` / `PositionState` 字段类型）与 T4f r3 一致。
- 方法：核对 `3c3dd27d..2b85895f` 差异；对 R1–R6 逐条重跑 Node 零 DB 探针与 JS 行号核对；检查全篇 TimeMs/i64/整数残留与跨文档一致性；只追加本报告，不改 spec/代码，不 commit。

### 9.1 r3 独立探针与事实核对

| 项 | 实测 / 核对结果 | 对照 r3 |
|---|---|---|
| R1 4 键 Null 种子 `{buyTime,buySignalAt,buyPriceBnb,highestPriceSinceBuyBnb:null}` + tick `5e-8`@T0+2200 | 键由 4→6：新增 `highestPriceSinceBuyAt`,`mcap40TokenAgeSec`；`highestPriceSinceBuyBnb=5e-8, highestPriceSinceBuyAt=T0+2200, mcap40TokenAgeSec=2.2` | §3.3.1 L377 / §0.2 L48–49 / §9.4 `fa-t4f-partial-seed-001` L379 完全一致 |
| R1 同 4 键种子 + tick `2e-8` | highest=2e-8、highestAt=T0+2200（新增 `highestPriceSinceBuyAt` 键，共 5 键）；`mcap40TokenAgeSec` 缺键仍缺（不锁存） | 一致 |
| R1 6 键显式 Null 种子（另含 `highestPriceSinceBuyAt:null,mcap40TokenAgeSec:null`）+ `5e-8` / `2e-8` | `5e-8` → 键数仍 6、两键覆写为 T0+2200/2.2；`2e-8` → 键数仍 6、mcap40 仍 null | 一致 |
| R1 `highestHoldersSinceBuy:null` + tick（holderCount=1） | 更新 `highestHoldersSinceBuy=1` 并新增 `highestHoldersSinceBuyAt=T0+2200` | 一致（L377） |
| R1 Missing/Undefined 对照（T4c 3 键种子 + price tick） | 不写、不新增键，pos 仍 3 键 | 一致（限定「Missing/Undefined 不新增键；显式 Null 可更新并新增伴随键」） |
| R6 `{buyTime}` pos 调 `clearFirstBlockBuyerExit` | 键集由 1→3：`buyTime,_fbExitAt,_fbExitWallet`，两新增槽均 present `null` | §0.2 L51 / §3.3.1 L378 / L379 一致 |
| R5 `setBuyState('unknown', null)` 无 state / 有 state null/undefined | 无 state 直接返回不抛；有 state 抛 `TypeError: Cannot read properties of null (reading 'buyPriceBnb')` / `...undefined...` | §0.2 L47 / §5.1 L471 一致 |
| R3 JS 精确行号（`nl -ba`） | Step 9 `_nbCumBnb` L2491–2497；Step 10 `_noteSameBlockEqBnbPair` L2500；Step 11 `_blockGapRing` L2505–2515；Step 12 implied/funds/offers **L2517–L2522**（implied L2519、funds L2521、offers L2522）；L2585 位于 famous/smart any-buy 段 | §6.1 注 L908 / §9.2.6 L1035 / §11 #6 L1183 一致（L2585 已明确标为非 Step 12） |
| R2 TimeMs 全篇扫描（`grep i64\|整数\|as f64\|now_idx`） | 时间字段全 `TimeMs=f64`；`i64` 仅剩 `block_number/log_index`、`_pwRtWaveGroups/Max` 计数、以及「原 i64 改 TimeMs / 不做 as f64 整数回退」的说明；`timestamp: Option<TimeMs>` 已写入 §1.4 #15/§2.1/§2.2；`build_factor_map/build_trigger_factor_map/getFactorKeys/registerToken now_ms: TimeMs`；L857 `now` 为 TimeMs；小数 fixture 含 `tick.timestamp=T0+2000.5`；`buildFactorMap(now=NaN)` 移出 jsOnly；「整数 ms」「now_idx」均无残留 | 一致（R2 闭合） |
| R4 `now_idx` 笔误 | 已改为 `Value(now_ms)`（§7.8） | 一致 |
| R7 §13 依赖清单 | 已改为只列 burst-cooldown-exit/entry-small-sell-bundle-exit/sell-point-type-router（只取 `SELL_CAP_LINES.megaCapBnb`），注明不依赖 `aggregator-routers.js` | 一致 |
| R8 BuyState 注释 | `buy_price_bnb: None/Some(0)/Some(NaN) → 0`；`buy_price_usd: None/Some(0)/Some(NaN) → Null`；`buy_time: None/Some(0)/Some(NaN) → now_ms`；`buy_signal_at/buy_executed_price_bnb: Some(NaN) 保留（?? 只跳 nullish）` | 与 JS `\|\|`/`??` 一致（仅 §3.3 L302 buyTime 行未重复写 Some(NaN)，API 定义 L1049 已覆盖，非阻断） |
| R9 / Q8 | T4e r2 已提交（`e289fb0a`）且 QA PASS（`16ada285`），T4f 引用的 T4e r2 同步内容存在且一致；`factor-aggregator-plan.md` L376 仍列旧 T4f 锚、`test-matrix.json/ledger.json` 的 T4f 锚点同步仍待并行完成（spec §12 Q8 已登记） | T4e 同步闭合；Q8 文档同步属并行待办，非阻断 T4f spec |

### 9.2 R1–R9 闭合表

| 项 | 状态 | 说明 |
|---|---|---|
| R1（§3.3.1 L377 Null 槽 mcap40） | **闭合** | 现文逐分支给出 Null 第一步更新为 Value(priceBnb) → 更新后价格判 `>=40` 锁存并新增键；4 键/6 键种子、5e-8/2e-8、Missing/Undefined 对照全部与探针一致；`fa-t4f-partial-seed-001` 补显式 Null + ≥40 BNB 用例 |
| R2（TimeMs 全篇一致） | **闭合** | `timestamp: Option<TimeMs>`、所有 `now_ms: TimeMs`、无整数/f64 截断回退；残留 `i64` 仅坐标/计数；L857 修正；小数 fixture 加 `tick.timestamp` |
| R3（Step 12 行号） | **闭合** | §6.1 注 / §9.2.6 / §11 #6 全部改为 L2517–2522 并注明 L2585 是 famous/smart 段；槽位序（局部量后、Step 10/11 之前）不变且正确 |
| R4（now_idx） | **闭合** | `Value(now_ms)` |
| R5（无 state setBuyState） | **闭合** | L47/L471 明确无 state 直接 return 不抛、有 state null/undefined 抛逐字 TypeError |
| R6（clearFirstBlock 两键） | **闭合** | L51/L378/L379 写清两槽同置 present null、缺键时新增两个 present null 键 |
| R7（aggregator-routers 多列） | **闭合** | §13 L1219 已删并说明 T4f 无 router 依赖 |
| R8（BuyState NaN 语义） | **闭合** | L1048–1052 逐字段注释 `\|\|`/`??` 对 0/NaN 的处理，与 JS 一致 |
| R9（T4e 同步） | **基本闭合（Q8 非阻断）** | T4e r2 `e289fb0a` 已提交且 QA PASS；仅 plan/ledger/test-matrix 锚点同步尚未落地（Q8 已登记、属并行文档任务；不影响 T4f spec 实现） |

### 9.3 最终结论与残余非阻断项

- **最终结论：`M1-T4f-spec.md` r3 = PASS。** B1–B7 与 r2 残留 R1–R8 全部闭合；无剩余阻断项。JS 基线探针、源码行号、跨切片所有权/类型契约（T4e r2 已提交 PASS）与测试锚均一致；可移交 rust-dev 开工与 fixture 录制。
- 剩余非阻断项（不阻塞放行，按既有流程跟踪）：
  1. **Q3（签名确认）**：`get_open_positions(token, now_ms: TimeMs)` 显式注入、`get_slam_no_cover_exit(token, _now_ms: TimeMs)` 保留未用形参——spec 已按建议写入签名，§12 Q3 仍标「待确认」；建议 Lead 随手签字归档。
  2. **Q8（跨文档同步）**：`factor-aggregator-plan.md` L376 仍列 3 个非 T4f 旧锚，`ledger.json` / `test-matrix.json` 的 T4f 条目与 Q6 的 61/97/179 键期望待并行更新；T4e spec 已同步不再缺。
  3. **§3.3 L302**：`buyTime` 表行只写 `None/Some(0)/缺失 → now_ms`，未重复写 `Some(NaN) → now_ms`（§9.3 BuyState 注释与 JS `\|\|` 已覆盖；可在下次编辑顺手统一）。
  4. 施工门禁照旧：T4a 需同步 `timestamp/build now` 的 `TimeMs` 接口补丁（r3 已明确为 Lead 裁定的 T4a 接口补丁）；fixture 录制须按 §9.4（含 `fa-t4f-partial-seed-001`、`fa-t4f-fractional-time-001`）执行并在 182 按红线 15 固定提交与打印版本。
