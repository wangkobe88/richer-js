# M1-T4d 实现规格：richer-fa 集中度 / holders 扩展 / 钱包 / 名单族（75 键）

- 任务：M1-T4d（`richer-fa` 切片：集中度 + holders 扩展 + 钱包/名单族）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 目标 JS：`src/services/FourMemeFactorAggregator.js`（12,349 行；sha256 `46a010caab88d5d05682db64fa2cd33a16c92048e11a78b1d5b6c053cfbfb82f`）
- 依赖 JS：`src/market-analysis/launch-price.js`（`floorLaunchPriceBnb` / `resolveLaunchPriceBnb`；sha256 `c15c8272247b9db34743aac35e2cb6df119b63c2b5cd37d7c6542b7b7e264e5b`）、`src/trading-engine/pre-check/aggregator-routers.js`（`AGGREGATOR_ROUTER_ADDRS` 9 址；sha256 `b062327742c84bf65e435240b7754eabbc5f0120e92380ff1856f29c25b4104f`）
- 上游计划：`docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`（§4.F3、§5.2、§6 M1-T4d）
- 前置规格：`M1-T4a-spec.md`（骨架/状态/38 键）、`M1-T4b-spec.md`（活动环/流量）、`M1-T4c-spec.md`（holdertrend/锚/腿）
- QA 预审标准参照：`docs/rust-migration/gates/qa-m1-spec-review-T4b.md`（数值例必须 Node 实测、跨路径/所有权/测试锚/默认值逐项核准）
- 本文所有数值例均由本地零 DB 零网络 Node 探针实测（见 §8）；所有行号均为基线 `093732b3` 的 `src/services/FourMemeFactorAggregator.js`。

---

## 1. 范围与切片边界

### 1.1 T4d 75 键（顺序 = plan §5.2 / JS `_buildFactorMap` 分组读点顺序；编号固定，§5 逐键表同编号）

```
top1HolderCircPct, top1HolderSupplyPct, top2HolderCircPct, top2HolderSupplyPct, top3HolderShare, top5HolderShare, maxBlockBuyCircPct, maxBlockBuyWallets, postSweepMedBlockBuyBnb, bigHolderPresent, bigHolderShare, bigHolderTotal, counterpartyOverlapRate, counterpartyOverlapVolume, sniperHolderShare, smartBotCount, gmgnUserPct, gmgnProfiledBuyerPct, maxCopyWalletHolderCircPct, famousBuySharePct, famousCopyWalletCircPct, famousCopyWalletSupplyPct, famousEarlyBuySharePct, famousFollowSlotMaxWallets, famousHoldSharePct, famousLifetimeBuyBnb, famousLifetimeBuyN, famousParticipantWallets, famousSellPendingSec, sinceLastFamousAnyBuySec, sinceLastFamousBigBuySec, recentFamousSellBnb, famousHolderBuyBnb, famousHolderBuyN, famousHolderHoldSharePct, famousHolderSinceBuySec, famousPartialBuyBnb, famousPartialBuyN, famousPartialHoldSharePct, famousPartialSinceBuySec, famousScalperBuyBnb, famousScalperBuyN, famousScalperHoldSharePct, famousScalperSinceBuySec, famousSwingBuyBnb, famousSwingBuyN, famousSwingHoldSharePct, famousSwingSinceBuySec, smartBigPosRemainPct, smartBigPosWallets, smartCopyWalletCircPct, smartLifetimeBuyN, sinceLastSmartAnyBuySec, sinceLastSmartBigBuySec, recentSmartSellBnb, notoriousWalletCircPct, notoriousWalletSupplyPct, cheatCrewBuyBnb, cheatCrewWallets, sybilClusterHolderCircPct, buyVolumeBnbExSybil, devHoldSupplyPct, devSelfBuySupplyPct, dumpingBuyerLastSellSec, dumpingBuyerMaxBuyBnb, firstBigBuyerHoldPct, machineNetBuy180, smartInflowReady, gmgnEntryChecked, gmgnEntryPresent, gmgnEntryRenownedWallets, gmgnEntrySmartWallets, gmgnEntryWhaleWallets, bigBuyersCount, bigBuyersHeldDust
```

- **键清单 sha256**（`sha256(sorted(keys).join("\n"))`）：`5d975f90de513a000ca92c94e39ace191b724db36e50a43264a7475356d462dc`
- **实测核对（2026-12-24，本地 Node）**：plan §5.2 T4d 块解析 = 75 键、去重 75、sha 同上；T4d 75 键 ⊆ `new FourMemeFactorAggregator({}).getFactorKeys()`（JS 490 键，全量 sha `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`）；⊆ `pointtype-arm-matrix.json.factorKeys.keys`；与 T4a/T4b/T4c/T4e/T4f/T4g/T4h 键集**无交集**（7 切片互斥）。
- **本片实现后 Rust 部分键集**：T4a 38 + T4b 82 + T4c 80 + T4d 75 + 渐进 23 = **298** 键（`getFactorKeys` 空实例期望，排序 `$jsSet`；JS oracle 仍记录 490/sha；T4i 最终锁 490）。
- **空态默认（`registerToken(totalSupply>0)` 后 `buildFactorMap(now=createdAtMs+60000)` 实测）**：75 键全部 `hasOwnProperty` 在场；**55 个为 0、20 个为 null**（无其它类型/数值）。
  - 55 个 0：`top1HolderCircPct, top1HolderSupplyPct, top2HolderCircPct, top2HolderSupplyPct, top3HolderShare, top5HolderShare, maxBlockBuyCircPct, maxBlockBuyWallets, bigHolderPresent, bigHolderShare, bigHolderTotal, counterpartyOverlapRate, counterpartyOverlapVolume, smartBotCount, gmgnUserPct, famousBuySharePct, famousCopyWalletCircPct, famousCopyWalletSupplyPct, famousEarlyBuySharePct, famousFollowSlotMaxWallets, famousHoldSharePct, famousLifetimeBuyBnb, famousLifetimeBuyN, famousParticipantWallets, recentFamousSellBnb, famousHolderBuyBnb, famousHolderBuyN, famousHolderHoldSharePct, famousPartialBuyBnb, famousPartialBuyN, famousPartialHoldSharePct, famousScalperBuyBnb, famousScalperBuyN, famousScalperHoldSharePct, famousSwingBuyBnb, famousSwingBuyN, famousSwingHoldSharePct, smartBigPosWallets, smartCopyWalletCircPct, smartLifetimeBuyN, recentSmartSellBnb, notoriousWalletCircPct, notoriousWalletSupplyPct, cheatCrewBuyBnb, cheatCrewWallets, sybilClusterHolderCircPct, buyVolumeBnbExSybil, devHoldSupplyPct, devSelfBuySupplyPct, dumpingBuyerMaxBuyBnb, machineNetBuy180, smartInflowReady, gmgnEntryChecked, bigBuyersCount, bigBuyersHeldDust`
  - 20 个 null：`postSweepMedBlockBuyBnb, sniperHolderShare, gmgnProfiledBuyerPct, maxCopyWalletHolderCircPct, famousSellPendingSec, sinceLastFamousAnyBuySec, sinceLastFamousBigBuySec, famousHolderSinceBuySec, famousPartialSinceBuySec, famousScalperSinceBuySec, famousSwingSinceBuySec, smartBigPosRemainPct, sinceLastSmartAnyBuySec, sinceLastSmartBigBuySec, dumpingBuyerLastSellSec, firstBigBuyerHoldPct, gmgnEntryPresent, gmgnEntryRenownedWallets, gmgnEntrySmartWallets, gmgnEntryWhaleWallets`
  - 注意：`famousSellPendingSec` 空态为 null（`_famousSellPendAt:null`）；`famous*SinceBuySec` 空态 null（组表未建/未买）；`gmgnEntryChecked` 空态 0、其余四键 null。

### 1.2 本片实现的方法 / 常量 / 数据（JS 行号）

| 类别 | 内容 | JS 行号 |
|---|---|---|
| 常量/键组 | `FOLLOW_WIN_MS=2000`、`FOLLOW_ANCHOR_MAX=16`、`SMART_POS_KEEP_EVTS=128`、`FAMOUS_BEHAVIOR_GROUPS=['scalper','swing','holder','partial']`、`FAMOUS_BEHAVIOR_LABELS`、`FAMOUS_GRP_ZERO={buyN:0,buyBnb:0,hold:0,since:null}`、`SNIPER_TOKEN_COUNT_THR=50`、`_SWEEP_BLOCK_FACTOR_KEYS`、`_BIG_HOLDER_FACTOR_KEYS`、`_COUNTERPARTY_FACTOR_KEYS`、`_FAMOUS_GROUP_FACTOR_KEYS`、`_SYBIL_FACTOR_KEYS`、`_CIRC_DEN_FACTOR_KEYS` | 1025–1026, 1047, 1051–1053, 1134, 1214–1224, 1325–1333 |
| 纯函数 helper | `_sweepBlockStats(walletsByBlk, bnbByBlk)` | 533–563 |
| 名单 loader（static） | `loadSmartBotWallets` 1806–1847；`loadSniperWallets` 1854–1894；`setSmartBotWalletsForTest` 1897–1899；`setSniperWalletsForTest` 1902–1904；`loadCopyWalletRoster` 1912–1937；`setCopyWalletsForTest` 1941–1945；`loadFamousCopyWallets` 1955–1988；`loadFamousBehaviorGroups` 1999–2028；`_parseFamousBehaviorSection` 2038–2065；`setFamousBehaviorGroupsForTest` 2068–2074；`setFamousCopyWalletsForTest` 2078–2082；`loadNotoriousWallets` 2092–2124；`setNotoriousWalletsForTest` 2128–2132；`loadSmartMoneyWallets` 2144–2179；`loadMachineWallets` 2187–2217；`setSmartMoneyWalletsForTest` 2221–2225；`setMachineWalletsForTest` 2228–2232；`loadGmgnProfiledWallets` 2241–2273；`setGmgnProfiledWalletsForTest` 2277–2281；`loadSybilClusters` 2290–2338；`loadCheatCrewWallets` 2346–2384；`setCheatCrewWalletsForTest` 2388–2392；`setSybilClustersForTest` 2396–2400；`_logInfo/_logWarn` 2403–2404 | 1806–2404 |
| fresh 画像注入 | `setFreshWalletProfiles(winrates)` 5198–5202；`_isFreshWallet(w)` 5205–5209（T4a 已实现；DB loader 在引擎层 `src/core/fresh-wallet-profiles.js`） | 5198–5209 |
| dump 族 | `_dumpQualOf` 3451–3455；`_dumpBetter`（static）3458–3460；`_dumpScan` 3463–3470；`_dumpTouch` 3479–3490 | 3451–3490 |
| 名单记录/流 | `_countFamousNearLaunchBuy` 6546–6568；`_noteFollowCrowd` 6617–6640；`_noteFamousLifetimeBuy` 6651–6678；`_noteSmartLifetimeBuy` 6686–6693；`_noteFamousFlow` 6706–6740；`_famousSellWindowBnb` 6747–6754；`_noteSmartPosition` 6776–6801；`_smartPosStep` 6804–6814；`_smartPosReplay` 6817–6821；`_noteSmartFlow` 6834–6857；`_smartSellWindowBnb` 6864–6871；`_isInflowWallet` 6874–6878；`_noteSmartInflow` 6889–6915；`_evalInflowEvent` 6927–6947；`_noteFamousLaunchZoneFlow` 6965–6979 | 6546–6979 |
| wallet 段写点 | `_applyWalletAggregation` 内 T4d 段（见 §4.1） | 3676–4361 |
| price 段写点 | 任意买 `lastAt`（`_famousAnyBuyLastAt/_smartAnyBuyLastAt`）2575–2594；smart inflow 写点① 2680–2693；`priceReliable` 块内 smartBot 2904–2912、famous near 2914–2925、famous flow+zone 2927–2938、smart flow 2940–2948、famous/smart lifetime + earlyBuy 2950–2965 | 2575–2965 |
| 构建读点 | top20/gmgn/sniper 9870–9912；bigHolder 9914–9927；counterparty 9929–9957；`_circDen` 10058–10072；bundle/`maxBlockBuyCircPct` IIFE 10074–10102；top1/2/dev 10118–10160；maxCopy 10162–10176；famousCopy 10178–10242；famous share 10243–10267；smartCopy 10268–10278；smartBigPos 10279–10298；famous groups 10299–10318；sybil 10320–10344；cheatCrew 10346–10363；`_dumpBest` 10399–10401；`_sweep` 10402–10407；bigBuyers 10727–10728；gmgnProfiled/buyVolumeExSybil 10983–10993；famous flow 11032–11050；smart flow/BigPos 11051–11082；groups literal 11083–11100；dump literal 11253–11259；集中度/名单 literal 11330–11390；top3/5/smartBot/sniper/bigHolder 11399–11415；firstBigBuyer 11489–11497；smartInflowReady 11509–11514；sweep literal 11534–11538；gmgnEntry 投影 11834–11856 | 9870–11856 |
| 子集读点 | `_buildSubsetFactorMap` T4d 23 键（见 §5.4/§10.3） | 9588–9747 |
| gmgnEntry 注入 API（归属冲突见 §1.4） | `setGmgnEntryFactors` 12166–12172；`getGmgnEntryFactors` 12174–12177；`clearGmgnEntryFactors` 12179–12183 | 12166–12183 |

### 1.3 本片**不实现**（跨切片依赖；state 字段 T4a 已预留）

> T4d 的 75 键读点依赖下列外部写点。为让 T4d 可独立对拍，fixture 可通过 `patchTokenState` 种子缺少的 T4e/T4f 状态；集成时由对应切片按 JS 原序接线。

| 依赖写点/函数 | 行号 | 属主 | T4d 关系 |
|---|---|---|---|
| `_walletNetTokens` 更新、`holderCount`/`holderCountExDust`、fresh 持仓累计、`_totalTrades++`、`_circTokens` 标量、`_buyerAddresses/_buyerVolume/_sellerAddresses/_sellerVolume` 基础写、`holderDustTokens`、`_isFreshWallet` | 见 T4a spec | T4a | T4d 只读/追加同点 |
| `_firstBlockBuyerBnb`、`_fbExitAt` 锁存、`_walletEvents`、`_bcRing`、`_positions`、`setBuyState/clearBuyState` | 3696–3699, 3766–3782, 3798–3815, 4872–4923 | T4f | `_firstBigBuyer`/`_walletEvents` 独立：`_firstBigBuyer` 写点归 **T4d**（见 §1.4）；T4f `setBuyState` 读取 T4d 写点 `_famousNearLaunchBuys/_famousNearLaunchBuyBnb/_famousLaunchZoneBuyBnb/_famousLaunchZoneSellBnb`（4872–4878） |
| `_maxSingleBuyTickBnb`、`_trackEntrySmallSellBundle`、`_sellBlockMap`、`_bundleBlocks` + `_bundleEvalBlock`、`_roundTripNoteTick`、`_trackEqualBundleBuy/_settleEqualBundleBlock`、`_trackSmallBundle5Block`、`_buyBlockTrack`、`_blockBuyAgg`/`_maxBlockBuyTokens`/`_maxBlockBuyBlk`/`_maxBuyBlockWallets`/`_maxBlockBuyBnb`/`_maxBlockBuyBnbBlk`/`_secondBlockBuyBnb`/`_secondBlockBuyBlk`、`_blockBuyWalletsAll`/`_blockBuyBnbAll`、`_multiWalletBlockBuyers`、`_blockBuyWalletBnbAll`、`_smallBundle5*`、`_buyAmountsAll`、`_evenBuyBuckets`、`_launchWindowAdvance` 及 launch 各表、`_walletFirstBuyTs`/`_bundleEvents`、`_pruneBundleEvents` | 3687, 3691–3693, 3705–3724, 3786, 4141–4360 | T4e（`_circTokens` 单行 T4a；`_slowDevBuyRing` 归 T4d） | T4d 读 `_maxBuyBlockWallets`（`maxBlockBuyCircPct`）、`_blockBuyWalletsAll/_blockBuyBnbAll`（sweep）；`_maxBuyBlockWallets` 与 `_blockBuyAgg[bn].wallets` 同引用（见 §3.5） |
| `_activityEvents`/`_blkFlow`/`_actBlockTs`/`_walletFirstSeenTs`/`_pruneActivityEvents`、路由累计 `totalRouterBuyBnb/gmgnRouterBuyBnb` | 2598–2609, 4081–4128 | T4b | T4d `_noteFollowCrowd` 在 `_activityEvents.push` 之后调用（4127）；T4d `_walletRoutedBuyBnb` 用 `AGGREGATOR_ROUTER_ADDRS`（与 T4b 同源） |
| holderTrend/holderHistory 写点（wallet 段 4061–4074）、`_minRelPriceBnb/_firstBuyPriceBnb/_relFirstPriceBnb/_relPriceRedis` 等价格锚 | 2785–3028, 4061–4074 | T4c/T4a | T4d `_countFamousNearLaunchBuy`/`_noteFamousLaunchZoneFlow` 读 `_minRelPriceBnb||_firstBuyPriceBnb` 与 `_relFirstPriceBnb` |
| EPR `_eprOnPriceRow/_eprOnWalletRow` | 2705–2713, 3682–3684 | T4g | T4d 不碰 |
| 其它注入投影（narrative/cheat/issuer/FP）与静态 API | 11806–12088, 12108–12298 | T4h | `gmgnEntry` 5 键例外：键属 T4d（冲突见 §1.4） |

### 1.4 plan 与 JS 实际核对偏差 / 跨切片澄清（已在正文落定，交 Lead 签字）

1. **「10 个名单 JSON」计数偏差**：plan §6/§7 写「10 个名单 JSON + fresh winrates 注入」。实际 FA 加载的**文件**为 9 个不同 JSON（`copy-wallet-roster.json`、`famous-copy-wallets.json`（被 `loadFamousCopyWallets` 与 `loadFamousBehaviorGroups` 复用同一文件，后者读 `behavior` 段）、`notorious-wallets.json`、`smartmoney-accum.json`、`machine-wallets.json`、`gmgn-profiled-wallets.json`、`sybil-clusters.json`、`sybil-clusters-manual.json`、`cheat-crew-wallets.json`）+ 2 个 DB loader（`wallets` 表 `smart_bot` / `sniper`）。`config/rosters/famous-wallet-profiles.json` 与 `bluechip-owner-wallets.json` 不在 FA 加载面（web/工具用）。另 `freshWalletWinrates` 来自引擎 `loadFreshWalletWinrates(dbClient)` 后经 `setFreshWalletProfiles` 注入（不是 roster JSON）。**本 spec 按实际代码为准**（§3.3）。
2. **`_applyWalletAggregation` 剩余归属冲突**：plan §6 T4d 写「`_applyWalletAggregation` 剩余全部（…equalBundle…）」，同段 T4e 又列 `_trackEqualBundleBuy/_settleEqualBundleBlock`、`_evenBuyBuckets` 写点、`_buyBlocks`/`_rt*`/`_blockBuy*`/launch 表写点；T4a spec §6.1 已把它们逐槽标 `[hook→T4e]`/`[hook→T4f]`/`[hook→T4g]`/`[hook→T4c]`/`[hook→T4b]`。**本 spec 提议按 T4a 槽位表切分**：T4d 只实 §4.1 标注 `[T4d]` 的行；T4e/T4f/T4g/T4c/T4b 保持各自槽位（清单见 §1.3 与 §4.1）。`_slowDevBuyRing`（3744–3761）按 T4a spec §1.1/§6.1 归 T4d（T4e `_bundledAvgTradeFactors` 只读）。
3. **`maxBlockBuyCircPct` / `_sweepBlockStats` 归属**：plan §4.F3 把两键列 T4d，但 plan §6 T4e 方法列表含 `_sweepBlockStats`/`_bundleClusterFactors`；JS 完整路径的 `maxBlockBuyCircPct` 实际由 `_bundleClusterFactors` 产出（8319–8326, 8436），`neededKeys` 分支与 subset 才用内联公式（10089–10098, 9595–9605）。**提议**：T4d 定义 `max_block_buy_circ_pct(state, circ_den)` 与 `sweep_block_stats(...)` 两个纯 helper；T4e 的 `_bundleClusterFactors` 调用同一 helper 产出同值（不得两份公式漂移）；T4e 负责 `_maxBuyBlockWallets`/`_blockBuy*All` 写点；T4d 独立验收可用 `patchTokenState` 种子这两张表/`_maxBuyBlockWallets`。
4. **`gmgnEntry*` 5 键归属冲突**：plan §4.F7（T4h 注入投影段）叙述 gmgnEntry 五键，plan §6 T4h 键清单（67 键）**不含**该五键；plan §5.2 T4d 键清单（sha 锁定）**含**该五键，且 JS 投影块位于 11834–11856（plan §6 T4h 的 `_buildFactorMap` 11806–12088 区间）。**本 spec 提议**：T4d 负责该 5 键的键定义/默认值/投影语义，并实现 `_buildFactorMap` 11834–11856 投影块；静态 API `setGmgnEntryFactors/getGmgnEntryFactors/clearGmgnEntryFactors`（12166–12183）可随 T4d 一并落（fixture 需要注入面）或留给 T4h，但**不得双写投影/双份默认值**。建议 T4d 一并落 API+投影，T4h 的 62 键排除 gmgnEntry。见 §10.6 Q1。
5. **T4a `holdersExSybil` 公式缺少 `_needSybil` 门**：T4a spec §7.2 #31 写 `sybilRosterActive ? holderCount - _sybilClusterHolderN : holderCount`，简写为 `_sybilClusterWallets && size>0`；JS 实际 `_sybilRosterActive = _needAny(_SYBIL_FACTOR_KEYS) && !!_sybilClusterWallets && size>0`（10329–10330，`_SYBIL_FACTOR_KEYS` 含 `holdersExSybil` 自身 1224）。完整路径 `_needAny` 恒真 → 行为一致；`opts.neededKeys` 路径若未请求 sybil 三键则**不扣除**（即使名单激活）。T4d 落地时统一通过 `sybil_stats(state, need_sybil)` 返回 `{active, clusterNet, clusterHolderN, clusterBuyBnb}` 供 `holdersExSybil`（T4a）与 T4d 两键共用；建议 Lead 在 T4a spec 补此门，不改语义。
6. **`_maxBlockBuyWallets` 空钱包块 quirk**：`_blockBuyAgg` 写入对 `walletAddr=null` 的买单也累计 `_bb.b`/`_bb.bnbB`（4145–4156），但 `wallets` 为空 Set；若这种无钱包块成为全史最大 token 量块，`_maxBuyBlockWallets` 指向空 Set → `maxBlockBuyCircPct=0`（即便有其它买入块）。实测见 §8 P12（E1：block8 无钱包买 50M 成为最大块 → `maxBlockBuyCircPct=0`，而 `maxBlockBuyWallets=1` 来自 `_blockBuyWalletsAll` sweep）。严格复刻。
7. **`_famousFollowAnchors` 乱序不收敛（>16 锚 + 晚到跟单）**：锚逐出按**到达序** shift；若 16 个新 famous 买先到把旧锚逐出后才收到落在旧锚 2s 窗内的跟单（且该跟单 ts 在旧锚窗内），旧锚已不在 → 漏计。实测 chain=5 vs adversarial=0（§8 P6）。严格复刻；不得对任意乱序 defer 断言直推≡乱序。
8. **`_famousSellPendAt` 到达序敏感**：同一事件集 {buy@T+3000, sell@T+2000}：先 apply buy 后 sell → pend=T+2000（`famousSellPendingSec=3`）；先 sell 后 buy → buy 清除 pend → null。严格复刻（§8 P5）。
9. **`_firstBigBuyer` latch 到达序敏感**：`!state._firstBigBuyer && bnbAmount >= firstBigBuyerMinBnb` 首到胜（write-once）；直接/链上序=链上首个大买；乱序 defer 可能锁到不同钱包 → `firstBigBuyerHoldPct` 不同。严格复刻（§8 P9）。
10. **`_noteSmartInflow` 镜像首见实体 ts/price 到达序敏感**：同块同额镜像钱包并入「首见实体」（ts/price/firstTok 取首见者）；乱序到达改变首见者（§8 P7）。严格复刻。
11. **`loadFamousBehaviorGroups`/所有 loader 的模块级幂等判据是 truthy**：`if (_xxx) return _xxx;`（空 Set/Map 亦 truthy → 加载出空后不再重试；失败留 null → 可重试）。`loadSybilClusters` 主文件 ENOENT 时提前返回空 Set **不读** manual 文件；manual schema 抛错发生在主 Set 已赋值之后（模块变量已落主集）。
12. **大小写 quirk 矩阵**（§2.6）：多个名单写点用 raw `.has(walletAddr)` 对小写名单；`_isInflowWallet` 亦 raw；`_gmgnProfiledWallets.has(addr)` raw；`_machineWallets.has(walletAddr)` raw；`_smartBotWallets`/`_sniperWallets` 名单本身 DB 原样（无 lowercase）；而 `_famousLifetimeBuy*`/`_smartLifetimeBuy*`/`_noteFollowCrowd`/`_noteSmartPosition`/`_famousGrp*`/`_devWallets`/读点 `.toLowerCase()` 大小写不敏感。逐项见 §2.6，全部按 JS 严格复刻，不做「统一归一」。
13. **`_famousGrp*` 读门错位 quirk**：读点以 `state._famousGrpBuyWallets` 是否存在为分组表启用判据（10305）；但 `_famousGrpPosNet` 在钱包段对分组钱包净持仓跨界时维护（3837–3848），即使该买行不可靠（prelude priceReliable false / defer `smartBotEligible=false` 未调用 `_noteFamousLifetimeBuy`）也会写 `_famousGrpPosNet`。结果可能 `grpBuyWallets=null`、`grpPosNet={swing:…}` → 十六键全 0/null（而 `famousHoldSharePct` 仍含该持仓）。实测见 §8 P8。
14. **`famousEarlyBuySharePct` 与 `famousLifetimeBuyN` 大小写不对称**：`_earlyFamousBuyBnb` 写点 raw `.has(walletAddr)`（大写 famous 不计分子，但 `_earlyBuyBnb` 照加）；`_noteFamousLifetimeBuy` 内部 lowercase（大写 famous 计入）。实测 §8 P4。
15. **`loadCheatCrewWallets` 元素形状**：`addrOf` 对 string 直接返回（**空串 `''` 也接受**并入 Set），对对象取 `address` 字符串（空串亦接受）；其它形状 throw。其余 string 数组 loader 均有 `&& w` 过滤空串。
16. **`setSmartBotWalletsForTest`/`setSniperWalletsForTest`**：JS `x ?? null` 原样存放（不转 Set、不 lowercase）；T4a Rust 已以 `Option<IndexSet>` 建模（fixture 传唯一致值集等价）。`setFamousBehaviorGroupsForTest(undefined)` 返回当前值不改；Rust 以 `Option<Vec<(String,String)>>` 建模（None=null）并在 spec §10.6 Q8 登记 undefined 形状。
17. **`smartmoney-accum.json` 注释路径漂移**：源码注释多处写 `data/kol-study/smartmoney-accum.json`，loader 实际读 `config/rosters/smartmoney-accum.json`（2150）；引擎启动注释 `data/kol-study/...` 同旧。以 loader 代码为准；无第二路径回退。plan §11 Q6 同结论。
18. **`famousEarlyBuySharePct` 分母 `_earlyBuyBnb` 不含 `walletAddr=null` 行**（调用点 `walletAddr` 守卫 2954/4018），但 `totalBuyBnb` 含无钱包买（price段 T4a 计数）→ 两分母口径不同；`famousBuySharePct` 分母 totalBuyBnb 含无钱包行。已实测（E1）。
19. **`maxBlockBuyCircPct` 舍入式**：`Math.round(circPct*10)/10`（非 toFixed）；实测 87.654322→87.7；`sybilClusterHolderCircPct` 同为 `Math.round(x*1000)/10`；`cheatCrewBuyBnb` 为 `Math.round(sum*1e4)/1e4`；其余多数为 `parseFloat/toFixed` 或 `Number(toFixed)`。

---

## 2. 输入 / 输出契约（T4d 视角）

### 2.1 Tick 字段（全部沿用 T4a `FaTick`；T4d 重点）

| 字段 | T4d 规则 |
|---|---|
| `sender_address` | `walletAddr = sender_address || trader_address || null`（真值串，raw 大小写；空串 falsy 回落）。defer 时价格段可能缺真 sender（回退 trader），wallet 段用回推真 sender |
| `trader_address` | `_walletRoutedBuyBnb` 判据：`String(tick.trader_address).toLowerCase()` ∈ `AGGREGATOR_ROUTER_ADDRS`（9 址常量）；`bundleEvents.trader` 等 T4e。注意 `_walletRoutedBuyBnb` 写入嵌套条件见 §4.2 |
| `trade_type` | `isBuy = tick.trade_type === 'buy'`（严格相等；其它值按卖） |
| `price_bnb` | 局部 `priceBnb = tick.price_bnb || 0`；`smartInflow`/nearLaunch/zone 需 `>0`；`_noteSmartFlow/_noteFamousFlow` 不读 price（但仅在 priceReliable/补跑资格下调用） |
| `bnb_amount` | `bnbAmount = tick.bnb_amount || 0`；可为负/0；所有阈值/窗口按此原值 |
| `token_amount` | `tokenAmount = tick.token_amount || 0`；`_walletNetTokens`/smartPos/firstBigBuyer 需 `>0`（外层 `if (tokenAmount > 0)` 守卫）；dev 自买 tokens 直接加（同一 tokenAmount 局部值） |
| `block_number` | 局部 `blockNumber = tick.block_number != null ? Number(tick.block_number) : null`；`_smartPosPeak` 序键用 `blockNumber*1e7 + (li??0)`；`dump` 序键 `blockNumber*1e7 + li??0`；`inflow` 需 `blockNumber !== null`；`_famousFollow` 不用块号 |
| `log_index` | 局部 `logIdx = tick.log_index != null ? Number(tick.log_index) : null`（T4a/T4b）；smartPos/dump 在 `tick.log_index != null` 时 `Number(tick.log_index)`，否则 fallback（smartPos→0；dump→到达序计数） |
| `timestamp` | `ts = tick.timestamp`；所有窗口/秒数相对 now 与事件 ts；`tick.timestamp` 0/falsy 使 `processTick` 返回 null；`earlyBuy` 窗 `ts - createdAtMs <= 10000` |
| `tx_hash` | dev 自买判定 `tick.tx_hash === state.createTxHash`（严格相等，区分缺失 undefined≠null）；无 lowercase |
| `price_accepted` | 仅 `applyWalletTick` 读：`smartBotEligible = tick.price_accepted === true && bnbAmount >= minPriceUpdateBnb`；决定 defer 钱包段哪些名单写点补跑（见 §4.5） |
| `price_outlier` | T4d 不直接读（T4a 的 priceReliable 已排除；`_noteSmartInflow` 价格段挂在 chainLate 域外，**不读** priceReliable/outlier——但要求 `priceBnb>0`） |

### 2.2 时钟注入

- 全部 T4d 周期/窗口判定只读 `now` 入参（`_buildFactorMap(state, now)`）：`famousSellPendingSec`、`sinceLastFamous*`、`recentFamousSellBnb`、`sinceLastSmart*`、`recentSmartSellBnb`、`machineNetBuy180`、`smartInflowReady`、各 `*SinceBuySec`、`dumpingBuyerLastSellSec`、`firstBigBuyerHoldPct`（无 now）、`famousSellWindowBnb/_smartSellWindowBnb`、`_sweep`（无 now）。
- 状态推进类写点用 `tick.timestamp`（事件 ts）与窗口常量（`famousSellWinMs` 等）；**T4d 无 `Date.now()` 调用**（除 T4a 的 `registerToken`/`getFactorKeys` 探针既有默认钟）。
- 窗口方向约定（逐字）：
  - `recentFamousSellBnb` / `recentSmartSellBnb`：`e.ts > now - winMs`（**严格 >**；事件恰在 `now-winMs` 不计）。
  - `machineNetBuy180`：`e.ts >= now - machineFlowWinMs`（**闭下界**；恰在线计入）。
  - `smartInflowReady`：`now - _inflowEventAt <= inflowReadyHoldMs`（**闭**；且 `now < eventAt` 时负差 ≤ 仍为 1）。
  - `_famousSellEvents`/`_smartSellEvents` 裁剪（仅 len>64）：`cutoff = ts - 5*winMs`; 删头部 `e.ts < cutoff`（严格 <；用**当前事件 ts** 而非 now）。
  - `_machineFlowRing` 裁剪：`cutoff = tick.timestamp - (machineFlowWinMs + machineFlowMarginMs)`; 删头部 `e.ts < cutoff`。
  - 跟随窗：`[anchorTs, anchorTs+2000]` 闭区间（`e.ts >= ts && e.ts - ts <= 2000` / 迟到非 famous `ts >= a.ts && ts - a.ts <= 2000`）。
  - earlyBuy 窗：`tick.timestamp - state.createdAtMs <= 10000`（含恰 10000；负差也满足）。
  - `_noteFollowCrowd` 锚上限 16（`FOLLOW_ANCHOR_MAX`）；`SMART_POS_KEEP_EVTS=128`（尾部压实阈值 `>256`）。

### 2.3 数值 / 舍入 / 空值约定

| 输出处理 | 键 |
|---|---|
| 原始 f64（不舍入） | `top1HolderCircPct, top1HolderSupplyPct, top2HolderCircPct, top2HolderSupplyPct, top3HolderShare, top5HolderShare, bigHolderShare, counterpartyOverlapRate, counterpartyOverlapVolume, sniperHolderShare, maxCopyWalletHolderCircPct, famousCopyWalletCircPct, famousCopyWalletSupplyPct, famousLifetimeBuyBnb, smartCopyWalletCircPct, notoriousWalletCircPct, notoriousWalletSupplyPct, buyVolumeBnbExSybil, devHoldSupplyPct, devSelfBuySupplyPct` |
| `parseFloat(x.toFixed(2))` | `famousBuySharePct, famousHoldSharePct, famousEarlyBuySharePct, firstBigBuyerHoldPct` |
| `Number(x.toFixed(2))` | `gmgnUserPct` |
| `parseFloat((100*… ).toFixed(2))` | `gmgnProfiledBuyerPct` |
| `Number(x.toFixed(1))` | `smartBigPosRemainPct, famous*SinceBuySec`（4 组 ×4）、`sinceLastFamousAnyBuySec, sinceLastFamousBigBuySec, sinceLastSmartAnyBuySec, sinceLastSmartBigBuySec, famousSellPendingSec, dumpingBuyerLastSellSec`（后两者先 `Math.max(0,…)`） |
| `Number(x.toFixed(4))` / `parseFloat` | `recentFamousSellBnb, recentSmartSellBnb, machineNetBuy180`（`Number`）；`dumpingBuyerMaxBuyBnb`（`parseFloat`）；`famous*BuyBnb`（4 组，`Number(toFixed(4))`）；`postSweepMedBlockBuyBnb`（`parseFloat(toFixed(4))`） |
| `Math.round(x*10)/10` | `maxBlockBuyCircPct` |
| `Math.round(x*1000)/10` | `sybilClusterHolderCircPct` |
| `Math.round(x*1e4)/1e4` | `cheatCrewBuyBnb` |
| 整数计数/布尔 0/1 | 其余全部（`famous*BuyN, smartBigPosWallets, bigHolders*, smartBotCount, bigBuyersCount, bigBuyersHeldDust, cheatCrewWallets, famousLifetimeBuyN, famousParticipantWallets, smartLifetimeBuyN, famousFollowSlotMaxWallets, smartInflowReady, gmgnEntryChecked/Present, *Wallets`） |
| `null` 语义（0≠null） | 见 §5 逐键；常见：supply 缺失时 `top1/2HolderSupplyPct/top3/5HolderShare/bigHolderShare/devHold/devSelf=null`（但 `famousCopyWalletSupplyPct=0`、`notoriousWalletSupplyPct=null` 仅名单激活时、空态默认 0）；`maxCopy…/sniperHolderShare/gmgnProfiledBuyerPct/smartBigPosRemainPct/firstBigBuyerHoldPct/dumpingBuyerLastSellSec/postSweepMedBlockBuyBnb` 缺证据 null；`sinceLast*` 无买入 null；`*SinceBuySec` 组未买 null；`famousSellPendingSec` 无 pend null。 |

- **NaN/Infinity**：JS 中 `NaN` 比较恒 false；`Math.max/min` 规则保持；`_walletDump.ms` 初值 `-Infinity`（仅内部；输出 `dumpingBuyer*` 不受 Infinity 直接暴露，但 state 快照编码 `$jsNumber`）。`_smartPosPeak.lastSeq` 初值 `-Infinity`（state 快照 `$jsNumber`）。
- **`-0`**：`Number((... ).toFixed(...))` 可产生 0；`Math.max(0, …)` 消负；`-0` 对拍按编码协议 `$jsNumber:"-0"`（如有）；本片公式未产生显式 -0 输出（除可能 `100 * -0 / ...`；比较按 `Object.is`/编码）。
- **字符串/地址**：全部地址匹配规则见 §2.6；**不得**统一 lowercase。

### 2.4 集合 / 顺序与 tie-break

- `_walletNetTokens` / `_buyerVolume` / `_sellerVolume` / `_buyerAddresses` / `_sellerAddresses`：**保序 Map/Set**（IndexMap/IndexSet）。迭代序影响：
  - top20 稳定插入（严格 `<` 比较；等值保持先到列前；`if (i>=20) continue`）；top3/top5 为值求和（浮点加序随 `_walletNetTokens` 插入序；值相同多钱包时求和对序敏感尾差）。
  - `_posNetSum` / `_posTotal`、`_devHoldNet`、`_gmgnPos`、famous/smart/notorious/sybil/cheatCrew 扫描加总：按 Map 插入序。
  - `counterparty` 两趟：先 `_buyerAddresses` 插入序；后 `_sellerAddresses` 插入序跳过已在 buyer 的地址；`_v = (buyerVolume||0) + (sellerVolume||0)`（buyer 在前）。
  - `_top20` 用于 `sniperHolderShare` 时按其当前顺序累加 `_sum20/_sumSn`。
- `_walletDump` 记录：`s1/s2` 按链上序键取最近两笔卖（`_seq` 大者为 s1；严格 `>`）；等额单笔大买并列取**链上序更早**（`bnb === mb && seq < ms` 才替换）；`_dumpBest` 全序 `mb` 降序、`mb` 相等按钱包地址字符串 `<` 升序（JS UTF-16 字典序，原样大小写）；`_dumpScan` 遍历 `_walletDump` 插入序但结果与序无关（全序）；`_dumpTouch` 维护不变量 `_dumpBest == _dumpScan`。
- `_sweepBlockStats`：扫筹块 = 钱包数最多；并列取 `bnbByBlk.get(bn)||0` 大者；再并列取块号小者（`bn < sweepBlk`）；完全确定性；post 块 = `bn > sweepBlk && b > 0`，升序排序后取 `post.floor(len/2)`；`parseFloat(toFixed(4))`。
- `_famousFollowAnchors`：Vec，push 顺序=到达序；famous 买时若 `anchors.length >= 16` 先 `shift()` 最旧并 `max = max(max, evicted.set.size)`；读点 max(已并入, 活跃锚 `set.size`)。
- `_famousSellEvents`/`_smartSellEvents`/`_machineFlowRing`：到达序 Vec；读按 ts 条件过滤，累加顺序=Vec 序（乱序到达浮点尾差）。
- `_smartPosPeak.evs`：钱包级；`late = seq < p.lastSeq`；迟到时**稳定排序** `evs.sort((x,y)=>x.s-y.s)`（等 seq 保到达序）后从 base 全量重放；不迟到路径 O(1) 从尾部单步推进 `p.cur`；`evs.length > 256` 时重放 + 压实：`cut = len-128`，`base = step(base, evs[0..cut])`，`evs = evs[cut..]`。**seq 相等不视作 late**（`<` 而非 `<=`）。
- `_inflowEntities`：key `wallet`（raw）；镜像成员共享同一实体对象引用（JS `Set(ents.values())` 去重）；`_evalInflowEvent` 实体按 `ts` 升序**稳定排序**（等 ts 保实体首次创建序）。

### 2.5 两阶段喂食（defer）下 T4d 契约

- **直推（`processTick` 无 `deferWallet`）**：价格段先写任意买 `lastAt`（2575–2594，全量区）与 smart inflow 写点①（2680–2693，`!deferWallet` 门）；随后在 outlier 判定后、价格追踪前调用 `_applyWalletAggregation(state,tick,{isBuy,bnbAmount,tokenAmount,blockNumber,eprDataPlane,eprRowSeq})`（2718–2722，**无 `smartBotEligible`/`deferred`**）；其后 price 追踪与 `priceReliable` 块内写 smartBot/famous near/famous flow/zone/smart flow/famous+smart lifetime/earlyBuy（2904–2965）。因此直推每个 T4d 写点**恰计一次**（`_famousAnyBuyLastAt/_smartAnyBuyLastAt` 在 price 段与 wallet 段各写一次，Math.max 幂等无害；`_famousFollowCrowd` 只在 wallet 段一次）。
- **defer（`processTick(tick,{deferWallet:true})` + `applyWalletTick(tick)`）**：
  - 价格段跳过所有 `deferWallet` 门写点（`!deferWallet && …`）与整个 `_applyWalletAggregation`；只写 2575–2594 两个 `anyBuyLastAt`（全量区，raw 名单门）与 `_noteSmartInflow` 价格段（2680 条件 `!deferWallet` 跳过）。
  - `applyWalletTick` 先校验 state（无 state **throw** `[FA] applyWalletTick: token <addr> 无 state——价格段必须先行（processTick deferWallet）`）、`walletDeferredApplied++`、`smartBotEligible = tick.price_accepted === true && bnbAmount >= minPriceUpdateBnb`、`_marketOnWalletTick`（T4g）、EPR pending 出队，然后 `_applyWalletAggregation(..., {deferred:true, smartBotEligible, eprDataPlane, eprRowSeq})`，再 `_noteSlamEvent`（T4f），最后按 `opts.emitFactors!==false` build 并以**该 tick 自己的 timestamp** 作为 now emit（as-of 键可能与后续 build 不同）。
  - **`price_accepted` 缺失/非 true** → `smartBotEligible=false` → defer 路径以下 T4d 写点**全部不跑**（即使列在名单内）：smartBotBuyBnb、famous nearLaunch、famous flow+zone、smart flow、famous/smart lifetime、earlyBuy、smart inflow；但**不挂 `smartBotEligible` 的写点照跑**：`_famousAnyBuyLastAt`（wallet 段无门，raw 名单门）、`_smartAnyBuyLastAt`、`_famousFollowCrowd`、`_machineFlowRing`、`_noteSmartPosition`、`_famousGrpPosNet`、`_firstBigBuyer`、`_walletDump`、`dev*`、`_walletRoutedBuyBnb`、`_bigBuyerCohort`、`_gmgn*`、`_slowDevBuyRing`、`bigBuyersHeldDust` 等。
  - 每个 deferred tick 各 emit 一次 `factorsUpdated`（价格段 + wallet 段各一次，消费侧去重）。
- **直推 ≡ defer（同链序 apply）**：T4d 写点除 `_famousNearLaunchBuy*`/`_famousLaunchZone*` 的锚读取时机与 `earlyBuy` 外均应一致；实测 `_test_famous_behavior_factors E1`（16 键逐位一致）、`_test_smart_unwound_release B1/B2`、`_test_dev_unwound_arm B1–B3`、`_test_cheat_crew_roster D` 已锁。**`_famousNearLaunchBuys`/`_famousLaunchZone*`/`_countFamousNearLaunchBuy`/`_noteFamousLaunchZoneFlow` 在 defer 下锚取 apply 时刻的 `_minRelPriceBnb`**（价格段全部价格行已先到，可能比直推逐笔时已更低）；若直推路径价格逐笔下移而某笔买入恰在 10%/40%/60% 边界，两路径可不同 → fixture 须按每条路径的 JS 实测录制，不手算；正常区间内一致。`_noteFamousLifetimeBuy` 等在 direct 用 priceReliable，defer 用 `smartBotEligible`（price_accepted && bnb>=min）——等价于 priceReliable 的重算（见 T4a/T4b）。
- **`applyWalletTick` emit 的 `now`**：等于该 deferred tick 的 `tick.timestamp`；乱序回推时 as-of/窗口键（`sinceLast*`、`*SinceBuySec`、`recent*SellBnb`、`machineNetBuy180`、`smartInflowReady`、`dumpingBuyerLastSellSec`）以旧 ts 现算，与最终 `buildFactorMap(latest now)` 不同属预期。

### 2.6 大小写敏感性矩阵（实测源见 §8 P4/P13；**必须逐项复刻**）

| 操作/键 | 判据（JS 逐字） | 行为 |
|---|---|---|
| `_smartBotWallets` 加载/写点 | DB `wallets.address` 原样入 Set（**不 lowercase**）；write 条件 `_smartBotWallets.has(walletAddr)` | 精确大小写匹配；lowercase 名单 vs 大写 sender→漏 |
| `_sniperWallets` 加载/读点 | DB 原样入 Set；`addr` 取自 `_top20` 的 `_walletNetTokens` key（raw）；`_sniperWallets.has(addr)` | 精确大小写匹配 |
| `_gmgnProfiledWallets` 写点 | loader lowercase；write `if (_gmgnProfiledWallets && _gmgnProfiledWallets.has(addr))`（addr=walletAddr raw；`_gmgnBuyerSeen` 存 raw） | 仅小写钱包地址命中；大写地址入分母不入分子 |
| `_machineWallets` 写点 | loader lowercase；write `_machineWallets.has(walletAddr)` raw | 仅小写地址入机器流环 |
| `_isInflowWallet` | `_famousCopyWallets.has(walletAddr)` / `_smartMoneyWallets.has(walletAddr)` raw（名单 lowercase） | 大写名单钱包 **不入**涌入实体 |
| `_famousCopyWallets` 写点 | `_famousAnyBuyLastAt`（2581/4000）、`_countFamousNearLaunchBuy` 调用点（2922）、`_noteFamousFlow`/`_noteFamousLaunchZoneFlow` 调用点（2932/3990）、`_earlyFamousBuyBnb`（2961/4023）均 raw `.has(walletAddr)`；`_noteFamousLifetimeBuy` 内部 `walletAddr.toLowerCase()` 再 `has`（无 raw 门） | 混合：any/flow/near/zone/earlyFam 大小写敏感；lifetime/participant/group/lifetimeBnb 大小写不敏感 |
| `_smartMoneyWallets` 写点 | `_smartAnyBuyLastAt`（2589/4031）、`_noteSmartFlow` 调用点（2945/4010）raw `.has(walletAddr)`；`_noteSmartLifetimeBuy` 内部 lowercase | any/smart flow 大小写敏感；lifetime 不敏感 |
| `_noteFollowCrowd` | `walletAddr.toLowerCase()`、`e.w.toLowerCase()` 判 famous/存入 set | 大小写不敏感（大写 famous 亦建锚/计跟单） |
| `_noteSmartPosition` 写点 | `_smartMoneyWallets.has(walletAddr.toLowerCase())`；`_smartPosPeak` key lowercase | 大小写不敏感 |
| `_famousGrpPosNet` 写点 | `_famousCopyWallets.has(_wlc)`/`_famousBehaviorGroups.get(_wlc)`（lowercase） | 大小写不敏感 |
| 读点名单匹配（`maxCopy/famousCopy/notorious/cheatCrew/sybil/smartCopy/famousHoldShare`） | `_walletNetTokens` key `.toLowerCase()` 后查 lowercase 名单 | 大小写不敏感 |
| `_devWallets` / `devHoldSupplyPct` | 写 `String(wallet).toLowerCase()` 入 Set；读 `String(addr).toLowerCase()` 查 Set | 大小写不敏感（注意 `_walletNetTokens` key 仍 raw，多个大小写 key 都会被计入） |
| `_firstBigBuyer` / `firstBigBuyerHoldPct` | latch `wallet: walletAddr` raw；读 `_walletNetTokens.get(b.wallet)` raw | 与 net map key 同源；同一钱包两种大小写视为两 key |
| `_walletDump` / dumping | key `walletAddr` raw；tie 比较 raw 字符串 | 同一钱包两种大小写分为两个记录；tie 按 raw 字典序 |
| `_inflowEntities` | key `wallet` raw（`_noteSmartInflow` 不改写） | raw |
| `_walletRoutedBuyBnb` | key `walletAddr` raw；判据 `String(tick.trader_address).toLowerCase()` ∈ routers | key raw；trader 判据不敏感 |
| `_famousAnyBuyLastAt` 等任何 read 侧 | 读 state 数值，无名单门 | 写时决定 |

> 结论：**不要把名单 lookup 统一成 lowercase**；fixture 必须包含混合大小写钱包（按 §10.2 `fa-t4d-case-001`）锁定上述每一条。

---

## 3. 状态与模块级结构

### 3.1 `TokenState` 字段（T4d 读写；初值来自 `_createEmptyState` L5245–5734）

> Rust 现有 `state.rs` 已按 T4a §3.3 预留字段（多数 `Value`/`Vec<Value>` 占位）。T4d 应替换为强类型（下列「Rust 建议」）；字段名保持 JS 原名（encode 映射），初值与 JS 一致。未列出的字段归 T4a/T4b/T4c/T4e/T4f/T4g，T4d 不重复声明。

| JS 字段 | JS 初值 | Rust 建议 | T4d 角色 |
|---|---|---|---|
| `createTxHash` | `null` | `Option<String>`（T4a） | 读（dev 自买判定） |
| `_devSelfBuyTokens` | `0` | `f64` | 写（+tokenAmount）/读 |
| `_devWallets` | `Set()` | `IndexSet<String>` | 写（lowercase）/读 |
| `_earlyBuyBnb` / `_earlyFamousBuyBnb` | `0` / `0` | `f64` | 写/读 |
| `_walletNetTokens` | `Map()` | `IndexMap<String,f64>` | 读（所有集中度/名单/持仓键；T4a 写） |
| `_walletRoutedBuyBnb` | `Map()` | `IndexMap<String,f64>` | 写/读 |
| `_smartBotBuyBnb` | `Map()` | `IndexMap<String,f64>` | 写/读 |
| `_bigBuyerCohort` / `bigBuyersCount` / `bigBuyersHeldDust` | `Set()` / `0` / `0` | `IndexSet<String>` / `i64` / `i64` | 写/读 |
| `_gmgnBuyerSeen` / `_gmgnBuyerProfiled` | `Set()` / `0` | `IndexSet<String>` / `i64` | 写/读 |
| `_buyerAddresses/_sellerAddresses/_buyerVolume/_sellerVolume` | `Set()/Set()/Map()/Map()` | `IndexSet<String>` / `IndexMap<String,f64>` | 读（T4a 写 K 组） |
| `_walletDump` | `Map()` | `IndexMap<String, WalletDumpRec>`；`WalletDumpRec{mb:f64, ms:f64, s1:Option<DumpSell>, s2:Option<DumpSell>}`，`DumpSell{seq:f64, ts:i64}`（`ms` 初 `-Infinity`） | 写/读 |
| `_dumpArrivalSeq` | `0` | `i64` | 写（无块号/无 li 回退） |
| `_dumpBest` | `null` | `Option<DumpBest{wallet:String, mb:f64, last_sell_ts:i64}>` | 写/读 |
| `_famousNearLaunchBuys` / `_famousNearLaunchBuyBnb` | `0` / `0` | `i64` / `f64` | 写/读（T4f setBuyState 读） |
| `_famousLaunchZoneBuyBnb` / `_famousLaunchZoneSellBnb` | `0` / `0` | `f64` | 写/读（T4f 读） |
| `_famousBigBuyLastAt` / `_famousAnyBuyLastAt` | `null`/`null` | `Option<i64>` | 写/读 |
| `_famousSellEvents` | `[]` | `Vec<SellEvent{ts:i64, bnb:f64}>` | 写/读 |
| `_famousSellPendAt` | `null` | `Option<i64>` | 写/读 |
| `_famousFollowMaxWallets` | `0` | `i64` | 写/读 |
| `_famousFollowAnchors` | `[]` | `Vec<FollowAnchor{ts:i64, set:IndexSet<String>}>` | 写/读 |
| `_famousLifetimeBuyBnb` | `0` | `f64` | 写/读 |
| `_famousLifetimeBuyWallets` | `Set()` | `IndexSet<String>` | 写/读 |
| `_famousBuyWalletsExNotorious` | `Set()` | `IndexSet<String>` | 写/读 |
| `_famousGrpBuyWallets` | `null` | `Option<IndexMap<String, IndexSet<String>>>`（惰性） | 写/读（读门） |
| `_famousGrpBuyBnb` | `null` | `Option<IndexMap<String,f64>>`（惰性） | 写/读 |
| `_famousGrpLastBuyAt` | `null` | `Option<IndexMap<String,i64>>`（惰性） | 写/读 |
| `_famousGrpPosNet` | `null` | `Option<IndexMap<String,f64>>`（惰性） | 写/读 |
| `_smartLifetimeBuyWallets` | `Set()` | `IndexSet<String>` | 写/读 |
| `_smartPosPeak` | `Map()` | `IndexMap<String, SmartPosPeak>`；`SmartPosPeak{base:SmartPosState, cur:SmartPosState, evs:Vec<SmartPosEv>, last_seq:f64}`；`SmartPosState{net,pk,pc,bt,bb:f64}`；`SmartPosEv{s,d,t,b:f64}`；`last_seq` 初 `-Infinity` | 写/读 |
| `_smartPosArrivalSeq` | `0` | `i64` | 写（无块号回退） |
| `_smartBigBuyLastAt` / `_smartAnyBuyLastAt` | `null`/`null` | `Option<i64>` | 写/读 |
| `_smartSellEvents` | `[]` | `Vec<SellEvent>` | 写/读 |
| `_machineFlowRing` | `[]` | `Vec<MachineFlowEv{ts:i64, b:f64}>` | 写/读 |
| `_inflowEntities` | `Map()` | `IndexMap<String, usize>` + `Vec<InflowEntity{ts:i64, blk:i64, price:f64, amt:f64, first_tok:f64, bought_tok:f64, sold_tok:f64}>`（见 §3.5 共享引用） | 写/读 |
| `_inflowEventAt` | `null` | `Option<i64>` | 写/读 |
| `_firstBigBuyer` | `null` | `Option<FirstBigBuyer{wallet:String, tokens:f64}>` | 写/读 |
| `_slowDevBuyRing` | `[]` | `Vec<SlowDevBuyEv{ts:i64, blk:Option<i64>, li:Option<f64>, w:String, bnb:f64}>`（T4a spec 归 T4d） | 写/读（T4e `_bundledAvgTradeFactors` 消费） |
| `_maxBuyBlockWallets` | `null` | `Option<Arc<RefCell<IndexSet<String>>>>` 或等价别名（T4e 写；T4d 读） | 只读 |
| `_blockBuyWalletsAll` / `_blockBuyBnbAll` | `Map()`/`Map()` | `IndexMap<i64, IndexSet<String>>` / `IndexMap<i64, f64>` | 只读（sweep） |
| `_maxBlockBuyTokens`/`_maxBlockBuyBlk`（T4e） | `0`/`null` | T4e | T4d 不需 |
| `_holderDustTokens` | `0` | `f64` | 只读（bigBuyer/holder 门） |
| `_relPriceBnb/_relFirstPriceBnb/_firstBuyPriceBnb/_minRelPriceBnb` | `0` | `f64`（T4a/T4c） | 只读（famous near/zone 锚） |
| `_circTokens` | `0` | `f64`（T4a） | 只读（`_circDen`） |
| `createdAtMs/totalSupply/creatorAddress/platform` | — | T4a | 只读 |
| `_gmgnEntryOverrides`（模块级，见 §3.2） | `null` | SharedFaState | 读（gmgnEntry 5 键） |
| `_famousNearLaunchBuys` 等（T4f 读）| — | — | T4d 负责不丢 |

> `_walletEvents`、`_bcRing`、`_firstBlockBuyerBnb`、`_positions` 等归 T4f（T4a spec §6.1 槽位）；`_evenBuyBuckets`、`_bundleBlocks`、`_sellBlockMap`、`_maxSingleBuyTickBnb`、`_rtWallet*`、`_entrySmallSellBlocks`、`_launch*`、`_blockBuy*`（除只读上两表）等归 T4e；`_activityEvents` 等归 T4b；holderTrend 表归 T4c；EPR 表归 T4g。

### 3.2 模块级共享状态（`SharedFaState`；跨 FA 实例共享）

T4a spec §3.2 已建模：`fresh_wallet_winrates: IndexMap<String,f64>`、`fresh_profiles_injected: bool`、11 组名单槽位（`smart_bot_wallets`, `sniper_wallets`, `copy_wallets`, `gmgn_profiled_wallets`, `famous_copy_wallets`, `notorious_wallets`, `smart_money_wallets`, `famous_behavior_groups`, `machine_wallets`, `sybil_cluster_wallets`, `cheat_crew_wallets`，均 `Option<IndexSet<String>>` / `famous_behavior_groups: Option<IndexMap<String,String>>`）+ 各 `*_load_promise: Option<Value>` 占位（Rust 同步加载器不需要 promise 语义，可留占位/None 不参与计算）+ `gmgn_entry_overrides: Option<IndexMap<String,Value>>`（T4h 其它 override 同表）。

- **T4d 新增/确认**：`famous_behavior_groups` 键为 lowercase；`smart_bot_wallets`/`sniper_wallets` 不 lowercase（保持 DB 原样）；其余名单均 lowercase（见 §3.3）。
- **实例隔离**：T4d 全部 per-token 计数/Map 均在 `TokenState`（实例 `_states` 内），不共享；仅名单/`freshProfiles`/`gmgnEntryOverrides` 跨实例共享（与 JS 模块级一致）。JS 单测通过 `delete require.cache` 重载模块或 `set*ForTest(null)` 复位；Rust 用 `SharedFaState::reset_for_test()`（新 fixture 默认一个新 SharedFaState；同一 fixture 多实例共用同一 `Arc<Mutex<SharedFaState>>`）。
- **reset 语义**：`reset_for_test()` 清空全部名单为 null、`fresh_profiles_injected=false`、`fresh_wallet_winrates` 清空、override 清空；**不得**清实例 `_states` 中已累积的 per-token 字段（JS 模块重载连实例状态都丢，但测试通常新建实例；Rust 测试约定每 fixture 新实例+新 SharedFaState，resetShared 只清共享面，同 T4a harness）。

### 3.3 数据文件加载器逐项规格（零 DB 零网络解析；路径可注入）

> JS 路径一律 `path.resolve(__dirname, '..','..','config','rosters', <file>)`。Rust **不得**在 crate 内硬编码仓库根；提供 `RosterLoader`/`roster_dir: PathBuf` 注入（测试传真实 `config/rosters` 或临时目录；文件缺失/损坏用临时目录或 `fsStub` 模拟）。以下「缺失」= ENOENT；「损坏」= JSON.parse 抛错。

| # | 槽位 / loader | 文件或 DB | 形状与解析 | 缺失 | 损坏 / schema 错 | 归一 | 空态/幂等细则 |
|---|---|---|---|---|---|---|---|
| 1 | `smartBotWallets` `loadSmartBotWallets(supabase, category='smart_bot')` | DB `wallets` 表 `.eq('chain','bsc').eq('category',category)` 选 `id,address`：`gt('id',lastId).order('id',asc).limit(1000)`；每页最多 4 次尝试（失败 warn，sleep `2000*attempt` ms 仅 1..3 后重试） | 行序累积 `address` 入 Set（**不 lowercase、不过滤空**） | —（DB 错 throw；无 supabase 首行 throw） | 4 次失败 throw（不落缓存，下次可重试） | 无 | `if (_smartBotWallets) return`（空 Set truthy 幂等）；在途 promise 去重；成功后 `_smartBotLoadPromise=null`；失败也清 promise |
| 2 | `sniperWallets` `loadSniperWallets(supabase)` | DB `wallets` 表 `.eq('chain','bsc').gte('token_count',50)` 同上分页/重试 | 同上原样入 Set | — | throw | 无 | 同上 |
| 3 | `copyWallets` `loadCopyWalletRoster()` | `copy-wallet-roster.json`（`{version,wallets:[{address,…}],generatedAt}`） | `parsed` 须 object 且 `Array.isArray(parsed.wallets)`；元素 `w && typeof w.address==='string' && w.address` | **throw**（保持 null → 读点 fail-closed null） | throw | lowercase | 空 Set truthy 幂等；失败留 null 可重试 |
| 4 | `famousCopyWallets` `loadFamousCopyWallets()` | `famous-copy-wallets.json`（`{version,wallets:[string],behavior?,behaviorTaxonomy?,note?}`） | 须 object 且 wallets 数组；`typeof w==='string' && w` | **空 Set（不抛；fail-open）** | JSON 损坏/非数组 throw | lowercase | 幂等同上 |
| 5 | `famousBehaviorGroups` `loadFamousBehaviorGroups()` + `_parseFamousBehaviorSection(raw,{rosterPath,famousWallets,log,warn})` | 同 `famous-copy-wallets.json` 的 `behavior` 段 `{addr: groupId}` | `behavior` 为 null/undefined（旧名单）→ 空 Map；非 object 或 array → throw；每个 `[addr,g]`：`g` 必须 string 且 ∈ `{scalper,swing,holder,partial,unknown}`（**否则 throw**，含 `'Holder'`/拼错/空串/数字/null）；`unknown` 跳过；`a=String(addr).toLowerCase()`；若 `famousWallets && famousWallets.size>0 && !famousWallets.has(a)` → warn 跳过；否则 `m.set(a,g)`（Map 插入序=JSON 键序） | 文件 ENOENT → **空 Map（不抛）** | JSON 损坏 throw；`behavior` 非 object/array throw；非法分组 id throw | lowercase 键 | 幂等；`_parseFamousBehaviorSection` 纯函数可独立测；`behaviorTaxonomy` 不参与解析（仅日志/UI）；`loadFamousBehaviorGroups` 不主动触发 `loadFamousCopyWallets`（famousWallets 为调用时当前 `_famousCopyWallets`，null 时跳过名单外键过滤；引擎调用序 famous 先于 behavior） |
| 6 | `notoriousWallets` `loadNotoriousWallets()` | `notorious-wallets.json`（`{wallets:[string],…}`） | 须 array；`typeof w==='string' && w` | ENOENT → 空 Set | throw | lowercase | 同上 |
| 7 | `smartMoneyWallets` `loadSmartMoneyWallets()` | `smartmoney-accum.json`（`{sources:{smartmoney:{addr:…}, kol:{…}}, snapshots:…}`） | `src = parsed && typeof parsed==='object' && parsed.sources && typeof parsed.sources==='object' ? parsed.sources : null`；`sm = src && src.smartmoney && typeof src.smartmoney==='object' ? src.smartmoney : null`；`if (!src) throw`（无 sources 段）；`Object.keys(sm || {})` filter string/truthy/lowercase | ENOENT → 空 Set | 无 `sources` 段 throw；`sources` 存在但 `smartmoney` 缺失/非对象 → `sm=null` → **空 Set（不抛）** | lowercase | 只读 `sources.smartmoney`，**刻意不读 `sources.kol`**；`snapshots` 仅日志 |
| 8 | `machineWallets` `loadMachineWallets()` | `machine-wallets.json`（`{version,wallets:[string]}`） | 须 array；string 非空 | ENOENT → 空 Set | throw | lowercase | 幂等 |
| 9 | `gmgnProfiledWallets` `loadGmgnProfiledWallets()` | `gmgn-profiled-wallets.json`（`{wallets:[{address}],generatedAt}`） | 须 array；元素 `w && typeof w.address==='string' && w.address`（**对象数组，非字符串数组**） | ENOENT → 空 Set | throw | lowercase | 幂等 |
| 10a | `sybilClusterWallets` `loadSybilClusters()` 主 | `sybil-clusters.json`（`{version,wallets:[string],clusters:[…]}`） | 须 array；string 非空 | ENOENT → 空 Set **并提前 return（不读 manual）** | JSON 损坏/非数组 throw | lowercase | 主集赋给槽位后才读 manual；manual 出错时主集已落槽（下次调用幂等返回主集，不再重试 manual） |
| 10b | 同上 manual 合并 | `sybil-clusters-manual.json`（`{wallets:[string]}`） | 须 array；string 非空 → add lowercase | ENOENT 忽略（manualCount=0） | JSON 损坏/非数组 → throw | lowercase | 合并进同一 Set |
| 11 | `cheatCrewWallets` `loadCheatCrewWallets()` | `cheat-crew-wallets.json`（`{version,wallets:[string|{address,role}],note}`） | 须 array；`addrOf(w)`: string → w；object 且 `typeof w.address==='string'` → w.address；否则 **throw**（含 JSON 截断 80 字符的 message）；`map(lower)` 入 Set（空串亦入） | ENOENT → 空 Set | throw | lowercase | 幂等；仓库现版本 4、6 址全 `{address,role}` |
| 12 | fresh 画像注入 `setFreshWalletProfiles(winrates)`（DB loader 在 `src/core/fresh-wallet-profiles.js` 引擎层） | DB `gmgn_wallet_profiles`：`.select('address, winrate').order('address',asc).limit(1000)` + `gt('address',last)` keyset 页 | 引擎加载后 `Map(addr lowercase → Number(winrate)||0)`；FA 注入接口清空旧表、对每个 `[a,w]` `String(a).toLowerCase()`、`Number(w)||0`，**随后无条件 `_freshProfilesInjected=true`** | —（加载失败 throw 拒启，引擎层） | — | lowercase keys | 传 null/空也清空并置 injected=true（非「保持未注入」）；读 `_isFreshWallet(w)` 用 raw w 查 lowercase map（大写地址必判 fresh）；T4a 已实现 |

**仓库基线名单快照（sha256 / 规模；fixture 录制时固定）**：

| 文件 | sha256 | 规模/结构 |
|---|---|---|
| `config/rosters/copy-wallet-roster.json` | `e889943b5d43003e0359ef2e22fc6a1c4b400fce972210c60b1bc80454c1ef26` | version 1，wallets 351（对象 `{address}`） |
| `config/rosters/famous-copy-wallets.json` | `7efe094251f9ccd0220ffd8dd8339f17a808dfb9acc051a0daee83675b52ce2a` | version 18，wallets 51（字符串）；behavior 51 键（scalper 10 / swing 12 / holder 7 / partial 12 / unknown 10） |
| `config/rosters/notorious-wallets.json` | `dcac6a002327915820635fcedcb2f33d49bee7c9c3f9f7437941dda7c223554d` | wallets 5（字符串） |
| `config/rosters/smartmoney-accum.json` | `3460a35437938b98c7efaaf2feabe49936e4580f1d806322ba45be59608b590f` | sources.smartmoney 213 键（sources.kol 94 键不计）；snapshots 72 |
| `config/rosters/machine-wallets.json` | `27cfb37fab2af44141512b29d8516d1c61e192435a8579ef53ccbecbd9b65bb3` | version 3，wallets 1734（字符串） |
| `config/rosters/gmgn-profiled-wallets.json` | `74c927b5f1e67fa0ad19f1fd13278da9b2c1c5a929187c369063ec3afdc5e3f0` | wallets 5271（`{address}`） |
| `config/rosters/sybil-clusters.json` | `aacba728405e8289308c859b0c49800d932ad15e2e05e9e5a74a1ede8c0798b2` | version 1，wallets 819（字符串） |
| `config/rosters/sybil-clusters-manual.json` | `7738323e67882f7e441e1242d34d91b4ae7d19b71c1bd9bbf4d6ee821a363685` | version 1，wallets 6（字符串） |
| `config/rosters/cheat-crew-wallets.json` | `38d6d5b29b1cd1d6f8151405fe4fbff69bfbc030d9e85fa94fa7960aed9b06c3` | version 4，wallets 6（`{address,role}`） |

> 这些文件不在同一进程运行中重载（静态快照；修改须重启实验进程）；`set*ForTest` 可在测试运行中改模块级槽位（影响后续 build/write）。fixture 应以 `set*ForTest` 注入**受控小名单**做精确断言，并另设 `fa-t4d-rosters-001` 用真实文件 loader + 快照 sha 校验。`set*ForTest` 归一/空语义见 T4a spec §3.2 表（本 spec §1.4 #16 仅补 T4d 用例）。

### 3.4 隔离/复位与多实例

- 单 `FactorAggregator` 实例内：`_states` 每 token 一份；T4d 的 `_walletDump/_dumpBest/_smartPosPeak/_inflowEntities/_famous*` 等均挂在**各自的 TokenState**（不是实例级，也不是模块级）；prune 删 state 后连同这些字段一起丢（复流后从空起；`_devSelfBuyTokens`/`_smartPosPeak`/`_famousGrp*`/`_inflowEntities`/`_walletDump`/`_dumpBest` 等从 0/null 重建，见各测试锚 A12/D2）。
- 多 FA 实例同进程：名单/`freshProfiles`/`gmgnEntryOverrides` 共享（新增实例立即可见同名单独表）；per-token 状态互不串扰（即使同 token 同地址注册两实例，各自独立 state）。JS 模块级 loader promise 共享；Rust 同步 loader 只需共享结果槽位。
- `reset_for_test()` 后：名单 null、fresh 未注入、override null；**已有 TokenState 中的历史写点值不清**（JS 清模块变量时 state 里的已写入值也不会自动消失；测试通常新建实例；T4a harness `resetShared` 只清 shared）。
- fixture 约定：每个 fixture 新建进程/重载 JS 模块（harness `loadFreshFA`），Rust 每个 fixture 新建 `SharedFaState` + 新 `FactorAggregator`；同 fixture 内多实例通过 `newFa`/`useInstance` 共享同一 `SharedFaState`。

### 3.5 共享引用 / 别名语义（跨切片硬约束）

1. **`_inflowEntities` 镜像共享实体**（JS `ents.set(wallet, e)` 同对象引用）：同一实体被多个钱包 key 指向。任何成员的 `soldTok += tokenAmount` 必须对所有 key 可见；`_evalInflowEvent` 用 `new Set(values())` 去重。Rust 用 arena（`map wallet→entity_idx` + `Vec<InflowEntity>`）或 `Rc<RefCell<…>>` 建模；**不能用独立值拷贝**。state 快照编码时若逐 key 输出实体值会重复同一份数据（与 JS JSON.stringify 的展开一致）；`patchTokenState` 反序列化无法从重复值还原共享引用——fixture 的镜像场景必须用 ops 顺序驱动（`processTick`/`applyWalletTick` 或 `callNoteSmartInflow`），不得依赖 patch 共享实体；如需 seed 镜像状态，用 `callNoteSmartInflow` 两笔同块构建。见 §10.6 Q4。
2. **`_maxBuyBlockWallets` 别名**（T4e 写）：JS `state._maxBuyBlockWallets = _bbCur.wallets`（Set 引用），后续同一块新买家 `_bbCur.wallets.add(w)` 自动进入 `_maxBuyBlockWallets`。Rust T4e 必须用共享句柄/同一 `IndexSet` 引用；T4d 只读当前集合。`patchTokenState` seed `_maxBuyBlockWallets` 时用 `$jsSet`（字符串地址），可独立验收 `maxBlockBuyCircPct`。
3. **`_blockBuyAgg[bn].wallets` 与 `_blockBuyWalletsAll[bn]`**（T4e）：JS 指出 `_blockBuyAgg` 的 wallets 会被 `_pruneBundleEvents` 滑窗淘汰后重建，因此 `_blockBuyWalletsAll` 全史独立 Set；`_maxBuyBlockWallets` 保留旧 Set 引用不被 prune 删影响。T4e 实现时保持。
4. **`_famousGrp*`**：四个独立惰性字段在 `_noteFamousLifetimeBuy` 中同时创建（`_famousGrpBuyWallets/_famousGrpBuyBnb/_famousGrpLastBuyAt`）；`_famousGrpPosNet` 可在钱包段单独创建（§1.4 #13）。读点只认 `_famousGrpBuyWallets` 存在。
5. **`_smartPosPeak` 内 `cur` 更新**：非迟到路径原地累加 `p.cur`；迟到/压实路径 `_smartPosReplay` 新建 `c` 赋给 `p.cur`。快照需记录 `base`/`cur`/`evs`/`lastSeq` 全量。

---

## 4. `_applyWalletAggregation`（T4d 写点）与价格段写点精确顺序

### 4.1 `_applyWalletAggregation` 总序（JS 3676–4361；括号 = 属主；`★`=T4d）

入口：`walletAddr = tick.sender_address || tick.trader_address || null`；`vars = {isBuy, bnbAmount, tokenAmount, blockNumber}`（直推变量 ctx 另带 `eprDataPlane/eprRowSeq`；defer 带 `smartBotEligible/deferred:true/epr*`）。

| # | 行号 | 步骤 | 属主 |
|---|---|---|---|
| 1 | 3682–3684 | `if (vars.eprDataPlane === true) this._eprOnWalletRow(state, tick, vars)` | T4g |
| 2 | 3687 | `if (isBuy && bnbAmount > state._maxSingleBuyTickBnb) state._maxSingleBuyTickBnb = bnbAmount` | T4e |
| 3 | 3691–3693 | `if (walletAddr && bnbAmount > 0) _trackEntrySmallSellBundle(...)` | T4e |
| 4 | 3696–3699 | 首块买单累计 `_firstBlockBuyerBnb`（`isBuy && walletAddr && bnbAmount>0 && blockNumber!=null && Number(blockNumber)===state.firstBlockNumber`） | T4f |
| 5 | 3705–3712 | 单卖方块 `_sellBlockMap`（`!isBuy && bnbAmount>0 && blockNumber 非空`；`wallets.add(String(walletAddr).toLowerCase())`） | T4e |
| 6 | 3718–3724 | `if (isBuy && blockNumber !== null) { e = _bundleBlocks.get(blockNumber); if (!e) throw; wallets.add(walletAddr); total += bnbAmount; _bundleEvalBlock(...) }` | T4e |
| 7 | 3734–3737 | **★ dev 创建交易内自买**（见 §4.2.1） | **T4d** |
| 8 | 3743 | `state._totalTrades++` | T4a |
| 9 | 3744–3761 | **★ `_slowDevBuyRing` push + 摊销裁剪 128**（`isBuy && walletAddr`） | **T4d** |
| 10 | 3766–3772 | `_walletEvents` push + 600s 裁剪（`walletAddr && bnbAmount>0`） | T4f |
| 11 | 3777–3782 | `_bcRing` push（`_bcRingEnabled`） | T4f |
| 12 | 3786 | `if (isBuy) _trackEqualBundleBuy(state, {isBuy,bnbAmount,blockNumber,walletAddr})` | T4e |
| 13a | 3788–3793 | **`if (walletAddr)`** → **`if (tokenAmount > 0)`**：`_walletNetTokens` 更新 `_prev→_cur` | T4a |
| 13b | 3795 | `_roundTripNoteTick(state, walletAddr, isBuy, tokenAmount, blockNumber, tick)` | T4e |
| 13c | 3798–3815 | `!isBuy && _positions.size>0` 时 `_fbExitAt` 锁存（T4f） | T4f |
| 13d | 3820–3825 | `_allHoldTokens` / `_freshHoldTokens` 增量（`_isFreshWallet(walletAddr)`） | T4a |
| 13e | 3828–3833 | **★ smart 大持仓 `_noteSmartPosition`**（名单门+令牌量） | **T4d** |
| 13f | 3837–3848 | **★ `_famousGrpPosNet` 增量**（分组+名单门；`_c0!==_b0` 才写） | **T4d** |
| 13g | 3853–3862 | `holderCount` / `holderCountExDust` 跨界 ±1 | T4a |
| 13h | 3867–3870 | **★ `bigBuyersHeldDust`**（`_bigBuyerCohort.has(walletAddr)` 时尘门跨界 ±1） | **T4d** |
| 13i | 3879–3881 | **★ `_firstBigBuyer` latch**（`isBuy && !_firstBigBuyer && bnbAmount >= firstBigBuyerMinBnb`） | **T4d** |
| 13j | 3890–3894 | **★ `_walletRoutedBuyBnb`**（`isBuy && tick.trader_address && routers.has(lower(trader))`） | **T4d** |
| 14 | 3901–3930 | **`if (walletAddr)` K 组**：buy 时 `_buyerAddresses.add(addr); _buyerVolume.set(addr, prev+bnbAmount)`；**★ `_gmgnBuyerSeen`/`_gmgnBuyerProfiled`**（首见入 Set，若 `_gmgnProfiledWallets.has(addr)` → profiled++，raw）；**★ `_bigBuyerCohort` 入队**（若未入队且累计买 `>= bigBuyerCohortMinBnb` → add、count++、若 `walletNetTokens.get(addr)||0 > _holderDustTokens` → heldDust++）；sell 时 `_sellerAddresses.add(addr); _sellerVolume.set(addr, prev+bnbAmount)` | T4a + **T4d** |
| 15 | 3941–3957 | **★ `_walletDump` 增量 + `_dumpTouch`**（`walletAddr && bnbAmount>0`） | **T4d** |
| 16.1 | 3962–3966 | **★ smartBot 补跑**：`smartBotEligible===true && isBuy && walletAddr in _smartBotWallets` → `_smartBotBuyBnb += bnbAmount`（raw has） | **T4d** |
| 16.2 | 3972–3976 | **★ famous near_launch 补跑**：`smartBotEligible && isBuy && famous raw` → `_countFamousNearLaunchBuy(state, tick.price_bnb||0, bnbAmount)` | **T4d** |
| 16.3 | 3981–3985 | wash 方向补跑（`deferred===true && bnb>=0.02 && walletAddr`） | T4a |
| 16.4 | 3990–3996 | **★ famous flow + launch zone 补跑**：`smartBotEligible && famous raw` → `_noteFamousFlow(state,isBuy,bnbAmount,tick.timestamp)` + `_noteFamousLaunchZoneFlow(state, tick.price_bnb||0, isBuy, bnbAmount)` | **T4d** |
| 16.5 | 4000–4005 | **★ famous anyBuy 补跑**：`isBuy && famous raw` → `_famousAnyBuyLastAt = max`（不挂 smartBotEligible） | **T4d** |
| 16.6 | 4010–4014 | **★ smart flow 补跑**：`smartBotEligible && smart raw` → `_noteSmartFlow` | **T4d** |
| 16.7 | 4018–4027 | **★ famous lifetime + smart lifetime + earlyBuy**：`smartBotEligible && isBuy && walletAddr` → `_noteFamousLifetimeBuy`/`_noteSmartLifetimeBuy`；若 `tick.timestamp - createdAtMs <= 10000` → `_earlyBuyBnb += bnbAmount`；若 famous raw `.has(walletAddr)` → `_earlyFamousBuyBnb += bnbAmount` | **T4d** |
| 16.8 | 4031–4036 | **★ smart anyBuy 补跑**：`isBuy && smart raw` → `_smartAnyBuyLastAt = max`（不挂 smartBotEligible） | **T4d** |
| 16.9 | 4041–4049 | **★ 机器流环**：`_machineWallets && size>0 && machine raw has(walletAddr) && bnbAmount>0` → push `{ts:tick.timestamp, b: isBuy ? bnb : -bnb}`；裁剪 `ts < tick.timestamp-(machineFlowWinMs+machineFlowMarginMs)` | **T4d** |
| 16.10 | 4054–4059 | **★ smart inflow 补跑**：`smartBotEligible && vars.blockNumber!=null && (isBuy ? bnb>=inflowMinFirstBnb : bnb>0) && walletAddr && _isInflowWallet(walletAddr)` → `_noteSmartInflow(state, walletAddr, tick.price_bnb||0, bnbAmount, tick.token_amount||0, tick.timestamp, vars.blockNumber, isBuy)` | **T4d** |
| 17a | 4066–4074 | holderTrend 写点（defer 事件缓冲 vs 直接快照；`blockNumber !== null`） | T4c |
| 17b | 4081–4128 | `_activityEvents.push({ts,w,buy,bnb,bn:tick.block_number,li:tick.log_index})`；`_blkFlow`/`_blkFlowMax`；`_actBlockTs`；`_walletFirstSeenTs` min；**★ `_noteFollowCrowd(state, walletAddr, isBuy, tick.timestamp)`（4127）**；`_pruneActivityEvents(state, tick.timestamp)`（4128） | T4b + **T4d**（follow） |
| 18 | 4133–4360 | `_launchWindowAdvance`（T4e）；**`state._circTokens += isBuy ? tokenAmount : -tokenAmount`（4141，T4a）**；`_buyAmountsAll/_blockBuyAgg/_maxBlockBuyTokens/_maxBlockBuyBnb/_secondBlockBuyBnb/_blockBuyWalletsAll/_blockBuyBnbAll/_multiWalletBlockBuyers/_blockBuyWalletBnbAll/_trackSmallBundle5Block/_buyBlockTrack/_evenBuyBuckets`；launch 表；`_pruneBundleEvents(state, tick.timestamp)`（4360） | T4e/T4a |

> 说明：JS 源码中 13e/13f/13h/13i/13j 的确切嵌套为——13e/13f 在 `if (walletAddr) { if (tokenAmount > 0) { … } }` 内；13i/13j 在 `if (tokenAmount > 0)` 内 `if (isBuy)` 子块；14 K 组在 `if (walletAddr)` 内、位于 `if (tokenAmount > 0)` **之外**（tokenAmount<=0 的买也入 K 组/入队）。`_bigBuyerCohort` 入队时读的 `_walletNetTokens.get(addr)||0` 是该 tick 13a 更新后的值。

### 4.2 T4d 写点逐段精确语义

#### 4.2.1 dev 自买（3734–3737）
```js
if (isBuy && state.createTxHash && tick.tx_hash === state.createTxHash) {
  state._devSelfBuyTokens += tokenAmount;                 // tokenAmount 局部值（已 ||0；可为 0/负）
  if (walletAddr) state._devWallets.add(String(walletAddr).toLowerCase());
}
```
- 条件：`state.createTxHash` truthy（非空串）且 `tick.tx_hash` 严格相等（缺失 undefined≠null≠字符串）；**不要求** tokenAmount>0 / bnb>0 / walletAddr。
- `devHoldSupplyPct` 的集合 `_devWallets` 在 `registerToken` 时已并入 creator lowercase（T4a）；此处并入创建交易内买入钱包 lowercase。
- 顺序：在 `_totalTrades++`（3743）之前、`_walletNetTokens` 更新之前；与同 tick 的其它 T4d 写点无关。

#### 4.2.2 `_slowDevBuyRing`（3744–3761）
```js
state._totalTrades++;                                      // T4a 3743
if (isBuy && walletAddr) {
  state._slowDevBuyRing.push({ ts: tick.timestamp, blk: blockNumber,
    li: tick.log_index != null ? Number(tick.log_index) : null, w: walletAddr, bnb: bnbAmount });
  if (len > 128) { const cut = tick.timestamp - 2 * this._fp.slowDevAvgWinMs;
    let i = 0; while (i < len && ring[i].ts < cut) i++; if (i > 0) splice(0, i); }
}
```
- 仅 `isBuy && walletAddr`；卖行/无钱包买不入环；`li` 用 Number；`blk` 为局部 `blockNumber`（Number|null）；`w` raw；`bnb` 原值。裁剪仅在 `len > 128` 时触发；`i` 从头找到首个 `ts >= cut` 的位置；删 `[0,i)`（乱序晚到旧行可留在尾部，读点不依赖环单调）。T4e `_bundledAvgTradeFactors` 读点会按钱包去重保最早/窗过滤（T4e spec）。

#### 4.2.3 smart 持仓峰值（3828–3833）
```js
if (_smartMoneyWallets && _smartMoneyWallets.size > 0 && _smartMoneyWallets.has(walletAddr.toLowerCase())) {
  const _spSeq = blockNumber !== null
    ? blockNumber * 1e7 + (tick.log_index != null ? Number(tick.log_index) : 0)
    : (state._smartPosArrivalSeq = (state._smartPosArrivalSeq || 0) + 1);
  this._noteSmartPosition(state, walletAddr, isBuy, bnbAmount, tokenAmount, _spSeq);
}
```
- 位于 `tokenAmount > 0` 内；名单判定 lowercase（大写钱包也追踪）；`_spSeq`：有块号用 `block*1e7 + (li??0)`（**li 缺失=0**；不校验 NaN——若 li 为字符串数字则 Number；`blockNumber*1e7` 浮点），无块号用实例 state 的到达序递增（所有 smart 钱包共享计数器，乱序 defer 下按 apply 顺序）。
- `_noteSmartPosition(state, walletAddr, isBuy, bnbAmount, tokenAmount, seq)`（6776–6801）逐字：
  - `key = String(walletAddr).toLowerCase()`；若无记录建 `{base:{net:0,pk:0,pc:0,bt:0,bb:0}, cur:{同}, evs:[], lastSeq:-Infinity}`。
  - `p.evs.push({s: seq, d: isBuy ? tokenAmount : -tokenAmount, t: isBuy ? tokenAmount : 0, b: isBuy ? bnbAmount : 0})`。
  - `const late = seq < p.lastSeq; if (seq > p.lastSeq) p.lastSeq = seq;`
  - 若 `late || p.evs.length > 256`：若 `late` 则 `p.evs.sort((x,y)=>x.s-y.s)`（稳定）；`_smartPosReplay(p)`（`cur = step(base, evs[0..])`）；若 `len > 256`：`cut = len - 128`；`nb = clone(base)`；`step(nb, evs, 0, cut)`；`p.base = nb`；`p.evs = p.evs.slice(cut)`；return。
  - 否则 `_smartPosStep(p.cur, p.evs, len-1, len)`（仅推进最后一笔）。
- `_smartPosStep(c, evs, from, to)`（6804–6814）：
  ```
  for i in [from, to):
    c.net += e.d
    if (e.t > 0) { c.bt += e.t; c.bb += e.b }
    pos = c.net > 0 ? c.net : 0
    if (pos > c.pk) c.pk = pos
    pc = pos * (c.bt > 0 ? c.bb / c.bt : 0)
    if (pc > c.pc) c.pc = pc
  ```
- `_smartPosReplay(p)`：`c = clone(base)`；`step(c, evs, 0, len)`；`p.cur = c`。
- 读点 `smartBigPos*` 用 `p.cur`（见 §5 #49–#50）。

#### 4.2.4 `_famousGrpPosNet`（3837–3848）
```js
if (_famousBehaviorGroups !== null && _famousBehaviorGroups.size > 0
    && _famousCopyWallets && _famousCopyWallets.size > 0) {
  const _wlc = walletAddr.toLowerCase();
  const _g = _famousCopyWallets.has(_wlc) ? _famousBehaviorGroups.get(_wlc) : null;
  if (_g) {
    const _b0 = _prev > 0 ? _prev : 0, _c0 = _cur > 0 ? _cur : 0;
    if (_c0 !== _b0) {
      if (!state._famousGrpPosNet) state._famousGrpPosNet = {};
      state._famousGrpPosNet[_g] = (state._famousGrpPosNet[_g] || 0) + _c0 - _b0;
    }
  }
}
```
- `_prev/_cur` 为 13a 的净持仓前后值；仅正部变化才加；group 键首次出现的插入序（plain object，Rust IndexMap）；组未命中/空表零操作。**不**初始化 `_famousGrpBuyWallets`（§3.5 #4）。

#### 4.2.5 `bigBuyersHeldDust` 跨界（3867–3870）
```js
if (state._bigBuyerCohort.has(walletAddr)) {
  if (_prev <= _d && _cur > _d) state.bigBuyersHeldDust++;
  else if (_prev > _d && _cur <= _d) state.bigBuyersHeldDust--;
}
```
- `_d = state._holderDustTokens`（首可靠价冻结，0=未固化 → 退化 `_prev<=0&&_cur>0` 与 holderCount 同式）。
- 队列成员门 `_bigBuyerCohort.has(walletAddr)` 用 **raw** walletAddr（与 14 入队/`_walletNetTokens` 同 key）。

#### 4.2.6 `_firstBigBuyer`（3879–3881）
```js
if (!state._firstBigBuyer && bnbAmount >= this._fp.firstBigBuyerMinBnb) {
  state._firstBigBuyer = { wallet: walletAddr, tokens: tokenAmount };
}
```
- 在 13i `if (isBuy)` 内、`if (tokenAmount > 0)` 内、`if (walletAddr)` 内；`firstBigBuyerMinBnb` 缺省 0.3（`>=` 含恰线）；**write-once**（后续更大买不覆盖）；`tokens` = 该笔 tokenAmount（正）；卖行不 latch；无 tokenAmount>0 不 latch（实测 §8 P10）。

#### 4.2.7 `_walletRoutedBuyBnb`（3890–3894）
```js
if (tick.trader_address && AGGREGATOR_ROUTER_ADDRS.has(String(tick.trader_address).toLowerCase())) {
  state._walletRoutedBuyBnb.set(walletAddr, (state._walletRoutedBuyBnb.get(walletAddr) || 0) + bnbAmount);
}
```
- 在 `isBuy` 内、`tokenAmount > 0` 内、`walletAddr` 内；**`tokenAmount<=0` 的买不记 routed map**；key = `walletAddr`（若 sender null → 回退 trader=router 地址，即记到路由地址名下）；`bnbAmount` 可为 0（会创建 0 值条目，读点 `>0` 排除）；只在买腿；恒维护（无 `maintainTpaTracks` 旗标——构造器不消费）。注意：价格段 `totalRouterBuyBnb`（T4b）对无钱包/zero token 的买也累计，两 map 口径不同（`gmgnUserPct` 用本 map + 净持仓）。

#### 4.2.8 K 组 T4d 追加（3908–3925）
```js
if (isBuy) {
  // T4a: _buyerAddresses.add(addr); _buyerVolume.set(addr, prev + bnbAmount)
  if (!state._gmgnBuyerSeen.has(addr)) {
    state._gmgnBuyerSeen.add(addr);
    if (_gmgnProfiledWallets && _gmgnProfiledWallets.has(addr)) state._gmgnBuyerProfiled++;
  }
  if (!state._bigBuyerCohort.has(addr)
      && (state._buyerVolume.get(addr) || 0) >= this._fp.bigBuyerCohortMinBnb) {
    state._bigBuyerCohort.add(addr);
    state.bigBuyersCount++;
    if ((state._walletNetTokens.get(addr) || 0) > state._holderDustTokens) state.bigBuyersHeldDust++;
  }
} else {
  // T4a: _sellerAddresses.add(addr); _sellerVolume.set(addr, prev + bnbAmount)
}
```
- `addr = walletAddr` raw；`_gmgnBuyerSeen` key raw；`_gmgnProfiledWallets.has(addr)` raw 对 lowercase 名单（§2.6）；`addr` 在首见时入 Set；重复买不重复计。
- `_bigBuyerCohort` write-once（累计买单调不减）；入队时刻读 `_walletNetTokens`（13a 已更新本 tick）与 `_holderDustTokens`；`bigBuyersCount` 只增；`bigBuyersHeldDust` 入队点初评 + 13h 后续跨界更新（两处合计每跨界恰一次）。
- 此段位于 `if (walletAddr)` 内、`tokenAmount` 判断之外：`bnbAmount=0` 买入也会入 `_buyerAddresses/_buyerVolume`（0 累加）、`_gmgnBuyerSeen`；`bigBuyerCohortMinBnb` 缺省 0.19（`>=` 含线）。卖出只进 seller map。

#### 4.2.9 `_walletDump` / `_dumpTouch`（3941–3957 + 3451–3490）
```js
if (walletAddr && bnbAmount > 0) {
  const _seq = blockNumber !== null
    ? blockNumber * 1e7 + (tick.log_index != null ? Number(tick.log_index) : 0)
    : (state._dumpArrivalSeq = (state._dumpArrivalSeq || 0) + 1);
  let _r = state._walletDump.get(walletAddr);
  if (!_r) { _r = { mb: 0, ms: -Infinity, s1: null, s2: null }; state._walletDump.set(walletAddr, _r); }
  if (isBuy) {
    if (bnbAmount > _r.mb || (bnbAmount === _r.mb && _seq < _r.ms)) { _r.mb = bnbAmount; _r.ms = _seq; }
  } else {
    const _s = { seq: _seq, ts: tick.timestamp };
    if (!_r.s1 || _seq > _r.s1.seq) { _r.s2 = _r.s1; _r.s1 = _s; }
    else if (!_r.s2 || _seq > _r.s2.seq) { _r.s2 = _s; }
  }
  this._dumpTouch(state, walletAddr);
}
```
- 记录创建条件 `walletAddr && bnbAmount > 0`（买/卖皆可；卖 bnb=0 不入；tokenAmount 不参与）。
- `s1/s2` 维护不变式：s1=已见卖中 seq 最大，s2=次大（`>` 严格；等 seq 不替换）。
- `_dumpQualOf(r)`：`if (!r || !(r.mb>0) || !r.s1 || !r.s2) return null; if (!(r.s1.seq > r.ms && r.s2.seq > r.ms)) return null; return {mb:r.mb, lastSellTs:r.s1.ts};`
  - 注意：只要最近两笔卖都在锚之后即资格；**卖在前/大买更新锚后旧卖失效**；`lastSellTs` 是 s1（最近一笔卖）的 ts（非链上 seq 对应的时间序可乱序——按 seq 选 s1，ts 取该笔 tick.timestamp）。
- `_dumpBetter(q, wallet, best)`（static）：`!best || q.mb > best.mb || (q.mb === best.mb && wallet < best.wallet)`。
- `_dumpScan(state)`：遍历 `_walletDump` 插入序，对每个合格 q 按 `_dumpBetter` 取最大 → `{wallet, mb, lastSellTs}` 或 null。
- `_dumpTouch(state, addr)`：
  - `q = _dumpQualOf(_walletDump.get(addr))`；`best = state._dumpBest`。
  - 若 `best && best.wallet === addr`：`q` 真→原地更新 `best.mb=q.mb; best.lastSellTs=q.lastSellTs`（不换对象）；`q` 假→`state._dumpBest = _dumpScan(state)`（**唯一全量重扫触发点**）。
  - 否则：`if (q && _dumpBetter(q, addr, best)) state._dumpBest = {wallet:addr, mb:q.mb, lastSellTs:q.lastSellTs}`。
- 不变量：每次写入后 `_dumpBest` ≡ 全量重扫；与钱包段回推到达序无关（链序键定序；无块号回退到达序时按到达序决定，但仍与全量重扫一致）。重扫次数行为见 `_test_fa_factor_map_hot_path` B2（大买→卖2→更大买 5 轮→4 次重扫；三人严格更优顶替→0 次重扫）。

#### 4.2.10 defer 补跑子槽位逐条（§4.1 16.1–16.10）
- 16.1 `smartBot`：`smartBotEligible===true && isBuy && _smartBotWallets && walletAddr && _smartBotWallets.has(walletAddr)` → `_smartBotBuyBnb.set(walletAddr, prev + bnbAmount)`。原样大小写（§2.6）。
- 16.2 famous near：`smartBotEligible===true && isBuy && _famousCopyWallets && size>0 && walletAddr && _famousCopyWallets.has(walletAddr)` → `_countFamousNearLaunchBuy(state, tick.price_bnb||0, bnbAmount)`（raw 门）。内部 `curVs=(100*(priceBnb/launch-1)).toFixed(2)` 的 `curVs > 10 && curVs <= 40`；加 `_famousNearLaunchBuys++` 与 `_famousNearLaunchBuyBnb += bnbAmount||0`。launch 公式见 §4.4。
- 16.4 famous flow+zone：`smartBotEligible===true && famous raw` → `_noteFamousFlow(state, isBuy, bnbAmount, tick.timestamp)` + `_noteFamousLaunchZoneFlow(state, tick.price_bnb||0, isBuy, bnbAmount)`（后者含 buy/sell；内部 `priceBnb>0 && bnbAmount>0`，`(10,60]`）。
- 16.5 `_famousAnyBuyLastAt`：`isBuy && famous raw` → `if (_famousAnyBuyLastAt===null || ts > _famousAnyBuyLastAt) = ts`（**不挂 smartBotEligible**；尘/不可靠行也推进；但 raw 门）。
- 16.6 smart flow：`smartBotEligible && smart raw` → `_noteSmartFlow(state, isBuy, bnbAmount, ts)`。行为：
  - buy：若 `_famousSellPendAt` 无关（smart 无 pend）；`_smartAnyBuyLastAt = max(ts)`；若 `bnbAmount >= smartBigBuyBnb(0.02)` → `_smartBigBuyLastAt = max(ts)`；否则 return。
  - sell：若 `!(bnbAmount>0)` return（**无 pend 设定**）；push `{ts,bnb}` 到 `_smartSellEvents`；若 len>64 → `cutoff=ts-5*smartSellWinMs`；从头部删 `ts<cutoff`。
- 16.7 lifetime/early：`smartBotEligible===true && isBuy && walletAddr`：
  - `_noteFamousLifetimeBuy(state, walletAddr, bnbAmount, ts)`：见 §4.4；内部 lowercase；`_famousLifetimeBuyBnb += bnbAmount`；`_famousLifetimeBuyWallets.add(w)`；`_famousBuyWalletsExNotorious` 当 `_notoriousWallets===null || !has(w)` 时 add（写时 notorious 快照！）；behavior 组更新（`g` 存在才；初建三对象；`buyWallets[g]` Set add；`buyBnb[g]+=bnbAmount`；`_famousGrpLastBuyAt[g]` 当 `ts!=null` 且（缺键或 ts>当前）→ ts）。
  - `_noteSmartLifetimeBuy(state, walletAddr, bnbAmount)`：内部 lowercase；`_smartLifetimeBuyWallets.add(w)`。
  - early：`if (tick.timestamp - state.createdAtMs <= 10000) { _earlyBuyBnb += bnbAmount; if (_famousCopyWallets && _famousCopyWallets.has(walletAddr)) _earlyFamousBuyBnb += bnbAmount; }`（**famous 判定 raw**；无 wallet 不调用；`bnbAmount` 为 0 也会加 0）。
  - 注意 `_noteFamousLifetimeBuy` 自身还有 `if (!(bnbAmount > 0)) return;` 与 `if (!_famousCopyWallets || !size) return;` 门——所以 famous 名单未加载时 lifetime 不动（即使 early 分母仍在累加）；`_noteSmartLifetimeBuy` 同理。
- 16.8 `_smartAnyBuyLastAt`：`isBuy && smart raw` → max（不挂 smartBotEligible；尘也推进）。
- 16.9 machine ring：`_machineWallets && size>0 && walletAddr && _machineWallets.has(walletAddr) && bnbAmount>0` → push `{ts: tick.timestamp, b: isBuy ? bnbAmount : -bnbAmount}`；`cutoff = tick.timestamp - (machineFlowWinMs + machineFlowMarginMs)`；从头部删 `ts < cutoff`（摊销：仅从头部连续删）。
- 16.10 smart inflow：见 §4.4。

#### 4.2.11 `_noteFollowCrowd`（4127；6617–6640）
```js
if (!isBuy || !walletAddr || !_famousCopyWallets || _famousCopyWallets.size === 0) return;
const w = walletAddr.toLowerCase();
const anchors = state._famousFollowAnchors;
if (_famousCopyWallets.has(w)) {
  if (anchors.length >= 16) { const a = anchors.shift(); if (a.set.size > state._famousFollowMaxWallets) state._famousFollowMaxWallets = a.set.size; }
  const set = new Set();
  for (const e of state._activityEvents) {
    if (!e.buy || !e.w) continue;
    if (_famousCopyWallets.has(e.w.toLowerCase())) continue;
    if (e.ts >= ts && e.ts - ts <= 2000) set.add(e.w.toLowerCase());
  }
  anchors.push({ ts, set });
} else {
  for (const a of anchors) if (ts >= a.ts && ts - a.ts <= 2000) a.set.add(w);
}
```
- 调用点在 `_activityEvents.push(本行)` 之后、`_pruneActivityEvents` 之前；`_activityEvents` 行含 `{ts,w,buy,bnb,bn,li}`（T4b 写）。
- 卖行不参与（入口 `!isBuy` return）；famous 自身在他人窗内不计（`_famousCopyWallets.has(e.w.toLowerCase())` skip）；famous 自身建锚时扫环只收 `e.ts >= ts && e.ts - ts <= 2000`（**排除 famous ts 之前的历史行**；同 ts 与之后 2s 内计入，含同 ts 先到达行）。
- 非 famous 迟到/后续买：`ts >= a.ts && ts - a.ts <= 2000`（早于锚 ts 的晚到行**不计**）；仅买行；follower 去重（Set lowercase）。
- 锚数量 16；逐出时把其 set 大小并入 `_famousFollowMaxWallets`；读点还扫描活跃锚取 max（不修改 state）。

### 4.3 `processTick` 价格段 T4d 写点精确顺序

| 顺序 | 行号 | 条件 | 动作 |
|---|---|---|---|
| A | 2575–2594 | 全量区（无 priceReliable/outlier/chainLate 门；`isBuy && _famousCopyWallets size>0 && walletAddr && _famousCopyWallets.has(walletAddr)` raw） | `_famousAnyBuyLastAt = max(ts)`；smart 同构 `_smartAnyBuyLastAt = max(ts)`（`_smartMoneyWallets` raw 门） |
| B | 2680–2693 | 在 chainLate 计算（2660–2678）之后、outlier 判定（2695）之前；`!deferWallet && blockNumber !== null && (isBuy ? bnbAmount >= inflowMinFirstBnb : bnbAmount > 0) && walletAddr && _isInflowWallet(walletAddr)` | `_noteSmartInflow(state, walletAddr, priceBnb, bnbAmount, tokenAmount, ts, blockNumber, isBuy)`（raw 名单门；`priceBnb` 局部值） |
| C | 2904–2912 | 在 `if (priceReliable)` 块内、`_minRelPriceBnb`（2833）与 `_relPriceTrend.push`（2861）之后；`!deferWallet && isBuy && _smartBotWallets && walletAddr && _smartBotWallets.has(walletAddr)` | `_smartBotBuyBnb.set(walletAddr, prev + bnbAmount)`（raw 大小写） |
| D | 2914–2925 | 同块内；`!deferWallet && isBuy && _famousCopyWallets size>0 && walletAddr && _famousCopyWallets.has(walletAddr)` raw | `_countFamousNearLaunchBuy(state, priceBnb, bnbAmount)` |
| E | 2927–2938 | 同块内；`!deferWallet && _famousCopyWallets size>0 && walletAddr && _famousCopyWallets.has(walletAddr)` raw | `_noteFamousFlow(state, isBuy, bnbAmount, ts)`；`_noteFamousLaunchZoneFlow(state, priceBnb, isBuy, bnbAmount)` |
| F | 2940–2948 | 同块内；`!deferWallet && _smartMoneyWallets size>0 && walletAddr && _smartMoneyWallets.has(walletAddr)` raw | `_noteSmartFlow(state, isBuy, bnbAmount, ts)` |
| G | 2950–2965 | 同块内；`!deferWallet && isBuy && walletAddr` | `_noteFamousLifetimeBuy(state, walletAddr, bnbAmount, ts)`；`_noteSmartLifetimeBuy(state, walletAddr, bnbAmount)`；early：`if (ts - state.createdAtMs <= 10000)` → `_earlyBuyBnb += bnbAmount` +（raw famous）`_earlyFamousBuyBnb += bnbAmount` |

- 直推顺序：A →（outlier 判定）→ wallet 聚合（§4.1，B 的 !deferWallet 条件在直推为真，执行 B）→ ... → priceReliable 块 → C→D→E→F→G。
- defer 顺序：A（真）→ B 跳过（!deferWallet 假）→ wallet 聚合延后 → priceReliable 块内 C–G 全部 `!deferWallet` 假而跳过；随后 `applyWalletTick` 跑 wallet 段 V1–V10（16.x 补跑）。
- 注：direct 的 `_famousAnyBuyLastAt/_smartAnyBuyLastAt` 在 A 与 wallet 段 16.5/16.8 都会写（Math.max 幂等）；`_famousFollowCrowd` 只在 wallet 段 17b 写一次。

### 4.4 `_note*` 逐分支（含边界与异常）

#### `_noteFamousFlow(state, isBuy, bnbAmount, ts)`（6706–6740）
- buy：
  - `if (state._famousSellPendAt !== null && ts >= state._famousSellPendAt) state._famousSellPendAt = null;`（**早于大买金额判断**，任意金额/任意 bnb 的 famous 买都可续命；`ts === pend` 清；`ts < pend` 不清）
  - `if (state._famousAnyBuyLastAt === null || ts > state._famousAnyBuyLastAt) state._famousAnyBuyLastAt = ts;`
  - `if (!(bnbAmount >= this._fp.famousBigBuyBnb)) return;`（缺省 0.09，含恰线）
  - `if (state._famousBigBuyLastAt === null || ts > state._famousBigBuyLastAt) state._famousBigBuyLastAt = ts;`
- sell：
  - `if (state._famousSellPendAt === null || ts > state._famousSellPendAt) state._famousSellPendAt = ts;`（**早于 bnb>0 判断**；单调 max 防回拨）
  - `if (!(bnbAmount > 0)) return;`
  - push `{ts, bnb: bnbAmount}` 到 `_famousSellEvents`；`if (len > 64) { cutoff = ts - 5*famousSellWinMs; i=0; while (i<len && evs[i].ts < cutoff) i++; if (i>0) splice(0,i); }`
- `_famousSellWindowBnb(state, now)`：`cutoff = now - famousSellWinMs; s=0; for e of _famousSellEvents if (e.ts > cutoff) s += e.bnb; return s;`（严格 >；空/窗外=0）。
- 注：通过 `processTick` 正常路径到达此函数的行必经 priceReliable/`smartBotEligible`（bnb>=minPriceUpdateBnb=0.002），所以 bnb=0 直接调用才可能只设 pend 不 push（quirk，§8 P5 用 defer apply 触发 buy/sell 顺序差异）。

#### `_countFamousNearLaunchBuy(state, priceBnb, bnbAmount=0)`（6546–6568）
```
if (!(priceBnb > 0)) return;
launch = floorLaunchPriceBnb(_perTokenLaunch(state), state._minRelPriceBnb || state._firstBuyPriceBnb) ?? state._relFirstPriceBnb;
if (!(launch > 0)) return;
curVs = parseFloat((100 * (priceBnb / launch - 1)).toFixed(2));
if (curVs > 10 && curVs <= 40) {
  state._famousNearLaunchBuys++;
  state._famousNearLaunchBuyBnb = (state._famousNearLaunchBuyBnb || 0) + (bnbAmount || 0);
}
```
- 只 buy（调用点均 isBuy）；只可靠价路径（direct priceReliable / defer smartBotEligible）；锚含滚动最低 `_minRelPriceBnb`（价格段先于本写点更新，见 2833→2904）；`_perTokenLaunch` 见 T4a（`ignoreLaunchPriceBnb`/launchPriceBnb/platform 常量；未知平台无常量 → floor=null → 回退 `_relFirstPriceBnb`；若 `_relFirstPriceBnb<=0` 不计数）。
- 区间 `(10,40]` 闭右：实测 10→0，10.01→1，40→计入，40.01→不计（§8 P3）。

#### `_noteFamousLaunchZoneFlow(state, priceBnb, isBuy, bnbAmount=0)`（6965–6979）
```
if (!(priceBnb > 0) || !(bnbAmount > 0)) return;
launch = floorLaunchPriceBnb(_perTokenLaunch(state), state._minRelPriceBnb || state._firstBuyPriceBnb) ?? state._relFirstPriceBnb;
if (!(launch > 0)) return;
curVs = parseFloat((100 * (priceBnb / launch - 1)).toFixed(2));
if (!(curVs > 10 && curVs <= 60)) return;
if (isBuy) state._famousLaunchZoneBuyBnb = (state._famousLaunchZoneBuyBnb || 0) + bnbAmount;
else state._famousLaunchZoneSellBnb = (state._famousLaunchZoneSellBnb || 0) + bnbAmount;
```
- 买/卖都计入；`bnbAmount>0` 强于 near 计数（near 不要求 bnb>0，调用点已在 priceReliable 但 bnbAmount 可 0 时仍加 0；zone 直接 return）；区间 `(10,60]`（实测 10→0，10.01–60 计入，60.01→0）。

#### `_noteSmartInflow(state, wallet, priceBnb, bnbAmount, tokenAmount, ts, blockNumber, isBuy)`（6889–6915）
```
if (!(priceBnb > 0) || blockNumber === null) return;
const ents = state._inflowEntities;
if (isBuy) {
  if (ents.has(wallet)) { ents.get(wallet).boughtTok += tokenAmount; return; }
  for (const e of new Set(ents.values())) {
    if (e.blk === blockNumber
        && Math.abs(e.amt - bnbAmount) / Math.max(e.amt, bnbAmount) < this._fp.inflowMirrorAmtTol) {
      e.amt += bnbAmount; e.firstTok += tokenAmount; e.boughtTok += tokenAmount;
      ents.set(wallet, e);
      this._evalInflowEvent(state);
      return;
    }
  }
  const e = { ts, blk: blockNumber, price: priceBnb, amt: bnbAmount, firstTok: tokenAmount, boughtTok: tokenAmount, soldTok: 0 };
  ents.set(wallet, e);
  this._evalInflowEvent(state);
} else {
  const e = ents.get(wallet);
  if (e) e.soldTok += tokenAmount;
}
```
- 入口守卫：`priceBnb>0` 且 `blockNumber !== null`（注意 `undefined === null` false；typed Rust 按 None 视为 null 跳过，与调用点 `vars.blockNumber != null`/`blockNumber !== null` 一致）；**sell 也需 priceBnb>0 才扣 soldTok**（否则直接 return，soldTok 不减——quirk）；sell 不调用 `_evalInflowEvent`（仅写 soldTok；后续 buy 触发重评）。
- 已建实体钱包再买：只 `boughtTok += tokenAmount`（不更新 amt/firstTok，不重评）。
- 镜像匹配：遍历 `new Set(ents.values())`（实体首次创建序，去重共享引用）；条件 `e.blk === blockNumber` 严格相等（i64）且 `abs(e.amt - bnbAmount)/max(e.amt,bnbAmount) < inflowMirrorAmtTol`（缺省 0.01，严格 <；两者 0 时 0/0=NaN → false）；命中后 `amt/firstTok/boughtTok` 全部累加（`firstTok` 也加→后续 presence 分母含镜像额）；`ents.set(wallet, e)` 新钱包 key 指向同一实体；立即 eval；return。
- 未命中：新建实体（ts=本次 tick.timestamp，blk=blockNumber，price=priceBnb，amt=bnbAmount，firstTok=boughtTok=tokenAmount，soldTok=0），ents.set(wallet,e)，eval。
- `_evalInflowEvent(state)`（6927–6947）：
  ```
  if (state._inflowEventAt !== null) return;
  ents = [...new Set(state._inflowEntities.values())].sort((a,b)=>a.ts-b.ts);   // 稳定排序
  for (let j=2; j<ents.length; j++) {
    e = ents[j];
    prior = ents.slice(0,j).filter(x => e.ts - x.ts <= this._fp.inflowWindowMs);
    if (prior.length < 2) continue;
    chain = [...prior, e];
    strict = chain.every((x,i) => i===0 || x.price >= chain[i-1].price * (1 - inflowPriceTol));
    if (!strict) continue;
    if (inflowPresenceMinRatio > 0) {
      present = prior.every(x => (x.boughtTok - x.soldTok) >= x.firstTok * inflowPresenceMinRatio);
      if (!present) continue;
    }
    amt = chain.reduce((s,x)=>s+x.amt, 0);
    if (amt > inflowMaxChainBnb) continue;
    state._inflowEventAt = e.ts;
    return;
  }
  ```
  - `j` 从 2 起（需 ≥3 实体）；prior 为前 j 个中 `e.ts - x.ts <= inflowWindowMs`（闭；无下界，因 sort 后 x.ts<=e.ts）；`prior.length<2` 跳过（等于仅取紧邻 2 个或更多前序；注意 prior 可含同 ts）；`strict` 逐对相邻 `x.price >= prev.price*(1-inflowPriceTol)`（缺省 tol 0.02）；presence 缺省 0 → 整臂跳过；`amt` 为 chain 全部实体 amt 之和（含 prior 与 e）；`>` maxChain（缺省 5，恰 5 通过）；命中 write-once（`_inflowEventAt` 首次 set 后未来 eval 直接 return）；事件时刻 = 链尾实体 e.ts（非当前 tick ts）。
- `_isInflowWallet(walletAddr)`：`if (_famousCopyWallets && size>0 && has(walletAddr)) return true; if (_smartMoneyWallets && size>0 && has(walletAddr)) return true; return false;`（raw，大小写敏感）。

#### `_famousLifetimeBuy` / `_smartLifetimeBuy`
- 见 §4.2.10 16.7；`_famousLifetimeBuyBnb` 为 raw f64 累加（不经舍入，§8 0.30000000000000004）；`famousBuySharePct` 读取时 `toFixed(2)`。
- exNotorious 读 `_notoriousWallets` 当前值（**写时快照**）；roster 变更后旧 set 不重算。
- `_famousGrpLastBuyAt` 用 `ts != null` 守卫（旧 3 参调用不带 ts 不写 last；之后带 ts 可写）；`famous*SinceBuySec` 之后可算出。

### 4.5 两阶段/双段恰计一次矩阵

| 写点 | 执行位置（直推） | 执行位置（defer） | 防双计机制 | 备注 |
|---|---|---|---|---|
| dev 自买 / slowDev / smartPos / famousGrpPosNet / bigBuyersHeldDust / firstBigBuyer / walletRouted / K组 gmgn+cohort / dump / follow / machine ring | wallet 段 1 次（直推 2719 调用） | `applyWalletTick` wallet 段 1 次 | 仅 wallet 段一个汇合点 | `_famousAnyBuyLastAt/_smartAnyBuyLastAt` 额外在 price段写（幂等 max） |
| `_noteSmartInflow` | price 段 B（`!deferWallet`真）1 次；wallet 段 16.10 因 `smartBotEligible` undefined 跳过 | price 段跳过；wallet 段 16.10（需 `smartBotEligible`）1 次 | `smartBotEligible` 仅 defer 置位 + `!deferWallet` 门 | defer 缺 `price_accepted:true` → 整段漏写（与 price段跳过叠加） |
| smartBot / famous near / famous flow+zone / smart flow / lifetime / earlyBuy | price 段 C–G（`priceReliable` 块内）1 次；wallet 段 16.x 因 `smartBotEligible` undefined 跳过 | price 段 C–G `!deferWallet` 跳过；wallet 段 16.x（需 smartBotEligible）1 次 | 同上 | `earlyBuy` 的 direct 位置在 priceReliable；defer 位置在 wallet段 smartBotEligible（等价条件：priceAccepted && bnb>=min） |
| `_famousAnyBuyLastAt` / `_smartAnyBuyLastAt`（raw 门） | price 段 A + wallet段 16.5/16.8 各一次（Math.max 幂等；尘行两处均写） | price 段 A（若 sender 缺失用 trader）+ wallet段 16.5/16.8（真 sender）各一次 | Math.max 幂等 | 只有 raw 名单门（大小写敏感） |

### 4.6 乱序收敛性逐键判定（defer/applyWalletTick 任意到达序；同事件集）

> 记法：✅=收敛（同值；浮点加序可能 uLP 尾差按比较容差）；⚠=仅浮点累加序尾差；❌=结构上到达序相关（按 JS 语义，fixture 必须按每条路径 JS 实测录，不可断言跨路径相等）。

| 键组 | 判定 | 机制 |
|---|---|---|
| `top1/2HolderCircPct/SupplyPct`、`top3/5HolderShare`、`bigHolder*`、`counterparty*`、`gmgnUserPct`、`gmgnProfiledBuyerPct`、`maxCopyWalletHolderCircPct`、`famousCopyWalletCirc/SupplyPct`、`famousHoldSharePct`、`famousBuySharePct`、`notoriousWallet*`、`cheatCrew*`、`sybilClusterHolderCircPct`、`buyVolumeBnbExSybil`、`devSelfBuySupplyPct`、`devHoldSupplyPct` | ✅（⚠ 求和序） | 只依赖 `_walletNetTokens`/`_buyerVolume`/集合/加法；`_walletNetTokens` 每钱包序列加减交换律；扫描序固定为 `_walletNetTokens` 插入序（乱序到达若钱包首次出现序不同 → 浮点加序尾差） |
| `maxBlockBuyCircPct`、`maxBlockBuyWallets`、`postSweepMedBlockBuyBnb` | ✅（⚠ 求和序） | 依赖 T4e 表（Set/金额累加交换律）；sweep 全序 tie-break 序无关 |
| `bigBuyersCount`、`bigBuyersHeldDust` | ✅（给定 `_holderDustTokens` 恒定时） | 计数=终态集合/净持仓终值（入队初评+跨界±1 归纳等价）；若 `_holderDustTokens` 在序列中途才固化（首可靠价后才写），乱序/跨路径可不同（fixture 应固定首价再测） |
| `firstBigBuyerHoldPct` | ❌ | `_firstBigBuyer` latch 首到胜（write-once）；乱序可锁不同钱包 → hold 分母/分子变 |
| `dumpingBuyerMaxBuyBnb`、`dumpingBuyerLastSellSec` | ✅ | 链序键 `(block×1e7+li)` 定序记录 + `_dumpBest` 全序（tie 地址升序）；无块号时回退到达序（此时按到达序，不同序可不同，但仍≡全量重扫） |
| `famousSellPendingSec` | ❌ | buy 清 pend 与 sell 设 pend 的到达序影响（buy@3000 后 sell@2000 vs 先 sell 后 buy）；同一链上序下与乱序 apply 可不同（§8 P5） |
| `sinceLastFamousAnyBuySec` / `sinceLastFamousBigBuySec` / `sinceLastSmartAnyBuySec` / `sinceLastSmartBigBuySec` / `recent*SellBnb` | ✅（窗口值） | max 锁存/ts 过滤；`_famousSellEvents` 裁剪在乱序旧行下保留集可能不同但窗口过滤按 ts；若数组被不同裁剪 → 窗外事件不影响读；窗内集合应同（极端裁剪差异见 §5/§8） |
| `famousLifetimeBuy*`、`famousParticipantWallets`、`smartLifetimeBuyN`、`famous*BuyBnb/BuyN`、组 `HoldSharePct` | ✅ | 集合/加法/正净持仓增量交换律；写入层 gating（raw/lowercase）到达序无关（只要每行都按同 gating 判） |
| 组 `SinceBuySec` | ✅ | lastBuyAt max 单调 |
| `famousFollowSlotMaxWallets` | ❌（>16 锚 + 晚到窗内跟单） | 锚逐出按到达序；早期测试 E 的简单乱序仍 3；对抗序 chain 5 vs adv 0（§8 P6） |
| `famousEarlyBuySharePct` | ⚠（边界） | 写点 early 用 `tick.timestamp - createdAtMs <= 10000` 与 raw famous 门，到达序无关；但 direct/defer 的 bnb live 价格可靠性等价；无锚问题 |
| `famousNearLaunch*` / `famousLaunchZone*`（T4d 写；T4f 读） | ⚠/❌（边界） | 锚 `_minRelPriceBnb` 取调用时值：defer wallet 段在全部价格行之后 apply → 锚=全局最低；direct 逐笔时锚=当时滚动最低 → 边界（10/40/60）可不同；非边界同值 |
| `smartBigPosRemainPct`、`smartBigPosWallets` | ✅ | 链上序键重放（按 seq 稳定排序）+ 压实；`_test_smart_unwound D1` 60 随机序列对拍；**无块号回退共享到达序**时按 apply 序（不同序可不同）；迟到超过尾部 128 笔近似（文档承认） |
| `machineNetBuy180` | ✅ | 符号流环按 ts 过滤求和；乱序旧行留在尾部不影响窗内（`>= cutoff`）；浮点加序 ⚠ |
| `smartInflowReady` | ⚠/❌ | 首事件锁存 `_inflowEventAt`=链尾实体 ts；实体首见 ts/price/amt 与镜像归属到达序相关（§8 P7）；排序稳定、同 ts 插入序；卖不重评；可因到达序不同而 ready 时刻/是否触发不同 |
| `gmgnEntry*` | N/A | 注入投影，与 tick 顺序无关 |
| `smartInflowReady` 以外 `_smartPosPeak` 直读 | ✅（有块号）/❌（无块号） | 见上 |

### 4.7 `_sweepBlockStats` 与 `maxBlockBuyCircPct` 精确算法

- **`_sweepBlockStats(walletsByBlk, bnbByBlk)`（533–563）**：
  ```js
  let maxWallets = 0, sweepBlk = null, sweepBnb = -1, postBlkN = 0;
  if (walletsByBlk && walletsByBlk.size) {
    for (const [bn, ws] of walletsByBlk) {
      const n = ws ? ws.size : 0;
      if (n > maxWallets) { maxWallets = n; sweepBlk = bn; sweepBnb = -1; }
      else if (n === maxWallets && n > 0 && sweepBlk !== null && bn !== sweepBlk) {
        const b = (bnbByBlk && bnbByBlk.get(bn)) || 0;
        if (sweepBnb < 0) sweepBnb = (bnbByBlk && bnbByBlk.get(sweepBlk)) || 0;
        if (b > sweepBnb || (b === sweepBnb && bn < sweepBlk)) { sweepBlk = bn; sweepBnb = b; }
      }
    }
  }
  let medPostBuyBnb = null;
  if (sweepBlk !== null && bnbByBlk && bnbByBlk.size) {
    const post = [];
    for (const [bn, b] of bnbByBlk) if (bn > sweepBlk && b > 0) post.push(b);
    postBlkN = post.length;
    if (post.length) {
      post.sort((a,b)=>a-b);
      medPostBuyBnb = parseFloat(post[Math.floor(post.length / 2)].toFixed(4));
    }
  }
  return { maxWallets, sweepBlk, postBlkN, medPostBuyBnb };
  ```
  - 键取值：`maxBlockBuyWallets = sweep.maxWallets`；`postSweepMedBlockBuyBnb = sweep.medPostBuyBnb`（null 缺证据）。
  - 退化：所有集合 size=0 → sweepBlk=null/maxWallets=0/med=null；`walletsByBlk` 空/null → 同上；`bnbByBlk` 缺块值按 0；post 中 `b>0` 严格（0/负不计入中位样本）；`floor(n/2)` 中位（偶数取上中位，如 2 值取索引 1）。
- **`maxBlockBuyCircPct`**：`maxBlkHold = Σ_{w ∈ state._maxBuyBlockWallets, v=walletNetTokens.get(w), v>0} v`（按 Set 插入序遍历）；`circPct = maxBlkHold>0 && circDen>0 ? maxBlkHold/circDen*100 : 0`；输出 `Math.round(circPct*10)/10`。`_maxBuyBlockWallets` 为 null → maxBlkHold=0 → 0。**T4e 写入别名约束见 §3.5**；完整路径 `_bundleClusterFactors` 内同一公式（8320–8326）；`neededKeys`/subset 内联同式（10089–10098/9595–9605）。
- **`_circDen`**（T4d 读依赖，10058–10072）：`_posNetSum = Σ positive v of state._walletNetTokens.values()`（Map 插入序）；`_circDen = Math.max(state._circTokens, _posNetSum)`。仅当 `_needAny(_CIRC_DEN_FACTOR_KEYS)` 时计算（否则 `_posNetSum=0/_circDen=max(_circTokens,0)`；subset 同）。`_CIRC_DEN_FACTOR_KEYS`：`top1HolderCircPct, top2HolderCircPct, maxCopyWalletHolderCircPct, notoriousWalletCircPct, notoriousWalletSupplyPct, famousCopyWalletCircPct, famousCopyWalletSupplyPct, famousHoldSharePct, smartCopyWalletCircPct, sybilClusterHolderCircPct, ..._BUNDLE_CLUSTER_FACTOR_KEYS(12), ..._FAMOUS_GROUP_FACTOR_KEYS(16)`。

---

## 5. 75 键逐键规格（编号 = §1.1 / plan 顺序）

> 公共符号：`_wn = state._walletNetTokens`（Map raw wallet→净 token）；`circDen = §4.7`；`posNet = _posNetSum`（= 正净持仓和，与 `_posTotal` 同值；注意两者是不同趟累加但同源同序）；`_top20` 降序稳定插入列表（值相等保持先到；取前 20；`nA..nE`=前 5 值或 0）；`_top1Net = max positive v`（仅 `_need('top1HolderCircPct')||_need('top1HolderSupplyPct')` 时扫）；`list active` 定义见 §6。舍入/空值见 §2.3。

### 5.1 持仓集中度 / 大户 / K 组 / 基础名单（#1–#18）

| # | 键 | 类型/默认 | 精确公式 | 写点/读点 | 边界 / null / 备注 |
|---|---|---|---|---|---|
| 1 | `top1HolderCircPct` | number / 0 | `circDen>0 ? _top1Net/circDen*100 : 0` | 读 10124–10127；`_need('top1HolderCircPct')||_need('top1HolderSupplyPct')` 扫 max（否则 `_top1Net=0`） | 原始 f64 不舍入；负净出局；无持仓 0 |
| 2 | `top1HolderSupplyPct` | number\|null / 0（默认 fixture supply=1e9 时为 0；supply=0 → null） | `totalSupply>0 ? _top1Net/totalSupply*100 : null` | 读 10146 | `_top1Net` 同 #1 扫描门；supply≤0 → null（§8 P3）；§1.1 空态默认以 totalSupply=1e9 实测得 0 |
| 3 | `top2HolderCircPct` | number / 0 | `circDen>0 ? (nA+nB)/circDen*100 : 0` | 读 10136；`_top20` 构建门 `_needAny(['top2HolderCircPct','top2HolderSupplyPct','top3HolderShare','top5HolderShare','sniperHolderShare','gmgnUserPct','devHoldSupplyPct'])`（**不含 top1\***） | 不足 2 个正持仓 nB=0 退化 top1；原值不舍入 |
| 4 | `top2HolderSupplyPct` | number\|null / 0（supply=0→null） | `totalSupply>0 ? (nA+nB)/totalSupply*100 : null` | 读 10147；`_top20` 门含本键 | supply 缺失 null |
| 5 | `top3HolderShare` | number\|null / 0（空态 supply>0→0；supply≤0→null） | `totalSupply>0 ? (nA+nB+nC)/totalSupply : null` | 读 9902/11401（`_holderTop3=nA+nB+nC`） | **无 ×100**（是占比小数）；`_top20` 门含本键 |
| 6 | `top5HolderShare` | number\|null / 同 #5 | `totalSupply>0 ? (nA+…+nE)/totalSupply : null` | 读 9903/11402 | 同 #5；不足 5 个正持仓缺位按 0 |
| 7 | `maxBlockBuyCircPct` | number / 0 | §4.7：`Math.round(circPct*10)/10` | 读 10075–10102（full path 经 `_bundleClusterFactors`；neededKeys 内联；subset 9595–9605）；写依赖 T4e `_maxBuyBlockWallets` | 完整路径 `_bundleClusterFactors` 返回同公式；无块/null→0；空 `_maxBuyBlockWallets`→0；舍入 `Math.round(x*10)/10`；实测 87.7（§8 P11） |
| 8 | `maxBlockBuyWallets` | integer / 0 | `_sweepBlockStats(state._blockBuyWalletsAll, state._blockBuyBnbAll).maxWallets` | 读 10402–10407/11537（`_needAny(_SWEEP_BLOCK_FACTOR_KEYS)`）；subset 9606–9610 | 全史单块买入钱包数最大；空→0；不依赖 T4e sweep 写点之外的 table；`_maxBuyBlockWallets` 与此不同源 |
| 9 | `postSweepMedBlockBuyBnb` | number\|null / null | `_sweepBlockStats(...).medPostBuyBnb`（§4.7） | 同 #8 | 扫筹块后（块号>）各 `b>0` 块买入额中位（升序 floor(n/2)，toFixed(4)）；无后块 null |
| 10 | `bigHolderPresent` | integer / 0 | `_needAny(_BIG_HOLDER_FACTOR_KEYS)` 时扫 `_buyerVolume`：`vol>=bigHolderMinCumBuyBnb(1.0)` → `total++`；`net=_wn.get(addr)||0`；`net>0` → `present++; shareTok+=net`；默认 0 | 读 9914–9927/11413 | 入场门槛 `>=`（1.0 恰线入）；present 严格 `net>0`；`_buyerVolume` key raw 与 `_wn` raw 对齐 |
| 11 | `bigHolderShare` | number\|null / 0（supply>0 时 0；supply≤0→null） | `totalSupply>0 ? shareTok/totalSupply : null` | 读 11415 | 无 ×100；`shareTok` 仅正净大户之和 |
| 12 | `bigHolderTotal` | integer / 0 | 同 #10 `total` | 读 11414 | 累计买入达线钱包数（不看卖） |
| 13 | `counterpartyOverlapRate` | number / 0 | `_needAny(_COUNTERPARTY_FACTOR_KEYS)`：两趟见 §2.4；`unionCount>0 ? overlap/unionCount : 0` | 读 9929–9957/11396 | 无 ×100；`overlap`=同时在买/卖集合的地址数；`unionCount`=并集大小；空集 0 |
| 14 | `counterpartyOverlapVolume` | number / 0 | 同上：`unionVol>0 ? interVol/unionVol : 0`；`interVol` 仅两栖地址 `_v=(buyerVol||0)+(sellerVol||0)`；`unionVol` 两趟含所有并集地址同一 `_v` | 读 11397 | 空/`unionVol<=0`→0；buyer 在前加法 |
| 15 | `sniperHolderShare` | number\|null / null | `if (_need('sniperHolderShare') && _sniperWallets)`: 遍历 `_top20`：`sum20+=v`；`addr !== creatorAddress && _sniperWallets.has(addr)` → `sumSn+=v`；`sum20>0 ? sumSn/sum20*100 : null`；名单 null 或未命中/空 → 见左 | 读 9904–9912/11410 | 名单 null → null（fail-closed）；空 Set 且 sum20>0 → 0；无 holders(sum20=0) → null；creator 豁免 raw 严格串比较；**原值不舍入**（实测 55.555555…/7.07317…）；大小写敏感（§2.6） |
| 16 | `smartBotCount` | integer / 0 | 遍历 `_smartBotBuyBnb.values()`，计 `v >= smartBotMinBuyBnb(0.02)` 的个数（IIFE 无条件计算） | 读 11409 | 名单 null/空 → map 空 → 0；**只累可靠买**（priceReliable/smartBotEligible，bnb>=0.002）；只增不减（卖不清）；大小写敏感写门；同钱包多笔累计跨线只计 1 |
| 17 | `gmgnUserPct` | number / 0 | `_top20` 同一趟内：`v>0` → `posTotal+=v`；`_walletRoutedBuyBnb.get(addr)>0` → `gmgnPos+=v`；`posTotal>0 ? Number((gmgnPos/posTotal*100).toFixed(2)) : 0` | 读 9870–9899/10698；门 `_needAny([...'gmgnUserPct'...])` | 量加权净持仓口径；routed map key 与 `_wn` raw 对齐；清仓（net<=0）出局；全员清仓 0；无 TPA 旗标恒维护 |
| 18 | `gmgnProfiledBuyerPct` | number\|null / null | `state._gmgnBuyerSeen.size>0 ? parseFloat((100*_gmgnBuyerProfiled/_gmgnBuyerSeen.size).toFixed(2)) : null` | 读 10987–10988（literal 无条件） | 无买家 null；有买家但名单 null/空/无命中 → 0；分母=首见买家 raw 地址（卖不入；wallet null 行不入）；分子写时 `_gmgnProfiledWallets.has(addr)` raw 对 lowercase 名单（大写漏） |

### 5.2 famous 族（#19–#48）

| # | 键 | 类型/默认 | 精确公式 | 写点/读点 | 边界 / null / 备注 |
|---|---|---|---|---|---|
| 19 | `maxCopyWalletHolderCircPct` | number\|null / null | `if (_need(...) && _copyWallets) { m=max v of _wn where v>m && v>0 && _copyWallets.has(addr.toLowerCase()); circDen>0 ? m/circDen*100 : 0 }`；`_copyWallets===null` → null | 读 10169–10176/11342 | null 名单 fail-closed null；空 Set 或全 miss → 0；单钱包最大（非合计）；原值；读时 lowercase 匹配 |
| 20 | `famousBuySharePct` | number / 0 | `_famousCopyWallets size>0 && _need && totalBuyBnb>0 ? parseFloat(((_famousLifetimeBuyBnb||0)/totalBuyBnb*100).toFixed(2)) : 0` | 读 10257–10258；写状态见 16.7 | 流量口径单调；分母 totalBuyBnb（含无钱包/尘买）；名单清空后读 0（读时门） |
| 21 | `famousCopyWalletCircPct` | number / 0 | list active && (need circ || need supply)：`m=max positive v with lower(addr) in list`；`circDen>0 ? m/circDen*100 : 0`；否则 0 | 读 10183–10242/11345 | 单钱包最大÷circDen；空/无命中/未加载 0；原值 |
| 22 | `famousCopyWalletSupplyPct` | number / 0 | 同块：`totalSupply>0 ? m/totalSupply*100 : 0`；否则 0 | 读 10240/11348 | **supply 缺失=0（非 null）**；与 notorious/ top supply 不同，勿统一；读时 list 门 |
| 23 | `famousEarlyBuySharePct` | number / 0 | `_earlyBuyBnb>0 ? parseFloat(((_earlyFamousBuyBnb||0)/_earlyBuyBnb*100).toFixed(2)) : 0` | 读 11374–11375；写点 16.7/price G | earlyBuyBnb 写点要求 walletAddr 非空、可靠（direct priceReliable / defer smartBotEligible）且 `ts-createdAtMs<=10000`（含 10000）；分子 raw famous 门（大写 famous 不加）；非 list 门读（清空名单后 state 值残留） |
| 24 | `famousFollowSlotMaxWallets` | integer / 0 | `max(_famousFollowMaxWallets||0, max_{a in _famousFollowAnchors} a.set.size)` | 读 10189–10195/11354；写 4.2.11 | 0=fail-open；全生命周期单调；>16 锚逐出并入；读点活跃锚也取 max；锚大小写不敏感；到达序/逐出非收敛（§4.6） |
| 25 | `famousHoldSharePct` | number / 0 | list active && need && posNet>0：`sum = Σ v where v>0 && list.has(lower(addr))`；`parseFloat((sum/posNet*100).toFixed(2))`；否则 0 | 读 10260–10265/11351 | 存量口径；分母 posNet（Σ正净）；卖后下降；负净不计；空/未加载/分母0→0 |
| 26 | `famousLifetimeBuyBnb` | number / 0 | `state._famousLifetimeBuyBnb || 0` | 读 10199/11357；写 16.7 | 全史累计买入额（raw f64）；仅可靠买入（priceReliable/smartBotEligible）且 bnb>0；名单清空后残留 |
| 27 | `famousLifetimeBuyN` | integer / 0 | `_famousLifetimeBuyWallets ? size : 0` | 读 10202/11360 | 独立钱包数（lowercase Set）；单调；穿 notorious 不影响本键 |
| 28 | `famousParticipantWallets` | integer / 0 | `_famousBuyWalletsExNotorious ? size : 0` | 读 10204/11361 | 写时剔 notorious（`_notoriousWallets===null || !has(w)`）；与 #27 差=命中的 notorious famous 钱包数；roster 事后改动不改；空 0 |
| 29 | `famousSellPendingSec` | number\|null / null | `_famousSellPendAt===null ? null : Number(Math.max(0,(now-_famousSellPendAt)/1000).toFixed(1))` | 读 11049–11050 | `now<pend` 钳 0；buy 清（ts>=pend）/sell 单调 max 设；仅 famous flow 写点；到达序敏感（§4.6） |
| 30 | `sinceLastFamousAnyBuySec` | number\|null / null | `_famousAnyBuyLastAt===null ? null : Number(((now-last)/1000).toFixed(1))` | 读 11044–11045；写 price A + 16.5 | **无 clamp**：now<last → 负数；任意金额（尘也推进，raw 门）；1 位小数 |
| 31 | `sinceLastFamousBigBuySec` | number\|null / null | `_famousBigBuyLastAt===null ? null : Number(((now-last)/1000).toFixed(1))` | 读 11038–11039；写 `_noteFamousFlow` buy（bnb>=famousBigBuyBnb=0.09） | 无 clamp；恰 0.09 计入；`famousBigBuyBnb` 可覆盖 |
| 32 | `recentFamousSellBnb` | number / 0 | `Number(_famousSellWindowBnb(state,now).toFixed(4))`；`_famousSellWindowBnb`：`cutoff=now-famousSellWinMs(60000)`；`sum e.bnb where e.ts > cutoff` | 读 11040/6747–6754 | 4 位小数；无卖出 0；**严格 >**（+59999 计入 0.1；+60000 出窗 0）；1 卖出事件=全 history 保留（>64 才裁 5×窗） |
| 33 | `famousHolderBuyBnb` | number / 0 | 组 `holder`：`state._famousGrpBuyWallets` 为 null → 用 `FAMOUS_GRP_ZERO.buyBnb=0`；否则 `Number((_famousGrpBuyBnb['holder']||0).toFixed(4))` | 读 10299–10318/11094 | 组「长持」；4 位；全史累计买入；分组表未加载/空/未建表 → 0 |
| 34 | `famousHolderBuyN` | integer / 0 | 组 `holder`：`_famousGrpBuyWallets` null → 0；否则 `_famousGrpBuyWallets['holder']?.size ?? 0` | 读 11093 | 全史已买钱包数（lowercase Set） |
| 35 | `famousHolderHoldSharePct` | number / 0 | 组 `holder`：`_famousGrpBuyWallets` null → 0；否则 `posNet>0 ? Number((((_famousGrpPosNet||{})['holder']||0)/posNet*100).toFixed(2)) : 0` | 读 11095 | 2 位；分母 posNet（非 circDen）；随卖出下降 |
| 36 | `famousHolderSinceBuySec` | number\|null / null | 组 `holder`：`_famousGrpBuyWallets` null → null；否则 `g=_famousGrpLastBuyAt||{}; g['holder'] != null ? Number(((now-g['holder'])/1000).toFixed(1)) : null` | 读 11096 | 1 位；无 clamp（now<last 可负）；从未买 null |
| 37 | `famousPartialBuyBnb` | number / 0 | 组 `partial`：同 #33 `_famousGrpBuyBnb['partial']` | 读 11098 | 组「快进不清仓」；4 位；其余同 #33 |
| 38 | `famousPartialBuyN` | integer / 0 | 组 `partial`：同 #34 `_famousGrpBuyWallets['partial']` | 读 11097 | 同 #34 |
| 39 | `famousPartialHoldSharePct` | number / 0 | 组 `partial`：同 #35 `_famousGrpPosNet['partial']` | 读 11099 | 同 #35 |
| 40 | `famousPartialSinceBuySec` | number\|null / null | 组 `partial`：同 #36 `_famousGrpLastBuyAt['partial']` | 读 11100 | 同 #36 |
| 41 | `famousScalperBuyBnb` | number / 0 | 组 `scalper`：同 #33 `_famousGrpBuyBnb['scalper']` | 读 11086 | 组「极短收割」；4 位；其余同 #33 |
| 42 | `famousScalperBuyN` | integer / 0 | 组 `scalper`：同 #34 `_famousGrpBuyWallets['scalper']` | 读 11085 | 同 #34 |
| 43 | `famousScalperHoldSharePct` | number / 0 | 组 `scalper`：同 #35 `_famousGrpPosNet['scalper']` | 读 11087 | 同 #35 |
| 44 | `famousScalperSinceBuySec` | number\|null / null | 组 `scalper`：同 #36 `_famousGrpLastBuyAt['scalper']` | 读 11088 | 同 #36 |
| 45 | `famousSwingBuyBnb` | number / 0 | 组 `swing`：同 #33 `_famousGrpBuyBnb['swing']` | 读 11090 | 组「中短波段」；4 位；其余同 #33 |
| 46 | `famousSwingBuyN` | integer / 0 | 组 `swing`：同 #34 `_famousGrpBuyWallets['swing']` | 读 11089 | 同 #34 |
| 47 | `famousSwingHoldSharePct` | number / 0 | 组 `swing`：同 #35 `_famousGrpPosNet['swing']` | 读 11091 | 同 #35 |
| 48 | `famousSwingSinceBuySec` | number\|null / null | 组 `swing`：同 #36 `_famousGrpLastBuyAt['swing']` | 读 11092 | 同 #36；`FAMOUS_BEHAVIOR_GROUPS` 顺序 scalper→swing→holder→partial；所有组读门=`state._famousGrpBuyWallets` 非 null（单独 `_famousGrpPosNet` 存在时仍全 0/null，§1.4 #13） |

> `famous*` 表头顺序：plan 键序为 `famousHolder...`（#33–36）、`famousPartial...`（#37–40）、`famousScalper...`（#41–44）、`famousSwing...`（#45–48）；读点 literal 顺序为 scalper/swing/holder/partial（键序无关，值按组名匹配）。

### 5.3 smart 族（#49–#55）

| # | 键 | 类型/默认 | 精确公式 | 写点/读点 | 边界 / null / 备注 |
|---|---|---|---|---|---|
| 49 | `smartBigPosRemainPct` | number\|null / null | `_needAny(['smartBigPosRemainPct','smartBigPosWallets']) && _smartMoneyWallets && size>0 && state._smartPosPeak && size>0` 时：`line=smartUnwindBigPosBnb(0.1)`；遍历 `_smartPosPeak.values()`：`c=p.cur`；`if (!(c.pc >= line) || !(c.pk > 0)) continue`；`wallets++`；`pk+=c.pk`；`c.net>0` → `net+=c.net`；`wallets>0 && pk>0 ? Number((net/pk*100).toFixed(1)) : null`；否则 null | 读 10279–10298/11081；写 4.2.3 | 只看 `cur`（重放后终态）；`pc>=line` 含恰线（实测 0.1→计入）；`pk>0` 必；净持仓为负按 0 不计（卖超不抵扣回补）；1 位小数；名单 null/空 → null/0（读时门）；`_smartPosPeak` 空 → null/0；prune 复流表从空起→下次买入 pk/pc 新峰→≈100（不释放） |
| 50 | `smartBigPosWallets` | integer / 0 | 同上循环 `wallets` | 读 11082 | 大持仓钱包数（pc>=line ∧ pk>0）；默认 0；名单读时门 |
| 51 | `smartCopyWalletCircPct` | number / 0 | `need && _smartMoneyWallets size>0`：`m=max v where v>m && v>0 && list.has(lower(addr))`；`circDen>0 ? m/circDen*100 : 0`；否则 0 | 读 10271–10278/11075 | 单钱包最大；原值；空/未加载 0；负净出局 |
| 52 | `smartLifetimeBuyN` | integer / 0 | `_smartLifetimeBuyWallets ? size : 0` | 读 10206/11364 | 全史独立钱包数（lowercase Set）；b>0 买入；单调；读时无名单门（清空后残留） |
| 53 | `sinceLastSmartAnyBuySec` | number\|null / null | `_smartAnyBuyLastAt===null ? null : Number(((now-last)/1000).toFixed(1))` | 读 11076–11077 | 无 clamp；任意金额（尘也推进，raw 门） |
| 54 | `sinceLastSmartBigBuySec` | number\|null / null | `_smartBigBuyLastAt===null ? null : Number(((now-last)/1000).toFixed(1))` | 读 11055–11056 | 阈 `smartBigBuyBnb=0.02`（含）；raw 门 |
| 55 | `recentSmartSellBnb` | number / 0 | `Number(_smartSellWindowBnb(state,now).toFixed(4))`；`cutoff=now-smartSellWinMs(60000)`；`sum e.bnb where e.ts > cutoff` | 读 11057/6864–6871 | 严格 >；4 位；无卖 0 |

### 5.4 notorious / cheatCrew / sybil / dev / dump / firstBig / machine / inflow / gmgnEntry / bigBuyer（#56–#75）

| # | 键 | 类型/默认 | 精确公式 | 写点/读点 | 边界 / null / 备注 |
|---|---|---|---|---|---|
| 56 | `notoriousWalletCircPct` | number / 0 | `(need circ || need supply) && _notoriousWallets && size>0` 时：扫 `_wn`，`v>0 && list.has(lower(addr))` → `sum+=v`；`circDen>0 ? sum/circDen*100 : 0`；否则 0 | 读 10212–10225/11378 | **合计**口径（非 max）；清单 null/空/无命中 → 0；负净不计；读时名单门 |
| 57 | `notoriousWalletSupplyPct` | number\|null / 0（名单 null/空时 0；激活且 supply=0→null） | 同块：`totalSupply>0 ? sum/totalSupply*100 : null`；名单 null/空时保持默认 0 | 读 11381 | 必需 supply>0 才非 null；注意与 `famousCopyWalletSupplyPct`（缺 supply→0）相反；实测 30/75、null/supply0 |
| 58 | `cheatCrewBuyBnb` | number / 0 | `_needAny(['cheatCrewBuyBnb','cheatCrewWallets']) && _cheatCrewWallets && size>0`：扫 `_buyerVolume`：`v>0 && list.has(lower(addr))` → `sum+=v; wallets++`；`Math.round(sum*1e4)/1e4`；否则 0 | 读 10353–10363/11388 | 累计买入额（卖不回退）；round4；名单 null/空/无命中 0；`v>0` 才计钱包；大小写不敏感 |
| 59 | `cheatCrewWallets` | integer / 0 | 同块 `wallets` | 读 11389 | 命中成员数（`v>0`）；观察键；默认 0 |
| 60 | `sybilClusterHolderCircPct` | number / 0 | `_needSybil = _needAny(_SYBIL_FACTOR_KEYS)`；`active = _needSybil && _sybilClusterWallets && size>0`；active：扫 `_wn`，`v>0 && list.has(lower(addr))` → `clusterNet+=v; clusterN++`；`circDen>0 ? Math.round(clusterNet/circDen*1000)/10 : 0`；否则 0 | 读 10328–10344/11384 | 簇合计（非 max）；round1；名单 null/空/未请求 sybil 三键 → 0；负净不计；`holdersExSybil`（T4a）共用 `active/clusterN`（§1.4 #5） |
| 61 | `buyVolumeBnbExSybil` | number / 0 | `active ? state.totalBuyBnb - _sybilClusterBuyBnb : state.totalBuyBnb`；`_sybilClusterBuyBnb` active 时=Σ `_buyerVolume` 中 lower(addr)∈list 的 v（**无 v>0 过滤**，加 0 无害） | 读 10993/10341–10343 | 非 active 回退原值；扣除全史买入（清仓不回退）；仍含无钱包/非 cluster 买 |
| 62 | `devHoldSupplyPct` | number\|null / 0（supply>0 时 0；supply≤0→null） | `totalSupply>0 ? _devHoldNet/totalSupply*100 : null`；`_devHoldNet` 在 top20 循环：`_hasDev = _devWallets.size>0`；`_hasDev && _devWallets.has(String(addr).toLowerCase())` → `+=v` | 读 9872,9878,10151,10160/11341；写 dev set | 纯正净（负不计）；dev 集合=creator ∪ 创建交易内买入 sender（lowercase）；读时 lowercase 匹配（多大小写 key 同计）；top20 循环门含 `devHoldSupplyPct`；supply 缺失 null |
| 63 | `devSelfBuySupplyPct` | number\|null / 0（supply>0 时 0；supply≤0→null） | `totalSupply>0 ? _devSelfBuyTokens/totalSupply*100 : null` | 读 10159/11341；写 4.2.1 | 单调累计（卖不回退）；写条件创建 tx 严格等；无 createTxHash 恒 0（有证据零值）；prune 复流 tokens 归 0=0；不要求 v>0（tokenAmount 可为 0 加 0） |
| 64 | `dumpingBuyerLastSellSec` | number\|null / null | `_dumpBest ? parseFloat(Math.max(0,(now - _dumpBest.lastSellTs)/1000).toFixed(1)) : null` | 读 11259；写 4.2.9 | 评估时刻早于 lastSellTs 钳 0；无合格钱包 null；1 位小数 |
| 65 | `dumpingBuyerMaxBuyBnb` | number / 0 | `_dumpBest ? parseFloat(_dumpBest.mb.toFixed(4)) : 0` | 读 11258 | 4 位；无合格钱包 0（有证据零值）；`_dumpBest` 与 #64 同钱包；tie 地址升序 |
| 66 | `firstBigBuyerHoldPct` | number\|null / null | `b=_firstBigBuyer`；`if (!b || !(b.tokens>0)) return null`；`net=_wn.get(b.wallet)||0`；`parseFloat((100*net/b.tokens).toFixed(2))` | 读 11489–11497；写 4.2.6 | 可 >100/负；净持仓 key raw 与该 latch wallet raw 一致；无 latch null；2 位；`tokens<=0` 防御 null |
| 67 | `machineNetBuy180` | number / 0 | `_need('machineNetBuy180')`：`cutoff=now-machineFlowWinMs(180000)`；`net=Σ e.b where e.ts >= cutoff`；`Number(net.toFixed(4))`；否则 0 | 读 11062–11069；写 16.9 | **闭下界**（恰 180000 计入）；买正卖负；环裁剪按 ts（旧行留尾不影响窗过滤）；roster null/空→环空→0；raw 名单写门 |
| 68 | `smartInflowReady` | integer（0/1） / 0 | `_inflowEventAt !== null && (now - _inflowEventAt) <= inflowReadyHoldMs(60000) ? 1 : 0` | 读 11509–11514；写 4.2.10/§4.4 | 事件时刻=链尾实体 ts；闭值 ≤ 含 60000；now<eventAt 负差仍 1；名单缺失无实体→0；write-once 首事件 |
| 69 | `gmgnEntryChecked` | integer / 0 | `_ge ? 1 : 0`；`_ge = state.tokenAddress && _gmgnEntryOverrides ? _gmgnEntryOverrides.get(state.tokenAddress) || null : null` | 读 11845–11856 | 无快照/空对象/undefined → 0；`state.tokenAddress` raw 查（overrides key 大小写？set 用传入 tokenAddress 原样，无 lowercase——src 12166 `_gmgnEntryOverrides.set(tokenAddress,snapshot)`；大写 token 需一致） |
| 70 | `gmgnEntryPresent` | integer\|null / null | `_ge ? (_ge.state==='entered' ? 1 : _ge.state==='none' ? 0 : null) : null` | 读 11850–11852 | `unknown`/其他 state → null；无快照 null |
| 71 | `gmgnEntryRenownedWallets` | number\|null / null | `_ge && _ge.state !== 'unknown' ? _ge.renownedWallets : null` | 读 11855 | state unknown → null；缺字段 → JS 取 `undefined`（见 §10.6 Q2） |
| 72 | `gmgnEntrySmartWallets` | 同 #71 | `_ge && _ge.state !== 'unknown' ? _ge.smartWallets : null` | 读 11853 | 同 #71 |
| 73 | `gmgnEntryWhaleWallets` | 同 #71 | `_ge && _ge.state !== 'unknown' ? _ge.whaleWallets : null` | 读 11854 | 同 #71 |
| 74 | `bigBuyersCount` | integer / 0 | `state.bigBuyersCount` | 读 10727；写 4.2.8 | 累计买 >= bigBuyerCohortMinBnb(0.19) 入队计数（write-once；`>=` 含恰线）；卖不清 |
| 75 | `bigBuyersHeldDust` | integer / 0 | `state.bigBuyersHeldDust` | 读 10728；写 4.2.5/4.2.8 | 队列中净持仓 > `_holderDustTokens` 人数；入队初评 + 跨界±1；`_holderDustTokens=0` 退化 net>0 |

### 5.5 `neededKeys` / subset 覆盖（T4i 对照）

- **subset 快路径**：`_SUBSET_FAST_KEY_LIST` ∩ T4d = **23 键**（与 `_buildSubsetFactorMap` 实际发射集合一一对应，实测 23 键逐键 Object.is = 全量）：
  `top1HolderSupplyPct, top2HolderCircPct, maxBlockBuyCircPct, maxBlockBuyWallets, postSweepMedBlockBuyBnb, famousBuySharePct, famousCopyWalletCircPct, famousEarlyBuySharePct, famousFollowSlotMaxWallets, famousHoldSharePct, famousLifetimeBuyBnb, famousLifetimeBuyN, famousParticipantWallets, sinceLastFamousBigBuySec, recentFamousSellBnb, smartLifetimeBuyN, notoriousWalletCircPct, notoriousWalletSupplyPct, cheatCrewBuyBnb, devHoldSupplyPct, devSelfBuySupplyPct, bigBuyersCount, bigBuyersHeldDust`
  - 其余 52 键不在 fast list：请求任一即回落 `_buildFactorMap(opts.neededKeys)` 慢路径（返回字面量全键，见下）；`_buildSubsetFactorMap` 中另有为 internal 读取建的 `_top20Sub`（在请求 list 含 sniper/gmgn/top3/top5 时）与 `cheatCrewWallets` 计数但**不发射**（fast list 外，死计算；T4i 可留意）。
  - 实测（§8 P14）：请求上述 23 键 → 返回恰 23 键，逐键 Object.is 与 full 相同。
- **完整 `_buildFactorMap` 带 `opts.neededKeys`（返回 490/字面量全键；未请求 T4d 键的占位规则）**：
  - **真实计算（无 `_need` 门）**：`smartBotCount`（IIFE）、`gmgnProfiledBuyerPct`、`sinceLastFamousBigBuySec`、`recentFamousSellBnb`、`sinceLastFamousAnyBuySec`、`famousSellPendingSec`、`sinceLastSmartBigBuySec`、`recentSmartSellBnb`、`sinceLastSmartAnyBuySec`、`famousFollowSlotMaxWallets`（读 state）、`famousLifetimeBuyBnb/N`、`famousParticipantWallets`、`smartLifetimeBuyN`、`famousEarlyBuySharePct`、`dumpingBuyerMaxBuyBnb/LastSellSec`、`firstBigBuyerHoldPct`、`smartInflowReady`、`gmgnEntry*`、`bigBuyersCount/HeldDust`、`devSelfBuySupplyPct`（`_devSelfBuyTokens` 无门）；`devHoldSupplyPct` 表达式无条件但 `_devHoldNet` 仅 top20 趟（门含 `devHoldSupplyPct`）累积 → 未请求且未触发该趟时占位 0/null。
  - **默认占位（未请求时的值）**：`maxCopyWalletHolderCircPct=null`；`famousCopyWalletCircPct/SupplyPct=0`、`famousBuySharePct=0`、`famousHoldSharePct=0`、组 16 键=0/0/0/null；`notoriousWalletCircPct/SupplyPct=0`、`cheatCrewBuyBnb/Wallets=0`、`sybilClusterHolderCircPct=0`（且 `_sybilRosterActive=false` → `holdersExSybil=holderCount`、`buyVolumeBnbExSybil=totalBuyBnb`）、`smartCopyWalletCircPct=0`、`smartBigPosRemainPct=null/Wallets=0`、`maxBlockBuyCircPct=0`（bundle IIFE 非 full 分支返回 `_BUNDLE_CLUSTER_ZERO`）、`maxBlockBuyWallets=0`、`postSweepMedBlockBuyBnb=null`、`sniperHolderShare=null`、`bigHolderPresent/Total/Share=0/0/(supply>0?0:null)`、`counterparty*=0/0`、`machineNetBuy180=0`；top20 趟未触发时 `top2HolderCircPct=0`、`top3/5HolderShare=(supply>0?0:null)`、`gmgnUserPct=0`；`_top1Net` 未扫时 `top1HolderCircPct=0`、`top1HolderSupplyPct=(supply>0?0:null)`。
  - 实测参考（§8 P15，neededKeys=`{age, top2HolderSupplyPct}`，有 w1 buy 0.5/30M）：`top2HolderCircPct=100, top2HolderSupplyPct=3, top3/5HolderShare=0.03, top1HolderCircPct=0, top1HolderSupplyPct=0, maxCopyWalletHolderCircPct=null, famousCopyWalletCircPct=0, famousHoldSharePct=0, famousLifetimeBuyN=1, smartLifetimeBuyN=1, famousEarlyBuySharePct=100, firstBigBuyerHoldPct=100, bigBuyersCount=1, bigBuyersHeldDust=1, machineNetBuy180=0, sybilClusterHolderCircPct=0, buyVolumeBnbExSybil=0.5`（注意 `buyVolumeBnbExSybil` 未扣 sybil 因 `_needSybil=false`；`top2Supply` 触发 top20 趟使 top2/3/5 为真值）。T4d 必须逐键复刻该「请求哪键触发哪趟」的副作用与占位。

---

## 6. 名单族 / 钱包族判据详解（阈值、窗口、0/null、排序）

> 下列为跨键族总表；精确公式见 §5。所有默认 `factorParams` 值已在 T4a `FACTOR_PARAM_DEFAULTS`（Rust `FactorParams` 已含全部 18 项 T4d 参数——核对 `rust/crates/richer-fa/src/config.rs` 第 42–66/127 行）。

### 6.1 名单读时门 vs 状态驱动（实测 §8 P13）

| 键族 | 写时门（名单作用于写） | 读时门（名单作用于读） | 名单清空后读值变化 |
|---|---|---|---|
| `maxCopyWalletHolderCircPct` | —（读时扫 `_wn` 对比 `_copyWallets`） | `_copyWallets` 非 null 才计算；null→null，空 Set→0 | → null |
| `famousCopyWalletCircPct/SupplyPct`、`famousBuySharePct`、`famousHoldSharePct`、`notoriousWallet*`、`cheatCrew*`、`sybilClusterHolderCircPct`、`smartCopyWalletCircPct`、`smartBigPos*`、`sniperHolderShare` | —（读时扫描） | 名单 null/空 → 0（`maxCopy`/`sniper` 为 null）；sybil 另影响 `holdersExSybil/buyVolumeBnbExSybil` | → 0（`maxCopy`/`sniper` null；`buyVolumeExSybil` 回 totalBuy） |
| `famousLifetimeBuyBnb/N`、`famousParticipantWallets`、`famousSellPendingSec`、`sinceLastFamous*`、`recentFamousSellBnb`、`famousEarlyBuySharePct`、16 个组键 | `_famousCopyWallets`（flow/lifetime/near/zone/earlyFam raw 或内部 lower）与 `_famousBehaviorGroups`（组写点） | 无（读 state） | **不变**（实测 famousEarly/Follow/Lifetime/SellPending/组键残留） |
| `smartLifetimeBuyN`、`sinceLastSmart*`、`recentSmartSellBnb` | `_smartMoneyWallets` | 无 | 不变 |
| `smartBigPosRemainPct/Wallets` | `_smartMoneyWallets`（钱包段写 `_smartPosPeak`） | 读点额外要求 `_smartMoneyWallets size>0` | → null/0 |
| `notoriousWalletSupplyPct` | — | 读时门 + supply>0；null/空→0（非 null） | → 0 |
| `smartBotCount` | `_smartBotWallets`（raw）写 `_smartBotBuyBnb` | 无 | 不变 |
| `gmgnProfiledBuyerPct` | `_gmgnProfiledWallets`（raw 查 lowercase 名单）写计数器 | 无 | 不变 |
| `machineNetBuy180` | `_machineWallets`（raw）写 ring | 无 | 不变 |
| `gmgnUserPct`、`dev*`、`dump*`、`firstBigBuyerHoldPct`、`bigBuyer*`、`smartInflowReady` | 无名单（routed map/router 常量 / createTxHash / 事件） | 无 | 不变 |

### 6.2 逐族精确判据 / 窗口 / 排序

1. **famous（极著名，`famous-copy-wallets.json`，lowercase；fail-open 0 语义）**
   - 写点：`_noteFamousLifetimeBuy`（内部 lowercase；全史买入 bnb 累计/BuyN/participant exNotorious/behavior 组）；`_noteFamousFlow`（big buy ≥`famousBigBuyBnb`=0.09；any buy max；sell pend/events）；`_countFamousNearLaunchBuy`（(10,40] 买计数+金额）；`_noteFamousLaunchZoneFlow`（(10,60] 买卖额）；`_earlyFamousBuyBnb`（≤10s，raw famous 门）；`_noteFollowCrowd`（2s 闭窗，lowercase，16 锚）；`_famousAnyBuyLastAt`（raw 门，全量区）。
   - 读点：`famousCopy*`（读时门，单钱包 max，circDen/totalSupply）、`famousBuySharePct/famousHoldSharePct`（读时门，posNet/totalBuyBnb）、`famousLifetime*`/`famousParticipantWallets`（state）、`famousSellPendingSec`/`sinceLast*`/`recentFamousSellBnb`（state + now）、16 组键（`_famousGrp*`）。
   - 0/null：全部默认 0/null；`famousSellPendingSec`/`sinceLastFamous*`/`*SinceBuySec` 缺证据 null；`famousHoldSharePct` 无 famous 持仓=0（分母>0）或 0（分母0）。
2. **smart（聪明钱，`smartmoney-accum.json` 的 `sources.smartmoney`，lowercase；fail-open 0/null）**
   - 写点：`_noteSmartFlow`（big ≥`smartBigBuyBnb`=0.02；any max；sell events）；`_noteSmartLifetimeBuy`（lowercase）；`_noteSmartPosition`（lowercase；链序键/重放/压实）；`_smartSellEvents` 裁剪 5×`smartSellWinMs`；`smartInflow` 用同一名单（但 `_isInflowWallet` raw—§2.6）。
   - 读点：`smartCopyWalletCircPct`（单钱包 max/circDen，读时门）、`smartLifetimeBuyN`、`sinceLastSmart*`、`recentSmartSellBnb`、`smartBigPos*`（`_smartPosPeak.cur`，读时门+line≥）。
   - 0/null：`smartBigPosRemainPct` 无大持仓=null（不是 0）；`sinceLastSmart*` 无大买 null；`recentSmartSellBnb` 0。
3. **notorious（`notorious-wallets.json`，lowercase；0 语义）**
   - 读时门：列表非空才对 `_wn` 求和正净；`notoriousWalletCircPct` 分母 circDen；`notoriousWalletSupplyPct` 分母 totalSupply（激活且 supply=0 → null；列表 null/空 → 0，不 null）；合计口径（非 max）；写点无（纯读 `_wn`）；exNotorious 在 famous 写点读该集合（写时快照）。
4. **cheatCrew（`cheat-crew-wallets.json`，lowercase；0 语义）**
   - 读时门：扫 `_buyerVolume`（仅买，`v>0`）；`cheatCrewBuyBnb=round4(Σ)`；`cheatCrewWallets=命中数`；`cheatCrewBuyBnb==0` 放行；卖不回退；loader 元素 string|{address,role}，非法元素 throw；空串元素接受。
5. **sybil（`sybil-clusters.json` + `sybil-clusters-manual.json` 并集，lowercase；读时门真值集合）**
   - 读点：`sybilClusterHolderCircPct` = 簇钱包正净合计 ÷ circDen ×100 后 `Math.round(*1000)/10`；`holdersExSybil`（T4a）= holderCount − 簇内正净钱包数（仅 `_needSybil&&roster非空`）；`buyVolumeBnbExSybil` = totalBuyBnb − 簇内全史买入合计（仅 active，否则原值）；三键共 `_sybilRosterActive`。写点无。`loadSybilClusters` 主文件 ENOENT 不读 manual。
6. **copy（跟单簇 `copy-wallet-roster.json`，lowercase；fail-closed 主门）**
   - 读时：`maxCopyWalletHolderCircPct`：名单 null→null；空 Set→0；名单在无命中→0；单钱包最大正净 ÷ circDen ×100；地址 `.toLowerCase()` 查名单（大小写不敏感）。loader 缺/坏 throw。
7. **famousCopy 子集（`famous-copy-wallets.json` wallets，lowercase；fail-open）**
   - 读时：单钱包最大正净；circDen 与 totalSupply 两分母；名单空/未加载→0；supply 缺→Supply=0。
8. **famousBehavior 分组（同文件的 `behavior` 段）**
   - 解析防线见 §3.3 #5；写点 `_noteFamousLifetimeBuy`（buys）与钱包段（hold 增量）；读点以 `_famousGrpBuyWallets` 存在为门；四组固定顺序 `scalper,swing,holder,partial`；字典 `FAMOUS_GRP_ZERO`；无分组 famous 钱包只进合计；`unknown` 不进组；输出 `buyN/buyBnb(4)/hold(2)/since(1)`。
   - 不变量（真名单全在册钱包均有分组时）：四组 BuyN 之和 = `famousLifetimeBuyN`，BuyBnb 之和 = `famousLifetimeBuyBnb`（浮点容差），HoldSharePct 之和 ≈ `famousHoldSharePct`（各自 2 位舍入容差）；有未分组钱包则差之。
9. **gmgnProfiled（`gmgn-profiled-wallets.json` 对象地址集，lowercase；fail-open 0）**
   - 写点 K 组 buy：首见买家入 `_gmgnBuyerSeen`（raw），若 `roster.has(addr)` → `_gmgnBuyerProfiled++`（大小写敏感 raw）；读 `gmgnProfiledBuyerPct`：无买家 null，有买家=profiled/seen×100 2 位；名单 null/空/无命中=0；卖不入分母。回测前视声明见注释（非代码行为）。
10. **gmgnUser（无名单；`_walletRoutedBuyBnb` + `_wn`）**
    - 写点 4.2.7：买且 tokenAmount>0 且 trader lower∈`AGGREGATOR_ROUTER_ADDRS`（9 址）→ routed map key walletAddr(raw) 加 bnbAmount；读：正净钱包中 routed>0 的净持仓和 ÷ 全正净和 ×100，2 位；posTotal=0→0。实测 25→53.85、42.86。
11. **smartBot / sniper（DB `wallets` 表；不归一）**
    - smartBot：写点 priceReliable（直推）/smartBotEligible（defer）的买，raw `_smartBotWallets.has(walletAddr)` → `_smartBotBuyBnb` 累加（单位 BNB，含尘门 bnb>=0.002 才可靠）；读 `smartBotCount` 数 `>=smartBotMinBuyBnb(0.02)` 的钱包（累加跨线是否 `>=`；实测 0.019 alone=0；0.019+0.002=0.020999…=1；单笔 0.02=1）。名单 null→0；大小写精确匹配。`smartBotCategory` 缺省 `'smart_bot'`（引擎传 factorParams.smartBotCategory；undefined 触发默认参数）。
    - sniper：读 `sniperHolderShare` 用 `_top20`（前 20 正净），分母 `_top20` 净和（非 totalSupply），creatorAddress 严格串相等豁免，`_sniperWallets.has(addr)` raw；名单 null→null；空 Set/无 holders→null（sum20=0）；有 holders 无命中→0；不 rounding。DB 加载条件 `chain='bsc' AND token_count >= 50`、id 游标分页 1000、重试 4 次。
12. **machine（`machine-wallets.json`，lowercase；fail-open 0）**
    - 写点 16.9：钱包段每行恰一次（直推/defer 同）；raw `has(walletAddr)`；`bnbAmount>0`；买正卖负入 `_machineFlowRing`；首尾裁剪仅头部 `ts<cutoff`。读 `machineNetBuy180`：now−180000 闭下界求和，4 位；名单空/未加载=0。
13. **dev（无名单；`createTxHash` + `_devWallets`）**
    - 写点 4.2.1 自买 tokens/钱包并入；`registerToken` creator 并入（T4a）。读 `devSelfBuySupplyPct`（÷totalSupply；缺 supply null；无 createTxHash 0）、`devHoldSupplyPct`（dev 集合正净合计 ÷ totalSupply；负净出局；缺 supply null）。写入不受尘/可靠价门（在 wallet 段，无 priceReliable 门；但 defer 时 wallet 段在 apply 后执行）。prune 复流两键从 0/creator 起。实测 A1–A12（11/11/9/10/0/…）。
14. **dump（大单钱包出货原料）**
    - 写点 4.2.9；定义见 §4.2.9；读两键；tie 地址升序；时间键随 now 走钟并钳 0；无块号回退到达序；单笔大买并列取最早链上序；卖少于 2 笔/在大买之前/新更大买后重新计数；`_dumpBest` 与 `_dumpScan` 等价、重扫仅在当前最佳失去资格。
15. **firstBigBuyer（首笔大买家 latch）**
    - 写点 4.2.6（write-once；`>=firstBigBuyerMinBnb=0.3`；需 `tokenAmount>0`、walletAddr、isBuy）；读 `firstBigBuyerHoldPct = 100 * _wn.get(b.wallet) / b.tokens`（2 位；可 >100/负；无 latch/null）；到达序敏感（§4.6）。
16. **smartInflow（涌入状态机）**
    - 写点：price段 B（直推，`!deferWallet`）或 wallet段 16.10（defer，`smartBotEligible`）恰一次；名单=`famous ∪ smartmoney`（**raw** match）；买入条件 `bnb >= inflowMinFirstBnb(0.05)`，卖出 `bnb>0`；`priceBnb>0` 且 blockNumber 非空；实体建/镜像合并/在场腿/链额帽/接力容差/首事件 write-once 均见 §4.4；卖仅扣 soldTok 不 eval；读 `smartInflowReady`（≤`inflowReadyHoldMs`=60000 为 1）。默认 `inflowPresenceMinRatio=0`（在场腿关闭=时间共现版）；显式 >0 才检查 prior 净持仓保留。
17. **gmgnEntry（停用服务投影，T116；5 键）**
    - 模块级 `_gmgnEntryOverrides` Map（静态 set/get/clear；见 §7）；默认无投影：checked 0 / present null / 三计数 null；`state='unknown'` 投影同未检查（checked 0/present null/计数 null；API 故障 fail-open 不误卖）；`entered`→1、`none`→0；三计数在 `_ge && _ge.state !== 'unknown'` 时原样透传（缺字段→undefined quirk §10.6 Q2）；回测零接线（恒默认）；仅持有 `state.tokenAddress` raw 查 map。
18. **bigBuyers（黄金坑大买家队列，0.19 BNB 主力档）**
    - 写点 4.2.8 入队（累计买 >=`bigBuyerCohortMinBnb`=0.19；write-once，`_buyerVolume` raw key；`>=` 含线）；入队即 `bigBuyersCount++` 且若 `_wn.get(addr)>_holderDustTokens` 则 `bigBuyersHeldDust++`；后续跨界 4.2.5 ±1；卖不清 count；`_holderDustTokens` 0 时退化 net>0；实证 0.19 入/0.189 不入；境界实测 §8 P10。

---

## 7. 停用服务 / 默认值投影（T4d 相关）

- **gmgnEntry（T116，默认关 `fourmemeWs.gmgnEntryCheck.enabled` 缺省 false）**：FA 层 5 键按 §5 #69–#73 投影；无 override 默认 `gmgnEntryChecked=0, gmgnEntryPresent=null, gmgnEntrySmartWallets=null, gmgnEntryWhaleWallets=null, gmgnEntryRenownedWallets=null`。回测零接线（`BacktestEngine` 无该链路，因子恒默认）。静态 API：`setGmgnEntryFactors(tokenAddress, snapshot)`（truthy token 才写，整包替换，返回 true/false）、`getGmgnEntryFactors`、`clearGmgnEntryFactors`（12166–12183）。该组「停用服务默认投影」必须保留键不缺。
- **freshWalletProfiles**：`setFreshWalletProfiles` 未调用 → `_freshProfilesInjected=false` → `_isFreshWallet` 恒 false → `freshWalletHoldPct` 发射 null（fail-closed，T4a 键）；注入 null/空也置 injected=true（值 0/null 而非 null）；加载器 `loadFreshWalletWinrates` 属引擎层（DB `gmgn_wallet_profiles`），失败 throw 拒启（引擎语义）；FA 不读 DB。
- **其它 T4d 键全部为现役策略/观察/停用类型引用键，默认值即 §1.1 空态表**（55 个 0 / 20 个 null）；不得因「服务停用/名单未加载/类型 inactive」删键或改 null/0 方向。T4d 不涉及 narrative/cheat/accountHealth 投影（T4h）。

---

## 8. 实测数值例与边界（Node 探针，零 DB 零网络）

> 探针方式：在仓库根执行 `node <<'EOF' … EOF`（或 `node -e '…'`）直接 require `src/services/FourMemeFactorAggregator.js`；固定 `T0=1700000000000`；`registerToken('0xt',{createdAtMs:T0,totalSupply:1e9,...})`；`mk(o)` 默认 `price_bnb=1e-6, price_usd=6e-4, bnb_amount=0.1, token_amount=1e6`；测试前后 `set*ForTest(null)` 复位名单。以下输出均来自这些探针（未手算）。

### 8.1 探针记录（命令摘要 → 实测输出）

- **P1 空态默认**：`const fa=new FA({}); fa.registerToken('0xt',{createdAtMs:1000000,totalSupply:1e9}); fa.buildFactorMap('0xt',1060000)` → 75 键全在场；**55 个 0 / 20 个 null**（列表见 §1.1）；`getFactorKeys()` 490 键，T4d 无缺。
- **P2 集中度基线（无名单）**：`supply=1e8`，买 w1=30M/1.1B、w2=20M/1.1B、w3=25M/1.1B、w4=15M/1.1B、w5=10M/1.1B（bnb=1.1），w5 卖 10M/0.5B，wSell 纯卖 5M/0.5B，无钱包买 50M/2B（block 递增，now=T0+20000）→
  `{"top1HolderCircPct":22.22222222222222,"top1HolderSupplyPct":30,"top2HolderCircPct":40.74074074074074,"top2HolderSupplyPct":55.00000000000001,"top3HolderShare":0.75,"top5HolderShare":0.9,"bigHolderPresent":4,"bigHolderShare":0.9,"bigHolderTotal":5,"counterpartyOverlapRate":0.16666666666666666,"counterpartyOverlapVolume":0.24615384615384617,"gmgnUserPct":0,"buyVolumeBnbExSybil":7.5,"devHoldSupplyPct":0,"devSelfBuySupplyPct":0}`；`_circTokens=135000000`；`_walletNetTokens=[["w1",30e6],["w2",20e6],["w3",25e6],["w4",15e6],["w5",0],["wSell",-5e6]]`（无钱包行不入 net）。
  - 说明：w5 buy 1.1 ≥ bigHolder 1.0 → total 5，净 0 不计 present → present 4；counterparty union 6（5 buyers + wSell），overlap 1（w5）→1/6；interVol=w5(1.1+0.5)=1.6；两趟 unionVol=w1..w4 各 1.1 + w5 1.6 + wSell 0.5 = 6.5 →1.6/6.5=0.246153846…；top3=30+25+20=75M/1e8=0.75；top5=90M（只 4 个正净，缺位=0）=0.9。
- **P3 无 supply（`totalSupply:0`）**：w1 买 30M/1.1B → `{"top1HolderCircPct":100,"top1HolderSupplyPct":null,"top2HolderSupplyPct":null,"top3HolderShare":null,"top5HolderShare":null,"bigHolderShare":null,"famousCopyWalletSupplyPct":0,"notoriousWalletSupplyPct":null,"devSelfBuySupplyPct":null,"devHoldSupplyPct":null}`——注意 `famousCopyWalletSupplyPct=0` vs `notoriousWalletSupplyPct=null`。
- **P4 大小写/early（famous）**：`famous={F1(lower)}`，大写 `FU` 买 0.3/1e6 于 T0+1000 → `{"earlyBnb":0.3,"earlyFam":0,"famousEarlyBuySharePct":0,"famousLifetimeBuyN":1,...}`（另探针含 smartBot/followers：`famousAny=null, famousBig=null, famousLifeBnb=0.5, famousLifeN=1, famousGrpBuy=null, smartAny=null, smartBig=null, smartLife=1, smartBotMap=[], followers=1, early=1, earlyFam=0, inflowEnts=0, sinceLastFamousAnyBuySec=null, sinceLastFamousBigBuySec=null, smartBotCount=0, famousEarlyBuySharePct=0`）。结论：`_famousAnyBuyLastAt`/big/near/flow/smartBot/inflow/earlyFam 大小写敏感 raw；lifetime/follow 不敏感。
- **P5 famousSellPend 到达序**（defer：价格段先收 buy@T0+3000、sell@T0+2000；`applyWalletTick` 两 tick 带 `price_accepted:true`，分别按 buy→sell / sell→buy）：
  - 先 buy 后 sell → `{"pend":1700000002000,"sec":3}`；
  - 先 sell 后 buy → `{"pend":null,"sec":null}`。
  - 另：sell@4000 后 build at +59999/+60000 → `recentFamousSellBnb=[0.1,0]`；buy ts==pend 清除（`pend:null`）；`sinceLast*` now<last 时 `-3`；`famousSellPendingSec` now<pend 钳 `0`。
- **P6 famous follow**：链序 famous@T0+1000 带 5 跟单（+200..+1000）、16 个 famous@T0+5000+i×3000 → `chain=5`；对抗序（famous@1000 先、16 个 famous 后、5 跟单最后到）→ `adv=0`；`lateAll`（16 famous + 5 跟单 + 旧 famous 最后）→ 5（靠建锚扫环看到已到行）。同 ts 先到 3 跟单后 famous → 3；pre 行（ts<famous）排除、same ts 计入、post 3000（窗内 2000? 实测 pre/same/post 结果 2：same ts 与 post ts+3000? 注意 probe 4 用 post ts=3000 相对 famous ts=1000 差 2000 计入）→ 2。
- **P7 smartInflow**：
  - 接力（SM@1000、FAM@200000、FAM@400000 各 0.1B/1e8Tok，价格 1.0/1.01/1.02e-9）→ `smartInflowReady` at offsets `[0, 59999, 60000, 60001]` = `[1,1,1,0]`；`_inflowEventAt=T0+400000`。
  - 镜像（SM@ts=1000 价 1e-9；W2@ts=1050 价 1.001e-9，同 block 100、同为 smart）：链序 → 两 key 共指实体 `ts=1700000001000, price=1e-9, amt=0.2, firstTok=2e8`；逆序 → 实体 `ts=1700000001050, price=1.001e-9, amt=0.2, firstTok=2e8`（首见者决定）。
  - 在场腿（`inflowPresenceMinRatio=0.05`）：前序买 1e8 卖 0.96e8（残 4%）→ 不触发；卖 0.95e8（残 5% 恰线）→ 触发；缺省 0 时 96% 清仓仍触发（时间共现版）。
  - 链额 6B 超帽（>5）不触发；恰 5B 触发；链尾距首实体 619s>600s → prior 不足 2 不触发；价断崖 0.98 < 0.9898 → 不触发；0.99≥0.9898 触发。
- **P8 behavior 组 quirk（dust famous）**：`famous={F1}, behavior={F1:'swing'}`，F1 买 bnb=0.001（不可靠）→ `{"grpBuyWallets":null,"grpPosNet":{"swing":10000000},"swingBuyN":0,"swingHold":0,"famousLifetimeBuyN":0,"famousHoldShare":100}`。
  - 正常（E1/P14 场景）：`swing BuyN1 BuyBnb0.5 HoldSharePct33.33 SinceBuySec8.5`；`scalper BuyN1 BuyBnb0.2 HoldSharePct22.22 SinceBuySec7.5`；`famousHoldSharePct55.56`；`famousLifetimeBuyBnb0.7/N2`；`famousParticipantWallets1`（notorious 重叠 w2）；`famousBuySharePct22.8`；`famousCopyWalletCircPct22.22222222222222`；`famousCopyWalletSupplyPct3`；`famousEarlyBuySharePct65.42`。
  - 组精度（C10/C11）：BuyBnb toFixed(4)、HoldSharePct toFixed(2)、SinceBuySec toFixed(1)；旧 3 参调用 `_noteFamousLifetimeBuy(st,F,0.01)` 不写 last（since null），随后带 ts 正常写。
- **P9 firstBigBuyer**：0.299 → null；0.3 但 tokenAmount=0 → null（外层 tokenAmount>0 门）；0.3 + 50M tokens → `{wallet:'wC',tokens:50000000}`、hold=100；卖 40M → hold=20；两笔 0.5/0.4 到达序反 → first 分别为 0xA/0xB（到达序敏感）。
- **P10 bigBuyers**：holderDust=0.015/1e-6=15000 tokens；A 买 0.19/20000 → count1 held1；卖 10000→净10000 held0；再卖 5000→净5000 held0；再买 0.01/20000→净20000>15000 held1 count1。0.189 不入队；`bigBuyerCohortMinBnb=0.2` 时 0.19 不入、+0.02=0.21 入（配合 `holderDustBnb=0.5`→dust 500k > 净 210k → held0）。G 段：0.15+0.30 → wB 先入队（count1 held1）→ wA 累计 0.25（count2 held2）→ wB 卖剩 1e7 跌破 15M（held1）→ wB 买回 1.1e8（held2）。乱序喂终态 count1 held1（同正序）。
- **P11 sweep / maxBlockBuyCircPct**：supply 1e8，block100 买 1.0B/12345678Tok，block101 买 8.0B/87654322Tok → `maxBlockBuyCircPct=87.7`（87.654322→round1）、`maxBlockBuyWallets=1`、`postSweepMedBlockBuyBnb=null`、`_circTokens=100000000`。E1（含 null-wallet block8 买 50M）→ `maxBlockBuyCircPct=0, maxBlockBuyWallets=1, postSweepMedBlockBuyBnb=0.15`（sweep=block1 0.5B，post 块 2/3/4/5/8 金额 [0.2,0.15,0.1,0.12,2.0] 升序 [0.1,0.12,0.15,0.2,2.0] 取 idx2=0.15）。
- **P12 smartBigPos（A3–A10）**：A3 `100/1`；A4 卖 40% → `60/1`；A5 卖超净负 → `0/1`；A6 回补 5e6（净 4e6）→ `4/1`；A9 A 2e7 清仓 + B 6e7 → `75/2`；A10 两笔均价（0.04/4e7 + 0.36/3.6e7，价 1e-6/1e-5）→ cur `bt=7.6e7, bb=0.4, pc=0.4` → `smartBigPosWallets=1, rem=100`；A11 `smartUnwindBigPosBnb=0.6` → 0.5B 仓 null；A12 prune+重注册 → 100。compaction probe：400 笔（i%3=2 卖 0.5e6 其余买 1e6，bnb 0.02/0，seq 5000+10i）→ `evs=142, base={net:215000000,pk:215000000,pc:4.300000000000003,bt:172000000,bb:3.4400000000000026}, cur={net:333500000,pk:333500000,pc:6.669999999999968,bt:267000000,bb:5.339999999999974}, lastSeq=8990`。seq：block1000 li7/9 → `lastSeq=10000000007/10000000009`；无 li→`10000000000`；无块→arrival seq=1。
- **P13 名单读门 vs 状态驱动（清空后）**：写后清空全部 roster，对比前后（§6.1 表）实测 `before` vs `after`：`smartBotCount 1→1; sniperHolderShare 90→null; maxCopy…90→null; famousCopyCirc 90→0; famousCopySupply 0.9→0; famousBuyShare 75→0; famousHoldShare 90→0; famousEarlyBuyShare 75→75; famousFollow 1→1; famousLifetimeN 1→1; famousSellPending 2→2; famousScalperBuyN 1→1; notoriousCirc/Supply 90/0.9→0/0; smartCopy 90→0; smartBigPosRemain 90→null, Wallets 1→0; smartLifetime 1→1; sinceLastSmart 3→3; recentSmartSell 0.1→0.1; machineNet 0.2→0.2; gmgnProfiled 50→50; cheatCrew 0.3/1→0/0; sybil 90→0; buyVolumeExSybil 0.1→0.4 (totalBuy); holdersExSybil 1→2`。
- **P14 E1 全名单基线**（supply 1e9；w1 路由买 0.5/30M；w2 买 0.2/20M；w3 0.15/25M；w4 0.1/15M；w5 0.12/10M 后卖 0.05/10M；wSell 纯卖 0.05/5M；无钱包买 2/50M；名单：famous{w1,w2}, behavior{w1 swing,w2 scalper}, notorious{w2}, smart{w1}, copy{w1,w3}, sybil{w1,w3}, cheatCrew{w4}, gmgnProfiled{w1}, machine{w1}, smartBot{w1,w2}, sniper{w1,w2}；now T0+9500）→ 完整输出见 §8.2 表（`famousFollowSlotMaxWallets=2`, `sniperHolderShare=55.55555555555556`, `gmgnUserPct=33.33`, `gmgnProfiledBuyerPct=20`, `bigBuyersCount=2/held=2`, `firstBigBuyerHoldPct=100`, `machineNetBuy180=0.5`, `sybilClusterHolderCircPct=40.7`, `sybil buyVolumeEx=2.42`, `famousEarly 65.42`, 等）；subset 23 键 Object.is 全等（P14b）。
- **P15 neededKeys 占位**（`_buildFactorMap(st, t, {neededKeys:new Set(['age','top2HolderSupplyPct'])})`，w1 买 0.5/30M 且 famous/behavior/copy/notorious/sybil/smart/cheatCrew 均激活）→ 输出样本（§5.5）：`top1HolderCircPct=0, top1HolderSupplyPct=0, top2HolderCircPct=100, top2HolderSupplyPct=3, top3Share=0.03, top5Share=0.03, maxCopy=null, famousCopyCirc=0, famousLifetimeN=1, famousEarly=100, firstBigBuyerHoldPct=100, bigBuyersCount=1, held=1, machineNetBuy180=0, buyVolumeBnbExSybil=0.5`。
- **P16 dump**：SAFUPILL 形状（0xf715 买 1.9702@blk101/li1/ms1000；0xf91a 买 4.0@blk101/li2/ms1000；0xf91a 卖 0.6166@blk103/ms1900；卖 0.7547@blk108/ms4200）→ now=T0+4800：`{"max":4,"sec":0.6,"firstBigBuyerHoldPct":100,"best":{"wallet":"0xf91a","mb":4,"lastSellTs":1700000004200}}`；now=T0+11000：`sec=6.8`。tie 等额（0xb 与 0xa 各 2.0 且各卖 2 笔）→ best=0xa（地址升序），正/倒序同；大买之前卖 2 笔→ null/0；只卖 1 笔→ null/0；等额同 wallet 再买 2.0（之前卖 2 笔）→ 锚留首笔，两卖仍算（2.0/相应秒）；单测 B2：不断刷新最大买 5 轮→4 次重扫；3 人严格更优顶替→0 次重扫。
- **P17 dev**：creationTx 自买 Dev 90M + Buddy 20M + Retail 30M（supply 1e9）→ `devSelfBuySupplyPct=11, devHoldSupplyPct=11`；Buddy 卖 20M → `11, 9`；dev 其他交易买 10M → `11, 10`；dev 全卖 → `11, 0`；无 createTxHash → self 0、hold 9%（creator 种子）；supply=0 → null/null；prune+重注册 → self 0、hold 1%（新买 10M）。
- **P18 其它名单精确值**：copy FLY 形状（5×10M 散户 + bf00 25M + mirror 22M + outsider 25M）→ `maxCopyWalletHolderCircPct=20.491803278688526`；sybil 乌龟（10×5M + 4×20M）→ `61.5`；notorious N1 3e8 + N2 2e8 + wX 5e8 → `{circ:50,supply:50}`；配 wX 1e8,supply 1e9 → circ 75/supply 30；cheatCrew 0.296+0.2491+0.0592 → `{bnb:0.6043,w:3}`；gmgn 用户 300 直连 + 100 路由 → 25，再 +250 路由 → 53.85；gmgnProfiled 画像 1/2→50、2/3→66.67、无买家 null、空/未加载 0；sniper top20（w0..w19 30..11M，sniper w1）→ `sniper=7.073170731707316`；smartBot：0.019 alone 0，0.019+0.001（0.001 不可靠不计）0，单笔 0.02 → 1；0.019+0.002 与 0.01+0.01 → 2。
- **P19 zone/near 边界（fourmeme 常量 P0=4496173469e-18，买 0.1 / 卖 0.1）**：`curVs` 实测 10→`nearBuys0 nearBnb0 zoneBuy0 zoneSell0`；10.01→`1/0.1/0.1/0.1`；40→`1/0.1/0.1/0.1`；40.01→`0/0/0.1/0.1`；60→`0/0/0.1/0.1`；60.01→`0/0/0/0`。
- **P20 路由/画像写点**：A 直连 100 tokens；B 路由买 50 → gmgnUserPct 33.33；清仓 B → 0；再清仓 A → 0（posTotal=0 有证据 0）；fallback（sender=null trader=router）把 25 tokens 记到 router 地址名下 → gmgnUserPct 42.86（=75/175→42.86），wB 清仓后 20（25/125）；`gmgnProfiledBuyerPct` 无买家 null、空/未加载 0。

### 8.2 E1 全量实测值（P14；供 fixture oracle 对照）

```
top1HolderCircPct=22.22222222222222  top1HolderSupplyPct=3  top2HolderCircPct=40.74074074074074  top2HolderSupplyPct=5.5
top3HolderShare=0.075  top5HolderShare=0.09  maxBlockBuyCircPct=0  maxBlockBuyWallets=1  postSweepMedBlockBuyBnb=0.15
bigHolderPresent=0 bigHolderShare=0 bigHolderTotal=0
counterpartyOverlapRate=0.16666666666666666 counterpartyOverlapVolume=0.14529914529914528
sniperHolderShare=55.55555555555556 smartBotCount=2 gmgnUserPct=33.33 gmgnProfiledBuyerPct=20 maxCopyWalletHolderCircPct=22.22222222222222
famousBuySharePct=22.8 famousCopyWalletCircPct=22.22222222222222 famousCopyWalletSupplyPct=3 famousEarlyBuySharePct=65.42 famousFollowSlotMaxWallets=2
famousHoldSharePct=55.56 famousLifetimeBuyBnb=0.7 famousLifetimeBuyN=2 famousParticipantWallets=1 recentFamousSellBnb=0
famousScalperBuyBnb=0.2 famousScalperBuyN=1 famousScalperHoldSharePct=22.22 famousScalperSinceBuySec=7.5
famousSwingBuyBnb=0.5 famousSwingBuyN=1 famousSwingHoldSharePct=33.33 famousSwingSinceBuySec=8.5
smartBigPosRemainPct=100 smartBigPosWallets=1 smartCopyWalletCircPct=22.22222222222222 smartLifetimeBuyN=1
sinceLastSmartAnyBuySec=8.5 sinceLastSmartBigBuySec=8.5 recentSmartSellBnb=0
notoriousWalletCircPct=14.814814814814813 notoriousWalletSupplyPct=2 cheatCrewBuyBnb=0.1 cheatCrewWallets=1
sybilClusterHolderCircPct=40.7 buyVolumeBnbExSybil=2.42 devHoldSupplyPct=0 devSelfBuySupplyPct=0
dumpingBuyerMaxBuyBnb=0 dumpingBuyerLastSellSec=null firstBigBuyerHoldPct=100 machineNetBuy180=0.5 smartInflowReady=0
bigBuyersCount=2 bigBuyersHeldDust=2 sinceLastFamousAnyBuySec=7.5 sinceLastFamousBigBuySec=7.5
（E1 另：_circTokens=135000000, totalBuyBnb=3.07, holders=4, buyVolumeBnb=3.07；famous 组 HoldSharePct 之和 33.33+22.22=55.55 ≈ famousHoldSharePct 55.56（2 位舍入差）；最大值块=block8 无钱包买 50M → maxBlockBuyCircPct=0 quirk）
```

### 8.3 可复现探针命令（节选；均在仓库根执行、零 DB/零网络）

```bash
# P1 空态默认 55 零 / 20 null
node <<'EOF'
const FA=require('./src/services/FourMemeFactorAggregator.js');
const keys=`top1HolderCircPct, top1HolderSupplyPct, top2HolderCircPct, top2HolderSupplyPct, top3HolderShare, top5HolderShare, maxBlockBuyCircPct, maxBlockBuyWallets, postSweepMedBlockBuyBnb, bigHolderPresent, bigHolderShare, bigHolderTotal, counterpartyOverlapRate, counterpartyOverlapVolume, sniperHolderShare, smartBotCount, gmgnUserPct, gmgnProfiledBuyerPct, maxCopyWalletHolderCircPct, famousBuySharePct, famousCopyWalletCircPct, famousCopyWalletSupplyPct, famousEarlyBuySharePct, famousFollowSlotMaxWallets, famousHoldSharePct, famousLifetimeBuyBnb, famousLifetimeBuyN, famousParticipantWallets, famousSellPendingSec, sinceLastFamousAnyBuySec, sinceLastFamousBigBuySec, recentFamousSellBnb, famousHolderBuyBnb, famousHolderBuyN, famousHolderHoldSharePct, famousHolderSinceBuySec, famousPartialBuyBnb, famousPartialBuyN, famousPartialHoldSharePct, famousPartialSinceBuySec, famousScalperBuyBnb, famousScalperBuyN, famousScalperHoldSharePct, famousScalperSinceBuySec, famousSwingBuyBnb, famousSwingBuyN, famousSwingHoldSharePct, famousSwingSinceBuySec, smartBigPosRemainPct, smartBigPosWallets, smartCopyWalletCircPct, smartLifetimeBuyN, sinceLastSmartAnyBuySec, sinceLastSmartBigBuySec, recentSmartSellBnb, notoriousWalletCircPct, notoriousWalletSupplyPct, cheatCrewBuyBnb, cheatCrewWallets, sybilClusterHolderCircPct, buyVolumeBnbExSybil, devHoldSupplyPct, devSelfBuySupplyPct, dumpingBuyerLastSellSec, dumpingBuyerMaxBuyBnb, firstBigBuyerHoldPct, machineNetBuy180, smartInflowReady, gmgnEntryChecked, gmgnEntryPresent, gmgnEntryRenownedWallets, gmgnEntrySmartWallets, gmgnEntryWhaleWallets, bigBuyersCount, bigBuyersHeldDust`.split(', ');
const fa=new FA({},{info(){},warn(){},error(){}}); fa.registerToken('0xt',{createdAtMs:1000000,totalSupply:1e9});
const f=fa.buildFactorMap('0xt',1060000);
console.log(keys.filter(k=>f[k]===0).length, keys.filter(k=>f[k]===null).length, keys.filter(k=>!(k in f)).length);
EOF
# 输出: 55 20 0

# P5 defer 到达序：buy@T+3000 / sell@T+2000（applyWalletTick 顺序）
node <<'EOF'
const FA=require('./src/services/FourMemeFactorAggregator.js');
const T0=1700000000000, F1='0xfamous000000000000000000000000000000000001';
for (const m of ['FamousCopyWallets','FamousBehaviorGroups','NotoriousWallets','SmartMoneyWallets']) FA['set'+m+'ForTest'](null);
FA.setFamousCopyWalletsForTest(new Set([F1]));
function run(order){ const fa=new FA({},{info(){},warn(){},error(){}}); fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9});
  const tBuy={token_address:'0xt',trade_type:'buy',sender_address:null,price_bnb:1e-6,price_usd:6e-4,bnb_amount:0.1,token_amount:1e6,block_number:1,timestamp:T0+3000,tx_hash:'0x1',log_index:1,price_outlier:false};
  const tSell={token_address:'0xt',trade_type:'sell',sender_address:null,price_bnb:1e-6,price_usd:6e-4,bnb_amount:0.1,token_amount:1e6,block_number:2,timestamp:T0+2000,tx_hash:'0x2',log_index:2,price_outlier:false};
  fa.processTick(tBuy,{deferWallet:true,emitFactors:false}); fa.processTick(tSell,{deferWallet:true,emitFactors:false});
  const awBuy={...tBuy,sender_address:F1,price_accepted:true}, awSell={...tSell,sender_address:F1,price_accepted:true};
  for (const t of (order==='buyfirst'?[awBuy,awSell]:[awSell,awBuy])) fa.applyWalletTick(t,{emitFactors:false});
  const f=fa.buildFactorMap('0xt',T0+5000); console.log(order, fa._states.get('0xt')._famousSellPendAt, f.famousSellPendingSec);
}
run('buyfirst'); run('sellfirst');
EOF
# 输出: buyfirst 1700000002000 3   /   sellfirst null null

# P6 follow 对对抗序（16 锚逐出 + 晚到跟单）
node <<'EOF'
const FA=require('./src/services/FourMemeFactorAggregator.js');
const T0=1700000000000, F1='0xfamous000000000000000000000000000000000001';
for (const m of ['SmartBotWallets','SniperWallets','CopyWallets','FamousCopyWallets','NotoriousWallets','SmartMoneyWallets','MachineWallets','GmgnProfiledWallets','CheatCrewWallets','SybilClusters','FamousBehaviorGroups']) FA['set'+m+'ForTest'](null);
FA.setFamousCopyWalletsForTest(new Set([F1]));
function run(evs){ const fa=new FA({},{info(){},warn(){},error(){}}); fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9});
  let b=0; for (const e of evs) fa.processTick({token_address:'0xt',trade_type:'buy',sender_address:e.w,price_bnb:1e-6,price_usd:6e-4,bnb_amount:0.1,token_amount:1e6,block_number:++b,timestamp:e.ts,tx_hash:'0x'+b,log_index:1,price_outlier:false});
  return fa.buildFactorMap('0xt',T0+300000).famousFollowSlotMaxWallets; }
const five=[1,2,3,4,5].map(i=>({w:'0xfol'+i,ts:T0+1000+i*200}));
const six=[...Array(16)].map((_,i)=>({w:F1,ts:T0+5000+i*3000}));
const oldF={w:F1,ts:T0+1000};
console.log('chain', run([oldF,...five,...six]), 'adv', run([oldF,...six,...five]), 'lateAll', run([...six,...five,oldF]));
EOF
# 输出: chain 5 adv 0 lateAll 5

# P16 dump（SAFUPILL 形状）
node <<'EOF'
const FA=require('./src/services/FourMemeFactorAggregator.js');
const T0=1700000000000, fa=new FA({},{info(){},warn(){},error(){}}); fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9});
let li=0; const mk=(o={})=>Object.assign({token_address:'0xt',trade_type:'buy',sender_address:null,price_bnb:1e-6,price_usd:6e-4,token_amount:1e6,tx_hash:'0x'+(++li),log_index:li,price_outlier:false},o);
fa.processTick(mk({sender_address:'0xf715',block_number:101,log_index:1,bnb_amount:1.9702,timestamp:T0+1000}));
fa.processTick(mk({sender_address:'0xf91a',block_number:101,log_index:2,bnb_amount:4.0,timestamp:T0+1000}));
fa.processTick(mk({sender_address:'0xf91a',trade_type:'sell',block_number:103,log_index:1,bnb_amount:0.6166,timestamp:T0+1900}));
fa.processTick(mk({sender_address:'0xf91a',trade_type:'sell',block_number:108,log_index:1,bnb_amount:0.7547,timestamp:T0+4200}));
for (const now of [T0+4800,T0+11000]) { const f=fa.buildFactorMap('0xt',now); console.log(now-T0, f.dumpingBuyerMaxBuyBnb, f.dumpingBuyerLastSellSec); }
EOF
# 输出: 4800 4 0.6   /   11000 4 6.8

# P15 neededKeys 全路径占位（示例）
node <<'EOF'
const FA=require('./src/services/FourMemeFactorAggregator.js');
const T0=1700000000000;
for (const m of ['SmartBotWallets','SniperWallets','CopyWallets','FamousCopyWallets','NotoriousWallets','SmartMoneyWallets','MachineWallets','GmgnProfiledWallets','CheatCrewWallets','SybilClusters','FamousBehaviorGroups']) FA['set'+m+'ForTest'](null);
FA.setFamousCopyWalletsForTest(new Set(['w1'])); FA.setFamousBehaviorGroupsForTest(new Map([['w1','swing']])); FA.setCopyWalletsForTest(new Set(['w1'])); FA.setNotoriousWalletsForTest(new Set(['w1'])); FA.setSybilClustersForTest(new Set(['w1'])); FA.setSmartMoneyWalletsForTest(new Set(['w1'])); FA.setCheatCrewWalletsForTest(new Set(['w1']));
const fa=new FA({},{info(){},warn(){},error(){}}); fa.registerToken('0xt',{createdAtMs:T0,totalSupply:1e9});
fa.processTick({token_address:'0xt',trade_type:'buy',sender_address:'w1',price_bnb:1e-6,price_usd:6e-4,bnb_amount:0.5,token_amount:30e6,block_number:1,timestamp:T0+1000,tx_hash:'0x1',log_index:1,price_outlier:false});
const f=fa._buildFactorMap(fa._states.get('0xt'),T0+2000,{neededKeys:new Set(['age','top2HolderSupplyPct'])});
console.log(JSON.stringify({top1Circ:f.top1HolderCircPct, top2Circ:f.top2HolderCircPct, top2Supply:f.top2HolderSupplyPct, top3Share:f.top3HolderShare, maxCopy:f.maxCopyWalletHolderCircPct, famousCopyCirc:f.famousCopyWalletCircPct, famousHoldShare:f.famousHoldSharePct, famousEarly:f.famousEarlyBuySharePct, firstBigBuyerHoldPct:f.firstBigBuyerHoldPct, machineNetBuy180:f.machineNetBuy180, buyVolumeBnbExSybil:f.buyVolumeBnbExSybil}));
EOF
# 输出: {"top1Circ":0,"top2Circ":100,"top2Supply":3,"top3Share":0.03,"maxCopy":null,"famousCopyCirc":0,"famousHoldShare":0,"famousEarly":100,"firstBigBuyerHoldPct":100,"machineNetBuy180":0,"buyVolumeBnbExSybil":0.5}
```

---

## 9. 测试锚（JS `_test_*.cjs`，段名 + 实测基线状态）

> 本地已逐个运行（零 DB 零网络；`node test/_test_<名>.cjs`）。**基线红**（与 T4d 语义无关的源码锁/注册表漂移；行为断言本身通过）已在备注标出，Rust 重放时只迁行为断言、源码锁改结构断言。所有测试文件在仓库基线 `093732b3` 下状态如下（2026-12-24 实测）。

| 测试文件 | T4d 段 / 关键断言 | 实测状态 / 重放说明 |
|---|---|---|
| `_test_famous_share_factors.cjs` | A 0 语义；B 公式（流量 vs 存量）；C 分母（负/零净不计）；D 大小写/两位小数/as-of；E 条件串；F 源码锁 | **21 通过 / 0 失败（rc=0）**；A–E 行为全重放；F 改结构断言 |
| `_test_famous_behavior_factors.cjs` | A1–A10 真名单加载/失败形状；B1–B5 schema 防线；C1–C12 组真值（含大写键域、旧 3 参、分母 posNet）；D 0 语义；E 两阶段恰一次；F 不改既有键；G 40 随机序列逐步参考；H 王杰克/币安先生案源帧；I 快照/源码锁 | **46 通过 / 1 失败（rc=1）**：仅 **I3 源码锁**红（`_walletNetTokens` 写点后位置正则，因后续代码演进）；A–H/I1/I2 行为全过。Rust 全行为重放 |
| `_test_famous_follow_slot.cjs` | A 未启用；B 闭窗 2000；C 跨窗 max + famous 自身不计；D 卖不计；E 乱序；F 大小写；G 探针；H 全生命周期单调；I 同块先到扫环；J 16 锚逐出 | **17/17 通过（rc=0）**；全行为重放（注意 E 简单乱序≠全收敛，§1.4 #7） |
| `_test_copy_wallet_roster_factors.cjs` | A FLY 现场；B null/空/miss；C 卖腿收缩；D 乱序 parity；E loader tmp 文件；F 探针/字面量；G 源码锁；H famousCopy 子集 | **34/34（rc=0）**；A–D/H 行为全重放；E 文件 loader 语义重放（Rust 临时目录）；F/G 结构断言 |
| `_test_sybil_cluster_factor.cjs` | A 乌龟案；B 边界；C 乱序；D loader 真产物；E 探针；F 源码锁；H 人气去簇 | **31/31（rc=0）**；A–D/H 全重放 |
| `_test_notorious_wallet.cjs` | A 未启用；B 合计 50；C 负净出局；D T91a 分母；E 大小写；F 探针；G T407 supply + subset 同值/G3/G4/G5 | **14/14（rc=0）** |
| `_test_cheat_crew_roster.cjs` | A 案源；B 卖不计；C 0 语义；D defer 恰一次；E 乱序；F 探针；G loader v3/v4；H 大小写；I 源码锁 | **17/17（rc=0）**；A–H 行为重放；I 结构 |
| `_test_gmgn_user_pct_factor.cjs` | 1 量加权；2 实时翻新 25→53.85；3 清仓；4 直连 0；5 恒维护；6 与 TPA `_gmgnShareStats` 对拍；7 探针；8 快照白名单 | **15/15（rc=0）**；5 行为段重放；8 结构 |
| `_test_gmgn_profiled_pct.cjs` | A 精确/去重/卖不入；B 无买家 null；C 空名单 0；D null 0；E COALESCE；F 乱序；G 探针；H 真 loader | **8/8（rc=0）**；H 文件载入可比对真实 roster sha；A–G 全行为 |
| `_test_gmgn_entry_check.cjs` | A service；B FA 五键投影（B1–B7）；C `_gmgnEntryScan`；D 源码 | **rc=0（全过）**；`gmgnEntry` 5 键投影段行为重放或归 T4h 集成（§10.6 Q1） |
| `_test_smart_inflow_factors.cjs` | A 三实体接力/ready 窗；B 镜像；C 判负（断崖/链额/窗/名单外/卖）；C2 在场腿 0 vs 0.05；D 首事件 write-once；F 探针；G 名单双缺失；H 源码 | **27/27（rc=0）**；A–D/G 行为重放 |
| `_test_smart_unwound_release.cjs` | A1–A12 FA 两键（含 nully/卖超/回补/恰线/均价/prune）；B 两阶段；C 不改既有；D 随机序列+压实 400；E 门层；F 配置；G 案源；H 源码 | **80 通过 / 1 失败（rc=1）**：仅 **H1 源码锁**红（写点位置锁）；A–D 全过。行为重放 |
| `_test_smart_money_trend_climb.cjs` | A8 启动防线键域（含 smartLifetimeBuyN）；其余类型/门层 | **31/31（rc=0）**；仅键域部分参考 |
| `_test_creator_reserve_retired.cjs` | A–E（top1/top2 纯池内口径、creator 预留不入、dev 自买只计一份） | **12/12（rc=0）**；A–C 行为重放（top1/top2 相关） |
| `_test_top2_holder_circ.cjs` | A 公式 60/100、40/73.33；B 巨鲸；C 口径分离；D 退化；E T91a；F 乱序；G 空窗；H 快照；I 源码；J 条件 | **24/24（rc=0）** |
| `_test_top_holder_supply.cjs` | A 公式 30/50；B 早期 3/5；C 不变量；D 分母；E 退化；F 乱序；G null/空窗/探针；H 快照；I 源码 | **20/20（rc=0）** |
| `_test_dev_unwound_arm.cjs` | A1–A13 dev 两键；B 两阶段；C 有序/乱序/不改既有；D–G 门/臂/源码 | **48/48（rc=0）**；A–C 行为重放 |
| `_test_wallet_net_single_pass.cjs` | A 随机 400 组 top3/5/gmgnUser/sniper；B 门矩阵；C >20 截断/浮点；D 源码 | **11/11（rc=0）**；A–C 行为重放 |
| `_test_k_group_no_materialize.cjs` | A 随机 500 组对拍；B 退化（0/0、1/1、零卖）；C 键集不变式；D 迭代序 | **12/12（rc=0）**；A–B/D 行为重放（C 结构） |
| `_test_golden_pit_factors.cjs` | A ath；B 大买家两键（0.19 恰线/0.189 不入/参数覆盖/held 尘线）；C 乱序；D 探针 | **14/14（rc=0）**；B–D 重放 |
| `_test_mm_big_buyer_dumping_arm.cjs` | A 纯函数；B FA 两键（B1–B12：AI/SAFUPILL/卖序/无块号/等额/时间钳/两钱包同指）；C 联动；D 展示/透传 | **26/26（rc=0）**；B 全行为重放 |
| `_test_fa_factor_map_hot_path.cjs` | A 字面量展开性能反证；B1 150 随机序列×直推/两阶段/4 乱序逐键+指针≡全量重扫；B2 重扫次数 0/4/0；B3 等额地址升序；B4 无块号 | **7/7（rc=0）**；B1–B4 重放（性能段 A 只保留结构说明） |
| `_test_circ_denominator_cap.cjs` | A 孙权 >100；B 正常 bit；C 负净；D 全清仓；E 恒等 ≤100；F 乱序；G 源码 | **19/19（rc=0）**；T4d 重放 top1/top2/bundle 分母部分（A–D/F），E 含 bundle/even 归 T4e |
| `_test_fa_deferred_wallet_feeding.cjs` | [1]–[8]（含 [2] GMGN 路由票 holders、[3] 两段幂等、[4] 终态一致、[5] fail-loud、[7] 双 emit） | **49/49（rc=0）**；T4d 相关 [1]–[5]/[7] 重放 |
| `_test_fourmeme_fa_factors.cjs` | `scenarioKOverlap`、`scenarioConcentration`、`scenarioBigHolder`、`scenarioListFactors`、`scenarioFactorKeys` 等 | **42/42（rc=0）**；T4d 相关场景重放；基线回归依赖 `git show 7cbbdee`（Rust fixture 不得依赖历史 commit） |
| `_test_mm_pure_pair_arm.cjs` | B8 乱序形状（块表订单无关；引用 top1/walletNet） | **37/37（rc=0）**；只作 T4e 关联参考 |
| `_test_mm_small_bundle_share_high_arm.cjs` | 小额多钱包块（top1HolderCircPct 钥匙） | **16/16（rc=0）**；非 T4d 行为主体 |
| `_test_high_hold_retail.cjs` | A 段含 famousLifetimeBuyN 等键帧 | **48/48（rc=0）**；非 T4d 行为主体 |
| `_test_quiet_hold_low_turnover_type.cjs` | 类型/门层 | **17/17（rc=0）**；非 T4d |
| `_test_fa_wallet_denomination.cjs` | wallet 口径/denomination | **62/62（rc=0）**；非 T4d 主体 |
| **基线红（注册表/臂漂移，非 T4d 实现）** | `_test_mm_famous_heavy_arm.cjs` **9 过 / 5 败**（B1/B2/B3/C1/C3：臂已停用/版本 FP114/PT224/门码总数；现役=FP183/PT333）；`_test_mm_machine_net_buy_heavy_arm.cjs` **5 过 / 2 败**（B1 激活面/D1）；`_test_mm_thin_main_blocks_arm.cjs` **8 过 / 4 败**（A1/B1/C1/C3 注册表/源码锁） | 均非 T4d 因子公式问题；Rust 不重放这些臂注册断言 |

> 与 T4a/T4b/T4c 既有锚的关系：`_test_circ_denominator_cap` 的 top1/top2/bundle/even 键在 T4a 已声明归 T4d/T4e；`_test_fa_wallet_denomination` 含 `top3HolderShare/top5HolderShare/bigHolder*/sniperHolderShare/gmgnUserPct` 键视作口径回归，T4d 重放其取值断言即可；T4a/T4b/T4c 已重放的场景不得因 T4d 改动回归（T4a 27 fixtures 不回退，T4d 新增不得改 T4a 38 键既有取值）。

---

## 10. 对拍 fixture、harness、Rust 结构与验收

### 10.1 Fixture 录制（沿用 T4a schema §9.1 / T4b §8.1 / T4c §9.1 编码协议）

- 目录：`rust/fixtures/fa/t4d/`（小 fixture 进 git）；建议 `scripts/rust-parity/record-fa-t4d-fixtures.cjs` + `fa-t4d-fixture-harness.cjs`（或给 T4a harness 增加 slice/projection 配置，推荐统一参数化）。
- 顶层元数据：`fixtureId, slice:"M1-T4d", schemaVersion:1, baselineCommit:"093732b3", config, clock.nowMs, shared, rosters/ops, expect`；`projection:{sliceKeys, sliceKeyCount:75, sliceKeySha256:"5d975f90de513a000ca92c94e39ace191b724db36e50a43264a7475356d462dc", fullFactorsProjected:false}`；`sourceSha256`（FA `46a010ca…`, launch-price `c15c8272…`, aggregator-routers `b0623277…`）；`rosterSha256`（§3.3 表 9 文件；或 fixture 内嵌小名单哈希）。
- 投影规则：75 键全部 `hasOwnProperty` 断言（完整路径必在场；subset 路径按请求键集）；期望由 JS 运行产生（禁手写）；Date.now 固定；非有限值 `$jsNumber`；`-0` 用 `$jsNumber:"-0"`；缺失 vs null 严格（gmgnEntry 缺字段 quirk 按 §10.6 Q2 处理）。
- 事件期望：`events` 记录每次 emit `{instance,name,tokenAddress,tick:{token_address,trade_type,price_bnb,price_usd,block_number,timestamp,tx_hash,log_index},factors 投影}`；defer 两段各一条。

### 10.2 必含 fixture 清单

| fixture id | 场景 | 关键断言 / 覆盖 |
|---|---|---|
| `fa-t4d-default-001` | 仅 registerToken(createdAtMs=T0,totalSupply=1e9) 后 `buildFactorMap(T0+60000)`；`getTokenState` 空态；`getFactorKeys` | 75 键全在场；55 零 / 20 null 逐键（§1.1 精确清单）；state T4d 字段初值；getFactorKeys JS490/sha 记录 & Rust 期望 T4a+T4b+T4c+T4d=298 键排序 `$jsSet` |
| `fa-t4d-concentration-001` | P2 场景（5+1 钱包、纯卖、无钱包买、卖后交叉）；top20=21+ 钱包截断；等值 tie；负净；creator 豁免 | #1–#18 精确（§8 P2 及 P18）；`top1/2Circ/Supply/top3/5Share/bigHolder*/counterparty*/sniperHolderShare/gmgnUserPct/gmgnProfiledBuyerPct/smartBotCount`；`_circTokens`、`_walletNetTokens` 序；21+ 钱包 top20 截断（top3/5 值、对象序）；`sniper` 空 Set/无 holders/null |
| `fa-t4d-no-supply-001` | supply=0 + 各名单激活；对比 supply>0 | `top1/2Supply=null, top3/5Share=null, bigHolderShare=null, famousCopySupply=0, notoriousSupply=null, dev*=null` vs 有 supply 值；`famousCopySupply` 缺 supply=0 不 null |
| `fa-t4d-sweep-001` | `_blockBuyWalletsAll`/`_blockBuyBnbAll`、`_maxBuyBlockWallets` 通过真实 tick 或 patch；P11/E1；tie 三键（钱包数/金额/块号）；post 空/负 b/单值/偶/奇；无钱包块 | #7–#9；`maxBlockBuyCircPct` 舍入 87.7、空钱包块 0 quirk、`sweep` tie、`postSweepMed` null/0.15/0.2；全量 `_bundleClusterFactors` 路径与 neededKeys 内联/ subset 三路径同值 |
| `fa-t4d-rosters-loader-001` | 真实 9 文件 + behavior 文件 loaders；fsStub 缺失/损坏/schema 错（每 loader）；sybil main 缺失不读 manual；manual 坏；smartmoney 无 sources/无 smartmoney；cheatCrew 非法元素/空串；set*ForTest 归一/空/null；二次调用幂等；失败后重试；fresh profiles 注入（null/空/NaN/Infinity/大写/空串） | §3.3 全表；loader 返回值/异常/Set contents；famous behavior `unknown`/名单外键 warn skip/分组 id 非法 throw；真名单 sha 校验（fixture-index 登记） |
| `fa-t4d-rosters-filter-001` | P13 清空名单前后；E1 全名单激活；各名单 null/空/无命中；大写钱包/大写名单（§2.6 每行）；exNotorious 写时快照 | §6.1 读门 vs 状态驱动逐键 before/after；`gmgnProfiled` raw；`smartBot/sniper` raw；`machine` raw；`inflow` raw；`copy/famous/notorious/cheatCrew/sybil` lowercase 读 |
| `fa-t4d-famous-001` | P19 near/zone 边界；flow（0.09 大买边界、any、pend/clear/同 ts/单调、sell 事件 64 裁剪、window +59999/+60000）；follow（闭窗 2s、同 ts/prescan、16 锚 evict、5 预跟单 max 不回退、简单乱序 E）；early 10s 边界/大写 quirk；E1/P4/P6/P13 | #19–#48 全键；`famousSellPendingSec=-/-neg/0`；`recentFamousSellBnb` 4 位；`famous*SinceBuySec` 1 位/负；组精度（4/2/1）；空组/未加载/`_famousGrpPosNet` orphan（P8） |
| `fa-t4d-smart-001` | smartFlow 0.02 边界/any/sell 窗；smartBigPos A1–A12（含 prune、factorParams 覆盖、均价 pc、恰线、卖超）；compaction 400/late-in-tail/late-beyond-tail；seq 三形态（块+li/无 li/无块）；E1/P12 | #49–#55；`smartBigPosRemainPct/Wallets`；`sinceLastSmart*`；`recentSmartSellBnb`；state `_smartPosPeak` 全字段；P13 读门 |
| `fa-t4d-inflow-001` | P7 接力/镜像/在场腿 0 vs 0.05/链额 5 边界/窗 600s/价容差 0.98/0.99/名单外/卖不 eval/price=0 卖/首事件 write-once/ready 60000 边界/镜像共享引用后续卖；大写钱包；两阶段 | #68 与 `_inflowEntities/_inflowEventAt`；共享引用（卖后两 key soldTok 同步）；乱序首见者差异；`_isInflowWallet` raw |
| `fa-t4d-machine-001` | machineNetBuy180 0.2/180000 闭边界/卖负/裁剪 240s/名单 raw/大小写 | #67；state `_machineFlowRing` |
| `fa-t4d-dump-001` | P16 全部；rand 150 序列 direct/two-phase/4 乱序（对齐 `_test_fa_factor_map_hot_path` B1–B4）；`_dumpScan/_dumpTouch` 重扫计数 | #64–#65；`_dumpBest` 指针≡全量重扫；tie 地址升序；等额最早 seq；无块号到达序；now<lastSellTs 钳 0 |
| `fa-t4d-misc-001` | dev P17 全分支；firstBigBuyer P9；bigBuyers P10；notorious/cheatCrew/copy/famousCopy/sybil/gmgn/sniper/smartBot/gmgnProfiled P18；gmgnEntry 投影（if T4d owns） | #56–#75 精确 + §8 数值 |
| `fa-t4d-case-001` | §2.6 大小写矩阵每一条（大写/混合 wallet 对每名单/写点/读点） | 全部相关键；防止实现者「顺手 lowercase」 |
| `fa-t4d-defer-order-001` | 同事件集：直推 vs defer 同链序（全键差集：应为空，除 §2.5 记录的 near/zone 边界锚差异按 JS 实测）；defer `price_accepted:false`（列出缺失键）；乱序 apply 排列（收敛键组/非收敛键组按 §4.6 分别断言，严禁对非收敛键断言跨序相等）；双 emit 形状/时刻 | 75 键；events 两条/顺序；§4.6 分类 |
| `fa-t4d-params-001` | 覆盖全部 18 项 T4d factorParams（含 0/负/极大/缺省合并）：`bigHolderMinCumBuyBnb, smartBotMinBuyBnb, famousBigBuyBnb, bigBuyerCohortMinBnb, famousSellWinMs, smartBigBuyBnb, smartSellWinMs, smartUnwindBigPosBnb, inflowMinFirstBnb, inflowWindowMs, inflowPriceTol, inflowMaxChainBnb, inflowReadyHoldMs, inflowMirrorAmtTol, inflowPresenceMinRatio, machineFlowWinMs, machineFlowMarginMs, firstBigBuyerMinBnb`（+ T4a `holderDustBnb`, `slowDevAvgWinMs`, `minPriceUpdateBnb`） | 各相关键随参数变化；参数合并规则（T4a 构造浅合并） |
| `fa-t4d-prune-multi-001` | prune 删 state 后复流（dev/smartPos/famousGrp/inflow/dump/wallet 全部从空起）＋引实例级 Map 保留；两实例共享 roster/fresh + 各自 state 隔离 | P17 A12、smartBigPos A12；`newFa` 双实例同票互不串扰；`resetShared` 只清共享面 |
| `fa-t4d-subset-001` | 23 fast 键 `buildTriggerFactorMap(needKeys)` vs full Object.is；full path `opts.neededKeys` 占位/副作用（P15）；请求 fast 外 T4d 键回落满路径 | §5.5；23 键集合 sha；返回键数 23；P15 关键值 |
| `fa-t4d-random-001..N` | 确定性 PRNG 200–500 tick：随机名单子集（含空/null/大小写/behavior/notorious 重叠）、随机 factorParams、direct/defer+乱序、block/li 缺失、尘/不可靠/outlier/chainLate、多钱包/清仓/重复买、随机 patchTokenState（种子 `_blockBuyWalletsAll/_blockBuyBnbAll/_maxBuyBlockWallets/_smartPosPeak/_famousGrp*` 等） | 每检查点 75 键（按 §4.6 分类断言）；收敛键精确/容差；非收敛键逐路径录制；JS oracle 录制 |
| `fa-t4d-large-001`（可选 182） | 真实窗口 1–2 token 全量 tick + 真实 9 roster/behavior/fresh 注入（链上序 + 随机回推） | 75 键每检查点；大文件不进 git，登记 `fixture-index.json`（182 路径+sha256） |

### 10.3 Harness 可执行改动清单（T4a harness `scripts/rust-parity/fa-t4a-fixture-harness.cjs` 参数化）

1. **键/投影**：新增 `T4D_KEYS`（75，顺序 §1.1）+ `T4D_KEY_HASH` 校验 `5d975f…`；`projectFactors` 支持 `projection.slice` 参数（`t4a`/`t4b`/`t4c`/`t4d`/组合如 `t4a+t4b+t4c+t4d`）；T4d 投影断言 75 键全 `hasOwnProperty`；`getFactorKeys` 期望参数化（T4d 后 298 = 275 literal + 23 渐进；full JS oracle 仍 490/sha）；移除硬编码 `expectedSorted.length !== 61`（L450–456）为按 slice 计算（QA T4b B3 已指出）。
2. **状态白名单 `ALL_STATE_FIELDS` 扩展**（供 `getTokenState`/`patchTokenState`；Map/Set 用 `$jsMap`/`$jsSet`）：`_devWallets, _earlyBuyBnb, _earlyFamousBuyBnb, _walletRoutedBuyBnb, _smartBotBuyBnb, _bigBuyerCohort, bigBuyersCount, bigBuyersHeldDust, _gmgnBuyerSeen, _gmgnBuyerProfiled, _walletDump, _dumpArrivalSeq, _dumpBest, _famousNearLaunchBuys, _famousNearLaunchBuyBnb, _famousLaunchZoneBuyBnb, _famousLaunchZoneSellBnb, _famousBigBuyLastAt, _famousAnyBuyLastAt, _famousSellEvents, _famousSellPendAt, _famousFollowMaxWallets, _famousFollowAnchors, _famousLifetimeBuyBnb, _famousLifetimeBuyWallets, _famousBuyWalletsExNotorious, _famousGrpBuyWallets, _famousGrpBuyBnb, _famousGrpLastBuyAt, _famousGrpPosNet, _smartLifetimeBuyWallets, _smartPosPeak, _smartPosArrivalSeq, _smartBigBuyLastAt, _smartSellEvents, _smartAnyBuyLastAt, _machineFlowRing, _inflowEntities, _inflowEventAt, _firstBigBuyer, _slowDevBuyRing, _maxBuyBlockWallets, _blockBuyWalletsAll, _blockBuyBnbAll, _maxBlockBuyTokens, _maxBlockBuyBlk`；`_inflowEntities` 快照编码按 §3.5（共享实体快照重复值，不要求 patch 还原共享；patch 用 `callNoteSmartInflow` 建）。
3. **ops 新增/完善**：
   - 名单注入：现有 `setSmartBotWalletsForTest`/`setSniperWalletsForTest`/`setCopyWalletsForTest`/`setFamousCopyWalletsForTest`/`setFamousBehaviorGroupsForTest`/`setNotoriousWalletsForTest`/`setSmartMoneyWalletsForTest`/`setMachineWalletsForTest`/`setGmgnProfiledWalletsForTest`/`setCheatCrewWalletsForTest` + 补 `setSybilClustersForTest`（ROSTER_SETTERS 表也补 sybil）；`setFreshWalletProfiles` 现有（确认支持 null/空/非数值/Infinity `$jsNumber`）。
   - `callLoader {which, pathOverride?, expectId}` → 调 static `load*` 并返回 `{isNull, kind:'Set'|'Map', size, entries/sorted:...}`；支持 `fsStub` op：按目标文件 basename 注入 `{kind:'enoent'|'corrupt'|'json', data}`（替换 `fs.readFileSync` 仅该路径，finally 还原；参考 famous_behavior A5–A9 测试模式）；`callParseFamousBehaviorSection {raw, famousWallets, expectId}` 纯函数。
   - 直接 helper 调用 ops（用于边界/单测语义）：
     `callDumpScan {token, expectId}`、`callDumpTouch {token, addr, expectId}`、`callNoteSmartPosition {token, wallet, isBuy, bnbAmount, tokenAmount, seq}`、
     `callNoteSmartInflow {token, wallet, priceBnb, bnbAmount, tokenAmount, ts, blockNumber, isBuy}`、
     `callNoteFollowCrowd {token, wallet, isBuy, ts}`、`callNoteFamousFlow {token, isBuy, bnbAmount, ts}`、
     `callNoteFamousLifetimeBuy {token, wallet, bnbAmount, ts?}`（支持 2 参/3 参缺 ts 变体；fixture 用 `$jsUndefined` 区分）,
     `callNoteFamousLaunchZoneFlow {token, priceBnb, isBuy, bnbAmount}`、`callCountFamousNearLaunchBuy {token, priceBnb, bnbAmount}`、
     `callSweepBlockStats {walletsByBlk, bnbByBlk, expectId}`、`callIsInflowWallet {wallet, expectId}`、`callIsFreshWallet {wallet, expectId}`、
     `callEvalInflowEvent {token}`、`callSmartPosStep {cur, evs, from, to}`/`callSmartPosReplay {p}`。
   - gmgnEntry（若 T4d 落 API）：`setGmgnEntryFactors {token, snapshot}` / `clearGmgnEntryFactors {token}` / `getGmgnEntryFactors {token, expectId}`（或静态 shared 注入 op）。
   - `patchTokenState` 扩展：支持上述白名单字段，嵌套类型编码规则：`_walletDump` `$jsMap` 或对象（值 `{mb,ms,s1,s2}`；`ms:-Infinity` 用 `$jsNumber:"-Infinity"`）；`_smartPosPeak` `$jsMap`（值 `{base,cur,evs,lastSeq}`，`lastSeq` 可 `$jsNumber:"-Infinity"`）；`_famousFollowAnchors` 数组 `{ts,set:$jsSet}`；`_famousGrp*` 对象/`$jsMap`；`_inflowEntities` `$jsMap`（值实体）；`_dumpBest` object|null；数组事件普通 JSON 数字/对象（`$jsNumber` 支持）。
4. **events/结果**：沿用 T4a 记录；defer 测试的 events 顺序与每段 `factors` 投影；`getFactorKeys` slice 参数；`getStats`（`walletDeferredApplied` 等）。
5. **metadata**：fixture 顶层记录 `rosterSha256`（可用真实文件路径/内嵌名单哈希）；`projection`/`sourceSha256`；`baselineCommit`。

### 10.4 Rust 模块结构建议（`richer-fa` 扁平模块；与 T4a/T4b/T4c 兼容）

> 现有 T4a 扁平模块：`src/{lib,config,state,shared,types,util,encode,lifecycle,prefilter,flap_p0,process_tick,wallet,factor_map}.rs`。T4d 不新建第二份 `TokenState`/常量；按下列扁平模块追加，接线到现有槽位（若 T4b/T4c 模块尚未落盘，T4d 仍可经 fixture 独立验收，集成时合入同一 `factor_map.rs`/`wallet.rs`/`process_tick.rs`）。

```
src/
  rosters.rs        # 9 文件纯解析/加载 + set*_for_test 归一语义 + RosterError（精确 message）；
                    #   DB loader（smartBot/sniper）契约文档/解析行辅助（查询归 config/engine 层）；
                    #   parse_famous_behavior_section；load_fresh_profiles 归引擎层（本 crate 只有注入）
  dump.rs           # _dumpQualOf/_dumpBetter/_dumpScan/_dumpTouch + dumpingBuyer* 读取辅助
  famous.rs         # _countFamousNearLaunchBuy/_noteFollowCrowd/_noteFamousLifetimeBuy/_noteSmartLifetimeBuy/
                    #   _noteFamousFlow/_famousSellWindowBnb/_noteFamousLaunchZoneFlow + famous* 读取辅助
  smart.rs          # _noteSmartPosition/_smartPosStep/_smartPosReplay/_noteSmartFlow/_smartSellWindowBnb
                    #   + smartBigPos 读取辅助
  inflow.rs         # _isInflowWallet/_noteSmartInflow/_evalInflowEvent + smartInflowReady
  concentration.rs  # circ_den、top20 单趟、sniper、bigHolder、counterparty、roster 扫描族、
                    #   sweep_block_stats、max_block_buy_circ_pct、sybil_stats、dump?（dump 单独）
  t4d_factors.rs    # 75 键发射编排（full / neededKeys 占位 / subset 23 键）；供 factor_map.rs 调用
  tests/fa_t4d_*.rs # 单元 + fixture 驱动测试
```

- **既有文件修改点**：
  - `state.rs`：把 §3.1 的 T4d 占位 `Value` 替换为强类型子结构（可放 `types.rs`）：`WalletDumpRec/DumpSell/DumpBest`、`FollowAnchor`、`SmartPosPeak/SmartPosState/SmartPosEv`、`InflowEntity`（+ arena map）、`FirstBigBuyer`、`SlowDevBuyEv`、`SellEvent`、`MachineFlowEv`；`_famousGrp*` `Option<IndexMap<...>>`；`_walletDump` `IndexMap<String,WalletDumpRec>`；`_smartPosPeak` `IndexMap<String,SmartPosPeak>`；保持字段名/初值/encode 兼容（T4a 27 fixtures 不回退）。`_inflowEntities` 用 arena 或 `Rc<RefCell<InflowEntity>>` 保共享引用（§3.5）。
  - `shared.rs`：确认 11 名单槽位与 setter 语义（T4a 已有）；`gmgn_entry_overrides` 读出接口；`reset_for_test` 覆盖；`set_smart_bot/sniper` 保持原样（不 lowercase），其余 lowercase；`set_famous_behavior_groups_for_test` 返回当前值语义（undefined/null 区分见 §10.6 Q8）。
  - `wallet.rs`：按 §4.1 在现有 `apply_wallet_aggregation` 的 T4a 步骤之间插入 T4d 槽位（dev/slowDev/smartPos/famousGrp/bigBuyersHeldDust/firstBigBuyer/routed/K组追加/dump/defer 补跑/follow）；保留 T4e/T4f/T4g/T4b/T4c 槽位（调用或留 hook；不得重排顺序）。
  - `process_tick.rs`：按 §4.3 插入 price 段 T4d 写点（A 在 2575–2594；B 在 outlier 前 2680–2693；C–G 在 `price_reliable` 块内 `_minRelPriceBnb` 更新之后、`_relPriceTrend.push` 之后）；保留其它切片槽位顺序。
  - `factor_map.rs`：按 §5 读点顺序接入 T4d 75 键；`circDen`/top20 单趟、roster 扫描、sweep、dump、groups 等共享 helper；`neededKeys` 占位语义与 subset 23 键契约；完整路径 `maxBlockBuyCircPct` 可先调用 T4d helper（T4e `_bundleClusterFactors` 落地后共用）；`holdersExSybil` 改用 `sybil_stats` 的 `active` 门（§1.4 #5）。
  - `types.rs`：`pub const T4D_KEYS: [&str;75]`；建议 `FactorValue` 无需新变体（本片全 Number/Null；counts 用 Number f64 输出，与 JS 数字一致；若内部 i64 输出转 f64）。`GRADUAL_KEYS` 不变。
  - `encode.rs`：扩展 `ALL_STATE_FIELDS`/patch/snapshot 支持 §10.3.2 全部 T4d 字段及嵌套编码（`$jsMap/$jsSet/$jsNumber/$jsUndefined`）；`-Infinity` 编码 `$jsNumber:"-Infinity"`；共享实体按重复值编码；`getTokenState` 快照顺序/形状与 JS 一致（如 `_famousGrpBuyWallets` 为对象或 `$jsMap` 需与 T4a codec 约定一致并锁定）。
  - `lib.rs`：导出 `rosters` 等模块与 `T4D_KEYS`；`FactorAggregator` 无新增实例字段（T4d 全 state/shared）；提供测试/引擎用静态调用等价物（loaders、gmgnEntry API 归属见 Q1）。
  - `Cargo.toml`：不新增依赖（`serde/serde_json` + `richer-core`；`indexmap` 已有；文件读取 `std::fs`；JSON 解析用 serde_json 或 `richer-core` 既有 JSON 工具——Rust 解析须复刻 JS `JSON.parse` 的 schema 判定/错误消息，测试锁定关键 message 片段）。
- **数值**：全部 f64；舍入严格用 `richer_core::jsnum`：`to_fixed(n)`+`parse_float`（parseFloat/Number(toFixed) 语义）、`round(x*10)/10` 用 `jsnum::round`（JS Math.round 向 +∞ 取半，非 f64::round）；`*1e4` 同理；`to_precision` 不用于 T4d。**禁止** `format!`/`f64::round` 替代。地址比较/字典序用 Rust `String` 字节序？⚠ JS 字符串 `<` 是 UTF-16 code unit 字典序——地址均为 ASCII（0x/hex/小写/大写字母），UTF-8 字节序与 UTF-16 code unit 序对 ASCII 相同（大写 < 小写，数字 < 字母）；若 fixture 含非 ASCII 钱包地址（不应有）须按 JS UTF-16 比较。建议用 `richer_core` 的 js string 比较或对 ASCII 保证。
- **集合**：IndexMap/IndexSet 保序；稳定排序用 `sort_by`（Rust `slice::sort_by` 稳定）用于 `_smartPosPeak.evs` 与 `_evalInflowEvent`（按 ts）；`sort_by` 比较返回 Ordering，等值保原序。
- **禁止**：库内 `SystemTime::now`/网络/DB；loader 仅 `std::fs::read_to_string` + 解析；DB 查询与 `loadFreshWalletWinrates` 在 config/engine 层。

### 10.5 验收清单（T4d）

1. `cargo test -p richer-fa --workspace` 全绿、零警告；零 DB/零网络；无系统钟（除测试显式 now）；数值输出无 `format!`/`f64::round()` 替代 jsnum。
2. **键数/哈希**：§1.1 75 键 sha 复核 `5d975f90de513a000ca92c94e39ace191b724db36e50a43264a7475356d462dc`；空态 75 键全在场且 55 零/20 null；成熟 fixture 全键非缺；`get_factor_keys` 空实例 T4a+T4b+T4c+T4d+23 = 298 键排序 `$jsSet`（JS oracle 490/sha）；subset 23 键集合与 sha 锁定。
3. **JS↔Rust 对拍**：§10.2 全部 fixture 经 `compare.cjs` PASS（非浮点逐位、浮点 ≤1e-9、舍入键精确十进制、缺失≠null、events 顺序/全字段）；`fa-t4d-default-001`、`fa-t4d-inflow-001`、`fa-t4d-dump-001`、`fa-t4d-rosters-loader-001`、`fa-t4d-defer-order-001` 必过。
4. **现有 JS 行为 oracle 重放**：§9 全表 T4d 行为段通过（源码锁改 Rust 结构断言；基线红项见 §9 备注，不误判）；`_test_fourmeme_fa_factors` 行为场景通过且不依赖 `git show`。
5. **列表/公式精确单测**：
   - 集中度单趟（top20 严格 `<` 稳定插入、等值 tie、>20 截断、nA..nE 缺位 0；`_posNetSum` 序无关但保序；`counterparty` 两趟含 buyer 先加；`sniper` creator 豁免/空/null；`bigHolder` 阈值/严格 net>0；`sybil` round1/read门/holdersExSybil 门；`cheatCrew` round4；`notorious` supply 0/5 差异；`dev` 两键口径/负净/supply null/prune；`gmgnUser` 量加权/清仓/routed token>0/fallback；`gmgnProfiled` 去重/无买家 null/raw；`smartBot` 累计可靠/阈值；`machine` 闭边界/符号/raw；`bigBuyers` 0.19/跨界/初评；`firstBigBuyer` 0.3/tokenAmount>0/write-once；`maxBlockBuy*`/`sweep`/空钱包块 quirk）。
   - famous/smart 流：boundary 0.09/0.02/2s/10s/60s/600s/60000/180000；`famousSellWindow` 严格 >；`famousEarly` ≥/≤；near/zone (10,40]/(10,60] toFixed(2) 边界；famousFollow 16 锚/扫环/同 ts/逐出；groups 4 组/精度/未分组/`_famousGrpPosNet` orphan/旧 3 参；`smartPosPeak` 重放/压实 256→128/迟到/seq 公式/无块到达序/恰线 pc≥line/净负 0；inflow 镜像/在场腿 0.05 恰线/链额 5 恰线/窗 600/断崖容差/卖不 eval/price=0/首事件/共享实体引用。
   - dump：`_dumpQualOf` 两卖在其后/一卖/锚更新/卖在前；`_dumpBetter` 地址升序；`_dumpTouch` 重扫 0/4/0；`_dumpBest≡_dumpScan` 随机；无块号。
6. **大小写专项**：§2.6 每一行有断言（`fa-t4d-case-001`）；禁止统一 lowercase。
7. **两阶段/乱序**：直推≡defer 同序（差集仅 §2.5 记录边界；fixture 按 JS 实测）；`price_accepted` 缺失时 defer 名单流缺失键集合锁定；`applyWalletTick` 无 state throw 文案不增 `walletDeferredApplied`；双 emit 形状；§4.6 每类键按判定断言（非收敛键绝不硬断跨序相等）。
8. **loader 专项**：§3.3 每行（9 文件 + behavior + 2 DB 契约 + fresh）：缺失/损坏/schema/归一/幂等（空 Set truthy 不重试/失败可重试）/sybil main 缺不读 manual/manual 损坏已落主集/smartmoney 无 sources vs 无 smartmoney/cheatCrew 两形状/空串/famous behavior 非法分组 throw/名单外 warn skip/unknown skip；真实 roster sha 快照。
9. **占位/T4i 对照**：§5.5 `neededKeys` 逐键占位与趟触发副作用（P15）；23 fast 键 subset==full；fast 外键回落满路径；`holdersExSybil` `_needSybil` 门（§1.4 #5）。
10. **停用/默认值**：gmgnEntry 五键默认/entered/none/unknown/未注入；fresh 未注入；空态 55/20；不删键。
11. **记录/台账**：新发现 quirk 回填本 spec/`divergence.json`；Lead 按 `crate-dependency-adjudication.md` §6 同步 `ledger.json`/`test-matrix.json`/`fixture-index.json`（本 spec 不改 JSON）。

### 10.6 OPEN-QUESTIONS（默认按 Lead「严格逐位复刻 JS」落定；需签字项）

| # | 问题 | JS 事实（含实测） | 默认裁定（严格复刻） | 需 Lead/用户确认点 |
|---|---|---|---|---|
| Q1 | `gmgnEntry*` 5 键归属（T4d 键表 vs T4h 注入投影段） | plan §5.2 T4d 含 5 键（sha 锁定）；plan §6 T4h 键清单 67 键不含；JS 投影 11834–11856 在 11806–12088 区间；API 12166–12183 | T4d 落 5 键投影+默认+（建议）static API；T4h 排除这 5 键；不得双写 | Lead 确认 T4h spec 边界与 API 归属；如 T4h 也要静态 API，约定唯一实现 |
| Q2 | gmgnEntry snapshot 缺字段时 JS 产出 `undefined` | `_ge.state!=='unknown'` 但缺 `smartWallets` → `factors.gmgnEntrySmartWallets = undefined`（键存在值 undefined；JSON 省略） | Rust typed snapshot 用 `Option<f64>`；缺失映射 `$jsUndefined` 或强制 fixture snapshot 显式带三字段(null/数) | QA/Lead 定编码：是否要求 fixture 永远携带三字段（简化 None=null 或缺失区分）；不影响现有测试（B3/B4 等均带三字段） |
| Q3 | `_applyWalletAggregation` 剩余归属（plan T4d vs T4e/T4f） | 见 §1.3/§4.1；T4a spec 已逐槽标注 | 按 §4.1 分槽：T4d 只写标 `[T4d]`；T4e/T4f/T4g/T4c/T4b 各自槽位 | Lead 签分槽表；T4e/T4f specs 同步引用（不得重写 T4d 段） |
| Q4 | `_inflowEntities` 共享实体引用与 fixture 编码 | 镜像钱包共指一对象；JSON 展开为重复值；patch 无法还原共享 | 内部 arena/`Rc<RefCell>`；快照重复值；fixture 镜像场景用 ops/`callNoteSmartInflow` 建，不靠 patch 共享 | QA 是否扩展 codec `$jsSharedRef`（不扩则按左约定）；确认跨切片无其它共享引用依赖 |
| Q5 | 非收敛键（follow 16 锚/`famousSellPend`/`firstBigBuyer`/inflow 首见/无块号 seq）乱序差异 | §4.6/实测 P5/P6/P7/P9 | 保持 JS 语义；fixture 逐路径录制，不要求乱序≡直推；T4d 文档明确列出 | 用户是否希望未来「修正」某项（属业务语义变更，本轮不改） |
| Q6 | `famousFollowSlotMaxWallets` 锚逐出按到达序 | 先到 16 famous 逐出旧锚再收晚到跟单 → chain 5 vs adv 0（P6） | 严格复刻；不改按 ts 排序逐出 | 同上（不修） |
| Q7 | T4a `holdersExSybil` 公式缺 `_needSybil` 门 | 完整路径等价；neededKeys 未请求 sybil 三键时 JS 不扣 | T4d 统一 `sybil_stats(active=need_sybil && roster非空)`；建议 T4a spec 补注 | Lead/QA 确认修正 T4a spec 表述；不得改 JS |
| Q8 | `setFamousBehaviorGroupsForTest(undefined)` 语义 / setter undefined | `undefined` 不修改并返回当前；其他 setter `...Set(undefined)` 抛 TypeError | Rust typed API 用 `Option`（None=null）；undefined 形状仅在 fixture `jsOnly` 若需要 `$jsThrow`/no-op；fixture 主用 null/数组/Map | 是否要求复刻 undefined no-op（建议不需要，typed 边界已足够） |
| Q9 | `maxBlockBuyCircPct` 空钱包块导致 0 quirk | T4e `_blockBuyAgg` 含无钱包买的大块 → `_maxBuyBlockWallets` 空 Set → 0（E1/P11） | 严格复刻；T4e 写点保持（含无钱包行），T4d 读同源 | 是否视为缺陷不修（默认不修；如修属策略语义变更） |
| Q10 | `famousCopyWalletSupplyPct` 缺 supply→0 vs `notoriousWalletSupplyPct` 缺 supply→null | 代码事实（P3） | 严格逐键复刻，fixture 锁定 | 无（不改；仅提醒勿「统一」） |
| Q11 | `_famousGrp*` orphan 读门 | `grpBuyWallets=null` 而 `grpPosNet` 有值 → 16 键全 0（P8） | 严格复刻（读门 `_famousGrpBuyWallets`）；fixture 锁定 | 是否修属语义变更（不修） |
| Q12 | loader 的 DB 层（smartBot/sniper/fresh）边界 | 查询/重试/分页/失败 throw 在 JS 静态 loader；T4a Q6 定 DB 查询归 config/engine | `richer-fa` 只做文件 loader 与解析/注入面；DB 查询在引擎层，fixture 用注入名单（行形状契约见 §3.3 #1/#2/#12） | Lead 确认 config/engine 侧 spec 承接 DB 查询与失败策略（引擎当前 fail-open warn 除 fresh fail-fast） |
| Q13 | `_sweepBlockStats`/`maxBlockBuyCircPct` helper 归属 T4e/T4d 双方法 | plan 同列两处（§1.4 #3） | T4d 提供共享 helper，T4e `_bundleClusterFactors` 调用（或验证同值）；T4e 落 `_bundleClusterFactors` 不得重复公式 | Lead/T4e spec 对齐 |
| Q14 | `smart_money_trend_climb` / `famous_holder_cold_pit` 等 inactive 类型引用 T4d 键 | 矩阵 §10.2 已列 | 本片 75 键无条件产出，不受 active 影响；inactive 对拍由 T4i/矩阵闭检 | 无（按 plan §10.2） |

---

## 11. 关联文件（绝对路径）

- 上游计划：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`
- 前序 spec：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`、`M1-T4b-spec.md`、`M1-T4c-spec.md`
- QA 预审参照：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-T4b.md`
- 目标 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`
- 依赖 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/launch-price.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/pre-check/aggregator-routers.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/core/fresh-wallet-profiles.js`
- 名单文件（sha 见 §3.3）：`/Users/nobody1/Desktop/Codes/richer-js/config/rosters/{copy-wallet-roster,famous-copy-wallets,notorious-wallets,smartmoney-accum,machine-wallets,gmgn-profiled-wallets,sybil-clusters,sybil-clusters-manual,cheat-crew-wallets}.json`
- 测试锚（T4d）：`/Users/nobody1/Desktop/Codes/richer-js/test/_test_{famous_share_factors,famous_behavior_factors,famous_follow_slot,copy_wallet_roster_factors,sybil_cluster_factor,notorious_wallet,cheat_crew_roster,gmgn_user_pct_factor,gmgn_profiled_pct,gmgn_entry_check,smart_inflow_factors,smart_unwound_release,smart_money_trend_climb,creator_reserve_retired,top2_holder_circ,top_holder_supply,dev_unwound_arm,wallet_net_single_pass,k_group_no_materialize,golden_pit_factors,mm_big_buyer_dumping_arm,fa_factor_map_hot_path,circ_denominator_cap,fa_deferred_wallet_feeding,fourmeme_fa_factors}.cjs`
- 基线红/非 T4d 主体：`_test_{famous_behavior_factors,smart_unwound_release}.cjs`（源码锁红）、`_test_mm_{famous_heavy_arm,machine_net_buy_heavy_arm,thin_main_blocks_arm}.cjs`（注册表/臂漂移）
- 现有 Rust（T4a）：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-fa/src/{lib,config,state,shared,types,util,encode,lifecycle,prefilter,flap_p0,process_tick,wallet,factor_map}.rs`
- Harness：`/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/fa-t4a-fixture-harness.cjs`、`core-fixture-codec.cjs`、`compare.cjs`、`record-fa-t4a-fixtures.cjs`
- 台账/索引（Lead/PM 执行，本 spec 不改）：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/{ledger.json,test-matrix.json,divergence.json,fixture-index.json,pointtype-arm-matrix.json}`
