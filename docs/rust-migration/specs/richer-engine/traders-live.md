# richer-engine · M5 实盘执行层（Traders / Live Execution）规格

> 状态：r3（rm-js-archaeologist，2026-12-24）——按 QA 复验报告 `gates/qa-m5-traders-live-spec-review.md`（FAIL K1–K8）与 Lead 裁定修订：K1 Observation 例外跨档同步、K2 abstract r5 live 语义同步、K3 依赖图移除 `richer-backtest` 反向依赖、K4 冻结 `richer-engine::{traders,support}` 模块树、K5 fixture 统一 `eng-*`/`m5-engine-case/v1` 与 external 实录音路径、K6/K7 TelegramNotifier/ExperimentEventService 源码逐项修正、K8 O-15 全局一致性；r2 闭合表见 §11，r3 修订闭合表见 §12
> 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；本 spec 目标 JS 路径相对基线 `git diff 093732b3..HEAD` 为空（2026-12-24 本地核对；目标路径工作区干净；r2 期间 HEAD 仅并行会话推进，目标 JS 零差异）
> 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3（本模块不新增 pointType/判据/门臂；仅涉及停用服务因子键的默认投影，见 §7）
> 权威归属：**目标 crate = `richer-engine`**（`ledger.json` 条目 `engine.traders` 与 `engine.core` 的 live 面；M5）；executors/manual-trades/live-wallets 的 HTTP 路由实现归 M6 `richer-web`（ledger `web.backend`），本 spec 锁定其 service/route 契约。**外盘行情的权威 spec = `docs/rust-migration/specs/richer-collector/external-market.md`（r4；M4 `richer-collector`，crate/ledger 以 `collector.external-market` 为准）**——本 spec 只保留引擎侧接线边界并逐条引用，不重复定义 watcher/decoder/pool-discovery/ws-client/chain-configs/trailing-exit 算法、切片、fixture 或测试。与 `abstract-engine-mechanisms.md`（r5）的边界见 §0.4。
> 对拍口径：`docs/rust-migration/README.md`、`specs/README.md`（非浮点逐位一致；浮点 abs/rel ≤ 1e-9；缺失 ≠ null；对象键序无关、数组顺序敏感）；安全偏离以 `divergence.json` 的 DIV-M5-LIVE-001/002/003、DIV-M5-CORPUS 与 DIV-M4-001/002/003 为准。M5 自有 fixture 统一 `rust/fixtures/engine/fixtures/eng-*.json` + `rust/fixtures/engine/{index.json,coverage.json}`、schema `m5-engine-case/v1`（abstract §13.3/§16.2；映射见 §8.4）；external-market fixtures 使用已录制实路径 `rust/fixtures/collector/external-market/**`（commit `8a6a7bf2`，collector schema，非 `m5-engine-case/v1`；见 §8.4 与 external §7.4）。
> 基线统计（见 §9.3）：**绿测试 40（原始 35 + 补列 3 + excluded 补 2；其中 excluded-candidate 5 不计 M5 回归）；基线红 5**（`_test_live_buy_amount_denomination` / `_test_manual_trade_queue` / `_test_gmgn_prebuy` / `_test_trader_trades` + `_test_graduated_pcs_routing` 第 24 断言后 TypeError）= 5 红均为存量 JS 测试债/桩漂移，不把基线红算作本次实现回归。

---

## 0. 范围与文件清单

### 0.1 在范围内（本 spec 权威展开，归 `richer-engine`）

| 域 | JS 文件（行数） | 关键导出 / 入口 | 迁移判定 |
|---|---|---|---|
| 交易器接口/工厂 | `src/trading-engine/traders/ITrader.js` (86) / `TraderFactory.js` (168) / `index.js` (100) | 抽象接口、注册表单例、`createTrader` | **迁** |
| 交易器基类 | `src/trading-engine/traders/core/BaseTrader.js` (859) | `BaseTrader`（gas/nonce 守卫/decimals/余额差/预授权/回执） | **迁** |
| 交易器纯防线 | `src/trading-engine/traders/core/preTradeCheck.js` (75) | `assertMinOut` | **迁** |
| Nonce 分配器 | `src/trading-engine/traders/core/FastLegacyNonceManager.js` (116) | `FastLegacyNonceManager` | **迁** |
| four.meme 直连 | `src/trading-engine/traders/implementations/FourMemeDirectTrader.js` (1207) | `FourMemeDirectTrader`（含 DIV-M5-LIVE-001 单发契约） | **迁** |
| flap Portal | `src/trading-engine/traders/implementations/FlapPortalTrader.js` (982) | `FlapPortalTrader`（直连 + 非 BNB quote 两段式） | **迁** |
| PancakeSwap V2 | `src/trading-engine/traders/implementations/PancakeSwapV2Trader.js` (1538) | `PancakeSwapV2Trader`（引擎只用于毕业票外盘卖出） | **迁** |
| 引擎 live 段 | `src/trading-engine/core/AbstractTradingEngine.js`（live 面）+ `src/trading-engine/implementations/FourMemeWssTradingEngine.js`（L1418-1914 live 初始化/对账、L4286-5202 买卖/粉尘、L5214-5600 手工队列、L5622-5965 毕业/外盘接线/PCS、L6000-6160 processSignal、L6242-6279 毕业事件告警、L6419-6703 持仓恢复）+ `FlapWssTradingEngine.js` (65) | live 钱包/交易器/防线/恢复/手工交易/外盘引擎边界 | **迁**（本 spec 权威拥有 live 面；通用非 live 机制引用 `abstract-engine-mechanisms.md`，边界见 §0.4） |
| 回执信号/延迟埋点/实例锁（live 消费） | `src/trading-engine/core/TxSeenSignal.js` (76)、`latency-trace.js` (242)、`experiment-instance-lock.js` (152) | `TxSeenSignal` / `latencyTrace` / `acquireExperimentLock/releaseExperimentLock/lockDeniedMessage` | 通用机制/接口契约归 `abstract-engine-mechanisms.md` §9.6（唯一权威）；本 spec 只锁 live 注入点、trader 回执消费与入口调用契约（§4.7/§4.10.1） |
| 入口/钱包/密钥 | `main.js` live 分支与锁/停止、`src/run-engine.js`（拒 live）、`src/utils/CryptoUtils.js` (155)、`src/web/services/ExecutorService.js`、`src/web/routes/executors.routes.js`、`src/web/routes/manual-trades.routes.js`、`src/web-server.js` `/api/live-wallets` | 单实例、钱包解密、执行器 CRUD、手工交易 API | **迁**：服务/API 契约、校验与错误文案由本 spec 锁定（§4.10.3/§4.8.9）；HTTP 路由实现归 M6 `richer-web`（ledger `web.backend`），M6 按本 spec 契约实现 |
| 告警/事件 | `src/services/TelegramNotifier.js` (568)、`src/web/services/ExperimentEventService.js` (183) | `TelegramNotifier`（live 告警/通知）、`ExperimentEventService.createEvent` | **迁**（`TelegramNotifier` live 告警契约由本 spec 权威锁定 §4.10.4；`ExperimentEventService` 事件写库接口见 §4.10.4，事件表/路由归 M6） |
| Observation 观察信号 | `src/trading-engine/core/ObservationSignalService.js` (178) | 默认关；完整契约迁移 | **迁（范围内）**：默认关零行为；显式 `enabled:true` 走完整契约（§4.10.6.1）；不 fail-fast |
| legacy pre-check（判定/边界） | `src/trading-engine/pre-check/{PreBuyCheckService,EarlyParticipantCheckService,GmgnRiskCheckService,TokenHolder(holders/),...}.js`、`aggregator-routers.js` | 现役主包 0 legacy 腿；Gate 0 不迁 | **不迁**；只给接口参考与启动 fail-fast 边界（§4.11） |
| 配置 | `config/default.json`（telegram、fourmemeWs.live、flapWs.live、externalMarket、gmgnPreBuy、accountHealthCheck、gmgnEntryCheck、gmgnWalletStats、onlineProfile、gmgnEntry 等） | 实盘参数单一真相 | **迁**（`richer-config`） |

### 0.2 明确不迁（边界；统一按 `abstract-engine-mechanisms.md` §3.6 Gate 0 fail-fast，不留三选一）

| 模块/字段 | 依据 | Rust 处置（Gate 0 E1–E11；错误码/聚合头/文案/顺序**唯一权威 = `abstract-engine-mechanisms.md` §3.6.1/§3.6.3/§3.6.4**，本表不复制 helper；错误码 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`；**不构造 stub、不静默跳过/三选一**） |
|---|---|---|
| `GangBawTrader.js` (525)、`GangWssTradingEngine.js` (94)、gang 平台 collector/分支/BAW 钱包形态 | active-surface「gang 平台已停止」；Gate 0 E1 | **不迁**；`experiment.config.platform==='gang'` / 解析平台含 gang / token meta platform=gang → **启动 fail-fast 拒启**（E1 文案见 abstract §3.6.3）；TraderFactory 不注册/不创建 `'gang'`、`getFactoryInfo` 不输出 gang 占位（§3.2）；未知/缺省平台按 JS 回落 `['fourmeme']` 不拒（B11） |
| `GmgnPreBuyService` / `GmgnEntryCheckService` / `AccountHealthMonitor` / `GmgnWalletStatsService` / `OnlineProfileBuilder` | Gate 0 E7/E8 | **不迁**；仅实验自有键显式 `enabled:true` → **fail-fast 拒启**（不读 base 合并；`onlineProfile` 同时查实验根键与 ws 段覆盖；`gmgnWalletStats` 已纳入 E8 服务集；E8 服务集 **排除 `observationSignals`**——Observation 为 Lead B3 例外，按本 spec §4.10.6.1 范围内迁移、显式启用不 fail-fast）；base 默认 `false` 不触发。FA 键按 §7 默认投影 |
| legacy preBuy/GMGN/叙事直调链（`PreBuyCheckService`、`EarlyParticipantCheckService`、`SameNameTokenService`、`StrongTraderPositionService`、`WalletClusterService`、`WalletLabelService`、`sniper-detector`、`GmgnRiskCheckService`、`NarrativeDirectCaller`、`SameNarrativeLeaderService`、`router-gate-state`、`_evaluatePermanentBlock` 等） | Gate 0 E3/E4/E5/E6 | **不迁**；**买+卖腿** 7 个旧字段任一非空（E3：`preBuyCheckCondition`/`repeatBuyCheckCondition`/`gmgnCheckCondition`/`cheatCheckCondition`；E4：`narrativeCallCondition`/`narrativeTriggerCondition`/`narrativePrefetchCondition`——**含 prefetch，不再忽略**）、实验 `config.preBuyCheck` own key（非 null；**base 根级 `preBuyCheck` 恒在但不触发 E5**）、`config.strategiesConfig.permanentBlockCondition` 非空 → **fail-fast**；Jev v1 / unified 非 v2 按 E2/E2b 拒启（§4.11 只留接口参考） |
| `aggregator-routers.js` | Gate 0 例外必须迁；`AGGREGATOR_ROUTER_ADDRS`（9 址）/`GMGN_ROUTER_ADDR` | 已落 `richer-core`（`fa-shared-constants` spec），本 spec 只引用 |
| 叙事分析 / Jev v1 / OPB 在线服务 / TokenCorpusEnricher / news-monitor / 历史 tmp 脚本 | active-surface Gate 0 | 不迁；`corpusEnrich` base 默认 true **不触发拒启**（E10，DIV-M5-CORPUS 已登记 accepted-lead）；`ExperimentEventService` 事件写库接口保留 §4.10.4 契约（写 `experiment_events` 行为不依赖已删服务）；`backtest.knownFactorShortCircuit` 属 M2（E11），M5 忽略不拒启 |

> Gate 0 固定判定顺序（引用 abstract §3.6）：`config(E1→E5→E6→E7→E8)` → 读策略包 → M3 `assert_gate0_jev_modules_allowed`（E2）→ E2b unified-v2 完整性（U1/U2/U3）→ `resolveModules` → pointType/卖腿/腿绑定标准校验 → `E3/E4`（buyLegs→sellLegs）→ 组装/加载；全部先于任何门服务实例化/FA 构造/DB 写/collector 启动；失败 `StrategyError/EngineError{code:'BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY', violations}`，`main.js` catch → release lock → `updateStatus('failed')`（`ExperimentFactory.updateStatus`：`{status:'failed', stopped_at}`，无 updated_at；与回放内部 `_updateExperimentStatus('failed')` 不写 stopped_at 区分）→ exit 1（零 signals/trades/portfolio 写）。

### 0.3 与其他 spec 的边界

- `StrategyEngine`/`ConditionEvaluator`/`TickDebouncer`/`SellConfirmDebouncer`/`FpRetryTracker`/`BuySignalThrottle`/`platforms`：M1 `richer-core` / `richer-strategy` spec 已覆盖，本 spec 不重述；live 引擎调用它们做触发/去抖/节流。
- TPA/卖出门层/cheat/BP/FP：M3 `richer-analysis` spec；本 spec 仅锁定 live 执行层如何把门层结果写入 signal metadata / 门链五段 / 排队写。
- `PortfolioManager`：`src/portfolio/**` 保留迁移（Gate 0 裁定）；本 spec 只列 live 账本接口面（§4.8.2）。
- 采集器主体（fourmeme/flap collector、sender-resolver、wss-event-writer）：M4；本 spec 仅覆盖 live 引擎使用 `_onTickEmitted` → `TxSeenSignal.notify` 的契约与构造函数注入。
- **外盘行情**（watcher / chain-configs / swap-decoder / pool-discovery / ankr-ws-client / external-trailing-exit / 引擎外盘接线 §2.7 / 外盘 fixture 与测试 / M4 DecimalSpec）：**唯一权威 = `specs/richer-collector/external-market.md`**；crate 归属 = `richer-collector`（M4，ledger `collector.external-market`）。本 spec §4.8.10 只复述引擎挂点并引用该 spec 的 §2.7（含 DIV-M4-001/002/003），不重复算法。

### 0.4 唯一权威矩阵（B1/B2 去重定案）

| 面 | 唯一权威 | 其它 spec 的写法 |
|---|---|---|
| Trader 接口/工厂/BaseTrader/FourMemeDirectTrader/FlapPortalTrader/PancakeSwapV2Trader/FastLegacyNonceManager/preTradeCheck/回执 race/买卖执行/交易器错误文案 | **本 spec §3–§4.7** | `abstract-engine-mechanisms.md` §7.4 仅调用契约（引用本 spec）；§7.3 只留引擎侧调用顺序摘要 |
| 引擎 live 面：`_initializeLiveTrader`、钱包双源/解密、shared signer、`_executeBuyLive`/`_executeSellLive`、L1–L9、买卖熔断/冷却、粉尘清账、`_liveSaveTradeRow`/`_liveRecordTrade`（含 DIV-M5-LIVE-003）、live 恢复、手工交易队列、executor/live-wallets/CryptoUtils/Telegram/ExperimentEvent 契约 | **本 spec §4.8、§4.10** | `abstract-engine-mechanisms.md` §7.3/§8.2/§8.4/§12 仅保留通用接口/交叉引用；不得另写一套规则 |
| 引擎通用机制：生命周期 `initialize/start/stop` 通用骨架、Gate 0 E1–E11、信号写层队列通用契约、`experiment-instance-lock`/`TxSeenSignal`/`latency-trace` 类定义、注入面总表、共享模块切片 §15 | **`abstract-engine-mechanisms.md`**（§2.4/§3.6/§5.6/§9.6/§11/§15） | 本 spec 只保留 live 入口调用与 live 特有接线（§1.1/§4.7/§4.10.1/§8.1） |
| 外盘 watcher/decoder/pool-discovery/ws-client/chain-configs/trailing-exit/引擎外盘挂点/外盘 fixtures/测试/DecimalSpec 20/60 | **`specs/richer-collector/external-market.md`**（M4 `richer-collector`；ledger `collector.external-market`） | 本 spec 只引用，不重复 |
| Backtest 引擎与 Gate 0 回测矩阵 | `specs/richer-engine/backtest-engine.md`（M2） | 本 spec 对齐 E3–E8 同口径；不重复回测 |
| Web 路由实现（executors/manual-trades/live-wallets/experiment_events 页面） | M6 web spec | 本 spec 锁 service 契约、字段/校验/错误文案；M6 实现参考 |

> **跨 spec 同步状态（r3，Lead 裁定已落地）**：① `abstract-engine-mechanisms.md`（r5）已按 Lead B3 同步 ObservationSignalService 例外：§0.1/§0.3 在范围内默认关、§2.3 步骤 14 迁、§3.1/§3.6 顶部与 E8 服务集剔除 `observationSignals`、零调用矩阵例外、§6.9/§12/OQ-M5-1 修订（契约见本 spec §4.10.6.1）；② abstract r5 §7.3/§8.2/§8.4/§6.8 的 live 细则已引用/同步本 spec（DIV-M5-LIVE-001/002/003、DIV-M4-001/002、Decimal 原式、`_liveGraduatedInfo`、OQ-M5-11/12 CLOSED）；③ abstract r5 §15.1 已冻结授权 `richer-engine::{traders,support}` 完整树与 owner，依赖边统一 `richer-backtest → richer-engine → {richer-core, richer-config, richer-supabase, richer-strategy, richer-fa, richer-analysis, richer-collector}`（`richer-engine` 不依赖 `richer-backtest`）；④ fixture 规范统一见 §8.4（engine `eng-*` + external 实录音）；⑤ O-15 CLOSED 措辞三档一致。

---

## 1. 总体架构与运行边界

### 1.1 实盘启动/停止路径（live 入口与特有顺序；通用生命周期权威=`abstract-engine-mechanisms.md` §2.4）

1. **入口**：live 只能 `node main.js start-experiment -e <id>`（`main.js L350-359`）；`src/run-engine.js L46-50` 对 live 抛
   `live 实验不能用 run-engine.js 启动（会被静默当作虚拟盘）。请用: node main.js start-experiment -e <id>`。
2. **单实例锁**：`acquireExperimentLock(experimentId)` 在任何 DB 状态改动之前（`main.js L109-113`）；被拒 → `process.exit(1)` 且不改实验状态（`err.code='EXPERIMENT_LOCK_HELD'`）。锁类定义/文案/自愈权威见 `abstract-engine-mechanisms.md` §9.6 与 §2.4；live 入口调用/stop 释放顺序见 §4.10.1。
3. **加载/状态**：`ExperimentFactory.load(experimentId)`；非 `initializing` 除非 `--force` 否则报 `实验${reason}，不能启动。只有 initializing 状态的实验才能启动。使用 --force 强制重启。`。
4. **创建引擎**（`main.js L44-90`）：live + `platform==='gang'` → **Gate 0 E1 拒启**（不构造 GangWssTradingEngine；§0.2/§3.2）；`flap` → `FlapWssTradingEngine({tradingMode:'live'})`；`fourmeme`（缺省）与 `both` → `FourMemeWssTradingEngine({tradingMode:'live'})`。
5. **initialize / Gate 0**（通用骨架见 abstract §2.1/§2.4）：`initialize` 加载 experiment → 按 abstract §3.6 固定顺序（config 检查 E1→E5→E6→E7→E8 → 读策略包 → M3 helper E2 → E2b → 标准校验 → E3/E4；**先于任何模块解析/门服务实例化/FA 构造/DB 写/collector 启动**）→ `_updateComponentLoggers()` → `_initializeComponents()` → `_initializeDataSources()` → 状态 `STOPPED`/`_isStopped=true`。Gate 0 违规：`code='BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY'`，`StrategyError/EngineError` 带结构化 `violations`，错误聚合/顺序逐条按 abstract §3.6.4；`main.js` catch → release lock → `updateStatus(id,'failed')`（`ExperimentFactory` payload `{status:'failed', stopped_at}`，无 updated_at）→ **exit 1**（不打印运行中、零 signals/trades/portfolio 写；仅回放内部 `_updateExperimentStatus('failed')` 不写 stopped_at）。
6. **live 初始化在 `_initializeDataSources` 中的位置**（`FourMemeWssTradingEngine` L304-1210；**通用完整顺序唯一权威=abstract §2.3，本节只列 live 特有挂点/顺序**）：
   - `_applyWsConfig(_mergedWsConfig())` → debouncers；
   - PreBuyCheckService / NarrativeDirectCaller 等 legacy：**不构造**（Gate 0 E3–E6 拒启；抽象通用顺序见 abstract §2.3）；
   - 可选服务：默认关服务不构造（GmgnPreBuy/AccountHealth/GmgnEntry/GmgnWalletStats/OPB 显式启用已 Gate 0 拒启）；**ObservationSignalService 默认关；仅实验 `observationSignals.enabled===true` 才构造 + `init()`，构造/init 异常 catch 置 `_observationService=null` + error 日志 `观察信号机制启用失败，本次不启用: ${e.message}`，交易照跑（不 fail-fast，§4.10.6.1）**；
   - TPA 内存缓冲初始化/预载（M3 已展开）；
   - `_createCollectors()` → `_initExternalMarketWatcher()`（L845-846；引擎接线权威 external §2.7.1；Rust 初始化失败按 DIV-M4-001 fail-closed 保留接管态/抑制/周期重试）；
   - 策略引擎 / FA preFilter（`faPreFilter !== false` 默认开；AST 提取 age 区间并集 `setPreFilter`，L918-970；§4.10.5）；
   - 交易金额/卡牌/止损/卖腿扫描配置；
   - **`if (this._isLive) await this._initializeLiveTrader();`**（L1167）；
   - **`await (this._isLive ? this._loadHoldingsLive() : this._loadHoldings());`**（L1174）；
   - 门链配置汇总行 `⛓ 门链配置 | ...`（L1181-1201）；`🚀 事件循环已启动（...）`（L1202-1205）。
   - `_runMainLoop`（L1668-1796）：启动 collectors → 外盘重试 interval（`retryIntervalMs`；DIV-M4-001 降级态同样驱动重试）→ 30s 组合快照 → 30min 统计 → 60s wss-down guard → live 60s latency stats → prune → 60s market regime → live 5min `_syncHoldings` → 2s `_consumeManualTrades` → 持仓兜底扫描。
7. **start / stop**：start 置 RUNNING → `updateStatus('running')` → `_runMainLoop()`（abstract §2.4）。stop：`main.js` SIGINT/SIGTERM（L256-320）→ `engine.stop()` → `releaseExperimentLock(experimentId)` → `updateStatus('stopped')`。`FourMemeWssTradingEngine.stop` 清 intervals/debouncers、停采集**严格按 eventWriter → senderResolver → collectors**、停外盘 watcher（external §2.7.9）、清 FA/TPA/narrative/cheat/account/gmgn 状态、释放服务实例；stop 异常/锁释放失败由 stale 检测自愈（abstract §9.6）。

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
| `_externalMarketWatcher` / `_externalMarketEnabled` / `_externalDrawdownSellPct`(25) | null/false/25 | 外盘行情与回撤退出（权威 external §2.7；状态字段同 external §2.7.2） |
| `_externalManagedTokens` | Set | 已交外盘接管的 token（抑制原内盘自动卖腿；DIV-M4-001 降级态亦须入集） |
| `_externalMarketDegraded` / `_externalRetryAttempts` / `_externalRetryFailures` / `_externalLastError` | false/0/0/null | Rust DIV-M4-001 安全契约新增：watcher 初始化失败 fail-closed 接管管理器状态（external §2.7.1.1） |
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
- **十进制语义（硬约束，P0 门）**：
  - JS `Number` 运算处（价格比 `Number(cost)/Number(amount)`、`parseFloat`、`_manualTradePriceUsd` 的 `priceBnb * bnbUsd`、滑点百分比运算）**必须按 IEEE-754 f64 复刻**（对拍容差 1e-9 不适用于文本化后整数/字符串，需按 JS `Number.prototype.toString` 规则输出）。**不得把十进制表达式写成 f64 再凑文本**：凡 JS 原式是 `Decimal` 的必须用 20/60 位精确十进制实现。
  - `decimal.js` 默认精度 20（`preTradeCheck`、`FlapPortalTrader`、`FourMemeWssTradingEngine`、`external-trailing-exit`）；`external-market/swap-decoder.js` 用独立 `Decimal.clone({precision:60})`。**唯一实现 = `richer-core::decimal` 的 precision-parameterized 20/60 实例**，硬约束全文（构造不截断、每步舍入/顺序、ROUND_HALF_UP、科学计数 -7/21、中间量 ≥2×precision、`toNumber` 复用 `jsnum`、禁 f64 / `rust_decimal` 截断 56–60 位）见 **external spec §8.4（Lead 裁定，EOQ-1 必做门，不得降级）**；本 spec 的 Decimal 公式全部按该实现。**现状差距（B8/P0 门）**：`richer-core::decimal` 当前为 `rust_decimal` 包装（28–29 位有效数字），不足以承载 EOQ-1 的 60 位字符串；**O-15 已 CLOSED（Lead 2026-12-24 裁定）固定方案 A 自研**（任意精度、中间量 ≥2×precision、toNumber 复用 jsnum；禁 bigdecimal/num-bigint/ruint/alloy-primitives；无待评审项；新依赖仅按 O-15 在切片报告列版本/许可证/传递依赖交 QA 审阅），实现按 external §8.4 方案 A 与本节 P0 gate 验收，`DecimalSpec{20|60}` + `richer-core::jsnum` f64 字符串化/正确舍入作为 M5 P0 gate 验收（fixture `eng-live-decimal-parity-*.json`，见 §8.4；旧平面名 `decimal_parity.json` 已映射）；未通过不得开工依赖 Decimal 的执行代码。
  - 金额字符串：`ethers.formatEther/formatUnits(...,18)` 输出 JS 十进制短表示（尾部零裁剪）；`toFixed(n)` 固定小数位（ROUND_HALF_UP）。
  - **本 spec 精确公式原式**（不得改写为 f64）：`qtySold = new Decimal(holding.amount).mul(sellPct).toNumber()`；`legProceedsUsd = new Decimal(result.bnbReceived).mul(_getBnbUsd()||0).toNumber()`；`expectedNativeOut = new Decimal(qtySold).mul(signalPriceUsdSell).div(bnbUsdSell).toNumber()`；`actualPriceUsd = new Decimal(bnbReceived).mul(bnbUsd).div(qtySold).toNumber()`；`expectedTokenOut = new Decimal(amountInBNB).mul(bnbUsd).div(signalPriceUsd).toNumber()`；`actualPriceBnb = new Decimal(amountInBNB).div(actualTokenAmount).toNumber()`。
- **缺失 ≠ null**：`options.expectedTokenOut` 缺失（undefined）与显式 null 在 `assertMinOut` 同样 throw；`options.expectedNativeOut` 缺失或 null 均视为「无锚」；`options.quoteAddress/quoteToken` 缺失、空串、零地址视为未传（PCS）。对象 metadata 中「无该键」与 `null` 区分：
  - `pointType` 无则不写键；`gmgnEntryObs` 默认无回填 → **不写键**（FA 五键默认投影见 §7：`gmgnEntryChecked=0`，其余 `gmgnEntryPresent/SmartWallets/WhaleWallets/RenownedWallets` 全 null）；`gmgnPreBuy` 默认关 → metadata 无该键。
  - 旧稿示例“gmgnEntry 键恒写默认值”已删除（错误）；实际“默认不回填=无该键、FA 默认投影固定五键”。
- **时钟/ID/定时器**：所有超时/冷却/回执轮询/签名时间戳用注入 `Clock { now_ms(), now_iso() }` 与 `TimerScheduler`（定义/注入面权威 abstract §11）；trader 纯函数禁止内部取钟（`preTradeCheck` 无钟；尾随策略 `opts.nowMs` 见 external spec §2.6）。测试可缩时（`txWaitTimeoutMs`、`fastReceiptPollMs`、`balanceSettleRetryMs`、`balanceSettlePollMs` 等为实例可写字段）。ID 走 `IdGenerator`/`Rng`（abstract §11）：`uuid_v4()`（TradeSignal/Trade）、`portfolio_id(n,now_ms)`、`trade_id(now_ms)`、`engine_id(class,now_ms)`；Rust 单测零真实时间/随机，`waitForTransaction`/回执轮询由注入 Clock/TimerScheduler 确定性推进（§8.3）。
- **日志**：Logger 标准三参形状 `logger.{info,warn,error,debug}(experimentId, module, message)`；trader `setLogger(logger, experimentId)` 后行进入实验日志：`FourMemeDirectTrader` module=`FourMemeDirectTrader`、Flap=`FlapPortalTrader`、PCS=`PancakeSwapV2Trader`、引擎各调用 module 按原文件字符串（如 `LiveAlert`、`GraduatedPcs`、`ManualTrade`、`ExternalMarket`、`SignalRowLost`、`_liveTradeRow`、`FourMemeWssTradingEngine`）；`BaseTrader.log` 通用行在子类实现中绑定各自 module（`BaseTrader` 自身无 `log` 方法，见 §4.2.1 quirk）。裸 console 回退仅测试/无 logger。

### 2.2 外部依赖注入（Rust trait 面；完整注入面清单与约束权威=abstract §11，本表为 live 锁定面）

必须 trait 隔离（零网络单测 + mock RPC 对拍）；禁止在纯逻辑中直接发网络/取钟/DB：

| trait | 方法（最小契约） | 本 spec 消费方/要点 |
|---|---|---|
| `ChainRpc` | `get_chain_id()`、`get_balance(addr)`、`get_code(addr)`、`call(to,data,block_tag?) -> bytes`、`get_fee_data() -> FeeData{gasPrice,maxFeePerGas,maxPriorityFeePerGas}`、`estimate_gas(tx_req) -> U256`、`get_transaction_count(addr, block_tag)`、`broadcast_raw(bytes) -> hash`、`get_transaction(hash)`、`get_transaction_receipt(hash)`、`wait_for_transaction(hash, confirmations, timeout_ms)`、`get_block_number()` | BaseTrader/三 trader/引擎余额与 receipt；`call` 覆盖 ERC20 decimals/balanceOf/allowance/approve、helper tryBuy/trySell、Portal getTokenV8Safe/quoteExactInput、PCS getPair/getReserves/getAmountsOut 等全部 staticCall。**错误契约**：RPC/transport 错误保留底层分类（timeout/network/revert/code 原样；`error.info.payload.params[0]` / `error.transaction` string / `error.transaction.serialized` 等形状须可注入以测 `_errorRawTx`）；`wait_for_transaction` 超时返回 `WaitErr::Timeout`（`code='TIMEOUT'`）且 `_awaitReceipt` 判断 `lower(case message).contains("timeout") || code==='TIMEOUT'`；非 timeout 异常必须原样传播（不得吞成 timeout）。**并发契约**：`Promise.all` 等价独立读必须同时发起（`join!`/并发任务，测试用 barrier 断言全部发起于任一完成前）；调用序/参数/次数与 JS 逐位一致，transport 是否 batch 不影响发起语义。**超时**：单次 RPC 超时/重试按各模块既有策略（不自行加全局重试）；回执路径超时由调用方 race 处理。**mock 要求**：可脚本化“第 N 次调用返回 X/抛错/延迟/挂起”，支持并发到达屏障与乱序完成；`get_fee_data()` 形状按 ethers v6 对 BSC legacy 行为录制确认（`eth_gasPrice` 等，见 §8.3）。 |
| `AddressCodec` | `get_address(s) -> Result<Address, ChecksumErr>`、`parse_private_key(s) -> Result<SignerHandle, WalletErr>`、`parse_units/format_units`（18 位；`formatEther/formatUnits` JS 十进制短表示） | `ethers.getAddress` checksum 语义（混合大小写非法 checksum 抛错；lower/upper/合法 checksum；错误文案按 ethers v6 录制，O-18）；私钥非法（长度≠66/非 hex）错误按 ethers v6 包装 `Failed to set wallet: ...`；所有地址校验点（FourMeme sell/PCS/Flap/executors/manual API）等价。 |
| `Signer` / `NonceSource` | `Signer { address(); sign_legacy_tx(LegacyTx) -> raw_bytes }`（**EIP-155 chainId=56，type=0**；rawTx 字段固定 `{type:0, chainId:56, nonce, gasPrice, gasLimit, to, value, data}`，缺 `to`/显式 gasLimit/gasPrice 缺失在 nonce 分配前 throw）；`NonceSource { pending_nonce(addr) -> u64 }` | FastLegacyNonceManager、BaseTrader 共享 signer；`Signer` 可克隆共享同一 underlying account/nonce manager（nonce 红线）；`getNonce('pending')` 同步捕获 delta→`increment`→await（并发 7,8,9/5,6，见 §4.3）；privkey 不落日志；签名/哈希以 ethers v6 为 oracle fixture。 |
| `PriceOracle` | `bnb_usd()`（优先 collector `getBnbUsd()`，回退 `_lastKnownBnbUsd`）；`refresh_bnb_usd_once()`（PCS Router WBNB→USDT `getAmountsOut(1e18)`；失败沿用缓存） | §4.8.2；`_fetchBnbUsdOnce` 硬编码 router `0x10ED43C718714eb63d5aA57B78B54704E256024E` / WBNB / USDT；注入后可确定性重放。 |
| `WalletDecryptor` | `decrypt(ciphertext) -> Result<String, Error>` | executors `auth_token` / `config.wallet.privateKey`；生产 `CryptoUtils`（§4.10.2，对外错误恒 `数据解密失败`），测试 fake 固定私钥；错误包装文案由调用方加前缀；缺 ENCRYPTION_KEY/非法密文必须失败（不得静默伪成功）。 |
| `DbGateway`（按表拆分 repo；方法/表契约见下） | `ExperimentRepo`、`ExecutorRepo`、`SignalRepo`、`TradeRepo`、`TokenRepo`、`ManualTradeRepo`、`WssEventRepo`、`SnapshotRepo`、`PortfolioRepo`、`ObservationRepo` | 一律 **service key** 语义（anon RLS 红线）；返回错误必须上抛/按各契约处理；测试用内存 fake 记录调用序/参数/表/过滤条件；**CAS 语义**（`update(...).eq('id').eq('status','pending').select('id')` 返回空=未抢占）必须可验证；`manual_trade_requests`/`experiment_tokens` 锁镜像查询语义见 §4.8.9；分页/limit/order 逐位。 |
| `Clock` / `TimerScheduler` / `IdGenerator` / `Rng` | `Clock{now_ms() -> i64, now_iso() -> String}`；`TimerScheduler{set_timeout,clear_timeout,set_interval,clear_interval,fire_due(now_ms)}`；`IdGenerator{uuid_v4, portfolio_id, trade_id, engine_id}`；`Rng{next_suffix}`（仅内存 id） | abstract §11；M5 单测全用虚拟时钟（无真实 sleep；`_test_sell_settle_predicate` 的 150ms poll、`_awaitReceipt` 120/150ms 轮询、`_enqueueSignalInsert` 150ms 重试、`wait_for_transaction` 均经注入 clock/scheduler 推进）。 |
| `EnvConfig` / `BaseConfig` / `FileSystem` / `ProcessProbe` / `Platform` | `get_env(key)`、argv、`os_tmpdir()`；rpc 推导（ANKR_HTTP_RPC_URL > ANKR_API_KEY > ANKR_WS_URL 末段 key）、base default.json 快照、名单/缓存读取；`is_pid_alive(pid)`/`read_cmdline(pid)`；临时目录/pid/argv/platform 注入 | `_initializeLiveTrader` RPC 解析、Telegram `liveAlerts`/env 凭证（TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID/WEB_BASE_URL）、FA 名单（他人 spec）、实例锁（abstract §9.6）、CryptoUtils dotenv 路径风险（§4.10.2）；测试注入临时目录/假进程表/fake env（不得读写真实 env/tmp/进程）。 |
| `AlertSink` | `send_message(text)`（Telegram 兼容：POST `/bot${token}/sendMessage`，payload `{chat_id,text,parse_mode:'Markdown',disable_web_page_preview:true}`；非 2xx 或 `ok!==true` throw；不重试/重试由 `sendWithRetry` 控制） | `TelegramNotifier`/`_notifyLiveAlert`（§4.10.4）；默认禁用=零 HTTP；测试 fake HTTP/AlertSink 记录 payload/重试序列/异常吞掉。 |
| `EventSink` | `create_event(signal, experiment_info)` | `ExperimentEventService`（§4.10.4）；写 `experiment_events` 失败吞并 log，不阻断交易；生产实现走 DbGateway/fake 记录；测试断言 buy/sell shape/URL/executed 与异常吞掉。 |
| `Collector` / `CollectorHooks` | M4 定义；`get_bnb_usd()`、`_on_tick_emitted(tx_hash)`、on_token_create/on_graduation 等 | 本 spec 只消费 `_onTickEmitted` → `TxSeenSignal.notify` 与 `getBnbUsd`；构造注入，live 外盘事件由 M4 watcher trait 注入（external §6/§2.7）。 |
| `ExternalMarketWatcher` trait | `start/stop/watch/unwatch/is_watching/get_watch/chain.wbnb` + `onPrice` 回调 | **权威 external §2.5/§6**；Rust `ExternalMarketFactory` 注入 fake（可驱动 onPrice/watch 失败/unwatch 记录）；M4 实现 watcher，M5 实现接线（external §2.7）。 |
| `Logger` / `LatencyTracer` | `log(level,tag,msg,fields)` 或 info/warn/error/debug；latency 记录/汇总 | 日志文案逐位对拍；latency 可选 no-op 但 live 默认启用；单测记录点断言（abstract §9.6/`_test_latency_trace`）。 |

**`DbGateway` 表/方法契约（最小；表与事务边界与 JS supabase-js 调用逐位对齐，测试 fake 按调用序断言）**：
- `experiments`：`load(id)`（单行/不存在错误形状）、`update_status(id, status, {stopped_at?})`、`update_config_strategy_resolved(id, data)`、`update_stats(id,...)`、`list_live(limit=200)`（live-wallets 源）。
- `executors`：`get_by_id(id)`（含 `name,address,auth_token,blockchain,reserve_native`；无行错误 `PGRST116` 语义）→ `ExecutorRepo.get_by_id`；`create`（insert returning SAFE_COLUMNS；23505 冲突）；`list`（order created_at desc）；`update`（patch 仅提供字段 + updated_at；23505/PGRST116）；`remove`；`linked_live_experiments()`→`select id, experiment_name, config from experiments where trading_mode='live'`（service 内过滤 executorId）；对外响应永不含 `auth_token`。
- `strategy_signals`：`insert_signal(row) -> (id, row)`；`update_status(signal_id, {executed})`；`update_metadata(signal_id, metadata)`；`select_metadata(signal_id)`（单行；读取失败 log error 并停）；`observe_init_rows(exp_id)`（Observation init 分页 `select token_address,created_at where experiment_id=? and signal_type='OBSERVE' order created_at asc range(offset,offset+999)`）；失败错误向上。
- `trades`：`get_trades(exp_id, limit=10000)`（_loadHoldingsLive 重放；按 createdAt 升序在内存排序）；`insert/save(trade)`（FK signal_id→strategy_signals；失败由 `_liveSaveTradeRow` 捕获分类）。
- `experiment_tokens`：`save_token(record)`（23505 容忍）；`list_manual_locks(exp_id, kind='sell'|'buy')`（select token_address where experiment_id=? and manual_sell_locked/manual_buy_locked=true）；`update_manual_lock(exp_id, token, kind, locked)`（update + select 回读）；`token_in_pool_count(exp_id, token)`（count exact head）；`get_tokens_meta_for_restore(exp_id, addrs)`（platform/created_at/token_symbol/creator_address/raw_api_data）；`update_token_status(exp_id, token, 'bought'|'sold')`。
- `manual_trade_requests`：`list_pending_executing(exp_id, statuses=['pending','executing'], order requested_at asc, limit=10)`；`claim(id)`（**CAS** `update {status:'executing'} eq id eq status='pending' select id`，空=未抢占）；`finalize(id, patch)`（`update {status:'success'|'failed', executed_at, result?|error?} eq id`）；`expire_or_fail_crashed(id, from_status)`（CAS `eq id eq status=from_status`，patch `{status: executing?failed:expired, executed_at, error}`）；`insert_request(exp_id, token, direction, amount_bnb?, sell_pct?, cards?)`（returning `id,status,requested_at,cards`）；`list_recent(exp_id, limit=50)`（新→旧，列 `id,token_address,direction,amount_bnb,sell_pct,cards,status,requested_by,requested_at,executed_at,result,error`）。
- `wss_events`：`select('kind,payload').eq('token_address',t).in('kind',['graduation','token_quote_set']).limit(10)`（`_liveGraduatedInfo`；DIV-M4-002 补全）。
- `portfolio_snapshots` / 统计：`insert_snapshot`（30s 组合快照）；`update_stats`（30min 统计）。
- **错误形状**：supabase-js 错误 `{code,message,details,hint}` 原样保留与映射（23505/PGRST116/空数据/网络超时）；测试 fake 可注入每方法抛错/延迟/返回空；**禁止吞错**（除各契约明确 catch 处外必须上抛）。

- **不做 `WsSubscribe` 重复定义**：外盘 WS 客户端/其 trait、Timer/Clock 与注入面归 external spec §2.4/§6（`richer-collector`）；本 spec 不拥有 WS 订阅接口，只消费 external trait。
- **依赖审批状态（O-15，CLOSED；Lead 2026-12-24 裁定）**：① 十进制采用 external §8.4 **方案 A**（`richer-core::decimal` 自研任意精度 `DecimalSpec{20|60}`，中间精度 ≥2×，`toNumber` 复用 `jsnum` 正确舍入；**禁引入 bigdecimal/num-bigint 等第三方十进制库**，`rust_decimal` 仅保留既有兼容路径）；② U256/I256 自研纯 Rust（禁止 ruint/alloy-primitives）；③ 网络/链上/加密依赖仅允许在**生产 adapter/support 层**引入并精确锁定版本：`richer-collector` 网络 adapter 与 `richer-engine::abstract::live::adapters` / `richer-engine::support` 可用 `tokio` + `tokio-tungstenite` + `reqwest`（或 `hyper`）+ `alloy`（签名/RPC/ABI，**仅 live adapter**）+ `scrypt`/`aes`/`cbc`/`zeroize`/`base64`/`hex`；**`axum`/`tower-http` 仅 M6 `richer-web` 生产 adapter（见 web-server-core.md L593/L1301），不属本 crate**；**纯逻辑 crate（`richer-core/config/fa/strategy/analysis`）不得依赖异步/网络/EVM/加密 crate**；collector/backtest/engine 业务逻辑保持 trait 注入、零网络零 DB 单测；④ 新依赖须在切片报告列出精确版本/许可证/传递依赖并交 QA 审阅（O-15 后无前置评审签字门），不重复引入两套 crypto/ABI/十进制实现；真实 adapter 实现前纯逻辑/fixture/规格可零新依赖推进。生产 adapter 放 `richer-engine::abstract::live::adapters`（abstract §15.1 冻结路径 `abstract/live/adapters.rs`）或复用 `richer-collector`（依赖方向 abstract §15.1）。
- 回执等待组合：`fast_path`（120ms 轮询 `get_transaction_receipt` ≤10s）+ 可选 `wss_seen_path`（`TxSeenSignal.waitFor(hash, timeoutMs)` 后 150ms 轮询 ≤10s；DIV-M5-LIVE-002 异常捕获回落 waitForTransaction）+ `wait_for_transaction(hash,1,timeoutMs)` 三者 `race`；超时/revert 语义见 §4.7。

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
  - `gang` → `GangBawTrader`（**不迁，Gate 0 E1 fail-fast**）；Rust 工厂注册表**不注册** `'gang'` 交易器（`createTrader('gang',...)` 返回未注册错误 `不支持的交易器类型: gang. 支持的类型: ${keys.join(', ')}`）；`getFactoryInfo()` 不输出 gang 条目（O-17 已裁定：不保留占位；若 M6 需历史只读展示由 web 层处理）。
- `index.js` 导出 `{createTrader,getSupportedTraderTypes,getFactoryInfo,validateTraderConfig,TraderFactory,ITrader,FourMemeDirectTrader,PancakeSwapV2Trader,FlapPortalTrader,BaseTrader}`（GangBawTrader 不导出；Rust 同集合）。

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
- **直接构造 quirk（B6）**：`BaseTrader` 自身没有 `log()` 方法（子类 FourMeme/Flap/PCS 各自实现）；`initProvider()` 成功分支会调用 `this.log('📡 Provider initialized ...')`，因此 `new BaseTrader({network:{rpcUrl}})` 直接构造时若 provider 初始化成功即抛 `Failed to initialize provider: this.log is not a function`（被 initProvider catch 包装）；仅以抽象 trait/测试桩使用。Rust `BaseTrader` 可保持抽象/由子类提供 logger trait；对拍 fixture 锁定该直接构造错误形状（或 Rust 设计为构造需注入 Logger，同时保留 JS fixture 作为 oracle 标注“子类构造正常”）。
- `validateAndMergeConfig` 恒提供 `trading` → `this.tradingConfig = config.trading || {...env fallback}` 的 env 分支实际不可达（O-4 **已裁定 accepted parity 复刻现状**；不修）。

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
  - `getNonce('pending')`（**同步捕获 delta，禁止 await 后再读 `_nonceDelta`**）：若 `_nonceBasePromise==null` 调 `this.signer.getNonce('pending')` 并建立 promise（成功透传；失败时仅当仍是当前 promise 才清空并 rethrow）；**先 `const delta = this._nonceDelta;`，再 `return (await this._nonceBasePromise) + delta`**。非 `'pending'` 直接 `this.signer.getNonce(blockTag)`。
  - 并发不变量：`sendTransaction` 中 `const noncePromise = this.getNonce('pending'); this.increment(); const nonce = await noncePromise;`——`getNonce` 在首个 await 之前已同步捕获 `delta`（若在 await 后读 `this._nonceDelta`，并发两单会拿到同一个 nonce）。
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
| `v1PurchaseMethodId` | `0x0240f3d2`（历史注释常量；**不在 v1 ABI 的 purchaseToken/purchaseTokenAMAP 重载 selector 集合内**，不用于编码；v1 实测 selectors：`0x01966256/0x3da68762/0xff1e13ae/0x3deec419/0x7f0d7ce8/0x230bf0ac/0x9b911b5e/0x7ad3e026`，编码一律由 ABI 计算） |
| `v2PurchaseMethodId` | `0x0da74935`（**实为 4 参 `sellToken(uint256,address,uint256,uint256)` selector，不是 buyToken**；历史常量名误标，不用于编码） |
| `gasLimit` / `gasLimitHardCap` | `600000` / `900000` |
| `gasPrice` | `parseUnits('10','gwei')`（配置值；实际发单用 `_resolveGasPrice` 结果） |
| `currentPlatformAddress` / `currentVersion` | null / null（由 `getPoolInfo` 或 `quotePrice` 设置；`quotePrice` 只设 address **不设 version**，见 O-5） |

内嵌 ABI（ethers human-readable，迁移需保留全量重载签名，编码按输入类型与参数元数选重载）：
- `v1PlatformAbi`（L44-67）：`purchaseToken(address token,uint256 amount,uint256 maxFunds) payable`；`purchaseToken(uint256 origin,address token,address to,uint256 amount,uint256 maxFunds) payable`；`purchaseToken(uint256 origin,address token,uint256 amount,uint256 maxFunds) payable`；`purchaseTokenAMAP(address token,uint256 funds,uint256 minAmount) payable`；`purchaseTokenAMAP(uint256 origin,address token,uint256 funds,uint256 minAmount) payable`；`purchaseTokenAMAP(uint256 origin,address token,address to,uint256 funds,uint256 minAmount) payable`；`saleToken(address token,uint256 amount)`；`saleToken(uint256 origin,address token,uint256 amount)`；`lastPrice(address) view returns(uint256)`；`_tokenInfos(address) view returns(bool,uint256,uint256,uint256,uint256,uint256,bool,bool,bool)`；`_tradingHalt() view returns(bool)`；`_minTradeFee() view returns(uint256)`；`_tradeFeeRate() view returns(uint256)`；`STATUS_COMPLETED/TRADING/HALT/ADDING_LIQUIDITY() view returns(uint256)`。
- `v2PlatformAbi`（L70-104）：`buyToken(address token,uint256 amount,uint256 maxFunds) payable`；`buyToken(address token,address to,uint256 amount,uint256 maxFunds) payable`；`buyToken(uint256 origin,address token,address to,uint256 amount,uint256 maxFunds) payable`；`buyTokenAMAP(address token,uint256 funds,uint256 minAmount) payable`；`buyTokenAMAP(address token,address to,uint256 funds,uint256 minAmount) payable`；`buyTokenAMAP(uint256 origin,address token,uint256 funds,uint256 minAmount) payable`；`sellToken(uint256 origin,address token,uint256 amount,uint256 minFunds)`（4 参优先；实测 selector `0x0da74935`）；`sellToken(address token,uint256 amount)`；`sellToken(address token,uint256 amount,uint256 minFunds)`；`sellToken(uint256 origin,address token,uint256 amount,uint256 minFunds,uint256 feeRate,address feeRecipient)`（6 参，注释值 `0x06e7b98f` 未实测；编码按 ABI）；`sellToken(uint256 origin,address token,address from,uint256 amount,uint256 minFunds,uint256 feeRate,address feeRecipient)`（7 参；实测 selector `0xe63aaf36`）；`calcInitialPrice(uint256,uint256,uint256,uint256) pure returns(uint256)`；`lastPrice(address)`；`_tokenInfos(address) view returns(address base,address quote,uint256 template,uint256 totalSupply,uint256 maxOffers,uint256 maxRaising,uint256 launchTime,uint256 offers,uint256 funds,uint256 lastPrice,uint256 K,uint256 T,uint256 status)`；`_tradingFeeRate()/_minTradeFee()`；四状态常量。
  - 实际编码/调用使用（**实测 selector 供 fixture 锁定；编码一律由 ABI 自动计算，不得手抄常量当编码真相**）：buy=`buyTokenAMAP(address,uint256,uint256)`（实测 `0x87f27655`；JS 基线回退 `buyToken(address,uint256,uint256)` 实测 `0xe671499b`，**Rust 按 DIV-M5-LIVE-001 不执行回退**）；sell=`sellToken(uint256,address,uint256,uint256)`（4 参，实测 `0x0da74935`；JS 基线回退 7 参 `sellToken(uint256,address,address,uint256,uint256,uint256,address)` 实测 `0xe63aaf36`，**Rust 按 DIV-M5-LIVE-001 不执行回退**）。`v1PurchaseMethodId=0x0240f3d2` 不在 v1 ABI 任一 selector 中（仅历史注释存档）；`v2PurchaseMethodId=0x0da74935` 实为 4 参 sellToken selector（常量名误标，不用于编码）。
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
10. `markActive signStartAt`；**发单（DIV-M5-LIVE-001；禁止自动二次发单）**：
    - 正常路径（与 JS 逐位对拍）：`tx = await _nonceGuard(() => platformContract['buyTokenAMAP(address,uint256,uint256)'](tokenAddress, priceQuote.amountMsgValue || amountIn, minAmountOut, {value: priceQuote.amountMsgValue || amountIn, gasLimit, gasPrice}), '交易')`。
    - **Rust 安全契约**：`buyTokenAMAP` 首次发送抛错（含 `_nonceGuard` 无法取证 fail-closed、节点拒收、RPC 异常等任意错误）**不执行** JS 的 `buyToken(address,uint256,uint256)` 回退、**绝不发第二笔 tx**；log error `buyTokenAMAP 发送失败（DIV-M5-LIVE-001 禁止自动二次发单）: ${error.message}` → 外层 catch 返回 `{success:false,error:error.message,protocol:'FourMeme TokenManager2'}`（引擎计买入失败/连败）。**JS 基线行为仅作 fixture 对照（`divergence:"DIV-M5-LIVE-001"`），Rust 单测断言 broadcast 恰 1 次或 0 次（失败前）/无第二笔。**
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
16. 外层 catch：log error `❌ 购买失败: ${error.message}`；返回 `{success:false, error:error.message, protocol:'FourMeme TokenManager2'}`（**无 `preflightReject`**→ 引擎计入买入连败；见 §4.8.7）。**DIV-M5-LIVE-001**：Rust 不执行 `buyTokenAMAP`→`buyToken` 回退；首次发送失败（任意错误含 `_nonceGuard` fail-closed）按失败返回（不重发），区分于 `_nonceGuard` §4.2.3 仅在「首发经 12 次轮询确认未上链」时 reset 重试一次的原设计。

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
11. `bnbBefore = await provider.getBalance(wallet.address)`（**approve 完成后**，approve gas 不混入实收；JS 基线后续 4→7 参数回退期间无其他发单，快照仍有效；**Rust DIV-M5-LIVE-001 无 4→7 回退**，快照语义不变）。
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
16. **发单（DIV-M5-LIVE-001；禁止自动二次发单）**：
    - `fourParamSellAbi = ['function sellToken(uint256 origin, address token, uint256 amount, uint256 minFunds) external']`；`platformContract4Param = Contract(platformAddress, fourParamSellAbi, this.signer)`；
    - `sellData = encode sellToken(uint256,address,uint256,uint256) [0, tokenAddress, amountOutWei, minFunds]`（selector `0x0da74935`）；`gasLimit = await _resolveGasLimit({to:platformAddress,data:sellData}, options.gasLimit || fourMemeConfig.gasLimit(600000), gasLimitHardCap(900000))`；
    - log 执行卖出（最小接收、平台合约、Gas Limit/Price、调用参数 origin=0/token/amount/minFunds）；
    - 正常路径：`tx = await _nonceGuard(() => platformContract4Param.sellToken(0, tokenAddress, amountOutWei, minFunds, {gasLimit, gasPrice}), '交易')`；log `✅ 4参数版本调用成功`。
    - **Rust 安全契约**：4 参发送首次失败后**不调用** 7 参版本，**绝不发第二笔 tx**；log error `4参数 sellToken 发送失败（DIV-M5-LIVE-001 禁止自动二次发单）: ${error4.message}`，throw 该错误进入外层 catch（`{success:false,error:...}` → 引擎冷却/连败）。JS 的 `4→7` 回退仅留作 fixture 对照（`divergence:"DIV-M5-LIVE-001"`）；Rust 单测断言首败零第二笔广播、7 参 ABI 零调用；正常 4 参路径与 JS 逐位对拍。区分 `_nonceGuard` §4.2.3 仅在「首发经 12 次轮询确认未上链」的 reset 重试一次原设计（非跨函数回退）。
17. log `交易已发送，哈希: ${tx.hash}`、`等待交易确认...`；`markActive broadcastAt`；`receipt = await _awaitReceipt(tx, '卖出')`；`markActive receiptAt`；log 成功/区块/gasUsed。
18. 实收：`gasCost = (receipt.gasUsed || 0n) * (receipt.gasPrice || gasPrice)`；`bnbAfter = await _settleBalanceRead(() => provider.getBalance(wallet.address), (after) => after > bnbBefore, `卖出 BNB 余额差 ${tokenAddress.slice(0,10)}`)`；`actualBnbReceived = bnbAfter - bnbBefore + gasCost`；log `实收: ${formatEther(actualBnbReceived)} BNB`。
19. 返回 `{success:true, transactionHash: receipt.hash, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed.toString(), amountOut: formatUnits(amountOutWei,18), actualReceived: formatEther(actualBnbReceived), protocol:'FourMeme TokenManager2', method:'sellToken'}`（**无 gasPrice 字段**）。
20. 外层 catch：log error（`❌ 卖出失败 ==========`、错误类型/消息/堆栈）；返回 `{success:false, error:error.message, protocol:'FourMeme TokenManager2'}`。

#### 4.4.8 其余方法（L1108-1204）

- `checkLiquidity(tokenAddress, amountIn, isBuy=true)`（注意参数名 `isBuy`，与 ITrader `forEstimate` 第三方语义不同）：`!isBuy` → 返回 `{hasLiquidity:false, message:'卖出前流动性检查不适用于 bonding curve（按余额+trySell 预估走 sellToken）', suggestion:'直接调用 sellToken（trySell 预估 + minFunds 滑点锚）'}`；买入：`getPoolInfo` 失败→`无法获取代币信息: ...`；`!token.isSupported`→`该代币不被 FourMeme 平台支持`；`quotePrice` 失败→`无法获取价格: ...`；成功 `{hasLiquidity:true,message:'代币可以通过 FourMeme 平台购买', price:priceQuote.price, estimatedAmountOut:formatUnits(amountOut,18)}`；catch `{hasLiquidity:false,message:'流动性检查失败: ...'}`。
- `getTokenPrice(tokenAddress)`：`getPoolInfo` 成功且有 tokenInfo → `tokenInfo.lastPrice || '0'`；否则 `'0'`；异常 log warning 返回 `'0'`。
- `getTokenDecimals(tokenAddress)`：`Contract(...,['decimals()'],provider)`；成功 `return await tokenContract.decimals()`（**ethers v6 返回 bigint/`BigInt`，不是 JS number**）；异常 log warning `获取代币精度失败，使用默认值 18: ...` 返回 18。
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
- `validate()`：try 内校验（无 `config.network?.rpcUrl`→throw `网络 RPC URL 未配置`；`getCode(portal)==='0x'`→throw `Portal 合约不存在: ${portalAddress}`；成功 `{valid:true}`）；catch 返回 `{valid:false,error:error.message}`（**对外不 throw**）。FourMeme `validate()` 同款 try/catch 形状（`{valid:false,error}`）。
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
- `_evaluateBuyTax(tokenAddress, tokenState)`（L243-263）：`rawBuy = tokenState && (tokenState.buyTaxRate ?? tokenState[12])`；`rawSell = tokenState && (tokenState.sellTaxRate ?? tokenState[13])`；`buyTaxRate = Number(rawBuy)`，`sellTaxRate = Number(rawSell)`；任一 `!Number.isFinite` → `{allowed:false, error:'税率字段缺失/非法（buyTax=${rawBuy} sellTax=${rawSell}），拒绝买入: ${tokenAddress}'}`；`buyTaxRate > maxTaxBps || sellTaxRate > maxTaxBps` → `{allowed:false, buyTaxRate, sellTaxRate, error:'高税代币拒绝买入（buyTax=${buyTaxRate}bps sellTax=${sellTaxRate}bps > 上限 ${maxTaxBps}bps）: ${tokenAddress}'}`；否则 `{allowed:true,buyTaxRate,sellTaxRate}`。边界 300/300 放行，301 拒；`maxTaxBps=0` 只放行 0/0。
  - **JS null→0 quirk（B6；必须逐位复刻）**：`tokenState=null` → `rawBuy/rawSell` 均为 null → `Number(null)=0/0` → **allowed:true**；`tokenState={[12]:null,[13]:0}`（无 `buyTaxRate/sellTaxRate` 键）→ `rawBuy=tokenState[12]=null`（`??` 对 null 取右值为 null），`rawSell=0` → `Number(null)=0` → **allowed:true（0/0）**；而 `{buyTaxRate:null}` → `tokenState.buyTaxRate ?? tokenState[12]` = `null ?? undefined` = `undefined` → `Number(undefined)=NaN` → **拒**（`税率字段缺失/非法`）。Rust 必须区分「键值 null 且 fallback 索引缺失」与「键值 null 但索引有值」的 JS `??` 语义，并保留 `Number(null)=0`。
- `_approveMaxIfNeeded(contract, tokenAddress, spender, currentAllowance, gasPrice, label)`（L267-278）：`currentAllowance >= MaxUint256` → return；log `授权 ${label}（MaxUint256 一次授权）: ${token.slice(0,10)}… → ${spender.slice(0,10)}…`；`approveData=encode approve(spender, MaxUint256)`；`approveGasLimit = _resolveGasLimit({to:tokenAddress,data:approveData},100000,500000)`；`approveTx = _nonceGuard(() => contract.approve(spender, MaxUint256, {gasLimit,gasPrice}), 'approve')`；`await _awaitApproveReceipt(approveTx,label)`；log `✅ 授权完成（${label}）`。
- `_awaitReceipt` / `_receiptFastPoll` / `_receiptViaWssSeen`：与 FourMeme 同构逐字（§4.7，含 DIV-M5-LIVE-002 的 WSS 快路径异常捕获回落）。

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

1. 无钱包 throw `钱包未设置`；`await _assertDecimals18(tokenAddress)` 在 `buyToken` 内、`_buyTokenInternal` **之外**执行（fail-closed；失败**直接抛到调用方**，不由 `_buyTokenInternal` catch 吞；引擎 `_executeBuyLive` 外层 catch 记为异常+买入失败）；`return await _buyTokenInternal(tokenAddress, bnbAmount, options)`（**已删除自动重试 `_executeWithRetry`**，防双买；内部失败转 `{success:false, txHash:null, error}`）。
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

> 通用类定义/API 与注入面唯一权威 = `abstract-engine-mechanisms.md` §9.6；本节只锁 live 注入点与 trader 回执消费契约（不重复定义实现算法）。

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

#### 4.7.4 `_receiptViaWssSeen(hash, timeoutMs)`（L270-285 / L349-364；**DIV-M5-LIVE-002**）

- `seen = await this.txSeenSignal.waitFor(hash, timeoutMs)`；`!seen` → 返回永续 pending；
- `interval = seenReceiptPollMs ?? 150`；`deadline = now + (seenReceiptPollMaxMs ?? 10000)`；
- 轮询循环（Rust 契约，`divergence.json` DIV-M5-LIVE-002 accepted-lead safety 2026-12-24 O-6）：
  - **JS 基线行为（仅对照 fixture）**：`while (Date.now() < deadline)` 内 `r = await provider.getTransactionReceipt(hash)` **无 try/catch**——若抛非 timeout 错误会 reject 该路径并赢得 race → `_awaitReceipt` catch 非 timeout 直接 throw，不 reset、不回落 fastPoll/waitForTransaction。
  - **Rust 安全契约**：WSS 快路径轮询内**必须 try/catch 捕获 `getTransactionReceipt` 异常**；捕获后 log warning `⚡ WSS 快速回执轮询异常，回落 waitForTransaction: ${msg}`（一次/每路径），返回**永续 pending**（让位同一 race 的 `waitForTransaction` 原路径；**不 reject、不 reset nonce、不重发、不丢行**）。若尚未拿到 receipt 且超窗同样返回永续 pending。两 trader（FourMeme/Flap）逐字同构、都需此捕获（JS 两处均无 try/catch，QA 实测 1ms reject 绕过 200ms 后成功 waitForTransaction——仅作 fixture 基线对照）。
  - 若 `r` 存在 → log info `⚡ WSS 快速回执 | seen→receipt ${elapsed}ms: ${hash}`，返回 r；sleep interval。
- 超窗返回永续 pending；**绝不用 WSS 见过冒充回执**（revert tx 无事件 log 永不 seen，仍走 waitForTransaction/fastPoll 拿 status=0）。
- 测试锚：`_test_tx_seen_receipt` + Rust 单测 `receipt_wss_transient_error_falls_back_wait_for_transaction_div_002`（WSS seen 后第 1 次 receipt 抛 RPC 错、`waitForTransaction` 30ms 后成功 → 返回 receipt、广播次数不变、signer.reset 零调用、交易不判失败、signal/trade 行正常落库）；fixture `eng-live-tx-seen-receipt-race-*.json`（§8.4）。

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
   - `reserveNative` 声明三级优先：**实验/当前 `_wsConfig.live.reserveNative` 存在（`hasOwnProperty`）最高** → 否则若 `executor.reserve_native != null && Number(...) >= 0` 覆盖 `_reserveNative` → 否则 base 默认 0.01。⚠实际生产路径：`_initializeDataSources` 开头 `_applyWsConfig(_mergedWsConfig())` 使 `_wsConfig.live` 恒含 base 的 `reserveNative:0.01`（或实验 live 对象），`hasOwnProperty` 恒真 → **executor 行 `reserve_native` 实际被遮蔽**；仅当 `_wsConfig.live` 无该键（如测试 harness 直接 `_applyWsConfig({})`，或 base/实验配置删键）才生效（`_test_live_executor_loading` [5] 即此形状）。**O-23 已裁定：accepted parity 复刻现状**（executor reserve 不覆盖 `_wsConfig.live.reserveNative`；Rust 同序：先 `_applyWsConfig(merged)`，后读 `_wsConfig.live.reserveNative`，`executor.reserve_native` 仅在该键缺席时回退）。
4. gang BAW 第三形态（**不迁；Gate 0 E1：`platform='gang'`/解析含 gang/token meta gang 在 initialize 前已 fail-fast，Rust 永不进入该分支**）：JS `walletConfig.address && !walletConfig.privateKey && _wsPlatforms().includes('gang')` → 校验地址、`_walletAddress=address`、`_walletSource='baw'`。Rust 钱包源只允许 `executor:<name>` 与 `config`（明文/密文 privateKey）；address-only/BAW 直接拒。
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
- `_liveTraderTypeFor(platform)`（L1395-1400）：`'flap'→'flap'`；JS `'gang'→'gang'`（**Rust 不迁：Gate 0 E1 已拒 gang，映射表不含 gang；未知平台 fail-closed throw**）；其余 `_liveTraderType()`（基类 `'fourmeme'`；`FlapWssTradingEngine` 覆盖 `'flap'`）。`_wsPlatforms()`：`resolvePlatforms(experiment.config.platform)`（`'both'`→`['fourmeme','flap']`，顺序 fourmeme 先；Flap 子类恒 `['flap']`；Gang 恒 `['gang']`）。
- 地址一致性：`derivedAddress = this._trader.wallet?.address`；`!derivedAddress || lower !== _walletAddress.lower` → throw `钱包地址不一致: 私钥推导 ${derivedAddress} ≠ 配置 ${_walletAddress}` +（executor 来源加 `（执行器表数据损坏，检查 executors 行）`，否则 `（检查 config.wallet）`）。
- 连通性/锚定/预取：`nativeBalance = await this._trader.getNativeBalance()`；`await this._fetchBnbUsdOnce()`；`_prefetchLiveNonce()`（调用 `this._trader.signer.prefetchPendingNonce()` 若存在）；log info `✅ live 交易器就绪 | 钱包 ${wallet} 链上 ${native} BNB（reserve ${reserveNative}） BNB/USD≈${lastKnownBnbUsd} 滑点 ${slippagePct}% gas≤${maxGasPrice}gwei`。

**live 执行参数**（构造器 L261-284 + `_initializeDataSources` 重读实验 `_applyWsConfig` 覆盖；均取 `fourmemeWs.live`/`flapWs.live` 段）：
| 参数 | 默认值（config/default.json） | 字段 |
|---|---|---|
| reserveNative | 0.01 | `_reserveNative`（Decimal；experiment 覆盖；executor 覆盖实际被 `_mergedWsConfig()` 遮蔽，O-23 accepted parity） |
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
- `_liveRecordTrade(direction, signal, tokenAmount, priceUsd)`（L1630-1666；**DIV-M5-LIVE-003**）：
  - 正常路径：`return await this._portfolioManager.executeTrade(this._portfolioId, signal.tokenAddress, direction, tokenAmount, priceUsd, 0)`（**fee=0**；priceUsd=USD 名义；tokenAmount 可 Decimal/Number）。
  - 首次失败 catch firstError：
    - 若 `direction==='sell' && /Insufficient token balance/.test(firstError.message||'')`：取 portfolio positions `heldDec = position ? new Decimal(position.amount) : new Decimal(0)`；`sellDec = new Decimal(tokenAmount)`；若 `heldDec.gt(0) && sellDec.gt(heldDec) && sellDec.minus(heldDec).div(heldDec).lte(1e-9)` → log warning `卖出记账数量 ${sellDec.toString()} 略超账面 ${heldDec.toString()}（相对差≤1e-9），钳到账面持有量重试`；`tokenAmount = heldDec`（Decimal 原值）；真超卖（差 >1e-9）不钳。
    - log warning `记账失败（${firstError.message}），对账修正 cash 后重试`。
    - **Rust 安全契约（DIV-M5-LIVE-003）**：`await this._reconcileLiveCash()` 必须包 try/catch；若其抛错，log error `对账失败（不影响链上成交事实）: ${msg}` + `_notifyLiveAlert('⚠️ live 记账/对账失败（链上已成交）', ...)`（best-effort），**不向外抛**；仍尝试重试 `executeTrade(..., 0)`（对账失败时 cash 可能未修正，重试可失败但不得影响链上成功语义）。
    - 重试 catch secondError → log error `记账失败（链上已成交，持仓账目待 _syncHoldings 对账）: ${secondError.message}` + `_notifyLiveAlert('⚠️ live 记账失败（链上已成交）', ...)`（best-effort）；返回 null。
  - **不变式（DIV-M5-LIVE-003）**：`_liveRecordTrade` **永不 throw/reject**（任何 PM/对账/alert 异常都被 catch/隔离）；**已链上成功必须落 Trade/PM 并告警**：Trade 行必须继续落库（`_liveSaveTradeRow`）、PM 记账必须尝试落地（首次 + 对账修正后重试；对账/PM 异常按上面 log error + alert，绝不抛；持续失败则返回 null + alert/告警，Trade 行兜底恢复）；上层仍按链上成功收口并落 Trade + 告警，账目留待 `_syncHoldings`/重启重放 Trade 恢复；必须继续更新卡/轮账本/持仓状态；**不得**把链上成功改写为失败（`success:false`）、**不得**计买入/卖出连败、**不得**触发自动重买/重卖（`_executeBuyLive` 外层 catch 不得吞入 PM/对账异常；`_executeSellLive` 返回成功）；对账错误只记录/告警、不覆写链上事实。PM 二次仍失败返回 null 的落点：本进程 PM 缺仓/缺账经 alert/`_syncHoldings` 告警，重启由 `_loadHoldingsLive` 重放 Trade 行恢复（该仓本进程内不自动重买/重卖，属告警人工项）。
  - 测试锚：`_test_live_record_trade_clamp`（钳制）+ Rust 单测 `record_trade_reconcile_throw_isolated_div_003`（firstError 后 `_reconcileLiveCash` 抛 RPC 错 → `_liveRecordTrade` 仍返回/不抛、Trade 落行、streak 零增、alert 一次；secondError 路径同样不抛 + Trade 落行；买/卖调用方按成功收口且不触发重买/重卖；alert 异常不逃逸）；fixture `eng-live-div-safety-*.json`（§8.4）。
- `_syncHoldings()`（L1886-1912，5min interval）：`! _isLive || !_trader` return；遍历 portfolio positions：amount>0 → onChainQty；null skip；`<=0` warn `⚠️ 链上余额为 0（可能已外部处置），账面 ${position.amount}——卖出触发将失败 | ${token}`；偏差 >1% warn `⚠️ 持仓偏差>1%：链上 ${onChainQty} vs 账面 ${position.amount} | ${token}`；最后 `rate>0` 时 log info `对账 | 链上 ${native.toFixed(4)} BNB ≈ ${native*rate USD} USD vs cash ${portfolio.cashBalance.toFixed(2)}（持仓 ${positions.size} 个）`。**只告警不改账不卖**。

#### 4.8.3 重启持仓恢复 `_loadHoldingsLive`（L6527-6607）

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
7. 外盘：JS `if (_externalMarketWatcher) await _registerGraduatedHoldingsForExternalMarket()`；**Rust DIV-M4-001：即使 watcher 初始化失败处于 degraded，也必须调用该钩子**，对已毕业持仓加入 managed/抑制/待订阅集并尝试 arm（禁用旧内盘卖腿盲卖；external §2.7.3/§2.7.1.1）；恢复 `gradInfo` 按 **DIV-M4-002** 从 DB 补全 `dexPool/quoteToken/quote` 并透传 `dexPool`。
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
12. `await this._liveRecordTrade('buy', signal, actualTokenAmount, actualPriceUsd)`；mark `recordTradeDoneAt`。**DIV-M5-LIVE-003**：`_liveRecordTrade` 永不抛；返回 null/PM 记账失败时仍继续步骤 13-17 落 Trade、写卡/轮账本、清连败（链上成功事实不被记账错误改写）。
13. 构造 `Trade`（entities；字段）：
    - `experimentId, signalId, tokenAddress, tokenSymbol: signal.symbol, tradeDirection:'buy', tradeStatus:'success', success:true, isVirtualTrade:false, inputCurrency:'BNB', outputCurrency:signal.symbol, inputAmount:String(amountInBNB), outputAmount:String(actualTokenAmount), unitPrice:String(actualPriceUsd), txHash: buyResult.transactionHash || buyResult.txHash || null, gasUsed: buyResult.gasUsed || null, gasPrice: buyResult.gasPrice || null, executedAt:new Date()`
    - `metadata`: `{...metadata, ...(signal?.metadata?.pointType?.type ? {pointType: signal.metadata.pointType.type} : {}), ...(_livePtQuota.configured ? {pointTypeCardQuota:{type,ratio,legCards: signal.cards != null ? signal.cards : 1}} : {}), txHash, bnbUsd, amountInBnb:String(amountInBNB), ...(cardTrade?{cardTrade}:{}), protocol: buyResult.protocol || 'FourMeme TokenManager2', method: buyResult.method || 'buyTokenAMAP'}`
    - `metadata` 继承自 `processSignal`：`{signalId, loopCount, timestamp ISO, factors: signal.factors || null, ...(externalMarket ? {externalMarket}:{})}`。
14. `await _awaitSignalRowReadyForTrade(this, signal, signalId)`（等异步 signal INSERT；失败打 `SignalRowLost` error；见 §4.8.8）；`tradeId = await _liveSaveTradeRow(this, trade, 'buy', signal, txHash)`（§4.8.5）；mark `tradeRowSavedAt`。
15. log info `✅ live 买入成交 | ${symbol} tx=${trade.txHash} 得 ${actualTokenAmount} @ ${actualPriceUsd.toExponential(4)} USD`。
16. `if (cardTrade) this._tokenCards.set(tokenAddress, cardTrade.after)`；`_roundLedger.set(tokenAddress, {buyUsd: bnbUsd>0 ? new Decimal(amountInBNB).mul(bnbUsd).toNumber() : amountInBNB, sellUsdGross:0, buyTime:Date.now(), legCount:0})`；`_buyFailStreak.delete(tokenAddress)`（成功清零连败——2 败 1 成翻正）。
17. 返回 `{success:true, tradeId, txHash: trade.txHash, trade, priceUsd: actualPriceUsd, priceBnb: actualPriceBnb}`。
- 外层 catch（链上/交易器/解析异常；**PM 记账异常已由 DIV-M5-LIVE-003 隔离，不得落入此处**）：log error `异常 | ${error.message}`；`_registerBuyFailure(signal, error.message)`；返回 `{success:false, reason: error.message || 'live 买入执行异常', error: error.message}`。
- **上游买成功后**（`_evaluateBuyPath` L3394-3487）：`markAsBought(token,{buyPrice:result.priceUsd||latestPrice,buyTime:Date.now()})`；`recordStrategyExecution`；`FA.setBuyState({buyPriceBnb: firePriceBnb||state.currentPriceBnb||0, buyPriceUsd: execPriceUsd, buyTime: Date.now(), buySignalAt: signal.timestamp.getTime(), buyExecutedPriceBnb: result.priceBnb ?? null})`；`markBoughtByPointType(signal.metadata.pointType?.type || null)`；`markEntryActivity`（resume 用 `signalRegisteredAt` 否则 signal.timestamp）；`markEntryWeakZhuang`；`_premiseArmAtFill`；repeat 腿 `markRebought`；`_resetAccountRecheckFor`；`_resetGmgnEntryFor`；`_recordGmgnEntryBuyObs`；burstCooldown arm/记录；live `_queueTokenStatusWrite(token,'bought')`（不 await，先排队）；finally 清 `_buyingTokens`、清预取、latency finish/日志/metadata 写队列。

#### 4.8.5 链上成交行落库与成功语义 `_liveSaveTradeRow` / `_awaitSignalRowReadyForTrade`（L62-103）

- `_awaitSignalRowReadyForTrade(self, signal, signalId=null)`：若 `signal._signalRowReady` 存在则 `await`，`latencyTrace.markActive(token,'signalRowReadyAt',Date.now())`；若结果 `!r || r.ok !== true` → `logger.error(expId,'SignalRowLost', 'signal 行未落库（trade 行 FK 将失败，交易按成功收口）| symbol signalId=...')`（不 throw）。
- `_liveSaveTradeRow(self, trade, direction, signal, txHash)`：try `return await trade.save()`；catch：按 direction（`'buy' | 'sell' | 'dust'`）附加人工核对后果文案：
  - buy：`⚠需人工核对：买入行缺失=重启恢复看不到该仓位（_loadHoldingsLive 只重放 trades 行，不扫链上余额），请对照 txHash 补 trades 行`
  - dust：`⚠需人工核对：粉尘清账行缺失=重启后该粉尘仓会复活并再走一次粉尘清理，请补 trades 行`
  - sell：`⚠需人工核对：卖出行缺失=重启恢复会按账面仍持仓（对账见链上余额 0 跳过并告警）、盈亏统计缺此笔，请对照 txHash 补 trades 行`
  - `self.logger.error(self._experimentId, '_liveTradeRow', '📛 [LIVE_TRADE_ROW_LOST][' + direction + '] 链上已成交但 trade 行落库失败（交易按成功收口，不回滚不重发） | symbol token tx=... | 异常: ... | ' + consequence)`；**返回 null 不 throw**。
- 上层（买/卖/粉尘）按成功收口（卡账本/轮账本/markAsSold/updateTokenStatus/clearBuyState 照常），不重发不重买；`LIVE_TRADE_ROW_LOST` 计数须人工核（runbook）。

#### 4.8.6 卖出 live `_executeSellLive` + 总控 `_executeSell`（L4547-4750, L4990-5155）

**`_executeSell` 总控**（L4547）：
- `holding = _getHolding(addr)`；无或 amount<=0 → `{success:false, reason:'无持仓'}`；`sellPct = signal.sellPercentage ∈ (0,1] ? value : 1`；`qtyBefore = Number(holding.amount)`；
- live → `result = await _executeSellLive(signal, signalId, metadata, holding, sellPct, traderOverride)`；virtual → 虚拟记账（别的 spec）。
- 成功收口：
  - `_sellCooldownUntil.delete(addr); _sellFailStreak.delete(addr)`；
  - `qtySold = result.qtySold ?? virtualAmountDec ?? new Decimal(qtyBefore).mul(sellPct).toNumber()`（**Decimal 原式**，不写 f64 乘法）；
  - `sellPrice = result.priceUsd ?? (signal.price||0)`；`legProceedsUsd = (result.bnbReceived != null && result.bnbReceived > 0) ? new Decimal(result.bnbReceived).mul(this._getBnbUsd()||0).toNumber() : (sellPrice > 0 ? new Decimal(qtySold).mul(sellPrice).toNumber() : 0)`（**Decimal 原式，不得写 `qtySold*sellPrice` f64**）；
  - `fullyClosed = Number(_getHolding(addr)?.amount ?? 0) <= 0`；
  - 卡账本：`if (signal.cardTrade)`：`after>0` set 否则 delete；`else if (fullyClosed) delete`（部分比例卖不动卡数）；
  - 轮账本：取 `_roundLedger` 否则 `{buyUsd:0,sellUsdGross:0,buyTime:Date.now(),legCount:0}`；`ledger.sellUsdGross = new Decimal(ledger.sellUsdGross).plus(legProceedsUsd).toNumber()`；`legCount++`；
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

**`_executeSellLive(signal, signalId=null, metadata={}, holding, sellPct=1, traderOverride=null)`**（L4990-5155）：
1. `markActive liveExecStartAt`；`holdingDec = new Decimal(holding.amount)`（账面原值；全清记精确清零用）；`amountToSell = holdingDec.mul(sellPct).toNumber()`；`qtySold = amountToSell`。
2. **并行**：`onChainQty = _getOnChainTokenBalance(addr)`、`gradInfo = _liveGraduatedInfo(addr)`；mark `balanceReadDoneAt`。
3. 链上余额核对：`onChainQty !== null && onChainQty < amountToSell`：
   - `onChainQty <= 0` → return `{success:false, reason:`链上余额为 0（可能已外部处置），账面 ${amountToSell}`, externalDisposal:true}`（**先于粉尘门**）；
   - 否则 log warn `账面 ${amountToSell} > 链上 ${onChainQty}，按链上数量卖出 | ${symbol}`；`qtySold = onChainQty`。
4. `amountOutWei = ethers.parseUnits(qtySold.toFixed(18), 18)`（trader bigint 分支内含 6 位舍入；`qtySold.toFixed(18)` 可能带科学？`: number.toFixed(18)` 最多 18 位小数；极大数 toFixed 可能出指数但 JS `Number.toFixed` 对 ≥1e21 返回指数串 → parseUnits 失败；现实数量远小于；O-20 记录）。
5. L1 锚：`bnbUsdSell = _getBnbUsd()`；`signalPriceUsdSell = signal.price || 0`；`expectedNativeOut = (bnbUsdSell>0 && signalPriceUsdSell>0) ? new Decimal(qtySold).mul(signalPriceUsdSell).div(bnbUsdSell).toNumber() : null`（**Decimal 原式**；任一缺失→null 降级相对滑点锚）。
6. **粉尘残仓清理门**（ELON2028 案；先于毕业路由）：
   `if (this._dustCloseValueBnb > 0 && expectedNativeOut != null && expectedNativeOut < this._dustCloseValueBnb)` → `return await this._closeDustPosition(signal, signalId, metadata, holding, expectedNativeOut)`（严格 `<`；恰线不走粉尘；`dustCloseValueBnb=0` 关门；锚缺失 `expectedNativeOut=null` fail-open 照发链上；部分卖腿命中同样整仓清账）。
7. 毕业票 PCS 路由：
   `let trader = traderOverride || null`；
   `if (!trader && gradInfo.graduated)`：
   - gang 人工拦截（不迁）：`if (this._graduatedManualIntercept(signal, gradInfo)) return {success:false, reason:'gang 毕业票人工处置（BAW 不适用外盘，已告警）', graduatedManual:true}`；
   - `trader = await this._ensurePcsTrader()`；log info `毕业票自动卖路由 PCS V2 外盘 | ${symbol} ${addr}`。
   `pcsRoute = trader && trader === this._pcsTrader`；
   `options = pcsRoute ? {slippage: Math.min(Math.max(this._liveSlippagePct/100, 0.001), 0.5), quoteAddress: gradInfo.quoteToken || null, quoteToken: gradInfo.quoteToken || null} : {slippageTolerance: this._liveSlippagePct, maxGasPrice: this._liveMaxGasPriceGwei, minOutRatio: this._liveMinOutRatio, expectedNativeOut}`。
   - **路由唯一来源（B4；权威 external §2.7.8）**：PCS `quoteAddress/quoteToken` 只取 `gradInfo.quoteToken`（来自 `_liveGraduatedInfo`；Rust 按 DIV-M4-002 扩展 `{graduated, quoteToken, dexPool}` 并从 DB payload `dexPool/quoteToken/quote` 补全），**不是** trailing state 的 `state.quoteToken`/watcher `w.quote`（后者只进 metadata）。`gradInfo` 形状/补全规则/FA `graduated=true` 不得降级见 external §2.7.3；Rust `_liveGraduatedInfo` 必须实现 DIV-M4-002 契约。
8. log info `📡 live 卖出 | ${symbol} ${qtySold}（滑点 ${_liveSlippagePct}%${pcsRoute?'，PCS 外盘':''}）`；mark `sellCallStartAt`；`try { sellResult = await (trader || _liveTraderFor(addr)).sellToken(addr, amountOutWei, options); mark sellCallEndAt } catch (err) { log error `trader.sellToken 抛异常 | ${symbol} ${err.message}`；return {success:false, reason: err.message || 'live 卖出异常'} }`（**trader 抛异常必转失败结果，不能冒泡到 `_executeSell` 外层 catch 绕过冷却/熔断**）。
9. `if (!sellResult.success) return {success:false, reason: sellResult.error || 'live 卖出交易失败'}`。
10. 实收：`bnbUsd = _getBnbUsd()`；`bnbReceived = parseFloat(sellResult.actualReceived)`；非有限或 ≤0 → fallback `signal.price>0 && bnbUsd>0 ? new Decimal(qtySold).mul(signal.price).div(bnbUsd).toNumber() : 0`，log warn `实收 BNB 解析失败，按信号价估算 ${bnbReceived}`；`actualPriceUsd = (qtySold>0 && bnbReceived>0 && bnbUsd>0) ? new Decimal(bnbReceived).mul(bnbUsd).div(qtySold).toNumber() : (signal.price || 0)`。
    - **余额差重读耗尽 quirk（B6）**：`_settleBalanceRead` 耗尽后保留原读取值；卖出谓词 `after > bnbBefore` 若 RPC 滞后读回 `bnbAfter === bnbBefore`，trader 侧公式 `actualBnbReceived = bnbAfter - bnbBefore + gasCost = gasCost (>0)` → `actualReceived` 为正的纯 gas 数 → 引擎 `bnbReceived = gasCost` 且 **不走**信号价估算兜底（只有非有限或 ≤0 才估算），并按 gasCost 记 Trade 实收/PM 盈亏。该 quirk 按 JS 复刻（不修）；买入侧余额差耗尽才落在“估算兜底”路径（见 §5.3）。
11. **记账量** `ledgerQty = sellPct >= 1 ? holdingDec : new Decimal(qtySold)`（全清腿=账面 Decimal 原值精确归零，防 ELON2028 幽灵仓；部分腿=链上请求量）；`await _liveRecordTrade('sell', signal, ledgerQty, actualPriceUsd)`；mark `recordTradeDoneAt`。**DIV-M5-LIVE-003**：`_liveRecordTrade` 不抛；返回 null 也必须继续步骤 12-14 落 Trade、返回成功（链上成功不由记账/对账失败改写，不重卖）。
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

#### 4.8.8 信号行异步落库 / metadata 排队写 / 终态更新（通用写层唯一权威=`abstract-engine-mechanisms.md` §5.6/§5.7；本节仅列 live 执行消费点）

> B2 去重：`_enqueueSignalInsert`/`_queueSignalMetadataWrite`/`_updateSignalStatus`/`_signalRowCache`/写失败语义的精确契约以 abstract §5.6/§5.7 为准，本节不重复算法；仅锁 live 特有消费：`_liveSaveTradeRow` 前 `_awaitSignalRowReadyForTrade`、`_executeBuyLive`/`_executeSellLive` 在信号行异步落库期间不阻塞链上成交但 Trade FK 失败语义见 §4.8.5、交易器 latency metadata 写队列顺序。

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

> 权威归属：**本 spec 为手工队列/手工买卖/锁/HTTP API 的唯一权威**（abstract §8.4 仅为通用摘要，须引用本节）。

- **架构红线**：web 进程绝不直接建 trader/发交易；web 只写 `manual_trade_requests` 行，引擎进程 2s interval（`_runMainLoop` L1779-1783，live/virtual 均跑；guard `if (this._isStopped || (this._isLive && !this._trader)) return`）CAS 抢占后复用引擎执行路径。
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

#### 4.8.10 毕业事件/扫描（live）与外盘接管（引擎边界；算法/状态机/字段权威=external spec §2.7）

> **B1 定案**：外盘 watcher/chain-configs/swap-decoder/pool-discovery/ankr-ws-client/external-trailing-exit 及引擎外盘接线算法唯一权威 = `docs/rust-migration/specs/richer-collector/external-market.md`（M4 `richer-collector`）。本节只列 M5 实现必须对齐的接缝、DIV 与测试锚，不重复判据。

- **`_handleGraduation(info)`（live 分支）**：`FA.noteGraduation(info)`；取 `token = tokenPool.getToken(info.token,'bsc')`；仅 `token && token.status==='bought'`：
  - live：`qty = Number(_getHolding(info.token)?.amount ?? 0)`；先发普通告警 `🚓 持仓代币毕业（需人工处置）`（正文见 external §2.7.3；gang 文案不迁）；**Rust 按 DIV-M4-001**：只要 `qty>0` 且非 gang，**即使 watcher 处于 degraded/未就绪**，也必须先把 token 加入 `_externalManagedTokens`/抑制集/待订阅集（含 `quoteToken/dexPool/platform`），再尝试 `_armExternalMarketWatch`（失败保留接管，等待周期重试）；正常态 JS 为 `if (watcher && qty>0) _armExternalMarketWatch(info.token, {quoteToken: info.quoteToken || info.quote || null, dexPool: info.dexPool || null, platform: token.platform || (info.quote !== undefined ? 'fourmeme' : null)})`（fire-and-forget；异常 log error `毕业挂外盘订阅异常 ...`）。live 不自动走旧内盘毕业卖。
  - virtual：`_emitGraduationSell`（虚拟全清，非本 spec 重点；实现保留）。
- **`_initExternalMarketWatcher`（引擎侧 init）**：按 external §2.7.1：仅 live 且平台含 fourmeme/flap；`cfg = _mergedWsConfig().externalMarket || {}`（顶层浅合并；`cfg.enabled === false` 才关）；`drawdownSellPct` 非法（非有限/≤0/≥100）在 try 外 throw → 引擎初始化失败（不降级）；默认 `enabled:true, drawdownSellPct:25, quoteRateTtlMs:30000, retryIntervalMs:15000, fetchTimeoutMs:8000`（default.json fourmemeWs/flapWs 同值）。
  - **初始化失败两态（DIV-M4-001 accepted-lead）**：JS 构造/start 失败 → `watcher=null`、ERROR+Telegram、不加入 managed（旧内盘卖腿仍可走 PCS 自动卖）；**Rust 安全契约 fail-closed**：保留接管管理器与 degraded 态（`external_market_degraded`/`watcher_unavailable`），绝不让旧内盘卖腿盲卖；恢复持仓钩子/毕业钩子**不得被 `if (watcher)` 跳过**，在恢复/毕业处加入 managed；发 ERROR+Telegram（同类去重）+ 继续每 `retryIntervalMs` 周期重试重建 watcher + arm 全部 managed（含 dexPool/quoteToken 补全，DIV-M4-002）；重建成功清 degraded、置 enabled、记录接管；失败保持抑制+告警去重/节流。日志/状态暴露 `degraded/retryAttempts/retryFailures/lastError`；文案建议见 external §2.7.1.1。**配置非法仍硬 throw 引擎起不来**（不降级）。
- **`_armExternalMarketWatch` / `_disarmExternalMarketWatch` / `_retryExternalMarketWatcher` / `_onExternalMarketPrice` / `_triggerExternalTrailingExitSell`**：**完整状态机/守卫/metadata/日志/告警去重/边界逐条按 external §2.7.4–§2.7.6 与 §2.7.10 实现**（M5 侧不另定义判据）。关键保持：arm 先 add managed 再订阅、失败保留 managed；`retry` 用 Clock（O-22 accepted：`evt.eventTsMs || Clock.now_ms()`；`_trigger` 内 buyPrice/holdDuration 按 JS `Clock.now_ms()` 注入对拍见 external EOQ-14）；trailing 的 `state.quoteToken` 只写 trailing state/metadata，**不作为 PCS 路由来源**（§4.8.6；external §2.7.8）。
- **内盘卖腿抑制点（全部 7 处；均带 `_isLive && _externalManagedTokens.has(lc(token))`，非 live 恒不拦；列表权威 external §2.7.7）**：
  1) `_scanBurstCooldown` 跳过；2) `_scanStalledSellLegs` 跳过；3) `_scanHoldingsStopLoss` 跳过（扫描兜底/毕业重试）；4) `_evaluateSellPath` 入口返回 `{success:false, reason:'外盘回撤策略接管中（原自动卖腿抑制）'}`；5) `_reconfirmAndSell` 入口同款；6) `_emitSellSignal` 接管闸（仅放行 `strategy?.id === 'externalTrailingExit'`）；7) `_executeSell` 全清成功分支 `_disarmExternalMarketWatch` 退订。**手动卖直调 `_executeSell` 不受接管闸**。
- **毕业票 PCS 路由 / `_ensurePcsTrader`（M5 执行细则 + external §2.7.8 交界）**：`_liveGraduatedInfo(t)`（§4.8.3 恢复与 §4.8.6 卖出共用）形状/DB 补全规则/**DIV-M4-002**（FA `st.graduated===true` 恒保持 `graduated=true`、`quoteToken` 按 DB payload 补全、DB 错/空按 JS 原路径）**逐条按 external §2.7.3/§2.7.8**，本处不重复；PCS options 的 `quoteAddress/quoteToken` 唯一来源=`gradInfo.quoteToken`（非 trailing state，§4.8.6）。`_ensurePcsTrader`：懒加载单例；`createTrader('pancakeswap-v2', rpcUrl ? {network:{rpcUrl}} : {})`（rpcUrl 取主 trader `network.rpcUrl`）→ `setLogger(logger, experimentId)`（避免构造期 `this.log` 事故）→ `await setWallet(this._trader.wallet.privateKey)` → `await shareSignerFrom(this._trader)`（**nonce 红线：共享 wallet/signer，同地址单一 nonce 源**）→ info `PCS V2 trader 就绪（毕业票外盘卖）: ${addr}`（module=`GraduatedPcs`）。`PancakeSwapV2Trader` 侧实现见 §4.6。
- **stop/清理**：按 external §2.7.9：先停 intervals（含 externalMarketRetry）→ 停采集（eventWriter→senderResolver→collectors 红线）→ `try watcher.stop() catch error log` → 置 null/false → 清空 managed/trailing/watchInfo/alerted；不显式清 `_externalWatchPending`；Rust DIV-M4-001 同时清 degraded/retry 状态。
- **测试锚**：M4 侧全部 external 测试/fixture 见 external §7.4/§10；M5 接缝侧：`_test_external_trailing_exit`（引擎回调/接管/抑制/失败保留/重试，8 组）、Rust bridge 测试 `em_wiring_*`（external §2.7.3 列出的 DIV-M4-002 用例）、`em_wiring_init_failure_degraded_div_001`、`em_wiring_pcs_quote_from_grad_info_not_trailing_state`、`em_wiring_restore_db_completion_div_002`、`em_wiring_general_live_graduated_info_fa_true_db_empty`。

### 4.9 外盘行情纯模块（不重复定义）

> **已删除原 §4.9 的 chain-configs / swap-decoder / pool-discovery / ankr-ws-client / external-market-watcher / external-trailing-exit 规格与 §8.1 external/ 切片、§5.2 外盘算法、§8.4 外盘 fixture、§9.1 external 测试**——这些内容的唯一权威是 `docs/rust-migration/specs/richer-collector/external-market.md`（M4 `richer-collector`，crate `richer-collector`，ledger `collector.external-market`）。本 spec 只约定：
> - `richer-engine` 可依赖 `richer-collector`（external §8.3 依赖边）；M5 只消费 watcher trait 与 `evaluate_external_trailing_exit`（external §2.5/§2.6）。
> - 外盘 Decimal 20/60 精度实现、fixture、测试名、依赖审批与 EOQ/DIV-M4 状态一律以 external 为准（external §8.4/§9/§10/§13）；本 spec 不登记重复条目。

### 4.10 其它 live 支撑模块

#### 4.10.1 实例锁（live 入口调用契约；类定义/文案/自愈算法唯一权威=`abstract-engine-mechanisms.md` §9.6）

- 通用定义（锁路径 `path.join(os.tmpdir(),'richer-js-exp-'+experimentId+'.lock')`、`acquireExperimentLock/releaseExperimentLock/lockDeniedMessage`、PID/cmdline 核验、`unknown-alive` fail-closed、stale 自愈）见 abstract §9.6；本 spec 不重复算法。
- live 调用契约：
  - `main.js start-experiment` 在**任何 DB 状态改动之前**调用 `acquireExperimentLock(experimentId)`；失败打印 `lockDeniedMessage(result)` 并 `process.exit(1)`，不改实验状态；`--force` 不绕过锁；不自动杀旧进程。
  - `main.js` 正常/异常停止：SIGINT/SIGTERM → `await engine.stop()`（先 flush/停采集）→ `releaseExperimentLock(experimentId)` → `updateStatus('stopped')`；stop 抛错时仍尽力释放锁（release 失败/stale 留待下次自愈）。
  - `run-engine.js` 拒 live；virtual 入口持有到 SIGINT/SIGTERM，backtest 跑完释放（abstract §2.4）。
- 测试锚：**`test/_test_experiment_instance_lock.cjs`（本次实测 19 passed / 0 failed，exit 0）** 已是 lock oracle（抢锁/held/unknown-alive/stale 三型/3 轮失败/释放/文案）；Rust `lock.rs::tests` 对齐（文件锁 `create_new`、ProcessProbe/临时目录注入、零真实进程 kill；路径归 abstract §15.1）。O-9 的“无现成单测”已闭合。

#### 4.10.2 `CryptoUtils`（`src/utils/CryptoUtils.js` L1-155）

- `constructor`：`encryptionKey = process.env.ENCRYPTION_KEY || generateKey()`；`generateKey()` 生成 32 random bytes base64 + console.warn 两行（`⚠️ 未设置ENCRYPTION_KEY环境变量，已生成临时密钥` / `🔑 请在.env文件中设置 ENCRYPTION_KEY`）；`algorithm='aes-256-cbc'`；`ivLength=16`；`saltLength=16`；`require('dotenv').config({path:'../../config/.env'})`（相对模块文件路径解析；若进程启动 CWD 不同或 main 未加载 `./config/.env`，dotenv 可能读不到本仓库配置——**风险留档**；且无 `ENCRYPTION_KEY` 时每次进程生成随机临时密钥 → 进程重启后既有密文不可解（executor auth_token / wallet.privateKey 解不开）；生产必须固定 env，Rust 契约 `WalletDecryptor` 从注入 `EnvConfig` 读 key，**缺少 key 时对密文解密必须失败（decrypt 对外恒抛 `数据解密失败`，调用方再加 `执行器私钥解密失败...`/`钱包私钥解密失败...` 前缀包装），不得静默用临时 key 生成可写密文/伪成功**；若需兼容 JS 加密端仅用固定 key fixture）。
- `_deriveKey(salt)`：`crypto.scryptSync(this.encryptionKey, salt, 32)`（Node scrypt 默认参数；salt 为 Buffer 或 string）。
- `encrypt(text)`：`!text` → 原样返回；随机 salt(16)/iv(16)；`cipher=createCipheriv('aes-256-cbc', key, iv)`；`encrypted = hex(cipher.update(text,'utf8','hex') + cipher.final('hex'))`；`result = saltHex + ':' + ivHex + ':' + encryptedHex`；返回 `Buffer.from(result).toString('base64')`；异常 log error `加密失败:` 并 throw `数据加密失败`。
- `decrypt(encryptedText)`：`!encryptedText` → 原样返回；`combined = Buffer.from(encryptedText,'base64').toString('utf8')`；按 `:` split；3 段 → `[salt,ivHex,encrypted]`，salt 为 hex buffer；2 段（旧格式）→ `[ivHex,encrypted]`，salt 固定字符串 `'salt'`；其它 → 内层 throw `无效的加密数据格式`（**被外层 catch 捕获后对外统一 throw `数据解密失败`**；内层 log error 保留原始 `解密失败: 无效的加密数据格式`）；`key = _deriveKey(salt)`；`decipher=createDecipheriv(..., ivBuf)`；`update+final utf8`；返回明文；外层 catch log error `解密失败:` 并 **throw `数据解密失败`（对外恒此文案，不泄露格式/密钥细节；fixture 断言坏格式 2/3 段外与 `a:b:c:d`/`zz:zz:zz` 最终 message 均为 `数据解密失败`）**。
- `encryptConfig(config)` / `decryptConfig(config)`：钱包对象字段 `privateKey` 加解密（在 `wallet.privateKeyEncrypted` 标记时；解密后删标记）；私钥加解密失败 throw `私钥解密失败，请检查ENCRYPTION_KEY配置`。
- 兼容性：新格式 salt=16 hex；旧格式 salt='salt'（字符串转 Buffer 的 UTF-8 字节）必须实现与 Node `crypto.scryptSync` 默认参数（N=16384,r=8,p=1,maxmem=32MB）逐字节一致的派生（Rust 需验证 scrypt 库参数与 `Buffer.from(salt,'hex')` vs `'salt'` 字符串处理）。测试向量：以固定 `ENCRYPTION_KEY` 对固定明文加密/解密（含旧格式手工构造）须完全一致（fixture 捕获 Node 输出）。

#### 4.10.3 执行器服务/API（`ExecutorService.js` + `executors.routes.js` + `/api/live-wallets`）

- `SAFE_COLUMNS = 'id, name, address, blockchain, reserve_native, created_at, updated_at'`（**任何查询/响应不含 auth_token**）。
- `isEvmPlainPrivateKey(token)`：`typeof token==='string' && token.startsWith('0x') && token.length===66`（**只判前缀 `0x`+长度 66，不校验 hex 字符集**；`0x`+64 任意字符也会被嗅探加密）。**O-12 已裁定 accepted parity：逐位复刻宽松嗅探**；安全加固另立任务（不擅自收紧）。测试 `fixture eng-live-crypto-vectors-*.json` 覆盖 `0x`+非 hex 66 字符被嗅探加密。
- `ExecutorService.create({name,address,auth_token,reserve_native})`：缺任一 → error.status=400 `name, address, auth_token 为必填项`；`encrypted = isEvmPlainPrivateKey(auth_token) ? new CryptoUtils().encrypt(auth_token) : auth_token`；insert `{name,address,auth_token:encrypted,blockchain:'bsc',reserve_native: reserve_native ?? 0.01}` `.select(SAFE_COLUMNS).single()`；23505 → status 400 `该地址已存在执行器: ${address}`；返回行。
- `list()`：order `created_at` desc；错误 throw。`getById(id)`：single；PGRST116 → null；错误 throw。
- `update(id, updates)`：只 patch 提供字段（name/address/reserve_native/auth_token 真值嗅探加密）；空 patch → status 400 `无可更新字段`；`updated_at=ISO`；update `.eq('id',id).select(SAFE_COLUMNS).single()`；23505 → 400 `该地址已存在执行器: ${updates.address}`；PGRST116 → 404 `执行器不存在: ${id}`。
- `remove(id)`：查 `experiments.select('id, experiment_name, config').eq('trading_mode','live')`；linked = `e.config?.wallet?.executorId === id`；linked 非空 → status 400 `该执行器关联了 ${n} 个 live 实验，请先解除关联（实验: ${names.join(', ')}）` + `err.linked=[{id,name}]`；否则 `delete().eq('id',id)`；返回 true。
- 路由校验（`executors.routes.js`）：GET `/` `{success:true,data}`；GET `/:id` 404 `{success:false,error:'执行器不存在'}`；POST（L57-82）：`name` 须 truthy 且 trim 非空（400 `name 必填`）；address 必填且 `/^0x[0-9a-fA-F]{40}$/`（400 `address 必须是 EVM 地址（0x + 40 hex）`）；auth_token 须 truthy string（400 `auth_token 必填（明文私钥或密文）`）；reserve_native 非 null 时 `Number(...)>=0`（400 `reserve_native 必须为非负数（BNB）`）；201。**PUT（L89-108）校验收窄（B6）**：**不校验 name 必填、不校验 auth_token 必填 string**；仅当 `address != null` 时校验正则（400 同上）、仅当 `reserve_native != null` 时校验非负（400 同上）；构造 `{name: name != null ? String(name).trim() : undefined, address: address != null ? String(address).trim() : undefined, auth_token: auth_token || undefined, reserve_native: reserve_native != null ? Number(reserve_native) : undefined}`——`auth_token` 缺省/空串（falsy）不修改；`name` 传空串/空白不被路由拒（trim 后 `''` 提供给 service，若唯一 patch 则 service `无可更新字段` 之外的路径可能写空串——按现状复刻）。DELETE `{success:true}`；错误 `fail` 取 `err.status || 500`，透传 `linked`。
- `GET /api/live-wallets`（`web-server.js L609-634`）：`experimentFactory.list({tradingMode:'live', limit:200})`；遍历：`wallet=exp.config?.wallet`；`!wallet?.address || wallet?.executorId` skip；lower 去重（保留最新实验，list 倒序）；输出 `{experimentId, experimentName: exp.experimentName || exp.config?.name || exp.id, address, source: wallet.privateKey ? 'eoa' : 'baw'}`；**不返回私钥/密文**；错误 500。

#### 4.10.4 Telegram 告警 / `TelegramNotifier` / `ExperimentEventService`（B8 清单；r3 按源码逐项校正 K6/K7）

**`AbstractTradingEngine._initializeTelegramNotifier`（Abstract L369-384）与 `_notifyLiveAlert`（FourMeme L1551-1560）**

- 初始化仅 `this._mode === TradingMode.LIVE && baseConfig.telegram.liveAlerts.enabled === true`（Abstract L370-373 读 `config/default.json` 的 `telegram.liveAlerts`，实验 config 不可覆盖；基线该段 `enabled:true`，**O-13 裁定：以基线配置为准（true），live-ops 核对 182 主树重复值**）。构造 `new TelegramNotifier({ enabled: true })`（L375）；`this._telegramNotifier.setDbManager(dbManager)`（L376）；若 `notifier.enabled` → `this._logger.info('Telegram 通知已启用')`（L378-379，源码单参形式）；否则 `this._logger.warn('Telegram', 'telegram.liveAlerts.enabled=true 但缺少凭证 env（TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID），live 告警不可达')`（L380-383，两参形式）；构造函数缺凭证已 `console.warn` 一次，**不 throw**。
- `_notifyLiveAlert(title, message)`（FourMeme L1551-1560）：先 `this.logger.error(this._experimentId, 'LiveAlert', \`${title} | ${message}\`)`（**即使无 Telegram 也必打 error 日志**）；若 `this._telegramNotifier` 存在 `try await sendMessage(\`⚠️ [${this._experimentId}] ${title}\n${message}\`)`；catch → `this.logger.warn(this._experimentId, 'LiveAlert', \`Telegram 推送失败: ${error.message}\`)`；告警通道 best-effort 不阻断交易流。调用点：卖出熔断、外部处置仓位、买入熔断、粉尘残仓清理、毕业持仓、外盘 watcher 初始化/订阅失败、gang 毕业人工处置（不迁）等。
- fixture 注意：`_initializeTelegramNotifier` 日志调用形状按源码（`info` 单参 / `warn` 两参），`_notifyLiveAlert` error/warn 为三参规范形状；fixture 观察字段按此断言（不要求改生产代码）。

**`src/services/TelegramNotifier.js`（568 行；`AbstractTradingEngine.js:14` 引用；迁移契约，live 告警消费 + 兼容通知 API；K6 逐项源码校正）**

- **路径/模块**：`src/services/TelegramNotifier.js`（**不是** `src/trading-engine/core/TelegramNotifier.js`）；`AbstractTradingEngine.js:14` `require('../../services/TelegramNotifier')`。无 `_logger` 字段（内部直接用 `console.log/error/warn`）。
- **构造/配置**（L11-36；源码逐字）：
  - `constructor(config={})`：`this.botToken = config.botToken || process.env.TELEGRAM_BOT_TOKEN || null`；`this.channelId = config.channelId || config.chatId || process.env.TELEGRAM_CHAT_ID || null`。
  - `this.enabled = (config.enabled === true) && !!(this.botToken && this.channelId)`（**必须严格 `=== true`**；默认 `config={}` 且 env 齐全时 `enabled=false`；传入 `config.enabled !== true` 一律 false）。
  - `this._warnedNoCreds = false`；仅当 `config.enabled === true && !(this.botToken && this.channelId)` → `console.warn('[TelegramNotifier] 已启用通知但缺少 TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID 环境变量——通知静默禁用')` 且 `_warnedNoCreds=true`（L19-22）；不 throw。
  - `apiUrl`：`(!this.botToken || !this.channelId) ? 'https://api.telegram.org/bot<missing-credentials>' : \`https://api.telegram.org/bot${this.botToken}\``（L23-28）。
  - `this.gmgnBaseUrl = 'https://gmgn.ai'`；`this.webBaseUrl = config.webBaseUrl || 'http://localhost:3010'`；`this.dbManager = null`（L31-35）。`setDbManager(dbManager)` 写 `this.dbManager = dbManager`（L41-43，**字段名 `dbManager`**）。
- **发送原语**（L331-385）：
  - `sendMessage(message)`：`if (!this.enabled || !this.botToken || !this.channelId) return null;`（**disabled 返回 null，不 throw、零 HTTP**）；`POST ${this.apiUrl}/sendMessage`，payload `{chat_id: this.channelId, text: message, parse_mode:'Markdown', disable_web_page_preview:true}`；HTTP 非 2xx → `throw new Error(\`Telegram API error: ${response.status} - ${errorData.description || response.statusText}\`)`（`errorData` 取自 `response.json().catch(()=>({}))`）；body `!data.ok` → `throw new Error(\`Telegram API error: ${data.description || 'Unknown error'}\`)`；成功返回 `data.result`。
  - `sleep(ms)`：`new Promise(resolve => setTimeout(resolve, ms))`（需注入 TimerScheduler）。
  - `sendWithRetry(message, maxRetries=3)`（L331-346）：`let lastError; for (let attempt = 1; attempt <= maxRetries; attempt++) { try { return await this.sendMessage(message); } catch (error) { lastError = error; if (attempt < maxRetries) { const delay = Math.pow(2, attempt) * 1000; await this.sleep(delay); } } } throw lastError;` → 3 次尝试仅 **2 次 sleep：attempt=1→2s、attempt=2→4s**（**无 1s**）；耗尽后 `throw lastError`。
  - `sendStatsNotification(experimentId, experimentName, stats, mode)`（4 参，L492-502）：`if (!this.enabled) return;` try `formatStatsMessage(experimentId, experimentName, stats, mode)` + `sendWithRetry` + console.log；catch console.error 吞错。`formatStatsMessage(experimentId, experimentName, stats, mode)`（L507-542）：`mode==='live' ? '🔴' : mode==='backtest' ? '📊' : '🟢'` / `'实盘'|'回测'|'虚拟'`；`displayName = experimentName || \`实验 ${experimentId ? experimentId.substring(0,8) : ''}\``；`calculatedAt = stats.calculatedAt || new Date().toISOString()`（墙钟需 Clock 注入）；链接 `${this.webBaseUrl}/experiment/${experimentId}`。
  - `testConnection()`（L547-565）：**不调用 `getMe`**；构造固定测试消息后 `await this.sendMessage(testMessage)`；成功 `console.log('📱 Telegram 连接测试成功')` 并 **`return true`**；catch `console.error('📱 Telegram 连接测试失败:', error.message)` 后 **`throw error`**（不返回 false）。
- **通知业务方法**：
  - `sendSignalNotification(signal, experimentInfo)`（L50-80，**恰 2 参，无 `experimentInfo` 默认值、无 `type` 参数**）：`if (!this.enabled) return;` try：`tokenInfo = await this.getTokenDiscoveryInfo(signal.token_address, signal.experiment_id)`；**按 `signal.action === 'buy'` 分流**（否则 sell）：buy → `narrativeInfo = await getNarrativeInfo(signal.token_address)`、`buySignalIndex = await _getBuySignalIndex(signal)`、`formatBuySignalMessage(signal, tokenInfo, narrativeInfo, experimentInfo, buySignalIndex)`；sell → `formatSellSignalMessage(signal, tokenInfo, experimentInfo)`；`await sendWithRetry(message)`；成功 `console.log(\`📱 Telegram通知发送成功: ${signal.token_symbol} ${signal.action}\`)`；catch `console.error(\`📱 Telegram通知发送失败:\`, error.message)` 吞掉不抛。
  - `formatBuySignalMessage(signal, tokenInfo, narrativeInfo, experimentInfo, buySignalIndex)`（L107）/ `formatSellSignalMessage(signal, tokenInfo, experimentInfo)`（L206）：格式化（symbol/地址/价格/市值/理由/GMGN URL/时间；买卖字段不同）；纯函数化测试 fixture（Markdown 转义/缺字段）。
  - `getTokenDiscoveryInfo(tokenAddress, experimentId)`（L267，async）/ `getNarrativeInfo(tokenAddress)`（L300，async；无 `dbManager` 返回 null；动态 `import('../narrative/analyzer/NarrativeAnalyzer.mjs')` → 不迁叙事；Rust 保留接口但叙事信息测试注入/默认 null）。
  - `_getBuySignalIndex(signal)`（L86-102）：`if (!this.dbManager) return null;` `strategy_signals.select('*',{count:'exact',head:true}).eq('token_address',signal.token_address).eq('experiment_id',signal.experiment_id).eq('action','buy').lte('created_at',signal.created_at)`；error 或 count==null → null；catch → null（不阻断发送）。查询用 `signal.token_address / signal.experiment_id / signal.created_at`。
  - 纯工具：`buildGMGNUrl(token, chain)`（L390-393，**参数顺序 `(token, chain)`**；调用 `this.buildGMGNUrl(signal.token_address, signal.chain)`）→ `${this.gmgnBaseUrl}/${this.getGMGNChainName(chain)}/token/${token}`；`getGMGNChainName(chain)`（L398-413，`chain.toLowerCase()` 映射 bsc/binance-smart-chain/eth/ethereum/solana/sol/base/flap/gang/bankr→对应；未知/非法默认 `'bsc'`）；`shortenAddress(addr)`（L418-421：`!address || address.length < 16` 原样，否则前 6 + `...` + 后 4）；`formatNumber(num, maxDecimals=2)`（L426-450：null/undefined/NaN→`'N/A'`，0→`'0'`，≥1e9/1e6/1e3 用 B/M/K，<1e-6 `toExponential(2)`，<0.01 `toFixed(8)`，否则 `toFixed(maxDecimals)`）；`formatPercent(value)`（L455-461：null/undefined/NaN→`'N/A'`，`+`/`-` + `toFixed(1)%`）；`formatDate(date)`（L466-476：Date 或 new Date；`YYYY-MM-DD HH:mm:ss` 本地时区字段）；`sleep(ms)`。
- **迁移口径**：live 告警 `_notifyLiveAlert` 强制迁（disabled 时 `sendMessage` 返回 null 零 HTTP，但 logger.error 照打）；`TelegramNotifier` 对外路径/构造字段/严格 enabled/disabled 返回 null/重试退避 2s·4s/无 type 分流/`buildGMGNUrl(token,chain)`/4 参 stats/testConnection true-or-throw 按上述源码契约迁移；测试用 fake HTTP/AlertSink + 注入 Clock/TimerScheduler 记录 payload 与重试序列（不真发 Telegram）；`sendSignalNotification` 非 live 调用由通用通知面保留（若 M6 未接线也须保留 API 契约不删）；fixture `eng-live-telegram-events-*.json` 的 expected 按本节源码契约重录（旧平面名 `telegram_events.json` 的「1s/2s/4s」「`getMe`」等错误期望作废）。

**`src/web/services/ExperimentEventService.js`（183 行；事件写库契约；K7 逐项源码校正）**

- **构造**（L11-16）：`this._supabase = null`；`this._webBaseUrl = process.env.WEB_BASE_URL || 'http://localhost:3010'`；`this._gmgnBaseUrl = 'https://gmgn.ai'`；`this._logger = new Logger({ dir: './logs', experimentId: 'event-service' })`；`_getSupabase()`（L21-26）懒取 `dbManager.getClient()`（service key）。
- **`createEvent(signal, experimentInfo)`**（L33-79；**恰 2 参、`experimentInfo` 无默认值、无 `return`（返回恒 `undefined`）、不链 `.select()`**）：
  - `metadata = signal.metadata || {}`；`tf = metadata.trendFactors || {}`；`rf = metadata.regularFactors || {}`；`action = signal.action || 'unknown'`；`executed = signal.executed === true`。
  - `action === 'buy'` → `buySignalIndex = await _getBuySignalIndex(signal)` → `_buildBuyEventData(...)`；否则 `_buildSellEventData(...)`；得到 `summary` / `details`。
  - 插入 `experiment_events` 列（L60-71，**列名按源码**）：`experiment_id: experimentInfo.id`、**`experiment_name: experimentInfo.name || null`**、**`experiment_mode: experimentInfo.mode || null`**、`token_address: signal.token_address`、`token_symbol: signal.token_symbol || null`、`action`、`executed`、`chain: signal.chain || (experimentInfo.blockchain !== 'all' ? experimentInfo.blockchain : 'bsc') || 'bsc'`、`summary`、`details`。**`experimentInfo.id/.name/.mode/.blockchain` 被直接访问**——`experimentInfo` 缺失/无 `id` 时抛错进 catch（`创建事件异常` 吞掉、不插入）。
  - 错误处理：insert 返回 `error` → `_logger.error('EventService', '写入事件失败', { error: error.message })`；外层 catch → `_logger.error('EventService', '创建事件异常', { error: err.message })`；**一切异常吞掉不抛/不阻断交易**；函数恒返回 `undefined`。
- **`_buildBuyEventData(signal, metadata, tf, rf, buySignalIndex, experimentInfo)`**（L85-109）：
  - `fdv = rf.fdv ?? tf.fdv ?? null`（`metadata.regularFactors.fdv ?? metadata.trendFactors.fdv ?? null`）。
  - `summary = {}`：`if (buySignalIndex != null) summary.signalIndex = buySignalIndex`；`if (fdv != null) summary.marketCap = fdv`；`if (tf.earlyReturn != null) summary.earlyReturn = tf.earlyReturn`（**逐键仅非 null 才写**）。
  - `details = {}`：仅 `if (!signal.executed)`：`pr = metadata.preBuyCheckResult || {}`；`executionReason = metadata.execution_reason || signal.execution_reason || pr.reason || pr.checkReason || null`；**非空才写** `details.executionReason`；随后恒写 `details.gmgnUrl = _buildGMGNUrl(signal.token_address, signal.chain)`；`expId = signal.experiment_id || metadata.experiment_id || experimentInfo.id`；`details.signalsUrl = \`${this._webBaseUrl}/experiment/${expId}/signals#token=${signal.token_address}\``。
- **`_buildSellEventData(signal, metadata, tf, rf, experimentInfo)`**（L115-143）：
  - `fdv = rf.fdv ?? tf.fdv ?? null`；`summary = {}`：`if (fdv != null) summary.marketCap`；`if (tf.profitPercent != null) summary.profitPercent`；`if (tf.earlyReturn != null) summary.earlyReturn`；`if (tf.holdDuration != null) summary.holdDuration`；`if (metadata.cards) summary.cards = metadata.cards === 'all' ? 'all' : metadata.cards`（truthy 才写）。
  - `details = {}`：`if (tf.buyPrice != null) details.buyPrice`；**`if (tf.currentPrice != null) details.sellPrice = tf.currentPrice`**（**无 `currentPrice` 双键**）；`if (tf.highestPrice != null) details.highestPrice`；`if (tf.drawdownFromHighest != null) details.drawdownFromHighest`；仅 `if (!signal.executed)`：`executionReason = metadata.execution_reason || null`，非空才写 `details.executionReason`；恒写 `details.gmgnUrl` 与 `details.signalsUrl`（同 buy 公式）。
- **`_getBuySignalIndex(signal)`**（L149-164）：`strategy_signals.select('*',{count:'exact',head:true}).eq('token_address',signal.token_address).eq('experiment_id',signal.experiment_id).eq('action','buy').lte('created_at',signal.created_at)`；`error || count == null` → null；catch → null。
- **`_buildGMGNUrl(token, chain)`**（L170-180，私有）：`chainMapping` 同 Telegram（含 `flap/gang/bankr→bsc`；`(chain||'bsc').toLowerCase()` 未知默认 bsc）→ `${this._gmgnBaseUrl}/${chainName}/token/${token}`。
- **迁移口径**：事件写入行为/列名/字段形状按本契约（`experiment_name`/`experiment_mode` 不是 `name`/`mode`；`createEvent` 返回 undefined；`experimentInfo` 必填；`sellPrice=tf.currentPrice`；`executionReason` 仅 `!executed` 且非空才写）；HTTP API/页面读事件归 M6；引擎调用点不因事件写失败而失败；测试用 fake EventSink/内存表断言 buy/sell 两种 shape、URL、executed 字段与异常吞掉；`experiment_events` 为保留面（不属停用服务）；Observation 观察信号走 §4.10.6.1 独立契约；fixture `eng-live-telegram-events-*.json` 含 EventService cases 按本节重录。

#### 4.10.5 FA preFilter 实时平移（`_initializeDataSources` L918-970；`_test_live_prefilter_parity` + `_test_fa_prefilter`）

- 条件：`this._mergedWsConfig().faPreFilter !== false`（缺省开；显式 false 关）。
- 用 `ConditionEvaluator.extractBuyRangeFromCondition(s.condition)`（**AST 直传**；`String(s.condition)` 是 `[object Object]` 会让提取恒 null！e50 事故）收集所有 `action==='buy'` 腿的 age 区间（单位分钟）；`factorAggregator.setPreFilter(ranges.length>0 ? ranges : null)`；有区间 log `FA preFilter 已启用（默认开，fourmemeWs.faPreFilter=false 可关）：${n} 个买腿区间并集 ... | ...`；无区间 log `FA preFilter 开启但无可提取 age 区间的买腿（OR 结构/无 age 子句）→ 不过滤`。
- 语义：出窗且未持仓 token 的 `_buildFactorMap` 返回 null → `processTick/applyWalletTick` 尾部不 emit factorsUpdated（不触发买腿/TPA per-tick）；持仓豁免（FA `_positions.size===0` 门保证）；`_runBuyEvaluation` 独立全量重建零影响；live 不调 `shouldSkipTickBuild`。对拍 A/B 两臂 `preFilterSkipped` 须相同（红线 14）。
- 测试锚：**`test/_test_fa_prefilter.cjs`（本次实测 40 passed / 0 failed，exit 0）** + `_test_live_prefilter_parity`（24 passed）；Rust `fa_prefilter`/引擎接线测试覆盖 AST 提取并集、空区间不过滤、false 开关、持仓豁免与 A/B 计数。

#### 4.10.6 默认关服务（契约与 Gate 0 判定；Observation 为例外）

> **Gate 0 判定（B4 定案）**：`GmgnPreBuyService` / `GmgnEntryCheckService` / `AccountHealthMonitor` / `GmgnWalletStatsService` / `OnlineProfileBuilder` 均**不迁**；缺段/`enabled:false` → 零构造/零调用/零 metadata 键/零 FA 写入（**不是 no-op，不构造 stub、不静默跳过**）；**仅实验自有键显式 `enabled:true` → Gate 0 fail-fast 拒启**（读实验自有键，不读 `_mergedWsConfig()` base 合并；E7/E8 唯一权威与文案/错误码/顺序见 abstract §3.6.1-§3.6.4；`gmgnWalletStats` 已入 E8；错误码 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`）。**唯一例外 = `ObservationSignalService`（Lead B3 裁定）**：默认关、**在范围内迁移契约**、显式启用**不得 fail-fast**（构造/init 失败由引擎 catch 后仅告警禁用、交易照跑）——契约见 §4.10.6.1；abstract r5 的 E8 服务集已剔除 `observationSignals`（零调用矩阵例外/OQ-M5-1 已修订；§0.4）。

##### `GmgnPreBuyService`（`core/GmgnPreBuyService.js`，默认关；Gate 0 E8 不迁）
- 配置 `fourmemeWs/flapWs.gmgnPreBuy`：`{enabled:false, timeoutMs:3000, perTokenTtlMs:5000, failCooldownMs:10000, saveRaw:true}`（default.json L181-190；JS `enabled === true` 才构造）。
- JS 接口参考（Rust 不实现）：`extractGmgnPreBuySummary(info)` 纯函数（返回摘要结构：`visitingCount, holderCount, priceUsd, marketCapUsd, hotLevel, liquidity, imageDupCount, launchpad, launchpadStatus, launchpadProgress, walletTags{topWallets,bundlerWallets,bundlerRatio(round1(bundler/top*100)),sniperWallets,freshWallets,smartWallets,whaleWallets,renownedWallets,ratTraderWallets,creatorWallets}（10 键）, stat{15 键}, dev{7 键：creatorAddress,creatorTokenStatus,creatorOpenCount,issuerTokenCount,twitterDelPostTokenCount,fundFrom,top10HolderRate}, link{3 键}`；info 非空对象才返，否则 null；数值提取 `_num` 非法→null；`_str` 空→null；marketCapUsd 优先 `price*circulating_supply`（circ>0）否则 `market_cap`）；`computePreBuyAttention(visitingCount,buyContext)`（vc null/非有限→null；context 非对象→null；wallets/volume 有限>0 否则 0；vc>0 否则 0；返回 `{buyWallets,buyVolumeBnb, visitorsPerBuyer: wallets>0?round1(vc/wallets):vc, visitorsPerBuyBnb: volume>0?round1(vc/volume):vc}`）；`GmgnPreBuyService(config,logger)`：`fetchPreBuy(tokenAddress,chain='bsc',buyContext=null)`（key=`${chain}:${lower}`；成功缓存 TTL；失败冷却；inflight join；`_fetch` 无 `GMGN_API_KEY` → `_failResult('no_api_key',...)`；`Promise.race(req, timeoutMs)`；超时 `status:'timeout'`, `failReason:'timeout(3000ms)'`；无摘要→`not_indexed`；异常→`error`；**任何失败 `passed:true` fail-open**；`_withContext` 仅 status ok 且有 summary 时算 attention；`_failResult` 结构 `{status,passed:true,reason:null,failReason,fetchedAt,durationMs,fromCache:false,summary:null,attention:null,raw:null}`）；`destroy()` 清 Map。
- JS 引擎挂点（参考，Rust 不实现）：全部买前拦截放行、确认要买入、`processSignal` 之前同步 await 一次 `fetchPreBuy(token.token, token.chain||'bsc', {buyWallets: factorResults?.buyWallets ?? 0, buyVolumeBnb: factorResults?.buyVolumeBnb ?? 0})`；异常兜底 `gmgnPreBuyInfo={status:'error',passed:true,reason:null,failReason:\`error: ${msg}\`,...}`；结果排队写 signal metadata `gmgnPreBuy`（`_queueSignalMetadataWrite(signalId,{gmgnPreBuy:gmgnPreBuyInfo})` 或与 preBuyCheck 留痕合并写）；日志 ok 行 `👁️ 买前 GMGN 快照 | ... vc= holders= bundler= smart= whale= kol= ...ms(cache)` / 失败 warn `⚠️ 买前 GMGN 未取到（fail-open 放行）| ... status= ...`；BacktestEngine 零接线；`stop()` `destroy()`。不产生 FA 因子键。
- **Rust Gate 0 契约（E8）**：不实现服务/API 调用/日志/metadata 写入；缺段或 `enabled:false` → 零调用、metadata 无 `gmgnPreBuy` 键；**实验自有键 `fourmemeWs/flapWs.gmgnPreBuy.enabled === true`（或根级 own key）→ 启动 fail-fast 拒启**（错误码/文案/聚合顺序按 abstract §3.6.3 E8；不回落无观测/不 no-op）。对拍默认关路径：零调用 spy + metadata 无键；反例：enabled:true 拒启 fixture。

##### `GmgnEntryCheckService`（默认关；Gate 0 E8 不迁）
- 配置 `gmgnEntryCheck {enabled:false, holdSec:180, scanIntervalSec:10, retryIntervalSec:30, timeoutMs:8000, failCooldownMs:60000}`（default.json L242-251）。
- JS 接口参考（Rust 不实现）：`checkEntry(tokenAddress, chain='bsc')`：key `${chain}:${lower}`；失败冷却（`_fails`）内返回 unknown；inflight join；`_fetch` 无 key→unknown('no_api_key')；`GMGNTokenAPI.getTokenInfo` 异常→unknown(`error: ...`)；`_classify(info)`: `!info`→unknown('not_indexed')；`!info.wallet_tags_stat` 或非对象→unknown('tags_missing')；`smart=tags.smart_wallets, whale=tags.whale_wallets, renowned=tags.renowned_wallets` 任一非有限 number→unknown('tags_malformed')；`entered = smart+whale+renowned > 0`；返回 `{state: entered?'entered':'none', smartWallets,whaleWallets,renownedWallets, topWallets:_num(tags.top_wallets), checkedAt, durationMs, fromCache:false, failReason:null}`；unknown 结果写失败冷却；确定结果清冷却；`destroy()` 清 Map。**任何失败 `state:'unknown'` fail-open，不投影**。
- JS 引擎接线（参考，Rust 不实现）：`enabled===true` 才构造 service/states；买成点 `_recordGmgnEntryBuyObs(signalId, tokenAddress)` fire-and-forget（仅 `signalId && tokenAddress`）写 signal metadata `gmgnEntryObs{state,smartWallets,whaleWallets,renownedWallets,topWallets,checkedAt,...(failReason?{failReason}:{})}`（含 unknown；**无 `gmgnEntry` 键——默认关零写入**）；10s interval `_gmgnEntryScan` 遍历持仓：跳过 done、距上次 < retryIntervalMs、买/卖执行中、非 bought、`buildFactorMap(addr,now)` null、`realHoldDuration*1000 < holdSec`；到点调 checkEntry；回调竞态防线 `_gmgnEntryStates.get(addr)!==st` 丢弃；unknown 不投影留待重试；entered/none 写 `st.done=true; checkedAt` 并 `FourMemeFactorAggregator.setGmgnEntryFactors(addr,{state,smartWallets,whaleWallets,renownedWallets,topWallets?,checkedAt})`（五键投影见 §7）；清仓自清理/再买入 `_resetGmgnEntryFor`（删 state + clear factors）；stop 清理+destroy；Backtest 零接线。
- **Rust Gate 0 契约（E8）**：不实现服务/interval/FA 写入/metadata 写入；缺段/false → 零调用、FA 五键按默认投影（`gmgnEntryChecked=0`、其余 null；见 §7）；**实验自有键 `enabled:true` → fail-fast 拒启**（abstract §3.6.3 E8）。

##### `AccountHealthMonitor`（默认关；Gate 0 E8 不迁）
- 配置 `accountHealthCheck {enabled:false, firstWindowMin:10, fastIntervalSec:30, slowIntervalSec:120, timeoutMs:15000, cacheTtlSec:30, failCooldownSec:60}`。
- JS 接口参考（Rust 不实现）：`checkAccount({handle, announceTweetId=null})`：空 handle→unknown('no_handle')；handle lower 为 key；TTL cache 复用（含 unknown，fromCache=true）；连续失败≥maxConsecutiveFails(默认3) 且距缓存 at < failCooldownMs → unknown('fail_backoff')；inflight join；`_probe`：动态 require `twitter-validation/new-apis` `getUserByScreenName`/`getTweetDetail`；`withTimeout` Promise.race 超时哨兵 `{__timeout:true}` → unknown；第一层账号：抛 `ACCOUNT_GONE_MESSAGE=/用户不存在|空响应骨架/` → deleted('account_gone')；其它异常→unknown(`user_info_error: ...`)；第二层 `userInfo.statuses_count===0` → tweets_gone('statuses_zero')；第三层若有 announceTweetId：`getTweetDetail` 超时→unknown；`String(tweet?.tweet_id||'') !== announceTweetId` → tweets_gone('announce_tweet_id_mismatch')；抛 `TWEET_NOT_FOUND_MESSAGE=/推文详情获取失败/` → tweets_gone('announce_tweet_not_found')；其它→unknown；否则 active('ok')；`_settle` 写缓存 + unknown 累计失败/非 unknown 清零 + state!=='active' warn 日志；destroy 清 Map。
- JS 引擎接线（参考，Rust 不实现）：`enabled===true` 才构造；`_accountRecheckStates` per-token `{handle,announceTweetId,lastCheckAt,firstHeldAt,resolved}`；`_accountHealthScan` interval `min(fastIntervalSec,30s)`：持仓遍历 + 懒解析宣告账号（token_narrative.twitter_info；负缓存 resolved；DB 错误 60s 节流）→ 双档节流（`heldMs < firstWindowMin*60s ? fastIntervalSec : slowIntervalSec`）→ checkAccount fire-and-forget → 竞态防线回填 `setAccountHealthFactors(addr,{state,...})`；清仓自清理；`_resetAccountRecheckFor`；stop 清+destroy；Backtest 零接线。
- **Rust Gate 0 契约（E8）**：不实现服务/interval/FA 写入；FA 键 `issuerAccountState` 默认 null（见 §7）；**实验自有键 `enabled:true` → fail-fast 拒启**（abstract §3.6.3 E8）。

##### 4.10.6.1 `ObservationSignalService`（默认关；**在范围内迁移契约**；Lead B3 裁定：显式启用不 fail-fast）
- **裁定（Lead B3）**：ObservationSignalService 默认关但仍属实验级机制，**在范围内迁移**（非 Gate 0 剔除服务）；缺段/`enabled !== true` → 零构造/零调用/零行为；**显式实验级 `enabled:true` 走完整契约且不得 fail-fast**（不得按 E8 拒启——E8 服务集已排除 `observationSignals`；abstract r5 已同步（§0.4））。config/default.json 无 `observationSignals` 段 → 缺段即关。仅 virtual/live（经 `_mergedWsConfig()`，flap 同键）；BacktestEngine 零接线。
- 配置：DEFAULTS `{maxPerToken:3, intervalMs:60000, marketCapThreshold:16}`；RANGES `{maxPerToken:[1,10], intervalMs:[5000,3600000], marketCapThreshold:[0,1000000]}`；构造校验：undefined→default；否则必须**整数**且在区间，否则 throw `observationSignals.${key} 非法: ${val}（须整数 [${min},${max}]）`。**引擎接线契约**：该 throw（及 init 失败）由引擎 `_initializeDataSources` 的 try/catch 捕获 → `_observationService=null` + `logger.error(experimentId,'FourMemeWssTradingEngine', \`观察信号机制启用失败，本次不启用: ${e.message}\`)`，进程继续启动、交易照跑（**不 fail-fast、不阻止其他初始化**）；成功启用时 `logger.info(experimentId,'FourMemeWssTradingEngine', \`👁 观察信号已启用 | maxPerToken=${...} intervalMs=${...} marketCapThreshold=${...}\`)`。
- 接口：`init()` 分页 1000/页 `select('token_address,created_at').eq('experiment_id',id).eq('signal_type','OBSERVE').order('created_at',{ascending:true}).range(offset,offset+999)`；重建 `_states` Map token→`{count,lastAt=max created_at ms}`；查询 error throw `观察信号状态重建查询失败: ${msg}`（引擎侧 catch 同上）。
- `evaluate(token, factors, nowMs)`（同步纯内存，不 throw）：state 默认 `{count:0,lastAt:0}`；`evaluateCore({factors,state,cfg,nowMs,alreadyBought: token.status==='bought'})`：
  - `alreadyBought` → `{shouldRecord:false,reason:'bought'}`；
  - `state.count >= maxPerToken` → `cap`；
  - `narrativeHit = factors.narrativeRating===2 || ===3`；`marketCapHit = Number.isFinite(factors.marketCap) && factors.marketCap > marketCapThreshold`（**严格 >**）；
  - 均否 → `conditions`；
  - `state.count>0 && nowMs - state.lastAt < intervalMs` → `interval`；
  - `trigger = narrativeHit&&marketCapHit ? 'both' : narrativeHit ? 'narrative' : 'marketcap'`；返回 `{shouldRecord:true,trigger,rating:narrativeHit?factors.narrativeRating:null,marketCap:factors.marketCap,index:state.count+1}`。
  - `shouldRecord` 真：先更新 `_states`（`count+1,lastAt=nowMs`）再 `_save(...).catch(warn '观察信号落库失败（丢该行不回滚）| ...')`；异常 warn `观察信号评估异常: ...`。
  - `_save`：reason parts（narrative→`叙事评级 ${rating}`；marketcap→`市值 > $${threshold}`；both 拼接 ` + `）→ `reason='观察信号·未交易代币（'+parts+'）'`；TradeSignal `signalType:'OBSERVE', action:'hold', confidence:null, chain: token.chain||'bsc', metadata:{observation:{index,maxPerToken,trigger,rating,marketCap,marketCapThreshold}, strategyId:null, strategyName:'观察信号', trendFactors: buildFactorValuesForTimeSeries(factors)}`；`validate()` 失败 throw `观察信号行校验失败: ...`；`save()`；**不写 execution_status**（不进 rejected 统计）。
- 引擎挂点：`_initializeDataSources` `obsCfg.enabled === true` 才构造 + `await init()`（try/catch 语义见上）；`_onFactorsUpdated` 买腿分支（未 bought、不在 buying）在叙事触发检查后 `if (this._observationService) this._observationService.evaluate(token, factors, tick.timestamp)`（同步直调不 await；**必须位于 `_scheduleDebouncedBuy` 之前同分支**，源码锁测试窗口）；`evaluate` 异常在服务内 catch warn 不影响交易；stop 无显式 destroy（JS 未清 `_observationService`，实例随引擎丢弃；Rust per-engine 实例随引擎析构即可）。
- 测试锚：`_test_observation_signals`（44 通过）、`_test_observation_config`（41 通过）+ Rust 单测/fixture `eng-live-observation-*.json`（§8.4）：**必须含配置非法被引擎 catch → `_observationService=null` + error 日志 + 进程/交易继续**、默认关零构造/零调用 spy、显式 enabled 走完整契约（init 分页/evaluateCore 真值表/save 行形状/OBSERVE/hold/confidence null/不写 execution_status）、Backtest 零接线。
- **对拍要求**：默认关路径（缺段/false）与 JS 一致零行为；显式 enabled 路径逐位对拍（含非法配置被 catch 的日志与继续运行，**不是 fail-fast**）；FA 默认叙事键（`narrativeRating=null` 等）由 narrative/FA spec 定义，本机制只消费不新增 FA 键。

### 4.11 legacy pre-check / GMGN 旧层接口契约（Gate 0 E3–E6 不迁；仅 JS 接口参考与 fail-fast 边界）

> 现役主包 v185 22 买腿全部 `signalGate=true`，legacy 字段（`preBuyCheckCondition`/`repeatBuyCheckCondition`/`gmgnCheckCondition`/`narrativeCallCondition`/`narrativeTriggerCondition`/`narrativePrefetchCondition`）0 条；`loadStrategies` 对同腿 signalGate 与七旧门字段互斥 fail-fast。**Rust 边界（Lead B4，已裁定，不留三选一）**：以下服务**全部不实现/不构造**；**任何买腿或卖腿出现 E3 四字段或 E4 三字段（非 null/undefined 且 trim 非空）→ Gate 0 拒启**；实验 `config.preBuyCheck` own key（非 null，含 `knownFactorShortCircuit`）→ E5 拒启（**base 根级 `preBuyCheck` 恒在但不触发**）；`config.strategiesConfig.permanentBlockCondition` 非空 → E6 拒启；错误码/文案/violations/聚合顺序按 abstract §3.6.3/§3.6.4。**「忽略并告警」与「保留最小键集校验」均不采用**；以下接口仅作 JS 参考/默认零值对拍（Rust 不调用）。

- `PreBuyCheckService`（`pre-check/PreBuyCheckService.js` 2006 行）：
  - 构造 `(supabase, logger, config={...DEFAULT_CONFIG, ...})`：创建 `TokenHolderService`、`EarlyParticipantCheckService`（`calculateGrowthScore:false`，`fixedWindowSeconds=config.earlyTradesLookbackSeconds` 如提供）、`WalletClusterService`、`StrongTraderPositionService`、`WalletLabelService`、`SameNameTokenService`、`ConditionEvaluator`。
  - `initialize(chain='bsc')`：`holderService.initWalletCache(chain)`、`walletLabelService.initLabelCache(chain)`；log `[PreBuyCheckService] 服务初始化完成`。`BacktestEngine` 无 legacy 买腿时跳过 initialize 并打日志（现役）。
  - `performAllChecks(tokenAddress, creatorAddress, experimentId, signalId, chain='bsc', tokenInfo=null, preBuyCheckCondition=null, options={})`：`options` 字段含 `checkTime, skipHolderCheck, skipEarlyParticipant, tokenBuyTime, drawdownFromHighest, buyRound, lastPairReturnRate, narrativeRating, narrativeCorpusLagSec, earlyReturn, narrativeLeaderHot/Count/MaxMultiple, tweetAuthorType, dataCollectionRound, totalSupply, sourceExperimentId, gmgnIssuerTokenCount, gmgnBundlerWalletRatio, gmgnRiskCovered, gmgnVisitingCount, earlyTradesRouterLowSideSeen, earlyTradesRouterRejectCount, gmgnUserPct, platform` 等；空 condition→`'true'`；流程：已知因子合取项短路（`_evaluateKnownFalseTerm`）→ 并行 holder/creator/sameName + early（P10）→ 收集 cluster/strong/label/earlyTrader 黑白名单 → `_evaluateWithCondition(...)`；异常返回 `_buildFailedResult(startTime, '购买前检查失败: ...', options, errorMessage)`（`canBuy=false` + 空因子值）。
  - 返回结构（`_evaluateWithCondition` / `_buildFailedResult` / `getEmptyFactorValues`）：`canBuy`、`checkReason`、`reason`?、`failedConditions`、`preBuyCheck:1/0`、`checkTimestamp`、`checkDuration`、早期交易者/早期参与者因子（如 `earlyTraderBlacklistCount/WhitelistCount/UniqueParticipants/BlacklistRatio/CanBuy`、`preTraderCanBuy/CheckReason`、`creatorIsNotBadDevWallet`、`buyRound`、`lastPairReturnRate`、`narrativeRating`（空值默认 9）、`narrativeCorpusLagSec`、`earlyReturn`、`narrativeLeader*`、`gmgnIssuerTokenCount/BundlerWalletRatio/RiskCovered/VisitingCount`（空 0）、`tweetAuthorType`、`dataCollectionRound`、`strictSameName*`、EarlyParticipant 因子族（`earlyTradesChecked/Timestamp/Duration/CheckTime/Window/ExpectedFirst/Last/Data*/Coverage/ActualSpan/RateCalcWindow/VolumePerMin/CountPerMin/WalletsPerMin/HighValuePerMin/TotalCount/Volume/UniqueWallets/HighValueCount/FilteredCount/PerWallet/MaxWalletTrades/FinalLiquidity/DrawdownFromHighest/NetBuyRatio/NetBuyCovered/UniformBuyWallets/ClusterN/ClusterRatio/Covered/SniperHoldingPct/Wallets/Holders/Covered/Top1BuySharePct/Top1BuyBnb/BuyBnb/Covered/RouterPct/RouterCovered/NoInnerData` 等）、WalletCluster/Label/StrongTrader 因子族。
  - `static getConditionFactorKeys()`：PreBuy 因子键集（loadStrategies 第 3 参数校验用）；`getPerfStats()`。
- `EarlyParticipantCheckService`（`pre-check/EarlyParticipantCheckService.js` 1157 行）：构造 `(logger, config, supabase)`；`DEFAULT_CONFIG {fixedWindowSeconds:90, lowValueThreshold:10, highValueThreshold:80, calculateGrowthScore:false, accelerationSegments:3, calculateGrowthMetrics:false, maxTickRows:2000, uniformDustThresholdBnb:0.01}`；`performCheck(tokenAddress, innerPair, chain, launchAt, checkTime, totalSupply=0)` 查 `wss_price_ticks` 前 90s 窗（闭区间 `[checkTime-90, checkTime]`、`price_outlier=false`、`price_usd` 非空、按 `(timestamp, log_index)` 升序；回放可注入 `_replayTicksIndex`）→ 计算因子并返回（结构见 `result` L~130-240：`earlyTradesChecked:1`, 时间/窗/覆盖、速率、绝对值、净买 `earlyTradesNetBuyRatio/Covered`、等额簇、sniper、top1 买占比、router 占比、`earlyTradesNoInnerData`（trades 空=1）、内部 `_trades`）；异常返回 `_getEmptyResult()`（不影响主流程）；无内部数据时旧路径 fail-closed 拒绝（`早期参与者数据未获取到，拒绝交易`，L~1090）；`getConditionFactorKeys()` 供 PreBuy 因子键集；`evaluateEarlyParticipants(checkResult, strategyConfig)`（高价值数/速率阈值默认 8/5.6/10.6）。
- `TokenHolderService`（`holders/TokenHolderService.js`）：存活仅 `initWalletCache(chain)`（读 `wallets` 表按 category `pump_group/negative_holder/dev` 黑名单与 `good_holder` 白名单，分页 1000，缓存 `_cacheLoaded`）、`checkEarlyTradersRisk(trades)`（名单匹配因子 `earlyTrader*`）；AVE holder 检查族已删除；`getConditionFactorKeys()` 支持。
- `GmgnRiskCheckService`（`pre-check/GmgnRiskCheckService.js` 265 行）：`GMGN_CONDITION_FACTOR_KEYS` = `['gmgnIssuerTokenCount','gmgnBundlerWalletRatio','gmgnRiskCovered','gmgnVisitingCount','narrativeCategory','gmgnBuyWallets','gmgnBuyVolumeBnb','gmgnVisitorsPerBuyer','gmgnVisitorsPerBuyBnb','marketCap', ...GWP_FACTOR_KEYS]`；`check(token,chain='bsc')`：TTL 成功复用/失败冷却（默认 timeout 5000 / ttl 5000 / failCooldown 10000）；无 `GMGN_API_KEY` → `_noDataResult('no_api_key')`；`checkAndEvaluate(token,chain,condition,narrativeCategory=null,gwpFactors=null,buyContext=null)`：合并 context；`computeGmgnAttentionFactors(factors,buyWallets,buyVolumeBnb)`（covered≠1 → 四键全 0；vc>0 否则 0；比值 round1；wallets/volume 0 时取 vc）；`static evaluateFactors(factors, condition)`：空 condition → `{passed:true,evaluated:false,reason:null}`；`gmgnRiskCovered !== 1` → `{passed:true,evaluated:false,reason:'gmgn_check_no_data(...|gmgn_check_no_data)'}`（**fail-open**）；条件 eval 返回 `{passed,evaluated:true,reason: ok?null:`gmgn_check_failed(${cond})`}`；catch → `{passed:false,evaluated:true,reason:`gmgn_check_error(${msg})`}`（**fail-closed**）；`getConditionFactorKeys()`。
- 其他 pre-check 服务（`SameNameTokenService`、`StrongTraderPositionService`、`WalletClusterService`、`WalletLabelService`、`sniper-detector`、`router-gate-state`、`NarrativeDirectCaller`、`SameNarrativeLeaderService`、`GmgnWalletStatsService`）：均 Gate 0 不迁、不构造不调用；`aggregator-routers.js` 已迁 core，不在此重复。
- **引擎启动边界（已裁定，B4）**：Rust 不构造 PreBuyCheckService/NarrativeDirectCaller/SameNarrativeLeaderService/GmgnRiskCheckService/GmgnWalletStatsService（Gate 0）；按抽象 §3.6 固定顺序执行 E1→E5→E6→E7→E8→读策略包→E2→E2b→…→E3/E4（buyLegs→sellLegs）；任何 legacy 字段非空（含 `narrativePrefetchCondition`）或实验配置命中 → **fail-fast 拒启**（`BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` + violations；不 warn+ignore、不提供 legacy 因子键集、不静默跳过）；非法包在启动前零门服务实例化/零 DB 写。

---

## 5. 公式 / 判据 / 方向 汇总

### 5.1 交易层公式与阈值（精确）

- L1 预成交校验：`ratio = quoteRaw / 10^decimals / expectedOut`；`ratio < minOutRatio` 拒；默认 `minOutRatio=0.5`（引擎 `_liveMinOutRatio` 取 `live.minOutRatio ?? 0.5`）；返回 ratio.toFixed(6)/quoteOutUi.toFixed(8)。
- FourMeme buy：`minAmountOut = amountOut * (10000 - slippageTolerance*100) / 10000`（slippageTolerance 缺省/falsy→5%，默认 9500/10000）；引擎传 `_liveSlippagePct`（默认 20 → 8000/10000）；`value = amountMsgValue || amountIn`；JS 基线回退 `buyToken` maxFunds=`(estimatedCost || amountIn) + 1e15`（**Rust DIV-M5-LIVE-001 不执行回退/不发第二笔**，仅 fixture 对照）。
- FourMeme sell：6 位向下截断 `amount - amount % 1e12`；钳制余额；`minFunds = funds * (10000 - (slippageTolerance || 5)*100) / 10000`（funds=gross；0→1）；L1 用 `netIncome = funds - fee`；实收=`bnbAfter - bnbBefore + gasUsed*effectiveGasPrice`，谓词 `after > bnbBefore`。
- Flap direct buy：`minOutAnchor = (expectedOutRaw && expectedOutRaw<quoteOut) ? expectedOutRaw : quoteOut`；`minOutputAmount = anchor * (10000 - round(slip*100)) / 10000`（`slip=options.slippageTolerance`；缺省 1%→9900/10000；引擎传 20→8000/10000）；`expectedOutRaw = BigInt(new Decimal(expectedTokenOut).mul(1e18).toFixed(0))`（decimal.js precision 20 默认 ROUND_HALF_UP 四舍五入到整数，非 floor）。
- Flap direct sell：同式以 `quoteOut` 为锚；无报价→`1n`；实收=`bnbAfter - bnbBefore + gasCost`，谓词 `after > bnbBefore`。
- Flap 换算：`keepBps = 10000 - round(slip*100)`（缺省 9900）；买卖两段 minOut 均 `anchor * keepBps / 10000`；PCS 段 `pcsMinOut = predictedQuoteOut*keepBps/10000`（买）/`minOutBnb = bnbMinOut*keepBps/10000`（卖）；实收卖=全钱包 BNB 差 + 两段 gas 补偿。
- Flap 税门：`buyTaxRate > maxTaxBps || sellTaxRate > maxTaxBps` 拒（默认 300 bps；单边超即拒；字段缺失/非法/查询失败 fail-closed `preflightReject`；**JS null→0 quirk 例外见 §4.5.3：`tokenState=null` 或 `{[12]:null,[13]:0}` → `Number(null)=0` → allowed:true；`{buyTaxRate:null}` → undefined→NaN 拒**——Rust 逐位复刻）。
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
- 实收余额差法：买=`tokenBalanceAfter - tokenBalanceBefore`（谓词 `after - before > 0`）；卖=`bnbAfter - bnbBefore + gasUsed*(receipt.gasPrice||gasPrice)`（谓词 `after > bnbBefore`）；重读 budget 1500ms/interval 150ms；PCS 卖=`bnbAfter - bnbBefore + gasCost`（无重读）；PCS 买无余额差（返回 expectedOut，verifyTokenTransfer 布尔）。**重读预算耗尽 quirk（B6）**：买入 side `actualAmountOut=0` → 引擎估算兜底；卖出 side 谓词 `after > bnbBefore` 若预算耗尽仍 `after===bnbBefore`，trader 返回 `actualReceived=formatEther(0+gasCost)=gasCost`（>0）→ 引擎记实收=gasCost、**不触发估算兜底**（按 JS 复刻，见 §4.8.6 第 10 步；§5.3）。
- 外盘回撤策略（`evaluateExternalTrailingExit`，纯函数）：判据/恰线 Decimal/tie/边界/错误文案/20 vs 60 精度与 EOQ-7 `triggeredAt` 等**唯一权威 = external spec §2.6/§4/§7.4（fixture `external-trailing-exit.json`）**；本 spec 不重复。M5 只消费其 `r.state/r.isNewPeak/r.shouldSell` 并按 external §2.7 接线（§4.8.10）。
- 观察信号（§4.10.6.1，默认关，显式启用迁移契约）：`rating===2||3` 或 `marketCap > threshold`（严格 >；默认 16 BNB 域）；`count<maxPerToken`；首行立即、之后 `now-lastAt>=intervalMs`；`index=count+1`。
- 实例锁/钱包：见 §4.10。

### 5.2 外盘行情判据/单位（不重复定义）

> **已删除原 §5.2 的 watcher/decoder/pool-discovery 算法汇总**（B1）：watch 订阅/游标/去重/价格合成、`spotFromReserves`/`swapFromV2`/`swapFromV3`、池发现优先级与错误码（V3_UNSUPPORTED/NO_V2_POOL/NO_PAIR）、quote rate 三级源与缓存、外部 trailing-exit 公式与恰线、Decimal 60 位精度、告警去重/metadata 字段**唯一权威 = `docs/rust-migration/specs/richer-collector/external-market.md`（r3）§2.1–§2.7/§3/§4/§7.4**。本 spec M5 侧只消费 external §2.5/§2.6 trait/纯函数并按 §2.7 接线（见 §4.8.10）；其 EOQ/DIV-M4-001/002/003、fixture、测试、切片归 M4 `richer-collector`，不在此重列。

### 5.3 fail-open / fail-closed 方向总表（易错项）

| 场景 | 方向 | 证据/行为 |
|---|---|---|
| L1 `assertMinOut` 参数缺失/非法/报价为 0 | fail-closed throw | 四分支 |
| FourMeme/Flap 买入 `expectedTokenOut` 缺失 | fail-closed（trader 返回失败；引擎计买入连败） | `assertMinOut` throw |
| FourMeme 卖 `trySell` 失败（有 expectedNativeOut） | fail-closed throw | 拒裸奔；无锚则继续 minFunds=1 |
| Flap 卖 `quoteExactInput` 失败（有锚） | fail-closed throw | 同上 |
| Flap `getTokenV8Safe` 失败/税字段缺失/超 300bps | fail-closed `preflightReject:true`（**不计买入熔断**）；**null→0 JS quirk 例外**：`tokenState=null` / `{[12]:null,[13]:0}` → `Number(null)=0` → allowed:true（§4.5.3 逐位复刻） | §4.5.4 |
| FourMeme/Flap 回执超时未上链 | fail-closed throw 带 txHash，**绝不自动重发**；reset nonce | §4.7.2 |
| FourMeme/Flap 回执 revert（status!==1） | throw reverted | 同上 |
| **DIV-M5-LIVE-002** WSS 快路径 receipt 瞬时 RPC 异常 | **Rust：catch 后 log warning + 永续 pending 让位 `waitForTransaction`（不 reject/reset/重发/丢行，不判已上链交易失败）；两 trader 同构**（JS 基线无 catch 1ms reject 仅 fixture 对照） | §4.7.4 |
| **DIV-M5-LIVE-001** FourMeme `buyTokenAMAP` / 4 参 `sellToken` 首次发送失败 | **Rust：不跨函数回退（不调 buyToken/7 参 sellToken）、不发第二笔 tx；log error + 返回失败/计连败/冷却**；`_nonceGuard` §4.2.3 仅「首发 12 次轮询确认未上链」的 reset 重试一次属原设计 | §4.4.6/§4.4.7 |
| nonce 错误无法取证 raw | fail-closed 不重试 | `_nonceGuard` |
| already known | 恢复追踪不重发 | `_recoverTxFromAlreadyKnown` |
| decimals ≠18 / 查询失败 | fail-closed 拒交易 | `_assertDecimals18` |
| 买入余额差读零（预算耗尽仍 0） | 保留原值 `actualAmountOut=0` → 引擎 `_estimateBuyTokenOut` 信号价估算兜底 | `_settleBalanceRead`+§4.8.4 |
| 卖出余额差读零（预算耗尽 `after===before`） | trader 返回 `actualReceived=formatEther(0+gasCost)=gasCost>0` → 引擎记实收=gasCost、**不走估算兜底**（JS quirk 逐位复刻；B6） | §4.8.6 第 10 步 |
| 链上成交后 `trade.save()` 失败 | **fail-open 按成功收口** + `[LIVE_TRADE_ROW_LOST]` error | `_liveSaveTradeRow` |
| 信号行异步插入失败 | 重试一次（150ms），仍失败 `SignalRowLost`；交易按成功收口；trade 行 FK 失败会触发 LIVE_TRADE_ROW_LOST | `_enqueueSignalInsert` + `_awaitSignalRowReadyForTrade` |
| 记账失败（PM）/ 对账异常（**DIV-M5-LIVE-003**） | fail-open 且**永不 throw**：先钳制(≤1e-9) / `_reconcileLiveCash()` 包 try/catch（异常 log error+alert 不逃逸）→ 重试；二次失败 log error+alert 返回 null；**链上成功必须继续落 Trade、更新卡/轮账本/持仓；不得计连败、不得重买/重卖** | §4.8.2 |
| 链上余额=0 卖出 | externalDisposal（不计熔断连败；长冷却 30min + 告警） | `_executeSellLive`/`_executeSell` |
| 报价锚缺失（卖出） | fail-open 相对滑点锚降级（minOutput/minFunds 至少 1n）；粉尘门 fail-open 照发 | `_executeSellLive` |
| 粉尘残仓（预期所得<线） | 本地清账成功（不发链 tx；success=true dustClose） | `_closeDustPosition` |
| 外盘 watcher 初始化失败 | **JS 现态**：watcher=null/enabled=false、无 managed → 7 抑制点不生效 → 旧内盘卖腿仍可走 PCS 自动卖（ERROR 文案「不自动降级卖腿」与行为不符）；**Rust 安全契约（DIV-M4-001 accepted-lead，external §2.7.1.1）**：fail-closed 保留接管态（managed 抑制/告警去重/`retryIntervalMs` 周期重试），不回落旧卖腿盲卖；降级态恢复/毕业钩子不被 `if (watcher)` 跳过 | §4.8.10；external §2.7.1.1 |
| 外盘订阅失败（arm） | 保留接管态（抑制旧卖腿不放宽）、告警一次、周期重试（按 external §2.7.4；DIV-M4-001 同侧） | external §2.7.4 |
| 外盘触发价无 USD 锚 | skip 等下一笔（不盲卖）（external §2.7.6/EOQ-14） | external §2.7.6 |
| 外盘报价不可得（quote→BNB） | 跳过该价格，不回调、不盲卖（external §3.1/EOQ-4） | external spec |
| V3-only 外盘池 | V3_UNSUPPORTED，不订阅、不自动卖、告警/重试（external §2.5/EOQ-11） | external spec |
| 手工买 virtual 无价 / live 无价 | virtual 拒绝；live 允许（price=0，无绝对锚降级相对滑点） | `_executeManualSell` |
| 手工买 FA 无价或 pool 无票 | fail-closed 拒（不落孤儿 signal） | `_processManualTradeRequest` |
| 手工交易排队超时/崩溃残留 | pending→expired；executing→failed（CAS） | `_consumeManualTrades` |
| 默认关服务（GMGN prebuy/gmgnEntry/account/gmgnWalletStats/OPB） | 缺段/false → 零行为零调用（不是运行时 fail-open）；**实验自有键显式 `enabled:true` → Gate 0 E7/E8 fail-fast 拒启**；legacy 字段/配置 E3–E6 fail-fast（§4.11） | §0.2/§4.10.6/§4.11 |
| 观察信号（默认关，Lead B3 范围内迁移） | 失败 warn 不回滚不阻断交易；构造/init 失败引擎 catch → `_observationService=null` + error 日志、**交易照跑（不 fail-fast）**；显式 enabled 走完整契约 | §4.10.6.1 |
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
- **DIV-M5-LIVE-002 反例（O-6）**：`txSeenSignal.waitFor=true` + WSS seen 后首次 `getTransactionReceipt` 抛 RPC 瞬态错、`waitForTransaction` 30/200ms 后成功 → JS 基线无 try/catch 在 1ms 内 reject `_awaitReceipt`（不 reset、不回落）；**Rust 必须捕获异常、log warning、永续 pending 让位 `waitForTransaction`，返回 receipt（不重发、不 reset、不丢行、不判失败）**；两 trader 同测。
- **DIV-M5-LIVE-001 反例（O-24）**：JS 首笔 `buyTokenAMAP` 抛 `nonce too low`（无 raw，`_nonceGuard` fail-closed）→ catch 回退 `buyToken` 又发一笔同 value 交易；4 参 sell 失败→7 参 sell 又发一笔（探针实测 `success:true`）。**Rust 禁止跨函数回退/禁止第二笔广播**：首次失败 log error（见 §4.4.6/§4.4.7）、返回失败、进连败/冷却；单测断言正常路径字节对拍 + 失败路径恰 1 次尝试/零第二次广播/零回退 ABI 调用。
- **DIV-M5-LIVE-003 反例（O-21）**：首次 PM 抛 `Insufficient token balance` 后 `_reconcileLiveCash` 抛 `RPC timeout during reconcile` → JS `_liveRecordTrade` 整体 REJECTED（买被记失败可再买/卖丢冷却且 PM 无持仓）；**Rust 对账异常隔离、`_liveRecordTrade` 永不抛、Trade 行必落、链上成功语义保持、重买/重卖零触发、alert 一次**。

### 6.2 余额差/精度/预授权/税/换算

- 妹珠案：Flap 买 token 余额 after 首读 0n → 重读 `603940389921925808276077n`；买估算 `_estimateBuyTokenOut(0.004, 4.7209e-6, 719.655) = 609760.8506852507`（按测试精确常量入参 `(0.004, 4.7209265e-6, 719.6552834306269) = 609757.6680599683`；`≈6.1e5`，fixture 以精确入参/输出录制为准；新/旧比值=bnbUsd）；锚缺失返回 0；`_settleBalanceRead` retryMs=0 立即重读；`reads=[before−gasCost, before−gasCost+realReceived]` 恢复真值。
- v36 卖出实收三笔事故（BUDDY 等）：before=1e9, received=2,563,882,346,484,946, gas=26,866,300,000,000, after=before+received−gas；谓词 `after > before` 重读后实收=真值；旧谓词 `after-before+gas > 0` 同读序列错误记成 gas；两 trader 源码不含 `+ gasCost > 0n`。
- ELON2028 幽灵仓：买 `394712.54130685417`，部分卖 `98678.13532671354` → 账面 `296034.40598014063`；全清 ledgerQty=账面 Decimal 原值 → PM 精确删仓；旧 `new Decimal(Number(rem)).mul(1)` 残仓 `3e-11` 不删仓；粉尘 账面 `3e-11` / onChain `1.7684893e-11`（<账面→`qtySold=onChainQty`）/ bnbUsd=600 / price `1.1327349e-5` → expectedNativeOut = `new Decimal(1.7684893e-11).mul(1.1327349e-5).div(600).toNumber()` = **`3.33871591731095e-19`**（按账面 3e-11 亦仅 5.66e-19）`< 1e-4` → dustClose（success=true, trade inputAmount='3e-11'（ledgerQty）/outputAmount='0', metadata.dustClose=true, expectedNativeOut string, 1 次告警）；正常 300000 → expected 5e-3 走链上；bnbUsd=0 → null 照发；onChain=0 → externalDisposal（未发 tx、账面不动、零 trade）；部分 0.25 → 余仓 300、inputAmount=100；dustLine=0 关门照发。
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
- 测试锚补列（B7）：`_test_experiment_instance_lock`（19 pass / 0 fail，exit 0：抢锁/held/unknown-alive/stale 三型/3 轮失败/释放/文案 + main/run-engine 接线）；`_test_latency_trace`（27 通过：noteTick/noteFire/begin/mark/markActive/attachSignalId/finish/summarize/reset/旧句柄/eventLoopLagP99Ms）；`_test_fa_prefilter`（40 断言，见 §4.10.5）；基线红 `_test_graduated_pcs_routing`（前 24 断言通过后 `TypeError: Cannot read properties of undefined (reading 'getToken')` at `_executeManualSell`/`FourMemeWssTradingEngine L5513`，测试桩未构造 `_tokenPool`；external spec §1.2 已登记）。
- 外盘 watcher/trailing 事故反例与 fixture（8 组 + 8 组）**归 external spec §1.2/§4/§7.4/§10（M4 `richer-collector`）**；M5 仅保留引擎接缝反例（§4.8.10 测试锚 `em_wiring_*`、`_test_external_trailing_exit` 接线段：DIV-M4-001 init 失败 fail-closed/managed 抑制/告警一次/重试、DIV-M4-002 restore DB 补全、PCS quote 取 gradInfo、7 抑制点、全清 disarm、stop 清理）。
- 观察信号（44+41 断言，**默认关但在范围内迁移契约**）：evaluateCore 真值表（bought/cap/conditions/interval/trigger/rating/index）；init 重建 cap/lastAt；save 行形状 metadata.observation 六键、reason 含 `叙事评级 2`/`市值`、OBSERVE/hold/confidence null；配置校验非法 throw；**引擎 catch → `_observationService=null` + error 日志 + 交易继续**；源码锁挂载点/无 await/Backtest 零接线/默认不勾/回测剥离/手工买按钮。
- 账号/GMGN 进场/买前（默认关、Gate 0 E8 不迁；JS 契约测试参考）：`_test_account_recheck_engine` 18/0、`_test_gmgn_entry_check` 43/0、`_test_gmgn_prebuy` 62/63（E9 模板版本锁红，excluded-candidate）。Rust 只验证默认关零调用 spy + 显式 `enabled:true` Gate 0 拒启 + FA 默认投影 + Backtest 零接线（不再要求运行时 fail-open 契约）。
- Gate 0 / 默认关服务 / 路由契约反例：`E1` gang 拒启；`E2/E2b` 模块非 v2/缺席拒启；`E3/E4` 买卖腿 7 字段含 `narrativePrefetchCondition` 非空拒启；`E5` 实验 own key 拒 vs base 根 `preBuyCheck` 不拒；`E6` permanentBlock 拒；`E7` OPB 实验启用拒；`E8` 五服务显式启用拒（`observationSignals` 例外：启用不拒、失败仅告警禁用）；`E10` corpusEnrich base true 不拒；合法路径零停用服务调用 spy+错误码/聚合顺序/文案逐字（abstract §3.6 + §8.4 fixture）。

---

## 7. 停用模块耦合与默认投影

- **FA 因子键默认投影（必须迁移，即使服务不迁）**——`pointtype-arm-matrix.json` factorKeys 包含（index 1128-1132, 1169）：
  - `issuerAccountState`：无 AccountHealthMonitor 回填 → `null`（`_accountHealthOverrides` 未注入/无该 token；unknown 投影也是 null）；blocked 注入代码（若 Rust 不迁服务，恒 null）。卖臂条件 `issuerAccountState == 'deleted'`/`'tweets_gone'` 恒 false（fail-open 不误卖）。
  - `gmgnEntryChecked`：无回填 → `0`；`gmgnEntryPresent`：无回填 → `null`（`_ge` 存在且 `state==='entered'`→1、`'none'`→0、`'unknown'`→null）；`gmgnEntrySmartWallets/WhaleWallets/RenownedWallets`：无回填或 unknown → `null`（有确定结果才为数值）。卖臂 `gmgnEntryChecked == 1 AND gmgnEntryPresent == 0` 恒 false。
  - `GmgnPreBuy`：不产生 FA 键；仅 signal metadata.gmgnPreBuy（默认关 → 键常缺席）。**Rust Gate 0 E8**：实验自有键 `enabled:true` → fail-fast 拒启（不静默无观测）；默认关零调用、metadata 无该键。
  - 叙事相关键（`narrativeRating=null` 等）由 narrative/FA spec 定义；ObservationSignal 仅依赖 `narrativeRating`/`marketCap`，不新增 FA 键。
- **legacy preBuy/GMGN 因子键**：`PreBuyCheckService.getConditionFactorKeys()` / `GmgnRiskCheckService.getConditionFactorKeys()` 仅 JS 旧链使用；现役主包无引用。**Rust Gate 0 E3/E4 拒启 legacy 字段（不留最小键集路径、不忽略）**；`preBuyCheckFactors`/`gmgnCheck` 等 signal metadata 字段在 signalGate 路径不存在。
- **gang**：`GangBawTrader`、`_liveTraderTypeFor('gang')`、BAW 第三钱包形态、`GangWssTradingEngine._postTraderInit/_graduatedManualIntercept`、gang 毕业文案、gang collector、gang 路由、`_test_gang_baw_trader`/`_test_gang_live_wiring` 均不迁；baseline `config/default.json` 留有 `gangWs` 段（不迁读取）。**Rust Gate 0 E1：`platform='gang'`/解析含 gang/token meta gang → 启动 fail-fast 拒启**（不提供半迁移分支；未知/缺省平台回落 `['fourmeme']`）。
- **OPB / 叙事 / news-monitor**：Gate 0 不迁；**OPB 实验自有键 `experiment.config.onlineProfile.enabled===true` 或实验 ws 段覆盖 `onlineProfile.enabled===true` → E7 fail-fast 拒启**（不读 base 合并）；base 默认 false → 零构造/零 `token_profiles` 写、`maintainClassifierTracks=false`；`TokenProfiles` 读取保留（M3/TPA）。
- **默认关服务清单**：`gmgnPreBuy/accountHealthCheck/gmgnEntryCheck/gmgnWalletStats/onlineProfile` 默认关、不迁、显式实验键 `enabled:true` → fail-fast（E7/E8）；**`observationSignals` 例外**（Lead B3）：缺省无段（关）零行为，**显式 `enabled:true` 在范围内迁移契约、不 fail-fast**（构造/init 失败仅告警禁用，§4.10.6.1）。
- **PCS/外盘等默认开模块不在停用清单**：`externalMarket.enabled` 默认 true（fourmemeWs/flapWs），需迁移（引擎接线按 external §2.7 + DIV-M4-001/002；M4 算法归 external spec）。
- **对拍要求**：对停用服务，Rust 输出须复刻其默认态：FA 键值/缺失（M1 FA 拥有默认投影）、signal metadata 无对应键、零外部调用（spy=0）、日志无相关启用行；**反例 fixture 覆盖每个停用服务/legacy 字段/配置的显式启用 → Gate 0 错误码/文案/聚合顺序**；若测试临时开启 inactive 因子键/卖臂（如引用 `gmgnEntryChecked` 的 dormant 卖腿），只验证条件在默认投影下恒 false，不要求服务可用；Observation 显式启用走完整契约 fixture（非 fail-fast）。

---

## 8. Rust 结构 / 切片建议 / 对拍与 fixture

### 8.1 Rust 结构/切片（与 abstract §15.1 对齐；不重复定义）

> **边界（B1/B2 定案；r3 按 Lead K4 裁定冻结）**：唯一模块树以 `abstract-engine-mechanisms.md`（r5）§15.1 为冻结树（`traits.rs`、`config.rs`、`abstract/{strategy_pack,gate_orchestrator,premise,hard_exit,sell_gate_wrapper,status,lifecycle,signals,buy_path,fp_retry,sell_path,scans,recover,manual,external,live,virtual,intervals,latency}.rs`、`abstract/live/adapters.rs`、`engine/{fourmeme,flap}.rs`、`ledger/`、`token_pool.rs`、`entities/`、`lock.rs`、`tx_seen.rs`）；**abstract §15.1 已授权并冻结 `richer-engine::traders` 与 `richer-engine::support` 为本 spec 拥有的模块**（行为/契约权威：本 spec §3–§4.7 与 §4.10.2–§4.10.6），禁止另一 spec 重复定义同名模块/路径，不另立 `live/` 平行树；外盘算法/切片/fixtures 归 `richer-collector::external_market`（external spec §8.1）。

```
rust/crates/richer-engine/src/
  traders/                 // 本 spec §3–§4.7 行为唯一权威（ledger engine.traders；模块内嵌 richer-engine 不独立 crate；abstract §15.1 冻结）
    mod.rs                 // ITrader trait / TraderKind / TraderFactory registry + getFactoryInfo + 常量表（不含 gang）
    config.rs              // BaseTrader 配置/默认值/deepMerge/validateConfig/常量
    gas.rs                 // _resolveGasPrice/_applyGasBid/_resolveGasLimit（纯；Clock+RPC trait）
    pre_trade_check.rs     // assertMinOut（纯，零 I/O）
    nonce.rs               // FastLegacyNonceManager 状态机（NonceSource+Signer；同步捕 delta）
    receipt.rs             // TxSeenSignal 消费 + FastReceiptPoll / WssSeenReceipt / _awaitReceipt race（DIV-M5-LIVE-002）
    approve.rs             // pre-approve 表 + _awaitApproveReceipt（in-flight join）
    base.rs                // BaseTrader 状态（network/tradingConfig/decimals cache/balance settle/nonceGuard/shareSignerFrom）
    four_meme.rs           // FourMemeDirectTrader（ABI/流程；DIV-M5-LIVE-001 单发契约）
    flap.rs                // FlapPortalTrader（直连 + 非 BNB quote 两段式）
    pancake_v2.rs          // PancakeSwapV2Trader（route/factory/router/allowance/sell/buy）
  abstract/                // 路径冻结见 abstract §15.1；以下为本 spec 行为权威涉及文件（不另建树）
    live.rs                // §4.8：wallet 初始化、_executeBuyLive/_executeSellLive/_closeDustPosition/_liveRecordTrade(DIV-003)/_liveSaveTradeRow/熔断冷却/PCS/graduated_info
    live/adapters.rs       // O-15 CLOSED：仅 live 生产 adapter（tokio/reqwest/alloy（签名/RPC/ABI 仅 live adapter）/crypto；abstract §15.1 冻结路径）
    recover.rs             // §4.8.3：_loadHoldingsLive/_restoreHeldTokenPoolState/_syncHoldings/_reconcileLiveCash
    manual.rs              // §4.8.9：_consumeManualTrades/_processManualTradeRequest/_executeManualBuy/Sell/锁
    external.rs            // §4.8.10：引擎接线臂/retry/onPrice/trigger/抑制点（算法引用 external spec §2.7）
    signals.rs / buy_path.rs / sell_path.rs / fp_retry.rs / scans.rs / lifecycle.rs / intervals.rs / latency.rs
                            // 通用实现归 abstract §15.1；本 spec 只锁 §4.8.8 live 消费点/§4.10.1 入口调用
  engine/
    fourmeme.rs            // FourMemeWssTradingEngine live 细化落点；flap.rs 同（abstract §15.1）
  support/
    crypto.rs              // CryptoUtils（§4.10.2；scrypt/AES 按 O-15 CLOSED 裁定用 RustCrypto 适配层）
    executors.rs           // ExecutorService 契约（§4.10.3；HTTP 路由实现归 M6 richer-web）
    telegram.rs            // TelegramNotifier 568 行契约（§4.10.4）
    event.rs               // ExperimentEventService 183 行契约（§4.10.4）
    observation.rs         // ObservationSignalService（§4.10.6.1；默认关，在范围内无条件迁移；DB 依赖经 `ObservationRepo` trait 注入，不直连 supabase）
  // lock.rs / tx_seen.rs / abstract/latency.rs / traits.rs：路径与类定义归 abstract §15.1（r5 完整树已含 traders/ 与 support/）；本 spec 只锁 lock 入口调用（§4.10.1）、TxSeenSignal 注入/消费（§4.7.1）、latency 埋点（§4.8.8）
  // support/ 全体：traders-live 拥有行为/契约，abstract §15.1 授权落盘；禁止在他 crate/spec 另建同名模块
```

- **不重复 external 切片**：`external_market/{chain_configs,swap_decoder,pool_discovery,ankr_ws_client,external_market_watcher}.rs` + `external_trailing_exit.rs` 归 `richer-collector`（external spec §8.1）；`richer-engine` 单向依赖 `richer-collector` 消费 trait/纯函数；禁止在 `richer-engine` 建第二份。
- **不迁/不建 shim**：external/disabled 服务（GmgnPreBuy/GmgnEntry/AccountHealth/OPB/legacy preBuy/GmgnRisk/PermanentBlock/Jev v1/gang）**不建 no-op/stub 模块**；缺段/false 即不接线零调用，显式启用走 Gate 0 fail-fast（Observation 例外走 §4.10.6.1 真实现）；FA 默认投影常量属 M1 FA（不在 richer-engine 造 shim）。
- **依赖约束与审批状态（O-15，CLOSED；Lead 2026-12-24 裁定；K3）**：`richer-engine` 可依赖 lower crates（`richer-core/config/supabase/fa/strategy/analysis/collector`）；**`richer-engine` 禁止依赖 `richer-backtest`**（单向红线：`richer-backtest → richer-engine → {richer-core, richer-config, richer-supabase, richer-strategy, richer-fa, richer-analysis, richer-collector}`；abstract §15.1 第 4 条；共享模块由 `richer-backtest` 依赖复用而非反向）。纯算法（pre_trade_check/gas/base 纯核/route 选择/observation core）保持零 I/O；链上/网络通过 trait，生产 adapter 放 `richer-engine::abstract::live::adapters` 或复用 `richer-collector`。**批准范围**：① 十进制/exact Decimal 采用方案 A 自研（`richer-core::decimal` `DecimalSpec{20|60}`，禁 bigdecimal/num-bigint；中间精度 ≥2×；`toNumber` 复用 `jsnum`），`rust_decimal` 仅保留既有兼容路径；② U256/I256 自研纯 Rust（禁 ruint/alloy-primitives）；③ 仅生产 adapter/support 层允许精确锁定版本引入 `alloy`（签名/RPC/ABI，**仅 live adapter**）/`tokio`/`tokio-tungstenite`/`reqwest`(或 `hyper`)/`scrypt`/`aes`/`cbc`/`zeroize`/`base64`/`hex`（`axum`/`tower-http` 仅 M6 `richer-web` 生产 adapter，不属本 crate）；纯逻辑 crate（`richer-core/config/fa/strategy/analysis`）禁异步/网络/EVM/加密依赖；④ 新依赖须在切片报告列精确版本/许可证/传递依赖并交 QA 审阅（无前置评审签字门），不重复引入两套 crypto/ABI/十进制；测试零网络（fake traits）。
- **数值/Decimal（P0 gate，EOQ-1；O-15 CLOSED 固定方案 A）**：链上量用 `U256`/自封装 BigInt（**自研纯 Rust，禁 ruint/alloy-primitives**）；JS Number 语义用 f64 + `richer-core::jsnum` 字符串化（`Number.prototype.toString`/`toFixed`/`Math.round` JS 规则）；decimal.js 语义**必须**用 `richer-core::decimal` 的 precision-parameterized `DecimalSpec{20|60}`（安全契约见 external §8.4/EOQ-1，禁 f64/`rust_decimal` 截断；**现状 rust_decimal 28–29 位不足以承载 60 位串；O-15 CLOSED 固定方案 A 自研，禁 bigdecimal/num-bigint，无待评审项，按 external §8.4 方案 A 实现/验收**）；L1/Flap 锚 `BigInt(new Decimal(expectedOut).mul(1e18).toFixed(0))` 按 Decimal 20 位 ROUND_HALF_UP 逐位；fixture `eng-live-decimal-parity-*.json` 覆盖 20/60/科学计数/toNumber/toFixed/tie/长串与 M5 表达式（qtySold/expectedNativeOut/actualPriceUsd/ELON2028 3.3387e-19）。
- 时钟/ID/定时器：`Clock`/`TimerScheduler`/`IdGenerator` 注入（§2.2/abstract §11）；所有 `Date.now()/new Date()/setTimeout/setInterval` 改为注入；测试虚拟化 120/150/500ms 轮询与 `waitForTransaction`（禁真实 sleep/零随机）。
- 日志：Logger trait 兼容三参；latency 模块 per-engine 实例（JS 模块级单例风险；测试显式 reset）；日志 module 名与文案逐字（§2.1）。
- 密钥：`CryptoUtils` 兼容 Node scrypt（N=16384,r=8,p=1,maxmem=32MB）/AES-256-CBC 新旧格式；私有钥内存 `zeroize`、不落日志；`WalletDecryptor` 缺 ENCRYPTION_KEY/非法密文必须失败（`数据解密失败`）；`_ensurePcsTrader` 复用共享 signer 抽象（不新增明文存储点）。
- 地址/错误：`ethers.getAddress` checksum 语义与错误文案、私钥非法错误按 ethers v6 录制 fixture（O-18）；所有错误字符串（中文/空格/破折号/数字格式）逐字保留；JS `Error.message` 作为 `execution_reason`/`error` 落库。
- 并发：独立 RPC 并发（`join!`/并发任务，barrier 测试）；nonce 分配 `Mutex`/串行 actor 等价 `getNonce` 同步捕 delta + `increment`；`sendTransaction` 要求显式 gasLimit/gasPrice；`broadcast` 后 stageHook；per-signal metadata 写链串行、status 写链 per-token 串行（abstract §11.3）。
- 状态机：实例锁路径 `os.tmpdir()/richer-js-exp-<id>.lock`（abstract §9.6），`create_new(true)` 等价 `wx`；进程活性/命令行注入 `ProcessProbe`（生产 `/proc`/`ps`，macOS `ps`）；tmp 目录/pid/argv/platform 均注入（§2.2）。
- Web 边界：ExecutorService/manual-trades/live-wallets 的路由实现归 M6 `richer-web`（ledger `web.backend`）；契约类型/校验/错误文案由本 spec 锁定并在 fixture 共享；`richer-engine` 不依赖 `richer-web`。

### 8.2 外盘池发现遗留函数处置

**已按 Lead B1 关闭（原 O-7）**：`pool-discovery.js` 全部 API（含 watcher 不用的 `readTokenSymbol/readV3State/assertPoolMatches/anchorPool/readPoolSpot/sortTokens/enumerateCandidates/evaluateCandidate/discoverMainPool/discoverNativeRate`）与对应切片/测试/fixture 归 M4 `richer-collector`（external spec §2.3/§7.4/§8.1/§13）；全量迁移口径、`Date.now`/Clock 注入（DIV-M4-003）与 `QUOTE_DECIMALS` 隔离一律以 external spec 为准。本 spec 不定义、不裁剪、不重复。

### 8.3 对拍方法

1. **零 DB 单测（首选）**：每模块独立 `#[cfg(test)]` 用 trait mock（脚本化 RPC/Clock/TimerScheduler/Ws/Log/Db/Alert/Event）；复刻现有 JS 测试的断言值与错误文案。JS 侧已跑出的输出（`_test_*`，含 §9.3 基线红不得当回归依据）作为 oracle；对拍脚本 `scripts/rust-parity/compare.cjs` 比较结构化 JSON（非浮点/文案逐位一致；浮点 abs/rel ≤1e-9 且字符串化按 `jsnum` 规则）。
2. **JS↔Rust 双向 fixture 分类**（具体文件见 §8.4）：
   - 纯函数：`assertMinOut`（ratio/quoteOutUi/错误文）、`calculateAmountOut/In`、`_resolveRoute`（factory/router 桩映射→route+调用序）、`_evaluateBuyTax`（含 null→0 quirk）、`_keepBps`、`_estimateBuyTokenOut`、`_buyAmountFor`、`_manualTradePriceUsd`、`_isNonceError/_isAlreadyKnownError/_errorRawTx/_recoverTxFromAlreadyKnown`、`GmgnPreBuy`/`computePreBuyAttention`（仅 JS 参考，Rust 不迁）、`ObservationSignalService.evaluateCore`/配置校验、`_estimateBuyTokenOut`、`_liveGraduatedInfo`（DIV-M4-002 契约）、`_fetchBnbUsdOnce` 解析、`resolve_ankr_urls`/trailing/decoder **不在本 spec**（external spec §7.4）。
   - 签名/交易：`eng-live-legacy-signing-*.json`（固定测试私钥 + rawTx `{type:0,chainId:56,nonce,gasPrice,gasLimit,to,value,data}` → RLP/EIP-155 签名字节 + txHash；与 ethers v6 `Wallet.signTransaction`/`Transaction.from(raw).hash` 对拍；`eth_sendRawTransaction` 捕获）。
   - RPC 交互：录制/合成 JSON-RPC 请求/响应（`eth_call` 各 selector：decimals/balanceOf/allowance/approve/tryBuy/trySell/getTokenV8Safe/quoteExactInput/getAmountsOut/pair；`eth_gasPrice`/`eth_feeData`；`get_fee_data` 形状按 ethers v6 对 BSC legacy 实际调用录制确认）。
   - 引擎状态机：`eng-live-wallet-matrix-*.json`/`eng-live-buy-execution-*.json`/`eng-live-sell-execution-*.json`/`eng-recover-live-restore-*.json`/`eng-manual-queue-*.json`/`eng-live-div-safety-*.json`/`eng-gate0-*.json`/`eng-live-observation-*.json`/`eng-live-telegram-events-*.json`；外盘引擎接线 fixture `rust/fixtures/collector/external-market/external-market-wiring.json` 归 external spec §7.4（M5 沿用，不重录）。
3. **可脚本化 mock RPC / `ChainRpc` 注入契约（B8 必含能力）**：不依赖真实 BSC/本地链也可完整回放；必须支持“第 N 次调用返回 X / 抛指定错误 / 延迟 / 挂起 / 乱序完成”与并发到达 barrier（验证 4/3/2 路独立读在任一完成前全部发起）。**必注错误与边界形状**：
   - `_errorRawTx` 三源：`error.info.payload.params[0]` string、`error.transaction` string、`error.transaction.serialized`；无 raw null；
   - `already known`（带 raw → 恢复追踪不重发；无 raw → 不恢复）；`nonce too low`（有 raw/无 raw）；`nonce has already been used`/`NONCE_EXPIRED`/`replacement transaction underpriced`/`incorrect nonce`（命中）vs `gas price too low`（不命中）；
   - nonce 冲突 + `_pollTxResponse` 12 次全 miss（返回 null → reset 重试一次）/ 第 k 次命中（返回 tx）；
   - 通用广播错误但**链上已接收**（响应丢失）→ DIV-001 不重发；
   - `wait_for_transaction` 超时（`WaitErr::Timeout`/code TIMEOUT）vs 非 timeout 异常（原样传播，不吞成 timeout）；timeout 后 `getTransactionReceipt` 命中/返回 null（reset）/revert；
   - `get_transaction_receipt` 单次抛错 / 持续 null / status=0 / 先 null 后非空；WSS 快路径单次异常（DIV-002）与持续异常；
   - `get_fee_data` 抛错/零价/<0.01 gwei/高于 max/低于 max；`estimate_gas` 抛错/返回 0/超 hard cap/×1.3 溢出边界；
   - `get_transaction_count` 抛错/首次缓存失效/失败清缓存重取；`broadcast_raw` 抛错/返回 hash；
   - `freeze/waitForTransaction` 确定性推进：以注入 `Clock`/`TimerScheduler` 驱动（`fire_due` 推进 120ms fastPoll/150ms settle/500ms poll/10000ms 轮询窗/120000ms 总超时），**禁真实 `sleep`**；
   - `AddressCodec`：非法/混合大小写坏 checksum/私钥非法/长度错误等的 ethers v6 错误形状与文案。
4. **ABI 往返与解码（本地回放，不触网）**：ethers v6 `Interface.encodeFunctionData` 产出字节作 oracle，对照 Rust 编码器：FourMeme `buyTokenAMAP(address,uint256,uint256)=0x87f27655`、`buyToken(address,uint256,uint256)=0xe671499b`、`sellToken(uint256,address,uint256,uint256)=0x0da74935`、7 参 `=0xe63aaf36`、`approve(address,uint256)`；Flap `quoteExactInput((address,address,uint256))=0xfc847c2b`、`swapExactInput((address,address,uint256,uint256,bytes))=0xef7ec2e7`（元组含 `bytes permitData`）、`getTokenV8Safe(address)=0x62fafcca`；PCS `swapExactETHForTokens`/`swapExactTokensForETHSupportingFeeOnTransferTokens`/`getAmountsOut`；tryBuy/trySell 返回解码。`getTokenV8Safe` 返回 18 字段（0-based）：`buyTaxRate` index 12、`sellTaxRate` index 13（`_evaluateBuyTax` 回退 `tokenState[12]/[13]` 与按名字取等值）；ethers `Result` 可按名/索引取，Rust 按 ABI 字段顺序。
5. **错误文案/日志断言**：`execution_reason` 来自 trader 返回 error；全部错误/日志字符串逐字（中文标点/全角括号/空格/破折号/数字 JS 格式化）；三参 module 名（`FourMemeDirectTrader`/`FlapPortalTrader`/`PancakeSwapV2Trader`/`LiveAlert`/`GraduatedPcs`/`ManualTrade`/`ExternalMarket`/`SignalRowLost`/`_liveTradeRow`/`FourMemeWssTradingEngine`/`processSignal`）在 fixture 观察字段固定。
6. **性能/并发红线**：`_test_exec_parallel_rpc` 等价 barrier 测试（4/3/2 路读同时发起）；`_test_fast_nonce_manager` 并发两单 nonce 连续（5,6 / 7,8,9）且 `getNonce` 捕获 delta 同步；连续轮询用注入 scheduler；`_test_sell_settle_predicate` 的 150ms 读零重读用虚拟时钟。
7. **版本/SHA 闸门（红线 15）**：录制 fixture/对拍前断言 JS 目标路径在 baseline `093732b3` 零差异与 `specSha256`、Rust crate 版本、注册表版本（PT333/SPT8/FP183）；结果零效应先怀疑构建版本。外部模块对拍/验收一律走 external spec §10 清单（本 spec 不重复）。

### 8.4 fixture 需求（K5：统一 abstract §13.3/§16.2 engine fixture 体系；按 `fixture-index.json` 规则）

> **路径/schema 冻结（K5）**：M5 自有 fixture 一律落 `rust/fixtures/engine/fixtures/eng-*.json`（Gate0 共享 `eng-gate0-*.json`；live `eng-live-*.json`；quirk `eng-quirk-*.json`；恢复 `eng-recover-*.json`；手工 `eng-manual-*.json`），每个 case JSON **schema `m5-engine-case/v1`**（`input/script/expect`，abstract §13.3.2），并登记 `rust/fixtures/engine/index.json` 与 `rust/fixtures/engine/coverage.json`（sha256/areas/coverage）；**禁止再用 r2 平面文件名或 `fixtures/live/` 备用路径**。
>
> **外盘 fixture 例外（已实际录制，M5 引用不重录）**：`rust/fixtures/collector/external-market/**`（8 文件 / 450 cases，commit `8a6a7bf2`；含引擎接线 `rust/fixtures/collector/external-market/external-market-wiring.json` 88 cases）**唯一归 external spec §7.4/§10**（含 trailing/decoder/chain-configs/pool-discovery/ws-client/watcher/M5 接线；schema 为 collector 录制 schema `schemaVersion:1 + cases/expected`，**不是 `m5-engine-case/v1`**）；本 spec 不重列、不重录、不创建 `eng-external-*` 或 `rust/fixtures/engine/external-market-wiring.json`。M5 engine fixture 与上述 external 实录音互不替代。
>
> **r2 平面名 → engine fixture 映射（录制前按此表落盘；每个 case 独立文件，可拆 `-001..`）**：
>
> | r2 平面名（旧） | 冻结路径 / 文件模式（新） | case id 前缀 | area |
> |---|---|---|---|
> | `pre_trade_check.json` | `rust/fixtures/engine/fixtures/eng-live-pre-trade-check-*.json` | `eng-live-pre-trade-check-*` | live |
> | `gas_bid.json` | `rust/fixtures/engine/fixtures/eng-live-gas-bid-*.json` | `eng-live-gas-bid-*` | live |
> | `nonce_recovery.json` | `rust/fixtures/engine/fixtures/eng-live-nonce-recovery-*.json` | `eng-live-nonce-recovery-*` | live |
> | `balance_settle.json` | `rust/fixtures/engine/fixtures/eng-live-balance-settle-*.json` | `eng-live-balance-settle-*` | live |
> | `base_trader_quirk.json` | `rust/fixtures/engine/fixtures/eng-quirk-base-trader-*.json` | `eng-quirk-base-trader-*` | quirk |
> | `legacy_signing.json` | `rust/fixtures/engine/fixtures/eng-live-legacy-signing-*.json` | `eng-live-legacy-signing-*` | live |
> | `tx_seen_receipt_race.json` | `rust/fixtures/engine/fixtures/eng-live-tx-seen-receipt-race-*.json` | `eng-live-tx-seen-receipt-race-*` | live |
> | `flap_tax_quote.json` | `rust/fixtures/engine/fixtures/eng-live-flap-tax-quote-*.json` | `eng-live-flap-tax-quote-*` | live |
> | `flap_conversion.json` | `rust/fixtures/engine/fixtures/eng-live-flap-conversion-*.json` | `eng-live-flap-conversion-*` | live |
> | `pcs_route.json` | `rust/fixtures/engine/fixtures/eng-live-pcs-route-*.json` | `eng-live-pcs-route-*` | live |
> | `fourmeme_abi.json` | `rust/fixtures/engine/fixtures/eng-live-fourmeme-abi-*.json` | `eng-live-fourmeme-abi-*` | live |
> | `div_m5_live_safety.json` | `rust/fixtures/engine/fixtures/eng-live-div-safety-*.json` | `eng-live-div-safety-*` | live |
> | `dust_close.json` | `rust/fixtures/engine/fixtures/eng-live-dust-close-*.json` | `eng-live-dust-close-*` | live |
> | `record_trade_clamp.json` | `rust/fixtures/engine/fixtures/eng-live-record-trade-clamp-*.json` | `eng-live-record-trade-clamp-*` | live |
> | `decimal_parity.json` | `rust/fixtures/engine/fixtures/eng-live-decimal-parity-*.json` | `eng-live-decimal-parity-*` | live |
> | `crypto_vectors.json` | `rust/fixtures/engine/fixtures/eng-live-crypto-vectors-*.json` | `eng-live-crypto-vectors-*` | live |
> | `wallet_matrix.json` | `rust/fixtures/engine/fixtures/eng-live-wallet-matrix-*.json` | `eng-live-wallet-matrix-*` | live |
> | `buy_execution.json` | `rust/fixtures/engine/fixtures/eng-live-buy-execution-*.json` | `eng-live-buy-execution-*` | live |
> | `sell_execution.json` | `rust/fixtures/engine/fixtures/eng-live-sell-execution-*.json` | `eng-live-sell-execution-*` | live |
> | `restore.json` | `rust/fixtures/engine/fixtures/eng-recover-live-restore-*.json` | `eng-recover-live-restore-*` | recover |
> | `manual_queue.json` | `rust/fixtures/engine/fixtures/eng-manual-queue-*.json` | `eng-manual-queue-*` | manual |
> | `executors_routes.json` | `rust/fixtures/engine/fixtures/eng-manual-executors-routes-*.json` | `eng-manual-executors-routes-*` | manual |
> | `manual_trades_routes.json` | `rust/fixtures/engine/fixtures/eng-manual-trades-routes-*.json` | `eng-manual-trades-routes-*` | manual |
> | `gate0_failfast.json` | `rust/fixtures/engine/fixtures/eng-gate0-*.json`（多条 `eng-gate0-*`，共享 M2-T3） | `eng-gate0-*` | gate0 |
> | `observation.json` | `rust/fixtures/engine/fixtures/eng-live-observation-*.json` | `eng-live-observation-*` | live |
> | `telegram_events.json` | `rust/fixtures/engine/fixtures/eng-live-telegram-events-*.json` | `eng-live-telegram-events-*` | live |
> | `default_projection_zero_call.json` | `rust/fixtures/engine/fixtures/eng-live-default-projection-zero-call-*.json` | `eng-live-default-projection-zero-call-*` | live |
>
> 说明：`eng-gate0-*` 的 fail-fast expect 形状与 M2 §7.3 共用（`exit='startup_fail_fast'` + `error_code`/`error_contains`/`call_counts`）；其余 case 按 abstract §13.3.2 录制；每个 fixture 的 `coverage` 须与 `index.json`/`coverage.json` 汇总一致，由 `fixture_runner` + `check-m5-coverage.cjs` 机检（abstract §13.3.5）。以下「小型」清单已按新名书写，括号内保留旧平面名便于对读。

- **小型（进 git `rust/fixtures/engine/fixtures/`；schema `m5-engine-case/v1`；≤256 KiB/文件）**：
  - `eng-live-pre-trade-check-*.json`：assertMinOut 正/边界（恰 0.5）/四错误分支 + BURNIE `ratio=0.001410`。
  - `eng-live-gas-bid-*.json`：`_resolveGasPrice/_applyGasBid/_resolveGasLimit` 表（输入 feeData/chainPrice/max/strategy/mult/min/estimate/fallback/cap → 输出；`4x/0.2` 0.05→0.2、0.1→0.4、3→10 gwei；`0/0`；estimate 失败不钳）。
  - `eng-live-nonce-recovery-*.json`：错误 shapes（already known/nonce too low 有/无 raw/NONCE_EXPIRED/transaction serialized）、raw tx hex→hash、provider 12 次轮询 miss/第 k 次命中、reset 重试一次；并发 nonce 5,6/7,8,9。
  - `eng-live-balance-settle-*.json`：v36 事故读序列、short interval、budget exhausted（买 0→估算；卖 after==before→gasCost）、retryMs=0、卖出预算耗尽 quirk。
  - `eng-quirk-base-trader-*.json`：`BaseTrader` 直接构造抛 `Failed to initialize provider: this.log is not a function`（B6.8）、`validateConfig` 形状、`getTokenDecimals` 返回 bigint、gas/balance 文案。
  - `eng-live-legacy-signing-*.json`：固定测试私钥 + legacy rawTx 字段 → RLP/EIP-155 签名字节/txHash；ethers v6 `Transaction.from(raw).hash`；`eth_sendRawTransaction` 捕获；EIP-155 chainId 56/type 0 字段缺失/多余报错形状。
  - `eng-live-tx-seen-receipt-race-*.json`：TxSeenSignal notify/waitFor 超时唤醒/`pendingCount`；`_awaitReceipt` fastPoll 首查异常/超窗永续 pending/waitForTransaction timeout+回查成功或 null(reset)/revert(status 0)/正常；WSS seen 快路径；**DIV-M5-LIVE-002**（WSS 后首次 receipt 抛 RPC 瞬态错，JS 基线 reject vs Rust 回落 waitForTransaction 成功、广播次数不变、reset 0、行落库）；两 trader 同构。
  - `eng-live-flap-tax-quote-*.json`：getTokenV8Safe 响应样例（含字段序/缺失/非数/**null→0 quirk**：`tokenState=null`、`{[12]:null,[13]:0}`、`{buyTaxRate:null}`）、`_evaluateBuyTax` 边界 300/300 放行 301 拒、`_keepBps` 与 minOut anchor 例（蓝蛙 498800/551500.82/5% → 473860e18）。
  - `eng-live-flap-conversion-*.json`：T425 两段式买入/卖出输入/调用序/minOut/结果（含 `0x6a855977` 嵌套错误形状、二段失败错误含「留存钱包/留存」）。
  - `eng-live-pcs-route-*.json`：路由用例（权威 quote/枚举选优/无 WBNB 中转/缓存/失效/零地址）+ PCS 二跳卖出单位（羊高 `335368.430480834` → `2060696219749325`）+ AMM 计算（`906610893880149131`/`1114454474534715257`）+ 异常转 `{success:false}`。
  - `eng-live-fourmeme-abi-*.json`：ABI calldata 编码预期（实测 selectors `0x87f27655/0xe671499b/0x0da74935/0xe63aaf36`、approve、tryBuy/trySell 返回）、6 位截断（大数 `…543210n→…000000000n`）、卖 0 防护、正常路径字节对拍；**失败路径仅 JS 基线对照（DIV-001）**。
  - `eng-live-div-safety-*.json`：**DIV-M5-LIVE-001/002/003** 三组完整 fixture（结构化 expected+log+alert+calls）：001 首败 1 次尝试/零回退方法调用/零第二笔广播/error 日志/失败结果/连败冷却；002 回落后成功/无 reset/广播不变；003 firstError→reconcile 抛错→隔离返回/trade 必落/streak 不增/alert 一次/买不重买卖不重卖；secondError 返回 null 仍成功收口；JS 基线仅对照字段 `divergence` 标注。
  - `eng-live-dust-close-*.json`：ELON2028 账面/链上/价格/bnbUsd/阈值序列与 trade 行元数据（expectedNativeOut **`3.33871591731095e-19`**、trade inputAmount `3e-11`、outputAmount `0`、dustClose true）；正常/无锚/onChain=0 externalDisposal/部分卖/线 0 关门。
  - `eng-live-record-trade-clamp-*.json`：GROK 907/906、1e-9 边界（钳/1.0000001e-9 不钳）、真超卖 150→100（不钳→二次 fail null）、Insufficient cash 走对账后重试、DIV-003 对账抛错隔离。
  - `eng-live-decimal-parity-*.json`：引用 external §8.4 的 `DecimalSpec{20|60}`/jsnum 硬约束用例（tie `24.999999999999999999`、60 位长串、1e-400、toNumber 正确舍入、toFixed `1.005→1.01`、无效构造文案）+ **M5 表达式**：`qtySold=new Decimal(holding.amount).mul(sellPct).toNumber()`、`legProceedsUsd=new Decimal(bnbReceived).mul(bnbUsd).toNumber()`、`expectedNativeOut=Decimal(qtySold).mul(price).div(bnbUsd).toNumber()`、`expectedOutRaw=BigInt(new Decimal(expectedOut).mul(1e18).toFixed(0))`、ELON2028 `3.33871591731095e-19`、妹珠 `609760.8506852507`/`609757.6680599683`。
  - `eng-live-crypto-vectors-*.json`：固定 ENCRYPTION_KEY 的 encrypt/decrypt（新格式 salt=16 hex、旧格式 2 段 salt='salt'、坏格式 `a:b:c:d`/`zz:zz:zz` **最终 message 恒 `数据解密失败`**、内层保留 `无效的加密数据格式` 日志）、`encryptConfig/decryptConfig`、缺 key 解密失败、`isEvmPlainPrivateKey` 宽松嗅探边例（`0x`+64 任意字符 true）。
  - `eng-live-wallet-matrix-*.json`：`_initializeLiveTrader` 钱包源矩阵（executor/privateKey/两者互斥/缺配置/BSC 校验/executor 加载失败/解密失败/地址不一致/config 直配/RPC 解析三级/皆无公共节点/gas&tax 透传/双平台 shareSigner 顺序/单平台不 share/`_liveTraderFor` 未知 throw/PCS 懒加载单例 shareSigner/`reserveNative` 三级与 base 遮蔽 O-23 固化/BAW 分支不可达）。
  - `eng-live-buy-execution-*.json`：`_executeBuyLive` 全分支（金额 0、卡牌 quota、持仓上限仅新开仓、prefetch 命中/失效/epoch 过期、余额门含 reserve、expectedTokenOut 缺失 fail-closed 计连败、trader 失败/preflightReject 不计熔断/警告必打、实际成交估算兜底、成交数量无效早退不记连败、成功 Trade/metadata/pointType/cardTrade/roundLedger/清连败/`_buyingTokens` 释放、DIV-003 记账/对账抛错不判失败/不重买）。
  - `eng-live-sell-execution-*.json`：`_executeSellLive` + `_executeSell`（externalDisposal 先于粉尘、粉尘门严格<、毕业票 PCS 路由 quote 只取 gradInfo、gang 不可达、trader 抛异常转失败、成功 Trade/ledgerQty 全清精确清零、onChain 钳制、余额差预算耗尽记 gasCost quirk、**DIV-003 不判失败/不重卖**、失败冷却/连败/5 次熔断/长冷却+告警、成功清冷/清连败、全清 card/round 账本/外盘 disarm、`_closeDustPosition`、`_registerBuyFailure` 触发/不触发）。
  - `eng-recover-live-restore-*.json`：`_loadHoldingsLive`（trades 升序重放/卡账本独立/链上余额 0 跳过/偏差>1% 告警/现金对账/空仓恒日志/外盘注册含 DIV-M4-001 降级态/DIV-M4-002 quote±dexPool 补全）、`_restoreHeldTokenPoolState`（platform 单平台回落/双平台缺列 null/锚点/buyPrice/buyTime/pointType）、`_syncHoldings`（5min 只告警不改账）、`_reconcileLiveCash` 公式/错误。
  - `eng-manual-queue-*.json`：`_consumeManualTrades`（TTL pending→expired/executing→failed CAS 文案、executing 未超时跳过、CAS 空不执行、买卖互斥留 pending）、`_processManualTradeRequest`（FA 无价/pool 无票双门 fail-closed、价格两级回退、终态 result/error 写回）、`_executeManualBuy`（cards/amountBnb 信号形状、成功链 markAsBought/setBuyState/pointType/status/预取/连败）、`_executeManualSell`（cards 计算、全清 cardTrade、live 无价允许、virtual 拒、毕业 PCS 路由/`traderOverride`、锁拦截：卖锁拦自动不拦手动、买锁入口+执行前、手动买 bypass）、`_saveManualSignal`/`_finalizeManualSignal` 异常不误报失败。
  - `eng-manual-executors-routes-*.json`：ExecutorService CRUD/SAFE_COLUMNS 永不回 auth_token/23505/PGRST116/update 空 patch/remove linked live 实验保护/错误 status；路由 GET/POST/PUT/DELETE 校验表（**PUT 不校验 name/auth_token，仅 address 非空正则、reserve_native 非空非负**）/错误透传；`/api/live-wallets` 去重/source/不泄密/错误 500。
  - `eng-manual-trades-routes-*.json`：POST 全部校验/硬上限 cards 1..1000/amountBnb ≤100/sellPct (0,1]/二选一/experiments 列 `experiment_name`/backtest 400/token 不在池 400/insert 字段/null 语义/201 warning；GET 50 条列/错误 500；PUT 卖/买锁文案与 token 池校验。
  - `eng-gate0-*.json`：E1 gang（config/resolved/token meta；未知平台回落不拒）；E2 模块非 v2 聚合（M3 helper 文案）；E2b U1/U2/U3 完整/缺失/无门纯 condition；E3 四字段（buy+sell）；E4 三字段含 `narrativePrefetchCondition`（buy+sell）；E5 实验 own `preBuyCheck` vs base 根对象不拒；E6 permanentBlock；E7 OPB（根键/experiment ws 段触发、base false 不触发）；E8 五服务（gmgnPreBuy/gmgnWalletStats/accountHealthCheck/gmgnEntryCheck + 各段/根键）显式 enabled 拒启 + **observationSignals 不拒启**（例外走 §4.10.6.1）；E10 corpusEnrich base true 不拒；E11 backtest 键忽略；合法路径零停用服务调用 spy=0；错误码/聚合头/顺序逐字。
  - `eng-live-observation-*.json`（**无条件必含，不标注若迁**）：默认缺段/false 零构造零调用；配置校验非法/值越界/非整数 throw；**引擎 catch → `_observationService=null`+error 日志 `观察信号机制启用失败，本次不启用: ...`+进程/交易继续**；`init()` 分页 1000/页重建/查询错 throw；`evaluateCore` 真值表（bought/cap/conditions/interval/trigger both/narrative/marketcap/rating/index/严格>`threshold`）；`_save` 行 shape（OBSERVE/hold/confidence null/不写 execution_status/metadata.observation 六键/trendFactors/reason 文案）；`_onFactorsUpdated` 挂载点顺序/同步不 await/Backtest 零接线/stop 无显式 destroy。
  - `eng-live-telegram-events-*.json`（旧 `telegram_events.json`，expected 按 §4.10.4 源码契约**重录**）：`TelegramNotifier` 路径 `src/services/TelegramNotifier.js`；构造 `enabled=(config.enabled===true)&&!!(botToken&&channelId)`/字段 `dbManager/apiUrl/webBaseUrl/gmgnBaseUrl`/缺凭证仅 enabled===true 时 console.warn 一次；`sendMessage` disabled 返回 null + payload `{chat_id,text,parse_mode:'Markdown',disable_web_page_preview:true}` + HTTP 非 2xx 或 ok!==true 抛；`sendWithRetry` 3 次尝试仅 2 次退避 **2s、4s**（无 1s），耗尽 throw lastError；`sendSignalNotification(signal, experimentInfo)` 无 type 按 `signal.action==='buy'` 分流；`buildGMGNUrl(token, chain)`；`sendStatsNotification(experimentId, experimentName, stats, mode)` 4 参；`testConnection` 无 getMe、成功 true/失败 rethrow；`_getBuySignalIndex(signal)` 失败回退 null；`_notifyLiveAlert` 必打 `LiveAlert` error（形状按 §4.10.4）+ 发送失败 warn 不阻断；`ExperimentEventService.createEvent(signal, experimentInfo)` 列 `experiment_name`/`experiment_mode`、返回 undefined、`experimentInfo` 必填、buy/sell summary/details 条件键、`sellPrice=tf.currentPrice`、`executionReason` 仅 `!executed` 且非空写、URL、异常吞掉并 log。
  - `eng-live-default-projection-zero-call-*.json`：FA 默认投影（`issuerAccountState=null`；`gmgnEntryChecked=0`、`gmgnEntryPresent/SmartWallets/WhaleWallets/RenownedWallets=null`；metadata 无 gmgnPreBuy/gmgnEntryObs/pointType 键；无服务调用 spy=0），oracle 对齐 M1 FA 默认表/pointtype-arm-matrix。
- **大型/需 182 录制（索引进 git，文件在 182；规则同 external §7.3 / fixture-index.json）**：
  - 真实交易日 RPC 响应回放包（eth_call 各 selector、tryBuy/trySell、getAmountsOut、receipt、feeData；含成功、revert（Flap `0x6a855977`、minOutputAmount、insufficient）、timeout、nonce 恢复形状、广播响应丢失但链上已接收）——按请求形状脱敏，进 `large-manifest` 记录 sha256/specSha256/baselineCommit；
  - 真实 live 实验 trades/experiment_tokens 导出（`_loadHoldingsLive` 恢复对拍，脱敏/仅测试数据）；
  - 记录的一个端到端 live 模拟回放（mock RPC 驱动 `_executeBuyLive`/`_executeSellLive`/`_consumeManualTrades`/外盘接线回调，验证 trade 行/信号 metadata/告警序列/文件行序；外盘 pool 日志回放归 external spec，不重复）。

---

## 9. 验收测试清单

### 9.1 rust 单测命名建议（按模块）

| 单元测试文件/函数（建议） | 覆盖点 | fixture/oracle |
|---|---|---|
| `traders::pre_trade_check::tests` | assertMinOut 全分支/边界/BURNIE/参数契约 | `eng-live-pre-trade-check-*.json`；`_test_live_hardening` [1] |
| `traders::nonce::tests` | FastLegacyNonceManager sendTransaction/并发/reset/prefetch/stageHook/契约错误；BaseTrader `_nonceGuard` 全分支（already known/nonce 取证/多端点/重试一次/无 raw fail-closed） | `eng-live-nonce-recovery-*.json`；`_test_fast_nonce_manager`、`_test_nonce_manager` |
| `traders::gas::tests` | `_resolveGasPrice` 动态/下限/钳制/pinned/竞价；`_resolveGasLimit` fixed/estimate/cap/失败回退/未钳 | `eng-live-gas-bid-*.json`；`_test_gas_dynamic` |
| `traders::base::tests` | `_settleBalanceRead`、`_assertDecimals18`、`_startPreApprove`/`_awaitApproveReceipt`、`_isNonceError`、`_errorRawTx`、shareSignerFrom、setWallet、BaseTrader 直接构造 quirk | `eng-live-balance-settle-*.json`、`eng-quirk-base-trader-*.json`；`_test_sell_settle_predicate`、`_test_live_decimals_guard`、`_test_preapprove`、`_test_approve_max_grant`、`_test_live_buy_amount_denomination`（基线红测试债，不以它作回归门） |
| `traders::receipt::tests` | TxSeenSignal + `_awaitReceipt` race/fastPoll/wssSeen/超时/revert/无 signal 路径/错误传播 + **DIV-M5-LIVE-002 捕获回落** | `eng-live-tx-seen-receipt-race-*.json`、`eng-live-div-safety-*.json`；`_test_tx_seen_receipt`；Rust `receipt_wss_transient_error_falls_back_wait_for_transaction_div_002` |
| `traders::factory::tests` / `traders::it` | ITrader/TraderFactory 注册建/错误文案/默认 config/getFactoryInfo（无 gang）/`index` 导出集合 | `eng-live-nonce-recovery-*.json`/`eng-live-wallet-matrix-*.json`；§3.1/§3.2 文案 |
| `traders::four_meme::tests` | ABI 编码（实测 selectors）、buy 并行/quotes/L1、**DIV-M5-LIVE-001 单发契约（无回退/无第二笔）**、sell 舍入/钳制/卖0/approve/L1/minFunds/实收、getPoolInfo/quotePrice/checkLiquidity/getTokenPrice/getTokenDecimals(bigint) | `eng-live-fourmeme-abi-*.json`、`eng-live-div-safety-*.json`；`_test_live_hardening` [2][3]、`_test_fourmeme_actual_received`、`_test_live_decimals_guard`、`_test_exec_parallel_rpc` [4][5]；Rust `fourmeme_fallback_forbidden_div_001` |
| `traders::flap::tests` | tax guard（含 null→0 quirk）、quote 方向、minOut anchor、直连买/卖、实收、ppm；非 BNB 两段式买/卖全分支；并行读屏障；错误文案 | `eng-live-flap-tax-quote-*.json`、`eng-live-flap-conversion-*.json`；`_test_flap_tax_guard`、`_test_flap_minout_signal_anchor`、`_test_flap_quote_conversion`、`_test_live_hardening` [3]、`_test_exec_parallel_rpc` [1][2] |
| `traders::pancake_v2::tests` | `_resolveRoute` 全用例/缓存失效；calculateAmountOut/In；sell 二跳单位/minOut 0.96/税币/异常转失败；ensureAllowance/approve/safeEstimateGas/getOptimalGasPrice；buy 路径；preTransactionValidation；verifyTokenTransfer；buy/sell decimals 门 | `eng-live-pcs-route-*.json`；`_test_pancake_v2_route`、`_test_pancake_v2_sell_quote_units` |
| `abstract::live::wallet_tests` | `_initializeLiveTrader` 钱包双源/互斥/BSC 检查/解密失败/地址不一致/reserve 三级(O-23 遮蔽)/RPC 解析/双平台 map/shareSigner/PCS 懒加载 | `eng-live-wallet-matrix-*.json`；`_test_live_executor_loading`、`_test_live_dual_platform` |
| `abstract::live::execute_tests` | `_executeBuyLive` 全分支（preflightReject/余额不足/持仓上限/prefetch/expectedTokenOut/成交估算/pointType metadata/熔断/成交数量无效早退）；`_executeSellLive`（externalDisposal→dust→graduation PCS→失败/冷却/熔断、ledgerQty、钳制、gasCost quirk、trader 抛异常）；`_closeDustPosition`；`_registerBuyFailure`；`_estimateBuyTokenOut`；`_buyAmountFor`；`_liveRecordTrade` 钳制 + **DIV-M5-LIVE-003 对账隔离**；`_liveSaveTradeRow`/`_awaitSignalRowReadyForTrade` | `eng-live-buy-execution-*.json`、`eng-live-sell-execution-*.json`、`eng-live-dust-close-*.json`、`eng-live-record-trade-clamp-*.json`、`eng-live-div-safety-*.json`；`_test_live_dust_close`、`_test_live_record_trade_clamp`、`_test_live_trade_row_lost`、`_test_live_buy_failure_observability`、`_test_live_buy_amount_denomination`（基线红测试债）、`_test_live_restore_point_type`；Rust `record_trade_reconcile_throw_isolated_div_003` |
| `abstract::recover::live_tests` | `_loadHoldingsLive` 重放/排序/卡账本/链上余额对账/偏差/0 跳过/现金对账/空仓日志/外盘注册（DIV-M4-001/002）；`_restoreHeldTokenPoolState` platform 回退/锚点；`_syncHoldings` 告警；`_reconcileLiveCash` | `eng-recover-live-restore-*.json`；`_test_live_restore_point_type`、`_test_live_dual_platform`（恢复 platform） |
| `abstract::manual::tests` | `_consumeManualTrades` TTL/CAS/互斥/锁镜像；`_processManualTradeRequest` 双门；`_executeManualBuy/_executeManualSell` cards/全清/pcs/虚拟/live 无价；`_saveManualSignal/_finalizeManualSignal`；HTTP 校验（routes） | `eng-manual-queue-*.json`、`eng-manual-trades-routes-*.json`；`_test_manual_trade_queue`（基线红：桩缺 markBoughtByPointType，修桩另立任务） |
| `abstract::signals::latency_trace_tests` | `_enqueueSignalInsert` 重试/等待表；`_queueSignalMetadataWrite` 串行/异常/终态等待；`_updateSignalStatus` 形状（tradeResult.reason/execution_*）；`_signalRowCache` FIFO/缓存失效；latencyTrace 全函数/summarize | `_test_signal_meta_queue`、`_test_signal_metadata_cache`、`_test_live_buy_failure_observability`、**`_test_latency_trace`（27/0）** |
| `abstract::external::bridge_tests` | 引擎 arm/disarm/retry/onPrice/trigger/接管闸/全清 disarm/失败保留/DIV-M4-001 degraded/DIV-M4-002 restore DB 补全/降级态恢复毕业钩子/PCS quote 来源 | **external spec §10.1 验收清单 + `rust/fixtures/collector/external-market/external-market-wiring.json`**；`_test_external_trailing_exit`（JS 回归锚） |
| `lock::tests` | 抢锁/held/unknown-alive/stale(死 pid/损坏/pid 复用)/3 轮失败/释放/文案 + 入口接线 | **`_test_experiment_instance_lock`（19 pass / 0 fail，直接 oracle）** + Rust fixture（`ProcessProbe/String`/临时目录注入，不 kill 真实进程；abstract §9.6） |
| `support::crypto::tests` | Node 兼容 encrypt/decrypt 新旧格式/错误（最终 `数据解密失败`）/encryptConfig/decryptConfig/isEvmPlainPrivateKey | `eng-live-crypto-vectors-*.json` |
| `support::executors::tests` | ExecutorService CRUD/关联删除/SAFE_COLUMNS/路由校验表（含 PUT 收窄）/live-wallets 去重/不泄密 | `eng-manual-executors-routes-*.json`、`eng-manual-trades-routes-*.json`；`_test_executors_routes`（41 pass；M6 路由实现参考） |
| `support::observation::tests` | 配置校验/init 分页/evaluateCore/_save 行/引擎 catch 不 fail-fast/默认关零调用/Backtest 零接线 | **`eng-live-observation-*.json`（无条件必含）**；`_test_observation_signals`（44 通过）、`_test_observation_config`（41 通过） |
| `support::telegram::tests` / `support::event::tests` | TelegramNotifier payload/retry/disabled/no-cred warn/format；`_notifyLiveAlert` error 必打+吞异常；ExperimentEventService buy/sell shape/URL/executed/异常吞 | `eng-live-telegram-events-*.json` |
| `gate0_live_boundary::tests` | E1–E11 中 live 面（gang/默认关服务/legacy 字段/config/corpusEnrich 不误拒/Observation 例外）零调用 spy + 错误码/聚合顺序/文案 | `eng-gate0-*.json` + abstract §3.6 fixtures |
| `default_projection::tests` | FA 默认投影 6 键（`issuerAccountState=null`；`gmgnEntryChecked=0`、其余 4 键 null；无 gmgnPreBuy/pointType 键）+ 默认关服务零调用 spy（**不建 shim/no-op**） | `eng-live-default-projection-zero-call-*.json`；`pointtype-arm-matrix.json` factorKeys |

### 9.2 JS↔Rust 对拍对应用户/QA 操作

- 全部纯函数类：Rust 单测表驱动生成 JSON（input→output/error），JS 侧用相同输入调用对应 JS 函数生成 JSON，`node scripts/rust-parity/compare.cjs --js ... --rust ...`；错误文案与数值格式逐位一致。外盘纯函数/decoder/trailing/watcher 对拍按 external spec §10（本 spec 不重复）。
- 链上交互类：trait mock 驱动 Rust；JS 侧以现有 `_test_*` 桩同构驱动（零 DB 零网络）；比对调用序列/参数（ABI calldata hex、value、gasPrice/gasLimit、nonce、minOut、文案、trade/signal metadata 结构、broadcast 次数、reset 次数、alert 次数）。
- **安全偏离 DIV-M5-LIVE-001/002/003**：fixture 同时记录 JS baseline（仅对照）与 Rust 契约期望；断言顺序/次数/日志/alerts/streak/冷却；不放宽为「默认复刻」。
- 停用服务默认投影：`eng-live-default-projection-zero-call-*.json`（FA 默认因子表导出 vs JS FA 默认表 + 停用服务调用 spy=0）；**Gate 0 正反例**：`eng-gate0-*.json`（错误码/聚合顺序/文案/零部分副作用）；**Observation 例外**：`eng-live-observation-*.json` 验证显式 enabled 不 fail-fast、非法配置被引擎 catch 后继续运行。
- 基线红测试不进入对拍 oracle；对应行为以 §8.4 fixture（由零 DB 零网络 JS harness 从基线的纯函数/桩路径录制）替代。

### 9.3 现有测试基线与本次实测（2026-12-24，本地零 DB 零网络；QA 独立重放 + 补列锚）

**已跑且绿（本模块相关 + excluded-candidate 补列；共 40：35 原始绿 + 3 补列绿 + 2 excluded 补绿；其中 excluded-candidate 5 个不计 M5 回归）**：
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
| `_test_external_trailing_exit` | 8 通过（M4 external 权威；本表仅作 M5 接缝参考） |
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
| `_test_external_market_watcher` | 8 通过（M4 external 权威） |
| `_test_live_prefilter_parity` | 24 通过 |
| `_test_observation_signals` | 44 通过（默认关服务；范围内迁移） |
| `_test_observation_config` | 41 通过 |
| `_test_gmgn_entry_check` | 43 通过（excluded-candidate） |
| `_test_account_recheck_engine` | 18 通过（excluded-candidate） |
| `_test_gang_live_wiring` | 25 通过（excluded-candidate；不迁） |
| **`_test_experiment_instance_lock`（补列）** | **19 pass / 0 fail（exit 0）** — lock 直接 oracle |
| **`_test_latency_trace`（补列）** | **27 通过（exit 0）** — latencyTrace oracle |
| **`_test_fa_prefilter`（补列）** | **40 断言（exit 0）** — FA preFilter 配套 oracle |
| `_test_gmgn_wallet_stats_layer`（excluded 补列） | 19/0（excluded-candidate） |
| `_test_gmgn_wallet_stats_service`（excluded 补列） | 39/0（excluded-candidate） |

> 计数：绿 40 = 原 35 + 补列 3（instance_lock/latency_trace/fa_prefilter）+ excluded 补 2；excluded-candidate 共 5（`_test_gmgn_entry_check`/`_test_account_recheck_engine`/`_test_gang_live_wiring`/`_test_gmgn_wallet_stats_layer`/`_test_gmgn_wallet_stats_service`）不计 M5 实现回归；`_test_gmgn_prebuy` 为 excluded-candidate 红（见下 #3）。

**基线红（共 5 个；已定位原因；存量 JS 测试债/桩漂移，不阻塞本 spec、不当作实现回归依据）**：
1. `test/_test_live_buy_amount_denomination.cjs`：15 passed / 1 failed — T4b 断言日志含 `重读一次`（旧固定睡眠文案），当前实现（P0-4 短间隔轮询）输出 `⚠️ 买入 token 余额差 0xa4b89cd6 读零疑似 RPC 滞后，150ms 间隔重读（总预算 1ms）`。测试文案过期；核心 T4a/T5/T6/T7 绿。
2. `test/_test_manual_trade_queue.cjs`：在 [6] 手工买成功链失败（`signal 终态 executed`、`终态 success` + 随后 TypeError `Cannot read properties of undefined (reading 'tradeId')` @测试 L357）— 测试 stub `_factorAggregator` 未提供 `markBoughtByPointType`（T240 新增调用点，`FourMemeWssTradingEngine L5407`），`_executeManualBuy` 在 success 分支抛 TypeError 被外层 catch 转失败。属测试桩过期；实现须保留 `markBoughtByPointType` 调用。
3. `test/_test_gmgn_prebuy.cjs`：62 passed / 1 failed — E9 断言模板版本 `/static/js/experiment_signals.js?v=505`，实际模板 `experiment_signals.html:467` 为 `v=531`（且注释写 460），源码锁过期；excluded-candidate 模块。
4. `test/_test_trader_trades.cjs`：22 passed / 21 failed — web-server 路由源码锁（C2~C6 等，web 后端已变更）；归 M6 web/trader 详情页，不属本 spec 交易执行层。
5. **`test/_test_graduated_pcs_routing.cjs`（补列，第 5 红）**：前 24 断言通过后在用例 4.6（`_executeManualSell`）`CRASH TypeError: Cannot read properties of undefined (reading 'getToken')` at `FourMemeWssTradingEngine.js:5513`（测试桩未构造 `_tokenPool`）；external spec §1.2 已登记，非 PCS 路由行为失败。

> **5 红处置（O-19 闭合）**：均登记为存量基线红（测试桩/文案/源码锁漂移），**不由本 spec 夹带修 JS 测试**；若 QA/研发要修桩/文案单独开任务；Rust 对拍以 §8.4 fixture（等价零 DB harness）替代红测试 oracle；实现不得把红测试当回归依据。

**未单独测试 / 需新增 fixture（Rust 侧）**：`CryptoUtils`（JS 仅由 executor/loading 间接覆盖，需 `eng-live-crypto-vectors-*.json` 直接向量）、`BaseTrader` 若干未用方法（calculateRecommendedAmount/estimateGas/checkTransactionStatus/waitForTransactionConfirmation/formatAmount/parseAmount）、`_syncHoldings`、`ensureAllowance`/`approveToken`/`_safeEstimateGas`/`getOptimalGasPrice`/`_preTransactionValidation` 分支细节、`_prefetchLiveNonce`/`_nativeBalancePrefetch` 时序、`_consumeManualTrades` 全绿路径（基线红 stub 所致，Rust 用 `eng-manual-queue-*.json`）、TelegramNotifier/ExperimentEventService 契约（`eng-live-telegram-events-*.json`）、Gate 0 E1–E11 live 面与零调用（`eng-gate0-*.json`）、Observation 引擎 catch 继续运行（`eng-live-observation-*.json`）、DIV-M5-LIVE-001/002/003（`eng-live-div-safety-*.json`）、钱包/买卖执行/恢复/路由契约 fixture（§8.4）。**外盘模块单测/无现成专测项（AnkrWsClient 等）归 external spec §10.1，不列本表**；`instance-lock`/`latency_trace`/`fa_prefilter` 已有直接 oracle（上表补列），无需再称「无现成单测」。

---

## 10. OQ 状态表（24 项；按 Lead 裁定 + QA 预审闭合）

> 统计：**24 CLOSED / 0 OPEN**（O-15 已由 Lead 2026-12-24 裁定闭合：方案 A 自研精确十进制 + 自研 U256 + 仅 adapter/support 层批准锁定版本的 async/网络/EVM/加密依赖）。已裁定 JS quirk 默认 parity 复刻；偏离 JS 的可观察行为必须有 Lead 已登记 DIV（DIV-M5-LIVE-001/002/003、DIV-M5-CORPUS、DIV-M4-001/002/003）。

| OQ | 事项 | 裁定/落点（本 spec 条款） | 状态 |
|---|---|---|---|
| O-1 | ledger 归属/范围 | 按 B1/§0.4 定案：external-market crate/ledger 以 `collector.external-market`（M4 `richer-collector`）为准；本 spec 目标 `engine.traders`/`engine.core` live 面（ledger 既有条目 crate=`richer-engine` M5）；executors/manual/live-wallets 路由实现归 M6 `richer-web`（`web.backend`），本 spec 锁契约；若 Lead 另拆 ledger 条目由 Lead 登记，不改变本 spec 范围 | **CLOSED（Lead B1/B2）** |
| O-2 | gang 边界 | Gate 0 E1 fail-fast（config/resolved platforms/token meta）；TraderFactory 不注册/不创建 gang、getFactoryInfo 不输出（§3.2）；BAW 钱包形态/毕业拦截/文案不可达；未知平台回落 `['fourmeme']` 不拒；不提供半迁移分支 | **CLOSED（Lead B4/abstract E1）** |
| O-3 | legacy preBuy/GMGN/叙事字段边界 | Gate 0 E3/E4（买+卖腿 7 字段含 `narrativePrefetchCondition` 非空→拒启）+ E5（仅实验 own `config.preBuyCheck`；base 根对象不触发）+ E6（permanentBlock）；不设「忽略+告警」/最小键集路径；Jev v1/unified 非 v2 走 E2/E2b；§4.11/§0.2 | **CLOSED（Lead B4/abstract §3.6）** |
| O-4 | BaseTrader env 兜底不可达 | accepted parity 复刻：默认 10 gwei/500000，env 分支不生效；§4.2.1/§4.2.6 | **CLOSED（Lead parity）** |
| O-5 | FourMeme currentVersion/V1 首买 | accepted parity 复刻：`quotePrice` 只设 address 不设 version；首笔 V1 按 V2 ABI 编码；风险留档 fixture（§4.4.1/§4.4.5） | **CLOSED（Lead parity）** |
| O-6 | `_receiptViaWssSeen` 瞬时 RPC 异常 | **accepted-lead safety DIV-M5-LIVE-002**：Rust 两 trader 捕获 WSS 快路径异常、log warn、永续 pending 回落 `waitForTransaction`（不 reject/reset/重发/丢行）；JS 基线仅 fixture 对照；§4.7.4/§6.1/§8.4 | **CLOSED（DIV-M5-LIVE-002）** |
| O-7 | 外盘池发现遗留函数 | 按 Lead B1：全量随 `pool-discovery` 归 M4 `richer-collector`（external spec §2.3/§8.1/§13）；本 spec 删除重复定义/fixture/测试（§4.9/§5.2/§8.1/§8.2/§8.4/§9.1） | **CLOSED（Lead B1/external spec）** |
| O-8 | ObservationSignalService 归属 | **Lead B3**：默认关、**在范围内迁移契约**、显式 `enabled:true` 不 fail-fast；构造/init 失败引擎 catch → `_observationService=null` + error 日志、交易继续（§4.10.6.1）；abstract r5 E8/零调用矩阵已同步剔除 observationSignals 并修订 OQ-M5-1（§0.4） | **CLOSED（Lead B3；abstract r5 已同步）** |
| O-9 | 实例锁/CryptoUtils 无现成单测 | 事实修正（B7）：`_test_experiment_instance_lock` 19/0、`_test_latency_trace` 27/0、`_test_fa_prefilter` 40/0 已存在且绿，作直接 oracle；Rust lock/latency 切片归 abstract §15.1、本 spec 只锁入口/埋点契约；CryptoUtils 需 `eng-live-crypto-vectors-*.json`；scrypt/AES 等依赖批准并入 O-15 | **CLOSED（事实+B7；依赖并入 O-15）** |
| O-10 | PCS 交易器安全加固 vs 逐位复刻 | **Lead 裁定：PCS 按 JS 逐位复刻 parity**（不一致点见 §4.6：无 `_awaitReceipt`/无余额重读/无 L1/无 gas 竞价/`paused` 吞/`callStatic` v6 跳过/固定 sleep/raw wallet runner）；风险留档：`signedTx.wait()` 无超时可挂起/失败可能丢 trade 行（冷却后链上 0→externalDisposal 不双卖）；安全加固另立任务+divergence | **CLOSED（Lead parity；风险留档）** |
| O-11 | slippage 单位/缺省/runbook 过期 | **Lead 裁定：以 config/default.json 真相**（live.slippageTolerance=20%；Flap `_keepBps` 缺省 1%；PCS 默认 0.01 且引擎传 clamp(_liveSlippagePct/100,0.001,0.5)）；spec §4/§5.1 分节保留各口径；runbook 文本更新另立任务 | **CLOSED（Lead config truth）** |
| O-12 | Executor 私钥嗅探 | **Lead 裁定 accepted parity**：`isEvmPlainPrivateKey` 仅 `0x`+长度 66，宽松复刻；`0x`+非 hex 66 字符被嗅探加密 fixture；安全加固另立任务 | **CLOSED（Lead parity）** |
| O-13 | Telegram 默认开关冲突 | **Lead 裁定：按 default.json 真相 `telegram.liveAlerts.enabled=true`**；live-ops 在 182 核对重复值/凭证 env；缺凭证 enabled=false+warn 不 throw；§4.10.4/§8.4 | **CLOSED（Lead config truth）** |
| O-14 | Number/Decimal 精度与字符串格式 | **external EOQ-1 accepted-lead 硬约束**：统一 `richer-core::decimal` precision-parameterized `DecimalSpec{20|60}` + `richer-core::jsnum` f64 字符串化/正确舍入；禁 f64/`rust_decimal` 截断；现状 rust_decimal 28–29 位不足→**O-15 CLOSED 固定方案 A 自研**（自研任意精度 `DecimalSpec{20|60}`，禁 bigdecimal/num-bigint/ruint/alloy-primitives；external §8.4；无待评审项），P0 gate `eng-live-decimal-parity-*.json`；§2.1/§8.1 | **CLOSED（Lead EOQ-1；实现门 P0）** |
| O-15 | RPC 适配器/依赖审批 | **CLOSED（Lead 2026-12-24 裁定）**：① 十进制=方案 A 自研（`richer-core::decimal` `DecimalSpec{20|60}`，中间精度≥2×，`toNumber` 复用 `jsnum`；禁 bigdecimal/num-bigint；`rust_decimal` 仅既有兼容路径）；② U256/I256 自研纯 Rust（禁 ruint/alloy-primitives）；③ 仅生产 adapter/support 层精确锁定版本可用 `alloy`（签名/RPC/ABI，仅 live adapter）/`tokio`/`tokio-tungstenite`/`reqwest`(或 `hyper`)/`scrypt`/`aes`/`cbc`/`zeroize`/`base64`/`hex`（`axum`/`tower-http` 仅 M6 `richer-web` 生产 adapter，不属本 crate）；纯逻辑 crate 禁异步/网络/EVM/加密；collector/backtest/engine 业务逻辑 trait 注入零网络零 DB 单测；④ 新依赖切片报告列精确版本/许可证/传递依赖并交 QA 审阅（无前置评审签字门），不重复两套 crypto/ABI/十进制；`fastReceipt` 并发/非 batch 语义以发起序/调用次数对拍 | **CLOSED（Lead O-15 裁定）** |
| O-16 | 外盘 watcher 异常/日志/全局缓存 | 按 Lead B1：全部 watcher/ankr/日志/缓存/异常与 EOQ（EOQ-4/8/9/12/15 等）以 external spec §2.4/§9 为准；本 spec 不重复、不列 OQ（§4.9/§5.2/§8） | **CLOSED（Lead B1/external spec）** |
| O-17 | Factory/注册名/GangBawTrader 导出 | 按 O-2/B4：`richer-engine` Gate 0 拒 gang；Rust 工厂不注册 `'gang'`、`getFactoryInfo` 同集合不输出占位；`index` 导出集合同 JS 去 GangBawTrader；若 M6 需历史只读展示由 web 层处理；`validateTraderConfig`/`getFactoryInfo` 保留契约（§3.2） | **CLOSED（B4/O-2 统一）** |
| O-18 | setWallet 校验/地址 checksum | 按 JS parity：Rust `AddressCodec` 复刻 `ethers.getAddress` checksum 错误/私钥非法错误（外层 `Failed to set wallet: ...`）；地址一致性 lower 比较；`fixture` 录制 ethers v6 文案；§2.2/§4.2.2/§8.3/§8.4 | **CLOSED（parity+fixture）** |
| O-19 | 测试基线红处理 | 按 B7：**5 红**清单见 §9.3（原 4 + 第 5 `_test_graduated_pcs_routing` 24 断言后 TypeError `_tokenPool`）；处置=登记存量基线红（测试桩/文案/源码锁漂移），本 spec 不夹带修 JS 测试（如需修另立任务）；Rust 对拍用 §8.4 fixture 替代红测试 oracle，不以红测试作回归依据 | **CLOSED（QA B7 处置）** |
| O-20 | `Number.toFixed`/大数边界 | 按 Lead 一般裁定 parity：保留 `qtySold.toFixed(18)`→`parseUnits` 现状；≥1e21 指数串 parseUnits 失败 fail-closed 记录；fixture 固化边界；与 O-21 区分 | **CLOSED（Lead parity）** |
| O-21 | `_liveRecordTrade` 对账 RPC 抛错逃逸 | **accepted-lead safety DIV-M5-LIVE-003**：对账异常隔离、`_liveRecordTrade` 永不 throw/reject、**已链上成功必须落 Trade/PM 并告警**（Trade 必落；PM 记账必须尝试落地：首次/对账修正后重试，持续失败返回 null+alert/告警+Trade 兜底）、不以失败重买/重复卖（不判失败/不计连败/不重买重卖）；§4.8.2/§4.8.4/§4.8.6/§5.3/§6.1/§8.4 | **CLOSED（DIV-M5-LIVE-003）** |
| O-22 | 外盘 now/eventTs 注入 | 按 Lead B1：`evt.eventTsMs \|\| Clock.now_ms()`、`_trigger` `Clock.now_ms()`、trailing 判据以 external spec EOQ-14/§2.7 与 DIV-M4-003（Clock 注入）为准；Rust 统一 Clock 注入；§4.8.10 | **CLOSED（Lead B1/external EOQ-14）** |
| O-23 | reserveNative executor 覆盖被遮蔽 | **Lead 裁定 accepted parity 复刻**：`_applyWsConfig(merged)` 后 `_wsConfig.live.reserveNative` 恒在，executor `reserve_native` 仅在键缺席时回退；fixture 固化遮蔽；§4.8.1 | **CLOSED（Lead parity）** |
| O-24 | FourMeme 发单回退双发风险 | **accepted-lead safety DIV-M5-LIVE-001**：Rust 禁止跨函数回退/二次发单；首次失败 log error+返回失败进连败/冷却；正常路径 parity；单测+fixture；§4.4.6/§4.4.7/§5.3/§6.1/§8.4 | **CLOSED（DIV-M5-LIVE-001）** |

---

## 11. r2 修订闭合表（QA B1–B8）

| 项 | 闭合要点 | 落点 |
|---|---|---|
| **B1** 外盘权威去重 | 删除 §4.9 实现定义/§5.2 算法/§8.1 external 切片/§8.2 池发现/§8.4 external fixtures/§9.1 external 测试；§4.8.10 仅留 M5 接线边界并引用 external r4 §2.7（含 DIV-M4-001/002/003、EOQ）；crate/ledger 归属以 `richer-collector`/`collector.external-market` 为准；§0.1/§0.3/§0.4 明确；init 失败语义与 JS/EOQ-2 对齐（§4.8.10/§5.3 修正 B6.3） | §0.1/§0.3/§0.4/§4.8.10/§4.9/§5.1/§5.2/§5.3/§6.3/§8.1/§8.2/§8.4/§9.1 |
| **B2** abstract 单写边界 | §0.4 唯一权威矩阵：abstract 拥有通用生命周期/Gate0/信号写层/恢复框架/lock/tx_seen/latency/traits/冻结路径；本 spec 拥有 9 交易器+live 执行/恢复/live 钱包/熔断/手工队列/executor/live-wallets/CryptoUtils/Telegram 契约；删除与 abstract 重复切片/规则并注明同步项 | §0.4/§4.8.8/§4.10.1/§4.10.3–4/§8.1 |
| **B3** ObservationSignalService | 删除待裁/不迁/若迁；改为**默认关、在范围内迁移契约、显式 enabled 不 fail-fast**；完整契约+构造/init 失败引擎 catch→service=null+error 日志 `观察信号机制启用失败，本次不启用: ...` 交易继续；fixture 无条件必含；abstract r5 已同步（§0.4/§12） | §0.1/§0.2/§0.4/§1.1/§4.10.6 引言/§4.10.6.1/§5.3/§7/§8.1/§8.4/§9.1/§9.2/§10 O-8 |
| **B4** 停用/不迁与 Gate 0 | Gate 0 E1–E11 统一引用 abstract §3.6（错误码 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`/聚合头/顺序/violations）；gang E1；默认关服务（含 gmgnWalletStats）显式实验 enabled:true E8；OPB E7；legacy 7 字段 E3/E4（含 narrativePrefetchCondition，买+卖腿）、E5 仅实验 own key（base 根不触发）、E6、E10 corpusEnrich base true 不误拒、E11 忽略；不留「忽略+告警」三选一、不建 no-op/stub；O-2/O-3 闭合 | §0.2/§1.1/§4.8.1/§4.8.9/§4.8.10/§4.10.6/§4.11/§5.3/§7/§8.1/§8.4/§9.1/§10 O-2/O-3 |
| **B5** Lead 安全裁定 DIV-M5-LIVE-001/002/003 | 001：禁自动二次发单（不回退 buyToken/7 参 sell；首败 log error+返回失败/连败/冷却；正常路径 parity+单测）；002：两 trader WSS 快路径 try/catch+log warn+回落 waitForTransaction（不重发/不丢行）；003：对账异常与交易成败隔离、`_liveRecordTrade` 永不抛、Trade 必落/PM 尝试+alerts、不判失败/不计连败/不重买重卖；三处契约/错误/日志/测试齐；§5.3/§6.1/§8.4/§9.1/§10 O-6/O-21/O-24 | §4.4.6/§4.4.7/§4.7.4/§4.8.2/§4.8.4/§4.8.6/§5.1/§5.3/§6.1/§8.4/§9.1/§10 |
| **B6** 事实/数值/公式修正 | ELON2028 expectedNativeOut=`3.33871591731095e-19`；FastLegacyNonceManager 同步捕获 delta（并发 5,6）；balance settle 买/卖分支（卖 gasCost quirk）；Decimal 原式（qtySold/legProceedsUsd）；CryptoUtils 对外恒 `数据解密失败`；gmgnEntryObs 默认不写键（示例修正）；BaseTrader 直接构造 log quirk；selector 实测表（0x0da74935=4 参 sell 等）；Flap tax null→0 quirk；妹珠 609760.8506852507/609757.6680599683；dev 7 键；PUT 收窄校验；O-20→O-15 | §2.1/§4.2.1/§4.3/§4.4.1/§4.5.3/§4.10.2/§4.10.3/§4.10.6/§5.1/§5.3/§6.2/§8.1 |
| **B7** 测试锚与计数 | 补列 `_test_experiment_instance_lock`(19/0)、`_test_latency_trace`(27/0)、`_test_fa_prefilter`(40/0)、excluded `_test_gmgn_wallet_stats_{layer,service}`(19/0,39/0)；补第 5 基线红 `_test_graduated_pcs_routing`(24 过→TypeError)；重统计绿 40 / 红 5（5 红处置明确）；§6.3 实例锁/外盘锚修正；O-9/O-19 闭合 | header/§4.10.1/§4.10.5/§5.2/§6.3/§9.3/§10 O-9/O-19 |
| **B8** fixture/注入面/Rust 切片 | §2.2 注入面补全（DbGateway 表/方法/CAS/错误、ChainRpc 错误与 feeData 形状、AddressCodec checksum、Signer EIP-155、Clock/ID/Timer、Env/FS/Probe/Platform）；§8.1 切片与 abstract §15.1 对齐（traders/abstract/support/engine；external 归 M4；observation 无条件；去 shim；DecimalSpec 20/60 P0 gate 与依赖审批状态）；§8.3 mock RPC 错误/超时/并发/ABI 往返确定性；§8.4 fixture 清单补 legacy 签名/tx_seen receipt race/钱包矩阵/买卖执行/恢复/手工队列/路由/Gate0/Observation/Telegram+Event/div safety/default projection；TelegramNotifier(568)/ExperimentEventService(183) 已在 §0.1/§4.10.4/§9.1/§8.4 | §0.1/§2.1/§2.2/§4.10.4/§7/§8.1/§8.3/§8.4/§9.1/§9.2 |
| **OQ** 状态表 | 24 项状态表（24 CLOSED / 0 OPEN；O-15 已由 Lead 裁定闭合）；Lead 已裁项闭合、DIV 安全裁定闭合；O-1/2/3/7/8/16/17/18/19/20/22 按 QA/Lead 更新 | §10 |

---

## 12. r3 修订闭合表（QA M5 复验 K1–K8 + 非阻断项；Lead 2026-12-24 裁定）

| 项 | 闭合要点 | 落点 |
|---|---|---|
| **K1** ObservationSignalService 跨档同步 | abstract r5 已同步 Observation 例外（§0.1/§0.3 在范围内默认关、§2.3 步骤 14 迁、§3.1/§3.6 顶部/E8 服务集剔除 `observationSignals`、零调用矩阵例外、§6.9/§12/OQ-M5-1 修订）；本 spec §4.10.6.1 契约不变、§0.4 同步状态改为已落地、O-8 标 abstract r5 已同步；`eng-live-observation-*.json` 无条件必含 | abstract §0.1/§0.3/§2.3/§3.1/§3.6.3/§3.6.4/§6.9/§12/§17.1；本 spec §0.4/§4.10.6/§4.10.6.1/§8.4/§10 O-8/§12 |
| **K2** abstract live 语义同步与 OQ-M5-11/12 | abstract r5 §7.3/§8.2/§8.4/§6.8/§8.1 同步/引用本 spec：DIV-M5-LIVE-003 `_liveRecordTrade` 对账 try/catch/告警/永不抛/Trade 必落/不重买重卖；`legProceedsUsd` Decimal 原式；`_liveGraduatedInfo` DIV-M4-002 `{graduated,quoteToken,dexPool}`/FA true 不降级/DB 补全；`_loadHoldingsLive` 不被 watcher 门控（DIV-M4-001）；OQ-M5-11/12 移入 CLOSED；本 spec 头部/§0.4 版本引用更新为 abstract r5 / external r4 | abstract §6.8/§7.3/§7.4/§8.2/§8.4/§17.1/§17.2/§18；本 spec header/§0.4/§4.8.2/§4.8.6/§8.1/§12 |
| **K3** 依赖图去 `richer-backtest` | 本 spec §8.1 依赖边改为 `richer-engine → {richer-core,richer-config,richer-supabase,richer-strategy,richer-fa,richer-analysis,richer-collector}`，明确禁止 `richer-engine → richer-backtest`；abstract §15.1 同步补 `richer-config`/`richer-supabase`，三档一致（external §8.3 同引用） | 本 spec §8.1；abstract §15.1 第 4 条；external §8.3 |
| **K4** 模块树唯一冻结 | Lead 裁定采用 `richer-engine::traders` 与 `richer-engine::support`（与 external §8.2 一致）；abstract §15.1 增列完整 `traders/`、`support/`、`abstract/live/adapters.rs` 树与 owner/权威（禁止重复定义），旧「仅限 abstract::*/engine::*」条款改为含 `traders::*`/`support::*`；本 spec §8.1 标明 abstract §15.1 已授权冻结，不另立树；`live/adapters.rs`/`support/observation.rs` 注入说明同步 | abstract §15.1/§15.2；本 spec §8.1；external §8.2 |
| **K5** fixture 规范统一 | 本 spec §8.4/§9.1 全面改为 `rust/fixtures/engine/fixtures/eng-*.json` + `index.json`/`coverage.json`、schema `m5-engine-case/v1`；给出 27 条 r2 平面名→`eng-*` 映射表（`observation`→`eng-live-observation-*`、`div_m5_live_safety`→`eng-live-div-safety-*`、`gate0_failfast`→`eng-gate0-*` 等）；external 实录音 `rust/fixtures/collector/external-market/**`（8 文件/450 cases，commit `8a6a7bf2`；含 `external-market-wiring.json` 88 cases）唯一归 external §7.4/§10，本 spec/abstract 改引该路径与 collector schema，不重录、不建 `eng-external-*` | 本 spec §8.4/§9.1；abstract §13.3.1/§13.3.4/§16.2；external §7.3/§7.4 |
| **K6** TelegramNotifier 源码事实 | §0.1 路径改 `src/services/TelegramNotifier.js`（568 行，`AbstractTradingEngine.js:14` 引用）；§4.10.4 按源码重写：构造字段 `dbManager/apiUrl/webBaseUrl/gmgnBaseUrl`、`enabled=(config.enabled===true)&&!!(botToken&&channelId)`、缺凭证 warn 仅 enabled===true 一次、`sendMessage` disabled 返回 null、`sendWithRetry` 退避仅 2s/4s（无 1s）、`sendSignalNotification(signal, experimentInfo)` 无 type 按 action 分流、`buildGMGNUrl(token, chain)`、`sendStatsNotification` 4 参、`testConnection` 无 getMe 成功 true/失败 throw、`_getBuySignalIndex(signal)`；`eng-live-telegram-events-*.json` expected 重录；日志调用形状按 `_initializeTelegramNotifier`/`_notifyLiveAlert` 源码 | 本 spec header/§0.1/§4.10.4/§8.4/§9.1 |
| **K7** ExperimentEventService 源码事实 | §4.10.4 按源码重写：insert 列 `experiment_name`/`experiment_mode`（非 name/mode）、`createEvent(signal, experimentInfo)` 无默认参数无 return（恒 undefined）不 `.select()`、`experimentInfo` 必填、buy/sell `summary/details` 条件写入、`fdv = rf.fdv ?? tf.fdv`、`details.sellPrice = tf.currentPrice`（无 currentPrice 双键）、`executionReason` 仅 `!executed` 且非空（buy 四源顺序 / sell 仅 metadata.execution_reason）、`_buildGMGNUrl(token, chain)`、异常 log 吞掉；fixture expected 重录 | 本 spec §0.1/§4.10.4/§8.4/§9.1 |
| **K8** O-15 全局一致性 | 本 spec §2.1/§2.2/§8.1/O-14/O-15 去除「方案 A/B 评审」，固定 O-15 CLOSED 方案 A 自研（禁 bigdecimal/num-bigint/ruint/alloy-primitives）；统一 `alloy` 仅 live adapter、`axum`/`tower-http` 仅 M6 web、tokio/WS/reqwest/crypto adapter-only 措辞；external r4 §8.1/§8.4 item2/§10.2/§13 删除方案 B/bigdecimal 候选/「A/B 二选一」/依赖评审签字并补 r4 修订记录；三档与 core 一致 | 本 spec §2.1/§2.2/§8.1/§10 O-14/O-15；external §2.2.5/§8.1/§8.4/§10.1/§10.2/§13/§14 |
| **非阻断** DIV-003 措辞/行号/注入面/依赖边 | ① §4.8.2/O-21「PM 记账必须尝试落地（首次+对账后重试）；持续失败返回 null+alert/告警，Trade 行兜底恢复」；② 行号刷新：§0.1 `L4286-5202`/`L6242-6279`、§1.1 `_runMainLoop` L1668-1796、§4.8.6 标题/正文 `_executeSellLive` L4990-5155、§4.8.9 interval L1779-1783；③ abstract r5 版本引用更新（header/§0.4）；④ 注入面命名对齐：abstract §11.1 补 `ObservationRepo` 与 `ChainRpc` 完整方法面（见 abstract §11.1/§15.1），`support::observation` 经 `ObservationRepo` trait 注入不直连 supabase；⑤ 依赖边含 `richer-config`/`richer-supabase` 明确（§8.1/abstract §15.1/external §8.3）；⑥ `O-8`/`O-15` 等状态闭合字形 | 本 spec §0.1/§1.1/§2.2/§4.8.2/§4.8.6/§4.8.9/§8.1/§10；abstract §11.1/§15.1；external §8.3 |

---

## 13. 附录：M5 secp256k1 生产签名器交付说明（2026-12-25；只补充交付事实，不改正文语义）

- **`SECP256K1_SIGNER_UNAVAILABLE` 已闭合**：原生产占位 `UnavailableSignerWalletFactory`（`prod/chain.rs`）已删除，替换为纯 Rust 实现：
  - `richer-engine::traders::signer`（纯逻辑、零 I/O）：secp256k1 域运算/点运算（Jacobian 倍点/点加、标量乘、二进制扩展 GCD 模逆、压缩/未压缩 SEC1 公钥、Keccak-256 → EIP-55 地址）、RFC6979 deterministic k（HMAC-SHA256、low-S 规范化）、`ecrecover` 验证、RLP（bytes/list/最小大端整数）、legacy EIP-155 交易（`chainId != 0`：`v = chainId*2 + 35 + parity`，unsigned 9 字段 `[..., chainId, 0, 0]`；`chainId == 0`：`v = 27/28`，unsigned 6 字段）。固定 `type=0` legacy 交易；**typed transaction（EIP-2930/1559/4844/7702）不在本切片范围**——现役四 meme/flap/PCS 交易器只签 legacy（§2.2 Signer / §4.3 `FastLegacyNonceManager` 契约不变）。
  - `richer-engine::abstract::live::adapters::prod::signer`：生产 `WalletFactory`/`Wallet` 实现 `Secp256k1WalletFactory` / `SignerWallet`（解析并校验 `0x`+64 hex / 裸 64 hex / 原始 32 字节私钥，`0 < d < n`；地址=ethers 风格 EIP-55 checksum；`get_nonce`/`begin_pending_nonce` 经注入 `ChainRpc.get_transaction_count`；私钥内存 best-effort `zeroize`；**错误文案**：长度错误与范围错误（`0`/`>= n`）不回显私钥，**malformed-hex（非 hex 字符）沿用 ethers v6.16.0 `invalid BytesLike value (... value="<输入>" ...)` 文案、会回显输入串**〔ethers-parity 既有行为，O-18；详见下方 N1〕；`to` 地址校验/空 `to` 合约创建均按 ethers v6 行为）。
  - 生产接线：`richer-cli/src/engine.rs` 改用 `Secp256k1WalletFactory`；`ProdTraderFactory` 可经真实 signer 构造 fourmeme/flap/PCS trader 并 `share_signer_from` 共享同一 `SignerWallet`（不再因 signer 不可用失败）。`Wallet`/`WalletFactory`/`Trader::as_any` 既有 trait 面保持兼容。
- **O-15 依赖口径不变（无新 crate）**：未新增任何 Cargo 依赖，无 `unsafe`/`unwrap`/`expect`/`panic`（`m5_static_guard` 通过）；复用 `richer-core::crypto` 既有自研 SHA-256/HMAC-SHA256（改为 `pub` 并 re-export 至 `support::crypto`）、`richer-engine::traders::util` 既有 Keccak-256/EIP-55、`traders::uint::U256`。
- **向量与测试**：ethers v6.16.0 生成的独立 oracle 向量落 `rust/crates/richer-engine/tests/fixtures/m5_signer_vectors.json`（测试用私钥，绝非真实资金密钥；覆盖地址/压缩未压缩公钥、keccak/sha256/HMAC、RLP 边界、26 组 digest/RFC6979 k、14 笔 legacy tx 含 chainId 56/97/0、合约创建、long data、不同 nonce/gasPrice/gasLimit/value），由 `tests/m5_signer.rs` 与 `tests/m5_prod_signer.rs` 逐字节对拍 `Wallet.signTransaction`/`Transaction.from(raw)`/`SigningKey.sign`；`tests/m5_prod_adapters.rs` 原 `UnavailableSignerWalletFactory` 断言改为真实 factory 地址推导 + 非法 key fail-loud。因 §8.4 冻结的 engine fixture 索引（207 项）未扩项，签名向量以 `tests/fixtures/m5_signer_vectors.json` 形式落盘，不改变现有 fixture 计数/覆盖门。**可复现生成脚本** `scripts/rust-parity/gen-m5-signer-vectors.cjs`（离线；ethers@6.16.0 + Node crypto + 内嵌独立 BigInt EC/RFC6979/RLP 参考三方互校后落盘；`--check` 比对 committed fixture）；QA 独立向量（85 tx / 115 digest）与生成脚本新增向量交叉一致。
- **QA M5 非阻断项 N1–N8 收口（2026-12-25）**：
  - **N1 错误文案（ethers-parity，保留行为 + 文档诚实化）**：`traders::util::validate_private_key_hex` 对 malformed-hex（非 hex 字符）返回 ethers v6 的 `invalid BytesLike value (argument="value", value="<输入>", ...)`，**与 `new ethers.Wallet` 同款会回显输入串**（3 条路径：`parse_private_key_str`、`PureAddressCodec::parse_private_key`、`SignerWallet::from_private_key_str`）；这是既有 `util.rs` 的 O-18 文案对拍契约，非本切片引入。长度错误固定 `Invalid private key length` / `invalid private key (... value="[REDACTED]")`、范围错误固定 `Expected valid bigint: 0 < bigint < curve.n`——均不回显私钥。测试锁定各错误路径（`m5_signer` + `m5_prod_signer`），fixture `errorVectors` 记录 ethers 原文对照；合法键不会走到回显分支。**残留风险**：调用方不得把 malformed-key 错误串写入日志/落库（live 正常路径私钥合法，不触发）；CLI/引擎边界已加脱敏（见下方 N1-R 收口）。
  - **N2 `mod_inverse` 非互素死循环（已修）**：二进制扩展 GCD 在 `u == v > 1`（如 `(3, 9)`）时原实现 `u - v = 0` 进入 `while is_even(0)` 死循环；现检测 `u == v` 返回 `None`，任意输入均终止。`(3,9)`、`(6,9)`、`(2,2^256-1)`、`(0,n)`、偶数模均返回 `None` 且不挂起，互素/素数模结果不变；生产调用方仅传素数 `P`/`N`，无行为变化。测试已补。
  - **N3/N4/N5 committed fixture 盲区（已补）**：fixture 新增 `keyVectors` 前导零地址键（`0xa082…0d26` → `0x0002F330d7D8E33f0462cE2c79AC922dDC903377`，覆盖 20 字节补零 + EIP-55）与对应 `to` 前导零 legacy tx；`digestVectors` 新增 `digest = 0 / 2^256-1 / n-1 / n / n+1 / n+12345`（两键各 6 组，覆盖 `digest_mod_n` 减 n 分支与 RFC6979 bits2octets 归约）；`rlpVectors` 新增 bytes 65535/65536/70000 与 `[bytes(65536)]` list（3 字节长度前缀边界，保留 55/56 既有边界），并新增 70000 字节 data 的 legacy tx 向量；共 8 key / 10 keccak / 7 sha256 / 4 hmac / 18 RLP / 26 digest / 14 tx / 12 error 向量。
  - **N6 recovery_id 2/3 parity**：`legacy_v` 用 `recovery_id != 0 ? 1 : 0` 而非 `& 1`，与 ethers `SigningKey.sign`（`recovery ? 0x1c : 0x1b` → yParity）逐字节同款；`recovery_id ∈ {2,3}`（`R.x >= n`，概率 `(p-n)/p ≈ 2^-128`）在两者均输出奇 v，常规签名不可达、未以向量实测。有意 parity 对齐。
  - **N7 非恒定时间**：模逆（分支化二进制扩展 GCD）、Jacobian double-and-add 标量乘、U256 比较/选择均为可变时间；**未宣称恒定时间**。若实盘签名器未来暴露共享主机/侧信道威胁，须单独立项强化。
  - **N8 非阻塞 seam 与明文私钥契约**：`Wallet::begin_pending_nonce()` 同步 trait 内同步阻塞执行 `get_nonce("pending")` 并返回已就绪 `PendingNonce`，而 JS `prefetchPendingNonce` 异步预取立即返回（延迟特性差异；nonce 唯一性/失败清理由 `FastLegacyNonceManager` 互斥区保证，已测）。`SignerWallet::private_key()` 返回明文 `0x`-hex `String`（`BaseTrader`/`share_signer_from` 契约，JS `wallet.privateKey` 同款），该 `String` 与 `BaseTrader.wallet_private_key` 未 zeroize；仅 `SignerWallet.key`（`[u8;32]`）在 `Drop` 清零。`parse_private_key_bytes` 对非法 32 字节输入的栈拷贝未清零（非法 key，低敏）；`parse_private_key_str` 解码 `Vec` 成功/长度错误路径已清零。
- **QA 残项 N1-R / N2-a 收口（2026-12-25）**：
  - **N1-R（CLI/引擎边界脱敏，已修）**：signer 库层（`traders::util::validate_private_key_hex`、`parse_private_key_str`、`SignerWallet`、`PureAddressCodec`、`BaseTrader::set_wallet`）保持 ethers v6.16.0 parity 文案不变（malformed-hex 仍回显输入，O-18；`m5_signer`/`m5_prod_signer` 错误向量测试不变）。新增 `richer_engine::abstract::live::redact_private_key_echo`：只把 `invalid BytesLike value (argument="value", value="<input>", code=...)` 的 `value="..."` 替换为 `value="[REDACTED]"`，其他错误（长度/范围/地址等）原样不变、幂等。引擎在 `initialize_live_trader` 与 `ensure_pcs_trader` 的 `set_wallet` 错误处应用；CLI `engine.rs::print_startup_failure` 输出 stderr 前再应用一层（防 run-engine stderr 重定向落日志文件泄露）。启动失败输出保留 `Failed to set wallet` + `invalid BytesLike value` + `code=INVALID_ARGUMENT` + `value="[REDACTED]"` 可读提示，不再包含非法私钥原值。测试：`m5_live_wallet::malformed_private_key_echo_is_redacted_at_engine_boundary_n1_r`、`m5_prod_signer::trader_set_wallet_malformed_key_raw_parity_and_boundary_redaction_n1_r`（真 trader 层 parity + 边界脱敏）、`m5_engine_cli::startup_failure_redacts_malformed_private_key_echo_n1_r`（CLI stderr 不含原输入）。合法密钥不受影响；启动失败仅写 status/stopped_at，不写 DB 私钥。
  - **N2-a（文档补全，已修）**：`traders::signer::mod_inverse` 文档补充 `m == 1`（奇数、数学上 gcd=1 但 `a mod 1 == 0`，无可逆剩余）返回 `None`，与旧实现一致；`m5_signer::field_and_scalar_modular_arithmetic_boundaries` 增 `(0,1)/(1,1)/(2,1)/(0,0)` 断言。生产调用仅素数 P/N，不受影响。

---

## 14. 附录：M5 引擎 collector 宿主桥与外盘 watcher 事件泵交付说明（2026-12-25，`feat/m5-engine-collector-bridge` → 合并 `9958be24e`；独立 QA FAIL B1 + N1–N11 → 修复分支 `fix/m5-bridge-b1n` 已合并 `ed46705a2`，独立 QA 复验 B1/N1–N9/N11 闭合（文档 N-R1 已修）；不改正文语义、不改 `divergence.json` 既有项）

- **不再 fail-loud 的生产路径**：`richer-cli::ProductionPortsFactory` 非 dry-run 现在装配真实 `CollectorRuntime`（fourmeme / flap / both，共享 SenderResolver + WssEventWriter + 共享 DB + 共享 FA，经 `richer-engine::abstract::collector_bridge`）与 `ProdExternalMarketFactory`；原 `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` 不再返回。dry-run 仍零 I/O、空 collectors、占位 external factory。构造阶段无连接/无 curl spawn/无 DB HTTP；缺 collector DB 配置 fail-loud `COLLECTOR_HOST_DB_CONFIG_ERROR`；`gang` 平台显式 `COLLECTOR_HOST_PLATFORM_ERROR`。
- **引擎 pump 接线**：`AbstractEngine::pump_host_cycle`（collectors pump 每共享 runtime 恰一次 → **统一有序 host-event 流**：TokenPool ops/回调与 FA `factorsUpdated` 按 collector 到达序交错（`pump_collector_host`，QA B1 修复：tick 在 graduation 前评估，毕业卖后不重买；买侧另加 `token_buy_blocked_by_graduation` 守卫并保留 monitoring+graduated race parity）→ external watcher pump（ack 先于通知 + close/error 结构化钩子）→ 残留 FA drain）；`stop()` 后 `bridge_pump_halted` 使显式 pump 全 no-op；`run_main_loop` collector 启动失败 fail-loud 返回 Err（`start()` 回滚状态/错误传播）；collector DB 生产路径强制 service key（拒 anon-only，`SupabaseConfig::from_map_require_service_key`）。由 `FourMemeWssTradingEngine::pump_host` / `FlapWssTradingEngine::pump_host` / `EngineHandle::pump_host` 暴露；`RealRunLoop` 每轮调用它替代单独 `drain_fa_events`（后者保留供测试/旧调用）。
- **外盘接管链路**：循环内 `pump_external_watcher` 驱动 `WatcherClientHandle::pump` → `on_client_notification`/`handle_subscribed` → `on_price` 队列 → `on_external_market_price` → 既有 25% 追踪卖出口（live mock trader 在 loopback E2E 中真实触发；无真实发单）。仅订阅持仓毕业票 PCS V2 主池 logs；不订阅全局 factory/router。
- **测试与反证**：见 collector-core §15.5/§15.7（`fix/m5-bridge-b1n`：三 crate 全量 93 suites / 877 passed / 0 failed / 0 ignored；`m5_collector_bridge` 14、`m5_external_watcher_pump` 4、`m5_engine_cli` 22、`collector_units` 30、`writer_backfill_units` 11、`prod_adapters` 35、`m5_prod_adapters` 30、`m5_live_wallet` 15、orchestration 131；`RUSTFLAGS="-D warnings" cargo check --tests --offline` 0 warning；11 项 tamper〔pump 旧序/both 双 pump/started 先置/stop 后投递/anon 接受/defer wallet 退化/外盘序/买侧守卫移除/writer 不重开/镜像 forget/run_main_loop 吞错〕全部被 committed 测试捕获）。无真实外网/DB/真实 key/真实发单、无 182 影子；不标 M4/M5 Gate 完成。
- **N 处置与剩余缺口**：已修 N1（both 单 pump）/N2（start fail-loud + run_main_loop 错误传播）/N3（writer 可重开 + runtime restart fail-loud）/N4（post-stop pump no-op）/N5（TokenPool 镜像恢复播种 + 淘汰 forget）/N6（ack 先于通知 + close/error 结构化钩子 + deferred warn）/N7（生产 DB 强制 service key 拒 anon-only）/N8（未知平台 JS fallback 显式测试）/N9（defer wallet 断言加强 + 确定性 sink 测试 + 两阶段 E2E）/N10（文档）；N11 留档（50ms 轮询时序未在 182 量化）。仍留：`check_production_network_prereqs` 未接入 CLI；collector `TickHooks` 仍 Noop（Rust 引擎无 live TPA `_onTickBuffered`/TxSeenSignal 注入）；`SenderResolverHandle::wait_token_idle` 即时检查且引擎未消费；外盘 SubAck 超时不发 `ClientEvent`（M4 既有）；`UnavailableExternalMarketFactory` dry-run live 初始化仍走既有 degraded 日志。详见 collector-core §15.5/§15.7 与 external-market §15 r7。
