# richer-backtest · BacktestEngine 回测引擎语义规格（M2 前置全量盘点）

> 状态：spec 初稿（rm-js-archaeologist），待 QA/Lead 预审；**不自行改策略语义**，歧义全部列入 §12 OPEN-QUESTION
> 语义基线：`093732b3`（tag `rust-migration-base-20261224`）；本 spec 涉及的全部 JS/MD 目标文件相对基线 `git diff` 为空（2026-12-24 本地核对）
> 目标 crate：`richer-backtest`（ledger `modules[id="backtest.engine"]`）
> JS 源：
> - `src/trading-engine/implementations/BacktestEngine.js`（4835 行）
> - `src/trading-engine/core/BacktestTickCache.js`（613 行）
> - `src/trading-engine/backtest/BacktestWriteBuffer.js`（512 行）
> - `src/web/services/ExperimentStatsService.js`（226 行）
> - `src/trading-engine/core/token-create-meta.js`（54 行；归属 richer-backtest / M2）
> - 辅助/被依赖：`src/trading-engine/core/AbstractTradingEngine.js`（M5 归属，回测依赖其策略包解析、门层编排、前提确认、硬出口、卖过滤包装）、`scripts/run-backtests-parallel.cjs` + `scripts/lib/backtest-parallel-plan.cjs` + `scripts/tmp-run-backtests-serial.sh` + `scripts/tmp-check-running-backtest.cjs`（M2 切换所需闸门/跑批器）
> 已迁依赖（只引用接口，不重复展开）：`docs/rust-migration/specs/richer-core/core-pure-modules.md`（block-clock / sell-debounce / replay-yield / SellConfirmDebouncer / TickDebouncer / BuySignalThrottle / FpRetryTracker / platforms）、`richer-strategy/condition-evaluator.md`、`richer-strategy/strategy-engine-legs.md`、`richer-fa/factor-aggregator-plan.md`
> 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3

本文件是**可执行语义规格**：所有分支/阈值/字段形状按 JS 源码逐行核对；数值/边界例均来自 **Node 探针实测**或既有单测实测输出（正文标注来源），不凭手算。Rust 实现要求：非浮点字段逐位一致（bool/string/null/结构/数组顺序/门三元组/拒绝码），浮点 abs/rel ≤ 1e-9（`docs/rust-migration/README.md`）；缺失 ≠ null；时钟全部显式注入；不得以 `active:false` 或停用服务为由删分支（见 §6.3）。

---

## 1. 范围与总览

### 1.1 模块导出与方法清单

`BacktestEngine.js` 模块导出（**8 件**，源码 L4835；单测 `_test_backtest_window_token_universe.cjs` K3 与 `_test_backtest_case_channel.cjs` 锁）：

```js
module.exports = {
  BacktestEngine, compareByChainOrder, filterTokenMetaByAddresses, filterTickRowsByTokenSet,
  buildWindowCacheScopeKey, buildCaseCacheScopeKey, memPullTicksFromIndex, ensureTicksBlockTime,
};
```

`BacktestEngine extends AbstractTradingEngine`；方法分段（行号 = 基线）：

| 段 | 方法（行号） |
|---|---|
| 生命周期 | constructor 237；_updateComponentLoggers 325；_initializeComponents 334；`_initializeDataSources` 342；stop 2785 |
| 装载 | `_usesLegacyPreBuy` 1158；`_isTpaGateActiveForLoad` 1172；`_runLoadPipeline` 1186；`_preloadTpaTokenProfiles` 1272；`_preloadNarrativeRows` 1286；`_preloadSniperFlagsSafe` 1342；`_buildEarlyReplayIndex` 1362；`_loadTokenMetadata` 1385；`_loadTokenMetadataFromSourceExperiment` 1407；`_loadTokenMetadataFromEvents` 1461；`_loadTokenMetadataFromCaseSet` 1637；`_loadWssTicks` 1700；`_loadRawTickRows` 1763；`_fetchPlatformTicksRows` 1834；`_fetchHeadTickId` 1955；`_probeIncrementalTickId` 1990；`_anchorRowExists` 2029；`_getClient` 2039；`_tickSourceQuery` 2060；`_tickScopeEq` 2065；`_mapPool` 2077 |
| 主循环 | `_runMainLoop` 2101；`_syncHoldings` 2541（空实现）；`_loadGraduationEvents` 2554；`_loadSameNameSnapshots` 2673；`_consumeGraduationEvents` 2729；`_emitGraduationSell` 2758；`_advanceDebouncer` 2811 |
| 注册/买 | `_registerToken` 2822；`_runBuyEvaluation` 2901；`_gateLayerPullTicks` 2967；`_fpRetryTickBacktest` 2977；`_evaluateBuyPath` 2996 |
| 卖/硬出口 | `_stopLossHit` 3811；`_emitStopLossSell` 3830；`_scanHoldingsStopLoss` 3850；`_scanBurstCooldown` 3873；`_emitBurstCooldownSell` 3896；`_premiseGateAnchorMs` 3914；`_premiseEvaluateSellPath` 3922；`_emitFirstBlockExitSell` 3929；`_emitNoBuyExitSell` 3941；`_emitSlamNoCoverExitSell` 3951；`_emitPostFillWashExitSell` 3962；`_emitPostFillRtWaveExitSell` 3972；`_scanStalledSellLegs` 3986；`_buildFaPruneProtectedSet` 4030；`_evaluateSellPath` 4048；`_evaluateSellPathAt` 4056；`_startSellLegCooldown` 4098；`_onSellDebounceFire` 4105；`_reconfirmAndSell` 4120；`_emitSellSignal` 4152 |
| 执行/收尾 | `_executeBuy` 4314；`_executeSell` 4377；`_calculateBuyAmount` 4489；`get currentBalance` 4513；`_forceSellAllRemaining` 4530；`_createPortfolioSnapshot` 4611；`executeTrade` 4650；`_bufferSignalUpdate` 4734；`_updateSignalStatus` 4752；`_updateSignalMetadata` 4763；`_evaluatePermanentBlock` 4778；`getStats` 4814 |

模块级纯函数（同文件导出）：`filterTokenMetaByAddresses` 98、`filterTickRowsByTokenSet` 122、`ensureTicksBlockTime` 160、`memPullTicksFromIndex` 171、`buildWindowCacheScopeKey` 217、`buildCaseCacheScopeKey` 228、`compareByChainOrder` 232、`sha1Hex` 47（内部）。模块级常量：`_permBlockFnCache = new Map()`（FIFO 1000）、`TICK_PAGE_SIZE=500`、`TICK_UNORDERED_LIMIT=1000`、`MAX_TICK_PAGES=2000`、`TOKEN_CHUNK_SIZE=50`、`PAGE_ATTEMPTS=3`、`LOAD_POOL_CONCURRENCY=5`、`SNAPSHOT_INTERVAL_MS=30000`、`TICK_SELECT_COLUMNS`（L79 字面量：`id, token_address, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, block_number, block_time, tx_hash, log_index, price_outlier, platform, quote_token`）。

### 1.2 范围边界（与 M1/M3/M5/M6 的分工）

- **本 spec 展开**：BacktestEngine 自身全部分支、BacktestTickCache、BacktestWriteBuffer、ExperimentStatsService、token-create-meta、回测专属纯函数/常量/排序/缓存/闸门驱动。
- **只引用不重复**：M1 已迁纯模块（见上「已迁依赖」）；`StrategyEngine`/`ConditionEvaluator` 内部语义（T1/T2）；FA 因子公式（M1-T4）。
- **归属 M3（未迁，回测为其消费者）**：`point-type-router`、`sell-point-type-router`、`factor-pre-buy-check`、`factor-responders`、`act-stage`、`cheat-grade`、`CheatCheckService`/`BuyPointCheckService` 因子代路径、`tpa-gate` + `tpa-conviction`、`stall-sell-leg`、`factor-sell-filter`、`sell-gate-layer`、`burst-cooldown-exit`、`entry-premise`、`profit-lock-exit`、`market-maker-types`、`mm-shape-monitor`、`sell-point-type` 分类逻辑。本 spec 只锁回测的**调用点/参数/顺序/落痕契约**；判据内部见 M3 spec。M2 实施时必须先落这些接口的 trait 或等待 M3 crate（§9/§10）。
- **归属 M5**：`AbstractTradingEngine` 基类通用方法（`initialize`、`_resolveStrategyPack`、`_buildStrategyConfig`、`_gateLayerEvaluate`、`_fpRetry*`、`_premise*`、`_firstBlockExit*` 等硬出口判定/策略构造、`_factorSellFilterEvaluate`、`_sellDebounceTypeKey`、`_getAllHoldings`、`_getHolding`、`_updateExperimentStatus`、`_createPortfolioSnapshot` 基类版）、`PortfolioManager`、`TokenPool`、`Trade`/`TradeSignal` 实体、live 引擎。本 spec 记录它们的**回测侧契约**与覆盖差异。
- **Gate 0 不迁（§6.2）**：叙事引擎/Jev v1/legacy preBuy/GMGN 服务/gang/OPB 等；但 BacktestEngine 源码仍保留其调用路径——M2 需保证「停用服务默认态」逐位一致，并决定 legacy 配置形状是 fail-fast 还是保留最小实现（OPEN-QUESTION §12）。
- **M6**：Web 页面/API；本 spec 仅记录行写点与 metadata 形状供 Web 读。

### 1.3 矩阵与测试映射

- `docs/rust-migration/ledger.json`：`modules[id="backtest.engine"]` → `crate=richer-backtest`，`milestone=M2`，`js` = 4 个主文件；`tools.cli`（`scripts/run-backtests-parallel.cjs` 等）→ `richer-cli` / `M2/M3`。
- `pointtype-arm-matrix.json`：本模块**不定义** pointType/门臂/FA 键；但回测是 29 pointType / 7 sellPointType / 119 门臂 / 490 因子键的**执行环境**。§11.3 列「临时开启 inactive 类型/臂」的对拍方式。
- `test-matrix.json`（`suggestedCrate=richer-backtest`，均 `pending-triage`）与基线实测状态（2026-12-24 本地 `node test/<file>`，`perl alarm 90`）：

| 测试 | 基线结果 | 对应本 spec 章节 |
|---|---|---|
| `_test_backtest_block_clock.cjs` | 0（76 通过） | §3.6、§4.1（B 段主循环接线）、`core-pure-modules.md` §4 |
| `_test_backtest_case_channel.cjs` | 0（36 通过） | §3.1.c、§3.5、§3.7 |
| `_test_backtest_chain_order.cjs` | 0（14 断言） | §3.3、§3.7、§8 |
| `_test_backtest_dust_tick_gate.cjs` | 0（36 通过） | §2.3、§4.1、§8 |
| `_test_backtest_fa_prune.cjs` | 0（55 通过） | §2.3、§4.1、§4.5、§8 |
| `_test_backtest_keyset_paging.cjs` | **1（基线陈旧红）**：`FAIL: this._fetchHeadTickId is not a function` —— 测试 stub 仍按 2026-09 的 keyset 形状构造，未随 headAnchor 锚定重构更新；R 段（tick_cache 测试 R1-R7）已覆盖真形状 | §3.3 |
| `_test_backtest_load_fast.cjs` | 0（42 断言） | §3.3、§3.4、§3.5、§2.3 |
| `_test_backtest_load_pool.cjs` | 0（28 通过） | §3.3、§3.5、§3.7 |
| `_test_backtest_mem_pullticks.cjs` | 0（11 断言） | §3.7 |
| `_test_backtest_narrative_gate.cjs` | 0（12 通过） | §4.2（legacy 叙事链；停用服务耦合） |
| `_test_backtest_parallel_runner.cjs` | 0（42 断言） | §10、§5.5（runner 闸门） |
| `_test_backtest_perf_probe.cjs` | 0（39 通过） | §4.1（perf 指标）、§4.2 |
| `_test_backtest_platform_parallel.cjs` | 0（21 通过） | §3.3 |
| `_test_backtest_preload_overlap.cjs` | 0（60 通过） | §3.2 |
| `_test_backtest_quote_token_passthrough.cjs` | 0（9 passed） | §3.3 |
| `_test_backtest_skip_normal_signal.cjs` | 0（15 通过） | §4.2 |
| `_test_backtest_tick_build_skip.cjs` | 0（39 通过） | §4.1 |
| `_test_backtest_tick_cache.cjs` | 0（83 断言） | §3.4 |
| `_test_backtest_token_filter.cjs` | **1（基线陈旧红）**：D7 断言 regex 仍要求 5 件导出，源码现为 8 件（F8 同 regex；F6/F7 行为断言通过） | §3.1.e |
| `_test_backtest_tpa_tick_time.cjs` | 0（12 / 0 失败） | §3.2、§3.7 |
| `_test_backtest_trigger_factor_subset.cjs` | 0（18 通过） | §2.3、§4.2 |
| `_test_backtest_trigger_leg.cjs` | 0（12 通过） | §4.2（C84 触发腿回测口径） |
| `_test_backtest_window_token_universe.cjs` | 0（43 断言） | §3.1.b、§3.1.d、§1.1 |
| `_test_backtest_write_buffer_async.cjs` | 0（50 通过） | §5.3 |
| `_test_fa_backtest_speedups.cjs` | 0（7 通过） | §4.2（FA 侧，引用 FA spec） |
| `_test_replay_yield.cjs` | 0（36 通过） | §4.1（引用 core spec） |
| `_test_backtest_perf_probe` 相关其他单测 | 见 §11.2 | — |

> 基线陈旧红两条（keyset_paging / token_filter D7·F8）**不是代码回归**：均为测试锁形状过期（stub 缺新方法 / 导出 regex 未随 8 件更新）。Rust 验收不得以「JS 该测试红」跳过该段，须以 `_test_backtest_tick_cache.cjs` R 段与真形状 fixture 为准。
> 其他直接相关单测基线实测：`_test_stop_loss_rules`(69 通过)、`_test_sell_block_cooldown`(61)、`_test_permanent_block_cache`(25)、`_test_buy_phase_routing`(31)、`_test_early_replay_index`(13)、`_test_holdings_replay_precision`(26；⚠ 实为 `FourMemeWssTradingEngine._loadHoldings` 持仓重放精度，非 BacktestEngine，仅作 PM/Decimal 参考)、`_test_first_block_exit`(30)、`_test_mm_no_buy_exit`(27)、`_test_early_slam_exit`(20)、`_test_post_fill_wash_exit`(32)、`_test_post_fill_rt_wave_exit`(33)、`_test_burst_cooldown_exit`(28)、`_test_t412_sell_switch`(12)、`_test_fp_retry_gate`(全绿)、`_test_sell_debounce_leg_config`(282)、`_test_sell_debounce_mechanisms`(109)、`_test_signal_gate_engine`(143)、`_test_buy_signal_throttle`(47)、`_test_tick_debouncer`(17/17)、`_test_card_position_mechanisms`(28)、`_test_act_front_gate`(0，日志尾巴)、`_test_entry_premise`(**1 基线陈旧红**：I1 主包锁过期，core spec 已登记)。

### 1.4 运行入口与调用序

```text
main.js start-experiment -e <id> [--force]            （或 src/run-engine.js <id>）
  → 单实例锁 acquireExperimentLock(id)（main.js L109；锁拒启不动 DB status）
  → ExperimentFactory.load(id)                         （--force 仅把 status 置 initializing；不清理旧 signals/trades）
  → new BacktestEngine()                               （--force 重跑 = 旧行保留，新信号/交易追加 → 翻倍污染，只能新实验或用户裁定后清理）
  → engine.initialize(id)
      1. AbstractTradingEngine.initialize：加载实验行 → _resolveStrategyPack()（DB strategy_library → _strategyDefinition/_strategyResolved，写回 config.strategyResolved）
      2. _updateComponentLoggers()
      3. _initializeComponents()：Backtest 先按 config.backtest.initialBalance（truthy）覆盖 → super（TokenPool/PortfolioManager 创建 portfolio/tokenPool 初始化/telegram/statsConfig/RoundSummary）
      4. _initializeDataSources()：配置解析 → 组件构造 → _loadTokenMetadata() → _runLoadPipeline()
  → engine.start()                                     （基类：status RUNNING、_updateExperimentStatus('running')、await _runMainLoop()）
  → _runMainLoop() 完成 → finally 写 experiments.status=completed/failed → completed 时 ExperimentStatsService 写 experiments.stats
```

- `--force` 不删旧 `strategy_signals`/`trades`/`experiment_tokens` 等行；重跑同一回测实验会叠加新行（`experiment_tokens` 走 23505 跳过）。**M2 CLI 必须保持该语义或在 §12 请裁定**，不可静默清表。
- 回测「跑没跑完」不看 `experiments.status`：跑批器看日志 `收益统计已写入` + 进程退出（T288 教训）。

---

## 2. 构造、配置解析与初始化契约

### 2.1 constructor（L237-321）字段初值（精确键/类型）

```js
super({ id: `backtest_${Date.now()}`, name: 'Fourmeme Backtest Engine (tick replay)',
        mode: TradingMode.BACKTEST, blockchain: 'bsc', ...options });
```

`options` 可覆盖 id/name/mode/blockchain；`Date.now()` 仅作引擎实例 id 标签（不进 DB 决策字段；注意 Rust 注入 Clock 或接受非确定性 id）。基类字段：`_status=STOPPED`、`_loopCount=0`、`_signalRowCache=Map`、`_signalMetaWriteChains=Map`、`_signalInsertWaits=Map`、`_pointTypeActiveById=null`、`_pointTypeCardQuota=null`、`_sellPointTypeActiveById=null`、`_sellPointTypePolicyById=null`、`_premise*` 初值（见 core/T2 spec）、`_sellHardExitsEnabled=true` 等。Backtest 自有初值：

| 字段 | 初值 | 语义 |
|---|---|---|
| `_sourceExperimentId` | null | 源实验通道；`_initializeDataSources` 赋值 |
| `_tickCacheScopeKey` | null | 缓存 scope key（`win-…` / `case-…` / 无=源实验 id 直用） |
| `_ticks` | `[]` | 回放 tick 数组（链上真序） |
| `_tokenMeta` | `new Map()` | lower/原键原样 `token_address` → 九键 meta（token 集合唯一真相源） |
| `_seenTokens` | `new Set()` | 已 `_registerToken` 的 token（首见注册/落库门） |
| `_buyingTokens` / `_sellingTokens` | `new Set()` | 买/卖路径防重入 |
| `_tokenBlacklist` | `new Map()` | 永久阻断：token → `{reason, timestamp}` |
| `_routerGateState` | `new Map()` | legacy preBuy router 门观察史 |
| `_lastSnapshotTs` | null | 组合快照虚拟时刻锚 |
| `_inflightEvals` | `new Set()` | fire-and-forget 评估 Promise（`_advanceDebouncer`/收尾 drain） |
| `_replayYield` | `createReplayYielder()` | 每 tick 让出器（sliceMs 默认 8，见 core spec §6） |
| `_finalStatusSet` | false | 终态已写（`stop()` 保护） |
| `_signalGateReal` | false | `backtest.signalGateReal===true` 才真调门链 |
| `_cheatCheckService` / `_buyPointCheckService` | null | signalGateReal 才构造 |
| `_cheatGateAwaitMs` / `_bpGateAwaitMs` | 15000 / 15000 | 两门竞速上限（回测实验 config 覆盖） |
| `_cheatBlockedTokens` / `_cheatProjectedTokens` / `_signalSourceTriggerCounts` / `_signalSourceLastTriggerAt` | 空 Set/Map | 与基类门链共用 |
| `_sgPerTickExcludedIds` | undefined | 基类 T132 缓存（回测未使用） |
| `_graduationEvents` | `[]` | `{token, tsMs, fundsBnb, quoteToken}` 按 tsMs 升序 |
| `_gradEvtIdx` | 0 | 消费指针（失败不推进） |
| `_graduationSoldTokens` | Set | 毕业卖成功幂等标记（后置到成功） |
| `_graduatedTokens` | Set | 毕业事件已消费集合（**消费点才填**，防前视） |
| `_tokenLocks` | Set | `lockTokenAfterSell` 成交后永久禁买 |
| `_cumLossTotals` | Map | token → 已平仓轮 profitPercent 累计（盈亏同记、按 sellPercentage 折算） |
| `_cumLossLockPct` | null | 卖腿 `cumulativeLossLockPct` 最大值（无=关） |
| `_maxSellDebounceMs` | 0 | 卖确认窗最大冻结时间（`maxSellDebounceMs(loadedLegs)`） |
| `_roundLedger` | Map | token → `{buyUsd, sellUsdGross, buyTime, legCount}` |
| `_tokenCards` / `_perCardBNB` / `_cardsEnabled` | Map / null / false | 卡牌机制 |
| `initialBalance` | 100 | 被 `backtest.initialBalance`（truthy）覆盖 |
| `_tradeAmount` | 0.1 | 被 `experiment.config.tradeAmount || 0.1` 覆盖 |
| `_permanentBlockCondition` | null | `experiment.config.strategiesConfig.permanentBlockCondition || null` |
| `metrics` | `{totalTrades:0, successfulTrades:0, failedTrades:0, totalSignals:0, executedSignals:0, processedDataPoints:0, debounceFired:0, debounceSuppressed:0}` | 计数口径见 §4/§5 |
| `dataService` | `new ExperimentDataService()` | buffer 关闭时直写兜底 |
| `logger` | `new Logger({ dir:'./logs', experimentId:null })` | `_updateComponentLoggers` 置 experimentId |

### 2.2 初始化三阶段精确顺序

1. **`_resolveStrategyPack`（基类，M5）**：
   - 先解析 `config.sellPointTypes`（`resolveSellPointTypeOverride` / `resolveSellPointTypePolicyOverride`）→ `_sellPointTypeActiveById/_sellPointTypePolicyById`（脏覆盖 throw）。
   - 无 `config.strategyId`：若 `config.strategiesConfig.buyStrategies|sellStrategies` 是数组 → throw `[T202] …已不前向兼容`；否则 return（稍后 `_buildStrategyConfig` throw「没有配置交易策略」）。
   - 读 `strategy_library`（id,name,version,definition）→ 校验 `buyLegs/sellLegs` 非空数组 → `resolveModules(def.modules)`（未知模块/版本 throw）→ 若 `modules.pointType` 则 `assertPointTypesValid(new FA({}).getFactorKeys())`。
   - 解析 `config.pointTypes` 覆盖（包未启用模块却在场 → throw；`assertLegPointTypeBindings`；`resolvePointTypeOverride` / `resolvePointTypeCardQuota` / `effectivePointTypeActive`；若所有带 pointType 的买腿被停用 → throw）。
   - 校验 `sellLegs` 每条 sellDebounce 二选一（T263）与 sellKind/passGate（T29X），整包点名 throw。
   - `def.stallClose` 在场 → throw `[T233] …已退役段 stallClose`。
   - `_premiseFailExitActive = sellLegs.some(EP.isPremiseFailLeg)`；`pointTypeModuleOn` 时 `resolveEnginePremise` + `resolvePremiseLegIds` 得 `_premiseEnabled/_premiseByType/_premiseEval/_premiseLegIds/_premiseLegTypeByLegId/_premiseConfirmLegIds`。
   - 写 `_strategyDefinition=def`、`_strategyResolved={id,name,version,resolvedAt,modules,legs:{buyLegs,sellLegs},pointTypes?,sellPointTypes}`；审计写回 `config.strategyResolved`（失败只 warn 不阻断）。
2. **`_initializeComponents`**：`btConfig.initialBalance` 若 truthy → `this.initialBalance = btConfig.initialBalance`；然后 `super._initializeComponents()`：创建 `TokenPool({blockchain})`+initialize、`PortfolioManager`+initialize、Telegram（仅 live）、`_initializeStatsConfig()`、`createPortfolio(initialBalance || experiment.initial_capital || 10, {id:'portfolio_<expId>',blockchain,initialCapital})`（PM 实际生成 `portfolio_<n>_<Date.now()>` 覆盖 `_portfolioId`）、`RoundSummary`。
3. **`_initializeDataSources`**：顺序敏感（每步依赖前步）：
   1. 读 `backtestConfig = experiment.config.backtest || {}`；source/case 互斥校验；窗口通道 `startTime/endTime` 解析与校验；`_startTimeFilter/_endTimeFilter`（任何通道都解析，非法 ISO→NaN→仅窗口通道检查 Number.isFinite；源/Case 通道过滤时 NaN 为 falsy 行为需 §12 确认）；`_ignoreLaunchPriceBnb`；`_caseCollectionId/_casePlatforms/_caseCollectionName/_tickCacheScopeKey`；`_signalGateReal`；`_writeNormalSignals`；`_tokenAddressFilter`；源实验存在性加载（`ExperimentFactory.load`，不存在 throw）。
   2. `_tokenPool = new TokenPool(this.logger)`（**覆盖基类已初始化的实例**；注意此处第一参是 logger 而基类传的是 `{blockchain}`，属历史遗留双构造）。
   3. FA 构造前先创建 `_tickCache`（若 `cacheEnabled !== false`），并校验 frozen 互斥；然后 `platform/wsSection/wsConfig` 合并与 `wsConfig.maxTrackedTokens = btPrune.maxTrackedTokens ?? 100000`；`_sellHardExitsEnabled = wsConfig.sellHardExitsEnabled !== false`；prune 参数；`new FourMemeFactorAggregator({ fourmemeWs: wsConfig, maintainClassifierTracks:false, ignoreLaunchPriceBnb, flapP0CachePath: cwd/data/tick-cache/flap-p0-fit-cache-v1.jsonl }, logger)`。
   4. `loadFreshWalletWinrates(dbManager.getClient())` → `setFreshWalletProfiles`（**失败 throw 拒启**）；`_initFactorSellFilter(wsConfig.factorSellFilter)`（配置非法/SPT 判据非法 throw）；`FA.setMarketFeedEnabled(true)`；11 个名单 loader（smartBot/sniper 查 DB，其余文件；全部 try/catch warn fail-open）。
   5. 策略组装（§2.3 白名单）→ `new StrategyEngine({strategies: strategiesConfig})` → `getAvailableFactorIds()` → `loadStrategies(strategyArray, availableFactorIds, PreBuyCheckService.getConditionFactorKeys(), GmgnRiskCheckService.getConditionFactorKeys())`（未知因子 fail-fast throw）。
   6. 计算 `_buyTriggerKeys`（全部已装载 buy 腿 condition 的 `collectFactorKeys` 并集，空→null）、`_triggerCheapKeys`（交集 `FA.TRIGGER_CHEAP_KEYS`，空→null）、`_sgExcludedIds`（`_signalGateReal=false` 时 `getAllStrategies().filter(s=>s.signalGate).map(s=>s.id)`，空→null；`_signalGateReal=true` 时 null）、`signalGateReal` 门链服务（§2.4）、`_cumLossLockPct`。
   7. `faPreFilter` 注入（`backtestConfig.faPreFilter !== false` 时从每个 buy 腿 `extractBuyRangeFromCondition` 收集 ranges → `setPreFilter(ranges or null)`；日志「FA preFilter 已启用/开启但无可提取」）。
   8. 构造 `PreBuyCheckService(supabase, preBuyLogger, preBuyCheckConfig)`；仅 `_usesLegacyPreBuy()` 时 `await initialize('bsc')`；否则跳过并打日志。`NarrativeDirectCaller({memoryCacheResults:true})`；`FA.setNarrativeFactorConfig({intervalMs:Infinity,maxAnalyses:0,noCorpusIntervalMs:Infinity,noCorpusMaxAnalyses:0})`（回测锁死重试）；`_narrativeBlockedTokens=new Set()`；`SameNarrativeLeaderService(supabase)` + `enableReplayRowSource({endTimeIso: endTime?ISO:null})`。
   9. `tradeAmount/permanentBlock`；`positionManagement.perCardBNB`（`Number(...)` finite >0 才启用）；`tickBuildSkip`；dustTickGate 与 `_minTickBnb`；blockClock 配置；stopLoss 解析；stall 腿检测 > 0；burstCooldown 配置（`_strategyDefinition.burstCooldown` 真值→归一化六键并 `FA.setBurstCrewRingEnabled(true)`）；`BacktestWriteBuffer` + `_writeBufferEnabled`；`TpaGateService(config.tpaGate||{}, {logger, alignClassifiedAsOf:true})`；`TickDebouncer`；`BuySignalThrottle`；`SellConfirmDebouncer` + 退役键 warn + `_maxSellDebounceMs`。
   10. `await _loadTokenMetadata()` → `await _runLoadPipeline()`。

### 2.3 `backtest.*` 配置总表（逐键：默认/真值判定/边界/失败方向）

| 键（路径） | 缺省 | 精确判定与语义 |
|---|---|---|
| `backtest.initialBalance` | 100 | `if (btConfig.initialBalance)` truthy 覆盖 `initialBalance`；`0`/`""`/`null` 保持 100；字符串 truthy 原样传入（Decimal 构造可失败 → 抛） |
| `backtest.sourceExperimentId` | undefined | 源实验通道；存在→`_loadTokenMetadataFromSourceExperiment` + 缓存 scope=`sourceExperimentId`；与 `caseCollectionId` 同时在场 → throw |
| `backtest.startTime` / `endTime` | null | `new Date(v).getTime()`；通道过滤（闭区间 `ts < start` 跳过、`ts > end` 跳过；`0`/null 不滤）。窗口通道二者必填且 `startMs < endMs`，否则 throw；`start>=end` throw |
| `backtest.caseCollectionId` | null | Case 集合通道；与 source 互斥 throw；集合不存在/为空/未 synced（`allowPartialCaseSync !== true`）throw |
| `backtest.allowPartialCaseSync` | false | 仅 `=== true` 豁免未同步成员；日志标注「allowPartialCaseSync 豁免」 |
| `backtest.tokenAddresses` | 非数组=null | `Array.isArray` 时 `.map(String).toLowerCase().filter(Boolean)`；**空数组 throw**（防全量误跑）；非空→`_tokenAddressFilter`（元数据 Map 裁剪 + tick 行级过滤双保险） |
| `backtest.ignoreLaunchPriceBnb` | false | `=== true`；source 通道 `launchPriceBnb=null`；Case 通道 payload 浅拷贝 `launchPriceBnb:null`；透传 FA `ignoreLaunchPriceBnb:true`（关 flap P0 拟合） |
| `backtest.signalGateReal` | false | `=== true`；缺省 false → `_sgExcludedIds` 全排除 signalGate 腿（回测零门信号）；true → 构造门链服务并走真实门链（§2.4） |
| `backtest.writeNormalSignals` | false | `=== true`；false 时点位类型 `type==='normal'` 的信号不 INSERT/UPDATE（`signalId=null`），仅 `metrics.totalSignals++`/触发记账/日志；true 时恢复插入后置 blocked |
| `backtest.cacheEnabled` | true | 仅 `=== false` 关缓存走直拉（`_loadRawTickRows` 分支）；设 false 后 `frozenTickCache` 在场 → throw |
| `backtest.forceRefreshCache` | false | `=== true` 跳过缓存读、drop 重建；与 frozen 互斥 throw |
| `backtest.frozenTickCache` | false | `=== true` 或环境变量 `BACKTEST_TICK_CACHE_FROZEN === '1'`；只读 tick 缓存 + token-meta/graduation sidecar，零 probe/fetch/anchor/sidecar 写；缺失/损坏/形状不符 throw；与 `cacheEnabled:false`/`forceRefreshCache:true` 互斥 throw |
| `backtest.maxTickRows` | 1,000,000 | `maxTickRows = backtest.maxTickRows || MAX_TICK_PAGES * TICK_PAGE_SIZE`（0/负/falsy 回落默认；负数也 truthy 会立即触发 guard throw）；并行双平台各平台独立起算（priorRowCount=0），实际总上限放宽 ×平台数 |
| `backtest.maxTrackedTokens` | 100000 | 写入 wsConfig 再构造 FA（FA ctor 即刻读取；live 默认 300 不适用于回测） |
| `backtest.faPruneMaxAgeSec` | 1800（30min） | `!= null ? v*1000 : 30*60*1000`；`>0` 才启用 prune（0/负/NaN 关） |
| `backtest.faPruneIntervalSec` | 300（5min） | `!= null ? v*1000 : 5*60*1000`；挂在 30s 快照桶内，判定 `_lastFaPruneTs===null || tickTs - _lastFaPruneTs >= 间隔`（`>=`） |
| `backtest.faPreFilter` | true（开启） | `!== false`；从 buy 腿 AST `extractBuyRangeFromCondition` 并集 → FA `setPreFilter`；无区间→null（不过滤）；显式 false 不注入 |
| `backtest.tickBuildSkip` | true | `!== false`；未持仓票先 `shouldSkipTickBuild(addr, tick.timestamp)`，true→continue（跳过 build/卖/touch/止损扫描/毕业消费）；持仓票恒全量 build |
| `backtest.dustTickGate` | true | `!== false`；喂 FA 前判断 `Number(tick.bnb_amount) < _minTickBnb` → 只跳过 `processTick`（+`_dustTicksSkipped++`），注册/入池/落库/卖腿/止损/门层取数/毕业消费照常。`_minTickBnb` 取 wsConfig.minTickBnb（`Number.isFinite(Number(v)) && Number(v)>=0 ? Number(v) : 0.001`） |
| `backtest.blockClock` | true | `!== false`；开启→`_runLoadPipeline` 末尾索引前 `BlockClock({blockIntervalMs}).annotate(_ticks)` + `checkCadence`（回钳比 >1% 打 ERROR 但不中断）；`tickNow = tick.vt ?? tickTs` |
| `backtest.blockIntervalMs` | undefined（450） | 原样传 `new BlockClock({blockIntervalMs})`；非法值（≤0/≥1000/非数）构造 throw（见 core spec §4.2） |
| `backtest.stripSenderAddress` | false | `=== true`；`_loadWssTicks` 组装内存 tick 时 `sender_address=null`（缓存 raw 行不动；H0/H1 臂共用缓存） |
| `backtest.writeBufferEnabled` | true | `experimentConfig.backtest?.writeBufferEnabled !== false`；false 时直写（但见 §5.3 `_bufferSignalUpdate` 空操作 quirk） |
| `backtest.knownFactorShortCircuit` | 见右 | `backtest.knownFactorShortCircuit ?? experiment.config.preBuyCheck?.knownFactorShortCircuit ?? true`（传给 PreBuyCheckService，legacy 路径用） |
| `backtest.logMinLevel` | null | 非空字符串时给 PreBuyCheckService 链建独立 `Logger({dir:'./logs', experimentId, minLevel})`；引擎主日志不动 |
| `experiment.config.platform` | 'fourmeme' | `_platform`；`_platforms` 见 §2.4 |
| `experiment.config.tradeAmount` | 0.1 | `|| 0.1`（0 → 0.1） |
| `experiment.config.positionManagement.perCardBNB` | 无 | `Number(...)` finite >0 启用卡牌；否则 `_perCardBNB=null` |
| `experiment.config.stopLoss` | `{}` | `timeStopMinutes` finite >0 → 秒；`priceStopPercent` finite <0；`scanIntervalSec` finite >0 → ms；启用=任一时间/价格腿存在 |
| `experiment.config.strategiesConfig.permanentBlockCondition` | null | legacy 永久阻断表达式（§4.2） |
| `experiment.config.tpaGate` | `{}` | 传 TpaGateService（`alignClassifiedAsOf:true`） |
| `experiment.config.pointTypes` / `sellPointTypes` | 无 | 由基类 `_resolveStrategyPack` 解析（§2.2） |
| `wsSection.signalDebounceMs` / `signalDebounceMaxWaitMs` | 200 / 1000（default.json）/ 引擎兜底 1500 / 5000 | 买去抖：`wsConfig.signalDebounceMs ?? 1500`、`signalDebounceMaxWaitMs ?? 5000`；三 ws 段 default.json 均 200/1000（`_test_backtest_block_clock` C11） |
| `wsSection.buySignalCooldownMs` / `buySignalMaxPerToken` / `buySignalCooldownTicks` | 3000 / 5 / 0（default.json） | 传 `BuySignalThrottle`（T110；语义见 core spec §9） |
| `wsSection.sellHardExitsEnabled` | true | `!== false`；false 停 firstBlockExit/noBuyExit/slamNoCoverExit + postFillWash/RtWave（基类统一守卫 `this._sellHardExitsEnabled === false`）；启动打停用横幅 |
| `wsSection.minTickBnb` | 0.001 | 尘门阈值 |
| `wsSection.factorSellFilter` | 无（关） | `_initFactorSellFilter`：非法 throw；缺段=关。⚠ `_factorSellFilterEvaluate` 对检测腿（sellKind==='detection'）即便无配置也进 `judgeSellGateLayer` 通过门 |
| `wsSection.factorParams` | `{}` | 传 FA；`smartBotCategory` 传给 `loadSmartBotWallets` |
| `wsSection.sellDebounceMs/MinTicks/MaxWaitMs` | — | **已退役**：仅 warn（`retiredSellDebounceKeys`，只看实验 config 自身 ws 段键在场），不生效 |
| `strategyDefinition.burstCooldown` | undefined | `undefined/null` → 关；否则（含 `{}`）归一六键（每键 `Number.isFinite(Number(v)) ? Number(v) : BURST_COOLDOWN_DEFAULTS[k]`）并开 FA burst ring |
| `strategyDefinition` modules | — | `signalGateReal` 下：`enabled` 看模块键在场；`factorMode` 看 `=== FACTOR_GENERATION_KEY`；三模块皆因子代 ∧ 两服务 factorMode+enabled ∧ BP factorEnabled → `_gateLayerUnified=true`（否则旧四挂点） |

### 2.4 平台解析、wsConfig 合并、策略数组与门链服务构造

**平台口径**：
- `this._platform = this._experiment?.config?.platform || 'fourmeme'`（标量，仅用于选 wsSection 与缺省平台）。
- `wsSection = _platform==='flap' ? 'flapWs' : _platform==='gang' ? 'gangWs' : 'fourmemeWs'`（**`'both'` → `fourmemeWs`**）。
- `wsConfig = { ...(baseConfig[wsSection]||{}), ...(experiment.config[wsSection]||{}) }`（浅合并；实验覆盖优先）；随后 `wsConfig.maxTrackedTokens = backtest.maxTrackedTokens ?? 100000`。
- `this._platforms = this._casePlatforms || resolvePlatforms(this._platform)`：Case 通道 = 成员行 `platform` 去重并集（含 null/undefined 若成员缺平台；顺序=首见；见 §3.1.c 前 1000 成员 quirk）；其余通道：'both'→`['fourmeme','flap']`、'flap'→`['flap']`、'gang'→`['gang']`、其它→`['fourmeme']`（core spec §11）。
- `this._casePlatforms` 在 Case 前置校验时算：`[...new Set(members.map(m => m.platform))]`。

**策略数组组装白名单**（L658-729；与 live 差异见 T2 spec §4.4.6）：
- 对 `[['buy', buyStrategies], ['sell', sellStrategies]]` 逐腿（`s`）映射**同一对象字面量**：
  `id: `${kind}_${idx}_${s.priority || 0}``（位置 id；覆盖包 `s.id`）、
  `name: s.name || `${kind==='buy'?'买入':'卖出'}策略 P${s.priority||0}` + (buy 且 buyPhase==='first'?'·首买':buy 且 buyPhase==='repeat'?'·再买':'')`、
  `description: s.description || ''`、`action: kind`、`condition: s.condition`、`priority: s.priority || 0`、`maxExecutions: s.maxExecutions || null`、
  `buyPhase: s.buyPhase || null`、`preBuyCheckCondition: s.preBuyCheckCondition || null`、`repeatBuyCheckCondition: s.repeatBuyCheckCondition || null`、`gmgnCheckCondition: s.gmgnCheckCondition || null`、`cheatCheckCondition: s.cheatCheckCondition || null`、`signalGate: s.signalGate || null`、`narrativeCallCondition: s.narrativeCallCondition || null`、`narrativeTriggerCondition: s.narrativeTriggerCondition || null`、
  `bypassDebounce: !!s.bypassDebounce`、`lockTokenAfterSell: !!s.lockTokenAfterSell`、`cumulativeLossLockPct: typeof s.cumulativeLossLockPct==='number' ? v : null`、`sellDebounce: s.sellDebounce`、`sellPercentage: s.sellPercentage`（原样透传供 fail-fast）、`cards: s.cards`、`cooldownSec: s.cooldownSec`、`sellKind: s.sellKind || null`、`passGate: s.passGate || null`、`groups: s.groups`、`cycle: s.cycle`、`enabled: true`。
- **未透传**：`pointType`、`stalledScanAfterSec`、`factorSellFilter`、`narrativePrefetchCondition`（所以回测 `_stalledScanAfterSec` 实际恒取 DEFAULT 45，见 §2.6；T2 spec B-T2-4 已锁）。
- `loadStrategies(strategyArray, availableFactorIds, preBuyKeySet, gmgnKeySet)`：`availableFactorIds = FactorBuilder.getAvailableFactorIds()`（490）；preBuy key set 由 `PreBuyCheckService.getConditionFactorKeys()` 产（legacy 服务只为键集）；gmgn 由 `GmgnRiskCheckService.getConditionFactorKeys()`。
- `_buyTriggerKeys`：所有已装载 strategy `action==='buy' && condition` 的 `ConditionEvaluator.collectFactorKeys(s.condition)` 并集；`try/catch` 吞非法（已由 loadStrategies 拒启）；size=0→null。
- `_triggerCheapKeys`：`FA.TRIGGER_CHEAP_KEYS` 与 `_buyTriggerKeys` 交集；空→null。
- `_sgExcludedIds`：`_signalGateReal ? []`（实际 null）: `getAllStrategies().filter(s=>s.signalGate).map(s=>s.id)`（无 action 过滤，见 §12）；空→null。
- `_cumLossLockPct`：卖腿 `cumulativeLossLockPct != null` 的数值数组非空取 `Math.max(...)`（空→null；含 NaN → NaN）。
- `_premiseEnabled` 等由 `_resolveStrategyPack` 设置；回测 `_premiseGateAnchorMs(nowMs)={return nowMs}`（虚拟时刻）。

**`signalGateReal` 门链服务（L783-836）**：
- `_wsCfg = this._experiment.config?.fourmemeWs || {}`（⚠ **只读实验 config 的 fourmemeWs**，不合并 baseConfig，也不随 wsSection 选 flapWs/gangWs——与 wsConfig 不同源，§12）。
- `CheatCheckService({..._wsCfg.cheatCheck, persist:false, settleDelayMs:0, enabled: byPeckMod('cheatCheck')}, logger, {...memDeps, factorMode: packFactor('cheatCheck')})`；`BuyPointCheckService({..._wsCfg.buyPointCheck, persist:false, settleDelayMs:0, enabled: packMod('buyPointCheck'), factorCheck:{..._wsCfg.buyPointCheck?.factorCheck, enabled: packMod('factorCheck')}}, logger, {...memDeps, factorMode: packFactor('buyPointCheck')})`。
  - `packMod(m) = this._strategyDefinition?.modules?.[m] != null`（键在场=启用）；`packFactor(m) = modules[m] === FACTOR_GENERATION_KEY`（`module-registry` 导出）。
  - `memDeps.pullTicks = (token, anchorMs) => memPullTicksFromIndex(this._tokenTickIndex, token, anchorMs)`（并在外层包了一层调试 wrapper：空结果时 `console.error('[MEM-MISS-DEBUG] …')`；非业务日志）。
- `_cheatGateAwaitMs = finite>0(_wsCfg.cheatCheck?.gate?.awaitMs) ? v : 15000`；`_bpGateAwaitMs` 同构。
- `_actFrontGateEnabled = packMod('actFrontGate')`；`_gateLayerUnified = packFactor('cheatCheck') && packFactor('actFrontGate') && packFactor('buyPointCheck') && _cheatCheckService.factorMode===true && _cheatCheckService.enabled && _buyPointCheckService.factorMode===true && _buyPointCheckService.enabled && _buyPointCheckService.factorEnabled`（全因子代包；为 true 时 `_evaluateBuyPath` 走 `_gateLayerEvaluate` 一次取数统一门层；否则走 Jev/混代旧四挂点）。
- 启动日志「🚪 signalGateReal 门链真调已启用… | ⚡因子代（零 Jev）：…」。

### 2.5 装载前置 fail-fast 汇总（精确条件/错误文案要点）

| 条件 | 文案（逐字或主键） |
|---|---|
| `caseCollectionId && sourceExperimentId` | `backtest.caseCollectionId 与 sourceExperimentId 互斥（Case 集合通道 vs 源实验通道，同时配置=口径歧义）` |
| Case 集合读取失败/不存在 | `读取 Case 集合失败: …` / `Case 集合不存在: <id>` |
| Case 成员读取失败 | `读取 Case 集合成员失败: …` |
| Case 集合为空 | `Case 集合为空（集合是显式资产，空集=配置错误，区别于窗口通道空集合法形状）: <name>` |
| Case 含未同步成员且非豁免 | `Case 集合含 N 个未同步成员（…）——回测将缺该部分数据；确认接受请显式配 backtest.allowPartialCaseSync=true` |
| 三通道皆缺 | `回测实验缺少 token 集口径：需 sourceExperimentId（旧通道）或 startTime+endTime（新通道，二者必填）` |
| 窗口 `start>=end` | `backtest.startTime 必须早于 endTime: … >= …` |
| 源实验不存在 | `源实验不存在: <id>` |
| `tokenAddresses` 显式空数组 | `backtest.tokenAddresses 显式配置但为空——单票限定地址缺失，拒绝启动（防全量误跑）` |
| frozen + cacheEnabled=false | `backtest.frozenTickCache 与 backtest.cacheEnabled=false 互斥（冻结只读模式需要 tick 缓存）` |
| frozen + forceRefreshCache=true | `backtest.frozenTickCache 与 backtest.forceRefreshCache 互斥（冻结只读模式不能重建缓存）` |
| fresh 钱包画像加载失败 | `新钱包画像集注入失败（freshWalletHoldPct 依赖）: …`（throw） |
| `factorSellFilter` 配置非法 | `factorSellFilter 配置非法：<err>，拒绝启动` |
| 策略腿/包校验 | 见 T2 spec §2（loadStrategies / _resolveStrategyPack 全部 throw） |
| 源实验元数据分页超限 | `源实验代币数超出分页保护上限` |
| 窗口 token_create count null | `wss_events token_create count 形状异常（null）: platform=<p>` |
| 窗口分页对账失配 | `窗口 token_create 对账失配（无序页 <len> ≠ count <n>）: platform=<p> <start>~<end>` |
| 窗口二分到 ≤1s 仍超页 | `窗口二分到 ≤1s 仍 <count> 行 > 页上限（数据形状异常，宁拒不漏）: …` |
| Case 成员数 >5000 | `Case 集合成员 <n> 超总上限 5000（数据形状异常，宁拒不漏）` |
| Case 分页对账失配 | `Case 集合成员对账失配（分页累计 <n> ≠ count <m>）` |
| Case token_meta 旧形状 | `Case 集合成员 token_meta 非正式快照形状（缺 payload/blockTimeIso 键）: <addr>——…先跑 scripts/migrate-jg6-token-meta.cjs --collection <uuid\|name> 迁移（宁拒不漏）` |
| 缓存 frozen 缺失/损坏/形状不符 | 见 §3.4 文案表 |
| `maxTickRows` 超限 | `回放 tick 总量超出分页保护上限（<max>）` |
| tick 拉取 3 次失败 / 单 token 对账失配 | `读取 wss_price_ticks 失败（连续 3 次）: …` / `wss_price_ticks 单 token 对账失配（keyset 拉到 <got> ≠ count <expected>）: <token>` |
| head 锚 3 次失败 / probe 3 次失败 / anchorExists 失败 | `wss_price_ticks 表头锚获取失败（连续 3 次）: …` / `wss_price_ticks 增量探针失败（连续 3 次）: …` / `wss_price_ticks 锚行核验失败: …` |
| 窗口 token_create 事件 3 次失败 | `读取窗口 token_create 事件失败（<p> <s>~<e>，连续 3 次）: …` |
| graduation 3 次失败 | `读取 wss_events graduation 失败（连续 3 次）: …` |
| frozen tick cache `getOrFetch` 校验 | 见 §3.4 |

装载组内 fail 语义：`Promise.all(groupA)` 任一 reject（ticks/叙事预载/graduation/TPA 分类预载）→ 整体 reject 阻断启动；`_preloadSniperFlagsSafe` 内部 catch warn fail-open；`_loadSameNameSnapshots` 内部 catch warn + set null；roster loaders catch warn；fresh wallet 直抛。

### 2.6 初始化期模块级/进程级副作用（对拍必须隔离/复位）

- `FA.setMarketFeedEnabled(true)`：模块级单例，`finally` 里 `setMarketFeedEnabled(false)`。
- `FA.setNarrativeFactorConfig({intervalMs:Infinity,maxAnalyses:0,noCorpusIntervalMs:Infinity,noCorpusMaxAnalyses:0})`：**进程级**锁死（防同进程先跑回测再跑 live 继承）；`stop()` 时对 `_tokenMeta.keys()` 逐 `clearNarrativeFactors`。
- `FA.setFreshWalletProfiles(map)` / 11 个静态 roster loader（进程级静态快照；测试 `set*ForTest` 可切；按 §12 需显式注入/复位）。
- `_strategyDefinition` 审计写回 `config.strategyResolved`（DB experiments.config 更新；失败 warn）。
- `_preBuyCheckService.initialize` 仅 legacy 买腿；否则不初始化（但对象仍构造）。
- `_narrativeCaller = new NarrativeDirectCaller({memoryCacheResults:true})`（进程内 cache）。
- `flapP0CachePath = path.join(process.cwd(),'data','tick-cache','flap-p0-fit-cache-v1.jsonl')`：FA fitFlapP0 缓存文件（影响性能/落盘，不改变输出——FA spec 声明）。
- `getAvailableFactorIds()` 每次实例化 `new FA({})` 拿键集（在 `assertPointTypesValid` 与 Backtest 策略装载各一次）→ 触发 FA 构造/默认参数加载（无 DB；名单静态 loader 若未加载则默认空/未加载态）。
- Engine stop 清理：`_buySignalThrottle.clear()`；FA 叙事常量清理；TPA `destroy()`；market feed 关闭。

---

## 3. 装载管线（`_loadTokenMetadata` + `_runLoadPipeline` + 缓存/数据源）

### 3.1 token 元数据三通道（`_loadTokenMetadata` L1385）

路由（严格按序）：`sourceExperimentId` → `_loadTokenMetadataFromSourceExperiment`；`else if _caseCollectionId` → `_loadTokenMetadataFromCaseSet`；否则 `_loadTokenMetadataFromEvents`（窗口通道；前置 `_initializeDataSources` 已校验 start/end）。三通道返回后统一执行 `_tokenAddressFilter` 裁剪（`filterTokenMetaByAddresses(this._tokenMeta, filter)` + warn，见 §3.1.e）。`_tokenMeta` 是 token 集合唯一真相源：ticks 装载（`[..._tokenMeta.keys()]`）、graduation 批、叙事预载、TPA 预载、Case 覆盖全部下游。

`_tokenMeta` 值九键（所有通道统一形状；T304 起八键、2026-12-07 起九键）：
`{ symbol:string, name:string, platform:string, createdAtSec:number|null, totalSupply:number, creator:string|null, graduationThresholdBnb:number|null, createTxHash:string|null, launchPriceBnb:number|null }`。

#### 3.1.a 源实验通道 `_loadTokenMetadataFromSourceExperiment`（L1407）

- 查询：`experiment_tokens`，`select('token_address, token_symbol, created_at, raw_api_data, creator_address, platform, launch_price_bnb')`，`.eq('experiment_id', sourceId).order('created_at',{ascending:true}).range(from, from+499)`；每页 `TICK_PAGE_SIZE=500`；循环至 `data.length < 500`；`from += 500` 后 `if (from > MAX_TICK_PAGES*TICK_PAGE_SIZE)`（`2000*500=1,000,000`）→ throw。**精确边界**：可读第 2001 页（offset 1,000,000）：该页空/短页（<500）即 break 接受（最多接受 1,000,499 行）；仅当该页仍满 500 行时 `from=1,000,500 > 1,000,000` → throw「源实验代币数超出分页保护上限」（边界见 §8.1）。
- 行→meta（无共享函数；Case/窗口走 `token-create-meta`）：
  - `symbol: row.token_symbol || ''`；`name: row.raw_api_data?.name || ''`；`platform: row.platform || 'fourmeme'`；
  - `createdAtSec: row.created_at ? new Date(row.created_at).getTime()/1000 : null`；`totalSupply: Number(row.raw_api_data?.totalSupply) || 0`；
  - `creator: row.creator_address || row.raw_api_data?.creator || null`；
  - `graduationThresholdBnb: Number(row.raw_api_data?.gradAmtBnb) > 0 ? Number(...) : null`；
  - `createTxHash: row.raw_api_data?.txHash || null`；
  - `launchPriceBnb: this._ignoreLaunchPriceBnb ? null : (Number(row.launch_price_bnb) > 0 ? Number(...) : null)`。
- 错误：`读取源实验代币元数据失败: <msg>` throw。顺序：`created_at asc` 无次级 tie-breaker（同 created_at 跨页可能不稳定，§7.2）。
- `_tokenMeta.set(row.token_address, …)` 保留原键形态（DB 通常小写；不主动小写）。

#### 3.1.b 窗口通道 `_loadTokenMetadataFromEvents`（L1461）

- sidecar 文件名（仅 `_canUseMetaSidecar = !!(_tickCache && _tickCacheScopeKey && !_sourceExperimentId && !_caseCollectionId)`）：
  - `_metaPlatformKey = this._platforms.slice().sort().join('+')`；
  - `_metaSidecarFile = token-meta-${sha1(`${scopeKey}|${_metaPlatformKey}`).slice(0,16)}.json`。
  - 探针实测（scope=`win-20261205t031914000z_20261207t000000000z`, platforms 排序 `flap+fourmeme`）→ `token-meta-40a92bee9873d54f.json`（本例 platformKey=`flap+fourmeme`）。
- **frozen 读**（`_frozenTickCache === true && _canUseMetaSidecar`）：`tickCache.readMetaJson(scopeKey, file)`；缺文件 throw `frozen 只读模式缺少窗口 token 元数据快照（<scope>/<file>）——请先用正常模式（不设 BACKTEST_TICK_CACHE_FROZEN）跑一次预热缓存`；JSON 损坏由 `readMetaJson` throw `装载元数据缓存损坏（<path>）: …`；形状校验：`version!==1 || scopeKey!==scope || platformKey!==_metaPlatformKey || startMs!==_startTimeFilter || endMs!==_endTimeFilter || !Array.isArray(entries) || !platformCounts || typeof platformCounts!=='object'` → throw `窗口 token 元数据快照形状不符（…）：清掉该 sidecar 后用正常模式重跑预热`；每个 `_platforms` 缺数值计数 → throw `窗口 token 元数据快照缺平台计数 <p>（…）`；entry 非 `[address, obj]` → throw `窗口 token 元数据快照条目形状不符（…）`。通过后按 `entries` 顺序 `this._tokenMeta.set(entry[0], entry[1])`（**保留写入序**）；逐平台打日志 `时间范围通道 token 集 (<p>): 窗口 token_create <n> 票`；日志 `🧊 token 元数据 frozen 快照命中: <n> 票（<file>，零 DB 查询；savedAt=<…>）`；若 `_tokenMeta.size===0` warn `窗口内无 token_create 事件（…）——空 token 集合法形状，回放将零信号`；return。
- **正常模式**：
  - 每平台 `loadPlatform(platform)`（平台级并行：`Promise.all(this._platforms.map(p => loadPlatform(p)))`；结果按 `_platforms` 原序归并）。
  - 查询：`wss_events`，`select('id, token_address, platform, payload, block_time', {count:'exact'})`，`.eq('kind','token_create').eq('platform',platform).gte('block_time', startMs ISO).lte('block_time', endMs ISO).limit(1000)`；`EVENT_PAGE_LIMIT=1000`；3 次尝试（失败 sleep 1000；第 3 次失败 throw，文案见 §2.5）。**禁止 ORDER BY**（红线 11）。
  - 平台内窗口递归 `loadWindow(startMs,endMs)` + 并发护栏 `WINDOW_FETCH_CONCURRENCY=2`（每平台最多 2 并发；两平台并行 → 最多 4 并发）：
    - `res.count == null` → throw count 形状异常；
    - `count===0` → return；
    - `count<=1000`：`data.length !== count` → throw 对账失配；否则 `absorb(data)`；
    - `count>1000`：`endMs - startMs < 1000`（严格 `<`）→ throw 叶子超页；否则 `mid = Math.floor((startMs+endMs)/2)`，`Promise.all([loadWindow(startMs, mid), loadWindow(mid+1, endMs)])`（左闭右分：`[s,mid]` lte / `[mid+1,e]` gte，ms 整数分割无重无漏）。
  - `absorb(rows)` 去重：`collected: Map<token_address, row>`；同地址仅在 `new Date(row.block_time).getTime() < new Date(prev.block_time).getTime()` 时替换（最早 `block_time` 保留，**相等保留先 absorb 的行**）。⚠ 两半并发分支谁先 absorb 取决于 DB 响应时序（§7.2 非确定性）。
  - 归并：每平台 `_platformCounts[platform] = collected.size`；按 `_platforms` 序把 `[address, meta]` push `_entries`（同地址跨平台可出现多条 entry；`_tokenMeta.set` 后平台覆盖前平台）；`meta = tokenMetaFromCreatePayload(row.platform, row.payload, row.block_time)`；日志 `时间范围通道 token 集 (<p>): 窗口 token_create <n> 票`。
  - sidecar 写（`_canUseMetaSidecar`）：`{version:1, scopeKey, platformKey, startMs, endMs, savedAt: new Date().toISOString(), platformCounts（每 _platforms 补齐数值 0）, entries}`；写失败只 warn `窗口 token 元数据 sidecar 写入失败（不影响本次装载；frozen 模式需预热成功）: …`。
  - 空窗口：`_tokenMeta.size===0` warn `窗口内无 token_create 事件（<start> ~ <end>）——空 token 集合法形状，回放将零信号`（合法，不 throw）。
  - 返回后由 `_loadTokenMetadata` 应用 `_tokenAddressFilter`（frozen 同样适用）。

#### 3.1.c Case 集合通道（两处查询！）

**(1) `_initializeDataSources` 前置校验（L365-396）**：
- `case_collections.select('id, name').eq('id', caseId).maybeSingle()`；错→throw `读取 Case 集合失败: …`；无行→throw `Case 集合不存在: <id>`。
- `case_collection_tokens.select('token_address, platform, sync_state').eq('collection_id', caseId).limit(1000)`（⚠ **无 order、无分页、硬上限 1000**）。
- `members` 空→throw；`notSynced = members.filter(m => m.sync_state !== 'synced')`；非空且 `allowPartialCaseSync !== true` → throw（样本取前 5 地址 + 省略号）。
- `_casePlatforms = [...new Set(members.map(m => m.platform))]`；`_caseCollectionName=col.name`；`_tickCacheScopeKey = buildCaseCacheScopeKey(caseId)`（`case-<uuid 小写>`）；日志（含未同步数/豁免）。
- ⚠ **已知 quirk（§12）**：集合成员 >1000 时，前置校验/未同步扫描/`_casePlatforms` 只覆盖前 1000 行（无 order 任意子集）→ 可能导致平台并集漏平台、未同步成员漏检；而 `_loadTokenMetadataFromCaseSet` 实际分页拉到 5000 票。M2 迁移不得默默改语义，需 Lead 裁定是否修复并登记 divergence。

**(2) `_loadTokenMetadataFromCaseSet`（L1637）**：
- `CASE_MEMBER_LIMIT=5000, PAGE=500`。
- `case_collection_tokens.select('id',{count:'exact',head:true}).eq('collection_id', caseId)`；错→throw；`count != null && count > 5000` → throw 超上限；**`count == null` 时 `for (let from=0; from<count; from+=500)` 不执行且对账 `list.length !== (count || 0)` 为 `0!==0` false → 静默空集（无 fail-loud，§12）**。
- 分页：`select('token_address, platform, token_meta').eq('collection_id', caseId).order('id',{ascending:true}).range(from, from+499)`；错误→throw；空页/短页 break；`list.length !== (count || 0)` → throw 对账失配。
- 行→meta：`meta = row.token_meta || {}`；**形状防线**：`!meta.payload || !('blockTimeIso' in meta)` → throw（旧扁平直铺形状，文案见 §2.5）；`casePayload = (_ignoreLaunchPriceBnb && meta.payload) ? {...meta.payload, launchPriceBnb:null} : (meta.payload || {})`；`tokenMetaFromCreatePayload(meta.platform || row.platform, casePayload, meta.blockTimeIso || null)` 写入 `_tokenMeta`（同地址后者覆盖）。
- 日志 `Case 集合通道 token 集: <n> 票（<name|id>）`。

#### 3.1.d `token-create-meta.js` 共享映射（L26-52）

`tokenMetaFromCreatePayload(platform, payload, blockTime)`：
- `plat = platform || 'fourmeme'`；`p = payload || {}`；`totalSupply = Number(p.totalSupply) || 0`；
  - `plat === 'flap'` → `FLAP_TOTAL_SUPPLY`（collector 常量 `1e9`；lazy require）；`plat === 'gang'` → `GANG_TOTAL_SUPPLY`（`1e9`）；其它平台用 `p.totalSupply`。
- 返回九键（键序固定）：
  `symbol: p.symbol || ''`, `name: p.name || ''`, `platform: plat`, `createdAtSec: blockTime ? new Date(blockTime).getTime()/1000 : null`, `totalSupply`, `creator: p.creator || null`, `graduationThresholdBnb: Number(p.gradAmtBnb) > 0 ? Number(p.gradAmtBnb) : null`, `createTxHash: p.txHash || null`, `launchPriceBnb: (typeof p.launchPriceBnb === 'number' && p.launchPriceBnb > 0) ? p.launchPriceBnb : null`。
- 探针实测（哨兵 stub `FLAP=1111111111`,`GANG=2222222222`）：`fourmeme {symbol:'A',name:'Aa',totalSupply:'500000',creator:'0xc',gradAmtBnb:'20',txHash:'0xtx',launchPriceBnb:1e-8}` + `blockTime '2026-11-14T00:00:00.000Z'` → `{symbol:'A',name:'Aa',platform:'fourmeme',createdAtSec:1794614400,totalSupply:500000,creator:'0xc',graduationThresholdBnb:20,createTxHash:'0xtx',launchPriceBnb:1e-8}`；`flap {symbol:'F'}` → totalSupply=1111111111；`gang {gradAmtBnb:15}` → 2222222222 + grad 15；`platform:null,payload:null` → `platform:'fourmeme'` 全空/0/null；**`launchPriceBnb:'1e-8'`（字符串）→ `null`**（仅 typeof number）；`unknown plat 'xxx' {totalSupply:5}` → `{platform:'xxx',totalSupply:5}`；`gradAmtBnb:0` → null。
- 单测锚：`_test_backtest_case_channel` F 段、`_test_backtest_window_token_universe` A~G。

#### 3.1.e `tokenAddresses` 单票限定（纯函数 probe + 双防线）

`filterTokenMetaByAddresses(metaMap, addresses)`：
- `want = Set(addresses 中 typeof string 且 truthy 的项 .toLowerCase())`；空项（`''`/null/undefined/非串）不进 want。
- 建 `keyHit: lowerKey → 原键`（防御混大写 meta 键）；`missing = want 中不在 keyHit 的（保留 want 的小写值）`；遍历 `keyHit` 删除 `!want.has(lowerKey)` 的原键并 `removed++`；**就地改 map**；返回 `{before, kept: metaMap.size, removed, missing: missing.sort()}`。
- 探针：`Map(['0xaaa','0xbbb','0xCCC','0xddd'])` + `['0xDDD','0xaaa','0xzzz','0xY']` → `{before:4,kept:2,removed:2,missing:['0xy','0xzzz']}`，剩余键 `['0xaaa','0xddd']`（数组序=原 map 序）。
- `filterTickRowsByTokenSet(rows, filter)`：`!Array.isArray(filter) || filter.length===0` → 返回**原数组引用**（零拷贝）；否则构造小写 `want`，遍历 `rows`（`for of rows || []`）保留 `want.has(String(r?.token_address || '').toLowerCase())` 进新数组；`rows=null` → `[]`。
- 接线两处：缓存路径 `const kept = filterTickRowsByTokenSet(rows, this._tokenAddressFilter)`（fresh/frozen 行数补计与日志使用 kept）；直拉路径出口 `return filterTickRowsByTokenSet(raw, this._tokenAddressFilter)`；`_loadWssTicks` 用裁剪后 `_tokenMeta.keys()` 作为 addresses。warn 文案：`token 集限定 (backtest.tokenAddresses): token 集 <before> 票 → <kept> 票` + missing 注 `；⚠️ N 个限定地址不在回测 token 集（将零 ticks 零信号）: …`。
- 单测锚：`_test_backtest_token_filter` A~F（D7/F8 导出 regex 陈旧红，行为断言通过）。

### 3.2 `_runLoadPipeline`（L1186）编排与并行语义

```text
usesLegacyPreBuy = _usesLegacyPreBuy()   // 任一 buy 腿 preBuyCheckCondition/repeatBuyCheckCondition String().trim() !== ''
tpaLoadActive    = !!(tpa && _isTpaGateActiveForLoad())
groupA = [ _loadWssTicks(), _preloadNarrativeRows(), _loadGraduationEvents() ]
if (usesLegacyPreBuy) groupA += [ _loadSameNameSnapshots(), _preloadSniperFlagsSafe() ]
else 日志「🧹 跳过 legacy preBuy 预载（无买腿携带 …）：AVE 同名快照 / sniper 画像 / EarlyParticipant 回放索引不加载」
if (tpaLoadActive) groupA += [ _preloadTpaTokenProfiles(tpa) ]
else if (tpa) 日志「🧹 跳过 TPA 门预载与钱包索引（无激活点位类型 tpaCheck=active）」
await Promise.all(groupA)
日志 `📊 回放数据就绪: <ticks.length> 笔 tick，<tokenMeta.size> 个代币元数据`
if (_blockClockOn) { BlockClock({blockIntervalMs:_blockIntervalMs}); annotate(_ticks); cadence 校验（!ok → logger.error；不中断） }
构建 _tokenTickIndex = Map<lower(token), tick[]>（跳过空 token_address；保持 _ticks 顺序）
if (usesLegacyPreBuy) await _buildEarlyReplayIndex()
if (tpaLoadActive) { const annotated = ensureTicksBlockTime(_ticks); const traders = tpa.setWalletTicksIndex(_ticks); 日志 `TPA 门钱包索引注入: …（补 block_time N 笔）` }
```

- 并行实证（`_test_backtest_preload_overlap`）：组 A 发起顺序断言 ticks/narrative/ave/sniper/graduation/tpa3 全在飞；组 B（earlyReplayIndex）与 TPA 注入在 ticks 完成后；日志「回放数据就绪」只在 groupA 全完后。失败语义：narrative reject / graduation reject / TPA 分类预载意外 reject → `_runLoadPipeline` 整体 reject（启动失败）；sniper 预载内部 catch warn 不阻断；AVE 同名内部 catch→null。
- `_usesLegacyPreBuy`：`strategies.some(s=>s.action==='buy' && ((s.preBuyCheckCondition && String(...).trim()!=='') || (s.repeatBuyCheckCondition && String(...).trim()!=='')))`。注意 AST 对象 `String()`=`[object Object]` 非空亦视为 legacy（与生产装载形状有关，§12）。
- `_isTpaGateActiveForLoad(pointTypes=null)`：若 `!this._strategyResolved?.modules?.pointType` → false；遍历 `POINT_TYPES`（可用参数注入单测）：`on = hasOwn(_pointTypeActiveById,t.id) ? _pointTypeById[t.id]===true : t.active !== false`；`on && t.policy?.tpaCheck==='active'` → true。即「无激活类型 tpaCheck=active」→ 跳过 TPA 预载 + 钱包索引（运行时 TPA evaluate 也不会有激活调用）。
- 失败语义与启动链：`_runLoadPipeline` 整链 await 位于 `_initializeDataSources` 末尾，所以任何装载失败 = `initialize` reject → main.js catch 写 experiments.status=failed（启动失败）；`_runLoadPipeline` 内不吞。
- `_test_backtest_tpa_tick_time` A1~C4：未补 `block_time` 时 TPA 钱包索引按 `t.block_time` 取时间得 NaN → 全部静默过滤（空画像签 0.25）；补写后真实画像；as-of 截窗严格 `since < t < asOf`（锚恰在某 tick 当刻不计该行）。

### 3.3 tick 装载

#### 3.3.a `_loadWssTicks`（L1700）组装契约

1. `addresses = [...this._tokenMeta.keys()]`；`stripSender = experiment.config.backtest.stripSenderAddress === true`。
2. `raw = await this._loadRawTickRows(supabase, addresses)`。
3. `raw.sort(compareByChainOrder)`：比较 `(a.block_number - b.block_number) || (a.log_index - b.log_index) || (a.id - b.id)`（JS 减号强转；`null-num` 负 / 字符串 `'100'` 参与数值转换；探针：`{block_number:null}` vs `{block_number:1}` → `-1`；`{block_number:'100',log_index:'2'}` vs `{block_number:100,log_index:10}` → `-8`）。**链上真序是回测有效性前提**（凑凑 0x8ea2…7777 案：id 分配序≠提交序；`_test_backtest_chain_order` 四段断言）。
4. 时间窗内存过滤（闭区间）：`ts = new Date(row.block_time).getTime()`；`if (_startTimeFilter && ts < _startTimeFilter) continue`；`if (_endTimeFilter && ts > _endTimeFilter) continue`（`startTimeFilter` 为 0/null 不滤；`ts=NaN` 两个比较皆 false → **row 被保留且 timestamp=NaN**，§12）。过滤在排序后，`prevTs` 只对入选行更新。
5. 组装 tick 对象（**恰好以下 15 键；不含 `id`、不含 `block_time`、不含 offers/funds_bnb**）：
   ```js
   {
     token_address: row.token_address,
     trade_type: row.trade_type,
     trader_address: row.trader_address,
     sender_address: stripSender ? null : (row.sender_address || null),
     price_bnb: Number(row.price_bnb),
     price_usd: row.price_usd === null ? null : Number(row.price_usd),
     bnb_amount: Number(row.bnb_amount || 0),
     token_amount: Number(row.token_amount || 0),
     block_number: row.block_number,
     timestamp: ts,
     tx_hash: row.tx_hash,
     log_index: row.log_index,
     price_outlier: row.price_outlier || false,
     platform: row.platform,
     quote_token: row.quote_token || null,
   }
   ```
   - 注意 `price_usd` 是 `null` 才 null；`undefined` → `Number(undefined)=NaN`；`price_bnb` 无 `|| 0`（`null`→0，`undefined`→NaN）。`price_outlier` 保留真值（探针：`'yes'` 原样保留、`null`→false）；`quote_token:''`→null、`'0xq'`保留、缺键→null。`sender_address`: strip→恒 null；否则 `|| null`。
   - 探针实测（4 行混排 + stripSender=true + 窗 `[1000,5000]`）：块 8(ts=500 滤掉)、块 9(ts=5000 保留)、块 10(ts=1000 保留)、块 11(ts=6000 滤掉)；结果 2 行按链序 [块9, 块10]；块 9 行 `sender_address:null`、`price_usd:null`、`bnb_amount:0`、`token_amount:0`、`price_outlier:"yes"`、`quote_token:"0xq"`；块 10 行 `price_usd:0.9`、`quote_token:null`、`price_outlier:false`。
6. `tsRegressions`：`if (prevTs !== null && ts < prevTs) tsRegressions++`；>0 打 warn `⚠️ 链上真序下 block_time 倒退 <n> 行（block_number/log_index 序与 block_time 不一致，需排查数据源）`（不中断；探针混排会触发 1 次）。
7. `tvl` 恒 0 的依据：表无 `offers/funds_bnb`，FA 仅 `tick.funds_bnb > 0` 更新 `lastFundsBnb` → 恒 0（回放口径）。

#### 3.3.b `_loadRawTickRows`（L1763）

- `btConfig = experiment.config.backtest || {}`；`frozen = _frozenTickCache===true || btConfig.frozenTickCache===true || env BACKTEST_TICK_CACHE_FROZEN==='1'`。
- **直拉分支**（`cacheEnabled === false`）：`frozen` → throw 互斥；`Promise.all(_platforms.map(p => _fetchPlatformTicksRows(supabase, addresses, p, 0, 0)))`；逐行 `push` 合并（**禁 spread** 防栈溢出）；`return filterTickRowsByTokenSet(raw, this._tokenAddressFilter)`。
- **缓存分支**（默认）：若 `!_tickCache` 懒构造 `new BacktestTickCache({logger, experimentId})`；`forceRefresh = backtest.forceRefreshCache === true`；`Promise.all(_platforms.map(async platform => ...))`（双平台并行）：
  - `tickCache.getOrFetch({ sourceExperimentId: _sourceExperimentId || _tickCacheScopeKey, platform, addresses, forceRefresh, frozen, columnsTag: TICK_SELECT_COLUMNS, fetchRows: afterId => _fetchPlatformTicksRows(supabase, addresses, platform, afterId, 0), probeMaxId: anchor => _probeIncrementalTickId(supabase, addresses, platform, anchor), anchorExists: id => _anchorRowExists(supabase, id) })`
  - `kept = filterTickRowsByTokenSet(rows, _tokenAddressFilter)`；
  - `if (source === 'fresh' || source === 'frozen') this.metrics.processedDataPoints += kept.length`（miss/stale/bypass 由 `fetchRows` 内部已逐行计数，防双计）；
  - 日志 `<platform>: raw ticks 装载 source=<source>, <kept.length> 行`（若过滤掉则附 `（token 集限定过滤 <orig> → <kept>）`）；返回 kept。
  - 合并（平台块序 = `_platforms` 序）→ 返回 raw（未排序，`_loadWssTicks` 全局排序）。
- `metrics.processedDataPoints` 精确计数口径：`_fetchPlatformTicksRows` 每 push 一行（count≤limit 整块 / keyset 每页）+1；`_loadRawTickRows` 仅 fresh/frozen 补 `kept.length`；直拉路径经 fetch 计数；缓存 miss/stale 经 fetch 计数。所以「一次 tick 抓取恰计一次」由 source 分流保证（`_test_backtest_platform_parallel` E1/E2、`_test_backtest_load_fast` D2/D5）。
- `_test_backtest_platform_parallel`：双平台 Promise.all（A1/B1 两平台同时发起）；直拉 afterId=0 且 priorRowCount=0（B2/B3）；单平台失败整体 reject（D1/D2）；F4 禁 spread 双 push 循环。

#### 3.3.c `_fetchPlatformTicksRows`（L1834）锚定无序拉取（核心装载契约）

- `maxTickRows = this._experiment.config?.backtest?.maxTickRows || MAX_TICK_PAGES * TICK_PAGE_SIZE`（缺省 1,000,000）；`rows=[]`；`headAnchor = await _fetchHeadTickId(supabase)`；日志 `<platform> ticks 装载锚定 headId=<h>（闭区间 (<afterId>, <h>]，<addresses.length> token）`。
- `guardMaxRows()`：`if (priorRowCount + rows.length > maxTickRows) throw 回放 tick 总量超出分页保护上限（<max>）`。并发下 rows 长度呈批跳变，可过冲至约 limit×1000。
- `countFetch(chunk)`（合一请求，**无 ORDER BY**）：`_tickScopeEq(_tickSourceQuery(supabase).select(TICK_SELECT_COLUMNS,{count:'exact'})).in('token_address', chunk).eq('platform', platform).gt('id', afterId).lte('id', headAnchor).limit(TICK_UNORDERED_LIMIT=1000)`；重试 `PAGE_ATTEMPTS=3`（失败 sleep 1000；第 3 次 throw `读取 wss_price_ticks 失败（连续 3 次）: <msg>`）。
- `keysetFetchToken(token, expectedCount)`（唯一允许 `.order('id',{ascending:true})` 的形状——单 token eq 选择性）：循环 `page=0..MAX_TICK_PAGES-1`（2000 页×500=100 万行上限）；每页同样 3 次重试（sleep 1000）；`select(TICK_SELECT_COLUMNS).eq('token_address',token).eq('platform',platform).gt('id',cursor).lte('id',headAnchor).order('id',{ascending:true}).limit(500)`；空页/短页 break；逐行 push + `processedDataPoints +=` + `guardMaxRows()`；`cursor = last.id`；结束对账 `got !== expectedCount` → throw 单 token 对账失配。
- `loadChunk(chunk)` 自适应：
  1. `res = await countFetch(chunk)`；`count==null` → throw count 形状异常；
  2. `count===0` → return；
  3. `count <= 1000 && data.length === count` → 全量 push（逐行）+ processedDataPoints + guardMaxRows → return；
  4. `chunk.length === 1` → `keysetFetchToken(chunk[0], count)`；
  5. 否则 `mid = chunk.length >> 1`（floor half），**顺序**递归 `await loadChunk(slice(0,mid)); await loadChunk(slice(mid))`。
- 外层：`chunks` 按 `TOKEN_CHUNK_SIZE=50` 切片（`addresses` 原序）；`_mapPool(chunks, LOAD_POOL_CONCURRENCY=5, async chunk => { await loadChunk(chunk); doneChunks++; if (doneChunks % 200 === 0) log ⏳ … })`；返回 `rows`（**顺序未定**，由调用方全局链序排序）。
- `_test_backtest_tick_cache` R 段：R1 count=0 跳过零 keyset；R2 ≤1000 合一；R3 >1000 拆半；R4 单 token >1000 keyset 500×2+200；R5 headAnchor 闭区间封死装载中途新写入；R6 count 虚增 → 拆半 → 单 token keyset 仍失配 throw；R7 `maxTickRows` 护栏（上限 10 实 40 → throw）。

#### 3.3.d 辅助查询

- `_fetchHeadTickId(supabase)`（L1955）：`_tickScopeEq(_tickSourceQuery(supabase).select('id')).order('id',{ascending:false}).limit(1)`；3 次重试（失败 sleep 1000）；第 3 次 throw `wss_price_ticks 表头锚获取失败（连续 3 次）: <msg>`；无行返回 `Number?` 0（`data[0] ? Number(data[0].id) : 0`）。Case 通道 `_tickScopeEq` 注入 `collection_id`（`_test_backtest_case_channel` D1）。
- `_probeIncrementalTickId(supabase, addresses, platform, afterId)`（L1990）：`anchored = Number.isFinite(afterId) && afterId > 0`；chunk(50) 池 5；每 chunk：`select('id').in('token_address',chunk).eq('platform',platform)` +（anchored 时 `.gt('id', afterId)`）+ `.limit(1)`；每次 3 次尝试（失败 sleep 1000；第 3 次 throw `wss_price_ticks 增量探针失败（连续 3 次）: …`）；返回 `data.length>0 ? Number(data[0].id) : null`；聚合取 max（null 跳过）。**无 ORDER BY**（死集/活集都走索引 probe，见头部注释）。
- `_anchorRowExists(supabase, id)`（L2029）：`_tickScopeEq(_tickSourceQuery(supabase).select('id')).eq('id', id).limit(1)`；error → throw `wss_price_ticks 锚行核验失败: <msg>`；返回 `!!(data && data.length>0)`；Case 必须带 `collection_id`（`_test_backtest_case_channel` D4）。
- `_tickSourceQuery(supabase)`（L2060）：`supabase.from(this._caseCollectionId ? 'case_ticks' : 'wss_price_ticks')`；`_tickScopeEq(builder)`：`this._caseCollectionId ? builder.eq('collection_id', this._caseCollectionId) : builder`。⚠ supabase-js 2.x：filter 只能在 `.select()` 返回的 builder 上——五处调用全部先 `.select()` 再 `_tickScopeEq`（`_test_backtest_case_channel` C0/E8/E9 锁）。
- `_mapPool(items, limit, fn)`（L2077）：结果数组按输入索引存（输出顺序与完成序无关）；`n = max(1, min(limit, items.length))` worker 并行；`next` 共享游标；`!firstErr` 才继续派发；首个错误记录后停止派发，等在飞 settle，然后 rethrow firstErr；`items=[]` 返回 `[]`（无 worker）。`_test_backtest_load_pool` 实测：并发峰 ≤limit 且 >1、错误快速停派、按输入序返回。

### 3.4 `BacktestTickCache`（`src/trading-engine/core/BacktestTickCache.js`）全契约

**构造**：`new BacktestTickCache({ logger, experimentId, cacheDir, deltaCompactionRows })`；缺省 `logger=console` 适配三参 `(experimentId,tag,msg)`；`cacheDir = cwd/data/tick-cache/backtest`；`deltaCompactionRows=300000`；`_pendingWrites: Map<`${sourceExperimentId}::${platform}`, Promise>`。

**路径**：`<cacheDir>/<sourceExperimentId>/<platform>.jsonl.gz`（base）、`platform.meta.json`、`platform.delta.jsonl`（明文 delta 侧车）。sourceExperimentId 实参 = 源实验 id / `win-<start>_<end>` / `case-<uuid>`（scopeKey 不透明目录名）。

**常量**：`CACHE_VERSION=1`、`DRAIN_THRESHOLD_BYTES=4MB (1<<22)`、`DELTA_COMPACTION_ROWS=300000`。

**`getOrFetch(d)` 入口校验**：
- `d` 非对象 → throw `BacktestTickCache.getOrFetch: 参数必传`；`!sourceExperimentId || !platform` → `…: sourceExperimentId/platform 必传`；`typeof fetchRows/probeMaxId/anchorExists !== 'function'` → `…: fetchRows/probeMaxId/anchorExists 必传`；`frozen===true && forceRefresh===true` → `…: frozen 与 forceRefresh 互斥（只读冻结模式不能重建缓存）`。
- 并发去重：同 key 已有 in-flight → 直接返回同一 promise（不重复拉取/写盘）；`.finally` 删除。

**`_readMeta(metaPath, columnsTag)`**：JSON 解析失败/缺失 → null；`version!==1` → null；`!Number.isFinite(maxId) || !Number.isFinite(rows)` → null；`columnsTag != null && m.columnsTag !== columnsTag` → null；delta 字段三键任一在场（`!= null`）时要求三者均有限且 ≥0 且 `baseRows + deltaRows === rows`，否则 null；v1 旧 meta 缺三键 → 补默认 `baseMaxId=maxId, baseRows=rows, deltaRows=0`。

**一致性校验（①）**：`dataExists = exists(dataPath)`；`sizeOk = dataExists && meta && meta.gzipBytes === statSync(dataPath).size`；`deltaOk = !(meta && meta.deltaRows > 0) || exists(deltaPath)`。
- 失配（`!dataExists || !meta || !sizeOk || !deltaOk`）：
  - `frozen` → throw `frozen tick cache 不可用（<platform>: data=<bool>, meta=<bool>, sizeOk=<bool>, deltaOk=<bool>）——只读冻结模式不重建缓存，请先用正常模式跑一次预热`（**不创建目录、不删文件**）。
  - 否则若 data/meta 任一存在：日志 `缓存失配（…）→ 删除全量重拉` + `_dropCache`（rm data/meta/delta）→ `_miss`；若都不存在直接 `_miss`。
- 否则 `forceRefresh` → drop → `_miss`。
- 否则 `frozen` → `_readBaseAndDelta(dataPath, deltaPath, meta.deltaRows)`（崩溃/损坏 catch → throw `frozen tick cache 读取失败（<platform>: <e.message>）——缓存文件损坏；清掉该目录后用正常模式重拉`）；校验 `base.length === meta.baseRows` 否则 throw `frozen tick cache base 行数不符（<platform>: 实际 <a> ≠ meta.baseRows <b>）`；合并 `rows = base` + 逐个 push delta；校验 `rows.length === meta.rows` 否则 throw `frozen tick cache 总行数不符（<platform>: 实际 <a> ≠ meta.rows <b>）`；日志 `frozen → <n> 行 / maxId=<…> / <sec>s（只读快照，零探针/零拉取[，含 delta <m> 行]）`；返回 `{rows, source:'frozen'}`。**不调用 probe/fetch/anchor、不写/删任何文件**（`_test_backtest_load_fast` A1~A15、D1~D6）。

**正常模式状态机**：
- **投机读**：一致性通过、探针发出前即启动 `baseRead = _readBaseAndDelta(...)` 并附 `.catch(()=>{})`（防未 await 分支 unhandled rejection；S16/S17）。
- **探针**：`probeMax = await probeMaxId(meta.maxId)`；抛错 → warn `锚定探针失败(<msg>) → 绕过缓存直拉（缓存原状）`，`fetchRows(0)` → `{rows, source:'bypass'}`（**完全不读写缓存**）。
- **probeMax == null**：
  - `meta.maxId===0 && meta.rows===0` → `{rows:[], source:'fresh'}`（空集形态零拉取）；
  - 否则 `alive = await anchorExists(meta.maxId)`；抛错 → warn → `fetchRows(0)` → bypass；`!alive` → 日志「锚行 id=… 不存在（表空/回缩/删行）→ 删除缓存全量重拉」→ drop → `_miss`；
  - `alive` → 取 `baseRead`：成功 → 合并 base+delta → 日志 `fresh → <n> 行 / maxId=… / …s（零 DB 拉取…）` → `{rows, source:'fresh'}`；读失败 → 日志「缓存读损坏(… ) → 删除缓存，本次全量重拉」→ drop → `_miss`。
- **probeMax != null → `_stale`**：
  - 取 `baseRead`；失败 → drop → `_miss`（日志 STALE 旧缓存读损坏）。
  - `incRows = await fetchRows(meta.maxId)`；`deltaBatch = delta; for r of incRows push`；`deltaBatch.sort((a,b)=>a.id-b.id)`（不变量：全部 id > baseMaxId，base 升序 ++ delta 升序 = 全局 id 升序）。
  - 若 `deltaBatch.length >= deltaCompactionRows`：合并 `base+deltaBatch` → `_writeSorted`（重压缩 base + 清 delta + meta delta 字段归零）→ 日志 `stale→compact（…）` → `{rows, source:'stale'}`。
  - 否则 delta 侧车追加：从 `meta.maxId` 起逐行 `_validateRowId` 求新 `maxId`；`parts[i]=JSON.stringify(row)`；`deltaBytes = _writeDeltaAtomic(deltaPath, parts)`（tmp 带 pid，写 `parts.join('\n')+'\n'`（空 parts 写空串），rename 原子，失败清 tmp + rethrow）；`_writeMetaAtomic` 写 `{version:1, maxId, rows: base.length+deltaBatch.length, gzipBytes: meta.gzipBytes（base 未动）, savedAt: new Date().toISOString(), tokenCount: addresses?.length ?? null, columnsTag: columnsTag||null, baseMaxId: meta.baseMaxId, baseRows: meta.baseRows, deltaRows: deltaBatch.length, deltaBytes}`；合并 rows 返回 `source:'stale'`。
  - 撕裂/截短规则：`_readBaseAndDelta` 只读 delta 前 `meta.deltaRows` 行（读满即停，`_streamRead` 截尾不解析）；实际行数 `< meta.deltaRows` → throw `delta 行数不足（实际 <n> < meta <m>）` → 调用方按损坏处理 drop+MISS（S5~S10）。
- **`_miss`**：`fetchRows(0)` → `_writeSorted`（先 `rows.sort((a,b)=>a.id-b.id)`，**就地排序**）→ 日志 `miss → 全量拉取 <n> 行 / maxId=… → 缓存落盘` → `{rows, source:'miss'}`。fetch/写失败 → `_abortWriter`（destroy gz + 删 tmp）+ rethrow（缓存保持无文件态，S18~S20）。
- **`_writeSorted`**：`_ensureDir`；tmp=`<dataPath>.<pid>.tmp`；gzip 流式逐行（`JSON.stringify(row)+'\n'`）；每行 `_validateRowId`；背压 `gz.writableLength > 4MB` await `drain`；`_finishWriter`（end+等 finish→stat tmp size→rename data）→ `_writeMetaAtomic`（先 data 后 meta，保住 gzipBytes crash 检查）→ rm delta；失败 abort+throw。meta 字段同上（baseMaxId=maxId, baseRows=rows.length, deltaRows=0）。
- **`_validateRowId(row)`**：`Number(row?.id)`；非有限 → throw `tick 行 id 非数值（row=…）`；`> Number.MAX_SAFE_INTEGER` → throw `tick 行 id=<id> 超 Number.MAX_SAFE_INTEGER，JSON 往返丢精度，拒绝入缓存`。
- **`_streamRead(file, onRow, maxRows, opts)`**：`createReadStream` + `createGunzip`（或 plain 读 delta）；`readline`；显式监听 source/gunzip `error`（防 async iterator 静默结束）；每行 `if (!line) continue; onRow(JSON.parse(line)); n++`；`maxRows` 读满即 close+destroy 并返回 n；否则返回总行数。
- **sidecar**：`readMetaJson(scope, filename)`：ENOENT → null；其它读错误 throw；JSON.parse 错 → throw `装载元数据缓存损坏（<path>）: <msg>`。`writeMetaJson(scope, filename, obj)`：`_ensureDir`；tmp `<final>.<pid>.tmp`；writeFileSync(JSON.stringify(obj))+rename；失败清 tmp + throw；返回 finalPath。
- **运维**：`has(scope, platform)` 仅看 data 文件存在；`clear(scope)` 删目录；`clear(scope, platform)` 删三文件；**无自动 TTL 清理**（182 磁盘监控项）。
- **并发写**：同 key 进程内去重；跨进程 tmp pid 后缀「只浪费不损坏」；base 重压缩 + delta 追加顺序靠 meta 原子替换。

### 3.5 graduation 事件装载/消费/卖出与 sidecar

#### `_loadGraduationEvents`（L2554）

- addresses = `[..._tokenMeta.keys()]`（未排序）。
- sidecar（`_canUseGradSidecar = !!(_tickCache && _tickCacheScopeKey)`）：
  - `_gradPlatformKey = (_platforms||[]).slice().sort().join('+')`；
  - `_gradAddrDigest = sha1Hex(addresses.slice().sort().join(','))`；
  - `_gradSidecarFile = graduation-${sha1(`${scope}|${platformKey}|${startTimeFilter}|${endTimeFilter}|${addrDigest}`).slice(0,16)}.json`。
  - 探针例：scope=`win-20261205t031914000z_20261207t000000000z`、platforms `flap+fourmeme`、start/end null、addresses sorted `['0xa','0xb']` → digest `3ac5e8993e06133e8119906f7db49497ef4ca6fa`、文件 `graduation-395efc8e911dae5c.json`。
- **frozen 读**：`readMetaJson` 缺失 → throw `frozen 只读模式缺少 graduation 事件快照（<scope>/<file>）——请先用正常模式（不设 BACKTEST_TICK_CACHE_FROZEN）跑一次预热缓存`；形状校验 `version!==1 || addrDigest!==_gradAddrDigest || startMs!==_startTimeFilter || endMs!==_endTimeFilter || platformKey!==_gradPlatformKey || !Array.isArray(events)` → throw `graduation 事件快照形状不符（…）——清掉该 sidecar 后用正常模式重跑预热`；逐事件 `!ev || typeof ev.token!=='string' || !Number.isFinite(ev.tsMs)` → throw `graduation 事件快照条目形状不符（…）`；push `{token, tsMs, fundsBnb: ev.fundsBnb ?? null, quoteToken: ev.quoteToken ?? null}`；`sort((a,b)=>a.tsMs-b.tsMs)`；日志 `🎓 graduation 事件装载: <n> 个（token 集合 <m>，窗口内；frozen 快照，零 DB 查询）`；return。
- **正常模式**：`BATCH=50`（`.in()` URL 长度红线 8KB）；批间 `_mapPool(batches, 5, fetchGradBatch)`；每批：
  - `supabase.from(_caseCollectionId ? 'case_events' : 'wss_events').select('token_address, payload, block_time')`；Case 时 `.eq('collection_id', caseId)`；`.eq('kind','graduation').in('token_address', batch)`；3 次重试（失败 sleep 1000；第 3 次 throw `读取 wss_events graduation 失败（连续 3 次）: <msg>`）。
  - 每行：`payload = row.payload || {}`；`tsMs = Number(payload.blockTimeMs) || (row.block_time ? new Date(row.block_time).getTime() : 0)`（payload 优先；0/falsy 回落列）；`!tsMs` → warn `graduation 事件缺时间锚，跳过 | <addr>` + continue；窗口过滤闭区间（`tsMs < start` 跳过、`tsMs > end` 跳过）；push `{token: row.token_address, tsMs, fundsBnb: Number(payload.fundsBnb) || null, quoteToken: payload.quoteToken ?? null}`（**fundsBnb=0/NaN → null**）；`total++`。
  - 全局 `sort((a,b)=>a.tsMs-b.tsMs)`（JS 稳定排序；同 tsMs 的行序 = 批内 DB 返回序 + 批序；`_mapPool` 批结果按输入序 → 同 ts 跨批顺序由 `_tokenMeta` 顺序与批内 DB 序决定，§7.2）。
  - sidecar 写（同 scope）：`{version:1, scopeKey, platformKey, startMs, endMs, addrDigest, savedAt: new Date().toISOString(), events: _graduationEvents}`；失败 warn `graduation 事件 sidecar 写入失败（不影响本次装载；frozen 模式需预热成功）: …`。
  - 日志 `🎓 graduation 事件装载: <total> 个（token 集合 <m>，窗口内）`。
- `_test_stop_loss_rules` F1：payload.blockTimeMs 优先于 block_time；窗口过滤；缺锚 skip+warn；装载后 `_graduatedTokens` 仍空（**禁止装载即填**——74444a0c 前视事故）。

#### `_consumeGraduationEvents(upToTs)`（L2729）

```text
while (_gradEvtIdx < events.length):
  evt = events[_gradEvtIdx]; if (evt.tsMs > upToTs) break;   // 严格 >
  _factorAggregator.noteGraduation({token: evt.token, fundsBnb: evt.fundsBnb, quoteToken: evt.quoteToken});
  _graduatedTokens.add(evt.token);                            // 消费点填充（防前视）
  token = _tokenPool.getToken(evt.token, 'bsc');
  if (token && token.status==='bought' && !_graduationSoldTokens.has(evt.token)):
      result = await _emitGraduationSell(token, evt);
      if (!result || !result.success) break;                  // 失败不推进 → 下 tick 重试
  _gradEvtIdx++;
```
- 主循环每 tick 尾部 `await _consumeGraduationEvents(tickTs)`；收尾 `await _consumeGraduationEvents(Infinity)` 在强平前。买入成功点补卖见 §4.2。
- `_test_stop_loss_rules` F2：未到期不动；到期未持仓仅标记推进；卖出失败不推进；`Infinity` drain 全部；`_graduatedTokens` 在消费点填充。

#### `_emitGraduationSell(token, evt)`（L2758）

- `if (_graduationSoldTokens.has(addr)) return {success:true}`（幂等短路）。
- `factors = buildFactorMap(addr, evt.tsMs)`；null → `{success:false, reason:'无因子（价格史空）'}`（不标记）。
- 合成 strategy（**id=`graduationSell`, name=`毕业事件全清`, action='sell', sellPercentage:1, cards:'all', bypassDebounce:true, priority:0, lockTokenAfterSell:false, maxExecutions:null, cumulativeLossLockPct:null**）；日志 `Graduation`；`result = await _emitSellSignal(token, strategy, factors, evt.tsMs, null)`（tick=null、无 sellGate、无 debounce 留痕 → 硬出口不过门）；成功才 `_graduationSoldTokens.add(addr)`。
- 测试锚 F3/F3b/F3c：evtTs 虚拟时钟；tick=null；幂等后置；无因子 success false 不标记。

### 3.6 块时钟接线 / 索引 / 预载

- **BlockClock 标注**（§3.2 已列位置）：`annotate(_ticks)` 给每行写 `vt`；`stats` 日志字段 `blocks/clampUp/clampDown/reanchored/timeRegress/noBlock`；`checkCadence()` `clampDownRatio = blocks>0 ? clampDown/blocks : 0`；`ok = ratio <= 0.01`；`!ok` → `logger.error(... ⏱ 亚秒块时钟节拍校验失败：回钳 <c> / <b> 块 = <p>%（> 1%）—— … 确需覆盖用 backtest.blockIntervalMs 显式给出)`（跑批完整性检查 `[ERROR]` 会抓）。必须在 `_tokenTickIndex` 构建前（`_test_backtest_block_clock` C6）。
- **`_tokenTickIndex`**：`Map<String(t.token_address||'').toLowerCase(), tick[]>`；空 addr 跳过；按 `_ticks` 序 push（链上真序+vt）。门层三服务 `pullTicks` 与 `_gateLayerPullTicks` 直接读它。
- **`_buildEarlyReplayIndex`**（仅 legacy preBuy）：按**原始** `t.token_address` 分桶（不 lowercase）；桶内 `sort((a,b)=>(a.timestamp-b.timestamp)||((a.log_index??0)-(b.log_index??0)))`；`earlyParticipantService.setReplayTicksIndex(_epIdx)`；日志 `EarlyParticipant 回放索引注入: <len> 笔 → <n> 桶`。服务查询契约（`_test_early_replay_index` 实测）：窗口闭区间两端含；仅非 outlier + `price_usd` 非空行（映射器形状）；截断 `maxTickRows=3` 取非 outlier 前 3；桶 miss=[]；同 timestamp 按 log_index 破平；内存路径映射 `block_time` 与 DB 行毫秒级相等且字段逐字段 deep equal；命中计数 `getReplayHits`。
- **TPA 注入**：`ensureTicksBlockTime(_ticks)` 先于 `tpa.setWalletTicksIndex(_ticks)`（D1 源码锁）；`setWalletTicksIndex` 对缺 `block_time` 行只 warn 计数不改写（D2）。`tpaLoadActive` 才跑。
- **叙事预载 `_preloadNarrativeRows`**（legacy + C84；Gate 0 不迁叙事，但停用态对拍必须一致）：
  - 触发门：存在 buy 腿带 `narrativeCallCondition || narrativeTriggerCondition`；否则 return（不预载）。
  - `_narrativeCaller.preload([..._tokenMeta.keys()])` → `{rowCache（lower(addr)→row）, tweetRows}`；计时日志 `叙事预载: <rowCache.size>/<tokenMeta.size> 行 + 语料推文 <n> 行（<ms>ms[，FA 叙事常量注入 <k>]）`。
  - 仅当存在 `narrativeTriggerCondition` 的 buy 腿时灌 FA 常量：遍历 `_tokenMeta.keys()`：`row = rowCache.get(lower(addr))`；无行→**不注入**（FA narrativeRating=null，条件恒 false fail-closed）；`_n = categoryToRating(resolveFinalRating(row))`；`_sip = deriveSuperIpLabels(row.event_result, row.event_score_result)`；`FA.setNarrativeFactors(addr, { rating: [1,2,3].includes(_n) ? _n : 9, rounds: 1, completedAt: row.analyzed_at ? Date.parse(row.analyzed_at) : null, accountOnly:false, inFlight:false, category: row.token_category ?? null, superIp: _sip.narrativeSuperIp ?? null, recognizedEntitySlogan: _sip.narrativeSuperIpSlogan ?? null })`；`_injected++`。
  - `_test_backtest_trigger_leg` A/B/C/D：gate 扩至 trigger 腿；mid→2 / unrated→9 / 缺行不注入；fire 链 trigger 腿不评触发条件；不登记拉黑/不算 lag；`narrativeRetryDue` 恒 0（Infinity/0 锁死）。
- **`_loadSameNameSnapshots`**（legacy preBuy）：分页 1000（order `searched_at asc,id asc`，可选 `.lte('searched_at', endIso)`）分桶 `chain:search_term` → `{searchedAtMs,rowCount,results}` 升序数组 → `sameNameTokenService.setHistoricalSnapshots(idx)`；任何错误 catch → `setHistoricalSnapshots(null)` + warn `AVE 同名快照装载失败（fail-open 退回兜底实时调用）: …`（不阻断）。
- **`_preloadSniperFlagsSafe`**：`earlyParticipantService.preloadSniperFlags(client)`；try/catch warn `sniper 画像预载失败（fail-open，运行期现查）: …`；不阻断。
- **`_preloadTpaTokenProfiles`**：`await tpa.preloadTokenProfiles([..._tokenMeta.keys()], this._getClient())`；日志 `TPA 门 token 分类预载: <n> token → cache <c>`；单批失败语义由 TpaGateService 决定（warn 不写 cache；Promise reject 则阻断启动——实测 D6）。

### 3.7 两个回放纯函数契约（门层内存拉数 / block_time 补写）

#### `memPullTicksFromIndex(index, tokenAddress, anchorMs)`（L171）

- `token = String(tokenAddress||'').toLowerCase()`；`rows = index?.get(token)`；空/缺 → `{rows:[], anchorTickCount:0, capped:false}`（**服务端契约要求对象 `Array.isArray(mem.rows)`**——裸数组=服务端恒 miss 事故）。
- `cut` 计算：`anchorMs` 为 truthy 且 `Number.isFinite(anchorMs) && anchorMs > 0` 才二分；否则 cut=rows.length（无锚全量）。二分比较键 `ts = rows[mid].vt ?? rows[mid].timestamp ?? (rows[mid].block_time ? Date.parse(rows[mid].block_time) : Infinity)`；`if (ts <= anchorMs) lo=mid+1 else hi=mid`；**闭区间含锚行（ts ≤ anchorMs 保留）**；缺失/不可解析按 Infinity（排除）；单调性依赖索引按时间键非减（异常流未定义——测试 C3 输入依赖排序后序列）。
- `asOf = rows.slice(0, cut)`；随后对 asOf 逐行就地补 `block_time`（`if (!r.block_time && r.timestamp != null) r.block_time = new Date(r.timestamp).toISOString()`；T148d）。
- 帽：`PULL_LIMIT=3000, HEAD_LIMIT=300`；`asOf.length <= 3000` → `{rows: asOf, anchorTickCount: asOf.length, capped:false}`；否则 `tail = asOf.slice(-3000)`；`headOnly = rows.slice(0, 300)`（**从全量 rows 头取，不限于 asOf**）；`seen = Set(tail.map(r => `${r.block_number}:${r.log_index}`))`；`head = headOnly.filter(!seen)`；`{rows: head.concat(tail), anchorTickCount: tail.length, capped:true}`（`anchorTickCount` = tail 长度，非 rows 总长）。
- 探针实测：
  - 3500 行、anchor 到第 2000 行 → 2001 行 ≤3000 → `capped=false`；
  - 3500 行、anchor=null → `rows=3300`（head 300 + tail 3000）、`anchorTickCount=3000`、`capped=true`；
  - 5000 行、anchor=末行 → `3300/3000/true`，`rows[0].block_number=100`,`rows[300].block_number=2100`（`_test_backtest_mem_pullticks` C1）；3100 行 asOf → head 0..99（与 tail 100..3099 去重后）+ tail → `rows=3100`、去重后严格递增、`anchorTickCount=3000`、`capped=true`；
  - 同 `block_number:log_index` 4 行重复 → head/tail 去重后保留 4 行（去重只删 head 中与 tail 重复者）、`anchorTickCount=4`、`capped=false`；
  - vt 截窗（同秒两块）：`[{id:1,ts:1000,vt:1000},{id:2,ts:1000,vt:1450},{id:3,ts:1000}]`，anchor=1000 → `[1]`；anchor=1449 → `[1]`；anchor=1450 → `[1,2,3]`（前两行 vt≤锚，第三行缺 vt 回落 timestamp=1000）；无 vt 行回落 timestamp（B5c）。
  - 缺 timestamp 且 block_time 不可解析 → ts=Infinity 被排除（探针：两行中缺 block_time 行被截掉）；`block_time` 合法无 timestamp → 按 `Date.parse` 截窗并补写 `block_time` 原值不覆盖。
  - 大写 token 参数归一（`'0XT'` 命中 `'0xt'`）。

#### `ensureTicksBlockTime(ticks)`（L160）

- 遍历 ticks：`if (!t.block_time && t.timestamp != null) { t.block_time = new Date(t.timestamp).toISOString(); n++ }`；返回补写行数。
- 探针：`[{timestamp:0}]` → 补 `1970-01-01T00:00:00.000Z`（`0 == null` false）；`{timestamp:1700000000123, block_time:'x'}` 不覆盖；`{timestamp:1700000000000}` → `2023-11-14T22:13:20.000Z`；`{timestamp:null}`/`{block_time:'2020'}` 不补；返回 2。幂等（第二次 0）。
- 单测锚 `_test_backtest_tpa_tick_time` B1~B3、D1/D2；`_test_backtest_window_token_universe` K3。

---

## 4. 回放主循环语义（`_runMainLoop` L2101 + 买/卖路径）

### 4.1 主循环逐阶段（严格顺序；每 tick 必经 `_replayYield.tick()`）

```
for (const tick of this._ticks) {
  const tickTs = tick.timestamp;
  const tickNow = tick.vt ?? tickTs;                 // 买侧虚拟时刻（blockClock 开=块级亚秒；关/缺 vt=整秒）
  const _yieldP = this._replayYield.tick(); if (_yieldP) await _yieldP;   // ① tick 体最顶（先于一切 continue）

  // ② stall 断流卖腿 1s 节流驱动（若 _stalledSellLegScanEnabled）
  scanTs = _lastStalledSellLegScanTs;
  if (scanTs === null) { scanTs = tickTs; await _scanStalledSellLegs(scanTs); }
  else while (scanTs + 1000 <= tickTs) { scanTs += 1000; await _scanStalledSellLegs(scanTs); }
  _lastStalledSellLegScanTs = scanTs;

  // ③ 虚拟时钟推进（卖确认窗恒用 tickTs；买去抖用 tickNow）
  await _advanceDebouncer(tickTs, tickNow);          // buy.advance(tickNow); sellConfirm.advance(tickTs); await Promise.all(_inflightEvals)

  // ④ 30s 虚拟快照桶（首 tick 或 tickTs - _lastSnapshotTs >= 30000）
  if (_lastSnapshotTs === null || tickTs - _lastSnapshotTs >= 30000) {
    _lastSnapshotTs = tickTs; _loopCount++; await _createPortfolioSnapshot(tickTs);
    if (_faPruneMaxAgeMs > 0 && (_lastFaPruneTs === null || tickTs - _lastFaPruneTs >= _faPruneIntervalMs)) {
      _lastFaPruneTs = tickTs;
      try { pruned = FA.pruneStaleTokens(_faPruneMaxAgeMs, _buildFaPruneProtectedSet(), tickTs); _faPrunedTotal += pruned; }
      catch (err) { logger.error(...,'Prune',`FA 清理失败: <msg>`); }   // fail-open
    }
  }

  // ⑤ 首见代币注册 / prune 后复流重锚
  if (!_seenTokens.has(tick.token_address)) await _registerToken(tick);
  else if (_faPruneMaxAgeMs > 0 && !FA.getTokenState(tick.token_address)) {
    meta = _tokenMeta.get(addr) || {};
    FA.registerToken(addr, { createdAtMs:(meta.createdAtSec || Math.floor(tick.timestamp/1000))*1000, totalSupply: meta.totalSupply||0,
      symbol: meta.symbol||'', creatorAddress: meta.creator||null, platform: tick.platform||null,
      graduationThresholdBnb: meta.graduationThresholdBnb ?? null, createTxHash: meta.createTxHash||null,
      launchPriceBnb: meta.launchPriceBnb ?? null });
    // 不碰 tokenPool/落库（_seenTokens 已含）
  }

  // ⑥ burst 承接冷盘扫描：_burstCooldown != null && (last===null || tickTs-last >= 1000) → _lastBurstCdScanTs=tickTs; await _scanBurstCooldown(tickTs)
  // ⑦ 买入前提时限扫描：_premiseEnabled && (last===null || tickTs-last >= 1000) → _lastPremiseScanTs=tickTs; await _scanPremiseExit(tickTs)

  // ⑧ FA 因子增量（emitFactors:false）——尘门只包这一行
  if (_dustTickGate && Number(tick.bnb_amount) < _minTickBnb) _dustTicksSkipped++;
  else FA.processTick(tick, { emitFactors: false });

  // ⑨ 入池读取 + build 条件化
  token = _tokenPool.getToken(tick.token_address, 'bsc');
  if (!token) continue;
  heldTick = token.status === 'bought';
  if (heldTick || !_tickBuildSkip) {
    factors = FA.buildFactorMap(tick.token_address, tick.timestamp);
    if (!factors) continue;
  } else if (FA.shouldSkipTickBuild(tick.token_address, tick.timestamp)) {
    continue;
  }

  // ⑩ 分腿路由
  if (heldTick && !_buyingTokens.has(addr)) {
      premise 观察/确认补门（_premiseEnabled）：
        verdict = _premiseObserve(addr, factors, tickTs)
        'holds' → _premiseConfirmGate(token,factors,tickTs): 'due' → factors = buildFactorMap(addr,tickTs)||factors（回退挂点交卖腿）; 否则 _premiseSkipSell=true
        'confirmed' → factors = buildFactorMap(addr,tickTs)||factors（清 entryPremiseFailed）
      if (!_premiseSkipSell):
        硬出口链（严格嵌套优先级，任一命中即不再往下）：
          1 _firstBlockExitHit(addr,factors) → _emitFirstBlockExitSell(token,factors,tickTs,hit)
          2 _noBuyExitHit(addr,factors,tickTs) → _emitNoBuyExitSell(token,factors,tickTs,hit)
          3 _slamNoCoverExitHit(addr,factors,tickTs) → _emitSlamNoCoverExitSell(...)
          4 _postFillWashExitHit(addr,factors) → _emitPostFillWashExitSell(...)
          5 _postFillRtWaveExitHit(addr,factors,tickNow) → _emitPostFillRtWaveExitSell(token,factors,tickNow,hit)  // 时刻用 tickNow
          6 _stopLossHit(factors) → _emitStopLossSell(token,factors,hit,tickTs,tick)
          7 await _evaluateSellPath(token,factors,tick)
  } else if (!_buyingTokens.has(addr) && token.status !== 'bought') {
      // FP 重评挂点（T203）：若 pendingOf(addr) 且 tickCheck(addr, tickNow) 命中 → 因子=fac||build(addr,tickNow) → _fpRetryTickBacktest(...,tickNow) 入 _inflightEvals；continue（本 tick 接管，不再 touch debounce）
      if (_buyDebouncer.pending.has(addr)) metrics.debounceSuppressed++;
      _buyDebouncer.touch(tick.token_address, tick, tickNow);
  }

  // ⑪ 止损持仓扫描（若 stopLoss enabled & scanMs != null & (last===null || tickTs-last >= scanMs)）：_lastStopLossScanTs=tickTs; await _scanHoldingsStopLoss(tickTs)
  // ⑫ graduation 事件消费：await _consumeGraduationEvents(tickTs)
  // ⑬ processed++；每 5000 tick：日志进度 + 若 buffer enabled 且 pendingCount>0 → fire-and-forget _writeBuffer.flush(expId).catch(warn ERROR 日志)
}
```

**循环后收尾（仍在 try 内）**：
1. `lastTickTs = _ticks[_ticks.length-1]?.timestamp || Date.now()`。
2. 若 `_stalledSellLegScanEnabled && _lastStalledSellLegScanTs !== null`：追赶至 `endTs = lastTickTs + (45+90+180)*1000 + 5000`（`STALL_CATCHUP_HORIZON_MS=320000`）：`while (scanTs + 1000 <= endTs) { scanTs += 1000; await _scanStalledSellLegs(scanTs); }`；`_lastStalledSellLegScanTs = scanTs`。
3. `_buyDebouncer.advance(lastTickTs + 10*60*1000)`（T208 到期即结算：fireTs=真实到期，不是推进时刻；core spec §8）。
4. `_sellConfirmDebouncer.advance(lastTickTs + _maxSellDebounceMs + 1)`。
5. `if (_inflightEvals.size > 0) await Promise.all([..._inflightEvals])`。
6. `await _consumeGraduationEvents(Infinity)`（尾部 drain，强平前）。
7. `await _forceSellAllRemaining()`。
8. `if (_writeBufferEnabled && _writeBuffer && pendingCount > 0) await _writeBuffer.flush(_experimentId)`。
9. 计算 `duration`、replayYield.stats；`portfolio.totalValue`（`typeof === 'number' ? v : v.toNumber()`）；`profit = final - initialBalance`；`profitPercent = ((profit/initial)*100).toFixed(2)`；日志 `✅ 回放完成，耗时 … | 初始 … → 最终 … BNB | 收益 … (+..%) | 信号 total/executed | 交易 … | debounceFired=… | narrativeBlocked=… | memCacheHit=… | earlyReplayHit=… | preFilterSkipped=… | faPruned=… | 事件循环让出=N次(最长占用Xms)`。
10. `completedSuccessfully=true`。

**catch**：任意 throw → `logger.error '❌ 回放执行失败: <msg>'` + `'Stack trace', {stack}`；`completedSuccessfully` 保持 false。

**finally（恒执行）**：
- if `_perf`：打六段/子计数器汇总（`⏱️ 回放耗时分布（段合计 …ms）: advance=… processTick=… buildFactorMap=… sell=… other=… | fire=… fireBuild=… fireEval=… gateLayer=… | fireFull=… fireFullBuild=… | fireCheap=…+… skip=… | 叙事直调 … | preBuy … | earlySvc … | sniper画像 … | sameName AVE …`；依赖 `_narrativeCaller.getCallStats()`、`_preBuyCheckService.getPerfStats()`、`earlyParticipantService.getPerfStats()`、`sameNameTokenService.getSnapshotStats()`）。
- `FA.setMarketFeedEnabled(false)`；`_tpaGateService?.destroy()`。
- `finalStatus = completedSuccessfully ? 'completed' : 'failed'`；`try { await _updateExperimentStatus(finalStatus); _finalStatusSet = true; log 📊 实验终态: <status> } catch { logger.error '更新实验状态失败: …' }`。
- if `finalStatus==='completed' && _finalStatusSet`：`stats = await new ExperimentStatsService().calculateExperimentStats(expId)`；`_getClient().from('experiments').update({stats}).eq('id',expId)`；失败只 `logger.error '回测结束 stats 计算失败（终态不受影响）: …'`；成功日志 `📊 收益统计已写入: <tokenCount> 票 | 胜率 <winRate.toFixed(1)>% | 净额 ±<bnbChange.toFixed(4)> BNB | 收益率 ±<totalReturn.toFixed(2)>%`（跑批完整性锚：日志须含「收益统计已写入」）。

**关键顺序/时间口径**：
- 去抖推进在快照/注册/processTick **之前**：到期 fire 使用「截至上一笔 tick 的状态 + 本 tick 时刻」（`fireTs` 由 TickDebouncer 到期时刻计算，见 core §8.4）。
- stall 追赶必须在 `_advanceDebouncer` 之前（T246 GLEAF：否则复活 tick 的卖确认窗 maxWait 强制 fire 抢跑；先追赶后 advance）。
- burst 扫描/premise 扫描在 `processTick` 之前（同摆位；视图按 ms 回溯，先扫后喂等价），各 1s 虚拟节流（`tickTs - last >= 1000`）。
- 30s 快照桶内 prune 用虚拟 `tickTs`（红线 6：禁 Date.now）；保护集 `_buildFaPruneProtectedSet()` = 持仓 tokenAddress 小写 ∪ `_buyingTokens` ∪ `_sellingTokens` ∪ `_graduationEvents[_gradEvtIdx..]` token 小写；实测构成 E1~E4（已消费事件不进、null 地址跳过不炸；`_test_backtest_fa_prune`）。
- 首见注册在尘门/构建之前（`_registerToken` 先加 `_seenTokens`；尘 tick 也注册但 `processTick` 跳过；测试 `_test_backtest_dust_tick_gate` B3）。
- prune 后复流重锚：`_faPruneMaxAgeMs > 0 && !FA.getTokenState(addr)` → 用 `_tokenMeta` 权威出生锚重新 registerToken（**不调用 `_registerToken`** → 不重复入池/落库；`_seenTokens` 已含）；复流 age 出买窗 → build null → continue（卡骆驰 0x2d145db9 事故反证 H2/H3/H5；`{createdAtMs:(meta.createdAtSec || floor(ts/1000))*1000}`——`createdAtSec=0` 时 falsy 回落 tick 秒桶，探针/代码一致）。
- `_test_backtest_tick_build_skip` B 段五票形状实测：held(0xHELD) 恒 build+卖；OUT monitoring 谓词 true → skip 全跳（build/touch/止损/毕业消费都不达）；IN monitoring 谓词 false → C 类：build 不调、touch 调；BUSY buying 中 → touch 不调；HNUL held build→null → continue（卖/毕业消费不达）。毕业消费 ts 序列 `[T0, T0+200, T0+300]` + 尾部 `Infinity`。开关关时 5 票全 build。
- `_advanceDebouncer(tickTs, buyNowTs)`：`_buyDebouncer.advance(buyNowTs === undefined ? tickTs : buyNowTs)`；`_sellConfirmDebouncer.advance(tickTs)`；`_inflightEvals.size>0` 时 `await Promise.all([...set])`（回放串行语义：评估在下一 tick 前完成）。

### 4.2 买路径（`_runBuyEvaluation` L2901 + `_evaluateBuyPath` L2996）

#### 4.2.1 `_runBuyEvaluation(tokenAddress, tick, fireTs)`（debounce onFire）

1. `metrics.debounceFired++`；`_perf.fireCalls++`。
2. **早退前置**（在因子构建前，顺序固定；`_test_backtest_perf_probe` C8 源码锁）：
   - `token = _tokenPool.getToken(addr,'bsc')`；`!token` → resolve；`_buyingTokens.has` → resolve；`_tokenBlacklist.has` → resolve；`_tokenLocks.has` → resolve；`_cumLossLockPct != null && (_cumLossTotals.get(addr) ?? 0) <= _cumLossLockPct` → resolve。
3. `_useTriggerMap = !!(_buyTriggerKeys && size>0 && token.status !== 'bought' && typeof FA.buildTriggerFactorMap === 'function')`。
4. **廉价标量预筛**（仅 `_useTriggerMap && _triggerCheapKeys && _strategyEngine.mayTrigger`）：`_cheapFactors = FA.buildTriggerFactorMap(addr, fireTs, _triggerCheapKeys)`（计 `fireCheapBuild`）；!cheapFactors → resolve；`_exclCheap = _signalGateReal ? _signalGateExcludedIds(addr, fireTs) : _sgExcludedIds`；`_cheapPossible = strategyEngine.mayTrigger(_cheapFactors, addr, fireTs, token, 'buy', _exclCheap ? {excludeStrategyIds:_exclCheap} : null, _triggerCheapKeys)`（计 `fireCheapEval`）；**异常 catch → `_cheapPossible=true`（保守回退）**；`if (!_cheapPossible) { fireCheapSkip++; return; }`（`_test_backtest_trigger_factor_subset` C6/C7）。
5. 因子构建：`factors = _useTriggerMap ? FA.buildTriggerFactorMap(addr, fireTs, _buyTriggerKeys) : FA.buildFactorMap(addr, fireTs)`（计 fireBuild）；`!factors` → resolve；`if (token.status==='bought') return;`（持仓票仍全量 build 保留 peak side-effect；C3）。
6. 调 `_evaluateBuyPath(token, factors, tick, fireTs, _useTriggerMap ? {triggerOnly:true} : {})`；`.catch` 记 `BuyEval` error `回放买腿评估异常: …`；Promise 入 `_inflightEvals`，finally 删；返回该 Promise。
- `buildTriggerFactorMap(neededKeys)` 契约（FA spec）：未持仓 ∧ 全键在 `_SUBSET_FAST_KEY_SET` → 子集快路径（返回键集=requested∪12 有机依赖）；否则完整路径带 neededKeys（仍返回全键字面量、未请求位占位）；`_test_backtest_trigger_factor_subset` A/B/C 锁：主包买腿 92 键逐键 `Object.is`、全键集合回退、cheap 键同值、preFilter 出窗两侧 null。

#### 4.2.2 `_evaluateBuyPath(token, factorResults, tick, fireTs, opts)`（逐段）

`nowTs = fireTs`；`_buyingTokens.add(addr)`（try/finally）；`_perf.fireEval` 计时。

1. **策略执行表初始化**：`if (!token.strategyExecutions || Object.keys(...).length===0)` → `tokenPool.initStrategyExecutions(token.token, token.chain||'bsc', getAllStrategies().map(s=>s.id))`。
2. **排除集**：`_exclBase = _signalGateReal ? _signalGateExcludedIds(addr, nowTs) : _sgExcludedIds`；若 `opts.evalExcludeIds` 非空与 _exclBase 合并 Set；`_sgOpts = _excl ? {excludeStrategyIds:_excl} : null`。
3. **策略评估**：`strategy = opts.resume ? opts.resume.strategy : strategyEngine.evaluate(factorResults, token.token, nowTs, token, 'buy', _sgOpts)`；无 → `{success:false, reason:'无触发买入策略'}`。
   - `_signalGateExcludedIds(tokenAddress, nowMs)`（基类 L1979）：无计数 entry → null；遍历所有带 `signalGate` 策略：`count >= (maxTriggers ?? 1)` 或 `triggerCooldownSec` 为有限数>0 且 `last != null && nowMs - last < triggerCooldownSec*1000` 加入排除集；空→null。⚠ 返回 Set，**不按 action 过滤**（同 `_sgExcludedIds`）。
4. **触发后补建全量表**：`if (opts.triggerOnly && !opts.resume) { _full = FA.buildFactorMap(addr, nowTs)（计 fireFullBuild/fireFullCount）；if (_full) factorResults = _full; }`（null 时保留子集继续，不 fail）。
5. **前提腿让位**（`!opts.resume && _premiseEnabled`）：`_premiseLegYields(strategy.id, addr)` 非 null → 日志 + 返回失败（不占冷却/不耗触发）。
6. 日志 `BuyEval`（`触发买入策略(回放): <name> | price=<currentPrice.toExponential(4)> earlyReturn=…% age=…min tick=y`）。
7. **叙事否决短路**（`narrativeGateEnabled = strategy.narrativeCallCondition && String.trim() !== ''`）：若 `_narrativeBlockedTokens.has(addr)` → 返回失败（不落 signal/不直调/不 preBuy；`_test_backtest_narrative_gate` A 段）。
8. **T110 节流**（`!opts.resume`）：`_buySignalThrottle.admit(addr, nowTs, factorResults.tradeCount)`；`!ok` → 返回失败（不落 signal；检查点即记账；均不退还）。随后 `_premiseEnabled` → `_premiseThrottleUnanchor(strategy, addr, nowTs)`（前提腿撤冷却锚，次数帽不回退）。
9. 价格：`latestPrice = factorResults.currentPrice || 0`；`!(latestPrice > 0)` → 返回失败 `'无有效价格'`。
10. `FA.markBuyFire(token.token, factorResults.currentPriceBnb || 0)`（pending 峰回填；finally `clearBuyFire`）。
11. **点位类型预分类**（T365 提前）：`_signalGateLegReal = !!(strategy.signalGate && _signalGateReal)`；`_ptInfo = _signalGateLegReal ? _classifyPointType(factorResults) : null`；`_skipNormalSignalWrite = !opts.resume && !!_ptInfo && _ptInfo.type==='normal' && _writeNormalSignals !== true`。
12. **信号构造/落库**（`signal = {action:'buy', symbol, tokenAddress, chain, price:latestPrice, confidence:80, reason:strategy.name, strategyId, strategyName, cards:strategy.cards, factors:{trendFactors: buildFactorValuesForTimeSeries(factorResults)}, timestamp:new Date(nowTs)}`）：
    - `if (!opts.resume)`：
      - `_skipNormalSignalWrite` → 仅 `metrics.totalSignals++`（不 INSERT/UPDATE）；
      - 否则构造 `TradeSignal({ experimentId, tokenAddress, tokenSymbol, signalType:'BUY', action:'buy', confidence, reason, chain, metadata:{ price, strategyId, strategyName, ...(signalGate&&signalGateReal ? {signalGate:{legId, triggerNo:_sgTriggerCount+1, maxTriggers:maxTriggers??1, cheatRecheck:===true, recheckCondition:||null, bpPassLevels:||['good','neutral']}} : {}), ...signal.factors }, createdAt:signal.timestamp })`；`signalId = tradeSignal.id`；`_writeBufferEnabled && _writeBuffer ? _writeBuffer.addSignalInsert(tradeSignal.toDatabaseFormat()) : await tradeSignal.save()`；`metrics.totalSignals++`；
      - 保存异常 catch → error log `信号保存失败 | <symbol> <msg>` + 返回失败（`信号保存失败: …`；**不消耗触发**）。
13. **门链段**（仅 `strategy.signalGate && _signalGateReal`）：
    - `if (opts.resume && opts.resume.signalId) signalId = opts.resume.signalId`；`t189SbwBurst=false`；构造 `gateToken = {...token, symbol: token.symbol ?? (_meta.symbol||null), name: token.name ?? (_meta.name||null), platform: token.platform ?? null, createdAt: token.createdAt ?? (token.created_at ?? _meta.createdAtSec ?? null), creatorAddress: token.creatorAddress ?? (token.creator_address ?? (_meta.creator||null))}`；`firePriceBnb = factorResults.currentPriceBnb || 0`；`faState = FA.getTokenState(addr)`（第三参传 state，不传 factorResults——bt-v83/v84 事故）；`let _fp4T0=0,_fp4Dt=0`。
    - `_ptInfo` 盖章：`if (_ptInfo && signal) signal.metadata = {...(signal.metadata||{}), pointType:_ptInfo}`（内存 signal 供成交挂钩）；`if (_ptInfo && signalId) await _updateSignalMetadata(signalId,{pointType:_ptInfo})`（失败 warn `SignalGate` 更新信号元数据失败）。
    - **normal 丢弃分支**（`_ptInfo && _ptInfo.type==='normal'`）：`if (!opts.resume) _sgRecordTrigger(addr, strategy.id, nowTs)`；内存 signal 置 `execution_status:'blocked', execution_reason:'未归入任何点位类型（丢弃不交易）'`；若有 signalId → `_updateSignalMetadata` 同款（失败 warn）；日志 `🚫 点位类型未捕捉，丢弃不交易 | <sym>`；返回失败 reason **`'未归入任何点位类型（丢弃不交易）'`**（不进门层不执行；`_test_backtest_skip_normal_signal` B/C/D：缺省零 insert/零 update、totalSignals 照增、recordTrigger 照记；true 恢复 insert+pointType/blocked 两次更新；非 normal 缺省仍 insert）。
    - `pointTypePolicy = _ptInfo ? _ptInfo.policy : null`。
    - **统一门层**（`_gateLayerUnified === true`）：
      - `if (!opts.resume) _sgRecordTrigger(addr, strategy.id, nowTs)`；
      - `gl = (opts.resume && opts.resume.gateLayer) ? opts.resume.gateLayer : await _gateLayerEvaluate(addr, gateToken, faState, signalId, strategy, factorResults, { anchorMs:nowTs, firePriceBnb, strategyName:strategy.name, signalCreatedAt:nowTs, pointTypePolicy, fireFactors:factorResults, pointTypeInfo:_ptInfo })`；
      - `t189SbwBurst = gl.t189SbwBurst === true`；
      - `!gl.pass` → 若 `!opts.resume && gl.primary?.gate==='fp'` → `await _fpRetryOnReject(addr, strategy, signalId, {nowMs:nowTs, strategyName, firePriceBnb, signalCreatedAt:nowTs})`；返回失败 `gl.reason`（门层内部已写六段 metadata/终态/FA 投影；见 gate-layer/M3 spec）。
    - **旧四挂点**（Jev/混代）：
      - `if (!opts.resume)`：`_sgRecordTrigger(addr, strategy.id, nowTs)`；`factorGate = await _factorGateEvaluate(addr, gateToken, faState, signalId, {anchorMs:nowTs, firePriceBnb, strategyName, signalCreatedAt:nowTs, pointTypePolicy, fireFactors:factorResults})`；`!pass` → `_fpRetryOnReject` + 返回失败 `factorGate.reason`；
      - `actFront = await _actFrontGateEvaluate(addr, gateToken, faState, signalId, {anchorMs:nowTs, factorResults, pointTypePolicy})`；`!pass` 返回失败；
      - cheat：`actFront.skipCheat` → 合成 `{pass:true, info:{status:'skipped_by_act_front', path:actFront.info?.path??null, act:..., sbw:..., wash:..., version:..., levels:{stallBurstWave: actFront.info?.sbw==='burst'?1:null}}}` 并写 metadata（信 signalId）；否则 `_cheatGateEvaluateBinary(addr, gateToken, faState, signalId, strategy.signalGate, {anchorMs:nowTs, factorResults, pointTypePolicy})`；`t189SbwBurst = !!(info?.levels?.stallBurstWave === 1)`；`!pass` → 返回失败；`info.status !== 'skipped_by_act_front'` 写 metadata.cheatCheck；
      - `bpGate = await _bpGateEvaluate(addr, gateToken, faState, signalId, strategy.signalGate, {anchorMs:nowTs, firePriceBnb, strategyName, signalCreatedAt:nowTs, cheatBurst:_cheatBurstForBp(cheatGate.info), pointTypePolicy})`；`!pass` → 返回失败。
      - 慢分解日志：`_preFp4 + _fp4Dt + _chDt + _bpDt > 400ms` 打 `链路慢分解 …`。
      - **resume 语义差异**：旧链 `opts.resume` 仅跳过 `_sgRecordTrigger`/`_factorGateEvaluate`（FP）与落库/触发；`_actFrontGateEvaluate`、cheat、`_bpGateEvaluate` **仍会执行**（因子表/FA state 用续跑 tick 当刻）；统一门层则 `opts.resume.gateLayer` 直传（零二次取数，`__fpRetryTickInner` L1920-1939 已在重评时算完）。
14. **购买前检查（legacy）**：
    - `creatorAddress = token.creator_address || token.creatorAddress || null`；`currentRound = tokenPool.getCurrentRound(addr, chain)`；
    - `shouldPerformPreCheck = currentRound===0 ? !!preBuyCheckCondition.trim() : !!repeatBuyCheckCondition.trim()`；
    - `if (_tokenBlacklist.has(addr)) { preCheckPassed=false; blockReason = blacklist.get(addr).reason; }`。
    - `lastPairReturnRate = tokenPool.getLastPairReturnRate`；`faBirthMs = FA.getTokenState(addr)?.createdAtMs ?? null`；`narrativeCorpusLagSec=null`；`narrativeCallCondition` / `narrativeTriggerCondition`（非空 trim 字符串）。
    - **叙事直调**（仅 preCheckPassed）：
      - trigger 腿：`narrativeCallInfo = await _narrativeCaller.getRating(addr)`；日志 `叙事直调(触发腿,回放) | …`；**不评触发条件/不登记拉黑/不算 lag/不跑 P4b 与龙头**（`_test_backtest_trigger_leg` C1~C5）。
      - call 腿：若 `strategyEngine.evaluateCondition(narrativeCallCondition, factorResults)` 真 → `getRating(addr)` + 日志 `叙事评级直调(回放) | …`；`_shouldBlockOnNarrative(numericRating, precheckStage, factorResults.age ?? null)` 真 → `_narrativeBlockedTokens.add(addr)` + 日志 `叙事否决登记(回放) | …`；`narrativeCorpusLagSec = faBirthMs && narrativeCallInfo.corpusTs ? Math.round((faBirthMs - corpusTs)/1000) : null`；
      - **P4b 引擎层已知因子恒假短路**（`shouldPerformPreCheck && _preBuyCheckService`）：调 `_preBuyCheckService._evaluateKnownFalseTerm(condString, {...drawdownFromHighest, buyRound:currentRound+1, lastPairReturnRate:??0, narrativeRating, narrativeCorpusLagSec, earlyReturn:??null, gmgnUserPct:??null, ...mapGmgnRiskFactors(narrativeCallInfo.gmgnRisk), tweetAuthorType:??0, dataCollectionRound:??0, platform, ...routerGateFactors(_routerGateState.get(addr))}, ['narrativeLeaderHot','narrativeLeaderCount','narrativeLeaderMaxMultiple'])`；命中 → `preCheckPassed=false; blockReason = '已知因子恒假短路(引擎层): <term>'` + 日志。
      - **同叙事龙头检查**（`preCheckPassed && narrativeCallInfo.sourceTweetId`）：`_sameNarrativeLeaderService.check({tokenAddress, sourceTweetId, checkTimeSec: floor(nowTs/1000)})`；日志 `同叙事龙头检查(回放) | …`。
    - **performAllChecks**（`preCheckPassed && shouldPerformPreCheck && _preBuyCheckService`）：构造 `tokenInfo {address, symbol, name:_tokenMeta.get(addr)?.name || token.name || '', chain:'bsc', platform:tokenPlatform, launchAt:token.createdAt||null, innerPair:${addr}_${flap?'fl':'gang?'ga':'fo'}}`；`totalSupply = meta.totalSupply||0`，若 ≤0 且 `factorResults.fdv>0 && currentPrice>0` → `fdv/currentPrice`；options 含 `checkTime:floor(nowTs/1000), tokenBuyTime:token.buyTime||null, drawdownFromHighest, buyRound:currentRound+1, lastPairReturnRate:??0, narrativeRating:narrativeCallInfo?.numericRating ?? 9, narrativeCorpusLagSec, earlyReturn, gmgnUserPct, narrativeLeaderHot/Count/MaxMultiple (??0), ...mapGmgnRiskFactors(narrativeCallInfo?.gmgnRisk), tweetAuthorType:??0, dataCollectionRound:??0, totalSupply, platform:token.platform || factorResults.platform || null, ...routerGateFactors(state)`；结果 `preBuyCheckResult`；`earlyTradesRouterPct != null` → `updateRouterGateState` 回填 `_routerGateState`；`!canBuy` → warn + `preCheckPassed=false; blockReason=checkReason||'pre_buy_check_failed'`；`_permanentBlockCondition && preBuyCheckResult` → `_evaluatePermanentBlock` 命中 → `_tokenBlacklist.set(addr,{reason,timestamp:nowTs})`；若当时 preCheckPassed 仍真则置 false/blockReason；异常 catch → error log + `preCheckPassed=false; blockReason='购买前检查异常: …'`。
    - 否则若 `!shouldPerformPreCheck` → `preBuyCheckResult = {canBuy:true, checkReason:'跳过购买前检查'}`（⚠ 若 preCheckPassed 已因黑名单 false，也会覆盖 `preBuyCheckResult` 为 canBuy:true，但 preCheckPassed 仍 false；最终 metadata 的 preBuyCheckFactors 来自此对象）。
    - `!preCheckPassed`：若 signalId → `_bufferSignalUpdate(signalId, { metadata:{ tokenCreateTime, trendFactors, narrativeCall, narrativeLeaderCheck, preBuyCheckFactors:{...buildPreBuyCheckFactorValues(preBuyCheckResult||{}), permanentBlockTriggered:_tokenBlacklist.has(addr), permanentBlockCondition}, preBuyCheckResult:{canBuy:false, reason:blockReason}, execution_status:'failed' }, executed:false })`；返回失败 `预检查失败: <blockReason>`。
15. **GMGN 条件**（legacy；`String(strategy.gmgnCheckCondition||'').trim()` 非空）：构造 `gmgnCheckInfo = { ...GmgnRiskCheckService.evaluateFactors({...mapGmgnRiskFactors(narrativeCallInfo?.gmgnRisk), narrativeCategory:factorResults?.narrativeCategory ?? null, ...GmgnWalletStatsService.emptyFactors(), marketCap:factorResults?.marketCap ?? null, ...GmgnRiskCheckService.computeGmgnAttentionFactors(mapGmgnRiskFactors(...), factorResults?.buyWallets ?? 0, factorResults?.buyVolumeBnb ?? 0)}, condition), condition: gmgnCheckCondition }`；`!passed` → 日志 `GMGN 条件拒买(回放) | …`；若 signalId → `_bufferSignalUpdate(signalId,{metadata:{gmgnCheck:{...info, execution_status:'failed'}}, executed:false})`；返回失败 `GMGN 条件未过: <reason>`。
16. **通过后 metadata**：`if (signalId) _bufferSignalUpdate(signalId, { metadata:{ tokenCreateTime, trendFactors, narrativeCall, narrativeLeaderCheck, gmgnCheck: gmgnCheckInfo, preBuyCheckFactors: buildPreBuyCheckFactorValues(preBuyCheckResult), preBuyCheckResult:{canBuy:true, reason:preBuyCheckResult.checkReason||'passed'} } })`。
17. **执行**：`metadata = {signalId, loopCount:_loopCount, timestamp: signal.timestamp.toISOString(), factors: signal.factors||null}`；`buyAmt = _calculateBuyAmount(signal)`（仅日志用）；`result = await _executeBuy(signal, signalId, metadata, nowTs)`。
18. **成功副作用**（`result && result.success`）：
    - `tokenPool.markAsBought(token.token, token.chain, {buyPrice:latestPrice, buyTime:nowTs})`；
    - `tokenPool.recordStrategyExecution(addr, chain, strategy.id, nowTs)`；
    - token 状态 bought：buffer `addTokenStatusUpdate({experimentId,tokenAddress,status:'bought'})` 或 `dataService.updateTokenStatus`；
    - `faState = FA.getTokenState(addr)`；`FA.setBuyState(addr, {buyPriceBnb: faState?.currentPriceBnb || 0, buyPriceUsd: latestPrice, buyTime: nowTs, buySignalAt: nowTs})`（回测 fire==成交同 tick；`buyExecutedAt/buyExecutedPriceBnb` 不传）；
    - `FA.markBoughtByPointType(addr, signal?.metadata?.pointType?.type || null)`；
    - `FA.markEntryActivity(addr, opts.resume && Number.isFinite(opts.resume.signalRegisteredAt) ? opts.resume.signalRegisteredAt : nowTs)`；
    - `FA.markEntryWeakZhuang(addr, signal?.metadata?.pointType?.type === 'suspected_weak_zhuang')`；
    - `_premiseArmAtFill(addr, signal?.metadata?.pointType?.type || null, nowTs)`；
    - `if (strategy.buyPhase === 'repeat') FA.markRebought(addr)`；
    - burst 承接冷盘 arm：`_burstCooldown && t189SbwBurst` → `FA.armBurstCooldown(addr, nowTs, [])`；`_burstCooldown && !t189SbwBurst` → 日志 `⏭️ sbw 未确认 burst → 不 arm 承接冷盘 | …`；`_burstCooldown && signalId` → `_bufferSignalUpdate(signalId,{metadata:{burstCooldownArm:{armed:t189SbwBurst}}})`；
    - `_bufferSignalUpdate(signalId, {executed:true, metadata:{execution_status:'executed'}})`；`metrics.executedSignals++`；日志 `✅ 买入成功(回放) | …`；
    - **毕业补卖竞态**：`if (faState?.graduated || _graduatedTokens.has(addr)) { if (!_graduationSoldTokens.has(addr)) await _emitGraduationSell(token, {token: token.token, tsMs: nowTs, fundsBnb: faState?.lastFundsBnb ?? null}); }`；返回 `{success:true}`。
19. **失败**：`_bufferSignalUpdate(signalId, {executed:false, metadata:{execution_status:'failed', tradeResult:result}})`；返回 `{success:false, reason: result?.reason || result?.message || '交易执行失败'}`。

**finally**：`_perf.fireEval += …`；`_buyingTokens.delete(addr)`；`FA.clearBuyFire(addr)`（防残峰）。

**`_fpRetryTickBacktest`（L2977）**：包装 `gateToken` 同款 `_meta` 兜底；`_fpRetryTick(addr, gateToken, factors, tickTs, resume => { p = _evaluateBuyPath(token, factors, tick, tickTs, {resume})…; _inflightEvals.add })`，`fpCtx={anchorMs:tickTs}`（重评节拍/因子 as-of/门层锚全用 `tickNow`；`_test_backtest_block_clock` C4）。`opts.resume = {strategy, signalId, gateLayer?, signalRegisteredAt}`（由基类 `__fpRetryTickInner` 传入；重评通过续跑：跳过条件评估/T110/落行/触发记账/FP 门；signalId 直传原信号）。FP 状态机与资格门控见 core spec §10 与基类 L1885-1972（tickCheck expired 优先；expired 时清除并写 metadata `expired:true`；腿条件复评翻假 → `noteSkip` 不烧预算；`recordResult`；attempts/skips/exhausted 写 metadata.fpRetry）。

**`_evaluatePermanentBlock(preBuyCheckResult, condition)`（L4778）**：空/空白/null → `{blocked:false, reason:''}`；context 只收 `typeof value !== 'object' && !== 'function'` 的顶层键值；`AND/OR/NOT` 词边界大小写不敏感替换为 `&& || !`；编译 `new Function(...keys, 'return '+jsExpr+';')`；cacheKey=`jsExpr\0keys.join(',')`，模块级 FIFO 1000（满删最老）；执行失败/编译失败 catch → error log + `{blocked:false, reason:''}`（fail-open；`_test_permanent_block_cache` A 240 例全等、B fail-open、C 源码锁）。探针：`a AND b` `{a:1,b:2}`→blocked true/reason `永久阻断: a AND b`；`NOT loss` `{loss:false}`→true；`bad syntax (` → blocked false + 1 条 error 日志。

### 4.3 卖路径（`_evaluateSellPath` / `_evaluateSellPathAt` / `_emitSellSignal`）

#### 4.3.1 评估分流（L4048-4090）

- `_evaluateSellPath(token, factors, tick)` → `_evaluateSellPathAt(token, factors, tick.timestamp, tick)`。
- `_evaluateSellPathAt(token, factors, nowTs, tick=null)`：
  1. `token.status !== 'bought'` → `{success:false, reason:'非持有状态'}`；`_sellingTokens.has` → `{success:false, reason:'卖出执行中'}`。
  2. `strategy = strategyEngine.evaluate(factors, tokenAddress, nowTs, token, 'sell')`；无 → `_sellConfirmDebouncer.clear(tokenAddress)` + `{success:false, reason:'无触发卖出策略'}`。
  3. `fsf = _factorSellFilterEvaluate(token, strategy, factors, nowTs)`（基类 M3/M5：无配置且非检测腿早退 `{blocked:false,rule:null,info:null}`；检测腿恒进 `judgeSellGateLayer` 通过门；拦截时落 blocked SELL 信号行（fire-and-forget）并日志去重）。
     - `fsf.blocked` → `_sellConfirmDebouncer.clear(tokenAddress)`；`_startSellLegCooldown(token, strategy, nowTs)`（`strategy.cooldownSec != null` → `tokenPool.touchStrategyCooldown(token.token, token.chain, strategy.id, nowTs)`）；返回 `{success:false, reason:'因子卖出过滤拦截（<rule>）'}`。
  4. `sd = resolveSellLegDebounce(strategy, _sellDebounceTypeKey(factors, fsf, strategy))`（T263；非法 throw 不兜底；`_sellDebounceTypeKey`：腿无 `sellDebounceByType`→null；有→优先 `fsf.pointType.type` 字符串，否则 `classifySellPointType` 现分类）。
     - `sd.immediate` → `_sellConfirmDebouncer.clear(tokenAddress)` → `_emitSellSignal(token, strategy, factors, nowTs, tick, fsf, sellDebounceBypassTrace())`。
     - 否则 `_sellConfirmDebouncer.touch(tokenAddress, tick, sd.typeKey ? {...sd.params, typeKey:sd.typeKey} : sd.params)`；返回 `{success:false, reason:'卖出确认去抖中'}`。
  - 扫描/断流驱动路径 `tick=null`：确认窗腿 virtual `touch` 无 timestamp → no-op（不建 pending）；旁路腿立即卖（emit `tick=null`）；已 pending 的 tick 路径由 `advance` 推进。
- `_startSellLegCooldown`：无 `cooldownSec`（null/undefined）no-op；只写冷却钟不计次（`touchStrategyCooldown`）。
- `_onSellDebounceFire(tokenAddress, tick, fireTs, info=null)`：`factors = FA.buildFactorMap(addr, fireTs)`（null→return）；token bought 且非 buying；`p = _reconfirmAndSell(token, factors, fireTs, info).catch(error log)` 入 `_inflightEvals`。
- `_reconfirmAndSell(token, factors, nowTs, fireInfo)`：`_sellingTokens` 检查；`evaluate(...,'sell')` 无 → `{success:false, reason:'条件恢复，不卖'}`；`_factorSellFilterEvaluate` 拦截 → `_startSellLegCooldown` + 返回；`trace = fireInfo ? sellDebounceFireTrace(fireInfo, nowTs) : null`；`_emitSellSignal(token, strategy, factors, nowTs, null, fsf, trace)`。

#### 4.3.2 `_emitSellSignal(token, strategy, factors, nowTs, tick, sellGate=null, debounce=null)`（L4152）

1. `_sellingTokens.has(addr)` → `{success:false, reason:'卖出执行中'}`；add（try/finally delete）。
2. 日志 `SellEval`（`触发卖出策略(回放): <name>` + 非 tick 时标 `（去抖确认后）` + `profitPercent=…%`）。
3. `latestPrice = factors.currentPrice || 0`；`!(latestPrice > 0)` → 返回失败 `'无有效价格'`。
4. `holding = _getHolding(addr)`；`buyPrice = holding?.averagePurchasePrice || token.buyPrice || null`。
5. **卡牌 sizing**：默认 `sellPct=1, cardTrade=null`；若 `_cardsEnabled && strategy.cards != null`：`tokenCards = _tokenCards.get(addr) || 0`；若 >0：`soldN = strategy.cards === 'all' ? tokenCards : Math.min(strategy.cards, tokenCards)`；`sellPct = soldN >= tokenCards ? 1 : soldN/tokenCards`；`cardTrade = {cards:soldN, before:tokenCards, after:tokenCards-soldN}`。机制关/腿无 cards/无卡 → `sellPct=1`（全清）。
6. `signal = { action:'sell', symbol, tokenAddress, chain: token.chain||'bsc', price:latestPrice, confidence:80, reason:strategy.name, strategyId:strategy.id, strategyName:strategy.name, buyPrice, profitPercent: buyPrice && latestPrice ? (latestPrice-buyPrice)/buyPrice*100 : null, holdDuration: token.buyTime ? (nowTs - token.buyTime)/1000 : null, sellPercentage: sellPct, cardTrade, factors:{trendFactors: buildFactorValuesForTimeSeries(factors)}, timestamp:new Date(nowTs) }`。
7. 落 signal（TradeSignal signalType 'SELL'，metadata 键：`price, strategyId, strategyName, buyPrice, profitPercent, holdDuration, ...signal.factors(trendFactors), ...(isStallSellLeg(strategy) ? {stallClose: stallTriggerContext(factors,strategy)} : {}), ...(sellGate?.gateLayer ? {sellPointType: sellGate.pointType, sellGateLayer: sellGate.gateLayer} : {}), ...(debounce ? {sellDebounce: debounce} : {})`；createdAt=signal.timestamp）；buffer 或 save；`metrics.totalSignals++`；保存失败 catch → error log + 返回失败（终止，未执行）。
8. `metadata = {signalId, loopCount:_loopCount, timestamp: signal.timestamp.toISOString()}`；`result = await _executeSell(signal, signalId, metadata, nowTs)`。
9. **成功副作用**：
   - `tokenPool.recordStrategyExecution(token.token, token.chain, strategy.id, nowTs)`；
   - `_sellConfirmDebouncer.clear(addr)`；
   - 若 `EP.isPremiseFailLeg(strategy)` → `_revertPremiseRound(token, nowTs)`（撤回最近 completed pair + FA `revertEntryAnchors`）；
   - `_exitKind = classifyExitKind(strategy)`；`FA.markLastExitKind(addr, _exitKind, nowTs)`；若 `_exitKind==='stall'`：`_wzHit = !!(sellGate?.gateLayer?.rows 含 {id:'weak_zhuang',hit:true})` → `FA.markLastExitWeakZhuang(addr, _wzHit)`；
   - **累亏闩锁记账**：`_pct = Number(signal.profitPercent)`；非有限且 `latestPrice>0 && token.buyPrice>0` → 现算 `(latestPrice-token.buyPrice)/token.buyPrice*100`；有限则 `_pct *= (signal.sellPercentage ?? 1)`；`_cum = (_cumLossTotals.get(addr)||0) + _pct`；写回；若 `_cumLossLockPct != null && _cum <= _cumLossLockPct` → 日志 `cumLossLock`（禁买；实际禁买由 `_runBuyEvaluation` 早退门生效）；
   - `strategy.lockTokenAfterSell` → `_tokenLocks.add(addr)` + 日志 `stopLossLock`；
   - `_bufferSignalUpdate(signalId, {executed:true, metadata:{execution_status:'executed'}})`；`metrics.executedSignals++`；返回 `{success:true}`。
10. 失败：`_bufferSignalUpdate(signalId,{executed:false,metadata:{execution_status:'failed',tradeResult:result}})`；返回 `{success:false, reason: result?.reason || result?.message || '卖出执行失败'}`。

探针实测（`_emitSellSignal` 桩，cards=2/5 卡、nowTs=5000、token.buyTime=1000、factors.currentPrice=0.75/profitPercent=50）：`sellPercentage=0.4`；`cardTrade={cards:2,before:5,after:3}`；signal.metadata `price:0.75, strategyId:'sell_1_1', strategyName:'卖A', buyPrice:0.5, profitPercent:50, holdDuration:4, trendFactors:{~全量因子序列化键}, sellPointType:{type:'mid_cap'}, sellGateLayer:{rows:[]}, sellDebounce:{mode:'window',debounceMs:8000,minTicks:5,maxWaitMs:60000,waitMs:8000,ticks:6}`；`created_at: '1970-01-01T00:00:05.000Z'`；成功更新 `[signalId, {executed:true,metadata:{execution_status:'executed'}}]`。⚠ `signal.holdDuration` 用 `token.buyTime` 计算，不是 factors.holdDuration（探针 factors.holdDuration=10 → signal 4）。

### 4.4 硬出口 / 止损 / 断流 / burst / 前提 / 毕业 / 强平 汇总

| 出口 | 触发位置/频率 | 判定（M3/M5 归属实现，回测锁挂点/参数） | strategy 形状（均 action sell/sellPercentage 1/cards 'all'/bypass true/priority 0） | 留痕 |
|---|---|---|---|---|
| 首块清仓 `firstBlockExit` | tick 持仓路径第 1（premise 后） | 基类 `_firstBlockExitHit(addr,factors)`：`_sellHardExitsEnabled!==false`；`factors.boughtByPointType==='market_maker_regular_pit'`；`FA.getFirstBlockBuyerExit(addr)` 命中；T361 下跌趋势门（`fallLegSec>=minLegSec ∧ fallLegDepthPct>=minDepthPct ∧ chg3Pct<maxChg3Pct`，缺键/非有限=不满足→清锁存返回 null） | id `firstBlockExit`, name `首块买入钱包清仓离场` | `_emitFirstBlockExitSell` 日志 `FirstBlockExit`；无 sellGate/sellDebounce 段 |
| 无新买盘 `noBuyExit` | 第 2 | 基类 `_noBuyExitHit`：`_sellHardExitsEnabled!==false`；`isMarketMakerBuyType(factors.boughtByPointType)`；nowMs finite；premise 未确认跳过；`getPostFillBuyStats` anchorMs finite；`elapsedMs = nowMs-anchorMs ∈ [minWaitMs,windowMs]`；`cumBuyBnb < maxBuyBnb`（常量 `MM_NO_BUY_EXIT` 5000/8000/0.02） | id `noBuyExit`, name `做市币无新买盘离场(<desc>)` | 日志 `NoBuyExit` |
| 早期砸盘无承接 `slamNoCoverExit` | 第 3 | 基类 `_slamNoCoverExitHit`：开关；`SLAM_NO_COVER_TYPES` 含 `factors.boughtByPointType`；`tokenAgeSec <= SLAM_NO_COVER.maxTokenAgeSec`（30s）；`FA.getSlamNoCoverExit(addr, nowMs)` | id `slamNoCoverExit`, name `早期做市单块砸盘无承接离场(<desc>)` | 日志 `SlamNoCoverExit` |
| 成交后对倒洗盘 `postFillWashExit` | 第 4 | 基类 `_postFillWashExitHit`：开关；做市系 6 类型；premise 未确认跳过；`getPostFillWashStats.pairCountDelta >= POST_FILL_WASH_EXIT.minPairs(3)`；`buyPriceBnb/currentPriceBnb >0 && finite`；`profitPercent finite && < maxProfitPct(5)` | id `postFillWashExit`, name `做市币对倒洗盘离场(…)` | 日志 `PostFillWashExit` |
| 早期原数对倒波 `postFillRtWaveExit` | 第 5（**用 tickNow**） | 基类 `_postFillRtWaveExitHit(addr,factors,nowMs)`：开关；做市系 6 类型；premise 未确认跳过；`nowMs` finite；`getPostFillRtWaveStats(addr,'default',nowMs).rtWaveMax >= minCount(4)`；价格 >0 finite；`profitPercent < maxProfitPct(5)` | id `postFillRtWaveExit`, name `做市币早期原数对倒离场(…)` | 日志 `PostFillRtWaveExit`；`nowTs=tickNow` |
| 引擎止损双腿 | 第 6（tick 路径）；另有周期扫描 | `_stopLossHit(factors)`：`_stopLossEnabled=false`→null；价格臂先判 `priceStopPct != null && finite(profit) && profit <= priceStopPct` → `{kind:'price',profitPercent}`；时间臂 `timeStopSec != null && finite(realHoldDuration) && realHoldDuration > timeStopSec && finite(profit) && profit <= 0` → `{kind:'time',profitPercent,holdDuration}`（时间 **严格大于**，利润 **≤0**）；双命中 price 优先（`_test_stop_loss_rules` E1）。探针：pricePct=-30, time=600：(-30,1)→price；(-29.99,2000)→time；(0,600)→null；(0,600.1)→time；(-31,601)→price；NaN→null | price: id `stopLossPrice`, name `止损-价格跌破成本线(-30%)`；time: id `stopLossTime`, name `止损-持有超时仍亏损(Nmin)`；全清；tick 路径 tick 透传 | 日志 `StopLoss`；`_emitSellSignal` 无 gate/无 debounce 段 |
| 持仓止损扫描 | 每 tick 尾部节流 | `_stopLossEnabled && _stopLossScanMs != null && (last===null || tickTs-last >= scanMs)` → `_lastStopLossScanTs=tickTs`；遍历 `_getAllHoldings()`：跳过出售/买入中/非 bought；`buildFactorMap(addr, tickTs)`；仅 `_stopLossHit`（不跑策略腿）；`_emitStopLossSell(..., nowTs, null)` | 同上 | 日志；虚拟时钟 nowTs（E3 实测 `buildFactorMap` 收到 98765） |
| 策略卖腿（含条件执行损耗） | 第 7 tick；另有断流/burst/premise 扫描 | `_evaluateSellPathAt`（§4.3） | 腿定义（策略包） | `sellPointType/sellGateLayer/sellDebounce/stallClose` 见 §4.3 |
| stall 断流卖腿驱动 | 每 tick 前追赶 + 收尾 320s 追赶（1s 虚拟节流） | `_scanStalledSellLegs(tickTs)`：无启用 return；遍历持仓：跳过出售/买入中/非 bought；`st = FA.getTokenState(addr)`；`waterAt = st ? (st.lastSubstantialTickAt ?? st.lastTickAt) : null`；null skip；`tickTs - waterAt <= preScanMs`（`preScanMs=_stalledScanAfterSec*1000`，**严格大于才扫**）skip；`factors=buildFactorMap(addr,tickTs)`；`await _evaluateSellPathAt(token, factors, tickTs)`（tick=null） | 由策略包 stall 腿触发（签名含 `idleSecSinceLastSubstantialTick`） | 走正常卖链；`sellDebounce` 留痕（旁路/确认窗） |
| burst 承接冷盘 | 每 tick 尾部 1s 节流 | `_scanBurstCooldown(nowTs)`：`_burstCooldown` 必须非 null；遍历持仓（跳过出售/买入中/非 bought）：`view = FA.getBurstCooldownView(addr, cfg)`；null skip；`verdict = evaluateBurstCooldown(view, nowTs, cfg)`（M3 纯函数；动作 `release`→`FA.clearBurstCooldown(addr)`）；否则 `factors=buildFactorMap(addr,nowTs)`；`_emitBurstCooldownSell` | id `burstCooldown`, name `burst承接冷盘(<批描述>)` + `burstCooldownInfo:{...verdict.info, reason:verdict.reason}`；全清 bypass | 日志 `BurstCooldown`；无 gate/debounce 段 |
| 前提确认/失效 | tick 持仓路径顶部 + 1s 时限扫描 | `_premiseObserve` / `_premiseConfirmGate`（基类）；`_scanPremiseExit(nowTs)`：`_premiseEnabled` 且 `_premiseFailExitActive!==false`（包内无 premiseFailExit 腿早退）；遍历持仓仅「`p && !p.confirmed`」；`buildFactorMap(addr, nowMs)`；`verdict`：`due` → `_premiseEvaluateSellPath(token,factors,nowMs)`（回测=`_evaluateSellPathAt(token,factors,nowMs)` tick=null，走正常卖腿 `entryPremiseFailed == 1` 经卖点类型/过滤门）；`holds` → `_premiseConfirmGate` → 若 `due` 再 `buildFactorMap` 后 evaluateSellPath | 因子卖腿（策略包 `premiseFailExit`）；非合成硬出口 | 前提离场成功走普通卖腿成功分支：`EP.isPremiseFailLeg` → `_revertPremiseRound` 撤回回合+复位锚 |
| 毕业事件全清 | 每 tick 尾部 + 收尾 drain + 买入成功补卖 | §3.5 | id `graduationSell`, name `毕业事件全清`；bypass | 日志 `Graduation`/`SellEval`；无 gate/debounce 段 |
| 回放结束强平 | 收尾 | `_forceSellAllRemaining()`：无持仓 return；`lastTs = last tick.timestamp || Date.now()`；逐持仓：`factors=buildFactorMap(addr,lastTs)`；`price=factors?.currentPrice||0`；`!(price>0)` → warn `强平跳过（无价格）| …` continue；构造 flat signal（见 §5.1）；创建 TradeSignal（metadata 仅 `{price, reason, strategyId:'force_sell', strategyName:'回放结束强平', ...trendFactors}`）；保存失败 error log + continue；`_executeSell(signal, signalId, {signalId, timestamp: signal.timestamp.toISOString()}, lastTs)`；成功 `_bufferSignalUpdate(signalId,{executed:true,metadata:{execution_status:'executed'}})` + `metrics.executedSignals++` | strategyId `force_sell`, strategyName `回放结束强平`, sellPercentage 1, buyPrice/holding averagePurchasePrice||token.buyPrice, profitPercent 同步算, holdDuration `token.buyTime ? (lastTs-token.buyTime)/1000 : null` | **不**调用 recordStrategyExecution/markLastExitKind/累计亏损/lockToken；但 `_executeSell` 内部走 PM/交易对/状态 sold/清 buyState/卡账本删卡 |

> 硬出口均不过卖确认窗/卖出过滤门（`sellGate=null, debounce=null`）；除 `postFillRtWaveExit` 用 `tickNow` 外，tick 路径卖信号 nowTs 均为整秒 `tickTs`。卖腿优先级顺序由 StrategyEngine 按 priority 排序决定；回测主循环挂点序即上表嵌套序。

### 4.5 收尾、stop 语义与重入保护

- **收尾 drain** 见 §4.1；`_forceSellAllRemaining` 在毕业尾部 drain 之后、尾部 flush 之前。
- **`stop()`（L2785）**：
  - `if (_finalStatusSet)` → 仅 `this._isStopped=true; this._status=EngineStatus.STOPPED;` 日志 `回放已终态，停机信号仅置本地标志`；**不改 DB、不写快照、不 flush**。
  - 否则（回放进行中收到 SIGTERM/SIGINT）：① `_writeBufferEnabled && pendingCount>0` → `await _writeBuffer.flush(expId)`（失败上抛 fail-loud，由信号处理器留痕退出）；② 逐 `_tokenMeta.keys()` `FA.clearNarrativeFactors`；③ `_buySignalThrottle.clear()`；④ `await super.stop()`：基类 `if (_isStopped) return`；置本地 stopped；日志 `引擎停止`；`await _createPortfolioSnapshot()`（**无参调用 → override 用 `new Date(Date.now())` 真实时刻**；且 buffer enabled 时入队后**不再 flush**——pending 快照在进程退出前不落库，§12）；`await _updateExperimentStatus('stopped')`（写 status/updated_at/stopped_at）。
- 重入保护：`_buyingTokens`/`_sellingTokens` 在 try/finally add/delete；`_inflightEvals` drain；`_finalStatusSet` 保护终态。
- 信号处理器（run-engine.js 2026-10-11 修复）：必须在 `initialize/start` 之前注册（回放数小时期间 SIGTERM 可停）；`main.js` 对回测**不注册**优雅处理（backtest 分支不 setupGracefulShutdown），只 run-engine.js 注册——跑批器用 `node main.js start-experiment`（见 §10），故 main.js 路径中途 SIGTERM 走默认硬杀（记录为已知差异/OPEN-QUESTION §12）。

### 4.6 主循环顺序敏感点与事故反证（对拍必须复现的坑）

1. **链上真序 vs id 序**：凑凑 0x8ea2…7777 案（id 3412243 未来峰行排在 id 3412246 卖出行前 → 前视触发 -35% 回撤全清）；`compareByChainOrder` 固定 `(block_number, log_index, id)`；`_test_backtest_chain_order` B 段逐值断言 `id 序=3412232,3412246,3412243,3412245,3412248`。
2. **tick 瞬态时间字段缺失**：`_ticks` 对象只有 `timestamp` 无 `block_time`；TPA 钱包索引按 `block_time` 取时间会全空（T264/T266 事故）→ `ensureTicksBlockTime` 必在 `setWalletTicksIndex` 前；`memPullTicksFromIndex` 内部补 `block_time`；门层 as-of 用 `vt ?? timestamp`（T148c）。
3. **块时钟**：`annotate` 必须在 per-token 索引前（索引行共享同一批对象）；`tickNow` 只用于买侧/FP/门层 as-of/touch；卖确认窗 `advance` 恒整秒 `tickTs`；收尾 `advance(lastTickTs + _maxSellDebounceMs + 1)`（B4 实测 sellAdv=[ts1..ts5, S+1000+1]）；`_evaluateBuyPath` 的 `markBuyFire`/signal `created_at` 用 `fireTs`（TickDebouncer 到期时刻，§8 core spec B1/B2/B3）。
4. **stall 追赶摆位**：在 `_advanceDebouncer` 之前（T246 GLEAF）；断流期逐虚拟秒扫描（`while (scanTs + 1000 <= tickTs)`）；收尾追赶 horizon `(45+90+180)*1000+5000=320000`。
5. **prune + 复流重锚**：prune 在 30s 快照桶、虚拟时钟节流、保护集四源；复流首 tick 用 meta 权威锚重注册（不走 `_registerToken`）防 age 归零回买窗；`pruneStaleTokens` 失败 fail-open 只 ERROR 日志（注意：跑批完整性检查 `[ERROR]` 会把该日志算失败——与 live 一致但跑批时若真发生则整批 FAIL）。
6. **毕业事件消费点填充 `_graduatedTokens`**：装载即填=前视（74444a0c：14s 后才毕业的票被提前补卖）；消费点才填。
7. **风控挂点先于策略腿**：止损优先级高于策略腿（`_test_stop_loss_rules` D/E4）；硬出口嵌套顺序见 §4.1（firstBlock→noBuy→slam→postFillWash→postFillRtWave→stopLoss→策略腿）；每个硬出口命中即停（不评估后续）。
8. **子集因子表与全量表**：触发判断用子集，触发后必须补建全量表供 T110/门层/分类/metadata（C4）；`status==='bought'` 即使有 trigger keys 也走全量（C3）；cheap 预筛异常必须保守 `true`（C7）。
9. **事件循环让出**：每 tick 顶部 `_replayYield.tick()`（先于任何 continue）；T253 事故根因=纯微任务链饿死挂起写库 fetch；观测 `事件循环让出=N次(最长占用Xms)`；决策中性。
10. **PointType 盖章时机**：`_ptInfo` 在 signal 落库前求出；内存 `signal.metadata` 必须同步盖章（否则 `markBoughtByPointType` 恒 null，bt-v323/324 Δ=0 事故）；normal 不落库时 signalId=null 仅内存盖章。
11. **买入成功补毕业卖**：三挂点（事件消费/买入成功/回放结束强平）缺一不可；`_graduationSoldTokens` 幂等后置到成功。
12. **写缓冲 flush**：段边界（每 5000 tick）fire-and-forget 带 catch；收尾/停机 await flush；`_bufferSignalUpdate` 在 buffer 关闭时空操作（§5.3）。

---

## 5. 执行模拟、输出行写点、写缓冲与统计

### 5.1 虚拟成交模拟（`_calculateBuyAmount` / `_executeBuy` / `_executeSell` / `executeTrade` + PortfolioManager）

#### 5.1.1 买入金额（L4489）

```js
_calculateBuyAmount(signal):
  quota = _pointTypeCardQuotaFor(signal)         // {type, ratio, configured}
  if (_cardsEnabled):
      cards = signal.cards != null ? signal.cards : 1
      amt = quota.ratio === 1
              ? new Decimal(_perCardBNB).mul(cards).toNumber()
              : new Decimal(_perCardBNB).mul(cards).mul(quota.ratio).toNumber()
      return currentBalance >= amt ? amt : 0      // 现金不足=买失败，不降张
  if (quota.ratio !== 1):
      amt = new Decimal(_tradeAmount).mul(quota.ratio).toNumber()
      return currentBalance >= amt ? amt : 0
  return currentBalance < _tradeAmount ? 0 : _tradeAmount
```
- `_pointTypeCardQuotaFor(signal)`（基类 L2643）：`type = signal?.metadata?.pointType?.type ?? null`；无 type / 无 `_pointTypeCardQuota` / 该 type 未配置 → `{type: type||null, ratio:1, configured:false}`；配置 → `{type, ratio, configured:true}`（ratio 为 (0,1] 数值；只缩买额，不改卡账本张数）。
- `get currentBalance`（L4513）：`_portfolioManager.getPortfolio(_portfolioId)` 的 `cashBalance`；number 直接返回，否则 `.toNumber()`；异常/无 portfolio 返回 `initialBalance`。
- 探针实测（`_calculateBuyAmount`）：`cards=true, perCard=0.05, bal=100, cards=4` → `0.2`；同 +quota 0.5 → `0.1`；`bal=0.2`（恰等）→ `0.2`；`bal=0.199999` → `0`；非卡 `tradeAmount=0.1, bal=0.1` → `0.1`；+quota 0.5 `bal=0.05` → `0.05`，`bal=0.0499` → `0`。
- 注意 `currentBalance` 与金额检查**不含交易费**（§5.1.3）：`balance ∈ [amt, amt*1.005)` 时 `_calculateBuyAmount` 通过但 PM `Insufficient cash balance` 失败（探针：balance=0.1, amt=0.1 → PM 报 `Required: 0.1005, Available: 0.1`；`metrics` totalTrades=1/successful=0/failed=1；无 trade 行落库）。

#### 5.1.2 `_executeBuy`（L4314）

1. `amountInBNB = _calculateBuyAmount(signal)`；`<=0` → `{success:false, reason:'余额不足或计算金额为0'}`。
2. 卡账本：`_cardsEnabled` 时 `cardsN = signal.cards != null ? signal.cards : 1`；`before = _tokenCards.get(addr)||0`；`cardTrade = {cards:cardsN, before, after:before+cardsN}`（成功后写 Map）。
3. `price = signal.price || 0`；`tokenAmount = price > 0 ? new Decimal(amountInBNB).div(price).toNumber() : 0`（⚠ `signal.price`=`factors.currentPrice`（USD 域）；买/卖两侧同域，金额比值抵消；**非 BNB 域除法**——Rust 必须逐位复刻此表达式与 `Decimal` 除法/`toNumber`）。
4. `_ptQuota = _pointTypeCardQuotaFor(signal)`；`result = await executeTrade({ tokenAddress, symbol, direction:'buy', amount:tokenAmount, price, signalId, metadata: { ...metadata, timestamp: timestamp!==null ? new Date(timestamp).toISOString() : undefined, ...(_ptQuota.configured ? {pointTypeCardQuota:{type, ratio, legCards: signal.cards != null ? signal.cards : 1}} : {}), ...(cardTrade ? {cardTrade} : {}) } })`。
5. `metrics.totalTrades++`；成功：`successfulTrades++`；`cardTrade` → `_tokenCards.set(addr, cardTrade.after)`；`_roundLedger.set(addr, {buyUsd: amountInBNB, sellUsdGross: 0, buyTime: timestamp !== null ? timestamp : Date.now(), legCount: 0})`；失败：`failedTrades++` + error log `买入失败(回放) | <symbol> reason=<…>`；异常 catch：`totalTrades++ failedTrades++` + error log `异常(回放) | <msg>`；返回 `result || {success:false, reason:'executeTrade 返回空值'}`。

#### 5.1.3 `executeTrade` 与 PortfolioManager（L4650 + PM L660）

- `portfolio = _portfolioManager.getPortfolio(_portfolioId)`；无 → throw `投资组合不存在`（_executeBuy catch 成 failure）。
- `position = portfolio.positions.get(tokenAddress.toLowerCase())`；`currentPrice = tradeRequest.price || (position ? position.currentPrice : 0)`；`isBuy = direction.toLowerCase()==='buy'`；`tokenAmount = parseFloat(String(amount))`；`price = parseFloat(currentPrice)`；`inputAmount = isBuy ? tokenAmount*price : tokenAmount`；`outputAmount = isBuy ? tokenAmount : tokenAmount*price`。
- 构造 `Trade`（`src/trading-engine/entities/Trade.js`）：`experimentId, signalId, tokenAddress, tokenSymbol, direction lower, inputCurrency(isBuy?'BNB':symbol), outputCurrency(isBuy?symbol:'BNB'), inputAmount:String(inputAmount), outputAmount:String(outputAmount), unitPrice:String(price), txHash:null, metadata`（**不传 chain → Trade 默认 `'bsc'`；不传 createdAt → Trade 构造回退 `metadata?.timestamp`**；`tradeStatus` 默认 `'pending'`，`success=false`，`isVirtualTrade` 默认 true）。
- 调 PM：`_portfolioManager.executeTrade(_portfolioId, tokenAddress, directionLower, tradeRequest.amount（Decimal 或 number）, currentPrice)`——**第 6 参 tradingFee 省略 → 默认 `0.005`**。PM 内部：
  - `tradeAmount = new Decimal(amount)`；`tradePrice = new Decimal(price)`；`tradeValue = tradeAmount.mul(tradePrice)`；`feeAmount = tradeValue.mul(tradingFee)`；`totalCost = buy ? tradeValue.add(feeAmount) : tradeValue.sub(feeAmount)`。
  - **buy**：`cashBalance < totalCost` → throw `Insufficient cash balance. Required: <totalCost>, Available: <cash>`；`cashBalance -= totalCost`；已有仓位：`totalAmount = old.amount.add(tradeAmount)`；`totalCostNew = old.amount.mul(old.averagePrice).add(tradeValue)`；`newAveragePrice = totalCostNew.div(totalAmount)`；`amount=totalAmount; averagePrice=newAveragePrice; currentPrice=tradePrice; totalBuyValue+=tradeValue; totalBuyAmount+=tradeAmount`；新仓：`{tokenAddress:lower, tokenSymbol: getTokenSymbol(addr)（targetTokens 匹配否则 addr.slice(0,8)+'...'）, blockchain:'bsc', amount, averagePrice:tradePrice, currentPrice:tradePrice, value:tradeValue, winRate:0, trades:1, initialAmount:Decimal(0), initialValue:Decimal(0), totalBuyValue:tradeValue, totalBuyAmount:tradeAmount, pnl:null, lastUpdated:Date.now()}`。
  - **sell**：`currentAmount = pos?.amount ?? Decimal(0)`；`currentAmount.lt(tradeAmount)` → throw `Insufficient token balance. Required: <tradeAmount>, Available: <currentAmount>`；`cashBalance += totalCost`；`remaining = currentAmount - tradeAmount`；`remaining.eq(0)` → `positions.delete`；否则 `pos.amount = remaining; pos.trades += 1; lastUpdated = Date.now()`（**不更新 `currentPrice`**）。
  - `await updatePositionsValue(portfolioId)`：`totalValue = cashBalance + Σ pos.amount.mul(pos.currentPrice)`（`priceData` 不传；**回测从不以行情更新 position.currentPrice → 中间快照持仓按最近买入价估值，非盯市**）。
  - `recordTrade` 内部记录（portfolio.trades push，不落库）。
- PM 异常被 `executeTrade` catch：error log `PM 交易异常(回放) | <symbol> <dir> <msg>`；`trade.markAsFailed(msg)`；返回 `{success:false, message:msg, reason:msg, error:msg}`（**失败 trade 不落库**）。`result` 为空 → `{success:false, message/reason:'PortfolioManager.executeTrade 返回空值'}`。
- PM 成功：`trade.markAsSuccess()`（设 `tradeStatus='success', success=true`，且 **`if (!this.executedAt) this.executedAt = new Date()` = 真实墙钟**）；落库走 `_writeBufferEnabled && _writeBuffer ? addTradeInsert(trade.toDatabaseFormat()) : await trade.save()`；返回 `{success:true, tradeId: trade.id, trade, portfolio: result.portfolio}`。
- **探针实测（真实 PortfolioManager + 缓冲）**：
  - 初始 100；买 price=0.5，amountInBNB=0.1 → `tokenAmount=0.2`；trade 行：`input_amount:"0.1", output_amount:"0.2", unit_price:"0.5", created_at:"1970-01-01T00:00:02.000Z", executed_at:<真实运行时刻>, metadata:{signalId:"sig1",loopCount:1,timestamp:"1970-01-01T00:00:02.000Z"}`；PM：`cash=99.8995`（100−0.1−0.0005 费），`pos=[['0xt','0.2']]`，`totalValue=99.9995`（现金+0.2×0.5）。
  - 部分卖 50% @price=0.25：amountToSell=0.1；trade：`input_amount:"0.1", output_amount:"0.025", unit_price:"0.25", metadata:{signalId:"sig2",timestamp:ISO,buyPrice:0.5,profitPercent:-50,holdDuration:5,sellPercentage:0.5}`；PM：`cash=99.924375`（+0.025−0.000125 费），`pos=[['0xt','0.1']]`，`totalValue=99.974375`（余仓仍按 0.5 估值，非 0.25）。
  - 余仓全清 @0.25：`cash=99.94925`（+0.025−0.000125），positions=0，`totalValue=99.94925`；`addCompletedPair(0xt, bsc, {buyTime:1000, sellTime:12000, returnRate:-50, pnl:-0.05})`；`markAsSold`；`clearBuyState`。（注意 round ledger 的 pnl/returnRate 不含两笔费用；费用只体现在 PM 现金。）
- **精度要求**：所有 PM 运算用 `decimal.js` 默认精度（20 位有效数字）；BacktestEngine `_executeSell` 保持 `amountToSell` 为 Decimal 实例传给 PM（不经 Number 往返——E5d 精度修复，见代码注释）；Rust 统一用 `richer-core::decimal` 且不得用 f64 代替现金/持仓/费用算术。

#### 5.1.4 `_executeSell`（L4377）

1. `holding = _getHolding(addr)`；`!holding || holding.amount <= 0` → `{success:false, reason:'无持仓'}`（`holding.amount` 是 Decimal，`<=` 走 valueOf/toString 数值比较）。
2. `sellPct = (typeof signal.sellPercentage === 'number' && signal.sellPercentage > 0 && signal.sellPercentage <= 1) ? signal.sellPercentage : 1`（非法/缺省→1 全清）。
3. `qtyBefore = Number(holding.amount)`（仅诊断变量，未使用后续）；`amountToSell = new Decimal(holding.amount).mul(sellPct)`；`price = signal.price || 0`。
4. `result = await executeTrade({ tokenAddress, symbol, direction:'sell', amount: amountToSell, price, signalId, metadata: { ...metadata, timestamp: timestamp!==null ? new Date(timestamp).toISOString() : undefined, buyPrice: signal.buyPrice, profitPercent: signal.profitPercent, holdDuration: signal.holdDuration, sellPercentage: sellPct, ...(signal.cardTrade ? {cardTrade: signal.cardTrade} : {}) } })`。
5. `metrics.totalTrades++`；成功：`successfulTrades++`；`qtySold = amountToSell`；`legProceedsUsd = price > 0 ? new Decimal(qtySold).mul(price).toNumber() : 0`；`fullyClosed = Number(_getHolding(addr)?.amount ?? 0) <= 0`（PM 部分卖原地改写 holding.amount → 余仓值）；卡账本：`signal.cardTrade` 时 after>0 set / after<=0 delete；无 cardTrade 且 `fullyClosed` → delete；否则部分卖不动卡数。
6. 轮账本：`ledger = _roundLedger.get(addr) || {buyUsd:0, sellUsdGross:0, buyTime:Date.now(), legCount:0}`；`ledger.sellUsdGross = new Decimal(ledger.sellUsdGross).plus(legProceedsUsd).toNumber()`；`ledger.legCount = (ledger.legCount||0)+1`；`token = _tokenPool.getToken(addr, signal.chain||'bsc')`。
   - `fullyClosed`：若 `token && token.buyTime`：`sellTime = timestamp!==null ? timestamp : Date.now()`；`returnRate = ledger.buyUsd > 0 ? (ledger.sellUsdGross - ledger.buyUsd)/ledger.buyUsd*100 : 0`；`_tokenPool.addCompletedPair(addr, chain, {buyTime: token.buyTime, sellTime, returnRate, pnl: new Decimal(ledger.sellUsdGross).minus(ledger.buyUsd).toNumber()})`；日志 `已完成交易对(回放，全清 N 腿归并) | <symbol> returnRate=…%`；`_roundLedger.delete(addr)`；`_tokenPool.markAsSold(addr, chain)`；状态 sold buffer/direct；`FA.clearBuyState(addr, 'default')`。
   - 部分卖：`_roundLedger.set(addr, ledger)`；日志 `部分卖出(回放) <pct>0% | <symbol> 腿所得=<proceeds> 余仓=<amt> [余卡=<after>]`。
7. 失败：`failedTrades++` + error log `卖出失败(回放) | <symbol> reason=<…>`；catch：`totalTrades++ failedTrades++` + error log `异常(回放) | <symbol> <msg>`；返回 result / failure。

### 5.2 输出表行写点与精确形状

回测写库集合：`strategy_signals`、`trades`、`experiment_tokens`（INSERT + 状态 UPDATE）、`portfolio_snapshots`、`experiments`（status/config.strategyResolved/stats）；**不写** `experiment_time_series_data`、`narrative_analysis_rounds`、`token_position_analyses`、`cheat_detection`/`buy_point_analyses`（门链服务 persist:false 隔离）、`token_profiles`（TPA 只读/缓存）、`wss_*`。**仓库不存在「周统计」表或写入点**——BacktestEngine 只写 `experiments.stats`（§5.4）+ `portfolio_snapshots`（§5.2.4）；若任务中的「周统计」指其它派生统计，需 Lead 明确（§12-21）。

#### 5.2.1 `strategy_signals`

- **BUY INSERT**（TradeSignal.toDatabaseFormat 精确键）：`id`（uuidv4）、`experiment_id`、`token_address`、`token_symbol`（`token.symbol`）、`chain`、`signal_type:'BUY'`、`action:'buy'`、`confidence:80`、`reason: strategy.name`、`metadata`（见下）、`gmgn_security_raw_data:null`、`gmgn_token_info_raw_data:null`、`executed:false`、`created_at: signal.timestamp.toISOString()`（=火点虚拟时刻 `nowTs`）。
  - 初始 metadata（legacy）：`{ price: latestPrice(USD), strategyId: strategy.id, strategyName: strategy.name, trendFactors: buildFactorValuesForTimeSeries(factorResults) }`。
  - signalGateReal 腿额外：`signalGate: { legId: strategy.id, triggerNo: _sgTriggerCount(addr,strategy.id)+1, maxTriggers: strategy.signalGate.maxTriggers ?? 1, cheatRecheck: strategy.signalGate.cheatRecheck === true, recheckCondition: strategy.signalGate.recheckCondition || null, bpPassLevels: strategy.signalGate.bpPassLevels || ['good','neutral'] }`。
  - 后续 UPDATE（buffer `addSignalUpdate` 合并进行）：
    - 点位类型：`{pointType: _ptInfo}`（signalGateReal 且分类非空且有 signalId；normal 落库模式同样先盖 pointType 再 blocked）。
    - normal（且 writeNormalSignals=true 才有 signalId）：`{execution_status:'blocked', execution_reason:'未归入任何点位类型（丢弃不交易）'}`。
    - 统一门层（`_gateLayerEvaluate` 内部经 `_queueSignalMetadataWrite`→`_updateSignalMetadata`→buffer）：`{factorCheck, tpaGate, actFrontGate, cheatCheck, buyPoint, gateLayer, [tpaFactors]}`（各段形状见 M3 gate-layer spec；五段恒在场，`computed` 紧凑版）。
    - 旧门链：`{factorCheck: info}` / `{actFrontGate: …}` / `{cheatCheck: info}` / `{buyPoint: …}` 逐门 `_updateSignalMetadata`（失败 warn 吞）；FP/Bp/作弊拒时 `_updateSignalStatus(signalId,'failed',{message,reason})` → 覆写 `_bufferSignalUpdate` 合并为 `{executed:false, metadata:{execution_status:'failed', execution_reason:…, execution_error?}}`（`_updateSignalStatus` 覆写 L4752：`result.message`/`result.reason`→execution_reason，`result.error`→execution_error）。
    - FP 拒后重试：`_fpRetryOnReject`/`__fpRetryTickInner` 写 `metadata.fpRetry`（`{budget, firePriceBnb, signalCreatedAt, attempts:[{n,verdict,reason,at}], skipped?, exhausted?, expired?}`；键存在性按 core spec §10）。
    - 预检查/legacy：失败 `{tokenCreateTime, trendFactors, narrativeCall, narrativeLeaderCheck, preBuyCheckFactors:{...buildPreBuyCheckFactorValues(preBuyCheckResult||{}), permanentBlockTriggered, permanentBlockCondition}, preBuyCheckResult:{canBuy:false, reason:blockReason}, execution_status:'failed'}` + `executed:false`；GMGN 失败 `{gmgnCheck:{...gmgnCheckInfo, execution_status:'failed'}, executed:false}`；通过 `{tokenCreateTime, trendFactors, narrativeCall, narrativeLeaderCheck, gmgnCheck: gmgnCheckInfo, preBuyCheckFactors: buildPreBuyCheckFactorValues(preBuyCheckResult), preBuyCheckResult:{canBuy:true, reason: preBuyCheckResult.checkReason||'passed'}}`。
    - burstCooldown 启用且有 signalId：`{burstCooldownArm:{armed: t189SbwBurst}}`。
    - 买入成功：`{executed:true, metadata:{execution_status:'executed'}}`；失败：`{executed:false, metadata:{execution_status:'failed', tradeResult: result}}`。
- **SELL INSERT**（`_emitSellSignal`）：`signal_type:'SELL', action:'sell', confidence:80, reason: strategy.name, executed:false, created_at: nowTs ISO`；metadata：`price, strategyId, strategyName, buyPrice, profitPercent(按 holding.averagePurchasePrice||token.buyPrice 现算), holdDuration((nowTs-token.buyTime)/1000 或 null), ...signal.factors(trendFactors), [stallClose: stallTriggerContext(factors,strategy) 当 isStallSellLeg], [sellPointType, sellGateLayer 当 sellGate?.gateLayer], [sellDebounce]`。
  - sellDebounce 留痕：旁路 `{mode:'bypass'}`（`sellDebounceBypassTrace`）；确认窗 fire `sellDebounceFireTrace(info, fireTs)` = `{mode:'window', debounceMs, minTicks, maxWaitMs, waitMs: Math.max(0,Math.round(fireTs-startTs)), ticks: info.ticksSeen, [type: info.typeKey 若 truthy], [forced:true 若 info.forced===true]}`；硬出口/强平/毕业不传=无该键。
  - sellGateLayer/sellPointType：仅 `sellGate && sellGate.gateLayer` 时写入（`sellPointType: sellGate.pointType`）；硬出口/过滤未启用不写。
  - 更新：成功 `{executed:true, metadata:{execution_status:'executed'}}`；失败 `{executed:false, metadata:{execution_status:'failed', tradeResult: result}}`。
- **被卖出过滤门拦截行**（`_persistFactorSellFilterSignal` 基类 L2993，**直接 `TradeSignal.save()`，不走 writeBuffer**）：`signalType:'SELL', action:'sell', confidence:0, reason:'🛡 因子卖出过滤拦截（<rule>）', executed:false, created_at: (finite(nowTs)? nowTs : Date.now())`；metadata：`{execution_status:'blocked', execution_reason: reason, factorSellFilter: res.info, strategyId, strategyName, price, currentPrice, profitPercent, [stallClose], [sellPointType], [sellGateLayer]}`。同 `(token,腿)` 连续拦截只落首行（`_factorSellFilterLogSeen` 去重）。
- **强平信号行**（`_forceSellAllRemaining`）：`signal_type:'SELL', action:'sell', confidence:80, reason:'回放结束强平', created_at: lastTs ISO`；metadata `{price, reason:'回放结束强平', strategyId:'force_sell', strategyName:'回放结束强平', ...trendFactors}`；成功时更新 `{executed:true, metadata:{execution_status:'executed'}}`；**失败路径不写更新**（行保持 executed=false 无 execution_status）。
- **normal 不落库 quirk**：`_skipNormalSignalWrite` 时 `signalId=null` → `_bufferSignalUpdate` 空操作；`metrics.totalSignals++` 仍发生；触发记账 `_sgRecordTrigger` 在 normal 分支（`!resume`）仍发生（`_test_backtest_skip_normal_signal` B：0 insert/0 update、recordTrigger 1 次、totalSignals 1、返回 blocked）。

#### 5.2.2 `trades`

- 只有成功交易落库（INSERT）；失败 trade 实体丢弃（仅 metrics 计数 + error 日志）。
- `Trade.toDatabaseFormat()` 精确键（§5.1.3）：`id(uuid), experiment_id, signal_id, token_address, token_symbol, token_id:null, chain:'bsc', trade_direction:'buy'|'sell', trade_status:'success', input_currency, output_currency, input_amount(string), output_amount(string), unit_price(string), success:true, is_virtual_trade:true, created_at ISO（metadata.timestamp 虚拟回放时刻）, executed_at ISO（真实墙钟，markAsSuccess new Date()）, metadata`。
- metadata 形状：
  - 买：`{ signalId, loopCount, timestamp: ISO, [pointTypeCardQuota:{type,ratio,legCards}], [cardTrade:{cards,before,after}] }`（`signalId` 来自 `_evaluateBuyPath` 传入 metadata；normal 无 signalId 不执行）。
  - 卖/毕业/止损/硬出口：`{ signalId, loopCount, timestamp: ISO, buyPrice, profitPercent, holdDuration, sellPercentage, [cardTrade] }`（`holdDuration` 为 signal.holdDuration = `(nowTs-token.buyTime)/1000`，毕业/强平同样）。
  - 强平：`_executeSell` 收到 metadata `{signalId, timestamp}` → 补 `buyPrice/profitPercent/holdDuration/sellPercentage(1)`。
- 探针贸易行示例见 §5.1.3。

#### 5.2.3 `experiment_tokens`

- INSERT（首见 `_registerToken`，且只发生在首见/未注册；`_seenTokens` 门；prune 复流重注册不落库）：
  - buffer 行（L2867）：`{ experiment_id, token_address, token_symbol: meta.symbol||'', blockchain:'bsc', platform: meta.platform || tick.platform || _platforms[0], data_source:'wss', discovered_at: new Date(createdAtSec*1000).toISOString(), status:'monitoring', raw_api_data: {source:'wss_tick_replay', totalSupply: meta.totalSupply || 0, creator: meta.creator}, ...(meta.creator ? {creator_address: meta.creator} : {}) }`。
  - 直写（无 buffer）：`dataService.saveToken(expId, {token: addr, symbol: meta.symbol||'', chain:'bsc', platform: same, data_source:'wss', created_at: createdAtSec, raw_api_data: same, creator_address: meta.creator||null, status:'monitoring'})` → saveToken 内部构建 `insertData`：`experiment_id, token_address, token_symbol, blockchain, platform, data_source, discovered_at: new Date(token.created_at*1000).toISOString(), status`，`raw_api_data` 若 truthy，`creator_address` 若 truthy（**falsey creator 不写键**），`narrative_material_id` 若 `extractNarrativeMaterialId` 非空（回放 raw_api_data 无 URL，通常不写）；插入错误 23505 当成功返回 true；其它错误 log + 返回 false（`_registerToken` 外层 try 捕获错误日志 `回放代币落库失败 | …`，不中断）。⚠ `meta.creator` 在 `_tokenMeta` 缺失（meta={}）时为 `undefined` → buffer 行对象 `raw_api_data.creator` 值为 undefined（JSON 序列化丢键，探针可见）；meta 存在时 creator 为 `p.creator||null` 或源行 `||null`。
  - `createdAtSec` 在 `_registerToken`：`meta.createdAtSec || Math.floor(tick.timestamp/1000)`（**`createdAtSec=0` falsy 回落 tick 秒桶**；探针：timestamp=1700000000999 → 1700000000）。
  - `_registerToken` FA 参数（精确）：`{createdAtMs: createdAtSec*1000, totalSupply: meta.totalSupply||0, symbol: meta.symbol||'', creatorAddress: meta.creator||null, createTxHash: meta.createTxHash||null, platform: tick.platform || null（刻意不兜 meta.platform——防 flap 票错标 fourmeme 漏 router 门）, graduationThresholdBnb: meta.graduationThresholdBnb ?? null, launchPriceBnb: meta.launchPriceBnb ?? null}`；`tokenPool.addToken({token: addr, chain:'bsc', platform: meta.platform || tick.platform || _platforms[0], data_source:'wss', name: meta.name || meta.symbol || '', symbol: meta.symbol || '', created_at: createdAtSec, current_price_usd: null, creator_address: meta.creator || null})`。
  - 探针：`meta={}` + tick `{token_address:'0xT', timestamp:1700000000999, platform:'flap'}` → FA `createdAtMs=1700000000000`、symbol ''、platform 'flap'、totalSupply 0；`addToken` platform 'flap'、created_at 1700000000；saveToken 行 raw_api_data 无 creator 键（creator_address 键缺）。
- 状态 UPDATE：`monitoring`（初始）→ 买成功 `bought` → 全清 `sold`；buffer `addTokenStatusUpdate({experimentId, tokenAddress, status})` 按入队序串行重放（`UPDATE status, updated_at=new Date().toISOString() WHERE experiment_id AND token_address`）；直写 `dataService.updateTokenStatus`（同 SQL，错误 log 返回 false）。

#### 5.2.4 `portfolio_snapshots`

- 触发：每 tick 循环步骤④，`_lastSnapshotTs===null || tickTs - _lastSnapshotTs >= 30000`（首 tick 必写；`_loopCount++` 后写）。
- 行（override `_createPortfolioSnapshot(virtualTs)`，探针实测）：
  ```json
  { "experiment_id":"exp1", "snapshot_time":"2023-11-14T22:13:20.000Z",
    "total_value":"12.5", "total_value_change":"0", "total_value_change_percent":"0",
    "cash_balance":"10.5", "cash_native_balance":"10.5", "total_portfolio_value_native":"12.5",
    "token_positions":"[]", "positions_count":1,
    "metadata":"{\"loop_count\":7,\"availableBalance\":\"10.5\",\"totalInvested\":\"2\",\"totalPnL\":\"0.5\",\"timestamp\":\"2023-11-14T22:13:20.000Z\"}" }
  ```
  - 字段取值：`snapshot_time: new Date(virtualTs ?? Date.now()).toISOString()`；`total_value/total_portfolio_value_native: String(portfolio.totalValue || 0)`；`cash_balance/cash_native_balance: String(portfolio.cashBalance || portfolio.availableBalance || 0)`；`token_positions:'[]'`；`positions_count: portfolio.positions ? portfolio.positions.size : 0`；metadata 内 `availableBalance/totalInvested/totalPnL: String(...||0)`、`timestamp: snapshotTime`（=虚拟时刻）。
  - buffer on → `addSnapshotInsert(snapshot)`；buffer off → `await super._createPortfolioSnapshot()`（基类用真实墙钟 `new Date().toISOString()`，直接 `from('portfolio_snapshots').insert([snapshot])`）。
  - **不盯市 quirk**：`totalValue` 由 PM `position.currentPrice`（买入价）算，回测不更新行情价；只有强平等卖出才实现盈亏/扣费。
- 正常回放自然结束**不额外写终态快照**；仅 `stop()`（实时停机）可能写一个墙钟快照。

#### 5.2.5 `experiments`

- status：`start()` 前/中 `_updateExperimentStatus('running')`（基类：`status, updated_at, started_at=ISO, stopped_at=null`）；`_runMainLoop` finally `completed`/`failed`（`status, updated_at, stopped_at`）；`stop()` 中途 → `stopped`。**基类 `_updateExperimentStatus` 内部 catch 只 log error 不抛** → `_finalStatusSet=true` 即使 DB 更新失败。
- `config.strategyResolved`：`_resolveStrategyPack` 末尾经 `ExperimentFactory.updateConfig(expId, merged)` 写回（best-effort；失败 warn 不改内存 config？代码：失败 warn，成功则 `this._experiment.config = merged`）。
- `stats`：见 §5.4（仅 completed && `_finalStatusSet`）。

### 5.3 `BacktestWriteBuffer` 精确契约（`src/trading-engine/backtest/BacktestWriteBuffer.js`）

**构造**：`new BacktestWriteBuffer(supabase, logger, opts={})`；`dbWriteMaxAttempts` 整数>0 否则 4；`dbWriteRetryBaseMs` 有限且>=0 否则 500；`signalUpdateConcurrency` 整数>0 否则 8。队列：`_pendingSignalInserts/_pendingTradeInserts/_pendingSnapshotInserts/_pendingSignalUpdates/_pendingTokenInserts/_pendingTokenStatusUpdates`；`_signalMetaAcc: Map<signalId, metadata>`；`_flushChain`。

**入队语义**：
- `addSignalInsert(dbData)`：push；若 `dbData.id && dbData.metadata` → `_signalMetaAcc.set(id, {...dbData.metadata, ...prev})`（已有累积优先）。
- `addTradeInsert/addSnapshotInsert/addTokenInsert/addTokenStatusUpdate`：直接 push（status update 含 `{experimentId, tokenAddress, status}`）。
- `addSignalUpdate(signalId, updateData)`：
  1. 若 `updateData.metadata`：在 `_pendingSignalInserts` 找同 id 行 → 合并 `merged = {...insertRow.metadata, ...updateData.metadata}` 回写 insertRow.metadata，并令 `updateData = {...updateData, metadata:{...merged}}`；再合并累积器 `mergedAcc = {...(acc||{}), ...updateData.metadata}` → 写回 acc，且 **`updateData.metadata = {...mergedAcc}`（发全量 metadata 覆盖整列）**。
  2. 已有同 id pending update → 浅合并 updateData（metadata 再浅合并 `{...existing.metadata, ...update.metadata}`）；否则 push 新条目（浅拷贝外层对象）。
  - 不变量：同 tick insert+update 必进同 pending 批（`_advanceDebouncer` 每 tick drain inflight）；跨批后靠 `_signalMetaAcc` 保初始键（bt-v274 27/900、bt-v328 29/570 事故反证；测试 H 实测跨批 update metadata 保留 price/strategyName/signalGate + late:2）。
- `pendingCount` = 六队列长度之和。

**`flush(experimentId)`**：
- `while (this._flushChain) await this._flushChain`（串行化；批与批保持「signals INSERT → 其余 → updates → token status」全序）。
- 同步 swap 六数组（微秒级无 await）；设 `_flushChain` promise；`try return await _doFlush(batch, exp)` finally release + `_flushChain=null`。
- `_doFlush(batch, experimentId)`（不触碰 `this._pending*`）：
  - stats 键 `{signalsInserted, tradesInserted, snapshotsInserted, signalsUpdated, analysesUpserted, tokensInserted, tokenStatusUpdated, durationMs, errors:[]}`。
  - ① `strategy_signals` 批量 INSERT（先于其余，因 `trades.signal_id` FK 引用；并行时 trades 先到=FK 23503 整批丢）。
  - ② 并行 INSERT：`trades`、`portfolio_snapshots`、`experiment_tokens`（`Promise.all`）。
  - ③ `_batchSignalUpdates`（等价 UPDATE，必须等 INSERT）。
  - ④ `_batchTokenStatusUpdates`（按入队序串行重放；必须等 experiment_tokens INSERT）。
  - 有任一计数非 0 时日志 `flush 完成 | signals=…, trades=…, snapshots=…, signalUpdates=…, analyses=…, tokens=…, tokenStatus=… | 用时 <ms>ms`；返回 stats。
- `_batchInsert(table, records, exp)`：分批 `limit= batchLimitFor(table)`：`strategy_signals` 100，其余 500；每批 `_dbCallWithRetry(() => supabase.from(table).insert(batch), {op:'批量插入', table, experimentId})`；成功 `inserted += batch.length`；失败：log error `批量插入 <table> 失败: <msg> (batch <n>[，已尝试<n>次])`；**瞬断错误 → 放弃本批（continue，不降级逐条；测试 O 注入 `dbWriteMaxAttempts=3`：3 次尝试后放弃、1 条 ERROR 含「已尝试3次」+ 2 条重试 WARN）**；确定性错误 → 降级逐条：对每条 `_dbCallWithRetry(insert([record]))`；单条失败 log `单条插入 <table> 失败: <msg>, id=<id>` + 若含超 50 字符字符串列附 ` | 超 50 字符列: k(len) …`；单条成功 inserted++（坏行丢弃好行照常，测试 I）。
- `_dbCallWithRetry(fn, {op, table, experimentId})`：attempt 1..maxAttempts（默认 4）；`try res = await fn(); err = res?.error || null`；异常转 `{message,code,status}`；无 err → `{ok:true,error:null,attempts:attempt}`；否则 `if (!isTransientDbError(lastError) || attempt>=max) return {ok:false,error:lastError,attempts:attempt}`；否则 logger.warn `瞬断重试 <attempt>/<max>: <msg>`；`delay = Math.min(4000, base * 2^(attempt-1))`（500/1000/2000；base 可注入）；await sleep(delay) 若 >0。
  - `isTransientDbError(err)`：null → false；`code` 字符串化；`/^(22|23)/` → false；`/^PGRST/ && !/timeout/i` → false；`code==='57014'` → true；`status ∈ {408,425,429,500..599}` → true；`message` 匹配 `/fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|socket hang up|UND_ERR|aborted|network|请求超时|超过 72 秒|timeout|timed out/i` → true；否则 false。
- `_batchSignalUpdates`：worker pool `concurrency = max(1, min(this._signalUpdateConcurrency, updates.length))`；每 worker 循环取 `nextIdx++`；每条 `_dbCallWithRetry(() => from('strategy_signals').update(updateData).eq('id', signalId), {op:'更新信号', table:'strategy_signals', experimentId})`；成功 updated++；失败 log `更新信号失败: <msg>, signalId=<id>[（已尝试N次）]`；返回 updated。测试：K（fetch failed×3→第4次成功，WARN 不 ERROR）、L（40 条最多 4 并发，注入 concurrency=4）、M（42703 确定性不重试：1 次调用 1 条 ERROR）、P（throw TypeError: fetch failed 重试成功）。
- `_batchTokenStatusUpdates`：逐条串行 update `{status, updated_at: new Date().toISOString()}` eq experiment_id+token_address；失败 log `token status UPDATE 失败: <addr> → <status>: <msg>` 不抛；返回 updated。
- `_batchUpsert`：存在完整实现（批 500，最大 3 次重试 sleep 500*attempt，耗尽降级单条）但 **BacktestEngine 当前无调用者**（死方法/为后续迁入的 token_position_analyses 预留；§12-22）。
- **关闭开关 quirk**：`writeBufferEnabled=false` 时：signal/trade/snapshot/token INSERT 走直写；但 `_bufferSignalUpdate` 为空操作 → `_updateSignalStatus`/`_updateSignalMetadata` 覆写（转发 buffer）**全部静默丢失**（含门层 metadata、executed/execution_status、强平信号 executed、`_createPortfolioSnapshot` 走 super 直写可落库）；代码注释称「缓冲关闭仅调试用」；对拍需保留或裁定 fail-fast（§12-13）。

### 5.4 `ExperimentStatsService`（`src/web/services/ExperimentStatsService.js`）

- `calculateExperimentStats(expId)`：`getTrades(expId)` 分页 `PAGE_SIZE=1000`，`select('*').eq('experiment_id').range(offset, offset+999).order('created_at',{ascending:true})`；错误 `42P01`/`PGRST116` → 返回 `[]`（表不存在兼容），其它 throw `查询交易数据失败: …`；循环至页不满 1000。
- 无交易 → `{tokenCount:0, profitCount:0, lossCount:0, winRate:0, totalReturn:0, bnbChange:0, totalSpent:0, totalReceived:0, calculatedAt:new Date().toISOString()}`。
- `calculateTokenPnL(tokenAddress, tradesData)`：
  - 过滤 `t.token_address===tokenAddress && (t.status==='success' || t.trade_status==='success')`；
  - 排序：`(new Date(a.created_at || a.executed_at) - new Date(b.created_at || b.executed_at)) || (new Date(a.executed_at || 0) - new Date(b.executed_at || 0)) || String(a.id).localeCompare(String(b.id))`（**created_at → executed_at → id 三级 tie-break**；2026-10-13 pr1b 对拍案：同虚拟 created_at 的买卖行靠 executed_at 墙钟恢复执行序，id 终极 tie）；
  - 无成功交易 → null；
  - FIFO：buy（`trade_direction || direction || action` 为 `'buy'|'BUY'`）：`inputAmount=parseFloat(t.input_amount||0)`, `outputAmount=parseFloat(t.output_amount||0)`, `unitPrice=parseFloat(t.unit_price||0)`；若 `outputAmount>0`：push `{amount:outputAmount, cost:inputAmount, price:unitPrice}`，`totalBNBSpent += inputAmount`；
  - sell：`remainingToSell=inputAmount`；`while remainingToSell>0 && buyQueue.length>0`：取队首，`sellAmount=min(remaining, oldest.amount)`；`unitCost=oldest.cost/oldest.amount`；`costOfSold += unitCost*sellAmount`；`remaining -= sellAmount`；`oldest.amount -= sellAmount; oldest.cost -= unitCost*sellAmount`；若 `oldest.amount <= 0.00000001` → shift（**epsilon 1e-8 删桶**）；`totalBNBReceived += outputAmount`（**即使无买仓/剩余超卖，outputAmount 仍全记；未配平 remainingToSell 忽略**）；
  - `remainingCost = Σ buy.cost`（队余）；`totalCost = totalBNBSpent || 1`；`totalValue = totalBNBReceived + remainingCost`；`returnRate = ((totalValue-totalCost)/totalCost)*100`；返回 `{returnRate,totalSpent,totalReceived,remainingCost}`。
- `calculateStatsFromReturns(tokenReturns)`：`totalTokens=n`；`profitCount=returnRate>0`；`lossCount=returnRate<0`；`winRate = n>0 ? profitCount/n*100 : 0`；`totalSpent=Σ totalSpent`；`totalReceived=Σ (totalReceived + remainingCost)`；`totalReturn = totalSpent>0 ? (totalReceived-totalSpent)/totalSpent*100 : 0`；`bnbChange=totalReceived-totalSpent`。
- **探针实测**：
  - A 票：买 1 BNB→100 代币@0.01；买 2→100@0.02；卖 150→4；卖 50→2 → `{returnRate:100,totalSpent:3,totalReceived:6,remainingCost:0}`；B 票：买 1→10@0.1 未卖 → `{returnRate:0,totalSpent:1,totalReceived:0,remainingCost:1}`；合并 stats → `{totalTokens:2,profitCount:1,lossCount:0,winRate:50,totalReturn:75,bnbChange:3,totalSpent:4,totalReceived:7}`。
  - tie 例：同 `created_at`，sell `executed_at=00:00:01` vs buy `executed_at=00:00:03`（id 'a'/'b'）→ 排序 sell 在前 → `{returnRate:200,totalSpent:1,totalReceived:2,remainingCost:1}`（**executed_at 翻转 FIFO 结果**）。
- 写入：completed 且 `_finalStatusSet` 时 `statsService.calculateExperimentStats` → `_getClient().from('experiments').update({stats}).eq('id', expId)`；失败 log error（终态不变）。
- **非确定性风险**：回测 trades 的 `executed_at` = 真实墙钟（`Trade.markAsSuccess` 的 `new Date()`）；若同 created_at 多笔交易在运行中落到同一毫秒，executed_at 相等 → 回退 id（uuid 随机）决定 FIFO 顺序 → stats 非确定。固定墙钟/ID 或录制 trades 行是确定性对拍必需（§7.2、§12-5/6）。

### 5.5 完整性检查与跑批输出契约（M2 切换所需）

- **完整性三条（红线 16）**：日志中 `grep -ac '\[ERROR\]'`、`grep -ac '落库失败'`、`grep -ac '因子门异常'` 必须全为 0。BacktestEngine 会产出 `[ERROR]` 的路径包括：块时钟节拍失败、FA prune 失败、写缓冲批量/单条/更新失败、PM 交易异常、回测执行失败、状态更新失败、stats 失败、信号保存失败等——干净跑批必须零出现。`落库失败` 来自 `_registerToken` catch 文案 `回放代币落库失败`。`因子门异常` 来自门链 catch 文案（M3）。
- **收益统计锚**：日志须含 `收益统计已写入`（§4.1 finally）；跑批器另检查进程退出码 0、主包版本串（`EXPECT_PACK`，来自 `策略包解析` 日志）与注册表版本串（`EXPECT_PT`，来自 `pointType 模块启用` 日志）出现在日志内容中。
- **日志关键行（对拍/闸门读取）**：`📊 回放数据就绪: N 笔 tick，M 个代币元数据`、`回放完成，耗时 … | 初始 … → 最终 …`、`⏱ 回测亚秒块时钟…`、`回测尘 tick 门…`、`FA preFilter 已启用…`、`策略包解析 | <name> v<N>`、`pointType 模块启用 | PT…`、`回放耗时分布（段合计…）`、`事件循环让出=…`、`收益统计已写入`、`实验终态: completed|failed`。
- **runner/planner 闸门与契约**见 §10。

---

## 6. 回测 vs 虚拟/实盘差异、停用模块耦合、全量类型/臂覆盖

### 6.1 回测与 virtual / live 差异对照（逐项口径）

| 维度 | BacktestEngine（回放） | virtual（FourMemeWssTradingEngine 虚拟模式） | live |
|---|---|---|---|
| 数据源 | DB `wss_price_ticks`/`case_ticks` → `_ticks`（或本地 tick cache）；历史全量装载；无 collector | 进程内嵌 WSS collector 回调（FA 内存直喂）+ DB 仅持久化 | 同 virtual + 真实链上交易/外盘 watcher |
| 时钟 | 全虚拟：`tick.timestamp`（整秒）+ `tick.vt`（BlockClock 亚秒）；`fireTs`/`nowTs` 虚拟；`Date.now()` 仅日志/性能/边角（§7.1） | tick `block_time` 到达时刻 + 墙钟 `Date.now()`（去抖 real timer/扫描 1s 墙钟） | 同 virtual |
| 买评估时机 | 只走 `TickDebouncer` virtual（`advance(tickNow)` + `touch`）；`blockClock` 缺省开使 200ms 去抖按块评估；无 per-tick 路径 | T308 起也缺省走 real 尾随去抖（`signalGatePerTickEval` 默认 false）；无 BlockClock；实际评估单位=到达时刻（同块多条可能被到达抖动跨过/同秒合并） | 同 virtual |
| 卖确认窗 | `SellConfirmDebouncer` virtual：`advance(tickTs)`（整秒）+ 收尾 `lastTickTs+_maxSellDebounceMs+1`；dead token 无 advance 不强制 fire | real 定时器：maxTimer 到点强制 fire（死票逃生门） | 同 virtual |
| 成交模拟 | 同步立即成交（无 RPC/延迟/手续费外部参数）：PM `executeTrade` **默认 0.5% 手续费（买卖各 tradeValue×0.005）**、滑点 0、价格=信号价；`_calculateBuyAmount` 现金检查不含费；持仓估值=最近买入价（非盯市） | 引擎自有虚拟成交路径（M5 口径；不得假设与回测 PM 完全一致） | 真实链上：FourMemeDirectTrader/FlapPortalTrader/PCS 外盘；余额差法实收、税币、gas 竞价、nonce、minOut、熔断、回执等待 |
| 持仓/账本 | `PortfolioManager` 内存账本；`_roundLedger` 轮账本；`_tokenCards` 卡账本 | 同 PM（引擎路径记账；可能有重启恢复 `_loadHoldings`） | 真实钱包仓位 + PM 记账 |
| 信号/交易时间戳 | 信号 `created_at` = 虚拟 fire/nowTs；trade `created_at` = metadata.timestamp 虚拟；trade `executed_at` = **墙钟（markAsSuccess）** | 墙钟；`_loadHoldings` 重放时 used createdAt/executedAt | 墙钟（executed_at 实际） |
| 信号落库 | `BacktestWriteBuffer` 缺省开（批 100/500 + 更新合并）；可选直写；normal 缺省不落；被卖过滤拦截行直写绕过 buffer | 引擎 `_enqueueSignalInsert` / 直接写（live 异步） | 同 virtual（信号缓存/异步 insert） |
| signalGate 门链 | 缺省**全排除**（`_sgExcludedIds`）→ 回测零买信号；`backtest.signalGateReal=true` 才走真门链（`persist:false`、`settleDelayMs:0`、mem `pullTicks`、`anchorMs=nowTs` 截窗、全因子代包走统一门层） | 永远走真门链（cheat/BP/AF/TPA/FP 服务；Jev 代或因子代按包 modules） | 同 virtual |
| 叙事 | 预载 `token_narrative` 快照注入 FA 常量（时序穿越声明）；trigger 腿无状态机/retryDue 恒 0/不拉黑/不跑龙头；legacy 直调仍可（Gate 0 不迁） | 实时叙事 worker/直调/拉黑/重试轮/同叙事龙头；时序可得 | 同 virtual |
| preBuy / GMGN | legacy 腿才跑；无 legacy 腿跳过 PreBuyCheckService.initialize；GMGN 条件不真调 API（用 narrativeCall.gmgnRisk 快照 + GWP empty + attention）；GWP 画像层不接线 | 真调 PreBuyCheckService（earlyParticipant/cluster/sameName/strong/label）与 GMGN API（TTL/inflight） | 同 virtual |
| 毕业 | DB `wss_events graduation` 按虚拟 ts 消费（消费指针失败重试=扫描兜底等价）；回放结束强平兜底；买入成功补卖三挂点 | collector 事件驱动 `_emitGraduationSell` + 扫描兜底；同三挂点 | 毕业转 Telegram 人工处置 + 外盘 PCS 卖出/外盘 trailing exit |
| 断流/stall/burst | 虚拟 1s 驱动 + 收尾 320s 追赶；stall 腿签名 | 实时 1s setInterval；扫描/去抖 real | 同 virtual |
| FA 维护 | `maintainClassifierTracks:false`、`maxTrackedTokens` 缺省 100000、prune 虚拟时钟（30min/5min）、market feed 回放期开/结束关；OPB 不嵌 | `maintainClassifierTracks` 默认 true（OPB）、maxTrackedTokens 缺省 300、墙钟 prune、market feed feed | 同 virtual |
| 持仓扫描 | `_scanHoldingsStopLoss` 只跑止损双腿（虚拟节流）；stall/burst/premise 各自扫描；不扫描策略卖腿（除 stall 驱动全腿） | 实时 setInterval 扫描含策略腿/止损/毕业 | 同 virtual |
| 结束语义 | 跑完自动 completed（失败 failed）；收尾强平所有持仓 + 尾部 flush + stats；无 `_syncHoldings`（空） | 持续运行直到 stop；不自动强平 | 持续运行；停机保留仓位 |
| 启动/停止 | 可 main.js/run-engine.js；`stop()` 仅 run-engine 注册信号（main.js 回测不注册 handler）；单实例锁 | main.js/run-engine；优雅停机；锁 | 只能 main.js start-experiment；锁；实盘告警 |

> 以上差异中的 M5 侧（virtual/live 交易执行、引擎细节）以 M5 spec 为准；本表用于回测对拍时界定「哪些差异是设计内、哪些须逐位一致」。

### 6.2 停用/默认关模块耦合与对拍要求（Gate 0 裁定）

Gate 0（active-surface.md）不迁：叙事引擎/Jev v1、gang、gmgnPreBuy/gmgnWalletStats/accountHealthCheck/gmgnEntryCheck、OPB、legacy preBuy/GMGN/叙事直调条件链（除 `aggregator-routers` 常量）。BacktestEngine 源码仍包含并调用其中部分路径（legacy 腿/信号触发腿/Jev 代包），M2 必须做**语义边界处理**（§12-1/2）：

- **叙事**：FA 投影键默认值（`narrativeRating=null`、`narrativeCategory=null`、`narrativeRetryDue=0` 等，FA spec §5.F7）与预载注入必须逐键对拍；BacktestEngine 的 `_preloadNarrativeRows` 在「无叙事字段腿」时不调用 preload、不注入；「有 trigger 腿」时按 `token_narrative` 行注入（fixture 需录制 rowCache/tweetRows 或 mock caller）。`_narrativeCaller.getRating`/`SameNarrativeLeaderService.check` 仅在 legacy 腿/配置触发；M2 建议：若策略包仅 signalGate/因子代腿且无叙事字段 → 走最小 stub（零 DB/网络）并与 JS 默认态对齐；若出现 narrative 字段 → 依 Lead 裁定 fail-fast 或保留可注入回调。
- **Jev v1 / 非因子代包 + signalGateReal**：BacktestEngine 在旧挂点会构造 `CheatCheckService`/`BuyPointCheckService`（factorMode=false 时 Jev 路径）并可能做异步动态 import/网络调用；Gate 0 不迁 Jev → M2 必须明确：**仅支持因子代 pack（三模块 v2 或模块关）**；v1/混代包在 `signalGateReal=true` 时拒启或按旧回测「全拒/跳过」？需 Lead 裁定并登记 divergence（§12-2）。
- **OPB**：`maintainClassifierTracks:false` 已由 JS 设置；无写 `token_profiles`（离线脚本不在此链）。M2 保留 FA 的该开关路径（FA spec）。
- **gang**：代码保留 `platform==='gang'` 分支（wsSection `gangWs`、`tokenMetaFromCreatePayload` GANG_TOTAL_SUPPLY、graduationThresholdBnb、`GangWssTradingEngine` 不迁）；Backtest 数据驱动即可（FA spec Q9 建议保留数据分支）；对拍不要求 gang 实跑，但 `tokenMetaFromCreatePayload('gang')` 与 config 解析需 fixture（§12）。
- **GMGN 条件（legacy）**：`GmgnRiskCheckService.evaluateFactors`/`computeGmgnAttentionFactors`/`GmgnWalletStatsService.emptyFactors` 为纯函数键值映射（无网络）；M2 可保留纯因子适配，GWP 恒 emptyFactors（`gmgnProfiled...` 恒 null/0），`marketCap/buyWallets/buyVolumeBnb` 从 fire 因子取；fixture 锁拒/过两侧与默认 fail-open。
- **legacy preBuy**：仅当 buy 腿 `preBuyCheckCondition`/`repeatBuyCheckCondition` 非空（`String.trim()`）才初始化/执行；回测默认主包 v185 全 signalGate 腿 → 走跳过分支（日志 `🧹 跳过 PreBuyCheckService …`，`_test_backtest_load_fast` E 段源码锁）。M2 对无 legacy 腿的配置必须零 PreBuy/AVE/sniper/EarlyParticipant 初始化与调用；有 legacy 腿时如需对拍，建议用 trait 注入录制响应；否则 fail-fast（§12-1）。
- **observationSignals / gmgnPreBuy / gmgnEntryCheck / accountHealthCheck / externalMarket**：BacktestEngine 未接线（源码无调用）；保持零行为。
- **`token_profiles` 读取**：TPA 门预载/运行期（`tpaLoadActive`）读 `token_profiles`（经 TpaGateService）；M3 迁移 TPA 时保留纯读取缓存注入。Offline 画像库 `wallet_offline_profiles` 不被 TPA 门使用。

### 6.3 全量 pointType / sellPointType / 门臂 / 因子键 对拍与临时开启方式

- **全量覆盖纪律**：回测 Rust 实现不得按 `active:false` 跳过任何类型/臂/键行为；回测是运行容器，类型/臂/键逻辑在 richer-analysis（M3）/richer-fa（M1），但回测必须能把它们**参数化激活并驱动**。
- **29 pointType（11 active / 18 inactive）**：通过实验 config.pointTypes.active 全表布尔（克隆 `--point-types` 或 fixture 直接注入）+ 带对应 `pointType` 绑定买腿的测试策略包（主包含全部 29 类型绑定腿；回测 `_buildStrategyConfig` 按有效激活表过滤专属买腿）。测试计划：每个 inactive 类型逐一置 true（normal 恒 true），用合成 tick 回放 + 录制 FA 因子表验证 `_classifyPointType` 返回类型、门激活集裁剪、买腿可见性/优先级；同时保留「全部 disabled 类型 = 不组装」对照。
- **7 sellPointType（全 active）与 policy**：`config.sellPointTypes.active` 全部 true（缺省即全 active）；`config.sellPointTypes.policy` 覆盖各维度（famousHold/smartHold/machineHold/recoveryHold/stallQuietHold/activityHold/spikeExempt）经 `--sell-policy` 或 fixture 注入；验证 `_factorSellFilterEvaluate` 分类产物 `pointType/gateLayer` 与门行（`_test_sell_gate_layer`、`_test_t412_sell_switch` 作为 oracle）；停用某 sellPointType 的 A/B 杠杆（回落后续类型）亦需 fixture。
- **119 门臂（`GATE_ARM_CODES` + 8 policyMissing 名）**：门层实现归 M3；回测侧对拍通过统一门层/旧挂点调用注入 policy（`factorCheckArms` / `factorCheckArmExempt` / `factorCheckArmActivate` / `cheatCheck` / `actFront` / `buyPoint` / `tpaCheck`）与因子表，逐臂真/假两侧 fixture（M3 资产）。回测必须记录 `metadata.gateLayer` 五段/门行三元组（`hit/activated/blocked`、`pass===!gates.some(blocked)`）并对拍（`_test_gate_layer`、`_test_factor_gate_categories`）。
- **490 因子键**：回测通过 FA 注入与 `trendFactors`/`gateLayer.factorCheck` 落痕间接覆盖；`trendFactors` 由 `FactorBuilder.buildFactorValuesForTimeSeries` 白名单产出（非全 490；全量键用于买/卖条件与门层评估，FA spec 验收已锁 490 键集合哈希 `07d95b…`）。回测对拍须保证 fire 时刻 `factorResults` 与 JS `buildFactorMap` 逐键一致（子集路径同样 `Object.is`）。
- **停用类型/臂的默认激活语义**：主包默认 `market_maker_regular_pit` on / `market_maker_rhythm_pit` off；回测实验若继承旧 `config.pointTypes.active` 表（显式全表），注册表停用对存量实验不生效——按基底克隆做「关某类型」对拍必须带 `--point-types` 并断言产物激活表（`scripts/tmp-noconv-exptypes.cjs`）。
- **回测专属开关对拍矩阵**：`blockClock` on/off、`dustTickGate` on/off、`tickBuildSkip` on/off、`stripSenderAddress` on/off、`signalGateReal` on/off、`writeNormalSignals` on/off、`faPreFilter` on/off、`frozenTickCache` on、`cacheEnabled` off、`writeBufferEnabled` off；每个开关至少一个 fixture 覆盖开/关两侧（§8.2）。

---

## 7. 可确定性回放：外部输入注入点与录制需求

### 7.1 外部输入/副作用清单（零随机零网络目标）

| # | 输入/副作用 | 位置/查询/参数 | 确定性影响与录制方式 |
|---|---|---|---|
| 1 | 实验行 | `experiments`（initialize `_getClient().select('*').single()`；ExperimentFactory.load）；config 包含 backtest/strategyId/pointTypes/sellPointTypes/platform/tradeAmount/positionManagement/stopLoss/preBuyCheck/tpaGate/strategiesConfig.{stats,eventRecording,permanentBlockCondition} | 录制完整 config JSON（含 strategyResolved 更新前/后） |
| 2 | 策略库 | `strategy_library.select('id,name,version,definition').eq('id',cfg.strategyId).single()`；`resolveModules` 版本常量（PT333/SPT8/FP183/CF1/AF3/BPF3 基线） | 录制行 + 模块注册表版本；`resolvedAt` 墙钟非语义 |
| 3 | 源实验 | 若 `sourceExperimentId`：`ExperimentFactory.load(sourceId)` | 录制源实验存在性与 config（仅用于存在性检查/日志） |
| 4 | Case 集合 | ① `case_collections.select('id,name').eq('id').maybeSingle()`；② `case_collection_tokens.select('token_address,platform,sync_state').eq('collection_id').limit(1000)`（无 order）；③ `case_collection_tokens.select('id',{head:true,count:'exact'}).eq('collection_id')`；④ 分页 `select('token_address,platform,token_meta').eq.order('id',asc).range(500)` | 录制 members 前 1000 集合（按返回序）、count、完整分页行（token_meta 原样） |
| 5 | 源实验 token 元数据 | `experiment_tokens.select(...).eq('experiment_id').order('created_at',asc).range(500)` | 录制全量页（含 created_at 相同行顺序——DB 无 tie 不稳定） |
| 6 | 窗口 token_create | `wss_events.select(id,token_address,platform,payload,block_time,{count:'exact'}).eq(kind='token_create').eq(platform).gte(block_time).lte(block_time).limit(1000)`（无 ORDER BY；递归二分同形状） | 录制每个 (platform,[s,e]) 查询的 `{count,data}`（含二分树全节点）；或录制 sidecar 文件；需要注入并发完成顺序或接受/规范化顺序 |
| 7 | ticks 数据源 | ① `_fetchHeadTickId`：`from(case?'case_ticks':'wss_price_ticks').select('id')`（case eq collection_id）`.order('id',desc).limit(1)`；② `countFetch`：`.select(cols,{count:'exact'}).in(token,chunk).eq(platform).gt('id',after).lte('id',headAnchor).limit(1000)`；③ keyset：`.select(cols).eq(token).eq(platform).gt('id',cursor).lte('id',headAnchor).order('id',asc).limit(500)`；④ probe：`.select('id').in(token,chunk).eq(platform)[.gt('id',afterId)].limit(1)`；⑤ anchorExists：`.select('id').eq('id',anchor).limit(1)`；`_anchorRowExists` 错误 throw | 录制 query→response 映射（按形状 fingerprint；注意 headAnchor 闭区间/afterId）；或在 frozen 模式录制 cache 目录（base/meta/delta 文件字节）。`_test_backtest_tick_cache` 的 fake supabase 是形状参考 |
| 8 | tick 本地缓存 | `<cacheDir>/<scope>/<platform>.{jsonl.gz,meta.json,delta.jsonl}`；`<scope>/token-meta-<sha1[:16]>.json`、`graduation-<sha1[:16]>.json` | 录制整个目录字节（含 meta 的 maxId/rows/gzipBytes/columnsTag/base*/delta*、delta 明细、sidecar entries 顺序）；frozen 路径零 DB；gzip 需字节级/语义级对拍定义（元数据字段确定） |
| 9 | graduation 事件 | `wss_events`/`case_events`（case `.eq('collection_id')`）`.select('token_address,payload,block_time').eq('kind','graduation').in('token_address',batch50)` | 录制批返回行（含同 tsMs 顺序）；或 sidecar 文件 |
| 10 | AVE 同名快照（legacy） | `ave_same_name_snapshots.select(...).order('searched_at',asc).order('id',asc).range(1000)[.lte('searched_at',endIso)]` | 仅 legacy preBuy；录制页或置 null |
| 11 | 新钱包画像 | `loadFreshWalletWinrates(dbManager.getClient())`（`gmgn_wallet_profiles` 30d 快照查询；失败 throw） | 录制返回 Map（wallet→winrate）或 DB 响应；必须在首 tick 前注入 |
| 12 | FA 名单 | `loadSmartBotWallets(client, category)`（`wallets` 表 `chain='bsc' AND category`）、`loadSniperWallets(client)`（`token_count>=50`）；其余读 `config/rosters/*.json`（copy-wallet-roster / famous-copy-wallets / famous behavior / notorious / smartmoney-accum / machine-wallets / gmgn-profiled / sybil-clusters + manual / cheat-crew） | 录制加载后集合/Map（或文件内容 sha256 + 内容）；失败态：smartBot/sniper warn fail-open；copyWallet 文件缺失=throw→warn 后因子 fail-closed（null）等（FA spec §2.5） |
| 13 | TPA token_profiles | `tpa.preloadTokenProfiles([..._tokenMeta.keys()], client)`（`token_profiles` 批量）；运行期 miss 可能按需查询（M3 服务契约）；`tpa.setWalletTicksIndex(_ticks)` 由 ticks 确定性派生 | 录制 token_profiles 行（profile/category/classification 时间列）；或 mock tpa；配置 `tpaGate` 录制 |
| 14 | 叙事预载（legacy/C84） | `_narrativeCaller.preload([...keys])`（`token_narrative` + 语料推文行）；`token_narrative` 读错/缺行 | 录制 rowCache/tweetRows（JSON）；若策略无叙事字段则零调用（fixture 断言） |
| 15 | 配置默认| `config/default.json`（fourmemeWs/flapWs/gangWs 的 minTickBnb=0.001、signalDebounceMs=200、MaxWait=1000、buySignalCooldownMs=3000、MaxPerToken=5、CooldownTicks=0、cheatCheck/buyPointCheck 段等） | 录制基线 `config/default.json` 哈希/内容；配置合并浅合并（实验覆盖） |
| 16 | 文件路径/cwd | tick cache 默认 `cwd/data/tick-cache/backtest`；`flap-p0-fit-cache-v1.jsonl` 位于 `cwd/data/tick-cache/` | 注入 cacheDir/cwd；录制或隔离临时目录；并发写 flap p0 cache 需处理 |
| 17 | 环境变量 | `BACKTEST_TICK_CACHE_FROZEN==='1'`；DB env（SUPABASE_URL/SERVICE_KEY 等经 dbManager）；`config/.env` 由入口 dotenv 加载 | 显式注入 config/frozen 标志；禁止隐式读 env |
| 18 | 时钟（墙钟，非决策或非语义边角） | 构造 id `backtest_${Date.now()}`；所有 `_perf`/`duration` 计时；`_preloadNarrativeRows` 计时；sidecar `savedAt`/`resolvedAt`/`calculatedAt`；`experiments.updated_at/started_at/stopped_at`；`PortfolioManager` createdAt/`lastUpdated`/内部 trade id；`Trade.markAsSuccess` 的 `executed_at`（**写入 trades 表并参与 stats 排序！**）；base `_updateExperimentStatus`；`_forceSellAllRemaining`/`_executeBuy/_executeSell` 无 timestamp 时的 `Date.now()` 兜底；`stop()` 快照时间；`portfolio_snapshots.updated_at`（token status buffer `new Date()`）；`replayYield` now（观测） | 固定/注入 `Clock`；对决策/落库字段（executed_at、updated_at、status 时间）录制或提供 clock 注入策略；`perf`/日志时间不参与语义对拍 |
| 19 | UUID / RNG | `TradeSignal.id`、`Trade.id`（`uuidv4`）；PM `generatePortfolioId`（`portfolio_${n}_${Date.now()}`，覆盖 `_portfolioId`；不落 DB）；PM 内部 trade id（`trade_${Date.now()}_${Math.random…}`，不落库）；`sha1Hex`（确定性）；无其它 `Math.random`（BacktestEngine 提供 config.id → base 不生成随机 id） | 注入确定性 `IdGenerator`（顺序 UUID5/计数器映射）或对拍忽略/映射 id；`portfolioId` 不暴露在行中但日志/内部引用需一致 |
| 20 | 网络/外部 API | 回测本身仅 DB HTTP（supabase）；legacy 路径可能触达 NarrativeDirectCaller/PreBuyCheckService/SameNarrativeLeaderService/GMGN 等外部 API（Gate 0 停用）；`factorMode` 门链零 Jev/零外部；无链上 RPC | 对拍禁止外部网络：mock 全部服务/录快照；legacy 路径未迁则 fail-fast 或注入录制 |
| 21 | 进程级 static 状态 | FA rosters、narrative override/config、marketFeed enabled、fresh profiles、TPA cache、Jev/PreBuy 服务缓存 | 每个 fixture 独立进程或显式 reset/注入；记录加载顺序（同一 fixture 多回测会继承 static 名单，§12） |
| 22 | 排序/时间顺序副作用 | JS `Array.sort` 稳定；Map/Set 插入序；`Promise.all` 并发完成序（吸收/日志/行顺序） | Rust 使用保序容器；并发池结果按输入序；需对拍处录制顺序或规范化 |

### 7.2 非确定性危险点清单（对拍前必须处置）

1. **窗口 token_create 并发吸收顺序**：`loadWindow` 两半 `Promise.all` 并发，`absorb` 在各自 leaf 完成时立即调用 → `collected` 插入序随 DB 响应时序变化 → `entries`/sidecar 条目顺序、`_tokenMeta` 写入序、日志 `<p> 窗口 token_create` 顺序、后续 `_tokenMeta.keys()` 顺序（addresses 列表→chunk 分组→count 查询顺序）**非确定**。结果集合本身不变（按地址 key），但 sidecar 重放顺序/frozen parity 要求冻结该顺序（录制 sidecar 或 Rust 改为确定性合并顺序并登记 divergence）。
2. **同 block_time 重复 token_create 取最早**：相等时间保留先 absorb 行；并发分支/DB 页序不定 → 可能导致选中不同 payload（同一 token 多次 create 事件）。建议 fixture 避免等时重复或录制。
3. **源实验元数据分页 `order('created_at')` 无 tie-breaker**：相同 created_at 行跨页可能漂移/重复/丢失（offset 分页）。
4. **graduation 事件同 tsMs 顺序**：全局 `sort(tsMs)` 稳定但依赖批序/批内 DB 序 → 同刻多事件消费顺序不定；`_graduationEvents` 顺序影响 `_gradEvtIdx` 处理与卖出先后。
5. **`Trade.executed_at` 墙钟 + stats FIFO tie**：§5.4；`Trade.markAsSuccess` 写真实时间 → trades 行非确定；同 created_at 交易顺序靠 executed_at（墙钟）→ id（uuid 随机）→ stats 可能漂移。固定 Clock/ID 或录制 trades 行/只对拍统计前排序键。
6. **UUID**：signals/trades 主键随机 → 行 id 不可直接 bit 对拍；需要确定性 ID 生成器或映射对拍（按业务键/顺序映射）。
7. **`config.strategyResolved.resolvedAt` / sidecar `savedAt` / `stats.calculatedAt` / `experiments.*_at` / token updated_at**：墙钟 ISO 字段（语义/非语义混合）。
8. **`PortfolioManager` 内部 `Date.now()` 与 `Math.random`**：PM 持仓 `lastUpdated`、内部 trade 记录（不落库）、`portfolioId`；若实现复用，须锁定不影响落库字段（`executed_at` 例外来自 Trade 实体）。
9. **并发池与日志顺序**：`_mapPool` 结果按输入序，但 DB 请求并发、日志顺序/进度日志（每 200 chunk）与错误先到顺序不定；JS `Promise.all` rejection 取最先 settle；Rust 需定义确定性错误优先级（建议按输入索引取首个错误，与「结果按输入序」一致，但 JS 实际为 first observed——失败 fixture 需录制）。
10. **`console.error('[MEM-MISS-DEBUG]')`**：`signalGateReal` mem pull 空返回时打印调试行（stdout/stderr，非 logger 文件？）；日志噪声/顺序。
11. **`flap-p0-fit-cache-v1.jsonl` 并发 append**：同窗多臂并行跑批共享文件；FA 声明输出 bit-identical，但写入竞争/行序/截断风险需处理（或每个回测独立缓存/只读）。
12. **`_roundLedger` 中 `buyTime` 兜底 `Date.now()`**：仅当 `_executeBuy` 收到 `timestamp=null`（正常总是传 nowTs）→ 正常不可达；测试单测直接调才触发。
13. **`_forceSellAllRemaining` lastTs 兜底**：空 ticks 时 `Date.now()`（空回放仍写 stats 0）；fixture 空回放需固定。
14. **`stop()` 墙钟快照**：mid-run stop 时 super._createPortfolioSnapshot 无虚拟参数→Date.now()；且 buffer pending snapshot 不 flush（§4.5）。
15. **动态 `require` 懒加载副作用**：首次 require 模块缓存、`getAvailableFactorIds` 构造 FA 探针；不影响决策但影响初始化时间/静态名单状态。
16. **`_tokenMeta` 写入序对下游**：`_loadTokenMetadataFromEvents` entries 顺序；`_loadTokenMetadataFromCaseSet` 按 id asc 稳定；source 按 created_at asc（tie 不稳）。`_preloadNarrativeRows`/TPA preload 遍历 keys 顺序影响日志/查询批顺序，通常不改结果集合。

### 7.3 建议 fixture schema 与录制协议（M2）

`rust/fixtures/backtest/<slice>/<id>.json`（大窗口/真实 DB 录制只在 182，登记 `fixture-index.json`）：

```json
{
  "fixtureId": "bt-t3-window-universe-001",
  "slice": "M2-T2",
  "baselineCommit": "093732b3",
  "versions": { "PT": "PT333", "SPT": "SPT8", "FP": "FP183", "CF": "CF1", "AF": "AF3", "BPF": "BPF3" },
  "config": { "experiment": { "id": "...", "config": { "...": "完整 config（可脱敏/稳定 id）" } },
              "defaultConfig": { "...": "config/default.json 相关段快照" },
              "frozenEnv": "1|unset",
              "clockFixedMs": 1700000000000,
              "idSequence": ["sig-1","trade-1", "..."] },
  "dbScript": [
    { "op": "query", "table": "wss_events", "shape": { "kind": "token_create", "platform": "fourmeme", "gte": "...", "lte": "...", "countExact": true, "limit": 1000 }, "response": { "count": 3, "data": ["..."] } },
    { "op": "caseMembersPrecheck", "rows": ["..."] },
    { "op": "strategyLibraryRow", "row": { "id": "...", "name": "...", "version": 185, "definition": { "...": "..." } } },
    { "op": "insert", "table": "strategy_signals", "rows": ["..."] },
    { "op": "update", "table": "experiments", "payload": { "status": "..." } }
  ],
  "fs": { "cacheDir": { "files": [ { "path": "scope/fourmeme.jsonl.gz", "sha256": "..." } ] } },
  "rosters": { "smartBot": ["0x…"], "sniper": [], "copy": null, "famous": [], "famousBehavior": {}, "notorious": [], "smartMoney": [], "machine": [], "gmgnProfiled": [], "sybil": [], "cheatCrew": [], "freshWalletWinrates": {} },
  "ops": [ { "op": "startReplay" } ],
  "expect": {
    "ticksCount": 1234,
    "tokenMeta": { "0x…": { "...": "九键" } },
    "signals": [ { "seq": 1, "token": "0x…", "created_at": "...", "signal_type": "BUY", "metadata": { "...": "..." }, "updatesApplied": { "…": "…" } } ],
    "trades": [ { "token": "0x…", "direction": "buy", "created_at": "...", "executed_at": "<normalized or frozen>", "input_amount": "...", "output_amount": "...", "unit_price": "...", "metadata": {} } ],
    "snapshots": [ { "snapshot_time": "...", "total_value": "...", "cash_balance": "...", "metadata": "..." } ],
    "tokenStatuses": [ ["0x…", "monitoring"], ["0x…", "bought"], ["0x…", "sold"] ],
    "experimentStats": { "...": "..." },
    "metrics": { "totalTrades": 0, "successfulTrades": 0, "failedTrades": 0, "totalSignals": 0, "executedSignals": 0, "processedDataPoints": 0, "debounceFired": 0, "debounceSuppressed": 0 },
    "counters": { "dustTicksSkipped": 0, "faPruned": 0, "preFilterSkipped": 0, "replayYield": { "yields": 0, "maxGapMs": 0 }, "multiplicities": { "blockClock": { "...": "stats" } } },
    "logsMustContain": ["回放完成", "收益统计已写入", "事件循环让出=…"],
    "logsMustNotContain": ["[ERROR]", "落库失败", "因子门异常"]
  }
}
```

要点（与 M1 fixture 规则一致）：
- **输入按「查询指纹 → 响应」录制**（含 count/head/无序/keyset/范围参数），而不是只录表；因为同一表多种形状（count exact vs keyset vs head 1 vs probe 1 vs anchor exists）都要对拍；frozen 缓存路径则直接给缓存目录字节（或由 warm 录制脚本产出后供 frozen fixture 引用）。
- **JS oracle 录制必须用可固定/可映射的墙钟与 UUID**：建议 `record.cjs` 对 `Date.now` 与 `uuidv4`/`crypto.randomUUID` 注入 deterministic 序列（按调用点区分 `clock` 与 `id`），或明确标记非决定字段并在比较器做规范化（但 `trades.executed_at` 非纯噪声——参与 stats 排序，必须固定或录制）。`scripts/rust-parity/` 当前仅有 compare（M1 标注），M2 前需补 record/replay（可先用 test 内 mock harness 产出）。
- **录大窗口**：在 182 对代表窗（w1~w4/金狗子集/大窗口 `maxTickRows` 放宽）跑 `run-backtests-parallel` 的 warm 一次生成 tick cache + sidecars，录制 `config`、DB 响应摘要（或直接用 cache 目录）、关键输出（signals 业务键/metadata、trades、snapshots、stats、metrics、counters、log 锚）。列出 sha256 入 `fixture-index.json`（大文件不进 git）。
- **比较口径**：非浮点（id 经映射后）逐位；浮点 1e-9；Decimal 现金/余额/金额按字符串/十进制精确比较（放宽容差会掩盖费用/舍入差异）；metadata 全量键对比（缺失≠null）；数组顺序（消费顺序、门行顺序、信号序列）逐位一致。

---

## 8. 边界、反例与差分 fuzz 目标（全部来自探针/单测实测）

### 8.1 实测数值/分支例表（JS 语义锁定）

| 主题 | 输入/操作（Node 探针或测试实测） | 实测输出/行为 |
|---|---|---|
| `buildWindowCacheScopeKey` | `2026-12-05T03:19:14Z` ~ `2026-12-07T00:00:00Z` | `win-20261205t031914000z_20261207t000000000z`（测试 J4：`win-20261114t000000000z_20261115t000000000z`） |
| `buildCaseCacheScopeKey` | `'ABCD-1234'` | `case-abcd-1234`（uuid 小写归一） |
| `compareByChainOrder` | `null/1`；`'100','2'` vs `100,10`；同 block 同 li id 2 vs 8；全同 | `-1`；`-8`；`<0`；`0` |
| 凑凑案排序 | raw ids `[3412232(125638570/210),3412243(125638573/180),3412245(125638573/182),3412246(125638571/90),3412248(125638575/10)]` | sort → `3412232,3412246,3412243,3412245,3412248`；id 序反证 3412243 先于 3412246 |
| `filterTokenMetaByAddresses` | Map keys `[0xaaa,0xbbb,0xCCC,0xddd]`, want `['0xDDD','0xaaa','0xzzz','0xY']` | `{before:4,kept:2,removed:2,missing:['0xy','0xzzz']}`；剩余 `['0xaaa','0xddd']` |
| `filterTickRowsByTokenSet` | rows 含 null/缺键；filter null/[]；rows=null | null/[] 返回原引用；rows=null→[]；大小写归一小写比较 |
| `ensureTicksBlockTime` | `[{timestamp:0},{timestamp:1700000000123,block_time:'x'},{timestamp:1700000000000},{timestamp:null},{block_time:'2020'}]` | 返回 2；分别 `1970-01-01T00:00:00.000Z`（0 合法）、保持 `'x'`、`2023-11-14T22:13:20.000Z`、null/已有不补 |
| `memPullTicksFromIndex` | 5000 行 anchor=末行；3500 anchor=null；3500 anchor=第 2000 行；同 `block:li` 重复 4 行；vt 同秒两块 anchor 1000/1449/1450 | `3300/3000/true`（head 0..299 + tail 2000..4999）；`3300/3000/true`；`2001/2001/false`；`4/4/false`；`[1]`/`[1]`/`[1,2,3]` |
| `memPull` 缺字段行 | `[{block_time:'2026-01-01T00:00:00.000Z'},{block_time:null}]` anchor=秒 | 缺 block_time 行 ts=Infinity 被排除（rows 1） |
| `tokenMetaFromCreatePayload` | 见 §3.1.d（含哨兵 stub） | 精确九键；`launchPriceBnb:'1e-8'`→null；`gradAmtBnb:0`→null；flap/gang totalSupply 哨兵原样 |
| `_stopLossHit` | pricePct=-30,timeSec=600：`(-30,1)`, `(-29.99,2000)`, `(0,600)`, `(0,600.1)`, `(-31,601)`, `(+0.01,999)`, NaN | `price`、`time`、`null`、`time`、`price`（双命中取 price）、`null`、`null` |
| `_calculateBuyAmount` | 见 §5.1.1 | `0.2 / 0.1 / 0.2 / 0 / 0.1 / 0.05 / 0` |
| `_evaluatePermanentBlock` | `'a AND b' {a:1,b:2}`；`'NOT loss' {loss:false}`；`'bad syntax ('`；`''` | `blocked:true reason:'永久阻断: a AND b'`；true；`{blocked:false,reason:''}` + 1 error 日志；false |
| 尘门（FA 实测） | 5 足额+4 尘交错喂同 token（`_test_backtest_dust_tick_gate` A/D） | 关=9、开=5（=只喂足额基准）、写反=4；`holders` 门关多算 4、门开=基准；主循环 6 行中恰线 0.001 不跳、0.00099 跳（B2）；缺省 `dustTickGate!==false`→true（B4） |
| 块时钟（`_test_backtest_block_clock` B） | S 为整秒，3 笔块 1000 + 1 笔块 1001 + 1 笔块 1002（S+2000），debounce 200/600 | 关：fires 2 次（第 4 笔后 fireTs=S+200；第 5 笔后 S+1200）；开：fires 3 次 fed=`3,4,5`，fireTs=S+200 / S+650 / S+1200；去抖 600：fires 2 次，首 fireTs=S+1000；卖确认窗 advance 序列 `6` 次 = 各 tickTs ×5 + `S+1000+0+1`；memPull as-of=S+200 截 3 行、S+650 截 4 行、无 vt 行回落 timestamp 截 4 行 |
| `tick_build_skip` B | 5 票（HELD/OUT/IN/BUSY/HNUL） | build 调用 `['0xHELD','0xHNUL']`；skip 调用 `['0xOUT','0xIN','0xBUSY']`；touch `['0xIN']`；sell `['0xHELD']`；毕业消费 tick 级 `[T0,T0+200,T0+300]` + 尾部 Infinity；开关关：5 票全 build、touch 仍 `['0xIN']` |
| 毕业回放（`_test_stop_loss_rules` F） | 4 行含窗口前后/缺锚；升序；消费指针 | 仅留 a；blockTimeMs 优先（10:00 而非 23:00）；缺锚 warn；装载后 `_graduatedTokens` 空；窗口后仅标记推进；卖失败 idx 不推进；`graduationSell` 形状 + evtTs + tick=null + 幂等后置 |
| 冻结缓存（`_test_backtest_load_fast`） | warm→frozen；缺失/损坏/形状不符；glaciation sidecar | frozen `source='frozen'` 行逐位相同、零 probe/fetch/anchor、不写文件；缺失/损坏 throw 对应文案；sidecar 读回 entries 顺序与值逐位相同；frozen `processedDataPoints` 恰计 30 |
| 触发子集（`_test_backtest_trigger_factor_subset`） | 主包买腿 92 键、全键、cheap 预筛、C4/C5 | 子集与全量逐键 `Object.is`；triggerOnly 补建全量一次并拿全量 tradeCount=7（非子集 99）；非 triggerOnly 不二次构建；mayTrigger=false 跳过；异常保守继续 |
| 统计 FIFO | A/B 票 + tie 例（§5.4） | A `{100,3,6,0}`；B `{0,1,0,1}`；stats `{2 票,1 胜,0 亏,50%,75%,+3,4,7}`；tie sell 先→200% |
| 手续费/估值 | 真实 PM 买卖探针（§5.1.3） | 买 0.1@0.5→cash 99.8995/pos 0.2/total 99.9995；半卖 0.1@0.25→cash 99.924375/pos 0.1/total 99.974375（余仓按 0.5 估值）；全清→cash 99.94925/pos 0/total 99.94925；round pnl −0.05 |
| 资金边界 | balance=0.1, amt=0.1, price=0.5 | `_calculateBuyAmount`=0.1；PM throw `Insufficient cash balance. Required: 0.1005, Available: 0.1`；`_executeBuy` `{success:false,message/reason/error同}`；无 trade 行；totalTrades=1/failed=1 |
| 卖信号探针 | cards=2/5、nowTs=5000、buyTime=1000、price=0.75、profit=50 | `sellPercentage=0.4`；`cardTrade={cards:2,before:5,after:3}`；signal row `created_at` ISO 5s；metadata 含全 trendFactors + sellPointType/sellGateLayer/sellDebounce；holdDuration=4（由 token.buyTime 算） |
| `_loadWssTicks` 探针 | 4 行混排 stripSender=true 窗[1000,5000] | 2 行（块 9/10）；字段逐键见 §3.3.a；tsRegressions=1 warn |
| 预载重叠（`_test_backtest_preload_overlap`） | 组 A 并发 + 失败传播 | ticks/narrative/ave/sniper/graduation/tpa3 全在飞；组 B 未跑；narrative/graduation/TPA 预载 reject 阻断；sniper 失败 fail-open 不阻；I 段 legacy/TPA 门真值表 |
| 平台并行（`_test_backtest_platform_parallel`） | 双平台 stub | A1/B1 两平台同时发起；直拉 afterId=0/priorRowCount=0；缓存/直拉单平台失败整体 reject；fresh 补计 5、stale 不补计 |
| 写缓冲（`_test_backtest_write_buffer_async` 50 断言） | A~P | swap/serial/await/merge/空批/降级/meta 保留/坏行隔离/批 100 vs 500/瞬断重试/并发帽/确定性不重试/耗尽不降级/throw 重试 |
| 冻结模式源码锁 | `_test_backtest_tick_build_skip` C1-C6；`_test_backtest_block_clock` C1-C11 | `blockClock !== false` / `tickBuildSkip !== false` / `dustTickGate !== false`；tickNow 接线；predicate 仅 1 处；五处恒全量无 predicate；`_sellConfirmDebouncer.advance(tickTs)` 恒整秒 |
| `source` 通道分页 guard | 代码 L1437 | `from += 500; if (from > 2000*500) throw`：第 2001 页（offset 1,000,000）短页 break 接受（最多 1,000,499 行）；满 500 行才 `1,000,500 > 1,000,000` throw（边界 fixture 列入 T2） |
| Case 前置 limit | 代码 L374-391 | `.limit(1000)` 无分页（§3.1.c quirk） |
| `_loadTokenMetadataFromCaseSet` count null | 代码 L1646-1664 | count null → 分页不执行、对账 0!==0 false、静默空集（§12） |
| window 二分边界 | 代码 L1571-1579 | 叶子判 `endMs - startMs < 1000`；恰 1000ms 仍二分（左 500ms/右 499ms） |
| source 元数据 `createdAtSec` 0 | 代码 L1422 | `row.created_at ? new Date(...) : null`（created_at=ISO epoch 1970 仍 truthy 字符串→0） |

### 8.2 差分 fuzz 目标（QA 必做，零 DB 零网络）

1. **排序/过滤/纯函数**：随机 tick 行（含 null/缺键/字符串数字/重复 block:li/非单调 block_time）对拍 `compareByChainOrder` 排序稳定结果、`filterTokenMetaByAddresses`、`filterTickRowsByTokenSet`、`ensureTicksBlockTime`。
2. **`memPullTicksFromIndex`**：随机序列（vt/timestamp/block_time 混合、同刻重复、超帽、无锚、锚=0/负/NaN、未知 token）；与旧线性参考逐位对拍（JS 测试 C3 已用 seed=123456789 80 例；Rust fuzz 扩大并加缺失 vt/坏 block_time 边界）。
3. **token-create-meta / token 元数据三通道**：随机 payload（缺键/null/0/字符串/负值/大数/类型错）+ 平台（fourmeme/flap/gang/未知/null）；窗口二分树随机 count 分布（0/≤1000/>1000/叶子超限/对账失配）；Case 分页/形状防线。
4. **BacktestTickCache 状态机**：随机文件系统事件（缺失/损坏/截断/撕裂尾/delta 删除/回缩/探针 null/探针 throw/anchor 不存在/forceRefresh/frozen）与随机拉取增量 → 断言 source 状态、最终行序（id 升序）、meta 字段、文件原子性/不删缓存约束；复刻 `_test_backtest_tick_cache` G/R/S 全场景。
5. **BacktestWriteBuffer 并发交错**：随机 add/flush 时序（swap/chain/空批/同信号多更新/跨批更新/批内坏行/瞬断错误序列）→ 断言写库调用序列、metadata 累计全量、批大小 100/500、并发帽与重试次数。
6. **主循环事件序**：合成 ticks + stub FA/strategy/pool，随机注入 dust/build-skip/held/buying/out-of-window/burst/stall/premise/graduate/FP pending；断言调用序（yield→stall→advance→snapshot/prune→register→burst/premise→processTick(dust)→build/skip→分支→shop→scan→graduation→progress flush→cleanup→force sell）与计数。重点对拍 continue 后的 `perf` 累计不丢段、C 类三段保留。
7. **买/卖路径决策表**：随机 legs/因子/门结果/市场状态，在注入确定性门层 oracle 下对拍：normal skip、writeNormalSignals、signalGateReal 开/关、FP retry（expired/eval/pass/reject/condition 翻假）、premise 让位/unanchor/revert、T110、硬出口顺序、卡片 sizing、冷却/累计锁、毕业补卖、stop/pause。
8. **交易与账本算术**：随机金额/价格（含极小/极大/20 位 Decimal/边界余额）对拍 `_calculateBuyAmount`、PM 买/卖/部分卖/费用/均价/估值/round ledger/完成对/卡账本，以及 stats FIFO（含多腿归并、epsilon 桶、tie 排序）。用 `decimal.js` 原版 oracle（或固定高精度参考）；注意 `toNumber()` 往返。
9. **完整回放 oracle**：由 JS 录制（或 live fake harness）小规模合成 tick 流（几百 tick、多 token、多阶段）的全量输出；Rust 重放逐信号/metadata/交易/快照/stats 对拍；再对 182 真实窗口录制大 fixture（warm/frozen 双模式）。
10. **配置矩阵**：所有 `backtest.*` 开关组合校验 fail-fast/互斥/默认；非法值（字符串/0/负/NaN/数组/对象）与 JS 真值语义（`=== true/false`、`!== false`、`??`、`||`）逐项锁定。

---

## 9. 与 M1 已迁 crate 的接口映射建议与 crate 边界

### 9.1 映射表（JS 组件 → Rust crate / API 建议）

| JS 源 | 建议归属 | 建议 Rust 接口/契约（要点） |
|---|---|---|
| `block-clock.js` | richer-core（M1 已迁） | `BlockClock::{new,time_of_value,annotate,check_cadence,stats,block_interval_ms}`；M2 直接调用；`TimeMs=f64`；tick 模型扩展 `vt: Option<f64>` |
| `replay-yield.js` | richer-core（M1） | `ReplayYielder::{new,tick,complete,maybe_yield,stats}`；M2 主循环顶部调 `maybe_yield`（决策中性；观测 `yields/maxGapMs`）；`slice_ms` 默认 8；`None` vs `Some` 缺失语义 |
| `TickDebouncer.js` | richer-core（M1） | virtual 路径：`touch_virtual(token,tick,touch_ts:Option<TimeMs>)` + `advance(now_ms)`；构造函数 `debounce_ms:Option<f64>`/`max_wait_ms:Option<f64>`（保留 None 语义）；到期即结算 `fireTs=min(lastTouch+debounce, burstStart+maxWait)`；回调可借 `FnMut`/事件队列（M2 纯单线程） |
| `SellConfirmDebouncer.js` | richer-core（M1） | virtual：`touch(token,tick,leg_opts)`（tick.timestamp 起算）+ `advance(now_ts)`；`fire_ts=now_ts`（推进时刻！非到期）；`info` 快照 `{startTs,ticksSeen,debounceMs,minTicks,maxWaitMs,forced,typeKey}`、`tickIdentity`（tx_hash/txHash + log_index/logIndex）；`seenKeys` 上限 minTicks+1 |
| `sell-debounce.js` | richer-core（M1） | `resolve_sell_leg_debounce(strategy, type_key)`、`sell_debounce_bypass_trace`、`sell_debounce_fire_trace`、`summarize_sell_leg_debounce`、`max_sell_debounce_ms`、`sell_debouncer_ctor_params(mode,on_fire)`、`retired_sell_debounce_keys(ws_section)`；非法配置 throw/Err 文案见 core spec |
| `BuySignalThrottle.js` | richer-core（M1） | `new(cooldown_ms?, max_per_token?, cooldown_ticks?)`；`admit(token, now, tick_count?)`；`unanchor(token, emission_ms)`；`clear()`；语义见 core §9 |
| `FpRetryTracker.js` | richer-core（M1） | `new(Option spacing_ms=200, Option horizon_ms=30000)`；`register/pending_of/note_skip/tick_check/record_result/clear/clear_all`；`now` 全入参；回测传 `tickNow` |
| `platforms.js` | richer-core（M1） | `resolve_platforms(&str)->Vec<&str>`（'both'→fourmeme+flap，'gang'→gang，flap→flap，else fourmeme） |
| `ConditionEvaluator.js` | richer-strategy（M1-T1） | `collect_factor_keys(cond)`、`extract_buy_range(cond)`、`evaluate`/`evaluate_tri`；Backtest 用 collect/extract + StrategyEngine 内部用 |
| `StrategyEngine.js` | richer-strategy（M1-T2） | `load_strategies(configs, available_keys, prebuy_keys, gmgn_keys)`；`evaluate(factors, token, ts, token_data, action_filter, opts{exclude_ids})`；`may_trigger(...)`；`evaluate_condition`；`get_all_strategies`；装载后 Strategy 形状（含归一化字段）见 T2 spec |
| `entry-premise.js` | richer-strategy（M3 per core 表；依赖 ConditionEvaluator） | M2 需要 `is_premise_fail_leg` / `resolve_engine_premise` / `resolve_premise_leg_ids` / `premise_leg_yields` / `premise_overdue` / 求值器；建议随 M2 或 M3 优先落地（BacktestEngine 基类逻辑调用） |
| `FourMemeFactorAggregator.js` | richer-fa（M1-T4） | M2 用 FA 完整 API：`process_tick(tick, emit_factors=false)`、`register_token`、`build_factor_map(addr, now)`、`build_trigger_factor_map(addr, now, needed_keys)`、`should_skip_tick_build`、`get_token_state`、`prune_stale_tokens(max_age, held, now)`、`set_pre_filter`、`get_pre_filter_skipped`、`get_factor_keys`、`set_market_feed_enabled`、`set_burst_crew_ring_enabled`、`set_fresh_wallet_profiles`、静态 roster loader（注入式）、`TRIGGER_CHEAP_KEYS`；持仓/入场 API：`set_buy_state/clear_buy_state/mark_buy_fire/clear_buy_fire/mark_bought_by_point_type/mark_entry_activity/mark_entry_weak_zhuang/mark_last_exit_kind/mark_last_exit_weak_zhuang/mark_rebought/arm_burst_cooldown/get_burst_cooldown_view/clear_burst_cooldown/get_first_block_buyer_exit/clear_first_block_buyer_exit/get_post_fill_buy_stats/get_post_fill_wash_stats/get_post_fill_rt_wave_stats/get_slam_no_cover_exit/note_graduation/set_ narrative/clear_narrative/entry premise APIs/revert_entry_anchors` 等（逐项见 FA 切片 T4a~T4i） |
| `FactorBuilder.js` | richer-fa（随 M1-T4 / M2） | `build_factor_values_for_time_series(factors) -> trendFactors`（白名单与序列化见 JS L18-719）；`build_pre_buy_check_factor_values(prebuyResult)`；`get_available_factor_ids()`（由 FA 键集提供，避免反向依赖） |
| `gate-layer.js`（买侧统一门层决策核） | richer-analysis（M3） | `resolve_gate_activation(policy)`、`gate_usage`、`fp_effective_pass`、`gate_layer_bp_plan`、`decide_gate_layer`、`build_gate_layer_section`、`cheat_gate_info`；M2 通过 trait `GateOrchestrator` 调用，输出段 `factorCheck/tpaGate/actFrontGate/cheatCheck/buyPoint/gateLayer` |
| `point-type-router` / `sell-point-type-router` / `factor-pre-buy-check` / `factor-responders` / `act-stage` / `cheat-grade` / `CheatCheckService` / `BuyPointCheckService` / `tpa-gate` / `tpa-conviction` | richer-analysis（M3） | M2 需注入这些门的评估器（准备门层快照、按 policy 激活集裁剪、anchorMs as-of、persist=false、pullTicks 内存）；精确行为由 M3 spec 提供；`assertPointTypesValid`/`resolvePointTypeOverride`/`effectivePointTypeActive`/`resolveSellPointTypeOverride` 等启动校验在 M3 |
| `factor-sell-filter.js` / `sell-gate-layer.js` / `sell-point-type-router` / `stall-sell-leg.js` / `burst-cooldown-exit.js` / `profit-lock-exit.js` / `market-maker-types.js` / `mm-shape-monitor` / `entry-small-sell-bundle-exit` / `dip-bounce-exit` | richer-analysis（M3） | M2 卖路径调用 `judge_sell_gate_layer`、`resolve_sell_leg_debounce`（core）、`is_stall_sell_leg`/`classify_exit_kind`/`stall_trigger_context`、`evaluate_burst_cooldown` 等；M3 之前用 trait/录制 oracle |
| `AbstractTradingEngine.js`（回测使用部分） | richer-engine（M5） | 需在 M2 提供等价纯逻辑或共享 crate：策略包解析（DB→数据）/策略数组校验、`_gateLayerEvaluate` 编排、`_signalGateExcludedIds`/`_sgRecordTrigger`、`_fpRetry*`、`_factorGateEvaluate/_actFrontGateEvaluate/_cheatGateEvaluateBinary/_bpGateEvaluate`（过渡接口）、`_premise*`、硬出口 `*_Hit/*_Strategy`、`_factorSellFilterEvaluate`/`_sellDebounceTypeKey`、`_updateSignalStatus/_updateSignalMetadata`（回测覆写）、`_updateExperimentStatus`、`_getAllHoldings/_getHolding`、`_createPortfolioSnapshot`；建议抽 `richer-engine::abstract` 或 `richer-backtest` 内实现并由 M5 复用（避免双份漂移） |
| `PortfolioManager` / `TokenPool` / `Trade` / `TradeSignal` / `ExperimentDataService` | richer-engine（M5）/ M6 数据层 | M2 需要精确交易账本（费用 0.005/均价/估值/圆整/Decimal）、TokenPool 状态机（status/markAsBought/markAsSold/round/completedPairs/strategyExecutions/cooldown）、Trade/TradeSignal 行形状与 ID；建议 M2 先落 `richer-backtest::ledger` 纯账本 + `TokenPool`/`entities` 纯模型（或提前提取到 richer-core/richer-engine），以 fixture 锁死；DB 写入通过 `WriteSink`/`DbClient` trait |
| `ExperimentDataService.saveToken/updateTokenStatus` | 数据层/`richer-supabase` | M2 落库适配器；或直写 sink 复制行形状（§5.2.3） |
| `ExperimentStatsService` | richer-backtest（M2） | 纯算法 `calculate_token_pnl` / `calculate_stats_from_returns` + 可注入 `TradeFetcher`（分页查询录制） |
| `BacktestTickCache` | richer-backtest（M2） | 建议拆纯状态机 `TickCacheState`（输入：meta/data/delta 元信息 + 探针结果）与 `CacheStore` trait（fs 原语：读/写/rename/stat/rm）；保留 meta 校验/delta 侧车/frozen 规则/错误文案；`get_or_fetch` 参数与返回 `{rows, source}` 精确映射 |
| `BacktestWriteBuffer` | richer-backtest（M2） | 队列/合并/过滤 acc/flush 四阶段/重试分类/批限/worker 池；`DbWriter` trait（`insert(table, rows)`、`update(table, payload, filters)`）+ 可注入 clock/sleep（测试不真 sleep）；保留错误文案与 warn/error 级别口径 |
| `run-backtests-parallel.cjs` / `plan.cjs` / `tmp-run-backtests-serial.sh` / `tmp-check-running-backtest.cjs` | richer-cli（M2 切换） | 建议 Rust CLI 子命令 `backtest run-many` + planner 纯函数（已由 M1? `_test_backtest_parallel_runner` 仅 JS）；闸门（git/HEAD/clean/version/DB 无 running backtest/目标 backtest/唯一 id）、进程 spawn `main.js start-experiment` 或直调 rust 引擎、env `BACKTEST_TICK_CACHE_FROZEN=1`、超时 kill、日志完整性、done/summary 协议 |
| `token-create-meta.js` | richer-backtest（M2） | `token_meta_from_create_payload(platform, payload, block_time)`；FLAP/GANG total supply 常量注入（`1e9`，不得 require collector；见 core spec 归属表） |
| 纯工具（`compareByChainOrder`/filters/scope keys/memPull/ensureBlockTime） | richer-backtest（M2） | 直接落 `richer-backtest::pure`（零 IO）；`sha1Hex` 用 sha1 crate；保持 JS `String` 归一/比较语义 |
| `Logger` | 横切 | 可注入 `Sink`/trait；保留日志关键文案锚（§5.5）供完整性检查 |

### 9.2 关键边界与阻塞判断

- **硬依赖顺序**：M2 完整端到端回测需要：M1-T1/T2（策略/条件）✅已迁 → M1-T4（FA 全部切片，尤其 T4a~T4h 的 `buildFactorMap`/trigger map/持仓 API/名字名单注入/注水）进行中 → **M3（门层/点位类型/卖过滤/stall/burst/premise/tpa）尚未开始**。M2 主线（装载/主循环/交易/落库/统计/跑批）可以在 M3 之前用 **trait + 录制 oracle** 实现大部分；但 `signalGateReal=true` 门链、点位类型 normal 丢弃、卖过滤/硬出口判定（基类 M3 依赖）的完整对拍需 M3 落地，或在 M2 切片内先落 M3 的纯函数子集（需 Lead 同意，否则 M2/M3 边界会扩散）。
- **M5 账本依赖**：`PortfolioManager`/`TokenPool` 未迁（M5）；但 M2 的输出（trades/snapshots/stats/round ledger）完全由它们决定。建议把「回测成交账本 + TokenPool 状态机 + Trade/TradeSignal 行模型」作为 M2 内的确定性纯模块先落地（以本 spec §5 探针+`_test_holdings_replay_precision` 等作 oracle；注意后者实为 live `_loadHoldings`，只作 PM 费率/Decimal 参考），并设计成 M5 可直接复用；否则 M2 会因等待 M5 阻塞。
- **`AbstractTradingEngine` 共享逻辑**：门层编排/前提/硬出口/卖过滤包装目前在基类，回测与 live 共享；Rust 化时应抽到共享 crate（`richer-engine` 或 `richer-backtest` 的共享模块）避免两套实现漂移（§12-3）。
- **性能**：Rust 回放需保持 JS 的缓存/子路径（trigger subset/cheap prefilter/tick build skip/FA prune/block-clock）语义；性能目标与 benchmark 口径 OPEN-QUESTION（可参考 FA spec Q11；M2 建议锁「同机同窗口回放墙钟 ≤ JS 或绝对预算」+ 内存）。

---

## 10. 切片拆分建议（M2-T1 .. M2-T9 可实施顺序）

> 每片要求：① 零真实 DB/网络单测（IO 用 trait/fake）；② 现有 JS 单测作为 oracle 重放；③ fixture 登记 `rust/fixtures/backtest/<slice>/`（大 fixture 182 录制 + sha256 入 `fixture-index.json`）；④ 与 JS 严格对拍（非浮点逐位；浮点 1e-9；Decimal 精确）；⑤ 不碰其它切片语义；⑥ M2 任何跑批前按红线 15 打印并断言版本（PT/FP/主包版本）。

| 切片 | 范围（JS 锚） | 依赖 | 交付/验收（测试 + fixture） |
|---|---|---|---|
| **M2-T1 纯函数与配置层** | `compareByChainOrder`、`filterTokenMetaByAddresses`、`filterTickRowsByTokenSet`、`buildWindowCacheScopeKey`、`buildCaseCacheScopeKey`、`memPullTicksFromIndex`、`ensureTicksBlockTime`、`sha1Hex`、`token-create-meta`、config 解析/默认值/互斥校验（§2.3/2.5 纯判定）、`_usesLegacyPreBuy`/`_isTpaGateActiveForLoad`/`_calculateBuyAmount`/`_pointTypeCardQuotaFor`/`_stopLossHit`/`_evaluatePermanentBlock`/`resolvePlatforms` 接线（core 已有） | richer-core（jsnum/Decimal/sha1）；无 IO | 测试：`bt_chain_order_*`（`_test_backtest_chain_order` 14 断言）、`bt_token_filter_*`（A~F，D7/F8 按 8 导出更新测试口径单列 divergence）、`bt_scope_key_*`、`bt_mem_pull_*`（`_test_backtest_mem_pullticks` 11 断言 + C3 随机对拍）、`bt_token_meta_create_*`（含哨兵常量注入）、`bt_config_parse_*`、`bt_stop_loss_hit_*`、`bt_buy_amount_*`、`bt_perm_block_*`。fixture：`bt-t1-chain-001`、`bt-t1-filter-001`、`bt-t1-mempull-001`、`bt-t1-config-001`、`bt-t1-tokenmeta-001`。 |
| **M2-T2 数据源与缓存状态机** | `BacktestTickCache` 全状态机 + delta 侧车 + frozen + meta/sidecar 读写 + 路径/原子写；`_tickSourceQuery/_tickScopeEq` 形状；`_fetchHeadTickId/_probeIncrementalTickId/_anchorRowExists/_fetchPlatformTicksRows/_mapPool/_loadRawTickRows`；`_loadTokenMetadataFromSourceExperiment/_loadTokenMetadataFromEvents/_loadTokenMetadataFromCaseSet` + `_tokenAddressFilter`；`_loadGraduationEvents` + sidecar；DB 查询形状/重试/护栏/二分递归 | richer-supabase/DB 抽象；M1 minimal fs trait；T1 | 测试：`bt_tick_cache_*`（`_test_backtest_tick_cache` 83 断言、`_test_backtest_load_fast` A/B/C/D）、`bt_load_pool_*`（28）、`bt_platform_parallel_*`（21）、`bt_window_universe_*`（43）、`bt_case_channel_*`（36）、`bt_source_meta_*`、`bt_graduation_load_*`（`_test_stop_loss_rules` F1）、`bt_axis_tick_object_*`（quote_token/sender strip/ts regressions）。fixture：录制 DB 响应剧本 + 临时 cache 目录字节 fixture（`bt-t2-*`）。 |
| **M2-T3 装载管线编排** | `_runLoadPipeline`（组 A/组 B/失败传播/skip 日志）、blockClock annotate + cadence ERROR、`_tokenTickIndex`、`_buildEarlyReplayIndex`、TPA 预载/注入、叙事预载/注入、sameName/sniper 预载（legacy stub/注入）、`_preloadNarrativeRows` 常量注入；`ensureTicksBlockTime` 接线 | T1/T2；FA 部分接口与 TPA/叙事/NarrativeCaller trait；M1 core BlockClock | 测试：`bt_preload_order_*`（`_test_backtest_preload_overlap` 60）、`bt_block_clock_wiring_*`（`_test_backtest_block_clock` B/C6、`_test_bt_tpa_tick_time` 12）、`bt_narrative_preload_*`（`_test_backtest_trigger_leg` A/B/D）等；fixture：`bt-t3-pipeline-001`（含各并行/失败分支）、`bt-t3-tpa-ticktime-001`。 |
| **M2-T4 主循环骨架与机制** | `_runMainLoop` 全序（yield→stall 追赶→debounce advance/drain→30s 快照/prune→注册/复流→burst/premise 扫描→dust→build/skip→分腿/硬出口挂点骨架→止损扫描→graduation consume→进度/异步 flush→收尾追赶/drain/强平/flush/finally）；`_registerToken`（含 tokens 落库行/FA 参数）；`_consumeGraduationEvents`/`_emitGraduationSell`；`_forceSellAllRemaining` 骨架；`_buildFaPruneProtectedSet`；`stop()`；`getStats`；`metrics`/`perf`/计数 | T1/T2/T3；M1 core debouncers/replay-yield/FA prune/trigger；硬出口/前提/卖路径可用窄 trait stub 先接 | 测试：`bt_main_loop_order_*`（`_test_backtest_dust_tick_gate` B、`_test_backtest_tick_build_skip` B、`_test_backtest_fa_prune` E/H5、`_test_backtest_block_clock` B、`_test_backtest_perf_probe`、`_test_replay_yield` C/D 语义）、`bt_graduation_replay_*`（`_test_stop_loss_rules` F2~F4）、`bt_stop_semantics_*`。fixture：`bt-t4-loop-001`（合成 tick 剧本全调用序）、`bt-t4-prune-001`、`bt-t4-graduation-001`。 |
| **M2-T5 买路径与门链接口** | 策略数组组装/`loadStrategies` 4 键集/`_buyTriggerKeys`/`_triggerCheapKeys`/`_sgExcludedIds`/`_cumLossLockPct`；`_runBuyEvaluation`（早退/cheap 预筛/trigger map/triggerOnly）；`_evaluateBuyPath` 全段（T110、叙事 legacy 短路/直调/P4b/龙头、preBuy legacy、permanent block、GMGN 快照条件、pointType 预分类/normal skip、signalGateReal 统一/旧门链编排、fpRetry glue/resume、成功副作用、metadata/落迹、毕业补卖）；`signalGateReal` 服务构造/门层 trait | T4；M1-T1/T2；M1-T4 FA；M3 门层/点位类型接口（trait + oracle）；legacy preBuy/narrative/GMGN 按 §12-1/2 裁定（stub/fail-fast） | 测试：`bt_buy_path_*`（`_test_backtest_skip_normal_signal` 15、`_test_backtest_trigger_factor_subset` C/D 18、`_test_backtest_trigger_leg` C 12、`_test_backtest_narrative_gate` 12、`_test_fp_retry_gate`、`_test_buy_phase_routing`、`_test_static...`、`_test_permanent_block_cache`、`_test_signal_gate_engine` 过渡接口）；fixture：`bt-t5-buy-001`（normal/非 normal × writeNormalSignals × 门过/拒/fpRetry）、`bt-t5-skip-normal-001`、`bt-t5-resume-001`。 |
| **M2-T6 卖路径、硬出口与卖过滤** | `_evaluateSellPathAt`/`_onSellDebounceFire`/`_reconfirmAndSell`/`_emitSellSignal`（卡牌 sizing/冷却/累亏/锁/sellGate 留痕）；硬出口（firstBlock/noBuy/slam/postFillWash/postFillRtWave/stopLoss/毕业/强平）调用与 strategy 形状；stall 扫描、burst 扫描、premise 扫描/确认/apparel 撤回合；sell-filter/sell-point-type 包装；`_premiseGateAnchorMs/_premiseEvaluateSellPath` | T4/T5；M3（sell-point-type/sell-gate-layer/factor-sell-filter/stall-sell-leg/burst-cooldown/entry-premise/hard-exit hit/strategy/classifyExitKind）；M1 core sell-debounce/debouncer | 测试：`bt_sell_path_*`（`_test_stop_loss_rules` E、`_test_sell_block_cooldown` 61、`_test_sell_debounce_leg_config` 282 C 段、`_test_sell_debounce_mechanisms` 109、`_test_t412_sell_switch` 12）、`bt_hard_exit_*`（first_block 30、mm_no_buy 27、early_slam 20、post_fill_wash 32、post_fill_rt_wave 33、burst_cooldown 28）、`bt_premise_*`（`_test_entry_premise` I1 陈旧红按本 spec §11.4 处理，J/K/L 段 oracle）；fixture：`bt-t6-sell-001`、`bt-t6-hards-001`、`bt-t6-premise-001`。 |
| **M2-T7 交易账本、落库与统计** | `_calculateBuyAmount`/`_executeBuy`/`_executeSell`/`executeTrade` 与回测账本（PM 费用 0.005/均价/估值/round ledger/卡账本/完成对）；TokenPool 回测所需状态（bought/sold/round/execution/cooldown/completedPairs）；Trade/TradeSignal 行；`experiment_tokens`/`portfolio_snapshots`/`experiments` 写点；`BacktestWriteBuffer` 全契约；`ExperimentStatsService` 精确 FIFO；`_bufferSignalUpdate/_updateSignalStatus/_updateSignalMetadata` 覆写；完整性日志 | T1/T4；若复用 M5 账本则需 M5 接口（建议 T7 先行纯账本）；DB sink trait；clock/uuid 注入 | 测试：`bt_trade_fee_*`（§5.1.3 探针 fixture：费 0.5%/估值/余额边界）、`bt_trade_rows_*`、`bt_write_buffer_*`（`_test_backtest_write_buffer_async` 50）、`bt_stats_*`（§5.4 探针）、`bt_snapshot_rows_*`；fixture：`bt-t7-fee-001`、`bt-t7-write-buffer-001`、`bt-t7-stats-001`、`bt-t7-rows-001`（含 id/executed_at 规范化策略）。 |
| **M2-T8 跑批器、闸门与切换** | `scripts/lib/backtest-parallel-plan.cjs`（scope/planner 状态机）+ `run-backtests-parallel.cjs` 闸门/日志收集/done-summary 协议 + `tmp-run-backtests-serial.sh` 闸门/完整性 + `tmp-check-running-backtest.cjs` + frozen 环境编排 + 实验日志锚；M2 CLI（`start-experiment` 回测路径、停止语义、单实例锁、entry 行为：main.js/run-engine 差异裁定） | T4~T7；richer-cli/DB；git 命令 | 测试：`bt_parallel_runner_*`（`_test_backtest_parallel_runner` 42）、`bt_runner_gates_*`（HEAD 祖先/clean/版本断言/无 running backtest/重复 id/目标非 backtest/超时/完整性三条/横幅/收益统计锚）、`bt_plan_*`（A~E）；fixture/脚本测试（fake DB/log 目录）。验收：能在 182 以 warm/frozen 模式跑通小窗口并生成约定文件。 |
| **M2-T9 对拍验收、大窗口回放与切换** | 全套 fixture 录制/回放（JS oracle snapshot）、182 代表窗口（w1~w4/金狗/大窗口）warm+frozen 回放对拍 signals/trades/snapshots/stats/metrics/counters/log 锚；全部 29 pointType/7 sellPointType/119 臂临时开启对拍；性能 benchmark；divergence 登记；JS 冻结切换计划 | T1~T8；M3/M5 就绪度裁定 | 验收清单见 §11；大 fixture 登记 `fixture-index.json`（sha256 + 182 路径）；输出对拍报告；Gate 2 审批材料。 |

> 建议实施顺序：T1 → T2 → T3 → T4 → T7（可与 T5/T6 并行）→ T5/T6（待 M3 接口/trait 就绪，先 oracle stub）→ T8 → T9。若 Lead 决定 M3 先于 M2，则 T5/T6 直接消费 M3 crate，省去 oracle stub；若 M2 先行，trait 设计须与 M3 spec 对齐，避免返工。

---

## 11. 验收清单（QA / Lead）

### 11.1 通用门槛（每片）

1. 该片覆盖的全部分支/边界/错误文案有 fixture，且 JS 现有 oracle 单测全部重放通过（基线陈旧红除外并登记）。
2. JS↔Rust 严格对拍：非浮点逐位一致（bool/string/null/键集/数组顺序/门三元组/错误文案）；浮点 abs/rel ≤1e-9；Decimal 数值按十进制精确；缺失 ≠ null；行顺序按业务键/顺序一致。
3. 零 DB/零网络单测（DB/fs/clock/uuid 全部可注入）；`cargo test -p richer-backtest --workspace` 零警告/零失败。
4. 运行期不读系统钟决定任何回放决策/落库虚拟时间；所有 `nowMs/tickTs/tickNow/fireTs` 显式传入。
5. 产出 `divergence.json` 登记（若修复 quirk 或有意差异）并获 Lead 签字；不自行改策略语义。

### 11.2 JS oracle 单测清单（M2 相关；基线实测见 §1.3）

- 直接回测：`_test_backtest_block_clock`、`_test_backtest_case_channel`、`_test_backtest_chain_order`、`_test_backtest_dust_tick_gate`、`_test_backtest_fa_prune`、`_test_backtest_keyset_paging`（**基线陈旧红**，用 tick_cache R 段替代）、`_test_backtest_load_fast`、`_test_backtest_load_pool`、`_test_backtest_mem_pullticks`、`_test_backtest_narrative_gate`、`_test_backtest_parallel_runner`、`_test_backtest_perf_probe`、`_test_backtest_platform_parallel`、`_test_backtest_preload_overlap`、`_test_backtest_quote_token_passthrough`、`_test_backtest_skip_normal_signal`、`_test_backtest_tick_build_skip`、`_test_backtest_tick_cache`、`_test_backtest_token_filter`（**基线陈旧红 D7/F8**）、`_test_backtest_tpa_tick_time`、`_test_backtest_trigger_factor_subset`、`_test_backtest_trigger_leg`、`_test_backtest_window_token_universe`、`_test_backtest_write_buffer_async`、`_test_fa_backtest_speedups`。
- 机制/边界相关：`_test_replay_yield`、`_test_stop_loss_rules`、`_test_sell_block_cooldown`、`_test_permanent_block_cache`、`_test_buy_phase_routing`、`_test_early_replay_index`、`_test_first_block_exit`、`_test_mm_no_buy_exit`、`_test_early_slam_exit`、`_test_post_fill_wash_exit`、`_test_post_fill_rt_wave_exit`、`_test_burst_cooldown_exit`、`_test_t412_sell_switch`、`_test_fp_retry_gate`、`_test_sell_debounce_leg_config`、`_test_sell_debounce_mechanisms`、`_test_signal_gate_engine`、`_test_buy_signal_throttle`、`_test_tick_debouncer`、`_test_card_position_mechanisms`、`_test_entry_premise`（I1 基线陈旧红；J/K/L 段为有效 oracle）、`_test_act_front_gate`、`_test_quote_token_passthrough` 不存在（真名 `_test_backtest_quote_token_passthrough`）。
- **`_test_holdings_replay_precision` 更正**：实为 `FourMemeWssTradingEngine._loadHoldings` 持仓重放精度钳制（M5），非 BacktestEngine；仅可作 PM Decimal/费用语义参考，不得当回测 oracle。

### 11.3 全量类型/门臂/因子键的「临时开启」对拍流程（M2 执行面）

1. 准备主包基线定义 + 实验 config 变体：
   - pointType：`config.pointTypes.active` 写全 29 类型布尔表，逐个把 inactive 类型置 true（normal 恒 true），并用带该类型绑定买腿的测试包（或主包全集腿，若包已含全部绑定；缺失类型需按注册表 condition 生成合法最小买腿）。
   - sellPointType：`config.sellPointTypes.active` 全 true（缺省已全 true）；逐个验证 7 类型拦截/放行；用 `--sell-policy` 或 fixture 的 `config.sellPointTypes.policy` 打开 `stallQuietHold`/`activityHold`/`spikeExempt` 等维度（`*` 与类型专属覆盖）。
   - 门臂：在策略包 `modules` 使用因子代 v2（CF1/AF3/BPF3）且 `signalGateReal=true`；用 M3 门层 fixtures（`_test_gate_layer`、`_test_fp_arm_add_mix`、`_test_cheat_gate_engine` 等）逐臂真/假两侧输入；回测侧断言 `metadata.gateLayer` 门行三元组与 `execution_status` 与此一致。
   - 因子键：FA 490 键通过全量 `buildFactorMap`/子集 `Object.is` fixture 覆盖（FA spec）；回测侧断言 fire 时刻 `factorResults` 来源一致且 `trendFactors` 白名单序列化与 JS 相同（`_test_trigger_factor_subset` B/C）。
2. 对拍维度：11 active 默认可跑；18 inactive 逐一开启（同时保留全部 type active 表显式化，防继承旧表）；7 sell 类型 × policy 维度；119 臂；全部 490 键；每项至少 1 正 1 负证据。
3. 覆盖核对脚本：从 `pointtype-arm-matrix.json` 取全量类型/臂/键列表，与 fixtures 声明覆盖取差集；差集非空不过 Gate。

### 11.4 回测专项验收（切换门槛）

- **JS 基线红登记**：`_test_backtest_keyset_paging.cjs`（stub 缺 `_fetchHeadTickId`）、`_test_backtest_token_filter.cjs` D7/F8（导出 regex 过期）、`_test_entry_premise.cjs` I1（主包锁过期）——Rust 验收以真行为 fixture 为准并在 `divergence.json`/任务卡注明。
- **小窗端到端**：合成/录制 1~2 token 小 tick 流（含所有开关两侧、多轮买卖、毕业、断流、premise、burst），JS vs Rust 全输出对拍一致（signals 业务键+metadata、trades 业务键+metadata、snapshots、token 状态、stats、metrics/counters/log 锚）。
- **182 大窗对拍**：代表窗口（w1~w4 或金狗子集）warm 预热 + frozen 只读两模式：
  - 装载结果：`_ticks` 行数/业务键序/关键字段、tokenMeta 集合与序（冻结/录制）、graduation 事件序、blockClock stats/ERROR 0、sidecar 读取一致。
  - 回放结果：信号序列（token/leg/created_at/pointType/gateLayer/execution_status）、交易序列（方向/金额/价格/费用/元数据/created_at；executed_at 按裁定规范化）、组合快照（按虚拟时间桶全等）、experiments.stats（tokenCount/winRate/return/totalReturn/bnbChange 全等）、metrics/counters 全等。
  - 日志完整性三条全 0；`收益统计已写入`；横幅含 EXPECT_PT/EXPECT_PACK；warm/frozen 两模式产物一致（除 source 日志/耗时）。
- **性能基准**：同机同窗口（warm/frozen）墙钟与峰值内存对比 JS；建议门槛待 Lead 定（§12-26）。
- **切换开关**：M2 切换后 JS 基线实验不再重跑；保留 JS 只读对拍 oracle；回滚路径（按原 commit/exp id）可执行；`run-backtests-parallel`/serial 在 Rust 引擎上完整跑通一轮（warm→frozen 多臂）。

---

## 12. OPEN-QUESTIONS（交 Lead/用户裁定；本 spec 不自行决定）

1. **legacy preBuy / 叙事直调 / GMGN 条件的 M2 行为边界**：Gate 0 裁定不迁这些链，但 BacktestEngine 仍在策略腿携带 `preBuyCheckCondition/repeatBuyCheckCondition/narrativeCallCondition/narrativeTriggerCondition/gmgnCheckCondition` 或配置 `preBuyCheck`/`knownFactorShortCircuit` 时执行它们。M2 选项：(a) 仅支持因子代/signalGate 包，遇 legacy 字段 fail-fast 拒启；(b) 保留最小接口 + 录制响应注入（不迁业务逻辑）；(c) 全量迁移 legacy（违反 Gate 0）。推荐 (a)+对历史归档实验只读不可跑，需 Lead 裁定。
2. **Jev v1/非因子代包 + `signalGateReal=true`**：旧挂点会调用 Jev/CheatCheckService v1 动态路径（不迁）；M2 仅支持三模块均为因子代（v2）或模块关；若包 modules 使用 v1，应 fail-fast 还是按回测「全拒/跳过」？需裁定与 divergence 登记。
3. **M2 与 M3/M5 的顺序与共享模块归属**：门层/点位类型/卖过滤/stall/burst/premise（M3）与 PortfolioManager/TokenPool/AbstractTradingEngine（M5）均为 M2 强依赖；建议 M2 内先落「回测账本 + TokenPool 回测状态 + Abstract 共享编排纯逻辑」并设计为 M5 复用，或调整里程碑顺序（M3→M2 / M5 账本先行）。需 Lead 定接口与任务卡。
4. **回测手续费/滑点/估值语义确认**：PM `executeTrade` 缺省 `tradingFee=0.005`（买卖各收 tradeValue×0.5%），滑点 0，`_calculateBuyAmount` 现金检查不含费（余额临界 `[amt, amt*1.005)` 会买失败），中间组合快照持仓按最近买入价估值（非盯市），而 `_roundLedger`/`ExperimentStatsService`/signal `profitPercent` 均不含费用（费用只进现金）。是否原样保留（推荐，否则对拍与历史基线漂移）？请确认。
5. **`trades.executed_at` 墙钟与 stats 非确定性**：`Trade.markAsSuccess()` 设置 `executed_at=new Date()`（真实墙钟）落库，且 `ExperimentStatsService` FIFO 二级 tie-break 读它；同 created_at 交易顺序可能随墙钟毫秒/id 随机（uuid）变化。M2 需固定/注入时钟与 ID 才能 bit 对拍；JS 侧当前不可复现。请裁定：fixture 规范化/录制、或允许修改 JS 注入时钟（需 divergence）、或记录为已知非确定字段仅做集合/统计一致对拍。
6. **UUID / 实例 ID 注入契约**：`TradeSignal.id`/`Trade.id` 为 uuidv4、引擎 id `backtest_${Date.now()}`、PM portfolioId `portfolio_${n}_${Date.now()}`。M2 是否提供确定性 `IdGenerator`+Clock（fixture 用顺序 UUID/冻结时钟）并在比较器中按业务键映射？`portfolioId` 不落库但影响内部引用/日志。
7. **Case 通道两处已知缺陷是否修复**：(a) `_initializeDataSources` 校验/未同步/`_casePlatforms` 用 `.limit(1000)` 无分页（>1000 成员集合可能漏平台/漏未同步）；(b) `_loadTokenMetadataFromCaseSet` 在 `count==null` 时静默空集（无 fail-loud）。修复会改变行为（divergence）还是原样保留？推荐修复并登记 divergence + fixture（需用户确认，因涉及语义方向）。
8. **窗口 token_create 并发吸收顺序与重复 create 等时行**：两半 `Promise.all` 并发 `absorb` 使 `_entries`/sidecar/`_tokenMeta` 写入序依赖 DB 响应时序；等 `block_time` 重复行取「先到」行。Rust 是否改为确定性顺序（按平台/时间/id 排序）并登记 divergence？还是通过录制 sidecar 锁定 JS 实际顺序做对拍？
9. **源实验元数据分页/graduation 同刻顺序**：`experiment_tokens` `order('created_at')` 无 tie-breaker；graduation 同 `tsMs` 顺序依赖批序/DB 行序；`_loadTokenMetadataFromEvent` 同时间重复 create 去重相等保留先 absorb。是否在 M2 定义确定性 tie-break（divergence）或接受 DB 录制顺序？
10. **`_casePlatforms` 含 null/undefined 与空集合平台**：成员 `platform` 缺失时 `_platforms` 可含 null；`_metaPlatformKey`/`_loadGraduationEvents` 的 `sort().join('+')` 与查询 `.eq('platform', undefined)` 行为未定义。是否校验/剔除？与 JS 逐位一致的边界需裁定。
11. **`signalGateReal` 服务配置读取 `experiment.config.fourmemeWs` only**：未合并 baseConfig、未随 wsSection（flap/gang）；flap 实验的 cheatCheck/buyPointCheck 闸值放 `flapWs` 时不生效，`_wsCfg` 恒读 `fourmemeWs`。是否保留（parity）或修复（divergence）？
12. **`knownFactorShortCircuit` / `PreBuyCheckService` 与 `logMinLevel`**：legacy 路径不迁时这些配置键在 M2 是否保留解析/日志/默认值（无消费者）？对拍如何覆盖（默认值表）？
13. **`writeBufferEnabled=false` 的语义缺陷**：`_bufferSignalUpdate` 空操作导致 `_updateSignalStatus/_updateSignalMetadata`、强平 executed 更新、门层 metadata 全部丢失（仅调试用注释）。M2 是保留该 degrade、还是 fail-fast 拒绝 `writeBufferEnabled=false`、或修复直写（divergence）？请裁定。
14. **`stop()` / `_updateExperimentStatus()` / `main.js` 差异**：`_updateExperimentStatus` 内部吞错 → `_finalStatusSet=true` 可能假（DB 未写）；mid-run `stop()` 生成的快照入 buffer 后不 flush（可能丢）+ 用真实墙钟；`stop()` 终态后仅置本地标志；`main.js` 回测不注册 gracefulShutdown（runner 用 main.js，SIGTERM 硬杀）而 run-engine.js 注册。M2 CLI/引擎是否统一（例如 main.js 回测也注册 handler、stop flush 尾部快照、finalStatusSet 以 DB 成功为准）？改动会改变停机行为，需裁定+divergence。
15. **`_metaSidecar` 校验严格度与跨平台 entries 重复**：frozen token-meta 校验只查顶层形状/entries 二元数组，不校验九键 meta 形状；`entries` 可含跨平台重复地址；`platformCounts` 只校验存在数值。是否按 JS 原样（parity）或收紧（divergence）？
16. **`_stalledScanAfterSec` 恒 45**：因策略数组不透传 `stalledScanAfterSec`，代码里读 `lg.stalledScanAfterSec` 恒 undefined → 缺省 45。M2 应锁 45 常量（T2 Q1 已裁定不透传）还是恢复透传（需策略层/clone 联动）？请确认保持 45。
17. **JS 强转/NaN/缺失 quirk 处置**：`ts=NaN` 行通过窗过滤并参与排序（比较 false）；`block_number=null` 排序 `-1`；`price_bnb/price_usd/token_amount/bnb_amount` `Number(... || 0)`；`price_outlier` 非布尔保留；`fundsBnb=0/NaN→null`；`launchPriceBnb` 字符串→null；`createdAtSec=0` 在 `_registerToken` 回落 tick 秒桶；`trade.executedAt` 墙钟。默认全部逐位复刻（parity），QA 需 fuzz 边界；若 Rust 希望 fail-loud 需逐项裁定。
18. **并发与失败优先级**：`_mapPool` 结果按输入序但 JS `Promise.all` 首个 settle 错误决定 reject 信息；`Promise.all(groupA)` 失败文案取最先 reject；tick cache 投机读/探针失败组合；Rust 并发模型（tokio/顺序）是否需与 JS 的 settle 序一致，还是定义「输入序首个错误」并登记 divergence？需裁定并进失败 fixture。
19. **`flap-p0-fit-cache-v1.jsonl` 并发与 cwd 依赖**：FA fit P0 缓存路径基于 `process.cwd()`；同窗并行跑批（frozen/warm 不同 scope 可并发）可能并发写同一 cache 文件；M2 是否隔离 per-process/只读，或注入 cache 接口（FA spec Q7 同题）？
20. **`_batchUpsert` 死代码**：BacktestWriteBuffer 中 `_batchUpsert` 无调用者；M2 是否迁移（以防未来 token_position_analyses 接线）还是记未使用不迁？请确认（不迁不改变现行行为）。
21. **「周统计」所指**：仓库/BacktestEngine 中不存在周统计表或写入点；现有输出仅 `experiments.stats`（ExperimentStatsService）与 `portfolio_snapshots`（30s 虚拟桶）、`experiment_tokens`、`strategy_signals`、`trades`。任务描述中的「周统计」是否指某外部/历史表、`ExperimentStatsService`、还是希望 M2 新增按周聚合？请澄清（本 spec 按现有代码未新增）。
22. **M2 性能验收口径**：JS 有分段 perf 计数与 replay-yield 观测；Rust 目标（同机墙钟比率/绝对每 tick/内存/是否保留 `_perf` 字段与日志文案）由 Lead 定。
23. **回测 `--force` 重跑叠加旧行与清理**：M2 CLI 是否保持（重跑同实验叠加 signals/trades）？或要求在 M2 切换前用 `exp-cleanup` 清理/新实验？涉及红线 1（删实验行须用户裁定），不可默认清表。
24. **停用模块默认投影与对拍范围**：narrative/gmgnEntry/accountHealth 等停用服务在 FA 的默认投影键（FA spec §9）须纳入回测 fixture 做「全默认快照」；是否也要求 BacktestEngine 侧对 legacy 字段默认值（如 `narrativeCorpusLagSec=null`、`gmgnCheckInfo=null`）输出对拍？本 spec 建议是（零成本）。
25. **`_evaluateBuyPath` 中 `preBuyCheckResult` 覆盖顺序 quirk**：黑名单已 `preCheckPassed=false` 时若 `!shouldPerformPreCheck` 仍把 `preBuyCheckResult` 覆盖为 `{canBuy:true,'跳过购买前检查'}`（metadata preBuyCheckFactors 显示 canBuy true 但最终 failed）；是否保持 parity 或修复（divergence）？请裁定。
26. **（补充）M2 与 M1-T4 完成度的联动**：M2 端到端回放依赖 FA 全量 490 键/子集/trigger map/持仓 API 与名单注入；若 M1-T4 尚未全部验收，M2 验收采用「FA stub/oracle」还是等 M1-T4 完成后才跑大窗？需排期裁定。
