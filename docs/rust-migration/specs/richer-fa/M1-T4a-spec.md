# M1-T4a 实现规格：richer-fa 核心骨架 + 基础因子（38 键）

- 任务：M1-T4a（rm-js-archaeologist 产出；rm-rust-dev 实现；rm-qa 对拍验收）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对 `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js` 为空
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 crate：`richer-fa`（**只依赖 `richer-core`**；依赖归属见 `docs/rust-migration/design/crate-dependency-adjudication.md`）
- 上游计划：`docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md` §1/§2/§3/§4.F0/§5.2/§6/§7/§8/§11
- 本片键数：**38**；键清单 sha256 = `241ae4193ef1fb1c104a6c97b99f105d0b265a8f433208b9add3af69ade605ba`（算法=`sha256(sorted(keys).join("\n"))`，已本地复核）
- 原则：**严格逐位复刻 JS 语义，不改任何策略含义**；歧义/JS 古怪行为登记在 §11 OPEN-QUESTION，不私自修正。

---

## 1. 范围与切片边界

### 1.1 T4a 负责的 38 键（必须输出且逐键对拍）

`platform, age, tokenAgeSec, sinceFirstTradeSec, currentPrice, currentPriceBnb, firstPrice, firstPriceBnb, highestPrice, highestPriceTimestamp, drawdownFromHighest, earlyReturn, riseSpeed, collectionPrice, launchPrice, marketCap, fdv, txVolumeU24h, tvl, tradeCount, buyCount, sellCount, uniqueTraderCount, buyVolumeBnb, buyWallets, lifetimeBuyVolumeBnb, lifetimeTradeVolumeBnb, freshWalletHoldPct, holders, holdersExDust, holdersExSybil, graduationProgress, tweetAuthorType, dataCollectionRound, buyCountRatioPct, washWalletCount, sinceLaunchTrades, tradesPerSecSinceLaunch`

### 1.2 本片实现的方法/结构（JS 行号）

| 类别 | 方法/结构 | JS 行号 |
|---|---|---|
| 构造/配置 | `constructor(config, logger)`、`FACTOR_PARAM_DEFAULTS`（56 项） | 793–940, 1494–1582 |
| 生命周期 | `registerToken`、`_graduationFundsThreshold`、`_graduationFundsProgress`、`getTrackedTokens`、`getTokenState`、`_perTokenLaunch`、`_fitFlapP0`、`_loadFlapP0Cache`、`setLaunchPriceBnb`、`getStats`、`noteGraduation`、`pruneStaleTokens`、`_createEmptyState` | 1591–1779, 5172–5734 |
| 价格段骨架 | `processTick`（见 §5：校验/计数/首 tick/首块/链序水位/outlier/reliable/价格追踪/`_relFirstPriceBnb`/`_firstBuyPriceBnb`/`_firstTradeAtMs`/`_minRelPriceBnb`/flap P0 拟合/emit 事件形状） | 2444–3282 |
| 钱包段 | `applyWalletTick`、`_applyWalletAggregation` 的 T4a 子集（`_totalTrades`、`_walletNetTokens`、holders/dust、fresh、K 组、`_washDirs`） | 3676–4446 |
| 因子构建 | `buildFactorMap`、`buildTriggerFactorMap` 门面（仅 `neededKeys=null` 全量路径）、`_buildFactorMap` 公共前置 + 38 键输出 | 4447–4493, 9748–12107 |
| 键探针 | `getFactorKeys` | 2413–2429 |
| 预筛 | `setPreFilter`、`getPreFilterSkipped`、`shouldSkipTickBuild`、`_buildFactorMap` 内 preFilter 判定 | 4538–4581, 9778–9789 |
| 注入开关 | `setSubstantialTickBnb`、`setBurstCrewRingEnabled`、`setFreshWalletProfiles`、`setSybilClustersForTest`（及其它名单注入面的空实现/存储） | 4494, 4503, 5198, 2396 |
| 依赖接入 | `richer-core::launch_price`（`resolveLaunchPriceBnb`/`floorLaunchPriceBnb`/`fitFlapP0Bnb`）、`richer-core::routers` 常量 | — |

### 1.3 本片**不实现**（后续切片，但 state 结构必须预留字段并按 JS 初始化）

| 后续切片 | 属于该片的 processTick / wallet 写点（T4a 在骨架中以“钩子槽”保留顺序，可暂为 no-op） |
|---|---|
| T4b 活跃度/流量/静默/burst/块窗/动量 | `_blockGapRing`、quiet/burst 状态机、lastTickAt/gap 统计、substantial 水位、`_recentTicks`、router 买入累计、`_activityEvents`/`_blkFlow`/`_actBlockTs`/`_walletFirstSeenTs`、`_pruneRecentTicks`/`_pruneActivityEvents` |
| T4c 趋势/价格锚/腿/holderTrend | `_pushPriceSeriesPoint`、`_relPriceTrend`、`_trendRunMaxPrice` 回调族、RSI 秒/5m 桶、`holderTrend` 桶推进/事件重放、`_detectSwingsOnArr`、`TrendDetector`/`HolderTrendDetector` 使用 |
| T4d 集中度/钱包名单族 | `_walletNetTokens` 之外的名单单写点、`_buyerVolume` 之后的 `bigBuyers*` 入队、`_walletRoutedBuyBnb`、`_devSelfBuyTokens`/`_devWallets`、smart/famous flow、`_walletDump`、`_evenBuyBuckets`、`_circTokens`、`_rtWallet*`、`_slowDevBuyRing`、`_machineFlowRing`、`_inflowEntities`、`_firstBigBuyer` 等 |
| T4e 捆绑/launch/首块/块表/当前块 | `_bundleTrackBlock`/`_bundleEvalBlock`（**含 wallet 段缺块表 throw 契约**）、`_buyBlockTrack`、`_noteSameBlockEqBnbPair`、`_roundTripNoteTick`、`_updateCurBlock*`、`_blockLiqMap`、`_blockFirstTsAll`/`_blockTickCountAll`、`_launchWindowAdvance`/`_launchBundleFactors`、`_firstBlockBuyBnb*`、`_blockBuy*All` 等 |
| T4f 持仓/入场/离场/硬出口 | `_positions` 读写、`setBuyState`/`clearBuyState`/`mark*`/`entry premise`、`_nbCumBnb`、`_fbExitAt`、`_noteSlamEvent`、`_slamRing`、`_burstCooldown` API、`_pendingBuyFire`、`setBurstCrewRingEnabled` 实际写点 |
| T4g 状态机/EPR/市场截面 | `_updateDipState`、`_noteMmShape*`、`_noteOrganicShapeState`、`_isOrganicShapeMatched`、EPR `_eprOnPriceRow`/`_eprOnWalletRow`/pending、`_secVol`/`postPeak*` 写点、`_market*` 14 键与 `setMarketFeedEnabled` 实际运行 |
| T4h 注入投影 | 模块级 override 投影（cheat/narrative/issuer/gmgnEntry/factorPreBuy）、`bpHolderConcentration`（`richer-fa::holder_concentration`）、`preCheatResult`/`priceBackToAlmostLaunch` |
| T4i 子集/触发预筛/键集 | `_canUseSubsetFactorMap`、`_buildSubsetFactorMap`、`_SUBSET_FAST_KEY_LIST`/`_TRIGGER_CHEAP_KEY_LIST`、`buildTriggerFactorMap(neededKeys≠null)` 与 `_buildFactorMap(opts.neededKeys)` 的键集/占位契约、热路径性能锁 |

> 切片内 Rust 实现可用显式钩子接口（trait 或私有方法组）分隔上述写点；**顺序必须按 JS processTick / `_applyWalletAggregation` 的执行序预留**（T4a 只填充本片写点），后续切片在对应钩子内补写，不得调换顺序。
> 例外：T4a 的 `buildTriggerFactorMap` 必须提供完整 API 壳：`neededKeys == None` 与 `buildFactorMap` 等价；`neededKeys != None` 的路径在 T4a 可返回错误/交由 T4i 实现，**T4a 验收不覆盖该分支**（见 §11 Q8）。

---

## 2. 输入/输出契约

### 2.1 输入 Tick（字段全清单）

JS 读取的 tick 字段（T4a 用到的加 ★）：

| 字段 | JS 读取与强制规则 | Rust 类型建议 |
|---|---|---|
| `token_address` ★ | `if (!tokenAddress \|\| !tick.timestamp) return null`（空串/undefined/null 拒） | `String`（空串视为无效） |
| `timestamp` ★ | 同上：**0 是 falsy → 直接 return null**；NaN 也 falsy | `Option<i64>`；`Some(0)` 必须按 JS 返回 `None`（除非 Lead 裁定 divergence，见 §11） |
| `trade_type` ★ | `const isBuy = tick.trade_type === 'buy'`；**非 `'buy'` 一律按 sell 计**（含缺失/未知值） | `String` |
| `trader_address` ★ | `tick.trader_address \|\| null`；`if (tick.trader_address)` 写入 uniqueTraders；原样保留大小写 | `Option<String>` |
| `sender_address` ★ | 钱包口径 `walletAddr = tick.sender_address \|\| tick.trader_address \|\| null`（空串 falsy 回退 trader）；原样大小写 | `Option<String>` |
| `price_bnb` ★ | `tick.price_bnb \|\| 0`（NaN/undefined → 0；负数 truthy 保留但后续 `>0` 门拦截） | `f64` |
| `price_usd` ★ | `tick.price_usd > 0` 才更新 implied；事件里 `tick.price_usd \|\| null` | `Option<f64>` |
| `bnb_amount` ★ | `tick.bnb_amount \|\| 0` | `f64` |
| `token_amount` ★ | `tick.token_amount \|\| 0` | `f64` |
| `offers` | `if (tick.offers > 0) state.lastOffers = tick.offers` | `Option<f64>` |
| `funds_bnb` ★ | `if (tick.funds_bnb > 0) state.lastFundsBnb = tick.funds_bnb` | `Option<f64>` |
| `block_number` ★ | `tick.block_number != null ? Number(tick.block_number) : null`（0 合法；字符串会被 Number 强转，Rust 侧 typed） | `Option<i64>`（Rust 只接受整数；字符串强转见 §11 Q10） |
| `log_index` ★ | 局部 `logIdx = tick.log_index != null ? Number(...) : null`；事件原样 `tick.log_index != null ? tick.log_index : null` | `Option<i64>` |
| `tx_hash` | 事件 `tick.tx_hash \|\| null`；dev 匹配 `=== state.createTxHash`（空串不进事件） | `Option<String>` |
| `platform` ★ | `if (!state.platform && tick.platform) state.platform = tick.platform`（仅 state 为空时回填） | `Option<String>` |
| `quote_token` ★ | `if (tick.quote_token && !state.quoteToken) state.quoteToken = String(tick.quote_token).toLowerCase()` | `Option<String>` |
| `price_outlier` | 仅 T4g EPR 数据面用：`tick.price_outlier === true ? true : ...` | `Option<bool>` |
| `price_accepted` | 仅 `applyWalletTick` smartBotEligible 用：`=== true` | `Option<bool>` |

> `richer-core::types::Tick` 当前无 `offers`/`funds_bnb`/`quote_token`/`price_outlier`/`price_accepted`；T4a 可在 `richer-fa::types` 定义 `FaTick` 并在输入边界做 `From<&core::Tick>`（serde `#[serde(default)]`）。

### 2.2 `processTick(tick, opts)`

- JS 签名：`processTick(tick, opts = {})`
- `opts`：
  - `emitFactors`：`opts.emitFactors !== false`（缺省 true；只有显式 `false` 才跳过构建/emit）
  - `deferWallet`：`opts.deferWallet === true`（严格 true；`1`/`"true"` 不算）
- 返回：
  - 缺有效 token 或 timestamp：`null`
  - 否则 `{ factors: FactorMap|null, priceAccepted: bool, priceOutlier: bool }`
    - `emitFactors=false` → `factors=null`（且**不调用** `_buildFactorMap`）
    - `emitFactors=true` 但 preFilter 出窗 → `factors=null`（`_preFilterSkipped++`），不 emit、`stats.factorsEmitted` 不增
    - 其它 → `factors` 为非空对象并发出事件
- 事件 `factorsUpdated` 载荷（字段必须逐项一致，见 §5 步骤 44）：
  ```js
  {
    tokenAddress,
    factors,                    // 同一对象（Rust 可借用/克隆，序列化内容一致）
    tick: {
      token_address,
      trade_type: tick.trade_type,
      price_bnb: priceBnb,                 // 已 ||0
      price_usd: tick.price_usd || null,   // 0/undefined/NaN → null
      block_number: blockNumber,           // Number 或 null
      timestamp: ts,
      tx_hash: tick.tx_hash || null,
      log_index: tick.log_index != null ? tick.log_index : null, // 原样（Rust typed 数值）
    },
    tokenState: state,          // JS 活引用（Rust 设计见 §11 Q9）
  }
  ```

### 2.3 `applyWalletTick(tick, opts)`

- JS 签名：`applyWalletTick(tick, opts = {})`
- 顺序与错误：
  1. `if (!tokenAddress || !tick.timestamp) return null;`（**先于 state 检查**，不抛）
  2. `state = states.get(tokenAddress)`；若缺失 **throw**：文案逐字
     `[FA] applyWalletTick: token ${tokenAddress} 无 state——价格段必须先行（processTick deferWallet）`
  3. `stats.walletDeferredApplied = (stats.walletDeferredApplied || 0) + 1`（动态键，首次才出现）
  4. 计算 `isBuy/bnbAmount/tokenAmount/blockNumber/priceBnb`（同 §2.1；`tokenAmount = tick.token_amount || 0`）
  5. `smartBotEligible = tick.price_accepted === true && bnbAmount >= fp.minPriceUpdateBnb`
  6. 市场钱包参与补计钩子（T4g `_marketOnWalletTick`）
  7. EPR pending 出队（T4g：`state._eprPendingWallet.has(_eprTickKey(tick))` → 取出 `rowSeq`、删除、`_eprPendingCount--`、`eprDataPlane=true`）
  8. `_applyWalletAggregation(state, tick, { isBuy, bnbAmount, tokenAmount, blockNumber, smartBotEligible, deferred: true, eprDataPlane, eprRowSeq })`
  9. 早期砸盘事件钩子（T4f `_noteSlamEvent(state, tick.timestamp, blockNumber, tick.log_index, isBuy, bnbAmount, walletAddr, tick.price_accepted === true && priceBnb > 0 ? priceBnb : null)`）
  10. `if (opts.emitFactors !== false)` → `factors = _buildFactorMap(state, tick.timestamp)`；非空则 `stats.factorsEmitted++` 并 emit `factorsUpdated`（tick 字段同 §2.2，`price_bnb: priceBnb`）
  11. 返回 `factors`（不是包装对象）
- **两阶段契约**：`processTick(deferWallet=true)` 必须先跑（建 state、更新价格/流量/计数）；`applyWalletTick` 用解析后的 `sender_address` 补钱包段。两段各 emit 一次（消费侧按 `tx_hash:log_index` 去重）；两段写点必须恰计一次（由 `deferWallet` / `deferred` 门与 `smartBotEligible` 控制，见 §5/§6）。

### 2.4 `buildFactorMap` / `buildTriggerFactorMap`

- `buildFactorMap(tokenAddress, now = Date.now())`：
  - 无 state → 返回 `null`
  - 否则 `_buildFactorMap(state, now)`（完整路径；**含状态推进副作用**，T4a 的 38 键本身只读状态，但后续切片在完整路径推进 mmShape/organic/cheat anchor 等）
  - Rust：`now_ms: i64` 必传（见 §11 Q3），不读系统钟
- `buildTriggerFactorMap(tokenAddress, now = Date.now(), neededKeys = null)`：
  - 无 state → `null`
  - `neededKeys == null` → 同 `_buildFactorMap(state, now)`（T4a 验收范围）
  - `neededKeys != null` → 转集合；快速子集/占位契约属 T4i。T4a 仅提供门面；若实现返回 `NotImplemented`/`Unsupported` 错误须在 T4i 前不被生产调用（见 §11 Q8）
- `build_factor_map` 在 Rust 中应接收 `&mut self`（后续切片完整路径有状态推进；T4a 也提前定签名，避免后续改 API）。

### 2.5 `getFactorKeys()`

- JS 行为（L2413–2429）：
  1. `const state = this._createEmptyState('__FACTOR_KEY_PROBE__', Date.now())`
  2. `const factors = this._buildFactorMap(state, Date.now())`
  3. `keys = new Set(Object.keys(factors || {}))`
  4. 再并入 23 个渐进键（trend*/holderTrend*，见 §7.4），`return keys`（Set；顺序无关，比较用集合/排序 sha）
- 当前全量 = **490** 键，sha256 `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`。
- T4a 切片要求：这 38 键全部在空探针 state 的完整构建中**无条件产出**（literal 位于 `_buildFactorMap`），因此 `getFactorKeys()` 在 T4a 结束时必须包含 38 键 + 23 渐进键（加上后续切片已实现的键）。T4a 验收以「38 键 ⊂ 集合 ∧ 无重复」+ 全量 sha 在 T4i 最终锁死；探针是否纯函数化见 §11 Q2。
- 探针副作用（JS 现状）：探针 state 不入 `_states`；构建时 `_noteMmShape*`/`_noteOrganic*` 只改探针 state；`_getMarketSnapshot` 只读模块级；**不增加** `_stats`/`_preFilterSkipped`。Rust 若改为显式键清单函数，必须证明输出集合与 JS 探针一致（用 JS 录制的 probe 输出集合做 fixture 对拍）。

---

## 3. 状态与上下文结构

### 3.1 实例级字段（`FactorAggregator`）

| 字段 | 类型 | 初值 | T4a 用途 |
|---|---|---|---|
| `_config` | `fourmemeWs` 子对象 | `config.fourmemeWs \|\| {}` | 读 `maxTrackedTokens`、`factorParams` |
| `_logger` | logger/null | 入参 | 缓存 I/O 警告 |
| `_maxTrackedTokens` | number | `_config.maxTrackedTokens \|\| 300` | prune 容量 |
| `_fp` | 浅合并对象 | `Object.assign({}, FACTOR_PARAM_DEFAULTS, _config.factorParams \|\| {})` | 全部因子参数 |
| `_substantialTickBnb` | number\|null | `null` → 构造尾部 `setSubstantialTickBnb(_fp.substantialTickBnb)` | 仅 T4b 水位；T4a 存值 |
| `_bcRingEnabled` | bool | `false` | T4f ring 开关；T4a 存值 |
| `_maintainCls` | bool | `config.maintainClassifierTracks !== false` | T4a 不产出键；构造保留 |
| `_ignoreLaunchPriceBnb` | bool | `config.ignoreLaunchPriceBnb === true` | `_perTokenLaunch` 分支 |
| `_flapP0CachePath` | string\|null | `config.flapP0CachePath \|\| null`（**顶层 config**） | P0 缓存 |
| `_flapP0Cache` | Map\|null | `null`（惰性加载） | P0 缓存 |
| `_states` | Map<addr, TokenState>（**保序**） | `new Map()` | 核心状态 |
| `_tradedBlockChainsByToken` | Map<addr, Array<{blockNumber,ts,price}>> | `new Map()` | 跨 prune 保存块链引用（T4c 写；T4a register/prune 重挂） |
| `_tradedBlockCountsByToken` | Map<addr, number> | `new Map()` | 同上块计数 |
| `_lifetimeVolumes` | Map<addr, {buy:number, sell:number}> | `new Map()` | T4a `lifetime*` 两键；**prune 不清** |
| `_gradFundsThresholds` | Map<quoteToken(小写)\|null, number> | `new Map()` | T4a flap 毕业阈值学习；**prune 不清** |
| `_preFilter` | Array<{minAgeMinutes,maxAgeMinutes}>\|null | `null` | T4a preFilter |
| `_preFilterSkipped` | number | `0` | T4a 跳过计数 |
| `_trendDetector` | TrendDetector 实例 | 见 §4.3 | T4c 使用；T4a 构造 |
| `_holderTrendDetector` | HolderTrendDetector 实例 | 见 §4.3 | T4c 使用；T4a 构造 |
| `_stats` | 对象 | 见 §4.4 | T4a 计数；`chainLateTicks`/`walletDeferredApplied` 动态键 |

### 3.2 模块级状态（JS 进程级单例；**跨 FA 实例共享**）

T4a 必须建模下列模块级状态（建议 `SharedFaState` 显式句柄）：

1. **fresh 画像**：`_freshWalletWinrates: Map<string(lowercase), number>`（初空）、`_freshProfilesInjected: bool=false`。
   - `setFreshWalletProfiles(winrates)`：清空 → 对每项 `[a,w]` 执行 `set(String(a).toLowerCase(), Number(w) || 0)` → `_freshProfilesInjected = true`。
   - 无 reset API；要恢复未注入态只能在测试进程重置（Rust 提供 `reset_for_test`）。
2. **市场截面**：`_marketFeedEnabled: bool=false`、`_marketRegime: Option<MarketRegime>=None`（T4g；T4a 只需字段/静态开关存在）。
3. **名单槽位（12 组，初值均 `null`、各带 in-flight promise 槽）**（T4a 只需存储 + `set*ForTest` 注入面；实际读取在 T4d/T4g，但 `holdersExSybil`/`freshWalletHoldPct` 本片读取 sybil/fresh）：
   - `_smartBotWallets` / `_smartBotLoadPromise`
   - `_sniperWallets` / `_sniperLoadPromise`
   - `_copyWallets` / `_copyLoadPromise`
   - `_gmgnProfiledWallets` / `_gmgnProfiledLoadPromise`
   - `_famousCopyWallets` / `_famousCopyLoadPromise`
   - `_notoriousWallets` / `_notoriousLoadPromise`
   - `_smartMoneyWallets` / `_smartMoneyLoadPromise`
   - `_famousBehaviorGroups` / `_famousBehaviorLoadPromise`
   - `_machineWallets` / `_machineWalletsLoadPromise`
   - `_sybilClusterWallets` / `_sybilClusterLoadPromise`
   - `_cheatCrewWallets` / `_cheatCrewLoadPromise`
   - 注入语义（`set*ForTest`，T4a 至少实现 `setSybilClustersForTest`，其余签名同构先落存储）：
     - `setCopyWalletsForTest` / `setFamousBehaviorGroupsForTest` / `setFamousCopyWalletsForTest` / `setNotoriousWalletsForTest` / `setSmartMoneyWalletsForTest` / `setMachineWalletsForTest` / `setGmgnProfiledWalletsForTest` / `setCheatCrewWalletsForTest` / `setSybilClustersForTest`：`undefined` 行为按各 setter（`setFamousBehaviorGroupsForTest` undefined 返回当前值；其余多按 `null` 还原）；**Set 类 setter 均把地址 `String(a).toLowerCase()` 后入 Set**；传 `null` → null；空 Set → 空 Set（“已加载未启用”）。
     - `setSmartBotWalletsForTest` / `setSniperWalletsForTest` 直接赋 `setOrNullOrUndefined ?? null`（**不 lowercase**）。
4. **注入投影 override（T4h 使用，T4a 仅定义字段/空值）**：
   - `_narrativeFactorOverrides = null`、`_narrativeFactorConfig = { intervalMs: 10000, maxAnalyses: 3, noCorpusIntervalMs: 10000, noCorpusMaxAnalyses: 10 }`
   - `_accountHealthOverrides = null`
   - `_gmgnEntryOverrides = null`
   - `_cheatFactorOverrides = null`
   - `_cheatGatePriceAnchor = null`
   - `_factorPreBuyOverrides = null`
5. **模块级纯常量**（不可变，随 crate 常量）：`TRIGGER_CHEAP_KEYS`、`ORGANIC_SHAPE_DEPENDENCY_KEYS`、`WASH_TICK_MIN_BNB`、`OUTLIER_RATIO`、`RT_WALLET_MATCH_REL_TOL`、`RT_AMOUNT_KEY_PRECISION`、`HOLDER_*`、`FAMOUS_BEHAVIOR_*`、静态挂载表（§10）。

### 3.3 单 token `TokenState` 字段全清单（`_createEmptyState` L5245–5734）

> Rust 建议用 `IndexMap`/`IndexSet` 保持 JS Map/Set 插入序；数组保持 Vec 顺序；数字 f64（整数计数用 i64/u64 或 f64 但输出与 JS 一致）。下面列出**全部**初值字段，按用途分组；标 `T4a` 的为本片读/写，其余为后续切片预留（**必须存在于结构体与空态构造，值逐项一致**）。

**A. 身份/毕业（T4a 写 `registerToken`/`noteGraduation`/tick 回填）**
`tokenAddress`, `registered=false`, `createdAtMs`, `totalSupply=0`, `name=null`, `symbol=null`, `creatorAddress=null`, `createTxHash=null`, `_devSelfBuyTokens=0`, `_devWallets=Set()`, `platform=null`, `graduated=false`, `quoteToken=null`, `launchPriceBnb=0`, `_launchFitTicks=[]`, `poolInflowBnb=0`, `graduationThresholdBnb=null`

**B. 时间/跨度/峰后（T4a 写 `firstTickAt`/`firstBlockNumber`/`lastTickAt`/`tickCount`）**
`firstTickAt=null`, `firstBlockNumber=null`, `_firstBlockBuyTokens=0`, `_firstBlockBuyBnbAmount=0`, `_firstBlockLastRelPriceBnb=0`, `_secVol=[]`, `_postPeakBuyBnb=0`, `_postPeakBuyCnt=0`, `_postPeakSmallBuyBnb08=0`, `_postPeakSmallBuyCnt10=0`, `lastTickAt=null`, `_maxTickGapSec=null`, `_maxTickGapAfter20TradesSec=null`, `_lastLongTickGapEndAt=null`, `_lastTickGapSec=null`, `_lastTickGapBlocks=null`, `_entryBundleBuyClusters=0`, `_bundleCountingSince=null`, `_bundleBlocks=null`, `_bundleMaxBuyBlock=null`, `_entryBundlePairMinGapSec=null`, `_bundleClusterTs=null`, `lastSubstantialTickAt=null`, `tickCount=0`

**C. 价格/趋势/状态机（T4a 写 `firstPriceBnb/currentPriceBnb/highestPriceBnb/highestPriceAt/lastPriceAt/lastImpliedBnbUsd/lastFundsBnb/lastOffers/_recentPrices/_relPriceBnb/_relFirstPriceBnb/_firstBuyPriceBnb/_firstTradeAtMs/_minRelPriceBnb/_launchFitTicks/launchPriceBnb/_tradedBlockPrices/_tradedBlockCount`）**
`firstPriceBnb=0`, `currentPriceBnb=0`, `highestPriceBnb=0`, `highestPriceAt=null`, `lastPriceAt=null`, `lastImpliedBnbUsd=0`, `lastFundsBnb=0`, `lastOffers=0`, `_recentPrices=[]`, `_priceSeries=[]`, `_relPriceTrend=[]`, `_relPriceTrendLastPruned=null`, `_dipHighDeque=[]`, `_dipState=null`, `_dipLastTriggerTs=null`, `_shakeoutState=null`, `_mmShapeBrokenSinceMs=null`, `_mmShapeLastEvalMs=null`, `_mmShapeStrictBrokenSinceMs=null`, `_mmShapeStrictLastEvalMs=null`, `_organicShapeLastMs=null`, `_organicShapeLastEvalMs=null`, `_tradedBlockPrices=[]`, `_tradedBlockCount=0`, `_max5sRisePct=0`, `_max10sDropPct=0`, `_earlyBuyBnb=0`, `_earlyFamousBuyBnb=0`, `_holderSeries=[]`, `_holderExSniperStartBlock=null`, `_holderDistinctBlocks=0`, `_holderHistorySnapshots=[]`, `_holderHistoryBlocksMap=null`, `_holderHistoryDirty=false`, `_holderHistoryDeferred=false`

**D. 计数/钱包/K 组（T4a 写 `tradeCount/buyCount/sellCount/totalBuyBnb/totalSellBnb/totalBuyTokens/totalSellTokens/_washDirs/uniqueTraders/_walletNetTokens/holderCount/_holderDustTokens/holderCountExDust/_totalTrades/_buyerAddresses/_buyerVolume/_sellerAddresses/_sellerVolume`；另 `_allHoldTokens`/`_freshHoldTokens` 为惰性字段初 undefined）**
`tradeCount=0`, `buyCount=0`, `sellCount=0`, `totalBuyBnb=0`, `totalSellBnb=0`, `totalBuyTokens=0`, `totalSellTokens=0`, `totalRouterBuyBnb=0`, `gmgnRouterBuyBnb=0`, `_washDirs=Map()`, `uniqueTraders=Set()`, `_walletNetTokens=Map()`, `_walletRoutedBuyBnb=Map()`, `_smartBotBuyBnb=Map()`, `holderCount=0`, `_holderDustTokens=0`, `holderCountExDust=0`, `_bigBuyerCohort=Set()`, `bigBuyersCount=0`, `bigBuyersHeldDust=0`, `_totalTrades=0`, `_slowDevBuyRing=[]`, `_blockGapRing=[]`, `_blockGapLast=null`, `_buyBlockCount=0`, `_bundleBlockCount=0`, `_buyBlocks=null`, `_buyMaxBlock=null`, `_buyBlockWinRing=null`, `_bundle2WalletBnb=0`, `_totalBuyBlockBnb=0`, `_blockLiqMap=null`, `_sellBlockMap=null`, `_entrySmallSellBlocks=null`, `_entrySmallSellBundleCandidateBlocks=null`, `_entrySmallSellBundlePruneAt=0`, `_walletFirstBuyBlock=null`, `_blkCur=null`, `_prevClosedBlkClose=null`, `_prevBlockStat=null`, `_sellStreakBlocks=0`；惰性：`_allHoldTokens`（undefined→首次写 0）、`_freshHoldTokens`（同）

**E. EPR（T4g，全部预留初值）**
`_eprHasPeak=false`, `_eprPeakPrice=0`, `_eprPeakAt=0`, `_eprPeakSeq=-1`, `_eprPeakKey=null`, `_eprPostPeakLow=0`, `_eprPostPeakLowAt=0`, `_eprRowSeq=0`, `_eprCumBuy=0`, `_eprCumSell=0`, `_eprRelDeque=[]`, `_eprUpLegNetBnb=null`, `_eprPendingWallet=Map()`, `_eprPendingCount=0`, `_eprWalletNet=Map()`, `_eprWalletFirstBuyKey=Map()`, `_eprWaveMembers=Set()`, `_eprWaveBuyerCount=0`, `_eprWaveStillLongCount=0`, `_eprPendingHeap=[]`

**F. 滑窗/活动/bundle/块表/RT/even/流通（T4b/T4d/T4e）**
`_recentTicks=[]`, `_activityEvents=[]`, `_blkFlow=Map()`, `_blkFlowMax=-1`, `_actBlockTs=null`, `_walletFirstSeenTs=Map()`, `_bundleEvents=[]`, `_walletFirstBuyTs=Map()`, `_blockBuyAgg=Map()`, `_maxBlockBuyTokens=0`, `_maxBlockBuyBnb=0`, `_maxBlockBuyBlk=null`, `_maxBlockBuyBnbBlk=null`, `_secondBlockBuyBnb=0`, `_secondBlockBuyBlk=null`, `_maxBuyBlockWallets=null`, `_blockBuyWalletsAll=Map()`, `_blockBuyBnbAll=Map()`, `_blockFirstTsAll=Map()`, `_blockTickCountAll=Map()`, `_multiWalletBlockBuyers=Set()`, `_blockBuyWalletBnbAll=Map()`, `_smallBundle5BlockQualified=null`, `_smallBundle5WalletBlockCount=null`, `_maxSingleBuyTickBnb=0`, `_buyAmountsAll=[]`, `_rtWalletBuyTok=Map()`, `_rtWalletSellTok=Map()`, `_rtWalletExactCount=0`, `_rtAmtBook=Map()`, `_rtTotalSells=0`, `_rtExactSellCount=0`, `_rtCrossExactSellCount=0`, `_sbEqBnbPairCount=0`, `_sbEqBnbSellCount=0`, `_sbEqBnbBlockSells=Map()`, `_sbEqBnbArrivalSeq=0`, `_evenBuyBuckets=Map()`, `_circTokens=0`

**G. launch 出生窗（T4e）**
`_launchWindowClosed=false`, `_launchFrozen=null`, `_launchWalletBuys=Map()`, `_launchFirstBuys=Map()`, `_launchBuyBnb=0`, `_launchBlkFirstTs=Map()`, `_launchWalletSells=Map()`, `_launchBlockSellWallets=Map()`, `_launchBlockBuys=Map()`

**H. 持仓/入场/离场（T4f）**
`_positions=Map()`, `_lastPositionKey=null`, `_firstBlockBuyerBnb=Map()`, `_slamRing=null`, `_pendingBuyFire=null`, `_boughtByPointType=null`, `_entryActTotalBnb30s=null`, `_entryWeakZhuangShape=null`, `_entryPremise=null`, `_lastExitKind=null`, `_lastExitAt=null`, `_rebought=null`, `_lastExitWeakZhuang=null`

**I. 首块/K 组/名单/rel/块/静默/链序/分类器（T4a 写 `_firstBuyAt/_firstBlockBuyBnb/_buyerAddresses/_buyerVolume/_sellerAddresses/_sellerVolume/_relPriceBnb/_relFirstPriceBnb/_firstBuyPriceBnb/_firstTradeAtMs/_minRelPriceBnb/_relHighestPriceBnb/_relHighestAt/_lastChainBlock/_lastChainLogIdx`；其余预留）**
`_firstBuyAt=null`, `_firstBlockBuyBnb=0`, `_buyerAddresses=Set()`, `_sellerAddresses=Set()`, `_gmgnBuyerSeen=Set()`, `_gmgnBuyerProfiled=0`, `_buyerVolume=Map()`, `_sellerVolume=Map()`, `_walletDump=Map()`, `_dumpArrivalSeq=0`, `_dumpBest=null`, `_secCurrent=null`, `_secCloses=[]`, `_bar5mCurrent=null`, `_bar5mCloses=[]`, `_relPriceBnb=0`, `_relFirstPriceBnb=0`, `_firstBuyPriceBnb=0`, `_firstTradeAtMs=0`, `_minRelPriceBnb=0`, `_famousNearLaunchBuys=0`, `_famousNearLaunchBuyBnb=0`, `_famousLaunchZoneBuyBnb=0`, `_famousLaunchZoneSellBnb=0`, `_maxEqualBundleWallets=0`, `_pendingBundleBlock=null`, `_famousBigBuyLastAt=null`, `_famousAnyBuyLastAt=null`, `_famousSellEvents=[]`, `_famousSellPendAt=null`, `_famousFollowMaxWallets=0`, `_famousFollowAnchors=[]`, `_famousLifetimeBuyBnb=0`, `_famousLifetimeBuyWallets=Set()`, `_famousBuyWalletsExNotorious=Set()`, `_famousGrpBuyWallets=null`, `_famousGrpBuyBnb=null`, `_famousGrpLastBuyAt=null`, `_famousGrpPosNet=null`, `_smartLifetimeBuyWallets=Set()`, `_smartPosPeak=Map()`, `_smartPosArrivalSeq=0`, `_smartBigBuyLastAt=null`, `_smartSellEvents=[]`, `_smartAnyBuyLastAt=null`, `_machineFlowRing=[]`, `_inflowEntities=Map()`, `_inflowEventAt=null`, `_relHighestPriceBnb=0`, `_relHighestAt=0`, `_curBlock=null`, `_curBlockClose=null`, `_curBlockHigh=null`, `_prevBlockClose=null`, `_maxBlockDropPct=null`, `_maxBlockRisePct=null`, `_blockRiseRing=[]`, `_blockCloseRing=[]`, `_quietSpanMs=0`, `_quietSurgeStartTs=null`, `_quietSurgeBuyBnb=0`, `_quietSurgeSellBnb=0`, `_burstStallMs=0`, `_burstWaveStartTs=null`, `_burstWaveBuyBnb=0`, `_burstWaveSellBnb=0`, `_burstWaveBuyN=0`, `_trendRunMaxPrice=0`, `_trendPullbackN=0`, `_trendMaxPullbackPct=0`, `_quietExitPriceBnb=null`, `_firstBigBuyer=null`, `_walletEvents=[]`, `_quietExitSnap=null`, `_lastChainBlock=null`, `_lastChainLogIdx=null`, `_holderEvents=[]`, `_holderSeriesDirty=false`, `_clsTicks=[]`, `_relHighestPriceUsd=0`, `_afterFirst9sPeakPriceBnb=0`, `_runningMinAfterFirst9sBnb=Infinity`, `_beforeFirst9sPeakMinBnb=Infinity`, `_afterFirst9sReliableCount=0`, `_lastBigTickAt=null`, `dataCollectionRound=1`

> `Infinity` 初始值（`_runningMinAfterFirst9sBnb`/`_beforeFirst9sPeakMinBnb`）在 Rust 用 `f64::INFINITY`；不得序列化进输出（不进因子表）。
> 状态构造 `_createEmptyState(tokenAddress, createdAtMs)`：`createdAtMs: createdAtMs || Date.now()`；Rust 接口必须显式传 `created_at_ms: Option<i64>` + 调用方 `now_ms`，`None`/0 时回落调用方提供的 `now_ms`（**禁止库内取系统钟**）。

### 3.4 隔离/复位要求

- JS 无统一 `reset()`；单测通过 `set*ForTest(null/[])`、`setFreshWalletProfiles`、新建 FA 实例、`setMarketFeedEnabled(false)` 等复位。Rust 必须提供：
  - `SharedFaState::default()`（全部名单 null、override null、fresh 未注入、market 关）
  - `SharedFaState::reset_for_test()`（显式清空到 default；不静默共享）
  - fixture runner 每个 fixture 新建 `SharedFaState`（隔离性），同一 fixture 内如创建多个 `FactorAggregator` 则共享同一 `SharedFaState`（复现 JS 进程级共享）。是否允许生产默认共享由 `FactorAggregator::new` 接收 `SharedFaState` 决定（见 §11 Q1）。
- 实例级 `_lifetimeVolumes` / `_tradedBlockChainsByToken` / `_tradedBlockCountsByToken` / `_gradFundsThresholds` **不跨实例共享**（2026-12-04 事故反证：`_test_lifetime_volume_keys.cjs` E 段双实例隔离）。模块级名单/override/fresh/market 才跨实例共享。

---

## 4. 构造函数 / 配置 / factorParams 默认值

### 4.1 构造读取路径（注意层级）

- `config.fourmemeWs.maxTrackedTokens`（缺省 falsy→300）
- `config.fourmemeWs.factorParams`（浅合并覆盖默认）
- `config.maintainClassifierTracks`（**顶层**；`!== false` 为 true）
- `config.ignoreLaunchPriceBnb`（**顶层**；`=== true`）
- `config.flapP0CachePath`（**顶层**；`|| null`）
- logger 参数仅用于缓存 I/O 警告，不影响业务输出

### 4.2 `FACTOR_PARAM_DEFAULTS` 全清单（56 项，逐字值）

| key | default | key | default |
|---|---:|---|---:|
| minPriceUpdateBnb | 0.002 | firstBlockWindowMs | 3000 |
| trendWindowMs | 30000 | trendMinReliableTicks | 5 |
| trendAbsMinTicks | 3 | crashSpeedWindowMs | 10000 |
| crashSpeedMinDtMs | 3000 | flexFallSwingPct | 8 |
| bigHolderMinCumBuyBnb | 1.0 | secRsiMaxBars | 60 |
| marketCohortWinMs | 2400000 | marketMatureMs | 600000 |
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

> `bundlePumpMinWallets` 默认值来自常量 `BUNDLE_PUMP_MIN_WALLETS=5`（T4e）；T4a 仍须保留该默认项。合并规则：`Object.assign({}, defaults, config.fourmemeWs.factorParams || {})`（**浅合并；未校验类型；未知键保留但无消费**；值为 `undefined`/`null` 会覆盖成它，后续比较按 JS 语义——见 §11 Q4）。

### 4.3 构造器内部对象与顺序

1. 设置 `_config/_logger/_maxTrackedTokens/_fp`
2. `_substantialTickBnb = null; setSubstantialTickBnb(_fp.substantialTickBnb)`：
   - `setSubstantialTickBnb(v)`: `Number.isFinite(v) && v > 0 ? v : null`（字符串/NaN/0/负数→null）
3. `_bcRingEnabled = false`
4. `_maintainCls = config.maintainClassifierTracks !== false`
5. `_ignoreLaunchPriceBnb = config.ignoreLaunchPriceBnb === true`
6. `_flapP0CachePath = config.flapP0CachePath || null`; `_flapP0Cache = null`
7. `_states/_tradedBlockChainsByToken/_tradedBlockCountsByToken/_lifetimeVolumes/_gradFundsThresholds` 空 Map
8. `_preFilter = null; _preFilterSkipped = 0`
9. `_trendDetector = new TrendDetector({minDataPoints:6,maxDataPoints:Infinity,cvThreshold:0.005,scoreThreshold:30,totalReturnThreshold:5,riseRatioThreshold:0.5})`
   - 类内部默认：`minDataPoints = config.minDataPoints || 6`；`maxDataPoints = config.maxDataPoints || Infinity`；`cvThreshold/scoreThreshold/totalReturnThreshold/riseRatioThreshold/minSlopeThreshold` 用 `??`；`minSlopeThreshold` 未传入→0.02（**与类注释 0.001 不一致，按代码 0.02**）
10. `_holderTrendDetector = new HolderTrendDetector({minDataPoints:6,maxDataPoints:Infinity,cvThreshold:0.02,scoreThreshold:30,growthRatioThreshold:3,riseRatioThreshold:0.5})`
    - 类内部 `minSlopeThreshold` 未传入→0.01；其余同上 `??`
11. `_stats = { ticksProcessed:0, pricesAccepted:0, pricesRejectedOutlier:0, factorsEmitted:0, tokensRegistered:0, prunedTokens:0 }`
12. `setBurstCrewRingEnabled(v)`: `_bcRingEnabled = v === true`（严格 true）
13. `setPreFilter(ranges)`：见 §8.1
14. `setFreshWalletProfiles` 不是构造器调用（由外部注入）。

### 4.4 `getStats()` 输出

`{ ..._stats, trackedTokens: _states.size }`。
- 初始 `_stats` 只有 6 键；`chainLateTicks` 在首次 chainLate 时动态出现；`walletDeferredApplied` 在首次 `applyWalletTick`（通过 state 检查后）动态出现。
- 错误路径：`processTick` 无效 tick 返回 null 时**不**增 `ticksProcessed`；`applyWalletTick` 无 state throw 前**不**增 `walletDeferredApplied`。
- `tokensRegistered`：**每次** `registerToken` 调用（含重复注册）/每个真值 `tokenAddress` 都 `++`。
- `factorsEmitted`：只有 `emitFactors` 且 build 返回非 null 时 `++`（`buildFactorMap` 直接调用**不**计入）。
- `prunedTokens`：`pruneStaleTokens` 累加删除总数。

---

## 5. `processTick` 价格段骨架（T4a 实现顺序）

> JS `processTick` 共约 838 行；这里按**执行顺序**列出 T4a 必须保留的步骤与钩子位（标 `[T4a]` / `[hook→Tn]`）。T4a 只实现标 `[T4a]` 的语句；`[hook→Tn]` 在 T4a 中为空/默认 no-op（字段保留），由对应切片填充**同一位置**；不得改顺序。

1. `emitFactors = opts.emitFactors !== false`；`deferWallet = opts.deferWallet === true`；`tokenAddress = tick.token_address`
2. `if (!tokenAddress || !tick.timestamp) return null` `[T4a]`
3. `stats.ticksProcessed++` `[T4a]`
4. `walletAddr = tick.sender_address || tick.trader_address || null` `[T4a]`
5. `ts = tick.timestamp`；取 state；无则 `_createEmptyState(tokenAddress, ts)` 并放入 `_states` `[T4a]`（auto-state `registered=false`, `createdAtMs=ts`）
6. `state.tickCount++`；若 `firstTickAt === null`：`firstTickAt = ts`，`[hook→T4g _marketRegisterBirth]` `[T4a]`
7. 若 `firstBlockNumber === null && tick.block_number != null`：`firstBlockNumber = Number(tick.block_number)` `[T4a]`
8. 局部：`isBuy = tick.trade_type === 'buy'`；`bnbAmount = tick.bnb_amount || 0`；`priceBnb = tick.price_bnb || 0`；`tokenAmount = tick.token_amount || 0`；`blockNumber = tick.block_number != null ? Number(tick.block_number) : null` `[T4a]`
9. `[hook→T4f]` 成交后新买盘 `_nbCumBnb` 累计（`isBuy && bnbAmount>0 && _positions.size>0`）
10. `[hook→T4e]` `if (bnbAmount > 0) _noteSameBlockEqBnbPair(state, tick, isBuy, bnbAmount, blockNumber)`
11. `[hook→T4b]` `if (blockNumber !== null)` 更新 `_blockGapRing`/`_lastTickGapBlocks`/`_blockGapLast`
12. `[T4a]` 隐含汇率/资金：`if (tick.price_usd > 0 && priceBnb > 0) state.lastImpliedBnbUsd = tick.price_usd / priceBnb`；`if (tick.funds_bnb > 0) state.lastFundsBnb = tick.funds_bnb`；`if (tick.offers > 0) state.lastOffers = tick.offers`
13. `[T4a]` 平台与毕业资金累计：
    - `if (!state.platform && tick.platform) state.platform = tick.platform`
    - `if (tick.quote_token && !state.quoteToken) state.quoteToken = String(tick.quote_token).toLowerCase()`
    - `if (state.platform === 'flap' || tick.platform === 'flap') state.poolInflowBnb += isBuy ? bnbAmount * fp.graduationBuyKeep : -bnbAmount * fp.graduationSellTake; else if (state.platform === 'gang' || tick.platform === 'gang') state.poolInflowBnb += isBuy ? bnbAmount : -bnbAmount;`
14. `[T4a]` 计数：`state.tradeCount++`; `isBuy ? buyCount++ : sellCount++`
15. `[T4a]` 对倒方向（直推路径）：`if (!deferWallet && bnbAmount >= WASH_TICK_MIN_BNB && walletAddr) { wd = _washDirs.get(walletAddr) || {b:false,s:false}; wd.b/s=true }`（`WASH_TICK_MIN_BNB=0.02`，`>=`）
16. `[T4a]` 金额/数量/全史累计：
    - `totalBuyBnb += isBuy ? bnbAmount : 0`；`totalSellBnb += isBuy ? 0 : bnbAmount`
    - `totalBuyTokens += isBuy ? tokenAmount : 0`；`totalSellTokens += isBuy ? 0 : tokenAmount`
    - `lv = _lifetimeVolumes.get(tokenAddress) || {buy:0,sell:0}`；`isBuy ? lv.buy += bnbAmount : lv.sell += bnbAmount`；`_lifetimeVolumes.set(tokenAddress, lv)`（**每 tick 必 set，即便 bnbAmount=0**）
17. `[hook→T4g]` 峰后流动性逐秒 `_secVol` 累计
18. `[hook→T4d]` famous 任意买 / smart 任意买 `lastAt` 单调 max
19. `[hook→T4b]` router 买入累计（`AGGREGATOR_ROUTER_ADDRS` 小写比对 `tick.trader_address`；`gmgnRouterBuyBnb` 用 `GMGN_ROUTER_ADDR`）
20. `[hook→T4e]` `if (isBuy) { if (_firstBuyAt===null) _firstBuyAt=ts; if (ts - _firstBuyAt < fp.firstBlockWindowMs) _firstBlockBuyBnb += bnbAmount }`
21. `[hook→T4e]` 首块买入 token/BNB 累计（`isBuy && blockNumber !== null && blockNumber === firstBlockNumber`）
22. `[T4a]` `if (tick.trader_address) state.uniqueTraders.add(tick.trader_address)`（原始大小写；买卖都加）
23. `[hook→T4e]` `_bundleTrackBlock`（买单块登记）
24. `[hook→T4e]` `_blockLiqMap` / `_updateCurBlockTick` / `_blockFirstTsAll`/`_blockTickCountAll`
25. `[T4a]` 链上序迟到判定：
    ```js
    logIdx = tick.log_index != null ? Number(tick.log_index) : null;
    chainLate = false;
    if (blockNumber !== null && logIdx !== null) {
      if (state._lastChainBlock !== null &&
          (blockNumber < state._lastChainBlock ||
           (blockNumber === state._lastChainBlock && logIdx <= state._lastChainLogIdx))) {
        chainLate = true;
        stats.chainLateTicks = (stats.chainLateTicks || 0) + 1;
      } else {
        state._lastChainBlock = blockNumber;
        state._lastChainLogIdx = logIdx;
      }
    }
    ```
    链证据缺失（任一 null）fail-open 不判迟到；同 `(block,li)` 重复行判迟到（`<=`）。
26. `[hook→T4d]` smart inflow 状态机（`!deferWallet && blockNumber!==null ...`）
27. `[T4a]` 离群判定：`priceOutlier = !chainLate && priceBnb > 0 && !_acceptPrice(state, priceBnb)`
28. `[T4a]` 可靠价：`priceReliable = !chainLate && priceBnb > 0 && !priceOutlier && bnbAmount >= fp.minPriceUpdateBnb`
29. `[hook→T4e]` `if (priceReliable) _updateCurBlockReliable(state, blockNumber, priceBnb, logIdx)`
30. `[hook→T4g]` EPR 数据面/可靠价与 `_eprOnPriceRow`
31. `[T4a/T4d]` 钱包聚合：
    - 非 defer：调用 `_applyWalletAggregation(state, tick, {isBuy,bnbAmount,tokenAmount,blockNumber, eprDataPlane, eprRowSeq})`（T4a 实现其 T4a 子集，见 §6）
    - defer：若 EPR 数据面则登记 `_eprPendingWallet`（T4g hook）；T4a 不跑钱包段
32. `[T4a]` 价格追踪（`if (!chainLate && priceBnb > 0 && !priceOutlier)`）：
    - `priceAccepted = true`；`stats.pricesAccepted++`
    - `if (!state.firstPriceBnb) state.firstPriceBnb = priceBnb`（首接受价 write-once）
    - `state.currentPriceBnb = priceBnb`；`state.lastPriceAt = ts`
    - `if (priceBnb > state.highestPriceBnb) { state.highestPriceBnb = priceBnb; state.highestPriceAt = ts }`
    - 持仓峰值/mcap40/最高持有人（T4f hook）、pending fire 峰（T4f hook）
    - `_pushPriceSeriesPoint(state, ts)`（T4c hook；T4a 可先不推但保留调用位——注意 `_priceSeries` 不影响 T4a 键）
    - `else if (priceOutlier) stats.pricesRejectedOutlier++`（`chainLate` 不计 rejected）
33. `[hook→T4f]` `if (!deferWallet) _noteSlamEvent(...)`
34. `[T4a + hooks]` 可靠价块（`if (priceReliable)`）：
    - `state._relPriceBnb = priceBnb` `[T4a]`
    - `if (blockNumber !== null && blockNumber === firstBlockNumber) state._firstBlockLastRelPriceBnb = priceBnb` `[hook→T4e]`
    - **首可靠价冻结** `[T4a]`：
      ```js
      if (state._relFirstPriceBnb === 0) {
        state._relFirstPriceBnb = priceBnb;
        if (fp.holderDustBnb > 0) {
          state._holderDustTokens = fp.holderDustBnb / priceBnb;
          state.holderCountExDust = 0;
          for (const net of state._walletNetTokens.values())
            if (net > state._holderDustTokens) state.holderCountExDust++;
        }
      }
      ```
      （严格 `>`；`holderDustBnb<=0`/NaN 不固化不重扫）
    - 首笔可靠买 `[T4a]`：`if (state._firstBuyPriceBnb === 0 && isBuy) { state._firstBuyPriceBnb = priceBnb; state._firstTradeAtMs = ts }`
    - 滚动最低可靠价 `[T4a]`：`if (state._minRelPriceBnb === 0 || priceBnb < state._minRelPriceBnb) state._minRelPriceBnb = priceBnb`
    - flap P0 拟合 `[T4a]`：
      ```js
      if (!ignoreLaunchPriceBnb && state.platform === 'flap' && !(state.launchPriceBnb > 0)
          && state._launchFitTicks.length < 35 && tokenAmount > 0) {
        state._launchFitTicks.push({trade_type: tick.trade_type, bnb_amount: bnbAmount,
                                    token_amount: tokenAmount, price_bnb: priceBnb});
        if (state._launchFitTicks.length >= 35) {
          const p0 = this._fitFlapP0(state._launchFitTicks);
          state._launchFitTicks = [];
          if (p0 != null && p0 > 0) state.launchPriceBnb = p0;
        }
      }
      ```
    - `[hooks→T4c/T4b/T4d/T4e/T4g]`：`_relPriceTrend.push`、`_updateDipState`、`_tradedBlockPrices` 链（含 `_tradedBlockCount++`/实例映射同步/裁剪 60→40）、`_max5sRisePct`、`_max10sDropPct`、`_pruneRelPriceTrend`、trend 回调族、smartBot 买、famous near_launch、famous/smart flow、famous lifetime、earlyBuy、cls 轨迹、RSI 秒/5m 桶、可靠峰值链（**`_relHighestPriceBnb/_relHighestAt` + `_postPeak*` 清零、pending fire peakRel**）、单块跌幅/涨幅链（`_curBlock*`/`_maxBlockDropPct`/`_blockRiseRing`/`_blockCloseRing`/`_prevBlockClose`）
    - 注：**`_relHighestPriceBnb/_relHighestAt` 属可靠峰值链（T4c/T4g 写点）**；T4a 的 38 键不用，但 T4a 空 state 需有字段。
35. `[hook→T4g]` 峰后买入累计（`if (!chainLate && !_postPeakReset && _relHighestPriceBnb>0 && isBuy && bnbAmount>0 && firstTickAt!==null && ts-firstTickAt <= 600000)`）
36. `[hook→T4b]` `_recentTicks.push` + `_pruneRecentTicks`
37. `[hook→T4g/OPB]` `_clsTicks` push + `_lastBigTickAt` + `_pruneClsTicks`（仅 `_maintainCls`）
38. `[hook→T4g]` `_marketOnTick(tokenAddress, ts, isBuy, bnbAmount, priceBnb, priceReliable, deferWallet ? null : walletAddr)`
39. `[hook→T4b]` quiet 状态机（**在 lastTickAt 更新前**判 gap；`ts - lastTickAt >= fp.quietThresholdMs`）
40. `[hook→T4b]` burst 状态机（阈值 `BURST_STALL_GAP_MS=30000`；`ts guard`）
41. `[T4a 部分 / T4b]` `_prevTickAt = state.lastTickAt`；`state.lastTickAt = state.lastTickAt === null ? ts : Math.max(state.lastTickAt, ts)` `[T4a]`；gap 统计（`_lastTickGapSec`/`_maxTickGapSec`/`_maxTickGapAfter20TradesSec`/`_lastLongTickGapEndAt`）→ T4b
42. `[hook→T4b]` 足额水位累计（`_recentCum*`/`lastSubstantialTickAt`）
43. `[T4a]` 因子构建/emit：
    ```js
    let factors = null;
    if (emitFactors) {
      factors = this._buildFactorMap(state, ts);
      if (factors) {
        stats.factorsEmitted++;
        emit('factorsUpdated', { tokenAddress, factors, tick: {…}, tokenState: state });
      }
    }
    ```
44. `[T4a]` 返回 `{factors, priceAccepted, priceOutlier}`。

### 5.1 价格接受/离群函数 `_acceptPrice(state, priceBnb)`（T4a 必须精确）

- `recent = state._recentPrices`（数组，最多 5）
- `if (recent.length >= 3)`：取中位数 `mid = sorted[floor(n/2)]`——**JS 用固定比较网络实现**（L5906–5939），对正常有限数等价 sort；对 NaN 的排序行为若不希望依赖不可移植的 sort，建议**逐字移植该比较网络**（见 §9 风险）。
- `if (mid > 0 && (priceBnb > mid * OUTLIER_RATIO || priceBnb < mid / OUTLIER_RATIO)) return false;`（`OUTLIER_RATIO=1000`；**严格 >/<，恰 1000× 不拒**）
- 否则 `recent.push(priceBnb); if (recent.length > 5) recent.shift(); return true;`
- 被拒不入 `_recentPrices`；chainLate 不调用本函数（见步骤 27 短路）；`priceBnb<=0` 也不调用。

---

## 6. 钱包段：`applyWalletTick` 与 `_applyWalletAggregation`（T4a 子集）

### 6.1 `_applyWalletAggregation(state, tick, vars)` 执行顺序（T4a 填充部分）

入参：`walletAddr = tick.sender_address || tick.trader_address || null`；`vars = { isBuy, bnbAmount, tokenAmount, blockNumber, eprDataPlane?, eprRowSeq?, smartBotEligible?, deferred? }`。

按 JS 原序：

1. `[hook→T4g]` `if (vars.eprDataPlane === true) _eprOnWalletRow(state, tick, vars)`
2. `[hook→T4e]` `if (isBuy && bnbAmount > state._maxSingleBuyTickBnb) ...`
3. `[hook→T4d/e]` `if (walletAddr && bnbAmount > 0) _trackEntrySmallSellBundle(...)`
4. `[hook→T4f]` 首块买入钱包累计 `_firstBlockBuyerBnb`
5. `[hook→T4e]` 单卖方块 `_sellBlockMap`
6. `[hook→T4e]` 捆绑拉盘钱包段：`if (isBuy && blockNumber !== null) { const e = state._bundleBlocks && state._bundleBlocks.get(blockNumber); if (!e) throw Error(...); ... }`（T4a 钩子为空；**注意**：JS 直推/钱包段在真实运行会执行此校验，T4a 测试不得触发该 throw，T4e 接管后补）
7. `[hook→T4d]` dev 创建交易自买（`state.createTxHash && tick.tx_hash === state.createTxHash`）
8. **`[T4a]` `state._totalTrades++`**（每 tick 恰一次；与 walletAddr/tokenAmount 无关；defer 时在 wallet 段才加）
9. `[hook→T4d]` slowDevBuyRing push + 裁剪
10. `[hook→T4f]` `_walletEvents` push + 裁剪
11. `[hook→T4f]` `_bcRing` push（若 `_bcRingEnabled`；阈值 `BURST_CREW_RING_MAX`）
12. `[hook→T4e]` `if (isBuy) _trackEqualBundleBuy(...)`
13. **`if (walletAddr)` 分支（T4a 内含）**：
    - **`if (tokenAmount > 0)`**（注意 JS 条件严格 `> 0`，0/负值跳过整个净持仓块）：
      - `delta = isBuy ? tokenAmount : -tokenAmount`
      - `_prev = _walletNetTokens.get(walletAddr) || 0`；`_cur = _prev + delta`；`_walletNetTokens.set(walletAddr, _cur)` **`[T4a]`**
      - `[hook→T4e]` `_roundTripNoteTick(...)`
      - `[hook→T4f]` `!isBuy && _positions.size>0` 时 `_fbExitAt` 锁存读取 `_rtWallet*`（T4f 依赖 T4e）
      - **`[T4a]` fresh 持仓累计**：
        ```js
        if (state._allHoldTokens === undefined) state._allHoldTokens = 0;
        if (state._freshHoldTokens === undefined) state._freshHoldTokens = 0;
        state._allHoldTokens += Math.max(0, _cur) - Math.max(0, _prev);
        if (this._isFreshWallet(walletAddr)) {
          state._freshHoldTokens += Math.max(0, _cur) - Math.max(0, _prev);
        }
        ```
      - `[hook→T4d]` smart 持仓峰值、famous 分组在场净持仓
      - **`[T4a]` holderCount 跨 0**：
        ```js
        if (_prev <= 0 && _cur > 0) state.holderCount++;
        else if (_prev > 0 && _cur <= 0) state.holderCount--;
        ```
      - **`[T4a]` holderCountExDust 跨尘门**：
        ```js
        const _d = state._holderDustTokens;
        if (_prev <= _d && _cur > _d) state.holderCountExDust++;
        else if (_prev > _d && _cur <= _d) state.holderCountExDust--;
        ```
      - `[hook→T4d]` `bigBuyersHeldDust`（`_bigBuyerCohort.has(walletAddr)` 时同门 ±1）
      - `[hook→T4d]` `if (isBuy) { if (!_firstBigBuyer && bnbAmount >= firstBigBuyerMinBnb) ...; if (trader 是路由) _walletRoutedBuyBnb... }`
14. **`[T4a]` K 组块（在 `if (walletAddr)` 分支之外，与 tokenAmount 无关）**：
    ```js
    if (walletAddr) {
      const addr = walletAddr;
      if (isBuy) {
        state._buyerAddresses.add(addr);
        state._buyerVolume.set(addr, (state._buyerVolume.get(addr) || 0) + bnbAmount);
        // [T4d] gmgnBuyerSeen/Profiled、bigBuyerCohort 入队（读 _buyerVolume 与 _walletNetTokens）
      } else {
        state._sellerAddresses.add(addr);
        state._sellerVolume.set(addr, (state._sellerVolume.get(addr) || 0) + bnbAmount);
      }
    }
    ```
    > T4a 只实现 `_buyerAddresses/_buyerVolume/_sellerAddresses/_sellerVolume` 4 个写点；`_gmgnBuyerSeen/_gmgnBuyerProfiled/_bigBuyerCohort` 留 T4d。为了后续 T4d 在同一处插入，保留注释/钩子位。
15. `[hook→T4d]` `_walletDump` / `_dumpTouch`
16. `[hook→T4d]` defer 专属补跑（smartBot/famous/wash 方向）
    - **注意 T4a 的 `_washDirs` defer 写点**：在 JS 该段 `if (vars.deferred === true && bnbAmount >= WASH_TICK_MIN_BNB && walletAddr) { ... }` 位于步骤 16 的 defer 补跑段；T4a 必须实现（即使其它名单补跑留 T4d），且 `vars.deferred === true` 仅在 `applyWalletTick` 传 true；直推调用 `processTick` 时 `vars` 无 `deferred` 字段且价格段已写过，故不会双击。
17. `[hook→T4b]` `_activityEvents.push`、`_blkFlow`、`_actBlockTs`、`_walletFirstSeenTs`、`_noteFollowCrowd`、`_pruneActivityEvents`
18. `[hooks→T4e/T4d]` launch 窗推进、bundle 事件、circTokens、买单表、块表、even 桶、`_buyBlockTrack`、launch 钱包表、T443/T446 块等、K 组卖侧、T147 等额簇、收尾
19. `[hooks→T4c/d]` holderTrend/holderHistory 写点（defer 事件缓冲 vs 直接快照）

> **两阶段 defer 的 T4a 可见差异**（fixture 必测）：
> - 价格段 `processTick(deferWallet=true)` 结束时（价格版 emit）：`tradeCount/buyCount/sellCount/buyVolumeBnb/uniqueTraderCount/lifetime*/currentPrice*/highest*/marketCap/tvl/txVolumeU24h/...` 已更新；而 `holders/holdersExDust/holdersExSybil/freshWalletHoldPct/buyWallets/washWalletCount/sinceLaunchTrades/tradesPerSecSinceLaunch` **仍为上一状态**（本 tick 尚未进钱包段）。`applyWalletTick` 后两者更新并再次 emit。
> - 直推路径（`deferWallet=false`）：价格段后在同一个 `processTick` 内执行 `_applyWalletAggregation`，最后只 emit 一次，全部 T4a 键均为当前值。
> - wallet 段乱序回推：`holderCount`/`_walletNetTokens`/`buyWallets`/`sinceLaunchTrades`/`_allHoldTokens` 任意序收敛（只依赖单钱包净持仓序列/集合/加法）；`_totalTrades` 只与次数有关（乱序次数相同则值同）。

---

## 7. `buildFactorMap` 公共前置与 T4a 38 键规格

### 7.1 `_buildFactorMap(state, now, opts)` 公共前置（全量路径，`opts=null`）

严格按 JS 顺序（L9748 起）：

1. `bnbUsd = state.lastImpliedBnbUsd || 0`
2. `currentPriceBnb = state.currentPriceBnb || 0`
3. `firstPriceBnb = state.firstPriceBnb || currentPriceBnb`（**本地计算值，也是输出键 `firstPriceBnb` 的值**）
4. `currentPrice = bnbUsd > 0 ? currentPriceBnb * bnbUsd : 0`
5. `firstPrice = bnbUsd > 0 ? firstPriceBnb * bnbUsd : 0`
6. `age = state.createdAtMs ? (now - state.createdAtMs) / 60000 : 0`
7. `tokenAgeSec = state.createdAtMs ? (now - state.createdAtMs) / 1000 : 0`
8. `sinceFirstTradeSec = state._firstTradeAtMs > 0 ? (now - state._firstTradeAtMs) / 1000 : null`
9. **preFilter 判定**（在 T4a 38 键计算前，`_preFilter && _positions.size===0`）：
   ```js
   const inAnyRange = this._preFilter.some(r => !(age < r.minAgeMinutes || age > r.maxAgeMinutes));
   if (!inAnyRange) { this._preFilterSkipped++; return null; }
   ```
   通过后：
10. `earlyReturn` / `riseSpeed` / `drawdownFromHighest`（§7.2）
11. `[hooks→T4f]` `peakProfitPct` running max（全 positions）、`_positionFactors`、`_entryPremiseFailed` 等
12. `[hooks→T4b..T4h]` 其他族计算（各切片）
13. 构造 `factors` 对象字面量（T4a 38 键在其中无条件发射；无 `neededKeys` 时全部计算）
14. `factors.fdv = factors.marketCap`
15. 渐进 trend/holderTrend 键（T4c，数据不足时缺席）
16. 尾部状态推进（T4g/T4h：`_noteMmShapeState`、`_noteMmShapeStrictState`、`_noteOrganicShapeState`、`secSinceOrganicShape`）
17. `return factors`

> JS `_buildFactorMap(state, now, {neededKeys})` 的未请求键占位/null 契约属 T4i；T4a 只要求 `opts=null` 全量路径逐键一致。`factors` 对象内**不得做 JS 式的对象展开**（V8 热路径退化事故）；Rust 侧对应要求：热路径避免动态 Map 分配/重复克隆，T4a 的 `FactorMap` 建议用固定结构体/预分配 map（见 §8/§10）。

### 7.2 T4a 38 键逐键规格

> 公共约定：所有数字为 IEEE-754 f64；`parseFloat(x.toFixed(n))` 按 JS 语义（见 §7.3）；`Object.is` 级别对 -0/NaN 注意；缺证据一律按下面每键写明的 `null`/`0` 方向（不得统一兜底）。

| # | 键 | 类型/单位 | 精确公式 | 依赖状态 | 写入时机 | null/NaN/边界 | 最小反例 | 测试/台账锚 |
|---|---|---|---|---|---|---|---|---|
| 1 | `platform` | string\|null | `state.platform \|\| null` | `platform` | register（真值覆盖）/ tick 回填（仅空时） | 未设→null；空串→null；`undefined`→null | `registerToken(addr,{platform:'flap'})` → `'flap'`；再 `{platform:'fourmeme'}` 覆盖为 `'fourmeme'`（代码事实） | T4a fixture；`_test_fourmeme_fa_factors` |
| 2 | `age` | number 分钟 | `state.createdAtMs ? (now - state.createdAtMs)/60000 : 0` | `createdAtMs`、`now` | 读时现算（as-of 入参） | `createdAtMs=0` 不可能（构造兜底）但公式给 0；`now<createdAtMs` → 负值（合法，preFilter 需 -∞ 下界）；`Date.now` 不得用于此处 | `createdAtMs=T0, now=T0+60_000` → `1` | `_test_token_age_sec` A2；`_test_fa_prefilter` C2 |
| 3 | `tokenAgeSec` | number 秒 | `state.createdAtMs ? (now - state.createdAtMs)/1000 : 0` | 同上 | 读时 | 同 age×60；负龄真实存在（发现墙钟晚于链上首 tick） | `now=T0+90_000` → `90` | `_test_token_age_sec` A1/A3/A4，I2 |
| 4 | `sinceFirstTradeSec` | number 秒\|null | `state._firstTradeAtMs > 0 ? (now - state._firstTradeAtMs)/1000 : null` | `_firstTradeAtMs` | 首笔**可靠买** `priceReliable && isBuy && _firstBuyPriceBnb===0` 时写 `ts`（write-once） | 未见首买→null（fail-closed）；仅卖先到不锚定；后续买不重锚；可为负（now 早于锚） | 注册 T0，首买 T0+50s，`now=T0+72s` → `22`；卖先到→null | `_test_token_age_sec` I1–I5 |
| 5 | `currentPrice` | number USD | `bnbUsd > 0 ? currentPriceBnb * bnbUsd : 0` | `currentPriceBnb`, `lastImpliedBnbUsd` | 读时 | 无隐含汇率→0（非 null）；`lastImpliedBnbUsd` 由任意 tick `price_usd>0 && price_bnb>0` 刷新（含 chainLate/outlier 行） | `price_bnb=1e-8, price_usd=6e-6` → bnbUsd=600，`currentPrice=6e-6` | `_test_fourmeme_fa_factors` |
| 6 | `currentPriceBnb` | number BNB | `state.currentPriceBnb \|\| 0` | `currentPriceBnb` | 任意接受价（非 chainLate、非 outlier、`priceBnb>0`）更新 | 未接受→0；NaN 在 `\|\|0` 转 0 | 首 tick 被 outlier 拒→0；次 tick 接受→其价 | `_test_fa_deferred_wallet_feeding` |
| 7 | `firstPrice` | number USD | `bnbUsd > 0 ? firstPriceBnbLocal * bnbUsd : 0`，其中 `firstPriceBnbLocal = state.firstPriceBnb \|\| currentPriceBnb` | 同 5+8 | 读时 | **回退语义**：`firstPriceBnb` 尚未写入但有 accepted current 时用 current；无汇率→0 | 仅手动写 currentPriceBnb 无 firstPriceBnb → firstPrice=current*bnbUsd | fixture 必测（回退容易漏） |
| 8 | `firstPriceBnb` | number BNB | `state.firstPriceBnb \|\| currentPriceBnb`（**本地回退值，非原始 state 字段**） | `firstPriceBnb`, `currentPriceBnb` | 首个 accepted 价 write-once（`if (!state.firstPriceBnb)`） | 若首价=0 不可能（接受门 >0）；未接受且 current=0→0；非 accepted（outlier/chainLate）不写 | 首 tick outlier 不入 price tracking；先接受 1e-8 后高价→仍 1e-8 | `_test_fourmeme_fa_factors` |
| 9 | `highestPrice` | number USD | `bnbUsd > 0 ? state.highestPriceBnb * bnbUsd : 0` | `highestPriceBnb`, `lastImpliedBnbUsd` | 任意接受价严格 `>` 更新 highest + `highestPriceAt=ts` | 无接受价→0；无汇率→0；注意用**任意接受价**轨（非可靠价 `_relHighestPriceBnb`） | 接受价 1e-8 → 2e-8 更新；outlier 0.01 不更新 | `_test_fourmeme_fa_factors` |
| 10 | `highestPriceTimestamp` | number ms\|null | `state.highestPriceAt` | `highestPriceAt` | 随 highest 更新写 `ts`；初始 null | 无接受价→null；`ts` 可为 0？tick timestamp 0 被拒，故非 0；等值价不更新（严格 >） | 最高价出现在 T+3s → 该 ts；同价后续 tick 不改时间戳 | 仅非 FA 测试提及（P1 风险，需专门 fixture） |
| 11 | `drawdownFromHighest` | number % | `state.highestPriceBnb>0 && currentPriceBnb>0 ? ((currentPriceBnb - state.highestPriceBnb)/state.highestPriceBnb)*100 : 0` | 同 6/9 | 读时 | 无峰或无现价→0；**原始未舍入**；基准=任意接受价峰（非可靠峰） | 峰 2e-8、现 1e-8 → `-50` | `_test_fourmeme_fa_factors` |
| 12 | `earlyReturn` | number % | `firstPriceBnbLocal>0 && currentPriceBnb>0 ? ((currentPriceBnb - firstPriceBnbLocal)/firstPriceBnbLocal)*100 : 0` | 同 7/8/6 | 读时 | 无首价/现价→0；原始未舍入；BNB 比值（USD 比值相同，刻意不用 USD 避免汇率漂移） | first=1e-8,current=1.5e-8 → `50` | `_test_fourmeme_fa_factors` |
| 13 | `riseSpeed` | number (%/分钟) | `age > 0 ? earlyReturn / age : 0` | `age`, `earlyReturn` | 读时 | `age<=0`→0（含负龄）；**未舍入**；注意 age 分钟、earlyReturn % | age=1min, earlyReturn=50 → 50 | `_test_fourmeme_fa_factors` |
| 14 | `collectionPrice` | number USD | 同 `firstPrice`（= `firstPrice` 值，兼容旧前端） | 同 7 | 读时 | 同 7 | 同 7 | 无单测专用（P0 风险：任何 test 未出现） |
| 15 | `launchPrice` | number USD | 同 `firstPrice`（兼容旧前端；**不是** launchPriceBnb 发行价！） | 同 7 | 读时 | 同 7；历史键名易误解，按 JS 逐字 | 同 7 | 仅非 FA 测试提及（P1 风险） |
| 16 | `marketCap` | number BNB | `state.totalSupply > 0 && currentPriceBnb > 0 ? currentPriceBnb * state.totalSupply : 0` | `totalSupply`, `currentPriceBnb` | 读时 | 缺 supply 或现价→0（有证据零值）；**BNB 域**（T84）；未舍入 | supply=1e9, price=1e-8 → 10 | `_test_fourmeme_fa_factors`、`_test_mcap_bnb_domain` |
| 17 | `fdv` | number BNB | `factors.fdv = factors.marketCap`（字面量初占位 0，构建尾赋值） | 同 16 | 读时 | 恒等于 marketCap（含 0）；若实现遗漏赋值为 0=错误 | 同 16 → 10 | `_test_fourmeme_fa_factors` |
| 18 | `txVolumeU24h` | number USD | `bnbUsd > 0 ? (state.totalBuyBnb + state.totalSellBnb) * bnbUsd : 0` | totals, `lastImpliedBnbUsd` | 读时 | 无汇率→0；全 life 累计（非 24h 滚动）；含 chainLate/outlier 流量；**未舍入** | buy 1 + sell 0.5, bnbUsd=600 → 900 | 任何 test 未出现（P0 风险，需 fixture） |
| 19 | `tvl` | number USD | `bnbUsd > 0 ? state.lastFundsBnb * bnbUsd : 0` | `lastFundsBnb`, `lastImpliedBnbUsd` | `lastFundsBnb` 仅在 `tick.funds_bnb > 0` 时更新 | 无汇率/无 funds→0；注意 `funds_bnb=0` 不覆盖旧值（`>0` 门） | funds=10, bnbUsd=600 → 6000 | 仅非 FA 测试提及 |
| 20 | `tradeCount` | integer | `state.tradeCount` | `tradeCount` | **价格段**每有效 tick `++`（含 defer） | 无效 tick（缺 token/ts）不计数；NaN bnb 仍计（`\|\|0`）；任何非 buy 计 sell | 2 tick → 2 | `_test_fourmeme_fa_factors`、deferred [3] |
| 21 | `buyCount` | integer | `state.buyCount` | `buyCount` | 价格段 `isBuy===true` 时 `++` | `trade_type` 缺失/非 `'buy'` 不计 buy（计 sell） | buy+sell → 1/1 | 同上 |
| 22 | `sellCount` | integer | `state.sellCount` | `sellCount` | 价格段 `else` 分支 `++` | 同 21 | 同上 | 同上 |
| 23 | `uniqueTraderCount` | integer | `state.uniqueTraders.size` | `uniqueTraders: Set<string>` | 价格段 `if (tick.trader_address) add(raw string)`（买卖都加） | **trader 口径**（非 wallet/sender）；不得 lowercase；空/null 不加 | sender 多个但同一 GMGN trader → 1；两 trader→2 | `_test_fa_wallet_denomination` A1/B3/D3 |
| 24 | `buyVolumeBnb` | number BNB | `state.totalBuyBnb` | `totalBuyBnb` | 价格段 `+= isBuy ? bnbAmount : 0`（全量含 defer/chainLate/outlier；`bnb<=0` 加 0 或负） | **未舍入**；与 lifetime 不同，prune 后归零重计 | buy 1.5+2.5+0.6 → 4.6 | `_test_lifetime_volume_keys` A2/A4 |
| 25 | `buyWallets` | integer | `state._buyerAddresses.size` | `_buyerAddresses: Set<raw wallet>` | **钱包段** `isBuy && walletAddr` add（与 tokenAmount 无关；即使 0） | wallet=sender\|\|trader；raw 大小写；清仓不回退；defer 价格段滞后为旧值 | 3 个真 sender 经 GMGN 买 → 3 | `_test_fa_wallet_denomination` A1/B1/B2/B4，deferred [2]/[4] |
| 26 | `lifetimeBuyVolumeBnb` | number BNB | `_lifetimeVolumes.get(tokenAddress)?.buy \|\| 0` | 实例 `_lifetimeVolumes` | 价格段每 tick 累计 buy（`lv.buy += isBuy?bnb:0`） | **实例级跨 prune 存活**；未 tick→0（有证据零值）；不随 prune 清零；双实例互不共享；**未舍入** | live 26.989 → prune → +1.393 → 28.382 | `_test_lifetime_volume_keys` A1/A2/B4/E1–E3 |
| 27 | `lifetimeTradeVolumeBnb` | number BNB | `lv ? lv.buy + lv.sell : 0` | 同上 | 同上（sell 累 lv.sell） | 同上；全史买+卖；`buy+sell` 顺序固定为 buy 后 sell（IEEE 加法顺序） | 4.6+0.4=5.0 | 同上 A3/B5 |
| 28 | `freshWalletHoldPct` | number % \| null | `_freshProfilesInjected ? (state._allHoldTokens > 0 ? parseFloat(((state._freshHoldTokens / state._allHoldTokens)*100).toFixed(2)) : 0) : null` | `_allHoldTokens`,`_freshHoldTokens`, 模块级 `_freshWalletWinrates/_freshProfilesInjected` | **钱包段** tokenAmount>0 时增量更新两累计（`Math.max(0,cur)-Math.max(0,prev)`）；`_isFreshWallet(walletAddr)` 决定是否加 fresh | 未注入→**null**；已注入但无正持仓→0；注入空 map→所有钱包 fresh；**`_isFreshWallet` 用原始 walletAddr（未 lowercase）查小写键 map**：大写地址被当 fresh（漏洞形状，按 JS 保留）；`Number(w)\|\|0`；旧 `_holderDust` 无关 | 注入 `{ '0xabc':0.5 }` + 钱包 `0xABC` 买 → fresh=100；小写 `0xabc` 买 → 0 | `_test_holders_ex_dust`? 实际在 `_test_fourmeme_fa_factors` / wallet denomination；需专门 fixture（P1） |
| 29 | `holders` | integer | `state.holderCount` | `holderCount` | 钱包段 net 跨 0 边界 ±1（仅 `tokenAmount>0`） | wallet 键 raw sender\|\|trader；净持仓 ≤0 不计；零 tokenAmount 不变；defer 价格段滞后 | 买 100 两钱包 → 2；卖光一个 → 1 | `_test_fourmeme_fa_factors`、`_test_holders_ex_dust` A/B/C、`_test_fa_deferred_wallet_feeding` [2]/[4] |
| 30 | `holdersExDust` | integer | `state.holderCountExDust` | `holderCountExDust`, `_holderDustTokens`, `holderDustBnb` | 钱包段跨尘门 `_d` 边界 ±1；**首可靠价**到达时固化 `_d = holderDustBnb / priceBnb` 并全 map 重扫 `net > _d` | 无可靠价/`holderDustBnb<=0`：`_d=0` → 与 holders 同（fail-open）；`holderDustBnb` 默认 0.015；固化只发生一次（`_relFirstPriceBnb===0` 分支）；严格 `>`；**重扫在价格段（可能早于 defer wallet 段）**，之后钱包段按新 `_d` 增量 | 10 钱包各 0.0015B + 1 大钱包：holders=11，exDust=1（首价下 T 门） | `_test_holders_ex_dust` A–I；`_test_fourmeme_fa_factors` |
| 31 | `holdersExSybil` | integer | `sybilRosterActive ? state.holderCount - _sybilClusterHolderN : state.holderCount`；`sybilRosterActive = _sybilClusterWallets && size>0`；`_sybilClusterHolderN` = `_walletNetTokens` 中 `v>0 && sybilSet.has(addr.toLowerCase())` 的条数 | `holderCount`, `_walletNetTokens`, 模块级 `_sybilClusterWallets`（小写 Set） | 读时计算（完整路径；`_SYBIL_FACTOR_KEYS` 任一请求时） | roster null/空→原 holderCount（不扣）；roster 非空→扣簇内正净钱包数（按 `addr.toLowerCase()` 匹配，raw 键大小写不敏感匹配）；**不在 subset fast list**（请求它回落完整路径） | 3 holders 中 2 个小写地址在 sybil Set → 1 | `_test_sybil_cluster_factor`；`_test_fourmeme_fa_factors` |
| 32 | `graduationProgress` | number \| null | `platform ∈ {'flap','gang'} ? _graduationFundsProgress(state) : (totalSupply>0 && _relPriceBnb>0 ? (_relPriceBnb*totalSupply)/fp.graduationAnchorBnb : null)`；`_graduationFundsProgress = threshold>0 ? poolInflowBnb/threshold : null`；`threshold`: gang=`graduationThresholdBnb ?? 15`，其他=`_gradFundsThresholds.get(quoteToken)` 若 `!=null && >0`，否则 `fp.graduationFundsBnb` | `platform`, `poolInflowBnb`, `_relPriceBnb`, `totalSupply`, `graduationThresholdBnb`, `_gradFundsThresholds`, `quoteToken`, fp 三项 | 价格段累 `poolInflowBnb`（flap 0.98/1.0204；gang 1.0/1.0）与 `_relPriceBnb`；`noteGraduation` 学 flap 阈值；读时 | 系统时钟无关；four.meme 缺 supply/可靠价→null；`graduationAnchorBnb` 未做 >0 保护（配置 0 → Infinity，见 §11 Q4）；**未舍入**；platform='' / null / 未知走 four.meme 分支；gang branch 仅数据驱动不删（见 Q7） | fourmeme: `_rel=1e-8,supply=1e9` → 10/72≈0.1389；flap: buy 10 → pool 9.8 / 15.998… | `_test_graduation_sell_and_anchor` A/B；`_test_gang_graduation_progress` A–E |
| 33 | `tweetAuthorType` | integer | 恒 `0` | — | 读时 | 叙事已解耦；无条件输出 0（不得 null） | 任意 → 0 | 仅非 FA 测试提及（P1 风险） |
| 34 | `dataCollectionRound` | integer | `state.dataCollectionRound` | `dataCollectionRound`（初 1） | 构造初始 1；FA 无写点（外部若改 state 则读出） | 默认 1；无 null | 空 state → 1 | 仅非 FA 测试提及（P1 风险） |
| 35 | `buyCountRatioPct` | number % \| null | `state.tradeCount > 0 ? parseFloat((state.buyCount/state.tradeCount*100).toFixed(2)) : null` | 计数 | 读时 | 无交易→null（不是 0）；`toFixed(2)`+parseFloat；**在 subset fast list 之外**（非 subset 输出） | 1 buy 1 sell → 50；0 trade → null | `_test_fourmeme_fa_factors`（白名单） |
| 36 | `washWalletCount` | integer | `count of state._washDirs.values() where d.b && d.s`（`_need('washWalletCount') ? … : 0`，全量路径 _need 恒真） | `_washDirs: Map<wallet,{b,s}>` | 价格段（`!deferWallet`）或钱包段 defer 补跑：`bnbAmount >= 0.02 && walletAddr` 时置方向位；读时计数 | 仅单边（只买或只卖）不计；`>=` 0.02 入表；walletAddr 必须真值；defer 价格段滞后；`neededKeys` 不含时给 0（T4i）；不在 subset fast list | 同钱包买 0.02 + 卖 0.02 → 1；只买→0 | `_test_wash_wallet_arm` / `_test_fourmeme_fa_factors` |
| 37 | `sinceLaunchTrades` | integer | `state._totalTrades` | `_totalTrades` | **钱包段**每 tick `++`（`_applyWalletAggregation` 步 8；defer 时 applyWalletTick 才加） | 价格段 emit 时滞后一 tick；与 `tradeCount` 不同（后者价格段立即 +）；非买卖校验不受 walletAddr 影响；prune 后新 state 从 0 起 | defer price 段：tradeCount=1、sinceLaunchTrades=0；apply 后 both=1 | `_test_fa_deferred_wallet_feeding` [7]；`_test_fourmeme_fa_factors` |
| 38 | `tradesPerSecSinceLaunch` | number trades/s \| null | `tokenAgeSec > 0 ? parseFloat((state._totalTrades / tokenAgeSec).toFixed(4)) : null` | `_totalTrades`, `tokenAgeSec` | 读时 | `tokenAgeSec<=0`→null（负龄→null，因 `>0` 假）；`_totalTrades=0` 且龄>0→0；`parseFloat(toFixed(4))`；defer 价格段滞后 | 龄 2s、1 笔 → 0.5；龄 0 → null；neg age → null | `_test_fourmeme_fa_factors`；`_test_mm_*` 条件 |

### 7.3 舍入/数值语义（T4a 涉及）

1. **`parseFloat(x.toFixed(n))`**：JS 的 `toFixed` 不是 Rust `format!("{:.n}")` 的简单复用（十进制边界二进制 quirk）：
   - 例：`(1.005).toFixed(2) === "1.00"`（parseFloat=1）、`(2.675).toFixed(2) === "2.67"`（=2.67）；Rust 需按 ECMAScript `Number.prototype.toFixed` 算法实现（内部先按十进制精确值取整、半到远离/或按实现规范；不能直接依赖 Rust Display 的 half-even 或最近值）。
   - 非有限：`(Infinity).toFixed(2) === "Infinity"`、`(-Infinity).toFixed(2)==="-Infinity"`、`(NaN).toFixed(2)==="NaN"`；`parseFloat` 后仍是 ±Infinity/NaN。
   - `-0`：`(-0).toFixed(2)==="0.00"` → parseFloat 0（正 0）。
   - 极大数：`(1e21).toFixed(2)==="1e+21"`（toFixed 对 ≥1e21 返回 `Number.prototype.toString` 指数形式）。
   - 必须在 `richer-core::jsnum` 提供 `js_to_fixed_to_f64(x, digits)`（或 `js_to_fixed` 字符串 + `js_parse_float`）并单测上述边界；T4a 的使用点：`tradesPerSecSinceLaunch`（4 位）、`freshWalletHoldPct`（2 位）、`buyCountRatioPct`（2 位）。
2. **`Math.round`**：T4a 38 键未直接用 `Math.round`，但后续键会用；先在 `jsnum` 实现 JS 语义（向 +∞ 取半：`Math.round(-0.5) === -0`、`Math.round(0.5)===1`、`Math.round(-1.5)===-1`），Rust `f64::round()` 是向远离零，**不得直接用**。
3. **`Object.assign` 默认值合并**：`factorParams` 覆盖是浅合并；若用户传 `null` 覆盖数值，后续 `>=`/`>` 比较按 JS 行为（如 `null >= 0` 为 true！在 JS 里 null 参与关系比较会转 0）——Rust typed f64 无法表达 `null`，需在 config 层决定是否拒绝非法值或定义转换（§11 Q4）。
4. **NaN/Infinity**：T4a 正常输入下输出有限；`Math.max`/`Math.min` 保序；`-0` 输出 JSON 时按 JS `JSON.stringify` 为 `0`；Rust 对照用 `serde_json` 数值；比较器数字相等按数值，rounded 键另做精确十进制断言。
5. **Map/Set 顺序**：`_walletNetTokens` 迭代影响 `holdersExSybil`（计数，序无关）、`holderDustTokens` 重扫（计数，序无关）、`fresh`（累加顺序：wallet 到达序，但浮点加法顺序可能影响尾差 → Rust 必须保持插入序 IndexMap）。`_buyerAddresses`/`_sellerAddresses`/`uniqueTraders` 仅 size。
6. **`Math.max(0, _cur) - Math.max(0, _prev)`**：JS `Math.max(0, -0)` 返回 `0`（+0）；Rust 用 `f64::max` 注意 -0 行为（`f64::max(0.0, -0.0)` 在 Rust 可能返回 0.0/ -0.0 视实现；建议显式 `if v > 0 { v } else { 0.0 }` 以避免 -0）。

### 7.4 `getFactorKeys` 的 23 个渐进键（T4c 补入）

`trendTotalReturn, trendRiseRatio, trendCV, trendRecentDownCount, trendRecentDownRatio, trendConsecutiveDowns, trendDrawdownFromWindowHigh, trendPriceUp, trendMedianUp, trendSlope, trendStrengthScore, holderTrendGrowthRatio, holderTrendRiseRatio, holderTrendCV, holderTrendRecentDecreaseCount, holderTrendRecentDecreaseRatio, holderTrendConsecutiveDecreases, holderTrendHolderCountUp, holderTrendMedianUp, holderTrendSlope, holderTrendStrengthScore, holderTrendSlopeExSniper, holderTrendRecent4RiseCount`

T4a：`getFactorKeys()` 必须并入这些（即使 T4c 尚未实现，先按 JS 显式列表加入——它们已在 JS L2417–2427 硬编码）。这样 T4a 结束时键集 = `{38 键} ∪ {23 键}`（若其它切片未实现）；最终 490 键 sha 由 T4i 校验。

---

## 8. `preFilter` / `shouldSkipTickBuild` 基础

### 8.1 `setPreFilter(ranges)`（L4538–4555）

```js
if (!ranges || (Array.isArray(ranges) && ranges.length === 0)) { this._preFilter = null; return; }
this._preFilter = (Array.isArray(ranges) ? ranges : [ranges]).map(r => ({
  minAgeMinutes: r.minAgeMinutes ?? -Infinity,
  maxAgeMinutes: r.maxAgeMinutes ?? Infinity,
}));
```

- `null`/`undefined`/`[]` → 清空（`_preFilter=null`；**不清 `_preFilterSkipped`**）
- 非数组单对象 → 包成一项
- `??` 仅对 `null`/`undefined` 填缺省；**下界缺省 `-Infinity`（不是 0）**（负 age 真实存在，事故 17da408e：`_test_fa_prefilter` C 段）
- `{minAgeMinutes:0}` 保留 0；`NaN` 保留 NaN（后续 `age < NaN`/`age > NaN` 均 false → `!(false||false)=true` → 永不跳过，等价放行）
- Rust 签名：`set_pre_filter(Option<&[AgeRange]>)` 或单个；保留 `NaN`/`±Infinity` 语义（`Option<f64>` + `f64::NEG_INFINITY`/`INFINITY`）

### 8.2 `shouldSkipTickBuild(tokenAddress, now)`（L4570–4581）

```js
if (!this._preFilter) return false;
const state = this._states.get(tokenAddress);
if (!state || state._positions.size > 0) return false;
const age = state.createdAtMs ? (now - state.createdAtMs) / 60000 : 0;
const inAnyRange = this._preFilter.some(r => !(age < r.minAgeMinutes || age > r.maxAgeMinutes));
if (!inAnyRange) { this._preFilterSkipped++; return true; }
return false;
```

- 唯一判定谓词要求：与 `_buildFactorMap` 内 preFilter 判定**同形同义**（JS 两处逐字复制；Rust 抽单一 `should_skip_for_age(state.age, ranges)` 供两处调用，**避免双实现漂移**）。两边副作用相同：出窗则 `_preFilterSkipped++`。
- 差异点：`shouldSkipTickBuild` 在 `!state` 时返回 false（不计数）；`_buildFactorMap` 在 `!state` 调用方已提前返回 null；持仓 `_positions.size>0` 两边都豁免（T4f 前只要 positions 空即等价；T4a 需保留字段与判断）。
- `now` 必须是 as-of 入参（禁止 `Date.now`）。

### 8.3 `getPreFilterSkipped()`

直接返回 `_preFilterSkipped`。

---

## 9. 对拍 fixture 设计（T4a）

### 9.1 Schema（沿用 plan §7.1；T4a 用到的 op 子集）

`rust/fixtures/fa/t4a/<id>.json`（小 fixture 进 git；大历史 tick 流登记 `fixture-index.json` 并在 182 生成）：

```json
{
  "fixtureId": "fa-t4a-basic-001",
  "slice": "M1-T4a",
  "baselineCommit": "093732b3",
  "config": {
    "fourmemeWs": { "maxTrackedTokens": 300, "factorParams": {} },
    "maintainClassifierTracks": true,
    "ignoreLaunchPriceBnb": false,
    "flapP0CachePath": null
  },
  "clock": { "nowMs": 1700000000000 },
  "shared": {
    "freshWalletProfiles": null,
    "sybilClusters": null,
    "rosters": { "smartBot": null, "sniper": null, "copy": null, "gmgnProfiled": null,
                 "famousCopy": null, "notorious": null, "smartMoney": null,
                 "machine": null, "famousBehavior": null, "cheatCrew": null }
  },
  "ops": [
    { "op": "setPreFilter", "ranges": [{ "minAgeMinutes": 0, "maxAgeMinutes": 3 }] },
    { "op": "setFreshWalletProfiles", "winrates": [["0xabc", 0]] },
    { "op": "setSybilClustersForTest", "wallets": ["0xaaa"] },
    { "op": "registerToken", "token": "0xt", "info": { "createdAtMs": 1699999940000, "totalSupply": 1000000000, "platform": "fourmeme", "creatorAddress": "0xdev", "launchPriceBnb": 4.5e-9 } },
    { "op": "processTick", "tick": { "…": "…" }, "opts": { "emitFactors": true, "deferWallet": false } },
    { "op": "applyWalletTick", "tick": { "…": "…" }, "opts": { "emitFactors": true } },
    { "op": "noteGraduation", "token": "0xt", "fundsBnb": 15.99, "quoteToken": null },
    { "op": "pruneStaleTokens", "maxAgeMs": 1800000, "heldTokens": [], "nowMs": 1700000000000 },
    { "op": "buildFactorMap", "token": "0xt", "now": 1700000100000, "expectId": "snap-1" },
    { "op": "getStats", "expectId": "stats-1" },
    { "op": "getPreFilterSkipped", "expectId": "pf-1" },
    { "op": "getFactorKeys", "expectId": "keys-1" }
  ],
  "expect": {
    "snap-1": { "factors": { "…38+ 键…": "…" } },
    "stats-1": { "ticksProcessed": 0, "pricesAccepted": 0, "…": "…", "trackedTokens": 0 },
    "events": [ { "name": "factorsUpdated", "tokenAddress": "0xt", "tick": { "": "" }, "factorKeysCount": 0 } ]
  }
}
```

- 所有期望值必须由 **JS oracle 在基线 093732b3 录制**（不得手算，除专门最小反例外也需 JS 复核）。
- 缺失键 vs `null`：T4a 38 键在完整 `_buildFactorMap` 输出中**全部存在**（无渐进缺席）；若 Rust 序列化省略字段会被 `compare.cjs` 判 `missing-in-rust`。`events` 仅比较字段子集（`tokenAddress`/`factors` 键值/`tick` 全字段）；`tokenState` 不作序列化比较（见 §11 Q9）。

### 9.2 必含 fixture 清单

| fixture id | 场景 | 关键断言 / 覆盖键 |
|---|---|---|
| `fa-t4a-default-001` | 仅 `registerToken`（无 tick）后 build | 38 键空态默认：`platform=null, age=1(min), tokenAgeSec=60, sinceFirstTradeSec=null, currentPrice=0, currentPriceBnb=0, firstPrice=0, firstPriceBnb=0, highestPrice=0, highestPriceTimestamp=null, drawdownFromHighest=0, earlyReturn=0, riseSpeed=0, collectionPrice=0, launchPrice=0, marketCap=0, fdv=0, txVolumeU24h=0, tvl=0, tradeCount=0, buyCount=0, sellCount=0, uniqueTraderCount=0, buyVolumeBnb=0, buyWallets=0, lifetimeBuyVolumeBnb=0, lifetimeTradeVolumeBnb=0, freshWalletHoldPct=null, holders=0, holdersExDust=0, holdersExSybil=0, graduationProgress=null, tweetAuthorType=0, dataCollectionRound=1, buyCountRatioPct=null, washWalletCount=0, sinceLaunchTrades=0, tradesPerSecSinceLaunch=0`（以 `createdAtMs=T0, now=T0+60000` 为例；**停用投影默认值集中锁在这里**） |
| `fa-t4a-basic-001` | 注册→多 tick 买卖混排（价格/ USD/资金/outlier/chainLate）→各检查点 build | 38 键正常路径；`marketCap/fdv`、`firstPrice*/collectionPrice/launchPrice`、`highest*`、`drawdown`、`earlyReturn/riseSpeed`、`txVolumeU24h/tvl`；`priceAccepted/priceOutlier` 返回与 stats |
| `fa-t4a-defer-001` | `processTick(deferWallet:true)` + 乱序 `applyWalletTick`（逆序/奇偶交错） | 两段双 emit 形状；价格版 `holders=0`、`buyWallets=0`、`sinceLaunchTrades=0`、`tradesPerSecSinceLaunch=0`、`washWalletCount=0` 滞后；wallet 版补齐；乱序与直推终态逐键相同（`Object.is` 级） |
| `fa-t4a-chainlate-001` | 迟到旧块/同 (block,li)/缺 block 或缺 li；outlier 边界 1000× 恰等/超 | `currentPriceBnb`/`firstPriceBnb`/`highestPriceBnb` 不进迟到与 outlier；流量/计数/lifetime 照计；`chainLateTicks` 动态键；`lastImpliedBnbUsd` 被 outlier 行刷新（按 JS） |
| `fa-t4a-identity-001` | createdAtMs 缺省（注入钟）/迟到 register 更早覆盖/重复 register（tokensRegistered++）/totalSupply/creator/createTxHash/platform 覆盖/quoteToken 小写/tick platform 回填/launchPriceBnb write-once/graduationThreshold set-once | `platform`、`age`、`tokenAgeSec`、`buyWallets` 等 |
| `fa-t4a-holders-001` | 跨 0、tokenAmount=0、卖剩渣、首可靠价冻结重扫、`holderDustBnb` 覆盖（0/0.015/NaN）、无可靠价退化、defer 乱序、fresh 注入三态（未注入/空 map/winrate 0/0.5/大小写） | `holders/holdersExDust/freshWalletHoldPct` |
| `fa-t4a-sybil-001` | sybil roster null / 空 / 非空（正负净、大小写键） | `holdersExSybil` 三态 |
| `fa-t4a-wash-001` | 单边/双边、`bnbAmount=0.019999`/`0.02`、direct vs defer、walletAddr null | `washWalletCount` 边界与两阶段 |
| `fa-t4a-accum-001` | 买卖混排 `lifetime*`；prune 后复流（register 重挂块链/`_lifetimeVolumes` 留存）；双 FA 实例隔离；`tradeCount` vs `_totalTrades` 两阶段；`buyCountRatioPct`；`tradesPerSecSinceLaunch`（龄 0/负龄） | 键 20–22,24–27,35,37–38 |
| `fa-t4a-grad-001` | fourmeme 72 路径（有无可靠价/无 supply）；flap 0.98/1.0204 累积；quote 盘 `noteGraduation` 学习阈值 write-once（null/多 quote）；gang 阈值 `??15`；platform 从 tick 回填；`noteGraduation` 非 flap 不学 | `graduationProgress`、`platform` |
| `fa-t4a-p0-001` | flap 35 笔可靠 tick 拟合并逐位比对；`_fitFlapP0` 缓存命中/未命中同值；`ignoreLaunchPriceBnb=true`；`_perTokenLaunch`（真实 P₀ 优先/0 回落常量/未知平台 null） | `launchPriceBnb` 状态（非 38 键但影响后续 `currentVsLaunchPct`）；`fitFlapP0Bnb` 位级 |
| `fa-t4a-prefilter-001` | ranges 单/多区间并集、缺省下界 -∞、边界恰等、持仓豁免、`null`/`[]` 清除、`NaN` 界、`shouldSkipTickBuild` 与 build 同结果同计数 | T4a 38 键不出窗/出窗；`preFilterSkipped`；build 返回 null |
| `fa-t4a-prune-001` | 超龄/边界恰等不删、heldTokens 保护、容量淘汰最久未动（保护集顺延、并列保持 Map 插入序）、`nowMs` 虚拟时钟、prune 后 processTick 自建 state、复流 register 重挂 chain/count | `pruneStaleTokens` 返回值、`getStats.prunedTokens/trackedTokens`、`lifetime*` 跨 prune |
| `fa-t4a-keys-001` | 空 FA `getFactorKeys()` | 集合含 38+23；与 JS oracle 集合逐键相等（T4a 阶段为子集对拍：JS 全 490 ⊇ Rust 已实现；最终 T4i 锁 sha） |
| `fa-t4a-random-001..N` | 确定性 PRNG 200–500 tick 流（种子写 fixture）：随机 direct/defer+钱包乱序、chainLate/重复 (block,li)、outlier 边界、0/负/缺字段、随机 dust、随机 `factorParams`（minPriceUpdateBnb/holderDustBnb/graduation*） | 每检查点 38 键全量对比；`Object.is`/容差规则见 §9.3 |

### 9.3 比较与完整性规则

- 运行 `node scripts/rust-parity/compare.cjs --js out-js.json --rust out-rust.json`（默认 abs/rel 1e-9）：非浮点逐位；浮点容差 ≤1e-9；缺失 ≠ null。
- **额外精确断言**：对 `tradesPerSecSinceLaunch`、`freshWalletHoldPct`、`buyCountRatioPct` 以及所有整数字段做精确十进制/安全整数相等断言（compare 已对安全整数精确）；对 `earlyReturn`/`drawdownFromHighest`/`marketCap` 等可构造精确二进制值的最小反例做 bit 级 `Object.is` 断言。
- 完整性（每 fixture 或跑批）：输出 38 键无缺失/无多余（针对 38 键集合）；`getStats` 动态键形状按 JS（`chainLateTicks`/`walletDeferredApplied` 是否出现）。
- 大历史流：从 182 的 `w1~w4` 选 1–2 个 token 的全量 tick（含真实 defer 乱序不可复现则用「链上序 tick + 随机 wallet 段回推序」构造）录成 `fa-large-t4a-*.tick.json`；记录 182 路径+sha256 到 `docs/rust-migration/fixture-index.json`（不进 git）。
- 禁用投影默认值：`fa-t4a-default-001` + 未注入 fresh/sybil 的场景；不得因为「服务停用/名单未加载」删键或改成 0。

### 9.4 JS oracle 录制注意

- 固定 `Date.now`：`registerToken` 缺 `createdAtMs`、`buildFactorMap` 缺 `now`、`getFactorKeys` 探针、`pruneStaleTokens` 缺 `nowMs` 均默认 `Date.now`；录制 fixture 时用 `clock.nowMs` 或 monkey-patch 固定值；Rust 侧全部显式传 `now_ms`（见 Q3）。
- 录制每个事件与返回值的完整 JSON；对 `undefined` 字段用录制脚本显式省略；`-0`/NaN 按 `$jsNumber` 约定（T1 已定）编码，compare 前由同一 loader 解码对比。
- `_test_fourmeme_fa_factors.cjs` 有历史基线 diff（依赖 `git show 7cbbdee` 的临时文件，Q10）；T4a 的 38 键期望以新录制 fixture + 现有单测断言为准，不依赖历史 commit 文件。

---

## 10. Rust crate 文件结构建议（`richer-fa`）

```
rust/crates/richer-fa/
  Cargo.toml                 # 仅依赖 richer-core + serde/serde_json
  src/
    lib.rs                   # 公开导出：FactorAggregator, FaConfig, FaTick, FactorMap, events, errors, constants
    config.rs                # FactorParams(56 defaults) + FaConfig + 合并规则
    state.rs                 # TokenState（§3.3 全字段）+ PositionState 占位 + InstanceState
    shared.rs                # SharedFaState / RosterSnapshots / FreshProfiles / Overrides（§3.2）
    types.rs                 # FactorMap（固定结构/保序 map）、ProcessOptions、ProcessResult、FactorsUpdatedEvent
    lifecycle.rs             # new/register_token/get_* / note_graduation / prune_stale_tokens / set_launch_price_bnb / _per_token_launch / get_stats / create_empty_state
    flap_p0.rs               # _fit_flap_p0 + FlapP0Cache trait（默认无缓存；文件实现可选）
    price_chain.rs           # _accept_price（含比较网络）、chainLate 判定、reliable 判定
    process_tick.rs          # processTick 骨架（§5 全序，T4a 写点 + 后续 hooks）
    wallet.rs                # apply_wallet_tick + _apply_wallet_aggregation T4a 子集（§6）+ hooks
    factor_map/
      mod.rs                 # build_factor_map / build_trigger_factor_map / get_factor_keys / preFilter 入口
      basic_t4a.rs           # 38 键计算（§7.2）
      subset.rs              # （T4i 占位）
    prefilter.rs             # set_pre_filter / should_skip_tick_build / shared age predicate
    hooks.rs                 # 后续切片写点 trait/钩子（默认 no-op）
    jsnum.rs                 # 若 core 尚未 re-export，仅薄 re-export（禁止另写一套）
    tests/                   # #[cfg(test)] 或 tests/；fixture 驱动测试
```

设计要点：

- **事件**：`process_tick` / `apply_wallet_tick` 接受 `&mut dyn FactorsUpdatedSink` 或返回 `Vec<FactorsUpdatedEvent>`（默认 sink 可收集到测试 Vec）；事件名/字段与 JS 一致。不要克隆整份 `TokenState`；若上层需 `tokenState`，用回调借用或只暴露只读视图（见 Q9）。
- **状态借用**：`SharedFaState` 建议以 `&mut` 或 `Arc<Mutex<…>>` 由 `FactorAggregator` 持有；单测/fixture 用 `&mut SharedFaState` 最直观，且可测双实例共享/隔离两种语义。
- **FactorMap 表示**：完整路径 490 键；T4a 可先以 `IndexMap<String, FactorValue>` 或结构体+序列化适配；但 T4a 即应按 plan 要求避免热路径动态分配（T4i 会加性能/结构锁）。建议早期定义为结构体 `FactorMap { … }` 并实现 `to_json_map`（键序无关）；T4i 子集路径复用同一结构/判定谓词。
- **错误**：`FaError::WalletTickWithoutState { token }` 文案逐字匹配 JS（或采用带结构化字段+文案；fixture 可只断言错误类别，见 Q11）；非法写接口（T4f 的 mark*）为 no-op。
- **时钟**：所有对外 API 显式 `now_ms: i64`（`register_token` 需 `created_at_ms: Option<i64>` + `now_ms`）；`_create_empty_state` 明确接收 `fallback_now_ms`；**禁止 `SystemTime::now()`** 于库内。
- **JS 数值**：全部 `f64`；`jsnum` 提供 `js_to_fixed_to_f64`、`js_round`、`js_parse_float`、`js_number_to_string`；整数计数用 `i64`/`u64` 但转输出时与 JS 数值语义一致（compare 对安全整数精确）。
- **集合**：`indexmap`（或自实现保序 Map/Set）用于 `_walletNetTokens`、`_washDirs`、`_buyerAddresses`、`_sellerAddresses`、`uniqueTraders`、`_states`、`_lifetimeVolumes`、`_gradFundsThresholds`、名单 Set 等。

---

## 11. 验收清单（T4a）

1. `cargo test -p richer-fa` 全绿、零警告；**零 DB、零网络**（测试中无任何网络/DB 访问）；可选文件缓存的测试用临时目录或无缓存路径。
2. 38 键全部在 `build_factor_map` 完整路径输出（空态与正常态均无缺失）；`get_factor_keys()` 含 38+23 渐进键（并集与 JS oracle 集合一致）；键清单 sha 复核 `241ae4193ef1fb1c104a6c97b99f105d0b265a8f433208b9add3af69ade605ba`（38 键）。
3. JS↔Rust 对拍：§9.2 全部 fixture `compare.cjs` PASS（非浮点逐位、浮点 ≤1e-9、rounded 键精确、缺失≠null）；随机流 fixture 覆盖 direct/defer/乱序/chainLate/outlier/零字段。
4. 现有 JS 单测行为断言重放（对应 Rust 单测/fixture）：
   - `_test_token_age_sec.cjs` A/B/C/E/I（F/G/H 为页面/FactorBuilder 相关在其它 crate）
   - `_test_holders_ex_dust.cjs` A–J（J 段源码锁改为 Rust 结构断言/删除 JS 源码检查）
   - `_test_lifetime_volume_keys.cjs` A–E（D 段源码锁改为结构/行为断言）
   - `_test_fa_wallet_denomination.cjs` A–D 与 defer 相关行为（E/F 为 collector/engine/页面源码锁）
   - `_test_fa_prefilter.cjs` B/C；`_test_fa_deferred_wallet_feeding.cjs` [1]–[7]（[8] 为 collector 源码锁）
   - `_test_graduation_sell_and_anchor.cjs` A/B（C/E 引擎毕业卖归 M5）；`_test_gang_graduation_progress.cjs` A–E
   - `_test_backtest_fa_prune.cjs` A–D、F1（E/H 引擎源码锁归 M2）
   - `_test_launch_price_p0.cjs` C + 与 core launch_price fixture 联动
   - `_test_fourmeme_fa_factors.cjs` 中属于 38 键的断言/键集白名单
5. 特殊边界单测：`toFixed` 边界（`1.005`/`2.675`/Infinity/NaN/-0/1e21）、`Math.round` 负半、`Math.max(0,-0)`、`age` 负值、`tradesPerSecSinceLaunch` 龄 0/负龄、`holdersExDust` 固化重扫、`freshWalletHoldPct` 大小写 quirk、`washWalletCount` 0.02 边界、`_acceptPrice` 1000× 恰等、`prune` 容量并列稳定、`registerToken` 重复计数与覆盖语义、`applyWalletTick` 缺 state 错误文案/无效 tick 返回 null。
6. 两阶段契约：`processTick(deferWallet=true)` 后价格版 38 键与 wallet 版 38 键分别与 JS 对拍；`emitFactors:false` 不构建/不 emit；preFilter 出窗返回 null 且不 emit、计数一致；`shouldSkipTickBuild` 与 build 同点计数。
7. 停用投影默认值 fixture（`fa-t4a-default-001` 等）通过；未注入名单/fresh 时对应键为 null/0/fail-closed 方向，不删键。
8. 性能/热路径：完整构建无对象展开式动态复制；T4i 前记录每 tick 构建基准（为 T4i 性能锁留基线）；`cargo test` 无 `unwrap` 于生产路径、无 `SystemTime::now`。
9. 文档：实现中发现的任何 JS 古怪行为/新增 OPEN-QUESTION 回填本 spec §12 与 `divergence.json`（如需 divergence 裁定）。

---

## 12. OPEN-QUESTIONS（交 Lead / 用户裁定；不自行改语义）

| # | 问题 | 现状 JS 事实 | 建议 |
|---|---|---|---|
| Q1 | 模块级名单/override/fresh 生命周期 | 进程级全局、跨 FA 实例共享、无统一 reset；单测靠 `set*ForTest(null/[])`/`setMarketFeedEnabled(false)` | Rust 提供显式 `SharedFaState`（可共享可独立，带 `reset_for_test`）；fixture 每例新建或显式 reset；生产由引擎持有并共享（复现 JS） |
| Q2 | `getFactorKeys()` 探针副作用/Date.now | 新建探针 state 调 `_buildFactorMap(probe, Date.now())` 再并入 23 键；探针不入 `_states`，无全局副作用（除读模块级名单/market） | 允许实现为纯键表函数（返回集合与 JS 逐键一致）；用 JS 探针输出集合录制 fixture 锁死；若要求逐字复刻探针流程，则 `now` 必传 |
| Q3 | 时钟与缺省 `Date.now` | `registerToken` 缺 createdAtMs / `_createEmptyState` / `buildFactorMap` 默认 now / `pruneStaleTokens` 缺 nowMs / `getFactorKeys` 用 Date.now | Rust 全部显式 `now_ms`（`Option` 缺省由调用方/Clock 提供）；库内禁 `SystemTime::now`；fixture 固定钟录制 |
| Q4 | `factorParams` 非法/未知值 | `Object.assign` 浅合并、无校验；`null` 可覆盖数值；未知键保留；`graduationAnchorBnb=0` 可除零；`holderDustBnb=NaN` 当 `>0` 假 | 保持不校验并复刻 JS 比较/除零语义（`f64` 支持 NaN/Inf），或 Lead 裁定拒绝非法配置（属行为变更需登记）；默认严格复刻 |
| Q5 | `info.platform` 覆盖语义 | 代码 `if (info.platform) state.platform = info.platform`（每次 register 真值都覆盖），与注释「write-once」不符 | 以代码为准（覆盖）并登记；不改为 write-once |
| Q6 | 名单加载器与数据边界 | FA 内含文件 JSON loader（10 名单）与 DB loader（smart_bot/sniper）；Rust FA 零 DB/网络 | M1 只落注入面 + null/empty 默认；T4d 落文件 loader（可注入/`std::fs`）与各名单 null/schema 语义；DB loader 上移 config/engine 注入；需确认 `smartmoney-accum.json` 路径口径（loader 读 `config/rosters/smartmoney-accum.json` 非注释里的 `data/kol-study/…`） |
| Q7 | `platform='gang'` 分支 | Gate 0 gang 平台不迁；但 FA 的 gang 分支（资金口径系数 1.0、graduationThreshold `??15`、`_perTokenLaunch` 走常量 null 回落）仍在代码中且会参与状态 | 建议保留数据驱动分支（成本低、旧数据/对拍兼容）；不激活 gang 平台；Lead 确认 |
| Q8 | `buildTriggerFactorMap(neededKeys!=null)` 的 T4a 边界 | 完整契约（返回键集、占位 null/0、subset 快速路径）在 T4i | T4a 只验收 `neededKeys=null` 与门面存在；`Some` 路径由 T4i 填充，T4a 可显式返回 `Unsupported`（不得被生产调用） |
| Q9 | 事件 `tokenState` 活引用 | `factorsUpdated` 载荷带内部 `tokenState`；`OnlineProfileBuilder`（Gate 0 不迁）消费其 `_clsTicks/_relHighestAt` 等 | Rust 事件建议不序列化整 state；提供回调借用 `&TokenState` 或只给序列化字段 `tokenAddress/factors/tick`；fixtures 只比较这些字段。确认 M5 引擎是否需要 `tokenState` 能力（若 OPB 不迁则不需要） |
| Q10 | tick 字段的 JS 非规范类型强转 | `Number(tick.block_number)`/`Number(tick.log_index)` 接受数字字符串；`log_index` 事件原样透传；`trade_type` 非 `'buy'` 一律 sell；`timestamp=0` 被拒 | Rust `FaTick` 用 typed 字段（`Option<i64>`/`f64`）；fixture 只喂规范数值类型；如测试要覆盖字符串强转需在 loader 适配层显式记录 divergence（不建议在核心加弱类型） |
| Q11 | 错误对比契约 | `applyWalletTick` 无 state throw 文案逐字；其它错误（如 T4e 捆绑块表缺失）在各自切片 | 沿用 T1 约定：可预期错误（如无 state）比较 `name`/`message` 逐字（Rust `FaError` 携带同文案）；或 Lead 统一为「类别+逐字文案」；需确认 fixture 的 `$jsThrow` 表达 |
| Q12 | JS `_createEmptyState` 惰性字段 `_allHoldTokens/_freshHoldTokens` | 初始 literal 未列，首次 wallet 写入时 `undefined→0`；`freshWalletHoldPct` 计算用 `||0` | Rust state 直接定义为 `f64` 初 `0.0`（等价：`undefined || 0` = 0，增量结果相同）；确认无其它读取区分 undefined/0（已核对仅此两处读，均 `||0`） |
| Q13 | 非有限输出编码 | T4a 正常配置输出有限；若 `graduationAnchorBnb=0` 等异常配置可产生 Infinity/NaN；compare.cjs 对 NaN 判不等、serde_json 不能存 NaN | 建议 fixture 只覆盖有限输出；异常配置另立 divergence/fixture 约定 `$jsNumber` 编码；或 config 层拒绝除零参数（需 Lead 裁定，属行为变更则登记） |
| Q14 | `_loadFlapP0Cache` 文件格式/写入 | 追加行 `${sha1} ${p0}\n`；读行 len≥43 且 `line[40]===' '`，`Number(line.slice(41))` 有限>0；mkdir/read ENOENT 静默；写失败只 warn | M1 定义 `FlapP0Cache` trait（无缓存/内存）；文件实现放 T4a 可选或 M2；缓存键/种子依赖 `js_number_to_string`（§7.3），必须与 `fitFlapP0Bnb` 同一 JS 字符串实现 |
| Q15 | `_acceptPrice` 比较网络 vs sort | JS 固定比较网络（对有限数与 `sorted[floor(n/2)]` 等价；对 NaN 的顺序依赖比较网络） | 逐字移植比较网络（不依赖 Rust `sort_by` 对 NaN 的未定义排序）；并在 `jsnum`/单测锁定 |
| Q16 | `registerToken` 复流重挂 chain 的边界 | `_tradedBlockChainsByToken` 仅在 `registerToken` 重挂；prune 后若只走 `processTick` 自建 state 不重挂，之后 registerToken 会把新 state 链替换为旧保存数组（丢新链） | 按 JS 逐字复刻（不顺手修）；T4a fixture 记录该边界；后续若用户裁定修复另立案 |

---

## 13. 关联文件（绝对路径）

- 计划：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`
- 依赖裁定：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md`
- QA 报告：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-T1-T3.md`
- 目标 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`
- 依赖 JS（M1 共享）：`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/launch-price.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/pre-check/aggregator-routers.js`
- 测试锚（T4a）：`/Users/nobody1/Desktop/Codes/richer-js/test/_test_token_age_sec.cjs`、`_test_holders_ex_dust.cjs`、`_test_lifetime_volume_keys.cjs`、`_test_fa_wallet_denomination.cjs`、`_test_fa_prefilter.cjs`、`_test_live_prefilter_parity.cjs`、`_test_fa_deferred_wallet_feeding.cjs`、`_test_graduation_sell_and_anchor.cjs`、`_test_gang_graduation_progress.cjs`、`_test_backtest_fa_prune.cjs`、`_test_launch_price_p0.cjs`、`_test_fourmeme_fa_factors.cjs`
