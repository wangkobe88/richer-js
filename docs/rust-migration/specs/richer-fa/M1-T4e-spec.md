# M1-T4e 实现规格：richer-fa 捆绑 / launch / 首块 / 块表 / 当前块 / entrySmallSell（81 键）

- 任务：M1-T4e（rm-js-archaeologist 产出；rm-rust-dev 实现；rm-qa 对拍验收）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对 `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/market-analysis/entry-small-sell-bundle-exit.js src/market-analysis/launch-price.js` 为空
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 crate：`richer-fa`（**只依赖 `richer-core`**；依赖归属见 `docs/rust-migration/design/crate-dependency-adjudication.md`）
- 上游计划：`docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md` §4.F4 / §5.2(M1-T4e) / §6(M1-T4e) / §7 / §8；前序 spec：`M1-T4a-spec.md`、`M1-T4b-spec.md`、`M1-T4c-spec.md`；QA 预审标准：`docs/rust-migration/gates/qa-m1-spec-review-T4b.md`
- 本片键数：**81**；键清单 sha256 = `c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72`（算法=`sha256(sorted(keys).join("\n"))`）
- 本地键数/哈希/默认值核对（2026-12-24，零 DB 零网络；Node v23.4.0）：
  - plan §5.2 M1-T4e 键列表解析 **81 键、去重 81**，sha 与上一致；
  - 9 切片两两无重复、并集 **490**；JS `new FourMemeFactorAggregator({}).getFactorKeys()` 实测 **490** 键，全量 sha = `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`；T4e 81 键在 `getFactorKeys()` 与 `docs/rust-migration/pointtype-arm-matrix.json.factorKeys.keys` 中 **0 缺失**；
  - 空态（`registerToken(createdAtMs=T0,totalSupply=1e9)` → `buildFactorMap(T0+60000)`，无 tick）**81 键全部显式在场**；默认值逐组见 §2.3/§8.1。
- 原则：**严格逐位复刻 JS 语义，不改任何策略含义**；JS 历史古怪行为默认同样严格复刻（见 §13 已闭合裁定与余下未决）；只有会改变业务语义的歧义才升级 Lead/用户。

---

## 1. 范围与切片边界

### 1.1 T4e 负责的 81 键（编号固定，§7.8 逐键表同编号）

按 plan §5.2 顺序：

1. `launchBigBuyBnb`
2. `launchBundleClusterSharePct`
3. `launchBundleClusterSize`
4. `launchBundleWaveMaxBnb`
5. `launchBundleWaveMaxWalletBnb`
6. `launchBundleWaveMinWallets`
7. `launchBuyBundleDominancePct`
8. `launchBuyBundleWaves`
9. `launchEqualClusterBnb`
10. `launchEqualClusterWallets`
11. `launchFirstBlockWallets`
12. `launchFirstSecondBuyBnb`
13. `launchFirstWaveWallets`
14. `launchPostFirstSecondMaxWalletBuyBnb`
15. `launchSellBundleClusterSize`
16. `bundle2WalletBnbSharePct`
17. `bundle2WalletBnbShareWin32Pct`
18. `bundle2WalletBnbShareWinPct`
19. `bundle4WalletBuyerSharePct`
20. `bundle4WalletPerWalletMedianBnb`
21. `bundleBlockDensityPct`
22. `bundleClusterAmountRatio`
23. `bundleClusterEvenGap`
24. `bundleClusterHoldCircPct`
25. `bundleClusterSameTrader`
26. `bundleClusterSharePct`
27. `bundleClusterSize`
28. `maxBlockBuyBnb`
29. `top2BlockBuyBnb`
30. `evenClusterGroups`
31. `evenClusterHoldCircPct`
32. `evenClusterWallets`
33. `top2BundleClusterHoldCircPct`
34. `top3BundleClusterHoldCircPct`
35. `firstBlockBuyAmountSharePct`
36. `firstBlockBuyMaxWalletBnb`
37. `firstBlockBuyShare`
38. `firstBlockBuySupplyPct`
39. `firstBlockBuyTotalBnb`
40. `firstBlockRiseFromLaunchPct`
41. `microBundleBlockCount`
42. `microBundleBlockStreak`
43. `smallBundle5WalletBuyerSharePct`
44. `maxSingleBuyTickBnb`
45. `singleSellerBlockSellBnb`
46. `sbEqBnbPairCount`
47. `sbEqBnbPairSellSharePct`
48. `exactRoundTripSellSharePct`
49. `exactRoundTripWalletSharePct`
50. `crossWalletExactSellCount`
51. `entryBundleBuyClusters`
52. `entryBundlePairGapSec`
53. `buyAmountCoreCount`
54. `buyAmountCoreRatio`
55. `bundledAvgTradeBnb300`
56. `bundledEffBuyers300`
57. `buyVolumeBnbSinceFirstBigBuy05`
58. `buyVolumeBnbSinceFirstBigBuy08`
59. `tokenAgeSecSinceFirstBigBuy05`
60. `tokenAgeSecSinceFirstBigBuy08`
61. `tradedBlkCountSinceFirstBigBuy05`
62. `tradedBlkCountSinceFirstBigBuy08`
63. `tradesPerSecSinceFirstBigBuy05`
64. `tradesPerSecSinceFirstBigBuy08`
65. `minMaxBlockSpanSinceFirstBigBuy05`
66. `minMaxBlockSpanSinceFirstBigBuy08`
67. `launchToFirstBigBuy05Sec`
68. `launchToFirstBigBuy08Sec`
69. `curBlockBuyBnb`
70. `curBlockChgPct`
71. `curBlockSellBundleDump`
72. `curBlockSellSharePct`
73. `curBlockTotalBnb`
74. `peakMcapBnb`
75. `prevBlockChgPct`
76. `prevBlockSellSharePct`
77. `sellStreakBlocks`
78. `blockGapLe1Pct16`
79. `blockGapLe1Pct64`
80. `blockLiquidityCv`
81. `blockLiquidityMedBnb`

> 键名单**不含** `maxBlockBuyCircPct`（plan T4d）、`maxBlockBuyWallets`/`postSweepMedBlockBuyBnb`（plan T4d）、`secSinceEntrySmallSellBundle`/`entrySmallSellBundleWallets`（plan T4f）。这些键与本片有状态耦合，边界见 §1.3/§13 Q1。

### 1.2 本片实现的方法 / 常量 / JS 行号（`src/services/FourMemeFactorAggregator.js`）

| 类别 | 方法 / 常量 | JS 行号 |
|---|---|---|
| 纯函数 | `rtApproxEq`（相对 1e-9）、`rtAmountKey`（`toPrecision(10)`） | 155–162 |
| 纯函数 | `_rtBookRefreshMin`、`rtBookContribution` | 270–303 |
| 共享 helper（外部，**T4d 提供**） | `max_block_buy_circ_pct(state, circDen)`（T4e 不实现/不复制；仅集成层需要 JS 12 值形状时调用；§1.3） | T4d §4.7 |
| 写点（价格段） | `_noteSameBlockEqBnbPair` | 3498–3534 |
| 写点（价格段） | `_bundleTrackBlock`、`_bundleEvalBlock` | 3402–3447 |
| 写点（价格段） | `_blockLiqMap` / `_updateCurBlockTick` / `_blockFirstTsAll` / `_blockTickCountAll`（调用点） | 2641–2658 |
| 写点（价格段） | `_updateCurBlockReliable`（调用点 `if (priceReliable)`） | 2698–2699, 8917–8925 |
| 写点（钱包段） | `_maxSingleBuyTickBnb`、`_trackEntrySmallSellBundle`、`_sellBlockMap`、`_bundleBlocks` 钱包写入、`_trackEqualBundleBuy`、`_roundTripNoteTick`（pos 波次经 T4f helper/同式）、`_buyAmountsAll`、`_blockBuyAgg`、`_blockBuyBnbAll`、`_maxBlockBuyTokens/_maxBlockBuyBnb/top2`、`_blockBuyWalletsAll`、`_multiWalletBlockBuyers`、`_blockBuyWalletBnbAll`、`_trackSmallBundle5Block`、`_buyBlockTrack`、`_launchWindowAdvance`、launch 钱包/块表、`_pruneBundleEvents` 调用点（**`_evenBuyBuckets` 写点归 T4d，本片只读**） | 3676–4371（见 §5.2） |
| 写点 helper | `_buyBlockTrack`、`_buyBlockJudge`、`_registerClosedBuyBlock`、`_buyBlockContrib`、`_buyBlockApply`、`_buyBlockWinSharePct` | 3283–3317, 3319–3327, 3331–3340, 3381–3383, 3386–3391, 3345–3357 |
| 写点 helper | `_roundTripNoteTick` | 3542–3641 |
| 写点 helper | `_trackSmallBundle5Block` | 3649–3674 |
| 写点 helper | `_trackEqualBundleBuy`、`_settleEqualBundleBlock` | 6580–6595, 6598–6602 |
| 写点 helper | `_trackEntrySmallSellBundle` | 8808–8861 |
| 写点 helper | `_updateCurBlockTick`、`_updateCurBlockReliable` | 8872–8914, 8917–8925 |
| 写点 helper | `_launchWindowAdvance` | 8446–8451 |
| 读点 helper | `_bundleClusterFactors` | 8243–8438 |
| 读点 helper | `_bundledAvgTradeFactors` | 8190–8241 |
| 读点 helper | `_launchBundleFactors` | 8497–8736 |
| 读点 helper | `_firstBigBuySinceFactors` | 7457–7527 |
| 读点 helper | `_curBlockPriceFactors`、`_prevBlockPriceFactors`、`_peakMcapFactor`、`_curBlockSellBundleDump` | 8933–8948, 8951–8958, 8961–8964, 8976–9013 |
| 跨切片参考（**T4f 独占实现，非 T4e 交付**） | `_entrySmallSellBundleFactors`（仅 T4f §5.9；§6.7.3 为参考公式） | 9025–9056 |
| 读点写发射 | `_buildFactorMap` 各键/组（见 §7.9）；`_buildSubsetFactorMap`（§7.9.3） | 10068–10110, 10382–10584, 11176–11329, 11515–11613, 11806–11810, 9445–9527, 9595–9604, 9720–9736 |
| 常量 | `RT_WALLET_MATCH_REL_TOL`、`RT_AMOUNT_KEY_PRECISION`、`SB_EQ_BNB_PAIR_BAND_LN`、`SB_EQ_BNB_PAIR_KEEP_BLOCKS`、`POST_FILL_RT_WAVE_*`、`EQUAL_BUNDLE_*`、`BUNDLE_PUMP_*`、`MICRO_BUNDLE_*`、`SMALL_BUNDLE_BLOCK_*`、`BUY_AMOUNT_CORE_*`、`FIRST_BIG_BUY_BLOCK_MIN_BNB_05/08`、`BUY_BLOCK_WIN_N`、`TRADED_BLK_WIN30S/60S_MS`、`_LAUNCH_MAX_WALLETS`、`LAUNCH_FIRST_WAVE_MS`、`LAUNCH_BUNDLE_WAVE_MIN_WALLETS`、`FIRST_BLOCK_BUYER_*` | 见 §4 |
| 键组常量 | `_BUNDLE_CLUSTER_FACTOR_KEYS/_ZERO`、`_BUNDLED_AVG_FACTOR_KEYS`、`_LAUNCH_BUNDLE_FACTOR_KEYS/_ZERO`、`_CUR_BLOCK_FACTOR_KEYS`、`_SELLPOINT_BLOCK_EXTRA_KEYS`、`_CIRC_DEN_FACTOR_KEYS`、`_ORGANIC_SHAPE_DEPENDENCY_KEYS`、`_FIRST_BIG_BUY_FACTOR_KEYS`、`_TRIGGER_CHEAP_KEY_LIST`、`_SUBSET_FAST_KEY_LIST` | 315–320, 1183–1213, 1316–1384, 1393–1446 |
| 外部常量 | `ENTRY_SMALL_SELL_BUNDLE`、`ENTRY_SMALL_SELL_BUNDLE_LOOSE05`（`src/market-analysis/entry-small-sell-bundle-exit.js`） | 文件 17–34 行 |

### 1.3 跨切片依赖 / 所有权（**Lead 已裁定并闭合；本片按此实现，不再待签**）

> 本轮已落实 Lead 跨切片裁定：T4d 提供共享纯 helper `sweep_block_stats(...)` 与 `max_block_buy_circ_pct(state, circ_den)`；`_maxBlockBuyCircPct` 键归 T4d，T4e 不实现/不复制公式；`_evenBuyBuckets` 写点归 T4d，T4e 只读；`_entrySmallSellBundleFactors` reader 仅 T4f，T4e 只写事件状态与 `curBlockSellBundleDump`；`_roundTripNoteTick` 属 T4e，pos 字段经 T4f `note_post_fill_rt_wave(state, tick, walletAddr, ownOrd, ord)` 或逐字同式写入。时间类型统一 `TimeMs = f64`（§2.4）。

| 方向 | 内容 | 本片动作 | 对接裁定 |
|---|---|---|---|
| 本片写→他片读 | `_blockBuyAgg`（`{t,b,bnbB,wallets}`，钱包段 L4146–4156；`_pruneBundleEvents` L6313–6318 裁剪） | **T4e 写**（plan §6 T4e 明确） | T4c `legGap*` 只读；注意 `t`=首个到达买 tick ts（非 min，§1.4/§6.10） |
| 本片写→他片读 | `_blockBuyWalletsAll` / `_blockBuyBnbAll` | **T4e 写两张全史 Map**（`_maxBuyBlockWallets` 同由本片写，与 `_blockBuyAgg[blk].wallets` 同引用） | **T4d 提供共享纯 helper `sweep_block_stats(...)` / `max_block_buy_circ_pct(state, circ_den)`**，读取这些状态产 `maxBlockBuyWallets`/`postSweepMedBlockBuyBnb`/`maxBlockBuyCircPct`；**T4e 不实现/不复制 `_sweepBlockStats` 或 `maxBlockBuyCircPct` 公式** |
| 本片 helper→T4d 键 | `_bundleClusterFactors` 的 T4e 部分只产 **11 键**（§1.1 除 T4d `maxBlockBuyCircPct`） | T4e 实现 11 键读点；**不计算第 12 键** | `maxBlockBuyCircPct` 键归 **T4d**（plan §5.2）、不在 T4e 81 键；若集成层保留 JS 12 值形状，由 T4d helper `max_block_buy_circ_pct` 提供并由 T4d/T4i 组装；T4e 不写双公式 |
| 本片写→T4f 读 | `_maxEqualBundleWallets`、`_pendingBundleBlock`（T4f `sinceEntryEqualBundleWallets`/`entryMaxEqualBundleWallets`） | **T4e 写** `_trackEqualBundleBuy` / `_settleEqualBundleBlock`；`setBuyState` 清零 `_maxEqualBundleWallets` 与 `revertEntryAnchors` 复位 bundle 锚归 T4f API（§5.4） | T4f 实现 setBuyState 清零与 revertEntryAnchors 复位；本片定义语义 |
| 本片写→T4f 读 | `_entrySmallSellBlocks` / `_entrySmallSellBundleCandidateBlocks` / `_entrySmallSellBundlePruneAt` / `_walletFirstBuyBlock` | **T4e 写**（`_trackEntrySmallSellBundle`）+ T4e 81 键 `curBlockSellBundleDump` | **reader `_entrySmallSellBundleFactors` 仅 T4f 实现**（T4f §5.9，两键 `secSinceEntrySmallSellBundle`/`entrySmallSellBundleWallets`）；T4e 不实现/不提供共享 helper；§6.7.3 仅为跨切片参考公式 |
| T4f 写→本片读 | `_firstBlockBuyerBnb`（首块买入钱包 BNB 累计，L3696–3699） | T4e **只读**产 `firstBlockBuyMaxWalletBnb` | T4f 按 JS L3696–3699 写（条件/键名见 §6.10.10）；T4e fixture 可 patchTokenState 种（当前 T4b harness 白名单需补该字段或由 T4f 集成） |
| T4f 写/API→本片写 | `_positions`（T4f `PositionState`：`buyTime`、`buySignalAt`、`_pwRtWaveGroups`、`_pwRtWaveMax`）、`setBuyState` 设 `_bundleCountingSince`、`revertEntryAnchors` 复位 `_bundleCountingSince/_entryBundleBuyClusters/_entryBundlePairMinGapSec/_bundleClusterTs` | **T4e 拥有 `_roundTripNoteTick`**；写 pos 字段调用 T4f 导出 `note_post_fill_rt_wave(state, tick, walletAddr, ownOrd, ord)` 或同位置逐字同式（L3621–3639），不另建字段/类型；`_bundleEvalBlock` 读 `_bundleCountingSince` | 字段类型以 T4f 当前 §3.3/§1.4 #15 为准：时间字段 `TimeMs=f64`；计数 `_pwRtWaveGroups: IndexMap<String,i64>`、`_pwRtWaveMax: i64`（须与 T4f 保持单字段源；T4f 若改型同步改此处）；`revertEntryAnchors` 语义见 §5.4 |
| T4a 写→本片读 | `_firstBuyAt/_firstBlockBuyBnb/_firstBlockBuyTokens/_firstBlockBuyBnbAmount/_firstBlockLastRelPriceBnb`、`firstTickAt`、`firstBlockNumber`、`totalBuyBnb`、`totalSupply`、`_tradedBlockPrices`/`_tradedBlockCount`（链字段 `{blockNumber,ts,price}`）、`_circTokens`、`_walletNetTokens`、`_buyerAddresses`、`_relFirstPriceBnb/_minRelPriceBnb/_firstBuyPriceBnb`、`_perTokenLaunch` | T4e **只读**（首块/块链/第一买入块锚/分母） | `_tradedBlockPrices` 字段与裁剪由 T4a 负责（T4a §5 34.2）；本片不写它；时间字段接入统一 `TimeMs`（§2.4） |
| T4a 写→本片写 | `_circTokens`、`_walletNetTokens` | T4e `_bundleClusterFactors` 需要 `_circDen = max(_circTokens, Σ正净持仓)`（§7.10） | `_circDen` 共用 helper（T4d/T4e 同式） |
| T4b 写→本片读 | `_blockGapRing`（64 上限、gap 数值 `Math.max(0,bn-last)`） | T4e 只读产 `blockGapLe1Pct16/64`（两键归 T4e，见 T4b spec §8.3 说明） | T4b 负责写点（T4b spec §1.3.1）；T4e 不得再写一份 |
| T4c 写→本片读 | `_relHighestPriceBnb`（可靠价峰值链；T4c 写 L3012–3023） | T4e `_peakMcapFactor` 只读 | 无（独立状态 `_relHighestPriceBnb`；勿与 `highestPriceBnb` 混淆） |
| T4d 写→本片读 | `_slowDevBuyRing`（L3744–3761；T4a §6 步 9 hook→T4d） | T4e `_bundledAvgTradeFactors` 只读产 `bundledAvgTradeBnb300/bundledEffBuyers300` | T4d 按 JS 写（含 128/2×slowDevAvgWinMs 裁剪契约，§6.11） |
| **T4d 写→本片读** | `_evenBuyBuckets`（L4258–4265；**写点归 T4d 钱包段**） | **T4e 只读**（`evenClusterHoldCircPct/evenClusterWallets/evenClusterGroups` 三键）；T4e 不写该表（§6.10.8） | T4d 负责写点；T4e 独立 fixture 以 `patchTokenState` 种 `_evenBuyBuckets` 或待 T4d 写点集成 |
| T4b/T4c/T4e 分界 | T4b 的 `_curBlock/_curBlockClose/_curBlockHigh/_prevBlockClose/_blockRiseRing/_blockCloseRing/_maxBlock*`（价格块链） vs T4e 的 `_blkCur/_prevClosedBlkClose/_prevBlockStat/_sellStreakBlocks`（买卖额+可靠收盘+卖块 streak） | **完全独立两套状态**：T4e `_updateCurBlockTick/Reliable` 在价格段 step 24/29 写，不写 T4b 字段；T4b 不写 `_blkCur*` | 防止双写/误读；T4a spec Q19 已同裁定 |
| T4c/T4e 分界 | `_blockBuyAgg` 写 T4e / 读 T4c `legGap*` | T4e 严格按 JS L4146–4156 写 `{t,b,bnbB,wallets}` | T4c spec Q2 已同裁定 |
| T4e 不实现 | `maxBlockBuyWallets`/`postSweepMedBlockBuyBnb`（T4d 键 + T4d helper `sweep_block_stats`）、`maxBlockBuyCircPct`（T4d 键 + T4d helper `max_block_buy_circ_pct`）、`_evenBuyBuckets` 写点（T4d）、`secSinceEntrySmallSellBundle`/`entrySmallSellBundleWallets` 与 `_entrySmallSellBundleFactors` reader（T4f）、`tradedBlkWin30/60s`（T4b 键，读 `_actBlockTs`）、`postPeak*`（T4g） | 不属 T4e 81 键 / 不属 T4e 交付面 | 见 §13 Q1（已闭合） |

### 1.4 plan 与 JS 实测核对偏差 / 关键事实（写入实现约束；Lead 裁定项已闭合）

1. **`maxBlockBuyCircPct` 归属（Lead 已裁）**：plan §4.F4 文字把 `maxBlockBuyCircPct` 列入 bundle 簇，但 plan §5.2 键清单把它放在 **T4d**（T4e=81 不含）；JS `_bundleClusterFactors` 返回 12 键（含它），`_buildFactorMap` L10075–10102 对仅需 `maxBlockBuyCircPct` 有独立快路径（L10089–10098），L9595–9604 子集亦直算。**本 spec：T4e helper 只产 11 键，不实现/不复制第 12 键公式；`maxBlockBuyCircPct` 由 T4d 共享 helper `max_block_buy_circ_pct(state, circ_den)` 提供并由 T4d/T4i 组装；需要 JS 12 值形状时调用 T4d helper。**
2. **`_entrySmallSellBundleFactors` 归属（Lead 已裁）**：plan §4.F4 把该函数列在 T4e 范围，但其输出键 `secSinceEntrySmallSellBundle`/`entrySmallSellBundleWallets` 在 **T4f** 清单；依赖 `pos`（`_positions/_lastPositionKey`）。**本 spec：reader `_entrySmallSellBundleFactors` 与两键发射仅 T4f 实现（T4f §5.9）；T4e 只负责写事件状态（`_trackEntrySmallSellBundle` 四字段）与 81 键之一 `curBlockSellBundleDump`；§6.7.3 仅保留跨切片参考公式，不属 T4e 交付/验收。**
3. **`_sweepBlockStats` / `maxBlockBuyWallets` / `postSweepMedBlockBuyBnb`（Lead 已裁）**：函数在 plan §4.F4（旧 T4e 范围），两键在 plan §5.2 T4d。**T4d 提供共享纯 helper `sweep_block_stats(...)` 与 `max_block_buy_circ_pct(state, circ_den)`（T4d §4.7/Q13）；T4e 只写 `_blockBuyWalletsAll`/`_blockBuyBnbAll`/`_maxBuyBlockWallets` 状态，不实现/不复制 helper 公式。**
4. **`_evenBuyBuckets` 写点归属（Lead 已裁）**：写点在 JS 钱包段 L4258–4265，**归 T4d**；T4e 只在 `_bundleClusterFactors` 读 `_evenBuyBuckets` 产 `evenCluster*` 三键（§6.10.8/§7.1）。T4e 独立 fixture 用 `patchTokenState` 种 `_evenBuyBuckets` 或声明依赖 T4d 写点集成，不自行写该表。
5. **plan §6 的 `fa-t4e-orders-001` 断言对 launch 族与 bundleCluster* 不成立（Lead 已裁：严格复刻 quirk、按实测拆 fixture）**：
   - **launch 族**：`_launchWindowAdvance` 在钱包段逐行调用，乱序回推时**先到的出窗行（ts−firstTickAt > launchBundleWinMs）会立刻冻结窗口**，后续在窗内的行被 `_launchWindowClosed` 跳过。Node 实例：9 tick（5 窗内块 100/2 块 101/1 块 102+1 出窗块 103），`deferWallet` 钱包段按链序 apply 得 `launchBundleClusterSize=5, launchFirstBlockWallets=5, launchFirstWaveWallets=8, launchEqualClusterWallets=7`；先把出窗行 apply（`[8,0,…]`）再 apply 窗内行得 **全 0**（`closed=true`）。
   - **`bundleClusterSize/SharePct/AmountRatio/EvenGap/SameTrader`**：无序 defer 结构性不收敛（`_bundleEvents` 多次 push + 读点先 cutoff 后 dedupe；最小 4-tick 反例见 §8.17 P24：direct `size0/share0` vs reverse apply `size2/share100`，与 64 裁剪/浮点无关）。
   - **fixture 规则**：ordered defer ≡ direct；unordered defer **不得对 launch* 与上述 5 个 bundleCluster 键断言收敛**，必须逐臂录 JS 期望；另设 `fa-t4e-launch-defer-001` 与 `fa-t4e-bundle-defer-unordered-001` 锁定 quirk。
6. **`_maxEqualBundleWallets` 乱序不收敛**：`_pendingBundleBlock` 单槽在块号变化时结算；钱包段乱序回推会把同一块拆段。Node 实例：8 钱包同块 500 各 0.02 + 块 501 一笔 0.05，直推/链序 defer → `_maxEqualBundleWallets=8`；钱包段倒序/交错（先 501 再 500 或 500 分两半）→ `1`。非 T4e 键但 T4f `sinceEntryEqualBundleWallets` 读它；fixture 需锁定。
7. **`_blockBuyAgg.t` 是首个到达买 tick 的 `tick.timestamp`（非 min）**：L4152–4155 新建条目时 `t: tick.timestamp`，后续不复写；乱序回推时该值依赖 apply 序 → T4c `legGap*` 读 `bb.t` 时同样受影响（T4c spec 写「块首笔买单 tick ts」仅在链序下成立）。`_bundleBlocks.firstTs` 同样是价格段首个到达买 tick 的 ts（非 min）。
8. **P-20261222-4163-rtwave 写点在 `_roundTripNoteTick` 内**：JS L3621–3639 在卖出 `same>0` 且 `_positions.size>0` 时写 `pos._pwRtWaveGroups`/`_pwRtWaveMax`（T4f 状态）。该写依赖卖单到达时 `same` 已成立：乱序钱包段先 apply 卖后 apply 同额买时，整数计数器 `_rtExactSellCount` 经 L3573–3580 全量重算会收敛，但 pos 波次**不会补记**（Node 实例：直推 `_pwRtWaveMax=1`；defer 先卖后买 `=0`、`exactRoundTripSellSharePct` 仍 `100`）。`_roundTripNoteTick` 属 T4e，写 pos 字段经 T4f `note_post_fill_rt_wave(state, tick, walletAddr, ownOrd, ord)` 或同位置逐字同式；字段类型以 T4f 当前 §3.3/§1.4 #15 为准（时间 `TimeMs=f64`；计数 `_pwRtWaveGroups: IndexMap<String,i64>`、`_pwRtWaveMax: i64`）。
9. **`_trackEqualBundleBuy` 的 `blockNumber` 0 falsy quirk**：`if (!isBuy || !blockNumber || !walletAddr) return;`（L6581）——块号 0（合法数字但 falsy）整行跳过；`_pendingBundleBlock` 最后一块永不结算（只在块切换时 settle）；`_maxEqualBundleWallets` 是峰桶钱包数（T147 阈值 8 在 T4f 卖臂，不在写点）。Node：块号 0 8 钱包 → `_maxEqualBundleWallets=0, _pendingBundleBlock=null`。
10. **`_trackEqualBundleBuy` 排除聚合路由**：写点用 `String(walletAddr).toLowerCase()` 查 `AGGREGATOR_ROUTER_ADDRS`（9 址），命中直接 return；桶 key `bnbAmount.toFixed(4)`；尘门 `bnbAmount < EQUAL_BUNDLE_WALLET_DUST_BNB (0.01)` 返回（严格 `<`）。
11. **`_buyBlockTrack` 的 `e.large` 是单笔阈值**：`if (bnbAmount >= 0.3) e.large = true;`（L3302）按每笔 tick 判定，非块合计；块合计 0.4 由两笔 0.2 组成时 `large=false`。`_test_bundle_block_density` 标题/注释写「闭合块 ≥8 才出值」是**陈旧注释**：代码 L11209 为 `state._buyBlockCount >= 4`（≥4 出值），实测见 §8.6。
12. **`_buyAmountsAll` / `_evenBuyBuckets` 不要求 blockNumber**：`_buyAmountsAll.push` 在 `if (isBuy)` 下、`if (bnbAmount>0)` 即执行（L4144，block null 也收；**T4e 写**）；`_evenBuyBuckets` 在 `if (walletAddr && bnbAmount >= fp.earlyUniformDustBnb)` 下（L4258），block null 也收（**写点归 T4d，T4e 只读**）；`_buyBlockTrack` 才在内部 `if (blockNumber != null)`（L4270）。Node 实测 block=null 3 钱包各 0.05 → `_evenBuyBuckets` 有 1 桶 size3 / `_buyAmountsAll` 3 项 / `_blockBuyAgg` size0 / `launchFirstBuys` 3 项。
13. **`_blockBuyWalletsAll` / `_blockBuyWalletBnbAll` / `_trackSmallBundle5Block` / `_maxBlockBuy*` 不设尘门**：只要 `isBuy && blockNumber !== null`（且 walletAddr 真值对应处）就写入，dust/0 bnb/负 bnb 也计入；`bundleBlockDensityPct`/`bundle2WalletBnbShare*` 的块表 `_buyBlocks` 只收 `bnbAmount >= fp.earlyUniformDustBnb`（默认 0.01）。`blockLiquidity` 的 `_blockLiqMap` 只要 `bnbAmount > 0`（无尘门），`singleSeller` 的 `_sellBlockMap` 只要 `!isBuy && bnbAmount > 0 && blockNumber !== null`（无尘门；null wallet 行的卖方不计入 Set 但金额计入块累计，见 §8.7）。
14. **`firstBlockBuyShare` 与 `firstBlockBuySupplyPct`/`firstBlockBuyAmountSharePct` 口径不同**：`_firstBlockBuyBnb` = `_firstBuyAt` 起 `ts-_firstBuyAt < firstBlockWindowMs` 的全部买（跨块）；`_firstBlockBuyBnbAmount`/`_firstBlockBuyTokens` = `blockNumber === firstBlockNumber` 的买（首块 only）。`firstBlockBuyShare` 分母 `totalBuyBnb`（全史），窗口前提 `now - _firstBuyAt >= firstBlockWindowMs`（`>=`，恰等出值）。
15. **`launch*` 详情**：`_launchFirstBuys` 仅在 `_walletFirstBuyTs` 出现更早 ts 时更新（`ts < pb` strict，同 ts 先到胜；Map.set 保留首次插入位置）；`_launchWalletBuys`/`_launchBlockBuys`/`_launchBuyBnb`/`_launchWalletSells`/`_launchBlkFirstTs` 在 `_launchWindowClosed=false` 时每行累加（`_launchBlockBuys`/`_launchBlockSellWallets` 还要求 blockNumber非null、walletAddr真值）；`_launchWindowAdvance` 先于本行所有 launch 写，故触发出窗行不入窗；`_launchFrozen` 取得后永远返回同一快照。
16. **`_launchWindowAdvance` 的 `firstTickAt` 空值**：JS `ts - state.firstTickAt`；`firstTickAt===null` 时 `ts - null = ts`（通常立即出窗冻结）。Rust 严格按 JS 语义：`Option::None` 等价 JS `null` 转 0 参与减法（`ts - 0.0`），不得跳过/拒绝；fixture 补 `patchTokenState` 无 `firstTickAt` 用例（§12.3）。
17. **`_firstBigBuySinceFactors` 的 `since.length` 下界语义**：`chain.filter(x => x.blockNumber >= anchor)` 只扫 `_tradedBlockPrices` 保留链（T4a 最多 40 块）；anchor 块若已滑出保留链，`tradedBlkCountSinceFirstBigBuyXX` = 保留链中 ≥anchor 的条数（可能 0），`minMaxBlockSpanSinceFirstBigBuyXX` 仅在 ≥2 条时计算；`buyVolumeBnbSinceFirstBigBuyXX` 对 `_blockBuyBnbAll` 的 ≥anchor 项求和（包含负值，无 v>0 过滤；选 anchor 时却要求 `v>0`）。
18. **`_bundledAvgTradeFactors` 硬编码 0.001**：`e.bnb < 0.001` 不入块分组（非 `earlyUniformDustBnb`）；`nBuyers` 仍含该钱包；`winBuyBnb` 仍含其金额。D3.53 合并：`Math.round(bnb*10000)` 桶键升序后贪心合并 `abs(m.k-k)/max(m.k,k) <= 0.02`；≥2 行成实体，并集钱包用于 `effBuyers = max(nBuyers - bundleWallets.size + bundleEntities, 1)`。
19. **`_roundTripNoteTick` 非数字 `tokenAmount` 会 TypeError**：`rtAmountKey` 直接 `tokenAmount.toPrecision(10)`（L161）；`tick.token_amount || 0` 不转 Number，字符串 `'100000000'` 在 `tokenAmount > 0` 成立进入调用 → 抛 `TypeError: tokenAmount.toPrecision is not a function`。现存 `_test_first_block_buy_supply_pct.cjs` L109–110 的「字符串 token_amount」用例因此 **基线红**（见 §10）。Rust `FaTick.token_amount: f64` 只接受数值；字符串强转标 `jsOnly`。
20. **`_roundTripNoteTick` 的桶键 `toPrecision(10)` 形状**：实测 `(1000).toPrecision(10)="1000.000000"`、`(500).toPrecision(10)="500.0000000"`、`(1e9).toPrecision(10)="1000000000"`、`(1e-7).toPrecision(10)="1.000000000e-7"`、`(1234567890.12).toPrecision(10)="1234567890"`、`(0.000123456789).toPrecision(10)="0.0001234567890"`；必须用 `richer_core::jsnum::to_precision`（禁止 `format!`）。
21. **`_launchBundleFactors` 首时点块集合无下界**：`ts - fbTs < 1000`（L8702）对 `ts < fbTs` 的块也为真（负差 <1000），会被纳入 `firstSecondBlocks`。
22. **`_curBlockSellBundleDump` 恒返回数值 0/1 或 null（不是 bool）**；且缺当前块 `_blkCur` 返回 null、有当前块但 `_entrySmallSellBlocks` 无该块/空返回 0（有证据零值）。
23. **`sellStreakBlocks` 按舍入后的 `_prevSellSharePct` 判定**：`_prevSellSharePct = parseFloat((100*sell/total).toFixed(2))`，`_streak = (_prevSellSharePct !== null && _prevSellSharePct >= 50) ? prev+1 : 0`；实测总 1.0、卖 0.49996 → `toFixed(2)="50.00"` → 50 → 计 streak。`_prevBlockStat` 存 `{bn, sellSharePct, chgPct, sellStreakBlocks}`，输出只读前两键 + `state._sellStreakBlocks`。
24. **`_firstBlockBuyMaxWalletBnb` 读 T4f 写点**：JS L3696–3699 条件 `isBuy && walletAddr && bnbAmount>0 && blockNumber!==null && blockNumber!==undefined && state.firstBlockNumber!==null && Number(blockNumber)===state.firstBlockNumber`；key 为原始 walletAddr（不 lower）；累加 bnb；max 初始 `-1`，`>=0` 才输出（空 map/全负 → null）。
25. **`blockGapLe1Pct16/64` 窗口分母**：`_blockGapRing.length >= 2` 才出值；`slice(-16)` 为 16 窗（ring 不足 16 取全部）；窗内 `g <= 1` 计数 ÷ slice 长度 ×100 `toFixed(2)`。实测 17 个 gap `[5×11,1×6]` → 16 键 `37.5`、64 键 `35.29`（§8.15）。
26. **plan §4.F4 行号范围含 JSDoc**：本 spec §1.2/§6 给实际方法体范围；`_launchWindowAdvance` 实际 8446–8451（8440–8496 含注释），`_entrySmallSellBundleFactors` 9025–9056 等。
27. **`bundleClusterSize/SharePct/AmountRatio/EvenGap/SameTrader` 无序 defer 结构性不收敛（Lead 已裁：严格复刻）**：`_applyWalletAggregation` L4297–4307 在乱序下可对同一钱包多次 push 不同时间的 `_bundleEvents` 行；`_bundleClusterFactors` 读点先按 `e.ts < cutoff` 过滤再按钱包 dedup，晚到的更早首买不会删除已 push 的较晚行。最小 4-tick 反例（§8.17 P24，事件数 <64）：direct `size=0/share=0`；reverse apply `size=2/share=100/ratio=1/evenGap=1/sameTrader=50`。不得把该 5 键列入 unordered defer 收敛断言集。
28. **`maxBlockBuyBnb` / `top2BlockBuyBnb` 在 `_blockBuyAgg` prune 下无序 defer 结构性不收敛（Lead 裁定归 (c) 类）**：`_pruneBundleEvents`（L6305–6319）在 `_blockBuyAgg.size > 64` 时按到达 `tick.timestamp` 删 `t < now - 2*bundleWinMs` 条目；unordered defer 下被删块的晚到 tick 会以**部分和**重建 `_blockBuyAgg[blk]`，导致 `_maxBlockBuyBnb`/`_secondBlockBuyBnb` 与 direct 路径不一致（实测 direct `0.8` vs unordered `0.5005`，不是浮点尾差）。仅当 >64 块且 tick 时间跨度 >2×`bundleWinMs` 发生；不得列为 A≡C，需 `fa-t4e-blockbuyagg-prune-unordered-001` 锁定（现有 random fixtures 刻意 <64 块）。

---

## 2. 输入 / 输出契约

### 2.1 tick 字段（T4e 新增/重点依赖；其余同 T4a §2.1）

| 字段 | JS 读取规则 / T4e 用途 | Rust 类型建议 |
|---|---|---|
| `token_address` | 同 T4a；空/缺 → `processTick`/`applyWalletTick` 返回 null（apply 另有 state 检查） | `String` |
| `timestamp` | 数值毫秒（可小数）；`processTick`/`applyWalletTick` 0/缺 falsy 返回 null；用于 `ts`、`_bundleBlocks.firstTs`、`_blockFirstTsAll`、`_entrySmallSellBlocks.ts`、`_launch*`、`_blkCur.lastTs`、prune `now` 等 | **`Option<TimeMs>`（`TimeMs = f64`；0 → None）**；全链时间统一 f64，不截断小数（§2.4） |
| `trade_type` | `isBuy = tick.trade_type === 'buy'`；其余按 sell（含缺失） | `Option<JsValue>`/`String` |
| `trader_address` | `_bundleEvents.trader = tick.trader_address \|\| null`（原样大小写，参与 `bundleClusterSameTrader` 模态）；`walletAddr = sender \|\| trader \|\| null` | `Option<String>` |
| `sender_address` | 钱包口径；defer 价格段缺真 sender（回退 trader）；`applyWalletTick` 后才真 | `Option<String>` |
| `price_bnb` | `tick.price_bnb \|\| 0`；T4e 仅 `firstBlockRise` 等经 T4a/T4c 间接用 | `f64` |
| `price_usd` | T4e 不直接消费；T4a `lastImpliedBnbUsd` | `Option<f64>` |
| `bnb_amount` | `tick.bnb_amount \|\| 0`；所有 T4e 金额/阈值/聚合/尘门都用它（可 0/负/NaN→0） | `f64` |
| `token_amount` | `tick.token_amount \|\| 0`；`_roundTripNoteTick` 要求数值（字符串会 TypeError，§1.4 #19）；`_firstBlockBuyTokens` T4a 用 `Number(tokenAmount)\|\|0` | `f64` |
| `block_number` | `tick.block_number != null ? Number(tick.block_number) : null`；`_bundleEvents.blk`/`_launchFirstBuys.blk` 用该值；`_activityEvents.bn` 是原始字段（T4b） | `Option<i64>`（0 合法；多个写点以 falsy/`!== null` 区分，见 §1.4） |
| `log_index` | 局部 `logIdx = tick.log_index != null ? Number(...) : null`；`_sbEqBnb` 缺/非有限回落到达序 `1e12+seq`；`_bundleEvents.li`/`_launchFirstBuys.li` = Number 或 null；`_roundTripNoteTick` ord = `block*1e7 + (li ?? 0)` | `Option<i64>` |
| `tx_hash` | T4e 不直接读（T4d dev 用）；fixture 可留 |
| `vt` | **T4e 新依赖（`_roundTripNoteTick` L3624–3626）**：`typeof tick.vt === 'number' && Number.isFinite(tick.vt)` → `_evTs` 优先用 `tick.vt`，否则 finite `tick.timestamp`，否则 null（skips pos wave）。BacktestEngine 亚秒块时钟 `tick.vt` 可为小数（`nowTs=fireTs` 也可小数） | **`Option<TimeMs>`（`TimeMs = f64`）**；FaTick 需新增 `vt` 字段（T4a `FaTick` 当前无此字段！§3.4） |
| `price_outlier` / `price_accepted` | T4e 不消费（T4a/T4g/apply smartBot 用） | 同 T4a |

> `tick.trader_address` 为空串/缺 → `_bundleEvents.trader = null`；`sender_address` 空串 falsy 回退 trader（T4a）。

### 2.2 公开 API 契约（T4e 视角）

- `processTick(tick, opts)`：T4e 写点见 §5.1；非法/缺 token/timestamp 返回 null（不增 stats）；`emitFactors:false` 跳过构建/emit 但所有状态写点仍执行；`deferWallet:true` **只跳过钱包段**（T4e 钱包写点全部延后到 `applyWalletTick`）——价格段 T4e 写点仍执行。
- `applyWalletTick(tick, opts)`：无 state **throw**（T4a 文案 `[FA] applyWalletTick: token ${tokenAddress} 无 state——价格段必须先行（processTick deferWallet）`）；执行 T4e 钱包段（§5.2）；`opts.emitFactors !== false` 时用 `tick.timestamp`（`TimeMs`，可为小数）构建因子并发事件（**注意：乱序 deferred 的 wallet emit 以该旧 tick 的 ts 作为 as-of**，T4b QA B1 已定）。
- `buildFactorMap(token, now)` / `buildTriggerFactorMap(token, now, null)`：`now: TimeMs = f64`；T4e 读点全部**纯读无状态推进**（`_bundleClusterFactors/_bundledAvgTradeFactors/_launchBundleFactors/_firstBigBuySinceFactors/_curBlockPriceFactors/_prevBlockPriceFactors/_peakMcapFactor/_curBlockSellBundleDump` 均无副作用；`_launchBundleFactors` 命中 `_launchFrozen` 时直接返回冻结对象；`_entrySmallSellBundleFactors` 属 T4f 亦纯读）。无 state → null。
- `_buildFactorMap(state, now, {neededKeys})`（T4i 对照）：`now: TimeMs`；T4e 占位/缺键行为见 §7.9.2；`getFactorKeys()` 探针（T4a §2.5）不受 T4e 影响，仍 490 键。投影模式见 §12.1（full / neededKeys / subset / mixed）。
- `getTokenState(addr)` 暴露 state（返回活引用）：T4e 字段名/结构须与 JS 一致以便 fixture 观察/patch（§3）。
- 错误：`_applyWalletAggregation` 钱包段 buy 块表缺块 → **throw**，文案逐字（§5.2 / §6.4 / §6.7）；`_roundTripNoteTick` 对非数值 `tokenAmount` 在 JS 仅抛 TypeError（Rust typed 不接，fixture 不喂非数值；§1.4 #19）。

### 2.3 数值 / 舍入 / 空值 / 默认值约定

- 全部 JS `double`（IEEE-754 f64）；整数计数用 i64 输出时转 f64（安全整数内精确）。
- **舍入逐键**：
  - `parseFloat(x.toFixed(2))`：`bundle2WalletBnbSharePct/Win/Win32`、`bundleBlockDensityPct`、`bundle4WalletBuyerSharePct`、`smallBundle5WalletBuyerSharePct`、`entryBundlePairGapSec`、`sbEqBnbPairSellSharePct`、`exactRoundTripSell/WalletSharePct`、`curBlockChgPct`、`curBlockSellSharePct`、`prevBlock…`（写点已舍）、`blockGapLe1Pct16/64`、`firstBlockBuyAmountSharePct`、`firstBlockRiseFromLaunchPct`、`tokenAgeSecSinceFirstBigBuyXX`、`launchToFirstBigBuyXXSec`、`minMaxBlockSpan` 无关、`blockLiquidityCv` 用 **3 位**、`firstBlockBuySupplyPct` 用 4 位、`buyVolumeBnbSinceFirstBigBuyXX` 用 4 位、`tradesPerSecSinceFirstBigBuyXX` 用 **3 位**、`bundledAvgTradeBnb300` 用 `Number(x.toFixed(4))`、`buyAmountCoreRatio` 用 2 位。
  - `parseFloat(x.toFixed(4))`：`firstBlockBuyTotalBnb`、`firstBlockBuyMaxWalletBnb`、`curBlockTotalBnb`、`curBlockBuyBnb`、`peakMcapBnb`、`singleSellerBlockSellBnb`、`blockLiquidityMedBnb`、`maxBlockBuyBnb`、`top2BlockBuyBnb`、`maxSingleBuyTickBnb`、`maxBlockBuyBnb`/`top2`、`launchEqualClusterBnb`、`launchBigBuyBnb`、`launchBundleWaveMaxBnb`、`launchBundleWaveMaxWalletBnb`、`launchFirstSecondBuyBnb`、`launchPostFirstSecondMaxWalletBuyBnb`。
  - `Math.round(x*10)/10`（JS Math.round = 向 +∞ 取半，必须 `richer_core::jsnum::round`）：`bundleClusterSharePct`、`bundleClusterSameTrader`、`bundleClusterHoldCircPct`、`top2BundleClusterHoldCircPct`、`top3BundleClusterHoldCircPct`、`evenClusterHoldCircPct`、`maxBlockBuyCircPct`（T4d）、`launchBundleClusterSharePct`、`launchBuyBundleDominancePct`。
  - **原始未舍入**：`bundleClusterAmountRatio`（实测 0.3/0.2=`1.4999999999999998`）、`bundleClusterEvenGap`、`curBlock` 内部、`_bundle*` 原始状态、`firstBlockBuyShare`（实测 `0.4285714285714286`）、`amountRatio`、`peakMcap` 乘前、`blockLiquidityCv` 中间量、`bundleClusterSize/evenClusterGroups/evenClusterWallets/…` 整数。
  - **10 位有效数字串**：`rtAmountKey`=`toPrecision(10)`（§1.4 #20）。
- **缺失 ≠ null**：T4e 81 键在完整 `_buildFactorMap`（无 neededKeys）**全部显式在场**（空态亦在场，§8.1）；无渐进键。`neededKeys` 慢路径 12 个 `*SinceFirstBigBuy*` 可能**缺席**（§7.9.2）。
- **空态默认值（实测 P1，`fa-t4e-default-001` 期望；81 键全部显式在场）**：
  - **全 0（38 键）**：`launchBigBuyBnb, launchBundleClusterSharePct, launchBundleClusterSize, launchBundleWaveMaxBnb, launchBundleWaveMaxWalletBnb, launchBundleWaveMinWallets, launchBuyBundleDominancePct, launchBuyBundleWaves, launchEqualClusterBnb, launchEqualClusterWallets, launchFirstBlockWallets, launchFirstSecondBuyBnb, launchFirstWaveWallets, launchPostFirstSecondMaxWalletBuyBnb, launchSellBundleClusterSize, bundleClusterAmountRatio, bundleClusterEvenGap, bundleClusterHoldCircPct, bundleClusterSameTrader, bundleClusterSharePct, bundleClusterSize, maxBlockBuyBnb, top2BlockBuyBnb, evenClusterGroups, evenClusterHoldCircPct, evenClusterWallets, top2BundleClusterHoldCircPct, top3BundleClusterHoldCircPct, microBundleBlockCount, microBundleBlockStreak, maxSingleBuyTickBnb, singleSellerBlockSellBnb, sbEqBnbPairCount, crossWalletExactSellCount, entryBundleBuyClusters, buyAmountCoreCount, bundledAvgTradeBnb300, sellStreakBlocks`
  - **全 null（42 键）**：`bundle2WalletBnbSharePct, bundle2WalletBnbShareWin32Pct, bundle2WalletBnbShareWinPct, bundle4WalletBuyerSharePct, bundle4WalletPerWalletMedianBnb, bundleBlockDensityPct, firstBlockBuyAmountSharePct, firstBlockBuyMaxWalletBnb, firstBlockBuyShare, firstBlockBuySupplyPct, firstBlockBuyTotalBnb, firstBlockRiseFromLaunchPct, smallBundle5WalletBuyerSharePct, sbEqBnbPairSellSharePct, exactRoundTripSellSharePct, exactRoundTripWalletSharePct, entryBundlePairGapSec, buyAmountCoreRatio, buyVolumeBnbSinceFirstBigBuy05, buyVolumeBnbSinceFirstBigBuy08, tokenAgeSecSinceFirstBigBuy05, tokenAgeSecSinceFirstBigBuy08, tradedBlkCountSinceFirstBigBuy05, tradedBlkCountSinceFirstBigBuy08, tradesPerSecSinceFirstBigBuy05, tradesPerSecSinceFirstBigBuy08, minMaxBlockSpanSinceFirstBigBuy05, minMaxBlockSpanSinceFirstBigBuy08, launchToFirstBigBuy05Sec, launchToFirstBigBuy08Sec, curBlockBuyBnb, curBlockChgPct, curBlockSellBundleDump, curBlockSellSharePct, curBlockTotalBnb, peakMcapBnb, prevBlockChgPct, prevBlockSellSharePct, blockGapLe1Pct16, blockGapLe1Pct64, blockLiquidityCv, blockLiquidityMedBnb`
  - **唯一其它默认**：`bundledEffBuyers300 = 1`。（38+42+1=81）
- **NaN/Infinity**：JS 比较/排序行为保持；正常 fixture 有限；非有限输出用 `$jsNumber` 编码；不得静默转 null。`_bundleCluster` 在负金额下可产生 `-0`（`Math.round(-0.04*10)/10`）——用 `jsnum::round` 保留，序列化按 codec。

### 2.4 时间/时钟注入（**Lead 已裁定：统一 `TimeMs = f64`，无整数截断回退**）

- **类型**：`pub type TimeMs = f64;`。T4e 全部时间值一律 `TimeMs`：`buildFactorMap`/`_buildFactorMap` 的 `now`，`tick.timestamp`/`tick.vt`，`_evTs`，`pos.buyTime`/`pos.buySignalAt`，`_bundleCountingSince`，`_bundleEvents.ts`、`_blockBuyAgg.t`、`_blockFirstTsAll` 值、`_walletFirstBuyTs` 值、`_bundleBlocks.firstTs`、`_entrySmallSellBlocks.ts`、`_entrySmallSellBundlePruneAt`、`_blkCur.lastTs`、`_launchBlkFirstTs` 值、`_launchFirstBuys.ts`、`_bundleClusterTs` 元素、`_rtAmtBook` 时间无关（ord 仍 f64）；以及 T4a/T4b/T4c/T4f/T4i 的对应 `now`/`timestamp` 签名（上游接口同步补丁，见 §3.4）。**禁止整数 ms 截断或“仅整数 fixture”回退**。
- **周期判定只读 `now` 入参**：`_bundleClusterFactors`（cutoff=now−`bundleWinMs`）、`_bundledAvgTradeFactors`（cutoff=now−`slowDevAvgWinMs`）、`_firstBigBuySinceFactors`（age/sec 用 now）、`firstBlockBuyShare`（now−`_firstBuyAt`≥`firstBlockWindowMs`）、`_curBlockSellBundleDump`（不读 now）；**禁 `Date.now()`/系统钟**。T4f `_entrySmallSellBundleFactors` 的 `now/anchor` 同为 `TimeMs`（T4f 实现）。
- **写点时间只用 `tick.timestamp`/`tick.vt`**（`_updateCurBlockTick`/`_launchWindowAdvance`/`_trackEntrySmallSellBundle`/`_launch*`/`_bundleTrackBlock`/`_blockFirstTsAll`/`_pruneBundleEvents`/`_updateCurBlockTick` 等）；`_roundTripNoteTick` 的 `_pwRtWave` 事件时刻=`tick.vt`（若 finite number）否则 `tick.timestamp`（若 finite）；都无则不计。
- **必须覆盖整数与小数**：`fa-t4e-vt-fractional-001` 为必含 fixture，且覆盖：`now`/`fireTs` 小数对 `_bundleClusterFactors` cutoff、`_bundledAvgTradeFactors` cutoff、`_firstBigBuySinceFactors` age/tps、`firstBlockBuyShare` 窗口边界；`vt` 与 `buyTime`/`buySignalAt` 小数对 `_pwRtWave` elapsed 边界 `[0,10000]`；`_bundleCountingSince` 小数与 firstTs（整数/小数）比较；整数 ms 对照。`fa-t4e-default/launch/curblock/firstbigbuy` 也各加一例小数 `buyTime/now/vt`。含分数字面量必须编解码往返无损（`$jsNumber` 或 JSON number 精确 f64；不得 `parseInt`/`round`/`as i64`）。

### 2.5 两阶段喂食与乱序/跨路径语义（**T4b QA B1 同款分级；禁止错误等价断言**）

**路径 A：直推**（`processTick` 无 defer；价格段→钱包段同 tick 内）。**路径 B：有序 defer**（先全部 `processTick(deferWallet:true)`，再按价格段相同顺序 `applyWalletTick`）。**路径 C：无序 defer**（`applyWalletTick` 任意顺序）。**路径 D：价格段本身乱序**（`processTick` 的 block/li 乱序，通常仅 fuzz/非链序）。

| 键/状态 | A ≡ B？ | A ≡ C？ | 依赖 D？ | 说明 |
|---|---|---|---|---|
| `curBlockBuyBnb/ChgPct/SellSharePct/TotalBnb`、`prevBlockChgPct/SellSharePct`、`sellStreakBlocks`、`peakMcapBnb` | 是 | 是（与钱包段无关；`peakMcap` 需 T4c） | 是（价格段按到达序处理块切换/迟到旧块忽略） | 纯价格段；C 不影响 |
| `blockLiquidityMedBnb/Cv` | 是 | 是 | 否（Map 块求和交换；CV 浮点顺序容差） | 价格段写 `_blockLiqMap` |
| `blockGapLe1Pct16/64` | 是 | 是 | 是（ring 到达序 + 64 上限） | T4b 写 ring；T4e 只读 |
| `sbEqBnbPairCount/SellSharePct` | 是 | 是 | **是**（买先于早 li 卖到达时无回溯配对，§8.8） | 价格段写；C 无关 |
| `firstBlockBuyShare/SupplyPct/RiseFromLaunchPct/AmountSharePct/TotalBnb` | 是 | 是 | 是（价格段链/首块）/T4a | 纯价格段/T4c 峰链 |
| `firstBlockBuyMaxWalletBnb` | 是 | 是（同钱包多笔浮点尾差；max 通常稳） | 否 | 按 `_firstBlockBuyerBnb`（T4f 写）；C 收敛（和交换） |
| `curBlockSellBundleDump` | **价格段 emit 滞后**（wallet 段写前与直推不同，§2.5.1） | 通常收敛（`perW` 和/Set 幂等；`e.ts` min；qualCount 终态由终值判定），**但 `_entrySmallSellBundle` 30s/120s/64 裁剪依赖到达 ts 序，可能丢不同块**；浮点边界 | 是（`_blkCur` 当前块） | fixture 需分 emit 时点；乱序裁剪用例单列 |
| `bundleClusterSize/SharePct/AmountRatio/EvenGap/SameTrader` | 是 | **否（结构性不收敛）**：`_bundleEvents` 可多次 push 同一钱包不同 ts 行（L4297–4307），读点先 `e.ts < cutoff` 过滤再 dedup（不按 `_walletFirstBuyTs` 剪除）；乱序下晚到的更早首买不删除已 push 的较晚行 → cutoff 后仍留下较晚行参与聚簇；**即使事件数 <64 也发生**（§1.4 #27 / §8.17 P24 最小 4-tick 反例：direct size0/share0 vs reverse size2/share100） | 是（`_bundleEvents` ts 到达序；`_activityEvents` 分母同） | **禁止对该 5 键断言 A≡C**；逐臂录 JS 期望；`fa-t4e-bundle-defer-unordered-001` 单列。`_bundleEvents` >64 头部裁剪按到达序可进一步改变保留集 |
| `bundleClusterHoldCircPct/top2BundleClusterHoldCircPct/top3BundleClusterHoldCircPct/evenClusterHoldCircPct/evenClusterWallets/evenClusterGroups` | 是 | 是（`_blockBuyWalletsAll`（T4e 写）与 `_evenBuyBuckets`（**T4d 写**）为 Set/Map，插入序仅影响浮点尾差；无跨 cutoff 多 push 语义） | 否（源自块买家集合；与 `now` 无关；D 只影响价格段表 `_bundleTrackBlock`，不写 `_blockBuyWalletsAll/_evenBuyBuckets`） | 实测（3 seeds×220 tick）direct≡reverse 无差异；`_evenBuyBuckets` 由 T4d 写点提供，T4e 独立 fixture 用 patch |
| `bundle2WalletBnbSharePct/WinPct/Win32Pct`、`bundleBlockDensityPct` | 是 | 是（`_buyBlocks` 按块差分修正；`_test_mm_pure_pair_arm` B8/B11 5040 排列实测 bit 一致） | 否（块内累加交换；浮点尾差容差） | `_buyBlockWinRing` 终态=最大 32 闭合块 |
| `bundle4WalletBuyerSharePct`、`bundle4WalletPerWalletMedianBnb`、`smallBundle5WalletBuyerSharePct`、`maxSingleBuyTickBnb`、`microBundleBlockCount/Streak`、`buyAmountCoreCount/Ratio` | 是 | 是（Set/Map 幂等、块和交换、排序中位；浮点尾差/扣线边界） | 否 | `_trackSmallBundle5Block` 跨线/掉线增量维护终态=集合语义 |
| `maxBlockBuyBnb`、`top2BlockBuyBnb` | 是 | **否（结构性路径相关，Lead 裁定归 (c) 类；仅当 `_blockBuyAgg.size > 64` 且 tick 时间跨度 > `2*bundleWinMs`）**：`_pruneBundleEvents`（L6305–6319）按到达 `tick.timestamp` 删除 `_blockBuyAgg` 中 `agg.t < now-2*bundleWinMs` 的条目；乱序 defer 下被删块的晚到 tick 会以部分和重建条目，`_maxBlockBuyBnb/_secondBlockBuyBnb` 增量锁存结果与 direct 结构性不一致（实测 **direct `maxBlockBuyBnb=0.8` vs unordered `0.5005`**，非浮点尾差）；未触发 prune/64 门槛时与 A≡C 一致 | 否（块内累加序仅浮点尾差；`_pruneBundleEvents` 时间轴依赖到达序） | **禁止对该场景断言 unordered ≡ direct**；quirk fixture `fa-t4e-blockbuyagg-prune-unordered-001` 锁定；现有 random fixtures 刻意 <64 块未锁此 quirk；`_pruneBundleEvents` 见 §6.12 |
| `maxBlockBuyCircPct`(T4d) | 是 | 是（按块累计单调；浮点尾差；`_maxBuyBlockWallets` Set 引用） | 否 | `maxBlockBuyCircPct` 键归 T4d；token 量并列 tie 依赖到达（罕见） |
| `exactRoundTripWalletSharePct/SellSharePct/crossWalletExactSellCount` | 是 | 是（整数计数；`_rtAmtBook` 卖前买后全量重算；§8.9 实测乱序 `exact` 仍 100%） | 否（无 blockNumber 时 `ord=_rtArrivalSeq` 依赖到达序，见 §6.2） | 价格段仅 ord 依据 block/li；无块号回落到达序属参数边界 |
| `entryBundleBuyClusters`、`entryBundlePairGapSec` | 是 | **基本是**（块表两段式；`_bundleClusterTs` 最小间距=两两真最小，除非 >64 簇裁剪造成跨代最小丢失，§6.4） | 是（`firstTs`=首个到达买 tick ts，非 min；`_bundleBlocks` 256 裁剪后晚到钱包 throw） | `_test_t280g_bundle_pump_exit` D3/D4/D8 锁定 |
| `bundledAvgTradeBnb300/bundledEffBuyers300` | 是 | 基本是（ring/Maps 浮点序；ring 128 头裁剪对乱序旧行插尾不折回） | 否 | `_slowDevBuyRing` T4d 写 |
| `firstBigBuySince*`（12） | 是 | 是（块和交换/Map min/count；浮点尾差） | 是（`_tradedBlockPrices` 链 T4a；`_blockBuyBnbAll/_blockFirstTsAll` 价格段/钱包段） | 输出随 now 变（age/sec） |
| `launch*`（15） | 是（有序 defer ≡ direct；实测链序 apply 5/5/8/7） | **否（结构性）**：无序 apply 若出窗行先到→提前冻结、窗内行全被跳过；`launchFrozen` 定格（实测 0/0/0/0）；窗内次序影响 Map 插入/浮点/5000 帽 | 是（`_launchBlkFirstTs` min / `_launchFirstBuys` min/冻结） | **fixture 禁止对 launch* 断言 A≡C；必须单列 `fa-t4e-launch-defer-unordered-001` 锁定 quirk** |
| 状态 `_maxEqualBundleWallets` / `_pendingBundleBlock` | 是 | **否**（§1.4 #6：8 vs 1） | 是（blockNumber 0 falsy） | T4f `entryMaxEqualBundleWallets`/`sinceEntryEqualBundleWallets` 读数受此影响；fixture 单列 |
| 状态 `_pwRtWaveGroups/_pwRtWaveMax`（pos） | 是 | **否**（§1.4 #8：先卖后买丢波次；整数精确计数仍收敛） | 否 | T4f `getPostFillRtWaveStats` 读；fixture 单列 |
| 状态 `_blockBuyAgg.t` | 是 | **否**（首个到达 ts，非 min） | 是 | T4c `legGap*` 读；fixture 记录 apply 序 |
| 状态 `_entrySmallSellBlocks` 裁剪 | 是 | **部分否**（30s 节流以到达 ts 为轴、>64 才剪 120s；乱序先到旧 ts 可让 prune 不触发/剪不同块） | 是（`tick.timestamp`） | T4f 事件读点受候选集影响；fixture 记录 |

#### 2.5.1 两段 emit 的时点差（T4e）

- **价格段 emit**（`processTick(deferWallet:true)` 后立即 build）：所有 T4e **价格段状态**已最新（`_blkCur/_prevBlockStat/_blockLiqMap/_blockGapRing`(T4b)/`_sbEqBnb*`/`_bundleBlocks` 只登记了 `firstTs` 与空 wallets/`_blockFirstTsAll/_blockTickCountAll`）；**钱包段状态仍是上一 tick**：`bundle*`/`bundleCluster*`/`evenCluster*`/`bundle4*`/`smallBundle5*`/`micro*`/`buyAmountCore*`/`exactRoundTrip*`/`entryBundle*`（wallets 空 → clusters 0）/`maxBlockBuyBnb/top2`/`maxSingle`/`singleSeller`/`firstBigBuy*`/`bundledAvg*`/`launch*`（`_launchWindowClosed` 仍 false，值基于旧 launch maps）/`firstBlockBuyMaxWalletBnb`/`curBlockSellBundleDump`（wallet 事件未入）全部滞后。
- **钱包段 emit**（`applyWalletTick`）：与价格段相同状态机 + 本 tick 钱包写点已执行，但 `now` = 该 deferred tick 的 `tick.timestamp`（乱序回推时 as-of 键如 `bundleClusterSharePct`/`bundledAvg*`/`firstBigBuy*` 的 cutoff/age 按旧 ts 计算；events 必须逐条由 JS 录制期望）。
- fixture 需分别记录两段 emit（`expect.events`），不得把价格段与钱包段期望混写。

---

## 3. 状态与数据结构

> T4a 已在 `TokenState` 预留全部字段（§3.3 全清单），其中部分为 `Value`/错类型占位（`_positions` 当前已是 `IndexMap<String, PositionSeed>`，不属 T4e 替换项，T4f 对齐）。**T4e 必须把下列 T4e 字段改为强类型并保持字段名/初值/编码形状；不得在别处另建同名 state 或重复写点。** 原 JS 名保留在括号中。

### 3.1 T4e 读写字段（初值 = JS `_createEmptyState`，见 L5283–5545）

| Rust 字段（JS 名） | JS 初值 | T4e 类型建议 | 写点 | 读点 / 容量 / 裁剪 |
|---|---|---|---|---|
| `_bundle_events` (`_bundleEvents`) | `[]` | `Vec<BundleEvent{ts:TimeMs, blk:Option<i64>, li:Option<i64>, w:String, bnb:f64, trader:Option<String>}>` | 钱包段首买 min 更新（L4300） | `_bundleClusterFactors`；T4a `_pruneBundleEvents`（len>64 且头部 ts<now−2×bundleWinMs 才 splice；§6.12） |
| `_wallet_first_buy_ts` (`_walletFirstBuyTs`) | `Map()` | `IndexMap<String, TimeMs>` | 钱包段 L4297–4299（min ts） | 首买判定；全史不裁 |
| `_block_buy_agg` (`_blockBuyAgg`) | `Map()` | `IndexMap<i64, BlockBuyAgg{t:TimeMs,b:f64,bnb_b:f64,wallets:IndexSet<String>}>` | 钱包段 L4145–4156（buy & blockNumber非null） | `_pruneBundleEvents`（size>64 删 `t<now−2*bundleWinMs`）；T4c `legGap*` 只读；全史不裁（除 prune） |
| `_max_block_buy_tokens` (`_maxBlockBuyTokens`) | `0` | `f64` | 钱包段 L4173–4177 | 单调 max；`_bundleClusterFactors` out |
| `_max_block_buy_blk` (`_maxBlockBuyBlk`) | `null` | `Option<i64>` | 同上 | out/debug |
| `_max_block_buy_bnb` (`_maxBlockBuyBnb`) | `0` | `f64` | 钱包段 L4190–4199 | `maxBlockBuyBnb/top2` 读 |
| `_max_block_buy_bnb_blk` (`_maxBlockBuyBnbBlk`) | `null` | `Option<i64>` | 钱包段 L4198–4199 | `_secondBlockBuyBnbBlk` 去重 |
| `_second_block_buy_bnb` (`_secondBlockBuyBnb`) | `0` | `f64` | 钱包段 L4196–4206 | top2 |
| `_second_block_buy_blk` (`_secondBlockBuyBlk`) | `null` | `Option<i64>` | 同上 | 去重 |
| `_max_buy_block_wallets` (`_maxBuyBlockWallets`) | `null` | `Option<SharedWalletSet>`（`Rc<RefCell<IndexSet<String>>>`，见 §3.2） | 钱包段 L4176 赋值引用（T4e 写） | T4d `max_block_buy_circ_pct` helper 只读；**T4e 不计算 maxBlockBuyCircPct**；与 `_blockBuyAgg[blk].wallets` 同引用 |
| `_block_buy_wallets_all` (`_blockBuyWalletsAll`) | `Map()` | `IndexMap<i64, IndexSet<String>>` | 钱包段 L4213–4220 | T4d `sweep_block_stats`；`_bundleClusterFactors` top2/top3；全史不裁 |
| `_block_buy_bnb_all` (`_blockBuyBnbAll`) | `Map()` | `IndexMap<i64, f64>` | 钱包段 L4160 | `_firstBigBuySinceFactors`；T4d `sweep_block_stats`；全史不裁 |
| `_block_first_ts_all` (`_blockFirstTsAll`) | `Map()` | `IndexMap<i64, TimeMs>` | 价格段 L2653–2656（min ts；**所有 tick**） | `_firstBigBuySinceFactors`；全史不裁 |
| `_block_tick_count_all` (`_blockTickCountAll`) | `Map()` | `IndexMap<i64, i64>` | 价格段 L2657（**所有 tick**） | `_firstBigBuySinceFactors`；全史不裁 |
| `_multi_wallet_block_buyers` (`_multiWalletBlockBuyers`) | `Set()` | `IndexSet<String>` | 钱包段 L4225–4231 | `bundle4WalletBuyerSharePct`；全史不裁 |
| `_block_buy_wallet_bnb_all` (`_blockBuyWalletBnbAll`) | `Map()` | `IndexMap<i64, IndexMap<String, f64>>` | 钱包段 L4236–4242 | `bundle4WalletPerWalletMedianBnb`/`microBundle*`/`_trackSmallBundle5Block`；全史不裁 |
| `_small_bundle5_block_qualified` (`_smallBundle5BlockQualified`) | `null`（lazy） | `Option<IndexSet<i64>>` | `_trackSmallBundle5Block` L3650 lazy 建 | `_trackSmallBundle5Block`；全史不裁 |
| `_small_bundle5_wallet_block_count` (`_smallBundle5WalletBlockCount`) | `null`（lazy） | `Option<IndexMap<String, i64>>` | 同上 L3651 lazy 建 | `smallBundle5WalletBuyerSharePct`（size）；全史不裁 |
| `_max_single_buy_tick_bnb` (`_maxSingleBuyTickBnb`) | `0` | `f64` | 钱包段 L3687（**在 walletAddr 检查前**） | `maxSingleBuyTickBnb` |
| `_buy_amounts_all` (`_buyAmountsAll`) | `[]` | `Vec<f64>` | 钱包段 L4144（`isBuy && bnbAmount>0`；**block 可 null**） | `buyAmountCore*`；全史不裁 |
| `_rt_wallet_buy_tok` (`_rtWalletBuyTok`) | `Map()` | `IndexMap<String, f64>` | `_roundTripNoteTick` L3549 | 钱包精确往返；全史不裁 |
| `_rt_wallet_sell_tok` (`_rtWalletSellTok`) | `Map()` | `IndexMap<String, f64>` | L3550 | 同上 |
| `_rt_wallet_exact_count` (`_rtWalletExactCount`) | `0` | `i64` | L3552 跨界 ±1（望远镜=终值满足者数） | `exactRoundTripWalletSharePct` |
| `_rt_amt_book` (`_rtAmtBook`) | `Map()` | `IndexMap<String, RtAmountBucket>`（§3.2） | `_roundTripNoteTick` L3558–3614 | `exactRoundTrip*`；全史不裁 |
| `_rt_total_sells` (`_rtTotalSells`) | `0` | `i64` | L3598 | `exactRoundTripSellSharePct` |
| `_rt_exact_sell_count` (`_rtExactSellCount`) | `0` | `i64` | L3578–3579/L3614 | 同上 |
| `_rt_cross_exact_sell_count` (`_rtCrossExactSellCount`) | `0` | `i64` | L3579/L3613 | `crossWalletExactSellCount` |
| `_rt_arrival_seq` (`_rtArrivalSeq`) | `undefined`（惰性） | `Option<Option<i64>>`（见 T4a §3.3.1；或 `Option<i64>` 但需保留初值 undefined 编码） | L3569（无 block 时自增） | ord 回落 |
| `_sb_eq_bnb_pair_count` (`_sbEqBnbPairCount`) | `0` | `i64` | `_noteSameBlockEqBnbPair` L3528（`||0`） | `sbEqBnbPairCount` |
| `_sb_eq_bnb_sell_count` (`_sbEqBnbSellCount`) | `0` | `i64` | L3532 | share 分母 |
| `_sb_eq_bnb_block_sells` (`_sbEqBnbBlockSells`) | `Map()` | `IndexMap<i64, Vec<SbEqSell{li:f64,bnb:f64,used:bool}>>` | L3507–3533 | 写点自身；裁剪见 §6.1 |
| `_sb_eq_bnb_arrival_seq` (`_sbEqBnbArrivalSeq`) | `0` | `i64` | L3506（log_index 缺失/非有限时自增） | 合成 li=`1e12+seq` |
| `_even_buy_buckets` (`_evenBuyBuckets`) | `Map()` | `IndexMap<String, IndexSet<String>>` | **T4d 写点（钱包段 L4258–4265；`walletAddr && bnbAmount>=earlyUniformDustBnb`；block 可 null）；T4e 不写** | T4e `_bundleClusterFactors` 只读产 `evenCluster*` 三键；全史不裁 |
| `_buy_block_count` (`_buyBlockCount`) | `0` | `i64` | `_buyBlockApply` L3387 | `bundleBlockDensityPct` |
| `_bundle_block_count` (`_bundleBlockCount`) | `0` | `i64` | L3388 | 同上 |
| `_buy_blocks` (`_buyBlocks`) | `null`（lazy） | `Option<IndexMap<i64, BuyBlockEntry>>`（§3.2） | `_buyBlockTrack` L3283–3316 | join `_buyBlockWinRing`；**全史不裁**（无裁剪） |
| `_buy_max_block` (`_buyMaxBlock`) | `null` | `Option<i64>` | L3289–3292 | 闭合判据 |
| `_buy_block_win_ring` (`_buyBlockWinRing`) | `null`（lazy `[]`） | `Option<Vec<i64>>`（升序） | `_registerClosedBuyBlock` L3331–3340 | `WinPct`/`Win32Pct`；≥32 时丢最小 |
| `_bundle2_wallet_bnb` (`_bundle2WalletBnb`) | `0` | `f64` | `_buyBlockApply` L3390 差分 | `bundle2WalletBnbSharePct` |
| `_total_buy_block_bnb` (`_totalBuyBlockBnb`) | `0` | `f64` | L3389 差分 | 分母 |
| `_block_liq_map` (`_blockLiqMap`) | `null`（lazy Map） | `Option<IndexMap<i64, f64>>` | 价格段 L2644–2647（`blockNumber!==null && bnbAmount>0`） | `blockLiquidityMedBnb/Cv`；全史不裁 |
| `_sell_block_map` (`_sellBlockMap`) | `null`（lazy） | `Option<IndexMap<i64, SellBlockEntry{bnb:f64, wallets:IndexSet<String>}>>` | 钱包段 L3705–3712 | `singleSellerBlockSellBnb`；全史不裁 |
| `_entry_small_sell_blocks` (`_entrySmallSellBlocks`) | `null`（lazy） | `Option<IndexMap<i64, EntrySmallSellBlock>>` | `_trackEntrySmallSellBundle` L8822–8860（T4e 写） | T4e `curBlockSellBundleDump` / T4f reader（只读）；prune 见 §6.7 |
| `_entry_small_sell_bundle_candidate_blocks` (`_entrySmallSellBundleCandidateBlocks`) | `null`（lazy Set） | `Option<IndexSet<i64>>` | 同上 L8839–8845（T4e 写） | T4f `_entrySmallSellBundleFactors` 只读（T4e 不实现 reader） |
| `_entry_small_sell_bundle_prune_at` (`_entrySmallSellBundlePruneAt`) | `0` | `TimeMs`（JS number；与 tick.ts 同域） | L8850（T4e 写） | 30s 节流 |
| `_wallet_first_buy_block` (`_walletFirstBuyBlock`) | `null`（lazy Map） | `Option<IndexMap<String, i64>>` | `_trackEntrySmallSellBundle` L8815–8817（lowercase 钱包→min block；T4e 写） | T4e `curBlockSellBundleDump` / T4f reader；全史不裁 |
| `_blk_cur` (`_blkCur`) | `null` | `Option<BlkCur>`（§3.2） | `_updateCurBlockTick`/`_updateCurBlockReliable` | `_curBlockPriceFactors`/`_curBlockSellBundleDump` |
| `_prev_closed_blk_close` (`_prevClosedBlkClose`) | `null` | `Option<f64>` | `_updateCurBlockTick` L8903 | `curBlockChgPct`/prev chg |
| `_prev_block_stat` (`_prevBlockStat`) | `null` | `Option<PrevBlockStat{bn:i64, sell_share_pct:Option<f64>, chg_pct:Option<f64>, sell_streak_blocks:i64}>` | L8896–8901 | `_prevBlockPriceFactors` |
| `_sell_streak_blocks` (`_sellStreakBlocks`) | `0` | `i64` | L8895 | `sellStreakBlocks` |
| `_bundle_blocks` (`_bundleBlocks`) | `null`（lazy Map） | `Option<IndexMap<i64, BundleBlockEntry{firstTs:TimeMs, wallets:IndexSet<String>, total:f64, counted:bool}>>` | 价格段登记 `_bundleTrackBlock`；钱包段写 `_applyWalletAggregation` | `_bundleEvalBlock`；上限 256（删最小块号） |
| `_bundle_max_buy_block` (`_bundleMaxBuyBlock`) | `null` | `Option<i64>` | `_bundleTrackBlock` L3405–3407 | 闭合判据 |
| `_bundle_counting_since` (`_bundleCountingSince`) | `null` | **`Option<TimeMs>`（f64；Lead 已裁）** | T4f `setBuyState` L4925；`revertEntryAnchors` L4744 清 null | `_bundleEvalBlock`：`null` 或 `firstTs < since` 不计 |
| `_entry_bundle_buy_clusters` (`_entryBundleBuyClusters`) | `0` | `i64` | `_bundleEvalBlock` L3436；revert 清零 | `entryBundleBuyClusters` |
| `_entry_bundle_pair_min_gap_sec` (`_entryBundlePairMinGapSec`) | `null` | `Option<f64>` | `_bundleEvalBlock` L3444；revert 清 null | `entryBundlePairGapSec` |
| `_bundle_cluster_ts` (`_bundleClusterTs`) | `null`（lazy `[]`） | `Option<Vec<TimeMs>>`（升序，≤64） | `_bundleEvalBlock` L3437–3446；revert null | 相邻间距锁存 |
| `_pending_bundle_block` (`_pendingBundleBlock`) | `null` | `Option<PendingBundleBlock{block:i64, buckets:IndexMap<String, IndexSet<String>>}>`（**T4a 当前占位 `Option<i64>` 错误，必须改**） | `_trackEqualBundleBuy` / `_settleEqualBundleBlock` | `_trackEqualBundleBuy` |
| `_max_equal_bundle_wallets` (`_maxEqualBundleWallets`) | `0` | `i64` | `_settleEqualBundleBlock` L6601（单调 max）；T4f `setBuyState` L4923 清零 | T4f `entryMaxEqualBundleWallets`/`sinceEntryEqualBundleWallets` |
| `_launch_window_closed` (`_launchWindowClosed`) | `false` | `bool` | `_launchWindowAdvance` L8449 | `_launchBundleFactors`/全部 launch 写点 |
| `_launch_frozen` (`_launchFrozen`) | `null` | `Option<LaunchFrozen>`（15 字段强类型；或 encoded value） | `_launchWindowAdvance` L8450 | `_launchBundleFactors` 首行直接返回 |
| `_launch_wallet_buys` (`_launchWalletBuys`) | `Map()` | `IndexMap<String, f64>` | 钱包段 L4279–4281（窗未关且 isBuy） | launch 读点 |
| `_launch_first_buys` (`_launchFirstBuys`) | `Map()` | `IndexMap<String, LaunchFirstBuy{ts:TimeMs,blk:Option<i64>,li:Option<i64>,w:String,bnb:f64,trader:Option<String>}>` | 钱包段 L4311–4322（firstBuyTs 更新且窗未关且 cap/已有） | launch 读点 |
| `_launch_buy_bnb` (`_launchBuyBnb`) | `0` | `f64` | 钱包段 L4331（窗未关且 isBuy，**无 walletAddr 门**） | launch share/dominance 分母 |
| `_launch_blk_first_ts` (`_launchBlkFirstTs`) | `Map()` | `IndexMap<i64, TimeMs>`（min ts） | 钱包段 L4354–4358 | first wave/firstSecond |
| `_launch_wallet_sells` (`_launchWalletSells`) | `Map()` | `IndexMap<String, f64>` | 钱包段 L4338–4340（窗未关且 !isBuy && walletAddr） | sell cluster 尘线 |
| `_launch_block_sell_wallets` (`_launchBlockSellWallets`) | `Map()` | `IndexMap<i64, IndexSet<String>>` | 钱包段 L4341–4348 | sell cluster |
| `_launch_block_buys` (`_launchBlockBuys`) | `Map()` | `IndexMap<i64, IndexMap<String, f64>>` | 钱包段 L4288–4295（walletAddr && blockNumber非null） | waves/firstSecond/dominance |

> `_entrySmallSellBundlePruneAt` 与 `_rtAmountBook` 等的嵌套类型由 `encode.rs` 编解码；`_pendingBundleBlock`、`_blkCur`、`_prevBlockStat`、`_launchFrozen` 等当前 T4a 为 `Value` 占位，**T4e 需替换为强类型并扩展 `encode.rs` 快照/patch**（§3.4）。

### 3.2 嵌套结构精确形状

```text
type TimeMs = f64;  // 全片时间字段统一；不截断小数
BundleEvent      { ts: TimeMs, blk: Option<i64>, li: Option<i64>, w: String, bnb: f64, trader: Option<String> }
BlockBuyAgg      { t: TimeMs, b: f64, bnbB: f64, wallets: IndexSet<String> }  // t=首个到达买 tick ts（非 min）
BuyBlockEntry    { bnb: f64, wallets: IndexSet<String>, large: bool, judged: bool, bundle: bool, two: bool }
SellBlockEntry   { bnb: f64, wallets: IndexSet<String> }                  // wallets = lowercase 卖方钱包
BlkCur           { bn: i64, buyBnb: f64, sellBnb: f64, buyTrades: i64, sellTrades: i64,
                   relClose: Option<f64>, relLogIdx: Option<i64>, lastTs: Option<TimeMs> }
PrevBlockStat    { bn: i64, sellSharePct: Option<f64>, chgPct: Option<f64>, sellStreakBlocks: i64 }
EntrySmallSellBlock { bn: i64, ts: TimeMs, perW: IndexMap<String, f64>, qualCount: i64 } // keys lowercase
PendingBundleBlock  { block: i64, buckets: IndexMap<String, IndexSet<String>> }   // key=bnb.toFixed(4)
BundleBlockEntry    { firstTs: TimeMs, wallets: IndexSet<String>, total: f64, counted: bool }
LaunchFirstBuy      { ts: TimeMs, blk: Option<i64>, li: Option<i64>, w: String, bnb: f64, trader: Option<String> }
RtAmountBucket      { buyMin: IndexMap<String, f64>, sells: Vec<RtSell{w:String, ord:f64}>,
                      c: RtContrib{same:i64,cross:i64,exact:i64}, min1:f64, min2:f64, w1:Option<String>, maxSellOrd:f64 }
RtSell              { w: String, ord: f64 }
SbEqSell            { li: f64, bnb: f64, used: bool }
LaunchFrozen        { 15 个 launch 键值（§7.8 #1–#15），按 JS 快照对象字段同文 }
```

- `_maxBuyBlockWallets` 引用语义：JS 中 `_maxBuyBlockWallets = _bbCur.wallets` 与 `_blockBuyAgg[blockNumber].wallets` **同一 Set**；之后同块新买家 `.add` 同时并入；`_blockBuyAgg` 被 prune 删除后旧 Set 对象仍被 `_maxBuyBlockWallets` 持有（该块晚到新条目新建 Set 不再共享）。Rust 固定采用单线程共享句柄 **`Rc<RefCell<IndexSet<String>>>`**（`FactorAggregator.states` 为单线程字段；`BlockBuyAgg.wallets` 与 `MaxBuyBlockWallets` 同型共享；须提供 prune 后旧句柄与新条目独立性、编码 `$jsSet`、clone/equality 往返单测）；不得深拷贝导致晚到买家不入 T4d `max_block_buy_circ_pct`，也不得在 prune 后因 map 重建而错误并入新 Set。
- `_positions`（T4f 拥有）：当前 Rust 基线已是 `IndexMap<String, PositionSeed>`（`state.rs:243`；`PositionSeed { buy_time: Option<i64>, fields: IndexMap<String, Value> }`，`types.rs:971`），**不是 `Vec<()>`**。T4f 将 `PositionSeed`/`PositionState` 强类型化；T4e 的 `_roundTripNoteTick` 仅写 `_pwRtWaveGroups`/`_pwRtWaveMax`（当前 T4f 类型 `IndexMap<String,i64>`/`i64`；时间 `TimeMs`），调用 T4f helper/同式，不另建字段。
- `_rtAmtBook.buyMin`/`sells` 的链上序 `ord` 是 `f64`（`block*1e7 + li` 可超 2^53? 链块 ~1e8、li ~1e3 → ~1e15 < 2^53=9e15；仍按 JS double）。`min1/min2=Infinity`、`w1=null`、`maxSellOrd=-Infinity` 初值（Rust f64::INFINITY/NEG_INFINITY/None）。
- `_blkCur.bn` 等 block 号在 JS 为 Number；Rust 用 `i64`（tick typed；若 patched 非整数按 fixture 禁止/整数化 §13）。
- `firstTs`/`ts`/`lastTs` 等时间字段统一 `TimeMs = f64`（Lead 裁定，§2.4）；可小数，禁止整数截断；整数/小数均须 fixture 覆盖。

### 3.3 与 T4a `_tradedBlockPrices` 链/块字段的衔接

- T4a 在价格段 step 34.2 写 `state._tradedBlockPrices: Vec<TradedBlockPrice{blockNumber:Option<i64>, ts:TimeMs, price:f64}>`（同块更新末价、新块 push、>60 块裁到末 40 块、`_tradedBlockCount` 全史计数不回退；时间字段统一 `TimeMs`），T4e **只读**：
  - `_firstBigBuySinceFactors`：`chain.filter(x => x.blockNumber >= anchor)` 得 `since`；`tradedBlkCountSinceFirstBigBuyXX = since.length`；`minMaxBlockSpanSinceFirstBigBuyXX` 对 `since` 仅用 `price` 找 min/max 下标（严格 `<` / `>`，平手取先出现；`spanned = since.length>=2`）。
  - 注意 `TradedBlockPrice.blockNumber` 在 T4a 可为 `Option<i64>`（JS null 时 `blockNumber` 仍 `null` 会进链？见 T4a；`_firstBigBuySince` 的 `x.blockNumber >= anchor` 在 null 时 JS `null >= anchor` 为 false/true? `null >= 0` true! T4a `_tradedBlockPrices` `blockNumber` 可 null? T4a step 34.2 在 `priceReliable` 下且 `blockNumber` 可能 null（T4a 代码 push `{blockNumber}` 无条件在该段；若 blockNumber null 且 priceReliable... priceReliable 不要求 blockNumber；JS `x.blockNumber >= anchor`：`null >= anchor` 对 anchor>0 false，anchor=0 true；typed Rust Option 需按 JS 语义处理：`None` 与数字比较按 `null` 转 0。fixture 仅在带块 tick 上测；记 §13 Q7）。`ts`/`price` 仅 price 用于 span；`ts` 不参与 `_firstBigBuy`（用 `_blockFirstTsAll`）。
- 首块字段（T4a 写）：`firstBlockNumber`（首个 block_number!=null 的 tick，任意买卖）、`_firstBuyAt`（首个 isBuy tick ts）、`_firstBlockBuyBnb`（`_firstBuyAt` 起 window 内买额）、`_firstBlockBuyTokens`/`_firstBlockBuyBnbAmount`（首块内买）、`_firstBlockLastRelPriceBnb`（首块内可靠价）；T4e 读它们产 `firstBlock*` 6 键（§7.7），**不得重写**。
- `_circDen`：T4a 写 `_circTokens` 与 `_walletNetTokens`；T4e（及 T4d）读时按 `max(_circTokens, Σ_{v>0} v)` 计算（JS L10068–10072，单趟遍历 Map 顺序；`Σ正净持仓` 浮点顺序依赖 Map 插入序，fixture 需按 JS 录制）。T4e `_bundleClusterFactors(state, now, circDen, out)` 接收 `circDen`；`_buildFactorMap` 在 L10068 计算（仅 `_needAny(_CIRC_DEN_FACTOR_KEYS)`；全量恒真；`_CIRC_DEN_FACTOR_KEYS` 含 `..._BUNDLE_CLUSTER_FACTOR_KEYS`）。
- `_blockBuyAgg` 与 T4c：T4e 写 `{t,b,bnbB,wallets}`，T4c `legGap*` 只读 `bb.t`/`bb.bnbB || 0`/`wallets`（按 `t` 排序）；T4e 不改 T4c 读取语义（`t` 到达序 quirk 见 §1.4 #7）。
- `_slowDevBuyRing` 与 T4d：T4e 只读（§6.11 给出 T4d 必须满足的写点契约）。
- `_blockGapRing` 与 T4b：T4e 只读。

### 3.4 Rust state / encode / harness 必须同步的改动（可执行清单）

1. **当前 Rust 基线（2026-12-24 工作树核对，HEAD 含 T4b/T4c 改动）**：`state.rs` 已有 `_positions: IndexMap<String, PositionSeed>`（L243；**不是旧 spec 写的 `Vec<()>`**），`types.rs:971` `PositionSeed { buy_time: Option<i64>, fields: IndexMap<String, Value> }`，`encode.rs` 已支持 `_positions` 快照/patch（T4b/T4c 种子依赖）；T4e **不得回退/破坏**这些 T4b/T4c 既有字段与 fixture。仍需按 §3.1/§3.2 修改的 T4e 字段：
   - `_pending_bundle_block: Option<i64>` → `Option<PendingBundleBlock>`（JS 是 `{block, buckets:Map}`；当前 state.rs:291）。
   - `_bundle_counting_since: Option<i64>` → **`Option<TimeMs>`（= Option<f64>，Lead 已裁无回退；当前 state.rs:84）**。
   - `_max_buy_block_wallets: Option<Value>` → 共享钱包集合 `Option<Rc<RefCell<IndexSet<String>>>>`（当前 state.rs:208；§3.2；单线程可行，编码/克隆/相等往返单测固定）。
   - `_block_buy_agg: Vec<(Value,Value)>` → `IndexMap<i64, BlockBuyAgg>`（当前 state.rs:201；同步 `prune_bundle_events_at` 改强类型，保持 `t` 语义）。
   - `_small_bundle5_block_qualified`/`_small_bundle5_wallet_block_count` → typed Option 集合/映射（初值 None 对应 JS null）。
   - 其余 `_blk_cur/_prev_block_stat/_launch_frozen/_launch_first_buys/_rt_amt_book/_sb_eq_bnb_block_sells/_entry_small_sell_blocks/_entry_small_sell_bundle_candidate_blocks/_wallet_first_buy_block/_buy_blocks/_buy_block_win_ring/_bundle_blocks/_bundle_cluster_ts/_block_liq_map/_sell_block_map` 等强类型化；保留 JS 原名映射/快照编码；所有时间字段 `TimeMs=f64`。
2. **`types.rs::FaTick` 与时间类型**：新增 `pub vt: Option<TimeMs>`（`from_json` 解析数值 `vt`；非 number/非有限 → None），用于 `_roundTripNoteTick`；`timestamp` 当前 `Option<i64>`（types.rs:485）须改为 **`Option<TimeMs>`**（T4a 类型补丁；不得以边界转换截断小数）；`factor_map.rs` 当前 `build_factor_map_inner(state, now_ms: i64, ...)`（L40）及 T4b/T4c/T4f/T4i 相关 `now`/时间入参一并统一 `TimeMs`（接口补丁，Lead 已裁）。T4e 内部不得出现时间 `as i64`/`round`/`parseInt`。
3. **`state.rs` / `types.rs` 的 T4f 对齐（不重定义）**：T4f 拥有 `PositionSeed`/`PositionState` 与 `note_post_fill_rt_wave(state, tick, walletAddr, ownOrd, ord)`；T4e 不得回退 `PositionSeed.fields` 或另建 pos 字段。与 T4f 对齐的最小契约：`buy_time: Option<TimeMs>`、`buy_signal_at: Option<TimeMs>`、`_pwRtWaveGroups: IndexMap<String,i64>`、`_pwRtWaveMax: i64`（计数；当前 T4f §3.3/§1.4 #15；若 T4f 改型须同步）；T4e `_roundTripNoteTick` 调用 T4f helper 或同位置逐字同式；T4e 独立 fixture 可 `patchTokenState` 种最小 pos（§12）。
4. `rust/crates/richer-fa/src/encode.rs`：`DEFAULT_STATE_FIELDS`/`EXTRA_STATE_FIELDS` 与 `patch_state_field`/state 快照增加 T4e 全部字段（§3.1）与其嵌套 Map/Set/object 编码；嵌套对象 JSON 键保持 JS camelCase（Rust snake_case 字段须显式映射）；`_maxBuyBlockWallets` 共享集合编码 `$jsSet` 并测共享引用语义；确保 `_jsUndefined` 惰性字段（`_rtArrivalSeq`）形状保持 T4a 约定。
5. **harness**：以现有 `scripts/rust-parity/fa-t4b-fixture-harness.cjs`（`SLICE_CONFIG` 143 键 / 41 字段，含 `_positions/_firstBigBuyer/_walletEvents`）为基参数化扩展 M1-T4e slice（81 hash、已实现切片键集、full/neededKeys/subset 三种投影，不得硬编码 61/143）；`ALL_STATE_FIELDS` 扩展 §3.1 全部字段与 §12.2 上游字段；`_firstBlockBuyerBnb` 当前不在 T4b 白名单，需 T4f 或 T4e fixture 临时补入。`getFactorKeys` 期望按当前切片集合参数化。
6. 错误文案：`WalletTickWithoutState` 已有；新增 bundle 缺块表错误（§6.4 逐字），T4a harness `$jsThrow`/单测断言正则 `/两阶段喂食契约被破坏/`。

### 3.5 模块级状态

T4e **不新增模块级可变状态**（无 roster/override/market 全局）；全部状态在 `TokenState` 或 T4f pos。常量均为不可变（§4）。T4e 读 `SharedFaState` 仅无（`_trackEqualBundleBuy` 用 core 常量 `AGGREGATOR_ROUTER_ADDRS`，非共享状态）。

---

## 4. 常量与 factorParams

### 4.1 factorParams（来自 `FACTOR_PARAM_DEFAULTS`，JS L793–940；T4a 已合并浅覆盖）

| 参数 | 默认 | T4e 用途 |
|---|---:|---|
| `bundleWinMs` | 10000 | `_bundleClusterFactors` cutoff=`now−bundleWinMs`；`_pruneActivityEvents`、`_pruneBundleEvents`（2×） |
| `bundlePumpMinWallets` | 5 | `_bundleEvalBlock` 簇钱包数门（`e.wallets.size >=`） |
| `launchBundleWinMs` | 90000 | `_launchWindowAdvance` 冻结：`ts−firstTickAt > launchBundleWinMs` 才关窗；恰等仍在窗内 |
| `holderDustBnb` | 0.015 | `_launchBundleFactors` `buyDust/sellDust/waveDust`；`||0` 语义（0/NaN→0；负值 truthy，`buyDust>0` false→不过滤） |
| `earlyUniformDustBnb` | 0.01 | `_evenBuyBuckets`/`_buyBlockTrack` 尘门（`>=`）；`_launchBundleFactors` T172 分组门 `e.bnb < dust` |
| `slowDevAvgWinMs` | 300000 | `_bundledAvgTradeFactors` cutoff=`now−slowDevAvgWinMs`；`_slowDevBuyRing` 裁剪 2× |

> `bundlePumpMinWallets` 虽以 `BUNDLE_PUMP_MIN_WALLETS=5` 常量初始化，但运行期读 `this._fp.bundlePumpMinWallets`（实验级覆盖生效）；JS `_bundleEvalBlock` 中 `wallets.size < fp...` 与 `total < 0.2` 用常量 `BUNDLE_PUMP_MIN_TOTAL_BNB=0.2`（不可覆盖）。

### 4.2 硬编码常量（调线=改代码；数值严格照抄）

| 常量 | 值 | JS 行 | T4e 用途 |
|---|---:|---|---|
| `RT_WALLET_MATCH_REL_TOL` | `1e-9` | 155 | `rtApproxEq` |
| `RT_AMOUNT_KEY_PRECISION` | `10` | 156 | `rtAmountKey` `toPrecision(10)` |
| `SB_EQ_BNB_PAIR_BAND_LN` | `1e-6` | 170 | 同额 BNB 对倒 `|ln(buy/sell)| <=` |
| `SB_EQ_BNB_PAIR_KEEP_BLOCKS` | `16` | 171 | 块卖单表裁剪阈值（实际见 §6.1：稀疏保留17） |
| `POST_FILL_WASH_MIN_PAIRS` / `MAX_PROFIT_PCT` | 3 / 5 | 172–173 | T4f 读出用（T4e 写 `_sbEqBnbPairCount`） |
| `POST_FILL_RT_WAVE_WINDOW_MS` | `10000` | 181 | `_roundTripNoteTick` pos 波次 elapsed∈[0,10000] |
| `POST_FILL_RT_WAVE_MIN_COUNT` / `MAX_PROFIT_PCT` | 4 / 5 | 180,182 | T4f 读出用 |
| `FIRST_BLOCK_BUYER_MIN_BNB` / `WINDOW_MS` | 0.1 / 3000 | 187–188 | T4f 首块买入钱包出口；`_firstBlockBuyerBnb` 写门是 bnb>0 非 0.1 |
| `EQUAL_BUNDLE_EXIT_MIN_WALLETS` | 8 | 713 | T4f 卖臂阈值；T4e 写 max 桶大小 |
| `EQUAL_BUNDLE_WALLET_DUST_BNB` | 0.01 | 715 | `_trackEqualBundleBuy` `bnbAmount < 0.01` 跳过（`>=` 入桶） |
| `BUNDLE_PUMP_MIN_WALLETS` | 5 | 728 | 默认值（运行读 fp） |
| `BUNDLE_PUMP_MIN_TOTAL_BNB` | 0.2 | 729 | `_bundleEvalBlock` `e.total >= 0.2` |
| `BUNDLE_PUMP_BLOCK_KEEP` | 256 | 762 | `_bundleBlocks` 上限（删最小块号） |
| `BUNDLE_PUMP_CLUSTER_TS_KEEP` | 64 | 764 | `_bundleClusterTs` 上限（insert 后 shift 最旧） |
| `MICRO_BUNDLE_MIN_WALLETS` | 6 | 235 | `microBundle*` |
| `MICRO_BUNDLE_MAX_PER_WALLET_MEDIAN_BNB` | 0.08 | 236 | `microBundle*` median `<=` |
| `SMALL_BUNDLE_BLOCK_MIN_WALLETS` | 5 | 245 | `_trackSmallBundle5Block` / T4f 臂 |
| `SMALL_BUNDLE_BLOCK_MAX_PER_WALLET_AVG_BNB` | 0.2 | 246 | 块平均 `< 0.2`（严格） |
| `BUY_AMOUNT_CORE_DUST_BNB` | 0.01 | 252 | `buyAmountCore*` 去尘 `>=` |
| `BUY_AMOUNT_CORE_HALF_MEDIAN_FACTOR` | 0.5 | 253 | 核心带下界 `median * 0.5` |
| `FIRST_BIG_BUY_BLOCK_MIN_BNB_05` | 0.5 | 313 | 05 锚 |
| `FIRST_BIG_BUY_BLOCK_MIN_BNB_08` | 0.8 | 314 | 08 锚 |
| `BUY_BLOCK_WIN_N` | 32 | 327 | `_registerClosedBuyBlock` ring 容量 / Win32 |
| `_LAUNCH_MAX_WALLETS` | 5000 | 945 | `_launchFirstBuys` 新钱包帽（已有钱包不拒） |
| `LAUNCH_FIRST_WAVE_MS` | 2000 | 952 | 首波块 `ts−fbTs <= 2000` |
| `LAUNCH_BUNDLE_WAVE_MIN_WALLETS` | 5 | 956 | 两波捆绑波次块钱包数门 |
| `ENTRY_SMALL_SELL_BUNDLE.MIN_WALLETS/MIN_WALLET_BNB/MAX_WALLET_BNB/MAX_PRIOR_BUY_SHARE` | 10 / 0.015 / 0.15 / 0.2 | entry 文件 17–25 | `_trackEntrySmallSellBundle` / `_curBlockSellBundleDump` exact / T4f reader（不属 T4e 实现） |
| `ENTRY_SMALL_SELL_BUNDLE_LOOSE05.MIN_WALLETS/MAX_MEDIAN_BNB/MIN_NO_PRIOR_BUY_SHARE` | 5 / 0.055 / 0.8 | entry 文件 31–34 | `_curBlockSellBundleDump` loose05 |

> 另有**字面量硬编码**（非命名常量）：`_launchBundleFactors` T151/T169 大户线 `0.19`（两处）；T172 4 位 round `Math.round(e.bnb*1e4)/1e4`；`_bundledAvgTradeFactors` 小单线 `0.001`、合并相对带 `0.02`、桶 `Math.round(bnb*10000)`；`_trackSmallBundle5Block` `0.2` 来自常量但平均式 `total / size`；`_curBlockSellBundleDump` 边界容差 `1e-9`；`_launchBundleFactors` 等额链式相对差 `<1e-5`（分母 `Math.max(prev,1e-12)`）、首波 `2000`（常量）、首时点 `<1000`（硬编码）；`_trackEntrySmallSellBundle` 区间上限 `MAX_WALLET_BNB + 1e-9`、prune `30000/120000/64`；`_firstBigBuySinceFactors` 无硬编码阈值（常量 0.5/0.8）；`_curBlockSellBundleDump` 精确 10 / <20%、loose 5 / 0.055 / 0.8 来自常量但 `hi` 加 `1e-9`。

### 4.3 键组常量 / 子集清单（T4i 接口）

- `_BUNDLE_CLUSTER_FACTOR_KEYS` 12 键（含 T4d 的 `maxBlockBuyCircPct`）；T4e 只产其中 11 键，第 12 键由 T4d helper `max_block_buy_circ_pct` 提供（§1.3）。`_BUNDLE_CLUSTER_ZERO` 全 0（JS 占位常量；Rust 集成层未计算时用）。
- `_BUNDLED_AVG_FACTOR_KEYS` 2 键。
- `_LAUNCH_BUNDLE_FACTOR_KEYS` 15 键；`_LAUNCH_BUNDLE_ZERO` 全 0。
- `_CUR_BLOCK_FACTOR_KEYS` 5 键；`_SELLPOINT_BLOCK_EXTRA_KEYS` 4 键（`peakMcapBnb,prevBlockSellSharePct,prevBlockChgPct,sellStreakBlocks`）。
- `_FIRST_BIG_BUY_FACTOR_KEYS` 12 键（L315–320；输出循环仅 `_need(k)` 时插入 factors）。
- T4e 81 键在 `_SUBSET_FAST_KEY_LIST` 中 **32 键**：`blockGapLe1Pct16, blockGapLe1Pct64, blockLiquidityCv, blockLiquidityMedBnb, bundle2WalletBnbSharePct, bundle2WalletBnbShareWinPct, bundle2WalletBnbShareWin32Pct, bundleBlockDensityPct, entryBundleBuyClusters, entryBundlePairGapSec, firstBlockBuyAmountSharePct, firstBlockBuyShare, firstBlockBuySupplyPct, firstBlockRiseFromLaunchPct, launchBundleClusterSharePct, launchBundleClusterSize, launchBuyBundleDominancePct, launchBuyBundleWaves, launchFirstBlockWallets, launchFirstWaveWallets, launchSellBundleClusterSize, maxBlockBuyBnb, top2BlockBuyBnb, curBlockChgPct, curBlockTotalBnb, curBlockSellSharePct, curBlockSellBundleDump, curBlockBuyBnb, peakMcapBnb, prevBlockSellSharePct, prevBlockChgPct, sellStreakBlocks`；其余 49 键不在 fast list（请求即回落慢路径 `_buildFactorMap(neededKeys)`）。
- T4e 81 键在 `_TRIGGER_CHEAP_KEY_LIST` 中 **21 键**：`blockGapLe1Pct16, blockGapLe1Pct64, bundleBlockDensityPct, bundle2WalletBnbSharePct, maxBlockBuyBnb, top2BlockBuyBnb, entryBundleBuyClusters, entryBundlePairGapSec, firstBlockBuyShare, firstBlockBuySupplyPct, firstBlockRiseFromLaunchPct, firstBlockBuyAmountSharePct, curBlockChgPct, curBlockTotalBnb, curBlockSellSharePct, curBlockSellBundleDump, curBlockBuyBnb, peakMcapBnb, prevBlockSellSharePct, prevBlockChgPct, sellStreakBlocks`。
- `_ORGANIC_SHAPE_DEPENDENCY_KEYS` 含 4 个 T4e 键：`blockGapLe1Pct16, bundle2WalletBnbSharePct, firstBlockBuySupplyPct, launchBundleClusterSharePct`（T4i `secSinceOrganicShape` 依赖强制物化）。
- `_CIRC_DEN_FACTOR_KEYS` 含 `..._BUNDLE_CLUSTER_FACTOR_KEYS`（12 键，含 T4d maxBlockBuyCircPct；影响 `_needAny` 触发 `_circDen` 计算）。

---

## 5. 写点执行顺序

> 顺序以 JS 实际执行序为准；T4a 已在 `process_tick.rs`/`wallet.rs` 预留槽位（T4a §5/§6）。T4e 必须在对应槽位插入，**不得调换与 T4a/T4b/T4c/T4d/T4f 写点的相对次序**。

### 5.1 `processTick` 价格段（`tick`、defer 与否均执行）

按 JS 行号（与 T4a §5 步骤号对应）：

- 步 8 后局部：`isBuy/bnbAmount/priceBnb/tokenAmount/blockNumber` 已算。
- **步 10（L2500）**：`if (bnbAmount > 0) this._noteSameBlockEqBnbPair(state, tick, isBuy, bnbAmount, blockNumber);`
  - 注意：调用在 chainLate 判定（步 25）之前；`bnbAmount <= 0` 不调；`blockNumber===null` 内部直接 return。
- 步 11（L2505–2515）T4b `_blockGapRing`（不属 T4e）。
- 步 12–22 T4a/其他。
- **步 23（L2639）**：`if (isBuy && blockNumber !== null) this._bundleTrackBlock(state, blockNumber, ts);`
- **步 24（L2641–2658）**：
  1. `if (blockNumber !== null && bnbAmount > 0) { _blockLiqMap ||= Map(); set(blockNumber, get||0 + bnbAmount) }`（L2644–2647）
  2. `this._updateCurBlockTick(state, blockNumber, isBuy, bnbAmount, ts);`（L2651；无条件调用，内部处理 null/非有限/迟到回退）
  3. `if (blockNumber !== null) { _blockFirstTsAll: if prev===undefined || ts<prev set; _blockTickCountAll: +1 }`（L2653–2658）
- 步 25 链序迟到判定（T4a；L2666–2678）。
- 步 26 smartInflow（T4d）。
- 步 27–28 离群/可靠价（T4a；`priceOutlier`/`priceReliable`）。
- **步 29（L2698–2699）**：`if (priceReliable) this._updateCurBlockReliable(state, blockNumber, priceBnb, logIdx);`
- 步 30 EPR（T4g）。
- 步 31 钱包段：`!deferWallet` 时直接 `_applyWalletAggregation`（含下方 T4e 钱包写点）；`deferWallet:true` 时全部钱包写点延后到 `applyWalletTick`。
- 步 32–43 其余（T4a/T4b/T4c/T4f/T4i）。

> 价格段 T4e 写点**不依赖 deferWallet**；价格段 emit 时已生效（但钱包段依赖键滞后，§2.5.1）。

### 5.2 `_applyWalletAggregation` 钱包段（L3676–4361；**defer 时经 `applyWalletTick` 执行**）

入参：`walletAddr = tick.sender_address || tick.trader_address || null`；`vars = {isBuy,bnbAmount,tokenAmount,blockNumber,eprDataPlane?,eprRowSeq?,smartBotEligible?,deferred?}`（`applyWalletTick` 传 `deferred:true`；直推无 `deferred`）。T4e 写点按 JS 原序：

1. （L3682–3684）EPR（T4g）
2. **（L3687）** `if (isBuy && bnbAmount > state._maxSingleBuyTickBnb) state._maxSingleBuyTickBnb = bnbAmount;`（**先于 walletAddr 检查**；无 block 门）
3. **（L3691–3693）** `if (walletAddr && bnbAmount > 0) this._trackEntrySmallSellBundle(state, walletAddr, isBuy, bnbAmount, blockNumber, tick);`
4. （L3696–3699）T4f `_firstBlockBuyerBnb`（首块买入钱包，条件见 §1.4 #24）
5. **（L3705–3712）** `if (!isBuy && bnbAmount > 0 && blockNumber !== null && blockNumber !== undefined)` → `_sellBlockMap`（Number(blockNumber) 键；`bnb +=`；`if (walletAddr) wallets.add(String(walletAddr).toLowerCase())`；**即使 walletAddr null 也建条目/加金额**）
6. **（L3718–3724）** `if (isBuy && blockNumber !== null)` → 取 `state._bundleBlocks && get(blockNumber)`；**若缺 throw** 逐字：
   `[FA] 捆绑拉盘簇：钱包段先于价格段登记（token ${tick.token_address} 块 ${blockNumber} 不在块表）——两阶段喂食契约被破坏`；否则 `if (walletAddr) e.wallets.add(walletAddr); e.total += bnbAmount; this._bundleEvalBlock(state, blockNumber, e);`
   （注意：此 throw 在任何 `walletAddr`/`bnbAmount` 门之前，仅要求 `isBuy && blockNumber!==null`，故无块 null 的 buy 不触发 throw）
7. （L3734–3737）T4d dev 自买
8. T4a `_totalTrades++`
9. （L3744–3761）T4d `_slowDevBuyRing` push（见 §6.11）
10. （L3766–3772）T4f `_walletEvents`
11. （L3777–3782）T4f `_bcRing`
12. **（L3786）** `if (isBuy) this._trackEqualBundleBuy(state, {isBuy, bnbAmount, blockNumber, walletAddr});`
13. `if (walletAddr)`：
    - `if (tokenAmount > 0)`（严格 >0）：
      - T4a `_walletNetTokens` 更新；
      - **（L3795）** `this._roundTripNoteTick(state, walletAddr, isBuy, tokenAmount, blockNumber, tick);`（T4e 拥有；pos `_pwRtWave` 写经 T4f `note_post_fill_rt_wave` helper/同式，§6.2）
      - （L3798–3815）T4f `_fbExitAt` 锁存
      - T4a fresh/allHoldTokens；T4d smart 持仓/famous 分组；T4a holderCount/holderCountExDust；T4d bigBuyersHeldDust、firstBigBuyer、gmgn routed buy
14. T4a K 组（`_buyerAddresses/_buyerVolume/_seller...`；T4d gmgn/bigBuyerCohort）
15. T4d `_walletDump`/`_dumpTouch`
16. defer 专属补跑（T4d/T4a/T4f）
17. T4b/T4a：`_activityEvents.push`、`_blkFlow`、`_actBlockTs`、`_walletFirstSeenTs`、`_noteFollowCrowd`、`_pruneActivityEvents(state, tick.timestamp)`（L4090–4128）
18. **T4e/T4a 收尾块（L4133–4360，严格按以下顺序）**：
    a. **（L4133）** `this._launchWindowAdvance(state, tick.timestamp);`（必须最先——触发出窗行不入本行后续 launch 写）
    b. （L4141）`[T4a] state._circTokens += isBuy ? tokenAmount : -tokenAmount;`
    c. `if (isBuy)`（L4142–4325）：
       - （L4144）`if (bnbAmount > 0) state._buyAmountsAll.push(bnbAmount);`（**无 block 门**）
       - `if (blockNumber !== null)`（L4145–4247）：
         - `_blockBuyAgg` 更新（L4146–4156；见 §6.10.3）
         - `_blockBuyBnbAll` 累加（L4160）
         - `_maxBlockBuyTokens/_maxBlockBuyBlk/_maxBuyBlockWallets`（L4172–4177）
         - `_maxBlockBuyBnb/_secondBlockBuyBnb` top1/top2 分支（L4189–4208）
         - `if (walletAddr)`（L4213–4246）：`_blockBuyWalletsAll` + `_multiWalletBlockBuyers`（L4214–4231）→ `_blockBuyWalletBnbAll`（L4236–4242）→ `_trackSmallBundle5Block(state, blockNumber, _bwb, walletAddr, _bwbHas)`（L4245）
       - `if (walletAddr && bnbAmount >= this._fp.earlyUniformDustBnb)`（L4258–4275）：
         - `_evenBuyBuckets`（L4259–4265；**无 block 门**；**写点归 T4d，T4e 不实现，仅只读**——§6.10.8）
         - `if (blockNumber != null) this._buyBlockTrack(state, Number(blockNumber), walletAddr, bnbAmount);`（L4270–4274，T4e 写）
       - `if (walletAddr)`（L4276–4324）：
         - `if (!state._launchWindowClosed)`：`_launchWalletBuys` 累加；`if (blockNumber !== null)` `_launchBlockBuys` 累加（L4279–4295）
         - `_pb = _walletFirstBuyTs.get(walletAddr)`; `if (_pb===undefined || tick.timestamp < _pb)`（L4297–4323）：
           - set `_walletFirstBuyTs = tick.timestamp`
           - push `_bundleEvents` 行 `{ts, blk: blockNumber, li: Number(log_index)|null, w: walletAddr, bnb: bnbAmount, trader: tick.trader_address || null}`（L4300–4307）
           - `if (!state._launchWindowClosed && (size < 5000 || has(walletAddr))) state._launchFirstBuys.set(walletAddr, {ts, blk: blockNumber, li, w: walletAddr, bnb: bnbAmount, trader: tick.trader_address || null})`（L4311–4322）
    d. （L4331）`if (!state._launchWindowClosed && isBuy) state._launchBuyBnb += bnbAmount;`（**在 `if(isBuy)` 外、无 walletAddr 门**）
    e. （L4338–4349）`if (!state._launchWindowClosed && !isBuy && walletAddr)`：`_launchWalletSells += bnbAmount`；`if (blockNumber !== null)` `_launchBlockSellWallets[blockNumber].add(walletAddr)`
    f. （L4354–4359）`if (!state._launchWindowClosed && blockNumber !== null)`：`_launchBlkFirstTs[blockNumber] = min(existing, tick.timestamp)`（**所有 tick，buy/sell/任意 wallet**）
    g. **（L4360）** `this._pruneBundleEvents(state, tick.timestamp);`（T4a 函数本体；见 §6.12）
19. holderTrend/history（T4c；L4066–4074 在步 17 后/步 18 前？实际 JS L4066–4074 在步 16 之后、`_activityEvents`（L4090）之前；T4a 步骤 19 排在最后为文字顺序；**实际 JS：holderTrend 写点 L4066–4074 在 activity 写点 L4090 之前**。T4e 收尾步 18 的写点均在 L4133 之后，不受影响；T4a/T4c 需按 JS 次序，见 T4c spec）。

> **重要条件复核**：`_trackEntrySmallSellBundle` 的 `walletAddr && bnbAmount > 0` 门是外层（步 3）；`_sellBlockMap` 无 walletAddr 门；`_bundleBlocks` 无 walletAddr/bnb 门（`isBuy && blockNumber!==null`）；`_buyAmountsAll` 无 block 门；`_evenBuyBuckets` 无 block 门（有 walletAddr+dust 门）；`_buyBlockTrack` 有 walletAddr+dust+block 门；`_maxBlockBuy*`/`_blockBuyAgg`/`_blockBuyBnbAll`/`_blockBuyWalletsAll`/`_blockBuyWalletBnbAll`/`_trackSmallBundle5Block` 有 block 门（wallet 门只在钱包集合/每钱包表/小单块门内）；`_trackEqualBundleBuy` 有 block truthy+wallet+dust 门且在步 12（更早）；`_roundTripNoteTick` 在 `walletAddr && tokenAmount>0` 内；`_updateCurBlockTick` 在价格段。

### 5.3 `applyWalletTick` 与两段契约

- JS L4372–4446：先校验 token/timestamp（缺失返回 null）→ 查 state（缺失 throw 逐字）→ `stats.walletDeferredApplied++` → `smartBotEligible = tick.price_accepted===true && bnbAmount>=fp.minPriceUpdateBnb` → 市场钱包补计（T4g）→ EPR pending 出队（T4g）→ **`_applyWalletAggregation(state, tick, {isBuy,bnbAmount,tokenAmount,blockNumber,smartBotEligible,deferred:true,eprDataPlane,eprRowSeq})`（含 T4e 全部钱包写点）** → `_noteSlamEvent`（T4f）→ `if (emitFactors!==false) factors=_buildFactorMap(state, tick.timestamp)`（emit factorsUpdated；T4a §2.2 事件；**T4e fixture 事件 `tick` 固定 8 字段** `token_address/trade_type/price_bnb/price_usd/block_number/timestamp/tx_hash/log_index`，§9.1）→ 返回 factors。
- T4e 写点全部经 `_applyWalletAggregation` 唯一汇合点；`deferred:true` 仅用于 T4d wash 补跑等，T4e 写点**不按 deferred 门重复/跳过**（每行恰一次：直推在 processTick 内、defer 在 applyWalletTick 内）。
- 无 state **throw**；bundle 块表缺失 **throw**（§5.2 步 6）。`emitFactors:false` 不构建不 emit 但仍写状态。

### 5.4 T4f API 对 T4e 状态的联动（跨切片契约，T4e fixture 用 patchTokenState 或真实 API）

- `setBuyState(token, positionKey, buyState)`（L4837–4929）：
  - 构造 pos：`_pwRtWaveGroups: new Map()`、`_pwRtWaveMax: 0`（L4918–4919）；`_fbExitWatch` 快照自 `_firstBlockBuyerBnb`（b>=0.1 && 净持仓>0）；`entryMaxEqualBundleWallets: state._maxEqualBundleWallets || 0` 记录后 L4923 **清零 `_maxEqualBundleWallets=0`**；
  - L4925 `if (state._bundleCountingSince == null) state._bundleCountingSince = pos.buyTime || Date.now();`（仅当 null 时写一次；`revertEntryAnchors` 清 null 后再买才重锚；Date.now 缺省需调用方注入）。
- `clearBuyState`（L4934–4946）：删除 pos；全清时 `_bcArm=null`、`_entryPremise=null`；**不**重置 `_bundleCountingSince`/`_entryBundleBuyClusters`/`_maxEqualBundleWallets`（下一仓再买沿用旧锚，除非 revertEntryAnchors）。
- `revertEntryAnchors(token)`（L4741–4752，T4f API，前提离场回撤回合成功时调用）：置 `_bundleCountingSince=null`、`_entryBundleBuyClusters=0`、`_entryBundlePairMinGapSec=null`、`_bundleClusterTs=null`，并清 T4f 其他锚；已计簇的块 `counted=true` 不动（§1.4 #15 / §6.4）。
- `getPostFillWashStats`（T4f）读 `pos._pwPairCountAtFill` 与 `state._sbEqBnbPairCount`；`getPostFillRtWaveStats` 读 `pos._pwRtWaveGroups/_pwRtWaveMax` 与 `buyTime`（T4e 写点 §6.2）。
- `getFirstBlockBuyerExit` 读 `pos._fbExitAt/_fbExitWallet`（T4e 不写; T4f 在 `_applyWalletAggregation` 步 13 内读取 `_rtWallet*`，不属 T4e 81 键）。

---

## 6. 写点算法逐条（精确到分支）

> 以下所有函数均**严格按 JS 语句序/条件**实现；`±0`/NaN/Order 说明见 §2.3；`now`/`ts` 为入参；禁止系统钟。

### 6.1 `_noteSameBlockEqBnbPair(state, tick, isBuy, bnbAmount, blockNumber)`（L3498–3534）

1. `if (blockNumber === null || blockNumber === undefined) return;`
2. `if (!(bnbAmount > 0)) return;`（0/负/NaN → 不计；`>0` 严格）
3. `const bn = Number(blockNumber); if (!Number.isFinite(bn)) return;`
4. `rawLi = tick && tick.log_index != null ? Number(tick.log_index) : null;`
   `li = rawLi !== null && Number.isFinite(rawLi) ? rawLi : (1e12 + (state._sbEqBnbArrivalSeq = (state._sbEqBnbArrivalSeq || 0) + 1));`
   - 合成 li 仅 log_index 缺失/非有限时；`_sbEqBnbArrivalSeq` 初值 0，先 `||0` 再 +1（首次得 1 → li=1000000000001）。
5. `arr = state._sbEqBnbBlockSells.get(bn)`；若无：`arr=[]; set(bn,arr)`；**仅新建键时**若 `state._sbEqBnbBlockSells.size > 16`：`minKeep = bn - 16; for (const k of keys) if (k < minKeep) delete(k);`
   - 实测：块 0..20 每块新键 → 最终 keys `4..20`（**17 个块**，因新建第 17 个时 size=17>16 且删 `k<bn-16` 保留 bn-16..bn）；块 0..15 后新增块 100 → size 17 删 `k<84` → 仅 `[100]`。不按条数严格 16；稀疏跳块会一次删光旧块。
6. `if (isBuy)`：
   - `best=null`；遍历 `arr`：跳过 `s.used`；跳过 `!(s.li < li)`（同 li / 卖在买后不配）；跳过 `Math.abs(Math.log(bnbAmount / s.bnb)) > SB_EQ_BNB_PAIR_BAND_LN`（1e-6；注意 `>` 严格：`<=1e-6` 命中；NaN 时 JS 比较 false 会视为通过——正常有限正数不会 NaN；Rust 须用同式且不额外拒绝）；`if (best===null || s.li < best.li) best=s`（取**最小 li** 的未用卖单）。
   - `if (best) { best.used=true; state._sbEqBnbPairCount = (state._sbEqBnbPairCount||0)+1; }`；`return;`（买单本身不入 `arr`，也无 sellCount 变化）
7. `else`：`state._sbEqBnbSellCount = (state._sbEqBnbSellCount||0)+1; arr.push({li, bnb: bnbAmount, used:false});`
- **顺序依赖**：同块内买先到达（到达序先在、li 较大）后到 li 更小卖单时，卖单只是 push，不会回头给已有买单配对 → 同额不配（§8.8 实测：先 buy li2 后 sell li1 → pair 0；正常 sell li1 后 buy li2 → pair 1）。同块 `chainLate` 旧行价格段仍调用本函数（L2500 在 chainLate 判定前），只要到达序在买之前（或 li 条件）即可配。
- 读点：`sbEqBnbPairCount = state._sbEqBnbPairCount || 0`；`sbEqBnbPairSellSharePct = _sbEqBnbSellCount > 0 ? parseFloat((100*_sbEqBnbPairCount/_sbEqBnbSellCount).toFixed(2)) : null`。

### 6.2 `_roundTripNoteTick(state, walletAddr, isBuy, tokenAmount, blockNumber, tick)`（L3542–3641）

纯函数 helper：
- `rtApproxEq(a,b) = a > 0 && b > 0 && Math.abs(a-b) <= Math.max(a,b) * 1e-9`（L157–159）
- `rtAmountKey(tokenAmount) = tokenAmount.toPrecision(10)`（L160–162；用 `richer_core::jsnum::to_precision`）
- `_rtBookRefreshMin(bk)`（L270–279）：遍历 `bk.buyMin`（Map 插入序）找 min1/w1（严格 `<`）、min2（`else if (ord < min2)`）；写回 `bk.min1, bk.min2, bk.w1`（注意 min2 可为 Infinity，w1 可为 null）。
- `rtBookContribution(bk)`（L285–303）：
  - 若 `!bk || buyMin.size===0 || sells.length===0` → `{same:0,cross:0,exact:0}`。
  - 重算 `min1,w1,min2`（同 `_rtBookRefreshMin` 扫描）；遍历 `bk.sells`（Vec 顺序）：
    - `ownOrd = bk.buyMin.get(sl.w)`；`own = ownOrd !== undefined && ownOrd < sl.ord`
    - `otherOrd = w1 !== sl.w ? min1 : min2`；`oth = otherOrd < sl.ord`（`otherOrd` Infinity 时 false）
    - `if (own) same++; if (oth) cross++; if (own || oth) exact++;`
  - 返回 `{same,cross,exact}`。

主函数：
1. **① 钱包级**：
   - `prevB = _rtWalletBuyTok.get(w) || 0`；`prevS = _rtWalletSellTok.get(w) || 0`；`wasExact = rtApproxEq(prevB, prevS)`；
   - `nb = isBuy ? prevB + tokenAmount : prevB`；`ns = isBuy ? prevS : prevS + tokenAmount`；
   - set 两 Map；`isExact = rtApproxEq(nb, ns)`；`if (wasExact !== isExact) state._rtWalletExactCount += isExact ? 1 : -1;`
   - 望远镜性质：每个钱包初始 (0,0) 非 exact，终值若 exact 则计数净 +1，否则 0；故 `_rtWalletExactCount` 终值=当前累计买卖近似相等的钱包数（浮点累计序可影响边界；telemetry）。
2. **② tick 级**：
   - `key = rtAmountKey(tokenAmount)`；`bk = _rtAmtBook.get(key)`；无则 `{buyMin:new Map(), sells:[], c:{same:0,cross:0,exact:0}, min1:Infinity, min2:Infinity, w1:null, maxSellOrd:-Infinity}`。
   - `ord = (blockNumber !== null && blockNumber !== undefined) ? Number(blockNumber)*1e7 + (tick.log_index != null ? Number(tick.log_index) : 0) : (state._rtArrivalSeq = (state._rtArrivalSeq || 0) + 1)`；注意 **blockNumber=0 合法走 `0*1e7+li`**；无 block 时到达序从 1 起。
   - `if (isBuy)`：
     - `prevOrd = bk.buyMin.get(w)`；仅当 `prevOrd === undefined || ord < prevOrd` 才处理（否则无操作）：
       - `sellsMayChange = bk.sells.length > 0 && ord <= bk.maxSellOrd`
       - `bk.buyMin.set(w, ord)`
       - 若 `sellsMayChange`：`c = rtBookContribution(bk)`；`if (c.exact !== bk.c.exact) _rtExactSellCount += c.exact - bk.c.exact; if (c.cross !== bk.c.cross) _rtCrossExactSellCount += c.cross - bk.c.cross; bk.c = c; _rtBookRefreshMin(bk);`
       - 否则若 `prevOrd === undefined`（新钱包，增量维护）：`if (ord < bk.min1) { bk.min2=bk.min1; bk.min1=ord; bk.w1=w; } else if (ord < bk.min2) bk.min2=ord;`
       - 否则（已有钱包更早 ord 覆盖，罕见乱序）：`_rtBookRefreshMin(bk)`
     - 注意：买单无 `_rtTotalSells` / `_rtExactSellCount` 直接变化；也无 pos 波次写。
   - `else`（卖单）：
     - `bk.sells.push({w, ord}); state._rtTotalSells++; if (ord > bk.maxSellOrd) bk.maxSellOrd = ord;`
     - `same=0,cross=0,exact=0`；若 `bk.buyMin.size > 0`：`ownOrd = bk.buyMin.get(w); own = ownOrd !== undefined && ownOrd < ord; otherOrd = bk.w1 !== w ? bk.min1 : bk.min2; oth = otherOrd < ord; if(own) same++; if(oth) cross++; if(own||oth) exact++;`
     - `bk.c.same += same; bk.c.cross += cross; bk.c.exact += exact; if (cross) _rtCrossExactSellCount += cross; if (exact) _rtExactSellCount += exact;`
     - **post-fill rt wave（L3621–3639；T4e 拥有 `_roundTripNoteTick`，pos 字段/T4f helper）**：
       **必须调用 T4f 导出 helper `note_post_fill_rt_wave(state, tick, walletAddr, ownOrd, ord)`，或在 `same > 0` 同位置逐字同式**（语义等价、单字段源、不得双份字段/语义/类型；字段定义以 T4f §3.3 为准：时间 `TimeMs=f64`，计数 `_pwRtWaveGroups: IndexMap<String,i64>` / `_pwRtWaveMax: i64`）。JS 参考：
       ```js
       if (same > 0 && state._positions && state._positions.size > 0) {
         const ownOrdWave = bk.buyMin.get(walletAddr);
         if (ownOrdWave !== undefined && ownOrdWave >= 1e7 && ord >= 1e7) {
           const _evTs = (tick && typeof tick.vt === 'number' && Number.isFinite(tick.vt)) ? tick.vt
             : (tick && typeof tick.timestamp === 'number' && Number.isFinite(tick.timestamp) ? tick.timestamp : null);
           if (_evTs !== null) {
             const wk = `${Math.floor(ownOrdWave / 1e7)}|${Math.floor(ord / 1e7)}`;
             for (const _pos of state._positions.values()) {
               if (!_pos._pwRtWaveGroups || _pos.buyTime == null) continue;
               const _elapsed = _evTs - _pos.buyTime;
               if (!(_elapsed >= 0 && _elapsed <= 10000)) continue;
               const wc = (_pos._pwRtWaveGroups.get(wk) || 0) + 1;
               _pos._pwRtWaveGroups.set(wk, wc);
               if (wc > (_pos._pwRtWaveMax || 0)) _pos._pwRtWaveMax = wc;
             }
           }
         }
       }
       ```
       注意 `wk` 用 buy 块与 sell 块（ord/1e7 取整）字符串；`ownOrdWave>=1e7 && ord>=1e7` 排除无块号到达序；`_evTs` 优先 `vt`（亚秒，`TimeMs`）、否则 `timestamp`（`TimeMs`）；`elapsed` 区间 `[0,10000]` 闭区间；写所有 `_positions.values()`（多仓均计）；若卖单先于同额买到达（乱序 defer），此刻 `same=0` 不写，后续买触发全量重算只修 `c/counters`，**不补写 pos 波次**（§1.4 #8/§8.13）。
- **乱序收敛性**：`_rtExactSellCount/_rtCrossExactSellCount/bk.c` 经 `sellsMayChange` 全量重算收敛到最终 `rtBookContribution`（实测乱序 exact 仍 100%；tie ord 时 `min1/w1` 依 Map 插入序，极端同 ord 可能差）；`_rtWalletExactCount` 收敛；`_rtTotalSells` 计数收敛；`pos._pwRtWave*` 不收敛。
- 读点见 §7.8 #48–50。

### 6.3 `_buyBlockTrack` 家族（L3283–3391, 3331–3357）

- `_buyBlockContrib(e)` = `{n:1, bnb:e.bnb, bundle: e.wallets.size>=3 || e.large, two: e.wallets.size>=2}`。
- `_buyBlockApply(state, after, before)`：
  - `_buyBlockCount += after.n - (before ? before.n : 0)`（after.n=1；首次计入+1，差分0）
  - `_bundleBlockCount += (after.bundle?1:0) - (before && before.bundle?1:0)`
  - `_totalBuyBlockBnb += after.bnb - (before?before.bnb:0)`
  - `_bundle2WalletBnb += (after.two?after.bnb:0) - (before && before.two?before.bnb:0)`
- `_registerClosedBuyBlock(state, bn)`：
  - `b=Number(bn); if (!Number.isFinite(b)) return;`；`ring = state._buyBlockWinRing ||= []`；
  - `if (ring.includes(b)) return;`
  - `if (ring.length >= 32 && b <= ring[0]) return;`
  - `ring.push(b); ring.sort((a,c)=>a-c); while (ring.length > 32) ring.shift();`
- `_buyBlockJudge(state, bn)`：`e=get(bn); if (!e || e.judged) return; e.judged=true; c=contrib(e); e.bundle=c.bundle; e.two=c.two; apply(c,null); register(bn);`
- `_buyBlockTrack(state, bn, walletAddr, bnbAmount)`：
  - 若 `!state._buyBlocks`：`_buyBlocks=new Map(); _buyMaxBlock=null; _buyBlockWinRing=[];`
  - `if (_buyMaxBlock===null || bn > _buyMaxBlock) { prev=_buyMaxBlock; _buyMaxBlock=bn; if (prev!==null) _buyBlockJudge(state, prev); }`
  - `e = _buyBlocks.get(bn)`；无则 `{bnb:0, wallets:new Set(), large:false, judged:false, bundle:false, two:false}` set；
  - `before = e.judged ? contrib(e) : null`（在更新前）
  - `e.bnb += bnbAmount; e.wallets.add(walletAddr); if (bnbAmount >= 0.3) e.large = true;`
  - `if (bn < state._buyMaxBlock)`：
    - 若 `!e.judged`：`e.judged=true; c=contrib(e); e.bundle=c.bundle; e.two=c.two; apply(c,null); register(bn);`
    - 否则：`after=contrib(e); apply(after,before); e.bundle=after.bundle; e.two=after.two;`
  - 注意：调用点要求 `walletAddr` 真值、`blockNumber != null`、`bnbAmount >= fp.earlyUniformDustBnb`（默认 0.01；严格 >=，0.01 入）；块号 `Number(blockNumber)`（typed i64）。`large` 按每笔买 `>=0.3`（不是块合计，§1.4 #11）。
- 读点 `_buyBlockWinSharePct(state, windowN=16)`：
  - `ring=_buyBlockWinRing`；`if (!ring || !ring.length || !_buyBlocks) return null;`
  - `use = ring.length > windowN ? ring.slice(ring.length-windowN) : ring;`
  - `tot=0,two=0`；for bn of use：`e=_buyBlocks.get(bn); if (!e) continue; tot+=e.bnb; if (e.wallets.size>=2) two+=e.bnb;`
  - `return tot > 0 ? parseFloat((100*two/tot).toFixed(2)) : null;`
  - `bundle2WalletBnbShareWinPct` → windowN=16（默认）；`Win32Pct` → 32。
- 读点 `bundleBlockDensityPct`：`_buyBlockCount >= 4 ? parseFloat((100*_bundleBlockCount/_buyBlockCount).toFixed(2)) : null`（注意阈值 4，§1.4 #11）；`bundle2WalletBnbSharePct`：`_totalBuyBlockBnb > 0 ? parseFloat((100*_bundle2WalletBnb/_totalBuyBlockBnb).toFixed(2)) : null`。
- 乱序：`_buyBlockTrack` 按块号闭合、差分修正；`_test_mm_pure_pair_arm` B8/B11（5040 排列）锁定；差量浮点尾差允许 compare 容差；`_buyBlockWinRing` 终态=最大 32 个闭合块号（升序）。

### 6.4 `_bundleTrackBlock` / `_bundleEvalBlock`（L3402–3447）

- `_bundleTrackBlock(state, bn, ts)`（价格段，`isBuy && blockNumber!==null` 调用）：
  1. `if (!state._bundleBlocks) state._bundleBlocks = new Map();`
  2. `if (!has(bn)) set(bn, {firstTs: ts, wallets: new Set(), total: 0, counted: false});`
     - **`firstTs` = 该块首个到达买 tick 的 ts（非 min）**（§1.4 #7）。
  3. `if (_bundleMaxBuyBlock == null || bn > _bundleMaxBuyBlock)`：`prevMax=_bundleMaxBuyBlock; _bundleMaxBuyBlock=bn; if (prevMax !== null) { pe=get(prevMax); if (pe) _bundleEvalBlock(state, prevMax, pe); }`
  4. 若 `_bundleBlocks.size > 256`：`excess=size-256;` 循环 excess 次：扫 keys 找最小 k（`k<minK`，键 i64），delete(minK)；若空则停。
- 钱包段（§5.2 步 6）：`e = get(blockNumber); if (!e) throw ...（逐字见 §5.2）`；`if (walletAddr) e.wallets.add(walletAddr); e.total += bnbAmount; _bundleEvalBlock(state, blockNumber, e);`
  - 注意：`blockNumber` 为 `vars.blockNumber`（Number 或 null；typed i64）；`e.total` 累加所有 buy（含 0/负金额），`wallets` raw；缺块表 throw 不受 bnbAmount/walletAddr 门限制（只要求 isBuy && blockNumber!==null）。
- `_bundleEvalBlock(state, bn, e)`：
  1. `if (!e || e.counted) return;`
  2. `if (_bundleMaxBuyBlock == null || bn >= _bundleMaxBuyBlock) return;`（未闭合；最大买入块本身开着不计）
  3. `if (_bundleCountingSince == null || e.firstTs < _bundleCountingSince) return;`（无入场锚=不计任何簇；首买前的块不计；`firstTs < since` strict；相等（同刻）计）
  4. `if (e.wallets.size < this._fp.bundlePumpMinWallets || e.total < BUNDLE_PUMP_MIN_TOTAL_BNB) return;`（`<` 门；钱包数/合计恰等过线；minWallets 运行期 fp，total 固定0.2）
  5. `e.counted = true; _entryBundleBuyClusters = (_entryBundleBuyClusters || 0) + 1;`
  6. `if (!_bundleClusterTs) _bundleClusterTs = []; arr=_bundleClusterTs;`
     - `let i=arr.length; while (i>0 && arr[i-1] > e.firstTs) i--; arr.splice(i,0,e.firstTs);`（升序插入；相等插在已有相等之后）
     - `for (const j of [i-1, i+1]) { if (j<0 || j>=arr.length) continue; gapSec = Math.abs(arr[j] - e.firstTs)/1000; if (_entryBundlePairMinGapSec == null || gapSec < _entryBundlePairMinGapSec) _entryBundlePairMinGapSec = gapSec; }`
     - `if (arr.length > 64) arr.shift();`（insert 后裁到 64，丢最旧 firstTs 最小者）
- 乱序收敛性：两段式块表使簇判定**订单无关**（已闭合块晚到钱包段再 `_bundleEvalBlock` 补计；`counted` 幂等；`_bundleClusterTs` 有序插入；最小间距=两两最小，通常不被插入序影响）。例外：(a) `_bundleBlocks` 256 裁剪后迟到钱包段对已删块 → 钱包段 throw（§5.2）或该块不会成为簇；(b) 簇数 >64 时 `arr.shift()` 丢最小 firstTs 后，若再有更早 firstTs 簇到达（乱序），原已丢元素与新的组合间距可能未被发现 → `_entryBundlePairMinGapSec` 依赖到达序（>64 簇极端，fixture 明确记录）；(c) `firstTs` 为价格段到达首 tick ts，若价格段自身乱序，`firstTs` 不是 min。
- 读点：`entryBundleBuyClusters = state._entryBundleBuyClusters || 0`；`entryBundlePairGapSec = state._entryBundlePairMinGapSec == null ? null : parseFloat(state._entryBundlePairMinGapSec.toFixed(2))`。
- `_test_t280g_bundle_pump_exit` D2/D3/D4/D5/D6/D7/D8 与 E 节锁定：价格段仅登记 `firstTs`/wallets 空 → 簇 0/间距 null；钱包段跨块乱序/晚到 5 钱包补计；缺块表 throw；>256 块裁剪；fp `bundlePumpMinWallets` 覆盖。

### 6.5 `_trackEqualBundleBuy` / `_settleEqualBundleBlock`（L6580–6602）

- `_trackEqualBundleBuy(state, {isBuy,bnbAmount=0,blockNumber,walletAddr})`：
  1. `if (!isBuy || !blockNumber || !walletAddr) return;`（blockNumber 0/null/NaN falsy → 跳过；§1.4 #9）
  2. `if (bnbAmount < EQUAL_BUNDLE_WALLET_DUST_BNB) return;`（<0.01 跳过；恰 0.01 入；负值跳过）
  3. `w = String(walletAddr).toLowerCase(); if (AGGREGATOR_ROUTER_ADDRS.has(w)) return;`（9 址聚合路由跳过）
  4. `pb = state._pendingBundleBlock; if (!pb || pb.block !== blockNumber) { if (pb) _settleEqualBundleBlock(state, pb); pb = {block: blockNumber, buckets: new Map()}; state._pendingBundleBlock = pb; }`
  5. `key = bnbAmount.toFixed(4); let s = pb.buckets.get(key); if (!s) { s = new Set(); pb.buckets.set(key, s); } s.add(w);`
- `_settleEqualBundleBlock(state, pb)`：
  - `mx=0; for (s of pb.buckets.values()) if (s.size > mx) mx = s.size; if (mx > (state._maxEqualBundleWallets || 0)) state._maxEqualBundleWallets = mx;`
- 语义：`_maxEqualBundleWallets` = 已结算块中「最大等额桶钱包数」的单调 max（T4f 卖臂阈值 8 在 T4f）；**最后一块永不结算**（无 flush）；跨块交错钱包段会切碎桶（§1.4 #6）；`setBuyState` 清零。
- 实测：8 钱包同块 500 各 0.02 → `pending.block=500, max=0`；再来块 501 买 0.05 → max=8, pending.block=501；块号 0 8 钱包 → max=0,pending=null；defer 链序 → 8，倒序/交错 → 1。

### 6.6 `_trackSmallBundle5Block(state, blockNumber, walletBnbMap, walletAddr, wasInBlock)`（L3649–3674）

- `if (!state._smallBundle5BlockQualified) state._smallBundle5BlockQualified = new Set(); if (!state._smallBundle5WalletBlockCount) state._smallBundle5WalletBlockCount = new Map();`
- `qualified = ...; counts = ...; wasQ = qualified.has(blockNumber);`
- `total=0; for (v of walletBnbMap.values()) total += v;`（`_blockBuyWalletBnbAll[blockNumber]`，钱包 raw 键）
- `nowQ = walletBnbMap.size >= 5 && (total / walletBnbMap.size) < 0.2;`（**平均严格 `<` 0.2**；`>=5`）
- `inc(w) = counts.set(w, (counts.get(w)||0)+1)`；`dec(w) = n = (counts.get(w)||0)-1; if (n>0) counts.set(w,n) else counts.delete(w);`
- 分支：
  - `wasQ && !nowQ`：for w of `walletBnbMap.keys()` dec(w)；`qualified.delete(blockNumber)`
  - `!wasQ && nowQ`：for w of keys inc(w)；`qualified.add(blockNumber)`
  - `wasQ && nowQ && !wasInBlock`：`inc(walletAddr)`
- 调用点：仅 `isBuy && blockNumber!==null && walletAddr` 下、`_blockBuyWalletBnbAll` 更新后调用；`wasInBlock = _bwb.has(walletAddr)`（更新前）；无尘门/无金额门（bnb 0/负也入；新钱包 0 可增大 size 使平均下降/合格）。终态计数=「参与任一当前合格块的钱包→合格块数」，任意到达序收敛（浮点和边界除外）；`smallBundle5WalletBuyerSharePct = _buyerAddresses.size>0 ? parseFloat((100*(counts?counts.size:0)/_buyerAddresses.size).toFixed(2)) : null`。

### 6.7 `_trackEntrySmallSellBundle`（L8808–8861，T4e 交付）与 entrySmallSell 事件

> T4e 交付面 = 6.7.1 写点 + 状态字段 + 6.7.2 `curBlockSellBundleDump`（81 键之一）；**6.7.3 reader `_entrySmallSellBundleFactors` 与两键仅 T4f 实现（T4f §5.9），不属 T4e 交付/验收**。

#### 6.7.1 写点（`_applyWalletAggregation` 步 3；外层门 `walletAddr && bnbAmount > 0`）
1. `w = String(walletAddr || '').toLowerCase(); if (!w) return;`
2. `bnRaw = blockNumber != null ? Number(blockNumber) : NaN; if (!Number.isFinite(bnRaw)) return; const bn = bnRaw;`（block 缺失/非有限 → **买/卖都不记**）
3. `if (isBuy)`：`if (!state._walletFirstBuyBlock) = new Map(); prev=get(w); if (prev===undefined || bn < prev) set(w,bn); return;`
   - 记录的是首次买入的最小块号（lowercase 钱包；与卖无关；全史不裁；不要求 tokenAmount）。
4. 卖：
   - `ts = tick && Number.isFinite(tick.timestamp) ? tick.timestamp : null; if (ts === null) return;`
   - `if (!state._entrySmallSellBlocks) = new Map(); e=get(bn); if (!e) { e = {bn, ts, perW:new Map(), qualCount:0}; set(bn,e); }`
   - `if (ts < e.ts) e.ts = ts;`（min，乱序收敛）
   - `prev = e.perW.get(w) || 0; next = prev + bnbAmount; e.perW.set(w,next);`
   - `lo = 0.015; hi = 0.15 + 1e-9; wasIn = prev >= lo && prev <= hi; nowIn = next >= lo && next <= hi;`
   - `if (!wasIn && nowIn) { e.qualCount++; if (e.qualCount >= 10) { if (!state._entrySmallSellBundleCandidateBlocks) = new Set(); add(bn); } }`
     `else if (wasIn && !nowIn) { e.qualCount = Math.max(0, e.qualCount-1); if (e.qualCount < 10 && state._entrySmallSellBundleCandidateBlocks) delete(bn); }`
   - 修剪（**仅在卖行且通过上述 ts 门后**）：`if (!state._entrySmallSellBundlePruneAt || ts - state._entrySmallSellBundlePruneAt >= 30000) { state._entrySmallSellBundlePruneAt = ts; if (state._entrySmallSellBlocks.size > 64) { cutoff = ts - 120000; for ([b,ent] of blocks) if (ent.ts < cutoff) { blocks.delete(b); if (candidate) candidate.delete(b); } } }`
     - 注：`pruneAt` 初值 0 → 首个卖行 `!0` 触发一次并设 `pruneAt=ts`；之后 `ts-pruneAt>=30000` 才再触发；若乱序旧 ts 早于 pruneAt，`ts-pruneAt` 负不触发；`ent.ts` 是 min，晚到旧卖使 `ent.ts` 更小可被后续剪；只 size>64 才扫。
- 状态形状：`_entrySmallSellBlocks: Map<bn,{bn,ts,perW:Map<lowercase,sum>,qualCount}>`；`_entrySmallSellBundleCandidateBlocks: Set<bn>`；`_entrySmallSellBundlePruneAt: number`；`_walletFirstBuyBlock: Map<lowercase,min bn>`。

#### 6.7.2 `_curBlockSellBundleDump(state)`（L8976–9013；T4e 键 #71）
- `cur = state._blkCur; if (!cur) return null;`
- `e = state._entrySmallSellBlocks ? state._entrySmallSellBlocks.get(cur.bn) : null; if (!e || !e.perW || e.perW.size === 0) return 0;`
- `bn = cur.bn; fbMap = state._walletFirstBuyBlock || null; exact = ENTRY_SMALL_SELL_BUNDLE; loose = ENTRY_SMALL_SELL_BUNDLE_LOOSE05; lo = 0.015; hi = 0.15 + 1e-9;`
- 遍历 `[w,v] of e.perW`：`vals.push(v); fb = fbMap ? fbMap.get(w) : undefined; noPrior = fb === undefined || fb > bn; if (noPrior) noPriorAll++; if (v >= lo && v <= hi) { q++; if (noPrior) qNoPrior++; }`
  - 前买=首次买入块号 `<= bn`（同块首买算前买，保守）；`fb > bn` 或从未买=无前买。
- **(A) exact（T443）**：`if (q >= 10 && (q - qNoPrior) / q <= 0.2 + 1e-9) return 1;`（前买占比 ≤20%+1e-9；q=band 内卖方数）
- **(B) loose05**：`n = e.perW.size; if (n >= 5 && noPriorAll / n >= 0.8 - 1e-9 && cur.sellBnb > cur.buyBnb) { vals.sort((a,b)=>a-b); med = n%2===1 ? vals[(n-1)/2] : (vals[n/2-1]+vals[n/2])/2; if (med <= 0.055) return 1; }`
  - `noPriorAll/n` 用**全部卖方**（不限 band）；median 用**全部卖方**单块累计卖额；`cur.sellBnb > cur.buyBnb` 严格；median `<= 0.055`。
- 否则 `return 0`。恒返回 number 1/0 或 null（不是 bool）。注意：`e` 空/缺→0；`_blkCur` 存在但当前块无 entry→0；`_blkCur` 缺→null；`qualCount` 未达 10 仍可能 loose 返回 1（§8.10 ES3：5 钱包有 `perW` 无 candidate → dump=1）。

#### 6.7.3 `_entrySmallSellBundleFactors(state, pos, now)`（L9025–9056；**T4f 独占实现；跨切片参考公式，不属 T4e 交付面**）

> 本节仅供 T4e/T4f 集成核对，**不得**在 T4e 模块或 fixture 中实现/验收；T4f §5.9 为权威规格，时间 `now/anchor` 为 `TimeMs`。T4e 只保证 §6.7.1 写出的 `_entrySmallSellBlocks/_entrySmallSellBundleCandidateBlocks/_walletFirstBuyBlock` 形状与 §6.7.2 `curBlockSellBundleDump`。
- `anchor = pos.buySignalAt ?? pos.buyTime; empty={secSinceEntrySmallSellBundle:null, entrySmallSellBundleWallets:0}; if (!Number.isFinite(anchor) || !Number.isFinite(now)) return empty;`
- `cset = state._entrySmallSellBundleCandidateBlocks; if (!cset || cset.size===0 || !state._entrySmallSellBlocks) return empty;`
- `lo=0.015; hi=0.15+1e-9; latestTs=null; maxW=0;`
- for bn of cset（Set 插入序）：`e=blocks.get(bn); if (!e || e.qualCount < 10) continue; if (!Number.isFinite(e.ts) || e.ts < anchor || e.ts > now) continue;`
  - 重算 `q/noPrior`（同 dump exact 口径：v∈[lo,hi]，fb undefined 或 >bn 计 noPrior）；`if (q < 10) continue; priorShare=(q-noPrior)/q; if (priorShare > 0.2 + 1e-9) continue; if (latestTs===null || e.ts>latestTs) latestTs=e.ts; if (q>maxW) maxW=q;`
- 返回 `{secSinceEntrySmallSellBundle: latestTs!==null ? parseFloat(Math.max(0,(now-latestTs)/1000).toFixed(2)) : null, entrySmallSellBundleWallets: maxW}`（无事件 maxW=0）。
- 事件成立窗口 `[anchor, now]` 闭区间；无前买占比仍 `<=20%+1e-9`（等价 noPrior>=80%-1e-9）；候选集只来自 `_trackEntrySmallSellBundle` qualCount≥10 块；`e.ts` 为块内最小卖 ts；`now` 为 build as-of；清仓 `clearBuyState` 无 pos → T4f 返回 null/0。

### 6.8 `_updateCurBlockTick` / `_updateCurBlockReliable`（L8872–8925）

#### `_updateCurBlockTick(state, blockNumber, isBuy, bnbAmount, ts)`（价格段步 24；每 tick 一次）
1. `if (blockNumber === null || blockNumber === undefined) return;`
2. `bn = Number(blockNumber); if (!Number.isFinite(bn)) return;`
3. `cur = state._blkCur;`
   - `if (!cur) { cur = {bn, buyBnb:0, sellBnb:0, buyTrades:0, sellTrades:0, relClose:null, relLogIdx:null, lastTs:null}; state._blkCur = cur; }`
   - `else if (bn > cur.bn)`（结算上一块后开新块）：
     - `_oldTotal = cur.buyBnb + cur.sellBnb`
     - `_prevSellSharePct = _oldTotal > 0 ? parseFloat((100 * cur.sellBnb / _oldTotal).toFixed(2)) : null`
     - `_prevPrevClose = state._prevClosedBlkClose`（结算前旧前收）
     - `_closingClose = cur.relClose !== null ? cur.relClose : state._prevClosedBlkClose`（carry-forward）
     - `_prevChgPct = (_closingClose !== null && _closingClose !== undefined && _prevPrevClose !== null && _prevPrevClose !== undefined && _prevPrevClose > 0) ? parseFloat(((_closingClose / _prevPrevClose - 1) * 100).toFixed(2)) : null`
     - `_streak = (_prevSellSharePct !== null && _prevSellSharePct >= 50) ? ((state._sellStreakBlocks || 0) + 1) : 0`
     - `state._sellStreakBlocks = _streak`
     - `state._prevBlockStat = {bn: cur.bn, sellSharePct: _prevSellSharePct, chgPct: _prevChgPct, sellStreakBlocks: _streak}`
     - `state._prevClosedBlkClose = cur.relClose !== null ? cur.relClose : state._prevClosedBlkClose`
     - `cur = {bn, buyBnb:0, sellBnb:0, buyTrades:0, sellTrades:0, relClose:null, relLogIdx:null, lastTs:null}; state._blkCur = cur`
   - `else if (bn < cur.bn) return;`（迟到旧块整段忽略——不改当前块流量/收盘/块号；**即使 chainLate 同块也继续更新**）
4. 对当前块（新建/切换后新块/同块）：
   - `if (Number.isFinite(ts)) cur.lastTs = ts;`（直接覆盖，包括同块乱序旧 ts；不参与因子）
   - `if (isBuy) cur.buyTrades++; else cur.sellTrades++;`
   - `if (bnbAmount > 0) { if (isBuy) cur.buyBnb += bnbAmount; else cur.sellBnb += bnbAmount; }`（bnb 0/负不加金额但仍增 trades/可建块）
- 注意：`_updateCurBlockTick` 在 chainLate 判定前调用（§5.1），chainLate/outlier/尘照计流量；`relClose` 仅由下一个函数更新。

#### `_updateCurBlockReliable(state, blockNumber, priceBnb, logIdx)`（价格段步 29；仅 `priceReliable`）
- `cur = state._blkCur; if (!cur || blockNumber === null || blockNumber === undefined) return; bn=Number(blockNumber); if (!Number.isFinite(bn) || bn !== cur.bn) return;`
- `cur.relClose = priceBnb; cur.relLogIdx = (logIdx !== null && logIdx !== undefined && Number.isFinite(Number(logIdx))) ? Number(logIdx) : null;`
- 同块后到可靠价胜（无 logIdx 比较：靠 chainLate 保证同块可靠 tick 递增 li）；`priceReliable` 要求 `!chainLate && priceBnb>0 && !priceOutlier && bnbAmount>=fp.minPriceUpdateBnb`（T4a）；`_relHighestPriceBnb` 更新在 T4c（价格段后续），不影响本函数。

#### 读点
- `_curBlockPriceFactors(state)`（L8933–8948）：
  - `cur = _blkCur; if (!cur) return {curBlockChgPct:null, curBlockTotalBnb:null, curBlockSellSharePct:null, curBlockBuyBnb:null};`
  - `prev = _prevClosedBlkClose;`
  - `curBlockChgPct = (cur.relClose !== null && cur.relClose !== undefined && prev !== null && prev !== undefined && prev > 0) ? parseFloat(((cur.relClose / prev - 1) * 100).toFixed(2)) : null`
  - `total = cur.buyBnb + cur.sellBnb; curBlockTotalBnb = parseFloat(total.toFixed(4));`
  - `curBlockSellSharePct = total > 0 ? parseFloat((100 * cur.sellBnb / total).toFixed(2)) : null`
  - `curBlockBuyBnb = parseFloat(cur.buyBnb.toFixed(4))`
- `_prevBlockPriceFactors(state)`（L8951–8958）：`st=_prevBlockStat; return {prevBlockSellSharePct: st?st.sellSharePct:null, prevBlockChgPct: st?st.chgPct:null, sellStreakBlocks: state._sellStreakBlocks ?? 0}`。
- `_peakMcapFactor(state)`（L8961–8964）：`if (!(state._relHighestPriceBnb > 0) || !(state.totalSupply > 0)) return null; return parseFloat((state._relHighestPriceBnb * state.totalSupply).toFixed(4));`

### 6.9 launch 写点与 `_launchWindowAdvance`（L4133, 4279–4359, 8446–8451）

#### 写入（§5.2 步 18c–f，均在 `state._launchWindowClosed === false` 下）
- `_launchWindowAdvance(state, ts)` 在步 18a 先调用：`if (state._launchWindowClosed) return; if (ts - state.firstTickAt <= this._fp.launchBundleWinMs) return; state._launchWindowClosed = true; state._launchFrozen = this._launchBundleFactors(state);`
  - 关窗条件严格 `>`；恰等 `<=` 不关；关窗行自身所有后续 launch 写被 `!closed` 跳过（不入窗）；`_launchFrozen` 为当时 `_launchBundleFactors` 返回对象（15 字段；之后 `_launchBundleFactors` 首行 `if (state._launchFrozen) return state._launchFrozen` 永不重算）。
- `_launchWalletBuys`（步 18c，`if (isBuy && walletAddr && !closed)`）：`set(w, (get||0) + bnbAmount)`；**无 block/尘门**，0/负 bnb 也累加；卖出不回落（累计买入）。
- `_launchBlockBuys`（同上且 `blockNumber !== null`）：`_launchBlockBuys.get(blockNumber)` Map(wallet→累计 bnb)，`set(w, +bnbAmount)`；仅 walletAddr 买行；无尘门；blockNumber 缺失不入。
- `_walletFirstBuyTs` / `_bundleEvents` / `_launchFirstBuys`（步 18c，`if (walletAddr && !closed? 注意 firstBuyTs 不受 closed 门！)`）：
  - 精确 JS：`const _pb = state._walletFirstBuyTs.get(walletAddr); if (_pb === undefined || tick.timestamp < _pb) { state._walletFirstBuyTs.set(walletAddr, tick.timestamp); state._bundleEvents.push({...}); if (!state._launchWindowClosed && (state._launchFirstBuys.size < 5000 || state._launchFirstBuys.has(walletAddr))) state._launchFirstBuys.set(walletAddr,{...}); }`
  - **`_walletFirstBuyTs` 与 `_bundleEvents` 不受 `_launchWindowClosed` 门**（关窗后仍推进，注释「关窗后首买行照推 `_walletFirstBuyTs` 但不入 map」）；`_launchFirstBuys` 受 closed 门 + cap 5000（已有钱包可覆盖）；`_launchFirstBuys` 用 `Map.set` 既有键**保持首次插入位置**（顺序影响 rows 顺序/浮点/等额链式；fixture 注意）。
  - `_bundleEvents` 行字段：`ts: tick.timestamp, blk: blockNumber, li: tick.log_index != null ? Number(tick.log_index) : null, w: walletAddr, bnb: bnbAmount, trader: tick.trader_address || null`（raw）。
  - `_launchFirstBuys` 行字段：`ts: tick.timestamp, blk: blockNumber, li: ..., w: walletAddr, bnb: bnbAmount, trader: ...`。
- `_launchBuyBnb`（步 18d，`!closed && isBuy`）：`+= bnbAmount`（**无 walletAddr/block 门**；null wallet、block null、bnb 0/负均累加）；一次 tick 恰一次。
- `_launchWalletSells` / `_launchBlockSellWallets`（步 18e，`!closed && !isBuy && walletAddr`）：`_launchWalletSells.set(w, +bnbAmount)`；`if (blockNumber !== null) blockSellWallets[blockNumber].add(walletAddr)`（raw；block null 只记 walletSells）；无尘门。
- `_launchBlkFirstTs`（步 18f，`!closed && blockNumber !== null`）：`min(existing, tick.timestamp)`（**所有 tick**，buy/sell、wallet null 均可；与 `_bundleEvents`/`_launchFirstBuys` 无关）。

### 6.10 块/买表写点（步 18c 内；条件以 §5.2 为准）

#### 6.10.1 `_blockLiqMap`（价格段 L2644–2647）
- `if (blockNumber !== null && bnbAmount > 0) { map ||= new Map(); map.set(blockNumber, (map.get(blockNumber)||0)+bnbAmount); }`
- 含买+卖、chainLate/outlier/尘（任一 `bnbAmount>0`）；blockNumber 是局部 `Number(tick.block_number)`；无 wallet/price 门；全史不裁；Map 插入序影响 `blockLiquidityCv` 浮点和。

#### 6.10.2 `_blockFirstTsAll` / `_blockTickCountAll`（价格段 L2653–2658）
- `if (blockNumber !== null) { _blockFirstTsAll: prev=get(bn); if (prev===undefined || ts < prev) set(bn, ts); _blockTickCountAll: set(bn, (get||0)+1); }`
- 所有 tick（buy/sell/尘/chainLate/outlier）；ts=tick.timestamp；blockNumber local Number；无裁剪（全史）；Map 插入序块首次出现顺序。

#### 6.10.3 `_blockBuyAgg`（钱包段 L4145–4156；仅 isBuy && blockNumber!==null）
- `_bb = get(blockNumber)`；
  - 若存在：`_bb.b += tokenAmount; _bb.bnbB = (_bb.bnbB || 0) + bnbAmount; if (walletAddr) _bb.wallets.add(walletAddr);`
  - 否则：`set(blockNumber, {t: tick.timestamp, b: tokenAmount, bnbB: bnbAmount, wallets: new Set(walletAddr ? [walletAddr] : [])})`
- **`t` 首个到达买行 tick.timestamp（不更新）**；`b` tokenAmount 累计（可 0/负）；`bnbB` bnbAmount 累计（`||0`，可 0/负）；`wallets` raw；无尘门；blockNumber 为 Number 或 null（typed）。
- 裁剪由 `_pruneBundleEvents`（§6.12）：size>64 时删 `t < now - 2*bundleWinMs`（`t` 为首次到达 ts，乱序旧行可致早剪/留存不同）。

#### 6.10.4 `_blockBuyBnbAll`（L4160）
- 同条件（isBuy && blockNumber!==null），无 walletAddr/尘门：`set(bn, (get||0) + bnbAmount)`；全史不裁；`_firstBigBuySinceFactors` 读；T4d `sweep_block_stats` 只读。

#### 6.10.5 `_blockBuyWalletsAll` / `_multiWalletBlockBuyers`（L4213–4231）
- `if (walletAddr)`（在 isBuy && blockNumber!==null 内；无尘门/无 bnb 门）：`_bw = _blockBuyWalletsAll.get(bn) ||= new Set(); _bwBefore = _bw.size; _bw.add(walletAddr);`
- `if (_bw.size >= 4) { if (_bwBefore < 4) { for (_mw of _bw) _multiWalletBlockBuyers.add(_mw); } else { _multiWalletBlockBuyers.add(walletAddr); } }`
- 全史不裁；Set 幂等 → 乱序收敛（跨线 4 时把已有 3 个也并入）；raw walletAddr。

#### 6.10.6 `_blockBuyWalletBnbAll` + `_trackSmallBundle5Block`（L4236–4245）
- `if (walletAddr)`（同上）：`_bwb = _blockBuyWalletBnbAll.get(bn) ||= new Map(); _bwbHas = _bwb.has(walletAddr); _bwb.set(walletAddr, (get||0) + bnbAmount); _trackSmallBundle5Block(state, blockNumber, _bwb, walletAddr, _bwbHas);`
- 内层 Map raw 钱包→该块累计买 bnb（无尘门）；调用 `_trackSmallBundle5Block` 按更新后 Map 重判块资格（§6.6）。
- 读取：`bundle4WalletPerWalletMedianBnb`（所有 `map.size>=4` 块，扁平化每钱包值排序中位 toFixed4）；`microBundle*`（所有 `map.size>=6` 块，块内值排序中位 `<=0.08`，块号升序连续）；`smallBundle5WalletBuyerSharePct`（`_smallBundle5WalletBlockCount.size`）。

#### 6.10.7 `_maxBlockBuyTokens / _maxBlockBuyBnb / _secondBlockBuyBnb`（L4172–4208）
- token 最大块（**所有 isBuy && blockNumber!==null，无尘门**）：`_bbCur = get(bn)`（刚更新后）；`if (_bbCur.b > _maxBlockBuyTokens) { _maxBlockBuyTokens = _bbCur.b; _maxBlockBuyBlk = bn; _maxBuyBlockWallets = _bbCur.wallets; }`（严格 `>`；`_maxBuyBlockWallets` 与 `_bbCur.wallets` **同引用**；token 量可 0/负不触发）。
- BNB top1/top2 分支（`_curBnbB = _bbCur.bnbB`；**严格按以下 if/else 链顺序**）：
  1. `if (bn === _maxBlockBuyBnbBlk) _maxBlockBuyBnb = _curBnbB;`
  2. `else if (_curBnbB > _maxBlockBuyBnb) { _secondBlockBuyBnb = _maxBlockBuyBnb; _secondBlockBuyBlk = _maxBlockBuyBnbBlk; _maxBlockBuyBnb = _curBnbB; _maxBlockBuyBnbBlk = bn; }`
  3. `else if (bn === _secondBlockBuyBlk) _secondBlockBuyBnb = _curBnbB;`
  4. `else if (_curBnbB > _secondBlockBuyBnb) { _secondBlockBuyBnb = _curBnbB; _secondBlockBuyBlk = bn; }`
  - 初值 `_maxBlockBuyBnb=0,_maxBlockBuyBnbBlk=null,_secondBlockBuyBnb=0,_secondBlockBuyBlk=null`；同块多笔只更新当前槽不把中间值当第二块；负/0 不顶替（0>0 false）；`_maxBlockBuyBnbBlk`/`_secondBlockBuyBlk` 保证不同块（分支 2 旧 top1 降 top2；分支 4 新块非 top1/top2）。
- 注意：`_maxBlockBuyBnb` 等每次买 tick 增量更新（含失败/被 prune 后新条目从 0 起，max 已锁存不回退）；钱包段 defer 价格段 emit 时仍为旧值。**quirk**：`_blockBuyAgg.size>64` 且 tick 时间跨度 >`2*bundleWinMs` 时，`_pruneBundleEvents` 可按到达 `tick.timestamp` 删块条目；unordered defer 晚到 tick 以部分和重建，`maxBlockBuyBnb/top2BlockBuyBnb` 与 direct 结构性不同（§1.4 #28/§2.5；实测 direct 0.8 vs unordered 0.5005）。

#### 6.10.8 `_buyAmountsAll`（T4e 写） / `_evenBuyBuckets`（**T4d 写点契约，T4e 只读不实现**）（L4144, 4258–4265）
- **`_buyAmountsAll`（T4e 写）**：`if (isBuy && bnbAmount > 0) state._buyAmountsAll.push(bnbAmount);`（**无 block/wallet/尘门**；全史追加；0 不推、负不推）。
- **`_evenBuyBuckets`（写点归 T4d，T4e 不实现）**：JS L4258–4265（T4d 钱包段写点契约）`if (isBuy && walletAddr && bnbAmount >= fp.earlyUniformDustBnb)`（无 block 门）：`_ek = (Math.round(bnbAmount * 1e4) / 1e4).toFixed(4);`（JS `Math.round` 先 ×1e4 再 /1e4，再 `toFixed(4)` 字符串；`bnbAmount` 可负/0? 0>=default false；若 earlyUniformDustBnb<=0，0 也可入，key "0.0000"）；`_evenBuyBuckets.get(_ek) ||= new Set(); add(walletAddr)`（raw）；Set 幂等；全史不裁。**T4e 不在钱包段写该表，只读用于 §7.1 step 12 `evenCluster*`**；T4e 独立 fixture 用 `patchTokenState` 种该表，集成验收待 T4d 写点合入。
- 读取：`buyAmountCoreCount/Ratio`（§7.8 #53–54，`_buyAmountsAll`）；`evenCluster*`（§7.1，`_evenBuyBuckets` 只读）。

#### 6.10.9 `_buyBlockTrack` 调用（L4270–4274）
- 在上述 `if (walletAddr && bnbAmount >= earlyUniformDustBnb)` 内且 `if (blockNumber != null)`：`this._buyBlockTrack(state, Number(blockNumber), walletAddr, bnbAmount)`；调用点顺序在 `_evenBuyBuckets` 之后；`_buyBlockTrack` 内部仅买额 `>= earlyUniformDustBnb` 入表（调用点已保证）；无 walletAddr 门？调用点有 walletAddr 真值；blockNumber null 跳过。

#### 6.10.10 `_maxSingleBuyTickBnb` / `_sellBlockMap` / `_firstBlockBuyerBnb`（跨片）
- `_maxSingleBuyTickBnb`：L3687（§5.2 步 2）`if (isBuy && bnbAmount > _maxSingleBuyTickBnb) = bnbAmount`；无 wallet/block/尘门；输出 `parseFloat((Number(_maxSingleBuyTickBnb)||0).toFixed(4))`。
- `_sellBlockMap`：L3705–3712（§5.2 步 5）；读 `singleSellerBlockSellBnb = parseFloat(sum(entry.bnb where wallets.size===1).toFixed(4))`（无此类块/空 map → 0）。
- `_firstBlockBuyerBnb`（T4f 写；T4e 读）：L3696–3699 `if (isBuy && walletAddr && bnbAmount > 0 && blockNumber !== null && blockNumber !== undefined && state.firstBlockNumber !== null && Number(blockNumber) === state.firstBlockNumber) set(walletAddr, (get||0)+bnbAmount)`；读 `firstBlockBuyMaxWalletBnb`：`let max=-1; for v of values if (v > max) max=v; if (max >= 0) parseFloat(max.toFixed(4)) else null`。

### 6.11 `_slowDevBuyRing` 写点契约（T4d 写；T4e `_bundledAvgTradeFactors` 读）

- JS L3744–3761（`_applyWalletAggregation` 步 9；`isBuy && walletAddr`）：push `{ts: tick.timestamp, blk: blockNumber, li: tick.log_index != null ? Number(tick.log_index) : null, w: walletAddr, bnb: bnbAmount}`；`if (ring.length > 128) { cut = tick.timestamp - 2*slowDevAvgWinMs; i=0; while(i<len && ring[i].ts < cut) i++; if (i>0) ring.splice(0,i); }`（从头连续扫，乱序旧行插尾可能滞留）。
- 无尘门/无 bnb>0 门（bnb 0/负也入）；读点 `_bundledAvgTradeFactors` 用 `e.ts >= cutoff` 过滤（`cutoff = now - slowDevAvgWinMs`，严格 `<` 跳过），忽略滞留但读点会选 `perWallet` 最早行（ts 最小，tie 用 blk/li 规则 §7.2）。

### 6.12 `_pruneBundleEvents`（T4a 函数本体，T4e 调用点 L4360）

- JS L6305–6319（T4a spec §5.2 已固定公式）：
  ```js
  const evts = state._bundleEvents;
  if (evts.length > 64) { cutoff = now - 2*bundleWinMs; i=0; while (i<evts.length && evts[i].ts < cutoff) i++; if (i>0) evts.splice(0,i); }
  if (state._blockBuyAgg.size > 64) { cutoff = now - 2*bundleWinMs; for ([blk, agg] of _blockBuyAgg) if (agg.t < cutoff) delete(blk); }
  ```
- T4e 调用：`_applyWalletAggregation` 最后（步 18g）传 `tick.timestamp`；**每 tick（直推/defer apply 均）调用一次**，即使非买/非块；`now` 为 tick.timestamp（乱序可小）。两段独立；`_blockBuyAgg` 遍历删除安全；不碰 `_circTokens`/`_evenBuyBuckets`/`_buyBlocks`/`_blockLiqMap`/`_sellBlockMap`/`_blockBuyWalletsAll`/`_blockBuyBnbAll` 等（全史不裁）。
- 注意：`_bundleEvents` 仅在头部连续出窗才 splice；乱序旧行在尾部会滞留；`_bundleClusterFactors` 读点再按 `e.ts >= now-bundleWinMs` 过滤（但长度>64 触发的头部裁剪+map 遍历删 `t<cutoff` 会删除 `_blockBuyAgg` 任意位置）。

---

## 7. 读点：因子算法与 81 键逐键规格

### 7.1 `_bundleClusterFactors(state, now, circDen, out)`（L8243–8438；**T4e 11 键**；第 12 键 `maxBlockBuyCircPct` 归 T4d helper，本片不计算）

**输入**：`state`（只读）、`now: TimeMs`、`circDen`（§7.10）、可选 `out`（调试对象；引擎不传）。**纯读，无状态变更**。T4e 实现 11 键；`maxBlockBuyCircPct` 必须由 T4d `max_block_buy_circ_pct(state, circ_den)` 计算并被 T4d/T4i 组装（需要 JS 12 值形状时调用 T4d helper），**T4e 禁止实现/复制该公式**。

1. `cutoff = now - fp.bundleWinMs`。
2. **首买事件窗口去重** `perWallet: Map<wallet, row>`：遍历 `state._bundleEvents`（**Vec 到达序**，不做上界过滤）：
   - `if (e.ts < cutoff) continue;`（`touchcutoff` 恰等保留）
   - `prev = perWallet.get(e.w)`；`earlier = prev===undefined || e.ts < prev.ts || (e.ts === prev.ts && e.blk !== null && prev.blk !== null && (e.blk < prev.blk || (e.blk === prev.blk && e.li !== null && prev.li !== null && e.li < prev.li)))`
   - 若 earlier：`perWallet.set(e.w, e)`。**Map.set 既有键不改变插入位置**；同 ts 缺块号/li 时不替换（保留先到）。
3. **按块聚簇** `byBlock: Map<blk,{bnb,rows}>`：遍历 `perWallet.values()`（Map 插入序）：
   - `if (e.blk === null) continue;`（blockNumber null 不聚簇）
   - `c = byBlock.get(e.blk) || {bnb:0, rows:[]}; c.bnb += e.bnb; c.rows.push(e);`
   - 注意 `e.bnb` 是**首买金额**（非累计）；`e.wallets` 去重后每钱包一行。
4. **选 best 块**：遍历 `[blk,c] of byBlock`（Map 插入序）：
   - `best===null || c.bnb > best.c.bnb || (c.bnb === best.c.bnb && (c.rows.length > best.c.rows.length || (c.rows.length === best.c.rows.length && blk < best.blk)))`
   - 严格比较：金额优先 → 行数（钱包数）→ 块号小者；确定性 tie-break。
5. **share 分母** `winBuyBnb`：遍历 `state._activityEvents`：
   - `if (e.ts >= cutoff && e.buy) winBuyBnb += e.bnb;`（**无上界**；含 wallet null 行与所有 buy 行；`e.ts`/`e.bnb` 原始；`e.buy` 是 `isBuy` 布尔；cutoff 用 `now-bundleWinMs`；按 `_activityEvents` 到达序累加——乱序仅浮点尾差）
6. `rows = best ? best.c.rows : []; size = rows.length;`
   `sharePct = best && winBuyBnb > 0 ? best.c.bnb / winBuyBnb * 100 : 0;`
   `bundleClusterSize = size; bundleClusterSharePct = Math.round(sharePct * 10) / 10;`
7. `bundleClusterAmountRatio`：`size >= 2` 时 `mn=Infinity,mx=0` 遍历 rows（`if (r.bnb < mn) mn=r.bnb; if (r.bnb > mx) mx=r.bnb`）；`if (mn > 0) amountRatio = mx / mn`；否则 `0`。**原始除法不舍入**（实测 0.3/0.2 = `1.4999999999999998`）。
8. `bundleClusterEvenGap`：`size >= 2` 时 `lis = rows.map(r => r.li)`；`if (lis.every(v => v !== null)) { lis.sort((a,b)=>a-b); evenGap=1; for (let i=2; i<lis.length; i++) if (lis[i]-lis[i-1] !== lis[1]-lis[0]) { evenGap=0; break; } }`；否则 `0`。
   - **size=2 且两 li 非 null → 恒 1（循环不执行）**；size<2 → 0；任一 li null → 0；排序后相邻差全等（严格 `!==`）→1。
9. `bundleClusterSameTrader`：`size >= 1` 时 `cnt = Map<trader, count>` 遍历 rows（**`r.trader` 原样大小写/null**）；`mode = max(count)`（严格 `>`，首个最大者）；`sameTrader = mode / size * 100`；`Math.round(sameTrader*10)/10`；`size=0 → 0`。全 null trader → 单一 key null count=size → 100。
10. `maxBlockBuyCircPct`（**T4d 键；不属 T4e 11 键，本片不实现/不复制公式**）：由 T4d 共享 helper `max_block_buy_circ_pct(state, circ_den)` 计算（T4d §4.7：`maxBlkHold = Σ_{w ∈ state._maxBuyBlockWallets} max(0, ...)`，`Math.round(circPct*10)/10`）；T4e 仅保证 `_maxBuyBlockWallets`/`_blockBuyAgg[*].wallets` 同引用语义（§3.2）。若集成层需要 JS 12 值形状，调用 T4d helper 组装第 12 值。
11. **全史块买家持仓 top1/top2/top3**：遍历 `state._blockBuyWalletsAll.values()`（Map 插入序；每块 `_ws` Set）：
    - `_s = Σ_{w ∈ _ws} max(0, _walletNetTokens.get(w))`；
    - 初值 `maxAllBlkHold=0; _top2Sum=-1; _top3Sum=-1; _top1Ws=null; _top2Ws=null; _top3Ws=null;`
    ```js
    if (_s > maxAllBlkHold) {
      _top3Sum = _top2Sum; _top3Ws = _top2Ws;
      _top2Sum = maxAllBlkHold; _top2Ws = _top1Ws;
      maxAllBlkHold = _s; _top1Ws = _ws;
    } else if (_top1Ws !== null && _s > _top2Sum) {
      _top3Sum = _top2Sum; _top3Ws = _top2Ws;
      _top2Sum = _s; _top2Ws = _ws;
    } else if (_top1Ws !== null && _s > _top3Sum) {
      _top3Sum = _s; _top3Ws = _ws;
    }
    ```
    - **语义/古怪**：`_s=0` 块在首块时 `0>0` false 且 `_top1Ws=null` → 全跳过；有 top1 后零和块可走第三分支抢 `_top3Ws`（`_top2Ws` 仍 null 的崩溃防护情境）；并集计算前必须判 `_top2Ws`/`_top3Ws` 非 null（`_top3Ws` 循环还判 `_top2Ws !== null`）。并列 `_s` 相等按上述分支序取（前两项入 top2/top3，第四相等不换）。严格复刻，勿“优化”成排序 top3。
    - `holdCircPct = maxAllBlkHold > 0 && circDen > 0 ? maxAllBlkHold / circDen * 100 : 0` → `bundleClusterHoldCircPct = Math.round(holdCircPct*10)/10`
    - `top2UnionHold = maxAllBlkHold`；若 `_top2Ws`：for `_w` of `_top2Ws`：if `_top1Ws.has(_w)` continue；`v = _walletNetTokens.get(_w)`；if v>0 add。`top2HoldPct = top2UnionHold > 0 && circDen > 0 ? top2UnionHold/circDen*100 : 0` → 1 位。
    - `top3UnionHold = top2UnionHold`；若 `_top3Ws`：for `_w`：if `_top1Ws.has(_w) || (_top2Ws !== null && _top2Ws.has(_w))` continue；v>0 add；`top3HoldPct` 同式 → 1 位。
12. **等额簇**（`_evenBuyBuckets`）：`_evenUnion=null; _evenGroups=0;` 遍历 `_evenBuyBuckets.values()`（每桶 Set）：
    - `if (_ws.size < 3) continue;`（<3 钱包不聚簇）
    - `_evenGroups++; _evenUnion ||= new Set(); for (_w of _ws) _evenUnion.add(_w);`
    - `_evenHold = 0`；若 `_evenUnion`：for `_w`：v=`_walletNetTokens.get(_w)`；if v>0 add（并集去重）；
    - `evenClusterHoldCircPct = _evenHold > 0 && circDen > 0 ? Math.round(_evenHold/circDen*100*10)/10 : 0`；`evenClusterWallets = _evenUnion ? _evenUnion.size : 0`；`evenClusterGroups = _evenGroups`。
13. **`out`（仅显式传入时写；非因子键；T4e 投影）**：`out` 只含 10 键 `blk, wallets, windowBuyBnb, circTokens, maxBlockBuyTokens, maxBlockBuyBlk, maxAllBlockHoldTokens, top2UnionHoldTokens, top3UnionHoldTokens, evenUnionHoldTokens`（`out.blk = best ? best.blk : null; out.wallets = rows.map(r=>r.w); out.windowBuyBnb = winBuyBnb; out.circTokens = state._circTokens; out.maxBlockBuyTokens = state._maxBlockBuyTokens; out.maxBlockBuyBlk = state._maxBlockBuyBlk; out.maxAllBlockHoldTokens = maxAllBlkHold; out.top2UnionHoldTokens = top2UnionHold; out.top3UnionHoldTokens = top3UnionHold; out.evenUnionHoldTokens = _evenHold;`）。**`out.maxBlockBuyHoldTokens` 属 T4d helper 调试字段，T4e 不计算；`callBundleClusterFactors` 投影必须丢弃 `out.maxBlockBuyHoldTokens` 与 factors 中的 T4d `maxBlockBuyCircPct`**（§9.1/§12.1）。
14. **T4e 返回 11 键**（顺序/键名）：`bundleClusterSize, bundleClusterSharePct, bundleClusterAmountRatio, bundleClusterEvenGap, bundleClusterSameTrader, bundleClusterHoldCircPct, top2BundleClusterHoldCircPct, top3BundleClusterHoldCircPct, evenClusterHoldCircPct, evenClusterWallets, evenClusterGroups`。第 12 键 `maxBlockBuyCircPct` 由 T4d helper 提供（不在 T4e 返回面/81 键）。
15. **JS 12 键形状 / `_buildFactorMap` 仅需 `maxBlockBuyCircPct` 快路径（L10075–10102）归 T4d/T4i 集成**：T4e 不实现该快路径、不内联该公式；`maxBlockBuyCircPct` 由 T4d `max_block_buy_circ_pct` 计算（完整路径、neededKeys 慢路径与 subset 均由 T4d/T4i 调用同一 helper）。T4e 仅负责 11 键读点与 `_neededKeys` 下 11 键的占位/真值行为（§7.9.2）。

### 7.2 `_bundledAvgTradeFactors(state, now)`（L8190–8241）

1. `cutoff = now - fp.slowDevAvgWinMs`。
2. `perWallet = Map`；遍历 `state._slowDevBuyRing`：
   - `if (e.ts < cutoff) continue;`
   - `prev = perWallet.get(e.w)；earlier = prev === undefined || e.ts < prev.ts || (e.ts === prev.ts && e.blk !== null && prev.blk !== null && (e.blk < prev.blk || (e.blk === prev.blk && e.li !== null && prev.li !== null && e.li < prev.li)))`
   - `if (earlier) perWallet.set(e.w, e)`（保留最早；tie 规则同 7.1）
3. `winBuyBnb = 0`；遍历 `_slowDevBuyRing`：`if (e.ts >= cutoff) winBuyBnb += e.bnb;`（**含复购、含 bnb 0/负；`e.ts` 为入参过滤，无上界**；累加序=ring 顺序）
4. `byBlock = Map<blk, arr>`；遍历 `perWallet.values()`：
   - `if (e.blk === null || e.bnb < 0.001) continue;`（**硬编码 0.001**；`<` 严格；负也被排除）
   - push 到 `byBlock.get(e.blk)`（保留 perWallet 插入序）
5. 合并成簇：
   - `bundleEntities=0; bundleWallets=Set`；对每个 block 的 arr：
     - `groups = Map<Math.round(x.bnb*10000), rows[]>`（**JS Math.round 到整 10^-4**；b.bnb 正因 >=0.001）
     - `gkeys = [...groups.keys()].sort((a,b)=>a-b)`；`merged=[]`
     - for k of gkeys：`hit = merged.find(m => Math.abs(m.k - k) / Math.max(m.k, k) <= 0.02)`（**顺序贪心；<=2% 相对差**；命中并入 rows，否则 `merged.push({k, rows:[...groups.get(k)]})`）
     - for m of merged：若 `m.rows.length >= 2`：`bundleEntities++`；for x of m.rows `bundleWallets.add(x.w)`
6. `nBuyers = perWallet.size`；`effBuyers = Math.max(nBuyers - bundleWallets.size + bundleEntities, 1)`。
7. 返回 `{winBuyBnb, nBuyers, bundleEntities, effBuyers}`。调用点发射：
   - `bundledAvgTradeBnb300 = Number((bundledAvg.winBuyBnb / bundledAvg.effBuyers).toFixed(4))`
   - `bundledEffBuyers300 = bundledAvg.effBuyers`
   - 注意 `Number("-0.0000")` 可为 `-0`（保留编码；fixture 避开或按 codec 锁定）。

### 7.3 `_launchBundleFactors(state)`（L8497–8736；15 键）

1. **冻结短路**：`if (state._launchFrozen) return state._launchFrozen;`（返回同一对象；哪怕之后 state 变化也不重算）。
2. `rows = [...state._launchFirstBuys.values()]`（Map 插入序；wallet 首次入 map 顺序；同一 wallet 早 ts 晚到覆盖值但位置不变）。
3. **尘门筛选** `buyDust = fp.holderDustBnb || 0`（0/NaN/undefined→0；负值 truthy 但 `buyDust > 0` false→不过滤）：
   `sized = buyDust > 0 ? rows.filter(e => (state._launchWalletBuys.get(e.w) || 0) >= buyDust) : rows;`
   - 注意用**窗口累计买入**（`_launchWalletBuys`）判尘线；含复购；不随卖出回落。
4. **T172 同块等额首买分组与大户合计**（`dust = fp.earlyUniformDustBnb`；注意这里读的是属性，默认 0.01）：
   - `eqGroups = Map<"blk|round4(bnb)", wallet[]>`；遍历 `rows`：`if (e.blk === null || e.bnb < dust) continue;`；`k = e.blk + '|' + (Math.round(e.bnb * 1e4) / 1e4)`；push `e.w`。**Rust key 格式化必须用 `richer_core::jsnum::number_to_string` 对 `Math.round(e.bnb * 1e4) / 1e4` 结果做 JS 数字转字符串**（匹配 JS 的负零/指数/省略尾零等规则；不得用 Rust `format!`）。
   - `grouped = Set`；for arr of `eqGroups.values()`：if `arr.length >= 2` for w of arr `grouped.add(w)`。
   - `bigBuySum = 0`：遍历 `state._launchWalletBuys`（Map 插入序）：`if (grouped.has(w)) continue; if (v >= 0.19) bigBuySum += v;`（字面量 0.19）
   - for arr of `eqGroups.values()`：`if (arr.length < 2) continue; merged = Σ_{w∈arr} (_launchWalletBuys.get(w) || 0); if (merged >= 0.19) bigBuySum += merged;`
   - `launchBigBuyBnb = parseFloat(bigBuySum.toFixed(4))`。
5. **同块最大簇**：`byBlock = Map<blk,{bnb:0,n:0}>`；遍历 `sized`：`if (e.blk === null) continue; c.bnb += e.bnb; c.n++;`
   - best：遍历 byBlock：`best===null || c.n > best.c.n || (c.n === best.c.n && (c.bnb > best.c.bnb || (c.bnb === best.c.bnb && blk < best.blk)))`（**钱包数优先** → 金额 → 块号小）
   - `launchBundleClusterSize = best ? best.c.n : 0`；
   - `sharePct = best && state._launchBuyBnb > 0 ? best.c.bnb / state._launchBuyBnb * 100 : 0`；`launchBundleClusterSharePct = Math.round(sharePct*10)/10`。
6. **等额跨块簇**（`launchEqualClusterWallets/Bnb`）：
   - `eq = rows.filter(r => r.bnb >= dust).sort((a,b) => a.bnb - b.bnb)`（**全部 firstBuys**，非 sized；`>= dust`；`sort` 稳定；同 bnb 保持 rows 顺序）
   - `eqN=0, eqBnb=0; i=0; while (i < eq.length) { let j=i+1, bnb=eq[i].bnb; while (j < eq.length && Math.abs(eq[j].bnb - eq[j-1].bnb) / Math.max(eq[j-1].bnb, 1e-12) < 1e-5) { bnb += eq[j].bnb; j++; } if (j - i > eqN || (j - i === eqN && bnb > eqBnb)) { eqN = j - i; eqBnb = bnb; } i = j; }`
   - `if (eqN < 3) { eqN = 0; eqBnb = 0; }`（<3 钱包不成簇，两键全 0）
   - `launchEqualClusterWallets = eqN; launchEqualClusterBnb = parseFloat(eqBnb.toFixed(4))`。
7. **首两波**（`launchFirstBlockWallets/launchFirstWaveWallets`）：
   - `fb = state.firstBlockNumber; f0=0; fNext=0;`
   - `if (fb !== null) { for (e of sized) if (e.blk === fb) f0++; const fbTs = state._launchBlkFirstTs.get(fb); if (fbTs !== undefined) { const waveBlks = new Set(); for ([blk,ts] of _launchBlkFirstTs) if (blk > fb && ts - fbTs <= LAUNCH_FIRST_WAVE_MS) waveBlks.add(blk); for (e of sized) if (waveBlks.has(e.blk)) fNext++; } }`
   - 输出 `launchFirstBlockWallets = f0; launchFirstWaveWallets = f0 + fNext`；`fb===null` 或 `fbTs===undefined` → 对应 0；`fNext` 不含首块（`blk > fb`）；波窗条件 `<=2000`（含 2000，实测 J1/J2）；纯 sell 活跃块无首买行不影响 fNext 计数但其块可在 waveBlks（只对有 firstBuy 行的块计数，实测 K1）。
8. **最大同块卖出簇**（`launchSellBundleClusterSize`）：`sellDust = fp.holderDustBnb || 0`；遍历 `_launchBlockSellWallets.values()`：`n = count(w of ws where (_launchWalletSells.get(w)||0) >= sellDust)`；取 max（无块=0）。
9. **两波捆绑买入**（`launchBuyBundleWaves, launchBuyBundleDominancePct, launchBundleWaveMinWallets/MaxBnb/MaxWalletBnb`）：
   - `waveDust = fp.holderDustBnb || 0`；`buyWaves=0; waveBnb=0; waveBlocks=[];`
   - 遍历 `[blk, bm] of _launchBlockBuys`（Map 插入序）：`n=0; bnb=0; maxWallet=0; for ([w,v] of bm) { if ((_launchWalletBuys.get(w)||0) >= waveDust) { n++; bnb += v; if (v > maxWallet) maxWallet = v; } }`
     - `if (n >= LAUNCH_BUNDLE_WAVE_MIN_WALLETS /*5*/) { buyWaves++; waveBnb += bnb; waveBlocks.push({blk,n,bnb,maxWallet}); }`
   - 若 `waveBlocks.length >= 2`：`waveBlocks.sort((a,b)=>a.blk-b.blk)`；`firstTwo = slice(0,2)`；`waveMinWallets = Math.min(n1,n2)`；`waveMaxBnb = parseFloat(Math.max(bnb1,bnb2).toFixed(4))`；`waveMaxWalletBnb = parseFloat(Math.max(mw1,mw2).toFixed(4))`；否则三者 0。
   - `waveDomPct = state._launchBuyBnb > 0 ? waveBnb / state._launchBuyBnb * 100 : 0`；`launchBuyBundleDominancePct = Math.round(waveDomPct*10)/10`。
   - 注意：`_launchBlockBuys` 仅含 walletAddr 非空买行（null wallet 行不计入 n/bnb，但仍计入 `_launchBuyBnb` 分母）；累计买入达 waveDust 才计钱包；`v` 为该钱包该块窗内累计（可复购）。
10. **首时点买入额/首时点外最大单钱包**（`launchFirstSecondBuyBnb, launchPostFirstSecondMaxWalletBuyBnb`）：
    - `firstSecondBuyBnb=0; postFirstSecondMaxWalletBnb=0; if (fb !== null) { fbTs = _launchBlkFirstTs.get(fb); if (fbTs !== undefined) { firstSecondBlocks = Set; for ([blk,ts] of _launchBlkFirstTs) if (ts - fbTs < 1000) firstSecondBlocks.add(blk); for (blk of firstSecondBlocks) { bm=_launchBlockBuys.get(blk); if (!bm) continue; for (v of bm.values()) firstSecondBuyBnb += v; } const firstSecondWallets = Set; for (e of rows) if (e.blk !== null && firstSecondBlocks.has(e.blk)) firstSecondWallets.add(e.w); for ([w,v] of _launchWalletBuys) { if (firstSecondWallets.has(w)) continue; if (v > postFirstSecondMaxWalletBnb) postFirstSecondMaxWalletBnb = v; } } }`
    - 输出 `parseFloat(firstSecondBuyBnb.toFixed(4))`、`parseFloat(postFirstSecondMaxWalletBnb.toFixed(4))`。
    - 注意：`< 1000` 无下界（更早 ts 块也纳入）；`firstSecondBlocks` 含 `fb` 本身；`firstSecondBuyBnb` 用 `_launchBlockBuys`（walletAddr 非空买累计，无尘门）；`firstSecondWallets` 只用 rows（firstBuys）限定块；`postFirstSecondMaxWalletBnb` 遍历 `_launchWalletBuys`（有买入的钱包），排除首时点块首买钱包；无此类钱包 → 0。
11. **返回对象 15 字段**（见 §7.8 #1–15）：
    `{launchBundleClusterSize, launchBundleClusterSharePct, launchEqualClusterWallets, launchEqualClusterBnb, launchFirstBlockWallets, launchFirstWaveWallets, launchBigBuyBnb, launchSellBundleClusterSize, launchBuyBundleWaves, launchBuyBundleDominancePct, launchBundleWaveMinWallets, launchBundleWaveMaxBnb, launchBundleWaveMaxWalletBnb, launchFirstSecondBuyBnb, launchPostFirstSecondMaxWalletBuyBnb}`。
12. **`blk=null` 首买行行为**（§1.4 #12 实测）：`rows` 含 blk null 行 → `launchEqualCluster*` 仍可计入（只看 bnb）；`eqGroups`/byBlock/best/f0/fNext 跳过 null；`_launchFirstBuys` 可记录（`_walletFirstBuyTs` 更新时）；`launchFirstBlockWallets` 需 `firstBlockNumber !== null` 才可能 >0。

### 7.4 `_firstBigBuySinceFactors(state, now)`（L7457–7527；12 键）

1. 初始 `out` 12 键全 `null`。
2. `buyMap = state._blockBuyBnbAll`；`if (!(buyMap instanceof Map) || buyMap.size === 0) return out;`
3. 找锚：`a05=null; a08=null;` 遍历 `[blk,buy] of buyMap`：`b=Number(blk); v=Number(buy); if (!Number.isFinite(b) || !Number.isFinite(v) || v <= 0) continue;`
   - `if (v >= 0.5 && (a05 === null || b < a05)) a05 = b;`
   - `if (v >= 0.8 && (a08 === null || b < a08)) a08 = b;`
   - 即**最小块号**满足阈值（非最早出现/非最大额）；`0.5/0.8` 为常量；等值取小块号。
4. `if (a05 === null && a08 === null) return out;`
5. `chain = Array.isArray(state._tradedBlockPrices) ? state._tradedBlockPrices : [];`
6. `fill(tag, anchor)`（anchor 非 null 时执行）：
   - `firstTs = state._blockFirstTsAll ? state._blockFirstTsAll.get(anchor) : undefined;`
   - `hasTs = firstTs !== undefined && firstTs !== null && Number.isFinite(firstTs);`
   - `ageSec = hasTs ? parseFloat(Math.max(0, (now - firstTs) / 1000).toFixed(2)) : null;`
   - `launchSec = (hasTs && state.firstTickAt !== null && state.firstTickAt !== undefined) ? parseFloat(Math.max(0, (firstTs - state.firstTickAt) / 1000).toFixed(2)) : null;`
   - `since = chain.filter(x => x.blockNumber >= anchor);`（保留链处理序；`x.blockNumber` 是 T4a typed `Option<i64>`；JS null 与数字比较需按 JS 语义：`null >= anchor` → `0 >= anchor`，见 §13 Q7；正常带块 tick 非 null）
   - `spanned = since.length >= 2; span = null; if (spanned) { let minI=0, maxI=0; for (let i=1;i<since.length;i++) { if (since[i].price < since[minI].price) minI=i; if (since[i].price > since[maxI].price) maxI=i; } span = Math.abs(maxI - minI) + 1; }`（严格 `<`/`>` 平手取先出现）
   - `ticks = 0; if (state._blockTickCountAll) { for ([blk,c] of _blockTickCountAll) { b=Number(blk); if (Number.isFinite(b) && b >= anchor && Number.isFinite(c)) ticks += c; } }`
   - `tps = (ageSec !== null && ageSec > 0) ? parseFloat((ticks / ageSec).toFixed(3)) : null;`
   - `buySince = 0; for ([blk,buy] of buyMap) { b=Number(blk); v=Number(buy); if (Number.isFinite(b) && b >= anchor && Number.isFinite(v)) buySince += v; }`（**不过滤 v<=0/负数也计入**；anchor 块自身包含；Map 顺序累加）
   - 写 out（`tag==='05'` 写 `…05`，否则 `…08`）：
     - `tokenAgeSecSinceFirstBigBuyXX = ageSec`
     - `tradedBlkCountSinceFirstBigBuyXX = since.length`（**即使 anchor 无 firstTs 仍输出链计数**）
     - `tradesPerSecSinceFirstBigBuyXX = tps`
     - `minMaxBlockSpanSinceFirstBigBuyXX = span`
     - `launchToFirstBigBuyXXSec = launchSec`
     - `buyVolumeBnbSinceFirstBigBuyXX = parseFloat(buySince.toFixed(4))`
7. `fill('05', a05); fill('08', a08); return out;`（anchor 不存在的那套保持全 null；存在但 firstTs 缺则 age/launch/tps null、其余按上式）。

### 7.5 当前块 / 前块 / 峰值读点

已在 §6.8 给出全部公式。关键调用点：`_curBlockPriceFactors`/`_curBlockSellBundleDump`（L10440–10447 / 子集 L9721–9727）；`_prevBlockPriceFactors`/`_peakMcapFactor`（L10453–10459 / 子集 L9730–9735）。T4e 与 T4b 的 `_curBlock/_curBlockClose/...` 无关；只读 `_blkCur/_prevClosedBlkClose/_prevBlockStat/_sellStreakBlocks/_relHighestPriceBnb/_entrySmallSellBlocks/_walletFirstBuyBlock`。`peakMcapBnb` 依赖 T4c `_relHighestPriceBnb`（未实现时保持 0→null 或 patch 测试）。

### 7.6 块级其他读点

#### 7.6.1 `blockLiquidityMedBnb/Cv`（L10411–10425；二者在 `_SUBSET_FAST_KEY_LIST`，T4i 子集读点须同式）
- `if ((_needAny(['blockLiquidityMedBnb','blockLiquidityCv'])) && state._blockLiqMap && state._blockLiqMap.size > 0)`：
  - `_liqVals = [..._blockLiqMap.values()]`（Map 插入序）；`_liqSorted = _liqVals.slice().sort((a,b)=>a-b)`；`_blockLiquidityMedBnb = parseFloat(_liqSorted[Math.floor(_liqSorted.length/2)].toFixed(4))`（升序上中位）
  - 若 `_liqVals.length >= 2`：`_liqMean = _liqVals.reduce((s,v)=>s+v,0) / _liqVals.length`（Map 插入序求和）；若 `_liqMean > 0`：`_sq = Σ(v-_liqMean)^2`（同插入序）；`_blockLiquidityCv = parseFloat((Math.sqrt(_sq/_liqVals.length)/_liqMean).toFixed(3))`；否则 null。
- 空/无 map → 两键 null；单块 → med=该块额（toFixed4），CV null。
- 调用由单个 `_needAny(['blockLiquidityMedBnb','blockLiquidityCv'])` 门控：**请求任一即同时计算并输出两键真值**（两键都未请求才 null/null）；完整路径 true；子集 fast list 含两者 → 需同式实现；T4i 对照。

#### 7.6.2 `singleSellerBlockSellBnb`（L10426–10433）
- `if (_needAny(['singleSellerBlockSellBnb']) && _sellBlockMap && _sellBlockMap.size > 0)`：`_soloSell=0; for (_se of values) if (_se.wallets.size === 1) _soloSell += _se.bnb; parseFloat(_soloSell.toFixed(4))`；否则（map null/空/未 need）0（有证据零值）。
- 注意 null-wallet 卖行计入 `_se.bnb` 但不入 `wallets`；同块含 null-wallet 卖 + 1 个真钱包卖 → size 1 → **两笔金额都计**（§8.7 块103：0.5+0.25=0.75 → 合计 1.45）；只 null-wallet 卖块 size0 不计；`_sellBlockMap` 仅收 `!isBuy && bnbAmount > 0 && blockNumber !== null`（无 wallet/尘门）。

#### 7.6.3 `blockGapLe1Pct16/64`（L11193–11203）
- 完整路径/子集直接读 `state._blockGapRing`（T4b 写，Vec<number>，≤64，gaps `Math.max(0,bn-last)`）：
  - `blockGapLe1Pct64 = state._blockGapRing.length >= 2 ? parseFloat((100 * state._blockGapRing.reduce((acc,g)=>acc+(g<=1?1:0),0) / state._blockGapRing.length).toFixed(2)) : null`
  - `blockGapLe1Pct16 = state._blockGapRing.length >= 2 ? parseFloat((100 * state._blockGapRing.slice(-16).reduce(...)/(state._blockGapRing.slice(-16).length)).toFixed(2)) : null`
  - `g<=1` 含 0/1；负已在写点钳 0；长度<2（空/1）→ null；16 窗取末尾 16（不足取全部）。
- 子集实现须同式（`_buildSubsetFactorMap` L9445–9453）。

#### 7.6.4 `sbEqBnbPairCount/SellSharePct`（L10581–10584）
- `sbEqBnbPairCount = state._sbEqBnbPairCount || 0`（整数）
- `sbEqBnbPairSellSharePct = (state._sbEqBnbSellCount || 0) > 0 ? parseFloat((100 * sbEqBnbPairCount / state._sbEqBnbSellCount).toFixed(2)) : null`
- 写点见 §6.1；空态 0/null（无卖单 fail-open/null，有卖未配 share=0）。

#### 7.6.5 `exactRoundTripWalletSharePct/SellSharePct/crossWalletExactSellCount`（L10572–10579）
- `exactRoundTripWalletSharePct = state._buyerAddresses.size > 0 ? parseFloat((100 * state._rtWalletExactCount / state._buyerAddresses.size).toFixed(2)) : null`
- `exactRoundTripSellSharePct = state._rtTotalSells > 0 ? parseFloat((100 * state._rtExactSellCount / state._rtTotalSells).toFixed(2)) : null`
- `crossWalletExactSellCount = state._rtCrossExactSellCount`（原值整数，无舍入）
- 分母口径：`_buyerAddresses` 全史买入钱包（T4a；walletAddr 真值，买行不论 tokenAmount）；`_rtTotalSells` 仅 `_roundTripNoteTick` 调入的卖行（walletAddr && tokenAmount>0；block 无关）；`_rtWalletExactCount` 望远镜收敛数；`_rtExactSellCount`/cross 写点见 §6.2。

#### 7.6.6 `entryBundleBuyClusters/entryBundlePairGapSec`（L11610–11613）
- `entryBundleBuyClusters = state._entryBundleBuyClusters || 0`
- `entryBundlePairGapSec = state._entryBundlePairMinGapSec == null ? null : parseFloat(state._entryBundlePairMinGapSec.toFixed(2))`
- 写点见 §6.4；簇计数单调（revertEntryAnchors 清零）；不足两簇 gap null。

#### 7.6.7 块表/买额读点（完整路径 L10460–10571, 11204–11233, 11539–11580）
- `bundleBlockDensityPct` 与 `bundle2WalletBnbSharePct/WinPct/Win32Pct`：见 §6.3。
- `maxBlockBuyBnb = state._maxBlockBuyBnb > 0 ? parseFloat(state._maxBlockBuyBnb.toFixed(4)) : 0`
- `top2BlockBuyBnb = state._maxBlockBuyBnb > 0 ? parseFloat((state._maxBlockBuyBnb + (state._secondBlockBuyBnb || 0)).toFixed(4)) : 0`
- `bundle4WalletBuyerSharePct = state._buyerAddresses.size > 0 ? parseFloat((100 * state._multiWalletBlockBuyers.size / state._buyerAddresses.size).toFixed(2)) : null`
- `bundle4WalletPerWalletMedianBnb`：收集 `_blockBuyWalletBnbAll` 中内层 `size >= 4` 的所有值（Map 插入序），若非空排序升序，`mid=length>>1`（偶数取中间两数均值），`parseFloat(med.toFixed(4))`；否则 null。`_need` 门控（完整 path true）。
- `smallBundle5WalletBuyerSharePct = state._buyerAddresses.size > 0 ? parseFloat((100 * (state._smallBundle5WalletBlockCount ? state._smallBundle5WalletBlockCount.size : 0) / state._buyerAddresses.size).toFixed(2)) : null`。
- `maxSingleBuyTickBnb = parseFloat((Number(state._maxSingleBuyTickBnb) || 0).toFixed(4))`。
- `microBundleBlockCount/Streak`：`if (_needAny(['microBundleBlockStreak','microBundleBlockCount']))`：遍历 `[_mbn, _mwMap] of _blockBuyWalletBnbAll`：`if (_mwMap.size < 6) continue; const _mvals=[..._mwMap.values()].sort((a,b)=>a-b); _mmid=_mvals.length>>1; _mmed = len%2===1 ? _mvals[_mmid] : (_mvals[_mmid-1]+_mvals[_mmid])/2; if (_mmed <= 0.08) _microBns.push(Number(_mbn));` → `_microBns.sort((a,b)=>a-b)`；`count=len`；遍历算 longest run（`bn - prev === 1`，严格差 1；首个 run=1；空 count=0/streak=0）；不满足 needAny 时默认 0/0。
  - 注意 `_mvals` 必须至少 6（`size>=6`）；median 偶数均值；阈值 `<=0.08`；块号升序比较（NaN 键排序会怪；typed i64）。
- `buyAmountCoreCount/Ratio`：`if (_needAny(['buyAmountCoreCount','buyAmountCoreRatio']))`：`baVals = _buyAmountsAll.filter(v => v >= 0.01)`；若空 count=0/ratio=null；否则 `sort((a,b)=>a-b)`；median（同奇偶规则）；`coreLo = med * 0.5`；遍历 `baVals`（已排序）：`if (v < coreLo) continue; count++; min=Math.min(min,v); max=Math.max(max,v);`；`if (count >= 2 && min > 0) ratio = parseFloat((max/min).toFixed(2)) else null`。
- `bundle4Wallet...`/`smallBundle5`/`maxSingle` 在完整路径 L10461–10471 **无条件计算**（无 `_need` 外门）；`micro`/`buyAmountCore` 有 `_needAny` 默认 0/null；`bundle4WalletPerWalletMedianBnb` 有 `_need` 默认 null；`maxSingle` 无条件。

#### 7.6.8 首块字段与外部分母
- `_firstBlockBuyMaxWalletBnb` 读 `_firstBlockBuyerBnb`（§6.10.10）；`_firstBlockBuyTotalBnb` 读 `_firstBlockBuyBnbAmount`（T4a L2628；首块内买 BNB）；`_firstBlockBuySupplyPct` 读 `_firstBlockBuyTokens`（T4a L2625；首块内买 token；`Number(tokenAmount)||0`）；`firstBlockBuyShare` 读 `_firstBlockBuyBnb`（T4a L2618，`_firstBuyAt` 起 `ts-_firstBuyAt < firstBlockWindowMs` 全部买），前提 `_firstBuyAt !== null && now-_firstBuyAt >= firstBlockWindowMs && totalBuyBnb > 0`（`>=` 恰等出值；分母 totalBuyBnb）。`firstBlockBuyAmountSharePct` 用 `_firstBlockBuyBnbAmount`（首块）÷ `totalBuyBnb`（全史）×100。
- `firstBlockRiseFromLaunchPct`：`_wfLaunch = _floorLaunchPriceBnb(_perTokenLaunch(state), state._minRelPriceBnb || state._firstBuyPriceBnb) ?? state._relFirstPriceBnb`；`_firstBlockLastRelPriceBnb > 0 && _wfLaunch > 0` 时 `parseFloat((100 * (_firstBlockLastRelPriceBnb / _wfLaunch - 1)).toFixed(2))` 否则 null（`_floorLaunchPriceBnb` 见 richer-core launch_price；未知平台 null 回落 `_relFirstPriceBnb`，可能 0→null）。
- `launchToFirstBigBuyXXSec` 用 `state.firstTickAt`（T4a 首 tick 锚）非 `createdAtMs`；`age` 用 `now`。

### 7.7 首块 6 键补充（已在上节；此处列边界）
- `firstBlockBuyShare`：**精确条件 `_firstBuyAt !== null && now - _firstBuyAt >= firstBlockWindowMs && totalBuyBnb > 0`**；不满足（含 `_firstBuyAt` null / 窗口未到 / `totalBuyBnb <= 0`）→ null；满足时返回 `_firstBlockBuyBnb / totalBuyBnb`（**原始比值不四舍五入**，可为 0）。注意买 tick `bnb=0` 仍可建立 `_firstBuyAt`，窗外买使 `totalBuyBnb>0` 而窗内买额 0 时输出 **0** 而非 null。`firstBlockWindowMs` 可通过 factorParams 覆盖（默认 3000；恰等 `>=` 出值；`<` 累加）。
- `firstBlockBuySupplyPct`：`totalSupply <=0` 或 `firstBlockNumber === null` → null；`0` 买入量 → 0。
- `firstBlockRiseFromLaunchPct`：首块无可靠价（`_firstBlockLastRelPriceBnb=0`）→ null；锚 `<=0` → null；滚动最低低于常量时锚下移（`floor = min(const, minRel||firstBuy)`）。
- `firstBlockBuyAmountSharePct`：`firstBlockNumber===null` 或 `totalBuyBnb<=0` → null；首块无买 → 0。
- `firstBlockBuyTotalBnb`：`firstBlockNumber===null` → null；首块无买 → 0（`toFixed(4)`）。
- `firstBlockBuyMaxWalletBnb`：`_firstBlockBuyerBnb` 空/全负（max<0）→ null；有 0 → 0；`toFixed(4)`。

### 7.8 81 键逐键表（类型 / 空态默认 / 公式 / 读写点 / 依赖）

> 编号与 §1.1 一致；默认=空态实测（§8.1）。读点在完整 `_buildFactorMap`（`_need=true`），写点见 §5/§6；`[]` 表示依赖其它切片。

| # | 键 | 类型 / 默认 | 公式（精确分支见 §） | 读 / 写点；依赖 |
|---:|---|---|---|---|
| 1 | `launchBigBuyBnb` | num / 0 | §7.3 步4 `parseFloat(bigBuySum.toFixed(4))`（T172 eqGroups+0.19） | 读 `_launchBundleFactors`；写 `_launchFirstBuys/_launchWalletBuys`（T4e）；dep `earlyUniformDustBnb` |
| 2 | `launchBundleClusterSharePct` | num / 0 | §7.3 步5 `Math.round(best.c.bnb/_launchBuyBnb*100*10)/10`（`_launchBuyBnb<=0`→0） | 同上；写 `_launchBuyBnb/_launchFirstBuys`（T4e） |
| 3 | `launchBundleClusterSize` | int / 0 | §7.3 步5 best block `n`（sized 首买行数） | 同上 |
| 4 | `launchBundleWaveMaxBnb` | num / 0 | §7.3 步9 前两波块 `parseFloat(Math.max(bnb).toFixed(4))`；waveBlocks<2→0 | 读 `_launchBlockBuys/_launchWalletBuys`；写 T4e |
| 5 | `launchBundleWaveMaxWalletBnb` | num / 0 | §7.3 步9 前两波块 `parseFloat(Math.max(maxWallet).toFixed(4))` | 同上 |
| 6 | `launchBundleWaveMinWallets` | int / 0 | §7.3 步9 前两波块 `Math.min(n)`；<2 波→0 | 同上 |
| 7 | `launchBuyBundleDominancePct` | num / 0 | §7.3 步9 `_launchBuyBnb>0 ? Math.round(waveBnb/_launchBuyBnb*100*10)/10 : 0` | 同上；dep `_launchBuyBnb` |
| 8 | `launchBuyBundleWaves` | int / 0 | §7.3 步9 块 n>=5 的块数 | 读 `_launchBlockBuys/_launchWalletBuys` |
| 9 | `launchEqualClusterBnb` | num / 0 | §7.3 步6 eqN>=3 ? `parseFloat(eqBnb.toFixed(4))` : 0 | 读 `_launchFirstBuys` |
| 10 | `launchEqualClusterWallets` | int / 0 | §7.3 步6 eqN（<3 归 0） | 同上 |
| 11 | `launchFirstBlockWallets` | int / 0 | §7.3 步7 f0（sized rows blk===firstBlockNumber；fb null→0） | 读 `_launchFirstBuys/_launchWalletBuys`；dep T4a `firstBlockNumber` |
| 12 | `launchFirstSecondBuyBnb` | num / 0 | §7.3 步10 首时点块 `_launchBlockBuys` 买额和 `toFixed(4)`；fb/fbTs 缺→0 | 读 `_launchBlkFirstTs/_launchBlockBuys` |
| 13 | `launchFirstWaveWallets` | int / 0 | §7.3 步7 f0+fNext（blk>fb 且 blk firstTs−fbTs<=2000） | 读 `_launchFirstBuys/_launchBlkFirstTs` |
| 14 | `launchPostFirstSecondMaxWalletBuyBnb` | num / 0 | §7.3 步10 首时点外钱包累计买入 max `toFixed(4)`；无→0 | 读 `_launchWalletBuys/_launchFirstBuys/_launchBlkFirstTs` |
| 15 | `launchSellBundleClusterSize` | int / 0 | §7.3 步8 各块 `_launchBlockSellWallets` 中累计卖>=sellDust 钱包数 max | 读 `_launchBlockSellWallets/_launchWalletSells`；写 T4e |
| 16 | `bundle2WalletBnbSharePct` | num\|null / null | §6.3 `_totalBuyBlockBnb>0 ? parseFloat((100*_bundle2WalletBnb/_totalBuyBlockBnb).toFixed(2)) : null` | 写 `_buyBlockApply`（T4e）；读 L11218 |
| 17 | `bundle2WalletBnbShareWin32Pct` | num\|null / null | §6.3 `_buyBlockWinSharePct(state,32)` | 读 `_buyBlockWinRing/_buyBlocks`（T4e） |
| 18 | `bundle2WalletBnbShareWinPct` | num\|null / null | §6.3 `_buyBlockWinSharePct(state,16)` | 同上 |
| 19 | `bundle4WalletBuyerSharePct` | num\|null / null | §7.6.7 `_buyerAddresses.size>0 ? parseFloat((100*_multiWalletBlockBuyers.size/_buyerAddresses.size).toFixed(2)) : null` | 写 `_blockBuyWalletsAll`（T4e）；dep T4a `_buyerAddresses` |
| 20 | `bundle4WalletPerWalletMedianBnb` | num\|null / null | §7.6.7 所有 `_blockBuyWalletBnbAll` map.size>=4 值排序中位 `toFixed(4)`；无→null | 写 T4e |
| 21 | `bundleBlockDensityPct` | num\|null / null | §6.3 `_buyBlockCount>=4 ? parseFloat((100*_bundleBlockCount/_buyBlockCount).toFixed(2)) : null` | 写 `_buyBlockApply`（T4e） |
| 22 | `bundleClusterAmountRatio` | num / 0 | §7.1 步7 size>=2 && min>0 ? max/min（raw）:0 | 读 `_bundleEvents`（T4e 写）；dep `bundleWinMs` |
| 23 | `bundleClusterEvenGap` | int / 0 | §7.1 步8 size>=2、li 全非空、相邻差与首差全等→1 否则0（size2→1） | 同上 |
| 24 | `bundleClusterHoldCircPct` | num / 0 | §7.1 步11 `Math.round(maxAllBlkHold/circDen*100*10)/10`（hold>0&&circDen>0 else0） | 读 `_blockBuyWalletsAll/_walletNetTokens/_circTokens`；dep T4a `_circTokens/_walletNetTokens` |
| 25 | `bundleClusterSameTrader` | num / 0 | §7.1 步9 size>=1 `Math.round(mode/size*100*10)/10`（trader raw/null 同键） | 读 `_bundleEvents` |
| 26 | `bundleClusterSharePct` | num / 0 | §7.1 步5–6 `Math.round(best.c.bnb/winBuyBnb*100*10)/10`（winBuyBnb>0 else0） | 读 `_bundleEvents/_activityEvents`（dep T4b 写 `_activityEvents`） |
| 27 | `bundleClusterSize` | int / 0 | §7.1 步2–6 best block rows 数（窗口内首买钱包去重） | 写 `_bundleEvents`（T4e）；dep `bundleWinMs` |
| 28 | `maxBlockBuyBnb` | num / 0 | §7.6.7 `_maxBlockBuyBnb>0 ? parseFloat(toFixed(4)) : 0` | 写 `_maxBlockBuyBnb`（T4e） |
| 29 | `top2BlockBuyBnb` | num / 0 | §7.6.7 `_maxBlockBuyBnb>0 ? parseFloat((_maxBlockBuyBnb+(_secondBlockBuyBnb||0)).toFixed(4)) : 0` | 同上 |
| 30 | `evenClusterGroups` | int / 0 | §7.1 步12 `_evenBuyBuckets` 桶 size>=3 个数 | 读 `_evenBuyBuckets`（**T4d 写点**；T4e 只读） |
| 31 | `evenClusterHoldCircPct` | num / 0 | §7.1 步12 合格桶并集正净持仓和 `Math.round(x/circDen*100*10)/10`（>0 else0） | 读 `_evenBuyBuckets/_walletNetTokens` |
| 32 | `evenClusterWallets` | int / 0 | §7.1 步12 合格桶钱包并集 size（无→0） | 同上 |
| 33 | `top2BundleClusterHoldCircPct` | num / 0 | §7.1 步11 top1+top2 并集去重正净和 / circDen ×100，`Math.round(*10)/10`（>0 else0） | 读 `_blockBuyWalletsAll/_walletNetTokens` |
| 34 | `top3BundleClusterHoldCircPct` | num / 0 | §7.1 步11 top1+top2+top3 并集去重（含 `_top2Ws` null 守卫） | 同上 |
| 35 | `firstBlockBuyAmountSharePct` | num\|null / null | §7.7 `firstBlockNumber!==null && totalBuyBnb>0 ? parseFloat((100*_firstBlockBuyBnbAmount/totalBuyBnb).toFixed(2)) : null` | 读 T4a `_firstBlockBuyBnbAmount/totalBuyBnb` |
| 36 | `firstBlockBuyMaxWalletBnb` | num\|null / null | §6.10.10 max `_firstBlockBuyerBnb`；max>=0→`parseFloat(toFixed(4))` else null | 写 T4f `_firstBlockBuyerBnb`（§6.10.10） |
| 37 | `firstBlockBuyShare` | num\|null / null | §7.7 `_firstBuyAt!==null && now-_firstBuyAt>=firstBlockWindowMs && totalBuyBnb>0 ? _firstBlockBuyBnb/totalBuyBnb : null` | 读 T4a；dep now/fp.firstBlockWindowMs |
| 38 | `firstBlockBuySupplyPct` | num\|null / null | §7.7 `totalSupply>0 && firstBlockNumber!==null ? parseFloat((_firstBlockBuyTokens/totalSupply*100).toFixed(4)) : null` | 读 T4a `_firstBlockBuyTokens/firstBlockNumber/totalSupply` |
| 39 | `firstBlockBuyTotalBnb` | num\|null / null | §7.7 `firstBlockNumber!==null ? parseFloat((_firstBlockBuyBnbAmount||0).toFixed(4)) : null` | 读 T4a |
| 40 | `firstBlockRiseFromLaunchPct` | num\|null / null | §7.7 `_firstBlockLastRelPriceBnb>0 && _wfLaunch>0 ? parseFloat((100*(last/_wfLaunch-1)).toFixed(2)) : null`；`_wfLaunch=floor(_perTokenLaunch,_minRelPriceBnb||_firstBuyPriceBnb)??_relFirstPriceBnb` | 读 T4a/T4c/launch_price |
| 41 | `microBundleBlockCount` | int / 0 | §7.6.7 `_blockBuyWalletBnbAll` size>=6 且 median<=0.08 的块数 | 写 T4e；读 L10519–10539 |
| 42 | `microBundleBlockStreak` | int / 0 | §7.6.7 上述块号升序最长严格差 1 连续数 | 同上 |
| 43 | `smallBundle5WalletBuyerSharePct` | num\|null / null | §6.6 `_buyerAddresses.size>0 ? parseFloat((100*(_smallBundle5WalletBlockCount?size:0)/buyers).toFixed(2)) : null` | 写 `_trackSmallBundle5Block`（T4e）；dep T4a buyers |
| 44 | `maxSingleBuyTickBnb` | num / 0 | §7.6.7 `parseFloat((Number(_maxSingleBuyTickBnb)||0).toFixed(4))` | 写 L3687（T4e） |
| 45 | `singleSellerBlockSellBnb` | num / 0 | §7.6.2 `_sellBlockMap` 中 wallets.size===1 块的 bnb 和 `toFixed(4)`（无→0） | 写 `_sellBlockMap`（T4e）；needAny 门 |
| 46 | `sbEqBnbPairCount` | int / 0 | §7.6.4 `_sbEqBnbPairCount||0` | 写 `_noteSameBlockEqBnbPair`（T4e） |
| 47 | `sbEqBnbPairSellSharePct` | num\|null / null | §7.6.4 `_sbEqBnbSellCount>0 ? parseFloat((100*pair/sellCount).toFixed(2)) : null` | 同上 |
| 48 | `exactRoundTripSellSharePct` | num\|null / null | §7.6.5 `_rtTotalSells>0 ? parseFloat((100*_rtExactSellCount/_rtTotalSells).toFixed(2)) : null` | 写 `_roundTripNoteTick`（T4e） |
| 49 | `exactRoundTripWalletSharePct` | num\|null / null | §7.6.5 `_buyerAddresses.size>0 ? parseFloat((100*_rtWalletExactCount/_buyerAddresses.size).toFixed(2)) : null` | 写 `_roundTripNoteTick`；dep T4a buyers |
| 50 | `crossWalletExactSellCount` | int / 0 | §7.6.5 `_rtCrossExactSellCount` | 写 `_roundTripNoteTick`（T4e） |
| 51 | `entryBundleBuyClusters` | int / 0 | §7.6.6 `_entryBundleBuyClusters||0` | 写 `_bundleEvalBlock`（T4e）；dep T4f `_bundleCountingSince` |
| 52 | `entryBundlePairGapSec` | num\|null / null | §7.6.6 `_entryBundlePairMinGapSec==null ? null : parseFloat(toFixed(2))` | 同上 |
| 53 | `buyAmountCoreCount` | int / 0 | §7.6.7 `_buyAmountsAll` 中 >=0.01 的 median×0.5 以上笔数（无去尘→0） | 写 `_buyAmountsAll`（T4e）；needAny 门 |
| 54 | `buyAmountCoreRatio` | num\|null / null | §7.6.7 核心带 >=2 && min>0 ? parseFloat((max/min).toFixed(2)) : null | 同上 |
| 55 | `bundledAvgTradeBnb300` | num / 0 | §7.2 `Number((winBuyBnb/effBuyers).toFixed(4))` | 读 T4d `_slowDevBuyRing`；dep now/fp.slowDevAvgWinMs |
| 56 | `bundledEffBuyers300` | int / 1 | §7.2 `Math.max(nBuyers-bundleWallets.size+bundleEntities,1)` | 同上 |
| 57 | `buyVolumeBnbSinceFirstBigBuy05` | num\|null / null | §7.4 anchor05 存在 ? `parseFloat(buySince.toFixed(4))` : null | 读 `_blockBuyBnbAll`（T4e）；dep `_tradedBlockPrices/_blockFirstTsAll/_blockTickCountAll` |
| 58 | `buyVolumeBnbSinceFirstBigBuy08` | num\|null / null | §7.4 anchor08 同式 | 同上 |
| 59 | `tokenAgeSecSinceFirstBigBuy05` | num\|null / null | §7.4 anchor05 有 firstTs ? `parseFloat(Math.max(0,(now-firstTs)/1000).toFixed(2))` : null | 同上；dep now |
| 60 | `tokenAgeSecSinceFirstBigBuy08` | num\|null / null | §7.4 anchor08 同式 | 同上 |
| 61 | `tradedBlkCountSinceFirstBigBuy05` | int\|null / null | §7.4 anchor05 存在 ? `chain.filter(blockNumber>=anchor).length` : null（anchor 缺→null；链无→0） | 读 T4a `_tradedBlockPrices`（只在完整 factors 需要时） |
| 62 | `tradedBlkCountSinceFirstBigBuy08` | int\|null / null | §7.4 anchor08 同式 | 同上 |
| 63 | `tradesPerSecSinceFirstBigBuy05` | num\|null / null | §7.4 anchor05 有 firstTs 且 ageSec>0 ? `parseFloat((ticks/ageSec).toFixed(3))` : null | 读 `_blockTickCountAll/_blockFirstTsAll`；dep now |
| 64 | `tradesPerSecSinceFirstBigBuy08` | num\|null / null | §7.4 anchor08 同式 | 同上 |
| 65 | `minMaxBlockSpanSinceFirstBigBuy05` | int\|null / null | §7.4 anchor05 `since.length>=2 ? abs(maxPriceIdx-minPriceIdx)+1 : null` | 读 T4a `_tradedBlockPrices` |
| 66 | `minMaxBlockSpanSinceFirstBigBuy08` | int\|null / null | §7.4 anchor08 同式 | 同上 |
| 67 | `launchToFirstBigBuy05Sec` | num\|null / null | §7.4 anchor05 有 firstTs 且 firstTickAt 非 null ? `parseFloat(Math.max(0,(firstTs-firstTickAt)/1000).toFixed(2))` : null | 读 `_blockFirstTsAll/firstTickAt`（T4a） |
| 68 | `launchToFirstBigBuy08Sec` | num\|null / null | §7.4 anchor08 同式 | 同上 |
| 69 | `curBlockBuyBnb` | num\|null / null | §6.8 无 cur→null；否则 `parseFloat(cur.buyBnb.toFixed(4))` | 写 `_blkCur`（T4e 价格段） |
| 70 | `curBlockChgPct` | num\|null / null | §6.8 `cur && prev>0 && relClose 非 null ? parseFloat(((relClose/prev-1)*100).toFixed(2)) : null` | 读 `_blkCur/_prevClosedBlkClose` |
| 71 | `curBlockSellBundleDump` | int 0/1\|null / null | §6.7.2 无 cur→null；无 entry/空→0；exact/loose→1 否则0；恒 number | 读 `_blkCur/_entrySmallSellBlocks/_walletFirstBuyBlock`（T4e 写） |
| 72 | `curBlockSellSharePct` | num\|null / null | §6.8 无 cur→null；total>0 ? `parseFloat((100*sell/total).toFixed(2))` : null | 读 `_blkCur` |
| 73 | `curBlockTotalBnb` | num\|null / null | §6.8 无 cur→null；否则 `parseFloat((buyBnb+sellBnb).toFixed(4))` | 同上 |
| 74 | `peakMcapBnb` | num\|null / null | §6.8 `_relHighestPriceBnb>0 && totalSupply>0 ? parseFloat((_relHighestPriceBnb*totalSupply).toFixed(4)) : null` | 读 T4c `_relHighestPriceBnb`（T4c 写）+ T4a supply |
| 75 | `prevBlockChgPct` | num\|null / null | §6.8 `_prevBlockStat ? st.chgPct : null` | 读 `_prevBlockStat`（T4e 价格段写） |
| 76 | `prevBlockSellSharePct` | num\|null / null | §6.8 `_prevBlockStat ? st.sellSharePct : null` | 同上 |
| 77 | `sellStreakBlocks` | int / 0 | §6.8 `state._sellStreakBlocks ?? 0` | 读 `_sellStreakBlocks`（T4e 写） |
| 78 | `blockGapLe1Pct16` | num\|null / null | §7.6.3 `_blockGapRing.length>=2 ? parseFloat((100*count_le1(slice(-16))/slice_len).toFixed(2)) : null` | 读 T4b `_blockGapRing`；dep T4b 写 |
| 79 | `blockGapLe1Pct64` | num\|null / null | §7.6.3 `_blockGapRing.length>=2 ? parseFloat((100*count_le1(all)/len).toFixed(2)) : null` | 同上 |
| 80 | `blockLiquidityCv` | num\|null / null | §7.6.1 `_blockLiqMap` size>=2 且 mean>0 ? `parseFloat((sqrt(Σ(v-mean)^2/n)/mean).toFixed(3))` : null | 写 `_blockLiqMap`（T4e 价格段） |
| 81 | `blockLiquidityMedBnb` | num\|null / null | §7.6.1 `_blockLiqMap` 非空 ? `parseFloat(sorted[floor(n/2)].toFixed(4))` : null | 同上 |

> 说明：表中 `num` = JS number；`int` = 整数（Rust i64 转 f64 输出）；`\|null` 均按 JS 原样。所有 81 键在完整 `_buildFactorMap` 输出中 `hasOwnProperty` 为真（空态实测 §8.1）。`maxBlockBuyCircPct`（T4d）与 `maxBlockBuyWallets/postSweepMedBlockBuyBnb`（T4d）、`secSinceEntrySmallSellBundle/entrySmallSellBundleWallets`（T4f）不属此 81 表。

### 7.9 `_buildFactorMap` 集成 / neededKeys / 子集（T4i 对照）

#### 7.9.1 完整路径（`_neededKeys=null`，`_need/_needAny` 恒 true）
- 顺序（JS 行号）：`_circDen` 计算先于 bundle（L10068–10072 → bundle L10075–10102）；`bundledAvg` L10105–10106；`launch` L10109–10110；`_sweep` L10403–10405（T4d 键 + T4d helper）；`curBlock` 局部 L10440–10447；prev/peak L10453–10459；bundle4/small/maxSingle L10461–10471；firstBlockBuyTotal/MaxWallet L10488–10498；bundle4Median L10502–10514；micro L10519–10539；buyAmountCore L10545–10571；exact/sbEq L10572–10584；firstBlockRise/AmountShare L10382–10392；字面量发射 L11176–11329、11515–11580、11610–11613；firstBigBuy 循环 L11806–11810。T4e 读点全部纯读，无状态推进副作用。完整路径 `maxBlockBuyCircPct` 的 12th 值由 T4d helper 计算（T4e 不内联公式）。
- 字面量关键调用：`bundle` IIFE 在 L10075–10102（`_neededKeys` 为 null 时直接 `_bundleClusterFactors`；T4e 只承担 11 键，第 12 键走 T4d helper）；`bundle.bundleClusterSize…` 在 L11269–11291（含 T4d `maxBlockBuyCircPct` L11274）；`bundledAvg` 在 L11182–11183；`launch.*` L11295–11329；curBlock 5 键 L11241–11245；peak/prev/sellStreak L11246–11249；singleSeller L11252；blockLiquidity L11238–11239；blockGap L11193–11203（无条件读 `_blockGapRing`）；bundleBlockDensity/bundle2 L11209–11224；maxBlockBuyBnb/top2 L11228–11233；bundle4/small/maxSingle L11543–11554；firstBlock 6 键 L11516–11533；micro/buyAmountCore L11559–11567；exactRoundTrip/sbEqBnb L11574–11580；entryBundle L11611–11613；firstBigBuy 循环 L11809。
- **未请求占位**：完整路径无未请求；所有 81 键真实值。
#### 7.9.2 `_buildFactorMap(state, now, {neededKeys})` 慢路径行为（T4i 对照）

| 组 | neededKeys 慢路径行为（实测 `neededKeys:['age']` 空态 → 69 键在场、12 absent，§8.17） |
|---|---|
| `_BUNDLE_CLUSTER_FACTOR_KEYS` 12（T4e 11 + T4d `maxBlockBuyCircPct`） | 若 `_neededKeys` 不含任何 bundle 键且不含 `maxBlockBuyCircPct` → JS 字面量 12 键全 0（`_BUNDLE_CLUSTER_ZERO` 占位）；若含 `maxBlockBuyCircPct` 而不含 11 bundle 键 → 由 **T4d helper `max_block_buy_circ_pct`** 特算该键、11 个 T4e 键 0；若含任一 bundle 键 → T4e 11 键满算并全输出真值（即使只请求其一；T4d `maxBlockBuyCircPct` 按 JS 同时由 T4d helper 填充，T4e 不复制公式） |
| `_LAUNCH_BUNDLE_FACTOR_KEYS` 15 | `_needAny(launch keys)` true → 满算并 15 键全真值；否则 `_LAUNCH_BUNDLE_ZERO` → 15 键全 0（始终在场） |
| `_BUNDLED_AVG_FACTOR_KEYS` 2 | 任一 need → `_bundledAvgTradeFactors` 真值；否则 `{winBuyBnb:0,effBuyers:1}` → 两键 0/1（始终在场） |
| `_CUR_BLOCK_FACTOR_KEYS` 5 | 任一 need → 调 `_curBlockPriceFactors`（各键仅按 `_need` 赋局部值；未请求键保持 null；`curBlockSellBundleDump` 仅 `_need` 调）；无任一 need → 5 键全 null（始终在场）；注意 `curBlock*` 局部在无 need 时默认 null |
| `_SELLPOINT_BLOCK_EXTRA_KEYS` 4 | 任一 need → `_prevBlockPriceFactors`、`_peakMcapFactor` 按 `_need` 赋；未请求保持 null/sellStreak 0；无 need 时 `peakMcapBnb=null, prev*=null, sellStreakBlocks=0`（始终在场） |
| `firstBigBuy 12` | 在字面量**之后**：`if (_needAny(_FIRST_BIG_BUY_FACTOR_KEYS)) for (k of keys) if (_need(k)) factors[k]=...` → 无任一 need → **12 键全部缺席**；仅请求部分 → 只有被请求键在场（其余缺席），非零/占位都不补 |
| `blockGapLe1Pct16/64`、`bundleBlockDensityPct`、`bundle2WalletBnbSharePct`、`maxBlockBuyBnb`、`top2BlockBuyBnb`、`bundle4WalletBuyerSharePct`、`smallBundle5WalletBuyerSharePct`、`maxSingleBuyTickBnb`、`exactRoundTrip*`、`crossWalletExactSellCount`、`sbEqBnbPairCount/SellSharePct`、`entryBundleBuyClusters/entryBundlePairGapSec` | 字面量内无条件表达式（无 `_need` 外门）→ 始终在场并按状态计算（空态默认值）；`bundle2WalletBnbShareWinPct/Win32Pct` 反而有 `_need` 门 → 未请求时输出 `null`（即使状态有值） |
| `blockLiquidityMedBnb/Cv` | **两键共用同一个 `_needAny(['blockLiquidityMedBnb','blockLiquidityCv'])` 门且字面量无条件发两值**：两键都未请求 → null/null；请求任一 → **两键均按状态计算并输出真值**（实测 2 块状态 `neededKeys:['blockLiquidityMedBnb']` → med=1、cv=0.429；只请求 Cv 同理会算出 med） |
| `singleSellerBlockSellBnb` | 单键 `_needAny(['singleSellerBlockSellBnb'])` 门 → 未请求时 0（仍发射） |
| `firstBlockBuyTotalBnb/MaxWalletBnb/RiseFromLaunchPct/AmountSharePct` | `_need` 门 → 未请求时 null（仍发射）；`firstBlockBuyShare/SupplyPct` 无 `_need` 门（始终计算） |
| `microBundle*`、`buyAmountCore*`、`bundle4WalletPerWalletMedianBnb` | `_needAny`/`_need` 门 → 未请求时 micro 0/0、core 0/null、median null（仍发射） |

- 空态慢路径实测：81 中 69 在场（69 个按上表默认/占位值），12 个 firstBigBuy 键缺席（列表见 §8.17）。

#### 7.9.3 子集快路径 `_buildSubsetFactorMap(state, now, requested, _effNeeded)`（T4i 归 T4i，但 T4e 须提供等价 helper/公式）
- 32 个 T4e 键在 `_SUBSET_FAST_KEY_LIST`（§4.3）；**`buildTriggerFactorMap(token, now, fastKeys32)` / `_buildSubsetFactorMap` 的返回对象只包含 requested 集合（实测恰 32 键，无额外键）**，不再套 81 键全在场断言；子集直接调用同一 helper（`_curBlockPriceFactors`/`_curBlockSellBundleDump`/`_prevBlockPriceFactors`/`_peakMcapFactor`/`_launchBundleFactors`/`_buyBlockWinSharePct`/`blockGap` 同式/`maxBlockBuyBnb/top2`/`entryBundle`/`firstBlock*`/`launch*` 等），与完整路径同键值 `Object.is` 全等（实测 32/32；T4i `_test_backtest_trigger_factor_subset` B4 覆盖部分 T4e 键；T4e 额外单测见 §11）。`neededKeys` 慢路径传入同 32 键时，返回对象含 JS 字面量占位（445 键），但 32 个请求键与子集/full `Object.is` 全等。
- `maxBlockBuyCircPct`（T4d 键）在子集走 L9595–9604 独立快算路径，**归 T4d/T4i 调用 T4d `max_block_buy_circ_pct` helper**；不在 T4e 32 键列表，T4e 不实现该公式。
- `blockLiquidity*` 在 fast list（两键同一 `_needAny` 门）；`singleSellerBlockSellBnb` 不在 fast list → 回落慢路径。
- 慢路径 `neededKeys` 请求 T4e 不在 fast list 的键（49 个）→ 回落 `_buildFactorMap({neededKeys})`（上表行为）；fixture 必须按 §12.1 模式记录（full / neededKeys / subset / mixed），不得对 neededKeys/subset 强制 81 键存在（B4）；mixed 同 fixture 多 op 按 op 名区分（§9.1/§12.1）。

### 7.10 `_circDen` 助手（T4d/T4e 共用；§1.3 依赖）

- 公式（JS L10068–10072；子集 L9589–9593）：
  ```js
  let _posNetSum = 0;
  for (const _v of state._walletNetTokens.values()) if (_v > 0) _posNetSum += _v;
  const _circDen = Math.max(state._circTokens, _posNetSum);
  ```
- 触发：完整路径由 `_needAny(_CIRC_DEN_FACTOR_KEYS)` 门控（`_neededKeys=null` 恒真；`_CIRC_DEN_FACTOR_KEYS` 含 `..._BUNDLE_CLUSTER_FACTOR_KEYS` 的 12 键、top1/top2、名单族等）；子集只对 `maxBlockBuyCircPct` 及名单环需要（`needAny(_CIRC_DEN_FACTOR_KEYS)` 会命中 bundle 12 键但子集未列它们 → 只算 maxBlockBuyCircPct 时也会走该 if，但只用 maxBlockBuyCircPct 分支）。
- 语义：单趟遍历 `_walletNetTokens` **Map 插入序**求和；`Math.max` 若 `_circTokens` 为 NaN？JS Math.max(NaN,x)=NaN；正常数值；`_posNetSum=0` 空 map；`_circTokens` 可负（仅卖/退款）→ 取 max。
- T4e `_bundleClusterFactors` 接收该值用于 11 键中的 hold/even 分母；T4d `max_block_buy_circ_pct(state, circ_den)` helper 接收同一 `circ_den` 计算 `maxBlockBuyCircPct`（含 JS 子集/快路径）；T4e 禁止复制该公式。`_circTokens` 写点 T4a 已实现。`_circDen` 不缓存（每 build 现算）。

---

## 8. 数值例与边界（Node 探针实测，基线 `093732b3`）

### 8.0 探针环境与命令

- 环境：仓库根目录，Node v23.4.0，零 DB 零网络；公共 helper `mk` 生成 tick（默认 `price_bnb=1e-8, price_usd=6e-6, token_amount=1e7, timestamp=T0+1000`，`T0=1700000000000`；`sender_address/trader_address` 默认 wallet）。
- 基线校验命令：
  ```bash
  git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/market-analysis/entry-small-sell-bundle-exit.js src/market-analysis/launch-price.js
  # 空（本 spec 写作时）
  node - <<'EOF'
  const fs=require('fs'),crypto=require('crypto');
  const plan=fs.readFileSync('docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md','utf8');
  const K=plan.match(/#### M1-T4e（81）\n`([^`]+)`/)[1].split(',').map(s=>s.trim());
  console.log(K.length, crypto.createHash('sha256').update([...K].sort().join('\n')).digest('hex'));
  EOF
  # 输出：81 c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72
  ```
- 完整探针脚本见 §8.18（P0–P16）与 §8.19（P17–P23），直接 `node - <<'EOF' ... EOF` 运行；以下每条标明 P 编号与实测输出。

### 8.1 空态默认（P1）

- 场景：`new FA({}).registerToken('0xt',{createdAtMs:T0,totalSupply:1e9})` → `buildFactorMap('0xt',T0+60000)`（无 tick）。
- 结果：`P1-default {"present":81,"z":38,"nul":42,"eff":1,"launch":0,"bundle2":null,"cur":null,"gap":null}`；完整 38 零 / 42 null 清单见 §2.3（与 §7.8 逐键默认一致）；唯一 1 值为 `bundledEffBuyers300=1`。

### 8.2 bundleCluster / evenCluster（P2/P3）

- 场景 P2：`factorParams.bundleWinMs=10000`；tick：块 100 w1 0.3 li1（trader=w1）、块 100 w2 0.2 li2（trader=w2）、块 101 w3 0.1 li3（trader=w3）；`now=T0+2500`。
- 结果：`bundleClusterSize=2, bundleClusterSharePct=83.3, bundleClusterAmountRatio=1.4999999999999998, bundleClusterEvenGap=1, bundleClusterSameTrader=50, maxBlockBuyCircPct=66.7, bundleClusterHoldCircPct=66.7, top2BundleClusterHoldCircPct=100, top3BundleClusterHoldCircPct=100, evenCluster*=0`。
  - 解释：best=块100（2 钱包，bnb .5）；share=.5/(.3+.2+.1)=83.33→83.3；ratio=.3/.2 raw `1.4999999999999998`；evenGap size2 两 li 非空→1；sameTrader 块100两行不同 trader→1/2=50；`_maxBuyBlockWallets`=块100买家 w1,w2 净持仓 2e7 / circ 3e7=66.7；top2/top3 并集 3e7/3e7=100。
- 场景 P3：无配置；wallets `0xwa,0xwb,0xwc` 各块 200/201/202 买 0.05（各 1e7 token）；`now=T0+2000`。
  - 结果：`evenClusterHoldCircPct=100, evenClusterWallets=3, evenClusterGroups=1, bundleClusterSize=1, bundleClusterSharePct=33.3`（等额桶 `"0.0500"` size3；hold 3e7/circ 3e7）。
- 边界：`bundleClusterEvenGap` size2 恒 1（即使两 li 不同）；`bundleClusterSameTrader` trader 全 null→100；`bundleClusterSharePct` 分母 `_activityEvents` 买行无上界；负 bnb→`Math.round(-0.04*10)/10 = -0` 需 `jsnum::round`。

### 8.3 launch 全键（P4 / P17）

- 场景 P4：`launchBundleWinMs=5000`；块100 ts+1000 5 钱包各 0.02；块101 ts+1500 5 钱包各 0.03；块102（出窗行）ts+6100 买 0.05；`now=T0+7000`。
- 结果：`launchBundleClusterSize=5, launchBundleClusterSharePct=60, launchEqualClusterWallets=5, launchEqualClusterBnb=0.15, launchBigBuyBnb=0, launchFirstBlockWallets=5, launchFirstWaveWallets=10, launchSellBundleClusterSize=0, launchBuyBundleWaves=2, launchBuyBundleDominancePct=100, launchBundleWaveMinWallets=5, launchBundleWaveMaxBnb=0.15, launchBundleWaveMaxWalletBnb=0.03, launchFirstSecondBuyBnb=0.25, launchPostFirstSecondMaxWalletBuyBnb=0`。
  - 解释：窗口内 buy 总额 0.25（出窗行不入）；best 块101（5 钱包、bnb .15）share .15/.25=60；等额链：0.02×5 与 0.03×5（各 5 钱包，取 bnb 较大 .15）；两波：块100 n5、块101 n5（均≥5）；前两波 min=5/maxBnb=.15/maxWallet=.03；第一时点块100+101（ts-fbTs 500<1000）买额 .25；two waves 占比 .25/.25=100。
- 场景 P17（T172 大户合并）：`launchBundleWinMs=100000`；块300 三个钱包：`0xbig` 0.846、`0xa` 0.1358、`0xb` 0.1358（首买均同块；后两者四位 round 相同且 >=earlyUniformDustBnb → 合并组 .2716>=.19；`0xbig` 单钱包累计 .846>=.19）；`now=T0+5000`。
- 结果：`launchBigBuyBnb=1.1176, launchEqualClusterWallets=0, launchEqualClusterBnb=0`（.846+.2716=1.1176；等额首买仅 2 钱包<3 归 0）。
- 另见 `_test_launch_bundle_factors` A–N（Agentum/Konasu/波长边界 J1 2000ms 计/2001 不计/K1 纯卖块/L1 f0<2 仍真值/M1 乱序/N1 出窗行不入 `_launchBlkFirstTs`）。

### 8.4 launch 冻结与 defer 乱序（P5）

- 场景：9 tick（5×块100 ts+1000/2×块101 ts+1500/1×块102 ts+1900/1×块103 ts+6100）；`launchBundleWinMs=5000,holderDustBnb=0.015`；全部 `processTick(deferWallet:true)` 后按不同顺序 `applyWalletTick`。
- 结果：`chain [0..8] → {size:5,f0:5,wave:8,eqW:7}`；`lateFirst [8,0,1,2,3,4,5,6,7] → {size:0,f0:0,wave:0,eqW:0}`；`reverse [8,7,...,0] → 全0`（`_launchWindowClosed=true`）。证明 **launch 族不满足无序 defer 收敛**（§1.4 #5/§2.5）。
- 边界：恰 `ts-firstTickAt === launchBundleWinMs` 仍在窗内（`<=` 不关窗）；出窗行 `>` 关窗且其自身 launch 写全跳过；`launchFirstBlockWallets` 用 `holderDustBnb` 累计过滤；`_launchFirstBuys` 5000 帽；`_launchWindowAdvance` 的 `firstTickAt=null` 见 §1.4 #16 / §13 Q6（None 按 0 减法；补 patch 用例）。

### 8.5 curBlock / prevBlock / peakMcap / streak（P6 / P21）

- 场景 P6：tick 序列（按序）：块100 buy w1 0.1 price 1e-8 li1；块100 sell w2 0.1 price 8e-9 li2；块101 buy w1 0.2 price 1e-8 li3；块102 buy w1 0.3 price 1.2e-8 li4；迟到旧块 99 buy w1 0.1 price 5e-9 li5；`now=T0+3500`。
- 结果：`curBlockBuyBnb=0.3, curBlockChgPct=20, curBlockSellBundleDump=0, curBlockSellSharePct=0, curBlockTotalBnb=0.3, peakMcapBnb=12, prevBlockChgPct=25, prevBlockSellSharePct=0, sellStreakBlocks=0`。
  - 解释：块100 收盘 8e-9；块101 收盘 1e-8，rollover 时 prevChg 无更早前收→null、prevSellShare 50→streak=1（随后块102 rollover 时 prevSellShare 0→streak 0）；块102 relClose 1.2e-8，curChg=(1.2/1.0−1)×100=20；prev(块101) chg=(1e-8/8e-9−1)×100=25；peakMcap=1.2e-8×1e9=12；块99 整段忽略。
- 场景 P21（舍入边界/持仓 carry）：块100 buy .50004 + sell .49996（total 1，卖占比 49.996→toFixed2 50.00）；块101 buy 0.1 price 2e-8；块102 buy 0.1 price 1.5e-8。
  - after101（now T0+2500）：`prevSell=50, prevChg=null, streak=1, curChg=100, curTotal=0.1`（块101 收盘 2e-8 vs 块100 收盘 1e-8 → 100%）。
  - after102：`prevSell=0, prevChg=100, streak=0, curChg=-25`（块102 收盘 1.5e-8 vs 2e-8 → -25%）。
  - 证明 `_streak` 以**舍入后的** sellShare 判断（49.996→50 计），且 `_prevChgPct` 在覆盖 `_prevClosedBlkClose` 前用旧前收。
- 边界：`curBlock*` 在无 `_blkCur`（空态/从无带块 tick）为 null；有 cur 但无买额 `curBlockBuyBnb=0`/`curBlockTotalBnb=0`/`curBlockSellSharePct=null`；同块可靠价后到胜；非可靠 tick 不改收盘但计流量；`chainLate` 同块照计流量；`_test_sellpoint_cur_block_factors` A–F 覆盖 A2 -8.5/-8.49、B 4 位、C 卖占%、D dump、G4 迟到/defer。

### 8.6 块表密度与 micro（P23 / P7）

- 场景 P23：块 600(6×.05)、601(6×.05)、602(3×.05)、603(6×.05)、604(6×.05)；`now=T0+10000`。
- 结果：`bundleBlockDensityPct=100, bundle2WalletBnbSharePct=100, closed(buyBlockCount)=4, bundleBlockCount=4, microBundleBlockStreak=2, microBundleBlockCount=4`（闭合块=600–603（604 开放不计）；做市块 600/601/602/603 全（602 3 钱包）；micro 小块=600/601/603/604，最长连续 600-601=2，603-604=2）。**证 `_buyBlockCount>=4` 出值（非测试注释的 8）**。
- 边界：`bundleBlockDensityPct` `<4` 闭合块 null；大额单 `>=0.3` 单笔（两笔 0.2 合计 0.4 不置 large）；`bund2WinPct` ring 16/32；`_test_bundle_block_density` 8/0、`_test_mm_micro_bundle_streak` D1/D2、`_test_mm_pure_pair_arm` B8/B11（5040 排列）锁定乱序收敛。

### 8.7 blockLiquidity / singleSeller（P7）

- 场景 P7：块100 buy .2 + sell .2；块101 buy .50004 + sell .49996；块102 buy .8 + sell .3 + sell .1（两卖方）；块103 **null-wallet sell .5** + w6 sell .25；块104 buy .1；`now=T0+5500`。
- 结果：`blockLiquidityMedBnb=0.75, blockLiquidityCv=0.577, singleSellerBlockSellBnb=1.45, bundleBlockDensityPct=null, bundle2WalletBnbSharePct=0, maxBlockBuyBnb=0.8, top2BlockBuyBnb=1.3, prevBlockSellSharePct=100, prevBlockChgPct=0, sellStreakBlocks=1, curBlockTotalBnb=0.1`。
  - 解释：liq 值 [.4,1,1.2,.75,.1] → sorted [.1,.4,.75,1,1.2] floor(5/2)=2 → .75；均值 .69，总体 CV=.577；singleSeller=块100 .2 + 块101 .49996 + 块103(.5 null-wallet + .25 w6)=.75 → 合计 1.44996→1.45；块102 两卖方排除；块104 纯买不计。`bundleBlockDensityPct=null` 因闭合块 100/101/102=3<4；`maxBlockBuyBnb=.8` 块102、top2=.8+.50004→1.3（块101+102）；prev 块103 sellShare 100/chg 0（同价），streak=1。
- 边界：null-wallet 卖行金额计入块 bnb 但不入 wallets（wallets.size 可能仍 1 而金额含两笔）；只 null 钱包卖块 wallets.size0 不计；`_sellBlockMap` 仅卖 `bnb>0` 无尘门；`_blockLiqMap` 仅 `bnb>0` 无尘门（含买+卖、chainLate/outlier）。

### 8.8 同块精确同额 BNB 对倒（P8 / P19）

- 场景 P8：块200 sell .1 li1、buy .10000005 li2、buy .1 li3；块201 sell .2 li4、sell .2 li5、buy .2 li6；块202 buy .3 li7、sell .3 li8；`now=T0+4000`。
  - 结果：`sbEqBnbPairCount=2, sbEqBnbPairSellSharePct=50`（块200 sell li1 配 buy li2，`|ln(1.0000005)|≈5e-7<=1e-6`；块201 两卖配一买取最小 li4；块202 buy li7 在 sell li8 前→不配；sellCount=4 含所有块200/201/202 卖行；share=2/4=50）。
- 场景 P19：块300 两笔：正常 sell li1 → buy li2 得 `pairCount=1`；反向到达 buy li2 → sell li1 得 `pairCount=0`（先买后到更小 li 卖不回补配对；buyFirst arrival 反向；即使 chainLate 判定在调用之后）。
- 边界：|ln| 恰 `1e-6` 命中、`1.1e-6` 不配（`_test_post_fill_wash_exit` A3）；同卖至多配一次（A6）；跨块不配（A5）；li 缺失回落合成 `1e12+seq`；块表 KEEP=16 生效保留 17 个密集块/跳块清空（§6.1）；`chainLate` 旧卖只要到达在买前仍可配。

### 8.9 原数往返 / 跨地址同额（P9）

- 场景 P9：块300 buy w1 1000、buy w2 500；块300 sell w3 1000；块301 sell w4 500、sell w1 1000；块302 sell w2 500（`tok=token_amount`，其他默认 bnb=.1）。
- 结果：`exactRoundTripWalletSharePct=100, exactRoundTripSellSharePct=100, crossWalletExactSellCount=2`（w1/w2 各自累计买卖 1000/500 近似相等→2/2 买方钱包=100%；4 卖单全部 exact（w3/w4 cross：较早买入 ord<卖 ord；w1/w2 own）→4/4=100%；cross 2：w3、w4）。
- 桶键：`1000→"1000.000000"`、`500→"500.0000000"`（不同桶）；跨地址匹配要求买入 ord < 卖单 ord（`ord=block*1e7+li`；`_test_post_fill_rt_wave_exit` A1–A7 锁定同钱包 own/跨 cross 与 `ord` 语义）。无 blockNumber 时 ord=到达序；字符串 token_amount 抛 TypeError（§1.4 #19）。

### 8.10 entrySmallSell 事件与 curBlockSellBundleDump（P10）

- P10 结果：`{fresh10:1, prior3:0, loose5:1, medfail:0, empty:null}`：
  - `fresh10`：块400 10 个新钱包各卖 0.02（有无关块399买 .05）：exact `q=10,qNoPrior=10,priorShare=0<=0.2+1e-9` → dump=1；候选集 `[400]`，entry `{bn:400,ts:T0+2001,perW:10×0.02,qualCount:10}`。
  - `prior3`：10 钱包中 3 个在块399 买过（fb=399<400→前买）→ q=10,qNoPrior=7, priorShare=.3>.2；loose noPrior 7/10=.7<.8-1e-9 → 0。
  - `loose5`：5 新钱包各卖 0.02（无候选，qualCount<10）→ exact 不成立；loose n=5, **noPriorAll=5（5/5=1）**, med=.02<=.055, sellBnb>.buyBnb(0) → 1。
  - `medfail`：5 钱包各卖 0.06 → loose med=.06>.055 → 0。
  - `empty`：无 `_blkCur` → null。
- `_test_sellpoint_cur_block_factors` D1–D4 覆盖 exact 恰 80%（2/10 前买放行）、9 钱包、0.014/0.16 出界、前买 30%、同块先买后卖算前买（保守）、loose 中位 .055 恰线/奇偶列、sell<=buy 边界、非数值/无 entry 零值；`_test_entry_small_sell_bundle_exit` B1–B10 覆盖事件成立/反例/时间窗 30s/30.01s/入仓前后/多次事件取最近（由 T4f 键读出）。
- 注意 dump 的 loose 分支与 T4f 事件键口径差（dump 不要求 candidate/qualCount>=10；T4f 候选集要求；§13 Q8）；`_trackEntrySmallSellBundle` prune 30s/120s/64 见 §6.7.1。

### 8.11 equalBundle 状态（P11 / P18）

- P11：8 钱包同块 500 各 0.02 → 之后 `_maxEqualBundleWallets=0, `_pendingBundleBlock.block=500`；再来块501 买 0.05 → `_maxEqualBundleWallets=8, pending.block=501`（最后块永不结算）。
- P18：`{direct:8, chain:8, shuffle:1, reverse:1}`（钱包段无序 apply 把同块拆半/交错 → max 桶只有 1；证 `_maxEqualBundleWallets` 乱序不收敛）。
- 边界：blockNumber=0 falsy → 整行跳过（实测 max=0,pending=null）；`bnbAmount=0.01` 入桶（`<` 尘门）；聚合路由地址跳过；`key=bnbAmount.toFixed(4)`；wallet lowercase；`_pendingBundleBlock` 跨块切换时 settle 前块；`setBuyState` 清零。

### 8.12 firstBlock 6 键（P12）

- 场景 P12：platform fourmeme；块100 ts+1000 w1 买 .1 tok 1e8 price 1e-8；块100 ts+2000 w2 买 .2 tok 2e8 price 1e-8；`now=T0+3000`（早）；块101 ts+5000 w3 买 .4 tok 4e8 price 1.1e-8；`now=T0+6000`（晚）。
- 结果：
  - early：`firstBlockBuyShare=null`（now−_firstBuyAt=2000<3000），`supplyPct=30`（3e8/1e9），`rise=122.41`（`(1e-8/4.496173469e-9−1)*100=122.41`；floor=min(常量, minRel=1e-8 不低于常量)→常量 4496173469e-18），`amountShare=100`（首块金额 .3/总买 .3），`totalBnb=0.3`，`maxWallet=0.2`。
  - late：`firstBlockBuyShare=0.4285714285714286`（窗口内买 .3 / 总买 .7，raw），`supplyPct=30`，`rise=122.41`（首块末可靠价仍 1e-8；后块不更新首块末价），`amountShare=42.86`（.3/.7×100 toFixed2），`totalBnb=0.3`，`maxWallet=0.2`。
- 边界：`firstBlockBuyShare` 恰 `now-_firstBuyAt===firstBlockWindowMs` 出值；`_firstBuyAt` 由首个买 tick 设即使 bnb=0；首块可见全卖（buy 不进首块累计）→ supplyPct 0；unknown 平台无 launch 常量 fallback `_relFirstPriceBnb`；`_firstBlockBuyerBnb` 由 T4f 写（fixture 可 patch）；`_test_mm_first_block_pump_fade_arm` A1–A6/`_test_mm_first_block_small_bundle_arm` D2–D4/`_test_first_block_buy_supply_pct` 数值段覆盖。

### 8.13 rt wave pos 写点顺序依赖（P20）

- 场景 P20：patch pos `{buyTime:T0+1200,buySignalAt:T0+1200,_pwRtWaveGroups:new Map(),_pwRtWaveMax:0}`；buy w1 token 1000 block 300 li1 ts T0+1500；sell w1 token 1000 block 300 li2 ts T0+2000 vt T0+2000。
  - 直推：`_pwRtWaveMax=1`（`_pwRtWaveGroups` 含 `300|300 → 1`；elapsed=800∈[0,10000]）。
  - defer 先 apply 卖再 apply 买：`_pwRtWaveMax=0`、groups 空；`exactRoundTripSellSharePct=100`（整数计数经全量重算收敛）。证明 pos 波次对乱序不收敛（§1.4 #8）。
- 边界：`_evTs` 取 `vt`（有限 number）优先，否则 `timestamp`，皆无→不计；`ownOrdWave>=1e7 && ord>=1e7`（无块号 ord 不计）；`elapsed` 闭区间 `[0,10000]`；多仓均计；无 `_pwRtWaveGroups`/`buyTime==null` 跳过；`_test_post_fill_rt_wave_exit` A1–A7/E5/E6（含成交前卖单不计、clearBuyState 清、10s 窗外、同块分组隔离）。

### 8.14 firstBigBuySince 12 键（P13）

- 场景 P13：platform fourmeme；block700 ts+1000 buy .2 price 1e-8；block701 ts+4000 buy .6、ts+4200 buy .1 price 1e-8；block702 ts+5000 buy .9 price 1.5e-8；block703 ts+6000 sell .1 price 1.2e-8；block704 ts+7000 buy .15 price 1.8e-8；`now=T0+11000`。
- 结果：`05`: `tokenAgeSec=7, tradedBlkCount=4, tradesPerSec=0.714, minMaxBlockSpan=4, launchTo=3, buyVolume=1.75`；`08`: `tokenAgeSec=6, tradedBlkCount=3, tradesPerSec=0.5, minMaxBlockSpan=2, launchTo=4, buyVolume=1.05`。
  - 锚：`_blockBuyBnbAll` 块值 [700:.2, 701:.7, 702:.9, 704:.15] → a05=701（.7>=.5；700 .2<.5）、a08=702（.9>=.8；701 .7<.8）；a05 firstTs=4000 → age (11000-4000)/1000=7；ticks(块701 2+702 1+703 1+704 1)=5 → 5/7=.714；chain≥701 4 块 prices [1e-8,1.5e-8,1.2e-8,1.8e-8] min idx0 max idx3 span4；launchSec=(4000-1000)/1000=3；buySince .7+.9+.15=1.75。a08: firstTs=5000 age6；chain≥702 3 块 prices [1.5,1.2,1.8] min idx1 max idx2 span2；ticks=3 → 3/6=.5；launchSec=4；buySince .9+.15=1.05。
- 边界：`_blockBuyBnbAll` 空/全<=0 → 12 键全 null；仅 a05 存在 → 08 全 null；anchor 块不在保留链/`_blockFirstTsAll` 缺 → `tradedBlkCount=0`、age/launch/tps null、span null、buyVolume 按剩余算；`tradesPerSec` ageSec=0 → null；`minMaxBlockSpan` 平手取先出现；`_test_mm_first_big_buy_blocks_arm` D1–D6、`_test_mm_first_big_buy_stale_arm` D1/D2 覆盖。

### 8.15 blockGapLe1Pct16/64（P15）

- 场景 P15：18 个 tick / 17 个 gap：块 `100 + 11 次 +5 + 6 次 +1`（gap 数组 `[5×11, 1×6]`）；`now=T0+20000`。
- 结果：`blockGapLe1Pct16=37.5, blockGapLe1Pct64=35.29`（16 窗末尾 10 个 5 + 6 个 1 → 6/16=37.5%；64 窗全 17 个 → 6/17=35.29%）。
- 边界：ring 长度 0/1 → null；恰 2 个 gap；`g<=1` 含 0/1；ring 超 64 由 T4b 写点 shift；`blockGapRing` 只对 `blockNumber != null` 写，首个 tick 不记 gap；`_test_mm_tail_quiet_arm` D1 含 16 笔场景（基线红细节 §10）。

### 8.16 bundledAvg / effBuyers（P14）

- 场景 P14：`slowDevAvgWinMs=60000`；w1 .05 blk800 ts+1000；w2 .05 blk800 ts+1100；w3 .05 blk801 ts+2000；w1 .05 blk802 ts+3000（复买）；w4 .0005 blk802 ts+3100（小单）；`now=T0+5000`。
- 结果：`bundledAvgTradeBnb300=0.0668, bundledEffBuyers300=3`（ring 5 行 winBuyBnb=.2005；perWallet={w1 blk800,w2 blk800,w3 blk801,w4 blk802} → nBuyers=4；byBlock 分组跳过 w4 .0005<0.001；块800 两钱包组 1 entity/2 wallets → eff=4-2+1=3；avg .2005/3=.0668333→0.0668）。
- 边界：窗 cutoff `e.ts < now-slowDevAvgWinMs` 跳过（恰等保留）；ring 128 裁剪只从头连续；同块同额 2% 贪心合并（`Math.round(bnb*10000)` 桶）；wallet 最早行 tie 需 blk/li 非 null。
- 测试锚：**`test/_test_slow_develop_factors.cjs` 是 T236 专门测试（17/0 rc0）**，覆盖 A 一姐形状精确值、B 2% 邻格合并、C 0.001 尘买、D 复买同钱包、E defer 乱序 parity、F 窗口裁剪、G 卖行/纯卖票、H 空态+探针（其中 `sinceLaunchTrades` 属 T4a 键）；plan T4e 清单未列该测试，但属本片 bundledAvg 行为锚（§10）。

### 8.17 neededKeys 慢路径、bundleCluster 无序反例与边界清单（P16 / P24）

- **P16（投影模式）**：`_buildFactorMap(state, now=T0+60000, {neededKeys:new Set(['age'])})` 空态 → 返回对象总键数 **445**（非 490），T4e 81 中 **69 在场、12 缺席**（缺席恰为 12 个 `*SinceFirstBigBuy*`：`buyVolumeBnbSinceFirstBigBuy05/08, tokenAgeSecSinceFirstBigBuy05/08, tradedBlkCountSinceFirstBigBuy05/08, tradesPerSecSinceFirstBigBuy05/08, minMaxBlockSpanSinceFirstBigBuy05/08, launchToFirstBigBuy05Sec/08Sec`）；`bundledEffBuyers300=1`、`curBlockTotalBnb=null`、`maxSingleBuyTickBnb=0`（其余按 §7.9 表占位）。`buildTriggerFactorMap(token, now, fastKeys32)` 返回**恰好 32 个请求键**（无额外键），32 键与 full 对应值 `Object.is` 全等；`neededKeys` 慢路径传同 32 键时返回 445 键但 32 请求键值与 full/subset `Object.is` 全等。`neededKeys:['blockLiquidityMedBnb']`（2 块）→ `med=1, cv=0.429`（两键共享 `_needAny` 门，只请求其一也计算输出另一键）。投影规则见 §12.1（full / neededKeys / subset / mixed；`fa-t4e-neededkeys-001` 为 mixed，按 op 名区分；禁止统一强制 81 存在）。
- **P24（`bundleCluster*` 无序 defer 最小反例，亲测，`bundleWinMs=10000`、`now=T0+12000`、cutoff=`T0+2000`）**：
  - 4 tick：`w1 buy 0.1 blk100 ts=T0+1000 li1`；`w1 buy 0.2 blk110 ts=T0+9000 li2`；`w2 buy 0.1 blk100 ts=T0+1000 li3`；`w2 buy 0.2 blk110 ts=T0+9000 li4`（事件数 4 < 64，无裁剪）。
  - 命令（仓库根 cwd，零 DB）与输出：
    ```js
    const FA=require('./src/services/FourMemeFactorAggregator.js');
    const T0=1700000000000;
    const mk=o=>({token_address:'0xt',trade_type:'buy',trader_address:o.wallet||null,
      sender_address:o.sender!==undefined?o.sender:(o.wallet||null),price_bnb:1e-8,price_usd:6e-6,
      bnb_amount:o.bnb,token_amount:1e7,block_number:o.blk,timestamp:o.ts,tx_hash:'0x'+Math.random(),log_index:o.li});
    const ticks=[{wallet:'w1',bnb:0.1,blk:100,ts:T0+1000,li:1},{wallet:'w1',bnb:0.2,blk:110,ts:T0+9000,li:2},
      {wallet:'w2',bnb:0.1,blk:100,ts:T0+1000,li:3},{wallet:'w2',bnb:0.2,blk:110,ts:T0+9000,li:4}];
    const K=['bundleClusterSize','bundleClusterSharePct','bundleClusterAmountRatio','bundleClusterEvenGap','bundleClusterSameTrader'];
    function run(order){const fa=new FA({fourmemeWs:{factorParams:{bundleWinMs:10000}}});
      fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9});
      if(order===null){for(const t of ticks)fa.processTick(mk(t),{emitFactors:false});}
      else{for(const t of ticks)fa.processTick(mk({...t,sender:null}),{emitFactors:false,deferWallet:true});
        for(const i of order){const t=ticks[i];fa.applyWalletTick(mk({...t,sender:t.wallet,price_accepted:true}),{emitFactors:false});}}
      const f=fa.buildFactorMap('0xt',T0+12000);
      return {vals:Object.fromEntries(K.map(k=>[k,f[k]])),ev:fa.getTokenState('0xt')._bundleEvents.length};}
    console.log(JSON.stringify({direct:run(null),ordered:run([0,1,2,3]),reverse:run([3,2,1,0])}));
    ```
    ```text
    direct  {"vals":{"bundleClusterSize":0,"bundleClusterSharePct":0,"bundleClusterAmountRatio":0,"bundleClusterEvenGap":0,"bundleClusterSameTrader":0},"ev":2}
    ordered {"vals":{"bundleClusterSize":0,"bundleClusterSharePct":0,"bundleClusterAmountRatio":0,"bundleClusterEvenGap":0,"bundleClusterSameTrader":0},"ev":2}
    reverse {"vals":{"bundleClusterSize":2,"bundleClusterSharePct":100,"bundleClusterAmountRatio":1,"bundleClusterEvenGap":1,"bundleClusterSameTrader":50},"ev":4}
    ```
  - 实测结论：`direct` 与 `ordered` 的 `_bundleEvents` 2 行（w1@1000,w2@1000）→ 全被 cutoff 过滤；`reverse` 的 `_bundleEvents` 4 行（保留 9000 两行）→ 5 键显著改变；其余 T4e 键（Hold/top2/top3/evenCluster* 等）均为 0/100 与 direct 一致。证明该 5 键无序 defer 结构性不收敛，非浮点/非裁剪误差（§1.4 #27/§2.5）。
- 边界/反例专项清单（实现/QA 必测）：
  1. `_bundleClusterFactors`：`e.ts === cutoff` 保留、`cutoff-1` 出局；`blk:null` 跳过聚簇；perWallet 同 ts tie（blk/li 非空才比较）；`bundleClusterEvenGap` size2→1；`bundleClusterAmountRatio` raw；`_blockBuyWalletsAll` 空/零和 top3 槽 quirk；`circDen` `_circTokens` vs Σ正净；`even` 桶 size<3；`_activityEvents` 无上界/含 null wallet；`out` 不传零变化。
  2. `_bundledAvgTradeFactors`：`slowDevAvgWinMs` 恰等；`e.bnb=0.001` 入组、`0.0009` 跳过但计 nBuyers/winBuyBnb；2% 边界 `<=0.02`；空 ring 0/1；复买只入 winBuyBnb 不入 perWallet/分组。
  3. `_launchBundleFactors`：冻结 `ts−firstTickAt` 恰等；触发行不入窗；出窗后 `_walletFirstBuyTs/_bundleEvents` 仍推进但 launch maps 不写；`_launchFirstBuys` cap5000 已有钱包可更新；`_launchWalletBuys` 不含 null wallet；`_launchBlockBuys` 不含 null wallet；`_launchBuyBnb` 含 null wallet/0/负；`buyDust=0` 行为；`eqN<3` 归 0；T172 round4/0.19 阈值/组外大户；`waveBlocks.length<2` 三键 0；firstSecond `ts-fbTs<1000` 无下界；`delayed/out-of-order` 冻结 quirk。
  4. `_firstBigBuySinceFactors`：0.5/0.8 恰线；v<=0 不选锚；buySince 含负值；anchor 不在链；`since.length=1` span null；ageSec=0 tps null；firstTickAt null launchSec null；now<firstTs age 钳 0；12 键缺席形状（neededKeys）。
  5. cur/prev：第一块 chg null；rollover 无可靠收盘 carry-forward（prevStat chg=0 vs 前前收盘）；late old block 忽略；block null 不创建；`prevBlockStat` 初始 null；`sellStreakBlocks` 舍入 50 边界；`curBlockSellBundleDump` no cur null / no entry 0 / exact 20%+1e-9 / loose 80%-1e-9 / median .055 / sell>buy / int 非 bool。
  6. block/liq/single：`_buyBlockTrack` dust 门 `>=0.01`；`large` 单笔 `>=0.3`；块闭合 ring 32/`bWin` 16、32；`bundleBlockDensity` `_buyBlockCount>=4`；`_blockLiqMap` bnb>0 无尘；`singleSeller` 块买卖/同钱包多卖/null-wallet 金额；`blockGap` 16 vs 64 窗口。
  7. sbEq/roundtrip：配 |ln| 1e-6 边界、同额多卖取最小 li、同卖只配一次、跨块不配、li null 合成、KEEP16 稀疏跳块、反向到达不回补；rt `toPrecision(10)` 字符串桶、own vs cross、ord 同块 0 合法、无块 ord 到达序、卖先到后买全量重算收敛（整数）vs pos 波次不收敛、tokenAmount 0 skip、wallet null skip。
  8. entrySmall：`bnbAmount>0` 门、block 缺失/非有限不记（买卖都不记）、0.015/0.15+1e-9 边界、同钱包多卖累计跨线/掉线、同块 vs 跨块、前买同块保守、prune 30s/120s/64、dump 与 T4f reader 候选集差异（reader 归 T4f，仅参考）。
  9. equalBundle/small/micro/core：blockNumber 0 falsy、pending 最后块不结算、乱序 max 不收敛、路由排除、`toFixed(4)` 桶；`_trackSmallBundle5Block` size/avg 恰 0.2 边界、跨线补全/掉线整减、dust 0 买行影响 size；micro 连续差严格 1；buyAmountCore 去尘 0.01/median*0.5/ratio null。
  10. 两阶段/defer：价格段 emit vs 钱包段 emit 差异（§2.5.1）；`applyWalletTick` 无 state throw 不增 `walletDeferredApplied`；bundle 缺块表 throw 文案；`emitFactors:false` 不构建不 emit 但状态写；乱序 apply 对照：仅断言 §2.5 标“是”的键/状态。
  11. `_blockBuyAgg` prune 无序 quirk：`_blockBuyAgg.size>64` 且 tick 时间跨度 >2×`bundleWinMs` 时，`_pruneBundleEvents` 删条目 + 晚到 tick 部分和重建 → `maxBlockBuyBnb/top2BlockBuyBnb` 结构性不同（direct 0.8 vs unordered 0.5005）；`fa-t4e-blockbuyagg-prune-unordered-001` 锁定，random fixtures <64 块不覆盖。

### 8.18 探针脚本（P0–P16，实跑）

```js
// 运行：必须从 richer-js 仓库根目录执行 `node - <<'EOF'`（下方 require('./src/...') 是相对仓库根路径；勿在 /tmp 等其它 cwd 执行）
const FA=require('./src/services/FourMemeFactorAggregator.js');
const T0=1700000000000;
const mk=(o={})=>({token_address:'0xt',trade_type:o.type||'buy',trader_address:o.trader!==undefined?o.trader:(o.wallet||null),sender_address:o.sender!==undefined?o.sender:(o.wallet||null),price_bnb:o.price!==undefined?o.price:1e-8,price_usd:o.priceUsd!==undefined?o.priceUsd:6e-6,bnb_amount:o.bnb!==undefined?o.bnb:0.1,token_amount:o.tok!==undefined?o.tok:1e7,offers:0,funds_bnb:0,block_number:o.blk!==undefined?o.blk:100,timestamp:o.ts!==undefined?o.ts:T0+1000,tx_hash:o.tx||('0x'+Math.random()),log_index:o.li!==undefined?o.li:1,...(o.vt!==undefined?{vt:o.vt}:{})});
const pick=(f,ks)=>Object.fromEntries(ks.map(k=>[k,f[k]]));
const runFA=(cfg,fn)=>{const fa=new FA(cfg||{});fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9,...(cfg&&cfg.tokenInfo?cfg.tokenInfo:{})});fn(fa);return fa;};
const fs=require('fs'),crypto=require('crypto');
const plan=fs.readFileSync('docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md','utf8');
const T4E=plan.match(/#### M1-T4e（81）\n`([^`]+)`/)[1].split(',').map(s=>s.trim());
console.log('P0', T4E.length, crypto.createHash('sha256').update([...T4E].sort().join('\n')).digest('hex'));
let fa=runFA({},()=>{}); let f=fa.buildFactorMap('0xt',T0+60000);
console.log('P1-default', JSON.stringify({present:T4E.filter(k=>f.hasOwnProperty(k)).length, z:T4E.filter(k=>f[k]===0).length, nul:T4E.filter(k=>f[k]===null).length, eff:f.bundledEffBuyers300, launch:f.launchBundleClusterSize, bundle2:f.bundle2WalletBnbSharePct, cur:f.curBlockTotalBnb, gap:f.blockGapLe1Pct16}));
fa=runFA({fourmemeWs:{factorParams:{bundleWinMs:10000}}},fa=>{
 [['0xw1',0.3,100,1000,1],['0xw2',0.2,100,1500,2],['0xw3',0.1,101,2000,3]].forEach(([w,bnb,blk,ts,li])=>fa.processTick(mk({wallet:w,bnb,blk,ts:T0+ts,li,trader:w}),{emitFactors:false}));
}); f=fa.buildFactorMap('0xt',T0+2500);
console.log('P2-bundle', JSON.stringify(pick(f,['bundleClusterSize','bundleClusterSharePct','bundleClusterAmountRatio','bundleClusterEvenGap','bundleClusterSameTrader','maxBlockBuyCircPct','bundleClusterHoldCircPct','top2BundleClusterHoldCircPct','top3BundleClusterHoldCircPct','evenClusterHoldCircPct','evenClusterWallets','evenClusterGroups'])));
fa=runFA({},fa=>{['0xwa','0xwb','0xwc'].forEach((w,i)=>fa.processTick(mk({wallet:w,bnb:0.05,blk:200+i,ts:T0+1000+i*100,li:i+1}),{emitFactors:false}));});
f=fa.buildFactorMap('0xt',T0+2000);
console.log('P3-even', JSON.stringify(pick(f,['evenClusterHoldCircPct','evenClusterWallets','evenClusterGroups','bundleClusterSize','bundleClusterSharePct'])));
fa=runFA({fourmemeWs:{factorParams:{launchBundleWinMs:5000}}},fa=>{let li=1;
 for(let i=1;i<=5;i++) fa.processTick(mk({wallet:'0xa'+i,bnb:0.02,blk:100,ts:T0+1000,li:li++}),{emitFactors:false});
 for(let i=1;i<=5;i++) fa.processTick(mk({wallet:'0xb'+i,bnb:0.03,blk:101,ts:T0+1500,li:li++}),{emitFactors:false});
 fa.processTick(mk({wallet:'0xz',bnb:0.05,blk:102,ts:T0+6100,li:li++}),{emitFactors:false});});
f=fa.buildFactorMap('0xt',T0+7000);
console.log('P4-launch', JSON.stringify(pick(f,['launchBundleClusterSize','launchBundleClusterSharePct','launchEqualClusterWallets','launchEqualClusterBnb','launchBigBuyBnb','launchFirstBlockWallets','launchFirstWaveWallets','launchSellBundleClusterSize','launchBuyBundleWaves','launchBuyBundleDominancePct','launchBundleWaveMinWallets','launchBundleWaveMaxBnb','launchBundleWaveMaxWalletBnb','launchFirstSecondBuyBnb','launchPostFirstSecondMaxWalletBuyBnb'])));
const arr=[]; let li=1;
for(let i=1;i<=5;i++) arr.push({wallet:'0xw'+i,bnb:0.02,blk:100,ts:T0+1000,li:li++});
for(let i=6;i<=7;i++) arr.push({wallet:'0xw'+i,bnb:0.02,blk:101,ts:T0+1500,li:li++});
arr.push({wallet:'0xw8',bnb:0.04,blk:102,ts:T0+1900,li:li++});
arr.push({wallet:'0xw9',bnb:0.03,blk:103,ts:T0+6100,li:li++});
function runLaunch(order){const fa=new FA({fourmemeWs:{factorParams:{launchBundleWinMs:5000,holderDustBnb:0.015}}});fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9});for(const o of arr)fa.processTick(mk({...o,sender:o.wallet}),{emitFactors:false,deferWallet:true});for(const i of order){const o=arr[i];fa.applyWalletTick(mk({...o,sender:o.wallet,price_accepted:true}),{emitFactors:false});}const x=fa.buildFactorMap('0xt',T0+7000);return {size:x.launchBundleClusterSize,f0:x.launchFirstBlockWallets,wave:x.launchFirstWaveWallets,eqW:x.launchEqualClusterWallets};}
console.log('P5-launch-defer', JSON.stringify({chain:runLaunch([0,1,2,3,4,5,6,7,8]),lateFirst:runLaunch([8,0,1,2,3,4,5,6,7]),reverse:runLaunch([8,7,6,5,4,3,2,1,0])}));
fa=runFA({},fa=>{const seq=[['0xw1','buy',0.1,100,1000,1,1e-8],['0xw2','sell',0.1,100,1500,2,8e-9],['0xw1','buy',0.2,101,2000,3,1e-8],['0xw1','buy',0.3,102,3000,4,1.2e-8],['0xw1','buy',0.1,99,3100,5,5e-9]];for(const [w,type,bnb,blk,ts,li,price] of seq)fa.processTick(mk({wallet:w,type,bnb,blk,ts:T0+ts,li,price}),{emitFactors:false});});
f=fa.buildFactorMap('0xt',T0+3500);
console.log('P6-curblock', JSON.stringify(pick(f,['curBlockBuyBnb','curBlockChgPct','curBlockSellBundleDump','curBlockSellSharePct','curBlockTotalBnb','peakMcapBnb','prevBlockChgPct','prevBlockSellSharePct','sellStreakBlocks'])));
fa=runFA({},fa=>{const seq=[['0xw1','buy',0.2,100,1000,1],['0xw2','sell',0.2,100,1100,2],['0xw1','buy',0.50004,101,2000,3],['0xw3','sell',0.49996,101,2100,4],['0xw1','buy',0.8,102,3000,5],['0xw4','sell',0.3,102,3100,6],['0xw5','sell',0.1,102,3200,7],[null,'sell',0.5,103,4000,8],['0xw6','sell',0.25,103,4100,9],['0xw1','buy',0.1,104,5000,10]];for(const [w,type,bnb,blk,ts,li] of seq)fa.processTick(mk({wallet:w,type,bnb,blk,ts:T0+ts,li}),{emitFactors:false});});
f=fa.buildFactorMap('0xt',T0+5500);
console.log('P7-liq', JSON.stringify(pick(f,['blockLiquidityMedBnb','blockLiquidityCv','singleSellerBlockSellBnb','bundleBlockDensityPct','bundle2WalletBnbSharePct','maxBlockBuyBnb','top2BlockBuyBnb','prevBlockSellSharePct','prevBlockChgPct','sellStreakBlocks','curBlockTotalBnb'])));
fa=runFA({},fa=>{let li=1;for(const o of [['0xs1','sell',0.1,1000,200,1],['0xb1','buy',0.10000005,1000,200,2],['0xb2','buy',0.1,1000,200,3],['0xs2','sell',0.2,500,201,4],['0xs3','sell',0.2,500,201,5],['0xb3','buy',0.2,500,201,6],['0xb4','buy',0.3,250,202,7],['0xs4','sell',0.3,250,202,8]]) fa.processTick(mk({wallet:o[0],type:o[1],bnb:o[2],tok:o[3],blk:o[4],ts:T0+1000+o[5]*100,li:o[5]}),{emitFactors:false});});
f=fa.buildFactorMap('0xt',T0+4000);
console.log('P8-sbeq', JSON.stringify(pick(f,['sbEqBnbPairCount','sbEqBnbPairSellSharePct','exactRoundTripWalletSharePct','exactRoundTripSellSharePct','crossWalletExactSellCount'])));
fa=runFA({},fa=>{let li=1;for(const o of [['0xw1','buy',1000,300],['0xw2','buy',500,300],['0xw3','sell',1000,300],['0xw4','sell',500,301],['0xw1','sell',1000,301],['0xw2','sell',500,302]]) fa.processTick(mk({wallet:o[0],type:o[1],tok:o[2],blk:o[3],ts:T0+1000+li*100,li:li++}),{emitFactors:false});});
f=fa.buildFactorMap('0xt',T0+4000);
console.log('P9-roundtrip', JSON.stringify({exactRoundTripWalletSharePct:f.exactRoundTripWalletSharePct,exactRoundTripSellSharePct:f.exactRoundTripSellSharePct,crossWalletExactSellCount:f.crossWalletExactSellCount,sellShare:f.sbEqBnbPairSellSharePct}));
function es(setupFn){const fa2=new FA({});fa2.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9});setupFn(fa2);return fa2;}
console.log('P10-es', JSON.stringify({
 fresh10:es(x=>{x.processTick(mk({wallet:'0xzbuy',bnb:0.05,blk:399,ts:T0+1000}),{emitFactors:false});for(let i=1;i<=10;i++)x.processTick(mk({wallet:'0xs'+i,type:'sell',bnb:0.02,blk:400,ts:T0+2000+i}),{emitFactors:false});}).buildFactorMap('0xt',T0+3000).curBlockSellBundleDump,
 prior3:es(x=>{for(let i=1;i<=3;i++)x.processTick(mk({wallet:'0xs'+i,bnb:0.05,blk:399,ts:T0+1000+i}),{emitFactors:false});for(let i=1;i<=10;i++)x.processTick(mk({wallet:'0xs'+i,type:'sell',bnb:0.02,blk:400,ts:T0+2000+i}),{emitFactors:false});}).buildFactorMap('0xt',T0+3000).curBlockSellBundleDump,
 loose5:es(x=>{for(let i=1;i<=5;i++)x.processTick(mk({wallet:'0xs'+i,type:'sell',bnb:0.02,blk:400,ts:T0+2000+i}),{emitFactors:false});}).buildFactorMap('0xt',T0+3000).curBlockSellBundleDump,
 medfail:es(x=>{for(let i=1;i<=5;i++)x.processTick(mk({wallet:'0xs'+i,type:'sell',bnb:0.06,blk:400,ts:T0+2000+i}),{emitFactors:false});}).buildFactorMap('0xt',T0+3000).curBlockSellBundleDump,
 empty:es(x=>{}).buildFactorMap('0xt',T0+3000).curBlockSellBundleDump
}));
fa=runFA({},fa=>{for(let i=1;i<=8;i++)fa.processTick(mk({wallet:'0xw'+i,bnb:0.02,blk:500,ts:T0+1000+i}),{emitFactors:false});});
const before=fa.getTokenState('0xt')._maxEqualBundleWallets;
fa.processTick(mk({wallet:'0xw9',bnb:0.05,blk:501,ts:T0+2000}),{emitFactors:false});
console.log('P11-eq', before, fa.getTokenState('0xt')._maxEqualBundleWallets);
fa=runFA({tokenInfo:{platform:'fourmeme'}},fa=>{fa.processTick(mk({wallet:'0xw1',bnb:0.1,tok:1e8,blk:100,ts:T0+1000,price:1e-8}),{emitFactors:false});fa.processTick(mk({wallet:'0xw2',bnb:0.2,tok:2e8,blk:100,ts:T0+2000,price:1e-8}),{emitFactors:false});});
f=fa.buildFactorMap('0xt',T0+3000); const fbEarly=pick(f,['firstBlockBuyShare','firstBlockBuySupplyPct','firstBlockRiseFromLaunchPct','firstBlockBuyAmountSharePct','firstBlockBuyTotalBnb','firstBlockBuyMaxWalletBnb']);
fa.processTick(mk({wallet:'0xw3',bnb:0.4,tok:4e8,blk:101,ts:T0+5000,price:1.1e-8}),{emitFactors:false});
f=fa.buildFactorMap('0xt',T0+6000);
console.log('P12-fb', JSON.stringify({early:fbEarly,late:pick(f,['firstBlockBuyShare','firstBlockBuySupplyPct','firstBlockRiseFromLaunchPct','firstBlockBuyAmountSharePct','firstBlockBuyTotalBnb','firstBlockBuyMaxWalletBnb'])}));
fa=runFA({tokenInfo:{platform:'fourmeme'}},fa=>{const seq=[[700,1000,'0xw1','buy',0.2,1e-8],[701,4000,'0xw2','buy',0.6,1e-8],[701,4200,'0xw3','buy',0.1,1e-8],[702,5000,'0xw1','buy',0.9,1.5e-8],[703,6000,'0xw2','sell',0.1,1.2e-8],[704,7000,'0xw4','buy',0.15,1.8e-8]];for(const [blk,ts,w,type,bnb,price] of seq)fa.processTick(mk({wallet:w,type,bnb,blk,ts:T0+ts,price}),{emitFactors:false});});
f=fa.buildFactorMap('0xt',T0+11000);
console.log('P13-fbb', JSON.stringify(pick(f,['tokenAgeSecSinceFirstBigBuy05','tradedBlkCountSinceFirstBigBuy05','tradesPerSecSinceFirstBigBuy05','minMaxBlockSpanSinceFirstBigBuy05','launchToFirstBigBuy05Sec','buyVolumeBnbSinceFirstBigBuy05','tokenAgeSecSinceFirstBigBuy08','tradedBlkCountSinceFirstBigBuy08','tradesPerSecSinceFirstBigBuy08','minMaxBlockSpanSinceFirstBigBuy08','launchToFirstBigBuy08Sec','buyVolumeBnbSinceFirstBigBuy08'])));
fa=runFA({fourmemeWs:{factorParams:{slowDevAvgWinMs:60000}}},fa=>{for(const o of [['0xw1',0.05,800,1000],['0xw2',0.05,800,1100],['0xw3',0.05,801,2000],['0xw1',0.05,802,3000],['0xw4',0.0005,802,3100]])fa.processTick(mk({wallet:o[0],bnb:o[1],blk:o[2],ts:T0+o[3]}),{emitFactors:false});});
f=fa.buildFactorMap('0xt',T0+5000);
console.log('P14-bundledAvg', f.bundledAvgTradeBnb300, f.bundledEffBuyers300);
fa=runFA({},fa=>{let blks=[100];for(let i=1;i<=11;i++)blks.push(blks[blks.length-1]+5);for(let i=1;i<=6;i++)blks.push(blks[blks.length-1]+1);let ts=T0;for(const b of blks){ts+=1000;fa.processTick(mk({wallet:'0xw',bnb:0.05,blk:b,ts}),{emitFactors:false});}});
f=fa.buildFactorMap('0xt',T0+20000);
console.log('P15-gap', f.blockGapLe1Pct16, f.blockGapLe1Pct64, JSON.stringify(fa.getTokenState('0xt')._blockGapRing));
fa=runFA({},()=>{}); const fslow=fa._buildFactorMap(fa.getTokenState('0xt'),T0+60000,{neededKeys:['age']});
console.log('P16-needed', T4E.filter(k=>fslow.hasOwnProperty(k)).length, 'absent='+T4E.filter(k=>!fslow.hasOwnProperty(k)).length, 'eff='+fslow.bundledEffBuyers300, 'cur='+fslow.curBlockTotalBnb, 'maxSingle='+fslow.maxSingleBuyTickBnb);
```

实测输出（P0–P16 摘要）：
```text
P0 81 c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72
P1-default {"present":81,"z":38,"nul":42,"eff":1,"launch":0,"bundle2":null,"cur":null,"gap":null}
P2-bundle {"bundleClusterSize":2,"bundleClusterSharePct":83.3,"bundleClusterAmountRatio":1.4999999999999998,"bundleClusterEvenGap":1,"bundleClusterSameTrader":50,"maxBlockBuyCircPct":66.7,"bundleClusterHoldCircPct":66.7,"top2BundleClusterHoldCircPct":100,"top3BundleClusterHoldCircPct":100,"evenClusterHoldCircPct":0,"evenClusterWallets":0,"evenClusterGroups":0}
P3-even {"evenClusterHoldCircPct":100,"evenClusterWallets":3,"evenClusterGroups":1,"bundleClusterSize":1,"bundleClusterSharePct":33.3}
P4-launch {"launchBundleClusterSize":5,"launchBundleClusterSharePct":60,"launchEqualClusterWallets":5,"launchEqualClusterBnb":0.15,"launchBigBuyBnb":0,"launchFirstBlockWallets":5,"launchFirstWaveWallets":10,"launchSellBundleClusterSize":0,"launchBuyBundleWaves":2,"launchBuyBundleDominancePct":100,"launchBundleWaveMinWallets":5,"launchBundleWaveMaxBnb":0.15,"launchBundleWaveMaxWalletBnb":0.03,"launchFirstSecondBuyBnb":0.25,"launchPostFirstSecondMaxWalletBuyBnb":0}
P5-launch-defer {"chain":{"size":5,"f0":5,"wave":8,"eqW":7},"lateFirst":{"size":0,"f0":0,"wave":0,"eqW":0},"reverse":{"size":0,"f0":0,"wave":0,"eqW":0}}
P6-curblock {"curBlockBuyBnb":0.3,"curBlockChgPct":20,"curBlockSellBundleDump":0,"curBlockSellSharePct":0,"curBlockTotalBnb":0.3,"peakMcapBnb":12,"prevBlockChgPct":25,"prevBlockSellSharePct":0,"sellStreakBlocks":0}
P7-liq {"blockLiquidityMedBnb":0.75,"blockLiquidityCv":0.577,"singleSellerBlockSellBnb":1.45,"bundleBlockDensityPct":null,"bundle2WalletBnbSharePct":0,"maxBlockBuyBnb":0.8,"top2BlockBuyBnb":1.3,"prevBlockSellSharePct":100,"prevBlockChgPct":0,"sellStreakBlocks":1,"curBlockTotalBnb":0.1}
P8-sbeq {"sbEqBnbPairCount":2,"sbEqBnbPairSellSharePct":50,"exactRoundTripWalletSharePct":0,"exactRoundTripSellSharePct":25,"crossWalletExactSellCount":1}
P9-roundtrip {"exactRoundTripWalletSharePct":100,"exactRoundTripSellSharePct":100,"crossWalletExactSellCount":2,"sellShare":0}
P10-es {"fresh10":1,"prior3":0,"loose5":1,"medfail":0,"empty":null}
P11-eq 0 8
P12-fb {"early":{"firstBlockBuyShare":null,"firstBlockBuySupplyPct":30,"firstBlockRiseFromLaunchPct":122.41,"firstBlockBuyAmountSharePct":100,"firstBlockBuyTotalBnb":0.3,"firstBlockBuyMaxWalletBnb":0.2},"late":{"firstBlockBuyShare":0.4285714285714286,"firstBlockBuySupplyPct":30,"firstBlockRiseFromLaunchPct":122.41,"firstBlockBuyAmountSharePct":42.86,"firstBlockBuyTotalBnb":0.3,"firstBlockBuyMaxWalletBnb":0.2}}
P13-fbb {"tokenAgeSecSinceFirstBigBuy05":7,"tradedBlkCountSinceFirstBigBuy05":4,"tradesPerSecSinceFirstBigBuy05":0.714,"minMaxBlockSpanSinceFirstBigBuy05":4,"launchToFirstBigBuy05Sec":3,"buyVolumeBnbSinceFirstBigBuy05":1.75,"tokenAgeSecSinceFirstBigBuy08":6,"tradedBlkCountSinceFirstBigBuy08":3,"tradesPerSecSinceFirstBigBuy08":0.5,"minMaxBlockSpanSinceFirstBigBuy08":2,"launchToFirstBigBuy08Sec":4,"buyVolumeBnbSinceFirstBigBuy08":1.05}
P14-bundledAvg 0.0668 3
P15-gap 37.5 35.29 [5,5,5,5,5,5,5,5,5,5,5,1,1,1,1,1,1]
P16-needed 69 absent=12 eff=1 cur=null maxSingle=0
```

### 8.19 补充探针（P17–P23，实跑）

```js
// 运行：必须从 richer-js 仓库根目录执行 `node - <<'EOF'`（下方 require('./src/...') 是相对仓库根路径；勿在 /tmp 等其它 cwd 执行）
const FA=require('./src/services/FourMemeFactorAggregator.js');
const T0=1700000000000;
const mk=(o={})=>({token_address:'0xt',trade_type:o.type||'buy',trader_address:o.trader!==undefined?o.trader:(o.wallet||null),sender_address:o.sender!==undefined?o.sender:(o.wallet||null),price_bnb:o.price!==undefined?o.price:1e-8,price_usd:6e-6,bnb_amount:o.bnb!==undefined?o.bnb:0.1,token_amount:o.tok!==undefined?o.tok:1e7,offers:0,funds_bnb:0,block_number:o.blk!==undefined?o.blk:100,timestamp:o.ts!==undefined?o.ts:T0+1000,tx_hash:'0x'+Math.random(),log_index:o.li||1,...(o.vt!==undefined?{vt:o.vt}:{})});
// P17 T172 大户合并
let fa=new FA({fourmemeWs:{factorParams:{launchBundleWinMs:100000}}}); fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9});
let li=1;
for(const o of [['0xbig',0.846,300],['0xa',0.1358,300],['0xb',0.1358,300]]) fa.processTick(mk({wallet:o[0],bnb:o[1],blk:o[2],ts:T0+1000+li*100,li:li++}),{emitFactors:false});
let f=fa.buildFactorMap('0xt',T0+5000);
console.log('P17-t172', f.launchBigBuyBnb, f.launchEqualClusterWallets, f.launchEqualClusterBnb);
// P18 equalBundle direct vs shuffled defer
function eqRun(order){const fa=new FA({});fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9});const ts=[];for(let i=1;i<=8;i++)ts.push({wallet:'0xw'+i,bnb:0.02,blk:500,ts:T0+1000+i});ts.push({wallet:'0xw9',bnb:0.05,blk:501,ts:T0+2000});if(order===null){for(const t of ts)fa.processTick(mk(t),{emitFactors:false});}else{for(const t of ts)fa.processTick(mk({...t,sender:null}),{emitFactors:false,deferWallet:true});for(const i of order){const t=ts[i];fa.applyWalletTick(mk({...t,sender:t.wallet,price_accepted:true}),{emitFactors:false});}}return fa.getTokenState('0xt')._maxEqualBundleWallets;}
console.log('P18-eq', JSON.stringify({direct:eqRun(null),chain:eqRun([...Array(9).keys()]),shuffle:eqRun([8,0,1,2,3,4,5,6,7]),reverse:eqRun([8,7,6,5,4,3,2,1,0])}));
// P19 sbEq arrival reverse
function sbRun(reverse){const fa=new FA({});fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9});const rows=[{type:'sell',bnb:0.2,li:1,blk:300},{type:'buy',bnb:0.2,li:2,blk:300}];if(reverse)rows.reverse();for(const r of rows)fa.processTick(mk({wallet:'0xw',...r,ts:T0+1000}),{emitFactors:false});return fa.buildFactorMap('0xt',T0+2000).sbEqBnbPairCount;}
console.log('P19-sbeq-order', JSON.stringify({normal:sbRun(false),buyFirst:sbRun(true)}));
// P20 rt wave pos direct vs defer out-of-order
function waveSetup(){const fa=new FA({});fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9});const st=fa.getTokenState('0xt');st._positions=new Map([['default',{buyTime:T0+1200,buySignalAt:T0+1200,buyPriceBnb:1e-8,_pwRtWaveGroups:new Map(),_pwRtWaveMax:0}]]);st._lastPositionKey='default';return fa;}
fa=waveSetup(); fa.processTick(mk({type:'buy',wallet:'0xw1',li:1,ts:T0+1500,tok:1000}),{emitFactors:false}); fa.processTick(mk({type:'sell',wallet:'0xw1',li:2,ts:T0+2000,tok:1000,vt:T0+2000}),{emitFactors:false});
const directW=fa.getTokenState('0xt')._positions.get('default')._pwRtWaveMax;
fa=waveSetup(); fa.processTick(mk({type:'buy',sender:null,li:1,ts:T0+1500,tok:1000}),{emitFactors:false,deferWallet:true}); fa.processTick(mk({type:'sell',sender:null,li:2,ts:T0+2000,tok:1000}),{emitFactors:false,deferWallet:true}); fa.applyWalletTick(mk({type:'sell',sender:'0xw1',li:2,ts:T0+2000,tok:1000,vt:T0+2000}),{emitFactors:false}); fa.applyWalletTick(mk({type:'buy',sender:'0xw1',li:1,ts:T0+1500,tok:1000}),{emitFactors:false});
const f2=fa.buildFactorMap('0xt',T0+3000);
console.log('P20-rtwave', JSON.stringify({directWave:directW,deferOutOfOrderWave:fa.getTokenState('0xt')._positions.get('default')._pwRtWaveMax,deferExactSellShare:f2.exactRoundTripSellSharePct}));
// P21 streak rounding / carry
fa=new FA({}); fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9,platform:'fourmeme'});
fa.processTick(mk({wallet:'0xb',bnb:0.50004,blk:100,ts:T0+1000,price:1e-8}),{emitFactors:false});
fa.processTick(mk({wallet:'0xs',type:'sell',bnb:0.49996,blk:100,ts:T0+1100,price:1e-8,li:2}),{emitFactors:false});
fa.processTick(mk({wallet:'0xb',bnb:0.1,blk:101,ts:T0+2000,price:2e-8}),{emitFactors:false});
f=fa.buildFactorMap('0xt',T0+2500);
const p1={prevSell:f.prevBlockSellSharePct,prevChg:f.prevBlockChgPct,streak:f.sellStreakBlocks,curChg:f.curBlockChgPct,curTotal:f.curBlockTotalBnb};
fa.processTick(mk({wallet:'0xb',bnb:0.1,blk:102,ts:T0+3000,price:1.5e-8}),{emitFactors:false});
f=fa.buildFactorMap('0xt',T0+3500);
console.log('P21-streak', JSON.stringify({after101:p1,after102:{prevSell:f.prevBlockSellSharePct,prevChg:f.prevBlockChgPct,streak:f.sellStreakBlocks,curChg:f.curBlockChgPct}}));
// P22 block-null write gates
fa=new FA({}); fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9});
for(let i=0;i<3;i++) fa.processTick(mk({wallet:'0xw'+i,bnb:0.05,blk:null,ts:T0+1000+i}),{emitFactors:false});
f=fa.buildFactorMap('0xt',T0+2000);
console.log('P22-blocknull', JSON.stringify({evenGroups:f.evenClusterGroups,evenWallets:f.evenClusterWallets,amountsLen:fa.getTokenState('0xt')._buyAmountsAll.length,blockBuyAggSize:fa.getTokenState('0xt')._blockBuyAgg.size,launchFirstBuysSize:fa.getTokenState('0xt')._launchFirstBuys.size,curBlockTotal:f.curBlockTotalBnb}));
// P23 block density threshold 4 closed blocks
fa=new FA({}); fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9});
li=1; for(const [blk,n,amt] of [[600,6,0.05],[601,6,0.05],[602,3,0.05],[603,6,0.05],[604,6,0.05]]) for(let i=0;i<n;i++) fa.processTick(mk({wallet:'0xw'+blk+'_'+i,bnb:amt,blk,ts:T0+1000+li*100,li:li++}),{emitFactors:false});
f=fa.buildFactorMap('0xt',T0+10000);
console.log('P23-density', JSON.stringify({density:f.bundleBlockDensityPct,bundle2:f.bundle2WalletBnbSharePct,closed:fa.getTokenState('0xt')._buyBlockCount,bundleBlocks:fa.getTokenState('0xt')._bundleBlockCount,microStreak:f.microBundleBlockStreak,microCount:f.microBundleBlockCount}));
```

实测输出（P17–P23）：
```text
P17-t172 1.1176 0 0
P18-eq {"direct":8,"chain":8,"shuffle":1,"reverse":1}
P19-sbeq-order {"normal":1,"buyFirst":0}
P20-rtwave {"directWave":1,"deferOutOfOrderWave":0,"deferExactSellShare":100}
P21-streak {"after101":{"prevSell":50,"prevChg":null,"streak":1,"curChg":100,"curTotal":0.1},"after102":{"prevSell":0,"prevChg":100,"streak":0,"curChg":-25}}
P22-blocknull {"evenGroups":1,"evenWallets":3,"amountsLen":3,"blockBuyAggSize":0,"launchFirstBuysSize":3,"curBlockTotal":null}
P23-density {"density":100,"bundle2":100,"closed":4,"bundleBlocks":4,"microStreak":2,"microCount":4}
```

---

## 9. 停用模块耦合 / 默认值 / getFactorKeys

- T4e 81 键**无** narrative/issuer/gmgnEntry/cheat/factorPreBuy 投影键；不依赖 `SharedFaState` 的名单/override/fresh/market；停用服务开关（`onlineProfile`/`gmgnWalletStats`/`gmgnPreBuy`/`accountHealthCheck`/`gmgnEntryCheck`）不影响 T4e 键或写点。
- 间接耦合只经 T4a/T4b/T4c/T4d/T4f 状态：`_circTokens/_walletNetTokens/_buyerAddresses/_tradedBlockPrices/_tradedBlockCount`（T4a）、`firstTickAt`（T4a；`launchToFirstBigBuyXXSec` 与 `_launchWindowAdvance`）、`firstBlockNumber/totalBuyBnb/_minRelPriceBnb/_firstBuyPriceBnb/_relFirstPriceBnb/_firstBuyAt/_firstBlockBuyBnb/_firstBlockBuyTokens/_firstBlockBuyBnbAmount/_firstBlockLastRelPriceBnb`（T4a；firstBlock/rise 读点）、`_activityEvents`（T4b）、`_relHighestPriceBnb`（T4c）、`_slowDevBuyRing`（T4d）、`_evenBuyBuckets`（**T4d 写/T4e 只读**）、`_blockGapRing`（T4b）、`_firstBlockBuyerBnb/_positions/_bundleCountingSince`（T4f）。默认值方向不得擅自改：空态 38 零/42 null/1 见 §2.3。
- `getFactorKeys()`（JS 探针）：T4e 不改探针行为；空实例 JS 490 键/sha `07d95b...`；Rust 侧 `get_factor_keys` 期望按已实现切片参数化（T4a 61 / T4a+T4b 143 / T4a+T4b+T4c 200 / 再加 T4e 81 且无重复=**281**（若 T4d 未先落；若 T4d 先落加 75 →356；以实际切片集合为准），T4i 最终 490）。T4e 81 键中无渐进键（全部完整路径恒在场）。
- `_maintainCls=false` 不影响 T4e 键/写点（T4e 不写 `_clsTicks`）；`grade/cheat` 无耦合。

### 9.1 fixture / harness 约定（jsOnly、helper 投影、events tick、inert pos）

- **顶层元数据**：fixture JSON 含 `schemaVersion, fixtureId, slice, file, module, baselineCommit, nodeVersion, generatedBy, sourceSha256, description, projection, expectIds, eventsExpectCount, config, clock, shared, notes, ops, expect, events, fixtureSha256`。`projection` 含 `slice:"M1-T4e", mode, sliceKeys(81), sliceKeyCount:81, sliceKeySha256, fullFactorsProjected, projectionKeys(281), projectionKeyCount:281, factorKeysProjection:"T4a∪T4b∪T4c∪T4e(281)", getFactorKeysSliceCount:281, expectIds`；`mode==="mixed"` 时另有 `modes:["neededKeys","subset"]`（§12.1）。
- **jsOnly 约定**：仅对 JS 动态类型 quirk 使用。fixture 顶层 `jsOnlyExpectIds`（仅非空时输出，缺省 `[]`）列出 jsOnly 期望 id；对应 op 标 `"jsOnly":true` 且其 `expectId` 必在 `jsOnlyExpectIds` 内（录制器校验子集关系）。JS 录制照常执行并记录真实结果（如 `$jsThrow`）；**Rust parity harness 跳过 `jsOnlyExpectIds` 对应 op（不执行）与对应 expect 断言**，其余 op 正常执行。本轮唯一 jsOnly：`errStrTokenAmount`——`processTick` 的 `tick.token_amount:"100000000"`（字符串）→ JS `_roundTripNoteTick`/`rtAmountKey` 抛 `TypeError: tokenAmount.toPrecision is not a function`，expect 为 `{"$jsThrow":{"name":"TypeError","message":"tokenAmount.toPrecision is not a function"}}`（§1.4 #19）。
- **`callBundleClusterFactors` 投影**：expect 形状 `{factors, out}`；`factors` **只投影 T4e 11 键**（丢弃 T4d `maxBlockBuyCircPct`）；`out` 只含 10 键 `blk/wallets/windowBuyBnb/circTokens/maxBlockBuyTokens/maxBlockBuyBlk/maxAllBlockHoldTokens/top2UnionHoldTokens/top3UnionHoldTokens/evenUnionHoldTokens`（**丢弃 `out.maxBlockBuyHoldTokens`**，T4d helper 调试字段）。
- **events 记录口径**：每条 `{instance, name, tokenAddress, tick, factors}`；`tick` **固定 8 字段**：`token_address, trade_type, price_bnb, price_usd, block_number, timestamp, tx_hash, log_index`（不含 `trader_address/sender_address/bnb_amount/token_amount` 等）；`factors` 按该 op 的投影模式（full fixture 为 81 键全投影）。
- **inert pos 哨兵（T4f `_positions` patch 用）**：patch value 形如 `{buyTime, buySignalAt, buyPriceBnb:1e-8, highestPriceSinceBuyBnb:1e9, highestPriceSinceBuyAt:0, mcap40TokenAgeSec:0, highestHoldersSinceBuy:1e9, highestHoldersSinceBuyAt:0, peakProfitPct:1e9, _pwRtWaveGroups:Map(), _pwRtWaveMax:0}`；其中 **哨兵 4 键** `highestPriceSinceBuyBnb=1e9`、`peakProfitPct=1e9`、`mcap40TokenAgeSec=0`、`highestHoldersSinceBuy=1e9` 用于阻断非 T4e pos 写点。`patchTokenState` 必须原样种入全部键，`getTokenState` 必须原样回显（不补默认值/不覆写/不改写类型）；T4e `_roundTripNoteTick` 仅可改 `_pwRtWaveGroups/_pwRtWaveMax`，哨兵 4 键须保持不变（fixture 录制器断言）。

---

## 10. 测试锚（现有 JS 单测，行为重放清单 / 基线状态 / 源码锁处理）

> 全为零 DB 零网络；本机 Node v23.4.0 实跑（基线 `093732b3`）。「基线红」为与本次 T4e 无关的既有失败/陈旧版本断言，**不得当 T4e 实现回归**；Rust 重放只取行为段，源码锁改结构断言。

| 测试文件 | T4e 相关段 / 关键断言 | 实跑结果 / 重放说明 |
|---|---|---|
| `test/_test_bundle_block_density.cjs` | 全部 8 项：`<4` 闭合 null（测试标题写 8 陈旧）、≥3 钱包做市、单笔≥0.3、大额下界 0.299/0.3、bundle2 加权 33.33/100/0、尘埃门 <0.01 不进块表 | **8/0 exit0**；全部行为重放（注意阈值 4 §8.6） |
| `test/_test_bundle_cluster_factors.cjs` | A BITCAT（size5/share52.6/ratio1/evenGap1/sameTrader100/maxBlockBuyCircPct63.3/分母197.36M）、B 巨鲸（size1/share48/ratio0/evenGap0/trader100/maxBlk45.4）、C 窗边界（恰 cutoff 留/1ms 出局+maxBlockBuyCircPct 全史不回零）、D 非首买不进簇（复买只计分母）/E 逆序乱序 bit 一致（仅限无「晚到更早首买跨 cutoff」场景；§2.5 五键结构性不收敛反例见 §8.17 P24）、F 裁剪（`_bundleEvents` 80→36、`_blockBuyAgg` 71→27、窗内簇完整）、G 流通分母、H 空窗零值+探针、I bundleWinMs 覆盖/blk 缺失、J 源码锁、K StrategyEngine/ConditionEvaluator | **92/0 exit0**；A–I/K 行为重放（maxBlockBuyCircPct 相关读点归 T4d helper）；J 改结构断言 |
| `test/_test_launch_bundle_factors.cjs` | A Agentum（size4/share43.7/快枪等额归0/冻结后 eq3 .4455/share40.1/冻结恒定）、B Konasu 同块等额（eq3 .6/size3 share52.2）、C defer 价格段全0/乱序收敛 size3 eq3 share60、D 尘埃等额不聚簇、E FLY 两钱包等额不触发/尘埃分母、G 源码防 Date.now/分母口径、H 键集探针/FactorBuilder、I 首两波 f0=4 wave=8、J 波长 2000/2001 边界、K 纯卖块/波窗全块、L f0<2 真值/跨块去重、M 乱序回推、N 触发出窗行不入 map | **141/0 exit0**；A–I/K–N 行为重放；G 源码改结构断言 |
| `test/_test_even_cluster_factors.cjs` | A 案源（groups2/wallets6/hold74.3/单块14.9/top3 44.6）、B 2 钱包不聚簇、C 并集去重、D 清仓归零、E 尘门 .0099、F 逆序/defer bit 一致、G 探针/透传/门适用、H 写点源码锁、I T78 微差四位桶/跨档不并/6位严格键禁复活 | **26/0 exit0**；A–G/I 行为重放；H 改结构断言 |
| `test/_test_slow_develop_factors.cjs` | A 一姐形状精确值（`sinceLaunchTrades` T4a + `bundledAvgTradeBnb300/bundledEffBuyers300`）、B 2% 邻格合并、C 0.001 尘买不入簇、D 复买同钱包、E defer 乱序 parity、F 窗口裁剪、G 卖行/纯卖票、H 空态零值与探针 | **17/0 exit0**；T4e bundledAvg 专门测试（T236；**plan T4e 清单未列**）；A–H 行为重放（`sinceLaunchTrades` 归 T4a） |
| `test/_test_peak_mcap_factor.cjs` | A1–A5 真 FA `peakMcapBnb`：空态 null、round4、尘 tick 不推进峰、新峰/卖回落不改峰、`totalSupply` 缺失/0 null、与 `_relHighestPriceBnb` 同源、defer 一致、full/subset/cheap Object.is、探针 | **6/0 exit0**；全部属 T4e `peakMcapBnb` 读点行为重放 |
| `test/_test_mm_rhythm_factors.cjs` | A `tradesPerSecSinceLaunch`（T4a）、B `blockGapLe1Pct64` 精确值 [0,1,4,1]→75、C 环尾裁剪 64、D 环不足 2 gap→null、E 乱序负间隔钳 0、F 探针收键、G chg 键（T4c） | **rc0（6 组断言全过）**；B–E（T4e `blockGapLe1Pct64`）行为重放（ring 由 T4b 写）；A/F/G 归 T4a/T4c |
| `test/_test_mm_exact_roundtrip_arm.cjs` | A 纯函数/注册 + B1–B7 真 FA T4e `exactRoundTripWalletSharePct/SellSharePct/crossWalletExactSellCount`（含 defer 乱序多序位一致） | **12 通过 / 6 失败 exit1**：A2/A3/B1–B7 真 FA 行为全过；失败 A1/C1/C3/C4/D1/D3 为注册表版本/臂顺序/源码锁陈旧（非 T4e 回归）；T4e 重放 A2/A3/B1–B7 |
| `test/_test_first_block_buy_supply_pct.cjs` | 数值段（totalSupply=0→null；无块→null；首块全卖→0；8e7/5e7=15% 等）；末尾“字符串 token_amount”用例 | **exit1 基线红**：在 `tok:'100000000'` 触发 `TypeError: tokenAmount.toPrecision is not a function`（JS L161 `rtAmountKey`←`_roundTripNoteTick` L3558）；前置数值断言通过。原因 §1.4 #19；Rust 只重放数值输入段，字符串用例标 `jsOnly` |
| `test/_test_first_block_exit.cjs` | A–E 首块买入钱包出口（FA `_firstBlockBuyerBnb`/`_fbExitAt`/`getFirstBlockBuyerExit`、3s 窗、资格过滤、clear/再买、defer≡直推） | **30/0 exit0**；**归属 T4f**（`_firstBlockBuyerBnb` 写点与出口 API 属 T4f）；T4e 仅只读 `_firstBlockBuyerBnb` 产 `firstBlockBuyMaxWalletBnb`（fixture patch 种子）；不作 T4e 行为验收项 |
| `test/_test_mm_first_block_pump_fade_arm.cjs` | A1–A6 FA 两键（50/25 精确、地板锚、离群/尘/无块、defer 乱序、探针/透传、SHAmy 案）+ B 臂/C 门行 | **10 通过 / 6 失败 exit1**：A 全过；B1/B3/B4/B6、C1/C3 为 FP/注册表版本/臂顺序/源码锁陈旧（如 B6 期望 `mm_big_block_buy` 实际 `mm_first_block_pump_fade`）；B2/B5/B7/C2 过。T4e 重放 A 全段 |
| `test/_test_mm_first_block_small_bundle_arm.cjs` | A/B/C 臂注册 + D1–D4 真 FA（QRT 首块 6 钱包 total .7132/max .1485、大额混小、尘首块、探针） | **8 通过 / 5 失败 exit1**：A2/A3/B2/B3/C2/D2/D3/D4 过；A1/B1/C1/C3 陈旧注册/版本/顺序；D1 FA 值断言通过但 final deepEqual 因后增臂 `mm_small_bundle_share_high` 也命中多出一项 |
| `test/_test_mm_micro_bundle_streak.cjs` | A/B/C 臂注册 + D1 真 FA 3 块 6×0.05 streak=3/断块/不足/中位>0.08、D2 defer 乱序一致 | **11/0 exit0**；D1/D2 全行为重放 |
| `test/_test_mm_multi_wallet_bundle_arm.cjs` | B1–B11 真 FA：bundle4WalletBuyerSharePct 无买 null/基本80/跨线补入80/卖不计/重叠去重100/开放块/乱序66.67/晚到差量/探针/median 口径/乱序 | **18 通过 / 4 失败 exit1**：B1–B11 全过；A1/C1/C3/D1 为注册表版本/政策顺序陈旧（C1 清单新增 `mm_reg_launch_bundle_cluster_dom` 等）；T4e 重放 B 全段 |
| `test/_test_mm_small_bundle_share_high_arm.cjs` | B1–B7 真 FA：smallBundle5 合格/边界 avg=0.2 不合格、掉线、并集、当前块、乱序、maxSingleBuyTickBnb、探针 | **16/0 exit0**；B1–B7 行为重放 |
| `test/_test_mm_thin_main_blocks_arm.cjs` | A/B/C 臂注册 + C4/C5 真 FA 最早两波次块（回本猴/BUBBLECOIN 形状，`launchBundleWaveMinWallets/MaxBnb/MaxWalletBnb`） | **8 通过 / 4 失败 exit1**：A2/A3/B2/B3/B4/C2/C4/C5 过；A1/B1/C1/C3 陈旧版本/类型清单（新增 T429 类型）/臂顺序/源码锁 |
| `test/_test_mm_uniform_buy_amount.cjs` | D1–D5 真 FA：案源 coreCount10/ratio1.75、尘单排除、9 笔/2.5 倍边界、defer 乱序、空 0/null | **14/0 exit0**；D 全行为重放 |
| `test/_test_mm_first_big_buy_blocks_arm.cjs` | D1–D6 真 FA：05/08 读数（首大买入块、年龄/块数/笔速/跨度/延迟/同期买额）、边界 0.4999/0.5/0.7999/0.8、放行/门、defer 12 键一致、FactorBuilder | **15/0 exit0**；D 全行为重放 |
| `test/_test_mm_first_big_buy_stale_arm.cjs` | D1/D2 真 FA：08 锚块 0.8B、now+20 放行/+20.1 命中/+38 命中；无 ≥0.8 块 null；仅 0.5 块不设 08 锚 | **10/0 exit0**；D 行为重放 |
| `test/_test_mm_double_giant_block.cjs` | A1–A8 FA `top2BlockBuyBnb`：两块 1.5→3.0、3+0.5→3.5、同块多笔去重 2+1=3.0、三块取 3+2=5、后到顶替、无买 0、探针、token 量最大≠BNB 最大反证 | **14/0 exit0**；A 全行为重放 |
| `test/_test_mm_giant_buy_block_arm.cjs` | B1–B5 FA `maxBlockBuyBnb`：SAFUPILL 5.9702、同块累加3.2、跨块0.8、单调不回退、defer 乱序、无买0 | **17/0 exit0**；B 全行为重放（C/D 门层归 M3） |
| `test/_test_mm_low_block_liquidity_arm.cjs` | D1 真 FA `blockLiquidityMedBnb`（≤0.22 算出、豁免/命中） | **6 通过 / 5 失败 exit1**：A2/A3/B2/B3/B4/D1 过；A1/B1/C1/C2/C3 陈旧注册/版本/顺序/源码锁；C2 因 `market_maker_rhythm_pit.condition` 已含 `blockLiquidityMedBnb`（注册表演进） |
| `test/_test_mm_pure_pair_arm.cjs` | B1–B14 真 FA：`bundle2WalletBnbSharePct` 案源100/混合40/大+小55.56/开块null/开盘簇47.37/尘门0；B7 defer 链序；B8 乱序收敛（事故66.67→40）；B9/B10 差量/补齐；B11 5040 排列 bit；B12 双计防；B13 blockLiquidity .2/.715；B14 singleSeller .85 | **37/0 exit0**；B 全行为重放（E 门层归 M3） |
| `test/_test_mm_split_t409.cjs` | B/C/D 注册表/腿/类型/短名；T4e 无 FA 键行为 | **47/0 exit0**；不属 T4e FA 行为验收（保留键存在性检查） |
| `test/_test_sellpoint_cur_block_factors.cjs` | A 真值表/边界/块切换/非可靠（A1 空态 null/无块不建、A2 -8.5/-8.49、A3 同块可靠胜/尘/outlier/chainLate 流量、A4 空块 carry-forward、A5 迟到旧块、A6 无块）；B curBlockTotalBnb 4 位；C sellShare;D dump D1–D4；E/F full/subset/cheap 一致；G4 迟到/defer；G5 full/subset/cheap Object.is | **23/0 exit0**；A–G 行为重放（G 源码锁改结构断言） |
| `test/_test_round0f_cur_block_buy.cjs` | A1–A6 curBlockBuyBnb：空 null/无块不建、累加/卖不增/4 位/0.05 线、块切换/迟到、同源 total/share、defer 一致、full/subset/cheap Object.is | **6/0 exit0**；全行为重放 |
| `test/_test_sellpoint_round0d_types.cjs` | 卖点类型注册/条件/短名/UI 模板 | **12/0 exit0**；不属 T4e FA 行为 |
| `test/_test_sellpoint_round0e_types.cjs` | round0e 类型注册/条件/MM 清单/短名 | **13/0 exit0**；不属 T4e FA 行为 |
| `test/_test_round0f_types.cjs` | round0f 类型注册/条件/短名 | **14/0 exit0**；不属 T4e FA 行为 |
| `test/_test_entry_small_sell_bundle_exit.cjs` | A 常量/卖腿形状/求值；B1–B10 FA 事件（案源10钱包 .061~.072、9 钱包、0.015/0.15 边、0.0149/0.1501、同钱包合并、超0.15出界、跨块、2/10 20% 成立、3/10 30% 不成立、后块买不算、同块买算、入场前后/清仓、多事件取最近、真实跌幅链路）；C1/C2 direct≡defer+同块乱序；D 门豁免；E 键登记/包校验 | **20/0 exit0**；B/C **reader 两键归 T4f 验收**（T4f `_entrySmallSellBundleFactors` + 持仓键）；T4e 只重放其写点状态（`_entrySmallSellBlocks/_entrySmallSellBundleCandidateBlocks/_walletFirstBuyBlock`）与 `curBlockSellBundleDump` 可先行验证；T4e 不实现/不验收 reader；D/E 归 M3/策略 |
| `test/_test_post_fill_wash_exit.cjs` | A1–A10 FA sbEqBnb 真值（初 0/null、同块 .3→.3、|ln| .9e-6/.1.1e-6、先买后卖、跨块、同钱包、多卖多买最小 li、defer、KEEP 裁剪、探针）；B getPostFillWashStats（T4f）；C/D/E 引擎/腿/源码；F 事故链 | **32/0 exit0**；A 全行为重放；B 归 T4f；C–F 归 T4f/M3 |
| `test/_test_post_fill_rt_wave_exit.cjs` | A1–A7 `getPostFillRtWaveStats`（无仓 null、无仓卖不记/建仓初 0、同块进出 1/2/3/4、非原数、跨钱包不计、组隔离、成交前不计/清仓重锚）+ E5/E6 窗后；D 源码锁；B/C/E 引擎/腿/事故 | **33/0 exit0**；A 中 T4e 写点（`_roundTripNoteTick` pos 波次）经 T4f 读点验证；A 全重放；D 改结构断言 |
| `test/_test_t280g_bundle_pump_exit.cjs` | A entryBundleBuyClusters 簇判定；B entryBundlePairGapSec；D defer 两阶段/乱序/缺块表 throw/裁剪300；E factorParams.bundlePumpMinWallets 覆盖；C 投影/包；F/G 卖腿条件 | **44/0 exit0**；A/B/D/E 全行为重放（含 D6 throw 正则/`D8` 事故）；C/F/G 归策略/M3 |
| `test/_test_traded_block_prune_survival.cjs` | A 事故反证/块链跨 prune、B 幂等/同块更新、C 源码、D 双实例隔离 | **9/0 exit0**；T4a 块链/T4c 键，**不属 T4e 81 键**（plan 误列则注明；T4e `_firstBigBuy` 只读链） |
| `test/_test_launch_price_p0.cjs` | A p0BnbFromMaxRaising、B fitFlapP0Bnb、C _perTokenLaunch、D flap 惰性拟合 | **13/0 exit0**；T4a launch_price 行为；T4e 仅 `firstBlockRiseFromLaunchPct` 引用 `_perTokenLaunch/floor`（T4a 已验收） |
| **补充（跨片）** `test/_test_circ_denominator_cap.cjs` | A 孙权分母、A2 top2=100、A3 全 ÷circ ≤100、B 正常票 bit 不变、C 负净、D 全清零值、E 恒等式、F defer 乱序、G 源码口径（含 G4 `_bundleClusterFactors` 签名） | **19/0 exit0**；T4a 已重放 `_circTokens`；**T4e 验收须覆盖 bundle/even ÷circ 键（A2/A3/E/F/G4）** |
| **补充** `test/_test_fourmeme_fa_factors.cjs` | 键集白名单（81 T4e 键全列）、getFactorKeys 删除集、trend/RSI 等 | **42/0 exit0**（依赖 `git show 7cbbdee` 历史文件；T4e fixture 不得依赖 `git show`） |
| **补充** `test/_test_backtest_trigger_factor_subset.cjs` | B4 含 T4e 键 `bundleClusterHoldCircPct/evenClusterGroups/top2BundleClusterHoldCircPct/bundledAvgTradeBnb300/bundledEffBuyers300` 等 Object.is | **18/0 exit0**；T4i 主导；T4e 纯读 helper 需与 T4i 共用同一实现 |
| **补充（联动）** `test/_test_mm_tail_quiet_arm.cjs` | D1 16 笔 tail/prevGap/maxTickGap/`blockGapLe1Pct16` | **8 通过 / 5 失败 exit1**（A1/B1/C1/C3 版本/臂表源码锁、D1 最终臂列表 deepEqual 陈旧；T4b 报告已列）；T4e 的 `blockGapLe1Pct16` 由本片 fixture 独立锁定 |
| **补充（联动）** `test/_test_organic_shape_memory.cjs` | 24/0 过；12 依赖键含 T4e 4 键（`blockGapLe1Pct16/bundle2WalletBnbSharePct/firstBlockBuySupplyPct/launchBundleClusterSharePct`） | **24/0 exit0**；T4i/T4g 主导；T4e 须保证 D 值 |

**源码锁处理**：上表各测试中正则/字符串源码锁（如 FA Lxxxx 注释/常量/函数名/模板版本/注册表版本）在 Rust 侧改为结构/行为断言或由 fixture 锁定；不得照搬 JS 源码文本。

---

## 11. Rust 结构建议与验收清单

### 11.1 模块建议（`rust/crates/richer-fa/src/`，沿用 T4a 扁平模块）

```text
src/
  bundle.rs          # _bundleClusterFactors（仅 11 键；不实现 maxBlockBuyCircPct 公式；集成层调用 T4d max_block_buy_circ_pct）、
                     #   _bundledAvgTradeFactors, _bundleTrackBlock/_bundleEvalBlock,
                     #   _buyBlockTrack/_buyBlockJudge/_registerClosedBuyBlock/_buyBlockWinSharePct,
                     #   _trackEqualBundleBuy/_settleEqualBundleBlock, _trackSmallBundle5Block, blockGap/firstBlock 读点
  roundtrip.rs       # rtApproxEq, rtAmountKey(to_precision), rtBookContribution, _rtBookRefreshMin,
                     #   _roundTripNoteTick（pos _pwRtWave 经 T4f note_post_fill_rt_wave 或逐字同式）, _noteSameBlockEqBnbPair
  cur_block.rs       # _updateCurBlockTick/_updateCurBlockReliable, _curBlockPriceFactors,
                     #   _prevBlockPriceFactors, _peakMcapFactor, _curBlockSellBundleDump
  entry_small_sell.rs# 仅 _trackEntrySmallSellBundle（写四状态字段）；不实现 _entrySmallSellBundleFactors reader（T4f 独占）
  launch.rs          # _launchWindowAdvance, _launchBundleFactors, launch 钱包段写 helper
  block_tables.rs    # _blockLiqMap/_blockFirstTsAll/_blockTickCountAll/_blockBuyAgg/_blockBuyBnbAll/
                     #   _blockBuyWalletsAll/_blockBuyWalletBnbAll/_multiWalletBlockBuyers/_maxBlockBuy* 写 helper
                     #   （不写 _evenBuyBuckets——T4d 写点；不实现 sweep/maxBlockBuyCircPct helper——T4d）
  t4e_factors.rs     # T4e 81 键发射编排 + neededKeys 占位/子集共用；调用上述纯函数与 T4d helper（12th 键）
  tests/fa_t4e_*.rs  # 单测 + fixture 驱动
```
- 既有文件修改：`state.rs`（强类型字段 + `TimeMs`，§3.4）、`types.rs`（`FaTick.timestamp: Option<TimeMs>`、`FaTick.vt: Option<TimeMs>`、`TimeMs=f64`、`TokenState` 嵌套类型、T4E_KEYS 常量；保留 T4b/T4c `PositionSeed` 既有字段，T4f 对齐 `PositionState`）、`encode.rs`（新字段快照/patch + camelCase 映射）、`process_tick.rs`（§5.1 槽位：步10/23/24/29）、`wallet.rs`（§5.2 槽位：步2/3/5/6/12/13/18；不写 `_evenBuyBuckets`）、`factor_map.rs`（§7.9 调用/发射；`now/TimeMs`；`build_subset_factor_map` 的 T4e 32 键由 T4i 接线；`maxBlockBuyCircPct` 由 T4d helper）、`config.rs`（常量，复用已有 factorParams；必确认 `bundle_pump_min_wallets` 等默认与 `FactorParams` 字段存在——T4a 已含 56 项；若无则补）；T4a/T4b/T4c/T4f/T4i 的 `now/timestamp` 签名同步 `TimeMs`。
- 依赖：仅 `richer-core`（`jsnum::{to_fixed,to_precision,parse_float,round,number_to_string}`、`launch_price::{resolve_launch_price_bnb,floor_launch_price_bnb}`、`fa_shared_constants::AGGREGATOR_ROUTER_ADDRS`）+ serde/indexmap；**不得**依赖 DB/网络/系统时钟/异步 crate。`entry-small-sell-bundle-exit.js` 常量以 Rust 常量复制（值与 JS 文件同文，单测锁定），不引入 JS 运行时依赖。

### 11.2 数值/类型/副作用硬约束

- 所有 `toFixed`/`toPrecision`/`Math.round` 走 `richer_core::jsnum`；禁止 `format!`/`f64::round()`；`Math.round(x*10)/10` 用 `jsnum::round`。
- 所有 `now` 显式入参；无 `SystemTime::now()`；`now`/`tick.timestamp`/`tick.vt`/`pos.buyTime`/`pos.buySignalAt`/`_bundleCountingSince` 全为 `TimeMs=f64`（§2.4，Lead 已裁），禁止截断小数。
- 集合保序：`IndexMap/IndexSet`；`_rtAmtBook.buyMin`、`_blockBuyWalletsAll`、`_bundleBlocks`、`_launchFirstBuys` 等插入序影响 `Σ` 浮点尾差/tie；`_launchFirstBuys` Map.set 既有键保序；`_evenBuyBuckets` 仅只读（T4d 写）。
- `_maxBuyBlockWallets` 与 `_blockBuyAgg[blk].wallets` 的 Set 引用语义必须保留（§3.2）。
- 错误：bundle 钱包段缺块表抛错文案逐字（§5.2）；`applyWalletTick` 无 state 既有错误；不吞错（不得 `unwrap_or_default` 冒充）。

### 11.3 验收清单（T4e）

1. `cargo test -p richer-fa` 全绿零警告；零 DB/零网络/无系统钟；数值无 `format!`/`f64::round()` 替代 `jsnum`。
2. **键数/哈希**：§1.1 81 键清单 sha `c70a58...` 复核；完整 `build_factor_map` 空态输出 81 键全部在场且默认与 §8.1 逐键相同；`get_factor_keys` 按已实现切片集合（T4a+T4b+T4c+T4e=281 若 T4d 未先落；若 T4d 先落含其 75 键=356；最终 T4i=490）；JS oracle 490/sha 记录。
3. **JS↔Rust 对拍**：§12 全部 fixture 经 compare.cjs（非浮点逐位、浮点 ≤1e-9、rounded 键精确十进制、缺失≠null、events 逐条）；**投影按 §12.1 模式**（full 81 全在 / neededKeys 记录 present+absent 划分 / subset 仅 requested / mixed 按 op 名区分）；`fa-t4e-default-001` 空态与各 family fixture 通过；`fa-t4e-vt-fractional-001` 必含整数+小数。
4. **JS 测试行为重放**：§10 所有可重放段；基线红仅是 §10 标注的陈旧版本/注册表/源码锁/字符串 TypeError，不作为 T4e 失败；源码锁改 Rust 结构断言。
5. **写点顺序/两段**：
   - 价格段：步10 `_noteSameBlockEqBnbPair` → 步23 `_bundleTrackBlock` → 步24 `_blockLiqMap/_updateCurBlockTick/_blockFirstTsAll/_blockTickCountAll` → 步29 `_updateCurBlockReliable`；
   - 钱包段：§5.2 步2/3/5/6/12/13/18a–g 精确顺序与门（**不写 `_evenBuyBuckets`——T4d**）；bundle 缺块表 throw（文案）；`emitFactors:false` 状态仍写；`applyWalletTick` emit 以 `tick.timestamp: TimeMs` 构建。
6. **分支精确单测**：`_bundleClusterFactors`（top2/top3 槽零和 quirk、evenGap size2、ratio raw、sameTrader null）、`_bundledAvgTradeFactors`（0.001、2%、effBuyers）、`_launchBundleFactors`（冻结/触发行不入窗、T172 0.19 合并、eq<3 归0、波长 2000/2001、firstSecond <1000、5000 帽）、`_firstBigBuySinceFactors`（0.5/0.8、链裁剪下界、负 buySince）、`_updateCurBlockTick`（rollover/carry/round/streak/迟到旧块）、`_curBlockSellBundleDump`（exact/loose/边界/int）、`_noteSameBlockEqBnbPair`（ln 边界/最小 li/KEEP/反向）、`_roundTripNoteTick`（toPrecision 桶/own/cross/重算/pos wave 顺序）、`_trackEqualBundleBuy`（block0/最后块不结算/乱序）、`_trackSmallBundle5Block`（跨线/掉线/avg 0.2）、`_trackEntrySmallSellBundle`（0.015/0.15+1e-9/前买/prune）。
7. **cross-path 断言按 §2.5 分类**：ordered defer ≡ direct；unordered defer 只对收敛类断言，**launch*/`bundleClusterSize/SharePct/AmountRatio/EvenGap/SameTrader`/`maxBlockBuyBnb/top2BlockBuyBnb`（`_blockBuyAgg.size>64` 且时间跨度 >2×`bundleWinMs` 的 prune 场景，Lead (c) 类）/`_maxEqualBundleWallets`/pos wave/`_blockBuyAgg.t` 全部结构性不收敛**，逐臂录 JS 期望并用独立 fixture 锁定（§8.17 P24 + `fa-t4e-blockbuyagg-prune-unordered-001`）。
8. **neededKeys/子集/mixed**：§7.9 占位表；`neededKeys:['age']` 69 在场/12 缺席（slow 总键 445）；32 fast keys subset 恰返 32 请求键、值与 full 逐键 `Object.is`；full/neededKeys/subset/mixed 投影按 §12.1（mixed 按 op 名 `buildNeededFactorMap`/`buildSubsetFactorMap` 区分期望形状）；T4d/T4i 共享 `_circDen` 与 T4d `max_block_buy_circ_pct` helper（T4e 不复制）。
9. **停用/默认**：81 键默认无 nar/gmgn/cheat 依赖；空态 38 零/42 null/1；`getFactorKeys` 探针行为不回退。
10. **记录与留痕**：新古怪行为回填 §13/`divergence.json`；Lead 按 `crate-dependency-adjudication.md` §6 同步 `ledger.json`/`test-matrix.json`；并同步 T4a/T4d/T4f/plan 的跨文档归属与 `TimeMs` 签名（本 spec 不改其它文件）。

---

## 12. Fixture 录制需求清单与 harness 改动

### 12.1 录制协议（复用 T4a §9.1 / codec）

- 目录：`rust/fixtures/fa/t4e/`（小 fixture 进 git）；录制脚本建议 `scripts/rust-parity/record-fa-t4e-fixtures.cjs` + `fa-t4e-fixture-harness.cjs`（复用 `core-fixture-codec.cjs`：`$jsNumber/$jsUndefined/$jsMap/$jsSet/$jsThrow`；固定 `Date.now`；不依赖 `git show`）。
- 顶层元数据：`schemaVersion, fixtureId, slice:"M1-T4e", file, module, baselineCommit:"093732b3", nodeVersion, generatedBy, sourceSha256, description, projection, expectIds, eventsExpectCount, config, clock, shared, notes, ops, expect, events, fixtureSha256`；`jsOnlyExpectIds` 仅非空时输出（§9.1）。`sourceSha256` 覆盖 FourMemeFactorAggregator.js / entry-small-sell-bundle-exit.js / launch-price.js。
- **顶层 `projection` 字段**：`{slice:"M1-T4e", mode, sliceKeys(81), sliceKeyCount:81, sliceKeySha256:"c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72", fullFactorsProjected, projectionKeys(281), projectionKeyCount:281, factorKeysProjection:"T4a∪T4b∪T4c∪T4e(281)", getFactorKeysSliceCount:281, expectIds}`；`mode==="mixed"` 时**必须**加 `modes:["neededKeys","subset"]`（同 fixture 多 op，按 op 名区分）。
- **投影模式（必须显式区分；不得对 neededKeys/subset 强制 81 全在）**：
  1. `mode:"full"`：完整 `buildFactorMap(token, now)` / full events（`_neededKeys=null`）→ T4e 81 键必须全部 `hasOwnProperty`（JS 运行断言），`expect.factors` 按 codec 编码全部 81 键；`presentKeys` 81、`absentKeys:[]`。
  2. `mode:"neededKeys"`：`_buildFactorMap(state, now, {neededKeys})` 慢路径 → 不要求 81 全在；记录 `{presentKeys: T4e∩present, absentKeys: T4e∩absent, values: {presentKey: value}}`（JS 实际响应的 T4e 键值；缺失/undefined 不补 null；`presentKeys ∪ absentKeys` 必须恰好覆盖 81 且互斥）。`neededKeys:['age']` 实测 present 69 / absent 12（12 个 `*SinceFirstBigBuy*`，§7.9.2/§8.17），返回对象总键 445；`neededKeys` 传 32 fast keys 时记录 32 请求键值与 absent 集（仍不套 81 全在）。
  3. `mode:"subset"`：`buildTriggerFactorMap(token, now, fastKeys32)` / `_buildSubsetFactorMap` → 返回对象恰为 requested 集合（实测 32 键，无额外键）；记录 `requestedKeys`、`actualKeys`、`values`（仅 requested）；断言 `actualKeys == requestedKeys`，不要求 81 全在；Rust 侧另与 full 同键值 `Object.is` 比较。
  4. **`mode:"mixed"`（同 fixture 多 op）**：顶层 `projection.modes:["neededKeys","subset"]`，所有期望按 op 的 `expectId` 存于 `expect` 对象；**按 op 名区分模式**：`buildFactorMap`→full 断言；`buildNeededFactorMap` op → neededKeys（期望形状 `{presentKeys, absentKeys, values}`，覆盖 81 划分）；`buildSubsetFactorMap` op → subset（期望形状 `{requestedKeys, actualKeys, values}`，`actualKeys == requestedKeys`）；`callBundleClusterFactors` op → `{factors, out}` 的 11 键/10 键投影（§9.1），不套 81 全在。`projection.expectIds` 列出全部 expectId 供工具核对。
- 其余编码：`-0/NaN/±Infinity` 用 `$jsNumber`；`events` 逐条记录 `{instance, name, tokenAddress, tick, factors}`，其中 **`tick` 固定 8 字段**：`{token_address, trade_type, price_bnb, price_usd, block_number, timestamp, tx_hash, log_index}`（§9.1）；`factors` 按该 op 的投影模式（full 为 81 键）。defer 两段分别录（价格段/钱包段），`applyWalletTick` 乱序按 op 顺序录（unordered arm 逐臂录 JS 期望，不得复用 direct oracle）。分数时间用 JSON number/`$jsNumber` 保留 f64 精度（不可截断为 int）。`jsOnly` op/expect 约定见 §9.1。
- **共享 fixture 录制约束**：所有期望必须由真实 JS 运行产生；对 path-dependent 用例（含 launch、bundleCluster* 无序 defer、`_blockBuyAgg` prune 下的 `maxBlockBuyBnb/top2BlockBuyBnb`），直接按各 arm 的真实 JS 输出录制（不要只录一个 oracle 后手算另一 arm）。

### 12.2 state 白名单 / patch 扩展（harness 与 Rust encode 同步）

**以现有 `scripts/rust-parity/fa-t4b-fixture-harness.cjs`（`SLICE_CONFIG` 143 键 / 41 字段，已含 `_positions/_firstBigBuyer/_walletEvents`）为基参数化扩展**（`fa-t4a-fixture-harness.cjs` 仍硬编码 T4a 61 键投影，不要在其上硬编码回退）；新增/扩展字段（均可 `getTokenState` 观察、可 `patchTokenState` 种状态）：

```text
_bundleEvents, _walletFirstBuyTs, _blockBuyAgg, _maxBlockBuyTokens, _maxBlockBuyBlk,
_maxBlockBuyBnb, _maxBlockBuyBnbBlk, _secondBlockBuyBnb, _secondBlockBuyBlk,
_maxBuyBlockWallets, _blockBuyWalletsAll, _blockBuyBnbAll, _blockFirstTsAll,
_blockTickCountAll, _multiWalletBlockBuyers, _blockBuyWalletBnbAll,
_smallBundle5BlockQualified, _smallBundle5WalletBlockCount, _maxSingleBuyTickBnb,
_buyAmountsAll, _rtWalletBuyTok, _rtWalletSellTok, _rtWalletExactCount, _rtAmtBook,
_rtTotalSells, _rtExactSellCount, _rtCrossExactSellCount, _rtArrivalSeq,
_sbEqBnbPairCount, _sbEqBnbSellCount, _sbEqBnbBlockSells, _sbEqBnbArrivalSeq,
_evenBuyBuckets, _buyBlockCount, _bundleBlockCount, _buyBlocks, _buyMaxBlock,
_buyBlockWinRing, _bundle2WalletBnb, _totalBuyBlockBnb, _blockLiqMap, _sellBlockMap,
_entrySmallSellBlocks, _entrySmallSellBundleCandidateBlocks, _entrySmallSellBundlePruneAt,
_walletFirstBuyBlock, _blkCur, _prevClosedBlkClose, _prevBlockStat, _sellStreakBlocks,
_bundleBlocks, _bundleMaxBuyBlock, _bundleCountingSince, _entryBundleBuyClusters,
_entryBundlePairMinGapSec, _bundleClusterTs, _pendingBundleBlock, _maxEqualBundleWallets,
_launchWindowClosed, _launchFrozen, _launchWalletBuys, _launchFirstBuys, _launchBuyBnb,
_launchBlkFirstTs, _launchWalletSells, _launchBlockSellWallets, _launchBlockBuys
```
> 其中 `_evenBuyBuckets` 写点归 T4d（T4e 只读），T4e 独立 fixture 通过 `patchTokenState` 种入。
- 另需读取/patch 的上游字段（已在 T4a/T4b/T4c/T4d/T4f 白名单或由各自补齐）：`_blockGapRing`（T4b）、`_slowDevBuyRing`（T4d）、`_relHighestPriceBnb`（T4c）、`_positions/_lastPositionKey`（T4f；最小 shape 需 `buyTime/buySignalAt/_pwRtWaveGroups/_pwRtWaveMax`，时间为 `TimeMs=f64`）、**`_firstBlockBuyerBnb`（T4f；注意 T4b harness 白名单当前不含它，需 T4f 或 T4e fixture 临时补入）**、`_activityEvents`、`_tradedBlockPrices/_tradedBlockCount`、`_circTokens/_walletNetTokens/_buyerAddresses`、`_firstBuyAt/_firstBlockBuyBnb/_firstBlockBuyTokens/_firstBlockBuyBnbAmount/_firstBlockLastRelPriceBnb`、`firstTickAt/firstBlockNumber/totalBuyBnb/totalSupply/_minRelPriceBnb/_firstBuyPriceBnb/_relFirstPriceBnb`；`_evenBuyBuckets` 写点归 T4d，T4e 独立测试用 patch 种子（可用 `$jsMap` 钱包桶 Set）。
- 编码：**JSON 嵌套键名保持 JS camelCase（`_blockBuyAgg` 内 `t/b/bnbB/wallets`、`_rtAmtBook` 内 `buyMin/sells/c/min1/min2/w1/maxSellOrd`、`_entrySmallSellBlocks` 内 `bn/ts/perW/qualCount`、`_pendingBundleBlock` 内 `block/buckets`、`_blkCur` 内 `bn/buyBnb/sellBnb/buyTrades/sellTrades/relClose/relLogIdx/lastTs`、`_bundleBlocks` 内 `firstTs/wallets/total/counted`、`_launchFrozen` 内 15 键同 JS 字段名；Rust struct snake_case 必须显式映射）**；`_blockBuyAgg`（Map 数值键→对象含 wallets Set）、`_rtAmtBook`（Map String→对象含 buyMin Map/sells 数组/c 对象，Infinity 用 `$jsNumber`）、`_entrySmallSellBlocks`（Map 数值键→对象含 perW Map）、`_pendingBundleBlock`（对象含 buckets Map）、`_bundleBlocks`（Map 数值键→对象含 wallets Set）、`_buyBlocks`（Map 数值键→对象含 wallets Set）、`_launchFirstBuys`（Map→对象）、`_blkCur/_prevBlockStat/_launchFrozen`（对象）、`_sbEqBnbBlockSells`（Map 数值键→数组）、`_smallBundle5*`（Set/Map）、`_maxBuyBlockWallets`（`$jsSet`，并测与 `_blockBuyAgg[blk].wallets` 共享引用/prune 后独立性/往返）。
- harness 需要扩展的设施（可执行清单）：
  1. `projectFactors(factors, {mode:'full'|'neededKeys'|'subset'|'mixed', opName?, requestedKeys?})`：按 §12.1 模式投影（full 断言 81 全在；neededKeys 输出 `presentKeys/absentKeys/values` 且划分恰 81；subset 断言 `actualKeys==requestedKeys`；**mixed 按 op 名**：`buildFactorMap`→full、`buildNeededFactorMap`→neededKeys、`buildSubsetFactorMap`→subset），调用方仅在对应 op 的 `expectId` 命中时套用该模式；`getFactorKeys` 期望按当前切片集合参数化（禁止硬编码 61/143）。
  2. `patchTokenState` 对上述嵌套 Map/Set/number 键正确解码为 JS Map/Set（`$jsMap`/`$jsSet`），`_pendingBundleBlock` 等普通对象按 JS 原形；`_positions` 使用 §9.1 inert pos 哨兵形状，哨兵 4 键（`highestPriceSinceBuyBnb=1e9`/`peakProfitPct=1e9`/`mcap40TokenAgeSec=0`/`highestHoldersSinceBuy=1e9`）与所有 patch 键须在 `getTokenState` 原样回显（不补默认/不覆写），T4e pos 写点只改 `_pwRtWaveGroups/_pwRtWaveMax`。
  3. ops：`buildFactorMap`（full）；`buildNeededFactorMap {token,now,neededKeys:[...],expectId}`（neededKeys）；`buildSubsetFactorMap {token,now,requestedKeys:[...],expectId}`（subset）；`callBundleClusterFactors {token,now,circDen,out?,expectId}`（expect `{factors, out}`：**factors 仅 T4e 11 键**，丢弃 T4d `maxBlockBuyCircPct`；**out 10 键**，丢弃 `maxBlockBuyHoldTokens`）、`callFirstBigBuySinceFactors`、`callCurBlockSellBundleDump`、`callCurBlockPriceFactors`、`setBuyState/clearBuyState/revertEntryAnchors`（若 T4f 已落，用于真实锚/pos 场景；否则用 patch）。`callEntrySmallSellBundleFactors` 属 T4f harness/T4f 联测，**不在 T4e 验收**。jsOnly op/expect 按 §9.1 跳过。
  4. Rust `encode.rs` 同步全部字段快照/patch（camelCase 嵌套键 + `$jsSet`/`$jsMap` 往返；`_positions` 哨兵 4 键与全部键原样回显）；`FaTick` 解析 `vt`/`timestamp` 为 `Option<TimeMs>`；`state.rs` 强类型替换与 `TimeMs` 全链；单测固定 `_maxBuyBlockWallets` 共享句柄编码/克隆/相等与 prune 独立性。

### 12.3 必含 fixture 清单（覆盖 81 键 + 全部 path/quirk）

| fixture id | 场景 | 关键断言/键 |
|---|---|---|
| `fa-t4e-default-001` | 空态 `registerToken`→`buildFactorMap(now+60s)`；state 空态观察；`getFactorKeys` oracle；**附加一例小数 `now`（如 `T0+60000.5`）与整数对照** | 81 键全在场、38 零/42 null/`bundledEffBuyers300=1`（§8.1）；`_blkCur=null` 等状态初值；小数 now 不截断 |
| `fa-t4e-bundle-001` | bundleCluster 11 键：BITCAT 形状/巨鲸优先/窗边界（恰 cutoff 留、-1ms 出）/非首买只计分母/**有序 defer 或逆向但无跨 cutoff 多 push 的乱序（bit 一致仅限该条件；含跨 cutoff 场景见 bundle-defer-unordered-001）**/even 并集去重/清仓/尘门/`_activityEvents` 含 null 钱包与无上界/`circDen` cap；`_bundleEvents` 裁剪（>64）形状。**even 段用 `patchTokenState` 种 `_evenBuyBuckets`（T4d 写点）或待 T4d 集成**；投影只含 T4e 11 键，`maxBlockBuyCircPct` 不在 T4e 断言（T4d helper 验收） | #22–27（T4e 部分）,#30–34；`_test_bundle_cluster_factors` A–I（除 maxBlock 读点归 T4d）、`_test_even_cluster_factors` A–I（A–G/I 读点；写点 H 归 T4d）、`_test_circ_denominator_cap` |
| `fa-t4e-launch-001` | 出生窗冻结（恰等 `==launchBundleWinMs` 不关/`+1` 关）、触发行不入窗、出窗后写点停但 `_walletFirstBuyTs/_bundleEvents` 仍推、**5000 帽（`_LAUNCH_MAX_WALLETS` 为模块级常量，不能经 factorParams/patch 缩小：由 Rust 结构/边界单测以参数化 cap 断言，或生成 5001 钱包大 fixture，二选一，不得写“patch cap 场景”）**、首两波/2s 边界/纯卖块、T172 0.19/round4 合并、等额跨块链/2钱包归0/尘门、两波/首时点 `<1000`（含负差 quirk）、sell cluster；**附加 `patchTokenState` 无 `firstTickAt` 用例（None→0 立即冻结）与一例小数 `buyTime`/`now`** | #1–15；`_test_launch_bundle_factors` A–N、`_test_mm_thin_main_blocks_arm` C4/C5；整数+小数各一例 |
| `fa-t4e-launch-defer-001` | launch 有序 defer（链序 apply）≡ direct；以及 **无序 defer 冻结 quirk**（先 apply 出窗行 → 全 0；窗内乱序但出窗最后的结果/Map 顺序） | #1–15；`events` 两段；§8.4 P5 |
| `fa-t4e-blocktables-001` | `_buyBlockTrack` 3→4 跨线/晚到差量/closed 32 ring/Win 16·32/`bund2`/density 阈值 4 与 8/large 单笔 0.3/dust <0.01 不进 `_buyBlocks` 但进 `_blockBuyWalletBnbAll` 等；直推=有序 defer=乱序 defer（B8/B11/B12 形状） | #16–21,28–29,41–44,43,53–54；`_test_bundle_block_density`、`_test_mm_pure_pair_arm` B1–B14、`_test_mm_multi_wallet_bundle_arm` B1–B11、`_test_mm_micro_bundle_streak` D1/D2、`_test_mm_uniform_buy_amount` D1–D5、`_test_mm_small_bundle_share_high_arm` B1–B7 |
| `fa-t4e-firstblock-001` | `firstBlockNumber` 首 tick sell 建立/后续 buy 累计；firstBlockWindowMs 2000/3000/恰等；`firstBlockBuyShare` null→值（含 bnb=0 首买建锚+窗外买 totalBuyBnb>0 → 0 例）；supplyPct 无 supply/null/0；rise floor 常量/滚动最低/未知平台 fallback/null；amountShare/分母；totalBnb；maxWallet（**patch `_firstBlockBuyerBnb` 或 T4f 写；该字段当前不在 T4b harness 白名单，需补入**）；**附加一例小数 `now`** | #35–40；`_test_first_block_buy_supply_pct` 数值段、`_test_mm_first_block_pump_fade_arm` A、`_test_mm_first_block_small_bundle_arm` D2–D3 |
| `fa-t4e-firstbigbuy-001` | 0.5/0.8 锚（最小块号/恰线/0.4999/0.7999/仅05/仅08/无锚全null）；chain 裁剪后 anchor 滑出；firstTs 缺失；`since.length=1` span null；age=0；now<firstTs；buySince 含负；now 推进 age/sec；直推 vs 有序 defer vs 乱序 defer 终态（浮点容差）；**附加一例小数 `now`（age/tps/firstTs 比较）** | #57–68；`_test_mm_first_big_buy_blocks_arm` D1–D6、`_test_mm_first_big_buy_stale_arm` D1/D2 |
| `fa-t4e-curblock-001` | curBlock/prev/peak/streak：空/无块；首块 chg null；块切换/跳块；同块可靠后到胜；尘/outlier/chainLate 流量；空块 carry-forward；迟到旧块忽略；无块 tick 不创建；round4/round2 边界（-8.5/-8.49、.12345+.00006）；sellShare 49.996→50 streak；`peakMcapBnb` 用 patch `_relHighestPriceBnb`；defer 价格段一致；**附加一例小数 `now`/`tick.timestamp`** | #69–70,72–77；`_test_sellpoint_cur_block_factors` A–C/G、`_test_round0f_cur_block_buy` A1–A6 |
| `fa-t4e-eqbnb-001` | sbEqBnb：初 0/null；同块卖÷买 0.3/0.3、|ln| 0.9e-6/1.1e-6、恰1e-6；先买后卖/跨块/同钱包/多卖多买最小 li/每卖一次；li null 合成；KEEP16 密/跳块；反向到达（先买后卖→0）；defer/chainLate；dump 独立 | #46–47；`_test_post_fill_wash_exit` A1–A10 及 §8.8 P19 |
| `fa-t4e-roundtrip-001` | toPrecision(10) 桶（1000/500/1e9/1e-7/微差）；own vs cross、ord block 0 合法、无 block 到达序；卖先到后买全量重算收敛；sell/buy tokenAmount=0 跳过；pos `_pwRtWave` 直推 vs 乱序 defer quirk；多仓/买卖窗/elapsed 边界 | #48–50；`_test_post_fill_rt_wave_exit` A1–A7/E5/E6、§8.9 P9、§8.13 P20 |
| `fa-t4e-entrysmall-001` | 事件写点：0.015/0.15+1e-9 边界、同钱包累计跨线/掉线、10/9 钱包、同块/跨块、前买同块/更早/更晚/无、candidate 加删、ts min；dump exact 20%+1e-9/loose 80%-1e-9/median .055/sell>buy/int/空/缺 entry；**乱序仅测非 prune 场景（prune 30s/120s/64 的乱序节流单列 `fa-t4e-entrysmall-prune-order-001`）**；**T4f reader `_entrySmallSellBundleFactors` 不由 T4e 验收/联测（T4f 自己 fixture）** | #71（T4e 写点状态+`curBlockSellBundleDump`）；`_test_sellpoint_cur_block_factors` D、`_test_entry_small_sell_bundle_exit` B/C 写点段、§8.10 P10 |
| `fa-t4e-entrysmall-prune-order-001` | prune 30s/120s/64 乱序节流：乱序旧 ts 不触发/剪不同块/头部 `ent.ts` 变化后后续剪枝；每 arm（direct/ordered/unordered）逐臂录 JS 期望 | `_entrySmallSellBlocks/_entrySmallSellBundleCandidateBlocks/_entrySmallSellBundlePruneAt` 状态 + dump；§2.5/§6.7.1 |
| `fa-t4e-equalbundle-001` | `_pendingBundleBlock`/`_maxEqualBundleWallets` 状态（patch观察）：8 钱包同块 0.02→块切换结算 8；最后块不结算；block 0 falsy 跳过；0.01 恰入/0.0099 跳；路由排除；`toFixed(4)` 桶；直推/链序=8 vs 交错/倒序=1 quirk | 状态（T4f 读数）；§8.11 P11/P18 |
| `fa-t4e-misc-001` | blockGapLe1 16/64（T4b ring 驱动/或 patch）；blockLiquidity med/CV（含空/单块/浮点序）；singleSeller（null-wallet 金额/同钱包多卖/2 卖方）；entryBundle 簇/间距/256块裁剪 throw/64簇裁剪/minGap；bundledAvg（0.001/2%/effBuyers/窗/乱序裁剪） | #45,51–52,55–56,78–81；`_test_mm_pure_pair_arm` B13/B14、`_test_t280g` A/B/D/E、§8.15/§8.16；**模块级常量边界移至 Rust 单测（harness 无对应 op）** |
| `fa-t4e-defer-order-001` | 随机 tick 流：direct vs 有序 defer（81 键全断言）；unordered defer **仅对 §2.5 标“是”的收敛类键/状态断言相同；对 launch* 与 `bundleClusterSize/SharePct/AmountRatio/EvenGap/SameTrader` 等不收敛项逐臂录 JS 期望单独比对**；events 两段逐条；价格段 emit 滞后（§2.5.1） | 投影按 §12.1（full 81；neededKeys/subset 另 op）；按 §2.5 分类排除不收敛断言（B3） |
| `fa-t4e-bundle-defer-unordered-001` | **bundleCluster* 无序 defer 最小反例（§8.17 P24）**：4 tick（w1/w2 各 blk100 ts+1000 0.1 与 blk110 ts+9000 0.2；bundleWinMs=10000；now=T0+12000）；direct/ordered/reverse/其它序各 arm；断言 reverse `size=2/share=100/ratio=1/evenGap=1/sameTrader=50` vs direct/ordered 全 0 | #22–27；§8.17 P24；逐臂录 JS 期望 |
| `fa-t4e-random-001..N` | 确定性 PRNG 200–500 tick（种子落 fixture）：direct / ordered defer / unordered defer（**每 arm 独立 JS 期望，不假设无序收敛**）；随机 factorParams（bundleWinMs/bundlePumpMinWallets/launchBundleWinMs/holderDustBnb/earlyUniformDustBnb/slowDevAvgWinMs）、block=0/null、dust/0/负 bnb、li null、chainLate、随机 patch state（`_positions/_bundleCountingSince/_firstBlockBuyerBnb/_slowDevBuyRing/_blockGapRing/_relHighestPriceBnb/_evenBuyBuckets`）；每检查点 full 81 键；**含整数与小数时间混合**。**现有 random fixtures 刻意 <64 块，未锁 `_blockBuyAgg` prune quirk（另见 `fa-t4e-blockbuyagg-prune-unordered-001`）** | 边界 fuzz；§8.17 清单；unordered 逐臂录制 |
| `fa-t4e-prune-001` | `_pruneBundleEvents`（`_bundleEvents` >64 头部剪/尾部滞留；`_blockBuyAgg` >64 按 `t` 删；调用点 tick.ts）；`_bundleBlocks` >256 删最小；`_bundleClusterTs` >64 shift；sbEqBnb 块表 KEEP；entrySmallSell prune 30/120/64 | 状态 + 读点；`_test_bundle_cluster_factors` F、`_test_t280g` D7、§6.12。**>64 块 + 时间跨度 >2×bundleWinMs 的 unordered 路径相关 quirk 见下一行独立 fixture** |
| `fa-t4e-blockbuyagg-prune-unordered-001`（**quirk 补录 fixture；若本轮不录须在 fixture-index/notes 显式标注未覆盖**） | `_blockBuyAgg` >64 且 tick 时间跨度 >2×`bundleWinMs`（10s）：ordered/direct 与 unordered defer 下 `_pruneBundleEvents` 删除条目 + 晚到 tick 部分和重建；观察 `_blockBuyAgg`/`_maxBlockBuyBnb/_maxBlockBuyBnbBlk/_secondBlockBuyBnb/_secondBlockBuyBlk` 终态与 `maxBlockBuyBnb/top2BlockBuyBnb`；实测 direct `maxBlockBuyBnb=0.8` vs unordered `0.5005`（结构性非浮点，Lead (c) 类） | #28–29；逐臂录 JS 期望，**禁止断言 unordered ≡ direct**；§1.4 #28/§2.5/§6.12 |
| `fa-t4e-errors-001` | 钱包段缺 `_bundleBlocks` 条目 throw 文案；`applyWalletTick` 无 state throw；`emitFactors:false` 无事件且状态更新；`tokenAmount` 字符串：op `processTick` 标 `jsOnly:true` + 顶层 `jsOnlyExpectIds:["errStrTokenAmount"]`，expect `$jsThrow` TypeError；`buildFactorMap/buildNeededFactorMap/buildSubsetFactorMap` 无 state → null | 复用/扩展 T4a errors fixture；§5.2/§6.4/§9.1；Rust harness 跳过 jsOnly op/expect |
| `fa-t4e-keys-001` | `getFactorKeys` JS oracle 490/sha；T4e 81 键 ⊆；Rust 已实现切片键集 | 键集/哈希 |
| `fa-t4e-neededkeys-001` | **projection `mode:"mixed"`, `modes:["neededKeys","subset"]`（同 fixture 多 op，按 op 名区分）**：`buildFactorMap`→full；`buildNeededFactorMap`→neededKeys（`age` → `{presentKeys(69),absentKeys(12),values}` 划分 81 / slow 总键 445；单组请求 bundle 11 键真+T4d 12th 归 T4d helper、launch 部分→15 全真、WinPct/Win32 未请求 null、仅请求 blockLiquidityMedBnb→med/cv 均算）；`buildSubsetFactorMap`→subset（32 fast keys 返回恰 32 请求键、`{requestedKeys,actualKeys,values}`、与 full 同键值 Object.is）；`callBundleClusterFactors`→`{factors 11 键, out 10 键}`（丢 maxBlockBuyCircPct/maxBlockBuyHoldTokens） | §7.9/§8.17/§9.1/§12.1；P16；投影 mixed 约定（r3） |
| `fa-t4e-vt-fractional-001`（**必含**） | **整数与小数各一套**：小数 `now`/`fireTs`（如 `T0+1200.5`）对 `_bundleClusterFactors` cutoff、`_bundledAvgTradeFactors` cutoff、`_firstBigBuySinceFactors` age/tps、`firstBlockBuyShare` 窗口边界；小数 `vt` 与 `buyTime`/`buySignalAt` 对 `_pwRtWave` elapsed 边界 `[0,10000]`（恰 0/10000 附近 frac）；`_bundleCountingSince` 小数与整数/小数 firstTs 比较；整数 ms 对照 | `TimeMs=f64` 全链无截断；`_roundTripNoteTick`/`_bundleEvalBlock`/`_bundleClusterFactors`/`_bundledAvgTradeFactors`/`_firstBigBuySinceFactors`；**不得标 jsOnly** |
| `fa-large-t4e-001`（可选，182） | 历史窗口 1–2 token 全量 tick（链序 + 随机钱包回推序） | 81 键每检查点；大文件不进 git，登记 `fixture-index.json`（182 路径+sha256） |

- 覆盖门禁：**full 模式 fixture 的 81 键投影并集 == 81 键集合**；neededKeys/subset/mixed 按 §12.1 各自记录（mixed 按 op 名区分；禁止用 81 全在断言压 neededKeys/subset）；`fa-t4e-default-001` 锁定空态默认；`fa-t4e-vt-fractional-001` 必含且含整数+小数；`events` 逐条比对（双 emit 顺序 / tick 固定 8 字段 / factors 按 op 投影）；`compare.cjs` 非浮点逐位/浮点≤1e-9/rounded 精确十进制/缺失≠null；`jsOnlyExpectIds` 对应 op 跳过。

---

## 13. 已闭合裁定与余下未决（Lead 裁定项标「已闭合」；余下默认严格逐位复刻 JS）

| # | 问题 | JS 事实/实测 | 裁定 / 说明 |
|---|---|---|---|
| Q1 | **跨切片所有权（Lead 已闭合）** | (a) `maxBlockBuyCircPct` 键在 T4d、JS helper 在 `_bundleClusterFactors` L8319–8326，且 `_buildFactorMap` L10089 快路径/子集另有内联同式；(b) `_sweepBlockStats` 供 T4d 两键；(c) `_entrySmallSellBundleFactors` 在 plan §4.F4 T4e、键在 T4f；(d) `_evenBuyBuckets` 写点 L4258–4265；(e) `_roundTripNoteTick` 写 T4f pos 字段；`_firstBlockBuyerBnb` T4f 写/T4e 读；`_maxEqualBundleWallets` T4e 写/T4f 清零读；`_bundleCountingSince` T4f 写/T4e 读；`_slowDevBuyRing` T4d 写/T4e 读；`_blockGapRing` T4b 写/T4e 读；`_blockBuyAgg` T4e 写/T4c 读 | **已按 Lead 裁定落实**：T4d 提供共享纯 helper `sweep_block_stats(...)`/`max_block_buy_circ_pct(state, circ_den)`，T4e **不实现/不复制**任何一公式；`maxBlockBuyCircPct` 键归 T4d；`_evenBuyBuckets` 写点归 T4d 钱包段、T4e 只读；`_entrySmallSellBundleFactors` reader 仅 T4f、T4e 只写四状态字段 + `curBlockSellBundleDump`；`_roundTripNoteTick` 属 T4e，pos 写入经 T4f `note_post_fill_rt_wave(state, tick, walletAddr, ownOrd, ord)` 或逐字同式（当前 T4f 计数类型 `i64`、时间 `TimeMs`）；上述均见 §1.3/§3.4/§6.10.8/§7.1。仍需 Lead/PM 同步 T4a/T4d/T4f/plan 文档旧文（非本 spec 可改） |
| Q2 | plan `fa-t4e-orders-001` 收敛断言（**Lead 已裁：严格复刻、拆 fixture**） | 实测 launch 出窗行先 apply → 全 0（§8.4 P5）；`bundleClusterSize/SharePct/AmountRatio/EvenGap/SameTrader` 跨 cutoff 多 push → direct size0/share0 vs reverse size2/share100（§8.17 P24，非 64 裁剪/非浮点） | **已裁**：**禁止**对 `launch*` 与上述 5 个 bundleCluster 键断言 unordered defer ≡ direct；ordered defer ≡ direct；无序 arm 逐臂录 JS 期望，拆 `fa-t4e-launch-defer-001` / `fa-t4e-bundle-defer-unordered-001`；其余收敛类键仍断言收敛（§2.5） |
| Q4 | `_bundleClusterFactors` 12th 键 `maxBlockBuyCircPct` 与慢路径 quirk（**Lead 已闭合**） | 部分请求 bundle 键时 JS 字面量输出全部 12 真值；仅请求 maxBlockBuyCircPct 时 11 键 0 占位 | T4e 只实现 11 键；第 12 键与快路径/慢路径/子集公式统一由 T4d `max_block_buy_circ_pct` helper 提供并由 T4d/T4i 组装；T4e 不复制公式；T4i fixture 锁定组装形状 |
| Q5 | Rust state 基线占位类型/缺失（**按当前工作树更新**） | 当前：`_positions: IndexMap<String, PositionSeed>`（`state.rs:243`，`PositionSeed{buy_time:Option<i64>,fields}` `types.rs:971`，非 `Vec<()>`）；`_pending_bundle_block: Option<i64>`；`_block_buy_agg: Vec<(Value,Value)>`；`_max_buy_block_wallets: Option<Value>`；`_bundle_counting_since: Option<i64>`；`FaTick` 无 `vt`、`timestamp: Option<i64>`；`build_factor_map_inner now_ms: i64` | T4e 按 §3.4 强类型替换并扩 encode/patch，**保留 T4b/T4c `PositionSeed` 既有能力**；与 T4f 对齐 `PositionState`（`buy_time/buy_signal_at: Option<TimeMs>`，`_pwRtWaveGroups: IndexMap<String,i64>`，`_pwRtWaveMax: i64`）并由 T4f 输出 `note_post_fill_rt_wave`；`TimeMs=f64` 全链；`_maxBuyBlockWallets` 固定单线程共享句柄 `Rc<RefCell<IndexSet<String>>>`（需编码/克隆/相等往返单测）；不再列 open |
| Q6 | `_launchWindowAdvance` 的 `firstTickAt=null` 与 `_launchFrozen` 快照语义 | JS `ts - null = ts`；冻结后返回同一对象，之后 patch state 不重算 | 严格复刻：Rust `Option::None` 等价 JS `null` 转 0 参与减法（`ts - 0.0`），不得拒绝/跳过；fixture 补 `patchTokenState` 无 `firstTickAt` 用例并记录 `_launchFrozen` 冻结后 patch 不生效 |
| Q7 | JS 古怪边界保留（**Lead 已裁：全部严格复刻、不修 JS**） | (a) `bundleClusterEvenGap` size2→1；(b) `_trackEqualBundleBuy` blockNumber 0 falsy；(c) `_blockBuyAgg.t` 首到达非 min；(d) `_launchBundleFactors` firstSecond `ts-fbTs<1000` 无下界；(e) `_firstBigBuySinceFactors` `x.blockNumber >= anchor` 的 null 比较（None 按 0）；(f) `_buyBlockTrack` `large` 按单笔；(g) `_trackSmallBundle5Block`/`_blockBuyWalletBnbAll` 无尘门含 0/负；(h) `_launchBundleFactors` `buyDust||0` 负参数行为；(i) `_bundleClusterFactors` top3 零和槽；(j) `bundleCluster*` 跨 cutoff 多 push 无序不收敛 | 全部严格复刻并 fixture 锁定；**本迁移不修任何一项**；若未来业务要修须另立变更（会改变历史回放/策略帧值） |
| Q8 | entrySmallSell 事件候选集与 loose05 口径差 | `_entrySmallSellBundleCandidateBlocks` 仅 qualCount>=10（band 10 钱包）加入；`curBlockSellBundleDump` loose05 可由 5 钱包无 candidate 返回 1；T4f `_entrySmallSellBundleFactors` 只扫 candidate（需 qualCount>=10） | 严格保留两套口径（dump 键=当前块过滤；T4f 事件键=候选集 + 重算）；fixture 分列；不把 loose05 结果接进 T4f 事件键 |
| Q9 | `_trackEntrySmallSellBundle` prune 顺序依赖/`_entrySmallSellBlocks` 体量 | 剪枝由卖行 tick.ts 30s 节流且 size>64 才剪 120s；乱序旧 ts 不触发；T4f 候选集可因剪枝不同 | 严格复刻；fixture 必录有序/乱序 prune 期望；若 Lead 认为需改为 min ts 排序请另裁（改语义） |
| Q10 | `_blockBuyAgg` 的 `t` 语义与 T4c spec 措辞不一致 | JS 首到达 ts；T4c spec L693 注释「块首笔买单 tick ts」在乱序 defer 不成立 | 严格按 JS 首到达；建议 T4c/T4d 文档同步；T4c fixture 若用 patch 种 `_blockBuyAgg` 自行给 t |
| Q11 | 现有 JS 测试基线红处理（按修订 §10 表） | 基线红：① `_test_first_block_buy_supply_pct` 字符串 token_amount 触发 TypeError；② 5 个臂测试陈旧注册/版本/顺序/源码锁（`_test_mm_first_block_pump_fade_arm` 10/6、`_test_mm_first_block_small_bundle_arm` 8/5、`_test_mm_multi_wallet_bundle_arm` 18/4、`_test_mm_thin_main_blocks_arm` 8/4、`_test_mm_low_block_liquidity_arm` 6/5）；③ `_test_mm_tail_quiet_arm` 8/5（含 D1 臂表）；④ **`_test_mm_exact_roundtrip_arm` 12/6（A1/C1/C3/C4/D1/D3 陈旧；A2/A3/B1–B7 真 FA 行为全过）**。绿色新增锚：`_test_slow_develop_factors` 17/0、`_test_peak_mcap_factor` 6/0、`_test_mm_rhythm_factors` rc0、`_test_first_block_exit` 30/0（属 T4f） | 不修 JS（任务禁改）；Rust 验收仅重放行为段（`_test_mm_exact_roundtrip_arm` 重放 A2/A3/B1–B7；`_test_first_block_exit` 不属 T4e 验收），基线红已记录；建议 Lead 另维护 JS 测试或标 jsOnly |
| Q12 | plan 列测试错配/漏列 | `_test_traded_block_prune_survival`（T4a/T4c 键）、`_test_launch_price_p0`（T4a launch_price）、`_test_mm_split_t409`/`_test_*_types`（注册表/UI）无 T4e FA 键行为；`_test_first_block_buy_supply_pct` 属 T4e；**漏列 `_test_slow_develop_factors`、`_test_peak_mcap_factor`、`_test_mm_rhythm_factors`、`_test_mm_exact_roundtrip_arm`；`_test_first_block_exit` 实归 T4f（T4e 只读 firstBlockBuyMaxWalletBnb）** | 本 spec §10 已标明“非 T4e 行为/只做键存在性”与上述新增锚/归属；Lead 可在 test-matrix 修正 |

> 原 Q3（亚秒/小数时间类型）已由 Lead 裁定关闭并移出表：统一 `TimeMs = f64`（§2.4/§3.4），必含整数+小数 fixture，无 i64 截断回退。

---

## 14. 关联文件（绝对路径）

- 上游计划：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`
- 前序/关联 spec：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`、`M1-T4b-spec.md`、`M1-T4c-spec.md`、`M1-T4d-spec.md`（共享 helper `sweep_block_stats`/`max_block_buy_circ_pct` + `_evenBuyBuckets` 写点）、`M1-T4f-spec.md`（`_entrySmallSellBundleFactors` reader + `note_post_fill_rt_wave` + `PositionState`）
- QA 标准：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-T4b.md`
- 本轮 QA 预审：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-T4e.md`（B1–B7 + 非阻断勘误）
- 目标 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`
- 外部常量/依赖 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/entry-small-sell-bundle-exit.js`（`ENTRY_SMALL_SELL_BUNDLE` / `_LOOSE05`）、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/launch-price.js`（`floorLaunchPriceBnb`）、`/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/pre-check/aggregator-routers.js`（`AGGREGATOR_ROUTER_ADDRS`）
- 前置 core：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-core/src/jsnum.rs`（`to_fixed/to_precision/parse_float/round`）、`fa_shared_constants.rs`、`launch_price.rs`
- 现有 Rust（T4a 骨架）：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-fa/src/{lib,config,state,shared,types,util,encode,lifecycle,prefilter,flap_p0,process_tick,wallet,factor_map}.rs`
- 现有 fixture 编码/harness：`/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/core-fixture-codec.cjs`、`fa-t4b-fixture-harness.cjs`（**参数化扩展基线：143 键 / 41 字段**）、`fa-t4a-fixture-harness.cjs`（旧硬编码 61 键，不作 T4e 基线）；参考 fixture `/Users/nobody1/Desktop/Codes/richer-js/rust/fixtures/fa/t4b/` 与 `t4a/`
- 测试锚（§10）：`/Users/nobody1/Desktop/Codes/richer-js/test/` 下 §10 表列全部文件（特别是 `_test_bundle_block_density.cjs`、`_test_bundle_cluster_factors.cjs`、`_test_launch_bundle_factors.cjs`、`_test_even_cluster_factors.cjs`、`_test_first_block_buy_supply_pct.cjs`、`_test_sellpoint_cur_block_factors.cjs`、`_test_round0f_cur_block_buy.cjs`、`_test_mm_pure_pair_arm.cjs`、`_test_mm_multi_wallet_bundle_arm.cjs`、`_test_mm_micro_bundle_streak.cjs`、`_test_mm_uniform_buy_amount.cjs`、`_test_mm_first_big_buy_blocks_arm.cjs`、`_test_mm_first_big_buy_stale_arm.cjs`、`_test_mm_double_giant_block.cjs`、`_test_mm_giant_buy_block_arm.cjs`、`_test_mm_small_bundle_share_high_arm.cjs`、`_test_t280g_bundle_pump_exit.cjs`、`_test_post_fill_wash_exit.cjs`、`_test_post_fill_rt_wave_exit.cjs`、`_test_entry_small_sell_bundle_exit.cjs`、`_test_circ_denominator_cap.cjs`、`_test_slow_develop_factors.cjs`、`_test_peak_mcap_factor.cjs`、`_test_mm_rhythm_factors.cjs`、`_test_mm_exact_roundtrip_arm.cjs`、`_test_first_block_exit.cjs`（T4f 归属，仅说明））
- 矩阵/台账同步：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/{pointtype-arm-matrix.json,test-matrix.json,ledger.json}`、`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md` §6（Lead/PM 执行；本 spec 不改 JSON）

---

### 文档变更留痕（写作时）

- 2026-12-24：首次产出 M1-T4e spec（rm-js-archaeologist）；仅新建本文件，未改 JS/Rust 代码、未 commit。
- 校对：81 键列表 sha `c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72` 本地复核；空态 P1 81 键（38 zero/42 null/1），全部探针 P0–P23 实跑（Node v23.4.0，基线 093732b3）；现有 §10 测试逐文件实跑并标注基线红。
- 2026-12-24 修订（rm-js-archaeologist，响应 `qa-m1-spec-review-T4e.md` B1–B7 + §3 非阻断勘误）：
  - B1：落实 Lead 跨切片裁定——T4d 共享 helper `sweep_block_stats`/`max_block_buy_circ_pct`（T4e 不实现/不复制；`_bundleClusterFactors` 只产 11 键，第 12 键由 T4d helper 组装）；`_evenBuyBuckets` 写点归 T4d（T4e 只读）；`_entrySmallSellBundleFactors` reader 仅 T4f；`_roundTripNoteTick` 属 T4e，pos 写入经 T4f `note_post_fill_rt_wave` 或逐字同式（类型对齐当前 T4f §3.3：计数 i64、时间 TimeMs）。
  - B2：统一 `TimeMs = f64` 全链（`now/timestamp/vt/buyTime/buySignalAt/_bundleCountingSince` 等），删除原 Q3 与整数截断回退；`fa-t4e-vt-fractional-001` 改必含（整数+小数）。
  - B3：`bundleClusterSize/SharePct/AmountRatio/EvenGap/SameTrader` 列为无序 defer 结构性不收敛，新增最小 4-tick 反例 P24（§8.17）与 `fa-t4e-bundle-defer-unordered-001`；§13 Q2 同步移除收敛断言。
  - B4：§12.1 投影拆为 full / neededKeys / subset 三模式（full 81 全在；neededKeys 记录 present 69/absent 12/values，slow 总键 445；subset 仅 32 requested 键）；同步 harness/验收清单。
  - B5：补测试锚 `_test_slow_develop_factors`（17/0）、`_test_peak_mcap_factor`（6/0）、`_test_mm_rhythm_factors`（rc0）、`_test_mm_exact_roundtrip_arm`（12/6 基线红，B1–B7 行为过）；说明 `_test_first_block_exit`（30/0）归 T4f；Q11/Q12 同步。
  - B6：§8.10 loose5 `noPriorAll=5 (5/5=1)`；§7.9.2 blockLiquidity 共用 `_needAny` 门（请求任一即两键均算并输出真值）。
  - B7：按当前工作树重写 §3.4/Q5（`_positions` 已是 `IndexMap<String, PositionSeed>` 非 `Vec<()>`；列出需替换的 `_pending_bundle_block/_bundle_counting_since/_max_buy_block_wallets/_block_buy_agg` 与时间类型；对齐 T4f PositionState；固定 `Rc<RefCell<IndexSet<String>>>` 共享句柄）。
  - 非阻断勘误：§1.4 #24 补 `blockNumber!==undefined`；§7.3 eqGroups key 用 `number_to_string`；§7.7 firstBlockBuyShare 精确条件；§13 Q2/Q7 标已裁；Q6 None 按 0 减法 + fixture；§9 补全间接耦合字段；§12.2 编码 camelCase + `$jsSet` 共享往返；launch 5000 帽改 Rust 参数化单测/5001 钱包（禁 patch cap）；module-scope 常量移 Rust 单测；harness 基线改 T4b 参数化；entrySmall prune 乱序单列 fixture；§8.18/§8.19 注明仓库根 cwd。
- 2026-12-24 r3 快速修订（协调器 fixtures 录制反馈，只改本文件）：
  - (1) `_blockBuyAgg.size>64` 且 tick 时间跨度 >`2*bundleWinMs` 的 unordered defer quirk：`_pruneBundleEvents` 删条目 + 晚到 tick 部分和重建 → `maxBlockBuyBnb/top2BlockBuyBnb` direct 0.8 vs unordered 0.5005 结构性不一致；§2.5 改为 A≡C 否（Lead (c) 类）、新增 §1.4 #28/§6.10.7 note/§8.17 边界 #11/§11.3 #7/§12.3 `fa-t4e-blockbuyagg-prune-unordered-001`（必含），random fixtures <64 块不锁。
  - (2) 顶层 projection 支持 `mode:"mixed"` + `modes:["neededKeys","subset"]`（同 fixture 多 op，按 op 名 `buildFactorMap`/`buildNeededFactorMap`/`buildSubsetFactorMap` 区分）；§9.1/§12.1/§12.2/§12.3 同步。
  - (3) jsOnly 约定（顶层 `jsOnlyExpectIds` + op `jsOnly:true`，errStrTokenAmount 示例）、`callBundleClusterFactors` 仅投影 11 键且丢弃 `out.maxBlockBuyHoldTokens`、events `tick` 固定 8 字段、inert pos 哨兵 4 键 patch/getTokenState 原样回显写入 §9.1/§12.2/§12.3。
  - 本轮文件 sha256 见最终报告；键清单 sha 保持 `c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72` 不变。
