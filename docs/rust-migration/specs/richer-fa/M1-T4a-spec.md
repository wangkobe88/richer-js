# M1-T4a 实现规格：richer-fa 核心骨架 + 基础因子（38 键）

- 任务：M1-T4a（rm-js-archaeologist 产出；rm-rust-dev 实现；rm-qa 对拍验收）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对 `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js` 为空
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 crate：`richer-fa`（**只依赖 `richer-core`**；依赖归属见 `docs/rust-migration/design/crate-dependency-adjudication.md`）
- 上游计划：`docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md` §1/§2/§3/§4.F0/§5.2/§6/§7/§8/§11
- 修订轮次：**r2（2026-12-24）** — 依据 `docs/rust-migration/gates/qa-m1-spec-review-T4b.md` B2（跨切片写点归属）同步修订：`_relPriceTrend` push/prune、动量纯函数、块收盘/涨跌链归 T4b，T4a 保留 `_tradedBlockPrices` 链、`_pruneRecentTicks/_pruneActivityEvents` 本体与其余既有写点；38 键清单 sha256 不变。
- 本片键数：**38**；键清单 sha256 = `241ae4193ef1fb1c104a6c97b99f105d0b265a8f433208b9add3af69ade605ba`（算法=`sha256(sorted(keys).join("\n"))`，已本地复核）
- 原则：**严格逐位复刻 JS 语义，不改任何策略含义**；歧义/JS 古怪行为已按 §12 裁定（严格逐位复刻 JS）处理；若出现会改变业务语义的歧义再升级用户。

---

## 1. 范围与切片边界

### 1.1 T4a 负责的 38 键（必须输出且逐键对拍）

`platform, age, tokenAgeSec, sinceFirstTradeSec, currentPrice, currentPriceBnb, firstPrice, firstPriceBnb, highestPrice, highestPriceTimestamp, drawdownFromHighest, earlyReturn, riseSpeed, collectionPrice, launchPrice, marketCap, fdv, txVolumeU24h, tvl, tradeCount, buyCount, sellCount, uniqueTraderCount, buyVolumeBnb, buyWallets, lifetimeBuyVolumeBnb, lifetimeTradeVolumeBnb, freshWalletHoldPct, holders, holdersExDust, holdersExSybil, graduationProgress, tweetAuthorType, dataCollectionRound, buyCountRatioPct, washWalletCount, sinceLaunchTrades, tradesPerSecSinceLaunch`

### 1.2 本片实现的方法/结构（JS 行号）

| 类别 | 方法/结构 | JS 行号 |
|---|---|---|
| 构造/配置 | `constructor(config, logger)`、`FACTOR_PARAM_DEFAULTS`（56 项） | 793–940, 1494–1582 |
| 生命周期 | `registerToken`、`_graduationFundsThreshold`、`_graduationFundsProgress`、`getTrackedTokens`、`getTokenState`、`_perTokenLaunch`、`_fitFlapP0`、`_loadFlapP0Cache`、`setLaunchPriceBnb`、`getStats`、`noteGraduation`、`pruneStaleTokens`、`_createEmptyState`（**精确语义见 §3.5**） | 1591–1779, 5172–5734 |
| 价格段骨架 | `processTick`（见 §5：校验/计数/首 tick/首块/链序水位/outlier/reliable/价格追踪/`_relFirstPriceBnb`/`_firstBuyPriceBnb`/`_firstTradeAtMs`/`_minRelPriceBnb`/`_tradedBlockPrices` 链/首块脉冲/首块 token+BNB 累计/flap P0 拟合/emit 事件形状） | 2444–3282 |
| 钱包段 | `applyWalletTick`、`_applyWalletAggregation` 的 T4a 子集（`_totalTrades`、`_walletNetTokens`、holders/dust、fresh、K 组、`_washDirs`、`_circTokens` 标量） | 3676–4446 |
| 切片纯 helper | `_pruneRecentTicks`、`_pruneActivityEvents`、`_pruneBundleEvents`（按 plan §6 T4a 范围纳入；公式见 §5.2） | 6237–6278, 6305–6333 |
| 因子构建 | `buildFactorMap`、`buildTriggerFactorMap` 门面（仅 `neededKeys=null` 全量路径）、`_buildFactorMap` 公共前置 + 38 键输出 | 4447–4493, 9748–12107 |
| 键探针 | `getFactorKeys` | 2413–2429 |
| 预筛 | `setPreFilter`、`getPreFilterSkipped`、`shouldSkipTickBuild`、`_buildFactorMap` 内 preFilter 判定 | 4538–4581, 9778–9789 |
| 注入开关 | `setSubstantialTickBnb`、`setBurstCrewRingEnabled`、`setFreshWalletProfiles`、`setMarketFeedEnabled`（static）、`setSybilClustersForTest`（及其它 10 名单注入面存储） | 4494, 4503, 5198, 1780, 2396 |
| 依赖接入 | `richer-core::launch_price`（`resolveLaunchPriceBnb`/`floorLaunchPriceBnb`/`fitFlapP0Bnb`）、`richer-core::routers` 常量 | — |

### 1.3 本片**不实现**（后续切片，但 state 结构必须预留字段并按 JS 初始化）

| 后续切片 | 属于该片的 processTick / wallet 写点（T4a 在骨架中以“钩子槽”保留顺序，可暂为 no-op） |
|---|---|
| T4b 活跃度/流量/静默/burst/块窗/动量 | `_blockGapRing`、quiet/burst 状态机、gap 统计、substantial 水位（`_recentCumBnb/_recentCumStartTs` 写点）、`_recentTicks` 写点、router 买入累计、`_activityEvents`/`_blkFlow`/`_actBlockTs`/`_walletFirstSeenTs`、**`_relPriceTrend` push/prune 与 `_max5sRisePct`/`_max10sDropPct`、动量纯函数（`_chgOfWindow`/`_reboundFromWindowLow`/`_priceMaSlopeOf`/`_max5sRiseOfLast`/`_max10sDropOf`）、块收盘/涨跌链（`_curBlock*`/`_prevBlockClose`/`_maxBlock*`/`_blockRiseRing`/`_blockCloseRing`，L3029–3087）**、`_pruneRecentTicks`/`_pruneActivityEvents` **调用点是 T4b，但函数本体与公式由 T4a 提供（见 §1.4/§5.2）**；**T4b 写点精确交错序见 T4b spec §1.3** |
| T4c 趋势/价格锚/腿/holderTrend | `_pushPriceSeriesPoint`、**趋势回调族 `_trendRunMaxPrice` 回调累计**、RSI 秒/5m 桶、`holderTrend` 桶推进/事件重放、`_detectSwingsOnArr`、`TrendDetector`/`HolderTrendDetector` 使用、**可靠价峰值链 `_relHighestPriceBnb/_relHighestAt` 写点 + `_postPeakReset` 信号**（`_postPeak*` 清零在 T4c 峰值更新点；累计器写点 T4g）；**`_relPriceTrend`/`_relPriceTrendLastPruned` 与动量纯函数只读复用 T4b（不实现/不重写）** |
| T4d 集中度/钱包名单族 | 名单单写点、`_buyerVolume` 之后的 `bigBuyers*` 入队、`_walletRoutedBuyBnb`、`_devSelfBuyTokens`/`_devWallets`、smart/famous flow、`_walletDump`、`_evenBuyBuckets`、`_rtWallet*`、`_slowDevBuyRing`、`_machineFlowRing`、`_inflowEntities`、`_firstBigBuyer` 等 |
| T4e 捆绑/launch/首块/块表/当前块 | `_bundleTrackBlock`/`_bundleEvalBlock`（**含 wallet 段缺块表 throw 契约**）、`_buyBlockTrack`、`_noteSameBlockEqBnbPair`、`_roundTripNoteTick`、`_updateCurBlock*`（`_blkCur`/`_prevClosedBlkClose`/`_prevBlockStat` 独立状态）、`_blockLiqMap`、`_blockFirstTsAll`/`_blockTickCountAll`、`_launchWindowAdvance`/`_launchBundleFactors`、`_blockBuy*All`、`_rtArrivalSeq` 写点等；**首块累计器（`_firstBuyAt/_firstBlockBuyBnb/_firstBlockBuyTokens/_firstBlockBuyBnbAmount/_firstBlockLastRelPriceBnb`）由 T4a 写，T4e 只读并产出首块因子键**；**T4b 块收盘链（`_curBlock*`/`_prevBlockClose`/`_maxBlock*`/`_blockRiseRing`/`_blockCloseRing`）归 T4b，T4e 不读不写（T4e spec 落盘时须签收）** |
| T4f 持仓/入场/离场/硬出口 | `_positions` 读写、`setBuyState`/`clearBuyState`/`mark*`/`entry premise`、`_nbCumBnb`、`_fbExitAt`、`_noteSlamEvent`、`_slamRing`、`_burstCooldown` API、`_bcArm`/`_bcRing` 写点、`_pendingBuyFire`、`setBurstCrewRingEnabled` 实际写点 |
| T4g 状态机/EPR/市场截面 | `_updateDipState`、`_noteMmShape*`、`_noteOrganicShapeState`、`_isOrganicShapeMatched`、EPR `_eprOnPriceRow`/`_eprOnWalletRow`/pending、`_secVol`/`postPeak*` 累计写点、`_market*` 14 键与 `setMarketFeedEnabled` 实际运行（含 `_getMarketSnapshot` memo 写模块级 `snapMinute/snap`） |
| T4h 注入投影 | 模块级 override 投影（cheat/narrative/issuer/gmgnEntry/factorPreBuy）、`bpHolderConcentration`（`richer-fa::holder_concentration`）、`preCheatResult`/`priceBackToAlmostLaunch` |
| T4i 子集/触发预筛/键集 | `_canUseSubsetFactorMap`、`_buildSubsetFactorMap`、`_SUBSET_FAST_KEY_LIST`/`_TRIGGER_CHEAP_KEY_LIST`、`buildTriggerFactorMap(neededKeys≠null)` 与 `_buildFactorMap(opts.neededKeys)` 的键集/占位契约、热路径性能锁 |

> 切片内 Rust 实现可用显式钩子接口（trait 或私有方法组）分隔上述写点；**顺序必须按 JS processTick / `_applyWalletAggregation` 的执行序预留**（T4a 只填充本片写点），后续切片在对应钩子内补写，不得调换顺序。
> 例外：T4a 的 `buildTriggerFactorMap` 必须提供完整 API 壳：`neededKeys == None` 与 `buildFactorMap` 等价；`neededKeys != None` 的路径在 T4a 可返回错误/交由 T4i 实现，**T4a 验收不覆盖该分支**（见 §12 Q8）。

### 1.4 与 plan §6 T4a 范围的对齐/修正（消除漂移）

1. **纳入 `_pruneRecentTicks` / `_pruneActivityEvents` / `_pruneBundleEvents`**：plan §6 T4a 明确列出三函数，本 spec 已改归 T4a（§1.2/§5.2）；它们的环形缓冲写点仍归 T4b/T4e，T4a 提供纯裁剪 helper 与单测/结构对拍。
2. **`_circTokens` 写点归 T4a**：JS `_applyWalletAggregation` L4141 的 `state._circTokens += isBuy ? tokenAmount : -tokenAmount;` 是单行标量、不依赖其它 T4e 写点，移入 T4a 钱包段（§6 步 18，原 JS 位置槽位）以对齐 plan 的 `_test_circ_denominator_cap` 锚点与流通口径原料。
3. **`_test_circ_denominator_cap.cjs` 跨切片**：该测试主体验证 `_circDen = max(_circTokens, Σ正净持仓)` 及 top1/top2/bundle/even `÷circ` 键（T4d/T4e）；T4a 重放其中 `_circTokens` 累加/分母 helper 定义部分，其余行为断言归 T4d/T4e 验收并保留总清单；不再宣称 T4a 全量重放该测试。
4. **首块/峰值/块链写点统一（QA T4b B2 裁定，§5 步 34 已按 JS 交错序重写）**：
   - T4a 写：`_firstBuyAt`、`_firstBlockBuyBnb`、`_firstBlockBuyTokens`、`_firstBlockBuyBnbAmount`、`_firstBlockLastRelPriceBnb`（§5 步 20/21/34）、`_tradedBlockPrices`/`_tradedBlockCount` 链（§5 步 34.2，含实例级 Map 同步与 60→40 裁剪）、`_pruneRecentTicks`/`_pruneActivityEvents` 函数本体（§5.2；调用点 T4b）。
   - T4b 写：`_relPriceTrend` push/prune、`_max5sRisePct`/`_max10sDropPct`、动量纯函数、块收盘/涨跌链 `_curBlock/_curBlockClose/_curBlockHigh/_prevBlockClose/_maxBlockDropPct/_maxBlockRisePct/_blockRiseRing/_blockCloseRing`（§5 步 34.1a/34.2b–d/34.8，JS L2861–2889/L3029–3087）、`_recentCumBnb`/`_recentCumStartTs`（substantial 水位）、quiet/burst/gap/活动环等其余 T4b 键（T4b spec §1.3）。
   - T4c 写：`_relHighestPriceBnb`/`_relHighestAt`（可靠价峰值链）+ `_postPeak*` 清零（`_postPeakReset`）+ 回调族 `_trendRunMaxPrice/_trendPullbackN/_trendMaxPullbackPct`（§5 步 34.2e）；T4g 写 `_postPeakBuy*` 累计与 postPeak 因子读点。
   - T4e 写：`_rtArrivalSeq`、`_updateCurBlock*` 的独立 `_blkCur`/`_prevClosedBlkClose`/`_prevBlockStat`；T4f 写 `_bcRing`/`_bcArm`。**T4e 不读不写 T4b 的 `_curBlock*`/`_prevBlockClose`/`_blockCloseRing`**。
5. **`_applyWalletAggregation` 的 bundle 块表 throw**：JS 钱包段（步 6）在 `isBuy && blockNumber!==null` 且 `_bundleBlocks` 无该块时 throw（两阶段契约防线）。T4a 在该槽位留 hook（不实现 throw；T4e 接管时补并加 fixture）；T4a 的合法 fixture 不应触发该路径。
6. **构造器不调用 `setPreFilter`/`setBurstCrewRingEnabled`**：JS 构造器直接赋 `_preFilter=null`/`_preFilterSkipped=0`/`_bcRingEnabled=false`（§4.3 已修正），两方法仅外部 API。

---

## 2. 输入/输出契约

### 2.1 输入 Tick（字段全清单）

JS 读取的 tick 字段（T4a 用到的加 ★）：

| 字段 | JS 读取与强制规则 | Rust 类型建议 |
|---|---|---|
| `token_address` ★ | `if (!tokenAddress \|\| !tick.timestamp) return null`（空串/undefined/null 拒） | `String`（空串视为无效） |
| `timestamp` ★ | 同上：**0 是 falsy → 直接 return null**；NaN 也 falsy；非空字符串/非零数 JS 会放行并隐式数值转换 | `Option<i64>`；`Some(0)` 必须按 JS 返回 `None`；fixture 只喂整数（强转边界见 §12 Q10） |
| `trade_type` ★ | `const isBuy = tick.trade_type === 'buy'`；**非 `'buy'` 一律按 sell 计**（含缺失/未知值） | `String` |
| `trader_address` ★ | `tick.trader_address \|\| null`；`if (tick.trader_address)` 写入 uniqueTraders；原样保留大小写 | `Option<String>` |
| `sender_address` ★ | 钱包口径 `walletAddr = tick.sender_address \|\| tick.trader_address \|\| null`（空串 falsy 回退 trader）；原样大小写 | `Option<String>` |
| `price_bnb` ★ | `tick.price_bnb \|\| 0`（NaN/undefined → 0；负数 truthy 保留但后续 `>0` 门拦截） | `f64` |
| `price_usd` ★ | `tick.price_usd > 0` 才更新 implied；事件里 `tick.price_usd \|\| null` | `Option<f64>` |
| `bnb_amount` ★ | `tick.bnb_amount \|\| 0` | `f64` |
| `token_amount` ★ | `tick.token_amount \|\| 0` | `f64` |
| `offers` ★ | `if (tick.offers > 0) state.lastOffers = tick.offers`（不参与 38 键，但 T4a 骨架步骤 12 必须写 `lastOffers`） | `Option<f64>` |
| `funds_bnb` ★ | `if (tick.funds_bnb > 0) state.lastFundsBnb = tick.funds_bnb` | `Option<f64>` |
| `block_number` ★ | `tick.block_number != null ? Number(tick.block_number) : null`（0 合法；字符串会被 Number 强转，Rust 侧 typed） | `Option<i64>`（Rust 只接受整数；字符串强转见 §12 Q10） |
| `log_index` ★ | 局部 `logIdx = tick.log_index != null ? Number(...) : null`；事件原样 `tick.log_index != null ? tick.log_index : null` | `Option<i64>` |
| `tx_hash` ★ | 事件 `tick.tx_hash \|\| null`；dev 匹配 `=== state.createTxHash`（空串不进事件；T4a emit 载荷读取） | `Option<String>` |
| `platform` ★ | `if (!state.platform && tick.platform) state.platform = tick.platform`（仅 state 为空时回填） | `Option<String>` |
| `quote_token` ★ | `if (tick.quote_token && !state.quoteToken) state.quoteToken = String(tick.quote_token).toLowerCase()` | `Option<String>` |
| `price_outlier` | 仅 T4g EPR 数据面用：`tick.price_outlier === true ? true : ...` | `Option<bool>` |
| `price_accepted` ★ | `applyWalletTick` smartBotEligible 用：`=== true`（T4a 步骤 5 读取） | `Option<bool>` |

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
- 事件 `factorsUpdated` 载荷（字段必须逐项一致，见 §5 步骤 43）：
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
    tokenState: state,          // JS 活引用（Rust 设计见 §12 Q9）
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
  - Rust：`now_ms: i64` 必传（见 §12 Q3），不读系统钟
- `buildTriggerFactorMap(tokenAddress, now = Date.now(), neededKeys = null)`：
  - 无 state → `null`
  - JS 门面判式是 **falsy 判断** `if (!neededKeys) return this._buildFactorMap(state, now);`（L4462）：`neededKeys=null/undefined/false/0/''` → 完整路径；`[]` 为 truthy → 进入子集/neededKeys 分支。Rust typed API 用 `Option<&[String]>`；fixture 仅喂 `null`（缺省/显式 null）或数组，JS falsy 边界（false/0/''）登记 §12 Q10（不在 Rust 接受）。
  - `neededKeys=null`（Rust `None`）→ 同 `_buildFactorMap(state, now)`（T4a 验收范围）
  - `neededKeys` 非 null（Rust `Some([])` 及以上）→ 归 T4i（`_buildSubsetFactorMap` / `_buildFactorMap(opts.neededKeys)`）；T4a 实现门面壳，`Some` 路径可暂返回 `Unsupported`/`NotImplemented` 且不得在生产调用；T4a 不验收该分支（§12 Q8）
- `build_factor_map` 在 Rust 中应接收 `&mut self`（后续切片完整路径有状态推进；T4a 也提前定签名，避免后续改 API）。

### 2.5 `getFactorKeys()` —— JS 实测副作用（必须复刻，不得声称无副作用）

- JS 实现（L2413–2429）：
  ```js
  getFactorKeys() {
    const state = this._createEmptyState('__FACTOR_KEY_PROBE__', Date.now());
    const factors = this._buildFactorMap(state, Date.now());
    const keys = new Set(Object.keys(factors || {}));
    for (const k of [ /* 23 个 trend*/holderTrend* 渐进键，见 §7.4 */ ]) keys.add(k);
    return keys;
  }
  ```
- **实测行为（QA §0.1 + 复测）**：
  1. **空实例（无 preFilter、market feed off）**：返回 **490** 键（JS 全量当前），sha256 `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`；38 键全部包含；`preFilterSkipped` 不增；`_stats` 不增；探针 state 不入 `_states`。
  2. **实例已 `setPreFilter([{minAgeMinutes:5,maxAgeMinutes:10}])` 后调用**：探针 `createdAtMs = Date.now()`，随后 `_buildFactorMap(probe, Date.now())` 的 `age ≈ 0` 落在区间外 → `_buildFactorMap` L9782–9788 **返回 null 且 `this._preFilterSkipped++`（+1）** → `Object.keys(null || {}) = []` → **仅返回 23 个显式渐进键**（实测：23 键、`preFilterSkipped=1`）。若 preFilter 区间包含 age≈0（如 `minAgeMinutes:-1,maxAgeMinutes:10`）则不跳过、返回全量且不计数。
  3. **market feed 开启（`setMarketFeedEnabled(true)` 且 `_marketRegime` 非 null）**：全量构建 `_buildFactorMap` 无条件走 `_needAny(_MARKET_SNAPSHOT_FACTOR_KEYS)`（`_neededKeys=null`）→ 调 `_getMarketSnapshot(now)`，在 L5885–5886 **写入模块级 `_marketRegime.snapMinute = mk; _marketRegime.snap = snap`**（memo）；因此探针在 feed 开启时**不是纯只读**（与普通 build 共享 memo 写副作用）。
  4. 其它：`_noteMmShapeState`/`_noteOrganicShapeState` 只改探针 state（T4g）；`this._buildFactorMap` 若 `preFilter` 不跳，会 `stats`? 不增（只 `emitFactors` 路径增 `factorsEmitted`）。
- **Rust 契约（Lead 默认严格复刻）**：
  - 签名 `get_factor_keys(&mut self, now_ms: i64) -> IndexSet<String>`（或等价 `Set`；`now_ms` 显式传，禁止库内 `SystemTime::now`；JS 两次 `Date.now()` 可用同一 `now_ms`，年龄≈0 判定兼容）。
  - 必须复刻 preFilter 跳过路径：新建探针 state (`tokenAddress="__FACTOR_KEY_PROBE__"`, `createdAtMs=now_ms`) → 调完整构建（会用到实例 `_pre_filter`、`_market_feed_enabled` 等）→ 若返回 null，`_pre_filter_skipped += 1`，键集仅 23 个渐进键；否则键集 = 已实现完整键 ∪ 23；**不得实现成纯静态键表而省略该副作用**（若 Lead 将来裁定纯键表，须登记 divergence；本轮按默认严格复刻）。
  - T4a 切片键数：空实例时 Rust 输出 **恰 61 键**（38 literal + 23 渐进键；其它 9 片未实现）；这是 JS 490 键的**子集**。`fa-t4a-keys-001` 断言 Rust 集合 == 61 键排序数组 ∧ ⊂ JS 全量 490（JS oracle 记录 490 sha）；`fa-t4a-keys-prefilter-001` 断言 preFilter 出窗时 Rust 恰 23 键且 `preFilterSkipped` 从 0→1（与 JS 实测 23 键/1 完全一致）。T4i 才断言 Rust 全集 == 490 与 sha。
  - market feed memo：T4a 的 `setMarketFeedEnabled(true)` 只建立空 `_market_regime`、不实现 `_getMarketSnapshot`（T4g）；T4a fixture 的 keys 用例必须 feed off。T4g 落 `_getMarketSnapshot` 后必须复刻探针在 feed on 时写 memo 的副作用（列入 T4g 验收与 fixture）；T4a spec 此处记录为跨切片约束（§12 Q2 已定）。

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
| `_tradedBlockChainsByToken` | Map<addr, Array<{blockNumber,ts,price}>> | `new Map()` | 跨 prune 保存块链引用（**T4a 写 `_tradedBlockPrices` 链并同步本 Map；register/prune 重挂**；T4c 读） |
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
   - `setFreshWalletProfiles(winrates)`（L5198–5202）：`for (const [a,w] of winrates || []) _freshWalletWinrates.set(String(a).toLowerCase(), Number(w) || 0)`，**随后无条件 `_freshProfilesInjected = true`**。`winrates=null/undefined`：`winrates || []` 仍清空并置 injected=true（**不是**保持未注入）；`Number(w)||0` 对 `NaN/null/''/false/undefined`→0，`Infinity` 保留；键一律 lowercase（来自 `String(a).toLowerCase()`）。
   - `_isFreshWallet(w)`（L5205–5210）：`if (!_freshProfilesInjected || !w) return false; if (!_freshWalletWinrates.has(w)) return true; return _freshWalletWinrates.get(w) === 0;`（**空/null 钱包返回 false**；`w` **原样大小写**查小写键 Map，不归一——大写钱包必不在 Map 中 → 判 fresh，属 JS 现状按严格复刻保留（§12 Q4 不随迁移修正））。
   - 无 reset API；恢复到「未注入」只能在测试进程重置（Rust 提供 `reset_for_test`）。
2. **市场截面**：`_marketFeedEnabled: bool=false`、`_marketRegime: Option<MarketRegime>=None`（T4g；T4a 只需字段/静态开关存在，`setMarketFeedEnabled` 同 JS 静态方法语义：on=true 且 regime 为 null 时建空 regime；on=false 清 null）。
3. **名单槽位（11 组：9 文件 loader + 2 DB loader 的副本字段；初值均 `null`、各带 in-flight promise 槽）**（T4a 只需存储 + `set*ForTest` 注入面；实际读取在 T4d/T4g，但 `holdersExSybil`/`freshWalletHoldPct` 本片读取 sybil/fresh）：
   - `_smartBotWallets` / `_smartBotLoadPromise`（DB loader）
   - `_sniperWallets` / `_sniperLoadPromise`（DB loader）
   - `_copyWallets` / `_copyLoadPromise`（copy-wallet-roster.json）
   - `_gmgnProfiledWallets` / `_gmgnProfiledLoadPromise`（gmgn-profiled-wallets.json）
   - `_famousCopyWallets` / `_famousCopyLoadPromise`（famous-copy-wallets.json）
   - `_notoriousWallets` / `_notoriousLoadPromise`（notorious-wallets.json）
   - `_smartMoneyWallets` / `_smartMoneyLoadPromise`（smartmoney-accum.json）
   - `_famousBehaviorGroups` / `_famousBehaviorLoadPromise`（复用 famous-copy-wallets.json 的 behavior 段）
   - `_machineWallets` / `_machineWalletsLoadPromise`（machine-wallets.json）
   - `_sybilClusterWallets` / `_sybilClusterLoadPromise`（sybil-clusters.json + sybil-clusters-manual.json 合并）
   - `_cheatCrewWallets` / `_cheatCrewLoadPromise`（cheat-crew-wallets.json）
   - 注入语义逐 setter（T4a 至少实现 `setSybilClustersForTest`/`setFreshWalletProfiles`，其余签名先落）：
     | setter | 传数组/Set/Map | 传 `null` | 传 `undefined` | 归一键 |
     |---|---|---|---|---|
     | `setSmartBotWalletsForTest(x)` | `x ?? null`（原样存，不 lowercase/不拷贝） | null | null（`??`） | 无 |
     | `setSniperWalletsForTest(x)` | `x ?? null`（原样存） | null | null | 无 |
     | `setCopyWalletsForTest(x)` | `x ? new Set([...x].map(a=>String(a).toLowerCase())) : null` | null | null（falsy 分支） | 小写 |
     | `setFamousCopyWalletsForTest(x)` | `x===null ? null : new Set([...x].map(lower))` | null | **TypeError**（展开 undefined） | 小写 |
     | `setFamousBehaviorGroupsForTest(x)` | `x===null ? null : new Map([...x].map(([a,g])=>[String(a).toLowerCase(),g]))`；**返回当前值** | null，返回 null | **不修改并返回当前值**（L2068–2077） | 小写键 |
     | `setNotoriousWalletsForTest(x)` | `x===null ? null : new Set([...x].map(lower))` | null | TypeError | 小写 |
     | `setSmartMoneyWalletsForTest(x)` | 同上 | null | TypeError | 小写 |
     | `setMachineWalletsForTest(x)` | 同上 | null | TypeError | 小写 |
     | `setGmgnProfiledWalletsForTest(x)` | 同上 | null | TypeError | 小写 |
     | `setCheatCrewWalletsForTest(x)` | 同上 | null | TypeError | 小写 |
     | `setSybilClustersForTest(x)` | `x===null ? null : new Set([...x].map(lower))` | null | TypeError | 小写 |
     > fixture 只喂 `null`/数组/Map（避免 undefined TypeError；如需锁定 `$jsThrow` 可加用例）；Rust typed API 可要求 `Option<&[String]>`/`Option<&Map>`，JS `undefined` TypeError 登记 §12 Q10/Q11（fixture 不强求）。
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

**B. 时间/跨度/首块/峰后（T4a 写 `firstTickAt`/`firstBlockNumber`/`lastTickAt`/`tickCount`/`_firstBlockBuyTokens`/`_firstBlockBuyBnbAmount`/`_firstBlockLastRelPriceBnb`；`_secVol`/`_postPeakBuy*` 由 T4g 写，初值预留）**
`firstTickAt=null`, `firstBlockNumber=null`, `_firstBlockBuyTokens=0`, `_firstBlockBuyBnbAmount=0`, `_firstBlockLastRelPriceBnb=0`, `_secVol=[]`, `_postPeakBuyBnb=0`, `_postPeakBuyCnt=0`, `_postPeakSmallBuyBnb08=0`, `_postPeakSmallBuyCnt10=0`, `lastTickAt=null`, `_maxTickGapSec=null`, `_maxTickGapAfter20TradesSec=null`, `_lastLongTickGapEndAt=null`, `_lastTickGapSec=null`, `_lastTickGapBlocks=null`, `_entryBundleBuyClusters=0`, `_bundleCountingSince=null`, `_bundleBlocks=null`, `_bundleMaxBuyBlock=null`, `_entryBundlePairMinGapSec=null`, `_bundleClusterTs=null`, `lastSubstantialTickAt=null`, `tickCount=0`

**C. 价格/趋势/状态机（T4a 写 `firstPriceBnb/currentPriceBnb/highestPriceBnb/highestPriceAt/lastPriceAt/lastImpliedBnbUsd/lastFundsBnb/lastOffers/_recentPrices/_relPriceBnb/_relFirstPriceBnb/_firstBuyPriceBnb/_firstTradeAtMs/_minRelPriceBnb/_launchFitTicks/launchPriceBnb/_tradedBlockPrices/_tradedBlockCount`；**T4b 写 `_relPriceTrend/_relPriceTrendLastPruned/_max5sRisePct/_max10sDropPct/_curBlock*/_prevBlockClose/_maxBlock*/_blockRiseRing/_blockCloseRing`**；T4c 写 `_relHighestPriceBnb/_relHighestAt` 与 `_priceSeries/_trendRunMaxPrice...`；T4g 写 `_dip*`/`_mmShape*`/`_organicShape*`/`_secCloses` 等）**
`firstPriceBnb=0`, `currentPriceBnb=0`, `highestPriceBnb=0`, `highestPriceAt=null`, `lastPriceAt=null`, `lastImpliedBnbUsd=0`, `lastFundsBnb=0`, `lastOffers=0`, `_recentPrices=[]`, `_priceSeries=[]`, `_relPriceTrend=[]`, `_relPriceTrendLastPruned=null`, `_dipHighDeque=[]`, `_dipState=null`, `_dipLastTriggerTs=null`, `_shakeoutState=null`, `_mmShapeBrokenSinceMs=null`, `_mmShapeLastEvalMs=null`, `_mmShapeStrictBrokenSinceMs=null`, `_mmShapeStrictLastEvalMs=null`, `_organicShapeLastMs=null`, `_organicShapeLastEvalMs=null`, `_tradedBlockPrices=[]`, `_tradedBlockCount=0`, `_max5sRisePct=0`, `_max10sDropPct=0`, `_earlyBuyBnb=0`, `_earlyFamousBuyBnb=0`, `_holderSeries=[]`, `_holderExSniperStartBlock=null`, `_holderDistinctBlocks=0`, `_holderHistorySnapshots=[]`, `_holderHistoryBlocksMap=null`, `_holderHistoryDirty=false`, `_holderHistoryDeferred=false`

**D. 计数/钱包/K 组（T4a 写 `tradeCount/buyCount/sellCount/totalBuyBnb/totalSellBnb/totalBuyTokens/totalSellTokens/_washDirs/uniqueTraders/_walletNetTokens/holderCount/_holderDustTokens/holderCountExDust/_totalTrades/_buyerAddresses/_buyerVolume/_sellerAddresses/_sellerVolume/_circTokens`；T4b 写 `_blockGapRing`/`_slowDevBuyRing` 等，T4d/T4e 写其余；惰性字段见 §3.3.1）**
`tradeCount=0`, `buyCount=0`, `sellCount=0`, `totalBuyBnb=0`, `totalSellBnb=0`, `totalBuyTokens=0`, `totalSellTokens=0`, `totalRouterBuyBnb=0`, `gmgnRouterBuyBnb=0`, `_washDirs=Map()`, `uniqueTraders=Set()`, `_walletNetTokens=Map()`, `_walletRoutedBuyBnb=Map()`, `_smartBotBuyBnb=Map()`, `holderCount=0`, `_holderDustTokens=0`, `holderCountExDust=0`, `_bigBuyerCohort=Set()`, `bigBuyersCount=0`, `bigBuyersHeldDust=0`, `_totalTrades=0`, `_slowDevBuyRing=[]`, `_blockGapRing=[]`, `_blockGapLast=null`, `_buyBlockCount=0`, `_bundleBlockCount=0`, `_buyBlocks=null`, `_buyMaxBlock=null`, `_buyBlockWinRing=null`, `_bundle2WalletBnb=0`, `_totalBuyBlockBnb=0`, `_blockLiqMap=null`, `_sellBlockMap=null`, `_entrySmallSellBlocks=null`, `_entrySmallSellBundleCandidateBlocks=null`, `_entrySmallSellBundlePruneAt=0`, `_walletFirstBuyBlock=null`, `_blkCur=null`, `_prevClosedBlkClose=null`, `_prevBlockStat=null`, `_sellStreakBlocks=0`

**E. EPR（T4g，全部预留初值）**
`_eprHasPeak=false`, `_eprPeakPrice=0`, `_eprPeakAt=0`, `_eprPeakSeq=-1`, `_eprPeakKey=null`, `_eprPostPeakLow=0`, `_eprPostPeakLowAt=0`, `_eprRowSeq=0`, `_eprCumBuy=0`, `_eprCumSell=0`, `_eprRelDeque=[]`, `_eprUpLegNetBnb=null`, `_eprPendingWallet=Map()`, `_eprPendingCount=0`, `_eprWalletNet=Map()`, `_eprWalletFirstBuyKey=Map()`, `_eprWaveMembers=Set()`, `_eprWaveBuyerCount=0`, `_eprWaveStillLongCount=0`, `_eprPendingHeap=[]`

**F. 滑窗/活动/bundle/块表/RT/even/流通（T4b/T4d/T4e）**
`_recentTicks=[]`, `_activityEvents=[]`, `_blkFlow=Map()`, `_blkFlowMax=-1`, `_actBlockTs=null`, `_walletFirstSeenTs=Map()`, `_bundleEvents=[]`, `_walletFirstBuyTs=Map()`, `_blockBuyAgg=Map()`, `_maxBlockBuyTokens=0`, `_maxBlockBuyBnb=0`, `_maxBlockBuyBlk=null`, `_maxBlockBuyBnbBlk=null`, `_secondBlockBuyBnb=0`, `_secondBlockBuyBlk=null`, `_maxBuyBlockWallets=null`, `_blockBuyWalletsAll=Map()`, `_blockBuyBnbAll=Map()`, `_blockFirstTsAll=Map()`, `_blockTickCountAll=Map()`, `_multiWalletBlockBuyers=Set()`, `_blockBuyWalletBnbAll=Map()`, `_smallBundle5BlockQualified=null`, `_smallBundle5WalletBlockCount=null`, `_maxSingleBuyTickBnb=0`, `_buyAmountsAll=[]`, `_rtWalletBuyTok=Map()`, `_rtWalletSellTok=Map()`, `_rtWalletExactCount=0`, `_rtAmtBook=Map()`, `_rtTotalSells=0`, `_rtExactSellCount=0`, `_rtCrossExactSellCount=0`, `_sbEqBnbPairCount=0`, `_sbEqBnbSellCount=0`, `_sbEqBnbBlockSells=Map()`, `_sbEqBnbArrivalSeq=0`, `_evenBuyBuckets=Map()`, `_circTokens=0`

**G. launch 出生窗（T4e）**
`_launchWindowClosed=false`, `_launchFrozen=null`, `_launchWalletBuys=Map()`, `_launchFirstBuys=Map()`, `_launchBuyBnb=0`, `_launchBlkFirstTs=Map()`, `_launchWalletSells=Map()`, `_launchBlockSellWallets=Map()`, `_launchBlockBuys=Map()`

**H. 持仓/入场/离场（T4f）**
`_positions=Map()`, `_lastPositionKey=null`, `_firstBlockBuyerBnb=Map()`, `_slamRing=null`, `_pendingBuyFire=null`, `_boughtByPointType=null`, `_entryActTotalBnb30s=null`, `_entryWeakZhuangShape=null`, `_entryPremise=null`, `_lastExitKind=null`, `_lastExitAt=null`, `_rebought=null`, `_lastExitWeakZhuang=null`

**I. 首块/K 组/名单/rel/块/静默/链序/分类器（T4a 写 `_firstBuyAt/_firstBlockBuyBnb/_buyerAddresses/_buyerVolume/_sellerAddresses/_sellerVolume/_relPriceBnb/_relFirstPriceBnb/_firstBuyPriceBnb/_firstTradeAtMs/_minRelPriceBnb/_lastChainBlock/_lastChainLogIdx/_tradedBlockPrices/_tradedBlockCount`；**T4b 写 `_curBlock*/_prevBlockClose/_maxBlock*/_blockRiseRing/_blockCloseRing/_quiet*/_burst*`**；`_relHighestPriceBnb/_relHighestAt` 由 **T4c** 写（§5 步 34.6）；其余预留）**
`_firstBuyAt=null`, `_firstBlockBuyBnb=0`, `_buyerAddresses=Set()`, `_sellerAddresses=Set()`, `_gmgnBuyerSeen=Set()`, `_gmgnBuyerProfiled=0`, `_buyerVolume=Map()`, `_sellerVolume=Map()`, `_walletDump=Map()`, `_dumpArrivalSeq=0`, `_dumpBest=null`, `_secCurrent=null`, `_secCloses=[]`, `_bar5mCurrent=null`, `_bar5mCloses=[]`, `_relPriceBnb=0`, `_relFirstPriceBnb=0`, `_firstBuyPriceBnb=0`, `_firstTradeAtMs=0`, `_minRelPriceBnb=0`, `_famousNearLaunchBuys=0`, `_famousNearLaunchBuyBnb=0`, `_famousLaunchZoneBuyBnb=0`, `_famousLaunchZoneSellBnb=0`, `_maxEqualBundleWallets=0`, `_pendingBundleBlock=null`, `_famousBigBuyLastAt=null`, `_famousAnyBuyLastAt=null`, `_famousSellEvents=[]`, `_famousSellPendAt=null`, `_famousFollowMaxWallets=0`, `_famousFollowAnchors=[]`, `_famousLifetimeBuyBnb=0`, `_famousLifetimeBuyWallets=Set()`, `_famousBuyWalletsExNotorious=Set()`, `_famousGrpBuyWallets=null`, `_famousGrpBuyBnb=null`, `_famousGrpLastBuyAt=null`, `_famousGrpPosNet=null`, `_smartLifetimeBuyWallets=Set()`, `_smartPosPeak=Map()`, `_smartPosArrivalSeq=0`, `_smartBigBuyLastAt=null`, `_smartSellEvents=[]`, `_smartAnyBuyLastAt=null`, `_machineFlowRing=[]`, `_inflowEntities=Map()`, `_inflowEventAt=null`, `_relHighestPriceBnb=0`, `_relHighestAt=0`, `_curBlock=null`, `_curBlockClose=null`, `_curBlockHigh=null`, `_prevBlockClose=null`, `_maxBlockDropPct=null`, `_maxBlockRisePct=null`, `_blockRiseRing=[]`, `_blockCloseRing=[]`, `_quietSpanMs=0`, `_quietSurgeStartTs=null`, `_quietSurgeBuyBnb=0`, `_quietSurgeSellBnb=0`, `_burstStallMs=0`, `_burstWaveStartTs=null`, `_burstWaveBuyBnb=0`, `_burstWaveSellBnb=0`, `_burstWaveBuyN=0`, `_trendRunMaxPrice=0`, `_trendPullbackN=0`, `_trendMaxPullbackPct=0`, `_quietExitPriceBnb=null`, `_firstBigBuyer=null`, `_walletEvents=[]`, `_quietExitSnap=null`, `_lastChainBlock=null`, `_lastChainLogIdx=null`, `_holderEvents=[]`, `_holderSeriesDirty=false`, `_clsTicks=[]`, `_relHighestPriceUsd=0`, `_afterFirst9sPeakPriceBnb=0`, `_runningMinAfterFirst9sBnb=Infinity`, `_beforeFirst9sPeakMinBnb=Infinity`, `_afterFirst9sReliableCount=0`, `_lastBigTickAt=null`, `dataCollectionRound=1`

> `Infinity` 初始值（`_runningMinAfterFirst9sBnb`/`_beforeFirst9sPeakMinBnb`）在 Rust 用 `f64::INFINITY`；不得序列化进输出（不进因子表）。
> 状态构造 `_createEmptyState(tokenAddress, createdAtMs)`：`createdAtMs: createdAtMs || Date.now()`；Rust 接口必须显式传 `created_at_ms: Option<i64>` + 调用方 `now_ms`，`None`/0 时回落调用方提供的 `now_ms`（**禁止库内取系统钟**）。

#### 3.3.1 惰性字段（JS `_createEmptyState` 字面量未列，首次写前为 `undefined`；全量共 7 个）

| 字段 | JS 首次写/读点 | JS 初值 | 读处语义 | Rust 表示（按严格复刻） |
|---|---|---|---|---|
| `_recentCumBnb` | L3208–3218（T4b/T4d substantial 水位） | `undefined` | 写前读 `state._recentCumBnb \|\| 0`；仅 `_recentCumStartTs != null` 时读 | `Option<f64> = None`；首次累加前按 `unwrap_or(0.0)`；写后 `Some(v)`（state 快照中 `None` 编码 `$jsUndefined`） |
| `_recentCumStartTs` | L3208–3218（T4b/T4d） | `undefined` | `!= null` / `== null` 判定 | `Option<i64> = None`；首次写 `Some(ts)` |
| `_rtArrivalSeq` | L3569（T4e `_roundTripNoteTick` 无块号回退） | `undefined` | `(state._rtArrivalSeq \|\| 0) + 1`（首次得 1） | `Option<i64> = None`；写 `Some(prev.unwrap_or(0)+1)` |
| `_bcRing` | L3777–3781（T4f burst ring；`_bcRingEnabled` 开启时） | `undefined` | `let ring = state._bcRing; if (!ring) { ring = []; state._bcRing = ring; }` | `Option<Vec<BcRingEntry>> = None`；首次开启后 `Some(vec![])` 再 push |
| `_bcArm` | L4518（`armBurstCooldown`）、L4535/L4943 清 null（T4f） | `undefined` | `!state._bcArm` / `state._bcArm \|\| ...` 为 falsy；clear 置 `null` | `Option<BcArm> = None`（`undefined`/`null` 均 falsy，业务语义等价；state 快照初次编码 `$jsUndefined`、clear 后 `null`，若需严格区分用 `Option<Option<BcArm>>`） |
| `_allHoldTokens` | L3820–3825（T4a 本片） | `undefined` | 首次入分支 `if (state._allHoldTokens === undefined) state._allHoldTokens = 0;` 后累加；读点 `(state._allHoldTokens \|\| 0)` | `Option<Option<f64>> = None`（`None`=undefined 编码 `$jsUndefined`；首次钱包段置 `Some(Some(0.0))` 后累加；读点 `flatten().unwrap_or(0.0)` 再 `js_or_zero`） |
| `_freshHoldTokens` | L3820–3825（T4a 本片） | `undefined` | 同上 | `Option<Option<f64>> = None`（同 `_allHoldTokens`） |

> 不变量：除上表 7 字段外，`_createEmptyState` 字面量 275 字段已列在 A–I；T4a 构造器必须全部初始化（空 Map/Set/Vec，`Infinity` 用 `f64::INFINITY`）。`state.*` 未来新增字段必须同步本表，不允许运行时动态创建未声明字段。

### 3.4 隔离/复位要求

- JS 无统一 `reset()`；单测通过 `set*ForTest(null/[])`、`setFreshWalletProfiles`、新建 FA 实例、`setMarketFeedEnabled(false)` 等复位。Rust 必须提供：
  - `SharedFaState::default()`（全部名单 null、override null、fresh 未注入、market 关）
  - `SharedFaState::reset_for_test()`（显式清空到 default；不静默共享）
  - fixture runner 每个 fixture 新建 `SharedFaState`（隔离性），同一 fixture 内如创建多个 `FactorAggregator` 则共享同一 `SharedFaState`（复现 JS 进程级共享）。生产 `FactorAggregator::new(config, shared_state)` 接收共享句柄（§12 Q1 已定）。
- 实例级 `_lifetimeVolumes` / `_tradedBlockChainsByToken` / `_tradedBlockCountsByToken` / `_gradFundsThresholds` **不跨实例共享**（2026-12-04 事故反证：`_test_lifetime_volume_keys.cjs` E 段双实例隔离）。模块级名单/override/fresh/market 才跨实例共享。

### 3.5 生命周期方法精确语义（T4a 核心，逐语句复刻）

#### 3.5.1 `registerToken(tokenAddress, info = {})`（L1591–1642）

1. `if (!tokenAddress) return;`（空串/undefined/null 无操作，不增 `tokensRegistered`）。
2. `let state = this._states.get(tokenAddress);`
   - 不存在 → `state = this._createEmptyState(tokenAddress, info.createdAtMs || Date.now())`；`this._states.set(tokenAddress, state)`（`createdAtMs` falsy/0/NaN/undefined → 注入调用方 `now_ms`）。
3. **跨 prune 重锚（L1600–1608）**（对每个真值调用都执行）：
   ```js
   const saved = this._tradedBlockChainsByToken.get(tokenAddress);
   if (saved) {
     state._tradedBlockPrices = saved;
     state._tradedBlockCount = this._tradedBlockCountsByToken.get(tokenAddress) || 0;
   } else {
     this._tradedBlockChainsByToken.set(tokenAddress, state._tradedBlockPrices);
     this._tradedBlockCountsByToken.set(tokenAddress, state._tradedBlockCount);
   }
   ```
   - JS 语义：第一次 register 把当前 `state._tradedBlockPrices` 数组**引用**登记入实例 Map（此后 T4a 块链写点在原数组 push/splice，Map 与 state 同引用）；prune 删 state 后该数组仍活；再次 register 取回旧引用并覆写 state 字段（若 prune 后曾直接 processTick 自建新 state 并积累了新链，会被保存的旧链覆盖——§12 Q16 按 JS 保留，不顺手修）。
   - Rust 用共享所有权（`Rc<RefCell<Vec<...>>>`/`Arc<Mutex<…>>` 或等价）保证「实例 Map 保存的链」与「state 持有的链」为同一实体（push 同步）；`_tradedBlockCount` 同步更新实例 Map（§5 步 34.2）。
4. `state.registered = true;`
5. `if (info.createdAtMs && info.createdAtMs < state.createdAtMs) state.createdAtMs = info.createdAtMs;`（truthy 且更早才覆盖；迟到 TokenCreate 回填更早锚）。
6. `if (info.totalSupply > 0) state.totalSupply = info.totalSupply;`（仅严格 >0；0/负/NaN/undefined 不覆盖）。
7. `if (info.name) state.name = info.name;`；`if (info.symbol) state.symbol = info.symbol;`（truthy 才覆盖；空串不覆盖）。
8. `if (info.creatorAddress) state.creatorAddress = info.creatorAddress;`（truthy 覆盖，原样大小写）。
9. `if (typeof info.createTxHash === 'string' && info.createTxHash && !state.createTxHash) state.createTxHash = info.createTxHash;`（**write-once**：首个非空字符串胜出；空串/非字符串/已有值不覆盖）。
10. `if (info.creatorAddress) state._devWallets.add(String(info.creatorAddress).toLowerCase());`（原值小写入 Set；Set 幂等）。
11. `if (info.platform) state.platform = info.platform;`（**每次真值覆盖**——代码事实，与注释 write-once 不符；§12 Q5 保留代码语义）。
12. `if (typeof info.launchPriceBnb === 'number' && info.launchPriceBnb > 0 && !(state.launchPriceBnb > 0)) state.launchPriceBnb = info.launchPriceBnb;`（**write-once**：须 typeof number、>0、当前非 >0）。
13. `if (state.graduationThresholdBnb == null && typeof info.graduationThresholdBnb === 'number' && info.graduationThresholdBnb > 0) state.graduationThresholdBnb = info.graduationThresholdBnb;`（**set-once**：当前仅 null/undefined 可写；`0`/NaN/非 number 不落）。
14. `this._stats.tokensRegistered++;`（**每次**真值 tokenAddress 调用都 ++，含重复注册/仅回填；即使 state 已存在）。
15. 返回值 `undefined`（Rust `()`）。

边界反例：`registerToken('', …)` 无效果且不计数；`createdAtMs` 更晚/相等不覆盖、更早覆盖；`{platform:'flap'}` 再 `{platform:'fourmeme'}` 得 `'fourmeme'`；`createTxHash` 首次非空胜出；`totalSupply:0` 不覆盖；两次 register 后 `tokensRegistered=2`、`trackedTokens=1`。

#### 3.5.2 `getTrackedTokens()` / `getTokenState(addr)`（L1671–1684）

- `getTrackedTokens()`：`[...this._states.keys()]`（Map 插入序，返回新数组）。
- `getTokenState(addr)`：`this._states.get(addr) || null`——**返回内部 state 引用**。JS 测试/引擎直接读其内部字段，个别测试直接改字段（`_test_graduation_sell_and_anchor.cjs` 的 `seededState` 改 `firstTickAt/_relFirstPriceBnb/_relPriceBnb/quoteToken`；`_test_fa_deferred_wallet_feeding` 读 `_walletNetTokens/_sellerAddresses`；引擎读 `platform/createdAtMs/symbol/_relHighestAt` 等）。
- Rust API（§12 Q6 裁定）：提供 `get_token_state(&self) -> Option<&TokenState>`（生产/引擎只读）、`get_tracked_tokens(&self) -> Vec<String>`；测试/fixture 种状态提供 `get_token_state_mut(&mut self) -> Option<&mut TokenState>`（可 `#[doc(hidden)]`）或 fixture `patchTokenState` op；不得只给只读副本导致 seededState 类断言无法复现。

#### 3.5.3 `_perTokenLaunch(state)`（L1685–1689）

```js
if (this._ignoreLaunchPriceBnb) return _resolveLaunchPriceBnb(state.platform, state.quoteToken);
if (state.launchPriceBnb > 0) return state.launchPriceBnb;
return _resolveLaunchPriceBnb(state.platform, state.quoteToken);
```
- 依赖 `richer-core::launch_price::resolve_launch_price_bnb`（`fourmeme→4.496173469e-9`、`flap→6.14/(107036752+1e9)`、`gang/未知/null→None`；quoteToken 不影响返回值，见 `launch-price.md` §2/§3.1）。
- `_ignoreLaunchPriceBnb===true` 忽略 `state.launchPriceBnb` 直接回常量；否则 `launchPriceBnb > 0` 优先；未知平台 null（调用方旧口径首可靠价）。

#### 3.5.4 `setLaunchPriceBnb(tokenAddress, p0Bnb)`（L1754–1760）

```js
if (!tokenAddress || !(p0Bnb > 0)) return;
const state = this._states.get(tokenAddress);
if (state && !(state.launchPriceBnb > 0)) state.launchPriceBnb = p0Bnb;
```
- 静默 no-op（返回 undefined）：空 tokenAddress / `!(p0Bnb > 0)`（NaN/0/负/null；字符串 "0.1">0 为 true 会原样写入——JS 未类型强转，Rust typed API 仅 f64，fixture 只喂数值，见 §12 Q10）；state 不存在也不创建 state；已有 `>0` 不覆盖（write-once）。

#### 3.5.5 `_fitFlapP0(ticks)` 与 `_loadFlapP0Cache()`（L1697–1746）

完整契约见 `docs/rust-migration/specs/richer-core/launch-price.md` §4；T4a 逐字实现：

1. **`_fitFlapP0(ticks)`**：
   - `if (!this._flapP0CachePath) return _fitFlapP0Bnb(ticks);`（无路径直算）。
   - 有路径且 `this._flapP0Cache === null` → 先 `_loadFlapP0Cache()`。
   - **指纹精确格式**（L1700–1704）：
     ```js
     let fp = 'flap-fit-v1|' + ticks.length + '|';
     for (let i = 0; i < ticks.length; i++) {
       const t = ticks[i];
       fp += t.trade_type + ',' + t.bnb_amount + ',' + t.token_amount + ',' + t.price_bnb + '|';
     }
     const hash = crypto.createHash('sha1').update(fp).digest('hex');
     ```
     - 拼接用 JS 字符串化：数字按 `richer-core::jsnum::number_to_string`（如 `5.5e-9`、`9090909090909.092`、`5.5005499999999996e-9`）、`undefined`→`"undefined"`、`null`→`"null"`；每 tick 末尾 `|`（含最后一个）；`ticks.length` 十进制整数文本。
     - SHA-1 输入为该文本 UTF-8 字节，输出**小写 40 hex**。实测锚：`mkTicks(1)` 35 笔 → sha1 `19cb3cadefc9dbe3941e2ce6b02e34739654b5a4`、p0 `2.91637548546756e-10`；`mkTicks(1.0001)` → sha1 `3aa0fc10919e3c8a294c71875d4bb76173ee49ca`、p0 `2.9004661064854216e-10`。
   - 命中：`const hit = this._flapP0Cache.get(hash); if (hit !== undefined) return hit;`（直接返回，不重算不写文件；缓存含 0/-0/NaN 也返回）。
   - 未命中：`const p0 = _fitFlapP0Bnb(ticks);`（`richer-core::launch_price::fit_flap_p0_bnb`）；仅 `if (p0 != null && p0 > 0)` 才：
     - `this._flapP0Cache.set(hash, p0);`
     - `try { fs.appendFileSync(this._flapP0CachePath, `${hash} ${p0}\n`); } catch(e) { logger.warn(`flap P0 拟合缓存写入失败（不影响本次结果）: ${e.message}`); }`（p0 文本 `number_to_string`；写失败只 warn；命中不重复写）。
     - 否则（null/0/负/NaN）不 set、不写文件、直接返回 p0。
   - 返回 `p0`。
2. **`_loadFlapP0Cache()`**：
   ```js
   const map = new Map();
   try { fs.mkdirSync(path.dirname(this._flapP0CachePath), { recursive: true }); }
   catch (e) { warn(`flap P0 拟合缓存目录创建失败: ${e.message}`); }
   try {
     const txt = fs.readFileSync(this._flapP0CachePath, 'utf8');
     for (const line of txt.split('\n')) {
       if (line.length < 43 || line[40] !== ' ') continue;
       const hash = line.slice(0, 40);
       const v = Number(line.slice(41));
       if (!Number.isFinite(v) || !(v > 0)) continue;
       map.set(hash, v);
     }
   } catch (e) {
     if (e.code !== 'ENOENT' && warn) warn(`flap P0 拟合缓存读取失败（按空缓存继续）: ${e.message}`);
   }
   this._flapP0Cache = map;
   ```
   - 逐字要点：`split('\n')`；**`line.length < 43` 跳过**（`40 hash + " 5"` 长 42 跳；`" 0.5"` 长 44 收）；`line[40] === ' '`（普通空格，`\t` 不收）；`hash=slice(0,40)` 不校验 hex；`v=Number(line.slice(41))` 用 **`jsnum::string_to_number`**（前/尾空格、`1e-9`、`0x10`→16 接受；NaN/Infinity/≤0 拒）；仅 `Number.isFinite(v) && v > 0` 入 Map；重复 hash 后者覆盖；读失败 ENOENT 静默、其它 warn 空缓存；**无论 mkdir/read 失败都执行 `this._flapP0Cache = map`**。
   - `path.dirname` 语义按 Node（无目录部分→`"."`；Rust `Path::parent` 对 `"file.txt"` 给 `Some("")`，需按 JS dirname 处理并 fixture 覆盖）。
3. **依赖/实现**：`richer-core::jsnum` + `richer-core::launch_price`；SHA-1 用 `sha1` crate（或纯 Rust 实现；workspace 锁版本）输出小写 hex；文件 I/O 仅 `std::fs`（零网络/DB）；测试用临时目录或 `_flapP0CachePath=null`。
4. **调用点**（§5 步 34 前置块，JS L2842–2852，先于 34.1a）：仅 `!ignoreLaunchPriceBnb && state.platform==='flap' && !(state.launchPriceBnb>0) && _launchFitTicks.length<35 && tokenAmount>0`；满 35 调用 `_fitFlapP0` 并**无论成败清空 `_launchFitTicks=[]`**；`p0 != null && p0 > 0` 才写 `state.launchPriceBnb`。

#### 3.5.6 `_graduationFundsThreshold/Progress`（L1654–1670）与 `noteGraduation`（L5172–5181）

- `_graduationFundsThreshold(state)`：`state.platform === 'gang'` → `state.graduationThresholdBnb ?? 15`（仅 null/undefined 回落 15；NaN/0 不回落）；否则 `learned = this._gradFundsThresholds.get(state.quoteToken); return (learned != null && learned > 0) ? learned : this._fp.graduationFundsBnb;`。
- `_graduationFundsProgress(state)`：`threshold > 0 ? state.poolInflowBnb / threshold : null;`（无舍入）。
- `noteGraduation({token, fundsBnb, quoteToken} = {})`：
  1. `const state = this._states.get(token); if (!state) return;`
  2. `state.graduated = true;`（**恒置**，与非 flap/funds 无关）
  3. `if (state.platform !== 'flap' || !(Number(fundsBnb) > 0)) return;`（仅 flap 且 `Number(fundsBnb)>0` 学习；gang/four.meme 不写学习表；`"15.9"` 会 Number→15.9 被学）
  4. `const key = quoteToken ? String(quoteToken).toLowerCase() : null;`（空串 falsy→null 键）
  5. `if (!this._gradFundsThresholds.has(key)) this._gradFundsThresholds.set(key, Number(fundsBnb));`（**write-once**）
  - 返回 undefined；学习表实例级、prune 不清。

#### 3.5.7 `pruneStaleTokens(maxAgeMs, heldTokens = new Set(), nowMs)`（L5211–5241）

1. `const now = nowMs != null ? nowMs : Date.now();`（Rust 显式传 `now_ms`；库内禁墙钟）。
2. 阶段一（超龄，按 `_states` 插入序遍历）：
   - `if (state._positions.size > 0) continue;`（持仓保护）
   - `if (heldTokens.has(addr)) continue;`（保护集大小写敏感）
   - `const lastAlive = Math.max(state.lastTickAt || 0, state.createdAtMs || 0);`
   - `if (now - lastAlive > maxAgeMs)`（**严格 `>`**，恰等不删）→ `_states.delete(addr); pruned++;`
3. 阶段二（容量：删后若 `this._states.size > this._maxTrackedTokens`）：
   - `candidates` 遍历 `_states`：跳过 `_positions.size>0` / `heldTokens.has(addr)`；push `[addr, Math.max(lastTickAt||0, createdAtMs||0)]`
   - `candidates.sort((a,b) => a[1] - b[1]);`（**稳定排序**：并列保持 Map 插入序；Rust 用稳定排序，不可 unstable）
   - `excess = this._states.size - this._maxTrackedTokens;`
   - 删前 `Math.min(excess, candidates.length)` 个（保护票占满容量时不越删）
4. `this._stats.prunedTokens += pruned; return pruned;`
- **只删 `_states`**；不删 `_lifetimeVolumes`/`_tradedBlockChainsByToken`/`_tradedBlockCountsByToken`/`_gradFundsThresholds`/`_preFilter`/`_stats`。复流：processTick 自建不重挂实例链 Map；仅 `registerToken` 重挂（§3.5.1 步 3）。

#### 3.5.8 其它 T4a 方法

- `getStats()`：见 §4.4。
- `setPreFilter`/`getPreFilterSkipped`/`shouldSkipTickBuild`：见 §8。
- `setSubstantialTickBnb(v)`：`this._substantialTickBnb = Number.isFinite(v) && v > 0 ? v : null;`（构造器先置 null 再调用此式）。
- `setBurstCrewRingEnabled(v)`：`this._bcRingEnabled = v === true;`（严格 true）。
- `setFreshWalletProfiles`：见 §3.2 第 1 项；名单 `set*ForTest`：见 §3.2 第 3 项表。
- `_createEmptyState(tokenAddress, createdAtMs)`：见 §3.3 + §3.3.1。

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

> `bundlePumpMinWallets` 默认值来自常量 `BUNDLE_PUMP_MIN_WALLETS=5`（T4e）；T4a 仍须保留该默认项。合并规则：`Object.assign({}, defaults, config.fourmemeWs.factorParams || {})`（**浅合并；未校验类型；未知键保留但无消费**；值为 `undefined`/`null` 会覆盖成它，后续比较/除零按 JS 语义——§12 Q4 已裁定严格复刻，不拒绝非法 `factorParams`）。

### 4.3 构造器内部对象与顺序（JS L1494–1582 逐项；**构造器不调用 `setPreFilter` / `setBurstCrewRingEnabled`**）

1. 设置 `_config = config.fourmemeWs || {}`、`_logger = logger`、`_maxTrackedTokens = this._config.maxTrackedTokens || 300`
2. `_fp = Object.assign({}, FACTOR_PARAM_DEFAULTS, this._config.factorParams || {})`
3. `_substantialTickBnb = null; this.setSubstantialTickBnb(this._fp.substantialTickBnb);`（构造器唯一调用的 setter；公式 `Number.isFinite(v) && v > 0 ? v : null`，字符串/NaN/0/负数→null）
4. `this._bcRingEnabled = false;`（直接赋值，不调 setter）
5. `_maintainCls = config.maintainClassifierTracks !== false`
6. `_ignoreLaunchPriceBnb = config.ignoreLaunchPriceBnb === true`
7. `_flapP0CachePath = config.flapP0CachePath || null`; `_flapP0Cache = null`
8. `_states = new Map()`；`_tradedBlockChainsByToken = new Map()`；`_tradedBlockCountsByToken = new Map()`；`_lifetimeVolumes = new Map()`；`_gradFundsThresholds = new Map()`
9. `_preFilter = null; _preFilterSkipped = 0;`（直接赋值，不调 setter）
10. `_trendDetector = new TrendDetector({minDataPoints:6,maxDataPoints:Infinity,cvThreshold:0.005,scoreThreshold:30,totalReturnThreshold:5,riseRatioThreshold:0.5})`
    - 类内部默认：`minDataPoints = config.minDataPoints || 6`；`maxDataPoints = config.maxDataPoints || Infinity`；`cvThreshold/scoreThreshold/totalReturnThreshold/riseRatioThreshold/minSlopeThreshold` 用 `??`；`minSlopeThreshold` 未传入→0.02（**与类注释 0.001 不一致，按代码 0.02**）
11. `_holderTrendDetector = new HolderTrendDetector({minDataPoints:6,maxDataPoints:Infinity,cvThreshold:0.02,scoreThreshold:30,growthRatioThreshold:3,riseRatioThreshold:0.5})`
    - 类内部 `minSlopeThreshold` 未传入→0.01；其余同上 `??`
12. `_stats = { ticksProcessed:0, pricesAccepted:0, pricesRejectedOutlier:0, factorsEmitted:0, tokensRegistered:0, prunedTokens:0 }`
13. 构造器**不**调用 `setPreFilter` / `setBurstCrewRingEnabled` / `setFreshWalletProfiles`（均外部 API，语义见 §8.1/§3.5.8/§3.2）。

### 4.4 `getStats()` 输出

`{ ..._stats, trackedTokens: _states.size }`。
- 初始 `_stats` 只有 6 键；`chainLateTicks` 在首次 chainLate 时动态出现；`walletDeferredApplied` 在首次 `applyWalletTick`（通过 state 检查后）动态出现。
- 错误路径：`processTick` 无效 tick 返回 null 时**不**增 `ticksProcessed`；`applyWalletTick` 无 state throw 前**不**增 `walletDeferredApplied`。
- `getFactorKeys()` 不增 `_stats.factorsEmitted`（不 emit），但**可能增 `_preFilterSkipped`**（见 §2.5）与 market feed 开启时写模块级 snapshot memo（T4g）；`_stats.chainLateTicks` / `walletDeferredApplied` 在首次出现前**键不存在**（§12 Q9：Rust 用 `Option`/`#[serde(skip_serializing_if="Option::is_none")]` 编码，`get_stats` 快照缺键而非 0）。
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
19. `[hook→T4b]` router 买入累计：`if (isBuy && tick.trader_address && AGGREGATOR_ROUTER_ADDRS.has(String(tick.trader_address).toLowerCase())) { state.totalRouterBuyBnb += bnbAmount; if (String(tick.trader_address).toLowerCase() === GMGN_ROUTER_ADDR) state.gmgnRouterBuyBnb += bnbAmount; }`（`AGGREGATOR_ROUTER_ADDRS` 9 址小写 Set，`GMGN_ROUTER_ADDR='0x1de460f363af910f51726def188f9004276bf4bc'`；须 `isBuy` 且 trader 真值前置）
20. `[T4a]` 首块脉冲：`if (isBuy) { if (state._firstBuyAt === null) state._firstBuyAt = ts; if (ts - state._firstBuyAt < fp.firstBlockWindowMs) state._firstBlockBuyBnb += bnbAmount; }`（`firstBlockWindowMs` 严格 `<`；非买 tick 不初始化/不累加）
21. `[T4a]` 首块买入 token/BNB 累计：`if (isBuy && blockNumber !== null && blockNumber === state.firstBlockNumber) { state._firstBlockBuyTokens += Number(tokenAmount) || 0; state._firstBlockBuyBnbAmount += bnbAmount; }`（首块闭合后 `blockNumber !== firstBlockNumber` 自然停止；`tokenAmount` 包 `Number(...)||0`）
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
    - `if (blockNumber !== null && blockNumber === firstBlockNumber) state._firstBlockLastRelPriceBnb = priceBnb` `[T4a]`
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
    - **展开为下列固定子步（不得调换顺序；括号=属主；按 QA T4b B2 与 JS L2855–2904 实测交错序重写）**：
      - **34.1a `[T4b]`** `state._relPriceTrend.push({ ts, price: priceBnb, blk: blockNumber })`（L2861，可靠价才入）
      - **34.1b `[T4g hook]`** `_updateDipState(state, ts, priceBnb)`（L2863；T4g 读/改 dip 状态）
      - **34.2 `[T4a]`** **有交易块末价链 `_tradedBlockPrices`**（JS L2870–2884；**T4a `process_tick.rs` 当前已实现的唯一子步，位置不动**）：
        ```js
        {
          const blkChain = state._tradedBlockPrices;
          const lastB = blkChain.length ? blkChain[blkChain.length - 1] : null;
          if (lastB && lastB.blockNumber === blockNumber) {
            lastB.ts = ts;
            lastB.price = priceBnb;
          } else {
            blkChain.push({ blockNumber, ts, price: priceBnb });
            state._tradedBlockCount++;
            this._tradedBlockCountsByToken.set(tokenAddress, state._tradedBlockCount);
            if (blkChain.length > TRADED_BLOCK_PRUNE_AT) blkChain.splice(0, blkChain.length - TRADED_BLOCK_KEEP);
          }
        }
        ```
        （`TRADED_BLOCK_KEEP=40`、`TRADED_BLOCK_PRUNE_AT=60`；同块只更新末价不 push；**摊销**：`length > 60` 时一次裁掉 `length-40` 最旧块，`_tradedBlockCount` 不回退；写入原数组引用以同步 `_tradedBlockChainsByToken`）
      - **34.2b `[T4b]`** `state._max5sRisePct = _max5sRiseOfLast(state._relPriceTrend, state._max5sRisePct)`（L2886）
      - **34.2c `[T4b]`** `state._max10sDropPct = _max10sDropOf(state._relPriceTrend, state._max10sDropPct)`（L2888）
      - **34.2d `[T4b]`** `this._pruneRelPriceTrend(state, ts)`（L2889）
      - **34.2e `[T4c hook]`** trend 回调累计（`_trendRunMaxPrice`/`_trendPullbackN`/`_trendMaxPullbackPct`，L2894–2902）
      - 34.3 `[T4d]` smartBot 买累计（`!deferWallet && isBuy && walletAddr in _smartBotWallets`）
      - 34.4 `[T4d]` famous near_launch / famous flow / famous lifetime / smart flow / smart lifetime / earlyBuy 10s 段（各自 `!deferWallet` + 名单命中门）
      - 34.5 `[T4c/OPB]` cls 轨迹（`_maintainCls`：`_relHighestPriceUsd`、afterFirst9s 族）、RSI 秒收盘桶（`_secCurrent`/`_secCloses`，`secRsiMaxBars`）、5m bar 桶（`_bar5mCurrent`/`_bar5mCloses`，`bar5mRsiMaxBars`）
      - 34.6 `[T4c]` **可靠价峰值链**：`if (priceBnb > state._relHighestPriceBnb) { state._relHighestPriceBnb = priceBnb; state._relHighestAt = ts; state._postPeakBuyBnb=0; state._postPeakBuyCnt=0; state._postPeakSmallBuyBnb08=0; state._postPeakSmallBuyCnt10=0; _postPeakReset = true; }`（`_relHighestPriceBnb/_relHighestAt` 归 T4c；`_postPeak*` 清零属同点钩子，T4g 累计器读取 `_postPeakReset` 标志）
      - 34.7 `[T4f]` pending fire 可靠轨 `if (_pend && priceBnb > _pend.peakRelBnb) _pend.peakRelBnb = priceBnb`
      - **34.8 `[T4b]`** 单块跌幅/涨幅链（JS L3029–3087）：`if (blockNumber !== null)` 块切换结算 `_maxBlockDropPct`/`_maxBlockRisePct`/`_blockRiseRing`(裁 30s)/`_prevBlockClose`/`_blockCloseRing`(≤4)/`_curBlock*`；同块更新 `_curBlockClose`/`_curBlockHigh` + 块内瞬时回落更新 `_maxBlockDropPct`（`blockNumber > _curBlock` 才推进；同块才更新收盘）。**T4e 不读不写该组状态（T4e 用独立 `_blkCur`/`_prevClosedBlkClose`/`_prevBlockStat`）**。
    - 注：`_relHighestPriceBnb/_relHighestAt` **不属 T4a**（由 T4c 在 34.6 写）；`_relPriceTrend` push/prune、动量与块链不属 T4a（由 T4b 写）；T4a 空 state 需保留字段初值；T4a 只保证 34.2 块链写点与 §3.1 字段一致。**T4b 填槽时必须在 34.2 前插 34.1a/34.1b、在 34.2 后插 34.2b–d、34.8 整段归 T4b**（不得重排 34.2）。
35. `[T4g]` 峰后买入累计（`if (!chainLate && !_postPeakReset && state._relHighestPriceBnb>0 && isBuy && bnbAmount>0 && state.firstTickAt!==null && ts-state.firstTickAt <= POST_PEAK_LIQ_MAX_SEC*1000)`）；`POST_PEAK_LIQ_MAX_SEC=600`、小单线 0.08/0.1；`_postPeakReset` 来自步 34.6
36. `[hook→T4b]` `state._recentTicks.push({ts,isBuy,bnb:bnbAmount,priceBnb,priceReliable,blockNumber})` + `this._pruneRecentTicks(state, ts)`（**函数本体 T4a，调用点在 T4b**，见 §5.2）
37. `[hook→T4g/OPB]` `_clsTicks` push + `_lastBigTickAt` + `_pruneClsTicks`（仅 `_maintainCls`）
38. `[hook→T4g]` `_marketOnTick(tokenAddress, ts, isBuy, bnbAmount, priceBnb, priceReliable, deferWallet ? null : walletAddr)`
39. `[hook→T4b]` quiet 状态机（**在 lastTickAt 更新前**判 gap；`ts - state.lastTickAt >= fp.quietThresholdMs`；`_quietSpanMs/_quietSurge*/_quietExitPriceBnb/_quietExitSnap`）
40. `[hook→T4b]` burst 状态机（阈值 `BURST_STALL_GAP_MS=30000`；`ts guard`；`_burstStallMs/_burstWave*`）
41. `[T4a 部分 / T4b]` `_prevTickAt = state.lastTickAt`；`state.lastTickAt = state.lastTickAt === null ? ts : Math.max(state.lastTickAt, ts)` `[T4a]`；gap 统计（`_lastTickGapSec`/`_maxTickGapSec`/`_maxTickGapAfter20TradesSec`/`_lastLongTickGapEndAt`）→ T4b
42. `[hook→T4b]` 足额水位累计（`if (_substantialTickBnb != null)` 55s 窗口重置 + `_recentCumBnb`/`_recentCumStartTs` + `lastSubstantialTickAt` Math.max）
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
- `if (recent.length >= 3)`：取中位数 `mid = sorted[floor(n/2)]`——**JS 用固定比较网络实现**（L5906–5939），对正常有限数等价 sort；对 NaN 的排序行为若不希望依赖不可移植的 sort，建议**逐字移植该比较网络**（见 §12 Q15）。
- `if (mid > 0 && (priceBnb > mid * OUTLIER_RATIO || priceBnb < mid / OUTLIER_RATIO)) return false;`（`OUTLIER_RATIO=1000`；**严格 >/<，恰 1000× 不拒**）
- 否则 `recent.push(priceBnb); if (recent.length > 5) recent.shift(); return true;`
- 被拒不入 `_recentPrices`；chainLate 不调用本函数（见步骤 27 短路）；`priceBnb<=0` 也不调用。

### 5.2 T4a 纯裁剪 helper（按 plan §6 纳入；调用点在 T4b/T4e，公式在此固定）

1. **`_pruneRecentTicks(state, now)`（L6237–6243）**：
   ```js
   const ticks = state._recentTicks;
   if (ticks.length === 0) return;
   if (ticks.length > 64 && now - ticks[0].ts > RATE_WINDOW_MS) {
     while (ticks.length > 0 && now - ticks[0].ts > RATE_WINDOW_MS) ticks.shift();
   }
   ```
   - `RATE_WINDOW_MS = 5 * 60 * 1000 = 300000`；仅 `length > 64` 且头部已出窗才批量 shift；严格 `>`（`now - ts === RATE_WINDOW_MS` 保留）；无返回值。
2. **`_pruneActivityEvents(state, now)`（L6254–6266）**：
   ```js
   const evts = state._activityEvents;
   const floor = Math.max(this._fp.netBuyWinTrades, this._fp.netBuyWinLongTrades, 32);
   if (evts.length <= floor + 32) return;
   const cutoff = now - Math.max(2 * this._fp.activityWinMs, this._fp.activityWinLongMs);
   let i = 0;
   const maxCut = evts.length - floor;
   while (i < maxCut && evts[i].ts < cutoff) i++;
   if (i > 0) evts.splice(0, i);
   ```
   - 默认 `netBuyWinTrades=20`、`netBuyWinLongTrades=100` → `floor=100`；`cutoff = now - max(2*10000, 360000) = now - 360000`；**环尾 floor 笔永不裁**（`i < evts.length - floor`）；严格 `< cutoff`（恰等保留）。
3. **`_pruneBundleEvents(state, now)`（L6305–6316）**：
   ```js
   const evts = state._bundleEvents;
   if (evts.length > 64) {
     const cutoff = now - 2 * this._fp.bundleWinMs;
     let i = 0;
     while (i < evts.length && evts[i].ts < cutoff) i++;
     if (i > 0) evts.splice(0, i);
   }
   if (state._blockBuyAgg.size > 64) {
     const cutoff = now - 2 * this._fp.bundleWinMs;
     for (const [blk, agg] of state._blockBuyAgg) {
       if (agg.t < cutoff) state._blockBuyAgg.delete(blk);
     }
   }
   ```
   - 两段彼此独立；`bundleWinMs` 默认 10000；`_blockBuyAgg` 遍历中删除安全；不碰 `_circTokens`（全史标量）；`now` 为入参（禁止 Date.now）。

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
16. `[hooks, 按 JS 原序的 defer 专属补跑子槽位]`（全部 `vars.smartBotEligible===true` 或 `vars.deferred===true` 门；T4a 只实现其中的 **16.3 wash**）：
    - 16.1 `[T4d]` smartBot 补跑：`vars.smartBotEligible===true && isBuy && walletAddr in _smartBotWallets` → `_smartBotBuyBnb += bnbAmount`
    - 16.2 `[T4d]` famous near_launch 补跑：`vars.smartBotEligible===true && isBuy && famous` → `_countFamousNearLaunchBuy(state, tick.price_bnb||0, bnbAmount)`
    - **16.3 `[T4a]` wash 方向补跑**：`if (vars.deferred === true && bnbAmount >= WASH_TICK_MIN_BNB && walletAddr) { wd = _washDirs.get(walletAddr) || {b:false,s:false}; wd.b/s=true }`（`WASH_TICK_MIN_BNB=0.02`；`vars.deferred=true` 仅 `applyWalletTick` 传；直推路径 `processTick` 的 `vars` 无 `deferred`，且价格段已写，不会双击）
    - 16.4 `[T4d]` famous flow + launch zone：`vars.smartBotEligible===true && famous` → `_noteFamousFlow` + `_noteFamousLaunchZoneFlow`
    - 16.5 `[T4d]` famous anyBuy 补跑：`isBuy && famous` → `_famousAnyBuyLastAt = max(...)`（不挂 smartBotEligible）
    - 16.6 `[T4d]` smart flow：`vars.smartBotEligible===true && smart` → `_noteSmartFlow`
    - 16.7 `[T4d]` famous lifetime + smart lifetime + earlyBuy（`vars.smartBotEligible===true && isBuy && walletAddr`）
    - 16.8 `[T4d]` smart anyBuy 补跑：`isBuy && smart` → `_smartAnyBuyLastAt = max(...)`
    - 16.9 `[T4d]` 机器流环 `_machineFlowRing`（`walletAddr in _machineWallets && bnbAmount>0`，不挂 smartBotEligible）
    - 16.10 `[T4d]` smart inflow 写点②（`vars.smartBotEligible===true && blockNumber!=null && ...`）
17. `[T4b/hooks]` `_activityEvents.push({ts,w,buy,bnb,bn,li})`、`_blkFlow`、`_actBlockTs`、`_walletFirstSeenTs`、`_noteFollowCrowd`、`_pruneActivityEvents(state, tick.timestamp)`（**prune 函数本体 T4a**）
18. `[T4e/T4d hooks + T4a 标量]` launch 窗推进（`_launchWindowAdvance`）、**`[T4a] state._circTokens += isBuy ? tokenAmount : -tokenAmount;`（JS L4141 原位置；提前写 `_circTokens` 单行；不依赖后续 T4e 写点）**、bundle 事件、买单表 `_buyAmountsAll`、`_blockBuyAgg`、`_blockBuyWalletsAll`、`_blockBuyBnbAll`、`_multiWalletBlockBuyers`、`_blockBuyWalletBnbAll`、`_smallBundle5*`、`_buyBlockTrack`、launch 钱包表、T443/T446 块、K 组卖侧、T147 等额簇、收尾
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
| 16 | `marketCap` | number BNB | `state.totalSupply > 0 && currentPriceBnb > 0 ? currentPriceBnb * state.totalSupply : 0` | `totalSupply`, `currentPriceBnb` | 读时 | 缺 supply 或现价→0（有证据零值）；**BNB 域**（T84）；未舍入 | supply=1e9, price=1e-8 → 10 | `_test_fourmeme_fa_factors`、`_test_mcap_bnb_domain`（A–E 行为通过；**F3 源码锁基线红** `peakLines.length 3 !== 1`，重放只取 A–E，跳过 F 段源码断言） |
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
| 28 | `freshWalletHoldPct` | number % \| null | `_freshProfilesInjected ? (state._allHoldTokens > 0 ? parseFloat(((state._freshHoldTokens / state._allHoldTokens)*100).toFixed(2)) : 0) : null` | `_allHoldTokens`,`_freshHoldTokens`, 模块级 `_freshWalletWinrates/_freshProfilesInjected` | **钱包段** tokenAmount>0 时增量更新两累计（`Math.max(0,cur)-Math.max(0,prev)`）；`_isFreshWallet(walletAddr)` 决定是否加 fresh | 未注入→**null**；已注入但无正持仓→0；注入空 map→所有钱包 fresh；**`_isFreshWallet` 用原始 walletAddr（未 lowercase）查小写键 map**：大写地址被当 fresh（按 JS 保留，fixture 必须经 `sender_address` 原样传递、Rust 不得顺手归一）；未注入 `setFreshWalletProfiles(null)` 也清空并置 injected=true（全 fresh）；`Number(w)\|\|0`；`_isFreshWallet` 空/null 钱包返 false | 注入 `{ '0xabc':0.5 }` + 钱包 `0xABC` 买 → fresh=100；小写 `0xabc` 买 → 0 | `_test_fresh_wallet_hold.cjs` A–D（**E1 源码锁基线红**，行为 A–D 11 过；重放 A–D 跳过 E）、`_test_fourmeme_fa_factors`、`_test_fa_wallet_denomination`；`fa-t4a-holders-001` |
| 29 | `holders` | integer | `state.holderCount` | `holderCount` | 钱包段 net 跨 0 边界 ±1（仅 `tokenAmount>0`） | wallet 键 raw sender\|\|trader；净持仓 ≤0 不计；零 tokenAmount 不变；defer 价格段滞后 | 买 100 两钱包 → 2；卖光一个 → 1 | `_test_fourmeme_fa_factors`、`_test_holders_ex_dust` A/B/C、`_test_fa_deferred_wallet_feeding` [2]/[4] |
| 30 | `holdersExDust` | integer | `state.holderCountExDust` | `holderCountExDust`, `_holderDustTokens`, `holderDustBnb` | 钱包段跨尘门 `_d` 边界 ±1；**首可靠价**到达时固化 `_d = holderDustBnb / priceBnb` 并全 map 重扫 `net > _d` | 无可靠价/`holderDustBnb<=0`：`_d=0` → 与 holders 同（fail-open）；`holderDustBnb` 默认 0.015；固化只发生一次（`_relFirstPriceBnb===0` 分支）；严格 `>`；**重扫在价格段（可能早于 defer wallet 段）**，之后钱包段按新 `_d` 增量 | 10 钱包各 0.0015B + 1 大钱包：holders=11，exDust=1（首价下 T 门） | `_test_holders_ex_dust` A–I；`_test_fourmeme_fa_factors` |
| 31 | `holdersExSybil` | integer | `sybilRosterActive ? state.holderCount - _sybilClusterHolderN : state.holderCount`；`sybilRosterActive = _sybilClusterWallets && size>0`；`_sybilClusterHolderN` = `_walletNetTokens` 中 `v>0 && sybilSet.has(addr.toLowerCase())` 的条数 | `holderCount`, `_walletNetTokens`, 模块级 `_sybilClusterWallets`（小写 Set） | 读时计算（完整路径；`_SYBIL_FACTOR_KEYS` 任一请求时；**2026-12-24 T4d 复验补注：`opts.neededKeys` 路径未请求任一 sybil 键时 `_needSybil=false` 不扣减，直接输出 holderCount；完整/无 neededKeys 路径恒算**） | roster null/空→原 holderCount（不扣）；roster 非空→扣簇内正净钱包数（按 `addr.toLowerCase()` 匹配，raw 键大小写不敏感匹配）；**不在 subset fast list**（请求它回落完整路径） | 3 holders 中 2 个小写地址在 sybil Set → 1 | `_test_sybil_cluster_factor.cjs`（31 过）；`_test_fourmeme_fa_factors` |
| 32 | `graduationProgress` | number \| null | `platform ∈ {'flap','gang'} ? _graduationFundsProgress(state) : (totalSupply>0 && _relPriceBnb>0 ? (_relPriceBnb*totalSupply)/fp.graduationAnchorBnb : null)`；`_graduationFundsProgress = threshold>0 ? poolInflowBnb/threshold : null`；`threshold`: gang=`graduationThresholdBnb ?? 15`，其他=`_gradFundsThresholds.get(quoteToken)` 若 `!=null && >0`，否则 `fp.graduationFundsBnb` | `platform`, `poolInflowBnb`, `_relPriceBnb`, `totalSupply`, `graduationThresholdBnb`, `_gradFundsThresholds`, `quoteToken`, fp 三项 | 价格段累 `poolInflowBnb`（flap 0.98/1.0204；gang 1.0/1.0）与 `_relPriceBnb`；`noteGraduation` 学 flap 阈值；读时 | 系统时钟无关；four.meme 缺 supply/可靠价→null；`graduationAnchorBnb` 未做 >0 保护（配置 0 → 正数/0=Infinity，见 §12 Q4 严格复刻）；**未舍入**；platform='' / null / 未知走 four.meme 分支；gang branch 仅数据驱动不删（§12 Q7 已定保留） | fourmeme: `_rel=1e-8,supply=1e9` → 10/72≈0.1389；flap: buy 10 → pool 9.8 / 15.998… | `_test_graduation_sell_and_anchor` A/B；`_test_gang_graduation_progress` A–E |
| 33 | `tweetAuthorType` | integer | 恒 `0` | — | 读时 | 叙事已解耦；无条件输出 0（不得 null） | 任意 → 0 | 仅非 FA 测试提及（P1 风险） |
| 34 | `dataCollectionRound` | integer | `state.dataCollectionRound` | `dataCollectionRound`（初 1） | 构造初始 1；FA 无写点（外部若改 state 则读出） | 默认 1；无 null | 空 state → 1 | 仅非 FA 测试提及（P1 风险） |
| 35 | `buyCountRatioPct` | number % \| null | `state.tradeCount > 0 ? parseFloat((state.buyCount/state.tradeCount*100).toFixed(2)) : null` | 计数 | 读时 | 无交易→null（不是 0）；`toFixed(2)`+parseFloat；**在 subset fast list 之外**（非 subset 输出） | 1 buy 1 sell → 50；0 trade → null | `_test_fourmeme_fa_factors`（白名单） |
| 36 | `washWalletCount` | integer | `count of state._washDirs.values() where d.b && d.s`（`_need('washWalletCount') ? … : 0`，全量路径 _need 恒真） | `_washDirs: Map<wallet,{b,s}>` | 价格段（`!deferWallet`）或钱包段 defer 补跑：`bnbAmount >= 0.02 && walletAddr` 时置方向位；读时计数 | 仅单边（只买或只卖）不计；`>=` 0.02 入表；walletAddr 必须真值；defer 价格段滞后；`neededKeys` 不含时给 0（T4i）；不在 subset fast list | 同钱包买 0.02 + 卖 0.02 → 1；只买→0 | `_test_wash_wallet_arm` / `_test_fourmeme_fa_factors` |
| 37 | `sinceLaunchTrades` | integer | `state._totalTrades` | `_totalTrades` | **钱包段**每 tick `++`（`_applyWalletAggregation` 步 8；defer 时 applyWalletTick 才加） | 价格段 emit 时滞后一 tick；与 `tradeCount` 不同（后者价格段立即 +）；非买卖校验不受 walletAddr 影响；prune 后新 state 从 0 起 | defer price 段：tradeCount=1、sinceLaunchTrades=0；apply 后 both=1 | `_test_fa_deferred_wallet_feeding` [7]；`_test_fourmeme_fa_factors` |
| 38 | `tradesPerSecSinceLaunch` | number trades/s \| null | `tokenAgeSec > 0 ? parseFloat((state._totalTrades / tokenAgeSec).toFixed(4)) : null` | `_totalTrades`, `tokenAgeSec` | 读时 | `tokenAgeSec<=0`→null（负龄→null，因 `>0` 假）；`_totalTrades=0` 且龄>0→0；`parseFloat(toFixed(4))`；defer 价格段滞后 | 龄 2s、1 笔 → 0.5；龄 0 → null；neg age → null | `_test_fourmeme_fa_factors`；`_test_mm_*` 条件 |

### 7.3 舍入/数值语义（T4a 涉及）

> 精确算法与全部边界表以 **`docs/rust-migration/specs/richer-core/js-numeric.md`** 为准（§3.1 `Number→String`、§3.3 `parseFloat`、§3.5 比较/真值、§3.6 `toFixed`、§3.9 `Math.round`、§3.11 `Math.max/min`、§3.13 位运算；M1 必须先落 `richer_core::jsnum`）。

1. **`parseFloat(x.toFixed(n))`**：JS `Number.prototype.toFixed` 按**二进制精确值**（`m×2^e`）做十进制展开与**半入（ties away from zero / 正负对称进位，按 ES 规范）**，**不是** Rust `format!("{:.n}")` 的十进制最近/半偶。T4a 必须调用 `richer_core::jsnum::to_fixed`（字符串）+ `parse_float`（或 `to_fixed_to_f64`），并复用其 fixture 边界：`(1.005).toFixed(2)==="1.00"`、`(2.675).toFixed(2)==="2.67"`、`(1.5).toFixed(0)==="2"`、`(-1.5).toFixed(0)==="-2"`、`(-0).toFixed(2)==="0.00"`、`(Infinity).toFixed(2)==="Infinity"`、`(-Infinity).toFixed(2)==="-Infinity"`、`(NaN).toFixed(2)==="NaN"`（后三者 `parseFloat` 保持 ±Infinity/NaN）、`(1e21).toFixed(2)==="1e+21"`（|x|≥1e21 走 `number_to_string`）。T4a 使用点：`tradesPerSecSinceLaunch`（4）、`freshWalletHoldPct`（2）、`buyCountRatioPct`（2）；绝不得用 Rust `format!`/`f64::round()`。
2. **`Math.round`**：T4a 38 键未直接用，后续键使用；`jsnum::round` 按 JS 向 +∞ 取半（`Math.round(-0.5)===-0`、`Math.round(0.5)===1`、`Math.round(-1.5)===-1`、`Math.round(0.49999999999999994)===0`），不得用 `f64::round()`（向远离零）。
3. **`Object.assign` 默认值合并**：浅合并，**不校验类型**，`null`/`undefined`/字符串/NaN 可覆盖数值；之后的 JS 比较按 ToNumber/ToPrimitive 语义（如 `null >= 0` 为 true、`undefined > 0` false、字符串数字参与比较会转数）。**§12 Q4 已裁定严格复刻**：`FactorParams` 用保留 JS 值语义的类型（`f64` + 可选 `JsNumberLike`/`Value` 入口）或在比较层模拟；不得因 Rust 强类型拒绝/纠错非法值；fixture 输入 `$jsNumber`/`$jsUndefined`/null 锁定。随机 fixture 排除会产生非有限输出的配置组合（如 `graduationAnchorBnb=0`）或单独以 `$jsNumber` 编码。
4. **NaN/Infinity**：T4a 正常输入输出有限；`Math.max`/`Math.min` 保序（按 `jsnum` 规则；NaN 传播见 fixture）；`-0` 输出 JSON 按 JS `JSON.stringify` 为 `0`（若需区分用 `$jsNumber:"-0"` 编码）；非有限输出一律编码 `$jsNumber`，禁止裸 NaN/Infinity 入 JSON。
5. **Map/Set 顺序**：`_walletNetTokens` 迭代影响 `holdersExSybil`（计数，序无关）、`holderDustTokens` 重扫（计数，序无关）、`fresh`（累加顺序：钱包段到达序，**浮点加法顺序可能产生 uLP 尾差** → Rust 必须用保序 `IndexMap`；比较时浮点按 compare 容差，rounded 键按 toFixed 结果精确断言）。`_buyerAddresses`/`_sellerAddresses`/`uniqueTraders` 仅 size。
6. **`Math.max(0, _cur) - Math.max(0, _prev)`**：JS `Math.max(0, -0)` 返回 `+0`；按 `jsnum::max` 语义实现（或显式 `if v > 0.0 { v } else { 0.0 }`），避免 Rust `f64::max` 的 -0 差异。

### 7.4 `getFactorKeys` 的 23 个渐进键（T4c 补入）

`trendTotalReturn, trendRiseRatio, trendCV, trendRecentDownCount, trendRecentDownRatio, trendConsecutiveDowns, trendDrawdownFromWindowHigh, trendPriceUp, trendMedianUp, trendSlope, trendStrengthScore, holderTrendGrowthRatio, holderTrendRiseRatio, holderTrendCV, holderTrendRecentDecreaseCount, holderTrendRecentDecreaseRatio, holderTrendConsecutiveDecreases, holderTrendHolderCountUp, holderTrendMedianUp, holderTrendSlope, holderTrendStrengthScore, holderTrendSlopeExSniper, holderTrendRecent4RiseCount`

T4a：`getFactorKeys()` 必须并入这些（即使 T4c 尚未实现，先按 JS 显式列表加入——它们已在 JS L2417–2427 硬编码）。空实例（preFilter=null/feed off）T4a 结束时键集 = `{38 键} ∪ {23 键}` = **61 键**（JS 空实例实测 490 为其超集；preFilter 出窗时 23 键，§2.5）；最终 Rust 490 键与 sha 由 T4i 校验。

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

### 9.1 Schema（升级版；兼容 plan §7.1 + T1 §3.2 / T3 §13.0.1 编码协议）

`rust/fixtures/fa/t4a/<id>.json`（小 fixture 进 git；大历史 tick 流登记 `fixture-index.json` 并在 182 生成）。

**通用编码协议（与 T1 §3.2 完全一致，fixture loader / 编码器双向实现）**：

| 编码 | 含义 | 规则 |
|---|---|---|
| `{"$jsNumber":"NaN"\|"Infinity"\|"-Infinity"\|"-0"}` | 非有限/负零 | 解码为对应 JS/Rust 数值；其它串 schema 错；**输出侧非有限数必须编码，禁止裸 NaN/Infinity**；compare 把编码当普通对象比较（`-0` 与 `0` 编码串不同→不等；`NaN` 与 `NaN` 串相同→相等） |
| `{"$jsUndefined":true}` | JS `undefined` | 与缺键区分；用于 state 惰性字段/可选入参/期望值 |
| `{"$jsMap":[[k,v],...]}` | JS `Map` | 按插入序；k/v 递归解码；state 快照的 `_walletNetTokens/_washDirs/_buyerVolume` 等用此编码；key 为字符串（token/wallet 地址） |
| `{"$jsSet":[...]}` | JS `Set` | 按数组顺序构造；用于 `getFactorKeys`、`uniqueTraders/_buyerAddresses/_sellerAddresses/_devWallets` 快照、opts；**`getFactorKeys` 特例：期望集合按排序数组编码进 `$jsSet`（集合语义）**，Rust harness 同样排序后编码 |
| `{"$jsThrow":{"name":"Error"\|"TypeError","message":"<逐字>"}}` | 期望抛出/捕获的错误 | 输出侧 JS 捕获异常后产出；Rust 侧 `Err(e)` 编码同形；compare 逐字比较 `name`/`message`；**T4a 只对确定性错误比较逐字**（`applyWalletTick` 无 state 的文案；其它未知 V8 TypeError 标 `jsOnly`） |

- 输入 loaders：`heldTokens` 数组 → JS `Set`；`setFreshWalletProfiles.winrates` 为 `null` 或 `[[addr,winrate],...]` → JS `Map`（再调 setter）；`factParam`/tick 字段中的 `$jsNumber`/`$jsUndefined` 递归解码。
- 比较器 `compare.cjs`/`compare.rs` 只吃编码后的标准 JSON（无需扩展语义）。非浮点/结构/数组序/编码串逐位；标准 JSON 浮点 `abs/rel ≤ 1e-9`（**包括 defer 乱序与直推的浮点对比——不承诺 `Object.is` 跨累加序**）；安全整数精确；缺失键 ≠ `null`；期望抛错统一 `expect[id]={"$jsThrow":{...}}`（或 `expected.throw` 字段经 loader 归一为 `$jsThrow`）。

**顶层结构 + op 集合**：

```json
{
  "fixtureId": "fa-t4a-state-001",
  "slice": "M1-T4a",
  "schemaVersion": 1,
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
                 "famousBehavior": null, "machine": null, "cheatCrew": null }
  },
  "ops": [
    { "op": "newFa", "instance": "faA", "config": { "fourmemeWs": { "maxTrackedTokens": 300 } }, "clockNowMs": 1700000000000 },
    { "op": "newFa", "instance": "faB" },
    { "op": "useInstance", "instance": "faA" },
    { "op": "setPreFilter", "ranges": [{ "minAgeMinutes": 0, "maxAgeMinutes": 3 }] },
    { "op": "setFreshWalletProfiles", "winrates": [["0xabc", 0]] },
    { "op": "setSybilClustersForTest", "wallets": ["0xaaa"] },
    { "op": "registerToken", "token": "0xt", "info": { "createdAtMs": 1699999940000, "totalSupply": 1000000000, "platform": "fourmeme", "creatorAddress": "0xdev", "launchPriceBnb": 4.5e-9 }, "expectId": "r1" },
    { "op": "processTick", "instance": "faA", "tick": { "…": "…" }, "opts": { "emitFactors": true, "deferWallet": false }, "expectId": "pt1" },
    { "op": "applyWalletTick", "tick": { "…": "…" }, "opts": { "emitFactors": true }, "expectId": "wt1" },
    { "op": "noteGraduation", "token": "0xt", "fundsBnb": 15.99, "quoteToken": null },
    { "op": "pruneStaleTokens", "maxAgeMs": 1800000, "heldTokens": [], "nowMs": 1700000000000, "expectId": "pr1" },
    { "op": "buildFactorMap", "instance": "faA", "token": "0xt", "now": 1700000000000, "expectId": "snap-1" },
    { "op": "buildTriggerFactorMap", "token": "0xt", "now": 1700000000000, "neededKeys": null, "expectId": "trig-1" },
    { "op": "getTokenState", "token": "0xt", "expectId": "st-1" },
    { "op": "getInstanceState", "instance": "faA", "expectId": "inst-1" },
    { "op": "getStats", "expectId": "stats-1" },
    { "op": "getPreFilterSkipped", "expectId": "pf-1" },
    { "op": "getFactorKeys", "now": 1700000000000, "expectId": "keys-1" }
  ],
  "expect": {
    "r1": { "$jsUndefined": true },
    "pt1": { "factors": { "…": "…" }, "priceAccepted": true, "priceOutlier": false },
    "snap-1": { "…38 键 + 已实现键…": "…" },
    "st-1": { "…state 白名单快照…": "…" },
    "stats-1": { "ticksProcessed": 1, "pricesAccepted": 1, "pricesRejectedOutlier": 0, "factorsEmitted": 2, "tokensRegistered": 1, "prunedTokens": 0, "trackedTokens": 1 },
    "keys-1": { "$jsSet": ["…sorted 61 keys…"] },
    "events": [
      { "instance": "faA", "name": "factorsUpdated", "tokenAddress": "0xt", "tick": { "…全字段…": "…" }, "factors": { "…全量…": "…" } }
    ]
  }
}
```

**op 语义与返回捕获**：

- 所有 op 支持 `"instance": "<name>"`（缺省=当前 active instance；初始默认 `"default"` 由顶层 `config`/`clock` 构造）；`newFa` 创建新实例（**实例级 Map 独立**，默认共享同一 fixture `SharedFaState`，可复现 JS 进程级单例）；`useInstance` 切换 active；`resetShared` 清 `SharedFaState` 到 default；`resetInstance` 重建当前实例空状态？不需要，用 `newFa`。
- `"expectId"`：捕获该 op 的返回值（已编码）写入 `expect[expectId]`；void op 返回 `$jsUndefined`；抛错 op 的 expect 值为 `{"$jsThrow":{...}}`。无 `expectId` 的 op 返回值忽略（仍跑副作用）。
- `processTick` / `applyWalletTick` 返回按 §2.2/§2.3 完整捕获（含 `null`、`{factors, priceAccepted, priceOutlier}`）；`applyWalletTick` 缺 state 抛错用 `$jsThrow`。
- `events`（可选顶层数组）：按发生序记录每实例每次 emit：`{instance, name:"factorsUpdated", tokenAddress, tick:<§2.2 tick 全字段>, factors:<该次 emit 的完整 factors 对象或 null>}`；**比较全量 `factors` + `tick` 全字段 + 顺序**；`tokenState` 不入序列化（§12 Q9 裁定）；`emitFactors=false` 时该 fixture 的 `events` 必须为空数组/省略。两段 defer 的同一 tick 期望两条事件（价格版 factors 滞后、wallet 版更新）。
- `buildFactorMap`：`{token, now, expectId}` → factors 或 `null`（无 state）。
- `buildTriggerFactorMap`：`{token, now, neededKeys, expectId}`；`neededKeys` 缺省/`null` → 与 `buildFactorMap` 等值（T4a 用例）；数组/`[]` → `slice:"M1-T4i"`（不进 T4a 运行集）；无 state → `null`。
- `getFactorKeys`：`{now?, expectId}` → `{"$jsSet":[sorted keys]}`；见 §2.5 副作用；T4a 需同时断言 `getPreFilterSkipped`（prefilter 用例）与 `getInstanceState`。
- `getStats` / `getPreFilterSkipped` / `getPreFilter` / `shouldSkipTickBuild` / `getTrackedTokens`：返回对应值；`getTrackedTokens` 返回插入序数组。
- `getTokenState`：`{token, fields?: [...], expectId}` → 白名单快照（未传 fields 返回默认白名单；Map/Set/undefined 编码）；默认白名单至少覆盖：
  `tokenAddress, registered, createdAtMs, totalSupply, name, symbol, creatorAddress, createTxHash, _devSelfBuyTokens, _devWallets, platform, graduated, quoteToken, launchPriceBnb, _launchFitTicks, poolInflowBnb, graduationThresholdBnb, firstTickAt, firstBlockNumber, lastTickAt, tickCount, firstPriceBnb, currentPriceBnb, highestPriceBnb, highestPriceAt, lastPriceAt, lastImpliedBnbUsd, lastFundsBnb, lastOffers, _recentPrices, tradeCount, buyCount, sellCount, totalBuyBnb, totalSellBnb, totalBuyTokens, totalSellTokens, uniqueTraders, _walletNetTokens, _washDirs, holderCount, _holderDustTokens, holderCountExDust, _totalTrades, _buyerAddresses, _buyerVolume, _sellerAddresses, _sellerVolume, _allHoldTokens, _freshHoldTokens, _tradedBlockPrices, _tradedBlockCount, _circTokens, _relPriceBnb, _relFirstPriceBnb, _firstBuyPriceBnb, _firstTradeAtMs, _minRelPriceBnb, _relHighestPriceBnb, _relHighestAt, _firstBuyAt, _firstBlockBuyBnb, _firstBlockBuyTokens, _firstBlockBuyBnbAmount, _firstBlockLastRelPriceBnb, _recentCumBnb, _recentCumStartTs, _rtArrivalSeq, _bcRing, _bcArm, _lastChainBlock, _lastChainLogIdx, dataCollectionRound`
  （JS 未写字段如惰性 `_recentCumBnb/_recentCumStartTs/_rtArrivalSeq/_bcRing/_bcArm` 在快照中编码 `$jsUndefined`；`_allHoldTokens/_freshHoldTokens` 初始 undefined 编码 `$jsUndefined`（首次钱包段后为数字））。
- `getInstanceState`：`{expectId}` → 实例级观察白名单（非 38 键状态）：`{stats, trackedTokens, preFilter, preFilterSkipped, lifetimeVolumes:{"$jsMap":...}, tradedBlockChainsByToken:{"$jsMap":...}, tradedBlockCountsByToken:{"$jsMap":...}, gradFundsThresholds:[[key|null, value]...], flapP0Cache: null|{"$jsMap":...}, bcRingEnabled, substantialTickBnb, maxTrackedTokens}`。
- `patchTokenState`：`{token, fields:{...}}`——对 state 白名单字段按解码值赋值（`Object.assign` 语义；用于复现 `_test_graduation_sell_and_anchor` 的 seededState 等；`_positions` 不在 T4a patch 白名单，持仓用例归 T4f）。
- 配置/注入 ops：`setPreFilter`（`ranges` null/对象/数组，按 §8.1 解码）、`getPreFilter`、`setSubstantialTickBnb`、`setBurstCrewRingEnabled`、`setMarketFeedEnabled`（静态/模块级）、`setFreshWalletProfiles`、`setLaunchPriceBnb`、`noteGraduation`、`pruneStaleTokens`（`heldTokens` 数组→Set）、名单 `set*ForTest`（`wallets`/`groups` 参数，纯 null/数组/Map 编码；undefined TypeError 用例 `jsOnly`）。
- 文件缓存：`flapP0CachePath` 支持占位符 `"__TMP__/p0.cache"`，loader 替换为该 fixture 独立临时目录；op `readCacheFile` / expect 捕获文件文本可选；`_loadFlapP0Cache` 可用预置文件 op `writeCacheFile`（注入原始文本以测非法行/ENOENT/写失败）。
- 多实例：`newFa` 可指定 `config`（覆盖默认）、`clockNowMs`；两实例 default 共享 `SharedFaState`（fresh/sybil/override/名单），实例级 Map（`_lifetimeVolumes` 等）天然隔离；fixture 用 `fa-t4a-multi-instance-001` 断言隔离与共享两部分。

- 缺失键 vs `null`：T4a 38 键在完整 `_buildFactorMap` 输出中**全部存在**；期望值不得丢键；`getStats` 中动态键 `chainLateTicks`/`walletDeferredApplied` 未出现时**缺键**（Rust `skip_serializing_if` 一致）。

### 9.2 必含 fixture 清单

| fixture id | 场景 | 关键断言 / 覆盖键 |
|---|---|---|
| `fa-t4a-default-001` | 仅 `registerToken`（createdAtMs=T0）后 `buildFactorMap(now=T0+60000)`（无 tick） | 38 键空态默认：`platform=null, age=1, tokenAgeSec=60, sinceFirstTradeSec=null, currentPrice=0, currentPriceBnb=0, firstPrice=0, firstPriceBnb=0, highestPrice=0, highestPriceTimestamp=null, drawdownFromHighest=0, earlyReturn=0, riseSpeed=0, collectionPrice=0, launchPrice=0, marketCap=0, fdv=0, txVolumeU24h=0, tvl=0, tradeCount=0, buyCount=0, sellCount=0, uniqueTraderCount=0, buyVolumeBnb=0, buyWallets=0, lifetimeBuyVolumeBnb=0, lifetimeTradeVolumeBnb=0, freshWalletHoldPct=null, holders=0, holdersExDust=0, holdersExSybil=0, graduationProgress=null, tweetAuthorType=0, dataCollectionRound=1, buyCountRatioPct=null, washWalletCount=0, sinceLaunchTrades=0, tradesPerSecSinceLaunch=0`（**停用投影默认值集中锁**；无 state build 返回 `null` 另用例） |
| `fa-t4a-basic-001` | 注册→多 tick 买卖混排（价格/ USD/资金/outlier/chainLate）→各检查点 build | 38 键正常路径；`marketCap/fdv`、`firstPrice*/collectionPrice/launchPrice`、`highest*`、`drawdown`、`earlyReturn/riseSpeed`、`txVolumeU24h/tvl`；**op 返回捕获 `{factors, priceAccepted, priceOutlier}`**；`getInstanceState.stats` |
| `fa-t4a-defer-001` | `processTick(deferWallet:true)` + 乱序 `applyWalletTick`（逆序/奇偶交错）+ 同序直推对照 | 两段双 emit 形状（events 两条：价格版 `holders=0`、`buyWallets=0`、`sinceLaunchTrades=0`、`tradesPerSecSinceLaunch=0`、`washWalletCount=0` 滞后；wallet 版补齐）；乱序与直推终态：**整数/布尔/集合/状态逐位一致；浮点按 compare 容差（≤1e-9），不承诺 `Object.is` 跨累加序**；`freshWalletHoldPct`（toFixed(2) 后）精确断言 |
| `fa-t4a-chainlate-001` | 迟到旧块/同 (block,li)/缺 block 或缺 li；outlier 边界 1000× 恰等/超 | `currentPriceBnb/firstPriceBnb/highestPriceBnb` 不进迟到与 outlier；流量/计数/lifetime 照计；`chainLateTicks` 动态键（首次后出现）；`lastImpliedBnbUsd` 被 outlier 行刷新（按 JS）；`lastTickAt` 不回拨 |
| `fa-t4a-identity-001` | createdAtMs 缺省（注入钟）/迟到 register 更早覆盖/重复 register（tokensRegistered++）/totalSupply/creator/createTxHash/platform 覆盖/quoteToken 小写/tick platform 回填/launchPriceBnb write-once/graduationThreshold set-once | 38 键 + `getTokenState`（`createTxHash/creatorAddress/_devWallets/totalSupply/launchPriceBnb/graduationThresholdBnb/platform/quoteToken/registered/createdAtMs`） |
| `fa-t4a-holders-001` | 跨 0、tokenAmount=0、卖剩渣、首可靠价冻结重扫、`holderDustBnb` 覆盖（0/0.015/NaN）、无可靠价退化、defer 乱序、fresh 注入三态（未注入/空 map/winrate 0/0.5/大小写） | `holders/holdersExDust/freshWalletHoldPct`；`getTokenState` 观察 `_walletNetTokens/_holderDustTokens/_allHoldTokens/_freshHoldTokens` |
| `fa-t4a-sybil-001` | sybil roster null / 空 / 非空（正负净、大小写键） | `holdersExSybil` 三态（含 `setSybilClustersForTest`/`resetShared`） |
| `fa-t4a-wash-001` | 单边/双边、`bnbAmount=0.019999`/`0.02`、direct vs defer、walletAddr null | `washWalletCount` 边界与两阶段；`getTokenState._washDirs`（`$jsMap`） |
| `fa-t4a-accum-001` | 买卖混排 `lifetime*`；prune 后复流（register 重挂块链/`_lifetimeVolumes` 留存）；**`newFa` 双实例隔离（同 `SharedFaState`）**；`tradeCount` vs `_totalTrades` 两阶段；`buyCountRatioPct`；`tradesPerSecSinceLaunch`（龄 0/负龄）；`_circTokens` 累加 | 键 20–22,24–27,35,37–38；`getInstanceState.lifetimeVolumes/tradedBlockChainsByToken/tradedBlockCountsByToken`；`getTokenState._tradedBlockPrices/_tradedBlockCount/_circTokens` |
| `fa-t4a-grad-001` | fourmeme 72 路径（有无可靠价/无 supply）；flap 0.98/1.0204 累积；quote 盘 `noteGraduation` 学习阈值 write-once（null/多 quote）；gang 阈值 `??15`；platform 从 tick 回填；`noteGraduation` 非 flap 不学（缺失 state/funds=null/0/负） | `graduationProgress`、`platform`、`getTokenState.graduated/_grad?`（状态）；`getInstanceState.gradFundsThresholds`（entries） |
| `fa-t4a-p0-001` | flap 35 笔可靠 tick 拟合并逐位比对；`ignoreLaunchPriceBnb=true`；`_perTokenLaunch`（真实 P₀ 优先/0 回落常量/未知平台 null）；**`_fitFlapP0` 指纹/缓存命中/未命中同值**（文件：`__TMP__` 路径，首跑写 1 行、第二实例/重复命中不重写、`Object.is(p0)`、非法行解析） | `getTokenState.launchPriceBnb/_launchFitTicks`、`getInstanceState.flapP0Cache`；指纹 sha1/p0 位级见 §3.5.5 |
| `fa-t4a-p0-cache-001` | `flapP0CachePath=null` 直算；预置缓存文件非法行（len<43、`line[40]!=' '`、非有限/≤0/`0x10`/` 1`）；ENOENT 静默；mkdir/写失败只 warn；重复 hash 后者覆盖；行文本精确 `${hash} ${p0}\n` | `getInstanceState.flapP0Cache` 与返回 p0；文件文本（通过 `readCacheFile` op 捕获） |
| `fa-t4a-prefilter-001` | ranges 单/多区间并集、缺省下界 -∞、边界恰等（`age=min/max` 不跳）、`null`/`[]` 清除、`NaN` 界、`shouldSkipTickBuild` 与 build 同结果同计数、build 返回 `null` | 38 键出窗/不出窗；`preFilterSkipped`；**不含持仓豁免**（`_positions` 注入/`setBuyState` 属 T4f，持仓豁免用例 `fa-t4f-prefilter-pos-001` 归 T4f；T4a 仅验证空 `_positions` 语义） |
| `fa-t4a-prune-001` | 超龄严格 `>`/边界恰等不删、heldTokens 保护、`_maxTrackedTokens` 容量最久未动淘汰（保护集占满不越删、并列保持 Map 插入序）、`nowMs` 虚拟时钟、prune 后 processTick 自建 state、复流 register 重挂 `_tradedBlockPrices/_tradedBlockCount` | 返回 pruned 数、`getStats.prunedTokens/trackedTokens`、`lifetime*` 跨 prune、`getTokenState._tradedBlockPrices` 引用/计数、`getInstanceState` 映射 |
| `fa-t4a-keys-001` | **空实例**（无 preFilter、market feed off）`getFactorKeys()` | Rust T4a 期望集合 **恰 61 键**（38 literal + 23 渐进键；排序数组 `$jsSet`），是 JS 空实例实测 490 键（sha `07d95b24…`）的子集；fixture 记录 JS 实测 490 与 sha；T4i 才断言 490 |
| `fa-t4a-keys-prefilter-001` | 实例先 `setPreFilter([{minAgeMinutes:5,maxAgeMinutes:10}])` 再 `getFactorKeys()`；以及区间含 0（`[-1,10]`）对照 | **JS 实测**：区间出窗 → 返回 **23 键**且 `preFilterSkipped` 0→1（探针 age≈0 出窗）；区间含 0 → 全量键（T4a Rust 61）/skipped 0。Rust 必须复刻跳过与计数（§2.5） |
| `fa-t4a-errors-001` | `applyWalletTick` 缺 state `$jsThrow`（逐字文案）；无效 token/timestamp 返回 null；`registerToken` 假值 no-op；`buildFactorMap` 无 state null；`applyWalletTick` 缺 state 不增 `walletDeferredApplied` | `$jsThrow`/return 捕获、`getStats` 键缺席 |
| `fa-t4a-emit-off-001` | `processTick`/`applyWalletTick` `emitFactors:false` | 返回 `factors=null`；events 0；`factorsEmitted` 不增；`ticksProcessed/priceAccepted` 正常；`_stats` 其余不变 |
| `fa-t4a-state-001` | `registerToken` 全字段规则逐项 + `getTrackedTokens`/`getTokenState`/`getInstanceState` 状态观察 + `patchTokenState` 种 `firstTickAt/_relFirstPriceBnb/_relPriceBnb/quoteToken` 复现 seededState | 状态白名单逐键（含 `launchPriceBnb/createTxHash/_tradedBlockPrices/_tradedBlockCount/_devWallets/graduationThresholdBnb`） |
| `fa-t4a-multi-instance-001` | `newFa faA/faB` 共享 `SharedFaState`（fresh/sybil 同值生效）、同票累计互不串扰（`_lifetimeVolumes`/块链/计数）；`resetShared` 后 fresh/sybil 恢复 | `getInstanceState` 两实例对比；`freshWalletHoldPct`/`holdersExSybil` 共享面 |
| `fa-t4a-trigger-facade-001` | `buildTriggerFactorMap(token, now, null)` 等价 `buildFactorMap`；无 state 返回 null；`neededKeys=[]`(数组) 用例标 `slice:"M1-T4i"` 不进 T4a 运行 | 返回等值；无 state null；`Some` 路径 T4i 才验收 |
| `fa-t4a-encode-001` | `$jsNumber`（NaN/±Infinity/-0）、`$jsUndefined`、`$jsSet`、`$jsMap`、`$jsThrow` 输入/输出编码；`getFactorKeys` 的 `$jsSet` 排序编码；`getTokenState` 惰性字段 `$jsUndefined` | 绑定 T1 §3.2；loader/编码器往返一致 |
| `fa-t4a-defer-order-001` | 随机流直推 vs 乱序 defer 终态（同输入） | 整数/集合/状态键逐位；浮点按 compare 容差；不依赖跨累加序 `Object.is` |
| `fa-t4a-random-001..N` | 确定性 PRNG 200–500 tick 流（种子写 fixture）：随机 direct/defer+钱包乱序、chainLate/重复 (block,li)、outlier 边界、0/负/缺字段、随机 dust、随机 `factorParams`（minPriceUpdateBnb/holderDustBnb/graduation*，**排除产生非有限输出的组合或单独 `$jsNumber` 编码**） | 每检查点 38 键全量对比；规则见 §9.3 |
| `fa-large-t4a-001..`（182） | 历史窗口 1–2 token 全量 tick（链上序 + 随机 wallet 回推） | 38 键每检查点；大文件不入 git，登记 `fixture-index.json` |

### 9.3 比较与完整性规则

- 运行 `node scripts/rust-parity/compare.cjs --js out-js.json --rust out-rust.json`（默认 abs/rel 1e-9）：输出为**编码后的标准 JSON**（`$jsNumber`/`$jsUndefined`/`$jsMap`/`$jsSet`/`$jsThrow` 按结构逐位比较；`$jsNumber` 编码串相等才相等，`-0`≠`0`，NaN==NaN 由串相等保证）；其它非浮点/结构/数组序逐位；标准浮点容差 ≤1e-9；缺失键 ≠ `null`。
- **额外精确断言**：对 `tradesPerSecSinceLaunch`、`freshWalletHoldPct`、`buyCountRatioPct`（经 `parseFloat(toFixed)` 的键）与所有整数字段做精确十进制/安全整数相等断言；对可构造精确二进制值的最小反例（如 `earlyReturn=50`、`drawdownFromHighest=-50`、`marketCap=10`）做位级 `Object.is` 断言；defer 乱序对比**不**用 `Object.is`。
- 完整性（每 fixture 或跑批）：38 键无缺失/无多余；`getStats` 动态键形状按 JS（`chainLateTicks`/`walletDeferredApplied` 未发生则缺键）；`events` 逐条完整（顺序/instance/tick/factors）；`getFactorKeys` 用例分别检查 T4a 61/23 键与 JS 实测 490/23 记录。
- 大历史流：从 182 的 `w1~w4` 选 1–2 个 token 的全量 tick（链上序 + 随机 wallet 回推序）录成 `fa-large-t4a-*.tick.json`；记录 182 路径+sha256 到 `docs/rust-migration/fixture-index.json`（不进 git）。
- 停用投影默认值：`fa-t4a-default-001` + 未注入 fresh/sybil 场景；不得因为「服务停用/名单未加载」删键或改成 0。
- 非有限输出：T4a 正常出参有限；异常配置产生 Infinity/NaN 的用例单列并以 `$jsNumber` 编码（§12 Q13）。

### 9.4 JS oracle 录制注意

- 固定 `Date.now`：`registerToken` 缺 `createdAtMs`、`buildFactorMap` 缺 `now`、`getFactorKeys` 探针、`pruneStaleTokens` 缺 `nowMs` 均默认 `Date.now`；录制时用 `clock.nowMs` 或 monkey-patch 固定（注意 `getFactorKeys` 内两次 `Date.now()` 都固定为同一值亦可，age≈0 判定一致）；Rust 侧全部显式传 `now_ms`（§12 Q3）。
- **`getFactorKeys` 录制**：必须分别在（a）空实例 preFilter=null/feed off、（b）preFilter `[{minAgeMinutes:5,maxAgeMinutes:10}]`、（c）区间含 0、（d）feed on（单独记录，T4g 对拍）下录制；同时记录调用前后 `_preFilterSkipped` 与 `_marketRegime.snapMinute/snap`（b/c 已在 §2.5 给实测；d 的 memo 写副作用记录在 T4g fixture）。
- 录制每个 op 返回值、`$jsThrow` 与 `events` 的完整 JSON；`undefined` 用 `$jsUndefined`；`-0`/NaN/±Inf 用 `$jsNumber`；Map/Set 用 `$jsMap`/`$jsSet`；不得用裸 `null` 冒充 undefined。
- `_test_fourmeme_fa_factors.cjs` 依赖 `git show 7cbbdee` 历史基线文件（仅 JS 原测试行为；Rust 不以该文件为输入）：本基线仓库内可跑（实测 42 过），但 T4a fixture 录制不得依赖历史 commit 文件，应固定当前基线 `093732b3` 输出并记录 sha。

---

## 10. Rust crate 文件结构建议（`richer-fa`）

```
rust/crates/richer-fa/
  Cargo.toml                 # 内部依赖仅 richer-core；外部依赖：serde、serde_json、indexmap、sha1（见下）
  src/
    lib.rs                   # 公开导出：FactorAggregator, FaConfig, FaTick, FactorMap, events, errors, constants
    config.rs                # FactorParams(56 defaults) + FaConfig + 合并规则
    state.rs                 # TokenState（§3.3 全字段 + §3.3.1 惰性字段）+ PositionState 占位 + InstanceState
    shared.rs                # SharedFaState / RosterSnapshots / FreshProfiles / Overrides（§3.2）+ reset_for_test
    types.rs                 # FactorMap（固定结构/保序 map）、ProcessOptions、ProcessResult、FactorsUpdatedEvent、FaTick
    lifecycle.rs             # new/register_token/get_token_state(_mut)/get_tracked_tokens/get_stats/note_graduation/prune_stale_tokens/set_launch_price_bnb/_per_token_launch/_graduation*/create_empty_state/§3.5 全部语义
    flap_p0.rs               # _fit_flap_p0 / _load_flap_p0_cache / flap_p0_fingerprint / sha1_hex_utf8 / 文件格式解析
    price_chain.rs           # _accept_price（含比较网络）、chainLate 判定、reliable 判定、价格追踪、_tradedBlockPrices 链、首块累计
    process_tick.rs          # processTick 骨架（§5 全序，T4a 写点 + 后续 hooks 槽位）
    wallet.rs                # apply_wallet_tick + _apply_wallet_aggregation T4a 子集（§6）+ hooks 槽位
    prune.rs                 # _pruneRecentTicks / _pruneActivityEvents / _pruneBundleEvents（§5.2）
    factor_map/
      mod.rs                 # build_factor_map / build_trigger_factor_map / get_factor_keys / preFilter 入口
      basic_t4a.rs           # 38 键计算（§7.2）
      subset.rs              # （T4i 占位）
    prefilter.rs             # set_pre_filter / should_skip_tick_build / 单一 age 谓词
    hooks.rs                 # 后续切片写点 trait/钩子（默认 no-op）
    jsnum.rs                 # 仅 `pub use richer_core::jsnum::*;` 薄 re-export（禁止另写一套）
    tests/                   # #[cfg(test)] 或 tests/；fixture 驱动测试
```

**Cargo 依赖口径（统一裁定）**：

- `richer-fa` 内部依赖：**仅 `richer-core`**（path 依赖；不依赖 config/supabase/strategy/analysis/engine/backtest）。
- 外部依赖：`serde`、`serde_json`（workspace 既有）、**`indexmap`**（保序 `IndexMap/IndexSet`，承载 JS Map/Set 插入序与浮点累加序，确定性纯算法）、**`sha1`**（或纯 Rust SHA-1 实现；仅用于 §3.5.5 指纹/缓存，输出小写 40 hex；版本在 workspace 锁定）。文件缓存只用 `std::fs`，**禁止 DB/网络/异步运行时/系统时钟 crates**。
- `richer-core` 依赖口径不变（`jsnum`/`launch_price` 零新依赖优先；若需 `libm`/`num-bigint`/`ryu` 另行 Lead 审批）；`indexmap`/`sha1` 不要求 core 引入（core 若需要可用标准 Vec/Map 或自实现）。

设计要点：

- **事件**：`process_tick` / `apply_wallet_tick` 接受 `&mut dyn FactorsUpdatedSink` 或返回 `Vec<FactorsUpdatedEvent>`（默认 sink 可收集测试 Vec）；事件名/字段与 JS 一致（tokenAddress/factors/tick）。**§12 Q9 裁定**：事件不序列化整份 `TokenState`；若上层需 tokenState，用回调借用 `&TokenState` 或只给 `tokenAddress/factors/tick`；fixtures 只比较序列化字段（factors 全量/tick 全字段）。
- **状态借用**：`SharedFaState` 以 `&mut` 或 `Arc<Mutex<…>>` 由 `FactorAggregator` 持有；生产 `new(config, shared)` 显式传入（复现 JS 进程级共享）；单测/fixture 每例新建或 `reset_for_test`。实例级 Map 与共享状态分开。
- **FactorMap 表示**：完整路径 490 键；T4a 可先 `IndexMap<String, FactorValue>` 或结构体；T4a 即应避免热路径动态分配/对象展开式复制（T4i 加性能/结构锁）。建议结构体 `FactorMap` + `to_json_map`（键序无关）；T4i 子集复用同一结构与谓词。
- **错误**：`FaError::WalletTickWithoutState { token }` 的 `name()="Error"`、`message()` 逐字 `[FA] applyWalletTick: token ${token} 无 state——价格段必须先行（processTick deferWallet）`；非法写接口（T4f 的 mark*）为 no-op；错误编码见 §9.1 `$jsThrow`。
- **时钟**：所有对外 API 显式 `now_ms: i64`（`register_token` 需 `created_at_ms: Option<i64>` + `now_ms`；`get_factor_keys(&mut self, now_ms)`；`GET/prune` 同）；`_create_empty_state` 接收 `fallback_now_ms`；**禁止 `SystemTime::now()`** 于库内（验收静态检查）。
- **JS 数值**：全部 `f64`；调用 `richer_core::jsnum`（`number_to_string`、`string_to_number`、`parse_float`、`to_fixed`、`round`、位运算等；见 `js-numeric.md` §2），不得手写近似或 Rust `Display`/`format!` 替代；整数计数可用 i64/u64 但转输出时与 JS 数值语义一致。
- **集合**：`indexmap::IndexMap/IndexSet` 用于 `_walletNetTokens`、`_washDirs`、`_buyerAddresses`、`_sellerAddresses`、`uniqueTraders`、`_states`、`_lifetimeVolumes`、`_gradFundsThresholds`、名单 Set 等（保持插入序）。

---

## 11. 验收清单（T4a）

1. `cargo test -p richer-fa` 全绿、零警告；**零 DB、零网络**（测试无任何网络/DB 访问）；P0 文件缓存测试用 `__TMP__` 临时目录（或 `flapP0CachePath=null`）。
2. 38 键全部在 `build_factor_map` 完整路径输出（空态与正常态均无缺失）；38 键清单 sha 复核 `241ae4193ef1fb1c104a6c97b99f105d0b265a8f433208b9add3af69ade605ba`。
   **`get_factor_keys` 契约**（§2.5/§12 Q2）：空实例（preFilter=null、feed off）Rust T4a **恰 61 键**（38 literal + 23 渐进键）`$jsSet` 排序数组；JS 空实例实测 **490 键**（sha `07d95b24…`）为超集；preFilter 出窗实例 Rust/JS 均 **23 键**且 `preFilterSkipped` +1；T4i 最终锁 Rust 490 与 sha。market feed on 的探针 memo 写副作用在 T4g 验收（T4a 记录）。
3. JS↔Rust 对拍：§9.2 全部 fixture `compare.cjs` PASS（编码协议 §9.1；非浮点逐位、浮点 ≤1e-9、rounded 键精确、缺失≠null、`events` 全量/顺序、`getTokenState`/`getInstanceState` 观察）；随机流覆盖 direct/defer/乱序/chainLate/outlier/零字段。
4. **现有 JS 行为 oracle 重放**（逐项注明基线红/源码锁处理）：
   - `_test_token_age_sec.cjs`（43 通过）A/B/C/E/I；F/G/H（页面/FactorBuilder）不属 T4a。
   - `_test_holders_ex_dust.cjs`（21 通过）A–I；J 段为 JS 源码锁，改 Rust 结构/行为断言，不照搬字符串匹配。
   - `_test_lifetime_volume_keys.cjs`（15 通过）A–C/E；D 源码锁改结构断言。
   - `_test_fa_wallet_denomination.cjs`（62 通过）A–D 与 defer 相关行为；E/F 为 collector/engine/页面源码锁。
   - `_test_fa_prefilter.cjs`（40 断言全过）B1–B6（**B3 持仓豁免依赖 `setBuyState` → 归 T4f**，T4a 重放不涉持仓的 B1/B2/B4/B5/B6；C 负 age 全重放）。
   - `_test_live_prefilter_parity.cjs`（24 通过）B1–B4/B6（processTick 无持仓段）+ C1/C2（applyWalletTick 无持仓出窗）；**B5/C3 持仓豁免归 T4f**（依赖 setBuyState）；D 源码锁改 Rust 断言。
   - `_test_fa_deferred_wallet_feeding.cjs`（49 通过）[1]–[7]；[8] collector 源码锁不重放。
   - `_test_graduation_sell_and_anchor.cjs`（47 通过）A/B（含 seededState 用 `patchTokenState` 复现）；C/E 引擎毕业卖归 M5。
   - `_test_gang_graduation_progress.cjs`（23 通过）A–E。
   - `_test_backtest_fa_prune.cjs`（55 通过）A–D、F1；E/H 引擎源码锁归 M2。
   - `_test_launch_price_p0.cjs`（13 过）C + 与 core `launch-price.md` fixture 联动（A/B 归 core）。
   - `_test_fresh_wallet_hold.cjs`：**行为 A–D 全过（11 通过）**；**E1 源码锁基线红**（`walletNetTokens` 与 `_allHoldTokens` 距离阈值因代码演进失效）→ 重放 A–D，跳过 E；A1–A6 数值、B/C 收敛/空画像、D 探针纳入。
   - `_test_mcap_bnb_domain.cjs`：**行为 A–E 全过（13 通过）**；**F3 源码锁基线红**（`peakLines.length 3 !== 1`）→ 重放 A–E（含 E1 键集探针），跳过 F 段源码断言。
   - `_test_sybil_cluster_factor.cjs`（31 过）全行为重放（holdersExSybil）。
   - `_test_wash_wallet_arm.cjs`（24 过）全行为重放（washWalletCount）。
   - `_test_fourmeme_fa_factors.cjs`（42 过）38 键断言/键集白名单；不依赖 `git show 7cbbdee` 历史文件。
   - `_test_circ_denominator_cap.cjs`：T4a 重放 `_circTokens` 累加/分母 helper 定义部分（§1.4）；top1/top2/bundle/even 键归 T4d/T4e。
   - 以上「基线红」仅源码锁型断言，行为断言全部通过；验收报告须写明重放范围与原因，不得把基线红计为 Rust 回归。
5. **生命周期精确单测**（§3.5）：`registerToken` 全字段规则/重复计数/重挂引用；`getTokenState` 可读写/`getTrackedTokens` 插入序；`_perTokenLaunch` 三分支；`setLaunchPriceBnb` write-once/非法 no-op；`_fitFlapP0` 指纹文本 + sha1 锚 + 命中/未命中 `Object.is` + 文件行 `${hash} ${p0}\n` + 写失败 warn；`_loadFlapP0Cache` 行长/空格/`Number` 规则/重复覆盖/ENOENT/空缓存；`noteGraduation` graduated 恒置/仅 flap 学习/write-once/null 键；`_graduationFunds*` gang/flap/fourmeme 分支；`pruneStaleTokens` 严格 `>`/保护集/容量稳定排序/并列/只删 `_states`/跨 prune 实例 Map 保留/复流 register 重挂。
6. 特殊边界：`toFixed`/`Math.round`/`Math.max(0,-0)`/`age` 负值/`tokenAgeSec` 负龄/`tradesPerSecSinceLaunch` 龄 0 或负 → null/`freshWalletHoldPct` 大小写 quirk/空 `setFreshWalletProfiles(null)` 全 fresh/`washWalletCount` 0.02 边界/`_acceptPrice` 1000× 恰等/`holdersExDust` 首可靠价固化重扫/`_tradedBlockPrices` 同块末价与 60→40 裁剪/`_circTokens` 累加。
7. 两阶段契约：`processTick(deferWallet=true)` 价格版 vs wallet 版 38 键分别对拍；两段双 emit（events 顺序/内容）；`emitFactors:false` 不构建不 emit；preFilter 出窗返回 null 不 emit + 计数；`shouldSkipTickBuild` 与 build 同点计数；`applyWalletTick` 缺 state 抛错文案/无效 tick 返回 null（且不增 `walletDeferredApplied`）。
8. `getFactorKeys`：空实例 61 键（T4a）/preFilter 出窗 23 键+`preFilterSkipped=1`/区间含 0 61 键+0（§9.2 两 fixture）；可复现结构断言。
9. 停用投影默认值：`fa-t4a-default-001` + 未注入 fresh/sybil 场景通过，不删键不改 0。
10. 性能/热路径：完整构建无对象展开式动态复制；T4i 前记录每 tick 基线；静态检查 ./生产代码无 `unwrap()`/`expect()`、无 `SystemTime::now()`/`std::time::SystemTime`、无 `f64::round()` 替代 `jsnum`（可 `grep`）；无 `format!("{:.` 用于数值输出。
11. 文档/台账：实现发现的新增古怪行为回填 §12/`divergence.json`；Lead 按 `crate-dependency-adjudication.md` §6 同步 `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/ledger.json` 与 `test-matrix.json`（本 spec 不改 JSON）。

---

## 12. OPEN-QUESTIONS 裁定（按 Lead 默认「严格逐位复刻 JS」全部落定，无悬空）

> 全部 16 项已按 Lead 默认裁定落定；实现不得留 `TODO`/待定分支。若实现中发现新的 JS 古怪行为，按同一默认（严格复刻）处理并追加到本表，只有会改变业务语义的修正才需升级用户。

| # | 问题 | 现状 JS 事实（含实测） | **裁定（严格逐位复刻）** |
|---|---|---|---|
| Q1 | 模块级名单/override/fresh 生命周期 | 进程级全局、跨 FA 实例共享、无统一 reset | 显式 `SharedFaState` 句柄：生产 `FactorAggregator::new(config, shared)` 共享同一句柄（跨实例共享）、实例级 Map 独立；fixture 每例新建或 `reset_for_test()`；不提供隐式全局。 |
| Q2 | `getFactorKeys()` 探针副作用/Date.now | 新建探针 state 调 `_buildFactorMap(probe, Date.now())`；**实测**：实例有 preFilter 且探针 age≈0 出窗 → 返回 23 键且 `_preFilterSkipped++`；market feed on 时 `_getMarketSnapshot` 写模块级 `snapMinute/snap`；探针不入 `_states`、不增 `_stats` | **复刻探针行为**：`get_factor_keys(&mut self, now_ms)` 走探针 state + 完整构建（复用 `_pre_filter`），出窗则 `_pre_filter_skipped += 1` 并仅返 23 键；不采用纯静态键表（若将来改用需登记 divergence）。market feed memo 写副作用由 T4g 的 `_getMarketSnapshot` 复刻（T4a fixture feed off）。T4a 空实例期望 61 键、preFilter 出窗 23 键（§2.5/§9.2）。 |
| Q3 | 时钟与缺省 `Date.now` | 多处默认墙钟 | Rust 所有 API 显式 `now_ms: i64`（`register_token` 带 `created_at_ms: Option<i64>`）；库内禁 `SystemTime::now()`；调用方/引擎提供 Clock；fixture 固定 `clock.nowMs`。 |
| Q4 | `factorParams` 非法/未知值 | `Object.assign` 浅合并无校验；`null` 覆盖数值；未知键保留；`graduationAnchorBnb=0` 除零；`holderDustBnb=NaN` 当 `>0` 假 | 不校验、不拒绝；保留 JS 值/比较/除零语义（支持 NaN/Inf/`null` 比较需在 config/比较层按 JS ToNumber 实现；typed 主路径 + `JsValue` 边界适配）；未知键忽略但合并不报错。 |
| Q5 | `info.platform` 覆盖语义 | 代码 `if (info.platform) state.platform = info.platform`（每次真值覆盖），注释写 write-once | 以代码为准（每次真值覆盖）；`registerToken` §3.5.1 已按此写；不改。 |
| Q6 | 名单加载器与数据边界 | 9 文件 loader（9 JSON；famous-copy 复用；sybil 合并 2 文件）+ 2 DB loader（smartBot/sniper）；11 名单槽位 | T4a 只落 11 槽位 + `set*ForTest`/`setFreshWalletProfiles` 注入面与默认 null/empty；T4d 落文件 loader（`std::fs`/config 注入）；DB loader 上移 config/engine；`smartmoney-accum.json` 路径按 loader `config/rosters/smartmoney-accum.json`；各名单 null/empty/schema 语义逐 loader 保留。 |
| Q7 | `platform='gang'` 分支 | Gate 0 不迁 gang 平台，但 FA 有数据驱动 gang 分支（系数 1.0、阈值 `??15`、常量 null 回落） | **保留数据驱动分支**（不删代码、不激活 gang 平台）；对拍/旧数据兼容；仅字符串域。 |
| Q8 | `buildTriggerFactorMap(neededKeys≠null)` T4a 边界 | `if (!neededKeys) 全量`；`[]` truthy→neededKeys 分支；子集/占位属 T4i | T4a 仅实现/验收 `neededKeys = None/JS null` 与门面、无 state null；`Some([])` 及以上由 T4i；T4a 可返回 `Unsupported` 错误但生产不得调用；JS falsy 边界（false/0/''）不在 Rust typed 输入接受，登记 divergence 说明。 |
| Q9 | 事件 `tokenState` 活引用 | `factorsUpdated` 载荷带内部 state；OnlineProfileBuilder（不迁）消费 | 事件不序列化整 state；回调可借用 `&TokenState` 或只给 `tokenAddress/factors/tick`；fixtures 比较 `tokenAddress/factors(全量)/tick(全字段)`，忽略 tokenState。 |
| Q10 | tick 字段 JS 非规范类型强转 | `Number(block_number/log_index)` 接受数字串；事件 log_index 原样；`trade_type≠'buy'` 按 sell；`timestamp=0` 拒 | Rust `FaTick` typed（`Option<i64>`/`f64`/`String`）；fixture 只喂规范数值；`timestamp=Some(0)` 必须按 JS 返回 None；字符串强转/`false`/`''` 等边界标 `jsOnly`/divergence，不在核心加弱类型。 |
| Q11 | 错误对比契约 | `applyWalletTick` 无 state 文案逐字 | 统一 `$jsThrow` `{name:"Error", message:<逐字>}`；Rust `FaError` 的 Display/message 逐字一致（含中文破折号原文）；其它可预期错误同规则，V8 未知 TypeError 标 `jsOnly`。 |
| Q12 | 惰性字段 `_allHoldTokens/_freshHoldTokens` 等 7 字段 | 字面量未列；`_allHoldTokens/_freshHoldTokens` 首次写先置 0，读点 `||0`；另 5 字段首次写前 undefined | `_allHoldTokens/_freshHoldTokens` 用 `Option<Option<f64>>`（初始 `None`→undefined，保留 null 态；2026-12-24 复验订正：全字段快照初始态 JS 为 `$jsUndefined`）；`_recentCumBnb: Option<f64>`、`_recentCumStartTs: Option<i64>`、`_rtArrivalSeq: Option<i64>`、`_bcRing: Option<Vec<...>>`、`_bcArm: Option<BcArm>` 保留 undefined 态编码 `$jsUndefined`（§3.3.1）。 |
| Q13 | 非有限输出编码 | 正常配置有限；异常配置可产 Infinity/NaN；compare 对裸 NaN 判不等、serde_json 不能存 | 正常 fixtures 只含有限/已编码输出；非有限一律 `$jsNumber` 编码（§9.1）；随机 fixture 排除除零配置或单独编码；不因此拒绝异常配置（Q4）。 |
| Q14 | `_loadFlapP0Cache` 文件格式/写入 | 追加 `${hash} ${p0}\n`；行解析 len≥43/`line[40]===' '`/`Number` 有限>0；ENOENT 静默/写失败 warn | T4a 直接实现文件缓存（`std::fs`，临时目录测试）+ `FlapP0Cache` 接缝；SHA-1 用 `sha1` crate 或纯 Rust 实现小写 hex；指纹/文本用 `richer_core::jsnum`；行解析按 `launch-price.md` §4.4。 |
| Q15 | `_acceptPrice` 比较网络 vs sort | 固定 3/4/5 元素比较网络；NaN 顺序依赖网络 | 逐字移植比较网络（不依赖 `sort_by` NaN 行为）并单测。 |
| Q16 | `registerToken` 复流重挂 chain 边界 | 仅 registerToken 重挂；prune 后直接 processTick 自建 state 不重挂，之后 registerToken 会用保存旧链覆盖新链 | 按 JS 逐字复刻（含该边界），fixture `fa-t4a-prune-001`/`fa-t4a-state-001` 记录；不顺手修。 |
| Q17 | `getFactorKeys` 纯键表 vs 探针（QA B4） | 实测 preFilter 时 23 键+skipped=1；feed on 写 memo | 同 Q2：严格复刻探针路径与副作用，**不得**实现成无副作用纯键表；`fa-t4a-keys-001` 限空实例、`fa-t4a-keys-prefilter-001` 锁 23/1。 |
| Q18 | 集合/浮点顺序与比较（QA B3.8） | defer 乱序钱包段累加序可能 uLP 尾差；Map/Set 插入序影响 | Rust 用 `indexmap` 保序；compare 浮点按容差（不承诺跨累加序 `Object.is`）；整数/布尔/集合/状态/rounded 键精确。 |
| Q19 | 首块/峰值/块链写点归属（QA B5 + T4b B2） | 见 §1.4/§5 | T4a 写 `_firstBuyAt/_firstBlockBuyBnb/_firstBlockBuyTokens/_firstBlockBuyBnbAmount/_firstBlockLastRelPriceBnb/_tradedBlockPrices/_tradedBlockCount/_circTokens` + prune 本体；**T4b 写 `_relPriceTrend` push/prune、`_max5s*`/`_max10s*`、动量纯函数、`_curBlock*/_prevBlockClose/_maxBlock*/_blockRiseRing/_blockCloseRing`、`_recentCum*`、quiet/burst/gap/活动环**；T4c 写 `_relHighestPriceBnb/_relHighestAt`（含 `_postPeak*` 清零信号）+ 回调族；T4g 写 `_postPeakBuy*` 累计；T4e 写 `_rtArrivalSeq` + 独立 `_blkCur*`（不写 T4b 块链）；T4f 写 `_bcRing`/`_bcArm`。 |
| Q20 | `_test_circ_denominator_cap` 与 `_prune*` plan 范围（QA B5.2） | plan §6 T4a 列 `_pruneRecentTicks/_pruneActivityEvents/_pruneBundleEvents` 与 circ 测试 | 三 prune helper 函数本体归 T4a（§5.2）；`_circTokens` 标量写入 T4a；`_test_circ_denominator_cap` 仅重放 `_circTokens`/分母 helper 部分，top1/top2/bundle/even 归 T4d/T4e（§1.4）。 |
| Q21 | 跨切片写点归属签字（QA T4b B2；对齐 T4b §1.3） | JS priceReliable 实测交错序 L2861→L2889 与块链 L3029–3087 | T4a 只保留 34.2 `_tradedBlockPrices` 与 prune 本体；T4b 实现 34.1a/34.2b–d/34.8；T4c 只读 `_relPriceTrend` 并实现 34.2e；T4e 用独立 `_blkCur` 不碰 T4b 块链。**待 Lead 签字并同步 plan/T4b/T4c/T4e spec**；T4e spec 落盘时签收。 |

---

## 13. 关联文件（绝对路径）

- 计划：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`
- 依赖裁定：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md`
- QA 报告（本轮）：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-T4a.md`
- QA 报告（T4b B2 修订依据）：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-T4b.md`
- QA 报告（前轮）：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-T1-T3.md`
- 目标 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`
- 前置 core specs（**已落盘**）：
  - `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-core/js-numeric.md`（§7.3 数值语义/`number_to_string`/`to_fixed`/`round` 的精确规则与 fixture）
  - `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-core/launch-price.md`（§3.4 `mulberry32`、§3.5 `fitFlapP0Bnb`、§4 `_fitFlapP0`/`_loadFlapP0Cache` 调用端缓存/指纹契约）
  - `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-core/fa-shared-constants.md`（routers / market-maker-types / act-stage / CHEAT_LEVEL_SCORES / sell-cap-lines / SELL_PASS_GATE_IDS / entry-small-sell-bundle）
  - `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-core/fa-pure-monitors.md`（burst-cooldown-exit / swings / mm-shape-monitor）
- 依赖 JS（M1 共享）：`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/launch-price.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/pre-check/aggregator-routers.js`
- 测试锚（T4a）：`/Users/nobody1/Desktop/Codes/richer-js/test/_test_token_age_sec.cjs`、`_test_holders_ex_dust.cjs`、`_test_lifetime_volume_keys.cjs`、`_test_fa_wallet_denomination.cjs`、`_test_fa_prefilter.cjs`、`_test_live_prefilter_parity.cjs`、`_test_fa_deferred_wallet_feeding.cjs`、`_test_graduation_sell_and_anchor.cjs`、`_test_gang_graduation_progress.cjs`、`_test_backtest_fa_prune.cjs`、`_test_launch_price_p0.cjs`、`_test_fourmeme_fa_factors.cjs`、`_test_fresh_wallet_hold.cjs`（A–D；E1 基线红）、`_test_mcap_bnb_domain.cjs`（A–E；F3 基线红）、`_test_sybil_cluster_factor.cjs`、`_test_wash_wallet_arm.cjs`、`_test_circ_denominator_cap.cjs`（部分）
- 台账同步清单：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md` §6（Lead/PM 执行，本 spec 不改 JSON）
