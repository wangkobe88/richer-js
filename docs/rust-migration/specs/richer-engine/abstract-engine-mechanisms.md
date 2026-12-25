# richer-engine · M5 交易引擎核心语义规格（AbstractTradingEngine / FourMemeWssTradingEngine / FlapWssTradingEngine / TokenPool·Portfolio·Entities·引擎侧机制接线）

- 任务：M5 交易引擎核心规格（`rm-js-archaeologist`）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；初版核对工作树 `4565dcfa`（全部「行号」为本机读取时源码行号；r5 核对 HEAD `1f315a97` 目标 JS 路径相对基线零差异，见 §0.2）
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 crate：**`richer-engine`**（M5）；与 **`richer-backtest`**（M2）共享 `factor_adapter` / `abstract` / `ledger` / `token_pool` / `entities`（单一实现在 `richer-engine`，`richer-backtest → richer-engine` 单向依赖，§15）；执行/门层/策略纯函数引用 M1/M3 已落定 spec
- 对应台账：`docs/rust-migration/ledger.json` → `engine.core`（`richer-engine`，M5：AbstractTradingEngine / FourMemeWssTradingEngine / FlapWssTradingEngine）、`engine.portfolio`（PortfolioManager / PortfolioTracker / PortfolioCalculator / IPortfolio）、`engine.traders`（实现/行为权威 = `traders-live.md`，模块 `richer-engine::traders`；本文只锁引擎侧调用契约）
- 修订：**r2（2026-12-24）按 QA 预审 `docs/rust-migration/gates/qa-m5-spec-review-abstract-engine.md`（NEEDS-FIX B1–B11 + N1–N11）与 Lead 裁定修订**；r1 sha256 `448ac947e792e568deb3438a5953b85b8c65c39f2db758b838e76897bd4e695b`；r2 闭合项见 §17.1；**r3（2026-12-24）按 QA r2 复验 F1/F2 修订**：M2 同步任务状态与 `DIV-M5-CORPUS` 登记（commit `0e15cda0`）、U3 与统一门层表述统一、Gate0 固定顺序补 E1 位置、已闭合 OQ-M5-7/8 引用清理；**r4（2026-12-24）按 QA `docs/rust-migration/gates/qa-m2-m5-spec-reverify.md` B1–B4 + N1–N10 修订**：M2 已于 `0b039f8c` 同步 S1–S12 并闭合 B1/B3/B4（§3.6.2/§3.6.4/§3.7/§10.1/§10.3/§15.1/§17.1/§18 状态与「M2 当前文本」列全量更新）、占位符统一 `<JSON value>`（= `js_json_stringify` 带引号）、E8 base「false 或缺段=关」、§3.2 允许条件补「且无 `factorCheck`」、§13.3.2 `factors_key` 语义消歧、共享模块切片统一 T3/T5/T6/T7、S5 spec 内登记注明、录制器待 M5-T9 落地说明；**r5（2026-12-24）按 QA M5 复验 `docs/rust-migration/gates/qa-m5-traders-live-spec-review.md`（FAIL K1–K8）与 Lead 裁定修订**：K1 ObservationSignalService 例外全文同步（范围/E8/零调用矩阵/§6.9/§12/OQ-M5-1）、K2 §6.8/§7.3/§8.2/§8.4 live 语义同步 traders-live r3（DIV-M5-LIVE-001/002/003、DIV-M4-001/002、Decimal 原式、`_liveGraduatedInfo`、OQ-M5-11/12 CLOSED）、K4 §15.1 冻结授权 `richer-engine::{traders,support}` 完整树/owner + `abstract/live/adapters.rs` 且依赖边补 `richer-config`/`richer-supabase`（禁 `richer-backtest` 反向）、K5 engine fixture 映射/external 实录音路径、§11.1 注入面命名对齐（`ObservationRepo`/`ChainRpc`）；详细记录见 §18
- 对应 `pointtype-arm-matrix.json`：本文件**不重定义** pointType / sellPointType / 门臂 / FA 因子键（owner 为 `richer-analysis` / `richer-fa` / `richer-strategy`）；但 M5 是 29/7/119/490 的**实时/虚拟执行容器**，必须能逐类型/逐臂参数化激活并驱动（见 §13.4）
- 约束：本 spec 只读取源码、运行零 DB 零网络探针与既有零 DB 单测；不改任何 JS/Rust/其它 docs；所有未定事项集中 §17 OPEN-QUESTIONS，不擅自改业务语义
- 验证环境（2026-12-24 本地）：Node v23.4.0 / macOS Darwin / TZ=UTC+8；零 DB 单测结果见 §14

---

## 0. 范围、权威边界与基线核对

### 0.1 目标文件清单（逐文件职责 / 行数 / 导出 / 归属）

| 文件 | 行数 | 导出 | 角色 | 归属 |
|---|---:|---|---|---|
| `src/trading-engine/core/AbstractTradingEngine.js` | 3482 | `{ AbstractTradingEngine }` | 引擎基类：生命周期、策略包解析、信号落库/状态/缓存/写队列、Portfolio 执行入口、门链编排（统一门层/旧挂点）、FP retry、前提确认、卖过滤包装、硬出口判定纯逻辑 | **M5 `richer-engine`（主）**，与 M2 共享（§10） |
| `src/trading-engine/implementations/FourMemeWssTradingEngine.js` | 6703 | `{ FourMemeWssTradingEngine }` | 实时/虚拟事件驱动引擎（single/both 平台）：collector 接线、_applyWsConfig、数据源初始化、买/卖路径、去抖驱动、硬出口发射、虚拟/live 执行、重启恢复、手工交易、外盘接管、毕业、守护 interval | **M5 `richer-engine`（主）** |
| `src/trading-engine/implementations/FlapWssTradingEngine.js` | 65 | `{ FlapWssTradingEngine }` | flap 薄子类：`_wsConfigSectionName='flapWs'`、`_wsPlatforms=['flap']`、`_buildTokenInfo`（无 name、`_fl` 后缀）、`_liveTraderType='flap'` | **M5 `richer-engine`** |
| `src/trading-engine/implementations/GangWssTradingEngine.js` | 94 | `{ GangWssTradingEngine }` | gang 子类（已停止） | **不迁（Gate 0）**，代码留 JS；配置/平台到达即拒启 |
| `src/core/token-pool.js` | 997 | `TokenPool` | 监控池：token 记录、状态机（monitoring/bought/sold/exited/inactive）、策略执行计数/冷却、completedPairs 轮数 | **M5 `richer-engine`**（`engine.portfolio` 外共享 `token_pool`） |
| `src/portfolio/core/PortfolioManager.js` | 1647 | `{ PortfolioManager }` | 现金/持仓账本、`executeTrade`、初始持仓、快照（内存）、事件 | **M5 `richer-engine`**（直接迁，非死代码） |
| `src/portfolio/calculators/PortfolioCalculator.js` | 582 | `{ PortfolioCalculator }` | 持仓估值/总价值/收益计算（被 Tracker/PM 调用） | **M5 `richer-engine`**（随 PM） |
| `src/portfolio/trackers/PortfolioTracker.js` | 651 | `{ PortfolioTracker }` | 内存快照/性能计算（`persistenceEnabled:false, autoSnapshot:false`） | **M5 `richer-engine`**（随 PM） |
| `src/portfolio/interfaces/IPortfolio.js` | — | `IPortfolioManager` 等 | 接口/基类（含事件方法契约） | **M5 `richer-engine`** |
| `src/trading-engine/entities/{Trade,TradeSignal,Experiment,index}.js` | 381 / 269 / 273 / 14 | 实体类 | 行格式与 DB 落库形状 | **M5 `richer-engine`** 共享 `entities` |
| `src/trading-engine/utils/RoundSummary.js` | 579 | `{ RoundSummary }` | 轮次摘要（**当前引擎仅构造/引用未写字段；`totalSignals` 等不存在→undefined**，§9.5） | **M5 `richer-engine`**（参考/可选） |
| `src/trading-engine/core/experiment-instance-lock.js` | 152 | `{ acquireExperimentLock, releaseExperimentLock, lockDeniedMessage, lockFilePath }` | 单实例本机锁（tmpdir `richer-js-exp-<id>.lock`，`wx` + pid/cmdline 校验 + stale 自愈） | **M5 `richer-engine`/CLI** |
| `src/trading-engine/core/TxSeenSignal.js` | — | `{ TxSeenSignal }` | live WSS 快速回执信号（waiter Map） | **M5 `richer-engine`** |
| `src/trading-engine/core/latency-trace.js` | 242 | 埋点模块 | 延迟埋点（observability；不进决策） | **M5 `richer-engine`**（可观测，非语义） |
| `src/trading-engine/core/{TickDebouncer,SellConfirmDebouncer,BuySignalThrottle,FpRetryTracker,platforms}.js` | 140/237/125/130/29 | 见名 | 纯状态机/纯函数 | **M1 `richer-core`（已 spec，引用）** |
| `src/trading-engine/core/{sell-debounce,stall-sell-leg,burst-cooldown-exit,factor-sell-filter,sell-gate-layer,gate-layer}.js` | 196/230/202/621/737/514 | 见名 | 纯函数/决策核 | **M1/M3（已 spec，引用不重复）** |
| `src/trading-engine/core/entry-premise.js` | 234 | 见名 | 前提确认纯函数 | **M3 `richer-strategy`（已 spec，引用）** |
| `src/trading-engine/core/external-trailing-exit.js` | 68 | `{ DEFAULT_DRAWDOWN_PCT, evaluateExternalTrailingExit }` | 外盘 25% 回撤退出纯函数（Decimal 恰线） | **M4 `richer-collector`**（引擎接线 M5） |
| `src/trading-engine/core/{AccountHealthMonitor,GmgnEntryCheckService,GmgnPreBuyService,TokenCorpusEnricher,IpfsCacheWriter}.js` | — | — | 默认关服务/叙事旁路 | **不迁（Gate 0）**，默认缺段/false 零行为；显式 `enabled:true` → fail-fast（§3.6 E7/E8；Lead 裁定） |
| `src/trading-engine/core/ObservationSignalService.js` | 178 | `ObservationSignalService` | 观察信号（默认关；**范围内迁移**） | **M5 `richer-engine::support::observation`（迁，默认关）**；缺段/`enabled!==true` 零构造零调用；显式实验 `enabled:true` 走完整契约且**不 fail-fast**；构造/init 失败引擎 catch→`_observationService=null`+error 日志、交易继续（traders-live §4.10.6.1；Lead B3；§3.6.3 E8 排除） |
| `src/web/services/ExperimentDataService.js`（M5 消费面：`saveToken`/`updateTokenStatus`/`updateTokenCorpus`/`getTrades`/`getTokensMetaForRestore`） | — | 数据服务 | token 行保存（含 `narrative_material_id` 提取）、trades/meta 读取 | **M5 数据层/`richer-supabase` 适配**（§8.5/§12；`saveToken` 语义按 B7 修正） |
| `src/trading-engine/core/TxSeenSignal.js` 实际方法 | 76 | `notify`/`waitFor`/`pendingCount` | 见 §9.6（B5：方法名 `waitFor`，非 `waitForTransaction`） | M5 `richer-engine` |
| `src/trading-engine/core/FactorBuilder.js` | — | `buildFactorValuesForTimeSeries` / `buildPreBuyCheckFactorValues` / `getAvailableFactorIds` | 因子快照白名单/透传与预检查因子映射 | **M1 `richer-fa`（core spec Q3 已裁定）**；M5 调用其产物 |
| `src/strategies/StrategyEngine.js` / `ConditionEvaluator.js` | — | 见 M1 spec | 买/卖腿装载、校验、排序、evaluate | **M1 `richer-strategy`（已 spec）** |
| `src/trading-engine/pre-check/aggregator-routers.js` | — | `AGGREGATOR_ROUTER_ADDRS` 等 | 常量 | **M3/M1 随 FA/cheat**；legacy preBuy 服务本体不迁 |

> 说明：本表行数为 2026-12-24 本机 `wc -l` 实测（`gate-layer.js` 514 行、`sell-gate-layer.js` 737 行、`factor-sell-filter.js` 621 行、`stall-sell-leg.js` 230 行、`burst-cooldown-exit.js` 202 行、`entry-premise.js` 234 行、`external-trailing-exit.js` 68 行、`TxSeenSignal.js` 76 行、`IPortfolio.js` 425 行、`FactorBuilder.js` 902 行）。

### 0.2 与 M2 已落定 Backtest spec 的对齐（不重复定义）

已存在于 `docs/rust-migration/specs/` 的权威，本文件只引用、不重定义：
- `richer-core/core-pure-modules.md`：`TickDebouncer` §8、`SellConfirmDebouncer` §7、`BuySignalThrottle` §9、`FpRetryTracker` §10、`platforms` §11、`sell-debounce` §5、`block-clock` §4、`replay-yield` §6；时钟/定时器抽象 §3.5；`SellConfirmDebouncer`/`TickDebouncer` real 模式 driver 的 M5 接线约束 §7.7/§8（M1 只出状态机）。
- `richer-strategy/strategy-engine-legs.md`：`loadStrategies`/校验/腿归一/优先级/腿级去抖接线/策略包数据契约。
- `richer-strategy/condition-evaluator.md`：条件 AST 求值/未知因子防线。
- `richer-analysis/tpa-sell-gate.md`：TPA 门（`tpa-conviction`/`tpa-gate`/`TpaGateService`）、`sell-gate-layer.js`、`factor-sell-filter.js`、`stall-sell-leg`、`burst-cooldown-exit`、`entry-premise`、卖侧 engine 接线契约（§3.3–§3.7）。
- `richer-analysis/factor-checks.md`：FP 因子门判据、`factor-responders`（AF3/CF1）、`gate-layer.js` 纯函数契约（§4），特别是 §4.6 `decideGateLayer` 全分支与 §4.8 重评/续跑。
- `richer-analysis/point-type-routing.md`：`classifyPointType` / `classifySellPointType` / 注册表 29+7 / policy / `premise` 数据与派生（§2.9 `premise` 消费点）、启动防线（§2.10）。
- `richer-analysis/cheat-analysis.md`：`CheatCheckService` v2 因子代门/AF3 调用形状、`_factorGate` 恒 healthy、`_cheatGateFactorEvaluate` 消费形状、失败/run 语义（§9）。
- `richer-analysis/buy-point-analysis.md`：`BuyPointCheckService`（`prepareGateLayer`/`evaluateFactorPreBuy`/`evaluateFactorBp` 因子代路径）、`buyDerived`、mapper、`_writeRow`、`participantProfile`（§3.5）。
- `richer-backtest/backtest-engine.md`：`BacktestEngine` 全契约（§2 构造/初始化、§4 主循环与买/卖路径/硬出口/收尾、§5 虚拟成交/行写点/写缓冲/统计、§6 差异表与 Gate 0、§7 确定性注入、§12 裁定）。**与 Backtest 共享的纯逻辑/接口由两份 spec 共同锁定；回测侧差异/开关以 M2 spec 为准，实时/虚拟侧以本文为准。**

本文件新增/展开的权威面：
1. `AbstractTradingEngine` + `FourMemeWssTradingEngine` + `FlapWssTradingEngine` 的实时/虚拟侧完整行为（构造、初始化顺序、主循环 interval、买/卖路径编排、执行层 virtual/live、恢复、手工交易、外盘接管、断流/burst/premise/止损驱动、信号写队列/缓存、状态更新）。
2. `TokenPool` / `PortfolioManager`（+Calculator/Tracker） / `Trade` / `TradeSignal` / `Experiment` / `RoundSummary` / `experiment-instance-lock` / `TxSeenSignal` / `latency-trace` 的完整契约（**单一实现均归 `richer-engine`**；`richer-backtest` 依赖复用，§15）。
3. M5 的 Gate 0 fail-fast / 停用服务边界（**Lead 裁定已闭合**；M3 `gate0.rs` 复用、Rust 仅 unified v2 门层、§3.6/§3.7）与 OQ 状态表（§17）。
4. **`richer-engine::factor_adapter` 唯一适配契约**（FA `FactorMap` → 策略 `FactorResults`，每帧一次；引用 M3 `point-type-routing.md` §7.4，§10.1/§15）。

### 0.3 范围外 / 不迁（Gate 0 裁定）

| 模块/行为 | 处置 | 依据 |
|---|---|---|
| 叙事引擎 `src/narrative/**`（分析器/直调/预载/轮次状态机）、`NarrativeDirectCaller`、`SameNarrativeLeaderService`、`narrativeTriggerCondition`/`narrativeCallCondition`/`narrativePrefetchCondition` | **不迁**；实时/虚拟引擎零叙事调用/零轮次行/零拉黑/零投影；**三字段非空（买/卖腿）→ 启动 fail-fast**（Lead 裁定 E4）；FA 叙事键默认值由 M1 锁定 | active-surface Gate 0；core spec §2；§3.6 |
| Jev v1 检测链 `modules.cheatCheck|actFrontGate|buyPointCheck` 非 `'v2'`（含 v1/v3/null/非字符串）、旧四挂点门链 `_factorGateEvaluate`/`_actFrontGateEvaluate`/`_cheatGateEvaluateBinary`/`_bpGateEvaluate`/`_cheatGateEvaluate`（CD158） | **不迁**；启动 fail-fast（复用 M3 `richer_strategy::strategy::gate0` helper/错误码/文案；§3.6 B1/B3）；**Rust 仅迁 unified v2 门层**（三模块严格 `'v2'` + `factorCheck` 在场；gate 启用/signalGate 包缺一即 fail-fast，不走旧链/不静默跳过） | active-surface Gate 0；Lead B1/B3 裁定；point-type-routing §4；cheat-analysis §9 |
| legacy preBuy / GMGN 条件链（`PreBuyCheckService`、`EarlyParticipantCheckService`、`SameNameTokenService`、`StrongTraderPositionService`、`WalletClusterService`、`WalletLabelService`、`sniper-detector`、`GmgnRiskCheckService`、`GmgnWalletStatsService`、`NarrativeDirectCaller`、`SameNarrativeLeaderService`、`router-gate-state`、`_evaluatePermanentBlock`、腿字段 `preBuyCheckCondition`/`repeatBuyCheckCondition`/`narrativeCallCondition`/`narrativeTriggerCondition`/`narrativePrefetchCondition`/`gmgnCheckCondition`/`cheatCheckCondition`（买+卖腿）、实验 config `preBuyCheck` 等） | **不迁**；腿字段非空（买+卖腿）/实验 config 在场/匹配即 fail-fast（§3.6 E3–E6；`aggregator-routers.js` 常量迁移例外） | active-surface Gate 0；Lead B2 裁定 |
| gang 平台（`GangWssTradingEngine`、`GangBawTrader`、gang collector、`_buildGangTokenRecord`、gang 配置/平台/成员 meta） | **不迁**；`config.platform==='gang'` 或 `_wsPlatforms` 含 gang 或装载 token meta `platform==='gang'` → fail-fast（§3.6 E1） | CLAUDE.md；active-surface |
| 默认关服务：`gmgnPreBuy`、`gmgnWalletStats`、`accountHealthCheck`、`gmgnEntryCheck`、`onlineProfile`（OPB） | **不迁**；默认缺段/false=零行为零调用；**显式实验级 `enabled:true` → 启动 fail-fast**（Lead 裁定 §3.6 E7/E8；路径读实验自有键不读 `_mergedWsConfig()` base 合并） | active-surface Gate 0；Lead B2 裁定；core spec §2 |
| `observationSignals`（`ObservationSignalService`；叙事观察信号） | **迁（范围内；默认关）**：缺段/`enabled!==true` 零构造零调用零写；**显式实验级 `enabled:true` 走完整契约且不 fail-fast**（E8 服务集排除 `observationSignals`）；构造/init 异常由引擎 `_initializeDataSources` catch → `_observationService=null` + `logger.error(..., 'FourMemeWssTradingEngine', '观察信号机制启用失败，本次不启用: ...')`、进程/交易继续（traders-live §4.10.6.1） | **Lead B3 裁定（2026-12-24）**；abstract r5 同步；§3.6.3 E8/§6.9/§12/§17.1 OQ-M5-1 |
| 叙事语料补采 `TokenCorpusEnricher` / `IpfsCacheWriter`（`fourmemeWs/flapWs.corpusEnrich`） | **不迁**；`_handleNewToken` 不补采语料/不调 `updateTokenCorpus`；`corpusEnrich` base 默认 `enabled:true` 属活跃项，**不触发 Gate0 fail-fast**；差异已登记 DIV-M5-CORPUS（§3.7；Lead 已登记 commit `0e15cda0`） | core spec §2；Gate 0；Lead B2 裁定 |
| `ExperimentDataService.saveToken` 的 `narrative_material_id` 自动提取 | **保留轻量纯函数提取/落列（parity，B7 选 (a)）**；不迁叙事分析引擎/LLM；见 §8.5 | Lead B7 |
| 叙事素材 `material-id` 之外的 `ExperimentDataService.buildLLMAnalysis/deriveSuperIpLabels`（`updateTokenCorpus` 内） | **不迁**（叙事分析）；`updateTokenCorpus` 不调用；语料补采不迁 | Gate 0 |
| `src/news-monitor/**` | 不迁（用户确认） | active-surface Gate 0 |
| trader 实现内部（FourMemeDirectTrader/FlapPortalTrader/PancakeSwapV2Trader） | 由 `traders-live.md` 负责（`richer-engine::traders`）；本文只锁引擎调用面与返回契约（§7.3） | ledger `engine.traders` |

---

## 1. 引擎类层次与接口

### 1.1 类层次

```
ITradingEngine (interfaces/ITradingEngine.js: TradingMode, EngineStatus, 抽象接口)
  └─ AbstractTradingEngine (core/AbstractTradingEngine.js:52)
       ├─ FourMemeWssTradingEngine (implementations/FourMemeWssTradingEngine.js:106)
       │    ├─ FlapWssTradingEngine (implementations/FlapWssTradingEngine.js:27)   [迁移]
       │    └─ GangWssTradingEngine (implementations/GangWssTradingEngine.js:26)   [不迁]
       └─ BacktestEngine (implementations/BacktestEngine.js:237)                    [M2 spec]
```

- `TradingMode = { LIVE:'live', VIRTUAL:'virtual', BACKTEST:'backtest' }`；`EngineStatus = { STOPPED:'stopped', RUNNING:'running', ERROR:'error' }`（ITradingEngine L7-18）。
- 抽象方法（Abstract 抛错，子类实现）：`_initializeDataSources()`（L356）、`_runMainLoop()`（L418）、`_syncHoldings()`（L428）、`_executeBuy(signal,signalId,metadata)`（L441）、`_executeSell(signal,signalId,metadata)`（L454）、`_premiseEvaluateSellPath(token,factors,nowMs)`（L3175）。
- Getter（ITradingEngine 只读）：`id/name/mode/status/experiment`（Abstract L156-183），`isStopped`。
- `initialize` 幂等？否：重复调用会重读实验/重建组件；`start()` 在 `_status===RUNNING` 时 warn 并直接返回（L307-310）。
- `FourMemeWssTradingEngine` 覆写：`_updateComponentLoggers`（L300）、`_initializeDataSources`（L304）、`_wsConfigSectionName`（L1234）、`_wsPlatforms`（L1244）、`_mergedWsConfig`（L1250）、`_createCollectors`（L1268）、`_liveTraderType`（L1377）、`_liveTraderTypeFor`（L1385）、`_postTraderInit`（L1393）、`_initializeLiveTrader`（L1418）、`_runMainLoop`（L1668）、`_syncHoldings`（L1886）、`stop`（L1914）、`_evaluateBuyPath`（L2562）、`_executeBuy`（L4492）、`_executeSell`（L4547）、`_calculateBuyAmount`（L5988）、`processSignal`（L6000）、`_premiseEvaluateSellPath`（L3767）、`_buildTokenInfo`（L6363）、`_evaluatePermanentBlock`（L6378，legacy 不迁）以及各机制发射/扫描方法。
- `FlapWssTradingEngine` 完全复用父类，仅 4 点差异：构造后改 `_id='flapWs_'+Date.now()`/`_name='Flap WSS Trading Engine'`（L30-31）；`_wsConfigSectionName` 返回 `'flapWs'`（L35）；`_wsPlatforms` 恒 `['flap']`（L42）；`_buildTokenInfo` 返回不含 name、`innerPair = token.token+'_fl'`（L47）；`_liveTraderType` 返回 `'flap'`（L60）。

### 1.2 构造（精确字段初值）

`AbstractTradingEngine.constructor(config={})`（L61-151）：
```js
this._id = config.id || `engine_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
this._name = config.name || 'AbstractTradingEngine';
this._mode = config.mode || TradingMode.VIRTUAL;
this._blockchain = config.blockchain || 'bsc';
this._status = EngineStatus.STOPPED;
this._tokenPool=null; this._strategyEngine=null; this._portfolioManager=null; this._roundSummary=null; this._logger=null;
this._pointTypeActiveById=null; this._pointTypeDisabledLegs=[];
this._pointTypeCardQuota=null;
this._sellPointTypeActiveById=null; this._sellPointTypePolicyById=null;
this._premiseEnabled=false; this._premiseByType=null; this._premiseEval=null; this._lastPremiseScanTs=null;
this._premiseLegIds=new Set(); this._premiseLegTypeByLegId=new Map(); this._premiseConfirmLegIds=new Map();
this._premiseFailExitActive=false;
this._sellHardExitsEnabled=true;
this._experiment=null; this._experimentId=null; this._portfolioId=null;
this._loopCount=0; this._isStopped=true;
this._config=config; this._telegramNotifier=null;
this._statsInterval=null; this._lastStatsTime=null; this._statsEnabled=true;
this._tokenBuyNotificationState=new Map();
this._signalRowCache=new Map();        // signalId → 完整行（INSERT 回读）
this._signalMetaWriteChains=new Map(); // signalId → 末次写 promise
this._signalInsertWaits=new Map();     // signalId → Promise<{ok}>
this._eventService=new ExperimentEventService();
const eventConfig = this._config?.strategiesConfig?.eventRecording;
this._eventRecordingConfig = {
  enabled: eventConfig?.enabled !== false,
  buySignalIndices: this._parseSignalIndices(eventConfig?.buySignalIndices), // 缺省 Set([1,3])
  sellSignals: eventConfig?.sellSignals === 'none' ? 'none' : 'all',
  onlyExecuted: eventConfig?.onlyExecuted === true,
};
```
注意：构造 `Abstract` 传入的是引擎构造入参（通常不含 strategiesConfig，故 `eventRecording` 默认取缺省直到 initialize 加载实验后仍**不会重读实验 config 的 eventRecording**——`_eventRecordingConfig` 只有构造时读取 `this._config`；FourMeme 构造未传 `strategiesConfig` → 实验配置 eventRecording 实际不生效。属 quirk；Lead quirk parity 已闭合（§17.1 OQ-M5-7）：Rust 默认逐位复刻）。

`FourMemeWssTradingEngine.constructor(engineConfig={})`（L112-230）：
- `super({ id:'fourmemeWs_'+Date.now(), name:'FourMeme WSS Trading Engine', mode: engineConfig.tradingMode==='live' ? LIVE : VIRTUAL, blockchain:'bsc' })`
- `this._isLive = engineConfig.tradingMode === 'live'`；若 live → `latencyTrace.startEventLoopMonitor()`
- `this.initialBalance = engineConfig.initialBalance || 100`；`this._currentBalance = this.initialBalance`
- `dataService = new ExperimentDataService()`；`logger = new Logger({dir:'./logs', experimentId:null})`
- 组件占位：`_factorAggregator=null`、`_collectors=[]`、`_collectorsByPlatform=new Map()`、`_senderResolver=null`、`_eventWriter=null`、`_preBuyCheckService=null`、`_strategyEngine=null`
- 运行状态：`_seenTokens=Set`（`${token}-bsc`）、`_buyingTokens=Set`、`_sellingTokens=Set`、`_restoreAnchors=Map`、`_routerGateState=Map`（legacy）、`_intervals={}`、`_wssDownFlagged=false`
- live 状态：`_trader=null`、`_liveTraderMap=null`、`_walletAddress=null`、`_lastKnownBnbUsd=0`、`_sellCooldownUntil=Map`、`_sellFailStreak=Map`、`_buyFailStreak=Map`、`_buyBlockedTokens=Set`、`_pcsTrader=null`
- 外盘状态：`_externalMarketWatcher=null`、`_externalMarketEnabled=false`、`_externalDrawdownSellPct=25`、`_externalManagedTokens=Set`、`_externalTrailingStates=Map`、`_externalWatchInfo=Map`、`_externalAlerted=Map`（`_externalRetryMs` 在 `_initExternalMarketWatcher` 置，缺省 15000）
- 先 `this._applyWsConfig(baseConfig[this._wsConfigSectionName()] || {})`（构造时仅 base 段；实验级覆盖在 `_initializeDataSources` 重读）
- `_buyDebouncer = new TickDebouncer({debounceMs:this._signalDebounceMs, maxWaitMs:this._signalDebounceMaxWaitMs, mode:'real', onFire:(tokenAddress,tick)=>{this.metrics.debounceFired++; this._runBuyEvaluation(tokenAddress,tick);}})`（L170-179）
- `_sellConfirmDebouncer = this._createSellConfirmDebouncer()`（real 中性占位，见 §1.4）
- 闩锁/账本：`_tokenLocks=Set`、`_cumLossTotals=Map`、`_cumLossLockPct=null`、`_roundLedger=Map`、`_tokenCards=Map`、`_perCardBNB=null`、`_cardsEnabled=false`、`_manualSellLocks=Set`、`_manualBuyLocks=Set`
- `metrics = { totalTrades:0, successfulTrades:0, failedTrades:0, totalSignals:0, executedSignals:0, factorsUpdatedCount:0, lastFactorsUpdatedAt:null, lastBuyEvalAt:null, debounceFired:0, debounceSuppressed:0, buySignalThrottled:0 }`
  - ⚠ **实测**：`totalTrades/successfulTrades/failedTrades/totalSignals/executedSignals` 在 FourMeme 引擎中**全文件无自增点**（grep 仅 `debounceFired/debounceSuppressed/factorsUpdatedCount/lastFactorsUpdatedAt/buySignalThrottled` 被写；Backtest 的 `_executeBuy/_executeSell/_evaluateBuyPath` 才改这些键）→ 实时/虚拟 `getStats().metrics` 这些键恒 0；Rust 默认逐位复刻（§16 OQ-M5-6）。

### 1.3 `_applyWsConfig(wsConfig)`（FourMeme L233-284）精确默认表

`this._wsConfig = wsConfig || {}`，随后：
| 键（ws 段） | 内部字段 | 公式/默认（`??`/`===`） |
|---|---|---|
| `signalDebounceMs` | `_signalDebounceMs` | `?? 1500`（**base `config/default.json` 实际值 200**） |
| `signalDebounceMaxWaitMs` | `_signalDebounceMaxWaitMs` | `?? 5000`（base 实际 1000） |
| `pruneIntervalMs` | `_pruneIntervalMs` | `?? 300000` |
| `pruneMaxAgeMs` | `_pruneMaxAgeMs` | `?? 1800000` |
| `tokenPoolEvictMinAgeMs` | `_tokenPoolEvictMinAgeMs` | `?? null`（null=不淘汰） |
| `portfolioSnapshotIntervalMs` | `_portfolioSnapshotIntervalMs` | `?? 30000` |
| `wssDownGuardMs` | `_wssDownThresholdMs` | `?? 900000` |
| `downGuardSelfHealMs` | `_wssSelfHealMs` | `?? 300000` |
| `signalGatePerTickEval` | `_signalGatePerTickEval` | `=== true`（缺省 false；T132 缺省关） |
| `sellHardExitsEnabled` | `_sellHardExitsEnabled` | `!== false`（缺省 true；T412） |
| `live.reserveNative` | `_reserveNative` (Decimal) | `new Decimal(live.reserveNative ?? 0.01)` |
| `live.slippageTolerance` | `_liveSlippagePct` | `?? 5`（**base 实际 20**） |
| `live.maxGasPrice` | `_liveMaxGasPriceGwei` | `?? 10` |
| `live.gasBidMultiplier` | `_liveGasBidMultiplier` | `?? 4` |
| `live.gasBidMinGwei` | `_liveGasBidMinGwei` | `?? 0.2` |
| `live.maxTaxBps` | `_liveMaxTaxBps` | `?? 300` |
| `live.holdingsSyncMs` | `_liveHoldingsSyncMs` | `?? 300000` |
| `live.sellFailureCooldownMs` | `_sellFailureCooldownMs` | `?? 60000` |
| `live.minOutRatio` | `_liveMinOutRatio` | `?? 0.5` |
| `live.maxPositionTokens` | `_liveMaxPositionTokens` | `?? 0`（0=不限） |
| `live.sellCircuitBreakerFailures` | `_sellCbFailures` | `?? 5` |
| `live.sellCircuitBreakerCooldownMs` | `_sellCbCooldownMs` | `?? 1800000` |
| `live.txWaitTimeoutMs` | `_liveTxWaitTimeoutMs` | `?? 120000` |
| `live.txReceiptViaWss` | `_liveTxReceiptViaWss` | `!== false`（缺省 true） |
| `live.buyCircuitBreakerFailures` | `_buyCbFailures` | `?? 3` |
| `live.dustCloseValueBnb` | `_dustCloseValueBnb` | `?? 0.0001` |

- `_mergedWsConfig()`（L1250）：`{ ...(baseConfig[this._wsConfigSectionName()] || {}), ...(this._experiment?.config?.[this._wsConfigSectionName()] || {}) }`（**浅合并**：实验段整体覆盖同名顶层键；`live`/`externalMarket` 若实验只写部分键会整段覆盖 base）。
- 构造时 `_applyWsConfig(base)`；`_initializeDataSources` 首部再次 `_applyWsConfig(this._mergedWsConfig())` 并重建两个 debouncer（初始化阶段无 pending，安全）。
- **配置段路由**：引擎级参数恒读 `_wsConfigSectionName()`（base=`fourmemeWs`，Flap=`flapWs`；platform='both' 仍读 `fourmemeWs`，见 L305-311）。collector 侧在 `_createCollectors` 中**按平台各取自己的段**（fourmeme→`fourmemeWs`，flap→`flapWs`）再与 `experiment.config[段]` 浅合并（L1312-1319）。
- 退役键：实验 config 自身 ws 段若带 `sellDebounceMs`/`sellDebounceMinTicks`/`sellDebounceMaxWaitMs` → 启动 warn 一次，不快失败（`_warnRetiredSellDebounceKeys` L1221-1229）。
- 默认 `config/default.json`（2026-12-24 实测）：`fourmemeWs.signalDebounceMs=200, signalDebounceMaxWaitMs=1000, buySignalCooldownMs=3000, buySignalMaxPerToken=5, buySignalCooldownTicks=0, pruneIntervalMs=300000, pruneMaxAgeMs=1800000, portfolioSnapshotIntervalMs=30000, wssDownGuardMs=900000, downGuardSelfHealMs=300000, live={reserveNative:0.01, slippageTolerance:20, maxGasPrice:10, gasBidMultiplier:4, gasBidMinGwei:0.2, maxTaxBps:300, holdingsSyncMs:300000, sellFailureCooldownMs:60000, minOutRatio:0.5, maxPositionTokens:0, sellCircuitBreakerFailures:5, sellCircuitBreakerCooldownMs:1800000, txWaitTimeoutMs:120000, dustCloseValueBnb:0.0001}, externalMarket={enabled:true, drawdownSellPct:25, quoteRateTtlMs:30000, retryIntervalMs:15000, fetchTimeoutMs:8000}`；`fourmemeWs` 无 `signalGatePerTickEval`/`sellHardExitsEnabled` 键、`gmgnPreBuy.enabled=false`、`accountHealthCheck.enabled=false`、`gmgnEntryCheck.enabled=false`、`onlineProfile.enabled=false`；`flapWs` 键集少 `cheatCheck/buyPointCheck/gmgnCheck/factorSellFilter/onlineProfile/...`，经 `_mergedWsConfig` 读 `flapWs` 段（缺段=undefined→服务默认关/无配置）。`telegram.liveAlerts.enabled=true`；`senderResolve.enabled=true`（含 rpcUrls/concurrency 8/backlogLimit 20000/retryLimit 2/retryDelayMs 3000/kindCacheLimit 200000/txFromCacheLimit 50000/logEvery 10000/callTimeoutMs 0/blockCacheLimit 16/routerEventMapLimit 50000）。

### 1.4 卖确认去抖器构造（`_createSellConfirmDebouncer`, L1209-1214）

- `new SellConfirmDebouncer(sellDebouncerCtorParams('real', (tokenAddress,tick,fireTs,info)=>this._onSellDebounceFire(...)))`
- `sellDebouncerCtorParams('real', onFire)` 返回 `{debounceMs:0, minTicks:0, maxWaitMs:120000, mode:'real', onFire}`（M1 core spec §5.3）——**中性占位**；每次 `touch` 必带腿级三键（`sell-debounce.resolveSellLegDebounce`），`debounceMs` 由 entry 固化，不依赖构造值。
- 状态机完整契约见 core spec §7（首真起计/`minTicks`+`maxWaitMs` 双门/`seenKeys` Set 去重 ≤minTicks+1/`tick=null` 不计证据/real timer 驱动/`maxTimer` 仅 `minTicks>0 && maxWaitMs>0` 武装/`_fire` 第4参 info 快照）。

### 1.5 `buyDebouncer` 语义引用

- `TickDebouncer` real 模式（core spec §8）；`touch(tokenAddress,tick)`（四参仅 virtual 用 `touchTs`）；burst 内每 tick 重置 timer；`maxWaitMs>0` 时自 burst 起点强制 timer。`_scheduleDebouncedBuy`：若 pending 已有该 token → `metrics.debounceSuppressed++`，然后 `touch`。
- 去抖 fire 回调：`metrics.debounceFired++` → `_runBuyEvaluation(tokenAddress,tick)`（§4.2）。

---

## 2. 初始化、生命周期、主循环、锁

### 2.1 `initialize(experimentOrId)`（Abstract L192-252）精确顺序

1. `getLazyModules()`（require TokenPool / StrategyEngine / PortfolioManager / RoundSummary）。
2. 加载实验：`typeof === 'string'` → `dbManager.getClient().from('experiments').select('*').eq('id',id).single()`；失败/空 → throw ``实验加载失败: ${error?.message || '未找到实验'}``；否则 `new Experiment(data)`；非字符串直接用传入实体（不查 DB）。
3. `_experimentId = experiment.id`；`_portfolioId = 'portfolio_' + experimentId`；`_blockchain = experiment.config?.blockchain || experiment.blockchain || 'bsc'`。
4. `_logger = new Logger({experimentId})`；`await _logger.initialize()`；info 打印 config。
5. `await _resolveStrategyPack()`（§3）。
6. `if (typeof _updateComponentLoggers === 'function') await _updateComponentLoggers()`（FourMeme：`logger.setExperimentId(experimentId)`）。
7. `await _initializeComponents()`（§2.2）。
8. `await _initializeDataSources()`（子类；§2.3）。
9. `_status = STOPPED; _isStopped = true;` info 完成。

### 2.2 `_initializeComponents()`（Abstract L259-296）

1. `new TokenPool({ blockchain: this._blockchain })` → `await initialize()`（⚠ 这里把 `{blockchain}` 传成 logger；FourMeme 在 `_initializeDataSources` 会**覆盖**为 `new TokenPool(this.logger)`，见 §2.3 step 13）。
2. `new PortfolioManager()` → `await initialize()`（no-op resolve）。
3. `await _initializeTelegramNotifier()`：仅 `mode===LIVE && baseConfig.telegram.liveAlerts.enabled===true` 才构造 `new TelegramNotifier({enabled:true})` + `setDbManager(dbManager)`；`notifier.enabled` 为真 info「Telegram 通知已启用」，否则 warn 凭证缺失。virtual/backtest 恒 null。
4. `await _initializeStatsConfig()`：实验 config 无/缺 → `_statsInterval=30*60*1000`、`_statsEnabled=true`；否则读 `experiment.config.strategiesConfig.stats`：`_statsInterval = stats.interval || 1800000`；`_statsEnabled = stats.enabled !== false`；info「统计配置已初始化」。
5. `initialBalance = this.initialBalance || this._experiment.initial_capital || 10`（FourMeme `initialBalance` 构造缺省 100）。
6. `this._portfolioId = await this._portfolioManager.createPortfolio(initialBalance, { id:this._portfolioId, blockchain:this._blockchain, initialCapital:initialBalance })`——**PM 实际生成并返回 `portfolio_<nextPortfolioId++>_<Date.now()>` 覆盖 `_portfolioId`**（§9.2）。
7. `_roundSummary = new RoundSummary(experimentId, logger, blockchain)`。

### 2.3 `FourMemeWssTradingEngine._initializeDataSources()`（L304-1202）精确顺序（含不迁标注）

> Rust 必须在配置/策略包阶段先执行 §3.6 Gate 0 fail-fast；以下步骤按 JS 顺序给出，标 **[不迁]** 的步骤 Rust 不构造服务/不调用、但在对应位置保持后续状态初值（如 `_premiseEnabled=false` 等）。

1. 若 `experiment.config.platform === 'both'`：`_name='Dual WSS Trading Engine (fourmeme+flap)'`，info 双平台日志。
2. `this._applyWsConfig(this._mergedWsConfig())`（§1.3）；若 `_sellHardExitsEnabled===false` info 日志；`_warnRetiredSellDebounceKeys()`；重建 `_buyDebouncer`（real，onFire 同构造）与 `_sellConfirmDebouncer`。
3. `const supabase = dbManager.getClient()`。
4. **[不迁]** `PreBuyCheckService`（config = `{...baseConfig.preBuyCheck, ...(experiment.config.preBuyCheck||{})}`）+ info。
5. **[不迁]** `NarrativeDirectCaller`、`_narrativeBlockedTokens`、`_narrativePrefetchEnabled`（`(wsMerged.narrativePrefetch||{}).enabled !== false`）、`_narrativePrefetchCond`、`_narrativeTriggerStates`、`_narrativeTriggerCondCache`、`_graduationSoldTokens=new Set()`、`_narrativeRetryWindowSec`（默认 300）、`_shouldBlockOnNarrative`、`_mapGmgnRiskFactors`。
6. **[不迁]** `GmgnRiskCheckService`（`_mergedWsConfig().gmgnCheck || {}`）。
7. **cheat 门服务（迁 v2）**：
   - `_packMod = m => _strategyDefinition?.modules?.[m] != null`
   - `_packFactor = m => _strategyDefinition?.modules?.[m] === FACTOR_GENERATION_KEY`（`'v2'`，来自 `module-registry`）
   - `_cheatCfg = _mergedWsConfig().cheatCheck || {}`；`_cheatMemEnabled = (_cheatCfg.memSource||{}).enabled === true`；`_cheatSettleCap = Number.isFinite(_cheatCfg.settleDelayMs)&&>0 ? value : 4000`
   - `new CheatCheckService({..._cheatCfg, enabled:_packMod('cheatCheck')}, logger, { waitIdle: token => _senderResolver ? _senderResolver.waitTokenIdle(token, _cheatSettleCap+1000) : true, ...(_cheatMemEnabled ? {pullTicks: token => this._cheatRingPull(token)} : {}), factorMode:_packFactor('cheatCheck') })`
   - `_cheatGateAwaitMs = finite(_cheatCfg.gate?.awaitMs) && >0 ? value : 15000`
   - `_actFrontGateEnabled = _packMod('actFrontGate')`；`_cheatBlockedTokens=new Set()`；`_cheatProjectedTokens=new Set()`；`_cheatFactorKeys=null`
   - ⚠ 注意 `CheatCheckService` 构造无条件执行 `parseActivityExemptLevels(gate.activityExemptLevels)`，非法配置会 throw（M3 cheat spec §9.1）→ 构造期 fail-fast。
8. **BP/FP 服务（迁 v2）**：
   - `_bpCfg = _mergedWsConfig().buyPointCheck || {}`；`_bpMemEnabled=(_bpCfg.memSource||{}).enabled===true`；`_bpSettleCap = finite(_bpCfg.settleDelayMs)&&>0 ? : 4000`
   - `new BuyPointCheckService({..._bpCfg, enabled:_packMod('buyPointCheck'), factorCheck:{...(_bpCfg.factorCheck||{}), enabled:_packMod('factorCheck')}}, logger, { waitIdle: ..., ...(_bpMemEnabled ? {pullTicks: token => this._cheatRingPull(token)} : {}), factorMode:_packFactor('buyPointCheck') })`
   - `_bpGateAwaitMs = finite(_bpCfg.gate?.awaitMs)&&>0 ? : 15000`
   - `_gateLayerUnified = !!(_packFactor('cheatCheck') && _packFactor('actFrontGate') && _packFactor('buyPointCheck') && _cheatCheckService.factorMode===true && _cheatCheckService.enabled && _buyPointCheckService.factorMode===true && _buyPointCheckService.enabled && _buyPointCheckService.factorEnabled)`（L501-506）
   - `_signalSourceTriggerCounts=new Map()`；`_signalSourceLastTriggerAt=new Map()`；`_sgPerTickExcludedIds=undefined`
9. **T110 买信号节流**：`new BuySignalThrottle(wsMerged.buySignalCooldownMs, wsMerged.buySignalMaxPerToken, wsMerged.buySignalCooldownTicks)`（构造默认：3s/5/0；§5.2）。
10. **[不迁]** `accountHealthCheck`（`_accountHealthEnabled = enabled===true`、monitor、状态、间隔）。
11. **[不迁]** `gmgnEntryCheck`（`_gmgnEntryEnabled = enabled===true`、service、states、holdMs 180s/scanMs min(scanIntervalSec,30)*1000=10s/retryMs 30s）。
12. **[不迁]** `gmgnPreBuy`（`_gmgnPreBuyEnabled = enabled===true`、service；启用时 info）。
13. **卖过滤初始化**：`this._initFactorSellFilter(_mergedWsConfig().factorSellFilter)`（Abstract L2848-2889；§6.1）。
14. **`observationSignals`（范围内迁移；默认关；Lead B3）**：仅实验 `observationSignals.enabled === true` 才构造 `ObservationSignalService` + `await init()`；构造校验/`init()` 抛错由引擎 try/catch → `_observationService=null` + `logger.error(experimentId,'FourMemeWssTradingEngine', \`观察信号机制启用失败，本次不启用: ${e.message}\`)`、交易继续（**不 fail-fast**；E8 排除；traders-live §4.10.6.1）。
15. **[不迁]** `SameNarrativeLeaderService`；**[不迁]** `TokenCorpusEnricher` + IpfsCacheWriter。
16. `this._tokenPool = new TokenPool(this.logger)`（**覆盖基类实例**；config 缺省：observationWindow 20min/maxAge=20*60*1000，stagnation 默认为 enabled true、minDuration 5min、minDataPoints 15、threshold 1.0）。
17. **FA 构造**：
    - `wsMerged = this._mergedWsConfig()`
    - `new FourMemeFactorAggregator({ fourmemeWs: wsMerged, maintainClassifierTracks: (wsMerged.onlineProfile||{}).enabled===true }, logger)`（⚠ 即使 OPB 不迁，`maintainClassifierTracks` 传值在 JS 取决于 onlineProfile；Rust 按不迁 OPB 设 `false`，见 §12/OQ）
    - `await loadFreshWalletWinrates(dbManager.getClient())` → `setFreshWalletProfiles`；**失败 throw**（message `新钱包画像集注入失败（freshWalletHoldPct 依赖）: ...`）
    - `on('factorsUpdated', data => this._onFactorsUpdated(data))`
    - **[不迁]** 叙事 factor config 投影（`setNarrativeFactorConfig`）；`FA.setMarketFeedEnabled(true)`；`_marketRegimeWriteFails=0`；info。
    - 11 个名单 loader（全部 try/catch warn fail-open，顺序）：`loadSmartBotWallets(supabase, factorParams.smartBotCategory)`、`loadSniperWallets(supabase)`、`loadCopyWalletRoster()`、`loadFamousCopyWallets()`、`loadFamousBehaviorGroups()`、`loadNotoriousWallets()`、`loadSmartMoneyWallets()`、`loadMachineWallets()`、`loadGmgnProfiledWallets()`、`loadSybilClusters()`、`loadCheatCrewWallets()`（11 项；各 warn 文案见源码 L711-797；加载失败方向由各名单契约定）。
18. **TPA 门服务**（无条件轻量构造）：`new TpaGateService(experiment.config?.tpaGate || {}, { logger })`；`initWalletTicksBuffer()`；`await preloadRecentWalletTicks(supabase)` fail-open（warn；成功 info 行/耗时/`sinceIso`）；`prewarmTokenProfiles(supabase)` fire-and-forget（成功 info tokens/cached/耗时；失败 warn）。
19. **[不迁]** `OnlineProfileBuilder`（`_mergedWsConfig().onlineProfile || {}`，start）。
20. **collectors**：`_createCollectors()`；info platforms 列表；`_initExternalMarketWatcher()`。
21. **策略引擎组装**：`const strategiesConfig = this._buildStrategyConfig()`（§3.5）；`new StrategyEngine({strategies: strategiesConfig})`；`availableFactorIds = getAvailableFactorIds()`（FactorBuilder：硬编码基础集 ∪ FA.getFactorKeys()）。
    - buy array mapping（`forEach((s,idx)`）字段精确（见 §3.5）。
    - sell array mapping（`s.id='sell_${idx}_${s.priority||0}'`…）见 §3.5。
    - `this._strategyEngine.loadStrategies(strategyArray, availableFactorIds, new Set(PreBuyCheckService.getConditionFactorKeys()), new Set(GmgnRiskCheckService.getConditionFactorKeys()))`（**Rust：legacy 条件字段已 fail-fast 空，不构造上述两个服务键集；loadStrategies 使用 FA 键集；引用 M1 spec**）。
    - `_cumLossLockPct = max(cumulativeLossLockPct of sell strategies where != null)`；无→null；info 策略数。
22. **FA preFilter 平移实时**：若 `_mergedWsConfig().faPreFilter !== false`（缺省开）：遍历 buy 策略 `s.condition`（AST，非字符串）→ `ConditionEvaluator.extractBuyRangeFromCondition(condition)` 收集 ranges → `FA.setPreFilter(ranges.length? ranges : null)`；打日志「FA preFilter 已启用…」或「开启但无可提取 age 区间…」；`faPreFilter === false` 不调（不同步清空？FA 新实例默认无 prefilter）。
23. **交易金额/永久阻断/卡牌**：`_tradeAmount = experiment.config.tradeAmount || 0.1`；`_permanentBlockCondition = strategiesConfig.permanentBlockCondition || null`（**[不迁] fail-fast 字段**）；`_tokenBlacklist = new Map()`；`perCard = Number(experiment.config.positionManagement?.perCardBNB)`；`_perCardBNB = finite && >0 ? perCard : null`；`_cardsEnabled = _perCardBNB != null`；info。
24. **引擎级止损双腿配置**：`_sl = experiment.config.stopLoss || {}`；`_stopLossTimeSec = finite(timeStopMinutes)&&>0 ? *60 : null`；`_stopLossPricePct = finite(priceStopPercent)&&<0 ? : null`；`_stopLossScanMs = finite(scanIntervalSec)&&>0 ? *1000 : null`；`_stopLossEnabled = !!(timeSec || pricePct)`；若启用 info。
25. **持仓卖腿兜底扫描/断流/驱动配置**（§6.7）：`_sellLegs`（action sell）；`_sellLegScanEnabled = _sellLegs.length>0`；`_stallLegs = _sellLegs.filter(isStallSellLeg)`；`_stalledSellLegScanEnabled = _stallLegs.length>0`；`_stalledScanAfterSec` = 首个带正数 `stalledScanAfterSec` 的 stall 腿值，否则 45；`_holdingsScanMs = _stopLossScanMs != null ? _stopLossScanMs : (finite(sellScanIntervalSec)&&>0 ? *1000 : 30000)`；`_sellLegStallMs = 60000`；若 `_stalledSellLegScanEnabled` 挂 `_intervals.stalledSellLegs = setInterval(()=>{_scanStalledSellLegs().catch(error)}, 1000)`。
26. **burstCooldown 配置**：`_bcCfg = _strategyDefinition ? _strategyDefinition.burstCooldown : undefined`；`_burstCooldown = _bcCfg ? { check1Sec: finite(Number(_bcCfg.check1Sec)) ? Number : defaults.check1Sec, check1MinAbsorbBnb, check2ConfirmSec, check2Sec, check2MinAbsorbBnb } : null`（默认 15 / 0.1 / 8 / 30 / 0.05，来自 `BURST_COOLDOWN_DEFAULTS`）；非 null → `FA.setBurstCrewRingEnabled(true)` + info；挂 1s `_intervals.burstCooldown`；**赋值必须在 interval 守卫之前**（0c748efd 误删事故）。
27. **前提确认扫描**：若 `_premiseEnabled` 挂 `_intervals.premiseExit = setInterval(()=>_scanPremiseExit(Date.now()), 1000)`。
28. **[不迁]** accountHealth interval、gmgnEntry interval。
29. **live 执行层**：若 `_isLive` → `await _initializeLiveTrader()`（§7.2）。
30. **重启恢复**：`await (this._isLive ? this._loadHoldingsLive() : this._loadHoldings())`（§8）。
31. **门链配置汇总日志**（一行：cheat/AF1/FP/BP 模块 on/off + awaitMs + recheck + maxPerToken + perTick + 卖过滤）；**启动摘要**（debounce/maxWait、卖腿去抖摘要 `summarizeSellLegDebounce`、快照周期、断流阈值）。

> Rust 可按「保留依赖序」重构，但下列**副作用时序不可换**：① fresh wallet 画像注入失败 throw；② 名单加载失败只 warn；③ `_createCollectors` 前 FA/TPA/cheat/BP/过滤/节流均已就绪（collector 启动在 `_runMainLoop`）；④ live trader 初始化必须在 `_loadHoldingsLive` 之前；⑤ 重启恢复必须在 collector 启动前；⑥ strategyEngine 装载前 `_buildStrategyConfig` 过滤停用专属腿。

### 2.4 `start()` / `stop()` / 锁 / 入口

- `start()`（Abstract L302-322）：无 `_experiment` → throw「引擎未初始化，请先调用 initialize()」；已 RUNNING → warn 返回；置 `_status=RUNNING`、`_isStopped=false`；`await _updateExperimentStatus('running')`；info；`await _runMainLoop()`（**B4 修正**：实时/虚拟 `_runMainLoop` 在完成 collectors.start + intervals 注册后**立即 resolve 返回**，`start()` 随之返回；`main.js`/`run-engine.js` 依赖此语义打印「引擎运行中」；进程保活由 interval + collector 事件循环负责，`stop()` 为独立信号。**回测** `_runMainLoop` 跑完整回放才返回（M2）。Rust 必须保持「注册后立即返回」；若改为常驻挂起式必须登记 `divergence.json` 并同步 CLI 启动流程）。
- `FourMemeWssTradingEngine.stop()`（L1914-2056）精确顺序：
  1. `if (_isStopped) return`。
  2. 清所有 `_intervals`（`Object.keys` 遍历 clearInterval）并置 `{}`。
  3. `_buyDebouncer.clearAll()`、`_sellConfirmDebouncer.clearAll()`。
  4. **采集停链顺序（红线）**：① `await _eventWriter.stop()`（catch error log）；② `await _senderResolver.stop()`（catch log）；③ 逐个 `await c.stop()`（catch log）；`_collectors=[]`；`_collectorsByPlatform.clear()`。
  5. 外盘 watcher：`await stop()`（catch log）、置 null、`_externalMarketEnabled=false`、清 managed/trailing/watchInfo/alerted。
  6. `FA.setMarketFeedEnabled(false)`（清 mod 级截面 feed）。
  7. **[不迁]** `_onlineProfileBuilder.destroy()`。
  8. `_tpaGateService.destroy()`。
  9. **[不迁]** 叙事触发态清 + `FA.clearNarrativeFactors`。
  10. `_cheatProjectedTokens` 逐 token `FA.clearCheatFactors`/`clearCheatGatePriceAnchor`/`clearFactorPreBuyFactors`（catch? 无；同步调用）+ clear set；`_cheatBlockedTokens.clear()`；`_buySignalThrottle.clear()`。
  11. **[不迁]** accountHealth/gmgnEntry/perbuy 清态与 destroy（含 `clearAccountHealthFactors`/`clearGmgnEntryFactors`）。
  12. `await _cheatCheckService.drain(5000)`（catch warn）。
  13. `await super.stop()`：Abstract L328-346：if `_isStopped` return；`_isStopped=true`、`_status=STOPPED`；info（`totalTrades` 取 `_roundSummary?.totalSignals`，实际 undefined）；`await _createPortfolioSnapshot()`；`await _updateExperimentStatus('stopped')`。
  14. info 停止摘要（含 metrics）。
- **入口与单实例锁**：
  - `main.js`（CLI `start-experiment`）：先 `acquireExperimentLock(experimentId)`（**先于任何 DB 状态改动**；失败 `err.code='EXPERIMENT_LOCK_HELD'`，catch 中直接 `process.exit(1)` 且**不更新 status**）；`ExperimentFactory.load`；仅 `status==='initializing'` 可启动（`--force` 先把 status 置 `initializing`，仍必须过锁）；`_createEngine` 按 `tradingMode`/`platform` 选类（virtual: flap→Flap, gang→Gang, 其余/两者→FourMeme；live: gang→Gang, flap→Flap, 其余/both→FourMeme；backtest→BacktestEngine；`virtual.initialBalance = experiment.config?.virtual?.initialBalance || 100`）；`await engine.initialize(experimentId)`；非 backtest `await experimentFactory.updateStatus(id,'running')`（**注意 main.js 在 `engine.start()` 之前已把 DB 置 running，随后 `engine.start()` 内 `_updateExperimentStatus('running')` 再写一次 started_at/stopped_at=null**）；`await engine.start()`；非 backtest 注册 SIGINT/SIGTERM → `stop()`（`engine.stop()` → release lock → `updateStatus('stopped')` → 打印 metrics → exit 0）；backtest 不注册 graceful shutdown。
  - `src/run-engine.js <experimentId>`：先锁（失败 exit 1）；load；**live 实验显式拒绝**（throw「live 实验不能用 run-engine.js 启动…请用 main.js start-experiment」）；按 platform/backtest 选引擎，`new EngineClass({tradingMode: isBacktest?'backtest':'virtual'})`（**未传 initialBalance → FourMeme 默认 100**）；**在 `initialize/start` 之前注册 SIGINT/SIGTERM**（回测可能运行数小时）；`await initialize(id)`；`await start()`；回测跑完自然返回后 `releaseExperimentLock`；catch → release lock + exit 1。
  - 锁实现（`experiment-instance-lock.js`）：`lockFilePath = path.join(os.tmpdir(), 'richer-js-exp-' + experimentId + '.lock')`；`fs.writeFileSync(lockPath, JSON.stringify({pid, cmd:process.argv.join(' '), acquiredAt:ISO}), {flag:'wx'})`；撞锁读 holder：损坏/无 pid → unlink 重试；pid 不活 → stale unlink 重试；pid 活但 cmdline 不可读 → `{ok:false, reason:'unknown-alive', holderPid, holderCmd:null}`（fail-closed）；cmdline 含 experimentId → `{ok:false, reason:'held', ...}`；pid 活 cmdline 不含 → pid 复用 unlink 重试；最多 3 轮，未收敛 → unknown-alive；`releaseExperimentLock` 幂等（ENOENT 忽略）；`lockDeniedMessage` 输出可操作中文指引。
### 2.4.1 Rust CLI 信号优雅退出（M5 QA N4；`richer-cli`，2026-12-25）

- **范围**：只覆盖长运行生产 CLI 入口 `richer-cli engine` / `run-engine` / `start-experiment`（`engine::run_cli_subcommand_with` 在创建 `RealRunLoop` 后安装 `crate::signal` guard），且仅非 `--dry-run`、非 `--status`；`--dry-run`/`--status`/短命令/`backtest` 子命令不安装（保持默认信号行为，不阻塞）。guard Drop 恢复原 handler 并清原子态。
- **实现（`rust/crates/richer-cli/src/signal.rs` + `engine.rs`）**：
  - Unix `libc::sigaction` 注册 SIGINT/SIGTERM；`extern "C" fn` handler 只做无锁原子操作（`SIGNAL_COUNT.fetch_add`/`RECEIVED_SIGNAL.store`/`STOP_REQUESTED.store`）。**首信号**记录信号（`StopSignal::SigInt/SigTerm`），**第二信号**在 handler 内 `libc::_exit(128 + sig)` 立即强退（SIGINT=130 / SIGTERM=143）。handler 不分配、不加锁、不日志、不 unwind、不调 Rust 复杂代码。
  - `RealRunLoop::run` 每轮顶部与 `pump_host()` 之后检查 `stop_requested()`（生产=进程信号原子标志；轮询周期缺省 50ms，最坏延迟 50ms，无 self-pipe）。新增可注入接口 `RealRunLoop { ..., stop_flag: Option<Arc<AtomicBool>>, stop_signal: Option<StopSignal> }` + `RealRunLoop::new(timer, poll_interval_ms)`（`None` 缺省=生产行为）；`EngineRunLoop` 新增带缺省实现的 `stop_signal() -> Option<StopSignal>`（缺省 `None`）与 `stop_requested() -> bool`（缺省 `false`；`RealRunLoop` 覆写查信号/注入标志）。既有 `--max-runtime-ms` 契约不变（到点仍优雅 stop；无信号时输出 JSON 不含 `stoppedBySignal`）。
  - **正常信号路径**：loop 退出 → `EngineApp` 打印 `收到 {SIGINT|SIGTERM}，开始优雅停止…` → `engine.stop()`（`AbstractEngine::stop` 既有红线顺序 `eventWriter → senderResolver → collectors`、清 timers/debounce、停外盘 watcher、最终快照、`status=stopped`）→ 打印 `优雅停止完成` → 释放实例锁 → 输出既有结果 JSON（信号路径附加 `stoppedBySignal` 字段，其余键不变）→ 退出码 **0**。
  - **启动中信号**（锁/加载/初始化/ports build 之后、start 前检测 `stop_requested()`）：打印同样停止日志 → `engine.stop()`（`is_stopped=true` 天然幂等 no-op）→ 释放锁 → 输出结果 → 退出 **0**；不写 `running`/`stopped` 状态（实验保持启动前状态，对齐 `run-engine.js` 启动前注册信号时 `engine.stop()` no-op 的行为）。
  - **第二信号 / stop 中信号**：首信号已记录；第二信号直接 `_exit(128+sig)`（跳过 `engine.stop()` 剩余步骤、锁释放、最终输出；残留锁由下次启动 stale 检测自愈）。`stop` 幂等由 `AbstractEngine::stop` 的 `is_stopped` 守卫保证；`EngineApp` 在信号路径只调一次 stop（测试 `engine_stop_is_idempotent_on_signal_path` 覆盖 loop 内已 stop 再调一次）。
- **与 JS（`src/run-engine.js` / `main.js`）语义对照**：
  - 退出码：JS 优雅停 `process.exit(0)`；Rust 单信号同样 exit 0。**第二信号强退 130/143 是 Rust 扩展**（JS 仅 `process.on` 再次进入 handler，不强制退出）→ 登记候选 divergence `DIV-M5-SIGNAL-001`（pending Lead；本提交不改 `divergence.json` 既有项）。
  - 状态：`running` 预写 + `start` running + `stop` stopped 与 main.js / Rust 既有 CLI 一致；锁释放到位。启动中信号不写状态与 `run-engine.js` 一致（JS main.js 在 start 后才注册 handler，启动中信号走默认硬杀，Rust 统一提前覆盖启动窗）→ 细微差异候选 `DIV-M5-SIGNAL-002`。
  - 日志：JS `收到 ${signal} 信号，正在停止...`（main.js）/ `👋 收到 ${signal}，正在停止引擎...`（run-engine.js）；Rust 固定 `收到 SIGINT，开始优雅停止…` / `收到 SIGTERM，开始优雅停止…` + `优雅停止完成`。Rust 结果 JSON 追加 `stoppedBySignal`（仅信号路径）。
  - 时延：Rust 信号到 loop 退出 ≤50ms 轮询；JS 事件回调即时。信号处理安装时机：Rust 覆盖 lock→initialize→start→loop→stop 全窗；JS run-engine 在 initialize 前、main.js 在 start 后。
- **FFI / unsafe 审计**：`unsafe` 仅存在于 `richer-cli/src/signal.rs` 的最小 FFI 块（handler 第二信号 `libc::_exit`；`install` 的 `mem::zeroed`/`sigemptyset`/`sigaction` + SIGTERM 失败回滚；`Drop` 恢复 `sigaction`）；每块带 SAFETY 理由，错误格式化/日志/字符串分配全部在 `unsafe` 块外；handler 仅 `AtomicI32`/`AtomicBool`/`AtomicUsize` lock-free 原子操作（`RECEIVED_SIGNAL`/`STOP_REQUESTED`/`SIGNAL_COUNT`；先存信号再置 `AtomicBool` 停止标志）+ SIG-safe `_exit`，无分配/锁/日志。`richer-engine/src` 仍零 `unsafe`（`m5_static_guard` 绿）；`richer-cli` 其余源码无 `unsafe`。
- **Cargo 依赖**：`rust/crates/richer-cli/Cargo.toml` 新增 `[target.'cfg(unix)'.dependencies] libc = "0.2"`；`rust/Cargo.lock` 仅在 `richer-cli` dependencies 列表增加 `libc` 一条；`libc 0.2.192` 已在 workspace lock/缓存（getrandom/rand 既有依赖），**无新增包/版本、`--offline` 可构建**。
- **平台支持**：Unix（Linux/macOS）支持；非 Unix 编译通过（`libc` 不参与，`option` cfg），`signal::install()` 返回明确错误文案，CLI 打印 `⚠️ 信号处理注册失败（SIGINT/SIGTERM 优雅退出不可用，仍可运行）` 并继续（仅 `--max-runtime-ms` / 正常结束优雅停）。信号号 2/15 为 POSIX 常量；安装使用 `libc::SIGINT/SIGTERM` 常量，强退码用实际 `128+sig`。
- **测试与 tamper（零真实外网/DB/key/发单）**：
  - `richer-cli/src/signal.rs` 单测 5：StopSignal 映射/强退码；首信号记录且重复读取幂等；SIGTERM；`next_signal_action`（首=Record/次=ForceExit）；install+drop 恢复重置。
  - `tests/m5_engine_cli.rs`（新增 4）：`RealRunLoop` 注入 stop_flag 优雅退出并断言 `eventWriter→senderResolver→collectors` 顺序/各恰一次/状态 running→stopped/锁释放/日志/`stoppedBySignal`；启动前 stop_flag 跳过 start 且不写状态；无 collector 信号路径清理；loop 内已 stop 再 stop 幂等；既有 `--max-runtime-ms` 契约无信号日志。既有 `virtual_run_writes_running_then_stopped_with_stop_order` 保持。
  - `tests/m5_signal_graceful.rs`（4）：子进程第二 SIGINT 强退 130（首信号不杀进程、第二信号 5s 内退出、无残留）；**真实 `richer-cli` 二进制** `engine -e <id>` 对 loopback fake PostgREST + `ws://127.0.0.1:1/` + loopback RPC 分别收 SIGINT/SIGTERM：exit 0、日志两行、`finalStatus=stopped`/`stoppedBySignal`、PATCH experiments 含 running+stopped、锁文件已删。
  - tamper 反证（4/4 被 committed 测试捕获）：① 反转 `AbstractEngine::stop` 顺序（senderResolver 先于 eventWriter）→ 信号路径测试报 `red-line order violated`；② handler 忽略信号（不记录不退出）→ 真实二进制 SIGINT 测试超时失败；③ 第二信号不 `_exit` → `second_signal...` 5s 超时失败；④ `RealRunLoop::stop_signal` 忽略注入 stop_flag → 启动前 stop 测试失败（`collector_starts` 1≠0）。
- **残余/缺口（非阻断；不构成 Gate 5）**：无 self-pipe（≤50ms 轮询延迟，未在 182 量化）；第二信号强退跳过锁释放/最终状态（依赖 stale 自愈）；Windows/非 Unix 无信号优雅退出（运行时明示）；SIGKILL 仍非优雅；真实 live/ANKR/DB/链上钱包 canary 未做（本切片测试全 loopback/无真实网络）；handler 安装前（参数解析/env/base 配置/DB 配置构建）信号仍为默认终止（短窗）；`libc` 直接依赖仅 Unix 目标。本切片未标 Gate 5 完成。
- `_runMainLoop()`（FourMeme L1668-1796）：
  1. 启动所有 collectors `c.start()`。
  2. 若 `_externalMarketWatcher` 非空：挂 `_intervals.externalMarketRetry = setInterval(()=>_retryExternalMarketWatcher().catch(error), _externalMarketRetryMs || 15000)`。
  3. `_intervals.portfolioSnapshot` 每 `_portfolioSnapshotIntervalMs`：`_loopCount++`（⚠ 真实循环计数在 interval 内，不是每 tick）；`_createPortfolioSnapshot().catch(error)`。
  4. `_intervals.stats` 每 `_statsInterval || 1800000`：`_checkAndCalculateStats().catch(error)`。
  5. `_intervals.wssDownGuard` 每 60s：`_checkWssDownGuard().catch(error)`。
  6. 若 `_isLive`：`_intervals.latencyStats` 每 60s：收集各 collector.stats 延迟字段（pendingWait/tokenQuoteAwait/quoteConversionAwait + el99），变化才打 info。
  7. `_intervals.prune` 每 `_pruneIntervalMs`：① `held = lowercase(tokenAddress)` of `_getAllHoldings()`；`FA.pruneStaleTokens(_pruneMaxAgeMs, held)`（>0 info；异常 error）；② `_tpaGateService.trimWalletTicksBuffer()`（异常 error）；③ `_evictStaleMonitoringTokens()`（异常 error）。
  8. `_intervals.marketRegime` 每 60s：`_captureMarketRegimeSnapshot().catch(error)`（§9.4）。
  9. 若 `_isLive`：`_intervals.liveSync` 每 `_liveHoldingsSyncMs`：`_syncHoldings().catch(error)`。
  10. `_intervals.manualTrade` 每 **2000ms**：`_consumeManualTrades().catch(error)`（双支持：virtual 也消费；§8.4）。
  11. 持仓兜底扫描：若 `(_stopLossEnabled && _stopLossScanMs != null) || _sellLegScanEnabled`：`_scanMs = _stopLossScanMs != null ? _stopLossScanMs : _holdingsScanMs`；挂 `_intervals.stopLossScan` 每 `_scanMs` → `_scanHoldingsStopLoss().catch(error)`。

---

## 3. 配置解析、策略包解析与 Gate 0 fail-fast

### 3.1 实验 config 多路径总表（M5 消费）

| 路径 | 读取点 | 语义/默认 | 失败方向 |
|---|---|---|---|
| `experiment.config.platform` | `_wsPlatforms()`→`resolvePlatforms` | `'both'→['fourmeme','flap']`、`'flap'→['flap']`、`'gang'→['gang']`、**其余/未知/缺省→`['fourmeme']`**（`both` 刻意不含 gang；**B11：未知平台按 JS parity 回落 fourmeme，不 fail-fast**；如要拒未知须显式 divergence 并同步 E1/M1/M2） | **仅 `'gang'`（含 `_wsPlatforms()` 含 gang 或装载 token meta `platform==='gang'`）→ Rust fail-fast（§3.6 E1）**；未知不拒 |
| `experiment.config[wsSection]` | `_mergedWsConfig`、`_createCollectors` 各平台段 | base 段浅合并实验段（`fourmemeWs` / `flapWs`） | 非法值服务构造 throw（§1.3/§3.3） |
| `experiment.config.strategyId` | `_resolveStrategyPack` | 顶层唯一策略来源；无且旧 `strategiesConfig.buyStrategies/sellStrategies` 数组 → throw；两者皆无 → `_buildStrategyConfig` throw「没有配置交易策略」 | fail-fast |
| `experiment.config.pointTypes` | `_resolveStrategyPack` | `={active?:Record<id,bool>, cardQuota?:Record<id,ratio>}`；包未启用 `modules.pointType` 但在场 → throw；脏覆盖 throw（resolvePointTypeOverride）；`cardQuota` 比例 (0,1] 校验在 M3 | fail-fast |
| `experiment.config.sellPointTypes` | `_resolveStrategyPack`（**在 strategyId 分支之前**） | `={active?, policy?}`；`resolveSellPointTypeOverride`/`resolveSellPointTypePolicyOverride` 脏覆盖 throw；无=注册表缺省 | fail-fast |
| `experiment.config.strategiesConfig.stats` | `_initializeStatsConfig` | `interval` 默认 1800000；`enabled !== false` | 无 |
| `experiment.config.strategiesConfig.eventRecording` | ⚠ Abstract 构造读 `this._config`（引擎入参，缺省无） | `{enabled!==false, buySignalIndices:'/'解析默认1/3, sellSignals:'none'|'all', onlyExecuted:===true}` | 无（quirk；Lead quirk parity 已闭合，默认复刻） |
| `experiment.config.strategiesConfig.permanentBlockCondition` | `_initializeDataSources` | legacy 永久阻断表达式（仅实验覆盖；base 无此键） | **[不迁] trim 非空 → fail-fast（§3.6 E6）** |
| `experiment.config.preBuyCheck` | JS legacy PreBuy 服务配置（**仅实验 config own key**；`config/default.json` 根级 `preBuyCheck` 恒在，**base 不触发**） | `{knownFactorShortCircuit?:...}` | **[不迁] 实验 own key 非 null 或 `preBuyCheck.knownFactorShortCircuit` 非 null → fail-fast（§3.6 E5）** |
| `experiment.config.onlineProfile` / 实验 ws 段服务覆盖（`gmgnPreBuy`/`gmgnWalletStats`/`accountHealthCheck`/`gmgnEntryCheck`/`onlineProfile`；**不含 `observationSignals`**） | Gate0 检测面（**读实验自有键，不读 `_mergedWsConfig()`**；§3.6 E7/E8） | 缺段/false=允许；显式 `enabled:true`=fail-fast。**`observationSignals` 例外（Lead B3）**：在范围内迁移、默认关、显式 `enabled:true` 不 fail-fast（构造/init 失败仅告警禁用交易继续；traders-live §4.10.6.1） | 见 §3.6 E7/E8；Observation 见 traders-live §4.10.6.1 |
| `experiment.config.fourmemeWs/flapWs.corpusEnrich` | base `enabled:true`（活跃语料补采；不迁） | **不触发 Gate0 fail-fast**（Lead B2）；差异见 DIV-M5-CORPUS §3.7（已由 Lead 登记 commit `0e15cda0`） | 无（不迁差异登记） |
| `experiment.config.positionManagement.perCardBNB` | `_initializeDataSources` | `Number()` finite && >0 → 卡牌机制启用；否则 null（卡牌字段全忽略） | 非法→关（不 throw） |
| `experiment.config.tradeAmount` | `_initializeDataSources` | `|| 0.1` | 无 |
| `experiment.config.stopLoss` | `_initializeDataSources` | `{timeStopMinutes, priceStopPercent, scanIntervalSec}` 语义见 §6.6；缺段=机制关 | 非正/非数=该臂关 |
| `experiment.config.sellScanIntervalSec` | `_initializeDataSources` | 兜底卖腿扫描周期（ms=×1000）；默认 30000 | 非正/非数→30000 |
| `experiment.config.tpaGate` | `_initializeDataSources` | 传给 `TpaGateService(config, {logger})`；缺省全默认 | 非法 lines 构造 throw（M3 TPA spec） |
| `experiment.config.wallet` | `_initializeLiveTrader` | `{executorId}| {address, privateKey}`（互斥；gang 第三形态 address-only 不迁） | 缺失/冲突/解密失败 throw |
| `experiment.config.virtual.initialBalance` | `main.js _createEngine` | main.js 传 `{tradingMode:'virtual', initialBalance}`；run-engine 不传 → 默认 100 | — |
| `experiment.initial_capital` | `_initializeComponents` | 兜底初始资金（`initialBalance || initial_capital || 10`） | — |
| `experiment.config.blockchain` / `experiment.blockchain` | `initialize` | 缺省 `'bsc'` | 非 BSC 配置在别处（M6/工厂）处理；M5 恒 bsc |
| `config/default.json` `senderResolve` | `_createCollectors`（**只读 baseConfig，不读实验覆盖**） | `enabled===true` 才构造 SenderResolver | 无 |
| `config/default.json` `telegram.liveAlerts` | `_initializeTelegramNotifier`（**只读 baseConfig**） | `enabled===true` 且 live 才构造 | 凭证缺失降级 warn |

### 3.2 `_resolveStrategyPack()`（Abstract L472-698）完整顺序与 fail-fast

入口归零：`_sellPointTypeActiveById=null`、`_sellPointTypePolicyById=null`、`_pointTypeActiveById=null`、`_pointTypeDisabledLegs=[]`、`_pointTypeCardQuota=null`、`_premiseEnabled=false`、`_premiseByType=null`、`_premiseEval=null`、`_premiseLegIds=new Set()`、`_premiseLegTypeByLegId=new Map()`、`_premiseConfirmLegIds=new Map()`、`_premiseFailExitActive=false`（L478-508）。

1. **sellPointTypes 覆盖解析（无条件，先于 strategyId 分支）**：
   - `sellPtOverride = resolveSellPointTypeOverride(cfg.sellPointTypes)`（脏覆盖 throw）；`_sellPointTypeActiveById = effectiveSellPointTypeActive(sellPtOverride)`；
   - `_sellPointTypePolicyById = resolveSellPointTypePolicyOverride(cfg.sellPointTypes && cfg.sellPointTypes.policy)`（脏覆盖 throw）；
   - `sellPtAudit = { version: SELL_POINT_TYPE_VERSION, source: sellPtOverride?'experiment':'registry', active:[...true ids], inactive:[...false ids], policyOverride: _sellPointTypePolicyById }`。
2. **旧内嵌腿检查 / 无 strategyId 早退**：`legacyLegs = cfg.strategiesConfig && (Array.isArray(buyStrategies)||Array.isArray(sellStrategies))`；若 `!cfg.strategyId`：`legacyLegs` → throw `[T202] 实验 … 携带旧内嵌策略腿（strategiesConfig.buy/sellStrategies）——已不前向兼容。请在策略库建/选交易策略包，并把实验 config 换为顶层 strategyId（克隆脚本 clone-experiment.cjs --pack <包名> 可转换；存量实验行不迁移不删除）`；否则 `return`（留给 `_buildStrategyConfig` 报无策略）。
3. **读策略库**：`dbManager.getClient().from('strategy_library').select('id, name, version, definition').eq('id', cfg.strategyId).single()`；error/无 → throw `[T202] 策略包解析失败（strategyId=…）: ${error?.message || '未找到'}`。
4. **definition 形状**：`!def || typeof!=='object' || !Array.isArray(def.buyLegs) || !def.buyLegs.length || !Array.isArray(def.sellLegs) || !def.sellLegs.length` → throw `[T202] 策略包 ${data.name} definition 非法（buyLegs/sellLegs 须为非空数组）`。
5. **modules 解析前 Gate 0 检查（B1/B3 Lead 裁定）**：
   - **先调用 M3 已落盘 helper**：`richer_strategy::strategy::gate0::assert_gate0_jev_modules_allowed(def.prop("modules"))`（或 `collect_gate0_jev_module_violations` + `gate0_jev_module_error_message`）；谓词=**在场且值 `!== "v2"`（严格字符串；含 `"v1"`/`"v3"`/`null`/`1`/数组/对象）**；错误码=`BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`，文案=唯一聚合模板 `[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：\n  - …`（**不新建第二套 code/helper/文案**；M3 `factor-checks.md` §5.3 权威，`rust/crates/richer-strategy/src/strategy/gate0.rs` 已落盘）。**必须在 `resolveModules`/纯 `resolve_strategy_pack` 之前**执行，不解析 Jev 版本常量、不实例化 v1 链。
   - **Rust 仅迁 unified v2 门层（Lead B1）**：在三模块非 v2 检查通过后、`resolveModules` 之前，再做 **unified-v2 完整性检查**（§3.6 B1 判定表）：若包「启用门」则要求 `cheatCheck`/`actFrontGate`/`buyPointCheck` 三键**全部在场且严格 `=== "v2"`**，且 `factorCheck` 键在场（`factorCheck` 值允许 `"v1"`——REGISTRY 唯一合法键，纯代码 FP；`pointType` 允许 `"v1"`）；任何缺席/不完整 → 显式 fail-fast（复用同一错误码常量与聚合模板，不静默走旧链/跳过）。
   - **允许**：三模块全 `"v2"` + `factorCheck:"v1"`（+ 可选 `pointType:"v1"`）；**无门模块、无 `factorCheck` 且无 signalGate 腿的纯 `condition` 包**（与 §3.6.2 U3 同文；`{factorCheck:"v1"}` 无三键无 signalGate 腿属 U2 fail-fast，不在允许列；§3.6 B1 表）。`resolveModules(def.modules)` 仍按 M1 module-registry 解析并保留 v1 键的解析/审计能力（纯解析层不改；`resolve_strategy_pack` 内部不调 gate——由本引擎启动入口先 gate）。
6. **pointType 启动防线**：若 `def.modules && def.modules.pointType`：`assertPointTypesValid(new FourMemeFactorAggregator({}).getFactorKeys())`（M3 逐位顺序/文案）；info `🧭 pointType 模块启用 | ${POINT_TYPE_VERSION}`。
7. **实验级 pointType 覆盖**：
   - `pointTypeModuleOn = !!(def.modules && def.modules.pointType)`；
   - 若 `cfg.pointTypes !== undefined && cfg.pointTypes !== null && !pointTypeModuleOn` → throw `[pointType] 实验 config.pointTypes 在场但策略包未启用 modules.pointType——点位类型激活覆盖无消费点，拒启（请换用启用 pointType 的策略包或删除该段）`；
   - `legBindings = assertLegPointTypeBindings(def.buyLegs, pointTypeModuleOn)`（M3 T2）；
   - 若 moduleOn：`override = resolvePointTypeOverride(cfg.pointTypes)`；`_pointTypeActiveById = effectivePointTypeActive(override)`；`_pointTypeCardQuota = resolvePointTypeCardQuota(cfg.pointTypes)`；`_pointTypeDisabledLegs = legBindings.filter(b => active[b.pointType]===false).map(b=>b.priority)`；
   - 若 `def.buyLegs.every(leg => leg.pointType && active[leg.pointType] === false)` → throw `[pointType] 实验 ${id} 的点位类型激活覆盖使买腿清空（专属腿 P${disabled.join('/P')} 全部停用）——永不触发，拒启`；
   - `pointTypeAudit = { source: override?'experiment':'registry', active:[...], inactive:[...], disabledLegs:[...], cardQuota }`；info `🧭 pointType 激活…`。
8. **前提确认初始化**（依赖 moduleOn + active + buyLegs）：
   - `_premiseFailExitActive = (def.sellLegs||[]).some(l => EP.isPremiseFailLeg(l))`（即使无 pointType 模块也计算）；
   - `_premiseByType = {}`；若 moduleOn：`premise = EP.resolveEnginePremise(POINT_TYPES, _pointTypeActiveById, def.buyLegs)`；`_premiseByType = premise.byType`；若 `premise.enabled`：`_premiseEval = EP.createPremiseEvaluator(POINT_TYPES)`；`legIds = EP.resolvePremiseLegIds(def.buyLegs, _pointTypeActiveById, premise.byType)`；存 `_premiseLegIds/_premiseLegTypeByLegId/_premiseConfirmLegIds`；`_premiseEnabled=true`；info `🧷 买入前提确认已启用 | <type> → <confirm> ≤<s>s…（premiseFailExit 提示）`。
9. **stallClose 段退役 fail-fast**：`if (def.stallClose)` → throw `[T233] 策略包 ${data.name} v${data.version} 携带已退役段 stallClose——断流卖出已腿化（stall 签名卖腿 condition 含 idleSecSinceLastSubstantialTick）。请将包升级为 stall 卖腿形态（deploy-trading-strategy.cjs 最新版产物）`。
10. **卖腿去抖启动防线（T263）**：遍历 `def.sellLegs`，`normalizeSellLegDebounce(leg||{})`；收集全部 bad（`卖腿[${i}]${leg.id?'(id)':''} ${r.error}`）；bad 非空 → throw `[T263] 策略包 ${name} v${ver} 有 ${bad.length}/${sellLegs.length} 条卖腿未按新口径配置去抖（…）——拒绝启动：\n  ${bad.join('\n  ')}\n（存量包可用 scripts/migrate-sell-debounce-legs.cjs 补齐，或在策略库页逐腿配置）`。**整包打齐**（loadStrategies 只报首条）。
11. **卖腿二分类启动防线（T29X）**：遍历 `def.sellLegs`，`normalizeSellKind(leg||{}, 'sell')`；bad 非空 → throw `[T29X] 策略包 ${name} v${ver} 有 ${bad.length} 条卖腿卖出信号二分类配置非法——拒绝启动：\n  ${bad.join('\n  ')}`（整包打齐）。
12. **写入定义与审计**：
    ```js
    _strategyDefinition = def;
    _strategyResolved = {
      id, name, version, resolvedAt: new Date().toISOString(),
      modules: modulesResolved,
      legs: { buyLegs: def.buyLegs, sellLegs: def.sellLegs }, // 启动时快照（腿原样）
      ...(pointTypeAudit ? { pointTypes: pointTypeAudit } : {}),
      sellPointTypes: sellPtAudit,
    };
    ```
    info `📦 策略包解析 | name vVer | 买${def.buyLegs.length - disabledLegs.length}/${def.sellLegs.length} 腿…burstCooldown=…modules=…卖出点位类型…`。
13. **审计写回 best-effort**：`merged = {...cfg, strategyResolved: _strategyResolved}`；`ExperimentFactory.getInstance().updateConfig(expId, merged)`；返回 `success===false` → warn「strategyResolved 审计写回失败（不影响启动）」；否则 `this._experiment.config = merged`；抛异常 catch warn「strategyResolved 审计写回异常（不影响启动）」。
- **M5 Gate 0 判定表（Lead 裁定已闭合，r3 权威）**：见 §3.6（E1–E11 + B1 unified-v2 判定表 + 错误文案 + 允许零调用矩阵）；Rust 启动在**任何 DB 写/门服务实例化/collector 启动之前**执行，失败 → 启动流程置 `experiments.status='failed'`（**启动失败路径**：main.js catch → `ExperimentFactory.updateStatus(id,'failed')` → payload `{status:'failed', stopped_at:Clock ISO}`（无 `updated_at`；两次 Date 取第二）；**仅回放内部 `_updateExperimentStatus('failed')` 不写 stopped_at**）并退出码 1（main.js/run-engine 既有传播）；不得构造 FA/门服务/StrategyEngine/PreBuy/Narrative/GMGN/OPB/语料服务。

### 3.3 服务配置解析（M5 构造）

- `factorSellFilter`：`_initFactorSellFilter(rawCfg)`（Abstract L2848-2889）：`_factorSellFilterCfg=null`；`rawCfg==null` → return（仅 null/undefined 早退；`{enabled:false}` 在 JS 归一为 `{normalized:null}` 后仍会执行 `assertSellPointTypesValid` 并在读取 `r.normalized.smartHold` 处 **TypeError**——JS quirk 已在 M3 spec §3.4.5 记录；Rust 逐位/或修正见 OQ-M3 已记）；`normalizeFactorSellFilterConfig(rawCfg)`（M3）；`r.error` → throw `factorSellFilter 配置非法：${r.error}，拒绝启动`；设 `_factorSellFilterCfg=r.normalized`；随后 `assertSellPointTypesValid(new FA({}).getFactorKeys())`（M3 校验顺序）；逐类型有效 policy 日志（`SELL_POINT_TYPES.map(...)` + 覆盖 + smart/recovery/famous 摘要 + `SELL_GATE_LAYER_VERSION`）。
- `cheatCheck`/`buyPointCheck`/`modules` 映射见 §2.3 step 7-8；`CheatCheckService` opts 中 `enabled` 由策略包 `modules.cheatCheck` 键在场决定（不再读 config.enabled——T202 起）；ops 旋钮（`gate.awaitMs`、`gate.alwaysRecheck`、`gate.activityExemptLevels`、`gate.actStageColdExempt`、`memSource`、`settleDelayMs`、`persist` 等）仍走 ws 段。`BuyPointCheckService` 的 `factorCheck.enabled` 由 `modules.factorCheck` 键决定；`buyPointCheck.enabled` 由 `modules.buyPointCheck` 键决定；`factorMode` 分别由对应 `modules.* === 'v2'`。
- `_gateLayerUnified` 条件见 §2.3 step 8。**Rust 仅迁统一 v2 门层（B1；r3 修 F2）**：**U1 合法包（含 `signalGate` 买腿 / 启用门模块的合法包）**恒满足「三模块严格 `"v2"` + 两服务 enabled + FP factorEnabled」→ 统一门层恒启用；**U3 无门纯 `condition` 包**（无三模块、无 `factorCheck`、无 `signalGate` 腿）合法但**不构造门服务、不调 `_gateLayerEvaluate`**（无旧挂点路径）。三模块缺/混代按 §3.6 E2/E2b fail-fast（U3 除外）。
- `tpaGate`：`new TpaGateService(experiment.config?.tpaGate || {}, {logger})`；M3 TPA spec §3.2/§3.7；`initWalletTicksBuffer/preloadRecentWalletTicks/prewarmTokenProfiles/ingestWalletTick/trimWalletTicksBuffer/evaluate/destroy` 接口见 M3。
- `factorParams`：FA 消费（`smartBotCategory` 等）；M5 只透传 `wsMerged` 给 FA。
- `externalMarket`：§6.9。
- `senderResolve`：`_createCollectors` 读 `baseConfig.senderResolve.enabled===true` 才 `new SenderResolver(senderCfg, logger)`（单实例传所有 collector；见 M4 spec）。
- `telegram`：§2.2 step 3。

### 3.4 `_buildStrategyConfig()`（Abstract L709-726）

- `_strategyDefinition` 存在：返回 `{ buyStrategies: activeById ? buyLegs.filter(leg => !(leg.pointType && activeById[leg.pointType]===false)) : buyLegs, sellStrategies: def.sellLegs }`（**引用原数组/原对象，仅买腿按停用类型过滤**；卖腿不过滤）。
- 否则 throw `实验 ${expId} 没有配置交易策略。请在实验配置中设置顶层 config.strategyId（策略库交易策略包）。`。

### 3.5 策略腿数组组装（FourMeme L856-955；两个引擎同模板，Backtest §2.2）

- `availableFactorIds = getAvailableFactorIds()`（FactorBuilder L865：硬编码基础因子集 ∪ `new FA({}).getFactorKeys()`）。
- 买腿（对 `strategiesConfig.buyStrategies.forEach((s, idx)`，`idx` = **过滤后数组**下标）：
  ```js
  {
    id: `buy_${idx}_${s.priority || 0}`,
    name: `买入策略 P${s.priority || 0}${s.buyPhase === 'first' ? '·首买' : s.buyPhase === 'repeat' ? '·再买' : ''}`,
    description: s.description || '',
    action: 'buy',
    condition: s.condition,
    priority: s.priority || 0,
    maxExecutions: s.maxExecutions || null,
    buyPhase: s.buyPhase || null,
    preBuyCheckCondition: s.preBuyCheckCondition || null,
    repeatBuyCheckCondition: s.repeatBuyCheckCondition || null,
    gmgnCheckCondition: s.gmgnCheckCondition || null,
    narrativeCallCondition: s.narrativeCallCondition || null,
    narrativePrefetchCondition: s.narrativePrefetchCondition || null,
    narrativeTriggerCondition: s.narrativeTriggerCondition || null,
    cheatCheckCondition: s.cheatCheckCondition || null,
    signalGate: s.signalGate || null,
    cards: s.cards, cooldownSec: s.cooldownSec,
    groups: s.groups, cycle: s.cycle,   // legacy 字段刻意透传 → loadStrategies fail-fast 靠它
    enabled: true,
  }
  ```
- 卖腿（`strategiesConfig.sellStrategies.forEach((s, idx)`，idx = 全卖腿下标）：
  ```js
  {
    id: `sell_${idx}_${s.priority || 0}`,
    name: `卖出策略 P${s.priority || 0}`,
    description: s.description || '',
    action: 'sell',
    condition: s.condition,
    priority: s.priority || 0,
    maxExecutions: s.maxExecutions || null,
    bypassDebounce: !!s.bypassDebounce,
    lockTokenAfterSell: !!s.lockTokenAfterSell,
    cumulativeLossLockPct: typeof s.cumulativeLossLockPct === 'number' ? s.cumulativeLossLockPct : null,
    sellDebounce: s.sellDebounce,
    sellPercentage: s.sellPercentage,   // 已退役：透传让 loadStrategies fail-fast
    cards: s.cards, cooldownSec: s.cooldownSec,
    sellKind: s.sellKind || null,
    passGate: s.passGate || null,
    groups: s.groups, cycle: s.cycle,
    enabled: true,
  }
  ```
- `loadStrategies(strategyArray, availableFactorIds, preBuyKeySet, gmgnKeySet)`（M1 spec；Rust Gate 0 下 legacy 字段 null、键集传空/FA 键集，见 §12）。
- `_cumLossLockPct = sellStrategies 中 cumulativeLossLockPct != null 的最大值；无 → null`（L971-974）。
- 位置 id 规则：`buy_<组装序号>_<priority|0>` / `sell_<组装序号>_<priority|0>`——**与 `entry-premise.resolvePremiseLegIds` 对锁**（Rust 必须使用同一过滤后序号）。
- `signalGate` 归一化（`normalizeSignalGate` 等）在 M1 strategy spec；默认 `{maxTriggers:1, cheatRecheck:false, recheckCondition:null, bpPassLevels:['good','neutral'], fpRetry:0, triggerCooldownSec?}`。

### 3.6 Gate 0 启动 fail-fast 判定表（r5 权威：Lead 裁定 + M3 `gate0.rs` 复用 + M5 仅 unified v2 门层；Observation 为例外）

> 时机与固定顺序（r3 唯一口径，§3.6.2 同文）：`initialize` 内按固定顺序执行——**① 实验 config 检查 E1/E5/E6/E7/E8（键序 E1→E5→E6→E7→E8）→ ② 读策略包（`_resolveStrategyPack`）→ ③ M3 `assert_gate0_jev_modules_allowed(def.modules)`（非 v2）→ ④ M5 unified-v2 完整性检查 E2b（U1/U2/U3）→ ⑤ `resolveModules`/`assertModuleKey` 纯解析 → ⑥ pointType/卖腿/腿绑定标准校验 → ⑦ E3/E4（buyLegs/sellLegs 逐腿）→ ⑧ 组装/加载策略**。以上全部**先于任何门服务实例化/FA 构造/DB 写/collector 启动**；E1 的 token meta 只读检查在 config 阶段完成（无写）。失败返回 `Err`/抛 `StrategyError`（`message` 含 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`），CLI 启动流程置 `experiments.status='failed'`（**启动失败路径**：`ExperimentFactory.updateStatus('failed')` → `{status:'failed', stopped_at}`，无 `updated_at`；两次 `ExperimentStatusStoppedAt` 取第二；与回放内部 `_updateExperimentStatus('failed')` 的 `{status, updated_at}` 无 stopped_at 区分）、释放锁、exit 1；不得构造 `PreBuyCheckService`/`GmgnRiskCheckService`/`NarrativeDirectCaller`/`SameNarrativeLeaderService`/`GmgnPreBuyService`/`AccountHealthMonitor`/`GmgnEntryCheckService`/`OnlineProfileBuilder`/`TokenCorpusEnricher`/`JevClient`、不得写 signals/trades/stats/portfolio_snapshots。**`ObservationSignalService` 例外（Lead B3）**：Gate 0 拒启路径不构造；Gate 0 通过后仅实验 `observationSignals.enabled===true` 才构造（构造/init 失败 catch→null+error 日志交易继续，不走 E8 fail-fast；traders-live §4.10.6.1）。

#### 3.6.1 M3 helper 单一复用（B3，禁止另写 helper / 错误码 / 文案）

- 唯一实现：`richer_strategy::strategy::gate0`（`rust/crates/richer-strategy/src/strategy/gate0.rs`，M3 `factor-checks.md` §5.3 已落盘并 re-export）：
  ```rust
  pub const BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY: &str = "BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY";
  pub const JEV_V1_MODULE_EXCLUDED_BY_GATE0: &str = "Jev v1 module excluded by Gate 0";
  pub const GATE0_JEV_MODULES: [&str; 3] = ["cheatCheck", "actFrontGate", "buyPointCheck"];
  pub struct Gate0JevModuleViolation { pub module: String, pub value: JsVal, pub key: Option<String>, pub message: String }
  pub fn collect_gate0_jev_module_violations(modules: &JsVal) -> Vec<Gate0JevModuleViolation>;
  pub fn has_gate0_jev_module_violation(modules: &JsVal) -> bool;
  pub fn gate0_jev_module_error_message(violations: &[Gate0JevModuleViolation]) -> String;
  pub fn assert_gate0_jev_modules_allowed(modules: &JsVal) -> Result<(), StrategyError>;
  ```
- **谓词（唯一口径）**：`modules` 自有键原序；`name ∈ GATE0_JEV_MODULES` 且值**不是严格字符串 `"v2"`** → 违规（`"v1"`/`"v3"`/`null`/`1`/`["v1"]`/对象全违规；`"v2"` 合法；三模块**缺席**按 helper 本身合法——但 M5 另由 §3.6.2 unified-v2 完整性检查处置）；`factorCheck:"v1"`/`pointType:"v1"` 合法；非对象/数组/nullish `modules` → helper 返回 `Ok(())`（形状错由 `resolve_modules`/`assert_module_key` 标准报错）。不短路，聚合全违规。
- **错误文案（helper 实际输出，逐字；占位符约定与 §3.6.3 / M2 §2.7 B 同文）**：`<JSON value>` := JS `value.js_json_stringify()`（`JSON.stringify` 语义；字符串带引号，如 `"v1"`；`null`/数字/布尔/数组/对象原样 JSON）。每条 `策略包 modules.<module>=<JSON value> 为 Jev 代（非因子代 "v2"）—— Jev v1 不迁移`（实文件以 `value.js_json_stringify()` 插入）；聚合头 `[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：\n  - ` + items.join(`"\n  - "`)。样例（M3 `point_type_routing_spec.rs` 逐字）：
  ```
  [T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：
    - 策略包 modules.buyPointCheck="v1" 为 Jev 代（非因子代 "v2"）—— Jev v1 不迁移
    - 策略包 modules.cheatCheck="v1" 为 Jev 代（非因子代 "v2"）—— Jev v1 不迁移
    - 策略包 modules.actFrontGate="v1" 为 Jev 代（非因子代 "v2"）—— Jev v1 不迁移
  ```
- **调用**：M5 启动在 `resolveModules`/纯 `resolve_strategy_pack` 之前调用 `assert_gate0_jev_modules_allowed(def.modules)`；可选走 M3 的 `resolve_strategy_pack_strict`（先 gate 后纯解析）。不解析 Jev 版本常量、不实例化 v1 链。`resolve_strategy_pack` 纯解析函数内部不调 gate、保留 v1 键解析/审计（M3 §5.3 A）。
- **M5 新增的 unified-v2 完整性检查**不是第二套 gate0 helper：它在 M3 helper 之后由 M5 启动校验执行（落 `richer-engine::abstract::gate_orchestrator::assert_unified_gate_modules` 或 `strategy_pack` 内联），**复用同一 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` 常量与同一聚合头格式**，仅追加「缺席/不完整」条目（§3.6.2）。

#### 3.6.2 B1 unified-v2 判定表（Rust 仅迁 unified v2 门层；不得静默走旧链/跳过）

判定输入：`M = def.modules`（可缺席）；`hasKey(k) = M 为对象且 own property`；`hasAnyGateKey = hasKey(cheatCheck)||hasKey(actFrontGate)||hasKey(buyPointCheck)`；`gateComplete = 三键均 own 且值严格字符串 "v2"`；`hasFactorCheck = hasKey(factorCheck)`（值 `"v1"` 合法；若为其它非法键由 module-registry 标准报错）；`hasSignalGateLeg = def.buyLegs.some(l => l && l.signalGate != null)`。

| 情形 | 判定结果 |
|---|---|
| **U1** `hasAnyGateKey === true` | 必须 `gateComplete && hasFactorCheck`；否则 fail-fast（E2b：缺失键逐项报，见 §3.6.3 文案）。通过 → 唯一合法路径 **unified v2 门层**（`_gateLayerUnified=true`）：所有 `signalGate` 买腿必须走 `_gateLayerEvaluate`（GL2）+ 五段/gateLayer 落痕；无旧四挂点、无「旧链回退」 |
| **U2** `!hasAnyGateKey && (hasFactorCheck || hasSignalGateLeg)` | fail-fast（E2b）：signalGate 腿 / 因子门启用但未启用 unified v2 门层；列缺失三键（按 `GATE0_JEV_MODULES` 序）+ `factorCheck`（若缺）+ signalGate 原因。**不得**把 signalGate 腿静默跳过/当无门纯买 |
| **U3** `!hasAnyGateKey && !hasFactorCheck && !hasSignalGateLeg` | 允许 **无门纯 `condition` 包路径**：不构造门服务、不调 `_gateLayerEvaluate`；买腿仍须满足 E3/E4（legacy 字段全空）与 E5/E6；执行= `StrategyEngine.evaluate` + T110 + `_evaluateBuyPath` 非门链段（纯默认投影；无叙事/preBuy/GMGN/cheat 旧门调用）。若任一买腿有 `signalGate` 则落入 U2，不在此行 |
| 任意情形下 `modules` 三键非 `"v2"`（如 `"v1"`/`"v3"`/null/非字符串） | 先由 M3 helper（§3.6.1）拒启；谓词是「非 v2」不是「v1」；`factorCheck:"v1"`、`pointType:"v1"` 始终合法 |

- **判定顺序（固定，r3 与 §3.6 顶部同文）**：① 实验 config 检查 **E1/E5/E6/E7/E8（键序 E1→E5→E6→E7→E8）** → ② 读策略包 → ③ M3 `assert_gate0_jev_modules_allowed(def.modules)`（非 v2，按 `Object.keys(modules)` 原序）→ ④ M5 unified-v2 完整性检查 E2b（U1/U2/U3：按 `GATE0_JEV_MODULES` 序报缺失键 + factorCheck + signalGate 原因；U3 允许）→ ⑤ `resolveModules`/`assertModuleKey` 纯解析（未知模块/版本键标准错）→ ⑥ pointType/卖腿/腿绑定等标准校验 → ⑦ E3/E4（buyLegs 逐腿、sellLegs 逐腿，字段固定序）→ ⑧ 组装/加载策略。全部违规聚合一次抛出（不短路），文案按同一聚合头 + `\n  - ` 连接。
- **旧链声明**：`_factorGateEvaluate`/`_actFrontGateEvaluate`/`_cheatGateEvaluateBinary`/`_bpGateEvaluate`/`_cheatGateEvaluate`（CD158）在 Rust **不实现**；Gate0 确保不可达。`_cheatGateFactorEvaluate`（v2 独立挂点）仅作为 JS 参考，Rust 不单独调用（统一门层调用 `CheatCheckService.gateBuyPoint` 于 `_gateLayerEvaluate`）。
- 说明：JS 现役 `_gateLayerUnified`（L501-506）在模块缺席/混代时为 false 走旧链；Rust 以 U1/U2 fail-fast 关闭该面（Lead B1）。**M2 §2.7 A#3/C 与 §6.2 已在 commit `0b039f8c` 同步为同款 U1/U2/U3（旧「模块缺席 disabled 矩阵」已删除），r4 复核闭合（§3.7 S1/S9/S12）。**

#### 3.6.3 Gate0 判定表 E1–E11（字段 / 配置路径 / base 区分 / 错误文案）

| # | 来源/判定键 | 路径与 base/override 区分 | 判定 | 错误条目文案（聚合头同上；占位符 `<JSON value>` := JS `value.js_json_stringify()` / `JSON.stringify` 语义，字符串带引号，如 `"v1"`；`null`/数字/布尔/数组/对象原样 JSON；不使用 `<JSON>`/`<JSON key>`） |
|---|---|---|---|---|
| **E1** | 平台 gang | `experiment.config.platform==='gang'`；或解析后 `_wsPlatforms()` 含 `'gang'`；或装载 token meta/source meta `platform==='gang'`（`experiment_tokens` 恢复/回放 meta） | 命中 → 拒启 | `平台 gang 不迁移（来源=<config.platform|resolved platforms|token meta>）`。**未知/缺省平台按 JS 回落 `['fourmeme']` 不拒（B11）** |
| **E2** | `def.modules` 三因子门非 v2 | 策略包 `definition.modules`（先于 `resolveModules`；不解析 Jev 版本常量） | 在场且值 `!== "v2"`（严格字符串）→ 拒启 | **M3 helper 逐字**：`策略包 modules.<module>=<JSON value> 为 Jev 代（非因子代 "v2"）—— Jev v1 不迁移`（聚合头见 §3.6.1） |
| **E2b** | unified-v2 完整性（B1） | 同上；M3 helper 通过后追加；判定见 §3.6.2 U1/U2 | 三键非全 `"v2"` / 缺 `factorCheck` / 有 `signalGate` 腿而无 unified 模块 → 拒启 | `策略包 modules.<module> 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 "v2"）`；`策略包 modules.factorCheck 缺席（unified v2 门层需 factorCheck 启用）`；`策略包含 signalGate 买腿但 modules 未启用 unified v2 门层（cheatCheck/actFrontGate/buyPointCheck 须全为 "v2" 且 factorCheck 在场）` |
| **E3** | legacy 条件字段（非叙事） | **`def.buyLegs` 与 `def.sellLegs` 均扫**；字段固定序：`preBuyCheckCondition`、`repeatBuyCheckCondition`、`gmgnCheckCondition`、`cheatCheckCondition` | 值非 `null/undefined` 且 `String(value).trim() !== ''` → 违规 | `策略腿字段 <field>（<buy|sell>[<idx>] id=<legId>）=<JSON value> —— legacy preBuy/GMGN 旧条件/cheat 旧条件不迁移` |
| **E4** | 叙事条件字段（Lead 裁定） | **`def.buyLegs` 与 `def.sellLegs` 均扫**；字段固定序：`narrativeCallCondition`、`narrativeTriggerCondition`、`narrativePrefetchCondition` | 非 `null/undefined` 且 `String(value).trim() !== ''` → 违规（**`narrativePrefetchCondition` 不再忽略**） | `策略腿字段 <field>（<buy|sell>[<idx>] id=<legId>）=<JSON value> —— legacy 叙事直调/触发/预触发不迁移` |
| **E5** | legacy preBuy 实验覆盖 | **仅 `experiment.config` own key**：`Object.prototype.hasOwnProperty.call(experiment.config,'preBuyCheck') && experiment.config.preBuyCheck != null`；或 `experiment.config.preBuyCheck?.knownFactorShortCircuit != null`。**`config/default.json` 根级 `preBuyCheck` 对象恒在，base 不触发（B2）** | 命中 → 拒启 | `实验配置 config.preBuyCheck 在场（=<JSON value>）—— legacy preBuy 链不迁移`（或 `config.preBuyCheck.knownFactorShortCircuit`） |
| **E6** | 永久阻断 | `experiment.config.strategiesConfig?.permanentBlockCondition`（仅实验覆盖；base 无）非空 trim | 命中 → 拒启 | `实验配置 config.strategiesConfig.permanentBlockCondition 在场（=<JSON value>）—— legacy 永久阻断链不迁移` |
| **E7** | OPB（onlineProfile）默认关服务 | **读实验自有键（不读 `_mergedWsConfig()` 的 base 合并）**：`experiment.config.onlineProfile?.enabled === true`（Lead 指定路径）；并查实验 ws 段覆盖 `experiment.config.fourmemeWs?.onlineProfile?.enabled === true` / `experiment.config.flapWs?.onlineProfile?.enabled === true`（JS 运行时读 `_mergedWsConfig().onlineProfile`；base 默认 `false` 或缺段=关，不触发） | 命中 → 拒启 | `实验配置 <path>.enabled=true（onlineProfile 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移` |
| **E8** | 默认关服务显式启用 | **读实验自有键（不读 `_mergedWsConfig()` base 合并）**：服务集 `S = {gmgnPreBuy, gmgnWalletStats, accountHealthCheck, gmgnEntryCheck}`（**`observationSignals` 已按 Lead B3 剔除，不属 E8**）；对 `section ∈ {'fourmemeWs','flapWs'}`（`both` 两段都查；单平台查对应段）检查 `experiment.config[section]?.[svc]?.enabled === true`；并检查根级实验 own key `experiment.config[svc]?.enabled === true`（若实验如此写）。**base 默认 `false` 或缺段=关，不触发**（`onlineProfile` fourmemeWs `{enabled:false}`、flapWs 缺段；`externalMarket` 不属 E8；`observationSignals` 缺段=关但在范围内迁移） | 命中 → 拒启（**`gmgnWalletStats` 已补入**；JS 无引擎接线，但按 Lead 裁定统一 fail-fast）。**Observation 例外**：`observationSignals.enabled===true` **不拒启**（默认关、在范围内迁移、构造/init 失败 catch→null+error 日志交易继续；traders-live §4.10.6.1） | `实验配置 <path>.enabled=true（<svc> 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移`；Observation 无拒启条目 |
| **E9** | 策略包/腿常规 fail-fast | 策略包 definition 非法 / 内嵌旧腿 / `stallClose` / 卖腿去抖 / 卖腿 `sellKind` / `pointType` 覆盖与绑定 / 未知因子 / module-registry 未知模块或版本键 / `groups`/`cycle`/`sellPercentage` 等 | 按 §3.2 / M1 spec 精确 throw（非 Gate0 码） | 见 §3.2 各精确文案 |
| **E10** | `corpusEnrich`（非 fail-fast） | `experiment.config.fourmemeWs/flapWs.corpusEnrich`；**base 默认 `enabled:true` 属活跃语料补采** | **不触发 Gate0 拒启**（不得按「显式 enabled:true」字面误拦）；`TokenCorpusEnricher` 不迁 → 登记差异 **DIV-M5-CORPUS**（§3.7）：`_handleNewToken` 不补采语料/不调 `updateTokenCorpus`；`narrative_material_id` 仍轻量提取（§8.5） | 无拒启；fixture 验证「base corpusEnrich true 不误拒」 |
| **E11** | `backtest.knownFactorShortCircuit` | 仅 Backtest 路径（M2 §2.7 A#2） | M5 实时/虚拟不读 `experiment.config.backtest.*`、不拒启（该键只对回测拒启）；若 M5 实验携带则忽略（非行为性） | 无 |

- **允许的零调用矩阵（Rust）**：无 `PreBuyCheckService`、`EarlyParticipantCheckService`、`SameNameTokenService`、`StrongTraderPositionService`、`WalletClusterService`、`WalletLabelService`、`sniper-detector`、`GmgnRiskCheckService`、`GmgnWalletStatsService`、`NarrativeDirectCaller`、`SameNarrativeLeaderService`、`GmgnPreBuyService`、`AccountHealthMonitor`、`GmgnEntryCheckService`、`OnlineProfileBuilder`、`TokenCorpusEnricher`、`IpfsCacheWriter`、`_evaluatePermanentBlock`、JevClient/LLM 常量；`_prebuyCheckService`/`_gmgnRiskCheckService`/`_narrativeCaller`/`_onlineProfileBuilder`/`_gmgnPreBuyService`/`_accountHealthMonitor`/`_gmgnEntryService` 不构造；不写 `token_profiles`（OPB）、不写 `narrative_analysis_rounds`、不写 `story` 语料；允许 `token_profiles` 读取（TPA/M6）。**`ObservationSignalService` 例外（Lead B3）**：缺段/`enabled!==true` 时不构造 `_observationService`/零调用；仅实验显式 `enabled:true` 构造并 `init()`，失败 catch→`_observationService=null`+error 日志、交易继续，不得因 Observation 走 Gate0 fail-fast（traders-live §4.10.6.1）。

#### 3.6.4 Gate0 错误传播与退出

- 错误类型：`StrategyError`/`EngineError`，`code='BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY'`（**复用 M3 常量**），`violations` 结构化 `{kind:'jev_module'|'unified_module'|'leg_field'|'config'|'service_enabled'|'gang', module?, key?, value, field?, path?, legKind?, legIndex?, legId?, message}`；扫描顺序固定（r3）：config（**E1→E5→E6→E7→E8**）→ modules（M3 helper 原序→E2b 缺失项）→ buyLegs（E3→E4 字段序）→ sellLegs（E3→E4 字段序）。多条以 `\n  - ` 连接；聚合头唯一 `[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：`。
- 传播：`main.js start-experiment` catch → release lock → `updateStatus(id,'failed')` → **exit 1**；`run-engine.js` catch → exit 1；库调用返回 `Err` 零部分副作用；不打印运行中、不写 `收益统计已写入`。
- 与 M2 §2.7/§6.2 的差异与同步：见 §3.7。**状态（r4）：M2 已于 commit `0b039f8c` 完成 S1–S12 同步（M2 当前文本见 §3.7 表）；r4 按 QA `docs/rust-migration/gates/qa-m2-m5-spec-reverify.md` 闭合 B1（M2 §2.7 B 错误文案模板逐字对齐 M3 `gate0.rs` + 本文件 §3.6.1/§3.6.3/§3.6.4；占位符统一 `<JSON value>`）、B3（共享 `strategy_pack` Gate0 fixture 统一 `eng-gate0-*`；M2-only 扩展 `bt-t1-gate0-*` 映射明示；删除孤立 `bt-t5-failfast-*`）、B4（M2 §7.3 增补 startup fail-fast expect 形状 `exit`/`error_code`/`error_contains`/`calls`/`call_counts` 与 `eng-gate0-*`/`bt-t1-gate0-*` 骨架；§11.4 修正 Gate0 拒启类为 Rust-spec fixture、不录制 JS `startup_fail_fast`）；S1–S12 全部闭合。`DIV-M5-CORPUS` 已由 Lead 登记 commit `0e15cda0`（`divergence.json`）。**

### 3.7 M2 同步项与差异登记（Lead 裁定 vs Backtest spec 现状）

> **状态（r4）**：**M2 已于 commit `0b039f8c` 完成 S1–S12 同步**（`docs/rust-migration/specs/richer-backtest/backtest-engine.md`，0b039f8c 快照 sha256 `fda2bd294f0e98c23859c5f34bd867a1f0ba05e68a6e5264d0ed7525b16cdc8c`；r4 叠加 B1/B3/B4 修订后以工作树 sha 为准）；**S1–S12 已同步并在 r4 闭合 B1/B3/B4 后全部闭合（逐行状态见下表）**。M5 条款按 Lead B1/B2/B3/B9 裁定冻结。**`DIV-M5-CORPUS` 已由 Lead 登记 commit `0e15cda0`（`divergence.json`）**。M5 r4 同步更新本表「M2 当前文本」列与闭合状态。

| # | 事项 | M2 当前文本（已同步于 `0b039f8c`；r4 修订见备注） | M5 / Lead 裁定（本文落地） | 同步/闭合状态 |
|---|---|---|---|---|
| S1 | 模块缺席/混代矩阵（B1） | **已同步**：M2 §2.7 A#3/C、§6.2 改为 U1/U2/U3（三模块严格 `"v2"`+`factorCheck` 走统一门层；U2 缺门但有 signalGate 腿/factorCheck → fail-fast；U3 无门/factorCheck/signalGate 纯 `condition` 允许；旧四挂点/旧链不实现、旧「模块缺席 disabled 矩阵」已删） | **M5 仅 unified v2**：U1 三键严格 `"v2"` + `factorCheck` 在场；U2 缺门但有 signalGate 腿/factorCheck → fail-fast；U3 无门无 signalGate 纯 condition 允许；旧四挂点不实现 | **已同步闭合**（`0b039f8c`；r4 复核 §3.6.2 说明） |
| S2 | `narrativePrefetchCondition`（B2） | **已同步**：M2 §2.7 A#1 七字段（buy+sell 腿含 `narrativePrefetchCondition` 第 7 字段，非空即 fail-fast）；§12.1 C20；§12.2 #1 已闭合 | **M5 E4：buy+sell 腿 `narrativePrefetchCondition` 非空 fail-fast**（连同 Call/Trigger） | **已同步闭合**（`0b039f8c`） |
| S3 | 默认关服务显式启用（B2） | **已同步**：M2 §2.7 A#5 E7/E8（实验自有键显式 `enabled:true` → fail-fast；含 `gmgnWalletStats`；读实验自有键不读 base 合并；OPB 根键+实验 ws 段）、§6.2、§12.1 C21、§12.2 #8 已闭合；`corpusEnrich` base true 不拦（E10） | **M5 E7/E8：实验自有键显式 `enabled:true` → fail-fast**（含 `gmgnWalletStats`；`onlineProfile` 按 `experiment.config.onlineProfile` + 实验 ws 段覆盖；不读 base 合并）；`corpusEnrich` base true 不拦（DIV-M5-CORPUS） | **已同步闭合**（`0b039f8c`） |
| S4 | `preBuyCheckResult.reason`（B9） | **已同步**：M2 §2.7 C2/§4.2.2 step 16/§5.2.1/§3.8 Q-LEGACY-META 为 `reason = preBuyCheckResult.checkReason \|\| 'passed'`，纯跳过 = `'跳过购买前检查'`；§12.1 C22；fixtures 影响已列 | **JS/M5 为 `preBuyCheckResult.checkReason || 'passed'`；纯跳过路径 = `'跳过购买前检查'`**（`preBuyCheckResult:{canBuy:true,checkReason:'跳过购买前检查'}` → 写 `reason:'跳过购买前检查'`） | **已同步闭合**（`0b039f8c`） |
| S5 | `normal` 丢弃落行（B2） | **已同步**：M2 §2.3/§4.2.2/§5.2.1/§6.2 保留 M2 专属 `backtest.writeNormalSignals=false` 缺省不写 normal 行（`_skipNormalSignalWrite`）；差异 **spec 内登记**（M2 §6.2/§12.1 C23 + M5 §3.7 本行），**非 `divergence.json` 条目**（r4 N7 注明） | **M5 live/virtual 照 JS：落 signal 行（`execution_status:'blocked'`、`execution_reason:'未归入任何点位类型（丢弃不交易）'`、消耗触发），不调 `_updateSignalStatus`**；Backtest 保持缺省不写行 | **已同步闭合**（`0b039f8c` + r4 N7 注明） |
| S6 | `entry-premise` owner | **已同步**：M2 §1.2/§9.1/§9.2 owner=`richer-strategy`（不归 `richer-analysis`/M3） | **M1 core Q2 / M3 / M5 均为 `richer-strategy`**（`richer-engine` 调用） | **已同步闭合**（`0b039f8c`） |
| S7 | `factor_adapter` 归属 | **已同步**：M2 §1.2/§2.2 step 5/§2.4/§9.1/§9.2 唯一实现 `richer-engine::factor_adapter`（`EvalFrame::from_fa_fire_map`/`ConversionCounter`，fixture `fa_factor_adapter.json`）；禁止自建 | **`richer-engine::factor_adapter` 唯一实现**（M3 `point-type-routing.md` §7.4 / Lead Q2），M2 复用 | **已同步闭合**（`0b039f8c`） |
| S8 | 共享模块路径/ownership/切片 | **已同步**：M2 §1.2/§9.2/§10 单一实现 `richer-engine`、`richer-backtest → richer-engine` 单向、接口冻结表 §9.2 对齐 M5 §15.2；共享模块先行切片统一 **T3/T5/T6/T7**（r4 N6 同步） | M5 §15 完全对齐：单一实现归 `richer-engine`；`richer-backtest → richer-engine` 单向；M5-T1 只填未覆盖缺口 | **已同步闭合**（`0b039f8c` + r4 N6） |
| S9 | E3/E4 监测范围与文案 | **已同步**：M2 §2.7 A#1 buy+sell 腿七字段、扫描序 buyLegs→sellLegs、腿内固定序（E3 四→E4 三）；§2.7 B 错误条目/聚合头/占位符逐字对齐 M3 `gate0.rs` + M5 §3.6.1/§3.6.3/§3.6.4（E3/E4 分条、E5/E6 分条、E1 来源枚举、E2b `M5 仅迁…`、`<JSON value>`=js_json_stringify 带引号；r4 B1） | M5 同扫 buy+sell 腿，7 字段（加 `narrativePrefetchCondition`） | **已同步闭合**（`0b039f8c` + r4 B1） |
| S10 | `knownFactorShortCircuit` | **已同步**：M2 §2.3/§2.7 A#2/§6.2 M2 保留 `backtest.knownFactorShortCircuit` 检查（E5 回测路径）；M5 E11 不读 `backtest.*` | M5 实时/虚拟不查 `backtest.*`（仅 E5 查实验 `preBuyCheck.knownFactorShortCircuit`）；M2 保留回测路径检查 | **已同步闭合**（`0b039f8c`） |
| S11 | `corpusEnrich`（M5 专属差异） | **已同步**：M2 §2.3/§2.7 A#5③/§5.2.3/§6.2/§12.1 C23 M2 无语料补采、保留 `narrative_material_id` 提取；DIV-M5-CORPUS 已登记 | M5 JS 默认 `corpusEnrich.enabled:true` 活跃（新建 token 异步补采语料+提取 material id）；Rust 不迁 `TokenCorpusEnricher` → 不补采/不写 `updateTokenCorpus`，但保留 `saveToken` 的 `narrative_material_id` 提取/落列（B7 选 (a)） | **已同步闭合**（`0b039f8c`；`DIV-M5-CORPUS` commit `0e15cda0`） |
| S12 | `gmgnWalletStats`（B2） | **已同步**：M2 §2.3/§2.7 A#5②/§6.2 `gmgnWalletStats` 入服务集 S，实验显式 `enabled:true` → fail-fast（含 `both` 两段/根级） | M5 E8：实验显式 `enabled:true` fail-fast（JS 引擎无 wiring，仍按 Lead 策略统一拒） | **已同步闭合**（`0b039f8c`） |

> 同步状态（r4 单列）：**S1–S12 已于 `0b039f8c` 同步，并在 r4 闭合 B1/B3/B4 后全部闭合**；`DIV-M5-CORPUS` 已由 Lead 登记 commit `0e15cda0`。

---

## 4. 信号节流、配额、FP Retry 与前提状态机

### 4.1 T110 买信号发射节流（`BuySignalThrottle`，M1 spec §9；引擎接线）

- 构造：`new BuySignalThrottle(wsMerged.buySignalCooldownMs, wsMerged.buySignalMaxPerToken, wsMerged.buySignalCooldownTicks)`；base 值 3000 / 5 / 0；字段 `_cooldownMs = finite ? max(0,floor) : 3000`、`_maxPerToken = finite ? max(0,floor) : 5`、`_cooldownTicks = finite ? max(0,floor) : 0`；`_states = Map<token, {lastFireAt,lastFireTicks,fireCount,prevFireAt?,prevFireTicks?}>`；计数器 `cooldownDropped/tickDropped/capDropped`。
- `admit(token, now, tickCount)`：**单 token 跨腿共享**；检查顺序 1) cap：`_maxPerToken>0 && fireCount >= max` → `{ok:false, reason:'买信号次数上限（已发 ${fireCount}/${max}）'}`；2) 时间门：`_cooldownMs>0 && now - lastFireAt < cooldownMs` → `{ok:false, reason:'买信号冷却中（距上次发射 ${Math.max(0, Math.round(now-lastFireAt))}ms < ${cooldownMs}ms）'}`；3) tick 门：`_cooldownTicks>0 && finite(tickCount) && tickCount - lastFireTicks < cooldownTicks` → `{ok:false, reason:'买信号冷却中（距上次发射仅 …ms < …）'}`；通过：`prevFireAt=lastFireAt; prevFireTicks=lastFireTicks; lastFireAt=now; if finite(tickCount) lastFireTicks=tickCount; fireCount++; set; return {ok:true, fireCount}`。**边界：恰等于 cooldownMs / tick 增量恰等于 cooldownTicks → 放行（半开窗）；`tickCount` 非有限 → 跳过 tick 门只看时间门；被拒不记账（不刷新锚/不增计数）**。Node 探针实测：`admit(t,1000)` ok; `admit(t,3999)` 拒「…2999ms < 3000ms」；`admit(t,4000)` ok; 帽 2/2 后拒。
- `unanchor(token, emissionMs)`（T319 续二）：无 state / `fireCount<=0` / `prevFireAt===undefined` → false；`emissionMs` 非有限或 `lastFireAt > emissionMs` 或 `emissionMs - lastFireAt > 2000` → false；否则 `lastFireAt=prevFireAt; lastFireTicks=prevFireTicks; delete prev*; return true`（**fireCount 不回退**；只认最近一次发射，即时窗 2000ms；**N7 精确**：**不重新 admit** 时第二次调用因 `prevFireAt` 已删返回 false；但**重新 admit 后** `prevFireAt = lastFireAt`（首次 admit 时 lastFireAt=-Infinity → 重新 admit 后 prevFireAt=-Infinity 仍为合法值非 undefined），再次 unanchor 可返回 true 并把 lastFireAt 恢复为 -Infinity；fixture 需用 `$jsNumber`/特殊值编码 -Infinity；探针实测：unanchor 立即 true→再次 false；re-admit 后 unanchor true）。
- `clear()`：stop 时清空（同进程接续实验不继承计数）。
- **引擎消费点**：仅在 `_evaluateBuyPath` 中 `if (!opts.resume)`（L2676-2687）：`admit(tokenAddress, Date.now(), factorResults.tradeCount)` → `!ok`：`metrics.buySignalThrottled++`、debug 日志「买信号未发射（节流）」、返回 `{success:false, reason:'买信号节流拦截: '+reason}`（**不落 signal、不烧门链/配额、不触发 premise 让位逻辑**）；ok 后若 `_premiseEnabled` → `_premiseThrottleUnanchor(strategy, tokenAddress, Date.now())`（仅前提腿 `_premiseLegIds.has(strategy.id)` → `_buySignalThrottle.unanchor(token, nowMs)===true`，撤回本次冷却锚；次数帽不回退）。
- **不走 T110 的路径**：`opts.resume`（FP retry 续跑）、OBSERVE 观察信号（不迁）、手工买/卖（`_executeManualBuy` 不调 `_evaluateBuyPath`）、`_executeBuy` 直接调用者。
- **T110 语义边界**：「无论后续门拒/执行失败/信号保存失败」——`admit` 检查点即记账；但 JS 中 `admit` 发生在 `latestPrice>0` 与 `markBuyFire`/信号构造/落库**之前**，故后续信号保存失败也不退还（`save` 失败发生在 admit 之后）；唯一不消耗的是 `admit` 之前早退（无触发策略/前提让位/叙事否决/熔断/拉黑短路/节流拒）。
- **上游早退先于 T110**（买路径顺序）：无触发策略 → premise 让位 → 叙事否决(不迁) → 买入熔断 `_buyBlockedTokens` → 作弊拉黑短路（legacy 不迁；v2 factor 无拉黑态）→ T110 admit → `latestPrice>0`。

### 4.2 signalGate 触发即消耗与触发冷却（T117/T265/T370；Abstract L1772-1793, 1979-1994）

- `_signalSourceTriggerCounts: Map<token, Map<legId, number>>`；`_signalSourceLastTriggerAt: Map<token, Map<legId, nowMs>>`（进程态，重启归零）。
- `_sgTriggerCount(token, legId)` → `count ?? 0`。
- `_sgRecordTrigger(token, legId, nowMs)`：计数 +1；若 `Number.isFinite(nowMs)` 写 `lastTriggerAt[legId]=nowMs`。
- **记账点（触发即消耗，门拒/超时不返还；signal 落库成功后调）**：
  - 统一门层包（`_gateLayerUnified===true`）：进入 `_evaluateBuyPath` 门链段且 `strategy.signalGate`：`if (!opts.resume) _sgRecordTrigger(...)`（在 pointType 分类与 `normal` 丢弃判定**之后**；`normal` 丢弃分支自己调 `if (!opts.resume) _sgRecordTrigger(...)`；**因此 normal 丢弃也消耗触发**）L2837-2838、L2863。
  - 旧链（不迁）：`!opts.resume` 进 `strategy.signalGate` 分支开首即 `_sgRecordTrigger`（在 FP 门之前）L2886-2887。
  - **信号落库失败（save catch）在触发记账之前返回** → 不消耗触发。
  - `opts.resume`（FP retry 续跑）不记账、不耗触发。
- `_signalGateExcludedIds(tokenAddress, nowMs)`（排除集，供 `StrategyEngine.evaluate` 的 `excludeStrategyIds`）：
  - `counts = _signalSourceTriggerCounts.get(token)`；无/空 → null；`lastAtMap = _signalSourceLastTriggerAt.get(token)`；
  - 遍历 `getAllStrategies()`：跳过 `!s.signalGate`（**不按 action 过滤**——卖腿无 signalGate 恒跳）；若 `(counts.get(s.id) ?? 0) >= (s.signalGate.maxTriggers ?? 1)` → excluded；否则 `cdSec = Number(s.signalGate.triggerCooldownSec)`；若 `finite(cdSec) && cdSec>0 && lastAtMap && finite(nowMs)` 且 `last != null && nowMs - last < cdSec*1000` → excluded；
  - 返回 `excluded.size>0 ? excluded : null`（返回 **Set**；回归坑：曾返回数组致 `.has` TypeError，T132b）。
  - 语义：耗尽腿从评估集剔除=次腿顶上；`triggerCooldownSec` 为该腿上次发射后冷却（未耗尽前也静默；与 T110 token 级冷却独立）。
- `_signalGatePerTickExcludedIds()`（T132）：缓存 `_sgPerTickExcludedIds`；遍历 `getAllStrategies()`：非 buy 跳过；`has` 若任一 buy 带 signalGate；否则 push s.id；返回 `has ? new Set(ids) : null`（**缓存后策略集变化不重算**——重启才换策略）。
- **per-tick 评估缺省关**：`_signalGatePerTickEval = wsMerged.signalGatePerTickEval === true`（缺省 false，T308/2026-12-06 用户裁定对齐回测统一 debounce）；仅显式 true 时 `_onFactorsUpdated` 走 per-tick（§5.1）。

### 4.3 FP 拒后门内重试（`FpRetryTracker` M1 spec §10 + Abstract L1795-1972 编排）

- 构造：`_fpRetryEnsure()` 懒建 `new FpRetryTracker()`（缺省 `spacingMs=200`, `horizonMs=30000`）；状态 `Map<token, {legId, signalId, budget, remaining, attempts: [], registeredAt, lastEvalAt, strategyName, skips}>`；`_pendings` 每 token 至多一个（新登记覆盖旧=最新信号接管；单仓语义）。
- **登记** `_fpRetryOnReject(tokenAddress, strategy, signalId, {nowMs, strategyName, firePriceBnb, signalCreatedAt})`（L1820-1836）：
  - `budget = strategy?.signalGate ? Number(strategy.signalGate.fpRetry) : 0`；`!(budget>0) || signalId==null` → return（fpRetry=0 无行为）；
  - `p = tracker.register(token, {legId: strategy.id, signalId, budget: Number(fpRetry), nowMs, strategyName})`；`!p` return（register 要求 budget 正整数且 signalId != null）；
  - info 日志 `FpRetry`；`await _updateSignalMetadata(signalId, {fpRetry: {budget, firePriceBnb: firePriceBnb ?? null, signalCreatedAt: signalCreatedAt ?? null, attempts: []}})`；异常 warn「重试登记留痕失败（已吞）」。
  - 调用点：统一门层分支 `!gl.pass && gl.primary?.gate==='fp'`；旧链 FP 门拒（不迁）。`opts.resume` 不重复登记。
- **tick 接管（挂点）**：`_onFactorsUpdated` 买腿分支（未持仓、非 buying）：
  ```js
  if (this._fpRetryEnsure().pendingOf(tokenAddress)
      && this._fpRetryEnsure().tickCheck(tokenAddress, Date.now())) {
    this._fpRetryTick(tokenAddress, token, factors, Date.now(), (resume) => {
      this._evaluateBuyPath(token, factors, tick, { resume }).catch(error);
    }).catch(error);
    return; // 本 tick 由重试路径接管，不走后续 debounce/per-tick
  }
  ```
  （L2190-2201）——`tickCheck` 返回 `{kind:'expired'}` 也走 `_fpRetryTick` 处理过期留痕并返回 false，**仍吞掉本 tick**（不落到常规 debounce）；`tickCheck` 返回 null（无 pending 或 spacing 未到）才继续常规流程。回测 `_fpRetryTickBacktest` 见 M2 spec。
- `_fpRetryTick`（L1844-1860）：`st=tr.tickCheck(token, nowMs)`；`!st` → false；`p=tr.pendingOf(token)`；`!p` → false；`tr` inflight 防重入：`__fpRetryInflight` Set（若已有 token → return false；finally delete）；调 `__fpRetryTickInner`。
- `__fpRetryTickInner`（L1885-1972）：
  1. `st.kind === 'expired'` → `tr.clear(token)`；`_updateSignalMetadata(p.signalId, {fpRetry: {budget: st.budget, attempts: st.attempts, ...(p.skips>0?{skipped:p.skips}:{}), expired:true}})`（异常吞）；return false。
  2. 查策略：`(strategyEngine.getAllStrategies()||[]).find(s => s.action==='buy' && s.signalGate && s.id === p.legId)`；无 → `tr.clear(token)` return false（重启换策略旧 pending 丢弃）。
  3. **T203d 重评资格门控**：`_fpRetryLegConditionPasses(strategy, factors, token)`（L1870-1883）：`!strategy.condition` → true；`ConditionEvaluator.evaluate(strategy.condition, factors) === true`（AST 直传；**异常 catch warn → false**）。若 false → `tr.noteSkip(token)`（skips++，不动 lastEvalAt/remaining）、debug 日志、return false（不烧预算、pending 保留）。
  4. 重评：
     - `_gateLayerUnified===true`：`_ptInfo = _classifyPointType(factors)`（以重评 tick 因子重分类）；`gateLayerEval = await _gateLayerEvaluate(tokenAddress, token, faState, p.signalId, strategy, factors, { firePriceBnb: factors.currentPriceBnb || 0, strategyName: p.strategyName, signalCreatedAt: nowMs, pointTypePolicy: _ptInfo ? _ptInfo.policy : null, fireFactors: factors, pointTypeInfo: _ptInfo, ...fpCtx })`；`fpPass = !(gateLayerEval.primary && gateLayerEval.primary.gate === 'fp')`；`fpReason = fpPass ? null : '因子门拒买（' + gateLayerEval.sections.factorCheck.reason + '）'`。
       - **刻意不覆写 `metadata.pointType`**（重评仍拒=终态保持触发时刻分类；本次重评所用类型记入 `gateLayer.pointType`）。重评通过续跑路径再分类并覆写。
     - 旧链（不迁）：`_factorGateEvaluate(...)`。
  5. `rec = tr.recordResult(token, fpPass, fpReason, nowMs)`；`!rec` → false；`_updateSignalMetadata(p.signalId, {fpRetry: {budget: p.budget, attempts: rec.attempts, ...(p.skips>0?{skipped:p.skips}:{}), ...(rec.exhausted?{exhausted:true}:{})}})`（异常吞）。
  6. `rec.pass`：info 日志；`dispatchResume({strategy, signalId: p.signalId, ...(gateLayerEval ? {gateLayer: gateLayerEval} : {}), signalRegisteredAt: p.registeredAt})`；return true。
  7. 仍拒：info 日志（剩 N 次 / 耗尽终态）；return false。
- 纯状态机细节（M1 spec §10）：`register` 要求 `Number.isInteger(Number(budget)) && >0 && signalId != null`；`tickCheck` 先判过期 `nowMs - registeredAt > horizonMs`（**严格大于**）→ `{kind:'expired', budget, attempts: [...}`；再 `nowMs - lastEvalAt >= spacingMs` → `{kind:'eval'}`；否则 null；`recordResult` push `{n: attempts.length+1, verdict:'pass'|'reject', reason||null, at:nowMs}`，更新 lastEvalAt；pass → delete pending + `{pass:true, exhausted:false, remaining:0, attempts}`；reject → remaining--；<=0 → delete + `{pass:false, exhausted:true, remaining:0, attempts}`；否则 `{pass:false, exhausted:false, remaining, attempts}`。

### 4.4 买入前提确认（`entry-premise.js` M3 spec §2.9 + Abstract L3070-3286 编排）

`_resolveStrategyPack` 解析见 §3.2 step 8；`_premiseEnabled=false` 时全部方法零行为。

| 方法 | 行为（精确） |
|---|---|
| `_premiseArmAtFill(tokenAddress, pointTypeId, fillMs)`（L3079-3094） | `!_premiseEnabled` → false；`p = pointTypeId ? _premiseByType[pointTypeId] : null`；`!p` → `FA.setEntryPremise(addr, null)`（覆盖写清）return false；否则 `ok = FA.setEntryPremise(addr, {confirmTypeId:p.confirmTypeId, sinceMs:fillMs, timeoutMs:p.timeoutMs, confirmGate:p.confirmGate, confirmCondition:p.confirmCondition})`；ok → info「早买待确认 | 前提=… 时限=…s」；return ok。调用点=买成交成功（`_evaluateBuyPath` L3435，`fillMs = Date.now()`）；手工买/重启恢复不调=无前提。 |
| `_premiseThrottleUnanchor(strategy, tokenAddress, nowMs)`（L3103-3106） | `!_premiseEnabled || !strategy || !_premiseLegIds.has(strategy.id)` → false；否则 `_buySignalThrottle.unanchor(tokenAddress, nowMs) === true`。调用点=T110 admit 成功后（L2686）。 |
| `_premiseLegYields(legId, tokenAddress)`（L3114-3119） | `!_premiseEnabled` → null；`EP.premiseLegYields(legId, token, {premiseLegIds, legTypeById, confirmLegIdsByType}, _premiseByType, (id)=>_sgTriggerCount(token,id))`。调用点=T110 **之前**（L2602-2609）：非 null → info「前提腿让位 | 确认腿 X 已对该票发过信号（被门拒也算）」→ 返回 `{success:false, reason:'前提腿让位: 确认腿 X 已对该票发过信号'}`（不发射/不占冷却/不耗触发）。 |
| `_revertPremiseRound(token, sellTimeMs)`（L3128-3141） | `!_premiseEnabled` → false；`ok = _tokenPool.removeLastCompletedPair(token.token, token.chain||'bsc', sellTimeMs)`；ok 时 `FA.revertEntryAnchors(token.token)`（七键复位：捆绑拉盘簇计数/首买锚/相邻间距/簇时刻表/买入臂/买入点位活跃度/弱庄标记——M1 FA 接口）；!ok warn「前提离场后撤回…失败」；return ok。调用点=`_emitSellSignal` 成功分支 `if (EP.isPremiseFailLeg(strategy))`（L4432）。 |
| `_premiseObserve(tokenAddress, factors, nowMs)`（L3152-3168） | `!_premiseEnabled` → `'none'`；`p = FA.getEntryPremise(addr)`；`!p || p.confirmed || p.checking` → `'none'`；`p.failed` → `'due'`；`factors && _premiseEval && _premiseEval.holds(p.confirmTypeId, factors, p.confirmCondition)`：若 `p.confirmGate !== false && _gateLayerUnified===true` → `FA.markEntryPremiseChecking(addr) ? 'holds' : 'none'`；否则 `FA.confirmEntryPremise(addr, nowMs)` + info「前提已确认」→ `'confirmed'`；否则 `EP.premiseOverdue(p, nowMs) ? 'due' : 'wait'`（**严格大于** `nowMs > sinceMs + timeoutMs`；Node 探针：since=1000, timeout=3000 → 4000 false / 4001 true；confirmed 恒 false）。 |
| `_scanPremiseExit(nowMs)`（L3184-3208） | `!_premiseEnabled` return；`_premiseFailExitActive === false` return（T412：包无 premiseFailExit 卖腿不按时限强评卖路径）；遍历 `_getAllHoldings()`：无 tokenAddress skip；`p=FA.getEntryPremise`；`!p || p.confirmed` skip；selling/buying skip；token 须 bought；`factors = FA.buildFactorMap(addr, nowMs)`（null skip）；`verdict = _premiseObserve(...)`：`'due'` → `await _premiseEvaluateSellPath(token, factors, nowMs)`；`'holds'` → `await _premiseConfirmGate(token, factors, nowMs)`，若返回 `'due'` → 重新 `buildFactorMap`（f2）→ 若 f2 → `await _premiseEvaluateSellPath(token, f2, nowMs)`。 |
| `_premiseGateAnchorMs(nowMs)`（L3211） | 基类返回 null（实时 service 内取墙钟）；回测覆写为虚拟时刻（M2）。 |
| `_premiseTypeOfConfirm(confirmTypeId)`（L3216） | 在 `_premiseByType` 中找第一个 `p.confirmTypeId === confirmTypeId` 的键；无 → null。 |
| `_premiseConfirmLegStrategy(typeId)`（L3222） | `ids = typeId ? _premiseConfirmLegIds.get(typeId) : null`；取 strategyEngine 中 id ∈ ids 的首条；存在 → `{id: leg.id, signalGate: leg.signalGate || null}`；否则 `{signalGate:null}`。 |
| `_premiseConfirmGate(token, factors, nowMs)`（L3240-3286） | `p = FA.getEntryPremise(addr)`；`!_premiseEnabled || !p || p.confirmed || !p.checking` → `'none'`；try：`_ptInfo = _classifyPointType(factors)`（此刻分类）；`pointTypePolicy = stripConfirmGateSkipArms(_ptInfo ? _ptInfo.policy : null)`（M3 FP 纯函数：跳过仅约束普通做市币触发帧的臂）；`anchorMs = _premiseGateAnchorMs(nowMs)`；浅代理 `self = Object.create(this)` 屏蔽 `_updateSignalMetadata`/`_updateSignalStatus` 为 async no-op（**不写信号行/不记触发/不占冷却/不登记 FP 重试**）；`gl = await self._gateLayerEvaluate(tokenAddress, token, FA.getTokenState(addr), null, _premiseConfirmLegStrategy(_premiseTypeOfConfirm(p.confirmTypeId)), factors, { ...(anchorMs != null ? {anchorMs} : {}), firePriceBnb: factors.currentPriceBnb || 0, strategyName: '前提确认补门', signalCreatedAt: nowMs, pointTypePolicy, fireFactors: factors, pointTypeInfo: _ptInfo || {type:p.confirmTypeId, label:p.confirmTypeId, policy:pointTypePolicy, version:null, snapshot:{}} })`；若评估期间 `FA.getEntryPremise` 为空 → `'none'`；若 `!(gl && gl.pass===true)` → `FA.markEntryPremiseFailed(addr)`；info「前提不成立…→置前提失效交因子卖腿离场（premiseFailExit）」；return `'due'`；否则 `FA.confirmEntryPremise(addr, nowMs)` + info「前提已确认（确认帧补门通过）」→ `'confirmed'`；catch warn「…评估异常（按未确认处理：时限到了照常离场）」→ `'error'`；finally `FA.releaseEntryPremiseChecking(addr)`。 |
| `_premiseEvaluateSellPath(token, factors, nowMs)`（子类） | 实时 L3767：`return this._evaluateSellPath(token.token, factors, null)`（tick=null，正常卖腿链：卖点分类/过滤门/确认窗/落库）；回测=M2 `_evaluateSellPathAt(token, factors, nowMs)`。 |

**持仓 tick 路径挂点**（`_onFactorsUpdated` 卖腿分支，L2100-2115）：若 `_premiseEnabled`：`now = Date.now()`；`verdict = _premiseObserve(tokenAddress, factors, now)`；`'holds'` → fire-and-forget `_premiseConfirmGate(token, factors, now)` 并 **return（本 tick 不走卖腿）**；`'confirmed'` → `factors = FA.buildFactorMap(tokenAddress, now) || factors`（清掉可能已置位 `entryPremiseFailed`）继续走硬出口/卖腿；`'due'`/`'wait'`/`'none'` 继续正常卖腿（因子表由 FA 发射 `entryPremiseFailed=1` 触发策略包 `premiseFailExit` 卖腿）。回测主循环同构造（M2 §4.1）。
- 状态断言：`p.confirmed`/`p.failed`/`p.checking` 字段由 FA 维护（M1 FA spec）；JS 读 `getEntryPremise` 返回对象（含 sinceMs/timeoutMs/confirmTypeId/confirmGate/confirmCondition；待确认时 checkpoint）。进入 `_premiseConfirmGate` 前必须 `checking===true`（由 `_premiseObserve` 置位）。

---

## 5. 买腿评估与门链编排（实时/虚拟）

> 边界：collector 的 tick 三路输出（`pool.updatePrice` / tickBuffer 落库 / `FA.processTick`）与 FA 两阶段喂食（价格段 + wallet 段回推，resolver defer 模式）归 M4/M1；**引擎只消费 FA `factorsUpdated` 事件**（`_onFactorsUpdated` 是买卖评估唯一咽喉），以及 collector 的 `onTokenCreate`/`onGraduation`/`_onTickBuffered`/`_onTickEmitted` 钩子（§2.3 step 20 `_createCollectors`）。collector 在回调前已 `FA.registerToken` + `pool.addToken`（meta 带 platform 键）；`_createCollectors` 只 enqueue wss_events + 引擎 `_handleNewToken` 落 `experiment_tokens`。

### 5.1 `_onFactorsUpdated({tokenAddress, factors, tick, tokenState})`（L2064-2231）精确顺序

> 入口：FA 事件 `factorsUpdated`（仅因子构建成功才 emit；preFilter 出窗未持仓票不 emit）。冷路径（async 内部 fire-and-forget 的异常各自 catch）。整个方法同步执行。

1. `latencyTrace.noteFactorUpdated(addr, Date.now())`；`metrics.lastFactorsUpdatedAt=now`；`metrics.factorsUpdatedCount++`。
2. **[不迁]** `_onlineProfileBuilder.checkAndEnqueue(tokenAddress, tokenState, tick.timestamp)`（OPB 不迁；Rust no-op）。
3. `token = _tokenPool.getToken(tokenAddress,'bsc')`；`!token` → return。
4. 重启持仓锚点落位：若 `_restoreAnchors.has(addr)`：`state=FA.getTokenState(addr)`；若 `state && state.currentPriceBnb>0`：`FA.setBuyState(addr, {buyPriceBnb: state.currentPriceBnb, buyPriceUsd: anchor.buyPriceUsd, buyTime: anchor.buyTime})`；`FA.markBoughtByPointType(addr, anchor.pointType || null)`；删 anchor；info 日志（BNB 锚点为重启后首价近似）。
5. **卖腿分支**：若 `token.status === 'bought' && !_buyingTokens.has(addr)`：
   1. 前提确认（§4.4）：`_premiseEnabled` → verdict；`holds` → `_premiseConfirmGate(...).catch(error log)` 并 `return`；`confirmed` → 重建因子表。
   2. 硬出口顺序（每个命中即发射并 `return`；均 `fire-and-forget .catch(error log)`）：
      ① `_firstBlockExitHit(addr, factors)` → `_emitFirstBlockExitSell(token, factors, Date.now(), hit)`；
      ② `_noBuyExitHit(addr, factors, Date.now())` → `_emitNoBuyExitSell(token, factors, Date.now(), hit)`；
      ③ `_slamNoCoverExitHit(addr, factors, Date.now())` → `_emitSlamNoCoverExitSell(token, factors, Date.now(), hit)`；
      ④ `_postFillWashExitHit(addr, factors)` → `_emitPostFillWashExitSell(token, factors, Date.now(), hit)`；
      ⑤ `_postFillRtWaveExitHit(addr, factors, Date.now())` → `_emitPostFillRtWaveExitSell(token, factors, Date.now(), hit)`；
      ⑥ `_stopLossHit(factors)` → `_emitStopLossSell(token, factors, hit, tick)`；
   3. `_evaluateSellPath(tokenAddress, factors, tick).catch(error)`；`return`。
   - 注意：**全部用同一 `factors`（重建后）**；`tick` 原样传给止损/卖路径（用于去抖 identity）；硬出口 `tick` 传 null。
6. **买腿分支**：若 `!_buyingTokens.has(addr) && token.status !== 'bought'`：
   1. **[不迁]** `_narrativePrefetchCheck`、`_narrativeTriggerCheck`。
   2. **迁（默认关）** `if (_observationService) _observationService.evaluate(token, factors, tick.timestamp)`（仅 `observationSignals.enabled===true` 构造后存在，缺段零调用；构造/init 失败 catch→null+error 日志、交易继续；见 §3.6 E8 例外与 traders-live §4.10.6.1）。
   3. **FP retry 接管**（§4.3）：`pendingOf && tickCheck(now)` → `_fpRetryTick(..., dispatchResume=_evaluateBuyPath(token,factors,tick,{resume}), now=Date.now())`；`return`（无论 tickCheck 是 eval 还是 expired）。
   4. **per-tick 触发腿评估**（仅 `_signalGatePerTickEval===true`；默认 false 整段跳过）：`_sgPerTickExcl = _signalGatePerTickExcludedIds()`；若非 null：`_exhausted = _signalGateExcludedIds(addr, now)`；`_excl = _exhausted ? union : _sgPerTickExcl`；`_sgStrategy = strategyEngine.evaluate(factors, addr, now, token, 'buy', {excludeStrategyIds:_excl})`；若命中：`_buyDebouncer.clear(addr)`；info「signalGate 触发腿 per-tick 命中(绕 debounce)」；`_evaluateBuyPath(token, factors, tick, {evalExcludeIds: _sgPerTickExcl}).catch(error)`；`return`。未命中落入 5。
   5. `_scheduleDebouncedBuy(tokenAddress, tick)`（L2515-2520）：若 pending 已有 → `metrics.debounceSuppressed++`；`_buyDebouncer.touch(addr, tick)`。
- **去抖 fire 回调**：`metrics.debounceFired++` → `_runBuyEvaluation(tokenAddress, tick)`（L2526-2554）：
  1. `metrics.lastBuyEvalAt = Date.now()`。
  2. `factors = FA.buildFactorMap(tokenAddress, Date.now())`；`!factors` return（已被 prune/出窗）。
  3. `token = _tokenPool.getToken(addr,'bsc')`；`!token` return；`_buyingTokens.has` return；`token.status === 'bought'` return（单仓语义）。
  4. `_tokenBlacklist.has(addr)` return（legacy 永久阻断；Rust fail-fast 字段但保留状态机? 不迁永久阻断，见 §12）。
  5. `_tokenLocks.has(addr)` return（`lockTokenAfterSell` 止损闩锁）；`_cumLossLockPct != null && (_cumLossTotals.get(addr) ?? 0) <= _cumLossLockPct` return（累亏闩锁）。
  6. `_manualBuyLocks.has(addr)` return（禁止买入锁；入口静默拦，零日志零信号）。
  7. `latencyTrace.noteFire(addr,'buy',Date.now())`；`_evaluateBuyPath(token, factors, tick).catch(error 'BuyEval')`（fire-and-forget）。

### 5.2 `_evaluateBuyPath(token, factorResults, tick, opts={})`（L2562-3516）逐段精确顺序

`opts` 形状：`{ resume?: {strategy, signalId, gateLayer?, signalRegisteredAt}, evalExcludeIds?: Set, }`。入口 `latencyTrace.begin(addr,'buy',{at:Date.now(), platform:token.platform||null})`；`_ltOutcome='blocked'`；`faState = FA.getTokenState(addr)`；`_buyingTokens.add(addr)`；整个主体在 `try/finally`（finally：删 buying、清 nativeBalancePrefetch（若归属本 token）、latency finish + 若 signalId 非空 `_queueSignalMetadataWrite(signalId,{latencyTrace})`（日志 LatencyTrace）、若 `_cheatBlockedTokens.has(addr)` → `_cheatExitPosition(...).catch(()=>{})`、`FA.clearBuyFire(addr)`）。

1. **策略执行表初始化**：若 `!token.strategyExecutions || Object.keys(...).length===0` → `_tokenPool.initStrategyExecutions(token.token, token.chain||'bsc', getAllStrategies().map(s=>s.id))`。
2. **排除集**：`_exclBase = _signalGateExcludedIds(tokenAddress, Date.now())`；`opts.evalExcludeIds` 非空则与 `_exclBase` 合并成新 Set（若 base 空直接用 `opts.evalExcludeIds` 本身）；`_excl = ...`。
3. **策略评估**：`strategy = opts.resume ? opts.resume.strategy : strategyEngine.evaluate(factorResults, token.token, Date.now(), token, 'buy', {excludeStrategyIds: _excl})`；无 → return `{success:false, reason:'无触发买入策略'}`。
4. **前提腿让位**（`!opts.resume && _premiseEnabled`）：`_premiseLegYields(strategy.id, tokenAddress)` 非 null → info + return 失败（§4.4）。
5. 日志 `BuyEval`（`${token.symbol} 触发买入策略: ${strategy.name} | price=${factorResults.currentPrice?.toExponential(4)} earlyReturn=${factorResults.earlyReturn?.toFixed(1)}% age=${factorResults.age?.toFixed(2)}min tick=${tick?'y':'n'}`）。
6. **[不迁]** 叙事否决短路（`strategy.narrativeCallCondition` 非空且 `_narrativeBlockedTokens.has` → 返回）；Rust 无叙事、Gate 0 字段为空。
7. **买入熔断短路**：`_buyBlockedTokens.has(tokenAddress)` → return `{success:false, reason:'买入熔断短路（连续链上买入失败已拉黑）'}`（只由 live `_executeBuyLive` 连续失败 3 次达阈拉黑，§7.4）。
8. **[不迁]** CD158 作弊拉黑短路（`_cheatCheckService.enabled && !factorMode && (_cheatBlockedTokens.has || isGateBlocked) && !(signalGate && (priceBackToAlmostLaunch===1 || alwaysRecheck===true))` 等）；因子代（v2）无拉黑态；Rust 无此段。
9. **T110 节流**（`!opts.resume`）：`_buySignalThrottle.admit(tokenAddress, Date.now(), factorResults.tradeCount)`；`!ok` → `metrics.buySignalThrottled++`、debug、「买信号未发射（节流）」、return 失败；ok 后 `if (_premiseEnabled) _premiseThrottleUnanchor(strategy, tokenAddress, Date.now())`。
10. **价格**：`latestPrice = factorResults.currentPrice || 0`；`!(latestPrice > 0)` → return `{success:false, reason:'无有效价格（USD 换算未就绪）'}`。
11. **fire 价锚**：`firePriceBnb = Number.isFinite(factorResults.currentPriceBnb) && factorResults.currentPriceBnb > 0 ? factorResults.currentPriceBnb : null`；`FA.markBuyFire(token.token, firePriceBnb || factorResults.currentPriceBnb || 0)`（fire 窗峰值回填 pending；finally `clearBuyFire` 兜底）。
12. **信号对象**：
    ```js
    const signal = {
      action:'buy', symbol: token.symbol, tokenAddress: token.token, chain: token.chain || 'bsc',
      price: latestPrice, confidence: 80, reason: strategy.name,
      strategyId: strategy.id, strategyName: strategy.name,
      cards: strategy.cards,
      factors: { trendFactors: buildFactorValuesForTimeSeries(factorResults) }, // M1/factor-builder 全量透传
      timestamp: new Date(),
    };
    ```
13. **信号落库**（`!opts.resume`）：
    - live：`_startNativeBalancePrefetch(tokenAddress)`；`_prefetchLiveNonce()`；latency mark；构造 `TradeSignal({ experimentId, tokenAddress, tokenSymbol:signal.symbol, signalType:'BUY', action:'buy', confidence, reason, chain, metadata: { price, strategyId, strategyName, ...(narrativeRoundsSummary ? ... : {})[不迁/空], ...(strategy.signalGate ? {signalGate: {legId:strategy.id, triggerNo:_sgTriggerCount(token,strategy.id)+1, maxTriggers: strategy.signalGate.maxTriggers ?? 1, cheatRecheck: strategy.signalGate.cheatRecheck === true, recheckCondition: strategy.signalGate.recheckCondition || null, bpPassLevels: strategy.signalGate.bpPassLevels || ['good','neutral']}} : {}), ...signal.factors } })`；`_enq = _enqueueSignalInsert(tradeSignal)`；`signalId = _enq.signalId`；`signal._signalRowReady = _enq.ready`；`latencyTrace.attachSignalId`；mark signalInsertQueuedAt。
    - virtual：`signalId = await tradeSignal.save()`；`_registerSignalRow(signalId, tradeSignal._insertedRow)`；attach；mark signalSaveEndAt。
    - catch saveError：error log「信号保存失败 | …」→ return `{success:false, reason:'信号保存失败: '+saveError.message}`（**未消耗触发/门链**）。
    - 注意 metadata 在 signalGate 腿携带 `signalGate` 块（含 `triggerNo` 预读+1，落库后正式记账）；非 signalGate 腿无该块。`narrativeRoundsSummary` 仅叙事状态机存在时（不迁）。
14. **门链（仅 `strategy.signalGate` 腿）**：
    - `opts.resume && opts.resume.signalId` → `signalId = opts.resume.signalId`。
    - `_ptInfo = _classifyPointType(factorResults)`（模块未启用→null；模块启用→`classifyPointType(factors, _pointTypeActiveById)`，M3 spec）。
    - 内存 `signal.metadata = {...(signal.metadata||{}), pointType:_ptInfo}`（若 `_ptInfo && signal`；**必须同步盖章**，成交挂钩 `markBoughtByPointType` 读内存 signal）。
    - 写 DB metadata：`_ptInfo && signalId` → live `_queueSignalMetadataWrite(signalId,{pointType:_ptInfo})`；virtual `await _updateSignalMetadata(signalId,{pointType:_ptInfo})`（异常 warn）。
    - **normal 丢弃（T274/PT96）**：`if (_ptInfo && _ptInfo.type === 'normal')`：`if (!opts.resume) _sgRecordTrigger(tokenAddress, strategy.id, Date.now())`（触发预算照常消耗）；内存 signal 置 `execution_status:'blocked', execution_reason:'未归入任何点位类型（丢弃不交易）'`；有 signalId → live 排队写 / virtual await 写同两字段（异常 warn）；info「🚫 点位类型未捕捉，丢弃不交易」；return `{success:false, reason:'未归入任何点位类型（丢弃不交易）'}`（**不进门层、不执行、不落 trade**；信号行已存在且 metadata execution_status=blocked；**不调 `_updateSignalStatus`**，`executed` 保持 false）。**Lead 裁定（OQ-M5-5 已闭合）：M5 live/virtual 照 JS 落 blocked metadata 行且不调终态；Backtest 保持 `writeNormalSignals=false` 缺省不写行（M2 侧已登记差异，§3.7 S5）。**
    - `pointTypePolicy = _ptInfo ? _ptInfo.policy : null`。
    - **统一门层（`_gateLayerUnified === true`；Rust 仅 U1 合法包/含 `signalGate` 的合法包恒 true；U3 无门纯 `condition` 包无门服务、不进入本段）**：
      - `if (!opts.resume) _sgRecordTrigger(tokenAddress, strategy.id, Date.now())`。
      - `gl = (opts.resume && opts.resume.gateLayer) ? opts.resume.gateLayer : await _gateLayerEvaluate(tokenAddress, token, faState, signalId, strategy, factorResults, { firePriceBnb, strategyName: strategy.name, signalCreatedAt: signal.timestamp instanceof Date ? signal.timestamp.getTime() : null, pointTypePolicy, fireFactors: factorResults, pointTypeInfo: _ptInfo })`（**实时无 anchorMs**）。
      - `t189SbwBurst = gl.t189SbwBurst === true`。
      - 若 `!gl.pass`：`if (!opts.resume && gl.primary && gl.primary.gate === 'fp') await _fpRetryOnReject(tokenAddress, strategy, signalId, {nowMs: Date.now(), strategyName: strategy.name, firePriceBnb, signalCreatedAt: signal.timestamp...})`；return `{success:false, reason: gl.reason}`（门层内部已写元数据/终态/FA 投影/BP 行）。
    - **旧链（Jev/混代；Rust 不迁，Gate 0 fail-fast；JS 保留作参考）**：`!opts.resume` 时 `_sgRecordTrigger` → `_factorGateEvaluate`（FP；拒→`_fpRetryOnReject`→return）→ `_actFrontGateEvaluate`（AF；拒→return）→ `if (actFront.skipCheat) 合成 skipped_by_act_front info（levels.stallBurstWave = sbw==='burst'?1:null）并 await 写 metadata.cheatCheck`，否则 `_cheatGateEvaluateBinary`（拒→return；info 非 skipped 写 metadata.cheatCheck）→ `t189SbwBurst = !!(cheatGate.info?.levels?.stallBurstWave === 1)` → `_bpGateEvaluate`（拒→return）。`opts.resume` 时旧链仍执行 actFront/cheat/BP（因子表=续跑 tick 当刻）但跳过 trigger/FP/落库。
15. **购买前检查（legacy；Rust 不迁+字段 fail-fast）**：JS：构造 creatorAddress；`currentRound = _tokenPool.getCurrentRound(token.token, token.chain||'bsc')`；`shouldPerformPreCheck` = `currentRound===0 ? !!(preBuyCheckCondition trim) : !!(repeatBuyCheckCondition trim)`；`_tokenBlacklist` 检查；叙事直调/同叙事龙头；`performAllChecks(...)`（大量参数，legacy）；失败 `preCheckPassed=false`；永久阻断 `_evaluatePermanentBlock`；异常 `preCheckPassed=false`；不执行预检查时 `preBuyCheckResult={canBuy:true, checkReason:'跳过购买前检查'}`。**Rust 等价投影**：`shouldPerformPreCheck=false` → `preBuyCheckResult={canBuy:true, checkReason:'跳过购买前检查'}`；`preCheckPassed=true`；`narrativeCallInfo=null`；`narrativeLeaderInfo=null`；不写 `_tokenBlacklist`/`_routerGateState`；不调用 `_preBuyCheckService`/`_narrativeCaller`/`_sameNarrativeLeaderService`/`_evaluatePermanentBlock`（对齐 M2 §4.2.2 step 14）。
16. **[不迁]** CD158 作弊门 `cheatCheckCondition`（Jev 路径；Rust 字段 fail-fast 空，`cheatCheckInfo=null`）。
17. **[不迁]** GMGN 条件 `gmgnCheckCondition`（Rust 字段 fail-fast 空，`gmgnCheckInfo=null`）。
18. **禁止买入锁执行前复查**：`if (_manualBuyLocks.has(tokenAddress))`：warn `ManualBuyLock`「🚫 禁止买入拦截（检查窗内上锁，执行前收口）」；`await _updateSignalStatus(signalId,'failed', {message:'预检查通过但禁止买入锁定中（检查窗内上锁）', reason:'手动买入锁定中（禁止买入）'})`；return `{success:false, reason:'手动买入锁定中（禁止买入）'}`。
19. **[不迁]** `gmgnPreBuy` 观测采集（默认关且不迁；Rust 不调）。
20. **通过后 metadata 写**：`if (preBuyCheckResult && signalId)` → `_queueSignalMetadataWrite(signalId, { tokenCreateTime, trendFactors: buildFactorValuesForTimeSeries(factorResults), narrativeCall: narrativeCallInfo[null], narrativeLeaderCheck: narrativeLeaderInfo[null], gmgnCheck: gmgnCheckInfo[null], ...(gmgnPreBuyInfo?…[不迁]), ...(cheatCheckInfo?…[不迁]), preBuyCheckFactors: buildPreBuyCheckFactorValues(preBuyCheckResult), preBuyCheckResult: {canBuy, reason: preBuyCheckResult.checkReason || 'passed', failedConditions: ...} })`（异常 warn）。`tokenCreateTime = token.createdAt ? Math.floor(new Date(token.createdAt*1000).getTime()/1000) : null`。注意：统一门层路径下门层元数据已排队写（§5.3），本段再排队写（串行链保序合并）。
21. **执行**：`result = await this.processSignal(signal, signalId)`（FourMeme override §5.5）；`latencyTrace.mark processSignalEndAt`。
22. **成功分支（`result && result.success`）**：
    - `_ltOutcome='executed'`；`execPriceUsd = result.priceUsd || latestPrice`；
    - `_tokenPool.markAsBought(token.token, token.chain, {buyPrice: execPriceUsd, buyTime: Date.now()})`；
    - `_tokenPool.recordStrategyExecution(token.token, token.chain, strategy.id)`（时间戳缺省 `Date.now()`）；
    - FA：`faState2 = FA.getTokenState(token.token)`；`FA.setBuyState(token.token, { buyPriceBnb: firePriceBnb || faState2?.currentPriceBnb || 0, buyPriceUsd: execPriceUsd, buyTime: Date.now(), buySignalAt: signal.timestamp instanceof Date ? signal.timestamp.getTime() : Date.now(), buyExecutedPriceBnb: result.priceBnb ?? null })`（消费 pending fire 峰）；
    - `FA.markBoughtByPointType(token.token, signal?.metadata?.pointType?.type || null)`；
    - `FA.markEntryActivity(token.token, opts.resume && Number.isFinite(opts.resume.signalRegisteredAt) ? opts.resume.signalRegisteredAt : (signal.timestamp instanceof Date ? signal.timestamp.getTime() : Date.now()))`；
    - `FA.markEntryWeakZhuang(token.token, signal?.metadata?.pointType?.type === 'suspected_weak_zhuang')`；
    - `_premiseArmAtFill(token.token, signal?.metadata?.pointType?.type || null, Date.now())`；
    - `if (strategy.buyPhase === 'repeat') FA.markRebought(token.token)`；
    - 毕业竞态补卖（非 live）：`if (!_isLive && faState2?.graduated && !_graduationSoldTokens.has(token.token)) _emitGraduationSell(token, {fundsBnb: faState2.lastFundsBnb ?? null}).catch(error)`；
    - `_resetAccountRecheckFor(tokenAddress)`（不迁→no-op）、`_resetGmgnEntryFor(tokenAddress)`（不迁→no-op）；
    - burst arm：`if (_burstCooldown)`：`if (t189SbwBurst) FA.armBurstCooldown(tokenAddress, Date.now(), _ownWalletAddresses())`（live own=`[_walletAddress]`，virtual/backtest `[]`）；else info「⏭️ sbw 未确认 burst → 不 arm 承接冷盘」；`if (_burstCooldown && signalId) _updateSignalMetadata(signalId,{burstCooldownArm:{armed:t189SbwBurst}}).catch(()=>{})`；
    - `_recordGmgnEntryBuyObs(signalId, tokenAddress)`（不迁→no-op）；
    - token 状态 DB 写：live `_queueTokenStatusWrite(token.token,'bought')`（不 await）；virtual `await _queueTokenStatusWrite(token.token,'bought')`（L3477-3481）；
    - info「✅ 买入成功(live)? | symbol price=… amount=${_buyAmountFor(signal)}… 余额=…」；return `{success:true}`。
23. **失败**：return `{success:false, reason: result?.reason || result?.message || '交易执行失败'}`。
- **finally** 见方法入口（latency、buying 释放、清 fire 峰、cheat 拉黑收口）。注意：`_evaluateBuyPath` 的所有前置早退（节流/让位/无策略/normal 丢弃/门拒）在 `finally` 中也清 `_buyingTokens` 与 `clearBuyFire`；normal 丢弃与门拒若 `signalId` 存在，latency 快照会 `_queueSignalMetadataWrite(signalId,{latencyTrace})`。

### 5.3 `_gateLayerEvaluate`（Abstract L2111-2266）统一门层编排（M5 权威接线）

输入：`(tokenAddress, token, faState, signalId, strategy, factorResults, ctx={})`；`ctx` 字段 `{anchorMs?, firePriceBnb, strategyName, signalCreatedAt, pointTypePolicy, fireFactors, pointTypeInfo?}`（实时无 anchorMs；FP retry 带 `fpCtx`；确认帧补门带 anchorMs 实时 null）。

精确步骤：
1. `latencyTrace.markActive(addr,'gateStartAt')`；`bpSvc=_buyPointCheckService`、`cheatSvc=_cheatCheckService`。
2. `activation = GL.resolveGateActivation(ctx.pointTypePolicy)`（M3 factor-checks §4.2）；`usage = GL.gateUsage(activation)`（§4.3）。
3. `anchorMs = Number.isFinite(ctx.anchorMs) && ctx.anchorMs > 0 ? ctx.anchorMs : null`。
4. `meta = { address: token.token, symbol: token.symbol || null, name: token.name || null, platform: token.platform || faState?.platform || null, createdAtMs: token.createdAt ? token.createdAt * 1000 : null, creatorAddress: token.creatorAddress || (faState && faState.creatorAddress) || null, totalSupply: faState?.totalSupply ?? null }`。
5. `context = { experimentId: this._experimentId, signalId, signalCreatedAt: ctx.signalCreatedAt ?? null, firePriceBnb: ctx.firePriceBnb ?? null, strategyName: ctx.strategyName ?? null }`。
6. **取数一次**：`prep = await bpSvc.prepareGateLayer(tokenAddress, meta, context, { pullTicks: (t,a) => this._gateLayerPullTicks(t,a), ...(anchorMs ? {anchorMs} : {}) })`；`latencyTrace.markActive prepareDoneAt`；`prepOk = prep.ok === true`。
   - `_gateLayerPullTicks(token)` = `_cheatRingPull(token)`：单 collector 直取；both 按 `_platformForToken(token)`（tokenPool.platform → FA state.platform → null）分派 collector；取 `collector.pullTokenTicks(token)`；无 collector/平台未知 → null（**门层绝不回落 DB**；不完整 → `insufficient_history`）。
7. **FP 调用**（仅 `prepOk && usage.fp`）：`fp = await bpSvc.evaluateFactorPreBuy(tokenAddress, meta, context, { prebuilt: prep, ...(activation.fp==='cheatOnly' ? {armClass:'cheat'} : {}), ...(activation.fp!=='skip' && activation.fpExempt.length ? {armExempt: activation.fpExempt} : {}), ...(activation.fp==='skip' && activation.fpActiveArms.length ? {armAllow: activation.fpActiveArms} : {}), ...(activation.fp!=='skip' && activation.fpActiveArms.length ? {armAdd: activation.fpActiveArms} : {}), pruneInactiveArms: true, trendFactors: ctx.fireFactors })`；`latencyTrace.markActive fpDoneAt`。
   - 注意 skip 非 armed 时 `usage.fp=false` 不调用；skip armed 用 `armAllow`（替换式）；非 skip 有激活臂用 `armAdd`（叠加式）。
8. **AF 调用**（仅 `prepOk`）：`latencyTrace.markActive afDoneAt` 前；`if (usage.af && this._actFrontGateEnabled === true) af = await cheatSvc.evaluateActFront(tokenAddress, meta, context, { prebuilt: prep })`；`latencyTrace.markActive afDoneAt`。
9. **cheat 调用**（若 `usage.cheat`，**独立于 prepOk**）：`try { cheat = await cheatSvc.gateBuyPoint(tokenAddress, {}, {experimentId, signalId}, {}) } catch (e) { cheat = {status:'fail', reason:'factor_error'} }`；`latencyTrace.markActive cheatDoneAt`。（v2 因子代 `_factorGate` 恒 healthy；参数 `{}` 原样。）
10. **TPA 惰性**：`if (activation.tpa === 'active' && GL.fpEffectivePass({activation, prep, fp}))`：`tpaSvc = _tpaGateService`；无 → `tpa = {status:'fail', reason:'tpa_service_absent', lines:null}`；否则 `try { tpa = await tpaSvc.evaluate({tokenAddress, faState, asOfMs: anchorMs}) } catch (e) { tpa = {status:'fail', reason:String(e?.message||e), lines:null} }`（asOfMs=null 实时/有值回测）。
11. **BP 计划与调用**：`plan = GL.gateLayerBpPlan({activation, prep, fp, tpa, af, cheat})`；`if (prepOk && usage.bp) bp = await bpSvc.evaluateFactorBp(prep, context, { stuffingOnly: plan.stuffingOnly, writeRow: plan.writeBpRow, ...(this._isLive === true ? {deferWriteRow: true} : {}) })`；`latencyTrace.markActive bpDoneAt`。（live 落 BP 行异步不阻断；virtual 同步 await 落行；`persist:false` 不落、stats 语义 M3；`deferWriteRow` 仅 live 传）
12. **决策**：`sg = strategy?.signalGate || null`；`passLevels = Array.isArray(sg?.bpPassLevels) && sg.bpPassLevels.length > 0 ? sg.bpPassLevels : ['good','neutral']`；`dec = GL.decideGateLayer({activation, prep, fp, tpa, af, cheat, bp, passLevels})`（M3 §4.6 全分支）。
13. **落痕**：`gateLayer = GL.buildGateLayerSection({activation, prep, rows: dec.sections.factorCheck.gates, primary: dec.primary, pass: dec.pass, pointTypeInfo: ctx.pointTypeInfo || null})`（M3 §4.7）。
    - `if (signalId)`：`metaUpdate = {...dec.sections, gateLayer}`；`tpaSnap = buildTpaFactorsSnapshot(tpa)`（M3 TPA spec；非空才加）；`_queueSignalMetadataWrite(signalId, metaUpdate)`（**五段 + gateLayer 六键一次排队写**；异常 catch warn「更新信号元数据失败」）。
    - `if (dec.statusUpdate) await _updateSignalStatus(signalId, 'failed', dec.statusUpdate)`。
    - `if (dec.faProjection)`：`try FA.setFactorPreBuyFactors(tokenAddress, dec.faProjection) catch warn`（`{blocked, reason}`；仅 FP assessed 分支有值）。
    - 日志：`🧮 因子过滤门层 ${gateLayer.v} | ${sym} ${dec.pass ? '放行' : '拒 '+primary.code} · total/activated/hit/blocked · 锚窗 prep.pull.anchorTickCount ticks 或 取数 status(reason)`；按 primary.gate 打细项日志（fp/ tpa/ af/ cheat/ bp 拒）。
14. 返回 `{ pass: dec.pass, reason: dec.reason, primary: dec.primary, t189SbwBurst: dec.t189SbwBurst, activation, gateLayer, sections: dec.sections }`。
- **副作用清单（统一与旧链同规则，M3 §4.8）**：FA 投影仅 FP assessed（`setFactorPreBuyFactors`）；BP 落行仅 `writeBpRow===true`（到达 BP ∧ full ∧ prepOk；live 异步 `deferWriteRow:true`，`_isLive` 才传）；`t189SbwBurst` 供 `burstCooldown` arm；`statusUpdate` 写 signal failed（门层内直接写，调用方返回失败不再写）；`tpaFactors` 仅 `assessed` 快照有值（`buildTpaFactorsSnapshot` 空/非 assessed 不写）。
- **行为矩阵/不变式**：`pass === !gates.some(blocked)`；门行三元组 `hit/activated/blocked`；未使用门不调服务不落行；`gateLayer` 恒在场写入五段 metadata（Rust 统一门层恒走此路径）。全量类型/臂对拍按 M3 spec coverage；M5 验收需锁「`_gateLayerEvaluate` 调服务次数/入参/顺序/落痕键」。
- **旁路（旧挂点）**：`_factorGateEvaluate`/`_actFrontGateEvaluate`/`_cheatGateEvaluateBinary`/`_bpGateEvaluate`/`_cheatGateEvaluate`（CD158）与 `_cheatGateFactorEvaluate`（v2 独立挂点，仅旧链）。Rust 不实现，由 Gate 0 fail-fast；但其**错误语义速查**（供对照）：FP fail-open（disabled/insufficient_ticks/error 放行；assessed `pass=res.pass===true`；拒 `factor_gate_<reason>`）；AF fail-open（reject_low/ultra/wash 拒 `act_front_*`；burst_exempt/restart_exempt/high_skip skipCheat；非 assessed 放行）；cheat 因子代 `_cheatGateFactorEvaluate`（异常/无 grade fail-open；`grade ∈ cheat|unhealthy` 拒 `cheat_gate_<grade>`；healthy 过；不投影 FA/不拉黑/不重锚）；BP fail-closed（service 缺/disabled/timeout/insufficient_ticks/assessment bucket 不∈passLevels/error 全拒；`insufficient_history` 同拒；`buyPoint=skip` policy_pass）。

### 5.4 metadata 五段/旧状留痕清单（signal metadata 键）

| 键 | 写入点 | 形状（Rust 逐键对拍） |
|---|---|---|
| `price/strategyId/strategyName/signalGate/trendFactors` | 买信号 INSERT（§5.2 step 13） | `signalGate` 仅 signalGate 腿：`{legId, triggerNo, maxTriggers, cheatRecheck, recheckCondition, bpPassLevels}`；`trendFactors` = `buildFactorValuesForTimeSeries(factorResults)`（全量透传） |
| `pointType` | 分类后即时写 + 内存 signal | `classifyPointType` 返回对象 `{type,label,policy,version,snapshot}`（M3 spec）；续跑（FP retry）不覆写旧 metadata；确认帧补门不写 |
| `execution_status/execution_reason` | normal 丢弃 | `blocked` / `未归入任何点位类型（丢弃不交易）` |
| `factorCheck/tpaGate/actFrontGate/cheatCheck/buyPoint/gateLayer/tpaFactors` | 统一门层一次排队写（§5.3） | M3 spec 形状（`factorCheck` 含 gates 行；`cheatCheck` 含 `cheatGateInfo` 12/11 键；`buyPoint` assessed 等）；`tpaFactors` 仅 assessed 有值 |
| `preBuyCheckFactors/preBuyCheckResult` | 通过/失败写（legacy 投影） | `buildPreBuyCheckFactorValues(preBuyCheckResult)`（M1/factor-builder 白名单）；`preBuyCheckResult={canBuy, reason, failedConditions?}`（Rust 跳过路径 `{canBuy:true, reason:'跳过购买前检查'}`） |
| `tokenCreateTime/trendFactors/narrativeCall/narrativeLeaderCheck/gmgnCheck/gmgnPreBuy/cheatCheck` | 通过路径排队写 | Rust：`tokenCreateTime`、`trendFactors`、`narrativeCall:null`、`narrativeLeaderCheck:null`、`gmgnCheck:null`；`gmgnPreBuy`/CD158 `cheatCheck` 不迁不写（**统一门层 `cheatCheck` 已由门层写**，通过路径若再写旧 `cheatCheckInfo` 仅为旧链路径；Rust 无旧链） |
| `burstCooldownArm` | 成交成功点 fire-and-forget | `{armed:boolean}` |
| `fpRetry` | 登记/重评/过期/耗尽 | `{budget, firePriceBnb, signalCreatedAt, attempts:[{n,verdict,reason,at}], skipped?, expired?, exhausted?}` |
| `gmgnEntryObs/gmgnPreBuy` | 不迁 |
| `latencyTrace` | finally 排队写（有 signalId） | 观测结构（M5 可保留/降级为观察） |
| 卖信号 metadata | §6.5 | `price/strategyId/strategyName/buyPrice/profitPercent/holdDuration/trendFactors/*(stallClose)/sellPointType/sellGateLayer/sellDebounce/(emitMetadata)` |
| blocked 卖行（因子过滤拦截） | `_persistFactorSellFilterSignal`（§6.1） | `execution_status:'blocked'`, `execution_reason`（无 🛡）, `factorSellFilter: res.info`, `strategyId/strategyName`, `price/currentPrice/profitPercent`, `stallClose?`, `sellPointType?`, `sellGateLayer?`; `signal.reason='🛡 因子卖出过滤拦截（rule）'`; `confidence:0`; `executed:false` |
| `execution_reason/execution_error/execution_status/executed_at/tradeResult` | `_updateSignalStatus` 终态 | 见 §5.6 |

### 5.5 `processSignal` 两个实现

**FourMeme override**（L6000-6086；买途已存/可传 existingSignalId；卖途新建）：
1. 无实验 throw「引擎未初始化」；`_isStopped` → `{success:false, message:'引擎已停止'}`。
2. `signalId = existingSignalId`；`signalRow=null`；`result={success:false,message:'交易未执行'}`。
3. 若 `!signalId`（卖腿/手动未传）：构造 `TradeSignal({experimentId, tokenAddress, tokenSymbol: signal.symbol, signalType: signal.action.toUpperCase(), action: signal.action.toLowerCase(), confidence: signal.confidence || 0.5, reason: signal.reason || '', chain: signal.chain, metadata: { ...signal.metadata, ...(signal.factors||{}), price: signal.price, strategyId: signal.strategyId, strategyName: signal.strategyName }, createdAt: signal.timestamp || new Date() })`；
   - live：`_enqueueSignalInsert(tradeSignal)` → `signalId=_enq.signalId`、`signalRow=null`、`signal._signalRowReady=_enq.ready`；latency attach/mark；
   - virtual：`signalId = await tradeSignal.save()`；`signalRow = tradeSignal._insertedRow || null`；`_registerSignalRow(...)`；attach。
4. `signalTime = signal.timestamp || new Date()`；`metadata = {signalId, loopCount:_loopCount, timestamp: signalTime instanceof Date ? signalTime.toISOString() : signalTime, factors: signal.factors || null, ...(signal.metadata?.externalMarket ? {externalMarket: signal.metadata.externalMarket} : {})}`。
5. try：`signal.action.toLowerCase()`：`'buy'` → `_executeBuy(signal, signalId, metadata)`；`'sell'` → `_executeSell(signal, signalId, metadata)`（**三参，无 traderOverride**；手动卖绕过本方法直接 `_executeSell(...,traderOverride)`）；else 失败 `未知动作`；mark execEndAt/statusStartAt；`await _updateSignalStatus(signalId, result.success ? 'executed' : 'failed', result, signalRow)`；mark statusEndAt。
6. catch(error)：error log；`_updateSignalStatus(signalId,'failed',{message: error.message, error: error.stack}, signalRow)`；`result={success:false, message: error.message}`；return result。

**Abstract 版**（L741-844；Backtest/测试用；四参形态）：
- 每次调用都新建 `TradeSignal` 并 `await tradeSignal.save()`（无 existingSignalId 参数、无 live 异步队列）；`signalMetadata = {...signal.metadata, ...(signal.factors||{}), price, strategyId, strategyName}`；`createdAt = signal.timestamp || new Date()`；调用 `_executeBuy/_executeSell`（三参）；`_updateSignalStatus(..., tradeSignal._insertedRow)`；catch 返回 `{success:false, message, reason, error}` 并尝试 `_updateSignalStatus`。
- **Rust**：保留一个统一 `process_signal(signal, existing_signal_id?)` 语义（按 FourMeme 实现；Backtest 因自建行不调用），确保手动/卖/买信号路径。

### 5.6 信号落库、写队列、缓存、状态（Abstract L864-1393）

- **`_enqueueSignalInsert(tradeSignal)`**（L1265-1301；live 信号异步 INSERT，LAT-11）：
  - `signalId = tradeSignal.id`（构造器已生成 uuid）；`saveOnce = async ()=>{ try { id=await tradeSignal.save(); finalId=id||signalId; _registerSignalRow(finalId, tradeSignal._insertedRow||null); return {ok:true,id:finalId}; } catch(err){ return {ok:false,error:err}; } }`；
  - 异步执行：首次失败 → error log「信号行异步落库失败（150ms 后重试一次）」→ `await new Promise(r=>setTimeout(r,150))` → 第二次；仍失败 → error log `SignalRowLost`（不 throw）；返回 second；
  - 存 `_signalInsertWaits.set(signalId, p)`；`p.then(cleanup,cleanup)`（仅当表值仍为 p 删）；返回 `{signalId, ready:p}`。
  - `_updateSignalMetadata`/`_updateSignalStatus` 入口先看 `_signalInsertWaits.has(signalId)` → `await` 该 promise；`!ins.ok` → 跳过写（metadata 写：warn「信号行未落库，跳过元数据更新」；status 写：error「信号行未落库，终态更新跳过」）。
  - live 执行层：`_executeBuyLive`/`_executeSellLive`/`_closeDustPosition` 在写 trade 行前 `_awaitSignalRowReadyForTrade(self, signal, signalId)`（`if (!signal._signalRowReady) return; r=await it; mark signalRowReadyAt; if (!r.ok) error log SignalRowLost`）；因 `trades.signal_id` 有外键。
- **`_registerSignalRow(signalId, row)`**：仅 `signalId && row && typeof row==='object'`；`_signalRowCache.size >= 1024` 时删最早（FIFO）；set。
- **`_queueSignalMetadataWrite(signalId, metadata)`**（L864-883）：`prev = _signalMetaWriteChains.get(signalId)`；`run = ()=>_updateSignalMetadata(signalId, metadata)`；`p = prev ? prev.then(run, run) : run()`；`tracked = p.then(()=>{}, err=>warn '更新信号元数据失败')`；set tracked；完成后若表值仍 tracked 删；返回 tracked。**不阻塞调用方**；`_updateSignalStatus` 入口先 `await pending`（并 delete）保证终态合并看到全部排队留痕；异常被吞不阻断。
- **`_updateSignalMetadata(signalId, additionalMetadata, directFields=null)`**（L1321-1393）：
  - 非对象 additionalMetadata → warn 返回；
  - 等 `_signalInsertWaits`（失败 warn 跳过）；
  - 基底：`cachedRow = _signalRowCache.get(signalId)` 命中 → `cachedRow.metadata || {}`；否则 SELECT `metadata` single（fetchError → error log 返回）；
  - `newMetadata = {...currentMetadata, ...additionalMetadata}`；
  - `updateData = {metadata:newMetadata}`；`directFields` 仅透传 `gmgn_security_raw_data`/`gmgn_token_info_raw_data`（若 !== undefined）；
  - UPDATE `.eq('id',signalId)`；error → error log + `_signalRowCache.delete(signalId)` 返回；成功 → 若 cachedRow，更新 `cachedRow.metadata = newMetadata` 及 direct 字段（**成功才提交缓存**）。
- **`_updateSignalStatus(signalId, status, result, signalRow=null)`**（L885-996）：
  1. 等 `_signalMetaWriteChains` pending（delete）；等 `_signalInsertWaits`（若 `!ins || ins.ok!==true` → error log + return）。
  2. `result` 非对象 → `{success:false, message:'Invalid result object'}`。
  3. 基底 metadata：cachedRow 或 SELECT `metadata`（error → error log + return）。
  4. `updateData={executed: status==='executed'}`；`newMetadata={...currentMetadata}`；
     - `if (result.message) newMetadata.execution_reason = result.message`；`if (result.reason) newMetadata.execution_reason = result.reason`（**reason 覆盖 message**）；`if (result.error) newMetadata.execution_error = result.error`；
     - `newMetadata.executed_at = new Date().toISOString()`（**墙钟**；回测 JS 同样墙钟）；`newMetadata.execution_status = status`；
     - `if (result && (result.trade || result.success !== undefined)) newMetadata.tradeResult = { success: result.success ?? false, tradeId: result.tradeId || null, reason: result.reason || null, trade: (result.trade && typeof object) ? { id: result.trade.id||null, tokenSymbol: result.trade.tokenSymbol||'UNKNOWN', tradeDirection: result.trade.tradeDirection||'unknown', inputAmount: result.trade.inputAmount||'0', outputAmount: result.trade.outputAmount||'0', unitPrice: result.trade.unitPrice||'0', success: result.trade.success ?? false } : null }`。
  5. UPDATE；error → error log + `_signalRowCache.delete` + return；成功：
     - `baseRow = signalRow || cachedRow || null`；`composedSignal = baseRow ? {...baseRow, metadata:newMetadata, executed:updateData.executed} : null`；
     - `await _sendSignalNotificationWithFilter(signalId, newMetadata, composedSignal)`；
     - `_signalRowCache.delete(signalId)`（终态后不再有本进程写点）。
- **`_sendSignalNotificationWithFilter`**（L1009-1084）：`mode===BACKTEST` return；`!eventRecordingConfig.enabled` return；无 composedSignal → SELECT *（失败 warn return）；`isExecuted = signal.executed===true`；`onlyExecuted && !isExecuted` → return；`action==='buy'` → `_shouldSendBuyNotification(signal,isExecuted)`；`action==='sell'` 且 `sellSignals==='none'` → return；`experimentInfo={id: experimentId, mode, name: experiment?.experimentName || experiment?.config?.name || null, blockchain: blockchain==='all' ? 'bsc' : (blockchain || experiment?.blockchain || 'bsc')}`；`await _eventService.createEvent(signal, experimentInfo)`；catch warn「发送信号通知失败」。
- **`_shouldSendBuyNotification`**：tokenAddress lower（空→false）；state 从 `_tokenBuyNotificationState` 或 init（`{buySignalCount:0}` 并 set）；`state.buySignalCount >= 50` → false；`state.buySignalCount++`；`eventRecordingConfig.buySignalIndices.has(count)`。
- **`_parseSignalIndices`**：非字符串/空 → `new Set([1,3])`；按 `/` split → `parseInt(trim,10)` → filter `!isNaN && >0`；空集 → `new Set([1,3])`。
- **`_updateExperimentStatus(status)`**（L1648-1677）：`updateData={status, updated_at: ISO now}`；`status==='running'` → `started_at=ISO now; stopped_at=null`（显式 null）；`status ∈ {'stopped','completed','error'}` → `stopped_at=ISO now`（**回放内部 `failed` 不写 stopped_at；`wss_down`/`initializing` 不写**）；UPDATE experiments eq id；error log。**启动失败不走本方法**：main.js catch 调 `ExperimentFactory.updateStatus(id,'failed')` → `updateData={status:'failed'}` + `stopped_at=new Date().toISOString()` 两次（第二次覆盖），无 `updated_at`；`initializing` → 仅 `{status:'initializing'}`（无 Date 调用）。
- **`_calculateAndSaveStats()`**：`!statsEnabled` return；`statsService = new ExperimentStatsService()`；`stats = await calculateExperimentStats(expId)`；UPDATE experiments `.update({stats})`；error throw `保存统计数据失败: …`；info；catch error log「计算统计数据失败」。`ExperimentStatsService` 算法/FIFO/输出形状属 M2 配套 spec（`richer-backtest/tick-cache-writebuffer-stats.md` §4）；M5 只负责实时定时调用与 `experiments.stats` 写回耦合（`statsConfig.interval/enabled`）。
- **`_checkAndCalculateStats()`**：`!statsEnabled || !statsInterval` return；`now=Date.now()`；`!lastStatsTime || now - lastStatsTime >= interval` → `await _calculateAndSaveStats(); _lastStatsTime=now`。
- **`_checkAndCalculateStatsForBacktest(virtualTime)`**：同款以 virtualTime 判（M2 用）。
- **`_createPortfolioSnapshot()`**（L1600-1640）：portfolio 无 → return；`portfolio_snapshots` insert `{experiment_id, snapshot_time: ISO, total_value: String(portfolio.totalValue||0), total_value_change:'0', total_value_change_percent:'0', cash_balance: String(portfolio.cashBalance||portfolio.availableBalance||0), cash_native_balance: 同, total_portfolio_value_native: String(portfolio.totalValue||0), token_positions:'[]', positions_count: positions?.size ?? 0, metadata: JSON.stringify({loop_count:_loopCount, availableBalance: String(portfolio.availableBalance||0), totalInvested: String(portfolio.totalInvested||0), totalPnL: String(portfolio.totalPnL||0), timestamp: ISO})}`；error log「创建投资组合快照失败」；成功 info。
- **`getMetrics()`**（Abstract L1558-1585）：`{engine:{id,name,mode,status,loopCount,blockchain}, portfolio: portfolio ? {totalValue, availableBalance, totalInvested, totalPnL, totalPnLPercentage, positionCount: positions.size} : null, summary: _roundSummary ? {totalSignals,buySignals,sellSignals,executedTrades} : null}`（⚠ PM 无 `availableBalance/totalInvested/totalPnL/totalPnLPercentage` 字段；RoundSummary 无四统计字段 → JS 实际 undefined，JSON 序列化省略）。
- **`_buildPortfolioSummary()`**（L1729-1757）：`{totalValue, cashBalance: portfolio.cashBalance || portfolio.availableBalance || 0, availableBalance: 同 cashBalance, totalInvested: portfolio.totalInvested||0, totalPnL: portfolio.totalPnL||0, totalPnLPercentage: portfolio.totalPnLPercentage||0, positionCount: positions.size, positions: [{tokenAddress, symbol:p.symbol, amount, averagePurchasePrice:p.averagePurchasePrice, currentPrice, value, pnl, pnlPercentage}]}`（⚠ PM position 无 symbol/averagePurchasePrice/pnl/pnlPercentage → undefined）。
- **`_getHolding(addr)`**：`portfolio.positions.get(addr.toLowerCase()) || null`（PM 键小写）。
- **`_getAllHoldings()`**：`Array.from(portfolio.positions.values())`（**Map 插入序**，M2 已锁）。
- **`_getNativeCurrency()`**：`BlockchainConfig.getNativeToken(blockchain)?.symbol || 'BNB'`。
- **`getStatus()`**：`_status`。

### 5.7 信号写入/队列失败语义精确表（N10；哪些吞、哪些影响终态）

| 场景 | 行为/重试 | 后续影响 |
|---|---|---|
| `_enqueueSignalInsert` 首次 `tradeSignal.save()` 失败 | error log「信号行异步落库失败（150ms 后重试一次）」→ `TimerScheduler.setTimeout(150ms)` 后重试一次 | 首次失败不抛 |
| `_enqueueSignalInsert` 第二次仍失败 | error log `SignalRowLost`（不 throw）；promise resolve `{ok:false,error}` | `_signalInsertWaits` 保留结果（cleanup 删表）；signal 行不存在 |
| `_updateSignalMetadata` 等 insert 结果 `!ok` | warn「信号行未落库，跳过元数据更新」；不发 UPDATE | 元数据丢失；不抛 |
| `_updateSignalStatus` 等 insert 结果 `!ok` | error log「信号行未落库，终态更新跳过」；return（不发 UPDATE） | 无终态行（行本就不存在）；不抛 |
| `_updateSignalMetadata` SELECT metadata 失败 | error log「获取信号数据失败」；return | 本次元数据丢失；不抛 |
| `_updateSignalMetadata` UPDATE 失败 | error log「更新信号元数据失败」；`_signalRowCache.delete(signalId)`；return | 元数据丢失；缓存失效（下次 SELECT 兜底）；不抛 |
| `_queueSignalMetadataWrite` 链内失败 | 吞异常 + warn「更新信号元数据失败」；链继续（`prev.then(run,run)`） | 不阻断下单/终态；`_updateSignalStatus` 入口仍 `await` 链尾（已吞） |
| `_updateSignalStatus` SELECT metadata 失败 | error log「获取信号数据失败」；return | 终态写丢失；不抛 |
| `_updateSignalStatus` UPDATE 失败 | error log「更新信号状态失败」；`_signalRowCache.delete(signalId)`；return（**不发送通知**） | 终态丢；trade 已执行；不抛 |
| `_errorService`/通知失败（`_sendSignalNotificationWithFilter` catch） | warn「发送信号通知失败」 | 不影响信号/交易 |
| `_compileUpdate`? 无；`_waitSignalRowReadyForTrade` 收到 `!ok` | error log `SignalRowLost`（trade 行 FK 将失败，交易按成功收口） | live `trade.save()` 可能 FK 失败 → `_liveSaveTradeRow` |
| live `_liveSaveTradeRow` 失败 | error log `[LIVE_TRADE_ROW_LOST]`（含后果提示），返回 null，不抛 | **链上已成交按成功收口**（成功分支照常卡账本/轮账本/清连败）；DB trade 行缺失需人工按 txHash 补（quirk，§1 已列） |
| `_queueTokenStatusWrite` 失败 | catch error log「更新代币状态失败」；不抛；链继续（`prev.then(run,run)`） | `experiment_tokens.status` 可能滞后；不影响内存状态 |
| `_updateExperimentStatus` 失败 | error log「更新实验状态失败」；不抛 | DB status 可能滞后 |
| `_createPortfolioSnapshot` 失败 | error log「创建投资组合快照失败」；不抛 | 丢一行快照 |
| `_updateSignalMetadata` 缓存提交 | 仅 UPDATE 成功才提交；失败 delete（绝不以缓存遮蔽落库失败） | 下次读回退 SELECT |
| `_signalRowCache` 容量 | FIFO ≥1024 删最早 | 淘汰后回退 SELECT，语义不变 |
| `_registerSignalRow` 非对象 row | no-op | — |

---

## 6. 卖腿评估、过滤门、确认窗、硬出口与驱动

### 6.1 卖出过滤门层引擎入口（`_initFactorSellFilter` / `_factorSellFilterEvaluate` / `_persistFactorSellFilterSignal` / `_sellDebounceTypeKey`）

M3 权威见 `tpa-sell-gate.md` §3.3-§3.7；本节锁 M5 接线与副作用：
- 初始化 `_initFactorSellFilter(rawCfg)`（§3.3）：`_factorSellFilterCfg`；`rawCfg==null` 早退；非法 throw；随后 `assertSellPointTypesValid`；日志。
- **`_factorSellFilterEvaluate(token, strategy, factors, nowTs)`**（Abstract L2932-2984）：
  - `_detectionLeg = !!(strategy && strategy.sellKind === 'detection')`；`if (!_factorSellFilterCfg && !_detectionLeg) return {blocked:false, rule:null, info:null}`（**唯一 3 键形状**；检测腿恒过通过门，T298 事故修复）。
  - `res = judgeSellGateLayer(_factorSellFilterCfg, factors, strategy, _sellPointTypeActiveById, _sellPointTypePolicyById)`（**恒 5 键** `{blocked, rule, info, pointType, gateLayer}`；M3 §3.4.5）。
  - `!res.blocked`：若 `_factorSellFilterLogSeen` 有 `${token}|${strategy.id}` → delete；return res（放行零日志零落行）。
  - `blocked`：`key = token?.token + '|' + strategy?.id`；若 `_logSeen.get(key) === res.rule` → 直接返回 res（**日志与落行同 key+rule 去重**；不同 rule 重新落行）；否则 set，打 info 日志（weak_zhuang 通过门行专用文案：`🛡 弱庄检测腿未通过通过门（weak_zhuang）| … 腿=… | ${_wzRow.value}——未检出弱庄 / 已变热=拦截留痕持有`；其它过滤门：`🛡 因子卖出过滤拦截（rule）| … | pp=… sinceLastFamousBigBuySec=… recentFamousSellBnb=… sinceLastSmartBigBuySec=… recentSmartSellBnb=… ${recoveryLine}`）；`try { _persistFactorSellFilterSignal(...).catch(warn) } catch (warn)`（fire-and-forget）。
  - 返回 `res`（含 `pointType/gateLayer`；若 res 无则无）。
  - ⚠ 约束（单测锁）：放行路径**不加日志**；**不得调用 `this` 其它方法**或 `logger.error`（裸对象调用）；`logger` 只需 info/warn。
- `_persistFactorSellFilterSignal`（Abstract L2993-3026）：`reason = '因子卖出过滤拦截（' + res.rule + '）'`；`stallCtx = isStallSellLeg(strategy) ? stallTriggerContext(factors, strategy) : null`；`TradeSignal({experimentId, tokenAddress: token?.token, tokenSymbol: token?.symbol || null, chain:'bsc', signalType:'SELL', action:'sell', confidence:0, reason:'🛡 ' + reason, metadata:{execution_status:'blocked', execution_reason: reason, factorSellFilter: res.info, strategyId: strategy?.id || null, strategyName: strategy?.name || null, price: factors?.currentPrice ?? null, currentPrice: factors?.currentPrice ?? null, profitPercent: factors?.profitPercent ?? null, ...(stallCtx ? {stallClose: stallCtx} : {}), ...(res.pointType ? {sellPointType: res.pointType} : {}), ...(res.gateLayer ? {sellGateLayer: res.gateLayer} : {})}, executed:false, createdAt: new Date(Number.isFinite(nowTs) ? nowTs : Date.now())})`；`await sig.save()`。
- `_sellDebounceTypeKey(factors, fsf, strategy)`（L2924-2930）：`!strategy || !strategy.sellDebounceByType` → null；`fsf && fsf.pointType && typeof fsf.pointType.type==='string'` → 该 type；否则 `classifySellPointType(factors||{}, {activeById: this._sellPointTypeActiveById})` → `pt ? pt.type : null`。
- **卖点分类/policy**：`classifySellPointType`（M3 spec §2.2/§2.7：7 类型 `market_maker_loss`/`mega_cap`/`ultra_cap`/`high_cap`/`mid_cap`/`low_cap`/`normal`；当前全部 active；实验 `config.sellPointTypes.active` 覆盖 → `_sellPointTypeActiveById`；`config.sellPointTypes.policy` 覆盖 → `_sellPointTypePolicyById`）；停用类型回落后续类型=门控杠杆；`sellGateLayer` 恒算 7 门（`weak_zhuang` 通过门 + `famous_hold`/`smart_hold`/`machine_hold`/`recovery_hold`/`stall_quiet_hold`/`activity_hold` 过滤门；policy 维度 `famousHold/smartHold/machineHold/recoveryHold/stallQuietHold/activityHold/spikeExempt`）。

### 6.2 `_evaluateSellPath(tokenAddress, factors, tick)`（FourMeme L4208-4250）

1. `_manualSellLocks.has(tokenAddress)` → return `{success:false, reason:'手动卖出锁定中（停止卖出）'}`（入口即拒，不 touch 去抖器；防 pending 积累解锁即 fire）。
2. `token = _tokenPool.getToken(tokenAddress,'bsc')`；`!token || token.status !== 'bought'` → `{success:false, reason:'非持有状态'}`。
3. `_sellingTokens.has(tokenAddress)` → `{success:false, reason:'卖出执行中'}`。
4. `_isLive && _externalManagedTokens.has(lower)` → `{success:false, reason:'外盘回撤策略接管中（原自动卖腿抑制）'}`。
5. `strategy = strategyEngine.evaluate(factors, tokenAddress, Date.now(), token, 'sell')`（`actionFilter='sell'`；无排除集）；无 → `_sellConfirmDebouncer.clear(tokenAddress)`；return `{success:false, reason:'无触发卖出策略'}`。
6. `fsf = _factorSellFilterEvaluate(token, strategy, factors, Date.now())`；`fsf.blocked` → `_sellConfirmDebouncer.clear(tokenAddress)`；`_startSellLegCooldown(token, strategy, Date.now())`（若 `strategy.cooldownSec != null` → `_tokenPool.touchStrategyCooldown(token.token, token.chain, strategy.id, now)` 只写钟不计次；T265：「被拦=一次已发出的卖信号」）；return `{success:false, reason:'因子卖出过滤拦截（'+fsf.rule+'）'}`。
7. `sd = resolveSellLegDebounce(strategy, _sellDebounceTypeKey(factors, fsf, strategy))`（M1 core spec；非法 throw 不兜底）；`sd.immediate` → `_sellConfirmDebouncer.clear(tokenAddress)`；return `_emitSellSignal(token, strategy, factors, tick, fsf, sellDebounceBypassTrace())`（`{mode:'bypass'}`）。
8. 否则：`_sellConfirmDebouncer.touch(tokenAddress, tick, sd.typeKey ? {...sd.params, typeKey:sd.typeKey} : sd.params)`；return `{success:false, reason:'卖出确认去抖中'}`。
- **注意 tick=null 路径（扫描/断流/burst/premise 时限）**：确认窗腿 real 模式 `touch` 仍会建 pending（real 用 `Date.now()` 起算；`tick=null` 不计证据），`maxWait`/`debounce` timer 到点后 onFire；旁路腿立即卖（`_emitSellSignal(..., tick=null)`）；virtual 模式 `touch` 在 `tick==null` 时 **no-op**（M1 core spec §7.2）。
- 冷却语义（全局）：`cooldownSec` 自卖出信号**发出**后起算；成交/被过滤门拦截/去抖确认前被拦均算发出（`touchStrategyCooldown` 只写钟）；冷却中 `StrategyEngine.evaluate` 跳过该腿（策略层资格过滤，M1）；被拦的高优先级腿不再挡硬止损。`maxExecutions` 仍只数成交（`recordStrategyExecution`）。

### 6.3 `_startSellLegCooldown` / 卖确认窗 fire

- `_startSellLegCooldown(token, strategy, now)`（L4262）：`!strategy || strategy.cooldownSec == null` no-op；`_tokenPool.touchStrategyCooldown(token.token, token.chain, strategy.id, now)`。
- `_onSellDebounceFire(tokenAddress, tick, fireTs, info=null)`（L4273-4283）：`factors = FA.buildFactorMap(tokenAddress, Date.now())`（**必须墙钟 Date.now**：断流期时间因子不能冻结在末 tick）；`!factors` return；`token = getToken`；`!token || status!=='bought'` return；`_buyingTokens.has` return；`_reconfirmAndSell(token, factors, info).catch(error 'SellEval')`。
- `_reconfirmAndSell(token, factors, fireInfo=null)`（L4286-4308）：`_sellingTokens.has` → `{success:false, reason:'卖出执行中'}`；external managed → 拒绝；`now=Date.now()`；`strategy = strategyEngine.evaluate(factors, tokenAddress, now, token, 'sell')`；无 → `{success:false, reason:'条件恢复，不卖'}`；`fsf = _factorSellFilterEvaluate(token, strategy, factors, now)`；`fsf.blocked` → `_startSellLegCooldown(token, strategy, now)` + return `{success:false, reason:'因子卖出过滤拦截（'+rule+'）'}`；`trace = fireInfo ? sellDebounceFireTrace(fireInfo, now) : null`（M1 core spec §5.3：`{mode:'window', debounceMs, minTicks, maxWaitMs, waitMs: Math.max(0, Math.round(now-startTs)), ticks, type?(若 typeKey), forced?(若 true)}`；`now`=fire 时刻墙钟）；`return _emitSellSignal(token, strategy, factors, null, fsf, trace)`。
- **确认窗语义（M1 core spec §7 + 引擎消费）**：首真起计不重置；后续 tick 仅凑证据；`seenKeys` 去重（`txHash||tx_hash` + `:` + `logIndex??log_index`；无键 tick 按独立证据）；`tick=null` 非证据；real：debounce timer 到点 `_tryFire(now,false)`（timeOk && ticksOk 才 fire；否则待后续 touch 补 fire 或 maxTimer）；`maxTimer` 仅 `minTicks>0 && maxWaitMs>0` 武装 → `_fire(...,true)`（forced=true，**到点强制走 fire 路径，onFire 仍重读因子重评，条件翻假依旧不卖**）；`_fire` 清两 timer、delete pending、stats.fired++/forceFired++、回调 `(tokenAddress, tick, now, info)`；`info={startTs, ticksSeen, debounceMs, minTicks, maxWaitMs, forced, typeKey}`。
- **按类型覆盖**：`sellDebounce.byType` 在腿装载后归一为 `strategy.sellDebounceByType`（M1 strategy spec）；`resolveSellLegDebounce(strategy, typeKey)`：若 `typeKey` 存在且有该类型有效三键（`debounceMs` finite >0、`minTicks` finite ≥0、`maxWaitMs` finite ≥0）→ 覆盖三键 + `typeKey`；否则基础 `strategy.sellDebounce` 三键 + `typeKey:null`；`bypassDebounce===true` → `immediate:true, params:null, typeKey:null`；都不满足 → throw。`typeKey` 随 touch entry 固化（窗口内不改门）；fire metadata `sellDebounce.type` 仅覆盖生效时出现。
- **零证据不盲卖**：`minTicks>0` 时断流票窗内零 tick → 证据不足不 fire；`maxWaitMs` 到点强制 fire 后 onFire 重读因子，条件仍真才卖；断流票通常由断流止损腿（bypass）接管（§6.4）。
- **maxWait 缺省 60s** 来自主包腿配置（引擎无缺省；构造占位 120000 仅供中性）。

### 6.4 `_emitSellSignal(token, strategy, factors, tick, sellGate=null, debounce=null)`（L4321-4488）

1. `_sellingTokens.has(tokenAddress)` → `{success:false, reason:'卖出执行中'}`（无 add，防重入）。
2. **停止卖出锁（唯一卖执行漏斗拦截点）**：`_manualSellLocks.has(tokenAddress)` → warn `ManualSellLock`「🔒 停止卖出拦截…自动卖出被阻断…」；return `{success:false, reason:'手动卖出锁定中（停止卖出）'}`（手动队列卖直调 `_executeSell` 不拦）。
3. **外盘接管闸**：`_isLive && _externalManagedTokens.has(lower) && strategy?.id !== 'externalTrailingExit'` → return `{success:false, reason:'外盘回撤策略接管中（原自动卖腿抑制）'}`。
4. **live 卖出冷却**：`cooldownUntil = _sellCooldownUntil.get(tokenAddress)`；`cooldownUntil && Date.now() < cooldownUntil` → return `{success:false, reason:'卖出冷却中'}`。
5. `_sellingTokens.add(tokenAddress)`；`latencyTrace.begin(addr,'sell',{at:Date.now(), platform})`；`if (_isLive) _prefetchLiveNonce()`；try：
   6. info `SellEval`（`触发卖出策略: name（tick? '' : '（去抖确认后）'） | profitPercent=…% holdDuration=…s drawdown=…%`）。
   7. `latestPrice = factors.currentPrice || 0`；`!(latestPrice > 0)` → return `{success:false, reason:'无有效价格'}`。
   8. `holding = _getHolding(tokenAddress)`；`buyPrice = holding?.averagePurchasePrice || token.buyPrice || null`（⚠ PM 持仓无 `averagePurchasePrice` 字段 → 恒回落 `token.buyPrice`=最后买入价，与 M2 同；Rust 必须复刻）。
   9. **卡牌 sizing**：`cardTrade=null; sellPct=1;` 若 `_cardsEnabled && strategy.cards != null`：`tokenCards = _tokenCards.get(tokenAddress) || 0`；若 >0：`soldN = strategy.cards==='all' ? tokenCards : Math.min(strategy.cards, tokenCards)`；`sellPct = soldN >= tokenCards ? 1 : soldN / tokenCards`；`cardTrade = {cards:soldN, before:tokenCards, after:tokenCards - soldN}`。机制关/腿无 cards/无卡 → 全清 `sellPct=1`。`sellPercentage` 已退役（旧字段被 loadStrategies fail-fast）。
   10. **信号对象**：
       ```js
       const signal = {
         action:'sell', symbol: token.symbol, tokenAddress: token.token, chain: token.chain || 'bsc',
         price: latestPrice, confidence: 80, reason: strategy.name,
         strategyId: strategy.id, strategyName: strategy.name,
         buyPrice, profitPercent: buyPrice && latestPrice ? ((latestPrice - buyPrice) / buyPrice * 100) : null,
         holdDuration: token.buyTime ? ((Date.now() - token.buyTime) / 1000) : null,
         sellPercentage: sellPct, cardTrade,
         factors: { trendFactors: buildFactorValuesForTimeSeries(factors) },
         metadata: {
           ...(isStallSellLeg(strategy) ? { stallClose: stallTriggerContext(factors, strategy) } : {}),
           ...(sellGate && sellGate.gateLayer ? { sellPointType: sellGate.pointType, sellGateLayer: sellGate.gateLayer } : {}),
           ...(debounce ? { sellDebounce: debounce } : {}),
           ...(strategy && strategy.emitMetadata ? strategy.emitMetadata : {}),
         },
         timestamp: new Date(),
       };
       ```
       - 硬出口不传 sellGate/debounce → metadata 无 `sellPointType/sellGateLayer/sellDebounce`；`externalTrailingExit` 用 `strategy.emitMetadata = {externalMarket:{...}}`。
       - `holdDuration` 用 `token.buyTime`（最后一次买入墙钟时间），不是 `factors.holdDuration`；`profitPercent` 基于买价（最后买入价）。
   11. `latencyTrace.mark gateEndAt`；`result = await this.processSignal(signal)`（无 existingSignalId → 此方法内落 signal 行 + 执行）；`processSignalEndAt`。
   12. **成功分支（`result && result.success`）**：`_ltOutcome='executed'`；`_tokenPool.recordStrategyExecution(token.token, token.chain, strategy.id)`（时间戳缺省 Date.now）；`_sellConfirmDebouncer.clear(tokenAddress)`；`if (EP.isPremiseFailLeg(strategy)) _revertPremiseRound(token, Date.now())`（§4.4）；`_exitKind = classifyExitKind(strategy)`（M3 stall-sell-leg spec：按 condition 子串签名 `stall`/`downtrend`/`weak_zhuang`/`mm_exit`/`other`；无 condition 的硬出口等价 strategy → `other`；`noBuyExit` id → `mm_exit`）；`FA.markLastExitKind(tokenAddress, _exitKind, signal.timestamp ms)`；若 `_exitKind==='stall'`：`_wzHit = !!(sellGate && sellGate.gateLayer && Array.isArray(rows) && rows.some(r => r.id==='weak_zhuang' && r.hit===true))` → `FA.markLastExitWeakZhuang(tokenAddress, _wzHit)`；
       - **累亏闩锁记账**：`_pct = Number(signal.profitPercent)`；若非有限且 `latestPrice>0 && token.buyPrice>0` → 现算 `(latestPrice-token.buyPrice)/token.buyPrice*100`；若有限：`_pct = _pct * (signal.sellPercentage ?? 1)`；`_cum = (_cumLossTotals.get(addr) || 0) + _pct`；写回；若 `_cumLossLockPct != null && _cum <= _cumLossLockPct` → info `[cumLossLock]`（实际禁买由 `_runBuyEvaluation` 早退门）；
       - `if (strategy.lockTokenAfterSell)` → `_tokenLocks.add(tokenAddress)` + info `[stopLossLock]`；
       - return `{success:true}`。
   13. 失败：return `{success:false, reason: result?.reason || result?.message || '卖出执行失败'}`。
- **finally**：`_sellingTokens.delete`；latency finish；若 signalId 非空 → `_queueSignalMetadataWrite(signalId,{latencyTrace})` 日志 LatencyTrace（异常吞）。
- **阻断留痕**：在 `_emitSellSignal` 前置 guard（selling/manual lock/external/cooldown）被拦的**不写 signal 行**（只日志/返回）；只有正常进入 `processSignal` 成功/save 后才落行；被卖过滤门拦截的行由 `_persistFactorSellFilterSignal` 单独落（§6.1）。
- **卡账本写回**：虚拟/实盘成交成功时在 `_executeSell`（§7）更新 `_tokenCards`（`signal.cardTrade` after；无 cardTrade 且 fullyClosed → delete）。

### 6.5 硬出口/止损/毕业/外盘/手工 清单（策略构造形状与留痕）

| 出口/腿 | 触发与构造 | strategy id/name（关键字段） | 留痕 / 门与去抖 |
|---|---|---|---|
| **cheat 清仓联动** `_cheatExitPosition(addr, why, nowMs=Date.now())`（Abstract L3049-3068） | selling/buying 中跳过；token 必须 bought；`factors=FA.buildFactorMap(addr, nowMs)`；null 跳过；warning 日志；`await _emitSellSignal(token, strategy, factors, null)` | `{id:'cheatExit', name:'作弊盘门全清('+why+')', action:'sell', sellPercentage:1, cards:'all', bypassDebounce:true, priority:0, lockTokenAfterSell:false, maxExecutions:null, cumulativeLossLockPct:null}` | 无 sellGate/debounce（硬出口） |
| **毕业事件全清** `_emitGraduationSell(token, info)`（L6290-6306；三挂点见 §6.7） | `_graduationSoldTokens.has` return（幂等）；`factors=buildFactorMap(addr, Date.now())`；null return；info 日志；`await _emitSellSignal(token, strategy, factors, null)`；成功 add 幂等集 | `{id:'graduationSell', name:'毕业事件全清', action:'sell', sellPercentage:1, cards:'all', bypassDebounce:true, priority:0, lockTokenAfterSell:false, maxExecutions:null, cumulativeLossLockPct:null}` | 无 gate/debounce；信号 metadata 无 stallClose（除非 strategy 签名） |
| **burst 承接冷盘** `_scanBurstCooldown`（L3722-3743）/ `_emitBurstCooldownSell`（L3746-3761） | 1s interval；遍历持仓跳过 selling/buying/非 bought/externalManaged；`view=FA.getBurstCooldownView(addr,cfg)`（null skip）；`verdict=evaluateBurstCooldown(view, Date.now(), cfg)`（M3 spec：w1 / w2-final / w2-fast / release）；release → `FA.clearBurstCooldown(addr)`；否则 `factors=buildFactorMap(addr, Date.now())`（null continue）；`await _emitBurstCooldownSell(token,factors,verdict)` | `{id:'burstCooldown', name:'burst承接冷盘('+批描述+')', action:'sell', sellPercentage:1, cards:'all', bypassDebounce:true, priority:0, lockTokenAfterSell:false, maxExecutions:null, cumulativeLossLockPct:null, burstCooldownInfo:{...verdict.info, reason:verdict.reason}}` | 无 gate/debounce；`burstCooldownInfo` 仅挂 strategy 对象（`_emitSellSignal` 不透传该字段，仅日志打印；quirk 已闭合：§17.1 OQ-M5-8，Rust 默认逐位复刻） |
| **首块清仓** `_firstBlockExitStrategy`（Abstract L3318-3324）/ `_emitFirstBlockExitSell`（L3775-3781） | `_firstBlockExitHit`（§5.1）；tick 持仓路径第 1；命中即 emit | `{id:'firstBlockExit', name:'首块买入钱包清仓离场', ...common}` | 无 gate/debounce；日志 `FirstBlockExit` |
| **无新买盘** `_noBuyExitStrategy`（L3351-3361）/ `_emitNoBuyExitSell`（L3787-3792） | `_noBuyExitHit`；第 2 | `{id:'noBuyExit', name:'做市币无新买盘离场('+desc+')', ...common}` | 无；`classifyExitKind` 特例 `noBuyExit`→`mm_exit` |
| **早期砸盘无承接** `_slamNoCoverExitStrategy`（L3383-3392）/ `_emitSlamNoCoverExitSell`（L3797-3803） | `_slamNoCoverExitHit`；第 3 | `{id:'slamNoCoverExit', name:'早期做市单块砸盘无承接离场('+desc+')', ...common}` | 无 |
| **成交后对倒洗盘** `_postFillWashExitStrategy`（L3423-3433）/ `_emitPostFillWashExitSell`（L3808-3813） | `_postFillWashExitHit`；第 4 | `{id:'postFillWashExit', name:'做市币对倒洗盘离场('+desc+')', ...common}` | 无 |
| **早期原数对倒波** `_postFillRtWaveExitStrategy`（L3469-3479）/ `_emitPostFillRtWaveExitSell`（L3818-3823） | `_postFillRtWaveExitHit`；第 5 | `{id:'postFillRtWaveExit', name:'做市币早期原数对倒离场('+desc+')', ...common}` | 无；`nowMs` 参数 |
| **引擎级止损双腿** `_stopLossHit`（L3528-3540）/ `_emitStopLossSell`（L3547-3560） | 配置 stopLoss 段；tick 路径第 6 + 持仓扫描；`common` 同上；price: `{id:'stopLossPrice', name:'止损-价格跌破成本线('+pct+'%)'}`；time: `{id:'stopLossTime', name:'止损-持有超时仍亏损('+min+'min)'}` | 见左 | 无 gate/debounce；日志 `StopLoss`（含 `| 持仓扫描触发(断流兜底)` 当 tick=null） |
| **外部回撤止盈** `_triggerExternalTrailingExitSell`（L5873-5948） | §6.9；`_emitSellSignal(token, strategy, factors, null, null, null)`；成功 disarm | `{id:'externalTrailingExit', name:'外盘回撤止盈全清（峰值下跌'+dd+'%）', action:'sell', cards:'all', sellPercentage:1, bypassDebounce:true, priority:0, lockTokenAfterSell:false, maxExecutions:null, cumulativeLossLockPct:null, emitMetadata:{externalMarket:{pair, quoteToken, platform, peakPriceBnb, triggerPriceBnb, drawdownPct, thresholdPct, source:'ankr_wss', eventKind, txHash, blockNumber, logIndex}}}` | metadata 透传 `externalMarket`（`_emitSellSignal` 展开 emitMetadata；`processSignal` 再透传到 trade metadata）；无 gate/debounce |
| **前提失效离场** | **不是硬出口**：FA 因子 `entryPremiseFailed=1` 触发策略包普通卖腿 `premiseFailExit`（`condition: entryPremiseFailed == 1`）经正常卖路径（卖点类型/过滤门/确认窗/落库）；成功时 `EP.isPremiseFailLeg` → `_revertPremiseRound`；无 tick 票由 `_scanPremiseExit`（§4.4）兜底 | 策略包腿 | 正常卖腿留痕；`_premiseFailExitActive=false` 时无扫描 |
| **强下跌趋势门** | 已删（T438 2026-12-21：强度线写入下跌止损卖腿 condition；SPT8 无 `strongDowntrend` 维度）；引擎无对应硬出口 | — | — |
| **手工交易** | §8.4；`_executeManualBuy/_executeManualSell` 直调 `_executeBuy/_executeSell`；绕过自动买腿/卖过滤门/确认窗/策略冷却；仍受 `_manualSellLocks`? 手动卖不拦（队列消费）、`_sellingTokens`/`_buyingTokens` 互斥；手工买不受 `_manualBuyLocks` 阻断（手动意志最高） | signal strategyId=null/strategyName='手工交易' | metadata `isManualTrade/manualRequestId/cards/price`；不写 pointType（买）、不写 sellGate/sellDebounce |
| **回放结束强平** | 仅 Backtest（M2 spec §4.4） | `force_sell` | — |
| **cheat 拉黑+清仓联动** | 旧 Jev 门（不迁）；v2 因子代无拉黑态（`_cheatGateFactorEvaluate` 不落拉黑/不清仓）；Rust 不迁移该 Jev 行为 | — | — |

**五个 T412 硬出口开关**：`_sellHardExitsEnabled === false` 时 `_firstBlockExitHit`/`_noBuyExitHit`/`_slamNoCoverExitHit`/`_postFillWashExitHit`/`_postFillRtWaveExitHit` 均立即 return null（代码实际 5 个都检查；启动日志只列 3 个文案——quirk）。`cheatExit`/`burstCooldown`/`graduationSell`/`externalTrailingExit`/`stopLoss` 不受该开关。

**`_firstBlockExitHit` 精确判据**（Abstract L3298-3315）：
- `_sellHardExitsEnabled === false` → null；
- `!factors || factors.boughtByPointType !== 'market_maker_regular_pit'` → null（**仅普通做市币**）；
- `hit = FA.getFirstBlockBuyerExit(addr)`；`!hit` → null；
- `dt = FA.FIRST_BLOCK_BUYER_EXIT_DOWNTREND`；`downTrend = finite(factors.fallLegSec) && fallLegSec >= dt.minLegSec && finite(fallLegDepthPct) && fallLegDepthPct >= dt.minDepthPct && finite(chg3Pct) && chg3Pct < dt.maxChg3Pct`；
- `!downTrend` → `FA.clearFirstBlockBuyerExit(addr)`；return null（清陈旧锁存）；否则 return hit（`{atMs, wallet}`→ 日志用 wallet）。
- 依赖常量由 FA 单一真相源（M1 spec）；不得在引擎硬编码。

**`_noBuyExitHit` 精确判据**（L3332-3348）：
- 开关；`!factors || !isMarketMakerBuyType(factors.boughtByPointType)` → null；
- `!Number.isFinite(nowMs)` → null；
- `premise = FA.getEntryPremise(addr)`；`premise && !premise.confirmed` → null（待确认早买仓位交 premise 机制）；
- `{MM_NO_BUY_EXIT} = FA`；`st = FA.getPostFillBuyStats(addr)`；`!st || !Number.isFinite(st.anchorMs)` → null；
- `elapsedMs = nowMs - st.anchorMs`；`!(elapsedMs >= minWaitMs && elapsedMs <= windowMs)` → null（闭区间）；
- `!(st.cumBuyBnb < maxBuyBnb)` → null；return `{elapsedMs, cumBuyBnb, anchorMs}`。
- 常量：`MM_NO_BUY_EXIT = {minWaitMs:5000, windowMs:8000, maxBuyBnb:0.02}`（T408 改 5s；以 M1 FA 常量为准）。

**`_slamNoCoverExitHit`**（L3371-3380）：开关；`!factors` → null；`types = FA.SLAM_NO_COVER_TYPES`（**B6：实测 10 项**——`mm_early_confirm, market_maker_regular_pit, market_maker_rhythm_pit, market_maker_low_pit, mm_early_sellpoint_block, mm_early_sellpoint_famous, mm_early_sellpoint_peakcap, mm_early_sellpoint_effective_buy, mm_early_absorption_rebound, mm_early_sellpoint`；须数组且 includes `factors.boughtByPointType`；**单一真相源=FA 常量，不得硬编码 3 项**）；`age=factors.tokenAgeSec` 须 finite 且 `age <= FA.SLAM_NO_COVER.maxTokenAgeSec`（30）；return `FA.getSlamNoCoverExit(token, nowMs)`（FA 纯函数/ring 读点；`SLAM_NO_COVER = {maxTokenAgeSec:30, maxPreVolBnb:20, minBlockSellBnb:0.8, minTopSellerBnb:0.3, minDropPct:15, observeMs:2000, maxCoverRatio:0.5, minDustBnb:0.001, ringMaxMs:65000, ringMaxLen:5000}`）。

**`_postFillWashExitHit`**（L3405-3420）：开关；`!factors || !isMarketMakerBuyType(boughtByPointType)`（**B6：做市买入类型全集 13 项**：`market_maker_rhythm_pit, mm_early_organic_momentum, high_momentum_cool_turnover, market_maker_regular_pit, mm_early_confirm, mm_early_sellpoint_block, market_maker_late_pit, mm_early_sellpoint_famous, mm_early_sellpoint_peakcap, mm_early_sellpoint_effective_buy, mm_early_absorption_rebound, mm_early_sellpoint, mm_early_organic_absorption`；单一真相源 `market-maker-types.js`/M3 spec；文件头注释“6 类”陈旧，勿硬编码）→ null；`premise && !premise.confirmed` → null；`st = FA.getPostFillWashStats(addr)`；`!st || !(st.pairCountDelta >= POST_FILL_WASH_EXIT.minPairs)` → null（minPairs=3）；`buyPx = factors.buyPriceBnb`、`curPx=factors.currentPriceBnb` 须 finite >0；`profitPercent` 须 finite；`!(profit < maxProfitPct)`（maxProfitPct=5）→ null；return `{pairCountDelta: st.pairCountDelta, anchorMs: st.anchorMs}`。

**`_postFillRtWaveExitHit`**（L3449-3466）：开关；`!factors || !isMarketMakerBuyType(factors.boughtByPointType)`（同上 13 项集合）→ null；`premise && !premise.confirmed` → null；`!Number.isFinite(nowMs)` → null；`st = FA.getPostFillRtWaveStats(addr, 'default', nowMs)`；`!st || !Number.isFinite(st.anchorMs)` → null；`!(st.rtWaveMax >= POST_FILL_RT_WAVE_EXIT.minCount)`（minCount=4）→ null；`buyPx/curPx` finite >0；`profitPercent` finite；`!(profit < maxProfitPct)`（5）→ null；return `{rtWaveMax: st.rtWaveMax, anchorMs: st.anchorMs}`。

### 6.6 止损双腿 / 持仓兜底扫描 / 断流驱动 / burst 驱动（引擎扫描）

- **止损双腿配置**（§2.3 step 24）：`_stopLossEnabled = !!(timeSec || pricePct)`；`_stopLossHit(factors)`（L3528-3540）：
  - `!_stopLossEnabled` → null；`profit = factors.profitPercent`；`hold = factors.realHoldDuration`（**物理持有秒**，非信号起算 `holdDuration`）；
  - price 臂先判：`_stopLossPricePct != null && finite(profit) && profit <= _stopLossPricePct` → `{kind:'price', profitPercent: profit}`；
  - time 臂：`_stopLossTimeSec != null && finite(hold) && hold > _stopLossTimeSec && finite(profit) && profit <= 0` → `{kind:'time', profitPercent: profit, holdDuration: hold}`（**严格大于**；profit `<=0` 含 0——断流冻结票 0 必须触发，M2 `_test_stop_loss_rules` 已锁）；
  - 双命中 price 优先；缺/非有限 → 不触发；NaN→null。
- **持仓兜底扫描 `_scanHoldingsStopLoss()`**（L3916-3953；interval 见 §2.4）：
  1. 遍历 `_getAllHoldings()`（插入序）：`tokenAddress`；`token = getToken`；`!token || status!=='bought'` continue；`_sellingTokens`/`_buyingTokens` continue；`_isLive && _externalManagedTokens.has(lower)` continue。
  2. `factors = FA.buildFactorMap(tokenAddress, Date.now())`（**墙钟**）；null continue。
  3. 非 live：`st = FA.getTokenState(addr)`；若 `st?.graduated && !_graduationSoldTokens.has(addr)` → `await _emitGraduationSell(token, {fundsBnb: st.lastFundsBnb ?? null})`；`continue`（毕业优先于止损）。
  4. `hit = _stopLossHit(factors)`；命中 → `await _emitStopLossSell(token, factors, hit, null)`；`continue`。
  5. 若 `_sellLegScanEnabled`：`st = FA.getTokenState(addr)`；`lastTickAt = st ? st.lastTickAt : null`；若 `lastTickAt == null || Date.now() - lastTickAt > _sellLegStallMs`（60000）→ `await _evaluateSellPath(tokenAddress, factors, null)`（只评断流票；活跃票由 tick 路径实时评）。
- **断流驱动 `_scanStalledSellLegs()`**（L3837-3858；`_stalledSellLegScanEnabled` 时 1s interval）：
  - `preScanMs = _stalledScanAfterSec * 1000`（缺省 45s）；
  - 遍历持仓（同兜底跳过条件：非 bought/selling/buying/externalManaged）；
  - `st = FA.getTokenState(addr)`；`waterAt = st ? (st.lastSubstantialTickAt ?? st.lastTickAt) : null`（足额水位优先—尘埃 tick 不算流动性证据）；`waterAt == null` continue；`Date.now() - waterAt <= preScanMs` continue（**严格大于才扫**）；
  - `factors = FA.buildFactorMap(addr, Date.now())`；null continue；`await _evaluateSellPath(addr, factors, null)`（tick=null）；
  - 语义：不做断流判据/不直接卖；触发判定全部交给 stall 签名卖腿条件 + 卖过滤门 + bypass/确认窗全链；驱动评估**全部卖腿**（非仅 stall 腿）；`_stalledScanAfterSec` 来自首个 stall 腿 `stalledScanAfterSec` 或 45（T271/主包）。
  - stall 腿签名与条件（M3 stall-sell-leg spec 权威）：条件含 `idleSecSinceLastSubstantialTick`；现行主包用稀疏盘两段式 builder：`(idle >= 55 AND NOT稀疏形状) OR (idle >= 120 AND 稀疏形状)`；稀疏四键 `tradesPerSecSinceLaunch<=0.05 ∧ sinceLaunchTrades<=30 ∧ tradesNetBuyRatioLongWin>=75 ∧ holdersExSybil<=5`，NOT 形状逐键补集带 IS NULL 臂；`idleSecSinceLastSubstantialTick` null/non-finite → `stallTriggerContext` 返回 null（条件比较恒 false fail-closed）；**N2 `stallTriggerContext(factors, leg)` 精确分支**（`stall-sell-leg.js` L189-206）：`hasAlmostTier = !leg || !condText || condText.includes("idleSecSinceLastSubstantialTick >= 90")`；`almost = hasAlmostTier && finite(curVs) && curVs <= 10`；`sparse = !almost && !!condText && condText.includes("idleSecSinceLastSubstantialTick >= 120")（SPARSE_HOLD_TIER_MARKER） && stallSparseShapeHolds(factors) && idleSec >= 120`；返回 `{stalledSec: Math.round(idleSec), tier: almost?'almost':null, effectiveSec: almost?90:(sparse?120:55)}`；Node 探针实测稀疏 idle=125/curVs=50 → `{stalledSec:125, tier:null, effectiveSec:120}`；卖信号 metadata `stallClose`（`isStallSellLeg`）；保命形状 priority 0 / cards:'all' / bypassDebounce:true / 冷却 10s（主包腿配置）。
  - **N3 `classifyExitKind(leg)` 完整分支序**（M3 stall-sell-leg 权威；conditionText 或 condition 字符串）：① 含 `idleSecSinceLastSubstantialTick` → `'stall'`；② 含 `fallLegSecAfterEntry || fallLegSec` 且**不含** `fallLegDepthPct` 且含 `boughtByPointType == '<13 项做市类型之一>'` → `'mm_exit'`（做市形态破位等；优先于 downtrend）；③ 含 `fallLegSecAfterEntry || fallLegSec` → `'downtrend'`；④ 含 `entryWeakZhuangShape` 或（`sellKind==='detection' && passGate==='weak_zhuang'`）→ `'weak_zhuang'`；⑤ `isProfitLockExitCondition(text)` → `'mm_exit'`；⑥ 含任一 `boughtByPointType == '<13 项做市类型>'` 正向前缀 → `'mm_exit'`；⑦ `leg.id === 'noBuyExit'` → `'mm_exit'`；⑧ 其余（含无 condition 的引擎级止损/毕业/cheatExit/externalTrailingExit 等价 strategy）→ `'other'`。探针：noBuyExit→mm_exit；stall→stall；mmShapeBreak（含 fallLegSec）→mm_exit；downtrend→downtrend；stopLossPrice→other。
- **burst 驱动** `_scanBurstCooldown()`（L3722-3743；`_burstCooldown` 非空时 1s interval）：跳过 selling/buying/非 bought/externalManaged；`view = FA.getBurstCooldownView(addr, _burstCooldown)`；null continue；`verdict = evaluateBurstCooldown(view, Date.now(), _burstCooldown)`；null continue；`release` → `FA.clearBurstCooldown(addr)` continue；否则 build factors（null continue）→ `await _emitBurstCooldownSell(token, factors, verdict)`。`evaluateBurstCooldown` 逻辑（M3 burst-cooldown-exit spec §2.3）：`elapsed=now-view.t0Ms`；`<c1` null；`w1Bnb < x1` → sell w1；`elapsed >= c2`：`w2Bnb < x2` → sell w2-final else release；`elapsed >= c1+confSec && w2SoFarBnb < x2 && (lastAbs2Ms===null || now-lastAbs2Ms >= confSec)` → sell w2-fast；否则 null。`locateBurstCrew` 最密 5s 窗平手破除（n → buyBnb → endMs），成员买额、own wallets 排除（live `_ownWalletAddresses`）。

### 6.7 毕业进度与毕业卖

- **毕业进度因子**：由 FA 维护（M1 spec）；flap 资金口径 `graduationProgress = Σ(0.98×buy) − Σ(1.0204×sell) ÷ graduationThresholdBnb`（per-quote 事件 `noteGraduation` 学习值 write-once）；fourmeme 4B 常量/QuoteSet 映射等由 collector/FA；gang 已停用不迁（净额直计/阈值 15）。引擎不计算，只消费 `FA.noteGraduation(info)`（在 `_handleGraduation` 首行）与 factors.graduationProgress（日志/主包腿）。
- **毕业事件 `_handleGraduation(info)`**（L6242-6279）：
  1. `FA.noteGraduation(info)`（无论是否持仓）。
  2. `token = _tokenPool.getToken(info.token,'bsc')`；仅 `token && token.status === 'bought'` 继续。
  3. live：
     - `qty = Number(_getHolding(info.token)?.amount ?? 0)`；
     - gang 平台文案（不迁）或 fourmeme/flap 文案：`_notifyLiveAlert('🎓 持仓代币毕业（需人工处置）', '${symbol} 已毕业（内盘曲线终结，funds=… BNB）。live 持仓 ${qty} 个代币已无法通过内盘卖出（TM2 毕业 revert，引擎不再收到该 token 的 tick）。请尽快到 PancakeSwap 手动处置: ${token}')`；
     - 若 `_externalMarketWatcher && qty > 0`：`_armExternalMarketWatch(info.token, { quoteToken: info.quoteToken || info.quote || null, dexPool: info.dexPool || null, platform: token.platform || (info.quote !== undefined ? 'fourmeme' : null) }).catch(error 'ExternalMarket')`（羊高案：外盘接管+25% 回撤；**不自动内盘卖**）。
  4. 非 live：
     - `_emitGraduationSell(token, info).catch(error 'Graduation')`（fire-and-forget）。
- **`_emitGraduationSell(token, info)`**（L6290-6306）：幂等 `_graduationSoldTokens.has(addr)` return（实测重复派发两次）；`factors = FA.buildFactorMap(addr, Date.now())`；null return；strategy 见 §6.5；info「毕业事件驱动全清 | funds=… BNB 余仓按断流前最后可靠价落袋 graduationProgress=…」；`result = await _emitSellSignal(token, strategy, factors, null)`；`if (result && result.success) _graduationSoldTokens.add(tokenAddress)`（**幂等标记后置到成功**——失败/执行中不标记，扫描兜底重试；并发双调被 `_sellingTokens` 挡）。
- **三挂点**：
  1. 事件路径：`onGraduation` collector 回调 → `_eventWriter.enqueue('graduation', platform, info)` + `_handleGraduation(info)`（`_createCollectors` L1339-1342）。
  2. 买入成功点竞态补卖：`_evaluateBuyPath` 成功分支（非 live）`if (faState2?.graduated && !_graduationSoldTokens.has(addr)) _emitGraduationSell(token, {fundsBnb: faState2.lastFundsBnb ?? null})`（L3446-3450）。
  3. 持仓兜底扫描：`_scanHoldingsStopLoss` step 3（非 live，`st.graduated && !sold`）。
  - （回放结束强平属 Backtest 第四路径，M2。）
- live 毕业票卖出路由：`_liveGraduatedInfo`（§7.3）+ PCS V2（§7.3）。

### 6.8 外盘行情 watcher 接口与 25% 回撤退出（仅 live；非 gang）

- **权威归属（r5）**：外盘 watcher/算法/状态机/字段/错误文案唯一权威 = `specs/richer-collector/external-market.md` §2.5–§2.7/§4（M4 `richer-collector`；`traders-live.md` §4.8.10 只锁引擎接缝）；本节仅保留引擎侧接线摘要并与 DIV-M4-001/002 对齐。
- 配置：`_mergedWsConfig().externalMarket || {}`；`enabled === false` → 不初始化；`dd = drawdownSellPct == null ? 25 : Number(drawdownSellPct)`；**非有限或 <=0 或 >=100 → throw `externalMarket.drawdownSellPct 非法: ${raw}`**（启动 fail-fast）；`_externalDrawdownSellPct = dd`；`retryIntervalMs = finite >=1000 ? : 15000`。
- `_initExternalMarketWatcher()`（L5658-5693）：仅 `_isLive` 且 `_wsPlatforms()` 含 fourmeme/flap（gang 不适用）；try require `ExternalMarketWatcher`（M4）→ `new ExternalMarketWatcher({config:cfg, logger, experimentId, onPrice: evt => _onExternalMarketPrice(evt).catch(error)})`；`.start()`；`_externalMarketEnabled=true`；info「🌐 外盘订阅=on 回撤线=… 仅持仓毕业票（PCS V2 执行；WSS 断线自动重连/重锚）」。**JS 现态 catch**：`_externalMarketWatcher=null`、`_externalMarketEnabled=false`、error log + `_notifyLiveAlert('⚠️ 外盘行情 watcher 初始化失败', …)`、无 managed 抑制（旧内盘卖腿仍可走 PCS）。**Rust 安全契约（DIV-M4-001 accepted-lead；external §2.7.1.1）**：**fail-closed 保留接管管理器与降级态**（`_externalMarketDegraded`/`_externalRetryAttempts`/`_externalRetryFailures`/`_externalLastError`），绝不回落旧内盘卖腿盲卖；发 ERROR+Telegram 同类去重 + 按 `retryIntervalMs` 周期重建/arm 全部 managed（含 dexPool/quoteToken 补全，DIV-M4-002）；重建成功清 degraded、置 `_externalMarketWatcher`/`_externalMarketEnabled=true`；失败保持抑制+告警去重；**配置非法（`drawdownSellPct` 非有限/≤0/≥100）仍 hard throw 引擎起不来**。
- `_armExternalMarketWatch(tokenAddress, {quoteToken, dexPool, platform}={})`（L5697-5741；权威 external §2.7.4）：**JS 现态**无 watcher → false；**Rust DIV-M4-001**：watcher 未就绪/降级时也**先加入 `_externalManagedTokens`（抑制旧卖腿）+ `_externalWatchInfo` + 待订阅集**，返回 false 留待周期重试；正常态：`t = lower`；加入 `_externalManagedTokens`（=抑制原内盘自动卖腿）；`_externalWatchInfo.set(t,{quoteToken,dexPool,platform})`；若 `_externalTrailingStates` 无 t → set `{peakPriceBnb:null, lastPriceBnb:null, drawdownPct:null}`；`if watcher.isWatching(t) return true`；pending join（`_externalWatchPending` Map）；异步 `w = await watcher.watch({token:t, quoteToken, dexPool, platform})`；成功：`st.pair=w.pair; st.quoteToken=w.quote; st.platform=w.platform||platform;` set；`_externalAlerted.delete(t)`；info「🎓 外盘行情已接管 | … pair=… quote=…」 return true；失败：`kind=err.code||'WATCH_FAILED'`；error log「外盘订阅失败」；同 kind 仅告警一次（`_externalAlerted`）`_notifyLiveAlert('⚠️ 外盘订阅失败（人工处置）', '… 已停止该票原内盘卖腿（不再按陈旧内盘价盲卖），请人工核查/处置: t')` return false；finally pending delete。
- `_disarmExternalMarketWatch(tokenAddress)`（L5744-5756）：managed delete、trailing/watchInfo/alerted delete、`watcher.unwatch(t)`（best effort catch）、若曾 managed info。
- `_registerGraduatedHoldingsForExternalMarket()`（L5759-5781；**DIV-M4-001/002**）：**Rust 不得被 `if (watcher)` 门控**（降级态同样遍历持仓，把已毕业 token 加入 managed/抑制/待订阅集，再尝试 arm）；遍历持仓 amount>0：`gi = await _liveGraduatedInfo(t)`（Rust 形状 `{graduated,quoteToken,dexPool}`；DB 补全规则按 external §2.7.3 DIV-M4-002；失败 warn continue）；`!gi.graduated` continue；`token = getToken`；`_armExternalMarketWatch(t, {quoteToken: gi.quoteToken, dexPool: gi.dexPool || null, platform: token?.platform || null})`（**显式透传 dexPool**）；计数 info；Rust 其余同 external §2.7.3。
- `_retryExternalMarketWatcher()`（L5784-5822；`_runMainLoop` 每 `_externalMarketRetryMs`，**Rust 降级/正常态均须注册 interval**，external §2.7.1.1）：**Rust 降级态（watcher 不可用）先尝试重建 watcher**（成功清 degraded/enabled 并 arm 全部 managed）；正常态遍历 `_externalManagedTokens` 副本：无持仓/amount<=0 → disarm continue；`!watcher.isWatching(t)` → `await _armExternalMarketWatch(t, info||{})`；`st = _externalTrailingStates.get(t)`；`!st || st.peakPriceBnb==null || st.lastPriceBnb==null` continue；`r = evaluateExternalTrailingExit(st, st.lastPriceBnb, {drawdownPct:_externalDrawdownSellPct, nowMs:Date.now()})`；`r.shouldSell` → `await _triggerExternalTrailingExitSell(t, {tokenAddress:t, pair:st.pair||watch?.pair||null, quoteToken:st.quoteToken||watch?.quote||null, platform:st.platform||watch?.platform||null, priceBnb: new Decimal(st.lastPriceBnb), kind:'retry', txHash:null, blockNumber:null, logIndex:null}, r.state)`；catch warn。
- `_onExternalMarketPrice(evt)`（L5825-5870）：`!_externalMarketEnabled || !_isLive` return；`t=lower(evt.tokenAddress)`；`!_externalManagedTokens.has(t)` debug return；`holding= _getHolding(t)`、`token=getToken`；无持仓/<=0/非 bought → disarm return；`prev = _externalTrailingStates.get(t) || {}`；`r = evaluateExternalTrailingExit(prev, evt.priceBnb, {drawdownPct:_externalDrawdownSellPct, nowMs: evt.eventTsMs || Date.now()})`（catch warn return）；`st = {...r.state, pair: evt.pair||prev.pair||null, quoteToken: evt.quoteToken||prev.quoteToken||null, platform: evt.platform||prev.platform||null, lastEvent:{kind:evt.kind||null, txHash:evt.txHash||null, blockNumber:evt.blockNumber??null, logIndex:evt.logIndex??null}}`；set；`r.isNewPeak` → debug 日志 return（继续涨不卖）；`r.shouldSell` → `await _triggerExternalTrailingExitSell(t, evt, st)`。
- `_triggerExternalTrailingExitSell(tokenAddress, evt, state)`（L5873-5948）：`!_externalMarketEnabled || !_isLive || !watcher` → false；`t=lower`；selling/buying 中 → false；`_sellCooldownUntil.get(t)` 未过期 → false；holding/token 检查（不满足 disarm return false）；`now=Date.now()`；`bnbUsd=_getBnbUsd()||0`；`priceBnbStr = state.lastPriceBnb || String(evt?.priceBnb ?? '')`；`priceBnb=Number(priceBnbStr)`；`currentUsd = bnbUsd>0 && priceBnb>0 ? priceBnb*bnbUsd : 0`；`!(currentUsd>0)` → warn「外盘触发价无 USD 锚，跳过」return false；`faFactors = FA.buildFactorMap(t, now) || {}`（try/catch 容错）；`buyPrice = token.buyPrice || holding.averagePurchasePrice || null`；`factors = {...faFactors, currentPrice: currentUsd, profitPercent: buyPrice>0 ? (currentUsd-buyPrice)/buyPrice*100 : null, holdDuration: token.buyTime ? (now-token.buyTime)/1000 : null}`；strategy 见 §6.5（name 用 `_externalDrawdownSellPct`）；`meta = {externalMarket:{pair, quoteToken, platform, peakPriceBnb: String(state.peakPriceBnb), triggerPriceBnb: String(priceBnbStr), drawdownPct: state.drawdownPct, thresholdPct: _externalDrawdownSellPct, source:'ankr_wss', eventKind: evt?.kind || 'retry', txHash: evt?.txHash || null, blockNumber: evt?.blockNumber ?? null, logIndex: evt?.logIndex ?? null}}`；`strategy.emitMetadata=meta`；info「📉 外盘回撤触发卖出 | …」；`result = await _emitSellSignal(token, strategy, factors, null, null, null)`；success → `_disarmExternalMarketWatch(t)` + info「✅ 外盘回撤卖出成交/清仓」return true；失败 warn「外盘回撤卖单未成功（保留接管态，按冷却重试）」return false。
- 纯函数 `evaluateExternalTrailingExit(state, priceBnb, {drawdownPct=25, nowMs})`（M4 spec；已实测）：非法 drawdownPct（非有限/<=0/>=100）throw；priceBnb 非法/<=0 throw；首笔或 `price >= prevPeak` → 刷 peak/last、drawdown 0、`{shouldSell:false, isNewPeak:true}`；否则 `drawdown = (prevPeak - price)/prevPeak*100`（Decimal → toNumber）；`shouldSell = drawdown >= drawdownPct`（**Decimal 恰线**；实测 10→7.5 25% → true，10→7.5001 24.999% → false）；shouldSell 写 `triggeredAt=nowMs`；state 字符串化 peak/last；`nowMs` 缺失→null。
- 停止：`stop()` 停 watcher 并清四容器（§2.4）。
- 接管抑制范围：`_evaluateSellPath`/`_scanHoldingsStopLoss`/`_scanStalledSellLegs`/`_scanBurstCooldown` 的 externalManaged 跳过 + `_emitSellSignal` 闸（仅 `externalTrailingExit` 例外）+ `_syncHoldings`? no；手动卖直调 `_executeSell` 不经 `_emitSellSignal` 不受闸。**外盘接管闸对 `_scanPremiseExit` 无显式检查**（其走 `_premiseEvaluateSellPath`→`_evaluateSellPath` 入口有 externalManaged guard 返回失败）——注意。

### 6.9 不迁的卖出/持仓检查（默认关服务）边界

- `accountHealthCheck`：默认 false；`_accountHealthEnabled===false` 时 `_accountHealthMonitor=null`，不挂 interval，`_scanPremiseExit` 不涉及；买入成功点 `_resetAccountRecheckFor` 仅在 `_accountHealthEnabled` 时清 FA；但 `_resetAccountRecheckFor` 还清 `_accountRecheckStates`（空 Map）。Rust：不构造 monitor/状态/interval/FA 因子注入，`_reset...` no-op；实验自有键显式 `enabled:true` → fail-fast（E8）。
- `gmgnEntryCheck`：默认 false；不构造 service/状态/interval/买点观察 `_recordGmgnEntryBuyObs`/`_resetGmgnEntryFor` no-op；`gmgnEntryObs` 不写；FA 五键不注入（M1 默认投影）。实验自有键显式 `enabled:true` → fail-fast（E8）。
- `gmgnPreBuy`：默认 false；不构造 service/不调 `fetchPreBuy`/不写 `metadata.gmgnPreBuy`；`_test_gmgn_prebuy` 为 JS 参考（且基线红 1 见 §14）；实验自有键显式 `enabled:true` → fail-fast（E8）。
- `observationSignals`：**在范围内迁移（Lead B3）**；默认 absent/`enabled!==true` → 不构造 `ObservationSignalService`、零调用、不写 OBSERVE 行；显式实验自有键 `enabled:true` → 正常构造 + `init()`（**不 fail-fast**；E8 排除），构造/init 失败引擎 catch→`_observationService=null` + error 日志、交易继续；`evaluateCore`/`_save`/挂点契约见 traders-live §4.10.6.1。
- `onlineProfile`：Gate 0 用户确认不迁；`onlineProfile.enabled` 缺省 false；Rust 不构造 OPB、不写 `token_profiles`（保留读）；`maintainClassifierTracks` 传 false；实验自有 `experiment.config.onlineProfile.enabled===true`（或实验 ws 段 onlineProfile）→ fail-fast（E7）。
- `TokenCorpusEnricher`：不迁；`_handleNewToken` 只落行，不更新语料。
- `src/trading-engine/core/AccountHealthMonitor/GmgnEntryCheckService/GmgnPreBuyService/TokenCorpusEnricher/IpfsCacheWriter` 全部不迁；`ObservationSignalService` 例外（在范围内迁，默认关，显式 `enabled:true` 不 fail-fast；traders-live §4.10.6.1）。

---

## 7. 执行层：virtual / live

### 7.1 买入金额与卡牌额度（FourMeme `_buyAmountFor` L5972-5986 / `_calculateBuyAmount` L5988-5996）

- **`_buyAmountFor(signal)`**：
  1. `if (Number.isFinite(signal.manualAmountBnb) && signal.manualAmountBnb > 0) return signal.manualAmountBnb`（手动手工显式金额最高优先；绕过卡牌/tradeAmount/quota）。
  2. `quota = _pointTypeCardQuotaFor(signal)`（`{type, ratio, configured}`；读 `signal.metadata.pointType.type`；`_pointTypeCardQuota` 无/未含该 type → `{type:type||null, ratio:1, configured:false}`；含 → `{type, ratio: quota[type], configured:true}`；ratio 仅缩放买入金额，不改卡数）。
  3. 若 `_cardsEnabled`：`cards = signal.cards != null ? signal.cards : 1`；`ratio===1 ? new Decimal(_perCardBNB).mul(cards).toNumber() : new Decimal(_perCardBNB).mul(cards).mul(quota.ratio).toNumber()`。
  4. 否则：`ratio===1 ? _tradeAmount : new Decimal(_tradeAmount).mul(quota.ratio).toNumber()`。
- **`_calculateBuyAmount(signal)`**（virtual 路径）：`tradeAmount = _buyAmountFor(signal)`；若 `currentBalance < tradeAmount` → warn「余额不足: 需要 …，当前 …」return 0；否则 return tradeAmount（**不降张**）。
- **`currentBalance` getter**（L287-296）：PM getPortfolio(...).cashBalance（number 或 Decimal.toNumber()）；异常/无 → `_currentBalance`（构造 initialBalance，之后不更新）。
- `_cardsEnabled` 由 `positionManagement.perCardBNB` 驱动；卡牌张数账本 `_tokenCards`（key=原始 tokenAddress，大小写敏感；PM 持仓 key 小写——注意 JS profile 混用，入参地址通常小写；Rust 统一按原入参 key 还是小写需按 fixture 对拍，见 §16 OQ-M5-9）。`cardTrade` 绝对值 `{cards, before, after}` 先写 trade metadata，成交成功才落 Map；重放恢复按 `metadata.cardTrade.after` 逆序覆盖（0 删卡）。

### 7.2 虚拟执行（`_executeBuy` L4492-4545 / `_executeSell` L4547-4700 / Abstract `executeTrade` L1408-1540）

- **virtual `_executeBuy`**（FourMeme）：
  1. `amountInBNB = _calculateBuyAmount(signal)`；`<=0` → `{success:false, reason:'余额不足或计算金额为0'}`。
  2. `cardTrade`：若 `_cardsEnabled && signal.manualAmountBnb == null`：`cardsN = signal.cards != null ? signal.cards : 1`；`before = _tokenCards.get(addr) || 0`；`cardTrade = {cards:cardsN, before, after: before+cardsN}`。
  3. `price = signal.price || signal.buyPrice || 0`；`tokenAmount = price > 0 ? new Decimal(amountInBNB).div(price).toNumber() : 0`；`_ptQuota = _pointTypeCardQuotaFor(signal)`。
  4. `result = await this.executeTrade({tokenAddress, symbol, direction:'buy', amount: tokenAmount, price, signalId, metadata: {...metadata, ...(pointType?{pointType:type}:{}), ...(_ptQuota.configured?{pointTypeCardQuota:{type,ratio,legCards:signal.cards!=null?signal.cards:1}}:{}), ...(cardTrade?{cardTrade}:{})}})`。
  5. success：`if (cardTrade) _tokenCards.set(addr, cardTrade.after)`；`_roundLedger.set(addr, {buyUsd: amountInBNB, sellUsdGross: 0, buyTime: Date.now(), legCount: 0})`。
  6. return result || `{success:false, reason:'executeTrade 返回空值'}`；catch error → error log + `{success:false, reason: error.message || '买入执行异常', error: error.message}`。
- **Abstract `executeTrade(tradeRequest)`**（L1408-1540）：
  - portfolio 无 → throw「投资组合不存在」；`position = portfolio.positions.get(tokenAddress.toLowerCase())`；`currentPrice = tradeRequest.price || (position ? position.currentPrice : 0)`；
  - `isBuy = direction.toLowerCase()==='buy'`；`tokenAmount = parseFloat(tradeRequest.amount)`；`price = parseFloat(currentPrice)`；`inputAmount = isBuy ? tokenAmount*price : tokenAmount`；`outputAmount = isBuy ? tokenAmount : tokenAmount*price`；
  - `Trade({experimentId, signalId: tradeRequest.signalId || null, tokenAddress, tokenSymbol: tradeRequest.symbol, direction: direction.toLowerCase(), inputCurrency: isBuy?'BNB':tradeRequest.symbol, outputCurrency: isBuy?tradeRequest.symbol:'BNB', inputAmount:String(inputAmount), outputAmount:String(outputAmount), unitPrice:String(price), txHash: tradeRequest.txHash || null, metadata: tradeRequest.metadata || {}})`（⚠ 未传 createdAt → `Trade` 构造默认 `createdAt = metadata.timestamp ? new Date(metadata.timestamp) : new Date()`（§5.5 metadata 有 timestamp ISO = 信号时刻）→ 虚拟 trade.created_at = 信号时间）；
  - `result = await this._portfolioManager.executeTrade(this._portfolioId, tradeRequest.tokenAddress, direction.toLowerCase(), tradeRequest.amount, currentPrice)`（**tradingFee 缺省 0.005**）；异常 catch → log + `trade.markAsFailed(err.message)` → return `{success:false, message, reason, error}`（**不落 trades 行、不抛**）；
  - `!result` → log + return `{success:false, message:'PortfolioManager.executeTrade 返回空值', error:...}`；
  - success：`trade.markAsSuccess()`（`tradeStatus='success', success=true, executedAt = new Date()`（墙钟；若已设保留））；`await trade.save()`；log「交易已执行」；return `{success:true, tradeId: trade.id, trade, portfolio: result.portfolio}`；
  - failure：`failureReason = result.message || result.reason || result.error || '未知失败原因'`；`trade.markAsFailed(failureReason)`；error log「交易执行失败」；return `{success:false, message: failureReason, reason: failureReason, error: failureReason}`（**不落失败 trade 行**；注意与 PM 内部记录的 failed trade（内存）不同）。
- **virtual `_executeSell`**（FourMeme）：
  1. `holding = _getHolding(signal.tokenAddress)`；`!holding || holding.amount <= 0` → `{success:false, reason:'无持仓'}`。
  2. `sellPct = (typeof signal.sellPercentage === 'number' && >0 && <=1) ? signal.sellPercentage : 1`；`qtyBefore = Number(holding.amount)`。
  3. 非 live：`amountToSell = new Decimal(holding.amount).mul(sellPct)`（**Decimal 精确，不经 Number 往返**）；`virtualAmountDec = amountToSell`；`price = signal.price || 0`；`result = await this.executeTrade({tokenAddress, symbol, direction:'sell', amount: amountToSell, price, signalId, metadata: {...metadata, buyPrice, profitPercent, holdDuration, sellPercentage:sellPct, ...(signal.cardTrade?{cardTrade}:{})}})`。
  4. 成功分支（两条路径共用）：
     - `_sellCooldownUntil.delete(addr)`；`_sellFailStreak.delete(addr)`；
     - `qtySold = result.qtySold ?? virtualAmountDec ?? new Decimal(qtyBefore).mul(sellPct).toNumber()`（virtual 路径 result 无 qtySold → `virtualAmountDec` Decimal）；
     - `sellPrice = result.priceUsd ?? (signal.price || 0)`；
     - `legProceedsUsd = (result.bnbReceived != null && result.bnbReceived > 0) ? new Decimal(result.bnbReceived).mul(_getBnbUsd()||0).toNumber() : (sellPrice > 0 ? new Decimal(qtySold).mul(sellPrice).toNumber() : 0)`；
     - `fullyClosed = Number(_getHolding(addr)?.amount ?? 0) <= 0`（PM partial sell 原地改 holding → 余量）；
     - **卡账本写回**：`if (signal.cardTrade)`：`after > 0 ? _tokenCards.set(addr, after) : _tokenCards.delete(addr)`；`else if (fullyClosed) _tokenCards.delete(addr)`（无 cardTrade 全清也删卡；部分比例卖不动卡数）；
     - **轮账本**：`ledger = _roundLedger.get(addr) || {buyUsd:0, sellUsdGross:0, buyTime:Date.now(), legCount:0}`；`ledger.sellUsdGross = Decimal(ledger.sellUsdGross).plus(legProceedsUsd).toNumber()`；`ledger.legCount = (ledger.legCount||0)+1`；
     - `token = _tokenPool.getToken(addr, signal.chain||'bsc')`；
     - `fullyClosed`：若 `token && token.buyTime`：`sellTime=Date.now()`；`returnRate = ledger.buyUsd > 0 ? (ledger.sellUsdGross - ledger.buyUsd)/ledger.buyUsd*100 : 0`；`_tokenPool.addCompletedPair(addr, chain, {buyTime: token.buyTime, sellTime, returnRate, pnl: Decimal(sellUsdGross).minus(buyUsd).toNumber()})`；info「已完成交易对（全清 N 腿归并）| …」；`_roundLedger.delete(addr)`；`_tokenPool.markAsSold(addr, chain)`；**等待该 token 在途 bought 状态写** `if (_tokenStatusWriteChains.has(lower)) await chain`；`await dataService.updateTokenStatus(expId, addr, 'sold')`；`FA.clearBuyState(addr, 'default')`；若 externalManaged → `_disarmExternalMarketWatch(addr)`；
     - 非全清：`_roundLedger.set(addr, ledger)`；info「部分卖出 X% | 腿所得=… 余仓=… 余卡=…」。
  5. 失败分支：**仅 `_isLive`** 做 externalDisposal/graduatedManual/连败/冷却（§7.5）；virtual 无冷却/连败。
  6. return result；catch error → `{success:false, reason: error.message}`。
- **注意 virtual `_executeSell` 中的 `fullyClosed` 判据**：PM 在 `remainingAmount.eq(0)` 时 delete position；否则原地改 `amount`；`_getHolding` 返回余量；Decimal 精确全清（sellPct=1 时 `amountToSell = holding.amount`，`sub` 后 `eq(0)` 真）。
- **PM 费用/现金口径**（§9.2）：virtual buy 扣 `tradeValue + tradeValue*0.005`（tradeValue=tokenAmount*price USD）；sell 加 `tradeValue - tradeValue*0.005`；但 `_roundLedger` 买卖按名义金额（**不含费**）；`profitPercent` 用买价（不含费）。与 M2 §5.1.3 同（C8 裁定）。

### 7.3 live 执行层（`_initializeLiveTrader` L1418-1548；`_executeBuyLive` L4769-4954；`_executeSellLive` L4990-5155；`_closeDustPosition` L5166-5202）

> **权威归属（r5，K2）**：live 行为/错误文案/日志/fixture 的唯一权威 = `traders-live.md` §4.8（交易器 §4.4–§4.7，外盘挂点 external §2.7）；本节仅保留引擎侧调用顺序摘要，以下条款已与 traders-live r3 同步：DIV-M5-LIVE-001/002/003、DIV-M4-001/002、Decimal 原式、`_liveGraduatedInfo` 扩展形状。

#### 7.3.1 初始化 `_initializeLiveTrader`
1. `walletConfig = experiment.config.wallet`；无 → throw「live 实验缺少钱包配置 (config.wallet)」；`executorId && privateKey` 同时 → throw「config.wallet.executorId 与 privateKey 互斥（钱包双源只能选一）」。
2. 分支：
   - `executorId`：`dbManager.getClient().from('executors').select('name, address, auth_token, blockchain, reserve_native').eq('id', executorId).single()`；error/无 → throw「执行器加载失败: …」；`blockchain !== 'bsc'` → throw「执行器区块链不符: …（BSC-only）」；`_walletAddress=executor.address`；`_walletSource='executor:'+name`；`privateKey = new CryptoUtils().decrypt(executor.auth_token)`（失败 throw「执行器私钥解密失败（auth_token 可能损坏）: …」）。
     - **N1 reserveNative 精确判定式（勿按「实验 live 段 > executor 行 > base 默认」字面实现）**：`_wsConfig.live` 来自 `_mergedWsConfig()`（**顶层浅合并**：`{...baseConfig[section], ...experiment.config[section]}`；`live` 键若实验段在场则**整体替换** base `live`）。因此：
       - 实验段**无** `live` 键 → 合并后 `_wsConfig.live` 仍为 base `live`，恒含 `reserveNative:0.01` → `hasOwnProperty(_wsConfig.live,'reserveNative') === true` → **executor.reserve_native 被忽略**（用 `_applyWsConfig` 的 base 0.01）；
       - 实验段有 `live` 对象且**含** `reserveNative` → 实验值生效（最高优先）；
       - 实验段有 `live` 对象但**缺** `reserveNative`（整体替换后无该键）→ `hasOwnProperty === false` → 若 `executor.reserve_native != null && Number(...) >= 0` 则 `_reserveNative = new Decimal(executor.reserve_native)`，否则 `_applyWsConfig` 的 `?? 0.01` 默认；
       - 代码判定：`if (!Object.prototype.hasOwnProperty.call(this._wsConfig.live || {}, 'reserveNative') && executor.reserve_native != null && Number(executor.reserve_native) >= 0) this._reserveNative = new Decimal(executor.reserve_native)`。fixture 必须覆盖三种 shape（实验无 live / 实验 live 含 / 实验 live 缺）。
   - `address && !privateKey && _wsPlatforms().includes('gang')` **[不迁]** BAW address-only：地址正则校验 + `_walletSource='baw'`；Rust 不迁。
   - 否则：缺 address 或 privateKey → throw「live 实验缺少钱包配置 (config.wallet.address / config.wallet.privateKey 或 config.wallet.executorId)」；`_walletAddress=address`；`_walletSource='config'`；`privateKey = new CryptoUtils().decrypt(walletConfig.privateKey)`（失败 throw「钱包私钥解密失败: …」）。
3. `traderConfig = {blockchain:'bsc', chain:'bsc'}`；baw 分支不迁；发单 RPC：`ANKR_HTTP_RPC_URL || (ANKR_API_KEY && https://rpc.ankr.com/bsc/<key>) || 从 ANKR_WS_URL 正则 ^wss://rpc.ankr.com/bsc/ws/([0-9a-f]+)/?$ 提取 key 构造 https://rpc.ankr.com/bsc/<key>`；存在 → `traderConfig.network={rpcUrl}` + info「发单 RPC: ANKR HTTP…」；否则 warn「发单 RPC: 公共节点…」；`liveGasStrategy = _wsConfig.live?.gasStrategy` 存在 → `traderConfig.gasStrategy`；透传 `gasBidMultiplier`、`gasBidMinGwei`、`maxTaxBps`；info `⛽ live 执行层 | gas 竞价=…×/最低 … gwei/上限 … gwei | 高税拒买阈值=… bps`。
4. per-platform trader 构造：`_liveTraderMap = new Map()`；遍历 `_wsPlatforms()`：`trader = traderFactory.createTrader(_liveTraderTypeFor(platform), traderConfig)`（flap→'flap'，gang→'gang'[不迁]，其余→`_liveTraderType()`='fourmeme'）；`trader.txWaitTimeoutMs = _liveTxWaitTimeoutMs`；`trader.txSeenSignal = _txSeenSignal`；`trader.setLogger(logger, experimentId)`；`await _postTraderInit(trader)`；`await trader.setWallet(privateKey)`；首个→`_trader = trader`；后续→`await trader.shareSignerFrom(_trader)`（**共享 wallet+NonceManager，红线**）；`_liveTraderMap.set(platform, trader)`。
5. `derivedAddress = _trader.wallet?.address`；`!derived || derived.toLowerCase() !== _walletAddress.toLowerCase()` → throw「钱包地址不一致: 私钥推导 … ≠ 配置 …（…）」。
6. 连通性探测 + 锚定：`nativeBalance = await _trader.getNativeBalance()`；`await _fetchBnbUsdOnce()`（PCS V2 Router `0x10ED43C718714eb63d5aA57B78B54704E256024E` getAmountsOut(1e18, [WBNB `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c`, USDT `0x55d398326f99059fF775485246999027B3197955`]) → `_lastKnownBnbUsd`; 失败 warn 沿用）；`_prefetchLiveNonce()`；info「✅ live 交易器就绪 | 钱包 … 链上 … BNB（reserve …） BNB/USD≈… 滑点 …% gas≤…gwei」。

#### 7.3.2 辅助方法
- `_liveTraderFor(tokenAddress)`（L1807-1816）：无 map → `_trader`；size===1 → `_trader`；否则 `platform=_platformForToken(addr)`；trader=`platform ? map.get(platform) : null`；`!trader` → throw「live trader 分派失败: … platform=…（token 池/FA 均无平台标记，拒绝跨协议盲发）」。
- `_platformForToken`：tokenPool.getToken(addr,'bsc')?.platform → FA.getTokenState(addr)?.platform → null。
- `_getBnbUsd()`（L1587-1596）：遍历 `_collectors`：`v=c.getBnbUsd(); if v>0 { _lastKnownBnbUsd=v; return v; }`；否则 `_lastKnownBnbUsd`。
- `_getOnChainTokenBalance(tokenAddress)`（L1599-1614）：ethers Contract(token, balanceOf(address)) → `formatUnits(balance,18)` Number；异常 warn + null。
- `_reconcileLiveCash()`（L1620-1627）：`rate=_getBnbUsd()`；portfolio 无或 `!(rate>0)` return；`native = new Decimal(await _trader.getNativeBalance())`；`portfolio.cashBalance = Decimal.max(0, native.sub(_reserveNative)).mul(rate)`（USD 名义）。
- `_liveRecordTrade(direction, signal, tokenAmount, priceUsd)`（L1630-1666；**DIV-M5-LIVE-003**；权威 traders-live §4.8.2）：正常 `return await PM.executeTrade(portfolioId, signal.tokenAddress, direction, tokenAmount, priceUsd, 0)`（**fee=0**）；catch firstError：若 `direction==='sell' && /Insufficient token balance/.test(message||'')`：`position = PM.getPortfolio(...)?.positions?.get(String(signal.tokenAddress).toLowerCase())`；`heldDec = position ? new Decimal(position.amount) : new Decimal(0)`；`sellDec = new Decimal(tokenAmount)`；若 `heldDec.gt(0) && sellDec.gt(heldDec) && sellDec.minus(heldDec).div(heldDec).lte(1e-9)` → warn「卖出记账数量 … 略超账面 …（相对差≤1e-9），钳到账面持有量重试」；`tokenAmount = heldDec`（Decimal 原值；真超卖不钳）；warn「记账失败（…），对账修正 cash 后重试」；**`await _reconcileLiveCash()` 必须包 try/catch**：对账抛错 → log error「对账失败（不影响链上成交事实）: …」+ `_notifyLiveAlert('⚠️ live 记账/对账失败（链上已成交）', …)`（best-effort），**不向外抛**；仍尝试第二次 `executeTrade(..., 0)`；二次 catch → log error「记账失败（链上已成交，持仓账目待 _syncHoldings 对账）: …」+ `_notifyLiveAlert('⚠️ live 记账失败（链上已成交）', …)`（best-effort）→ return null。**不变式（DIV-M5-LIVE-003）**：`_liveRecordTrade` 永不 throw/reject；已链上成功必须继续落 Trade、更新卡/轮账本/持仓并保持成功语义；**不得判失败、不得计连败、不得重买/重卖**；PM 持续失败返回 null+告警由 Trade 行兜底恢复；对账错误只记录/告警不覆写链上事实（测试锚 `record_trade_reconcile_throw_isolated_div_003`；fixture `eng-live-div-safety-*.json`）。
- `_syncHoldings()`（L1886-1912）：仅 live && trader；遍历 portfolio.positions（amount>0）：onChainQty；null continue；`<=0` warn「⚠️ 链上余额为 0（可能已外部处置）…」；`Math.abs(onChainQty-amount)/amount > 0.01` warn「⚠️ 持仓偏差>1%…」；rate>0 → native balance info「对账 | 链上 … BNB ≈ … USD vs cash …（持仓 N 个）」。
- `_notifyLiveAlert(title, message)`：error log + telegram（若 notifier）sendMessage；失败 warn。

#### 7.3.3 `_executeBuyLive(signal, signalId=null, metadata={})`（L4769-4948）
1. latency mark liveExecStartAt。
2. `amountInBNB = _buyAmountFor(signal)`；`!(amountInBNB>0)` → `{success:false, reason:'tradeAmount 未配置或为 0'}`。
3. `cardTrade`：`_cardsEnabled && signal.manualAmountBnb == null` → `{cards: cardsN, before, after}`。
4. `maxPositionTokens > 0 && !_getHolding(addr)`：`heldCount = _getAllHoldings().filter(h=>Number(h.amount)>0).length`；`heldCount >= max` → `{success:false, reason:'持仓数已达上限 …（当前 …），拒绝新开仓 | symbol'}`。
5. 链上余额：`_takeNativeBalancePrefetch(tokenAddress)`（命中条件：token 匹配 ∧ epoch 匹配 ∧ `Date.now()-startedAt <= 5000`；否则 null）；命中则 await `{ok,value}`，ok 用 value；未命中 `await _trader.getNativeBalance()`；**随后 `_nativeBalanceEpoch = (_nativeBalanceEpoch||0)+1`**；`nativeBalance = new Decimal(raw)`；`nativeBalance.lt(Decimal(amountInBNB).plus(_reserveNative))` → `{success:false, reason:'链上余额不足: 实际 …，需要 …+reserve …'}`。
6. `amountInWei = ethers.parseEther(String(amountInBNB))`。
7. `bnbUsd = _getBnbUsd()`；`signalPriceUsd = signal.price || 0`；`expectedTokenOut = bnbUsd>0 && signalPriceUsd>0 ? Decimal(amountInBNB).mul(bnbUsd).div(signalPriceUsd).toNumber() : null`；`options = {slippageTolerance:_liveSlippagePct, maxGasPrice:_liveMaxGasPriceGwei, minOutRatio:_liveMinOutRatio, expectedTokenOut}`。
8. info `📡 live 买入 | symbol amount BNB（滑点 …% gas≤…gwei）`；`buyResult = await _liveTraderFor(addr).buyToken(addr, amountInWei, options)`。
9. `!buyResult.success`：若 `!buyResult.preflightReject` → `_registerBuyFailure(signal, buyResult.error)`；否则 info「preflight 拒单（不计熔断）」；warn「❌ live 买入失败 | …」；return `{success:false, reason: buyResult.error || 'live 买入交易失败'}`。
10. 实际成交：`actualTokenAmount = parseFloat(buyResult.actualAmountOut)`；非有限/<=0 → `_estimateBuyTokenOut(amountInBNB, signal.price||0, bnbUsd)`（`Decimal(amountInBNB).mul(bnbUsd).div(signalPriceUsd).toNumber()`；锚缺失→0）+ warn「实际成交数量未知（receipt 解析失败），按信号价估算 …」；仍 `!(>0)` → `{success:false, reason:'成交数量无效: '+actualAmountOut}`。
11. `actualPriceUsd = bnbUsd>0 ? Decimal(amountInBNB).mul(bnbUsd).div(actualTokenAmount).toNumber() : (signal.price||0)`；`actualPriceBnb = Decimal(amountInBNB).div(actualTokenAmount).toNumber()`。
12. `await _liveRecordTrade('buy', signal, actualTokenAmount, actualPriceUsd)`；**DIV-M5-LIVE-003**：永不抛；返回 null/PM 记账失败仍继续步骤 13–17 落 Trade、写卡/轮账本、清连败（链上成功不被记账错误改写；权威 traders-live §4.8.4）。
13. `Trade` 行（live）：`{experimentId, signalId, tokenAddress, tokenSymbol: signal.symbol, tradeDirection:'buy', tradeStatus:'success', success:true, isVirtualTrade:false, inputCurrency:'BNB', outputCurrency: signal.symbol, inputAmount:String(amountInBNB), outputAmount:String(actualTokenAmount), unitPrice:String(actualPriceUsd), txHash: buyResult.transactionHash||txHash||null, gasUsed: buyResult.gasUsed||null, gasPrice: buyResult.gasPrice||null, executedAt: new Date(), metadata: {...metadata, ...(signal.metadata?.pointType?.type ? {pointType:type}:{}), ...(_livePtQuota?.configured ? {pointTypeCardQuota:{type,ratio,legCards}}:{}), txHash, bnbUsd, amountInBnb:String(amountInBNB), ...(cardTrade?{cardTrade}:{}), protocol: buyResult.protocol || 'FourMeme TokenManager2', method: buyResult.method || 'buyTokenAMAP'}}`。
14. `await _awaitSignalRowReadyForTrade(this, signal, signalId)`；`tradeId = await _liveSaveTradeRow(this, trade, 'buy', signal, txHash)`（**trade 行落库失败只 error 留痕 `[LIVE_TRADE_ROW_LOST]` 且返回 null，不抛/不回滚**；meta 说明后果）；info「✅ live 买入成交 | tx=… 得 … @ … USD」。
15. 成功记账：cardTrade → `_tokenCards.set(addr, after)`；`_roundLedger.set(addr, {buyUsd: bnbUsd>0 ? Decimal(amountInBNB).mul(bnbUsd).toNumber() : amountInBNB, sellUsdGross:0, buyTime:Date.now(), legCount:0})`；`_buyFailStreak.delete(addr)`（「2 败 1 成」翻正清零）；return `{success:true, tradeId, txHash: trade.txHash, trade, priceUsd: actualPriceUsd, priceBnb: actualPriceBnb}`。
16. catch error：error log + `_registerBuyFailure(signal, error.message)` + `{success:false, reason: error.message || 'live 买入执行异常', error: error.message}`。
- **买入熔断 `_registerBuyFailure(signal, failReason)`**（L4968-4983）：`streak = (_buyFailStreak.get(addr)||0)+1`；`streak >= _buyCbFailures`（默认 3）：`_buyFailStreak.delete(addr)`；`_buyBlockedTokens.add(addr)`（进程态拉黑，重启清）；error log「🛑 买入熔断 | … 已拉黑至进程重启」+ `_notifyLiveAlert`；否则 set streak。仅「发单后链上失败/执行异常」计入；preflightReject / 余额不足 / 持仓上限 / amount<=0 早退不计。
- **Live 预取**：`_startNativeBalancePrefetch(addr)`（live 才有；token+epoch+startedAt+promise）；`_takeNativeBalancePrefetch(addr)`（消费并清空；命中返回 promise 否则 null）；`_prefetchLiveNonce()`（`_trader?.signer?.prefetchPendingNonce?.()`）。

#### 7.3.4 `_executeSellLive(signal, signalId=null, metadata={}, holding, sellPct=1, traderOverride=null)`（L4990-5155）
1. `holdingDec = new Decimal(holding.amount)`（账面 Decimal 原值）；`amountToSell = holdingDec.mul(sellPct).toNumber()`（链上卖量；trader 内含 6 位小数舍入）。
2. 并行 `[onChainQty, gradInfo] = await Promise.all([_getOnChainTokenBalance(addr), _liveGraduatedInfo(addr)])`（P0-2 并行）。
3. `qtySold = amountToSell`；若 `onChainQty !== null && onChainQty < amountToSell`：`<=0` → `{success:false, reason:'链上余额为 0（可能已外部处置），账面 '+amountToSell, externalDisposal:true}`；否则 warn「账面 … > 链上 …，按链上数量卖出」`qtySold = onChainQty`。
4. `amountOutWei = ethers.parseUnits(qtySold.toFixed(18), 18)`。
5. `bnbUsdSell = _getBnbUsd()`；`signalPriceUsdSell = signal.price || 0`；`expectedNativeOut = bnbUsdSell>0 && signalPriceUsdSell>0 ? Decimal(qtySold).mul(signalPriceUsdSell).div(bnbUsdSell).toNumber() : null`。
6. **粉尘残仓清理门**：`if (_dustCloseValueBnb > 0 && expectedNativeOut != null && expectedNativeOut < _dustCloseValueBnb) return _closeDustPosition(signal, signalId, metadata, holding, expectedNativeOut)`（anchor 缺失 fail-open 照发；显式 0 关；部分腿命中同样全清账）。
7. **trader 选择**：`trader = traderOverride || null`；若 `!trader && gradInfo.graduated`：`_graduatedManualIntercept(signal, gradInfo)` 为真（gang 不迁，恒 false）→ 返回 `{success:false, reason:'gang 毕业票人工处置…', graduatedManual:true}`；否则 `trader = await _ensurePcsTrader()` + info「毕业票自动卖路由 PCS V2 外盘 | …」。否则用 `_liveTraderFor(addr)`（在 sellToken 调用处）。
8. `pcsRoute = trader && trader === _pcsTrader`；options：PCS `{slippage: Math.min(Math.max(_liveSlippagePct/100, 0.001), 0.5), quoteAddress: gradInfo.quoteToken || null, quoteToken: gradInfo.quoteToken || null}`；否则 `{slippageTolerance:_liveSlippagePct, maxGasPrice:_liveMaxGasPriceGwei, minOutRatio:_liveMinOutRatio, expectedNativeOut}`。info `📡 live 卖出 | symbol qty（滑点 …%[，PCS 外盘]）`。
9. `sellResult = await (trader || _liveTraderFor(addr)).sellToken(addr, amountOutWei, options)` in try/catch：**trader 抛异常 → error log + return `{success:false, reason: err.message || 'live 卖出异常'}`（不得冒泡到 `_executeSell` 外层绕过冷却/熔断）**。
10. `!sellResult.success` → `{success:false, reason: sellResult.error || 'live 卖出交易失败'}`。
11. 实收：`bnbUsd = _getBnbUsd()`；`bnbReceived = parseFloat(sellResult.actualReceived)`；非有限/<=0 → fallback `signalPriceUsd>0 && bnbUsd>0 ? Decimal(qtySold).mul(signalPriceUsd).div(bnbUsd).toNumber() : 0` + warn；`actualPriceUsd = qtySold>0 && bnbReceived>0 && bnbUsd>0 ? Decimal(bnbReceived).mul(bnbUsd).div(qtySold).toNumber() : (signal.price||0)`。
12. **记账量**：`ledgerQty = sellPct >= 1 ? holdingDec : new Decimal(qtySold)`（全清腿用账面 Decimal 原值 → PM remaining 精确归零、`eq(0)` 删仓；部分卖用链上请求量）；`await _liveRecordTrade('sell', signal, ledgerQty, actualPriceUsd)`；**DIV-M5-LIVE-003**：不抛；返回 null 也必须继续步骤 12–14 落 Trade 并返回成功（不判失败/不重卖；traders-live §4.8.6）。
13. Trade 行：`{experimentId, signalId, tokenAddress, tokenSymbol, tradeDirection:'sell', tradeStatus:'success', success:true, isVirtualTrade:false, inputCurrency: signal.symbol, outputCurrency:'BNB', inputAmount:String(qtySold), outputAmount:String(bnbReceived), unitPrice:String(actualPriceUsd), txHash, gasUsed, gasPrice, executedAt:new Date(), metadata:{...metadata, txHash, bnbUsd, bnbReceived:String(bnbReceived), sellPercentage:sellPct, ...(signal.cardTrade?{cardTrade}:{}), protocol: sellResult.protocol||'FourMeme TokenManager2', method: sellResult.method||'sellToken'}}`；await signalRowReady；`_liveSaveTradeRow(...,'sell',...)`；info「✅ live 卖出成交 | … (sellPct*100)%腿 tx=… 得 … BNB @ … USD」。
14. return `{success:true, tradeId, txHash: trade.txHash, trade, priceUsd: actualPriceUsd, bnbReceived, qtySold}`。
- **`_closeDustPosition(signal, signalId, metadata, holding, expectedNativeOut)`**（L5166-5202）：`ledgerQty = new Decimal(holding.amount)`；`await _liveRecordTrade('sell', signal, ledgerQty, signal.price || 0)`；Trade 行：direction 'sell'、isVirtualTrade false、inputAmount `ledgerQty.toString()`、outputAmount `'0'`、unitPrice `String(signal.price||0)`、txHash null、executedAt new Date()、metadata `{...metadata, dustClose:true, expectedNativeOut:String(expectedNativeOut), reason:'粉尘残仓清理：预期卖出所得 … BNB < 清理价值线 … BNB（不值 gas，就地清账）'}`；await signalRowReady；`_liveSaveTradeRow(...,'dust',...,null)`；warn「🧹 粉尘残仓清理 | … 不发链上卖单直接清仓」；`_notifyLiveAlert('🧹 粉尘残仓清理', '…')`；return `{success:true, tradeId, trade, priceUsd: signal.price||0, bnbReceived:0, qtySold: ledgerQty.toNumber(), dustClose:true}`（上游按 success 走 markAsSold/轮账本/去抖清理；残仓 token 留钱包）。
- **`_executeSell` live 失败/成功收口**（§7.2 step 4 共用）：
  - 成功：清 `_sellCooldownUntil`/`_sellFailStreak`；`qtySold = result.qtySold ?? virtualAmountDec ?? fallback`；`legProceedsUsd = (result.bnbReceived != null && result.bnbReceived > 0) ? new Decimal(result.bnbReceived).mul(_getBnbUsd()||0).toNumber() : (sellPrice > 0 ? new Decimal(qtySold).mul(sellPrice).toNumber() : 0)`（**Decimal 原式，不得 f64 乘法**；traders-live §4.8.6）；`sellPrice = result.priceUsd ?? signal.price`；卡账本/轮账本/全清 sold/clearBuyState/disarm external 同 virtual；**注意 live 成功时 `sellPrice=result.priceUsd`（成交价）且 `bnbReceived` 路径优先；`sellPriceUsd` 币价用 `_getBnbUsd()`**；
  - 失败且 live：
    - `result?.externalDisposal`：`_sellCooldownUntil.set(addr, Date.now()+_sellCbCooldownMs)`；error log「⛓️ 链上余额为 0（外部处置，不计熔断）…」；`_notifyLiveAlert('⛓️ 外部处置仓位', …)`；return result（**不计连败**）；
    - `result?.graduatedManual`（gang 不迁）：长冷却 + info；return；
    - 否则：`streak = (_sellFailStreak.get(addr)||0)+1`；`cooldownMs=_sellFailureCooldownMs`；若 `streak >= _sellCbFailures`（默认 5）→ `cooldownMs=_sellCbCooldownMs`（30min）；error log「🛑 卖出熔断 | … 连续失败 … 次（阈值 …）…」+ `_notifyLiveAlert('🛑 卖出熔断', …)`；否则 warn「live 卖出失败（连败 n/N），冷却 …s」；`_sellCooldownUntil.set(addr, Date.now()+cooldownMs)`；return result。
  - catch error → `{success:false, reason: error.message}`。
- **毕业票 PCS 路由**：`_liveGraduatedInfo(tokenAddress)`（L5622-5651；**形状/补全规则权威 = external §2.7.3 + traders-live §4.8.6；DIV-M4-002**）：Rust 返回扩展形状 `{graduated, quoteToken, dexPool}`（`normNonNative(q)`：lower 后空/零地址/`NATIVE_TOKEN_ADDRESS` → null）。**FA `st.graduated===true` 是 write-once 可信事实，任何 DB 结果不得把 graduated 降为 false**：`st.graduated && st.quoteToken!=null` → 短路 `{graduated:true, quoteToken:st.quoteToken, dexPool:null}`；`st.graduated && st.quoteToken==null` → **查 DB 补全**（`kind in ('graduation','token_quote_set') limit 10`）：**`graduated=true` 恒保留**；`dexPool = gradRow?.payload?.dexPool || null`（lower）；`quoteToken = normNonNative(gradRow?.payload?.quoteToken) || normNonNative(gradRow?.payload?.quote) || normNonNative(quoteRow?.payload?.quoteToken) || normNonNative(st.quoteToken)`；**DB 成功但无 gradRow（或空行）仍 `graduated=true`**；DB 查错 → `{graduated:true, quoteToken:null, dexPool:null}`。FA 非 graduated/无 state → 查 DB（`graduated=!!gradRow`；`quoteToken = normNonNative(gradRow?.payload?.quoteToken) || normNonNative(gradRow?.payload?.quote) || normNonNative(quoteRow?.payload?.quoteToken) || null`；`dexPool = gradRow?.payload?.dexPool || null`）；DB 异常 → `{graduated:false, quoteToken:null, dexPool:null}`（fail-closed 同 JS）。`_executeSellLive` PCS options 的 `quoteAddress/quoteToken` 唯一取 `gradInfo.quoteToken`（非 trailing state）；重启恢复 arm 显式传 `dexPool`（external §2.7.3；traders-live §4.8.3/§4.8.10）。**注意：`st.graduated===false` 不可信，必 DB 复核（重启后毕业事件不再到达）**。
- `_ensurePcsTrader()`（L5954-5965）：已存在返回；`traderFactory.createTrader('pancakeswap-v2', rpcUrl ? {network:{rpcUrl}} : {})`（rpcUrl 取 `_trader.network?.rpcUrl`）；`setLogger`；`await setWallet(_trader.wallet.privateKey)`；`shareSignerFrom(_trader)`（nonce 单一源）；info；返回。**PCS 分支 options 不传 `minOutRatio/expectedNativeOut`**（活报价自身滑点保护）。
- **txSeenSignal / 快速回执**：`_createCollectors` 中 live && `_liveTxReceiptViaWss` → `new TxSeenSignal()`，赋给每个 collector `_onTickEmitted = txHash => this._txSeenSignal.notify(txHash)`，并挂 trader `trader.txSeenSignal = _txSeenSignal`（trader 内部 race `_awaitReceipt`；见 M5 trader spec / `_test_tx_seen_receipt`）。

### 7.4 Trader 调用契约（引擎侧；实现/行为唯一权威 = `traders-live.md` §3–§4.7，模块 `richer-engine::traders`）

引擎调用方法（需在 trader spec 逐位锁定）：
- `traderFactory.createTrader(type, traderConfig)`，type ∈ {'fourmeme','flap','pancakeswap-v2'}（gang 不迁）；`trader.setLogger(logger, experimentId)`、`trader.setWallet(privateKey)`（异步）、`trader.shareSignerFrom(firstTrader)`（异步；同 wallet+NonceManager）、`trader.txWaitTimeoutMs` 属性、`trader.txSeenSignal` 属性、`trader.wallet.address`、`trader.wallet.privateKey`、`trader.provider`、`trader.network?.rpcUrl`、`trader.getNativeBalance()`（返回 BNB 数值字符串/可 Decimal）、`trader.buyToken(tokenAddress, amountInWei, options)`、`trader.sellToken(tokenAddress, amountOutWei, options)`。
- `buyToken` options：`{slippageTolerance, maxGasPrice, minOutRatio, expectedTokenOut}`；返回 `{success, transactionHash|txHash, actualAmountOut, actualReceived?, gasUsed, gasPrice, protocol, method, error, preflightReject?}`。
- `sellToken` options（平台内盘）：`{slippageTolerance, maxGasPrice, minOutRatio, expectedNativeOut}`；PCS：`{slippage, quoteAddress, quoteToken}`；返回 `{success, transactionHash|txHash, actualReceived, gasUsed, gasPrice, protocol, method, error}`。
- `_awaitReceipt`/熔断/重发防线/tax 拒买/gas 竞价在 trader 实现内（CLAUDE.md/`traders-live.md`）；引擎只消费 `success/preflightReject/actualAmountOut/actualReceived/error/txHash/gas*` 与 `externalDisposal`/`graduatedManual` 由引擎生成。

---

## 8. 重启恢复、手工交易、观察/通知、守护

### 8.1 virtual 重启恢复 `_loadHoldings()`（L6419-6519）

1. `trades = await dataService.getTrades(expId, {limit:10000})`（ExperimentDataService 分页每页 1000，最多 10000）；空 return。
2. 按 `new Date(createdAt) - ...` 升序稳定排序（JS sort 稳定性依赖实现；Rust 用稳定排序/原序 tie-break）；跳过 `!trade.success`。
3. 逐笔：
   - 方向 `trade.tradeDirection || trade.direction`；buy：`tokenAmount = trade.outputAmount || 0`，`tokenPrice = trade.unitPrice || 0`，`lastBuyByToken.set(tokenAddress, {price: tokenPrice, time: trade.createdAt, pointType: trade.metadata?.pointType ?? null})`；sell：`tokenAmount = trade.inputAmount || 0`，`tokenPrice = trade.unitPrice || 0`。
   - **卡账本重放**（独立于 qty/price 有效性门）：`_cardAfter = Number(trade.metadata?.cardTrade?.after)`；finite 时 `>0` → `_tokenCards.set(addr,_cardAfter)`；否则 delete。
   - `!(tokenAmount>0) || !(tokenPrice>0)` continue。
   - `try await PM.executeTrade(_portfolioId, addr, direction, new Decimal(tokenAmount), new Decimal(tokenPrice), 0.001)`（**重放手续费 0.001，与实时 0.005/0 不同——quirk 保留**）。
   - catch：若 sell 且 `/Insufficient token balance/`：`pos = PM.getPortfolio(...)?.positions.get(addr.toLowerCase())`；`avail = pos ? pos.amount : null`；若 `avail != null && avail.gt(0) && new Decimal(tokenAmount).minus(avail).lte(avail.times(1e-9))` → 钳到 `avail` 用 `new Decimal(tokenPrice)`、fee 0.001 重试；handled=true；否则 error log「⚠️ 持仓重放单票失败已跳过（其余票继续恢复）: …」。
4. 恢复后 portfolio.positions.size>0：对每个 `[addrLower]`，`lastBuy = lastBuyByToken.get(addrLower)`；有 → heldTokens push `{tokenAddress: addrLower, buyPriceUsd: lastBuy.price || 0, buyTime: new Date(lastBuy.time).getTime(), pointType: lastBuy.pointType ?? null}`；`await _restoreHeldTokenPoolState(heldTokens)`；info「📦 持仓加载完成: N 个代币, 余额 …（FA 锚点待重启后首个 tick 落位: M 个）」。
5. catch error → error log「❌ 加载持仓失败」。
- **FA 锚点落位**：`_restoreAnchors` 由 `_restoreHeldTokenPoolState` 填；首个可靠价在 `_onFactorsUpdated` step 4 消费（`setBuyState` 用当前 `state.currentPriceBnb` + anchor.buyPriceUsd/buyTime + `markBoughtByPointType`）。

### 8.2 live 重启恢复 `_loadHoldingsLive()`（L6527-6607）

1. `trades = await dataService.getTrades(expId,{limit:10000})`；按 `new Date(createdAt)` 升序；跳过 `!success`。
2. 逐笔建 `book: Map<tokenAddress, {qty, costUsd, lastBuy}>`：
   - `isBuy = (tradeDirection||direction)==='buy'`；`qty = Number(isBuy ? outputAmount : inputAmount) || 0`；`price = Number(unitPrice) || 0`；
   - 卡账本重放同 §8.1（cardTrade.after，独立于 qty/price 门）；
   - `!(qty>0) || !(price>0)` continue；
   - `entry = book.get(addr) || {qty:0, costUsd:0, lastBuy:null}`；buy：`entry.qty += qty; entry.costUsd += qty*price; entry.lastBuy = {priceUsd:price, timeMs:new Date(trade.createdAt).getTime(), metadata: trace.metadata || null}`；sell 且 `entry.qty > 0`：`remainRatio = Math.max(0,(entry.qty - qty)/entry.qty)`；`entry.costUsd *= remainRatio; entry.qty *= remainRatio`；set。
3. 链上对账（逐 book entry，qty>0）：`avgPriceUsd = entry.costUsd / entry.qty`；`onChainQty = await _getOnChainTokenBalance(addr)`；`onChainQty !== null && <=0` → warn「⚠️ 恢复跳过：链上余额为 0（已外部处置）| … 账面 …」continue；`finalQty = onChainQty ?? entry.qty`；`onChainQty !== null && Math.abs(onChainQty-entry.qty)/entry.qty > 0.01` warn「⚠️ 恢复数量偏差>1%：链上 … vs 账面 …（以链上为准）」；positions push `{tokenAddress, amount: finalQty, price: avgPriceUsd || entry.lastBuy?.priceUsd || 0}`；anchorSources push `{tokenAddress, avgPriceUsd, lastBuy: entry.lastBuy}`。
4. `await _reconcileLiveCash()`（cash = 链上可用 BNB USD 等值）。
5. 若 positions.length>0：`await PM.setInitialPositions(_portfolioId, positions)`；`await _restoreHeldTokenPoolState(anchorSources.map(a => ({tokenAddress:a.tokenAddress, buyPriceUsd: a.avgPriceUsd || a.lastBuy?.priceUsd || 0, buyTime: a.lastBuy?.timeMs || Date.now(), pointType: a.lastBuy?.metadata?.pointType ?? null})))`。
6. info「📦 live 持仓恢复完成: N 个代币, cash=… USD 名义（BNB/USD≈…）」。
7. **DIV-M4-001**：无论 `_externalMarketWatcher` 是否为 null（watcher 初始化失败/降级态），都必须 `await _registerGraduatedHoldingsForExternalMarket()`（**不得被 `if (watcher)` 门控**；降级态将已毕业持仓加入 managed/抑制/待订阅集并留待周期重试；正常态 arm 按 DIV-M4-002 传 `dexPool/quoteToken/platform`；external §2.7.3、traders-live §4.8.3）。
- 注：`_loadHoldingsLive` 无 try/catch 外层（异常上抛 initialize）。

### 8.3 `_restoreHeldTokenPoolState(heldTokens)`（L6617-6666；virtual/live 共用）

- 空 return；`metaRows = await dataService.getTokensMetaForRestore(expId, heldTokens.map(tokenAddress))`（ExperimentDataService 每批 200 查 experiment_tokens 选 `token_address, token_symbol, created_at, raw_api_data, creator_address, platform`；失败 error log 返回 []）；`metaByAddr = Map(token_address → row)`。
- 逐 held：`meta = metaByAddr.get(addr) || {}`；`createdAtSec = meta.created_at ? new Date(meta.created_at).getTime()/1000 : null`；
  - `FA.registerToken(addr, {createdAtMs: createdAtSec ? createdAtSec*1000 : undefined, totalSupply: Number(meta.raw_api_data?.totalSupply) || 0, symbol: meta.token_symbol || '', creatorAddress: meta.creator_address || meta.raw_api_data?.creator || null, createTxHash: meta.raw_api_data?.txHash || null, platform: meta.platform || undefined})`；
  - `restorePlatform = meta.platform || (_wsPlatforms().length===1 ? _wsPlatforms()[0] : null)`（双平台缺列→null 不冒充）；
  - `_tokenPool.addToken({token: addr, chain:'bsc', platform: restorePlatform, data_source:'wss', name: meta.raw_api_data?.name || '', symbol: meta.token_symbol || '', created_at: createdAtSec, current_price_usd: null, creator_address: ...})`；
  - `buyTime = _buyTime || Date.now()`；`bpu = buyPriceUsd || 0`；`_tokenPool.markAsBought(addr, 'bsc', {buyPrice: bpu, buyTime})`；
  - `_restoreAnchors.set(addr, {buyPriceUsd: bpu, buyTime, pointType: pointType ?? null})`。

### 8.4 手工交易命令队列（`manual_trade_requests`）

> **权威归属（r5）**：手工队列/手工买卖/锁/HTTP API（字段校验/文案/硬上限/CAS）唯一权威 = `traders-live.md` §4.8.9；本节仅保留引擎侧摘要，若与 traders-live 不一致以 traders-live 为准（DIV-M5-LIVE-001/002/003 安全契约同适用）。

- 消费 `_consumeManualTrades()`（L5214-5269；每 2s interval；virtual 也消费）：
  1. `if (_isStopped || (_isLive && !_trader)) return`。
  2. `client = dbManager.getClient()`（service key）。
  3. `_refreshManualSellLocks(client)`：select experiment_tokens where experiment_id=expId && manual_sell_locked=true → `_manualSellLocks = new Set(rows.map(token_address))`；失败 catch error log「停止卖出锁刷新失败（保留旧镜像继续消费）」。
  4. `_refreshManualBuyLocks(client)` 同构（manual_buy_locked）→ `_manualBuyLocks`；失败 catch log。
  5. 查询 `manual_trade_requests`：select `id, token_address, direction, amount_bnb, sell_pct, cards, status, requested_at`；`experiment_id=expId`；`status in ['pending','executing']`；`order('requested_at',{ascending:true})`；`limit(10)`；error throw「手工交易队列查询失败: …」；空 return。
  6. 逐行（`TTL_MS = 10*60*1000`）：
     - `Date.now() - new Date(requested_at).getTime() > TTL_MS` → 滞留清理：`isCrashed = row.status==='executing'`；UPDATE `{status: isCrashed?'failed':'expired', executed_at: ISO, error: isCrashed?'执行中断（引擎进程崩溃残留）':'排队超时未执行（>10min）'}` CAS `.eq('id',row.id).eq('status', row.status)`；成功 warn log「手工交易命令滞留清理」；`continue`。
     - `row.status !== 'pending'`（executing 未超时，可能本轮正在执行）→ `continue`（跳过防重复）。
     - `await _processManualTradeRequest(row, client)`（逐行串行）。
- `_processManualTradeRequest(row, client)`（L5272-5335）：
  1. `meta = {isManualTrade:true, manualRequestId: row.id, cards: row.cards ?? null}`；`tokenAddress=row.token_address`。
  2. 互斥：`_buyingTokens.has || _sellingTokens.has` → return（留 pending 下轮重试，不判失败）。
  3. CAS 抢占：UPDATE `{status:'executing'}` `.eq('id',row.id).eq('status','pending').select('id')`；无返回（已被抢/清理）→ return。
  4. `token = getToken`；`symbol = token?.symbol || FA.getTokenState(addr)?.symbol || addr.slice(0,10)`；`priceUsd = _manualTradePriceUsd(addr)`。
  5. try：buy → 若 `!(priceUsd>0)` → fail「FA 无该 token 价格状态（引擎未见过该票），手工买拒绝：L1 预成交锚缺失」；否则若 `!token` → fail「token 不在本实验监控池，手工买拒绝（买后状态无法推进）」；否则 `_executeManualBuy(row, token, symbol, priceUsd, meta)`；sell → `_executeManualSell(row, symbol, priceUsd, meta)`；catch → fail error.message。
  6. UPDATE 回写：`{status: result.success?'success':'failed', executed_at: ISO, ...(success ? {result:{tradeId: result.tradeId ?? null, txHash: result.txHash ?? null, qtySold: result.qtySold ?? null, bnbReceived: result.bnbReceived ?? null, priceUsd: result.priceUsd ?? null}} : {error: String(result.reason || '未知失败').slice(0,2000)})}` eq id；info/warn 日志。
- `_manualTradePriceUsd(addr)`（L5341-5349）：`factors=FA.buildFactorMap(addr, Date.now())`；`fromFactors = Number(factors?.currentPrice)||0`；>0 返回；否则 `st=FA.getTokenState(addr)`；`priceBnb=Number(st?.currentPriceBnb)||0`；`bnbUsd=_getBnbUsd()||0`；return `priceBnb>0 && bnbUsd>0 ? priceBnb*bnbUsd : 0`。
- **`_executeManualBuy(row, token, symbol, priceUsd, meta)`**（L5356-5442）：
  - `row.cards != null && !_cardsEnabled` → fail「卡牌机制未启用（positionManagement.perCardBNB 缺失），cards 手工买拒绝」。
  - signal：`{action:'buy', tokenAddress, symbol, chain:'bsc', price:priceUsd, ...(row.cards!=null ? {cards: row.cards} : {manualAmountBnb: Number(row.amount_bnb)}), strategyId:null, strategyName:'手工交易', reason: row.cards!=null ? '手动买入 X卡' : '手动买入（显式金额）', timestamp: new Date()}`。
  - `_buyingTokens.add(addr)`；latency begin；`_startNativeBalancePrefetch`；`_prefetchLiveNonce`；`_saveManualSignal(signal,row)` → `{signalId, signalRow}`（构造 TradeSignal：metadata `{isManualTrade:true, manualRequestId:row.id, cards: row.cards ?? null, price: signal.price ?? null, strategyId:null, strategyName:'手工交易'}`；confidence `signal.confidence || 0.9`；save await；`_registerSignalRow`）；`result = await _executeBuy(signal, signalId, {...meta, signalId})`；success：`execPriceUsd = result.priceUsd || priceUsd`；`markAsBought(addr,'bsc',{buyPrice:execPriceUsd, buyTime:Date.now()})`；`FA.setBuyState(addr,{buyPriceBnb: faState?.currentPriceBnb || 0, buyPriceUsd:execPriceUsd, buyTime:Date.now(), buySignalAt: signal.timestamp ms, buyExecutedPriceBnb: result.priceBnb ?? null})`；`FA.markBoughtByPointType(addr, signal?.metadata?.pointType?.type || null)`（无→null）；`_resetAccountRecheckFor`/`_resetGmgnEntryFor`（不迁 no-op）；`_recordGmgnEntryBuyObs`（不迁 no-op）；live `_queueTokenStatusWrite('bought')` 不 await / virtual await；`await _finalizeManualSignal(signalId, signalRow, result)`（`_updateSignalStatus` catch error log「手工 signal 终态更新失败…交易结果不受影响」）；return result；finally 删 buying、清 prefetch、latency。
  - **与策略买入路径差异**：不走 `_evaluateBuyPath`（无策略评估/门层/卖过滤/门链/T110/premise 确认/`markEntryActivity`/`markEntryWeakZhuang`/`markRebought`/毕业竞态补卖/burst arm/`recordStrategyExecution`）；`buySignalAt=signal.timestamp`；买价锚 `buyPriceBnb = 当前 FA state 价`（不是 fire 价）；不记卡? 卡账本由 `_executeBuy`（cardsEnabled && manualAmountBnb==null → 记卡）处理；`_executeBuy` 成功后 `_roundLedger` 开轮（`_executeBuy` 内部）；手工买无 pointType → 各类点类型相关卖腿惰性（`boughtByPointType=null`）。
- **`_executeManualSell(row, symbol, priceUsd, meta)`**（L5452-5544）：
  - `!_isLive && !(priceUsd > 0)` → fail「virtual 无有效价格（断流/FA 无状态），手工卖拒绝：0 价卖出记 0 所得=脏数据」；`row.cards != null && !_cardsEnabled` → fail；`sellPctNum = Number(row.sell_pct)`；`reason='手动卖出 100% 余仓'`；`row.cards != null`：`tokenCards=_tokenCards.get(addr)||0`；`<=0` → fail「卡账本为 0（无卡可卖），cards 手工卖拒绝」；`soldN=Math.min(row.cards, tokenCards)`；`sellPctNum = soldN >= tokenCards ? 1 : soldN/tokenCards`；`cardTrade={cards:soldN,before:tokenCards,after:tokenCards-soldN}`；`reason='手动卖出 X卡（余卡 Y）'`；否则若 `_cardsEnabled`：`pct = finite(sellPctNum)&&>0&&<=1 ? sellPctNum : 1`；`tokenCards=_tokenCards.get(addr)||0`；若 `tokenCards>0 && pct>=1` → `cardTrade={cards:tokenCards,before:tokenCards,after:0}`；部分比例卖 cardTrade null；
  - `signal = {action:'sell', tokenAddress, symbol, chain:'bsc', price: priceUsd || 0, sellPercentage: (finite&&>0&&<=1)?sellPctNum:1, ...(cardTrade?{cardTrade}:{}), strategyId:null, strategyName:'手工交易', reason, timestamp:new Date()}`；
  - live：`gi = await _liveGraduatedInfo(addr)`；`gi.graduated` → gang intercept（不迁 false）→ `traderOverride = await _ensurePcsTrader()` + info「毕业票手工卖路由 PCS V2 外盘」；
  - `_sellingTokens.add`；latency；`if (_isLive) _prefetchLiveNonce()`；`_saveManualSignal(signal,row)`；`result = await _executeSell(signal, signalId, {...meta, signalId}, traderOverride)`（**四参，带 traderOverride**）；`await _finalizeManualSignal(signalId, signalRow, result)`；return result；finally 删 selling + latency。
  - **注意**：手工卖不经过 `_evaluateSellPath`/确认窗/卖过滤门/策略冷却；`_executeSell` 仍更新卡账本/轮账本/全清 sold/clearBuyState/disarm external；`_manualSellLocks` 不拦手动队列卖（仅拦自动卖）；`_executeSell` 失败 live 冷却/连败仍生效（externalDisposal graduatedManual 分流）。
- **`_saveManualSignal`**（L5549-5574）：`TradeSignal({experimentId, tokenAddress, tokenSymbol: symbol, signalType: action.toUpperCase(), action: action.toLowerCase(), confidence: signal.confidence || 0.9, reason, chain, metadata:{isManualTrade:true, manualRequestId:row.id, cards:row.cards ?? null, price:signal.price ?? null, strategyId:null, strategyName:'手工交易'}, createdAt: signal.timestamp || new Date()})`；`signalId = await tradeSignal.save()`；`signalRow = tradeSignal._insertedRow || null`；`_registerSignalRow(signalId, tradeSignal._insertedRow)`。
- `_finalizeManualSignal(signalId, signalRow, result)`（L5578-5585）：`await _updateSignalStatus(signalId, result?.success ? 'executed' : 'failed', result, signalRow)` catch error log。
- 手动锁语义：`_manualSellLocks` 重建 Set 失败保留旧镜像（保守多拦）；`_manualBuyLocks` 同；买锁在 `_runBuyEvaluation` 入口 + `_evaluateBuyPath` 执行前双拦截（前者静默、后者写 signal failed + warn）。

### 8.5 新代币回调、语料（不迁）、守护、市场截面、统计与快照

- **`_handleNewToken(info, platform='fourmeme')`**（L6095-6117，**B7 修正**）：`tokenKey = info.token + '-bsc'`；`_seenTokens.has` return；add；`record = platform==='flap' ? _buildFlapTokenRecord(info) : platform==='gang' ? _buildGangTokenRecord(info) [不迁] : _buildFourMemeTokenRecord(info)`；`try { await dataService.saveToken(expId, record) } catch(error) { error log「新代币落库失败」; return }`；**`saveToken` 永不 throw，内部 catch 返回 bool（见下）；`_handleNewToken` 不检查返回值、不因 false 提前返回，随后无条件继续 `_enrichCorpus(info, platform)`（fire-and-forget）**。
  - `ExperimentDataService.saveToken(experimentId, token)`（L638-696，B7）：构造 insertData：`experiment_id, token_address: token.token, token_symbol: token.symbol || '', blockchain: token.chain || 'bsc', platform: token.platform || 'fourmeme', data_source: token.data_source || null, discovered_at: new Date(token.created_at * 1000).toISOString(), status: token.status || 'monitoring'`；条件加 `raw_api_data`、`contract_security_raw_data`、`creator_address`（truthy）；**自动提取**：`if (token.raw_api_data) { try { materialId = extractNarrativeMaterialId(token.raw_api_data); if (materialId) insertData.narrative_material_id = materialId; } catch(err){ warn } }`；`insert` 返回 `error.code==='23505'` → **返回 true**（已存在容忍）；其它 error → throw 进 catch → `this.logger.error('DataService', '保存代币失败:', …)` → **返回 false（不抛出）**；成功 → 返回 true。
  - **Rust 决策（B7 选 (a)，parity）**：保留轻量纯函数 `extract_narrative_material_id(raw_api_data)` 及 `narrative_material_id` 落列（不依赖叙事分析引擎/LLM/网络）；函数精确优先级（JS `src/narrative/utils/material-id-extractor.mjs`，纯 URL 提取+分类）：① Twitter 推文/社区 ID（`/(?:x\.com|twitter\.com)/[^/]+/status/(\d+)/i` → 纯数字；`/i/communities/(\d+)`）；② Twitter 账号 `tw:<lower username>`（排除 `i/search/explore/home/settings`）；③ Binance Square `bs:<id>`（`/square/post/(\d+)`）；④ 独立网站 `web:<hostname>`（去 `www.`、去 locale 前缀与尾斜杠；非独立域名黑名单 `t.me,telegram.org,discord.gg,discord.com,pancakeswap.finance,pancakeswap.com,uniswap.org,dexscreener.com,dextools.io,geckoterminal.com,ave.ai,birdeye.so,jupiter.ag,raydium.io,google.com,bing.com,baidu.com,facebook.com,linkedin.com,tinyurl.com,bit.ly,t.co,lnkd.in,four.meme,pump.fun,moonshot.money`；有路径 `web:host+path`）；⑤ 视频 `video:{yt|dy|tt|bili}:<id>`（YouTube > 抖音 > TikTok > Bilibili，含频道/用户主页前缀 `yt:ch:`/`dy:user:`/`tt:user:`）；⑥ 其它 `wb:/xhs:/ig:/wx:`（微博、小红书、Instagram、微信）；无 URL/无命中 → null。fixture：fourmeme 无 URL → null；flap `meta:'https://ipfs.io/ipfs/QmTest'` → `web:ipfs.io/ipfs/QmTest`；tweet/account/bs/yt/dy/tt/bili/wb/xhs/ig/wx 各至少 1 正例（QA 探针已测前两）。**若 Lead 后续改为不写该列（选项 b），须登记 divergence + M6 读取影响；当前按 (a)。**
  - FourMeme record（L6120）：`{token, symbol: info.symbol||'', chain:'bsc', platform:'fourmeme', data_source:'wss', created_at: Math.floor(info.blockTimeMs/1000), raw_api_data:{source:'wss_token_create', name, symbol, totalSupply, creator, requestId, blockNumber, txHash}, creator_address: info.creator, status:'monitoring'}`。
  - Flap record（L6144）：`{token, symbol, chain:'bsc', platform:'flap', data_source:'wss', created_at: Math.floor(blockTimeMs/1000), raw_api_data:{source:'wss_token_create', name, symbol, totalSupply: 1e9, creator, nonce, eventTs: info.eventTsSec, meta: info.meta, taxToken: info.taxToken, blockNumber, txHash}, creator_address, status:'monitoring'}`。
  - gang record（L6175）不迁。
  - `_enrichCorpus`（L6208-6230）**不迁**（`TokenCorpusEnricher`/`IpfsCacheWriter` Gate 0）：JS 原本 fire-and-forget 调 `enricher.enrich(token, platform, info.meta)` → `dataService.updateTokenCorpus(expId, token, corpusFields)`（合并 raw_api_data + 提取 material id；`updateTokenCorpus` 内 `extractNarrativeMaterialId(merged)` 也写列）；Rust 不调 enricher/`updateTokenCorpus`、不写语料字段/不更新 raw_api_data；`corpusEnrich` base 默认 true 不触发 Gate0（E10）；差异已登记 **DIV-M5-CORPUS**（§3.7 S11；Lead 已登记 commit `0e15cda0`）；M6 读旧 `raw_api_data` 兼容。
- **`_checkWssDownGuard()`**（L6318-6358；60s interval）：`if (_status !== RUNNING || _isStopped) return`；无 collectors return；遍历 collectors：`last = c.getLastMessageAt()`；`since = last || c.stats?.startTime || null`；若 last anyLast=true；无 since continue；anyAnchor=true；`silentMs = Date.now()-since`；取 worst；若 `silentMs >= _wssSelfHealMs` → `c.forceReconnect()`（try/catch error log「强制重连失败」）；`if (!anyAnchor) return`；若 `worstSilentMs >= _wssDownThresholdMs`：`if (!_wssDownFlagged)` → 置 true、error log「WSS 断流（无消息心跳）超过阈值，实验状态置为 wss_down」、`await _updateExperimentStatus('wss_down')`；`else if (_wssDownFlagged && anyLast)` → 置 false、info「WSS 已恢复收数，实验状态回写 running」、`await _updateExperimentStatus('running')`。
- **`_captureMarketRegimeSnapshot()`**（L1855-1879；60s）：`snap = FA.computeMarketSnapshot(Date.now())`；`!snap` return；行 `{ts: new Date(snap.minuteKey*60000).toISOString(), newborn_count_1h: snap.newborn1h, rocket_rate_30m: snap.rocketRate, young_mean_ret_30m: snap.youngMeanRetPct, death_rate_30m: snap.deathRate, flow_bs_ratio_10m: snap.flowBsRatio, cohort_n: snap.cohortN, flow_buy_bnb: snap.flowBuyBnb, flow_sell_bnb: snap.flowSellBnb, fed_age_ms: snap.fedAgeMs, source: expId}`；`dbManager.getClient().from('market_regime_snapshots').upsert(row)`；catch `_marketRegimeWriteFails++` + error log「快照落表失败（累计 N）」。
- **`getStats()`**（L6669-6700）：返回 `{engine:{id, mode, status, loopCount, isLive, walletAddress: isLive ? _walletAddress : null, bnbUsd: isLive ? _getBnbUsd() : null, sellCooldown: isLive ? _sellCooldownUntil.size : 0}, metrics:{...metrics}, collectors: _collectors.map(c=>({platform:c._platformLabel, lastMessageAt:c.getLastMessageAt(), stats:c.getStats()})), senderResolver: _senderResolver?.getStats?.() ?? null, eventWriter: _eventWriter?.getStats?.() ?? null, factorAggregator: _factorAggregator?.getStats?.() ?? null, tokenPool: _tokenPool?.getStats?.() ?? null, debouncePending: _buyDebouncer?.size ?? 0, sellDebounce: _sellConfirmDebouncer ? {pending:_sellConfirmDebouncer.size, ..._sellConfirmDebouncer.stats} : null, buying: _buyingTokens.size, selling: _sellingTokens.size, tokenLocks: _tokenLocks.size, wssDownFlagged: _wssDownFlagged, balance: currentBalance}`。
- **TokenPool 监控淘汰 `_evictStaleMonitoringTokens()`**（L3873-3904；prune interval）：`_tokenPoolEvictMinAgeMs == null || !(>0)` → 0；`now=Date.now()`；protected set = holdings lower + buyingTokens lower + sellingTokens lower + `_buyDebouncer.pending` keys lower + `_sellConfirmDebouncer.pending` keys lower + `_restoreAnchors` keys lower；遍历 `_tokenPool.getAllTokens()`：仅 `status==='monitoring'`；`ageMs = now - token.createdAt*1000`；非有限或 `< minAgeMs` skip；`addr=lower`；protected skip；`_tokenPool.removeToken(token.token, token.chain)`；evicted++；info「监控超时票淘汰 | … age=…h」；return evicted。
- **`_buildTokenInfo(token)`**（L6363-6375）：`platform = token.platform || this._wsPlatforms()[0]`；`{address: token.token, symbol, name: token.name || '', chain: token.chain || 'bsc', platform, launchAt: token.createdAt || null, innerPair: token.token + (platform==='flap'?'_fl':platform==='gang'?'_ga':'_fo'), pairAddress: token.pairAddress || null}`（legacy preBuy 用；Rust 不迁；仅 Flap 子类覆写不迁? Flap 的 `_buildTokenInfo` 也无 name、`_fl`——不迁）。
- **`_evaluatePermanentBlock(preBuyCheckResult, condition)`**（L6378-6412）：legacy 表达式求值（NOT/AND/OR 替换、new Function、模块级 FIFO 1000 `_permBlockFnCache`、异常 fail-open）——**Rust 不迁；`permanentBlockCondition` 非空 fail-fast**；`_test_permanent_block_cache` 为 JS 参考。
- **`_premiseEvaluateSellPath`**（L3767）：`return this._evaluateSellPath(token.token, factors, null)`（实时）。
- **`_ownWalletAddresses()`**（L3826）：live `_walletAddress ? [_walletAddress] : []`（burst 承接排除）。
- **`_handleNewToken` 的 `_seenTokens` 重启不恢复**（重启后新 token 事件才会落；旧持仓恢复走 `_restoreHeldTokenPoolState`；`experiment_tokens` 已有行由 `saveToken` 的 23505 容忍? 注意 JS `saveToken` 行为见 ExperimentDataService；M5 不做去重 DB 容错以外的处理）。

---

## 9. TokenPool、PortfolioManager、Entities、RoundSummary、实验状态

### 9.1 `TokenPool`（`src/core/token-pool.js`）

- 构造：`constructor(logger, priceHistoryCache=null, holderHistoryCache=null, config={})`；字段 `pool=new Map()`（key=`${token}-${chain||'bsc'}`）；`observationWindowMinutes = config.observationWindowMinutes || 20`；`maxAge=obsWindowMs=20*60*1000`；**N5：读取 `config.stagnationCheck`（不是 `config.stagnation`）** → `stagnationConfig={enabled: stagnationCheck.enabled!==false, minDurationMs:(stagnationCheck.minDurationMinutes||5)*60*1000, minDataPoints: stagnationCheck.minDataPoints||15, priceChangeThreshold: stagnationCheck.priceChangeThreshold!==undefined ? stagnationCheck.priceChangeThreshold : 1.0}`；`logger`、缓存引用。
  - FourMeme：`new TokenPool(this.logger)`（config 缺省→20min/stagnation 默认）；Abstract 初建 `new TokenPool({blockchain})` 随后被覆盖；Rust 合并为一次构造（logger + 默认 config；注意 Abstract 传 `{blockchain}` 时 JS logger 是对象无 info/debug，若走 Abstract 路径 logger.debug 会 TypeError？实际日志调用 `this.logger.debug`——Abstract 传对象 `{blockchain}` 无 debug，`addToken` 调 `this.logger.debug` 会抛！但 FourMeme/Backtest 都覆盖 TokenPool 或在构造后才用；Backtest 也覆盖。Rust 按实际生效构造）。
- `addToken(tokenData)`（L35-117）：存在同 key → false；解析 `current_price_usd`（>0 才设 currentPrice 否则 null）；`collectionTime=Date.now()`；`rawApiData={...tokenData}`；poolData 键：`token, tokenAddress, chain, name, symbol, platform: tokenData.platform || 'fourmeme', dataSource: tokenData.data_source || null, pairAddress: tokenData.pairAddress || null, createdAt: tokenData.created_at || Date.now()/1000, addedAt: collectionTime, klineData: [], status: tokenData.status || 'monitoring', buyDecision: null, buyPrice: null, buyTime: null, currentPrice, firstPrice: currentPrice, collectionTime, priceHistory: [], highestPrice: currentPrice, highestPriceTimestamp: collectionTime, highestPriceSinceLastBuy: null, highestPriceSinceLastBuyTimestamp: null, highestHolderCountSinceLastBuy: null, highestHolderCountSinceLastBuyTimestamp: null, entryMetrics: null, rawApiData, txVolumeU24h: parseFloat(tx_volume_u_24h)||0, holders: parseInt(holders)||0, tvl: parseFloat(tvl)||0, fdv: parseFloat(fdv)||0, marketCap: parseFloat(market_cap)||0, contractSecurity: contract_security_raw_data||null, creatorAddress: creator_address||null, strategyExecutions:{}, completedPairs: []`；可选 cache addPrice；debug log。
  - **引擎实际调用 `pool.addToken` 由 collector 完成（token_create）**：collector 传 tokenData 含 token/chain/platform/name/symbol/created_at/current_price_usd(可能 null)/creator_address/raw_api_data 等（M4 spec）；`_restoreHeldTokenPoolState` 直接调 addToken（§8.3）。
- `getToken(addr, chain)`：键 `${addr}-${chain||'bsc'}`（**不 lowercase**；调用方传 `'bsc'`；tokenAddress 大小写按原样；PM 持仓键 lowercase——需注意一致性；引擎各入参来自 collector 原地址）。
- 变更方法（引擎/collector 消费）：
  - `markAsBought(addr, chain, buyDecision)`（L241-261）：`status='bought'`；`buyDecision`；`buyPrice=buyDecision.buyPrice`；`buyTime = buyDecision.buyTime ?? Date.now()`（**尊重调用方虚拟/墙钟**）；`currentPrice=buyDecision.buyPrice`；`highestPriceSinceLastBuy=buyDecision.buyPrice`；`highestPriceSinceLastBuyTimestamp=Date.now()`（墙钟 quirk）；`highestHolderCountSinceLastBuy=token.holders||0`；`highestHolderCountSinceLastBuyTimestamp=Date.now()`。
  - `updatePrice(addr, chain, price, timestamp, extraData={})`：currentPrice、首次 firstPrice（null→price）、extraData 数值更新、highestPrice 更新、priceHistory push 并裁 ≤100、可选缓存、`buyTime && extraData.holders!==undefined` 更新 highestHolderCountSinceLastBuy。
  - `markAsSold`：`status='sold'; soldAt=Date.now()`。
  - `markAsExited`（`status='exited'`）；`markTokenStatus`；`removeToken`（delete）；`updateCurrentPrice`；`enrichToken`（legacy AVE；引擎不调）。
  - `getAllTokens()`/`getTokensByStatus(status)`/`getMonitoringTokens()`（monitoring/bought/sold）。
  - `cleanupInactiveTokens(factorResultsMap)`（引擎未调？collector/外部可能；按源码可迁：monitoring ∧ addedAt ≥5min ∧ earlyReturn<5 → `status='inactive'`，返回列表）；`getTokensToRemove()`/`cleanup()`（引擎未调；保留契约：bought/selling 不删；inactive 删；sold：stagnation（enabled && elapsed>=minDurationMs && `_isPriceStagnant`）或 elapsed>=observationWindowMs 删；exited 删；monitoring：`now - createdAt*1000 > maxAge` 删；**引擎不使用；仅外部/测试**）。
  - `initStrategyExecutions(addr, chain, strategyIds)`：重置 `{}` 并为每个 id `{count:0,lastExecuted:null}`。
  - `recordStrategyExecution(addr, chain, strategyId, timestamp=Date.now())`（L730-744）：若 token && strategyExecutions：不存在则建 `{count:0,lastExecuted:null}`；`count++`；`lastExecuted=timestamp`；返回 true；否则 false。
  - `touchStrategyCooldown(addr, chain, strategyId, timestamp=Date.now())`（L757-770）：不存在建；仅写 `lastExecuted=timestamp`（不计 count）；return true/false。
  - `getStrategyExecution` / `canExecuteStrategy` / `getAllStrategyExecutions`（纯读；`canExecuteStrategy` 供策略层/测试；`!maxExecutions`→true；无 execution→true；count < max）。
  - 轮次：`getCurrentRound` = completedPairs.length；`getLastPairReturnRate` = 最后一对 returnRate 或 null；`removeLastCompletedPair(addr, chain, sellTimeMs)`（L943-952）：`pairs.length !== 1` → false；`last` 非空且 `sellTimeMs` finite 且 `last.sellTime <= sellTimeMs && sellTimeMs - last.sellTime <= 300000` → `pairs.pop()` true；否则 false（**只认唯一回合且 5min 内**）；`addCompletedPair(addr, chain, {buyTime, sellTime, returnRate, pnl})` push；`getCompletedPairs`。
  - `getStats`：`{total, monitoring, bought, selling, sold, exited}`。
  - `initialize`：resolve + logger.info。
- **引擎使用点**：`getToken`（几乎全路径）、`addToken`（restore）、`markAsBought`（买成功/restore）、`markAsSold`（全清）、`recordStrategyExecution`（买/卖成功）、`getCurrentRound`/`getLastPairReturnRate`（legacy preBuy/`_evaluatePermanentBlock`；Rust 不迁后仅 `getCurrentRound` 可能用于? 不迁）、`initStrategyExecutions`（`_evaluateBuyPath` 首次）、`addCompletedPair`（全清）、`removeLastCompletedPair`（前提回合撤回）、`getAllTokens`（evict）、`removeToken`（evict）、`getStats`（getStats）、`markTokenStatus`? 不直接；`updatePrice` 由 collector 调（M4）。

### 9.2 `PortfolioManager`（`src/portfolio/core/PortfolioManager.js`）

- 构造（L47-95）：`super()`（IPortfolioManager）；`_events=new Map()`；`ZERO=new Decimal(0)`；`logger=console`（引擎不改？引擎用 `this.logger` 引擎 logger 而非 PM.logger——PM.logger 保持 console；engine 调 PM 有 info console 输出）；`portfolios=new Map()`；`nextPortfolioId=1`；`calculator=new PortfolioCalculator()`；`tracker=new PortfolioTracker({autoSnapshot:false, persistenceEnabled:false})`；`timeAdapter=null`；`_targetTokens=options.targetTokens||[]`；`_blockchain=options.blockchain||'bsc'`；事件转发 `tracker.on('snapshot_created')`/`'value_changed'` → `this.emit`。
- `createPortfolio(initialCash, config)`（L132-178）：`validateConfig(config)`（须对象且 `config.blockchain` 存在否则 throw `配置不能为空`/`必须指定区块链`）；`portfolioId = generatePortfolioId()` = `` `portfolio_${this.nextPortfolioId++}_${Date.now()}` ``；`now=_getCurrentTimestamp()`（timeAdapter 或 Date.now）；portfolio 对象：`{id:portfolioId, cashBalance:new Decimal(initialCash), totalValue:new Decimal(initialCash), positions:new Map(), config:{...config}, metadata:{...config, createdAt:now, updatedAt:now, initialBalance:new Decimal(initialCash)}, trades:[], stopLoss: config.stopLoss || 10, takeProfit: config.takeProfit || 50, createdAt:now, lastUpdated:now, status:'active'}`；`portfolios.set`；`await createSnapshot(portfolioId)`（内存 tracker；不写 DB）；`if (!currentPortfolioId) currentPortfolioId=portfolioId`；logger.info；emit `portfolio_created`；返回 `portfolioId`。
- `setInitialPositions(portfolioId, initialPositions)`（L186-239）：无 portfolio throw；空列表 info return；逐 `{tokenAddress, amount, price, pnl}`：`tokenAmount=new Decimal(amount); tokenPrice=new Decimal(price); tokenValue=tokenAmount.mul(tokenPrice)`；`normalized = lower`；`positions.set(normalized, {tokenAddress: normalized, tokenSymbol: this.getTokenSymbol(addr), blockchain: this.getTokenBlockchain(addr), amount: tokenAmount, averagePrice: tokenPrice, currentPrice: tokenPrice, value: tokenValue, winRate:0, trades:0, lastUpdated: Date.now(), totalCost: tokenValue, totalBuyAmount: tokenAmount, totalBuyValue: tokenValue, pnl: pnl || null})`；`await updatePositionsValue(portfolioId)`（totalValue = cash + Σ amount*currentPrice）。
- `updatePositionsValue(portfolioId, priceData=null)`（L1417-1448）：`totalValue = portfolio.cashBalance`（Decimal）；遍历 positions：`currentPrice = position.currentPrice`；priceData[address] 存在 → `new Decimal(priceData[address])` 覆盖；`position.value = position.amount.mul(currentPrice)`；`totalValue = totalValue.add(position.value)`；`portfolio.totalValue = totalValue`。**不更新 pnl/市值盯市（价格仅 position.currentPrice）**。
- `executeTrade(portfolioId, tokenAddress, type, amount, price, tradingFee = 0.005)`（L660-812）：
  1. portfolio 无 throw `Portfolio ${portfolioId} not found`；`normalized = lower`；`tradeAmount=new Decimal(amount)`；`tradePrice=new Decimal(price)`；`tradeValue=tradeAmount.mul(tradePrice)`；`feeAmount=tradeValue.mul(tradingFee)`；`totalCost = type==='buy' ? tradeValue.add(feeAmount) : tradeValue.sub(feeAmount)`。
  2. `trade = {id: 'trade_'+Date.now()+'_'+Math.random().toString(36).substr(2,9), portfolioId, tokenAddress: normalized, type, amount: tradeAmount, price: tradePrice, tradingFee, feeAmount, totalCost, timestamp: _getCurrentTimestamp(), status:'executed'}`（**注：该 trade 对象只是内存 PM 记录，不写 DB；DB `trades` 行由引擎 Trade 实体写**）。
  3. buy：若 `portfolio.cashBalance.lt(totalCost)` → throw `Insufficient cash balance. Required: ${totalCost}, Available: ${portfolio.cashBalance}`；`cashBalance = cashBalance.sub(totalCost)`；已有 position：`totalAmount = old.amount + tradeAmount`；`totalCostPrev = old.amount*old.averagePrice + tradeValue`；`newAveragePrice = totalCostPrev / totalAmount`；`old.amount=totalAmount; old.averagePrice=newAveragePrice; old.currentPrice=tradePrice; old.lastUpdated=Date.now()`；`old.totalBuyValue = (old.totalBuyValue||0) + tradeValue`；`old.totalBuyAmount = (old.totalBuyAmount||0) + tradeAmount`；否则新 position：`{tokenAddress: normalized, tokenSymbol: getTokenSymbol(normalized), blockchain: getTokenBlockchain(normalized), amount: tradeAmount, averagePrice: tradePrice, currentPrice: tradePrice, value: tradeValue, winRate:0, trades:1, lastUpdated: Date.now(), initialAmount: new Decimal(0), initialValue: new Decimal(0), totalBuyValue: tradeValue, totalBuyAmount: tradeAmount, pnl:null}`。
  4. sell：`currentPosition = positions.get(normalized)`；`currentAmount = currentPosition ? currentPosition.amount : Decimal(0)`；若 `currentAmount.lt(tradeAmount)` → throw `Insufficient token balance. Required: ${tradeAmount.toString()}, Available: ${currentAmount.toString()}`；`cashBalance = cashBalance.add(totalCost)`（`tradeValue - feeAmount`）；`remainingAmount = currentAmount.sub(tradeAmount)`；`remainingAmount.eq(0)` → `positions.delete(normalized)`；否则 `currentPosition.amount = remainingAmount; currentPosition.trades += 1; currentPosition.lastUpdated = Date.now()`（**averagePrice 不改；currentPrice 不改**）。
  5. `await updatePositionsValue(portfolioId)`；`await recordTrade(trade)`（push 到 portfolio.trades）；`emit('tradeExecuted', {portfolioId, trade, portfolio: await getSnapshot(portfolioId)})`（内部 getSnapshot→updatePositionsValue→createSnapshot 内存）；return `{success:true, trade, portfolio: await getSnapshot(portfolioId)}`。
  6. catch：构造 `failedTrade={...trade, status:'failed', error:error.message}`；`await recordTrade(failedTrade)`；`emit('tradeFailed', {portfolioId, trade: failedTrade, error: error.message})`；**throw error**（引擎 `executeTrade` catch 转失败返回）。
- `getPortfolio(id)`：`portfolios.get(id) || null`；`getCurrentPortfolio`；`setCurrentPortfolio`；`getPortfolios`；`createSnapshot(id)` → tracker；`getSnapshot`；`updatePosition`（不用于引擎；0.1% 费与 executeTrade 不同，注意不调）；`deletePortfolio` 等管理方法不涉引擎。
- **数值语义**：全 Decimal；`tradeAmount` 可为 Decimal 原值（引擎传 Decimal 时 `new Decimal(amount)` 恒等）；`add/sub/mul/div/eq/lt/gte` 精确（M1 decimal spec）；`feeAmount`/`totalCost` 精度保留（Decimal 默认 20 位有效数字，`Decimal.set`? 全局配置未改→默认 precision 20/rounding 4? 需对拍；见 §10/§16 OQ-M5-9）。
- **N6 quirk（PM）**：`getTokenBlockchain(tokenAddress)`（L1486-1492）无论地址前缀恒返回 `'bnb'`（`if (startsWith('0x')) return 'bnb'; return 'bnb';`）→ position.blockchain 恒 `'bnb'`（非 `'bsc'`；`setInitialPositions`/新 position 均如此）；M2 C6 已锁，Rust 必须复刻（或登记 divergence）。`portfolio` 对象不维护 `availableBalance/totalInvested/totalPnL/totalPnLPercentage` 字段（undefined）；`position` 无 `symbol/averagePurchasePrice/pnl/pnlPercentage`。
- **事件**：`on/once/off/emit`（L1577-1630）自定义 `_events` Map；引擎不订阅但外部/测试可能；`portfolio_created`、`tradeExecuted`、`tradeFailed`、`snapshot_created`、`value_changed`。
- **IPortfolio 接口/基类**：方法签名与事件；`PortfolioCalculator`/`PortfolioTracker` 为 PM 内部（tracker createSnapshot 内存计算，`persistenceEnabled:false` 不写 DB；引擎自己的 `_createPortfolioSnapshot` 写 `portfolio_snapshots`）。

### 9.3 `Trade`（`entities/Trade.js`，381 行）

- 构造字段：`id = data.id || uuidv4()`；`experimentId`；`signalId = data.signalId || null`；`tokenAddress`；`tokenSymbol`；`tokenId = data.tokenId || null`；`chain = data.chain || 'bsc'`；`tradeDirection = data.tradeDirection || data.direction`；`tradeStatus = data.tradeStatus || data.status || 'pending'`；`success = data.success ?? false`；`isVirtualTrade = data.isVirtualTrade !== undefined ? data.isVirtualTrade : true`；`inputCurrency`；`outputCurrency`；`inputAmount`；`outputAmount`；`unitPrice`；`errorMessage`；`txHash`；`gasUsed`；`gasPrice`；`metadata = data.metadata || {}`；`createdAt = (data.createdAt || data.metadata?.timestamp) ? new Date(...) : new Date()`；`executedAt = data.executedAt || null`。
- `toDatabaseFormat()`（**N6 精确分支**）：`{id, experiment_id, signal_id, token_address, token_symbol, token_id, chain, trade_direction, trade_status, input_currency, output_currency, input_amount: this.inputAmount ? this.inputAmount.toString() : null, output_amount: this.outputAmount ? this.outputAmount.toString() : null, unit_price: this.unitPrice ? this.unitPrice.toString() : null, success, is_virtual_trade, created_at: createdAt.toISOString(), executed_at: executedAt ? executedAt.toISOString() : null, metadata}`——**truthy 判断：数值 0 / 空串 → null**（不是 `String(x)||null` 的字面等价；如 `0` 落 null）；`trade_direction` 等其余字段原样。
- `save()`：`dbManager.getClient().from('trades').insert([dbData]).select()`；error → throw `保存交易失败: ${error.message}`；返回 `data[0].id`。
- `markAsSuccess()`：`tradeStatus='success'`；`success=true`；`if (!executedAt) executedAt=new Date()`；`markAsFailed(msg)`：`tradeStatus='failed'`；`success=false`；`errorMessage=msg`。
- `fromDatabaseFormat` / `fromVirtualTrade` / `fromLiveTrade`（legacy 工厂，引擎当前 `executeTrade` 直接 `new Trade`，不调 fromVirtual）；`toJSON`（含别名 status/direction）；`validate`。
- **引擎写行**：virtual/backtest 经 Abstract `executeTrade` 的 `new Trade`（metadata 含 timestamp → createdAt=信号时刻；success 时 markAsSuccess→executedAt=墙钟/回测墙钟? 回测 M2 说 executed_at = injected Clock（JS 墙钟）；live 显式 `executedAt: new Date()`）；live 行经 `_executeBuyLive`/`_executeSellLive`/`_closeDustPosition` 直接构造 + `_liveSaveTradeRow`（失败只 log 不抛）。

### 9.4 `TradeSignal`（`entities/TradeSignal.js`，269 行）

- 构造：`id = data.id || uuidv4()`；`experimentId`；`tokenAddress`；`tokenSymbol`；`chain = data.chain || 'bsc'`；`signalType`（`'BUY'|'SELL'|'OBSERVE'`）；`action = data.action || signalType?.toLowerCase()`（`buy/sell/hold`）；`confidence`；`reason`；`metadata = data.metadata || {}`；`gmgn_security_raw_data = || null`；`gmgn_token_info_raw_data = || null`；`executed = data.executed || false`；`createdAt = data.createdAt ? new Date(data.createdAt) : new Date()`。
- `toDatabaseFormat()`：`{id, experiment_id, token_address, token_symbol, chain, signal_type, action, confidence, reason, metadata, gmgn_security_raw_data, gmgn_token_info_raw_data, executed, created_at: createdAt.toISOString()}`。
- `save()`：insert select；error throw `保存信号失败: ${error.message}`；`this._insertedRow = data[0]`；返回 `data[0].id`。
- `fromDatabaseFormat` / `fromStrategySignal` / `markAsExecuted` / `getUniqueKey` / `validate`（signalType 必须 BUY/SELL/OBSERVE；action buy/sell/hold）/ `toLogFormat` / `toJSON`（提取 metadata.execution_reason/status/executed_at 到顶层展示键）。
- **引擎写 hit**：信号行 INSERT（buy §5.2/§5.5；sell §5.5/§6.4；manual §8.4；blocked 行 §6.1；normal 丢弃仍落行）；更新经 `_updateSignalMetadata`/`_updateSignalStatus`（§5.6）。

### 9.5 `Experiment`（`entities/Experiment.js`）与 `RoundSummary`

- Experiment：构造 `{id, experimentName, experimentDescription, status:'initializing', config:{}, stats:null, tradingMode, strategyType:'fourmeme_earlyreturn', blockchain:'bsc', klineType:'1m', startedAt:new Date(), stoppedAt, createdAt, updatedAt}`；`fromDatabaseFormat` 映射 snake_case；`updateStatus(newStatus)`（completed/stopped 设 stoppedAt，括号内同步字段）；`updateConfig(updates)` 合并；`toJSON` 脱敏 `config.wallet.privateKey`（删并置 `hasPrivateKey:true`）——M6 展示用；M5 只消费 `id/config/experimentName/initial_capital/blockchain/status` 与 `_updateExperimentStatus` 直接 SQL。
- RoundSummary：当前 `new RoundSummary(experimentId, logger, blockchain)` 创建；仅 `experimentId/logger/blockchain/nativeCurrency/roundData` 字段与方法 `startRound/recordCollectorStats/recordTokenIndicators/recordSignal/recordSignalExecution/recordPosition/recordPortfolio/printToConsole/writeToLog/getRoundData`；**无 `totalSignals/buySignals/sellSignals/executedTrades` 属性** → `getMetrics().summary`/stop 日志这些值为 `undefined`。Rust 按 parity 逐位复刻（§17.1 OQ-M5-7 已闭合：Lead quirk parity）。

### 9.6 `experiment-instance-lock.js` / `TxSeenSignal` / `latency-trace`

- 锁：见 §2.4；锁路径 `os.tmpdir()/richer-js-exp-<experimentId>.lock`；payload JSON `{pid, cmd: process.argv.join(' '), acquiredAt: ISO}`；`isPidAlive`（signal 0，EPERM 算活）；`readPidCmdline`（linux /proc/<pid>/cmdline 替换 NUL 空格 trim；否则 `ps -p pid -o command=`）；`acquired` 3 轮；`lockDeniedMessage` 文案（held/unknown-alive 两模板）。Rust 需等价（`rich`/`cli`）实现，包括 pid 复用识别与 stale 自愈；跨机锁不在范围。
- `TxSeenSignal`（`core/TxSeenSignal.js`，76 行；**B5 修正**）：live WSS 快速回执信号。精确接口：
  - `notify(txHash)`：空 hash no-op；`notifyCount++`；key=`String(txHash).toLowerCase()`；取下该 key waiter 列表并删除条目；`wakeCount += waiters.length`；逐个 `wake(true)`（无 waiter 时零成本）。
  - **`waitFor(txHash, timeoutMs)`**（**方法名 `waitFor`，非 `waitForTransaction`**）：返回 `Promise<boolean>`，**绝不 reject**；key 小写；注册 waiter；`setTimeout(onTimeout, timeoutMs)`；超时从 entry 移除自身（空列表删 key）并 `resolve(false)`；`notify` 唤醒时清 timer 并 `resolve(true)`；live trader 的 `_awaitReceipt` 用 `waitFor(txHash, timeout)` 与回执轮询 `Promise.race`（**不能用「WSS 见过」冒充回执**：revert tx 无事件 log 永不 seen，走原路径）。
  - `pendingCount` getter：当前挂起 waiter 总数；`notifyCount`/`wakeCount` 观测计数。
  - 构造/注入：`_createCollectors` 中仅 `live && _liveTxReceiptViaWss` 才 `new TxSeenSignal()`；collector `_onTickEmitted = txHash => _txSeenSignal.notify(txHash)`（collector `_emitTick` 开头先于 sender 回查同步发）；每个 trader `trader.txSeenSignal = _txSeenSignal`；virtual/backtest 恒 null；`_test_tx_seen_receipt` 50 断言。
- `latency-trace`（`core/latency-trace.js`）：模块级 Map + perf_hooks 直方图；引擎调用点：`latencyTrace.begin/mark/markActive/finish/attachSignalId/noteFire/noteFactorUpdated/summarize/eventLoopLagP99Ms/startEventLoopMonitor`；输出日志 `LatencyTrace` + 排队写 metadata.latencyTrace；**只观测，不进决策**（M2 §7.1 外类）；Rust 可实现等价观测或按 M2 观察字段不进 exact；单测 `_test_latency_trace` 27 通过。

---

## 10. 与 BacktestEngine 的共享 / 差异（virtual / live / backtest 三态同源）

### 10.1 共享模块与接口（**单一实现归 `richer-engine`**；`richer-backtest` 依赖复用，不得双实现 — B9）

> 归属与落盘顺序（与 M2 §9.1/§9.2 就绪门 3 对齐）：**唯一 crate = `richer-engine`**；`richer-backtest → richer-engine` 单向依赖（**禁止反向**）。按 M2 §9.2 门 3，`richer-engine::abstract::{strategy_pack, gate_orchestrator, premise, hard_exit, sell_gate_wrapper, status}`、`richer-engine::ledger`、`richer-engine::token_pool`、`richer-engine::entities` 由 **M2-T3/T5/T6/T7 按冻结表先行落地并冻结接口**，M5 直接复用；**M5-T1 只补 M2 未覆盖缺口**（`factor_adapter`、M5 专属 `abstract::{config, lifecycle, buy_path, sell_path, fp_retry, signal_queue, scans, recovery, external, live, virtual, manual}`、`lock`、`tx_seen`、`latency`），**不得在 `richer-backtest` 或 M5 另建第二份 TokenPool/PM/entities/strategy_pack**。

- **`richer-engine::factor_adapter`（唯一适配器，M3 `point-type-routing.md` §7.4 / Lead Q2 已裁定；B9 新增）**：
  - 职责：FA `FactorMap` → 策略 `FactorResults`（`FactorObject`/`JsValue`）；每评估帧**恰转换一次**（`EvalFrame::from_fa_fire_map`），帧内 29 类型分类/snapshot/统一门层/FP/AF/cheat/BP/trendFactors 全部共享同一 `FactorResults`；`fpRetry` 重评帧、`premise` 确认帧各自建新帧一次；`richer-analysis` 只接 `&FactorResults` 不调适配器；`richer-strategy` 不依赖 `richer-fa`；`richer-fa` 只依赖 `richer-core`。
  - 映射：`Number(f64)→JsValue::Number`（保留 NaN/±Inf）、`Str→String`、`StrOwned→String`、`Null→Null`、`Undefined→Undefined`、**缺失键不插入**（`IS NULL` 与键缺失在比较/IS NULL 同为 true，snapshot 收录差异按 M3）；键序=FactorMap 插入序。
  - 验收：`ConversionCounter` 断言一次 fire 链路调用=1、`classify_point_type_with` 内零 `FactorMap`/JSON 重建、29 类型扫描不重建 490 键 map；fixture `fa_factor_adapter.json`（缺失/null/undefined/NaN/±Inf/string/键序；复用 M1 `$jsNumber`/`$jsUndefined`；M3 §10.8 同源）。M2 复用同一模块（M2 §9.1 S7 同步项）。
  - 消费点：M5 买 fire 因子表（`buildFactorMap`→frame）、`fpRetry` 重评帧、`premise` confirm-gate/premise 扫描帧、`recheckCondition`（Jev 不迁；纯条件复评同帧）；M2 复用。
- **`richer-engine::abstract::strategy_pack`**：`_resolveStrategyPack`（解析/审计/pointType/sellPointTypes/premise/去抖/sellKind/Gate0 入口；DB 经 `StrategyPackRepo`）、`_buildStrategyConfig`、策略腿组装/白名单、Gate0 判定入口（调用 M3 `gate0.rs` + unified 完整性，§3.6）。
- **`richer-engine::abstract::gate_orchestrator`**：`_gateLayerEvaluate`（GL2 编排 + `_gateLayerPullTicks` 接缝）、`_classifyPointType`、`_pointTypeCardQuotaFor`、`_fpRetry*`（重评编排，依赖 core `FpRetryTracker`）、`fpRetry` 登记/tick/续跑、`t189SbwBurst`/TPA 惰性/FA 投影/BP 行接缝。
- **`richer-engine::abstract::premise`**：`_premise*` 引擎胶水（arm/observe/confirmGate/scan/due/unbalance/yields/revert；依赖 `richer-strategy::entry_premise` + FA premise state）。
- **`richer-engine::abstract::hard_exit`**：`_firstBlockExitHit/Strategy`、`_noBuyExitHit/Strategy`、`_slamNoCoverExitHit/Strategy`、`_postFillWashExitHit/Strategy`、`_postFillRtWaveExitHit/Strategy`、`_stopLossHit`、burst/graduation/external strategy 构造（与 M2 共用判定）。
- **`richer-engine::abstract::sell_gate_wrapper`**：`_initFactorSellFilter`/`_factorSellFilterEvaluate`/`_sellDebounceTypeKey`/`_persistFactorSellFilterSignal`（依赖 M3 `sell-gate-layer`/`factor-sell-filter`）。
- **`richer-engine::abstract::status`**：`_updateSignalStatus`/`_updateSignalMetadata` 语义（写后端由引擎/缓冲注入）、`_updateExperimentStatus`、`_createPortfolioSnapshot`、`stats` 写回、`signal_queue`/缓存语义（M5 真实实现；M2 覆写进 WriteBuffer）。
- **`richer-engine::abstract::signal_queue` / `buy_path` / `sell_path` / `scans` / `recovery` / `external` / `live` / `virtual` / `manual` / `config` / `lifecycle`**：M5 实时/虚拟专属编排（`buy_path`/`sell_path` 的共享决策段被 M2 复用；M2 主循环/装载仍自持）。
- **`richer-engine::ledger`**：`PortfolioManager` + Calculator/Tracker + `IPortfolio`；`_tokenCards`/`_roundLedger`/`_cumLossTotals`/`_tokenLocks` 记账语义；`_calculateBuyAmount`/`_buyAmountFor`（差异见 §10.2）。
- **`richer-engine::token_pool`**：`TokenPool` 全量（含状态机/策略执行计数冷却/completedPairs/evict/cleanup）。
- **`richer-engine::entities`**：`Trade`/`TradeSignal`/`Experiment`/`RoundSummary`（行形状与注入 Id）。
- **M1 纯状态机**（`richer-core`）：`TickDebouncer`、`SellConfirmDebouncer`、`BuySignalThrottle`、`FpRetryTracker`、`sell-debounce`、`platforms`；`richer-strategy`：`entry-premise`（owner 统一为 `richer-strategy`；M2 §9.1 已于 `0b039f8c` 同步为 `richer-strategy`，§3.7 S6 已闭合）。
- **M3 纯函数/决策核**：`gate-layer`、`sell-gate-layer`、`factor-sell-filter`、`stall-sell-leg`、`burst-cooldown-exit`、`point-type-router`、`sell-point-type-router`、`FactorBuilder`（`richer-fa`；M1 需补权威 §17 OQ-M5-16）、TPA/FP/cheat/BP services 契约、`richer-strategy::strategy::gate0`（E2）。
- **接口冻结点**：Repository traits（experiments/strategy_library/trades/strategy_signals/experiment_tokens/executors/manual_trade_requests/wss_events/portfolio_snapshots/market_regime_snapshots/`token_narrative`（不迁）/`token_profiles` 只读）、Clock/IdGenerator/Rng、FATrait + FactorEventSource、GateServices trait、StrategyEngine trait、Collector/Trader/ExternalMarket 接口、CryptoUtils/ChainRpc/PriceOracle、Logger/AlertSink/EventSink、TimerScheduler、LockManager、EnvConfig（§11.1）。

### 10.2 三态差异矩阵（补充 M2 §6.1；本文实时/虚拟列为权威）

| 维度 | BacktestEngine（M2） | virtual（FourMeme/Flap） | live（FourMeme/Flap） |
|---|---|---|---|
| 数据源 | DB ticks/`case_ticks` → `_ticks` 回放；无 collector | 进程内嵌 WSS collectors 回调（FA 内存直喂）；DB 仅持久化 | 同 virtual + 真实链上交易/外盘 watcher |
| 时钟 | 全虚拟 tick timestamp + BlockClock vt；`fireTs`/`nowTs` 虚拟 | tick block_time 到达时刻 + 墙钟 `Date.now()`（去抖 real timer/扫描/止损/收盘均墙钟） | 同 virtual（`executedAt` 真实墙钟；WSS 快速回执） |
| 主循环 | `_runMainLoop` tick 循环 + `_replayYield` + 虚拟 1s 节流扫描 + 收尾强平（`start()` 等整段回放返回） | `start()` → `_runMainLoop()` **注册 collectors + intervals 后立即返回**（§2.4 B4）；无 tick 循环；保活靠定时器/collector 事件循环 | 同 virtual + liveSync/intervals |
| 买评估 | TickDebouncer virtual（`advance(tickNow)`+`touch(tick,touchTs)`；blockClock 缺省开→按块）；`_runBuyEvaluation(addr,tick,fireTs)` | TickDebouncer real（setTimeout debounce/maxWait）；`_signalGatePerTickEval` 缺省 false（可显式 true 研究）；`_runBuyEvaluation(addr,tick)` 用 Date.now | 同 virtual |
| 买路径差异 | 幂等 `opts.resume`; 无 `_narrative*`/preBuy/GMGN；`_writeNormalSignals` 开关缺省不写 normal；`_signalGateReal` 缺省排除 signalGate 腿（零买）；写缓冲 | 总有 signalGate 真链路（统一门层 v2）；normal 丢弃**仍落 signal 行**并写 blocked metadata；live 异步信号 INSERT/写队列；无 `_writeNormalSignals` 开关 | 同 virtual + live 执行/预取/异步队列 |
| 卖确认窗 | virtual `advance(tickTs)` + 收尾 `lastTickTs+maxSellDebounceMs+1`；死票不强制 fire | real 定时器：debounce timer/maxTimer 到点强制 fire（死票逃生）；`_onSellDebounceFire` 重读因子 `Date.now()` | 同 virtual |
| 成交模拟 | 同步立即成交；PM fee 0.005、滑点 0、价格=信号价；`_calculateBuyAmount` 内联卡/额度+现金门；`_executeBuy/_executeSell` 自增 metrics | 同步 PM 会计（fee 0.005）；`_calculateBuyAmount` = `_buyAmountFor`+现金门；**不增 metrics**；`_roundLedger` 记 USD；`processSignal` 统一入口 | 真实链上（trader 实现）：余额差/税币/gas 竞价/nonce/minOut/熔断/回执；PM 记账 fee=0；USD 名义；`_liveRecordTrade` 对账重试/钳制 |
| 持仓/账本 | PM + `_roundLedger` + `_tokenCards` | 同 PM + `_roundLedger` + `_tokenCards` + 重启恢复 `_loadHoldings` | 真实钱包 + PM + `_loadHoldingsLive` 链上对账 + `_reconcileLiveCash` |
| 信号时间戳/写 | `created_at` = 虚拟 fire/nowTs；trade `created_at`=metadata.timestamp 虚拟；`executed_at` = 注入 Clock（JS 墙钟） | 墙钟；signal created_at = new Date()（fire 墙钟）；trade created_at=metadata timestamp（=signal 时刻）；executed_at=markAsSuccess new Date()（墙钟） | 墙钟；live 异步 INSERT；trade executedAt=new Date()；signalRowReady wait |
| 信号落库 | `BacktestWriteBuffer` 缺省开；`_updateSignalMetadata/_updateSignalStatus` override 进 buffer；normal 缺省不写 | 进程内缓存 + 直接/排队 UPDATE；live 异步 INSERT + 串行 metadata 链 + insert wait；status 终态后删缓存 | 同 virtual |
| signalGate 门链 | `signalGateReal` 缺省 false 排除；true 真调统一门层（persist:false/settleDelayMs:0/mem pullTicks/anchorMs=nowTs） | 永远真调统一门层（v2） | 同 virtual |
| 叙事/Jev/preBuy/GMGN | Gate 0 fail-fast（§2.7） | Gate 0 fail-fast（§3.6）；默认关服务零调用 | 同 virtual |
| 毕业 | DB graduation 事件按虚拟 ts 消费 + 收尾强平；买入成功补卖 | collector `onGraduation` 事件驱动（非 live → `_emitGraduationSell`）+ 买入成功补卖 + 兜底扫描；live → TG 告警 + 外盘 watcher 接管（不自动内盘卖） | live 同上 + PCS 路由/外盘回撤 |
| 断流/stall/burst/premise | 虚拟 1s 驱动 + 收尾 320s 追赶；stall 腿签名 | 实时 1s setInterval（stalled/burst/premise 各自）；`_stalledScanAfterSec` 45；断流兜底扫描 30s/stopLoss.scanInterval | 同 virtual |
| 硬出口开关 | T412 `sellHardExitsEnabled`（回测 wsConfig） | `sellHardExitsEnabled`（ws 段）再 `_applyWsConfig` | 同 virtual |
| 外盘接管 | 零接线 | 仅 live | 仅 live（externalMarket 配置；M4 watcher） |
| 手工交易 | 无 | `_consumeManualTrades` 2s 消费（virtual 也消费） | 同 virtual（live 真实成交） |
| 市场截面/统计/快照 | 快照虚拟时钟节流；stats 收尾写；`getStats` 另 | `_createPortfolioSnapshot` 30s interval；stats interval；`market_regime_snapshots` 60s；`getStats` | 同 virtual |
| 结束 | 自动 completed/failed；收尾强平；无 `_syncHoldings` | 持续运行直到 stop；停机快照+status stopped | 持续运行；停机快照；不自动平仓 |

### 10.3 共享陷阱（M2 B5/§8 已锁，M5 必须同修/同复刻）

- **`holding?.averagePurchasePrice` 恒 undefined**（PM 字段名 `averagePrice`）→ `buyPrice` 恒回落 `token.buyPrice`（最后买入价）。**Rust 不得“修正”为 averagePrice**。
- **`getAllHoldings()` 依赖 PM positions Map 插入序**（首次建仓序；delete 后重插尾）；遍历卖/止损/强平/毕业/快照顺序不得排序（IndexMap）。
- **`token.buyTime` 时钟域**：virtual/live 传 `Date.now()`；回测传虚拟 `nowTs`；`markAsBought` 尊重传入；`holdDuration` 在卖信号中= `(now - token.buyTime)/1000`（real 引擎 `now=Date.now()`）。
- **`roundLedger` 与 PM cash 费用口径**：virtual 买入 `amountInBNB` USD 名义；PM 扣 `tradeValue*1.005`；轮账本按名义（不含费）；M2 已锁。
- **`_updateSignalStatus` 的 `executed_at` 用墙钟**（回测 M2 用注入 Clock 的契约覆盖；M5 real 用真实墙钟→Rust 注入 Clock 便于确定性测试，但生产墙钟语义）。`execution_reason` reason 覆盖 message。
- **`normal` 丢弃路径**：M2 缺省不写 signal 行（`writeNormalSignals=false`）；M5 写行且 `execution_status:'blocked'`、**不调 `_updateSignalStatus`**（**Lead 裁定 OQ-M5-5 已闭合**；M2 自身保留缺省不写行，差异在 **spec 内登记**〔M2 §6.2/§12.1 C23 + §3.7 S5〕，**非 `divergence.json` 条目**）。
- **回放内部 `failed` 实验状态不写 `stopped_at`**（`_updateExperimentStatus('failed')` → `{status, updated_at}`）；**启动期失败**（main.js catch → `ExperimentFactory.updateStatus('failed')`）写 `{status:'failed', stopped_at}`（无 `updated_at`，两次 Date 取第二）；M2 §5.2.5/C6 同步区分。
- **`_roundSummary` 名存实亡**：M2 C6/§9.5 同；`getMetrics().summary` undefined。
- **`RoundSummary` / `metrics` 计数 quirk**：**Lead quirk parity 已闭合（OQ-M5-6/7 关闭）：默认逐位复刻**（metrics 恒 0；RoundSummary 无统计字段；`_eventRecordingConfig` 仅构造读取）。
- **`preBuyCheckResult.reason`**：JS/M5 纯跳过路径写 `preBuyCheckResult={canBuy:true, checkReason:'跳过购买前检查'}`，metadata `preBuyCheckResult.reason = checkReason || 'passed'` = **`'跳过购买前检查'`**（M2 §2.7 C2 已于 `0b039f8c` 同步为 `reason = checkReason || 'passed'` → 纯跳过 `'跳过购买前检查'`；§3.7 S4 已闭合）。
- **`_createCollectors` 不调 `setExperimentId`** 红线（wss_price_ticks experiment_id=NULL，active-surface/CLAUDE.md 红线 2）；M5 collector 接线必须保持。

---

## 11. 外部注入、时钟/ID、并发与确定性契约

### 11.1 外部依赖/副作用清单（Rust 必须 trait 化注入；B10 补全）

> 标记：**必须注入**=决策/输出正确性依赖（单测必须 fake/script）；**可选**=观测或可由真实实现注入。所有 trait 在 `richer-engine::traits`（或各 owner crate 接口模块）定义；`richer-engine` 不直接调用 `SystemTime::now`/`Uuid::new_v4`/`Math.random`/DB/网络（测试静态扫描门）。

| 类别 | JS 现状（调用点） | Rust trait / 注入面 | 级别 |
|---|---|---|---|
| Clock | `Date.now()`/`new Date()`（§11.2 清单）；业务时间、created_at/executed_at/snapshot/stats/DB 时间、冷却/节流/扫描/去抖 | `Clock { now_ms() -> i64; now_iso() -> String }`（M2 §7.2 `ClockSite`/`ScriptedClock` 对齐；M5 可扩展 site 枚举 engine.*）；所有业务现在点走注入 | 必须 |
| ID / Rng | `uuidv4()`（TradeSignal/Trade/Experiment）、PM 内存 `trade_${Date.now()}_${rand}`、`portfolio_${n}_${Date.now()}`、引擎 id、`Math.random` | `IdGenerator { uuid_v4(); portfolio_id(n, now_ms); trade_id(now_ms); engine_id(class, now_ms) }`；`Rng { next_suffix() }`（仅内存 id；决策零随机） | 必须（确定性单测）；引擎 id 可选 |
| 定时器 | `setInterval`（主循环/扫描/守护）、`setTimeout`（去抖/M1 状态机 real driver/`_enqueueSignalInsert` 150ms retry） | `TimerScheduler` trait（M1 core §3.5）：`set_timeout/clear_timeout/set_interval/clear_interval/fire_due(now_ms)`；M5 tokio driver；测试 `ManualScheduler`（可推进虚拟时间、按注册序触发、记录 clear） | 必须 |
| DB（service key） | `dbManager.getClient()`：experiments、strategy_library、trades、strategy_signals、experiment_tokens、executors、manual_trade_requests、wss_events（毕业回查）、portfolio_snapshots、market_regime_snapshots；`ExperimentFactory.load/updateConfig/updateStatus`；`ExperimentDataService`（saveToken/updateTokenStatus/updateTokenCorpus/getTrades/getTokensMetaForRestore） | Repository traits（异步或同步内存 fake）：`ExperimentRepo`（load/update_config_strategy_resolved/update_status/update_stats）、`StrategyPackRepo`（find_by_id）、`SignalRepo`（insert_signal/update_status/update_metadata/select_metadata）、`TradeRepo`（get_trades paginate/insert）、`TokenRepo`（save_token/update_token_status/get_meta_for_restore）、`ExecutorRepo`、`ManualTradeRepo`（list/claim/update）、`WssEventRepo`（graduation/quote 回查）、`SnapshotRepo`、`MarketRegimeRepo`、`ObservationRepo`（ObservationSignalService init 分页 `strategy_signals where experiment_id=? and signal_type='OBSERVE' order created_at asc range(offset,offset+999)`；`support::observation` 经此 trait 注入，不直连 supabase）；全部 service key 语义；**禁止 anon key** | 必须 |
| DB 辅助装载 | `loadFreshWalletWinrates(dbClient)`（FA fresh wallet 画像注入；失败 throw）、TPA `preloadRecentWalletTicks`、`prewarmTokenProfiles`、`initWalletTicksBuffer`（启动期 DB）；`token_profiles` 读取（TPA） | `FreshWalletProfilesLoader` / `TpaPreloadRepo`（或统一 `ReadOnlyRepo`：fresh_wallet_profiles、token_profiles 只读、wallet ticks 窗口）；测试可返回固定快照；错误方向按各契约（fresh 失败 throw；TPA preload fail-open warn） | 必须 |
| FA | `FourMemeFactorAggregator` 全 API（§11.1 原列：注册名册加载、setPreFilter、processTick、buildFactorMap、getTokenState、setBuyState、markBoughtByPointType、markEntryActivity、markEntryWeakZhuang、armBurstCooldown/getBurstCooldownView/clearBurstCooldown、markBuyFire/clearBuyFire、entryPremise*、revertEntryAnchors、markLastExitKind/markLastExitWeakZhuang、markRebought、setCheatFactors/clear…、setFactorPreBuyFactors/clear…、noteGraduation、computeMarketSnapshot、setMarketFeedEnabled、pruneStaleTokens、getFactorKeys、getNarrativeFactorDefaults/setNarrativeFactorConfig[不迁]、getFirstBlockBuyerExit/clear…、getPostFill*Stats、getSlamNoCoverExit、FIRST_BLOCK_BUYER_EXIT_DOWNTREND/MM_NO_BUY_EXIT/POST_FILL_WASH_EXIT/POST_FILL_RT_WAVE_EXIT/SLAM_NO_COVER/SLAM_NO_COVER_TYPES 常量）；**FA 事件订阅** `on('factorsUpdated', data)`（L675）与 as-of `now` 注入 | `FactorAggregator` trait（richer-fa 接口）+ **`FactorEventSource` trait**（`subscribe_factors_updated(cb)` / `drain_events()`；测试手动 emit `FactorUpdated{token_address, factors, tick, token_state}`）；FA 的 `build_factor_map(addr, now)` 显式传 now；`factor_adapter` 独立适配（§10.1） | 必须 |
| 策略引擎 | `StrategyEngine.loadStrategies/evaluate/evaluateCondition/getAllStrategies/getStrategyCount`；`ConditionEvaluator` | `StrategyEngine` trait（richer-strategy；`evaluate(factors, token, ts, token_data, action_filter, exclude_ids)`）；测试用真实或录制策略集 | 必须 |
| 门层服务 | `CheatCheckService`（gateBuyPoint/evaluateActFront/drain/enabled/factorMode/alwaysRecheck/isGateBlocked（legacy 不调））、`BuyPointCheckService`（prepareGateLayer/evaluateFactorPreBuy/evaluateFactorBp/enabled/factorEnabled/factorMode）、`TpaGateService`（initWalletTicksBuffer/preloadRecentWalletTicks/prewarmTokenProfiles/ingestWalletTick/trimWalletTicksBuffer/evaluate/destroy）、`latencyTrace` | `GateServices` trait（richer-analysis）：`prepare_gate_layer`/`evaluate_factor_pre_buy`/`evaluate_factor_bp`/`evaluate_act_front`/`gate_buy_point`/`tpa_*`；纯核 `gate-layer` 直接调用；测试 `SpyGateServices` 记录调用序/入参/次数 | 必须 |
| Collector / 事件 | `_createCollectors`：`collectorsByPlatform` start/stop/pullTokenTicks/getBnbUsd/getLastMessageAt/forceReconnect/stats；collector 回调 `onTokenCreate/onBackfillTokenCreate/onGraduation/onQuoteSet/_onTickBuffered/_onTickEmitted/_onTickBufferHighWatermark`；共享 `SenderResolver`、`WssEventWriter`（start/stop/enqueue/getStats） | `Collector` trait（M4 实现；start/stop/pull_token_ticks/get_bnb_usd/get_last_message_at/force_reconnect/stats）+ `CollectorHooks` 回调注入；`SenderResolverHandle`/`EventWriterHandle` trait；测试 `FakeCollector`（脚本事件/拉数返回/miss） | 必须 |
| Collector 配置/env | `process.env.ANKR_HTTP_RPC_URL`/`ANKR_API_KEY`/`ANKR_WS_URL`（发单 RPC 推导）；`baseConfig.senderResolve`/`telegram.liveAlerts`；`loadFreshWalletWinrates` client；`config/default.json` base 段；`data/kol-study/*`、`config/rosters/*` 名单文件 | `EnvConfig` trait（get_env；rpc 推导函数）；`BaseConfig` 注入（读取 default.json 快照的接口/结构，测试可覆写）；`RosterLoader`（FA/名单加载，文件读取 trait `FileSystem`） | 必须（测试注入 base config/env）；生产真实 |
| Trader / 链上执行 | `traderFactory.createTrader(type, cfg)`；`setWallet(privateKey)`、`shareSignerFrom(first)`、`setLogger`、`buyToken(addr, wei, options)`、`sellToken(addr, wei, options)`、`getNativeBalance()`；属性 `wallet.address/privateKey`、`provider`、`network?.rpcUrl`、`txWaitTimeoutMs`、`txSeenSignal`。**引擎不存在 `getTokenAddressBalance` 调用**（B10 勘误：ERC20 余额由引擎 `_getOnChainTokenBalance` 直调 ethers 合约） | `Trader` trait 严格按调用面：`set_wallet`/`share_signer_from`/`set_logger`/`buy_token`/`sell_token`/`get_native_balance`/`wallet()`/`network()`/`provider()`/`set_tx_wait_timeout`/`set_tx_seen_signal`；`TraderFactory::create(type, cfg)`；测试 `ScriptedTrader`（方法调用序+返回+延迟/抛错模拟；外部调用不由 trader 执行） | 必须（live 路径） |
| 链上读/价源（B10 新增） | `_getOnChainTokenBalance` 直接 `new ethers.Contract(token, balanceOf)`（L1599）；`_fetchBnbUsdOnce` 硬编码 PCS Router `0x10ED43…` WBNB `0xbb4C…` USDT `0x55d3…`（L1563）；`getNativeBalance` 经 `_trader.provider` / `_trader.getNativeBalance()`；`_getBnbUsd` 读 collectors `getBnbUsd()`（60s 自刷） | **`ChainRpc` trait**：`erc20_balance_of(token, owner) -> Option<f64>`、`native_balance(owner) -> Decimal/String`；**live 完整方法面（`get_chain_id/get_balance/get_code/call/estimate_gas/get_transaction_count/broadcast_raw/get_transaction/get_transaction_receipt/wait_for_transaction/get_block_number` + 错误/并发/超时/注入契约）唯一锁定于 `traders-live.md` §2.2（`richer-engine::traders`）；`abstract` 仅消费上述两个读方法**；**`PriceOracle` trait**：`bnb_usd()`（优先 collector 注入值；回退 PCS Router getAmountsOut(WBNB→USDT)；失败沿用缓存）、`refresh_bnb_usd_once() -> Option<f64>`；测试 scripted 返回值/错误；PCS router 地址常量收敛 | 必须 |
| 钱包解密 | `CryptoUtils.decrypt(executor.auth_token)`（L1446）/ `decrypt(wallet.privateKey)`（L1473） | **`WalletDecryptor` trait**（`decrypt(ciphertext) -> Result<String, Error>`）；测试 fake 固定私钥；生产 CryptoUtils 实现（M6/共享） | 必须（live 初始化） |
| 外盘 | `ExternalMarketWatcher`（start/stop/watch/unwatch/isWatching/getWatch/chain.wbnb；`onPrice(evt)` 回调） | `ExternalMarketWatcher` trait（M4 实现）+ `ExternalMarketFactory` 注入；测试 fake（可驱动 onPrice/watch 失败/unwatch 记录） | 必须（live external） |
| 日志/告警/事件 | `Logger`（info/warn/error/debug）；`TelegramNotifier`（sendMessage/sendStatsNotification/setDbManager）；`ExperimentEventService.createEvent(signal, experimentInfo)`；`latencyTrace` | `Logger` trait（结构化 `log(level, tag, msg, fields)` 或兼容既有 info/warn/error/debug；测试 `RecordingLogger` 可按子串断言）；`AlertSink` trait（TG 实现/测试记录）；**`EventSink` trait**（`create_event(signal, experiment_info)`；契约按 traders-live §4.10.4：写 `experiment_events`、异常 log 吞掉不阻断；测试注入 fake，生产由 ExperimentEventService 实现）；`LatencyTracer` trait（可选，观测可 no-op；单测断言调用可选） | Logger/Alert 必须；Event/Latency 可选 |
| 锁/文件系统 | `experiment-instance-lock`（`os.tmpdir()` 文件、`process.kill(pid,0)`、`/proc`/`ps`）；`flapP0Cache`（FA）；名单文件 | `LockManager`（真实 fs + 进程探测；测试用临时目录/fake pid probe）；`FileSystem`（名单/缓存读取）；`ProcessProbe` trait（is_pid_alive/read_cmdline；测试脚本） | 锁必须（CLI/集成）；FS/Probe 生产真实、测试 fake |
| 采集器/外部配置 | `ANCHOR`/WSS URL、collector 配置（senderResolve/contracts/endpoint 等）；`baseConfig[section]` | `EnvConfig` + `BaseConfig`（上表）；collector 构造配置由 M4 负责，M5 只传 `{section: mergedSection}` 与 hooks | 必须（配置注入） |

### 11.2 时钟/确定性与 parity 说明

- M5 实时/虚拟**天然含墙钟/网络/文件**；M2 已为回测定义强确定性硬契约（Clock/Id/录制）。对于 M5：
  - **纯逻辑/编排单测**一律注入 Clock + fake services/trader/collector，所有 `Date.now()/new Date()/Math.random()/setTimeout` 必须走注入，Rust 单测零真实时间/随机。
  - **端到端对拍**（live 模拟/虚拟回放）需录制外部输入（tick 到达时刻、collector 事件、DB 行、trader 返回、API 响应）与墙钟序列；输出对比时明确哪些观察字段（日志、latencyTrace、真实 UTC 时间戳）非精确。
  - 需要逐一映射的 `Date.now()`/`new Date()` 调用点（本机 `grep -c` 命中数含注释/字符串：`AbstractTradingEngine.js` 11、`FourMemeWssTradingEngine.js` 153、`PortfolioManager.js` 24、`token-pool.js` 14；`experiment-instance-lock.js` 0）。可执行调用点锚（实测）：Abstract L65（引擎 id）、L1226（stats 检查）、L2035/2413（cheat 截止/now，Jev 不迁）、L2680/2696（FP 耗时日志）、L3023（blocked 行 createdAt 回退）、L3049（cheatExit 默认 now）；FourMeme 构造 L114（id）、L1137（premise 1s scan `Date.now`）、L1856（market snapshot）、L2065-2066（factorsUpdated 指标）、L2101 起持仓分支一揽子 `Date.now()`（premise/firstBlock/noBuy/slam/postFillWash/postFillRtWave/stopLoss 发射/emit）、L2191-2218（FP retry / per-tick 评估锚）、L2527（`_runBuyEvaluation` buildFactorMap/fire 日志）、L2677-2686（T110/续跑）、L2876-2904（FP 登记）、L3426/3435/3478（成交锚/前提/状态）、多条卖腿记录/扫描（`_scanHoldingsStopLoss`、`_scanStalledSellLegs`、`_scanBurstCooldown`、`_scanPremiseExit`、prune、manual、external、live 执行、统计/快照）以及 L6000-6086 `processSignal` latency marks；PM L111（`_getCurrentTimestamp` 是唯一时间适配入口，其余 L218-736 的 `lastUpdated` 直接 Date.now——注意 timeAdapter 不覆盖这些 lastUpdated；引擎不依赖 lastUpdated 语义）；token-pool L51/65（addToken）、L252（markAsBought buyTime 回退）、L256-259（highest* 时间戳）、L404（soldAt）、L462/575（cleanup）、L730/757（record/touch 默认 timestamp 参数）。
  - 建议：Rust 实现时以 `grep -n 'Date\\.now\\|new Date' src/trading-engine/...` 生成清单逐项确认；所有条件/评估/冷却/窗口/排程均走注入 Clock（M1 状态机本就要求 now 入参）；`lastUpdated`/`highestPriceTimestamp` 等纯展示字段可同走 Clock 或忽略对拍（需在 fixture 声明）。
  - 建议 Rust 规范：**所有业务时间参数统一为 `Clock` 注入（`now_ms`/`now_iso`）**；`executed_at/created_at/snapshot_time/updated_at` 用 Clock；`uuid` 用 IdGen；`setTimeout/setInterval` 用 TimerScheduler；`Math.random` 仅内存 id 用 Rng（或确定性 id 生成）。**不得把墙钟混入决策以外路径**（M2 教训：FA 周期判定禁 Date.now；引擎层决策应与时钟注入一致）。
  - `setTimeout(150ms)`（`_enqueueSignalInsert` retry）与 `setTimeout(debounce/maxWait)` 用 TimerScheduler。
  - `Promise.race`/异步顺序：JS 中 TPA preload fire-and-forget、signal insert 异步队列、metadata 写串行链、status 写链、live 执行中 `await` 顺序；Rust 需按事件顺序复刻（`_queueSignalMetadataWrite` 链式串行、`_updateSignalStatus` 先等链尾与 insert waits、`_queueTokenStatusWrite` per-token 串行、live bought 非阻塞而 virtual await、`_loadHoldings` 顺序）。
  - `c` collector 回调/FA 事件：`on('factorsUpdated')` 同步分发（JS emitter 可能同步）；Rust 事件回调需按到达序，不得并发乱序改变 `_buyingTokens`/`_sellingTokens` 锁窗（`_evaluateBuyPath` 入口同步 add token；JS `async` 函数首段同步到第一个 await 前会 add；Rust 应在开始任何 await 前占位）。

### 11.3 并发/锁不变量（引擎内）

- `_buyingTokens`：`_evaluateBuyPath` 入口 add（在 await 前），finally delete；手工买 `_executeManualBuy` add/finally delete；阻止同 token 重复买评估、并发信号；`_onFactorsUpdated` 买/卖分支与 `_runBuyEvaluation` 均检查；`_evaluateSellPath`/`_onSellDebounceFire`/`_reconfirmAndSell` 也检查 buying。
- `_sellingTokens`：`_emitSellSignal`/手工卖/`_reconfirmAndSell`/`_scan...` 检查；`_emitSellSignal` add/finally delete；阻止并发卖；`_executeSell` 成功全清后清 `_tokenCards` 等。
- `_manualSellLocks` 仅来自 DB 镜像 2s 刷新，所有自动卖出（含硬出口）在 `_evaluateSellPath`/`_emitSellSignal` 被拦；手动队列不受限。
- `_manualBuyLocks` 入口 `_runBuyEvaluation` 静默 + `_evaluateBuyPath` 执行前写 failed。
- `_tokenLocks`（`lockTokenAfterSell`）：卖腿成交置位；`_runBuyEvaluation` 早退永久禁买（进程态，重启丢）。
- `_cumLossLockPct`：卖腿成交后累计 `cumLossTotals`（`profitPercent * sellPercentage`）；`_runBuyEvaluation` 中 `cum <= threshold` 禁买（持续到重启；跨轮不重置）。
- `_buyBlockedTokens`（买入熔断连败 3）：`_evaluateBuyPath` 早退。
- `_cheatBlockedTokens`/`_cheatProjectedTokens`：Jev 路径（不迁）；v2 恒空/不投影? 注意 `_initializeDataSources` 创建空 Set，`stop()` 清；Rust 若保留可恒空。
- `_graduationSoldTokens`：幂等集。
- `_restoreAnchors`：重启锚；首可靠 tick 消费删。
- `_seenTokens`：新 token 落库去重。
- `_isStopped`：stop 后 `processSignal` 返回「引擎已停止」；`_evaluateManual*`/消费早退；`_checkWssDownGuard` 早退。
- **stop 顺序红线**：eventWriter → senderResolver → collectors（§2.4）；collector stop 内部 flush tickBuffer（M4）；**不得提前停 collector 或调 `setExperimentId`**。

---

## 12. 停用模块耦合与默认投影（Gate 0 边界；N11 三列清单）

> 列口径：**JS 接线位置/默认值**（JS 真实行为，含 base config 值）→ **Rust 边界（含显式 `enabled:true` 处置，Lead 裁定）** → **对拍要求**。凡「默认关服务」缺段/false 一律零构造/零调用；**显式实验级 `enabled:true` → 启动 fail-fast（§3.6 E7/E8；读实验自有键，不读 `_mergedWsConfig()` base 合并）**。**唯一例外 = `observationSignals`（Lead B3）**：在范围内迁移、默认关、显式 `enabled:true` 不 fail-fast（构造/init 失败 catch→null+error 日志交易继续；traders-live §4.10.6.1）。

| 模块/字段 | JS 接线位置 + 默认值（base/default） | Rust 边界（默认 / 显式 enabled:true） | 对拍要求 |
|---|---|---|---|
| 叙事分析引擎 `src/narrative/**`（analyzer/direct caller/preload/retry rounds/`narrativeCallCondition`/`narrativeTriggerCondition`/`narrativePrefetchCondition`） | `_initializeDataSources` 构造 `NarrativeDirectCaller`/`SameNarrativeLeaderService`；`_narrativeTriggerCheck`；`_onFactorsUpdated` 买分支预触发/触发；默认（`narrativePrefetch.enabled !== false`=开）；C84 状态机仅腿带字段时激活 | **不迁**；零构造/零调用/零轮次行/零拉黑/零投影；**腿字段三键（买+卖腿）非空 → fail-fast（§3.6 E4）**；FA 叙事键默认投影（M1：`narrativeRating=null` 等） | 正例：字段全空 → 零调用、FA 键默认值；反例：每字段逐腿拒启；`narrative_analysis_rounds` 零写 |
| `ExperimentDataService` `narrative_material_id` 提取 | `saveToken` 每次自动 `extractNarrativeMaterialId(raw_api_data)` → 非空写列；`updateTokenCorpus` 同样（L669/L779/L844）；材料 ID 纯 URL 分类（无叙事引擎） | **保留（B7 选 (a) parity）**：`extract_narrative_material_id` 纯函数 + `saveToken` 落列；`updateTokenCorpus` 不迁 | fixture：tweet/account/bs/web/video(wb/xhs/ig/wx)/null 正反例；fourmeme 无 URL→null；flap meta→`web:ipfs.io/ipfs/QmTest` |
| 叙事语料补采 `TokenCorpusEnricher`/`IpfsCacheWriter` + `corpusEnrich` | `_enrichCorpus` fire-and-forget（L6208）；base `fourmemeWs.corpusEnrich.enabled:true`、`flapWs.corpusEnrich.enabled:true`（**活跃默认**）；`updateTokenCorpus` 还会 `buildLLMAnalysis`/`deriveSuperIpLabels` | **不迁**；`_handleNewToken` 仅 `saveToken`（含 material id）；不调 enricher/`updateTokenCorpus`、不合并 raw_api_data 语料；**`corpusEnrich` base true 不触发 Gate0 fail-fast（E10）** | **DIV-M5-CORPUS**（已由 Lead 登记 commit `0e15cda0`）：新 token 语料字段不补采，M6/离线叙事读旧 raw_api_data；fixture 验证 base true 不误拒、`saveToken` 正常落行 |
| Jev v1 三模块（`modules.cheatCheck/actFrontGate/buyPointCheck` 非 `'v2'`） | `resolveModules` 解析 v1（D3.81/AF1/BP69）、`CheatCheckService`/`BuyPointCheckService` Jev 路径、旧四挂点门链；默认由策略包包键触发 | **不迁**；**复用 M3 `gate0.rs`** 先于 `resolveModules` 拒非 `'v2'`（E2）；**unified v2 完整性 E2b**（U1/U2）；旧链不实现 | `gate0_jev_v1_runtime_failfast` + E2/E2b/A2 反例（含缺失/混代/v3/null/非字符串）；纯解析 v1 正例仍绿（M1） |
| leg 字段 legacy preBuy/GMGN/cheat 条件（`preBuyCheckCondition`/`repeatBuyCheckCondition`/`gmgnCheckCondition`/`cheatCheckCondition`） | 买腿路径 preBuy/叙事/GMGN/旧 cheat 门；默认策略包 v185 全为 null（0 条） | **不迁**；**买+卖腿任一非空 → fail-fast（E3）**；Rust 零构造 `PreBuyCheckService`/`GmgnRiskCheckService`；纯默认投影（§5.2 step 15/20） | 正例：字段全 null 零调用、`preBuyCheckResult` 默认投影 `reason='跳过购买前检查'`；反例每字段（买/卖腿）拒启 |
| legacy preBuy 配置/永久阻断 | `experiment.config.preBuyCheck`（**baseConfig 根级 `preBuyCheck` 恒在，不触发**）；`experiment.config.strategiesConfig.permanentBlockCondition`；`config/default.json` 根级 `preBuyCheck` 对象；`_evaluatePermanentBlock` | **不迁**；E5：仅实验 config own `preBuyCheck`（非 null）或 `preBuyCheck.knownFactorShortCircuit` 非 null → fail-fast；E6：`strategiesConfig.permanentBlockCondition` trim 非空 → fail-fast；base 根 `preBuyCheck` 不触发；`_evaluatePermanentBlock` 不实现 | 正例：无实验覆盖（仅 base 根 preBuyCheck）不误拒；反例：实验 own key/条件非空拒启；`_test_permanent_block_cache` 仅参考 |
| `gmgnWalletStats` | JS 引擎**无 wiring**（`GmgnWalletStatsService` 仅类/离线脚本保留）；base `gmgnWalletStats.enabled` 缺省 `false`（若段存在） | **不迁**；缺段/false 零调用；**实验显式 `enabled:true` → fail-fast（E8；Lead B2 补）** | zero-call 断言；反例拒启 |
| 默认关服务（不迁）：`gmgnPreBuy` / `accountHealthCheck` / `gmgnEntryCheck` | `_initializeDataSources`：`_gmgnPreBuyEnabled`、`_accountHealthEnabled`、`_gmgnEntryEnabled`（均 `enabled===true` 才构造）；各 interval/买入成功钩子；base `gmgnPreBuy.enabled:false`、`accountHealthCheck.enabled:false`、`gmgnEntryCheck.enabled:false` | **不迁**；缺段/false 零构造/零调用（`_resetAccountRecheckFor`/`_resetGmgnEntryFor`/`_recordGmgnEntryBuyObs`/`_accountHealthScan`/`_gmgnEntryScan` 不挂不调；`metadata.gmgnPreBuy`/`gmgnEntryObs` 不写）；**实验显式 `enabled:true` → fail-fast（E8；读实验自有键）** | zero-call 断言（含 `gmgnPreBuy` `fetchPreBuy` 0 次）；反例拒启；`_test_gmgn_prebuy` 仅 JS 参考 |
| `observationSignals`（ObservationSignalService；**范围内迁移**） | `_initializeDataSources`：实验 `observationSignals.enabled===true` 才构造 `_observationService` + `await init()`（1000/页重建 OBSERVE 计数）；`_onFactorsUpdated` 买腿分支同步 `evaluate`；base 无段=关；构造/init 异常引擎 catch→`_observationService=null` + error 日志 `观察信号机制启用失败，本次不启用: ...` | **迁（默认关；E8 排除，不 fail-fast）**；缺段/false 零构造零调用；显式 `enabled:true` 走完整契约（构造校验/init/`evaluateCore`/`_save` OBSERVE 行/Backtest 零接线）；失败 catch→null+error 日志、交易继续（traders-live §4.10.6.1） | `eng-live-observation-*.json`（无条件必含）：默认关零调用 spy、显式启用完整契约、配置非法被 catch 后继续运行、OBSERVE 行形状、不写 execution_status |
| `onlineProfile`（OPB） | `_initializeDataSources` `new OnlineProfileBuilder(_mergedWsConfig().onlineProfile)` + start；`maintainClassifierTracks` 跟其 enabled；`_onFactorsUpdated` checkAndEnqueue；base `fourmemeWs.onlineProfile.enabled:false`；不参与交易决策 | **不迁**（Gate 0 用户确认）；缺段/false 零构造/零 `token_profiles` 写；`maintainClassifierTracks=false`；**实验 `experiment.config.onlineProfile.enabled===true` 或实验 ws 段覆盖 `onlineProfile.enabled===true` → fail-fast（E7）** | zero-call/零写 `token_profiles`（TPA 读除外）；反例拒启 |
| `router-gate-state` / `_routerGateState` | legacy preBuy router 门观察（L3062-3137） | 不迁；不建 Map/不读写 | — |
| `permanentBlockCondition` / `_evaluatePermanentBlock` | legacy 表达式（`new Function` + FIFO cache） | 不迁；E6 fail-fast | 参考 `_test_permanent_block_cache` 不作用 oracle |
| `src/news-monitor/**` | 独立服务 | 不迁 | — |
| gang 平台（`GangWssTradingEngine`/`GangBawTrader`/gang collector/record/BAW） | 引擎子类/collector/记录 | 不迁；E1 fail-fast（config/platform/token meta）；`_buildGangTokenRecord` 不迁 | 反例：`platform='gang'`、token meta gang 拒启；未知平台回落 fourmeme（不拒） |
| `preBuyCheckCondition` 中的 `earlyTrades*`/数据预取等旧字段 | legacy preBuy 评估上下文 | 不迁；随 E3 拒启 | — |
| `token_profiles` 读 | TPA `prewarmTokenProfiles`/`token_profiles` 查表；Web | 保留读取（TPA/M6）；OPB 写不迁 | 以录制快照注入 TPA 预载；表零写 |

**Gate 0 对拍配置原则**：每个 fixture 必须验证「允许路径零停用服务调用」（Spy/Fake 计数=0）；反例验证错误码/聚合顺序/精确文案（§3.6.3）；`corpusEnrich` base true 归入「不得误拒」正例；`preBuyCheck` base 根对象归入「不得误拒」正例；**`observationSignals.enabled:true` 归入「不得误拒」正例**（不属 E8；构造/init 失败仅 catch 禁用交易继续，契约见 traders-live §4.10.6.1）。

---

## 13. 边界、反例与 fixture 需求

### 13.1 既有测试/事故反证（M5 必迁/必测的最小反例）

1. **T110 节流**：冷却边界 `now-last === 3000` 放行（半开）；未到 3000 拒；`admit` 即使后续门拒/失败也不退还；`tickCount` 缺失只看时间门；`unanchor` 仅 2s 内最近一次可撤且 fireCount 不回退（`_test_buy_signal_throttle`, `_test_entry_premise` J 段；Node 探针实测）。
2. **TickDebouncer real/virtual**：burst 内每 touch 重置；`maxWait` 自 burst 起点强制；virtual `advance` 到期即结算 fireTs=min(lastTouch+debounce, burstStart+maxWait)（M1 core spec；`_test_tick_debouncer`）。
3. **卖确认窗**：首真不重置；`minTicks` 证据 Set 去重（同 `txHash:logIndex` 双投递去重；乱序回推 Set 兜底；tick=null 不计证据、无 pending 可起窗）；maxWait 强制 fire 后 onFire 重评仍假不卖；virtual `touch(tick=null)` no-op；`seenKeys` 上限 `minTicks+1`（`_test_sell_debounce_mechanisms`, `_test_sell_debounce_leg_config`）。
4. **卖腿去抖 byType**：覆盖生效/无条目回落基础三键/非法 throw/`type` 仅覆盖出现（`resolveSellLegDebounce` 探针；`_test_sell_debounce_leg_config`/`_test_sell_gate_layer`）。
5. **卡牌**：sizing `soldN=min(cards,tokenCards)`、全清恒精确 1、机制关/无卡全清；cardTrade 绝对值重放（0 删）；部分卖不动卡数；全清无 cardTrade 也删卡；`_test_card_position_mechanisms`（28 通过，§14 仅列一次）、`_test_holdings_replay_precision`（26 通过）、`_test_t412_sell_switch`（12 通过）。
6. **首块清仓 T333/T361**：类型门（仅 `market_maker_regular_pit`）；无下跌趋势→清锁存不卖；下跌趋势达成 → 卖；Hater 形状放行（`_test_first_block_exit` 30 通过）。
7. **无新买盘 T347/T408**：`isMarketMakerBuyType`；premise 未确认跳过；elapsed ∈ [5000,8000] 闭区间；cumBuy < 0.02；`_test_mm_no_buy_exit` 27 通过。
8. **早期砸盘 T379**：类型/票龄 ≤30；FA getSlamNoCoverExit；挂点顺序在 noBuy 后 stopLoss 前（`_test_early_slam_exit` 20 通过）。
9. **post-fill wash/rt wave**：`isMarketMakerBuyType` **13 项做市买入类型全集**（B6；非 6 项）；premise 未确认跳过；pairCountDelta≥3 / rtWaveMax≥4；profit<5%；buy/curPx finite >0；`_test_post_fill_wash_exit` 32 通过 / `_test_post_fill_rt_wave_exit` 33 通过。
10. **止损双腿**：price 先判 `profit <= priceStopPct`；time `hold > timeStopSec && profit <= 0`（严格大于、≤0 含 0）；双命中 price 优先；NaN/缺键不触发（`_test_stop_loss_rules` 69 通过）。
11. **止损/硬出口挂点序**：premise → firstBlock → noBuy → slam → postFillWash → postFillRtWave → stopLoss → 策略卖腿（`_test_early_slam_exit` D3 等源码锁）。
12. **T412 开关**：`sellHardExitsEnabled:false` 停 firstBlock/noBuy/slam/postFillWash/postFillRtWave（实际 5 个）；`_premiseFailExitActive` 按 `isPremiseFailLeg`（`_test_t412_sell_switch` 12 通过）。
13. **signalGate 门链**：触发即消耗/不退还；maxTriggers 耗尽次腿顶上；triggerCooldownSec；`fpRetry` 挂起/200ms/30s 过期/腿条件翻假 skip 不烧预算/耗尽终态/late 续跑零二次取数/重评不覆写 pointType；`normal` 丢弃仍消耗；`_test_signal_gate_engine` 143 通过、`_test_signal_gate_trigger_cooldown` 通过、`_test_fp_retry_gate` 通过。
14. **统一门层**：`_gateLayerEvaluate` 顺序/usage 裁剪/五段+gateLayer/TPA 惰性/fpEffectivePass/decideGateLayer 全分支（M3 `_test_gate_layer` 120 通过；`_test_factor_sell_filter`、`_test_weak_zhuang_system` 37 通过）。
15. **前提确认**：`premiseOverdue` 严格大于；`premiseLegYields` 确认腿已发信号则让位（含门拒）；unanchor 前提腿不占冷却；确认帧补门成功/拒绝/异常 `due`；`_revertPremiseRound` 撤回唯一回合+`revertEntryAnchors`；T354 `confirmGate` 缺省 true/当前 false 直接确认；`_test_entry_premise` 除 I1 基线红外通过、T412 源锁。
16. **信号写队列/缓存**：`_queueSignalMetadataWrite` 串行；`_updateSignalStatus` 等链尾/等 insert；insert 失败跳过写并留痕；缓存命中免 SELECT、UPDATE 失败删缓存；`_signalRowCache` FIFO 1024；`_test_signal_meta_queue`（13 断言）、`_test_signal_metadata_cache`（56 通过）。
17. **burst 承接**：批1 15s / 批2 23s 快线+30s 兜底 / release；crew 5s 最密窗/平手（n→buyBnb→endMs）/own 排除；`_test_burst_cooldown_exit` 28 通过。
18. **stall 卖腿**：稀疏两段式/补集 IS NULL/`stallTriggerContext` tier/effectiveSec；`_test_stall_sell_leg` 134 通过；`_test_stall_restart`（M3）73 通过。
19. **毕业**：`_emitGraduationSell` 幂等后置成功；三挂点；`_graduationSoldTokens`；`_test_stall_sell_leg` H 段源码锁相关。
20. **外盘回撤**：Decimal 恰线 25%；继续新高不卖；重试冷却；`_test_external_trailing_exit` 8 通过。
21. **live 执行**：余额预取(5s/epoch/token)/快照/回执快速轮询/卖出并行 RPC/读零重试/gas 竞价/高税拒买/粉尘/记账钳制/熔断/外部处置：`_test_fast_nonce_manager`（33）、`_test_gas_dynamic`（29）、`_test_exec_parallel_rpc`（18）、`_test_tx_seen_receipt`（50）、`_test_sell_settle_predicate`（14）、`_test_gmgn_prebuy`（默认关参考，1 陈旧红）、`_test_holdings_replay_precision`（26）。
22. **TokenPool/模拟**：`markAsBought` 尊重 buyTime；evict 保护集/仅 monitoring/minAge；`_test_token_pool_buytime`（行为用例通过；T3/T5 为源码锁陈旧红，见 §14）、`_test_token_pool_eviction` 22 通过。
23. **单实例锁**：`_test_experiment_instance_lock` 19 通过。
24. **语义坑（必须 fixture 锁）**：
    - `holding?.averagePurchasePrice` 恒 undefined → `buyPrice` 回落 `token.buyPrice`；
    - `_getAllHoldings` 插入序；
    - `_roundSummary.totalSignals` undefined；
    - `metrics.totalTrades` 恒 0（FourMeme）；
    - `normal` 丢弃仍落 signal 行但不调 `_updateSignalStatus`（M5 与 M2 差异）；
    - PM `executeTrade` 默认 fee 0.005；`_liveRecordTrade` 0；`_loadHoldings` 重放 0.001；
    - `_loadHoldings` 卖单精度钳制 1e-9；`_liveRecordTrade` 1e-9；`_executeSellLive` 全清 ledgerQty 用 Decimal 原值；
    - `_executeBuyLive` 失败分支「preflightReject 不计熔断」；余额不足/持仓上限/amount<=0 不计；
    - `_cheatExitPosition` 无 sellGate/debounce；
    - `_emitSellSignal` tick=null 日志带「（去抖确认后）」；
    - `burstCooldownInfo` 仅 strategy 字段不入 signal metadata（`_emitSellSignal` 不透传；**确定验收**：fixture `eng-quirk-burst-cooldown-info` 断言 strategy 对象/日志含 `burstCooldownInfo`，signal metadata 不含该键；M1/M3 纯函数 `evaluateBurstCooldown` 仍照算）。
    - `externalTrailingExit` 接管闸对 `_emitSellSignal` 仅例外 strategy.id==='externalTrailingExit'；扫描函数跳过 externalManaged；
    - `_handleGraduation` 非 live 卖出失败的幂等重试由扫描兜底；live 只告警+外盘接管；
    - `_restoreHeldTokenPoolState` 双平台缺 platform → null 不冒充；
    - `session` 信号终态 `.executed_at` 墙钟/回放内部 `failed` 实验 status 不写 stopped_at（启动失败路径写 `{status,stopped_at}`）；
    - `_manualBuyLocks` 双拦截（入口静默 + 执行前写 failed）。

### 13.2 差分 fuzz 建议（零 DB 零网络）

- `_gateLayerEvaluate` 编排（fake services 计数/入参/顺序/落痕）：对所有 29 policy + 4 prep 失败态 + FP/AF/cheat/BP/TPA 响应笛卡尔抽样，对拍 `pass/primary/reason/statusUpdate/faProjection/门行/五段+gateLayer/t189SbwBurst/调用次数与顺序`（M3 已有纯核 80,660 组；M5 补编排层）。
- `_evaluateBuyPath` 决策树：策略触发选择（多腿 priority/耗尽排除/premise 让位）、T110、价格、信号保存失败、normal 丢弃、门拒（FP retry 登记）、门过、preBuy 投影、manual lock、执行成功/失败、finally 副作用；用 fake FA/Strategy/Gate/Store/Trader 枚举；锁 signal/trade 行写入与 metadata 键集/顺序（JS 对象键序对拍）。
- `_evaluateSellPath`/`_emitSellSignal`：卖过滤门 blocked 7 门/通过门/无配置非检测早退 vs 检测腿/去重；确认窗 bypass/window/byType；冷却起算；硬出口 9 类；卡 sizing；轮账本；`finally`；锁 signal/trade/metadata。
- `_fpRetryTick`：pending eval/expired/leg 消失/conditions false/翻真/通过/仍拒/耗尽/重入 inflight/legacy vs unified 分支。
- `_premise*`：arm/observe/confirmGate/scan/due/undo/让位/unanchor 状态机全分支（与 M1 FA 状态机接口 mock）。
- 模型/公式：`_buyAmountFor`（manualAmountBnb/cards/quota/ratio=1 路径）、`_calculateBuyAmount`、PM 买卖/费用/平均价/精度钳制、`_loadHoldings` 重放、`_loadHoldingsLive` 簿记、`_executeSellLive` 全清/部分/粉尘/链上余量/毕业 PCS、`_executeBuyLive` 预取/余额/估算/熔断。
- `SellConfirmDebouncer` real/virtual + `TickDebouncer` 驱动由 M1 fixtures 覆盖；M5 只测 driver 接线参数/timer 行为（注入 TimerScheduler）。
- `stallTriggerContext` / `evaluateExternalTrailingExit` / `classifyExitKind` / `resolveSellLegDebounce` 纯函数已有 M3/M1 fixtures；M5 fixture 引用它们。

### 13.3 Fixture 可执行方案（schema / ops / harness / 录制器；B10）

> 兼容基线：**M1 `richer-core/core-pure-modules.md` §3.5 时钟/定时器抽象 + §13 fixture 编码（`$jsNumber`/`$jsUndefined`/`$jsMap`/`$jsThrow`）+ M2 `richer-backtest/backtest-engine.md` §7.2/§7.3 确定性硬契约（Clock/Id/录制/比较）**；M5 在其上扩展 engine case 与 ops（不改 M1/M2 既有协议）。**所有 M5 fixture 必须可由 M5 harness 独立重放，禁止事后忽略未声明字段**。

#### 13.3.1 目录与文件

```
rust/fixtures/engine/
  index.json                  # [{id,file,sha256,areas:[...],coverage:{pointTypes,sellPointTypes,gateArms,factorKeys},tags:[...]}]
  coverage.json               # 机检覆盖差集（§13.4 schema）
  cases/<area>/<case-id>.json # 单 case（schema 见下）
  fixtures/eng-gate0-*.json
  fixtures/eng-buy-*.json
  fixtures/eng-sell-*.json
  fixtures/eng-hardexit-*.json
  fixtures/eng-signal-*.json
  fixtures/eng-recover-*.json
  fixtures/eng-live-*.json
  fixtures/eng-manual-*.json
  # （不新建 eng-external-*：外盘接线 fixture 已实际录制于 rust/fixtures/collector/external-market/external-market-wiring.json（M4，commit 8a6a7bf2，88 cases；collector schema，非 m5-engine-case/v1），M5 引用不重复录制）
  fixtures/eng-pool-pm-*.json
  fixtures/eng-quirk-*.json
  fixtures/eng-pt-<type>-*.json
  fixtures/eng-spt-<type>-*.json
  fixtures/eng-arm-<arm>-*.json
  fixtures/eng-key-<key>-*.json
  fixtures/fa_factor_adapter.json
  scripts/record-m5-engine-fixtures.cjs   # JS 录制器（提议落盘：scripts/rust-parity/；见 13.3.5）
```
> 路径约定：建议录制器/比较器落 `scripts/rust-parity/`（与既有 compare.cjs 同目录）；fixture 归 `rust/fixtures/engine/`；Rust harness 归 `rust/crates/richer-engine/tests/fixture_runner.rs`（下面是目标契约，实际文件由 M5-T1/T9 实现）。

#### 13.3.2 Case JSON schema v1（M5 扩展）

```jsonc
{
  "schema": "m5-engine-case/v1",
  "id": "eng-buy-001",
  "description": "……",
  "areas": ["buy_path"],
  "input": {
    "engine": {
      "class": "fourmeme" | "flap",           // Rust 仅这两类；gang 为反例 case（期望启动失败）
      "trading_mode": "virtual" | "live",
      "engine_config": { "initialBalance": 100 },
      "experiment": {                           // experiments 行（含 config）
        "id": "exp-1", "experiment_name": "…", "status": "initializing",
        "trading_mode": "virtual", "blockchain": "bsc",
        "config": { "strategyId": "pack-1", "tradeAmount": 0.1, "platform": "fourmeme", "...": "…" }
      },
      "base_config": { /* 缺省用 config/default.json 快照；可显式覆盖部分段（测试 base preBuyCheck/corpusEnrich 等） */ }
    },
    "db": {                                     // 可脚本化 seed 行（按 repo 表名）
      "strategy_library": [ /* {id,name,version,definition} */ ],
      "trades": [], "strategy_signals": [], "experiment_tokens": [],
      "executors": [], "manual_trade_requests": [],
      "wss_events": [], "token_profiles": [], "gmgn_wallet_profiles": []
    },
    "fa": {
      "roster_snapshots": { "smartBot": [], "freshWalletProfiles": {} },
      "token_states": { "<addr>": { "totalSupply": 1e9, "creatorAddress": "0x…", "currentPriceBnb": 1e-8, "tradeCount": 12, "…": "…" } },
      "build_factor_results": { "fire-1": {                          // 键 = factors_key（具名因子集键，不限定为地址；未列→null）
        "at": [0], "factors": { "tokenAgeSec": 20, "currentPrice": 1e-8, "currentPriceBnb": 1e-8, "marketCap": 10, "...": "…" }
      } },
      "note": "factors_key 为 input.fa.build_factor_results 的查找键（opaque 具名因子集，如 fire-1；若按地址录制则键可写 <addr>，须与脚本逐字一致）；script 的 emit_factors_updated.factors_key 缺省=token 地址，命中不到键=fail-loud 不回落；trigger submap 用同一 map；FactorBuilder 输入由 factors 对象经唯一 Rust 实现生成"
    },
    "gate_responses": {                        // SpyGateServices 脚本；按调用序或 key 匹配
      "prepare": { "ok": true, "status": "ok", "snapshot": {}, "pull": { "rows": [], "anchorTickCount": 12, "capped": false, "partial": false, "fromMem": true } },
      "fp": { "status": "assessed", "pass": true, "reason": null, "version": "FP183", "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null },
      "af": { "status": "assessed", "act": "mid", "sbw": "none", "wash": null, "path": "mid_full", "version": "AF3", "model": "factor@AF3" },
      "cheat": { "status": "analyzed", "grade": "healthy", "reasons": [], "levels": {}, "buckets": {}, "anchors": {}, "model": "factor@CF1" },
      "bp": { "status": "assessed", "assessment": { "bucket": "neutral", "prob": null, "rule": "gates_passed" }, "dimensions": {}, "anchors": {}, "model": "BPF3" },
      "tpa": { "status": "assessed", "pass": true, "hit": false, "code": null, "score": 5, "ratio": 0.5, "holdersAnalyzed": 5 },
      "call_log": ["prepare", "fp", "af", "cheat", "bp"]
    },
    "trader_script": [                         // live 执行脚本（按方法名匹配调用序）
      { "method": "getNativeBalance", "returns": "0.5" },
      { "method": "buyToken", "returns": { "success": true, "transactionHash": "0xtx1", "actualAmountOut": "1234", "gasUsed": "1", "gasPrice": "1", "protocol": "FourMeme TokenManager2", "method": "buyTokenAMAP" } },
      { "method": "sellToken", "returns": { "success": true, "transactionHash": "0xtx2", "actualReceived": "0.1", "gasUsed": "1", "gasPrice": "1" } }
    ],
    "chain_rpc_script": [                      // ChainRpc/PriceOracle 脚本
      { "method": "erc20_balance_of", "args": ["0xtoken","0xwallet"], "returns": 1000 },
      { "method": "refresh_bnb_usd_once", "returns": 300 }
    ],
    "collector_script": { "platforms": ["fourmeme"], "bnb_usd": 300, "pull_ticks": { "<addr>": { "rows": [], "anchorTickCount": 12, "capped": false, "partial": false } }, "last_message_at": 1000 },
    "external_watcher_script": { "watch": { "<addr>": { "pair": "0xpair", "quote": "0xwbnb", "platform": "fourmeme" } }, "watch_errors": {} },
    "clock": { "start_ms": 1700000000000, "script": [ { "op": "now", "returns": 1700000001000 } ] },
    "ids": [ "00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002" ],
    "async_completion_order": [ "signal_insert:f1", "metadata_write:f2" ],  // K 并发任务完成序（录制/脚本）
    "env": { "ANKR_WS_URL": "wss://…", "ANKR_API_KEY": "…" }
  },
  "script": [                                  // 顺序 ops（见 13.3.3）
    { "op": "initialize" },
    { "op": "start" },
    { "op": "emit_factors_updated", "token": "0xtoken", "tick": { "timestamp": 1700000001000, "txHash": "0xa", "logIndex": 0, "tradeType": "buy", "bnbAmount": 0.1 }, "factors_key": "fire-1" },  // = input.fa.build_factor_results 的键
    { "op": "advance_timers_ms", "ms": 200 },
    { "op": "flush_async", "order": ["signal_insert", "metadata_write"] },
    { "op": "stop" }
  ],
  "expect": {
    "exit": "ok" | "startup_fail_fast",
    "error_code": "BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY" ,     // 启动失败 case 必填
    "error_contains": ["[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：", "策略包 modules.<module>=<JSON value> 为 Jev 代（非因子代 \"v2\"）—— Jev v1 不迁移", "…"],
    "calls": [ { "target": "gate.prepare", "args_contains": { "anchorMs": null } }, { "target": "gate.fp", "count": 1 } ],
    "call_counts": { "preBuyCheck": 0, "gmgn": 0, "narrative": 0, "opb": 0, "corpus": 0, "trader.buyToken": 1 },
    "state": { "status": "…", "metrics": { "…": 0 }, "tokenPool": { "…": "…" }, "tokenCards": { "…": 1 }, "roundLedger": {}, "buyingTokens": [], "sellingTokens": [] },
    "db_effects": {
      "strategy_signals": [ { "op": "insert", "row": { "id": "…", "executed": true, "metadata": { "…": "…" } } }, { "op": "update", "id": "…", "patch": { "metadata": { "…": "…" } } } ],
      "trades": [ { "op": "insert", "row": { "…": "…" } } ],
      "experiment_tokens": [ { "op": "insert", "row": { "…": "…" } } ],
      "manual_trade_requests": [ { "op": "update", "id": "req-1", "patch": { "status": "success", "result": { "…": "…" } } } ],
      "portfolio_snapshots": [], "market_regime_snapshots": [], "experiments": [ { "op": "update", "patch": { "status": "stopped" } } ]
    },
    "coverage": { "pointTypes": [], "sellPointTypes": [], "gateArms": [], "factorKeys": [] },
    "observation_exclude": ["logs", "latencyTrace", "real_time", "…"]
  }
}
```

- **值编码**：复用 M1 T1 编码 `$jsNumber`（NaN/±Infinity/`-0`）、`$jsUndefined`、`$jsMap`、`$jsThrow`；Decimal 字段统一 canonical **字符串**（`Decimal.toString()`，禁止 JSON number 往返；`PortfolioManager` trade/position Decimal 以字符串比对）；键序：metadata/行对象用**录制时 JS 插入序**对拍（record 保留 key order；Rust OrderedMap/结构体字段序一致）；数组保序。
- **`input.db` 与 `expect.db_effects`**：Fake repositories 记录**有序操作日志**（insert/update/upsert + params + 返回）；每个 op 与 JS 录制的 PostgREST 语义对应（例如 insert `.select()` 回读行；update `.eq('id',id)`；upsert onConflict）。`saveToken` 捕获 23505 返回 true 的场景用 `db_script: { "insert_errors": [{ "table": "experiment_tokens", "code": "23505" }] }` 表达。
- **`expect.call_counts`**：零调用断言矩阵（Gate 0 停用服务/旧链/legacy preBuy 全部 0）；SpyGateServices 调用序与入参（anchorMs、policy、prebuilt 等）通过 `calls` 断言。
- **startup fail-fast expect 形状（与 M2 §7.3 共用）**：`expect.exit ∈ {"ok","startup_fail_fast"}`、`error_code`、`error_contains`（有序精确前缀数组：首项=唯一聚合头 `[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：`，其后按扫描顺序逐条违规文案，逐字对齐 §3.6.1/§3.6.3/§3.6.4 / M2 §2.7 B；占位符 `<JSON value>`=`value.js_json_stringify()` 带引号）、`calls`、`call_counts`（零调用）；`eng-gate0-*` 全部使用本形状，骨架与 M2 §7.3 同源（每反例 `exit='startup_fail_fast'`，§16.2）。
- **观测排除**：`observation_exclude` 必须显式列出（日志文案子串除外；`latencyTrace`；真实墙钟若使用 SystemClock 但 fixture 强制 ScriptedClock 则应为明确值不排除）；**禁止**在 expect 中用正则/忽略规则掩盖未注入的墙钟/随机（M2 B2 硬契约）。
- **比较器规则**（复用/扩展 `scripts/rust-parity/compare.cjs` 或 M5 `compare-m5-engine.cjs`）：JSON 深比较，顺序敏感数组（db_effects/calls/gates rows）；对象键序按录制序比较（可配置 strict_key_order=true）；`$jsNumber`/`$jsUndefined` 规范化；Decimal 字符串精确；数值 float 按 `Object.is`（NaN/±Inf 特判；-0 vs 0 按 JS `Object.is`）；字符串精确；例外仅 `observation_exclude` 声明的字段/日志。差异输出 JSON patch 路径（首个差异即非零退出）。

#### 13.3.3 可执行 ops 集（script 顺序执行，harness 统一驱动）

| op | 输入字段 | 行为 |
|---|---|---|
| `initialize` | — | 构造引擎（按 input.engine）+ `initialize(experimentId)`（走真实解析/启动 Gate0/数据源初始化）。记录所有依赖调用；若启动 fail-fast → 记录 `{op:'initialize', error}` 并短路后续 op（expect.exit='startup_fail_fast'） |
| `start` | — | `await engine.start()`（B4：注册后立即返回；harness 断言返回不悬挂） |
| `stop` | — | `await engine.stop()` |
| `emit_factors_updated` | `token, tick, factors_key?` / `fa script` | 调 `FactorEventSource.emit_updated(...)` → 引擎 `_onFactorsUpdated`；因子表按 `factors_key` 查 `input.fa.build_factor_results`（opaque 具名因子集键，如 `"fire-1"`；缺省=`token` 地址；键不存在=fail-loud 不回落） |
| `emit_token_create` | `info, platform` | collector `onTokenCreate` 回调（写 eventWriter + `_handleNewToken`；记录 DB ops） |
| `emit_graduation` | `info` | collector `onGraduation` 回调（eventWriter + `_handleGraduation`） |
| `emit_collector_tick_buffered` | `tickRow` | 调 `_onTickBuffered`（TPA ingest 计数）或 `_onTickEmitted`（TxSeenSignal notify） |
| `emit_external_price` | `evt` | 外盘 watcher `onPrice` 回调 |
| `advance_timers_ms` | `ms` | ManualScheduler 推进 `ms`，依次触发到期 timeout/interval（按到期时刻+注册序）；记录 timer fire 日志 |
| `fire_interval` | `name`（e.g. stalledSellLegs/burstCooldown/premiseExit/liveSync/manualTrade/prune/wssDownGuard/marketRegime/stats/portfolioSnapshot/externalMarketRetry） | 触发指定 interval 一次（若执行有 async catch 由 harness 收集错误） |
| `emit_wss_down_tick` | — | 推进 clock 后触发 wssDownGuard 检查（同 fire_interval） |
| `manual_request` | `row`（插 manual_trade_requests 表） | seed row；随后 `consume_manual_trades` 或由 manualTrade interval 触发 |
| `consume_manual_trades` | — | 直接 `await engine._consumeManualTrades()` |
| `flush_async` | `order?: string[]` | 排空所有 pending async（signal insert retry/metadata chain/status chain/fire-and-forget）；按脚本完成序（`async_completion_order`）解析，验证无遗漏 |
| `complete_async` | `token` | 用 `async_completion_order` 依次完成 K 个挂起任务（模拟 K 并发 task 的完成序） |
| `set_clock` | `ms` / `script` | 切换 ScriptedClock 返回值 |
| `assert_state` | `path, equals` | 中途状态断言（便于定位） |
| `call_private`（仅测试，可选） | `method, args` | 直接调引擎内部方法（如 `_evaluateBuyPath`/`_fpRetryTick`/`_scanStalledSellLegs`/`_executeSellLive`），用于黑盒难触发分支；录制器对应直接调用 |

- 异步/并发语义：harness 内所有异步任务在**单线程确定性 executor** 上运行；`flush_async` 默认按注册序完成；双并发场景用 `async_completion_order` 显式录制（如 `Promise.race` settle 顺序、先 insert 后 metadata、K=2 两个信号 insert 完成序）；**禁止真实 sleep/setTimeout**（TimerScheduler 虚拟时间）。
- 虚拟时间三轴：`clock.now_ms`（业务 now）、`TimerScheduler` 队列（去抖/interval）、`FA buildFactorMap(addr, now)` 的 `now` 均由 harness 从脚本注入；`_onFactorsUpdated` 内 `Date.now()` 在 Rust 全部走 Clock（§11.2）。
- Fake 依赖行为协议：`FakeSignalRepo` 等按 `input.db` seed 返回行，并记录每个写操作到 `db_effects`（带 op 序号）；`SpyGateServices` 按 `gate_responses` 的调用序（`call_log` 可重放响应；多余调用记 unexpected）；`ScriptedTrader` 按方法名队列消费 `trader_script`（遍历完则报错）；`FakeCollector` 按 `collector_script` 返回 `pull_ticks`/`bnb_usd`/`last_message_at` 并记录 start/stop/forceReconnect；`FakeExternalMarketWatcher` 记录 watch/unwatch/start/stop 并可按脚本抛错。
- Recorder（JS 侧）：`scripts/rust-parity/record-m5-engine-fixtures.cjs --out rust/fixtures/engine --only <case-id|area> --base-config config/default.json`：
  - 用 Node `Module`/依赖注入（或 `mock-require` 式注入，避免改生产代码）替换 `Date.now`/`new Date`/`Math.random`/`uuid`/`setTimeout`/`setInterval`、dbManager、FA、collectors、trader、watcher、Logger；以 `input` 构造同款假件，执行同一 `script` ops；记录每次调用/返回/DB 写入/状态快照；写 case JSON（含 `expect`）+ `index.json`（sha256）。
  - `--check` 模式重放录制验证基线；JS fixture 只作 oracle，最终 Gate 仍需 Rust 真实 M1/M3/M5 实现（非 stub，M2 C18 同）。
- Rust harness：`cargo test -p richer-engine --test fixture_runner`（`-- --case eng-buy-001`）；加载 `rust/fixtures/engine/index.json`，逐 case 构造 fake traits → 执行 ops → 生成 expect 结构 → 调比较器；失败打印首个差异；`--features update` 禁止（Gate fixture 只读）。
- 覆盖机检：`rust/fixtures/engine/coverage.json`（schema 同 M2 §7.3：`pointTypes/sellPointTypes/gateArms/factorKeys` → fixtureId 数组）+ 脚本 `node scripts/rust-parity/check-m5-coverage.cjs`（或并入 Rust 测试）对照 `docs/rust-migration/pointtype-arm-matrix.json` + 注册表导出（PT333/SPT8/FP183/CF1/AF3/BPF3）计算差集=0；并要求每个 fixture 的 `coverage` 与 `index.json` 汇总一致。

#### 13.3.4 必含 fixture 类别与 id 建议

- `eng-gate0-*`（共享必配：M2-T3 交付、M5-T1/T2 验收共用；M2-only 扩展 `bt-t1-gate0-*` 见 M2 §2.7 D，不替代本组）：E1–E11 正反例逐个（含模块缺席/混代/U1/U2/U3、各非 v2 值、三条腿叙事字段、买/卖腿七字段、实验/preBuyCheck base 不触发、base corpusEnrich true 不误拒、experiment ws 段服务 enabled:true、gmgnWalletStats、onlineProfile 两路径、backtest.knownFactorShortCircuit 忽略、gang 平台/token meta、错误聚合顺序/文案）；反例每个含 zero-call `call_counts` 且 `expect.exit='startup_fail_fast'`（正例 `exit='ok'`）；schema/fail-fast expect 形状与 M2 §7.3 共用。
- `eng-buy-001..`：完整买路径（正常门层放行/FP拒+fpRetry 登记/重评通过续跑/重评仍拒耗尽/腿条件翻假 skip/过期/正常丢弃/T110 冷却与帽/价格无效/premise 让位/arm-observe-confirmGate-due/手动买/信号保存失败/执行失败/门层各拒/TPA 活跃/skip/预备取数失败/正常-五段落痕）；覆盖 unified v2 global path + U3 纯无门包。
- `eng-sell-001..`：7 门逐门 blocked/放行；weak_zhuang 检测腿通过门；无配置非检测早退 3 键 vs 检测腿；去抖 bypass/window/byType；冷却（成交/被拦起算）；blocked 行去重/不同 rule；`_emitSellSignal` 各 guard；卡 sizing/精度；`_reconcile` 失败重评；`_emitSellSignal` 成功后 exitKind/cumLoss/lock/premise revert。
- `eng-hardexit-*`：firstBlock/noBuy/slam/postFillWash/postFillRtWave/stopLoss（price/time/双命中/NaN）/burst（w1/w2-fast/w2-final/release）/graduation（三挂点/幂等/失败重试）/cheatExit/premiseFail（因子腿）/externalTrailing（arm/watch/retry/onPrice/触发/disarm/校验 throw）/T412 开关。
- `eng-signal-*`：async insert 成功/首败重试成功/双败丢弃；metadata 串行链；终态等链尾；缓存命中/失败失效/终态删/FIFO 1024；通知过滤 buy 1/3 cap50/sell none/onlyExecuted；错误语义表每行（§5.7）。
- `eng-recover-*`：virtual/live 重放（cardTrade、精度钳制 1e-9、book 摊减、链上对账、平台恢复 null、锚点落位、external 重挂、token status）；M5 live 恢复 `eng-recover-live-restore-*`（映射见 traders-live §8.4）。
- `eng-live-*`：wallet（executor/privateKey/冲突/地址不符/解密失败）、reserveNative 三 shape（N1）、buy live（余额预取 5s/epoch、余额不足、preflightReject、receipt 解析失败估算、熔断/清零、点数卡、roundLedger）、sell live（链上余量<、余额 0 externalDisposal、PCS 路由/quote、粉尘、精度钳制、冷却/连败/熔断、trader 抛异常）、sync/BNB USD/refresh；M5 交易器/live 支撑切片按 `traders-live.md` §8.4 映射落盘：`eng-live-pre-trade-check-*`、`eng-live-gas-bid-*`、`eng-live-nonce-recovery-*`、`eng-live-balance-settle-*`、`eng-live-legacy-signing-*`、`eng-live-tx-seen-receipt-race-*`、`eng-live-flap-tax-quote-*`、`eng-live-flap-conversion-*`、`eng-live-pcs-route-*`、`eng-live-fourmeme-abi-*`、`eng-live-div-safety-*`、`eng-live-dust-close-*`、`eng-live-record-trade-clamp-*`、`eng-live-decimal-parity-*`、`eng-live-crypto-vectors-*`、`eng-live-wallet-matrix-*`、`eng-live-buy-execution-*`、`eng-live-sell-execution-*`、`eng-live-observation-*`、`eng-live-telegram-events-*`、`eng-live-default-projection-zero-call-*`；plus `eng-quirk-base-trader-*`、`eng-recover-live-restore-*`、`eng-manual-queue-*`、`eng-manual-executors-routes-*`、`eng-manual-trades-routes-*`。
- `eng-manual-*`：队列 CAS、滞留清理 expired/failed、买双门、卡/显式金额、卖卡/毕业 PCS override、锁镜像、终态；M5 切片 = `eng-manual-queue-*`/`eng-manual-executors-routes-*`/`eng-manual-trades-routes-*`（映射见 traders-live §8.4）。
- 外盘接线（**例外：不新建 `eng-external-*`**）：已实际录制于 `rust/fixtures/collector/external-market/external-market-wiring.json`（88 cases；连同其余 7 文件共 8 文件/450 cases；commit `8a6a7bf2`；collector schema `schemaVersion:1 + cases/expected`，非 `m5-engine-case/v1`），唯一归 external spec §7.4/§10；覆盖 watcher 初始化失败/arm/watch 失败保留/retry/价格峰值/drawdown 25% 恰线/触发成功 disarm/失败保留/stop 清理/graduation/restore/PCS options/suppress 7 点等；M5 测试 `em_wiring_*` 直接消费，不重录。
- `eng-pool-pm-*` / `eng-entities-*`：TokenPool 全方法/插入序/cleanup/evict；PM create/setInitial/executeTrade buy/sell 部分全清/费/精度/异常/事件/snapshot；Trade/TradeSignal/Experiment 行；N5/N6 quirks。
- `eng-quirk-*`：averagePurchasePrice、getAllHoldings 序、RoundSummary、metrics 恒 0、normal 丢弃不调状态、重放费 0.001、averagePrice 等全部 §13.1-24 quirk；每个 quirk 单独 id。
- `fa_factor_adapter.json`：缺失/null/undefined/NaN/±Inf/string/键序/每帧一次计数。
- `eng-pt-<id>-*`（29）、`eng-spt-<id>-*`（7）、`eng-arm-<arm>-*`（119）、`eng-key-<key>-*`（490）：§13.4 差集门。

#### 13.3.5 工具位置/命令建议（供 M5-T9 落地）

- **N10（待落地交付物，当前均尚未落盘）**：以下录制器/比较器扩展/覆盖检查脚本归 M5-T9 交付，本 spec 写其为验收可执行设计；落地时按本节路径与命令实现。**`eng-gate0-*` 拒启类为 Rust-spec fixture**（`expect.exit='startup_fail_fast'` + `error_code`/`error_contains`/`call_counts` 同 M2 §7.3），不依赖 JS 录制器（JS 基线对 prefetch/默认关服务/非 v2 模块不抛 Gate0 fail-fast）。
- 录制器：`scripts/rust-parity/record-m5-engine-fixtures.cjs`（M5-T9 交付；命令见上；Node 零 DB；输出写入 `rust/fixtures/engine`；生成/更新 `index.json` sha256）。
- 比较器：复用 `scripts/rust-parity/compare.cjs`（若需 engine 扩展，新增 `scripts/rust-parity/compare-m5-engine.cjs` 并保持 `$jsNumber` 等编码一致）。
- Rust harness：`rust/crates/richer-engine/tests/fixture_runner.rs`；命令 `cargo test -p richer-engine --test fixture_runner`（可选 `-- --case <id> --strict-key-order`）；CI/验收脚本可加 `cargo run -p richer-engine --bin fixture-check`（若需 JSON 报告）。
- 覆盖检查：`node scripts/rust-parity/check-m5-coverage.cjs`（M5-T9 交付；或 Rust 测试内实现），读 `coverage.json` + 注册表导出，差集=0 才 PASS；结果写 `docs/rust-migration/gates/m5-coverage-report.json`（提议位置）。
- 与 M2 共享：同款 fixture 编码/比较器契约；共享 `strategy_pack` 的 Gate0 fixture 统一 `eng-gate0-*`（`rust/fixtures/engine/fixtures/`；M2-T3 交付、M5-T1/T2 验收共用；M2 §2.7 D 映射）；M2-only 扩展 `bt-t1-gate0-*` 归 `rust/fixtures/backtest/`。M2 的 `rust/fixtures/backtest/` case 若涉及 `richer-engine::abstract` 共享逻辑，可直接复用 M5 的抽象层 case 数据（同一 schema 字段）。

**M5-T9 落地交付说明（2026-12-25；不改上文契约）**

- **N10 已落地**：`scripts/rust-parity/record-m5-engine-fixtures.cjs`（JS oracle 录制器，零 DB 零网络；真实 JS 源码 + 内存 stub；`TZ=UTC`、场景冻结 `Date`、加密向量固定 salt/iv；无宿主路径）、`scripts/rust-parity/check-m5-coverage.cjs`（注册表/矩阵/引擎 fixtures/M1-M3 交叉覆盖门；报告 `docs/rust-migration/gates/m5-coverage-report.json`）、`rust/crates/richer-engine/tests/{fixture_runner.rs,m5_t9_coverage.rs,m5_t9_engine_families.rs}`。
- **命令**：`node scripts/rust-parity/record-m5-engine-fixtures.cjs [--out <dir>] [--only <id|prefix|area|kind|tag>] [--check]`；`node scripts/rust-parity/check-m5-coverage.cjs [--report <path>] [--quiet]`；`cargo test --manifest-path rust/Cargo.toml -p richer-engine --test fixture_runner`（`-- --case <id>` 支持；`--strict-key-order` 暂未实现）。`--check` 不写盘、逐字节比对 fixture 文件 + `index.json` + `coverage.json`；`--only` 仅重写选中 fixture 并以磁盘既有条目重建 index/coverage。
- **harness 扩展（`fixture_runner.rs`）**：在既有 engine_scenario ops 与 `expect.{exit,error_code,error_contains,call_counts,observation_exclude}` 上新增：`kind=module_contract`（`op: module_call` 纯/场景分发：traders assertMinOut/gas/tax/PCS/ABI/decimal/observation/crypto/trendFactors、telegram×2、event、nonce 错误分类/raw tx、flap nativeToQuote 错误形状、`support.manual_routes.scenario`、`support.executors.routes.scenario`、`support.live_wallet_matrix.scenario`、`support.default_projection.scenario`、`support.live_buy_execution.scenario`、`support.live_sell_execution.scenario`）、`kind=point_type_classify`/`sell_point_type_classify`、`kind=arm_evaluate`、`kind=engine_scenario` 及 ops（新增 `inspect_default_projection`，并扩展 `execute_live_sell` 外的内部场景）；`expect.outputs` 用 `richer_core::compare::compare_json` 深比较（首个差异 fail-loud）；`input.db` 允许 `strategy_library`/`trades`/`manual_trade_requests` seed；`expect.calls`/非空 `state`/`db_effects` 仍 fail-loud（未在录制 fixture 中使用）。
- **fixture 规模（207 = 188 JS-oracle 生成 + 19 rust-spec）**：`eng-pt-*` 29、`eng-spt-*` 7、`eng-arm-*` 119、`eng-key-trend-factors-001` 1（490 键 + 2 shadow null 键全量透传）、module_contract 20（pre-trade-check / gas-bid / flap-tax-quote / pcs-route / fourmeme-abi / decimal-parity / observation / crypto-vectors / telegram-events-001..003 / nonce-recovery-001 / manual-trades-routes-001 / executors-routes-001 / wallet-matrix-001 / default-projection-zero-call-001 / flap-conversion-001 / buy-execution-001 / sell-execution-001）、engine_scenario 14（`eng-live-record-trade-clamp-001..005`、`eng-live-manual-queue-001`、`eng-virtual-execution-001/002`、`eng-recover-virtual-001..003`、`eng-live-dust-close-001/002`、`eng-live-default-projection-zero-call-002`［rust-spec］）、`eng-gate0-*` 17（E1–E8/E10/E11 + U1/U2/U3 + E2/E2b 正反例）+ `eng-e9-retired-stall-close`（E9 `[T233]` 常规 fail-fast rust-spec，非 Gate0 码）。
- **覆盖门结果**：`PASS`，差集=0：pointTypes 29/29、sellPointTypes 7/7、gateArms 119/119、factorKeys 490/490（引擎 fixtures 自身已全覆盖，union 与 engine-only 均断言缺失=0，M1/M3 交叉引用同达 29/7/119/490）。注册表交叉核对 PT333/SPT8/FP183/CF1/AF3/BPF3 = 一致；引擎 `index.json`/`coverage.json`/fixture 逐项 sha256/areas/coverage/oracle 一致性 = OK。
- **验证**：`cargo test -p richer-engine --offline` 全绿（含 `m5_t9_*`、`fixture_runner` 全量 indexed 重放）；`RUSTFLAGS="-D warnings" cargo check -p richer-engine --all-targets --offline` 0 warning；录制器 `--check` 逐字节一致；覆盖门可复跑。
- **§14.2 测试债已修**：`_test_manual_trade_queue`（补 `markBoughtByPointType` 等当前调用面 stub）127/0；`_test_graduated_pcs_routing`（补 `_tokenPool` stub）28/0；`_test_live_buy_amount_denomination`（T4b 断言对齐 `150ms 间隔重读` 轮询文案）16/0。另注：worktree 无 `config/.env` 时 `_test_live_dual_platform`/`_test_live_executor_loading`/`_test_executors_routes`/`_test_live_nonbnb_buy_allowed` 需提供 `ENCRYPTION_KEY`/`SUPABASE_URL`/`SUPABASE_ANON_KEY` 环境变量才绿（属环境缺失，非本次改动回归）。
- **明确未覆盖缺口（不造假）**：完整 M5 生产 adapter/CLI（DB/collector/ChainRpc/PriceOracle/Trader bridge/executor repo 真实实现）不在本切片；`eng-live-legacy-signing-*` 无 fixture（Rust 仅 `Wallet::sign_legacy_tx` trait 缝，本切面无 secp256k1/RLP 生产签名实现，无法无假实现生成）；`eng-live-flap-conversion-001` 已录 0x6a855977 嵌套 revert 候选矩阵，T425 两段式买卖调用序/minOut/留存钱包失败仍仅 `m5_traders_flap` 单测覆盖（缺多合约调用录制 harness）；`eng-live-nonce-recovery-001` 已录错误分类与 raw tx 提取，provider 12 次轮询/reset/并发 nonce 序列仍仅 `m5_traders_fast_nonce`/base 单测覆盖；`eng-live-wallet-matrix-001` 覆盖钱包源/executor/RPC/双平台 share/错误透传，`_liveTraderFor` 分派/PCS 懒加载/BAW-gang 分支仍由 `m5_live_wallet` 单测锁定；`eng-live-buy-execution-001`/`eng-live-sell-execution-001` 覆盖主要执行分支，余额预取、DIV-003 对账抛错、毕业 PCS 路由、精度边界等由 `m5_live_buy`/`m5_live_sell`/`eng-live-record-trade-clamp-*`/`eng-live-dust-close-*` 覆盖；`eng-live-default-projection-zero-call-001` 录 FA 六键默认投影，002 录 rust-spec observationService 零构造/gate 零调用；QA 报告的其余可选族（`eng-live-balance-settle`、`eng-quirk-base-trader`、`eng-live-tx-seen-receipt-race`、`eng-live-div-safety`、`eng-recover-live-restore`）仍为 Rust 单测覆盖；OQ-M5-16 `trendFactors`/`preBuy` 逐键显式映射仍未冻结（当前 fixture 锁定 490 键全量透传 + `cheatFamousDominancePct`/`cheatFamousDominance` shadow null 键）。


### 13.4 全量 pointType / sellPointType / 门臂 / 因子键覆盖（M5 执行容器）

- **29 pointType**（11 active / 18 inactive）：M5 验收必须参数化 `config.pointTypes.active` 逐类型激活（含 inactive 原判据），验证 M5 分类盖章/门层 policy 裁剪/专属腿停用过滤/normal 丢弃/落痕；fixture `eng-pt-<id>-*` 并登记 `coverage.pointTypes` 29 项差集=0（与 M2 coverage 合并/对齐）。
- **7 sellPointType**：`config.sellPointTypes.active` 全 true；`config.sellPointTypes.policy`（`--sell-policy` 等价）逐维度覆盖（famousHold/smartHold/machineHold/recoveryHold/stallQuietHold/activityHold/spikeExempt），验证卖点分类/门层行/blocked 行/门控（停用类型回落；脏覆盖 throw）；fixture `eng-spt-<id>-*`；7 项差集=0。
- **119 门臂**：M5 通过统一门层 policy（`factorCheckArms/Exempt/Activate/cheatCheck/actFront/buyPoint/tpaCheck`）逐臂驱动（M3 fixture 为主；M5 fixture 锁落痕五段/门行三元组/`gateLayer.summary` 与 `pass===!blocked`）；119 项差集=0（登记引用 M3 用例）。
- **490 因子键**：M5 不定义键；保证 `trendFactors` 全量透传（`buildFactorValuesForTimeSeries` 白名单外循环透传）与 fire 因子表一致；M1-T4 fixtures 覆盖 490 键；M5 侧登记引擎引用/透传 fixture。
- **规则**：全部 inactive 类型/臂/卖点类型**不得以 active:false 跳过实现**；测试用临时配置开启；M5 单测以 fake FA 因子表构造逐类型命中/未命中，重跑 M3 分类器与 gate-layer。

---

## 14. 测试锚与基线红（2026-12-24 本地实测；r2 按 QA B8 校正）

执行方式：逐个 `node test/_test_*.cjs`（零 DB/零网络，部分打桩）。**表内 46 个文件：43 绿 / 3 红**；另列「表外已知红」与「表外相关绿」（按 QA §1.1 重放结果）。

### 14.1 表内测试（46 文件；43 rc=0 / 3 rc=1）

| 测试 | 结果（rc/摘要） | 对应章节 / 用途 |
|---|---|---|
| `_test_signal_gate_engine` | rc=0，143 通过，0 失败 | §4.2/§5.2/§5.3/§6（signalGate 门链/统一门层/typing） |
| `_test_buy_signal_throttle` | rc=0，47 通过 | §4.1（A 段）+ 引擎源码锁（B 段） |
| `_test_tick_debouncer` | rc=0，17/17 | §1.5/§5.1（M1 core） |
| `_test_sell_debounce_mechanisms` | rc=0，109 通过 | §6.3（确认窗引擎消费/M1 core） |
| `_test_sell_debounce_leg_config` | rc=0，282 通过 | §3.2/§6.3（腿级去抖配置/全包防线） |
| `_test_card_position_mechanisms` | rc=0，28 通过 | §6.4/§7.2（卡牌 sizing/账本；仅列一次，去重） |
| `_test_first_block_exit` | rc=0，30 通过 | §6.5（T333/T361） |
| `_test_burst_cooldown_exit` | rc=0，28 通过 | §6.5/§6.6（T189） |
| `_test_entry_premise` | **rc=1（基线红 I1）**：exact `DEF.POLICY.factorCheckArmActivate`（34 项）vs 注册表 `earlyPolicy`（35 项）；DEF 多 `mm_reg_launch_bundle_cluster_dom`，少 `confirm_age_stale`、`mm_early_same_wallet_roundtrip`，另 `mm_small_bundle_share_high`、`mm_post_peak_small_buy_dominant` 顺序移位；J1/J2/J2b（unanchor）/F 段（FA）/其余通过 | §4.4/§3.2 premise；注册表快照陈旧，非 M5 新回归；M1 core spec 已登记 |
| `_test_fp_retry_gate` | rc=0，全绿 | §4.3（FpRetryTracker + normalizeSignalGate） |
| `_test_sell_gate_layer` | rc=0，164 通过 | §6.1（卖过滤门层/引擎包装层 A/B/C/…） |
| `_test_factor_sell_filter` | rc=0，全绿 | §6.1（旧模块/配置归一化） |
| `_test_gate_layer` | rc=0，120 通过（含 80,660 组穷举） | §5.3（gate-layer 决策核） |
| `_test_tpa_gate` | rc=0，29 通过 | §5.3 TPA 服务/门 |
| `_test_sell_point_type_router` | rc=0，107 通过 | §6.1（SPT8 注册表） |
| `_test_point_type_router` | rc=0，全绿 | §5.2（PT333 分类） |
| `_test_weak_zhuang_system` | rc=0，37 通过 | §6.1（weak_zhuang 通过门/检测腿） |
| `_test_stop_loss_rules` | rc=0，69 通过 | §6.6 止损双腿/挂点 |
| `_test_permanent_block_cache` | rc=0，25 通过 | legacy JS 参考（Rust 不迁；E6 fail-fast） |
| `_test_stall_sell_leg` | rc=0，134 通过 | §6.6/§6.5（stall 签名/稀疏/上下文） |
| `_test_stall_restart` | rc=0，73 通过 | M3 stall-restart（AF 豁免） |
| `_test_signal_meta_queue` | rc=0，13 断言 | §5.6/§5.7（metadata 写队列/终态等待） |
| `_test_signal_metadata_cache` | rc=0，56 通过 | §5.6（缓存命中/失效/终态删） |
| `_test_holdings_replay_precision` | rc=0，26 通过 | §8.1/§7.2（虚拟重放精度钳制） |
| `_test_buy_phase_routing` | rc=0，31 通过 | §3.5/§3.2（first/repeat 腿/策略包） |
| `_test_t412_sell_switch` | rc=0，12 通过 | §6.5（硬出口开关/premiseFailExit 检测） |
| `_test_signal_gate_trigger_cooldown` | rc=0，全绿 | §4.2（triggerCooldownSec） |
| `_test_mm_no_buy_exit` | rc=0，27 通过 | §6.5（T347） |
| `_test_early_slam_exit` | rc=0，20 通过 | §6.5（T379/挂点序） |
| `_test_post_fill_wash_exit` | rc=0，32 通过 | §6.5 |
| `_test_post_fill_rt_wave_exit` | rc=0，33 通过 | §6.5 |
| `_test_t280g_bundle_pump_exit` | rc=0，44 通过 | M3 卖腿（捆绑拉盘） |
| `_test_signal_source_factors` | rc=0，73 断言 | FA 触发键（M1） |
| `_test_narrative_signal_gate` | rc=0，13 通过 | legacy 参考（不迁；E4 fail-fast） |
| `_test_backtest_skip_normal_signal` | rc=0，15 通过 | M2 normal 开关（M5 差异 §3.7 S5；Lead 裁定已闭合） |
| `_test_gmgn_prebuy` | **rc=1（基线红 1）**：62 通过 / 1 失败（E9：测试断言期望模板 `?v=505`〔label 文案写 460〕，`src/web/templates/experiment_signals.html:467` 当前 `?v=531` → 模板版本锁陈旧；gmgnPreBuy 默认关且不迁） | 默认关服务参考；非 M5 实现范围 |
| `_test_tx_seen_receipt` | rc=0，50 断言 | §7.4/§9.6（WSS 快速回执 + `waitFor`） |
| `_test_fast_nonce_manager` | rc=0，33 断言 | §7.4（nonce 源） |
| `_test_gas_dynamic` | rc=0，29 通过 | §7.4（gas 竞价） |
| `_test_exec_parallel_rpc` | rc=0，18 断言 | §7.3（执行并行 RPC） |
| `_test_sell_settle_predicate` | rc=0，14 通过 | §7.3（读零重试） |
| `_test_experiment_instance_lock` | rc=0，19 通过 | §2.4（单实例锁） |
| `_test_latency_trace` | rc=0，27 通过 | §9.6（观测） |
| `_test_external_trailing_exit` | rc=0，8 通过 | §6.8（外盘纯函数） |
| `_test_token_pool_eviction` | rc=0，22 通过 | §8.5/§9.1（监控票淘汰） |
| `_test_token_pool_buytime` | **rc=1（基线红 2）**：11 通过 / 2 失败（均源码锁陈旧：T3 正则期望 `buyPrice: buyPriceUsd`，实际 `FourMemeWssTradingEngine._restoreHeldTokenPoolState` L6662 为 `{ buyPrice: bpu, buyTime }`；T5 期望 `yAdjust: idx * 18`，实际 `experiment_signals.js` 为 `idx * 15`；行为用例其余通过） | §9.1/§8.1；不阻塞语义验收，由 QA 更新源码锁 |

> 表内基线红汇总：`_test_entry_premise`（I1 注册表快照陈旧）、`_test_gmgn_prebuy`（E9 模板版本锁陈旧）、`_test_token_pool_buytime`（T3/T5 源码锁陈旧）。均非 M5 实现回归；M2 spec 已登记同类陈旧红（keyset_paging / token_filter / entry_premise I1）。

### 14.2 表外已知红（与 M5 直接相关；处理决定）

| 测试 | 结果 | 失败摘要 | 处理决定 |
|---|---|---|---|
| `_test_manual_trade_queue` | 基线 **rc=1** → **M5-T9 已修 rc=0（127 通过 / 0 失败）** | 第 6 段 signal 终态 `executed/success` 失败 + `TypeError: row.result.tradeId`；stub `_factorAggregator` 缺 `markBoughtByPointType`（引擎 L5407 调用） | **测试债务（stub 陈旧）**：M5-T9 在 `test/_test_manual_trade_queue.cjs` 测试桩补 `markBoughtByPointType` 等当前调用面；引擎行为按 §8.4 实现，不降级 |
| `_test_graduated_pcs_routing` | 基线 **rc=1** → **M5-T9 已修 rc=0（28 通过 / 0 失败）** | 崩在引擎 L5513 `(this._tokenPool.getToken(...) || {}).platform`，stub 缺 `_tokenPool` | **测试债务（stub 陈旧）**：M5-T9 在 `test/_test_graduated_pcs_routing.cjs` 补 `_tokenPool` stub；引擎行为按 §7.3 PCS 路由实现 |
| `_test_live_buy_amount_denomination` | 基线 **rc=1（15/1）** → **M5-T9 已修 rc=0（16 通过 / 0 失败）** | T4b 重读 warn 断言（文案期望与实际 `150ms 间隔重读` 差异） | **测试债务（warn 文案断言）**：M5-T9 更新断言对齐短间隔轮询文案（`150ms 间隔重读`）；引擎读零重试行为按 §7.3 实现 |
| `_test_trader_trades` | **rc=1** | 22 通过 / 21 失败（web 交易记录相邻面，非 M5 引擎范围） | 不纳入 M5 验收；登记为 web 面既有红，由后续 web/数据层切片处理 |

> 处理原则：**引擎行为以 spec 为准**；测试桩/源码锁陈旧由 M5-T9 修 stub/断言，不允许据此弱化实现或绕过验收。`_test_manual_trade_queue`/`_test_graduated_pcs_routing` 修绿后加入 §16 回归门。
>
> **M5-T9 处理结果（2026-12-25）**：上述 3 个测试债务已全部修绿（不改生产 JS 语义，仅测试 stub/断言）：`_test_manual_trade_queue` 127/0、`_test_graduated_pcs_routing` 28/0、`_test_live_buy_amount_denomination` 16/0；相关 M5 JS 回归子集（signal_gate_engine/sell_gate_layer/point_type/sell_point_type/gate_layer/live_record_trade_clamp/live_dust_close/holdings_replay_precision/observation_signals/gas_dynamic/flap_tax_guard/live_hardening/pancake_v2_sell_quote_units 等）复跑全绿。注：worktree 无 `config/.env` 时部分 live/crypto 测试需环境变量 `ENCRYPTION_KEY`/`SUPABASE_URL`/`SUPABASE_ANON_KEY` 才通过（环境前置，非回归）。

### 14.3 表外相关绿测试（应列入 M5 锚点）

`_test_sell_block_cooldown`（61/0）、`_test_live_hardening`（31/0）、`_test_live_dust_close`（27/0）、`_test_graduation_sell_and_anchor`（47/0）、`_test_async_signal_insert`（17）、`_test_buy_circuit_breaker`（24/0）、`_test_live_restore_point_type`（5/0）、`_test_live_record_trade_clamp`（17/0）、`_test_live_trade_row_lost`（6/0）、`_test_observation_signals`（44/0）、`_test_account_recheck_engine`（18/0）、`_test_gmgn_entry_check`（43/0）、`_test_live_dual_platform`（40/0）、`_test_live_executor_loading`（26/0）、`_test_pancake_v2_sell_quote_units`（8/0）、`_test_flap_tax_guard`（20/0）、`_test_external_market_watcher`（8/0）。

---

## 15. Rust 结构与切片（`richer-engine`；B9 对齐 M2 §9.1）

### 15.1 模块树（路径冻结对齐 M2；单一归属）

```
rust/crates/richer-engine/src/
  lib.rs
  traits.rs                    // §11.1 全部外部注入 trait（Clock/ID/Rng/TimerScheduler/DB repos/FA+事件源/GateServices/Collector/SenderResolver/EventWriter/EnvConfig/BaseConfig/RosterLoader/Trader/ChainRpc/PriceOracle/WalletDecryptor/ExternalMarket/Logger/AlertSink/EventSink/LatencyTracer/LockManager/FileSystem/ProcessProbe）
  factor_adapter.rs            // **唯一** FA FactorMap→策略 FactorResults 适配（§10.1；每帧一次；含 null/undefined/NaN/键序/ConversionCounter）
  config.rs                    // WsEngineConfig/ApplyWsConfig（§1.3 全默认表）；实验 config 解析；Gate 0 校验（调用 M3 gate0 helper，§3.6）
  abstract/
    mod.rs
    strategy_pack.rs           // resolve_strategy_pack（§3.2 顺序/审计/停用腿/premise/去抖防线）+ StrategyPackRepo trait（与 M2 共用，冻结签名）
    gate_orchestrator.rs       // GL2 _gate_layer_evaluate 编排（统一 v2；旧 Jev 代路径不迁）、FP retry 重评调度、premise confirm-gate 调用
    premise.rs                 // 买入前提确认引擎编排（依赖 richer-strategy::entry_premise；arm/observe/confirmGate/scan/due/undo/yields/unanchor）
    hard_exit.rs               // 硬出口策略/判定（firstBlock/noBuy/slam/postFillWash/postFillRtWave/stopLoss/burstCooldown/cheatExit/graduation/externalTrailing/premiseFail）
    sell_gate_wrapper.rs       // _factor_sell_filter_evaluate 包装层（依赖 richer-analysis::sell_gate_layer/factor_sell_filter）+ _sell_debounce_type_key
    status.rs                  // 信号状态/metadata/实验状态写接口（engine 侧实现，回测可覆写）
    lifecycle.rs               // [M5 扩展] 构造/initialize/start/stop/intervals/getMetrics/snapshot/stats（M2 不落；M5-T1/T2）
    signals.rs                 // [M5 扩展] §5 process_signal 公共语义/异步 insert/元数据串行链/终态链/缓存/通知过滤
    buy_path.rs                // [M5 扩展] _onFactorsUpdated 买分支/去抖 driver/_run_buy_evaluation/_evaluate_buy_path 全序 + T110/触发消耗
    fp_retry.rs                // [M5 扩展] FpRetryTracker 引擎胶水（依赖 M1 core）
    sell_path.rs               // [M5 扩展] _evaluate_sell_path/_reconfirm_and_sell/_emit_sell_signal/exitKind/cumLoss/lock/round/卡 sizing
    scans.rs                   // [M5 扩展] interval 驱动：stalled/burst/premise/stopLoss/holdings/liveSync/prune/marketRegime/wssDown/evict
    recover.rs                 // [M5 扩展] _load_holdings/_load_holdings_live/_restore_held_token_pool_state
    manual.rs                  // [M5 扩展] §8.4 manual_trade_requests
    external.rs                // [M5 扩展] §6.8 externalMarket watcher 接线/arm/retry/onPrice/trigger
    live.rs                    // [M5 扩展] §7.3 initialize_live_trader/execute_buy_live/execute_sell_live/close_dust/pcs/graduated_info（行为权威 traders-live §4.8）
    live/adapters.rs           // [M5 扩展] O-15 CLOSED：仅 live 生产 adapter（tokio/reqwest/alloy（签名/RPC/ABI，仅 live adapter）/crypto；纯逻辑不依赖；委托 traders-live）
    virtual.rs                 // [M5 扩展] §7.2 execute_buy/execute_sell/execute_trade/PM 接线
    intervals.rs               // [M5 扩展] 主循环 interval 注册/清理（TimerScheduler）
    latency.rs                 // [M5 扩展] 观测（§9.6；可迁移最小 LatencyTrace）
  engine/
    mod.rs
    fourmeme.rs                // FourMemeWssTradingEngine 专属接线/覆盖（collector/live trader/恢复/回调）
    flap.rs                    // FlapWssTradingEngine 专属（flapWs 段/FlapPortalTrader/quote 恢复）
    // GangWssTradingEngine 不迁（§0.3）；仅保留边界错误类型/校验
  traders/                     // [M5 扩展，K4 冻结] 行为/契约权威 = traders-live.md §3–§4.7（ledger engine.traders 模块内嵌 richer-engine，不独立 crate）
    mod.rs                     // ITrader trait / TraderKind / TraderFactory registry + getFactoryInfo + 常量表（不含 gang）
    config.rs                  // BaseTrader 配置/默认值/deepMerge/validateConfig/常量
    gas.rs                     // _resolveGasPrice/_applyGasBid/_resolveGasLimit（纯；Clock+RPC trait）
    pre_trade_check.rs         // assertMinOut（纯，零 I/O）
    nonce.rs                   // FastLegacyNonceManager 状态机（NonceSource+Signer；同步捕 delta）
    receipt.rs                 // TxSeenSignal 消费 + FastReceiptPoll/WssSeenReceipt/_awaitReceipt race（DIV-M5-LIVE-002）
    approve.rs                 // pre-approve 表 + _awaitApproveReceipt（in-flight join）
    base.rs                    // BaseTrader 状态（network/tradingConfig/decimals cache/balance settle/nonceGuard/shareSignerFrom）
    four_meme.rs               // FourMemeDirectTrader（ABI/流程；DIV-M5-LIVE-001 单发契约）
    flap.rs                    // FlapPortalTrader（直连 + 非 BNB quote 两段式）
    pancake_v2.rs              // PancakeSwapV2Trader（route/factory/router/allowance/sell/buy）
  support/                     // [M5 扩展，K4 冻结] 行为/契约权威 = traders-live.md §4.10.2–§4.10.6（traders-live 拥有）
    crypto.rs                  // CryptoUtils（§4.10.2；scrypt/AES 按 O-15 CLOSED 裁定用 RustCrypto 适配层）
    executors.rs               // ExecutorService 契约（§4.10.3；HTTP 路由实现归 M6 richer-web）
    telegram.rs                // TelegramNotifier 568 行契约（§4.10.4；源码路径 src/services/TelegramNotifier.js）
    event.rs                   // ExperimentEventService 183 行契约（§4.10.4）
    observation.rs             // ObservationSignalService（§4.10.6.1；默认关、范围内迁移；DB 经 ObservationRepo trait 注入）
  ledger/
    mod.rs                     // PortfolioManager（单交易/批量、fee 0.005、averagePrice、getTokenBlockchain 恒 'bnb'）
    calculator.rs              // PortfolioCalculator
    tracker.rs                 // PortfolioTracker
    interface.rs               // IPortfolio 契约
  token_pool.rs                // TokenPool（§9.1；key ${token}-${chain||'bsc'} 原样，config.stagnationCheck）
  entities/
    mod.rs
    experiment.rs              // Experiment
    trade.rs                   // Trade（truthy 0→null）
    trade_signal.rs            // TradeSignal
    round_summary.rs           // RoundSummary（parity 无统计字段；OQ-M5-7 已闭合）
  lock.rs                      // experiment-instance-lock
  tx_seen.rs                   // TxSeenSignal（notify/waitFor/pendingCount）
```

- **不可协商的路径/归属**：
  1. `richer-engine::abstract::{strategy_pack, gate_orchestrator, premise, hard_exit, sell_gate_wrapper, status}` = M2 §9.1 冻结路径；M5 扩展模块置于 `richer-engine::abstract::*`、`engine::*`、**`traders::*`** 或 **`support::*`**（K4 Lead 裁定：`richer-engine::{traders,support}` 为 traders-live 切片的规范冻结路径，与 external §8.2 一致；不得改既有六路径，不得在其它 spec/crate 重复定义同名模块）。
  2. `richer-engine::factor_adapter` = **唯一实现**；M2/M5 均只调用，不得在 `richer-backtest` 或其它 crate 另建 ad 适配器。
  3. `richer-engine::ledger` / `richer-engine::token_pool` / `richer-engine::entities` = 单一归属 `richer-engine`；`richer-backtest` 只依赖复用，不得复制。
  4. **依赖方向单向**：`richer-backtest → richer-engine → {richer-core, richer-config, richer-supabase, richer-strategy, richer-fa, richer-analysis, richer-collector}`；**`richer-engine` 禁止依赖 `richer-backtest`**（删除旧稿「或反向」）。`traders` 固定为 `richer-engine::traders` 模块（不另建独立 `richer-trader`/`engine.traders` crate）；`richer-engine::support` 同属 `richer-engine`。
  5. `entry-premise` owner = `richer-strategy`（M1 core Q2/M5；M2 §9.1 已于 `0b039f8c` 同步为 `richer-strategy`，§3.7 S6 已闭合）。
  6. **O-15 CLOSED 依赖口径（与 external §8.4 / traders-live §2.2 同文）**：十进制方案 A 自研（`richer-core::decimal` `DecimalSpec{20|60}`，禁 bigdecimal/num-bigint）、U256/I256 自研纯 Rust（禁 ruint/alloy-primitives）；仅生产 adapter/support 层（`richer-collector` 网络 adapter、`richer-engine::abstract::live::adapters`、`richer-engine::support`）精确锁版本引入 `tokio`/`tokio-tungstenite`/`reqwest`(或 hyper)/`alloy`（签名/RPC/ABI，**仅 live adapter**）/`scrypt`/`aes`/`cbc`/`zeroize`/`base64`/`hex`；**`axum`/`tower-http` 仅 M6 `richer-web` 生产 adapter（web-server-core.md），不属 `richer-engine`**；纯逻辑 crate（`richer-core/config/fa/strategy/analysis`）禁异步/网络/EVM/加密；新依赖在切片报告列精确版本/许可证/传递依赖交 QA 审阅（无前置评审签字门）。
- **共享落地顺序与职责（冻结防双实现）**：
  - **M2 先行落共享纯模块**（M2-T3/T5/T6/T7 已规划）：`abstract::strategy_pack`、`abstract::gate_orchestrator`（无 Jev 子集）、`abstract::premise`、`abstract::hard_exit`、`abstract::sell_gate_wrapper`、`abstract::status`、`ledger`、`token_pool`、`entities`。这些模块须在 M2-T3/T5/T6/T7 各模块落地结束时**接口冻结**（函数签名 + 类型 + 错误语义 + fixture 路径；共享 `strategy_pack` 的 Gate0 fixture 统一 `eng-gate0-*`，M2-T3 交付、M5-T1/T2 验收共用；M2-only `bt-t1-gate0-*` 映射见 M2 §2.7 D）。
  - **M5-T1 只填缺口**：不重申 TokenPool/PM/entities 所有权、不复制上述共享模块；仅补 `factor_adapter`（唯一实现）、`traits`、`lock`、`tx_seen`、`latency`、`abstract::lifecycle` 等 M5 专属缺口，并验证 M2 共享模块与 M5 需求集合的差集（缺口补在 `richer-engine` 内并立即通知 M2 对拍）。
  - **`richer-backtest` 依赖的 `gate_orchestrator`/`premise`/`hard_exit` 最小 trait 边界**：`GateServices`（fp/af/cheat/bp/tpa/plan/prepare 调用面，§11.1）、`FatMapProvider`/`FactorEventSource`、`PremiseState`（FA arm/observe/clear 接口）、`HardExitView`（firstBlock/noBuy/slam/postFill/burst/graduation/premise 读取接口）、`SignalStatusSink`（insert/metadata/status 可覆写）；M2 只实现/注入这些 trait 的对应 fake，不修改共享逻辑。接口冻结时点：M2-T3/M5-T3 开工前签收。
  - **接口冻结表**：

| module path | owner crate::module | 首批落地切片 | 消费方 | 冻结接口/类型 | 必配 fixture |
|---|---|---|---|---|---|
| `richer-engine::factor_adapter` | `richer-engine::factor_adapter` | **M5-T1**（唯一；M2 若先行则同文件落并冻结，M5 不复制） | M2-T3/T5, M5-T3/T4/T5 | `FaFactorMap→FactorResults`（`adapter_for_frame`/`ConversionCounter`） | `fa_factor_adapter.json` |
| `richer-engine::abstract::strategy_pack` | `richer-engine::abstract::strategy_pack` | M2-T3（M5-T1 验收） | M2/M5 | `resolve_strategy_pack(repo, cfg, modules, point_types)` 等 | `eng-gate0-*`、`eng-buy-*` |
| `richer-engine::abstract::gate_orchestrator` | `richer-engine::abstract::gate_orchestrator` | M2-T3/T5（M5-T1 验收） | M2/M5 | 统一 v2 门层编排 + FP retry 调度签名 | `eng-buy-*`、`eng-pt-*`、`eng-arm-*` |
| `richer-engine::abstract::premise` | `richer-engine::abstract::premise` | M2-T3/T5（M5-T1 验收） | M2/M5 | arm/observe/confirm_gate/overdue/undo/yields | `eng-buy-*`（premise）、`eng-hardexit-*` |
| `richer-engine::abstract::hard_exit` | `richer-engine::abstract::hard_exit` | M2-T6（M5-T1 验收） | M2/M5 | hard exit 判定/策略构造（无 Jev 子集+扩展） | `eng-hardexit-*` |
| `richer-engine::abstract::sell_gate_wrapper` | `richer-engine::abstract::sell_gate_wrapper` | M2-T6（M5-T1 验收） | M2/M5 | 包装层函数/门层调用返回形状 | `eng-sell-*` |
| `richer-engine::abstract::status` | `richer-engine::abstract::status` | M2-T3/T7（M5-T1 验收） | M2/M5 | SignalStatusSink/update status/metadata | `eng-signal-*` |
| `richer-engine::ledger` | `richer-engine::ledger` | M2-T7（M5-T6 补缺口） | M2/M5 | PortfolioManager/Calculator/Tracker/IPortfolio | `eng-pool-pm-*` |
| `richer-engine::token_pool` | `richer-engine::token_pool` | M2-T7（M5-T1 补缺口） | M2/M5 | TokenPool API/字段/清理 | `eng-pool-pm-*` |
| `richer-engine::entities` | `richer-engine::entities` | M2-T7（M5-T1 补缺口） | M2/M5 | Trade/TradeSignal/Experiment/RoundSummary | `eng-pool-pm-*`、`eng-quirk-*` |
| `richer-engine::abstract::lifecycle` 等 M5 扩展 | `richer-engine::abstract::*` / `engine::*` / `traders::*` / `support::*` | M5-T1/T2..T8 | M5 | M5 定义并冻结（不反向影响 M2 共享签名） | 按 §13.3.4 / traders-live §8.4 |
| `richer-engine::traders` | `richer-engine::traders` | M5-T7（traders-live r3 切片） | M5 | 唯一权威 = `traders-live.md` §3–§4.7（含 `abstract/live/adapters.rs` 使用约束） | `eng-live-*`（映射见 traders-live §8.4） |
| `richer-engine::support` | `richer-engine::support` | M5-T7（traders-live r3 切片） | M5 | 唯一权威 = `traders-live.md` §4.10.2–§4.10.6；observation 经 ObservationRepo 注入 | `eng-live-crypto-vectors-*`/`eng-live-observation-*`/`eng-live-telegram-events-*`/`eng-manual-*`（映射见 traders-live §8.4） |

- **类型约束**：金额/数量/价格全 Decimal（`richer-core::decimal`），禁 f64 做金额/持仓/候选比较（除 M1/M3 已定比值/阈值公式）；虚拟 `_executeBuy` 的 Number 往返（`Decimal(...).toNumber()`→`parseFloat`）按 fixture 决定（默认 parity，OQ-M5-9）；地址/key 规则按 §7.1/§9.1（PM positions lowercase IndexMap；TokenPool 原样 key；`_tokenCards`/`_roundLedger`/`_cumLossTotals` 用原入参）；状态机字段按 §1.2/§2.3 全量显式，Rust 可用 Option/IndexMap/HashMap，但 stop 删清零时机按 §2.4；错误启动 fail-fast 显式 `EngineError/ConfigError`（复用 M3 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` 常量/helper 的语义），运行期按各 fail-open/closed；禁用 `hasattr` 式兼容；TimerScheduler 保证 ManualScheduler 替换；interval `_loopCount++` 保留；异步：per-signal `signal_meta_chain`、`signal_insert_waits`、`token_status_chains`、`inflight_eval`；metadata 键序用 OrderedMap/结构体字段序对拍（M2/M3 同）；日志文案/tag 建议保留（fixture 声明 observation_exclude）。

### 15.2 切片（M5-T1..T9 与 M2-T1..T9 对齐）

| 切片 | 内容（与 M2 共享边界） | 依赖 | 验收/测试焦点 |
|---|---|---|---|
| **M5-T1** 共享缺口/适配/不变量 | `factor_adapter`（唯一实现）、`traits.rs`、`lock.rs`、`tx_seen.rs`、`latency.rs`、`abstract::lifecycle` 基础、验证 M2 共享 `ledger/token_pool/entities/strategy_pack` 缺口并补（不复制/不双实现）；M3 gate0 helper 接入 | richer-core/strategy/analysis；**复用 M2-T3/T5/T6/T7 已落模块**（N6 统一） | `fa_factor_adapter.json`、`eng-quirk-*`、`eng-pool-pm-*`、lock/tx_seen；ConversionCounter 每帧恰一次 |
| **M5-T2** 配置/策略包/Gate0/生命周期 | `config.rs`、`abstract::strategy_pack` 消费、Gate 0 U1/U2/U3+E1–E11 判定器、`initialize/start/stop`、intervals、getMetrics/snapshot/stats、collector/watcher 接线（仅接线与生命周期；M4 接口） | T1 + M4 | §3.6 E1–E11 正反例、错误聚合顺序/文案、零调用 spy、stop 顺序、start 立即返回（B4）、config merge |
| **M5-T3** 信号写层与买路径 | `abstract::signals`、`abstract::buy_path`、`abstract::fp_retry`、T110、触发消耗/冷却、TickDebouncer driver、统一门层接线、normal 丢弃、五段落痕、写失败语义 | T2 + M1/M3 真/桩 | §13.3.4 `eng-buy-*`、`eng-signal-*`；`_test_signal_gate_engine` 语义；T3 验收含 29 policy 编排 |
| **M5-T4** 卖路径/过滤门/确认窗 | `abstract::sell_path`、`sell_gate_wrapper` 消费、SellConfirmDebouncer driver、`_emit_sell_signal`、卡 sizing/轮账本/cumLoss/lock/exitKind/blocked 行 | T2 + M1/M3 | `eng-sell-*`、`_test_sell_gate_layer`/`_test_sell_debounce_mechanisms` 语义 |
| **M5-T5** 硬出口/扫描/毕业/外盘 | `abstract::hard_exit` 运行时扩展、`scans.rs`、`external.rs`、premise scan/burst/stall/holdings/liveSync/prune/marketRegime/wssDown、graduation 三挂点 | T3/T4 + M1 FA/M4 watcher | `eng-hardexit-*`、external 实录音 `rust/fixtures/collector/external-market/external-market-wiring.json`、`_test_first_block_exit`/`_test_burst*`/`_test_mm_no_buy_exit`/`_test_early_slam_exit`/`_test_post_fill_*` |
| **M5-T6** 虚拟执行 + 恢复 | `abstract::virtual`（execute_buy/sell/trade/PM 接线/executeTrade 行）、`recover.rs`（`_loadHoldings`/`_restoreHeldTokenPoolState`）、snapshot | T1/T2/T4；复用 M2-T7 ledger/entities | `eng-pool-pm-*`、`eng-recover-*`；`_test_holdings_replay_precision`、`_test_token_pool_buytime` 行为 |
| **M5-T7** live 执行/手工/锁 | `abstract::live`（init trader/wallet/PCS/execute buy/sell/dust/`_liveRecordTrade`/sync/graduatedInfo/熔断/冷却/预取/nonce/WSS receipt hook）、`manual.rs`、PCS 路由、`traders/`、`support/` | T1/T2/T4/T6 + `richer-engine::traders` 接口（已冻结） | `eng-live-*`、`eng-manual-*`；`_test_fast_nonce_manager`/`_test_gas_dynamic`/`_test_exec_parallel_rpc`/`_test_tx_seen_receipt`/`_test_sell_settle_predicate`/`_test_manual_trade_queue`（修 stub 后） |
| **M5-T8** Gate0 边界/停用服务/采集钩子 | 停用服务零调用矩阵、实验 own 键 fail-fast、corpusEnrich/material-id 规则、collector hooks/TPA ingest 计数、OPB 不迁边界、`Gang` 边界拒绝、`latency` 可选 | T1-T7 + M4 | 零调用 spy、E1–E11、B7 material-id fixture、stop 顺序、gate0 正反例 |
| **M5-T9** 端到端对拍/覆盖/修测试债 | fixture schema/harness/比较器落地（§13.3）、virtual/live 集成、与 M2 共享逻辑同输入对拍、全量 pt/spt/arm/key coverage 差集门、修 §14.2 的 3 个测试债 | 全部 + M1/M2/M3 真实现（非 stub 最终 Gate） | `buy_path/sell_path/hard_exits` 集成；coverage 29/7/119/490 差集=0；表内 46 绿（修测试锁后）；表外 3 红转绿 |

> 接口冻结时点：M2-T3/T5/T6/T7 共享 `abstract/ledger/token_pool/entities` 签名按冻结表落地冻结 → M5-T1 验收差集 → T3/T4 并行；T7 依赖的 `traders-live.md`（r3）与 `richer-engine::{traders,support}` 树已冻结（OQ-M5-11 CLOSED；OQ-M5-12 同闭合）。跨 spec 同步项 §3.7 S1–S12 已于 `0b039f8c` 同步并在 r4 闭合 B1/B3/B4 后全部闭合；r5 完成 Observation/K2/K4/K5 跨档同步。

---

## 16. 验收清单

### 16.1 Rust 单测名建议

- `engine_config_defaults_and_merge`（`_applyWsConfig` 全表/base+实验浅合并/collector 分段；B11 未知平台回落 fourmeme）
- `engine_strategy_pack_resolve`（顺序/审计/停用腿/全停用 throw/旧腿 throw/stallClose/去抖/sellKind/模块 fail-fast；复用 M3 gate0 helper）
- `engine_gate0_failfast_and_zero_call`（**U1/U2/U3 + E1–E11 正反例**；unified v2 字符串严格 `'v2'`；模块缺席/factorCheck 缺席；叙事三字段含 Prefetch；默认关服务实验 own 键；base preBuyCheck 不触发；corpusEnrich base true 不拦；错误聚合顺序/文案；停用服务零调用）
- `engine_factor_adapter_single_and_frames`（`factor_adapter` 唯一实现；每帧恰一次 ConversionCounter；缺键/null/NaN/键序；M2 复用同函数）
- `engine_material_id_and_save_token`（B7：`saveToken` 自动提取 `narrative_material_id`、URL 分类优先级/黑名单、23505 容忍返回 true、`_handleNewToken` 不因 false 提前返回）
- `engine_lifecycle_start_stop`（status/started_at/stopped_at/快照/停止顺序；`_runMainLoop` 注册后立即 resolve 不挂起，B4）
- `engine_buy_path_decision_tree`（§5.2 全序、normal 丢弃 blocked metadata 不调终态、T110、FP retry、premise、门层、元数据、写队列）
- `engine_gate_layer_orchestrator`（29 policy × 响应矩阵、usage 裁剪、调用顺序/次数、五段+gateLayer、TPA 惰性、t189SbwBurst、faProjection、续跑重评不覆写 pointType）
- `engine_fp_retry_glue`（登记/到期/skip/翻真/耗尽的 metadata 与续跑、inflight 防重入、腿条件复评翻假不烧预算）
- `engine_entry_premise_glue`（arm/observe/confirmGate/scan/due/undo/yields/unanchor；strict >；T354 confirmGate）
- `engine_sell_path_decision_tree`（过滤门 7 门/blocked 行去重/确认窗 bypass+window+byType/冷却成交或被拦起算/卡 sizing/exitKind/cumLoss/lock）
- `engine_hard_exits_and_t412`（firstBlock/noBuy/slam 10 项/postFillWash 13 类型/postFillRtWave/stopLoss price+time/毕业/burst/cheatExit/externalTrailing/premiseFail；T412 开关项）
- `engine_scans_drivers`（stalled 预扫/水位、holdings 断流门、burst 评估、premise scan、prune/evict、wssDownGuard、marketRegime、manual interval）
- `engine_virtual_execution_and_pm`（buy/sell/executeTrade/PM fee 0.005/Decimal/roundLedger/cards/complete pair/误差钳制 1e-9/PM `getTokenBlockchain` 'bnb'）
- `engine_live_execution_contract`（trader 调用序列/options/余额预取/估算/失败熔断/冷却/externalDisposal/graduatedManual/dust/PCS 路由/`reserveNative` 三级判定 N1/高税拒买/快 `TxSeenSignal.waitFor`）
- `engine_manual_trade_queue`（CAS/滞留清理/买卡与显式金额/卖卡/毕业 PCS override/锁/互斥）
- `engine_external_market_wiring`（arm/disarm/retry/onPrice/trigger/校验/失败保留/Decimal 25% 恰线）
- `engine_recovery_virtual_and_live`（trades 重放 fee 0.001/卡账本/精度钳制/链上对账/`_restoreHeldTokenPoolState` platform null 不冒充/live 持仓）
- `engine_signal_write_queue_and_cache`（异步 insert 150ms 重试/丢弃/串行 metadata/终态链/缓存 FIFO 1024/通知过滤/§5.7 失败语义表）
- `token_pool_contract`（add/buyTime/strategy executions/cooldown/completedPairs/removeLast/evict/cleanup/stats；`config.stagnationCheck` key）
- `portfolio_manager_contract`（create/setInitial/executeTrade/费/精度/事件/summary；无 `averagePurchasePrice`；`getTokenBlockchain` 'bnb'）
- `entities_rows_and_round_summary`（toDatabaseFormat 键序/字段；Trade truthy 0→null；RoundSummary 无统计属性）
- `experiment_instance_lock_contract`
- `engine_full_pointtype_selltype_arm_coverage`（§13.4 差集=0）
- `engine_virtual_backtest_shared_path_parity`（M2 已落后：同假输入下共享纯逻辑等价；factor_adapter 同输出）

### 16.2 Fixture id 前缀与覆盖（B10 可执行方案见 §13.3）

- 前缀 `eng-<area>-<case>` 与 `fa_factor_adapter.json`；`rust/fixtures/engine/index.json` + `coverage.json`（schema 对齐 M2 §7.3）；覆盖 `pointTypes[29]`（含 inactive 原判据临时激活）、`sellPointTypes[7]`、`gateArms[119]`、`factorKeys[490]`；差集=0 由 `check-m5-coverage.cjs` / Rust 测试机检（`pointtype-arm-matrix.json` + M1/M3 注册表导出）。
- 必须含 Gate 0 反例（**统一 `eng-gate0-*`**，§13.3.4；共享 `strategy_pack` fixture 由 M2-T3 交付、M5-T1/T2 验收共用，M2 §2.7 D 映射；M2-only 扩展 `bt-t1-gate0-*` 不替代本组）：模块缺席、factorCheck 缺席、非 `'v2'`、叙事三字段含 Prefetch、默认关服务实验 own 键 enabled:true、base preBuyCheck（不触发）、experiment ws 服务、corpusEnrich base true（不拦）、backtest.knownFactorShortCircuit（M5 忽略）、normal 差异、quirk 逐项、factor_adapter；每个反例 `expect.exit='startup_fail_fast'` + `error_code='BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY'` + `error_contains`（首项聚合头 `[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：` + 按序精确条目，逐字对齐 §3.6.1/§3.6.3/§3.6.4 / M2 §2.7 B）+ `call_counts` 零调用；expect 形状与 M2 §7.3 共用。M5 交易器/live 支撑切片 fixture 采用 `traders-live.md` §8.4 的 r2 平面名→`eng-*` 映射表（路径 `rust/fixtures/engine/fixtures/eng-live-*.json` 等，schema `m5-engine-case/v1`，含 `eng-live-observation-*`/`eng-live-div-safety-*`/`eng-live-telegram-events-*`/`eng-live-default-projection-zero-call-*`）；外盘接线直接使用已录制 `rust/fixtures/collector/external-market/external-market-wiring.json`（external spec §7.4；不建 `eng-external-*`），两者 schema 各自冻结。
- 必须含负例：非法配置 throw 文案（§3.2）、精度钳制边界（1e-9 恰线/大于）、冷却/确认窗边界、T110 恰线、normal 丢弃、PM insufficient、fail-open/closed 方向、异步 K 并发完成序（`async_completion_order`）、Decimal 字符串 canonicalization、observation_exclude 声明（仅允许日志文案/latencyTrace/声明字段）。
- 参数化验收：T3 买路径、T4 卖路径、T5 硬出口、T6 虚拟/恢复、T7 live/手工、T9 coverage 均须通过 harness 独立重放，不接受仅文件名或人工对拍（§13.3.5 命令）。

### 16.3 临时开启 inactive 类型/臂/服务对拍方式

- 29 pointType：实验 config `pointTypes.active` 写完整 29 键表，将目标 inactive 类型置 true（保持注册表原判据不变）；Rust 单测直接注入 `ActiveById`（fixture `eng-pt-*`）。Gate 0 不因 `active:false` 跳过实现（红线）。
- 7 sellPointType：`sellPointTypes.active` 全 true；`sellPointTypes.policy` 注入覆盖（含 `*` star）；停用类型验证回落；脏覆盖 throw（fixture `eng-spt-*`）。
- 119 门臂：通过对应类型 policy 的 `factorCheckArmActivate`（armed/additive/factorCheckArms/factorCheckArmExempt 等，M3 矩阵）逐臂开启；或 fake policy 注入 `gate_layer` 单测（M3 fixtures 已提供全 119 臂参数化；M5 fixture 锁五段落痕/门行三元组/`pass===!blocked`）。统一门层要求三模块 `'v2'`；旧 Jev 代/混代包不迁（Gate0 拒启）。
- 默认关服务（`gmgnPreBuy`/`gmgnWalletStats`/`accountHealthCheck`/`gmgnEntryCheck`/`onlineProfile`）：**不通过开启服务对拍**（不迁）；验证默认/false 零行为零调用；实验自有键显式 `enabled:true` → **启动 fail-fast**（E8/E7；零调用仍断言）。`corpusEnrich` base 默认 true 属活跃配置不拦（E10）；`preBuyCheck` base 根配置不触发（E5）。**`observationSignals` 例外（Lead B3）**：在范围内迁移、默认关、显式 `enabled:true` **不 fail-fast**；按 `eng-live-observation-*.json` 完整契约对拍（含配置非法被引擎 catch→null+error 日志+交易继续；traders-live §4.10.6.1）。

---

## 17. OPEN-QUESTIONS（r5 状态表；Lead 裁定已闭合项标 CLOSED）

### 17.1 CLOSED（Lead 已裁定，已落 r2–r5 条款）

| ID | 事项 | 裁定/落点 | 状态 |
|---|---|---|---|
| **OQ-M5-1** | 默认关服务（`gmgnPreBuy`/`gmgnEntryCheck`/`accountHealthCheck`/`gmgnWalletStats`/`onlineProfile`；**`observationSignals` 例外**）显式 `enabled:true` 处置 | **缺段/false → 零行为零调用；实验自有键显式 `enabled:true` → 启动 fail-fast（E8 服务集 `{gmgnPreBuy,gmgnWalletStats,accountHealthCheck,gmgnEntryCheck}`；onlineProfile 走 E7 读 `experiment.config.onlineProfile`/实验 ws 段）**。**唯一例外 `observationSignals`（Lead B3）**：**在范围内迁移、默认关、显式 `enabled:true` 不走 fail-fast**（E8 排除）；构造/init 失败引擎 catch→`_observationService=null`+error 日志 `观察信号机制启用失败，本次不启用: ...`、交易继续；完整契约见 traders-live §4.10.6.1；零调用矩阵仅默认关路径生效；见 §3.6/§3.6.3 E8/§3.7 S3/S12/§12 | **CLOSED（Lead B2 + B3 例外，r5 修订）** |
| **OQ-M5-2** | M5 legacy 字段/preBuy/GMGN/永久阻断 fail-fast 口径与 Backtest 对齐 | 已按 Lead B1/B2 落：E3（买/卖腿 legacy 非叙事字段 `preBuyCheckCondition`/`repeatBuyCheckCondition`/`gmgnCheckCondition`/`cheatCheckCondition`）、E4 叙事三字段（Call/Trigger/Prefetch）、E5 实验 own preBuyCheck、E6 permanentBlock、E7 OPB、E8 默认关服务、E9 常规、E10 corpusEnrich base、E11 backtest 开关忽略；M2 对齐项 §3.7 S1–S12 已于 `0b039f8c` 同步 | **CLOSED（Lead B2 已裁定 + M2 已同步闭合）**：§3.7 S1–S12 已于 `0b039f8c` 同步，r4 按 QA `qa-m2-m5-spec-reverify.md` 闭合 B1/B3/B4 后全部闭合（§3.7 表） |
| **OQ-M5-3** | `narrativePrefetchCondition` 是否纳入 fail-fast | **纳入 E4 三字段 fail-fast（buy/sell 腿：`narrativeCallCondition`/`narrativeTriggerCondition`/`narrativePrefetchCondition` 非空即拒）**；不再静默忽略 | **CLOSED（Lead B2）** |
| **OQ-M5-4** | module-registry 模块键非 v2/缺席的精确错误码/文案/顺序 | **复用 M3 `richer_strategy::strategy::gate0` helper/常量/错误文案（`assert_gate0_jev_modules_allowed` / `collect_gate0_jev_module_violations` / `gate0_jev_module_error_message` / `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` / `GATE0_JEV_MODULES` / `JEV_V1_MODULE_EXCLUDED_BY_GATE0`）；谓词严格 `!== "v2"`；先于 `resolveModules`**；M5 追加 unified-v2 完整性 U1/U2/U3（§3.6.2）；不再新造错误码/helper | **CLOSED（Lead B1/B3）** |
| **OQ-M5-5** | M5 `normal` 丢弃落行 vs M2 `writeNormalSignals=false` | **Lead 裁定闭合**：M5 照 JS 落 blocked metadata 行且不调 `_updateSignalStatus`；M2 保持默认不写行（差异登记 §3.7 S5）；两处 spec/fixture 分别锁定 | **CLOSED（Lead）** |
| **OQ-M5-6** | FourMeme `metrics.*` 恒 0 quirk | **Lead quirk parity 闭合**：默认逐位复刻恒 0；不顺手修 | **CLOSED（Lead quirk parity）** |
| **OQ-M5-7** | `RoundSummary` 无统计属性 / `eventRecording` 仅构造读取 | **Lead quirk parity 闭合**：默认 parity；若换实现须 divergence+fixture | **CLOSED（Lead quirk parity）** |
| **OQ-M5-8** | `burstCooldownInfo` 不入 metadata / 日志文案 / 重放费 0.001 | **Lead quirk parity 闭合**：默认逐位复刻（§13.1 第24条确定验收）；不顺手修 | **CLOSED（Lead quirk parity）** |
| **OQ-M5-13** | `saveToken` 幂等/23505 容忍/是否提取 `narrative_material_id` | **Lead B7 裁定选 (a)**：`saveToken` 自动调用 `extractNarrativeMaterialId` 并写 `narrative_material_id` 列；错误语义内部 catch 返回 bool；23505 容忍返回 true；`_handleNewToken` 不因 false 提前返回；完整规则/黑名单/优先级见 §8.5；`_enrichCorpus` 不迁（DIV-M5-CORPUS） | **CLOSED（Lead B7）** |
| **OQ-M5-11** | traders 实现 spec 归属与接口冻结（`engine.traders`）：`buyToken/sellToken` 返回字段、`preflightReject`/`externalDisposal`/`graduatedManual` 边界、`shareSignerFrom` 异步语义、`txSeenSignal` race 契约 | **CLOSED（Lead K4，2026-12-24）**：唯一实现/行为权威 = `traders-live.md`（r3）§3–§4.7；模块 = `richer-engine::traders`（abstract §15.1 冻结授权；不另建独立 crate）；引擎调用面摘要见本文件 §7.3/§7.4 并引用 traders-live | **CLOSED（Lead K4）** |
| **OQ-M5-12** | `externalMarket.enabled` 默认值与 spec 归属 | **CLOSED（Lead K2/K4，2026-12-24）**：base `config/default.json` 默认 `enabled:true`（fourmemeWs/flapWs 同值；仅 live 且平台含 fourmeme/flap；显式 `enabled===false` 才关，EOQ-12 `0`/`'false'` 仍启用）；归属 = `external-market.md`（r4，M4 `richer-collector`，ledger `collector.external-market`）；初始化失败按 **DIV-M4-001 fail-closed**（保留接管/告警/周期重试，不回落旧内盘卖腿；非「仅告警不降级」）；配置非法 `drawdownSellPct` 硬 throw；挂点/字段见 external §2.7 | **CLOSED（Lead K2/K4 + DIV-M4-001）** |

> 注（r5）：OQ-M5-2 维持 CLOSED；M2 侧已于 `0b039f8c` 同步 §3.7 S1–S12，并于 r4 闭合 B1/B3/B4（M2 §2.7 B 错误文案模板逐字对齐 M3 `gate0.rs` + 本文件 §3.6.1/§3.6.3/§3.6.4、§7.3 startup fail-fast expect 形状、Gate0 fixture 归属 `eng-gate0-*` 共享 + `bt-t1-gate0-*` M2-only 映射）；`DIV-M5-CORPUS` 已由 Lead 登记 commit `0e15cda0`。r5：OQ-M5-1 按 Lead B3 修订（Observation 例外）；OQ-M5-11/12 闭合并自 §17.2 移入。

### 17.2 OPEN（留待 Lead/实现冻结；不得擅自改语义）

| ID | 事项 | 现状/建议 | 影响 |
|---|---|---|---|
| **OQ-M5-9** | 时钟/Decimal 注入与 Number 往返语义：virtual `_executeBuy` 的 `tokenAmount = Decimal(amountInBNB).div(price).toNumber()` → `executeTrade` 再 `parseFloat`；业务时间逐点映射 Clock 后哪些输出逐位；PM trade id `Math.random` 的 IdGen 替代 | 建议：所有业务时间/去抖/超时走 M1 Clock/TimerScheduler；`Date.now()` 逐点映射；`Math.random` 用 IdGen；Number 往返按 fixture 实测决定是否保留 double 舍入（E5d 已修 sell 方向）；Clock/Id 契约与 M2 统一并登记 divergence | 对拍/确定性 |
| **OQ-M5-10** | 地址大小写/键规范化：TokenPool 原样 key；PM positions lowercase；`_tokenCards`/`_roundLedger`/`_cumLossTotals`/`_tokenLocks` 原始入参地址 | 建议按 JS 原样（fixture 覆盖混大小写输入），或 Lead 裁定统一小写（需 divergence） | 键查找/恢复/记账 |
| **OQ-M5-14** | `main.js` 在 `engine.start()` 前已 `updateStatus('running')`，`start()` 内又写一次 `_updateExperimentStatus('running')`（started_at 覆盖两次、stopped_at=null）；`run-engine.js` 不写 running 直到 `start()` | 默认 parity；记录 DB started_at 取第二次（start 时）；Rust CLI 若合并需 divergence | 启动时间/状态 |
| **OQ-M5-15** | `_checkAndCalculateStats` 写入在实时轮询 interval，`stop()` 不主动计算最终 stats（仅快照） | 建议 parity；是否在 stop 补最终 stats 请裁 | 统计终态 |
| **OQ-M5-16** | `FactorBuilder.buildFactorValuesForTimeSeries`（白名单显式键+白名单外全量透传，signal `trendFactors` 形状）与 `buildPreBuyCheckFactorValues`（默认投影键集）的权威 spec 归属 | core spec Q3 裁定归 richer-fa（M1/M2）；当前 M1-T4 spec 未展开两函数，**须 M1 FA owner 补权威/夹具后再冻结 M5 信号 metadata 逐键 fixture**；M5 只消费输出 | 信号 metadata 逐键对拍 |

---

## 18. 修订记录

- **r7 生产影子运行注记（2026-12-25，rm-integration-dev/live-ops；不改 spec 契约）**：182 virtual 影子实验 `f7a1b16d-a2b9-4c07-b04e-5588246fff47` 实测（报告/证据 `docs/rust-migration/gates/m5-prod-shadow-run-{report.md,evidence.json}`）——真实 ANKR WSS+DB+策略包 v185 跑通、虚拟模式零 live 发单、并发写安全（`wss_price_ticks` ignore-duplicates；`wss_events` 重复行容忍）；发现 **B1**：启动期 flap quote-map 全表同步加载（3,829,691 行 → ~5.5–6min 阻塞、RSS 峰值 7.14GB）触发 wss-down 强制重连，启动窗 6 个 fourmeme token 影子未处理（建议 live canary 前修：异步/水位化加载 + pending-log 重连重试）；N1 并发 `wss_events` 重复行、N2 ticks 首写者胜残留、N3 `totalTrades=undefined` 文案。**不标 Gate 4/5/M5 完成；真实 live canary 未做。**
- **r6 M5 N4 SIGINT/SIGTERM（2026-12-25，rm-rust-dev）**：新增 §2.4.1——`richer-cli/src/signal.rs`（Unix `libc::sigaction` 首信号原子记录 / 第二信号 `_exit(128+sig)` / `SignalGuard` 恢复与 unsafe 审计）；`RealRunLoop` 轮询停止标志（50ms）与可注入 `stop_flag`/`stop_signal`；`EngineApp` 信号/启动中信号/幂等 stop/锁释放/日志/退出码 0（附加 `stoppedBySignal`）；`richer-cli` `cfg(unix)` 直接依赖 `libc 0.2`（lock 仅增边，无新包/版本，offline 可构建）；与 JS 退出码/日志/状态差异及候选 divergence `DIV-M5-SIGNAL-001/002`（未改 `divergence.json`）；测试（signal 单测 5 + `m5_engine_cli` 26 + `m5_signal_graceful` 4，真实二进制 loopback 信号演练）与 4/4 tamper；非 Unix 运行时声明不支持；不标 Gate 5。
- **r5+ M5-T9 交付说明（2026-12-25；不改既有契约）**：落地 `scripts/rust-parity/record-m5-engine-fixtures.cjs` / `check-m5-coverage.cjs`、扩展 `fixture_runner.rs`（module/classify/arm/engine_scenario 族 + outputs 深比较 + 新 ops）、新增 `m5_t9_coverage.rs`/`m5_t9_engine_families.rs`；录制 207 fixtures = 188 JS-oracle + 19 rust-spec：29 pt / 7 spt / 119 arms / 1 键透传 / 20 module_contract / 14 engine_scenario / 17 gate0（E1–E8/E10/E11 + U1/U2/U3 + E2/E2b；含 M2 5 gate0）+ E9 常规 fail-fast（非 gate0 命名）；覆盖门 PASS 差集=0（engine-only 缺失=0）；§14.2 三个 JS 测试债修绿；剩余缺口见 §13.3.5 落地说明。
- **r5（2026-12-24，按 QA `docs/rust-migration/gates/qa-m5-traders-live-spec-review.md`（FAIL K1–K8）+ Lead 裁定修订）**：
  - **K1**：ObservationSignalService 例外全篇同步——§0.1 拆行（`richer-engine::support::observation` 范围内迁/默认关）、§0.3 例外行、§2.3 步骤 14、§3.1 检测面剔除、§3.6 顶部/E8 服务集剔除 `observationSignals`（新 S=`{gmgnPreBuy,gmgnWalletStats,accountHealthCheck,gmgnEntryCheck}`）、零调用矩阵例外、§6.9、§12 拆行、§17.1 OQ-M5-1 修订（显式 enabled 不 fail-fast；构造/init 失败 catch→null+error 日志交易继续；契约 traders-live §4.10.6.1）；§13.3.4/§16.2 收录 `eng-live-observation-*` 关联说明。
  - **K2**：§6.8/§7.3/§8.2/§8.4 与 traders-live r3 同步——`_liveRecordTrade` 对账 try/catch/告警/永不抛/Trade 必落（DIV-M5-LIVE-003）；`legProceedsUsd` Decimal 原式；`_liveGraduatedInfo` 扩展 `{graduated,quoteToken,dexPool}`/FA true 不降级/DB 补全（DIV-M4-002）；§8.2 `_loadHoldingsLive` 恢复钩子不被 watcher 门控（DIV-M4-001）；§6.8 init 失败 fail-closed/degraded、arm/register/retry 同步；OQ-M5-11/12 闭合（§17.1）并从 §17.2 移除。
  - **K4/K3**：§15.1 增列 `traders/`（11 文件）与 `support/`（5 文件）完整树、`abstract/live/adapters.rs`，第 1 条路径授权扩展为含 `traders::*`/`support::*`，第 4 条依赖边补 `richer-config`/`richer-supabase` 并明确禁 `richer-backtest` 反向、traders 不独立建 crate；冻结表新增两行 owner；§15.2 T5/T7/冻结注同步（external 接线 fixture 用实录音）。
  - **K5**：§13.3.1 `eng-external-*` 修正为 external 实录音例外（`rust/fixtures/collector/external-market/external-market-wiring.json`，commit `8a6a7bf2`，88 cases；8 文件/450 cases）；§13.3.4 `eng-live-*` 补 traders-live §8.4 映射全部 `eng-live-*`/`eng-quirk-*`/`eng-recover-*`/`eng-manual-*`；§16.2 补映射表/双 schema 关系；`eng-external-*` 不再新建。
  - **非阻断**：§11.1 注入面命名对齐（DB 补 `ObservationRepo`（init 分页；`support::observation` 经 trait 注入）；`ChainRpc` 完整 live 方法面引 traders-live §2.2；`EventSink` 对齐 §4.10.4）；§13.3.1 路径约定；§15.1 冻结表/调用说明；§18 记录。
- v1（2026-12-24，rm-js-archaeologist）：初稿。覆盖 AbstractTradingEngine / FourMemeWssTradingEngine / FlapWssTradingEngine / TokenPool / PortfolioManager(+Calculator/Tracker) / entities / Lock / TxSeenSignal / latency-trace；与 M2 Backtest、M1 core/strategy、M3 analysis 对齐引用；初版实测记录与 OQ 清单。
- **r4（2026-12-24，按 QA `docs/rust-migration/gates/qa-m2-m5-spec-reverify.md` B1–B4 + N1–N10 修订；审阅快照 `0b039f8c`）**：
  - **B1**：M2 §2.7 B 错误文案模板以 M3 `rust/crates/richer-strategy/src/strategy/gate0.rs` 实文件 + 本文件 §3.6.1/§3.6.3/§3.6.4 为唯一模板源逐字对齐（聚合头 `[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：`、E1 来源枚举 `<config.platform|resolved platforms|token meta>`、E2b `M5 仅迁…`、E3/E4 分条、E5/E6 分条、占位符统一 `<JSON value>` := `value.js_json_stringify()` 带引号）；核对 M3 `gate0.rs` 与 §3.6.1 文案无差异（实文件 `gate0_jev_module_error_message` 与样例逐字一致；M5 自身仅占位符记法不同，r4 统一为 `<JSON value>`）。§3.6.3 表头/E2/E3/E4/E5/E6 与 §3.6.1 同步占位符。
  - **B2**：§3.6.2/§3.6.4/§3.7 状态段、§3.7「M2 当前文本」S1–S12 全量更新为「已于 `0b039f8c` 同步」实际文本，S1–S12 标为已同步闭合（B1/B3/B4 修复后闭合）；§10.1/§10.3/§15.1 去除 r3 遗留的跨 spec 待同步陈句（owner/`'passed'` 均已改为已同步实际文本）；§17.1 OQ-M5-2 注、§18 同步；清除全部 r3 遗留待同步表述。
  - **B3**：统一 Gate0 fixture 归属：共享 `strategy_pack` 的 Gate0 fixture 一律 `eng-gate0-*`（M5 §13.3.4/§16.2；M2-T3 交付、M5-T1/T2 验收共用），M2-only 扩展 `bt-t1-gate0-*` 映射见 M2 §2.7 D；删除孤立 `bt-t5-failfast-*`；§13.3.5/§15.1/§16.2 同步。
  - **B4**：§13.3.2 `factors_key` 语义消歧（= `input.fa.build_factor_results` 具名因子集键，示例 `fire-1`，缺省=`token` 地址，键缺失 fail-loud）；`expect.exit/error_code/error_contains/calls/call_counts` 与 M2 §7.3 共用形状声明；§13.3.5 注明录制器/覆盖率脚本为 M5-T9 待落地交付物（N10）、Gate0 拒启类不依赖 JS 录制器。
  - **N1–N10**：N3 §3.2 允许条件补「无 `factorCheck`」；N4 E8 base「默认 `false` 或缺段=关」（E7 同）；N6 共享模块切片统一 T3/T5/T6/T7（§10.1/§15.1/§15.2）；N7 S5 差异注明 spec 内登记、非 `divergence.json`（§10.3/§3.7 S5）；N8 占位符统一 `<JSON value>`；N10 录制器待 M5-T9 落地说明（§13.3.5）；N1/N2/N5/N9 由 M2 r4 对应修订与本节记载。
- **r3（2026-12-24，按 QA r2 复验 F1/F2 修订；commit `0e15cda0` 报告）**：
  - **F2（B1 残留矛盾）**：§3.3/§5.2 将「合法包恒三模块 v2/`_gateLayerUnified` 恒真」限定为 **U1/含 `signalGate` 合法包**；§3.6.2 U3 无门纯 `condition` 包允许（无门服务、不调 `_gateLayerEvaluate`）。§3.6 顶部时机与 §3.6.2 判定顺序统一为「config(E1/E5/E6/E7/E8) → 读策略包 → M3 helper → E2b → resolveModules → 标准校验 → E3/E4」；§3.6.4 violations 顺序补 E1 固定位置。
  - **F1（跨 spec 状态）**：§3.6.4/§3.7 当时记录为 M2 同步尚未完成并登记 `DIV-M5-CORPUS` commit `0e15cda0`（**该状态已被 r4 取代：M2 已于 `0b039f8c` 同步，r4 闭合 B1/B3/B4 后全部闭合**）；OQ-M5-2 保持 CLOSED（Lead B2 裁定/M5 条款已定）。
  - **非阻断清理**：§1.2/§6.5/§9.5 的 OQ-M5-7/OQ-M5-8 引用改为已闭合 quirk parity 裁定；`DIV-M5-CORPUS` 各处补登记状态。
- **r2（2026-12-24，按 QA `qa-m5-spec-review-abstract-engine.md` B1–B11 + N1–N11 修订）**：
  - **B1/B3**：§3.6 重写为 M3 `strategy::gate0` helper/常量/文案复用 + unified v2 判定表 U1/U2/U3（严格 `'v2'` 字符串；缺席/未启用=失败；`factorCheck` 允许 v1；纯无门无 signalGate 无统一门包允许）；旧 Jev/混代链 M5 不迁/拒启；§3.7 登记与 M2 §2.7/§6.2 张力及同步项。
  - **B2**：§0.3/§3.1/§3.6/§12 落 Lead 裁定：叙事三字段（Call/Trigger/Prefetch）非空 fail-fast（E4）；legacy 7 字段（买/卖腿 E3）；默认关服务实验自有键显式 enabled:true fail-fast（E8，含 `gmgnWalletStats`）；OPB 读 `experiment.config.onlineProfile`/实验 ws 段（E7）；base `preBuyCheck` 不触发（E5）；`corpusEnrich` base 默认 true 不拦（E10/DIV-M5-CORPUS）；与 Backtest §2.7/§6.2 差异列同步。
  - **B4**：§2.4 `start()`/`_runMainLoop` 注册后立即 resolve（不悬挂；挂起需 divergence）。
  - **B5**：§9.6/§16 `TxSeenSignal.waitFor` 方法名与接口冻结（非 `waitForTransaction`）。
  - **B6**：§6.5/§13.1 SLAM_NO_COVER_TYPES 10 项；做市类型集合 13 项（§13.1/§12/§16 同步）。
  - **B7**：§8.5 `ExperimentDataService.saveToken` 自动提取并写 `narrative_material_id`（规则/优先级/黑名单/选项(a)）；错误语义内部 catch 返回 bool、23505 容忍 true、`_handleNewToken` 不因 false 提前返回；`_enrichCorpus` 不迁 DIV-M5-CORPUS。
  - **B8**：§14 重写为表内 46 文件（43 绿/3 红）实测与准确红因；新增表外 3 红+`_test_trader_trades` 及处理决定（M5-T9 修 stub/断言）；列 17 项表外相关绿；§18 计数与表一致。
  - **B9**：§10.1/§15 落共享归属：`richer-engine::factor_adapter` 唯一实现；TokenPool/PortfolioManager/entities 单一归 `richer-engine`（M2 依赖复用不双实现）；路径对齐 M2 `richer-engine::abstract::{strategy_pack, gate_orchestrator, premise, hard_exit, sell_gate_wrapper, status}`；依赖单向 `richer-backtest → richer-engine`；M2-T1..T9 先落共享接口冻结、M5-T1 只填缺口；§3.7 S4 记录 `preBuyCheckResult.reason` 应为 `'跳过购买前检查'` 并列 M2 同步；entry-premise owner 同步项 S6。
  - **B10**：§11.1 全量 trait 表（新增 ChainRpc/PriceOracle/WalletDecryptor/ExternalMarket/Logger/AlertSink/EventSink/LatencyTracer/LockManager/FileSystem/ProcessProbe 等；必须/可选列；删不一致的 `getTokenAddressBalance` 调用面改 `ChainRpc` 注入）；§13.3 重写为可执行 fixture schema v1/ops/harness/录制器/虚拟时间/异步完成序/observation 排除/Decimal canonicalization/diff 规则/Gate0 反例与 T3–T7/T9 验收映射。
  - **B11**：§3.1/§3.6 E1 固定未知平台照 JS `['fourmeme']` 回落（仅 `gang` 拒启；如需拒须 divergence）。
  - **N1–N11**：N1 reserveNative 三级判定式及三 fixture；N2 stallTriggerContext 分支；N3 classifyExitKind 8 分支；N4 §6.7 交叉引用；N5 TokenPool `config.stagnationCheck`；N6 PM `getTokenBlockchain` 'bnb' 与 Trade truthy 0→null；N7 T110 unanchor 重新 admit 后 `prevFireAt=-Infinity` 返 true；N8 OQ 状态表；N9 §13.1 第24条确定验收与 `_test_card_position_mechanisms` 去重；N10 §5.7 写失败语义表；N11 §12 三列停用清单（含 `gmgnWalletStats`/`corpusEnrich`）。
  - 闭合 OQ：OQ-M5-1/2/3/4/5/6/7/8/13（§17.1）；保留 OPEN：OQ-M5-9/10/11/12/14/15/16（§17.2）。
