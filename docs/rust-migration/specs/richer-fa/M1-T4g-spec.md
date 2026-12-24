# M1-T4g 实现规格：richer-fa 状态机派生（dip/mmShape/organic/EPR/峰后）+ 市场截面（31 键）

- 任务：M1-T4g（rm-js-archaeologist 产出；rm-rust-dev 实现；rm-qa 对拍验收）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对
  `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/market-analysis/mm-shape-monitor.js src/market-analysis/market-maker-types.js src/trading-engine/pre-check/aggregator-routers.js` 为空
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 crate：`richer-fa`（**只依赖 `richer-core`**；依赖归属见 `docs/rust-migration/design/crate-dependency-adjudication.md`）
- 上游计划：`docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md` §4.F6 / §4.F8 / §5.1(M1-T4g) / §5.2(M1-T4g) / §6(M1-T4g) / §7 / §8；前序 spec：`M1-T4a-spec.md`、`M1-T4b-spec.md`、`M1-T4c-spec.md`；QA 预审标准参照 `docs/rust-migration/gates/qa-m1-spec-review-T4b.md`
- 本地键数/哈希核对（2026-12-24，零 DB 零网络，node v23.4.0）：
  - plan §5.2 `M1-T4g` 列表 **31 键、去重后 31**，`sha256(sorted(keys).join("\n")) = 90bbeb6b5eab24a41cab49a43eddf0119caa22f1c1d7a51f4ed45b1898e39fbf`（与 plan §5.1 一致）；
  - `new FourMemeFactorAggregator({}).getFactorKeys()` 实测 490 键（全量 sha `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`），T4g 31 键 `missing = []`；`pointtype-arm-matrix.json.factorKeys.keys` `missing = []`；
  - T4g 31 键与 T4a/T4b/T4c/T4e/T4h 逐项交集为空；T4a∪T4b∪T4c∪T4g = **231 键**（T4a 38 + T4b 82 + T4c 80 + T4g 31；T4c 的 23 渐进键已含在 80 内）；
  - 空 state（`registerToken('0xt',{createdAtMs:T0,totalSupply:1e9})` + `buildFactorMap(T0+60000)`、market feed off）31 键**全部在场**：**7 个 `0` + 24 个 `null`**（精确清单 §5、§7.1）。
- **修订记录（r2）**：2026-12-24 按 `docs/rust-migration/gates/qa-m1-spec-review-T4g.md`（NEEDS-FIX B1–B8 + 非阻断勘误）修订完成；31 键清单/sha 不变。
- **修订记录（r3）**：2026-12-24 按 QA §7 r2 复验（R1/R2 + 非阻断残留）修订：R1 cls 轨迹验收改标 `requires:["T4a","T4c"]`，拆出 Phase 1b（T4c 落地后必过；无 T4c 反例入 §4.7，禁止作 Phase 1 独立验收）；R2 §2.6 补全当前 T4a/T4b i64→TimeMs 放宽清单（EventTick/TradedBlockPrice/T4b 时间签名/调用方/PositionSeed）；31 键清单/sha 不变。
- 原则：**严格逐位复刻 JS 语义，不改任何策略含义**；包括 JS 古怪（`toFixed` 二进制 quirks、`_secVol` 稀疏数组、市场分钟桶 memo 冻结含 defer wallet 滞后、EPR pending key 去重、`_eprKeyCmp` 混合链坐标回退 ts/seq、负 mk TypeError、`-0` 保留等）一律默认复刻并在 §9.6 标 `OPEN-QUESTION`（仅留真正未决点）。

---

## 0. 文件/行号速查（本切片全部目标代码）

| 类别 | 方法 / 常量 / 行号 |
|---|---|
| dip 常量 | `DIP_WINDOW_MS=15000`、`DIP_EPISODE_MS=15000`、`DIP_COOLDOWN_MS=60000`、`DIP_TRIGGER_DROP_PCT=-12`（L259–262）；`SHAKEOUT_RECLAIM_WINDOW_MS=300000`、`SHAKEOUT_RECLAIM_HOLD_MS=60000`（L266–267）；`_DIP_FACTOR_KEYS`（L268） |
| 峰后常量 | `POST_PEAK_LIQ_MAX_SEC=600`（L737）；`POST_PEAK_SMALL_BUY_BNB_LINE=0.08`、`POST_PEAK_SMALL_BUY_CNT_LINE=0.1`（L745–746）；`postPeakLiqPctOf`（L748–760，静态导出 L12305） |
| 市场常量 | `MARKET_NEWBORN_WIN_MS=3600000`、`MARKET_REGISTRY_TTL_MS=3900000`、`MARKET_ROCKET_REL_PCT=100`、`MARKET_DEATH_IDLE_MS=540000`、`MARKET_FLOW_RING_LEN=11`、`MARKET_FLOW_MIN_SELL_BNB=1`、`MARKET_NEWBORN_MAX_AGE_MS=2400000`（L1151–1157）；`_MARKET_SNAPSHOT_FACTOR_KEYS`（L1168–1174）；模块单例 `_marketFeedEnabled`/`_marketRegime`（L981–982） |
| EPR 常量/谓词 | `EPR_DUST_BNB=0.001`、`EPR_WAVE_WINDOW_MS=180000`（L1303–1304）；`_EARLY_PULLBACK_HOLD_FACTOR_KEYS` / `_EARLY_PULLBACK_HOLD_EMPTY`（L1305–1312） |
| organic 常量/谓词 | `_ORGANIC_SHAPE_DEPENDENCY_KEYS`（L1339–1343）；`_finiteNum`（L1457–1459）；`_isOrganicShapeMatched`（L1460–1487）；静态导出 `isOrganicShapeMatched`/`ORGANIC_SHAPE_DEPENDENCY_KEYS`（L12317/L12318） |
| 状态初始化 | `_secVol` / `_postPeak*`（L5271–5276）；dip/mmShape/organic 字段（L5306–5318）；EPR 全字段（L5413–5432）；分类器轨迹字段（L5709–5718） |
| 分类器轨迹（OPB 专用，非因子键；B3 认领） | 构造开关 `_maintainCls = config.maintainClassifierTracks !== false`（L1516–1525）；价格段 `_relHighestPriceUsd` + afterFirst9s 族（L2971–2984）；`_clsTicks` push/`_lastBigTickAt`/prune 调用（L3109–3117）；`_pruneClsTicks`（L8744–8756）；factorParams `clsFirstWindowMs=9000/clsBigTickBnb=0.05/clsTicksWindowMs=60000/clsTicksMaxPerToken=1500`（L809–812） |
| 市场截面方法 | 静态 `setMarketFeedEnabled`/`isMarketFeedEnabled`/`getMarketRegistrySize`（L1780–1796）；`_marketRegisterBirth`（L5735–5746）、`_marketBucket`（L5752–5762）、`_marketNoteWallet`（L5764–5770）、`_marketOnTick`（L5779–5808）、`_marketOnWalletTick`（L5814–5819）、`_getMarketSnapshot`（L5826–5888）、`computeMarketSnapshot`（L5894–5896） |
| dip 方法 | `_updateDipState`（L6334–6380） |
| mmShape 方法 | `_noteMmShapeState`（L6392–6404）、`_mmShapeBrokenSecAt`（L6407–6412）、`_noteMmShapeStrictState`（L6420–6432）、`_mmShapeBrokenStrictSecAt`（L6435–6440）；外部纯函数 `src/market-analysis/mm-shape-monitor.js` 全文 169 行 |
| organic 方法 | `_noteOrganicShapeState`（L6456–6465） |
| EPR 方法 | `_eprChainKey`（L7025–7030）、`_eprKeyCmp`（L7033–7045）、`_eprHeapPush`（L7047–7057）、`_eprHeapPop`（L7059–7078）、`_eprSyncWaveMembers`（L7081–7094）、`_eprTickKey`（L7097–7105）、`_eprOnPriceRow`（L7114–7154）、`_eprOnWalletRow`（L7162–7194）、`_earlyPullbackHoldFactors`（L7202–7225） |
| 写点（价格段） | market 注册（L2467–2471）；`_secVol`（L2568–2574）；EPR 数据面/pending（L2701–2729）；`_updateDipState`（L2863）；`_postPeak*` 清零 + `_postPeakReset`（L3014–3023，T4c 拥有）；`_postPeakBuy*` 累计（L3090–3098）；`_marketOnTick`（L3119–3124） |
| 写点（钱包段） | `applyWalletTick`：`_marketOnWalletTick`（L4394–4395）、EPR pending 出队（L4397–4412）；`_applyWalletAggregation` 顶部 `_eprOnWalletRow`（L3680–3684） |
| 读点 | `_buildSubsetFactorMap` 市场（L9234–9251）、dip/shakeout（L9252–9269）、EPR（L9570–9572 附近，函数内 `needAny(_EARLY_PULLBACK_HOLD_FACTOR_KEYS)`）、organic（L9737–9741）；`_buildFactorMap` neededKeys/有机依赖（L9748–9759）、`_mkt`（L9859）、postPeak 三键标量（L10472–10480）、dip/EPR 前置（L10593–10615）、EPR 字面量（L10715–10719）、dip 字面量（L10780–10786）、postPeak 字面量（L11300–11310）、市场字面量（L11622–11639）、mmShape/organic 尾段（L12067–12086） |
| 静态导出 | `postPeakLiqPctOf`（L12305）、`isOrganicShapeMatched` / `ORGANIC_SHAPE_DEPENDENCY_KEYS`（L12317/L12318） |

---

## 1. 范围与切片边界

### 1.1 T4g 负责的 31 键（编号固定，§5 逐键表同编号）

1. `dipActive`
2. `dipPreHighMcap`
3. `dipReboundPct`
4. `dipTriggerDropPct`
5. `shakeoutReclaim`
6. `mmShapeBrokenSec`
7. `mmShapeBrokenStrictSec`
8. `secSinceOrganicShape`
9. `postPeakBuyBnb`
10. `postPeakLiqPct`
11. `postPeakLowAgeSec`
12. `postPeakSmallBuyShareBnbPct`
13. `postPeakSmallBuyShareCntPct`
14. `reboundFromPostPeakLowPct`
15. `maxDrawdownFromPeakPct`
16. `upLegNetBnb`
17. `waveBuyerStillLongPct`
18. `marketActiveBuyers10m`
19. `marketActiveSellers10m`
20. `marketActiveWallets10m`
21. `marketAvgTradeBnb10m`
22. `marketBnbPerWallet10m`
23. `marketBuyBnb10m`
24. `marketDeathRate30m`
25. `marketFlowBsRatio10m`
26. `marketNewbornCount1h`
27. `marketRocketRate30m`
28. `marketSellBnb10m`
29. `marketTotalBnb10m`
30. `marketTradeCount10m`
31. `marketYoungMeanRet30m`

### 1.2 本片实现的方法 / 常量 / 外部纯函数

- **dip/shakeout**：`_updateDipState`（写点）+ `_buildFactorMap`/`_buildSubsetFactorMap` 的 dip/shakeout 读点（5 键）。
- **mmShape**：mm-shape-monitor 的两个纯函数 `isMmShapeAliveLoose` / `isMmShapeAliveStrict`（FA 只调用此二函数）+ `_noteMmShapeState` / `_noteMmShapeStrictState` + `_mmShapeBrokenSecAt` / `_mmShapeBrokenStrictSecAt` + 完整构建尾部读点/推进（2 键）。
- **organic**：`_finiteNum` / `_isOrganicShapeMatched` / `_noteOrganicShapeState` + `_ORGANIC_SHAPE_DEPENDENCY_KEYS` + 构建尾部读点/latch（1 键）。
- **EPR**：`_eprChainKey` / `_eprKeyCmp` / `_eprHeapPush` / `_eprHeapPop` / `_eprSyncWaveMembers` / `_eprTickKey` / `_eprOnPriceRow` / `_eprOnWalletRow` / `_earlyPullbackHoldFactors` + 价格段/pending/wallet 段写点 + 读点（5 键，`buyTickBnb` 归 T4b）。
- **峰后**：`postPeakLiqPctOf` 纯函数 + `_secVol` 价格段累计 + `_postPeakBuy*` 价格段累计（reset 归 T4c）+ 读点/标量（5 键：`postPeakBuyBnb`、`postPeakLiqPct`、`postPeakSmallBuyShareBnbPct`、`postPeakSmallBuyShareCntPct` + `_postPeak*`/`_secVol` 状态）。
- **市场截面**：模块级 `_marketFeedEnabled`/`_marketRegime` 单例 + 静态 `setMarketFeedEnabled`/`isMarketFeedEnabled`/`getMarketRegistrySize` + 7 个 `_market*` 方法 + `computeMarketSnapshot` + 首 tick 注册/wallet 补计/价格段累积 + 读点（14 键）。
- **分类器轨迹（OPB 专用，不进 31 因子键；B3 认领）**：`_maintainCls` 开关（缺省 true，`config.maintainClassifierTracks === false` 时整体跳过）、`_relHighestPriceUsd` 快照（L2971–2973）、afterFirst9s 族（L2977–2984）、`_clsTicks` push/`_lastBigTickAt`/`_pruneClsTicks`（L3110–3116 / L8744–8756）。**其它切片不得实现** `_clsTicks`/`_lastBigTickAt`/`_pruneClsTicks`/`_relHighestPriceUsd`/`_afterFirst9s*`/`_runningMinAfterFirst9sBnb`/`_beforeFirst9sPeakMinBnb`（**文档同步登记**：T4b/T4e spec 已指向 T4g；T4a spec L658 step 34.5 仍标 `[T4c/OPB]`、T4c spec L135/L462 仍写「T4a/T4g 负责」——本 spec 与 Lead 已定 `_relHighestPriceBnb/_relHighestAt` 写点仍归 T4c、cls 轨迹归 T4g，建议 Lead/PM 同步 T4a/T4c 文本，本轮不改其它 spec；T4a 仅保留 `_maintainCls` 配置读取与 state 字段占位）。**cls 验收依赖**：`_relHighestPriceUsd` 条件读 T4c `_relHighestPriceBnb`、`_pruneClsTicks` 读 T4c `_relHighestAt`；cls 验收标 `requires:["T4a","T4c"]`（Phase 1b，T4c 落地后必过；§4.7/§9.2/§9.5），不得无 T4c 时模拟峰链或作为 Phase 1 独立验收。

### 1.3 本片**不实现**（跨切片依赖；state/接口见 §2/§6）

| 归属 | 内容 | 与本片关系 |
|---|---|---|
| T4a（已实现） | `firstTickAt` 写点与 `firstTickAt===null` 首 tick 分支、`createdAtMs/totalSupply`、`_acceptPrice`/`priceOutlier`/`priceReliable`/`chainLate` 判定、priceAccepted 块、priceReliable 块前半（`_relPriceBnb/_relFirstPriceBnb/_firstBuyPriceBnb`）、`_recentTicks`/`_pruneRecentTicks`、`_applyWalletAggregation` 骨架、`applyWalletTick` fail-loud | T4g 在指定槽位挂调用；只读其产物。分类器轨迹（`_clsTicks/_lastBigTickAt/_pruneClsTicks/_relHighestPriceUsd/afterFirst9s`）归 T4g（T4a 不再实现写点）；其中 `_relHighestPriceUsd` 条件与 `_pruneClsTicks` 读取 T4c 峰链 `_relHighestPriceBnb/_relHighestAt`（写点仍归 T4c，§4.7） |
| T4b | `_relPriceTrend.push`（L2861）、`_pruneRelPriceTrend`、`_activityEvents`/`actTotalBnb`/`gmgnRouterBuySharePct`、`_pruneActivityEvents` | dip 写点紧随 `_relPriceTrend.push` 之后；organic 依赖 `actTotalBnb`/`gmgnRouterBuySharePct` |
| T4c | `_relHighestPriceBnb/_relHighestAt` 峰链、`_postPeak*` 四计数器**清零**与 `_postPeakReset` 局部信号（L3014–3023，已签归 T4c）、`currentVsLaunchPct`/`tradedBlkCount`/`minMaxBlockSpan` | T4g **不重复清零**；`_postPeakBuy*` 累计依赖 T4c 返回的同 tick `_postPeakReset` 信号且须排在其后；organic 12 依赖键中 T4c 占 3 个（`currentVsLaunchPct/tradedBlkCount/minMaxBlockSpan`），另 T4e 占 4 个。**cls 依赖**：`_relHighestPriceBnb/_relHighestAt` 写点仍归 T4c（cls 写点 L2971–2984 之后的 L3014–3016）；`_relHighestPriceUsd` 条件用旧峰、`_pruneClsTicks` 用 `_relHighestAt`；cls 验收 `requires:["T4a","T4c"]`（Phase 1b），T4g 不模拟峰链（§4.7） |
| T4d | `_applyWalletAggregation` 其余钱包聚合（holderTrend/history/famous/smart/smartBot/dev 等） | EPR 钱包写点挂 `_applyWalletAggregation` **最顶部**（L3680–3684），先于 T4d 写点 |
| T4e | `blockGapLe1Pct16`、`bundle2WalletBnbSharePct`、`bundle2WalletBnbShareWinPct`、`firstBlockBuySupplyPct`、`launchBundleClusterSharePct`、`_buyBlocks` | **已签交叉契约**：mmShape 6 键中 T4e 占 **3 键**（`blockGapLe1Pct16/bundle2WalletBnbSharePct/bundle2WalletBnbShareWinPct`）+ T4a `tradesPerSecSinceLaunch` + T4b `actTotalBnb` + T4c `currentVsLaunchPct`（1+1+1+3=6）；organic 12 依赖键 = T4a 3 + T4b 2 + T4c 3 + T4e **4 键**（`blockGapLe1Pct16/bundle2WalletBnbSharePct/firstBlockBuySupplyPct/launchBundleClusterSharePct`）；T4g 只读最终因子表，T4e 写点/槽位已与 T4g §6.1 对齐。**Lead 已定**：`sweepBlockStats` 共享 helper 归 T4d、`entrySmallSell` reader（`_entrySmallSellBundleFactors`）归 T4f、`roundTripNoteTick` 归 T4e；T4g 不实现上述三者 |
| T4f | `_positions`/`setBuyState` 等 | T4g 无持仓读点（EPR/dip/mmShape/organic/市场均为 token 级/全局） |
| T4h | `CHEAT_LEVEL_SCORES` 注入投影、`priceBackToAlmostLaunch`、`narrative*` 等 | T4g 无注入投影键 |
| T4i | `_buildSubsetFactorMap` 总体框架、`buildTriggerFactorMap`、`_SUBSET_FAST_KEY_LIST`、`_TRIGGER_CHEAP_KEY_LIST`、`getFactorKeys` 探针 | T4g 提供 31 键在 subset/slow 路径的逐键分支与键组语义；T4i 负责快路径调度与 490 全集 |
| 外部模块 | `mm-shape-monitor.js` 的 `isMmShapeExemptBuyType`/`isMmDownsideExitLeg`（策略/卖腿消费，M3）；`market-maker-types.js`（仅 monitor 的上述两函数 require，FA 本片不 require） | FA 只 require `isMmShapeAliveLoose/Strict`；其余归 M3/richer-analysis（§9.6 Q2 已记默认边界） |
| 停用服务 | 叙事/Jev/GMGN 服务/OPB | T4g 无停用服务投影键；唯一 opt-in 是市场 feed（默认关）。OPB 消费的 `_clsTicks`/`_lastBigTickAt`/`_relHighestPriceUsd`/afterFirst9s 状态维护由 T4g 认领（B3；非 490 键，但 `maintainClassifierTracks:true/false` 的跳过量与 state 必须对拍） |

### 1.4 plan 与 JS 实际核对偏差 / 澄清（指引实现）

1. **键集无偏差**：plan §5.2 T4g 31 键与 JS `getFactorKeys()`、`pointtype-arm-matrix.json` 逐键一致，sha 一致；与其它切片零重叠；全量 490 sha 一致。
2. **plan §4.F6 称「`postPeakLiqPctOf` 使用稀疏数组（下标秒）」正确**；但务必注意 `_secVol` 是**仅在 `bnbAmount>0` 的 tick**（含卖、含 chainLate、含 outlier、含尘、与 price 无关）写入，且只收 `sec ∈ [0,600]`（两端闭）；`secVol` 长度随之推进，尾部无空洞。
3. **plan §4.F6 称「峰后买入三键：新可靠价峰重置累计器；峰 tick 不计；之后非 chainLate 的买单至首 600s 累计」** 正确，但补充：累计条件**不要求 priceReliable/非尘/非 outlier**（只要求 `!chainLate && !_postPeakReset && _relHighestPriceBnb>0 && isBuy && bnbAmount>0 && firstTickAt!==null && ts-firstTickAt<=600000`），尘买单（`< minPriceUpdateBnb`）与价格离群行（若未被链序判迟到）也计；test B1/B4 锁定。
4. **`_postPeak*` 四计数器清零归 T4c**（T4c spec §1.3/§5.3 已声明），但**累计写点（L3090–3098）与读点三键归 T4g**。T4g 实现必须拿到同 tick 的 `_postPeakReset` 布尔（由 T4c 峰链代码在 L3022 置 true）；**已签**：清零+信号归 T4c、累计+读点归 T4g。T4c 未落地前 T4g 不得复制清零逻辑，Phase 1 用 patch 状态测累计/读点（`_postPeakReset` 恒 false；新峰清零/首峰不计列为 Phase 2 集成门禁，§1.5）。
5. **`_dipState` 存活判定双位置**：写点 `_updateDipState` 内 `ts - trigTs > 15000` 时清 state；读点 `_buildFactorMap`/subset 也会用 `now - trigTs > 15000` 把过期事件视为不存在（**读点不改 state**）；`now` 非有限时读点**不回 null 过期**（`!(finite && >)` 为真 → 保留 `_dipRaw`）。两处都严格 `>`。
6. **`shakeoutReclaim` 与 dip episode 相互独立**：读点不要求 dip 事件存活；只判 `_shakeoutState` 自身条件（`reclaimedAt!==null && now finite && now>=reclaimedAt && now<=holdUntil && lastPrice>=preHighPrice`）。
7. **mmShape/organic 状态推进位置**：都在 `_buildFactorMap` 返回值之前/尾部（L12070/L12076/L12084），用**本帧完整 factors 表**评估。mmShape：仅 `!_neededKeys`（完整或 `neededKeys=null`）才推进；`opts.neededKeys` 慢路径只读不推进。organic：完整路径恒推进；`opts.neededKeys` 路径仅当含 `secSinceOrganicShape` 时把 12 依赖并入有效键集并推进；`_buildSubsetFactorMap` 仅当 neededKeys 含本键时物化 12 依赖并推进。`getFactorKeys` 探针会对探针 state 执行这些推进（无持久影响；按 T4a Q2/T4i Q7 **严格复刻探针路径，不做纯函数化**，见 §2.2/§9.6 Q3）。
8. **mmShape 与 organic 在 live 存在「元数据墙钟 vs tick 块时间」混时钟域**：`_noteOrganicShapeState` 注释（L6450–6454）明确 live 引擎部分 build 传墙钟、processTick 传 tick.timestamp；单一 `_organicShapeLastEvalMs` 单调守卫会令较早 ts 的 build 跳过推进（不倒退不覆写），ts 追平后恢复。mmShape 同款单调守卫。fixture 需按实际 now 序列录制（`_test_organic_shape_memory` J2 覆盖）。
9. **mmShape 同 now 重评「最后一次生效」**：defer 两阶段两次 `_buildFactorMap`（价格段 `processTick` emit 与钱包段 `applyWalletTick` emit）在同一 `tick.timestamp` 下会重复推进；后者的 factors 表生效（若钱包段使 `bundle2WalletBnbShareWinPct`/`bundle2WalletBnbSharePct` 等从无到有或改变）。`_noteMmShapeState` 的 `now < _mmShapeLastEvalMs` 早退才会跳过同刻。**同 now 不得缓存跳过**。
10. **市场截面的 `_marketRegime` 是模块级单例**（跨 FA 实例共享，`setMarketFeedEnabled(false)` 才清空）；且 **分钟桶 memo 冻结**：同一分钟内首次 `_getMarketSnapshot(now)` 的产物被缓存（`snapMinute/snap`），该分钟内后续新 tick / wallet 段补计 / 另一实例调用都读到同一冻结对象；下一分钟首次调用才重算。**defer 两阶段下**：若 `processTick(deferWallet:true)` 且 `emitFactors` 默认 true，价格段末尾 `_buildFactorMap` 会首次计算并冻结该分钟快照（此时钱包集合为空，`record.marketActiveWallets/Buyers/Sellers` 为 0 或旧值）；随后 `applyWalletTick`（真 sender 已补入）在同一分钟内的 build 仍读到冻结快照 → `marketActive*` 保持冻结值直到下一分钟。**必须逐字复刻**（§7.7 实测；`_test_market_regime` S10D 只测 wallet 后下一分钟可见，未测同分钟 emit）。
11. **`_marketOnTick` 对 `rec.lastTs = ts` 无 `Math.max` 防回拨**：环内/环外迟到旧行都会把已注册 token 的 `lastTs` 改写为该旧 ts（若 tick 属于该 token 且在 `_marketOnTick` 被调用，无论 minute bucket 是否被丢弃）；这会影响 `deathRate30m`。而流量 bucket 在「旧分钟落在已复用槽外」时经 `_marketBucket` 返回 null 被忽略；旧分钟仍在环内槽未复用则**照常累加**进该分钟槽（并在 `mk - s.k < 11` 条件下计入 10m 窗）。`_test_market_regime` S10F 只测同槽旧行（被忽略）。
12. **`_marketRegisterBirth` 只在 token 的首 tick 调用**：若首 tick 时 feed 关（或 token 在另一进程/另一 FA 实例已跑过首 tick 且 registry 被清），即使之后 feed 开也不会补注册该 token；registry 仅收 `birth>0 && ts-birth<=40m`（含 birth 缺失/0/负→不入册；`ts-birth` 可为负（未来 birth）→入册）。`startedAt` 在 `_marketRegisterBirth` 开头设置（即便该 token 因老票不入册，`startedAt` 也已被设为该 ts）。
13. **`_eprKeyCmp` 混合形态**：两侧都有链坐标（`bn!==null && li!==null`）才按 `bn→li→ts→seq` 比较；否则（任一侧缺链坐标）回退 `ts→seq` 比较，**不**把有链坐标的一方优先。`null` key 规则：`a===b?0:(a?1:-1)`（null 小于任意非 null）。`_eprChainKey` 的链坐标仅当 `Number(bn)` 与 `Number(li)` 均 finite 时保留（空串/null 视缺；非数值串→NaN→缺）；`ts/seq` 恒在。
14. **EPR 数据面与可靠价是两套口径**：数据面=`!_eprRowOutlier && priceBnb>0 && bnbAmount>=0.001`（含非可靠价行与显式 `price_outlier:false` 行；仅数据面行调 `_eprOnPriceRow`，累计 cumBuy/cumSell 并分配 `seq`）；可靠价 deque/峰=`priceReliable && !_eprRowOutlier`。`_eprRowOutlier` 的三值规则见 §4.4.3（`tick.price_outlier===true` 权威覆盖；显式 `false` 覆盖引擎计算出的 outlier，使该行仍入数据面但不入可靠链；缺失时用引擎 `priceOutlier`）。
15. **`_eprPendingWallet` 按 `_eprTickKey` 去重**：价格段若同一 key 已存在不重复登记、不增 `_eprPendingCount`；defer wallet 段命中即删并 `pendingCount--`（下限保护 `if >0`）。**重复同 key 行只会有一次 pending 计数**（价格段两次只记 1，后续 apply 一次命中、第二次未命中→按非数据面跳过）；`_eprTickKey` 优先级 `tx_hash`（JS：`tx = tick.tx_hash != null ? String(tick.tx_hash) : ''`；空串 `""` → `tx` 为 `''` → falsy → 不走 `t|`，落 `b|`；非空字符串如 `"0xabc"` 走 `t|<tx>|<li>`）→ `bn && li` → `f|bn|li|timestamp|trade_type||0|bnb||0|token||0`。
16. **`postPeakLiqPctOf` 的峰值并列取最早**：`for i` 严格 `v > peak` 更新 → 同值只保留首个峰下标；后续 `after` 只取 `v > 0`（稀疏 hole/null/undefined/0 不算）；`after.length===0 → null`；中位数偶数 `(a[n/2-1]+a[n/2])/2`；输出 `parseFloat((median/peak*100).toFixed(2))`。`secVol` 非数组（null/undefined/对象）返回 null。
17. **`postPeakSmallBuyShareBnbPct` 与 CntPct 的不对称守卫**：BNB 份额要求 `_postPeakBuyCnt>0 && state._postPeakBuyBnb>0`；Cnt 份额只要求 `_postPeakBuyCnt>0`；`postPeakBuyBnb` 输出 `parseFloat((Number(state._postPeakBuyBnb)||0).toFixed(4))`。
18. **`dipPreHighMcap` 的 `totalSupply` 守卫**：`state.totalSupply>0` 才 `round4(preHighPrice*totalSupply)`，否则 `null`（即使 dipActive=1）。
19. **`mmShapeBrokenSec` 的 0 与 `mmShapeBrokenStrictSec` 的 0 均为数值 0（非 null）**；`_mmShapeBrokenSecAt` 在 `since` 缺失/非有限 now/`now<since` 时返回 0；`_noteMmShapeState` 的 `now` 非有限直接 return（不改 `lastEval`）。
20. **测试锚事实**：plan §6 T4g 测试表列了 `_test_mm_late_type`、`_test_mm_shakeout_reclaim`、`_test_mm_epr_absorption*` 等；实际 **dip 状态机 FA 行为主锚是 `_test_mm_shakeout_reclaim.cjs` A1–A4**（`_test_mm_late_type` 的 dip 相关仅 B3/B4 策略条件真值表，不驱动 FA 状态机）；`_test_epr_absorption*.cjs` 主要是注册表/门臂/包，**EPR FA 聚合行为主锚是 `_test_early_pullback_hold_refined_factors.cjs` A–G**；另 `_test_mm_early_organic_absorption.cjs`（plan 未列）覆盖新类型与 organic 关系。两项基线红见 §9.3。**`_test_mm_late_type`/`_test_epr_absorption*` 不驱动 FA 状态机**（仅策略条件/注册表），已同步建议 `test-matrix.json` 登记（§9.6 Q14）。
21. **`_marketOnTick` 调用点传 `deferWallet ? null : walletAddr`**：钱包集合在 defer 价格段恒不计；`applyWalletTick` 的 `_marketOnWalletTick` 用 `tick.sender_address || tick.trader_address || null`（原大小写，内部 lower）。直推/回测在 `_marketOnTick` 用 `walletAddr = tick.sender_address || tick.trader_address || null`（同样内部 lower）。`_marketOnTick` 即使 `bnbAmount=0` 也 `fs.n++` 并记钱包（测试 `_test_market_regime`/探针：bnb=0 tick → tradeCount=1、wallets=1、avgTrade=0、bpw=0）。

---

### 1.5 排期前置、分层验收与签字（B1 / R1）

**分层验收（已定）**：T4g 分三个门——**Phase 1** 独立验收先过；**Phase 1b**（cls 轨迹，`requires:["T4a","T4c"]`）在 T4c 落地后**必过**；**Phase 2** 集成门禁在 T4b/T4c/T4e/T4i 落地后**必过**。Phase 2 未过不得把 T4g 标为完成（不得用伪造期望/跳过门禁替代）。**cls 峰耦合行为不得作为 Phase 1 独立验收**（无 T4c 反例见 §4.7）。

| 阶段 | 范围（可验收项） | 前置 | 载体 |
|---|---|---|---|
| **Phase 1：T4g 独立验收（先过；不含 cls 峰耦合）** | ① 空态 31 键/默认值（`fa-t4g-default-001`）；② dip/shakeout 状态机+5 键（仅需 T4a `priceReliable`/`totalSupply`；`fa-t4g-dip-001`）；③ EPR 价格侧+wallet 侧+pending/堆（hooks 挂 T4a 钱包段骨架；`fa-t4g-epr-001`，乱序 apply 直接走 applyWalletTick）；④ `_secVol`/`postPeakLiqPctOf`/`postPeakLiqPct` + 峰后买入累计（用 `patchTokenState` 种 `_relHighestPriceBnb>0`/`_postPeakReset` 恒 false 的最小范围；纯函数全表；`fa-t4g-postpeak-001` 中 `scope=independent` 子段）；⑤ 市场截面 14 键全量（仅需 T4a 首 tick/priceReliable；`fa-t4g-market-001`）；⑥ mmShape 两谓词 + 状态机 + 读数（直调 `callNoteMmShapeState`/`callNoteMmShapeStrictState`/`callMmShapeBrokenSecAt` + `patchTokenState`，合成 factors；`fa-t4g-mmshape-001` 的 `independent` 子段）；⑦ organic 谓词 + latch + 舍入（直调 `callIsOrganicShapeMatched`/`callNoteOrganicShapeState` + patch；`fa-t4g-organic-001` 的 `independent` 子段）；⑧ 纯函数/键函数：`postPeakLiqPctOf`、`_eprTickKey`、`_eprKeyCmp`、`isMmShapeAlive*`、`isOrganicShapeMatched`；⑨ state 白名单/`encode.rs` 42 字段 snapshot+patch 往返、`_secVol` 编码；⑩ `getFactorKeys` 独立投影（T4g 31 子集 + 记录 JS 490/sha；feed-on memo 副作用单列）；⑪ TimeMs f64 非有限/非整数/`-0` 的单测与 helper fixture（含 §2.6 全量放宽回归） | T4a + T4b 已落 Rust 骨架（当前 HEAD `e073de03` 及后续修补）+ 本节声明的 §2.6 i64→f64 放宽（含 T4a/T4b 现有全部时间字段/签名）；**不依赖** T4c/T4e/T4i/T4h 实现；**不含 cls 峰耦合行为** | `rust/crates/richer-fa/tests/t4g_units.rs` + `rust/fixtures/fa/t4g/*`（`scope:"independent"`） |
| **Phase 1b：cls 轨迹（T4c 落地后必过；`requires:["T4a","T4c"]`）** | ⑫ `fa-t4g-cls-001`（scope `both`；independent 子段只可提前跑、**不得作为 cls 验收**）：`maintainClassifierTracks:true/false` 跳过量；afterFirst9s 族；`_clsTicks` 全量字段；`_lastBigTickAt`；`_pruneClsTicks` 60s/1500/只从头剪；真实 T4c 峰链下 `_relHighestPriceUsd` 首峰/新峰/缺 USD→0/非峰不回填、`_pruneClsTicks` peakCutoff=`min(now-60s,_relHighestAt)`、两开关下 `_relHighestPriceBnb/_relHighestAt` 仍由 T4c 更新且不受 false 影响；`_test_token_classifier` §4、`_test_fa_wallet_denomination` H1/H2 | **T4a + T4c 已落**（T4c 写 `_relHighestPriceBnb/_relHighestAt` L3014–3016，在 cls 写点 L2971–2984 之后）；T4g 不模拟/不复制/不假定峰链；不要求 T4b/T4e/T4i | `fa-t4g-cls-001`（`scope:"both"`，integration 段）+ Phase 1b 行为锚（`_test_token_classifier` §4、`_test_fa_wallet_denomination` H） |
| **Phase 2：集成门禁（必过）** | ① mmShape 完整 build 真实 tick 推进 + defer 同 ts 重评（`_test_mm_shape_monitor` E2–E5 等）；② organic 完整 build 真实 tick 推进 + subset/慢路径/cheap 物化 12 依赖（`_test_organic_shape_memory` B1/H/I/J 等）；③ 峰后买入新峰清零 + 峰 tick 不计 + 同 tick reset 信号（`_test_mm_post_peak_small_buy_dominant_arm` B1–B6）；④ slow/subset/cheap 三路径全矩阵（`fa-t4g-neededkeys-001`、`fa-t4g-slow-groups-001`）；⑤ `getFactorKeys` 中间态 231 键精确集合（T4a∪T4b∪T4c∪T4g，前置 T4b/T4c 已落）与 T4i 终态 490 键；⑥ 跨路径 `defer-order`/`random-*`（按 B7 逐臂录制、不做被禁的终态等价断言）；⑦ 成熟态 31 键真实值全在场（`fa-t4g-epr-001`/`fa-t4g-market-001` 后段 + `fa-t4g-mmshape-001`/`fa-t4g-organic-001` 集成段）；⑧ Phase 1b cls 行为锚回跑（若尚未在 Phase 1b 完成） | **T4b**（`actTotalBnb`/`gmgnRouterBuySharePct`；`_relPriceTrend.push` 槽位）；**T4c**（`currentVsLaunchPct`/`tradedBlkCount`/`minMaxBlockSpan`、`_relHighestPriceBnb`/`_relHighestAt`、`_relPriceBnb`、`_postPeakReset` 信号 L3014–3023）；**T4e**（mmShape 3 键 + organic 4 键）；**T4i**（`build_trigger_factor_map`/slow `needed_keys` 全 base 占位与条件组、subset/cheap/fast list、`getFactorKeys` 490 锁定）。T4h 若已落地，其投影块须位于 T4g 尾三键之前（§2.4/§3.5） | `fa-t4g-*`（`scope:"integration"`）+ T4i 的 `fa-t4i-*` 联测 + §9.3 行为锚 |
| **签字项（已定）** | ① `_postPeak*` 清零 + `_postPeakReset` 归 T4c，累计 + 读点归 T4g；② T4e↔T4g：mmShape 3 键/organic 4 键由 T4e 提供，EPR/market/postPeak 槽位以 T4e spec §5.1/§5.2 为准；③ **Lead 已定**：`sweepBlockStats` 共享 helper 归 T4d、`entrySmallSell` reader（`_entrySmallSellBundleFactors`）归 T4f、`roundTripNoteTick` 归 T4e；④ 分类器轨迹（`_clsTicks`/`_lastBigTickAt`/`_pruneClsTicks`/`_relHighestPriceUsd`/afterFirst9s）归 T4g，其它切片不得再实现；**Lead 已定**：`_relHighestPriceBnb/_relHighestAt` 写点仍归 T4c，cls 验收 `requires:["T4a","T4c"]`（Phase 1b），不得无 T4c 模拟峰链；⑤ 时间语义：T4g API/build asOf 用 f64 TimeMs，T4a/T4b 现有 i64 入口/字段按 §2.6 全量放宽；⑥ `getFactorKeys` 严格复刻探针（T4a Q2/T4i Q7），不纯函数化 | — | 本 spec §1.5/§2.6/§6.2/§9.6 + T4a/T4b/T4c/T4e/T4i/T4h spec |

- **Phase 1 不伪造 Phase 2 期望**：依赖 T4b/T4c/T4e/T4i 的 fixture/断言在 Phase 1 只录制并标 `scope:"integration"`（或 `pendingIntegration`），Rust 端以单元/patch 覆盖核心状态机；Phase 2 必须实跑通过后才允许签收。
- **Phase 1b 不得用 patch/假定替代 T4c 峰链**：`_relHighestPriceBnb/_relHighestAt` 的运行期更新唯一归 T4c；T4g 不得在无 T4c 时实现、复制或假定峰链更新。**无 T4c 反例**（JS 实测）：t0 可靠价 `1e-8`（USD=1）→ t0+1s `0.8e-8`（USD=0.8）→ t0+70s `0.7e-8`；有 T4c 时 `_relHighestPriceUsd` 停在 1（非峰不回填）、`_relHighestAt=T0` 使 `_pruneClsTicks` 保留 `[T0,T0+1s,T0+70s]` 全部；若无 T4c，`_relHighestPriceBnb` 恒 0 → 第 2 笔被误判新峰并覆写 `_relHighestPriceUsd=0.8`，`_relHighestAt` 恒 0 → 70s 后 cutoff=`T0+10s` 裁掉 T0/T0+1s 两条。故 cls 峰耦合行为**禁止**作为 Phase 1 独立验收；Phase 1 仅允许 `fa-t4g-cls-001` 的 independent 子段在 `patchTokenState` 显式给定 `_relHighestPriceBnb/_relHighestAt` 初值下验证开关/afterFirst9s/`_clsTicks`/`_lastBigTickAt`/60s+1500 prune，且**不得断言** `_relHighestPriceBnb/_relHighestAt` 更新或非峰不回填/peakCutoff。T4c 落地后 Phase 1b 必须全过。
- **不得把「未实现前置」当通过**：Phase 1 中 `mmShapeBrokenSec` 完整 build 因缺依赖得到 0/null 是物理事实，不视为验过完整推进；`secSinceOrganicShape` 完整 build 恒 null 同理（见 B7 反例）。

---

## 2. 输入 / 输出契约（T4g 视角）

### 2.1 tick 字段（T4g 新增/重点依赖；其余同 T4a §2.1）

| 字段 | T4g 读取规则 |
|---|---|
| `token_address` / `timestamp` | `processTick` 必填（空/0/缺返回 null，T4a）；`token_address` 作为 market registry/fifo key（**原大小写精确**）；`ts` 用于 `_secVol` 秒偏移、dip 队列/eopisode/cooldown、EPR key/时间、market 分钟桶/`lastTs`/birth 龄、postPeakBuy 600s 窗 |
| `trade_type` | `isBuy = tick.trade_type === 'buy'`；决定 EPR cumBuy/cumSell 与 walletNet delta、`_eprOnWalletRow` firstBuyKey/heap、market buy/sell 分桶与钱包 mask、postPeakBuy 累计、secVol 不分买卖都计 |
| `price_bnb` | `priceBnb = tick.price_bnb \|\| 0`；EPR 数据面要求 `>0`；EPR 可靠价另需 T4a `priceReliable`；dip 只吃 `priceReliable` tick 的 `priceBnb`；postPeakBuy 不看价格；market registry 价格更新要求 `priceReliable && priceBnb>0`；`_secVol` 不看价格 |
| `bnb_amount` | `bnbAmount = tick.bnb_amount \|\| 0`；`_secVol` `>0` 才写；postPeakBuy `>0`（buy）且小额线 `<0.08` / `<0.1`；EPR 数据面 `>=0.001`；EPR 可靠价还需 T4a `>=minPriceUpdateBnb(0.002)`；market 流量照加（含 0/尘）；EPR cumBuy/cumSell 按 `bnbAmount` 原值 |
| `token_amount` | `tokenAmount = tick.token_amount \|\| 0`；EPR `_eprOnWalletRow` 仅 `tokenAmount>0` 时改 `_eprWalletNet`（正买负卖）；不用于 `_eprOnPriceRow` |
| `block_number` | `Number(block_number)` 或 `null`（T4a）；EPR `_eprChainKey` 用 `Number()` 判 finite；market 不使用块号；dip 不使用块号 |
| `log_index` | EPR `_eprChainKey` 与 `_eprTickKey`；其它同 T4a 链序 |
| `tx_hash` | EPR `_eprTickKey` 首选键（`!= null` 且非空字符串形成 `t|tx|li`）；`processTick`/`applyWalletTick` emit 时透传 |
| `sender_address` / `trader_address` | `walletRaw = sender \|\| trader \|\| null`：EPR wallet row（`toLowerCase()`；`!walletRaw` return）；market noteWallet（`String(...).toLowerCase()`；`marketOnTick` 用 T4a `walletAddr`，`marketOnWalletTick` 用 sender\|\|trader） |
| `price_outlier` | EPR 三值规则（§4.4.3）；其它 T4g 状态（postPeakBuy/secVol/market/dip）不看 row flag（market/EPR 可靠链改看 T4a 计算值） |
| `price_accepted` | 仅 `applyWalletTick` 的 smartBot 等用（T4c/T4a）；EPR pending 不依赖该字段（只依赖价格段登记） |
| `opts.emitFactors` / `opts.deferWallet` | `emitFactors !== false`、`deferWallet === true`（T4a）；defer 下 T4g 写点分派与 emit 见 §2.5 |

### 2.2 时钟注入与时间语义（TimeMs 契约，B5 统一）

- **类型**：`type TimeMs = f64`（JS number 毫秒）。T4g 全部 API / build asOf 入口统一用 `TimeMs`（**不是 i64**）：`buildFactorMap(token, now: TimeMs)`、`buildTriggerFactorMap(token, now: TimeMs, neededKeys)`、`getFactorKeys(now: TimeMs)`（探针契约见下）、`processTick/applyWalletTick` 的 `tick.timestamp`、`computeMarketSnapshot(now: TimeMs)`、`_getMarketSnapshot(now)`、`_noteMmShapeState/_noteMmShapeStrictState/_noteOrganicShapeState/_updateDipState/...` 内部 `now/ts`。`NaN`/`±Infinity`/非整数/负零严格按 JS 语义保留与传播（不得截断/取整/回退系统钟）；比较按 JS（`NaN` 比较恒 false；`now` 非有限分支见各方法）。Rust 实现可保留 `&mut self` 入口内部统一 `TimeMs`，但 T4g 落地时须按 §2.6 把 T4a/T4b 现有 `i64 now_ms`/时间字段放宽（或提供等价 `TimeMs` 入口并全部改调用），T4a/T4b 既有整数 fixtures 值不变（安全整数在 f64 中精确）。
- **business/as-of 读点只消费 build 的 `now`**：
  - dip 存活：`now - _dipState.trigTs > 15000`（仅 `now` finite 时判过期）；
  - `shakeoutReclaim`：`now>=reclaimedAt && now<=holdUntil`（需 `now` finite）；
  - `mmShapeBrokenSec(Strict)`：`(now - since)/1000`（需 `now` finite）；
  - `secSinceOrganicShape`：`Math.round(((now - lastMs)/1000)*100)/100`（需 `now` finite；`now` 非有限总返回 null 且不推进）；
  - `postPeakLowAgeSec`：`(now - _eprPostPeakLowAt)/1000`（`Math.max(0, …)`；无 finite 守卫，`now` NaN 时传播 NaN）；
  - `market`：`_getMarketSnapshot(now)` 用 `now` 计算 `minuteKey/fedAgeMs/age/death idle`；`computeMarketSnapshot(now)` 逐字 `this._getMarketSnapshot(now ?? Date.now())`——仅 `null`/`undefined` 走 JS `Date.now()`（Rust 公开 API 必传 `now: TimeMs`，不取系统钟）；**`now=0` 是有效值**（走 `mk=0` quirk，§4.6.2），fixture 固定 `clock.nowMs`。`now=NaN` 时 `mk=NaN`、`snapMinute===mk` 永假、各比较 false，结果见 §4.6.4。
- **写点只用 tick 的 `timestamp`（`ts`, TimeMs）**：`_secVol` 秒偏移相对 `state.firstTickAt`；dip 队列/事件/冷却；EPR chain key 的 `ts`、deque 180s 窗；EPR 数据面 `_eprPostPeakLowAt`；postPeakBuy 600s 窗；market 分钟桶、registry `lastTs`/TTL、birth 龄；`_clsTicks[].ts`/`_lastBigTickAt`/afterFirst9s；**写点不调用墙钟**。
- `_eprTickKey` fallback 用 `tick.timestamp`；market `_marketOnWalletTick` 用 `tick.timestamp`；`applyWalletTick` 的 emit build 用 `tick.timestamp`（该 tick 自己的旧 ts，不是最新 now——T4b QA B1 已指出）。
- **`getFactorKeys()` 探针契约（B6，已按 T4a Q2/T4i Q7 定）**：**严格复刻 JS 探针路径，不做纯函数化**：`get_factor_keys(&mut self, now_ms: TimeMs)` 用 `_createEmptyState('__FACTOR_KEY_PROBE__', now_ms)`（createdAtMs 首次 now_ms；不入 `_states`、不动 stats/trackedTokens/事件）→ 调完整 `_buildFactorMap(probe, now_ms)`（受实例 `preFilter` 影响：出窗则 `_buildFactorMap` null、`_preFilterSkipped++`、返回恰 23 个显式渐进键；含 0 区间→490 键且 skipped 不增）→ 合 23 渐进键。空实例 490 键 sha `07d95b…`。T4g 负责其完整构建路径中 `_getMarketSnapshot(now)` 的模块级 memo 写副作用（feed on 时），由 `fa-t4g-keys-feedon-001` 验证；490 精确集合由 T4i 最终锁定，231 中间态按 §1.5 Phase 2；T4g 独立阶段只断言「JS/Rust 探针键集均包含 T4g 31 键」（§9.1）。
- `mmShape`/`organic` 状态推进：完整路径（`opts=null` 与探针完整构建）推进；`opts.neededKeys≠null` 慢路径 mmShape 只读、organic 仅含键时推进；subset 仅含键时推进（§3.5/§4）。

### 2.3 数值 / 舍入 / 空值约定

- 全部 IEEE-754 f64；整数计数以 JS number 输出。
- **`round2` = `parseFloat(x.toFixed(2))`**：`dipTriggerDropPct`、`dipReboundPct`、`postPeakLiqPct`、`postPeakSmallBuyShareBnbPct`、`postPeakSmallBuyShareCntPct`、`postPeakLowAgeSec`、`reboundFromPostPeakLowPct`、`maxDrawdownFromPeakPct`（全部经 `richer_core::jsnum::to_fixed(…, 2)` + `parse_float`）。
- **`round4` = `parseFloat(x.toFixed(4))`**：`dipPreHighMcap`、`postPeakBuyBnb`、`_eprUpLegNetBnb`（写点锁存时已舍入，读点原样输出）。
- **`round1` = `parseFloat(x.toFixed(1))`**：`mmShapeBrokenSec`、`mmShapeBrokenStrictSec`、`waveBuyerStillLongPct`。
- **JS `Math.round(x*100)/100`（非 toFixed）**：`secSinceOrganicShape` 输出（**非负**：可输出 0、正数；`Math.round` 向 +∞ 取半，必须用 `richer_core::jsnum::round`；例 `1.005s→1`、`5.655s→5.66`，§7.4）。
- **原始未舍入**：14 个 `market*` 键全部是快照 field 原值（无任何 toFixed/round）；`computeMarketSnapshot` 的各 field 原值（`rocketRate/deathRate` 是比例非 %、`youngMeanRetPct` 是均值、`avgTradeBnb/totalBnb/bnbPerWallet/flowBuyBnb/flowSellBnb/flowBsRatio` 全 raw f64）。分类器轨迹字段（非因子键）亦 raw。
- **舍入函数**：全部 `toFixed` 必须走 `richer_core::jsnum::to_fixed` + `parse_float`（JS 二进制 quirk：`(0.35).toFixed(1)==="0.3"`、`(70.05).toFixed(1)==="70.0"`，§7.3）；不得用 Rust `format!`/`f64::round()`。
- **`-0`（B4 #6 修正）**：`parseFloat(x.toFixed(d))` / `Math.round` 路径在**负数极小值**落入舍入带时也会产 `-0`：实测 EPR 新峰净额 `-6e-8` → `parseFloat((-0.00006).toFixed(4))` 得 `-0`（`Object.is(upLegNetBnb,-0)===true`；`parseFloat((-0.00001).toFixed(2))` 亦 `-0`）。因此：
  - `-0` 不限于 market 原始减法：`upLegNetBnb`（可负）等 round 键同样可出现 `-0`；
  - `richer_core::jsnum::to_fixed` + `parse_float` 必须保留 f64 符号（`parse_float("-0.0000")` 必须得 `-0`），**不得用 `+0` 归一**；`encode/compare` 用 `$jsNumber:"-0"` 区分（`-0` ≠ `0`）；正常正数键输出 +0；
  - fixture `fa-t4g-epr-001` 增加 `upLegNetBnb=-0` 用例（§9.2）。
- **null vs 缺失（B2 修正：慢路径组级 all-or-nothing）**：
  - 完整路径 / `opts.neededKeys=null`：31 键**全部在场**（含空 state 的 7 个 0 + 24 个 null）；
  - `opts.neededKeys≠null` **慢路径**（`_buildFactorMap(state, now, {neededKeys})`）：返回键集为 T4i 的 base 445 + 条件组；T4g 键中：
    * `secSinceOrganicShape`：仅当有效键集含本键时发射（否则**缺席**）；含本键时有效键集并入 12 依赖并推进 latch；
    * **dip 5 键 = 组级 all-or-nothing**：`if (_needAny(_DIP_FACTOR_KEYS))` 计算全部 5 标量并**全部按真实状态发射**；**仅整组均未请求时** 5 键才取空态默认（`dipActive=0, dipPreHighMcap=null, dipReboundPct=0, dipTriggerDropPct=0, shakeoutReclaim=0`）；**无逐键 `_need` 过滤**；
    * **EPR 5 键 = 组级 all-or-nothing**：`if (_needAny(_EARLY_PULLBACK_HOLD_FACTOR_KEYS))` 调 `_earlyPullbackHoldFactors` 得 5 值并**全部按真实状态发射**；**仅整组均未请求时**取 `_EARLY_PULLBACK_HOLD_EMPTY`（5 键全 null）；无逐键过滤；
    * **market 14 键 = 组级 all-or-nothing**：`if (_needAny(_MARKET_SNAPSHOT_FACTOR_KEYS))` 调 `_getMarketSnapshot(now)` 得快照并 **14 键全部按真实值发射**；仅 14 键均未请求时 `_mkt=null` → 14 键全 **null** 在场；
    * `postPeakLiqPct`：单键 `_need('postPeakLiqPct')`——未请求时 **null** 在场；请求时 `postPeakLiqPctOf(_secVol)`；
    * `postPeakBuyBnb`/`postPeakSmallBuyShareBnbPct`/`postPeakSmallBuyShareCntPct`：无条件标量计算并在场（不看 neededKeys）；
    * `mmShapeBrokenSec`/`mmShapeBrokenStrictSec`：恒在场（慢路径只读；不推进）；
  - **subset 快路径**（`_buildSubsetFactorMap`，仅 `neededKeys ⊆ fast set` 且未持仓）：**逐键 `need(k)` 过滤**——只返回 requested ∪（若请求 organic 的 12 依赖）；dip/EPR/market 组内也只写 `need(k)` 的键（dip 组需 `needAny` 才计算，但计算后仍按 `need(k)` 写；EPR 同；market 同），不得把缺席补 null。
  - 实测（§7.9）：慢路径带活跃 dip 事件 + `neededKeys=['dipActive']` → 5 键全实值（`dipActive=1,dipPreHighMcap=100000,dipTriggerDropPct=-14,dipReboundPct=0,shakeoutReclaim=0`）；`neededKeys=['tokenAgeSec']` → 全默认；EPR 带峰 + `neededKeys=['upLegNetBnb']` → 5 键全实值；`['tokenAgeSec']` → 全 null。
- **NaN/Infinity**：`now`/`tick.timestamp`/`config` 非有限按 f64 TimeMs 语义传播（如 `postPeakLowAgeSec` 的 `now` 非有限 → NaN；`postPeakLiqPctOf` 对非数组→null；`computeMarketSnapshot` 见 §4.6.4）→ 按 T4a §9.1 用 `$jsNumber` 编码，不得静默转 null。
- **`_secVol` 稀疏数组（B8 定案）**：JS 是稀疏数组（下标=秒，空秒为 hole）；hole 与 `null` 在 `postPeakLiqPctOf` 中行为等价（都不 `>peak`、不 `>0`；写点 `||0` 与 hole/null 都当 0）。**编码定案：hole → JSON `null`**（`Vec<Option<f64>>` 双向：`None`↔`null`；`Some(x)`↔`encode_number(x)`；数组长度=最后一个已写秒+1；不新增 `$jsSparseArray`，不改 `core-fixture-codec.cjs`/`validateEncoded`）。state 快照若观察 `_secVol` 按该编码；因子输出不受影响。

### 2.4 顺序与结构

- `_dipHighDeque`：`Vec<DipHighPoint{ts: TimeMs, price: f64}>`，单调递减价格（队头=窗口最高），ts 递增（若乱序 ts 入队不保证）；长度不设硬上限但被 `ts - dq[0].ts > 15000` 裁剪 + 价格严格递减去重（→ 长度受窗口内不同高价数限制，实际很小）。`while last.price <= priceBnb pop` 再 push；`while ts - front.ts > 15000 shift`。
- `_eprRelDeque`：`Vec<EprDequePoint{ts: TimeMs, price: f64, seq: i64, cumBuyBefore: f64, cumSellBefore: f64, key: EprChainKey}>`，单调**递增**价格（`while last.price >= priceBnb pop` → 并列价保留最晚），`while front.ts < ts - 180000 shift`（严格执行 `<`，`ts == cutoff` 保留）；队头=最近 180s 内最低可靠价（并列取最晚）。
- `_eprPendingHeap`：**0-based 数组的二叉最小堆**（root=下标 0；父 `(i-1)>>1`；子 `2i+1`/`2i+2`），比较键 `_eprKeyCmp(entry.key)`；`push` 上推、`pop` 将末元素放根再下沉（先左子后右子，严格 `<` 才换）；惰性条目靠 `_eprWalletFirstBuyKey.get(w)` 与 `entry.key` **JS 引用相等**（`cur !== top.key`）跳过。**Rust 语义定案**：正常 ops 流因每次 `_eprOnPriceRow` 产生唯一 `seq`，结构相等与引用等价格（同 row 的 firstBuyKey 与堆条目共享同一 key 对象；更新 firstBuyKey 时新 key 的 `seq` 必不同）；Rust 按结构相等 `(bn,li,ts,seq)` 实现，**fixture 禁止用 `patchTokenState` 同时种 `_eprWalletFirstBuyKey` 与 `_eprPendingHeap` 使二者结构相同**（该 patch 组合在 JS 为不同引用而跳过、Rust 会晋升；标 `jsOnly`/不录制；§9.1）。堆数组物理顺序可见于 state 快照（§9.1）。
- `_eprPendingWallet`：`IndexMap<String, i64>`（JS `Map` 插入序）key=`_eprTickKey` → rowSeq；`_eprWalletNet`：`IndexMap<String, f64>`（lower wallet → 净 token）；`_eprWalletFirstBuyKey`：`IndexMap<String, EprChainKey>`；`_eprWaveMembers`：`IndexSet<String>`（lower wallet，插入序，与 JS Set 迭代序一致）。
- `_secVol`：`Vec<Option<f64>>`（长度=已写最大秒下标+1；洞为 None；下标 0..600）。写点 `match vec.get_mut(sec)` 若不足则 `resize(sec+1, None)` 再 `Some(v.unwrap_or(0)+bnb)`。
- 市场 `registry`：`IndexMap<String, MarketRec>`（插入序；快照遍历顺序影响浮点 `retSum` 累加序）；`fifo`：`Vec<String>`（push 尾 / shift 头）；`ringFlow`：定长 11 的数组 `Vec<MarketFlowSlot>`，每 slot `w: IndexMap<String, u8>`（mask 1 买 / 2 卖，lower wallet 插入序）。
- `_clsTicks`：`Vec<ClsTick{ts: TimeMs, isBuy: bool, bnbAmount: f64, priceBnb: f64, priceUsd: Option<f64>, blockNumber: Option<i64>, priceReliable: bool}>`（到达序；上限 1500；key 名/形状逐字见 §4.7）；afterFirst9s 状态字段见 §3.1。
- 输出 emission 顺序：`_buildFactorMap` 的 `neededKeys` 判断先于一切；`_mkt` 在字面量前算（memo 副作用）；`_postPeak*` 标量、dip 标量、EPR 5 键均在字面量前算；字面量内依次发射 EPR（L10715）、dip（L10781）、postPeak（L11308）、market（L11624）；字面量结束（L11651）+ `fdv` 覆盖（L11652）后，**T4h 投影/注入块（L11766–12065）在 T4g 尾三键之前执行**，最后一律是 T4g 尾三键：`mmShapeBrokenSec`（L12070）、`mmShapeBrokenStrictSec`（L12076）、`secSinceOrganicShape`（L12084）。**T4g 不重排/不覆盖 T4h 注入值，也不得把尾三键紧贴字面量**。`_noteMmShapeState` 读的 `factors` 已含 T4h 注入值（但只看 6 键）且在 organic 赋值之前；`_noteOrganicShapeState` 读的 `factors` 已在字面量内完整（12 依赖键已算）。`_clsTicks` 写点在 `_recentTicks`/`_clsTicks` 段（L3109–3117），在 `_marketOnTick`（L3123）之前、quiet 之前。

### 2.5 两阶段喂食（defer）下的 T4g 差异与跨路径终态分类（B7）

| 键/状态 | 直推路径 | defer 两阶段路径 | 跨路径性质（终态是否可断言等价） |
|---|---|---|---|
| dip 5 键 | priceReliable 内 `_updateDipState`（价格段） | 同左（价格段，与 wallet 无关）；两段 emit 都读到同 dip 状态 | **可断言直推≡defer 终态**（同事件集/同 now；键值在价格段 emit 即定值） |
| `secVol`/`postPeakLiqPct` | 价格段（L2568）每 tick 恰一次（不依赖 sender） | 同左；`_secVol` 累加序无关；`postPeakLiqPct` 读点纯函数 | **可断言终态等价**（浮点累加序可能尾差，round2 后通常同；不承诺 Object.is 跨累加序） |
| `postPeakBuyBnb`/两份额 | 价格段（L3090）每 tick 恰一次（不依赖 sender） | 同左；与钱包段无关 | **给定同 T4c `_postPeakReset` 序列**可断言终态等价（整数/布尔/round4 精确；浮点累加序同 tick 序则同）；T4c 未落地时只能 patch 测累计 |
| `mmShapeBrokenSec/Strict` **（不可断言终态等价）** | 每次 emit 的完整 build 推进（完整 build 尾）；状态取决于 factors（含钱包段字段） | 价格段 `processTick` emit 用价格段 factors 推进一次（钱包集合/窗口键可能为旧/缺）；`applyWalletTick` emit 同 tick.timestamp 再推进一次（同 now 重评，最后一次生效；乱序回推被 `now < lastEval` 跳过） | **路径相关：终态也可不同**。JS 实测（§7.11）：同 4 tick（T0..+1500，emit 开，末 build T0+2000）direct `since=T0+1000, brokenSec=1`；defer 正序 `since=T0+1500, brokenSec=0.5`；defer 逆序 `since=T0+2000, brokenSec=0`。原因：价格段 emit 时钱包段依赖键未到位，`since` 首次锁存时刻不同且不重置/不回退。**不得断言直推≡defer 终态；必须按 direct / defer 正序 / defer 逆序三臂分别录 JS 期望**（`_noteMmShapeState` 两段 factors 差异按 JS 录制） |
| `secSinceOrganicShape` **（不可断言终态等价）** | 完整 build 尾部推进 | 价格段 emit build 推进一次（factors 钱包段依赖键可能未回推）；`applyWalletTick` 同 ts 再推进一次；乱序回推且 ts 更早时被 `now < lastEval` 守卫跳过不倒退 | **路径相关：终态也可不同**。JS 实测（`_test_organic_shape_memory` 8 块真实 tick 流，emit 开，末 build T0+20000 非命中）：direct `lastMs=T0+4100, sec=15.9`；defer 正序同；**defer 逆序 apply `lastMs=null, sec=null`**（守卫跳过旧 ts wallet build，丢掉匹配帧）。**不得断言直推≡defer 终态；三臂分别录 JS 期望** |
| EPR 价格侧 4 键（`postPeakLowAgeSec/reboundFromPostPeakLowPct/maxDrawdownFromPeakPct/upLegNetBnb`） | 价格段数据面行 `_eprOnPriceRow`（不依赖 sender） | 同左（价格段每 tick 恰一次） | **可断言终态等价**（同 tick 序；含 `-0` 位型注意） |
| EPR `waveBuyerStillLongPct` / wallet 侧（`_eprWalletNet/firstBuyKey/waveMembers/heap`） | 钱包段 `_eprOnWalletRow`（直推在 processTick 内 `_applyWalletAggregation` 顶部） | 钱包段在 `applyWalletTick` 才跑；乱序回推按链序键 min + 最小堆惰性晋升 → 任意到达序收敛；`_eprPendingCount>0` 时该键强制 null（fail-closed），全部 pending 出队后出值；价格段 emit 时可能 null（pending 未清） | **全部 wallet 行 apply 完且 `pendingCount===0` 后**可断言终态与直推一致（`_test_early_pullback_hold_refined_factors` D1 5 种乱序排列）；**中间 emit（价格段）可为 null/旧 pending 态 → 路径相关，按事件序列录制** |
| market 14 键（**钱包三键不可断言同分钟终态等价**） | 价格段 `_marketOnTick` 用 `walletAddr` 记流量+钱包 | 价格段 `_marketOnTick` 传 null 只记流量/笔数；`applyWalletTick` 的 `_marketOnWalletTick` 补记真 sender 钱包（恰一次，不重计笔数/流量）；**分钟桶 memo** 见 §1.4-#10：价格段 emit 若冻结该分钟快照，同分钟 wallet 段 emit/最终 build 仍是冻结值（`activeWallets/Buyers/Sellers` 滞后到下一分钟） | 流量/笔数/额度/`newborn1h/cohort/rocket/death/youngMean` 在相同 tick 序列且**未被不同 memo 冻结抢先**时可断言终态等价（浮点容差）；**`marketActiveWallets10m/marketActiveBuyers10m/marketActiveSellers10m` 受「memo 冻结 + defer 补计时序」影响，同分钟终态可不同（direct=1 vs defer 同分钟 build=0，下一分钟解冻后一致），不得断言同 now 终态等价**；fixture 必须按 direct / defer 正序 / defer 逆序三臂分别录 |

- **跨路径终态等价的唯一可断言集合（B7 定）**：dip 5 键；`_secVol`/`postPeakLiqPct`；`postPeakBuyBnb`/两份额（给定同 T4c reset 序列）；EPR 价格侧 4 键；EPR `waveBuyerStillLongPct`（全部 apply 完且 `pendingCount=0` 后）；market 非钱包参与键（在相同 tick 序且 memo 未异形冻结时）。**不可断言集合**：`mmShapeBrokenSec/mmShapeBrokenStrictSec`（含 state `_mmShapeBrokenSinceMs/_mmShapeStrictBrokenSinceMs`）、`secSinceOrganicShape`（含 `_organicShapeLastMs/_organicShapeLastEvalMs`）、`marketActiveWallets10m/marketActiveBuyers10m/marketActiveSellers10m`（同分钟 memo 冻结下）。
- **fixture 规则**：`fa-t4g-defer-order-001` 与 `fa-t4g-random-*` 对 direct / defer 正序 / defer 逆序**三臂各自录制 JS 期望并逐臂对拍**；不得对上述不可断言组做跨臂终态相等断言；events 按 JS 事件序列逐条对拍（含价格段/钱包段 two-emit 差异）。

**两段各 emit 一次**（`emitFactors!==false`）：`processTick` 末尾 `_buildFactorMap(state, ts)`（L3225）；`applyWalletTick` 末尾 `_buildFactorMap(state, tick.timestamp)`（L4420）。消费侧按 `tx_hash:log_index` 去重。`applyWalletTick` 无 state 仍 throw（T4a 契约）。

### 2.6 TimeMs 字段类型清单与 T4a/T4b i64 放宽清单（B5 / R2）

**T4g 写入/读取的时间字段（全部 `TimeMs=f64`；null/缺席用 `Option<f64>`）**：
- `TokenState`（T4g 拥有）：`_dipHighDeque[].ts`、`_dipState.trigTs`、`_dipLastTriggerTs`、`_shakeoutState.trigTs/reclaimedAt/holdUntil`、`_mmShapeBrokenSinceMs`、`_mmShapeLastEvalMs`、`_mmShapeStrictBrokenSinceMs`、`_mmShapeStrictLastEvalMs`、`_organicShapeLastMs`、`_organicShapeLastEvalMs`、`_eprPeakAt`、`_eprPostPeakLowAt`、`_eprRelDeque[].ts`、`EprChainKey.ts`（heap/key 内）、`_clsTicks[].ts`、`_lastBigTickAt`。
- `EprChainKey` 类型定义（全片统一）：`struct EprChainKey { bn: Option<f64>, li: Option<f64>, ts: TimeMs, seq: i64 }`（JS 对象 `{bn, li, ts, seq}`；bn/li 为 null 或 number；链坐标判断 `bn.is_some() && li.is_some()`；比较按 §4.4.2；结构相等用于堆惰性跳过；状态键对象编码为 `{bn,li,ts,seq}`）。
- 市场模块单例时间字段：`MarketRegime.started_at: Option<TimeMs>`；`MarketRec{birth: TimeMs, last_ts: TimeMs, ...}`；`snapMinute: Option<f64>`（分钟键，非时间字段但 f64）；时间运算全 TimeMs。非时间/序号/计数保留整数：`_eprPeakSeq`、`_eprRowSeq`、`_eprPendingWallet` value、`_eprPendingCount`、`_eprWaveBuyerCount`、`_eprWaveStillLongCount`、`_postPeakBuyCnt`、`_postPeakSmallBuyCnt10`、`_afterFirst9sReliableCount`（JS number；Rust 用 i64/f64 输出一致，编码为 number）。
- T4g 读取的 T4a/T4c 时间字段：`createdAtMs`、`firstTickAt`、`_relHighestAt`（cls prune `peakCutoff = _relHighestAt || 0`）。
- 时间派生**非状态**量（局部/因子）：全部 f64；`secVol` 秒下标仍为 floor 后的整数索引（`Math.floor((ts-firstTickAt)/1000)`，TS 用 f64 运算）。

**T4a/T4b 现有 i64 → TimeMs(f64) 放宽清单（R2 全量；T4g 落地时必须同步改；既有整数 fixtures 值不变，须回跑 T4a/T4b parity 回归）**：

| # | 文件 / 符号（当前 HEAD `e073de03` 及工作树实际源码） | 当前 i64 | 改为 / 说明 |
|---:|---|---|---|
| 1 | `types.rs::FaTick.timestamp` + `FaTick::from_json`（`value_to_opt_i64`） | `Option<i64>` | `Option<TimeMs>`；`from_json` 用 `value_to_opt_f64`（保留缺失/null 语义；`block_number`/`log_index` 仍 `Option<i64>`） |
| 2 | `types.rs::EventTick.timestamp`（当前 `i64`）+ `EventTick::to_json`（当前 `Value::Number(self.timestamp.into())`）+ 构造点 `process_tick.rs` 首段 emit 与 `wallet.rs` apply emit | `i64` / `Value::Number` | `TimeMs`（f64）；`to_json` 用 `jsnum::encode_number(self.timestamp)`（非整数/NaN/±Inf/-0 经 `$jsNumber` 保留）；两构造点传 f64 `ts` |
| 3 | `types.rs::TradedBlockPrice.ts` + `state.rs::_traded_block_prices: Vec<TradedBlockPrice>` + 写点 `process_tick.rs` step 34.2（push 与 tail `last.ts = ts`）+ `encode.rs::traded_block_json`（`Value::Number(e.ts.into())`）与 `decode_traded_blocks`（`decode_i64`） | `i64` | ts 改 `TimeMs`；写点直接存 f64 ts；`traded_block_json` 用 `encode_number(e.ts)`；`decode_traded_blocks` 的 `ts` 改 `decode_f64`（缺失默认 `0.0`；`blockNumber` 仍 i64） |
| 4 | `types.rs::TokenInfo.created_at_ms` + `TokenInfo::from_json` | `Option<i64>` | `Option<TimeMs>`；`from_json` 用 `value_to_opt_f64`（registerToken 缺省 now；比较/编码按 f64） |
| 5 | `lifecycle.rs`: `register_token(now_ms)`, `prune_stale_tokens(now_ms)`, `should_skip_tick_build(now_ms)`, `build_factor_map(now_ms)`, `build_trigger_factor_map(now_ms)`, `get_factor_keys(now_ms)`, `prune_recent_ticks/prune_rel_price_trend/prune_activity_events/prune_bundle_events(now_ms)`；`factor_map.rs::build_factor_map_inner(now_ms)` | `i64` | 全部改 `TimeMs`（f64）；`age` 计算用 f64；返回值计数（prune 数等）保持 i64 |
| 6 | `lifecycle.rs::truthy_or_zero_i64`（`prune_stale_tokens` 用于 `last_tick_at`/`created_at_ms` 比较） | `i64 -> i64` | 改 `truthy_or_zero_f64(TimeMs) -> f64`，实现 JS `x || 0`（0/-0/NaN 假→0；非零保留；±Inf 保留）；prune 的 `now - last_alive > max_age_ms` 用 f64 |
| 7 | `state.rs::TokenState::new(token_address, created_at_ms)` 与 `created_at_ms: i64` | `i64` | `created_at_ms: TimeMs`；`new(..., created_at_ms: TimeMs)`；所有调用点（register_token 等）传 f64 |
| 8 | `state.rs`: `prune_recent_ticks_at(now_ms)`, `prune_activity_events_at(now_ms)`, `prune_bundle_events_at(now_ms)` | `i64` | `TimeMs` |
| 9 | T4b `activity.rs`: `write_activity_wallet_segment(..., ts: i64, ...)`、`activity_factors(now_ms)`（L106）、`tiny_buy_crowd_factors(now_ms)`、`crowd_wallets_30s(now_ms)`、`traded_blk_win(now_ms, window_ms)`；局部 `max_ts_buy`（当前 `0i64`）随 ts 用 f64 | `i64` | `ts`/`now_ms` 全部 `TimeMs`；内部比较/差值用 f64；事件 `ts` 以 `encode_number` 写入；计数/序号保持 i64 |
| 10 | T4b `momentum.rs`: `push_rel_price_trend(..., ts: i64, ...)`、`update_dip_state_hook(_state, _ts: i64, ...)`、`prune_rel_price_trend_at(now_ms)`、`scan_recent_ticks_with_fp(now_ms)`、`scan_recent_ticks_with_params(now_ms)`、`crash_rise_factors(now_ms)`（及 L207/L253/L318/L346 的 `now_ms`） | `i64` | 全部 `TimeMs`；`_relPriceTrend` 元素 `ts` 用 `encode_number(ts)`；`update_dip_state_hook` 参数改 `TimeMs`（T4g 实现时替换为 `dip::update_dip_state`，调用点签名一致）；`now = now_ms`（去掉 `as f64`） |
| 11 | T4b `block_window.rs`: `update_block_chain(..., ts: i64, ...)`, `recent_max_block_rise_pct(now_ms)` | `i64` | `ts`/`now_ms` 改 `TimeMs`；`ts_f = ts`；block number 仍 i64 |
| 12 | T4b `quiet_burst.rs`: `snapshot_quiet_exit(..., ts: i64, ...)`, `quiet_state_update(..., ts: i64, ...)`, `burst_state_update(..., ts: i64, ...)`, `quiet_burst_factors(now_ms)`（及 L232 等） | `i64` | 全部改 `TimeMs`；内部 `ts_f`/gap 用 f64；`_quiet_surge_start_ts`/`_burst_wave_start_ts` 写 f64；`last_tick_at` 比较用 `Option<f64>` |
| 13 | T4b `gaps.rs`: `update_tick_gaps(ts, prev_tick_at)`, `update_substantial_watermark(ts, ...)`, `gap_idle_factors(now_ms)`；以及 `update_substantial_watermark` 的 `last_substantial_tick_at = Some(js_max_i64(old, ts))`（当前 L84） | `i64` / `Option<i64>` / `js_max_i64` | `ts`/`now_ms`/`prev_tick_at` 改 `TimeMs`/`Option<TimeMs>`；`last_substantial_tick_at` max 改 `js_max2(old, ts)`（f64 JS `Math.max`，NaN 传播）；`block_gap_ring_update` 的块号 gap 仍 i64 |
| 14 | T4b `t4b_factors.rs::build_t4b_factors(now_ms)`（L57 等）、`quiet_burst.rs::quiet_burst_factors(now_ms)`、`gaps.rs::gap_idle_factors(now_ms)`、`block_window.rs::recent_max_block_rise_pct(now_ms)` 及 `activity.rs`/`momentum.rs` 其余 `now_ms` 入口 | `i64` | 全部改 `TimeMs` |
| 15 | `process_tick.rs::state.last_tick_at = Some(js_max_i64(prev, ts))`（当前 L497，QA 记 HEAD L475） | `js_max_i64` | 改 `Some(js_max2(prev, ts))`（`prev: f64`；JS `Math.max(Number(lastTickAt), ts)` 语义：NaN 传播、+0 胜 -0）；import 换 `js_max2` |
| 16 | `wallet.rs` ts 入口：`tick.timestamp.unwrap_or(0)`（L47/L194）、`ts_opt = tick.timestamp.map(\|v\| v as f64)`（L164）、`apply_wallet_tick` 的 `match tick.timestamp { Some(v) if v != 0 => v, ... }`（L222）及 `EventTick{timestamp: ts}`（L313） | `i64` / `as f64` | 全部直接为 `TimeMs` f64（去掉 `as f64` 截断）；falsy 判定保持 JS `!ts`（`0/-0/NaN` 均 falsy）；事件时间用 f64 与 `encode_number` |
| 17 | `types.rs::FaTick::from_json` 的 `value_to_opt_i64(get("timestamp"))`（QA 记 `FaTick::from_value`） | `Option<i64>` | 改 `value_to_opt_f64`（与 #1 同一字段；`block_number`/`log_index` 仍 `value_to_opt_i64`） |
| 18 | `types.rs::PositionSeed.buy_time: Option<i64>`、`from_buy_time(ms: i64)`、`from_encoded` 的 `value_to_opt_i64`（`buyTime`）；T4b `momentum.rs` 的 `buy_time_number` 接触点 | `Option<i64>` / `i64` | **即次同步放宽**：`Option<TimeMs>`，`from_buy_time(ms: TimeMs)`，`from_encoded` 用 `value_to_opt_f64`；`buy_time_number()` 保持 JS number 语义；T4f 落盘沿用 f64（不再二次迁移） |
| 19 | `state.rs` T4a/T4b 时间状态字段：`first_tick_at`, `last_tick_at`, `highest_price_at`, `last_price_at`, `_first_trade_at_ms`, `_rel_highest_at`, `_first_buy_at`, `_recent_cum_start_ts`；`_last_long_tick_gap_end_at`, `last_substantial_tick_at`, `_quiet_surge_start_ts`, `_burst_wave_start_ts`；时间映射 `_act_block_ts`(values), `_wallet_first_seen_ts`, `_wallet_first_buy_ts`；T4e 既有时间映射 `_block_first_ts_all`/`_launch_blk_first_ts`（values） | `i64`/`Option<i64>`/map values `i64` | 全部改 `TimeMs`/`Option<TimeMs>`/map values `f64`；`_act_block_ts`/`_block_first_ts_all`/`_launch_blk_first_ts` 的 key（block number）仍 i64；block/logIndex/seq/count 保持 i64。后续切片时间字段（`_bundle_counting_since`, `_last_exit_at`, `_famous_big_buy_last_at`, `_smart_big_buy_last_at`, `_smart_any_buy_last_at`, `_inflow_event_at` 等）由 T4d/T4f 落地时同步改 f64，T4g 不读不写；若当前 HEAD 已存在必须一并改类型但不得改变语义（登记 T4d/T4f 前置） |
| 20 | `state.rs` T4g 自身占位（T4g 实现时直接强类型）：`_dip_last_trigger_ts`, `_mm_shape_broken_since_ms`, `_mm_shape_last_eval_ms`, `_mm_shape_strict_broken_since_ms`, `_mm_shape_strict_last_eval_ms`, `_epr_peak_at`, `_epr_post_peak_low_at`, `_last_big_tick_at` | `Option<i64>` / `i64` | 改 `Option<f64>` / `f64`；`_organic_shape_*` 已 `Option<f64>`；`_dip_state/_shakeout_state/_epr_*` JSON 对象内 ts 以 f64 编解码 |
| 21 | `encode.rs` 时间字段：`createdAtMs`、`firstTickAt`、`lastTickAt`、`highestPriceAt`、`lastPriceAt`、`_firstTradeAtMs`、`_relHighestAt`、`_firstBuyAt`、`_recentCumStartTs`、`_lastLongTickGapEndAt`、`lastSubstantialTickAt`、`_quietSurgeStartTs`、`_burstWaveStartTs`、`_actBlockTs`(values)、`_walletFirstSeenTs`、`_walletFirstBuyTs` 等；`traded_block_json`/`decode_traded_blocks`；patch 对应 `decode_*_i64` | `opt_i64_json`/`Value::Number(i64)`、patch `decode_*_i64`/`decode_i64` | 改为 `encode_number(f64)`/`decode_f64`/`decode_opt_f64`（`$jsNumber` 可编码 NaN/±Inf/-0；安全整数仍精确）；`traded_block_json` 用 `encode_number(e.ts)`、`decode_traded_blocks` 用 `decode_f64(e.ts)`；`_actBlockTs` map key 仍 block i64、value decode_f64；`_walletFirstSeenTs`/`_walletFirstBuyTs` values f64；`blockNumber`/block 键/`_lastChainBlock`/`_lastChainLogIdx` 仍 i64 |
| 22 | 递归/辅助：任何 `js_max_i64`/`js_max(prev, ts)` 用于**时间**的比较（`process_tick.rs::last_tick_at`、`gaps.rs::last_substantial_tick_at`） | `js_max_i64` | 改 `js_max2` f64；仅 block number gap（如 `block_gap_ring_update` 的 `bn - last`）保留 `js_max_i64` |
| 23 | `scripts/rust-parity/fa-t4a-fixture-harness.cjs` 与 `scripts/rust-parity/fa-t4b-fixture-harness.cjs`（**路径笔误更正**：不是 `fa-t4a/t4b-fixture-harness.cjs` 目录/单文件） | 固定 patch `Date.now` 返回数字；op `now`/`timestamp` | 两个 harness 均支持 `$jsNumber` 解码到 `now/clock.nowMs/tick.timestamp`（含 NaN/±Inf/小数/-0）；`clock.nowMs` 缺省仍数值；T4g harness 继承并扩展，不重复写死 |

**验收口径**：完成上表后，对 HEAD 当前 `richer-fa` 全库 grep 检查必须**无剩余时间语义 i64**（允许保留 i64 的仅 `block_number`/`log_index`/block 号、`seq`、计数/索引、`trade_count`/`soldN`、`PositionSeed` 的 `buy_time` 已改 f64；`_rebought`/`_entry_weak_zhuang_shape` 等布尔哨兵保持 i64/原类型）。Rust 单元/parity 必须重跑 T4a 27 + T4b 既有 fixtures，既有整数值输出字节不变（整数 f64 编码仍 number），新增非整数/NaN/±Inf 用例覆盖各入口。

**JS 非有限/非整数 `now` 行为（f64 TimeMs 下必须可测）**：
- `processTick` 的 `timestamp` 是 `ts`：非零真值即可（非整数/字符串? 按 JS 原样，typed f64 只接数值；字符串/非数值旧行为由 JS 直接报错/比较，fixture 用数值）；`dip`/`EPR`/`postPeak`/`market`/`cls` 全部用 `ts` 运算。
- `buildFactorMap` 的 `now`：
  * `now=NaN`：所有数值比较 false；`dip` 非有限视为事件不过期；`mmShapeBrokenSec` 返回 0（`finite` 守卫）；`organic` 返回 null 且**不改状态**；`postPeakLowAgeSec` 得 `NaN`；`market` `mk=NaN`（`snapMinute===NaN` 永假，重算且不命中 memo，见 §4.6.4）。
  * `now=±Infinity`：同非 finite 分支；`postPeakLowAgeSec` 得 ±Infinity→`parseFloat("Infinity")`/`"-Infinity"`（`toFixed`? JS `(Infinity).toFixed(2)` 返回 `"Infinity"`；`(-Infinity).toFixed(2)="-Infinity"` → parseFloat=Infinity/-Infinity）；按 JS 实测录制，`$jsNumber` 编码。
  * 非整数 ms（如 `1700000000000.5`）：所有减法保留小数；输出 round/floor 按 JS；`mmShape`/`organic` 等 `toFixed`/`Math.round` 逐字。
  * `now=0`：有效值（不回落 Date.now），`market` `mk=0` quirk（§4.6.2）。

---

## 3. TokenState / 模块级状态字段与写点

> T4a `state.rs` 已为全部字段预留占位（`Vec<Value>`/`Option<Value>` 等，见 `rust/crates/richer-fa/src/state.rs:68–185`）；T4g 应替换强类型并保持编码兼容（T4a/T4b/T4c 测试不得回退）。`shared.rs:8–24` 的 `MarketRegimePlaceholder` 由 T4g 填实。

### 3.1 TokenState 字段（T4g 读写）

| JS 字段 | 初值 / 形状 | T4g 读写 | Rust 建议类型 |
|---|---|---|---|
| `_secVol` | `[]`（稀疏数组，下标秒 0..600） | T4g 写（价格段 L2568）/读（`postPeakLiqPctOf`） | `Vec<Option<f64>>` |
| `_postPeakBuyBnb` | `0` | T4c 清零（L3018）/T4g 累计（L3094）/读 | `f64` |
| `_postPeakBuyCnt` | `0` | 同上 | `f64`（JS number，计数；Rust 可用 i64 但编码为 number；注意 JS `Number(state._postPeakBuyCnt) \\|\\| 0`） |
| `_postPeakSmallBuyBnb08` | `0` | 同上（`<0.08` 买额累加） | `f64` |
| `_postPeakSmallBuyCnt10` | `0` | 同上（`<0.1` 买笔计数） | `f64` |
| `_dipHighDeque` | `[]` | T4g 写/内部维护 | `Vec<DipHighPoint{ts:TimeMs, price:f64}>`（ts=f64 TimeMs，§2.6） |
| `_dipState` | `null` | T4g 写（触发/更新/过期清除）/读 | `Option<DipState{trig_ts:f64, pre_high_price:f64, drop_pct:f64, trough_price:f64, rebound_pct:f64}>` |
| `_dipLastTriggerTs` | `null` | T4g 写（触发时=ts，永不清） | `Option<f64>` |
| `_shakeoutState` | `null` | T4g 写（触发时创建/收复/过期清除）/读 | `Option<ShakeoutState{trig_ts:f64, pre_high_price:f64, reclaimed_at:Option<f64>, hold_until:Option<f64>, last_price:f64}>` |
| `_mmShapeBrokenSinceMs` | `null` | T4g 写/读 | `Option<TimeMs>`（= `Option<f64>`；state.rs 占位 `Option<i64>` 必须放宽，§2.6） |
| `_mmShapeLastEvalMs` | `null` | T4g 写/读 | `Option<TimeMs>` |
| `_mmShapeStrictBrokenSinceMs` | `null` | 同构 strict | `Option<TimeMs>` |
| `_mmShapeStrictLastEvalMs` | `null` | 同构 strict | `Option<TimeMs>` |
| `_organicShapeLastMs` | `null` | T4g 写（最近匹配 now，永不清）/读 | `Option<TimeMs>` |
| `_organicShapeLastEvalMs` | `null` | T4g 写（as-of 单调水位）/读 | `Option<TimeMs>` |
| `_eprHasPeak` | `false` | T4g 写/读 | `bool` |
| `_eprPeakPrice` | `0` | T4g 写（首可靠/严格新峰） | `f64` |
| `_eprPeakAt` | `0` | 同上（=ts） | `TimeMs`（f64；state.rs 占位 i64 放宽） |
| `_eprPeakSeq` | `-1` | 同上（=seq） | `i64` |
| `_eprPeakKey` | `null` | 同上（=`EprChainKey`） | `Option<EprChainKey>` |
| `_eprPostPeakLow` | `0` | T4g 写（首峰/新峰=price；严格更低才刷新） | `f64` |
| `_eprPostPeakLowAt` | `0` | 同上（=ts） | `TimeMs`（f64；state.rs 占位 i64 放宽） |
| `_eprRowSeq` | `0` | T4g 写（每条数据面行 `seq = rowSeq++`） | `i64` |
| `_eprCumBuy` | `0` | T4g 写（数据面买 bnb 累计） | `f64` |
| `_eprCumSell` | `0` | T4g 写（数据面卖 bnb 累计） | `f64` |
| `_eprRelDeque` | `[]` | T4g 维护/读 | `Vec<EprDequePoint{ts:TimeMs, price:f64, seq:i64, cum_buy_before:f64, cum_sell_before:f64, key:EprChainKey}>` |
| `_eprUpLegNetBnb` | `null` | T4g 写（新峰时 round4 重算锁存） | `Option<f64>` |
| `_eprPendingWallet` | `new Map()` | T4g 写（价格段登记）/删（applyWalletTick 出队） | `IndexMap<String, i64>` |
| `_eprPendingCount` | `0` | T4g 写/读 | `i64` |
| `_eprWalletNet` | `new Map()` | T4g 写（wallet 段） | `IndexMap<String, f64>` |
| `_eprWalletFirstBuyKey` | `new Map()` | T4g 写/读 | `IndexMap<String, EprChainKey>` |
| `_eprWaveMembers` | `new Set()` | T4g 写/读 | `IndexSet<String>` |
| `_eprWaveBuyerCount` | `0` | T4g 写/读 | `i64` |
| `_eprWaveStillLongCount` | `0` | T4g 写/读 | `i64` |
| `_eprPendingHeap` | `[]` | T4g 维护 | `Vec<EprHeapEntry{w:String, key:EprChainKey}>`（0-based 二叉堆；物理序保真） |
| `_clsTicks` | `[]` | **T4g 写/裁剪**（`_maintainCls`；§4.7） | `Vec<ClsTick{ts:TimeMs, is_buy:bool, bnb_amount:f64, price_bnb:f64, price_usd:Option<f64>, block_number:Option<i64>, price_reliable:bool}>` |
| `_relHighestPriceUsd` | `0` | T4g 写（`_maintainCls` 且新 BNB 可靠峰；§4.7） | `f64` |
| `_afterFirst9sPeakPriceBnb` | `0` | T4g 写 | `f64` |
| `_runningMinAfterFirst9sBnb` | `Infinity` | T4g 写/读 | `f64`（初值 `f64::INFINITY`） |
| `_beforeFirst9sPeakMinBnb` | `Infinity` | T4g 写/读 | `f64`（初值 `f64::INFINITY`） |
| `_afterFirst9sReliableCount` | `0` | T4g 写/读 | `i64`（JS number） |
| `_lastBigTickAt` | `null` | T4g 写（`_maintainCls`；`>=clsBigTickBnb`；直接赋值无 max） | `Option<TimeMs>` |

只读依赖字段：`firstTickAt`、`createdAtMs`、`totalSupply`、`_relPriceBnb`、`_relHighestPriceBnb`、`_relHighestAt`、`_positions`（仅 `applyWalletTick` 的 T4f 逻辑；T4g 无直接读）、`tokenAddress`（market registry key）。**时间字段类型**：`createdAtMs`/`firstTickAt` 与 `_relHighestAt` 均须为 `TimeMs(f64)`（§2.6）；`_clsTicks`/afterFirst9s 族为 OPB 专用非因子状态（B3 T4g 认领；其它切片不得实现）。

### 3.2 模块级（进程级单例，跨 FA 实例共享；`shared.rs`）

| JS 变量 | 形状/初值 | 语义 |
|---|---|---|
| `_marketFeedEnabled` | `false` | 开关；缺省关 → 全部市场写点 no-op、读点全 null、`computeMarketSnapshot` null |
| `_marketRegime` | `null`（on 时创建） | `{startedAt: Option<TimeMs>, registry: IndexMap<String,MarketRec{birth:TimeMs,firstPrice:Option<f64>,lastPrice:Option<f64>,lastRelPct:Option<f64>,peakRelPct:Option<f64>,lastTs:TimeMs}>, fifo: Vec<String>, ringFlow: Vec<MarketFlowSlot{k:f64,b:f64,s:f64,n:f64,w:IndexMap<String,u8>}> (len 11), snapMinute: Option<f64>, snap: Option<MarketSnapshot>}` |

- `setMarketFeedEnabled(on)`（static）：
  ```
  _marketFeedEnabled = !!on
  if (_marketFeedEnabled && !_marketRegime) _marketRegime = { ...新对象... }
  if (!_marketFeedEnabled) _marketRegime = null
  ```
  - `on=true` 且已 enabled + regime 存在 → **不重建**（保留已累计数据）；
  - `on=true` 从 disabled 来 → 新建全空 regime；
  - `on=false` → 清 regime（`getMarketRegistrySize()===0`）；再 `true` 重建。
- `isMarketFeedEnabled()` 返回 bool；`getMarketRegistrySize()` 返回 `regime ? registry.size : 0`。
- **复位要求**：JS 测试/fixture 通过 `setMarketFeedEnabled(false)`（或重 require 模块）隔离；Rust `SharedFaState::set_market_feed_enabled` 已实现同款（`shared.rs:110–117`）；`resetShared` 建议同时 `market_feed_enabled=false; market_regime=None`（§9.6 Q1）。

### 3.3 `processTick` 写点与精确槽位（JS 行号）

```
(1) L2466–2471 首 tick 块（T4a）
    state.firstTickAt 为 null → firstTickAt=ts
      → _marketRegisterBirth(tokenAddress, state, ts)                 [T4g，L2470]
(2) L2521–2541 资金/毕业口径（T4a）
(3) L2543–2557 计数（T4a）
(4) L2559–2563 lifetimeVolumes（T4a）
(5) L2568–2574 _secVol 累计                                           [T4g]
    if (bnbAmount > 0) {
      sec = Math.floor((ts - state.firstTickAt) / 1000)
      if (sec >= 0 && sec <= POST_PEAK_LIQ_MAX_SEC /*600*/) {
        if (!state._secVol) state._secVol = []
        state._secVol[sec] = (state._secVol[sec] || 0) + bnbAmount
      }
    }
(6) L2575–2694 其它价格段写点（T4a/T4d/T4b/T4e，见各 spec）
(7) L2695–2697 priceOutlier / priceReliable（T4a）
(8) L2701–2713 EPR 数据面判定 + 价格行                             [T4g]
    _eprRowOutlier = tick.price_outlier === true ? true
                     : (priceOutlier === true && tick.price_outlier !== false)
    _eprDataPlane  = !_eprRowOutlier && priceBnb > 0 && bnbAmount >= EPR_DUST_BNB(0.001)
    _eprReliable   = priceReliable && !_eprRowOutlier
    _eprRowSeq = -1
    if (_eprDataPlane)
      _eprRowSeq = _eprOnPriceRow(state, tick, {isBuy,bnbAmount,ts,priceBnb,newReliable:_eprReliable})
(9) L2715–2729 钱包段或 defer 分派
    if (!deferWallet)
      _applyWalletAggregation(state, tick, {isBuy,bnbAmount,tokenAmount,blockNumber,
                                            eprDataPlane:_eprDataPlane, eprRowSeq:_eprRowSeq})
        → 函数最顶部 L3682: if (vars.eprDataPlane === true) _eprOnWalletRow(state,tick,vars)  [T4g]
    else if (_eprDataPlane)
      key = _eprTickKey(tick)
      if (!state._eprPendingWallet.has(key)) {
        state._eprPendingWallet.set(key, _eprRowSeq); state._eprPendingCount++
      }
(10) L2731–2775 priceAccepted 块（T4a）/ `_pushPriceSeriesPoint`（T4c）
(11) L2785–3088 priceReliable 块：
     - L2786–2853 T4a/T4c（_relPriceBnb/_relFirstPrice/_firstBuyPrice/flapP0 等）
     - L2861 state._relPriceTrend.push({ts,price,blk})                  [T4b]
     - L2863 this._updateDipState(state, ts, priceBnb)                  [T4g]  ← 必须在 push 之后、块链之前
     - L2870–2884 _tradedBlockPrices 链（T4a）
     - L2886–2889 T4b（max5s/max10s/pruneRelPriceTrend）
     - L2894–2902 回调族（T4c）
     - L2971–2973 cls `_relHighestPriceUsd`（`_maintainCls`；条件 `priceBnb > state._relHighestPriceBnb`（旧峰值，T4c L3014 更新前）→ `Number(tick.price_usd) > 0 ? tick.price_usd : 0`）  [T4g，§4.7]
     - L2977–2984 cls afterFirst9s（`_maintainCls && firstTickAt!==null && ts-firstTickAt >= clsFirstWindowMs(9000)`；count++/runningMin/peak/beforeMin）[T4g，§4.7]
     - L2988–3010 RSI 秒/5m bar（T4c）
     - L3014–3023 可靠价峰链（T4c）：若 priceBnb > _relHighestPriceBnb →
          _relHighestPriceBnb=priceBnb; _relHighestAt=ts;
          _postPeakBuyBnb=0; _postPeakBuyCnt=0;
          _postPeakSmallBuyBnb08=0; _postPeakSmallBuyCnt10=0;
          _postPeakReset = true
     - L3025–3027 pend fire peak（T4f）
     - L3029–3087 单块跌幅链 + 块成交/卖压状态（T4b/T4e）
(12) L3090–3098 峰后买入累计                                             [T4g]
     if (!chainLate && !_postPeakReset && state._relHighestPriceBnb > 0
         && isBuy && bnbAmount > 0 && state.firstTickAt !== null
         && ts - state.firstTickAt <= POST_PEAK_LIQ_MAX_SEC * 1000) {
       state._postPeakBuyBnb += bnbAmount
       state._postPeakBuyCnt += 1
       if (bnbAmount < 0.08) state._postPeakSmallBuyBnb08 += bnbAmount
       if (bnbAmount < 0.1)  state._postPeakSmallBuyCnt10 += 1
     }
(13) L3100–3102 state._recentTicks.push(...) + _pruneRecentTicks（T4a/T4b）
(14) L3104–3117 分类器轨迹（`_maintainCls`，T4g 全部实现，§4.7）：
     if (this._maintainCls) {
       state._clsTicks.push({ts, isBuy, bnbAmount, priceBnb,
         priceUsd: Number(tick.price_usd) > 0 ? tick.price_usd : null,
         blockNumber, priceReliable});
       if (bnbAmount >= this._fp.clsBigTickBnb /*0.05*/) state._lastBigTickAt = ts;
       this._pruneClsTicks(state, ts);
     }
     // false：push/`_lastBigTickAt`/prune 全跳过；`_relHighestPriceUsd`/afterFirst9s 也在价格段跳过
(15) L3119–3124 this._marketOnTick(tokenAddress, ts, isBuy, bnbAmount, priceBnb, priceReliable,
                                   deferWallet ? null : walletAddr)     [T4g]  ← 在 quiet 状态机之前
(16) L3126–3220 quiet/burst/lastTickAt/gap/足额水位（T4b）
(17) L3222–3248 若 emitFactors !== false → _buildFactorMap(state, ts) → 推进 mmShape/organic + emit
```

**槽位顺序要点**：
- `_marketRegisterBirth` 在 `firstTickAt` 赋值后、`firstBlockNumber` 之前；
- `_secVol` 在 `firstTickAt` 已设后的流量段（首 tick 记 `sec=0`）；
- EPR 价格行在 `_applyWalletAggregation`/pending **之前**（wallet 段需要 `_eprRowSeq`）；它只依赖 T4a 的 `priceOutlier/priceReliable`，不依赖 `priceAccepted` 块（后者在其后）；
- `_updateDipState` 在 `_relPriceTrend.push` 之后、`_tradedBlockPrices` 之前（T4b QA B2 / T4c §5.3(a) 已约定）；它只看 `priceReliable` tick；
- `_postPeakBuy` 在 priceReliable 块**之外**（可处理 chainLate 排除与 non-reliable buy 计入），且在 `_recentTicks.push` 之前；必须先拿到同 tick 的 `_postPeakReset`；
- `_marketOnTick` 在 `_recentTicks`/`_clsTicks` 之后、quiet 状态机之前；用局部 `priceReliable`（非 `priceAccepted`）；
- 末尾 emit 调完整 build → 推进 mmShape/organic（若 `emitFactors!==false`；`emitFactors:false` 不 build、不推进、不 emit）。

### 3.4 `applyWalletTick` / `_applyWalletAggregation` 写点

```
applyWalletTick(tick, opts):
  L4373–4380 tokenAddress/timestamp 空返回 null；无 state → throw（T4a）
  L4381 walletDeferredApplied++
  L4383–4392 isBuy/bnbAmount/tokenAmount/blockNumber/priceBnb/smartBotEligible
  L4394–4395 this._marketOnWalletTick(tick.timestamp, isBuy, tick.sender_address || tick.trader_address || null)  [T4g]
  L4397–4408 EPR pending 出队：
     key = _eprTickKey(tick)
     if (state._eprPendingWallet.has(key)) {
       _eprRowSeq = state._eprPendingWallet.get(key)
       state._eprPendingWallet.delete(key)
       if (state._eprPendingCount > 0) state._eprPendingCount--
       _eprDataPlane = true
     } else { _eprDataPlane=false; _eprRowSeq=-1 }
  L4410–4412 _applyWalletAggregation(state, tick, {isBuy,bnbAmount,tokenAmount,blockNumber,
              smartBotEligible, deferred:true, eprDataPlane, eprRowSeq})
     → 函数顶部 L3680–3684：if (vars.eprDataPlane === true) _eprOnWalletRow(state, tick, vars)  [T4g]
  L4414–4416 _noteSlamEvent（T4f）
  L4418–4440 若 emitFactors!==false → _buildFactorMap(state, tick.timestamp)（推进 mmShape/organic；同 old ts）+ emit
```

- 直推路径 `_applyWalletAggregation` 由 `processTick` L2719 调用（`deferred` 缺省 falsy、`eprDataPlane` 为当 tick 数据面布尔、`eprRowSeq` 为 `_eprOnPriceRow` 返回 seq）；钱包段在 `processTick` 中位置是 L2718（**在 priceAccepted/priceReliable 块之前**——JS 原生顺序：wallet 段先于价格段后半；T4a/T4c 已指出）。
- `_eprOnWalletRow` 最先执行，先于 T4d 任何钱包聚合（不共享 `_walletNetTokens`，独立 `_eprWalletNet`）。
- `_marketOnWalletTick` 先于 `_applyWalletAggregation`（只补钱包 mask；流量/笔数价格段已计）。

### 3.5 `_buildFactorMap` / `_buildSubsetFactorMap` 读点与状态推进

- `_buildFactorMap(state, now, opts=null)`：
  - L9749–9759：`_rawNeededKeys = opts?.neededKeys ? Set(...) : null`；`_needOrganicShape = !_rawNeededKeys || _rawNeededKeys.has('secSinceOrganicShape')`；`_neededKeys = (_rawNeededKeys && _needOrganicShape) ? new Set([..._rawNeededKeys, ...12 deps]) : _rawNeededKeys`；`_need(k) = !_neededKeys || has(k)`；`_needAny(ks)` 同理。
  - L9859：`const _mkt = _needAny(_MARKET_SNAPSHOT_FACTOR_KEYS) ? this._getMarketSnapshot(now) : null;`（**调用即可能写 memo**）。
  - L10472–10480：`_postPeakBuyBnb`/`_postPeakSmallBuyShareBnbPct`/`_postPeakSmallBuyShareCntPct` 标量（**无条件计算**，不看 neededKeys）。
  - L10593–10612：`_dipActive/_dipTriggerDropPct/_dipPreHighMcap/_dipReboundPct/_shakeoutReclaim` 默认初始化；若 `_needAny(_DIP_FACTOR_KEYS)` 则按 state/now **计算全部 5 个标量**，字面量 L10781–10786 **全部发射实值**（组级 all-or-nothing，无逐键过滤）；仅整组未请求时全取默认 0/null（B2）。
  - L10613–10615：`const _epr = _needAny(_EARLY_PULLBACK_HOLD_FACTOR_KEYS) ? this._earlyPullbackHoldFactors(state, now) : _EARLY_PULLBACK_HOLD_EMPTY;` 字面量 L10715–10719 **全发 5 键**（任一请求→5 实值；整组未请求→5 null；B2）。
  - 字面量内发射：EPR（L10715–10719）、dip（L10781–10786）、`postPeakLiqPct`（L11302，单键 `_need` 门控）、`postPeakBuyBnb`/两份额（L11308–11310，无条件）、market 14（L11624–11639，`_mkt ? field : null`；任一请求→14 键全实值，整组未请求→14 键全 null，B2）。
  - 字面量结束（`};` L11651 + fdv L11652 + 渐进键追加）→ **T4h 注入投影块（L11766–12065；须在 T4g 尾三键之前）** → T4g 尾三键（不得紧贴字面量/不得覆盖 T4h 值）：
    - L12070 `if (!_neededKeys) this._noteMmShapeState(state, now, factors);`
    - L12071 `factors.mmShapeBrokenSec = this._mmShapeBrokenSecAt(state, now);`
    - L12076 `if (!_neededKeys) this._noteMmShapeStrictState(state, now, factors);`
    - L12077 `factors.mmShapeBrokenStrictSec = this._mmShapeBrokenStrictSecAt(state, now);`
    - L12084–12086 `if (_needOrganicShape) factors.secSinceOrganicShape = this._noteOrganicShapeState(state, now, factors);`
- `_buildSubsetFactorMap(state, now, neededKeys)`（T4i 调度；前置 `neededKeys ⊆ _SUBSET_FAST_KEY_SET` 且 `_positions.size===0`）：
  - `_wantOrganicShape = neededKeys.has('secSinceOrganicShape')`；`_effNeeded = _wantOrganicShape ? neededKeys ∪ 12 deps : neededKeys`；`need/needAny` 基于 `_effNeeded`；仅 `need(k)` 的键写入 `factors`。
  - market：`if (needAny(_MARKET_SNAPSHOT_FACTOR_KEYS)) { _mkt=_getMarketSnapshot(now); if (need(k)) factors[k]=... }`（L9234–9251）。
  - dip/shakeout：`if (needAny(_DIP_FACTOR_KEYS)) { ...每键 need 才写... }`（L9252–9269）。
  - EPR：`if (needAny(_EARLY_PULLBACK_HOLD_FACTOR_KEYS)) { const _epr = this._earlyPullbackHoldFactors(state, now); for (k of 5) if (need(k)) factors[k]=_epr[k]; }`（函数内 L9570 附近）。
  - organic：末尾 `if (_wantOrganicShape) factors.secSinceOrganicShape = this._noteOrganicShapeState(state, now, factors);`（L9737–9741）。
  - **不含** mmShape 2 键、postPeakBuy 3 键、postPeakLiqPct（都不在 `_SUBSET_FAST_KEY_LIST` → 请求它们时 `_canUseSubsetFactorMap` 为 false，回落 `_buildFactorMap(state, now, {neededKeys})` 慢路径）。
- `buildTriggerFactorMap(token, now, neededKeys)`（L4458–4471）：`neededKeys` 假值（null/undefined）→ `_buildFactorMap(state, now)` 完整路径（推进 mmShape/organic）；`neededKeys` 非空且未持仓且全部在 fast list → `shouldSkipTickBuild` 后 `_buildSubsetFactorMap`；否则慢路径 `_buildFactorMap(state, now, {neededKeys})`（mmShape 只读；organic 仅当请求本键时推进）。
- `buildFactorMap(token, now)` 完整路径恒推进 mmShape/organic。

---

## 4. 子模块精确语义

### 4.1 dip / shakeout（`_updateDipState` + 读点）

#### 4.1.1 写点 `_updateDipState(state, ts, priceBnb)`（L6334–6380；仅 `priceReliable` tick 调用）

逐行伪代码（JS 语义，f64）：

```
dq = state._dipHighDeque || (state._dipHighDeque = [])
while (dq.length && dq[last].price <= priceBnb) pop_back()
push_back({ts, price: priceBnb})
while (dq.length && ts - dq[0].ts > 15000) pop_front()          // 严格 >；ts==front+15000 保留
high15 = dq[0].price

st = state._dipState
if (st && ts - st.trigTs > 15000) { state._dipState = null; st = null }  // 严格 >；恰 15000 仍存活
if (!st && high15 > 0) {
    cooldownOk = state._dipLastTriggerTs === null
                 || ts - state._dipLastTriggerTs > 60000          // 严格 >
    if (cooldownOk) {
        dropPct = (priceBnb / high15 - 1) * 100
        if (dropPct <= -12) {                                     // 恰 -12 触发（含）
            st = {trigTs: ts, preHighPrice: high15, dropPct,
                  troughPrice: priceBnb, reboundPct: 0}
            state._dipState = st
            state._dipLastTriggerTs = ts
            state._shakeoutState = {trigTs: ts, preHighPrice: high15,
                                    reclaimedAt: null, holdUntil: null,
                                    lastPrice: priceBnb}
        }
    }
}
if (st) {
    if (priceBnb < st.troughPrice) st.troughPrice = priceBnb      // 严格 <
    st.reboundPct = st.troughPrice > 0 ? (priceBnb / st.troughPrice - 1) * 100 : 0
}
sh = state._shakeoutState
if (sh) {
    if (sh.reclaimedAt === null) {
        if (ts - sh.trigTs > 300000) { state._shakeoutState = null; sh = null }  // 严格 >
        else {
            sh.lastPrice = priceBnb
            if (priceBnb >= sh.preHighPrice) {                    // >= 收复
                sh.reclaimedAt = ts
                sh.holdUntil = ts + 60000
            }
        }
    } else if (ts > sh.holdUntil) {                                // 严格 >
        state._shakeoutState = null; sh = null
    } else {
        sh.lastPrice = priceBnb                                    // 含等于 holdUntil 的 tick
    }
}
```

要点：
- 触发 tick 自身 `priceBnb` 成为 `troughPrice`、`reboundPct=0`；`dropPct` 存原始 double（读点再 round2）。
- 新事件不要求旧事件已过期：只有旧事件过期（`ts-trig > 15000`）后才在 `!st` 分支尝试新触发；旧事件仍在存活期不可能重复触发。冷却从**上次触发 ts** 起 60s 严格 `>`。
- `_shakeoutState` 只在**新触发时创建**（即使旧 shakeout 对象还在？触发路径要求 `!st`；但 `_shakeoutState` 独立可能未过期（未收复 5min 窗）——此时若新 dip 触发会直接覆盖 `_shakeoutState`（新对象替换旧对象）；实现按 JS 赋值即可）。
- `_shakeoutState` 过期清除只发生在写点（有新可靠价 tick 时）；读点不修改 state。
- 队列去重：`while last.price <= priceBnb pop` → 队列严格递减（从左到右价格递减）；同价新 tick 保留新 ts；旧 tick 若 ts 更早仍按到达序 push（价格递减规则仍成立；时间窗 `ts - dq[0].ts > 15000` 依 ts 差，乱序回退 ts 可能导致负差不清）。
- `high15 > 0` 守卫；`priceBnb` 由 `priceReliable` 保证 >0。
- `DIP_WINDOW_MS = DIP_EPISODE_MS = 15000`、`DIP_COOLDOWN_MS = 60000`、`DIP_TRIGGER_DROP_PCT = -12` 为模块常量，非 factorParams。

#### 4.1.2 读点（完整/慢路径 L10595–10612 + 字面量 L10781–10786；subset L9252–9269）

```
_dipSt = (_dipRaw && !(finite(now) && now - _dipRaw.trigTs > 15000)) ? _dipRaw : null
启动默认：dipActive=0, dipTriggerDropPct=0, dipPreHighMcap=null, dipReboundPct=0, shakeoutReclaim=0
若 _dipSt:
  dipActive = 1
  dipTriggerDropPct = parseFloat(_dipSt.dropPct.toFixed(2))
  dipPreHighMcap = state.totalSupply > 0
                   ? parseFloat((_dipSt.preHighPrice * state.totalSupply).toFixed(4)) : null
  dipReboundPct = parseFloat((_dipSt.reboundPct || 0).toFixed(2))
_shakeoutReclaim = (_sh && _sh.reclaimedAt !== null && finite(now)
                    && now >= _sh.reclaimedAt && now <= _sh.holdUntil
                    && _sh.lastPrice >= _sh.preHighPrice) ? 1 : 0
```

- `finite(now)` = `typeof now === 'number' && Number.isFinite(now)`；**`now` 非有限时 `_dipSt` 视为不过期**（`!(false)` → 保留），但 `shakeoutReclaim` 的 `_nowOk` 为 false → 0。这是实测（源码口径）。
- 读点判断 `now - trigTs > 15000`，因此同 tick `now = trigTs`、`trigTs+15000` 均 active；`+15001` 非 active（三个 dip 数值键回落 0/0/null；但 state `_dipState` 未被读点清除）。
- 读点不修改 state；`dipPreHighMcap` 的 `totalSupply>0` 用 `state.totalSupply` 原值（0/缺失 → null）。
- `dipTriggerDropPct` 为负数（round2，例 -12.73）；**`dipReboundPct` 正常写点恒 ≥0**（写点先 `if (price < trough) trough = price` 再 `(price/trough - 1)*100`：trough 以下更新后=0，之上回弹为正/持平 0；仅当 state 被 `patchTokenState` 外部种为负值时读点 `(st.reboundPct || 0).toFixed(2)` 仍按 round2 原样输出，实测正常流无负值）。
- subset 路径只在 `needAny(_DIP_FACTOR_KEYS)` 时计算、按 `need(k)` 写键（值同完整路径）。

### 4.2 mmShape（mm-shape-monitor 纯函数 + 两个状态机 + 读点）

#### 4.2.1 `mm-shape-monitor.js` 两纯函数（FA 调用面）

常量（冻结对象；模块级常量非 factorParams）：
- 宽松 `MM_SHAPE_LOOSE_KEYS`（6 键，检查顺序即此序）：`['blockGapLe1Pct16','tradesPerSecSinceLaunch','actTotalBnb','bundle2WalletBnbSharePct','bundle2WalletBnbShareWinPct','currentVsLaunchPct']`；
- 宽松线 `MM_SHAPE_LOOSE_LINES`：`{blockGapLe1Pct16:60, tradesPerSecSinceLaunch:1.0, actTotalBnb:0.29, bundle2WalletBnbSharePct:40, bundle2WalletBnbShareWinPct:40}`；`MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT=70`；
- 严格 `MM_SHAPE_STRICT_KEYS` 同 6 键；`MM_SHAPE_STRICT_LINES`：`{blockGapLe1Pct16:75, tradesPerSecSinceLaunch:1.25, actTotalBnb:1.0, bundle2WalletBnbSharePct:50, bundle2WalletBnbShareWinPct:50}`；`MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT=75`；
- 其它常量：`MM_SHAPE_BROKEN_MIN_SEC=3`、`MM_SHAPE_EXEMPT_BUY_TYPES`（10 个类型 id）；这些不被 FA 本片使用（策略/门层消费，见 §1.3）。

```
_isFiniteNum(v) = typeof v === 'number' && Number.isFinite(v)

isMmShapeAliveLoose(factors):
  if (!factors) return null
  for k of KEYS: if (!_isFiniteNum(factors[k])) return null
  for k of Object.keys(LINES): if (factors[k] < LINES[k]) return false
  if (factors.currentVsLaunchPct < 70) return false
  return true
isMmShapeAliveStrict：同构，lines 75/1.25/1.0/50/50/50，curVs < 75 → false
```

- 三态：`true` 全部过线 / `false` 任一子句严格 `<` 线（或 curVs `<` 下沿）/ `null` 任一键缺失或非有限数（`NaN`/`Infinity`/字符串/`null`/`undefined`）。
- 恰在线（等于线）算过（`<` 才破位）；`currentVsLaunchPct` 无上界（仅下沿）。
- `factors` 空对象 `{}` → null；`factors=null/undefined` → null。`-Infinity` 非 finite → null。

#### 4.2.2 宽松/严格状态机

```
_noteMmShapeState(state, now, factors):
  if (typeof now !== 'number' || !Number.isFinite(now)) return      // 不改任何字段
  if (state._mmShapeLastEvalMs !== null && now < state._mmShapeLastEvalMs) return
      // 单调守卫：now 小于上次评估 → 整段跳过（lastEval 不变，brokenSince 不倒退）
  alive = isMmShapeAliveLoose(factors)
  if (alive === true)       state._mmShapeBrokenSinceMs = null
  else if (alive === false) { if (state._mmShapeBrokenSinceMs === null)
                                state._mmShapeBrokenSinceMs = now }
  else                      state._mmShapeBrokenSinceMs = null       // 证据不足清零
  state._mmShapeLastEvalMs = now
```

- 同 `now`（`now === lastEval`）**允许重评**，最后一次生效（`alive=true` 清 / `false` 若已 null 才置 / `null` 清）；注意 `alive=false` 且 `since` 已非 null 时**保持原起点**（连续破位不重置）。
- `alive=null`（含 factors=null）清起点（fail-closed 于豁免：缺证据不累计破位时长）。
- `since` 一旦置为数值，只在 alive true/null 时清 null，不会置「未来」。
- 严格版 `_noteMmShapeStrictState` 同构，字段独立：`_mmShapeStrictBrokenSinceMs` / `_mmShapeStrictLastEvalMs`，谓词 `isMmShapeAliveStrict`；宽松状态不受严格调用影响，反之亦然。

读数：

```
_mmShapeBrokenSecAt(state, now):
  since = state._mmShapeBrokenSinceMs
  if (since === null || since === undefined) return 0
  if (typeof now !== 'number' || !Number.isFinite(now) || now < since) return 0
  return parseFloat(((now - since) / 1000).toFixed(1))
```

- 严格版同构（`_mmShapeStrictBrokenSinceMs`）。
- 例：`since=1000, now=1349 → (0.349).toFixed(1)="0.3"`；`now=1350 → (0.35).toFixed(1)="0.3"`（二进制 quirk！）；`now=1250 → (0.25).toFixed(1)="0.3"`；`now=71050 → 70.05.toFixed(1)="70.0"` → 70（§7.3）。
- 读点不修改 state；`now` 小于 since 时 0（不出现负值）。

#### 4.2.3 发射/推进条件

- 完整 build（`!_neededKeys`）：**先** `_noteMmShapeState(state, now, factors)` 再 `factors.mmShapeBrokenSec = _mmShapeBrokenSecAt(state, now)`；严格同理；两键**恒在场**（含慢路径 `_neededKeys≠null`，但慢路径不调用 note，只读旧状态）。`neededKeys=null`（含 `buildFactorMap`/`buildTriggerFactorMap(null)`/`processTick`/`applyWalletTick` emit）走完整路径 → 推进。
- 同 tick 内 `_noteMmShapeState` 用**本帧完整 factors**（含 T4a/T4b/T4c/T4e/T4d 全部输出）判定 6 键；`neededKeys` 慢路径不推进、读旧 `since` 与 `now`。
- `applyWalletTick` 的 emit 用 `tick.timestamp`（可能早于 lastEval → 被单调守卫跳过；若同 ts 则重评）。

### 4.3 organic（`_isOrganicShapeMatched` + `_noteOrganicShapeState`）

#### 4.3.1 谓词 `_isOrganicShapeMatched(factors)`（L1460–1487）

14 子句 / 12 唯一键（顺序固定，短路求值；每子句先 `_finiteNum(v)` 否则 false）：

| # | 子句 | 键 |
|---|---|---|
| 1 | `tokenAgeSec >= 3` | `tokenAgeSec` |
| 2 | `actTotalBnb >= 2.1` | `actTotalBnb` |
| 3 | `tradesPerSecSinceLaunch >= 1.5` | `tradesPerSecSinceLaunch` |
| 4 | `blockGapLe1Pct16 >= 80` | `blockGapLe1Pct16` |
| 5 | `bundle2WalletBnbSharePct >= 60` | `bundle2WalletBnbSharePct` |
| 6 | `firstBlockBuySupplyPct < 25`（**严格**） | `firstBlockBuySupplyPct` |
| 7 | `launchBundleClusterSharePct <= 40` | `launchBundleClusterSharePct` |
| 8 | `currentVsLaunchPct >= 80` | `currentVsLaunchPct` |
| 9 | `currentVsLaunchPct <= 300` | 同上 |
| 10 | `tradedBlkCount >= 5` | `tradedBlkCount` |
| 11 | `tradedBlkCount <= 70` | 同上 |
| 12 | `minMaxBlockSpan >= 5` | `minMaxBlockSpan` |
| 13 | `gmgnRouterBuySharePct <= 60` | `gmgnRouterBuySharePct` |
| 14 | `riseSpeed >= 450` | `riseSpeed` |

- `!factors` → false；任一键缺失/`null`/`NaN`/`±Infinity`/字符串 → 该子句 false（整体 false）；**禁止把 null 隐式当 0 比较**。
- 与 `_ORGANIC_SHAPE_DEPENDENCY_KEYS` 12 键一致（顺序 `tokenAgeSec, actTotalBnb, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundle2WalletBnbSharePct, firstBlockBuySupplyPct, launchBundleClusterSharePct, currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan, gmgnRouterBuySharePct, riseSpeed`）。
- 边界实测：`firstBlockBuySupplyPct=25` → false（需 <25；24.99 true）；`currentVsLaunchPct=80`/`300` true，`79.99`/`300.01` false；`tradedBlkCount=5`/`70` true，`4.99`/`70.01` false；其余子句恰线 true（`>=`/`<=`）；`riseSpeed=450` true，`449.99` false。

#### 4.3.2 latch `_noteOrganicShapeState(state, now, factors)`（L6456–6465）

```
if (!_finiteNum(now)) return null
if (state._organicShapeLastEvalMs === null || now >= state._organicShapeLastEvalMs) {
    if (_isOrganicShapeMatched(factors)) state._organicShapeLastMs = now
    state._organicShapeLastEvalMs = now
}
lastMs = state._organicShapeLastMs
if (lastMs === null || lastMs === undefined || !_finiteNum(now) || now < lastMs) return null
return Math.round(((now - lastMs) / 1000) * 100) / 100
```

- **只写最近匹配时刻，永不清零**；`_organicShapeLastEvalMs` 是单调水位（`now < lastEval` 不推进不倒退，仍按旧 lastMs 出值；`now == lastEval` 允许重评——相同 now 重复评估允许，最后一次生效）。
- `now` 非有限 → 立即返回 null 且**不改状态**（即使已有 lastMs）。
- 先更新 latch 再读键：当前帧满足输出 `0`（`Math.round(0)/100 = 0`，注意 `Object.is(0)` 正零）；从未满足或 `now < lastMs` → `null`（fail-closed）。
- 输出用 JS `Math.round`（正数半入：`(1.234)*100=123.4→123→1.23`；`5.655*100=565.5→566→5.66`；`1.005*100=100.49999999999999→100→1`）。不是 toFixed。
- 匹配位于 `now` 时返回 0；若之后无新匹配，返回值随时间增大（`now` as-of 由调用方传入）；例 lastMs=T0，now=T0+29990 → 29.99；now=T0+30010 → 30.01。
- 状态字段 `_organicShapeLastMs/_organicShapeLastEvalMs` 初始 null；`clearBuyState` **不重置**（entry property token 级；`_test_organic_shape_memory` A1 断言）。
- live 混时钟域（注释 L6450–6454）：单一 `_organicShapeLastEvalMs` 单调；墙钟 build 可能把水位推前，随后 tick-ts 更早的 build 跳过推进（不倒退不覆写），ts 追平后恢复推进。

#### 4.3.3 发射/依赖键物化

- 完整路径：`_needOrganicShape = true` → 字面量后 `factors.secSinceOrganicShape = _noteOrganicShapeState(state, now, factors)`（恒在场；空 state → null 且 lastEval=now）。
- `opts.neededKeys` 慢路径：仅当 `_rawNeededKeys.has('secSinceOrganicShape')` 时 `_needOrganicShape=true`，且有效键集并入 12 依赖（使 T4a/T4b/T4c/T4e 的 `_need` 对这些依赖为真、实际取值）；不含本键 → 不并入依赖、不发射（**键缺席**）、零状态变化。
- subset 快路径：仅当 `neededKeys.has('secSinceOrganicShape')` 时 `_wantOrganicShape=true`，`_effNeeded = neededKeys ∪ 12 deps`（12 依赖键都在 `_SUBSET_FAST_KEY_LIST` 中）；返回值 = requested ∪ deps 恰等于该集合（若 requested 含重复/已有键去重）；调用同一 `_noteOrganicShapeState`，latch 推进与完整路径一致（`_test_organic_shape_memory` H/I/J 对拍）。
- `cheap` 预筛：`secSinceOrganicShape` 在 `_TRIGGER_CHEAP_KEY_LIST`（L1382）；cheap 集走 subset 时同样物化 12 依赖并推进（T4i 消费）。

### 4.4 EPR（`early_pullback_hold_refined`）

#### 4.4.1 数据面/可靠价判定（processTick L2701–2729）

```
_eprRowOutlier = tick.price_outlier === true
                 ? true
                 : (priceOutlier === true && tick.price_outlier !== false)
_eprDataPlane  = !_eprRowOutlier && priceBnb > 0 && bnbAmount >= EPR_DUST_BNB(0.001)
_eprReliable   = priceReliable && !_eprRowOutlier
if (_eprDataPlane) _eprRowSeq = _eprOnPriceRow(state, tick, {isBuy,bnbAmount,ts,priceBnb,newReliable:_eprReliable})
else               _eprRowSeq = -1
```

- `priceReliable` 已含 `!chainLate && priceBnb>0 && !priceOutlier && bnbAmount>=minPriceUpdateBnb(0.002)`。
- 数据面不含 `price_outlier:true` 行；`price_outlier:false` 行即使引擎 `priceOutlier` 为真仍入数据面（`_eprDataPlane` 可为真），但 `_eprReliable` 因 `priceReliable=false` 为 false（不入峰/deque）；`price_outlier` 缺失/null/非 boolean true → 用引擎 `priceOutlier`。
- chainLate 行：`priceReliable=false` → 不入可靠价（不更新峰/low/deque/upLeg），但数据面照计（`_eprRowOutlier` 取决于 row flag/引擎 priceOutlier；chainLate 的 `priceOutlier` 在 T4a 恒 false，故若 row 非 outlier 且 bnb>=0.001 则数据面 true、`_eprReliable=false`）→ cumBuy/cumSell 与 seq 照常累计（`_test_early_pullback_hold_refined_factors` A5）。
- 尘 tick `<0.001` 不入数据面（不分配 seq、不累计、不建峰、不登记 pending）；`0.001` 恰线入数据面；非可靠数据面 `0.001~0.002`（含等于 0.002？等于 0.002 时 bnb>=minPriceUpdate 则可能可靠；<0.002 非可靠）入数据面但不建峰；`priceBnb<=0` 不入。

#### 4.4.2 Chain key / 比较 / Tick key / 最小堆

```
_eprChainKey(tick, ts, seq):
  bnRaw = (tick.block_number != null && tick.block_number !== '') ? Number(tick.block_number) : NaN
  liRaw = (tick.log_index != null && tick.log_index !== '') ? Number(tick.log_index) : NaN
  hasChain = Number.isFinite(bnRaw) && Number.isFinite(liRaw)
  return { bn: hasChain ? bnRaw : null, li: hasChain ? liRaw : null, ts, seq }

_eprKeyCmp(a, b):
  if (!a || !b) return a === b ? 0 : (a ? 1 : -1)
  ac = a.bn !== null && a.li !== null; bc = b.bn !== null && b.li !== null
  if (ac && bc) {
      if (a.bn !== b.bn) return a.bn - b.bn
      if (a.li !== b.li) return a.li - b.li
      if (a.ts !== b.ts) return a.ts - b.ts
      return a.seq - b.seq
  }
  if (a.ts !== b.ts) return a.ts - b.ts
  return a.seq - b.seq
```

- `Number("")` 等：空串/node 空值视为缺；`"10"`→10；`"x"`→NaN→缺。bn/li 任一缺 → 两侧回退 ts/seq（即使另一侧有完整链坐标）。
- 比较返回 `a-b` 的符号：**`≤0`（含 0）表示 a 不晚于 b；`>0` 表示 a 晚于 b**（JS 注释 L7032 与实测：`cmp(K1 bn10, K2 bn9)=1`（a 更晚）；`_eprSyncWaveMembers` 用 `_eprKeyCmp(heap[0].key, pk) <= 0`、firstBuyKey 更新用 `_eprKeyCmp(key, fk) < 0`）；Rust 实现返回 `Ordering`/`i8` 时符号须一致；相等（同 bn/li/ts/seq）→ 0（若对象引用相同或值相同）。
- `_eprTickKey(tick)` 逐字：
  ```
  tx = tick.tx_hash != null ? String(tick.tx_hash) : ''
  li = tick.log_index != null ? String(tick.log_index) : ''
  bn = tick.block_number != null ? String(tick.block_number) : ''
  if (tx) return 't|' + tx + '|' + li            // tx 非空串（"0xabc" 等）；li 可为空
  if (bn !== '' && li !== '') return 'b|' + bn + '|' + li
  return 'f|' + bn + '|' + li + '|' + tick.timestamp + '|' + (tick.trade_type || '')
         + '|' + (tick.bnb_amount || 0) + '|' + (tick.token_amount || 0)
  ```
  - 实测：`{tx_hash:"0xabc",log_index:3,block_number:5,...}` → `t|0xabc|3`；`{tx_hash:"0xabc",log_index:null}` → `t|0xabc|`；`{tx_hash:"",log_index:3,block_number:5}` → `b|5|3`；`tx_hash:null,li:null,bn:null` → `f|||1700000000000|sell|0.5|0`；`tx_hash:null,li:0,bn:0` → `b|0|0`（0 是合法值，`String(0)` 非空）。
  - **JS 强制语义**：`tx_hash/log_index/block_number` 统一经 JS `String()`（数字/布尔按 JS 转换：`0→"0"`、`true→"true"`）；`trade_type || ''`、`bnb_amount || 0`、`token_amount || 0` 按 JS truthy/`||`；fixture 若引入数字型 tx_hash/block_number 必须与 JS `String()`/`Number()` 一致（typed Rust 侧建议 tick key 由原始值按 JS 字符串化规则生成，不得用调试格式/科学计数差异；非有限 bnb/token `String(NaN)` 等按 JS `String()` 行为）。
- `_eprHeapPush(state, entry)`：push 尾、上浮（父 `(i-1)>>1`；`cmp(parent, i) <= 0` 停；交换）；`_eprHeapPop(state)`：top=h[0]、last=pop；若 h 非空 → h[0]=last、下沉（`l=2i+1,r=l+1`；先与左严格 `<` 选最小、再与右严格 `<`；`m===i` 停；交换）；返回 top。空堆不会调用 pop（sync 有 `heap.length>0` 守卫）。

#### 4.4.3 价格段 `_eprOnPriceRow(state, tick, {isBuy,bnbAmount,ts,priceBnb,newReliable})`（L7114–7154）

```
seq = state._eprRowSeq++                       // 返回旧值，state 增 1
cumBuyBefore = state._eprCumBuy
cumSellBefore = state._eprCumSell
if (isBuy) state._eprCumBuy += bnbAmount else state._eprCumSell += bnbAmount
cumBuyAfter = state._eprCumBuy; cumSellAfter = state._eprCumSell
if (!newReliable) return seq
key = _eprChainKey(tick, ts, seq)
dq = state._eprRelDeque
while (dq.length > 0 && dq[last].price >= priceBnb) dq.pop()
dq.push({ts, price: priceBnb, seq, cumBuyBefore, cumSellBefore, key})
while (dq.length > 0 && dq[0].ts < ts - EPR_WAVE_WINDOW_MS /*180000*/) dq.shift()
if (!state._eprHasPeak) {
    state._eprHasPeak = true
    state._eprPeakPrice = priceBnb
    state._eprPeakAt = ts
    state._eprPeakSeq = seq
    state._eprPeakKey = key
    state._eprPostPeakLow = priceBnb
    state._eprPostPeakLowAt = ts
    wb = dq[0]
    state._eprUpLegNetBnb = parseFloat(((cumBuyAfter - wb.cumBuyBefore)
                                      - (cumSellAfter - wb.cumSellBefore)).toFixed(4))
    _eprSyncWaveMembers(state)
} else if (priceBnb > state._eprPeakPrice) {
    state._eprPeakPrice = priceBnb
    state._eprPeakAt = ts
    state._eprPeakSeq = seq
    state._eprPeakKey = key
    state._eprPostPeakLow = priceBnb
    state._eprPostPeakLowAt = ts
    wb = dq[0]
    state._eprUpLegNetBnb = parseFloat(((cumBuyAfter - wb.cumBuyBefore)
                                      - (cumSellAfter - wb.cumSellBefore)).toFixed(4))
    _eprSyncWaveMembers(state)
} else if (priceBnb < state._eprPostPeakLow) {
    state._eprPostPeakLow = priceBnb
    state._eprPostPeakLowAt = ts
}
return seq
```

- 数据面行**每条**（buy/sell）递增 `_eprRowSeq` 并累计 cumBuy/cumSell（含非可靠数据面行）；只有 reliable 行继续建 deque/峰。
- 首可靠价即首峰：`_eprHasPeak=true`、peak=low=price、`upLegNetBnb`=本行净额（deque 只有本点，wb=本点，cumBefore 为本行前）。
- 峰刷新严格 `>`；相等高价**不刷新**峰/low/age（`else if < low` 也不执行）；相等低点不重置 low/age（`priceBnb < postPeakLow` 严格 `<`）；新峰时 low 重置=peak、lowAt=ts（即使新峰前的 low 更低也重置）。
- `wb = dq[0]` 是当前（含本行）180s 内最低可靠价点；`upLegNetBnb` = 从该点（含）到当前行的数据面净买（buy 累计−sell 累计），round4 锁存（不随非新峰行重算）。
- deque 并列价保留最晚（pop `>=`）；180s 窗严格 `front.ts < ts-180000` 淘汰；`ts` 非降时窗单调；ts 回退时可能负差不清。
- `_eprSyncWaveMembers(state)`：
  ```
  pk = state._eprPeakKey; if (!pk) return
  heap = state._eprPendingHeap
  while (heap.length > 0 && _eprKeyCmp(heap[0].key, pk) <= 0) {
      top = _eprHeapPop(state)
      cur = state._eprWalletFirstBuyKey.get(top.w)
      if (!cur || cur !== top.key) continue          // 惰性失效（Rust：结构不等）
      if (state._eprWaveMembers.has(top.w)) continue
      state._eprWaveMembers.add(top.w)
      state._eprWaveBuyerCount++
      if ((state._eprWalletNet.get(top.w) || 0) > 0) state._eprWaveStillLongCount++
  }
  ```
- 注意：`_eprSyncWaveMembers` 仅在首峰/新峰时调用；新峰边界推进时把 firstBuyKey `≤` 新峰键的 pending 钱包晋升为首波成员。

#### 4.4.4 钱包段 `_eprOnWalletRow(state, tick, vars)`（L7162–7194）

```
walletRaw = tick.sender_address || tick.trader_address || null
if (!walletRaw) return
w = String(walletRaw).toLowerCase()
key = _eprChainKey(tick, tick.timestamp, vars.eprRowSeq)   // seq = 该 tick 价格段分配的 rowSeq
net = state._eprWalletNet; first = state._eprWalletFirstBuyKey; members = state._eprWaveMembers
netBefore = net.get(w) || 0
wasMember = members.has(w)
wasLong = wasMember && netBefore > 0
if (vars.isBuy === true) {
    fk = first.get(w)
    if (!fk || _eprKeyCmp(key, fk) < 0) {
        first.set(w, key)
        pk = state._eprPeakKey
        if (!wasMember && pk && _eprKeyCmp(key, pk) <= 0) {
            members.add(w); state._eprWaveBuyerCount++
        } else if (!wasMember) {
            _eprHeapPush(state, { w, key })
        }
    }
}
if (vars.tokenAmount > 0) {
    delta = vars.isBuy === true ? vars.tokenAmount : -vars.tokenAmount
    net.set(w, netBefore + delta)
}
nowNet = net.get(w) || 0
nowMember = members.has(w)
nowLong = nowMember && nowNet > 0
if (nowLong !== wasLong) state._eprWaveStillLongCount += nowLong ? 1 : -1
```

- 只认数据面行（由 `applyWalletTick` pending 出队或直推 `eprDataPlane===true` 保证）；`walletRaw` 空 → 直接 return（不产生任何状态变化/计数）。
- wallet 键小写；firstBuyKey 只对**买行**更新，且严格早于才更新（同 key 不更新/不重复入堆）；若钱包已是成员（`wasMember`）不会重复入堆/重复计数，但仍更新 firstBuyKey（用于后续惰性判断/审计）与净持仓。
- 新加入成员（`!wasMember && pk && key<=pk`）**立即**计入 buyerCount；`stillLong` 在该行净持仓更新后通过 `nowLong !== wasLong` 增减（如果该行是买且净仍>0 → +1；若先有卖行使 net<0 再买仍<0 → 不加）。入堆的钱包（key > pk）不成为成员，直到后续新峰 `_eprSyncWaveMembers` 晋升。
- 乱序回推收敛：firstBuyKey 取链序 min；heap 惰性（JS `cur !== top.key` 对象引用相等；Rust 按结构相等，正常流 seq 唯一等价，**禁止 patch 同时种相等结构 key**，§2.4/§9.1）；成员加入只发生一次（Set）；stillLong 通过 `nowLong !== wasLong` 增量并在晋升时初始累加 → 终态与顺序无关（前提：全部 wallet 行最终 apply）。
- 异常：`vars.eprRowSeq = -1` 时为非数据面，调用方不会调用本函数。

#### 4.4.5 读点 `_earlyPullbackHoldFactors(state, now)`（L7202–7225）

```
out = { postPeakLowAgeSec:null, reboundFromPostPeakLowPct:null,
        maxDrawdownFromPeakPct:null, upLegNetBnb:null, waveBuyerStillLongPct:null }
if (state._eprHasPeak) {
    peak = state._eprPeakPrice; low = state._eprPostPeakLow
    out.postPeakLowAgeSec = parseFloat(Math.max(0, (now - state._eprPostPeakLowAt) / 1000).toFixed(2))
    out.reboundFromPostPeakLowPct = (low > 0 && state._relPriceBnb > 0)
        ? parseFloat(((state._relPriceBnb / low - 1) * 100).toFixed(2)) : null
    out.maxDrawdownFromPeakPct = peak > 0
        ? parseFloat(((peak - low) / peak * 100).toFixed(2)) : null
    out.upLegNetBnb = state._eprUpLegNetBnb
}
if (state._eprPendingCount === 0 && state._eprWaveBuyerCount > 0) {
    out.waveBuyerStillLongPct = parseFloat((100 * state._eprWaveStillLongCount / state._eprWaveBuyerCount).toFixed(1))
}
```

- 无峰（`_eprHasPeak=false`）→ 前三价键 + upLegNetBnb 全 null（即使数据面有行无可靠价）。
- 有峰：`postPeakLowAgeSec` 可随 `now` 增长（无新 tick 也走钟；`Math.max(0, …)` 下限 0）；非有限 now → NaN 传播（`Math.max(0,NaN)=NaN`，`parseFloat("NaN")=NaN`）。
- `reboundFromPostPeakLowPct` 用**最新可靠价 `state._relPriceBnb`**（T4a/T4c priceReliable 写点）相对 `_eprPostPeakLow`；无可靠价（`_relPriceBnb<=0`）或 low<=0 → null。**priceReliable 块 L2786 在本 tick 的 `_eprOnPriceRow`（L2712）之后写 `_relPriceBnb = priceBnb`，build 时读取该最新值**：新峰行 low=peak 且 `_relPriceBnb=当前峰价` → rebound 0；当前价为 0 或低点 0 → null。
- `maxDrawdownFromPeakPct` = (peak−low)/peak*100（round2）；peak>0 恒真（hasPeak 来自可靠价>0）；若无特殊 patch 不会 null。
- `upLegNetBnb` 直接返回状态（新峰时已 round4；首峰亦 round4；可能为负）。
- `waveBuyerStillLongPct`：仅当 `pendingCount===0 && buyerCount>0` 出值（round1）；否则 null（pending 未清完 fail-closed；集合空 null；有证据零值 0 当 count>0且stillLong=0）。分母/分子为计数整数（JS 除法 raw 后 toFixed(1)）。
- 读点无副作用；`_eprPendingCount` 在 defer 路径未出队前 >0（价格段 emit 时可为 null），出队后递减；pending 记录可跨 tick 累积（若 wallet 段迟到）。

#### 4.4.6 pending / 两阶段

- 价格段数据面行：`key = _eprTickKey(tick)`；若 `!_eprPendingWallet.has(key)` 则 set(key, rowSeq)、`_eprPendingCount++`。同一 key 重复数据面行只登记一次（见 §1.4-#15）。
- `applyWalletTick`：取 key（同公式）；命中 → 取值、delete、`if (count>0) count--`、`eprDataPlane=true`、`eprRowSeq=取出的值`；未命中 → `eprDataPlane=false, eprRowSeq=-1`（钱包行不调 `_eprOnWalletRow`，也不更新 EPR 净持仓/首波）。
- 直推路径：`processTick` 非 defer 直接传 `eprDataPlane`/`eprRowSeq` 给 `_applyWalletAggregation`（不写 `_eprPendingWallet`；pendingCount 保持）。
- 状态字段 `_eprPendingWallet` 等不在 prune 保留（state 删除即清空；`_test_early_pullback_hold_refined_factors` E1 锁定 prune 后从空态起）。
- `_eprPendingWallet` 是 `Map`，出队删除后插入序自然变化（不依赖顺序语义，按 tickKey 查）。

### 4.5 峰后流动性（`postPeakLiqPctOf` / `_secVol` / `_postPeakBuy*`）

#### 4.5.1 `postPeakLiqPctOf(secVol)`（L748–760）

```
if (!Array.isArray(secVol)) return null
peak = 0; peakIdx = -1
for i in 0..secVol.length-1:
    v = secVol[i]
    if (v > peak) { peak = v; peakIdx = i }       // 严格 >，并列取最早；未定义/洞/null/NaN/0/负不更新
if (peakIdx < 0 || peak <= 0) return null
after = [v for i in peakIdx+1..len-1 if secVol[i] > 0]
if (after.length === 0) return null
after.sort((a,b)=>a-b)                            // 数值升序
n = after.length
median = (n % 2) ? after[(n-1)/2] : (after[n/2-1] + after[n/2]) / 2
return parseFloat((median / peak * 100).toFixed(2))
```

- 空数组 `[]` → peakIdx=-1 → null；全 0 → peakIdx=-1 → null；单元素非零 → after 空 → null；峰之后全 0/洞 → null。
- `secVol` 为 JS 稀疏数组：洞 `undefined`；`v > peak` 与 `v > 0` 对 undefined/null 都 false。
- 排序数值升序（JS `sort((a,b)=>a-b)` 对有限正数确定）；中位偶数取均值。
- 实测：`[10,4,2,2]` → 20；`[10]` → null；`[10,0,0]` → null；`[]`/null → null；`[1,2,3,4,8,0,2,6]` → 50；`[5,5,1]` → 60；`[3,3]` → 100（§7.2）。

#### 4.5.2 `_secVol` 写点（processTick L2568–2574）

- 在任何 tick 的计数/lifetime 之后（`firstTickAt` 已设），**只要 `bnbAmount>0`**（不看 price/isBuy/outlier/chainLate/reliable）：
  `sec = Math.floor((ts - state.firstTickAt)/1000)`；仅 `0 <= sec <= 600` 写 `_secVol[sec] = (_secVol[sec]||0) + bnbAmount`。
- 首 tick 时 `firstTickAt=ts` → `sec=0`，首 tick bnb 计入 index 0。
- 负数（ts 早于首 tick 的乱序行）/大于 600 忽略。
- 买卖都计（成交额）；同一秒多笔累加（浮点累加序=到达序；顺序无关性仅在有限精度内）。
- 只累计状态生命周期内；prune 删 state 后复流/重启 `_secVol=[]`、`firstTickAt` 重置（§9.6 Q4 注释：买点因子短窗语义，接受重置）。

#### 4.5.3 `_postPeakBuy*` 写点（L3090–3098；reset 归 T4c L3014–3023）

- 条件（逐字见 §3.3(12)）：`!chainLate && !_postPeakReset && state._relHighestPriceBnb > 0 && isBuy && bnbAmount > 0 && state.firstTickAt !== null && ts - state.firstTickAt <= 600000`。
- reset 由 T4c 在可靠价严格新峰（`priceBnb > state._relHighestPriceBnb`）时执行并把 `_postPeakReset=true`（本 tick 局部；峰 tick 本身不计入峰后）；首次可靠价 tick 也是新峰（`_relHighestPriceBnb` 0→price）→ 重置并置 true（首 tick 买单不计，测试 B1）。
- 非 chainLate 的买单只要过了上述门即计（包括尘 / 非可靠价 / row `price_outlier=false` 引擎拒绝行 / 卖出则不计）；峰既存在（`_relHighestPriceBnb>0`）但链序已迟到（chainLate）不计。
- 小单判定严格 `<`：`bnbAmount < 0.08` 加 `_postPeakSmallBuyBnb08`；`bnbAmount < 0.1` 加 `_postPeakSmallBuyCnt10`；恰 0.08 计笔数小额、不计金额小额；恰 0.1 两线都不计。
- 累计窗 `ts - firstTickAt <= 600000` 闭端（恰 600s 计，600s+1 不计；B5）。
- 计数器 raw 累加（state 中不 round）；读点 round。

#### 4.5.4 读点（L10472–10480 计算；L11300–11310 发射）

```
_postPeakBuyBnb = parseFloat((Number(state._postPeakBuyBnb) || 0).toFixed(4))
_postPeakBuyCnt = Number(state._postPeakBuyCnt) || 0
_postPeakSmallBuyShareBnbPct = (_postPeakBuyCnt > 0 && state._postPeakBuyBnb > 0)
    ? parseFloat((state._postPeakSmallBuyBnb08 / state._postPeakBuyBnb * 100).toFixed(2)) : null
_postPeakSmallBuyShareCntPct = (_postPeakBuyCnt > 0)
    ? parseFloat((state._postPeakSmallBuyCnt10 / _postPeakBuyCnt * 100).toFixed(2)) : null
```
- 字面量：
  - `postPeakLiqPct: _need('postPeakLiqPct') ? postPeakLiqPctOf(state._secVol) : null`（慢路径未请求→null；完整恒算）；
  - `postPeakBuyBnb`、`postPeakSmallBuyShareBnbPct`、`postPeakSmallBuyShareCntPct` **无条件发射**（慢路径/完整路径都在场，值来自上述标量；subset 不发射这 3 键）。
- 实测 B1（`_test_mm_post_peak_small_buy_dominant_arm`）：首笔峰 0.5 不计；后买 0.05、0.2、0.08、0.1、0.001（链序）→ `postPeakBuyBnb=0.431`、`postPeakSmallBuyShareBnbPct=11.83`（(0.05+0.001)/0.431）、`postPeakSmallBuyShareCntPct=60`（3/5）。B3 新峰清零后 0.06+0.2 → 0.26、23.08、50。B4 chainLate 0.5 不计 → 0.06/100/100。B5 恰 600s 0.05 计入、601s 0.2 不计 → 0.05/100/100。
- `postPeakLiqPct` 实测：`_test_mm_post_peak_dry_arm` D1 峰秒 1 BNB 之后每秒 0.1 → 10%；D2 之后每秒 0.2 → 20%；D3 峰即此刻无后续成交 → null。

### 4.6 市场截面 regime（模块级单例）

#### 4.6.1 `_marketRegisterBirth(tokenAddress, state, ts)`（L5735–5746）

```
if (!_marketFeedEnabled || !_marketRegime) return
M = _marketRegime
if (M.startedAt === null) M.startedAt = ts
if (M.registry.has(tokenAddress)) return           // prune 复活不重计（write-once）
birth = state.createdAtMs
if (!(birth > 0) || ts - birth > 40*60*1000) return   // 老票/无 birth 不入册；注意 !(birth>0) 捕获 0/NaN/负
M.registry.set(tokenAddress, { birth, firstPrice:null, lastPrice:null,
                               lastRelPct:null, peakRelPct:null, lastTs:ts })
M.fifo.push(tokenAddress)
```

- 仅首 tick 调用（`firstTickAt===null`）；若 feed 关时首 tick → 永不注册；若注册后 feed 关再开（regime 新对象）→ registry 空，后续 tick 不再触发 `_marketRegisterBirth`（`firstTickAt` 已非 null）→ 该 token 不入册（与 JS 相同，§1.4-#12）。
- `ts - birth <= 2400000`（恰 40m 入册；40m+1 不入）；`birth>0` 且 `ts-birth` 可负（未来 createdAtMs → 入册）。
- registry key = `tokenAddress` 原样（大小写敏感）。

#### 4.6.2 `_marketBucket(M, mk)`（L5752–5762）

```
slot = M.ringFlow[mk % 11]           // JS %：余数符号同被除数
if (slot.k === mk) return slot
if (slot.k && mk < slot.k) return null          // slot.k 为 falsy(0/NaN) 时不拦
slot.k = mk; slot.b = 0; slot.s = 0; slot.n = 0; slot.w = new Map()
return slot
```

- 新分钟首次触达清空该槽旧数据；旧分钟（小于当前 slot.k 且 slot.k 非 0）返回 null（调用方忽略）；同分钟返回同一槽累计。
- `slot.k` 初值 0；**mk=0 quirk**：`ts∈[0,60000)` 时 `mk=0`、`slot.k===mk` → 直接返回既有空槽；数据写入 `slot`（b/s/n/w）但 `slot.k` 恒 0 → snapshot 的 `s.k > 0` 永不纳入（实测 `_marketOnTick('x',1000,…)` 后 `computeMarketSnapshot(1000)`：`totalBnb=0, tradeCount=0, activeWallets=0`）；正常正数 epoch 不触发，fixture 若覆盖须显式断言此 quirk。
- **负 mk（B4 #2 修正）**：`mk % 11` 为负 → `M.ringFlow[-1]` 为 `undefined` → 读 `slot.k` 抛 `TypeError: Cannot read properties of undefined (reading 'k')`（实测 `_marketOnTick('x', -1, true, 0.1, 1e-8, true, 'w')`）。**不是「覆盖 slot.k 为负」**；正常正数时间戳不可达。Rust 建议返回等价错误（如 `FaError`/panic 不静默）；若 Rust typed API 拒绝负 ts 不抛 TypeError，登记 `divergence.json` 并标 `jsOnly`，不得静默写成负 k。fixture 负 ts 用例标 `jsOnly`（或显式排除）。
- 环长 11 固定（`MARKET_FLOW_RING_LEN`）。

#### 4.6.3 钱包 mask 与 tick 累积

- `_marketNoteWallet(slot, walletAddr, isBuy)`：`if (!walletAddr) return`；`w = String(walletAddr).toLowerCase()`；`prev = slot.w.get(w) || 0`；`next = prev | (isBuy ? 1 : 2)`；`if (next !== prev) slot.w.set(w, next)`。同一钱包同分钟既买又卖 → mask=3；`activeWallets` 计 set.size、`activeBuyers` 计 mask&1、`activeSellers` 计 mask&2（跨槽并集去重）。
- `_marketOnTick(tokenAddress, ts, isBuy, bnbAmount, priceBnb, priceReliable, marketWalletAddr=null)`：
  1. `if (!enabled||!regime) return`；
  2. `mk = Math.floor(ts/60000)`；`fs = _marketBucket(M, mk)`；**`if (fs) { isBuy ? fs.b += bnbAmount : fs.s += bnbAmount; fs.n++; _marketNoteWallet(fs, marketWalletAddr, isBuy); }`**（整块在 `if (fs)` 内；`marketWalletAddr` 可为 null；即使 bnb=0 也 n++）；
  3. `rec = M.registry.get(tokenAddress)`；若存在：`rec.lastTs = ts`（**无条件覆盖，无 Math.max**）；若 `priceReliable && priceBnb > 0`：`if (rec.firstPrice === null) rec.firstPrice = priceBnb`；`rec.lastPrice = priceBnb`；`rel = (priceBnb / rec.firstPrice - 1) * 100`；`rec.lastRelPct = rel`；`if (rel > rec.peakRelPct) rec.peakRelPct = rel`（`peakRelPct` 初 null，`rel > null` 即 `rel > 0` false for rel<=0 → null 保持 null；首个可靠价 rel=0 不更新 peakRelPct，仍 null！因此 `peakRelPct` 仅当某可靠价相对首可靠价 `>0%` 时为数值，否则 null）；**注意**：`lastRelPct` 总是写（首价 rel=0）；`peakRelPct` 首价 0 不写，保持 null（`rocketRate` 计 `peakRelPct !== null && >=100`）。
  4. FIFO 写时裁剪：`while (fifo.length) { head=fifo[0]; hr=registry.get(head); if (hr && ts - hr.birth <= 3900000) break; registry.delete(head); fifo.shift() }`（is `<=` TTL 保留；`ts` 为当前 tick ts；若 head 不在 registry（已被删）也 shift；只从队头弹，队头 young 时后面老的不裁）。
- `_marketOnWalletTick(ts, isBuy, walletAddr)`：`if (!enabled||!regime||!walletAddr) return`；`mk=floor(ts/60000)`；`fs=_marketBucket(...)`；若 fs `_marketNoteWallet`。只补钱包 mask，不动流量/笔数。

#### 4.6.4 `_getMarketSnapshot(now)`（L5826–5888）

```
if (!_marketFeedEnabled || !_marketRegime) return null
M = _marketRegime
mk = Math.floor(now / 60000)
if (M.snapMinute === mk && M.snap) return M.snap          // 分钟桶 memo（先到先冻结）
cohortWin = fp.marketCohortWinMs (缺省 2400000)
matureMs  = fp.marketMatureMs     (缺省 600000)
minCohort = fp.marketMinCohort    (缺省 30)

newborn1h = 0; cohortN = 0; rockets = 0; deathN = 0; retSum = 0; retN = 0
for rec of M.registry.values() (插入序):
    age = now - rec.birth
    if (age <= 3600000) newborn1h++                       // 含负龄
    if (age >= matureMs && age <= cohortWin) {
        cohortN++
        if (rec.peakRelPct !== null && rec.peakRelPct >= 100) rockets++
        if (rec.lastRelPct !== null) { retSum += rec.lastRelPct; retN++ }
        if (now - rec.lastTs >= 540000) deathN++
    }
fb=0; fsv=0; tradeCount=0; walletSet=Set(); buyerSet=Set(); sellerSet=Set()
for s of M.ringFlow (槽数组下标 0..10):
    if (s.k > 0 && mk - s.k < 11) {                       // 无下界检查（未来槽也会被计入）
        fb += s.b; fsv += s.s; tradeCount += s.n || 0
        if (s.w && s.w.size) for [w,mask] of s.w (插入序):
            walletSet.add(w); if (mask & 1) buyerSet.add(w); if (mask & 2) sellerSet.add(w)
    }
totalBnb = fb + fsv; activeWallets = walletSet.size
snap = {
    minuteKey: mk,
    fedAgeMs: M.startedAt === null ? 0 : now - M.startedAt,
    newborn1h, cohortN,
    rocketRate: cohortN >= minCohort ? rockets / cohortN : null,
    youngMeanRetPct: (cohortN >= minCohort && retN > 0) ? retSum / retN : null,
    deathRate: cohortN >= minCohort ? deathN / cohortN : null,
    flowBuyBnb: fb, flowSellBnb: fsv,
    flowBsRatio: fsv >= 1 ? fb / fsv : null,             // 恰 1 BNB 出值
    totalBnb, tradeCount, activeWallets,
    activeBuyers: buyerSet.size, activeSellers: sellerSet.size,
    avgTradeBnb: tradeCount > 0 ? totalBnb / tradeCount : null,
    bnbPerWallet: activeWallets > 0 ? totalBnb / activeWallets : null,
}
M.snapMinute = mk; M.snap = snap; return snap
```
- 边界（fresh 实例探针 §7.6）：
  - `newborn1h`：`age <= 3600000` 计入（恰 60m 计，60m+1 不计；负龄计）；
  - cohort：`matureMs <= age <= cohortWin`（恰 10m、恰 40m 计；10m-1、40m+1 不计；默认 10m/40m 可 factorParams 覆盖；`marketCohortWinMs` 通常 > `marketMatureMs`，若配置反了则条件可能空）；
  - rocket：`peakRelPct>=100`（恰 100 计）；`peakRelPct` 初 null，首次可靠价 rel=0 不置 peakRelPct → 全票首价即峰且无更高 → peakRelPct null → 不计；
  - death：`now - rec.lastTs >= 540000`（恰 540s 计）；
  - `flowBsRatio`：Σsell >=1 才出值（0.999 → null；1.0 → 0/1=0 出值 if buy0）；`totalBnb` 为 raw fb+fsv；
  - `avgTradeBnb`/`bnbPerWallet` 分母 0 → null；`tradeCount` 计入 `bnbAmount=0` tick（n++）；`bnbPerWallet` 分母 activeWallets（钱包参与数，非笔数）；
  - `cohortN < minCohort`（默认 30）→ `rocketRate/youngMeanRetPct/deathRate` 全 null（`marketNewbornCount1h` 仍数值）；
  - 未 feed → `computeMarketSnapshot` 返回 null → 因子 14 键全 null；feed on 但无 tick：`_getMarketSnapshot` 返回对象（非 null！）→ 因子 `marketNewbornCount1h=0`、`marketBuyBnb10m=0`、`marketSellBnb10m=0`、`marketTotalBnb10m=0`、`marketTradeCount10m=0`、`marketActiveWallets/Buyers/Sellers10m=0`，其余（rates/avg/bpw/flowBsRatio）null。
- memo 语义：
  - 同分钟 `now` 返回同一 `snap` 对象（跨实例同对象；内容冻结）；**在该分钟内新 tick/wallet 补计不改变已冻结快照**；
  - 下一分钟首个调用重算（新对象）；
  - 分钟回退（now 更早）→ `snapMinute !== mk` → 重算并覆盖 memo（无前视：只是按 now 的桶计算，若时间回退则重新可见旧数据）；之后再回原分钟又重算（memo 被覆盖）。
  - `snap` 的 `minuteKey/fedAgeMs/cohortN` 不进入因子键（FA 只发射 14 个映射键）；`computeMarketSnapshot`/fixture 观察可含。
- 14 键映射（L11624–11639）：
  | 因子键 | snapshot field |
  |---|---|
  | `marketNewbornCount1h` | `newborn1h` |
  | `marketRocketRate30m` | `rocketRate` |
  | `marketYoungMeanRet30m` | `youngMeanRetPct` |
  | `marketDeathRate30m` | `deathRate` |
  | `marketFlowBsRatio10m` | `flowBsRatio` |
  | `marketBuyBnb10m` | `flowBuyBnb` |
  | `marketSellBnb10m` | `flowSellBnb` |
  | `marketTotalBnb10m` | `totalBnb` |
  | `marketTradeCount10m` | `tradeCount` |
  | `marketActiveWallets10m` | `activeWallets` |
  | `marketActiveBuyers10m` | `activeBuyers` |
  | `marketActiveSellers10m` | `activeSellers` |
  | `marketAvgTradeBnb10m` | `avgTradeBnb` |
  | `marketBnbPerWallet10m` | `bnbPerWallet` |
  全部 raw，无 round；`_mkt ? field : null`。

---

### 4.7 分类器轨迹 `_maintainCls`（OPB 专用，非 490 因子键；B3 T4g 认领）

> 归属：T4g 唯一实现；T4a/T4b/T4c/T4e/T4f/T4h/T4i **不得再实现**这些写点/状态（T4a 仅保留 `config.maintainClassifierTracks` 读取与 `TokenState` 字段占位，OPB 服务侧不迁）。`maintainClassifierTracks:false` 的跳过量须逐项一致；这些字段**不是 490 因子键**，不影响 31 键输出，但进入 `getTokenState` 白名单/encode 快照（42 字段清单见 §9.1）。除特别说明外所有行为在 `_maintainCls !== false` 时执行；`_maintainCls = (config.maintainClassifierTracks !== false)`（仅显式 `false` 关；缺省 true）。
>
> **T4c 依赖（R1；Lead 裁定）**：`_relHighestPriceBnb/_relHighestAt` 的写点仍归 T4c（L3014–3016，在 cls 写点 L2971–2984 **之后**更新），T4g 不实现、不复制、不假定/不模拟峰链更新。`_relHighestPriceUsd` 条件读旧 `_relHighestPriceBnb`，`_pruneClsTicks` 读 `_relHighestAt`，因此 **cls 验收 `requires:["T4a","T4c"]`（Phase 1b，T4c 落地后必过）**，不得作为 Phase 1 独立验收。**无 T4c 反例**（JS 实测 t0 1e-8/USD=1 → t0+1s 0.8e-8/USD=0.8 → t0+70s 0.7e-8）：无 T4c 时 `_relHighestPriceBnb` 恒 0 → 第 2 笔被判新峰并覆写 `_relHighestPriceUsd=0.8`（有 T4c 应保持 1，非峰不回填）；`_relHighestAt` 恒 0 → 70s 后 cutoff=`T0+10s` 裁掉 T0/T0+1s 两条（有 T4c `peakCutoff=T0` 应全留）。故无 T4c 时禁止把 cls 峰耦合行为当 Phase 1 验收；Phase 1 independent 子段仅可在 `patchTokenState` 显式给定 `_relHighestPriceBnb/_relHighestAt` 初值下测开关/afterFirst9s/`_clsTicks`/`_lastBigTickAt`/60s+1500 prune，且不得断言峰链更新/非峰不回填/peakCutoff。

#### 4.7.1 `_relHighestPriceUsd`（L2971–2973；priceReliable 块内、T4c 峰链更新前）

```
if (this._maintainCls && priceBnb > state._relHighestPriceBnb) {   // 用旧值（T4c L3014 尚未更新）
    state._relHighestPriceUsd = Number(tick.price_usd) > 0 ? tick.price_usd : 0
}
```
- 每个 `priceReliable` tick（L2785 块内，位于 T4c RSI L2988 之前）检查；条件与 T4c 可靠价峰链同源（`priceBnb > state._relHighestPriceBnb` 严格 >；首可靠价 `_relHighestPriceBnb=0` → 触发；之后仅严格新峰触发；等高价/回落不写）。
- 写入值：`Number(tick.price_usd) > 0 ? tick.price_usd : 0`（峰 tick 缺 USD/0/负/NaN → 0，**其后非峰 tick 不回填**；注意保留原值 `tick.price_usd` 而非 `Number()` 结果——typed f64 输入等价；JS 字符串 coercion 见 §2.6）。
- 不写 `_relHighestPriceBnb`/`_relHighestAt`（T4c 负责 L3014–3016）；`_maintainCls=false` 跳过本写点（`_relHighestPriceUsd` 保持初值 0），但 **T4c 的 `_relHighestPriceBnb/_relHighestAt` 不受影响**（L1520–1522 注释）。**R1 反例**：若无 T4c 峰链（`_relHighestPriceBnb` 恒 0），序列 t0 `1e-8`(USD=1)→t0+1s `0.8e-8`(USD=0.8) 中第 2 笔会被误判新峰并覆写 `_relHighestPriceUsd=0.8`；本写点及「非峰不回填」验收必须等 T4c 落地（Phase 1b），不得无 T4c 假定/模拟峰链，也不得作 Phase 1 独立验收。

#### 4.7.2 afterFirst9s 族（L2977–2984；priceReliable 块内、`_relHighestPriceUsd` 之后、RSI 之前）

```
if (this._maintainCls && state.firstTickAt !== null
    && ts - state.firstTickAt >= this._fp.clsFirstWindowMs /*9000*/) {
    state._afterFirst9sReliableCount++
    if (priceBnb < state._runningMinAfterFirst9sBnb) state._runningMinAfterFirst9sBnb = priceBnb
    if (priceBnb > state._afterFirst9sPeakPriceBnb) {
        state._afterFirst9sPeakPriceBnb = priceBnb
        state._beforeFirst9sPeakMinBnb = state._runningMinAfterFirst9sBnb
    }
}
```
- 只吃 `priceReliable` tick；阈值 `ts - firstTickAt >= 9000`（闭端恰 9000 触发；`clsFirstWindowMs` factorParams 可覆盖）；`firstTickAt===null` 跳过。
- 初值：`_afterFirst9sPeakPriceBnb=0`、`_runningMinAfterFirst9sBnb=Infinity`、`_beforeFirst9sPeakMinBnb=Infinity`、`_afterFirst9sReliableCount=0`。
- 顺序：先 count++，再更新 runningMin，再判 `priceBnb > peak`（严格 >；当前新峰时 runningMin 已含本 tick，因新峰更高不会降低 min）；新峰同时 `_beforeFirst9sPeakMinBnb = _runningMinAfterFirst9sBnb`（锁存到峰为止的 min 作为分母；`Infinity` 表示尚未锁定）。
- `_maintainCls=false` 整段跳过；字段保持初值。

#### 4.7.3 `_clsTicks` 轨迹与 `_pruneClsTicks`（L3109–3117 / L8744–8756）

```
// processTick 价格段 L3109–3117（在 _recentTicks push/prune L3101 之后、_marketOnTick L3123 之前）：
if (this._maintainCls) {
    state._clsTicks.push({
        ts, isBuy, bnbAmount, priceBnb,
        priceUsd: Number(tick.price_usd) > 0 ? tick.price_usd : null,
        blockNumber, priceReliable,
    })
    if (bnbAmount >= this._fp.clsBigTickBnb /*0.05*/) state._lastBigTickAt = ts
    this._pruneClsTicks(state, ts)
}
```
- **全量 tick 记录**：不区分 isBuy/chainLate/outlier/尘/price=0/priceReliable；每行恰推一条（直推/defer 价格段各一次；与钱包段无关）。`priceUsd` 仅当 `Number(tick.price_usd) > 0` 否则 null（保留原值）；`blockNumber` 用 T4a local（Number 或 null）；`priceReliable` 用局部布尔；`bnbAmount`/`priceBnb` 用局部值。
- **`_lastBigTickAt`**：`bnbAmount >= clsBigTickBnb`（缺省 0.05；**闭端恰线**）时**直接赋值** `state._lastBigTickAt = ts`（**无 Math.max / 无防回拨**：乱序回推旧 tick 可把时间改旧；与 `_relHighestPriceAt` 不同）；初值 null。
- **`_pruneClsTicks(state, now)`（`now` 传当前 tick 的 `ts`，不是 build now；`peakCutoff` 依赖 T4c `_relHighestAt`，R1）**：
  ```
  ticks = state._clsTicks
  if (ticks.length === 0) return
  minCutoff = now - fp.clsTicksWindowMs                 // 缺省 60000
  peakCutoff = state._relHighestAt || 0                 // T4c 峰链时刻；0/null → 0
  cutoff = peakCutoff ? Math.min(minCutoff, peakCutoff) : minCutoff
  while (ticks.length > 0 && ticks[0].ts < cutoff) ticks.shift()   // 严格 <
  if (ticks.length > fp.clsTicksMaxPerToken /*1500*/) {
      state._clsTicks = ticks.slice(-fp.clsTicksMaxPerToken)       // 保留最后 1500（替换数组）
  }
  ```
  - 有可靠价峰（`_relHighestAt` 非 0）→ `cutoff = min(now-60s, peakAt)`：若峰比 60s 更老，**从峰起保留全部**（供 OPB 闪崩路径），故可滞留 >60s 直到 1500 上限；无峰 → 仅 60s 窗。`_relHighestAt` 初值 0 → 用 minCutoff。`now` 即 tick ts（乱序旧 ts 会使窗口更宽/不删；未来 ts 会多删）。**R1 反例**：无 T4c 时 `_relHighestAt` 恒 0（即使 tick 有可靠价峰），t0 `1e-8` → t0+1s `0.8e-8` → t0+70s `0.7e-8` 会以 cutoff=`T0+10s` 裁掉峰前 `T0/T0+1s` 两条（有 T4c 时 `peakCutoff=T0`，`min(T0+10s,T0)=T0` 全保留）。该行为验收 `requires:["T4a","T4c"]`（Phase 1b）；Phase 1 independent 子段只能用 `patchTokenState` 显式给定 `_relHighestAt`（0 或固定值）测 60s/1500/只从头剪，且不得把 peakCutoff 结果当完整验收。
  - 只从**数组头**按 `ticks[0].ts < cutoff` shift（假设 ts 近似有序；乱序插入旧行在尾部不会被头裁剪删掉，除非后续头部清空到它——严格按 JS 实现，不排序）。
  - 超过 1500 → 保留末尾 1500（`slice(-1500)`；Rust 删除前 len-1500 条或重组 Vec；保持元素顺序）。
- `_maintainCls=false`：`_clsTicks` push、`_lastBigTickAt`、`_pruneClsTicks` 全跳过（保持 `_clsTicks=[]`、`_lastBigTickAt=null`；不触发任何 slice 分配）。
- `_maintainCls` 开关不影响：T4g 31 因子键、T4a/T4b/T4c/T4e/T4f 任何因子键、`_relHighestPriceBnb/_relHighestAt`、`_recentTicks`、`uniqueTraders`（L1520–1522 明示）。`fa-t4g-cls-001`（`scope:"both"`，`requires:["T4a","T4c"]`）对 `maintainClassifierTracks:true/false` 分别断言 state 差异与 31 键/全量因子表逐位相同；**直接推/Phase 1 只可跑 non-peak 子段且不构成 cls 验收**，完整 cls 验收在 Phase 1b（T4c 落地后必过）。

---

## 5. 31 键逐键规格（编号=§1.1；默认值=空 state 完整 build 实测）

> 读点指完整 `_buildFactorMap` 行号（subset/slow 差异见 §3.5、§4）；写点见 §3/§4；「依赖其它切片」列给出本键计算所需的上游键/状态属主。空态默认列（feed off、仅 registerToken 后完整 build）= §7.1 实测。

### 5.1 A 组：dip / shakeout（§1.1 #1–#5）

> **慢路径（B2）**：dip 5 键为组级 all-or-nothing——`opts.neededKeys` 任一 dip 键被请求时，5 键全部按真实状态发射（无逐键 `_need`）；仅整组均未请求时 5 键取空态默认值。subset 快路径才逐键 `need(k)` 过滤。下表单键「读点」列指完整 build；slow/subset 的组/逐键差异按此规则。

| # | 键 | 类型 | 空态默认 | 公式 / 语义 | 写点 | 读点 | 依赖其它切片 |
|---:|---|---|---|---|---|---|---|
| 1 | `dipActive` | number 0\|1 | `0` | `_dipSt ? 1 : 0`；`_dipSt = _dipState && !(finite(now) && now - trigTs > 15000) ? _dipState : null`（§4.1.2） | `_updateDipState`（priceReliable，L2863） | 完整 L10601/10781；subset L9258（need 门控）；slow 恒在场 | T4a `priceReliable`；`now` 入参 |
| 2 | `dipPreHighMcap` | number\|null | `null` | `_dipSt && state.totalSupply>0 ? parseFloat((_dipSt.preHighPrice*totalSupply).toFixed(4)) : null` | 同上（preHighPrice=high15 窗口最高可靠价） | L10603–10604/10783；subset L9260–9261 | T4a `totalSupply` |
| 3 | `dipReboundPct` | number | `0` | `_dipSt ? parseFloat((st.reboundPct \|\| 0).toFixed(2)) : 0` | 写点更新 trough/reboundPct（L6358–6361） | L10605/10784；subset L9262 | — |
| 4 | `dipTriggerDropPct` | number | `0` | `_dipSt ? parseFloat(st.dropPct.toFixed(2)) : 0`（负值，如 -12.73） | 写点存原始 dropPct（L6349–6351） | L10602/10782；subset L9259 | — |
| 5 | `shakeoutReclaim` | number 0\|1 | `0` | `_shakeoutState && reclaimedAt!==null && finite(now) && now>=reclaimedAt && now<=holdUntil && lastPrice>=preHighPrice ? 1 : 0` | `_updateDipState` L6362–6379 | L10607–10611/10786；subset L9263–9268 | T4a `priceReliable`（写点）；`now` |

### 5.2 B 组：mmShape / organic（§1.1 #6–#8）

| # | 键 | 类型 | 空态默认 | 公式 / 语义 | 写点/推进 | 读点 | 依赖其它切片 |
|---:|---|---|---|---|---|---|---|
| 6 | `mmShapeBrokenSec` | number | `0` | `_mmShapeBrokenSecAt(state, now)`（§4.2.2）：since 缺失/now 非有限/now<since→0；否则 `parseFloat(((now-since)/1000).toFixed(1))` | 完整 build 尾部 `_noteMmShapeState`（L12070）；`neededKeys≠null` 只读不推进 | L12070–12071 | T4b `actTotalBnb`；T4c `currentVsLaunchPct`；T4e `blockGapLe1Pct16`/`bundle2WalletBnbSharePct`/`bundle2WalletBnbShareWinPct`；T4a `tradesPerSecSinceLaunch` |
| 7 | `mmShapeBrokenStrictSec` | number | `0` | 同构严格版（独立字段 `_mmShapeStrict*`/`_noteMmShapeStrictState`，§4.2.2） | L12076（同 #6 门控） | L12076–12077 | 同 #6（严格线 75/1.25/1.0/50/50/75） |
| 8 | `secSinceOrganicShape` | number\|null | `null` | `_noteOrganicShapeState(state, now, factors)`（§4.3.2）：`Math.round(((now-lastMs)/1000)*100)/100`；无匹配/`now<lastMs`/now 非有限→null；匹配帧=0 | 完整 build 恒（L12084）；slow（neededKeys 含本键，L9755–9758 并入 12 依赖）L12084；subset（`_wantOrganicShape`，L9197/L9739） | L12084–12086；slow 不含本键→**缺席** | T4a `tokenAgeSec/tradesPerSecSinceLaunch/riseSpeed`；T4b `actTotalBnb/gmgnRouterBuySharePct`；T4c `currentVsLaunchPct/tradedBlkCount/minMaxBlockSpan`；T4e `blockGapLe1Pct16/bundle2WalletBnbSharePct/firstBlockBuySupplyPct/launchBundleClusterSharePct` |

### 5.3 C 组：峰后 + EPR（§1.1 #9–#17）

> **慢路径（B2）**：EPR 5 键（§1.1 #11 `postPeakLowAgeSec`、#14 `reboundFromPostPeakLowPct`、#15 `maxDrawdownFromPeakPct`、#16 `upLegNetBnb`、#17 `waveBuyerStillLongPct`）为组级 all-or-nothing：任一 EPR 键被请求 → 5 键全实值；整组未请求 → `_EARLY_PULLBACK_HOLD_EMPTY`（全 null）。`postPeakLiqPct` 为单键 `_need`（未请求→null）；`postPeakBuyBnb`/两份额无条件在场。subset 才逐键 `need(k)`。

> §1.1 编号顺序：#9 postPeakBuyBnb、#10 postPeakLiqPct、#11 postPeakLowAgeSec、#12 postPeakSmallBuyShareBnbPct、#13 postPeakSmallBuyShareCntPct、#14 reboundFromPostPeakLowPct、#15 maxDrawdownFromPeakPct、#16 upLegNetBnb、#17 waveBuyerStillLongPct。

| # | 键 | 类型 | 空态默认 | 公式 / 语义 | 写点 | 读点 | 依赖其它切片 |
|---:|---|---|---|---|---|---|---|
| 9 | `postPeakBuyBnb` | number | `0` | `parseFloat((Number(state._postPeakBuyBnb) \|\| 0).toFixed(4))` | 价格段 L3090–3098 累计（条件 §3.3(12)）；T4c L3014–3023 清零 | L10473/11308（无条件在场；subset 不发射） | T4c `_relHighestPriceBnb/_postPeakReset`（经 L3022 局部信号）；T4a `firstTickAt/chainLate` |
| 10 | `postPeakLiqPct` | number\|null | `null` | `_need('postPeakLiqPct') ? postPeakLiqPctOf(state._secVol) : null`；纯函数 §4.5.1（峰=逐秒成交额最大秒；并列最早；峰后有效秒中位/峰×100 round2；峰后无成交→null） | `_secVol` 价格段 L2568–2574（bnb>0 全量 tick；sec 0..600；稀疏） | L11302（slow 未请求→null；subset 不可达→走 slow） | T4a `firstTickAt`；`_secVol`（本片写） |
| 11 | `postPeakLowAgeSec` | number\|null | `null` | 有峰：`parseFloat(Math.max(0,(now-_eprPostPeakLowAt)/1000).toFixed(2))`；无峰 null | `_eprOnPriceRow` 首峰/新峰/严格更低低点更新 `_eprPostPeakLowAt` | `_earlyPullbackHoldFactors` L7213（经 L10614）；字面量 L10715；subset 组内按 need | `_eprHasPeak/_eprPostPeakLowAt`；`now` |
| 12 | `postPeakSmallBuyShareBnbPct` | number\|null | `null` | `_postPeakBuyCnt>0 && state._postPeakBuyBnb>0 ? parseFloat((_postPeakSmallBuyBnb08/_postPeakBuyBnb*100).toFixed(2)) : null` | L3094–3097 累计 raw（`<0.08` 入 smallBnb08）；T4c 清零 | L10475–10477/11309（无条件） | T4c reset；T4a firstTickAt/chainLate |
| 13 | `postPeakSmallBuyShareCntPct` | number\|null | `null` | `_postPeakBuyCnt>0 ? parseFloat((_postPeakSmallBuyCnt10/_postPeakBuyCnt*100).toFixed(2)) : null` | L3094–3097 累计 raw（`<0.1` 入 smallCnt10）；T4c 清零 | L10478–10480/11310（无条件） | 同 #12 |
| 14 | `reboundFromPostPeakLowPct` | number\|null | `null` | 有峰且 `low>0 && _relPriceBnb>0`：`parseFloat(((_relPriceBnb/low-1)*100).toFixed(2))`；否则 null | `_eprOnPriceRow` 维护 low；T4a/T4c priceReliable 写 `_relPriceBnb`（L2786） | L7214–7215；L10716；subset 组内按 need | T4a `_relPriceBnb`；`_eprHasPeak/_eprPostPeakLow` |
| 15 | `maxDrawdownFromPeakPct` | number\|null | `null` | 有峰且 `peak>0`：`parseFloat(((peak-low)/peak*100).toFixed(2))`；无峰 null | `_eprOnPriceRow` 维护 peak/low | L7216–7217；L10717 | `_eprPeakPrice/_eprPostPeakLow` |
| 16 | `upLegNetBnb` | number\|null | `null` | 有峰：原样 `state._eprUpLegNetBnb`（写点 round4 锁存；可为负）；无峰 null | `_eprOnPriceRow` 首峰/新峰重算：`round4((cumBuyAfter-wb.cumBuyBefore)-(cumSellAfter-wb.cumSellBefore))`，wb=dq[0] | L7218；L10718 | `_eprCumBuy/_eprCumSell/_eprRelDeque` |
| 17 | `waveBuyerStillLongPct` | number\|null | `null` | `_eprPendingCount===0 && _eprWaveBuyerCount>0 ? parseFloat((100*_eprWaveStillLongCount/_eprWaveBuyerCount).toFixed(1)) : null`（有证据 0 保留） | `_eprOnWalletRow` + `_eprSyncWaveMembers`（§4.4.4） | L7220–7223；L10719 | tick sender/trader、token_amount；`_eprPendingCount`（defer pending） |

### 5.4 D 组：市场截面（§1.1 #18–#31）

全部：类型 `number | null`；空态（feed off）`null`；公式=`_mkt ? _mkt.<field> : null`（`_mkt = _needAny(_MARKET_SNAPSHOT_FACTOR_KEYS) ? _getMarketSnapshot(now) : null`；L9859）；读点完整 L11624–11639 / subset L9234–9251（仅 `need(k)`）；slow 路径任一键请求→`_mkt` 非 null→**14 键全部按真值发射**（非仅请求键），无一键请求→`_mkt=null`→14 键全 null 在场；写点见 §4.6（首 tick `_marketRegisterBirth` L2470；价格段 `_marketOnTick` L3123；wallet 段 `_marketOnWalletTick` L4395）；依赖：T4a `priceReliable`/`createdAtMs`/`firstTickAt`、`factorParams.marketCohortWinMs/marketMatureMs/marketMinCohort`（默认 2400000/600000/30）；**全部 raw f64，无舍入**；观察版红线（§8）。

| §1.1 # | 键 | snapshot field | 备注 |
|---:|---|---|---|
| 18 | `marketActiveBuyers10m` | `activeBuyers` | 10m 环窗内钱包 mask&1 并集 size |
| 19 | `marketActiveSellers10m` | `activeSellers` | mask&2 并集 size |
| 20 | `marketActiveWallets10m` | `activeWallets` | 并集 size（买/卖同钱包计 1） |
| 21 | `marketAvgTradeBnb10m` | `avgTradeBnb` | `totalBnb/tradeCount`；count=0→null |
| 22 | `marketBnbPerWallet10m` | `bnbPerWallet` | `totalBnb/activeWallets`；wallets=0→null |
| 23 | `marketBuyBnb10m` | `flowBuyBnb` | 环内 Σ买 BNB（含 0/尘/chainLate/outlier） |
| 24 | `marketDeathRate30m` | `deathRate` | cohort 内 `now-lastTs>=540000` 数/cohortN；cohort<min→null |
| 25 | `marketFlowBsRatio10m` | `flowBsRatio` | `fb/fsv`，`fsv>=1` 才出值否则 null |
| 26 | `marketNewbornCount1h` | `newborn1h` | registry 中 `age<=3600000` 数（含负龄；feed on 无 tick=0） |
| 27 | `marketRocketRate30m` | `rocketRate` | cohort 内 `peakRelPct!==null && >=100` 数/cohortN；cohort<min→null |
| 28 | `marketSellBnb10m` | `flowSellBnb` | 环内 Σ卖 BNB |
| 29 | `marketTotalBnb10m` | `totalBnb` | `fb+fsv` |
| 30 | `marketTradeCount10m` | `tradeCount` | 环内 Σ`s.n`（每 tick +1，含 bnb=0） |
| 31 | `marketYoungMeanRet30m` | `youngMeanRetPct` | cohort 内 `lastRelPct` 非 null 均值/retN；retN=0 或 cohort<min→null |

**空态默认汇总（实测）**：0 的 7 键 = `dipActive, dipTriggerDropPct, dipReboundPct, shakeoutReclaim, mmShapeBrokenSec, mmShapeBrokenStrictSec, postPeakBuyBnb`；null 的 24 键 = `dipPreHighMcap, secSinceOrganicShape, postPeakLiqPct, postPeakLowAgeSec, postPeakSmallBuyShareBnbPct, postPeakSmallBuyShareCntPct, reboundFromPostPeakLowPct, maxDrawdownFromPeakPct, upLegNetBnb, waveBuyerStillLongPct` + 14 market 键。**§1.1 为唯一编号/键名依据。**

---

## 6. 与 T4a/T4b/T4c 的调用顺序与读取依赖（精确契约）

### 6.1 价格可靠链 / `_recentTicks` / 因子表

| T4g 组件 | 输入（上游写点） | 顺序约束（相对 JS 行号） | 是否读 `_recentTicks` |
|---|---|---|---|
| `_secVol`（postPeakLiqPct 原料） | 原始 tick `ts/bnbAmount`、`state.firstTickAt` | processTick L2568（计数/lifetime 后、EPR/priceAccepted 前）；全部 tick（含 chainLate/outlier/尘/卖） | 否 |
| EPR 价格行 | `priceOutlier/priceReliable`（T4a L2696–2697）、`tick.price_outlier`、`isBuy/bnbAmount/priceBnb/ts` | L2705–2713（acceptPrice 判定后、wallet/pending 前、priceAccepted 前） | 否 |
| EPR pending 登记 | 数据面 bool + rowSeq | L2723–2729（非 defer 钱包段之后分支） | 否 |
| EPR 钱包行 | tick sender/trader、`eprDataPlane/eprRowSeq`、`isBuy/tokenAmount` | 直推：`_applyWalletAggregation` L3682（钱包段最顶，processTick L2719 进入，位于 priceAccepted/priceReliable 块之前）；defer：`applyWalletTick` L4402 出队 → L4410 → L3682 | 否（独立 `_eprWalletNet`） |
| 分类器轨迹（`_maintainCls`；T4g） | priceReliable 块局部 `priceBnb/ts`、`tick.price_usd`、`state._relHighestPriceBnb`、`state._relHighestAt`（T4c）、`firstTickAt` | `_relHighestPriceUsd` + afterFirst9s：L2971–2984（T4c 峰链 L3014 前、RSI L2988 前）；`_clsTicks`/`_lastBigTickAt`/`_pruneClsTicks`：L3109–3117（`_recentTicks` L3101 后、`_marketOnTick` L3123 前） | 否 |
| `_updateDipState` | `priceReliable` tick 的 `ts/priceBnb` | L2863（`_relPriceTrend.push` L2861 之后、`_tradedBlockPrices` L2870 之前；priceReliable 块内） | 否 |
| `_postPeakBuy*` 累计 | `chainLate`、T4c `_postPeakReset`（L3022）、`_relHighestPriceBnb`（T4c L3014）、首 tick 锚、`isBuy/bnbAmount/ts` | L3090–3098（priceReliable 块结束后；`_recentTicks.push` L3101 之前；块链 L3029–3087 之后） | 否 |
| `_marketRegisterBirth` | `tokenAddress`、`state.createdAtMs`、首 tick `ts` | L2470（`firstTickAt` 置位之后、`firstBlockNumber` 之前） | 否 |
| `_marketOnTick` | `ts/isBuy/bnbAmount/priceBnb/priceReliable/walletAddr`（defer 时 wallet=null） | L3123（`_recentTicks` push/prune L3101、cls L3109 之后；quiet 状态机 L3133 之前；`lastTickAt` 更新 L3178 之前） | 否 |
| `_marketOnWalletTick` | `ts/isBuy/sender\|\|trader` | `applyWalletTick` L4395（在 EPR pending 出队 L4402、`_applyWalletAggregation` L4410、emit L4420 之前） | 否 |
| mmShape 状态机/读点 | 完整 build 的 factors 表 6 键（T4a `tradesPerSecSinceLaunch`；T4b `actTotalBnb`；T4c `currentVsLaunchPct`；**T4e 3 键** `blockGapLe1Pct16/bundle2WalletBnbSharePct/bundle2WalletBnbShareWinPct`） | 完整 `_buildFactorMap` 字面量结束后 L12070/L12076（T4h 投影块之后）；neededKeys 慢路径只读 L12071/12077 | 否（经 factors） |
| organic 状态机/读点 | 完整 build 的 factors 12 依赖（T4a `tokenAgeSec/riseSpeed`；T4b `actTotalBnb/gmgnRouterBuySharePct`；T4c `currentVsLaunchPct/tradedBlkCount/minMaxBlockSpan`；T4e `blockGapLe1Pct16/bundle2WalletBnbSharePct/firstBlockBuySupplyPct/launchBundleClusterSharePct`；T4a `tradesPerSecSinceLaunch`） | 字面量后 L12084；`_buildFactorMap` 头 L9755 决定是否并入 12 依赖；subset L9197/L9739 | 否（经 factors） |
| `_mkt` 快照读取 | `now`、market singleton + factorParams | _buildFactorMap L9859（字面量前；调用即可能写 `snapMinute/snap` 副作用）；subset L9236 | 否 |
| 因子读取依赖 | T4g 全部键**不读** `_recentTicks`、不读 `_priceSeries`、不读 `_relPriceTrend`（dip 写点由 `_relPriceTrend.push` 之后调用但方法自称不读 `_relPriceTrend`） | 写点顺序：`_relPriceTrend.push`→`_updateDipState`→`_tradedBlockPrices`（§6.1 图） | — |

- 写点顺序图解（`priceReliable` 内，T4b QA B2 / T4c §5.3 已约定）：
  `_relPriceTrend.push`(T4b L2861) → **`_updateDipState`(T4g L2863)** → `_tradedBlockPrices` 链(T4a L2870–2884) → max5s/max10s + `_pruneRelPriceTrend`(T4b L2886–2889) → 回调累计(T4c L2894–2902) → **`_relHighestPriceUsd` + afterFirst9s(T4g L2971–2984)** → RSI 秒/bar(T4c L2988–3010) → 峰链 + `_postPeak*` 清零 + `_postPeakReset`(T4c L3014–3023) → pending fire 峰 → 块收盘链(T4b L3029–3087)。
- 跨切片接口建议：
  - T4c 峰链写点返回同 tick `post_peak_reset: bool`（或作为 processTick 局部），传给 T4g L3090 块；
  - `_buildFactorMap` 尾部须能调用 T4g mmShape/organic 钩子（传入已构建的完整 `FactorMap`/`Value` 表）；`FactorMap` 用可查键的 map 或 typed struct 字段；
  - T4i 调度 `build_trigger_factor_map` 须保留「完整路径=推进」「slow neededKeys=mmShape 只读 / organic 按键」「subset 快路径=按 `_wantOrganicShape` 物化 12 依赖」三态。

### 6.2 交叉切片所有权（已签/已定；B1 签收 T4e 交叉契约）

| 项 | plan/前序 spec 现状 | 本 spec 提议 |
|---|---|---|
| `_postPeak*` 四计数器 | plan §4.F6 把「峰后流动性累计器」归 T4g；T4c spec §1.3/§5.3(h) 已认领清零（L3014–3023）并产生 `_postPeakReset` | **已签**：清零归 T4c；累计写点（L3090–3098）与读点归 T4g；接口=同 tick 布尔 `post_peak_reset`。T4c 未落地时 T4g 不复制清零，Phase 1 用 `patchTokenState` 种 `_relHighestPriceBnb/_postPeak*` 做最小单测，Phase 2 集成接 T4c 信号（§1.5）。 |
| `_updateDipState` 调用槽位 | T4b 未认领（归 T4g）；T4c §5.3(a) 留位 L2863；T4a §5 34.x 未列；plan T4g 认领 | T4g 拥有方法 + 调用槽位（`_relPriceTrend.push` 后、`_tradedBlockPrices` 前）；若 T4b 落地时 push 槽位不同，须保持 L2861→L2863 相对序（dip 读的是本 tick price，写点只依赖 priceBnb/ts，不依赖 `_relPriceTrend` 内容，但滑窗消费链应看到本 tick；保持 JS 相对序）。T4b/T4c/T4g 三 spec 均写同一序列。 |
| `_marketOnTick` 调用槽位 | T4a spec §5 未列（T4a 只认领到 processTick 骨架）；plan T4g 认领 | T4g 拥有 L3123 调用（`_recentTicks`/`_clsTicks` 后、quiet 前）；T4a process_tick 骨架由 T4g 补该槽位（位于 T4b quiet 之前）。 |
| `_marketRegisterBirth` 调用槽位 | T4a 首 tick 块（firstTickAt） | T4g 拥有调用 L2470（首 tick 块内）；T4a 骨架须加 hook。 |
| 分类器轨迹 `_maintainCls` | T4a/T4b/T4c/T4e spec 推给 T4g；plan 要求 default(true) 覆盖 | **已定归 T4g**（B3）：`_clsTicks` push/`_lastBigTickAt`/`_pruneClsTicks`/`_relHighestPriceUsd`/afterFirst9s 族与 7 个 state 字段唯一实现；T4a/T4b/T4c/T4e/T4f/T4h/T4i 不得再实现写点；T4a 只保留 `maintainClassifierTracks` 配置与 state 占位。**Lead 已定（R1）**：`_relHighestPriceBnb/_relHighestAt` 写点仍归 T4c；cls 验收 `requires:["T4a","T4c"]`（Phase 1b，T4c 落地后必过），不得无 T4c 模拟峰链或作为 Phase 1 独立验收。 |
| T4e 交叉契约（**已签**） | T4e spec §1.1/§4.3：T4e 提供 mmShape 3 键 + organic 4 键；T4e §5.1/§5.2 认 EPR（L3682）/market（L4395）/postPeak 槽位归 T4g | **签收**：T4e→T4g 提供 `blockGapLe1Pct16/bundle2WalletBnbSharePct/bundle2WalletBnbShareWinPct`（mmShape 3）+ `firstBlockBuySupplyPct/launchBundleClusterSharePct`（organic 4 中另 2，union T4e=5 键；organic 4 含 `bundle2WalletBnbSharePct`）；T4g→T4e 槽位按 T4e §5.1 L473/L480/L500/L510 与本文 §6.1 一致；不双写、不改变相对序。 |
| Lead 已定三项归属（**签收**） | `sweepBlockStats` 共享 helper / `entrySmallSell` reader / `roundTripNoteTick` | **挂账**：`sweepBlockStats` 共享 helper 归 **T4d**（T4e 只写 `_blockBuyWalletsAll/_blockBuyBnbAll`）；`_entrySmallSellBundleFactors` reader 归 **T4f**（T4e 写 `_entrySmallSellBlocks/_entrySmallSellBundleCandidateBlocks/_entrySmallSellBundlePruneAt/_walletFirstBuyBlock`）；`_roundTripNoteTick` 归 **T4e**；T4g 三者均不实现。 |
| T4h 尾三键顺序（**已定**） | T4h spec §4.8：T4h 投影块 L11766–12065 在 T4g 尾三键之前 | T4g 尾三键（L12070/L12076/L12084）在 T4h 之后执行；T4g 不重排/不覆盖 T4h 注入值；`build_factor_map_inner` 的 `shared: &mut` 为 T4h/T4g/T4i 共同前置。 |
| EPR 钱包段调用 | T4a/T4d `_applyWalletAggregation` 最顶、T4a/d `applyWalletTick` | T4g 拥有 L3682 调用、L4397–4412 pending 出队、L2712/2723–2729 价格段；T4d 不得把 EPR 混入 `_walletNetTokens`（独立 `_eprWalletNet`，数据面仅非 outlier 行）。 |
| `secSinceOrganicShape` 快路径 | plan §6 T4g 列 `_noteOrganicShapeState`；T4i 列 `_buildSubsetFactorMap`/键清单 | T4g 拥有谓词/latch/12 依赖常量/读点语义；T4i 拥有快路径调度与 fast list 内容（当前 JS 已含 `secSinceOrganicShape` + 12 deps）；两 spec 必须引用同一 `_ORGANIC_SHAPE_DEPENDENCY_KEYS` 清单与 `_wantOrganicShape` 规则。 |
| `mm-shape-monitor` 归属 | plan §11 Q8 | **本 spec 默认落定**：`richer-fa` 内私有 `mm_shape.rs` 迁入 `isMmShapeAliveLoose/Strict` 全部常量与逻辑（零外部依赖）；`isMmShapeExemptBuyType`/`isMmDownsideExitLeg` 归 M3/`richer-analysis`（依赖 `market-maker-types`）；若将来整体提纯到 `richer-core::fa_pure_monitors` 属等价重构，FA 接口不变。 |
| 市场 singleton 生命周期 | plan §11 Q1 | **本 spec 落定**：保留 Rust `SharedFaState` 单例（`shared.rs` 已有 `market_feed_enabled/market_regime`）+ 显式 reset（`set_market_feed_enabled(true/false)` + `reset_shared` 清 regime），与 JS 跨实例/跨实验共享语义一致；不改成 per-instance；对拍复现 `_test_market_regime` S1/S9。 |
| 停用 gang 分支 | plan Q9；T4a 保留 | T4g 不涉及 gang 专属分支（EPR/dip/market 按 tick 数据驱动，不看 platform）。 |

---

## 7. 数值例与边界（Node 探针实测；2026-12-24）

> 以下全部零 DB/零网络实测（node v23.4.0，`require('./src/services/FourMemeFactorAggregator')`，`setMarketFeedEnabled(false/true)` 隔离）。探针脚本用 ephemeral `/tmp/fa-t4g-probe1..8.cjs`、`/tmp/t4g-qa-verify.cjs`、`/tmp/t4g-qamm.cjs`、`/tmp/t4g-qaorg.cjs`；关键片段与结果如下（可复跑；无手写期望）。

### 7.1 键数/sha/空态（命令实测）

```
$ node -e 'const crypto=require("crypto"),fs=require("fs"),FA=require("./src/services/FourMemeFactorAggregator");
  const keys=fs.readFileSync("docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md","utf8")
    .match(/#### M1-T4g（31）\n`([^`]+)`/)[1].split(",").map(s=>s.trim());
  console.log("count",keys.length,"uniq",new Set(keys).size,
    "sha",crypto.createHash("sha256").update([...keys].sort().join("\n")).digest("hex"),
    "missing",keys.filter(k=>![...new FA({}).getFactorKeys()].includes(k)));
  const fa=new FA({}); fa.registerToken("0xt",{createdAtMs:1700000000000,totalSupply:1e9});
  const f=fa.buildFactorMap("0xt",1700000060000);
  console.log(JSON.stringify(Object.fromEntries(keys.map(k=>[k,f[k]]))))'
```
结果：
- `count 31 uniq 31 sha 90bbeb6b5eab24a41cab49a43eddf0119caa22f1c1d7a51f4ed45b1898e39fbf missing []`
- 空态：`dipActive:0, dipPreHighMcap:null, dipReboundPct:0, dipTriggerDropPct:0, shakeoutReclaim:0, mmShapeBrokenSec:0, mmShapeBrokenStrictSec:0, secSinceOrganicShape:null, postPeakBuyBnb:0, postPeakLiqPct:null, postPeakSmallBuyShareBnbPct:null, postPeakSmallBuyShareCntPct:null, postPeakLowAgeSec:null, reboundFromPostPeakLowPct:null, maxDrawdownFromPeakPct:null, upLegNetBnb:null, waveBuyerStillLongPct:null, marketActiveBuyers10m:null, marketActiveSellers10m:null, marketActiveWallets10m:null, marketAvgTradeBnb10m:null, marketBnbPerWallet10m:null, marketBuyBnb10m:null, marketDeathRate30m:null, marketFlowBsRatio10m:null, marketNewbornCount1h:null, marketRocketRate30m:null, marketSellBnb10m:null, marketTotalBnb10m:null, marketTradeCount10m:null, marketYoungMeanRet30m:null`（7 个 0 + 24 个 null；全部 `hasOwnProperty===true`）。

### 7.2 `postPeakLiqPctOf`

命令：`node -e 'const FA=require("./src/services/FourMemeFactorAggregator"); for(const a of [[10,4,2,2],[10],[10,0,0],[],[1,2,3,4,8,0,2,6],[5,5,1],[3,3]]) console.log(a,FA.postPeakLiqPctOf(a)); console.log(FA.postPeakLiqPctOf(null))'`
结果：
| 输入 | 输出 |
|---|---|
| `[10,4,2,2]` | `20` |
| `[10]` | `null` |
| `[10,0,0]` | `null` |
| `[]` | `null` |
| `null` | `null` |
| `[1,2,3,4,8,0,2,6]`（峰 idx4=8，后 `[2,6]` 中位 4） | `50` |
| `[5,5,1]`（并列峰取最早 idx0，后 `[5,1]` 中位 3） | `60` |
| `[3,3]`（峰 idx0，后 `[3]`） | `100` |

### 7.3 mmShape 状态机 + toFixed quirks

实测（`_noteMmShapeState` 直调，state={} 空壳；ALIVE 六键=`curVs=85,gap16=81.25,tps=2.32,act=3.47,b2=81.05,b2win=81.05`）：
| 场景 | 实测 |
|---|---|
| ALIVE @T0 | `since=null, lastEval=T0, brokenSec=0` |
| curVs=70 恰线 | `since=null`（70 不破位） |
| curVs=69.999 @T0+2000 | `since=T0+2000`（首次破位锁存） |
| gap16=60 恰线（从 broken 恢复） | `since=null`（恢复清零） |
| gap16=59 @T0+6000 | `since=T0+6000` |
| 同刻带 `actTotalBnb=NaN` | `since=null`（证据不足清零） |
| act=0.29 恰线 | alive（since 保持 null） |
| act=0.28 | broken（锁存） |
| now 回退（T0+7000 < lastEval T0+10000） | 忽略（`since`/`lastEval` 不变） |
| 同 now 两次评估 last wins | 先 alive → `since=null`；同 now 再 broken → `since=T0+12000` |
| strict 独立 | curVs=75 恰线 alive；74.9 broken；gap=75/tps=1.25/act=1.0/b2=50/b2win=50/curVs=75 全恰线 alive；gap=74.99 broken；strict 与 loose 字段互不影响 |
| brokenSec 读数 | `349ms→0.3`、`350ms→0.3`（`(0.35).toFixed(1)==="0.3"`）、`250ms→0.3`、`70050ms→70`（`(70.05).toFixed(1)==="70.0"`）；`now<since→0`；`since=null→0` |

### 7.4 organic 谓词/边界/舍入

实测（`FA.isOrganicShapeMatched` + `_noteOrganicShapeState`）：
- GOOD（恰线帧，含 `firstBlockBuySupplyPct=24.99`）→ `true`；把 `firstBlockBuySupplyPct` 改 `25` → `false`（严格 `<25`）；`currentVsLaunchPct=300` → true，`300.01` → false；`tradedBlkCount=70` → true，`70.01` → false；逐一将 12 键各降/升 0.01（或 -0.001）均 → `false`；`riseSpeed:null` → false。
- latch：空 state `_noteOrganicShapeState(st,T0,null)` → `null`，`lastMs=null, lastEval=T0`（**注意**：虽然 factors null，eval 水位仍推进到 T0，因 `now` finite 且 lastEval null；不是「不推进」——源码 L6458–6460 对 factors 只影响 lastMs，eval 必推进）。匹配帧 @T0 → `0`，`lastMs=T0,lastEval=T0`。@T0+29994 再匹配 → `0`（lastMs 重置为 T0+29994）；@T0+30005 不匹配 → `0.01`（`30005-29994=11ms`）；若 lastMs 仍 T0 则 29.99/30.01（`_test_organic_shape_memory` C1）。
- backdate `now=T0-1`（lastMs=T0）→ `null`，不推进 `lastEval`（仍 T0+30005）；非有限 now（Infinity）→ `null` 不改 lastEval。
- 舍入（lastMs=T0，later now 不匹配）：`now=T0+1234 → 1.23`；`T0+5655 → 5.66`；`T0+1005 → 1`（`Math.round`，非 toFixed）。

### 7.5 EPR

实测（token `0xe`，T0 注册，supply 1e9；每 tick 数据面 buy/sell 见下）：
1. t0: buy 0.1 @1e-8, bn100/li0, wallet A → build(T0)：`postPeakLowAgeSec=0, rebound=0, mdd=0, upLegNetBnb=0.1, wave=100`；state `peakPrice=1e-8, low=1e-8, upLeg=0.1, seq=1, wave 1/1, pending=0`。
2. t+5s: buy 0.2 @8e-9, bn101, wallet B → build(T0+5000)：`age=0 (lowAt=T0+5000), rebound=0 (_relPriceBnb=8e-9/low=8e-9), mdd=20.00, upLeg=0.1（未创新高锁存）, wave=100（成员仅 A：B 的 key bn101 > peakKey bn100，入堆待晋升，buyers=1/stillLong=1）`；state low=8e-9, lowAt=T0+5000, wave 1/1。
3. t+10s: buy 0.3 @1.2e-8, bn102, wallet C（新峰）→ `age=0, rebound=0, mdd=0, upLeg=0.5 ((cumBuyAfter 0.6)−(dq[0].cumBuyBefore 0.1)), wave=100`；deque=`[(5000,8e-9,seq1,cumBuyBefore0.1,cumSellBefore0), (10000,1.2e-8,seq2,cumBuyBefore0.3,cumSellBefore0)]`；wave 3/3。
4. t+11s: A 卖 100 token @1e-8（bnb 0.05）, bn103 → A net=0（100−100）→ state wave 3/2；build(T0+11000)：`mdd=16.67 ((1.2e-8−1e-8)/1.2e-8*100), age=0（本行 low 更新 1e-8 @11000）, rebound=0, upLeg=0.5, wave=66.7 (2/3)`。
5. defer 乱序（t1@bn200 A, t2@bn201 B，价格同 1e-8；`deferWallet:true` 后逆序 apply t2→t1）：
   - price 段后：`pendingCount=2`，keys `["t|0x…|0","t|0x…|0"]`（tx_hash 不同；实际探针 `t|0x00000005|0` 等）；build(T0+1000).wave=`null`（pending>0），`upLegNetBnb=0.1`（首峰 t1）。
   - apply t2：pending=1，members=[]，stillLong=0，wave=`null`（t2 key bn201 > peakKey bn200 → 入堆）。
   - apply t1：pending=0，members=[`0xa`]，stillLong=1，wave=`100`（t1 key==peakKey 直接入集）。
6. 堆晋升（t1 bn10 1e-8 A, t2 bn11 2e-8 B [峰], t3 bn12 1.5e-8 C；逆序 apply t3,t2,t1）：
   - apply 后 members=[`0xb`,`0xa`]，heap=[[`0xc`,bn12]]，buyers=2 long=2 pending=0，wave=100；t4 bn13 3e-8 D 新峰 → sync 晋升 C 及 D（D 在 apply t4 时 key<=new peak 直接入集）→ members=[b,a,c,d]，buyers=4 long=4，wave=100。
   - A 卖半仓（剩正）→ long 不变 4；A 再全卖（net=-990000050）→ long=3，wave=75。
7. 数据面/outlier/dust（**B4 #7 拆独立子场景，每条明确基线**）：
   - **子场景 A（基线=t0 buy 0.1 @1e-8,bn100,li0）**：`dust 0.0005`（bnb<0.001）→ seq 仍 1、cumBuy 0.1、`_eprWalletNet` 未变；`price_outlier:true` 0.1 → seq 仍 1、cumBuy 0.1、net 未变；dust defer → `_eprPendingCount=0`（不登记 pending）。
   - **子场景 B（新票首行即 bnb=0.001 恰线 buy）**：数据面成立 → 行后 `_eprRowSeq=1`（seq 从 0 分配）、`_eprCumBuy=0.001`、walletNet +tokenAmount；不建峰（<minPriceUpdateBnb 0.002 非可靠价）→ `_eprHasPeak=false`。
   - **子场景 C（基线=t0 buy 0.1 后，再接 bnb=0.001 buy）**：数据面成立 → 行后 `_eprRowSeq=2`、`_eprCumBuy=0.101`、walletNet 增加该行 tokenAmount（**不是 seq 1/cumBuy 0.001**）。
   - **子场景 D（孤立 `price_outlier:true` 0.1 作首行）**：不入数据面 → `seq` 仍 0、cumBuy 0、无峰、无 pending；`price=0` 同样不入。
8. `_eprTickKey`/`_eprKeyCmp` 实测：见 §4.4.2 表（`t|0xabc|3`、`t|0xabc|`、`b|5|3`、`f|||1700000000000|sell|0.5|0`、`b|0|0`；`cmp(K1,K2)=1`（K1 bn10 vs K2 bn9）、`cmp(K2(ts200),K3(ts150))=50`、`cmp(null,K1)=-1`、`cmp(null,null)=0`）。
9. `postPeakLowAgeSec` 无新 tick：t0 1e-8，t+2s 0.8e-8（lowAt=T0+2000）→ build(T0+2000)=0；build(T0+2750)=0.75；build(T0+1999)=0（Math.max(0)）。

### 7.6 峰后流动性 / 峰后买入

实测（token `0xp`，t0 buy 0.1 @1e-8）：
- t0 是首可靠价峰 → postPeakReset=true → 不计：`postPeakBuyBnb=0, shares=null/null, postPeakLiqPct=null`，state `_secVol=[0.1], _postPeakBuyBnb=0,cnt=0`。
- 后接：`+1s buy 0.079 @0.9e-8`、`+2s sell 0.5 @0.9e-8`、`+3s buy 0.08`、`+4s buy 0.1`、`+5s buy 0.2 (block 1 → chainLate)`：
  - `_secVol=[0.1,0.079,0.5,0.08,0.1,0.2]`（chainLate 0.2 入 secVol；卖出 0.5 也入）；
  - postPeak 累计=0.079+0.08+0.1=0.259（chainLate 0.2 不计；卖不计）：`postPeakBuyBnb=0.259`；小金额 `<0.08` 只有 0.079 → `30.5`（0.079/0.259=30.50）；小笔数 `<0.1` 有 0.079、0.08 → `66.67`（2/3）；`postPeakLiqPct=20`（峰秒 idx2=0.5；后 [0.08,0.1,0.2] 中位 0.1 → 20）。
- `+6s buy 0.3 @1.1e-8`（新峰）→ reset：`postPeakBuyBnb=0`，shares=null/null；state 四计数器 0。
- `+600s buy 0.5` → 计入（`ts-firstTickAt=600000 <= 600000`）：`_secVol` len=601，`_secVol[600]=0.5`，`postPeakBuyBnb=0.5`；`+601s buy 0.5` → 不计（sec601 不写，len 仍 601，postPeakBuy 仍 0.5）。
- `build(T0+601000).postPeakLiqPct=40`：`_secVol` 中最大秒仍是 idx2=0.5；其后的有效秒 = sec3=0.08, sec4=0.1, sec5=0.2, **sec6=0.3**（+6s 新峰值 tick 的 0.3 也写入 `_secVol`）, sec600=0.5 → 升序 [0.08,0.1,0.2,0.3,0.5] 中位 0.2 → 0.2/0.5×100=40。**注意两个「峰」口径不同**：`postPeakLiqPct` 的峰=逐秒成交额最大秒（`_secVol` argmax，与可靠价峰无关）；`postPeakBuy*` 的峰=可靠价全时峰（`_relHighestPriceBnb`）。

### 7.7 市场截面（含 defer+memo quirk）

命令/序列：`FA.setMarketFeedEnabled(false); FA.setMarketFeedEnabled(true);` `new FA({fourmemeWs:{factorParams:{marketMinCohort:2,marketMatureMs:10*MIN,marketCohortWinMs:40*MIN}})`；T0=1758900000000（分钟对齐），token a/b birth T0-1000。
- ticks：`a` T0+1s buy 0.3 Wa bn10；T0+2s buy 0.5 Wb bn11（价 1.2e-8）；T0+3s sell 0.2 Wa bn12（价 0.9e-8）；`b` T0+4s buy 0.6 Wc bn13。快照 @T0+5s：
  `newborn1h=2, cohortN=0 (age≈6s<10m), rates=null/null/null, flowBuyBnb=1.4 (0.3+0.5+0.6), flowSellBnb=0.2, flowBsRatio=null (<1), totalBnb=1.5999999999999999, tradeCount=4, activeWallets=3, activeBuyers=3, activeSellers=1, avgTradeBnb=0.39999999999999997, bnbPerWallet=0.5333333333333333, fedAgeMs=4000`（**全部 raw 未舍入**；同时刻 `buildFactorMap` 14 键同值映射）。
- 同分钟 memo：在已有 4 笔后首次 `computeMarketSnapshot(T0+5000)` 冻结该分钟（1.4/4 笔/3 钱包）→ 之后同分钟再加 tick（T0+6000 买 9）并 `computeMarketSnapshot(T0+7000)` 仍返回同一冻结对象（buy 仍 1.4，非 10.4）；下一分钟 `computeMarketSnapshot(T0+MIN+1000)` 解冻重算：buy=10.4（1.4+9），tradeCount=5，wallets=4。
- 边界（fresh 实例逐项实测，避免 memo 干扰）：
  - `newborn1h`: age 60m-1=1、60m 恰=1、60m+1=0；now<birth（负龄）=1。
  - `cohortN`: age 10m-1=0、10m=1、40m=1、40m+1=0（minCohort=1 探针）。
  - `deathRate`: idle 539999→0、540000→1、540001→1（idle 基准 `now-rec.lastTs`；`lastTs` 注册时=首 tick ts，每次 `_marketOnTick` 覆盖）。
  - `rocketRate` / `youngMeanRetPct`：3 个成熟票（birth T0-11m）m1 峰 +100%、m2 峰 +50%、m3 0% → cohort=3、rocket=`1/3`、youngMean=`49.99999999999999`（(100+50+0)/3）、death=0（@T0+6s）。
  - `flowBsRatio`: sell 0.99 → null；sell 1.0（buy 0）→ `0`；buy 0.3 + sell 1.0 → `0.3`。
  - `bnb=0` tick：tradeCount=1、wallets=1、buy=0、avgTradeBnb=0、bnbPerWallet=0、bsRatio=null。
  - 环 11 分钟窗：分钟 0..12 每分 0.1 buy → @min12 `buy=1.0999999999999999` (11 槽 min2..12，min0/1 被 11/12 覆盖)、n=11、wallets=11；在窗内旧分钟（min5）再 tick 5.0 → @min13 `buy=5.999999999999998`、n=11（基础 min3..12 共 10 笔×0.1 + late 5.0；10+1=11 笔）；在窗外旧分钟（min1，槽已被 min12 覆盖）tick 7.0 → @min14 `buy=5.899999999999998`、n=10（min4..10 7 笔 + min11 + min12 + late min5 =10；buy 0.7+0.1+0.1+5=5.9），旧分钟 7.0 被 `_marketBucket` 丢弃（n 从 11 降到 10 = 基础 min3 滑出；late min5 仍在窗内；`buy` 减少 0.1 即 min3 的成交）。
  - TTL：出生 T0 的票在 tick ts=T0+65m 恰 → size=1；T0+65m+1 → size=0（FIFO 写时删）。
  - 出生注册门：首 tick 距 birth 40m 恰 → size=1；41m → size=0（但 `startedAt` 仍被设为首 tick ts → `fedAgeMs=now-startedAt` 非 0）；`createdAtMs=0` 经 registerToken 回落 Date.now（`info.createdAtMs || Date.now()`），非「birth=0」测试请用 `patchTokenState` 种 `createdAtMs:0`。
  - 未 feed：`computeMarketSnapshot`=null、`getMarketRegistrySize()=0`；feed on 无 tick：snapshot 非 null（`newborn1h=0,cohortN=0,rates=null,flow*=0,tradeCount=0,wallets=0,avg/bpw=null`）。
- **defer+memo 实测**（§1.4-#10）：
  - `registerToken('0xz',{createdAtMs:T0-11*MIN})`，feed on，`fa.on('factorsUpdated',…)`；`t=1s buy 0.3 sender 0xwallet`，`processTick(t,{deferWallet:true})`（emit 默认开）→ 事件 0 factors：`marketActiveWallets10m=0, marketBuyBnb10m=0.3, marketTradeCount10m=1`（价格段钱包 null）；
  - `applyWalletTick(t,{})` → 事件 1 factors：`marketActiveWallets10m=0`（**仍 0**；同分钟 memo 已冻结）、buy=0.3；
  - 同分钟 `buildFactorMap(T0+2000)`：wallets=0；
  - 下一分钟 `buildFactorMap(T0+MIN+1000)`：wallets=1（memo 解冻重算，包含已补计钱包）。
  - 直推对照同 tick 集（t1 buy 0.4 0xRealA、t2 sell 0.1 0xreala）：wallets=1、buyers=1、sellers=1、tradeCount=2、totalBnb=0.5（`_test_market_regime` S10D/E）。
- `_marketOnTick` `lastTs` 回拨：可在旧行（同 token 旧分钟/旧块）后观察 `deathRate` 提前/延后；按源码无条件 `rec.lastTs=ts`。
- `marketActiveWallets10m` 子集路径示例（`_test_t429_momentum_types` E1）：两笔各 1 BNB 同钱包 → `marketBnbPerWallet10m=2`, `marketAvgTradeBnb10m=1`, `marketActiveWallets10m=1`；subset 只返回 requested 键且与 full `Object.is` 相同。

### 7.8 `getFactorKeys` 探针与三态

- 空实例（feed off、preFilter null）`getFactorKeys()` 490 键（含 31 T4g）；T4g 键全部由空 state 完整 build 的探针收录（且静态导出 `postPeakLiqPctOf`/`isOrganicShapeMatched`/`ORGANIC_SHAPE_DEPENDENCY_KEYS`）。
- `_SUBSET_FAST_KEY_LIST` ∩ T4g = **25 键**：dip 5 + EPR 5 + market 14 + `secSinceOrganicShape`；**缺 6 键**：`mmShapeBrokenSec, mmShapeBrokenStrictSec, postPeakBuyBnb, postPeakLiqPct, postPeakSmallBuyShareBnbPct, postPeakSmallBuyShareCntPct`。
- `_TRIGGER_CHEAP_KEY_LIST` ∩ T4g = **11 键**：dip 5 + EPR 5（`postPeakLowAgeSec, reboundFromPostPeakLowPct, maxDrawdownFromPeakPct, upLegNetBnb, waveBuyerStillLongPct`）+ `secSinceOrganicShape`；market 14 不在 cheap list。
- `_ORGANIC_SHAPE_DEPENDENCY_KEYS` 12 键全部在 `_SUBSET_FAST_KEY_LIST`（实测 `fast.includes` 全 true）。
- `getFactorKeys` 在 feed on 下调用会触发 `_getMarketSnapshot(Date.now())`（写 memo）——T4a §9.4 已要求单列录制（T4g fixture 记录调用前后 `snapMinute/snap`/可观察 `computeMarketSnapshot`）。

### 7.9 慢路径组值语义实测（B2；Node 探针 `/tmp/t4g-qa-verify.cjs`）

- **dip 带活跃事件**（t0 100 → t+1s 86 bnb 0.1；`_buildFactorMap(st,T0+2000,{neededKeys:new Set(['dipActive'])})`）→ 5 键全实值：`{dipActive:1,dipPreHighMcap:100000,dipTriggerDropPct:-14,dipReboundPct:0,shakeoutReclaim:0}`；`neededKeys:new Set(['tokenAgeSec'])`（整组未请求）→ `{dipActive:0,dipPreHighMcap:null,dipTriggerDropPct:0,dipReboundPct:0,shakeoutReclaim:0}`。
- **EPR 带峰**（t0 buy 0.1 @1e-8，t+5s buy 0.05 @8e-9；`neededKeys:new Set(['upLegNetBnb'])`）→ 5 键全实值：`{postPeakLowAgeSec:0,reboundFromPostPeakLowPct:0,maxDrawdownFromPeakPct:20,upLegNetBnb:0.1,waveBuyerStillLongPct:100}`；`neededKeys:new Set(['tokenAgeSec'])` → 5 键全 null。
- **market**：请求任一键→14 键全实值；整组未请求→14 键全 null（§5.4/§9.2 `fa-t4g-slow-groups-001`）。
- **subset**：`buildTriggerFactorMap(...,['dipActive','marketNewbornCount1h'])` 仅返回这 2 键；请求 `['secSinceOrganicShape']` 返回 13 键（本键+12 deps）；subset 才逐键 `need(k)`。

### 7.10 边界/方向/计数/数值实测（B4；Node 探针）

- `_eprKeyCmp`：`cmp(K1 bn10,K2 bn9)=1`（a 更晚；`≤0` 才不晚于）；`cmp(K2 ts200,K3 ts150)=50`；`cmp(null,K1)=-1`；`cmp(null,null)=0`。
- `_eprPendingHeap`：JS 为 **0-based** 数组（root=0，父 `(i-1)>>1`，子 `2i+1/2i+2`；`_eprHeapPush`/`_eprHeapPop` L7047–7078）。
- 负 mk：`fm._marketOnTick('x', -1, true, 0.1, 1e-8, true, 'w')` → `TypeError: Cannot read properties of undefined (reading 'k')`（`ringFlow[-1]` undefined，非「写负 slot.k」）。mk=0（ts=1000）：`_marketOnTick('x',1000,…)` 后 `computeMarketSnapshot(1000)` → `{minuteKey:0,totalBnb:0,tradeCount:0,activeWallets:0}`（写入但快照 `s.k>0` 排除）。
- `-0`：首峰 buy 0.004，新峰（价 2e-8）卖 0.00400006 → 新峰 `_eprUpLegNetBnb` 计算 `parseFloat((0.004-0.00400006).toFixed(4))` = **`-0`**（`Object.is(f.upLegNetBnb,-0)===true`；state 亦 `-0`）；`json` 序列化丢符号但 compare/encoding 用 `$jsNumber:"-0"`。
- `dipReboundPct`：正常写点恒 ≥0（trough 更新在前）；仅 patch 负 state 才输出负 round2。
- mmShape T4e 依赖 3 键（`blockGapLe1Pct16,bundle2WalletBnbSharePct,bundle2WalletBnbShareWinPct`）；organic 12 依赖 = T4a 3 + T4b 2 + T4c 3 + T4e 4。

### 7.11 跨路径终态反例实测（B7；Node 探针 `/tmp/t4g-qamm.cjs`、`/tmp/t4g-qaorg.cjs`）

- **mmShape（`_test_mm_shape_monitor` 同款 4 tick：block 100–103，price 1e-8→1.05e-8→0.9e-8→0.85e-8，bnb 0.05，ts T0..T0+1500 每 500ms，created T0-60000，FLAP；emit 默认开；末 build(T0+2000)）**：
  | 臂 | `_mmShapeBrokenSinceMs` | `mmShapeBrokenSec` |
  |---|---|---|
  | direct（`processTick` 默认） | `T0+1000` | `1` |
  | defer 正序（`deferWallet:true` + `applyWalletTick` 正序） | `T0+1500` | `0.5` |
  | defer 逆序 | `T0+2000` | `0` |
  同事件集、全部 wallet 已 apply、同 now 最终 build 仍不同 → **禁止断言直推≡defer 终态**；按三臂分别录制。
- **organic（`_test_organic_shape_memory` 8 块真实 tick 流，created T0、supply 2e9、ROUTER；emit 默认开；末 build(T0+20000) 非命中帧）**：
  | 臂 | `_organicShapeLastMs` | `secSinceOrganicShape` |
  |---|---|---|
  | direct | `T0+4100` | `15.9` |
  | defer 正序 | `T0+4100` | `15.9` |
  | defer 逆序 apply | `null` | `null` |
  → **禁止断言直推≡defer 终态**（逆序被 `now < lastEval` 守卫跳过匹配帧）；三臂分别录制。
- **market defer+memo**：见 §7.7（同分钟 direct wallets=1 vs defer 同分钟 build/emit=0，下一分钟才 1）。

---

## 8. 停用服务 / 默认值投影（T4g 相关）

- T4g **无叙事/GMGN/作弊/FP 注入投影键**；唯一 opt-in 机制=市场截面 feed（`setMarketFeedEnabled`，两引擎构造后开、stop 关：`FourMemeWssTradingEngine.js:701/1975`、`BacktestEngine.js:562/2500`）。
- **默认（feed off）**：14 market 键全 `null`（非 0 非缺）；其它 17 键照常计算（dip/mmShape/organic/EPR/postPeak 不受 feed 影响）。
- **feed on 无 tick**：市场键为 `0`（newborn/buy/sell/total/tradeCount/wallets/buyers/sellers）或 `null`（rocket/youngMean/death/flowBsRatio/avg/bpw）——见 §7.7。
- **观察版红线**：market 14 键是观察版（源码 L958–964：任何交易策略 condition 不得引用 market*；`audit-strategy-factor-keys.js` 报错；null 过 ConditionEvaluator 恒 false 为二道保险）。**但迁移仍须逐键输出/对拍**；FP 门臂（如 `market_newborn_hot`）可读因子表（非策略 condition），故 market 键值必须正确。
- 其它 T4g 键（dip/mmShape/organic/EPR/postPeak）是现行策略/臂/类型判据的真实输入（如 `late_pit_shakeout_reclaim`、`mm_early_organic_absorption`、`mm_early_organic_momentum`、`mm_post_peak_*`、`mm_burst_then_dry` 等），无停用服务耦合；`mm-shape-monitor` 的 `MM_SHAPE_EXEMPT_BUY_TYPES`/`isMmShapeExemptBuyType`/`isMmDownsideExitLeg` 属策略/门层消费（M3）。
- `mmShape` 谓词对 `factors` 缺失键 fail-closed（null→清零破位计时，偏向不豁免）；organic 对 null/缺键 fail-closed（false→不匹配）。
- **分类器轨迹（B3）**：`config.maintainClassifierTracks` 缺省 true；`false` 时跳过 `_relHighestPriceUsd`/afterFirst9s/`_clsTicks`/`_lastBigTickAt`/`_pruneClsTicks` 全部维护（state 保持初值），**不影响 31 因子键与其它切片因子键**，也不影响 T4c `_relHighestPriceBnb/_relHighestAt`、`_recentTicks`、`uniqueTraders`。这些字段不是 490 因子键，但属 `getTokenState`/encode 白名单（42 字段）。

---

## 9. 对拍 fixture、测试锚、Rust 结构与验收

### 9.1 Fixture 录制、Harness 扩展、encode.rs 与索引（B8 可执行清单）

- 目录与脚本：
  - 小 fixture：`rust/fixtures/fa/t4g/*.json`（进 git）；大 fixture（`fa-large-t4g-001`）只在 182 录制、登记 `docs/rust-migration/fixture-index.json`。
  - JS 录制侧：`scripts/rust-parity/record-fa-t4g-fixtures.cjs` + `scripts/rust-parity/fa-t4g-fixture-harness.cjs`。**基于 T4a/T4b harness 参数化复用**（`fa-t4a-fixture-harness.cjs` 的 codec/ROSTER_SETTERS/loadFreshFA + `fa-t4b-fixture-harness.cjs` 的 slice 配置/expectIds/eventsExpectCount 模式；禁止再写死 T4a 38/61 键）。
  - Rust 侧：`rust/crates/richer-fa/tests/t4g_units.rs`（Phase 1/1b 单元/helper/TimeMs/cls 等）、`rust/crates/richer-fa/tests/t4g_fixtures_parity.rs`（镜像 `t4b_fixtures_parity.rs`，跑 `rust/fixtures/fa/t4g/*.json` 并 `compare_json`；独立集合默认执行，集成集合经 Phase 2 门禁显式全量执行，不得静默跳过）。
    - Phase 1 命令：`cargo test --manifest-path rust/Cargo.toml -p richer-fa --test t4g_units --test t4g_fixtures_parity`（parity 测试默认只跑 `scope` 含 `independent`/`both` 的独立段；`both` 的 integration 段不满足 requires 时显式标记 pending 且不计通过。**cls 的 `scope:"both"` 独立段可在 Phase 1 跑，但不构成 cls 验收**）。
    - Phase 1b 命令（T4c 落地后必跑；`requires:["T4a","T4c"]`）：`T4G_INTEGRATION=1 cargo test --manifest-path rust/Cargo.toml -p richer-fa --test t4g_fixtures_parity -- fa-t4g-cls-001`（运行 `fa-t4g-cls-001` 全段含 integration 段并全绿；T4c 未落时只标 pending、不得伪装 PASS）。
    - Phase 2 命令：`T4G_INTEGRATION=1 cargo test --manifest-path rust/Cargo.toml -p richer-fa --test t4g_fixtures_parity`（必须运行全部 `scope` 含 `integration`/`both` 的 fixture 且全绿；环境变量未设时测试须打印「integration fixtures pending Phase 2 prerequisites」风险提示，不得伪装 PASS）。
  - 索引：`docs/rust-migration/fixture-index.json` 的 `smallFixtures` 逐条登记 `{fixtureId, slice:"M1-T4g", scope:"independent"|"integration"|"both", path:"rust/fixtures/fa/t4g/<id>.json", sha256, keyCount:31, requires:[...]}`；`largeFixtures` 登记 `{fixtureId:"fa-large-t4g-001", slice:"M1-T4g", path182:"<182 路径>", sha256}`（大文件不入 git）。

**顶层 schema（沿用 T4a §9.1 / T4c §9.1 编码；字段修正）**：
```json
{
  "fixtureId": "fa-t4g-<family>-001",
  "slice": "M1-T4g",
  "scope": "independent",
  "requires": [],
  "schemaVersion": 1,
  "baselineCommit": "093732b3",
  "config": { "fourmemeWs": { "maxTrackedTokens": 1000, "factorParams": {} },
              "maintainClassifierTracks": true, "ignoreLaunchPriceBnb": false },
  "clock": { "nowMs": 1758900000000 },
  "shared": { "marketFeedEnabled": false,
              "freshWalletProfiles": null,
              "rosters": { "smartBot": null, "sniper": null, "copy": null, "gmgnProfiled": null,
                           "famousCopy": null, "notorious": null, "smartMoney": null,
                           "famousBehavior": null, "machine": null, "cheatCrew": null },
              "sybilClusters": null },
  "projection": { "sliceKeys": ["dipActive","dipPreHighMcap","…（31 键数组，顺序=§1.1）"],
                  "sliceKeyCount": 31,
                  "sliceKeySha256": "90bbeb6b5eab24a41cab49a43eddf0119caa22f1c1d7a51f4ed45b1898e39fbf",
                  "fullFactorsProjected": false },
  "sourceSha256": { "FourMemeFactorAggregator.js": "<sha>", "mm-shape-monitor.js": "<sha>" },
  "ops": [ "…" ],
  "expect": { "…": "…" }
}
```
- **`scope`/`requires`**：`independent`（Phase 1 可跑；`requires:[]` 或仅 `["T4a"]`）；`integration`（Phase 2 必过；`requires:["T4b","T4c","T4e","T4i"]` 等显式列出）；`both`（双阶段子用例）。**`fa-t4g-cls-001` 为 `both` 且 `requires:["T4a","T4c"]`**（Phase 1b；independent 子段只可提前跑，不构成 cls 验收；integration/峰耦合段在 T4c 落地后必过）。同一 fixture 可按 `expectId` 分段标注或在 §9.2 表内拆分为 `*-indep-*`/`*-int-*`。
- **`projection.sliceKeys` 必须是 31 键数组**（B8 #5；不是数字），`sliceKeyCount:31`，`sliceKeySha256` 固定。投影规则：对 31 键 `hasOwnProperty(k)` 才写入编码值；否则省略（full 路径 31 全在；slow/subset 仅有请求/依赖键）；`projectFactors` 按 `sliceKeys` 投影。
- **`shared.marketFeedEnabled`（B8 #3 schema）**：布尔，缺省 `false`。Harness 规则：
  - fixture 启动（`new FaFixtureRunner`）先 `FA.setMarketFeedEnabled(!!shared.marketFeedEnabled)`；每 fixture 结束/开始清理均 `FA.setMarketFeedEnabled(false)`（等价重 require 重置模块级 `_marketRegime`）；`newFa` 共享同一 module-level market 状态（跨实例共享 S1/S9）；`resetShared` 清 rosters/fresh **并** `setMarketFeedEnabled(false)`（T4b harness L279 已有 `old.setMarketFeedEnabled(false)`，T4g harness 保留并同步 `SharedFaState` reset 为 `market_feed_enabled=false; market_regime=None`）。ops 内可显式调用 `setMarketFeedEnabled` 切换（同一 fixture 内 off→on 会新建 regime；再 on 幂等不重建）。
- **`clock.nowMs` / `op.now` 编码**：支持 `$jsNumber`（含 `"NaN"`/`"Infinity"`/`"-Infinity"`/`"-0"`）与小数（TimeMs f64，§2.6）；`processTick/applyWalletTick` 的 `tick.timestamp` 同理；`computeMarketSnapshot` 缺省 now=固定 clock（等价 `now ?? Date.now()` 的 Date.now 固定值）；`op.now` 显式给出时按其值传（`0` 有效、`null` 走 `?? Date.now()` 固定钟、`NaN/±Inf` 可编码）。`clock.nowMs` 不可缺省到真实墙钟（fixture 固定）。

**Harness 必须改/新增的具体项（可执行）**：
1. **slice 配置（复用 T4b harness SLICE_CONFIG 结构）**：新增 `M1-T4g`：
   ```js
   'M1-T4g': {
     sliceKeys: T4G_KEYS,                       // 31 键数组；T4G_KEY_HASH 校验 90bbeb…
     projectionKeys: T4G_KEYS,                  // 独立阶段投影 31 键（可选 union 模式）
     factorKeysProjection: 'T4g(31)',
     getFactorKeysMode: 'subset',               // 独立：只断言/返回 T4G 31 键子集
     getFactorKeysSubset: T4G_KEYS,
     getFactorKeysEmptyCount: 231,              // 仅 integration 模式启用（T4A∪T4B∪T4C∪T4G）
     getFactorKeysEmptyUnion: [ ...T4A_KEYS, ...T4B_KEYS, ...T4C_KEYS, ...T4G_KEYS ].dedup().sort()
   }
   ```
   - **独立模式 `getFactorKeys`**：调用 `fa.getFactorKeys()`（严格探针，见 §2.2），JS oracle 记录 `fullKeyCount`/`fullKeysSha256`（应 490/`07d95b…`）并断言 `T4G_KEYS` 全部在 Set 中；返回 `$jsSet: sorted(T4G_KEYS)`（31 键）；Rust harness 同：调 `get_factor_keys(now)` 断言返回集合 ⊇ T4G_KEYS，编码 `$jsSet: sorted(T4G_KEYS)`；**不**要求独立阶段 Rust 恰 490/231。
   - **集成模式（Phase 2）**：`getFactorKeysMode:'full'` + `getFactorKeysEmptyUnion = T4A∪T4B∪T4C∪T4G`（231 键，排序 | 去重），断言 JS/Rust `get_factor_keys` 键集**恰等于** 231（前置 T4b/T4c/T4g 已落；T4d/T4e/T4f/T4h 键不在此 231 集合）；**T4i 终态 490 键**由其 `fa-t4i-keys-001` 锁定（T4g 不重复造 490 fixture，仅记录 JS 490/sha）。
   - **feed-on memo 副作用 fixture**（`fa-t4g-keys-feedon-001`）：固定 clock、`shared.marketFeedEnabled=true`、先 `getFactorKeys`（JS 490、写 `_marketRegime.snapMinute/snap`）→ 新 tick 同分钟 → `computeMarketSnapshot(now)` 返回**冻结空快照**（newborn=0/buy=0/tradeCount=0/activeWallets=0；§7.8/QA 报告）；验证 T4g 在完整构建路径保持 `_getMarketSnapshot` memo 写副作用；preFilter 出窗 23 键/skipped+1 仍由 `fa-t4g-keys-prefilter-001`（或复用 T4a 23 键用例）验证。
2. **`ALL_STATE_FIELDS` 扩展（JS harness T4G_EXTRA_STATE_FIELDS = 42 字段；Rust `encode.rs::EXTRA_STATE_FIELDS` 同）**：
   - **35 个 T4g 核心字段**：`_secVol`, `_postPeakBuyBnb`, `_postPeakBuyCnt`, `_postPeakSmallBuyBnb08`, `_postPeakSmallBuyCnt10`, `_dipHighDeque`, `_dipState`, `_dipLastTriggerTs`, `_shakeoutState`, `_mmShapeBrokenSinceMs`, `_mmShapeLastEvalMs`, `_mmShapeStrictBrokenSinceMs`, `_mmShapeStrictLastEvalMs`, `_organicShapeLastMs`, `_organicShapeLastEvalMs`, `_eprHasPeak`, `_eprPeakPrice`, `_eprPeakAt`, `_eprPeakSeq`, `_eprPeakKey`, `_eprPostPeakLow`, `_eprPostPeakLowAt`, `_eprRowSeq`, `_eprCumBuy`, `_eprCumSell`, `_eprRelDeque`, `_eprUpLegNetBnb`, `_eprPendingWallet`, `_eprPendingCount`, `_eprWalletNet`, `_eprWalletFirstBuyKey`, `_eprWaveMembers`, `_eprWaveBuyerCount`, `_eprWaveStillLongCount`, `_eprPendingHeap`；
   - **7 个 cls 轨迹字段（B3）**：`_clsTicks`, `_relHighestPriceUsd`, `_afterFirst9sPeakPriceBnb`, `_runningMinAfterFirst9sBnb`, `_beforeFirst9sPeakMinBnb`, `_afterFirst9sReliableCount`, `_lastBigTickAt`。
   - `DEFAULT_STATE_FIELDS` 保持不变（T4a base）；**`ALL_STATE_FIELDS` 必须并集继承**：JS harness `ALL_STATE_FIELDS = T4a harness H.ALL_STATE_FIELDS（T4a DEFAULT ∪ T4a extras） ∪ T4B_EXTRA_STATE_FIELDS（41 字段，`fa-t4b-fixture-harness.cjs` L70 已合并） ∪ T4G_EXTRA_STATE_FIELDS（42 字段）；Rust `is_allowed_state_field` = T4a base/extra + T4b 41 + T4g 42，不得仅用 `DEFAULT ∪ T4g 42` 覆盖丢失 T4b 41 字段**。T4g fixture 的 `getTokenState` **必须显式传 `fields` 数组**（列出要观察的 T4g/其它字段）；无 `fields` 时沿用 harness 现有行为（QA §7.3 记为返回 trackedTokens；对 HEAD `fa-t4a-fixture-harness.cjs` L464–480 / `fa-t4b-fixture-harness.cjs` L459–475 源码核对实为返回 `DEFAULT_STATE_FIELDS` 快照；无论哪种均不含 T4g 42 字段，**不得依赖无 fields 快照**）。`patchTokenState` 白名单为并集全部字段（T4a+T4b 41+T4g 42），解码为 JS 类型：`_dipHighDeque`/`_dipState`/`_shakeoutState`/`_eprRelDeque`/`_eprPeakKey`/`_eprPendingHeap`/`_clsTicks` = 普通对象/数组（含嵌套 key 对象）；`_eprPendingWallet`/`_eprWalletNet`/`_eprWalletFirstBuyKey` = `$jsMap`→`Map`（保插入序）；`_eprWaveMembers` = `$jsSet`→`Set`（插入序）；`_secVol` 见下。
3. **`_secVol` 编码定案**：JS 稀疏数组 → JSON **数组，洞→`null`**（保留数组长度=最后已写秒+1；元素为数值或 null）；Rust `Vec<Option<f64>>`（`None`↔`null`，`Some(x)`↔`encode_number`；赋值 `resize(sec+1,None)`）；decoder 收到 array 元素 null→None、数值/`$jsNumber`→Some；非数组报 schema 错。**不新增 `$jsSparseArray`，不改 `core-fixture-codec.cjs`/`validateEncoded`**；hole 与 null 在 T4g 所有逻辑等价（§2.3 已证）；**JS 内存侧稀疏数组 `.map` 会保留洞（非 dense null），记录脚本的 `expect` 落盘/比较前必须做一次 `JSON.parse(JSON.stringify(expect))` roundtrip（洞→null）再比较**，Rust 侧为 dense null `Vec<Option>`，逐位对拍。`-0`/NaN/±Inf 经 `$jsNumber`（`encode_number`）保留。
4. **ops（复用已有 + 新增；`setMarketFeedEnabled` 已有，不列新增）**：
   - 已有（T4a/T4b harness）：`newFa`、`useInstance`、`resetShared`、`registerToken`、`processTick`、`applyWalletTick`、`buildFactorMap`、`buildTriggerFactorMap`、`getTokenState`、`getInstanceState`、`getStats`、`getPreFilterSkipped`、`getFactorKeys`、`patchTokenState`、`setPreFilter`、`setLaunchPriceBnb`、`noteGraduation`、`pruneStaleTokens`、`setSubstantialTickBnb`、`setBurstCrewRingEnabled`、**`setMarketFeedEnabled {on}`（T4a harness L334–336 已实现：`rec.ctor.setMarketFeedEnabled(op.on); return undefined`）**、`setFreshWalletProfiles`、名单 `set*ForTest`。
   - 新增 op（全部映射真实 JS 公开方法/静态导出/module 函数）：
     * `computeMarketSnapshot {now?, expectId}` → `fa.computeMarketSnapshot(op.now !== undefined ? op.now : <固定 clock>)`（返回 null 或快照对象；`now:0` 有效；`null` 走 `?? Date.now()` 固定钟）；
     * `getMarketRegistrySize {expectId}` → `rec.ctor.getMarketRegistrySize()`（若指定 instance 用其 ctor；静态语义同）；
     * `callPostPeakLiqPctOf {secVol, expectId}` → `FA.postPeakLiqPctOf(op.secVol)`（输入可 null/数组含 null/`$jsUndefined`；输出 number|null）；
     * `callIsOrganicShapeMatched {factors, expectId}` → `FA.isOrganicShapeMatched(op.factors)`；`callIsMmShapeAlive {mode:"loose"|"strict", factors, expectId}` → **直接 require `src/market-analysis/mm-shape-monitor.js`** 调 `isMmShapeAliveLoose/Strict`（FA 不导出；`resetShared` 重 require FA 不影响此 require）；
     * `callNoteMmShapeState {token, now, factors, strict?:bool, expectId?}` → 取 `fa._states.get(op.token)`（无 state 报 harness 错）调 `_noteMmShapeState/_noteMmShapeStrictState`；**返回 undefined → 编码 `$jsUndefined`**；`callMmShapeBrokenSecAt {token, now, strict?:bool, expectId}` → 返回 number；
     * `callNoteOrganicShapeState {token, now, factors, expectId}` → `_noteOrganicShapeState`（返回 number|null 并改 state）；`callEprTickKey {tick, expectId}` → `fa._eprTickKey(op.tick)`；`callEprKeyCmp {a,b,expectId}` → `fa._eprKeyCmp(op.a,op.b)`；
     * `callUpdateDipState {token, ts, priceBnb, expectId?}`（返回 undefined）；`callEarlyPullbackHoldFactors {token, now, expectId}`（返回 5 键对象）；
     * `callPruneClsTicks {token, now, expectId?}` → 调 `_pruneClsTicks(state, op.now)`（返回 undefined），用于 `_clsTicks`/1500 裁剪/peak cutoff 单测；`callMarketOnTick {token, ts, isBuy, bnbAmount, priceBnb, priceReliable, wallet?, expectId}`（用于负 mk TypeError/mk=0 quirk；负 mk 期望 `$jsThrow` 标 `jsOnly`）。
   - `events`：同 T4a/T4b（`emitFactors:false`→空；defer 两段各一条；记录 factors 投影 + tick 全字段）；`fa-t4g-defer-order-001` 三臂分别录。
5. **Rust `encode.rs` 改动（42 字段 snapshot + patch 臂全列）**：
   - `DEFAULT_STATE_FIELDS` 已有 `_relHighestPriceBnb`（encode_number）与 `_relHighestAt`（当前 `Value::Number(i64)`/patch `decode_i64`）→ 按 §2.6 把 `_relHighestAt` 放宽为 TimeMs f64（`encode_number`/`decode_f64`）；其余时间字段同 §2.6。
   - `EXTRA_STATE_FIELDS` 追加 42 字段（35 core + 7 cls）；`encode_state_field` 与 `patch_state_field` 各新增 42 个 match arm。**精确字段/编码/解码表**：

| # | 字段 | Rust 存储类型 | snapshot 编码（`encode_state_field`） | patch 解码（`patch_state_field`） |
|---:|---|---|---|---|
| 1 | `_secVol` | `Vec<Option<f64>>` | JSON 数组：`None→Null`，`Some(x)→encode_number(x)`（长度保真；洞→null 定案） | 数组逐项：null→None，数值/`$jsNumber`→Some（`decode_f64`）；非数组报错 |
| 2 | `_postPeakBuyBnb` | `f64` | `encode_number` | `decode_f64` |
| 3 | `_postPeakBuyCnt` | `f64`（或 i64 输出 number；建议 f64 与 JS number 一致） | `encode_number` | `decode_f64`（或 decode_i64→f64） |
| 4 | `_postPeakSmallBuyBnb08` | `f64` | `encode_number` | `decode_f64` |
| 5 | `_postPeakSmallBuyCnt10` | `f64` | `encode_number` | `decode_f64` |
| 6 | `_dipHighDeque` | `Vec<DipHighPoint{ts:f64,price:f64}>` | `[{ts:encode_number, price:encode_number}]` | 数组→`ts=decode_f64, price=decode_f64`（保序） |
| 7 | `_dipState` | `Option<DipState>` | `null` 或 `{trigTs,preHighPrice,dropPct,troughPrice,reboundPct}`（全 encode_number） | null→None；对象→字段 f64（缺字段报错；顺序无关） |
| 8 | `_dipLastTriggerTs` | `Option<f64>` | null / encode_number | `decode_opt_f64` |
| 9 | `_shakeoutState` | `Option<ShakeoutState>` | `null` 或 `{trigTs,preHighPrice,reclaimedAt:null|num,holdUntil:null|num,lastPrice}` | null→None；对象→f64/null 字段 |
| 10 | `_mmShapeBrokenSinceMs` | `Option<f64>` | null / encode_number | `decode_opt_f64` |
| 11 | `_mmShapeLastEvalMs` | `Option<f64>` | 同上 | 同上 |
| 12 | `_mmShapeStrictBrokenSinceMs` | `Option<f64>` | 同上 | 同上 |
| 13 | `_mmShapeStrictLastEvalMs` | `Option<f64>` | 同上 | 同上 |
| 14 | `_organicShapeLastMs` | `Option<f64>` | 同上 | 同上 |
| 15 | `_organicShapeLastEvalMs` | `Option<f64>` | 同上 | 同上 |
| 16 | `_eprHasPeak` | `bool` | `Value::Bool` | `decode_bool` |
| 17 | `_eprPeakPrice` | `f64` | `encode_number` | `decode_f64` |
| 18 | `_eprPeakAt` | `f64`（TimeMs） | `encode_number` | `decode_f64` |
| 19 | `_eprPeakSeq` | `i64` | `Value::Number(i64)` | `decode_i64` |
| 20 | `_eprPeakKey` | `Option<EprChainKey>` | null 或 `{bn:null|num,li:null|num,ts:num,seq:num}` | null→None；对象→`EprChainKey`（bn/li Option<f64>, ts f64, seq i64） |
| 21 | `_eprPostPeakLow` | `f64` | `encode_number` | `decode_f64` |
| 22 | `_eprPostPeakLowAt` | `f64`（TimeMs） | `encode_number` | `decode_f64` |
| 23 | `_eprRowSeq` | `i64` | `Value::Number(i64)` | `decode_i64` |
| 24 | `_eprCumBuy` | `f64` | `encode_number` | `decode_f64` |
| 25 | `_eprCumSell` | `f64` | `encode_number` | `decode_f64` |
| 26 | `_eprRelDeque` | `Vec<EprDequePoint{ts,price,seq,cumBuyBefore,cumSellBefore,key}>` | 数组 `{ts,price,seq,cumBuyBefore,cumSellBefore,key}`（key 同上链 key 对象；数值 encode_number） | 数组逐项解码（保序；key→EprChainKey；seq→i64；其余 decode_f64） |
| 27 | `_eprUpLegNetBnb` | `Option<f64>`（可 `-0`） | null / `encode_number`（保留 `-0`→`$jsNumber:"-0"`） | `decode_opt_f64`（`$jsNumber:"-0"`→-0） |
| 28 | `_eprPendingWallet` | `IndexMap<String,i64>` | `$jsMap: [[key, seq(number)],...]`（插入序） | `$jsMap`→`IndexMap`（value decode_i64；保序） |
| 29 | `_eprPendingCount` | `i64` | `Value::Number(i64)` | `decode_i64` |
| 30 | `_eprWalletNet` | `IndexMap<String,f64>` | `$jsMap: [[lowerWallet, encode_number],...]` | `$jsMap`→`IndexMap<String,f64>`（decode_f64；保序） |
| 31 | `_eprWalletFirstBuyKey` | `IndexMap<String,EprChainKey>` | `$jsMap: [[lowerWallet, chainKeyObj],...]` | `$jsMap`→`IndexMap`（value 链 key 对象；保序） |
| 32 | `_eprWaveMembers` | `IndexSet<String>` | `$jsSet: [lowerWallet,...]`（插入序，不排序） | `$jsSet`→`IndexSet`（保序） |
| 33 | `_eprWaveBuyerCount` | `i64` | `Value::Number(i64)` | `decode_i64` |
| 34 | `_eprWaveStillLongCount` | `i64` | `Value::Number(i64)` | `decode_i64` |
| 35 | `_eprPendingHeap` | `Vec<EprHeapEntry{w:String,key:EprChainKey}>` | 数组 `[{w,key:{bn,li,ts,seq}}]`（**物理数组序保真**） | 数组逐项解码（保序；key→EprChainKey） |
| 36 | `_clsTicks` | `Vec<ClsTick>` | 数组 `{ts,isBuy,bnbAmount,priceBnb,priceUsd:null|num,blockNumber:null|int,priceReliable}` | 数组逐项；`priceUsd` null→None；`blockNumber` null→None；bool 字段 decode_bool；保序 |
| 37 | `_relHighestPriceUsd` | `f64` | `encode_number` | `decode_f64` |
| 38 | `_afterFirst9sPeakPriceBnb` | `f64` | `encode_number` | `decode_f64` |
| 39 | `_runningMinAfterFirst9sBnb` | `f64`（初值 `f64::INFINITY`） | `encode_number`（Infinity→`$jsNumber:"Infinity"`） | `decode_f64`（接受 `$jsNumber:"Infinity"`） |
| 40 | `_beforeFirst9sPeakMinBnb` | `f64`（初值 `f64::INFINITY`） | 同上 | 同上 |
| 41 | `_afterFirst9sReliableCount` | `i64` | `Value::Number(i64)` | `decode_i64` |
| 42 | `_lastBigTickAt` | `Option<f64>`（TimeMs） | null / `encode_number` | `decode_opt_f64` |

   - 实现要求：新增 helper `encode_epr_chain_key` / `decode_epr_chain_key` / `encode_epr_deque` / `decode_epr_deque` / `encode_epr_heap` / `decode_epr_heap` / `encode_dip_state` / `decode_dip_state` / `decode_shakeout_state` / `encode_cls_ticks` / `decode_cls_ticks`；所有数值用 `encode_number`/`decode_f64`（支持 `$jsNumber` 的 NaN/±Inf/-0），不得把 `-0` 归一为 `+0`；数组/Map/Set 保序；`state.rs` 强类型替换后**重跑 T4a 27 + T4b 既有 fixtures 回归**（整数时间值等价，既有字节输出不变）。
   - `shared.marketFeedEnabled` / `resetShared`：Rust harness 每个 fixture 构造新 `SharedFaState`（默认 `market_feed_enabled=false, market_regime=None`），并按 `shared.marketFeedEnabled` 调 `set_market_feed_enabled`；`resetShared` 重建 `SharedFaState` 并保持 `market_feed_enabled=false`（不依赖进程残留）。
6. **禁止 patch 组合（B4/B8 补）**：`_eprSyncWaveMembers` 的 JS 惰性判定是对象引用相等 `cur !== top.key`；Rust 结构相等仅在正常 ops 流等价（seq 唯一）。fixture **不得**用 `patchTokenState` 同时种 `_eprWalletFirstBuyKey[w]` 与 `_eprPendingHeap` 中结构相同的 key（该组合 JS 跳过、Rust 晋升）——标 `jsOnly`/不录制；state 快照的 `_eprPendingHeap` 物理顺序按 JS 算法（相同 push/pop 交换）对拍。
7. **T4g fixture 录制注意**：期望全部由真实 JS 运行产生（`record-fa-t4g-fixtures.cjs`，固定 `Date.now` 为 `clock.nowMs`、模块级市场状态每例 off/on 复位）；禁手写数值；`$jsNumber`/`$jsUndefined`/`$jsMap`/`$jsSet`/`$jsThrow` 按 T4a §9.1；`getTokenState` 显式 `fields`；**`expect` 落盘/比较前统一 JSON roundtrip（确保 `_secVol` 洞→null）**；`fa-t4g-keys-feedon-001` 记录 `jsOracle`；`fa-large-t4g-001` 在 182 录制并写 `fixture-index.json`。

### 9.2 必含 fixture 清单（含 B1 `scope`/`requires` 分层）

> `scope`: `independent`=Phase 1 可验收（只依赖 T4a+T4b 已落 + §2.6 放宽；`requires:[]` 或 `["T4a"]`）；`both`=同一 fixture 含独立子段与集成子段（按 expectId 分段；`requires` 列集成前置）；`integration`=Phase 2 必过（不得在 Phase 1 伪造期望）。**Phase 1b 特例**：`fa-t4g-cls-001` 为 `scope:"both"`、`requires:["T4a","T4c"]`，integration/峰耦合段在 **T4c 落地后必过**（Phase 1b），其 independent 子段仅可提前跑且**不构成 cls 验收**。`requires` 未满足时该 fixture 的集成段跳过不录/不判（记录 `pendingIntegration`），Phase 1b/Phase 2 全量运行。

| fixture id | scope / requires | 场景 | 关键断言 / 覆盖键 |
|---|---|---|---|
| `fa-t4g-default-001` | independent / [] | 仅 registerToken（createdAtMs=T0,totalSupply=1e9），feed off，无 tick，`buildFactorMap(T0+60000)`；`getTokenState`（显式 fields 含 T4g 42+既有字段）；`getFactorKeys` 可选记录 | 31 键全在场，**7 个 0 + 24 个 null 精确清单 §5/§7.1**；state 各初值（含 `_secVol=[]`、heap=[]、Map/Set 空、cls 初值 `Infinity` 编码 `$jsNumber`）；`maintainClassifierTracks` 默认 true |
| `fa-t4g-dip-001` | independent / ["T4a"] | reliable 价格序列：110→96（-12.73%）触发；`-12` 恰线；15s 窗口边界/严格 >15000 过期（恰 15000 存活）；60s 冷却严格 >（恰 60000 不触发、60001 触发）；trough 更新与 rebound（恒 ≥0）；shakeout 收复/回落/60s hold/5min window 边界；`totalSupply=0`（dipPreHighMcap null）；now=NaN 读点 quirk；`callUpdateDipState` 直调边界 | #1–#5 全；state `_dipHighDeque/_dipState/_dipLastTriggerTs/_shakeoutState`；`_test_mm_shakeout_reclaim` A1–A4 场景 + subset 对拍（subset 需 T4i，独立段仅 direct） |
| `fa-t4g-epr-001` | independent / ["T4a"] | 首峰/相等高/相等低/严格新峰/180s deque 边界（恰 180000 保留、180001 淘汰、并列最低取最晚）；`upLegNetBnb` round4 + **`-0` 用例**（§7.10）；`_eprPendingWallet` defer（乱序 apply、heap 晋升、惰性跳过、重复 tickKey 去重）；数据面四子场景（§7.5#7：A 基线 t0 0.1 + dust/outlier；B 首行 0.001；C 0.1+0.001；D 孤立 outlier/price0）与可靠值；walletNet 排除 outlier；A 半卖/全卖 stillLong；pendingCount>0 wave=null；`postPeakLowAgeSec` asOf 无新 tick；prune 复流；`callEprTickKey`/`callEprKeyCmp` 直调（含混合回退/null） | #11/#14/#15/#16/#17（EPR 5 键）+ state 全 20 EPR 字段；`_test_early_pullback_hold_refined_factors` A–G 场景；`callNote` 不需要 |
| `fa-t4g-postpeak-001` | **both** / 集成段 requires ["T4c"] | 独立段：`_secVol` 写入（买卖/尘/outlier/chainLate/负 sec/>600s/首 tick）；`postPeakLiqPctOf` 全表（§7.2）+ 稀疏洞；`postPeakLiqPct`（逐秒成交额峰口径）；`postPeakBuyBnb`/两份额（patch `_relHighestPriceBnb>0`、`_postPeakReset` 恒 false 的最小累计，含小单 0.08/0.1 恰线、600s 恰线、两种份额 null）；集成段：真实 T4c 首峰不计/新峰清零/峰 tick 不计/chainLate 排除/等价位照计/非可靠价与尘照计/同 tick reset 信号；defer 直推一致 | #9–#13（postPeak 4 键）+ 状态 `_secVol/_postPeak*`；`_test_mm_post_peak_dry_arm` D1–D3、`_test_mm_post_peak_small_buy_dominant_arm` B1–B7、`_test_mm_burst_then_dry_arm` B1–B4 场景 |
| `fa-t4g-market-001` | independent / ["T4a"] | feed off 全 null / feed on 无 tick / 1 token 基本流量+钱包 mask（买/卖/同钱包双属/大小写）；memo 同分钟冻结+下分钟解冻+分钟回退重算；11 槽环滑窗 + 窗内旧分钟累加 + 窗外旧分钟丢弃（含 lastTs 回拨）；newborn 60m/cohort 10m·40m/rocket 100/death 540s/flowBsRatio 1.0 边界（fresh 实例逐项）；TTL 65m 恰/+1；40m birth 注册门/41m/老票；**feed off 首 tick → 再 feed on 同 token 不入册（§4.6.1 序列）**；`createdAtMs` 经 patch=0；defer 价格段 vs wallet 段（含同分钟 emit memo 冻结 quirk）；`minCohort` 覆盖；跨实例共享同一 memo/registry；`callMarketOnTick` 负 ts TypeError（jsOnly）与 mk=0 quirk（写入但不计） | #18–#31；`computeMarketSnapshot` 全字段；`_test_market_regime` S0–S10 场景 + `_test_t429_momentum_types` E1 subset 对拍（subset 集成段） |
| `fa-t4g-cls-001` | **both** / integration 段 requires ["T4a","T4c"]（**Phase 1b，T4c 落地后必过；不得作 Phase 1 独立验收**） | **independent 子段（仅 patch `_relHighestPriceBnb/_relHighestAt`=0 或显式固定值，不测峰链更新）**：`maintainClassifierTracks:true` vs `false` 两实例/两 fixture；afterFirst9s（恰 9000 触发、peak/runningMin/beforeMin/Infinity 初值、非可靠 tick 跳过、firstTickAt null 跳过）；`_clsTicks` 全量 tick（含 chainLate/outlier/尘/price0/priceReliable 字段、priceUsd null/值）；`_lastBigTickAt` 0.05 恰线/无 max 回拨；`_pruneClsTicks` 60s/1500 截断/只从头剪；`callPruneClsTicks` 直调；false 跳过量与 state 初值；两开关下 31 键/全量因子表逐位相同。**Phase 1b / T4c 集成段**：真实 T4c 峰链下 `_relHighestPriceUsd`（首可靠峰/新峰/USD 缺失→0/非峰不回填）、`_pruneClsTicks` peakCutoff=`min(now-60s,_relHighestAt)`（峰前全留/无峰 60s）、`_relHighestPriceBnb/_relHighestAt` 仍由 T4c 更新且不受 `_maintainCls=false` 影响 | 7 cls state 字段 + T4g 31 键不变；`getTokenState` fields 含 7 cls；`_test_mm_shape_monitor`/`_test_organic` 等不因 false 改变因子键。**不得无 T4c 假定/模拟峰链**；无 T4c 反例见 §4.7（第 2 笔覆写 0.8、70s 裁掉峰前 tick） |
| `fa-t4g-mmshape-001` | **both** / 集成段 requires ["T4b","T4c","T4e","T4i"] | 独立段：`callIsMmShapeAlive` 宽松/严格三态与六键恰线；`callNoteMmShapeState`/Strict 直调（锁存/持续/恢复/缺证据清零/now 回退/同 now/非有限 now）；`callMmShapeBrokenSecAt` 边界（349/350/250/70050ms）；patch state 读键。集成段：真实 tick 全量 build 推进（`_test_mm_shape_monitor` E2–E5；造 6 键依赖达标帧）；`neededKeys` slow 只读；defer 同 ts 两段重评；**按 B7 不做直推≡defer 终态断言**（三臂分别录） | #6–#7；state `_mmShape*`；`_test_mm_shape_monitor` D1–D14/E/F、`_test_mm_strong_shape_lost` B/C 场景 |
| `fa-t4g-organic-001` | **both** / 集成段 requires ["T4b","T4c","T4e","T4i"] | 独立段：`callIsOrganicShapeMatched` 14 子句逐边界真/假/null（含 strict <25、curVs [80,300]、tradedBlkCount [5,70]）；`callNoteOrganicShapeState` latch 匹配/重置/backdate/非有限 now（`factors=null` 仍推进 lastEval）/舍入 1234/5655/1005ms；patch state 读键。集成段：真实 tick 全量 build（`_test_organic_shape_memory` B1）；subset neededKeys（6 键→13/18 键值含 12 依赖逐键 Object.is）；slow neededKeys 含/不含本键；cheap 预筛推进；defer/乱序/live 混时钟（**B7 三臂分别录，不断言终态等价**） | #8；state `_organicShape*`；`_test_organic_shape_memory` A–L 行为 |
| `fa-t4g-slow-groups-001` | integration / ["T4i"] | 慢路径（`_buildFactorMap` opts.neededKeys / `buildTriggerFactorMap` 非 fast 键回退）带活跃状态：dip 事件 + neededKeys 仅 `['dipActive']`（或 `['dipPreHighMcap']`）→ 5 键全实值；整组未请求（`['tokenAgeSec']`）→ 全默认；EPR 带峰 + `['upLegNetBnb']`（或 `['waveBuyerStillLongPct']`）→ 5 键全实值；未请求→全 null；market 任一请求→14 键全实值，未请求→全 null；postPeakLiqPct 未请求→null/请求→值；`secSinceOrganicShape` 未请求→缺席/请求→并入 12 依赖并发射；subset 逐键 only | B2 组级语义；31 键在场/缺席/值矩阵 |
| `fa-t4g-neededkeys-001` | integration / ["T4b","T4c","T4e","T4i"] | 完整 vs `buildTriggerFactorMap(neededKeys=null)`；slow 路径逐键（31 键在场/缺席/值；mmShape 只读不推进；organic 含/不含键；market/dip/EPR 组级；postPeak 无条件/单键）；subset 快路径 25 fast 键逐键 Object.is；6 非 fast 键回落 slow；fast list 外键返回形状；`_test_organic_shape_memory` H/I、`_test_early_pullback_hold_refined_factors` C1、`_test_mm_shape_monitor` E5 | 31 键三路径矩阵；`fa-t4i-*` 共享常量/谓词对拍 |
| `fa-t4g-keys-independent-001` | independent / [] | 空实例（feed off、preFilter null）`getFactorKeys(now)`；preFilter 出窗/含 0 对照（复用 `fa-t4g-keys-prefilter-001` 或同 fixture） | JS oracle 记录 fullKeyCount=490/sha `07d95b…`；harness 返回 `$jsSet` sorted T4G 31 键；Rust 断言 get_factor_keys 集合 ⊇ T4G 31 并编码 sorted 31；preFilter 出窗 23 键/skipped+1；**不做纯函数化** |
| `fa-t4g-keys-feedon-001` | independent / ["T4a"] | 固定 clock、`shared.marketFeedEnabled=true`：先 `getFactorKeys(now)`（JS 490）→ 新 tick 同分钟 → `computeMarketSnapshot(now)` | memo 冻结空快照（newborn=0,buy=0,tradeCount=0,activeWallets=0）证明探针写 `_marketRegime.snapMinute/snap`；Rust 同；preFilter 出窗 23/1 可另例 |
| `fa-t4g-keys-integration-001` | integration / ["T4b","T4c"] | 空实例/T4g 集合精确版 `getFactorKeys`（T4a∪T4b∪T4c∪T4g = 231 键 sorted `$jsSet`） | Rust 恰 231 键（T4i 前中间门禁）；T4i 终态 490 键由 `fa-t4i-keys-001` 锁；记录 JS 490/sha |
| `fa-t4g-state-encode-001` | independent / ["T4a"] | `getTokenState fields` 列 42 字段初值/种值 + `patchTokenState` 42 字段往返；`_secVol` 洞→null（含长度保持、>600 不写）；`_eprUpLegNetBnb=-0`（`$jsNumber:"-0"`）；Infinity 初值；`$jsMap`/`$jsSet` 保序；`_eprPendingHeap` 物理序；`-0` 区分 | encode.rs 42 arms + 状态字段白名单；对比 JS/Rust encoded state |
| `fa-t4g-defer-order-001` | integration / ["T4b","T4c","T4e","T4i"] | 随机 tick 流 direct / defer 正序 / defer 逆序三臂分别录；events 逐条投影；EPR pending 乱序；market memo quirk；mmShape/organic 同 ts 两段重评 | **三臂独立期望，不做被禁的终态等价断言**（§2.5 可断言/不可断言清单）；EPR wave 仅在全部 apply、pending=0 后与直推比较 |
| `fa-t4g-random-001..N` | integration / ["T4b","T4c","T4e","T4i"] | 确定性 PRNG 200–500 tick（seed 写 fixture）：随机 direct/defer+乱序、chainLate/outlier/尘/缺 block/li、随机 factorParams（`marketCohortWinMs/marketMatureMs/marketMinCohort/minPriceUpdateBnb/substantialTickBnb/cls*`）、随机 `setMarketFeedEnabled` 开关（fixture 内 off/on）、跨 dip -12/15s/60s、mmShape 各线、organic 各线、EPR 180s/峰/低、postPeak 600s、market 分钟/槽/TTL 边界、cls 裁剪/1500 | 每检查点 31 键投影；参考实现（dip/EPR/市场/cls 独立暴力实现）逐值；随机选值避开浮点十进制 tie；B7 不可断言组不做跨臂终态相等；非有限/小数经 `$jsNumber` |
| `fa-t4g-prune-001` | **both** / 集成段 requires ["T4b","T4c","T4e","T4i"] | prune 删 state 后复流：`_secVol`/EPR/dip/mmShape/organic/cls 从空态起（无跨 prune 残留）；market registry 复活不重计（write-once）+ FIFO 老票裁剪 | state 清空；`getMarketRegistrySize`；`_test_mm_shakeout_reclaim` A4、`_test_organic_shape_memory` A1、`_test_early_pullback_hold_refined_factors` E1 语义 |
| `fa-large-t4g-001`（可选，182） | integration / 全前置 | 历史窗口 1–2 token 全量 tick（直推+乱序 wallet），182 录制 | 31 键检查点；大文件不入 git，登记 `fixture-index.json`（`largeFixtures`: 182 路径+sha256） |

**成熟态定义（§9.2 末）**：31 键**真实值全在场**的载体 = `fa-t4g-epr-001` 后段 build（EPR 5 键真实值）+ `fa-t4g-market-001` 后段 build（14 市场键真实值）+ `fa-t4g-mmshape-001`/`fa-t4g-organic-001` 集成段（6 键真实值/状态）+ `fa-t4g-dip-001`（5 dip 键真实值）+ `fa-t4g-postpeak-001`（4 postPeak 键真实值）；Phase 1 独立段不要求 mmShape/organic 真实非 null。

### 9.3 现有 JS 测试锚（行为重放清单 / 基线红标注）

> 均在 `test/`，零 DB 零网络；本机 2026-12-24 逐文件实跑。源码锁（正则/字符串）改 Rust 结构/行为断言，不照搬字符串。

| 测试文件 | T4g 段 / 关键断言 | 实跑结果（pass/fail）与备注 |
|---|---|---|
| `_test_mm_shakeout_reclaim.cjs` | **A1–A4**：FA dip/shakeout 状态机（触发未收复 / 收复→回落 / 60s hold 与 5min window 过期 / subset 逐键对拍+FactorBuilder 透传）；B/C 注册表/候选类型/卖腿 | **11 通过 0 失败**；A1–A4 全行为重放；B/C 归 M3/注册表 |
| `_test_mm_shape_monitor.cjs` | **A–E**：mm-shape-monitor 纯函数宽松/严格真值表与边界、FA 状态机 D1–D14（锁存/恢复/缺证据/单调/同刻/同刻再评/同刻恢复/非法 now）、E1–E5 发射（getFactorKeys/完整推进/4s 读/neededKeys 只读）；**F** 案源帧（ZSHEEP 12:32:48 alive → 12:32:49 curVs=68.11 锁存 → 5s 线）；G 门层 famous 豁免（M3） | **97 通过 0 失败**；A–F 全行为重放；G 归 M3 |
| `_test_mm_strong_shape_lost.cjs` | **B 段** 严格状态机 `_noteMmShapeStrictState`/`_mmShapeBrokenStrictSecAt`；**C 段** 发射（完整尾部/neededKeys 只读/FactorBuilder 白名单）；D 卖腿条件（M3） | **71 通过 0 失败**；B/C 行为重放；D 归 M3 |
| `_test_organic_shape_memory.cjs` | **A–O**：A 空 state/clearBuyState 不重置；B/C/D/E 谓词/latch/边界/单调/非有限 now；F 两阶段同 ts；G 谓词 vs ConditionEvaluator 真值；H subset 12 依赖逐键 Object.is；I cheap/ctl/opts.neededKeys 慢路径；J defer/乱序/live 混时钟；K 源码锁（禁 Date.now/无对象展开）；L 白名单/收键；M/N/O 注册表/包/preFilter（M3） | **24 通过 0 失败**；A–L 行为重放（K 改结构断言）；M–O 归 M3 |
| `_test_early_pullback_hold_refined_factors.cjs` | **A–G**：A 真值表/边界（首峰、相等高/低、严格低/新峰、尘/非可靠、outlier/DB flag、chainLate、180s、asOf）；B 200 组随机 vs 暴力参考；C subset/cheap 六键 Object.is；D 直推 vs defer 乱序/pending null/outlier 排除；E prune 复流；F 源码锁禁 Date.now/null；G buyTickBnb（T4b 关联） | **16 通过 0 失败**；A–E/F 行为重放（F2 null fail-closed、F1 源码锁改结构）；G1/G2 归 T4b/联动 |
| `_test_mm_post_peak_dry_arm.cjs` | A1–A3 纯函数真值表（15/16 线）；B1–B3 门层（M3）；C 门行/镜像；**D1–D3 真 FA 端到端 postPeakLiqPct**（10%/20%/null） | **11 通过 0 失败**；A/D 行为重放（D 是真 FA 峰后流动性锚） |
| `_test_mm_post_peak_small_buy_dominant_arm.cjs` | A 真值表；**B1–B7 FA 三键**（B1 边界/非可靠/卖不计；B2 无峰后；B3 新峰清零；B4 chainLate 排除/等价位计；B5 600s 恰线；B6 defer/乱序一致；B7 探针/FactorBuilder/ConditionEvaluator）；C 门层；D 门行/镜像/源码锁 | **16 通过 0 失败**；B 全行为重放（B7 键集/透传部分）；C/D 归 M3 |
| `_test_mm_burst_then_dry_arm.cjs` | **B1–B8 FA `postPeakLiqPct` 口径**（LOOP 47 笔→3.45；拆块仍 3.45；反例 20.97/15.02；峰即此刻 null；defer/乱序 79 序 bit 一致；实时残余付；键集/透传）；A/C/D/E/F 臂/注册表/门层 | **28 通过 10 失败（基线陈旧红）**：B1–B8 **全部通过**；失败项 A6/C2/C3/C4/D4/D8/D9/D12/E1/F1 = 注册表/门臂版本锁（新臂 `mm_holder_stall`/T325 多钱包臂/链序变化；D9 案源帧回归被更早臂 `mm_double_giant_block` 抢先）。**T4g 重放仅取 B1–B8**，A/C–F 归 M3 不按现基线重放 |
| `_test_market_regime.cjs` | **S0–S10** 全节：S0 未 feed/开 feed/新建；S1 截面一致与分钟 memo/跨实例；S2 warmup null；S3 出生 write-once/复活/老票；S4 cohort/门槛；S5 断流死；S6 流向环/卖额<1；S7 FIFO 65m；S8 可靠价守卫；S9 跨实例交错；S10/S10D/S10E/S10F 钱包 mask/两阶段/直推等价/旧槽守卫 | **73 通过 0 失败**；全行为重放（S0–S10 均为 T4g 市场截面锚） |
| `_test_market_newborn_hot_arm.cjs` | A1/A2 纯函数与键存在；B2–B6 激活面/门层/链序/门行；B1/C1/C2 版本/注册表/源码锁 | **8 通过 3 失败（基线陈旧红）**：失败仅 B1（FP100/PT188/门码总数）、C1（FP 版本行/臂/代码数）、C2（注册表 PT188）；A1/A2/B2–B6/C3 通过。T4g 重放取 A2 键存在与 B3/B4 因子值上下文；B1/C1/C2 不属 T4g 实现 |
| `_test_t429_momentum_types.cjs` | **E1** FA 子集市场截面键补齐：`marketBnbPerWallet10m/marketAvgTradeBnb10m/marketActiveWallets10m/marketFlowBsRatio10m`（+tokenAgeSec/actTotalBnb）full vs subset 逐键 Object.is（2 BNB÷1 钱包=2）；A–D 类型/腿（M3）；F 短名 | **19 通过 0 失败**；E1 行为重放 |
| `_test_mm_late_type.cjs` | A1–A6 T4b/T4e 窗口键；B3/B4 使用 dip 键的策略条件真值表（非 FA 状态机）；C–E 注册表/包/短名 | **20 通过 0 失败**；对 T4g 仅引条件真值表，不驱动 FA 状态机（plan 列它作测试锚但实际锚在 `_test_mm_shakeout_reclaim` A） |
| `_test_mm_early_organic_absorption.cjs`（plan 未列，补充） | A 注册表/active:false/policy；B3 organic 条件关系；C1 新键收键/cheap；D/E/F/G MM 清单/包/UI/preFilter | **18 通过 0 失败**；仅键集/关系引用；非 FA 状态机主锚 |
| `_test_epr_absorption.cjs` / `_test_epr_absorption_arms.cjs` / `_test_epr_absorption_combo.cjs` | 注册表/FP 显式激活臂（fall/wallets/peak）/包/条件真值表（含 `upLegNetBnb>=6` 等 14 子句、`maxBlockBuyWallets`、`mcapFromPeakPct`）/UI | **28/25/19 通过 0 失败**；均为 M3/注册表/策略条件，**不含 FA 聚合行为**；T4g 重放只需保证键值公式（`upLegNetBnb` 等）由 epr fixture 覆盖；此三测试不纳入 FA 行为重放 |
| `_test_early_pullback_hold_refined.cjs` | E1 UI 短名/模板；其余注册表/策略包 | **13 通过 0 失败**；非 FA；仅引用 |
| `_test_fourmeme_fa_factors.cjs` | 键集白名单（含 `postPeakLiqPct`、dip 5、`mmShapeBrokenSec`、EPR 5、`secSinceOrganicShape`、市场键）；基线 diff（依赖 `git show 7cbbdee`） | **42 通过 0 失败**；Rust fixture 不得依赖历史 commit，固定 `093732b3` 输出；键白名单部分重放 |
| `_test_backtest_trigger_factor_subset.cjs` | B4 含 `marketNewbornCount1h`/`postPeakLiqPct` 等键逐键 Object.is；D mayTrigger | **18 通过 0 失败**；子集/cheap 归 T4i；T4g 确保 helper 可共享 |
| `_test_tiny_buy_crowd_arm.cjs`（plan 列，关联） | 主要 T4b；本片无 T4g 状态机断言 | **38 通过 0 失败**；不纳入 T4g 行为重放（`buyTickBnb` 归 T4b） |
| `_test_fa_wallet_denomination.cjs`（cls 关联，补充；**Phase 1b requires ["T4a","T4c"]**） | H1/H2（L386–396）：`_clsTicks`/`_relHighestPriceUsd`/afterFirst9s 字段与 `_maintainCls` 语义；**依赖真实 T4c 峰链更新 `_relHighestPriceBnb/_relHighestAt`**，T4c 未落不得作为 Phase 1 独立验收 | **62 通过 0 失败**；T4g cls 分支作为 state 锚参考（完整行为由 `fa-t4g-cls-001` Phase 1b 锁定） |
| `_test_recent_ticks_scan.cjs`（关联，非 cls 行为） | **`_recentTicks`/`_scanRecentTicks` 热路径锚**；全文无 `_clsTicks/_relHighestPriceUsd/_afterFirst9s` 断言（仅源码切片结束标记字符串命中 `_pruneClsTicks`） | **25 通过 0 失败**；不纳入 cls 行为锚；`_pruneClsTicks` 语义由 `fa-t4g-cls-001` 锁定 |
| `_test_token_classifier.cjs`（cls 关联，补充；**Phase 1b requires ["T4a","T4c"]**） | §4（L479–507）：离线 classifier 与 FA `_clsTicks` 动态保留（peak 后全留/pre-peak 60s 裁剪/1500 上限）及 `_relHighestPriceUsd` BNB 峰 USD 快照口径；**依赖真实 T4c 峰链更新**，T4c 未落不得作为 Phase 1 独立验收 | **128 通过 0 失败**；OPB 服务不迁；T4g 只保 state 轨迹字段一致（Phase 1b 行为锚） |

**基线陈旧红汇总**（务必在验收报告区分实现缺陷与基线漂移）：
1. `_test_mm_burst_then_dry_arm.cjs`：10 失败 = 注册表/门臂版本锁（A6/C2/C3/C4/D4/D8/D9/D12/E1/F1）；**B1–B8（T4g postPeakLiqPct FA 口径）全绿**；
2. `_test_market_newborn_hot_arm.cjs`：3 失败 = 注册表/FP 版本锁（B1/C1/C2）；A1/A2/B2–B6/C3 绿；
3. 其它 T4g 相关测试全绿（见上表）。若运行全量 `test/_test_*.cjs` 还会遇 plan 已有其它切片基线红（如 `_test_activity_window_factors` H1、`_test_fa_early_trades_factors` F5 等，见 QA T4b 报告），与 T4g 无关。

### 9.4 Rust 模块结构建议（`richer-fa`，扁平模块；与 T4a–T4i 兼容）

> 现有 `rust/crates/richer-fa/src/{lib,config,state,shared,types,util,encode,lifecycle,prefilter,flap_p0,process_tick,wallet,factor_map,activity,momentum,quiet_burst,gaps,block_window,t4b_factors}.rs`（工作树 T4b 并行实现）；`state.rs` 已预留 T4g 字段占位（§3.1），`shared.rs` 有 `MarketRegimePlaceholder`。T4g 不新建 `TokenState`、不复制常量/算法。

```
src/
  dip.rs               # DipHighPoint/DipState/ShakeoutState；update_dip_state(state, ts: TimeMs, price_bnb)
                       #   read：dip_factors(state, now: TimeMs) -> DipFactorVals（5 标量；组级）
  mm_shape.rs          # is_mm_shape_alive_loose/strict + 常量（宽松/严格线与 6 键）；
                       #   note_mm_shape_state(strict: bool, state, now: TimeMs, factors)；
                       #   mm_shape_broken_sec_at(strict: bool, state, now) → f64；6 键三态
  organic.rs           # is_organic_shape_matched + ORGANIC_SHAPE_DEPENDENCY_KEYS（唯一常量源，T4i 引用）+ note_organic_shape_state
  epr.rs               # EprChainKey/EprDequePoint/EprHeapEntry；chain_key/cmp/heap_push/pop/sync_wave_members/
                       #   tick_key/on_price_row/on_wallet_row/early_pullback_hold_factors（TimeMs）
  post_peak.rs         # post_peak_liq_pct_of(sec_vol: &[Option<f64>])；accumulate_sec_vol / accumulate_post_peak_buy；
                       #   post_peak_factors(state, need_post_peak_liq)（-0 保留）
  market.rs            # MarketRegime/MarketRec/MarketFlowSlot/Snapshot；register_birth/bucket/note_wallet/
                       #   on_tick/on_wallet_tick/get_market_snapshot(now: TimeMs, fp)/compute_market_snapshot
  cls_tracks.rs        # B3 分类器轨迹（OPB 专用非因子）：note_rel_highest_price_usd / note_after_first9s /
                       #   note_cls_tick（push+lastBigTickAt+prune）/ prune_cls_ticks；_maintain_cls 门控
                       #   R1：只读 T4c 峰链 _rel_highest_price_bnb/_rel_highest_at，不实现/模拟峰链更新；验收 requires T4a+T4c (Phase 1b)
  t4g_factors.rs       # 31 键发射编排 + needed/slow/subset 分支（组级 all-or-nothing / 逐键 subset）；与 factor_map 协作
  tests/t4g_units.rs         # §9.5 Phase 1 单元/helper/TimeMs/-0/cls/encode
  tests/t4g_fixtures_parity.rs  # 镜像 t4b_fixtures_parity.rs；读 rust/fixtures/fa/t4g/*.json、按 scope 分集合
```
- **既有文件修改点**：
  - `state.rs`：按 §3.1 强类型替换 T4g 35 字段 + 7 cls 字段（§9.1 表）；时间字段全部 `TimeMs=f64`（§2.6）；初值与 `_create_empty_state` 逐项一致（`Infinity` 初值保留 f64::INFINITY）；`_dip_state/_shakeout_state` 用强类型 struct（不再 `Option<Value>`）；EPR 表/堆/集合用 `IndexMap/IndexSet` + 强类型 struct；cls `_cls_ticks: Vec<ClsTick>`。
  - `shared.rs`：`MarketRegimePlaceholder` → 强类型 `MarketRegime { started_at: Option<TimeMs>, registry: IndexMap<String, MarketRec>, fifo: Vec<String>, ring_flow: Vec<MarketFlowSlot> /*len 11*/, snap_minute: Option<f64>, snap: Option<MarketSnapshot> }`；`MarketRec { birth: TimeMs, first_price: Option<f64>, last_price: Option<f64>, last_rel_pct: Option<f64>, peak_rel_pct: Option<f64>, last_ts: TimeMs }`；`MarketFlowSlot { k: f64, b: f64, s: f64, n: f64, w: IndexMap<String,u8> }`；`set_market_feed_enabled` 保持 `on && regime.is_none()` 才建、`off` 清 None；`reset_shared` 清 regime 且 `market_feed_enabled=false`。
  - `config.rs`：已有 `market_cohort_win_ms/market_mature_ms/market_min_cohort`、`cls_first_window_ms/cls_big_tick_bnb/cls_ticks_window_ms/cls_ticks_max_per_token`、`maintain_classifier_tracks` 直接使用；T4g 其它常量为模块常量，**不得做成 factorParams**。
  - `process_tick.rs`：按 §3.3(1)(5)(8)(9)(11-L2863)(11 L2971–2984 与 L3014 序)(12)(14 按 §4.7)(15) 插入 T4g 钩子；`_postPeakReset` 由 T4c 峰链返回同 tick bool 传给 L3090 块；`_maintain_cls` 门控分别包 cls 三组写点；emit 调完整 build（推进 mmShape/organic）。
  - `wallet.rs`：`apply_wallet_aggregation` 最顶部调 `epr_on_wallet_row`（`vars.epr_data_plane`）；`apply_wallet_tick` 中 `_marketOnWalletTick`（L4395）→ EPR pending 出队（L4397–4408）→ wallet agg → emit（L4420）；deferred 语义保留。
  - `factor_map.rs`：入口 `_needed_keys`（organic 依赖并集）与 `_need/_need_any`；字面量前算 `_mkt`/postPeak 标量/dip 5 标量/EPR 5 键；字面量发射；`T4h` 投影块（若已落）在 T4g 尾三键前；尾部 mmShape note/read（`!_needed_keys` 才推进）与 organic note/read（`_needOrganicShape`）；导出/接入 subset 分支（仅 `need(k)` 写键；organic 物化 12 依赖；mmShape/postPeak 不在 fast list）。T4h 要求 `build_factor_map_inner` 的 `shared: &mut SharedFaState`（T4h/T4g/T4i 共同前置；T4g 落码时同步所有调用点 mutable guard）。
  - `lib.rs`：`FactorAggregator` 公开 `set_market_feed_enabled/is_market_feed_enabled/get_market_registry_size/compute_market_snapshot`（T4a `lib.rs:150` 已有静态 setter；补其余；JS static 语义映射到 shared 方法）；导出 T4g 常量/谓词（`post_peak_liq_pct_of`、`is_organic_shape_matched`、`is_mm_shape_alive_loose/strict`、`ORGANIC_SHAPE_DEPENDENCY_KEYS`、`T4G_KEYS`+sha）。
  - `encode.rs`：按 §9.1 #5 追加 42 字段 `EXTRA_STATE_FIELDS` + `encode_state_field`/`patch_state_field` arms + helpers；时间字段放宽为 `encode_number`/`decode_f64`（§2.6）；`_secVol` 洞→null；`-0`/NaN/±Inf 经 `encode_number`；强类型替换后回跑 T4a/T4b 既有 parity。
  - `types.rs`：`T4G_KEYS` 31 键常量与 sha `90bbeb…`；`FactorValue` 无新变体。
  - `lifecycle.rs` / T4b 模块：按 §2.6 放宽 `now_ms: i64 → TimeMs`（含 `factor_map.rs::build_factor_map_inner`、`activity.rs`、`momentum.rs`、`quiet_burst.rs`、`gaps.rs`、`block_window.rs`、`t4b_factors.rs`、`state.rs` prune_*）；`should_skip_tick_build` 的 `age` 计算用 f64。
  - `types.rs::FaTick`：`timestamp: Option<TimeMs>`（按 T4e 若另加 `vt: Option<f64>` 各自归属，T4g 不依赖 vt）。
- **Cargo 依赖**：不新增（`richer-core` + serde/serde_json + 已有 indexmap）；禁止 DB/网络/异步/系统时钟 crate（`compute_market_snapshot` 必传 now；禁止 `SystemTime::now`）。
- **数值**：全部 f64；`round1/2/4` 用 `richer_core::jsnum::to_fixed` + `parse_float`（确认 `parse_float("-0.0000") == -0`，QA 风险 1）；`Math.round`（organic）用 `jsnum::round`；`market*`/cls raw f64。**禁止 `format!`/`f64::round()` 替代**。
- **集合**：`IndexMap/IndexSet` 承载 Map/Set 插入序；`_dipHighDeque/_eprRelDeque/_eprPendingHeap/_clsTicks` 为 Vec 保序（`_eprRelDeque` 可用 VecDeque 但 `getTokenState` 导出序列必须与 JS 数组序一致）；`_eprPendingHeap` 物理序按 JS push/pop 交换保持一致。
- **Fixture/测试接线**：新增 `scripts/rust-parity/fa-t4g-fixture-harness.cjs`、`record-fa-t4g-fixtures.cjs`、`rust/crates/richer-fa/tests/t4g_units.rs`、`t4g_fixtures_parity.rs`；更新 `docs/rust-migration/fixture-index.json`（§9.1）。

### 9.5 验收清单（T4g，按 §1.5 分层）

#### Phase 1 — T4g 独立验收（先过；T4a+T4b 已落骨架（当前 HEAD `e073de03` 及后续修补）+ §2.6 放宽；不含 cls 峰耦合）
1. `cargo test -p richer-fa` 全绿、零警告；零 DB/零网络；无 `SystemTime::now()`；数值输出无 `format!`/`f64::round()` 替代 `jsnum`；`parse_float("-0.0000")` 返回 `-0` 单测锁定。
2. **键数/哈希**：§1.1 31 键 sha 复核 `90bbeb6b5eab24a41cab49a43eddf0119caa22f1c1d7a51f4ed45b1898e39fbf`；空态完整 build 31 键全在场（7 个 0 + 24 个 null 精确集合 §7.1）；`fa-t4g-keys-independent-001`：JS oracle 490/sha `07d95b…`，Rust `get_factor_keys` ⊇ T4g 31（`$jsSet` sorted 31）；preFilter 出窗 23 键/skipped+1、feed-on memo 写副作用（`fa-t4g-keys-feedon-001`）通过；**不做纯函数化**（严格探针，§2.2）。
3. **Phase 1 fixture 对拍**：`fa-t4g-default-001`、`dip-001`、`epr-001`、`market-001`、`state-encode-001`、`keys-independent-001`、`keys-feedon-001`、`mmshape-001(independent)`、`organic-001(independent)`、`postpeak-001(independent)` 经 `compare.cjs` PASS（编码 §9.1；非浮点逐位、浮点 ≤1e-9、rounded 精确十进制、缺失≠null、`-0`/NaN/±Inf `$jsNumber`、events 逐条）；**`fa-t4g-cls-001` 仅其 independent 子段可提前跑，但不构成 cls 验收（Phase 1b item 12）**。
4. **Phase 1 JS 行为锚**：`_test_mm_shakeout_reclaim` A1–A4（dip/shakeout 直推/状态+subset 若 T4i 未落则 subset 延 Phase 2）；`_test_early_pullback_hold_refined_factors` A–F（EPR/source 锁改结构）；`_test_market_regime` S0–S10；`_test_mm_post_peak_dry_arm` D（postPeakLiqPct）；`_test_mm_post_peak_small_buy_dominant_arm` B 的独立段（patch `_relHighestPriceBnb` 累计）；`_test_fourmeme_fa_factors` 键白名单（不依赖 `git show` 历史文件；固定 `093732b3` 输出）；**不要求**依赖 T4b/T4c/T4e/T4i 的 B1/H/I/J/E2–E5/B3 新峰清零；**`_test_token_classifier` §4 与 `_test_fa_wallet_denomination` H1/H2 依赖 T4c 峰链更新，移 Phase 1b（不得在 Phase 1 验收）**；`_test_recent_ticks_scan` 仅为 `_recentTicks`/`_scanRecentTicks` 热路径锚，非 cls 行为。
5. **dip 专项**：15s 窗严格 >、事件 15s 严格 >（读点+写点）、60s 冷却严格 >、-12 恰线、shakeout 收复/回落/60s hold（含恰 holdUntil）/5min 严格 >、trough/rebound（正常恒 ≥0）、`totalSupply=0` null、now=NaN 读点保留事件 quirk、读点不修改 state、patch 负 rebound 原样 round2。
6. **mmShape 独立专项**：宽松/严格 6 键三态（缺失/NaN/Inf/字符串→null；各线恰线 alive；curVs 下沿）；`callNoteMmShapeState`/Strict 直调（锁存/持续不重置/恢复清零/缺证据清零/now 回退跳过/同 now 重评 last-wins/非有限 now 不动）；`callMmShapeBrokenSecAt` 349/350/250/70050ms；两状态机字段独立；patch state 读键；**完整 build 真实推进/defer 重评留 Phase 2**。
7. **organic 独立专项**：`callIsOrganicShapeMatched` 14 子句/12 键逐边界（含 `firstBlockBuySupplyPct<25` 严格）；null/缺/非有限→false；`callNoteOrganicShapeState` latch 只写最近匹配、永不清、单调水位（now<lastEval 不推进不倒退；now==允许；非有限 now 不改状态/返回 null；`factors=null` finite now 仍推进 lastEval）、`Math.round` 舍入 1.005/5.655；**完整 build/subset/cheap/defer 留 Phase 2**。
8. **EPR 专项**：chainKey/keyCmp/tickKey 逐字（含混合链坐标回退 ts/seq、null 比较、tx 空串回落、bn/li=0、非数值串）；cmp 方向 `≤0` 不晚于；heap 0-based push/pop 同算法 + 物理顺序；数据面/可靠价矩阵（price_outlier true/false/缺、非可靠、尘 0.001/0.0005、price0、chainLate）；deque 180s 严格边界/并列最低取最晚/并列峰保留最早/相等高不刷新/相等低不重置；upLegNet 区间与 round4（含负、**`-0`**）；pending defer 乱序 apply/heap 晋升/惰性跳过/重复 tickKey 去重；walletNet 仅数据面买/卖（token>0）；wave 分子分母/候选边界/晋升时 net>0/部分卖不降/清仓降/pendingCount>0 null/集合空 null/0 值；`postPeakLowAgeSec` asOf 无新 tick 走钟/负差值 clamp 0；prune 复流重置；**全 apply+pending=0 后 wave 终态可断言与直推一致**。
9. **postPeak 独立专项**：`_secVol` 写入条件/稀疏/长度/负 sec/>600/买卖/尘/outlier/chainLate/首 tick；`postPeakLiqPctOf` 全边界（§7.2）+ 稀疏洞 + 非数组 null；`postPeakLiqPct` 逐秒成交额峰口径；patch `_relHighestPriceBnb>0`/`_postPeakReset` 恒 false 下的 `postPeakBuy*` 累计条件（chainLate 排除/等价位计/非可靠与尘计/600s 恰线/小单 0.08/0.1 恰线/两份额 null 规则/Bnb 双守卫 vs Cnt 单守卫）；round4/round2；**首峰不计/新峰清零/reset 同 tick 排除留 Phase 2（T4c）**。
10. **市场专项**：`setMarketFeedEnabled` 三态（off/on 新建/on 幂等）；registry 注册门（birth>0、40m 恰/41m、负龄、prune 复活不重计、首 tick feed off 不补注册、**feed off→on 同 token 不入册**）；FIFO 65m 恰/65m+1 写时裁剪；分钟桶（同分钟累加、新分钟清零、旧分钟同槽 null、窗内旧分钟累加、窗外旧分钟忽略、**mk=0 写入但不计**、**负 mk TypeError（jsOnly/divergence）**）；钱包 mask（买1/卖2/双3/大小写/跨槽并集）；快照全字段（newborn 60m 恰、cohort 10m/40m 恰、rocket 100 恰且 peakRelPct 初 null quirk、death 540s 恰、flowBsRatio 1 恰、avg/bpw 分母 null、cohort<min null、minCohort 覆盖）；memo 同分钟冻结/下分钟解冻/分钟回退重算/跨实例同对象；defer 价格段 vs wallet 段 + 同分钟 emit memo 冻结 quirk；`lastTs` 无 max 回拨 quirk；`computeMarketSnapshot` 缺省 `now ?? Date.now()` 固定钟/`now:0`/`now:null` 语义；14 键映射+raw 无 round。
11. **状态/编码/TimeMs（含 R2 全量放宽回归）**：`fa-t4g-state-encode-001` 覆盖 42 字段 snapshot/patch 往返、`_secVol` 洞→null 长度保真（expect JSON roundtrip）、`-0`/Infinity/`$jsNumber`、`$jsMap/$jsSet` 保序、`_eprPendingHeap` 物理序；patch 禁止同时种 `_eprWalletFirstBuyKey/_eprPendingHeap` 等结构 key；TimeMs f64 的 NaN/±Inf/非整数/`-0` 全片单测 + helper fixture（dip/mmShape/organic/EPR/postPeak/市场）；**§2.6 全量放宽点逐项回归**：
    - `types.rs`: `FaTick.timestamp`(+`from_json`)、`EventTick.timestamp`+`to_json`、`TradedBlockPrice.ts`、`TokenInfo.created_at_ms`、`PositionSeed.buy_time`/`from_buy_time`/`from_encoded` → f64；
    - `process_tick.rs`: `EventTick{timestamp}` 构造、step 34.2 traded block 写点、`last_tick_at = Some(js_max2(prev, ts))`（不再 `js_max_i64`）；
    - `wallet.rs`: 全部 `tick.timestamp.unwrap_or(0)`/`as f64` 去截断、apply `EventTick{timestamp}` f64；
    - `lifecycle.rs`: 全部 `now_ms` 签名 + `truthy_or_zero_f64` + `TokenState::new`/`created_at_ms` f64；
    - `state.rs`: `prune_*_at`、T4a/T4b 时间字段/map values、`_traded_block_prices`、T4e 既有 `_block_first_ts_all/_launch_blk_first_ts` values；
    - T4b: `activity::write_activity_wallet_segment(ts)` + `tiny_buy_crowd_factors/crowd_wallets_30s/traded_blk_win`、`momentum::push_rel_price_trend(ts)`/`update_dip_state_hook(ts)`/`prune_rel_price_trend_at`、`block_window::update_block_chain(ts)`/`recent_max_block_rise_pct`、`quiet_burst::snapshot_quiet_exit(ts)`/`quiet_state_update(ts)`/`burst_state_update(ts)`/`quiet_burst_factors`、`gaps::update_tick_gaps(ts)`/`update_substantial_watermark(ts)`/`gap_idle_factors`（含 `last_substantial_tick_at` `js_max2`）、`t4b_factors` 所有 `now_ms`；
    - `encode.rs`: `createdAtMs`/时间字段/`_actBlockTs` values/`_walletFirstSeenTs`/`_walletFirstBuyTs`/`_tradedBlockPrices`(`traded_block_json`/`decode_traded_blocks`) 改 f64；
    - `scripts/rust-parity/fa-t4a-fixture-harness.cjs` + `fa-t4b-fixture-harness.cjs` 支持 `$jsNumber` 时间输入；
    - **grep 断言**：除 `block_number`/`log_index`/block 号/`seq`/计数/索引（及明确布尔哨兵）外，无剩余时间语义 i64；重跑 T4a 27 + T4b 既有 fixtures 全绿且既有字节输出不变；新增非整数/NaN/±Inf/-0 用例覆盖上述每个入口。

#### Phase 1b — cls 轨迹（**T4c 落地后必过**；`requires:["T4a","T4c"]`；不得跳过/伪造/无 T4c 模拟）
12. **cls 专项（B3 / R1；requires T4a+T4c）**：
    - `fa-t4g-cls-001`（`scope:"both"`、`requires:["T4a","T4c"]`；Phase 1b 命令 §9.1）全段经 `compare.cjs` PASS；integration/峰耦合段必须在**真实 T4c 峰链**下运行（T4c 写 `_relHighestPriceBnb/_relHighestAt` L3014–3016，位于 cls 写点 L2971–2984 之后）。
    - `maintainClassifierTracks:true/false` 跳过量逐项（`_relHighestPriceUsd`/afterFirst9s/`_clsTicks`/`_lastBigTickAt`/`_pruneClsTicks`）；
    - `_relHighestPriceUsd` 首峰/新峰/缺 USD→0/非峰不回填（条件用旧 `_relHighestPriceBnb`）；
    - afterFirst9s 恰 9000/peak/runningMin/beforeMin/初始 Infinity/非可靠跳过/`firstTickAt===null` 跳过；
    - `_clsTicks` 全量 tick 字段/priceUsd null/值；`_lastBigTickAt` 0.05 恰线且无 max 回拨；
    - `_pruneClsTicks` 60s/`min(now-60s, _relHighestAt)`/严格 `<`/1500 截尾/只从头剪；
    - 两开关下 T4g 31 键与全量因子表逐位相同、`_relHighestPriceBnb/_relHighestAt` 由 T4c 更新且不受 `_maintainCls=false` 影响；
    - JS 行为锚：`_test_token_classifier` §4（L479–507）、`_test_fa_wallet_denomination` H1/H2（L386–396）；`_test_recent_ticks_scan` 不作 cls 锚；
    - **R1 反例与禁令**：无 T4c 时 `_relHighestPriceBnb` 恒 0 → t0 `1e-8`(USD=1) → t0+1s `0.8e-8`(USD=0.8) 第 2 笔会被误判新峰并覆写 `_relHighestPriceUsd=0.8`；`_relHighestAt` 恒 0 → t0+70s `0.7e-8` 时 cutoff=`T0+10s` 裁掉峰前 `T0/T0+1s`（有 T4c 应全留）。故不得无 T4c 假定/模拟峰链，**不得作为 Phase 1 独立验收**；Phase 1 independent 子段只允许 `patchTokenState` 显式给定 `_relHighestPriceBnb/_relHighestAt` 固定值测非峰耦合状态，且不得主张峰链更新/非峰不回填/peakCutoff 已验。

#### Phase 2 — 集成门禁（T4b/T4c/T4e/T4i 落地后必过；不得跳过）
13. **前置断言**：T4b（`actTotalBnb/gmgnRouterBuySharePct` + `_relPriceTrend.push` 槽位）、T4c（`currentVsLaunchPct/tradedBlkCount/minMaxBlockSpan`、`_relHighestPriceBnb/_relHighestAt`、`_relPriceBnb`、`_postPeakReset` 信号）、T4e（mmShape 3 键 + organic 4 键）与 T4i（neededKeys/subset/cheap/fast list）对应 Rust 实现已落并在工作树内打印/断言版本（红线 15）；T4h 若已落，投影块须在 T4g 尾三键之前；Phase 1b cls（requires T4a+T4c）已在 T4c 落地后通过。
14. **完整构建推进**：`fa-t4g-mmshape-001(integration)` 真实 tick 全量 build 推进（`_test_mm_shape_monitor` E2–E5）、defer 同 ts 两段重评；`fa-t4g-organic-001(integration)` 真实 tick 全量 build（`_test_organic_shape_memory` B1/H/I/J、cheap 预筛）、defer/乱序/live 混时钟；`fa-t4g-postpeak-001(integration)` 首峰不计/新峰清零/峰 tick 不计/同 tick reset 信号（`_test_mm_post_peak_small_buy_dominant_arm` B1–B6）；成熟态定义（§9.2 末）31 键真实值全在场。
15. **慢路径/子集/cheap（T4i）**：`fa-t4g-slow-groups-001`（B2 组级 all-or-nothing：dip/EPR/market 任一请求全组实值、整组未请求默认/null；subset 逐键）；`fa-t4g-neededkeys-001`（31 键三路径矩阵；mmShape 只读；organic 含/不含键；25 fast/6 非 fast；`_test_organic_shape_memory` H/I、`_test_early_pullback_hold_refined_factors` C1、`_test_mm_shape_monitor` E5、`_test_t429_momentum_types` E1）；`getFactorKeys` 集成 231 键精确集合（`fa-t4g-keys-integration-001`；前置 T4b/T4c；T4i 终态 490 由其 `fa-t4i-keys-001` 锁定）。
16. **跨路径（B7）**：`fa-t4g-defer-order-001` 与 `fa-t4g-random-001..N` 按 direct / defer 正序 / defer 逆序**三臂独立录 JS 期望**；**不得断言** mmShape/organic/market 钱包三键跨臂终态等价（实测值 §7.11）；可断言集合按 §2.5（dip 5、`_secVol`/postPeakLiqPct、postPeakBuy 3〔同 T4c reset 序列〕、EPR 价格侧 4、EPR wave〔pending=0〕、market 非钱包键）；随机选值避开浮点 tie；`$jsNumber` 覆盖非有限/小数。
17. **Phase 2 JS 行为锚重放**：§9.3 全部 T4g 行为段（`_test_mm_shakeout_reclaim` A、`_test_mm_shape_monitor` A–F、`_test_mm_strong_shape_lost` B/C、`_test_organic_shape_memory` A–L、`_test_early_pullback_hold_refined_factors` A–F、`_test_mm_post_peak_dry_arm` A/D、`_test_mm_post_peak_small_buy_dominant_arm` B、`_test_mm_burst_then_dry_arm` B1–B8、`_test_market_regime` S0–S10、`_test_t429_momentum_types` E1、`_test_fourmeme_fa_factors` 键白名单/无 `git show` 依赖；`_test_fa_wallet_denomination`/`_test_token_classifier` cls 段已由 Phase 1b item 12 必过，Phase 2 回跑；`_test_recent_ticks_scan` 非 cls 锚）；基线红（`_test_mm_burst_then_dry_arm` 10 项、`_test_market_newborn_hot_arm` 3 项）只重放绿段，红项归 M3/注册表。
18. **完整性/记录**：回测/运行日志完整性三条全 0（`[ERROR]`/`落库失败`/`因子门异常`，T4g 单测层面无此类副作用）；`fa-t4g-*` 全部登记 `docs/rust-migration/fixture-index.json`（`smallFixtures` + `largeFixtures`；`fa-t4g-cls-001` 标 `scope:"both", requires:["T4a","T4c"]`）；新发现古怪/divergence 入 `divergence.json`；`ledger.json`/`test-matrix.json` 由 Lead/PM 按 crate 裁定 §6 同步（含 `_test_mm_early_organic_absorption`/`_test_mm_late_type`/`_test_epr_absorption*` 归属说明，Q14 已记）。

### 9.6 OPEN-QUESTIONS（真正未决点；已定项不在此要求签字）

> 下述默认为「严格逐位复刻 JS」，除非用户主动裁定改变业务语义；B1/B3/B5/B6/B7/B8 已定项不再标为待裁。

| # | 问题 | JS 事实（含实测） | 本 spec 落定/默认 | 真正未决点 |
|---|---|---|---|---|
| Q1 | 市场 `_marketRegime` 进程级单例生命周期 | 模块级变量，跨 FA 实例/跨实验共享；`set(false)` 清；`set(true)` 已开时不重置；测试靠 off/on 隔离 | **已定**：Rust 保留 `SharedFaState` 单例 + 显式 reset（`set_market_feed_enabled` + `reset_shared` 清 regime）；`newFa` 共享；fixture 每例 off/on；复现跨实例共享（`_test_market_regime` S1/S9） | 无（仅用户若要改 per-instance 才需另裁，M1 按现状） |
| Q2 | `mm-shape-monitor` 归属与迁移面 | FA 只 require `isMmShapeAliveLoose/Strict`；文件另含 `MM_SHAPE_BROKEN_MIN_SEC/MM_SHAPE_EXEMPT_BUY_TYPES/isMmShapeExemptBuyType/isMmDownsideExitLeg`（依赖 `market-maker-types`），由卖侧/门层消费 | **已定**：T4g 在 `richer-fa` 内迁两谓词+常量（零依赖）；其余函数与清单归 M3/`richer-analysis`；FA 接口不变；若未来提纯到 `richer-core` 属等价重构 | 无（M3 侧 `isMmDownsideExitLeg` 解析归 M3 spec） |
| Q3 | `getFactorKeys()` 探针是否纯函数化 | JS 用 `_createEmptyState` + `_buildFactorMap(probe, Date.now())`，执行 mmShape/organic note，且 feed on 时写 `_marketRegime.snapMinute/snap` | **已定（B6）**：严格复刻探针路径（T4a Q2/T4i Q7），`get_factor_keys(&mut self, now_ms: TimeMs)` 走探针 state + 完整构建 + preFilter + 23 渐进键；T4g 保持 memo 写副作用；**不做纯函数化**；490 由 T4i 锁；231 中间态按 §1.5 | 无（若未来改纯键表须登记 divergence 并改 T4a/T4i 两侧） |
| Q4 | `_secVol`/postPeak 跨 prune 与重启重置 | state 删除即 `_secVol=[]`、`firstTickAt` 重置；无实例级保留；EPR prune E1 已锁 | 严格复刻（state 内；prune/复流/重启从零起；买点因子短窗语义接受） | 用户若要跨 prune 保留属语义变更 |
| Q5 | 市场分钟桶 memo 冻结含 defer wallet 滞后 | 实测：defer 价格段 emit 首次调用 `_getMarketSnapshot` 冻结该分钟；同分钟 `applyWalletTick` emit 与 build 的 `marketActiveWallets/Buyers/Sellers` 仍 0，下一分钟才可见（§7.7） | 严格复刻冻结（不实时失效 memo）；fixture 单列 quirk（`fa-t4g-market-001`/`fa-t4g-defer-order-001`） | 用户若要改 memo 失效/钱包补计时机属业务语义变更 |
| Q6 | `_marketOnTick` 的 `rec.lastTs = ts` 无 Math.max 回拨 | 源代码无条件覆盖；旧块/旧分钟 tick 仍改 `lastTs`；`deathRate30m` 依赖 | 严格复刻；fixture 记录边界 | 用户若要改 max 属语义变更 |
| Q7 | EPR `_eprKeyCmp` 混合链坐标回退 ts/seq | `ac && bc` 才用 bn/li；否则 ts/seq；实测 K2(bn9,ts200) vs K3(null,ts150) → 50 | 严格复刻比较函数（含 null 规则与方向 ≤0 不晚于） | 无（改「有链坐标优先」需用户裁定） |
| Q8 | EPR `_eprTickKey` 重复 key 去重与 pending 计数 | 同 key 重复数据面行只登记一次；两次 applyWalletTick 仅第一次命中 | 严格复刻（fixture 单列重复 key 用例） | 用户若要改队列语义需另裁 |
| Q9 | `postPeakLiqPct`「峰」=逐秒成交额最大秒 vs `postPeakBuy*`「峰」=可靠价全时峰 | 两口径独立；实测 §7.6 `postPeakLiqPct=40` 含新峰秒 sec6=0.3 | 严格复刻双口径（不合并） | 无 |
| Q10 | `dip` 读点对 now 非有限/早于 trig 的容忍 | `finite(now) && now-trig>15000` 才过期 → 非有限 now 视为活跃；`now<trig` 也活跃；读点不改 state | 严格复刻；§2.6 f64 TimeMs 可测非有限 now | 无（改 fail-closed 属语义变更） |
| Q11 | `mmShape`/`organic` 状态推进属 build 副作用 | `_buildFactorMap` 完整路径改 state；`buildFactorMap` 公共 API 注释称「不推进」但实际推进；慢路径不推进 mmShape；subset 仅推进 organic | **已定**：区分「可推进（完整/emit/探针）」与「只读（neededKeys 慢路径 mmShape；subset 其它）」；Rust `build_factor_map(mode)` 显式参数（默认完整推进；T4i 调度传 neededKeys 时 mmShape 只读、organic 按 `_needOrganicShape`） | 无（实现结构参数化，不改语义） |
| Q12 | `secVol` 稀疏编码 & `_eprPendingHeap` 物理序 | JS 稀疏洞 vs null 在因子逻辑等价；heap 物理序由 push/pop 决定 | **已定（B8）**：`_secVol` 编码洞→null（`Vec<Option<f64>>`；不新增 `$jsSparseArray`）；heap 按 JS 同算法（相同 push/pop 交换）保物理序；fixture 禁止 patch 同时种结构相同 firstBuyKey/heap key（Rust 结构相等 vs JS 引用相等，标 `jsOnly`） | 无（若 fixture 需要结构相同 patch 键则记 divergence） |
| Q13 | `market` factor 键与策略红线 | 源码注释：任何交易策略 condition 不得引用 market*（audit 报错）；FP 臂/门层可读因子表 | 逐键照常输出/对拍；Rust FA 不额外拦截（由 M3 `audit-strategy-factor-keys` 负责） | M3 审计迁移属 M3 范围 |
| Q14 | `_test_mm_late_type` / `_test_epr_absorption*` 测试归属 | 实跑：三/四族主要为策略/注册表/臂条件；FA 状态机主锚在 `_test_mm_shakeout_reclaim` A / `_test_early_pullback_hold_refined_factors` A–G；`_test_mm_early_organic_absorption` plan 未列 | **已定**：T4g 验收以 §9.3 行为锚表为准；不把这些 M3/注册表测试作为 T4g 实现重放（仅键值公式 fixture 覆盖）；已建议 `test-matrix.json`/plan §6 补注 `_test_mm_early_organic_absorption` 并标注 `_test_mm_late_type`/`_test_epr_absorption*` 归属 | 无（文档同步由 Lead/PM 执行） |

---

## 10. 关联文件（绝对路径）

- 上游计划：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`
- 切片 spec：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`、`M1-T4b-spec.md`、`M1-T4c-spec.md`、`M1-T4d-spec.md`、`M1-T4e-spec.md`、`M1-T4f-spec.md`、`M1-T4h-spec.md`、`M1-T4i-spec.md`
- QA 预审：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-T4g.md`、`qa-m1-spec-review-T4b.md`
- 依赖裁定：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md`
- 目标 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`
- 依赖 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/mm-shape-monitor.js`（两谓词；其余函数 M3）、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/market-maker-types.js`（仅 monitor 其余函数使用）
- 现有 Rust：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-fa/src/{lib,config,state,shared,types,util,encode,lifecycle,prefilter,flap_p0,process_tick,wallet,factor_map,activity,momentum,quiet_burst,gaps,block_window,t4b_factors}.rs`；`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-core/src/{jsnum.rs,fa_pure_monitors.rs}`；测试 `rust/crates/richer-fa/tests/{t4a_units,t4a_fixtures_parity,t4b_units,t4b_fixtures_parity}.rs`
- Fixture/harness：`/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/{fa-t4a-fixture-harness,fa-t4b-fixture-harness,record-fa-t4a-fixtures,record-fa-t4b-fixtures,core-fixture-codec,compare}.cjs`；待建 `fa-t4g-fixture-harness.cjs`、`record-fa-t4g-fixtures.cjs`、`rust/fixtures/fa/t4g/`、`rust/crates/richer-fa/tests/t4g_fixtures_parity.rs`、`rust/crates/richer-fa/tests/t4g_units.rs`
- 索引：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/fixture-index.json`、`divergence.json`、`ledger.json`、`test-matrix.json`（本 spec 不改 JSON）
- 测试锚（T4g）：`/Users/nobody1/Desktop/Codes/richer-js/test/_test_mm_shakeout_reclaim.cjs`、`_test_mm_shape_monitor.cjs`、`_test_mm_strong_shape_lost.cjs`、`_test_organic_shape_memory.cjs`、`_test_mm_early_organic_absorption.cjs`、`_test_early_pullback_hold_refined_factors.cjs`、`_test_early_pullback_hold_refined.cjs`、`_test_mm_post_peak_dry_arm.cjs`、`_test_mm_post_peak_small_buy_dominant_arm.cjs`、`_test_mm_burst_then_dry_arm.cjs`（B1–B8 绿；10 项基线红）、`_test_market_regime.cjs`、`_test_market_newborn_hot_arm.cjs`（A1/A2/B2–B6 绿；3 项基线红）、`_test_t429_momentum_types.cjs`、`_test_mm_late_type.cjs`、`_test_epr_absorption.cjs`、`_test_epr_absorption_arms.cjs`、`_test_epr_absorption_combo.cjs`、`_test_fourmeme_fa_factors.cjs`、`_test_backtest_trigger_factor_subset.cjs`、`_test_tiny_buy_crowd_arm.cjs`、`_test_fa_wallet_denomination.cjs`（cls H1/H2，requires T4a+T4c/Phase 1b）、`_test_recent_ticks_scan.cjs`（`_recentTicks` 热路径，非 cls）、`_test_token_classifier.cjs`（cls §4，requires T4a+T4c/Phase 1b）
- 台账同步清单：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md` §6（Lead/PM 执行，本 spec 不改 JSON）
