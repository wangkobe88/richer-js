# M1-T4b 实现规格：richer-fa 活跃度/流量/静默/burst/块窗/动量（82 键）

- 任务：M1-T4b（rm-js-archaeologist 产出；rm-rust-dev 实现；rm-qa 对拍验收）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对 `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js` 为空
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 crate：`richer-fa`（**只依赖 `richer-core`**；依赖归属见 `docs/rust-migration/design/crate-dependency-adjudication.md`）
- 上游计划：`docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md` §4.F1 / §5.2(M1-T4b) / §6(M1-T4b) / §7 / §8 / §10 / §11；T4a 接口与 schema：`docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`
- 修订轮次：**r3（2026-12-24）** — 依据 `docs/rust-migration/gates/qa-m1-spec-review-T4b.md` 复验（commit `41a2b861`）的 4 项残留 R1–R4 修订：锚 API 归属/helper 返回类型统一、priceBack JS oracle 与 `encode_state_field`/`expectIds`/camelCase 修正、§2.5 三类键互斥单类表、§8.3 D4/netbuy 说明更正。r2（依据 QA B1–B6）的跨切片归属同步保持不变（写入 `M1-T4a-spec.md`/`M1-T4c-spec.md`/`factor-aggregator-plan.md`/任务卡/ledger）。**82 键清单与 sha256 不变**：`e0ea6a6d230eea52bcb6805f1bde10147bdfc0da70c3407780d9a7b67cd1b1b6`。**r4（2026-12-24）小勘误** — 依据 `docs/rust-migration/gates/qa-m1-spec-review-T4i.md` B4（Lead Q1 签）：§4.5 L428 “neededKeys 慢路径键集仍为完整字面量 490 键”改为与 JS 实测一致的 **base 445 键 + 条件组 45 键按请求/门槛发射**（无 opts 全量随数据状态 467–490）；82 键清单 sha 不变。
- 本片键数：**82**；键清单 sha256 = `e0ea6a6d230eea52bcb6805f1bde10147bdfc0da70c3407780d9a7b67cd1b1b6`（算法=`sha256(sorted(keys).join("\n"))`，已本地复核）
- 本地键数核对（2026-12-24，零 DB）：
  - `plan §5.2 M1-T4b` 列表 **82 键、去重后仍 82**，sha 与上一致；
  - plan 9 个切片（T4a 38 / T4b 82 / T4c 80 / T4d 75 / T4e 81 / T4f 36 / T4g 31 / T4h 67）两两无重复，并集 **490**，并集 sha = `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`；
  - `new FourMemeFactorAggregator({}).getFactorKeys()` 实测 490 键，sha 同上；T4b 82 键 `missing = []`；
  - 空 state 下 82 键在 `buildFactorMap()` 输出中**全部显式在场**（无缺键；默认值见 §4）。
- 原则：**严格逐位复刻 JS 语义，不改任何策略含义**；JS 历史古怪行为（发现见 §1.4/§8.6）默认同样严格复刻，只有会改变业务语义的歧义需升级用户。

---

## 1. 范围与切片边界

### 1.1 T4b 负责的 82 键（必须输出且逐键对拍）

按 factor-aggregator-plan §5.2 顺序（编号在本 spec 内固定，§4 逐键表使用同编号）：

1. `actAvgTradeBnb`
2. `actBuyBnb`
3. `actBuyers`
4. `actNetBnb`
5. `actNewTraders`
6. `actNewTradersRatio`
7. `actSellBnb`
8. `actSellers`
9. `actTotalBnb`
10. `actTotalBnb15s`
11. `actTotalBnb300s`
12. `actTotalBnb30s`
13. `actTotalBnb60Ex15`
14. `actTotalBnb60Ex15Buy`
15. `actTotalBnb60s`
16. `actTotalBnb90Ex60`
17. `actTotalBnb90Ex60Buy`
18. `actTotalBnb90s`
19. `actTraders`
20. `actTradersPerBnb`
21. `actTrades`
22. `actTradesPerSec`
23. `actTradesPerSec30s`
24. `anchor15sMaxBuyBnb`
25. `anchorTickIsBuy`
26. `buyTickBnb`
27. `tailBuyBnb4s`
28. `tailBuyBnb6s`
29. `splitBuyBnb90`
30. `splitBuySharePct90`
31. `splitBuyWallets90`
32. `quietExitBigBuyers`
33. `quietExitEndWithSell`
34. `quietExitLatchHoldPct`
35. `quietExitOthersBuyBnb`
36. `quietExitTailBuyBnbEx`
37. `quietExitVsLaunchPct`
38. `quietSpanMs`
39. `quietSurgeBuyBnb`
40. `quietSurgeSec`
41. `quietSurgeSellBnb`
42. `burstStallMs`
43. `burstWaveBuyBnb`
44. `burstWaveBuyN`
45. `burstWaveSec`
46. `burstWaveSellBnb`
47. `idleSecSinceLastSubstantialTick`
48. `idleSecSinceLastTick`
49. `maxTickGapAfter20TradesSec`
50. `maxTickGapSec`
51. `prevTickGapBlocks`
52. `prevTickGapSec`
53. `secSinceLastLongTickGap`
54. `tradedBlkWin30s`
55. `tradedBlkWin60s`
56. `buyCount60s`
57. `tinyBuySharePct60s`
58. `crowdWallets30s`
59. `tradesNetBuyRatioLongWin`
60. `tradesNetBuyRatioShortWin`
61. `tradesNetBuyShortWinBnb`
62. `blkNetBuyRatioPct`
63. `tradesRouterPct`
64. `gmgnRouterBuySharePct`
65. `maxBlockDropPct`
66. `maxBlockRisePct`
67. `recentMaxBlockRisePct`
68. `recentBlockDropPct`
69. `max5sRisePct`
70. `max10sDropPct`
71. `chg3Pct`
72. `chg5Pct`
73. `chg10Pct`
74. `chg30Pct`
75. `chg60Pct`
76. `chg300Pct`
77. `priceMa60SlopePct`
78. `reboundFromLow5sPct`
79. `crashSpeedPctPerSec`
80. `risePct5m`
81. `riseVel5m`
82. `priceBackToAlmostLaunch`

> 注意：T4b 切片键清单**不含** `entryActTotalBnb30s`（T4f）、`tradedBlkChg*`（T4c）、`blockGapLe1Pct16/64`（T4e）、`curBlock*`/`prevBlock*`（T4e）、`minMcap*`/`relTrades*`（T4c）。但 T4b 需要写/维护它们共享的底层状态（§1.3）。

### 1.2 本片实现的方法/常量（JS 行号）

| 类别 | 方法/结构 | JS 行号 |
|---|---|---|
| 常量 | `_chgOfWindow`、`_reboundFromWindowLow`、`_max5sRiseOf`(参考/已不用于写点)、`_max5sRiseOfLast`、`_max10sDropOf`、`_priceMaSlopeOf` | 362–374, 386–398, 578–594, 602–618, 629–641, 643–657 |
| 常量 | `CHG_TREND_WINDOW_MS`、`CHG_LONG_TREND_WINDOW_MS`、`MAX_DROP_WINDOW_MS`、`ACT_DENSITY_MIN_BNB`、`SPLIT_BUY_MIN_N`、`TINY_BUY_CROWD_*`、`RATE_WINDOW_MS`、`TRADED_BLK_WIN30S_MS/60S_MS`、`BURST_STALL_GAP_MS`、`LONG_TICK_GAP_RECORD_MIN_SEC`、`TICK_GAP_AFTER_EARLY_TRADES`、`BLOCK_RISE_RECENT_WINDOW_MS`、`ALMOST_LAUNCH_PCT` | 124,128,149,324,325,339,344,777–782,1138–1148,1128 |
| 常量/键组 | `_SCAN_RECENT_FACTOR_KEYS`、`_TINY_BUY_CROWD_FACTOR_KEYS`、`_NET_BUY_WIN_FACTOR_KEYS`、`_ACTIVITY_FACTOR_KEYS`、`_ACTIVITY_FACTOR_EMPTY`、`_TRIGGER_CHEAP_KEY_LIST`、`_SUBSET_FAST_KEY_LIST` | 1175,1176,1180–1183,1277–1297,1344–1392,1393–1449 |
| 状态机写点 | 块间隔环（processTick 顶部） | 2502–2515 |
| 状态机写点 | 路由买入累计（processTick 价格段） | 2598–2609 |
| 状态机写点 | `_relPriceTrend` push、`_max5sRisePct`、`_max10sDropPct`、`_pruneRelPriceTrend`（`priceReliable` 分支） | 2861–2889（与 T4a `_tradedBlockPrices` 2865–2884 交错；精确序见 §1.3） |
| 状态机写点 | 块收盘/块涨跌幅链（`priceReliable` 分支） | 3029–3087 |
| 状态机写点 | `_recentTicks` push + `_pruneRecentTicks` | 3100–3102 |
| 状态机写点 | quiet 状态机 + quietExit 定格 | 3126–3153 |
| 状态机写点 | burst 状态机 | 3155–3174 |
| 状态机写点 | `lastTickAt` 更新与 tick gap 统计 | 3176–3198 |
| 状态机写点 | 足额水位 `lastSubstantialTickAt` / `_recentCum*` | 3200–3220 |
| 钱包段写点 | `_activityEvents`、`_blkFlow`、`_actBlockTs`、`_walletFirstSeenTs`、`_pruneActivityEvents` | 4081–4128 |
| 构建 helper | `_tradedBlkWin30s`/`_tradedBlkWin60s`/`_tradedBlkWin` | 3362–3364, 3366–3369, 3371–3378 |
| 构建 helper | `_pruneRecentTicks`、`_pruneActivityEvents`、`_tinyBuyCrowdFactors`、`_pruneRelPriceTrend`、`_scanRecentTicks` | 6237–6244, 6254–6265, 6279–6295, 6467–6484, 6504–6534 |
| 构建 helper | `_snapshotQuietExit` | 6988–7020 |
| 构建 helper | `_activityFactors` | 7244–7413 |
| 构建 helper | `_netBuyWinFactors`、`_blkNetBuyRatioPct` | 8073–8095, 8105–8119 |
| 构建读点 | 单趟 scan / crash·rise / activity·tiny / netBuy·blkNetBuy / 动量 / 路由 / act 发射 / crowd·tiny 发射 / max5s·max10s / maxBlock* / quiet·burst / quietExit / gap·idle / priceBack | 9974–10021, 10027–10030, 10053–10056, 10797–10819, 11001–11008, 11024–11030, 11105–11174, 11367–11371, 11417–11451, 11456–11471, 11480–11508, 11587–11621, 12037–12051 |
| 子集读点（T4i 对照面） | `_buildSubsetFactorMap` 中 T4b 键 | 9400–9406, 9424–9444, 9469–9486, 9553–9556, 9578–9579 |
| 锚 API（**T4b 实现**；T4h 只做 full build 接线，T4b 键使用） | `markCheatGateEvaluated` / `getCheatGatePriceAnchor` / `clearCheatGatePriceAnchor`；模块级 `_cheatGatePriceAnchor` | 12221–12239, 1120 |

### 1.3 跨切片写点归属与依赖（QA B2 裁定；必须与 T4a 骨架对齐）

T4a spec §5/§6 原把下列槽位标为 `[hook→T4c]`/`[hook→T4c/e]` 或 T4d/T4f，但 **T4b 的本片键依赖这些状态**。本轮按 QA B2 与 JS 实测交错序统一裁定如下（Lead 签字项；同步修订 T4a/T4c spec 与 plan §4.F1/§4.F2/§6，**T4e 切片 spec 尚未落盘，落盘时必须签收本条**）：

1. processTick 步 11（L2505–2515）：`_blockGapRing` / `_blockGapLast` / `_lastTickGapBlocks` —— **T4b 写**。
2. processTick 步 19（L2600–2609）：`totalRouterBuyBnb` / `gmgnRouterBuyBnb` —— **T4b 写**。
3. processTick 步 34（`priceReliable` 分支，JS L2855–2904）**固定交错序（逐条按实测；不得按 T4a 旧 34.1/34.2 合并重排）**：
   - **34.1a `[T4b]`** `state._relPriceTrend.push({ ts, price: priceBnb, blk: blockNumber })`（L2861，可靠价才入）
   - **34.1b `[T4g hook]`** `this._updateDipState(state, ts, priceBnb)`（L2863；T4b 留调用位/hook，不实现 dip）
   - **34.2 `[T4a 已实现]`** `_tradedBlockPrices` 链更新（L2870–2884；**T4a `process_tick.rs` 当前唯一已落子步，位置与语义不动**）
   - **34.2b `[T4b]`** `state._max5sRisePct = _max5sRiseOfLast(state._relPriceTrend, state._max5sRisePct)`（L2886）
   - **34.2c `[T4b]`** `state._max10sDropPct = _max10sDropOf(state._relPriceTrend, state._max10sDropPct)`（L2888）
   - **34.2d `[T4b]`** `this._pruneRelPriceTrend(state, ts)`（L2889）
   - **34.2e `[T4c hook]`** 回调族 `_trendRunMaxPrice/_trendPullbackN/_trendMaxPullbackPct`（L2894–2902；只许在本序列之后）
   - 关键：`_max5sRisePct`/`_max10sDropPct` 必须**在 `_tradedBlockPrices` 链之后、`_pruneRelPriceTrend` 之前**；T4a 旧 spec 把 34.1 排在 34.2 前且把 push/prune 标 `[T4c]`，与 JS 不符，本轮已同步改写 T4a/T4c。
4. processTick 步 34.8（`priceReliable` 分支内、`_relHighestPriceBnb`/pending fire 之后，L3029–3087）：块收盘/块涨跌幅链 `_curBlock/_curBlockClose/_curBlockHigh/_prevBlockClose/_maxBlockDropPct/_maxBlockRisePct/_blockRiseRing/_blockCloseRing` —— **T4b 写**（原 T4a spec 标 `[T4c/e]` 为误标；T4b 的 `maxBlockDropPct/maxBlockRisePct/recentMaxBlockRisePct/recentBlockDropPct` 由此产生）。**T4e 不读也不写这套字段**：T4e 的 `curBlock*/prevBlock*` 用独立状态 `_blkCur`/`_prevClosedBlkClose`/`_prevBlockStat`（`_updateCurBlockTick`/`_updateCurBlockReliable` L8872–8932），仅同处 `priceReliable` 分支，互不覆盖。
5. processTick 步 36（L3100–3102）：`_recentTicks.push` + `_pruneRecentTicks`（**调用点 T4b；函数本体 T4a**）。
6. processTick 步 39/40（L3126–3174）：quiet 状态机（含 `_snapshotQuietExit` 定格调用）与 burst 状态机 —— **T4b 写**（独立阈值，均在 `lastTickAt` 更新前判 gap）。
7. processTick 步 41 的 T4b 部分（L3178–3198）：`_lastTickGapSec`/`_maxTickGapSec`/`_maxTickGapAfter20TradesSec`/`_lastLongTickGapEndAt` —— **T4b 写**（`lastTickAt = Math.max` 更新本体 T4a）。
8. processTick 步 42（L3206–3220）：足额水位累计（`_recentCumBnb/_recentCumStartTs` + `lastSubstantialTickAt`）—— **T4b 写**。
9. wallet 段 L4081–4128：`_activityEvents`、`_blkFlow`、`_actBlockTs`、`_walletFirstSeenTs` 的**写入点**与 `_pruneActivityEvents` **调用点** —— **T4b 写/调**；`_pruneActivityEvents` **函数本体归 T4a**（`state.rs:383`，不另写第二份，见 §5.3/Q11）。
10. 构建期读取辅助：§1.2 全列；其中 `_snapshotQuietExit` 依赖 `_walletEvents` 与 `_firstBigBuyer` 写入；**Lead 2026-12-24 签：`_walletEvents`/`_firstBigBuyer` 两写点均归 T4b（Rust `wallet.rs` 已实现；T4d/T4f 只读复用，禁止重复写）**；T4b 负责写点 + quiet 定格调用与快照函数（见 §5.7）。
11. T4b 键 `risePct5m`/`riseVel5m` 依赖 `_positions`/`_lastPositionKey`（读 `pos.buyTime`）：**T4b 实现最小种子读取**（Rust `state.rs` 把 `_positions: Vec<()>` 换为 `IndexMap<String, PositionSeed>`，`PositionSeed` 至少带 `buyTime: Option<i64>`；T4f 后续扩展字段不改编码形状），fixture 经 `patchTokenState` 种 `_positions/_lastPositionKey` 验非 null（§8.1/§8.6 Q4），**不再延后**。
12. T4b 键 `priceBackToAlmostLaunch` 依赖 T4c 的 `currentVsLaunchPct` 与模块级锚：**T4b 实现锚 API**（`markCheatGateEvaluated`/`getCheatGatePriceAnchor`/`clearCheatGatePriceAnchor`）与纯 helper `compute_price_back_to_almost_launch(vs_launch, token, anchors) -> Option<i64>`（内部锚 `minVsLaunch: Option<f64>`；T4h 接线 full build 时复用）；T4b 验收=无锚 null（真实 JS build）+ 锚 API 契约（真实 JS static）+ helper 真值表（Rust 单测，固定 JS 表达式期望）；完整 build 级 0/1 与 `currentVsLaunchPct` 接线在 T4h 集成 fixture 验收（§5.15/§8.6 Q2，**不再延后**）；R1/R2 后无“T4h 归属 API”旧句。
13. **跨切片只读契约**：T4c 只读/复用 `_relPriceTrend`、`_relPriceTrendLastPruned` 与 T4b 动量纯函数（不重写）；T4e 只读自己的 `_blkCur*`（不写 T4b 块链）；T4a 只提供 `_tradedBlockPrices` 链与 `_pruneRecentTicks/_pruneActivityEvents` 本体；`_walletEvents`/`_firstBigBuyer` 写点归 T4b（Lead 签）；`_positions` 生产写点归 T4f；T4d/T4f 不复写 `_walletEvents`/`_firstBigBuyer`。

### 1.4 plan 与 JS 实际核对偏差（已报告，指引实现）

1. **键集无偏差**：plan T4b 82 键与 JS `getFactorKeys()` 实际键集一致（无多无少，sha 一致）；9 切片并集 490 与全量 sha 一致。
2. **plan 误指函数名**：plan §4.F1 称 `crowdWallets30s` 见 `_buildFraction` 实现；JS **不存在 `_buildFraction`**。实际实现是 `_buildFactorMap` 内联 IIFE（L11121–11131），本 spec §5.13 按实测代码逐字定义。
3. **plan “出口快照四键”措辞**：实际 `_snapshotQuietExit` 返回 5 个字段（`big, tailBuyEx, endSell, latchHold, othersBuy`），T4b 发射 5 键 + `quietExitVsLaunchPct` = 6 键。无功能偏差。
4. **T4a spec §5 写点标签与 T4b 键依赖错位（QA B2 已闭合）**：见 §1.3 第 3/4 条（`_relPriceTrend` push/prune、动量纯函数、块收盘/涨跌链原被 T4a 标 `[T4c]`/`[T4c/e]`，但 T4b 键必需）。已裁定 **T4b 实现、T4a 只保留 `_tradedBlockPrices` 链、T4c/T4e 只读**，并已同步写入 T4a/T4c spec 与 plan；§8.6 Q1 同款落定。
5. **`priceBackToAlmostLaunch` 键在 T4b 清单但算子在 T4h 投影块（QA B3）**：JS L12037–12052 位于 cheat 投影段之后，依赖 `factors.currentVsLaunchPct`（T4c）与 `_cheatGatePriceAnchor`（**T4b 实现 API**）。**分片验收落定（不再延后）**：T4b 实现锚 API + 纯 helper（`-> Option<i64>`）；T4b 验收用真实 JS `buildFactorMap` 录可达 null 用例（无锚/大写 raw miss/mark(null)无可靠价/清锚）+ 真实 JS static API 契约录锚操作；helper 0/1 真值表为 Rust 单测（固定 JS 表达式 L12037–12052 期望）；T4h 集成 fixture（`fa-t4h-cheat-anchor-001`/CD381）在 T4c `currentVsLaunchPct` 接线后验收 full build 级 0/1 与 min 推进副作用。
6. **注释漂移**：L12033 注释写 `ALMOST_LAUNCH_PCT=20`（旧值），代码常量 L1128 `ALMOST_LAUNCH_PCT = 10`（2026-11-09 用户裁定 20→10）。**以代码 10 为准**。
7. **`CHG_TREND_WINDOW_MS` 为死常量**：仅注释提及，`_pruneRelPriceTrend` 实际使用 `2 * CHG_LONG_TREND_WINDOW_MS`（=600000ms）。保留常量不影响输出，实现不得误用 65s 裁剪窗。
8. **`_max5sRiseOf` 全量版与 `_max5sRiseOfLast` 增量版**：生产写点用 `_max5sRiseOfLast`（L2886）；`_max5sRiseOf` 仅作为等价性参考实现（`_test_fa_backtest_speedups` 自带 `max5sRiseRef` 参考实现 L35–36，**不调用 FA 内部 `_max5sRiseOf`**）。Rust 生产路径只要求 `_max5sRiseOfLast` 等价公式（测试用参考实现验证等价）。
9. **`_activityEvents.bn/li` 是原始 `tick.block_number/tick.log_index`**（未 `Number()` 转换）：`anchorTickIsBuy` 用 `Number.isFinite(e.bn)`，字符串坐标会被当缺失；`crowdWallets30s` 却做 `e.bn + '|'` 字符串拼接；`_blkFlow`/`_actBlockTs` 用转换后的 `blockNumber`/`Number(tick.block_number)`。T4a Q10 已裁定 FaTick typed、字符串强转属 `jsOnly`；本 spec 要求 fixture 只喂规范数值，并登记此不一致为 JS quirk（§8.6 Q6）。
10. **`maxBlockDropPct` 未舍入**（直接发 state raw），而 `maxBlockRisePct`/`recentMaxBlockRisePct`/`recentBlockDropPct` 均 `toFixed(2)`（§4.3/§5.11）。
11. **QA B1 跨路径事实（非偏差、须写进 fixture/验收）**：`tradesNetBuy*` 按到达序尾 N 笔（乱序 defer 不收敛）；`quietExit*` 五键在 quiet 触发时价格段定格（defer 时 wallet 段未回推会定格旧态）；`applyWalletTick` emit 以该 deferred tick 自己的旧 `timestamp` 作 `now`。详见 §2.5。
12. **QA B4 数值例勘误**：`quietExitVsLaunchPct` 高开例 `4.53`（非 `4.54`；上游 `_test_signal_source_factors.cjs:298` 标题旧标签也误写 4.54，断言表达式为 4.53）；`max10sDropPct` `100@1s→70@11s→30` / `64@11s→36`；`tradesRouterPct` 0.6+0.6 后再普通买 0.6 → `33.33`（`66.67` 需 router=1.2 普通=0.6）。

---

## 2. 输入/输出契约（T4b 视角）

### 2.1 输入 Tick 字段（T4b 新增依赖）

T4a §2.1 已定义 `FaTick`；T4b 用到的字段逐项（T4b 不新增 tick 字段）：

| 字段 | T4b 读取/规则 |
|---|---|
| `token_address` | 同 T4a；空/缺 → `processTick` 返回 null |
| `timestamp` | 同 T4a（0/NaN falsy → null）；`ts` 用于全部时间窗口、gap、quiet/burst、`_walletEvents`、`_activityEvents.ts` |
| `trade_type` | `isBuy = tick.trade_type === 'buy'`；其余按 sell；事件 `buy` 字段存 `isBuy` 布尔 |
| `trader_address` | router 判定用 `String(tick.trader_address).toLowerCase()`；`walletAddr = sender \|\| trader \|\| null` 同 T4a |
| `sender_address` | 钱包口径 `walletAddr`；`deferWallet` 时价格段缺真 sender（回退 trader） |
| `price_bnb` | `== null ? 0 : ...` 同 T4a（`tick.price_bnb \|\| 0`）；进入 `_relPriceTrend` / `_recentTicks` 的值是此 `priceBnb` |
| `bnb_amount` | `tick.bnb_amount \|\| 0`；事件/水位/quiet/burst/gap 金额均用此值（可为负/0） |
| `token_amount` | `tick.token_amount \|\| 0`；T4b 不直接读（T4a `_walletNetTokens` 依赖），但 `_activityEvents` 不存 token_amount |
| `block_number` | `blockNumber = tick.block_number != null ? Number(tick.block_number) : null`（局部变量，T4a）；事件 `_activityEvents.bn` 存**原始** `tick.block_number`；`_blkFlow`/`_actBlockTs` 用 `Number(...)` 后有限性检查；`_blockGapRing` 用局部 `blockNumber` |
| `log_index` | 局部 `logIdx = tick.log_index != null ? Number(tick.log_index) : null`；事件 `_activityEvents.li` 存原始 `tick.log_index` |
| `tx_hash` | T4a 事件/emit 用；T4b 不读 |
| `price_accepted` | 仅 `applyWalletTick` 用于 `smartBotEligible`（T4b 不消费） |

`opts` 同 T4a：`emitFactors !== false`、`deferWallet === true`（严格 true）。

### 2.2 时钟与 `now` 注入

- **所有 T4b 周期判定只读 `now` 入参**：`_buildFactorMap(state, now)` 的 `now` 透传给 `_activityFactors`、`_tinyBuyCrowdFactors`、`_scanRecentTicks`、`_tradedBlkWin*`、`recentMaxBlockRisePct`、`recentBlockDropPct`（后者不消费 now）、`quietSurgeSec`、`burstWaveSec`、`idleSecSinceLastTick`、`idleSecSinceLastSubstantialTick`、`secSinceLastLongTickGap`、`refresh` 等；**禁止 `Date.now()`/系统钟**（`_activityFactors`、`_tinyBuyCrowdFactors`、`_scanRecentTicks`、`_pruneActivityEvents`、`_pruneRelPriceTrend`、`_reboundFromWindowLow`、`_chgOfWindow`、`_priceMaSlopeOf`、`_max5sRiseOfLast`、`_max10sDropOf`、`_snapshotQuietExit` 等体内均无 `Date.now()`；单测源码断言）。
- `processTick`/`applyWalletTick` 的墙钟点只有 `lastTickAt`/各 `ts`（tick 时间）及 `now = ts` 构建；`applyWalletTick` 构建用 `tick.timestamp`（同 T4a）。
- `buildFactorMap(token, now)` 若调用方不传 `now`，JS 缺省 `Date.now()`；Rust 按 T4a §12 Q3 显式 `now_ms: i64` 必传，库内禁系统钟。
- 对拍 fixture 固定 `clock.nowMs`（同 T4a §9.1）。

### 2.3 数值/舍入/空值约定

- 数值一律 IEEE-754 f64；整数计数用 `i64/u64` 或 f64 输出时与 JS 数值一致（安全整数精确）。
- **舍入逐键**：
  - `parseFloat(x.toFixed(n))`：`actTradersPerBnb(2)`、`actNewTradersRatio(2)`、`actAvgTradeBnb(4)`、`actTradesPerSec(4)`、`actTradesPerSec30s(4)`、`tailBuyBnb4s/6s(4)`、`splitBuyBnb90(4)`、`splitBuySharePct90(2)`、`tinyBuySharePct60s(2)`、`tradesNetBuyRatioShortWin/LongWin(2)`、`blkNetBuyRatioPct(2)`、`tradesRouterPct(2)`、`gmgnRouterBuySharePct(2)`、`quietExitVsLaunchPct(2)`、`maxTickGapSec(2)`、`maxTickGapAfter20TradesSec(2)`、`prevTickGapSec(2)`、`secSinceLastLongTickGap(2)`、`maxBlockRisePct(2)`、`recentMaxBlockRisePct(2)`、`recentBlockDropPct(2)`、`max5sRisePct(2)`、`max10sDropPct(2)`、`chg{3,5,10,30,60,300}Pct(2)`、`priceMa60SlopePct(2)`、`reboundFromLow5sPct(2)`、`tradesNetBuyShortWinBnb(4)`（`+x.toFixed(4)`）。
  - JS `Math.round(x * 10^k) / 10^j`：`quietExitTailBuyBnbEx` / `quietExitOthersBuyBnb` = `Math.round(x*10000)/10000`；`quietExitLatchHoldPct` = `Math.round(x*10000)/100`（注意 `quietExitLatchHoldPct` 是 `(net/tokens)*100` 经 `×10000` 后 `/100`；两式数值等价于两位小数但舍入点为 `×10000`，须逐字按 JS 写法实现，负数 `.5` 遵循 `jsnum::round` 向 +∞ 取半）。
  - 原始未舍入：`actBuyBnb/actSellBnb/actNetBnb/actTotalBnb`、`actTotalBnb*` 多粒度与差额键、`anchor15sMaxBuyBnb`、`buyTickBnb`、`quietSpanMs`、`quietSurgeBuyBnb/quietSurgeSellBnb/quietSurgeSec`、`burstStallMs`、`burstWaveBuyBnb/burstWaveSellBnb/burstWaveSec`、`idleSecSinceLastTick`、`idleSecSinceLastSubstantialTick`、`maxBlockDropPct`、`crashSpeedPctPerSec`、`risePct5m`、`riseVel5m`。
  - 所有 `toFixed`/`Math.round` 必须走 `richer_core::jsnum`（见 T4a §7.3 与 `js-numeric.md`），不得用 Rust `format!`/`f64::round()`。
- **累加序与舍入键（QA §3.4）**：由 `_activityEvents` 求和后再 `toFixed(2/4)` 的键（`actAvgTradeBnb`/`actTradersPerBnb`/`actNewTradersRatio`/`splitBuyBnb90`/`splitBuySharePct90`/`quietExit*`/`tailBuyBnb*`/`tradesNetBuyRatio*`/`blkNetBuyRatioPct`/`splitBuySharePct90` 等）在极罕见十进制 tie 上可能因浮点累加序（乱序 apply）翻边；**fixture 选值须避开十进制 tie**，或对「float→rounded」键跨乱序路径按 compare 容差断言（整数/集合/布尔/直接公式键仍精确）。不得为避开 tie 改 JS 舍入语义。
- **null vs 缺失**：T4b 82 键在完整 `buildFactorMap` 输出中**全部显式存在**（空 state 默认值表见 §4；来自 `_ACTIVITY_FACTOR_EMPTY`/null/0）。不存在“未设置键缺席”的正常路径；`getFactorKeys` 探针同 T4a（会包含 490 键全集）。
- **NaN/Infinity**：正常 tick 输入有限（timestamp 有效非 0、bnb/price 数值）；`toFixed` 在极端配置/种子下可产生 `"NaN"/"Infinity"`，输出编码按 T4a §9.1 `$jsNumber`；库内不得把 NaN 静默序列化为 null。
- **`-0`**：`Math.round`/除法可能产生 `-0`；JSON 输出按 JS `JSON.stringify` 为 `0`，若需 `Object.is` 区分用 `$jsNumber:"-0"`（同 T4a）。

### 2.4 集合/数组顺序（浮点累加与 tie-break）

必须用保序结构（Rust `Vec` 顺序 / `indexmap::IndexMap` / `IndexSet`）：

- `_activityEvents`：到达序 `Vec`，所有 act*/multi/split/netBuy/tiny 读点按数组顺序遍历累加（浮点加法顺序影响尾差；split 的第二遍 `perW` Map 为插入序）。
- `_blkFlow`：`IndexMap<blockNumber, {b,s}>`；`_blkNetBuyRatioPct` 遍历按插入序累加 `b/s`；`_blkFlowMax` 单调 max。
- `_actBlockTs`：`IndexMap<blockNumber, ts>`（惰性由 null 创建），`_tradedBlkWin` 仅计数与顺序无关；裁剪按迭代序删除。
- `_recentTicks`：`Vec` 到达序；`_scanRecentTicks.reliable` 用**稳定排序**按 `t` 升序（JS `Array.sort` 稳定；Rust 用稳定排序 `sort_by`，不可 unstable）。
- `_relPriceTrend`：`Vec` 到达序（正常链序 ts 升序；不额外排序）；`_chgOfWindow`/`_priceMaSlopeOf` 正序遍历、`_reboundFromWindowLow`/`_max5sRiseOfLast`/`_max10sDropOf` 逆序遍历、`_pruneRelPriceTrend` 头删。
- `_walletEvents`：`Vec` 到达序；`_snapshotQuietExit` 的 `buyByW` Map 插入序影响 `othersBuy` 浮点加总。
- `_blockRiseRing` / `_blockCloseRing`：`Vec` 顺序（push/shift）。
- `_walletFirstSeenTs`：`IndexMap<wallet, ts>`，min 语义。
- 状态快照序列化：Map/Set 用 T4a §9.1 `$jsMap`/`$jsSet` 插入序编码。

### 2.5 两阶段喂食（defer）下的 T4b 差异与跨路径分类（QA B1；fixture 必测）

- **价格段（processTick，无论 defer 与否都跑）**：`_blockGapRing`/`_lastTickGapBlocks`、router 累计、`_relPriceTrend` push + `_max5sRisePct`/`_max10sDropPct` + `_pruneRelPriceTrend`（与 T4a `_tradedBlockPrices` 交错，§1.3）、块收盘/涨跌链、`_recentTicks` push+prune、quiet/burst 状态机（含 quiet 触发时 `_quietExitSnap = _snapshotQuietExit(state, ts)` 定格）、lastTickAt/gap 统计、足额水位；这些在价格段 emit 时已是最新。
- **钱包段（`_applyWalletAggregation`；defer 时在 `applyWalletTick` 才跑）**：`_activityEvents`/`_blkFlow`/`_actBlockTs`/`_walletFirstSeenTs`、`_pruneActivityEvents` 调用点；此外 `_walletEvents`/`_firstBigBuyer` 由 T4b 钱包段写出（Lead 签归 T4b；T4d/T4f 只读）。
  - `processTick(deferWallet=true)` 的价格段 emit：`act*`、`splitBuy*`、`tailBuyBnb*`、`anchor*`、`buyTickBnb`、`tiny*`、`crowdWallets30s`、`tradesNetBuy*`、`blkNetBuyRatioPct`、`tradedBlkWin30s/60s` 均为**上一 tick（或更早 apply 进度）状态**（当前 tick 事件尚未入环）。
  - `applyWalletTick` 补喂后 emit：这些键按到达序纳入当前 event；`_recentTicks`/quiet/burst/gap/块链/动量键已在价格段更新，wallet 段不再重复写（`_applyWalletAggregation` 每 tick 恰一次）。
  - **⚠ emit 的 `now` = 该 deferred tick 自己的 `tick.timestamp`（JS L4422 `_buildFactorMap(state, tick.timestamp)`），不是最新 `now`**：乱序回推旧 tick 时，所有 as-of/now 型键（`act*` 窗口闭下界无上界、`buyCount60s`/`tiny*`、`crowdWallets30s` 上界、`quietSurgeSec`/`burstWaveSec`、`idle*`、`secSinceLastLongTickGap`、`recentMaxBlockRisePct`、`crashSpeedPctPerSec`、`tradedBlkWin*`、`maxTickGap*` 的输出）在该事件里按旧 `tick.timestamp` 现算，与最终 `buildFactorMap(latest now)` 可不同；**events 期望必须逐条按 JS 实录**，不得用手算「最新 now」替代。
- **直推路径**：`processTick` 内钱包段在价格段中段（L2718）先跑，随后价格段后半（quiet/burst/gap/水位）与构建顺序同 JS；最终只 emit 一次。
- **跨路径单类表（QA B1/R3 落定；优先级 `(c) > (b) > (a)`，每键唯一归类；§8.2 `defer-order-001` 直接引用本表）**

| 类 | 键（每键仅此一列；47+22+13=82） | 判定/断言规则 |
|---|---|---|
| **(a) 路径无关（47）** | `actTrades`, `actTraders`, `actBuyers`, `actSellers`, `actNewTraders`, `actTradesPerSec`, `actTradesPerSec30s`, `splitBuyWallets90`, `anchor15sMaxBuyBnb`, `buyCount60s`, `crowdWallets30s`, `tradesRouterPct`, `gmgnRouterBuySharePct`, `max5sRisePct`, `max10sDropPct`, `chg3Pct`, `chg5Pct`, `chg10Pct`, `chg30Pct`, `chg60Pct`, `chg300Pct`, `priceMa60SlopePct`, `reboundFromLow5sPct`, `crashSpeedPctPerSec`, `risePct5m`, `riseVel5m`, `maxBlockDropPct`, `maxBlockRisePct`, `recentMaxBlockRisePct`, `recentBlockDropPct`, `quietSpanMs`, `quietSurgeBuyBnb`, `quietSurgeSellBnb`, `quietSurgeSec`, `burstStallMs`, `burstWaveBuyBnb`, `burstWaveBuyN`, `burstWaveSec`, `burstWaveSellBnb`, `quietExitVsLaunchPct`, `idleSecSinceLastSubstantialTick`, `idleSecSinceLastTick`, `maxTickGapAfter20TradesSec`, `maxTickGapSec`, `prevTickGapBlocks`, `prevTickGapSec`, `secSinceLastLongTickGap` | 同链序事件集下直推 ≡ 同序 defer 终态；整数/集合/布尔/窗口过滤/价格段键。**注**：(c)4 事件级旧 `now` 对 deferred `applyWalletTick` emit 的 now 型键仍生效（事件期望按 JS 实录），但最终 `buildFactorMap(latest now)` 类不变。 |
| **(b) 仅浮点累加序差异（22）** | `actBuyBnb`, `actSellBnb`, `actNetBnb`, `actTotalBnb`, `actTotalBnb15s`, `actTotalBnb300s`, `actTotalBnb30s`, `actTotalBnb60Ex15`, `actTotalBnb60Ex15Buy`, `actTotalBnb60s`, `actTotalBnb90Ex60`, `actTotalBnb90Ex60Buy`, `actTotalBnb90s`, `actAvgTradeBnb`, `actTradersPerBnb`, `actNewTradersRatio`, `tailBuyBnb4s`, `tailBuyBnb6s`, `splitBuyBnb90`, `splitBuySharePct90`, `tinyBuySharePct60s`, `blkNetBuyRatioPct` | 同事件集/同窗口集合下仅 apply 到达序导致浮点累加 uLP 尾差（及 float→toFixed）；compare 容差 ≤1e-9；rounded-from-float 键避开十进制 tie 或按容差。若尾窗/快照集合本身改变则按优先级归 (c)（如 `tradesNetBuy*`、quietExit 五键）。 |
| **(c) 结构上路径相关（13）** | `tradesNetBuyRatioLongWin`, `tradesNetBuyRatioShortWin`, `tradesNetBuyShortWinBnb`, `quietExitBigBuyers`, `quietExitEndWithSell`, `quietExitLatchHoldPct`, `quietExitOthersBuyBnb`, `quietExitTailBuyBnbEx`, `anchorTickIsBuy`, `buyTickBnb`, `tradedBlkWin30s`, `tradedBlkWin60s`, `priceBackToAlmostLaunch` | 不得断言直推 ≡ 乱序 defer；逐臂录 JS 期望并在 fixture 标 `pathDependent:true`；细分规则见下。 |

- **归类优先级与 (c) 细则**（同一键若表面可归多类，按 `(c)>(b)>(a)` 只取一类；上面表格已展开全部 82 键）：
  1. **(c)1 到达序尾窗**：`tradesNetBuyRatioShortWin`/`tradesNetBuyRatioLongWin`/`tradesNetBuyShortWinBnb` —— JS L8078–8085 取 `Math.max(0, len-M)..len-1`（尾 N 笔按**到达序**）；`_pruneActivityEvents` 也按到达序从头裁、旧行滞留尾部。实测 `netBuyWinTrades=2`，事件 `buy 1.0@1s, buy 0.5@2s, sell 2.0@3s`：直推（到达序 `[B1.0,B0.5,S2]`）尾 2=`[B0.5,S2]` → `ShortWin=-300`、`ShortWinBnb=0.5`（LongWin 全史 `-33.33`）；乱序 apply（sell 先入环 `[S2,B1.0,B0.5]`）尾 2=`[B1.0,B0.5]` → `ShortWin=100`、`ShortWinBnb=1.5`（LongWin 仍 `-33.33`）。**不是浮点容差可吸收的差异**。
  2. **(c)2 quietExit 快照五键**：`quietExitBigBuyers`、`quietExitEndWithSell`、`quietExitLatchHoldPct`、`quietExitOthersBuyBnb`、`quietExitTailBuyBnbEx` 在 quiet 触发瞬间的价格段由 `_snapshotQuietExit(state, ts)` 读取当时已写入的 `_walletEvents`/`_firstBigBuyer`/`_walletNetTokens` **永久定格**；之后 `applyWalletTick` 补喂不会重算。defer 两阶段下若 wallet 段尚未回推/仅部分回推，定格为「当时实际态」（如 latch 未建 → `latchHold=null`、`tailBuyEx` 不剔自买）。实测（QA 参考场景，exit=5.0e-9）：直推 `big/endSell/latchHold/othersBuy/tailBuyEx = 1/1/80/0.1/0.1`；defer（先跑完所有 `processTick(deferWallet:true)` 再 apply 全部 wallet）`= 0/0/null/0/0`；而 `quietExitVsLaunchPct`（11.21）、`quietSpanMs`（71000）、`quietSurgeBuyBnb`（0.45）、`quietSurgeSec`（1）两路一致（价格段取价/累加）。**直推 vs 同序 defer 交错 apply（每 tick process 后立即 apply）也须单独录期望**：当前 tick 的 `_firstBigBuyer`/`_walletNetTokens` 在 defer 排空之前尚未推进，与直推（wallet 段在 quiet 前已跑）可差 1 tick 的 latch/net 状态；`_walletEvents` 则因 `e.ts > hi` 排除当前 tick 而一致。fixture 必须按实际 op 时序分别录制（见 §8.2 `fa-t4b-quietexit-001`）。
  3. **(c)3 无坐标 tick 锚**：`anchorTickIsBuy`/`buyTickBnb` 按 `(ts, bn, li)` 定序，**坐标完整时终态与到达序无关**（`_test_anchor_tick_chain_order` B1/B2 证明；此时等价 (a)）；`bn`/`li` 缺失或非有效数时（`eb/el = -Infinity`）完全同位按到达序后入环者胜，故整键按优先级归 (c)。
  4. **(c)4 事件级 as-of（正交于类表）**：如上 §2.5「emit 的 now」——deferred `applyWalletTick` 的 emit 用旧 `tick.timestamp`，`events` 里每个 now 型键按该事件真实 JS 输出对拍；不得要求与最后一次 `buildFactorMap(latest now)` 相同（最终 build 类仍按上表）。
  5. **(c)5 `_actBlockTs` 裁剪边界**：`tradedBlkWin30s`/`tradedBlkWin60s` 写点 `size > 64` 时 cutoff=`Math.max(tick.timestamp, state.lastTickAt || 0)-60000`，直推时 `state.lastTickAt` 尚为上一 tick、defer 应用时已是当前/最新 → 在 64 块裁剪边界可能差 1 tick 的保留集合；无裁剪边界时计数等价 (a)，整键按优先级归 (c)，fixture 测边界时直推/defer 分别录期望。
  6. **(c)6 外部锚状态**：`priceBackToAlmostLaunch` 依赖模块级 `_cheatGatePriceAnchor` 与 `factors.currentVsLaunchPct`（T4b 默认 null / helper 注入；T4h 接线 full build）；值随锚写入/重锚/当前价构建时点变化，逐次 build 录 JS 期望。
- **锚 tick 定序**：见 (c)3 与 §4.1 #25/#26。

---

## 3. `TokenState` 字段与写点（T4b）

> T4a §3.3 已初始化全部字段；T4b **不新增 state 字段**（模块级 `_cheatGatePriceAnchor` 由 **T4b 实现/持有**锚 API；T4h 只接线 full build 的 `currentVsLaunchPct`）。下表列出 T4b 写/读的关键字段、初值与归属。

| 字段 | 初值（`_createEmptyState`） | T4b 写/读点 | 备注 |
|---|---|---|---|
| `lastTickAt` | `null` | T4a 写（L3179 Math.max）；T4b 读（quiet/burst/gap/idle） | quiet/burst 在更新**前**读 |
| `firstTickAt` | `null` | T4a 写；T4b 不读 | — |
| `firstBlockNumber` | `null` | T4a 写；T4b 不读 | — |
| `lastSubstantialTickAt` | `null` | T4b 写 L3215；读输出 | 默认阈值 0.01 时构造器已 `setSubstantialTickBnb(0.01)` |
| `_recentCumBnb` | 惰性 `undefined`（Rust `Option<f64>=None`） | T4b 写 L3208–3218 | `_recentCumBnb \|\| 0` 语义 |
| `_recentCumStartTs` | 惰性 `undefined`（Rust `Option<i64>=None`） | T4b 写 L3208–3218 | `!= null` 判定 |
| `_recentTicks` | `[]` | T4b push L3101；T4a prune 函数 L6237 调用点 T4b | 元素 `{ts,isBuy,bnb,priceBnb,priceReliable,blockNumber}` |
| `_activityEvents` | `[]` | T4b 钱包段 push L4090；T4b `_pruneActivityEvents` L4128 | 元素 `{ts,w,buy,bnb,bn,li}`（bn/li 原始 tick 值） |
| `_blkFlow` | `new Map()` | T4b 钱包段 L4095–4102；读 `_blkNetBuyRatioPct` | `IndexMap<i64, {b,s}>` |
| `_blkFlowMax` | `-1` | T4b 钱包段 L4098 | 单调 max |
| `_actBlockTs` | `null`（惰性 Map） | T4b 钱包段 L4109–4116；读 `_tradedBlkWin*` | `Option<IndexMap<i64, i64>>` |
| `_walletFirstSeenTs` | `new Map()` | T4b 钱包段 L4119–4124；读 `_activityFactors` | 全史不裁，min 语义 |
| `_blockGapRing` | `[]` | T4b processTick L2505–2515 | 上限 64 shift；T4e `blockGapLe1Pct*` 读 |
| `_blockGapLast` | `null` | T4b L2514 | 上一 tick 块号（含乱序覆盖） |
| `_lastTickGapBlocks` | `null` | T4b L2512 | `prevTickGapBlocks` |
| `_lastTickGapSec` | `null` | T4b L3187 | `prevTickGapSec` |
| `_maxTickGapSec` | `null` | T4b L3190 | 全史 max |
| `_maxTickGapAfter20TradesSec` | `null` | T4b L3192–3194 | 仅空窗前 `tradeCount-1 > 20` |
| `_lastLongTickGapEndAt` | `null` | T4b L3197 | `gapSec >= 300` |
| `_quietSpanMs` | `0` | T4b L3134 | ms |
| `_quietSurgeStartTs` | `null` | T4b L3135 | ts |
| `_quietSurgeBuyBnb` | `0` | T4b L3136/L3151 | 每 tick 清零后本笔计入 |
| `_quietSurgeSellBnb` | `0` | T4b L3137/L3152 | 同上 |
| `_quietExitPriceBnb` | `null` | T4b L3141 | 出口行仅可靠价，否则 null 覆盖 |
| `_quietExitSnap` | `null` | T4b L3146；`_snapshotQuietExit` L6988 | 元素 `{big,tailBuyEx,endSell,latchHold,othersBuy}` |
| `_burstStallMs` | `0` | T4b L3161 | ms ≥30000 |
| `_burstWaveStartTs` | `null` | T4b L3162 | ts |
| `_burstWaveBuyBnb/_burstWaveSellBnb/_burstWaveBuyN` | `0/0/0` | T4b L3163–3173 | 每波清零 |
| `_relPriceTrend` | `[]` | T4b push L2861；prune L2889/6467 | 可靠价 `{ts,price,blk}`；T4c/T4g 也读/写（见 §1.3） |
| `_relPriceTrendLastPruned` | `null` | T4b `_pruneRelPriceTrend` L6478 | `{ts,price}`（T4c `windowFloorStats` 读） |
| `_max5sRisePct` | `0` | T4b L2886 | 比例（0.5=50%），输出 ×100 |
| `_max10sDropPct` | `0` | T4b L2888 | 百分数（36=36%），输出原值 |
| `_curBlock` | `null` | T4b L3071 | 块链当前块号 |
| `_curBlockClose` / `_curBlockHigh` | `null`/`null` | T4b L3072–3083 | 可靠价块收盘/块内高 |
| `_prevBlockClose` | `null` | T4b L3063 | 相邻对结算基准 |
| `_maxBlockDropPct` | `null` | T4b L3040/L3083 | **raw 未舍入** |
| `_maxBlockRisePct` | `null` | T4b L3052 | raw，发射时 toFixed(2) |
| `_blockRiseRing` | `[]` | T4b L3054/L3058–3061 | `{ts,pct}`，结算时刻 ts |
| `_blockCloseRing` | `[]` | T4b L3066–3069 | 最近 ≤4 已闭合收盘 |
| `totalRouterBuyBnb` / `gmgnRouterBuyBnb` | `0`/`0` | T4b L2602/L2607 | 全史买腿累计 |
| `_firstBuyPriceBnb` | `0` | T4a 写；T4b `quietExitVsLaunchPct` 读 | T4a |
| `_perTokenLaunch()` | — | T4a；T4b quietExit/floor 读 | `richer-core::launch_price` |
| `_walletEvents` | `[]` | **T4b 写**（JS L3766–3772 / Rust `wallet.rs`；Lead 签）；T4d/T4f/`_snapshotQuietExit` 只读 | T4b 负责写点 |
| `_firstBigBuyer` | `null` | **T4b 写**（JS L3879–3881 / Rust `wallet.rs`；Lead 签）；T4d/T4f/快照只读 | latch `{wallet,tokens}` |
| `_walletNetTokens` | `new Map()` | T4a 写；T4b `latchHold` 读 | — |
| `_positions` / `_lastPositionKey` | `Map()`/`null` | T4f 生产写；**T4b 定义最小 `PositionSeed{buyTime}` 种子类型/读取**，fixture 经 `patchTokenState` 种（§8.6 Q4） | 无仓→`_rsBuyTs=0`；Rust `state.rs` 占位 `Vec<()>` 换 `IndexMap<String, PositionSeed>`，`encode` 支持 `_positions`/`_lastPositionKey` |
| `_cheatGatePriceAnchor`（模块级） | `null` | **T4b 实现锚 API 写（mark/get/clear，lowercase 写/raw 读）**；T4b `priceBackToAlmostLaunch` 读；T4h 接线 full build | 见 §5.15；内部锚 `minVsLaunch: Option<f64>` |

---

## 4. 82 键逐键规格

> 公共约定：`now` = `buildFactorMap(token, now)` 入参的 as-of 毫秒；`state` 为 TokenState；`fp` 为合并后的 factorParams；`to2(x)=parseFloat(x.toFixed(2))`、`to4(x)=parseFloat(x.toFixed(4))`（走 `jsnum`）；“全场”指 `_activityEvents` 当前保留数组（到达序；裁剪见 §5.3）。未特别说明时，完整路径 `_need*` 恒真；`buildTriggerFactorMap(neededKeys≠null)` 的占位见 §4.5。

### 4.1 活跃度滑窗 / 锚 / 拆单 / 尾窗（31 键）

| # | 键 | 类型/单位 | 公式（含舍入） | 依赖 state / 写点 | 窗口 / 时机 | null/边界/fail-closed | 最小数值例（JS 实测） | 测试锚 |
|---:|---|---|---|---|---|---|---|---|
| 1 | `actAvgTradeBnb` | number BNB/笔\|null | `_needSet && trades>0 ? to4((buyBnb+sellBnb)/trades) : null` | `_activityEvents`；钱包段写 | 10s 窗 `[now-fp.activityWinMs, ∞)`；无上界；`_needSet` 需含相关键 | 无交易/`trades=0`→null；有量零钱包仍算笔均；`trades` 含 wallet null 行 | 3 笔合计 0.0999 → `0.0333`；空→`null` | `_test_uptrend_cognition_factors` D1–D5 |
| 2 | `actBuyBnb` | number BNB | 10s 窗内 `e.buy` 的 `Σe.bnb`（raw，不滤 priceReliable/chainLate/尘） | 同上 | 同 #1；`e.ts >= now-activityWinMs`（闭下界，无上界） | 空窗/无买→`0`（有证据零值）；NaN/负 bnb 按 `\|\|0`/原值累加；wallet null 照计 | buy .5+.3+.9+.2 → `1.9` | `_test_activity_window_factors` A1/A2, B1, L1 |
| 3 | `actBuyers` | integer | `_needSet ? buyers.size : 0`；`buyers` 为窗内 `e.buy` 且 `e.w!==null` 的独立钱包数 | 同上 | 同 #1 | `_needSet=false`→0；空→0；wallet null 不计人 | A 例 wA,wB → `2` | `_test_activity_window_factors` A6 |
| 4 | `actNetBnb` | number BNB | `buyBnb - sellBnb`（raw） | 同上 | 同 #1 | 可负；空→0 | 1.9−0.5 → `1.4` | `_test_activity_window_factors` A3 |
| 5 | `actNewTraders` | integer | `_needSet ? newTraders : 0`；遍历窗内事件，按 `!traders.has(w)` 首次遇到且 `state._walletFirstSeenTs.get(w) >= cutoff` 计 1，随后 `traders.add(w)` | `_activityEvents`、`_walletFirstSeenTs`（钱包段 min 写 L4119–4124） | 同 #1；cutoff=`now-activityWinMs`；`firstSeen` 全史 min | firstSeen 缺失(undefined) `>=cutoff` 为 false 不计；per-wallet 恰一次；wallet null 不计；空→0 | 3 钱包首见窗内 → `3`；先喂 T2 再回推更早 T1 → firstSeen=T1（窗外）→ `0` | `_test_activity_window_factors` A8/A9, D1/D2 |
| 6 | `actNewTradersRatio` | number %\|null | `_needSet && traders.size>0 ? to2(newTraders/traders.size*100) : null` | 同上 | 同 #1 | 无独立钱包→null；有量零钱包→null；空→null | 2 钱包 1 新 → `50` | `_test_uptrend_cognition_factors` D2/D3 |
| 7 | `actSellBnb` | number BNB | 10s 窗内 `!e.buy` 的 Σe.bnb（raw） | 同上 | 同 #1 | 空→0 | 0.4+0.1 → `0.5` | `_test_activity_window_factors` A2 |
| 8 | `actSellers` | integer | `_needSet ? sellers.size : 0`；窗内 `!e.buy && e.w!==null` 独立钱包 | 同上 | 同 #1 | 同 #3 | wA,wC → `2` | `_test_activity_window_factors` A7 |
| 9 | `actTotalBnb` | number BNB | `buyBnb + sellBnb`（raw） | 同上 | 同 #1 | 空→0；恒等 `actBuyBnb+actSellBnb` | 0.7+0.2 → `0.9` | `_test_activity_window_factors` L1–L3 |
| 10 | `actTotalBnb15s` | number BNB | `t15`：全事件（不论 `_needSet`）`e.ts >= now-15000` 的 Σe.bnb（买+卖） | `_activityEvents` | `[now-15000, ∞)`，无上界；边界 now-15000 计入、-15001 不计 | 空→0；不受 activityWinMs 覆盖影响；穿越 `_needSet=false` 仍算 | 恰 now-15000 的 0.5 + 0.3 → `0.8` | `_test_activity_window_multi` A1/B1 |
| 11 | `actTotalBnb300s` | number BNB | `t300`：`e.ts >= now-300000` 的 Σe.bnb（买+卖） | 同上 | `[now-300000, ∞)`；闭下界 | now-300001 不计；空→0；裁剪须保留 300s 窗（`activityWinLongMs`） | 5.5（排除 -300001 的 9.0） | `_test_activity_window_multi` A4/A5/D1 |
| 12 | `actTotalBnb30s` | number BNB | `t30`：`e.ts >= now-30000` 的 Σe.bnb | 同上 | `[now-30000, ∞)` | 空→0 | 1.5（0.8+0.7） | `_test_activity_window_multi` A2 |
| 13 | `actTotalBnb60Ex15` | number BNB | `t60 - t15`（raw 减法；`t60` 为 `e.ts >= now-60000` 买+卖和） | 同上 | 段 `[now-60000, now-15000)` 的差额实现（`t60` 含 15s 内） | 可 0；空→0；边界恰 -60000 同进 t60/t90（见 #16） | t60=0.9,t15=0.4 → `0.5`；恰 -60s 买 0.08 → `0.58` | `_test_activity_window_multi` F1/F3 |
| 14 | `actTotalBnb60Ex15Buy` | number BNB | `t60Buy - t15Buy`，`t60Buy/t15Buy` 仅累 `e.buy` 的 e.bnb | 同上 | 同 #13 | 卖不计；空→0 | t60Buy=.7,t15Buy=.4 → `0.3`；+0.08 → `0.38` | `_test_activity_window_multi` F2b/F3 |
| 15 | `actTotalBnb60s` | number BNB | `t60`：`e.ts >= now-60000` 的 Σe.bnb（买+卖） | 同上 | `[now-60000, ∞)` | 空→0 | 0.8+1.5+0.3? 按 A 例 `2.6` | `_test_activity_window_multi` A3 |
| 16 | `actTotalBnb90Ex60` | number BNB | `t90 - t60`，`t90` 为 `e.ts >= now-90000` 买+卖和 | 同上 | `[now-90000, now-60000)` 差额 | 恰 -90000 计入 t90；-90001 不计；空→0；**不在 subset fast list**（fallback 完整/needed 路径） | t90=1.0,t60=0.9 → `0.1`；恰 -60s 不影响该键 | `_test_activity_window_multi` F2/F3, A5b |
| 17 | `actTotalBnb90Ex60Buy` | number BNB | `t90Buy - t60Buy`，仅买累加 | 同上 | 同 #16 | 空→0；卖不计 | t90Buy=.8,t60Buy=.7 → `0.1` | `_test_activity_window_multi` F2c/F3 |
| 18 | `actTotalBnb90s` | number BNB | `t90`：`e.ts >= now-90000` 的 Σe.bnb（买+卖） | 同上 | `[now-90000, ∞)` | 空→0；恰 -90000 计入 | `3.5`（A 例） | `_test_activity_window_multi` A3b/A5b |
| 19 | `actTraders` | integer | `_needSet ? traders.size : 0`；窗内所有非 null `e.w`（买/卖皆计） | 同上 | 同 #1 | `_needSet=false`→0；空→0；wallet null 不计 | 3 钱包 → `3` | `_test_activity_window_factors` A5/B1 |
| 20 | `actTradersPerBnb` | number 钱包/BNB\|null | `_needSet && (buyBnb+sellBnb)>=0.05 ? to2(traders.size/(buyBnb+sellBnb)) : null` | 同上 | 同 #1；阈值常量 `ACT_DENSITY_MIN_BNB=0.05` | 总量<0.05/0/负→null；有量零独立钱包→`0`；恰 0.05 出值 | 2 钱包/0.0999 → `20.02`；0.0499→`null`；null-wallet 0.1→`0` | `_test_uptrend_cognition_factors` D1–D5 |
| 21 | `actTrades` | integer | `_needSet ? trades : 0`；窗内 `e.ts >= cutoff` 事件笔数（含 wallet null 行） | 同上 | 同 #1 | `_needSet=false`→0；空→0；非 buy 也计 | 6 笔 → `6`；窗内 2 → `2` | `_test_activity_window_factors` A4/B1/F1 |
| 22 | `actTradesPerSec` | number 笔/秒 | `_needSet && fp.activityWinMs>0 ? to4(trades*1000/fp.activityWinMs) : 0` | 同上 + `fp.activityWinMs` | 与 activityWinMs 同窗（缺省 10s） | activityWinMs<=0→0；空窗→0；按窗长换算 | 15 笔/10s → `1.5`；14→`1.4`；activityWinMs=2000,4 笔→`2` | `_test_mm_late_type` A1 |
| 23 | `actTradesPerSec30s` | number 笔/秒 | `_needSet ? to4(t30Trades*1000/30000) : 0`；`t30Trades` 为 `e.ts >= now-30000` 的所有事件笔数（独立于 `_needSet` 累加，不受 `activityWinMs` 影响） | 同上 | `[now-30000, ∞)` | `_needSet=false`→0；空→0；恰 30s 边界计入 | 20 笔→`0.6667`；45 笔→`1.5`；空→`0` | `_test_mm_late_type` A1b |
| 24 | `anchor15sMaxBuyBnb` | number BNB | 遍历全事件：`if (e.buy && e.ts >= now-15000 && e.bnb > t15MaxBuy) t15MaxBuy = e.bnb`；初始 0 | `_activityEvents` | 固定 15s 窗 `[now-15000, ∞)`；无上界；独立于 `_needSet` | 无买/全≤0→0（有证据零值）；负/NaN 不更新；`e.bnb > max` 严格 | 0.05/0.08/卖0.1 → `0.08` | `_test_activity_window_multi` A+1/A+4/A+5 |
| 25 | `anchorTickIsBuy` | integer 0\|1 | 全事件中按 `(ts, bn, li)` 选“最新”：`e.ts > maxTsSeen \|\| (e.ts === maxTsSeen && (eb > anchorBlk \|\| (eb === anchorBlk && el >= anchorLog)))`，其中 `eb=Number.isFinite(e.bn)?e.bn:-Infinity`、`el=Number.isFinite(e.li)?e.li:-Infinity`；命中时 `maxTsBuy = e.buy?1:0`。无事件→0 | `_activityEvents`（含 bn/li 原始值） | 全环（不限时间窗）；ts 最大→同秒块号大→同块 logIndex 大（`>=` 使完全同位后入环者胜）；无坐标行不抢有坐标行 | 无行→`0`（fail-closed）；同秒同块同 li 后到者胜；字符串坐标被 `Number.isFinite` 判否（fixture 别喂字符串） | 同秒买(131253818,154)→卖(131253819,144) → `0`；卖 li5→买 li9 同块 → `1`；同秒无坐标买→卖 → `0` | `_test_anchor_tick_chain_order` A1–A11, B1/B2；`_test_fourmeme_fa_factors` |
| 26 | `buyTickBnb` | number BNB\|null | 与 #25 同一锚行：`maxTsBuy===1 ? (Number.isFinite(e.bnb) && e.bnb>0 ? e.bnb : null) : null`；即锚为买时原值 `e.bnb`（不舍入），否则 null | 同上 | 同 #25 | 无行→null；锚为卖→null；锚为买但 bnb=0/缺/NaN/负→null；原值不 toFixed | 买 0.09995 锚 → `0.09995`；买 0.1 → `0.1`；买 0 bnb → `null`；完全同位买→卖 → `null` | `_test_early_pullback_hold_refined_factors` G1/G2 |
| 27 | `tailBuyBnb4s` | number BNB | 遍历全事件 `if (e.buy && e.ts >= now-4000) tailBuy4s += e.bnb`；`to4` | `_activityEvents` | 固定 4s 窗 `[now-4000, ∞)`；无上界；独立 `_needSet` | 无买→0；恰 now-4000 计入；未来 ts 计入；只计买 | now=04.3s，最近买单在 00s → 0；ts>=now-4s 的买单合计 | `_test_mm_tail_quiet_arm` D1 |
| 28 | `tailBuyBnb6s` | number BNB | 同 #27 但 `now-6000`；`to4` | 同上 | 固定 6s 窗 `[now-6000, ∞)`；无上界 | 同 #27 | 案源帧 `0.1033` | `_test_mm_tail_quiet_arm` D1 |
| 29 | `splitBuyBnb90` | number BNB | 第二遍扫 `_activityEvents`：对 `e.ts >= now-90000 && e.buy && e.w!==null` 按 `e.w` 聚 `{n,bnb}`；对 `n >= SPLIT_BUY_MIN_N(3)` 的钱包累 `c.bnb` 并计 wallets；输出 `to4(splitBuyBnb90)` | `_activityEvents`；`SPLIT_BUY_MIN_N=3` | 90s 窗 `[now-90000, ∞)`；闭下界；仅 `_needSplit` 时计算（否则 0） | 无达标钱包→0；sender 未解析(null wallet)不计；卖不计；与 activityWinMs 无关 | w2 3 笔×0.1=0.3，w1 2 笔不计 → `0.3`；零买→`0` | `_test_split_buy_arm` A1–A5 |
| 30 | `splitBuySharePct90` | number %\|null | `_needSplit && t90Buy>0 ? to2(splitBuyBnb90/t90Buy*100) : null` | 同上；`t90Buy` 为 #17 分子来源（90s 买额和） | 同 #29 | 90s 内无买→null fail-closed；达标钱包 0 但 t90Buy>0→`0`；分母含未达标钱包买额 | 拆单 0.3 / 总买 1.0 → `30`；窗内仅卖→`null`；w2仅 → `50` | `_test_split_buy_arm` A1/A4/A5 |
| 31 | `splitBuyWallets90` | integer | 达标钱包数（`n>=3` 且 buy、非 null wallet） | 同上 | 同 #29 | 无达标→0；空→0 | w1×3 达标、w2×2 不达标 → `1` | `_test_split_buy_arm` A1/A2/A3 |

### 4.2 小额/涌入/净买/路由/静默 quiet/burst/断流块窗（33 键，编号 32–64）

| # | 键 | 类型/单位 | 公式（含舍入） | 依赖 state / 写点 | 窗口 / 时机 | null/边界/fail-closed | 最小数值例（JS 实测） | 测试锚 |
|---:|---|---|---|---|---|---|---|---|
| 32 | `quietExitBigBuyers` | integer\|null | `state._quietExitSnap ? snap.big : null`；snap 在 quiet 触发时由 `_snapshotQuietExit`: 活跃窗 `[出口ts - fp.quietExitActiveWinMs(600000), hi]` 内买单按钱包累计 `buyByW`，`b >= fp.firstBigBuyerMinBnb(0.3)` 的钱包数 | `_quietExitSnap`（quiet 写 L3146）；`_walletEvents`（T4b）；`_firstBigBuyer`（T4b）；`fp.quietExitActiveWinMs/firstBigBuyerMinBnb` | 快照**在 quiet 触发瞬间的价格段定格**、之后 `applyWalletTick` 不重算（`now` 不改变）；`hi=触发前 lastTickAt`；仅 `e.ts <= hi` | 从未 quiet→null；窗内无大买→0（saved snap.big=0，非 null）；snap 存在但 `_walletEvents` 为空→0；defer 时 wallet 段未回推可定格旧态（§2.5 c2） | 大户买0.5、小户0.1、卖潮后静默71s → `1`；第二大户0.6 → `2`；defer-all 同场景→`0` | `_test_signal_source_factors` J（4 键之一，非 OthersBuyBnb）；`fa-t4b-quietexit-001` |
| 33 | `quietExitEndWithSell` | integer 0\|1\|null | `snap.endSell`：对 `_walletEvents` 中 `e.ts<=hi` 的全部事件取 `lastBuyTs/lastSellTs`（`e.buy? max ts : max ts`），`lastSellTs!==null && (lastBuyTs===null \|\| lastSellTs > lastBuyTs) ? 1 : 0` | 同上 | 同 #32；用全 `_walletEvents`（不仅活跃/尾窗）；定格后不重算 | 从未 quiet→null；无卖事件→0；买卖同 ts→0（严格 `>`）；defer 时 wallet 段未回推可定格 0（§2.5 c2） | 大户买1s→小户买2s→卖3s→大户卖4s→71s静默 → `1`；卖后跟进买 → `0`；从未 quiet→`null`；defer-all→`0` | `_test_signal_source_factors` J（4 键之一）；`fa-t4b-quietexit-001` |
| 34 | `quietExitLatchHoldPct` | number %\|null | `snap.latchHold`：若 `state._firstBigBuyer && tokens>0`，`Math.round(((walletNetTokens.get(wallet)\|\|0)/tokens)*10000)/100`；否则 null | `_walletEvents`/`_firstBigBuyer`/`_walletNetTokens` | 同 #32（在出口时刻定格；latch/netTokens 为当时态） | 从未 quiet→null；snap 存在但 latch 未建或 tokens<=0→null；无净持仓→`0`；可 >100/负；defer 未回推 latch → null | 大户首买 800k tokens，出口时净 640k → `80`；无 latch→`null`；defer-all→`null` | `_test_signal_source_factors` J（4 键之一）；`fa-t4b-quietexit-001` |
| 35 | `quietExitOthersBuyBnb` | number BNB\|null | `snap.othersBuy`：活跃窗 `[出口ts-600000, hi]` 内买单中 `w !== latchW` 的钱包累计和，`Math.round(sum*10000)/10000` | 同上 | 同 #32（定格不重算） | 从未 quiet→null；无他人买→0；latch 未建(latchW=null)时所有买单计入；defer 可定格 0 | 大户0.5(自买) + 小户0.1 → `0.1`；defer-all→`0` | **无 JS 单测断言本键输出**（`_test_signal_source_factors` J 只断言 big/tailBuyEx/endSell/latchHold + surgeSell；`_test_fourmeme_fa_factors` 仅键白名单）；首个真值断言=`fa-t4b-quietexit-001`（建议 JS 侧补最小断言） |
| 36 | `quietExitTailBuyBnbEx` | number BNB\|null | `snap.tailBuyEx`：尾窗 `[出口ts-fp.quietExitTailWinMs(180000), hi]` 内 `e.buy && e.w!==latchW` 的 Σe.bnb，`Math.round(sum*10000)/10000` | 同上 | 同 #32；尾窗 180s；定格不重算 | 从未 quiet→null；无（剔除自买后）→0；负/0 bnb 事件不会入 `_walletEvents`（push 需 bnb>0）；defer 未回推→0 | 大户买0.5@1s+小户0.1@2s → `0.1`；200s 出口时开盘买落尾窗外→`0`；卖后跟进 0.25→`0.25`；defer-all→`0` | `_test_signal_source_factors` J（4 键之一）；`fa-t4b-quietexit-001` |
| 37 | `quietExitVsLaunchPct` | number %\|null | `state._quietExitPriceBnb > 0` 时 `floor = _floorLaunchPriceBnb(_perTokenLaunch(state), state._firstBuyPriceBnb)`；`floor>0 ? to2(100*(exitPrice/floor-1)) : null` | `_quietExitPriceBnb`（quiet 写 L3141）；`_perTokenLaunch`/`_firstBuyPriceBnb`（T4a） | 最近静默段出口行（=触发 quiet gap 的那笔 tick，仅其 `priceReliable && price>0` 时写，否则 null 覆盖） | 从未 quiet→null；出口行不可靠/尘→null（即使 span 定格）；**`floor == null` 或 `floor <= 0` → null**：`floor == null` 当 `_perTokenLaunch(state)` 非正/null（`platform=null`/未知/gang 且 `state.launchPriceBnb<=0`；`_resolveLaunchPriceBnb` 仅 fourmeme/flap 常量）——**`_firstBuyPriceBnb>0` 不能单独成锚**（它只是 floor 第二参，`_floorLaunchPriceBnb(null, firstBuy)` 仍返回 null，实测 `platform=null`+首买5e-9+出口4.7e-9→null）；注入 `launchPriceBnb>0` 才产生分母；分母刻意不含 `_minRelPriceBnb`（T170b） | fourmeme 平台首买5e-9 出口4.7e-9 → floor=4.496e-9 → **`4.53`**（`parseFloat((100*(4.7e-9/CONST-1)).toFixed(2))`；上游 `_test_signal_source_factors.cjs:298` 标题旧标签误写 4.54，断言表达式即 4.53）；低开首买4e-9、砸3.5e-9后出口4.2e-9 → `5.00`（滚动最低不垫低）；出口尘 tick→`null`；`platform=null`+首买5e-9→`null`；`platform=null`+`launchPriceBnb>0` 注入→按 min(launchPriceBnb,firstBuy) 出值 | `_test_signal_source_factors` I（含源码锁/平台缺/二次覆盖；标题 4.54 陈旧）；`fa-t4b-quietexit-001`（未知平台+首买价非零 null、launchPriceBnb 注入） |
| 38 | `quietSpanMs` | number ms | `state._quietSpanMs`（最近一次完成的静默段长度 = `ts - lastTickAt`） | `_quietSpanMs`（写 L3134） | 每 tick 在 `lastTickAt` 更新前判 `lastTickAt!==null && ts-lastTickAt >= fp.quietThresholdMs(60000)`；不达标不覆盖；默认正阈值下链序旧 tick `ts-prev<0` 不触发 | 初 `0`（无静默证据，非 null）；默认阈值>0 时值域 `{0}∪[threshold,∞)`；**`quietThresholdMs` 可覆盖为 0/负：判定为 `gap >= threshold`，故负 gap 也可触发**（实测 `quietThresholdMs=-10000`，先喂 T0+100s 再喂旧 tick T0+95s：`-5000 >= -10000` → 触发，`_quietSpanMs=-5000`，`_quietExitPriceBnb` 取旧 tick，`_quietExitSnap` 创建且因 `e.ts<=hi`（hi=触发前 lastTickAt=T0+100s）旧 tick 与前事件都纳入快照；负 gap 仅在 threshold>0 才被挡） | gap 59999→`0`；gap 60000→`60000`；二次 80s →`80000`；小 gap 1000 不覆盖→`60000`；负阈值旧 tick→`-5000`（snap 创建） | `_test_signal_source_factors` D（quietSpanMs/quietSurgeBuyBnb/quietSurgeSec 三键）；`_test_burst_wave_factors` B；`fa-t4b-quiet-burst-001`（含负阈值 quirk） |
| 39 | `quietSurgeBuyBnb` | number BNB | `state._quietSurgeBuyBnb`（当前 quiet 波累计买 BNB） | `_quietSurgeBuyBnb`（写 L3136/L3151） | quiet 段触发时清零，随后当前 tick 满足 `ts >= quietSurgeStartTs` 即计入（买加，卖不计）；后续 tick 持续累加直到下次 quiet 触发清零；从未触发 quiet→恒 0 | 从未静默→`0`（不累加，即使有买）；旧行 `ts < startTs` 不计入（ts guard）；卖不进入本键 | 首笔0.5，60s后买0.4 → `0.4`；波内再买0.25卖0.1 → `0.65`；旧行5.0 (ts<start) 不计→`0.4` | `_test_signal_source_factors` D/J |
| 40 | `quietSurgeSec` | number 秒\|null | `_quietSurgeStartTs !== null ? Math.max(0,(now-_quietSurgeStartTs)/1000) : null` | `_quietSurgeStartTs`（写 L3135） | 波起点→as-of now；`now` 入参推进（回测虚拟钟）；不进裁剪 | 从未开波→null；触发当刻 `now==start` → `0`；`now<start` 钳 0；无舍入 | 触发在 T0+61s、now=T0+70s → `9`；初始→`null`；now=触发ts → `0` | `_test_signal_source_factors` D |
| 41 | `quietSurgeSellBnb` | number BNB | `state._quietSurgeSellBnb`（波内卖 BNB 累计，与买共用 `ts>=startTs` guard） | `_quietSurgeSellBnb`（写 L3137/L3152） | 同 #39 | 从未静默→0；卖不计入买/BuyN；旧行不计；新 quiet 清零重开 | ZEC 形状同 slot 买0.51卖0.5084 → `0.5084` | `_test_signal_source_factors` J（surgeSell） |
| 42 | `burstStallMs` | number ms | `state._burstStallMs`（最近一次 ≥30000ms 静默段长度） | `_burstStallMs`（写 L3161） | 每 tick 在 lastTickAt 更新前判 `lastTickAt!==null && ts-lastTickAt >= BURST_STALL_GAP_MS(30000)`；短 gap 不覆盖 | 初 `0`（无静默证据）；阈值固定 30000（不受 quietThresholdMs 影响）；`{0}∪[30000,∞)` | gap 29999→`0`；恰30000→`30000`；二次41s→`41000`；3s短gap不覆盖→`41000` | `_test_burst_wave_factors` A/B/C |
| 43 | `burstWaveBuyBnb` | number BNB | `state._burstWaveBuyBnb`（burst 波累计买） | `_burstWaveBuyBnb`（写 L3163/L3169） | 触发 ≥30s gap 时清零并置 startTs=ts，随后本笔买计入；后续买持续累加至下次 burst gap；从未 burst→恒 0 | 从未静默→0（不累加）；ts<startTs 旧行不计；卖不计入本键 | 首笔0.1，40s后买0.1 → `0.1`；波内再买0.08、卖0.3 → 买 `0.18` | `_test_burst_wave_factors` A3/A4/A6/B1/B2 |
| 44 | `burstWaveBuyN` | integer | `state._burstWaveBuyN`（burst 波买笔数；每买 tick +1 不论 bnb） | `_burstWaveBuyN`（写 L3165/L3170） | 同 #43 | 从未静默→0；卖不加；新波清零 | 买0.12+买0.1+卖0.3+买0.08 → `3`；旧行不计 | `_test_burst_wave_factors` A3/A4/C1 |
| 45 | `burstWaveSec` | number 秒\|null | `_burstWaveStartTs !== null ? Math.max(0,(now-_burstWaveStartTs)/1000) : null` | `_burstWaveStartTs`（写 L3162） | 波起点→now；as-of 入参；不进裁剪 | 从未开波→null；触发当刻 0；now 可推进任意大 | 开波 t2、now=t2+4000 → `4`；now=t2+30000 → `30`；初始→`null` | `_test_burst_wave_factors` A3–A5 |
| 46 | `burstWaveSellBnb` | number BNB | `state._burstWaveSellBnb`（burst 波累计卖） | `_burstWaveSellBnb`（写 L3164/L3172） | 同 #43 | 从未静默→0；新波清零；旧行不计 | 波内卖0.3 → `0.3`；新波后卖0 → `0` | `_test_burst_wave_factors` A4/A6 |
| 47 | `idleSecSinceLastSubstantialTick` | number 秒\|null | `state.lastSubstantialTickAt !== null ? Math.max((now-state.lastSubstantialTickAt)/1000, 0) : null` | `lastSubstantialTickAt`（写 L3206–3220）；`_substantialTickBnb`（构造默认 `fp.substantialTickBnb=0.01`，`setSubstantialTickBnb` 非法→null 关） | 足额水位：阈值非 null 时每 tick（价格段，所有 tick 含 defer/chainLate）累计 `_recentCumBnb += bnbAmount`（买+卖）；若 `ts - _recentCumStartTs > 55000`（严格 >）先清零并 `startTs=ts`；首次设 startTs；累计 `>= threshold` 时 `lastSubstantialTickAt = null?ts:Math.max(old,ts)` 并清零累计、startTs=ts；`now` 为 as-of | 阈值 null/非法→水位恒 null（未注入前已累计? JS 构造器默认 0.01 非 null；`setSubstantialTickBnb(null/0/负/NaN/Inf)` 关闭但不清旧水位）；从未达标→null；`now<水位`钳 0；无舍入；负 bnb 会减少累计 | 阈值 1：t+1s 买0.4（未达，cum=0.4）→ t+2s 买0.7 → 累计1.1≥1 推水位 t+2s、cum 清零；now=t+2.5s → `0.5`；默认阈值0.01：首笔0.3 即推水位 | **`_test_stall_sell_leg.cjs` B 段为专门 FA 单测**（B1a–B1d/B2a/B2b L116–149：0.01 恰线/卖向/两笔 0.006 累计/探针收键）；新 fixture `fa-t4b-substantial-001` 只补 55s 窗、`setSubstantialTickBnb` 关闭、`Math.max` 防回拨 |
| 48 | `idleSecSinceLastTick` | number 秒\|null | `state.lastTickAt !== null ? Math.max((now-state.lastTickAt)/1000, 0) : null` | `lastTickAt`（T4a 写 L3179 Math.max） | 读时按 `now` 现算；`lastTickAt` 只增（防回拨） | 无 tick/未注册后无 tick→null；`now<lastTickAt`→0；无舍入；`lastTickAt` 可由早于 now 的 tick 设置 → 大于 0 | 末 tick T0，now=T0+5s → `5`；now=T0+200s → `200`；无 tick `null` | `_test_fourmeme_fa_factors` scenarioIdle |
| 49 | `maxTickGapAfter20TradesSec` | number 秒\|null | 全史单调 max：在 `_prevTickAt!==null && ts>_prevTickAt` 时 `gapSec=(ts-prev)/1000`；若 `(state.tradeCount-1) > 20` 且（max===null 或 gap>max）→ max=gapSec；输出 `parseFloat(max.toFixed(2))` | `_maxTickGapAfter20TradesSec`（写 L3192–3194）；`tradeCount`（T4a 在 tick 顶部 +1） | gap 统计点：`lastTickAt` 更新后；只计严格 ts 增长；空窗开始前累计交易 `tradeCount-1 > 20`（≥21 笔）才计 | 前 20 笔空窗不计；无→null；严格 `>20`（恰 20 笔豁免）；后续小 gap 不覆盖 max；输出 toFixed(2) | 20 笔前 100s 空窗 → `null`；21 笔前 100s → `100`；前 119s 空窗(仅1笔)排除、后期 95s → `95`；恰 90 → `90`（臂侧严格 >90） | `_test_high_hold_gap90_arm` A1–A5 |
| 50 | `maxTickGapSec` | number 秒\|null | 同 #49 条件（仅 `ts>_prevTickAt`），无笔数门，全部 gap 取 max；输出 `parseFloat(max.toFixed(2))` | `_maxTickGapSec`（写 L3190） | 同 #49 | 首笔前 null；只认严格 ts 增长（乱序旧 tick 不产生 gap）；全史不裁剪；toFixed(2) | 第1→2笔 299s → `299`；再 1047s → `1047`；2s→0 | `_test_high_hold_gate_arms` B4b；`_test_high_hold_gap90_arm` A2/A3/A5；`_test_mm_tail_quiet_arm` D1 |
| 51 | `prevTickGapBlocks` | integer\|null | `state._lastTickGapBlocks`（上一 tick 与当前 tick 块号差：`Math.max(0, blockNumber - _blockGapLast)`） | `_lastTickGapBlocks`（写 L2512）；`_blockGapLast`（L2514） | processTick 顶部（`if (blockNumber != null)`，先于 chainLate/价格链）：首个带块号 tick 只设 `_blockGapLast` 不写；后续每次推 gap（负差钳 0）并覆盖 `_lastTickGapBlocks`；同块 0；空 k 块=k+1 | 无前块→null；`block_number=null` 的 tick 不更新；乱序旧块→gap 0 且把 `_blockGapLast` 覆盖为旧块（JS 现状）；整型不四舍五入 | 块 670→679 → `9`；同块→`0`；块 100→99 → `0`（钳）；首块→`null` | `_test_mm_tail_quiet_arm` D1 |
| 52 | `prevTickGapSec` | number 秒\|null | `_lastTickGapSec`：在 `_prevTickAt!==null && ts >= _prevTickAt` 时 `(ts - _prevTickAt)/1000`；输出 `parseFloat(x.toFixed(2))` | `_lastTickGapSec`（写 L3187） | `lastTickAt` 更新后（保存 `_prevTickAt`）；只认 `ts >= prev`（同秒→0）；旧乱序 tick 不更新、保留上次 gap | 无前 tick→null；同秒 0；跨秒差值；输出 toFixed(2)（整秒输入仍如 `4`） | 12:16:00→12:16:04 → `4`；同秒→`0`；首 tick→`null` | `_test_mm_tail_quiet_arm` D1 |
| 53 | `secSinceLastLongTickGap` | number 秒\|null | `state._lastLongTickGapEndAt !== null ? Math.max(0, parseFloat(((now - end)/1000).toFixed(2))) : null` | `_lastLongTickGapEndAt`（写 L3197） | 在 `ts > _prevTickAt` 且 `gapSec >= LONG_TICK_GAP_RECORD_MIN_SEC(300)`（含 300，严格恢复 tick 的 ts）时覆盖为 `ts`；读时用 `now` 现算 | 无长断档→null；299s 不记；多个长断档取**最近一次结束**；`now<end`→0；`>=300` 含线 | 299s gap → `secSince...=null,maxTickGapSec=299`；之后 1047s gap 结束于 E：now=E+834s → `834`；+599→`599`；+600→`600` | `_test_high_hold_gate_arms` B4b |
| 54 | `tradedBlkWin30s` | integer | `_tradedBlkWin(state, now, 30000)`：`state._actBlockTs` 中 `ts >= now-30000` 的条目数（Map 每块仅一条，值=该块最近事件 ts） | `_actBlockTs`（写 L4106–4118：`tick.block_number != null`、`Number` 有限；`_prev===undefined \|\| tick.timestamp > _prev` 写 max ts；`size>64` 时删 `v < max(ts, lastTickAt\|\|0)-60000`）；`_lastTickAt` 在钱包段时尚为旧值（直推） | 闭下界 `[now-30000, ∞)`；同块多笔算 1；买卖都算；缺块号/非有限不计；`_tradedBlkWin` 不消费 now 以外时间 | 无条目→0（有证据零值）；恰 now-30000 计入；now 推进 1ms 滑出；不置 null | 块 100/101/102（99 在 -30001、null 不计）→ `3`；now+1ms→`2`；同块新 ts 刷新→仍 1 块 | `_test_mm_late_type` A2 |
| 55 | `tradedBlkWin60s` | integer | `_tradedBlkWin(state, now, 60000)` 同上 | 同上 | 闭下界 `[now-60000, ∞)` | 同 #54；`now+5000` 边界内仍计，`+5001` 滑出 | 块 88(-60.001s,窗外)/90(-55s)/100/101(-5s) → `3`；now+5001→`2` | `_test_mm_late_type` A2b |
| 56 | `buyCount60s` | integer | `_tinyBuyCrowdFactors`: `lo=now-60000`；遍历 `_activityEvents`，`if (!e.buy \|\| e.ts < lo) continue; b=Number(e.bnb); if (!(b>=0.0029)) continue; count++`；输出 count | `_activityEvents`；常量 `TINY_BUY_CROWD_WIN_MS=60000/DUST=0.0029` | 60s 窗 `[now-60000, ∞)` **无上界**（实时墙钟滞后容忍）；原始笔数（不去重钱包、不合并同块）；键内尘线过滤 | 窗内 0 笔→`0`（有证据零值）；恰 0.0029 计入；略低/NaN/缺/负不計；卖不计；0 值 bnb 不計 | 案源 13 笔（63.2s/71.2s 两笔窗外）→ `13`；边界 now-60000 计入、now-60001 不计；3 笔 66.67% | `_test_tiny_buy_crowd_arm` A1–A11；`_test_dust_padded_crowd_arm` E2/E4（FA 两端口径与 60s 边界） |
| 57 | `tinyBuySharePct60s` | number %\|null | 同遍历内 `if (b < 0.049) tiny++`；`count>0 ? to2(tiny/count*100) : null` | 同上；常量 `TINY_BUY_CROWD_TINY_BNB=0.049` | 同 #56 | 窗内 0 笔→null（缺证据）；恰 0.049 计入笔数但**不**算小额；`<0.049` 算小额；NaN 不計 | 13 中 11 小 → `84.62`；3 笔中 2 小 → `66.67`；0 笔→`null` | `_test_tiny_buy_crowd_arm` A2–A9；`_test_dust_padded_crowd_arm` E2/E4 |
| 58 | `crowdWallets30s` | integer\|null | `_buildFactorMap` 内联：`lo=now-30000`；遍历 `_activityEvents`：`if (!e.buy \|\| e.ts < lo \|\| e.ts > now \|\| e.bn == null) continue; k = e.bn + '\|' + Number(e.bnb).toFixed(6); grp.set(k, Set)`；返回 `grp.size>0 ? grp.size : null` | `_activityEvents`；无独立写点 | 闭区间 `[now-30000, now]`（**有上界**，与 tiny/act 相反）；按 (块号, bnb 6位) 分组=捆绑合一；`e.bn==null` 跳过；`Number(e.bnb).toFixed(6)` 走 jsnum | 无合格买单→null；组内无钱包（wallet null 买）仍创建组并计数；同块同额多钱包=1 组；同钱包跨块/异额=多组；非买不计 | 5 钱包同块同额0.03 + 同钱包跨块0.03 → `2`；窗内 0 买→`null` | `_test_tiny_buy_crowd_arm` A5；`fa-t4b-tiny-001` |
| 59 | `tradesNetBuyRatioLongWin` | number %\|null | `_netBuyWinFactors`：空环→null；取 `_activityEvents` 尾 `fp.netBuyWinLongTrades(100)` 笔（索引 `max(0,len-100)..len-1`）：`lb=Σbuy bnb`、`lsell=Σsell bnb`；`lb>0 ? to2((lb-lsell)/lb*100) : -100` | `_activityEvents`；`fp.netBuyWinLongTrades` | 不计时（笔数尾窗，无窗时间）；按到达序；`now` 不影响 | 环空（数组空）→null；非空但尾窗全卖/买额≤0→`-100`（有证据零值）；`M>len` 时=全史值；短窗长窗各自独立 | 3 笔买1.2卖0.3 → `75.00`；全卖→`-100`；空→`null`；150 笔密集只数尾 100 | `_test_netbuy_window_factors` A–K；`_test_fa_early_trades_factors` |
| 60 | `tradesNetBuyRatioShortWin` | number %\|null | 同 #59 用 `fp.netBuyWinTrades(20)` 尾窗：`wb=Σbuy`、`sellBnb=Σsell`；`wb>0 ? to2((wb-sellBnb)/wb*100) : -100`；空环→null | 同上 | 尾 20 笔；按到达序 | 空环→null；尾窗全卖→`-100`；`netBuyWinTrades` 可覆盖 | 尾 20 买1.45全买→`100`；21买+20卖尾20纯卖→`-100`；25笔前5出局→`100`；短窗94.74 | `_test_netbuy_window_factors` A–K |
| 61 | `tradesNetBuyShortWinBnb` | number BNB | 空环→`0`；否则 `+wb.toFixed(4)`（短窗买量合计） | 同上 | 同 #60 | 空→0；全卖 wb=0→`0`；观察键不进策略条件 | 短窗买1.2 → `1.2`；尾20=0.5+19*0.05 → `1.45`；边界回推 | `_test_netbuy_window_factors` A/B/D/E/G |
| 62 | `blkNetBuyRatioPct` | number %\|null | `_blkFlow` 空或 `_blkFlowMax<0` →null；`N=fp.netBuyWinBlocks(20)`；`lo=maxBn-N`；遍历 `_blkFlow`（`IndexMap` 插入序）累加 `bn > lo && bn <= maxBn` 的 `b,s`；`tot=b+s`；`tot>0 ? to2((b-s)/tot*100) : null` | `_blkFlow`/`_blkFlowMax`（写 L4092–4103）；`fp.netBuyWinBlocks` | 块号窗 `(_blkFlowMax-N, _blkFlowMax]`（左开右闭；空块占时间）；不含 `now`；与 `_activityEvents` 同写点但按块聚合；无 priceReliable/chainLate 过滤 | map 空/无块号→null；窗内无成交或 tot<=0→null；仅卖→`-100`；仅买→`100`；迟到旧块不回拨 `_blkFlowMax`；`_blkFlow` size>96 时删 `k <= max-64` | 块100..120 窗内买0.6卖1.25 → `-35.14`；N=5 → `-42.86`；单卖→`-100`；无块号→`null` | `_test_mm_heavy_sell_pressure_arm` F1–F6 |
| 63 | `tradesRouterPct` | number % | `state.totalBuyBnb > 0 ? to2(state.totalRouterBuyBnb/state.totalBuyBnb*100) : 0` | `totalRouterBuyBnb`/`totalBuyBnb`；写点 L2600–2608（`isBuy && tick.trader_address` 且 `AGGREGATOR_ROUTER_ADDRS.has(String(trader).toLowerCase())` 累加 `bnbAmount`） | 全史累计（无窗无冻结）；include chainLate/outlier/尘；判 **trader** 层（非 wallet），只买腿；`AGGREGATOR_ROUTER_ADDRS` 9 址小写 | 无总买/负→`0`；无 router 买→`0`（有证据零值）；`bnbAmount` 负数会减 | dev/local buy 0.6 + router buy 0.6 → `50`；随后普通买 0.6 → **`33.33`**（0.6/1.8）；`66.67` 需 router=1.2 + 普通=0.6（1.2/1.8）；router 卖不计→`0` | `_test_fa_early_trades_factors` A–E；`_test_gmgn_router_share` |
| 64 | `gmgnRouterBuySharePct` | number %\|null | `state.totalRouterBuyBnb > 0 ? to2(state.gmgnRouterBuyBnb/state.totalRouterBuyBnb*100) : null` | `gmgnRouterBuyBnb`/`totalRouterBuyBnb`；同写点；`String(trader).toLowerCase() === GMGN_ROUTER_ADDR` | 同 #63 | 无 router 买→null（fail-open）；有 router 买零 GMGN→0；100=纯 GMGN；router 卖不累计 | 纯 GMGN 0.3+0.2→`100`；其它路由0.3→`0`；GMGN0.3/其它0.2→`60`；无 router→`null` | `_test_gmgn_router_share` A1–A4/B1–B3；`_test_point_type_router` steady |

### 4.3 块涨跌幅窗（4 键）

| # | 键 | 类型/单位 | 公式（含舍入） | 依赖 state / 写点 | 窗口 / 时机 | null/边界/fail-closed | 最小数值例（JS 实测） | 测试锚 |
|---:|---|---|---|---|---|---|---|---|
| 65 | `maxBlockDropPct` | number %\|null | 全史最大单块跌幅 `state._maxBlockDropPct`（raw 未舍入）：写点仅在 `priceReliable && blockNumber!==null`：①块切换且 `_curBlockClose!==null && _prevBlockClose!==null && _prevBlockClose>0` 时 `drop=(prevClose-curClose)/prevClose*100`，`drop>0 && (max===null \|\| drop>max)` 更新；②同块非新高可靠 tick：`_intraDrop=(high-price)/high*100`（`high>0`），`max===null \|\| intra>max` 更新 | `_maxBlockDropPct`（写 L3034–3041,L3077–3084）；`_curBlock/_curBlockClose/_curBlockHigh/_prevBlockClose` | 可靠价块链（chainLate/outlier/尘不进）；块号单调 guard（`blockNumber < _curBlock` 忽略；`>` 结算上块并开新块）；输入须可靠价；`max` 单调不减 | 无跌幅证据→null；首次块内可靠价建立 high；同块等值价触发 else 分支 intra=0 可把 null 置 0（JS 细节）；`prevBlockClose` 断链(首对)→跳过；raw 不舍入 | 块 700 收110 / 块701 首笔66、次笔60 → 块内回落 `(66-60)/66*100 = 9.090909090909092`；块702 首笔60 结算相邻对 `(110-60)/110*100 = 45.45454545454545`；乱序回退块无证据→null | `_test_fourmeme_fa_factors` scenarioMaxBlockDrop/scenarioOutOfOrderBlock；`_test_max10s_drop_factor` E |
| 66 | `maxBlockRisePct` | number %\|null | `state._maxBlockRisePct != null ? parseFloat(state._maxBlockRisePct.toFixed(2)) : null`。写点：块切换且 `_curBlockClose!==null && _prevBlockClose!==null && _prevBlockClose>0`：`rise=(curClose-prevClose)/prevClose*100`；若 `rise>0`：更新全史 max（`===null \|\| rise>max`）并把 `{ts: 当前tick ts, pct: rise}` push 入 `_blockRiseRing`；随后对该环按 `ts - BLOCK_RISE_RECENT_WINDOW_MS(30000)` 剪头（`ring[0].ts < cutoff` 时 shift） | `_maxBlockRisePct`/`_blockRiseRing`（写 L3046–3061）；`_curBlockClose/_prevBlockClose` | 结算时刻=后一块首个可靠 tick 的 `ts`（入环 ts 是结算时刻，不是前块收盘时刻）；前块收盘>0；块单调 guard | 无正向块涨幅证据→null；0%/−涨幅不入环不更新；负/断链不更新；输出 toFixed(2) | 块100 价1e-9、块101 收1.5e-9、块102 首 tick ts=T0+5000 → 结算 rise=(1.5−1)/1*100=50 → `maxBlockRisePct=50`；后续下跌块−60%不改全史 max | `_test_mm_recent_block_rise` B1/B2；`_test_fourmeme_fa_factors` key set |
| 67 | `recentMaxBlockRisePct` | number %\|null | 构建期：`cut=now-30000`；遍历 `_blockRiseRing`，取 `e.ts >= cut` 的 `pct` 最大 `_m`；`_m!==null ? parseFloat(_m.toFixed(2)) : null` | `_blockRiseRing`（写 L3054/剪 L3058–3061）；`now` 入参 | as-of 窗 `e.ts >= now-30000`（闭下界；无上界）；以结算时刻 ts 计；环内最多由写点剪近 30s（写点用当笔 ts，读点用 now，as-of 禁 Date.now） | 无近窗正向涨幅→null（fail-open）；恰 now-30000 计入；30.001s 出窗→null；全史键保留；toFixed(2) | 结算 ts=T0+5000，rise50：`now=T0+5000+29999`→50；`+30000`→50（恰边界）；`+30001`→`null`；maxBlockRisePct 仍 50；块102+60%结算 → 60 | `_test_mm_recent_block_rise` B1/B2 |
| 68 | `recentBlockDropPct` | number %\|null | `_need('recentBlockDropPct') ? (()=>{ closes = _blockCloseRing.slice(); if (_curBlockClose!==null) closes.push(_curBlockClose); if closes.length<2 return null; maxDrop=0; for w=1..3 for i with i+w<closes.length: if closes[i]>0 { drop=(closes[i]-closes[i+w])/closes[i]*100; if drop>maxDrop maxDrop=drop } return maxDrop>0 ? parseFloat(maxDrop.toFixed(2)) : 0 })() : null` | `_blockCloseRing`（≤4 已闭合收盘，写 L3066–3069）、`_curBlockClose`（L3076）；`_need`（T4i neededKeys 路径可占位 null） | 最多 5 个时点（≤4 闭合 + 当前实时收盘）；窗宽 w=1/2/3 块跨度；无现在/时间窗；块单调 guard 由写点保证（迟到旧块不污染） | `<2` 时点→null；有价格对但无下跌→`0`（有证据零值）；`closes[i]<=0` 跳过该基准；返回值 toFixed(2)（仅正 maxDrop 舍入，0 直接返回 0） | 块 100-103 价 1.0/0.9/0.72/0.6 → 真序 `40`；环满后最老滑出 → `3.03`；上涨→`0`；单时点→`null`；乱序（102,100,103,101）迟到丢弃→16.67（JS 确定性） | `_test_signal_source_factors` A/B/E |

### 4.4 动量/价格变化与 priceBack（14 键）

| # | 键 | 类型/单位 | 公式（含舍入） | 依赖 state / 写点 | 窗口 / 时机 | null/边界/fail-closed | 最小数值例（JS 实测） | 测试锚 |
|---:|---|---|---|---|---|---|---|---|
| 69 | `max5sRisePct` | number % | `state._max5sRisePct ? parseFloat((state._max5sRisePct*100).toFixed(2)) : 0`；state 值比例（0.375=37.5%）。写点 L2886（`priceReliable` 分支，push `_relPriceTrend` 后）：`state._max5sRisePct = _max5sRiseOfLast(arr, cur)`；`_max5sRiseOfLast` 向内看过去 5s 窗（`last.ts-p.ts <= 5000`，遇 `>5000` 停）最低价 `min`，`rise=last.price/min-1`，`best=cur\|\|0`，若 rise>best 更新；全史单调锁存（window 滑出不回退） | `_relPriceTrend`（写 L2861）、`_max5sRisePct`（写 L2886）；`MAX` 相关常量 5000ms 硬编码 | 只在可靠价 tick 更新（chainLate/outlier/尘不进）；窗含端点（恰 5000ms 计入）；`last.price<=0` 返回原 best；历史 max 不回退 | 未喂可靠价→0（有证据零值）；只跌/无涨→0；`curMax` 负值 truthy 保留；输出 toFixed(2) | 1e-8@T0 → 2e-8@T0+2s → state=1 → `100`；序列 0.8→1.1 5s 内 → `37.5` | `_test_fa_backtest_speedups` A1/A2；`fa-t4b-momentum-001` |
| 70 | `max10sDropPct` | number % | `state._max10sDropPct ? parseFloat(state._max10sDropPct.toFixed(2)) : 0`；state 值为百分数。写点 L2888：`state._max10sDropPct = _max10sDropOf(arr, cur)`；`_max10sDropOf`: `best=cur\|\|0`；last price<=0 返回 best；`hi=last.price`；逆扫 `if (last.ts-p.ts > 10000) break; hi=max(hi,p.price)`；`drop=(1-last.price/hi)*100`；`drop>best?drop:best` | `_relPriceTrend`（写 L2861）、`_max10sDropPct`（写 L2888）；`MAX_DROP_WINDOW_MS=10000` | 可靠价 tick；窗含端点 `<=10000`；全史锁存不回退（被裁出价格链也不丢）；以本笔为窗末评估一次 | 无可靠价/无下跌→0（有证据零值）；首笔→0；慢跌跨 10s 不算；`curMax` 负值保留；输出 toFixed(2) | 100→64 在 3s 内 → `36`；100@1s→**70@11s** 恰10s→`30`（测试 A5 用 100→70）；100@1s→**64@11s**→`36`；100@1s→64@11.001s→`0`；100→90@13s→81@25s 慢跌→`0`；100→98@4s→85@7s→62.8@10s→`37.2` | `_test_max10s_drop_factor` A/B/C/E（D4 源码锁基线红，见 §8.3） |
| 71 | `chg3Pct` | number %\|null | `_need('chg3Pct') ? _chgOfWindow(state._relPriceTrend, 3) : null`；公式 §5.6：`last=arr末`；`cutoff=last.ts-3000`；正序找最后一个 `p.ts<=cutoff` 的 `p.price` 作 `prev`，无则 `arr[0].price`；`prev>0 ? to2((last.price/prev-1)*100) : null` | `_relPriceTrend`（可靠价 push）；`_need` | 基准=**序列末 ts**（断流冻结，不随 now 漂移）；窗为 `(last.ts-W, last.ts]` 的“≤cutoff 最近价”，无更早回退首价；`_need=false`→null（T4i） | 空序列/末价非正/prev非正→null（fail-closed）；恰 `last.ts-W*1000` 计入（`<=`）；早 1ms 不计；无更早用首价 | 序列 1,0.9,0.8,0.85,0.9,0.95,1.0,1.1@1..8s：now=8s → last=1.1，cutoff=5s，prev=0.9@5s → `22.22`；T185 例 chg5=10/chg10=9.09/chg30=32 | `_test_fourmeme_fa_factors` scenarioListFactors（chg5/10/30）；`fa-t4b-momentum-001`（chg3/60/300） |
| 72 | `chg5Pct` | number %\|null | 同 #71，`winSec=5` | 同上 | 同上（W=5000ms） | 同 #71 | T185 时间线 0:100/4:110/9:121/12:109/16:120/21:132：`chg5Pct=10`（132 vs 16s 的120）；尘 tick 追加不进链仍 10 | `_test_fourmeme_fa_factors` scenarioListFactors |
| 73 | `chg10Pct` | number %\|null | 同 #71，`winSec=10` | 同上 | 同上（W=10000ms） | 同 #71 | 同上时间线：cutoff=11s，最近≤11s 价=121@9s → `9.09` | 同上 |
| 74 | `chg30Pct` | number %\|null | 同 #71，`winSec=30` | 同上 | 同上（W=30000ms）；`_relPriceTrend` 保留 600s 足够 | 同 #71；年轻票无更早→首价 | 同上：cutoff=-9s 无更早→首价100 → `32`；长序列裁剪后仍真值 `81.82` | 同上 |
| 75 | `chg60Pct` | number %\|null | 同 #71，`winSec=60` | 同上 | 同上（W=60000ms）；**不在 subset fast list**（fallback） | 同 #71 | 序列 last=1.1，cutoff=-52s→首价1.0 → `10` | `_test_fourmeme_fa_factors` key set；`fa-t4b-momentum-001` |
| 76 | `chg300Pct` | number %\|null | 同 #71，`winSec=300` | 同上 | 同上（W=300000ms）；`_pruneRelPriceTrend` 保留 2×300s=600s | 同 #71 | 同 #75 → `10`；老票 300s 前价在链（未裁）→真实差值 | same |
| 77 | `priceMa60SlopePct` | number %\|null | `_need ? _priceMaSlopeOf(state._relPriceTrend) : null`：`last=arr末`，`t=last.ts`；正序遍历全部 arr：`p.ts > t-60000` 累 `sumNow/nNow`；`p.ts > t-120000 && p.ts <= t-60000` 累 `sumPrev/nPrev`；`nNow>0 && nPrev>0 && maPrev>0` 时 `to2((maNow/maPrev-1)*100)`，否则 null | `_relPriceTrend`；`_need` | 现窗 `(t-60s, t]`，前窗 `(t-120s, t-60s]`；基准=序列末 ts（断流冻结）；保留 600s | 空/末价非正/任一窗空/maPrev<=0→null fail-closed；边界 `p.ts==t-60000` 归前窗（`<=`）；无额外价格>0过滤（正常可靠价均>0） | 前窗 1.0/1.1/1.2（均值1.1）、现窗1.5/1.6/1.7（均值1.6）→ `45.45`；恰 t-60000 归前窗 → `-50`；前窗空→`null`；outlier/尘/chainLate 不进→`50.0`；断流 now 推进 15min 不变 `45.45` | `_test_price_ma_slope` A–E |
| 78 | `reboundFromLow5sPct` | number %\|null | `_need ? _reboundFromWindowLow(state._relPriceTrend, 5) : null`：`last=arr末`，`cutoff=last.ts-5000`；逆序扫 `if arr[i].ts < cutoff break`；只取 `price>0` 的最小 `minPrice`；`minPrice>0 && finite ? to2((last.price/minPrice-1)*100) : null` | `_relPriceTrend`；`_need`；窗 5000ms 固定 | 窗 `[last.ts-5000, last.ts]`（含端点）；基准=序列末 ts（断流冻结） | 空/末价非正/无正低价→null；末价即最低→0；早 5001ms 低点不计（解除插针锁死）；≥0（min≤last）；toFixed(2) | 100→50@+1s→75@+5s→70@+6s：恰 5000ms 低点计入 →70/50-1=`40`；+1ms 后插针滑出→`0`；60→75→`25`；断流 now 推进仍冻结 20 | `_test_rebound_from_low5s` A–F |
| 79 | `crashSpeedPctPerSec` | number %/秒 | 构建：仅当 `_needAny(_SCAN_RECENT_FACTOR_KEYS)`（含本键/rise 两键）跑 `_scanRecentTicks(state, now, rsBuyTs)`；`_wh=csWh, _whT=csWhT`；`crashSpeed=0`；若 `_wh>0 && _whT>0 && now>_whT`：`ddW=(state._relPriceBnb-_wh)/_wh*100`；若 `ddW<0` → `crashSpeed = ddW / Math.max((now-_whT)/1000, fp.crashSpeedMinDtMs/1000)`；raw 不四舍五入 | `_recentTicks`（T4b push）、`state._relPriceBnb`（T4a）；`fp.crashSpeedWindowMs=10000`、`crashSpeedMinDtMs=3000` | `_scanRecentTicks` csWh=窗内 `[now-crashSpeedWindowMs, ∞)` 可靠价最高（`priceReliable && ts>=csCut`，严格 `>` 首达优先，初始 0）；分母钳 ≥3s | 无暴跌/横盘/反弹收复/无可靠高点/`now<=whT`→`0`（有证据零值，非 null）；`ddW>=0`→0；输出 raw（可负） | 100@t0 → 25@t0+10s：csWh=100@t0，ddW=-75，denom=max(10,3)=10 → `-7.5`；新高→`0` | `_test_fourmeme_fa_factors` scenarioCrashSpeed；`_test_recent_ticks_scan` B3/C |
| 80 | `risePct5m` | number %\|null | 构建：`_rsBuyTs = Number(_positions.get(_lastPositionKey)?.buyTime) \|\| 0`（无 `_lastPositionKey`/无仓→0）；`_scan` 的 rise 谷：`rsCut = buyTs>0 ? Math.max(now-300000, buyTs) : Infinity`；遍历 `_recentTicks` 中 `tk.ts>=rsCut && tk.priceReliable && Number(tk.priceBnb)>0`：`riseRn++`，`if price <= riseTrough`（初始 Infinity，`<=` 最近触谷）更新 trough/troughTs；若 `_scan && buyTs>0 && riseRn>=fp.riseMinTicks(8) && trough>0 && troughTs>0 && state._relPriceBnb>0` → `(state._relPriceBnb/trough -1)*100`；raw | `_recentTicks`（T4b push）、`_positions`/`_lastPositionKey`（**T4b 最小 `PositionSeed{buyTime}` 种子读取**；T4f 生产写）、`state._relPriceBnb`（T4a）；`riseMinTicks=8`、`riseMinElapsedMin=0.1` | 持仓口径：窗下界 `max(now-5min, buyTime)`，无上界；无仓/无有效 buyTime→null；scan 仅在 `_needAny(_SCAN_RECENT_FACTOR_KEYS)` 时跑 | 无仓/buyTs<=0/样本<8/trough/现价不足→null fail-closed；trough 可来自非持仓买点前？不，rsCut 含 buyTs；可负；raw 不舍入 | 买入 T0；8 笔可靠 tick@1..8s 价 1,0.9,0.8,0.85,0.9,0.95,1.0,1.1e-8；now=T0+8s → trough0.8@3s，risePct=`37.5`；riseVel=`375` | `_test_recent_ticks_scan` B4（FA 输出）；`fa-t4b-momentum-001`（**T4b 内闭环**：`patchTokenState` 种 `_positions/_lastPositionKey` 最小 `{buyTime}` 种子验非 null + 无仓 null/样本<8/钳 0.1；Rust state/encode 同步支持，§8.1） |
| 81 | `riseVel5m` | number %/分钟 | 同 #80：`risePct5m / Math.max((now - troughTs)/60000, fp.riseMinElapsedMin(0.1))`；raw | 同上 | 同 #80；分母钳 0.1 分钟 | 同 #80；谷=最新 tick 时 elapsed=now-troughTs 可能 0→钳 0.1 防除零 | 同上：elapsed=5s=0.08333 钳 0.1；37.5/0.1=`375` | 同上（T4b 内闭环，随 #80 种子） |
| 82 | `priceBackToAlmostLaunch` | integer 0\|1\|null | JS 完整：模块级 `_cheatGatePriceAnchor` Map（key `String(addr).toLowerCase()` → `{minVsLaunch}`）；`markCheatGateEvaluated(token, vs)`：`!token→false`；`minVsLaunch=Number.isFinite(vs)?vs:null`；`return true`。构建 L12037–12052：若 `state.tokenAddress && map && map.has(state.tokenAddress)`（**注意 raw 大小写 lookup**）：`_anchor=map.get(...)`；`_vsL=factors.currentVsLaunchPct`；若 `_vsL != null`：`_anchor.minVsLaunch = _anchor.minVsLaunch==null ? _vsL : Math.min(_anchor.minVsLaunch,_vsL)`；输出 `_anchor.minVsLaunch != null ? (_anchor.minVsLaunch <= ALMOST_LAUNCH_PCT(10) ? 1 : 0) : null`；否则 `null` | `_cheatGatePriceAnchor`（**T4b 实现锚 API**，L12221–12239）；`factors.currentVsLaunchPct`（T4c 键；T4b 单独跑时恒 null，T4h 接线后传入）；`ALMOST_LAUNCH_PCT=10` | 每完整 build 现算并推进 anchor min（单调只减不增；defer 两段/回测乱序重放幂等）；锚由 `markCheatGateEvaluated` 重置（引擎门链评估点）；stop 清锚；`now` 不参与。**分层**：内部锚 `minVsLaunch: Option<f64>`；helper `compute_price_back_to_almost_launch(...) -> Option<i64>` 返回键域 0/1/null | 无锚（从未过门链）→null fail-closed；锚 min=null 且 `_vsL=null`→null；锚 min=null 且首个可靠 currentVsLaunch → 接管并立即出 0/1；`<=10` 含 10 →1；`_vsL` 为 NaN 时 Math.min→NaN、输出 0；**T4b 验收=真实 JS build 可达 null 用例 + 真实 JS static 锚 API 契约 + Rust helper 真值表（`Option<i64>`）；T4h 集成验收=full build 接线 0/1** | helper/集成实测：mark(60)+现价+60% → `0`；回落+8% → min=8 → `1`；重 mark(60) → `0`；mark(null) 后首个可靠+60 → min=60 → `0`；清锚→`null`；无锚+现价+60 → `null`；大写 token `mark('0xAbC')` 存 lowercase，查 `'0xAbC'` raw miss → null | `_test_cheat_gate_engine` CD381（T4h 集成）；`fa-t4b-priceback-001`（真实 JS build null + 锚 API）；Rust 单测 helper 0/1；T4b 默认 null |

### 4.5 `buildTriggerFactorMap(neededKeys≠null)` / 子集路径的 T4b 占位与覆盖（T4i 对照）

- **无 neededKeys（T4b/T4a 对拍范围）**：`_neededKeys=null`，`_need`/`_needAny` 恒真，82 键全部按 §4 输出。
- **有 neededKeys（`_buildFactorMap(opts.neededKeys)` 慢路径）**：完整路径带 neededKeys 恒在 **base 445 键**（370 literal + 75 无条件追加；JS 实测，Lead Q1 裁定以实测为准）；条件组 45 键（trend 11 + holderTrend 14 + firstBigBuy 12 + holderHistory 7 + organic 1）按请求组/门槛/逐键 `_need` 发射，未请求条件组缺席；无 opts 全量随数据状态 467–490 键（**不是恒定 490**；490 仅全量/全键请求时）。T4b 键的占位行为按代码：
  - `_activityFactors(state, now, _neededKeys)`：`_needSet=false` 时 `actTrades/actTraders/actBuyers/actSellers/actNewTraders=0`、`actTradersPerBnb/actNewTradersRatio/actAvgTradeBnb=null`、`actTradesPerSec/actTradesPerSec30s=0`；`_needSplit=false` 时 `splitBuyBnb90=0,splitBuyWallets90=0,splitBuySharePct90=null`，**且 split 第二遍不执行**（`if (needSplit)` 包住）；多项窗/锚/尾窗计算仍照常执行（与 `_needSet` 无关，返回对象中 `actTotalBnb*/anchor*/tailBuy*` 等为实际值，具体见 §5.1）。`_needAny(_ACTIVITY_FACTOR_KEYS)` 为假时整个 `activity = _ACTIVITY_FACTOR_EMPTY`（全 0/null 默认值）。
  - `buyCount60s/tinyBuySharePct60s`：`_needAny(_TINY_BUY_CROWD_FACTOR_KEYS)` 假 → `{count:0,tinySharePct:null}`。
  - `crowdWallets30s`：`_need('crowdWallets30s') ? ... : null`。
  - `tradedBlkWin30s/60s`：`_need(...) ? this._tradedBlkWin : 0`。
  - `recentBlockDropPct`：`_need(...) ? ... : null`。
  - `tradesNetBuyRatioShortWin / tradesNetBuyShortWinBnb / tradesNetBuyRatioLongWin`：`_needAny(_NET_BUY_WIN_FACTOR_KEYS)` 假 → `{tradesNetBuyRatioShortWin:null, tradesNetBuyShortWinBnb:0, tradesNetBuyRatioLongWin:null}`。
  - `blkNetBuyRatioPct`：`_need` 假 → null。
  - `max5sRisePct/max10sDropPct/tradesRouterPct/gmgnRouterBuySharePct/maxBlockDropPct/maxBlockRisePct/recentMaxBlockRisePct/quiet*/burst*/idle*/gap*`：字面量无条件取 state/公式实际值（不因 `_need` 变占位）；`crashSpeedPctPerSec/risePct5m/riseVel5m` 当 `_needAny(_SCAN_RECENT_FACTOR_KEYS)` 假时 `_scan=null` → 0/null/null。
  - `chg{3,5,10,30,60,300}Pct`/`reboundFromLow5sPct`/`priceMa60SlopePct`：`_need` 假→null。
  - `priceBackToAlmostLaunch`：无条件块执行（即使 neededKeys 不含）→ 同 §4.4；anchor min 写副作用照常发生。
- **子集快路径 `_buildSubsetFactorMap`（T4i）**：T4b 有 **36 键在 `_SUBSET_FAST_KEY_LIST`**：
  `actTotalBnb, actTotalBnb15s, actTotalBnb300s, actTotalBnb30s, actTotalBnb60Ex15, actTotalBnb60Ex15Buy, actTotalBnb60s, actTotalBnb90Ex60Buy, actTotalBnb90s, actTradesPerSec, actTradesPerSec30s, anchor15sMaxBuyBnb, anchorTickIsBuy, buyTickBnb, quietExitBigBuyers, quietExitEndWithSell, quietExitLatchHoldPct, quietExitOthersBuyBnb, quietExitTailBuyBnbEx, quietExitVsLaunchPct, quietSpanMs, quietSurgeBuyBnb, quietSurgeSec, quietSurgeSellBnb, maxTickGapSec, tradedBlkWin30s, tradedBlkWin60s, tradesRouterPct, gmgnRouterBuySharePct, maxBlockDropPct, max5sRisePct, max10sDropPct, chg5Pct, chg10Pct, chg30Pct, priceMa60SlopePct`。
  其余 46 个 T4b 键不在 fast list → 请求即回落 `_buildFactorMap(opts.neededKeys)` 慢路径；子集快路径只返回 requested 键（+有机 12 依赖），逐键值必须等于完整路径（单测 `_test_backtest_trigger_factor_subset` 的 B 段/T4i 验收）。T4b Rust 实现可共享 helper，但 **T4b 不负责子集路径门面**（T4i）。

---

## 5. 辅助方法逐分支语义（行号 + 精确公式）

> 以下伪代码与 JS 逐句对应；Rust 实现时用 `IndexMap`/`Vec` 保序、用 `jsnum` 做 `toFixed/round`，所有时间参数显式 `now_ms/i64`，禁止库内系统钟。

### 5.1 `_activityFactors(state, now, neededKeys = null)`（L7244–7413）

```
cutoff = now - fp.activityWinMs
needSet = neededKeys == null || ["actTrades","actTraders","actBuyers","actSellers",
          "actNewTraders","actTradersPerBnb","actNewTradersRatio","actAvgTradeBnb",
          "actTradesPerSec","actTradesPerSec30s"].any(neededKeys.has)
needSplit = neededKeys == null || ["splitBuyBnb90","splitBuyWallets90","splitBuySharePct90"].any(neededKeys.has)
buyBnb=sellBnb=trades=newTraders=0
traders,buyers,sellers = needSet ? new Set() : null
t15=t30=t60=t90=t300=0; t30Trades=0; t15Buy=t60Buy=t90Buy=0
W15=now-15000; W30=now-30000; W60=now-60000; W90=now-90000; W300=now-300000
tailBuy4s=tailBuy6s=0; W4=now-4000; W6=now-6000
t15MaxBuy=0; maxTsBuy=0; maxTsSeen=-Infinity; anchorBlk=-Infinity; anchorLog=-Infinity; maxTsBuyBnb=null
for e of state._activityEvents:                         # 数组到达序
    eb = Number.isFinite(e.bn) ? e.bn : -Infinity
    el = Number.isFinite(e.li) ? e.li : -Infinity
    if e.ts > maxTsSeen || (e.ts === maxTsSeen && (eb > anchorBlk || (eb === anchorBlk && el >= anchorLog))):
        maxTsSeen=e.ts; anchorBlk=eb; anchorLog=el; maxTsBuy = e.buy ? 1 : 0
        maxTsBuyBnb = (e.buy && Number.isFinite(e.bnb) && e.bnb > 0) ? e.bnb : null
    if e.buy && e.ts >= W15 && e.bnb > t15MaxBuy: t15MaxBuy=e.bnb
    if e.buy:
        if e.ts >= W4: tailBuy4s += e.bnb
        if e.ts >= W6: tailBuy6s += e.bnb
    if e.ts >= W300:
        t300 += e.bnb
        if e.ts >= W90:
            t90 += e.bnb
            if e.buy: t90Buy += e.bnb
            if e.ts >= W60:
                t60 += e.bnb
                if e.buy: t60Buy += e.bnb
                if e.ts >= W30:
                    t30 += e.bnb; t30Trades++
                    if e.ts >= W15:
                        t15 += e.bnb
                        if e.buy: t15Buy += e.bnb
    if e.ts < cutoff: continue
    if e.buy: buyBnb += e.bnb else sellBnb += e.bnb
    if !needSet: continue
    trades++
    if e.w === null: continue
    if !traders.has(e.w) && state._walletFirstSeenTs.get(e.w) >= cutoff: newTraders++
    traders.add(e.w); (e.buy ? buyers : sellers).add(e.w)

if needSplit:
    perW = new Map()                                     # 插入序
    for e of state._activityEvents:
        if e.ts < W90 || !e.buy || e.w === null: continue
        c = perW.get(e.w) ?? {n:0,bnb:0}; c.n++; c.bnb += e.bnb; perW.set(e.w,c)
    for c of perW.values():
        if c.n >= SPLIT_BUY_MIN_N(3): splitBuyWallets90++; splitBuyBnb90 += c.bnb
splitBuySharePct90 = (needSplit && t90Buy > 0) ? to2(splitBuyBnb90/t90Buy*100) : null
return {
  actBuyBnb: buyBnb, actSellBnb: sellBnb, actNetBnb: buyBnb-sellBnb, actTotalBnb: buyBnb+sellBnb,
  tailBuyBnb4s: to4(tailBuy4s), tailBuyBnb6s: to4(tailBuy6s),
  actTotalBnb15s:t15, actTotalBnb30s:t30, actTotalBnb60s:t60,
  actTotalBnb60Ex15:t60-t15, actTotalBnb90s:t90, actTotalBnb90Ex60:t90-t60,
  actTotalBnb60Ex15Buy:t60Buy-t15Buy, actTotalBnb90Ex60Buy:t90Buy-t60Buy,
  splitBuyBnb90: to4(splitBuyBnb90), splitBuyWallets90,
  splitBuySharePct90, actTotalBnb300s:t300,
  anchorTickIsBuy:maxTsBuy, buyTickBnb:(maxTsBuy===1?maxTsBuyBnb:null), anchor15sMaxBuyBnb:t15MaxBuy,
  actTrades: needSet ? trades : 0,
  actTraders: needSet ? traders.size : 0, actBuyers: needSet ? buyers.size : 0,
  actSellers: needSet ? sellers.size : 0, actNewTraders: needSet ? newTraders : 0,
  actTradersPerBnb: (needSet && (buyBnb+sellBnb) >= ACT_DENSITY_MIN_BNB(0.05))
                    ? to2(traders.size/(buyBnb+sellBnb)) : null,
  actNewTradersRatio: (needSet && traders.size > 0) ? to2(newTraders/traders.size*100) : null,
  actAvgTradeBnb: (needSet && trades > 0) ? to4((buyBnb+sellBnb)/trades) : null,
  actTradesPerSec: (needSet && fp.activityWinMs > 0) ? to4(trades*1000/fp.activityWinMs) : 0,
  actTradesPerSec30s: needSet ? to4(t30Trades*1000/30000) : 0,
}
```

边界/古怪点：
- 窗口全部**闭下界无上界**（`e.ts >= cutoff/W*`），未来行/实时墙钟滞后行计入；`e.ts < cutoff` 才跳过。
- `needSet=false` 时主循环仍在 `e.ts<cutoff` 检查后累 buy/sell，然后 `continue`；故 `actBuyBnb/actSellBnb/actNetBnb/actTotalBnb` 仍真实（但 `trades=0`）。
- `actNewTraders` 依赖 `_walletFirstSeenTs.get(e.w) >= cutoff`；`undefined >= cutoff` false；firstSeen 是 min（乱序更早回推会改小，min 语义）。
- `anchor` 遍历**全环**（不受 cutoff/W 影响）；`maxTsSeen` 初始 `-Infinity`；同 ts 比较见 §4.1 #25；无坐标 `eb/el=-Infinity`。
- 浮点累加顺序严格按事件数组顺序与嵌套 if 顺序；`t60-t15` 等减法在输出时做（非累加段，可能 1e-16 尾差）。

### 5.2 `_tinyBuyCrowdFactors(state, now)`（L6279–6295）

```
lo = now - TINY_BUY_CROWD_WIN_MS(60000)
count=0; tiny=0
for e of state._activityEvents:
    if !e.buy || e.ts < lo: continue        # 无上界（与 act 同）
    b = Number(e.bnb)
    if !(b >= TINY_BUY_CROWD_DUST_BNB(0.0029)): continue   # NaN/尘/负不计
    count++
    if b < TINY_BUY_CROWD_TINY_BNB(0.049): tiny++
return { count, tinySharePct: count > 0 ? to2(tiny/count*100) : null }
```
- 键内尘线而非依赖 collector；`buyCount60s`=原始笔数（不去重钱包/不合并同块）；`tinyBuySharePct60s` 窗内 0 笔 null。
- 全量路径若 `_needAny(_TINY_BUY_CROWD_FACTOR_KEYS)` 假 → `{count:0,tinySharePct:null}`。

### 5.3 裁剪函数

#### `_pruneActivityEvents(state, now)`（L6254–6265；T4a 已实现本体，T4b 调用 L4128）
```
evts = state._activityEvents
floor = Math.max(fp.netBuyWinTrades(20), fp.netBuyWinLongTrades(100), 32)   # 默认 100
if evts.length <= floor + 32: return
cutoff = now - Math.max(2*fp.activityWinMs, fp.activityWinLongMs)           # 默认 now-360000
i=0; maxCut = evts.length - floor
while i < maxCut && evts[i].ts < cutoff: i++
if i > 0: evts.splice(0, i)
```
- 严格 `< cutoff`（恰等保留）；环尾 `floor` 笔永不裁；`now` 是调用时的 `tick.timestamp`（钱包段；可能乱序旧值）；遇首个 `ts>=cutoff` 即停（数组非全序时旧行可能滞留，读点 ts 过滤无害）。

#### `_pruneRecentTicks(state, now)`（L6237–6244；T4a 本体，T4b 在 L3102 调用）
```
ticks = state._recentTicks
if ticks.length === 0: return
if ticks.length > 64 && now - ticks[0].ts > RATE_WINDOW_MS(300000):
    while ticks.length > 0 && now - ticks[0].ts > RATE_WINDOW_MS: ticks.shift()
```
- 严格 `>`；摊销 >64；now 用当前 tick ts。

#### `_pruneRelPriceTrend(state, now)`（L6467–6484）
```
arr = state._relPriceTrend
if arr.length <= 64: return
cutoff = now - 2 * CHG_LONG_TREND_WINDOW_MS(300000)   # 600000ms
i=0
while i < arr.length && arr[i].ts < cutoff: i++      # 严格 <
if i > 0:
    lastCut = arr[i-1]
    if lastCut && lastCut.price > 0:
        state._relPriceTrendLastPruned = { ts: lastCut.ts, price: lastCut.price }
    arr.splice(0, i)
```
- 调用点 L2889（`priceReliable` 分支，push/max5s/max10s 之后）；保存最后被裁点 `{ts,price}`（drop `blk`）；T4c `windowFloorStats` 依赖。
- 若 `now` 用错（如 65s 窗）会提前裁穿 chg300/价格链；必须用 600000ms。

### 5.4 `_netBuyWinFactors(state)`（L8073–8095）

```
evts = state._activityEvents
if evts.length === 0:
    return { tradesNetBuyRatioShortWin:null, tradesNetBuyShortWinBnb:0, tradesNetBuyRatioLongWin:null }
wb=sellBnb=0
for j = max(0, len-fp.netBuyWinTrades) .. len-1: if evts[j].buy wb+=bnb else sellBnb+=bnb
lb=lsell=0
for j = max(0, len-fp.netBuyWinLongTrades) .. len-1: if evts[j].buy lb+=bnb else lsell+=bnb
return {
  tradesNetBuyShortWinBnb: +(wb.toFixed(4)),                           # 一元 + 数值化
  tradesNetBuyRatioShortWin: wb>0 ? to2((wb-sellBnb)/wb*100) : -100,
  tradesNetBuyRatioLongWin:  lb>0 ? to2((lb-lsell)/lb*100) : -100,
}
```
- 无时间窗/不消费 now；环空与全卖区分（null vs -100）；`netBuyWinTrades/LongTrades` 可配置（0/负→循环空→wb=0→-100；长窗 M>len=全史）；累加顺序按数组到达序；`+(x.toFixed(4))` 见 §2.3。

### 5.5 `_blkNetBuyRatioPct(state)`（L8105–8119）

```
map = state._blkFlow
if !map || map.size === 0: return null
maxBn = state._blkFlowMax
if !(maxBn >= 0): return null
N = fp.netBuyWinBlocks(20); lo = maxBn - N
b=s=0
for [bn,v] of map:                   # IndexMap 插入序
    if bn > lo && bn <= maxBn: b += v.b; s += v.s
tot = b+s
if !(tot > 0): return null
return to2((b - s) / tot * 100)
```
- 窗 `(maxBn-N, maxBn]`；空块占时间；`tot<=0`（含 0/负）→null；仅买 +100 / 仅卖 -100；写点在钱包段（L4092–4103）：
  - 仅 `blockNumber !== null && !== undefined` 且 `Number.isFinite(Number(blockNumber))`；
  - 同块 `{b,s}` 累加（买 b / 卖 s，含任意 bnb）；
  - `if (_bfn > _blkFlowMax) _blkFlowMax = _bfn`（旧块不回拨）；
  - `if (map.size > 96) { lim = _blkFlowMax - 64; for k of keys if (k <= lim) delete }`（注意 `<=`；删除不改变剩余顺序）。

### 5.6 动量纯函数（L362–657）

#### `_chgOfWindow(arr, winSec)`（L362–374）
```
if !arr || arr.length === 0: return null
last = arr[arr.length-1]
if !(last.price > 0): return null
cutoff = last.ts - winSec*1000
prev = null
for p of arr: if p.ts <= cutoff: prev = p.price          # 正序；最后命中的
if prev === null: prev = arr[0].price
if !(prev > 0): return null
return to2((last.price/prev - 1)*100)
```
- 基准=序列末 ts；不排序；`<=cutoff` 包含恰边界；无更早用 `arr[0].price`；空/非正价→null。

#### `_reboundFromWindowLow(arr, winSec)`（L386–398）
```
if !arr || arr.length===0: return null
last=arr[last]; if !(last.price > 0): return null
cutoff = last.ts - winSec*1000
minPrice = Infinity
for i=arr.length-1 down to 0:
    if arr[i].ts < cutoff: break                       # ts == cutoff 仍计入
    if arr[i].price > 0 && arr[i].price < minPrice: minPrice=arr[i].price
if !(minPrice > 0) || !Number.isFinite(minPrice): return null
return to2((last.price/minPrice - 1)*100)
```
- 逆序遇 `ts<cutoff` 即停（依赖链序升序）；只取正价；≥0；toFixed(2)。

#### `_priceMaSlopeOf(arr)`（L643–657）
```
if !arr || arr.length===0: return null
last=arr[last]; if !(last.price > 0): return null
t=last.ts; sumNow=nNow=sumPrev=nPrev=0
for p of arr:
    if p.ts > t-60000: sumNow+=p.price; nNow++
    if p.ts > t-120000 && p.ts <= t-60000: sumPrev+=p.price; nPrev++
if !(nNow>0) || !(nPrev>0): return null
maNow=sumNow/nNow; maPrev=sumPrev/nPrev
if !(maPrev > 0): return null
return to2((maNow/maPrev - 1)*100)
```
- 正序累加（顺序影响最后 uLP）；恰 `t-60000` 归前窗；无价格>0 过滤；基准=末 ts。

#### `_max5sRiseOf`（L578–594，参考实现）与 `_max5sRiseOfLast`（L602–618，生产写点）
```
# 全量参考（仅测试/等价性验证）
best = curMax || 0; dq=[]
for pt of arr:
    while dq.length && pt.ts - dq[0].ts > 5000: dq.shift()
    if dq.length && dq[0].price > 0:
        rise = pt.price/dq[0].price - 1; if rise > best: best=rise
    while dq.length && dq[dq.length-1].price >= pt.price: dq.pop()
    dq.push(pt)
return best

# 增量生产（写点每次 arr 末点）
best = curMax || 0
if !arr || arr.length===0: return best
last=arr[last]; if !(last.price > 0): return best
minPrice = last.price
for i=arr.length-2 down to 0:
    if last.ts - arr[i].ts > 5000: break
    if arr[i].price < minPrice: minPrice=arr[i].price
if minPrice > 0:
    rise = last.price/minPrice - 1; if rise > best: best=rise
return best
```
- 窗含端点 `<=5000`；历史 max `best` 单调不回退；`last.price<=0` 原值返回；`curMax||0` 对 null/NaN/0 置 0，负值保留。

#### `_max10sDropOf(arr, curMax)`（L629–641）
```
best = curMax || 0
last = arr.length ? arr[arr.length-1] : null
if !last || !(last.price > 0): return best
hi = last.price
for i=arr.length-2 down to 0:
    if last.ts - arr[i].ts > MAX_DROP_WINDOW_MS(10000): break
    if arr[i].price > hi: hi=arr[i].price
drop = (1 - last.price/hi) * 100
return drop > best ? drop : best
```
- 窗含端点 ≤10000ms；history 锁存；仅以最新点为窗末；输出按 §4.4 #70。

### 5.7 quiet 状态机（L3126–3153）与 `_snapshotQuietExit`（L6988–7020）

processTick 价格段（`_marketOnTick` 后、`lastTickAt` 更新前）：
```
if state.lastTickAt !== null && ts - state.lastTickAt >= fp.quietThresholdMs:
    state._quietSpanMs = ts - state.lastTickAt
    state._quietSurgeStartTs = ts
    state._quietSurgeBuyBnb = 0
    state._quietSurgeSellBnb = 0
    state._quietExitPriceBnb = (priceReliable === true && priceBnb > 0) ? priceBnb : null
    state._quietExitSnap = _snapshotQuietExit(state, ts)
if state._quietSurgeStartTs !== null && ts >= state._quietSurgeStartTs:
    if isBuy: state._quietSurgeBuyBnb += bnbAmount
    else: state._quietSurgeSellBnb += bnbAmount
```
- 判 gap 在 `lastTickAt` 更新前；不达标不覆盖旧 quietSpan/snap/exitPrice；旧乱序 tick 不触发（ts-prev<0）。
- `_snapshotQuietExit(state, ts)`（纯读零副作用）：
```
actCut = ts - fp.quietExitActiveWinMs(600000)
tailCut = ts - fp.quietExitTailWinMs(180000)
hi = state.lastTickAt                          # 仍为上一笔 ts（本笔尚未更新）
latchW = state._firstBigBuyer ? state._firstBigBuyer.wallet : null
buyByW = new Map(); tailBuyEx=0; lastBuyTs=null; lastSellTs=null
for e of state._walletEvents:                  # 到达序，{ts,w,buy,bnb}
    if e.ts > hi: continue                     # 排除苏醒本笔（及未来）
    if e.ts >= actCut && e.buy: buyByW.set(e.w, (buyByW.get(e.w)||0) + e.bnb)
    if e.ts >= tailCut && e.buy && e.w !== latchW: tailBuyEx += e.bnb
    if e.buy: if lastBuyTs===null || e.ts > lastBuyTs: lastBuyTs=e.ts
    else:     if lastSellTs===null || e.ts > lastSellTs: lastSellTs=e.ts
big=0; othersBuy=0
for [w,b] of buyByW:
    if b >= fp.firstBigBuyerMinBnb(0.3): big++
    if w !== latchW: othersBuy += b
latchHold = null
if state._firstBigBuyer && state._firstBigBuyer.tokens > 0:
    latchHold = Math.round((((state._walletNetTokens.get(wallet))||0) / tokens) * 10000) / 100
return { big, tailBuyEx: Math.round(tailBuyEx*10000)/10000,
         endSell: (lastSellTs !== null && (lastBuyTs === null || lastSellTs > lastBuyTs)) ? 1 : 0,
         latchHold, othersBuy: Math.round(othersBuy*10000)/10000 }
```
- 依赖写点（Lead 签归 T4b）：`_walletEvents` 由 T4b 写（L3766–3772：`walletAddr && bnbAmount>0` 时 push `{ts,w,buy:isBuy===true,bnb}`，按 `tick.timestamp - quietExitActiveWinMs` 从头部剪 `ts<cut`）；`_firstBigBuyer` 由 T4b 写（L3879–3881：walletAddr 存在、tokenAmount>0、isBuy 且 bnb>=`firstBigBuyerMinBnb` 且未 latch 时 `{wallet,tokens}`）；T4b 只读。
- **定格语义（QA B1）**：`_quietExitSnap` 只在 quiet 触发分支（价格段）赋值一次，随后 `applyWalletTick` 不会重算它；defer 价格段时 `_firstBigBuyer` 可能尚未建/`_walletEvents` 无未回推行，快照按当时实际态定格（`latchHold=null`、`tailBuyEx` 不剔自买，fail-closed 方向）。直推 vs 全部 defer 后统一 apply 的实测差异见 §2.5(c)2；fixture 须按实际 op 时序分别录制。
- **负阈值 quirk（QA B4）**：判定是 `ts - state.lastTickAt >= fp.quietThresholdMs`（无正数前提）。缺省 60000 时旧 tick 负 gap 不触发；若显式覆盖 `quietThresholdMs <= 0`，负 gap 满足 `>=` 也会触发 → `_quietSpanMs` 可为负，`_quietExitPriceBnb` 取旧 tick，`_quietExitSnap` 创建且因 `e.ts > hi` 才跳过（`hi=lastTickAt` 为最大 ts，旧 tick `e.ts<=hi` 会被纳入快照，包含等于 hi 的上一笔）。严格复刻，不“修正”为仅正 gap。
- `latchHold` 的 `Math.round(x*10000)/100` 用 JS Math.round（负数半值向 +∞，`-0` 保留语义）。

### 5.8 burst 状态机（L3155–3174）
```
if state.lastTickAt !== null && ts - state.lastTickAt >= BURST_STALL_GAP_MS(30000):
    state._burstStallMs = ts - state.lastTickAt
    state._burstWaveStartTs = ts
    state._burstWaveBuyBnb = 0
    state._burstWaveSellBnb = 0
    state._burstWaveBuyN = 0
if state._burstWaveStartTs !== null && ts >= state._burstWaveStartTs:
    if isBuy:
        state._burstWaveBuyBnb += bnbAmount
        state._burstWaveBuyN += 1
    else:
        state._burstWaveSellBnb += bnbAmount
```
- 与 quiet 完全独立、同 tick 各自判断（quiet 用 `fp.quietThresholdMs` 默认 60s，burst 固定 30s）；均在 `lastTickAt` 更新前；短 gap 不改 stall；ts guard 挡旧行。

### 5.9 lastTickAt / 足额水位（L3176–3220）
```
_prevTickAt = state.lastTickAt
state.lastTickAt = state.lastTickAt === null ? ts : Math.max(state.lastTickAt, ts)
if _prevTickAt !== null && ts >= _prevTickAt:
    state._lastTickGapSec = (ts - _prevTickAt) / 1000
if _prevTickAt !== null && ts > _prevTickAt:
    gapSec = (ts - _prevTickAt) / 1000
    if state._maxTickGapSec === null || gapSec > state._maxTickGapSec: state._maxTickGapSec = gapSec
    if (state.tradeCount - 1) > 20
       && (state._maxTickGapAfter20TradesSec === null || gapSec > state._maxTickGapAfter20TradesSec):
        state._maxTickGapAfter20TradesSec = gapSec
    if gapSec >= 300: state._lastLongTickGapEndAt = ts

if this._substantialTickBnb != null:
    if state._recentCumStartTs != null && ts - state._recentCumStartTs > 55000:
        state._recentCumBnb = 0
        state._recentCumStartTs = ts
    state._recentCumBnb = (state._recentCumBnb || 0) + bnbAmount
    if state._recentCumStartTs == null: state._recentCumStartTs = ts
    if state._recentCumBnb >= this._substantialTickBnb:
        state.lastSubstantialTickAt = state.lastSubstantialTickAt === null
            ? ts : Math.max(state.lastSubstantialTickAt, ts)
        state._recentCumBnb = 0
        state._recentCumStartTs = ts
```
- `lastTickAt` update is T4a; gap stats and substantial T4b. `tradeCount` already incremented at top of processTick (L2536), so `tradeCount-1` = trades before this tick.
- 足额阈值默认由构造器 `setSubstantialTickBnb(fp.substantialTickBnb=0.01)` 设置（`_substantialTickBnb` 非 null）；`setSubstantialTickBnb(v)` 仅 `Number.isFinite(v) && v>0 ? v : null`。
- `_recentCumBnb/_recentCumStartTs` 初始 undefined（Rust Option None）；`||0`/`== null` 语义保留。

### 5.10 钱包段 activity 写点（L4081–4128）
```
state._activityEvents.push({ ts: tick.timestamp, w: walletAddr, buy: isBuy, bnb: bnbAmount,
                             bn: tick.block_number, li: tick.log_index })
if blockNumber !== null && blockNumber !== undefined:          # 局部 Number 化值
    _bfn = Number(blockNumber)
    if Number.isFinite(_bfn):
        _bf = state._blkFlow.get(_bfn) || {b:0,s:0}; state._blkFlow.set(_bfn,_bf)
        if isBuy: _bf.b += bnbAmount else _bf.s += bnbAmount
        if _bfn > state._blkFlowMax: state._blkFlowMax = _bfn
        if state._blkFlow.size > 96:
            _lim = state._blkFlowMax - 64
            for k of state._blkFlow.keys(): if k <= _lim: delete k
if tick.block_number != null:
    _ab = Number(tick.block_number)
    if Number.isFinite(_ab):
        _m = state._actBlockTs; if (!_m) _m = state._actBlockTs = new Map()
        _prev = _m.get(_ab)
        if (_prev === undefined || tick.timestamp > _prev) _m.set(_ab, tick.timestamp)
        if (_m.size > 64):
            _cut = Math.max(tick.timestamp, state.lastTickAt || 0) - 60000
            for [k,v] of _m: if (v < _cut) delete k
if walletAddr:
    _fs = state._walletFirstSeenTs.get(walletAddr)
    if (_fs === undefined || tick.timestamp < _fs): state._walletFirstSeenTs.set(walletAddr, tick.timestamp)
this._noteFollowCrowd(state, walletAddr, isBuy, tick.timestamp)
this._pruneActivityEvents(state, tick.timestamp)
```
- 注意两套 block 值：`_activityEvents.bn/li` 原始 tick 字段；`_blkFlow`/`_actBlockTs` 用 Number 后有限值；`_actBlockTs` 剪枝阈值用 `Math.max(tick.timestamp, state.lastTickAt||0)-60000`，`state.lastTickAt` 此时在直推路径是**上一 tick**（lastTickAt 更新在价格段更后），defer 路径 applyWalletTick 时已更新为当前/最新；保留该时序差。
- `_walletFirstSeenTs` 只对真值 walletAddr，min 更新；`_activityEvents` 对 wallet null 照 push。

### 5.11 块收盘/涨跌链（L3029–3087，`priceReliable` 且 `blockNumber !== null`）

```
if state._curBlock === null || blockNumber > state._curBlock:
    if state._curBlock !== null:
        if state._curBlockClose !== null && state._prevBlockClose !== null && state._prevBlockClose > 0:
            _blockDrop = (state._prevBlockClose - state._curBlockClose) / state._prevBlockClose * 100
            if _blockDrop > 0 && (state._maxBlockDropPct === null || _blockDrop > state._maxBlockDropPct):
                state._maxBlockDropPct = _blockDrop
        if state._curBlockClose !== null && state._prevBlockClose !== null && state._prevBlockClose > 0:
            _blockRise = (state._curBlockClose - state._prevBlockClose) / state._prevBlockClose * 100
            if _blockRise > 0:
                if state._maxBlockRisePct === null || _blockRise > state._maxBlockRisePct:
                    state._maxBlockRisePct = _blockRise
                state._blockRiseRing.push({ ts, pct: _blockRise })
        _riseCutoff = ts - BLOCK_RISE_RECENT_WINDOW_MS(30000)
        while state._blockRiseRing.length && state._blockRiseRing[0].ts < _riseCutoff: shift
        state._prevBlockClose = state._curBlockClose
        if state._curBlockClose !== null:
            state._blockCloseRing.push(state._curBlockClose)
            if state._blockCloseRing.length > 4: shift
    state._curBlock = blockNumber
    state._curBlockClose = null
    state._curBlockHigh = null
if blockNumber === state._curBlock:
    state._curBlockClose = priceBnb
    if state._curBlockHigh === null || priceBnb > state._curBlockHigh:
        state._curBlockHigh = priceBnb
    else if state._curBlockHigh > 0:
        _intraDrop = (state._curBlockHigh - priceBnb) / state._curBlockHigh * 100
        if state._maxBlockDropPct === null || _intraDrop > state._maxBlockDropPct:
            state._maxBlockDropPct = _intraDrop
```
- 仅 `priceReliable` tick 进入（chainLate/outlier/0/尘不进）；`blockNumber` 已 Number 化；`blockNumber < _curBlock` 无分支（忽略）；`_curBlock === null` 首个可靠 tick 开块且不结算。
- 同块第二次可靠价若 `priceBnb <= _curBlockHigh`（含相等）进入 else 分支计算 intraDrop（相等时 0，可把 null 置 0，JS 细节）。
- 写点与 `recentMaxBlockRisePct`/`recentBlockDropPct` 读点公式见 §4.3；`_blockRiseRing` 剪枝用当笔 `ts`，读点用 `now-30000`。
- `maxBlockDropPct` 发 raw；`maxBlockRisePct` 发 toFixed(2)。

### 5.12 `_tradedBlkWin*`（L3362–3379）
```
_tradedBlkWin30s(state, now) = _tradedBlkWin(state, now, 30000)
_tradedBlkWin60s(state, now) = _tradedBlkWin(state, now, 60000)
_tradedBlkWin(state, now, windowMs):
    m = state._actBlockTs
    if !m || m.size === 0: return 0
    cutoff = now - windowMs
    n=0
    for ts of m.values(): if ts >= cutoff n++
    return n
```
- 闭下界 `>=`；无上界；仅计数，不关心插入序；`m` 的 key 是有限块号、value 是 block 最新 ts（`_prev===undefined || ts > prev` 才更新）。写点/剪枝见 §5.10。

### 5.13 `crowdWallets30s`（`_buildFactorMap` L11121–11131 内联）
```
if !_need('crowdWallets30s'): return null
lo = now - 30000; grp = new Map()
for e of state._activityEvents:
    if !e.buy || e.ts < lo || e.ts > now || e.bn == null: continue
    k = String(e.bn) + '|' + Number(e.bnb).toFixed(6)     # JS 字符串化/ jsnum toFixed
    if !grp.has(k): grp.set(k, new Set())
    if e.w != null: grp.get(k).add(e.w)
return grp.size > 0 ? grp.size : null
```
- 与 tiny 相反：有上界 `e.ts > now` 跳过；下界闭；`e.bn == null` 跳过；组创建先于 w 判断；不依赖钱包非 null；返回组数非钱包数。
- `Number(e.bnb).toFixed(6)` 的 `toFixed` 必须 `jsnum`；`e.bn` 字符串拼接按 JS `ToString`（数值整数→十进制）。

### 5.14 `_scanRecentTicks`（L6504–6534）与 crash/rise 读点（L9974–10021/11587–11591）

```
_scanRecentTicks(state, now, buyTs):
    rateCut = now - RATE_WINDOW_MS(300000)
    csCut   = now - fp.crashSpeedWindowMs(10000)
    rsCut   = buyTs > 0 ? Math.max(rateCut, buyTs) : Infinity
    reliable = []; csWh=0; csWhT=0; riseTrough=Infinity; riseTroughTs=0; riseRn=0
    for tk of state._recentTicks:
        if tk.priceReliable && Number(tk.priceBnb) > 0:
            reliable.push({ t:Number(tk.ts), p:Number(tk.priceBnb) })
        if tk.priceReliable && tk.ts >= csCut:
            _p = Number(tk.priceBnb)
            if _p > csWh: csWh=_p; csWhT=tk.ts         # 严格 >，首达峰优先
        if tk.ts >= rsCut && tk.priceReliable && Number(tk.priceBnb) > 0:
            riseRn++
            if Number(tk.priceBnb) <= riseTrough:      # <= 最近触谷
                riseTrough=Number(tk.priceBnb); riseTroughTs=tk.ts
    reliable.sort((a,b) => a.t - b.t)                  # 稳定升序
    return { reliable, csWh, csWhT, riseTrough, riseTroughTs, riseRn }
```
- 调用点 L9974–9981：仅当 `_needAny(_SCAN_RECENT_FACTOR_KEYS)` 时跑一次；`_rsPos = state._lastPositionKey ? state._positions.get(state._lastPositionKey) : null`；`_rsBuyTs = Number(_rsPos?.buyTime) || 0`。
- crashSpeed（L9989–9997）与 risePct5m/riseVel5m（L10010–10021）公式见 §4.4 #79–#81；输出在字面量 L11587–11591；`reliable` 供 T4c trend 使用（T4b 不输出 trend 键，但共享该单趟结果结构）。

### 5.15 `priceBackToAlmostLaunch` 与锚 API（**T4b 实现锚 API + 纯 helper；T4h 接线 full build**；L12037–12052 / L12221–12239）

完整公式/边界见 §4.4 #82。要点：
- 模块级 `_cheatGatePriceAnchor: Option<IndexMap<String, Anchor{minVsLaunch: Option<f64>}>>`，初始 `None`（**T4b `price_back.rs` 持有/实现**）。
- `markCheatGateEvaluated(tokenAddress, vsLaunchPct) -> bool`：`!tokenAddress` 返回 false；否则在 map[lowercase(tokenAddress)] 写 `{minVsLaunch: Number.isFinite(vsLaunchPct) ? vsLaunchPct : null}`，返回 true。
- `getCheatGatePriceAnchor(token)`：查 `token || ''` lowercased；无/无 map→null；返回 anchor 对象（minVsLaunch）。
- `clearCheatGatePriceAnchor(token)`：无 map→false；否则 `delete(lowercased(token))` 返回 bool。
- 构建块：**lookup 用 `state.tokenAddress` 原样（未 lowercase）**；`mark` 写入用 lowercase → 大写 token 地址永远不命中（JS 现状，§8.6 Q5）；fixture 用真实 JS `buildFactorMap`（全小写成写回用例、大写 raw miss 用例）录制。
- 分层：**内部锚字段 `minVsLaunch: Option<f64>`**；**helper 返回值 = 键域 `Option<i64>`（0/1/null）**。锚存在时用 `factors.currentVsLaunchPct`（完整路径字面量恒在场）更新内部锚（`!= null` 才更新；`Math.min` 含 NaN 传播）；helper 输出 `min != null ? (min <= 10 ? 1 : 0) : null`；无锚→null。
- 子集快路径：无本键在 fast list；但 `_buildSubsetFactorMap` L9309–9328 在 `_hasCheatAnchor` 时也会计算 `_curVsLaunchVal` 并更新 anchor.min（不发射 priceBack 键）；T4i 需保持该副作用（T4b 仅标注）。
- T4b 实现与分片验收（**QA B3/R1/R2 已落定，不再留「或延后」**）：
  - T4b 实现锚 API（`markCheatGateEvaluated`/`getCheatGatePriceAnchor`/`clearCheatGatePriceAnchor`；lowercase 写、raw 读）与纯 helper `compute_price_back_to_almost_launch(vs_launch: Option<f64>, token: &str, anchors: &mut ...) -> Option<i64>`（内部锚 `Option<f64>` → 返回 0/1/null 与 §4.4 #82 `integer 0|1|null` 一致）；完整构建里 `current_vs_launch_pct` 由上游因子表提供（T4c 未接线时恒 None），T4h 接线后直接出 0/1。
  - **T4b 验收范围**：`fa-t4b-priceback-001` 用**真实 JS oracle**：`buildFactorMap` 录可达 null 用例（无锚；大写 token `mark('0xAbC',...)` 后 raw lookup miss；`mark(null)` 且无可靠价；清锚）与真实 JS static API ops（`markCheatGateEvaluated`/`getCheatGatePriceAnchor`/`clearCheatGatePriceAnchor` 返回值、lowercase 写入、`mark(null)/NaN→minVsLaunch=null`、`!token→false`、get 两种大小写命中）。**不定义 JS 不存在的 `computePriceBackToAlmostLaunch` oracle op**；helper 0/1 真值表为 **Rust 单测**（固定 JS L12037–12052 表达式期望：`Some(60)`→0、`Some(8)`→1、`Some(10)`→1、`Some(10.01)`→0、min 单调只减、重 mark 复位、`Some(NaN)`→Math.min→NaN→0、锚 min=null 首个可靠 vs 接管、大写 raw miss 返回 null），并登记与 `_test_cheat_gate_engine` CD381 的 JS 期望锚定；`vs=NaN` 等 JS build 不可达分支仅在 Rust 单测覆盖并注明不可由 JS build 直接录制。
  - **T4h 集成验收范围**：`fa-t4h-cheat-anchor-001` 在 T4c `currentVsLaunchPct` 真值接线后 full `buildFactorMap` 级 0/1/min 推进副作用/大写 raw lookup miss（`_test_cheat_gate_engine` CD381）。两份验收各自必过，非二选一。

### 5.16 T4b 相关 `FACTOR_PARAM_DEFAULTS`（L793–940）

| 参数 | 缺省 | 使用键/点 |
|---|---:|---|
| `activityWinMs` | 10000 | act 10s 窗、`actTradesPerSec` 分母、`_pruneActivityEvents` cutoff（2×） |
| `activityWinLongMs` | 360000 | `_pruneActivityEvents` cutoff（max(2×win, 本值)） |
| `quietThresholdMs` | 60000 | quiet 状态机 gap 阈值 |
| `quietExitActiveWinMs` | 600000 | `_snapshotQuietExit` 活跃窗 `big/othersBuy` |
| `quietExitTailWinMs` | 180000 | `_snapshotQuietExit` 尾窗 `tailBuyEx` |
| `firstBigBuyerMinBnb` | 0.3 | quietExit `big` 阈值（`>=`） |
| `substantialTickBnb` | 0.01 | 构造 `setSubstantialTickBnb` 默认阈值；足额水位累计 |
| `crashSpeedWindowMs` | 10000 | `_scanRecentTicks` csCut |
| `crashSpeedMinDtMs` | 3000 | crashSpeed 分母下限 |
| `riseMinTicks` | 8 | rise 谷最小可靠 tick 数 |
| `riseMinElapsedMin` | 0.1 | riseVel5m 分母下限 |
| `netBuyWinBlocks` | 20 | `blkNetBuyRatioPct` 块窗 |
| `netBuyWinTrades` | 20 | 短窗 + activity prune floor |
| `netBuyWinLongTrades` | 100 | 长窗 + activity prune floor |

其余 T4b 调线常量（硬编码、不可 factorParams 覆盖）：`ACT_DENSITY_MIN_BNB=0.05`、`SPLIT_BUY_MIN_N=3`、`TINY_BUY_CROWD_WIN_MS=60000/DUST=0.0029/TINY=0.049`、`TRADED_BLK_WIN30S_MS=30000/60S=60000`、`BURST_STALL_GAP_MS=30000`、`LONG_TICK_GAP_RECORD_MIN_SEC=300`、`TICK_GAP_AFTER_EARLY_TRADES=20`、`BLOCK_RISE_RECENT_WINDOW_MS=30000`、`MAX_DROP_WINDOW_MS=10000`、`RATE_WINDOW_MS=300000`、`ALMOST_LAUNCH_PCT=10`、`_blockGapRing` 64、`_blkFlow` 96/64、`_actBlockTs` 64/60000、`_activityEvents` floor+32、`_relPriceTrend` 64/2×`CHG_LONG_TREND_WINDOW_MS`(600000)、`_blockRiseRing` 30s 剪、`_blockCloseRing` 4。

---

## 6. 与 T4a 已实现字段/接口的依赖

| T4a 状态/接口 | T4b 消费点 | 说明 |
|---|---|---|
| `processTick` 返回/emit 结构、`FaTick` 字段、`walletAddr`/`isBuy`/`bnbAmount`/`tokenAmount`/`blockNumber`/`logIdx`/`ts` 局部值 | 全部 T4b 写点 | 不得改 T4a 局部计算顺序 |
| `priceReliable` / `chainLate` / `priceOutlier` / `_acceptPrice` | `_relPriceTrend`、max5s/max10s、块链、quietExitPrice | `priceReliable = !chainLate && priceBnb>0 && !priceOutlier && bnbAmount>=minPriceUpdateBnb` |
| `lastTickAt`（Math.max 防回拨）、`firstTickAt`、`tickCount`、`tradeCount` | quiet/burst/gap/idle、after20、rate | gap 判定必须在 `lastTickAt` 更新前（quiet/burst）；after20 用 `tradeCount-1` |
| `firstBlockNumber`、`_firstBuyAt`、`_firstBlockBuy*`、`_relPriceBnb`、`_relFirstPriceBnb`、`_minRelPriceBnb`、`_firstBuyPriceBnb`、`_tradedBlockPrices/_tradedBlockCount`、`_lifetimeVolumes` | T4b 不直接产出对应键，但 `_perTokenLaunch`/`firstBuyPriceBnb` 供 quietExitVsLaunch；`_tradedBlockPrices` 供 T4c（非 T4b） | 不修改 T4a 语义 |
| `_perTokenLaunch(state)` + `richer-core::launch_price::floor_launch_price_bnb` | `quietExitVsLaunchPct` | 锚=`floorLaunchPriceBnb(perTokenLaunch, _firstBuyPriceBnb)`（无 `_relFirstPriceBnb` 兜底） |
| `state._walletNetTokens`（T4a 钱包段） | quietExit `latchHold` | raw wallet key；`get(wallet)\|\|0` |
| `state._recentPrices` / `_lastChainBlock/_lastChainLogIdx` | 仅影响 `priceReliable` 判定（T4a） | T4b 不直接读写 |
| `_createEmptyState` 全字段 | T4b 写字段初值（见 §3） | T4b 不新增 state 字段 |
| `resolvePlatforms`/platform 分支 | `quietExitVsLaunchPct` 用 `_perTokenLaunch`（T4a 保留 gang/未知平台 null） | 不删分支 |
| `richer_core::fa_shared_constants::AGGREGATOR_ROUTER_ADDRS`（9 址小写）、`GMGN_ROUTER_ADDR`、`is_aggregator_router_addr*`/`is_gmgn_router_addr` | `tradesRouterPct`/`gmgnRouterBuySharePct` 写点 | 查表前 `String(trader).toLowerCase()`；只买 |
| `richer_core::jsnum`（`to_fixed`/`to_fixed_to_f64`/`round`/`parse_float`/`number_to_string`） | 全部 rounded 键与 `crowdWallets30s` 键拼装 | 禁止 `format!`/`f64::round()` |

下游（后续切片）对 T4b 状态依赖（只列接口，不属 T4b 验收实现）：
- T4c：`_relPriceTrend`、`_tradedBlockPrices`、`_relPriceTrendLastPruned`；`currentVsLaunchPct`（供 full build priceBack/T4h 接线；T4b helper 接收注入 vs）。
- T4e：`_blockGapRing`（`blockGapLe1Pct16/64`）。
- T4b：`_walletEvents`/`_firstBigBuyer` 写点（Lead 签，quietExit 快照）；T4f：`_positions/_lastPositionKey`（risePct5m）。
- T4g：`_recentTicks`/`_scanRecentTicks`。
- T4f：`markEntryActivity` 读 `_activityEvents`（同环；本 T4b 负责写点）。
- T4i：`_SUBSET_FAST_KEY_LIST` 36 个 T4b 键 + `_TRIGGER_CHEAP_KEY_LIST` 17 个 T4b 键 + 其余键在完整/needed 路径占位。

---

## 7. 停用服务/默认值投影（T4b 相关）

- T4b 不含 narrative/GMGN/cheat 投影键；**主要耦合键**是 `priceBackToAlmostLaunch`：未设锚（模块级 `_cheatGatePriceAnchor=null` 或未 `markCheatGateEvaluated`）时**必须输出 `null`**（fail-closed，条件裸比较恒 false）；不得删键或改 0。T4b 阶段默认输出 null + 实现锚 API/helper（helper 级 0/1 验收），T4h 接线后 full build 出 0/1（§4.4 #82/§5.15）。
- `risePct5m`/`riseVel5m`：无持仓（`setBuyState` 未调用/`_positions` 空）时按公式恒 `null`；T4b 默认输出 null（不冒充 0）；**T4b 自身通过最小 `_positions` 种子验收非 null**（§4.4 #80–#81），不得因 T4f 未实现而删键或跳过。
- quietExit 五键在 T4b 写点未回推/缺失时：从未 quiet→`null`；quiet 已触发但 `_walletEvents` 空/`_firstBigBuyer` null → `quietExitBigBuyers=0, quietExitOthersBuyBnb=0, quietExitTailBuyBnbEx=0, quietExitEndWithSell=0, quietExitLatchHoldPct=null`（快照对象仍创建并定格）——必须按实际 state 输出，不得省略；defer 定格旧态照实（§2.5 c2）。
- `tradesRouterPct`/`gmgnRouterBuySharePct` 是现役策略键（非停用服务）；无 router 买时 `tradesRouterPct=0`、`gmgnRouterBuySharePct=null` 语义不得改动。
- `gmgnWalletStats`/`onlineProfile`/`gmgnPreBuy` 等服务不投影 T4b 键；`_maintainCls` 轨迹（T4g）与本片 T4b 状态独立（`_recentTicks` vs `_clsTicks`），`_maintainCls=false` 不得影响 T4b 键。

---

## 8. 对拍 fixture、测试锚、Rust 结构与验收

### 8.1 Fixture 录制（沿用 T4a schema/编码；QA B3 可执行改动清单）

- 复用 `scripts/rust-parity/core-fixture-codec.cjs` 的编码协议（`$jsNumber`/`$jsUndefined`/`$jsMap`/`$jsSet`/`$jsThrow`）与 T4a §9.1 顶层结构；新增目录 `rust/fixtures/fa/t4b/`（小 fixture 进 git），录制脚本 `scripts/rust-parity/record-fa-t4b-fixtures.cjs`；每个 fixture 记录 `sourceSha256`（基线 JS 各源文件 sha）、`baselineCommit: "093732b3"` 与顶层 `projection {slice:"M1-T4b", sliceKeys:[82], sliceKeyCount:82, sliceKeySha256:"e0ea6a6d…c1b1b6", factorKeysProjection:"T4a∪T4b(120)"|"T4b(82)", expectIds:[...]}`。
- **harness 参数化（必须；当前 `fa-t4a-fixture-harness.cjs` 硬编码阻断 T4b）**：
  1. **slice 参数**：把 `T4A_KEYS`/`projectFactors`/`getFactorKeys` 的硬编码改为 slice 配置表（可新建 `fa-fixture-harness.cjs` 或给 T4a harness 加 `options.slice` 并保留 T4a 默认行为）：
     - `M1-T4a`：projection=`T4A_KEYS`(38)，getFactorKeys 全量期望=`T4A∪GRADUAL`(61)，出窗=23；
     - `M1-T4b`：投影**推荐 `T4A_KEYS ∪ T4B_KEYS`=120 键**（同时保 T4a 回归；也可配置 82 键）；`projectFactors(factors, projectionKeys)` 必须断言 JS `factors` 全部投影键 `hasOwnProperty`；`events[].factors` 与 `buildFactorMap`/`processTick`/`applyWalletTick` 返回一律用同一投影；`getFactorKeys` 全量期望=`T4A_KEYS ∪ T4B_KEYS ∪ GRADUAL_KEYS`=**143**（硬断言 143，取消 `expectedSorted.length !== 61` 硬编码），JS oracle 仍记录全量 490/sha；T4b 的 `getFactorKeys` 用例限空实例（`preFilter=null`、feed off；preFilter 出窗实例仍为 23 键，不在 T4b 断言 143）。
     - 新切片后续按同表扩展（T4c 后 223 等，T4i 才 490），禁止再写死单切片。
  2. **expectIds 参数（可选/向后兼容）**：`executeFixture(def, {slice, expectIds})` 支持按 slice 校验，但**仅对声明了顶层 `expectIds` 的 T4b/新 fixture 强制**：`def.expect` 键集合 ≡ 声明 `expectIds`（缺/多即抛）；已有 T4a 32 个 fixture 顶层**无** `expectIds` 字段 → harness 在未声明时跳过该校验（或由录制器回填），**不得打断既有 T4a 27/32 fixtures 的录制/回放**。T4b 新 fixture 顶层落 `expectIds` 与 `eventsExpectCount`；录制器 `mkDef` 同步生成；事件期望逐条按 JS 实录（含 `applyWalletTick` 使用旧 `tick.timestamp` 的 now 差异，§2.5）。
  3. **新增 op（全部为真实 JS 可达入口）**：`pruneRelPriceTrend`（`fa._pruneRelPriceTrend(state, now)`，支持 op.now 覆盖）；`markCheatGateEvaluated`（**真实 JS static** `fa.constructor.markCheatGateEvaluated(token, vs)`）、`clearCheatGatePriceAnchor`、`getCheatGatePriceAnchor`（同 `flex` 类静态入口，返回真实 JS 锚对象/null）。**不新增 `computePriceBackToAlmostLaunch`**：JS 基线不存在该 helper 导出，禁止用 JS 侧手写适配器伪造 oracle；`priceBackToAlmostLaunch` 的 fixture 期望一律由真实 JS `buildFactorMap` 录制（无锚/大写 raw miss/`mark(null)`+无可靠价/清锚等 JS build 可达 null 用例），完整 build 级 0/1 归 T4h 集成（`fa-t4h-cheat-anchor-001`/CD381）；T4b helper 的 0/1 真值表为 Rust 单测，固定 JS 表达式 L12037–12052 期望并登记（§5.15）。
  4. **沿用 ops**：`registerToken`、`processTick`（含 `deferWallet`/`emitFactors`）、`applyWalletTick`、`buildFactorMap`、`buildTriggerFactorMap(neededKeys=null)`、`getTokenState`、`getInstanceState`、`getStats`、`getFactorKeys`、`setSubstantialTickBnb`、`setPreFilter`、`patchTokenState`、`pruneActivityEvents`、`pruneRecentTicks`、`newFa`/`useInstance`、`resetShared`。
- **状态白名单扩展（T4a harness `ALL_STATE_FIELDS` + Rust `encode.rs` 双向）**：`_blockGapRing`, `_blockGapLast`, `_lastTickGapBlocks`, `_maxTickGapSec`, `_maxTickGapAfter20TradesSec`, `_lastLongTickGapEndAt`, `_lastTickGapSec`, `lastSubstantialTickAt`, `_quietSpanMs`, `_quietSurgeStartTs`, `_quietSurgeBuyBnb`, `_quietSurgeSellBnb`, `_quietExitPriceBnb`, `_quietExitSnap`, `_burstStallMs`, `_burstWaveStartTs`, `_burstWaveBuyBnb`, `_burstWaveSellBnb`, `_burstWaveBuyN`, `_blkFlow`, `_blkFlowMax`, `_actBlockTs`, `_walletFirstSeenTs`, `_relPriceTrend`, `_relPriceTrendLastPruned`, `_max5sRisePct`, `_max10sDropPct`, `_curBlock`, `_curBlockClose`, `_curBlockHigh`, `_prevBlockClose`, `_maxBlockDropPct`, `_maxBlockRisePct`, `_blockRiseRing`, `_blockCloseRing`, `totalRouterBuyBnb`, `gmgnRouterBuyBnb`, `_walletEvents`, `_firstBigBuyer`, `_positions`, `_lastPositionKey`。
  - `patchTokenState` 的 Map/Set 值用 `$jsMap`/`$jsSet`；`_positions` 以 `$jsMap` 编码，值最小 `{buyTime: number}`（`risePct5m` 只读 `buyTime`）；`_lastPositionKey` 为 string/null；`_walletEvents`/`_firstBigBuyer`/`_positions` 用于 T4b 独立对拍（生产写点归 T4f/T4d）。
  - **Rust `encode.rs` 必改清单**：`EXTRA_STATE_FIELDS` 增补上述全部字段并加入 `is_allowed_state_field`；**`encode_state_field`（实际函数名；L191）** 快照逐键编码（`_quietExitSnap` 对象/null、`_blkFlow` `$jsMap` 数值键、`_actBlockTs` `$jsMap`/null、`_walletFirstSeenTs` `$jsMap`、`_relPriceTrend`/`_blockRiseRing`/`_blockCloseRing`/`_walletEvents` 数组、`_relPriceTrendLastPruned` 对象/null、`_firstBigBuyer` 对象/null、`_positions` `$jsMap`、`_lastPositionKey` string/null，其余标量）；`patch_state_field` 对称解码（数值键 Map 需保序；`$jsNumber` NaN/Infinity/-0 走 codec）；`state.rs` 把 `_positions: Vec<()>` 换为 `IndexMap<String, PositionSeed>`（`PositionSeed` 至少 `buy_time: Option<i64>`，T4f 后续扩展不改编码形状），`_last_position_key: Option<String>` 已有。**JSON 键名必须保持 JS camelCase**（整体状态快照逐键比较）：Rust 字段 `snake_case` 经 serde `rename_all="camelCase"` 或手写编码映射为 `QuietExitSnap` `{big, tailBuyEx, endSell, latchHold, othersBuy}`、`PositionSeed` `{buyTime}`（T4f 扩展 `buySignalAt/buyPriceBnb` 等仍 camelCase）、`RelPricePoint` `{ts, price, blk}`、`BlockFlow` `{b, s}`、`BlockRiseEntry` `{ts, pct}`、`_walletEvents` `{ts, w, buy, bnb}`、`_firstBigBuyer` `{wallet, tokens}`——不得输出 snake_case。Rust 快照/补丁与 JS 逐键往返单测。
- **投影与 oracle**：所有期望由真实 JS 运行产生（禁手写）；`projectionKeys` 全 `hasOwnProperty`；非有限值用 `$jsNumber`；`-0` 用 `$jsNumber:"-0"`；不依赖 `git show` 历史文件。
- **events 期望**：每次 emit 记录 `{instance,name,tokenAddress,tick全字段,factors投影}`；`emitFactors:false` 无事件；defer 两段各一条（验证价格段/钱包段 T4b 键差异 §2.5）；`applyWalletTick` 无 state 抛错走 `$jsThrow`（T4a 文案）。

### 8.2 建议 fixture 清单（必含）

| fixture id | 场景 | 关键断言/覆盖键 |
|---|---|---|
| `fa-t4b-default-001` | 仅 `registerToken(createdAtMs=T0,totalSupply=1e9)` 后 `buildFactorMap(now=T0+60000)` 无 tick | 82 键空态默认值集中锁（按实测逐组，41 null + 41 zero）：**null（41）**`actAvgTradeBnb,actNewTradersRatio,actTradersPerBnb,splitBuySharePct90,buyTickBnb,quietExitBigBuyers,quietExitEndWithSell,quietExitLatchHoldPct,quietExitOthersBuyBnb,quietExitTailBuyBnbEx,quietExitVsLaunchPct,quietSurgeSec,burstWaveSec,idleSecSinceLastSubstantialTick,idleSecSinceLastTick,maxTickGapAfter20TradesSec,maxTickGapSec,prevTickGapBlocks,prevTickGapSec,secSinceLastLongTickGap,tinyBuySharePct60s,crowdWallets30s,tradesNetBuyRatioLongWin,tradesNetBuyRatioShortWin,blkNetBuyRatioPct,gmgnRouterBuySharePct,maxBlockDropPct,maxBlockRisePct,recentMaxBlockRisePct,recentBlockDropPct,chg3Pct,chg5Pct,chg10Pct,chg30Pct,chg60Pct,chg300Pct,priceMa60SlopePct,reboundFromLow5sPct,risePct5m,riseVel5m,priceBackToAlmostLaunch`（含全部 6 个 quietExit*）；**0（41）**`actBuyBnb,actBuyers,actNetBnb,actNewTraders,actSellBnb,actSellers,actTotalBnb,actTotalBnb15s,actTotalBnb300s,actTotalBnb30s,actTotalBnb60Ex15,actTotalBnb60Ex15Buy,actTotalBnb60s,actTotalBnb90Ex60,actTotalBnb90Ex60Buy,actTotalBnb90s,actTraders,actTrades,actTradesPerSec,actTradesPerSec30s,anchor15sMaxBuyBnb,anchorTickIsBuy,tailBuyBnb4s,tailBuyBnb6s,splitBuyBnb90,splitBuyWallets90,quietSpanMs,quietSurgeBuyBnb,quietSurgeSellBnb,burstStallMs,burstWaveBuyBnb,burstWaveBuyN,burstWaveSellBnb,tradedBlkWin30s,tradedBlkWin60s,buyCount60s,tradesNetBuyShortWinBnb,tradesRouterPct,max5sRisePct,max10sDropPct,crashSpeedPctPerSec`；state `_quietExitSnap/_quietExitPriceBnb=null` 等。同时 `getTokenState` 空态字段；`getFactorKeys` 记录 JS 490/sha 与 Rust 已实现 143 键 |
| `fa-t4b-window-001` | 买卖混排 tick（含 wallet null、边界 ts=now-W / now-W-1、远窗外、旧事件）；**分别录制**：直推、同序 defer+apply、乱序 defer apply、defer 价格段/钱包段双 emit | 按 §2.5 **单类表**逐键对拍（(a)47 精确；(b)22 浮点容差/tie 避让；(c)13 逐臂期望）：`actBuyBnb/SellBnb/NetBnb/TotalBnb/Trades/Traders/Buyers/Sellers/NewTraders/TradersPerBnb/NewTradersRatio/AvgTradeBnb/TradesPerSec/30s`、`tailBuyBnb4s/6s`、`splitBuy*`、`anchor*`；边界 `now-activityWinMs` 计入 / -1 不计；defer 价格段 emit 滞后、wallet 段补齐；**不对 (c) 键断言直推≡乱序**；events 逐条按 JS 实录（旧 `tick.timestamp` now） |
| `fa-t4b-window-multi-001` | 15/30/60/90/300s 窗精确边界（**`now-W` 计入、`now-W-1` 排除**，含 W=15000/60000/90000/300000/300001）；`activityWinMs`/`activityWinLongMs` 覆盖；老事件触发 `_pruneActivityEvents`（含 >floor+32、floor 保尾笔、恰 cutoff 保留、到达序裁剪差异记录） | `actTotalBnb15s/30s/60s/90s/300s`、`actTotalBnb60Ex15/90Ex60/60Ex15Buy/90Ex60Buy`、`splitBuyBnb90/Wallets90/SharePct90`；`getTokenState._activityEvents` 长度/裁剪结果 |
| `fa-t4b-anchor-001` | 同秒多笔 `(ts,bn,li)` 全排列（含 defer 乱序回推）、无坐标裸 tick、同块等 li 后入环胜、无坐标不抢带坐标、无行空态；`buyTickBnb` 0.09995/0.1/bnb=0/非买；**无坐标按到达序属 §2.5(c)3 分别录期望** | `anchorTickIsBuy`、`anchor15sMaxBuyBnb`、`buyTickBnb`；覆盖 `_test_anchor_tick_chain_order` A/B 与 `_test_early_pullback_hold_refined_factors` G |
| `fa-t4b-tiny-001` | 案源 15 笔转写（60.2s 边界/尘线 0.0029/小额 0.049/卖/NaN/0/未来 ts 无上界）；同块同额 5 钱包+跨块；`crowdWallets30s` 上界 now 与 bn=null | `buyCount60s`、`tinyBuySharePct60s`、`crowdWallets30s`；精确 13/84.62、3/66.67、0/null；crowd 组数 2；含 `_test_dust_padded_crowd_arm` E2/E4 两端口径 |
| `fa-t4b-netbuy-router-001` | 尾 20/100 笔边界（25 笔、150 笔）、全卖→-100、空环→null/0/null、`netBuyWinTrades/LongTrades` 覆盖；**直推 vs 乱序 defer 分别录期望**（示例：netBuyWinTrades=2 + B1.0@1s/B0.5@2s/S2@3s：直推 `-300 / 0.5`，sell 先入环 `100 / 1.5`，LongWin 均 `-33.33`）；router 9 址（GMGN/其它/非路由/卖/大小写）；`blkNetBuyRatioPct` 块窗 N=20/N=5/空块/无块号/旧块/defer | `tradesNetBuyRatioShortWin/LongWin/ShortWinBnb`、`tradesRouterPct`、`gmgnRouterBuySharePct`、`blkNetBuyRatioPct` |
| `fa-t4b-quiet-burst-001` | quiet 59999/60000、二次静默重开、小 gap 不覆盖、卖苏醒笔、ts guard（旧行）、`quietThresholdMs` 覆盖（**含 0/负阈值 quirk：负 gap 可触发、`quietSpanMs` 可负、snap 创建**）；burst 29999/30000、短 gap、二次、卖不计 BuyN、旧行、quietThresholdMs 不影响 burst；两族独立（30~60s 只开 burst） | `quietSpanMs/quietSurgeBuyBnb/quietSurgeSellBnb/quietSurgeSec`、`burstStallMs/burstWaveBuyBnb/burstWaveSellBnb/burstWaveBuyN/burstWaveSec`；`now` 推进两 `Sec` 变化；负阈值锚见 §4.2 #38 |
| `fa-t4b-quietexit-001` | 种 `_walletEvents`/`_firstBigBuyer`/`_walletNetTokens`（及/或后续 T4f 写点）复现 LAB 时间线；**分别录直推 / defer-all-then-apply / 每 tick process 后立即 apply 三种时序**；quiet 触发定格后 apply 不重算；出口可靠/尘/outlier、二次 quiet 覆盖、卖收尾/买收尾/同 ts tie、尾窗 180s 内外、latch 未建、无 quiet 全 null；`quietExitVsLaunchPct` 高开(4.53)/低开(5.00)/滚动最低不垫低/未知平台+首买价非零仍 null/`launchPriceBnb>0` 注入；`quietExitOthersBuyBnb` 首个真值断言 | `quietExitBigBuyers/OthersBuyBnb/TailBuyBnbEx/EndWithSell/LatchHoldPct/quietExitVsLaunchPct`；直推/参考场景精确 `1/0.1/0.1/1/80/11.21`，defer-all `0/0/0/0/null`（两路共享 vs/span/surge）；负/零持仓 rounding 边界（`Math.round(-0.5)`→`-0` 编码）；`_firstBigBuyer` 未建/已建两分支 |
| `fa-t4b-gap-idle-001` | idleSecLastTick 无 tick/null/now 前推/now<lastTickAt 钳0；maxTickGapSec 299/300/1047；after20 恰 20 笔豁免 vs 21 笔计入、早期长空窗排除、短 gap 不覆盖；prevTickGapSec 同秒0/旧乱序不更新；prevTickGapBlocks 首块 null/同块0/空8块9/负差钳0/缺块号；secSinceLastLongTickGap 299不记/300记/now 推 599/600 | #47–#53 全键；`getTokenState._maxTickGap*`、`_lastLongTickGapEndAt`、`_blockGapRing` |
| `fa-t4b-substantial-001` | 默认阈值 0.01 单笔/累计触发；`setSubstantialTickBnb(1)` 多笔累计跨阈值；55s 窗口过期重置（恰 55000 不重置、55001 重置）；卖计累计；负/0；`setSubstantialTickBnb(null/0/负/NaN)` 关；触发后 `lastSubstantialTickAt` Math.max 防回拨；`idleSecSinceLastSubstantialTick` | #47；state `_recentCumBnb/_recentCumStartTs/lastSubstantialTickAt`；补 `_test_stall_sell_leg` B 未覆盖的 55s 窗/关闭/Math.max |
| `fa-t4b-block-001` | 块收盘链：单块内先涨/回落 9.09；相邻对 45.45；相邻涨 50/60；`maxBlockRisePct` 2 位 vs `maxBlockDropPct` raw；迟到/回退块号忽略；缺块号不更新；同块等值可靠价 intra=0 → null→0 quirk；`recentBlockDropPct` 环滑出（4 闭合）与 window w=1..3；`recentMaxBlockRisePct` 恰 30s 计入/30.001 出窗、as-of now | #65–#68；state `_curBlock*`、`_blockCloseRing`、`_blockRiseRing`、`_maxBlock*` |
| `fa-t4b-blockwin-gap-001` | `_actBlockTs` 同块多笔算1/新 ts 刷新/晚到旧块不覆盖/块号 null/有限性；>64 prune 60000 边界（直推/defer 的 `lastTickAt` 裁剪时序差分别录）；`_blkFlow` 同块乱序和/`_blkFlowMax` 不回拨/size>96 `<=max-64` 删除；`tradedBlkWin30s/60s` 恰 30s/60s 边界与 as-of 推进 | #54/#55/#62、#51；state `_actBlockTs`/`_blkFlow`/`_blkFlowMax` |
| `fa-t4b-momentum-001` | `_relPriceTrend` 仅可靠价（outlier/尘/chainLate 不进）；`chg3/5/10/30/60/300` 边界（恰 cutoff 计入、无更早首价、断流冻结、空→null）；`priceMa60SlopePct` 边界 `t-60000` 归前窗/前窗空/断流冻结；`reboundFromLow5sPct` 5000/5001 边界/末即低 0/outlier隔离；`max5sRisePct` 5000 边界/单调不回退/裁剪后不回退（用 `_pruneRelPriceTrend` 与 600s）；`max10sDropPct` 10000 边界/跨块缓跌/回弹再跌/慢跌/0；`crashSpeedPctPerSec` 窗高点首达/分母钳3s/无暴跌0；**`risePct5m/riseVel5m` `patchTokenState` 种 `_positions/_lastPositionKey` 最小 `{buyTime}` 种子**验非 null（37.5/375）+无仓 null/样本<8/`riseMinElapsedMin` 钳；`_pruneRelPriceTrend` 64阈/600s/保存 `_relPriceTrendLastPruned`；加 `_pruneRecentTicks` 64/300s 边界 | #69–#81；state `_relPriceTrend/_relPriceTrendLastPruned/_max5sRisePct/_max10sDropPct/_positions/_lastPositionKey`；defer 双 emit 逐条按 JS 实录 |
| `fa-t4b-priceback-001` | **T4b 分片验收（真实 JS oracle）**：`buildFactorMap` 录可达 null 用例（空态无锚；大写 token `mark('0xAbC',...)` 后 raw lookup miss；`mark(null)` 且无可靠价；清锚）；真实 JS static API 契约（`markCheatGateEvaluated`/`getCheatGatePriceAnchor`/`clearCheatGatePriceAnchor`，lowercase 写、`!token→false`、`mark(null/NaN)→minVsLaunch=null`、get 两种大小写命中/clear 后 null）；**不设 JS 不存在的 helper oracle op** | #82；state/shared 锚快照。**helper 0/1 真值表为 Rust 单测（固定 JS L12037–12052 期望：60→0、8→1、10→1、10.01→0、重锚/清锚/NaN→0/大写 raw miss null）**；**full build 0/1 归 T4h 集成 `fa-t4h-cheat-anchor-001`（T4c 接线后）/CD381**，非二选一 |
| `fa-t4b-params-001` | 全 T4b 相关 factorParams 覆盖（activityWinMs/activityWinLongMs/quietThresholdMs/quietExit*/firstBigBuyerMinBnb/substantialTickBnb/netBuyWin*/crashSpeed*/rise*）；非法/缺省合并；**随机/参数域含 `quietThresholdMs<=0` 时按 §4.2 #38 负 gap quirk 录期望** | 各相关键随参数变化；其余键不变 |
| `fa-t4b-defer-order-001` | 固定 seed tick 流，**三种时序**：直推；`processTick(deferWallet:true)` 全跑后按链序 apply；同前但**乱序 apply**；另加每 tick process 后立即 apply | **直接引用 §2.5 单类表**（82 键各归一类）：(a)47 集合/整数/布尔/窗口过滤一致；(b)22 浮点容差≤1e-9、rounded-from-float 避 tie；(c)13（`tradesNetBuy*`×3、quietExit 五键、无坐标 anchor×2、tradedBlkWin×2、priceBack）逐臂录 JS 期望并标 `pathDependent`；events 两条/多条形状与旧 ts now 逐条比对 |
| `fa-t4b-random-001..N` | 确定性 PRNG 200–500 tick（种子落 fixture）：direct/defer+乱序、chainLate、outlier、尘、缺 block/li、0/负/NaN bnb、随机参数（含 `quietThresholdMs<=0` quirk 如纳入）、跨 quiet/burst/long-gap 阈值、跨块涨跌、随机 `patchTokenState` 种子（walletEvents/firstBigBuyer/positions） | 每个检查点 82 键全量；边界 fuzz（§8.4）；**非有限输出排除或 `$jsNumber` 编码；随机长流必触发 `tradesNetBuy*` 尾窗差异，禁止按直推≡乱序 defer 断言** |
| `fa-t4b-emit-errors-001`（或复用 `fa-t4a-emit-off-001`/`fa-t4a-errors-001`） | `emitFactors:false` 不构建不 emit（无 events）；`applyWalletTick` 无 state 抛 T4a 文案且不增 `walletDeferredApplied`；T4b 键事件为空 | 事件形状/错误 `$jsThrow`；与 T4a 同名 fixture 复用或 T4b 版本断言 82 键事件为空 |
| `fa-large-t4b-001`（可选，182） | 历史窗口 1–2 token 全量 tick（链上序 + 随机钱包回推序） | 82 键每检查点；大文件不入 git，登记 `fixture-index.json`（182 路径+sha256） |

### 8.3 现有 JS 测试锚（行为重放清单 / 源码锁处理 / 基线红）

> 所有测试均零 DB 零网络；以下为 **2026-12-24 基线实测**（Node v23.4.0，语义基线 `093732b3`）。重放行为断言进 Rust 单测/fixture；纯 JS 源码锁（正则/字符串）改为 Rust 结构/行为断言，不照搬字符串。
> **6 个含基线红的测试**（与 T4b 实现无关的陈旧锁/新臂漂移）：`_test_activity_window_factors`（H1）、`_test_mm_tail_quiet_arm`（A1/B1/C1/C3 + D1 末臂表）、`_test_max10s_drop_factor`（D4）、`_test_fa_early_trades_factors`（F5）、`_test_high_hold_gap90_arm`（C1/D1/D2）、`_test_high_hold_gate_arms`（C2/C3/C5/E7/F5/G7/H5/I7/J7）。**验收只重放各行标注的「可重放行为段」**；不得把基线红算作实现回归，也不得直接整文件重放当验收。

| 测试文件 | 基线实测 | T4b 段/关键断言 | 重放说明（可重放段 / 基线红） |
|---|---|---|---|
| `test/_test_activity_window_factors.cjs` | 49 过 / **1 红（H1）**，exit 1 | A–G（act 8 键、窗口边界、defer 乱序、firstSeen min、裁剪、空窗、参数）；L（actTotalBnb、低活跃真假值、窗口边界）；H 源码锁 | **可重放 A–G/L**（行为全过）；H1 基线红=源码正则找 `_activityFactors(state, now)` 旧两参签名（现三参）→ 改 Rust 结构断言（无系统钟/0.05 等），不算实现回归 |
| `test/_test_activity_window_multi.cjs` | 24/24 | A/A5b（15/30/60/90/300 边界精确值）、A+（anchor 三键/乱序）、B（与 10s 同源）、C（乱序）、D（裁剪长窗）、F（60Ex15/90Ex60/Buy 含边界）、E 探针源码锁 | 全 A–F 行为重放；E 源码锁改键集/结构断言 |
| `test/_test_anchor_tick_chain_order.cjs` | 23/23 | A1–A11（ts→bn→li→后入环胜/无坐标）、B1/B2（乱序/defer 循环排列）、B3（15s max 不受定序）、C 事故真腿（P19 已删，现用 steady 类型字符串可由 T4b fixture 转写） | A/B 全重放；C 归属策略/门层（用真实 tick 序列进 fixture 的 anchor 帧值 + 类型字符串可选）；无坐标到达序差异见 §2.5(c)3 |
| `test/_test_netbuy_window_factors.cjs` | 44 过 / 0 红 | A–K（尾 20/100、边界、乱序、null/-100、asOf、裁剪 floor、参数、探针、长窗截断） | 行为 A–G/K 全重放；**C 段仅 4 笔事件（n≤20/100 窗口）同尾集特例，乱序==正序成立**——不得外推为 n>窗口 的乱序收敛（(c)1 尾窗按到达序）；H/J 源码锁改结构/键集 |
| `test/_test_tiny_buy_crowd_arm.cjs` | 38 过 / 0 红 | A1–A11（案源 13/84.62、无上界、尘线/小额线、原始笔数 vs crowd、as-of 防前视、裁剪）；B–D FP 臂/门层不属 T4b | A 全重放；B–D 归 M3/FP，但保留其引用帧值作 fixture 场景 |
| `test/_test_split_buy_arm.cjs` | 21 过 / 0 红 | A1–A5（90s/≥3笔/边界/null wallet/零买 share null/分母含未达标） | A 全重放；B–C FP 臂归 M3 |
| `test/_test_uptrend_cognition_factors.cjs` | 75 过 / 0 红 | D1–D5（actTradersPerBnb/NewTradersRatio/AvgTradeBnb 阈值/null/wallet null/defer） | D 全重放 |
| `test/_test_mm_late_type.cjs` | 20 过 / 0 红 | A1/A1b（actTradesPerSec/30s）、A2/A2b（tradedBlkWin30/60） | 这几段重放；其余键归 T4e/T4c |
| `test/_test_signal_source_factors.cjs` | 73 断言全过 / exit 0 | A/B/E（recentBlockDropPct）、D（**quietSpanMs/quietSurgeBuyBnb/quietSurgeSec 三键**）、G（快照）、I（quietExitVsLaunchPct/floor/平台缺；标题 4.54 为陈旧标签，断言表达式为 **4.53**）、J（**quietExit 四键 big/tailBuyEx/endSell/latchHold + quietSurgeSellBnb**，**不断言 `quietExitOthersBuyBnb`**） | T4b 段全部重放（A/B/D/I/J）；C/F 等非 T4b 略；`quietExitOthersBuyBnb` 首个真值断言见 `fa-t4b-quietexit-001` |
| `test/_test_burst_wave_factors.cjs` | 19 过 / 0 红 | A1–A7（阈值/边界/重开/短 gap）、B1–B3（与 quiet 独立/参数）、C1（ts guard）、D 探针/快照、E 源码 | A–D 全重放；E 源码改结构断言 |
| `test/_test_quiet_hold_low_turnover_type.cjs` | 17 过 / 0 红 | 仅类型/条件表；其中引用 `actTotalBnb60s/minMcap180s` 的边界整表可保留为门层回归（T4b 只供键） | 不属 T4b FA 行为验收；键探针已由 T4b 覆盖 |
| `test/_test_stall_sell_leg.cjs` | 134 过 / 0 红 | **B 段（L116–149）是 `idleSecSinceLastSubstantialTick` 专门 FA 单测**（B1a–B1d/B2a/B2b：0.01 恰线、卖向累计、两笔 0.006 累计 38→28、探针收键） | B 段 FA 行为重放（原 spec 漏列）；新 fixture 只补 55s 窗/`setSubstantialTickBnb` 关闭/`Math.max` 防回拨 |
| `test/_test_dust_padded_crowd_arm.cjs` | 40 过 / 0 红 | **E2/E4 直接验 FA `buyCount60s/tinyBuySharePct60s` 两端口径与 60s 边界**（实时只喂 ≥0.001 vs 回放全喂两端一致；恰 60s 前 FA 计入 vs 快照近窗不计） | E2/E4 FA 段重放（原 spec 漏列）；A–D FP 臂归 M3 |
| `test/_test_mm_tail_quiet_arm.cjs` | 8 过 / **5 红**，exit 1 | A1/B1/C1/C3 版本/臂表源码锁红；D1 最终门臂列表 deepEqual 红（其前 T4b 键值断言通过）；D1 含 `tailBuyBnb4s/6s/prevTickGapBlocks/Sec/maxTickGapSec/blockGapLe1Pct16` 端到端 | **可重放 D1 的 T4b 键值段**（到末臂表比较之前）；A–C FP 臂归 M3；5 红均为基线陈旧/新臂漂移，不算实现回归 |
| `test/_test_max10s_drop_factor.cjs` | 24 过 / **1 红（D4）**，exit 1 | A/B/C（随机序列暴力对拍）/D/E；D4 源码锁 `:196` 搜索旧字面量 `state._relPriceTrend.push({ ts, price: priceBnb });` | **可重放 A/B/C/E**（行为全过）；**D4 基线红原因**：现行 JS L2861 是 `... push({ ts, price: priceBnb, blk: blockNumber });`（多了 `blk`）→ `iPush=-1`，写点须在 push 之后的断言失败（**不是**因中间插入 `_updateDipState`/`_tradedBlockPrices`）→ 改 Rust 结构断言，不算实现回归 |
| `test/_test_fa_backtest_speedups.cjs` | 7 过 / 0 红 | A1/A2（`_max5sRisePct` 增量 vs 自带的 `max5sRiseRef` 参考实现 L35–36，300 笔随机，含零价/尘）；**不调用 FA 内部 `_max5sRiseOf`** | A 全重放（Rust 直接以增量写点对参考实现） |
| `test/_test_price_ma_slope.cjs` | 10 过 / 0 红 | A–E（精确值/边界/空/null/原料隔离/断流冻结/探针） | 全行为重放 |
| `test/_test_rebound_from_low5s.cjs` | 19 过 / 0 红 | A–F（空/尘、阴跌0、精确反弹、5000/5001 边界、断流冻结、案源） | 全行为重放 |
| `test/_test_traded_block_chg.cjs` | 13 过 / 0 红 | 原料 `_tradedBlockPrices` 写点在 T4a；`tradedBlkChg*` 属 T4c | **不属 T4b 行为重放**（T4c 负责） |
| `test/_test_fa_early_trades_factors.cjs` | 20 过 / **1 红（F5）**，exit 1 | A–E（netBuyLongWin 与 tradesRouterPct 公式/口径反证/全史实时/零值/探针）；F5 源码/状态锁红（`_earlyBuyBnb/_earlyFamousBuyBnb` 仍在 state） | **可重放 A–E**（行为全过）；F5 改 Rust 结构断言，不算实现回归 |
| `test/_test_gmgn_router_share.cjs` | 7 过 / 0 红 | A1–A4/B1–B3 | 全行为重放 |
| `test/_test_mm_heavy_sell_pressure_arm.cjs` | 16 过 / 0 红 | F1–F6（blkNetBuyRatioPct 20块边界/参数/空块/仅卖买/无块号/乱序/defer/旧键保留） | F 全重放；A–E FP 臂归 M3 |
| `test/_test_mm_recent_block_rise.cjs` | 11 过 / 0 红 | B1/B2（maxBlockRisePct/recent 边界/负涨不记/迟到块忽略/案源）+ B3 键登记 | B 行为重放；A/C 臂归 M3 |
| `test/_test_high_hold_gap90_arm.cjs` | 11 过 / **3 红**，exit 1 | C1/D1/D2 注册表/模板 `?v=505` 锁红；A1–A5 全过（maxTickGapAfter20TradesSec 边界/豁免/subset 同值） | **可重放 A1–A5**；B/C 臂归 M3；3 红为基线陈旧锁 |
| `test/_test_high_hold_gate_arms.cjs` | 58 过 / **9 红**，exit 1 | C2/C3/C5/E7/F5/G7/H5/I7/J7 红（新臂/版本/模板锁；E7 被新臂 `hhr_price_vs_mean180_low` 抢先命中）；B4b 过（secSinceLastLongTickGap 299/1047/834/599/600） | **只重放 B4b FA 段**；其余红为基线新臂漂移，不算实现回归 |
| `test/_test_fourmeme_fa_factors.cjs` | 42 过 / 0 红（当前 repo 可跑） | scenarioMaxBlockDrop / scenarioOutOfOrderBlock / scenarioIdle / scenarioCrashSpeed / scenarioListFactors(T185 chg5/10/30) / 键集白名单（T4b 键登记） | 这些场景行为重放；键集/探针断言按 Rust 部分键集（T4a+T4b+渐进=143）更新；**JS 测试内部调用 `git show 7cbbdee:...`（L147/L1034）**——JS oracle 录制时固定当前基线输出与 sha，**Rust fixture/重放不得依赖 `git show`/历史 commit** |
| `test/_test_recent_ticks_scan.cjs` | 25 过 / 0 红 | A/B/C/D（scan 输出/reference 对拍、crashSpeed、rise、asOf 防前视、源码锁、单调用挂点） | A–C 行为重放；D 源码锁改结构断言 |
| `test/_test_early_pullback_hold_refined_factors.cjs` | 16 过 / 0 红 | G1/G2（buyTickBnb 同锚定序/原值/边界） | G 段全重放；其余键属 T4g |
| `test/_test_cheat_gate_engine.cjs` | 181 过 / 0 红 | CD381 段（priceBackToAlmostLaunch null/0/1/重锚/清锚） | 归 T4h 集成（T4c 接线后 full build 0/1）；T4b 锚 API 真值/JS 可达 null 用例由 `fa-t4b-priceback-001` 真实 JS 录制，helper 0/1 真值表为 Rust 单测（§4.4 #82/§5.15） |
| `test/_test_backtest_trigger_factor_subset.cjs` | 18 过 / 0 红 | 键集/子集 | T4i/键完整性（见 §4.5）；T4b 只验 82 键默认/完整路径 |
| `test/_test_burst_cooldown_exit.cjs` | 28 过 / 0 红 | FA 段属 `_bcRing/_bcArm`（初值 `_bcRing: null`/T4f） | **不属 T4b**（plan 列但为 T4f）；不重放 |
| `test/_test_leg_gap_split_shape.cjs` | 13 过 / 0 红 | 属 T4c 键 | **不属 T4b**；不重放 |
| `test/_test_wash_wallet_arm.cjs` | 24 过 / 0 红 | 属 T4a/T4d 键 | **不属 T4b**；不重放 |

> 基线红汇总（6 个文件，均非 T4b 实现回归）：`_test_activity_window_factors`（H1 源码锁）、`_test_mm_tail_quiet_arm`（A1/B1/C1/C3 + D1 末臂表）、`_test_max10s_drop_factor`（D4 源码锁）、`_test_fa_early_trades_factors`（F5 源码/状态锁）、`_test_high_hold_gap90_arm`（C1/D1/D2）、`_test_high_hold_gate_arms`（C2/C3/C5/E7/F5/G7/H5/I7/J7）。QA 重放只跑各行「可重放段」。

### 8.4 Rust 模块结构建议（`richer-fa`，避免与 T4a state 冲突）

> 现有 T4a 代码采用 **扁平模块**：`src/{lib,config,state,shared,types,util,encode,lifecycle,prefilter,flap_p0,process_tick,wallet,factor_map}.rs`（无 `factor_map/` 目录）。T4b **不新建 `TokenState`、不复制字段/常量**；以独立扁平模块 + 纯函数实现，经现有 `process_tick.rs`/`wallet.rs` 的预留槽位按 JS 顺序调用；`factor_map.rs` 内接入 T4b 键发射（或拆出 `t4b_factors.rs` 供 `factor_map.rs` 调用，避免与现有 `factor_map.rs` 路径冲突）。
>
> 现有 `state.rs` 的 `TokenState` 已按 T4a §3.3 预留全部字段（snake_case，如 `_activity_events: Vec<Value>`/`_recent_ticks: Vec<Value>`/`_rel_price_trend: Vec<Value>`/`_blk_flow: IndexMap<i64, Value>` 等）；T4b 应把本片用到的 `Value` 占位替换为强类型子结构（在 `types.rs` 定义，如 `ActivityEvent { ts, w, buy, bnb, bn, li }`、`BlockFlow { b, s }`、`RelPricePoint { ts, price, blk }`、`QuietExitSnap { big, tail_buy_ex, end_sell, latch_hold, others_buy }`（**序列化 JSON 键须 camelCase `big/tailBuyEx/endSell/latchHold/othersBuy`**）、`BlockRiseEntry`、`WalletEvent`、**`PositionSeed { buy_time: Option<i64> }`（`_positions: IndexMap<String, PositionSeed>`，替换现有 `Vec<()>` 占位；JSON 键 `buyTime`，T4f 扩展字段 `buySignalAt/buyPriceBnb` 等仍 camelCase、不改编码形状）**），**保持字段名/初值/序列化形状与 T4a §9.1 state 快照兼容**（T4a 测试不得回退；本 spec 全文用 JS 原名，Rust 按 snake_case 映射但编码键恒 camelCase）。`encode.rs` 的 `EXTRA_STATE_FIELDS`/`encode_state_field`/`patch_state_field` 必改清单见 §8.1。

建议新增（扁平）模块：
```
src/
  activity.rs          # _activity_factors (5.1), tiny_buy_crowd (5.2), activity_event_write+blk_flow+act_block_ts+wallet_first_seen (5.10), prune_activity (wrapper)
  flow.rs              # net_buy_win (5.4), blk_net_buy_ratio (5.5), traded_blk_win (5.12), router write/read (4.2 #63/#64), crowd_wallets_30s (5.13)
  quiet_burst.rs       # quiet state machine + snapshot_quiet_exit (5.7), burst state machine (5.8), quiet/quietExit/burst key reads
  gaps.rs              # block gap ring write (L2505), tick gap stats + substantial watermark (5.9), idle/gap key reads
  block_window.rs      # block close/rise/drop chain (5.11), maxBlockDropPct/maxBlockRisePct/recent* readers
  momentum.rs          # chg_of_window, rebound_from_window_low, price_ma_slope, max5s_rise_last, max10s_drop, rel_price_trend push/prune, scan_recent_ticks, crash/rise
  price_back.rs        # price_back_to_almost_launch helper + markCheatGateEvaluated/get/clear anchor API (T4b implements; T4h wires build vs currentVsLaunchPct; 5.15)
  t4b_factors.rs       # emit T4b 82 keys in full/subset-compatible shape; shared helpers; neededKeys placeholder rules (§4.5); called from factor_map.rs
  tests/fa_t4b_*.rs    # unit + fixture runner tests（或 rust/fixtures 驱动）
```
- 签名建议：所有 helper 显式 `now_ms: i64` / `ts: i64`；`activity_factors(state: &TokenState, now_ms: i64, needed: Option<&IndexSet<String>>, fp: &FactorParams) -> ActivityFactors`；writer 函数接收 `&mut TokenState` 与 `FaTick`/局部值；builder 接收 `&mut TokenState`（T4b `price_back` 锚副作用；T4h 仅接线 full build 的 `current_vs_launch_pct`）并写 `FactorMap`。
- 不得在 T4b 模块内建立隐式全局可变状态；唯一模块级锚 `_cheatGatePriceAnchor` 属 **T4b `price_back`/SharedFaState（T4b 实现 mark/get/clear API）**，T4h 只负责把 `current_vs_launch_pct` 接线进 full build 并做集成验收；禁止 `SystemTime::now`/网络/DB；浮点舍入统一 `richer_core::jsnum`；`IndexMap/IndexSet` 保序；`_activityEvents`/`_recentTicks`/`_relPriceTrend`/`_walletEvents` 用 `Vec`。
- `Cargo.toml` 无需新依赖（仅 `richer-core` + serde/serde_json；T4a 已定 `indexmap`/`sha1` 如尚未加入由 T4a 引入）。

### 8.5 验收清单（T4b）

1. `cargo test -p richer-fa` 全绿、零警告；零 DB/零网络；无 `SystemTime::now()`/`std::time::SystemTime`；数值输出无 `format!`/`f64::round()` 替代 `jsnum`。
2. **键数/哈希**：§1.1 82 键全在完整 `build_factor_map` 输出（空态与正常态均在场，无缺失）；T4b 键清单 sha 复核 `e0ea6a6d...c1b1b6`（本轮键集不变）；T4a+T4b 部分 `get_factor_keys`（空实例）期望 = 38+82+23 = **143** 键（排序 `$jsSet`），JS oracle 仍记录 490/sha；T4i 最终锁 490。
3. **JS↔Rust 对拍**：§8.2 全部 fixture 经 `compare.cjs` PASS（编码 T4a §9.1；非浮点逐位、浮点 ≤1e-9、rounded 键精确十进制且 float→rounded 键避十进制 tie、缺失≠null、events 顺序/全字段）；`fa-t4b-default-001` 空态 82 键默认值按 §8.2 的 41 null + 41 zero 精确分组通过。**harness 前置项**：slice 参数化、`expectIds` 仅对 T4b/新 fixture 强制（T4a 既有 32 fixture 缺省跳过/回填，不打断）、`pruneRelPriceTrend`/锚 API 等真实 JS 可达新 op、`ALL_STATE_FIELDS` 扩展、Rust `encode.rs` 新字段双向含 camelCase（§8.1）。
4. **现有 JS 行为 oracle 重放**：§8.3 表格各行「可重放行为段」通过；**6 个基线红文件按 §8.3 只重放标注段**（不得整文件当验收）；源码锁按 Rust 结构断言替代；`_test_fourmeme_fa_factors` 行为重放用当前基线固定输出/sha，**Rust fixture/重放不依赖 `git show 7cbbdee`**；`_test_mm_tail_quiet_arm` D1 的 T4b 键值段通过（末臂表红不计）；`_test_stall_sell_leg` B 段与 `_test_dust_padded_crowd_arm` E2/E4 纳入重放。
5. **辅助方法精确单测**（§5）：
   - `_activityFactors`：`_needSet/_needSplit` 开关、嵌套多窗、闭下界/无上界、firstSeen min、anchor tie、split 第二遍、空窗 0/null；
   - `_tinyBuyCrowdFactors` 尘/小额线、无上界；`crowdWallets30s` 有上界/捆组；
   - `_netBuyWinFactors` 尾窗/空环/全卖/参数；`_blkNetBuyRatioPct` 块窗/空块/无块号/剪枝；
   - `_tradedBlkWin*`/`_actBlockTs` 更新与剪枝；`_prune*` 三函数边界；
   - quiet/burst 双状态机（阈值含线、lastTickAt 更新前判 gap、ts guard、独立、as-of Sec、reset）；`_snapshotQuietExit` 五字段（hi 排除、act/tail 窗、latch、tie、Math.round）；
   - lastTickAt/after20/long gap/substantial 55s 窗累计；
   - 块收盘链（首块/结算时序/块内回落/等值0 quirk/迟到忽略/环剪枝）；
   - 动量纯函数（边界 5000/10000/60000/120000/300000、断流冻结、无更早首价、逆扫 break、顺序累加）；
   - `_scanRecentTicks`（可靠提取稳定排序、csWh 首达严格>、rise `<=` 最近触谷、buyTs=0 Infinity、asOf 窗）；
   - `crashSpeed` 分母钳、rise 三件门槛（`_positions` 最小种子）；`priceBack` 锚 API + helper 真值表（min/重锚/清锚/大写 raw lookup miss）。
6. **边界/反例专项**：`now-W` 计入 vs `now-W-1` 排除；`actNewTraders` firstSeen 恰 cutoff；anchor 完全同位后入环胜；`buyTickBnb` 原值 0.09995/0.1；tiny 恰 0.0029/0.049、无上界；crowd 有上界；netBuy 空环 null vs 全卖 -100；blkNet 空块占时间；`maxTickGapAfter20TradesSec` 20 笔豁免；secSinceLongGap 299/300/600；quiet 59999/60000、burst 29999/30000；**`quietThresholdMs<=0` 负 gap quirk**；quietExit 只可靠价/滚动最低不入分母/未知平台+首买价非零→null/`launchPriceBnb>0` 注入/`4.53`；`maxBlockDropPct` raw/同块等值→0；`chg` 空 null/无更早首价；`rebound` 5000/5001；`max10s` 10000/10001、`70@11s→30`/`64@11s→36`；`crashSpeed` 无暴跌 0；rise 样本<8 null；`tradesRouterPct` 0.6+0.6+0.6→33.33；`priceBack` helper null/≤10 含 10。
7. **两阶段/defer（§2.5 单类表按实际 JS 逐臂对拍）**：§2.5 价格版 vs wallet 版 T4b 键分别对拍；双 emit 形状/顺序且 `applyWalletTick` emit 用旧 `tick.timestamp`；`emitFactors:false` 不构建不 emit；`applyWalletTick` 无 state 抛错（T4a 文案）不增 walletDeferredApplied；**直推 vs 同序 defer vs 乱序 apply 分别录期望**：按 §2.5 单类表 (a)47/(b)22/(c)13（`tradesNetBuy*`/quietExit 五键/无坐标 anchor/tradedBlkWin 裁剪/priceBack 不要求互等），浮点容差、rounded 避十进制 tie。
8. **占位/T4i 对照**：完整路径 `neededKeys` 的 T4b 占位按 §4.5；请求非 fast-list T4b 键回落慢路径；fast-list T4b 键在 `_buildSubsetFactorMap` 与全量逐键一致（可由 T4i 最终验收，T4b 至少保证 helper 可共享）。
9. **停用投影默认值**：`priceBackToAlmostLaunch=null`（无锚，helper 级覆盖 0/1）、`risePct5m/riseVel5m` 无仓 null + 最小 `_positions` 种子非 null、quietExit 空态**六键全 null**（§8.2 default-001）均按 §7 输出，不删键不改语义。
10. **记录与留痕 / Lead 门项**：新发现古怪行为回填本 spec §1.4/§8.6 与 `divergence.json`；**跨切片归属签字**：§1.3 裁定（T4b 写 `_relPriceTrend` push/prune、动量纯函数、块收盘链与 block gap；T4a 保留 `_tradedBlockPrices` 与 prune 本体；T4c/T4e 只读）须 Lead 签字并同步 `ledger.json`/`test-matrix.json` 与 T4a/T4c spec；**T4e 切片 spec 落盘时必须签收同一裁定**（本 spec 不改 JSON）。

### 8.6 OPEN-QUESTIONS（默认按 Lead 默认“严格逐位复刻 JS”落定）

| # | 问题 | JS 事实 | 默认裁定（严格复刻） |
|---|---|---|---|
| Q1 | T4b 键依赖的 processTick 写点归属（T4a §5 原标 `[T4c]`/`[T4c/e]`） | `_relPriceTrend.push` → `_updateDipState` → `_tradedBlockPrices` → `_max5sRisePct` → `_max10sDropPct` → `_pruneRelPriceTrend` → trend 回调（L2861–2902）；块收盘/涨跌链 L3029–3087 是 T4b 键的直接原料 | **已裁定（待 Lead 签字，§1.3/§8.5 #10）**：T4b 实现 `_relPriceTrend` push/prune、动量纯函数、块链与 block gap；T4a 保留 `_tradedBlockPrices` 链（`process_tick.rs` 现有 34.2 不动）与 `_prune*` 本体；T4c 只读复用不重写；T4e 用独立 `_blkCur` 不写 T4b 块链；T4a/T4c spec 与 plan 已同步，T4e spec 落盘时签收；无“或延后” |
| Q2 | `priceBackToAlmostLaunch` 在 T4b 清单但依赖 T4c/T4h | 构建块 L12037 依赖 `currentVsLaunchPct`(T4c)+`_cheatGatePriceAnchor`(**T4b 实现 API**)，在 cheat 投影后 | **分片验收（不再留“或延后”）**：T4b 实现锚 API（`markCheatGateEvaluated`/`get`/`clear`）与纯 helper（`-> Option<i64>`）；`fa-t4b-priceback-001` 用真实 JS build 录可达 null + 真实 JS static API 契约，helper 0/1 真值表为 Rust 单测（固定 JS 表达式期望）；T4h 在 T4c `currentVsLaunchPct` 接线后用 `fa-t4h-cheat-anchor-001`/CD381 验 full build 级 0/1 与 min 副作用；两份验收各自必过 |
| Q3 | `quietExit*` 依赖 `_walletEvents`/`_firstBigBuyer`（T4f/T4d 写点） | 真实写点在 `_applyWalletAggregation` L3766/L3879；T4b 只做 quiet 状态机与 `_snapshotQuietExit`；快照在 quiet 触发时定格、defer 不重算 | T4b 实现 quiet 状态机与 `_snapshotQuietExit`（L6988–7020）；`_walletEvents`/`_firstBigBuyer` 写点仍 T4f/T4d；T4b fixture 通过 `patchTokenState` 种子 + 实际 defer 时序覆盖直推/defer-all/交错 apply 分支（§2.5 c2/§8.1/§8.2）；fixture 必须分别录期望，不要求五键跨路径一致 |
| Q4 | `risePct5m/riseVel5m` 依赖 `_positions/_lastPositionKey` | 无仓/无 buyTime 时 `_rsBuyTs=0` → 两键恒 null；有仓读 `pos.buyTime` | **T4b 内闭环（不再延后）**：T4b 在 Rust `state.rs`/`encode.rs` 落最小 `PositionSeed{buyTime}` 种子支持（`_positions: IndexMap<String, PositionSeed>`、`patchTokenState` `$jsMap`），`fa-t4b-momentum-001` 种种子验非 null + 无仓 null/样本<8/钳 0.1；T4f 后续扩展字段不改编码形状 |
| Q5 | `_cheatGatePriceAnchor` 大小写 quirk | `markCheatGateEvaluated` 写 lowercase key；build lookup 用 raw `state.tokenAddress`；大写地址不命中 | 不修；fixture 主用全小写 token 地址，另设 `jsOnly` 用例锁定 raw lookup 不命中；登记 divergence |
| Q6 | `_activityEvents.bn/li` 原始类型 vs Number | `anchor` 用 `Number.isFinite(e.bn/li)`（字符串→缺失）；`crowd` 用 `e.bn + '\|'` 字符串化（字符串数值与数字同文本）；`_blkFlow`/`_actBlockTs` 用 Number 后有限值 | Rust `FaTick` typed（`Option<i64>`）按 T4a Q10，fixture 仅喂规范数值；若未来接字符串 row，须按 JS quirk 分路径（anchor 按 raw 非数处理/crowd 按 JS ToString），登记 `jsOnly`，不在 T4b 主路径加弱类型兜底 |
| Q7 | `maxBlockDropPct` raw 与同块等值→0 | 输出 `state._maxBlockDropPct` 未舍入；同块后续可靠 tick 价格相等时 else 分支 `_intraDrop=0` 可把 `null` 置 `0`；`maxBlockRisePct` 则 toFixed(2) | 严格复刻：raw 输出、等值 quirk 保留；`fa-t4b-block-001` 加专门断言；不得顺手“统一舍入/修 quirk” |
| Q8 | 代码/注释不一致：`ALMOST_LAUNCH_PCT` 注释 20 vs 常量 10；`CHG_TREND_WINDOW_MS` 死常量；plan `_buildFraction` 不存在 | 代码 `ALMOST_LAUNCH_PCT=10`；prune 用 2×`CHG_LONG_TREND_WINDOW_MS`；`crowdWallets30s` 内联 L11121 | 以代码为准（10 / 600000ms / 内联公式）；本 spec 已注明；不改 JS |
| Q9 | 乱序/无上界造成的顺序差异与浮点尾差（QA B1/R3） | act/tiny 无上界；crowd/blkNet/tradedBlkWin 有自身窗口；`_recentTicks`/`_activityEvents` 到达序；**`tradesNetBuy*` 尾窗按到达序（不收敛）、quietExit 五键定格于 quiet 触发、`applyWalletTick` emit 用旧 `tick.timestamp` 作 now**；`_chgOfWindow` 等依赖 ts 顺序 | Rust 保序结构；按 §2.5 **单类表**（优先级 (c)>(b)>(a)，82 键唯一归类：(a)47/(b)22/(c)13）：**(a)** 集合/整数/布尔/窗口过滤一致；**(b)** 浮点容差≤1e-9（rounded-from-float 避 tie 或按容差）；**(c)** 逐臂按 JS 实录期望（标 `pathDependent`），**不得断言直推≡乱序 defer**；events 级旧 now 正交适用（§2.5(c)4） |
| Q10 | `_max5sRisePct` 新实现只用 `_max5sRiseOfLast`；`_max5sRiseOf` 保留 | 写点 L2886 用 Last；全量版仅测试参考；两者对随机序列等价 | 生产实现 `_max5sRiseOfLast`；保留等价性单测（参考实现）；不要求暴露 `_max5sRiseOf` API |
| Q11 | 上游 T4a spec §5.2 已固定 `_pruneActivityEvents/_pruneRecentTicks` 公式；T4b 是否重定义 | JS T4a 本体固定（Rust `state.rs` 已实现）；T4b 仅调用点/`now` 传参（`tick.timestamp`） | **函数本体归 T4a（`state.rs:362/383`）**；T4b 只提供 wallet 段/价格段调用点（§1.3 第 5/9 条），不重复实现第二份；§5.3 公式为核对复述 |
| Q12 | `tradesRouterPct`/`gmgnRouterBuySharePct` 写点在价格段（defer 时用 tick.trader 路由），是否属 T4b 独立实现 | 写点 L2600–2609（processTick 价格段、无需 sender）；读点 L11001–11008 | T4b 实现写点与读点（依赖 core `routers` 常量）；与 wallet 段无关；defer 价格段/直推都计一次 |
| Q13 | `quietExit` 快照的 `othersBuy`/`tailBuyEx` 累加顺序与 `_walletEvents` 裁剪 quirk | `_walletEvents` push 需 walletAddr && bnb>0（T4f）；裁剪从头部遇 `ts<cut` 直到首个不满足（乱序旧行插尾可滞留，读点 e.ts<=hi/窗过滤）；定格在 quiet 触发瞬间不重算 | T4b 只读 `_walletEvents` 按 JS 原序累加；T4f 写点按原样保留；fixture 种 `_walletEvents` 时按原序构造，并测乱序旧行读过滤、`OthersBuyBnb` 真值（无 JS 单测，首个断言在 `fa-t4b-quietexit-001`） |
| Q15 | `quietThresholdMs` 负/0 的触发语义（QA B4） | 判定 `ts-lastTickAt >= quietThresholdMs` 无正数前提；负阈值下负 gap 触发、`quietSpanMs` 负、snap 用旧 tick（`e.ts<=hi` 含等于 hi 的上一笔） | 严格复刻，不改为仅正 gap；`fa-t4b-quiet-burst-001`/`params-001` 加负阈值断言 |
| Q14 | 性能/热路径 | T4b 读点多次遍历 `_activityEvents`（30+ keys 但单趟 `_activityFactors`；tiny 单趟；crowd 单趟；netBuy 两趟小尾；split 两趟）；`_recentTicks` 单趟；`_relPriceTrend` 扫描多函数 | 复用单趟 helper，禁止热路径动态 Map/克隆/对象展开；Rust 可用固定结构/预分配；T4i 再锁 benchmark；T4b 不增加全表 O(n) 重复遍历（如 `_max5sRiseOf` 全量版不进热路径） |

---

## 9. 关联文件（绝对路径）

- 上游计划：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`
- 本轮 QA 预审（修订依据）：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-T4b.md`
- T4a spec（状态/接口/schema 复用）：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`
- T4c spec（跨切片只读契约）：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4c-spec.md`
- 依赖裁定：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md`
- 目标 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`
- 前置 core 模块：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-core/src/jsnum.rs`（含 `to_fixed`/`round`/`parse_float`/`number_to_string`）、同目录 `fa_shared_constants.rs`（`AGGREGATOR_ROUTER_ADDRS`/`GMGN_ROUTER_ADDR`）、`launch_price.rs`（`floor_launch_price_bnb`）
- 现有 fixture 参考/编码器：`/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/core-fixture-codec.cjs`、`fa-t4a-fixture-harness.cjs`、`record-fa-t4a-fixtures.cjs`；参考 fixture 目录 `/Users/nobody1/Desktop/Codes/richer-js/rust/fixtures/fa/t4a/`；Rust state/encode：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-fa/src/{state,encode}.rs`
- 测试锚（T4b，+本轮补入 `_test_stall_sell_leg`/`_test_dust_padded_crowd_arm`）：`/Users/nobody1/Desktop/Codes/richer-js/test/_test_activity_window_factors.cjs`、`_test_activity_window_multi.cjs`、`_test_anchor_tick_chain_order.cjs`、`_test_netbuy_window_factors.cjs`、`_test_tiny_buy_crowd_arm.cjs`、`_test_dust_padded_crowd_arm.cjs`、`_test_split_buy_arm.cjs`、`_test_uptrend_cognition_factors.cjs`、`_test_mm_late_type.cjs`、`_test_signal_source_factors.cjs`、`_test_burst_wave_factors.cjs`、`_test_stall_sell_leg.cjs`、`_test_mm_tail_quiet_arm.cjs`、`_test_max10s_drop_factor.cjs`、`_test_fa_backtest_speedups.cjs`、`_test_price_ma_slope.cjs`、`_test_rebound_from_low5s.cjs`、`_test_fa_early_trades_factors.cjs`、`_test_gmgn_router_share.cjs`、`_test_mm_heavy_sell_pressure_arm.cjs`、`_test_mm_recent_block_rise.cjs`、`_test_high_hold_gap90_arm.cjs`、`_test_high_hold_gate_arms.cjs`、`_test_fourmeme_fa_factors.cjs`、`_test_recent_ticks_scan.cjs`、`_test_early_pullback_hold_refined_factors.cjs`、`_test_cheat_gate_engine.cjs`、`_test_backtest_trigger_factor_subset.cjs`
- 台账同步清单：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md` §6（Lead/PM 执行，本 spec 不改 JSON；本轮已同步 `tasks/M1-T4-fa-factor-aggregator.md` 与 `ledger.json` 备注）
