# richer-engine · M5 实盘执行层（Traders / Live Execution / External Market）规格

> 状态：初稿（rm-js-archaeologist，2026-12-24）——待 QA 预审 / Lead 裁定 OPEN-QUESTION
> 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；本 spec 目标 JS 路径相对基线 `git diff 093732b3..HEAD` 为空（2026-12-24 本地核对；HEAD `6c6d6700`、目标路径工作区干净）
> 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3（本模块不新增 pointType/判据/门臂；仅涉及 6 个停用服务因子键的默认投影，见 §7）
> 目标 crate：`richer-engine`（`ledger.json` 条目 `engine.traders`、`collector.external-market`；本 spec 另覆盖 `Main/Executor/Manual trade/Live restore` 等尚无独立 ledger 条目的关联面——见 §10 O-1）
> 对拍口径：`docs/rust-migration/README.md`、`specs/README.md`（非浮点逐位一致；浮点 abs/rel ≤ 1e-9；缺失 ≠ null；对象键序无关、数组顺序敏感）
>
> 基线红（见 §9.3）：3 个本模块相关测试在当前 HEAD 已是红（均与本次语义无冲突，属存量测试桩/源码锁过期），1 个 web 路由锁测试红；不把基线红算作本次实现回归。

---

## 0. 范围与文件清单

### 0.1 在范围内（本 spec 权威展开）

| 域 | JS 文件（行数） | 关键导出 / 入口 | 迁移判定 |
|---|---|---|---|
| 交易器接口/工厂 | `src/trading-engine/traders/ITrader.js` (86) / `TraderFactory.js` (168) / `index.js` (100) | 抽象接口、注册表单例、`createTrader` | **迁** |
| 交易器基类 | `src/trading-engine/traders/core/BaseTrader.js` (859) | `BaseTrader`（gas/nonce 守卫/decimals/余额差/预授权/回执） | **迁** |
| 交易器纯防线 | `src/trading-engine/traders/core/preTradeCheck.js` (75) | `assertMinOut` | **迁** |
| Nonce 分配器 | `src/trading-engine/traders/core/FastLegacyNonceManager.js` (116) | `FastLegacyNonceManager` | **迁** |
| four.meme 直连 | `src/trading-engine/traders/implementations/FourMemeDirectTrader.js` (1207) | `FourMemeDirectTrader` | **迁** |
| flap Portal | `src/trading-engine/traders/implementations/FlapPortalTrader.js` (982) | `FlapPortalTrader` | **迁** |
| PancakeSwap V2 | `src/trading-engine/traders/implementations/PancakeSwapV2Trader.js` (1538) | `PancakeSwapV2Trader`（引擎只用于毕业票外盘卖出） | **迁** |
| 外盘行情 | `src/collectors/external-market-watcher.js` (476) + `src/collectors/external-market/{chain-configs,swap-decoder,pool-discovery,ankr-ws-client}.js` (166/203/450/376) | `ExternalMarketWatcher` 及纯模块 | **迁**（active-surface `collector.external-market`） |
| 外盘回撤策略 | `src/trading-engine/core/external-trailing-exit.js` (68) | `evaluateExternalTrailingExit` | **迁** |
| 回执信号 | `src/trading-engine/core/TxSeenSignal.js` (76) | `TxSeenSignal` | **迁** |
| 延迟埋点 | `src/trading-engine/core/latency-trace.js` (242) | `latencyTrace` 单例 | **迁** |
| 实例锁 | `src/trading-engine/core/experiment-instance-lock.js` (152) | `acquireExperimentLock/releaseExperimentLock/lockDeniedMessage` | **迁** |
| 引擎 live 段 | `src/trading-engine/core/AbstractTradingEngine.js` (live 相关：L192-390, 864-1000, 1265-1320, 1408-1520) + `src/trading-engine/implementations/FourMemeWssTradingEngine.js`（L304-1260 启动、L1418-1914 live 初始化/对账、L4286-5210 买卖/粉尘、L5214-5600 手工队列、L5622-5965 毕业/外盘/PCS、L6000-6160 processSignal、L6242-6310 毕业告警、L6419-6703 持仓恢复）+ `FlapWssTradingEngine.js` (65) | live 钱包/交易器/防线/恢复/手工交易/外盘接线 | **迁**（本 spec 展开 live 面；非 live 策略/门层由其它 spec 覆盖） |
| 入口/钱包 | `main.js` live 分支与锁/停止（L44-120, 180-330）、`src/run-engine.js`（拒 live）、`src/utils/CryptoUtils.js`（AES-256-CBC+scrypt）、`src/web/services/ExecutorService.js`、`src/web/routes/executors.routes.js`、`src/web/routes/manual-trades.routes.js`、`src/web-server.js` `/api/live-wallets`（L609-634） | 单实例、钱包解密、执行器 CRUD、手工交易 API | **迁**（web 路由实现归 M6；本 spec 锁定 service/契约） |
| 默认关服务（判定） | `src/trading-engine/core/{GmgnPreBuyService,GmgnEntryCheckService,AccountHealthMonitor,ObservationSignalService}.js`（313/152/174/178） | 默认关；前三个 Gate 0 已确认不迁；Observation 待裁 | **见 §6/§7**（保留契约与停机/默认投影要求） |
| legacy pre-check（判定） | `src/trading-engine/pre-check/{PreBuyCheckService,EarlyParticipantCheckService,GmgnRiskCheckService,TokenHolder(holders/),...}.js`、`aggregator-routers.js`（核心常量已迁 `richer-core`） | 现役主包 0 legacy 腿；Gate 0 不迁 | **不迁**；本 spec 只给接口契约与启动边界 |
| 配置 | `config/default.json`（telegram L5-10、fourmemeWs.live L144-159、externalMarket L160-168、gmgnPreBuy L181-190、accountHealthCheck L233-242、gmgnEntryCheck L242-251、flapWs 对应段） | 实盘参数单一真相 | **迁**（`richer-config`） |

### 0.2 明确不迁（边界）

| 模块 | 依据 | Rust 处置 |
|---|---|---|
| `GangBawTrader.js` (525)、`GangWssTradingEngine.js` (94)、gang 平台 collector/分支 | active-surface「gang 平台已停止」；Gate 0 不迁 | 不迁；引擎启动遇 `platform='gang'` 建议 fail-fast（O-2） |
| `GmgnPreBuyService` / `GmgnEntryCheckService` / `AccountHealthMonitor` | Gate 0 确认默认关服务不迁（`config/default.json` 全 `enabled:false`；`gmgnPreBuy` 仅观测且 182 缺省 false；`accountHealthCheck`/`gmgnEntryCheck` 默认 false） | 不迁；保留 FA 因子键默认投影（§7）与可选观测字段缺失语义 |
| legacy preBuy/GMGN/叙事直调链（`PreBuyCheckService`、`EarlyParticipantCheckService`、`SameNameTokenService`、`StrongTraderPositionService`、`WalletClusterService`、`WalletLabelService`、`sniper-detector`、`GmgnRiskCheckService`、`GmgnWalletStatsService`、`NarrativeDirectCaller`、`SameNarrativeLeaderService`、`router-gate-state`、`preBuyCheckCondition`/`repeatBuyCheckCondition`/`gmgnCheckCondition` 评估段） | Gate 0 确认；现役主包 v185 22 买腿全 `signalGate`，与七个旧门字段互斥 fail-fast | 不迁；见 §6.4 接口契约（供 engine 启动边界与对拍默认值） |
| `aggregator-routers.js` | Gate 0 例外必须迁；`AGGREGATOR_ROUTER_ADDRS`（9 址）/`GMGN_ROUTER_ADDR` | 已落 `richer-core`（`fa-shared-constants` spec），本 spec 只引用 |
| 叙事分析 / Jev v1 / OPB 在线服务 / news-monitor / 历史 tmp 脚本 | active-surface Gate 0 | 不迁 |

### 0.3 与其他 spec 的边界

- `StrategyEngine`/`ConditionEvaluator`/`TickDebouncer`/`SellConfirmDebouncer`/`FpRetryTracker`/`BuySignalThrottle`/`platforms`：M1 `richer-core` / `richer-strategy` spec 已覆盖，本 spec 不重述；live 引擎调用它们做触发/去抖/节流。
- TPA/卖出门层/cheat/BP/FP：M3 `richer-analysis` spec；本 spec 仅锁定 live 执行层如何把门层结果写入 signal metadata / 门链五段 / 排队写。
- `PortfolioManager`：`src/portfolio/**` 保留迁移（Gate 0 裁定）；本 spec 只列 live 账本接口面（§4.9.7）。
- 采集器主体（fourmeme/flap collector、sender-resolver、wss-event-writer）：M4；本 spec 仅覆盖 live 引擎使用 `_onTickEmitted` → `TxSeenSignal.notify` 的契约与构造函数注入。

---

## 1. 总体架构与运行边界

### 1.1 实盘启动/停止路径（`main.js` + `AbstractTradingEngine` + `FourMemeWssTradingEngine`）

1. **入口**：live 只能 `node main.js start-experiment -e <id>`（`main.js L350-359`）；`src/run-engine.js L46-50` 对 `experiment.tradingMode === 'live' || experiment.trading_mode === 'live'` 抛
   `live 实验不能用 run-engine.js 启动（会被静默当作虚拟盘）。请用: node main.js start-experiment -e <id>`。
2. **单实例锁**（`main.js L109-113`）：`acquireExperimentLock(experimentId)` 在**任何 DB 状态改动之前**；被拒 → `process.exit(1)` 且不改实验状态（`err.code='EXPERIMENT_LOCK_HELD'`）。详见 §4.11.1。
3. **加载/状态**（`main.js L115-151`）：`ExperimentFactory.load(experimentId)`；非 `initializing` 状态除非 `--force`（改 `initializing`）否则报 `实验${reason}，不能启动。只有 initializing 状态的实验才能启动。使用 --force 强制重启。`。
4. **创建引擎**（`main.js L44-90`）：live + platform=`gang` → `GangWssTradingEngine`（不迁）；`flap` → `FlapWssTradingEngine({tradingMode:'live'})`；`fourmeme`（缺省）与 `both` → `FourMemeWssTradingEngine({tradingMode:'live'})`。
5. **initialize 顺序**（`AbstractTradingEngine.initialize L192-256`）：加载 experiment → `_resolveStrategyPack()` → `_updateComponentLoggers()` → `_initializeComponents()`（TokenPool、PortfolioManager、TelegramNotifier、Stats、`createPortfolio`）→ `_initializeDataSources()` → 状态 `STOPPED`/`_isStopped=true`。
6. **live 初始化在 `_initializeDataSources` 中的位置**（`FourMemeWssTradingEngine` L304-1210）：
   - `_applyWsConfig(_mergedWsConfig())` → debouncers；
   - PreBuyCheckService / NarrativeDirectCaller（**legacy，现役 no-op**；Rust 不迁，O-3）；
   - 可选服务构造（accountHealth / gmgnEntry / gmgnPreBuy / observationSignals / factorSellFilter 等，均默认关）；
   - TPA 内存缓冲初始化/预载（M3 已展开）；
   - `_createCollectors()` → `_initExternalMarketWatcher()`（L845-846）；
   - 策略引擎/FA preFilter（`faPreFilter !== false` 默认开；从买腿 `condition` AST 提取 `age` 区间并集 `setPreFilter`，`L918-970`）；
   - 交易金额/卡牌/止损/卖腿扫描配置；
   - **`if (this._isLive) await this._initializeLiveTrader();`**（L1167）；
   - **`await (this._isLive ? this._loadHoldingsLive() : this._loadHoldings());`**（L1174）；
   - 门链配置汇总行 `⛓ 门链配置 | ...`（L1181-1201）；
   - `🚀 事件循环已启动（...）` 日志（L1202-1205）。
   - `_runMainLoop`（L1668-1805）：启动 collectors → 外盘重试 interval（`retryIntervalMs`）→ 30s 组合快照 → 30min 统计 → 60s wss-down guard → live 60s latency stats → prune → 60s market regime → **live 5min `_syncHoldings`** → **2s `_consumeManualTrades`** → 持仓兜底扫描。
7. **start**（`AbstractTradingEngine.start L302-326`）：置 RUNNING → `updateStatus('running')` → `_runMainLoop()`（live 上非阻塞；WSS/interval 保活）。
8. **stop**：`main.js setupGracefulShutdown L256-320` SIGINT/SIGTERM → `VirtualTradingSystem.stop L282-330`：`await engine.stop()` → `releaseExperimentLock(experimentId)` → `ExperimentFactory.updateStatus(experimentId,'stopped')`。`FourMemeWssTradingEngine.stop L1914-...` 清 intervals、debouncers、**严格按 eventWriter → senderResolver → collectors 顺序**停采集、停外盘 watcher、清 FA/TPA/narrative/cheat/account/gmgn 状态、释放服务实例；之后 `AbstractTradingEngine.stop` 做最终快照/状态。锁释放失败/stop 异常时锁残留由 stale 检测自愈。

### 1.2 实盘状态对象（进程内；`FourMemeWssTradingEngine` L138-214）

| 字段 | 初值 | 语义 |
|---|---|---|
| `_isLive` | `tradingMode==='live'` | live 分支总开关；live 时启动 `latencyTrace.startEventLoopMonitor()` |
| `_trader` | null | 主 trader（单平台唯一；双平台=`_liveTraderMap` 首个=fourmeme） |
| `_liveTraderMap` | null → Map | per-platform trader（`fourmeme`/`flap`） |
| `_walletAddress` / `_walletSource` | null | 配置/执行器地址；来源 `executor:<name>` / `config` / `baw` |
| `_lastKnownBnbUsd` | 0 | BNB/USD 锚（collector 60s 刷优先，启动时 `_fetchBnbUsdOnce`） |
| `_sellCooldownUntil` | Map | token→untilTs 卖出冷却（失败 60s / 熔断 30min / 外部处置 30min） |
| `_sellFailStreak` | Map | token→连续卖失败数 |
| `_buyFailStreak` | Map | token→连续买失败数（只计发单后失败） |
| `_buyBlockedTokens` | Set | 买入熔断拉黑（内存态，重启丢） |
| `_pcsTrader` | null | 懒加载 PCS V2 trader（毕业票外盘卖） |
| `_externalMarketWatcher` / `_externalMarketEnabled` / `_externalDrawdownSellPct`(25) | null/false/25 | 外盘行情与回撤退出 |
| `_externalManagedTokens` | Set | 已交外盘接管的 token（抑制原内盘自动卖腿） |
| `_externalTrailingStates` | Map | token(lower)→`{peakPriceBnb,lastPriceBnb,drawdownPct,...}` |
| `_externalWatchInfo` / `_externalAlerted` | Map | 订阅参数 / 告警去重 |
| `_manualSellLocks` / `_manualBuyLocks` | Set | 手工停止卖出/禁止买入锁镜像（2s 全量重建） |
| `_buyingTokens` / `_sellingTokens` | Set | 买卖单飞互斥 |
| `_tokenCards` / `_roundLedger` / `_restoreAnchors` | Map | 卡账本 / 轮账本 / 重启恢复锚点 |
| `_txSeenSignal` | live && `txReceiptViaWss!==false` 时 `new TxSeenSignal()` | WSS 快速回执信号；virtual/backtest 恒 null |
| `_nativeBalancePrefetch` / `_nativeBalanceEpoch` | null / undefined | LAT-6 余额预取（entry `{tokenAddress,epoch,startedAt,promise}`） |
| `_tokenStatusWriteChains` / `_signalMetaWriteChains` / `_signalInsertWaits` / `_signalRowCache` | Map/Map/Map/Map | 状态写串行 / metadata 排队写 / 异步 signal 插入等待 / 信号行缓存（容量 1024） |
| `_intervals` | {} | 所有守护 interval |

---

## 2. 输入/输出契约与依赖注入面（Rust 设计前必须固定）

### 2.1 通用约定

- **金额/数量**：链上原始量一律 base-unit `bigint`（18 位 decimal 假设，BSC 相关代币；`_assertDecimals18` fail-closed 锁定 18）。UI 数量=String/BigInt/Decimal；价格=USD/token（`signal.price`）或 BNB/token。
- **十进制语义**：
  - JS `Number` 运算处（价格比 `Number(cost)/Number(amount)`、`parseFloat`、`_manualTradePriceUsd` 的 `priceBnb * bnbUsd`、滑点百分比运算）**必须按 IEEE-754 f64 复刻**（对拍容差 1e-9 不适用于文本化后整数/字符串，需按 JS `Number.prototype.toString` 规则输出）。
  - `decimal.js` 默认精度 20（`preTradeCheck`、`FlapPortalTrader`、`FourMemeWssTradingEngine`、`external-trailing-exit`）；`external-market/swap-decoder.js` 用独立 `Decimal.clone({precision:60})`。Rust 需按对应精度/舍入（default ROUND_HALF_UP）复刻；链上同量可用 bigint 精确算。
  - 金额字符串：`ethers.formatEther/formatUnits(...,18)` 输出 JS 十进制短表示（尾部零裁剪）；`toFixed(n)` 固定小数位。
- **缺失 ≠ null**：`options.expectedTokenOut` 缺失（undefined）与显式 null 在 `assertMinOut` 同样 throw；`options.expectedNativeOut` 缺失或 null 均视为「无锚」；`options.quoteAddress/quoteToken` 缺失、空串、零地址视为未传（PCS）。对象 metadata 中「无该键」与 `null` 区分（如 `pointType` 无则不写键，`gmgnEntry` 键恒写默认值）。
- **时钟**：trader 与引擎内所有超时/冷却/回执轮询用注入 `Clock`（`now_ms`）/`sleep`；纯函数（`preTradeCheck`、`external-trailing-exit`）禁止内部取钟（tail exit 用 `opts.nowMs`）。测试可缩时（`txWaitTimeoutMs`、`fastReceiptPollMs`、`balanceSettleRetryMs`、`balanceSettlePollMs` 等为实例可写字段）。
- **日志**：Logger 标准三参形状 `logger.{info,warn,error}(experimentId, module, message)`；trader `setLogger(logger, experimentId)` 后行进入实验日志（`FourMemeDirectTrader` module=`FourMemeDirectTrader`、Flap=`FlapPortalTrader`、PCS=`PancakeSwapV2Trader`、引擎 module 名见各调用）。裸 console 回退仅测试/无 logger。

### 2.2 外部依赖注入（Rust trait 面，建议）

必须以 trait/接口隔离（便于零网络单测与 mock RPC 对拍），禁止在纯逻辑中直接发起网络：

```
trait ChainRpc {
  async fn get_chain_id / get_balance(addr) / get_code(addr)
  async fn call(to, data, block?) -> bytes            // ERC20/metadata/helper/quote staticCall
  async fn eth_call_raw(to, data)                      // 合约只读
  async fn get_fee_data() -> { gas_price: Option<U256>, max_fee.. }
  async fn estimate_gas(tx_req) -> U256
  async fn get_transaction_count(addr, block_tag) -> u64
  async fn broadcast_raw(raw_tx: bytes) -> TxHash
  async fn get_transaction(hash) -> Option<TxResponse>
  async fn get_transaction_receipt(hash) -> Option<Receipt>
  async fn wait_for_transaction(hash, confirmations, timeout_ms) -> Result<Receipt, WaitErr>
  async fn get_block_number() -> u64
}   // 生产实现建议：alloy Provider（HTTP/WS，同 ANKR 端点；legacy fee）——新外部依赖需 Lead 批（O-20）
trait Signer { address(); sign_legacy_tx(raw: LegacyTx) -> bytes }  // EOA；EIP-155 chainId=56, type=0
trait NonceSource { pending_nonce(addr) -> u64 }  // FastLegacyNonceManager 注入
trait WsSubscribe { subscribe(name, params); events; request(method,params,timeout) } // 外盘 AnkrWsClient
trait DbGateway { ... }        // experiments/executors/strategy_signals/trades/wss_events/experiment_tokens/manual_trade_requests/portfolio_snapshots
trait Clock { now_ms(); sleep_ms(ms); }   // 超时/重试/轮询/冷却
trait Logger { info/warn/error(experiment_id, module, message) }
trait AlertSink { send(title, body) }     // TelegramNotifier；缺省禁用
trait Crypto { encrypt/decrypt }          // AES-256-CBC + scryptSync 兼容 Node
```

- 并发要求：`Promise.all` 的独立链上读（见 Flap/FourMeme/引擎各节）必须**同时发起**（`_test_exec_parallel_rpc.cjs` 屏障测试证明实现按并发启动；Rust 用 `join!`/`try_join!` 发起，不因 transport batching 差异改变发起序）。
- 回执等待需要组合：`fast_path`（120ms 轮询 `get_transaction_receipt` ≤10s）+ 可选 `wss_seen_path`（`TxSeenSignal.waitFor(hash, timeoutMs)` 后 150ms 轮询 ≤10s）+ `wait_for_transaction(hash,1,timeoutMs)` 三者 `race`；取消/超时语义见 §4.8。
- 测试 mock RPC 要求：提供可脚本化 `ChainRpc`（按 selector 编码返回 `eth_call`、按调用序列返回非ce/余额、可控 `getFeeData`/`estimateGas`/`broadcastTransaction`/receipt），以及本地链/记录回放 fixture（§8.4）。

---

## 3. 交易器接口与工厂

### 3.1 `ITrader`（`ITrader.js L7-86`）

抽象方法（全部 `throw new Error('<name> method must be implemented')`；构造 `ITrader` 直接 `throw 'ITrader is an abstract class and cannot be instantiated directly'`）：
`setWallet(privateKey)`、`getNativeBalance()`、`checkLiquidity(tokenAddress, amountIn, forEstimate=false)`、`buyToken(tokenAddress, amountIn, options={})`、`sellToken(tokenAddress, amountIn, options={})`、`getTokenPrice(tokenAddress)`、`getInfo()`。

### 3.2 `TraderFactory` 与注册（`TraderFactory.js` + `index.js`）

- 单例 `TraderFactory`（L166）；`registeredTraders Map`，`registerTrader(type, TraderClass, defaultConfig)`：`type.toLowerCase()` 为键，`defaultConfig` 浅拷贝；`TraderClass` 非 function throw `TraderClass must be a constructor function`；日志 `✅ Registered trader: ${type}`。
- `createTrader(type, config)`（L46-69）：normalize lower；未注册 throw `不支持的交易器类型: ${type}. 支持的类型: ${keys.join(', ')}`；`finalConfig = {...defaultConfig, ...config}`（浅合并）；构造异常包装 `创建交易器失败: ${error.message}`；日志 `🏭 TraderFactory: 创建交易器 ...` / `🏭 创建 ...` / `✅ 成功创建 ...`。
- `getSupportedAMMs` / `getAMMConfig`（未注册 throw `Unsupported AMM type: ${type}`）/ `validateTraderConfig`（需 network/chain/blockchain 之一；`trading.defaultSlippage/maxSlippage` ∈ [0,1]）/ `getFactoryInfo` / `unregisterTrader`。
- 注册表（`index.js L13-48`）：
  - `fourmeme` → `FourMemeDirectTrader`；默认 `{name:'FourMeme Direct Trader', description:'FourMeme 平台直接交易器 - 用于 FourMeme 内盘代币交易', riskLevel:3, priority:10, enabled:true}`
  - `pancakeswap-v2` → `PancakeSwapV2Trader`；默认 `{name:'PancakeSwap V2 Trader', description:'PancakeSwap V2 AMM 交易器 - 用于已出盘代币的外部交易', riskLevel:2, priority:20, enabled:true}`
  - `flap` → `FlapPortalTrader`；默认 `{name:'Flap Portal Trader', description:'Flap.sh Portal 交易器 - 用于 flap 内盘代币交易（BNB 计价盘）', riskLevel:3, priority:10, enabled:true}`
  - `gang` → `GangBawTrader`（不迁）
- `index.js` 导出 `{createTrader,getSupportedTraderTypes,getFactoryInfo,validateTraderConfig,TraderFactory,ITrader,FourMemeDirectTrader,PancakeSwapV2Trader,FlapPortalTrader,BaseTrader}`（GangBawTrader 不导出）。

---

## 4. 模块逐项规格

### 4.1 `preTradeCheck.assertMinOut`（`preTradeCheck.js L37-75`）

L1 预成交校验纯函数；**在 trader 拿到可执行报价之后、构建/签名之前**调用（零 TOCTOU）。

输入 `{expectedOut, decimals, quoteOutRaw, minOutRatio, context=''}`；返回 `{ratio: ratio.toFixed(6), quoteOutUi: quoteOutUi.toFixed(8)}`。
校验与异常（全部 throw，消息前缀 `${context ? context + ': ' : ''}`）：
1. `expectedOut == null`（undefined/null）→ `预期到手校验参数缺失(expectedOut)，拒绝执行`；
2. `expected = new Decimal(expectedOut)`：`!isFinite || <=0` → `预期到手校验参数非法(expectedOut=${expectedOut})，拒绝执行`；
3. `decimals` 非整数或 `<0` 或 `>18` → `预期到手校验参数非法(decimals=${decimals})，拒绝执行`；
4. `minOutRatio` 非 number 或非有限或 `<=0` 或 `>1` → `预期到手校验参数非法(minOutRatio=${minOutRatio})，拒绝执行`；
5. `quoteRaw = new Decimal(quoteOutRaw.toString())`：`!isFinite || <=0` → `报价到手量非法(quoteOutRaw=${quoteOutRaw})，拒绝执行`；
6. `quoteOutUi = quoteRaw / 10^decimals`；`ratio = quoteOutUi / expected`；若 `ratio < minOutRatio`（**严格小于**，等于放行）→
   `${where}[预成交校验] 拒绝执行: 报价到手 ${quoteOutUi.toFixed(8)} < 预期 ${expected.toFixed(8)} × minOutRatio ${minOutRatio} (ratio=${ratio.toFixed(6)})`。

零 DB 探针实测（本地 `node -e`）：
- 通过 `expectedOut='100', quoteOutRaw=60e18, minOutRatio=0.5` → `{ratio:'0.600000', quoteOutUi:'60.00000000'}`
- BURNIE 复现 `expectedOut='98855', quoteOutRaw=139.34e18, minOutRatio=0.5` → 拒绝，消息含 `(ratio=0.001410)`。
- 边界 0.5 恰等于阈值放行（`lt` 语义）。

调用点汇总：
- FourMeme `buyToken` 恒调用（`expectedTokenOut` 合同必传）；FourMeme `sellToken` 仅在「有锚 ∧ trySell 成功给出净收入 >0」时调用。
- Flap 直连 `buyToken` 恒调用；直连 `sellToken` 仅「有锚 ∧ quote 成功且 >0」；换算买/卖路径在发任何 tx 前用 quote 域/BNB 域预测额调用（见 §4.5）。
- PCS trader **不调用** `assertMinOut`（仅预留量滑点锚，§4.6）。

### 4.2 `BaseTrader`（`BaseTrader.js`）

#### 4.2.1 构造与配置（L29-85, L744-856）

- `validateAndMergeConfig(config)`：`deepMerge(defaultConfig, config)`，默认
  ```
  network: {name:'BSC', chainId:56, rpcUrl:'https://bsc-dataseed1.binance.org/', blockExplorer:'https://bscscan.com'}
  trading: {maxGasPrice:10, maxGasLimit:500000, defaultSlippage:0.02, maxSlippage:0.05, confirmations:1}
  minAmount:'0.001', maxAmount:'0.1', enabled:false
  ```
  `deepMerge` 递归合并普通对象（数组与 null 直接覆盖）。
- `validateConfig` 返回 `{valid,errors,warnings}` 但**不检查结果**（仅算不抛；errors 文案：`Network configuration is required`/`Trading configuration is required`/`Max gas price must be greater than 0`/`Max gas limit must be greater than 0`/`Min amount must be greater than 0`/`Max amount must be greater than min amount`）。
- `this.network = config.network || default`；`this.tradingConfig = config.trading || {...env fallback}`——注意 `validateAndMergeConfig` 恒提供 `trading`，故 `||` 分支（`process.env.MAX_GAS_PRICE/MAX_GAS_LIMIT`）实际不可达（O-4 记录）。
- `gasStrategy = (config.trading && config.trading.gasStrategy) || config.gasStrategy || 'dynamic'`（`'pinned'` 回滚恒 max）。
- `gasLimitStrategy = (config.trading && config.trading.gasLimitStrategy) || config.gasLimitStrategy || 'fixed'`（`'estimate'` 回滚 estimate×1.3）。
- gas 竞价：`rawBidMultiplier = config.trading.gasBidMultiplier ?? config.gasBidMultiplier ?? 4`；`rawBidMinGwei = config.trading.gasBidMinGwei ?? config.gasBidMinGwei ?? 0.2`；`Number(...)` 后仅当 `finite && >0` 保留，否则 0。
- `_tokenDecimalsCache = new Map()`；`_approveInFlight = new Map()`；构造末尾 `initProvider()`（`new ethers.JsonRpcProvider(network.rpcUrl)`；异常包装 `Failed to initialize provider: ...`）。

#### 4.2.2 钱包 / signer 共享（L103-154）

- `setWallet(privateKey)`：必须 string；不以 `0x` 开头补 `0x`；长度必须 `66`（否则 `Invalid private key length`）；`this.wallet = new ethers.Wallet(pk, this.provider)`（**保持 raw Wallet**，引擎同步读 `trader.wallet.address`）；`this.signer = new FastLegacyNonceManager(this.wallet, this.network.chainId)`（唯一 nonce 分配源）；日志 `👛 Wallet set: ${address}`；`await verifyWalletConnection()`（失败仅 `console.warn('⚠️ ... Could not verify wallet connection: ...')`，不抛）；外层 catch 包装 `Failed to set wallet: ${error.message}`。
- `shareSignerFrom(other)`（L148-154）：`!other || !other.wallet || !other.signer` → throw `shareSignerFrom: 源 trader 未初始化钱包（缺 wallet/signer）`；否则 `this.wallet=other.wallet; this.signer=other.signer`（同引用）。子类 `FlapPortalTrader` 覆盖为 `super.shareSignerFrom(other); await this.prepare()` 重建合约绑定；其余 trader 用基类实现。双平台/毕业 PCS 共享均走此方法（nonce 红线）。

#### 4.2.3 nonce 错误守卫与恢复（L161-294）

- `_isNonceError(error)`：对 `String(error?.message || error || '')` 正则 `/nonce too low|nonce has already been used|replacement transaction|incorrect nonce/i`。**刻意不含 `already known`**、不含裸 `too low`（`gas price too low` 不误伤）。
- `_isAlreadyKnownError(error)`：`/already known/i`。
- `_errorRawTx(error)` 顺序：`error?.info?.payload?.params?.[0]` 若 string 且 `0x` 前缀 → 它；`error?.transaction` 若 string 且 `0x` → 它；`error?.transaction?.serialized` 若 string 且 `0x` → 它；否则 null。
- `_recoveryProviders()`：懒构造 `[this.provider, ...BSC_RECOVERY_RPC_URLS]`；常量池（L15-20）：
  `https://bsc-dataseed2.binance.org/`、`https://bsc-dataseed3.binance.org/`、`https://bsc-dataseed1.defibit.io/`、`https://bsc-dataseed2.defibit.io/`（刻意排除主 bsc-dataseed1.binance.org）。测试可预置 `_recoveryProviderCache`。
- `_pollTxResponse(hash, label='交易', context='')`（L216-227）：循环 **12 次**；每轮 `Promise.allSettled(providers.map(p=>p.getTransaction(hash)))`；任一 fulfilled 且非空立即返回；否则 sleep 500ms；耗尽 log warning `${context||label}取证轮询超时：tx ${hash} 全部端点未见` 返回 null。
- `_recoverTxFromAlreadyKnown(error,label)`（L236-242）：取 raw；null → 返回 null；否则 `hash = ethers.Transaction.from(raw).hash`，log warning `already known=已在 mempool：恢复 ${label} tx ${hash} 追踪回执（不重签不重发）`，返回 `_pollTxResponse(hash,label)`。**绝不 reset/重签/重发**（首发已在 mempool，重发=nonce+1 同参数第二笔=双卖）。
- `_probeNonceErrorTx(error,label)`（L252-257）：取 raw；无 → `undefined`；否则算 hash 并 poll（context `'nonce 错误'`）。
- `_nonceGuard(fn,label='交易')`（L271-294）：
  1) `await fn()` 成功返回；
  2) catch：若 `_isAlreadyKnownError(error)` → `tx = await _recoverTxFromAlreadyKnown(error,label)`；`tx` 真 → 返回；否则原样 throw error；
  3) 若 `!_isNonceError(error)` → 原样 throw；
  4) `probe = await _probeNonceErrorTx(error,label)`：
     - `probe === undefined` → log warning `nonce 错误但无法提取首发 raw（无法证明未上链），fail-closed 不重试: ${error.message}`，throw error；
     - `probe` 真 → log warning `nonce 错误但首发 tx ${probe.hash} 已在链上/入池（已执行或待打包）：恢复追踪，不重发（重发=nonce+1 双卖）`，返回 probe；
     - `probe === null`（首发确认未上链）→ `console.warn('🔁 ... nonce 冲突拒收（首发确认未上链），reset 后重试一次')`；`this.signer.reset()`；`return await fn()`（**只重试一次**，第二次失败直接抛）。

#### 4.2.4 gas 解析（L307-375）

- `_resolveGasPrice(maxGasPriceGwei)`：
  - `maxGwei = Number(maxGasPriceGwei) || tradingConfig.maxGasPrice`；`maxWei = parseUnits(String(maxGwei),'gwei')`；
  - `gasStrategy === 'pinned'` → 返回 `maxWei`；
  - `fee = await provider.getFeeData()`；异常 → warn `⚠️ ${constructor.name}: getFeeData 失败，gasPrice 回落上限 ${maxGwei} gwei: ${msg}`，`chainPrice=null`；
  - `chainPrice == null || chainPrice < 10^7 wei`（<0.01 gwei，防脏/零价）→ 返回 `maxWei`；
  - `chainPrice > maxWei` → 返回 `maxWei`；
  - 否则 `_applyGasBid(chainPrice, maxWei)`。
- `_applyGasBid(chainPrice, maxWei)`（L332-350）：
  - `mult=Number(gasBidMultiplier)`, `minG=Number(gasBidMinGwei)`；
  - `multEnabled = finite && mult>1`；`minEnabled = finite && minG>0`；两者皆否 → 返回 `chainPrice`；
  - `bid = chainPrice`；若 multEnabled：`multMilli = BigInt(Math.round(mult*1000))`，`bid = chainPrice * multMilli / 1000n`（bigint 整除，向下截断）；
  - 若 minEnabled：`minWei = parseUnits(String(minG),'gwei')`；`if bid < minWei { bid = minWei }`；
  - `return bid > maxWei ? maxWei : bid`。
  - 默认 `4× / 0.2 gwei`；`0/0` 或 `1/0` 关（测试实证链价 0.05→0.2、0.1→0.4、3→钳 10、0/0→0.05、pinned→10）。
- `_resolveGasLimit(txRequest, fallbackLimit, hardCapLimit)`：
  - `fallback=BigInt(fallbackLimit)`；
  - `'fixed'`：`cap=BigInt(hardCapLimit)`；`resolved = fallback > cap ? cap : fallback`；log info `⛽ gasLimit 固定档 ${resolved}（跳过 estimateGas；cap ${cap}）`；返回；
  - 否则：`est = await provider.estimateGas({from: wallet.address, ...txRequest})`；`buffered = est * 13n / 10n`（整数，×1.3）；`cap=BigInt(hardCap)`；`resolved=min(buffered,cap)`；log `⛽ gasLimit estimate=${est} ×1.3 → ${resolved}（cap ${cap}）`；返回；
  - catch：log warning `⚠️ estimateGas 失败，gasLimit 回落固定值 ${fallback}: ${error.message}`；**返回 `fallback`（未按 hardCap 钳制）**。

#### 4.2.5 decimals / 余额差重读 / 预授权 / approve 回执（L384-518）

- `_assertDecimals18(tokenAddress)`（L384-406）：`addr = getAddress(tokenAddress)`（校验和；非法地址抛）；缓存命中：若缓存值≠18 抛 `代币 decimals=${dec} ≠ 18（全链按 18 假设换算，拒绝交易防数量错乱）: ${addr}`，否则返回 18；未命中：`Contract(addr, ['function decimals() view returns (uint8)'], provider)`；`dec = Number(await decimals())`；查询异常 → `decimals 查询失败（fail-closed 拒绝交易）: ${addr} ${error.message}`；**先写缓存再判断**；≠18 抛同上；返回 18。
- `_settleBalanceRead(readAfter, isOk, label)`（L419-439）：
  - `after = await readAfter()`；`isOk(after)` 真 → 返回；
  - `budgetMs = balanceSettleRetryMs ?? 1500`；`intervalMs = balanceSettlePollMs ?? 150`；
  - log warning `⚠️ ${label} 读零疑似 RPC 滞后，${intervalMs}ms 间隔重读（总预算 ${budgetMs}ms）`；
  - `deadline = Date.now() + budgetMs`；do：`remain=deadline-now`；`waitMs = max(0, min(intervalMs, remain))`；`waitMs>0` 则 sleep；`after=await readAfter()`；若 `isOk(after)` 返回；`while (Date.now() < deadline)`；
  - 耗尽：log error `❌ ${label} 重读仍无效（after=${after.toString()}），原始值保留交引擎估算兜底`；返回 `after`。
  - 语义：`budgetMs=0` 仍会立即再读一次（do-while 首轮）；预算内短间隔轮询，总预算不变。买入谓词 `(after) => after - balanceBefore > 0n`；卖出谓词必须 `(after) => after > bnbBefore`（**禁止 `after - bnbBefore + gasCost > 0n`**，滞后读回 before 时后者恒正会把纯 gas 当实收——v36 三笔事故反证 `_test_sell_settle_predicate.cjs`）。
- `_erc20Contract(tokenAddress, abi, runner)`（L456-458）：`new ethers.Contract(tokenAddress, abi || MIN_ERC20_ABI, runner)`；`MIN_ERC20_ABI = [allowance(address,address), approve(address,uint256)]`。
- `_startPreApprove(tokenAddress, spender, options={})`（L460-494）：
  - `addr=getAddress(tokenAddress)`, `spenderAddr=getAddress(spender)`；key=`${addr.toLowerCase()}|${spenderAddr.toLowerCase()}`；Map 已有 → 返回同一 promise（join，只发一笔）；
  - async run：无 signer/wallet → 内部 throw（被 catch 吞）；`tokenContract = _erc20Contract(addr, MIN_ERC20_ABI, this.signer)`；`allowance = await tokenContract.allowance(wallet.address, spenderAddr)`；`allowance >= MaxUint256` → return；
  - `gasPrice = await _resolveGasPrice(options.maxGasPrice)`；`approveData = encode approve(spenderAddr, MaxUint256)`；`gasLimit = await _resolveGasLimit({to:addr,data:approveData}, options.gasLimit || 100000, 500000)`；
  - log `预授权（MaxUint256 一次授权，买入后后台）: ${addr.slice(0,10)}… → ${spenderAddr.slice(0,10)}…`；
  - `approveTx = await _nonceGuard(() => tokenContract.approve(spenderAddr, MaxUint256, {gasLimit, gasPrice}), 'approve')`；
  - `await _awaitApproveReceipt(approveTx, '预授权')`；log `✅ 预授权完成 | ${addr.slice(0,10)}… | 耗时 ${Date.now()-t0}ms`；
  - catch：log warning `⚠️ 预授权失败（不影响持仓，卖出时走同步补授权）| ${addr.slice(0,10)}… ${error.message}`；**永不 reject**；
  - Map 清理（仅当仍是当前 run）；返回 run promise。
- `_awaitApproveReceipt(tx, label='approve')`（L503-518）：`interval = approveReceiptPollMs ?? 150`；`maxMs = approveReceiptPollMaxMs ?? 30000`；循环 `while (Date.now() < deadline)`：`r = await provider.getTransactionReceipt(tx.hash)`（**RPC 异常不捕获，向上抛入预授权 catch / 同步补授权外层**）；若 `r`：`status !== 1` → throw `${label}链上执行失败(reverted): ${tx.hash}`；返回 r；sleep interval；超窗 → `return await this._awaitReceipt(tx, label)`（超时/reset/不重发语义同原路径）。
- `_awaitReceipt` / `_receiptFastPoll` / `_receiptViaWssSeen`：见 §4.8（两 trader 逐字同构）。

#### 4.2.6 BaseTrader 其余方法清单（需迁移但 live 主路径不直接调用；对拍须保留）

| 方法 | 行为摘要 |
|---|---|
| `initProvider()` L90-97 | `new JsonRpcProvider(network.rpcUrl)`；异常 `Failed to initialize provider: ...` |
| `verifyWalletConnection()` L523-530 | `getBalance(wallet.address)`；log `💰 Wallet balance: ${formatEther(balance)} BNB`；catch `console.warn` 不抛 |
| `getBNBBalance()` L536-547 | 无钱包 throw `Wallet not set. Please call setWallet() first.`；返回 `formatEther(balance)`；异常 `Failed to get BNB balance: ...` |
| `getNativeBalance()` L553-555 | 委托 `getBNBBalance()` |
| `calculateRecommendedAmount(tokenAddress, tokenInfo, maxAmount)` L564-604 | float：`max*0.2`；marketCap<50000 ×0.5，>1000000 ×1.2；tvl<10000 ×0.7，>100000 ×1.1；钳 `[minAmount||0.001, maxAmount]`；异常返回 `parseFloat(max)*0.1` 字符串 |
| `estimateGas(tokenAddress, amountIn, tradeType='buy')` L613-639 | `getFeeData()` + maxGasLimit；返回 `{success,gasFee:{gasPrice,gasLimit,maxFeePerGas,maxPriorityFeePerGas,estimatedCost},estimatedWeiCost}`；失败 `{success:false,error,estimatedCost:'0'}` |
| `checkTransactionStatus(hash)` L646-678 | receipt 无 → `{success:false,status:'pending',hash}`；有 → `success=status===1`, blockNumber/gasUsed/logs；异常 `{success:false,status:'error',error}` |
| `waitForTransactionConfirmation(hash, confirmations=1, timeout=60000)` L687-707 | `provider.waitForTransaction`；返回 `{success:true,status,hash,blockNumber,gasUsed}`；异常 `{success:false,status:'timeout',error}` |
| `formatAmount(amount, decimals=18)` L715-722 | parseUnits→string；异常回原文 |
| `parseAmount(amount, decimals=18)` L730-737 | formatUnits→string；异常回原文 |
| `getInfo()` L797-806 | `{name:constructor.name, version, network, config, walletAddress, isConnected:!!provider}` |
| `getVersion()` L812-814 | `'1.0.0'` |

### 4.3 `FastLegacyNonceManager`（`FastLegacyNonceManager.js`）

- 继承 `ethers.NonceManager`（保留 `getNonce/increment/reset` 与单一分配源语义）；构造 `(signer, chainId)`：`cid=Number(chainId)` 非有限或 ≤0 → throw `FastLegacyNonceManager 缺有效 chainId: ${chainId}`；`_nonceBasePromise=null`、`_nonceDelta=0`、`_stageHook=null`。
- 自有 pending nonce 缓存（不碰父类私有 `#noncePromise/#delta`）：
  - `getNonce('pending')`：若 `_nonceBasePromise==null` 调 `this.signer.getNonce('pending')`；成功缓存；失败时仅当仍是当前 promise 才清空并 rethrow；返回 `(await base) + _nonceDelta`。非 `'pending'` 直接 `this.signer.getNonce(blockTag)`。
  - `increment()`：`_nonceDelta++`；`reset()`：`_nonceDelta=0; _nonceBasePromise=null`。
- `prefetchPendingNonce()`：若 `_nonceBasePromise!=null` return；否则 `this.getNonce('pending').catch(()=>{})`（失败清缓存不抛）。
- `setStageHook(fn)`：设置 `(stage, atMs)` 回调；`_emitStage(stage)` 调 hook（异常吞掉，不影响发单）。stage 序：`nonceReady → signed → broadcasted`。
- `sendTransaction(tx)`（L83-113）：
  1) `tx.gasLimit == null || tx.gasPrice == null` → throw `FastLegacyNonceManager 要求显式 gasLimit/gasPrice（拒绝隐式 RPC 填充）`；
  2) `!tx.to` → throw `FastLegacyNonceManager 缺 to 地址`（校验在 nonce 分配之前）；
  3) `noncePromise = this.getNonce('pending')` 同步捕获；`this.increment()`（中间不得 await；并发两单得到连续 nonce）；
  4) `nonce = await noncePromise`；emit `nonceReady`；
  5) rawTx `{type:0, chainId, nonce, gasPrice, gasLimit, to, value: tx.value ?? 0n, data: tx.data ?? '0x'}`；
  6) `raw = await this.signer.signTransaction(rawTx)`；emit `signed`；
  7) `provider = this.provider || this.signer.provider`；`resp = await provider.broadcastTransaction(raw)`；emit `broadcasted`；返回 resp。
- 零 DB 单测 `_test_fast_nonce_manager`（33 断言）验证：仅 1 次 broadcast、0 次 getFeeData、首单 1 次 getTransactionCount、raw 字段（type=0/chainId=56/nonce/to/data/value/gas）、并发 nonce 7,8,9、reset 重取、缺 gas/to throw 且不偷 nonce、错误原始形状供 `_errorRawTx` 取证、`_nonceGuard` 取证失败→reset 重试成功、Contract.approve 集成、prefetch/stageHook/失败清缓存。

### 4.4 `FourMemeDirectTrader`（four.meme TokenManager1/2 直连）

#### 4.4.1 常量与 ABI/合约地址（构造 L22-145）

| 键 | 值 |
|---|---|
| `v1PlatformAddress` | `0xEC4549caDcE5DA21Df6E6422d448034B5233bFbC` |
| `v2PlatformAddress` | `0x5c952063c7fc8610FFDB798152D69F0B9550762b` |
| `helperAddress` | `0xF251F83e40a78868FcfA3FA4599Dad6494E46034` |
| `wbnbAddress` | `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c` |
| `v1PurchaseMethodId` | `0x0240f3d2`（purchase 签名；见 ABI 注释） |
| `v2PurchaseMethodId` | `0x0da74935`（buyToken 签名；见 ABI 注释） |
| `gasLimit` / `gasLimitHardCap` | `600000` / `900000` |
| `gasPrice` | `parseUnits('10','gwei')`（配置值；实际发单用 `_resolveGasPrice` 结果） |
| `currentPlatformAddress` / `currentVersion` | null / null（由 `getPoolInfo` 或 `quotePrice` 设置；`quotePrice` 只设 address **不设 version**，见 O-5） |

内嵌 ABI（ethers human-readable，迁移需保留全量重载签名，编码按输入类型与参数元数选重载）：
- `v1PlatformAbi`（L44-67）：`purchaseToken(address token,uint256 amount,uint256 maxFunds) payable`；`purchaseToken(uint256 origin,address token,address to,uint256 amount,uint256 maxFunds) payable`；`purchaseToken(uint256 origin,address token,uint256 amount,uint256 maxFunds) payable`；`purchaseTokenAMAP(address token,uint256 funds,uint256 minAmount) payable`；`purchaseTokenAMAP(uint256 origin,address token,uint256 funds,uint256 minAmount) payable`；`purchaseTokenAMAP(uint256 origin,address token,address to,uint256 funds,uint256 minAmount) payable`；`saleToken(address token,uint256 amount)`；`saleToken(uint256 origin,address token,uint256 amount)`；`lastPrice(address) view returns(uint256)`；`_tokenInfos(address) view returns(bool,uint256,uint256,uint256,uint256,uint256,bool,bool,bool)`；`_tradingHalt() view returns(bool)`；`_minTradeFee() view returns(uint256)`；`_tradeFeeRate() view returns(uint256)`；`STATUS_COMPLETED/TRADING/HALT/ADDING_LIQUIDITY() view returns(uint256)`。
- `v2PlatformAbi`（L70-104）：`buyToken(address token,uint256 amount,uint256 maxFunds) payable`；`buyToken(address token,address to,uint256 amount,uint256 maxFunds) payable`；`buyToken(uint256 origin,address token,address to,uint256 amount,uint256 maxFunds) payable`；`buyTokenAMAP(address token,uint256 funds,uint256 minAmount) payable`；`buyTokenAMAP(address token,address to,uint256 funds,uint256 minAmount) payable`；`buyTokenAMAP(uint256 origin,address token,uint256 funds,uint256 minAmount) payable`；`sellToken(uint256 origin,address token,uint256 amount,uint256 minFunds)`（4 参优先，注释标 `0x0da74935` 有误见下）；`sellToken(address token,uint256 amount)`；`sellToken(address token,uint256 amount,uint256 minFunds)`；`sellToken(uint256 origin,address token,uint256 amount,uint256 minFunds,uint256 feeRate,address feeRecipient)`（6 参，注释 `0x06e7b98f`）；`sellToken(uint256 origin,address token,address from,uint256 amount,uint256 minFunds,uint256 feeRate,address feeRecipient)`（7 参）；`calcInitialPrice(uint256,uint256,uint256,uint256) pure returns(uint256)`；`lastPrice(address)`；`_tokenInfos(address) view returns(address base,address quote,uint256 template,uint256 totalSupply,uint256 maxOffers,uint256 maxRaising,uint256 launchTime,uint256 offers,uint256 funds,uint256 lastPrice,uint256 K,uint256 T,uint256 status)`；`_tradingFeeRate()/_minTradeFee()`；四状态常量。
  - 实际编码/调用使用：buy=`buyTokenAMAP(address,uint256,uint256)`（回退 `buyToken(address,uint256,uint256)`）；sell=`sellToken(uint256,address,uint256,uint256)`（回退 `sellToken(uint256,address,address,uint256,uint256,uint256,address)`）。选择器需由 ABI 自动计算并与链上对拍（不要手抄 selector 当编码真相）。
- `helperAbi`（L107-134）：`getTokenInfo(address) view returns(uint256 version,address tokenManager,address quote,uint256 lastPrice,uint256 tradingFeeRate,uint256 minTradingFee,uint256 launchTime,uint256 offers,uint256 maxOffers,uint256 funds,uint256 maxFunds,bool liquidityAdded)`；`tryBuy(address token,uint256 amount,uint256 funds) view returns(address tokenManager,address quote,uint256 estimatedAmount,uint256 estimatedCost,uint256 estimatedFee,uint256 amountMsgValue,uint256 amountApproval,uint256 amountFunds)`；`trySell(address token,uint256 amount) view returns(address tokenManager,address quote,uint256 funds,uint256 fee)`；`calcTokenIn/calcTokenOut/calcEthIn/calcEthOut`；`buyWithEth`/`sellForEth`多种重载；`getPancakePair(address)`；常量 `WETH/PANCAKE_FACTORY/PANCAKE_V3_FACTORY/TOKEN_MANAGER/TOKEN_MANAGER_2/TOKEN_SWAP/WHITE_LIST/DEFAULT_ADMIN_ROLE`。
- `erc20Abi`（L137-145）：`balanceOf/transfer/approve/name/symbol/decimals/totalSupply`。

#### 4.4.2 日志（L152-181）

`log(message,type='info')`：type→logger 方法 `error→error, success→info, warning→warn, 其余 info`；有 logger 时 `this.logger[logMethod](this._logExperimentId || 'trader', 'FourMemeDirectTrader', message)`；logger 抛错回退 console `[time] prefix [FourMemeDirectTrader] message`；无 logger 回退 console `[time] prefix message`。`setLogger(logger, experimentId=null)` 设置 `logger` 与 `_logExperimentId`。

#### 4.4.3 `validate` / `prepare` / `setWallet`（L290-375）

- `validate()`：无 `config.network?.rpcUrl` → `网络 RPC URL 未配置`；新 `JsonRpcProvider` `getNetwork()`；`Number(chainId)!==56` → `网络不匹配，期望 BSC (56)，实际 (${chainId})`；成功 `{valid:true,network:network.name}`；异常 `{valid:false,error}`。
- `prepare(wallet)`：`this.provider = wallet.provider || new JsonRpcProvider(config.network.rpcUrl)`；`this.wallet = wallet`；`helperContract = Contract(helperAddress, helperAbi, provider)`；`getCode(helper)==='0x'` → throw `FourMeme TokenManagerHelper3 合约不存在于地址: ${helperAddress}`；并行 `getCode(v1)/getCode(v2)`；`'0x'` 时各 log warning `⚠️ FourMeme TokenManager1 合约不存在: ...` / `...2 合约不存在: ...`；log 四条成功行（`✅ FourMeme 合约连接成功`、Helper/Manager1/Manager2 地址）；返回 `{success:true,message:'FourMeme Direct Trader 准备完成'}`；异常返回 `{success:false,error}`。
- `setWallet(pk)`：`await super.setWallet(pk)`；`prepareResult=await this.prepare(this.wallet)`；`!success` throw `Failed to prepare trader: ${prepareResult.error}`；log `✅ FourMemeDirectTrader 钱包和合约初始化完成`；catch 包装 `Failed to set wallet: ...`。

#### 4.4.4 `getPoolInfo(tokenAddress)`（L380-542，UI/诊断/流动性检查用）

1) `Contract(tokenAddress, erc20Abi, provider)`；并行 `name/symbol/decimals/totalSupply`；失败 log warning 并用默认 `name='Unknown Token', symbol='UNKNOWN', decimals=18, totalSupply='0'`。
2) `helperContract.getTokenInfo(tokenAddress)` → `tokenInfo`（version/tokenManager/quote/lastPrice/tradingFeeRate/minTradingFee/launchTime/offers/maxOffers/funds/maxFunds/liquidityAdded，数值转 string）。
   - `tokenManager === ZeroAddress` → `isSupported=false`，log warning `代币未在 FourMeme 平台注册`；
   - 否则匹配 v1/v2（lower 比较）：匹配则设 `currentPlatformAddress` 与 `currentVersion`（1/2），log `✅ 检测到 TokenManager V1/V2 合约`；不匹配 `isSupported` 保持 false。
   - log 代币信息（名称/版本/manager/quote（零地址显示为 BNB）/lastPrice formatEther/费率 `Number(tradingFeeRate)/10000`%/是否支持）。
3) helper 查询失败 catch：log warning `TokenManagerHelper3 查询失败: ...`；回退直查：
   - 先 v1 `Contract(v1Address, v1Abi, this.wallet)`（**runner=wallet 非 signer**，只读 `lastPrice`）`lastPrice(tokenAddress)`；`>0n` → 构造 `tokenInfo={lastPrice,version:'1',tokenManager:v1,quote:ZeroAddress}`，foundVersion=1，设 address/version；失败 log `TokenManager1 查询失败: ...`；
   - 若未找到 v2 同理（v2 ABI、v2 地址、version '2'）；v2 失败 log `TokenManager2 查询失败: ...`，`isSupported=false`；
   - 仍未找到 log `⚠️ 该代币不在任何 FourMeme TokenManager 合约中`，`isSupported=false`。
4) 返回 `{success:true, token:{address,name,symbol,decimals:Number(decimals),totalSupply:String,isSupported,tokenInfo}, platform:'FourMeme TokenManager2', type:'bonding_curve'}`；外层异常 `{success:false,error}`。

#### 4.4.5 `quotePrice(tokenAddress, amountIn)`（L547-612）

- `amountIn` 归一：string 先 `BigInt(amountIn)`，失败 `parseEther(amountIn)`；number `parseEther(amountIn.toString())`；bigint 原样。
- `quoteResult = await helperContract.tryBuy(tokenAddress, 0, amountInWei)`（第 2 参 amount 恒 0，按 funds 询价）。
- `actualTokenManager = quoteResult.tokenManager`；支持名单严格 `includes`（大小写敏感）`[v1PlatformAddress, v2PlatformAddress]`；不支持 throw `不支持的 TokenManager: ${actualTokenManager}`；**设置 `this.currentPlatformAddress = actualTokenManager`**（不设 `currentVersion`）。
- 取出 `estimatedAmount/estimatedCost/estimatedFee/amountMsgValue`；日志含输入 BNB、预估代币（`formatUnits(estimatedAmount,18)`）、成本/费用/实际需发送（formatEther）。
- `price = Number(estimatedCost) / Number(estimatedAmount)`（JS Number 比；不是 UI 价）。
- 返回 `{success:true, amountOut:estimatedAmount, price, estimatedCost, estimatedFee, amountMsgValue, quote:quoteResult.quote, route:{protocol:'FourMeme TokenManager2', method:'buyTokenAMAP'}}`。
- catch（含 tryBuy 失败；**已删除旧 lastPrice fallback**）：返回 `{success:false, error:'价格查询失败: ' + error.message}`。

#### 4.4.6 `buyToken(tokenAddress, amountIn, options={})`（L617-783）

**顺序与副作用**（必须逐位保持）：
1. `latencyTrace.markActive(tokenAddress,'traderBuyStartAt',Date.now())`；若 signer 有 `setStageHook`，设置 hook 映射 `nonceReady→nonceReadyAt`, `signed→signedAt`, `broadcasted→broadcastResponseAt`（用 `latencyTrace.markActive`）。
2. `amountIn` 归一：string → `BigInt` 尝试，失败 `parseEther(str)`；number → `parseEther(String)`；bigint 原样。log `准备通过 FourMeme TokenManager2 购买代币: ...`、`购买金额: ${formatEther(amountInWei)} BNB`。
3. `tokenContract = Contract(tokenAddress, erc20Abi, provider)`；**并行 4 路**：
   `_assertDecimals18(tokenAddress)`、`quotePrice(tokenAddress, amountInWei)`、`_resolveGasPrice(options.maxGasPrice)`、`tokenContract.balanceOf(wallet.address)`。
   完成后 `preludeDoneAt=Date.now()`，`markActive` `preludeDoneAt/decimalsDoneAt/quoteDoneAt/gasPriceDoneAt/balanceBeforeDoneAt` 全部同一时刻。
4. `!priceQuote.success` → throw `无法获取价格报价: ${priceQuote.error}`。
5. `minOutRatio = typeof options.minOutRatio === 'number' ? options.minOutRatio : 0.5`；`assertRes = assertMinOut({expectedOut: options.expectedTokenOut, decimals:18, quoteOutRaw: priceQuote.amountOut, minOutRatio, context:`buyToken ${tokenAddress}`})`；log info `[预成交校验通过] ratio=${assertRes.ratio} 报价到手=${assertRes.quoteOutUi}（minOutRatio=${minOutRatio}）`。
6. 平台合约：`platformAddress = currentPlatformAddress || v2PlatformAddress`；`platformAbi = currentVersion === 1 ? v1PlatformAbi : v2PlatformAbi`；`platformContract = Contract(platformAddress, platformAbi, this.signer)`；log `使用 TokenManager${currentVersion||2} 合约: ${platformAddress}`。
7. `minAmountOut = options.slippageTolerance ? (amountOut * BigInt(10000 - options.slippageTolerance * 100)) / 10000n : (amountOut * 9500n) / 10000n`（默认 5% 容忍；**注意** `BigInt(...)` 对非整数百分比表达式会 throw；引擎传整数 20/5）。
8. `buyData = encode buyTokenAMAP(address,uint256,uint256) [tokenAddress, priceQuote.amountMsgValue || amountIn, minAmountOut]`（`||` 对 `0n` 亦回退 `amountIn`）；`gasLimit = await _resolveGasLimit({to:platformAddress, data:buyData, value: priceQuote.amountMsgValue || amountIn}, options.gasLimit || fourMemeConfig.gasLimit(600000), fourMemeConfig.gasLimitHardCap(900000))`；`markActive estimateDoneAt`。
9. log 执行购买（预期获得/最小获得 `formatUnits(...,18)`、实际需发送 `formatEther(...)`）。
10. `markActive signStartAt`；发单：
    - 首选：`tx = await _nonceGuard(() => platformContract['buyTokenAMAP(address,uint256,uint256)'](tokenAddress, priceQuote.amountMsgValue || amountIn, minAmountOut, {value: priceQuote.amountMsgValue || amountIn, gasLimit, gasPrice}), '交易')`；
    - catch：log warning `buyTokenAMAP 失败，尝试 buyToken: ${error.message}`；回退
      `tx = await _nonceGuard(() => platformContract['buyToken(address,uint256,uint256)'](tokenAddress, priceQuote.amountOut, (priceQuote.estimatedCost || amountIn) + 1000000000000000n, {value: priceQuote.amountMsgValue || amountIn, gasLimit, gasPrice}), '交易')`（maxFunds 加 `1e15 wei` 缓冲）。
11. `markActive broadcastAt`；log `交易已发送，哈希: ${tx.hash}`、`等待交易确认...`。
12. `receipt = await _awaitReceipt(tx, '买入')`；`markActive receiptAt`；log 成功/区块号/gasUsed/gasPrice（`formatUnits(receipt.gasPrice || gasPrice,'gwei')`）。
13. 实得：`tokenBalanceAfter = await _settleBalanceRead(() => tokenContract.balanceOf(wallet.address), (after) => after - tokenBalanceBefore > 0n, `买入 token 余额差 ${tokenAddress.slice(0,10)}`)`；`actualAmountOut = tokenBalanceAfter - tokenBalanceBefore`；log `实得: ${formatUnits(actualAmountOut,18)} tokens`。
14. 后台预授权：`this._startPreApprove(tokenAddress, platformAddress, {maxGasPrice: options.maxGasPrice})`（不 await；内部永不 reject）。
15. 返回：
    ```
    { success:true, transactionHash: receipt.hash, blockNumber: receipt.blockNumber,
      gasUsed: receipt.gasUsed.toString(),
      gasPrice: formatUnits(receipt.gasPrice || gasPrice, 'gwei'),
      amountIn: formatEther(priceQuote.amountMsgValue || amountIn),
      actualAmountOut: formatUnits(actualAmountOut, 18),
      expectedAmount: formatUnits(priceQuote.amountOut, 18),
      protocol: 'FourMeme TokenManager2', method: 'buyTokenAMAP' }
    ```
16. 外层 catch：log error `❌ 购买失败: ${error.message}`；返回 `{success:false, error:error.message, protocol:'FourMeme TokenManager2'}`（**无 `preflightReject`**→ 引擎计入买入连败；见 §4.9.4）。

#### 4.4.7 `sellToken(tokenAddress, amountOut, options={})`（L788-1103）

1. `markActive traderSellStartAt`；stageHook 同上；log `========== sellToken 被调用 ==========`、token/amount/options JSON。
2. `tokenAddress = ethers.getAddress(tokenAddress)`。
3. 数量归一：`let amountOutWei=amountOut`；string：先 `BigInt`，失败 `parseUnits(str,18)`；number：`parseUnits(amountOut.toFixed(18),18)`；**6 位小数向下截断**：`ROUND_STEP=10n**12n; amountOutWei = amountOutWei - (amountOutWei % ROUND_STEP)`（bigint 域，不经 float；FourMeme 合约要求）。
4. log 卖出数量 `formatUnits(amountOutWei,18)`。
5. `tokenContract = _erc20Contract(tokenAddress, [balanceOf,transfer,approve,allowance,name,symbol,decimals,totalSupply], this.signer)`。
6. `platformAddress = currentPlatformAddress || v2PlatformAddress`；log `使用的 platformAddress:`、`钱包地址:`；并行 3 路：`_assertDecimals18(tokenAddress)`、`tokenContract.balanceOf(wallet.address)`、`_resolveGasPrice(options.maxGasPrice)`；`preludeDoneAt`，mark `preludeDoneAt/decimalsDoneAt/balanceBeforeDoneAt`；log 代币余额。
7. 余额钳制：`if (amountOutWei > tokenBalance)` → log warning 两行（原始/余额）+ `amountOutWei = tokenBalance` + log 调整后数量。
8. 卖 0 防护：`if (amountOutWei === 0n && tokenBalance > 0n)` → `amountOutWei = tokenBalance`，log warning `⚠️ 6位舍入后为 0，改卖链上全额 ${formatUnits(tokenBalance,18)} tokens（残仓整清）`；若 `amountOutWei <= 0n` → throw `卖出数量钳制/舍入后为 0（链上无余额）`。
9. 预授权 join：`approveKey = `${tokenAddress.toLowerCase()}|${platformAddress.toLowerCase()}``；`_approveInFlight.get(key)` 有则 `await`（join 不重发）。
10. `currentAllowance = await tokenContract.allowance(wallet.address, platformAddress)`；`markActive allowanceDoneAt`；若 `currentAllowance < amountOutWei`：
    - log `授权 TokenManager2 使用代币（MaxUint256 一次授权）...`；
    - `approveData = encode approve(platformAddress, MaxUint256)`；`approveGasLimit = await _resolveGasLimit({to:tokenAddress,data:approveData}, 100000, 500000)`；
    - `approveTx = await _nonceGuard(() => tokenContract.approve(platformAddress, MaxUint256, {gasLimit:approveGasLimit, gasPrice}), 'approve')`；
    - `await _awaitApproveReceipt(approveTx, 'approve')`；log `✅ 授权完成`；否则 log `✅ 授权额度充足，无需重新授权`。
11. `bnbBefore = await provider.getBalance(wallet.address)`（**approve 完成后**，approve gas 不混入实收；后续 4→7 参数回退期间无其他发单，快照仍有效）。
12. `trySell` 预估（try/catch 内）：
    - `sellEstimate = await helperContract.trySell(tokenAddress, amountOutWei)`；log 原始 tokenManager/quote/funds/fee；
    - `sellEstimate.tokenManager.toLowerCase() !== platformAddress.toLowerCase()` → throw `代币由不同的 TokenManager 管理: ${sellEstimate.tokenManager}`；
    - log 预估获得（funds）、预估费用（fee）、净收入（funds-fee）；`netIncome = funds - fee`；`<=0n` 只 log warning 两行继续；
    - catch：若 `options.expectedNativeOut !== undefined && !== null` → log error `❌ trySell 预估失败且引擎提供了预期锚，fail-closed 拒绝卖出: ${msg}`，throw `trySell 预估失败（fail-closed 拒绝裸奔卖出）: ${msg}`；否则 log warning `预估失败: ${msg}` 并继续（独立工具路径无锚）。
13. `markActive estimateDoneAt`。
14. L1 卖出侧锚：`hasExpectedAnchor = expectedNativeOut !== undefined && !== null`；`netIncomeEstimate = sellEstimate ? sellEstimate.funds - sellEstimate.fee : null`；若 `hasExpectedAnchor && netIncomeEstimate !== null && netIncomeEstimate > 0n`：`minOutRatio = typeof options.minOutRatio === 'number' ? options.minOutRatio : 0.5`；`assertMinOut({expectedOut: options.expectedNativeOut, decimals:18, quoteOutRaw: netIncomeEstimate, minOutRatio, context:`sellToken ${tokenAddress}`})`；log `[预成交校验通过] ratio=${...} 报价净得=${...} BNB（minOutRatio=...）`。
15. `minFunds`：
    - `sellEstimate && sellEstimate.funds > 0n`：`minFunds = (sellEstimate.funds * BigInt(10000 - (options.slippageTolerance || 5) * 100)) / 10000n`；若 `=== 0n` → `1n`（**基数用 gross funds 而非 net；`options.slippageTolerance || 5` 对 0/缺省→5**）；
    - 否则若 `sellEstimate && sellEstimate.funds === 0n`：log warning `⚠️ 预估获得 0 BNB，代币可能已饱和，将尝试卖出`，`minFunds=1n`；
    - 否则（无 sellEstimate）：`minFunds=1n`（注释：minFunds 不能为 0 否则合约 revert）。
16. 发单（4 参优先，失败回退 7 参）：
    - `fourParamSellAbi = ['function sellToken(uint256 origin, address token, uint256 amount, uint256 minFunds) external']`；`platformContract4Param = Contract(platformAddress, fourParamSellAbi, this.signer)`；
    - `sellData = encode sellToken(uint256,address,uint256,uint256) [0, tokenAddress, amountOutWei, minFunds]`；`gasLimit = await _resolveGasLimit({to:platformAddress,data:sellData}, options.gasLimit || fourMemeConfig.gasLimit(600000), gasLimitHardCap(900000))`；
    - log 执行卖出（最小接收、平台合约、Gas Limit/Price、调用参数 origin=0/token/amount/minFunds）；
    - try `tx = await _nonceGuard(() => platformContract4Param.sellToken(0, tokenAddress, amountOutWei, minFunds, {gasLimit, gasPrice}), '交易')`；log `✅ 4参数版本调用成功`；
    - catch error4：log warning `4参数版本失败: ${error4.message}`；log `尝试 7 参数版本...`；`sevenParamSellAbi = ['function sellToken(uint256 origin, address token, address from, uint256 amount, uint256 minFunds, uint256 feeRate, address feeRecipient) external']`；`platformContract7Param = Contract(platformAddress, sevenParamSellAbi, this.signer)`；
    - try `tx = await _nonceGuard(() => platformContract7Param.sellToken(0, tokenAddress, this.wallet.address, amountOutWei, minFunds, 0, this.wallet.address, {gasLimit, gasPrice}), '交易')`；log `✅ 7参数版本调用成功`；catch error7 → log warning `7参数版本也失败: ...`，throw `所有版本均失败: 4参数(${error4.message}), 7参数(${error7.message})`。
17. log `交易已发送，哈希: ${tx.hash}`、`等待交易确认...`；`markActive broadcastAt`；`receipt = await _awaitReceipt(tx, '卖出')`；`markActive receiptAt`；log 成功/区块/gasUsed。
18. 实收：`gasCost = (receipt.gasUsed || 0n) * (receipt.gasPrice || gasPrice)`；`bnbAfter = await _settleBalanceRead(() => provider.getBalance(wallet.address), (after) => after > bnbBefore, `卖出 BNB 余额差 ${tokenAddress.slice(0,10)}`)`；`actualBnbReceived = bnbAfter - bnbBefore + gasCost`；log `实收: ${formatEther(actualBnbReceived)} BNB`。
19. 返回 `{success:true, transactionHash: receipt.hash, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed.toString(), amountOut: formatUnits(amountOutWei,18), actualReceived: formatEther(actualBnbReceived), protocol:'FourMeme TokenManager2', method:'sellToken'}`（**无 gasPrice 字段**）。
20. 外层 catch：log error（`❌ 卖出失败 ==========`、错误类型/消息/堆栈）；返回 `{success:false, error:error.message, protocol:'FourMeme TokenManager2'}`。

#### 4.4.8 其余方法（L1108-1204）

- `checkLiquidity(tokenAddress, amountIn, isBuy=true)`（注意参数名 `isBuy`，与 ITrader `forEstimate` 第三方语义不同）：`!isBuy` → 返回 `{hasLiquidity:false, message:'卖出前流动性检查不适用于 bonding curve（按余额+trySell 预估走 sellToken）', suggestion:'直接调用 sellToken（trySell 预估 + minFunds 滑点锚）'}`；买入：`getPoolInfo` 失败→`无法获取代币信息: ...`；`!token.isSupported`→`该代币不被 FourMeme 平台支持`；`quotePrice` 失败→`无法获取价格: ...`；成功 `{hasLiquidity:true,message:'代币可以通过 FourMeme 平台购买', price:priceQuote.price, estimatedAmountOut:formatUnits(amountOut,18)}`；catch `{hasLiquidity:false,message:'流动性检查失败: ...'}`。
- `getTokenPrice(tokenAddress)`：`getPoolInfo` 成功且有 tokenInfo → `tokenInfo.lastPrice || '0'`；否则 `'0'`；异常 log warning 返回 `'0'`。
- `getTokenDecimals(tokenAddress)`：`Contract(...,['decimals()'],provider)`；成功返回数值；异常 log warning `获取代币精度失败，使用默认值 18: ...` 返回 18。
- `getInfo()`：扩展 `{v1PlatformAddress, v2PlatformAddress, helperAddress, supportedOperations:['buy','sell'], contractVersion:'TokenManager2 V2', notes:'FourMeme TokenManager2 V2 - 支持通过 BNB 购买和卖出代币，使用官方 ABI'}`。

### 4.5 `FlapPortalTrader`（flap Portal 内盘 + 非 BNB quote 两段式）

#### 4.5.1 常量/ABI/配置（L39-108）

- `BNB_ADDRESS = ethers.ZeroAddress`（Portal 契约 `0x0`=BNB）；`NATIVE_TO_QUOTE_SWAP_NOT_SUPPORTED = '0x6a855977'`；`WBNB_ADDRESS = 0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c`；`PCS_V2_ROUTER = 0x10ED43C718714eb63d5aA57B78B54704E256024E`。
- `flapConfig`：`portalAddress = config.contracts?.portal || '0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0'`；`pcsRouter = (config.contracts?.pancakeV2Router string) || PCS_V2_ROUTER`；`wbnb = config.contracts?.wbnb || WBNB_ADDRESS`；`gasLimit=1500000`；`gasLimitHardCap=2000000`；`gasPrice=parseUnits('10','gwei')`。
- `maxTaxBps` 解析（L75-82）：原始值=`config.maxTaxBps != null ? config.maxTaxBps : config.trading?.maxTaxBps`；null/undefined→300；`Number(...)`；非有限或 `<0` → throw `maxTaxBps 非法: ${rawMaxTaxBps}（须为 ≥0 的 bps 数字）`。
- `portalAbi`（L86-92）：
  - `quoteExactInput((address inputToken, address outputToken, uint256 inputAmount) params) returns (uint256 outputAmount)`（非 view；调用走 `staticCall`；元组单参数；selector 文档值 `0xfc847c2b`）
  - `swapExactInput((address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, bytes permitData) params) payable returns (uint256 outputAmount)`（selector 文档值 `0xef7ec2e7`）
  - `getTokenV8Safe(address token) view returns (uint8 status, uint256 reserve, uint256 circulatingSupply, uint256 price, uint8 tokenVersion, uint256 r, uint256 h, uint256 k, uint256 dexSupplyThresh, address quoteTokenAddress, bool nativeToQuoteSwapEnabled, bytes32 extensionID, uint256 buyTaxRate, uint256 sellTaxRate, address pool, uint256 progress, uint8 lpFeeProfile, uint8 dexId)`
  - events `TokenBought(uint256,address,address,uint256,uint256,uint256,uint256)`、`TokenSold(...)`（本模块不发事件，保留 ABI）。
- `pcsRouterAbi`（L95-99）：`getAmountsOut(uint256,address[]) view returns(uint256[])`；`swapExactETHForTokensSupportingFeeOnTransferTokens(uint256,address[],address,uint256) payable`；`swapExactTokensForETHSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)`。
- `erc20Abi`（L101-107）：`balanceOf/approve/allowance/decimals/symbol`。

#### 4.5.2 日志/validate/prepare/setWallet/shareSignerFrom（L110-175）

- `log` 三参 `(experimentId||'trader', 'FlapPortalTrader', message)`；`setLogger` 同 FourMeme。
- `validate()`：无 `config.network?.rpcUrl`→throw `网络 RPC URL 未配置`；`getCode(portal)==='0x'`→throw `Portal 合约不存在: ${portalAddress}`；成功 `{valid:true}`；异常 `{valid:false,error}`。
- `prepare()`：`getCode(portal)==='0x'`→throw `Flap Portal 合约不存在于地址: ${portalAddress}`；`portalContract = Contract(portal, portalAbi, this.signer)`；`routerContract = Contract(pcsRouter, pcsRouterAbi, this.signer)`；log `✅ Flap Portal 连接成功: ${portalAddress}`；返回 `{success:true,message:'Flap Portal Trader 准备完成'}`。
- `setWallet(pk)`：`await super.setWallet(pk)`；`prepareResult=await prepare()`；`!success` throw `Failed to prepare trader: ...`。
- `shareSignerFrom(other)`（L172-175）：`super.shareSignerFrom(other)` 后 `await this.prepare()`（重建合约绑定到共享 signer）。

#### 4.5.3 报价与错误判定（L182-263）

- `quote(tokenAddress, amountInWei, direction='buy')`：buy=`{inputToken:ZeroAddress, outputToken:tokenAddress, inputAmount}`；sell=`{inputToken:tokenAddress, outputToken:ZeroAddress, inputAmount}`；`portalContract.quoteExactInput.staticCall(params)`（返回 bigint base-unit，18 decimals）。
- `_quoteTokens(inputToken, outputToken, amountInWei)`：同 `staticCall({inputToken,outputToken,inputAmount})`。
- `_revertDataCandidates(error)`（L195-208）：null/undefined→[]；string→[s]；非对象→[]；收集：`error.data` string、`error.error?.data` string、`error.info?.error?.data` string、`error.revert?.data` string 或 `error.revert` string、`error.message` string；顺序即上述。
- `_isNativeToQuoteSwapNotSupported(error)`（L212-215）：任一候选 `String(d).toLowerCase().includes('0x6a855977')`。
- `_keepBps(options)`（L218-225）：`slip=options.slippageTolerance`；`undefined/null` → `9900n`（1%）；否则必须 number/finite/`>0 && <100`，违规 throw `slippageTolerance 非法: ${slip}（须 ∈ (0,100)）`；返回 `BigInt(10000 - Math.round(slip*100))`。
- `_getTokenQuoteState(tokenAddress, prefetchedState=null)`（L229-239）：`st = prefetchedState || await portalContract.getTokenV8Safe(tokenAddress)`；`quoteTokenAddress = st && st.quoteTokenAddress`；`!quoteTokenAddress || === ZeroAddress` → throw `Portal getTokenV8Safe 无 quoteTokenAddress: ${tokenAddress}`；返回 `{quoteToken: getAddress(quoteTokenAddress), nativeToQuoteSwapEnabled: st.nativeToQuoteSwapEnabled}`。
- `_evaluateBuyTax(tokenAddress, tokenState)`（L243-263）：`rawBuy = tokenState && (tokenState.buyTaxRate ?? tokenState[12])`；`rawSell = ... (sellTaxRate ?? [13])`；`Number`；任一非有限 → `{allowed:false, error:'税率字段缺失/非法（buyTax=${rawBuy} sellTax=${rawSell}），拒绝买入: ${tokenAddress}'}`；`buyTaxRate > maxTaxBps || sellTaxRate > maxTaxBps` → `{allowed:false, buyTaxRate, sellTaxRate, error:'高税代币拒绝买入（buyTax=${buyTaxRate}bps sellTax=${sellTaxRate}bps > 上限 ${maxTaxBps}bps）: ${tokenAddress}'}`；否则 `{allowed:true,buyTaxRate,sellTaxRate}`。边界 300/300 放行，301 拒；`maxTaxBps=0` 只放行 0/0。
- `_approveMaxIfNeeded(contract, tokenAddress, spender, currentAllowance, gasPrice, label)`（L267-278）：`currentAllowance >= MaxUint256` → return；log `授权 ${label}（MaxUint256 一次授权）: ${token.slice(0,10)}… → ${spender.slice(0,10)}…`；`approveData=encode approve(spender, MaxUint256)`；`approveGasLimit = _resolveGasLimit({to:tokenAddress,data:approveData},100000,500000)`；`approveTx = _nonceGuard(() => contract.approve(spender, MaxUint256, {gasLimit,gasPrice}), 'approve')`；`await _awaitApproveReceipt(approveTx,label)`；log `✅ 授权完成（${label}）`。
- `_awaitReceipt` / `_receiptFastPoll` / `_receiptViaWssSeen`：与 FourMeme 同构逐字（§4.8）。

#### 4.5.4 `buyToken(tokenAddress, amountInWei, options={})` 直连路径（L371-508）

1. `markActive traderBuyStartAt`；stageHook 同 FourMeme；`tokenAddress=getAddress(tokenAddress)`；`if typeof amountInWei !== 'bigint' → BigInt(amountInWei.toString())`（UI 小数会 throw）；log `准备通过 Flap Portal 购买: ${tokenAddress} 金额 ${formatEther(amountInWei)} BNB`。
2. `tokenContract = _erc20Contract(tokenAddress, erc20Abi, provider)`；启动 `quotePromise = quote(tokenAddress, amountInWei,'buy').then(ok/err)` 与 `tokenStatePromise = portalContract.getTokenV8Safe(tokenAddress).then(ok/err)`（**先发**，再 `Promise.all`）；**并行 5 路**：`_assertDecimals18(tokenAddress)`、`quoteRes`、`_resolveGasPrice(options.maxGasPrice)`、`tokenContract.balanceOf(wallet.address)`、`tokenStateRes`；完成后 `markActive preludeDoneAt`。
3. `!tokenStateRes.ok`：`msg = '税率查询失败（getTokenV8Safe），拒绝买入: ' + tokenAddress + ' ' + reason`（reason 优先 `error.message` 否则 String）；log error；返回 `{success:false, preflightReject:true, error: msg, protocol:'Flap Portal'}`。
4. `taxCheck = _evaluateBuyTax(tokenAddress, tokenStateRes.value)`；`!allowed`：log error；返回 `{success:false, preflightReject:true, error: taxCheck.error, protocol:'Flap Portal'}`。
5. `!quoteRes.ok`：若 `_isNativeToQuoteSwapNotSupported(quoteRes.error)` → `return await this._buyViaNonNativeQuote(tokenAddress, amountInWei, options, {gasPrice, balanceBefore, tokenContract, tokenState: tokenStateRes.value})`；否则 `throw quoteRes.error`。
6. `quoteOut = quoteRes.value`；`minOutRatio = typeof options.minOutRatio==='number' ? options.minOutRatio : 0.5`；`assertMinOut({expectedOut:options.expectedTokenOut, decimals:18, quoteOutRaw:quoteOut, minOutRatio, context:`flap buyToken ${tokenAddress}`})`；log `[预成交校验通过] ratio=... 报价到手=...（minOutRatio=...）`。
7. **minOut 锚取较低者**（蓝蛙案）：
   `expectedOutRaw = (options.expectedTokenOut && options.expectedTokenOut > 0) ? BigInt(new Decimal(options.expectedTokenOut).mul(1e18).toFixed(0)) : null`；
   `minOutAnchor = (expectedOutRaw && expectedOutRaw < quoteOut) ? expectedOutRaw : quoteOut`（严格 `<`；等值锚 quote）；
   若 expectedOutRaw 更小 → log warning `minOut 锚取较低者（quote 滞后块虚高防 revert）: quote=${formatUnits(quoteOut,18)} expected=${formatUnits(expectedOutRaw,18)}`；
   `minOutputAmount = options.slippageTolerance ? (minOutAnchor * BigInt(10000 - Math.round(options.slippageTolerance * 100))) / 10000n : (minOutAnchor * 9900n) / 10000n`（默认 1% 容忍，fee 已在报价内）。
8. `buySwapData = encode swapExactInput [{inputToken:ZeroAddress, outputToken:tokenAddress, inputAmount:amountInWei, minOutputAmount, permitData:'0x'}]`；`gasLimit = await _resolveGasLimit({to:portalAddress, data:buySwapData, value:amountInWei}, options.gasLimit || flapConfig.gasLimit(1500000), flapConfig.gasLimitHardCap(2000000))`；`markActive estimateDoneAt`。
9. `markActive signStartAt`；log `执行 swapExactInput: BNB→token value=${formatEther(amountInWei)} minOut=${formatUnits(minOutputAmount,18)}`；`tx = await _nonceGuard(() => portalContract.swapExactInput({...}, {value: amountInWei, gasLimit, gasPrice}), '交易')`；`markActive broadcastAt`；log `交易已发送，哈希: ${tx.hash}`。
10. `receipt = await _awaitReceipt(tx, '买入')`；`markActive receiptAt`。
11. 实得：`balanceAfter = await _settleBalanceRead(() => tokenContract.balanceOf(wallet.address), after => after - balanceBefore > 0n, `买入 token 余额差 ${tokenAddress.slice(0,10)}`)`；`actualAmountOut = balanceAfter - balanceBefore`；log `✅ 购买成功 | 区块 ${receipt.blockNumber} 实得 ${formatUnits(actualAmountOut,18)}`。
12. `_startPreApprove(tokenAddress, portalAddress, {maxGasPrice: options.maxGasPrice})`。
13. 返回 `{success:true, transactionHash: receipt.hash, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed.toString(), gasPrice: formatUnits(receipt.gasPrice || gasPrice,'gwei'), amountIn: formatEther(amountInWei), actualAmountOut: formatUnits(actualAmountOut,18), expectedAmount: formatUnits(quoteOut,18), protocol:'Flap Portal', method:'swapExactInput'}`。
14. 外层 catch：log error `❌ 购买失败: ...`；返回 `{success:false, error, protocol:'Flap Portal'}`。

#### 4.5.5 非 BNB quote 且 `nativeToQuoteSwapEnabled===false` 买入两段式 `_buyViaNonNativeQuote`（L516-645）

触发条件：仅当直连 `quoteExactInput(BNB→token)` 报 `0x6a855977`。流程：
1. 无 `routerContract` → throw `PCS V2 Router 未初始化（prepare 未执行）`。
2. `state = await _getTokenQuoteState(tokenAddress, ctx.tokenState)`（复用预取状态）；若 `state.quoteToken === BNB_ADDRESS || state.nativeToQuoteSwapEnabled !== false` → throw `NativeToQuoteSwapNotSupported 与 Portal 状态矛盾: quote=${state.quoteToken} nativeToQuoteSwapEnabled=${state.nativeToQuoteSwapEnabled}`。
3. `quoteToken = state.quoteToken`；log `非 BNB 计价盘（${quoteToken}）nativeToQuoteSwap 未启用 → 走 PCS V2 换算: BNB→quote→token`。
4. `minOutRatio = typeof options.minOutRatio==='number' ? ... : 0.5`；`keepBps = _keepBps(options)`；`quoteContract = _erc20Contract(quoteToken, erc20Abi, this.signer)`；`quotePath=[wbnb, quoteToken]`。
5. **并行 4 路**：`_assertDecimals18(quoteToken)`、`quoteContract.balanceOf(wallet.address)`、`routerContract.getAmountsOut(amountInWei, quotePath)`、`quoteContract.allowance(wallet.address, portalAddress)`。
6. `predictedQuoteOut = routerOutArr[last]`；无效/≤0 → throw `PCS 路由无有效报价（${quotePath.join('→')}）: ${String(predictedQuoteOut)}`；`pcsMinOut = predictedQuoteOut * keepBps / 10000n`；≤0 → throw `PCS 买入换算 minOut 为 0，拒绝执行`。
7. 发 tx 前 L1：`predictedTokenOut = await _quoteTokens(quoteToken, tokenAddress, predictedQuoteOut)`；`assertMinOut({expectedOut: options.expectedTokenOut, decimals:18, quoteOutRaw: predictedTokenOut, minOutRatio, context:`flap buyToken(quote=${quoteToken}) ${tokenAddress}`})`；log `[预成交校验通过] ratio=... 报价到手=...（minOutRatio=...，quote 域）`；`expectedOutRaw = (options.expectedTokenOut && >0) ? BigInt(new Decimal(...).mul(1e18).toFixed(0)) : null`。
8. `await _approveMaxIfNeeded(quoteContract, quoteToken, portalAddress, quoteAllowance, gasPrice, 'quote→Portal')`（**在 PCS 换币之前**；拒绝则零 BNB 损失）。
9. 第 1 步 PCS BNB→quote：
   `deadline = BigInt(Math.floor(Date.now()/1000)+300)`（+5min）；
   `pcsBuyData = encode swapExactETHForTokensSupportingFeeOnTransferTokens [pcsMinOut, quotePath, wallet.address, deadline]`；
   `pcsGasLimit = _resolveGasLimit({to:pcsRouter, data:pcsBuyData, value:amountInWei}, 300000, 800000)`；
   log；`tx1 = _nonceGuard(() => routerContract.swapExactETHForTokensSupportingFeeOnTransferTokens(pcsMinOut, quotePath, wallet.address, deadline, {value:amountInWei, gasLimit:pcsGasLimit, gasPrice}), '交易')`；log tx1；`receipt1 = _awaitReceipt(tx1, '买入换算')`。
   `quoteAfter = _settleBalanceRead(() => quoteContract.balanceOf(wallet.address), after => after - quoteBalanceBefore > 0n, `买入 quote 余额差 ${quoteToken.slice(0,10)}`)`；`quoteReceived = quoteAfter - quoteBalanceBefore`；`<=0` → throw `买入换算 quote 到账为 0（tx=${receipt1.hash}）`。
10. 第 2 步 Portal quote→token：
    `try { quoteOutTokens = await _quoteTokens(quoteToken, tokenAddress, quoteReceived); if (!quoteOutTokens || <=0n) throw new Error(`Portal quote→token 报价为 0（quote=${quoteToken}，quoteReceived=${quoteReceived}）`); } catch(e) { throw new Error(`买入换算第 2 段失败（PCS 已换得 ${formatUnits(quoteReceived,18)} ${quoteToken} 留存钱包）: ${e.message}`); }`；
    `minOutAnchor = (expectedOutRaw && expectedOutRaw < quoteOutTokens) ? expectedOutRaw : quoteOutTokens`（更小则 log warning `minOut 锚取较低者（quote 域）: ...`）；`minOutputAmount = minOutAnchor * keepBps / 10000n`；
    `portalSwapData = encode swapExactInput [{inputToken:quoteToken, outputToken:tokenAddress, inputAmount:quoteReceived, minOutputAmount, permitData:'0x'}]`；`portalGasLimit = _resolveGasLimit({to:portalAddress,data:portalSwapData}, options.gasLimit || flapConfig.gasLimit, hardCap)`；log；
    `try { tx2 = _nonceGuard(() => portalContract.swapExactInput({...}, {gasLimit:portalGasLimit, gasPrice}), '交易'); log tx2.hash; receipt2 = await _awaitReceipt(tx2, '买入'); } catch(e) { throw new Error(`买入换算第 2 段失败（PCS 已换得 ${formatUnits(quoteReceived,18)} ${quoteToken} 留存钱包）: ${e.message}`); }`。
11. 实得 token 余额差 `_settleBalanceRead(tokenContract.balanceOf, after - balanceBefore > 0n, ...)` → `actualAmountOut`；log `✅ 购买成功（quote 换算）| 区块 ${receipt2.blockNumber} 实得 ...`；`_startPreApprove(tokenAddress, portalAddress, {maxGasPrice})`。
12. `totalGasUsed = (receipt1.gasUsed||0n)+(receipt2.gasUsed||0n)`；返回 `{success:true, transactionHash: receipt2.hash, blockNumber: receipt2.blockNumber, gasUsed: totalGasUsed.toString(), gasPrice: formatUnits(receipt2.gasPrice || gasPrice,'gwei'), amountIn: formatEther(amountInWei), actualAmountOut: formatUnits(actualAmountOut,18), expectedAmount: formatUnits(quoteOutTokens,18), protocol:'Flap Portal', method:'swapExactInput(PCS quote conversion)', quoteToken, txHashes:{pcsSwap:receipt1.hash, portalSwap:receipt2.hash}}`。
13. 外层 `buyToken` catch 统一 `{success:false, error, protocol:'Flap Portal'}`。注意两段式中途失败会把 PCS 已换得 quote 留存钱包并写入错误消息（不自动回滚/退款）。

#### 4.5.6 `sellToken(tokenAddress, amountOutWei, options={})`（L652-810）

1. `markActive traderSellStartAt`；stageHook；`tokenAddress=getAddress`；`if typeof amountOutWei!=='bigint' → BigInt(amountOutWei.toString())`；log `准备通过 Flap Portal 卖出: ${tokenAddress} 数量 ${formatUnits(amountOutWei,18)}`。
2. `tokenContract = _erc20Contract(tokenAddress, erc20Abi, this.signer)`；**并行 3 路**：`_assertDecimals18`、`tokenContract.balanceOf(wallet.address)`、`_resolveGasPrice(options.maxGasPrice)`；`markActive preludeDoneAt`。
3. 钳制：`if (amountOutWei > tokenBalance)` log warning `⚠️ 卖出数量超过余额，钳制为余额 | 请求 ... 余额 ...`，`amountOutWei = tokenBalance`；`if (amountOutWei <= 0n)` throw `卖出数量钳制后为 0（链上无余额）`。
4. 预授权 join key=`${token.toLowerCase()}|${portalAddress.toLowerCase()}`；有则 await。
5. `currentAllowance = await tokenContract.allowance(wallet.address, portalAddress)`；`markActive allowanceDoneAt`；若 `< amountOutWei`：log `授权 Portal 使用代币（MaxUint256 一次授权）...`；`approveData=encode approve(portalAddress,MaxUint256)`；`approveGasLimit=_resolveGasLimit({to:tokenAddress,data:approveData},100000,500000)`；`approveTx=_nonceGuard(() => tokenContract.approve(portalAddress,MaxUint256,{gasLimit,gasPrice}),'approve')`；`_awaitApproveReceipt(approveTx,'approve')`；log `✅ 授权完成`。
6. 报价与 bnbBefore 并行：`hasExpectedAnchor = options.expectedNativeOut !== undefined && !== null`；`Promise.all([ quote(tokenAddress, amountOutWei,'sell').then(ok/err), provider.getBalance(wallet.address) ])`；`bnbBefore=bnb`；
   - quote ok → `quoteOut`；
   - quote err → 若 `_isNativeToQuoteSwapNotSupported(error)` → `return await this._sellViaNonNativeQuote(tokenAddress, amountOutWei, options, {gasPrice})`；若 `hasExpectedAnchor` → log error `❌ quoteExactInput 失败且引擎提供了预期锚，fail-closed 拒绝卖出: ${msg}`，throw `quoteExactInput 失败（fail-closed 拒绝裸奔卖出）: ${msg}`；否则 log warning `预估失败（无预期锚，独立工具路径继续）: ${msg}`，继续（quoteOut 为 undefined）。
7. 若 `hasExpectedAnchor && quoteOut !== undefined && quoteOut > 0n`：`assertMinOut({expectedOut:options.expectedNativeOut, decimals:18, quoteOutRaw:quoteOut, minOutRatio, context:`flap sellToken ${tokenAddress}`})`；log `[预成交校验通过] ratio=... 报价净得=... BNB（minOutRatio=...）`。
8. `minOutputAmount = (quoteOut && quoteOut > 0n) ? (options.slippageTolerance ? quoteOut * BigInt(10000 - Math.round(options.slippageTolerance*100)) / 10000n : quoteOut * 9900n / 10000n) : 1n`（无报价时最小非零 1 wei；合约语义 minOutput>0）。
9. `sellSwapData = encode swapExactInput [{inputToken:tokenAddress, outputToken:ZeroAddress, inputAmount:amountOutWei, minOutputAmount, permitData:'0x'}]`；`gasLimit = _resolveGasLimit({to:portalAddress,data:sellSwapData}, options.gasLimit || 1500000, 2000000)`；`markActive estimateDoneAt`。
10. `markActive signStartAt`；log `执行 swapExactInput: token→BNB amount=... minOut=${formatEther(minOutputAmount)}`；`tx = _nonceGuard(() => portalContract.swapExactInput({...}, {gasLimit, gasPrice}), '交易')`；`markActive broadcastAt`；log hash；`receipt = _awaitReceipt(tx,'卖出')`；`markActive receiptAt`。
11. 实收：`gasCost = (receipt.gasUsed||0n) * (receipt.gasPrice || gasPrice)`；`bnbAfter = _settleBalanceRead(() => provider.getBalance(wallet.address), (after) => after > bnbBefore, `卖出 BNB 余额差 ${tokenAddress.slice(0,10)}`)`；`actualBnbReceived = bnbAfter - bnbBefore + gasCost`；log `✅ 卖出成功 | 区块 ${receipt.blockNumber} 实收 ${formatEther(actualBnbReceived)} BNB`。
12. 返回 `{success:true, transactionHash: receipt.hash, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed.toString(), gasPrice: formatUnits(receipt.gasPrice || gasPrice,'gwei'), amountOut: formatUnits(amountOutWei,18), actualReceived: formatEther(actualBnbReceived), protocol:'Flap Portal', method:'swapExactInput'}`。
13. 外层 catch：log error `❌ 卖出失败: ...`；返回 `{success:false, error:error.message, protocol:'Flap Portal'}`。

#### 4.5.7 非 BNB quote 且 `nativeToQuoteSwapEnabled===false` 卖出两段式 `_sellViaNonNativeQuote`（L819-945）

1. 无 `routerContract` → throw `PCS V2 Router 未初始化（prepare 未执行）`。
2. `state = await _getTokenQuoteState(tokenAddress)`；矛盾检查同买入（`NativeToQuoteSwapNotSupported 与 Portal 状态矛盾: quote=... nativeToQuoteSwapEnabled=...`）。
3. `quoteToken = state.quoteToken`；log `非 BNB 计价盘（${quoteToken}）nativeToQuoteSwap 未启用 → 走 quote 域卖出 + PCS 换算: token→quote→BNB`；`keepBps=_keepBps(options)`；`hasExpectedAnchor=...`。
4. `quoteOutQuote = await _quoteTokens(tokenAddress, quoteToken, amountOutWei)`；`!quoteOutQuote || <=0n` → throw `Portal token→quote 报价为 0（quote=${quoteToken}）`。
5. `quoteContract = _erc20Contract(quoteToken, erc20Abi, signer)`；`quotePath=[quoteToken, wbnb]`；**并行 4 路**：`_assertDecimals18(quoteToken)`、`quoteContract.balanceOf(wallet.address)`、`quoteContract.allowance(wallet.address, pcsRouter)`、`routerContract.getAmountsOut(quoteOutQuote, quotePath)`。
6. `bnbOutEst = routerOutArr[last]`；`!>0n` → throw `PCS 路由无有效报价（${quotePath.join('→')}）: ${String(bnbOutEst)}`。
7. 若 `hasExpectedAnchor`：`assertMinOut({expectedOut: options.expectedNativeOut, decimals:18, quoteOutRaw: bnbOutEst, minOutRatio, context:`flap sellToken(quote=${quoteToken}) ${tokenAddress}`})`；log `[预成交校验通过] ratio=... 报价净得=... BNB（quote 域换算，minOutRatio=...）`。
8. `await _approveMaxIfNeeded(quoteContract, quoteToken, pcsRouter, quoteRouterAllowance, gasPrice, 'quote→PCS')`（**在 bnbBefore 采样前**）。
9. `bnbBefore = await provider.getBalance(wallet.address)`。
10. 第 1 步 Portal token→quote：`minOutputQuote = quoteOutQuote * keepBps / 10000n`；≤0 → throw `Portal token→quote minOut 为 0，拒绝执行`；`sellSwapData=encode swapExactInput [{inputToken:tokenAddress, outputToken:quoteToken, inputAmount:amountOutWei, minOutputAmount:minOutputQuote, permitData:'0x'}]`；`portalGasLimit=_resolveGasLimit({to:portalAddress,data:sellSwapData}, options.gasLimit||1500000, 2000000)`；log `执行 swapExactInput: token→quote amount=... minOut=...`；`tx1=_nonceGuard(() => portalContract.swapExactInput({...},{gasLimit:portalGasLimit, gasPrice}),'交易')`；log hash；`receipt1 = await _awaitReceipt(tx1, '卖出')`（**label='卖出'**）。
    `quoteAfter = _settleBalanceRead(() => quoteContract.balanceOf(wallet.address), (after)=>after > quoteBalanceBefore, `卖出 quote 余额差 ${quoteToken.slice(0,10)}`)`；`quoteReceived = quoteAfter - quoteBalanceBefore`；`<=0` → throw `卖出换算 quote 到账为 0（tx=${receipt1.hash}）`。
11. 第 2 步 PCS quote→BNB（try/catch 包装，出错统一带「Portal 已卖出，钱包留存 ... 未换回 BNB」）：
    `routerOutSell = await routerContract.getAmountsOut(quoteReceived, quotePath)`；`bnbMinOut = last`；无效/≤0 → `PCS 路由无有效报价（..., quoteReceived=...）`；`minOutBnb = bnbMinOut * keepBps / 10000n`；≤0 → `PCS 卖出换算 minOut 为 0，拒绝执行`；`deadline=now+300`；`pcsSellData=encode swapExactTokensForETHSupportingFeeOnTransferTokens [quoteReceived, minOutBnb, quotePath, wallet.address, deadline]`；`pcsGasLimit=_resolveGasLimit({to:pcsRouter,data:pcsSellData},300000,800000)`；log；`tx2=_nonceGuard(() => routerContract.swapExactTokensForETHSupportingFeeOnTransferTokens(quoteReceived, minOutBnb, quotePath, wallet.address, deadline, {gasLimit:pcsGasLimit, gasPrice}),'交易')`；log hash；`receipt2 = await _awaitReceipt(tx2, '卖出换算')`；catch e → throw `卖出换算第 2 段失败（Portal 已卖出，钱包留存 ${formatUnits(quoteReceived,18)} ${quoteToken} 未换回 BNB）: ${e.message}`。
12. `gasCost1 = receipt1.gasUsed * (receipt1.gasPrice || gasPrice)`；`gasCost2 = receipt2...`；`totalGasWei=gasCost1+gasCost2`；`bnbAfter = _settleBalanceRead(getBalance, (after)=>after > bnbBefore, `卖出 BNB 余额差 ${tokenAddress.slice(0,10)}`)`；`actualBnbReceived = bnbAfter - bnbBefore + totalGasWei`；log `✅ 卖出成功（quote 换算）| 区块 ${receipt2.blockNumber} 实收 ...`。
13. `totalGasUsed = receipt1.gasUsed+receipt2.gasUsed`；返回 `{success:true, transactionHash:receipt2.hash, blockNumber:receipt2.blockNumber, gasUsed:totalGasUsed.toString(), gasPrice:formatUnits(receipt2.gasPrice||gasPrice,'gwei'), amountOut:formatUnits(amountOutWei,18), actualReceived:formatEther(actualBnbReceived), protocol:'Flap Portal', method:'swapExactInput(PCS quote conversion)', quoteToken, txHashes:{portalSell:receipt1.hash, pcsSwap:receipt2.hash}}`。
14. 外层 `sellToken` catch 统一返回 `{success:false, error, protocol:'Flap Portal'}`。

#### 4.5.8 其余方法（L948-979）

- `checkLiquidity(tokenAddress, amountIn, forEstimate=false)`：`amountInWei = bigint ? amountIn : parseEther(amountIn.toString())`；`quoteOut = quote(tokenAddress, amountInWei,'buy')`；返回 `{hasLiquidity: quoteOut>0n, message:'Flap Portal 内盘报价可用', estimatedAmountOut:formatUnits(quoteOut,18)}`；catch `{hasLiquidity:false, message:'Flap Portal 报价失败（毕业盘或不可交易）: ...'}`。
- `getTokenPrice(tokenAddress)`：`quoteOut = quote(tokenAddress, parseEther('1'),'buy')`；`<=0n` → `'0'`；返回 `formatEther(parseEther('1') / quoteOut)`（bigint 整除截断；BNB/token）。
- `getInfo()`：`{name:config.name||'Flap Portal', type:'flap-portal', platform:'flap', chain:'bsc', portalAddress, description:config.description||'Flap.sh Portal 内盘直连交易器（swapExactInput）'}`。

### 4.6 `PancakeSwapV2Trader`（毕业外盘卖出；引擎只用于毕业票/外盘自动&手工卖）

#### 4.6.1 常量/ABI/配置（L9-272）

- `PANCAKE_V2_ROUTER = 0x10ED43C718714eb63d5aA57B78B54704E256024E`；`PANCAKE_V2_FACTORY = 0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73`；`WBNB_ADDRESS = 0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c`。
- `QUOTE_CANDIDATES`（小写，顺序固定 L18-29）：WBNB、USDT `0x55d398326f99059ff775485246999027b3197955`、BTCB `0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c`、BTCB 正身 `0x7130d2a12f9bd5362f08013cd8c9bbe410505c1c`、ETH `0x2170ed0880ac9c78564b509826e207999377226f`、BUSD `0xe9e7cea3dedca5984780bafc599bd69add087d56`、CAKE `0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82`、SPCXB `0xbe9d156892e55e7154bcd3cb0fea677f9d3103e1`、QQQB `0x205812cdbed920aff76c6580abd681a46d11efc7`、SPYB `0x7138b48df7d98d7e3cc221bfe7192d0a178182d8`。
- `ROUTER_ABI`（L32-103）：`swapExactETHForTokens(uint256 amountOutMin,address[] path,address to,uint256 deadline) payable returns(uint256[])`；`swapExactTokensForETH(uint256 amountIn,uint256 amountOutMin,address[] path,address to,uint256 deadline) nonpayable returns(uint256[])`；`swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn,uint256 amountOutMin,address[] path,address to,uint256 deadline) nonpayable`；`getAmountsOut(uint256,address[]) view returns(uint256[])`；`getAmountOut(uint256,uint256,uint256) pure`；`getAmountIn(uint256,uint256,uint256) pure`。
- `FACTORY_ABI`: `getPair(address,address) view returns(address)`；`PAIR_ABI`: `getReserves() view returns(uint112,uint112,uint32)`, `token0()`, `token1()`；`ERC20_ABI`（L149-243）：name/approve/totalSupply/transferFrom/decimals/balanceOf/allowance/transfer/symbol/increaseAllowance/decreaseAllowance。
- `this.contracts = {router: 0x10ED..., factory: 0xcA14..., wbnb: 0xbb4C...}`；`initContracts()`：`routerContract = Contract(router, ROUTER_ABI, provider)`、`factoryContract = Contract(factory, FACTORY_ABI, provider)`（`provider` 由 `super(config)` 构造；异常 `Failed to initialize contracts: ...`）。
- `defaultGasLimit = config.gasLimit || 300000`；`defaultSlippage = config.slippage || 0.01`（小数，1%）；`maxSlippage = config.maxSlippage || 0.05`；`defaultDeadline = config.deadline || 300`（秒）。
- 缓存：`pairCache`（`discoverPair` 键 `${token.toLowerCase()}:${quote.toLowerCase()}`）、`tokenInfoCache`（decimals）、`_routeCache`（token 小写→`{pair,quote,buyPath,sellPath}`）、`_pairAddrCache`（排序小写 `a|b`→pair）。
- 日志 `log` 三参 `(experimentId||'trader','PancakeSwapV2Trader',message)`；`setLogger` 同前；`setWallet` 调 `super.setWallet`（+日志 `👛 钱包已设置: ...`；异常 `Failed to set wallet: ...`）。**不覆盖 `shareSignerFrom`**（基类共享，合约以 provider 建；发单经 `this.signer.sendTransaction`）。

#### 4.6.2 路由解析与纯计算（L345-543）

- `discoverPair(tokenAddress, quoteAddress=WBNB)`：缓存命中返回；`factory.getPair`；零地址 → throw `未找到代币 ${token} 与 ${quote} 的交易对`；缓存并 log `🔍 发现交易对: ${pair}`；异常 `发现交易对失败: ...`。
- `buildSellPath(tokenAddress, quoteToken=null)`（保留函数）：quote 非空且 lower≠WBNB → `[token, quote, WBNB]`；否则 `[token, WBNB]`。
- `_getPairAddress(tokenA, tokenB)`：排序 lower 键缓存；`factory.getPair`；缓存结果（含零地址，故零地址也会缓存）。
- `_resolveRoute(tokenAddress, amountIn, options={})`（L401-463，核心）：
  1) `rawPreferred = options.quoteAddress || options.quoteToken || null`；`preferred = trim().toLowerCase()`；`preferredLc = preferred && preferred !== ZERO ? preferred : null`（零地址视为未传）。
  2) 缓存：`cached=_routeCache.get(tokenLc)`；若 `cached && (!preferredLc || cached.quote===preferredLc)` 返回 cached。
  3) `candidates = unique([preferredLc, ...QUOTE_CANDIDATES])`（去空/去重，保序）。
  4) 对每个 candidate `_getPairAddress(tokenLc, q)`；`pair!==ZeroAddress` 收集 `{pair,quote}q`；空 → throw `未找到代币 ${tokenAddress} 与任何候选 quote（WBNB/USDT/BTCB/CAKE 等）的 V2 交易对`。
  5) 构造 routes：`quote===WBNB_LC` → `{pair,quote,buyPath:[WBNB_ADDRESS,tokenLc], sellPath:[tokenLc,WBNB_ADDRESS]}`；否则需 `_getPairAddress(WBNB_ADDRESS, quote)` 非零（否则跳过该 route，「无 WBNB 中转池」）；两条路径为 `[WBNB_ADDRESS, quote, tokenLc]` / `[tokenLc, quote, WBNB_ADDRESS]`。空 → throw `代币 ${tokenAddress} 的候选主池 quote 均无 WBNB 中转池，BNB 无法路由到达`。
  6) 选优：`if (preferredLc) chosen = routes.find(r => r.quote===preferredLc)`（权威 quote 直接用，**不试算**）；否则 `probe = amountIn && amountIn>0n ? amountIn : parseEther('0.01')`；对每个 route `getAmountsOut(probe, r.buyPath)` 取末端 out，取最大（`bestOut` 初值 `-1n`；失败 catch log warning `⚠️ 路径试算失败跳过（quote=${r.quote}）: ${msg}`）；全失败 → throw `代币 ${tokenAddress} 全部候选路径 getAmountsOut 均失败`。
  7) `_routeCache.set(tokenLc, chosen)`；返回 chosen。
  - 注意：路径元素地址大小写混用（`WBNB_ADDRESS` checksum、`quote`/`tokenLc` 小写）；编码时需保持值等价（ABI 地址无大小写差异；对拍 JSON 如直接输出 array 需注意测试断言：测试期望 `[WBNB_CHECKSUM, SPCXB(lower), TOKEN]`，其中 SPCXB 常量是小写、WBNB 是 checksum——即原样保留该字符形状）。
- `getPairReserves(pairAddress)`：`Contract(pair, PAIR_ABI, provider)`；并行？源码顺序 `getReserves()` 后 `token0()`、`token1()`（串行 await）；返回 `{reserve0,reserve1,token0,token1,pairContract}`；异常 `获取储备量失败: ...`。
- `getTokenDecimals(tokenAddress)`：缓存键原始 `tokenAddress`；`Contract(token, ERC20_ABI, provider).decimals()`；成功缓存 `{decimals}`；异常 `console.warn('获取代币精度失败，使用默认值 18: ...')` 返回 18。
- `calculateAmountOut(amountIn, reserveIn, reserveOut)`：`inFee = BigInt(amountIn)*997n`；`numerator = inFee*BigInt(reserveOut)`；`denominator = BigInt(reserveIn)*1000n + inFee`；返回 `numerator/denominator`（bigint 整除）。
- `calculateAmountIn(amountOut, reserveIn, reserveOut)`：`numerator = BigInt(reserveIn)*BigInt(amountOut)*1000n`；`denominator = BigInt(reserveOut - amountOut)*997n`；返回 `numerator/denominator + 1n`（reserveOut-amountOut 为 BigInt 减法；若 BigInt 输入合法）。
- 零 DB 探针实测：`calculateAmountOut(1e18,10e18,10e18)=906610893880149131`；`calculateAmountIn(1e18,10e18,10e18)=1114454474534715257`。

#### 4.6.3 余额/授权/校验/gas（L549-913, L1306-1484）

- `getBNBBalance()` 委托 `super.getBNBBalance()`，异常包装 `Failed to get BNB balance: ...`。
- `getPoolInfo(tokenAddress)`：`discoverPair(token)` → `getPairReserves` → 按 token0 是否 WBNB 取 wbnbReserve/tokenReserve；`totalLiquidity=parseFloat(formatEther(wbnbReserve))*2`；返回 `{address,token0,token1,bnbReserve:str,tokenReserve:str,totalLiquidity,isActive:wbnb>0&&token>0,fee:'3000'}`；异常 `Failed to get pool info: ...`。**只认 WBNB 对**（不支持非 WBNB 单跳；与 `_resolveRoute` 独立）。
- `getTokenBalance(tokenAddress)`：无钱包 throw `钱包未设置`；`Contract(token,ERC20_ABI,provider)`；`decimals = getTokenDecimals`；`balanceOf(wallet.address)`；返回 `formatUnits(balance, decimals)`；异常 `console.error('获取代币余额失败: ...')` 返回 `'0'`。
- `checkAllowance(tokenAddress)`：无钱包 throw；`allowance(wallet.address, PANCAKE_V2_ROUTER)`→string；异常 `检查授权失败: ...`。
- `approveToken(tokenAddress, amount=null)`（L643-698）：
  - 无钱包 throw；`tokenContract = Contract(token, ERC20_ABI, this.wallet)`（**runner=raw wallet**，仅用于 interface encoding/estimate）。
  - `approveAmount = amount || MaxUint256`（amount=0 也回落 Max）；
  - `estimatedGasLimit = await _safeEstimateGas({to:tokenAddress, from:wallet.address, data: encode approve(PANCAKE_V2_ROUTER, approveAmount)})`；`bufferedGasLimit = estimatedGasLimit * 120n / 100n`（+20%）；
  - console 输出授权详情；`approveGasPrice = await getOptimalGasPrice()`；
  - `signedTx = await _nonceGuard(() => this.signer.sendTransaction({to:tokenAddress, data:encode approve(...), gasLimit:bufferedGasLimit, gasPrice:approveGasPrice}), '交易')`；
  - `receipt = await signedTx.wait()`（**无超时、无 fastPoll/WSS**）；
  - 成功 log/console `✅ 代币授权成功: ${hash}`；返回 `{success:true, txHash, gasUsed: receipt.gasUsed, error:null}`；异常 `console.error('❌ 代币授权失败: ...')` 返回 `{success:false, txHash:null, error:msg}`。
- `ensureAllowance(tokenAddress, amount)`（L706-780）：
  - `currentAllowance = await checkAllowance(tokenAddress)`；`amountBigInt=BigInt(amount)`；`bufferAmount = amountBigInt * 110n / 100n`（+10%）；
  - 若 `BigInt(currentAllowance) >= bufferAmount`：**sleep 1000ms** 后复查 `finalAllowance`；`>= bufferAmount` → return true；否则继续授权流程；
  - `result = await approveToken(tokenAddress, MaxUint256)`；失败返回 false；
  - 成功：sleep 3000ms；循环 i=0..9：`checkAllowance`；若 `newAllowance >0 && >= amountBigInt` → sleep 2000ms 再最终检查 `>= amountBigInt` → return true；每次 `i<9` sleep 2000ms；
  - 10 轮失败：console.error 两行，`return false`；异常 `console.error('确保授权失败: ...')` return false。
- `_safeEstimateGas(tx)`（L788-896）：尝试 3 次，每次 `provider.estimateGas(tx)`；成功返回 bigint（兼容对象 gasLimit/toString/valueOf/gas/gasUsed/limit 形状）；每次失败 console.warn `⚠️ Gas估算尝试 #${attempt} 失败: ...`，非末次 sleep 2000ms；3 次后分析末次错误 lower：
  - 含 `transfer_from_failed`/`transfer helper`/`insufficient allowance`/`unauthorized`/`permit` → throw `Gas估算失败 - 授权问题: ${lastError.message}`；
  - 含 `execution reverted`/`revert`/`invalid opcode` → throw `Gas估算失败 - 交易执行错误: ${lastError.message}`；
  - 其它 → console.warn，返回 `BigInt(this.defaultGasLimit || 500000)`（保守默认）。
- `getOptimalGasPrice()`（L902-913）：`provider.getFeeData().gasPrice` 原样返回（**不受 maxGasPrice 钳制、无竞价、无下限**）；异常 warn `获取 Gas 价格失败，使用默认值: ...` 返回 `parseUnits('5','gwei')`。
- `_preTransactionValidation(tokenAddress, amount, spender)`（L1306-1416）：
  1) `checkAllowance` < amount → throw `交易前授权验证失败: 需要 ${amount}, 当前 ${currentAllowance}`；
  2) 创建 `Contract(token, ERC20_ABI, provider)`；`paused` 检查：`const paused = await tokenContract.paused?.(); if (paused) throw new Error('代币合约已暂停交易');` **被其自身 catch 吞掉**（实际不阻断，复刻行为）；`callStatic` 检查（ethers v6 Contract 无 callStatic → `if (!tokenContract.callStatic) return;` 直接跳过 transferFrom 模拟；测试为 `_preTransactionValidation` 打桩，不触达细节）；
  3) transferFrom 模拟（旧 ethers v5 形状 `tokenContract.callStatic.transferFrom(...)`；异常分类：`blacklist/blacklisted` → `地址在黑名单中，无法交易`；`paused/halt` → `代币交易已暂停`；`transfer limit/limit` → `超出转账限额`；`lock/vesting` → `代币被锁定，无法交易`；`execution reverted`/未知/合约实例无效 → 跳过继续）；**注意这是 rich-js 迁移遗留，在 ethers v6 下 `callStatic` 不存在 → 直接 return（跳过模拟）**（对拍须保持结论：实际不模拟）。
- `verifyTokenTransfer(receipt, tokenAddress)`（L1424-1454）：遍历 `receipt.logs`：`log.address.toLowerCase()===tokenAddress.toLowerCase()` 且 `topics[0]==='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'`；`amount=BigInt(log.data)`；`recipient='0x'+log.topics[2].slice(-40)`；若 recipient=wallet 且 amount>0 → log `✅ 确认收到代币: ...` 返回 true；否则 warn `⚠️ 未检测到代币转账记录` false；异常 false。
- `getTokenPrice(tokenAddress)`：`discoverPair`→reserves→WBNB/token；`oneToken=parseUnits('1',decimals)`；`bnbAmount=calculateAmountIn(oneToken, tokenReserve, wbnbReserve)`；返回 `formatEther(bnbAmount)`；异常 `console.error('获取代币价格失败: ...')` 返回 `'0'`。
- `checkLiquidity(tokenAddress, amount, isBuy=true)`：`discoverPair`→reserves；买入 reserve=token 侧，卖出 reserve=WBNB 侧；`threshold=Number(reserve)*0.1`；`tradeAmount = isBuy ? parseUnits(amount, decimals) : parseEther(amount)`；返回 `Number(tradeAmount) < threshold`；异常 console.error 返回 false。
- `getInfo()`：`{...super.getInfo(), contracts, type:'PancakeSwap V2', description:'Constant product AMM with simple liquidity pools'}`。

#### 4.6.4 `buyToken`（L922-1065）— 引擎当前不发 PCS 买（仅 PCS trader 独立能力/对拍须迁）

1. 无钱包 throw `钱包未设置`；`await _assertDecimals18(tokenAddress)`（fail-closed）；`return await _buyTokenInternal(tokenAddress, bnbAmount, options)`（**已删除自动重试 `_executeWithRetry`**，防双买；失败转 `{success:false, txHash:null, error}`）。
2. `_buyTokenInternal`：`options {slippage=defaultSlippage, gasLimit=defaultGasLimit, deadline=defaultDeadline}`；
   - `pairAddress=discoverPair(tokenAddress)`（**固定 WBNB**，不走 `_resolveRoute`）；`getPairReserves`；按 token0 取 wbnb/token reserve；
   - `amountIn = parseEther(bnbAmount)`（**注意 bnbAmount 是 UI 字符串/数字**）；`expectedOut = calculateAmountOut(amountIn, wbnbReserve, tokenReserve)`；
   - `slippageBps = Math.floor((1 - slippage) * 10000)`；`amountOutMin = expectedOut * BigInt(slippageBps) / 10000n`（**无 ×0.96**）；
   - `path=[WBNB_ADDRESS, tokenAddress]`；`deadlineTimestamp = Math.floor(Date.now()/1000) + Number(deadline)`；
   - `txData = encode swapExactETHForTokens [amountOutMin, path, wallet.address, deadlineTimestamp]`；
   - `estimatedGasLimit = _safeEstimateGas({to:PANCAKE_V2_ROUTER, data:txData, value:amountIn})`；`gasPrice=getOptimalGasPrice()`；`bufferedGasLimit=estimatedGasLimit*120n/100n`；
   - `signedTx = await _nonceGuard(() => this.signer.sendTransaction({to:PANCAKE_V2_ROUTER, data:txData, value:amountIn, gasLimit:bufferedGasLimit, gasPrice}), '交易')`；log hash；`receipt = await signedTx.wait()`；
   - `receipt.status===1`：log 成功；`tokenReceived = await verifyTokenTransfer(receipt, tokenAddress)`；返回 `{success:true, txHash:signedTx.hash, amountOut:expectedOut.toString(), amountOutMin:amountOutMin.toString(), gasUsed:receipt.gasUsed, tokenReceived, error:null}`（**无余额差实收**）；否则 throw `交易执行失败`；catch console.error `❌ 购买失败: ...` 返回 `{success:false, txHash:null, error}`。

#### 4.6.5 `sellToken` / `_sellTokenInternal`（L1075-1298）— 引擎毕业票外盘卖出主路径

1. `sellToken`（L1075-1096）：无钱包 throw `钱包未设置`；`await _assertDecimals18(tokenAddress)`（**在 try 内**）；`return await _sellTokenInternal(...)`；**外层 catch 捕获 `_assertDecimals18`/init 等异常**：log `❌ 卖出失败: ${error.message}`，返回 `{success:false, txHash:null, error:error.message}`（羊高案防线：异常必须以失败结果冒泡到引擎冷却/熔断，不能让引擎外层 catch 绕过；`_test_pancake_v2_sell_quote_units` 验证）。引擎 `_executeSellLive` 另包 try/catch 把 trader 抛异常转失败（双保险）。
2. `_sellTokenInternal`：
   - 无钱包 throw；解构 options `{slippage=defaultSlippage, gasLimit=defaultGasLimit, deadline=defaultDeadline}`。
   - `amountIn` 归一：`typeof tokenAmount === 'bigint'` → 直通；否则 `parseUnits(String(tokenAmount), 18)`（旧 bigint→string→parseUnits 乘 1e18 的 bug 已修，**bigint 必须直通**）。
   - 钱包异常自愈：若 `wallet.address === ZeroAddress || !wallet.address`：有 `config.privateKey` 则 `await this.setWallet(config.privateKey)`（重新建钱包；可能重新覆盖 signer），否则 throw `无法重新设置钱包：缺少私钥配置`。**注意**这是 JS 特例（正常流程不触发）。
   - `decimals = await getTokenDecimals(tokenAddress)`（辅助口径；入口已断言 18）；`tokenBalance = await getTokenBalance(tokenAddress)`（UI 字符串）；`tokenBalanceBigInt = parseUnits(tokenBalance||'0', decimals)`。
   - 余额检查：`difference = amountIn - tokenBalanceBigInt`；`difference > 1n` 时（允许 1 wei 误差）：`adjustedAmount = tokenBalanceBigInt > 1000n ? tokenBalanceBigInt - 1000n : tokenBalanceBigInt`；若 `adjustedAmount > 0n` → `amountIn = adjustedAmount`（warn 日志），否则 throw `代币余额严重不足: 实际 ${tokenBalance}, 差额 ${formatUnits(difference, decimals)}`。
   - BNB gas 余额检查：`bnbBalance = await getBNBBalance()`；`minBnbForGas = parseEther('0.001')`；`parseEther(bnbBalance||'0') < minBnbForGas` → throw `BNB余额不足以支付Gas: 当前 ${bnbBalance}, 建议至少 0.001 BNB`。
   - 授权：`allowanceOk = await ensureAllowance(tokenAddress, amountIn)`；false → throw `代币授权失败`。
   - 路由：`route = await _resolveRoute(tokenAddress, amountIn, options)`；`pairReserves = await getPairReserves(route.pair)`；token 侧储备仅诊断日志（`< amountIn` warn `⚠️ 池子流动性可能不足: ...`）。
   - **整路径报价**：`path = route.sellPath`；`quoteAmounts = await routerContract.getAmountsOut(amountIn, path)`；`expectedOut = quoteAmounts[last]`（末端 WBNB）。
   - `slippageBps = Math.floor((1 - slippage) * 10000)`；`amountOutMin = expectedOut * BigInt(slippageBps) * 96n / 1000000n`（即 `expectedOut * (1-slippage) * 0.96`；**0.96 税余量**；`_test_pancake_v2_sell_quote_units` 断言 `(EXPECTED_WBNB_OUT*8000*96)/1000000` for slippage=0.2）。
   - `deadlineTimestamp = Math.floor(Date.now()/1000) + Number(deadline)`。
   - `await _preTransactionValidation(tokenAddress, amountIn, PANCAKE_V2_ROUTER)`。
   - `bnbBefore = await provider.getBalance(wallet.address)`（**approve 完成后**；approve gas 不混入实收）。
   - `swapData = encode swapExactTokensForETHSupportingFeeOnTransferTokens [amountIn, amountOutMin, path, wallet.address, deadlineTimestamp]`；
   - `estimatedGasLimit = await _safeEstimateGas({to:PANCAKE_V2_ROUTER, from:wallet.address, data:swapData})`；`gasPrice=getOptimalGasPrice()`；`bufferedGasLimit=estimatedGasLimit*120n/100n`；
   - `signedTx = await _nonceGuard(() => this.signer.sendTransaction({to:PANCAKE_V2_ROUTER, data:swapData, gasLimit:bufferedGasLimit, gasPrice}), '交易')`；log hash；`receipt = await signedTx.wait()`；
   - `receipt.status===1`：log 成功；`bnbAfter = await provider.getBalance(wallet.address)`（**无 `_settleBalanceRead` 重读**）；`gasCost = (receipt.gasUsed||0n)*(receipt.gasPrice||gasPrice)`；`actualReceived = formatEther(bnbAfter - bnbBefore + gasCost)`；返回 `{success:true, txHash:signedTx.hash, amountOut:expectedOut.toString(), amountOutMin:amountOutMin.toString(), actualReceived, gasUsed:receipt.gasUsed, error:null}`；否则 throw `交易执行失败`。
   - 异常传播：`_sellTokenInternal` 不 catch（throw 到 `sellToken` catch → `{success:false,...}`）。注意 **PCS 路径没有 L1 assertMinOut、没有 dust 门（引擎层已挡）、没有 WSS/fast receipt、没有等待超时/不重发保证（`wait()` 无 timeout、无自动重发，但因无重试仍不双发；等待可无限挂起）**；`amountOut` 返回的是 `expectedOut`（调用时 expectedOut 变量是 `getAmountsOut` 末端；见代码 L1289）。

#### 4.6.6 引擎对 PCS 的调用契约（`_ensurePcsTrader` L5954-5965）

- 懒加载：`if (this._pcsTrader) return this._pcsTrader;`；`rpcUrl = this._trader.network?.rpcUrl`；`createTrader('pancakeswap-v2', rpcUrl ? {network:{rpcUrl}} : {})`；`setLogger(logger, experimentId)`；`await setWallet(this._trader.wallet.privateKey)`（首次 setWallet 自建 provider/wallet/signer）；`this._pcsTrader.shareSignerFrom(this._trader)`（**覆盖为共享 wallet+signer**，nonce 单一分配源）；log `PCS V2 trader 就绪（毕业票外盘卖）: ${wallet.address}`；返回。
- 调用选项（`_executeSellLive` L5060-5076）：`pcsRoute = trader === this._pcsTrader`；`pcsRoute` 时 `options = {slippage: Math.min(Math.max(this._liveSlippagePct / 100, 0.001), 0.5), quoteAddress: gradInfo.quoteToken || null, quoteToken: gradInfo.quoteToken || null}`（**不传 expectedNativeOut/minOutRatio**；注：PCS 卖出本来也不读 expectedNativeOut）。非 PCS 时 `{slippageTolerance: this._liveSlippagePct, maxGasPrice: this._liveMaxGasPriceGwei, minOutRatio: this._liveMinOutRatio, expectedNativeOut}`。

### 4.7 回执等待 / WSS 快回执 / TxSeenSignal（§4.2.5/§4.5 通用）

#### 4.7.1 `TxSeenSignal`（`TxSeenSignal.js`）

- `_waiters: Map<txHashLower, Array<(seen:boolean)=>void>>`；`notifyCount=0`, `wakeCount=0`。
- `notify(txHash)`（L28-37）：空/undefined → return（不计数）；`notifyCount++`；`key=String(txHash).toLowerCase()`；无 waiter → return；否则删 key、`wakeCount += waiters.length`，每个 `wake(true)`。
- `waitFor(txHash, timeoutMs)`（L46-66）：返回 Promise<boolean>；key lowercase；entry 复用或新建；`setTimeout(onTimeout, timeoutMs)`；`onTimeout` 从 entry splice 自身、空则删 key、resolve(false)；`wake(seen)` 清 timer + resolve(seen)；加入 map；**绝不 reject**；超时自清理无死条目。
- `pendingCount` getter。
- 注入：引擎 live 且 `_liveTxReceiptViaWss !== false`（默认开；显式 `live.txReceiptViaWss:false` 关）构造；collector `_onTickEmitted = (txHash) => this._txSeenSignal && this._txSeenSignal.notify(txHash)`（L1356-1357；collector 在 `_emitTick` 首行/发 tick 时同步调用；virtual/backtest 恒 null）；trader 构造后 `trader.txSeenSignal = this._txSeenSignal`（L1520）；BacktestEngine 零引用。

#### 4.7.2 `_awaitReceipt(tx, label)`（FourMeme L197-236；Flap L281-318，逐字同构）

```
timeoutMs = this.txWaitTimeoutMs ?? 120000
stop = { stopped:false }
fastPath = this._receiptFastPoll(tx.hash, stop)
wssPath  = this.txSeenSignal ? this._receiptViaWssSeen(tx.hash, timeoutMs) : null
try:
  receipt = await ( wssPath
    ? Promise.race([fastPath, wssPath, provider.waitForTransaction(hash,1,timeoutMs)])
    : Promise.race([fastPath, provider.waitForTransaction(hash,1,timeoutMs)]) )
catch error:
  isTimeout = lower(message).includes('timeout') || error.code === 'TIMEOUT'
  if !isTimeout: throw error
  receipt = await provider.getTransactionReceipt(hash)
  if !receipt:
    this.signer.reset()
    throw Error(`${label}确认超时(${timeoutMs/1000}s)，txHash=${tx.hash} —— 请人工核查链上终态（已停止等待，未重发防双买）`)
  log warning `${label} waitForTransaction 超时但回查已上链: ${hash} status=${receipt.status}`
finally:
  stop.stopped = true
if receipt.status !== 1: throw Error(`${label}链上执行失败(reverted): ${tx.hash}`)
return receipt
```
- 绝不自动重发；超时未上链 reset nonce 缓存（防漂移连环拒收）；`timeoutMs/1000` 做 JS 字符串插值（120000→`120`）。

#### 4.7.3 `_receiptFastPoll(hash, stop={})`（L244-261 / L326-343）

- `interval = fastReceiptPollMs ?? 120`；`maxMs = fastReceiptPollMaxMs ?? 10000`；`t0=Date.now()`；
- `while (!stop.stopped && Date.now()-t0 < maxMs)`：try `r = await provider.getTransactionReceipt(hash)`；若 r：log info `⚡ 快速回执 | 广播→receipt ${elapsed}ms: ${hash}`；返回 r；catch（单次 RPC 异常）忽略继续；`sleep(interval)`；
- 超窗返回**永续 pending** `new Promise(()=>{})`（让位同 race 的 waitForTransaction；不 reject）。

#### 4.7.4 `_receiptViaWssSeen(hash, timeoutMs)`（L270-285 / L349-364）

- `seen = await this.txSeenSignal.waitFor(hash, timeoutMs)`；`!seen` → 返回永续 pending；
- `interval = seenReceiptPollMs ?? 150`；`deadline = now + (seenReceiptPollMaxMs ?? 10000)`；
- `while (Date.now() < deadline)`：`r = await provider.getTransactionReceipt(hash)`（**注意无 try/catch**：若抛非 timeout 错误会直接 reject 该路径并赢得 race → `_awaitReceipt` catch 非 timeout 直接 throw，不 reset；JS 现状须复刻或由 Lead 裁定，O-6）；若 r → log info `⚡ WSS 快速回执 | seen→receipt ${elapsed}ms: ${hash}`，返回 r；sleep interval；
- 超窗返回永续 pending；**绝不用 WSS 见过冒充回执**（revert tx 无事件 log 永不 seen，仍走 waitForTransaction/fastPoll 拿 status=0）。

#### 4.7.5 固定文本/数值锚（测试锁定）

- 超时：`${label}确认超时(${timeoutMs/1000}s)，txHash=${tx.hash} —— 请人工核查链上终态（已停止等待，未重发防双买）`（含全角破折号与空格）。
- revert：`${label}链上执行失败(reverted): ${tx.hash}`。
- 日志：`⚡ 快速回执 | 广播→receipt ${ms}ms: ${hash}`、`⚡ WSS 快速回执 | seen→receipt ${ms}ms: ${hash}`。
- 默认 `txWaitTimeoutMs=120000`、`fastReceiptPollMs=120`、`fastReceiptPollMaxMs=10000`、`seenReceiptPollMs=150`、`seenReceiptPollMaxMs=10000`、`approveReceiptPollMs=150`、`approveReceiptPollMaxMs=30000`。

### 4.8 引擎 live 执行层（`FourMemeWssTradingEngine` + `AbstractTradingEngine` live 面）

#### 4.8.1 钱包解析与交易器初始化 `_initializeLiveTrader`（L1418-1549）

**钱包双源（三形态）**，读取 `this._experiment.config.wallet`：
1. 无 `walletConfig` → throw `live 实验缺少钱包配置 (config.wallet)`。
2. `walletConfig.executorId && walletConfig.privateKey` → throw `config.wallet.executorId 与 privateKey 互斥（钱包双源只能选一）`。
3. `executorId` 路径：
   - `dbManager.getClient().from('executors').select('name, address, auth_token, blockchain, reserve_native').eq('id', executorId).single()`；失败/无行 → throw `执行器加载失败: ${id} ${error?.message || '不存在'}`；
   - `executor.blockchain !== 'bsc'` → throw `执行器区块链不符: ${executor.blockchain}（BSC-only）`；
   - `_walletAddress = executor.address`；`_walletSource = 'executor:' + executor.name`；
   - `privateKey = new CryptoUtils().decrypt(executor.auth_token)`；失败 → throw `执行器私钥解密失败（auth_token 可能损坏）: ${err.message}`；
   - `reserveNative` 声明三级优先：**实验/当前 `_wsConfig.live.reserveNative` 存在（`hasOwnProperty`）最高** → 否则若 `executor.reserve_native != null && Number(...) >= 0` 覆盖 `_reserveNative` → 否则 base 默认 0.01。⚠实际生产路径：`_initializeDataSources` 开头 `_applyWsConfig(_mergedWsConfig())` 使 `_wsConfig.live` 恒含 base 的 `reserveNative:0.01`（或实验 live 对象），`hasOwnProperty` 恒真 → **executor 行 `reserve_native` 实际被遮蔽**；仅当 `_wsConfig.live` 无该键（如测试 harness 直接 `_applyWsConfig({})`，或 base/实验配置删键）才生效（`_test_live_executor_loading` [5] 即此形状）。见 O-23。
4. gang BAW 第三形态（仅 gang 平台放行，不迁边界）：`walletConfig.address && !walletConfig.privateKey && _wsPlatforms().includes('gang')`：校验 `/^0x[0-9a-fA-F]{40}$/` 否则 throw `BAW 钱包地址格式无效: ${walletConfig.address}`；`_walletAddress=address`；`_walletSource='baw'`。
5. 否则 `privateKey` 直配：缺 `address` 或 `privateKey` → throw `live 实验缺少钱包配置 (config.wallet.address / config.wallet.privateKey 或 config.wallet.executorId)`；`_walletAddress=walletConfig.address`；`_walletSource='config'`；`CryptoUtils().decrypt(walletConfig.privateKey)`；失败 throw `钱包私钥解密失败: ${error.message}`。

**发单 RPC 解析**（L1495-1510）：
- 优先级：`process.env.ANKR_HTTP_RPC_URL` → `process.env.ANKR_API_KEY` 构造 `https://rpc.ankr.com/bsc/${key}` → 从 `process.env.ANKR_WS_URL` 正则 `^wss:\/\/rpc\.ankr\.com\/bsc\/ws\/([0-9a-f]+)\/?$` 提取 key 构造同源 HTTP；命中则 `traderConfig.network = {rpcUrl: ankrHttpRpc}` 并 log info `发单 RPC: ANKR HTTP（与 WSS 同源账号）`；皆无则 warn `发单 RPC: 公共节点（未配置 ANKR_HTTP_RPC_URL/ANKR_API_KEY/ANKR_WS_URL，有限流风险）`（不带 network，由 BaseTrader 默认公共节点）。
- 透传 gas/税：`traderConfig.gasStrategy = (this._wsConfig.live||{}).gasStrategy`（有才设）；`gasBidMultiplier = this._liveGasBidMultiplier`；`gasBidMinGwei = this._liveGasBidMinGwei`；`maxTaxBps = this._liveMaxTaxBps`；log `⛽ live 执行层 | gas 竞价=${mult}×/最低 ${min} gwei/上限 ${maxGasPrice} gwei | 高税拒买阈值=${maxTaxBps} bps`。
- 基础 `traderConfig = {blockchain:'bsc', chain:'bsc'}`（BAW 另加 address/gangCli）。

**per-platform trader 构造**（L1517-1533）：
```
_liveTraderMap = new Map()
for platform of _wsPlatforms():
  trader = TraderFactory.createTrader(_liveTraderTypeFor(platform), traderConfig)
  trader.txWaitTimeoutMs = this._liveTxWaitTimeoutMs
  trader.txSeenSignal = this._txSeenSignal
  trader.setLogger(this.logger, this._experimentId)
  await this._postTraderInit(trader)     // 基类 no-op；gang 注入 alert hook（不迁）
  await trader.setWallet(privateKey)
  if (_liveTraderMap.size > 0) await trader.shareSignerFrom(this._trader)
  else this._trader = trader
  _liveTraderMap.set(platform, trader)
```
- `_liveTraderTypeFor(platform)`（L1395-1400）：`'flap'→'flap'`；`'gang'→'gang'`；其余 `_liveTraderType()`（基类 `'fourmeme'`；`FlapWssTradingEngine` 覆盖 `'flap'`）。`_wsPlatforms()`：`resolvePlatforms(experiment.config.platform)`（`'both'`→`['fourmeme','flap']`，顺序 fourmeme 先；Flap 子类恒 `['flap']`；Gang 恒 `['gang']`）。
- 地址一致性：`derivedAddress = this._trader.wallet?.address`；`!derivedAddress || lower !== _walletAddress.lower` → throw `钱包地址不一致: 私钥推导 ${derivedAddress} ≠ 配置 ${_walletAddress}` +（executor 来源加 `（执行器表数据损坏，检查 executors 行）`，否则 `（检查 config.wallet）`）。
- 连通性/锚定/预取：`nativeBalance = await this._trader.getNativeBalance()`；`await this._fetchBnbUsdOnce()`；`_prefetchLiveNonce()`（调用 `this._trader.signer.prefetchPendingNonce()` 若存在）；log info `✅ live 交易器就绪 | 钱包 ${wallet} 链上 ${native} BNB（reserve ${reserveNative}） BNB/USD≈${lastKnownBnbUsd} 滑点 ${slippagePct}% gas≤${maxGasPrice}gwei`。

**live 执行参数**（构造器 L261-284 + `_initializeDataSources` 重读实验 `_applyWsConfig` 覆盖；均取 `fourmemeWs.live`/`flapWs.live` 段）：
| 参数 | 默认值（config/default.json） | 字段 |
|---|---|---|
| reserveNative | 0.01 | `_reserveNative`（Decimal；experiment 覆盖；executor 覆盖实际被 `_mergedWsConfig()` 遮蔽，见 §4.8.1/O-23） |
| slippageTolerance | 20（百分比） | `_liveSlippagePct`（缺省 5） |
| maxGasPrice | 10（gwei） | `_liveMaxGasPriceGwei` |
| gasBidMultiplier / gasBidMinGwei | 4 / 0.2 | `_liveGasBidMultiplier` / `_liveGasBidMinGwei` |
| maxTaxBps | 300 | `_liveMaxTaxBps` |
| holdingsSyncMs | 300000 | `_liveHoldingsSyncMs` |
| sellFailureCooldownMs | 60000 | `_sellFailureCooldownMs` |
| minOutRatio | 0.5 | `_liveMinOutRatio` |
| maxPositionTokens | 0（不限） | `_liveMaxPositionTokens` |
| sellCircuitBreakerFailures | 5 | `_sellCbFailures` |
| sellCircuitBreakerCooldownMs | 1800000 | `_sellCbCooldownMs` |
| txWaitTimeoutMs | 120000 | `_liveTxWaitTimeoutMs` |
| txReceiptViaWss | 缺省 true（`!== false`） | `_liveTxReceiptViaWss` |
| buyCircuitBreakerFailures | 3（引擎缺省 3；default.json fourmemeWs.live **未列**→3） | `_buyCbFailures` |
| dustCloseValueBnb | 0.0001（flapWs.live 未列→引擎缺省 0.0001） | `_dustCloseValueBnb` |

#### 4.8.2 `_fetchBnbUsdOnce` / `_getBnbUsd` / 链上余额/现金对账（L1563-1665）

- `_fetchBnbUsdOnce()`：`ethers.Contract('0x10ED43C718714eb63d5aA57B78B54704E256024E', ['function getAmountsOut(uint256 amountIn,address[] path) view returns(uint256[] amounts)'], this._trader.provider)`；`getAmountsOut(parseEther('1'), [WBNB 0xbb4..., USDT 0x55d398326f99059fF775485246999027B3197955])`；`rate=Number(formatUnits(amounts[1],18))`；`rate>0` → `_lastKnownBnbUsd=rate`；异常 warn `BNB/USD 直读失败（沿用缓存 ${last}）: ${msg}`。
- `_getBnbUsd()`：遍历 `_collectors`，`c.getBnbUsd()>0` → 更新 `_lastKnownBnbUsd` 返回；否则返回 `_lastKnownBnbUsd`。
- `_getOnChainTokenBalance(tokenAddress)`：`Contract(token,['function balanceOf(address) view returns(uint256)'], this._trader.provider).balanceOf(this._trader.wallet.address)`；`Number(formatUnits(balance,18))`；异常 warn `链上余额查询失败 | ${token} ${msg}` 返回 null。
- `_reconcileLiveCash()`：`rate=_getBnbUsd()`；`portfolio = PM.getPortfolio(_portfolioId)`；`!portfolio || !(rate>0)` → return；`native = new Decimal(await trader.getNativeBalance())`；`portfolio.cashBalance = Decimal.max(0, native.sub(_reserveNative)).mul(rate)`。
- `_liveRecordTrade(direction, signal, tokenAmount, priceUsd)`（L1630-1666）：
  - try `return await this._portfolioManager.executeTrade(this._portfolioId, signal.tokenAddress, direction, tokenAmount, priceUsd, 0)`（**fee=0**；priceUsd=USD 名义；tokenAmount 可 Decimal/Number）。
  - catch firstError：
    - 若 `direction==='sell' && /Insufficient token balance/.test(firstError.message||'')`：取 portfolio `positions.get(String(signal.tokenAddress).toLowerCase())`；`heldDec = position ? new Decimal(position.amount) : new Decimal(0)`；`sellDec = new Decimal(tokenAmount)`；若 `heldDec.gt(0) && sellDec.gt(heldDec) && sellDec.minus(heldDec).div(heldDec).lte(1e-9)` → log warning `卖出记账数量 ${sellDec} 略超账面 ${heldDec}（相对差≤1e-9），钳到账面持有量重试`；`tokenAmount = heldDec`（Decimal 原值）；
    - log warning `记账失败（${firstError.message}），对账修正 cash 后重试`；`await this._reconcileLiveCash()`；重试 `executeTrade(..., 0)`；catch secondError → log error `记账失败（链上已成交，持仓账目待 _syncHoldings 对账）: ${secondError.message}`；返回 null。
  - 记账失败**不改变链上成功语义**。
- `_syncHoldings()`（L1886-1912，5min interval）：`! _isLive || !_trader` return；遍历 portfolio positions：amount>0 → onChainQty；null skip；`<=0` warn `⚠️ 链上余额为 0（可能已外部处置），账面 ${position.amount}——卖出触发将失败 | ${token}`；偏差 >1% warn `⚠️ 持仓偏差>1%：链上 ${onChainQty} vs 账面 ${position.amount} | ${token}`；最后 `rate>0` 时 log info `对账 | 链上 ${native.toFixed(4)} BNB ≈ ${native*rate USD} USD vs cash ${portfolio.cashBalance.toFixed(2)}（持仓 ${positions.size} 个）`。**只告警不改账不卖**。

#### 4.8.3 重启持仓恢复 `_loadHoldingsLive`（L6527-6609）

1. `trades = await dataService.getTrades(experimentId,{limit:10000})`；按 `createdAt`（Date）升序排序。
2. 重放（逐 trade）：
   - `!trade.success` skip；
   - `isBuy = (trade.tradeDirection || trade.direction) === 'buy'`；
   - `qty = Number(isBuy ? trade.outputAmount : trade.inputAmount) || 0`；`price = Number(trade.unitPrice) || 0`；
   - **卡账本重放独立于 qty/price 校验**：`cardAfter = Number(trade.metadata?.cardTrade?.after)`；finite 时 `>0` → `_tokenCards.set(tokenAddress, cardAfter)`，否则 delete；
   - `!(qty>0) || !(price>0)` → continue；
   - `entry = book.get(addr) || {qty:0,costUsd:0,lastBuy:null}`；buy：`qty += qty; costUsd += qty*price; lastBuy={priceUsd:price,timeMs:new Date(createdAt).getTime(),metadata:trade.metadata||null}`；sell：若 `entry.qty>0`：`remainRatio = max(0,(entry.qty-qty)/entry.qty)`；`costUsd *= remainRatio; qty *= remainRatio`；book 写回。
3. 链上对账（对每个 `entry.qty>0`）：
   - `avgPriceUsd = costUsd / qty`；`onChainQty = await _getOnChainTokenBalance(token)`；
   - `onChainQty !== null && <=0` → warn `⚠️ 恢复跳过：链上余额为 0（已外部处置）| ${token} 账面 ${entry.qty}`；**skip**（不建仓/不删账面）；`finalQty = onChainQty ?? entry.qty`；`onChainQty !== null && |onChainQty-entry.qty|/entry.qty > 0.01` → warn `⚠️ 恢复数量偏差>1%：链上 ${onChainQty} vs 账面 ${entry.qty}（以链上为准）| ${token}`；
   - positions.push `{tokenAddress, amount: finalQty, price: avgPriceUsd || entry.lastBuy?.priceUsd || 0}`；anchorSources.push `{tokenAddress, avgPriceUsd, lastBuy}`。
4. `await _reconcileLiveCash()`（cash=链上可用 BNB USD 等值）。
5. 若有 positions：`await PM.setInitialPositions(portfolioId, positions)`；`await _restoreHeldTokenPoolState(anchorSources.map(a => ({tokenAddress, buyPriceUsd: avgPriceUsd || lastBuy?.priceUsd || 0, buyTime: lastBuy?.timeMs || Date.now(), pointType: lastBuy?.metadata?.pointType ?? null})))`。
6. **恒打印**：`log info 📦 live 持仓恢复完成: ${positions.length} 个代币, cash=${cashStr} USD 名义（BNB/USD≈${this._getBnbUsd()}）`（N=0 也有该行；恢复跳过行须人工核对）。
7. 外盘：`if (_externalMarketWatcher) await _registerGraduatedHoldingsForExternalMarket()`（重启后已毕业持仓挂 watcher）。
- `_restoreHeldTokenPoolState(heldTokens)`（L6617-6700）：`dataService.getTokensMetaForRestore(experimentId, addresses)`；逐 token：`registerToken(tokenAddress, {createdAtMs: created_at?ms:undefined, totalSupply: Number(raw_api_data?.totalSupply)||0, symbol: meta.token_symbol||'', creatorAddress: meta.creator_address || raw_api_data?.creator || null, createTxHash: meta.raw_api_data?.txHash || null, platform: meta.platform || undefined})`；`restorePlatform = meta.platform || (_wsPlatforms().length===1 ? _wsPlatforms()[0] : null)`（双平台缺列=null 不冒充，卖侧分派 fail-closed throw）；`tokenPool.addToken({token, chain:'bsc', platform:restorePlatform, data_source:'wss', name:raw_api_data?.name||'', symbol, created_at:createdAtSec, current_price_usd:null, creator_address})`；`buyTime = _buyTime || Date.now(); bpu = buyPriceUsd || 0`；`tokenPool.markAsBought(tokenAddress,'bsc',{buyPrice:bpu,buyTime})`；`_restoreAnchors.set(tokenAddress,{buyPriceUsd:bpu,buyTime,pointType:pointType ?? null})`（首个可靠 tick 在 `_onFactorsUpdated` 落锚：`setBuyState` + `markBoughtByPointType(tokenAddress, anchor.pointType || null)`；日志含 `买入臂=`）。

#### 4.8.4 买入 live `_executeBuyLive`（L4769-4954）

**调用入口**：`_executeBuy`（L4492-4495）`if (this._isLive) return this._executeBuyLive(signal, signalId, metadata)`；`processSignal`（L6000-6160）落/创建 signal（live 异步队列 `_enqueueSignalInsert`，§4.8.8）→ `_executeBuy` → `_updateSignalStatus`。

**前置（按序）**：
1. `latencyTrace.markActive(tokenAddress,'liveExecStartAt',Date.now())`。
2. 金额：`amountInBNB = _buyAmountFor(signal)`（L5972-5986：优先级 `manualAmountBnb`（finite>0 直接用，不记卡） → 卡牌模式 `_perCardBNB * cards(缺省1) * quota.ratio`（`_pointTypeCardQuotaFor`；ratio 1 走原表达式） → 非卡 `_tradeAmount * quota.ratio`）；`!(amountInBNB>0)` → return `{success:false, reason:'tradeAmount 未配置或为 0'}`（不计熔断）。
3. 卡账本：`_cardsEnabled && signal.manualAmountBnb == null` → `cardsN = signal.cards != null ? signal.cards : 1`；`before = _tokenCards.get(addr) || 0`；`cardTrade={cards:cardsN,before,after:before+cardsN}`。
4. 持仓数上限：`_liveMaxPositionTokens > 0 && !this._getHolding(addr)`：`heldCount = _getAllHoldings().filter(h=>Number(h.amount)>0).length`；`heldCount >= limit` → return `{success:false, reason:'持仓数已达上限 ${limit}（当前 ${heldCount}），拒绝新开仓 | ${signal.symbol}'}`（只在**新开仓**拦；已有持仓加仓不拦；不计熔断/不写 trade）。
5. 链上资金检查：
   - LAT-6 预取：`_takeNativeBalancePrefetch(tokenAddress)`（匹配 token + epoch + ≤5000ms；否则 null 并清槽）；命中则 `await` promise（`{ok,value}`；`ok` 才用，mark `balanceCheckPrefetchStartAt/DoneAt`）；未命中 `_nativeBalRaw = await this._trader.getNativeBalance()`；随后 **`_nativeBalanceEpoch = (this._nativeBalanceEpoch||0) + 1`**（使其它在途预取失效）；
   - `nativeBalance = new Decimal(_nativeBalRaw)`；mark `balanceCheckDoneAt`；若 `nativeBalance.lt(new Decimal(amountInBNB).plus(this._reserveNative))` → return `{success:false, reason:'链上余额不足: 实际 ${nativeBalance.toString()}, 需要 ${amountInBNB}+reserve ${this._reserveNative}'}`（不计熔断；**reserveNative 计入**）。
6. `amountInWei = ethers.parseEther(String(amountInBNB))`。
7. L1 锚：`bnbUsd = _getBnbUsd()`；`signalPriceUsd = signal.price || 0`；`expectedTokenOut = (bnbUsd>0 && signalPriceUsd>0) ? new Decimal(amountInBNB).mul(bnbUsd).div(signalPriceUsd).toNumber() : null`（**缺失传 null → trader `assertMinOut` throw → 买失败计入连败！**）。
8. `options = {slippageTolerance: _liveSlippagePct, maxGasPrice: _liveMaxGasPriceGwei, minOutRatio: _liveMinOutRatio, expectedTokenOut}`。
9. log info `📡 live 买入 | ${symbol} ${amountInBNB} BNB（滑点 ${slippage}% gas≤${max}gwei）`；mark `buyCallStartAt`；`buyResult = await _liveTraderFor(signal.tokenAddress).buyToken(signal.tokenAddress, amountInWei, options)`；mark `buyCallEndAt`。

**失败分支**：
```
if (!buyResult.success):
  if (!buyResult.preflightReject) _registerBuyFailure(signal, buyResult.error)
  else log info `preflight 拒单（不计熔断）| ${symbol} | ${error前160}`
  log warn `❌ live 买入失败 | ${symbol} ${token} | ${(error||'live 买入交易失败').slice(0,300)}`   // 单次失败必打
  return { success:false, reason: buyResult.error || 'live 买入交易失败' }
```
**成功分支**：
10. `actualTokenAmount = parseFloat(buyResult.actualAmountOut)`；非有限或 ≤0 → fallback `_estimateBuyTokenOut(amountInBNB, signal.price||0, bnbUsd)`（L4957-4961：`!(price>0)||!(bnbUsd>0)`→0；否则 `new Decimal(amountInBNB).mul(bnbUsd).div(signalPriceUsd).toNumber()`；与 expectedTokenOut 同公式 ×bnbUsd），log warn `实际成交数量未知（receipt 解析失败），按信号价估算 ${...}`；若仍 `!(>0)` → return `{success:false, reason:'成交数量无效: ${buyResult.actualAmountOut}'}`（**注意此早退不调 `_registerBuyFailure`、不删连败**）。
11. `actualPriceUsd = bnbUsd>0 ? new Decimal(amountInBNB).mul(bnbUsd).div(actualTokenAmount).toNumber() : (signal.price||0)`；`actualPriceBnb = new Decimal(amountInBNB).div(actualTokenAmount).toNumber()`。
12. `await this._liveRecordTrade('buy', signal, actualTokenAmount, actualPriceUsd)`；mark `recordTradeDoneAt`。
13. 构造 `Trade`（entities；字段）：
    - `experimentId, signalId, tokenAddress, tokenSymbol: signal.symbol, tradeDirection:'buy', tradeStatus:'success', success:true, isVirtualTrade:false, inputCurrency:'BNB', outputCurrency:signal.symbol, inputAmount:String(amountInBNB), outputAmount:String(actualTokenAmount), unitPrice:String(actualPriceUsd), txHash: buyResult.transactionHash || buyResult.txHash || null, gasUsed: buyResult.gasUsed || null, gasPrice: buyResult.gasPrice || null, executedAt:new Date()`
    - `metadata`: `{...metadata, ...(signal?.metadata?.pointType?.type ? {pointType: signal.metadata.pointType.type} : {}), ...(_livePtQuota.configured ? {pointTypeCardQuota:{type,ratio,legCards: signal.cards != null ? signal.cards : 1}} : {}), txHash, bnbUsd, amountInBnb:String(amountInBNB), ...(cardTrade?{cardTrade}:{}), protocol: buyResult.protocol || 'FourMeme TokenManager2', method: buyResult.method || 'buyTokenAMAP'}`
    - `metadata` 继承自 `processSignal`：`{signalId, loopCount, timestamp ISO, factors: signal.factors || null, ...(externalMarket ? {externalMarket}:{})}`。
14. `await _awaitSignalRowReadyForTrade(this, signal, signalId)`（等异步 signal INSERT；失败打 `SignalRowLost` error；见 §4.8.8）；`tradeId = await _liveSaveTradeRow(this, trade, 'buy', signal, txHash)`（§4.8.5）；mark `tradeRowSavedAt`。
15. log info `✅ live 买入成交 | ${symbol} tx=${trade.txHash} 得 ${actualTokenAmount} @ ${actualPriceUsd.toExponential(4)} USD`。
16. `if (cardTrade) this._tokenCards.set(tokenAddress, cardTrade.after)`；`_roundLedger.set(tokenAddress, {buyUsd: bnbUsd>0 ? new Decimal(amountInBNB).mul(bnbUsd).toNumber() : amountInBNB, sellUsdGross:0, buyTime:Date.now(), legCount:0})`；`_buyFailStreak.delete(tokenAddress)`（成功清零连败——2 败 1 成翻正）。
17. 返回 `{success:true, tradeId, txHash: trade.txHash, trade, priceUsd: actualPriceUsd, priceBnb: actualPriceBnb}`。
- 外层 catch：log error `异常 | ${error.message}`；`_registerBuyFailure(signal, error.message)`；返回 `{success:false, reason: error.message || 'live 买入执行异常', error: error.message}`。
- **上游买成功后**（`_evaluateBuyPath` L3394-3487）：`markAsBought(token,{buyPrice:result.priceUsd||latestPrice,buyTime:Date.now()})`；`recordStrategyExecution`；`FA.setBuyState({buyPriceBnb: firePriceBnb||state.currentPriceBnb||0, buyPriceUsd: execPriceUsd, buyTime: Date.now(), buySignalAt: signal.timestamp.getTime(), buyExecutedPriceBnb: result.priceBnb ?? null})`；`markBoughtByPointType(signal.metadata.pointType?.type || null)`；`markEntryActivity`（resume 用 `signalRegisteredAt` 否则 signal.timestamp）；`markEntryWeakZhuang`；`_premiseArmAtFill`；repeat 腿 `markRebought`；`_resetAccountRecheckFor`；`_resetGmgnEntryFor`；`_recordGmgnEntryBuyObs`；burstCooldown arm/记录；live `_queueTokenStatusWrite(token,'bought')`（不 await，先排队）；finally 清 `_buyingTokens`、清预取、latency finish/日志/metadata 写队列。

#### 4.8.5 链上成交行落库与成功语义 `_liveSaveTradeRow` / `_awaitSignalRowReadyForTrade`（L62-103）

- `_awaitSignalRowReadyForTrade(self, signal, signalId=null)`：若 `signal._signalRowReady` 存在则 `await`，`latencyTrace.markActive(token,'signalRowReadyAt',Date.now())`；若结果 `!r || r.ok !== true` → `logger.error(expId,'SignalRowLost', 'signal 行未落库（trade 行 FK 将失败，交易按成功收口）| symbol signalId=...')`（不 throw）。
- `_liveSaveTradeRow(self, trade, direction, signal, txHash)`：try `return await trade.save()`；catch：按 direction（`'buy' | 'sell' | 'dust'`）附加人工核对后果文案：
  - buy：`⚠需人工核对：买入行缺失=重启恢复看不到该仓位（_loadHoldingsLive 只重放 trades 行，不扫链上余额），请对照 txHash 补 trades 行`
  - dust：`⚠需人工核对：粉尘清账行缺失=重启后该粉尘仓会复活并再走一次粉尘清理，请补 trades 行`
  - sell：`⚠需人工核对：卖出行缺失=重启恢复会按账面仍持仓（对账见链上余额 0 跳过并告警）、盈亏统计缺此笔，请对照 txHash 补 trades 行`
  - `self.logger.error(self._experimentId, '_liveTradeRow', '📛 [LIVE_TRADE_ROW_LOST][' + direction + '] 链上已成交但 trade 行落库失败（交易按成功收口，不回滚不重发） | symbol token tx=... | 异常: ... | ' + consequence)`；**返回 null 不 throw**。
- 上层（买/卖/粉尘）按成功收口（卡账本/轮账本/markAsSold/updateTokenStatus/clearBuyState 照常），不重发不重买；`LIVE_TRADE_ROW_LOST` 计数须人工核（runbook）。

#### 4.8.6 卖出 live `_executeSellLive` + 总控 `_executeSell`（L4547-4750, L4990-5210）

**`_executeSell` 总控**（L4547）：
- `holding = _getHolding(addr)`；无或 amount<=0 → `{success:false, reason:'无持仓'}`；`sellPct = signal.sellPercentage ∈ (0,1] ? value : 1`；`qtyBefore = Number(holding.amount)`；
- live → `result = await _executeSellLive(signal, signalId, metadata, holding, sellPct, traderOverride)`；virtual → 虚拟记账（别的 spec）。
- 成功收口：
  - `_sellCooldownUntil.delete(addr); _sellFailStreak.delete(addr)`；
  - `qtySold = result.qtySold ?? virtualAmountDec ?? Number(qtyBefore)*sellPct`；
  - `sellPrice = result.priceUsd ?? (signal.price||0)`；`legProceedsUsd = (result.bnbReceived != null && >0) ? new Decimal(result.bnbReceived).mul(_getBnbUsd()||0).toNumber() : (sellPrice>0 ? qtySold*sellPrice : 0)`；
  - `fullyClosed = Number(_getHolding(addr)?.amount ?? 0) <= 0`；
  - 卡账本：`if (signal.cardTrade)`：`after>0` set 否则 delete；`else if (fullyClosed) delete`（部分比例卖不动卡数）；
  - 轮账本：取 `_roundLedger` 否则 `{buyUsd:0,sellUsdGross:0,buyTime:Date.now(),legCount:0}`；`sellUsdGross += legProceedsUsd`；`legCount++`；
  - `fullyClosed`：若 token.buyTime → `addCompletedPair(addr, chain, {buyTime, sellTime:Date.now(), returnRate:(sellGross-buy)/buy*100, pnl: sellGross-buy})` 并 log `已完成交易对（全清 ${legCount} 腿归并） | ...`；删 `_roundLedger`；`tokenPool.markAsSold`；若 `_tokenStatusWriteChains` 有该 token → await（保 bought→sold 顺序）；`dataService.updateTokenStatus(expId, addr, 'sold')`；`FA.clearBuyState(addr,'default')`；若外盘 managed 含该 token → `_disarmExternalMarketWatch(addr)`；
  - 否则：写回 `_roundLedger`；log `部分卖出 ${pct*100}% | ... 余仓=...${cardTrade?` 余卡=${...}`:''}`。
- 失败分支（仅 live，`else if (this._isLive)`）：
  1. `result?.externalDisposal`：`_sellCooldownUntil.set(addr, Date.now()+_sellCbCooldownMs)`；log error `⛓️ 链上余额为 0（外部处置，不计熔断连败）| ${symbol} 账面 ${result.reason}，长冷却 ${cooldown/60000}min，请人工核查仓位`；`_notifyLiveAlert('⛓️ 外部处置仓位', '${symbol} 链上余额为 0（可能钱包外已卖出/转走），账面仍记持仓。已长冷却 ${min}min（不计熔断）。请人工核查持仓 ${addr}')`；return result（**不增连败**）。
  2. `result?.graduatedManual`：cooldown 长冷却；log info `🎓 gang 毕业票人工处置中（不计熔断，长冷却 ...）| ...`；return result。
  3. 普通失败：
     `streak = (_sellFailStreak.get(addr)||0)+1; _sellFailStreak.set(addr,streak)`；
     `cooldownMs = _sellFailureCooldownMs`；若 `streak >= _sellCbFailures` → `cooldownMs = _sellCbCooldownMs`；log error `🛑 卖出熔断 | ${symbol} 连续失败 ${streak} 次（阈值 ${_sellCbFailures}），长冷却 ${_sellCbCooldownMs/60000}min，请人工核查（${result?.reason||'未知原因'}）`；`_notifyLiveAlert('🛑 卖出熔断', '${symbol} 连续卖出失败 ${streak} 次，已长冷却 ${min}min。原因: ${reason||'未知'}。请人工核查持仓 ${addr}')`；否则 log warn `live 卖出失败（连败 ${streak}/${_sellCbFailures}），冷却 ${_sellFailureCooldownMs/1000}s | ${symbol} ${reason||''}`；
     `_sellCooldownUntil.set(addr, Date.now()+cooldownMs)`。
- catch 外层：`{success:false, reason: error.message}`（注意此分支不写冷却/连败——`_executeSellLive` 内已转失败结果；仅异常路径）。

**`_executeSellLive(signal, signalId=null, metadata={}, holding, sellPct=1, traderOverride=null)`**（L4990-5164）：
1. `markActive liveExecStartAt`；`holdingDec = new Decimal(holding.amount)`（账面原值；全清记精确清零用）；`amountToSell = holdingDec.mul(sellPct).toNumber()`；`qtySold = amountToSell`。
2. **并行**：`onChainQty = _getOnChainTokenBalance(addr)`、`gradInfo = _liveGraduatedInfo(addr)`；mark `balanceReadDoneAt`。
3. 链上余额核对：`onChainQty !== null && onChainQty < amountToSell`：
   - `onChainQty <= 0` → return `{success:false, reason:`链上余额为 0（可能已外部处置），账面 ${amountToSell}`, externalDisposal:true}`（**先于粉尘门**）；
   - 否则 log warn `账面 ${amountToSell} > 链上 ${onChainQty}，按链上数量卖出 | ${symbol}`；`qtySold = onChainQty`。
4. `amountOutWei = ethers.parseUnits(qtySold.toFixed(18), 18)`（trader bigint 分支内含 6 位舍入；`qtySold.toFixed(18)` 可能带科学？`: number.toFixed(18)` 最多 18 位小数；极大数 toFixed 可能出指数但 JS `Number.toFixed` 对 ≥1e21 返回指数串 → parseUnits 失败；现实数量远小于；O-20 记录）。
5. L1 锚：`bnbUsdSell = _getBnbUsd()`；`signalPriceUsdSell = signal.price || 0`；`expectedNativeOut = (bnbUsdSell>0 && signalPriceUsdSell>0) ? new Decimal(qtySold).mul(signalPriceUsdSell).div(bnbUsdSell).toNumber() : null`（任一缺失→null 降级相对滑点锚）。
6. **粉尘残仓清理门**（ELON2028 案；先于毕业路由）：
   `if (this._dustCloseValueBnb > 0 && expectedNativeOut != null && expectedNativeOut < this._dustCloseValueBnb)` → `return await this._closeDustPosition(signal, signalId, metadata, holding, expectedNativeOut)`（严格 `<`；恰线不走粉尘；`dustCloseValueBnb=0` 关门；锚缺失 `expectedNativeOut=null` fail-open 照发链上；部分卖腿命中同样整仓清账）。
7. 毕业票 PCS 路由：
   `let trader = traderOverride || null`；
   `if (!trader && gradInfo.graduated)`：
   - gang 人工拦截（不迁）：`if (this._graduatedManualIntercept(signal, gradInfo)) return {success:false, reason:'gang 毕业票人工处置（BAW 不适用外盘，已告警）', graduatedManual:true}`；
   - `trader = await this._ensurePcsTrader()`；log info `毕业票自动卖路由 PCS V2 外盘 | ${symbol} ${addr}`。
   `pcsRoute = trader && trader === this._pcsTrader`；
   `options = pcsRoute ? {slippage: Math.min(Math.max(this._liveSlippagePct/100, 0.001), 0.5), quoteAddress: gradInfo.quoteToken || null, quoteToken: gradInfo.quoteToken || null} : {slippageTolerance: this._liveSlippagePct, maxGasPrice: this._liveMaxGasPriceGwei, minOutRatio: this._liveMinOutRatio, expectedNativeOut}`。
8. log info `📡 live 卖出 | ${symbol} ${qtySold}（滑点 ${_liveSlippagePct}%${pcsRoute?'，PCS 外盘':''}）`；mark `sellCallStartAt`；`try { sellResult = await (trader || _liveTraderFor(addr)).sellToken(addr, amountOutWei, options); mark sellCallEndAt } catch (err) { log error `trader.sellToken 抛异常 | ${symbol} ${err.message}`；return {success:false, reason: err.message || 'live 卖出异常'} }`（**trader 抛异常必转失败结果，不能冒泡到 `_executeSell` 外层 catch 绕过冷却/熔断**）。
9. `if (!sellResult.success) return {success:false, reason: sellResult.error || 'live 卖出交易失败'}`。
10. 实收：`bnbUsd = _getBnbUsd()`；`bnbReceived = parseFloat(sellResult.actualReceived)`；非有限或 ≤0 → fallback `signal.price>0 && bnbUsd>0 ? new Decimal(qtySold).mul(signal.price).div(bnbUsd).toNumber() : 0`，log warn `实收 BNB 解析失败，按信号价估算 ${bnbReceived}`；`actualPriceUsd = (qtySold>0 && bnbReceived>0 && bnbUsd>0) ? new Decimal(bnbReceived).mul(bnbUsd).div(qtySold).toNumber() : (signal.price || 0)`。
11. **记账量** `ledgerQty = sellPct >= 1 ? holdingDec : new Decimal(qtySold)`（全清腿=账面 Decimal 原值精确归零，防 ELON2028 幽灵仓；部分腿=链上请求量）；`await _liveRecordTrade('sell', signal, ledgerQty, actualPriceUsd)`；mark `recordTradeDoneAt`。
12. 构造 Trade：`tradeDirection:'sell', tradeStatus:'success', success:true, isVirtualTrade:false, inputCurrency:signal.symbol, outputCurrency:'BNB', inputAmount:String(qtySold), outputAmount:String(bnbReceived), unitPrice:String(actualPriceUsd), txHash: sellResult.transactionHash || sellResult.txHash || null, gasUsed: sellResult.gasUsed || null, gasPrice: sellResult.gasPrice || null, executedAt:new Date()`；`metadata: {...metadata, txHash, bnbUsd, bnbReceived:String(bnbReceived), sellPercentage: sellPct, ...(signal.cardTrade?{cardTrade}:{}), protocol: sellResult.protocol || 'FourMeme TokenManager2', method: sellResult.method || 'sellToken'}`。
13. `await _awaitSignalRowReadyForTrade`；`tradeId = await _liveSaveTradeRow(this, trade, 'sell', signal, txHash)`；mark `tradeRowSavedAt`；log info `✅ live 卖出成交 | ${symbol} ${(sellPct*100).toFixed(0)}%腿 tx=${trade.txHash} 得 ${bnbReceived} BNB @ ${actualPriceUsd.toExponential(4)} USD`。
14. 返回 `{success:true, tradeId, txHash: trade.txHash, trade, priceUsd: actualPriceUsd, bnbReceived, qtySold}`（`qtySold` 供上层轮账本/卡账本）。

**`_closeDustPosition`（L5166-5202）**：
- `ledgerQty = new Decimal(holding.amount)`；`await _liveRecordTrade('sell', signal, ledgerQty, signal.price || 0)`；
- Trade：direction `sell`，success true，isVirtualTrade false，`inputAmount: ledgerQty.toString()`, `outputAmount:'0'`, `unitPrice: String(signal.price||0)`, `txHash:null`, `executedAt:new Date()`, `metadata:{...metadata, dustClose:true, expectedNativeOut:String(expectedNativeOut), reason:\`粉尘残仓清理：预期卖出所得 ${expectedNativeOut} BNB < 清理价值线 ${this._dustCloseValueBnb} BNB（不值 gas，就地清账）\`}`；
- `_awaitSignalRowReadyForTrade`；`tradeId = await _liveSaveTradeRow(this, trade, 'dust', signal, null)`；
- log warn `🧹 粉尘残仓清理 | ${symbol} 账面 ${ledgerQty.toString()} 预期所得 ${expectedNativeOut} BNB < ${_dustCloseValueBnb}，不发链上卖单直接清仓 | ${addr}`；`_notifyLiveAlert('🧹 粉尘残仓清理', '${symbol} 残仓账面 ${ledgerQty}，预期卖出所得 ${expectedNativeOut} BNB 低于清理价值线（不值 gas）。已就地清账删仓，链上卖单未发。token: ${addr}')`；
- 返回 `{success:true, tradeId, trade, priceUsd: signal.price||0, bnbReceived:0, qtySold:ledgerQty.toNumber(), dustClose:true}`（success→上层正常走 markAsSold/轮账本归并/去抖清理；残仓代币留钱包）。

#### 4.8.7 买入/卖出连续失败熔断与冷却（`_registerBuyFailure` L4968-4986；`_executeSell` L4655-4695）

- **买入熔断**：
  - 输入：`_registerBuyFailure(signal, failReason)` 由 trader 失败（无 `preflightReject`）或 `_executeBuyLive` 外层 catch 触发；**不触发**：金额≤0、持仓上限、链上余额不足、`preflightReject:true`（Flap 高税/税率查询失败）、trader 成功但成交数量无效（`成交数量无效` 早退不记）。
  - `addr = signal.tokenAddress`；`streak+1`；`>= _buyCbFailures(缺省3)` → 删除 streak、`_buyBlockedTokens.add(addr)`（**内存拉黑至进程重启**）、log error `🛑 买入熔断 | ${symbol} 连续买入失败 ${streak} 次（阈值 ${_buyCbFailures}），已拉黑至进程重启 | 最后失败: ${reason前120}`、`_notifyLiveAlert('🛑 买入熔断', '${symbol} 连续买入失败 ${streak} 次（阈值 ${_buyCbFailures}），已拉黑至进程重启。\ntoken: ${addr}\n最后失败: ${reason前200}')`；否则 `_buyFailStreak.set(addr,streak)`。
  - 成功买入 `return` 前 `_buyFailStreak.delete(addr)`（2 败 1 成翻正不拉黑）。
  - 拉黑短路点：`_evaluateBuyPath`（L2629-2632）`if (this._buyBlockedTokens.has(tokenAddress)) return {success:false, reason:'买入熔断短路（连续链上买入失败已拉黑）'}`（在叙事/信号前；**手工买直调 `_executeBuy` 不走此短路**）。重启后集合清空（永不持久化）。
- **卖出失败冷却/熔断**：
  - `_emitSellSignal` L4344-4349：live 下 `cooldownUntil = _sellCooldownUntil.get(addr)`；`Date.now() < cooldownUntil` → return `{success:false, reason:'卖出冷却中'}`（阻止该 token 所有自动卖出路径；手动卖直调 `_executeSell` 不经此检查）。
  - 失败路径见 §4.8.6 总控；`_sellFailureCooldownMs` 缺省 60s；连败≥`_sellCbFailures` 缺省 5 → 长冷却 `_sellCbCooldownMs` 缺省 30min + Telegram；**externalDisposal / graduatedManual 不计连败**且长冷却（30min）+ Telegram（externalDisposal）；成功清冷/清连败。
  - `_syncHoldings` 每 5min 仅告警；不自动处置。

#### 4.8.8 信号行异步落库 / metadata 排队写 / 终态更新（`AbstractTradingEngine` L864-1000, L1265-1335；`FourMemeWssTradingEngine` L2750-2790, L6000-6140）

- **`_enqueueSignalInsert(tradeSignal)`**（Abstract L1265-1298）：
  - `signalId = tradeSignal.id`（TradeSignal 构造器生成 UUID v4；立即可用于门层/trades FK）；
  - 后台 `saveOnce`：`tradeSignal.save()` 成功 → `_registerSignalRow(finalId, tradeSignal._insertedRow || null)` 返回 `{ok:true,id}`；失败返回 `{ok:false,error}`；首败 log error `信号行异步落库失败（150ms 后重试一次）`；sleep 150ms 重试一次；仍失败 log error `SignalRowLost` `{signalId,error}`；返回第二次结果；
  - 存 `_signalInsertWaits.set(signalId,p)`；cleanup 删除；返回 `{signalId, ready:p}`。
  - live 买/卖 signal 在 `_evaluateBuyPath`/`processSignal` 走异步：`signalId = _enq.signalId; signal._signalRowReady = _enq.ready; latencyTrace.attachSignalId(tokenAddress, signalId); markActive 'signalInsertQueuedAt'`；virtual 仍 await `save`。
- **`_signalRowCache`**（L1303-1314）：容量 1024 FIFO；`_registerSignalRow(signalId,row)` 只在 row 为非空对象时登记；超过 1024 淘汰最旧；终态 update 后 delete；`_updateSignalStatus` 缓存命免 SELECT，UPDATE 失败 delete 回退。
- **`_queueSignalMetadataWrite(signalId, metadata)`**（L864-883）：
  - `_signalMetaWriteChains: Map<signalId, promise>`；`run = () => _updateSignalMetadata(signalId, metadata)`；`p = prev ? prev.then(run,run) : run()`；`tracked = p.then(()=>{}, err => logger.warn('更新信号元数据失败',{signalId,error}))`（**永 resolve、吞异常 warn**）；写回链尾；cleanup 若仍是跟踪对象删除；返回 tracked。
  - 调用方不 await（门层五段、点类型、买前观测/检查、gmgnPreBuy、latencyTrace、burstCooldownArm 等留痕）；`_updateSignalStatus` 入口先 `await pending`（链尾）再写终态，保证字段合并完整。
  - `_updateSignalMetadata`（L1320+）入口等 `_signalInsertWaits.get(signalId)`：`!ins || ins.ok!==true` → log warn `信号行未落库，跳过元数据更新` 并 return（不误报 SELECT 错）；update 时合并当前 metadata（缓存或 SELECT）。
- **`_updateSignalStatus(signalId, status, result, signalRow=null)`**（L885-980）：
  1) 先 await `_signalMetaWriteChains.get(signalId)`（若有；删条目）；
  2) 再等 `_signalInsertWaits.get(signalId)`（错误/失败 → log error `信号行未落库，终态更新跳过` return）；
  3) `updateData = { executed: status === 'executed' }`；`newMetadata = {...currentMetadata}`（缓存行优先否则 `select('metadata').eq('id',signalId).single()`；读取失败 log error 并 return）；
  4) `if (result?.message) newMetadata.execution_reason = result.message`；`if (result?.reason) newMetadata.execution_reason = result.reason`（后者覆盖）；`if (result?.error) newMetadata.execution_error = result.error`；`newMetadata.executed_at = new Date().toISOString()`；`newMetadata.execution_status = status`；
  5) `if (result && (result.trade || result.success !== undefined))` → `newMetadata.tradeResult = {success: result.success ?? false, tradeId: result.tradeId || null, reason: result.reason || null, trade: result.trade && typeof result.trade==='object' ? {id, tokenSymbol: result.trade.tokenSymbol||'UNKNOWN', tradeDirection: result.trade.tradeDirection||'unknown', inputAmount||'0', outputAmount||'0', unitPrice||'0', success: result.trade.success ?? false} : null}`；
  6) update `strategy_signals.set(updateData).eq('id',signalId)`；error → log error `更新信号状态失败` + `_signalRowCache.delete(signalId)` + return；
  7) 通知：`baseRow = signalRow || cachedRow || null`；`composedSignal = baseRow ? {...baseRow, metadata:newMetadata, executed:updateData.executed} : null`；`await _sendSignalNotificationWithFilter(signalId, newMetadata, composedSignal)`；`_signalRowCache.delete(signalId)`。
  - 注意 live 下终态 metadata 写入（`_updateSignalStatus`）是**同步 await**（非排队），且入口等排队链尾与插入等待；买/卖 trade 行落库后成功语义已由 `_execute*Live` 返回。
- **延迟埋点 `latencyTrace`**（`latency-trace.js`）：
  - 内存模块：`lastTicks`（≤5000，`noteTick` collector 写 `{blockTimeMs,wsLogAt,tickEmitAt,factorsUpdatedAt,platform}`）、`pendingFire`（≤5000，`noteFire(token,kind,at)` 去抖 fire 记录）、`active`（≤1000，`begin(token,kind,{at,fireAt,platform})` 快照 latest tick marks + fireAt；同 token 覆盖；`attachSignalId`；`mark(handle,name,at)` 同名首写保留；`markActive(token,name,at)`；`finish(handle,outcome,at)` 返回 `{v:1,kind,outcome,platform,signalId,startedAt,finishedAt,elLag99Ms,marks}` 并移除 active）。
  - 引擎/collector 调用：collector `_emitTick` `noteTick`（collector spec）；`_onFactorsUpdated` `noteFactorUpdated`；`_runBuyEvaluation` `noteFire(token,'buy',now)`；`_evaluateBuyPath`/`_emitSellSignal`/手工买/卖 `begin`；`_executeBuyLive`/`_executeSellLive`/trader 各点用 `markActive` 打点；`finish` 后写 log `LatencyTrace` 行 `buy/sell ${outcome} ${symbol} ${summarize(snap)} el99=...` 并把快照 `_queueSignalMetadataWrite(signalId,{latencyTrace:snap})`。
  - `summarize` 段（L197-226）：`ws→emit`(wsLogAt→tickEmitAt)、`emit→fire`、`fire→eval`、`save`(signalSaveStartAt→signalSaveEndAt)、`settle`(gateStartAt→settleDoneAt)、`prep`(settleDoneAt→prepareDoneAt)、`gates`(prepareDoneAt→gateEndAt)、`gmgn`(gmgnStartAt→gmgnEndAt)、`→ps`(gateEndAt→processSignalAt)、`ps→exec`(processSignalAt→execStartAt)、`exec→tx`(execStartAt→broadcastAt)、`tx→rcpt`(broadcastAt→receiptAt)、`rcpt→ready`(receiptAt→buyStateReadyAt)、`total`(finishedAt−fireAt)、`el`(finishedAt−startedAt)；缺失阶段跳过。
  - `startEventLoopMonitor`（live 构造时开）：`perf_hooks.monitorEventLoopDelay({resolution:10})`；`eventLoopLagP99Ms()` 返回 round(ns/1e6,1) 或 null。
  - 关键 marks：trader 层 `traderBuyStartAt`/`preludeDoneAt`/`decimalsDoneAt`/`quoteDoneAt`/`gasPriceDoneAt`/`balanceBeforeDoneAt`/`estimateDoneAt`/`signStartAt`/`nonceReadyAt`/`signedAt`/`broadcastAt`/`broadcastResponseAt`/`receiptAt`/`traderSellStartAt`/`allowanceDoneAt`；引擎层 `evalStartAt`/`signalSaveStartAt`/`signalInsertQueuedAt`/`signalSaveEndAt`/`gateStartAt`/`settleDoneAt`/`prepareDoneAt`/`gateEndAt`/`gmgnStartAt`/`gmgnEndAt`/`preProcessAt`/`processSignalAt`/`signalRowReadyAt`/`execStartAt`/`liveExecStartAt`/`balanceCheckPrefetchStartAt`/`balanceCheckPrefetchDoneAt`/`balanceCheckDoneAt`/`buyCallStartAt`/`buyCallEndAt`/`recordTradeDoneAt`/`tradeRowSavedAt`/`processSignalEndAt`/`boughtMarkedAt`/`buyStateReadyAt`/`tokenStatusDbQueuedAt`/`sellCallStartAt`/`sellCallEndAt`/`balanceReadDoneAt`/`execEndAt`/`statusStartAt`/`statusEndAt`。

#### 4.8.9 手工交易命令队列（`_consumeManualTrades` L5214-5600；`manual-trades.routes.js`）

- **架构红线**：web 进程绝不直接建 trader/发交易；web 只写 `manual_trade_requests` 行，引擎进程 2s interval（`_runMainLoop` L1789-1794，live/virtual 均跑；guard `if (this._isStopped || (this._isLive && !this._trader)) return`）CAS 抢占后复用引擎执行路径。
- **每轮流程**（L5214-5270）：
  1) `_refreshManualSellLocks(client)` / `_refreshManualBuyLocks(client)`（各自 try/catch，失败保留旧镜像继续消费 + log error `停止卖出锁刷新失败（保留旧镜像继续消费）` / `禁止买入锁刷新失败...`）；查询：`experiment_tokens.select('token_address').eq('experiment_id',expId).eq('manual_sell_locked',true)`（buy 对应 `manual_buy_locked`）；错误 `停止卖出锁查询失败: ...` / `禁止买入锁查询失败: ...`；`Set(rows.map(r=>r.token_address))`。
  2) 查 `manual_trade_requests.select('id, token_address, direction, amount_bnb, sell_pct, cards, status, requested_at').eq('experiment_id',expId).in('status',['pending','executing']).order('requested_at',{ascending:true}).limit(10)`；错误 throw `手工交易队列查询失败: ...`；空返回。
  3) 逐行（TTL `10*60*1000`）：
     - `Date.now() - requested_at > TTL`：`isCrashed = status==='executing'`；CAS `update({status: isCrashed?'failed':'expired', executed_at: nowISO, error: isCrashed ? '执行中断（引擎进程崩溃残留）' : '排队超时未执行（>10min）'}).eq('id',row.id).eq('status',row.status)`；成功 log warn `手工交易命令滞留清理 | ${direction} ${token} → ${failed|expired}`；continue；
     - `status !== 'pending'`（executing 未超时）→ skip（防本进程上轮并发/重复）；
     - `await _processManualTradeRequest(row, client)`。
- **单条处理 `_processManualTradeRequest`**（L5272-5354）：
  - `meta = {isManualTrade:true, manualRequestId: row.id, cards: row.cards ?? null}`；
  - 策略互斥：`_buyingTokens.has(token) || _sellingTokens.has(token)` → return（留 pending 下轮）；
  - CAS：`update({status:'executing'}).eq('id',row.id).eq('status','pending').select('id')`；`claimed` 空 → return；
  - symbol：`tokenPool.getToken(addr,'bsc')?.symbol || FA.getTokenState(addr)?.symbol || addr.slice(0,10)`；`priceUsd = _manualTradePriceUsd(addr)`（L5341-5349：`buildFactorMap(addr, Date.now())?.currentPrice>0` → 用之；否则 `state.currentPriceBnb>0 && bnbUsd>0 ? priceBnb*bnbUsd : 0`；两级全 miss → 0）；
  - buy：`!(priceUsd>0)` → `{success:false, reason:'FA 无该 token 价格状态（引擎未见过该票），手工买拒绝：L1 预成交锚缺失'}`；`!token` → `{success:false, reason:'token 不在本实验监控池，手工买拒绝（买后状态无法推进）'}`；否则 `_executeManualBuy(row, token, symbol, priceUsd, meta)`；sell：`_executeManualSell(row, symbol, priceUsd, meta)`；异常 catch → `{success:false, reason: msg||'手工交易执行异常'}`；
  - 终态 patch：`status: result.success ? 'success':'failed'`, `executed_at: nowISO`；成功 `result: {tradeId: result.tradeId ?? null, txHash: result.txHash ?? null, qtySold: result.qtySold ?? null, bnbReceived: result.bnbReceived ?? null, priceUsd: result.priceUsd ?? null}`；失败 `error: String(result.reason || '未知失败').slice(0,2000)`；`update(patch).eq('id', row.id)`；log info `✅ 手工${买|卖}成交 | ... tx=...` / warn `❌ 手工${买|卖}失败 | ... reason`。
- **手工买 `_executeManualBuy`**（L5356-5450）：
  - `cards != null && !_cardsEnabled` → fail `卡牌机制未启用（positionManagement.perCardBNB 缺失），cards 手工买拒绝`；
  - `signal = {action:'buy', tokenAddress: token.token, symbol, chain:'bsc', price: priceUsd, ...(row.cards != null ? {cards: row.cards} : {manualAmountBnb: Number(row.amount_bnb)}), strategyId:null, strategyName:'手工交易', reason: row.cards!=null ? `手动买入 ${row.cards}卡` : '手动买入（显式金额）', timestamp:new Date()}`（**cards 路径不带 manualAmountBnb**）；
  - `_buyingTokens.add`；latency begin buy（platform token.platform）；`_startNativeBalancePrefetch`；`_prefetchLiveNonce`；`_saveManualSignal`；`attachSignalId`；`_executeBuy(signal, signalId, {...meta, signalId})`（live 自动分派 `_executeBuyLive`，virtual 走虚拟本体）；
  - 成功：`_tokenPool.markAsBought(addr,'bsc',{buyPrice: execPriceUsd, buyTime: Date.now()})`；`FA.setBuyState(addr,{buyPriceBnb: faState?.currentPriceBnb||0, buyPriceUsd: execPriceUsd, buyTime: Date.now(), buySignalAt: signal.timestamp instanceof Date ? getTime() : Date.now(), buyExecutedPriceBnb: result.priceBnb ?? null})`；`FA.markBoughtByPointType(addr, signal.metadata?.pointType?.type || null)`；`_resetAccountRecheckFor`；`_resetGmgnEntryFor`；`_recordGmgnEntryBuyObs`；`if (live) _queueTokenStatusWrite(addr,'bought') else await ...`；mark `buyStateReadyAt`；
  - `await _finalizeManualSignal`；finally 清 `_buyingTokens`、清匹配预取、latency finish + log `buy(manual)` + metadata 队列。
  - **注意**：手工买不走 `_evaluateBuyPath` 的门层/购买前检查/GMGN/熔断拉黑短路；但仍过 `_executeBuyLive` 的链上资金门、L1 锚、Flap 税拒买、trader 防线与买卖熔断失败计数（失败影响 `_buyFailStreak`/`_buyBlockedTokens`！成功清连败）。
- **手工卖 `_executeManualSell`**（L5452-5547）：
  - `if (!this._isLive && !(priceUsd>0))` → fail `virtual 无有效价格（断流/FA 无状态），手工卖拒绝：0 价卖出记 0 所得=脏数据`（live 无价允许：`price:0` → 无绝对锚降级相对滑点锚，应急清仓不因无价拒）；
  - `cards != null && !_cardsEnabled` → fail `卡牌机制未启用（positionManagement.perCardBNB 缺失），cards 手工卖拒绝`；
  - `sellPctNum = Number(row.sell_pct)`；`cardTrade=null`；`reason='手动卖出 100% 余仓'`；
  - cards 路径：`tokenCards = _tokenCards.get(addr)||0`；`<=0` → fail `卡账本为 0（无卡可卖），cards 手工卖拒绝`；`soldN=Math.min(row.cards,tokenCards)`；`sellPctNum = soldN>=tokenCards ? 1 : soldN/tokenCards`；`cardTrade={cards:soldN,before:tokenCards,after:tokenCards-soldN}`；`reason='手动卖出 ${soldN}卡（余卡 ${tokenCards}）'`；
  - 非 cards 但卡牌启用：`tokenCards>0 && pct>=1`（pct = finite ∈(0,1] ? sellPctNum : 1）→ `cardTrade={cards:tokenCards,before:tokenCards,after:0}`（重放绝对值）；部分比例卖不带；
  - `signal = {action:'sell', tokenAddress: addr, symbol, chain:'bsc', price: priceUsd || 0, sellPercentage: (finite && >0 && <=1) ? sellPctNum : 1, ...(cardTrade?{cardTrade}:{}), strategyId:null, strategyName:'手工交易', reason, timestamp:new Date()}`；
  - live 毕业判定：`gi = await _liveGraduatedInfo(addr)`；若 `gi.graduated`：gang 拦截（不迁）→ `{success:false, reason:'gang 毕业票人工处置（BAW 不适用外盘，已告警）', graduatedManual:true}`；否则 `traderOverride = await _ensurePcsTrader()`；log `毕业票手工卖路由 PCS V2 外盘 | ${symbol}`；
  - `_sellingTokens.add`；latency begin sell；live `_prefetchLiveNonce`；`_saveManualSignal`；`_executeSell(signal, signalId, {...meta, signalId}, traderOverride)`（**直调，绕过 `_emitSellSignal` 的手动卖锁/外盘接管闸/冷却检查**；仍过 `_executeSell` 成功/失败簿记与失败冷却/连败）；`_finalizeManualSignal`；finally 清 selling、latency finish + log `sell(manual)` + metadata 队列。
- **手工 signal 落库** `_saveManualSignal`（L5549-5576）：TradeSignal：`experimentId, tokenAddress, tokenSymbol, signalType: action.toUpperCase(), action: action.toLowerCase(), confidence: signal.confidence || 0.9, reason, chain: signal.chain || 'bsc', metadata:{isManualTrade:true, manualRequestId: row.id, cards: row.cards ?? null, price: signal.price ?? null, strategyId:null, strategyName:'手工交易'}, createdAt: signal.timestamp || new Date()`；`save()`；`_registerSignalRow`；返回 `{signalId, signalRow}`。
- **手工 signal 终态** `_finalizeManualSignal`（L5578-5588）：`_updateSignalStatus(signalId, success?'executed':'failed', result, signalRow)`；失败只 log error `手工 signal 终态更新失败（signalId=${signalId} 交易结果不受影响）: ...`（不把成功交易误报命令失败）。
- **锁执行点**：
  - 停止卖出锁：`_emitSellSignal` 首部（L4325-4331）与 `_evaluateSellPath`（L4211/4327）拦截**自动卖出**（策略卖腿/止损/毕业卖/去抖 fire），warn `🔒 停止卖出拦截（手动卖出锁定中） | symbol 自动卖出被阻断（策略=...） token`，返回 `{success:false, reason:'手动卖出锁定中（停止卖出）'}`；**手动队列卖直调 `_executeSell` 不受限**。
  - 禁止买入锁：`_runBuyEvaluation` 入口（L2548）静默 return（零日志/零信号/不烧配额）；`_evaluateBuyPath` 执行前（L3303-3312，在 GMGN 前/processSignal 前）若上锁 → warn `🚫 禁止买入拦截（检查窗内上锁，执行前收口） | ...`，`_updateSignalStatus(signalId,'failed',{message:'预检查通过但禁止买入锁定中（检查窗内上锁）', reason:'手动买入锁定中（禁止买入）'})`，return `{success:false, reason:'手动买入锁定中（禁止买入）'}`；**手动队列买 bypass**。
- **HTTP API（`manual-trades.routes.js`）**：
  - `POST /api/experiment/:id/manual-trade` body `{tokenAddress,direction,amountBnb?,sellPct?,cards?}`：
    - 地址 `/^0x[0-9a-fA-F]{40}$/` 否则 400 `tokenAddress 必须是 EVM 地址（0x + 40 hex）`；direction 必须 buy/sell 否则 400 `direction 必须是 'buy' 或 'sell'`；`cards` 若给须整数 `[1,1000]`（CARDS_HARD_CAP=1000）否则 400 `cards 必须是 [1, 1000] 整数（按卡张数）`；
    - buy：cards 与 amountBnb 二选一（否则 400 `买入 amountBnb 与 cards 二选一（cards=按卡计价，amountBnb=显式金额）`）；缺 cards 则 amountBnb Number 须 >0（否则 `买入必填 amountBnb 或 cards（BNB 金额 >0 或按卡张数）`）且 `<=100`（AMOUNT_BNB_HARD_CAP=100，否则 `amountBnb 超过硬上限 100 BNB（手滑防线）`）；
    - sell：cards 与 sellPct 二选一（否则 `卖出 sellPct 与 cards 二选一（cards=按卡张数，sellPct=余仓比例）`）；缺 cards 且给 sellPct → Number ∈(0,1] 否则 `sellPct 必须在 (0, 1]（余仓比例）`；缺省 sellPct=1；
    - cards 命令：语义载体分离——买 `amount_bnb=null`，卖 `sell_pct=null`；
    - 查 experiments `select('id, experiment_name, trading_mode, status').eq('id',id).single()`（**列名 experiment_name**；无行 404 `实验不存在`）；`trading_mode==='backtest'` → 400 `手工交易不支持 backtest 实验（当前 backtest）——无实验进程消费者，命令将永久滞留`（virtual 放开）；
    - token 归属：`experiment_tokens.select('id',{count:'exact',head:true}).eq('experiment_id',id).eq('token_address',addr)`；count=0 → 400 `token 不在本实验代币池（引擎未发现过该票），拒绝落命令`；
    - insert `{experiment_id, token_address, direction, amount_bnb: buy?amountBnbNum:null, sell_pct: sell?sellPctNum:null, cards: cardsNum, status:'pending'}`；`.select('id, status, requested_at, cards').single()`；
    - 201 `{success:true,data:inserted, warning: exp.status==='running' ? null : \`实验当前状态 ${exp.status}（非 running）：命令将滞留 pending，实验启动后 10min 内消费或过期\`}`。
  - `GET /api/experiment/:id/manual-trades`：新→旧 50 条，列 `id,token_address,direction,amount_bnb,sell_pct,cards,status,requested_by,requested_at,executed_at,result,error`；错误 500。
  - `PUT /api/experiment/:id/manual-sell-lock` / `manual-buy-lock`：地址校验、`locked` 必须 boolean（否则 400 `locked 必须是 boolean（true=停止卖出 / false=恢复卖出）` / 买入文案 `（true=禁止买入 / false=恢复买入）` 需按原文件看——卖锁文案在源码 L179 `locked 必须是 boolean（true=停止卖出 / false=恢复卖出）`，买锁 L227 `locked 必须是 boolean（true=禁止买入 / false=恢复买入）`）；token 必须在 experiment_tokens（否则 400 `token 不在本实验代币池，拒绝写锁`）；update `manual_sell_locked`/`manual_buy_locked` 并 select 回读；错误 500。

#### 4.8.10 毕业事件/扫描（live）与外盘接管（L6242-6310, L5658-5965）

- `_handleGraduation(info)`（L6242-6288）：`FA.noteGraduation(info)`；取 `token = tokenPool.getToken(info.token,'bsc')`；若 `token && token.status==='bought'`：
  - **live**：`qty=Number(_getHolding(info.token)?.amount ?? 0)`；
    - gang 平台文案（不迁）与普通文案二选一：普通 `_notifyLiveAlert('🎓 持仓代币毕业（需人工处置）', '${symbol} 已毕业（内盘曲线终结，funds=${info.fundsBnb} BNB）。live 持仓 ${qty} 个代币已无法通过内盘卖出（TM2 毕业 revert，引擎不再收到该 token 的 tick）。请尽快到 PancakeSwap 手动处置: ${token}')`；
    - 若存在 `_externalMarketWatcher && qty>0`：`_armExternalMarketWatch(info.token, {quoteToken: info.quoteToken || info.quote || null, dexPool: info.dexPool || null, platform: token.platform || (info.quote !== undefined ? 'fourmeme' : null)})`（fire-and-forget；异常 log error `毕业挂外盘订阅异常 ${token}: ...`）。
    - 注：live 不自动走旧内盘卖腿（无 `_emitGraduationSell`）；无 watcher 时仅 Telegram 告警人工处置（runbook L7）。
  - **virtual**：`_emitGraduationSell(token, info)`（虚拟全清；非本 spec 重点，保留实现：等价 strategy id `graduationSell` cards 'all' sellPercentage 1 bypassDebounce priority 0；`_graduationSoldTokens` 幂等后置；走 `_emitSellSignal`）。
- **外盘 watcher 初始化/接线（引擎侧）**：`_initExternalMarketWatcher`（L5658-5694）仅 live 且平台含 fourmeme/flap；`cfg = _mergedWsConfig().externalMarket || {}`；`cfg.enabled === false` → return；`dd = cfg.drawdownSellPct == null ? 25 : Number(...)`；非法（非有限或 ≤0 或 ≥100）→ throw `externalMarket.drawdownSellPct 非法: ${cfg.drawdownSellPct}`；构造 `ExternalMarketWatcher({config:cfg, logger, experimentId, onPrice: evt => _onExternalMarketPrice(evt).catch(...)})`；`start()`；`_externalMarketEnabled=true`；`_externalMarketRetryMs = Number.isFinite(cfg.retryIntervalMs) && >=1000 ? value : 15000`；log `🌐 外盘订阅=on 回撤线=${dd}% 仅持仓毕业票（PCS V2 执行；WSS 断线自动重连/重锚）`；构造异常 catch：watcher=null, enabled=false，log error `外盘 watcher 初始化失败（不自动降级卖腿，保持 ERROR 可见）: ...`，`_notifyLiveAlert('⚠️ 外盘行情 watcher 初始化失败', '${err}；毕业持仓将由原内盘卖腿接管之外的告警人工处置（需排查 ANKR_WS_URL/配置）')`（fire-and-forget `.catch(()=>{})`）。
- `_armExternalMarketWatch(token, {quoteToken=null,dexPool=null,platform=null})`（L5697-5742）：
  - watcher 不存在 → false；`t=lower`；`_externalManagedTokens.add(t)`；`_externalWatchInfo.set(t,{quoteToken,dexPool,platform})`；`_externalTrailingStates` 若无则 set `{peakPriceBnb:null,lastPriceBnb:null,drawdownPct:null}`；若已 `isWatching(t)` → true；`_externalWatchPending` join；
  - 异步：`w = await watcher.watch({token:t, quoteToken, dexPool, platform})`；更新 state `{...st, pair:w.pair, quoteToken:w.quote, platform:w.platform||platform}`；`_externalAlerted.delete(t)`；log `🎓 外盘行情已接管 | symbol pair=... quote=${w.quote===watcher.chain.wbnb?'WBNB':w.quote}`；return true；
  - catch err：`kind = err.code || 'WATCH_FAILED'`；log error `外盘订阅失败 | symbol t: ${err.message}`；若 `_externalAlerted.get(t) !== kind` → set 并 `_notifyLiveAlert('⚠️ 外盘订阅失败（人工处置）', '${symbol} 已毕业出外盘，但外盘行情订阅失败: ${err.message}。已停止该票原内盘卖腿（不再按陈旧内盘价盲卖），请人工核查/处置: ${t}')`（`.catch(()=>{})`）；**保留 `_externalManagedTokens` 接管态**（旧卖腿保持抑制，不回落）；return false；finally 删 `_externalWatchPending`。
- `_disarmExternalMarketWatch(t)`（L5744-5756）：删除 managed/trailingState/watchInfo/alerted；watcher.unwatch(t)（try best-effort）；若 wasManaged log `外盘接管结束/退订 | ${t}`。
- `_registerGraduatedHoldingsForExternalMarket()`（L5759-5782）：遍历 `_getAllHoldings()` amount>0：`_liveGraduatedInfo`（失败 warn continue）；未毕业 continue；已毕业 → `_armExternalMarketWatch(t,{quoteToken: gi.quoteToken, platform: token?.platform || null})`；n>0 log `重启恢复：${n} 个持仓毕业票已交由外盘行情接管`。
- `_retryExternalMarketWatcher()`（L5784-5822，`retryIntervalMs` interval）：遍历 `[..._externalManagedTokens]`：
  - 无持仓或 amount≤0 → disarm continue；
  - `!isWatching(t)` → `_armExternalMarketWatch(t, _externalWatchInfo.get(t)||{})`；
  - 若 trailing state 有 peak 和 lastPriceBnb：`r = evaluateExternalTrailingExit(st, st.lastPriceBnb, {drawdownPct, nowMs: Date.now()})`；`r.shouldSell` → `_triggerExternalTrailingExitSell(t, {tokenAddress:t,pair: st.pair||watch?.pair||null,quoteToken: st.quoteToken||watch?.quote||null,platform: st.platform||watch?.platform||null,priceBnb:new Decimal(st.lastPriceBnb),kind:'retry',txHash:null,blockNumber:null,logIndex:null}, r.state)`；catch warn `回撤重试评估失败 ${t}: ...`。
- `_onExternalMarketPrice(evt)`（L5825-5871）：
  - `!_externalMarketEnabled || !_isLive` return；`t=lower(evt.tokenAddress)`；非 managed → log debug `忽略非接管代币价格回调 ${t}` return；`holding=_getHolding(t)`、`token=tokenPool.getToken(t,'bsc')`；无持仓/amount≤0/无 token/status!=='bought' → disarm return；
  - `prev = _externalTrailingStates.get(t)||{}`；`r = evaluateExternalTrailingExit(prev, evt.priceBnb, {drawdownPct, nowMs: evt.eventTsMs || Date.now()})`；异常 warn `外盘价格评估失败 ${t}: ...` return；
  - `st = {...r.state, pair: evt.pair||prev.pair||null, quoteToken: evt.quoteToken||prev.quoteToken||null, platform: evt.platform||prev.platform||null, lastEvent:{kind,txHash,blockNumber,logIndex}}`；`_externalTrailingStates.set(t,st)`；
  - `r.isNewPeak` → log debug `外盘${prev.peakPriceBnb==null?'首笔':'新高'} | symbol priceBnb=${st.peakPriceBnb}` return；
  - `r.shouldSell` → `await _triggerExternalTrailingExitSell(t, evt, st)`。
- `_triggerExternalTrailingExitSell(tokenAddress, evt, state)`（L5873-5948）：
  - guards：`!_externalMarketEnabled || !_isLive || !_externalMarketWatcher` false；`_sellingTokens.has(t)||_buyingTokens.has(t)` false；`_sellCooldownUntil.get(t) < Date.now()` false；holding/token 校验失败 disarm false；
  - `now=Date.now()`；`bnbUsd=_getBnbUsd()||0`；`priceBnbStr = state.lastPriceBnb || String(evt?.priceBnb ?? '')`；`priceBnb=Number(priceBnbStr)`；`currentUsd = bnbUsd>0 && priceBnb>0 ? priceBnb*bnbUsd : 0`；`!(currentUsd>0)` → log warn `外盘触发价无 USD 锚，跳过（等待下一笔）| ...` false；
  - `faFactors = _factorAggregator.buildFactorMap(t, now) || {}`（异常吞掉用 `{}`）；`buyPrice = token.buyPrice || holding.averagePurchasePrice || null`；`factors = {...faFactors, currentPrice: currentUsd, profitPercent: buyPrice>0 ? (currentUsd-buyPrice)/buyPrice*100 : null, holdDuration: token.buyTime ? (now-token.buyTime)/1000 : null}`；
  - `strategy = {id:'externalTrailingExit', name:`外盘回撤止盈全清（峰值下跌${dd}%）`, action:'sell', cards:'all', sellPercentage:1, bypassDebounce:true, priority:0, lockTokenAfterSell:false, maxExecutions:null, cumulativeLossLockPct:null, emitMetadata:meta}`；`meta.externalMarket = {pair, quoteToken, platform, peakPriceBnb:String(state.peakPriceBnb), triggerPriceBnb:String(priceBnbStr), drawdownPct: state.drawdownPct, thresholdPct: this._externalDrawdownSellPct, source:'ankr_wss', eventKind: evt?.kind||'retry', txHash:evt?.txHash||null, blockNumber:evt?.blockNumber??null, logIndex:evt?.logIndex??null}`；
  - log `📉 外盘回撤触发卖出 | symbol peak=... price=... drawdown=... (阈值 ...%) pair=...`；`result = await _emitSellSignal(token, strategy, factors, null, null, null)`；
  - 成功 → `_disarmExternalMarketWatch(t)`；log `✅ 外盘回撤卖出成交/清仓 | ...`；return true；失败 → log warn `外盘回撤卖单未成功（保留接管态，按冷却重试）| ... ${reason}`；return false。
- **原内盘自动卖腿抑制**：`_emitSellSignal`（L4321-4340）与 `_evaluateSellPath`/`_reconfirmAndSell`（L4215,4289）当 live ∧ `_externalManagedTokens.has(lower)` ∧ `strategy?.id !== 'externalTrailingExit'` → return `{success:false, reason:'外盘回撤策略接管中（原自动卖腿抑制）'}`；持仓兜底扫描/断流扫描循环跳过 managed token（L3730/3846/3923）；**手动卖直调 `_executeSell` 不受此闸限制**；全清成功分支 `_disarmExternalMarketWatch`（L4645-4648）；live stop 清空 managed/trailing/watchInfo/alerted 并 `watcher.stop()`（try/catch log error `外盘 watcher 停止失败`）。
- **纯回撤策略 `evaluateExternalTrailingExit`**（`external-trailing-exit.js`）：见 §5.2；边界 `drawdown.gte(threshold)` 用 Decimal 恰线稳定（93.75/130 等测试）。

### 4.9 外盘行情 watcher 与纯模块（`collectors/external-market*`）

#### 4.9.1 `chain-configs.js`（L1-166，纯常量/函数）

- `CHAINS.bsc`（frozen）：`key:'bsc', chainId:56, ankrChain:'bsc', explorer:'https://bscscan.com', nativeSymbol:'BNB', avgBlockTimeSec:0.45, wbnb:0xbb4...（lower）, usdt:0x55d3...（lower）, v2Factory:0xca14...（lower）, v2Router:0x10ed...（lower）, v3SwapRouter:0x1b81D678ffb9C0263b24A97847620C99d213eB14（lower）, v3Factories:[0x0bfbcf9fa4f9c56b0f40a671ad40e0805a091865, 0xdb1d10011ad0ff90774d0c6bb92e5c5c8b4461f7]（lower）, v3FeeTiers:[100,500,2500,5000,10000], universalRouter:0xd9c500dff816a1da21a48a732d3498bf09dc9aeb（lower）, v2Quotes:[wbnb, ...V2_QUOTE_CANDIDATES lower], v3Quotes:[wbnb, usdt]`。
- `V2_QUOTE_CANDIDATES`（9 项，顺序同 PCS `QUOTE_CANDIDATES` 去掉 WBNB）：USDT、BTCB、BTCB正身、ETH、BUSD、CAKE、SPCXB、QQQB、SPYB（全部 lower）。
- `EVENT_SIGS`：`V2_SWAP:'Swap(address,uint256,uint256,uint256,uint256,address)'`；`V2_SYNC:'Sync(uint112,uint112)'`；`V3_SWAP:'Swap(address,address,int256,int256,uint160,uint128,int24)'`；`V3_SWAP_EXT:'Swap(address,address,int256,int256,uint160,uint128,int24,uint128,uint128)'`；`TOPIC0 = ethers.id(sig)`。
- `topicsForVersion(version)`：2 → `[V2_SWAP, V2_SYNC]`；3 → `[V3_SWAP, V3_SWAP_EXT]`；其它 throw `未知的池版本: ${version}`。
- `classifyTopic0(topic0)`：2-sync→`'v2-sync'`、2-swap→`'v2-swap'`、3-swap/3-swap-ext→`'v3-swap'`、其它 null（**大小写敏感匹配枚举**；调用方均 lower）。
- `ABI`（frozen）：ERC20 `decimals/symbol/balanceOf`；FACTORY_V2 `getPair`；FACTORY_V3 `getPool(address,address,uint24)`；PAIR `getReserves() returns(uint112,uint112,uint32)`/`token0`/`token1`；POOL_V3 `slot0() returns(uint160,int24,uint16,uint16,uint16,uint8,bool)`/`liquidity() returns(uint128)`/`token0`/`token1`/`observations(uint256) returns(uint32,uint56,uint56,bool)`。
- `NATIVE_TOKEN_ADDRESS = 0x000...000`。
- `resolveAnkrUrls(chainCfg)`（L133-143）：`wsUrl=(process.env.ANKR_WS_URL||'').trim()`；空 → throw `ANKR_WS_URL 环境变量必须设置（形如 wss://rpc.ankr.com/bsc/ws/<key>）`；`key = wsUrl.replace(/\/+$/,'').split('/').pop()`；`!key || key.length<20` → throw `ANKR_WS_URL 格式不符：末段应为 Ankr API key（wss://rpc.ankr.com/<chain>/ws/<key>）`；`httpUrl = https://rpc.ankr.com/${chainCfg.ankrChain}/${key}`；返回 `{wsUrl,httpUrl}`。
- `SOURCES`（漂移测试对拍源；值同 PCS/derivatives）。

#### 4.9.2 `swap-decoder.js`（L1-203，纯函数；精度 60 Decimal）

- 独立 `Decimal = decimal.js.clone({precision:60})`；`Q192=2^192`；`UINT256_MOD=1<<256`；`INT256_SIGN=1<<255`。
- `topicAddress(word)`：`'0x'+String(word).slice(26).toLowerCase()`（不做长度校验）。
- `dataWords(data)`：lower、去 `0x`，每 64 hex 切词 → bigint；不足一字的尾巴忽略。
- `toInt256(v)`：`v >= 2^255 ? v - 2^256 : v`。
- `parseBlockNumber/parseLogIndex`：`parseInt(hex,16)` 须 safe integer ≥0 否则 throw `${name} 非法: ${hex}`。
- `classifyLog(log)`：无 log/topics 数组/空 → null；否则 `classifyTopic0(lower(topics[0]))`。
- `decodeV2Sync(log)`：`w=dataWords(data)`；`w.length<2` throw `V2 Sync data 不足 2 字: ${n}`；返回 `{reserve0:w[0],reserve1:w[1],blockTimestampLast: w.length>=3?Number(w[2]):null}`。
- `decodeV2Swap(log)`：words <4 → `V2 Swap data 不足 4 字: ${n}`；topics <3 → `V2 Swap topics 不足 3 项`；返回 `{sender:topicAddress(topics[1]), recipient:topicAddress(topics[2]), amount0In:w[0], amount1In:w[1], amount0Out:w[2], amount1Out:w[3]}`。
- `decodeV3Swap(log)`：words <5 → `V3 Swap data 不足 5 字`；topics <3 → `V3 Swap topics 不足 3 项`；返回 `{sender,recipient,amount0:toInt256(w[0]),amount1:toInt256(w[1]),sqrtPriceX96:w[2],liquidity:w[3],tick:Number(toInt256(w[4]))}`。
- `tokenIs0(pool)`：`pool.token0 === pool.token`（均 lower 约定）；`decimalsOf(pool, which)`：`token→pool.token`，`quote→pool.quote`，比较 token0 取 decimals0/1。
- `spotFromReserves(pool, reserve0, reserve1)`：任一侧不 >0n → null；`rToken/rQuote` 按 tokenIs0；返回 `human(rQuote,decQuote) / human(rToken,decToken)`（quote per token Decimal）。
- `spotFromSqrtPriceX96(pool, sqrtPriceX96)`：≤0 → null；`raw = sqrt^2 / Q192`；`token1PerToken0 = raw * 10^(d0-d1)`；`tokenIs0 ? token1PerToken0 : 1/token1PerToken0`。
- `orientAmounts(pool, {token0InRaw,token0OutRaw,token1InRaw,token1OutRaw})`：tokenIs0 直接映射；否交换 0/1 → `{tokenIn,tokenOut,quoteIn,quoteOut}`。
- `buildSwap(pool,o)`：`side = o.quoteIn>0n ? 'buy' : 'sell'`；`amountToken = human(side==='buy'?o.tokenOut:o.tokenIn, decToken)`；`amountQuote = human(side==='buy'?o.quoteIn:o.quoteOut, decQuote)`；`priceQuote = amountToken.isZero() ? null : amountQuote.div(amountToken)`；返回 `{side,amountToken,amountQuote,priceQuote}`。
- `swapFromV2(decoded,pool)`：orient；矛盾条件 `(quoteIn>0 && quoteOut>0) || (tokenIn>0 && tokenOut>0)` 或 quote 两侧皆 0 → throw `V2 Swap 数量自相矛盾（in/out 同侧非零或 quote 两侧皆 0）`；否则 buildSwap。
- `swapFromV3(decoded,pool)`：有符号量转正/负入 orient；quote 两侧皆 0 → throw `V3 Swap quote 两侧皆 0`；返回 `{...buildSwap(pool,o), spot: spotFromSqrtPriceX96(pool, decoded.sqrtPriceX96)}`。
- `formatNumeric(d, places=18)`：`d==null || !isFinite` → null；`s=d.toFixed(places)`；若 `new Decimal(s).isZero()` → null；否则 s。

#### 4.9.3 `pool-discovery.js`（L1-450）

**Watcher 实际消费面**：`readDecimals`、`readV2State`、`resolveQuoteRateBnb`、`createProvider`（`CHAINS`/`ABI`/`NATIVE_TOKEN_ADDRESS` 来自 chain-configs）。其余（`readTokenSymbol`/`readV3State`/`assertPoolMatches`/`anchorPool`/`readPoolSpot`/`sortTokens`/`resolveQuoteRatePool` 内部、`enumerateCandidates`/`evaluateCandidate`/`discoverMainPool`/`discoverNativeRate`）为 rich-js swap-feed 遗留，watcher 不调用；但模块导出且 `resolveQuoteRatePool` 被 `resolveQuoteRateBnb` 调用（含 V3 fallback）。迁移策略见 §8.2（全部迁或按 Lead 裁定裁剪，O-7）。

- 常量：`DEFAULTS {minTvlUsd:5000, minNativeTvlBnb:100, maxStaleSec:3600, quoteRateMinWbnb:'0.01'}`；`REASONS {NO_POOL:'no_pool', ZERO_LIQUIDITY:'zero_liquidity', NO_QUOTE_RATE:'no_quote_rate', STALE_POOL:'stale_pool', TVL_TOO_LOW:'tvl_too_low', READ_ERROR:'read_error'}`；模块级 `QUOTE_DECIMALS = new Map()`（**进程全局，不随 watcher 实例**）。
- `readDecimals(provider,address,cache,blockTag=null)`：缓存按 lower；`Contract(a, ABI.ERC20, provider).decimals(blockTag? {blockTag}:{})`；`Number`；非整数/`<0`/`>36` → throw `decimals 非法: ${a} → ${d}`；缓存并返回。
- `readTokenSymbol(provider,address)`：try symbol；string 且长度 1..32 → 返回；否则 null；异常 null。
- `readV2State(provider,pairAddress,blockTag)`：并行 `getReserves/token0/token1`；返回 `{reserve0,reserve1,blockTimestampLast:Number(reserves[2]),token0:lower,token1:lower}`。
- `readV3State(provider,poolAddress,blockTag)`：并行 `slot0/liquidity/token0/token1`；若 `Number(slot0[2])>0` 读取 `observations(slot0[2])` 取 `Number(obs[0])` 为 lastActivityTs（异常→null）；返回 `{sqrtPriceX96:slot0[0],liquidity,token0:lower,token1:lower,lastActivityTs}`。
- `assertPoolMatches(pool)`：成员校验，不匹配 throw `池 ${address} 的代币对 (${token0}/${token1}) 与预期的 ${token}/${quote} 不符`。
- `anchorPool/readPoolSpot/...`：池锚定/现价/候选枚举/评估/发现（TVL 降序、四道闸、coveredPoolAddress 僵死豁免、isNative 主币）按源码 L120-410 逐位迁移；`discoverNativeRate` 对 WBNB/USDT 发现。
- `resolveQuoteRatePool(provider, chain, quote, cache=new Map())`（L184-235，**watcher 汇率核心**）：
  - `q=lc(quote)`；`q===chain.wbnb` → `{pool:{...,version:2,decimals0:18,decimals1:18,token:q,quote:wbnb}, rate: new Decimal(1)}`；
  - cache 命中 → 返回；
  - ① V2 `(quote,wbnb)`：`factoryV2.getPair(q, chain.wbnb)` 非零 → `readV2State`；`quoteIs0=s.token0===q`；`rQuote/rWbnb`；`rWbnb>0n && rQuote>0n && human(rWbnb,18).gte(DEFAULTS.quoteRateMinWbnb)` → `dq=readDecimals(q, QUOTE_DECIMALS)`（**全局缓存**）；构造 pool `{address:lc(pair),version:2,token0:s.token0,token1:s.token1,decimals0: token0===q?dq:18, decimals1: token1===q?dq:18, token:q, quote:chain.wbnb, feeTier:null}`；`rate = spotFromReserves(pool, s.reserve0, s.reserve1)`（WBNB per quote）；
  - ② 若未找到：遍历 `chain.v3Factories × chain.v3FeeTiers`：`f3.getPool(...sortTokens(q, chain.wbnb), fee)` 非零 → `readV3State`；`liquidity>0n` 收集；按 liquidity 降序（`(b.liquidity > a.liquidity ? 1 : ... 0)`；相等保序）；取 `pools[0]`；`dq=readDecimals(q,QUOTE_DECIMALS)`；poolMeta `{address,version:3,token0,token1,decimals0: token0===q?dq:18, decimals1:..., token:q, quote:wbnb, feeTier}`；`rate = spotFromSqrtPriceX96(poolMeta, best.sqrtPriceX96)`；
  - ③ `found && rate finite >0` → `cache.set(q, found)` 返回；否则 null。**注意 pool-discovery 的 `cache` 与 `QUOTE_DECIMALS` 两个 Map 分离（历史精度串写 bug 已修）**。
- `resolveQuoteRateBnb(provider,chain,quote,cache)` = `resolveQuoteRatePool(...)?.rate ?? null`。
- `TimedJsonRpcProvider extends ethers.JsonRpcProvider`：`_getConnection()` 克隆 timeout=`fetchTimeoutMs`；`createProvider(httpUrl,chain,opts)`：`new TimedJsonRpcProvider(httpUrl, chain.chainId, timeoutMs, {batchMaxCount:1, staticNetwork:true})`（timeout 默认 8000）。

#### 4.9.4 `ankr-ws-client.js`（L1-376）

- 默认 `DEFAULTS {pingIntervalMs:10000, heartbeatMs:30000, rpcTimeoutMs:8000, subAckMs:10000, reconnectMinMs:2000, reconnectMaxMs:60000, connectTimeoutMs:15000}`；构造 opts 必需 url 否则 throw `AnkrWsClient: url 必填`；可参数化 `subscribeMethod`(eth_subscribe)/`unsubscribeMethod`(eth_unsubscribe)/`notificationMethod`(eth_subscription)。
- 状态：`_ws,_pingTimer,_heartbeatTimer,_reconnectTimer,_reconnectDelay(min), _nextId=1, _pending Map(id→{kind:'rpc'|'sub',resolve?,reject?,timer?,name?}), _subs Map(name→{name,params,subId,requested,waiters[]}), _subById Map, _stopped`；`stats {connects,reconnects,notifications,unknownNotifications,rpcRequests,rpcErrors,subscribeAcks,subscribeErrors,ackTimeouts,serverErrors,parseErrors,lastMessageAt}`。
- 方法：`isOpen()`（ws.readyState===OPEN）；`getLastMessageAt()`；`maskedUrl()`（`/ws/<key>` → `/ws/***`）；`connect()`：
  - 若 stopped return；`_connectingSince=Date.now()`；new WebSocket(url)；open→`_onOpen`；message→`_onMessage`（异常 `parseErrors++` emit error）；error→emit error `WSS 错误: ${msg}`；close→`_teardownSocket`、emit `close`（`WSS 关闭: code=${code}${why}`）、`_scheduleReconnect()`。
- `stop()`：stopped=true；清 reconnect timer；`_rejectAllPending(new Error('wss_stopped'))`；`_teardownSocket()`。
- `request(method,params,timeoutMs)`：未 open → `rpcErrors++` reject `wss_not_open: ${method}`；分配 id、timer（默认 rpcTimeoutMs）超时删 pending+`rpcErrors++` reject `wss_rpc_timeout: ${method}`；发送 `{jsonrpc:'2.0',id,method,params}`。
- `addSubscription(name,params)`：已有 sub.subId resolve；否则建 sub `{name,params,subId:null,requested:false,waiters:[]}`；waiter 定时 subAckMs 超时移除 waiter、requested=false、`ackTimeouts++`、reject `subscribe_ack_timeout: ${name}`；加入 waiters；若 `isOpen() && !sub.requested` 立即 `_sendSubscribe`。
- `removeSubscription(name)`：无 → false；删 sub；reject waiters `subscription_removed: ${name}`；若有 subId 删 `_subById` 并 best-effort `request(unsubscribeMethod,[subId],3000).catch`；返回 true。
- `hasSubscription(name)`；`forceReconnect()`：有 reconnect timer 或 stopped → false；否则 `_scheduleReconnect(0)` true。
- `_onOpen()`：`connects++`；`_reconnectDelay=min`；清旧 ping timer；`pingTimer=setInterval(()=>isOpen&&ws.ping(), pingIntervalMs)`；`_ensureHeartbeat()`；emit open；`_resubscribeAll()`（每个 sub：subId=null,requested=false,_sendSubscribe）。
- `_ensureHeartbeat()`：已存在 return；`heartbeatTimer=setInterval(..., heartbeatMs)`（unref）：stopped return；isOpen → `_reconnectDelay=min` return；若有 reconnectTimer return；若 ws CONNECTING 且 `Date.now()-_connectingSince < connectTimeoutMs` return；否则 emit `heartbeatDown`（'WebSocket 未连接，触发重连'）+ `_scheduleReconnect()`。
- `_onMessage(data)`：`JSON.parse(data.toString())`；`lastMessageAt=Date.now()`；
  - `msg.id !== undefined && _pending.has(msg.id)`：删 pending；sub→`_onSubscribeResponse(name,msg)`；rpc→clearTimer；msg.error → `rpcErrors++` reject `wss_rpc_error: ${JSON.stringify(error).slice(0,300)}`；否则 resolve(msg.result)；
  - `msg.method === notificationMethod && msg.params && msg.params.subscription !== undefined`：`notifications++`；`name=_subById.get(subscription)`；有 → emit `notification(name, result)`；无 → `unknownNotifications++` emit `unknownNotification(subId,result)`；
  - `msg.error` → `serverErrors++` emit error `RPC 错误帧: ${...slice(0,300)}`；else emit `unknownFrame(msg)`。
- `_onSubscribeResponse(name,msg)`：error → `subscribeErrors++`；sub.requested=false；reject waiters ` ${subscribeMethod} 失败: ${...}`；emit `subscribeError(name,msg.error)`；成功：`subscribeAcks++`；sub 不存在（已移除）→ 退订刚拿到的 subId 并 return；否则 requested=false、subId=msg.result、`_subById.set`、resolve waiters、emit `subscribed(name,msg.result)`。
- `_teardownSocket()`：清 ping timer；所有 sub subId=null/requested=false；`_subById.clear()`；取 ws；removeAllListeners；挂 no-op error 监听；CONNECTING→terminate 否则 close。
- `_rejectAllPending(err)`：清 timer、reject rpc、sub requested=false + reject waiters；`_pending.clear()`。
- `_scheduleReconnect(delayMs)`：已有 timer 或 stopped return；`_rejectAllPending(new Error('wss_connection_closed'))`；`reconnects++`；teardown；`delay = delayMs ?? _reconnectDelay`；`_reconnectDelay = Math.min(_reconnectDelay*2, reconnectMaxMs)`；emit `reconnectScheduled {delay,attempt}`；`setTimeout(connect, delay)`。

#### 4.9.5 `external-market-watcher.js`（L1-476）

- 铁律：只订阅显式 watch 的持仓毕业票 PCS 主池日志；每池单独 `eth_subscribe('logs',{address:pair,topics:topicsForVersion(2)})`，**绝不订阅 factory/router/全市场池**；非 active pair 日志丢弃并计数；价格不写 FA/wss_price_ticks，只回调 `onPrice`。
- `constructor(opts)`：`config`、`logger`（缺省 no-op；`_log(level,msg)` 调 `logger[level].call(logger, experimentId, 'ExternalMarket', msg)`，异常吞）、`experimentId||'external-watcher'`、`chain||CHAINS.bsc`、`onPrice`；`_fetchTimeoutMs=config.fetchTimeoutMs ?? 8000`；`_quoteRateTtlMs=config.quoteRateTtlMs ?? 30000`；`_pingIntervalMs=config.pingIntervalMs ?? 10000`；Maps `_watches(tokenLc→watchObj)`, `_pairToToken(pairLc→tokenLc)`, `_quoteRateCache(quoteLc→{rate,atMs})`, `_decimalsCache`；flags `_started/_stopped`；`stats {watchRequests,watched,unwatched,logsReceived,droppedForeignLogs,staleLogs,decodeErrors,priceEvents,anchorCount,subscribeFailures}`；依赖：
  - 若 `opts.wsClient && opts.provider` 直接用注入；
  - 否则 `explicitWs = config.wsUrl || config.endpoint || null`；`urls = explicitWs && opts.provider ? {wsUrl:explicitWs,httpUrl:null} : resolveAnkrUrls(chain)`；`_client = opts.wsClient || new AnkrWsClient({url: explicitWs || urls.wsUrl, pingIntervalMs, ...(config.heartbeatMs!=null?{heartbeatMs}:{}), rpcTimeoutMs, subAckMs, reconnectMinMs, reconnectMaxMs})`；`_provider = opts.provider || createProvider(config.httpUrl || urls.httpUrl, chain, {fetchTimeoutMs})`；
  - `_factoryV2 = Contract(chain.v2Factory, ABI.FACTORY_V2, provider)`；`_bindClientEvents()`：
    - `subscribed(name)` → 解析 pair（name 以 `pool:` 开头取后缀）→ 查 `_pairToToken` → watch → `_anchorWatch(watch).catch(err=>_log('error',`重锚失败 ${pair}: ${msg}`))`；
    - `notification(name,log)` → `_onNotification(name,log).catch(err => {stats.decodeErrors++; _log('warn',`外盘日志处理异常 ${name}: ${msg}`)})`；
    - `error` → `_log('warn',`外盘 WSS 错误: ${msg}`)`；`close` → `_log('warn',`外盘 WSS 关闭: ${why||'unknown'}`)`。
- `start()`：stopped return；`_started=true`；`_client.connect()`。
- `stop()`：stopped return；`_stopped=true; _started=false`；`_client.stop()`（try）；清 `_watches/_pairToToken`。
- `isWatching(token)`：watch active；`getStats()`：`{...stats, activeWatches, subscribedPairs, lastLogAt}`；`getWatch(token)`：watch 或 null。
- `watch({token, quoteToken=null, dexPool=null, platform=null})`（L202-277）：
  1) `!token` throw `watch: token 必填`；stopped throw `watcher 已停止`；`tokenLc=lc`；已有 active+pair → 直接返回 existing（**不重复计数/disc**）；
  2) `stats.watchRequests++`；`disc = await _discoverV2Pair({token:tokenLc,quoteToken,dexPool})`；`!pair || !quote` → throw code `'NO_PAIR'`, msg `未找到 ${tokenLc} 的可路由 V2 主池`；
  3) `state = await _readV2State(pair)`；成员校验：pair 不含 token → code `'PAIR_MISMATCH'` `池 ${pair} 不含目标代币 ${tokenLc} (token0=..., token1=...)`；`actualQuote = token0===tokenLc ? token1 : token0`；若提供 quote 且 `lc(quote)!==actualQuote` → code `'QUOTE_MISMATCH'` `池 ${pair} 配对币 ${actualQuote} ≠ 预期 quote ${lc(quote)}`；
  4) 并行读 decimals0/1；构造 `pool = {address:lc(pair),version:2,token:tokenLc,quote:actualQuote,token0:member0,token1:member1,decimals0:d0,decimals1:d1}`；
  5) `watchObj = {token, pair:lc(pair), quote:actualQuote, platform:platform||null, pool, reserve0:state.reserve0, reserve1:state.reserve1, cursor:null, active:false, lastEmitTx:null, lastPriceQuote:null, lastPriceBnb:null, lastEventAt:null, lastError:null}`；写 `_watches/_pairToToken`；
  6) `subName = 'pool:'+pair`；`await _client.addSubscription(subName, ['logs', {address: watchObj.pair, topics: [topicsForVersion(2)]}])`；`watchObj.active=true`；`await _anchorWatch(watchObj)`；
  7) catch：`watchObj.active=false; stats.subscribeFailures++`；删 `_watches/_pairToToken`；`_client.removeSubscription(subName)` try；throw `makeError(err.code || 'SUBSCRIBE_FAILED', `订阅 ${pair} 失败: ${err.message}`)`；
  8) `stats.watched++`；log info `外盘订阅就绪 | ${token} pair=${pair} quote=${quote===wbnb?'WBNB':quote} platform=${platform||'?'}`；返回 watchObj。
- `unwatch(token)`：无 → false；删 `_pairToToken`（若映射仍是本 token）、`_watches`；`_client.removeSubscription('pool:'+pair)` try；`stats.unwatched++`；log info `外盘退订 | ${token} pair=${pair}`；true。
- `_readV2State(pair,blockTag)` / `_readDecimals(addr)` 委托 pool-discovery。
- `_discoverV2Pair({token,quoteToken,dexPool})`（L300-363）四步：
  1) `normQuote = quoteToken && lc(quoteToken)!==zeroLc && !==NATIVE_TOKEN_ADDRESS ? lc : null`；若 `dexPool && lc(dexPool)!==zeroLc`：读 `_readV2State(lc(dexPool))`；若含 token：`quote = 另一成员`；若 normQuote 且不等 → throw `QUOTE_MISMATCH`（`dexPool ${dexPool} 配对币 ${quote} ≠ 毕业事件 quote ${normQuote}`）；返回 `{pair:lc(dexPool),quote}`；读失败（非 QUOTE_MISMATCH）继续；
  2) 权威 quote 优先 `preferredQuotes=[normQuote?, wbnb]` 去重；逐个 `factoryV2.getPair(tokenLc,q)` 非零 → 返回 `{pair:lc(pair),quote:q}`；
  3) 枚举 `chain.v2Quotes`（跳过已试）→ 第一个非零 pair 返回；
  4) V3-only 探测：`v3quotes = normQuote ? [normQuote, ...chain.v3Quotes.filter(!=normQuote)] : chain.v3Quotes`；遍历 `chain.v3Factories × unique(v3quotes) × chain.v3FeeTiers`：`f3.getPool(sorted(a,b),fee)` 非零 → `POOL_V3.liquidity()`；若 `liq>0n` → throw code `'V3_UNSUPPORTED'`, `主池仅在 PCS V3（pool=${pool} quote=${q} fee=${fee}）— 暂不自动卖`（异常读 liquidity 忽略继续）；
  5) 全无 → throw `'NO_V2_POOL'`, `未找到 ${tokenLc} 的 PCS V2 交易对（quote=${normQuote||'WBNB/候选枚举'}）`。
- `_anchorWatch(watch)`（L365-378）：stopped 或无 watch return；in-flight `_anchoring` 复用；`blockNumber = await provider.getBlockNumber()`；`state = await _readV2State(watch.pair, blockNumber)`；更新 reserve0/1；`watch.cursor = {blockNumber:Number(blockNumber), logIndex:-1}`；`stats.anchorCount++`；log debug `重锚 ${pair} @block ${blockNumber} reserve0=... reserve1=...`；finally 清 `_anchoring`。
- `_onNotification(name, log)`（L380-459）：
  - `!log || !log.address` return；`pairFromName = _pairFromSubName(name)`；`token = _pairToToken.get(lc(log.address))`；若 `!pairFromName || lc(log.address)!==pairFromName || !token` → `droppedForeignLogs++` return；
  - `logsReceived++`；watch 不存在或 !active return；
  - `blockNumber = parseBlockNumber(log)`、`logIndex = parseLogIndex(log)`；cursor 存在时：`blockNumber < cursor.blockNumber || (== && logIndex <= cursor.logIndex)` → `staleLogs++` return；
  - `kind = classifyTopic0(lc(log.topics?.[0]))`；无 → return；
  - `v2-sync` → `decodeV2Sync` 更新 `watch.reserve0/1`；`v2-swap` → `decodeV2Swap` + `swapFromV2(dec,watch.pool)`（解码异常 `decodeErrors++` warn `Swap 解码失败 ${pair}: ${msg}` return）；其它（含 v3-swap 理论不进订阅）return；
  - `watch.cursor={blockNumber,logIndex}`；`watch.lastEventAt=Date.now()`；`_lastLogAt=watch.lastEventAt`；
  - `txHash=lc(log.transactionHash)`；若 `kind==='v2-swap' && watch.lastEmitTx===txHash` → return（同 tx Sync 已发价，Swap 去重）；
  - `spot = spotFromReserves(watch.pool, watch.reserve0, watch.reserve1)`；invalid/≤0 → warn `池储备为 0，跳过价格 ${pair}` return；
  - `quoteRate = await _getQuoteRate(watch.quote)`；`priceBnb = spot.times(quoteRate)`；invalid/≤0 → warn `quote→BNB 汇率非法，跳过价格 ${pair} quote=${watch.quote}` return；
  - `watch.lastPriceQuote=spot; lastPriceBnb=priceBnb; lastEmitTx=txHash`；`stats.priceEvents++`；调用 `onPrice({tokenAddress:watch.token, pair:watch.pair, quoteToken:watch.quote, platform:watch.platform, priceQuote:spot, priceBnb, kind, swap:swapInfo, txHash, blockNumber, logIndex, eventTsMs: watch.lastEventAt})`。
- `_getQuoteRate(quote)`（L461-473）：`q=lc(quote)`；`q===chain.wbnb` → `new Decimal(1)`；缓存命中且 `<quoteRateTtlMs` → rate；否则 `rate = await resolveQuoteRateBnb(this._provider, this.chain, q, new Map())`（**每次传新 Map，不跨调用共享 quoteRates 缓存**；仅 watcher `_quoteRateCache` 缓存）；rate 非有限或 ≤0 → throw `quote→BNB 汇率不可得: ${q}`；缓存 `{rate, atMs: Date.now()}` 返回。

### 4.10 其它 live 支撑模块

#### 4.10.1 实例锁 `experiment-instance-lock.js`（L1-152）

- 锁文件：`path.join(os.tmpdir(), 'richer-js-exp-' + experimentId + '.lock')`（`LOCK_TAG='richer-js-exp'`）。
- `isPidAlive(pid)`：`process.kill(pid,0)`；true；捕获 `e.code==='EPERM'` 也 true；其它 false。
- `readPidCmdline(pid)`：linux 且 `/proc/${pid}/cmdline` 存在 → 读替换 `\0` 为空格并 trim；否则 `execSync('ps -p ${pid} -o command=')` trim；失败 null。
- `acquireExperimentLock(experimentId)`：无/非 string → throw `acquireExperimentLock: experimentId 无效: ${experimentId}`；payload `{pid:process.pid, cmd:process.argv.join(' '), acquiredAt: ISO}`；最多 3 轮：
  - `fs.writeFileSync(lockPath, payload, {flag:'wx'})` 成功 → `{ok:true,lockPath}`；非 EEXIST 错误 rethrow；
  - 读 holder JSON（损坏/null）→ 无有效正 pid → unlink 重试；
  - `!isPidAlive(holder.pid)` → unlink 重试；
  - `holderCmd = readPidCmdline(holder.pid)`：null → return `{ok:false, reason:'unknown-alive', holderPid, holderCmd:null, lockPath}`（fail-closed）；`holderCmd.includes(experimentId)` → return `{ok:false, reason:'held', holderPid, holderCmd, lockPath}`；否则（pid 复用）→ unlink 重试；
  - 3 轮后 `{ok:false, reason:'unknown-alive', holderPid:-1, holderCmd:null, lockPath}`。
- `releaseExperimentLock(experimentId)`：无效 return；unlink；非 ENOENT 错误 rethrow。
- `lockDeniedMessage(result)`：`held` → 多行（含 PID、命令、`请先优雅停止旧进程（SIGTERM 等 flush 完成，勿 SIGKILL 防丢行）:`、`  kill ${pid}`、`确认退出后再启动。若确认无进程在跑而锁残留（机器重启等），删除锁文件:`、`  rm ${lockPath}`）；其它 → 两行（`锁文件被 PID ${pid} 占用且无法核验其命令行（fail-closed 拒启）。`、`请手动核实该进程: ps -p ${pid} -o command=`、`与本实验无关时删除锁文件后重启: rm ${lockPath}`）。
- 语义：本机锁（不防跨机）；`--force` 不绕过锁；不自动杀旧进程；stale 自愈（死 pid/pid 复用/损坏锁）。`main.js` 锁持有到 stop 完成；`run-engine` virtual 持有到 SIGINT/SIGTERM，backtest 跑完后释放。

#### 4.10.2 `CryptoUtils`（`src/utils/CryptoUtils.js` L1-155）

- `constructor`：`encryptionKey = process.env.ENCRYPTION_KEY || generateKey()`；`generateKey()` 生成 32 random bytes base64 + console.warn 两行（`⚠️ 未设置ENCRYPTION_KEY环境变量，已生成临时密钥` / `🔑 请在.env文件中设置 ENCRYPTION_KEY`）；`algorithm='aes-256-cbc'`；`ivLength=16`；`saltLength=16`；`require('dotenv').config({path:'../../config/.env'})`（相对模块路径；进程通常已由 main 加载 `./config/.env`）。
- `_deriveKey(salt)`：`crypto.scryptSync(this.encryptionKey, salt, 32)`（Node scrypt 默认参数；salt 为 Buffer 或 string）。
- `encrypt(text)`：`!text` → 原样返回；随机 salt(16)/iv(16)；`cipher=createCipheriv('aes-256-cbc', key, iv)`；`encrypted = hex(cipher.update(text,'utf8','hex') + cipher.final('hex'))`；`result = saltHex + ':' + ivHex + ':' + encryptedHex`；返回 `Buffer.from(result).toString('base64')`；异常 log error `加密失败:` 并 throw `数据加密失败`。
- `decrypt(encryptedText)`：`!encryptedText` → 原样返回；`combined = Buffer.from(encryptedText,'base64').toString('utf8')`；按 `:` split；3 段 → `[salt,ivHex,encrypted]`，salt 为 hex buffer；2 段（旧格式）→ `[ivHex,encrypted]`，salt 固定字符串 `'salt'`；其它 → throw `无效的加密数据格式`；`key = _deriveKey(salt)`；`decipher=createDecipheriv(..., ivBuf)`；`update+final utf8`；返回明文；catch log error `解密失败:` 并 throw `数据解密失败`。
- `encryptConfig(config)` / `decryptConfig(config)`：钱包对象字段 `privateKey` 加解密（在 `wallet.privateKeyEncrypted` 标记时；解密后删标记）；私钥加解密失败 throw `私钥解密失败，请检查ENCRYPTION_KEY配置`。
- 兼容性：新格式 salt=16 hex；旧格式 salt='salt'（字符串转 Buffer 的 UTF-8 字节）必须实现与 Node `crypto.scryptSync` 默认参数（N=16384,r=8,p=1,maxmem=32MB）逐字节一致的派生（Rust 需验证 scrypt 库参数与 `Buffer.from(salt,'hex')` vs `'salt'` 字符串处理）。测试向量：以固定 `ENCRYPTION_KEY` 对固定明文加密/解密（含旧格式手工构造）须完全一致（fixture 捕获 Node 输出）。

#### 4.10.3 执行器服务/API（`ExecutorService.js` + `executors.routes.js` + `/api/live-wallets`）

- `SAFE_COLUMNS = 'id, name, address, blockchain, reserve_native, created_at, updated_at'`（**任何查询/响应不含 auth_token**）。
- `isEvmPlainPrivateKey(token)`：`typeof token==='string' && token.startsWith('0x') && token.length===66`（**未检查 hex 字符、未允许大写 hex 前缀后的 A-F 大小写？实际上不校验字符集**；`0x` + 64 任意字符也会被嗅探加密——**重要**：不是正则，只判前缀+长度；比 e2e 校验宽松；复刻或收紧交 Lead，O-19）。
- `ExecutorService.create({name,address,auth_token,reserve_native})`：缺任一 → error.status=400 `name, address, auth_token 为必填项`；`encrypted = isEvmPlainPrivateKey(auth_token) ? new CryptoUtils().encrypt(auth_token) : auth_token`；insert `{name,address,auth_token:encrypted,blockchain:'bsc',reserve_native: reserve_native ?? 0.01}` `.select(SAFE_COLUMNS).single()`；23505 → status 400 `该地址已存在执行器: ${address}`；返回行。
- `list()`：order `created_at` desc；错误 throw。`getById(id)`：single；PGRST116 → null；错误 throw。
- `update(id, updates)`：只 patch 提供字段（name/address/reserve_native/auth_token 真值嗅探加密）；空 patch → status 400 `无可更新字段`；`updated_at=ISO`；update `.eq('id',id).select(SAFE_COLUMNS).single()`；23505 → 400 `该地址已存在执行器: ${updates.address}`；PGRST116 → 404 `执行器不存在: ${id}`。
- `remove(id)`：查 `experiments.select('id, experiment_name, config').eq('trading_mode','live')`；linked = `e.config?.wallet?.executorId === id`；linked 非空 → status 400 `该执行器关联了 ${n} 个 live 实验，请先解除关联（实验: ${names.join(', ')}）` + `err.linked=[{id,name}]`；否则 `delete().eq('id',id)`；返回 true。
- 路由校验（`executors.routes.js`）：GET `/` `{success:true,data}`；GET `/:id` 404 `{success:false,error:'执行器不存在'}`；POST：`name` trim 非空（400 `name 必填`）；address `/^0x[0-9a-fA-F]{40}$/`（400 `address 必须是 EVM 地址（0x + 40 hex）`）；auth_token 必填 string（400 `auth_token 必填（明文私钥或密文）`）；reserve_native 非负（400 `reserve_native 必须为非负数（BNB）`）；201；PUT 同校验、`auth_token` 缺省/空串不修改；DELETE `{success:true}`；错误 `fail` 取 `err.status || 500`，透传 `linked`。
- `GET /api/live-wallets`（`web-server.js L609-634`）：`experimentFactory.list({tradingMode:'live', limit:200})`；遍历：`wallet=exp.config?.wallet`；`!wallet?.address || wallet?.executorId` skip；lower 去重（保留最新实验，list 倒序）；输出 `{experimentId, experimentName: exp.experimentName || exp.config?.name || exp.id, address, source: wallet.privateKey ? 'eoa' : 'baw'}`；**不返回私钥/密文**；错误 500。

#### 4.10.4 Telegram 告警（`AbstractTradingEngine._initializeTelegramNotifier` L369-390；`FourMemeWssTradingEngine._notifyLiveAlert` L1551-1561）

- 初始化仅 `this._mode === TradingMode.LIVE && baseConfig.telegram.liveAlerts.enabled === true`（**读 `config/default.json` 的 `telegram.liveAlerts`，实验 config 不可覆盖**；当前基线 default.json L5-10 为 `enabled: true`）。构造 `new TelegramNotifier({enabled:true})`；`setDbManager(dbManager)`；若 `notifier.enabled` info log `Telegram 通知已启用`；否则 warn `telegram.liveAlerts.enabled=true 但缺少凭证 env（TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID），live 告警不可达`（notifier 构造内缺凭证时 `enabled=false` 并 console.warn，不 throw）。
- `_notifyLiveAlert(title,message)`：先 `logger.error(experimentId,'LiveAlert', `${title} | ${message}`)`（**即使无 Telegram 也有 error 日志**）；若 `_telegramNotifier` try `await sendMessage(`⚠️ [${experimentId}] ${title}\n${message}`)`，catch warn `Telegram 推送失败: ${msg}`。调用点：卖出熔断、外部处置仓位、买入熔断、粉尘残仓清理、毕业持仓、外盘 watcher 初始化/订阅失败、gang 毕业人工处置等。告警通道尽最大努力不阻断交易流。

#### 4.10.5 FA preFilter 实时平移（`_initializeDataSources` L918-970；`_test_live_prefilter_parity`）

- 条件：`this._mergedWsConfig().faPreFilter !== false`（缺省开；显式 false 关）。
- 用 `ConditionEvaluator.extractBuyRangeFromCondition(s.condition)`（**AST 直传**；`String(s.condition)` 是 `[object Object]` 会让提取恒 null！e50 事故）收集所有 `action==='buy'` 腿的 age 区间（单位分钟）；`factorAggregator.setPreFilter(ranges.length>0 ? ranges : null)`；有区间 log `FA preFilter 已启用（默认开，fourmemeWs.faPreFilter=false 可关）：${n} 个买腿区间并集 ... | ...`；无区间 log `FA preFilter 开启但无可提取 age 区间的买腿（OR 结构/无 age 子句）→ 不过滤`。
- 语义：出窗且未持仓 token 的 `_buildFactorMap` 返回 null → `processTick/applyWalletTick` 尾部不 emit factorsUpdated（不触发买腿/TPA per-tick）；持仓豁免（FA `_positions.size===0` 门保证）；`_runBuyEvaluation` 独立全量重建零影响；live 不调 `shouldSkipTickBuild`。对拍 A/B 两臂 `preFilterSkipped` 须相同（红线 14）。

#### 4.10.6 默认关服务（契约与 Gate 0 判定）

##### `GmgnPreBuyService`（`core/GmgnPreBuyService.js`，默认关；Gate 0 不迁）
- 配置 `fourmemeWs/flapWs.gmgnPreBuy`：`{enabled:false, timeoutMs:3000, perTokenTtlMs:5000, failCooldownMs:10000, saveRaw:true}`（default.json L181-190；`enabled === true` 才构造）。
- 接口：`extractGmgnPreBuySummary(info)` 纯函数（返回摘要结构：`visitingCount, holderCount, priceUsd, marketCapUsd, hotLevel, liquidity, imageDupCount, launchpad, launchpadStatus, launchpadProgress, walletTags{topWallets,bundlerWallets,bundlerRatio(round1(bundler/top*100)),sniperWallets,freshWallets,smartWallets,whaleWallets,renownedWallets,ratTraderWallets,creatorWallets}, stat{15 键}, dev{8 键}, link{3 键}`；info 非空对象才返，否则 null；数值提取 `_num` 非法→null；`_str` 空→null；marketCapUsd 优先 `price*circulating_supply`（circ>0）否则 `market_cap`）；`computePreBuyAttention(visitingCount,buyContext)`（vc null/非有限→null；context 非对象→null；wallets/volume 有限>0 否则 0；vc>0 否则 0；返回 `{buyWallets,buyVolumeBnb, visitorsPerBuyer: wallets>0?round1(vc/wallets):vc, visitorsPerBuyBnb: volume>0?round1(vc/volume):vc}`）；`GmgnPreBuyService(config,logger)`：`fetchPreBuy(tokenAddress,chain='bsc',buyContext=null)`（key=`${chain}:${lower}`；成功缓存 TTL；失败冷却；inflight join；`_fetch` 无 `GMGN_API_KEY` → `_failResult('no_api_key',...)`；`Promise.race(req, timeoutMs)`；超时 `status:'timeout'`, `failReason:'timeout(3000ms)'`；无摘要→`not_indexed`；异常→`error`；**任何失败 `passed:true` fail-open**；`_withContext` 仅 status ok 且有 summary 时算 attention；`_failResult` 结构 `{status,passed:true,reason:null,failReason,fetchedAt,durationMs,fromCache:false,summary:null,attention:null,raw:null}`）；`destroy()` 清 Map。
- 引擎挂点（若保留观测）：全部买前拦截放行、确认要买入、`processSignal` 之前同步 await 一次 `fetchPreBuy(token.token, token.chain||'bsc', {buyWallets: factorResults?.buyWallets ?? 0, buyVolumeBnb: factorResults?.buyVolumeBnb ?? 0})`；异常兜底 `gmgnPreBuyInfo={status:'error',passed:true,reason:null,failReason:\`error: ${msg}\`,...}`；结果排队写 signal metadata `gmgnPreBuy`（`_queueSignalMetadataWrite(signalId,{gmgnPreBuy:gmgnPreBuyInfo})` 或与 preBuyCheck 留痕合并写）；日志 ok 行 `👁️ 买前 GMGN 快照 | ... vc= holders= bundler= smart= whale= kol= ...ms(cache)` / 失败 warn `⚠️ 买前 GMGN 未取到（fail-open 放行）| ... status= ...`；BacktestEngine 零接线；`stop()` `destroy()`。不产生 FA 因子键。
- **不迁处置**：Rust 不实现服务与 API 调用；实验配置若启用，行为差异=无观测（fail-open 语义不影响交易）；若需对拍默认关路径：`_gmgnPreBuyEnabled=false` → 零调用、metadata 无 `gmgnPreBuy` 键。

##### `GmgnEntryCheckService`（默认关；Gate 0 不迁）
- 配置 `gmgnEntryCheck {enabled:false, holdSec:180, scanIntervalSec:10, retryIntervalSec:30, timeoutMs:8000, failCooldownMs:60000}`（default.json L242-251）。
- 接口：`checkEntry(tokenAddress, chain='bsc')`：key `${chain}:${lower}`；失败冷却（`_fails`）内返回 unknown；inflight join；`_fetch` 无 key→unknown('no_api_key')；`GMGNTokenAPI.getTokenInfo` 异常→unknown(`error: ...`)；`_classify(info)`: `!info`→unknown('not_indexed')；`!info.wallet_tags_stat` 或非对象→unknown('tags_missing')；`smart=tags.smart_wallets, whale=tags.whale_wallets, renowned=tags.renowned_wallets` 任一非有限 number→unknown('tags_malformed')；`entered = smart+whale+renowned > 0`；返回 `{state: entered?'entered':'none', smartWallets,whaleWallets,renownedWallets, topWallets:_num(tags.top_wallets), checkedAt, durationMs, fromCache:false, failReason:null}`；unknown 结果写失败冷却；确定结果清冷却；`destroy()` 清 Map。**任何失败 `state:'unknown'` fail-open，不投影**。
- 引擎接线（若保留）：`enabled===true` 才构造 service/states；买成点 `_recordGmgnEntryBuyObs(signalId, tokenAddress)` fire-and-forget（仅 `signalId && tokenAddress`）写 signal metadata `gmgnEntryObs{state,smartWallets,whaleWallets,renownedWallets,topWallets,checkedAt,...(failReason?{failReason}:{})}`（含 unknown）；10s interval `_gmgnEntryScan` 遍历持仓：跳过 done、距上次 < retryIntervalMs、买/卖执行中、非 bought、`buildFactorMap(addr,now)` null、`realHoldDuration*1000 < holdSec`；到点调 checkEntry；回调竞态防线 `_gmgnEntryStates.get(addr)!==st` 丢弃；unknown 不投影留待重试；entered/none 写 `st.done=true; checkedAt` 并 `FourMemeFactorAggregator.setGmgnEntryFactors(addr,{state,smartWallets,whaleWallets,renownedWallets,topWallets?,checkedAt})`（五键投影见 §7）；清仓自清理/再买入 `_resetGmgnEntryFor`（删 state + clear factors）；stop 清理+destroy；Backtest 零接线。
- **不迁处置**：Rust 不实现服务/interval/FA 写入；FA 五键按默认投影（`gmgnEntryChecked=0`、其余 null；见 §7）。

##### `AccountHealthMonitor`（默认关；Gate 0 不迁）
- 配置 `accountHealthCheck {enabled:false, firstWindowMin:10, fastIntervalSec:30, slowIntervalSec:120, timeoutMs:15000, cacheTtlSec:30, failCooldownSec:60}`。
- 接口：`checkAccount({handle, announceTweetId=null})`：空 handle→unknown('no_handle')；handle lower 为 key；TTL cache 复用（含 unknown，fromCache=true）；连续失败≥maxConsecutiveFails(默认3) 且距缓存 at < failCooldownMs → unknown('fail_backoff')；inflight join；`_probe`：动态 require `twitter-validation/new-apis` `getUserByScreenName`/`getTweetDetail`；`withTimeout` Promise.race 超时哨兵 `{__timeout:true}` → unknown；第一层账号：抛 `ACCOUNT_GONE_MESSAGE=/用户不存在|空响应骨架/` → deleted('account_gone')；其它异常→unknown(`user_info_error: ...`)；第二层 `userInfo.statuses_count===0` → tweets_gone('statuses_zero')；第三层若有 announceTweetId：`getTweetDetail` 超时→unknown；`String(tweet?.tweet_id||'') !== announceTweetId` → tweets_gone('announce_tweet_id_mismatch')；抛 `TWEET_NOT_FOUND_MESSAGE=/推文详情获取失败/` → tweets_gone('announce_tweet_not_found')；其它→unknown；否则 active('ok')；`_settle` 写缓存 + unknown 累计失败/非 unknown 清零 + state!=='active' warn 日志；destroy 清 Map。
- 引擎接线（若保留）：`enabled===true` 才构造；`_accountRecheckStates` per-token `{handle,announceTweetId,lastCheckAt,firstHeldAt,resolved}`；`_accountHealthScan` interval `min(fastIntervalSec,30s)`：持仓遍历 + 懒解析宣告账号（token_narrative.twitter_info；负缓存 resolved；DB 错误 60s 节流）→ 双档节流（`heldMs < firstWindowMin*60s ? fastIntervalSec : slowIntervalSec`）→ checkAccount fire-and-forget → 竞态防线回填 `setAccountHealthFactors(addr,{state,...})`；清仓自清理；`_resetAccountRecheckFor`；stop 清+destroy；Backtest 零接线。
- **不迁处置**：Rust 不实现服务/interval；FA 键 `issuerAccountState` 默认 null（见 §7）。

##### `ObservationSignalService`（默认关；迁移范围待裁 O-8）
- 配置段 `observationSignals` 不在 `config/default.json`（缺段即关；`enabled === true` 才构造）。DEFAULTS `{maxPerToken:3, intervalMs:60000, marketCapThreshold:16}`；RANGES `{maxPerToken:[1,10], intervalMs:[5000,3600000], marketCapThreshold:[0,1000000]}`；构造校验：undefined→default；否则必须**整数**且在区间，否则 throw `observationSignals.${key} 非法: ${val}（须整数 [${min},${max}]）`。
- 接口：`init()` 分页 1000/页 `select('token_address,created_at').eq('experiment_id',id).eq('signal_type','OBSERVE').order('created_at',{ascending:true}).range(offset,offset+999)`；重建 `_states` Map token→`{count,lastAt=max created_at ms}`；查询 error throw `观察信号状态重建查询失败: ${msg}`（引擎侧 catch 置 service=null + error 日志 `观察信号机制启用失败，本次不启用: ...`，交易照跑）。
- `evaluate(token, factors, nowMs)`（同步纯内存，不 throw）：state 默认 `{count:0,lastAt:0}`；`evaluateCore({factors,state,cfg,nowMs,alreadyBought: token.status==='bought'})`：
  - `alreadyBought` → `{shouldRecord:false,reason:'bought'}`；
  - `state.count >= maxPerToken` → `cap`；
  - `narrativeHit = factors.narrativeRating===2 || ===3`；`marketCapHit = Number.isFinite(factors.marketCap) && factors.marketCap > marketCapThreshold`（**严格 >**）；
  - 均否 → `conditions`；
  - `state.count>0 && nowMs - state.lastAt < intervalMs` → `interval`；
  - `trigger = narrativeHit&&marketCapHit ? 'both' : narrativeHit ? 'narrative' : 'marketcap'`；返回 `{shouldRecord:true,trigger,rating:narrativeHit?factors.narrativeRating:null,marketCap:factors.marketCap,index:state.count+1}`。
  - `shouldRecord` 真：先更新 `_states`（`count+1,lastAt=nowMs`）再 `_save(...).catch(warn '观察信号落库失败（丢该行不回滚）| ...')`；异常 warn `观察信号评估异常: ...`。
  - `_save`：reason parts（narrative→`叙事评级 ${rating}`；marketcap→`市值 > $${threshold}`；both 拼接 ` + `）→ `reason='观察信号·未交易代币（'+parts+'）'`；TradeSignal `signalType:'OBSERVE', action:'hold', confidence:null, chain: token.chain||'bsc', metadata:{observation:{index,maxPerToken,trigger,rating,marketCap,marketCapThreshold}, strategyId:null, strategyName:'观察信号', trendFactors: buildFactorValuesForTimeSeries(factors)}`；`validate()` 失败 throw `观察信号行校验失败: ...`；`save()`；**不写 execution_status**（不进 rejected 统计）。
- 引擎挂点：`_initializeDataSources` `obsCfg.enabled===true` 才构造 + init；`_onFactorsUpdated` 买腿分支（未 bought、不在 buying）在叙事触发检查后 `if (this._observationService) this._observationService.evaluate(token, factors, tick.timestamp)`（同步直调不 await；**必须位于 `_scheduleDebouncedBuy` 之前同分支**，源码锁测试窗口）；BacktestEngine 零接线；stop 无显式 destroy（实例随引擎丢弃；`_observationService` 不参与 stop 清理块——检查实际：stop 未清 observationService，需确认；§10 O-8 记录）。
- **迁移判定**：active-surface「叙事分析」行提及“叙事观察信号”不迁，但默认关服务列表未列 ObservationSignalService；Lead/user 待裁（O-8）。若迁：仅 virtual/live、默认关、与交易副作用隔离；若不迁：保留配置段校验/`enabled:false` 零行为与 FA 默认叙事键（narrativeRating=null 等）。

### 4.11 legacy pre-check / GMGN 旧层接口契约（Gate 0 不迁，仅边界契约）

> 现役主包 v185 22 买腿全部 `signalGate=true`，legacy 字段（`preBuyCheckCondition`/`repeatBuyCheckCondition`/`gmgnCheckCondition`/`narrativeCallCondition`）0 条；`loadStrategies` 对同腿 signalGate 与七旧门字段互斥 fail-fast。以下契约用于：Rust 启动/策略加载的边界判定（是否允许 legacy 字段）、对拍默认零值、以及 O-3 决策。

- `PreBuyCheckService`（`pre-check/PreBuyCheckService.js` 2006 行）：
  - 构造 `(supabase, logger, config={...DEFAULT_CONFIG, ...})`：创建 `TokenHolderService`、`EarlyParticipantCheckService`（`calculateGrowthScore:false`，`fixedWindowSeconds=config.earlyTradesLookbackSeconds` 如提供）、`WalletClusterService`、`StrongTraderPositionService`、`WalletLabelService`、`SameNameTokenService`、`ConditionEvaluator`。
  - `initialize(chain='bsc')`：`holderService.initWalletCache(chain)`、`walletLabelService.initLabelCache(chain)`；log `[PreBuyCheckService] 服务初始化完成`。`BacktestEngine` 无 legacy 买腿时跳过 initialize 并打日志（现役）。
  - `performAllChecks(tokenAddress, creatorAddress, experimentId, signalId, chain='bsc', tokenInfo=null, preBuyCheckCondition=null, options={})`：`options` 字段含 `checkTime, skipHolderCheck, skipEarlyParticipant, tokenBuyTime, drawdownFromHighest, buyRound, lastPairReturnRate, narrativeRating, narrativeCorpusLagSec, earlyReturn, narrativeLeaderHot/Count/MaxMultiple, tweetAuthorType, dataCollectionRound, totalSupply, sourceExperimentId, gmgnIssuerTokenCount, gmgnBundlerWalletRatio, gmgnRiskCovered, gmgnVisitingCount, earlyTradesRouterLowSideSeen, earlyTradesRouterRejectCount, gmgnUserPct, platform` 等；空 condition→`'true'`；流程：已知因子合取项短路（`_evaluateKnownFalseTerm`）→ 并行 holder/creator/sameName + early（P10）→ 收集 cluster/strong/label/earlyTrader 黑白名单 → `_evaluateWithCondition(...)`；异常返回 `_buildFailedResult(startTime, '购买前检查失败: ...', options, errorMessage)`（`canBuy=false` + 空因子值）。
  - 返回结构（`_evaluateWithCondition` / `_buildFailedResult` / `getEmptyFactorValues`）：`canBuy`、`checkReason`、`reason`?、`failedConditions`、`preBuyCheck:1/0`、`checkTimestamp`、`checkDuration`、早期交易者/早期参与者因子（如 `earlyTraderBlacklistCount/WhitelistCount/UniqueParticipants/BlacklistRatio/CanBuy`、`preTraderCanBuy/CheckReason`、`creatorIsNotBadDevWallet`、`buyRound`、`lastPairReturnRate`、`narrativeRating`（空值默认 9）、`narrativeCorpusLagSec`、`earlyReturn`、`narrativeLeader*`、`gmgnIssuerTokenCount/BundlerWalletRatio/RiskCovered/VisitingCount`（空 0）、`tweetAuthorType`、`dataCollectionRound`、`strictSameName*`、EarlyParticipant 因子族（`earlyTradesChecked/Timestamp/Duration/CheckTime/Window/ExpectedFirst/Last/Data*/Coverage/ActualSpan/RateCalcWindow/VolumePerMin/CountPerMin/WalletsPerMin/HighValuePerMin/TotalCount/Volume/UniqueWallets/HighValueCount/FilteredCount/PerWallet/MaxWalletTrades/FinalLiquidity/DrawdownFromHighest/NetBuyRatio/NetBuyCovered/UniformBuyWallets/ClusterN/ClusterRatio/Covered/SniperHoldingPct/Wallets/Holders/Covered/Top1BuySharePct/Top1BuyBnb/BuyBnb/Covered/RouterPct/RouterCovered/NoInnerData` 等）、WalletCluster/Label/StrongTrader 因子族。
  - `static getConditionFactorKeys()`：PreBuy 因子键集（loadStrategies 第 3 参数校验用）；`getPerfStats()`。
- `EarlyParticipantCheckService`（`pre-check/EarlyParticipantCheckService.js` 1157 行）：构造 `(logger, config, supabase)`；`DEFAULT_CONFIG {fixedWindowSeconds:90, lowValueThreshold:10, highValueThreshold:80, calculateGrowthScore:false, accelerationSegments:3, calculateGrowthMetrics:false, maxTickRows:2000, uniformDustThresholdBnb:0.01}`；`performCheck(tokenAddress, innerPair, chain, launchAt, checkTime, totalSupply=0)` 查 `wss_price_ticks` 前 90s 窗（闭区间 `[checkTime-90, checkTime]`、`price_outlier=false`、`price_usd` 非空、按 `(timestamp, log_index)` 升序；回放可注入 `_replayTicksIndex`）→ 计算因子并返回（结构见 `result` L~130-240：`earlyTradesChecked:1`, 时间/窗/覆盖、速率、绝对值、净买 `earlyTradesNetBuyRatio/Covered`、等额簇、sniper、top1 买占比、router 占比、`earlyTradesNoInnerData`（trades 空=1）、内部 `_trades`）；异常返回 `_getEmptyResult()`（不影响主流程）；无内部数据时旧路径 fail-closed 拒绝（`早期参与者数据未获取到，拒绝交易`，L~1090）；`getConditionFactorKeys()` 供 PreBuy 因子键集；`evaluateEarlyParticipants(checkResult, strategyConfig)`（高价值数/速率阈值默认 8/5.6/10.6）。
- `TokenHolderService`（`holders/TokenHolderService.js`）：存活仅 `initWalletCache(chain)`（读 `wallets` 表按 category `pump_group/negative_holder/dev` 黑名单与 `good_holder` 白名单，分页 1000，缓存 `_cacheLoaded`）、`checkEarlyTradersRisk(trades)`（名单匹配因子 `earlyTrader*`）；AVE holder 检查族已删除；`getConditionFactorKeys()` 支持。
- `GmgnRiskCheckService`（`pre-check/GmgnRiskCheckService.js` 265 行）：`GMGN_CONDITION_FACTOR_KEYS` = `['gmgnIssuerTokenCount','gmgnBundlerWalletRatio','gmgnRiskCovered','gmgnVisitingCount','narrativeCategory','gmgnBuyWallets','gmgnBuyVolumeBnb','gmgnVisitorsPerBuyer','gmgnVisitorsPerBuyBnb','marketCap', ...GWP_FACTOR_KEYS]`；`check(token,chain='bsc')`：TTL 成功复用/失败冷却（默认 timeout 5000 / ttl 5000 / failCooldown 10000）；无 `GMGN_API_KEY` → `_noDataResult('no_api_key')`；`checkAndEvaluate(token,chain,condition,narrativeCategory=null,gwpFactors=null,buyContext=null)`：合并 context；`computeGmgnAttentionFactors(factors,buyWallets,buyVolumeBnb)`（covered≠1 → 四键全 0；vc>0 否则 0；比值 round1；wallets/volume 0 时取 vc）；`static evaluateFactors(factors, condition)`：空 condition → `{passed:true,evaluated:false,reason:null}`；`gmgnRiskCovered !== 1` → `{passed:true,evaluated:false,reason:'gmgn_check_no_data(...|gmgn_check_no_data)'}`（**fail-open**）；条件 eval 返回 `{passed,evaluated:true,reason: ok?null:`gmgn_check_failed(${cond})`}`；catch → `{passed:false,evaluated:true,reason:`gmgn_check_error(${msg})`}`（**fail-closed**）；`getConditionFactorKeys()`。
- 其他 pre-check 服务（`SameNameTokenService`、`StrongTraderPositionService`、`WalletClusterService`、`WalletLabelService`、`sniper-detector`、`router-gate-state`、`NarrativeDirectCaller`、`SameNarrativeLeaderService`、`GmgnWalletStatsService`）：均 Gate 0 不迁；仅保留其因子键在策略加载因子集/FA 默认投影中的位置（如需 O-3）。`aggregator-routers.js` 已迁 core，不在此重复。
- **引擎启动边界建议**：Rust 不构造 PreBuyCheckService/NarrativeDirectCaller/SameNarrativeLeaderService/GmgnRiskCheckService（Gate 0）；对所有买腿若出现 legacy 字段则：**按 Gate 0「legacy 条件链不迁」策略应显式拒启或忽略并告警**（两者语义差异 O-3，交 Lead/用户）；若要求严格复刻现役（所有腿 signalGate + legacy 互斥 fail-fast），可在策略包加载层拒绝 legacy 字段，并在矩阵中记录。

---

## 5. 公式 / 判据 / 方向 汇总

### 5.1 交易层公式与阈值（精确）

- L1 预成交校验：`ratio = quoteRaw / 10^decimals / expectedOut`；`ratio < minOutRatio` 拒；默认 `minOutRatio=0.5`（引擎 `_liveMinOutRatio` 取 `live.minOutRatio ?? 0.5`）；返回 ratio.toFixed(6)/quoteOutUi.toFixed(8)。
- FourMeme buy：`minAmountOut = amountOut * (10000 - slippageTolerance*100) / 10000`（slippageTolerance 缺省/falsy→5%，默认 9500/10000）；引擎传 `_liveSlippagePct`（默认 20 → 8000/10000）；`value = amountMsgValue || amountIn`；回退 `buyToken` maxFunds=`(estimatedCost || amountIn) + 1e15`。
- FourMeme sell：6 位向下截断 `amount - amount % 1e12`；钳制余额；`minFunds = funds * (10000 - (slippageTolerance || 5)*100) / 10000`（funds=gross；0→1）；L1 用 `netIncome = funds - fee`；实收=`bnbAfter - bnbBefore + gasUsed*effectiveGasPrice`，谓词 `after > bnbBefore`。
- Flap direct buy：`minOutAnchor = (expectedOutRaw && expectedOutRaw<quoteOut) ? expectedOutRaw : quoteOut`；`minOutputAmount = anchor * (10000 - round(slip*100)) / 10000`（`slip=options.slippageTolerance`；缺省 1%→9900/10000；引擎传 20→8000/10000）；`expectedOutRaw = floor? toFixed(0) via Decimal mul(1e18)`（四舍五入到整数，Decimal default rounding ROUND_HALF_UP）。
- Flap direct sell：同式以 `quoteOut` 为锚；无报价→`1n`；实收=`bnbAfter - bnbBefore + gasCost`，谓词 `after > bnbBefore`。
- Flap 换算：`keepBps = 10000 - round(slip*100)`（缺省 9900）；买卖两段 minOut 均 `anchor * keepBps / 10000`；PCS 段 `pcsMinOut = predictedQuoteOut*keepBps/10000`（买）/`minOutBnb = bnbMinOut*keepBps/10000`（卖）；实收卖=全钱包 BNB 差 + 两段 gas 补偿。
- Flap 税门：`buyTaxRate > maxTaxBps || sellTaxRate > maxTaxBps` 拒（默认 300 bps；单边超即拒；字段缺失/非法/查询失败 fail-closed `preflightReject`）。
- PCS buy：`amountOutMin = expectedOut * floor((1-slippage)*10000) / 10000`；slippage 默认 0.01。
- PCS sell：`expectedOut = getAmountsOut(amountIn, route.sellPath) 末端`；`amountOutMin = expectedOut * floor((1-slippage)*10000) * 96 / 1000000`；引擎 PCS `slippage = clamp(_liveSlippagePct/100, 0.001, 0.5)`（20%→0.2；公式 `expectedOut*8000*96/1e6 = expectedOut*0.768`）。
- PCS AMM：`out = amountIn*997*reserveOut / (reserveIn*1000 + amountIn*997)`；`in = reserveIn*amountOut*1000 / ((reserveOut-amountOut)*997) + 1`；gasLimit 缓冲 `est*120/100`（买/卖/approve）。
- Gas：`_resolveGasPrice` 见 §4.2.4（动态：链价≤max 用链价；max(<0.01 gwei 或 null 或失败)→max；竞价 max(chain×mult, minGwei) 钳 max；pinned→max）；`_resolveGasLimit` fixed：min(fallback,cap)；estimate：min(floor(est*1.3),cap)；失败 fallback（不钳）。PCS 独立：`getOptimalGasPrice=getFeeData.gasPrice`（失败 5 gwei；无上限/竞价）；`_safeEstimateGas` 3 次重试每次 sleep 2s，失败按错误类别 throw 或返回 conservative defaultGasLimit(300000)。
- 费用/滑点阈值汇总：`_liveSlippagePct` 缺省 5（config 默认 20）；`_liveMaxGasPriceGwei` 缺省 10；`_liveGasBidMultiplier` 4；`_liveGasBidMinGwei` 0.2；`_liveMaxTaxBps` 300；`_liveMaxPositionTokens` 0；`_sellCbFailures` 5；`_sellCbCooldownMs` 1800000；`_buyCbFailures` 3；`_sellFailureCooldownMs` 60000；`_liveHoldingsSyncMs` 300000；`_liveTxWaitTimeoutMs` 120000；`_dustCloseValueBnb` 0.0001；`_reserveNative` 0.01。
- 买入金额：`_buyAmountFor`：manualAmountBnb(finite>0) → 卡 `_perCardBNB*cards*quota.ratio` → 非卡 `_tradeAmount*quota.ratio`；`quota.ratio===1` 走无乘法原表达式（逐位不变）。
- 买入链上资金门：`nativeBalance >= amountInBNB + reserveNative`（Decimal 比较）；不通过早退（不计熔断）。
- 持仓上限：`_liveMaxPositionTokens>0 && !_getHolding(addr) && heldCount(amount>0) >= limit` 拒新开仓（不拦加仓）。
- 粉尘门：`dustCloseValueBnb > 0 && expectedNativeOut != null && expectedNativeOut < dustCloseValueBnb`（严格 `<`；`expectedNativeOut` 缺失 fail-open；显式 0 关门；先于毕业路由）。
- 记账量：全清 `sellPct>=1` → `holdingDec`（账面 Decimal 原值）；部分 → `new Decimal(qtySold)`；粉尘 → `holding.amount`。
- 实收余额差法：买=`tokenBalanceAfter - tokenBalanceBefore`（谓词 `after - before > 0`）；卖=`bnbAfter - bnbBefore + gasUsed*(receipt.gasPrice||gasPrice)`（谓词 `after > bnbBefore`）；重读 budget 1500ms/interval 150ms；PCS 卖=`bnbAfter - bnbBefore + gasCost`（无重读）；PCS 买无余额差（返回 expectedOut，verifyTokenTransfer 布尔）。
- 回撤策略（`evaluateExternalTrailingExit`）：默认 25%；`prevPeak==null || price >= prevPeak` → 新峰（`peakPriceBnb=price.toString()`, `peakAt=nowMs`, `lastPriceBnb`, `lastAt`, `drawdownPct=0`, isNewPeak=true, shouldSell=false）；否则 `drawdown=(prevPeak-price)/prevPeak*100`（Decimal），`shouldSell = drawdown >= threshold`（Decimal gte 恰线命中），state 保留 peak，`lastPriceBnb/lastAt/drawdownPct` 更新，触发时 `triggeredAt=nowMs`；非法 threshold（非有限/≤0/≥100）throw `external trailing exit: drawdownPct 非法 (...)`；非法 price throw `external trailing exit: priceBnb 非法 (...)` 或 `必须为正有限数 (...)`。
- 观察信号：`rating===2||3` 或 `marketCap > threshold`（严格 >；默认 16 BNB 域）；`count<maxPerToken`；首行立即、之后 `now-lastAt>=intervalMs`；`index=count+1`。
- 实例锁/钱包：见 §4.10。

### 5.2 外盘 watcher 判据/单位

- `spotFromReserves`：quote per token = `(rQuote/10^dQuote) / (rToken/10^dToken)`；任一侧 0→null。
- `swapFromV2` 方向：`quoteIn>0` → buy（quote 进池、token 出池），`quoteOut>0` → sell；矛盾或 quote 全 0 → throw。
- `swapFromV3`：有符号 amount0/amount1；quote 全 0 throw；spot 由 sqrtPriceX96 派生。
- watcher 价格：`priceBnb = priceQuote * quoteRate`（quote→BNB；WBNB 恒 1；非 WBNB 先 V2 `(quote,wbnb)` 储备现价（WBNB 储备 ≥0.01 BNB），否则 V3 最深 liquidity 池现价；找不到→异常→本条日志处理失败计数，不回调价格）。
- 游标：`{blockNumber, logIndex}`；订阅 ack 重锚 `{latestBlock, -1}`；只处理严格更晚 `(block, logIndex)`；同 tx Sync 先发价，同 tx Swap 去重（`lastEmitTx===txHash`）；新 tx Swap/Sync 发价更新 `lastEmitTx`。
- V3-only 主池（liquidity>0）→ `V3_UNSUPPORTED`（不订阅、不自动卖）；无 V2 池 → `NO_V2_POOL`；无任何候选 → `NO_PAIR`。
- 外盘 watcher 不订阅 factory/router/全局池；只 `logs` 且 address=单 pair、topics=[V2_SWAP,V2_SYNC]（作为 OR 条件数组）。

### 5.3 fail-open / fail-closed 方向总表（易错项）

| 场景 | 方向 | 证据/行为 |
|---|---|---|
| L1 `assertMinOut` 参数缺失/非法/报价为 0 | fail-closed throw | 四分支 |
| FourMeme/Flap 买入 `expectedTokenOut` 缺失 | fail-closed（trader 返回失败；引擎计买入连败） | `assertMinOut` throw |
| FourMeme 卖 `trySell` 失败（有 expectedNativeOut） | fail-closed throw | 拒裸奔；无锚则继续 minFunds=1 |
| Flap 卖 `quoteExactInput` 失败（有锚） | fail-closed throw | 同上 |
| Flap `getTokenV8Safe` 失败/税字段缺失/超 300bps | fail-closed `preflightReject:true`（**不计买入熔断**） | §4.5.4 |
| FourMeme/Flap 回执超时未上链 | fail-closed throw 带 txHash，**绝不自动重发**；reset nonce | §4.7.2 |
| FourMeme/Flap 回执 revert（status!==1） | throw reverted | 同上 |
| nonce 错误无法取证 raw | fail-closed 不重试 | `_nonceGuard` |
| already known | 恢复追踪不重发 | `_recoverTxFromAlreadyKnown` |
| decimals ≠18 / 查询失败 | fail-closed 拒交易 | `_assertDecimals18` |
| 买入/卖出余额差读零 | 重读预算耗尽仍保留原值（不造数）→ 引擎按信号价估算兜底 | `_settleBalanceRead` |
| 链上成交后 `trade.save()` 失败 | **fail-open 按成功收口** + `[LIVE_TRADE_ROW_LOST]` error | `_liveSaveTradeRow` |
| 信号行异步插入失败 | 重试一次（150ms），仍失败 `SignalRowLost`；交易按成功收口；trade 行 FK 失败会触发 LIVE_TRADE_ROW_LOST | `_enqueueSignalInsert` + `_awaitSignalRowReadyForTrade` |
| 记账失败（PM） | fail-open 不改变链上成功语义；先对账(cash) / 精度钳制(≤1e-9)后重试；二次失败返回 null + error | `_liveRecordTrade` |
| 链上余额=0 卖出 | externalDisposal（不计熔断连败；长冷却 30min + 告警） | `_executeSellLive`/`_executeSell` |
| 报价锚缺失（卖出） | fail-open 相对滑点锚降级（minOutput/minFunds 至少 1n）；粉尘门 fail-open 照发 | `_executeSellLive` |
| 粉尘残仓（预期所得<线） | 本地清账成功（不发链 tx；success=true dustClose） | `_closeDustPosition` |
| 外盘 watcher 初始化失败 | 不自动降级旧卖腿；ERROR 日志 + 告警（毕业持仓原内盘不自动卖；人工） | §4.8.10 |
| 外盘订阅失败（arm） | 保留接管态（抑制旧卖腿不放宽）、告警一次、周期重试 | `_armExternalMarketWatch` |
| 外盘触发价无 USD 锚 | skip 等下一笔（不盲卖） | `_triggerExternalTrailingExitSell` |
| 外盘报价不可得（quote→BNB） | 跳过该价格，不回调、不盲卖 | `_getQuoteRate` throw → 处理异常计数 |
| V3-only 外盘池 | V3_UNSUPPORTED，不订阅、不自动卖、告警/重试 | `_discoverV2Pair` |
| 手工买 virtual 无价 / live 无价 | virtual 拒绝；live 允许（price=0，无绝对锚降级相对滑点） | `_executeManualSell` |
| 手工买 FA 无价或 pool 无票 | fail-closed 拒（不落孤儿 signal） | `_processManualTradeRequest` |
| 手工交易排队超时/崩溃残留 | pending→expired；executing→failed（CAS） | `_consumeManualTrades` |
| 外部依赖失败（GMGN/account/gmgnEntry，已剔除） | fail-open（不拦买/不误卖）；GmgnRisk legacy 条件语法错 fail-closed | 仅接口契约 §4.11 |
| 观察信号/落库失败 | 观察失败 warn 不回滚不阻断交易；init 失败机制禁用 | §6 |
| PCS `sellToken` 任何异常 | 转 `{success:false,error}`（不冒泡绕过冷却/熔断） | `_test_pancake_v2_sell_quote_units` |
| PCS `ensureAllowance` 失败 | throw `代币授权失败` → `sellToken` 返回失败 | §4.6.5 |
| 买入熔断拉黑 | 仅发单后失败计；preflight/金额0/余额不足/持仓上限/成交数量无效不计；成功清零；内存级 | §4.8.7 |
| 卖出熔断 | 连败≥5 → 30min 冷却+TG；外部处置/毕业人工不计连败；成功清 | §4.8.7 |
| 实例锁 unknown-alive | fail-closed 拒启 | §4.10.1 |

---

## 6. 边界与反例（测试锚 + 事故反证 fixture）

> 以下均来自现有 `_test_*.cjs`（零 DB 零网络）与台账事故现场；Rust 实现须以同输入得到同输出/同错误文案（错误路径与边界严格对拍）。完整测试文件见 §9。

### 6.1 L1 / 回执 / 失败语义

- BURNIE：`expectedOut=98855, quoteOutRaw=139.34e18, minOutRatio=0.5` → throw 消息 `ratio=0.001410`（`_test_live_hardening`、`_test_fourmeme_actual_received`）。
- 边界：ratio 恰 0.5 放行；0.499 拒；`expectedOut` 缺失 / `minOutRatio=1.5` / `decimals=19` / `quoteOutRaw=0n` 四分支 throw。
- `_awaitReceipt`：timeout + 回查 null → throw `确认超时(1s)，txHash=0xabc...` 且 `signer.reset()` 恰 1 次；timeout + 回查成功 → 返回 receipt；reverted → throw `/reverted/`；正常 → 返回 receipt。
- WSS 快回执（뮤오23 案）：waitForTransaction 挂 3s + WSS seen 30ms + receipt 立即 → 返回 <1s；无 txSeenSignal → fastPoll（120ms 默认；测试缩时 10ms）独立取回执；fastPoll 首查 RPC 异常不判失败；fastPoll 超窗让位 waitForTransaction；WSS 路径 receipt.status=0 同样 throw reverted；源码锁：两 collector `_emitTick` 钩子、引擎构造门/注入、Backtest 零引用、两 trader 同构。

### 6.2 余额差/精度/预授权/税/换算

- 妹珠案：Flap 买 token 余额 after 首读 0n → 重读 `603940389921925808276077n`；买估算 `_estimateBuyTokenOut(0.004, 4.7209e-6, 719.655)` → ≈609,777（新/旧比值=bnbUsd）；锚缺失返回 0；`_settleBalanceRead` retryMs=0 立即重读；`reads=[before−gasCost, before−gasCost+realReceived]` 恢复真值。
- v36 卖出实收三笔事故（BUDDY 等）：before=1e9, received=2,563,882,346,484,946, gas=26,866,300,000,000, after=before+received−gas；谓词 `after > before` 重读后实收=真值；旧谓词 `after-before+gas > 0` 同读序列错误记成 gas；两 trader 源码不含 `+ gasCost > 0n`。
- ELON2028 幽灵仓：买 `394712.54130685417`，部分卖 `98678.13532671354` → 账面 `296034.40598014063`；全清 ledgerQty=账面 Decimal 原值 → PM 精确删仓；旧 `new Decimal(Number(rem)).mul(1)` 残仓 `3e-11` 不删仓；粉尘 `3e-11` / onChain `1.7684893e-11` / bnbUsd=600 / price `1.1327349e-5` → expectedNativeOut `≈1.88e-16 < 1e-4` → dustClose（success=true, trade inputAmount='3e-11', outputAmount='0', metadata.dustClose=true, expectedNativeOut string, 1 次告警）；正常 300000 → expected 5e-3 走链上；bnbUsd=0 → null 照发；onChain=0 → externalDisposal（未发 tx、账面不动、零 trade）；部分 0.25 → 余仓 300、inputAmount=100；dustLine=0 关门照发。
- GROK P11 记账钳制：qtySold `…907` vs 账面 Decimal `…906` 相对差 ≤1e-9 → 钳到 heldDec 重试成功并删仓；真超卖 150→100（差 50%）不钳 → 二次失败 null+error；`Insufficient cash` 不进钳制、对账后重试；阈值边界 1e-9 钳 / 1.0000001e-9 不钳。
- 预授权（312fab43）：`_startPreApprove` 非阻塞同步注册；已 Max 零发送；approve MaxUint256、gasLimit>0/gasPrice>0；同 key 并发返回同 promise 只发一笔；失败不抛、Map 清、可重试；`_awaitApproveReceipt` 快轮询第 2 次命中（<<3s）；窗耗尽回落 `_awaitReceipt`；status=0 throw reverted；卖出链路：在途预授权 join 后 allowance 已 Max → 只发 1 笔（去 join 会 2 笔）；无在途重启持仓 → 同步补授权只发 1 笔；预授权失败后同步补授权成功（总 2 笔）。
- approve MaxUint256（GROK）：两 trader `approve(..., ethers.MaxUint256)` 且仍在 `currentAllowance < amountOutWei` 条件内；无 `approve(..., amountOutWei)` 残留；`ethers.MaxUint256 === 2^256-1`。
- FourMeme 实收：买报价 1000 税后到账 970 → `actualAmountOut=970`、`expectedAmount=1000`；卖 funds 0.25（fee 0）→ 实收 `0.24 + 150000*1gwei`，getBalance 恰 2 次（approve 后 before + 卖后 after）；免授权单广播；有锚+预估失败 fail-closed 零广播；源码无 `this.platformContract`/`calculateActualBnbReceived`/`lastPrice fallback`；`bnbBefore` 在 approve 之后。
- decimals/舍入：`_assertDecimals18` 18 通过、缓存二次零查询、≠18 throw、查询异常 throw；FourMeme 大数 `987654321098765432109876543210n` → 截断 `987654321098765432109876000000000n`（float 往返错尾数）；残仓舍入 0 且余额>0 → 卖全额；余额 0 拒绝零广播；Flap decimals=9 → 错误 `decimals=9 ≠ 18`、零 swap/零广播。
- 蓝蛙 minOut 锚：expected=498800 / quote=551500.82 / slip=5 → minOut=473860e18（旧 523925.779e18 会 revert）；平稳盘 expected 略高于 quote → 锚 quote 与旧算法 bit 相同（测试具体：expected=498800? 详见测试 [2]；数值锚：minOut 公式 `anchor*(10000-round(slip*100))/10000`）；暴跌 quote<expected → 锚 quote；expected==quote → 锚 quote（严格 <）；缺省 slip → 9900；L1 仍独立拒 `quote/expected<0.5`；日志三参行 `('exp-9499','FlapPortalTrader', msg 含 '预成交校验通过')`。
- Flap 非 BNB 换算（T425，`_test_flap_quote_conversion` 81 断言）：selector `0x6a855977` 的 4 种嵌套形状命中/其它不命中；买：PCS BNB→quote（询价 0.0416、minOut=0.0416×8000/10000=0.03328、value=0.004、path=[WBNB,LTC]、to=wallet、deadline>now）→ approve quote→Portal MaxUint256 → Portal swap quote→token（inputAmount=实得 quote 余额差 0.0416、minOut=480×8000/10000=384）→ 余额差 token 500；结果 `txHashes.pcsSwap='0xrouterBuy'`, `portalSwap='0xportalBuy'`, gasUsed=320000, quoteToken, method 含 `PCS quote conversion`，成功后台预授权；已 Max 不发 approve；直连成功不查 state/不碰 router（state 查询 1 次为直连入口……测试 C2 称 `stateCalls.length===1` 因为 buyToken 一开始总查 getTokenV8Safe；注意直连路径仍查 tax 状态；无非 BNB 额外调用）；其它 quote 错误 fail-closed 零发单；无路由/状态矛盾/quoteTokenAddress=0 零发单；L1 拒零发单；第 2 段失败错误含 `留存钱包` 与实得 quote。卖：Portal token→quote（minOut=quoteOut×8000/10000，portal quote 域）→ 余额差 quote 0.0415 → approve quote→PCS（MaxUint256，之前已 Max 的 token→Portal 不补）→ PCS 重新报价（0.00388×8000/10000）→ 实收=全钱包 BNB 差+两段 gas 补偿；txHashes{portalSell,pcsSwap}；L1 拒零发单；状态矛盾零发单；第 2 段失败错误含 `留存` 与 quote 数；直连卖不查 state/不碰 router（`stateCalls.length===0`）。

### 6.3 路由 / 双平台 / 钱包 / 恢复 / 发射线

- PCS 路由（11 断言）：权威 `quoteAddress`（大写 SPCXB）→ 二跳 `[WBNB(checksum), SPCXB(lower), TOKEN]`，零试算；`quoteToken` 别名同；枚举选优 WBNB 2 跳 100 vs SPCXB 3 跳 9000 → 选 SPCXB；无 WBNB 池仅 QQQB 池 → 枚举可达；无任何候选 → throw；quote 有池无 WBNB 中转 → throw `均无 WBNB 中转池`；权威 quote 无池 → 回落枚举选 WBNB；零地址 quote → 枚举；路由缓存同 token 二次零 getPair/零试算；quoteAddress 变化作废旧缓存；全部路径试算失败 → throw `getAmountsOut 均失败`。
- PCS 二跳卖出单位（8 断言）：`335368.430480834` token，20% 滑点 → 末端 WBNB `2683198202798601n` → `amountOutMin = 2683198202798601*8000*96/1000000 = 2060696219749325`（<1e16，非旧 ~0.029 FXIon 量级）；调用 `swapExactTokensForETHSupportingFeeOnTransferTokens`，path 3 跳，gasLimit 120000（120% of 100000），单次 sendTransaction；`sellToken` 异常转 `{success:false,error}`。
- 双平台 live（40 断言）：both → `_liveTraderMap` 两 trader（fourmeme/flap），第二个 `shareSignerFrom` 后 wallet/signer === 首 trader；`this._trader`=首个；单平台不调用 shareSignerFrom；`_liveTraderFor` 单平台恒 `_trader`、双平台按 `_platformForToken`（tokenPool record.platform → FA state.platform → null）分派，未知 fail-closed throw；`shareSignerFrom` 源未初始 throw；Flap 覆盖后 portalContract 绑定共享 signer（prepare 重建）；恢复持仓 platform 取 experiment_tokens.platform，单平台缺列回落唯一平台，双平台缺列 null；非 BNB 买允许（无旧拒买防线/属性）；源码三重防线零残留。
- 执行器加载（26 断言）：executorId 加载/解密/地址校验/reserveNative 三级；executorId+privateKey 互斥 throw；blockchain≠bsc throw；加载失败/不存在/密文损坏各自 throw；privateKey 直配 `_walletSource='config'`；RPC 解析优先级（ANKR_HTTP_RPC_URL > ANKR_API_KEY > ANKR_WS_URL 末段 key；非 ankr wss 不误提取；皆无不带 network）；executors 查询 service key + 显式列集。
- 恢复 pointType（5 断言）：源码两处 pointType 表达式（virtual+live）；`_executeBuyLive` 写 `metadata.pointType='market_maker_rhythm_pit'`、无 pointType 不落键；`_loadHoldingsLive` 把 `trade.metadata.pointType` 传给 `_restoreHeldTokenPoolState`（买 5000/unitPrice 0.004/cardTrade after 4 → `_tokenCards=4`）；`_restoreAnchors.pointType` 落位，首可靠 tick 后 `markBoughtByPointType` → FA `boughtByPointType`；源码锁保留 `pointType: a.lastBuy?.metadata?.pointType ?? null` 等。
- 买入失败可观测性（24 断言）：trader 失败必打 warn（`❌ live 买入失败` + 地址 + error 前 300）；`_registerBuyFailure` 在先；expectedTokenOut 仍传；余额不足早退有 reason、零 trader 调用；`_updateSignalStatus` 写 `execution_reason` + `tradeResult.reason`（同源）、`executed=false`、`execution_status=failed`、终态缓存 delete；成功 result `reason:null` 形状不炸。
- `LIVE_TRADE_ROW_LOST`（6 断言）：卖出 save 抛 → `success:true`、`tradeId:null`、PM 删仓、markAsSold/updateTokenStatus('sold')/clearBuyState 全执行、连败/冷却零写入；error 恰 1 条含 `[LIVE_TRADE_ROW_LOST][sell]`+token+txHash+需人工核对、无 `live 卖出失败` warn；直调 `_executeSellLive` 成功字段完好；dust 仍 success + `[dust]`；买连续 3 笔 save 抛 → 3 笔 success、`_buyFailStreak`/`_buyBlockedTokens` 空、0 熔断告警、3 条 `[buy]` error 含 txHash+重启恢复看不到该仓位；源码锁 `_liveSaveTradeRow` 定义一次、三处调用、`_registerBuyFailure(` 仍 2 处。
- 手动队列（874 行，大部分断言在本次基线因 stub 缺 `markBoughtByPointType` 于手工买成功链[6]失败——见 §9.3）：TTL 分归因（pending→expired `排队超时未执行（>10min）`；executing→failed `执行中断（引擎进程崩溃残留）`）；executing 未超时保持不消费；CAS 空不执行；买卖互斥留 pending；手工买 fail-closed 双门（FA 无价/pool 无票），门拒不留孤儿 signal；手工买成功链（signal 落 row + isManualTrade/metadata + 终态 executed + result 写回 + markAsBought/updateTokenStatus/setBuyState + signalRowCache 清 + `_buyingTokens` 释放）；失败写回 error/不写 result/signal failed；手工卖 sell_pct 透传、未毕业 traderOverride=null、毕业创建 PCS 并 shareSignerFrom/传 override、live 无价允许 price=0、virtual 无价拒；`_buyAmountFor` 优先级；源码锁（TTL 清理在消费前、live guard、interval 2s、CAS eq status pending、`_executeSell` 4 参透传、买卖不对称注释、锁重建/拦截点、`manual-trades.routes` 列名 experiment_name）；外部处置失败不计连败/长冷却/告警；普通失败照常 +1/短冷却；virtual 统一入口 `_executeBuy`；cards 买/卖（4 卡卖 1 → sellPct .25、cardTrade {1,4,3}；卖 9>4 → sellPct 1、after 0；0 卡拒；非 cards 全清 cardTrade after=0；非卡实验不带）；锁拦截（卖锁拦自动卖不拦手动卖；买锁入口/漏斗拦、手动买 bypass）；价格两级回退（FA state currentPriceBnb × bnbUsd）。
- 信号 metadata 缓存/队列：`_test_signal_metadata_cache`（56 断言）：`_insertedRow` 保留、缓存命免 SELECT、通知组装与 SELECT * deep-equal、UPDATE 失败删缓存回退、FIFO 1024、Abstract/FourMeme 三处透传；`_test_signal_meta_queue`（13 断言）：同 signal 串行最大并发 1、三次更新合并不丢、终态 wait 链尾、单写异常 warn 不阻断终态、源码口径。
- 实例锁（未在 `_test` 清单单列？检查 test 列表无 instance_lock 专测；由 main/run-engine 行为与源码；对拍需新增 fixture O-9）。
- 外盘 trailing（8 组）：truth table 首笔峰/继续涨/未到线/新高/恰 25% 卖（130→97.5；drawdown 8.333333333333332）/峰值只增不减（100→90→99）；上涨直接跌 25% 卖、>25% 卖、参数校验；端到端：回调首笔不卖、新高不卖、跌 25% 触发 `externalTrailingExit`（cards all, sellPercentage 1, bypassDebounce true；factors.currentPrice=price×bnbUsd；metadata.externalMarket 含 source ankr_wss/peak/drawdown/txHash；清仓后 disarm/unwatch/清 state）；失败保留接管态并由 `_retryExternalMarketWatcher` 重触发；旧卖腿抑制（managed token 对 `_emitSellSignal`/`_evaluateSellPath` 拒 `外盘回撤策略接管中`；解除后恢复）；`_armExternalMarketWatch` 失败保留接管态/告警一次/重试成功；默认配置 enabled:true/25%；Backtest 零接线。
- 外盘 watcher（8 组）：V2 Sync/Swap、V3 Swap 解码/现货；只订阅 active pair `logs` + topics [V2_SYNC,V2_SWAP]、不订阅 factory/router；订阅后重锚 cursor {blockNumber:100,logIndex:-1}；Sync 价格 0.005 quote ×0.5=0.0025 BNB；异地址/迟到日志丢弃计数；同 tx Sync+Swap 去重、新 tx Swap 可发；subscribed 重锚；unwatch 退订停止发价；V3-only → V3_UNSUPPORTED 且不订阅。
- 观察信号（44+41 断言）：evaluateCore 真值表（bought/cap/conditions/interval/trigger/rating/index）；init 重建 cap/lastAt；save 行形状 metadata.observation 六键、reason 含 `叙事评级 2`/`市值`、OBSERVE/hold/confidence null；配置校验非法 throw；源码锁挂载点/无 await/Backtest 零接线/默认不勾/回测剥离/手工买按钮。
- 账号/GMGN 进场/买前（已剔除，契约测试全绿）：`_test_account_recheck_engine` 18、`_test_gmgn_entry_check` 40+、`_test_gmgn_prebuy` 62/63（E9 模板版本锁红）。验证默认关、fail-open、FA 默认键、Backtest 零接线（详见 §9.3 基线红）。

---

## 7. 停用模块耦合与默认投影

- **FA 因子键默认投影（必须迁移，即使服务不迁）**——`pointtype-arm-matrix.json` factorKeys 包含（index 1128-1132, 1169）：
  - `issuerAccountState`：无 AccountHealthMonitor 回填 → `null`（`_accountHealthOverrides` 未注入/无该 token；unknown 投影也是 null）；blocked 注入代码（若 Rust 不迁服务，恒 null）。卖臂条件 `issuerAccountState == 'deleted'`/`'tweets_gone'` 恒 false（fail-open 不误卖）。
  - `gmgnEntryChecked`：无回填 → `0`；`gmgnEntryPresent`：无回填 → `null`（`_ge` 存在且 `state==='entered'`→1、`'none'`→0、`'unknown'`→null）；`gmgnEntrySmartWallets/WhaleWallets/RenownedWallets`：无回填或 unknown → `null`（有确定结果才为数值）。卖臂 `gmgnEntryChecked == 1 AND gmgnEntryPresent == 0` 恒 false。
  - `GmgnPreBuy`：不产生 FA 键；仅 signal metadata.gmgnPreBuy（默认关 → 键常缺席）。若实验旧配置启用但 Rust 不迁 → metadata 无该键（业务 fail-open 无交易影响）。
  - 叙事相关键（`narrativeRating=null` 等）由 narrative/FA spec 定义；ObservationSignal 仅依赖 `narrativeRating`/`marketCap`，不新增 FA 键。
- **legacy preBuy/GMGN 因子键**：`PreBuyCheckService.getConditionFactorKeys()` / `GmgnRiskCheckService.getConditionFactorKeys()` 仅在策略加载（校验 legacy 条件）与旧链评估使用；现役主包无引用。若 Rust 迁 `StrategyEngine.loadStrategies` 的因子集校验并接受 legacy 字段，需提供这两个键集（或按 O-3 拒绝 legacy 字段）；`preBuyCheckFactors`/`gmgnCheck` 等 signal metadata 字段在 signalGate 路径不存在。
- **gang**：`GangBawTrader`、`_liveTraderTypeFor('gang')`、BAW 第三钱包形态、`GangWssTradingEngine._postTraderInit/_graduatedManualIntercept`、gang 毕业文案、gang collector、gang 路由、`_test_gang_baw_trader`/`_test_gang_live_wiring` 均不迁；baseline `config/default.json` 留有 `gangWs` 段（不迁读取）。引擎基础代码中这些分支建议在 Rust 侧以「启动拒 gang」替代（O-2），避免半迁移状态。
- **OPB / 叙事 / news-monitor**：Gate 0 不迁；live 引擎 `_initializeDataSources` 中 `OnlineProfileBuilder` 构造可移除（`onlineProfile.enabled` 默认 false；仅 `maintainClassifierTracks` 传 FA）；若旧实验开 `onlineProfile`，Rust 无写入（OPB 不在交易决策路径）；`TokenProfiles` 读取保留（M3/TPA）。
- **PCS/外盘等默认开模块不在停用清单**：`externalMarket.enabled` 默认 true（fourmemeWs/flapWs），需迁移；`gmgnPreBuy/accountHealthCheck/gmgnEntryCheck` 默认 false；`observationSignals` 缺省无段（关）。
- **对拍要求**：对停用服务，Rust 输出须复刻其默认态：FA 键值/缺失、signal metadata 无对应键、无外部调用、日志无相关启用行（或按 Lead 决定保留启动告警）；若测试临时开启 inactive 因子键/卖臂（如引用 `gmgnEntryChecked` 的 dormant 卖腿），只验证条件在默认投影下恒 false，不要求服务可用（除非 Lead 要求保持 JS 行为）。

---

## 8. Rust 结构 / 切片建议 / 对拍与 fixture

### 8.1 建议模块切片（`richer-engine`）

```
rust/crates/richer-engine/src/
  lib.rs
  traders/
    mod.rs            // Trader trait + TraderKind + registry(工厂) + 常量表
    config.rs         // BaseTrader 配置/默认值/deepMerge/gas 策略配置
    pre_trade_check.rs// assertMinOut（纯，零 I/O）
    nonce.rs          // FastLegacyNonceManager 状态机（NonceSource + Signer traits；可测试）
    receipt.rs        // FastReceiptPoll / WssSeenReceipt / await_receipt race（Clock+trait）
    approve.rs        // pre-approve 表 + _awaitApproveReceipt（in-flight join）
    base.rs           // BaseTrader 状态（provider/network/tradingConfig/gas/decimals cache/balance settle）
    four_meme.rs      // FourMemeDirectTrader（ABI 编码/流程）
    flap.rs           // FlapPortalTrader（直连 + 非 BNB quote 两段式）
    pancake_v2.rs     // PancakeSwapV2Trader（route/factory/router/allowance/sell/buy）
  live/
    wallet.rs         // wallet 双源解析、executor 解密引用、地址一致性、RPC 解析、交易器 map、PCS 懒加载
    circuit_breaker.rs// 买/卖连败、冷却、熔断、externalDisposal/graduatedManual 分流
    execution.rs      // _executeBuyLive/_executeSellLive/_closeDustPosition/_liveRecordTrade
    restore.rs        // _loadHoldingsLive/_restoreHeldTokenPoolState/_syncHoldings/_reconcileLiveCash
    signal_pipeline.rs// _enqueueSignalInsert/_queueSignalMetadataWrite/_updateSignalStatus/latencyTrace 接线
    manual_trade.rs   // _consumeManualTrades/_processManualTradeRequest/_executeManualBuy/Sell/locks
    external_bridge.rs// 外盘接管闸/arm/disarm/retry/trigger
  external/
    trailing_exit.rs  // evaluateExternalTrailingExit（纯）
    chain_configs.rs  // CHAINS/EVENT_SIGS/TOPIC0/ABI/resolveAnkrUrls
    swap_decoder.rs   // 纯解码/现价/swap
    pool_discovery.rs // readV2State/readDecimals/resolveQuoteRatePool/（遗留池发现按裁定）
    ankr_ws_client.rs // 连接/订阅/重连（trait WsSocket 注入）
    watcher.rs        // ExternalMarketWatcher
  core/
    tx_seen.rs        // TxSeenSignal
    latency_trace.rs  // 延迟埋点（Clock 注入；per-instance 或显式 reset）
    instance_lock.rs  // 文件锁（std::fs + /proc|ps）
    observation.rs    // 若迁（O-8）
    optional_shims.rs // 默认关服务 FA 投影常量与 no-op（若裁）
```

- 依赖约束（沿用 `crate-dependency-adjudication.md`）：`richer-engine` 可依赖 lower crates（`richer-core/config/supabase/fa/strategy/analysis/backtest/collector`）；纯算法（pre_trade_check/trailing_exit/route 选择/swap_decoder/chain_configs/instance_lock/observation core）保持无 I/O；链上/网络通过 trait，生产 adapter 放 `richer-engine::live::adapters`（alloy/WS）或 `richer-collector`；新增外部 crate（alloy、tokio、scrypt/AES、bigdecimal/num-bigint）需 Lead 批（O-20）。若 workspace 要求最小依赖：先用 `primitive-types/U256` + 手写 ABI 编码（或复用已有 strategy/core 的 ABI 设施），网络用 `tokio-tungstenite`/`reqwest` 或独立 adapter crate。**建议 alloy 仅作为 adapter 依赖，纯逻辑 crate 不依赖它**。
- 数值：链上量用 `U256`（alloy/primitive_types）或自封装 `BigInt`（`num-bigint`）；JS Number 语义用 f64 + JS 字符串化；decimal.js 语义用 `rust_decimal` 或自建 precision-20/60 Decimal（**rust_decimal 28-29 位精度对大数 `mul(1e18).toFixed(0)` 可能溢出/截断**——L1/Flap 锚计算要求 exact bigint；建议锚用 bigint 精确公式，Decimal 仅用于展示/比率，且按 JS decimal.js 20/60 位逐位对拍）。P0：先写 `Decimal` 语义对照测试（toFixed、div、gte、isFinite、ROUND_HALF_UP 默认）。
- 时钟：`Clock` trait 注入；所有 `Date.now()/new Date()/setTimeout` 改为注入（测试可虚拟时间推进，避免 `_test_sell_settle_predicate` 的真实 sleep）。
- 日志：Logger trait 兼容三参；latency 模块按实例或注入单例（JS 是模块级单例，多实验同进程隔离风险——JS 现单进程单实验；Rust 建议 per-engine 实例，测试显式 reset）。
- 密钥：`CryptoUtils` 兼容 Node scrypt/AES；私有钥在内存中尽量 `zeroize`；只在 wallet 构造时用；`_ensurePcsTrader` 复用共享 signer 抽象（不在日志/调试输出私钥；JS 读取 `wallet.privateKey` 但 Rust 可持有 signer handle 并克隆底层签名器，行为等价）。
- 并发：独立 RPC 并发（`join!`）；非ce 分配使用 `Mutex`/串行 actor 语义与 JS `getNonce` 同步捕获取 delta + `increment` 一致；`sendTransaction` 必须要求显式 gasLimit/gasPrice；`broadcast` 后 stageHook 调用。
- 错误/文案：保留全部错误字符串（含中文/空格/破折号/数字格式），对拍按字符串全等；JS `Error.message` 作为 `execution_reason`/`error` 落库，必须逐字。
- 状态机：实例锁 `wx` 等价用 `OpenOptions::new().write(true).create_new(true)`；进程活性/命令行读 `/proc`/`ps`（macOS 用 `ps`）；tmp 目录 `std::env::temp_dir`。
- Web 边界：ExecutorService/manual routes 逻辑可放 `richer-web`（M6），但契约由 richer-engine/live 类型导出或测试共享；本 spec 锁定字段/错误/校验。

### 8.2 外盘池发现遗留函数处置

`pool-discovery.js` 中 watcher 不使用的函数（`readTokenSymbol`, `readV3State`, `assertPoolMatches`, `anchorPool`, `readPoolSpot`, `sortTokens`（被 resolveQuoteRatePool/枚举用）, `enumerateCandidates`, `evaluateCandidate`, `discoverMainPool`, `discoverNativeRate`）在 JS 模块中存在并被其测试/其它 rich-js 代码（swap-feed）引用。active-surface 将该目录整块列 M4/M5；是否全量迁或仅迁 watcher 消费面需 Lead 裁（O-7）。若全量迁：按 §4.9.3 源码 L120-410 逐函数实现（纯注入 provider，`nowSec = Math.floor(Date.now()/1000)` 注入 Clock）。若裁剪：在模块注释记录未迁函数名与来源，避免对拍误差。

### 8.3 对拍方法

1. **零 DB 单测（首选）**：每模块独立 `#[cfg(test)]` 用 trait mock（脚本化 RPC/Clock/Ws/Log/Db）；复刻现有 JS 测试的断言值与错误文案。JS 侧已跑出的输出（`_test_*`）作为 oracle；对拍脚本用 `scripts/rust-parity/compare.cjs` 比较结构化 JSON（对非浮点/文案逐位一致）。
2. **JS↔Rust 双向 fixture**：
   - 纯函数 fixture：`assertMinOut` 输入/输出/错误（ratio、quoteOutUi、错误文）、`evaluateExternalTrailingExit` 状态序列、`swap-decoder` 日志 hex（Sync/Swap/V3）与解码结果/spot/swap/formatNumeric、`{calculateAmountOut/In}`、路由解析（factory/router 桩映射 → route 对象 + 调用序列）、`_evaluateBuyTax`、`_keepBps`、`_evaluateBuyTax` 边界、`_estimateBuyTokenOut`、`_buyAmountFor`、`_manualTradePriceUsd`、`resolveAnkrUrls`、`topicsForVersion/classifyTopic0`、`ObservationSignalService.evaluateCore`、`computePreBuyAttention`（若迁）、`_isNonceError/_isAlreadyKnownError/_errorRawTx`、`ObservationSignal` 配置校验。
   - 签名/交易 fixture：固定测试私钥 + legacy raw tx 字段（type0/chainId56/nonce/gasPrice/gasLimit/to/value/data）→ RLP/EIP-155 签名字节与 txHash（alloy 与 ethers v6 对比；eth_sendRawTransaction 捕获）；注意 ethers v6 `Transaction.from(raw).hash` 语义。
   - RPC 交互 fixture：录制的一组 HTTP JSON-RPC 请求/响应（`eth_call` 各 selector：decimals/balanceOf/allowance/tryBuy/trySell/getTokenV8Safe/getAmountsOut；`eth_feeData/feeHistory`? ethers v6 getFeeData 对 BSC legacy 调 `eth_gasPrice`+`eth_maxPriorityFeePerGas`/`eth_getBlockByNumber` 行为——需用 ethers 真实 provider 录制确认）；mock 需支持并发到达屏障断言（独立读并行启动）与错误注入（getFeeData 失败、estimateGas 失败、RPC 瞬时异常、receipt 先 null 后非空、waitForTransaction 超时/回滚/成功）。
   - 引擎状态机 fixture：`_initializeLiveTrader` 钱包源矩阵（executor/privateKey/互斥/错误/地址不一致/RPC 优先级/双平台）、`_executeBuyLive`/`_executeSellLive` 桩 trader 返回（成功/失败/preflightReject/externalDisposal/graduated）、`_liveRecordTrade`（真 PM 账本或 PM stub Decimal）、`_loadHoldingsLive`（trades 重放/卡账本/链上余额偏差/0 跳过/pointType 透传）、`_consumeManualTrades`（CAS/TTL/卡/锁/毕业路由）、`_onExternalMarketPrice`/`_retry`/`_arm` 回调序列。
3. **本地 mock RPC/本地链**：可起本地轻量 JSON-RPC（不依赖真实 BSC）回放签名与 ABI calldata 字节；ABI 编码用 alloy `sol!`/手写编码对照 ethers `Interface.encodeFunctionData` 的选定样例（FourMeme buyTokenAMAP/buyToken/sellToken 4/7 参；Flap quoteExactInput/swapExactInput 元组；getTokenV8Safe 返回解码（字段 12/13 位置！）、PCS swapExact* / getAmountsOut）。关键：Flap 返回元组解码 `buyTaxRate` 是第 13 个返回字段（0-based 12）、`sellTaxRate` 第 14（index 13）——`_evaluateBuyTax` 回退 `tokenState[12]/[13]` 逐位一致；ethers 的 Result 可按名或索引取，Rust 须按 ABI 字段顺序。
4. **错误文案/日志断言**：`execution_reason` 等来自 trader 返回 `error`；Rust 须逐字一致（含中文标点/全角括号/数字 JS 格式）；日志行格式（三参模块名）按对拍文本断言。
5. **性能/并发红线**：`_test_exec_parallel_rpc` 屏障等价测试（Rust 用同步 barrier channel 验证 4/3/2 路读在任一完成前全部发起）；`_test_fast_nonce_manager` 并发两单连续 nonce；连续 sleep 仅按配置（120/150/500ms）并在测试缩短。

### 8.4 fixture 需求（按 `fixture-index.json` 规则：小型进 git `rust/fixtures/`，大型 182 路径+sha256）

- **小型（进 git）**：
  - `fixtures/live/pre_trade_check.json`：assertMinOut 正/边界/四错误分支 + BURNIE。
  - `fixtures/live/gas_bid.json`：`_resolveGasPrice/_applyGasBid/_resolveGasLimit` 表（输入 feeData/chainPrice/max/strategy/mult/min/estimate/fallback/cap → 输出）。
  - `fixtures/live/nonce_recovery.json`：错误 shapes（already known/nonce too low/NONCE_EXPIRED/transaction serialized/无 raw）、raw tx hex→hash、provider 轮询序列。
  - `fixtures/live/balance_settle.json`：v36 事故序列、short interval、budget exhausted、retryMs=0。
  - `fixtures/live/flap_tax_quote.json`：getTokenV8Safe 响应样例（含字段序/缺失/非数）、`_evaluateBuyTax` 边界、`_keepBps` 与 minOut anchor 例（蓝蛙 498800/551500.82/5%）。
  - `fixtures/live/flap_conversion.json`：T425 两段式买入/卖出输入/调用序/minOut/结果（含 `0x6a855977` 嵌套错误形状）。
  - `fixtures/live/pcs_route.json`：路由用例（权威 quote/枚举/无 WBNB 中转/缓存/失效）+ PCS 二跳卖出单位（羊高 335368.430480834）。
  - `fixtures/live/fourmeme_abi.json`：ABI calldata 编码预期（buyTokenAMAP/buyToken/sellToken 4/7 参/approve）、tryBuy/trySell 返回、6 位截断、卖 0 防护。
  - `fixtures/live/external_trailing.json`：状态序列真值表（含 100→90→99、130→97.5、非法参数）。
  - `fixtures/live/external_decoder.json`：V2 Sync/Swap/V3 Swap 日志（raw topics/data hex）→解码/spot/swap/formatNumeric/错误；V3-only 发现错误码。
  - `fixtures/live/chain_configs.json`：CHAINS/TOPIC0/SOURCES 常量与 `resolveAnkrUrls` 例/错误。
  - `fixtures/live/dust_close.json`：ELON2028 账面/链上/价格/bnbUsd/阈值序列与 trade 行元数据。
  - `fixtures/live/record_trade_clamp.json`：GROK 907/906、1e-9 边界、真超卖。
  - `fixtures/live/crypto_vectors.json`：固定 ENCRYPTION_KEY 的 encrypt/decrypt（新格式 salt=16、旧格式 salt='salt'、坏格式错误）与 `isEvmPlainPrivateKey` 边例。
  - `fixtures/live/observation.json`（若迁）：evaluateCore 真值表、init 分页行、save 行 shape、配置非法错误。
- **大型/需 182 录制（索引进 git，文件在 182）**：
  - 真实交易日 RPC 响应回放包（eth_call 各 selector、tryBuy/trySell、getAmountsOut、receipt、feeData；含成功、revert（Flap `0x6a855977`、minOutputAmount、insufficient）、超时、nonce 恢复形状）；- 真实外盘 PCS V2 池日志流（Sync/Swap，用于 watcher 回放与重锚/游标对拍）；- 真实 live 实验 trades/experiment_tokens 导出（`_loadHoldingsLive` 恢复对拍、脱敏/仅测试数据）；- 记录的一个端到端 live 模拟回放（mock RPC 驱动 `_executeBuyLive`/`_executeSellLive`，验证 trade 行/信号 metadata/告警序列）。

---

## 9. 验收测试清单

### 9.1 rust 单测命名建议（按模块）

| 单元测试文件/函数（建议） | 覆盖点 | fixture/oracle |
|---|---|---|
| `traders::pre_trade_check::tests` | assertMinOut 全分支/边界/BURNIE/参数契约 | `pre_trade_check.json`；`_test_live_hardening` [1] |
| `traders::nonce::tests` | FastLegacyNonceManager sendTransaction/并发/reset/prefetch/stageHook/契约错误；BaseTrader `_nonceGuard` 全分支（already known/nonce 取证/多端点/重试一次/无 raw fail-closed） | `nonce_recovery.json`；`_test_fast_nonce_manager`、`_test_nonce_manager` |
| `traders::gas::tests` | `_resolveGasPrice` 动态/下限/钳制/pinned/竞价；`_resolveGasLimit` fixed/estimate/cap/失败回退/未钳 | `gas_bid.json`；`_test_gas_dynamic` |
| `traders::base::tests` | `_settleBalanceRead`、`_assertDecimals18`、`_startPreApprove`/`_awaitApproveReceipt`、`_isNonceError`、`_errorRawTx`、shareSignerFrom、setWallet | `balance_settle.json`；`_test_sell_settle_predicate`、`_test_live_decimals_guard`、`_test_preapprove`、`_test_approve_max_grant`、`_test_live_buy_amount_denomination` |
| `traders::receipt::tests` | TxSeenSignal + `_awaitReceipt` race/fastPoll/wssSeen/超时/revert/无 signal 路径/错误传播 | `_test_tx_seen_receipt` |
| `traders::four_meme::tests` | ABI 编码、buy 并行/quotes/L1/fallback、sell 舍入/钳制/卖0/approve/L1/minFunds/4→7 参/实收、getPoolInfo/quotePrice/checkLiquidity/getTokenPrice | `fourmeme_abi.json`；`_test_live_hardening` [2][3]、`_test_fourmeme_actual_received`、`_test_live_decimals_guard`、`_test_exec_parallel_rpc` [4][5] |
| `traders::flap::tests` | tax guard、quote 方向、minOut anchor、直连买/卖、实收、ppm；非 BNB 两段式买/卖全分支；并行读屏障；错误文案 | `flap_tax_quote.json`、`flap_conversion.json`；`_test_flap_tax_guard`、`_test_flap_minout_signal_anchor`、`_test_flap_quote_conversion`、`_test_live_hardening` [3]、`_test_exec_parallel_rpc` [1][2] |
| `traders::pancake_v2::tests` | `_resolveRoute` 全用例/缓存失效；calculateAmountOut/In；sell 二跳单位/minOut 0.96/税币/异常转失败；ensureAllowance/approve/safeEstimateGas/getOptimalGasPrice；buy 路径；preTransactionValidation；verifyTokenTransfer；buy/sell decimals 门 | `pcs_route.json`；`_test_pancake_v2_route`、`_test_pancake_v2_sell_quote_units` |
| `live::wallet::tests` | `_initializeLiveTrader` 钱包双源/互斥/BSC 检查/解密失败/地址不一致/reserve 三级/RPC 解析/双平台 map/shareSigner/PCS 懒加载 | `_test_live_executor_loading`、`_test_live_dual_platform`（及新增 wallet fixture） |
| `live::execution::tests` | `_executeBuyLive` 全分支（preflightReject/余额不足/持仓上限/prefetch/expectedTokenOut/成交估算/pointType metadata/熔断）；`_executeSellLive`（externalDisposal→dust→graduation PCS→失败/冷却/熔断、ledgerQty、stale/钳制、trader 抛异常）；`_closeDustPosition`；`_registerBuyFailure`；`_estimateBuyTokenOut`；`_buyAmountFor`；`_liveRecordTrade` 钳制；`_liveSaveTradeRow`/`_awaitSignalRowReadyForTrade` | `dust_close.json`、`record_trade_clamp.json`；`_test_live_dust_close`、`_test_live_record_trade_clamp`、`_test_live_trade_row_lost`、`_test_live_buy_failure_observability`、`_test_live_buy_amount_denomination`、`_test_live_restore_point_type` |
| `live::restore::tests` | `_loadHoldingsLive` 重放/排序/卡账本/链上余额对账/偏差/0 跳过/现金对账/空仓日志/外盘注册；`_restoreHeldTokenPoolState` platform 回退/锚点；`_syncHoldings` 告警 | `_test_live_restore_point_type`、`_test_live_dual_platform`（恢复 platform）、新增 restore fixture |
| `live::manual_trade::tests` | `_consumeManualTrades` TTL/CAS/互斥/锁镜像；`_processManualTradeRequest` 双门；`_executeManualBuy/_executeManualSell` cards/全清/pcs/虚拟/live 无价；`_saveManualSignal/_finalizeManualSignal`；HTTP 校验（routes） | `_test_manual_trade_queue`（需修 stub markBoughtByPointType 后全绿）、`manual-trades.routes` fixture |
| `live::signal_pipeline::tests` | `_enqueueSignalInsert` 重试/等待表；`_queueSignalMetadataWrite` 串行/异常/终态等待；`_updateSignalStatus` 形状（tradeResult.reason/execution_*）；`_signalRowCache` FIFO/缓存失效；latencyTrace 全函数/summarize | `_test_signal_meta_queue`、`_test_signal_metadata_cache`、`_test_live_buy_failure_observability` |
| `external::trailing_exit::tests` | 真值表/边界/参数校验 | `external_trailing.json`；`_test_external_trailing_exit` |
| `external::decoder::tests` | V2/V3 decode/spot/swap/formatNumeric/错误 | `external_decoder.json`；`_test_external_market_watcher` [pure] |
| `external::chain_configs::tests` | 常量/TOPIC0/topics/classify/resolveAnkrUrls/ABI 与 trader 地址漂移锁 | `chain_configs.json` |
| `external::ws_client::tests` | 连接/重订阅/ack 超时/RPC timeout/error 帧/重连退避/停止/request/removeSubscription | 新增 mock socket 测试（对齐 JS AnkrWsClient 行为；无现成专测） |
| `external::watcher::tests` | 订阅单池 logs/重锚/游标 stale/foreign/同 tx 去重/Sync+Swap 价格/V3-only/重连重锚/unwatch/quote rate 缓存/错误 | `_test_external_market_watcher` |
| `external::bridge::tests` | 引擎 arm/disarm/retry/onPrice/trigger/接管闸/全清 disarm/失败保留 | `_test_external_trailing_exit` |
| `core::instance_lock::tests` | 抢锁/held/unknown-alive/stale(死 pid/损坏/pid 复用)/3 轮失败/释放/文案 | 新增 fixture（进程 stub 注入） |
| `core::crypto::tests` | Node 兼容 encrypt/decrypt 新旧格式/错误/encryptConfig/decryptConfig/isEvmPlainPrivateKey | `crypto_vectors.json` |
| `web-ish::executors::tests` / `lib` | ExecutorService CRUD/关联删除/SAFE_COLUMNS/路由校验/live-wallets 去重/不泄密 | `_test_executors_routes`（M6 路由实现参考） |
| `optional::observation::tests`（若迁） | 构造校验/init/evaluateCore/save 行 | `observation.json`；`_test_observation_signals`、`_test_observation_config` |
| `optional::shims::tests` | FA 默认投影 6 键（`issuerAccountState=null`, `gmgnEntryChecked=0`, 其余 null）；无停用服务调用 | `pointtype-arm-matrix.json` factorKeys + 新增投影 fixture |

### 9.2 JS↔Rust 对拍对应用户/QA 操作

- 全部纯函数类：Rust 单测表驱动生成 JSON（input→output/error），JS 侧用相同输入调用对应 JS 函数生成 JSON，`node scripts/rust-parity/compare.cjs --js ... --rust ...`；错误文案与数值格式逐位一致。
- 链上交互类：trait mock 驱动 Rust；JS 侧以现有 `_test_*` 桩同构驱动（零 DB 零网络）；比对调用序列/参数（ABI calldata hex、value、gasPrice/gasLimit、nonce、minOut、文案、trade/signal metadata 结构）。
- 停用服务默认投影：在 `pointtype-arm-matrix.json` 的 6 键上做默认值 fixture（Rust FA 默认因子表导出 vs JS FA 默认表）；不要求启用服务。

### 9.3 现有测试基线与本次实测（2026-12-24 本地 HEAD `6c6d6700`，零 DB 零网络）

**已跑且绿（本模块相关）**：
| 测试 | 结果（exit 0） |
|---|---|
| `_test_fast_nonce_manager` | 33 断言 |
| `_test_gas_dynamic` | 29 通过 |
| `_test_exec_parallel_rpc` | 18 断言 |
| `_test_flap_tax_guard` | 20 断言 |
| `_test_tx_seen_receipt` | 50 断言 |
| `_test_sell_settle_predicate` | 14 通过 |
| `_test_signal_meta_queue` | 13 断言 |
| `_test_live_hardening` | 31 断言 |
| `_test_pancake_v2_route` | 11 通过 |
| `_test_pancake_v2_sell_quote_units` | 8 通过 |
| `_test_external_trailing_exit` | 8 通过 |
| `_test_preapprove` | 43 断言 |
| `_test_approve_max_grant` | 7 通过 |
| `_test_live_dust_close` | 27 通过 |
| `_test_live_record_trade_clamp` | 17 通过 |
| `_test_live_restore_point_type` | 5 通过 |
| `_test_live_trade_row_lost` | 6 通过 |
| `_test_live_decimals_guard` | 16 断言 |
| `_test_flap_minout_signal_anchor` | 14 断言 |
| `_test_flap_quote_conversion` | 81 断言 |
| `_test_fourmeme_actual_received` | 20 通过 |
| `_test_live_executor_loading` | 26 通过 |
| `_test_live_dual_platform` | 40 通过 |
| `_test_executors_routes` | 41 通过 |
| `_test_live_buy_failure_observability` | 24 断言 |
| `_test_live_nonbnb_buy_allowed` | 10 通过 |
| `_test_nonce_manager` | 46 通过 |
| `_test_signal_metadata_cache` | 56 通过 |
| `_test_external_market_watcher` | 8 通过 |
| `_test_live_prefilter_parity` | 24 通过 |
| `_test_observation_signals` | 44 通过（默认关服务） |
| `_test_observation_config` | 41 通过 |
| `_test_gmgn_entry_check` | 43 通过（excluded-candidate） |
| `_test_account_recheck_engine` | 18 通过（excluded-candidate） |
| `_test_gang_live_wiring` | 25 通过（excluded-candidate；不迁） |

**基线红（已定位原因；需 QA/实现侧知悉，不阻塞本 spec）**：
1. `test/_test_live_buy_amount_denomination.cjs`：15 passed / 1 failed — T4b 断言日志含 `重读一次`（旧固定睡眠文案），当前实现（P0-4 短间隔轮询）输出 `⚠️ 买入 token 余额差 0xa4b89cd6 读零疑似 RPC 滞后，150ms 间隔重读（总预算 1ms）`。测试文案过期；核心 T4a/T5/T6/T7 绿。
2. `test/_test_manual_trade_queue.cjs`：在 [6] 手工买成功链失败（`signal 终态 executed`、`终态 success` + 随后 TypeError `row.result.tradeId`）— 测试 stub `_factorAggregator` 未提供 `markBoughtByPointType`（T240 新增调用点，`FourMemeWssTradingEngine L5407`），`_executeManualBuy` 在 success 分支抛 TypeError 被外层 catch 转失败。属测试桩过期；实现须保留 `markBoughtByPointType` 调用并建议 QA 补 stub。
3. `test/_test_gmgn_prebuy.cjs`：62 passed / 1 failed — E9 断言模板版本 `/static/js/experiment_signals.js?v=505`，实际模板为 `v=531`（且注释写 460），源码锁过期；excluded-candidate 模块。
4. `test/_test_trader_trades.cjs`：22 passed / 21 failed — web-server 路由源码锁（C2~C6 等，web 后端已变更）；归 M6 web/trader 详情页，不属本 spec 交易执行层；建议 PM 归 M6 单独 triage。

**未单独测试 / 需新增 fixture**：`AnkrWsClient`（`_test_external_market_watcher` 仅 mock client）、`instance-lock`、`CryptoUtils`（由 executor/loading 间接覆盖加解密）、`BaseTrader` 若干未用方法（calculateRecommendedAmount/estimateGas/checkTransactionStatus/waitForTransactionConfirmation/formatAmount/parseAmount）、`_syncHoldings`、`ensureAllowance`/`approveToken`/`_safeEstimateGas`/`getOptimalGasPrice`/`_preTransactionValidation` 的分支细节、`_prefetchLiveNonce`/`_nativeBalancePrefetch` 时序、`_consumeManualTrades` 全绿路径（待修 stub）。

---

## 10. OPEN-QUESTION（交 Lead / 用户裁定）

- **O-1（ledger 归属/范围）**：本 spec 覆盖 `engine.traders`（ledger）与 `collector.external-market`（ledger），并扩展覆盖 live 启动/钱包/恢复/手工交易/执行器 API/实例锁/延迟埋点/外盘策略等尚无独立 ledger 条目的面；请 Lead 确认这些面归 `richer-engine`（建议拆分 `engine.live-execution` / `engine.external-market` / `web.executors-manual`）并更新 ledger 任务卡/验收矩阵。
- **O-2（gang 边界）**：gang 不迁，但基类引擎仍有 `_liveTraderTypeFor('gang')`、BAW address-only 钱包分支、gang 毕业文案/拦截、gang collector 路由等。Rust 侧建议在实验加载/引擎启动时对 `platform==='gang'`（含 `resolvePlatforms` 结果含 gang）fail-fast 并明确错误文案；请裁定是否允许纯只读历史不涉及 live。
- **O-3（legacy preBuy/GMGN 策略字段加载边界）**：Gate 0 不迁 legacy 链；Rust `StrategyEngine::loadStrategies` 的因子集校验目前 JS 会接收 `PreBuyCheckService.getConditionFactorKeys()`/`GmgnRiskCheckService.getConditionFactorKeys()`。Rust 对含 legacy 字段（`preBuyCheckCondition`/`repeatBuyCheckCondition`/`gmgnCheckCondition`/`narrativeCallCondition` 等）的实验应(a)拒启 fail-fast，(b)忽略字段并告警，(c)保留最小键集校验？现役主包 0 legacy 腿，但存量实验可能带。请裁定；本 spec 默认建议按 active-surface「不迁」+ 对 legacy 字段显式拒启或告警（需 Lead 最终定）。
- **O-4（BaseTrader env 兜底不可达）**：`process.env.MAX_GAS_PRICE/MAX_GAS_LIMIT` 仅在没有 `config.trading` 时生效，但 `validateAndMergeConfig` 恒生成 `trading`，故 env 实际无效。是否按现状复刻（默认 10 gwei/500000）还是修？默认复刻现状；请确认。
- **O-5（FourMeme `currentVersion`/V1 路径）**：`quotePrice` 只设 `currentPlatformAddress` 不设 `currentVersion`；live 首笔买 V1 代币时 `currentVersion` 仍 null → 用 V2 ABI 对 V1 地址编码（`buyTokenAMAP` 两版 ABI 同形但 V1 可能不同）；只有 `getPoolInfo` 才设置 version。复刻现状还是修正（始终从 helper 返回 version 或按 manager 地址推导）？默认复刻并留 OPEN-QUESTION（实盘 V1 已基本绝迹）。
- **O-6（Flap `_receiptViaWssSeen` 无 try/catch 的 RPC 异常）**：WSS seen 后轮询 `getTransactionReceipt` 抛瞬时 RPC 错会 reject 该 race 路径 → `_awaitReceipt` 判非 timeout 直接 rethrow（不 reset、不回落 fastPoll/waitForTransaction）。而 `_receiptFastPoll` 对异常忽略重试。是否复刻此不对称（保真）还是统一为容错轮询？默认复刻，请 Lead 确认；若修正须登记 divergence。
- **O-7（外盘池发现遗留函数）**：`pool-discovery.js` 中 watcher 不用的 `discoverMainPool/...` 是否随模块全量迁移（active-surface 把 `external-market/*` 列整块）？本 spec 给出全量契约，建议全迁以保持模块/漂移测试（`SOURCES`）与未来 swap-feed 复用；若裁剪请 Lead 签字并登记未迁函数。
- **O-8（ObservationSignalService 归属）**：active-surface「叙事分析」行提及“叙事观察信号”不迁，但 Gate 0 停用服务清单未列 `ObservationSignalService`；`observationSignals` 当前无默认配置段（默认关）、仅 virtual/live、纯观察不参与交易；其触发 arm 含 `narrativeRating==2|3`（叙事依赖）与 `marketCap`。请裁定：(a) 不迁（保留配置校验关+无行为），或 (b) 迁（完整保留契约）。另确认 `stop()` 是否补 `_observationService` 清理（JS 目前未清，实例随进程/引擎丢弃；同进程多实验场景仅 main 单实验）。
- **O-9（实例锁 / CryptoUtils 无现成单测）**：需新增 fixture（锁 PID/cmdline 注入、scrypt/AES 向量）；请 QA/PM 确认测试位置（`richer-engine` 或 `richer-core`/`richer-web`）与是否允许加 `scrypt`/`aes`/`base64`/`hex` crate 依赖。
- **O-10（PCS 交易器安全加固 vs 逐位复刻）**：`PancakeSwapV2Trader` 为 rich-js 移植，存在与四.meme/Flap 不一致处：①无 `_awaitReceipt`（用 `signedTx.wait()` 无超时/无 fastPoll/WSS）；②approve/sell 无 `_settleBalanceRead` 重读；③无 L1 `assertMinOut`（仅滑点/税余量）；④`getOptimalGasPrice` 无 maxGasPrice 钳制/竞价（失败回落 5 gwei）；⑤`_preTransactionValidation` 的 paused 检查被自身 catch 吞、`callStatic` 在 ethers v6 恒跳过；⑥`ensureAllowance` 固定 sleep 1s/3s/20s 循环；⑦`approveToken` 用 raw wallet 作 Contract runner 但发单经 signer。用户裁定/Lead 默认「严格复刻 JS 行为不擅自改」；但 PCS 是毕业票真金白银卖出路径，请明确是否仍逐位复刻，或另立任务加固（需新 divergence/对拍基线）。
- **O-11（`slippageTolerance` 单位/缺省不统一、runbook 文本过期）**：config 默认 `live.slippageTolerance=20`（百分比，四.meme/Flap 直连解释为 20%），而 `runbook §0` 写默认 5%；Flap `_keepBps` 缺省 1%；PCS 默认 `slippage=0.01` 小数、引擎 PCS 传 `_liveSlippagePct/100` 并钳 [0.001,0.5]。Rust 必须保留各交易器实际口径（已分节写明），不要统一成单值；请确认是否更新 runbook/默认配置（另行任务，不改本 spec 语义）。
- **O-12（Executor 私钥嗅探）**：`isEvmPlainPrivateKey` 只检 `0x` 前缀+长度 66，不校验 hex（大写/非 hex 也会被当明文加密）；`CryptoUtils.decrypt` 兼容旧 2 段格式。是否按现状复刻（含宽松嗅探）？建议复刻并另立安全加固（校验 hex、拒绝非 EIP-55 地址等），需用户裁定。
- **O-13（Telegram 默认开关冲突）**：`config/default.json` 当前 `telegram.liveAlerts.enabled=true`（基线 L5-10），但历史 T300 记忆称仓库默认 false/需用户裁定；本 spec 以基线配置为准（true）。请 live-ops 核对 182 主树/重复值，并确认告警默认开启符合预期。
- **O-14（JS Number/Decimal 精度与字符串格式）**：多处 JS `Number` 运算（`_estimateBuyTokenOut`、`price`、`actualPriceUsd`、manual price、ratio 错误消息 `toFixed`）和 decimal.js 20/60 位精度；Rust 需建立 f64/Decimal 兼容层（`richer-core::jsnum` 已有？）并逐位对拍错误文本（如 `Math.round`、`toFixed` JS 半入规则与 Rust format 差异）。请确认复用 `richer-core::jsnum` 及 Decimal 实现选型（rust_decimal 精度 28 是否够 vs 自建）。
- **O-15（RPC 适配器/依赖批准）**：是否批准 `richer-engine` 引入 alloy（或其它 EVM crate）+ tokio/WS（或复用 `richer-collector` 的 WS client）/scrypt/AES/base64/hex；建议纯逻辑层保持零网络/零外部依赖，adapter 层新增依赖。另需确认 `fastReceipt` 并发/batch 语义是否接受「并发发起但非 ethers HTTP batch」的 transport 差异（行为对拍以发起序/调用次数为准）。
- **O-16（外盘 watcher 异常形状/日志级）**：`_onNotification` 中 `_getQuoteRate` 抛错被 `_bindClientEvents` catch 计入 `decodeErrors` 并 warn `外盘日志处理异常`；`_anchorWatch` 失败 log error；`stop()` 清 `_watches/_pairToToken` 但保留 `_quoteRateCache/_decimalsCache`。`QUOTE_DECIMALS` 为模块级全局（跨 watcher 实例）。Rust 是否逐位保留（全局缓存/计数/日志）还是 per-instance？建议 per-instance + 对拍单 watcher 等价；请确认。
- **O-17（Factory/注册名/GangBawTrader 兼容导出）**：`index.js` 不导出 `GangBawTrader` 但 `TraderFactory` 注册它；`TraderFactory.js` 顶层直接 require FourMeme/Pancake 实现并构造单例（且在 `index.js` 再注册）；Rust 工厂注册表是否保留 `'gang'` 占位、`getFactoryInfo` 输出格式、`validateTraderConfig` 等未用方法？建议保留可查询信息但拒绝创建（O-2 统一）。
- **O-18（`BaseTrader.setWallet` 校验与地址 checksum）**：`ethers.Wallet` 接受非 checksum 私钥字符串、地址输出 checksum；Rust 检查长度 66 但 `0x` 后非 hex 应如何报错（JS ethers 构造抛 invalid private key，外层包装 `Failed to set wallet: ...`）；地址一致性比较 lower；`getAddress` 对大小写混合非 checksum 地址抛 checksum 错误（Flap/FourMeme 多处调用）。需对拍 `ethers.getAddress` 行为与错误文案。
- **O-19（测试基线红处理）**：§9.3 4 个红测试（`_test_live_buy_amount_denomination`、`_test_manual_trade_queue`、`_test_gmgn_prebuy`、`_test_trader_trades`）是否由 QA 在本里程碑修复 JS 测试桩/源码锁，或登记为存量基线红并在 Rust 对拍中以 fixture 替代？本 spec 不修改 JS 测试。
- **O-20（`Number.toFixed`/大数边界与 `qtySold.toFixed(18)`）**：`_executeSellLive` 用 `qtySold.toFixed(18)` 再 `parseUnits`；JS Number ≥1e21 走指数形式导致 parseUnits 失败；极大持仓数量理论边界；是否复刻或改 bigint 路径（`holdingDec` 直接转 wei 会改变舍入）？建议保留现状并对超界 fail-closed/记录；请确认。
- **O-21（`_liveRecordTrade` 记账重试顺序与 cash 对账）**：钳制分支后仍无条件 `_reconcileLiveCash()` 再重试；若 `_reconcileLiveCash` 内部 RPC 失败会抛到 `_liveRecordTrade` catch 外层（未捕获）→ 传播到 `_execute*` 外层 catch 被当成交易失败（但链上已成交！）。JS 现状可能导致把已成功交易记失败/重复？请确认是否复刻（严格）或修（加 try/catch）——建议复刻并登记 OPEN-QUESTION 风险（若修复需 divergence）。
- **O-22（`_onExternalMarketPrice`/`_trigger` 的 now/eventTs 注入）**：`nowMs` 用 `evt.eventTsMs || Date.now()`；`_trigger` 内 `buyPrice`/`holdDuration` 用 `Date.now()` 而非事件时刻；`_retry` 用 `Date.now()`。Rust 需 Clock 注入并以事件时刻对拍（尤其历史回放/测试）；请确认是否保留 `Date.now()` 语义或统一注入 Clock 后对拍需固定时钟。
- **O-23（`reserveNative` executor 覆盖被遮蔽）**：`_initializeDataSources` 先 `_applyWsConfig(_mergedWsConfig())`，`_wsConfig.live` 恒含 base 的 `reserveNative`（或实验覆盖）→ `_initializeLiveTrader` 的 `hasOwnProperty('reserveNative')` 恒真，executor 行 `reserve_native` 在生产/`clone --mode live`（live 段恒写 reserveNative）下**不会**覆盖 `_reserveNative`；与注释/单测宣称的三级优先不一致（单测 harness 用 `_applyWsConfig({})` 才测到 executor 生效）。请 Lead/用户裁定：复刻现状（executor reserve 实际无效，至少本期保真）还是修（按声明优先级实现，需登记 divergence）。
- **O-24（FourMeme 发单回退链的双发风险）**：`buyToken` 先 `buyTokenAMAP`，任意异常（非仅 ABI/合约不支持）即回退 `buyToken`；`sellToken` 4 参数版经 `_nonceGuard` 任何最终异常即回退 7 参数版（`_nonceGuard` 对无法取证的 nonce 错 fail-closed throw 后仍会进入 7 参分支；若首发实际已入池但多端点 6s 取证全部 miss/或错误非 nonce 类但交易已被节点接收），理论上可产生 nonce+1 的第二笔同向交易（双买/双卖）。现役实盘仅靠 `_nonceGuard` 恢复/is already known/合约 revert（minOut）等兜底。请 Lead 裁定是否逐位复刻（默认复刻，因用户纪律「不擅自改语义」）或另立加固任务（如仅当错误明确为 `function not found`/ABI 不匹配才回退）。
