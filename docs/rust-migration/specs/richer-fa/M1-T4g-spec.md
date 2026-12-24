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
- 原则：**严格逐位复刻 JS 语义，不改任何策略含义**；包括 JS 古怪（`toFixed` 二进制 quirks、`_secVol` 稀疏数组、市场分钟桶 memo 冻结含 defer wallet 滞后、EPR pending key 去重、`_eprKeyCmp` 混合链坐标回退 ts/seq 等）一律默认复刻并在 §9.6 标 `OPEN-QUESTION` 交 Lead/用户；只有会改变业务语义的修正才需升级用户。

---

## 0. 文件/行号速查（本切片全部目标代码）

| 类别 | 方法 / 常量 / 行号 |
|---|---|
| dip 常量 | `DIP_WINDOW_MS=15000`、`DIP_EPISODE_MS=15000`、`DIP_COOLDOWN_MS=60000`、`DIP_TRIGGER_DROP_PCT=-12`（L259–262）；`SHAKEOUT_RECLAIM_WINDOW_MS=300000`、`SHAKEOUT_RECLAIM_HOLD_MS=60000`（L266–267）；`_DIP_FACTOR_KEYS`（L268） |
| 峰后常量 | `POST_PEAK_LIQ_MAX_SEC=600`（L737）；`POST_PEAK_SMALL_BUY_BNB_LINE=0.08`、`POST_PEAK_SMALL_BUY_CNT_LINE=0.1`（L745–746）；`postPeakLiqPctOf`（L748–760，静态导出 L12305） |
| 市场常量 | `MARKET_NEWBORN_WIN_MS=3600000`、`MARKET_REGISTRY_TTL_MS=3900000`、`MARKET_ROCKET_REL_PCT=100`、`MARKET_DEATH_IDLE_MS=540000`、`MARKET_FLOW_RING_LEN=11`、`MARKET_FLOW_MIN_SELL_BNB=1`、`MARKET_NEWBORN_MAX_AGE_MS=2400000`（L1151–1157）；`_MARKET_SNAPSHOT_FACTOR_KEYS`（L1168–1174）；模块单例 `_marketFeedEnabled`/`_marketRegime`（L981–982） |
| EPR 常量/谓词 | `EPR_DUST_BNB=0.001`、`EPR_WAVE_WINDOW_MS=180000`（L1303–1304）；`_EARLY_PULLBACK_HOLD_FACTOR_KEYS` / `_EARLY_PULLBACK_HOLD_EMPTY`（L1305–1312） |
| organic 常量/谓词 | `_ORGANIC_SHAPE_DEPENDENCY_KEYS`（L1339–1343）；`_finiteNum`（L1457–1459）；`_isOrganicShapeMatched`（L1460–1487）；静态导出 `isOrganicShapeMatched`/`ORGANIC_SHAPE_DEPENDENCY_KEYS`（L12316 起） |
| 状态初始化 | `_secVol` / `_postPeak*`（L5271–5276）；dip/mmShape/organic 字段（L5306–5318）；EPR 全字段（L5413–5432） |
| 市场截面方法 | 静态 `setMarketFeedEnabled`/`isMarketFeedEnabled`/`getMarketRegistrySize`（L1780–1796）；`_marketRegisterBirth`（L5735–5746）、`_marketBucket`（L5752–5762）、`_marketNoteWallet`（L5764–5770）、`_marketOnTick`（L5779–5808）、`_marketOnWalletTick`（L5814–5819）、`_getMarketSnapshot`（L5826–5888）、`computeMarketSnapshot`（L5894–5896） |
| dip 方法 | `_updateDipState`（L6334–6380） |
| mmShape 方法 | `_noteMmShapeState`（L6392–6404）、`_mmShapeBrokenSecAt`（L6407–6412）、`_noteMmShapeStrictState`（L6420–6432）、`_mmShapeBrokenStrictSecAt`（L6435–6440）；外部纯函数 `src/market-analysis/mm-shape-monitor.js` 全文 169 行 |
| organic 方法 | `_noteOrganicShapeState`（L6456–6465） |
| EPR 方法 | `_eprChainKey`（L7025–7030）、`_eprKeyCmp`（L7033–7045）、`_eprHeapPush`（L7047–7057）、`_eprHeapPop`（L7059–7078）、`_eprSyncWaveMembers`（L7081–7094）、`_eprTickKey`（L7097–7105）、`_eprOnPriceRow`（L7114–7154）、`_eprOnWalletRow`（L7162–7194）、`_earlyPullbackHoldFactors`（L7202–7225） |
| 写点（价格段） | market 注册（L2467–2471）；`_secVol`（L2568–2574）；EPR 数据面/pending（L2701–2729）；`_updateDipState`（L2863）；`_postPeak*` 清零 + `_postPeakReset`（L3014–3023，T4c 拥有）；`_postPeakBuy*` 累计（L3090–3098）；`_marketOnTick`（L3119–3124） |
| 写点（钱包段） | `applyWalletTick`：`_marketOnWalletTick`（L4394–4395）、EPR pending 出队（L4397–4412）；`_applyWalletAggregation` 顶部 `_eprOnWalletRow`（L3680–3684） |
| 读点 | `_buildSubsetFactorMap` 市场（L9234–9251）、dip/shakeout（L9252–9269）、EPR（L9570–9572 附近，函数内 `needAny(_EARLY_PULLBACK_HOLD_FACTOR_KEYS)`）、organic（L9737–9741）；`_buildFactorMap` neededKeys/有机依赖（L9748–9759）、`_mkt`（L9859）、postPeak 三键标量（L10472–10480）、dip/EPR 前置（L10593–10615）、EPR 字面量（L10715–10719）、dip 字面量（L10780–10786）、postPeak 字面量（L11300–11310）、市场字面量（L11622–11639）、mmShape/organic 尾段（L12067–12086） |
| 静态导出 | `postPeakLiqPctOf`（L12305）、`isOrganicShapeMatched` / `ORGANIC_SHAPE_DEPENDENCY_KEYS`（L12316 起） |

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

### 1.3 本片**不实现**（跨切片依赖；state/接口见 §2/§6）

| 归属 | 内容 | 与本片关系 |
|---|---|---|
| T4a（已实现） | `firstTickAt` 写点与 `firstTickAt===null` 首 tick 分支、`createdAtMs/totalSupply`、`_acceptPrice`/`priceOutlier`/`priceReliable`/`chainLate` 判定、priceAccepted 块、priceReliable 块前半（`_relPriceBnb/_relFirstPriceBnb/_firstBuyPriceBnb`）、`_recentTicks`/`_pruneRecentTicks`、`_applyWalletAggregation` 骨架、`applyWalletTick` fail-loud | T4g 在指定槽位挂调用；只读其产物 |
| T4b | `_relPriceTrend.push`（L2861）、`_pruneRelPriceTrend`、`_activityEvents`/`actTotalBnb`/`gmgnRouterBuySharePct`、`_pruneActivityEvents` | dip 写点紧随 `_relPriceTrend.push` 之后；organic 依赖 `actTotalBnb`/`gmgnRouterBuySharePct` |
| T4c | `_relHighestPriceBnb/_relHighestAt` 峰链、`_postPeak*` 四计数器**清零**与 `_postPeakReset` 局部信号（L3014–3023）、`currentVsLaunchPct`/`tradedBlkCount`/`minMaxBlockSpan` | T4g **不重复清零**；`_postPeakBuy*` 累计依赖 T4c 返回的同 tick `_postPeakReset` 信号且须排在其后；organic 12 依赖键中 3 个属 T4c/T4e |
| T4d | `_applyWalletAggregation` 其余钱包聚合（holderTrend/history/famous/smart/smartBot/dev 等） | EPR 钱包写点挂 `_applyWalletAggregation` **最顶部**（L3680–3684），先于 T4d 写点 |
| T4e | `blockGapLe1Pct16`、`bundle2WalletBnbSharePct`、`bundle2WalletBnbShareWinPct`、`firstBlockBuySupplyPct`、`launchBundleClusterSharePct`、`_buyBlocks` | mmShape 6 键中的 4 键 + organic 12 依赖键中的 4 键来自 T4e；T4g 只读最终因子表 |
| T4f | `_positions`/`setBuyState` 等 | T4g 无持仓读点（EPR/dip/mmShape/organic/市场均为 token 级/全局） |
| T4h | `CHEAT_LEVEL_SCORES` 注入投影、`priceBackToAlmostLaunch`、`narrative*` 等 | T4g 无注入投影键 |
| T4i | `_buildSubsetFactorMap` 总体框架、`buildTriggerFactorMap`、`_SUBSET_FAST_KEY_LIST`、`_TRIGGER_CHEAP_KEY_LIST`、`getFactorKeys` 探针 | T4g 提供 31 键在 subset/slow 路径的逐键分支与键组语义；T4i 负责快路径调度与 490 全集 |
| 外部模块 | `mm-shape-monitor.js` 的 `isMmShapeExemptBuyType`/`isMmDownsideExitLeg`（策略/卖腿消费，M3）；`market-maker-types.js`（仅 monitor 的上述两函数 require，FA 本片不 require） | FA 只 require `isMmShapeAliveLoose/Strict`；其余可归 M3/richer-analysis（§9.6 Q2） |
| 停用服务 | 叙事/Jev/GMGN 服务/OPB | T4g 无停用服务投影；唯一 opt-in 是市场 feed（默认关） |

### 1.4 plan 与 JS 实际核对偏差 / 澄清（指引实现）

1. **键集无偏差**：plan §5.2 T4g 31 键与 JS `getFactorKeys()`、`pointtype-arm-matrix.json` 逐键一致，sha 一致；与其它切片零重叠；全量 490 sha 一致。
2. **plan §4.F6 称「`postPeakLiqPctOf` 使用稀疏数组（下标秒）」正确**；但务必注意 `_secVol` 是**仅在 `bnbAmount>0` 的 tick**（含卖、含 chainLate、含 outlier、含尘、与 price 无关）写入，且只收 `sec ∈ [0,600]`（两端闭）；`secVol` 长度随之推进，尾部无空洞。
3. **plan §4.F6 称「峰后买入三键：新可靠价峰重置累计器；峰 tick 不计；之后非 chainLate 的买单至首 600s 累计」** 正确，但补充：累计条件**不要求 priceReliable/非尘/非 outlier**（只要求 `!chainLate && !_postPeakReset && _relHighestPriceBnb>0 && isBuy && bnbAmount>0 && firstTickAt!==null && ts-firstTickAt<=600000`），尘买单（`< minPriceUpdateBnb`）与价格离群行（若未被链序判迟到）也计；test B1/B4 锁定。
4. **`_postPeak*` 四计数器清零归 T4c**（T4c spec §1.3/§5.3 已声明），但**累计写点（L3090–3098）与读点三键归 T4g**。T4g 实现必须拿到同 tick 的 `_postPeakReset` 布尔（由 T4c 峰链代码在 L3022 置 true）；若 T4c 尚未落地，T4g 不得复制清零逻辑，可先按「reset 恒 false + 状态经 patch 种入」做单测，集成时接 T4c 信号（§10）。
5. **`_dipState` 存活判定双位置**：写点 `_updateDipState` 内 `ts - trigTs > 15000` 时清 state；读点 `_buildFactorMap`/subset 也会用 `now - trigTs > 15000` 把过期事件视为不存在（**读点不改 state**）；`now` 非有限时读点**不回 null 过期**（`!(finite && >)` 为真 → 保留 `_dipRaw`）。两处都严格 `>`。
6. **`shakeoutReclaim` 与 dip episode 相互独立**：读点不要求 dip 事件存活；只判 `_shakeoutState` 自身条件（`reclaimedAt!==null && now finite && now>=reclaimedAt && now<=holdUntil && lastPrice>=preHighPrice`）。
7. **mmShape/organic 状态推进位置**：都在 `_buildFactorMap` 返回值之前/尾部（L12070/L12076/L12084），用**本帧完整 factors 表**评估。mmShape：仅 `!_neededKeys`（完整或 `neededKeys=null`）才推进；`opts.neededKeys` 慢路径只读不推进。organic：完整路径恒推进；`opts.neededKeys` 路径仅当含 `secSinceOrganicShape` 时把 12 依赖并入有效键集并推进；`_buildSubsetFactorMap` 仅当 neededKeys 含本键时物化 12 依赖并推进。`getFactorKeys` 探针会对探针 state 执行这些推进（无持久影响，但 Rust 若做纯函数化 getFactorKeys 须在 §9.6 Q3 由 Lead 确认）。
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
20. **测试锚事实**：plan §6 T4g 测试表列了 `_test_mm_late_type`、`_test_mm_shakeout_reclaim`、`_test_mm_epr_absorption*` 等；实际 **dip 状态机 FA 行为主锚是 `_test_mm_shakeout_reclaim.cjs` A1–A4**（`_test_mm_late_type` 的 dip 相关仅 B3/B4 策略条件真值表，不驱动 FA 状态机）；`_test_epr_absorption*.cjs` 主要是注册表/门臂/包，**EPR FA 聚合行为主锚是 `_test_early_pullback_hold_refined_factors.cjs` A–G**；另 `_test_mm_early_organic_absorption.cjs`（plan 未列）覆盖新类型与 organic 关系。两项基线红见 §9.3。
21. **`_marketOnTick` 调用点传 `deferWallet ? null : walletAddr`**：钱包集合在 defer 价格段恒不计；`applyWalletTick` 的 `_marketOnWalletTick` 用 `tick.sender_address || tick.trader_address || null`（原大小写，内部 lower）。直推/回测在 `_marketOnTick` 用 `walletAddr = tick.sender_address || tick.trader_address || null`（同样内部 lower）。`_marketOnTick` 即使 `bnbAmount=0` 也 `fs.n++` 并记钱包（测试 `_test_market_regime`/探针：bnb=0 tick → tradeCount=1、wallets=1、avgTrade=0、bpw=0）。

---

## 2. 输入 / 输出契约（T4g 视角）

### 2.1 tick 字段（T4g 新增/重点依赖；其余同 T4a §2.1）

| 字段 | T4g 读取规则 |
|---|---|
| `token_address` / `timestamp` | `processTick` 必填（空/0/缺返回 null，T4a）；`token_address` 作为 market registry/fifo key（**原大小写精确**）；`ts` 用于 `_secVol` 秒偏移、dip 队列/eopisode/cooldown、EPR key/时间、market 分钟桶/`lastTs`/birth 龄、postPeakBuy 600s 窗 |
| `trade_type` | `isBuy = tick.trade_type === 'buy'`；决定 EPR cumBuy/cumSell 与 walletNet delta、`_eprOnWalletRow` firstBuyKey/heap、market buy/sell 分桶与钱包 mask、postPeakBuy 累计、secVol 不分买卖都计 |
| `price_bnb` | `priceBnb = tick.price_bnb || 0`；EPR 数据面要求 `>0`；EPR 可靠价另需 T4a `priceReliable`；dip 只吃 `priceReliable` tick 的 `priceBnb`；postPeakBuy 不看价格；market registry 价格更新要求 `priceReliable && priceBnb>0`；`_secVol` 不看价格 |
| `bnb_amount` | `bnbAmount = tick.bnb_amount || 0`；`_secVol` `>0` 才写；postPeakBuy `>0`（buy）且小额线 `<0.08` / `<0.1`；EPR 数据面 `>=0.001`；EPR 可靠价还需 T4a `>=minPriceUpdateBnb(0.002)`；market 流量照加（含 0/尘）；EPR cumBuy/cumSell 按 `bnbAmount` 原值 |
| `token_amount` | `tokenAmount = tick.token_amount || 0`；EPR `_eprOnWalletRow` 仅 `tokenAmount>0` 时改 `_eprWalletNet`（正买负卖）；不用于 `_eprOnPriceRow` |
| `block_number` | `Number(block_number)` 或 `null`（T4a）；EPR `_eprChainKey` 用 `Number()` 判 finite；market 不使用块号；dip 不使用块号 |
| `log_index` | EPR `_eprChainKey` 与 `_eprTickKey`；其它同 T4a 链序 |
| `tx_hash` | EPR `_eprTickKey` 首选键（`!= null` 且非空字符串形成 `t|tx|li`）；`processTick`/`applyWalletTick` emit 时透传 |
| `sender_address` / `trader_address` | `walletRaw = sender \|\| trader \|\| null`：EPR wallet row（`toLowerCase()`；`!walletRaw` return）；market noteWallet（`String(...).toLowerCase()`；`marketOnTick` 用 T4a `walletAddr`，`marketOnWalletTick` 用 sender\|\|trader） |
| `price_outlier` | EPR 三值规则（§4.4.3）；其它 T4g 状态（postPeakBuy/secVol/market/dip）不看 row flag（market/EPR 可靠链改看 T4a 计算值） |
| `price_accepted` | 仅 `applyWalletTick` 的 smartBot 等用（T4c/T4a）；EPR pending 不依赖该字段（只依赖价格段登记） |
| `opts.emitFactors` / `opts.deferWallet` | `emitFactors !== false`、`deferWallet === true`（T4a）；defer 下 T4g 写点分派与 emit 见 §2.5 |

### 2.2 时钟注入

- **business/as-of 读点只消费 `buildFactorMap(state, now)` 的 `now_ms`**：
  - dip 存活：`now - _dipState.trigTs > 15000`（仅 `now` finite 时判过期）；
  - `shakeoutReclaim`：`now>=reclaimedAt && now<=holdUntil`（需 `now` finite）；
  - `mmShapeBrokenSec(Strict)`：`(now - since)/1000`（需 `now` finite）；
  - `secSinceOrganicShape`：`Math.round(((now - lastMs)/1000)*100)/100`（需 `now` finite；`now` 非有限总返回 null 且不推进）；
  - `postPeakLowAgeSec`：`(now - _eprPostPeakLowAt)/1000`（`Math.max(0, …)`；无 finite 守卫，`now` NaN 时传播 NaN）；
  - market：`_getMarketSnapshot(now)` 用 `now` 计算 `minuteKey/fedAgeMs/age/death idle`；`computeMarketSnapshot(now)` 缺省 JS `Date.now()`（Rust 接口改为必传 `now_ms: i64`；fixture 固定钟，见 T4a Q3）。
- **写点只用 tick 的 `timestamp`（`ts`）**：`_secVol` 秒偏移相对 `state.firstTickAt`；dip 队列/事件/冷却；EPR chain key 的 `ts`、deque 180s 窗；EPR 数据面 `_eprPostPeakLowAt`；postPeakBuy 600s 窗；market 分钟桶、registry `lastTs`/TTL、birth 龄；**写点不调用墙钟**。
- `_eprTickKey` fallback 用 `tick.timestamp`；market `_marketOnWalletTick` 用 `tick.timestamp`；`applyWalletTick` 的 emit build 用 `tick.timestamp`（该 tick 自己的旧 ts，不是最新 now——T4b QA B1 已指出）。
- **`getFactorKeys()` 探针**（T4a §2.5）：JS 用 `Date.now()` 构建探针 state；探针会触发 `_noteMmShapeState`/`_noteOrganicShapeState`（空 state 不匹配）。Rust 若纯函数化见 §9.6 Q3。

### 2.3 数值 / 舍入 / 空值约定

- 全部 IEEE-754 f64；整数计数以 JS number 输出。
- **`round2` = `parseFloat(x.toFixed(2))`**：`dipTriggerDropPct`、`dipReboundPct`、`postPeakLiqPct`、`postPeakSmallBuyShareBnbPct`、`postPeakSmallBuyShareCntPct`、`postPeakLowAgeSec`、`reboundFromPostPeakLowPct`、`maxDrawdownFromPeakPct`（全部经 `richer_core::jsnum::to_fixed(…, 2)` + `parse_float`）。
- **`round4` = `parseFloat(x.toFixed(4))`**：`dipPreHighMcap`、`postPeakBuyBnb`、`_eprUpLegNetBnb`（写点锁存时已舍入，读点原样输出）。
- **`round1` = `parseFloat(x.toFixed(1))`**：`mmShapeBrokenSec`、`mmShapeBrokenStrictSec`、`waveBuyerStillLongPct`。
- **JS `Math.round(x*100)/100`（非 toFixed）**：`secSinceOrganicShape` 输出（正数；`Math.round` 向 +∞ 取半，必须用 `richer_core::jsnum::round`；例 `1.005s→1`、`5.655s→5.66`，§7.4）。
- **原始未舍入**：14 个 `market*` 键全部是快照 field 原值（无任何 toFixed/round）；`computeMarketSnapshot` 的各 field 原值（`rocketRate/deathRate` 是比例非 %、`youngMeanRetPct` 是均值、`avgTradeBnb/totalBnb/bnbPerWallet/flowBuyBnb/flowSellBnb/flowBsRatio` 全 raw f64）。
- **舍入函数**：全部 `toFixed` 必须走 `richer_core::jsnum::to_fixed` + `parse_float`（JS 二进制 quirk：`(0.35).toFixed(1)==="0.3"`、`(70.05).toFixed(1)==="70.0"`，§7.3）；不得用 Rust `format!`/`f64::round()`。
- **null vs 缺失**：
  - 完整路径 / `opts.neededKeys=null`：31 键**全部在场**（含空 state 的 7 个 0 + 24 个 null）；
  - `opts.neededKeys≠null` 慢路径：`secSinceOrganicShape` 仅在有效键集含本键时发射（否则**缺席**）；其余 30 键均在字面量中恒在场（market 14 键在 `_mkt=null` 时以 **null** 在场；EPR 5 键以 `_EARLY_PULLBACK_HOLD_EMPTY` 的 null 在场；dip 5 键以空态默认值（dipActive=0,dipPreHighMcap=null,dipReboundPct=0,dipTriggerDropPct=0,shakeoutReclaim=0）在场；`postPeakLiqPct` 未请求时 `_need` false → **null**；`postPeakBuyBnb`/两份额键恒按状态输出；mmShape 两键只读输出）；
  - `_buildSubsetFactorMap` 快路径：只返回 requested ∪（若请求 organic 的 12 依赖）；因此 T4g 键**只有被请求时在场**（或作为 organic 依赖键在场）。不得把缺席补 null。
- **NaN/Infinity**：正常 fixture 应有限；异常 `now`/`config` 可能产生 NaN/Infinity（如 `postPeakLowAgeSec` 的 `now` 非有限、`marketMinCohort` 非数等）→ 按 T4a §9.1 用 `$jsNumber` 编码，不得静默转 null。`-0`：`parseFloat(toFixed)`/`Math.round` 路径产 +0；`market*` 原始减法若出现 `-0` 用 `$jsNumber:"-0"`。
- **`_secVol` 稀疏数组**：JS 是数组（下标=秒，空秒为 hole）；hole 与 `null` 在 `postPeakLiqPctOf` 中行为等价（都不 `>peak`、不 `>0`；赋值的 `||0` 都当 0）；但 state 快照/编码应区分（§9.1）。

### 2.4 顺序与结构

- `_dipHighDeque`：`Vec<DipHighPoint{ts, price}>`，单调递减价格（队头=窗口最高），ts 递增（若乱序 ts 入队不保证）；长度不设硬上限但被 `ts - dq[0].ts > 15000` 裁剪 + 价格严格递减去重（→ 长度受窗口内不同高价数限制，实际很小）。`while last.price <= priceBnb pop` 再 push；`while ts - front.ts > 15000 shift`。
- `_eprRelDeque`：`Vec<EprDequePoint{ts, price, seq, cumBuyBefore, cumSellBefore, key}>`，单调**递增**价格（`while last.price >= priceBnb pop` → 并列价保留最晚），`while front.ts < ts - 180000 shift`（严格执行 `<`，`ts == cutoff` 保留）；队头=最近 180s 内最低可靠价（并列取最晚）。
- `_eprPendingHeap`：二叉最小堆（数组物理下标，1-based 父 `(i-1)>>1`），比较键 `_eprKeyCmp(entry.key)`；`push` 上浮、`pop` 将末元素放根再下沉（先左子后右子，严格 `<` 才换）；惰性条目靠 `_eprWalletFirstBuyKey.get(w)` 与 `entry.key` 相等性跳过（Rust 按结构相等）。堆数组物理顺序可见于 state 快照（§9.1）。
- `_eprPendingWallet`：`IndexMap<String, i64>`（JS `Map` 插入序）key=`_eprTickKey` → rowSeq；`_eprWalletNet`：`IndexMap<String, f64>`（lower wallet → 净 token）；`_eprWalletFirstBuyKey`：`IndexMap<String, EprChainKey>`；`_eprWaveMembers`：`IndexSet<String>`（lower wallet，插入序）。
- `_secVol`：`Vec<Option<f64>>`（长度=已写最大秒下标+1；洞为 None；下标 0..600）。写点 `match vec.get_mut(sec)` 若不足则 `resize(sec+1, None)` 再 `Some(v.unwrap_or(0)+bnb)`。
- 市场 `registry`：`IndexMap<String, MarketRec>`（插入序；快照遍历顺序影响浮点 `retSum` 累加序）；`fifo`：`Vec<String>`（push 尾 / shift 头）；`ringFlow`：定长 11 的数组 `Vec<MarketFlowSlot>`，每 slot `w: IndexMap<String, u8>`（mask 1 买 / 2 卖，lower wallet 插入序）。
- 输出 emission 顺序：`_buildFactorMap` 的 `neededKeys` 判断先于一切；`_mkt` 在字面量前算（memo 副作用）；`_postPeak*` 标量、dip 标量、EPR 5 键均在字面量前算；字面量内依次发射 EPR（L10715）、dip（L10781）、postPeak（L11308）、market（L11624）；字面量后先 mmShape 推进/发射，再 organic 推进/发射。**`_noteMmShapeState` 读的 `factors` 在 organic 赋值之前（organic 不在其 6 键内）；`_noteOrganicShapeState` 读的 `factors` 已在字面量内完整（12 依赖键已算）**。

### 2.5 两阶段喂食（defer）下的 T4g 差异

| 键/状态 | 直推路径 | defer 两阶段路径 | 跨路径性质 |
|---|---|---|---|
| dip 5 键 | priceReliable 内 `_updateDipState`（价格段） | 同左（价格段，与 wallet 无关）；两段 emit 都读到同 dip 状态 | **直推≡defer（同事件集）**，键值在价格段 emit 即定值 |
| `secVol`/`postPeakLiqPct` | 价格段（L2568）每 tick 恰一次（不依赖 sender） | 同左；`_secVol` 累加序无关；`postPeakLiqPct` 读点纯函数 | **直推≡defer**（浮点累加序可能尾差，round2 后通常同；不承诺 Object.is 跨累加序） |
| `postPeakBuyBnb`/两份额 | 价格段（L3090）每 tick 恰一次（不依赖 sender） | 同左；与钱包段无关 | **直推≡defer（整数/布尔/round4 精确；浮点累加序同 tick 序则同）** |
| `mmShapeBrokenSec/Strict` | 每次 emit 的完整 build 推进（完整 build 尾）；状态取决于 factors（含钱包段字段） | 价格段 `processTick` emit 用价格段 factors 推进一次（钱包集合/窗口键可能为旧/缺）；`applyWalletTick` emit 同 tick.timestamp 再推进一次（**同 now 重评，最后一次生效**）；两段 emit 值可不同（第二段覆盖） | **路径相关（两段 emit 序列）**：终态（若同事件集且钱包段全回推后再 build 同 now）可一致；但中间 emit/乱序 ts 可不同（单调守卫按 ts 序）；`mmShape` 状态机同 now 重评允许。**`_noteMmShapeState` 的两段 factors 差异必须按 JS 录制** |
| `secSinceOrganicShape` | 完整 build 尾部推进 | 价格段 emit build（factors 中钱包段依赖键如 `bundle2WalletBnbSharePct`/`bundle2WalletBnbShareWinPct` 可能尚未回推/为旧占位；`tradesPerSecSinceLaunch` 用 T4a price 段计数）推进一次；`applyWalletTick` 同 ts 再推进一次（同 now 重评）；乱序回推且 ts 更早时被 `now < lastEval` 守卫跳过不倒退 | **路径相关（中间 emit / 乱序回推时序）**；终态（同事件集 + 同 now 最后 build）与直推逐步按 `(ts, factors)` 序列一致；`_test_organic_shape_memory` J1 锁定直推≡defer 终态与 fireTs |
| EPR 5 键（price 侧：peak/low/upLegNet/deque/cum） | 价格段数据面行 `_eprOnPriceRow`（不依赖 sender） | 同左（价格段每 tick 恰一次） | 价格侧状态**直推≡defer**（同 tick 序） |
| EPR `waveBuyerStillLongPct` / wallet 侧（`_eprWalletNet/firstBuyKey/waveMembers/heap`） | 钱包段 `_eprOnWalletRow`（直推在 processTick 内 `_applyWalletAggregation` 顶部） | 钱包段在 `applyWalletTick` 才跑；乱序回推按链序键 min + 最小堆惰性晋升 → **任意到达序收敛**；`_eprPendingCount>0` 时该键强制 null（fail-closed），全部 pending 出队后出值；价格段 emit 时可能 null（pending 未清） | 终态（全部 apply 完、同 now）与直推逐位相同（`_test_early_pullback_hold_refined_factors` D1 5 种乱序排列）；**中间 emit（价格段）`waveBuyerStillLongPct` 可为 null 或旧 pending 态 → 路径相关，按事件序列录制** |
| market 14 键 | 价格段 `_marketOnTick` 用 `walletAddr` 记流量+钱包 | 价格段 `_marketOnTick` 传 null 只记流量/笔数；`applyWalletTick` 的 `_marketOnWalletTick` 补记真 sender 钱包（恰一次，不重计笔数/流量）；**但分钟桶 memo** 见 §1.4-#10：价格段 emit 若冻结了该分钟快照，则同分钟 wallet 段 emit 仍是冻结值（`activeWallets/Buyers/Sellers` 滞后到下一分钟） | 流量/笔数/额度/`newborn1h/cohort/rocket/death/youngMean` 按分钟桶累计，终态跨路径同（窗口内同分钟）；**钱包参与三键受「memo 冻结 + defer 补计时序」影响，同分钟 emit 路径相关**；跨分钟（wallet 已补）终态一致（`_test_market_regime` S10E）。fixture 必须按 op 时序分别录制 |

**两段各 emit 一次**（`emitFactors!==false`）：`processTick` 末尾 `_buildFactorMap(state, ts)`（L3225）；`applyWalletTick` 末尾 `_buildFactorMap(state, tick.timestamp)`（L4420）。消费侧按 `tx_hash:log_index` 去重。`applyWalletTick` 无 state 仍 throw（T4a 契约）。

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
| `_dipHighDeque` | `[]` | T4g 写/内部维护 | `Vec<DipHighPoint{ts:f64, price:f64}>`（ts 用 i64/f64 按 JS number；tick timestamp 数字） |
| `_dipState` | `null` | T4g 写（触发/更新/过期清除）/读 | `Option<DipState{trig_ts:f64, pre_high_price:f64, drop_pct:f64, trough_price:f64, rebound_pct:f64}>` |
| `_dipLastTriggerTs` | `null` | T4g 写（触发时=ts，永不清） | `Option<f64>` |
| `_shakeoutState` | `null` | T4g 写（触发时创建/收复/过期清除）/读 | `Option<ShakeoutState{trig_ts:f64, pre_high_price:f64, reclaimed_at:Option<f64>, hold_until:Option<f64>, last_price:f64}>` |
| `_mmShapeBrokenSinceMs` | `null` | T4g 写/读 | `Option<f64>`（state.rs 现 `Option<i64>`；now 为 JS number 可 f64，建议 f64 或 i64 并显式截断规则——本片 now 为 ms 整数，用 i64 与 f64 值相等；**但 `now` 可非整数**：JS `(now-since)/1000` 接受小数；采用 f64 保真，或 i64 时须先确认 fixture now 全整数——**建议 f64**） |
| `_mmShapeLastEvalMs` | `null` | T4g 写/读 | `Option<f64>`（同上） |
| `_mmShapeStrictBrokenSinceMs` | `null` | 同构 strict | `Option<f64>` |
| `_mmShapeStrictLastEvalMs` | `null` | 同构 strict | `Option<f64>` |
| `_organicShapeLastMs` | `null` | T4g 写（最近匹配 now，永不清）/读 | `Option<f64>` |
| `_organicShapeLastEvalMs` | `null` | T4g 写（as-of 单调水位）/读 | `Option<f64>` |
| `_eprHasPeak` | `false` | T4g 写/读 | `bool` |
| `_eprPeakPrice` | `0` | T4g 写（首可靠/严格新峰） | `f64` |
| `_eprPeakAt` | `0` | 同上（=ts） | `f64`/`i64`（ts） |
| `_eprPeakSeq` | `-1` | 同上（=seq） | `i64` |
| `_eprPeakKey` | `null` | 同上（=`EprChainKey`） | `Option<EprChainKey>` |
| `_eprPostPeakLow` | `0` | T4g 写（首峰/新峰=price；严格更低才刷新） | `f64` |
| `_eprPostPeakLowAt` | `0` | 同上（=ts） | `f64`/`i64` |
| `_eprRowSeq` | `0` | T4g 写（每条数据面行 `seq = rowSeq++`） | `i64` |
| `_eprCumBuy` | `0` | T4g 写（数据面买 bnb 累计） | `f64` |
| `_eprCumSell` | `0` | T4g 写（数据面卖 bnb 累计） | `f64` |
| `_eprRelDeque` | `[]` | T4g 维护/读 | `Vec<EprDequePoint{ts, price, seq, cum_buy_before, cum_sell_before, key}>` |
| `_eprUpLegNetBnb` | `null` | T4g 写（新峰时 round4 重算锁存） | `Option<f64>` |
| `_eprPendingWallet` | `new Map()` | T4g 写（价格段登记）/删（applyWalletTick 出队） | `IndexMap<String, i64>` |
| `_eprPendingCount` | `0` | T4g 写/读 | `i64` |
| `_eprWalletNet` | `new Map()` | T4g 写（wallet 段） | `IndexMap<String, f64>` |
| `_eprWalletFirstBuyKey` | `new Map()` | T4g 写/读 | `IndexMap<String, EprChainKey>` |
| `_eprWaveMembers` | `new Set()` | T4g 写/读 | `IndexSet<String>` |
| `_eprWaveBuyerCount` | `0` | T4g 写/读 | `i64` |
| `_eprWaveStillLongCount` | `0` | T4g 写/读 | `i64` |
| `_eprPendingHeap` | `[]` | T4g 维护 | `Vec<EprHeapEntry{w:String, key:EprChainKey}>` |

只读依赖字段：`firstTickAt`、`createdAtMs`、`totalSupply`、`_relPriceBnb`、`_relHighestPriceBnb`、`_relHighestAt`、`_positions`（仅 `applyWalletTick` 的 T4f 逻辑；T4g 无直接读）、`tokenAddress`（market registry key）。

### 3.2 模块级（进程级单例，跨 FA 实例共享；`shared.rs`）

| JS 变量 | 形状/初值 | 语义 |
|---|---|---|
| `_marketFeedEnabled` | `false` | 开关；缺省关 → 全部市场写点 no-op、读点全 null、`computeMarketSnapshot` null |
| `_marketRegime` | `null`（on 时创建） | `{startedAt:null, registry:Map, fifo:[], ringFlow:Array(11,{k:0,b:0,s:0,n:0,w:new Map()}), snapMinute:null, snap:null}` |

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
     - L2971–2973 cls _relHighestPriceUsd（_maintainCls，保留位）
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
(14) L3104–3117 _clsTicks（_maintainCls）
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
  - L10593–10612：`_dipActive/_dipTriggerDropPct/_dipPreHighMcap/_dipReboundPct/_shakeoutReclaim` 默认初始化；若 `_needAny(_DIP_FACTOR_KEYS)` 则按 state/now 计算。
  - L10613–10615：`const _epr = _needAny(_EARLY_PULLBACK_HOLD_FACTOR_KEYS) ? this._earlyPullbackHoldFactors(state, now) : _EARLY_PULLBACK_HOLD_EMPTY;`
  - 字面量内发射：EPR（L10715–10719）、dip（L10781–10786）、`postPeakLiqPct`（L11302，`_need` 门控）、`postPeakBuyBnb`/两份额（L11308–11310，无条件）、market 14（L11624–11639，`_mkt ? field : null`）。
  - 字面量结束（`};` L11651 + fdv/渐进键追加）后尾部：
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
- `dipTriggerDropPct` 为负数（round2，例 -12.73）；`dipReboundPct` 可为负（`reboundPct` 由写点计算：trough 以下价格更新 trough 后 rebound=0；之后价格回弹才正；若价格高于当前 trough 则当前/低点-1 正）。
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
- 比较返回 `a-b` 的符号（实数差，≥0 表示 a 不晚于 b）；Rust 实现返回 `Ordering`/`i8` 时符号须一致；相等（同 bn/li/ts/seq）→ 0（若对象引用相同或值相同）。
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
- 乱序回推收敛：firstBuyKey 取链序 min；heap 惰性；成员加入只发生一次（Set）；stillLong 通过 `nowLong !== wasLong` 增量并在晋升时初始累加 → 终态与顺序无关（前提：全部 wallet 行最终 apply）。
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
- `reboundFromPostPeakLowPct` 用**最新可靠价 `state._relPriceBnb`**（T4a/T4c priceReliable 写点）相对 `_eprPostPeakLow`；无可靠价（`_relPriceBnb<=0`）或 low<=0 → null；新峰后（low=peak、_relPriceBnb 更新为当前峰价？注意 priceReliable 块 L2786 在本 tick 写入 `_relPriceBnb=priceBnb`，之后 build 读取 → 新峰时 rebound 0）。若当前价为 0 或低点 0 → null。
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
- `slot.k` 初值 0；若真实分钟 mk 为 0，`slot.k===mk` → 直接返回（空槽）；若 mk 为负：`slot.k` 0 falsy → 覆盖 `slot.k=mk`（负），之后 snapshot 的 `s.k > 0` 会排除（JS 原样，实际时间戳正数不触发）。
- 环长 11 固定（`MARKET_FLOW_RING_LEN`）。

#### 4.6.3 钱包 mask 与 tick 累积

- `_marketNoteWallet(slot, walletAddr, isBuy)`：`if (!walletAddr) return`；`w = String(walletAddr).toLowerCase()`；`prev = slot.w.get(w) || 0`；`next = prev | (isBuy ? 1 : 2)`；`if (next !== prev) slot.w.set(w, next)`。同一钱包同分钟既买又卖 → mask=3；`activeWallets` 计 set.size、`activeBuyers` 计 mask&1、`activeSellers` 计 mask&2（跨槽并集去重）。
- `_marketOnTick(tokenAddress, ts, isBuy, bnbAmount, priceBnb, priceReliable, marketWalletAddr=null)`：
  1. `if (!enabled||!regime) return`；
  2. `mk = Math.floor(ts/60000)`；`fs = _marketBucket(M, mk)`；若 `fs`：`isBuy ? fs.b += bnbAmount : fs.s += bnbAmount`；`fs.n++`；`_marketNoteWallet(fs, marketWalletAddr, isBuy)`（`marketWalletAddr` 可为 null；即使 bnb=0 也 n++）；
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

## 5. 31 键逐键规格（编号=§1.1；默认值=空 state 完整 build 实测）

> 读点指完整 `_buildFactorMap` 行号（subset/slow 差异见 §3.5、§4）；写点见 §3/§4；「依赖其它切片」列给出本键计算所需的上游键/状态属主。空态默认列（feed off、仅 registerToken 后完整 build）= §7.1 实测。

### 5.1 A 组：dip / shakeout（§1.1 #1–#5）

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
| `_updateDipState` | `priceReliable` tick 的 `ts/priceBnb` | L2863（`_relPriceTrend.push` L2861 之后、`_tradedBlockPrices` L2870 之前；priceReliable 块内） | 否 |
| `_postPeakBuy*` 累计 | `chainLate`、T4c `_postPeakReset`（L3022）、`_relHighestPriceBnb`（T4c L3014）、首 tick 锚、`isBuy/bnbAmount/ts` | L3090–3098（priceReliable 块结束后；`_recentTicks.push` L3101 之前；块链 L3029–3087 之后） | 否 |
| `_marketRegisterBirth` | `tokenAddress`、`state.createdAtMs`、首 tick `ts` | L2470（`firstTickAt` 置位之后、`firstBlockNumber` 之前） | 否 |
| `_marketOnTick` | `ts/isBuy/bnbAmount/priceBnb/priceReliable/walletAddr`（defer 时 wallet=null） | L3123（`_recentTicks` push/prune L3101、cls L3109 之后；quiet 状态机 L3133 之前；`lastTickAt` 更新 L3178 之前） | 否 |
| `_marketOnWalletTick` | `ts/isBuy/sender\|\|trader` | `applyWalletTick` L4395（在 EPR pending 出队 L4402、`_applyWalletAggregation` L4410、emit L4420 之前） | 否 |
| mmShape 状态机/读点 | 完整 build 的 factors 表 6 键（T4a `tradesPerSecSinceLaunch`；T4b `actTotalBnb`；T4c `currentVsLaunchPct`；T4e 其余 4 键） | 完整 `_buildFactorMap` 字面量结束后 L12070/L12076；neededKeys 慢路径只读 L12071/12077 | 否（经 factors） |
| organic 状态机/读点 | 完整 build 的 factors 12 依赖（T4a `tokenAgeSec/riseSpeed`；T4b `actTotalBnb/gmgnRouterBuySharePct`；T4c `currentVsLaunchPct/tradedBlkCount/minMaxBlockSpan`；T4e `blockGapLe1Pct16/bundle2WalletBnbSharePct/firstBlockBuySupplyPct/launchBundleClusterSharePct`；T4a `tradesPerSecSinceLaunch`） | 字面量后 L12084；`_buildFactorMap` 头 L9755 决定是否并入 12 依赖；subset L9197/L9739 | 否（经 factors） |
| `_mkt` 快照读取 | `now`、market singleton + factorParams | _buildFactorMap L9859（字面量前；调用即可能写 `snapMinute/snap` 副作用）；subset L9236 | 否 |
| 因子读取依赖 | T4g 全部键**不读** `_recentTicks`、不读 `_priceSeries`、不读 `_relPriceTrend`（dip 写点由 `_relPriceTrend.push` 之后调用但方法自称不读 `_relPriceTrend`） | — | — |

- 写点顺序图解（`priceReliable` 内，T4b QA B2 / T4c §5.3 已约定）：
  `_relPriceTrend.push`(T4b L2861) → **`_updateDipState`(T4g L2863)** → `_tradedBlockPrices` 链(T4a L2870–2884) → max5s/max10s + `_pruneRelPriceTrend`(T4b L2886–2889) → 回调累计(T4c L2894–2902) → cls 位置 → RSI 秒/bar(T4c L2988–3010) → 峰链 + `_postPeak*` 清零 + `_postPeakReset`(T4c L3014–3023) → pending fire 峰 → 块收盘链(T4b L3029–3087)。
- 跨切片接口建议：
  - T4c 峰链写点返回同 tick `post_peak_reset: bool`（或作为 processTick 局部），传给 T4g L3090 块；
  - `_buildFactorMap` 尾部须能调用 T4g mmShape/organic 钩子（传入已构建的完整 `FactorMap`/`Value` 表）；`FactorMap` 用可查键的 map 或 typed struct 字段；
  - T4i 调度 `build_trigger_factor_map` 须保留「完整路径=推进」「slow neededKeys=mmShape 只读 / organic 按键」「subset 快路径=按 `_wantOrganicShape` 物化 12 依赖」三态。

### 6.2 交叉切片所有权提议（plan 冲突/需 Lead 签字）

| 项 | plan/前序 spec 现状 | 本 spec 提议 |
|---|---|---|
| `_postPeak*` 四计数器 | plan §4.F6 把「峰后流动性累计器」归 T4g；T4c spec §1.3/§5.3(h) 已认领清零（L3014–3023）并产生 `_postPeakReset` | **清零归 T4c；累计写点（L3090–3098）与读点归 T4g**；接口=同 tick 布尔 `post_peak_reset`。若 T4c 尚未实现，T4g 不复制清零，测试经 `patchTokenState` 种 `_relHighestPriceBnb=/postPeak*`，集成时接 T4c。Lead 请在 ledger/两 spec 签字本分工（T4c 无需改，仅确认）。 |
| `_updateDipState` 调用槽位 | T4b 未认领（归 T4g）；T4c §5.3(a) 留位 L2863；T4a §5 34.x 未列；plan T4g 认领 | T4g 拥有方法 + 调用槽位（`_relPriceTrend.push` 后、`_tradedBlockPrices` 前）；若 T4b 落地时 push 槽位不同，须保持 L2861→L2863 相对序（dip 读的是本 tick price，写点只依赖 priceBnb/ts，不依赖 `_relPriceTrend` 内容，但滑窗消费链应看到本 tick；保持 JS 相对序）。T4b/T4c/T4g 三 spec 均写同一序列。 |
| `_marketOnTick` 调用槽位 | T4a spec §5 未列（T4a 只认领到 processTick 骨架）；plan T4g 认领 | T4g 拥有 L3123 调用（`_recentTicks`/cls 后、quiet 前）；T4a process_tick 需预留/由 T4g 插入。请 Lead 确认 T4a 当前 `process_tick.rs` 骨架需补该槽位（并在 T4b 已改的 quiet 前）。 |
| `_marketRegisterBirth` 调用槽位 | T4a 首 tick 块（firstTickAt） | T4g 拥有调用 L2470（首 tick 块内）；T4a 骨架须加 hook。 |
| EPR 钱包段调用 | T4a/T4d `_applyWalletAggregation` 最顶、T4a/d `applyWalletTick` | T4g 拥有 L3682 调用、L4397–4412 pending 出队、L2712/2723–2729 价格段；T4d 不得把 EPR 混入 `_walletNetTokens`（独立 `_eprWalletNet`，数据面仅非 outlier 行）。 |
| `secSinceOrganicShape` 快路径 | plan §6 T4g 列 `_noteOrganicShapeState`；T4i 列 `_buildSubsetFactorMap`/键清单 | T4g 拥有谓词/latch/12 依赖常量/读点语义；T4i 拥有快路径调度与 fast list 内容（当前 JS 已含 `secSinceOrganicShape` + 12 deps）；两 spec 必须引用同一 `_ORGANIC_SHAPE_DEPENDENCY_KEYS` 清单与 `_wantOrganicShape` 规则。 |
| `mm-shape-monitor` 归属 | plan §11 Q8 未决（是否迁入 richer-fa/richer-core/richer-analysis） | T4g 需要两个纯谓词（6 键/三态，零依赖）。提议：`richer-fa` 内私有 `mm_shape.rs` 迁入 `isMmShapeAliveLoose/Strict` 全部常量与逻辑（零外部依赖）；`isMmShapeExemptBuyType`/`isMmDownsideExitLeg` 归 M3/`richer-analysis`（依赖 `market-maker-types`）。若 Lead 要单一 `richer-core` 模块，可把两谓词提到 `richer-core::fa_pure_monitors`（与 swings 同款），接口不变。标 OPEN-QUESTION。 |
| 市场 singleton 生命周期 | plan §11 Q1 未决（全局 vs 注入上下文） | Rust `SharedFaState` 已承载 `market_feed_enabled/market_regime`（shared.rs）；提议保留 shared 单例 + 显式 reset（`set_market_feed_enabled(true/false)` + `reset_shared` 清 regime），与 JS 跨实例/跨实验共享语义一致；不改成 per-instance。T4a Q1/Q12 同步。 |
| 停用 gang 分支 | plan Q9；T4a 保留 | T4g 不涉及 gang 专属分支（EPR/dip/market 按 tick 数据驱动，不看 platform）。 |

---

## 7. 数值例与边界（Node 探针实测；2026-12-24）

> 以下全部零 DB/零网络实测（node v23.4.0，`require('./src/services/FourMemeFactorAggregator')`，`setMarketFeedEnabled(false/true)` 隔离）。探针脚本用 ephemeral `/tmp/fa-t4g-probe1..8.cjs`；关键片段与结果如下（可复跑；无手写期望）。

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
7. 数据面/outlier/dust：`t0 buy 0.1` 后 `dust 0.0005` → seq 仍 1，cumBuy 0.1，net 未变；`price_outlier:true` 0.1 → seq 1，cumBuy 0.1，net 未变；dust defer 不进 pending（pending=0）；`bnb=0.001` 恰线 → seq 1，cumBuy 0.001；`price=0` → 不入（seq 1，cumBuy 0.001）。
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

---

## 8. 停用服务 / 默认值投影（T4g 相关）

- T4g **无叙事/GMGN/作弊/FP 注入投影键**；唯一 opt-in 机制=市场截面 feed（`setMarketFeedEnabled`，两引擎构造后开、stop 关：`FourMemeWssTradingEngine.js:701/1975`、`BacktestEngine.js:562/2500`）。
- **默认（feed off）**：14 market 键全 `null`（非 0 非缺）；其它 17 键照常计算（dip/mmShape/organic/EPR/postPeak 不受 feed 影响）。
- **feed on 无 tick**：市场键为 `0`（newborn/buy/sell/total/tradeCount/wallets/buyers/sellers）或 `null`（rocket/youngMean/death/flowBsRatio/avg/bpw）——见 §7.7。
- **观察版红线**：market 14 键是观察版（源码 L958–964：任何交易策略 condition 不得引用 market*；`audit-strategy-factor-keys.js` 报错；null 过 ConditionEvaluator 恒 false 为二道保险）。**但迁移仍须逐键输出/对拍**；FP 门臂（如 `market_newborn_hot`）可读因子表（非策略 condition），故 market 键值必须正确。
- 其它 T4g 键（dip/mmShape/organic/EPR/postPeak）是现行策略/臂/类型判据的真实输入（如 `late_pit_shakeout_reclaim`、`mm_early_organic_absorption`、`mm_early_organic_momentum`、`mm_post_peak_*`、`mm_burst_then_dry` 等），无停用服务耦合；`mm-shape-monitor` 的 `MM_SHAPE_EXEMPT_BUY_TYPES`/`isMmShapeExemptBuyType`/`isMmDownsideExitLeg` 属策略/门层消费（M3）。
- `mmShape` 谓词对 `factors` 缺失键 fail-closed（null→清零破位计时，偏向不豁免）；organic 对 null/缺键 fail-closed（false→不匹配）。

---

## 9. 对拍 fixture、测试锚、Rust 结构与验收

### 9.1 Fixture 录制（沿用 T4a §9.1 / T4c §9.1 schema 与编码协议）

- 目录：`rust/fixtures/fa/t4g/`（小 fixture 进 git）；录制脚本 `scripts/rust-parity/record-fa-t4g-fixtures.cjs` + `fa-t4g-fixture-harness.cjs`（复用 `core-fixture-codec.cjs`：`$jsNumber`/`$jsUndefined`/`$jsMap`/`$jsSet`/`$jsThrow`；当前 `fa-t4a-fixture-harness.cjs` 硬编码 `T4A_KEYS` 38 键、`getFactorKeys` 断言 61 键（L444–456）——**必须参数化**或用新 harness，否则 T4g 录制即抛错，同 QA T4b B3）。
- 顶层元数据：`fixtureId, slice:"M1-T4g", schemaVersion:1, baselineCommit:"093732b3", config, clock.nowMs, shared(含 marketFeed 初态), ops, expect`；加 `projection: {sliceKeys:31, sliceKeyCount:31, sliceKeySha256:"90bbeb6b…", fullFactorsProjected:false}` 与 `sourceSha256`（`FourMemeFactorAggregator.js`、`mm-shape-monitor.js`）。**期望全部由真实 JS 运行输出，禁手写；记录 state 快照时注意 `_secVol` 稀疏与 EPR 堆物理序。**
- 投影规则：对 31 键 `hasOwnProperty(k)` 才写入编码值；否则省略（full 路径 31 全在；slow/subset 可缺席）。
- **harness 必须改/新增的可执行清单**：
  1. 键投影与断言参数化：`T4G_KEYS`（31）+ sha 校验；`projectFactors(f, keySet)`；`getFactorKeys` 用例不再断言 61 键，改为记录 JS 490/sha 与 Rust 预期集合（T4g 验收时 Rust=231 键〔T4a∪T4b∪T4c∪T4g〕，T4i 锁 490）。
  2. `ALL_STATE_FIELDS` 扩展：`_secVol, _postPeakBuyBnb, _postPeakBuyCnt, _postPeakSmallBuyBnb08, _postPeakSmallBuyCnt10, _dipHighDeque, _dipState, _dipLastTriggerTs, _shakeoutState, _mmShapeBrokenSinceMs, _mmShapeLastEvalMs, _mmShapeStrictBrokenSinceMs, _mmShapeStrictLastEvalMs, _organicShapeLastMs, _organicShapeLastEvalMs, _eprHasPeak, _eprPeakPrice, _eprPeakAt, _eprPeakSeq, _eprPeakKey, _eprPostPeakLow, _eprPostPeakLowAt, _eprRowSeq, _eprCumBuy, _eprCumSell, _eprRelDeque, _eprUpLegNetBnb, _eprPendingWallet, _eprPendingCount, _eprWalletNet, _eprWalletFirstBuyKey, _eprWaveMembers, _eprWaveBuyerCount, _eprWaveStillLongCount, _eprPendingHeap`（以及 T4c 已列的 `_relHighestPriceBnb/_relHighestAt`）。`patchTokenState` 白名单同步并解码为 JS 类型：`_dipHighDeque`/`_dipState`/`_shakeoutState`/`_eprRelDeque`/`_eprPeakKey` 普通对象/数组；`_eprPendingWallet`/`_eprWalletNet`/`_eprWalletFirstBuyKey` 用 `$jsMap`（保插入序）解码为 `Map`；`_eprWaveMembers` `$jsSet`→`Set`；`_eprPendingHeap` 数组元素 `{w,key}` 保序。
  3. `_secVol` 编码：JS 稀疏数组；`JSON.stringify` 会把洞变 null。因 hole 与 null 在所有 T4g 逻辑等价（§2.3），state 快照可统一按「洞→null」编码或新增 `{"$jsSparseArray":{"length":N,"entries":[[i,v],...]}}`（推荐后者在 state 比较时保真；若扩展 codec 须 core-fixture-codec + Rust encode 同步）。**factor 输出不受影响**（`postPeakLiqPctOf` 只读 31 键投影）。
  4. 新 op：
     - `setMarketFeedEnabled {on}`（静态/模块级；返回 undefined `$jsUndefined`）；
     - `computeMarketSnapshot {now?, expectId}`（返回 null 或 snapshot 对象；编码 `minuteKey/fedAgeMs/...` 原始数值）；
     - `getMarketRegistrySize {expectId}`；
     - `callPostPeakLiqPctOf {secVol, expectId}`（输入数组可含 null/`$jsUndefined` 洞；亦测 null/非数组）；
     - `callIsOrganicShapeMatched {factors, expectId}`；`callIsMmShapeAlive {mode:"loose"|"strict", factors, expectId}`；
     - `callNoteMmShapeState {token, now, factors, strict?:bool, expectId?}`（返回 undefined；对真实 state 操作）；`callMmShapeBrokenSecAt {token, now, strict?:bool, expectId}`；
     - `callNoteOrganicShapeState {token, now, factors, expectId}`（返回 number|null 并改 state）；
     - `callUpdateDipState {token, ts, priceBnb, expectId?}`（可选；直调写点，便于边界）；`callEarlyPullbackHoldFactors {token, now, expectId}`（可选读点直调）；
     - `resetShared` 同时复位 market feed：`market_feed_enabled=false; market_regime=None`（JS 用 `setMarketFeedEnabled(false)`；建议 harness 在 fixture 开始/结束均调用 `FA.setMarketFeedEnabled(false)` 防跨 fixture 污染；`newFa` 共享同一 module-level market 状态）。
  5. events：同 T4a（每次 emit 记录 `{instance,name,tokenAddress,tick全字段,factors投影}`；`emitFactors:false` → 空数组）。T4g 必须含 defer 两段 emit 期望（价格段/钱包段 factors 投影差异：EPR wave null→值、market wallets 冻结 quirk、mmShape/organic 同 now 重评、dip/postPeak 两段一致）。
  6. 固定 `Date.now`：`registerToken` 缺省 createdAtMs、`computeMarketSnapshot` 缺省 now、`getFactorKeys` 探针均须 fixture 固定；Rust 显式 now。
- 状态观察 op 建议：`getSharedMarket {expectId}` 若能从 JS 侧观察（JS 无公开 accessor 读 `_marketRegime`，但可通过 `computeMarketSnapshot` + `getMarketRegistrySize` + 双实例交叉验证；若 Lead 允许 JS 侧在测试 harness 用 vm/模块重载读取内部变量可补，否则以 `computeMarketSnapshot` 为准，不要求原始 registry 快照）。**禁止为了对拍改 JS 业务代码**；fixture 用公开 API（`computeMarketSnapshot` 输出含 `minuteKey/fedAgeMs/cohortN` + 14 键）已覆盖 registry/ring/memo 语义。

### 9.2 必含 fixture 清单

| fixture id | 场景 | 关键断言 / 覆盖键 |
|---|---|---|
| `fa-t4g-default-001` | 仅 registerToken（createdAtMs=T0,totalSupply=1e9），feed off，无 tick，`buildFactorMap(T0+60000)`；`getTokenState` 空态；`getFactorKeys`（可选记录 JS 490/sha） | 31 键全在场，**7 个 0 + 24 个 null 精确清单 §5/§7.1**；state 各初值；`_secVol=[]`、heap=[]、Map/Set 空 |
| `fa-t4g-dip-001` | reliable 价格序列：110→96（-12.73%）触发；`-12` 恰线；15s 窗口边界/严格 >15000 过期（恰 15000 存活）；60s 冷却严格 >（恰 60000 不触发、60001 触发）；trough 更新与 rebound；shoekout 收复/回落/60s hold/5min window 边界；`totalSupply=0`（dipPreHighMcap null）；now 非有限读点 quirk | #1–#5 全；state `_dipHighDeque/_dipState/_dipLastTriggerTs/_shakeoutState`；`_test_mm_shakeout_reclaim` A1–A4 场景 + subset 对拍 |
| `fa-t4g-mmshape-001` | 直调 `_noteMmShapeState`/Strict + 全量 build + `neededKeys` slow 只读 + subset（请求 mmShape 键走 slow）+ `mmShapeBrokenSecAt` 边界（349/350/250/70050ms）；六键逐线恰线；NaN/null/缺失；now 回退/同 now 重评；defer 同 ts 两次 build 钱包段后重评 | #6–#7；state `_mmShape*`；`isMmShapeAliveLoose/Strict` 三态；`_test_mm_shape_monitor` D/E/F、`_test_mm_strong_shape_lost` B/C 场景 |
| `fa-t4g-organic-001` | 14 子句逐边界真/假/null；`firstBlockBuySupplyPct` 严格 <25；curVs [80,300]；tradedBlkCount [5,70]；latch 匹配/重置/backdate/非有限 now；舍入 1234/5655/1005ms；subset neededKeys（6 键→18 键值含 12 依赖逐键 Object.is）；slow neededKeys 含/不含本键；cheap 预筛推进；defer 两阶段 + 乱序 + live 混时钟 | #8；state `_organicShape*`；`_test_organic_shape_memory` A–L 行为 |
| `fa-t4g-epr-001` | 首峰/相等高/相等低/严格新峰/180s deque 边界（恰 180000 保留、180001 淘汰、并列最低取最晚）；upLegNet 区间与 round4；`_eprPendingWallet` defer（乱序 apply、heap 晋升、惰性跳过、重复 tickKey 去重）；数据面（尘/0.001/0.002/outlier true/false/缺/chainLate/非可靠）与可靠值；walletNet 排除 outlier；A 半卖/全卖 stillLong；pendingCount>0 wave=null；`postPeakLowAgeSec` asOf 无新 tick；prune 复流 | #11–#17（EPR 5 键）+ state 全 EPR 字段；`_test_early_pullback_hold_refined_factors` A–G 场景；`_eprTickKey`/`_eprKeyCmp` 直调 |
| `fa-t4g-postpeak-001` | `_secVol` 写入（买卖/尘/outlier/chainLate/负 sec/>600s/首 tick）；`postPeakLiqPctOf` 全表（§7.2）+ 稀疏洞；峰后买单（首峰不计、新峰清零、链序迟到排除、等价位照计、非可靠价/尘照计、600s 恰线、小单 0.08/0.1 恰线、两种份额 null/非 null）；`postPeakLiqPct` 与 `postPeakBuy*` 的「峰」口径差异（逐秒成交额峰 vs 可靠价峰）；defer 直推一致 | #9–#12（postPeak 4 键）+ 状态 `_secVol/_postPeak*`；`_test_mm_post_peak_dry_arm` D1–D3、`_test_mm_post_peak_small_buy_dominant_arm` B1–B7、`_test_mm_burst_then_dry_arm` B1–B4 场景 |
| `fa-t4g-market-001` | feed off 全 null / feed on 无 tick / 1 token 基本流量+钱包 mask（买/卖/同钱包双属/大小写）；memo 同分钟冻结+下分钟解冻+分钟回退重算；11 槽环滑窗 + 窗内旧分钟累加 + 窗外旧分钟丢弃（含 lastTs 回拨）；newborn 60m/cohort 10m·40m/rocket 100/death 540s/flowBsRatio 1.0 边界（fresh 实例逐项）；TTL 65m 恰/+1；40m birth 注册门/41m/老票；`createdAtMs` 经 patch=0；defer 价格段 vs wallet 段（含同分钟 emit memo 冻结 quirk）；`minCohort` 覆盖；跨实例共享同一 memo/registry | #18–#31；`computeMarketSnapshot` 全字段；`_test_market_regime` S0–S10 场景 + `_test_t429_momentum_types` E1 subset 对拍 |
| `fa-t4g-neededkeys-001` | 完整 vs `buildTriggerFactorMap(neededKeys=null)`；slow 路径（含 fast 外键）逐键：31 键在场/缺席/值；mmShape 只读不推进；organic 含/不含键；market 任一键请求→14 键全量（slow）或仅请求（subset）逐键 Object.is；dip/EPR 组内；快路径 25 键对象不存在 6 键 | 31 键三路径矩阵；`_test_organic_shape_memory` H/I、`_test_early_pullback_hold_refined_factors` C1、`_test_mm_shape_monitor` E5 |
| `fa-t4g-defer-order-001` | 随机 tick 流 direct vs defer（同链序/逆序/交错 apply）；events 逐条投影；EPR pending 乱序；market memo quirk；mmShape/organic 同 ts 两段重评 | 31 键；明确允许差异清单（§2.5：mmShape/organic/EPR wave/market 钱包三键按事件序列录制，不承诺中间 emit 等价）；终态同 now 一致项 |
| `fa-t4g-random-001..N` | 确定性 PRNG 200–500 tick：随机 direct/defer+乱序、chainLate/outlier/尘/缺 block/li、随机 factorParams（`marketCohortWinMs/marketMatureMs/marketMinCohort/minPriceUpdateBnb/substantialTickBnb/...`）、随机 `setMarketFeedEnabled` 开关、跨 dip -12/15s/60s、mmShape 各线、organic 各线、EPR 180s/峰/低、postPeak 600s、market 分钟/槽/TTL 边界 | 每检查点 31 键投影；参考实现（dip/EPR/市场独立暴力实现）逐值；随机选值避开浮点十进制 tie，或按 §9.5 比较规则 |
| `fa-t4g-prune-001` | prune 删 state 后复流：`_secVol`/EPR/dip/mmShape/organic 从空态起（无跨 prune 残留）；market registry 复活不重计（write-once）+ FIFO 老票裁剪 | state 清空；`getMarketRegistrySize`；`_test_mm_shakeout_reclaim` A4、`_test_organic_shape_memory` A1、`_test_early_pullback_hold_refined_factors` E1 语义 |
| `fa-large-t4g-001`（可选，182） | 历史窗口 1–2 token 全量 tick（直推+乱序 wallet） | 31 键检查点；大文件不入 git，登记 `fixture-index.json` |

### 9.3 现有 JS 测试锚（行为重放清单 / 基线红标注）

> 均在 `test/`，零 DB 零网络；本机 2026-12-24 逐文件实跑。源码锁（正则/字符串）改 Rust 结构/行为断言，不照搬字符串。

| 测试文件 | T4g 段 / 关键断言 | 实跑结果（pass/fail）与备注 |
|---|---|---|
| `_test_mm_shakeout_reclaim.cjs` | **A1–A4**：FA dip/shakeout 状态机（触发未收复 / 收复→回落 / 60s hold 与 5min window 过期 / subset 逐键对拍+FactorBuilder 透传）；B/C 注册表/候选类型/卖腿 | **11 通过 0 失败**；A1–A4 全行为重放；B/C 归 M3/注册表 |
| `_test_mm_shape_monitor.cjs` | **A–E**：mm-shape-monitor 纯函数宽松/严格真值表与边界、FA 状态机 D1–D11（锁存/恢复/缺证据/单调/同刻）、E1–E5 发射（getFactorKeys/完整推进/4s 读/neededKeys 只读）；**F** 案源帧（ZSHEEP 12:32:48 alive → 12:32:49 curVs=68.11 锁存 → 5s 线）；G 门层 famous 豁免（M3） | **97 通过 0 失败**；A–F 全行为重放；G 归 M3 |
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
| `_test_backtest_trigger_factor_subset.cjs` | B4 含 `markeNewbornCount1h`/`postPeakLiqPct` 等键逐键 Object.is；D mayTrigger | **18 通过 0 失败**；子集/cheap 归 T4i；T4g 确保 helper 可共享 |
| `_test_tiny_buy_crowd_arm.cjs`（plan 列，关联） | 主要 T4b；本片无 T4g 状态机断言 | **38 通过 0 失败**；不纳入 T4g 行为重放（`buyTickBnb` 归 T4b） |

**基线陈旧红汇总**（务必在验收报告区分实现缺陷与基线漂移）：
1. `_test_mm_burst_then_dry_arm.cjs`：10 失败 = 注册表/门臂版本锁（A6/C2/C3/C4/D4/D8/D9/D12/E1/F1）；**B1–B8（T4g postPeakLiqPct FA 口径）全绿**；
2. `_test_market_newborn_hot_arm.cjs`：3 失败 = 注册表/FP 版本锁（B1/C1/C2）；A1/A2/B2–B6/C3 绿；
3. 其它 T4g 相关测试全绿（见上表）。若运行全量 `test/_test_*.cjs` 还会遇 plan 已有其它切片基线红（如 `_test_activity_window_factors` H1、`_test_fa_early_trades_factors` F5 等，见 QA T4b 报告），与 T4g 无关。

### 9.4 Rust 模块结构建议（`richer-fa`，扁平模块；与 T4a/T4b/T4c 兼容）

> 现有 `rust/crates/richer-fa/src/{lib,config,state,shared,types,util,encode,lifecycle,prefilter,flap_p0,process_tick,wallet,factor_map}.rs`；`state.rs` 已预留 T4g 字段占位（§3.1），`shared.rs` 有 `MarketRegimePlaceholder`。T4g 不新建 `TokenState`、不复制常量/算法。

```
src/
  dip.rs               # DipHighPoint/DipState/ShakeoutState；update_dip_state(state,ts,price_bnb)
                       #   read：dip_factors(state, now) -> DipFactorVals{dip_active,dip_pre_high_mcap,...}
  mm_shape.rs          # is_mm_shape_alive_loose/strict + 常量；note_mm_shape_state(strict:bool)、
                       #   mm_shape_broken_sec_at(strict:bool)；6 键三态
  organic.rs           # is_organic_shape_matched + ORGANIC_SHAPE_DEPENDENCY_KEYS + note_organic_shape_state
  epr.rs               # EprChainKey/EprDequePoint/EprHeapEntry；chain_key/cmp/heap_push/pop/sync_wave_members/
                       #   tick_key/on_price_row/on_wallet_row/early_pullback_hold_factors
  post_peak.rs         # post_peak_liq_pct_of(sec_vol)；accumulate_sec_vol / accumulate_post_peak_buy；
                       #   post_peak_factors(state, need_post_peak_liq)
  market.rs            # MarketRegime/MarketRec/MarketFlowSlot/Snapshot；register_birth/bucket/note_wallet/
                       #   on_tick/on_wallet_tick/get_market_snapshot(now,fp)/compute_market_snapshot
  t4g_factors.rs       # 31 键发射编排 + needed/slow/subset 分支（_need/_needAny 视图）；与 factor_map 协作
  tests/fa_t4g_*.rs    # 单测 + fixture 驱动（dip/mm_shape/organic/epr/post_peak/market/neededkeys/defer/random）
```
- **既有文件修改点**：
  - `state.rs`：按 §3.1 替换 `_sec_vol: Vec<Option<f64>>`、`_dip_high_deque: Vec<DipHighPoint>`、`_dip_state: Option<DipState>`、`_dip_last_trigger_ts: Option<f64>`、`_shakeout_state: Option<ShakeoutState>`、`_mm_shape_*: Option<f64>`、`_organic_shape_*: Option<f64>`、EPR 强类型（`EprChainKey`/`EprDequePoint`/`EprHeapEntry`、`IndexMap`/`IndexSet`）；字段名保持 snake 对应；初值与 `_create_empty_state` 逐项一致（§3.1）。
  - `shared.rs`：把 `MarketRegimePlaceholder` 替换为强类型 `MarketRegime`（`started_at: Option<f64>`, `registry: IndexMap<String, MarketRec>`, `fifo: Vec<String>`, `ring_flow: [MarketFlowSlot; 11]` 或 Vec, `snap_minute: Option<f64>`, `snap: Option<MarketSnapshot>`）；`set_market_feed_enabled` 保持现有语义（on && none 才建；off 清 None）；`reset_shared` 复位 feed/regime。
  - `config.rs`：已有 `market_cohort_win_ms/market_mature_ms/market_min_cohort`（默认 2400000/600000/30）直接使用；T4g 其它常量（dip/postPeak/market/EPR/organic/mmShape/monitor 线）为模块常量，**不得做成 factorParams**。
  - `process_tick.rs`：按 §3.3(1)(5)(8)(9)(11-L2863)(12)(15) 插入 T4g 钩子；注意 T4b/T4c 写点已定顺序（§6.1）；`_postPeakReset` 由 T4c 峰链返回 bool 传给 L3090 块；emit 调 `_build_factor_map`（完整推进 mmShape/organic）。
  - `wallet.rs`：`apply_wallet_aggregation` 顶部调 `epr_on_wallet_row`（`vars.epr_data_plane`）；`apply_wallet_tick` 中市场钱包 tick（L4395）与 EPR pending 出队（L4397–4408）在 wallet agg 前；deferred 语义保留。
  - `factor_map.rs`：入口计算 `_needed_keys`（organic 依赖并集）与 `_need/_need_any` 视图；在字面量前算 `_mkt`/postPeak 标量/dip 标量/EPR 5 键；字面量发射 T4g 键；尾部 `mm_shape` note/read 与 `organic` note/read（含 `_needOrganicShape` 门控）；导出 `_build_subset_factor_map` 的 T4g 分支（市场/dip/EPR/organic；mmShape/postPeak 不在 fast list）。**注意 JS 字面量/热路径无对象展开**；Rust 侧对应避免每 tick 动态分配/克隆全表（T4i/benchmark）。
  - `lib.rs`：`FactorAggregator` 增加 `set_market_feed_enabled/is_market_feed_enabled/get_market_registry_size/compute_market_snapshot` 公开方法（JS 为 static，Rust 收在 `Arc<Mutex<SharedFaState>>` 方法上；T4a `lib.rs:150` 已有 `set_market_feed_enabled` 静态 helper，补其余）；导出 T4g 类型/常量供测试（`post_peak_liq_pct_of`、`is_organic_shape_matched`、`is_mm_shape_alive_loose/strict`、`ORGANIC_SHAPE_DEPENDENCY_KEYS`）。
  - `types.rs`：`T4G_KEYS` 31 键常量（顺序=§1.1）与 sha 常量；`FactorValue` 仍只需 Number/Null（T4g 无 string/bool 输出键）。
- **Cargo 依赖**：不新增（`richer-core` + serde/serde_json；已有 indexmap）；禁止 DB/网络/异步/系统时钟 crate（`compute_market_snapshot` 必传 now；禁止 `SystemTime::now`）。
- **数值**：全部 f64；`round1/2/4` 用 `richer_core::jsnum::to_fixed` + `parse_float`；`Math.round`（organic）用 `jsnum::round`；`market*` 原始 f64。**禁止 `format!`/`f64::round()` 替代**。
- **集合**：`IndexMap/IndexSet` 承载 Map/Set 插入序（`registry`、`ringFlow[].w`、`_eprPendingWallet/_eprWalletNet/_eprWalletFirstBuyKey/_eprWaveMembers`）；`_dipHighDeque/_eprRelDeque/_eprPendingHeap` 为 Vec 保序；`_eprRelDeque` 前端淘汰用 VecDeque 或下标游标但**可观察状态 (`getTokenState`) 必须与 JS 数组内容/顺序一致**（建议 `VecDeque` 序列化按顺序导出，pop_front 与 JS shift 等价；`_dipHighDeque` 同）。

### 9.5 验收清单（T4g）

1. `cargo test -p richer-fa` 全绿、零警告；零 DB/零网络；无 `SystemTime::now()`；数值输出无 `format!`/`f64::round()` 替代 `jsnum`。
2. **键数/哈希**：§1.1 31 键 sha 复核 `90bbeb6b5eab24a41cab49a43eddf0119caa22f1c1d7a51f4ed45b1898e39fbf`；空态完整 build 31 键全在场（7 个 0 + 24 个 null 精确集合 §7.1）；成熟态 fixture 31 键全在场；`get_factor_keys`（空实例 feed off，T4a+b+c+g 已落时 231 键排序 `$jsSet`，JS oracle 记录 490/sha）；`getFactorKeys` 探针副作用不回退。
3. **JS↔Rust 对拍**：§9.2 全部 fixture 经 `compare.cjs` PASS（编码 §9.1；非浮点逐位、浮点 ≤1e-9、rounded 键精确十进制、缺失≠null、events 逐条全字段）；`fa-t4g-default-001`、`fa-t4g-random-*` 全投影通过；`fa-t4g-defer-order-001` 按 §2.5 允许差异清单逐条对拍（非「全键直推≡defer」的错误断言）。
4. **现有 JS 行为 oracle 重放**：§9.3 表中 T4g 行为段全部通过（`_test_mm_shakeout_reclaim` A、`_test_mm_shape_monitor` A–F、`_test_mm_strong_shape_lost` B/C、`_test_organic_shape_memory` A–L、`_test_early_pullback_hold_refined_factors` A–F、`_test_mm_post_peak_dry_arm` A/D、`_test_mm_post_peak_small_buy_dominant_arm` B、`_test_mm_burst_then_dry_arm` B1–B8、`_test_market_regime` S0–S10、`_test_t429_momentum_types` E1）；基线红测试（`_test_mm_burst_then_dry_arm` 10 项、`_test_market_newborn_hot_arm` 3 项）只重放其 T4g 绿段，红项归 M3/注册表且已注明。
5. **dip 专项**：15s 窗严格 >、事件 15s 严格 >（读点+写点）、60s 冷却严格 >、-12 恰线、shoekout 收复/回落/60s hold（含恰 holdUntil）/5min 严格 >、trough/rebound、`totalSupply=0` null、now 非有限读点保留事件 quirk、读点不修改 state、subset 逐键 Object.is。
6. **mmShape 专项**：宽松/严格 6 键三态（缺失/NaN/Inf/字符串→null；各线恰线 alive；curVs 下沿）；锁存/持续不重置/恢复清零/缺证据清零/now 回退跳过/同 now 重评 last-wins/非有限 now 不动；`toFixed(1)` 349/350/250/70050ms 实测值；完整推进 vs `neededKeys` 只读 vs subset（走 slow）；两状态机字段独立；defer 同 ts 两段重评。
7. **organic 专项**：14 子句/12 键逐边界（含 `firstBlockBuySupplyPct<25` 严格）；null/缺/非有限→false；latch 只写最近匹配、永不清、单调水位（now<lastEval 不推进不倒退；now==允许；非有限 now 不改状态/返回 null）；`Math.round` 舍入 1.005/5.655；完整恒推进、neededKeys 含/不含本键（并入 12 依赖并发射 vs 缺席零状态）、subset 物化 12 依赖并返回 requested∪deps 逐键 Object.is、cheap 预筛推进一致；defer/乱序/混时钟。
8. **EPR 专项**：chainKey/keyCmp/tickKey 逐字（含混合链坐标回退 ts/seq、null 比较、tx 空串回落、bn/li=0 合法、非数值串）；堆 push/pop 同算法 + 物理顺序；数据面/可靠价判定矩阵（price_outlier true/false/缺、非可靠、尘 0.001/0.0005、price0、chainLate）；deque 180s 严格边界/并列最低取最晚/并列峰保留最早/相等高不刷新/相等低不重置；upLegNet 区间与 round4（含负）；pending defer 乱序 apply/heap 晋升/惰性跳过/重复 tickKey 去重；walletNet 仅数据面买/卖（token>0）；wave 分子分母/候选边界/晋升时 net>0/部分卖不降/清仓降/pendingCount>0 null/集合空 null/0 值；`postPeakLowAgeSec` asOf 无新 tick 走钟/负差值 clamp 0；prune 复流重置。
9. **postPeak 专项**：`_secVol` 写入条件/稀疏/负 sec/>600/买卖/尘/outlier/chainLate/首 tick；`postPeakLiqPctOf` 全边界（§7.2）+ 稀疏洞；`postPeakBuy*` 条件逐项（首峰不计/新峰清零/peak tick 不计/chainLate 排除/等价位计/非可靠与尘计/600s 恰线/小单 0.08/0.1 恰线）；两份额 null 规则（Bnb 双守卫 vs Cnt 单守卫）；round4/round2；与 T4c reset 信号契约（reset 同 tick 排除）；defer 直推一致。
10. **市场专项**：`setMarketFeedEnabled` 三态（off/on 新建/on 幂等）；registry 注册门（birth>0、40m 恰/41m、负龄、prune 复活不重计、首 tick feed off 不补注册）；FIFO 65m 恰/65m+1 写时裁剪；分钟桶（同分钟累加、新分钟清零、旧分钟同槽 null、窗内旧分钟累加、窗外旧分钟忽略）；钱包 mask（买1/卖2/双3/大小写/跨槽并集）；快照全字段（newborn 60m 恰、cohort 10m/40m 恰、rocket 100 恰且 peakRelPct 初 null quirk、death 540s 恰、flowBsRatio 1 恰、avg/bpw 分母 null、cohort<min null、minCohort 覆盖）；memo 同分钟冻结/下分钟解冻/分钟回退重算/跨实例同对象；defer 价格段 vs wallet 段 + 同分钟 emit memo 冻结 quirk；`lastTs` 无 max 回拨 quirk；computeMarketSnapshot 缺省 now（JS）与 Rust 显式；14 键映射+raw 无 round。
11. **neededKeys/subset 矩阵**：25 fast 键在 subset 路径逐键 Object.is（含 organic 12 依赖物化）；6 非 fast 键回落 slow；slow/dip/EPR/market 组内 `_needAny` 全量/占位规则；mmShape slow 不推进；organic slow 依赖并集；full/neededKeys=null 恒 31 键；`getFactorKeys` 空实例 490/sha；`_SUBSET_FAST_KEY_LIST`/`_TRIGGER_CHEAP_KEY_LIST` 成员断言（25/11）。
12. **反例/边界 fuzz**：dip 队列同价/乱序；organic 各线 f64 边界与 `Math.round`；EPR 200 组随机序列 vs 独立暴力参考（同 `_test_early_pullback_hold_refined_factors` B）；市场随机分钟跨环/TTL/多实例；postPeak 稀疏秒/峰并列；defer 乱序（EPR 收敛、market memo、mmShape/organic 同 ts）；NaN/Infinity/`-0` 编码。
13. **停用/默认**：feed off 14 键全 null；feed on 无 tick 精确 0/null 组合；无叙事/GMGN/cheat 注入需求；`_secVol` 稀疏编码与 state 白名单完整。
14. **记录/台账**：新发现古怪行为回填本 spec §9.6 与 `docs/rust-migration/divergence.json`；Lead 按 `crate-dependency-adjudication.md` §6 同步 `ledger.json`/`test-matrix.json`（本 spec 不改 JSON；建议补注 `_test_mm_early_organic_absorption` 与 `_test_mm_late_type`/`_test_epr_absorption*` 的实际归属说明）。

### 9.6 OPEN-QUESTIONS（默认按 Lead 默认「严格逐位复刻 JS」落定；会改变业务语义或跨 crate 边界由 Lead/用户裁定）

| # | 问题 | JS 事实（含实测） | 默认裁定（严格复刻） | 需 Lead/用户确认点 |
|---|---|---|---|---|
| Q1 | 市场 `_marketRegime` 进程级单例生命周期 | 模块级变量，跨 FA 实例/跨实验共享；`set(false)` 清；`set(true)` 已开时不重置；T4a/T4b/T4c 无关；测试靠 off/on 隔离 | Rust 保留 `SharedFaState` 单例 + 显式 reset；`newFa` 共享；fixture 每例 off/on 或 `resetShared` 清 | Lead 确认是否允许改为每实例注入上下文（plan §11 Q1）；M1 对拍必须复现跨实例共享（`_test_market_regime` S1/S9） |
| Q2 | `mm-shape-monitor` 归属与迁移面 | FA 只 require `isMmShapeAliveLoose/Strict`；文件另含 `MM_SHAPE_BROKEN_MIN_SEC/MM_SHAPE_EXEMPT_BUY_TYPES/isMmShapeExemptBuyType/isMmDownsideExitLeg`（依赖 `market-maker-types`），由卖侧/门层消费 | T4g 在 `richer-fa` 内迁两谓词+常量（零依赖）；其余函数与清单归 M3/`richer-analysis`（同文件可拆） | Lead 定 crate 边界（plan §11 Q8）：若要求整文件迁 `richer-core` 可改，但 FA 接口不变；`isMmDownsideExitLeg` 的 `conditionText`/`condition` 解析属策略层 |
| Q3 | `getFactorKeys()` 探针是否纯函数化 | JS 用 `_createEmptyState` + `_buildFactorMap(probe, Date.now())`，会执行 mmShape/organic note（空 state 下 mmShape factors 有 0/缺失 → alive null 清 null；organic 不匹配），并可能触发 `_getMarketSnapshot`（feed on 写 memo） | 首选：`get_factor_keys` 纯函数返回 490 键集（与 JS 逐键相同），无模型侧副作用；对拍 `getFactorKeys` 探针副作用（preFilter 23 键+skipped；feed on memo）按 T4a §2.5 单独用例复刻 | Lead 确认允许纯函数化（plan Q12）或必须复刻探针副作用（含 memo、skipped 计数） |
| Q4 | `_secVol`/postPeak 跨 prune 与重启重置 | state 删除即 `_secVol=[]`、`firstTickAt` 重置；无实例级保留；`_test_early_pullback_hold_refined_factors` E1 已锁 EPR prune 重置；postPeak/secVol 无跨 prune 保留测试但代码如此 | 严格复刻（state 内；prune/复流/重启从零起；买点因子短窗语义接受） | 若未来要求跨 prune 保留则业务语义变更，需用户裁定；默认不改 |
| Q5 | 市场分钟桶 memo 冻结含 defer wallet 滞后 | 实测：defer 价格段 emit 首次调用 `_getMarketSnapshot` 冻结该分钟；同分钟 `applyWalletTick` emit 与 `buildFactorMap` 的 `marketActiveWallets/Buyers/Sellers` 仍为 0，直到下一分钟才可见钱包（§7.7） | 严格复刻此冻结（不改成实时失效 memo）；fixture 单列该 quirk（`fa-t4g-market-001`/`fa-t4g-defer-order-001`） | 是否视为缺陷（改 memo 失效条件/将钱包补计放价格段）属业务语义变更，须用户裁定；**未经裁定不得顺手修** |
| Q6 | `_marketOnTick` 的 `rec.lastTs = ts` 无 Math.max 回拨 + 旧行影响 death | 源代码无条件覆盖；旧块/旧分钟 tick 若通过 `_marketOnTick`（即使 bucket 被 `_marketBucket` 丢弃）仍改 `lastTs`；`deathRate30m` 依赖 | 严格复刻（不改成 max）；fixture 记录该边界 | 是否应改为 `Math.max` 属语义变更，默认不改 |
| Q7 | EPR `_eprKeyCmp` 混合链坐标回退 ts/seq | `ac && bc` 才用 bn/li；否则 ts/seq；实测 K2(bn9,ts200) vs K3(null,ts150) → 50（按 ts） | 严格复刻比较函数（含 null 规则） | 无（若 Lead 质疑应为「有链坐标优先」须用户裁定；与 JS 行为不同需改 JS 才一致） |
| Q8 | EPR `_eprTickKey` 重复 key 去重与 pending 计数 | 同 key 重复数据面行只登记一次（不增 count）；两次 applyWalletTick 仅第一次命中；无测试覆盖 | 严格复刻（fixture 单列重复 tx_hash/log_index 用例） | 是否应每次数据面行都 pending（队列）属语义变更，默认不改 |
| Q9 | `postPeakLiqPct` 的「峰」=逐秒成交额最大秒 vs `postPeakBuy*` 的「峰」=可靠价全时峰 | 两个口径独立（`postPeakLiqPctOf(_secVol)` 自己找 argmax；`_postPeakBuy*` 由 T4c `_relHighestPriceBnb` 重置）；实测 §7.6 中 `postPeakLiqPct=40` 含新峰秒 sec6=0.3 | 严格复刻双口径（勿合并） | 无 |
| Q10 | `dip` 读点对 now 非有限/早于 trig 的容忍 | `finite(now) && now-trig>15000` 才过期 → 非有限 now 视为活跃；`now<trig`（历史 as-of）也活跃；读点不改 state | 严格复刻；fixture 覆盖非有限 now 与 as-of 早于 trig | 无（若认为非有限 now 应 fail-closed 属语义变更） |
| Q11 | `mmShape`/`organic` 状态推进属 build 副作用 | `_buildFactorMap` 完整路径改 state；`buildFactorMap` 公共 API 文档称「不推进」但实际推进；慢路径不推进 mmShape；subset 仅推进 organic | 区分「可推进（完整/emit）」与「只读（neededKeys 慢路径 mmShape；subset 其它）」；Rust 在 `build_factor_map(mode)` 显式参数 | Lead 确认 Rust 是否把副作用推进与纯读拆接口（T4a Q12/T4i） |
| Q12 | `secVol` 稀疏编码 & `_eprPendingHeap` 物理序 | JS 稀疏数组洞 vs null 在因子逻辑等价；heap 数组物理序由 push/pop 实现决定 | 采用 `Vec<Option<f64>>`；heap 按 JS 算法同序（push/pop 相同交换）；state 编码洞→null 或新增 `$jsSparseArray`（推荐后者）；heap 比较语义可先按内容比较，若物理序不同需 Lead 裁决（建议同一算法确保同序） | codec 是否扩展 `$jsSparseArray`；heap 是否要求物理序一致或仅语义一致 |
| Q13 | `market` factor 键与策略红线 | 源码注释：任何交易策略 condition 不得引用 market*（audit 报错）；但 FP 臂/门层可以读因子表；矩阵包含 14 键 | 逐键照常输出/对拍；Rust 不额外拦截（由 M3 审计器负责） | Lead 确认 M3 `audit-strategy-factor-keys` 迁移口径（本片不涉及） |
| Q14 | `_test_mm_late_type` / `_test_epr_absorption*` 测试归属 | 实跑：这两族主要是策略/注册表/臂条件（factor 帧输入），FA 状态机主锚在 `_test_mm_shakeout_reclaim` A / `_test_early_pullback_hold_refined_factors` A–G；plan §6 T4g 测试清单把它们列为 T4g 测试 | T4g 验收以 §9.3 行为锚表为准；不把这些 M3/注册表测试作为 T4g 实现重放（仅保证键值公式 fixture 覆盖） | Lead/PM 确认不重放范围并同步 `test-matrix.json` |

---

## 10. 关联文件（绝对路径）

- 上游计划：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`
- 前序 spec：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`、`M1-T4b-spec.md`、`M1-T4c-spec.md`
- QA 预审标准：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-T4b.md`
- 依赖裁定：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md`
- 目标 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`
- 依赖 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/mm-shape-monitor.js`（两谓词；其余函数 M3）、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/market-maker-types.js`（仅 monitor 其余函数使用）
- 现有 Rust（T4a）：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-fa/src/{lib,config,state,shared,types,util,encode,lifecycle,prefilter,flap_p0,process_tick,wallet,factor_map}.rs`；`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-core/src/{jsnum.rs,fa_pure_monitors.rs}`
- 现有 fixture harness：`/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/fa-t4a-fixture-harness.cjs`、`core-fixture-codec.cjs`、`compare.cjs`
- 测试锚（T4g）：`/Users/nobody1/Desktop/Codes/richer-js/test/_test_mm_shakeout_reclaim.cjs`、`_test_mm_shape_monitor.cjs`、`_test_mm_strong_shape_lost.cjs`、`_test_organic_shape_memory.cjs`、`_test_mm_early_organic_absorption.cjs`、`_test_early_pullback_hold_refined_factors.cjs`、`_test_early_pullback_hold_refined.cjs`、`_test_mm_post_peak_dry_arm.cjs`、`_test_mm_post_peak_small_buy_dominant_arm.cjs`、`_test_mm_burst_then_dry_arm.cjs`（B1–B8 绿；10 项基线红）、`_test_market_regime.cjs`、`_test_market_newborn_hot_arm.cjs`（A1/A2/B2–B6 绿；3 项基线红）、`_test_t429_momentum_types.cjs`、`_test_mm_late_type.cjs`、`_test_epr_absorption.cjs`、`_test_epr_absorption_arms.cjs`、`_test_epr_absorption_combo.cjs`、`_test_fourmeme_fa_factors.cjs`、`_test_backtest_trigger_factor_subset.cjs`、`_test_tiny_buy_crowd_arm.cjs`
- 台账同步清单：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md` §6（Lead/PM 执行，本 spec 不改 JSON）
