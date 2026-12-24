# richer-fa / FourMemeFactorAggregator 迁移规格与切片计划（M1-T4 前期）

- 任务：M1-T4（richer-fa 全量因子键，覆盖 `pointtype-arm-matrix.json` 490 键）
- 语义基线：`093732b3`（`rust-migration-base-20261224`）
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 JS 文件：`src/services/FourMemeFactorAggregator.js`（12,349 行；导出单一类 `FourMemeFactorAggregator extends EventEmitter`）
- 矩阵单一真相源：`docs/rust-migration/pointtype-arm-matrix.json`
  - `factorKeys.count = 490`，实测 `new FourMemeFactorAggregator(...).getFactorKeys()` 输出与 `factorKeys.keys` **逐键相等**（无多无少，2026-12-24 本地核对）。
  - `activeCounts = { pointTypesTotal: 29, pointTypesActive: 11, pointTypesInactive: 18, sellPointTypesTotal: 7, sellPointTypesActive: 7 }`
  - `gateArms.count = 119`；`sellPolicyValueDomain` 6 维；`marketMakerBuyTypes.length = 13`
- 迁移红线：不改任何策略语义；`active:false` / 抽屉观察键 / 停用服务投影键均须**逐键迁移**（默认值/空值也须对拍）；歧义处正文标 `OPEN-QUESTION`。
- 修订轮次：**r2（2026-12-24）** — 依据 `docs/rust-migration/gates/qa-m1-spec-review-T4b.md`（B1–B6 与勘误）修订：T4b 跨切片写点归属（`_relPriceTrend` push/prune、动量纯函数、块收盘/涨跌链）与 JS 交错序同步到 §4.F1/§4.F2/§6（T4b/T4c/T4e）；490 键清单与各切片 sha 不变。

---

## 1. 输入/输出契约

### 1.1 构造与配置

```js
new FourMemeFactorAggregator(config = {}, logger = null)
```

- `config.fourmemeWs` 段：`maxTrackedTokens`（缺省 300）；`factorParams`（浅合并覆盖 `FACTOR_PARAM_DEFAULTS`）。
- `config.maintainClassifierTracks !== false`：`true`（缺省）= 维护 OPB 分类器轨迹（`_clsTicks`、`_lastBigTickAt`、`_relHighestPriceUsd`、`afterFirst9s` 族）；`false` 跳过（回测性能开关）。注意 `debug` 消费者只剩 `OnlineProfileBuilder`，但 `maintainClassifierTracks:false` 的**跳过量**须逐项一致。
- `config.ignoreLaunchPriceBnb === true`：恒回落平台常量、不跑 flap 惰性 P₀ 拟合（A/B 对照用）。
- `config.flapP0CachePath`：可选 SHA1 缓存文件路径；只是提速、不改输出（缓存键 `flap-fit-v1|len|trade_type,bnb,token,price|...`；写失败只 warn）。
- 注入的重叠配置：`setSubstantialTickBnb(v)`、`setBurstCrewRingEnabled(v)`、`setPreFilter(ranges)`、`setFreshWalletProfiles(Map)`；构造器自动 `setSubstantialTickBnb(_fp.substantialTickBnb)`。
- 外部注入通道（全为模块级静态 Map）：`setNarrativeFactors` / `setAccountHealthFactors` / `setGmgnEntryFactors` / `setCheatFactors` / `setFactorPreBuyFactors` / `markCheatGateEvaluated` + 对应 `get*`/`clear*`。

### 1.2 `FACTOR_PARAM_DEFAULTS`（JS 793–940 逐字，Rust 必须带成配置文件/结构默认）

| 参数 | 缺省 | 参数 | 缺省 |
|---|---:|---|---:|
| minPriceUpdateBnb | 0.002 | firstBlockWindowMs | 3000 |
| trendWindowMs | 30000 | trendMinReliableTicks | 5 |
| trendAbsMinTicks | 3 | crashSpeedWindowMs | 10000 |
| crashSpeedMinDtMs | 3000 | flexFallSwingPct | 8 |
| bigHolderMinCumBuyBnb | 1.0 | secRsiMaxBars | 60 |
| marketCohortWinMs | 2,400,000 | marketMatureMs | 600,000 |
| marketMinCohort | 30 | clsFirstWindowMs | 9000 |
| clsBigTickBnb | 0.05 | clsTicksWindowMs | 60000 |
| clsTicksMaxPerToken | 1500 | smartBotMinBuyBnb | 0.02 |
| graduationAnchorBnb | 72 | graduationFundsBnb | 15.99808481559237 |
| graduationBuyKeep | 0.98 | graduationSellTake | 1.0204 |
| bar5mRsiMaxBars | 30 | riseMinTicks | 8 |
| riseMinElapsedMin | 0.1 | activityWinMs | 10000 |
| activityWinLongMs | 360000 | machineFlowWinMs | 180000 |
| machineFlowMarginMs | 60000 | famousBigBuyBnb | 0.09 |
| bigBuyerCohortMinBnb | 0.19 | famousSellWinMs | 60000 |
| smartBigBuyBnb | 0.02 | smartSellWinMs | 60000 |
| smartUnwindBigPosBnb | 0.1 | inflowMinFirstBnb | 0.05 |
| inflowWindowMs | 600000 | inflowPriceTol | 0.02 |
| inflowMaxChainBnb | 5 | inflowReadyHoldMs | 60000 |
| inflowMirrorAmtTol | 0.01 | inflowPresenceMinRatio | 0 |
| netBuyWinBlocks | 20 | netBuyWinTrades | 20 |
| bundlePumpMinWallets | 5 | holderDustBnb | 0.015 |
| netBuyWinLongTrades | 100 | bundleWinMs | 10000 |
| slowDevAvgWinMs | 300000 | earlyUniformDustBnb | 0.01 |
| launchBundleWinMs | 90000 | quietThresholdMs | 60000 |
| substantialTickBnb | 0.01 | firstBigBuyerMinBnb | 0.3 |
| quietExitActiveWinMs | 600000 | quietExitTailWinMs | 180000 |

模块常量（非 factorParams，调线即改代码）：`SERIES_BUCKET_SEC=10`、`SERIES_MAX_POINTS=8`、`HOLDER_SERIES_MAX_POINTS=8`、`HOLDER_TREND_SKIP_SLOTS=4`、`CHG_TREND_WINDOW_MS=65000`、`CHG_LONG_TREND_WINDOW_MS=300000`、`TREND_SWING_PCT=5`、`FALL_DUMP_WINDOW_MS=3000`、`MAX_DROP_WINDOW_MS=10000`、`WASH_TICK_MIN_BNB=0.02`、`OUTLIER_RATIO=1000`、`RATE_WINDOW_MS=300000`、`TRADED_BLOCK_KEEP=40`/`PRUNE_AT=60`、`TRADED_BLK_WIN30S_MS`/`60S`、`BUY_BLOCK_WIN_N=32`、`TREND_CONC_BUCKET_SEC=10`、`TREND_CONC_MIN_LEG_RISE_PCT=5`、`RISE_LEG_TAIL_WINDOW_MS=3000`、`TREND_SWITCH_WIN_SEC=300`、`ACT_DENSITY_MIN_BNB=0.05`、`SPLIT_BUY_MIN_N=3`、`POST_PEAK_LIQ_MAX_SEC=600`、`POST_PEAK_SMALL_BUY_BNB_LINE=0.08`、`POST_PEAK_SMALL_BUY_CNT_LINE=0.1`、`TINY_BUY_CROWD_WIN_MS=60000`/`DUST=0.0029`/`TINY=0.049`、`DIP_WINDOW_MS=15000`/`EPISODE=15000`/`COOLDOWN=60000`/`TRIGGER=-12`、`SHAKEOUT_RECLAIM_WINDOW_MS=300000`/`HOLD=60000`、`EQUAL_BUNDLE_EXIT_MIN_WALLETS=8`、`BUNDLE_PUMP_MIN_WALLETS=5`/`MIN_TOTAL_BNB=0.2`、`BUNDLE_PUMP_BLOCK_KEEP=256`/`CLUSTER_TS_KEEP=64`、`MICRO_BUNDLE_MIN_WALLETS=6`/`MAX_MEDIAN_BNB=0.08`、`SMALL_BUNDLE_BLOCK_MIN_WALLETS=5`/`MAX_AVG_BNB=0.2`、`BUY_AMOUNT_CORE_DUST_BNB=0.01`/`HALF_MEDIAN=0.5`、`FIRST_BLOCK_BUYER_MIN_BNB=0.1`/`WINDOW_MS=3000`、`MM_NO_BUY_EXIT={5000,8000,0.02}`、`SB_EQ_BNB_PAIR_BAND_LN=1e-6`/`KEEP_BLOCKS=16`/`POST_FILL_WASH_MIN_PAIRS=3`/`MAX_PROFIT_PCT=5`、`POST_FILL_RT_WAVE_MIN_COUNT=4`/`WINDOW_MS=10000`/`MAX_PROFIT_PCT=5`、`LAUNCH_FIRST_WAVE_MS=2000`、`LAUNCH_BUNDLE_WAVE_MIN_WALLETS=5`、`_LAUNCH_MAX_WALLETS=5000`、`FIRST_BIG_BUY_BLOCK_MIN_BNB_05=0.5`/`08=0.8`、`MARKET_*`（见 §5.F9）、`ALMOST_LAUNCH_PCT=10`、`BURST_STALL_GAP_MS=30000`、`LONG_TICK_GAP_RECORD_MIN_SEC=300`、`TICK_GAP_AFTER_EARLY_TRADES=20`、`BLOCK_RISE_RECENT_WINDOW_MS=30000`、`RING...`。

### 1.3 核心 API 契约

| 方法（行号） | 输入 | 输出 | 关键语义/副作用 |
|---|---|---|---|
| `registerToken(tokenAddress, info)` (1591–1643) | `{createdAtMs?, totalSupply?, name?, symbol?, creatorAddress?, createTxHash?, platform?, launchPriceBnb?, graduationThresholdBnb?}` | void | 首次建 state；`createdAtMs` 缺省 `Date.now()`（★时钟注入点）、只允许更早值覆盖；`totalSupply>0` 覆盖；`launchPriceBnb` write-once；`createTxHash` write-once；`_devWallets` 并入 creator（小写）；`platform` write-once；`graduationThresholdBnb` set-once；复流重锚恢复实例级 `_tradedBlockPrices` 引用与 `_tradedBlockCount`。 |
| `processTick(tick, opts = {})` (2444–3282) | tick 字段：`token_address, trade_type('buy'|'sell'), trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, offers, funds_bnb, block_number, timestamp(ms), tx_hash, log_index, platform?, quote_token?, price_outlier?`；`opts.emitFactors !== false`、`opts.deferWallet === true` | `{factors, priceAccepted, priceOutlier}` 或 `null`（缺 token_address/timestamp） | **价格/流量段**：计数、累计、首块、bundle 块登记、当前块、链序水位、outlier/reliable 判定、EPR 价格行、wallet 段（非 defer 内联调用 `_applyWalletAggregation`；defer 时只挂 EPR pending）、价格追踪、可靠价链、单块跌幅/涨幅、峰后买入累计、`_recentTicks`、cls 轨迹、市场截面、quiet/burst 状态机、tick gap、足额水位；最后按 opts 构建/emit `factorsUpdated`。 |
| `applyWalletTick(tick, opts = {})` (4372–4446) | 同上；`tick.price_accepted` 布尔透传（决定 smartBotEligible） | factors / null | 无 state **throw fail-loud**（价格段必须先跑）；市场钱包参与补计；EPR pending 出队；`_applyWalletAggregation(..., deferred:true)`；`_noteSlamEvent`；emit。 |
| `buildFactorMap(tokenAddress, now = Date.now())` (4447–4457) | 地址、as-of 毫秒 | factors / null（无 state） | 完整路径；**含状态推进副作用**（`peakProfitPct` running max、`mmShapeBrokenSec`/严格版 latch、`secSinceOrganicShape` latch、cheat 重检 min 锚、preFilter 计数），见 §4.4。 |
| `buildTriggerFactorMap(tokenAddress, now = Date.now(), neededKeys = null)` (4458–4493) | 地址、as-of、键集/数组/null | factors / null | `neededKeys=null` → 完整构建；否则：未持仓 ∧ 全部键 ∈ `_SUBSET_FAST_KEY_SET` → `shouldSkipTickBuild` 后 `_buildSubsetFactorMap`（**返回对象键集恰为 requested ∪ 12 有机依赖**）；否则回落 `_buildFactorMap(state, now, {neededKeys})`（**返回字面量表，可能含未请求键；未请求昂贵计算置占位/null，且仍走字面量全键**）。 |
| `getFactorKeys()` (2413–2429) | — | `Set<string>` | 用空 state 探针跑 `_buildFactorMap(probe, Date.now())` 后并入显式 23 个 trend/holderTrend 渐进键；当前 = 490 键（=矩阵）。 |
| `getTokenState` / `getTrackedTokens` / `getStats` | — | 内部 state / 地址数组 / 统计 | 供 OPB / 引擎 / 测试读；`getStats` 返回 `_stats` + `trackedTokens`。 |
| `setPreFilter` / `getPreFilterSkipped` / `shouldSkipTickBuild` (4538–4581) | ranges | ... | age 区间并集粗筛；详见 §1.6。 |
| `markBuyFire` / `clearBuyFire` (4594–4628) | firePriceBnb | — | pending peak 单槽：`{peakAnyBnb:max(fire,current),peakAnyAt:null,peakRelBnb:0}`；setBuyState 消费，clearBuyState 不清（消费即清）。 |
| `setBuyState` / `clearBuyState` / `getHolderFactors` / `getOpenPositions` (4837–4956, 5147–5161) | buyState、positionKey | — / position factors | 多仓 Map；最新仓 `_lastPositionKey` 决定顶层持仓因子；详见 §5.F5。 |
| `markBoughtByPointType` / `markEntryActivity` / `markEntryWeakZhuang` / `markLastExitKind` / `markLastExitWeakZhuang` / `markRebought` (4629–4836) | 见各键 | — | 写一次/覆盖写差异与参数校验见源码注释；非法值 no-op。 |
| `setEntryPremise` / `markEntryPremiseFailed` / `getEntryPremise` / `markEntryPremiseChecking` / `releaseEntryPremiseChecking` / `confirmEntryPremise` / `revertEntryAnchors` (4696–4800) | premise 形状 | bool | 覆盖写；空 premise 清；形状非法 no-op；详见 §5.F5。 |
| `setBurstCrewRingEnabled` / `armBurstCooldown` / `getBurstCooldownView` / `clearBurstCooldown` (4503–4536) | t0Ms, ownWallets, cfg | view/null | 依赖 `core/burst-cooldown-exit` 纯函数；详见 §5.F6。 |
| `getSlamNoCoverExit(tokenAddress, nowMs)` (4987–5062) | — | hit/null | 纯读 `_slamRing` 按链上序重放；只认命中在环内最后事件（as-of）。 |
| `getFirstBlockBuyerExit` / `clearFirstBlockBuyerExit` / `getPostFillBuyStats` / `getPostFillWashStats` / `getPostFillRtWaveStats` (5064–5146) | positionKey, nowMs | 事件/统计/null | 硬出口读点；仓位清空随 pos 删除。 |
| `noteGraduation({token, fundsBnb, quoteToken})` (5172–5197) | — | — | 置 `graduated=true`；仅 flap 且 funds>0 时对 `_gradFundsThresholds` 做 quote 键 write-once 学习。 |
| `setLaunchPriceBnb` (1754–1765) | p0Bnb>0 | — | write-once state.launchPriceBnb。 |
| `pruneStaleTokens(maxAgeMs, heldTokens, nowMs)` (5211–5244) | 时钟可注入（缺省 Date.now） | 清理数 | 持仓/held 保护；先按 lastAlive 超龄，再按容量淘汰最久未动；只删 `_states`，实例级 `_lifetimeVolumes`/块链表/块数表跨 prune 保留。 |
| 静态名单加载器 (1806–2402) | roster 文件 / supabase（smart_bot、sniper） | Set/Map | 进程级静态快照，幂等+in-flight promise；`set*ForTest` 直接注名单（测试/对拍要求保留等价注入面）。`loadSmartBotWallets(category)` 查 `wallets` 表 `chain='bsc' AND category=...`（两引擎缺省 `smart_bot`，`config fourmemeWs.factorParams.smartBotCategory` 可覆盖）；`loadSniperWallets` 查 `token_count >= 50`。其余 8 个读 `config/rosters/*.json`。 |

### 1.4 数值/空值/舍入契约

- **数值域**：全部为 JS `double`（IEEE-754）。`price_bnb` 与 `marketCap` 为 BNB 域；`currentPrice` / `highestPrice` / `txVolumeU24h` / `tvl` 为 USD 域（`× lastImpliedBnbUsd`，无汇率为 0）；`age`=分钟、`holdDuration`=秒、`profitPercent` 等=百分比。
- **舍入在键内**：绝大多数键经 `parseFloat(x.toFixed(2|3|4))`、`Math.round(x*10)/10`、`+x.toFixed(4)`、`Number(x.toFixed(1))`、`toPrecision(10)`（`rtAmountKey`）。**Rust 必须复刻 JS double→decimal 字符串的 toFixed 舍入语义**（不是 fmt!("{:.2}") 的 half-even 等价物；JS 对十进制边界有二进制浮点 quirks）。对拍以 `Object.is`/bit-level 为准（浮点容差仅作辅助，不能掩盖 0.01 级尾差）。
- **null vs 缺失**：JS 返回对象字面量内键几乎都显式出现（少数渐进键缺席：trend/holderTrend 渐进键在数据不足时保持 undefined/缺席；`getFactorKeys` 显式补入 23 键）。对拍契约「缺失 ≠ null」：Rust 序列化必须同样省略未设置键（或双方约定统一补 null 须经 QA 基线锁定；本 spec 要求按 JS 形状）。
- **NaN/Infinity**：JS 比较中 `NaN` 比较恒 false；不得把 NaN 序列化为 JSON null 静默。`Math.max`/`Math.min`/`filter` 顺序须保真。`-0` 与 `0`：JSON 序列化为 `0`，但 `Object.is(-0, 0)===false`；对拍比较器数字相等按数值，注意记录 fixture 时用 JSON。
- **舍入函数**：`Math.round`（JS：向 +∞ 取半）与 Rust `f64::round`（向远零取半）不同（负值 `.5` 处不同）——必须实现 JS Math.round 语义。
- **集合/映射顺序**：JS `Map`/`Set` 为插入序；大量聚合遍历（`_walletNetTokens` 求 top20/Σ、`_buyerVolume`、`_blockBuyBboAll`、`_evenBuyBuckets` 并集等）的浮点累加顺序和稳定插入排序 tie-break 依赖插入序。Rust 建模必须用**保序映射/集合**（如 indexmap 语义），否则浮点顺序与 tie-break 会漂移。

### 1.5 时钟注入契约（`Date.now`/墙上时钟）

- 函数参数时钟：`buildFactorMap(token, now)`、`buildTriggerFactorMap(token, now, ...)`、`getHolderFactors(token, posKey, now)`、`getOpenPositions`（内部 Date.now）、`pruneStaleTokens(..., nowMs)`、`getSlamNoCoverExit(token, nowMs)`、`getPostFillRtWaveStats(..., nowMs)`、`setBuyState` 的 `buyTime`/`buySignalAt`、`markEntryActivity(asOfMs)`、`confirmEntryPremise(atMs)`、`markLastExitKind(kind, atMs)`、`registerToken.createdAtMs`、`state.createdAtMs`。**业务周期判定一律只读 `now` 入参**（`_buildFactorMap`/`_activityFactors`/`_trendCognitionFactors`/`_tinyBuyCrowdFactors`/`_famousSellWindowBnb`/`_smartSellWindowBnb`/`_firstBigBuySinceFactors`/`_bundledAvgTradeFactors`/`_bundleClusterFactors`/`_dip` 读点/latch 守卫等）。Rust 接口签名必须显式接 `now_ms`（禁止库内取系统钟）。
- 仍存在 JS `Date.now()` 缺省的位置（对拍须固定系统钟或显式传参）：`registerToken` 缺 createdAtMs、`_createEmptyState` 缺省、`setBuyState` 的 `initBuyTime`/`initHighSinceBuyAt`、`getHolderFactors`/`getOpenPositions`、`pruneStaleTokens`、`getFactorKeys()` 探针。**Rust 侧应把「调用方未传」明确建模（如 `Option<i64>`）并规定引擎调用方必传**；不得在底层偷偷取系统钟。
- `_stats` 计数：`ticksProcessed`、`pricesAccepted`、`pricesRejectedOutlier`、`factorsEmitted`、`tokensRegistered`、`prunedTokens`、`chainLateTicks`、`walletDeferredApplied`。`preFilterSkipped` 独立计数。

### 1.6 `preFilter` / `shouldSkipTickBuild` 契约

- `setPreFilter(ranges)`：`null`/空数组清；规范化为 `{minAgeMinutes: r.minAgeMinutes ?? -Infinity, maxAgeMinutes: r.maxAgeMinutes ?? Infinity}`（**缺下界要 -Infinity 而非 0**，因 createdAtMs 是发现墙钟，负 age 真实存在；负/大 age 不能误杀）。
- 跳过判定：仅 `preFilter` 非空 ∧ `state._positions.size === 0`；`age = (now - createdAtMs)/60000`；`inAnyRange = ranges.some(r => !(age < min || age > max))`；出窗则 `_preFilterSkipped++` 并返回 null。
- `shouldSkipTickBuild(token, now)`：逐字复刻判定（无 state / preFilter null / 持仓 → false；出窗计数并 true）；供 P18 tick 路径先判、等价于 build 返回 null（测试 `_test_fa_prefilter.cjs`、`_test_backtest_tick_build_skip.cjs`、`_test_live_prefilter_parity.cjs`）。
- Rust 要求：唯一判定谓词（不要在 full/subset/shouldSkip 三处各写一套），并保留跳过计数的副作用语义。

---

## 2. 文件结构盘点（方法/常量/状态）

### 2.1 顶层与常量段

| 行号 | 内容 |
|---|---|
| 1–75 | 文件头契约/历史裁定/停用说明（含 T71 earlyTrades* 删除、TPA 迁出等；不得当代码规格，但解释了残留键为何不存在） |
| 76–106 | require 外部依赖（见 §2.4） |
| 108–155 | 序列/趋势/阈值常量、`rtApproxEq`/`rtAmountKey`（156–168） |
| 170–360 | SB_EQ/post-fill/firstBlock/MM_NO_BUY/SLAM/microBundle/smallBundle/buyAmountCore/DIP/资产/tradedBlock/firstBigBuy/trendCog 等常量 |
| 362–712 | 纯函数工具：`_chgOfWindow`、`_reboundFromWindowLow`、`windowFloorStats`、`_dualWindowFloorStats`、`_sweepBlockStats`、`_max5sRiseOf`、`_max5sRiseOfLast`、`_max10sDropOf`、`_priceMaSlopeOf`、`_detectSwingsOnArr`、`_trendSwingsOf` |
| 713–792 | equalBundle/bundlePump/postPeakLiqPct(`postPeakLiqPctOf` 748–761)/tinyBuyCrowd/rate/outlier 常量 |
| 793–940 | `FACTOR_PARAM_DEFAULTS` |
| 942–957 | `_LAUNCH_MAX_WALLETS`、`LAUNCH_FIRST_WAVE_MS`、`LAUNCH_BUNDLE_WAVE_MIN_WALLETS` |
| 958–1168 | 市场截面/名单静态变量与 T184 等参数；`_NARRATIVE_FACTOR_DEFAULTS` 等 |
| 1168–1338 | 因子键分组常量：`_MARKET_SNAPSHOT_FACTOR_KEYS`、`_SCAN_RECENT_FACTOR_KEYS`、`_TINY_BUY_CROWD_FACTOR_KEYS`、`_FLEX_FALL_FACTOR_KEYS`、`_NET_BUY_WIN_FACTOR_KEYS`、`_BUNDLE_CLUSTER_FACTOR_KEYS`/`_ZERO`、`_BUNDLED_AVG_FACTOR_KEYS`、`_LAUNCH_BUNDLE_FACTOR_KEYS`/`_ZERO`、`_SWEEP_BLOCK_FACTOR_KEYS`、`_BIG_HOLDER_FACTOR_KEYS`、`_COUNTERPARTY_FACTOR_KEYS`、`_RSI_FACTOR_KEYS`、`_FAMOUS_GROUP_FACTOR_KEYS`、`_SYBIL_FACTOR_KEYS`、`_TREND_FACTOR_KEYS`、`_HOLDER_TREND_FACTOR_KEYS`、`HOLDER_HISTORY_FACTOR_KEYS`、`_TREND_COG_FACTOR_KEYS`、`_WINDOW_FLOOR_FACTOR_KEYS`、`_ACTIVITY_FACTOR_KEYS`/`_EMPTY`、`_EARLY_PULLBACK_HOLD_FACTOR_KEYS`/`_EMPTY`、`_CUR_BLOCK_FACTOR_KEYS`、`_SELLPOINT_BLOCK_EXTRA_KEYS`、`_CIRC_DEN_FACTOR_KEYS`、`_ORGANIC_SHAPE_DEPENDENCY_KEYS`、`_TRIGGER_CHEAP_KEY_LIST`、`_SUBSET_FAST_KEY_LIST` |
| 1457–1488 | `_finiteNum`、`_isOrganicShapeMatched`（14 子句/12 依赖键） |
| 1489–12349 | 类本体（方法清单见 §2.2） |
| 12299–12349 | 静态导出：`FACTOR_PARAM_DEFAULTS`、`TINY_BUY_CROWD_LINES`、`postPeakLiqPctOf`、`POST_PEAK_LIQ_MAX_SEC`、`POST_PEAK_SMALL_BUY_LINES`、`windowFloorStats`、`_dualWindowFloorStats`、`sweepBlockStats`、`TRIGGER_CHEAP_KEYS`、`isOrganicShapeMatched`、`ORGANIC_SHAPE_DEPENDENCY_KEYS`、`FIRST_BLOCK_BUYER_EXIT`、`FIRST_BLOCK_BUYER_EXIT_DOWNTREND`、`MM_NO_BUY_EXIT`、`SLAM_NO_COVER`、`SLAM_NO_COVER_TYPES`、`POST_FILL_WASH_EXIT`、`POST_FILL_RT_WAVE_EXIT`、`MICRO_BUNDLE_LINES`、`BUY_AMOUNT_CORE_LINES`。 |

### 2.2 类方法清单（行号，按段）

- **构造/注册/查询**：constructor 1494–1582；registerToken 1591–1643；_graduationFundsThreshold 1654–1665；_graduationFundsProgress 1666–1670；getTrackedTokens 1671–1674；getTokenState 1675–1684；_perTokenLaunch 1685–1696；_fitFlapP0 1697–1721；_loadFlapP0Cache 1722–1753；setLaunchPriceBnb 1754–1765；getStats 1766–1779；setMarketFeedEnabled 1780–1794（static）；isMarketFeedEnabled 1795；getMarketRegistrySize 1796；getFactorKeys 2413–2429。
- **名单 loader（static）**：loadSmartBotWallets 1806–1853；loadSniperWallets 1854–1896；setSmartBotWalletsForTest 1897–1901；setSniperWalletsForTest 1902–1911；loadCopyWalletRoster 1912–1940；setCopyWalletsForTest 1941–1954；loadFamousCopyWallets 1955–1998；loadFamousBehaviorGroups 1999–2037；_parseFamousBehaviorSection 2038–2067；setFamousBehaviorGroupsForTest 2068–2077；setFamousCopyWalletsForTest 2078–2091；loadNotoriousWallets 2092–2127；setNotoriousWalletsForTest 2128–2143；loadSmartMoneyWallets 2144–2186；loadMachineWallets 2187–2220；setSmartMoneyWalletsForTest 2221–2227；setMachineWalletsForTest 2228–2240；loadGmgnProfiledWallets 2241–2276；setGmgnProfiledWalletsForTest 2277–2289；loadSybilClusters 2290–2345；loadCheatCrewWallets 2346–2387；setCheatCrewWalletsForTest 2388–2395；setSybilClustersForTest 2396–2402；_logInfo/_logWarn 2403–2404。
- **tick 入口与增量**：processTick 2444–3282；_buyBlockTrack 3283–3318；_buyBlockJudge 3319–3330；_registerClosedBuyBlock 3331–3344；_buyBlockWinSharePct 3345–3361；_tradedBlkWin30s/60s/_tradedBlkWin 3362–3380；_buyBlockContrib 3381–3385；_buyBlockApply 3386–3401；_bundleTrackBlock 3402–3429；_bundleEvalBlock 3430–3450；_dumpQualOf/_dumpBetter/_dumpScan/_dumpTouch 3451–3497；_noteSameBlockEqBnbPair 3498–3541；_roundTripNoteTick 3542–3648；_trackSmallBundle5Block 3649–3675；_applyWalletAggregation 3676–4371；applyWalletTick 4372–4446。
- **构建/注入 API**：buildFactorMap 4447–4457；buildTriggerFactorMap 4458–4493；setSubstantialTickBnb 4494–4502；setBurstCrewRingEnabled 4503–4513；armBurstCooldown 4514–4525；getBurstCooldownView 4526–4532；clearBurstCooldown 4533–4537；setPreFilter 4538–4555；getPreFilterSkipped 4556–4569；shouldSkipTickBuild 4570–4581；markBuyFire 4594–4604；clearBuyFire 4605–4628；markBoughtByPointType 4629–4648；markEntryActivity 4649–4673；markEntryWeakZhuang 4674–4695；setEntryPremise 4696–4717；markEntryPremiseFailed 4718–4726；getEntryPremise 4727–4740；revertEntryAnchors 4741–4758；markEntryPremiseChecking 4759–4767；releaseEntryPremiseChecking 4768–4778；confirmEntryPremise 4779–4800；markLastExitKind 4801–4817；markLastExitWeakZhuang 4818–4829；markRebought 4830–4836；setBuyState 4837–4933；clearBuyState 4934–4956；_noteSlamEvent 4957–4986；getSlamNoCoverExit 4987–5063；getFirstBlockBuyerExit 5064–5076；clearFirstBlockBuyerExit 5077–5090；getPostFillBuyStats 5091–5105；getPostFillWashStats 5106–5125；getPostFillRtWaveStats 5126–5146；getHolderFactors 5147–5154；getOpenPositions 5155–5171；noteGraduation 5172–5197；setFreshWalletProfiles 5198–5204；_isFreshWallet 5205–5210；pruneStaleTokens 5211–5244。
- **状态与序列**：_createEmptyState 5245–5734；市场截面 _marketRegisterBirth 5735–5751 / _marketBucket 5752–5763 / _marketNoteWallet 5764–5778 / _marketOnTick 5779–5813 / _marketOnWalletTick 5814–5825 / _getMarketSnapshot 5826–5893 / computeMarketSnapshot 5894–5901；_acceptPrice 5902–5941；_pushPriceSeriesPoint 5942–5962；_pushHolderSeriesPoint 5963–5987；_recordHolderEvent 5988–6009；_rebuildHolderSeries 6010–6081；_recordHolderHistoryDirect 6082–6116；_recordHolderHistoryDeferred 6117–6134；_rebuildHolderHistory 6135–6164；_holderHistoryFactors 6165–6236；_pruneRecentTicks 6237–6253；_pruneActivityEvents 6254–6278；_tinyBuyCrowdFactors 6279–6304；_pruneBundleEvents 6305–6333；_updateDipState 6334–6391；_noteMmShapeState 6392–6399（+ _mmShapeBrokenSecAt 6407–6419）；_noteMmShapeStrictState 6420–6434；_mmShapeBrokenStrictSecAt 6435–6455；_noteOrganicShapeState 6456–6466；_pruneRelPriceTrend 6467–6503；_scanRecentTicks 6504–6545；_countFamousNearLaunchBuy 6546–6579；_trackEqualBundleBuy 6580–6597；_settleEqualBundleBlock 6598–6616；_noteFollowCrowd 6617–6650；_noteFamousLifetimeBuy 6651–6685；_noteSmartLifetimeBuy 6686–6705；_noteFamousFlow 6706–6746；_famousSellWindowBnb 6747–6775；_noteSmartPosition 6776–6803；_smartPosStep/Replay 6804–6833；_noteSmartFlow 6834–6863；_smartSellWindowBnb 6864–6873；_isInflowWallet 6874–6888；_noteSmartInflow 6889–6926；_evalInflowEvent 6927–6964；_noteFamousLaunchZoneFlow 6965–6987；_snapshotQuietExit 6988–7024；EPR 族 _epr* 7025–7201；_earlyPullbackHoldFactors 7202–7243；_activityFactors 7244–7432；_blockRiseLegFactors 7433–7456；_firstBigBuySinceFactors 7457–7536；_flexFallLegFactors 7537–7607；_trendCognitionFactors 7608–8035；_tradedBlockChgFactors 8036–8072；_netBuyWinFactors 8073–8104；_blkNetBuyRatioPct 8105–8189；_bundledAvgTradeFactors 8190–8242；_bundleClusterFactors 8243–8445；_launchWindowAdvance 8446–8496；_launchBundleFactors 8497–8743；_pruneClsTicks 8744–8756；_median/_olsSlope/_rsi 8757–8807；_trackEntrySmallSellBundle 8808–8871；_updateCurBlockTick/Reliable 8872–8932；_curBlockPriceFactors 8933–8950；_prevBlockPriceFactors 8951–8960；_peakMcapFactor 8961–8975；_curBlockSellBundleDump 8976–9024；_entrySmallSellBundleFactors 9025–9058；_positionFactors 9059–9177；_canUseSubsetFactorMap 9178–9191；_buildSubsetFactorMap 9192–9747；_buildFactorMap 9748–12107。
- **静态因子注入**：setNarrativeFactors 12108–12115 等（12108–12275）；setNarrativeFactorConfig 12276–12292；getNarrativeFactorDefaults 12293–12298。

### 2.3 `_applyWalletAggregation`（3676–4371）分段

| 行号 | 写点/职责 |
|---|---|
| 3676–3800 | EPR 钱包行、全史最大单笔买、entrySmallSell 跟踪、首块买入钱包额、单卖方块卖量、T280g 捆绑块（缺块表 throw）、dev 自买 token、slowDev 买环、_walletEvents 环、burst 承接 ring、等额买簇、`_walletNetTokens` 净持仓增量（holderCount/holderCountExDust/fresh/allHoldTokens/bigBuyersHeldDust/第一笔大买家/行为分组持仓） |
| 3800–3899 | 首块买入钱包清仓锁存 `_fbExitAt`（rt 买/卖量近似相等窗口内）、smart 大持仓、holderTrend/History 桶（defer 事件缓冲 vs 直接快照）、K 组双边地址/量、GMGN 画像率 |
| 3899–3959 | T313 续十 大单钱包出货 `_walletDump`/`_dumpBest` 增量维护 |
| 3959–4061 | defer 专属补跑（smartBot/famous near_launch/washDirs/famous 流/anyBuy/smart 流/famous lifetime/earlyBuy/smart anyBuy/机器流环/smart inflow 写点②） |
| 4061–4135 | holderTrend 原料 + `_activityEvents` push（`{ts,w,buy,bnb,bn,li}`）+ `_blkFlow`/`_actBlockTs` + `_walletFirstSeenTs` + `_noteFollowCrowd` + 裁剪 |
| 4135–4332 | launch 窗推进、bundle 事件/块聚合、circTokens、买单金额表、块买卖额、多钱包块买家集合、每钱包块买额、even 桶、`_buyBlockTrack`（钱包段）、launch 钱包买/卖/首买/块首行、T325/T446 小单块、K 组卖侧、T147 等额簇 |
| 4332–4371 | launch 分母/卖簇/首两波活跃块、`_sellBlockMap` 等收尾 |

### 2.4 外部依赖（全部须有 Rust 对应或作为纯函数迁入）

| 模块 | 使用内容 | 备注 |
|---|---|---|
| `src/trading-engine/TrendDetector.js` (305 行) | `new TrendDetector({minDataPoints:6,maxDataPoints:Infinity,cvThreshold:0.005,scoreThreshold:30,totalReturnThreshold:5,riseRatioThreshold:0.5})`；`_calculateCV`、`_confirmDirection`、`_calculateTrendStrength` | 内部 `_confirmDirection` 返回 `{trendPriceUp,trendMedianUp,relativeSlope}`；需保留其数值公式与稳定序 |
| `src/trading-engine/HolderTrendDetector.js` (361 行) | 同结构构造（cvThreshold 0.02、growthRatioThreshold 3 等） | `_confirmDirection` 返回 `{holderCountUp, holderMedianUp, relativeSlope}` |
| `src/trading-engine/pre-check/aggregator-routers.js` (36 行) | `AGGREGATOR_ROUTER_ADDRS`（9 个 BSC 地址）、`GMGN_ROUTER_ADDR` | 地址集为常量；查表前小写 |
| `src/market-analysis/cheat-grade.js` (752 行) | 仅 `CHEAT_LEVEL_SCORES`（grade/level/sbw/activity/dominance 映射） | 其余 cheat 投影常量本文件不需要 |
| `src/market-analysis/launch-price.js` (216 行) | `resolveLaunchPriceBnb` 56–63、`floorLaunchPriceBnb` 88–95、`fitFlapP0Bnb` 131–206 | `fitFlapP0Bnb` 确定性 PRNG `mulberry32` + 1800 轮坐标下降：**严格浮点次序与 PRNG 位型**；跨语言须逐位对拍；不要重排循环或融合表达式 |
| `src/trading-engine/core/burst-cooldown-exit.js` (202 行) | `BURST_COOLDOWN_DEFAULTS`、`BURST_CREW_RING_MAX=2000`、`buildBurstCooldownView` 117–153 | FA 只调 `buildBurstCooldownView`；`locateBurstCrew` 的平手破除（n→buyBnb→endMs）跟随调用链 |
| `src/market-analysis/buy-point-snapshot.js` (1885 行) | 仅 `detectSwings(rel, thrPct)` 151–194（入参 `{dt, priceBnb}`；注意 FA 传 `arr` 的 `{ts, price}` 经 `_trendSwingsOf` 适配） | 不要 require 整模块到 WASM；只迁 detectSwings（或提纯到共享 crate） |
| `src/market-analysis/sell-point-type-router.js` (557 行) | 仅 `SELL_CAP_LINES.megaCapBnb`（=40） | FA 用于 `_MEGA_CAP_MCAP_BNB`（tokenAgeAtMcap40Sec） |
| `src/market-analysis/mm-shape-monitor.js` (169 行) | `isMmShapeAliveLoose`、`isMmShapeAliveStrict` | 六键三态（true/false/null）；阈值常量须与文件一致 |
| `src/market-analysis/entry-small-sell-bundle-exit.js` (76 行) | `ENTRY_SMALL_SELL_BUNDLE`（MIN_WALLETS 10、0.015~0.15、前买 ≤0.2）、`ENTRY_SMALL_SELL_BUNDLE_LOOSE05`（5、0.055、无前买 ≥0.8） | 单一真相源常量 + 阈值 |
| `src/market-analysis/holder-concentration-factor.js` | `judgeHolderConcentration(a, currentVsLaunchPct)`（在 `_buildFactorMap` 的 cheat 投影块内动态 `require`） | 跨 crate 依赖：M1-M3 边界待定（OPEN-QUESTION） |

### 2.5 模块级状态（进程级单例；与实例状态必须分清）

- 实例级：`this._states` Map、`this._tradedBlockChainsByToken`/`_tradedBlockCountsByToken`/`_lifetimeVolumes`、`this._gradFundsThresholds`、`this._preFilter`/`_preFilterSkipped`、`this._trendDetector`/`_holderTrendDetector`、`this._stats`、`this._fp`、`this._flapP0Cache*`、`_bcRingEnabled`、`_substantialTickBnb`。
- 模块级（进程共享，跨 FA 实例 & 跨实验）：`_freshWalletWinrates`/`_freshProfilesInjected`(973–974)；`_marketFeedEnabled`/`_marketRegime`(981–982)；12 个名单 Set/Map + in-flight promise（990–1083、1054）；`_narrativeFactorOverrides`/`_narrativeFactorConfig`(1095–1101)；`_accountHealthOverrides`/`_gmgnEntryOverrides`/`_cheatFactorOverrides`/`_cheatGatePriceAnchor`/`_factorPreBuyOverrides`(1105–1124)。
- 名单 loader 失败/缺失语义（逐文件核对）：
  - smartBot/sniper：DB 失败 throw（调用方 fail-open）；名单 null = 未加载。
  - copyWalletRoster：文件缺失/损坏 throw；**null = fail-closed**（`maxCopyWalletHolderCircPct` 相关门不放行）。
  - famousCopy：文件 ENOENT → **空 Set**（未启用、因子 0 语义放行）；schema 错 throw。
  - famousBehavior：缺 behavior 段/文件缺失 → 空 Map（16 键 0/null）；schema 错（含非法分组 id）throw；`unknown` 不进任何组；不在 wallets 的 behavior 键告警忽略。
  - notorious / cheatCrew：文件缺失 → 空 Set（0 语义放行）；schema 错 throw。
  - smartMoney：读 `config/rosters/smartmoney-accum.json` 的 `sources.smartmoney`（注释中 `data/kol-study/...` 为旧文，**以 loader 路径为准**，见 OPEN-QUESTION）。
  - machine：`config/rosters/machine-wallets.json`（T345 v2 静态快照）。
  - gmgnProfiled：`config/rosters/gmgn-profiled-wallets.json`（名单空 / 无买家 → `gmgnProfiledBuyerPct=null`）。
  - sybil：`sybil-clusters.json`（缺失 → 空 Set）+ `sybil-clusters-manual.json`（缺失忽略；schema 错 throw）；两名单并集。
- **测试注入面**：`set*ForTest`（10 个）、`setFreshWalletProfiles`、`setMarketFeedEnabled`、静态因子 override set/clear。Rust 必须提供等价显式「状态句柄/roster 快照」注入，且支持 clear/reset（避免跨测试污染）。

---

## 3. 两阶段喂食、链序迟到、乱序语义

1. **直推路径（回测 / 无 resolver / 虚拟无 defer）**：`processTick(tick)` 内价格/流量段完成后立刻 `_applyWalletAggregation`，每 tick 恰一次。
2. **两阶段路径（实时 + resolver）**：collector 先 `processTick(tick, {deferWallet:true})`（价格/流量段，不组 holder/wallet 依赖；smartBot/名单/对倒/wash/EPR 钱包写点等跳过或挂 pending）→ sender 解析完成后 `applyWalletTick(tick)`（`_applyWalletAggregation` + `_noteSlamEvent` + emit）。**契约**：
   - `applyWalletTick` 无 state 必须 throw（fail-loud）；
   - 两段各 emit 一次 `factorsUpdated`，消费侧按 `tx_hash:log_index` 去重；
   - 写点必须「恰计一次」：价格段与 wallet 段各自承担的字段（如 `_famousAnyBuyLastAt` 双段幂等 max 无害；`_noteFamousFlow`/`_countFamousNearLaunchBuy` 靠 `smartBotEligible` 状态门防双计；smartBot 补跑只在 defer 分支 `price_accepted===true && bnb >= minPriceUpdateBnb` 触发）。
3. **chainLate（链上迟到旧价拦截）**：`blockNumber !== null && logIndex !== null` 与 `(_lastChainBlock,_lastChainLogIdx)` 比较，严格 `<` 或同块 `<=` 判迟到；迟到行：跳过 outlier 判定与价格接受链（`priceOutlier` 恒 false、priceAccepted=false、不推 `_recentPrices`/reliable/价格链），**但流量/滑窗/计数/块表照计**；链证据缺失（块号或 li 缺）fail-open 不判迟到；`priceReliable = !chainLate && price_bnb>0 && !priceOutlier && bnb_amount>=minPriceUpdateBnb`；`lastTickAt` 用 `Math.max` 防回拨；`maxTickGap` 只在 `ts > prev` 时更新。
4. **乱序收敛设计**：
   - holderTrend/holderHistory defer 路径：事件缓冲 + 按 block 正序重放（`_rebuildHolderSeries`/`_rebuildHolderHistory`），读取前脏标记重放——**唯一序无关解**；非 defer 路径直接覆盖快照。
   - bundle/launch/块表：按块号聚合、Map 求和/min/Set.add 幂等、`_buyBlockTrack` 块表闭合与差量修正（事故 `_test_mm_pure_pair_arm.cjs` B8：直推 40 vs 乱序 66.67 → 修后订单无关）。
   - `_dumpBest` 增量指针：B 段随机 150 序列对拍，并列按钱包地址升序；无块号时回退到达序。
   - `_epr*`：链序键合并、最小堆晋升、pending wallet map。
   - `_walletNetTokens` 净持仓增量（跨 0 ±1 计数）任意序收敛；但**集合迭代序/累加序**仍会影响浮点尾差与 tie-break（见 §9）。
5. **outlier 判定**：`_recentPrices`（最近 5 个已接受价，长度≥3 时取中位）；`priceBnb > mid*1000` 或 `< mid/1000` → 拒绝；被拒不入 `_recentPrices`（`_acceptPrice` 在拒绝前不 push）；接受后 push 并截 5；`priceOutlier` 在 wallet 段前先算好（两段喂食共用）。
6. **`tick.price_outlier` 行标志（EPR 数据面）**：`_eprRowOutlier = tick.price_outlier === true ? true : (priceOutlier === true && tick.price_outlier !== false)`；数据面=`!_eprRowOutlier && price_bnb>0 && bnb_amount >= EPR_DUST_BNB(0.001)`；可靠价=`priceReliable && !_eprRowOutlier`；价格段登记 `_eprPendingWallet`（key=`block:log`，缺则 tickKey fallback 见 `_eprTickKey`）。

---

## 4. 因子族盘点（写点/读点、行号、null 语义、测试）

> 行号均指 `src/services/FourMemeFactorAggregator.js`。所有键清单与哈希见 §6。

### F0 基础身份/行情/计数/市值（T4a 核心）
- 写点：registerToken（`totalSupply/createdAtMs/platform/launchPriceBnb`）、processTick（counts/totals/lifetime/价格链）、`_applyWalletAggregation`（holders/买卖钱包/`_walletNetTokens`）。
- 读点：`_buildFactorMap` 头部（9802–9861、10616–10713）、`_buildSubsetFactorMap`（9192–9300）。
- 关键式：`age=(now-createdAtMs)/60000`；`tokenAgeSec=/1000`；`sinceFirstTradeSec` 仅首笔可靠买价（0→null）；`earlyReturn`/`riseSpeed`；`drawdownFromHighest`；`currentPrice/highestPrice` 用 `lastImpliedBnbUsd`；`marketCap=currentPriceBnb*totalSupply`（缺 supply=0）；`fdv=marketCap`；`tvl=lastFundsBnb*bnbUsd`；`txVolumeU24h=(totalBuy+totalSell)*bnbUsd`；`holders`=净持仓>0 钱包数；`holdersExDust`=净持仓>holderDustTokens（首可靠价冻结 `holderDustTokens = holderDustBnb/price`，`holderDustBnb=0` 关→等 holders）；`holdersExSybil` 扣 sybil 簇正净持仓钱包数（名单未启=hold back 原值）；`freshWalletHoldPct`（画像集未注入=null；无持仓=0）；`graduationProgress`（flap/gang 资金口径，fourmeme 用 `_relPriceBnb*totalSupply/graduationAnchorBnb`，缺可靠价=null）；`tweetAuthorType:0`（恒 0，叙事脱钩）；`dataCollectionRound`（state 字段默认 1）；`buyCountRatioPct`（tradeCount>0 否则 null）；`washWalletCount`（≥0.02B 双向钱包数，`_need` 守护→0）。
- 依赖：`launch-price`、`_graduationFunds*`、`_perTokenLaunch`、`flapP0` 拟合（首 35 笔可靠 tick，`token_amount>0`）。
- 依赖测试：`_test_fourmeme_fa_factors.cjs`、`_test_fa_wallet_denomination.cjs`、`_test_circ_denominator_cap.cjs`、`_test_lifetime_volume_keys.cjs`、`_test_token_age_sec.cjs`、`_test_holders_ex_dust.cjs`、`_test_launch_price_p0.cjs`、`_test_graduation_sell_and_anchor.cjs`、`_test_gang_graduation_progress.cjs`、`_test_backtest_fa_prune.cjs`、`_test_fa_prefilter.cjs`。

### F1 活跃度/流量/静默/块窗（T4b）
- 方法：`_activityFactors` 7244–7413、`_tinyBuyCrowdFactors` 6279–6295、`_scanRecentTicks` 6504–6534、`_netBuyWinFactors` 8073–8095、`_blkNetBuyRatioPct` 8105–8119、`_tradedBlkWin*` 3362–3378、`_pruneActivityEvents` 6254–6265（**本体 T4a**，T4b 调用点）、**`_relPriceTrend` push/prune（L2861/L2889/L6467–6484）、动量纯函数 `_chgOfWindow` 362–374 / `_reboundFromWindowLow` 386–398 / `_max5sRiseOf` 578–594 / `_max5sRiseOfLast` 602–618 / `_max10sDropOf` 629–641 / `_priceMaSlopeOf` 643–657、块收盘/涨跌链 L3029–3087**；写点在 processTick L2861–2889/L3029–3087/L3126–3220（quiet/burst/gap/substantial）与 `_applyWalletAggregation` 4081–4128（活动环）/4350–4371。
- 关键口径：**T4b 写点精确交错序**= `_relPriceTrend.push`（L2861）→ `_updateDipState`（T4g，L2863）→ `_tradedBlockPrices`（T4a，L2870–2884）→ `_max5sRisePct`（L2886）→ `_max10sDropPct`（L2888）→ `_pruneRelPriceTrend`（L2889）→ trend 回调（T4c，L2894–2902）；块链 L3029–3087 在其后。**T4b 实现、T4a 保留 `_tradedBlockPrices`/prune 本体、T4c/T4e 只读**（T4e 独立 `_blkCur`，QA T4b B2；待 Lead 签字）。`act*` 窗 `activityWinMs`（缺省 10s）单趟扫描 `_activityEvents`；多粒度 15/30/60/90/300s **半开/闭口按 JS 注释**（`e.ts >= cutoff`，窗无上界；边界行 `now-W` 计入，`now-W-1` 不计）；`actTotalBnb60Ex15 = t60-t15`、`90Ex60=t90-t60`、Buy 版本只算买；`actTradersPerBnb` 需 `(buy+sell)>=0.05` 否则 null；`actNewTraders` 用 `_walletFirstSeenTs >= cutoff`；`splitBuy*` 90s 单钱包买笔 ≥3；`tailBuy*` 4/6s 买额；`anchorTickIsBuy` 按 (ts→bn→li，完全同位后入环胜) 取最新行；`buyTickBnb` 同锚且 buy 且 >0 否则 null；`tradesNetBuy*` 尾 N 笔（20/100）按**到达序** `(买-卖)/买*100`，空环 null，全卖 -100（**乱序 defer 不收敛**）；`blkNetBuyRatioPct` 最近 `netBuyWinBlocks` 块 `(b-s)/(b+s)*100`，无成交 null；`quiet*`（quietThresholdMs 默认 60s 静默段在价格段触发时定格，含 6 键 quietExit 快照，`_snapshotQuietExit` 6988–7020；defer wallet 段未回推定格旧态；负阈值负 gap quirk）；`burst*`（BURST_STALL_GAP_MS 30s 独立状态机）；`idleSecSinceLastTick`（`lastTickAt` null 则 null，下限 0）；`idleSecSinceLastSubstantialTick`（足额累计 55s 窗、阈值触发重置）；`maxTickGap*`/`prevTickGap*`/`secSinceLastLongTickGap`；`buyCount60s`/`tinyBuySharePct60s`（键内尘埃过滤 ≥0.0029，<0.049 占比，窗 60s，无上界）；`crowdWallets30s`（同块等额捆绑合一，内联 IIFE L11121–11131，JS 无 `_buildFraction`）；`max*Rise/Drop`、`chg3/5/10/30/60/300`、`priceMa60SlopePct`、`reboundFromLow5sPct`、`crashSpeedPctPerSec`、`risePct5m`/`riseVel5m`（T4b 最小 `_positions` 种子）、`priceBackToAlmostLaunch`（T4b 锚 API+helper；T4h 接线，见 F8）。
- 依赖测试：`_test_activity_window_factors.cjs`、`_test_activity_window_multi.cjs`、`_test_tiny_buy_crowd_arm.cjs`、`_test_dust_padded_crowd_arm.cjs`（E2/E4 FA）、`_test_burst_wave_factors.cjs`、`_test_netbuy_window_factors.cjs`、`_test_anchor_tick_chain_order.cjs`、`_test_split_buy_arm.cjs`、`_test_stall_sell_leg.cjs`（B 段 FA 水位）、`_test_signal_source_factors.cjs`（D/I/J；J 不含 OthersBuyBnb）、`_test_mm_tail_quiet_arm.cjs`、`_test_mm_recent_block_rise.cjs`、`_test_max10s_drop_factor.cjs`、`_test_price_ma_slope.cjs`、`_test_rebound_from_low5s.cjs`、`_test_fa_early_trades_factors.cjs`、`_test_gmgn_router_share.cjs`、`_test_mm_heavy_sell_pressure_arm.cjs`、`_test_recent_ticks_scan.cjs`、`_test_early_pullback_hold_refined_factors.cjs`、`_test_quiet_hold_low_turnover_type.cjs`；不含 `_test_burst_cooldown_exit`（T4f `_bcRing/_bcArm`）、`_test_traded_block_chg`/`_test_leg_gap_split_shape`（T4c）、`_test_wash_wallet_arm`（T4a/T4d）。

### F2 趋势/价格锚/抬升-下跌腿/持有者趋势（T4c）
- 方法：`_trendCognitionFactors` 7608–8035（含 `_detectSwingsOnArr`/`_trendSwingsOf` 671–712、`fallMaxDropWithin` 内部单调队列、`_flexFallLegFactors` 7537–7607、`_blockRiseLegFactors` 7433–7456、`_tradedBlockChgFactors` 8036–8072）、`windowFloorStats` 417–460/`_dualWindowFloorStats` 461–532、holderTrend `_pushHolderSeriesPoint` 5963–5987、`_recordHolderEvent` 5988–6009、`_rebuildHolderSeries` 6010–6081、`_holderHistoryFactors` 6165–6236、`_recordHolderHistory*` 6082–6164、`_rsi` 8780–8807、`_median`/`_olsSlope` 8757–8779、TrendDetector/HolderTrendDetector（§2.4）、`detectSwings`（buy-point-snapshot 151–194）。**`_chgOfWindow`/`_reboundFromWindowLow`/`_max5sRiseOf*`/`_max10sDropOf`/`_priceMaSlopeOf`、`_pruneRelPriceTrend` 与 `_relPriceTrend` 写点归 T4b，T4c 只读复用（不重写）**。
- 关键口径：anchors `athVsLaunchPct`/`athVsFloorPct`/`currentVsLaunchPct`/`launchConstVsPct`/`launchMinVsFloorPct`/`currentVsFloorPct`/`minVsFirstPricePct` 的锚统一 `_floorLaunchPriceBnb(_perTokenLaunch, _minRelPriceBnb||_firstBuyPriceBnb) ?? _relFirstPriceBnb`；缺锚 null fail-closed；`mcapFromPeakPct` 任意接受价峰（`highestPriceBnb`）无峰 null；窗口地板 180/300s 及 `relTrades`/`priceVsMean180Pct`；`trend*` 由 `_priceSeries` 10s 桶（8 点）派生，≥2 点出值、≥4 点出方向/slope/score，缺键不发射；`holderTrend*` 由 `_holderSeries` 8 块桶派生，同门槛（ExSniper = 跳过前 4 个不同 block，`HOLDER_TREND_SKIP_SLOTS`）；`holderFastDrawdown*`/`holderRecent4BlockNetChange` 为全史块级快照（阈值 3/3/4/2000ms/5，见 6145–6236）；`rsi14Sec`/`rsi9Bar5mRt` 因果闭合桶，warmup null；`tradedBlkChg5/10/20Pct` 需块链长度 ≥N+1；`fallLegSecAfterEntry`/`fallLegDepthPctAfterEntry` 与 `flex` 同构（新腿=全腿、旧腿=全腿−买入时已存在，锚缺失 null）；`riseLeg*`/`fallLeg*`/`surgeStartSec`/`swingDirSwitchN`/`tradedBlkConcPct`/`launchPullbackN`/`launchMaxPullbackPct`/`legGap*`/`legPrePostBuyRatioPct`。
- 事故反证：`_test_uptrend_cognition_factors.cjs` E 段 3s 窗口单调队列暴力对拍；`_test_holder_series_rebuild.cjs`、`_test_holder_trend_slot_series.cjs`、`_test_traded_block_prune_survival.cjs`、`_test_block_rise_leg.cjs`、`_test_flex_fall_leg.cjs`、`_test_mm_holder_history_gates.cjs`、`_test_mm_holder_recent4_weak_arm.cjs`、`_test_current_vs_launch_factor.cjs`、`_test_mcap_bnb_domain.cjs`、`_test_mega_cap_first_reach.cjs`。
- 依赖测试：`_test_fourmeme_fa_factors.cjs`、上述相关、`_test_high_hold_gap90_arm.cjs`、`_test_high_hold_rise_leg_condition.cjs`、`_test_high_hold_retail.cjs`、`_test_mm_late_type.cjs`、`_test_mm_shakeout_reclaim.cjs`。

### F3 持仓者/集中度/名单钱包（T4d）
- 写点：`_applyWalletAggregation`（3676–4371）、`_noteFollowCrowd` 6617–6650、`_noteFamousLifetimeBuy` 6651–6685、`_noteSmartLifetimeBuy` 6686–6705、`_noteFamousFlow` 6706–6746、`_noteSmartFlow` 6834–6863、`_noteFamousLaunchZoneFlow` 6965–6987、`_countFamousNearLaunchBuy` 6546–6579、`_noteSmartPosition` 6776–6803、`_noteSmartInflow`/`_evalInflowEvent` 6889–6964。读点：`_buildFactorMap` 9861–10340、10243–10299、10340–10400、10930–11102、11330–11393；子集 9588–9747。
- 关键口径：
  - 集中度分母统一 `_circDen = max(state._circTokens, Σ正净持仓)`（9020 附近 & 10058–10148；`_test_circ_denominator_cap`）；top1/2 分母 circul/supply 两套；top20 稳定插入排序（降序，值相等保先到）；`sniperHolderShare` 分母 top20 净和、creator 豁免、名单 null→null；`bigHolder*` 累计买 ≥1.0 BNB，present=净>0，share=Σ净/totalSupply（无 supply null）；`maxBlockBuyCircPct` 等自 `_bundleClusterFactors`。
  - 名单族 0 语义：famousCopy/notorious/sybil/cheatCrew 未启用/空集→0（`cheatCrewBuyBnb==0` 放行）；copyWallet/sniper 未加载→null（fail-closed）；`famousFollowSlotMaxWallets` 2s 窗、16 锚上限；`famous*SharePct` 累计流量/存量口径分家；`famousScalper|Swing|Holder|Partial` 16 键由 behavior 段分组、写点在 `_noteFamousLifetimeBuy` + 持仓增量，读点 10299–10340；`smartBigPosRemainPct`/`smartBigPosWallets` 大持仓 peak≥0.1B，`smartPosPeak` 按链序事件重放；`sinceLast*` 用 `now` 入参；`recentFamousSellBnb`/`recentSmartSellBnb` 滑窗事件环；`gmgnUserPct` routedBuy map 恒维护；`gmgnProfiledBuyerPct` 名单空/无买家 null；`devSelfBuySupplyPct`/`devHoldSupplyPct` 创建 tx 自买 + dev 钱包净持仓（`_devWallets` creator∪创建 tx sender）；`dumpingBuyer*` 增量指针（`_dumpTouch`，并列地址升序）；`firstBigBuyerHoldPct` 首笔 ≥0.3B 买家当前净持仓/首笔 token；`machineNetBuy180` 机器流环；`smartInflowReady` 状态机。
- 测试：`_test_famous_share_factors.cjs`、`_test_famous_behavior_factors.cjs`、`_test_famous_follow_slot.cjs`、`_test_copy_wallet_roster_factors.cjs`、`_test_sybil_cluster_factor.cjs`、`_test_notorious_wallet.cjs`、`_test_cheat_crew_roster.cjs`、`_test_gmgn_user_pct_factor.cjs`、`_test_gmgn_profiled_pct.cjs`、`_test_gmgn_router_share.cjs`、`_test_smart_inflow_factors.cjs`、`_test_smart_money_trend_climb.cjs`、`_test_smart_unwound_release.cjs`、`_test_creator_reserve_retired.cjs`、`_test_top2_holder_circ.cjs`、`_test_top_holder_supply.cjs`、`_test_dev_unwound_arm.cjs`、`_test_wallet_net_single_pass.cjs`、`_test_k_group_no_materialize.cjs`、`_test_golden_pit_factors.cjs`、`_test_mm_big_buyer_dumping_arm.cjs`、`_test_mm_famous_heavy_arm.cjs`、`_test_mm_notorious_holder_arm.cjs`、`_test_mm_machine_net_buy_heavy_arm.cjs`、`_test_fa_factor_map_hot_path.cjs`（dump 指针 B 段）。

### F4 捆绑/出生窗/首块/块表/当前块（T4e）
- 方法：`_buyBlockTrack` 3283–3318、`_buyBlockJudge` 3319–3330、`_registerClosedBuyBlock` 3331–3344、`_buyBlockWinSharePct` 3345–3361、`_bundleTrackBlock` 3402–3429、`_bundleEvalBlock` 3430–3450、`_noteSameBlockEqBnbPair` 3498–3541、`_roundTripNoteTick` 3542–3648、`_trackSmallBundle5Block` 3649–3675、`_trackEqualBundleBuy` 6580–6597、`_settleEqualBundleBlock` 6598–6616、`_bundleClusterFactors` 8243–8445、`_launchWindowAdvance` 8446–8496、`_launchBundleFactors` 8497–8743、`_firstBigBuySinceFactors` 7457–7536、`_sweepBlockStats` 533–577、`_trackEntrySmallSellBundle` 8808–8871、`_updateCurBlockTick`/`Reliable` 8872–8932、`_curBlockPriceFactors` 8933–8950、`_prevBlockPriceFactors` 8951–8960、`_peakMcapFactor` 8961–8975、`_curBlockSellBundleDump` 8976–9024、`_entrySmallSellBundleFactors` 9025–9058；读点 `_buildFactorMap` 10450–10540、11213–11330、11393–11460、11640–11700。
- 关键口径：`bundle5`/launch 序冻结（`_launchWindowClosed` 一次性冻结 `_launchFrozen`，触发行不入窗）；`_LAUNCH_MAX_WALLETS=5000` 上限；bundle 簇按金额优先→size→blk 小；`_buyBlocks` 订单无关块表（T313 续十九）；`maxBlockBuyBnb + secondBlockBuyBnb` 去重同块；`bundle2WalletBnbShare*` 已闭合块、Win16/Win32 环；`blockLiquidityMedBnb/Cv`（升序 floor(n/2)、总体标准差/均值）；`singleSellerBlockSellBnb`（仅 1 卖方钱包块累计）；`microBundleBlockStreak/Count`（≥6 钱包且中位 ≤0.08、严格相邻 bn+1）；`firstBlockBuy*`（首块=`firstBlockNumber`，首块买 token/BNB 累计、末可靠价、rise/supply/amountShare、max wallet）；`firstBigBuySince*` 0.5/0.8 两套（首大买入块=最小块号且买额≥阈；无则全 null）；`curBlock*`（当前块统计/可靠收盘/前收 carry-forward）；`prevBlock*`/`sellStreakBlocks`（最近 tick 块，卖占比≥50% 连续计）；`peakMcapBnb=relHighest*totalSupply`；`sbEqBnb*`（同块卖→买 |ln|≤1e-6，log_index 卖先于买，每卖至多配一次，保留 16 块）；`exactRoundTrip*`（token 量 toPrecision(10) 桶、同钱包/跨地址配对）；`entrySmallSellBundle` 见 F5/F6 关联（写点 wallet 段、阈值来自 entry-small-sell-bundle-exit）；`_dump*` 见 F3。
- 测试：`_test_bundle_block_density.cjs`、`_test_bundle_cluster_factors.cjs`、`_test_launch_bundle_factors.cjs`、`_test_even_cluster_factors.cjs`、`_test_first_block_buy_supply_pct.cjs`、`_test_mm_first_block_pump_fade_arm.cjs`、`_test_mm_first_block_small_bundle_arm.cjs`、`_test_mm_micro_bundle_streak.cjs`、`_test_mm_multi_wallet_bundle_arm.cjs`、`_test_mm_small_bundle_share_high_arm.cjs`、`_test_mm_thin_main_blocks_arm.cjs`、`_test_mm_uniform_buy_amount.cjs`、`_test_mm_first_big_buy_blocks_arm.cjs`、`_test_mm_first_big_buy_stale_arm.cjs`、`_test_mm_double_giant_block.cjs`、`_test_mm_giant_buy_block_arm.cjs`、`_test_mm_low_block_liquidity_arm.cjs`、`_test_mm_pure_pair_arm.cjs`、`_test_mm_split_t409.cjs`、`_test_sellpoint_cur_block_factors.cjs`、`_test_sellpoint_round0d_types.cjs`、`_test_sellpoint_round0e_types.cjs`、`_test_round0f_cur_block_buy.cjs`、`_test_round0f_types.cjs`、`_test_entry_small_sell_bundle_exit.cjs`、`_test_first_block_exit.cjs`、`_test_post_fill_wash_exit.cjs`、`_test_post_fill_rt_wave_exit.cjs`、`_test_t280g_bundle_pump_exit.cjs`、`_test_traded_block_prune_survival.cjs`、`_test_launch_price_p0.cjs`。

### F5 持仓/入场/离场状态与硬出口（T4f）
- 方法：`_positionFactors` 9059–9177；`setBuyState` 4837–4933、`clearBuyState` 4934–4956、`markBuyFire`/`clearBuyFire` 4594–4628；`markBoughtByPointType` 4629–4648、`markEntryActivity` 4649–4673、`markEntryWeakZhuang` 4674–4695；entry premise 4696–4800；`markLastExitKind` 4801–4817、`markLastExitWeakZhuang` 4818–4822、`markRebought` 4830–4836；`getSlamNoCoverExit` 4987–5062 + `_noteSlamEvent` 4957–4986；`getFirstBlockBuyerExit`/`clearFirstBlockBuyerExit` 5064–5090；`getPostFillBuyStats/WashStats/RtWaveStats` 5091–5146；`getHolderFactors`/`getOpenPositions` 5147–5171；`_entrySmallSellBundleFactors` 9025–9058；`_positionFactors` 读点 `_buildFactorMap` 9820–10100、10630–10700、10827–10850、11790–11800。
- 关键口径：
  - 双时长：`holdDuration=(now-(buySignalAt??buyTime))/1000`；`realHoldDuration=(now-buyTime)/1000`；`profitPercent` 用 `currentPriceBnb`；`buyPrice=buyPriceUsd||buyPriceBnb`；`buySignalAt`/`buyExecutedAt`/`buyExecutedPriceBnb`(live 余额差法，虚拟/回测 null)；`highestPriceSinceLastBuy`=pos 峰 × impliedBnbUsd（无汇率 0）；`drawdownFromHighestSinceLastBuy`；`peakMarketCapSinceLastBuy`；`entryMarketCap` 首买（补买不覆盖）；`highestHolderCountSinceLastBuy`/`holderDrawdownFromHighestSinceLastBuy`；`peakProfitPct` running max（**在 build 开头先推进**）；`secSincePeak`；`mcapPeakBnb`/`secSinceMcapPeak`/`mcapRiseHalfSec`（持仓期化，峰时刻- buyTime / 2000，下限 0）；`tokenAgeAtMcap40Sec` 写一次（首达 40 BNB 市值时刻年龄，`pend.peakAnyAt` 兜底）；`sinceEntryFamousNearLaunch*`/`LaunchZone*` 差值 latch（`Math.max(0, current - anchor)`；Net=Buy−Sell）；`sinceEntryEqualBundleWallets`=state `_maxEqualBundleWallets`（setBuyState 清零）；`secSinceEntrySmallSellBundle`/`entrySmallSellBundleWallets`；`entryActTotalBnb30s` write-once（as-of [fire-30s, fire] 严格上下界）；`entryWeakZhuangShape` write-once（1/0/null）；`entryPremiseFailed`（待确认∧未确认∧(failed∨now>since+timeout)→1 否则 0）；`boughtByPointType` write-once；`lastExitKind` 覆盖写（白名单 `stall/downtrend/weak_zhuang/mm_exit/other`）；`secSinceLastExit`=now-lastExitAt；`lastExitWeakZhuang`；`rebought` write-once。
  - 硬出口原料：`_firstBlockBuyerBnb` wallet 段首块买单累计（≥0.1）；`_fbExitWatch` 在 setBuyState 快照；卖到 `rtApproxEq(wallet 累计买 token, 累计卖 token)` 且在 `[buySignalAt??buyTime, +3000ms]` 内锁 `_fbExitAt`；`_nbAnchorMs/_nbCumBnb` 成交后新买盘（起点=锚所在整秒下一秒）；`_pwPairCountAtFill` 对比 `_sbEqBnbPairCount`；`_pwRtWaveGroups/Max`（同块进→同块原数卖回 ≤10s，k=4）；`_slamRing` 早期（票龄 ≤65s）事件环，读点按 `(bn,li)` 排序重放：入仓锚后同块卖≥0.8B ∧ 最大单卖方≥0.3B ∧ 自块前价跌≥15% ∧ 块前 vol≤20B → 观察 2s，承接买/砸卖<0.5 → 命中；只认最后事件；`burstCooldown` `_bcRing`/`_bcArm` 与 engine `buildBurstCooldownView`。
- 测试：`_test_entry_premise.cjs`、`_test_entry_activity_latch.cjs`、`_test_entry_market_cap.cjs`、`_test_corrective_reentry.cjs`、`_test_bought_by_point_type.cjs`、`_test_first_block_exit.cjs`、`_test_post_fill_wash_exit.cjs`、`_test_post_fill_rt_wave_exit.cjs`、`_test_early_slam_exit.cjs`、`_test_mm_no_buy_exit.cjs`、`_test_burst_cooldown_exit.cjs`、`_test_prebuy_peak_backfill.cjs`、`_test_sec_since_peak.cjs`、`_test_mcap_arc_exit.cjs`、`_test_mega_cap_first_reach.cjs`、`_test_mm_strong_shape_lost.cjs`、`_test_entry_small_sell_bundle_exit.cjs`、`_test_graduation_sell_and_anchor.cjs`、`_test_since_entry_factors.cjs`、`_test_since_entry_bundle_wave.cjs`、`_test_high_profit_no_backing_exit.cjs`、`_test_peak_mcap_factor.cjs`。

### F6 状态机/派生观测：dip、mmShape、organic、EPR、峰后、市场截面（T4g）
- 方法：`_updateDipState` 6334–6391；`_noteMmShapeState` 6392–6406、`_mmShapeBrokenSecAt` 6407–6419、`_noteMmShapeStrictState` 6420–6434、`_mmShapeBrokenStrictSecAt` 6435–6455；`_noteOrganicShapeState` 6456–6466 + `_isOrganicShapeMatched` 1460–1488；EPR 族 7025–7201 + `_earlyPullbackHoldFactors` 7202–7243；`postPeakLiqPctOf` 748–761、峰后买入写点 2564–2574/3090–3098；市场截面 `_market*` 5735–5901（`symbols/keys` 见 `_MARKET_SNAPSHOT_FACTOR_KEYS` 1168–1174）。
- 关键口径：
  - `dip*`：15s 单调队列高、跌 ≤-12% 触发、存活 15s、60s 冷却；`dipPreHighMcap = preHighPrice*totalSupply`（无 supply null）；`dipReboundPct` 自坑底反弹；`shakeoutReclaim` 5min 内收复前高 + 60s 站稳且 lastPrice≥preHigh；读点 `now` 入参判存活（超 DIP_EPISODE_MS 视 null）。
  - `mmShapeBrokenSec`/`Strict`：完整构建时用当前帧 factors 推进 `isMmShapeAliveLoose/Strict`（三态：true 清零、false 首次锁 now、null 清零；单调守卫 `now < lastEval` 跳过不倒退；相同 now 重评）；读数秒 1 位小数，非破位 0；`neededKeys` 路径只读不推进。
  - `secSinceOrganicShape`：请求本键（或完整构建）时 `neededKeys |= _ORGANIC_SHAPE_DEPENDENCY_KEYS`，用 12 依赖键判 14 子句，as-of 单调 latch（只写最近匹配时刻，永不清零；now<lastMs null），返回 2 位小数。
  - `postPeakLiqPct`：自首 tick 起逐秒成交额（首 600s），峰秒之后有成交各秒中位数 ÷ 峰值秒 ×100；峰后无成交 null。峰后买入三键：新可靠价峰重置累计器；峰 tick 不计；之后非 chainLate 的买单至首 600s 累计；小单线 0.08B/0.1 笔。
  - EPR：`postPeakLowAgeSec`/`reboundFromPostPeakLowPct`/`maxDrawdownFromPeakPct`/`upLegNetBnb`/`waveBuyerStillLongPct`（无峰/证据缺 null；`_eprPendingCount>0` 时 wave null）。
  - `market*` 14 键：模块级 `_marketRegime` 单例，需 `setMarketFeedEnabled(true)` 才注册 feed；分钟桶 memo（同分钟跨 token 同值）；未 feed 全 null；cohort 分母门槛 `marketMinCohort=30`（不足率族 null）；`marketNewbornCount1h` 等口径见 `_getMarketSnapshot` 5826–5893。
- 测试：`_test_mm_late_type.cjs`、`_test_mm_shakeout_reclaim.cjs`、`_test_mm_shape_monitor.cjs`、`_test_mm_strong_shape_lost.cjs`、`_test_organic_shape_memory.cjs`、`_test_epr_absorption.cjs`、`_test_epr_absorption_arms.cjs`、`_test_epr_absorption_combo.cjs`、`_test_early_pullback_hold_refined.cjs`、`_test_early_pullback_hold_refined_factors.cjs`、`_test_market_regime.cjs`、`_test_market_newborn_hot_arm.cjs`、`_test_mm_post_peak_dry_arm.cjs`、`_test_mm_post_peak_small_buy_dominant_arm.cjs`、`_test_mm_burst_then_dry_arm.cjs`、`_test_t429_momentum_types.cjs`。

### F7 注入投影与停用模块耦合（T4h）
- 行号：模块级 override 1095–1124；`_buildFactorMap` 11806–12088 投影段；静态 setter 12108–12298。
- 键组与默认值：
  - 叙事（默认值已逐字核对 11766–11805）：`narrativeRating`(null|1|2|3|9，缺省 null)、`narrativeRounds`(缺省 0)、`narrativeRetryDue`(缺省 0；条件=`rating===1 ∧ !inFlight ∧ (accountOnly || corpusEmpty) ∧ rounds < (corpusEmpty && !accountOnly ? noCorpusMaxAnalyses : maxAnalyses) ∧ finite(completedAt) ∧ now-completedAt >= (corpusEmpty && !accountOnly ? noCorpusIntervalMs : intervalMs)`，now 用 build 入参)、`narrativeCategory`(缺省 null)、`narrativeSuperIp`(缺省 null)、`narrativeSuperIpSlogan`(缺省 null，snapshot 字段 `recognizedEntitySlogan`)；`tweetAuthorType` 恒 0；`dataCollectionRound` state。叙事引擎不迁（Gate 0 裁定），但**键须保留并默认 null/0**，对拍注入 snapshot 验证映射（`_test_fa_narrative_factors.cjs`、`_test_narrative_retry_config.cjs`）。
  - `issuerAccountState`（`active/deleted/tweets_gone/unknown`；`unknown`→null 刻意不可区分；`_test_fa_issuer_account_state.cjs`）。
  - GMGN 进场：`gmgnEntryChecked`(snapshot 缺→0；有→1)、`gmgnEntryPresent`(entered→1/none→0/缺或 unknown→null)、`gmgnEntrySmartWallets/WhaleWallets/RenownedWallets`（snapshot 缺或 state==='unknown'→null；`_test_gmgn_entry_check.cjs`）。
  - 作弊：`cheatGrade`（缺 snapshot null；否则 `CHEAT_LEVEL_SCORES.grade[grade]??null`：healthy 0/unhealthy 1/cheat 2）、`cheatUnhealthyGrades`（缺 0，否则 `unhealthyGrades ?? 0`）、`cheatBlocked`（缺 0；`blocked===true`→1 否则 0）+ `CHEAT_LEVEL_SCORES` 映射键（缺 snapshot null；未知档 null）+ 数值锚/观察键共 59 键；`cheatWashPairCodeLevel`/`cheatInsiderSupplyCodeLevel` 缺 snapshot null（`codeLevels.*.level ?? null`）；`cheatStrongbackerLike` 缺 0/仅 `strongbackerLike===1` 时 1；`cheatAbnormalBehaviorRatio` 恒 null（题退役）；缺 snapshot 全 null/0；回测恒 null（`_test_cheat_gate_engine.cjs`、`_test_cheat_grade.cjs`、`_test_cheat_detection_service.cjs`）；`bpHolderConcentration` 依赖 holder-concentration-factor（动态 require；缺 snapshot null）；`preCheatResult`（缺 null；否则 `_cg.grade` 原值）、`priceBackToAlmostLaunch`（缺锚 null；有锚时先按当前 currentVsLaunchPct 更新 `anchor.minVsLaunch`（min 单调），再 `minVsLaunch<=10 ? 1:0`；`ALMOST_LAUNCH_PCT=10`）。
  - 因子买前门投影：`factorPreBuyBlocked`/`factorPreBuyReason`（`_factorPreBuyOverride` 独立通道，default null）。
- 其他停用/默认关服务对 FA 的影响：`gmgnWalletStats`（`participantProfile` 不在 FA 因子表，FA 层无键）；`onlineProfile` 只消费 `_maintainCls` 轨迹字段（**不是 490 键**，但 `maintainClassifierTracks` 跳过量须对拍）；`gang` 代码路径仍在 FA 中（platform='gang' 分支：poolInflow 系数 1.0、graduationThreshold 15、无 launch 常量、无外部路由），按 Gate 0 不迁 gang 平台但 FA 的 platform 分支应保留/由数据驱动（OPEN-QUESTION：是否保留 gang 字符串分支）。

### F8 市场截面 regime 与工具模块（归 T4g / T4a）
- `computeMarketSnapshot`（static? 见 5894–5901；实际实例方法 `computeMarketSnapshot(now)` 调 `_getMarketSnapshot`）；`setMarketFeedEnabled` 是静态方法，`_marketRegime` 模块级；`_marketRegisterBirth` 仅首 tick 距 birth ≤40m 入册（`MARKET_NEWBORN_MAX_AGE_MS`）；`MARKET_DEATH_IDLE_MS=540000`、`MARKET_ROCKET_REL_PCT=100`、`MARKET_FLOW_MIN_SELL_BNB=1`、`MARKET_FLOW_RING_LEN=11`。
- 这些键（14 个）是**观察版**（注释红线：不得进交易策略 condition，但矩阵全量迁移仍要求逐键对拍）。

---

## 5. 490 因子键全覆盖切片（含哈希）

### 5.1 切片总表

键清单哈希 = `sha256(sorted(keys).join("\n"))`（换行分隔、字典序）。全量 490 键哈希：
`07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`

| 切片 | 键数 | 键清单 sha256 | 因子族 | 主要方法/行号 |
|---|---:|---|---|---|
| M1-T4a | 38 | `241ae4193ef1fb1c104a6c97b99f105d0b265a8f433208b9add3af69ade605ba` | 基础身份/行情/计数/持仓人数/毕业/生命周期 | constructor、registerToken、processTick、_applyWalletAggregation、_buildFactorMap 头/尾部 |
| M1-T4b | 82 | `e0ea6a6d230eea52bcb6805f1bde10147bdfc0da70c3407780d9a7b67cd1b1b6` | 活跃度/流量滑窗/静默/burst/块窗/动量/路由比 | `_activityFactors`、`_tinyBuyCrowdFactors`、`_scanRecentTicks`、`_netBuyWinFactors`、`_blkNetBuyRatioPct`、`_tradedBlkWin*`、processTick 状态机 |
| M1-T4c | 80 | `62cec88441a81b71ebb77f8a1c331fa24687430a6f568c4907d21b866231fa86` | 趋势/价格锚/腿/RSI/窗口地板/holderTrend+history | `_trendCognitionFactors`、`_flexFallLegFactors`、`_blockRiseLegFactors`、`_tradedBlockChgFactors`、`_holderHistoryFactors`、`_rebuildHolderSeries`、detectSwings、TrendDetector×2 |
| M1-T4d | 75 | `5d975f90de513a000ca92c94e39ace191b724db36e50a43264a7475356d462dc` | 集中度/holders 扩展/钱包/名单（famous/smart/notorious/cheatCrew/sybil/gmgn/dev/dump） | `_applyWalletAggregation`、`_noteFamous*`、`_noteSmart*`、`_noteSmartInflow`、`_dumpTouch`、名单记录 |
| M1-T4e | 81 | `c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72` | bundle/launch/首块/块表/当前块/entrySmallSell 事件 | `_bundleClusterFactors`、`_launchBundleFactors`、`_firstBigBuySinceFactors`、`_updateCurBlock*`、`_noteSameBlockEqBnbPair`、`_roundTripNoteTick` |
| M1-T4f | 36 | `212e9eda0ffb03fb51d73d9d29ae2d46f2303c06265c6fee52fb01edf4eb87e7` | 持仓/入场/离场状态与硬出口读点 | `_positionFactors`、`setBuyState`、entry premise、mark*、slam/firstBlock/postFill/burst API |
| M1-T4g | 31 | `90bbeb6b5eab24a41cab49a43eddf0119caa22f1c1d7a51f4ed45b1898e39fbf` | 状态机派生（dip/mmShape/organic/EPR/峰后）+ 市场截面 | `_updateDipState`、`_noteMmShape*`、`_noteOrganicShapeState`、EPR、`_market*` |
| M1-T4h | 67 | `8246f95ea1b2cb47a359ec7d2eb49e2fb628fabf269287a53861ada01cbd8a00` | 注入投影（cheat/narrative/issuer/gmgnEntry/FP/preCheat） | `_buildFactorMap` 11806–12088 + 静态 override API |
| M1-T4i | 0（横切） | —（无新键；校验既有 490 键） | 子集快路径/触发预筛/热路径/键集完整性 | `_buildSubsetFactorMap`、`buildTriggerFactorMap`、`getFactorKeys`、`_SUBSET_FAST_KEY_LIST`/`_TRIGGER_CHEAP_KEY_LIST` |
| **合计** | **490** | 与全量哈希一致（并集=490，互斥） | | |

### 5.2 各切片全量键清单（必须逐键由 Rust 输出并纳入对拍）

#### M1-T4a（38）
`platform, age, tokenAgeSec, sinceFirstTradeSec, currentPrice, currentPriceBnb, firstPrice, firstPriceBnb, highestPrice, highestPriceTimestamp, drawdownFromHighest, earlyReturn, riseSpeed, collectionPrice, launchPrice, marketCap, fdv, txVolumeU24h, tvl, tradeCount, buyCount, sellCount, uniqueTraderCount, buyVolumeBnb, buyWallets, lifetimeBuyVolumeBnb, lifetimeTradeVolumeBnb, freshWalletHoldPct, holders, holdersExDust, holdersExSybil, graduationProgress, tweetAuthorType, dataCollectionRound, buyCountRatioPct, washWalletCount, sinceLaunchTrades, tradesPerSecSinceLaunch`

#### M1-T4b（82）
`actAvgTradeBnb, actBuyBnb, actBuyers, actNetBnb, actNewTraders, actNewTradersRatio, actSellBnb, actSellers, actTotalBnb, actTotalBnb15s, actTotalBnb300s, actTotalBnb30s, actTotalBnb60Ex15, actTotalBnb60Ex15Buy, actTotalBnb60s, actTotalBnb90Ex60, actTotalBnb90Ex60Buy, actTotalBnb90s, actTraders, actTradersPerBnb, actTrades, actTradesPerSec, actTradesPerSec30s, anchor15sMaxBuyBnb, anchorTickIsBuy, buyTickBnb, tailBuyBnb4s, tailBuyBnb6s, splitBuyBnb90, splitBuySharePct90, splitBuyWallets90, quietExitBigBuyers, quietExitEndWithSell, quietExitLatchHoldPct, quietExitOthersBuyBnb, quietExitTailBuyBnbEx, quietExitVsLaunchPct, quietSpanMs, quietSurgeBuyBnb, quietSurgeSec, quietSurgeSellBnb, burstStallMs, burstWaveBuyBnb, burstWaveBuyN, burstWaveSec, burstWaveSellBnb, idleSecSinceLastSubstantialTick, idleSecSinceLastTick, maxTickGapAfter20TradesSec, maxTickGapSec, prevTickGapBlocks, prevTickGapSec, secSinceLastLongTickGap, tradedBlkWin30s, tradedBlkWin60s, buyCount60s, tinyBuySharePct60s, crowdWallets30s, tradesNetBuyRatioLongWin, tradesNetBuyRatioShortWin, tradesNetBuyShortWinBnb, blkNetBuyRatioPct, tradesRouterPct, gmgnRouterBuySharePct, maxBlockDropPct, maxBlockRisePct, recentMaxBlockRisePct, recentBlockDropPct, max5sRisePct, max10sDropPct, chg3Pct, chg5Pct, chg10Pct, chg30Pct, chg60Pct, chg300Pct, priceMa60SlopePct, reboundFromLow5sPct, crashSpeedPctPerSec, risePct5m, riseVel5m, priceBackToAlmostLaunch`

#### M1-T4c（80）
`athVsFloorPct, athVsLaunchPct, currentVsFloorPct, currentVsLaunchPct, launchConstVsPct, launchMinVsFloorPct, minVsFirstPricePct, mcapFromPeakPct, launchMaxPullbackPct, launchPullbackN, minMcap180s, minMcap300s, minCurVs180sPct, minCurVs300sPct, relTrades180s, relTrades60s, priceVsMean180Pct, trendCV, trendConsecutiveDowns, trendDataPoints, trendDrawdownFromWindowHigh, trendMedianUp, trendPriceUp, trendRecentDownCount, trendRecentDownRatio, trendRiseRatio, trendSlope, trendStrengthScore, trendTotalReturn, holderTrendCV, holderTrendConsecutiveDecreases, holderTrendDataPoints, holderTrendDataPointsExSniper, holderTrendGrowthRatio, holderTrendHolderCountUp, holderTrendMedianUp, holderTrendRecent4RiseCount, holderTrendRecentDecreaseCount, holderTrendRecentDecreaseRatio, holderTrendRiseRatio, holderTrendSlope, holderTrendSlopeExSniper, holderTrendStrengthScore, holderFastDrawdownAbs, holderFastDrawdownDropBlocks, holderFastDrawdownHit, holderFastDrawdownReboundJump, holderFastDrawdownRecoveryBlocks, holderFastDrawdownRecoveryMs, holderRecent4BlockNetChange, rsi14Sec, rsi9Bar5mRt, riseConcentrationEndPct, riseConcentrationPct, riseLegAmplPct, riseLegSec, riseLegStartVsFirstPct, riseLegTailJumpSharePct, surgeStartSec, swingDirSwitchN, tradedBlkConcPct, fallLegDepthPct, fallLegDepthPctAfterEntry, fallLegDepthPctFlex, fallLegDepthPctFlexAfterEntry, fallLegMaxDrop3sPct, fallLegSec, fallLegSecAfterEntry, fallLegSecFlex, fallLegSecFlexAfterEntry, legGapRatioPct, legMaxGapSec, legPostGapBuyBnb, legPreGapBuyBnb, legPrePostBuyRatioPct, tradedBlkChg10Pct, tradedBlkChg20Pct, tradedBlkChg5Pct, tradedBlkCount, minMaxBlockSpan`

#### M1-T4d（75）
`top1HolderCircPct, top1HolderSupplyPct, top2HolderCircPct, top2HolderSupplyPct, top3HolderShare, top5HolderShare, maxBlockBuyCircPct, maxBlockBuyWallets, postSweepMedBlockBuyBnb, bigHolderPresent, bigHolderShare, bigHolderTotal, counterpartyOverlapRate, counterpartyOverlapVolume, sniperHolderShare, smartBotCount, gmgnUserPct, gmgnProfiledBuyerPct, maxCopyWalletHolderCircPct, famousBuySharePct, famousCopyWalletCircPct, famousCopyWalletSupplyPct, famousEarlyBuySharePct, famousFollowSlotMaxWallets, famousHoldSharePct, famousLifetimeBuyBnb, famousLifetimeBuyN, famousParticipantWallets, famousSellPendingSec, sinceLastFamousAnyBuySec, sinceLastFamousBigBuySec, recentFamousSellBnb, famousHolderBuyBnb, famousHolderBuyN, famousHolderHoldSharePct, famousHolderSinceBuySec, famousPartialBuyBnb, famousPartialBuyN, famousPartialHoldSharePct, famousPartialSinceBuySec, famousScalperBuyBnb, famousScalperBuyN, famousScalperHoldSharePct, famousScalperSinceBuySec, famousSwingBuyBnb, famousSwingBuyN, famousSwingHoldSharePct, famousSwingSinceBuySec, smartBigPosRemainPct, smartBigPosWallets, smartCopyWalletCircPct, smartLifetimeBuyN, sinceLastSmartAnyBuySec, sinceLastSmartBigBuySec, recentSmartSellBnb, notoriousWalletCircPct, notoriousWalletSupplyPct, cheatCrewBuyBnb, cheatCrewWallets, sybilClusterHolderCircPct, buyVolumeBnbExSybil, devHoldSupplyPct, devSelfBuySupplyPct, dumpingBuyerLastSellSec, dumpingBuyerMaxBuyBnb, firstBigBuyerHoldPct, machineNetBuy180, smartInflowReady, gmgnEntryChecked, gmgnEntryPresent, gmgnEntryRenownedWallets, gmgnEntrySmartWallets, gmgnEntryWhaleWallets, bigBuyersCount, bigBuyersHeldDust`

#### M1-T4e（81）
`launchBigBuyBnb, launchBundleClusterSharePct, launchBundleClusterSize, launchBundleWaveMaxBnb, launchBundleWaveMaxWalletBnb, launchBundleWaveMinWallets, launchBuyBundleDominancePct, launchBuyBundleWaves, launchEqualClusterBnb, launchEqualClusterWallets, launchFirstBlockWallets, launchFirstSecondBuyBnb, launchFirstWaveWallets, launchPostFirstSecondMaxWalletBuyBnb, launchSellBundleClusterSize, bundle2WalletBnbSharePct, bundle2WalletBnbShareWin32Pct, bundle2WalletBnbShareWinPct, bundle4WalletBuyerSharePct, bundle4WalletPerWalletMedianBnb, bundleBlockDensityPct, bundleClusterAmountRatio, bundleClusterEvenGap, bundleClusterHoldCircPct, bundleClusterSameTrader, bundleClusterSharePct, bundleClusterSize, maxBlockBuyBnb, top2BlockBuyBnb, evenClusterGroups, evenClusterHoldCircPct, evenClusterWallets, top2BundleClusterHoldCircPct, top3BundleClusterHoldCircPct, firstBlockBuyAmountSharePct, firstBlockBuyMaxWalletBnb, firstBlockBuyShare, firstBlockBuySupplyPct, firstBlockBuyTotalBnb, firstBlockRiseFromLaunchPct, microBundleBlockCount, microBundleBlockStreak, smallBundle5WalletBuyerSharePct, maxSingleBuyTickBnb, singleSellerBlockSellBnb, sbEqBnbPairCount, sbEqBnbPairSellSharePct, exactRoundTripSellSharePct, exactRoundTripWalletSharePct, crossWalletExactSellCount, entryBundleBuyClusters, entryBundlePairGapSec, buyAmountCoreCount, buyAmountCoreRatio, bundledAvgTradeBnb300, bundledEffBuyers300, buyVolumeBnbSinceFirstBigBuy05, buyVolumeBnbSinceFirstBigBuy08, tokenAgeSecSinceFirstBigBuy05, tokenAgeSecSinceFirstBigBuy08, tradedBlkCountSinceFirstBigBuy05, tradedBlkCountSinceFirstBigBuy08, tradesPerSecSinceFirstBigBuy05, tradesPerSecSinceFirstBigBuy08, minMaxBlockSpanSinceFirstBigBuy05, minMaxBlockSpanSinceFirstBigBuy08, launchToFirstBigBuy05Sec, launchToFirstBigBuy08Sec, curBlockBuyBnb, curBlockChgPct, curBlockSellBundleDump, curBlockSellSharePct, curBlockTotalBnb, peakMcapBnb, prevBlockChgPct, prevBlockSellSharePct, sellStreakBlocks, blockGapLe1Pct16, blockGapLe1Pct64, blockLiquidityCv, blockLiquidityMedBnb`

#### M1-T4f（36）
`buyPrice, buyPriceBnb, buySignalAt, buyExecutedAt, buyExecutedPriceBnb, holdDuration, realHoldDuration, profitPercent, highestPriceSinceLastBuy, drawdownFromHighestSinceLastBuy, peakMarketCapSinceLastBuy, entryMarketCap, highestHolderCountSinceLastBuy, holderDrawdownFromHighestSinceLastBuy, peakProfitPct, secSincePeak, mcapPeakBnb, secSinceMcapPeak, mcapRiseHalfSec, tokenAgeAtMcap40Sec, sinceEntryEqualBundleWallets, sinceEntryFamousLaunchZoneBuyBnb, sinceEntryFamousLaunchZoneNetBnb, sinceEntryFamousLaunchZoneSellBnb, sinceEntryFamousNearLaunchBuyBnb, sinceEntryFamousNearLaunchBuys, secSinceEntrySmallSellBundle, entrySmallSellBundleWallets, entryActTotalBnb30s, entryWeakZhuangShape, entryPremiseFailed, boughtByPointType, lastExitKind, secSinceLastExit, lastExitWeakZhuang, rebought`

#### M1-T4g（31）
`dipActive, dipPreHighMcap, dipReboundPct, dipTriggerDropPct, shakeoutReclaim, mmShapeBrokenSec, mmShapeBrokenStrictSec, secSinceOrganicShape, postPeakBuyBnb, postPeakLiqPct, postPeakLowAgeSec, postPeakSmallBuyShareBnbPct, postPeakSmallBuyShareCntPct, reboundFromPostPeakLowPct, maxDrawdownFromPeakPct, upLegNetBnb, waveBuyerStillLongPct, marketActiveBuyers10m, marketActiveSellers10m, marketActiveWallets10m, marketAvgTradeBnb10m, marketBnbPerWallet10m, marketBuyBnb10m, marketDeathRate30m, marketFlowBsRatio10m, marketNewbornCount1h, marketRocketRate30m, marketSellBnb10m, marketTotalBnb10m, marketTradeCount10m, marketYoungMeanRet30m`

#### M1-T4h（67）
`cheatAbnormalBehaviorRatio, cheatActivityLevel, cheatAmountTiering, cheatAnchorBuySellRatio, cheatBlocked, cheatBundledDominance, cheatBurstMaxGapSec, cheatBurstSpikeConcentration, cheatBurstWaveBuyBnb, cheatBurstWaveWallets, cheatBuyerWalletCount, cheatClusterHoldSupplyPct, cheatCoordinatedSellBack, cheatCreatorFrontRun, cheatCreatorPeakHoldSupplyPct, cheatEqualAmountSplit, cheatEqualBandHoldCircPct, cheatEqualBandHoldPct, cheatExactEqualBlockBuyPct, cheatGrade, cheatHoldingsBalance, cheatInsiderSellBuyPct, cheatInsiderSellPct, cheatInsiderSellWallets, cheatInsiderSupplyCodeLevel, cheatInsiderSupplySell, cheatMaxBlockBuyCount, cheatMaxBlockBuyPct, cheatMaxBlockPreGapSec, cheatNoBuySellPct, cheatNoBuySellVolumePctExCreator, cheatNoBuySellWalletsExCreator, cheatRouterEntryBuyPct, cheatSameAmountWalletPct, cheatSameBlockBuyWave, cheatSameBlockHoldCircPct, cheatSameBlockHoldPct, cheatSellDispersion, cheatSlowGrindPump, cheatSpikeBuyPctInBurst, cheatSpikeHoldPctAll, cheatStallBurstWave, cheatStrongBackerPressure, cheatStrongbackerLike, cheatT1PlusClusterSupplyPct, cheatTop1HoldCircPct, cheatTop1HoldSupplyPct, cheatTop1Top2FirstBuyGapSec, cheatTop1Top2HoldSupplyPct, cheatTop2HoldSupplyPct, cheatUnhealthyGrades, cheatWashPair, cheatWashPairBuyPct, cheatWashPairCodeLevel, cheatWashPairCount, cheatWashPairSellPct, preCheatResult, bpHolderConcentration, factorPreBuyBlocked, factorPreBuyReason, narrativeCategory, narrativeRating, narrativeRetryDue, narrativeRounds, narrativeSuperIp, narrativeSuperIpSlogan, issuerAccountState`

### 5.3 无现成单测 / 弱覆盖键风险清单

- **任何 test 文件均未出现（14）**：`collectionPrice`、`highestHolderCountSinceLastBuy`、`holderDrawdownFromHighestSinceLastBuy`、`trendCV`、`trendConsecutiveDowns`、`trendDataPoints`、`trendDrawdownFromWindowHigh`、`trendMedianUp`、`trendPriceUp`、`trendRecentDownCount`、`trendRecentDownRatio`、`trendRiseRatio`、`trendStrengthScore`、`txVolumeU24h`。
  - 说明：trend* 系列多数在 `_test_fourmeme_fa_factors.cjs` 的基线对拍里随整表 Object.is 间接覆盖（若基线脚本 include 整表），但**无独立断言**；`collectionPrice` / `highestHolderCount*` / `holderDrawdown*` / `txVolumeU24h` 连文本都未出现 → P0 风险，Rust 实现必须补专门 fixture。
- **仅在非 FA 测试出现（7）**：`dataCollectionRound`、`drawdownFromHighest`、`highestPriceSinceLastBuy`、`highestPriceTimestamp`、`launchPrice`、`tvl`、`tweetAuthorType`。
  - 除 `drawdownFromHighest`/`highestPriceSinceLastBuy` 可能在引擎/回测测试中间接断言外，其余缺行为级对拍 → P1 风险。
- **仅 1 个 test 文件提及（36）**：除上述外主要分布在 `_test_fourmeme_fa_factors.cjs` 的键集白名单/基线 diff（27 个：`bpHolderConcentration, cheatBuyerWalletCount, cheatEqualBandHoldCircPct, cheatInsiderSellBuyPct, cheatInsiderSellPct, cheatInsiderSellWallets, cheatInsiderSupplyCodeLevel, cheatNoBuySellVolumePctExCreator, cheatNoBuySellWalletsExCreator, cheatSameBlockHoldCircPct, cheatWashPairCodeLevel, dipPreHighMcap, factorPreBuyBlocked, factorPreBuyReason, famousEarlyBuySharePct, famousHolderBuyBnb, famousHolderHoldSharePct, famousHolderSinceBuySec, famousPartialBuyBnb, famousPartialBuyN, famousPartialHoldSharePct, famousPartialSinceBuySec, famousSwingBuyN, famousSwingSinceBuySec, idleSecSinceLastTick, smartBotCount, top5HolderShare`）。
  - 这些键多属「整表探针收录/基线零 diff」覆盖，缺数值分支断言 → 需专门 fixture 覆盖正/负/空证据三态。
- 其余 426 键有 ≥2 个 test 文件提及，但**提及 ≠ 逐分支覆盖**：QA 的差分 fuzz 与 per-slice golden 仍为必需（不得仅以现有单测通过为验收）。

---

## 6. 切片计划（M1-T4a … M1-T4i）

> 每片要求：① 零 DB/零网络；② 现有 JS 对应单测作为 oracle 全部重放（行为断言迁移）；③ 产出 `rust/fixtures/fa/<slice>/*.json` 或登记 `docs/rust-migration/fixture-index.json`（大 fixture 只在 182 录制，sha256 入索引）；④ 与 JS 严格对拍（非浮点 bit 一致，浮点 abs/rel ≤1e-9，另对舍入键做精确值断言）；⑤ 不碰其它切片语义。

### M1-T4a — 核心骨架 + 基础因子（38 键）+ 全部 API 壳
- 范围：constructor/config/factorParams 合并、state 结构（全部字段，含为后续片预留字段）、registerToken、`_graduationFundsThreshold/Progress`、`_perTokenLaunch`、`_fitFlapP0`/`_loadFlapP0Cache`（缓存可抽为可选 I/O 接口）、`setLaunchPriceBnb`、`getStats`、`_createEmptyState`、`_acceptPrice`、`_pruneRecentTicks`、`_pruneActivityEvents`、`_pruneBundleEvents`、`pruneStaleTokens`（含跨 prune 实例级 map）、`noteGraduation`、`_lifetimeVolumes`、`getFactorKeys`、`buildFactorMap`/`buildTriggerFactorMap` 门面、preFilter/shouldSkipTickBuild、processTick 骨架（参数校验/计数/首 tick/首块/链序水位/outlier/reliable/价格追踪/emit 事件形状）、`_applyWalletAggregation` 骨架（holders 等 F0 写入 + wallet 净持仓增量 + K 组）、applyWalletTick fail-loud。
- 依赖：`launch-price.js`（resolve/floor；fitFlapP0 可拆独立子片）、`aggregator-routers.js` 常量；Rust 基础类型/时钟/Decimal（richer-core）；名单 loader 的接口抽象（本片先实现注入面与默认空/未加载态）。
- 测试：`_test_fourmeme_fa_factors.cjs`、`_test_fa_wallet_denomination.cjs`、`_test_circ_denominator_cap.cjs`、`_test_lifetime_volume_keys.cjs`、`_test_token_age_sec.cjs`、`_test_holders_ex_dust.cjs`、`_test_launch_price_p0.cjs`、`_test_graduation_sell_and_anchor.cjs`、`_test_gang_graduation_progress.cjs`、`_test_backtest_fa_prune.cjs`、`_test_fa_prefilter.cjs`、`_test_live_prefilter_parity.cjs`、`_test_fa_deferred_wallet_feeding.cjs`（骨架部分）、`_test_circ_denominator_cap.cjs`。
- Fixture：`fa-t4a-basic-001`（register→tick 序列→build 检查点，含 created 晚于首 tick / 缺 createdAtMs 注入钟）；`fa-t4a-prefilter-001`（多区间并集、边界、持仓不跳、计数）；`fa-t4a-prune-001`（复流重锚保留 lifetime/tradedBlock 链）；`fa-t4a-p0-001`（flap 首 35 笔拟合逐位，含缓存命中/未命中同值）。
- 风险：`createdAtMs`/`buyTime` 缺省时钟；`toFixed`；`fitFlapP0Bnb` 的 PRNG 与 1800 轮迭代 float 次序；`pruneStaleTokens` 容量淘汰排序（按 lastAlive 升序，相等时 JS sort 稳定性需保持）。

### M1-T4b — 活跃度/流量/静默/burst/块窗/动量（82 键）
- 范围：`_activityFactors`（全部 act*/split/tail/anchor/buyTickBnb）、`_tinyBuyCrowdFactors`、`_scanRecentTicks`、`_netBuyWinFactors`、`_blkNetBuyRatioPct`、`_tradedBlkWin30s/60s`、processTick 的 quiet 族/burst 波/gap/substantial 水位状态机、**`_relPriceTrend` push/prune 与 `_max5sRisePct`/`_max10sDropPct`、动量纯函数（`_chgOfWindow`/`_reboundFromWindowLow`/`_priceMaSlopeOf`/`_max5sRiseOfLast`/`_max10sDropOf`）、块收盘/涨跌链（L3029–3087）与 block gap**、`_recentTicks` 调 `_pruneRecentTicks`、`_applyWalletAggregation` 的 `_activityEvents/_blkFlow/_actBlockTs/_walletFirstSeenTs` 写入点与 `_pruneActivityEvents` 调用点（**prune 本体 T4a**）、相关 chg/priceMa/rebound/crash/rise 读点、`priceBackToAlmostLaunch`（T4b 实现锚 API+helper/分片验收；T4h 接线）。
- 依赖：T4a 的 state/事件环/时钟与 `_tradedBlockPrices` 链（保留 process_tick.rs 现有 34.2）、prune 本体；T4b 写点精确交错序 `push → _updateDipState(T4g) → _tradedBlockPrices(T4a) → max5s → max10s → prune → trend 回调(T4c)`；`_positions` 最小种子自持（T4f 扩展）；**T4c/T4e 只读复用（不双写；T4e 用独立 `_blkCur`）——待 Lead 签字，同步 T4a/T4c spec，T4e spec 落盘时签收**。
- 测试：`_test_activity_window_factors.cjs`（A–G/L；H1 基线红）、`_test_activity_window_multi.cjs`、`_test_tiny_buy_crowd_arm.cjs`、`_test_dust_padded_crowd_arm.cjs`（E2/E4）、`_test_burst_wave_factors.cjs`、`_test_netbuy_window_factors.cjs`、`_test_anchor_tick_chain_order.cjs`、`_test_split_buy_arm.cjs`、`_test_stall_sell_leg.cjs`（B）、`_test_signal_source_factors.cjs`（D/I/J）、`_test_mm_tail_quiet_arm.cjs`（D1 T4b 段；基线红）、`_test_mm_recent_block_rise.cjs`、`_test_max10s_drop_factor.cjs`（A/B/C/E；D4 红）、`_test_price_ma_slope.cjs`、`_test_rebound_from_low5s.cjs`、`_test_fa_early_trades_factors.cjs`（A–E；F5 红）、`_test_gmgn_router_share.cjs`、`_test_mm_heavy_sell_pressure_arm.cjs`、`_test_recent_ticks_scan.cjs`、`_test_early_pullback_hold_refined_factors.cjs`、`_test_high_hold_gap90_arm.cjs`（A；基线红）、`_test_high_hold_gate_arms.cjs`（B4b；基线红）、`_test_fourmeme_fa_factors.cjs`（行为段，不依赖 `git show 7cbbdee`）、`_test_cheat_gate_engine.cjs`（T4h 集成 0/1）。**不属 T4b 重放**：`_test_burst_cooldown_exit`（T4f `_bcRing/_bcArm`）、`_test_traded_block_chg`/`_test_leg_gap_split_shape`（T4c）、`_test_wash_wallet_arm`（T4a/T4d）。
- Fixture：`fa-t4b-default-001`（空态 41 null + 41 zero 精确分组）、`fa-t4b-window-001`（边界 now-W 计入/now-W-1 不含；直推/defer 同序/乱序 apply 分别录期望；§2.5 三类键）、`fa-t4b-anchor-001`（同秒多笔 (ts,bn,li) 定序，完全同位后入环胜；无坐标到达序）、`fa-t4b-quiet-burst-001`（双状态机独立阈值 60s/30s、ts guard、负阈值 quirk）、`fa-t4b-quietexit-001`（直推/defer-all/交错 apply 分别录；OthersBuyBnb 首真值断言）、`fa-t4b-momentum-001`（`_positions` 种子 + 动量/裁剪）、`fa-t4b-priceback-001`（默认 null + 锚 API + helper 0/1 真值表）、`fa-t4b-defer-order-001`（三类键逐臂）、`fa-t4b-tiny-001`、`fa-t4b-substantial-001`、`fa-t4b-block-001`、`fa-t4b-blockwin-gap-001`、`fa-t4b-netbuy-router-001`、`fa-t4b-gap-idle-001`、`fa-t4b-window-multi-001`、`fa-t4b-params-001`、`fa-t4b-emit-errors-001`、`fa-t4b-random-001..N`。
- 风险：双状态机在**更新 lastTickAt 前**判 gap（顺序敏感）；`quietExit*` 五键在 quiet 触发时定格、defer 不重算；`tradesNetBuy*` 尾窗按到达序不收敛；`applyWalletTick` emit 用旧 `tick.timestamp`；`_activityEvents` 裁剪 floor=`max(netBuyWinTrades,netBuyWinLongTrades,32)` 永保尾笔且按到达序裁；`anchorTickIsBuy` 的 `>=` li tie 规则；`tinyBuyCrowd` 无上界、`activity` 口径含尘/无 priceReliable 过滤；harness 需 slice/expectIds 参数化 + `pruneRelPriceTrend` op + `encode.rs` 新字段。

### M1-T4c — 趋势/价格锚/腿/RSI/holderTrend/holderHistory（80 键）
- 范围：`_trendCognitionFactors`（rise/fall/fallAfterEntry/flex/leg gap/surge/swing/concentration/tailJump/tradedBlkConc）、`_flexFallLegFactors`、`_blockRiseLegFactors`、`_tradedBlockChgFactors`、`windowFloorStats`/`_dualWindowFloorStats`、`_detectSwingsOnArr`/`_trendSwingsOf`、`_rsi`、`_median`/`_olsSlope`、holderTrend 三件套（snapshot/defer 事件重放/ExSniper）、`_holderHistoryFactors` + defer 重建、TrendDetector 与 HolderTrendDetector 以纯函数迁入（或依赖更强 crate — OPEN-QUESTION）、`detectSwings` 纯函数。**T4c 只读 `_relPriceTrend`/`_relPriceTrendLastPruned` 与 T4b 动量纯函数（不重写）；价格段只写 34.2e 回调族（L2894–2902），不得写 T4b 块链。**
- 依赖：T4b 价格可靠链（`_relPriceTrend` push/prune）、T4a `_tradedBlockPrices` 链与 `_relFirstPriceBnb`/`_minRelPriceBnb`、T4f 的 pos 锚（AfterEntry 两族读 pos.buySignalAt/buyTime/buyPriceBnb）。`TrendDetector.js`/`HolderTrendDetector.js`/`buy-point-snapshot.detectSwings`。
- 测试：`_test_uptrend_cognition_factors.cjs`（尤其 E 段随机序列单调队列暴力对拍）、`_test_holder_trend_slot_series.cjs`、`_test_holder_series_rebuild.cjs`、`_test_traded_block_chg.cjs`、`_test_traded_block_prune_survival.cjs`、`_test_block_rise_leg.cjs`、`_test_flex_fall_leg.cjs`、`_test_current_vs_launch_factor.cjs`、`_test_mcap_bnb_domain.cjs`、`_test_mega_cap_first_reach.cjs`、`_test_mm_holder_history_gates.cjs`、`_test_mm_holder_recent4_weak_arm.cjs`、`_test_high_hold_gap90_arm.cjs`、`_test_high_hold_rise_leg_condition.cjs`、`_test_high_hold_retail.cjs`、`_test_mm_late_type.cjs`、`_test_mm_shakeout_reclaim.cjs`、`_test_fourmeme_fa_factors.cjs`（trend/RSI 部分）。
- Fixture：`fa-t4c-swings-001`（zigzag 阈值 5% 边界、单调序列 lastDir=0 早退）；`fa-t4c-fallmax-001`（3s 窗口端点包含、腿级锁存）；`fa-t4c-conc-001`（10s 桶起点切 vs 终点切、长腿快速路径 ≥64 点）；`fa-t4c-holdertrend-001`（defer 乱序 8 块重放 ≡ 正序）；`fa-t4c-holderhist-001`（回撤 3/3/4/2000/5 边界与 bestSpeed 选择）；`fa-t4c-anchor-001`（floor 锚：常量/首买/滚动最低，缺锚 null）；`fa-t4c-trenddet-001`（CV/slope/strength 逐位）。
- 风险：`detectSwings` 与 `_detectSwingsOnArr` 的字段适配（`{ts,price}` vs `{dt,priceBnb}`）与稳定排序；单调双端队列窗含端点 `ts` 差 `<=`；`riseConcentrationPct` 的两条路径（`arr.length>64 && K>1` 优化路径 vs 直扫）必须逐位一致；`holderTrend` 跨 0 计数增量与重建等价；TrendDetector 内部对 Infinity/maxDataPoints 的处理。

### M1-T4d — 集中度/钱包聚合/名单族（75 键）
- 范围：`_applyWalletAggregation` 剩余全部（holderCount/holderCountExDust/bigBuyers/第一笔大买家/fresh 持仓、K 组、GMGN 画像、walletDump/dumpBest、smartPosPeak、famousGrp 持仓、dev、slowDev、_walletEvents、_bcRing、equalBundle、`_walletNetTokens` 等）；`_noteFollowCrowd`/`_noteFamousLifetimeBuy`/`_noteSmartLifetimeBuy`/`_noteFamousFlow`/`_famousSellWindowBnb`/`_noteSmartPosition`/`_smartPosStep`/`_smartPosReplay`/`_noteSmartFlow`/`_smartSellWindowBnb`/`_isInflowWallet`/`_noteSmartInflow`/`_evalInflowEvent`/`_noteFamousLaunchZoneFlow`/`_countFamousNearLaunchBuy`；`_dumpScan`/`_dumpTouch`；名单 loader 的 Rust 等价（纯加载接口 + 注入面，DB 查询归 config/engine 层）。
- 依赖：T4a 的 state/事件写点；名单快照文件（10 个 JSON + fresh winrates 注入）；`DumpBest` 并列地址升序规则。
- 测试：`_test_famous_share_factors.cjs`、`_test_famous_behavior_factors.cjs`、`_test_famous_follow_slot.cjs`、`_test_copy_wallet_roster_factors.cjs`、`_test_sybil_cluster_factor.cjs`、`_test_notorious_wallet.cjs`、`_test_cheat_crew_roster.cjs`、`_test_gmgn_user_pct_factor.cjs`、`_test_gmgn_profiled_pct.cjs`、`_test_gmgn_router_share.cjs`、`_test_smart_inflow_factors.cjs`、`_test_smart_money_trend_climb.cjs`、`_test_smart_unwound_release.cjs`、`_test_creator_reserve_retired.cjs`、`_test_top2_holder_circ.cjs`、`_test_top_holder_supply.cjs`、`_test_dev_unwound_arm.cjs`、`_test_wallet_net_single_pass.cjs`、`_test_k_group_no_materialize.cjs`、`_test_golden_pit_factors.cjs`、`_test_mm_big_buyer_dumping_arm.cjs`、`_test_mm_famous_heavy_arm.cjs`、`_test_mm_notorious_holder_arm.cjs`、`_test_mm_machine_net_buy_heavy_arm.cjs`、`_test_fa_factor_map_hot_path.cjs`（dump 指针 150 随机序列 + 4 乱序）。
- Fixture：`fa-t4d-rosters-001`（全 10 名单注入 + behavior 分组 + fresh winrates；含名单缺/空/未加载三态）；`fa-t4d-holders-001`（holderCount 跨 0 ±1、dust 边界、净持仓乱序收敛）；`fa-t4d-dump-001`（随机序列直推/两阶段/乱序 + 并列地址升序）；`fa-t4d-famous-001`（2s follow 窗、16 锚驱逐旧锚入 max；sell 挂起/买入续命/晚到买不清）；`fa-t4d-smartpos-001`（链序策略：有块号 block*1e7+li vs 无块号到达序）；`fa-t4d-inflow-001`（实体合并/接力容差/在场腿 ratio 0 vs 0.05）。
- 风险：名单缺失语义方向（copyWallet null fail-closed vs famousCopy 空 Set fail-open；严禁统一兜底）；`_walletNetTokens` 迭代序对 Σ/top20 tie 的影响；famousHoldShare 分母 Σ正净；`famousCopyWalletSupplyPct` 与 `notoriousWalletSupplyPct` 的 totalSupply 缺失 null；`smartPosPeak` 事件回放顺序与 `_noteSmartPosition` 增量等价；`_dumpBest` 增量维护与全量重扫等价（测试用打桩计数扫描次数）。

### M1-T4e — 捆绑/launch/首块/块表/当前块/entrySmallSell（81 键）
- 范围：`_buyBlockTrack`/`_buyBlockJudge`/`_registerClosedBuyBlock`/`_buyBlockWinSharePct`、`_bundleTrackBlock`/`_bundleEvalBlock`、`_noteSameBlockEqBnbPair`、`_roundTripNoteTick`（`rtApproxEq`/`rtAmountKey`，T326 原数往返 + 桶增量）、`_trackSmallBundle5Block`、`_trackEqualBundleBuy`/`_settleEqualBundleBlock`、`_bundleClusterFactors`、`_launchWindowAdvance`/`_launchBundleFactors`、`_firstBigBuySinceFactors`、`_sweepBlockStats`、`_trackEntrySmallSellBundle`、`_updateCurBlockTick`/`Reliable`（**独立状态 `_blkCur`/`_prevClosedBlkClose`/`_prevBlockStat`**）、`_curBlockPriceFactors`/`_prevBlockPriceFactors`/`_peakMcapFactor`、`_curBlockSellBundleDump`、`_entrySmallSellBundleFactors`、`_sellBlockMap`/`_blockLiqMap`/`_blockBuyWalletBnbAll`/`_blockBuyWalletsAll`/`_evenBuyBuckets` 写点。
- 依赖：T4a 价格段块登记（`_blockFirstTsAll`/`_blockTickCountAll`/`_blockLiqMap`）、T4d 钱包段写点、`entry-small-sell-bundle-exit` 常量、T4f pos 锚（entrySmallSell 读点）。**跨切片边界（QA T4b B2）**：T4b 块收盘/涨跌链（`_curBlock*/_prevBlockClose/_maxBlock*/_blockRiseRing/_blockCloseRing`，L3029–3087）归 T4b，**T4e 不读不写**（T4e `curBlock*/prevBlock*` 键由自有 `_blkCur*` 状态产生）；**T4e 切片 spec 落盘时必须签收此边界与 T4a/T4c 同款同步**。
- 测试：`_test_bundle_block_density.cjs`、`_test_bundle_cluster_factors.cjs`、`_test_launch_bundle_factors.cjs`、`_test_even_cluster_factors.cjs`、`_test_first_block_buy_supply_pct.cjs`、`_test_mm_first_block_pump_fade_arm.cjs`、`_test_mm_first_block_small_bundle_arm.cjs`、`_test_mm_micro_bundle_streak.cjs`、`_test_mm_multi_wallet_bundle_arm.cjs`、`_test_mm_small_bundle_share_high_arm.cjs`、`_test_mm_thin_main_blocks_arm.cjs`、`_test_mm_uniform_buy_amount.cjs`、`_test_mm_first_big_buy_blocks_arm.cjs`、`_test_mm_first_big_buy_stale_arm.cjs`、`_test_mm_double_giant_block.cjs`、`_test_mm_giant_buy_block_arm.cjs`、`_test_mm_low_block_liquidity_arm.cjs`、`_test_mm_pure_pair_arm.cjs`、`_test_mm_split_t409.cjs`、`_test_sellpoint_cur_block_factors.cjs`、`_test_sellpoint_round0d_types.cjs`、`_test_sellpoint_round0e_types.cjs`、`_test_round0f_cur_block_buy.cjs`、`_test_round0f_types.cjs`、`_test_entry_small_sell_bundle_exit.cjs`、`_test_post_fill_wash_exit.cjs`、`_test_post_fill_rt_wave_exit.cjs`、`_test_t280g_bundle_pump_exit.cjs`、`_test_traded_block_prune_survival.cjs`、`_test_launch_price_p0.cjs`。
- Fixture：`fa-t4e-orders-001`（直推 vs 钱包段乱序回推，`bundle*`/`_buyBlocks`/`bundleCluster*` 逐键相同；含事故 B8 形状）；`fa-t4e-launch-001`（出生窗关闭冻结一次，触发行不入窗；上限 5000）；`fa-t4e-eqbnb-001`（同块卖→买 |ln|≤1e-6、li 卖先买后、每卖一次、KEEP 16 块）；`fa-t4e-roundtrip-001`（toPrecision(10) 桶、同/跨钱包）；`fa-t4e-curblock-001`（迟到旧块丢弃/新块结算/可靠收盘 carry-forward/连续卖块 streak）；`fa-t4e-entrysmall-001`（10 钱包/0.015~0.15/无前买 ≥80%、loose05 分支、剪枝 120s）。
- 风险：块表「订单无关」是核心防线（`_buyBlockTrack` 闭合/差量修正）；`_blockBuyAgg.wallets` 与 `_maxBuyBlockWallets` 同引用语义（后续自动并入）；`rtApproxEq` 相对 1e-9 与 `toPrecision(10)` 的字符串化；`_roundTripNoteTick` 桶增量（`buyMin`/`sells`/`c` 变化时重算 min1/min2）；`_launchBundleFactors` 冻结后写点停止（_launchWindowClosed 检查所有分支）；`firstBigBuySince` 该块已滑出保留链时仅返回保留链后缀计数（注释明示下界语义）。

### M1-T4f — 持仓/入场/离场状态 + 硬出口只读 API（36 键）
- 范围：`_positionFactors`、`setBuyState`/`clearBuyState`、pending fire（markBuyFire/clearBuyFire）、entry premise 全 API、markBoughtByPointType/markEntryActivity/markEntryWeakZhuang/markLastExitKind/markLastExitWeakZhuang/markRebought、`_noteSlamEvent`/`getSlamNoCoverExit`、`getFirstBlockBuyerExit`/`clearFirstBlockBuyerExit`、`getPostFillBuyStats/WashStats/RtWaveStats`、`getHolderFactors`/`getOpenPositions`、`_firstBlockBuyerBnb` 与 `_fbExitAt` 锁存（wallet 段代码在 T4d 但语义/读点在本片；接口需协作）、`_nbAnchorMs/_nbCumBnb`、`_pw*` 锚。
- 依赖：T4a `registerToken`/state；T4d wallet 段（`_rtWalletBuyTok/SellTok`、`_sbEqBnbPairCount`、`_firstBlockBuyerBnb`）；T4e `_sbEqBnb*`；slam 常量。
- 测试：`_test_entry_premise.cjs`、`_test_entry_activity_latch.cjs`、`_test_entry_market_cap.cjs`、`_test_corrective_reentry.cjs`、`_test_bought_by_point_type.cjs`、`_test_first_block_exit.cjs`、`_test_post_fill_wash_exit.cjs`、`_test_post_fill_rt_wave_exit.cjs`、`_test_early_slam_exit.cjs`、`_test_mm_no_buy_exit.cjs`、`_test_burst_cooldown_exit.cjs`、`_test_prebuy_peak_backfill.cjs`、`_test_sec_since_peak.cjs`、`_test_mcap_arc_exit.cjs`、`_test_mega_cap_first_reach.cjs`、`_test_mm_strong_shape_lost.cjs`、`_test_entry_small_sell_bundle_exit.cjs`、`_test_graduation_sell_and_anchor.cjs`、`_test_since_entry_factors.cjs`、`_test_since_entry_bundle_wave.cjs`、`_test_high_profit_no_backing_exit.cjs`、`_test_peak_mcap_factor.cjs`。
- Fixture：`fa-t4f-position-001`（多仓 positionKey、最新仓顶层、补买不覆盖 entryMarketCap/mcap40 写一次）；`fa-t4f-firebackfill-001`（markBuyFire→setBuyState 回填 peakAny/peakRel；无 mark 退化 bit 一致）；`fa-t4f-premise-001`（待确认/超时严格大于/confirmed/failed/checking/confirmGate、revertEntryAnchors 复位、clearBuyState 清）；`fa-t4f-hardexit-001`（firstBlockExit 锁存窗口与 rtApproxEq；postFill 两读点；_nbCumBnb 整秒+1000 起点；slam 环排序重放/只认最后事件）；`fa-t4f-burst-001`（arm/view/默认 cfg/ownWallets 小写与排除；clear 与 position 清空联动）。
- 风险：`setBuyState` 内两处 `Date.now()` 缺省（`initBuyTime`, `highestPriceSinceBuyAt`, `highestHoldersSinceBuyAt`）——必须注入；`markEntryActivity` as-of 严格上下界 `[asOf-30000, asOf]`（与普通 act 窗无上界不同）；`markLastExitKind` kind 白名单；`_fbExitAt` 锁存依赖 `_lastPositionKey` 对应 pos（多仓语义）；`getSlamNoCoverExit` 命中事件必须等于排序后的最后一条（`ts/bn/li` 三元比较，含 null 比较语义 `hit.hitMs !== last.ts || ...`）。

### M1-T4g — 状态机派生 + 市场截面（31 键）
- 范围：`_updateDipState` + dip/shakeout 读点；`_noteMmShapeState`/`Strict` + `_mmShapeBroken*SecAt` + `mm-shape-monitor` 两纯函数；`_noteOrganicShapeState`/`_isOrganicShapeMatched`；EPR 族 7025–7243（价格段 `_eprOnPriceRow`/钱包段 `_eprOnWalletRow`/pending heap/rebuild）；峰后流动性 `postPeakLiqPctOf` + 峰后买入累计写点；市场截面 5735–5901（含 `setMarketFeedEnabled` 单例语义与分钟桶 memo）。
- 依赖：T4a/T4b 的价格可靠链/`_recentTicks`/市场 feed；T4c factor 表（mmShape/organic 判据读本帧 factors）；`mm-shape-monitor`。
- 测试：`_test_mm_late_type.cjs`、`_test_mm_shakeout_reclaim.cjs`、`_test_mm_shape_monitor.cjs`、`_test_mm_strong_shape_lost.cjs`、`_test_organic_shape_memory.cjs`、`_test_epr_absorption.cjs`、`_test_epr_absorption_arms.cjs`、`_test_epr_absorption_combo.cjs`、`_test_early_pullback_hold_refined.cjs`、`_test_early_pullback_hold_refined_factors.cjs`、`_test_market_regime.cjs`、`_test_market_newborn_hot_arm.cjs`、`_test_mm_post_peak_dry_arm.cjs`、`_test_mm_post_peak_small_buy_dominant_arm.cjs`、`_test_mm_burst_then_dry_arm.cjs`、`_test_t429_momentum_types.cjs`、`_test_tiny_buy_crowd_arm.cjs`（buyTickBnb 关联部分）。
- Fixture：`fa-t4g-dip-001`（-12% 触发/15s 存活/60s 冷却/收复站稳边界）；`fa-t4g-mmshape-001`（loose/strict 三态、now 回退不推进、同 now 重评、完整路径推进 vs neededKeys 只读）；`fa-t4g-organic-001`（14 子句真/假/null；12 依赖键强制物化；latch 永不回退；secSinceOrganicShape 2 位小数）；`fa-t4g-epr-001`（峰后低点、pending wallet 乱序合并、非数据面行排除）；`fa-t4g-postpeak-001`（新可靠峰清零、峰 tick 不计、600s 窗、小单线）；`fa-t4g-market-001`（未 feed 全 null；feed 后分钟桶同值；cohort<30 null；death/rocket/flow 边界）。
- 风险：`_buildFactorMap` 状态推进（mmShape/organic）必须只在完整路径执行；`setMarketFeedEnabled` 模块级单例在测试间 reset；`postPeakLiqPctOf` 使用稀疏数组（下标秒、峰值秒后非零秒中位；无后续成交 null）；EPR 的 `_eprPendingWallet` key 生成（`block_number:log_index:tx?` 需核对 `_eprTickKey`）与零值时间戳边界。

### M1-T4h — 注入投影与停用模块耦合（67 键）
- 范围：`_buildFactorMap` 11806–12088 全投影块；静态 set/get/clear（narrative/accountHealth/gmgnEntry/cheat/factorPreBuy/markCheatGateEvaluated）；`CHEAT_LEVEL_SCORES` 映射、cheat 键默认/数值常量（需与 cheat-grade 常量对拍）、`bpHolderConcentration` 调 `holder-concentration-factor.judgeHolderConcentration`；`preCheatResult`/`priceBackToAlmostLaunch` 状态；`narrativeRetryDue` 的 `_narrativeFactorConfig` 与 `now` 入参语义。
- 依赖：`cheat-grade.js`（仅常量）；`holder-concentration-factor.js`（函数）；无叙事/Jev/服务端运行时依赖（snapshot 由引擎/回测注入）。**默认态（无注入）**：narrative* null；issuerAccountState null；gmgnEntryChecked 0/Present null/计数 null；cheat* 见 §5.F7 默认；factorPreBuy* null；bpHolderConcentration null；preCheatResult null；priceBackToAlmostLaunch null（无锚）。
- 测试：`_test_cheat_gate_engine.cjs`、`_test_cheat_grade.cjs`、`_test_cheat_detection_service.cjs`、`_test_fa_narrative_factors.cjs`、`_test_narrative_retry_config.cjs`、`_test_narrative_trigger_condition.cjs`（FA 投影部分）、`_test_fa_issuer_account_state.cjs`、`_test_gmgn_entry_check.cjs`、`_test_high_hold_gate_arms.cjs`、`_test_qhlt_filter_arms.cjs`、`_test_cheat_crew_roster.cjs`、`_test_dust_padded_crowd_arm.cjs`。
- Fixture：`fa-t4h-projections-001`（逐个 set snapshot → build 逐键断言；含 unknown/null/缺字段分别）；`fa-t4h-cheat-anchor-001`（markCheatGateEvaluated reset → currentVsLaunch 下降 min → priceBackToAlmostLaunch 0/1/null；单调 min 不再回到 >10）；`fa-t4h-default-001`（全不注入的默认投影，停用服务对拍）；`fa-t4h-bpholder-001`（judgeHolderConcentration 各输入与 vsLaunch 参数组合）。
- 风险：停用模块的**默认空值投影**必须逐字保留（narrativeRating null 使条件恒 false；issuerAccountState unknown 刻意投影 null；gmgnEntry unknown 不投影）；cheat 投影键与 `CHEAT_LEVEL_SCORES` 的键名/未知档 null；`priceBackToAlmostLaunch` 的写副作用（min 锚在 build 中更新——需要 `now`/状态机顺序一致）；`narrativeRetryDue` 公式依赖 config 的 Infinity/0 注入（回测禁重试）；`bpHolderConcentration` 的 `require` 耦合。

### M1-T4i — 子集快路径 / 触发预筛 / 热路径与键集完整性（0 新键，横切）
- 范围：`_canUseSubsetFactorMap`、`_buildSubsetFactorMap`（9192–9747）、`_SUBSET_FAST_KEY_LIST`/`_TRIGGER_CHEAP_KEY_LIST`/`_ORGANIC_SHAPE_DEPENDENCY_KEYS`、`buildTriggerFactorMap`、`getFactorKeys`、`_buildFactorMap(opts.neededKeys)` 条件门控、热路径结构约束（字面量禁对象展开——Rust 侧等价为禁止热路径动态分配/调试开销；性能门槛以 182 benchmark 对比 JS 或绝对预算锁定）。
- 依赖：所有切片的方法（子集快路径重写/复用各片纯函数）。
- 测试：`_test_backtest_trigger_factor_subset.cjs`（主包 92 键/当前包 56 键逐键 Object.is；全部键作为 neededKeys 的共有键对拍；TRIGGER_CHEAP_KEYS 与 12 有机依赖；key 数恰等）、`_test_fa_factor_map_hot_path.cjs`（结构锁 + 相对耗时 + dump 指针）、`_test_fa_backtest_speedups.cjs`、`_test_organic_shape_memory.cjs`、`_test_organic_shape_memory` I 段逐键 Object.is、`_test_fourmeme_fa_factors.cjs`（getFactorKeys 差集/键数）、`_test_backtest_tick_build_skip.cjs`、`_test_backtest_dust_tick_gate.cjs`、`_test_fa_prefilter.cjs`。
- Fixture：`fa-t4i-subset-001`（随机 tick 流；full vs subset(全 176 fast 键) 逐键 Object.is；subset 返回键数=requested∪12 依赖；未持仓前提；持仓票走 full）；`fa-t4i-cheap-001`（cheap 预筛 mayTrigger 三值逻辑与 evaluate 一致）；`fa-t4i-neededkeys-001`（full path with neededKeys：返回键集/值形状与 JS 逐键，含未请求键占位）；`fa-t4i-keys-001`（getFactorKeys 490 键集合 sha256=`07d95b...`）。
- 风险：子集路径必须与完整路径**逐键 Object.is**（不是容差近似；测试 B2 明确 Object.is）；子集路径不得推进 mmShape/latch（除 `_wantOrganicShape` 时推进 organic latch）；`_buildSubsetFactorMap` 中目前有 2 个键（`minVsFirstPricePct`、`maxTickGapAfter20TradesSec`）在函数内发射但不在 `_SUBSET_FAST_KEY_LIST`（经 `_canUseSubset` 不可达，属潜在漂移，见 OPEN-QUESTION）；热路径性能预算。

---

## 7. 对拍 fixture 设计

### 7.1 统一 fixture schema（建议 `rust/fixtures/fa/<slice>/<id>.json`；大 fixture 只在 182）

```json
{
  "fixtureId": "fa-t4b-window-001",
  "slice": "M1-T4b",
  "baselineCommit": "093732b3",
  "config": { "fourmemeWs": { "maxTrackedTokens": 1000, "factorParams": {} },
              "maintainClassifierTracks": false, "ignoreLaunchPriceBnb": false },
  "clock": { "defaultNowMs": 1700000000000 },
  "rosters": { "smartBot": ["0x…"], "sniper": ["0x…"], "copy": null, "famous": [], "famousBehavior": {"0x…":"swing"},
               "notorious": [], "smartMoney": [], "machine": [], "gmgnProfiled": [], "sybil": [], "cheatCrew": [],
               "freshWalletWinrates": {"0x…": 0} },
  "ops": [
    { "op": "setPreFilter", "ranges": [{"minAgeMinutes": 0, "maxAgeMinutes": 3}] },
    { "op": "setSubstantialTickBnb", "value": 0.01 },
    { "op": "setBurstCrewRingEnabled", "value": true },
    { "op": "setNarrativeFactors", "token": "0xt", "snapshot": { "rating": 2, "rounds": 1, "completedAt": 1700000000000, "accountOnly": false, "corpusEmpty": false, "inFlight": false, "category": null } },
    { "op": "registerToken", "token": "0xt", "info": { "createdAtMs": 1699999990000, "totalSupply": 1000000000, "creatorAddress": "0x…", "createTxHash": "0x…", "platform": "flap", "launchPriceBnb": 5.5e-9 } },
    { "op": "processTick", "tick": { "token_address": "0xt", "trade_type": "buy", "trader_address": "0x…", "sender_address": null, "price_bnb": 1e-8, "price_usd": 6e-6, "bnb_amount": 0.2, "token_amount": 2e7, "offers": 0, "funds_bnb": 0.2, "block_number": 100, "timestamp": 1700000001000, "tx_hash": "0x…", "log_index": 1 }, "opts": { "emitFactors": false, "deferWallet": true } },
    { "op": "applyWalletTick", "tick": { "…同上", "sender_address": "0xuser" }, "opts": { "emitFactors": false } },
    { "op": "markBuyFire", "token": "0xt", "firePriceBnb": 1e-8 },
    { "op": "setBuyState", "token": "0xt", "positionKey": "default", "buyState": { "buyPriceBnb": 1e-8, "buyPriceUsd": 6e-6, "buyTime": 1700000002000, "buySignalAt": 1700000001500, "buyExecutedPriceBnb": null } },
    { "op": "setEntryPremise", "token": "0xt", "premise": { "confirmTypeId": "market_maker_regular_pit", "sinceMs": 1700000002000, "timeoutMs": 3000, "confirmGate": false } },
    { "op": "markEntryPremiseChecking", "token": "0xt" },
    { "op": "releaseEntryPremiseChecking", "token": "0xt" },
    { "op": "markEntryPremiseFailed", "token": "0xt" },
    { "op": "armBurstCooldown", "token": "0xt", "t0Ms": 1700000002000, "ownWallets": [] },
    { "op": "noteGraduation", "token": "0xt", "fundsBnb": 15.99, "quoteToken": null },
    { "op": "buildFactorMap", "token": "0xt", "now": 1700000009000, "expectId": "snap-1" },
    { "op": "buildTriggerFactorMap", "token": "0xt", "now": 1700000009000, "neededKeys": ["age", "actTotalBnb", "secSinceOrganicShape"], "expectId": "sub-1" },
    { "op": "getSlamNoCoverExit", "token": "0xt", "nowMs": 1700000009000, "expectId": "slam-1" },
    { "op": "getFirstBlockBuyerExit", "token": "0xt", "expectId": "fb-1" },
    { "op": "getPostFillBuyStats", "token": "0xt", "expectId": "pfb-1" },
    { "op": "getPostFillWashStats", "token": "0xt", "expectId": "pfw-1" },
    { "op": "getPostFillRtWaveStats", "token": "0xt", "nowMs": 1700000009000, "expectId": "pfr-1" },
    { "op": "getBurstCooldownView", "token": "0xt", "expectId": "bc-1" },
    { "op": "getHolderFactors", "token": "0xt", "positionKey": "default", "now": 1700000009000, "expectId": "hof-1" },
    { "op": "pruneStaleTokens", "maxAgeMs": 3600000, "heldTokens": [], "nowMs": 1700000009000 }
  ],
  "expect": {
    "snap-1": { "factors": { "…": "…" }, "preFilterSkipped": 0 },
    "sub-1": { "factors": { "…": "…" }, "returnedKeyCount": 14 },
    "events": [ { "name": "factorsUpdated", "tokenAddress": "0xt", "tick": { "tx_hash": "…", "log_index": 1 }, "factorKeysCount": 490 } ]
  }
}
```

要点：
- `ops` 是完整剧本（非只 tick 序列）：所有公开 API 都能驱动；每个 `expectId` 对应一份输出快照。
- 缺失/`null` 区分用 JSON：fixture 生成时由 JS oracle 输出并使用 JSON.stringify 省略 undefined；比较器 `compare.cjs` 已把「缺失 vs null」判 diff。
- 时钟：fixture 的 `clock.defaultNowMs` 固定；Rust 实现对任何未提供 now 的 API 必须从 fixture 上下文取该值（或在 Rust 接口要求必传）。
- 名单快照：直接存档名单内容或 sha256 引用 `config/rosters/*.json` 当前基线（文件才 800KB，整份 hash 即可；若 roster 在基线变更需更新 fixture）。列 10 个名单 + freshWalletWinrates（`loadFreshWalletWinrates` 来源，见 BACKTEST 552）。
- 大 fixture：真实 182 窗口流（如 w1~w4 的 1-2 个 token 全 tick + 全 roster 状态）录制为 `fa-large-<name>.tick.json`（可能几十 MB，登记 `fixture-index.json`：182 路径 + sha256；不进 git）。本地/CI 用小型合成 fixture + 从 182 拉取大 fixture 跑全窗对拍。

### 7.2 Fixture 场景矩阵（每片至少）

1. 每片 1 个「happy path」全键快照（490 键 100% 在不同检查点被覆盖；另设全量覆盖聚合脚本：把所有 fixture 的 factors 键取并集，断言 ⊇ 490 键）。
2. 每片 1 个「空/初始态」快照（空 state：各键 null/0 默认语义——`_buildFactorMap` 对空 state 的探测表就是默认值表）。
3. 每片负向：乱序/defer/chainLate/重复行/缺块号缺 li/离群价/尘 tick/NaN 字段（验证 fail-closed/null 方向）。
4. 状态机边界：entry premise timeout 严格 `>`、mmShape now 回退与同刻重评、organic latch、dip 15s/60s、burst 波 ts guard、quiet 60s、firstBlock 3000ms 与 rtApproxEq ±1e-9、slam 2s 观察与 as-of 最后事件、postPeak 新峰清零、holderTrend 8 块窗/ExSniper 跳过 4 块、trend 8 点/`_priceSeries` 10s 桶、bundle 块表乱序、launch 冻结、curBlock carry-forward、sellStreakBlocks。
5. 名单纯度：10 个名单 未加载(null)/空 Set/命中/边界（famous behavior 非法 schema、sybil manual 合并、copy wallet fail-closed）。
6. 随机化差分：确定性 PRNG 生成 100-500 个随机 tick 序列（每序列随机 direct/defer+乱序/chainLate 注入、随机 rosters、随机 factorParams 覆盖、随机状态操作），JS oracle 录制输出 → Rust 对比；并断言各对应 `Object.is`（非容差）。fuzz 种子与最小反例落盘。

### 7.3 对拍流程

- 当前 `scripts/rust-parity/` 只有 `compare.cjs`，`record.cjs`/`replay.cjs` 仍为规划接口（README 标注 M1 接入）。M1-T4a 前置需要落地 JS oracle 录制的统一 runner（可用 test 内小工具先行，或由 integration-dev 补齐 `record.cjs`/`replay.cjs`；本任务不改 JS）。
- 比较：`node scripts/rust-parity/compare.cjs --js out-js.json --rust out-rust.json`（默认 abs/rel 1e-9）；对「键值经 toFixed」的键另加 bit 级精确断言（记录原始 double 或精确十进制）。
- 完整性：全量 490 键覆盖检查脚本（并集/缺失键/多出键）；`getFactorKeys` 集合 sha256 固定为 `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`。

---

## 8. 风险点清单（实现/对拍重点）

1. **模块级全局状态**（§2.5）：名单/override/marketRegime/fresh 是进程级；Rust 若做成静态全局，多实例/多 fixture 会串；必须显式状态句柄 + reset，并可注入；测试顺序敏感的 reset 要列在 fixture runner。
2. **Map/Set 迭代顺序与浮点累加序**：`_walletNetTokens` 求 `_posTotal`/top20、`_buyerVolume`、`_buyerAddresses`、`_evenBuyBuckets` 并集、`_devWallets`、`_famousGrp*` 等；JS 插入序影响浮点尾差与 tie-break（top20 稳定插入、`_dumpBest` 地址升序）。Rust 必须保序（IndexMap/IndexSet 语义），否则 1e-9 容差会时红。
3. **`Date.now()` 缺省与双时钟域**：registerToken/createEmptyState/setBuyState/getHolderFactors/getOpenPositions/prune/getFactorKeys/getSlamNoCoverExit/getPostFillRtWaveStats 均带 JS 墙钟默认；live 引擎部分 build 用引擎墙钟、processTick 用 tick block ts（`_noteOrganicShapeState` 注释记录单调守卫后果）；Rust 一律显式 `now` 入参，且**保留「元数据墙钟 vs tick 块时间」调用差异的对拍输入**。
4. **JS 舍入语义**：`toFixed(1|2|3|4)`、`toPrecision(10)`、`Math.round(x*10)/10`、`parseFloat`、`+x.toFixed(4)`；`Math.round` 负半取法；与 Rust 格式化不同。需写 `js_to_fixed`/`js_to_precision`/`js_round` 精确实现并单测边界（0.005, 1.005, -0.5, 1e-7, 1e21 等）。
5. **状态推进副作用**：`_buildFactorMap` 修改 state（`peakProfitPct`，mmShape/organic latch，cheat anchor min，preFilter 计数）；`_buildSubsetFactorMap` 不推进 mmShape/latch（有机例外）；`getFactorKeys` 用探针 state 构建。Rust 需把「构建(可推进)」与「纯读」区分，否则对拍与回放顺序会漂。
6. **两阶段喂食契约**：`applyWalletTick` 无 state throw；bundle 钱包段缺块表 throw；每 tick 恰计一次（双段幂等/条件门）；collector 透传 `price_accepted`；`emitFactors` 与事件 tick 字段形状（`tx_hash/log_index` 透传去重）。
7. **chainLate 与乱序**：价格链跳过但流量照计；`lastTickAt`/锚类 Math.max 防回拨；`_lastTick…` 只认 ts≥prev；defer 钱包段乱序回推对 holderTrend/history 需事件缓冲重放（唯一序无关解）；bundle 块表订单无关。
8. **`_launchFrozen` 冻结/复流**：`_launchWindowClosed` 一次性冻结；prune 后重注册保留实例级 `_tradedBlockPrices` 引用与计数、`_lifetimeVolumes`；`_gradFundsThresholds` 跨 prune；`_devSelfBuyTokens` 不保留（复流从 0 fail-open）。
9. **热路径性能与对象字面量**：JS 因字面量对象展开导致 V8 退化（17×）而设测试锁；Rust 侧对应风险是热路径动态 Map/克隆/重复全表分配；`buildSubsetFactorMap` 及 `_buildFactorMap` 的 `_need/_needAny` 按需化须保留，以免回测慢一个量级（`_test_fa_backtest_speedups`）。
10. **子集快路径 parity**：`_SUBSET_FAST_KEY_LIST` 176 键 + cheap 108 键 + organic 12 依赖；子集返回键数必须恰等 requested（∪12）；`Object.is` 级一致；目前 `minVsFirstPricePct`/`maxTickGapAfter20TradesSec` 在 subset 发射但不在 fast list（潜在漂移 OPEN-QUESTION）。
11. **`_need` 语义与全量路径 opts.neededKeys**：完整路径带 `neededKeys` 时仍构造字面量全键并给未请求分支占位（多处 `_need ? … : null/0` 与无条件字段）；Rust 必须复刻**返回键集与占位值**（不是只保留 needed）。测试 B3 只比共有键，需补「键集形状」对拍。
12. **依赖模块数值细节**：`fitFlapP0Bnb`（PRNG mulberry32、1800 轮、步长衰减、坐标下降接受规则、种子由首笔 price/token 字符串派生）、TrendDetector/HolderTrendDetector（内部 CV/slope/strength/方向确认）、`detectSwings`（strict `>=`/`<=`、`thrPct` 比较、legs `+…toFixed(2)`）、`isMmShapeAlive*`（缺键 null 三态）、`burst-cooldown` 平手破除。
13. **浮点 `Infinity`/`-Infinity` 与 NaN 传播**：`_recentTrades`/`minMcap`-like 哨兵；`_epr` 堆；`median` 对空数组；`_acceptPrice` 中位排序网络的 exact tie 行为；`-0`。
14. **字符串/地址归一**：wallet 比较常 `toLowerCase()`（famous/smart/sybil/cheatCrew/notorious/gmgn/机器），但 `_walletNetTokens` 键可能是 `sender||trader` 原样大小写；`_devWallets` 小写；`_firstBlockBuyerBnb` 在 `_applyWalletAggregation` 用 true `walletAddr`（未小写）作键而 `_walletNetTokens` 键一致→读点也需一致；`tx_hash` 大小写？保持 JS 逐字。
15. **列表/环上限**：`_recentPrices` 5、`_priceSeries` 8、`_holderSeries` 8、`_holderEvents` 64/窗+2、`_recentTicks` 摊销 64/5min、`_activityEvents` floor+32、`_bundleEvents` 64、`_slowDevBuyRing` 128、`_walletEvents` 裁剪 600s、`_bcRing` 2000、`_slamRing` 5000、`_blockBuy…All` 全史不裁、`_buyBlocks` 不裁、`_entrySmallSellBlocks` 64 块/120s、`_famousSellEvents` 64/5×窗、`_smartSellEvents`、`_inflowEntities`、`_buyAmountsAll` 全史不裁、`_blockGapRing` 64、`_tradedBlockPrices` 保留 40（pruneAt 60）。裁剪边界必须逐位一致（前视/顺序）。
16. **静默跳过与计数**：`_maintainCls=false`、preFilter skipped 计数、buildTriggerFactorMap 返回 null 同点计数；跨实例 stat 累加。
17. **外部 roster 动态变化**：FA 名单是启动静态快照（文件改须重启进程）；测试 `set*ForTest` 可在运行中改；迁移后 Rust 需明确"快照在何时冻结"接口，并登记到 fixture（同一进程多个 FA 共享名单，但 `prune` 保留的实例 map 不共享）。
18. **异常语义**：`applyWalletTick` 缺 state throw；`_applyWalletAggregation` bundle 缺块表 throw；loaders schema 错 throw（调用方 fail-open 与否不同）；无效参数写接口 no-op（`setLaunchPriceBnb`/`mark*`/`setEntryPremise` 非法返回 false）；`ConditionEvaluator` 消费侧会因 null 比较 false（FA 只负责值/null/缺失，不得替消费侧兜底）。

---

## 9. 停用模块耦合与对拍要求

- Gate 0 已裁定不迁：叙事引擎、Jev v1、gang、gmgnPreBuy/gmgnWalletStats/accountHealthCheck/gmgnEntryCheck/onlineProfile 服务、news-monitor、历史 tmp 脚本。但 **FA 的 490 键里包含这些停用模块的投影/观测键**，必须保留默认值与形状：
  - 叙事：`narrativeRating/narrativeRounds/narrativeRetryDue/narrativeCategory/narrativeSuperIp/narrativeSuperIpSlogan`；`tweetAuthorType` 恒 0；`dataCollectionRound` state 字段。默认（无 override）：`narrativeRating=null`（条件恒 false fail-closed）、`narrativeRounds=0`、`narrativeRetryDue=0`、`narrativeCategory=null`、`narrativeSuperIp=null`、`narrativeSuperIpSlogan=null`。**验收**：注入与不注入两类 fixture，均与 JS bit 对齐。
  - 账号健康：`issuerAccountState`（`unknown`→null 刻意不投影）。
  - GMGN 进场：5 键（`gmgnEntryChecked/Present/SmartWallets/WhaleWallets/RenownedWallets`），`unknown` 投影 null。
  - 作弊：`cheat*` 59 键 + `preCheatResult` + `priceBackToAlmostLaunch` + `bpHolderConcentration`；缺 snapshot 默认 null/0（逐键见 §5.F7）；`CHEAT_LEVEL_SCORES` 映射与 unknown→null；回测恒 null。
  - FP 投影：`factorPreBuyBlocked/Reason`（默认 null）。
  - `onlineProfile`：只影响 `_maintainCls` 轨迹字段与 `maintainClassifierTracks` 判据，不产因子键；默认 `maintainClassifierTracks=true` 时相关行为对拍须覆盖（`clsTicks` 裁剪、`_lastBigTickAt`、`_lastTickAt` 等不影响 490 键，但可经性能/统计侧影响；且 `_clsTicks` 为 `computeMarket?` 无关）。
- 对拍要求：停用服务字段全部**按默认值/空值投影**进 fixtures，不得从 Rust 结构中删键；M1-T4h 必须有「全停用默认快照」golden。

---

## 10. 验收清单与临时开启 inactive 类型/臂/键的方式

### 10.1 验收门槛（每片）
1. 该片键全部出现在 `getFactorKeys` 汇总（全量 490 = 矩阵 sha256 `07d95b…`），且逐键有 fixture 输出。
2. JS↔Rust 对拍：`compare.cjs` 通过（非浮点 bit 一致；浮点 abs/rel≤1e-9；舍入键精确十进制）；缺失字段 ≠ null。
3. 现有 JS 单测行为断言全部重放通过（对应片测试清单）。
4. 乱序/两阶段/chainLate 等至少各 1 条 fixture；子集快路径在支持键上 `Object.is` 逐键一致。
5. `cargo test -p richer-fa --workspace` 零警告；无 DB/网络依赖；单测名与 fixture id 可追溯。

### 10.2 全量 490 键的「临时开启」对拍方式
- **因子键层**：FA 完整构建对所有 490 键**无条件产出**（本就不受 pointType active 开关裁剪），因此激活与否不需要改 FA；但是仅被 `active:false` pointType / dormancy 臂引用的键，若现有单测未驱动对应情形，须按下表补 fixture（临时激活方式=构造对应 condition 输入因子场景，或在 pointType/门层测试中临时把该类型 `active:true` 并传入该 fixture 的 FA 因子表；M1 阶段只需 FA 输出逐键对拍）。
- 按 `pointtype-arm-matrix.json` 的 18 个 inactive pointType 及其引用 FA 键逐类覆盖（keys 完整列表由矩阵 condition 自动提取，此处列切片/键数以指导 T4 验证）：

| inactive pointType | 引用 key 数 | 涉及切片（代表键） |
|---|---:|---|
| downtrend_recovery_reentry | 13 | T4c/T4b/T4f（riseLeg*/chg*/surgeStartSec/riseLegAmplPct/riseConcentrationPct/tradedBlkConcPct/tradedBlkChg5Pct/secSinceLastExit/currentVsLaunchPct/boughtByPointType/lastExitKind） |
| stall_recovery_reentry | 15 | 上 + T4b/T4f（anchorTickIsBuy/anchor15sMaxBuyBnb/lastExitWeakZhuang） |
| famous_holder_cold_pit | 21 | T4a/T4b/T4d/T4c（tokenAgeSec/buyVolumeBnb/currentVsLaunchPct/earlyReturn/athVsLaunchPct/mcapFromPeakPct/bigBuyersCount/bigBuyersHeldDust/famousCopyWalletCircPct/famousParticipantWallets/actTotalBnb*/famousFollowSlotMaxWallets/notoriousWalletCircPct/maxTickGapSec/anchorTickIsBuy/anchor15sMaxBuyBnb） |
| strongbacker_solo_dance | 18 | T4b/T4c/T4e/T4d（quiet*/actTotalBnb60Ex15/launchBundle*/launchSellBundle*/launchBuyBundle*/cheatCrewBuyBnb/tokenAgeSec） |
| suspected_weak_zhuang | 27 | T4b/T4c/T4d/T4f（priceMa60SlopePct/actTotalBnb*/athVsFloorPct/chg*/anchorTickIsBuy/mcapFromPeakPct/launchMinVsFloorPct/lifetimeBuyVolumeBnb/sinceLastFamousBigBuySec/quietSpanMs/maxBlockBuyCircPct/tradesRouterPct/freshWalletHoldPct/riseLeg*/surgeStartSec/tradedBlkConcPct/tradedBlkChg5Pct/famousFollowSlotMaxWallets/gmgnRouterBuySharePct/riseConcentrationPct/launchPullbackN） |
| smart_money_trend_climb | 27 | 同上（末位 smartLifetimeBuyN 替代 launchPullbackN） |
| steady_trend_climb | 26 | 同 suspected_weak_zhuang 去 launchPullbackN |
| market_maker_low_pit | 19 | T4a/T4b/T4d/T4e（tokenAgeSec/actTotalBnb/currentVsLaunchPct/tradesPerSecSinceLaunch/blockGapLe1Pct16/bundleBlockDensityPct/firstBlockBuyAmountSharePct/tradedBlkCount/minMaxBlockSpan/bundle2WalletBnbSharePct/launchBundleClusterSharePct/sinceLaunchTrades/famous*/top1HolderSupplyPct/top2HolderCircPct/dev*） |
| mm_early_organic_absorption | 6 | T4e/T4g（secSinceOrganicShape/sellStreakBlocks/curBlockTotalBnb/curBlockSellSharePct/curBlockSellBundleDump/tokenAgeSec） |
| mm_early_sellpoint_block | 14 | 基础 MM 10 键 + T4e curBlock* |
| mm_early_sellpoint_famous | 15 | 上 + recentFamousSellBnb |
| mm_early_sellpoint_peakcap | 15 | 上 + peakMcapBnb |
| mm_early_sellpoint_effective_buy | 15 | 上 + curBlockBuyBnb |
| mm_early_absorption_rebound | 18 | 上 + prevBlock*/sellStreakBlocks |
| late_pit_shakeout_reclaim | 16 | T4a/T4b/T4c/T4e/T4g（lifetimeTradeVolumeBnb/sinceLaunchTrades/actTotalBnb60s/blockGapLe1Pct64/bundle2WalletBnbShareWin32Pct/tradedBlkWin60s/athVsLaunchPct/currentVsLaunchPct/dip*） |
| unfired_low_activity | 9 | T4b/T4a/T4c（actTotalBnb30s/actTraders/burst*/athVsLaunchPct/tradeCount） |
| high_hold_retail | 16 | T4a/T4c/T4e/T4b/T4f（minMcap180s/relTrades180s/marketCap/holdersExDust/famousLifetimeBuyN/smartLifetimeBuyN/firstBlockBuySupplyPct/maxBlockBuyWallets/maxBlockBuyCircPct/postSweepMedBlockBuyBnb/actTotalBnb30s/anchorTickIsBuy/chg5Pct/fallLegSec/riseLegAmplPct/tokenAgeSec） |
| early_sell_absorption_rebound | 12 | T4a/T4b/T4e（tokenAgeSec/actTotalBnb/tradesPerSecSinceLaunch/firstBlockBuySupplyPct/currentVsLaunchPct/tradedBlkCount/prevBlock*/sellStreakBlocks/curBlock*） |

- **sellPointTypes（7 个）**：condition 均为纯 `marketCap` + 类型分类（`mega_cap` 额外 `tokenAgeAtMcap40Sec`），键全在 T4a/T4f，FA 层为无条件输出；对拍需 fixture 覆盖 marketCap 各阈值与 tokenAgeAtMcap40Sec（含无持仓 null / 无到达 null / 首达 ≤180s 写一次）。`sellPolicyValueDomain` 各维（famousHold/smartHold/machineHold/recoveryHold/stallQuietHold/spikeExempt）由分析层消费，但 FA 提供的原料键（famous*/smart*/machineNetBuy180/recovery 的 peakProfitPct/currentVsLaunchPct/chg5Pct/entryActTotalBnb30s/兜底）须逐键纳入。
- **门臂（119 `GATE_ARM_CODES` + 8 policyMissing 名）**：`pointtype-arm-matrix.json` 的 `gateArms.codes` 是臂 code 名集合（不含条件串）；门的判据在 `factor-pre-buy-check.js` / `factor-responders.js` / `gate-layer.js`（M3 spec）。FA 的责任是 **119 臂引用的每个因子键**均在 490 集合内且正确：M1-T4i 跑审计脚本比对 `gateArms` 与 `factorKeys` 的覆盖率（矩阵已有 490 键说明来自 FA；M1 验收用矩阵做闭检）。对 8 个 `policyMissingFromGateArms`（`act_low`、`arb_bot_holdings`、`fam_holding_dumping`、`fam_holding_thin`、`gap_split_shape`、`oversell_residual`、`split_buy_mid`、`wash_wallet_cluster`）——它们不是 FA 键，溯源归 M3 `factor-responders`/`factor-pre-buy-check` spec（见 README 已知发现 2）。

### 10.3 建议 Rust 单测与 fixture id 命名
- 单测：`fa_t4a_core_*`, `fa_t4a_p0_fit`, `fa_t4a_prefilter_*`; `fa_t4b_activity_*`, `fa_t4b_anchor_tick_order`, `fa_t4b_quiet_burst`, `fa_t4b_tiny_buy`; `fa_t4c_swings_*`, `fa_t4c_fall_max_drop`, `fa_t4c_holder_series_rebuild`, `fa_t4c_holder_history`, `fa_t4c_trend_detector`; `fa_t4d_rosters_*`, `fa_t4d_dump_best`, `fa_t4d_smart_pos`, `fa_t4d_famous_flow`; `fa_t4e_*order_independent`, `fa_t4e_launch_freeze`, `fa_t4e_cur_block`, `fa_t4e_entry_small_bundle`; `fa_t4f_position_*`, `fa_t4f_premise_*`, `fa_t4f_hard_exits`, `fa_t4f_burst_cooldown`; `fa_t4g_dip_*`, `fa_t4g_mm_shape`, `fa_t4g_organic`, `fa_t4g_epr`, `fa_t4g_market`; `fa_t4h_projections_default`, `fa_t4h_cheat_anchor`; `fa_t4i_subset_parity`, `fa_t4i_cheap_keys`, `fa_t4i_get_factor_keys_490`。
- fixture id：`fa-t4<x>-<family>-<seq>`（见 §7 schema），所有 fixture 首行记录 `baselineCommit: 093732b3`。

---

## 11. OPEN-QUESTIONS（交 Lead/用户裁定，不自行改语义）

1. **模块级名单/override 的边界与生命周期**：FA 的名单/override/marketRegime 是进程级静态全局（跨 FA 实例共享）。Rust `richer-fa` 应保留全局单例（带显式 reset）还是改为注入上下文对象（Engine/Config 持有）？对拍必须能精确复现 JS 的「同进程多实验共享」与测试 `set*ForTest`；涉及 `setMarketFeedEnabled(false)` 复位单例。
2. **停用服务 projection 的默认值逐字来源**：narrative 六键默认已锁定（§5.F7：null/0/null/0/null/null）；cheat 59 键其余键逐一默认（如 `cheatStrongBackerPressure`/`cheatAnchorBuySellRatio`/`cheatExactEqualBlockBuyPct` 等 `_cg/_lv/_an` 缺失时的默认）需在 T4h spec 以 `_buildFactorMap` 11858–12053 逐行锁定并纳入 fixture。**不得以「停用=可省略」为由删键。**
3. **`bpHolderConcentration` 的跨 crate 依赖**：`_buildFactorMap` 内动态 `require('../market-analysis/holder-concentration-factor')`。M1-T4h 落点选项：(a) 把 `judgeHolderConcentration` 作为纯函数随 `richer-fa` 迁；(b) 等 M3 `richer-analysis` 并在 FA 侧定义 trait/回调注入。需 Lead 定 crate 边界与调用顺序（投影依赖 `currentVsLaunchPct` 已算）。
4. **`_buildSubsetFactorMap` 与 `_SUBSET_FAST_KEY_LIST` 的漂移**：`minVsFirstPricePct`、`maxTickGapAfter20TradesSec` 在 subset 函数内发射但不在 fast list（经 `_canUseSubsetFactorMap` 目前不可达）；是否把它们并入 fast list 或移除死发射？本迁移不改 JS 语义，仅记录。
5. **`buildTriggerFactorMap` full-path（opts.neededKeys）返回键集契约**：完整路径带 neededKeys 仍返回大量未请求键（字面量无条件字段 + `_need ? val : null/0` 占位）。Rust 必须逐键一致；需确认「未请求键值为 null/0 而不是缺席」的精确表（从 `_buildFactorMap` 逐字段抽取为 spec 附件），并注意测试 B3 只校验共有键，不校验键集形状。
6. **`smartmoney-accum.json` 路径注释不一致**：头部注释（1042）称 `data/kol-study/smartmoney-accum.json`，loader（2150）实际读 `config/rosters/smartmoney-accum.json`（同一处 6826 注释亦写 data/）。以 loader 代码为准（config/rosters）？需确认无第二路径回退（当前代码无）。
7. **`_loadFlapP0Cache` 是否属于 `richer-fa`**：使用 `fs.appendFileSync`/读取；作为可选跨进程缓存，Rust 是保留接口（调用方传缓存后端）还是由 CLI/backtest 层提供？`fitFlapP0Bnb` 的 1800 轮浮点顺序必须与 JS bit 级一致（PRNG 用 `Math.imul` 32 位语义；Rust 需实现同样 uint32 乘法/异或/移位与 f64 运算序）。
8. **TrendDetector / HolderTrendDetector / detectSwings / mm-shape-monitor / burst-cooldown-exit / holder-concentration-factor 的 crate 归属**：这些纯模块在 M1 是否部分迁入 `richer-fa`（或共享的 `richer-core` / 依赖 `richer-analysis` 纯函数）？FA spec 依赖它们的精确数值；建议 M1 内先以 `richer-fa` 内私有纯函数或 `richer-core` 共享（Lead 定）。
9. **`platform='gang'` 分支处理**：Gate 0 裁定 gang 平台不迁；但 FA 的 `state.platform==='gang'` 分支（graduation 阈值 15、poolInflow 净额系数 1.0、`_perTokenLaunch` 走旧口径）会参与对拍 fixture 结构。FA 迁移是保留数据驱动分支（推荐，成本低）还是显式删除 gang 分支（改变遗留行为）？本 spec 建议保留（§5.F0 注释），请 Lead 确认。
10. **`_test_fourmeme_fa_factors.cjs` 的 `git show 7cbbdee` 基线依赖**：该测试会读取历史 commit 的 `_fa_baseline_tmp.cjs` 做基线 Object.is 对拍（零 DB）；M1 迁移后若 JS 继续演进需注意基线固定。Rust 复现应以当前 490 键矩阵+新 fixtures 为准，不依赖历史 commit。
11. **性能验收口径**：JS 有 V8 专属性能锁（相对比值 <4、字面量展开对照 ≥20×）。Rust 侧无法照搬 V8 机制；请 Lead 定 Rust benchmark 目标（如与 JS 同机同序列 wall-clock 比率上限 / 绝对每 tick 预算），挂在 M2 182 benchmark 或 M1 单机基准。
12. **`getFactorKeys()` 的探针副作用与 Date.now**：Rust 的 `getFactorKeys()` 应纯函数化（无实例 state 推进）还是复刻 JS 用探针 state 构建（会触发 `_noteMmShapeState`/`_noteOrganicShapeState` on probe、Date.now）？建议纯函数化但返回键集必须与 JS 逐键相同（490 键集合），请 Lead 确认是否允许行为等价简化。
13. **跨切片写点归属签字（QA T4b B2，已按 JS 实测落定，待 Lead 签字）**：`_relPriceTrend` push/prune、`_max5sRisePct`/`_max10sDropPct`、动量纯函数（`_chgOfWindow`/`_reboundFromWindowLow`/`_priceMaSlopeOf`/`_max5sRiseOfLast`/`_max10sDropOf`）、块收盘/涨跌链（`_curBlock*/_prevBlockClose/_maxBlock*/_blockRiseRing/_blockCloseRing`）与 block gap 归 **T4b**；T4a 保留 `_tradedBlockPrices` 链（processTick 34.2 位置不动）与 `_pruneRecentTicks/_pruneActivityEvents` 本体；T4c 只读复用并只写 34.2e 回调族；T4e 用独立 `_blkCur*` 不读不写 T4b 块链。精确交错序：`_relPriceTrend.push` → `_updateDipState`(T4g) → `_tradedBlockPrices`(T4a) → `_max5sRisePct` → `_max10sDropPct` → `_pruneRelPriceTrend` → trend 回调(T4c)；块链 L3029–3087 在其后。T4a/T4c spec 已同步；**T4e spec 尚未落盘，落盘时必须签收；ledger 同步见 §6/`tasks/M1-T4-fa-factor-aggregator.md`**。
