# richer-backtest · BacktestEngine 回测引擎语义规格（M2 前置全量盘点）

> 状态：spec 修订版 v3（rm-js-archaeologist，2026-12-24 已按 QA M2 预审 B1–B7 与权威边界裁定修订；并按 M5 `abstract-engine-mechanisms.md` r3 §3.7 S1–S12 同步修订——仅 unified v2 门层、七字段 fail-fast、默认关服务显式启用 fail-fast、`preBuyCheckResult.reason` 口径、`normal` 丢弃差异、owner/适配器/接口冻结对齐、`knownFactorShortCircuit` 口径、`DIV-M5-CORPUS` 登记）；**r4（2026-12-24）按 QA `docs/rust-migration/gates/qa-m2-m5-spec-reverify.md` B1–B4 + N1–N10 修订**：§2.7 B 错误文案模板逐字对齐 M3 `gate0.rs` + M5 §3.6.1/§3.6.3/§3.6.4（聚合头/条目/占位符）、Gate0 fixture 命名归属统一（共享 `eng-gate0-*` + M2-only 扩展 `bt-t1-gate0-*` 映射、删除孤立 `bt-t5-failfast-*`）、§7.3 增补 startup fail-fast expect 形状与骨架、§11.4 修正 Gate0 拒启类为 Rust-spec fixture、共享模块先行切片统一 T3/T5/T6/T7；**r5（2026-12-25）按 QA `docs/rust-migration/gates/qa-m2-second-batch-verification.md` B1–B6 勘误修订**：§3.7 `memPullTicksFromIndex` 明示大截帽 head 行共享已就地补写的 `block_time` 行引用（+ >3000 截帽 fixture）；§2.7 A#5/E8 服务集按 abstract r5 Lead B3 剔除 `observationSignals`（显式 `enabled:true` 不拒启，Backtest 零接线）；§2.7 B 明示 `validate_startup`/initialize 分相位顺序（E3/E4 在 `resolveModules`/标准校验之后）；§2.7/§5.2.5/§7.2/§7.3/Q-STATUS 区分启动失败（`ExperimentFactory.updateStatus('failed')` → `{status:'failed', stopped_at}`，两次 `ExperimentStatusStoppedAt` 取后值、无 `updated_at`）与回放内部失败（`_updateExperimentStatus('failed')` → `{status, updated_at}` 无 `stopped_at`）并补 running 显式 `stopped_at:null` / initializing `{status}` 口径；**B7 补**：§2.7 B 标准校验标识透传（真实 PackRow name/version/id + 真实 experiment_id，禁伪造）；待 QA 复审
> 语义基线：`093732b3`（tag `rust-migration-base-20261224`）；本 spec 涉及的全部 JS/MD 目标文件相对基线 `git diff` 为空（2026-12-24 本地核对）
> 目标 crate：`richer-backtest`（ledger `modules[id="backtest.engine"]`）
> JS 源（本文件权威范围 = 加粗项；其余归权威配套 spec 或共享 crate，本文件只列接缝）：
> - **`src/trading-engine/implementations/BacktestEngine.js`**（4835 行）
> - **`src/trading-engine/core/token-create-meta.js`**（54 行；装载管线九键映射；常量注入约束同 core spec）
> - `src/trading-engine/core/BacktestTickCache.js`（613 行）→ **权威配套 spec §2**（仅接缝见本文件 §3.4）
> - `src/trading-engine/backtest/BacktestWriteBuffer.js`（512 行）→ **权威配套 spec §3**（仅接缝见本文件 §5.3）
> - `src/web/services/ExperimentStatsService.js`（226 行）→ **权威配套 spec §4**（仅写回耦合见本文件 §5.4）
> - 辅助/被依赖：`src/trading-engine/core/AbstractTradingEngine.js`（`richer-engine::abstract` 共享归属；M2 先落纯逻辑、M5 复用）、`src/portfolio/**` + `src/core/token-pool.js` + `entities`（回测账本/池状态，M2-T7 先落共享纯模块，M5 复用）、`scripts/run-backtests-parallel.cjs` + `scripts/lib/backtest-parallel-plan.cjs` + `scripts/tmp-run-backtests-serial.sh` + `scripts/tmp-check-running-backtest.cjs`（→ **权威配套 spec §5**）
> 已迁依赖（只引用接口，不重复展开）：`docs/rust-migration/specs/richer-core/core-pure-modules.md`（block-clock / sell-debounce / replay-yield / SellConfirmDebouncer / TickDebouncer / BuySignalThrottle / FpRetryTracker / platforms）、`richer-strategy/condition-evaluator.md`、`richer-strategy/strategy-engine-legs.md`、`richer-fa/factor-aggregator-plan.md`
> 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
>
> **权威归属与交叉引用（Lead / QA M2 B10 裁定）**
> - **本文件（`backtest-engine.md`）**：`BacktestEngine` 自身语义的权威 spec——配置解析/启动校验、token 三通道与装载管线、回放主循环、买/卖路径调用与挂点、成交账本耦合（费用/估值/持仓）、输出行写点与 metadata 形状、确定性 `Clock`/`IdGenerator` 注入、fixture 对拍协议。
> - **权威配套 spec：`docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md`**（下称「权威配套 spec」）是 `BacktestTickCache`、`BacktestWriteBuffer`、`ExperimentStatsService`（官方统计 FIFO + 回合归因 + 小时/周统计澄清）、跑批器/调度（`backtest-parallel-plan.cjs`/`run-backtests-parallel.cjs`/`tmp-run-backtests-serial.sh`/`tmp-check-running-backtest.cjs`）的**唯一权威**。本文件对这些模块只保留 BacktestEngine 侧调用/接缝/输出行形状并交叉引用，**不重复内部算法、不另定冲突语义**。
> - **切片编号映射**：本文件切片 `M2-T1..M2-T9`；其中 **M2-T2 消费权威 S1–S4**（TickCache 纯 codec / 原子文件层 / 状态机 / 引擎装载接缝）、**M2-T7 消费 W1–W3 与 ST1–ST3**（WriteBuffer 纯逻辑/执行器/集成；统计 PnL/回合归因/编排写库）、**M2-T8 消费 R1–R5**（并行调度/结果解析与协议/闸门/进程编排/`ENGINE=rust` 单任务入口）。`S*/W*/ST*/R*` 切片定义只在权威配套 spec §6，本文件不重复定义。
> - **Lead 先行裁定（已固化，不再为 OPEN-QUESTION）**：① **B1 停用服务 fail-fast**：叙事直调/legacy preBuy/Jev v1/GMGN 旧条件不迁移，依赖配置在启动前显式报错拒启（§2.7）；② **B2 确定性注入**：Rust 全引擎注入 `Clock` + `IdGenerator`，`id`/`executed_at`/时钟全部来自注入，stats FIFO tie-breaker 逐位一致，**不做「事后忽略字段」规范化**（§7.2/§7.3）；③ **B4 quirk 逐位复刻**：JS 已知缺陷（Case 通道 `.limit(1000)`/`count=null` 静默等）默认照抄，不得推荐默认修复；任何差异只登记 `divergence.json` + Lead 裁定 + 双行为 fixture（§3.8 必测清单）；④ **B6 退出码**：启动/初始化/锁拒绝 exit 1；回放内部失败被 catch 不 rethrow → JS 进程自然 exit 0（靠 status=failed/ERROR 日志/无「收益统计已写入」判败）；⑤ **全量类型/臂/键迁移**：29 pointType/7 sellPointType/119 臂/490 键含 `active:false` 全部迁移；**最终 Gate 必须由真实 M1-T4/M3/M5 端到端对拍**（开发期 oracle stub 不得作为 Gate 证据，§10/§11）。

本文件是**可执行语义规格**：所有分支/阈值/字段形状按 JS 源码逐行核对；数值/边界例均来自 **Node 探针实测**或既有单测实测输出（正文标注来源），不凭手算。Rust 实现要求：非浮点字段逐位一致（bool/string/null/结构/数组顺序/门三元组/拒绝码），浮点 abs/rel ≤ 1e-9（`docs/rust-migration/README.md`）；缺失 ≠ null；时钟/ID 全部显式注入（§7.2）；不得以 `active:false` 为由裁剪判据/臂/键（§6.3）；停用服务依赖按 §2.7 fail-fast；已知 quirk 按 §3.8 逐位复刻。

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

模块级纯函数（同文件导出）：`filterTokenMetaByAddresses` 98、`filterTickRowsByTokenSet` 122、`ensureTicksBlockTime` 160、`memPullTicksFromIndex` 171、`buildWindowCacheScopeKey` 217、`buildCaseCacheScopeKey` 228、`compareByChainOrder` 232、`sha1Hex` 47（内部）。模块级常量：`_permBlockFnCache = new Map()`（FIFO 1000；**JS 参考，Rust 不迁，§2.7**）、`TICK_PAGE_SIZE=500`、`TICK_UNORDERED_LIMIT=1000`、`MAX_TICK_PAGES=2000`、`TOKEN_CHUNK_SIZE=50`、`PAGE_ATTEMPTS=3`、`LOAD_POOL_CONCURRENCY=5`、`SNAPSHOT_INTERVAL_MS=30000`、`TICK_SELECT_COLUMNS`（L79 字面量：`id, token_address, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, block_number, block_time, tx_hash, log_index, price_outlier, platform, quote_token`）。

### 1.2 范围边界（权威归属与 M1/M3/M5/M6 分工）

- **本 spec 展开（权威）**：`BacktestEngine` 自身全部语义——配置解析与启动 fail-fast（§2.7）、token 三通道与装载管线（§3）、tick 装载组装/查询调用与引擎接缝、回放主循环（§4）、买/卖路径调用与挂点、成交账本耦合（费用/估值/持仓/行写点 §5）、`token-create-meta` 九键映射（§3.1.d）、回测专属纯函数/常量、确定性注入（§7.2）与 fixture 协议（§7.3）、quirk 必测清单（§3.8）。
- **只引用不重复（权威配套 spec）**：`BacktestTickCache`（§3.4 只留接缝）、`BacktestWriteBuffer`（§5.3 只留接缝）、`ExperimentStatsService` 算法与周统计澄清（§5.4 只留写回耦合）、跑批器/调度（§10/§11 引用 R1–R5 与权威 §5）。
- **只引用不重复（M1 已迁）**：core 纯模块（`core-pure-modules.md`）；`StrategyEngine`/`ConditionEvaluator`（T1/T2）；FA 因子公式与 490 键（M1-T4）；`StrategyEngine` 装载归一化规则。
- **共享归属（`richer-engine::abstract` / `richer-engine::ledger` / `richer-engine::token_pool` / `richer-engine::entities` / `richer-engine::factor_adapter`）**：`_resolveStrategyPack`/`_buildStrategyConfig`/门层编排（`_gateLayerEvaluate`——**仅 unified v2**；旧四挂点不迁/不实现）/`_fpRetry*`/`_premise*`/硬出口 `*_Hit/*_Strategy`/`_factorSellFilterEvaluate`/`_sellDebounceTypeKey`/`_getAllHoldings`/`_getHolding`/`_updateSignalStatus`/`_updateSignalMetadata`/`_updateExperimentStatus`/PortfolioManager 账本/TokenPool/Trade/TradeSignal 实体，**单一实现归 `richer-engine`；依赖方向 `richer-backtest → richer-engine` 单向（禁反向）；接口冻结表与 M5 §15.2 对齐（§9.2），M2-T3/T5/T6/T7 按冻结表先行落地并冻结接口，M5 直接复用避免双份漂移**；`richer-engine::factor_adapter` 为 FA `FactorMap`→策略 `FactorResults` 的**唯一适配器**（M5 §10.1/§15.2 S7；M2 复用，禁止自建，§9.1）。本文件记录回测侧精确契约（§2.2/§4/§5）。
- **归属 M3（未迁，回测为其消费者）**：`point-type-router`、`sell-point-type-router`、`factor-pre-buy-check`、`factor-responders`、`act-stage`、`cheat-grade`、`CheatCheckService`/`BuyPointCheckService` 因子代路径、`tpa-gate` + `tpa-conviction`、`stall-sell-leg`、`factor-sell-filter`、`sell-gate-layer`、`burst-cooldown-exit`、`profit-lock-exit`、`market-maker-types`、`mm-shape-monitor`。本 spec 只锁回测调用点/参数/顺序/落痕契约；**pointType/判据/臂（含 `active:false`）全量迁移为 Gate 硬条件**，最终 Gate 需真实 M3 crate（§6.3/§11）。
- **归属 M1（`richer-strategy`）**：`entry-premise`（买入前提确认；owner 以 M1 core Q2 / M3 / M5 裁定为准 = **`richer-strategy`**，`richer-engine`/回测调用；**不归 `richer-analysis`/M3**——M5 S6 同步项；§9.1）。
- **归属 M5**：live 交易 trader、`GangWssTradingEngine`（停用留档）、其余 `engine.core`/`engine.portfolio` 未列入上款共享范围的模块。
- **Gate 0 不迁（§2.7/§6.2 硬契约）**：叙事分析/直调/预载（买+卖腿七字段含 `narrativePrefetchCondition`）、Jev v1/非 `"v2"` 门模块、legacy preBuy、GMGN 旧条件、gang 平台、OPB、默认关服务（实验自有键显式 `enabled:true`）。**BacktestEngine Rust 不得构造可调用 stub、不得静默跳过**：遇依赖配置在 `initialize` 阶段显式 fail-fast（错误码/文案/退出码见 §2.7）；**仅迁 unified v2 门层**：U1（三模块严格 `"v2"` + `factorCheck` 在场）走统一门层，U2（缺门但有 signalGate 腿/factorCheck）fail-fast，U3（无三模块/无 factorCheck/无 signalGate/不调 `_gateLayerEvaluate` 纯 `condition` 包）允许；旧四挂点/旧链不实现。允许的非迁移子路径（纯 `condition` 腿、`signalGateReal=false`、unified v2 U1）按 §2.7 执行且零停用服务调用。
- **M6**：Web 页面/API；本 spec 仅记录行写点与 metadata 形状供 Web 读；「周统计」澄清见权威配套 spec §4.4（PortfolioCalculator timeframe + HourlyStats），本文件 §12 不再重复。

### 1.3 矩阵与测试映射

- `docs/rust-migration/ledger.json`：`modules[id="backtest.engine"]` → `crate=richer-backtest`，`milestone=M2`，`js` = 4 个主文件；`tools.cli`（`scripts/run-backtests-parallel.cjs` 等）→ `richer-cli` / `M2/M3`。
- `pointtype-arm-matrix.json`：本模块**不定义** pointType/门臂/FA 键；但回测是 29 pointType / 7 sellPointType / 119 门臂 / 490 因子键的**执行环境**。§11.3 列「临时开启 inactive 类型/臂」的对拍方式。
- `test-matrix.json`（`suggestedCrate=richer-backtest`，均 `pending-triage`）与基线实测状态（2026-12-24 本地 `node test/<file>`，`perl alarm 90`）。**权威配套 spec §1.3 维护 TickCache/WriteBuffer/Stats（含 `_test_experiment_stats_fifo`/`_test_round_pnl`/`_test_experiment_hourly_stats`）/Runner 的测试基线**；本表保留 BacktestEngine 侧耦合/机制 oracle，并标注旧 legacy 测试降级为参考。

| 测试 | 基线结果 | 对应本 spec 章节 |
|---|---|---|
| `_test_backtest_block_clock.cjs` | 0（76 通过） | §3.6、§4.1（B 段主循环接线）、`core-pure-modules.md` §4 |
| `_test_backtest_case_channel.cjs` | 0（36 通过） | §3.1.c、§3.5、§3.7 |
| `_test_backtest_chain_order.cjs` | 0（14 断言） | §3.3、§3.7、§8 |
| `_test_backtest_dust_tick_gate.cjs` | 0（36 通过） | §2.3、§4.1、§8 |
| `_test_backtest_fa_prune.cjs` | 0（55 通过） | §2.3、§4.1、§4.5、§8 |
| `_test_backtest_keyset_paging.cjs` | **1（基线陈旧红）**：`FAIL: this._fetchHeadTickId is not a function` —— 测试 stub 仍按 2026-09 的 keyset 形状构造，未随 headAnchor 锚定重构更新；R 段（tick_cache 测试 R1-R7）已覆盖真形状 | §3.3 |
| `_test_backtest_load_fast.cjs` | 0（42 断言；A–D 归权威 §2，E 段旧 PreBuy-skip 源码锁→§2.7 fail-fast/零调用验收，不作行为 oracle） | §3.2、§3.3、§3.5、§2.7 + 权威 §2 |
| `_test_backtest_load_pool.cjs` | 0（28 通过） | §3.3、§3.5、§3.7 |
| `_test_backtest_mem_pullticks.cjs` | 0（11 断言） | §3.7 |
| `_test_backtest_narrative_gate.cjs` | 0（12 通过；**仅作 JS legacy 参考/fail-fast 配置拒绝参考，不作行为 oracle**） | §2.7、§6.2 |
| `_test_backtest_parallel_runner.cjs` | 0（42 断言；**权威配套 spec §5**） | §10（引用 R1–R5）、权威 §5 |
| `_test_backtest_perf_probe.cjs` | 0（39 通过） | §4.1（perf 指标）、§4.2 |
| `_test_backtest_platform_parallel.cjs` | 0（21 通过） | §3.3 |
| `_test_backtest_preload_overlap.cjs` | 0（60 通过；仅 ticks/graduation/TPA 的组 A/B 并行与失败传播可借鉴；legacy 叙事/sameName/sniper 分支→§2.7 fail-fast/零调用参考，**不作行为 oracle**） | §3.2、§2.7 |
| `_test_backtest_quote_token_passthrough.cjs` | 0（9 passed） | §3.3 |
| `_test_backtest_skip_normal_signal.cjs` | 0（15 通过） | §4.2 |
| `_test_backtest_tick_build_skip.cjs` | 0（39 通过） | §4.1 |
| `_test_backtest_tick_cache.cjs` | 0（83 断言；**权威配套 spec §2**） | §3.4（引用 S1–S4） |
| `_test_backtest_token_filter.cjs` | **1（基线陈旧红）**：D7 断言 regex 仍要求 5 件导出，源码现为 8 件（F8 同 regex；F6/F7 行为断言通过） | §3.1.e |
| `_test_backtest_tpa_tick_time.cjs` | 0（12 / 0 失败） | §3.2、§3.7 |
| `_test_backtest_trigger_factor_subset.cjs` | 0（18 通过） | §2.3、§4.2 |
| `_test_backtest_trigger_leg.cjs` | 0（12 通过；**仅作 fail-fast/配置解析参考，不作行为 oracle**） | §2.7、§6.2 |
| `_test_backtest_window_token_universe.cjs` | 0（43 断言） | §3.1.b、§3.1.d、§1.1 |
| `_test_backtest_write_buffer_async.cjs` | 0（50 通过；**权威配套 spec §3**） | §5.3（引用 W1–W3） |
| `_test_fa_backtest_speedups.cjs` | 0（7 通过） | §4.2（FA 侧，引用 FA spec） |
| `_test_replay_yield.cjs` | 0（36 通过） | §4.1（引用 core spec） |
| `_test_backtest_perf_probe` 相关其他单测 | 见 §11.2 | — |

> 基线陈旧红两条（keyset_paging / token_filter D7·F8）**不是代码回归**：均为测试锁形状过期（stub 缺新方法 / 导出 regex 未随 8 件更新）。Rust 验收不得以「JS 该测试红」跳过该段，须以 `_test_backtest_tick_cache.cjs` R 段与真形状 fixture 为准。
> 其他直接相关单测基线实测：`_test_stop_loss_rules`(69 通过)、`_test_sell_block_cooldown`(61)、`_test_permanent_block_cache`(25)、`_test_buy_phase_routing`(31)、`_test_early_replay_index`(13)、`_test_holdings_replay_precision`(26；⚠ 实为 `FourMemeWssTradingEngine._loadHoldings` 持仓重放精度，非 BacktestEngine，仅作 PM/Decimal 参考)、`_test_first_block_exit`(30)、`_test_mm_no_buy_exit`(27)、`_test_early_slam_exit`(20)、`_test_post_fill_wash_exit`(32)、`_test_post_fill_rt_wave_exit`(33)、`_test_burst_cooldown_exit`(28)、`_test_t412_sell_switch`(12)、`_test_fp_retry_gate`(全绿)、`_test_sell_debounce_leg_config`(282)、`_test_sell_debounce_mechanisms`(109)、`_test_signal_gate_engine`(143)、`_test_buy_signal_throttle`(47)、`_test_tick_debouncer`(17/17)、`_test_card_position_mechanisms`(28)、`_test_act_front_gate`(0，日志尾巴)、`_test_entry_premise`(**1 基线陈旧红**：I1 失败点=`policy.factorCheckArmActivate` 臂清单 deepEqual 主包锁过期，core spec 已登记；J/K/L 段仍为有效 oracle)。另：`_test_permanent_block_cache` 的运行时挂点属 legacy 路径→不作行为 oracle（仅 `_evaluatePermanentBlock` 纯函数参考；允许路径见 §2.7）。

### 1.4 运行入口与调用序

```text
main.js start-experiment -e <id> [--force]            （或 src/run-engine.js <id>）
  → 单实例锁 acquireExperimentLock(id)（main.js L109；锁拒启不动 DB status）
  → ExperimentFactory.load(id)                         （--force 仅把 status 置 initializing；不清理旧 signals/trades）
  → new BacktestEngine()                               （--force 重跑 = 旧行保留，新信号/交易追加 → 翻倍污染，只能新实验或用户裁定后清理）
  → engine.initialize(id)
      0. Gate 0 实验 config 检查（§2.7 B 固定顺序 E1→E5/E6（含 M2 backtest.knownFactorShortCircuit）→E7→E8；读实验 config 自有键，base 默认不触发；先于任何 DB 写/门服务实例化/FA 构造/collector 启动）
      1. AbstractTradingEngine.initialize：加载实验行 → _resolveStrategyPack()（读 strategy_library → M3 gate0 helper 拒非 "v2" 三模块 → E2b unified-v2 完整性 U1/U2/U3 → resolveModules → 标准校验 → E3/E4 leg 七字段扫描 → _strategyDefinition/_strategyResolved，写回 config.strategyResolved）
      2. _updateComponentLoggers()
      3. _initializeComponents()：Backtest 先按 config.backtest.initialBalance（truthy）覆盖 → super（TokenPool/PortfolioManager 创建 portfolio/tokenPool 初始化/telegram/statsConfig/RoundSummary）
      4. _initializeDataSources()：配置解析 → 组件构造（仅 U1 且 signalGateReal=true 构造 unified v2 门链服务；U3 零门服务）→ _loadTokenMetadata() → _runLoadPipeline()
  → engine.start()                                     （基类：status RUNNING、_updateExperimentStatus('running')、await _runMainLoop()）
  → _runMainLoop() 完成 → finally 写 experiments.status=completed/failed → completed 时 ExperimentStatsService 写 experiments.stats
```

- `--force` 不删旧 `strategy_signals`/`trades`/`experiment_tokens` 等行；重跑同一回测实验会叠加新行（`experiment_tokens` 走 23505 跳过）。**M2 CLI 必须保持该语义或在 §12 请裁定**，不可静默清表。
- 回测「跑没跑完」不看 `experiments.status`：跑批器看日志 `收益统计已写入` + 进程退出（T288 教训）。

**退出码与失败传播（JS 实测，B6 硬契约；默认逐位复刻）**：

| 阶段 | JS 行为 | `main.js start-experiment --force` 进程退出码 |
|---|---|---|
| 启动/锁拒绝 | `acquireExperimentLock` 拒启 `EXPERIMENT_LOCK_HELD`，不改实验状态 | **1** |
| 实验不存在 / 加载失败 / `initialize` 抛错（含 §2.7 fail-fast / 装载/策略包 fail-fast） | main.js `catch`：release lock → `updateStatus(id,'failed')`（若已加载）→ exit；`run-engine.js` catch → exit | **1** |
| 回放内部失败（`_runMainLoop` try 内任意异常） | `catch` 仅 `logger.error('❌ 回放执行失败: …')` + stack，**不 rethrow**；`finally` 写 `experiments.status='failed'`，无 `收益统计已写入`；`start()` 正常返回 → main.js 无失败检查 → 进程自然退出 | **0**（JS parity；runner 靠 `[ERROR]`/无 stats 行判败，不是 RC） |
| 回放成功 `completed`（含 stats 写入） | 正常返回 | **0** |


> **M2 生产装配交付锚（2026-12-25，分支 `feat/m2-cli-prod`，契约不变仅记录现状）**：`richer-cli backtest -e <id> [--force] [--dry-run]` 已从 `SkeletonEngine` 接成真实生产回放路径（`SkeletonEngine` 保留作 T1/T8 单测 seam）：`richer-backtest::prod::PostgrestBacktestClient` 基于 M5 `PostgrestStore` 实现 `TickQueryClient`/`MetadataQueryClient`/`TokenCreateSource`/`GraduationSource`/`TpaProfileSource`/`WriteSink`（源实验/窗口/Case 三通道、锚定无序拉取+count/rows 合一 `Prefer: count=exact`、platform 单值 eq、TickCache frozen 只读）；`richer-cli::backtest_prod::ProdBacktestEngine` 执行 Gate0+策略包解析（真实 PackRow/experiment_id、`resolvedAt` 注入 Clock、`config.strategyResolved` best-effort 写回）、三通道元数据装载、`run_load_pipeline`（ticks/graduation/TPA）、`RichFa`+`BacktestRuntime`+`ReplayEngine` 构造并通过 `BacktestEngine::run_main_loop` 运行；`ProdReplaySink` 走权威 `BacktestWriteBuffer`（失败/重试/降级日志按 W/ST）+ 直写路径，stats 从 DB `trades` 严格确定序分页计算并写 9 键（含 `calculatedAt`），终态 status/stats 由引擎 sink 写（`BacktestApp` 仅在 `initialize` 成功后写 `running`，不双写）；`--dry-run` 只做加载+策略包/Gate0/配置校验（不写状态/不读统计元数据/不启动），初始化/锁失败 exit 1、回放内部失败仍 exit 0（JS parity）。测试：`rust/crates/richer-cli/tests/m2_cli_prod.rs`（14 测试：fake 传输 + 真实 loopback HTTP 驱动 CLI 二进制的源实验 E2E、窗口/源/Case 三通道、frozen cache 只读、dry-run 零写、锁冲突/非法配置/缺失实验退出码、适配器查询形状）。**未覆盖/已知边界**：真实 182 大窗 warm/frozen smoke、TPA `tpaCheck=active` 基线类型（当前注册表无激活类型，TPA 预载/索引路径仅编译与适配器形状测试）、`--force` 重跑同实验的 23505 experiment_tokens 降级日志与 JS `_batchInsert` 同语义（ERROR 计数仍按 W 口径）；`SkeletonEngine`/`BACKTEST_UNIMPLEMENTED` 常量保留仅作历史 seam 测试。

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

> `initialize` 入口先执行 §2.7 B 的 Gate 0 **实验 config 检查**（E1→E5/E6（含 M2 `backtest.knownFactorShortCircuit`）→E7→E8；仅读实验 config 自有键，base 默认不触发），再进入下列三阶段；所有 Gate 0 fail-fast 先于任何 DB 写、门服务实例化、FA 构造、collector 启动（§2.7 B）。

1. **`_resolveStrategyPack`（共享纯逻辑：`richer-engine::abstract::strategy_pack`；M2 先落并冻结接口，M5 复用；DB 读取经 Repository trait）**：
   - 先解析 `config.sellPointTypes`（`resolveSellPointTypeOverride` / `resolveSellPointTypePolicyOverride`）→ `_sellPointTypeActiveById/_sellPointTypePolicyById`（脏覆盖 throw）。
   - 无 `config.strategyId`：若 `config.strategiesConfig.buyStrategies|sellStrategies` 是数组 → throw `[T202] …已不前向兼容`；否则 return（稍后 `_buildStrategyConfig` throw「没有配置交易策略」）。
   - 读 `strategy_library`（id,name,version,definition）→ 校验 `buyLegs/sellLegs` 非空数组。
   - **模块 Jev 代 fail-fast（§2.7 A#3 E2，先于 `resolveModules`）**：`def.modules.cheatCheck|actFrontGate|buyPointCheck` 在场且值非严格字符串 `'v2'`（`FACTOR_GENERATION_KEY`）→ 抛 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`（不解析 Jev 版本常量，不回退、不凑合）。
   - **unified-v2 完整性 fail-fast（§2.7 A#3 E2b，先于 `resolveModules`，**仅 unified v2 门层**）**：U1 任一三模块键在场 → 三键须全为严格 `"v2"` 且 `factorCheck` 键在场，否则逐项报缺失/不完整 fail-fast；U2 三键全缺但 `factorCheck` 在场或任一买腿 `signalGate != null` → fail-fast；U3 三键全缺 ∧ 无 `factorCheck` ∧ 无 `signalGate` 买腿 → 允许无门纯 `condition` 包（不构造门服务/不调 `_gateLayerEvaluate`）。旧四挂点 disabled 语义/旧链不实现。
   - `resolveModules(def.modules)`（未知模块/版本 throw；`factorCheck:'v1'`/`pointType:'v1'` 合法）→ 若 `modules.pointType` 则 `assertPointTypesValid(new FA({}).getFactorKeys())`。
   - 解析 `config.pointTypes` 覆盖（包未启用模块却在场 → throw；`assertLegPointTypeBindings`；`resolvePointTypeOverride` / `resolvePointTypeCardQuota` / `effectivePointTypeActive`；精确条件 `def.buyLegs.every(leg => leg.pointType && activeById[leg.pointType] === false)` 才 throw（**全部买腿都带 pointType 且全被停用**；存在任意不带 pointType 的通用买腿时不触发））。
   - 校验 `sellLegs` 每条 sellDebounce 二选一（T263）与 sellKind/passGate（T29X），整包点名 throw。
   - `def.stallClose` 在场 → throw `[T233] …已退役段 stallClose`。
   - **E3/E4 leg 七字段扫描（§2.7 A#1，先于策略数组组装/`loadStrategies`）**：`def.buyLegs` 与 `def.sellLegs` 均扫；字段固定序 `preBuyCheckCondition`、`repeatBuyCheckCondition`、`gmgnCheckCondition`、`cheatCheckCondition`、`narrativeCallCondition`、`narrativeTriggerCondition`、`narrativePrefetchCondition`；任意非空（`!== null/undefined && String(value).trim() !== ''`）→ 聚合 fail-fast。
   - `_premiseFailExitActive = sellLegs.some(EP.isPremiseFailLeg)`；`pointTypeModuleOn` 时 `resolveEnginePremise` + `resolvePremiseLegIds` 得 `_premiseEnabled/_premiseByType/_premiseEval/_premiseLegIds/_premiseLegTypeByLegId/_premiseConfirmLegIds`。
   - 写 `_strategyDefinition=def`、`_strategyResolved={id,name,version,resolvedAt: <injected Clock ISO>, modules,legs:{buyLegs,sellLegs},pointTypes?,sellPointTypes}`；审计写回 `config.strategyResolved`（`updateConfig` 返回 `success===false` 或抛异常只 warn 不阻断；成功则 `this._experiment.config=merged`；失败不更新内存 config）。
2. **`_initializeComponents`**：`btConfig.initialBalance` 若 truthy → `this.initialBalance = btConfig.initialBalance`；然后 `super._initializeComponents()`：创建 `TokenPool({blockchain})`+initialize、`PortfolioManager`+initialize、Telegram（仅 live）、`_initializeStatsConfig()`、`createPortfolio(initialBalance || experiment.initial_capital || 10, {id:'portfolio_<expId>',blockchain,initialCapital})`（PM 实际生成 `portfolio_<n>_<Date.now()>` 覆盖 `_portfolioId`）、`RoundSummary`。
3. **`_initializeDataSources`**：顺序敏感（每步依赖前步）：
   1. 读 `backtestConfig = experiment.config.backtest || {}`；source/case 互斥校验；窗口通道 `startTime/endTime` 解析与校验；`_startTimeFilter/_endTimeFilter`（任何通道都解析，非法 ISO→NaN→仅窗口通道检查 Number.isFinite；源/Case 通道过滤时 NaN 为 falsy 行为需 §12 确认）；`_ignoreLaunchPriceBnb`；`_caseCollectionId/_casePlatforms/_caseCollectionName/_tickCacheScopeKey`；`_signalGateReal`；`_writeNormalSignals`；`_tokenAddressFilter`；源实验存在性加载（`ExperimentFactory.load`，不存在 throw）。
   2. `_tokenPool = new TokenPool(this.logger)`（**覆盖基类已初始化的实例**；注意此处第一参是 logger 而基类传的是 `{blockchain}`，属历史遗留双构造）。
   3. FA 构造前先创建 `_tickCache`（若 `cacheEnabled !== false`），并校验 frozen 互斥；然后 `platform/wsSection/wsConfig` 合并与 `wsConfig.maxTrackedTokens = btPrune.maxTrackedTokens ?? 100000`；`_sellHardExitsEnabled = wsConfig.sellHardExitsEnabled !== false`；prune 参数；`new FourMemeFactorAggregator({ fourmemeWs: wsConfig, maintainClassifierTracks:false, ignoreLaunchPriceBnb, flapP0CachePath: cwd/data/tick-cache/flap-p0-fit-cache-v1.jsonl }, logger)`。
   4. `loadFreshWalletWinrates(dbManager.getClient())` → `setFreshWalletProfiles`（**失败 throw 拒启**）；`_initFactorSellFilter(wsConfig.factorSellFilter)`（配置非法/SPT 判据非法 throw）；`FA.setMarketFeedEnabled(true)`；11 个名单 loader（smartBot/sniper 查 DB，其余文件；全部 try/catch warn fail-open）。
   5. 策略组装（§2.3 白名单）→ `new StrategyEngine({strategies: strategiesConfig})` → `getAvailableFactorIds()` → `loadStrategies(strategyArray, availableFactorIds, PreBuyCheckService.getConditionFactorKeys(), GmgnRiskCheckService.getConditionFactorKeys())`（未知因子 fail-fast throw）。**Rust 边界（§2.7 硬契约）**：legacy 条件字段已由 E3/E4 fail-fast 全空，**不得调用/构造 `PreBuyCheckService`/`GmgnRiskCheckService` 取键集**——`loadStrategies` 的 `preBuyKeySet`/`gmgnKeySet` 传空集（或按 M1 spec 传 FA 键集），`availableFactorIds` 仍用 490 键集；FA `FactorMap`→策略 `FactorResults` 的帧转换一律经 **`richer-engine::factor_adapter` 唯一实现**（M5 §10.1/§15.2 S7），回测/引擎禁止自建第二份适配器（§9.1）。
   6. 计算 `_buyTriggerKeys`（全部已装载 buy 腿 condition 的 `collectFactorKeys` 并集，空→null）、`_triggerCheapKeys`（交集 `FA.TRIGGER_CHEAP_KEYS`，空→null）、`_sgExcludedIds`（`_signalGateReal=false` 时 `getAllStrategies().filter(s=>s.signalGate).map(s=>s.id)`，空→null；`_signalGateReal=true` 时 null）、`signalGateReal` 门链服务（§2.4）、`_cumLossLockPct`。
   7. `faPreFilter` 注入（`backtestConfig.faPreFilter !== false` 时从每个 buy 腿 `extractBuyRangeFromCondition` 收集 ranges → `setPreFilter(ranges or null)`；日志「FA preFilter 已启用/开启但无可提取」）。
   8. **【JS 参考；Rust 不迁，§2.7 硬契约】** JS 在此构造 `PreBuyCheckService`/`NarrativeDirectCaller`/`SameNarrativeLeaderService` 并 `FA.setNarrativeFactorConfig({intervalMs:Infinity,maxAnalyses:0,noCorpusIntervalMs:Infinity,noCorpusMaxAnalyses:0})`；Rust 在到达此步前已由 §2.7 完成 fail-fast（合法配置下：七字段全空、legacy 配置不存在；门模块仅 U1 全套 `"v2"`+`factorCheck` 或 U3 三模块/`factorCheck` 全缺），**不得构造/调用上述任何服务**（零调用断言：无 PreBuyCheckService、无 NarrativeDirectCaller、无 SameNarrativeLeaderService、无 GmgnRiskCheckService.evaluateFactors；回测叙事键默认投影由 M1 FA 契约锁定 `narrativeRating=null` 等，无需 `setNarrativeFactorConfig`）。
   9. `tradeAmount`（`permanentBlockCondition` 属 legacy → 出现在实验 config 即 §2.7 fail-fast，Rust 不实现 `_evaluatePermanentBlock` 运行时）；`positionManagement.perCardBNB`（`Number(...)` finite >0 才启用）；`tickBuildSkip`；dustTickGate 与 `_minTickBnb`；blockClock 配置；stopLoss 解析；stall 腿检测 > 0；burstCooldown 配置（`_strategyDefinition.burstCooldown` 真值→归一化**五键**：check1Sec/check1MinAbsorbBnb/check2ConfirmSec/check2Sec/check2MinAbsorbBnb，并 `FA.setBurstCrewRingEnabled(true)`）；`BacktestWriteBuffer` + `_writeBufferEnabled`；`TpaGateService(config.tpaGate||{}, {logger, alignClassifiedAsOf:true})`；`TickDebouncer`；`BuySignalThrottle`；`SellConfirmDebouncer` + 退役键 warn + `_maxSellDebounceMs`。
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
| `backtest.signalGateReal` | false | `=== true`；缺省 false → `_sgExcludedIds` 全排除 signalGate 腿（回测零门信号；不构造门链服务）；true → 仅 **unified v2 门层**（U1 包构造门链服务并走 `_gateLayerEvaluate`；U3 包无 signalGate 腿不进门链；U2/模块不完整由 §2.7 A#3 E2b 启动 fail-fast；旧四挂点不实现） |
| `backtest.writeNormalSignals` | false | `=== true`；false 时点位类型 `type==='normal'` 的信号不 INSERT/UPDATE（`signalId=null`），仅 `metrics.totalSignals++`/触发记账/日志；true 时恢复插入后置 blocked。**M2 专属开关**（§6.2 S5）：M5 live/virtual 无此开关、照 JS 落 signal 行（`execution_status:'blocked'`、`execution_reason:'未归入任何点位类型（丢弃不交易）'`、消耗触发、不调 `_updateSignalStatus`）；回测保持缺省不写行，差异保留登记 |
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
| `backtest.blockIntervalMs` | undefined（450） | 原样传 `new BlockClock({blockIntervalMs})`；`!(x>0) || x>=1000` 构造 throw；数值字符串如 `'100'` 经 JS 强转通过且原值保留（core spec §4.2 Q5），非数值才 throw |
| `backtest.stripSenderAddress` | false | `=== true`；`_loadWssTicks` 组装内存 tick 时 `sender_address=null`（缓存 raw 行不动；H0/H1 臂共用缓存） |
| `backtest.writeBufferEnabled` | true | `experimentConfig.backtest?.writeBufferEnabled !== false`；false 时直写（但见 §5.3 `_bufferSignalUpdate` 空操作 quirk） |
| `backtest.knownFactorShortCircuit` | — | **【§2.7 fail-fast】** JS 在 legacy preBuy 消费；M2 回测路径保留检查：实验 config 自带 `backtest.knownFactorShortCircuit` 或 `config.preBuyCheck.knownFactorShortCircuit`（非 null/undefined）→ 拒启（默认 baseConfig 根级 `preBuyCheck` 段本身不触发）。**M5 口径（S10）**：M5 实时/虚拟不读 `experiment.config.backtest.*`（仅 E5 查实验 `preBuyCheck.knownFactorShortCircuit`；backtest 键在 M5 忽略非行为性），各自口径不同、文档各自注明 |
| `backtest.logMinLevel` | null | **【非行为/不迁】** JS 仅给 legacy PreBuyCheckService 链建独立降级 Logger；Rust 服务不存在 → 接受并忽略（no-op，不拒启） |
| `experiment.config.platform` | 'fourmeme' | `_platform`；`_platforms` 见 §2.4；`platform==='gang'` 或 `_platforms` 含 `'gang'`（含 Case 成员）→ §2.7 fail-fast（gang 不迁） |
| `experiment.config.tradeAmount` | 0.1 | `|| 0.1`（0 → 0.1） |
| `experiment.config.positionManagement.perCardBNB` | 无 | `Number(...)` finite >0 启用卡牌；否则 `_perCardBNB=null` |
| `experiment.config.stopLoss` | `{}` | `timeStopMinutes` finite >0 → 秒；`priceStopPercent` finite <0；`scanIntervalSec` finite >0 → ms；启用=任一时间/价格腿存在 |
| `experiment.config.strategiesConfig.permanentBlockCondition` | null | **【§2.7 fail-fast】** 非空字符串即拒启（legacy preBuy 结果消费，不迁移） |
| `experiment.config.onlineProfile` / 实验 ws 段 `onlineProfile` | base `false`/缺段=关 | **【§2.7 A#5 E7 fail-fast】** 读**实验自有键**（不读 base 合并）：`config.onlineProfile?.enabled === true` 或实验 `fourmemeWs/flapWs` 段 `onlineProfile?.enabled === true` → 拒启；base 默认 `false` 或缺段=关，不触发。OPB 不迁（§6.2） |
| `experiment.config.{fourmemeWs,flapWs}.{gmgnPreBuy,gmgnWalletStats,accountHealthCheck,gmgnEntryCheck}` / 根级实验 `config[svc]`（**`observationSignals` 不属 E8**） | base `false`/缺段=关 | **【§2.7 A#5 E8 fail-fast】** 实验自有键显式 `enabled === true` → 拒启（`both` 两段都查、单平台查对应段；含 `gmgnWalletStats`）；base 默认不触发；`externalMarket` 不属 E8 服务集（回测零接线，忽略）。**`observationSignals` 例外（abstract r5 Lead B3）**：不属 E8，实验显式 `enabled:true` **不 fail-fast**；Backtest 零接线（不构造服务、不写 OBSERVE 行，模拟 JS 回测行为） |
| `experiment.config.*.corpusEnrich` | base `fourmemeWs/flapWs.corpusEnrich.enabled:true`（活跃语料补采） | **不拦（不属 §2.7 拒启集合；E10）**：M2 回测无 `corpusEnrich`/无 `_enrichCorpus`/不调 `TokenCorpusEnricher`/`updateTokenCorpus`；差异 **DIV-M5-CORPUS** 已由 Lead 登记 `divergence.json`（commit `0e15cda0`，§6.2 S11）；`saveToken` 的 `narrative_material_id` 轻量提取保留（§5.2.3） |
| `experiment.config.tpaGate` | `{}` | 传 TpaGateService（`alignClassifiedAsOf:true`） |
| `experiment.config.pointTypes` / `sellPointTypes` | 无 | 由基类 `_resolveStrategyPack` 解析（§2.2） |
| `wsSection.signalDebounceMs` / `signalDebounceMaxWaitMs` | 200 / 1000（default.json）/ 引擎兜底 1500 / 5000 | 买去抖：`wsConfig.signalDebounceMs ?? 1500`、`signalDebounceMaxWaitMs ?? 5000`；三 ws 段 default.json 均 200/1000（`_test_backtest_block_clock` C11） |
| `wsSection.buySignalCooldownMs` / `buySignalMaxPerToken` / `buySignalCooldownTicks` | 3000 / 5 / 0（default.json） | 传 `BuySignalThrottle`（T110；语义见 core spec §9） |
| `wsSection.sellHardExitsEnabled` | true | `!== false`；false 停 firstBlockExit/noBuyExit/slamNoCoverExit + postFillWash/RtWave（基类统一守卫 `this._sellHardExitsEnabled === false`）；启动打停用横幅 |
| `wsSection.minTickBnb` | 0.001 | 尘门阈值 |
| `wsSection.factorSellFilter` | 无（关） | `_initFactorSellFilter`：非法 throw；缺段=关。⚠ `_factorSellFilterEvaluate` 对检测腿（sellKind==='detection'）即便无配置也进 `judgeSellGateLayer` 通过门 |
| `wsSection.factorParams` | `{}` | 传 FA；`smartBotCategory` 传给 `loadSmartBotWallets` |
| `wsSection.sellDebounceMs/MinTicks/MaxWaitMs` | — | **已退役**：仅 warn（`retiredSellDebounceKeys`，只看实验 config 自身 ws 段键在场），不生效 |
| `strategyDefinition.burstCooldown` | undefined | `undefined/null` → 关；否则（含 `{}`）归一**五键**（check1Sec/check1MinAbsorbBnb/check2ConfirmSec/check2Sec/check2MinAbsorbBnb；每键 `Number.isFinite(Number(v)) ? Number(v) : BURST_COOLDOWN_DEFAULTS[k]`）并开 FA burst ring |
| `strategyDefinition` modules | — | **§2.7 A#3（仅 unified v2 门层）**：① M3 gate0 helper：`cheatCheck/actFrontGate/buyPointCheck` 在场且值非严格 `"v2"`/未知模块或版本键→拒启（`factorCheck:'v1'`/`pointType:'v1'` 合法，不解析 Jev 版本常量）；② E2b：U1 任一三模块键在场 → 三键须全为严格 `"v2"` 且 `factorCheck` 键在场，否则逐项 fail-fast；U2 三键全缺但 `factorCheck` 在场或任一买腿 `signalGate != null` → fail-fast；U3 三键全缺 ∧ 无 `factorCheck` ∧ 无 `signalGate` 买腿 → 允许纯 `condition` 无门包（不构造门服务/不调 `_gateLayerEvaluate`）。`signalGateReal` 下 U1 的 JS 服务参数 `enabled=packMod`、`factorMode=packFactor`、BP `factorEnabled=packFactor('factorCheck')` 使 `_gateLayerUnified=true`，`_evaluateBuyPath` 只走 `_gateLayerEvaluate`；**旧四挂点 disabled 语义/旧链不实现**（无「模块缺席矩阵」） |

### 2.4 平台解析、wsConfig 合并、策略数组与门链服务构造

**平台口径**：
- `this._platform = this._experiment?.config?.platform || 'fourmeme'`（标量，仅用于选 wsSection 与缺省平台）。
- `wsSection = _platform==='flap' ? 'flapWs' : _platform==='gang' ? 'gangWs' : 'fourmemeWs'`（**`'both'` → `fourmemeWs`**）。
- `wsConfig = { ...(baseConfig[wsSection]||{}), ...(experiment.config[wsSection]||{}) }`（浅合并；实验覆盖优先）；随后 `wsConfig.maxTrackedTokens = backtest.maxTrackedTokens ?? 100000`。
- `this._platforms = this._casePlatforms || resolvePlatforms(this._platform)`：Case 通道 = 成员行 `platform` 去重并集（含 null/undefined 若成员缺平台；顺序=首见；见 §3.1.c 前 1000 成员 quirk）；其余通道：'both'→`['fourmeme','flap']`、'flap'→`['flap']`、'gang'→`['gang']`、其它→`['fourmeme']`（core spec §11）。
- `this._casePlatforms` 在 Case 前置校验时算：`[...new Set(members.map(m => m.platform))]`。

**策略数组组装白名单**（L658-729；与 live 差异见 M1-T2 `strategy-engine-legs.md` §4.4.6）：
- 对 `[['buy', buyStrategies], ['sell', sellStrategies]]` 逐腿（`s`）映射**同一对象字面量**：
  `id: `${kind}_${idx}_${s.priority || 0}``（位置 id；覆盖包 `s.id`）、
  `name: s.name || `${kind==='buy'?'买入':'卖出'}策略 P${s.priority||0}` + (buy 且 buyPhase==='first'?'·首买':buy 且 buyPhase==='repeat'?'·再买':'')`、
  `description: s.description || ''`、`action: kind`、`condition: s.condition`、`priority: s.priority || 0`、`maxExecutions: s.maxExecutions || null`、
  `buyPhase: s.buyPhase || null`、`preBuyCheckCondition: s.preBuyCheckCondition || null`、`repeatBuyCheckCondition: s.repeatBuyCheckCondition || null`、`gmgnCheckCondition: s.gmgnCheckCondition || null`、`cheatCheckCondition: s.cheatCheckCondition || null`、`signalGate: s.signalGate || null`、`narrativeCallCondition: s.narrativeCallCondition || null`、`narrativeTriggerCondition: s.narrativeTriggerCondition || null`、
  `bypassDebounce: !!s.bypassDebounce`、`lockTokenAfterSell: !!s.lockTokenAfterSell`、`cumulativeLossLockPct: typeof s.cumulativeLossLockPct==='number' ? v : null`、`sellDebounce: s.sellDebounce`、`sellPercentage: s.sellPercentage`（原样透传供 fail-fast）、`cards: s.cards`、`cooldownSec: s.cooldownSec`、`sellKind: s.sellKind || null`、`passGate: s.passGate || null`、`groups: s.groups`、`cycle: s.cycle`、`enabled: true`。
- **未透传**：`pointType`、`stalledScanAfterSec`、`factorSellFilter`、`narrativePrefetchCondition`（所以回测 `_stalledScanAfterSec` 实际恒取 DEFAULT 45，见 §2.6；T2 spec B-T2-4 已锁）。⚠ `narrativePrefetchCondition` 虽不进组装数组/不消费，但 Gate 0 **扫描 `def.buyLegs/sellLegs` 原始字段**（§2.7 A#1 第 7 字段）：非空即 fail-fast 拒启，不做「不消费所以忽略」例外（M5 E4 同口径 S2/S9）。
- `loadStrategies(strategyArray, availableFactorIds, preBuyKeySet, gmgnKeySet)`：`availableFactorIds = FactorBuilder.getAvailableFactorIds()`（490）；JS 参考：preBuy key set 由 `PreBuyCheckService.getConditionFactorKeys()` 静态取（只为键集）、gmgn 由 `GmgnRiskCheckService.getConditionFactorKeys()`。**Rust 边界（§2.7）**：legacy 条件字段已 fail-fast 全空，**不构造/不调用** `PreBuyCheckService`/`GmgnRiskCheckService`（含静态键集方法）——`preBuyKeySet`/`gmgnKeySet` 传空集（或按 M1 spec 传 FA 键集）；`loadStrategies` 签名与归一化语义遵循 M1-T2 spec。
- `_buyTriggerKeys`：所有已装载 strategy `action==='buy' && condition` 的 `ConditionEvaluator.collectFactorKeys(s.condition)` 并集；`try/catch` 吞非法（已由 loadStrategies 拒启）；size=0→null。
- `_triggerCheapKeys`：`FA.TRIGGER_CHEAP_KEYS` 与 `_buyTriggerKeys` 交集；空→null。
- `_sgExcludedIds`：`_signalGateReal ? []`（实际 null）: `getAllStrategies().filter(s=>s.signalGate).map(s=>s.id)`（无 action 过滤，见 §12）；空→null。
- `_cumLossLockPct`：卖腿 `cumulativeLossLockPct != null` 的数值数组非空取 `Math.max(...)`（空→null；含 NaN → NaN）。
- `_premiseEnabled` 等由 `_resolveStrategyPack` 设置；回测 `_premiseGateAnchorMs(nowMs)={return nowMs}`（虚拟时刻）。

**`signalGateReal` 门链服务（L783-836）**：
- `_wsCfg = this._experiment.config?.fourmemeWs || {}`（⚠ **只读实验 config 的 fourmemeWs**，不合并 baseConfig，也不随 wsSection 选 flapWs/gangWs——与 wsConfig 不同源，§12）。
- `CheatCheckService({..._wsCfg.cheatCheck, persist:false, settleDelayMs:0, enabled: packMod('cheatCheck')}, logger, {...memDeps, factorMode: packFactor('cheatCheck')})`；`BuyPointCheckService({..._wsCfg.buyPointCheck, persist:false, settleDelayMs:0, enabled: packMod('buyPointCheck'), factorCheck:{..._wsCfg.buyPointCheck?.factorCheck, enabled: packMod('factorCheck')}}, logger, {...memDeps, factorMode: packFactor('buyPointCheck')})`。
  - `packMod(m) = this._strategyDefinition?.modules?.[m] != null`（键在场=启用）；`packFactor(m) = modules[m] === FACTOR_GENERATION_KEY`（`module-registry` 导出）。
  - `memDeps.pullTicks = (token, anchorMs) => memPullTicksFromIndex(this._tokenTickIndex, token, anchorMs)`（并在外层包了一层调试 wrapper：空结果时 `console.error('[MEM-MISS-DEBUG] …')`；非业务日志）。
- `_cheatGateAwaitMs = finite>0(_wsCfg.cheatCheck?.gate?.awaitMs) ? v : 15000`；`_bpGateAwaitMs` 同构。
- `_actFrontGateEnabled = packMod('actFrontGate')`；`_gateLayerUnified = packFactor('cheatCheck') && packFactor('actFrontGate') && packFactor('buyPointCheck') && _cheatCheckService.factorMode===true && _cheatCheckService.enabled && _buyPointCheckService.factorMode===true && _buyPointCheckService.enabled && _buyPointCheckService.factorEnabled`（JS 参考：全因子代包为 true 时走 `_gateLayerEvaluate` 一次取数统一门层；否则走 Jev/混代旧四挂点）。
- 启动日志「🚪 signalGateReal 门链真调已启用… | ⚡因子代（零 Jev）：…」。
- **Rust 边界（§2.7 A#3/C，仅 unified v2；S1）**：只有 §2.7 判定为 **U1**（三模块严格 `"v2"` + `factorCheck` 键在场）的包允许进入门链；在 `signalGateReal=true` 时其服务参数满足 `_gateLayerUnified === true` ⇒ **只调 `_gateLayerEvaluate`**（五段/gateLayer 落痕）；`signalGateReal=false` 不构造门链服务（仅 `_sgExcludedIds` 排除 signalGate 腿，C1）；**U2 启动即 fail-fast（E2b）**；**U3** 无 `signalGate` 买腿、无门服务构造、不调 `_gateLayerEvaluate`；**旧四挂点 / 任何模块缺席 disabled 语义 / 旧链不实现**（JS 的 `_gateLayerUnified===false` 分支在 Rust 不可达、不落代码）。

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
| 缓存 frozen 缺失/损坏/形状不符 | 见权威配套 spec §2.3/§2.6/§7（不重复） |
| `maxTickRows` 超限 | `回放 tick 总量超出分页保护上限（<max>）` |
| tick 拉取 3 次失败 / 单 token 对账失配 | `读取 wss_price_ticks 失败（连续 3 次）: …` / `wss_price_ticks 单 token 对账失配（keyset 拉到 <got> ≠ count <expected>）: <token>` |
| head 锚 3 次失败 / probe 3 次失败 / anchorExists 失败 | `wss_price_ticks 表头锚获取失败（连续 3 次）: …` / `wss_price_ticks 增量探针失败（连续 3 次）: …` / `wss_price_ticks 锚行核验失败: …` |
| 窗口 token_create 事件 3 次失败 | `读取窗口 token_create 事件失败（<p> <s>~<e>，连续 3 次）: …` |
| graduation 3 次失败 | `读取 wss_events graduation 失败（连续 3 次）: …` |
| frozen tick cache `getOrFetch` 校验 | 见权威配套 spec §2.3/§2.6/§7（不重复） |
| Gate 0 停用服务依赖（legacy 七字段/config/非 `"v2"` 门模块/unified-v2 完整性 U1·U2/OPB/默认关服务显式启用/gang） | `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`；精确判定键/文案/U1·U2·U3 见 §2.7 |

装载组内 fail 语义：`Promise.all(groupA)` 任一 reject → 整体 reject 阻断启动；Rust 允许路径 groupA 仅 ticks/graduation/TPA 分类预载（§3.2；叙事/同名/sniper 分支属 §2.7 不迁，`_preloadSniperFlagsSafe`/`_loadSameNameSnapshots` 的 warn fail-open 不迁移）；roster loaders catch warn；fresh wallet 直抛。

### 2.6 初始化期模块级/进程级副作用（对拍必须隔离/复位）

- `FA.setMarketFeedEnabled(true)`：模块级单例，`finally` 里 `setMarketFeedEnabled(false)`。
- **JS 参考（不迁）**：`FA.setNarrativeFactorConfig(...)` 与 stop 时 `clearNarrativeFactors`——叙事引擎不迁、无叙事因子注入；FA 490 键中的叙事投影默认值由 M1 FA 契约锁定（`narrativeRating=null` 等）。
- `FA.setFreshWalletProfiles(map)` / 11 个静态 roster loader（FA 侧允许迁移；进程级静态快照；Rust 必须显式注入/复位，见 §7.1/§7.3）。
- `_strategyDefinition` 审计写回 `config.strategyResolved`（DB experiments.config 更新；失败 warn）。
- **JS 参考（不迁）**：`_preBuyCheckService`/`_narrativeCaller` 构造与 initialize——Rust 不构造（§2.7 fail-fast 后零依赖；零调用断言）。
- `flapP0CachePath = path.join(process.cwd(),'data','tick-cache','flap-p0-fit-cache-v1.jsonl')`：FA fitFlapP0 缓存文件（影响性能/落盘，不改变输出——FA spec 声明）。
- `getAvailableFactorIds()` 每次实例化 `new FA({})` 拿键集（在 `assertPointTypesValid` 与 Backtest 策略装载各一次）→ 触发 FA 构造/默认参数加载（无 DB；名单静态 loader 若未加载则默认空/未加载态）。
- Engine stop 清理：`_buySignalThrottle.clear()`；TPA `destroy()`；market feed 关闭（FA 叙事常量清理不迁）。

### 2.7 停用服务依赖 fail-fast（Lead 裁定 · QA M2 B1 硬契约 + M5 r3 §3.7 S1–S12 同步）

> **Gate 0 裁定**：叙事分析/直调/预载（买+卖腿七字段含 `narrativePrefetchCondition`）、Jev v1/非 `"v2"` 门模块、legacy preBuy、GMGN 旧条件、gang 平台、OPB、默认关服务 `S={gmgnPreBuy,gmgnWalletStats,accountHealthCheck,gmgnEntryCheck}`（实验自有键显式 `enabled:true`）不迁移（`observationSignals` 按 abstract r5 Lead B3 剔除 E8：不迁移但显式启用不拒启、Backtest 零接线）；`BacktestEngine` Rust 遇依赖它们的配置**启动前显式报错拒启**（不得构造可调用 stub、不得静默跳过、不得落入「全拒/零信号」、不得偷偷执行）。**仅迁 unified v2 门层（S1）**：U1（三模块严格 `"v2"` + `factorCheck` 在场）→ 统一门层；U2（缺门但 signalGate 腿/factorCheck）→ fail-fast；U3（无三模块/无 factorCheck/无 signalGate/不调 `_gateLayerEvaluate` 纯 `condition` 包）→ 允许；旧四挂点 disabled 语义/旧链不实现。pointType/判据/臂（含 `active:false`）**全部迁移**（§6.3）。**M5 同步（S1–S12）**：本表与 M5 r3 §3.6/§3.7 对齐；`DIV-M5-CORPUS` 已由 Lead 登记 `docs/rust-migration/divergence.json`（commit `0e15cda0`，S11）；M5 实时/虚拟不读 `experiment.config.backtest.*`（E11，S10），M2 回测保留 `backtest.knownFactorShortCircuit` 检查。

**A. 判定键与形状（按序扫描，聚合全部违规后一次抛出）**：

| # | 来源 | 判定键/形状 | 判定 | 说明 |
|---|---|---|---|---|
| 1 | 策略包 `definition.buyLegs/sellLegs`（`def` 原始字段；买/卖腿均扫；**扫描序 buyLegs→sellLegs，腿内字段固定序**）；组装后 `strategyArray` 由 `def` 同值透传六字段（无 `narrativePrefetchCondition`），若校验器另扫该数组仅作**同值冗余复核**，不产生额外违规（判定以 `def` 为准，与 M5 一致） | `preBuyCheckCondition`、`repeatBuyCheckCondition`、`gmgnCheckCondition`、`cheatCheckCondition`、`narrativeCallCondition`、`narrativeTriggerCondition`、`narrativePrefetchCondition` | 值非 `null/undefined` 且 `String(value).trim() !== ''` → 违规 | **七字段全部列入**（E3/E4 同口径 S2/S9）。`cheatCheckCondition` 明确列入（JS 回测不消费也拒——不做「仅校验不执行」例外）；**`narrativePrefetchCondition` 为第 7 字段**：即使不在 Backtest `strategyArray`/不消费，携带即表示依赖 legacy 叙事预触发 → 非空即 fail-fast（不做「不消费所以忽略」例外）；扫描以 `def.buyLegs/sellLegs` 原始字段为准（组装后数组六字段同值透传、Prefetch 不透传，扫描组装数组不增加覆盖） |
| 2 | 实验 `config`（仅实验 own key 覆盖；**默认 base 根级 `preBuyCheck` 不触发**） | `config.preBuyCheck`（own key 非 null）、`config.preBuyCheck.knownFactorShortCircuit`（非 null）、`config.backtest.knownFactorShortCircuit`（非 null；**M2 回测路径保留检查**）、`config.strategiesConfig.permanentBlockCondition`（trim 非空） | 命中任一 → 违规 | legacy preBuy/永久阻断链已不迁；`backtest.logMinLevel` 非行为性（no-op 允许）。**S10**：M5 实时/虚拟不查 `backtest.*`（仅 E5 查实验 `preBuyCheck.knownFactorShortCircuit`），M2 保留回测路径 `backtest.knownFactorShortCircuit` 检查，各自口径 |
| 3 | 策略包 `definition.modules`（E2 + E2b） | **E2**：`cheatCheck`/`actFrontGate`/`buyPointCheck` 在场且值 `!== "v2"`（严格字符串 `FACTOR_GENERATION_KEY`）。**E2b（unified-v2 完整性，M5 §3.6.2）**：`M=def.modules`；`hasKey(k)=M 为对象且 own property`；`hasAnyGateKey=hasKey(cheatCheck) ∨ hasKey(actFrontGate) ∨ hasKey(buyPointCheck)`；`gateComplete=三键均 own 且值严格字符串 "v2"`；`hasFactorCheck=hasKey(factorCheck)`；`hasSignalGateLeg=def.buyLegs.some(l=>l && l.signalGate!=null)` | E2 命中→违规（**先于 `resolveModules`**，不解析 Jev 题集版本常量；无论 `signalGateReal` 取值）；E2b 逐情形见右列 | **U1** `hasAnyGateKey === true` → 必须 `gateComplete && hasFactorCheck`，否则 fail-fast（缺失三键按 `GATE0_JEV_MODULES` 序逐项报 + missing `factorCheck`）；通过→唯一合法路径 **unified v2 门层**（`_gateLayerUnified=true`：所有 `signalGate` 买腿走 `_gateLayerEvaluate` + 五段/gateLayer 落痕；无旧四挂点、无旧链回退）。**U2** `!hasAnyGateKey && (hasFactorCheck ∨ hasSignalGateLeg)` → fail-fast（列缺失三键+`factorCheck`（若缺）+ signalGate 原因）；不得静默跳过 signalGate 腿/当无门纯买。**U3** `!hasAnyGateKey && !hasFactorCheck && !hasSignalGateLeg` → 允许无门纯 `condition` 包（不构造门服务/不调 `_gateLayerEvaluate`；买腿仍须过 E3/E4 与 E5/E6；任一买腿有 `signalGate` 即落 U2）。`factorCheck:'v1'`（纯代码 FP183，非 Jev）与 `pointType:'v1'` 合法；未知模块名/版本键走标准 module-registry fail-fast；非对象/数组/nullish `modules` 由 `resolveModules`/`assertModuleKey` 标准报错。**旧四挂点 disabled 语义/旧链不实现**：`_factorGateEvaluate`/`_actFrontGateEvaluate`/`_cheatGateEvaluateBinary`/`_bpGateEvaluate`/`_cheatGateEvaluate` Rust 不实现（Gate0 确保不可达；`_cheatGateFactorEvaluate` 仅 JS 参考） |
| 4 | 平台 | `config.platform === 'gang'`，或解析出的 `_platforms` 含 `'gang'`（含 Case 成员并集），或任意装载 token 行/源 meta `platform==='gang'` | 命中 → 违规 | Gate 0 gang 平台不迁；不构造 gang 分支/常量；未知/缺省平台回落 `['fourmeme']` 不拒 |
| 5 | 实验 `config` 自有键：OPB 与默认关服务（E7/E8/E10；**只读实验自有键，不读 `_mergedWsConfig()` base 合并**） | ① **onlineProfile（E7）**：`config.onlineProfile?.enabled === true`，或实验 ws 段覆盖 `config.fourmemeWs?.onlineProfile?.enabled === true` / `config.flapWs?.onlineProfile?.enabled === true`（base 默认 `false` 或缺段=关，不触发）。② **默认关服务集 `S = {gmgnPreBuy, gmgnWalletStats, accountHealthCheck, gmgnEntryCheck}`（E8，含 `gmgnWalletStats`；**`observationSignals` 已按 abstract r5 Lead B3 剔除**）**：`config[section]?.[svc]?.enabled === true`，`section ∈ {'fourmemeWs','flapWs'}`（`both` 两段都查；单平台查对应段）；以及根级实验 own key `config[svc]?.enabled === true`（base 默认 `false` 或缺段=关，不触发）。③ **corpusEnrich（E10）**：base `fourmemeWs/flapWs.corpusEnrich.enabled:true` 属活跃语料补采 → **不拒启**（不在服务集 S；无论 base 或实验段均不触发本 fail-fast）；`externalMarket` 不属 E7/E8 集合（BacktestEngine 零接线 → 忽略）。**`observationSignals` 例外（Lead B3 / abstract r5 §3.6.3 E8）**：显式 `enabled:true` **不拒启**、不产生任何违规条目；BacktestEngine 源码零接线 → 不构造 `ObservationSignalService`、不写 OBSERVE 行、不调用 `init/evaluate`（与 JS 回测行为一致；观察键默认投影不变） | ①②命中 → 违规；③不拒启；`observationSignals` 永不触发 E8 | **S3/S12**：显式实验级 `enabled:true` → fail-fast（不构造服务 stub/不调用；JS 回测零接线也按 Lead 裁定统一拒启；含无引擎接线的 `gmgnWalletStats`）。`corpusEnrich` 不拦：**DIV-M5-CORPUS** 已由 Lead 登记 `divergence.json`（commit `0e15cda0`）；**M2 无语料补采**（无 `_enrichCorpus`/`TokenCorpusEnricher`/`updateTokenCorpus`；`saveToken` 的 `narrative_material_id` 轻量提取保留 §5.2.3）。base 根 `preBuyCheck` / base `corpusEnrich` true / `observationSignals.enabled:true` 归入「不得误拒」正例 |

**B. 时机、错误语义与退出码**：
- 时机与固定顺序（r4 对齐 M5 §3.6.2/§3.6.4）：`initialize` 内、**任何网络/Jev 调用、DB 写与回放之前**：
  ① 实验 config 检查 **E1 gang → E5/E6（`config.preBuyCheck` own key / `preBuyCheck.knownFactorShortCircuit` / `backtest.knownFactorShortCircuit` / `strategiesConfig.permanentBlockCondition`）→ E7 onlineProfile → E8 默认关服务**；
  ② `strategy_library` 读取（取 `definition`）；
  ③ **E2 非 `"v2"` 检查**（M3 gate0 helper；`Object.keys(modules)` 原序；先于 `resolveModules`）；
  ④ **E2b unified-v2 完整性**（U1/U2/U3；按 `GATE0_JEV_MODULES` 序报缺失键 + `factorCheck` + signalGate 原因；U3 允许）；
  ⑤ `resolveModules`/`assertModuleKey` 纯解析（未知模块/版本标准错）；
  ⑥ pointType/sellPointTypes/sellDebounce/sellKind/腿绑定/`stallClose` 标准校验；
  ⑦ **E3/E4 leg 字段扫描**（buyLegs 逐腿 → sellLegs 逐腿；腿内字段固定序）；
  ⑧ 策略数组组装 + `loadStrategies` 校验（未知因子 fail-fast）。
  以上全部**先于**任何门服务实例化/FA 构造/DB 写/collector 启动；失败时不得构造 FA/门链服务/PreBuy/Narrative/GMGN 服务，不得开始 tick 装载或回放，不得写 signals/trades/stats/portfolio_snapshots。
  **相位边界（B3 硬契约）**：`initialize` 与 `validate_startup` 一律按 `config(E1→E5→E6→E7→E8) → [读包] → E2(M3 helper) → E2b → resolveModules/assertModuleKey + 标准校验（pointType/sellDebounce/sellKind/腿绑定）→ E3/E4 → 组装/加载`；**E3/E4 不得先于标准校验执行**（混合非法包「未知模块 `bogus` + legacy 腿」必须返回 resolver 标准错 `BACKTEST_STRATEGY_PACK_INVALID`/`策略包 modules 携带未知模块名 …`，不得返回 Gate0 E3/E4；E2/E2b 违规仍先于标准校验返回 Gate0）。`check_gate0` 全量聚合入口仍按上式顺序聚合 config→modules→buyLegs→sellLegs（单测/fixture 聚合语义不变）。**标准校验标识透传（B7）**：标准解析（`resolveModules`/标准校验）必须使用真实 `strategy_library` 行（真实 `name`/`version`/`id`/`definition`）与调用方真实 `experiment_id`——`[T263] 策略包 <name> v<version>`、`[T233]`、`[T29X]`、`[T202] 实验 <id>`、`[T202] 策略包 <name>` 与 `[pointType] 实验 <id>` 文案不得出现伪造 name/version/experiment id；无真实 PackRow 的旧 `validate_startup` 仅做无标识 `resolveModules`/pointType baseline 检查，带真实 PackRow 的调用走 `validate_startup_with_pack`。
  **启动失败状态写回（B4）**：`main.js` catch → `ExperimentFactory.updateStatus(id,'failed')` → payload `{status:'failed', stopped_at:Clock ISO}`（无 `updated_at`；JS 内部两次 `new Date().toISOString()`，后者覆盖 stopped_at → Clock 消耗 `ExperimentStatusStoppedAt` ×2 取第二次）；`--force` 置 initializing → `ExperimentFactory.updateStatus(id,'initializing')` → payload 仅 `{status:'initializing'}`（无 updated_at、不消耗 Clock；DB 错内部 catch 返回 false，进程不中止）；`running` 由启动流程（`_updateExperimentStatus('running')` / M2 CLI 边界）写 `{status:'running', updated_at, started_at, stopped_at:null}`（显式 null）；回放内部失败 `_updateExperimentStatus('failed')` 写 `{status:'failed', updated_at}` **不写 stopped_at**（Q-STATUS-FAILED 不变）。
- 错误类型/码：`Error`/`StrategyError` 含 `code = 'BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY'`（复用 M3 常量）与定位短语 `Jev v1 module excluded by Gate 0`，及结构化 `violations: [{kind:'jev_module'|'unified_module'|'leg_field'|'config'|'service_enabled'|'gang', module?, key?, value, field?, path?, legKind?, legIndex?, legId?, message}]`；扫描顺序固定：config（E1→E5→E6→E7→E8）→ modules（M3 helper `Object.keys` 原序 → E2b 缺失项按 `GATE0_JEV_MODULES` 序 + `factorCheck` + signalGate 原因）→ buyLegs（E3→E4 字段序）→ sellLegs（E3→E4 字段序）。
- 文案模板（**唯一模板源 = M3 `rust/crates/richer-strategy/src/strategy/gate0.rs` 实文件 + M5 §3.6.1/§3.6.3/§3.6.4；本处逐字对齐、fixture 锁定**；多条按扫描顺序以 `"\n  - "` 连接；占位符约定（与 M5 §3.6.3 同文）：`<JSON value>` := JS `value.js_json_stringify()`（`JSON.stringify` 语义；字符串带引号，如 `"v1"`；`null`/数字/布尔/数组/对象原样 JSON）；不使用 `<JSON>`/`<JSON key>` 占位）：
  - **聚合头（唯一，含错误码与定位短语；= `gate0_jev_module_error_message` 输出首行）**：`[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：`；整串 = 聚合头 + `"\n  - "` + 各违规条目按扫描顺序以 `"\n  - "` 连接（首条同样前缀 `"  - "`，与 helper 输出逐字一致）。
  - **E1 gang**：`平台 gang 不迁移（来源=<config.platform|resolved platforms|token meta>）`
  - **E2 module**（M3 helper 实文件逐字）：`策略包 modules.<module>=<JSON value> 为 Jev 代（非因子代 "v2"）—— Jev v1 不迁移`
  - **E2b unified_module**（逐项）：
    - `策略包 modules.<module> 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 "v2"）`
    - `策略包 modules.factorCheck 缺席（unified v2 门层需 factorCheck 启用）`
    - `策略包含 signalGate 买腿但 modules 未启用 unified v2 门层（cheatCheck/actFrontGate/buyPointCheck 须全为 "v2" 且 factorCheck 在场）`
  - **E3 leg（非叙事字段，逐条）**：`策略腿字段 <field>（<buy|sell>[<idx>] id=<legId>）=<JSON value> —— legacy preBuy/GMGN 旧条件/cheat 旧条件不迁移`
  - **E4 leg（叙事字段，逐条）**：`策略腿字段 <field>（<buy|sell>[<idx>] id=<legId>）=<JSON value> —— legacy 叙事直调/触发/预触发不迁移`
  - **E5 config（legacy preBuy）**：`实验配置 <path> 在场（=<JSON value>）—— legacy preBuy 链不迁移`（`<path>` ∈ `config.preBuyCheck` / `config.preBuyCheck.knownFactorShortCircuit` / `config.backtest.knownFactorShortCircuit`〔末项为 M2 回测路径专属，S10〕）
  - **E6 config（永久阻断）**：`实验配置 <path> 在场（=<JSON value>）—— legacy 永久阻断链不迁移`（`<path>` = `config.strategiesConfig.permanentBlockCondition`）
  - **E7/E8 service_enabled**：`实验配置 <path>.enabled=true（<svc> 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移`（E7 `<svc>`=`onlineProfile`；E8 `<svc>` ∈ 服务集 S `{gmgnPreBuy, gmgnWalletStats, accountHealthCheck, gmgnEntryCheck}`；`observationSignals` 无拒启条目）
- 失败传播与退出码（§1.4）：`main.js start-experiment` catch → release lock → `updateStatus(id,'failed')` → **exit 1**；`run-engine.js` catch → exit 1；库调用返回 `Err`（无部分副作用）。不得打印成功、不得写 `收益统计已写入`。

**C. 允许的非迁移子路径与精确行为（零 Jev/零 legacy 服务调用）**：
1. `signalGateReal=false`：允许；`_sgExcludedIds` 排除全部 `signalGate` 腿 → 这些腿零信号（纯 `condition` 腿不受影响）；不构造任何门链服务。⚠ E2/E2b 模块完整性检查是启动期 Gate0（**无论 `signalGateReal` 取值都执行**）：U1 包（三模块 `"v2"`+`factorCheck`）通过后按本行排除；U2 包即使 `signalGateReal=false` 也 fail-fast。
2. 纯 `condition` 非 `signalGate` 腿（七字段全空、无 legacy 配置；U3 包，或 U1 包中不带 `signalGate` 的腿）：允许。执行策略 `evaluate` + T110 + 执行；原 legacy 段在空字段下等价于**纯默认投影**：`shouldPerformPreCheck=false` → `preBuyCheckResult={canBuy:true, checkReason:'跳过购买前检查'}`；`narrativeCallInfo=null; narrativeLeaderInfo=null; gmgnCheckInfo=null`；pass metadata 更新 `{tokenCreateTime, trendFactors, narrativeCall:null, narrativeLeaderCheck:null, gmgnCheck:null, preBuyCheckFactors: buildPreBuyCheckFactorValues(preBuyCheckResult), preBuyCheckResult:{canBuy:true, reason: preBuyCheckResult.checkReason || 'passed'}}`——**纯跳过路径的 `reason` 为 `'跳过购买前检查'`（S4）**，不是 `'passed'`（`'passed'` 仅在 `checkReason` 缺失时的兜底）。纯 FactorBuilder 函数迁移；零服务调用/无 `_tokenBlacklist`/无 `_permanentBlockCondition`/无 `_routerGateState` 写入。**fixtures 影响（S4）**：所有断言纯 `condition` 腿最终 signal metadata 的 fixture 必须期望 `preBuyCheckResult.reason === '跳过购买前检查'`（`bt-quirk-legacy-default-meta`、`eng-gate0-*`/`bt-t1-gate0-*` 正例纯路径、`bt-t5-buy-001`、`bt-quirk-buy-meta-factors` 及端到端/大窗信号 metadata 对拍）。
3. **U1 包 + `signalGateReal=true`（仅 unified v2 门层）**：`_gateLayerUnified=true`，所有 `signalGate` 买腿只走 `_gateLayerEvaluate`（一次取数；`factorCheck/tpaGate/actFrontGate/cheatCheck/buyPoint/gateLayer` 五段/gateLayer 落痕；`persist:false`/`settleDelayMs:0`/mem `pullTicks`/`anchorMs=nowTs`）；无旧四挂点、无「模块缺席 disabled 语义」、无旧链回退。`pointType` 模块缺席不在 E2b 拒启范围（M5 未列为 Gate0 项）：按 JS `_classifyPointType` 返回 null（无 normal 丢弃/policy null）。`factorCheck` 键在场即 `packMod('factorCheck')=true`（BP 服务 `factorEnabled` 满足），故 U1 在 JS 服务参数下 `_gateLayerUnified===true`；Rust 不实现 `_gateLayerUnified===false` 的门链分支。
4. 任何路径均**不得**出现：`PreBuyCheckService`、`EarlyParticipantCheckService`、`SameNameTokenService`、`StrongTraderPositionService`、`WalletClusterService`、`WalletLabelService`、`sniper-detector`、`GmgnRiskCheckService.evaluateFactors`、`NarrativeDirectCaller`、`SameNarrativeLeaderService`、`_preloadNarrativeRows`、`_loadSameNameSnapshots`、`_preloadSniperFlagsSafe`、`_buildEarlyReplayIndex`、`_evaluatePermanentBlock` 调用；**旧链函数 `_factorGateEvaluate`/`_actFrontGateEvaluate`/`_cheatGateEvaluateBinary`/`_bpGateEvaluate` 不实现**（旧测试仅参考，不作 oracle）。
5. FA 490 键中的停用投影键（`narrative*`、`gmgnEntry*`、`issuerAccountState`、`cheat*` 等）仍由 M1 FA 按默认 null/0 迁移并对拍（`docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md` §9）。

**D. 验收/fixture（M2-T1/M2-T3/M2-T5；命名归属与 M5 §13.3.4/§16.2 统一）**：

- **fixture 归属与复用映射**（B3）：共享 `richer-engine::abstract::strategy_pack` 的 Gate0 fixture 统一为 **`eng-gate0-*`**（M5 §13.3.1 路径 `rust/fixtures/engine/fixtures/`，M5 §13.3.4/§16.2 必配；由 **M2-T3** 交付并冻结接口，M5-T1/T2 验收共用；schema 见 M5 §13.3.2，startup fail-fast expect 形状与 M2 §7.3 共用）。M2 保留的 `bt-t1-gate0-*` / `bt-t1-gate0-failfast-*` / `bt-t1-gate0-notrigger-*` 为 **M2-only 扩展**（Backtest 专属路径，不重复建共享规则）；孤立引用 `bt-t5-failfast-*` **已删除**（fail-fast 验收由 `eng-gate0-*` + `bt-t1-gate0-*` 承接，M2-T5 复用）。
- **正例**（`eng-gate0-*` 共享必配 + `bt-t1-gate0-*`/`bt-t1-gate0-notrigger-*` M2 扩展）：U3 纯 `condition` 腿、U1 三模块 `"v2"`+`factorCheck`、`signalGateReal=false`、base 默认配置不误拒——含 base 根 `preBuyCheck` 对象、base `corpusEnrich.enabled:true`、base 默认关服务 false/缺段、**实验 `observationSignals.enabled:true` 不拒启（Lead B3）**、`externalMarket` 零接线；纯跳过 metadata `reason='跳过购买前检查'`。
- **反例**（`eng-gate0-*` 共享必配 + `bt-t1-gate0-failfast-*` M2 扩展）：七字段逐个非空（buy/sell 腿；含非字符串对象按 `String(...)` 规则，Q-PREBUY-STRING）；config 路径逐个（含 M2 专属 `backtest.knownFactorShortCircuit`）；三 Jev 模块逐个非 `"v2"`（含 `"v1"`/`"v3"`/null/非字符串）；E2b U1 缺模块/缺 `factorCheck`、U2 仅 `factorCheck`/仅 signalGate 腿；gang 三来源逐个；onlineProfile 根键与实验 ws 段；默认关服务逐个（含 `gmgnWalletStats`、ws 两段与根级；`both` 两段都查）；多违规聚合/顺序/文案（逐字对齐 §2.7 B / M5 §3.6.1/§3.6.3/§3.6.4）。
- **零调用断言**：所有 Gate0 拒启 fixture 设 `expect.exit='startup_fail_fast'`、`error_code='BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY'`、`error_contains`（聚合头+条目精确前缀）、`call_counts` 零调用（§7.3）。

| fixture id | 归属/性质 | 覆盖 | 复用/映射 |
|---|---|---|---|
| `eng-gate0-*` | **共享必配**（M2-T3 交付；M5 §13.3.4/§16.2 验收；M5-T1/T2） | E1–E11 正反例逐个、U1/U2/U3、七字段 buy+sell、聚合顺序/文案、base 不误拒、zero-call | M2-T1 `bt_t1_gate0_*` 守卫单测同口径；M2-T5 复用本组反例 |
| `bt-t1-gate0-*` | **M2-only 扩展**（Backtest 正例/专属） | 回测专属正例（U3/U1/`signalGateReal=false`/base 叠加/纯跳过 metadata `reason='跳过购买前检查'`） | 共享正例复用 `eng-gate0-*`，仅补回测专属差异 |
| `bt-t1-gate0-failfast-*` | **M2-only 扩展**（Backtest 反例补充/别名） | `backtest.knownFactorShortCircuit`、回测 config 路径、七字段 `String(...)` 边界、E2b/gang/onlineProfile/默认关服务逐项及聚合文案 | 共享反例复用 `eng-gate0-*`；Backtest 专属条目以本组扩展 |
| `bt-t1-gate0-notrigger-*` | **M2-only 扩展**（base 不误拒） | base 根 `preBuyCheck` 对象、base `corpusEnrich.enabled:true`、base 默认关服务 false/缺段、`externalMarket` 零接线 | 共享 base 不误拒映射 `eng-gate0-*`，此处加回测 base/ws 配置叠加 |
| `bt-t5-failfast-*` | **删除（孤立引用）** | — | 由 `eng-gate0-*`（共享反例）+ `bt-t1-gate0-failfast-*`（Backtest 扩展）承接 |

旧 `_test_backtest_narrative_gate`/`_test_backtest_trigger_leg`/`_test_backtest_preload_overlap`（legacy 分支）/`_test_backtest_load_fast` E/`_test_permanent_block_cache`（运行时）只作配置解析/fail-fast 参考。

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
  - `absorb(rows)` 去重：`collected: Map<token_address, row>`；同地址仅在 `new Date(row.block_time).getTime() < new Date(prev.block_time).getTime()` 时替换（最早 `block_time` 保留，**相等保留先 absorb 的行**）。⚠ 两半并发分支谁先 absorb 取决于 DB 响应时序 → **确定性对拍由录制 fixture 锁顺序（`windowCreateTrace`，§7.3）；Rust 默认逐位复刻不得改排序**。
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
- ⚠ **quirk（§3.8 必测 Q-CASE-1，B4：默认逐位复刻）**：集合成员 >1000 时，前置校验/未同步扫描/`_casePlatforms` 只覆盖前 1000 行（无 order 任意子集）→ 可能导致平台并集漏平台、未同步成员漏检；`_loadTokenMetadataFromCaseSet` 实际分页拉到 5000 票。**Rust 必须按 JS 逐位复刻（无 order `.limit(1000)`）**；修复只能作为 divergence 登记 `divergence.json` 并由 Lead 裁定 + 双行为 fixture；不得默认修复。

**(2) `_loadTokenMetadataFromCaseSet`（L1637）**：
- `CASE_MEMBER_LIMIT=5000, PAGE=500`。
- `case_collection_tokens.select('id',{count:'exact',head:true}).eq('collection_id', caseId)`；错→throw；`count != null && count > 5000` → throw 超上限；**quirk（§3.8 Q-CASE-2，默认逐位复刻）：`count == null` 时 `for (let from=0; from<count; from+=500)` 不执行且对账 `list.length !== (count || 0)` 为 `0!==0` false → 静默空集（无 fail-loud）**；不得默认改 fail-loud，修复须 divergence+Lead。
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

**JS 参考原文（Gate 0 不迁路径，仅供配置解析/失败对照）**：JS 组 A 还发 `_preloadNarrativeRows()`、legacy 时 `_loadSameNameSnapshots()`/`_preloadSniperFlagsSafe()` 与组 B `_buildEarlyReplayIndex()`。**Rust 实现契约（§2.7 fail-fast 后）**：这些依赖全部不可能存在，**不实现、不调用**；内部不变量 `_usesLegacyPreBuy === false`（恒 false，断言；JS 原文的字段串判断在 Rust 中无需存在）。

```text
tpaLoadActive = !!(tpa && _isTpaGateActiveForLoad())
groupA = [ _loadWssTicks(), _loadGraduationEvents() ]          # Rust 仅此两项
if (tpaLoadActive) groupA += [ _preloadTpaTokenProfiles(tpa) ]
await Promise.all(groupA)                                      # 任一 reject → 启动失败（失败赢家按 §7.3 录制协议）
日志 `📊 回放数据就绪: <ticks.length> 笔 tick，<tokenMeta.size> 个代币元数据`
if (_blockClockOn) { BlockClock({blockIntervalMs:_blockIntervalMs}); annotate(_ticks); cadence 校验（!ok → logger.error；不中断） }
构建 _tokenTickIndex = Map<lower(token), tick[]>（跳过空 token_address；保持 _ticks 顺序）
if (tpaLoadActive) { const annotated = ensureTicksBlockTime(_ticks); const traders = tpa.setWalletTicksIndex(_ticks); 日志 `TPA 门钱包索引注入: …（补 block_time N 笔）` }
```

- 并行/失败（借鉴 `_test_backtest_preload_overlap` 仅 ticks·graduation·TPA 语义）：`Promise.all` 任一 reject → `_runLoadPipeline` reject → `initialize` throw → 启动失败 exit 1；失败赢家按 JS「最先 settle」由录制 fixture 锁定（§7.3），不得默认为输入序首错。
- `_isTpaGateActiveForLoad(pointTypes=null)`：若 `!this._strategyResolved?.modules?.pointType` → false；遍历 `POINT_TYPES`（可注入）：`on = hasOwn(_pointTypeActiveById,t.id) ? _pointTypeActiveById[t.id]===true : t.active !== false`；`on && t.policy?.tpaCheck==='active'` → true；无 → 跳过 TPA 预载与钱包索引。
- **JS 参考方法（Rust 不实现）**：`_preloadNarrativeRows`（叙事预载/FA 叙事常量注入）、`_loadSameNameSnapshots`（AVE 同名快照）、`_preloadSniperFlagsSafe`（sniper 画像）、`_buildEarlyReplayIndex`（EarlyParticipant 回放索引）。旧测试 `_test_backtest_trigger_leg`/`_test_backtest_narrative_gate`/`_test_backtest_preload_overlap` 的对应分支只作 fail-fast/配置解析参考，**不作行为 oracle**。
- 允许路径零调用断言：无 `NarrativeDirectCaller`/`PreBuyCheckService`/`SameNarrativeLeaderService`/`GmgnRiskCheckService` 构造或调用；无 AVE/sniper/EarlyParticipant 查询。
- `_test_backtest_tpa_tick_time` A1~C4（TPA 允许路径）：未补 `block_time` 时钱包索引按 `t.block_time` 得 NaN 全过滤（空画像签 0.25）；补写后真实画像；as-of 截窗严格 `since < t < asOf`（锚恰在 tick 当刻不计该行）。
- 失败语义与启动链：`_runLoadPipeline` 整链 await 在 `_initializeDataSources` 末尾，装载失败 = `initialize` reject → 启动失败 exit 1（§1.4）。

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
- `_mapPool(items, limit, fn)`（L2077）：结果数组按输入索引存（输出顺序与完成序无关）；`n = max(1, min(limit, items.length))` worker 并行；`next` 共享游标；`!firstErr` 才继续派发；首个错误记录后停止派发，等在飞 settle，然后 rethrow firstErr；`items=[]` 返回 `[]`（仍创建 n=1 worker 立即退出，无 query；quirk Q-MAPPOOL-EMPTY）。`_test_backtest_load_pool` 实测：并发峰 ≤limit 且 >1、错误快速停派、按输入序返回。

### 3.4 `BacktestTickCache` 接缝（权威：**权威配套 spec §2 / S1–S4**）

`BacktestTickCache` 的全部权威语义（常量/构造/路径/sidecar 命名与 hash、磁盘格式/gzip/JSONL/meta/delta、状态机 `getOrFetch` 全分支、frozen 只读、`_pendingWrites`、错误文案、测试锚、fixture、切片 S1–S4）定义在 `docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md` §2/§6/§7，**本文件不重复定义**。本文件仅保留 `BacktestEngine` 侧接缝（对应权威 §2.7）：

- `_loadRawTickRows(supabase, addresses)`：`cacheEnabled === false` → 直接 `Promise.all(_platforms.map(p => _fetchPlatformTicksRows(supabase, addresses, p, 0, 0)))` 拼接后 `filterTickRowsByTokenSet(raw, _tokenAddressFilter)`（不建缓存目录）；否则懒建 `new BacktestTickCache({logger, experimentId})`（**无 cacheDir 透传**，固定 `cwd/data/tick-cache/backtest`），每 platform 并行 `getOrFetch({ sourceExperimentId: _sourceExperimentId || _tickCacheScopeKey, platform, addresses, forceRefresh, frozen, columnsTag: TICK_SELECT_COLUMNS, fetchRows: afterId => _fetchPlatformTicksRows(...), probeMaxId: anchor => _probeIncrementalTickId(...), anchorExists: id => _anchorRowExists(...) })`；返回行统一 `filterTickRowsByTokenSet`（缓存存全量、单票实验二次过滤）；仅 `source==='fresh'||'frozen'` 才把 `kept.length` 计入 `metrics.processedDataPoints`（miss/stale/bypass 由 fetch 内部计数）；日志 `<platform>: raw ticks 装载 source=<source>, <kept.length> 行[（token 集限定过滤 N → K）]`；合并顺序 = `_platforms` 序。
- `_loadWssTicks` 对返回行执行 §3.3.a 排序/窗滤/组装。
- sidecar 调用（token-meta/graduation）文件命名/读写原语/校验/错误文案按权威 §2.1/§2.2.4–2.2.6/§2.6；本文件 §3.1.b/§3.5 只记录调用顺序与消费语义。
- frozen 互斥/缺失/损坏 fail-loud 的文案以权威 §2.3/§2.6 为准；`_initializeDataSources` 构造期互斥 throw（§2.3）同 JS。
- 装载接缝 oracle/fixture 归权威 S4/T2：`_test_backtest_tick_cache`（83）、`_test_backtest_load_fast` A–D（42）、`_test_backtest_load_pool`（28）、`_test_backtest_platform_parallel`（21）、`bt.tick_cache.*`。

### 3.5 graduation 事件装载/消费/卖出与 sidecar

#### `_loadGraduationEvents`（L2554）

- addresses = `[..._tokenMeta.keys()]`（未排序）。
- sidecar 适用条件 `_canUseGradSidecar = !!(_tickCache && _tickCacheScopeKey)`（**窗口通道与 Case 通道有；源实验通道 `_tickCacheScopeKey===null` 无 graduation sidecar**——权威 §2.2.5）。文件名 hash（`addrDigest=sha1(sorted addresses join ',')`，输入 `${scopeKey}|${platformKey}|${startTimeFilter}|${endTimeFilter}|${addrDigest}` 取前 16hex）、读写原语、校验与错误文案以权威配套 spec §2.1/§2.2.5/§2.2.6 为准。
- **frozen 读**：`readMetaJson` 缺失/损坏/形状不符/条目非法一律 fail-loud（文案见权威 §2.2.5；缺失即 `frozen 只读模式缺少 graduation 事件快照…`）；通过后 push `{token, tsMs, fundsBnb: ev.fundsBnb ?? null, quoteToken: ev.quoteToken ?? null}` → `sort((a,b)=>a.tsMs-b.tsMs)` → 日志 `🎓 graduation 事件装载: <n> 个（token 集合 <m>，窗口内；frozen 快照，零 DB 查询）`；return。
- **正常模式**：`BATCH=50`（`.in()` URL 长度红线 8KB）；批间 `_mapPool(batches, 5, fetchGradBatch)`；每批：
  - `supabase.from(_caseCollectionId ? 'case_events' : 'wss_events').select('token_address, payload, block_time')`；Case 时 `.eq('collection_id', caseId)`；`.eq('kind','graduation').in('token_address', batch)`；3 次重试（失败 sleep 1000；第 3 次 throw `读取 wss_events graduation 失败（连续 3 次）: <msg>`）。
  - 每行：`payload = row.payload || {}`；`tsMs = Number(payload.blockTimeMs) || (row.block_time ? new Date(row.block_time).getTime() : 0)`（payload 优先；0/falsy 回落列）；`!tsMs` → warn `graduation 事件缺时间锚，跳过 | <addr>` + continue；窗口过滤闭区间（`tsMs < start` 跳过、`tsMs > end` 跳过）；push `{token: row.token_address, tsMs, fundsBnb: Number(payload.fundsBnb) || null, quoteToken: payload.quoteToken ?? null}`（**fundsBnb=0/NaN → null**）；`total++`。
  - 全局 `sort((a,b)=>a.tsMs-b.tsMs)`（JS 稳定排序；同 tsMs 的行序 = 批内 DB 返回序 + 批序；`_mapPool` 批结果按输入序 → 同 ts 跨批顺序由 `_tokenMeta` 顺序与批内 DB 序决定）。**确定性协议（§7.2/§7.3）：同 tsMs 顺序由录制 fixture（`graduationTrace`：批序/批内行序/输入 `_tokenMeta` 键序）锁定，Rust 默认逐位复刻，不得改 tie-breaker/加次级排序**。
  - sidecar 写（同 scope）：`{version:1, scopeKey, platformKey, startMs, endMs, addrDigest, savedAt: <注入 Clock ISO>, events: _graduationEvents}`（形状/校验按权威 §2.2.5）；失败 warn `graduation 事件 sidecar 写入失败（不影响本次装载；frozen 模式需预热成功）: …`。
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
- `asOf = rows.slice(0, cut)`；随后对 asOf 逐行**就地**补 `block_time`（`if (!r.block_time && r.timestamp != null) r.block_time = new Date(r.timestamp).toISOString()`；T148d）。⚠ `slice` 是浅拷贝：被补写的是 `rows[0..cut)` 的**同一批行对象**（输入 index 行被回写；`rows[cut..]` 不补写）；Rust 必须在截取前对输入行 `rows[..cut]` 就地补写（不得只克隆后补）。
- 帽：`PULL_LIMIT=3000, HEAD_LIMIT=300`；`asOf.length <= 3000` → `{rows: asOf, anchorTickCount: asOf.length, capped:false}`；否则 `tail = asOf.slice(-3000)`；`headOnly = rows.slice(0, 300)`（**从全量 rows 头取，不限于 asOf**；与 `asOf` 共享行对象，故 **head 行也已带补写的 `block_time`**）；`seen = Set(tail.map(r => `${r.block_number}:${r.log_index}`))`；`head = headOnly.filter(!seen)`；`{rows: head.concat(tail), anchorTickCount: tail.length, capped:true}`（`anchorTickCount` = tail 长度，非 rows 总长）。
- 探针实测：
  - 3500 行、anchor 到第 2000 行 → 2001 行 ≤3000 → `capped=false`；
  - 3500 行、anchor=null → `rows=3300`（head 300 + tail 3000）、`anchorTickCount=3000`、`capped=true`；
  - 5000 行、anchor=末行 → `3300/3000/true`，`rows[0].block_number=100`,`rows[300].block_number=2100`（`_test_backtest_mem_pullticks` C1）；3100 行 asOf → head 0..99（与 tail 100..3099 去重后）+ tail → `rows=3100`、去重后严格递增、`anchorTickCount=3000`、`capped=true`；
  - 同 `block_number:log_index` 4 行重复 → head/tail 去重后保留 4 行（去重只删 head 中与 tail 重复者）、`anchorTickCount=4`、`capped=false`；
  - vt 截窗（同秒两块）：`[{id:1,timestamp:1000,vt:1000},{id:2,timestamp:1000,vt:1450},{id:3,timestamp:1000}]`，anchor=1000 → `[1]`；anchor=1449 → `[1]`；anchor=1450 → `[1,2,3]`（前两行 vt≤锚，第三行缺 vt 回落 timestamp=1000）；无 vt 行回落 timestamp（B5c）。⚠ 字段名是 `timestamp` 不是 `ts`（写 `ts` 读不到→Infinity，结果变 `[1,2]`）。
  - 缺 timestamp 且 block_time 不可解析 → ts=Infinity 被排除（探针：两行中缺 block_time 行被截掉）；`block_time` 合法无 timestamp → 按 `Date.parse` 截窗并补写 `block_time` 原值不覆盖。
  - **>3000 截帽 head 补写（B1 反例，fixture `bt.mem_pull.capped_block_time`）**：5000 行缺 `block_time`（`timestamp=1700000000000+i`）anchor=null → `capped=true rows=3300`；`rows[0].block_time="2023-11-14T22:13:20.001Z"`、`rows[300].block_time="2023-11-14T22:13:22.001Z"`，且输入 index 行 `rows[0]` 被就地回写同一值（`rows[2000]` 在 anchor 截窗为 1000 行的场景不补写）。
  - 大写 token 参数归一（`'0XT'` 命中 `'0xt'`）。

#### `ensureTicksBlockTime(ticks)`（L160）

- 遍历 ticks：`if (!t.block_time && t.timestamp != null) { t.block_time = new Date(t.timestamp).toISOString(); n++ }`；返回补写行数。
- 探针：`[{timestamp:0}]` → 补 `1970-01-01T00:00:00.000Z`（`0 == null` false）；`{timestamp:1700000000123, block_time:'x'}` 不覆盖；`{timestamp:1700000000000}` → `2023-11-14T22:13:20.000Z`；`{timestamp:null}`/`{block_time:'2020'}` 不补；返回 2。幂等（第二次 0）。
- 单测锚 `_test_backtest_tpa_tick_time` B1~B3、D1/D2；`_test_backtest_window_token_universe` K3。

---

### 3.8 Quirk 逐位复刻必测清单（B4；fixture 前缀 `bt-quirk-<id>`）

> 默认 parity；每项至少一个 fixture 断言缺陷本身（不得以“已修复”通过）。修复只能 §7.2 C 的 divergence+Lead 双行为 fixture。

| ID | quirk（JS 实测） | 断言证据/fixture | 影响面 |
|---|---|---|---|
| Q-CASE-1 | Case 前置成员查询 `.limit(1000)` 无 order/无分页 → 平台并集/未同步校验仅前 1000 任意子集；元数据却分页到 5000 | `bt-quirk-case-limit1000`：1200 成员集合（前 1000 缺某平台/含未同步）→ `_casePlatforms`/未同步判定只据前 1000；frozen/cached 目录仍全量 | 装载/meta |
| Q-CASE-2 | `_loadTokenMetadataFromCaseSet` `count==null` 时循环不执行、对账 `0!==0` false → **静默空集**不 throw | `bt-quirk-case-count-null`：count response null（无 error）→ 返回空 tokenMeta，零 throw，日志 `Case 集合通道 token 集: 0 票`，后续空回放零信号 | 装载/meta |
| Q-CREATE-EQUAL | 同地址同 `block_time` 的 token_create 保留**先 absorb** 行（严格 `<` 才替换） | `bt-quirk-window-equal-create`：两 leaf 各返回同地址同 block_time 不同 symbol，completionOrder 翻转 → 保留先 absorb 者；entries 序随 completionOrder | 窗口元数据 |
| Q-ABSORB-ORDER | 窗口二分并发 `absorb` 按 leaf 完成顺序即时执行，`entries`/`_tokenMeta` 写入序=completionOrder（非按 token/时间排序） | `bt-quirk-window-absorb-order`：左/右 leaf 逆序完成 → entries 与 sidecar 条目序逐位等于记录 completionOrder；**不得**改成固定左先右或排序 | 窗口/缓存 frozen |
| Q-GRAD-TIE | graduation 同 `tsMs` 顺序依赖批序+批内 DB 行序；稳定 `sort(tsMs)`，无次级 tie-breaker | `bt-quirk-grad-tie`：三事件同 tsMs 跨两批（批内行序给定）→ `_graduationEvents` 顺序逐位=输入序（批序优先）；不得按 token 排序 | graduation/卖出顺序 |
| Q-PROMISE-WINNER | 并发组失败取**最先 settle**的 rejected（非输入首错），且不等待其余任务 | `bt-quirk-promise-winner`：groupA 两任务，第 2 个任务先 reject、第 1 个后成功 → 对外错误=第 2 个的 message/code；双错误夹具按 settle 序取先到 | 装载/启动失败 |
| Q-MAPPOOL-EMPTY | `_mapPool([], n)` 仍建 n=1 worker 立即退出，结果 `[]`、零 query | `bt-quirk-mappool-empty`：空 token/空批路径无 DB 请求、返回 `[]`、无异常 | graduation/装载 |
| Q-PREBUY-STRING | `_usesLegacyPreBuy` 仅对 `preBuyCheckCondition/repeatBuyCheckCondition` 做 `String(...).trim() !== ''`（入 strategy 的是原字符串——`loadStrategies` 只 validate 不替换 AST；非空即 legacy）。Rust 允许路径恒 false；**七字段**非空已 §2.7 fail-fast（判定用原字符串 trim 非空；含 `narrativePrefetchCondition` 第 7 字段，buy+sell 腿均扫） | `bt-t1-gate0-failfast-*`（M2-only 扩展；共享对应 `eng-gate0-*` 七字段反例）：字段非空字符串/非字符串对象（如 `{}`）按 `String(...)` 规则拒启（不执行 legacy）；空串/空白/null/undefined 允许；`narrativePrefetchCondition` 非空必拒 | 启动 |
| Q-LEGACY-META | 纯 condition 腿（无 legacy 字段）JS 落 `narrativeCall:null,narrativeLeaderCheck:null,gmgnCheck:null,preBuyCheckResult:{canBuy:true,checkReason:'跳过购买前检查'},preBuyCheckResult.reason: preBuyCheckResult.checkReason \|\| 'passed' = '跳过购买前检查',preBuyCheckFactors(来自 skip 对象)`（§2.7 C2；S4） | `bt-quirk-legacy-default-meta`：最终 signal metadata 逐键匹配（无服务调用），**显式断言 `preBuyCheckResult.reason === '跳过购买前检查'`**（不是 `'passed'`） | 买信号 metadata |
| Q-STALL-SCAN | strategyArray 不透传 `stalledScanAfterSec` → `_stalledAfterSec` 恒 45（包/实验配置该值无效） | `bt-quirk-stalled45`：包写 999/实验写 999 仍 45s 预扫（日志/首个 stall 触发时刻） | stall 驱动 |
| Q-BUY-PRICE | PM 持仓无 `averagePurchasePrice`；`holding?.averagePurchasePrice || token.buyPrice` 恒 `token.buyPrice`（最后买入价，非加权均价） | `bt-quirk-buyprice-last`：两次不同价买入后卖出信号/metadata/强平 `buyPrice`=最后买价，`profitPercent` 按它算 | 卖信号/硬出口/强平 |
| Q-PM-BNB | PM 新仓 `blockchain: getTokenBlockchain()='bnb'`（非 'bsc'；trade/token 仍 'bsc'） | `bt-quirk-pm-bnb`：创建持仓对象首买后 blockchain 值 'bnb'（探针/内部断言）；trade 行 chain 'bsc' | 账本 |
| Q-PM-NO-MTM | 回测不更新 position.currentPrice → 中间 snapshot/组合 `totalValue` 按**最近买入价**估值（非市价）；卖出才实现盈亏 | `bt-quirk-pm-no-mtm`：买 0.5 后价 1.0 未卖 → snapshot totalValue 仍按 0.5；卖后按成交价 | 快照/组合 |
| Q-PM-FEE | `tradingFee` 缺省 0.005（买卖各 tradeValue×0.5%）；`_calculateBuyAmount` 现金预检**不含费**（`cash>=amt` 即过），PM 现金检查含费（balance<amt*1.005 → throw `Insufficient cash balance. Required: 0.1005, Available: 0.1`）；round ledger/stats 不含费 | `bt-quirk-pm-fee`：余额 0.1005 vs 0.1 两例（0.1 预检通过但 PM throw）；三笔探针现金 99.8995→99.924375→99.94925、快照/行精确串 | 账本/信号失败 |
| Q-PM-ROUND-NOFEE | `_roundLedger` pnl/returnRate 不含手续费；`addCompletedPair` 全清时才记，多腿合并且 returnRate 以 `buyUsd` 为分母 | `bt-quirk-round-ledger`：费用只体现在 PM cash；pair 字段逐位 | 回合/卖出 |
| Q-SNAPSHOT-ZERO | snapshot `metadata.availableBalance/totalInvested/totalPnL` 三键恒 `"0"`（PM 无这些属性）；`token_positions:'[]'`；`total_value_change*':'0'` | `bt-quirk-snapshot-zero`：任意买入后 snapshot metadata 三键 "0"（非真实余额） | 快照行 |
| Q-SNAPSHOT-STOP | `stop()` 中途调 `_createPortfolioSnapshot()` 无虚拟参 → 墙钟时刻（注入 `StopSnapshotTime`）；且 buffer enabled 时快照入队后**不 flush**（进程退出丢 pending）；`_finalStatusSet=true` 时不写快照 | `bt-quirk-stop-snapshot`：mid-run stop → snapshot_time=脚本时钟；无 DB 快照（buffer pending 未 flush）；已终态 stop 无副作用 | 停机 |
| Q-STATUS-FAILED | `_updateExperimentStatus('failed')`（**回放内部失败**）只写 `status,updated_at`，**不写 stopped_at**；`completed/stopped/error` 写 `{status,updated_at,stopped_at}`；`running` 写 `{status,updated_at,started_at,stopped_at:null}`（显式 null）；内部 catch 吞错但 `_finalStatusSet` 仍置 true。**启动失败单列（B4，Lead 裁定 JS 逐位）**：`main.js` catch → `ExperimentFactory.updateStatus(id,'failed')` 写 `{status:'failed', stopped_at}`（**无 updated_at**，两次 `new Date()` 后者覆盖 → `ExperimentStatusStoppedAt`×2），`--force` initializing 写仅 `{status:'initializing'}` | `bt-quirk-status-failed`：回放异常 → experiments 写 payload `{status:'failed',updated_at}` 无 stopped_at；启动失败 → `{status:'failed',stopped_at}`；DB error 注入 → 日志 error 但后续继续 | 终态/DB |
| Q-STATUS-SWALLOW | `_updateExperimentStatus` DB error 仅 log error 不抛（同 Q-STATUS-FAILED 内），`strategyResolved` updateConfig 失败只 warn 不更新内存 config | `bt-quirk-config-write-fail`：updateConfig 返回 success:false → 内存 config 无 strategyResolved、继续运行 | 启动/DB |
| Q-REPLAY-FAIL-EXIT | `_runMainLoop` catch 只 `logger.error` 不 rethrow → 回放内部失败后 `start()` 正常返回、无 stats 行、status=failed、`process exit 0`（runner 靠 ERROR/无 stats 判败） | `bt-quirk-replay-fail-exit`：注入中途 throw → 日志 `❌ 回放执行失败`、`[ERROR]` 存在、无 `收益统计已写入`、无 stats 写回、退出码 0；启动/锁失败 exit 1 | 进程/runner |
| Q-WB-OFF | `writeBufferEnabled=false` → INSERT 直写，但 `_bufferSignalUpdate` 空操作 → 全部 signal 更新（executed/status/metadata/门段/强平 executed）静默丢失且无报错 | `bt-quirk-wb-off`：buffer off 跑一笔买 + 一笔强平 → strategy_signals 行 executed 恒 false、无 execution_status/metadata 更新；trades/snapshots/token 直写落库 | 输出行 |
| Q-WS-CFG | `signalGateReal` 门链服务只读 `experiment.config.fourmemeWs`（不合并 baseConfig、不随 wsSection 选 flapWs） | `bt-quirk-wscfg`：flap/默认段配 cheatCheck 服务但实验 config 无 fourmemeWs → 服务用缺省段/未启用；对拍日志/服务参数 | 门链配置 |
| Q-PT-ALL-DISABLED | 全停用 throw 精确条件：`def.buyLegs.every(leg => leg.pointType && activeById[leg.pointType] === false)`；任一通用无 pointType 买腿存在则不 throw | `bt-quirk-pt-all-disabled`：①全带 pointType 全关→throw；②夹一条无 pointType 腿→不 throw | 策略包解析 |
| Q-BLOCKCLOCK-STR | `backtest.blockIntervalMs` 数值字符串 `'100'` 经 `!(x>0)||x>=1000` 强转通过且原值保留；非数值 throw | `bt-quirk-blockclock-string`：'100' 接受、'abc'/0/1000 throw | 时钟 |
| Q-EMPTY-WINDOW | 窗口通道 count=0 合法（空 token 集）→ warn + 空回放零信号、不 throw；源实验分页超页 break 语义（满 500 末页、401 等）按 §3.1 | `bt-quirk-empty-window` + `bt-t3-source-paging` | 装载 |
| Q-TOKENPOOL-WALL | TokenPool 内部 `highestPriceSinceLastBuyTimestamp`/`soldAt` 等用墙钟（不落 DB）；主路径 buyTime 传虚拟，但 fallback 仍 Date.now | `bt-quirk-tokenpool-wall`：脚本时钟验证 fallback 值；不影响落库字段处标 observation；影响逻辑处按 §7.2 表注入 | 内部状态 |
| Q-STATS-EPS | Stats FIFO `oldest.amount <= 1e-8` 才 shift（epsilon）；超卖 `outputAmount` 仍全记；`totalCost = totalSpent || 1`；同 created_at 用 executed_at→id 三级 tie；无交易 `calculatedAt` 用 Clock | `bt-quirk-stats-fifo`：权威 §4 探针三例 + tie 例（executed_at 翻转 FIFO）+ eps 边界 1e-8/1e-8+δ | stats |
| Q-BUY-META-FACTORS | 买入 trades.metadata 必含 `factors:{trendFactors:{…}}`（`signal.factors||null`），非仅 signalId/loopCount/timestamp | `bt-quirk-buy-meta-factors`：buy trade metadata 含 factors 全量键，值与 signal 一致 | trades 行 |
| Q-STRATEGY-RESOLVED | `strategyResolved` 写回成功才更新内存 config；失败仅 warn（§2.2）；`resolvedAt` 来自 Clock | `bt-quirk-config-write-fail`（同上） | 启动/DB |
| Q-SOURCE-PAGING | 源实验分页保护：满页 500 继续、短页 break；最多接受 1,000,499 行（第 2001 页短页 break）；若第 2001 页仍满 500 行 throw `源实验代币数超出分页保护上限` | `bt-quirk-source-paging`：2000 满页+499 接受；2001 满页 throw | 装载 |
| Q-GRAD-MARK | `_graduatedTokens` 只在消费点填充（装载即填=前视）；`_consume` 严格 `evt.tsMs > upToTs` break；卖出失败不推进 | 既有 `_test_stop_loss_rules` F1/F2 + `bt-quirk-grad-frontrun`（14s 后毕业票 14s 前不补卖） | 毕业 |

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
9. 计算 `duration`、replayYield.stats；`portfolio.totalValue`（`typeof === 'number' ? v : v.toNumber()`）；`profit = final - initialBalance`；`profitPercent = ((profit/initial)*100).toFixed(2)`；日志 `✅ 回放完成，耗时 … | 初始 … → 最终 … BNB | 收益 … (+..%) | 信号 total/executed | 交易 … | debounceFired=… | narrativeBlocked=… | memCacheHit=… | earlyReplayHit=… | preFilterSkipped=… | faPruned=… | 事件循环让出=N次(最长占用Xms)（Rust 允许路径无 legacy 服务，`narrativeBlocked/memCacheHit/earlyReplayHit` 恒 0；耗时/让出数字属 observation）`。
10. `completedSuccessfully=true`。

**catch**：任意 throw → `logger.error '❌ 回放执行失败: <msg>'` + `'Stack trace', {stack}`；`completedSuccessfully` 保持 false。

**finally（恒执行）**：
- if `_perf`：打六段/子计数器汇总（`⏱️ 回放耗时分布（段合计 …ms）: advance=… processTick=… buildFactorMap=… sell=… other=… | fire=… fireBuild=… fireEval=… gateLayer=… | fireFull=… fireFullBuild=… | fireCheap=…+… skip=… | 叙事直调 … | preBuy … | earlySvc … | sniper画像 … | sameName AVE …`；JS 另依赖 `_narrativeCaller.getCallStats()`、`_preBuyCheckService.getPerfStats()`、`earlyParticipantService.getPerfStats()`、`sameNameTokenService.getSnapshotStats()`——**Rust 不迁这些服务，零调用，耗时分布仅输出已迁段；整段属 observation，不逐位比较**）。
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
7. **【JS 参考；Rust 不迁，§2.7】** 叙事否决短路（`narrativeGateEnabled`/`_narrativeBlockedTokens`）——§2.7 已保证 `narrativeCallCondition` 非空即拒启，允许路径恒无叙事条件/无 `_narrativeBlockedTokens`（不构造、不检查、零 `NarrativeDirectCaller` 调用）。旧 `_test_backtest_narrative_gate` A 段仅作 legacy 参考，不作 oracle。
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
    - **normal 丢弃分支**（`_ptInfo && _ptInfo.type==='normal'`）：`if (!opts.resume) _sgRecordTrigger(addr, strategy.id, nowTs)`；内存 signal 置 `execution_status:'blocked', execution_reason:'未归入任何点位类型（丢弃不交易）'`；若有 signalId → `_updateSignalMetadata` 同款（失败 warn）；日志 `🚫 点位类型未捕捉，丢弃不交易 | <sym>`；返回失败 reason **`'未归入任何点位类型（丢弃不交易）'`**（不进门层不执行；`_test_backtest_skip_normal_signal` B/C/D：缺省零 insert/零 update、totalSignals 照增、recordTrigger 照记；true 恢复 insert+pointType/blocked 两次更新；非 normal 缺省仍 insert）。**S5 差异登记**：回测缺省不写 normal 行由 **M2 专属开关 `backtest.writeNormalSignals`** 控制（`_skipNormalSignalWrite`）；M5 live/virtual 无此开关，照 JS 落 signal 行（`execution_status:'blocked'`、`execution_reason:'未归入任何点位类型（丢弃不交易）'`、消耗触发），**不调 `_updateSignalStatus`**；回测保持缺省不写行。
    - `pointTypePolicy = _ptInfo ? _ptInfo.policy : null`。
    - **统一门层**（`_gateLayerUnified === true`；**Rust 唯一门链路径**：U1 包恒 true；U3 包无 signalGate 腿不进本段；U2 启动 fail-fast）：
      - `if (!opts.resume) _sgRecordTrigger(addr, strategy.id, nowTs)`；
      - `gl = (opts.resume && opts.resume.gateLayer) ? opts.resume.gateLayer : await _gateLayerEvaluate(addr, gateToken, faState, signalId, strategy, factorResults, { anchorMs:nowTs, firePriceBnb, strategyName:strategy.name, signalCreatedAt:nowTs, pointTypePolicy, fireFactors:factorResults, pointTypeInfo:_ptInfo })`；
      - `t189SbwBurst = gl.t189SbwBurst === true`；
      - `!gl.pass` → 若 `!opts.resume && gl.primary?.gate==='fp'` → `await _fpRetryOnReject(addr, strategy, signalId, {nowMs:nowTs, strategyName, firePriceBnb, signalCreatedAt:nowTs})`；返回失败 `gl.reason`（门层内部已写六段 metadata/终态/FA 投影；见 gate-layer/M3 spec）。
    - **旧四挂点（JS 参考；Rust 不迁/不实现——S1）**：JS 旧链 `_factorGateEvaluate` → `_actFrontGateEvaluate` → `_cheatGateEvaluateBinary`（或 `actFront.skipCheat` 合成 `skipped_by_act_front`）→ `_bpGateEvaluate` 逐门评估并写旧门段；JS `opts.resume` 会跳过 `_sgRecordTrigger`/`_factorGateEvaluate` 但 actFront/cheat/bp 仍执行。**Rust 不实现旧四挂点/旧链/模块缺席 disabled 语义**（`_factorGateEvaluate`/`_actFrontGateEvaluate`/`_cheatGateEvaluateBinary`/`_bpGateEvaluate`/`_cheatGateEvaluate` 不得出现代码/stub；`bp_gate_disabled`/`service_disabled`/`skipped_by_act_front` 旧链形状不可达）：Gate0 §2.7 A#3 E2b 保证 U1 包恒走上方统一门层（`_gateLayerUnified===true`）、U2 启动 fail-fast、U3 不进本段。resume 只保留统一门层 `opts.resume.gateLayer` 直传（零二次取数，`__fpRetryTickInner` L1920-1939 已在重评时算完）。
14. **【JS 参考；Rust 不迁，§2.7 硬契约】legacy 购买前检查**：JS 在此做黑名单/叙事直调（`_narrativeCaller.getRating`）/已知因子恒假短路/同叙事龙头检查/`performAllChecks`/永久阻断。**Rust 允许路径禁止执行上述任何分支**（七字段条件字段/config/permanentBlockCondition 非空均已 §2.7 fail-fast 拒启）。合法纯 `condition` 腿的等价纯默认投影（零服务调用）：`shouldPerformPreCheck=false` → `preBuyCheckResult={canBuy:true, checkReason:'跳过购买前检查'}`；`preCheckPassed=true`；`narrativeCallInfo=null`、`narrativeLeaderInfo=null`、`narrativeCorpusLagSec=null`；`preBuyCheckFactors = buildPreBuyCheckFactorValues(preBuyCheckResult)`（纯函数 M1 迁移）；无 `_tokenBlacklist` 写入/读取、无 `_routerGateState` 写入、无 `_evaluatePermanentBlock` 调用。`_test_backtest_trigger_leg`/旧 `_test_backtest_narrative_gate` 只作 fail-fast/配置解析参考，不作行为 oracle。
15. **【JS 参考；Rust 不迁，§2.7】GMGN 条件**：JS 在 `gmgnCheckCondition` 非空时调 `GmgnRiskCheckService.evaluateFactors`。Rust 对 `gmgnCheckCondition` 非空 §2.7 fail-fast 拒启；允许路径恒无 `gmgnCheckCondition` → 不调 `GmgnRiskCheckService`，`gmgnCheckInfo=null`（无失败落库分支）。**不得保留纯适配/保留空实现 stub**。
16. **通过后 metadata（允许纯路径默认形状）**：`if (signalId) _bufferSignalUpdate(signalId, { metadata:{ tokenCreateTime, trendFactors, narrativeCall:null, narrativeLeaderCheck:null, gmgnCheck:null, preBuyCheckFactors: buildPreBuyCheckFactorValues(preBuyCheckResult), preBuyCheckResult:{canBuy:true, reason:preBuyCheckResult.checkReason||'passed'} } })`（与 JS 空字段路径逐键一致；`narrativeCall/narrativeLeaderCheck/gmgnCheck` 恒 null；**S4：`reason` 取 `checkReason || 'passed'`，纯跳过路径精确值 `'跳过购买前检查'`**——见 §2.7 C2；fixtures 影响见 §2.7 C2 列表）。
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

**`_evaluatePermanentBlock(preBuyCheckResult, condition)`（L4778；JS 参考，Rust 不迁，§2.7）**：`strategiesConfig.permanentBlockCondition` 非空在启动即 §2.7 fail-fast，Rust 允许路径恒不调用（不实现运行时缓存/新 Function 编译；本段仅留档 JS 语义与 `_test_permanent_block_cache` 参考）。空/空白/null → `{blocked:false, reason:''}`；context 只收 `typeof value !== 'object' && !== 'function'` 的顶层键值；`AND/OR/NOT` 词边界大小写不敏感替换为 `&& || !`；编译 `new Function(...keys, 'return '+jsExpr+';')`；cacheKey=`jsExpr\0keys.join(',')`，模块级 FIFO 1000（满删最老）；执行失败/编译失败 catch → error log + `{blocked:false, reason:''}`（fail-open；`_test_permanent_block_cache` A 240 例全等、B fail-open、C 源码锁）。探针：`a AND b` `{a:1,b:2}`→blocked true/reason `永久阻断: a AND b`；`NOT loss` `{loss:false}`→true；`bad syntax (` → blocked false + 1 条 error 日志。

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
4. `holding = _getHolding(addr)`；`buyPrice = holding?.averagePurchasePrice || token.buyPrice || null`。**⚠ 实测陷阱（B5）**：`PortfolioManager` 持仓对象**没有 `averagePurchasePrice` 字段**（只有 `averagePrice`，且其值由 updatePositionsValue 维护）→ `holding?.averagePurchasePrice` 恒 undefined，`buyPrice` **恒回落 `token.buyPrice`**（TokenPool `markAsBought` 每次买入以最新价覆盖=**最后一次买入价**，非加权均价）。Rust 必须复刻读取 `token.buyPrice`，**不得“修正”为 averagePrice**；`_forceSellAllRemaining` 同款（§4.4）。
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
| 回放结束强平 | 收尾 | `_forceSellAllRemaining()`：无持仓 return；`lastTs = last tick.timestamp || Date.now()`；逐持仓：`factors=buildFactorMap(addr,lastTs)`；`price=factors?.currentPrice||0`；`!(price>0)` → warn `强平跳过（无价格）| …` continue；构造 flat signal（见 §5.1）；创建 TradeSignal（metadata 仅 `{price, reason, strategyId:'force_sell', strategyName:'回放结束强平', ...trendFactors}`）；保存失败 error log + continue；`_executeSell(signal, signalId, {signalId, timestamp: signal.timestamp.toISOString()}, lastTs)`；成功 `_bufferSignalUpdate(signalId,{executed:true,metadata:{execution_status:'executed'}})` + `metrics.executedSignals++` | strategyId `force_sell`, strategyName `回放结束强平`, sellPercentage 1, buyPrice（holding?.averagePurchasePrice 恒 undefined → 回落 token.buyPrice=最后买入价）, profitPercent 同步算, holdDuration `token.buyTime ? (lastTs-token.buyTime)/1000 : null` | **不**调用 recordStrategyExecution/markLastExitKind/累计亏损/lockToken；但 `_executeSell` 内部走 PM/交易对/状态 sold/清 buyState/卡账本删卡 |

> 硬出口均不过卖确认窗/卖出过滤门（`sellGate=null, debounce=null`）；除 `postFillRtWaveExit` 用 `tickNow` 外，tick 路径卖信号 nowTs 均为整秒 `tickTs`。卖腿优先级顺序由 StrategyEngine 按 priority 排序决定；回测主循环挂点序即上表嵌套序。

### 4.5 收尾、stop 语义与重入保护

- **收尾 drain** 见 §4.1；`_forceSellAllRemaining` 在毕业尾部 drain 之后、尾部 flush 之前。
- **`stop()`（L2785）**：
  - `if (_finalStatusSet)` → 仅 `this._isStopped=true; this._status=EngineStatus.STOPPED;` 日志 `回放已终态，停机信号仅置本地标志`；**不改 DB、不写快照、不 flush**。
  - **`_finalStatusSet` 可靠性与 failed 终态（B5/B6）**：`_updateExperimentStatus(newStatus)` 由基类写 `experiments`（`stopped` 写 `stopped_at`，`failed`/`completed` 之外的条件见基类）——**JS 实测：回放内部 `_updateExperimentStatus('failed')` 终态不写 `stopped_at`**（基类仅在 `status === 'stopped' || 'completed' || 'error'` 时写 `stopped_at`；`failed` 仅写 `status/updated_at`；**启动期失败走 `ExperimentFactory.updateStatus('failed')` 写 `{status, stopped_at}`，B4**）；`_updateExperimentStatus` 内部 try/catch **吞错只 log**，但 `_finalStatusSet` 仍被置 true → DB 写失败时表现为「本地认为终态已写、DB 实际未更新」（quirk，§3.8 Q-STATUS）。Rust 默认逐位复刻（不改为抛错/重试）。
  - 否则（回放进行中收到 SIGTERM/SIGINT）：① `_writeBufferEnabled && pendingCount>0` → `await _writeBuffer.flush(expId)`（失败上抛 fail-loud，由信号处理器留痕退出）；② JS 参考（不迁）：逐 `_tokenMeta.keys()` `FA.clearNarrativeFactors`；③ `_buySignalThrottle.clear()`；④ `await super.stop()`：基类 `if (_isStopped) return`；置本地 stopped；日志 `引擎停止`；`await _createPortfolioSnapshot()`（**无参调用 → override 用注入 Clock 的 StopSnapshotTime（JS=Date.now 真实时刻）**；且 buffer enabled 时入队后**不再 flush**——pending 快照在进程退出前不落库，quirk Q-SNAPSHOT-STOP，§12.1 C9）；`await _updateExperimentStatus('stopped')`（写 status/updated_at/stopped_at，时间来自注入 Clock）。
- 重入保护：`_buyingTokens`/`_sellingTokens` 在 try/finally add/delete；`_inflightEvals` drain；`_finalStatusSet` 保护终态。
- **`_getAllHoldings()` 顺序依赖（QA 勘误）**：返回 `PortfolioManager.positions` 的遍历结果——**Map 插入序**（按首次建仓顺序）；遍历持仓的卖/止损/强平/毕业补卖循环与 `snapshot.positions` 数组顺序均依赖它（不排序）。Rust 必须用保序 map（IndexMap）并保持首次建仓插入序；平仓后再开仓=新插入到尾（JS Map 若 delete 后重插尾）。fixture 锁定多持仓顺序（§7.3）。
- 信号处理器（run-engine.js 2026-10-11 修复）：必须在 `initialize/start` 之前注册（回放数小时期间 SIGTERM 可停）；`main.js` 对回测**不注册**优雅处理（backtest 分支不 setupGracefulShutdown），只 run-engine.js 注册——跑批器用 `node main.js start-experiment`（见 §10），故 main.js 路径中途 SIGTERM 走默认硬杀（默认逐位复刻；Rust 若改须 divergence+Lead）。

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
13. **`_getAllHoldings` 插入序**：多持仓卖/强平/毕业补卖遍历与 snapshot 顺序=PM positions Map 首次建仓插入序，不排序（§4.5）；`_test` 多持仓夹具须锁序。
14. **quirk 默认复刻总则**：本文件凡标「quirk/JS 实测/JS parity」项均属 §3.8 必测；差异只能 `divergence.json`+Lead 裁定，不得在实现中顺手修复。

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
  - **buy**：`cashBalance < totalCost` → throw `Insufficient cash balance. Required: <totalCost>, Available: <cash>`；`cashBalance -= totalCost`；已有仓位：`totalAmount = old.amount.add(tradeAmount)`；`totalCostNew = old.amount.mul(old.averagePrice).add(tradeValue)`；`newAveragePrice = totalCostNew.div(totalAmount)`；`amount=totalAmount; averagePrice=newAveragePrice; currentPrice=tradePrice; totalBuyValue+=tradeValue; totalBuyAmount+=tradeAmount`；新仓：`{tokenAddress:lower, tokenSymbol: getTokenSymbol(addr)（targetTokens 匹配否则 addr.slice(0,8)+'...'）, blockchain: getTokenBlockchain(addr) = 'bnb'（实测恒 'bnb'，非 'bsc'！）, amount, averagePrice:tradePrice, currentPrice:tradePrice, value:tradeValue, winRate:0, trades:1, initialAmount:Decimal(0), initialValue:Decimal(0), totalBuyValue:tradeValue, totalBuyAmount:tradeAmount, pnl:null, lastUpdated:Date.now()}`。**⚠ 持仓对象字段集（B5 实测）：无 `averagePurchasePrice`、无 `availableBalance/totalInvested/totalPnL`（这些不在 portfolio 对象上，见 §5.2.4 snapshot metadata 全 '0'）。**
  - **sell**：`currentAmount = pos?.amount ?? Decimal(0)`；`currentAmount.lt(tradeAmount)` → throw `Insufficient token balance. Required: <tradeAmount>, Available: <currentAmount>`；`cashBalance += totalCost`；`remaining = currentAmount - tradeAmount`；`remaining.eq(0)` → `positions.delete`；否则 `pos.amount = remaining; pos.trades += 1; lastUpdated = Date.now()`（**不更新 `currentPrice`**）。
  - `await updatePositionsValue(portfolioId)`：`totalValue = cashBalance + Σ pos.amount.mul(pos.currentPrice)`（`priceData` 不传；**回测从不以行情更新 position.currentPrice → 中间快照持仓按最近买入价估值，非盯市**）。
  - `recordTrade` 内部记录（portfolio.trades push，不落库）。
- PM 异常被 `executeTrade` catch：error log `PM 交易异常(回放) | <symbol> <dir> <msg>`；`trade.markAsFailed(msg)`；返回 `{success:false, message:msg, reason:msg, error:msg}`（**失败 trade 不落库**）。`result` 为空 → `{success:false, message/reason:'PortfolioManager.executeTrade 返回空值'}`。
- PM 成功：`trade.markAsSuccess()`（设 `tradeStatus='success', success=true`，且 **`if (!this.executedAt) this.executedAt = new Date()` = 墙钟调用点**；Rust 确定性模式必须改读注入 `Clock`——§7.2 调用点表 C-ID-EXEC）；落库走 `_writeBufferEnabled && _writeBuffer ? addTradeInsert(trade.toDatabaseFormat()) : await trade.save()`；返回 `{success:true, tradeId: trade.id, trade, portfolio: result.portfolio}`。
- **探针实测（真实 PortfolioManager + 缓冲）**：
  - 初始 100；买 price=0.5，amountInBNB=0.1 → `tokenAmount=0.2`；trade 行：`input_amount:"0.1", output_amount:"0.2", unit_price:"0.5", created_at:"1970-01-01T00:00:02.000Z", executed_at:<注入 Clock/真实运行时刻>, metadata:{signalId:"sig1",loopCount:1,timestamp:"1970-01-01T00:00:02.000Z",factors:{trendFactors:{…}}}`（**买入 metadata 含 factors，见 §5.2.2**）；PM 新仓 `blockchain:'bnb'`；`cash=99.8995`（100−0.1−0.0005 费），`pos=[['0xt','0.2']]`，`totalValue=99.9995`（现金+0.2×0.5）。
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

回测写库集合：`strategy_signals`、`trades`、`experiment_tokens`（INSERT + 状态 UPDATE）、`portfolio_snapshots`、`experiments`（status/config.strategyResolved/stats）；**不写** `experiment_time_series_data`、`narrative_analysis_rounds`、`token_position_analyses`、`cheat_detection`/`buy_point_analyses`（门链服务 persist:false 隔离）、`token_profiles`（TPA 只读/缓存）、`wss_*`。**仓库不存在「周统计」表或写入点**——BacktestEngine 只写 `experiments.stats`（§5.4）+ `portfolio_snapshots`（§5.2.4）；「周统计」口径已由权威配套 spec §4.4 澄清（PortfolioCalculator timeframe / HourlyStats；本引擎无周统计表，见 §12.1 C15）。

#### 5.2.1 `strategy_signals`

- **BUY INSERT**（TradeSignal.toDatabaseFormat 精确键）：`id`（uuidv4）、`experiment_id`、`token_address`、`token_symbol`（`token.symbol`）、`chain`、`signal_type:'BUY'`、`action:'buy'`、`confidence:80`、`reason: strategy.name`、`metadata`（见下）、`gmgn_security_raw_data:null`、`gmgn_token_info_raw_data:null`、`executed:false`、`created_at: signal.timestamp.toISOString()`（=火点虚拟时刻 `nowTs`）。
  - 初始 metadata（legacy）：`{ price: latestPrice(USD), strategyId: strategy.id, strategyName: strategy.name, trendFactors: buildFactorValuesForTimeSeries(factorResults) }`。
  - signalGateReal 腿额外：`signalGate: { legId: strategy.id, triggerNo: _sgTriggerCount(addr,strategy.id)+1, maxTriggers: strategy.signalGate.maxTriggers ?? 1, cheatRecheck: strategy.signalGate.cheatRecheck === true, recheckCondition: strategy.signalGate.recheckCondition || null, bpPassLevels: strategy.signalGate.bpPassLevels || ['good','neutral'] }`。
  - 后续 UPDATE（buffer `addSignalUpdate` 合并进行）：
    - 点位类型：`{pointType: _ptInfo}`（signalGateReal 且分类非空且有 signalId；normal 落库模式同样先盖 pointType 再 blocked）。
    - normal（且 writeNormalSignals=true 才有 signalId）：`{execution_status:'blocked', execution_reason:'未归入任何点位类型（丢弃不交易）'}`（M2 专属开关；S5 与 M5 落行差异见 §2.3/§4.2.2/§6.2）。
    - 统一门层（`_gateLayerEvaluate` 内部经 `_queueSignalMetadataWrite`→`_updateSignalMetadata`→buffer）：`{factorCheck, tpaGate, actFrontGate, cheatCheck, buyPoint, gateLayer, [tpaFactors]}`（各段形状见 M3 gate-layer spec；五段恒在场，`computed` 紧凑版）。**Rust 唯一门链输出**（U1 包；U3 无门链段；门拒时 `_updateSignalStatus(signalId,'failed',{message,reason})` → 覆写 `_bufferSignalUpdate` 合并为 `{executed:false, metadata:{execution_status:'failed', execution_reason:…, execution_error?}}`，`_updateSignalStatus` 覆写 L4752：`result.message`/`result.reason`→execution_reason、`result.error`→execution_error）。
    - 旧门链（**JS 参考；Rust 不迁/不实现——S1**）：`{factorCheck: info}` / `{actFrontGate: …}` / `{cheatCheck: info}` / `{buyPoint: …}` 逐门 `_updateSignalMetadata`；旧四挂点/旧链函数在 Rust 不实现（Gate0 U1/U2 确保不可达，§2.7 A#3/C）。
    - **signal `executed_at` 无键（R2）**：BacktestEngine 覆写 `_updateSignalStatus`（L4752-4761）不写 `metadata.executed_at`（基类墙钟 executed_at 不带；`TradeSignal.toDatabaseFormat` 亦无该列）→ 全部回测信号（blocked/executed/failed）metadata 恒无 `executed_at`；fixture 断言 absent。
    - FP 拒后重试：`_fpRetryOnReject`/`__fpRetryTickInner` 写 `metadata.fpRetry`（`{budget, firePriceBnb, signalCreatedAt, attempts:[{n,verdict,reason,at}], skipped?, exhausted?, expired?}`；键存在性按 core spec §10）。
    - 预检查/legacy（**JS 参考**）：失败 `{tokenCreateTime, trendFactors, narrativeCall, narrativeLeaderCheck, preBuyCheckFactors:{...buildPreBuyCheckFactorValues(preBuyCheckResult||{}), permanentBlockTriggered, permanentBlockCondition}, preBuyCheckResult:{canBuy:false, reason:blockReason}, execution_status:'failed'}` + `executed:false`；GMGN 失败 `{gmgnCheck:{...gmgnCheckInfo, execution_status:'failed'}, executed:false}`；通过 `{tokenCreateTime, trendFactors, narrativeCall, narrativeLeaderCheck, gmgnCheck: gmgnCheckInfo, preBuyCheckFactors: buildPreBuyCheckFactorValues(preBuyCheckResult), preBuyCheckResult:{canBuy:true, reason: preBuyCheckResult.checkReason||'passed'}}`。**Rust 允许路径仅纯默认投影 pass 形状**（预检查失败/GMGN 失败分支 Gate0 fail-fast 不可达；`reason = preBuyCheckResult.checkReason || 'passed'` → 纯跳过路径 `'跳过购买前检查'`，S4，§2.7 C2）。
    - burstCooldown 启用且有 signalId：`{burstCooldownArm:{armed: t189SbwBurst}}`。
    - 买入成功：`{executed:true, metadata:{execution_status:'executed'}}`；失败：`{executed:false, metadata:{execution_status:'failed', tradeResult: result}}`。
- **SELL INSERT**（`_emitSellSignal`）：`signal_type:'SELL', action:'sell', confidence:80, reason: strategy.name, executed:false, created_at: nowTs ISO`；metadata：`price, strategyId, strategyName, buyPrice（= holding?.averagePurchasePrice||token.buyPrice → 恒 token.buyPrice=最后买入价）, profitPercent(按同一 buyPrice 现算), holdDuration((nowTs-token.buyTime)/1000 或 null), ...signal.factors(trendFactors), [stallClose: stallTriggerContext(factors,strategy) 当 isStallSellLeg], [sellPointType, sellGateLayer 当 sellGate?.gateLayer], [sellDebounce]`；signal 构造期带 `cardTrade`（cards 启用时）。
  - **被卖过滤拦截行全键（B5 补全）**：`TradeSignal.toDatabaseFormat` 全键同 SELL INSERT（`id`, `experiment_id`, `token_address`, `token_symbol`, `chain`, `signal_type:'SELL'`, `action:'sell'`, `confidence:0`, `reason:'🛡 因子卖出过滤拦截（<rule>）'`, `gmgn_security_raw_data:null`, `gmgn_token_info_raw_data:null`, `executed:false`, `created_at`）；metadata 全键 `{execution_status:'blocked', execution_reason:reason, factorSellFilter:res.info, strategyId, strategyName, price, currentPrice, profitPercent, [stallClose], [sellPointType], [sellGateLayer]}`（**8 必选键 + 3 可选段；无 `buyPrice/holdDuration/sellPercentage/cardTrade/sellDebounce`**；JS 实参 `_persistFactorSellFilterSignal` L2993-3022；`factorSellFilter` info 形状见 `factor-sell-filter.js`；同 (token,腿) 连续拦截只落首行；fixture 须断言 absent 这 5 键）。
  - sellDebounce 留痕：旁路 `{mode:'bypass'}`（`sellDebounceBypassTrace`）；确认窗 fire `sellDebounceFireTrace(info, fireTs)` = `{mode:'window', debounceMs, minTicks, maxWaitMs, waitMs: Math.max(0,Math.round(fireTs-startTs)), ticks: info.ticksSeen, [type: info.typeKey 若 truthy], [forced:true 若 info.forced===true]}`；硬出口/强平/毕业不传=无该键。
  - sellGateLayer/sellPointType：仅 `sellGate && sellGate.gateLayer` 时写入（`sellPointType: sellGate.pointType`）；硬出口/过滤未启用不写。
  - 更新：成功 `{executed:true, metadata:{execution_status:'executed'}}`；失败 `{executed:false, metadata:{execution_status:'failed', tradeResult: result}}`。
- **被卖出过滤门拦截行**（`_persistFactorSellFilterSignal` 基类 L2993，**直接 `TradeSignal.save()`，不走 writeBuffer**）：`signalType:'SELL', action:'sell', confidence:0, reason:'🛡 因子卖出过滤拦截（<rule>）', executed:false, created_at: (finite(nowTs)? nowTs : <注入 Clock SellFilterSignalCreatedAtFallback>)`；metadata：`{execution_status:'blocked', execution_reason: reason, factorSellFilter: res.info, strategyId, strategyName, price, currentPrice, profitPercent, [stallClose], [sellPointType], [sellGateLayer]}`（`strategyId`/`strategyName` 来自 `strategy?.id || null`、`strategy?.name || null`；**无 buyPrice/holdDuration/sellPercentage/cardTrade/sellDebounce**）。同 `(token,腿)` 连续拦截只落首行（`_factorSellFilterLogSeen` 去重）。
- **强平信号行**（`_forceSellAllRemaining`）：`signal_type:'SELL', action:'sell', confidence:80, reason:'回放结束强平', created_at: lastTs ISO`；metadata `{price, reason:'回放结束强平', strategyId:'force_sell', strategyName:'回放结束强平', ...trendFactors}`；成功时更新 `{executed:true, metadata:{execution_status:'executed'}}`；**失败路径不写更新**（行保持 executed=false 无 execution_status）。
- **normal 不落库 quirk**：`_skipNormalSignalWrite` 时 `signalId=null` → `_bufferSignalUpdate` 空操作；`metrics.totalSignals++` 仍发生；触发记账 `_sgRecordTrigger` 在 normal 分支（`!resume`）仍发生（`_test_backtest_skip_normal_signal` B：0 insert/0 update、recordTrigger 1 次、totalSignals 1、返回 blocked）。**M2 专属开关**：`backtest.writeNormalSignals`（缺省 false 不写行）仅回测有；M5 live/virtual 照 JS 落 blocked 行且不调 `_updateSignalStatus`（S5 差异登记，§6.2）。

#### 5.2.2 `trades`

- 只有成功交易落库（INSERT）；失败 trade 实体丢弃（仅 metrics 计数 + error 日志）。
- `Trade.toDatabaseFormat()` 精确键（§5.1.3）：`id(uuid), experiment_id, signal_id, token_address, token_symbol, token_id:null, chain:'bsc', trade_direction:'buy'|'sell', trade_status:'success', input_currency, output_currency, input_amount(string), output_amount(string), unit_price(string), success:true, is_virtual_trade:true, created_at ISO（metadata.timestamp 虚拟回放时刻）, executed_at ISO（markAsSuccess 的 `new Date()` → 确定性模式读注入 Clock，§7.2）, metadata`。
- metadata 形状：
  - 买：`{ signalId, loopCount, timestamp: ISO, factors: {trendFactors:{…}} | null, [pointTypeCardQuota:{type,ratio,legCards}], [cardTrade:{cards,before,after}] }`（**B5：`_evaluateBuyPath` 传 `metadata={signalId,loopCount,timestamp,factors: signal.factors||null}` → trades.metadata 必含 `factors`（`{trendFactors}` 全量因子表快照）**；normal 无 signalId 不执行；示例见 §5.1.3 探针与 §8.1）。
  - 卖/毕业/止损/硬出口：`{ signalId, loopCount, timestamp: ISO, buyPrice, profitPercent, holdDuration, sellPercentage, [cardTrade] }`（`holdDuration` 为 signal.holdDuration = `(nowTs-token.buyTime)/1000`，毕业/强平同样）。
  - 强平：`_executeSell` 收到 metadata `{signalId, timestamp}` → 补 `buyPrice/profitPercent/holdDuration/sellPercentage(1)`。
- 探针贸易行示例见 §5.1.3。

#### 5.2.3 `experiment_tokens`

- INSERT（首见 `_registerToken`，且只发生在首见/未注册；`_seenTokens` 门；prune 复流重注册不落库）：
  - buffer 行（L2867）：`{ experiment_id, token_address, token_symbol: meta.symbol||'', blockchain:'bsc', platform: meta.platform || tick.platform || _platforms[0], data_source:'wss', discovered_at: new Date(createdAtSec*1000).toISOString(), status:'monitoring', raw_api_data: {source:'wss_tick_replay', totalSupply: meta.totalSupply || 0, creator: meta.creator}, ...(meta.creator ? {creator_address: meta.creator} : {}) }`。
  - 直写（无 buffer）：`dataService.saveToken(expId, {token: addr, symbol: meta.symbol||'', chain:'bsc', platform: same, data_source:'wss', created_at: createdAtSec, raw_api_data: same, creator_address: meta.creator||null, status:'monitoring'})` → saveToken 内部构建 `insertData`：`experiment_id, token_address, token_symbol, blockchain, platform, data_source, discovered_at: new Date(token.created_at*1000).toISOString(), status`，`raw_api_data` 若 truthy，`creator_address` 若 truthy（**falsey creator 不写键**），`narrative_material_id` 若 `extractNarrativeMaterialId` 非空（回放 raw_api_data 无 URL，通常不写）；插入错误 23505 当成功返回 true；其它错误 log + 返回 false（`_registerToken` 外层 try 捕获错误日志 `回放代币落库失败 | …`，不中断）。⚠ `meta.creator` 在 `_tokenMeta` 缺失（meta={}）时为 `undefined` → buffer 行对象 `raw_api_data.creator` 值为 undefined（JSON 序列化丢键，探针可见）；meta 存在时 creator 为 `p.creator||null` 或源行 `||null`。**S11/DIV-M5-CORPUS**：M2 回测无语料补采（无 `_enrichCorpus`/`TokenCorpusEnricher`/`updateTokenCorpus`；`experiment.config.*.corpusEnrich` 不触发 fail-fast，§2.7 A#5）；已由 Lead 登记 `divergence.json`（commit `0e15cda0`）；仅保留 `narrative_material_id` 轻量提取/落列。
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
    "metadata":"{\"loop_count\":7,\"availableBalance\":\"0\",\"totalInvested\":\"0\",\"totalPnL\":\"0\",\"timestamp\":\"2023-11-14T22:13:20.000Z\"}" }
  ```
  **⚠ B5 实测：PM portfolio 对象无 `availableBalance`/`totalInvested`/`totalPnL` → metadata 三键恒 `"0"`；上例已更正（不含真实余额/投入/PnL）。**
  - 字段取值：`snapshot_time: new Date(virtualTs ?? Date.now()).toISOString()`；`total_value/total_portfolio_value_native: String(portfolio.totalValue || 0)`；`cash_balance/cash_native_balance: String(portfolio.cashBalance || portfolio.availableBalance || 0)`；`token_positions:'[]'`；`positions_count: portfolio.positions ? portfolio.positions.size : 0`；metadata 内 `availableBalance/totalInvested/totalPnL: String(...||0)`、`timestamp: snapshotTime`（=虚拟时刻）。
  - buffer on → `addSnapshotInsert(snapshot)`；buffer off → `await super._createPortfolioSnapshot()`（JS 基类用墙钟 `new Date().toISOString()` 两次独立调用；确定性模式按 §7.2 `SnapshotTimeDirect`/`SnapshotMetaTimestamp` 注入，直接 `from('portfolio_snapshots').insert([snapshot])`）。
  - **不盯市 quirk**：`totalValue` 由 PM `position.currentPrice`（买入价）算，回测不更新行情价；只有强平等卖出才实现盈亏/扣费。
- 正常回放自然结束**不额外写终态快照**；仅 `stop()`（实时停机）可能写一个墙钟快照。

#### 5.2.5 `experiments`

- status（**B4 三路径区分**）：
  - `start()` 前/中 `_updateExperimentStatus('running')`（基类）：payload `{status:'running', updated_at=Clock ISO, started_at=Clock ISO（第二次 Date）, stopped_at:null}`（显式 `stopped_at:null` 清旧停机残留；M2 CLI 拆法中由 `BacktestApp` 在 `initialize` 成功后、`engine.start()` 前写，可观察 DB 序列/Clock 与 JS 等价且不双写）；
  - `_runMainLoop` finally `completed` 写 `{status, updated_at, stopped_at=ISO}`；`stop()` 中途 → `stopped`（写 stopped_at）；**回放内部 `_updateExperimentStatus('failed')` 写 `{status:'failed', updated_at}` 且不写 `stopped_at`**（基类条件仅 `stopped|completed|error`）；
  - **启动期失败**：`main.js` catch → release lock → `ExperimentFactory.updateStatus(id,'failed')` → payload `{status:'failed', stopped_at=Clock ISO}`（**无 `updated_at`**；JS 两次 `new Date().toISOString()` 后者覆盖 stopped_at，确定性模式消耗 `ExperimentStatusStoppedAt` ×2 取第二次）；`--force` 置 initializing → `updateStatus(id,'initializing')` → payload 仅 `{status:'initializing'}`（无 `updated_at`、不消耗 Clock；内部 catch 返回 false，main.js 不因失败中止）。
  - **基类 `_updateExperimentStatus` 内部 catch 只 log error 不抛** → `_finalStatusSet=true` 即使 DB 更新失败（quirk 逐位复刻）。
- `config.strategyResolved`：`_resolveStrategyPack` 末尾经 `ExperimentFactory.updateConfig(expId, merged)` 写回（best-effort：`updateConfig` 返回 `success===false` 仅 warn 且不更新内存；成功才替换 `this._experiment.config = merged`；抛异常同样只 warn 且不更新）。
- `stats`：见 §5.4（权威配套 spec §4.1.4；仅 completed && `_finalStatusSet` 写 experiments.stats）。
- 写回值中时间字段（`updated_at`/`started_at`/`stopped_at`/`strategyResolved.resolvedAt`/`savedAt`）在确定性模式下全部读注入 `Clock`（§7.2）；`experiments.status` 变更/失败不阻断进程退出码（§1.4）。

### 5.3 `BacktestWriteBuffer` 接缝（权威：**权威配套 spec §3 / W1–W3**）

`BacktestWriteBuffer` 的权威契约（构造/归一化参数、六队列、`addSignalInsert` 累积器、`addSignalUpdate` 合并与全量 metadata 覆写、`flush` 串行链、`_doFlush` 四阶段顺序、表批大小 100/500、`_dbCallWithRetry` 瞬断判定/退避、降级逐条、`_batchSignalUpdates` 有界并发 8、`_batchTokenStatusUpdates` 串行、测试锚 50 项、fixture、切片 W1–W3）在 `docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md` §3/§6/§7，**本文件不重复定义**。BacktestEngine 侧只锁下列接缝与 quirk：

- 构造/开关（R4）：`initialize` 第 7 步**无条件** `new BacktestWriteBuffer(supabase, this.logger)`（**不传 opts、非懒建**；构造器默认 `dbWriteMaxAttempts=4`、`dbWriteRetryBaseMs=500`、`signalUpdateConcurrency=8`；BacktestWriteBuffer.js 支持 opts 但引擎从不传）；随后 `_writeBufferEnabled = experimentConfig.backtest?.writeBufferEnabled !== false`。**不存在 `backtest.dbWrite*` / `signalUpdateConcurrency` 配置键**（`config/default.json` 与引擎均无；opts 仅测试/宿主显式注入可传，若 Rust 暴露 opts 只作内部/测试参数，不得映射为实验配置键，映射须 divergence+Lead）。
- 引擎写点路由（`_flushSignalWrites` / `_bufferSignalUpdate` / `executeTrade` 落 trade / `_registerToken` / token 状态更新 / snapshot）：enabled → 入队对应 `addSignalInsert/addTradeInsert/addSnapshotInsert/addTokenInsert/addTokenStatusUpdate/addSignalUpdate`；disabled → INSERT 走直写（snapshot 走 `super._createPortfolioSnapshot()` 墙钟）。
- **quirk（§3.8 Q-WB-OFF，默认逐位复刻）**：`writeBufferEnabled=false` 时 `_bufferSignalUpdate` 是空操作 → 所有 signal 状态/metadata 更新（门层 metadata、executed/execution_status、失败 reason、强平 executed、burstCooldownArm 等）**静默丢失**，且不报错（代码注释「缓冲关闭仅调试用」）。Rust 默认照抄；修复只能 divergence+Lead。payload 形状/合并规则/阶段顺序/重试语义一律按权威 §3，不得另定。
- `primary` 关键后果（引用权威，不重复算法）：INSERT 阶段 signals 先行（trades FK 23503 约束）；trades/snapshots/experiment_tokens 并行；signal updates 等 INSERT；token status 等 INSERT；瞬断整批放弃（不逐条降级），确定性错误逐条降级丢坏保好；update 超时/重试日志为 WARN 不算 ERROR（完整性红线仍按 §5.5）。
- `flush` 触发：主循环每 5000 tick 段边界 fire-and-forget（catch 留痕）；收尾/stop 前 `await flush`；`pendingCount` 观测。fixture/对拍输出仅比较最终行与日志语义，不比较耗时/并发交错（observation）。切片 M2-T7 消费 W1–W3（定义见权威 §6）。

### 5.4 `ExperimentStatsService` 接缝与写回耦合（权威：**权威配套 spec §4 / ST1–ST3**）

`ExperimentStatsService.calculateExperimentStats/calculateTokenPnL/calculateStatsFromReturns` 的权威语义（官方统计 FIFO：过滤 success、三级排序 `created_at → executed_at → id`、epsilon 1e-8 删桶、超卖剩余仍全记 `outputAmount`、`totalCost || 1`、tie-breaker、无交易默认值、周统计澄清见权威 §4.4）与 `round-pnl`/`HourlyStats` 均定义在 `docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md` §4/§6/§7，**本文件不重复展开**。本文件只锁 BacktestEngine 调用与写回耦合：

- 触发：`_runMainLoop` finally 仅在 `finalStatus==='completed' && this._finalStatusSet` 时调用 `statsService.calculateExperimentStats(expId)`，随后 `_getClient().from('experiments').update({stats}).eq('id', expId)`；失败仅 `logger.error`（终态不变）；日志 `收益统计已写入` 仅此时出现（runner 判完成锚，§5.5）。
- **trades 读取输入（B3 补全；R3 对齐权威 §4.0 #4）**：`ExperimentStatsService.getTrades(expId)` 分页 `PAGE_SIZE=1000`。**严格对拍默认查询形状（权威 spec-B v2 §4.0 #4）**：`trades.select('*').eq('experiment_id', expId).order('created_at',{ascending:true}).order('id',{ascending:true}).range(offset, offset+999)`（逻辑 `ORDER BY created_at ASC, id ASC`，`id` 确定序 tie；页循环至某页 <1000；`42P01`/`PGRST116` 返回 `[]`，其它 throw `查询交易数据失败: …`）。**JS 现行源码**仅 `.order('created_at',{ascending:true})` 无 id 次级键，为**已登记 divergence**（不得擅改 JS）；严格对拍 fixture 必须保证同刻行不跨页（单页或 `created_at` 唯一），使 JS 现行结果与确定序 oracle 逐位一致；录制器按 JS 实际查询形状记录、compare 允许该已登记差异（或以确定序 oracle 为比较基准）。该查询是外部输入，**必须录制进 fixture**（§7.1 #23）：响应行的顺序/内容决定 FIFO tie 与 stats；对拍不得改用内部内存 trades 代替（JS 真实读 DB）。
- **确定性（B2/B3 硬契约）**：stats 结果按写入 DB 的 `trades.created_at`（虚拟时刻）→ `executed_at`（**由注入 Clock 产出的确定性 ISO**）→ `id`（**由注入 IdGenerator 产出的确定性 UUID**）三级排序逐位一致；**不做“事后忽略 id/executed_at 字段”的规范化**——相同确定性注入下 stats 数值、行 id、executed_at 必须逐位相等（§7.2/§7.3）。若未提供确定性注入（真实墙钟/随机 uuid），则不得声称 exact 对拍，仅作 observation/范围断言（不得进 Gate）。
- **已闭合（§12.1 C3）**：原「executed_at 墙钟/uuid 随机导致统计非确定」不再作为风险挂起——Lead 裁定 Clock/IdGenerator 注入后逐位对拍；fixture 以注入时钟/ID 序列锁定。
- 写回字段：`experiments.stats` 按权威 §4.1.4 形状；`calculatedAt` 读注入 Clock；`experiments.status` 终态规则见 §5.2.5。
- 切片 M2-T7 消费 ST1–ST3（定义见权威 §6）；oracle：权威 §4/§7 的 `_test_experiment_stats_fifo`（13）、`_test_token_returns_fifo`（18）、`_test_round_pnl`（19）、`_test_experiment_hourly_stats`。

### 5.5 完整性检查与跑批输出契约（M2 切换所需）

- **完整性三条（红线 16）**：日志中 `grep -ac '\[ERROR\]'`、`grep -ac '落库失败'`、`grep -ac '因子门异常'` 必须全为 0。BacktestEngine 会产出 `[ERROR]` 的路径包括：块时钟节拍失败、FA prune 失败、写缓冲批量/单条/更新失败、PM 交易异常、回测执行失败、状态更新失败、stats 失败、信号保存失败等——干净跑批必须零出现。`落库失败` 来自 `_registerToken` catch 文案 `回放代币落库失败`。`因子门异常` 来自门链 catch 文案（M3）。
- **收益统计锚**：日志须含 `收益统计已写入`（§4.1 finally）；跑批器另检查进程退出码（**JS parity：回放内部失败自然 exit 0，靠 ERROR 日志/无 stats 行/status=failed 判败，§1.4 B6**）、主包版本串（`EXPECT_PACK`，来自 `策略包解析` 日志）与注册表版本串（`EXPECT_PT`，来自 `pointType 模块启用` 日志）出现在日志内容中。
- **日志关键行（对拍/闸门读取）**：`📊 回放数据就绪: N 笔 tick，M 个代币元数据`、`回放完成，耗时 … | 初始 … → 最终 …`、`⏱ 回测亚秒块时钟…`、`回测尘 tick 门…`、`FA preFilter 已启用…`、`策略包解析 | <name> v<N>`、`pointType 模块启用 | PT…`、`回放耗时分布（段合计…）`、`事件循环让出=…`、`收益统计已写入`、`实验终态: completed|failed`。
- **日志输出/echo（QA 勘误）**：Logger 的 console echo 受 `Logger._consoleEchoDisabledFor` 同 inode 规则影响（runner 的 out 与 log 不同文件时 echo 生效）；Rust 实现日志输出须遵循同规则，**不得无条件把 stdout 双写到同 log 文件**（防重复行/完整性检查干扰）。
- **runner/planner 闸门与契约**：权威配套 spec §5 / R1–R5；本文件 §10 仅给切片映射，不重复定义。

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
| 信号/交易时间戳 | 信号 `created_at` = 虚拟 fire/nowTs；trade `created_at` = metadata.timestamp 虚拟；trade `executed_at` = **注入 Clock（JS=墙钟，markAsSuccess）** | 墙钟；`_loadHoldings` 重放时 used createdAt/executedAt | 墙钟（executed_at 实际） |
| 信号落库 | `BacktestWriteBuffer` 缺省开（批 100/500 + 更新合并）；可选直写；normal 缺省不落（**M2 专属开关 `backtest.writeNormalSignals=false`**；M5 live/virtual 落 blocked 行，S5）；被卖过滤拦截行直写绕过 buffer | 引擎 `_enqueueSignalInsert` / 直接写（live 异步）；normal 丢弃照 JS 落 blocked 行（不调 `_updateSignalStatus`） | 同 virtual（信号缓存/异步 insert） |
| signalGate 门链 | 缺省**全排除**（`_sgExcludedIds`）→ 回测零买信号；`backtest.signalGateReal=true` 才走真门链（`persist:false`、`settleDelayMs:0`、mem `pullTicks`、`anchorMs=nowTs` 截窗、**仅 unified v2 门层**：U1 三模块严格 `"v2"`+`factorCheck`→统一门层；U2→§2.7 E2b fail-fast；U3 无 signalGate 腿不进；旧四挂点/旧链不实现） | 永远走真门链（统一门层 v2：cheat/BP/AF/TPA/FP 服务） | 同 virtual |
| 叙事 | **不迁（§2.7 fail-fast）**：七字段（含 `narrativePrefetchCondition`）叙事字段/叙事模块/相关 config 非空即拒启；允许路径零叙事预载/零直调/零拉黑/零龙头；FA 叙事投影键按 M1 默认值（null/0） | 实时叙事 worker/直调/拉黑/重试轮/同叙事龙头 | 同 virtual |
| preBuy / GMGN | **不迁（§2.7 fail-fast）**：`preBuyCheckCondition`/`repeatBuyCheckCondition`/`gmgnCheckCondition`/`cheatCheckCondition`/`narrativeCallCondition`/`narrativeTriggerCondition`/`narrativePrefetchCondition` 非空、preBuy 配置或 permanentBlockCondition 在场、Jev v1/非 unified v2→拒启；允许路径零 PreBuy/GMGN 调用（纯 `condition` 腿走 §2.7 C2 默认投影，`preBuyCheckResult.reason='跳过购买前检查'`） | 真调 PreBuyCheckService（earlyParticipant/cluster/sameName/strong/label）与 GMGN API（TTL/inflight） | 同 virtual |
| 毕业 | DB `wss_events graduation` 按虚拟 ts 消费（消费指针失败重试=扫描兜底等价）；回放结束强平兜底；买入成功补卖三挂点 | collector 事件驱动 `_emitGraduationSell` + 扫描兜底；同三挂点 | 毕业转 Telegram 人工处置 + 外盘 PCS 卖出/外盘 trailing exit |
| 断流/stall/burst | 虚拟 1s 驱动 + 收尾 320s 追赶；stall 腿签名 | 实时 1s setInterval；扫描/去抖 real | 同 virtual |
| FA 维护 | `maintainClassifierTracks:false`、`maxTrackedTokens` 缺省 100000、prune 虚拟时钟（30min/5min）、market feed 回放期开/结束关；OPB 不嵌 | `maintainClassifierTracks` 默认 true（OPB）、maxTrackedTokens 缺省 300、墙钟 prune、market feed feed | 同 virtual |
| 持仓扫描 | `_scanHoldingsStopLoss` 只跑止损双腿（虚拟节流）；stall/burst/premise 各自扫描；不扫描策略卖腿（除 stall 驱动全腿） | 实时 setInterval 扫描含策略腿/止损/毕业 | 同 virtual |
| 结束语义 | 跑完自动 completed（失败 failed）；收尾强平所有持仓 + 尾部 flush + stats；无 `_syncHoldings`（空） | 持续运行直到 stop；不自动强平 | 持续运行；停机保留仓位 |
| 启动/停止 | 可 main.js/run-engine.js；`stop()` 仅 run-engine 注册信号（main.js 回测不注册 handler）；单实例锁 | main.js/run-engine；优雅停机；锁 | 只能 main.js start-experiment；锁；实盘告警 |

> 以上差异中的 M5 侧（virtual/live 交易执行、引擎细节）以 M5 spec 为准；本表用于回测对拍时界定「哪些差异是设计内、哪些须逐位一致」。

### 6.2 停用/默认关模块耦合与对拍要求（Gate 0 裁定 · §2.7 fail-fast 硬契约；M5 r4 S1–S12 同步）

Gate 0（active-surface.md）不迁：叙事引擎/Jev v1、gang、gmgnPreBuy/gmgnWalletStats/accountHealthCheck/gmgnEntryCheck（实验自有键显式 `enabled:true`；**`observationSignals` 按 abstract r5 Lead B3 不属 E8——显式启用不拒启、Backtest 零接线**）、OPB（onlineProfile）、legacy preBuy/GMGN/叙事条件链（除 `aggregator-routers` 常量）。**本节的精确判定键、错误码/文案、退出码、允许子路径（U1/U2/U3）与零调用断言以 §2.7 为准（硬契约，不再是建议或 OQ）**。**M5 同步状态（r4 §3.7 S1–S12）**：S1–S12 已在 `0b039f8c` 同步落文（§2.7/§6.2/§9.1/§9.2/§10/§12.1），r4 按 QA `qa-m2-m5-spec-reverify.md` 闭合 B1/B3/B4 与 N1–N10 后**全部闭合**；`DIV-M5-CORPUS` 已由 Lead 登记 `docs/rust-migration/divergence.json`（commit `0e15cda0`；M2 无语料补采）。

- **叙事（含预载/直调/trigger/call/prefetch 腿）**：不迁。**七字段**（`preBuyCheckCondition`/`repeatBuyCheckCondition`/`gmgnCheckCondition`/`cheatCheckCondition`/`narrativeCallCondition`/`narrativeTriggerCondition`/`narrativePrefetchCondition`）买+卖腿或相关 config 命中即 §2.7 fail-fast；允许路径零 `_preloadNarrativeRows`/零 `NarrativeDirectCaller`/零 `SameNarrativeLeaderService`/零 FA 叙事注入；FA 叙事键默认值按 M1 FA 契约（`narrativeRating=null` 等）逐键对拍。旧 `_test_backtest_narrative_gate`/`_test_backtest_trigger_leg` 仅作配置解析/fail-fast 参考，**不作行为 oracle**。
- **Jev v1 / 非 `"v2"` 门模块 / unified v2（S1）**：`modules.cheatCheck|actFrontGate|buyPointCheck` 在场且值非严格 `'v2'` → 于 `resolveModules` 前 §2.7 fail-fast（无论 `signalGateReal`；M3 gate0 helper 同口径）。**仅迁 unified v2 门层**：U1（任一三键在场）须三键严格 `"v2"` 且 `factorCheck` 键在场 → 统一门层；U2（三键全缺但 `factorCheck` 在场或任一买腿 `signalGate != null`）→ fail-fast；U3（三键全缺 ∧ 无 `factorCheck` ∧ 无 `signalGate` 买腿）→ 允许无门纯 `condition` 包（不构造门服务/不调 `_gateLayerEvaluate`）。**旧四挂点 disabled 语义/旧链不实现**（AF skip / cheat fail-open `skipped/service_disabled` / BP fail-closed `bp_gate_disabled` / factorGate disabled 的旧链分支全部不落代码；混代不合法）。绝不构造/调用 Jev 客户端或 Jev 题集常量。`factorCheck:'v1'` 纯代码 FP 与 `pointType:'v1'` 注册表允许；`pointType` 缺席不在 E2b 拒启（`_classifyPointType` 返回 null，JS 行为）。
- **GMGN 条件（legacy）**：**不迁**——`gmgnCheckCondition` 非空即 §2.7 fail-fast；允许路径无 GMGN 条件 → 不调 `GmgnRiskCheckService.evaluateFactors`/`computeGmgnAttentionFactors`、不保留纯适配、不写空实现 stub；`gmgnCheckInfo=null`（§4.2.2 step 15）。
- **legacy preBuy**：**不迁**——`preBuyCheckCondition`/`repeatBuyCheckCondition` 非空、实验 config `preBuyCheck`（own key）/`preBuyCheck.knownFactorShortCircuit`/`strategiesConfig.permanentBlockCondition`/`backtest.knownFactorShortCircuit`（**M2 回测路径专属检查，S10**；M5 实时/虚拟不读 `backtest.*`）在场即 §2.7 fail-fast（base 根 `preBuyCheck` 恒在不触发）；允许路径零 PreBuyCheckService/零 EarlyParticipant/AVE 同名/sniper/聚合钱包服务初始化或调用，纯 `condition` 腿走 §2.7 C2 默认投影（`preBuyCheckResult.reason = checkReason || 'passed'` → 纯跳过路径 `'跳过购买前检查'`，S4）。`backtest.logMinLevel` 为 no-op 允许。
- **OPB**：不迁。`maintainClassifierTracks:false` 由 JS 设置；回测不写 `token_profiles`；M1 FA 保留该开关路径。**S3**：读**实验自有键**（不读 `_mergedWsConfig()` base 合并）——`experiment.config.onlineProfile?.enabled === true` 或实验 ws 段 `fourmemeWs/flapWs.onlineProfile?.enabled === true` → §2.7 A#5 E7 fail-fast；base 默认 `false` 或缺段=关，不触发。
- **gang**：Gate 0 不迁；`config.platform==='gang'`/`_platforms` 含 gang（含 Case 成员）/token meta gang → §2.7 fail-fast。不构造成员解析分支；`token-create-meta` 的 gang 常量分支作为**数据映射**保留并单测（§3.1.d；不涉及执行 gang 交易）。
- **默认关服务（S3/S12）**：服务集 `S = {gmgnPreBuy, gmgnWalletStats, accountHealthCheck, gmgnEntryCheck}` 在 BacktestEngine 源码零接线 → Rust 缺段/`false` 零构造零调用；**实验自有配置显式 `enabled:true` → §2.7 A#5 E8 fail-fast**（读实验自有键：实验 ws 段 `fourmemeWs/flapWs[svc].enabled===true`（`both` 两段都查、单平台查对应段）+ 根级 `experiment.config[svc].enabled===true`；**含 `gmgnWalletStats`**；base 默认 `false` 或缺段=关，不触发）。**`observationSignals` 例外（Lead B3）**：不属 E8；显式 `enabled:true` 不拒启、Backtest 零接线（不构造服务/不写 OBSERVE 行）；`externalMarket` 不属 E7/E8 集合（BacktestEngine 零接线 → 忽略）；**`corpusEnrich`**：base `fourmemeWs/flapWs.corpusEnrich.enabled:true` 属活跃语料补采 → **不拦**（E10；M2 无语料补采/无 `_enrichCorpus`/`TokenCorpusEnricher`/`updateTokenCorpus`；差异 **DIV-M5-CORPUS** 已登记 `divergence.json` commit `0e15cda0`；`saveToken` 的 `narrative_material_id` 轻量提取保留 §5.2.3；fixture 须验证 base `corpusEnrich` true 与 base 根 `preBuyCheck` 均不误拒）。
- **normal 丢弃落行差异（S5，M2 专属开关）**：M2 回测保持 `backtest.writeNormalSignals` 缺省 `false`——`normal` 分类信号 `_skipNormalSignalWrite` 不 INSERT/UPDATE（`signalId=null`），仅 `metrics.totalSignals++`/触发记账/日志；M5 live/virtual 无此开关，照 JS 落 signal 行（`execution_status:'blocked'`、`execution_reason:'未归入任何点位类型（丢弃不交易）'`、消耗触发）且不调 `_updateSignalStatus`。差异保留并在 **spec 内登记**（S5：M2 §6.2/§12.1 C23 + M5 §3.7 S5；**非 `divergence.json` 条目**）。
- **共享/owner 对齐（S6/S7/S8）**：`entry-premise` owner = `richer-strategy`（不归 `richer-analysis`/M3；§9.1）；FA `FactorMap`→策略 `FactorResults` 适配唯一实现 = `richer-engine::factor_adapter`（M2 复用、禁止自建；§9.1）；共享纯模块单一实现归 `richer-engine`，依赖方向 `richer-backtest → richer-engine` 单向（禁反向），接口冻结表与 M5 §15.2 对齐（§9.2；M2-T3/T5/T6/T7 先冻结接口，M5-T1 填缺口）。
- **`token_profiles` 读取**：仅 TPA 允许路径时经 M3 `TpaGateService` 读取（录制输入，§7.1 #13）；`wallet_offline_profiles` 不供 TPA 使用。

### 6.3 全量 pointType / sellPointType / 门臂 / 因子键 对拍与临时开启方式

- **全量覆盖纪律（B7 硬条件）**：回测 Rust 实现不得按 `active:false` 跳过任何类型/臂/键行为；回测是运行容器，类型/臂/键逻辑在 richer-analysis（M3）/richer-fa（M1），但回测必须能把它们**参数化激活并驱动**。**覆盖不是文字声明，而是可机检 schema + 差集门**：每个 fixture（§7.3）必须带 `coverage` 段：`{pointTypes:{<typeId>:[fixtureId,…]}, sellPointTypes:{<sellTypeId>:[fixtureId,…]}, gateArms:{<armCode>:[fixtureId,…]}, factorKeys:{<key>:[fixtureId,…]}}`；CI/验收脚本以 `docs/rust-migration/pointtype-arm-matrix.json` + 注册表导出（PT333/SPT8/FP183/AF3/BPF3/CF1）为全集做**差集**：`missing = all - covered` 必须 **= 0**（29/7/119/490 逐项），且每条映射的 fixtureId 文件真实存在并运行通过；M2 产出矩阵 `docs/rust-migration/specs/richer-backtest/coverage-matrix.json`（或 gate 目录）供 QA 机检。
- **29 pointType（11 active / 18 inactive）——fixture 映射与最小合法腿生成（B7）**：**不依赖主包现状**；对 29 类型逐个生成最小合法测试策略包：取注册表每条 `condition`，生成绑定 `pointType=<id>` 的独立买腿（唯一 `id`/递增 `priority`/`buyPhase:'first'`/`signalGate` 默认，condition 按注册表原文；若条件引用 FA 键由 FA fixture 提供）——每个类型至少 1 个 fixture `bt-pt-<id>-*`（inactive 类型用其原始 `active:false` 判据，**不翻成 true 来“激活行为”**，而是通过实验 config.pointTypes.active[id]=true 激活该类型并回放其判据真/假两侧）。用合成 tick/录制 `factorResults` 验证 `_classifyPointType` 命中该类型、门激活集/`policy` 裁剪、买腿可见性/优先级、落痕 `metadata.pointType` 与 `gateLayer`；另加「全表 disabled→`_buildStrategyConfig` 过滤专属腿」对照与「全停用 throw 精确条件」fixture（§2.2）。覆盖映射 `coverage.pointTypes` 29 项差集=0。
- **7 sellPointType（全 active）与 policy**：`config.sellPointTypes.active` 全 true；`config.sellPointTypes.policy` 覆盖各维度（famousHold/smartHold/machineHold/recoveryHold/stallQuietHold/activityHold/spikeExempt）经 `--sell-policy`/fixture 注入；每类型 1 个 `bt-spt-<id>-*` fixture 锁分类产物 `pointType/gateLayer`/门行（`_test_sell_gate_layer`、`_test_t412_sell_switch` 为 oracle）；停用某类型的 A/B 回落与脏覆盖 throw 各 1 fixture；`coverage.sellPointTypes` 7 项差集=0。
- **119 门臂（`GATE_ARM_CODES` + 8 policyMissing 名）**：门层实现归 M3；回测侧以 `bt-arm-<code>-*` 逐臂 fixture（每臂真/假两侧或至少命中侧 + 未激活侧）通过 **unified v2 统一门层**（旧四挂点/旧链不实现，S1）注入 policy（`factorCheckArms`/`factorCheckArmExempt`/`factorCheckArmActivate`/`cheatCheck`/`actFront`/`buyPoint`/`tpaCheck`）与因子表，验证落痕 `metadata.gateLayer` 五段/门行三元组（`hit/activated/blocked`、`pass===!gates.some(blocked)`）并逐位对拍（`_test_gate_layer`、`_test_factor_gate_categories` 为 oracle）；M3 拥有臂判据 fixture，M2 负责引擎接缝/分类/落痕并登记 `coverage.gateArms`；119 项差集=0。
- **490 因子键**：每键至少映射到 1 个 FA 侧 fixture（M1-T4 490 键集合哈希 `07d95b…`）+ 引擎侧引用 fixture（`bt-key-<key>-*` 或 `bt-pt/bt-arm` 间接引用并在 coverage 显式登记）；`trendFactors` 白名单产出与 fire 时刻 `factorResults`（子集路径同样 `Object.is`）逐键一致；`coverage.factorKeys` 490 项差集=0。M1 验收矩阵为键清单源，M2 不得自造键名。
- **停用类型/臂的默认激活语义**：主包默认 `market_maker_regular_pit` on / `market_maker_rhythm_pit` off；回测实验若继承旧 `config.pointTypes.active` 表（显式全表），注册表停用对存量实验不生效——按基底克隆做「关某类型」对拍必须带 `--point-types` 并断言产物激活表（`scripts/tmp-noconv-exptypes.cjs`）。
- **最终 Gate 防 stub（B7）**：M2 单测可用 oracle stub 开发；**Gate 0 最终验收必须真实 M1-T4 FA + M3 analysis/gate + M5 共享引擎模块端到端对拍**，oracle stub 不得作为 Gate 证据（§11）。
- **回测专属开关对拍矩阵**：`blockClock` on/off、`dustTickGate` on/off、`tickBuildSkip` on/off、`stripSenderAddress` on/off、`signalGateReal` on/off、`writeNormalSignals` on/off、`faPreFilter` on/off、`frozenTickCache` on、`cacheEnabled` off、`writeBufferEnabled` off；每个开关至少一个 fixture 覆盖开/关两侧（§8.2）。

---

## 7. 可确定性回放：外部输入注入、Clock/ID 硬契约与录制协议（QA B2/B3/B4）

> **总则**：确定性模式下 Rust **全零真实网络/零随机/零隐式墙钟**；所有外部输入由 fixture 注入，所有输出（含 id/executed_at/now 派生字段）逐位对拍。**不得用「事后忽略/规范化某些字段」弥补非确定性**（Lead 裁定 B2）；若某字段来自墙钟/随机而未注入 → 该 fixture 不得进 Gate。

### 7.1 外部输入/副作用清单（零随机零网络目标）

| # | 输入/副作用 | 位置/查询/参数 | 确定性影响与录制方式 |
|---|---|---|---|
| 1 | 实验行 | `experiments`（initialize `_getClient().select('*').single()`；ExperimentFactory.load）；config（含 backtest/strategyId/pointTypes/sellPointTypes/platform/tradeAmount/positionManagement/stopLoss/tpaGate/strategiesConfig.{stats,eventRecording,permanentBlockCondition}） | 录制完整 config JSON（含 `strategyResolved` 更新前/后） |
| 2 | 策略库 | `strategy_library.select('id,name,version,definition').eq('id',cfg.strategyId).single()`；`resolveModules` 版本常量（PT333/SPT8/FP183/CF1/AF3/BPF3） | 录制行 + 模块注册表版本；`resolvedAt` 由注入 Clock |
| 3 | 源实验 | `sourceExperimentId` → `ExperimentFactory.load(sourceId)` | 录制源实验存在性与 config（仅存在性检查/日志） |
| 4 | Case 集合 | ① `case_collections.select('id,name').eq('id').maybeSingle()`；② `case_collection_tokens.select('token_address,platform,sync_state').eq('collection_id').limit(1000)`（无 order）；③ `.select('id',{head:true,count:'exact'}).eq('collection_id')`；④ 分页 `.select('token_address,platform,token_meta').eq.order('id',asc).range(500)` | 录制 ② 返回前 1000 行序（quirk Q-CASE-1 逐位复刻）、③ count（含 null quirk Q-CASE-2）、④ 完整分页行（`token_meta` 原样） |
| 5 | 源实验 token 元数据 | `experiment_tokens.select(...).eq('experiment_id').order('created_at',asc).range(500)` | 录制全量页（含 created_at 相同行的实际返回序） |
| 6 | 窗口 token_create | `wss_events.select(id,token_address,platform,payload,block_time,{count:'exact'}).eq(kind='token_create').eq(platform).gte(block_time).lte(block_time).limit(1000)`（无 ORDER BY；二分同形状） | 录制二分树每个节点 `{queryKey, count, data(行序)}` + **`windowCreateTrace`**（leaf 完成序/absorb 序/最终 entries 序`，§7.2 B）或录制 sidecar；禁止 canonical sort 替代 |
| 7 | ticks 数据源 | ① `_fetchHeadTickId`：`from(case?'case_ticks':'wss_price_ticks').select('id')[.eq(collection_id)].order('id',desc).limit(1)`；② `countFetch`：`.select(cols,{count:'exact'}).in(token,chunk).eq(platform).gt('id',after).lte('id',headAnchor).limit(1000)`；③ keyset：`.select(cols).eq(token).eq(platform).gt('id',cursor).lte('id',headAnchor).order('id',asc).limit(500)`；④ probe：`.select('id').in(token,chunk).eq(platform)[.gt('id',afterId)].limit(1)`；⑤ anchorExists：`.select('id').eq('id',anchor).limit(1)` | 按 query 形状 fingerprint → response 录制；或 frozen 缓存目录字节；失败/重试按 `settleScript`（§7.2 C） |
| 8 | tick 本地缓存 | 权威配套 spec §2 路径（`<scope>/<platform>.{jsonl.gz,meta.json,delta.jsonl}`、`token-meta-*.json`、`graduation-*.json`） | 录制目录字节（含 meta/delta/sidecar entries 顺序）；frozen 零 DB；临时目录注入 cwd/cacheDir |
| 9 | graduation 事件 | `wss_events`/`case_events`（case `.eq('collection_id')`）`.select('token_address,payload,block_time').eq('kind','graduation').in('token_address',batch50)` | 录制 `graduationTrace`：batch 序、批内行序、`_tokenMeta` 键序、同 tsMs 稳定排序期望（§7.2 A） |
| 10 | AVE 同名快照（legacy，不迁） | `ave_same_name_snapshots…` | **§2.7 fail-fast 后零调用**；fixture 断言无查询 |
| 11 | 新钱包画像 | `loadFreshWalletWinrates(client)`（`gmgn_wallet_profiles` 查询；失败 throw） | 录制返回 Map 或 DB 响应；首 tick 前注入；失败夹具 |
| 12 | FA 名单 | `loadSmartBotWallets`/`loadSniperWallets`（DB）、`config/rosters/*.json` 等 11 项 | 录制加载后集合/Map 或文件内容 sha256；注入/复位；失败态（warn/fail-closed）夹具 |
| 13 | TPA token_profiles | `tpa.preloadTokenProfiles([...keys], client)`；运行期 miss；`tpa.setWalletTicksIndex(_ticks)` 确定性派生 | 录制 `token_profiles` 行；配置 `tpaGate`；未激活 TPA 时零查询断言 |
| 14 | 叙事预载/服务（不迁） | `_narrativeCaller.preload`、`token_narrative`、`NarrativeDirectCaller`、`SameNarrativeLeaderService`、`PreBuyCheckService`、`GmgnRiskCheckService` | **§2.7 fail-fast/零调用**；fixture 断言零 DB/网络/构造 |
| 15 | 配置默认 | `config/default.json` 相关段（`minTickBnb=0.001`、`signalDebounceMs=200`、`signalDebounceMaxWaitMs=1000`、`buySignalCooldownMs=3000`、`buySignalMaxPerToken=5`、`buySignalCooldownTicks=0`、`cheatCheck`/`buyPointCheck` 段等） | 录制 default.json 哈希/内容；浅合并规则按 §2.3/§2.4 |
| 16 | 文件路径/cwd | tick cache 默认 `cwd/data/tick-cache/backtest`；`flap-p0-fit-cache-v1.jsonl` | 注入 cacheDir/cwd；隔离临时目录；flap p0 并发写按 §7.2 E 处理 |
| 17 | 环境变量 | `BACKTEST_TICK_CACHE_FROZEN==='1'`；DB env 由入口显式注入；`config/.env` 不隐式加载到库层 | 显式 config/flag；禁隐式 env |
| 18 | 墙钟（决策/落库语义） | 全部调用点见 §7.2 表；关键落库：`trades.executed_at`、`experiments.updated_at/started_at/stopped_at`、`portfolio_snapshots.snapshot_time/metadata.timestamp`、`experiments.stats.calculatedAt`、token status `updated_at`、sidecar `savedAt`、`strategyResolved.resolvedAt`、`portfolioId` | **必须注入 `Clock`**（§7.2 A）；fixture 提供 per-site 序列；不得靠忽略字段 |
| 19 | UUID / RNG | `TradeSignal.id`/`Trade.id`（`uuidv4`）；`Trade.markAsSuccess` 墙钟；PM `trade_${Date.now()}_${Math.random…}`、`rebalance_…`、`portfolio_${n}_${Date.now()}`；engine fallback `engine_${Date.now()}_${Math.random…}`；`BacktestEngine` ctor `backtest_${Date.now()}` | **必须注入 `IdGenerator` + Clock**（§7.2 A）；fixture 提供 id 序列；`Math.random` 调用全部由 IdGenerator 替代，零直接随机 |
| 20 | 网络/外部 API | 回测仅 DB HTTP；legacy 服务不迁（§2.7 fail-fast/零调用）；因子代门链零 Jev/零外部；无链上 RPC | 对拍禁用网络；fixture HTTP 层返回 recorded response；未录请求=显式失败（不静默空） |
| 21 | 进程级 static 状态 | FA rosters、fresh profiles、TPA cache、FA marketFeed 开关、叙事 override（不迁）等 | 每 fixture 新进程或显式 reset/注入；复位顺序固定；fixture 记录静态输入 |
| 22 | 排序/时间顺序副作用 | JS `Array.sort` 稳定、Map/Set 插入序、`Promise.all` 完成序、`_mapPool` 输入序 | Rust 保序容器（IndexMap/Vec）；并发完成序按 §7.2 B/C 的脚本；禁止改用无序 map/并行未控序 |
| 23 | **stats trades 读取输入（B3 新增；R3 对齐权威 §4.0 #4）** | `ExperimentStatsService.getTrades(expId)`：**严格对拍默认形状** `trades.select('*').eq('experiment_id',expId).order('created_at',{ascending:true}).order('id',{ascending:true}).range(offset,offset+999)`（`PAGE_SIZE=1000`；逻辑 `ORDER BY created_at ASC, id ASC`）。JS 现行仅 `.order('created_at')` 无 id tie = **已登记 divergence**（不得擅改 JS）；fixture 保证同刻行不跨页；录制器按 JS 实际查询形状记录、compare 允许该 divergence/以确定序 oracle 为基准；`42P01`/`PGRST116`→`[]`，其它 throw | **录制该查询的每页 response（含行序）**；`trades` 行由本回放写入后才会被读——fixture 同时锁定写入行与读回页；Rust 必须真实执行该查询读取（不得换成内存账本） |
| 24 | experiments 写回序列 | `updateStatus`（running/completed/failed/stopped）、`config.strategyResolved`、`stats` 更新 | 录制写操作序列（table/payload/顺序）并逐位对拍（含时间字段来自 Clock） |

### 7.2 确定性硬契约（B2/B3/B4 写死）

#### A. `Clock` / `IdGenerator` 注入接口（`richer-core`；全引擎仅此两个时钟/ID 入口）

```rust
// richer-core（M2 引入；M5 共享）
// 注：ClockSite 不含 SignalExecutedAt——BacktestEngine 覆写 _updateSignalStatus（L4752-4761）不写 metadata.executed_at（基类 L948 墙钟仅 live/基类路径）；回测信号恒无该键。M5 若需复刻基类/live executed_at 须另定义非回测站点。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ClockSite {
    EngineIdBootstrap, StrategyResolvedAt, SidecarTokenMetaSavedAt, SidecarGraduationSavedAt,
    TradeExecutedAt, TradeCreatedAtFallback, SignalCreatedAtFallback,
    PortfolioId, PmInitNow, PmTradeTimestamp, PmInternalTradeSuffix, PmInternalRebalanceSuffix,
    PmRecordTradeFallback, PmPortfolioLastUpdated, PmPositionLastUpdated, PmInternalNow,
    TrackerSnapshotTime, TrackerSnapshotIdTime, SellFilterSignalCreatedAtFallback,
    TokenPoolCreatedAtFallback, TokenPoolBuyTimeFallback, TokenPoolPeakTimestamp,
    TokenPoolSoldAt, TokenPoolScanNow, TokenStatusUpdatedAt, ExperimentStatusUpdatedAt,
    ExperimentStatusStartedAt, ExperimentStatusStoppedAt, StatsCalculatedAt,
    StopSnapshotTime, SnapshotTimeDirect, SnapshotMetaTimestamp,
    RoundLedgerBuyTimeFallback, RoundLedgerSellTimeFallback, ForceSellLastTsFallback,
    RoundSummaryNow, ObservationOnly, // 计时/日志/观测
}
pub trait Clock: Send + Sync {
    fn now_ms(&self, site: ClockSite) -> i64;
    fn now_iso(&self, site: ClockSite) -> String; // UTC RFC3339 毫秒（Date.toISOString 同格式）
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum IdKind { Signal, Trade, InternalTrade, InternalRebalance, EngineFallback, PortfolioSeq, RandomSuffix, SnapshotSuffix }
pub trait IdGenerator: Send + Sync {
    fn next_id(&self, kind: IdKind) -> String; // Signal/Trade = uuid v4 格式字符串，由脚本给定
    fn next_u64(&self, kind: IdKind) -> u64;
}
```

- **生产实现**：`SystemClock`（`SystemTime` 毫秒；`now_iso` 同 JS `Date.toISOString()` 固定 3 位毫秒 UTC）与 `UuidV4Generator`（`uuid::Uuid::new_v4()`；随机后缀同 JS）。**确定性实现**：`ScriptedClock`（`HashMap<ClockSite, VecDeque<i64>>` + 可缺省 wildcard 序列；**脚本耗尽=显式 Err/Panic（不回落系统时钟）**；`allowed_unconsumed` 显式可容忍观测站点）、`ScriptedIdGenerator`（per-kind 队列；耗尽=显式失败；uuid 值由 fixture 给定，不校验是否符合 uuid 语法但必须输出原串）。确定性模式由 `BacktestEngineOptions { clock: Arc<dyn Clock>, ids: Arc<dyn IdGenerator>, ... }` 必填（缺省构造 `SystemClock`/`UuidV4Generator` 仅生产路径；fixture 运行器强制传入脚本实现）。
- **JS 录制器（M2-T9 已落地 `scripts/rust-parity/record-backtest.cjs`；N10 原「尚未落盘」注记已随 M2-T9 交付关闭；本段要求保留为后续大窗/全站点录制的契约）**：`scripts/rust-parity` M2 新增 `record-backtest.cjs`：启动时对录制进程全局 patch `Date.now`/`new Date()`（无参）/`uuid.v4`/`crypto.randomUUID`/`Math.random`（仅录制工具进程；不影响生产）——按调用栈映射到 `ClockSite`/`IdKind`（含 `PortfolioManager` / `PortfolioTracker` 栈；`_getCurrentTimestamp` 按调用者映射 `PmInitNow`/`PmTradeTimestamp`/`PmInternalNow`），记录 `{site, value}` 顺序写入 fixture `clockScript`/`idScript`；未映射调用=录制器报错（不得漏记）。**M2-T9 小 fixture 录制器实现状态（2026-12-25）**：无参 Date 按栈显式映射 `ExperimentStatusUpdatedAt/StartedAt/StoppedAt`、`StopSnapshotTime`、`StatsCalculatedAt`、`ObservationOnly`（仅 `_runMainLoop` 与 `replay-yield.js` 观测站点允许，其余未知站点 fail-fast 抛错）。完整 `IdKind`/`idScript` 全站点映射尚未实现：本批 Math.random/UUID 调用实测为 0；录制器遇 random/UUID 调用 fail-fast（不静默丢），7 个 fixture 的 `idScript={}` 并由 Rust 测试明确断言为空；`IdKind` 站点录制留待后续大窗/全站点切片。**R5 内部站点专门规则**：`PmInitNow`、`PmTradeTimestamp`、`PmRecordTradeFallback`、`PmPortfolioLastUpdated`、`PmPositionLastUpdated`、`PmInternalNow`、`TrackerSnapshotTime`、`TrackerSnapshotIdTime`（+ `SnapshotSuffix`）这些 PM/PortfolioTracker 内部对象值**不落 DB**（`persistenceEnabled=false`，仅内存 portfolio/trades/tracker 快照）→ 录制器**仍须映射**（保证干净录制不因未映射失败），Rust 端标 `ObservationOnly`/`allowUnused`：可消费脚本值复刻内部状态，也可省略内部 tracker 快照实现（二者均可），但**不得调用系统钟/随机**。`SellFilterSignalCreatedAtFallback` 仅 `nowTs` 非有限时触发且落 `strategy_signals.created_at`，触发时属 exact。Rust fixture 的 `clockScript` 为 per-site 序列（录制器按映射重排；同一 site 多次调用按发生顺序），测试断言每 site 消费数=脚本数（`ObservationOnly`/`allowUnused` 站点除外）。
- **语义时钟与观测时钟分离**：回测决策/事件时间一律虚拟（tick `timestamp`/`vt`/BlockClock；`fireTs`；`nowTs`）；`Clock` **只产墙钟派生字段**（上表/下表），**不得**用于 FA prune/去抖/卖确认/冷却/门层 as-of 等决策（红线 6 继续由单测源码锁）。`ObservationOnly`（`_perf`、`duration`、`replayYield`、日志时间、flush `durationMs`）不参与 exact expect；可读系统时钟或脚本时间，均不比较绝对值。
- **所有墙钟/随机调用点 → 替代规则**（逐项，源码行号基线 `093732b3`）：

| JS 调用点 | JS 表达式/落点 | Rust 替代 | exact expect |
|---|---|---|---|
| `BacktestEngine` ctor id | `backtest_${Date.now()}`（`this._id`；不入 DB，日志/内部） | `IdGenerator.next_id(EngineFallback)` 或 `BacktestEngine-<seq>`（按脚本） | 日志/内部断言（若输出） |
| `AbstractTradingEngine` ctor | `config.id \|\| engine_${Date.now()}_${Math.random…}` | 回测必传 config.id 不走 fallback；若走 → `IdGenerator`（禁 Math.random） | 否（幂等） |
| `_resolveStrategyPack` | `resolvedAt: new Date().toISOString()` | `clock.now_iso(StrategyResolvedAt)` | 是（config.strategyResolved） |
| token-meta sidecar 写 | `savedAt: new Date().toISOString()` | `clock.now_iso(SidecarTokenMetaSavedAt)` | 是（sidecar 字节） |
| graduation sidecar 写 | `savedAt: new Date().toISOString()` | `clock.now_iso(SidecarGraduationSavedAt)` | 是 |
| `Trade.markAsSuccess` | `executedAt = new Date()` | `clock.now_iso(TradeExecutedAt)`（解析回 Date 再 toISOString 等价；直接 ISO 字符串） | **是（trades.executed_at，stats 排序键）** |
| `Trade` ctor fallback | `createdAt = new Date()`（无 createdAt/metadata.timestamp） | `clock.now_iso(TradeCreatedAtFallback)` | 是（若触发） |
| `TradeSignal` ctor fallback | `createdAt = new Date()`（无 createdAt） | `clock.now_iso(SignalCreatedAtFallback)` | 是（若触发） |
| `TradeSignal` 插入 id / `Trade` 插入 id | `uuidv4()` | `ids.next_id(Signal)` / `ids.next_id(Trade)` | **是（PK 逐位）** |
| `_updateSignalStatus`（**BacktestEngine 覆写 L4752-4761**） | 覆写只写 `{executed: status==='executed', metadata:{execution_status, [execution_reason?], [execution_error?]}}`，**不写 `metadata.executed_at`**；基类 L885-948 的 `newMetadata.executed_at = new Date().toISOString()` 在回测从未调用 | **无 Clock 调用**（`SignalExecutedAt` 删除）；回测 signal metadata 恒无 `executed_at`（fixture 断言 absent） | 否；但断言无该键 |
| PM 新仓/更新仓（含 `updatePosition` 内部路径 PM L711/736/771 等） | `lastUpdated: Date.now()` | `clock.now_ms(PmPositionLastUpdated)`（不落 DB；若快照/日志暴露则同值） | 内部/否（`ObservationOnly`/`allowUnused`；DB 无此列） |
| PM `createPortfolio`（L137） | `_getCurrentTimestamp()` → `Date.now()`（BacktestEngine 从不 `setTimeAdapter`）→ `metadata.createdAt/updatedAt/createdAt/lastUpdated` | `clock.now_ms(PmInitNow)`（同一调用内到处复用同一 `now` 值） | 内部/非 DB（`ObservationOnly`/`allowUnused`） |
| PM `createSnapshot`→`PortfolioTracker.createSnapshot`（Tracker L100） | `metadata.backtestTime \|\| metadata.historicalTime \|\| Date.now()`（portfolio.metadata 无两键 → `Date.now()`） | `clock.now_ms(TrackerSnapshotTime)` | 内部/非 DB（`ObservationOnly`/`allowUnused`） |
| `PortfolioTracker.generateSnapshotId`（Tracker L420） | `snapshot_${Date.now()}_${Math.random().toString(36).substr(2,9)}` | `clock.now_ms(TrackerSnapshotIdTime)` + `ids.next_id(SnapshotSuffix)`（36 进制 9 位脚本） | 内部/非 DB（`ObservationOnly`/`allowUnused`） |
| PM `executeTrade` 内部 trade 记录（PM L678/L687；失败 also L802） | `timestamp: this._getCurrentTimestamp()`（`_getCurrentTimestamp` fallback `Date.now()`） | `clock.now_ms(PmTradeTimestamp)` | 内部/非 DB（`ObservationOnly`/`allowUnused`；不落 trades 表） |
| PM `recordTrade`（PM L644） | `timestamp: trade.timestamp \|\| Date.now()`；`portfolio.lastUpdated = Date.now()` | `clock.now_ms(PmRecordTradeFallback)`（fallback 仅当 trade.timestamp 缺失）；`PmPortfolioLastUpdated` | 内部/非 DB（`ObservationOnly`/`allowUnused`） |
| PM `portfolio.lastUpdated`（PM L404/646/896/910/1098 等） | `Date.now()` | `clock.now_ms(PmPortfolioLastUpdated)` | 内部/非 DB（`ObservationOnly`/`allowUnused`） |
| PM 其余内部/未走回测路径 | `_getCurrentTimestamp`/`Date.now()`（executeRebalance、export/backup、archive、setStopLoss、cleanup 等） | `clock.now_ms(PmInternalNow)`（统一 catch-all；未调用亦须可映射） | 内部/非 DB（`ObservationOnly`/`allowUnused`） |
| `_persistFactorSellFilterSignal` fallback（Abstract L3020） | `new Date(Number.isFinite(nowTs) ? nowTs : Date.now())` | 正常用虚拟 `nowTs`；仅非有限 fallback → `clock.now_iso/ms(SellFilterSignalCreatedAtFallback)`（落 `created_at`） | 是（仅触发 fallback 时；normal 走虚拟 `nowTs` 不读 Clock） |
| PM 内部 trade/rebalance id | `trade_${Date.now()}_${Math.random().toString(36).substr(2,9)}` / `rebalance_${Date.now()}_${Math.random().toString(36).substr(2,9)}` | `clock.now_ms(PmInternalTradeSuffix / PmInternalRebalanceSuffix)` + `ids.next_id(RandomSuffix)`（36 进制 9 位脚本） | 否（不落 DB；日志若有则同值） |
| `_executeBuy` buyTime fallback | `timestamp !== null ? timestamp : Date.now()` | 正常走虚拟 timestamp；fallback `clock.now_ms(RoundLedgerBuyTimeFallback)`（仅 timestamp=null） | 是（若触发） |
| `_executeSell` ledger fallbacks | `buyTime: Date.now()` / `sellTime = … : Date.now()` | `clock.now_ms(RoundLedgerBuyTimeFallback / RoundLedgerSellTimeFallback)` | 是（RoundSummary/内部） |
| `_roundLedger` buyTime on buy | `timestamp !== null ? timestamp : Date.now()` | 同上 | 是（若触发） |
| `_forceSellAllRemaining` lastTs fallback | `last tick.timestamp \|\| Date.now()` | `clock.now_ms(ForceSellLastTsFallback)` | 是（若触发） |
| `_createPortfolioSnapshot(virtualTs)` | `virtualTs ?? Date.now()` | 正常虚拟 `virtualTs`；`stop()` 无参/缺省 → `clock.now_ms(StopSnapshotTime)`（`stop()` 已知 quirk 用墙钟，逐位复刻） | 是（snapshot_time/metadata.timestamp） |
| `super._createPortfolioSnapshot`（buffer off） | 两次 `new Date().toISOString()`（snapshot_time 与 metadata.timestamp 独立） | `clock.now_iso(SnapshotTimeDirect)` 与 `clock.now_iso(SnapshotMetaTimestamp)`（**两次独立取时**） | 是（buffer off fixture） |
| `_updateExperimentStatus` | `updated_at: new Date().toISOString()`；`running`→started_at 同 done 时刻另一调用；`stopped/completed/error`→stopped_at 同；`failed`（回放内部）只 updated_at | 每次 `new Date()` 独立：`ExperimentStatusUpdatedAt`、`ExperimentStatusStartedAt`、`ExperimentStatusStoppedAt`（各自脚本序列；**同一调用内 updated_at 与 started_at 是两次 Date**） | **是（experiments 行）** |
| `ExperimentFactory.updateStatus`（启动流程 B4） | `initializing`：不调 Date（payload `{status}`）；`failed`（main.js startup catch）：两次 `new Date().toISOString()` 均写 stopped_at，后者覆盖（payload `{status:'failed', stopped_at}`，无 updated_at）；`running/completed/stopped`（非回测 live 路径）同 `_updateExperimentStatus` 形状 | `initializing` 零 Clock 调用；启动失败 `failed`→`ExperimentStatusStoppedAt` ×2（取第二次） | **是（experiments 行）** |
| `ExperimentStatsService` | `calculatedAt: new Date().toISOString()`（无交易/正常两条路径） | `clock.now_iso(StatsCalculatedAt)` | **是（experiments.stats）** |
| `BacktestWriteBuffer` token status update | `updated_at: new Date().toISOString()`（每次 update 各一次，flush 时执行） | `clock.now_iso(TokenStatusUpdatedAt)` | **是（token 行 updated_at）** |
| `TokenPool` | `createdAt: tokenData.created_at \|\| Date.now()/1000`；`highestPriceTimestamp`、`buyTime ?? Date.now()`、`highestPriceSinceLastBuyTimestamp`、`highestHolderCountSinceLastBuyTimestamp`、`soldAt`、若干 `now = Date.now()`（scan/touch 缺省时间） | 逐点 `TokenPoolCreatedAtFallback`/`TokenPoolBuyTimeFallback`/`TokenPoolPeakTimestamp`/`TokenPoolSoldAt`/`TokenPoolScanNow`；主路径调用方传虚拟时间时优先虚拟（`buyTime=buyDecision.buyTime`、`recordStrategyExecution(…, timestamp)` 等），仅缺省 fallback 读 Clock | 落库/日志/后续判定涉及者=是（列 fixture）；纯内部 `highest*` 若影响逻辑也必须注入（时钟统一不随机） |
| `RoundSummary` | `timestamp: new Date()`、`addedAt: Date.now()`、多处 `now = Date.now()` | `clock`（`RoundSummaryNow`）或标 ObservationOnly（若确证不落库/不影响决策；需源码锁定并 fixture 证明不参与统计） | 内部/日志；DB 无此表 |
| `_runMainLoop` startTime/duration | `Date.now()` 差值 | **ObservationOnly**（可用 `ObservationClock`；值不逐位比较） | 否（仅范围/非负断言） |
| `_perf.*` 全部 | `Date.now()` 差值 | ObservationOnly | 否 |
| `replayYield` | `Date.now()` 墙钟片 | ObservationOnly（保持决策中性；yields/maxGapMs 仅观测） | 否（范围断言） |
| Logger / console 时间戳 | logger 内部 `new Date()` | 日志时间戳 = 实现自由（观测） | 否（仅文案锚） |
| `Date.parse`/`new Date(iso)` | 解析虚拟数据/输入时间 | 纯解析（确定性）；不调用 Clock | 是（按输入） |

- **未列出的新墙钟/随机调用=违规**：M2 CI 加静态扫描（Rust 侧禁 `SystemTime::now`/`Uuid::new_v4`/`rand` 于 `richer-backtest` crate，除生产适配器 `SystemClock`/`UuidV4Generator`；JS 侧对拍 harness 补齐记录器）。允许路径不得出现未注入的 `Date.now`/`Math.random`。

#### B. 并发与顺序确定性协议（录制型 fixture，默认逐位复刻）

JS 真实并发（`Promise.all`、二分递归、`_mapPool`、批 query）导致完成序依赖 DB 网络时序。**Rust 不得靠改算法/加排序来“消除”它（默认 parity）**；测试运行器必须用确定性调度器驱动逻辑并发，由 fixture 脚本复现 JS 的**实际观测完成序**：

- **`windowCreateTrace`**（窗口 token_create 二分并发）：`{platforms:{<p>:{leaves:[{id, sMs, eMs, count, rows:[…]}], completionOrder:[leafId…], absorbOrder:[leafId…], entries:[["0x…",{九键}]…], platformCounts:{p:n}}} …}`。录制器记录真实 leaf 完成顺序；Rust 测试执行器按 `completionOrder` 逐个 resolve 挂起的前两半任务（逻辑并发，单线程调度），`absorb` 在每次 resolve 后立即执行 → entries 序自然复现；**禁止先收齐再按地址/时间排序**。`entries` order mismatch=fail。同 `block_time` 同地址替换条件保持 `<` 严格（相等保留先 absorb 行，§3.1.b）。
- **`graduationTrace`**（同刻同序）：`{tokenMetaKeyOrder:[…], batches:[{batchIdx, rows:[{token_address,payload,block_time}]}…], mapPoolCompletionOrder?:[…], sortedEvents:[…]}`。录制器记录批序、批内 DB 返回序、`_tokenMeta` 键序；稳定排序后同 tsMs 顺序由输入序决定；Rust 按同输入序执行稳定排序（`sort_by_key` 稳定版本/IndexMap），不得额外次级排序。`_mapPool` 批结果按输入索引回填（非完成序），fixture 独立锁 `batches`。
- **`settleScript` / `promiseAllFailureWinner`**：对每个 `Promise.all`（`_runLoadPipeline` groupA、`_loadGraduationEvents` 内批查询、`_loadWssTicks` 平台并行、`_mapPool` 查询）录制各任务完成事件序列 `[{taskId, outcome:'ok'|'err', error?, order}]`；JS 取**最先 settle 的 rejected promise** 作为 `Promise.all` rejection；fixture 记录 `promiseAllFailureWinner:{groupId, winnerTaskId, error:{message,code,status}, settleOrder}`（完整 settle 序）。Rust 确定性执行器按同一脚本 resolve/reject（错误消息/类型一致），对外错误必须等于 winner 且不等待剩余任务（JS 行为）；多条并发错误时不得用「输入序首错」替代（如 JS 实际 winner 非首任务，fixture 明确锁定）。单失败夹具、双失败夹具（不同序）各 1。
- **`_mapPool`**：Rust 结果数组按输入索引序（非完成序，与 JS `Promise` 数组保序一致）；内部任务启动/完成按 `settleScript` 执行。**空数组 `items=[]`** 仍创建 n=1 worker 并立即退出、结果 `[]`（无请求发出；quirk §3.8 Q-MAPPOOL-EMPTY）。
- **DB 分页/行序**：所有 DB 响应行序是输入（fixture 显式数组）；Rust 不得对响应行重排（除规范明确排序点：`_loadWssTicks` 链上真序、graduation `tsMs` 稳定排序、FIFO 排序）。
- **`Promise.all` 之外的并发**：writeBuffer flush 的 `Promise.all`（trades/snapshots/tokens 三插入）输出行集合按表独立；其执行顺序/耗时属 observation，不比较日志交错；重试 sleep 用虚拟 timer 脚本（`sleepScript`），不真实等待（权威 §3）。并行跑批器的进程并发归权威配套 spec §5，不在本文件对拍范围。

#### C. Quirk 逐位复刻原则（B4 硬契约）

- **默认行为 = JS 源码逐位复刻（含已知缺陷/怪癖）**。本文件标 `quirk`/`JS 实测`/`JS parity` 的条目一律照抄；**禁止在 Rust 实现中“顺手修复”**（不得把 Case `.limit(1000)` 改成分页/排序、不得把 `count=null` 静默空集改成 fail-loud、不得把 `stalledScanAfterSec` 改成透传、不得改 `_usesLegacyPreBuy`/legacy 默认、不得改 `holding.averagePurchasePrice`、不得把 snapshot metadata 三个 "0" 修成真实值、不得把 PM `blockchain:'bnb'` 改 'bsc'、不得把回放内部 failed 写 stopped_at（启动失败路径则由 `ExperimentFactory.updateStatus('failed')` 写 `{status,stopped_at}`）、不得把回放失败改成 exit 非 0、不得把 `writeBufferEnabled=false` 的更新丢失补上、不得把 `_wsCfg` 改成合并 base、不得把 `_getAllHoldings` 排序、不得给同刻事件加 tie-breaker）。
- **差异流程**：若确需修复/改善，只能在 `docs/rust-migration/divergence.json` 登记条目（`id, area, js_behavior, rust_behavior, reason, fixture_id, decision: "pending|approved|rejected", lead_decision`），并提供**双行为 fixture**（`mode: js-parity` / `mode: divergence`）；未获 Lead 明确裁定 `approved` 前 Rust 必须为 parity。任何 divergence 不得削弱 quirk 必测清单（§3.8/§8.3）。
- **quirk 必测清单**见 §3.8（按 ID 列出 fixture 期望证据）；每个 quirk 至少一个 fixture 断言缺陷行为本身（防以后误修）。B2 的“不做事后忽略”同时适用于 quirk 输出字段（如 stats tie 的 id/executed_at 必须逐位匹配，而非比较器跳过）。

#### D. 序列化与数值边界（与 M1 fixture 一致）

- **DB JSON 列**（`metadata` 等）按 JS `JSON.stringify` 语义序列化：`NaN`/`Infinity`/`-Infinity` → `null`；`-0` → `0`；对象属性值 `undefined` → 键省略；数组元素 `undefined` → `null`；`Date` → `toISOString()`；函数/Symbol 省略（对象）→ null（数组）；BigInt 不出现（出现显式失败）。Decimal 字段落字符串（`String(decimal)`/`toFixed` 口径按各列既有字符串生成，逐位）。
- **内存对象对拍**：M1 fixture JSON 编码约定；跨端 JSON 无法表示 NaN/Inf，若输入/中间值含则 fixture 使用显式标签（如 `{"$num":"NaN"}`）并在 fixture schema 标注；不得静默转 null。
- **数值**：非浮点整数/字符串/布尔/枚举止逐位；浮点默认按 M1 比较器（相对/绝对 1e-9 若启用，须 fixture 声明）；**Decimal 现金/持仓/费用/金额/输入输出金额必须字符串精确相等**（禁用容差）；`parseFloat`/`Number()` 强转语义（如 `'100'`、空串→0、NaN 传递）逐位复刻，不改成严格解析。
- **排序**：JS 稳定排序与 `String.localeCompare`（locale 依运行环境；fixture 以 JS 实际输出锁定，Rust 必须使用与录制环境一致的排序规则；建议在录制器固定 LC_ALL=C.UTF-8 并写入 fixture `locale`）。`Date` 解析按 JS `new Date(string)` 行为（ISO/毫秒）；非法→NaN 传播（§8.2）。
- **fixture 归属与粒度**：每个 fixture 绑定一个 `slice` + `versions` + `baselineCommit` + `coverage`（§6.3）；大窗口录制只存 sha256+路径索引（182 生成，不进 git）；小/合成 fixture 进 git `rust/fixtures/backtest/<slice>/`（或权威约定目录）。`fixture-index.json` 记录 id/文件/sha256/切片/覆盖项/是否 Gate。

### 7.3 fixture schema 与 expect 规则（M2，B3）

`rust/fixtures/backtest/<slice>/<id>.json` 骨架：

```json
{
  "fixtureId": "bt-t3-window-universe-001",
  "slice": "M2-T2",
  "baselineCommit": "093732b3",
  "locale": "C.UTF-8",
  "tz": "UTC",
  "versions": { "PT": "PT333", "SPT": "SPT8", "FP": "FP183", "CF": "CF1", "AF": "AF3", "BPF": "BPF3" },
  "coverage": { "pointTypes": {}, "sellPointTypes": {}, "gateArms": {}, "factorKeys": {} },
  "config": { "experiment": { "id": "...", "config": {} },
              "defaultConfig": {}, "frozenEnv": "1|unset" },
  "clockScript": { "StrategyResolvedAt": ["2026-12-01T00:00:00.000Z"], "TradeExecutedAt": ["..."], "PmInitNow": ["..."], "TrackerSnapshotTime": ["..."], "ObservationOnly": "*" },
  "idScript": { "Signal": ["uuid-1"], "Trade": ["uuid-2"], "InternalTrade": [], "RandomSuffix": ["abc123def"], "SnapshotSuffix": ["snap000000"] },
  "dbScript": [
    { "op": "query", "queryKey": "windowCreate:fourmeme:[s,e]:chunk0", "table": "wss_events", "shape": {}, "response": { "count": 3, "data": [] } },
    { "op": "query", "queryKey": "tradesStats:created_at_id:offset0", "table": "trades", "shape": { "order": [["created_at","asc"],["id","asc"]], "range": [0, 999] }, "response": { "data": [] } }
  ],
  "settleScript": [
    { "groupId": "loadPipeline:groupA", "taskId": "windowCreate:fourmeme:[s,e]:left", "outcome": "ok", "error": null, "order": 0 }
  ],
  "windowCreateTrace": { "completionOrder": [], "absorbOrder": [], "entries": [], "platformCounts": {} },
  "graduationTrace": { "tokenMetaKeyOrder": [], "batches": [], "sortedEvents": [] },
  "promiseAllFailureWinner": { "groupId": "loadPipeline:groupA", "winnerTaskId": "", "error": null, "settleOrder": [] },
  "rosters": { "smartBot": [], "sniper": [], "copy": null, "famous": [], "famousBehavior": {}, "notorious": [], "smartMoney": [], "machine": [], "gmgnProfiled": [], "sybil": [], "cheatCrew": [], "freshWalletWinrates": {} },
  "statsTradesPages": [ { "offset": 0, "rows": [] } ],
  "expect": {
    "exit": "ok",
    "error_code": null, "error_contains": [], "calls": [], "call_counts": {},
    "ticksCount": 1234, "tokenMeta": {}, "signals": [], "trades": [], "snapshots": [],
    "tokenStatuses": [], "experimentsWrites": [], "experimentStats": {},
    "metrics": { "totalTrades": 0, "successfulTrades": 0, "failedTrades": 0, "totalSignals": 0, "executedSignals": 0, "processedDataPoints": 0, "debounceFired": 0, "debounceSuppressed": 0 },
    "counters": { "dustTicksSkipped": 0, "faPruned": 0, "preFilterSkipped": 0, "multiplicities": { "blockClock": {} } },
    "logsMustContain": ["回放完成", "收益统计已写入"],
    "logsMustNotContain": ["[ERROR]", "落库失败", "因子门异常"]
  },
  "observation": {
    "replayYield": { "yieldsAny": true, "maxGapMsRange": [0, 100] },
    "durationMs": { "range": [0, 600000] },
    "perfBuckets": "non-negative"
  },
  "expectMode": "exact"
}
```

规则：
- **exact expect 必含**全部确定性字段：`trades`（含 `id`, `created_at`, `executed_at`, 数值字符串, 完整 `metadata` 含 `factors`）、`signals`（含 `id`, `created_at`, 全部 metadata 段与更新合并结果；**并断言全部信号 metadata 无 `executed_at` 键**——R2）、`snapshots`（含 `snapshot_time`、`metadata`）、`experimentsWrites`（status/config/stats 全 payload 含时间字段）、`tokenStatuses`（含状态时间）、`tokenMeta`、`metrics`、`counters`（业务计数器）、`statsTradesPages` 输入、以及 `expr` 精确数值。**id/executed_at 等不得排除**（B2）；未注入时钟/ID 的 fixture 一律不能标 `"expectMode":"exact"`，仅可标 `"observation"` 且不得列入 Gate/覆盖清单。
- **移出 exact expect（B3）**：`replayYield.yields/maxGapMs`、`durationMs`、`_perf` 分桶、日志时间戳、flush 耗时 `durationMs`、`console.error('[MEM-MISS-DEBUG]')` 出现次数（属调试噪声，可断言存在/不存在但不逐字时间）、进程 RSS 等 → 只放 `observation` 做**范围/不变式断言**（非负、耗时≤上限、yield 单调/非负、决策中性由单独测试锁定）。`logsMustContain/NotContain` 只匹配稳定文案锚（不含耗时/时间数字）；`事件循环让出=N次(最长占用Xms)` 不作为 exact 文本，改用 regex 存在性放 observation（但若 `logsMustContain` 含该行，仅匹配前缀，数字忽略）。
- **`clockScript`/`idScript`** 为必需（exact）；`ObservationOnly` 可为 `"*"` 通配（不消耗计数检查）；PM/PortfolioTracker 内部站点（`PmInitNow`/`PmTradeTimestamp`/`PmRecordTradeFallback`/`PmPortfolioLastUpdated`/`PmPositionLastUpdated`/`PmInternalNow`/`TrackerSnapshotTime`/`TrackerSnapshotIdTime`）虽必被录制器映射，但按 `ObservationOnly`/`allowUnused` 处理（Rust 可消费或省略内部快照）；其余 site 消费完。脚本消费数断言：每 site 消费完（除 `ObservationOnly` 与显式 `allowUnused`）。
- **DB 写入/读回**：`dbScript` 记录所有查询与写入（含 `strategy_signals` INSERT/UPDATE、`trades` INSERT、`experiment_tokens`、`portfolio_snapshots`、`experiments`、`trades` stats 读页）；**getTrades query fingerprint 按严格对拍默认 `(created_at ASC, id ASC)` 记录；录制器按 JS 实际 `.order('created_at')` 形状记录并在 fingerprint 中标注已登记 divergence；fixture 保证同刻行不跨页**（R3）。Rust 对拍器执行内存 DB 模拟器（按 fixture 返回，记录写行为）并与 `expect` 比较（写序列顺序按逻辑阶段，不比较同阶段并行完成交错，除非 fixture 显式锁）。**环境固定 `TZ=UTC`、时间串带显式偏移**（对齐权威 spec-B §4.0 #1/#3）；fixture 中不得有无偏移时间串。
- **窗口/graduation/失败协议字段**：`windowCreateTrace`、`graduationTrace`、`promiseAllFailureWinner`（统一名，不用 `failureWinner`）、顶层 `settleScript`（统一顶层字段，`dbScript` 不再放 settle op）为对应 fixture 必需（§7.2 B）；断言 `promiseAllFailureWinner.winnerTaskId` 与 `error` 的对外 message/code 及无后续副作用（未写入部分）。
- **startup fail-fast expect 形状（B4；M2 §7.3 与 M5 §13.3.2 共用字段）**：`expect.exit ∈ {"ok","startup_fail_fast"}`；启动拒启类 fixture 必填 `error_code`（Gate0=`BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`）与 `error_contains`（有序精确前缀数组：首项为聚合头 `[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：`，其后按扫描顺序逐条违规文案，逐字对齐 §2.7 B / M5 §3.6.1/§3.6.3/§3.6.4）与 `call_counts` 零调用断言（与 M5 §13.3.2 同字段名/口径：`preBuyCheck`/`gmgn`/`narrative`/`opb`/`corpus` 等）；`calls` 可断言调用序（Gate0 拒启留空数组）。`startup_fail_fast` fixture 省略回放产物字段（`ticksCount`/`signals`/`trades`/`snapshots`/`statsTradesPages` 等）、`clockScript`/`idScript` 置空对象 `{}`、`settleScript: []`；`expectMode` 仍为 `"exact"`（错误文案/退出码逐位）。**Gate0 拒启类 fixture 为 Rust-spec fixture**（§11.4：JS 仅作配置解析/零调用参考，不录制 `startup_fail_fast`）。
- **共享 `eng-gate0-*` fixture 骨架**（M5 schema `m5-engine-case/v1`，路径 `rust/fixtures/engine/fixtures/eng-gate0-*.json`；M5 §13.3.1/§13.3.2/§13.3.4/§16.2 必配，M2-T3 交付验收共用；`expect` 共用上述 fail-fast 形状）：

```json
{
  "schema": "m5-engine-case/v1",
  "id": "eng-gate0-u1-missing-module-001",
  "areas": ["gate0"],
  "input": {
    "engine": {
      "class": "fourmeme", "trading_mode": "virtual",
      "experiment": { "id": "exp-gate0-001", "status": "initializing", "trading_mode": "virtual", "blockchain": "bsc",
        "config": { "strategyId": "pack-u1-incomplete", "tradeAmount": 0.1, "platform": "fourmeme" } },
      "base_config": { "preBuyCheck": {}, "fourmemeWs": { "corpusEnrich": { "enabled": true } } }
    },
    "db": { "strategy_library": [ { "id": "pack-u1-incomplete", "name": "u1-incomplete", "version": 1,
      "definition": {
        "modules": { "actFrontGate": "v2", "buyPointCheck": "v2", "factorCheck": "v1" },
        "buyLegs": [ { "id": "b1", "priority": 1, "condition": "tokenAgeSec >= 5" } ],
        "sellLegs": [ { "id": "s1", "priority": 1, "condition": "profitPercent > 100", "bypassDebounce": true } ] } } ] }
  },
  "script": [ { "op": "initialize" } ],
  "expect": {
    "exit": "startup_fail_fast",
    "error_code": "BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY",
    "error_contains": [
      "[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：",
      "策略包 modules.cheatCheck 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）"
    ],
    "calls": [],
    "call_counts": { "preBuyCheck": 0, "gmgn": 0, "narrative": 0, "opb": 0, "corpus": 0 },
    "coverage": { "pointTypes": [], "sellPointTypes": [], "gateArms": [], "factorKeys": [] }
  }
}
```

- **M2-only `bt-t1-gate0-*` fixture 骨架**（M2 §7.3 schema，路径 `rust/fixtures/backtest/M2-T1/bt-t1-gate0-*.json`；仅 Backtest 专属路径，如 `backtest.knownFactorShortCircuit`；共享正反例复用 `eng-gate0-*`）：

```json
{
  "fixtureId": "bt-t1-gate0-failfast-001",
  "slice": "M2-T1",
  "baselineCommit": "093732b3",
  "locale": "C.UTF-8",
  "tz": "UTC",
  "versions": { "PT": "PT333", "SPT": "SPT8", "FP": "FP183", "CF": "CF1", "AF": "AF3", "BPF": "BPF3" },
  "coverage": { "pointTypes": {}, "sellPointTypes": {}, "gateArms": {}, "factorKeys": {} },
  "config": {
    "experiment": { "id": "exp-bt-gate0-001",
      "config": { "strategyId": "pack-u3", "platform": "fourmeme",
        "backtest": { "knownFactorShortCircuit": true } } },
    "defaultConfig": {}, "frozenEnv": "unset"
  },
  "clockScript": {}, "idScript": {},
  "dbScript": [
    { "op": "query", "queryKey": "strategy_library:pack-u3", "table": "strategy_library",
      "response": { "data": { "id": "pack-u3", "name": "u3", "version": 1,
        "definition": { "modules": {},
          "buyLegs": [ { "id": "b1", "priority": 1, "condition": "tokenAgeSec >= 5" } ],
          "sellLegs": [ { "id": "s1", "priority": 1, "condition": "profitPercent > 100", "bypassDebounce": true } ] } } } }
  ],
  "settleScript": [],
  "expect": {
    "exit": "startup_fail_fast",
    "error_code": "BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY",
    "error_contains": [
      "[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：",
      "实验配置 config.backtest.knownFactorShortCircuit 在场（=true）—— legacy preBuy 链不迁移"
    ],
    "calls": [],
    "call_counts": { "preBuyCheck": 0, "gmgn": 0, "narrative": 0, "opb": 0, "corpus": 0 }
  },
  "expectMode": "exact"
}
```

- **录制工具（N10：M2-T9 已落地）**：`scripts/rust-parity/record-backtest.cjs`（M2-T9 交付；零 DB/网络/宿主路径，支持 `--out`/`--only`/`--check` 字节幂等；已产出 `rust/fixtures/backtest/M2-T9/` 7 个小 fixture；大窗/全站点录制待后续）产出由 JS 行为可录制的上述 exact fixture 快照；`scripts/rust-parity/compare.cjs --module backtest` 扩展已落地（`scripts/rust-parity/compare-backtest.cjs`；输出对拍 + `--js-path expected` fixture 抽取，逐位 + 观测范围；独立 QA 范围限定 PASS 见 `docs/rust-migration/gates/qa-m2-compare-backtest-verification.md`，N1–N8 非阻断已修；**182 真实大窗/每臂完整 ReplayEngine/整引擎 Gate 对拍仍未完成，本扩展落地不构成 M2 Gate 完成**；`richer-core::compare.rs` 未同步 backtest 扩展）；大窗口在 182 跑 warm 后存索引/摘要。**M2 小切片轻量 schema（M2-T9 明确）**：M2-T2/T3/T4/T9 的小 fixture 采用轻量字段 `fixtureId/slice/baselineCommit/locale/tz/versions/coverage/clockScript/idScript/input/expected/expectMode`，不携带完整 skeleton 的 `config/dbScript/settleScript/windowCreateTrace/graduationTrace/promiseAllFailureWinner/rosters/statsTradesPages/expect/observation`（这些完整字段只对声明 full skeleton 的大窗/端到端 fixture 强制；`check-m2-coverage.cjs` 的 `schemaGaps` 按轻量/完整两套必填键检查）。**Gate0 拒启类（`eng-gate0-*` / `bt-t1-gate0-*`）不由 JS 录制器产出**（Rust-spec fixture；§11.4）。
- **fixture 编号/命名**：M2 自有 fixture `bt-<slice>-<主题>-<nnn>`（含 M2-only 扩展 `bt-t1-gate0-*`/`bt-t1-gate0-failfast-*`/`bt-t1-gate0-notrigger-*`），覆盖矩阵引用（§6.3）；共享 Gate0 fixture 统一 `eng-gate0-*`（M5 §13.3.4/§16.2，M2 §2.7 D 映射）。每个 quirk 必有 `bt-quirk-<id>` 并列 §3.8。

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
| `memPullTicksFromIndex` | 5000 行 anchor=末行；3500 anchor=null；3500 anchor=第 2000 行；同 `block:li` 重复 4 行；vt 同秒两块（行键 `timestamp` 非 `ts`）anchor 1000/1449/1450 | `3300/3000/true`（head 0..299 + tail 2000..4999）；`3300/3000/true`；`2001/2001/false`；`4/4/false`；`[1]`/`[1]`/`[1,2,3]` |
| `memPull` 缺字段行 | `[{block_time:'2026-01-01T00:00:00.000Z'},{block_time:null}]` anchor=秒 | 缺 block_time 行 ts=Infinity 被排除（rows 1） |
| `tokenMetaFromCreatePayload` | 见 §3.1.d（含哨兵 stub） | 精确九键；`launchPriceBnb:'1e-8'`→null；`gradAmtBnb:0`→null；flap/gang totalSupply 哨兵原样 |
| `_stopLossHit` | pricePct=-30,timeSec=600：`(-30,1)`, `(-29.99,2000)`, `(0,600)`, `(0,600.1)`, `(-31,601)`, `(+0.01,999)`, NaN | `price`、`time`、`null`、`time`、`price`（双命中取 price）、`null`、`null` |
| `_calculateBuyAmount` | 见 §5.1.1 | `0.2 / 0.1 / 0.2 / 0 / 0.1 / 0.05 / 0` |
| `_evaluatePermanentBlock`（**JS 参考；Rust 不迁，§2.7**） | `'a AND b' {a:1,b:2}`；`'NOT loss' {loss:false}`；`'bad syntax ('`；`''` | JS 参考：blocked:true reason:'永久阻断: a AND b'；true；`{blocked:false,reason:''}` + 1 error 日志；false。Rust：`permanentBlockCondition` 非空→启动 fail-fast；允许路径零调用 |
| 纯 condition 默认投影 metadata（S4） | 纯 `condition` 腿（U3 包或 U1 包非 signalGate 腿）通过后 | `preBuyCheckResult={canBuy:true, checkReason:'跳过购买前检查'}`；落库 `preBuyCheckResult:{canBuy:true, reason: preBuyCheckResult.checkReason \|\| 'passed'}` → **`reason:'跳过购买前检查'`**（不是 `'passed'`）；`preBuyCheckFactors=buildPreBuyCheckFactorValues(preBuyCheckResult)` |
| 尘门（FA 实测） | 5 足额+4 尘交错喂同 token（`_test_backtest_dust_tick_gate` A/D） | 关=9、开=5（=只喂足额基准）、写反=4；`holders` 门关多算 4、门开=基准；主循环 6 行中恰线 0.001 不跳、0.00099 跳（B2）；缺省 `dustTickGate!==false`→true（B4） |
| 块时钟（`_test_backtest_block_clock` B） | S 为整秒，3 笔块 1000 + 1 笔块 1001 + 1 笔块 1002（S+2000），debounce 200/600 | 关：fires 2 次（第 4 笔后 fireTs=S+200；第 5 笔后 S+1200）；开：fires 3 次 fed=`3,4,5`，fireTs=S+200 / S+650 / S+1200；去抖 600：fires 2 次，首 fireTs=S+1000；卖确认窗 advance 序列 `6` 次 = 各 tickTs ×5 + `S+1000+0+1`；memPull as-of=S+200 截 3 行、S+650 截 4 行、无 vt 行回落 timestamp 截 4 行 |
| `tick_build_skip` B | 5 票（HELD/OUT/IN/BUSY/HNUL） | build 调用 `['0xHELD','0xHNUL']`；skip 调用 `['0xOUT','0xIN','0xBUSY']`；touch `['0xIN']`；sell `['0xHELD']`；毕业消费 tick 级 `[T0,T0+200,T0+300]` + 尾部 Infinity；开关关：5 票全 build、touch 仍 `['0xIN']` |
| 毕业回放（`_test_stop_loss_rules` F） | 4 行含窗口前后/缺锚；升序；消费指针 | 仅留 a；blockTimeMs 优先（10:00 而非 23:00）；缺锚 warn；装载后 `_graduatedTokens` 空；窗口后仅标记推进；卖失败 idx 不推进；`graduationSell` 形状 + evtTs + tick=null + 幂等后置 |
| 冻结缓存（`_test_backtest_load_fast`） | warm→frozen；缺失/损坏/形状不符；glaciation sidecar | frozen `source='frozen'` 行逐位相同、零 probe/fetch/anchor、不写文件；缺失/损坏 throw 对应文案；sidecar 读回 entries 顺序与值逐位相同；frozen `processedDataPoints` 恰计 30 |
| 触发子集（`_test_backtest_trigger_factor_subset`） | 主包买腿 92 键、全键、cheap 预筛、C4/C5 | 子集与全量逐键 `Object.is`；triggerOnly 补建全量一次并拿全量 tradeCount=7（非子集 99）；非 triggerOnly 不二次构建；mayTrigger=false 跳过；异常保守继续 |
| 统计 FIFO（权威 §4） | A/B 票 + tie 例 + `getTrades` 读页（§7.1 #23） | A `{100,3,6,0}`；B `{0,1,0,1}`；stats `{2 票,1 胜,0 亏,50%,75%,+3,4,7}`；tie sell 先→200%（确定性 Clock/ID 下 id/executed_at 逐位） |
| 手续费/估值（B5） | 真实 PM 买卖探针（§5.1.3） | 买 0.1@0.5 → trade `input_amount:'0.1', output_amount:'0.2', unit_price:'0.5', metadata:{signalId,loopCount,timestamp,factors:{trendFactors:{…}}}`, executed_at=注入 Clock ISO；PM new pos `blockchain:'bnb'`、`cash=99.8995`/`pos 0.2`/`total=99.9995`；半卖 0.1@0.25→`cash=99.924375`/`pos 0.1`/`total 99.974375`（余仓按 0.5）；全清→`cash=99.94925`/`pos 0`/`total 99.94925`；round pnl −0.05。**持仓无 averagePurchasePrice；signal/强平 buyPrice 回落 token.buyPrice** |
| 资金边界 | balance=0.1, amt=0.1, price=0.5 | `_calculateBuyAmount`=0.1（预检不含费）；PM throw `Insufficient cash balance. Required: 0.1005, Available: 0.1`（检查含费）；`_executeBuy` `{success:false,message/reason/error同}`；无 trade 行；totalTrades=1/failed=1 |
| 买入 trade metadata factors（B5） | 任一成功买入（含卡牌） | `trades.metadata = {signalId, loopCount, timestamp: <虚拟 ISO>, factors:{trendFactors:{…}} 或 null, [pointTypeCardQuota], [cardTrade]}`；factors 与 signal 一致；不得漏 `factors` |
| 快照 metadata 全 "0"（B5） | 有真实现金/持仓/浮盈的回放快照 | metadata 三键 `availableBalance/totalInvested/totalPnL` 恒 `"0"`；`token_positions:'[]'`；`total_value_change*:'0'` |
| failed 终态两条路径（B4/B5/B6） | ① 回放内部 throw → `_updateExperimentStatus('failed')`；② 启动期失败 → main.js catch `updateStatus('failed')` | ① payload=`{status:'failed', updated_at:<Clock>}`（**无 stopped_at**）；日志 `❌ 回放执行失败`；无 `收益统计已写入`；进程 exit **0**（main.js 回测路径）。② payload=`{status:'failed', stopped_at:<Clock>}`（无 updated_at；两次 `ExperimentStatusStoppedAt` 取第二次）；exit **1**（锁拒绝 exit 1 且不改状态）。completed/stopped 有 stopped_at；running 显式 `stopped_at:null`；initializing payload 仅 `{status}` |
| 卖信号探针 | cards=2/5、nowTs=5000、buyTime=1000、price=0.75、profit=50 | `sellPercentage=0.4`；`cardTrade={cards:2,before:5,after:3}`；signal row `created_at` ISO 5s；metadata 含全 trendFactors + sellPointType/sellGateLayer/sellDebounce；holdDuration=4（由 token.buyTime 算）；buyPrice=token.buyPrice（最后买入价；无 averagePurchasePrice 字段） |
| `_loadWssTicks` 探针 | 4 行混排 stripSender=true 窗[1000,5000] | 2 行（块 9/10）；字段逐键见 §3.3.a；tsRegressions=1 warn |
| 预载重叠（`_test_backtest_preload_overlap`；**仅 ticks/graduation/TPA 语义作参考**） | 组 A 并发 + 失败传播；JS 原文另含 narrative/ave/sniper | Rust 允许路径 groupA=ticks+graduation(+TPA)；任一 reject 阻断；TPA 门真值表（§3.2）；legacy narrative/ave/sniper 分支→§2.7 fail-fast/零调用，不作行为 oracle |
| 平台并行（`_test_backtest_platform_parallel`） | 双平台 stub | A1/B1 两平台同时发起；直拉 afterId=0/priorRowCount=0；缓存/直拉单平台失败整体 reject；fresh 补计 5、stale 不补计 |
| 写缓冲（`_test_backtest_write_buffer_async` 50 断言；**权威 §3**） | A~P | swap/serial/await/merge/空批/降级/meta 保留/坏行隔离/批 100 vs 500/瞬断重试/并发帽/确定性不重试/耗尽不降级/throw 重试 |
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
4. **BacktestTickCache 状态机（权威 §2/S1–S4）**：随机文件系统事件（缺失/损坏/截断/撕裂尾/delta 删除/回缩/探针 null/探针 throw/anchor 不存在/forceRefresh/frozen）与随机拉取增量 → 断言 source 状态、最终行序（id 升序）、meta 字段、文件原子性/不删缓存约束；复刻 `_test_backtest_tick_cache` G/R/S 全场景并注意权威 §8 OQ 的 hash 日期/ms 修正。
5. **BacktestWriteBuffer 并发交错（权威 §3/W1–W3）**：随机 add/flush 时序（swap/chain/空批/同信号多更新/跨批更新/批内坏行/瞬断错误序列）→ 断言写库调用序列、metadata 累计全量、批大小 100/500、并发帽与重试次数。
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
| `platforms.js` | richer-core（M1） | `resolve_platforms(&str)->Vec<&str>`（'both'→fourmeme+flap，'gang'→gang，flap→flap，else fourmeme）；**gate0：gang 平台输入由 §2.7 拒启，但该纯函数仍按 core spec 对拍** |
| **确定性注入（B2，新增）** | **richer-core** | `Clock`（`now_ms(site)`/`now_iso(site)`；`SystemClock` 生产 / `ScriptedClock` 测试）、`IdGenerator`（`next_id(IdKind)`/`next_u64`；`UuidV4Generator`/`ScriptedIdGenerator`）；`ClockSite`/`IdKind` 枚举按 §7.2 A；`richer-backtest` 禁直接 `SystemTime::now`/`Uuid::new_v4`（静态扫描） |
| `ConditionEvaluator.js` | richer-strategy（M1-T1） | `collect_factor_keys(cond)`、`extract_buy_range(cond)`、`evaluate`/`evaluate_tri`；Backtest 用 collect/extract + StrategyEngine 内部用 |
| `StrategyEngine.js` | richer-strategy（M1-T2） | `load_strategies(configs, available_keys, prebuy_keys, gmgn_keys)`；`evaluate(factors, token, ts, token_data, action_filter, opts{exclude_ids})`；`may_trigger(...)`；`evaluate_condition`；`get_all_strategies`；装载后 Strategy 形状（含归一化字段）见 T2 spec |
| `factor_adapter`（FA `FactorMap` → 策略 `FactorResults` 适配） | **`richer-engine::factor_adapter`（唯一实现；M3 `point-type-routing.md` §7.4 / Lead Q2；S7）** | 每评估帧**恰转换一次**（`EvalFrame::from_fa_fire_map`；`FactorObject`/`JsValue`；`Number(f64)→JsValue::Number` 保留 NaN/±Inf、`Str/StrOwned→String`、`Null/Undefined` 保留、**缺失键不插入**、键序=FactorMap 插入序；`ConversionCounter` 断言一 fire 链调用=1、29 类型扫描不重建 490 键 map）。消费点：M2 买 fire 帧、`fpRetry` 重评帧、`premise` 确认/扫描帧（`richer-analysis` 只接 `&FactorResults`；`richer-strategy` 不依赖 `richer-fa`）。**M2 复用唯一实现，禁止在 `richer-backtest` 或其它 crate 自建适配/二次转换**；接口按 §9.2 冻结表（M5 §15.2 对齐；M2-T3/T5 消费，M5-T1 落地/补缺口） |
| `entry-premise.js` | **richer-strategy（M1 core Q2 / M3 / M5 裁定 owner；S6）** | 契约见 M3/M1 spec；`richer-analysis` **不拥有/不实现** entry-premise；M2 侧接口 `is_premise_fail_leg` / `resolve_engine_premise` / `resolve_premise_leg_ids` / `premise_leg_yields` / `premise_overdue` / 求值器（BacktestEngine 基类/`richer-engine::abstract::premise` 调用）；**最终 Gate 必须链接真实 `richer-strategy` 实现**（开发期 oracle stub 仅单测）。 |
| `FourMemeFactorAggregator.js` | richer-fa（M1-T4） | M2 用 FA 完整 API：`process_tick(tick, emit_factors=false)`、`register_token`、`build_factor_map(addr, now)`、`build_trigger_factor_map(addr, now, needed_keys)`、`should_skip_tick_build`、`get_token_state`、`prune_stale_tokens(max_age, held, now)`、`set_pre_filter`、`get_pre_filter_skipped`、`get_factor_keys`、`set_market_feed_enabled`、`set_burst_crew_ring_enabled`、`set_fresh_wallet_profiles`、静态 roster loader（注入式）、`TRIGGER_CHEAP_KEYS`；持仓/入场 API：`set_buy_state/clear_buy_state/mark_buy_fire/clear_buy_fire/mark_bought_by_point_type/mark_entry_activity/mark_entry_weak_zhuang/mark_last_exit_kind/mark_last_exit_weak_zhuang/mark_rebought/arm_burst_cooldown/get_burst_cooldown_view/clear_burst_cooldown/get_first_block_buyer_exit/clear_first_block_buyer_exit/get_post_fill_buy_stats/get_post_fill_wash_stats/get_post_fill_rt_wave_stats/get_slam_no_cover_exit/note_graduation/set_ narrative/clear_narrative/entry premise APIs/revert_entry_anchors` 等（逐项见 FA 切片 T4a~T4i） |
| `FactorBuilder.js` | richer-fa（随 M1-T4 / M2） | `build_factor_values_for_time_series(factors) -> trendFactors`（白名单与序列化见 JS L18-719）；`build_pre_buy_check_factor_values(prebuyResult)`；`get_available_factor_ids()`（由 FA 键集提供，避免反向依赖） |
| `gate-layer.js`（买侧统一门层决策核） | richer-analysis（M3） | `resolve_gate_activation(policy)`、`gate_usage`、`fp_effective_pass`、`gate_layer_bp_plan`、`decide_gate_layer`、`build_gate_layer_section`、`cheat_gate_info`；M2 通过 trait `GateOrchestrator` 调用，输出段 `factorCheck/tpaGate/actFrontGate/cheatCheck/buyPoint/gateLayer` |
| `point-type-router` / `sell-point-type-router` / `factor-pre-buy-check` / `factor-responders` / `act-stage` / `cheat-grade` / `CheatCheckService` / `BuyPointCheckService` / `tpa-gate` / `tpa-conviction` | richer-analysis（M3） | M2 需注入这些门的评估器（准备门层快照、按 policy 激活集裁剪、anchorMs as-of、persist=false、pullTicks 内存）；精确行为由 M3 spec 提供；`assertPointTypesValid`/`resolvePointTypeOverride`/`effectivePointTypeActive`/`resolveSellPointTypeOverride` 等启动校验在 M3 |
| `factor-sell-filter.js` / `sell-gate-layer.js` / `sell-point-type-router` / `stall-sell-leg.js` / `burst-cooldown-exit.js` / `profit-lock-exit.js` / `market-maker-types.js` / `mm-shape-monitor` / `entry-small-sell-bundle-exit` / `dip-bounce-exit` | richer-analysis（M3） | M2 卖路径调用 `judge_sell_gate_layer`、`resolve_sell_leg_debounce`（core）、`is_stall_sell_leg`/`classify_exit_kind`/`stall_trigger_context`、`evaluate_burst_cooldown` 等；M3 之前用 trait/录制 oracle |
| `AbstractTradingEngine.js`（回测使用部分） | **`richer-engine::abstract`（单一实现归 `richer-engine`；M2 先落纯逻辑并冻结接口、M5 复用；依赖方向 `richer-backtest → richer-engine` 单向，禁反向；S8）** | 明确共享契约：`_resolveStrategyPack`/`_buildStrategyConfig`（strategy_library 读取经 Repository trait；Gate0 入口：M3 gate0 helper + E2b unified-v2 判定）、策略数组校验/白名单、**仅 unified v2** `_gateLayerEvaluate` 编排（`gate_orchestrator`；旧四挂点 `_factorGateEvaluate/_actFrontGateEvaluate/_cheatGateEvaluateBinary/_bpGateEvaluate` 与旧链**不实现**，S1）、`_signalGateExcludedIds`/`_sgRecordTrigger`、`_fpRetry*`、`_premise*`（调用 `richer-strategy::entry_premise`）、硬出口 `*_Hit/*_Strategy`、`_factorSellFilterEvaluate`/`_sellDebounceTypeKey`、`_updateSignalStatus/_updateSignalMetadata`（回测覆写）、`_updateExperimentStatus`、`_getAllHoldings/_getHolding`、`_createPortfolioSnapshot`。FA→策略帧转换经 `richer-engine::factor_adapter` 唯一实现（S7），不在 abstract 内另建。**M2 crate `richer-backtest` 只实现回测主循环/装载/配置，不复制这些基类方法**；M5 直接复用同 crate 模块版本。Rust 模块路径约定 `richer-engine::abstract::{strategy_pack, gate_orchestrator, premise, hard_exit, sell_gate_wrapper, status}`（接口冻结表 §9.2 / M5 §15.2） |
| `PortfolioManager` / `TokenPool` / `Trade` / `TradeSignal` / `ExperimentDataService` | **`richer-engine::ledger` / `richer-engine::token_pool` / `richer-engine::entities`（单一实现归 `richer-engine`；M2-T7 先落并冻结接口，M5 复用；S8）** + M6 数据层 | 交易账本（费用 0.005、均价、估值、精度、Decimal；PM `blockchain:'bnb'` quirk；无 averagePurchasePrice）、TokenPool 状态机（含 Q-TOKENPOOL-WALL）、Trade/TradeSignal 行形状与注入 ID；**不落 `richer-backtest` 私有副本**（`richer-backtest → richer-engine` 单向）。DB 写入经 `WriteSink`/`DbClient` trait（M6/richer-supabase）；`ExperimentDataService.saveToken/updateTokenStatus` 行形状按 §5.2.3 |
| `ExperimentDataService.saveToken/updateTokenStatus` | 数据层/`richer-supabase` | M2 落库适配器；或直写 sink 复制行形状（§5.2.3） |
| `ExperimentStatsService` | **权威配套 spec §4 / ST1–ST3（M2）** | 纯算法 `calculate_token_pnl`/`calculate_stats_from_returns` + 可注入 `TradeFetcher`（`getTrades` 分页查询录制，§7.1 #23）；本文件只锁写回耦合（§5.4） |
| `BacktestTickCache` | **权威配套 spec §2 / S1–S4（M2）** | 拆分/接口/错误文案/fixture 以权威为准；本文件 §3.4 只锁引擎接缝 |
| `BacktestWriteBuffer` | **权威配套 spec §3 / W1–W3（M2）** | 队列/合并/四阶段/flush/重试/批限/并发帽以权威为准；本文件 §5.3 只锁接缝与 WB-off quirk |
| `run-backtests-parallel.cjs` / `plan.cjs` / `tmp-run-backtests-serial.sh` / `tmp-check-running-backtest.cjs` | **权威配套 spec §5 / R1–R5（M2 切换）** | Rust CLI/planner/闸门/进程编排/`ENGINE=rust` 单入口以权威为准；本文件仅引用 |
| `token-create-meta.js` | richer-backtest（M2） | `token_meta_from_create_payload(platform, payload, block_time)`；FLAP/GANG total supply 常量注入（`1e9`，不得 require collector；见 core spec 归属表） |
| 纯工具（`compareByChainOrder`/filters/scope keys/memPull/ensureBlockTime） | richer-backtest（M2） | 直接落 `richer-backtest::pure`（零 IO）；`sha1Hex` 用 sha1 crate；保持 JS `String` 归一/比较语义 |
| `Logger` | 横切 | 可注入 `Sink`/trait；保留日志关键文案锚（§5.5）供完整性检查；日志时间戳属 observation（§7.2） |

### 9.2 关键边界、阻塞判断与并行策略（B7）

**就绪门（dependency readiness gates，全部硬条件）**：

1. **M1-T4（FA）就绪门**：`richer-fa` 提供 §9.1 所列全 API 且 490 键集合/行为对拍通过（M1 验收）；否则 T3/T4/T9 只能开发期桩，**不得**进入 M2 最终验收。M2 需要的 FA API 清单以 M1-T4 切片签收为准；Rust `BacktestEngine` 不得自建因子计算副本；FA `FactorMap`→策略 `FactorResults` 帧转换必须复用 `richer-engine::factor_adapter` 唯一实现（**禁止自建适配器/二次转换**，S7）。
2. **M3（analysis/gate）就绪门**：`point-type-router`/`sell-point-type-router`/`factor-pre-buy-check`/`factor-responders`/`act-stage`/`cheat-grade`/`CheatCheckService`/`BuyPointCheckService`（因子代）/`tpa-gate`+`tpa-conviction`/`stall-sell-leg`/`factor-sell-filter`/`sell-gate-layer`/`burst-cooldown-exit`/`profit-lock-exit`/`market-maker-types`/`mm-shape-monitor` 全量（含 `active:false` 判据/臂）真实 crate 可用且通过 M3 验收；否则 T5/T6 门链/卖过滤/点类型与 **T9 最终 Gate** 阻塞（可先落引擎接缝，但最终 Gate 必须切真实现）。**`entry-premise` 不属 M3**：owner = `richer-strategy`（M1 core Q2/M3/M5 裁定，S6），由 `richer-engine::abstract::premise` 调用；最终 Gate 链接真实 `richer-strategy` 实现。
3. **M5 共享模块就绪门（S8）**：单一实现归 `richer-engine`；依赖方向 **`richer-backtest → richer-engine` 单向**（`richer-engine` 禁止依赖 `richer-backtest`）；`richer-engine::abstract::{strategy_pack, gate_orchestrator, premise, hard_exit, sell_gate_wrapper, status}`、`richer-engine::ledger`、`richer-engine::token_pool`、`richer-engine::entities` 由 **M2-T3/T5/T6/T7 按冻结表先行落地并冻结接口**（§9.2 冻结表与 M5 §15.2 对齐），M5 直接复用；**M5-T1 只补 M2 未覆盖缺口**（`factor_adapter`、`traits`、`lock`、`tx_seen`、`latency`、`abstract::lifecycle` 等 M5 专属模块；其中 `factor_adapter` 若 M2 先行则同文件落并冻结，M5 不复制）。禁在 `richer-backtest` 或 M5 另建第二份 TokenPool/PM/entities/strategy_pack/factor_adapter。M2 T1~T7 不等待 M5 其余 live trader 聊天模块。
4. **M1-T1/T2 + core 已就绪**（条件/策略 engine + core 纯模块）；M2 可在其上进行。

**共享模块接口冻结表（与 M5 §15.2 完全对齐；单一实现 `richer-engine`；冻结防双实现）**：

| module path | owner crate::module | 首批落地切片 | 消费方 | 冻结接口/类型 | 必配 fixture |
|---|---|---|---|---|---|
| `richer-engine::factor_adapter` | `richer-engine::factor_adapter` | **M5-T1**（唯一；M2 若先行则同文件落并冻结，M5 不复制） | M2-T3/T5，M5-T3/T4/T5 | `FaFactorMap→FactorResults`（`adapter_for_frame`/`ConversionCounter`） | `fa_factor_adapter.json` |
| `richer-engine::abstract::strategy_pack` | `richer-engine::abstract::strategy_pack` | M2-T3（M5-T1 验收） | M2/M5 | `resolve_strategy_pack(repo, cfg, modules, point_types)` 等（含 Gate0 入口委托 M3 gate0 + E2b） | `eng-gate0-*`、`eng-buy-*` |
| `richer-engine::abstract::gate_orchestrator` | `richer-engine::abstract::gate_orchestrator` | M2-T3/T5（M5-T1 验收） | M2/M5 | 统一 v2 门层编排 + FP retry 调度签名（旧四挂点不实现） | `eng-buy-*`、`eng-pt-*`、`eng-arm-*` |
| `richer-engine::abstract::premise` | `richer-engine::abstract::premise` | M2-T3/T5（M5-T1 验收） | M2/M5 | arm/observe/confirm_gate/overdue/undo/yields（依赖 `richer-strategy::entry_premise`） | `eng-buy-*`（premise）、`eng-hardexit-*` |
| `richer-engine::abstract::hard_exit` | `richer-engine::abstract::hard_exit` | M2-T6（M5-T1 验收） | M2/M5 | hard exit 判定/策略构造（无 Jev 子集+扩展） | `eng-hardexit-*` |
| `richer-engine::abstract::sell_gate_wrapper` | `richer-engine::abstract::sell_gate_wrapper` | M2-T6（M5-T1 验收） | M2/M5 | 包装层函数/门层调用返回形状 | `eng-sell-*` |
| `richer-engine::abstract::status` | `richer-engine::abstract::status` | M2-T3/T7（M5-T1 验收） | M2/M5 | SignalStatusSink/update status/metadata | `eng-signal-*` |
| `richer-engine::ledger` | `richer-engine::ledger` | M2-T7（M5-T6 补缺口） | M2/M5 | PortfolioManager/Calculator/Tracker/IPortfolio | `eng-pool-pm-*` |
| `richer-engine::token_pool` | `richer-engine::token_pool` | M2-T7（M5-T1 补缺口） | M2/M5 | TokenPool API/字段/清理 | `eng-pool-pm-*` |
| `richer-engine::entities` | `richer-engine::entities` | M2-T7（M5-T1 补缺口） | M2/M5 | Trade/TradeSignal/Experiment/RoundSummary | `eng-pool-pm-*`、`eng-quirk-*` |
| `richer-engine::abstract::lifecycle` 等 M5 扩展 | `richer-engine::abstract::*` / `engine::*` | M5-T1/T2..T8 | M5 | M5 定义并冻结（不反向影响 M2 共享签名） | 按 M5 §13.3.4 |

- **冻结时点与边界**：M2-T3/T5/T6/T7 各共享模块落地结束时接口冻结（函数签名+类型+错误语义+fixture 路径）；共享 `strategy_pack` 的 Gate0 fixture 统一 `eng-gate0-*`（M5 §13.3.4/§16.2；M2-T3 交付；M2 §2.7 D 映射），M2-only 扩展 `bt-t1-gate0-*` 归 `rust/fixtures/backtest/`；M2 只实现/注入 `GateServices`（fp/af/cheat/bp/tpa/plan/prepare）、`FatMapProvider`/`FactorEventSource`、`PremiseState`、`HardExitView`、`SignalStatusSink` 等 trait 的对应 fake/覆写，不改共享逻辑；**无反向依赖 `richer-engine → richer-backtest`**。M5-T1 仅填缺口并验证 M2 共享模块与 M5 需求集合的差集。

**并行策略**：
- **Wave 1（可立即开工，不依赖 M3/M5）**：T1（纯函数/配置/Clock/IdGenerator/fail-fast guard（含 U1/U2/U3 E2b 与 E7/E8 判定））、T2（TickCache 消费 S1–S4 + 装载/元数据/窗口二分/graduation + sidecar）、T3（tick 装载/查询/事件循环主框架/计数器）、T4（FA 接缝/trigger subset/cheap prefilter —— 等 M1-T4 API 冻结；可先写适配层与 fixture；FA→策略帧转换复用 `richer-engine::factor_adapter` 接口，禁止自建）。
- **Wave 2（依赖 M1-T4 冻结 + 共享 `richer-engine::abstract` 先落共享接口）**：T5（买路径/仅 unified v2 门链接缝/预检默认投影/premise/T110/FP retry）、T6（卖路径/卖过滤 wrapper/硬出口/stall/burst/毕业补卖/强平）、T7（ledger/token_pool/entities + WriteBuffer 接缝 W + Stats 接缝 ST；接口冻结）。
- **Wave 3（依赖 M3 真实现 + 权威 R 切片）**：T8（runner/`ENGINE=rust` 单入口 R1–R5 集成）、T9（端到端对拍 + 全量覆盖差集门 + 真实 M1-T4/M3/M5 最终 Gate）。
- **开发期 oracle stub 允许范围**：T1~T8 单测可注入 trait 桩/录制 oracle 验证引擎自身逻辑与调用序；**T9 最终 Gate 验收必须替换为真实 M1-T4 FA + M3 + M5 共享 crate 的端到端对拍**，stub 结果只能作辅助/单测，不能计入 Gate 证据或验收报告。
- **性能**：Rust 保持 JS 的 trigger subset/cheap prefilter/tickBuildSkip/FA prune/block-clock 语义；基准口径待 Lead 定（建议同机同窗口墙钟 ≤ JS、内存不高于；见 §12）。

## 10. 切片拆分建议（M2-T1 .. M2-T9 可实施顺序；权威切片映射）

> 每片要求：① 零真实 DB/网络单测（IO 用 trait/fake；确定性 Clock/IdGenerator 强制）；② 现有 JS 单测作为 oracle 重放（**legacy 停用链测试仅作参考，不作行为 oracle**，见 §1.3/§2.7）；③ fixture 登记 `rust/fixtures/backtest/<slice>/`（大 fixture 182 录制 + sha256 入 `fixture-index.json`）+ `coverage`（§6.3）；④ 与 JS 严格对拍（非浮点逐位；Decimal 精确；id/executed_at/now 来自脚本注入逐位；观测字段仅范围断言）；⑤ 不碰其它切片语义；⑥ M2 任何跑批前按红线 15 打印并断言版本；⑦ **Gate 0 停用服务不写实现/stub，按 §2.7 拒启**.

**权威切片映射（不重复定义）**：
- **M2-T2 → 消费权威 `S1–S4`**（TickCache 纯 codec / 原子文件层 / 状态机 / 引擎装载接缝）。T2 不重定义 TickCache，只做 BacktestEngine 侧装载编排/元数据/graduation/sidecar/查询形状/并发协议。
- **M2-T7 → 消费权威 `W1–W3` 与 `ST1–ST3`**（WriteBuffer 纯逻辑/执行器/集成；统计 PnL/回合归因/编排写库）。
- **M2-T8 → 消费权威 `R1–R5`**（并行调度/结果解析与协议/闸门/进程编排/`ENGINE=rust` 单任务入口）。
- **共享 `richer-engine::abstract` / `ledger` / `token_pool` / `entities` / `factor_adapter`**：单一实现归 `richer-engine`；依赖方向 `richer-backtest → richer-engine` 单向（禁反向）；`abstract`/`ledger`/`token_pool`/`entities` 由 M2 先行落库并冻结接口（T3/T5/T6/T7；接口冻结表 §9.2 对齐 M5 §15.2），M5 复用；`factor_adapter` 为唯一适配实现（M5-T1 落地；M2 若先行同文件落并冻结，M2-T3/T5 复用、禁止自建）。

| 切片 | 范围（JS 锚） | 依赖 | 交付/验收（测试 + fixture + 覆盖） |
|---|---|---|---|
| **M2-T1 纯函数、配置、确定性注入与 Gate 0 guard** | `compareByChainOrder`、`filterTokenMetaByAddresses`、`filterTickRowsByTokenSet`、`buildWindowCacheScopeKey`、`buildCaseCacheScopeKey`、`memPullTicksFromIndex`、`ensureTicksBlockTime`、`sha1Hex`、`token-create-meta`（含 gang 数据映射保留）、config 解析/默认值/互斥/真值边界（§2.3/2.5 纯判定）、`_calculateBuyAmount`/`_pointTypeCardQuotaFor`/`_stopLossHit`/`_isTpaGateActiveForLoad`/`resolvePlatforms` 接线、`buildPreBuyCheckFactorValues` 纯函数（仅默认投影）、**Clock/IdGenerator trait + Scripted 实现 + 静态扫描**（§7.2 A）、**§2.7 fail-fast 判定器（判定键扫描/聚合/文案/code；含 E2/E2b U1·U2·U3、E3/E4 七字段、E5/E6 config（含 M2 `backtest.knownFactorShortCircuit`）、E7 onlineProfile、E8 默认关服务含 gmgnWalletStats、E10 corpusEnrich base true 不误拒；base 根 preBuyCheck 不触发）** | richer-core（jsnum/Decimal/sha1 + 新增 Clock/Id）；无 IO | 测试：`bt_chain_order_*`（14 断言）、`bt_token_filter_*`（D7/F8 基线红按 8 导出更新，单列 divergence）、`bt_scope_key_*`、`bt_mem_pull_*`（11 断言 + C3 随机 + vt `timestamp` 字段）、`bt_token_meta_create_*`、`bt_config_parse_*`、`bt_stop_loss_hit_*`、`bt_buy_amount_*`、`bt_clock_id_*`（脚本耗尽/逐位/扫描）、**`bt_t1_gate0_*`（正例：U3 纯 condition / U1 三模块 "v2"+factorCheck / signalGateReal=false / base 根 preBuyCheck 与 corpusEnrich true 不误拒、observationSignals.enabled:true 不误拒；反例：七字段逐个非空（buy+sell）、config 路径逐个、三模块非 "v2" 逐个、E2b U1 缺模块/缺 factorCheck 与 U2、gang 三来源、onlineProfile 两路径、默认关服务逐个含 gmgnWalletStats；聚合顺序/文案；纯跳过 metadata `reason='跳过购买前检查'`）**。**不实现 `_evaluatePermanentBlock` 运行时**（`strategyConfig.permanentBlockCondition` 非空→fail-fast）；**旧四挂点/旧链函数不实现**。fixture：`bt-t1-*`、`bt-t1-gate0-*`、`bt-t1-gate0-failfast-*`、`bt-t1-gate0-notrigger-*`（均为 M2-only 扩展；共享 `eng-gate0-*` 由 M2-T3 交付，M2-T1 守卫单测 `bt_t1_gate0_*` 与共享规则同口径，映射见 §2.7 D）；coverage：无（基础片）。 |
| **M2-T2 数据源、TickCache 装载接缝与 sidecar** | **消费权威 S1–S4**（TickCache 状态机/文件层/codec 接缝）；`_tickSourceQuery/_tickScopeEq`；`_fetchHeadTickId/_probeIncrementalTickId/_anchorRowExists/_fetchPlatformTicksRows/_mapPool/_loadRawTickRows`；三 token 通道元数据 `_loadTokenMetadataFromSourceExperiment/_loadTokenMetadataFromEvents/_loadTokenMetadataFromCaseSet`（**含 Q-CASE-1 `.limit(1000)` 与 Q-CASE-2 count=null 逐位复刻**）；窗口二分递归 + **`windowCreateTrace`**；`_tokenAddressFilter`；`_loadGraduationEvents` + **`graduationTrace`**/sidecar；DB 查询形状/重试/护栏；`promiseAllFailureWinner` 协议 | 权威 S1–S4 实现/接口；richer-supabase/DB 抽象；fs trait；T1 | 测试：权威 S1–S4 + `bt_load_pool_*`（28）、`bt_platform_parallel_*`（21）、`bt_window_universe_*`（43）、`bt_case_channel_*`（36）、`bt_source_meta_*`、`bt_graduation_load_*`（F1）、`bt_axis_tick_object_*`；**quirk**：`bt-quirk-case-limit1000`、`bt-quirk-case-count-null`、`bt-quirk-window-equal-create`、`bt-quirk-window-absorb-order`、`bt-quirk-grad-tie`、`bt-quirk-promise-winner`、`bt-quirk-mappool-empty`、`bt-quirk-source-paging`、`bt-quirk-empty-window`。fixture：`bt-t2-*`；coverage 无（但必须列 quirk 全过）。 |
| **M2-T3 初始化与装载管线编排（含共享 abstract 脚手架；接口冻结）** | **`richer-engine::abstract::strategy_pack` 脚手架**：`_resolveStrategyPack`/`_buildStrategyConfig`（策略库读取 Repository trait、**先读包 → E2 非 `"v2"` modules 检查（M3 gate0 helper，先于 `resolveModules`）→ E2b unified-v2 完整性 U1/U2/U3（先于 `resolveModules`）**、pointTypes/sellPointTypes 校验、sellDebounce/premise/停用全停用 throw、**E3/E4 七字段 leg 扫描**）；策略数组白名单 + `loadStrategies`（legacy 键集空/FA 键集，不调 PreBuy/Gmgn 服务取键集）+ `_buyTriggerKeys/_triggerCheapKeys/_sgExcludedIds/_cumLossLockPct`；`_runLoadPipeline` Rust allowed（groupA = ticks/graduation/(TPA) + TPA 预载/钱包索引 + BlockClock annotate/cadence + `_tokenTickIndex` + `ensureTicksBlockTime`）；**无叙事/sameName/sniper/EarlyReplay**；`BlockClock` wiring；`_usesLegacyPreBuy` 恒 false 断言/零调用断言；**共享模块接口冻结（§9.2 表对齐 M5 §15.2；`richer-backtest → richer-engine` 单向）** | T1/T2；M1 core BlockClock；M3 TPA 服务（允许路径） | 测试：`bt_strategy_pack_*`（T2 spec + §2.2/§2.7 **unified v2 U1/U2/U3 矩阵**（无「模块缺席 disabled 矩阵」）、E3/E4 七字段）、`bt_preload_order_*`（仅 ticks/graduation/TPA 语义；`bt_block_clock_wiring_*`、`bt_tpa_ticktime_*` 12）、`bt_gate0_zero_call_*`（监视器断言零 PreBuy/Narrative/SameName/GMGN/sniper/Early/AVE 调用）；fixture：**`eng-gate0-*`（共享必配：M5 §13.3.4/§16.2 E1–E11/U1–U3 正反例、聚合顺序/文案、zero-call；M2-T3 交付、M5-T1/T2 验收共用，§2.7 D）**、`bt-t3-pipeline-001`（含 `promiseAllFailureWinner`）、`bt-t3-tpa-ticktime-001`、`bt-quirk-stalled45`（strategy 不透传）、`bt-quirk-pt-all-disabled`、`bt-quirk-blockclock-string`。 |
| **M2-T4 主循环骨架、注册、毕业与收尾** | `_runMainLoop` 全序（yield→stall 追赶→debounce advance/drain→30s snapshot/prune→register/复流→burst/premise 扫描→dust→build/skip→分腿/硬出口挂点→止损扫描→graduation consume→进度/flush→收尾追赶/drain/强平/flush/finally）；`_registerToken`（行/FA 参数/`createdAtSec=0` 回落）；`_consumeGraduationEvents`/`_emitGraduationSell`（`_graduatedTokens` 消费点填充）；`_forceSellAllRemaining` 骨架；`_buildFaPruneProtectedSet`；`stop()`（含 Q-STOP-SNAPSHOT/Q-STATUS）；`getStats`；`metrics`/`counters`；`_getAllHoldings` 插入序；`ReplayYielder` 观测 | T1/T2/T3；M1 core debouncers/replay-yield/FA prune；硬出口/前提/卖路径窄 trait（T5/T6 前后可桩） | 测试：`bt_main_loop_order_*`（dust B、tick_build_skip B、fa_prune E/H5、block_clock B、perf_probe、replay_yield C/D）、`bt_graduation_replay_*`（F2~F4）、`bt_stop_semantics_*`、`bt_getallholdings_order_*`；quirk：`bt-quirk-stop-snapshot`、`bt-quirk-status-failed`、`bt-quirk-replay-fail-exit`、`bt-quirk-grad-frontrun`、`bt-quirk-tokenpool-wall`。fixture：`bt-t4-loop-001`（合成 tick 全调用序）、`bt-t4-prune-001`、`bt-t4-graduation-001`。 |
| **M2-T5 买路径、unified v2 门链接缝与无门 U3 矩阵（无 legacy 实现；旧链不实现）** | `_runBuyEvaluation`（早退/cheap 预筛/trigger map/triggerOnly）；`_evaluateBuyPath` 允许段（T110、pointType 预分类/normal skip、`signalGateReal` 下 **仅 unified v2 门层（U1）**、`_fpRetry*`/resume、成功副作用/毕业补卖、metadata 写点）；`_signalGateExcludedIds`/`_sgRecordTrigger`；`_gateLayerEvaluate` 编排（shared abstract）调用 M3 trait；**纯 condition 腿默认投影（§2.7 C2；`preBuyCheckResult.reason = checkReason \|\| 'passed'` → 纯跳过 `'跳过购买前检查'`，S4）**；**unified v2 矩阵（§2.7 A#3/C：U1 三模块严格 `"v2"`+`factorCheck` → 统一门层；U2 启动 fail-fast；U3 无门纯 condition 不构造门服务/不调 `_gateLayerEvaluate`；pointType 缺席→`_classifyPointType` null）**；**删除旧四挂点/旧链/模块缺席 disabled 语义（不实现）**；`signalGateReal` 服务构造读 `_wsCfg=experiment.config.fourmemeWs`（Q-WS-CFG）；FA→策略帧转换复用 `richer-engine::factor_adapter`（禁止自建）；**禁止 legacy preBuy/叙事/GMGN/cheat Jev 实现或 stub** | T4；M1-T1/T2；M1-T4 FA API；`richer-engine::factor_adapter`（唯一）；M3 gate/pointType trait（开发期 oracle 接口；**最终 Gate 真实现**）；shared abstract | 测试：`bt_buy_path_*`（`_test_backtest_skip_normal_signal` 15、`_test_backtest_trigger_factor_subset` C/D 18、`_test_fp_retry_gate`、`_test_buy_phase_routing`、`_test_signal_gate_engine` 允许路径）、`bt_gate_unified_v2_*`（U1 统一门层、U3 无门纯包、无旧链调用）、`bt_buy_meta_factors_*`（含 `preBuyCheckResult.reason='跳过购买前检查'` 断言）、`bt_gate0_zero_call_*`；**旧 `_test_backtest_trigger_leg`/`narrative_gate`/`permanent_block_cache` 仅参考**，fail-fast（U2/缺模块/缺 factorCheck/七字段）用 `bt_t1_gate0_*` 守卫单测 + 共享 `eng-gate0-*` 反例（M2-T3 交付复用）+ M2-only `bt-t1-gate0-*` 扩展（§2.7 D；无 `bt-t5-failfast-*`）。fixture：`bt-t5-buy-001`、`bt-t5-skip-normal-001`、`bt-t5-resume-001`、`bt-t5-unified-v2-001`、`bt-t5-u3-pure-001`（无 modules/factorCheck/signalGate 纯 condition；旧 `bt-t5-modules-absent-*` 删除）、`bt-quirk-legacy-default-meta`、`bt-quirk-wscfg`、`bt-quirk-buy-meta-factors`；fail-fast 正反例复用 `eng-gate0-*`（不另建）。coverage：`bt-arm-*` 接缝通过率（完整 M3 臂判据由 M3 承接但 coverage 映射在本片登记）。 |
| **M2-T6 卖路径、硬出口、卖过滤与前提** | `_evaluateSellPathAt`/`_onSellDebounceFire`/`_reconfirmAndSell`/`_emitSellSignal`（卡牌 sizing/冷却/累亏/锁/sellGate 留痕/buyPrice 回落 token.buyPrice Q-BUY-PRICE）；硬出口（firstBlock/noBuy/slam/postFillWash/postFillRtWave/stopLoss/毕业/强平）调用与 strategy 形状；stall/burst/premise 扫描/确认/撤回合；sell-filter/sell-point-type 包装；`_premiseGateAnchorMs/_premiseEvaluateSellPath`；`_getAllHoldings` 顺序 | T4/T5；M3 卖侧真实现（sell-point-type/sell-gate-layer/factor-sell-filter/stall-sell-leg/burst-cooldown/hard-exit/classifyExitKind）；**`entry-premise` 归 `richer-strategy`（M1，S6）**；M1 core sell-debounce/debouncer | 测试：`bt_sell_path_*`（`_test_stop_loss_rules` E、`_test_sell_block_cooldown` 61、`_test_sell_debounce_leg_config` 282 C、`_test_sell_debounce_mechanisms` 109、`_test_t412_sell_switch` 12）、`bt_hard_exit_*`（first_block 30、no_buy 27、slam 20、post_fill_wash 32、post_fill_rt_wave 33、burst_cooldown 28）、`bt_premise_*`（`_test_entry_premise` I1 陈旧红按 §11.4；J/K/L 有效）；quirk `bt-quirk-buyprice-last`、`bt-quirk-round-ledger`。fixture：`bt-t6-sell-001`、`bt-t6-hards-001`、`bt-t6-premise-001`；coverage `sellPointTypes` 7 项差集=0。 |
| **M2-T7 交易账本、落库与统计（共享模块 + 权威 W/ST 接缝）** | **`richer-engine::ledger`/`token_pool`/`entities`**：PM 费用 0.005/均价/估值（Q-PM-*）/round ledger/卡账本/完成对；`executeTrade`/`_executeBuy`/`_executeSell`；Trade/TradeSignal 行（含 Q-BUY-META-FACTORS、注入 ID/executed_at）；`experiment_tokens`/`portfolio_snapshots`/`experiments` 写点（Q-SNAPSHOT-ZERO、Q-STATUS-FAILED）；`_bufferSignalUpdate/_updateSignalStatus/_updateSignalMetadata` 覆写 + Q-WB-OFF；**消费权威 W1–W3**（WriteBuffer 接缝+flush 触发）；**消费权威 ST1–ST3**（Stats 接缝 + `getTrades` 输入录制 + 写回）；完整性日志 | T1/T4；DB sink trait；Clock/IdGenerator 脚本；权威 W/ST | 测试：`bt_trade_fee_*`（§5.1.3 探针：费 0.5%/估值/余额边界）、`bt_trade_rows_*`、`bt_write_buffer_*`（权威 50 + 接缝）、`bt_stats_*`（权威 FIFO 探针/`getTrades` 页/tie）、`bt_snapshot_rows_*`、`bt_wb_off_*`；fixture：`bt-t7-fee-001`、`bt-t7-write-buffer-001`、`bt-t7-stats-001`、`bt-t7-rows-001`（**id/executed_at 逐位，不做规范化**）、`bt-quirk-pm-fee`、`bt-quirk-pm-bnb`、`bt-quirk-pm-no-mtm`、`bt-quirk-snapshot-zero`、`bt-quirk-wb-off`、`bt-quirk-stats-fifo`。 |
| **M2-T8 跑批器、闸门与 `ENGINE=rust` 切换（权威 R1–R5）** | **消费权威 R1–R5**（planner/结果解析协议/闸门/进程编排/`ENGINE=rust` 单任务入口）；不重写调度器语义；按 §1.4 退出码契约对接（回放失败 exit 0 判败靠 ERROR/无 stats；启动/锁 fail-fast exit 1）；日志锚/完整性三/版本断言/HEAD 祖先/clean/DB 无 running backtest/目标校验/frozen 编排/done-summary 协议以权威 §5 为准；M2 CLI 入口复用 R5 | 权威 R1–R5 实现；T1~T7；richer-cli/DB；git | 测试：`_test_backtest_parallel_runner`（42，权威 §5）+ `bt_runner_gates_*`（适配 M2 fail-fast 退出码 1、回放失败 0、完整性三条/横幅/收益统计锚/版本串）；fixture `bt-t8-*`（fake DB/log 目录）；182 小窗口 warm/frozen smoke。 |
| **M2-T9 端到端对拍、全量覆盖与真实 Gate（防 stub）** | 全套 fixture 录制/回放（JS 快照 + 确定性脚本；**录制器 `record-backtest.cjs`（M2-T9 已落地：`scripts/rust-parity/record-backtest.cjs`，零 DB/网络/宿主路径 + 冻结 Clock/确定性随机，`--out/--only/--check`，7 个 M2-T9 小 fixture：链序/过滤/scope key、block-clock、tick 对象与轴、主循环阶段/registration/graduation/failure/stop）**；Gate0 拒启类为 Rust-spec fixture 不录制，§11.4）；182 代表窗口（w1~w4/金狗/大窗口）warm+frozen 回放对拍 signals/trades/snapshots/stats/metrics/counters/experiments writes/log 锚；**29 pointType/7 sellPointType/119 臂/490 键 fixture 覆盖映射与差集门=0**（§6.3）；quirk 清单全过；性能 benchmark；divergence 登记；**最终 Gate 必须真实 M1-T4 + M3 + M5 共享模块端到端，oracle stub 结果不得计入 Gate** | T1~T8；**M1-T4 就绪**；**M3 就绪**；**M5 共享模块就绪**（§9.2） | 验收见 §11；大 fixture `fixture-index.json`（sha256+182 路径）；输出 `docs/rust-migration/specs/richer-backtest/coverage-matrix.json` 与对拍报告；Gate 2 审批材料。**任何 oracle stub 运行的端到端结果仅作开发自测，不得作为 Gate 证据**。**M2-T9 交付锚（2026-12-25，feat/m2-t9-oracle）**：小 fixture 7 个（`rust/fixtures/backtest/M2-T9/{*.json,index.json}`，已登记 parent `fixture-index.json`）、重放测试 `rust/crates/richer-backtest/tests/m2_t9_fixtures.rs`（10 测试零 DB/网络，全部通过；含 +1000ms 篡改精确比较反证）、覆盖/差集检查 `scripts/rust-parity/check-m2-coverage.cjs` → `docs/rust-migration/gates/m2-coverage-report.json`（诚实状态 `INCOMPLETE_DIFF`：M2-T9 独立覆盖 0/0/0/0、差集 29/7/119/490；M1/M3/M5 真 fixture 间接覆盖 29/7/119/490、union diff=0；既有 M2-T2/T3/T4 7 个 fixture 缺 `clockScript`/`idScript` 列 schemaGaps；报告 `m5.consistency.indexCount` 以当前 main engine index 重算对账并加 Rust 测试）。**QA N1–N7 修复（2026-12-25，feat/m2-t9-oracle）**：N1 重跑覆盖报告（indexCount=当前 main 207）并测试对账；N2 数值比较收紧为精确相等（整数/epoch ms/时间字段零容差）+ 1000ms 篡改应拒绝反证；N3 录制器未知无参 Date 站点 fail-fast、random/UUID fail-fast、`idScript={}` Rust 断言；N4 未知 `--only` 非零报错；N5 内部 status/BlockClock raw/idScript 差异列入 fixture notes + 报告 `knownDifferences` + 本锚留痕（**待 Lead 登记 divergence，不自行改生产**）；N6 §7.3 明确轻量 schema + `schemaGaps` 扩展必填键 + `compare.cjs` backtest 支持标注待后续（后续已落地 `--module backtest`，见 §7.3；不构成完整 M2-T9 Gate）；N7 `blockIntervalMsRaw`/`tsRegressions`/`idScript` 比较与 stop 每 case 独立 `clockScript`。**未完成缺口**：29/7/119/490 的 M2 backtest 独立 fixture（`bt-pt-*`/`bt-spt-*`/`bt-arm-*`/`bt-key-*`）、182 代表窗口 warm/frozen 大窗录制、真实 M1-T4/M3/M5 端到端 Gate、真实 `PortfolioManager`/`TradeSignal` UUID 站点录制。 |

> **M2-T9 已知内部字段差异（留痕；待 Lead 裁定/登记 divergence，未自行改生产）**：① 回放结束后 JS `engine._status` 保持 `running`（`start()` 置 RUNNING，`_runMainLoop` finally 只写 DB completed/failed），Rust `ReplayEngine.status` 置为 `completed/failed` → `getStats().engine.status` 可观测差异；DB `experimentsWrites` payload 与日志锚逐位一致，三 mainloop fixtures 不比较该内部字段并在 `expected.notes` 注明。② `BlockClock.blockIntervalMs`：JS 保留 raw 类型（数字字符串 `'250'` 保留 string），Rust `from_value` 经 ToNumber 存 f64；数值/告警文案一致，fixture 记录 numeric+raw，Rust 断言 numeric 与 raw-string 数值强转一致，raw 类型保留不宣称。③ `idScript={}`：本批未触发 random/UUID 路径（录制器 fail-fast 防静默丢失），完整 IdKind 站点录制为后续缺口。上述三项已写入 `docs/rust-migration/gates/m2-coverage-report.json` 的 `knownDifferences`/`knownGaps`。

> **M2-T9 独立覆盖 fixtures（2026-12-25，feat/m2-t9-coverage-fixtures；交付锚附录/现状与缺口）**：`scripts/rust-parity/record-backtest.cjs`（+ `record-backtest-coverage.cjs`）新增 158 个 M2-T9 独立 fixtures（M2-T9 合计 165：原 7 基础 + 29 `bt-pt-*` + 8 `bt-spt-*` + 119 `bt-arm-*` + 2 `bt-key-*`），全部真实 JS oracle 录制（零手算）并经 `rust/crates/richer-backtest/tests/m2_t9_fixtures.rs` 16 项测试重放（全部通过）：<br>
> · `bt-pt-<id>-001`（29）：真实 JS `classifyPointType` + `resolveGateActivation`/`gateUsage`（truth 集重执行并逐值对拍，171 命中/未命中用例）；Rust 走 M2 回测买路径同一分类器 `richer_strategy::classify_point_type` + M3 gate_layer activation/usage。<br>
> · `bt-spt-<id>-001`（7）+ `bt-spt-active-fallback-001`：真实 JS `classifySellPointType`/policy override/`judgeSellGateLayer` oracle；Rust 既跑纯分类/策略覆盖与脏配置 throw 文案对拍，也驱动真实 M2 `ReplayEngine` + `BacktestRuntime` 买入→卖出路径断言 sell 信号 `metadata.sellPointType`/`sellGateLayer`（7 类型各一个运行时场景，非 blocked，卖出成交）。<br>
> · `bt-arm-<code>-001`（119）：每臂 hit（激活∧命中∧blocked）+ inactive（FP 被 policy 裁剪、无门行、放行）两 case，由真实 JS `evaluateFactorPreBuy`（assessed 包装）+ `decideGateLayer`/`buildGateLayerSection` 录制；Rust 走 M2 门层接缝 `evaluate_gate_layer_pure` + `FactorChecksGateKernel` + 真实 `BuyPointCheckService`（prebuilt 路径）+ `FactorChecksPreBuyJudge`，逐位对拍五段/`gateLayer`/门行三元组/`metaUpdate`/activation/usage 并断言被裁剪门（AF/作弊/TPA/BP）零调用。<br>
> · `bt-key-full-490-001`/`bt-key-types-001`：真实 JS `FactorBuilder.buildFactorValuesForTimeSeries` 录制全 490 FA 键（+2 shadow=492 条有序项）；Rust 构造 `richer_fa::FactorMap` 走 M2 适配链 `adapter_for_frame` → `factor_results_to_jsval` → `build_factor_values_for_time_series`，断言有序键集/逐键值类型/490 键集 sha `07d95b…5039`。<br>
> 覆盖门 `check-m2-coverage.cjs` 现报告 M2-T9 独立覆盖 29/7/119/490（差集 0）且 `pass/coverageComplete=true`，但 `complete/fullGateComplete=false`、`fullGateStatus=INCOMPLETE`、`status=COVERAGE_PASS_FULL_T9_INCOMPLETE`（诚实留档剩余缺口见 §10 T9 上方已列与 §11.4：<br>
> **仍缺**：182 代表窗口 warm/frozen 大窗录制与全输出对拍；每臂/每类型完整 `ReplayEngine` tick→snapshot 重放（`bt-pt` 为分类器阶段、`bt-arm` 为门层 prebuilt-snapshot 接缝，非整引擎）；真实 M1-T4+M3+M5 端到端 Gate；`IdKind/idScript` 全站点录制（`compare.cjs --module backtest` 输出对拍扩展已落地，见 §7.3；仍缺 182 大窗/整引擎 Gate 对拍）；带脚本 id/clock 的行级 T5/T6/T7 场景 fixtures（除 `bt-spt` 运行时元数据场景外）。<br>
> 覆盖口径：`m2T9Independent` 仅计 M2-T9 slice fixtures（`kindBreakdown` 29/8/119/2/7）；M1/M3/M5 间接覆盖分区保留但不冒充；`m2-coverage-report.json` 同步重生成（m5 indexCount=207 对账、`kindBreakdown`/`scope`/`remainingFullGateGaps` 入报告）。

> **M2-T5/T6/T7 行级场景 fixtures（2026-12-25，分支 feat/m2-t5t7-row-fixtures；独立新 slice `M2-T5T7-rows`，不并入 M2-T9 计数）**：`scripts/rust-parity/record-backtest-rows.cjs` 从真实 JS 录制 9 个**独立行级完整场景**（`rust/fixtures/backtest/M2-T5T7-rows/`，含自身 `index.json`；父 `fixture-index.json` 追加 9 条 `slice=M2-T5T7-rows`/`status=pending-pm-registration`）。JS oracle = 真实 `BacktestEngine.start()`→`_runMainLoop`（真实 PortfolioManager/TokenPool/StrategyEngine/BacktestWriteBuffer/ExperimentStatsService；DB client 为内存桩；FA 因子表由 `input.factors` 注入——同 Rust `LoopFa` 接缝，非 M1-T4 真实 FA 回放）；录制进程全局 patch 无参 Date/Date.now（调用栈映射到 ClockSite，冻结值 `2026-12-24T08:37:40.316Z`）与 uuid.v4/Math.random（映射到 IdKind），记录 `clockScript`/`idScript`（含 PM/PortfolioTracker 内部站点/随机后缀；未映射站点 fail-fast）。Rust 侧 `rust/crates/richer-backtest/tests/m2_t5_t7_row_fixtures.rs` 用 `ScriptedClock`/`ScriptedIdGenerator` 重放 `ReplayEngine + BacktestRuntime`，逐行对拍 `strategy_signals` 插入行 + signalUpdates、`trades`、`portfolio_snapshots`、`experiment_tokens` 插入行 + token status 更新（updated_at 脚本化）、`experimentsWrites`（running/completed/stats）、9 键 stats+calculatedAt、metrics（非浮点精确；整数/时间精确；浮点容差 ≤1e-9；缺失≠null；signalUpdates 按 id 稳定排序）。<br>
> 场景矩阵（9）：**T5（3）** `bt-t5-row-buy-force-sell-001`（买触发→成交→结束强平全行）/ `bt-t5-row-buy-fail-insufficient-balance-001`（余额 0.05<tradeAmount 0.1→买信号落库+执行失败 update，无 trade，stats 全 0）/ `bt-t5-row-buy-debounce-fire-001`（买去抖 burst lastTouch+200ms fireTs 行级时间）；**T6（4）** `bt-t6-row-sell-bypass-001`（立即卖+`sellDebounce.mode=bypass`）/ `bt-t6-row-sell-window-001`（确认窗三键+waitMs/ticks 留痕）/ `bt-t6-row-stop-loss-001`（引擎级价格止损硬出口，无去抖段）/ `bt-t6-row-sell-gate-layer-001`（真实 factorSellFilter→`metadata.sellPointType`+`sellGateLayer`（7 门行/汇总）+ `sellDebounce`）；**T7（2）** `bt-t7-row-fee-cards-partial-sell-001`（cards 4 buy+cards 2 冷却 10s 部分卖→全清，cardTrade/sellPercentage/冷却/多腿部分卖；唯一快照在 T0 交易前 `total_value=100`，本身不体现手续费——手续费经 T7-2 第二快照 `100.04775 = 100 + 0.05 − 0.00225` 覆盖；round/completedPairs 仅内存态无落库行）/ `bt-t7-row-stats-multi-token-001`（两票盈+100%/亏−50%、两个 30s 快照桶、9 键 stats 含 calculatedAt）。<br>
> 本次暴露并修复的 Rust parity bug（均有上述 fixtures 行级证据）：① `richer_engine::abstract::lifecycle::build_factor_values_for_time_series` 原仅透传入参（稀疏 factor map 只有 6 键），JS 实为显式 410 键快照模板（47 direct 缺省省略 + 356 `?? null` + 6 `?? 0` + 1 `?? 1`；JS 源码共 413 条字面量赋值，3 个重复 target 键合并后 410 unique；+ collectionPrice/launchPrice→firstPrice 别名 + 其余键按插入序追加）；已按 JS 源码逐键补齐并保持全 490 键 map 输出与既有 `bt-key-*`/M5 fixture 一致。② `backtest_runtime::force_sell_one` 原把 trend factors 各键平铺进 `metadata`（缺 `trendFactors` 嵌套键），已修为 `metadata.trendFactors = ...`（对齐 JS `...signal.factors`）。<br>
> 诚实边界（未覆盖，不计完成）：FA 为注入因子表（非真实 M1-T4 FA 过程）；买侧 unified v2 门层五段运行时行级场景未纳入（仍由 `bt-arm-*` 门层接缝 + `m2_t5_buy_path.rs` U1 覆盖；最终真实 M1/M3/M5 端到端 Gate 未做）；毕业/前提/burst/强平失败等子场景未纳入本批；`writeBufferEnabled=false` 直写行级场景未纳入；PM/Tracker 内部 clock 站点在 clockScript 中诚实记录但 Rust 侧不消费（测试 allow-unconsumed），`RandomSuffix`/`SnapshotSuffix` 仅记录不要求消费（Signal/Trade 必须消费完）；Rust 侧用测试内 `RowSink` 包装 `BufferedReplaySink` 捕获 experiments status/stats 写（生产 sink 字段 moved 后不可读，未改生产 API）。`docs/rust-migration/gates/m2-coverage-report.json` 未修改（`fullGateStatus=INCOMPLETE`、count 172/m2T9Count 165 保持原状；新 slice 9 个 fixture 只在 fixture-index 登记，若重跑 `check-m2-coverage.cjs` 会把 all-M2 count 变为 181 而 M2-T9 仍 165）；182 大窗 warm/frozen、每臂/类型完整 ReplayEngine tick 重放、真实 M1-T4/M3/M5 端到端 Gate 仍未完成。<br>

> 实施顺序与并行策略见 §9.2：Wave1 T1→T2→T3→T4（可与 M1-T4 适配并行），Wave2 T7 与 T5/T6（M3 trait 先行、M3 就绪后切真实现），Wave3 T8（权威 R）→ T9（真实 M1-T4/M3/M5 Gate）。T2/T7/T8 的 S*/W*/ST*/R* 切片定义只在权威配套 spec §6，不再重复。

---

## 11. 验收清单（QA / Lead）

### 11.1 通用门槛（每片）

1. 该片覆盖全部分支/边界/错误文案有 fixture；JS 单测按 §11.2 的角色分类（行为 oracle / 权威拥有 / 仅参考），**legacy 停用链测试不得当行为 oracle**；基线陈旧红按 §11.4 登记。
2. **严格确定性对拍（B2/B3）**：非浮点逐位（bool/string/null/键集/数组顺序/门三元组/错误文案/信号与交易 id、created_at、executed_at、snapshot_time、experiments 写回时间、stats.calculatedAt）；浮点按 M1 comparator（fixture 声明；1e-9 默认）；Decimal 现金/持仓/费用/金额字符串精确；缺失≠null；行序按业务键/录制序一致。**禁止用「事后忽略 id/executed_at 等字段」的规范化通过验收**；未注入 Clock/Id 的 fixture 不得标 exact。
3. 零真实 DB/网络/随机/墙钟单测（DB/fs/Clock/IdGenerator/roster/TPA trait 注入）；`cargo test --workspace` 零失败；静态扫描（§7.2 A）：`richer-backtest` 除生产适配器外无 `SystemTime::now`/`Uuid::new_v4`/`rand`/`Math.random`。
4. 回放决策/虚拟时间只读 tick 时钟（`tickTs/tickNow/fireTs/vt`）；`Clock` 仅产墙钟派生字段；BlockClock/去抖/确认窗/冷却/as-of 均无系统钟影响。
5. **quirk 必测（B4）**：§3.8 清单每项至少一 fixture 断言缺陷行为本身通过；未获 Lead 批准的 divergence 不得改变任何 quirk；`divergence.json` 登记（若有）+ 双行为 fixture。
6. **Gate 0 fail-fast（B1）**：§2.7 正例/反例/零调用断言全过（共享 `eng-gate0-*` + M2-only `bt-t1-gate0-*`，§2.7 D）；`BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` 文案/聚合/顺序/退出码（exit 1）逐位；允许路径零 PreBuy/Narrative/GMGN/Jev/SameName/sniper/AVE 调用；无 stub、无静默全拒/零信号。
7. **覆盖差集门（B7）**：所有 fixture 带 `coverage`；CI 对 `pointtype-arm-matrix.json` + 注册表全集（29 pt/7 spt/119 臂/490 键）执行差集 `missing == 0`，且每映射 fixtureId 存在并运行通过；产出 `coverage-matrix.json`。
8. **观测字段分离（B3）**：`replayYield.yields/maxGapMs`、`durationMs`、`_perf`、日志时间戳、flush `durationMs`、MEM-MISS-DEBUG 次数等仅作 `observation` 范围/不变式断言，不进 exact expect；决策中性由专门测试（replay-yield）锁。
9. **无 stub 最终 Gate（B7）**：T9 最终 Gate 的端到端对拍必须链接**真实 M1-T4 FA + M3 analysis/gate + M5 共享模块**；任何 oracle stub 运行的端到端结果只能作为开发自测，不得计入 Gate 证据/验收报告。
10. 版本闸门（红线 15）：跑批前打印并断言 PT/FP/主包/模块版本；日志横幅与 fixture `versions` 一致。

### 11.2 JS oracle 单测清单（按角色分类；基线实测见 §1.3）

**A. 行为 oracle（BacktestEngine 回测侧/机制，Rust 必须对拍）**：
`_test_backtest_block_clock`、`_test_backtest_case_channel`、`_test_backtest_chain_order`、`_test_backtest_dust_tick_gate`、`_test_backtest_fa_prune`、`_test_backtest_load_fast`（A–D + 接缝；E → fail-fast/零调用）、`_test_backtest_load_pool`、`_test_backtest_mem_pullticks`、`_test_backtest_perf_probe`（observation 语义）、`_test_backtest_platform_parallel`、`_test_backtest_preload_overlap`（仅 ticks/graduation/TPA 分支）、`_test_backtest_quote_token_passthrough`、`_test_backtest_skip_normal_signal`、`_test_backtest_tick_build_skip`、`_test_backtest_tpa_tick_time`、`_test_backtest_trigger_factor_subset`、`_test_backtest_window_token_universe`、`_test_fa_backtest_speedups`、`_test_replay_yield`（语义/观测）、`_test_stop_loss_rules`（E/F 回测）、`_test_sell_block_cooldown`、`_test_sell_debounce_leg_config`、`_test_sell_debounce_mechanisms`、`_test_first_block_exit`、`_test_mm_no_buy_exit`、`_test_early_slam_exit`、`_test_post_fill_wash_exit`、`_test_post_fill_rt_wave_exit`、`_test_burst_cooldown_exit`、`_test_t412_sell_switch`、`_test_fp_retry_gate`、`_test_signal_gate_engine`（允许路径）、`_test_buy_signal_throttle`、`_test_tick_debouncer`、`_test_card_position_mechanisms`、`_test_entry_premise`（J/K/L 有效；I1 陈旧红）、`_test_act_front_gate`、`_test_buy_phase_routing`、`_test_early_replay_index`（仅 E 相关允许路径；索引本体属 legacy 参考）。
**基线陈旧红（登记）**：`_test_backtest_keyset_paging`（stub 缺 `_fetchHeadTickId`，用权威 tick_cache R 段替代）、`_test_backtest_token_filter` D7/F8（导出 regex 过期，行为断言通过）、`_test_entry_premise` I1（`factorCheckArmActivate` 主包锁过期）。

**B. 权威配套 spec 拥有（本文件只引用，oracle/验收归权威 §1/§7）**：
`_test_backtest_tick_cache`（S1–S4）、`_test_backtest_write_buffer_async`（W1–W3）、`_test_experiment_stats_fifo`、`_test_token_returns_fifo`、`_test_round_pnl`、`_test_experiment_hourly_stats`、`_test_backtest_parallel_runner`（R1–R5）。权威 §1.3 的基线红/陈旧项（serial 脚本 rhythm 断言、EXPECT_FP 缺省等）以权威为准。

**C. 仅参考 / 不作行为 oracle（legacy/停用或 M5/live）**：
`_test_backtest_narrative_gate`（fail-fast/配置解析参考）、`_test_backtest_trigger_leg`（同上）、`_test_backtest_preload_overlap` 的 narrative/AVE/sniper 分支、`_test_permanent_block_cache`（仅 JS 参考；Rust 无运行时）、`_test_holdings_replay_precision`（实为 live `_loadHoldings`，仅 PM Decimal 参考）、`_test_backtest_narrative_gate` 等 legacy 服务行为不得要求 Rust 复现。

### 11.3 全量类型/门臂/因子键的覆盖映射与差集门（B7，可机检）

1. **测试包生成（不依赖主包现状）**：对 29 pointType 从注册表取每类型 `condition`/policy，生成独立最小合法测试策略包：绑定腿 `{id:`bt_<type>`, priority:递增, buyPhase:'first', pointType:<type>, condition:<注册表原文>, signalGate:前缀默认}`（唯一 id/priority；缺省 `active:false` 类型不改注册表，仅在 fixture config.pointTypes.active[id]=true 激活）；每类型至少 1 正 1 负（判据命中/不命中）fixture `bt-pt-<id>-*`；另含「全表 disabled 专属腿过滤」「全带 pointType 全停用 throw 精确条件」（Q-PT-ALL-DISABLED）。
2. **7 sellPointType**：`config.sellPointTypes.active` 全 true；逐类型 `bt-spt-<id>-*` 验证 `sellPointType`/`sellGateLayer`/门行及 policy 维度（famousHold/smartHold/machineHold/recoveryHold/stallQuietHold/activityHold/spikeExempt）；覆盖 `*` 与类型专属 policy 合并/脏覆盖 throw/停用回落；分类判据依赖 FA 键由 FA fixture 提供。
3. **119 门臂**：`bt-arm-<code>-*`（命中侧 + 未激活/跳过侧）通过 **unified v2 统一门层**（旧四挂点/旧链不实现，S1）注入 policy 与因子表，断言 `metadata.gateLayer` 五段/门行三元组（`hit/activated/blocked`；`pass===!gates.some(blocked)`）与执行状态；M3 拥有臂判据 fixture，M2 登记 coverage 并负责引擎接缝/落痕；差集对 `pointtype-arm-matrix.json`+注册表（119 含 8 policyMissing）。
4. **490 键**：以 M1 验收的 490 键清单/哈希（`07d95b…`）为全集；每键至少 1 FA fixture（M1-T4 拥有）+ M2 `coverage.factorKeys[key]` 引用（引用键经 `bt-pt-*`/`bt-arm-*`/`bt-key-*` 测试，fire 因子表与 `trendFactors` 白名单逐键一致，子集路径 `Object.is`）。
5. **差集脚本**：读 `coverage-matrix.json`（`coverage.pointTypes/sellPointTypes/gateArms/factorKeys`）+ 注册表/矩阵全集 → `missing` 必须空；每 fixture 必须 `expectMode:"exact"`、有 `clockScript`/`idScript`、运行通过；`coverage-matrix.json` 提交到 `docs/rust-migration/specs/richer-backtest/` 或 gate 目录供 QA 复跑。
6. **覆盖项同时包含**：§3.8 全部 quirk；§2.7 fail-fast 正反例；§2.3 开关/默认；§7.2 B 并发/失败协议；31+ 行为 oracle 映射。

### 11.4 回测专项验收（切换门槛；B1/B2/B3/B4/B5/B6/B7）

- **Gate 0 fail-fast 验收**：§2.7 A 表每行至少正例 + 反例；fixture 统一共享 `eng-gate0-*`（M2-T3 交付；M5 §13.3.4/§16.2 验收）+ M2-only 扩展 `bt-t1-gate0-*`（`bt-t1-gate0-failfast-*`/`bt-t1-gate0-notrigger-*`；§2.7 D 映射，无 `bt-t5-failfast-*`）；聚合/顺序/文案/`code`/exit 1；允许路径零调用监视器；旧 legacy 测试不参与 oracle。**Gate0 拒启类 fixture 为 Rust-spec fixture**：JS 基线对 `narrativePrefetchCondition` 允许且忽略、对实验级默认关服务 `enabled:true` 零接线忽略、对非 `"v2"` 三模块走旧链/旧挂点——均不抛 Startup fail-fast，故 JS 仅作配置解析/零调用参考、**不录制 `startup_fail_fast`**（§7.3）；JS 可录的 exact 回放类 fixture 照旧录制。
- **确定性验收**：所有 exact fixture 的 `clockScript`/`idScript` 消费数精确、输出逐位；`windowCreateTrace`/`graduationTrace`/`promiseAllFailureWinner`/`settleScript` 复现完成序/失败赢家；`statsTradesPages` 真实查询输入录制；无字段事后忽略。JS 可录回放类 fixture 由录制器 `record-backtest.cjs`（**M2-T9 已落地，小 fixture 录制完成；大窗待后续**）重放产出；Gate0 拒启类不由该录制器产出（见上条）。
- **输出/metadata 事实（B5 + R1/R2/R4）**：trades.metadata 含 `factors`；回放内部 failed 不写 `stopped_at`（启动失败 failed 写 `{status,stopped_at}`，B4）；持仓无 `averagePurchasePrice`、`buyPrice` 回落 `token.buyPrice`；snapshot metadata 三键 `"0"`；PM 新仓 `blockchain:'bnb'`；**blocked 卖过滤拦截行 metadata 仅 8 必选+3 可选段（无 buyPrice/holdDuration/sellPercentage/cardTrade/sellDebounce）**；**回测信号 metadata 无 `executed_at`（覆写不写）**；**WriteBuffer 无条件 `new BacktestWriteBuffer(supabase, logger)` 无 opts、无 dbWrite*/signalUpdateConcurrency 配置键**；`writeBufferEnabled=false` 更新丢失 quirk；`_getAllHoldings` 插入序。全部有 fixture/探针断言。
- **退出码（B6）**：启动/初始化/锁拒绝 fail-fast exit 1；回放内部失败 status=failed、ERROR 日志、无 `收益统计已写入`、自然 exit **0**（main.js 路径）；成功 exit 0；runner 判败按 ERROR/无 stats 行。
- **quirk 验收**：§3.8 清单逐 ID 通过；任何 divergence 有 Lead 批准 + 双行为 fixture；未批准即 fail。
- **覆盖验收**：§11.3 差集=0；`coverage-matrix.json` 可复跑；29/7/119/490 逐项有 fixture 映射。**2026-12-25 现状（feat/m2-t9-coverage-fixtures）**：M2-T9 独立 fixtures 已把四个维度差集收到 0（`bt-pt-*` 29 / `bt-spt-*` 7+1 / `bt-arm-*` 119 / `bt-key-*` 2，均经 `m2_t9_fixtures.rs` 实际重放并通过）；但本项验收仍 **INCOMPLETE**——`coverage-matrix.json` 尚未单独落盘（映射见 `m2-coverage-report.json` 的 `backtestCoverage.m2T9Independent.coverage`），182 大窗、每臂完整 ReplayEngine tick 重放、真实 M1-T4/M3/M5 端到端 Gate 未做（详见 §10 T9 交付锚与报告 `remainingFullGateGaps`）。
- **M1-T4 / M3 / M5 就绪门（§9.2）**：最终端到端 Gate 必须用真实实现；检查 crate 依赖图/构建产物（非 stub 特征）；oracle stub 运行记录不得出现在 Gate 报告。
- **小窗端到端**：合成/录制 1~2 token tick 流（多轮买卖、毕业、断流、premise、burst、normal、门拒/过、fpRetry、卡牌、stop）JS vs Rust 全输出逐位对拍（含 id/executed_at/时间字段）。
- **182 大窗对拍**：代表窗口（w1~w4/金狗子集）warm 预热 + frozen 只读：装载行/序/tokenMeta/graduation/blockClock stats ERROR 0/sidecar 一致；signals（token/leg/created_at/pointType/gateLayer/execution_status/id）、trades（方向/金额/价格/元数据/created_at/executed_at 由注入脚本逐位或录制对应）、snapshots（按虚拟桶全等）、experiments.stats 全等、experiments 写回 payload、metrics/counters 全等；完整性三条全 0、`收益统计已写入`、横幅 EXPECT_PT/EXPECT_PACK；warm/frozen 两模式一致（除 source 日志/耗时 observation）；统计 read 页录制实现真实查询。
- **性能基准**：同机同窗口 wall/memory 对比；目标口径见 §12（待 Lead 定）。
- **切换开关**：JS 只读 oracle 保留；回滚路径（原 commit/exp id）可执行；`run-backtests-parallel`/serial 在 Rust 引擎（权威 R5 `ENGINE=rust`）跑通一轮 warm→frozen 多臂；`--force` 重跑语义按 §12 裁定后锁定。
- **记录**：`fixture-index.json`（大 fixture sha256+182 路径）、`coverage-matrix.json`、对拍报告、`divergence.json`、基线红登记、Gate 2 审批材料。

---

## 12. 裁定记录与 OPEN-QUESTIONS

### 12.1 已闭合裁定（Lead 已决，不再作为 OQ）

| # | 事项 | 裁定（本 spec 落地处） |
|---|---|---|
| C1 | legacy preBuy / 叙事直调 / 叙事触发 / 叙事预触发 / GMGN 旧条件 / narrative 预载 | **不迁 + 启动 fail-fast**（§2.7；判定键 **七字段**（buy+sell 腿含 `narrativePrefetchCondition`）/配置/文案/code/exit 1/允许默认投影；纯跳过 metadata `reason='跳过购买前检查'`）；旧测试仅参考 |
| C2 | Jev v1 / 非 `"v2"` 门模块 / unified v2 门层 | **不迁 + fail-fast**（`modules.{cheatCheck,actFrontGate,buyPointCheck}` 在场且非严格 `'v2'` 先于 `resolveModules`，无论 `signalGateReal`）；**仅迁 unified v2 门层（S1）**：U1（任一三键在场→三键严格 `"v2"`+`factorCheck` 键在场）走统一门层；U2（三键全缺但有 `factorCheck`/signalGate 买腿）fail-fast；U3（三键全缺 ∧ 无 `factorCheck` ∧ 无 signalGate 买腿）允许纯 `condition` 无门包；**旧四挂点 disabled 语义/旧链不实现**（§2.7 A#3/C/§6.2） |
| C3 | 确定性注入 | **强制注入 `Clock` + `IdGenerator`**（`richer-core`；§7.2 A）；id/executed_at/now 逐位；不做事后字段忽略；stats FIFO tie 逐位一致 |
| C4 | 并发顺序与失败赢家 | **录制型 fixture 协议**（§7.2 B）：`windowCreateTrace`/`graduationTrace`/`promiseAllFailureWinner`/`settleScript`；默认复刻 JS 完成序/首 settle，不改排序 |
| C5 | quirk 原则 | **默认逐位复刻含缺陷**（§7.2 C + §3.8 清单）；修复只能 `divergence.json` + Lead 批准 + 双行为 fixture |
| C6 | 输出/metadata 事实 | 按 B5 实测写死：trades.metadata 含 factors、回放内部 failed 不写 stopped_at（启动失败路径见 B4 §2.7/§5.2.5）、无 averagePurchasePrice/buyPrice 落 token.buyPrice、snapshot metadata 全 "0"、PM blockchain 'bnb'、`_getAllHoldings` 插入序（§4.3.2/§5.2/§8.1） |
| C7 | 退出码 | 启动/初始化/锁 fail-fast exit 1；回放内部失败 catch 不 rethrow → 自然 exit 0（status failed/ERROR/无 stats 判败）；改需 divergence（§1.4/§5.5） |
| C8 | 手续费/滑点/估值 | 保留 JS 原样：fee 0.005（买卖各 0.5%）、滑点 0、预检不含费/PM 检查含费、持仓按买入价估值不盯市、round ledger/stats 不含费（§5.1.3/Q-PM-FEE/Q-PM-NO-MTM） |
| C9 | `stop()` / main.js 停止差异 / `_finalStatusSet` 吞错 | 默认 parity 复刻（§4.5 Q-STOP-SNAPSHOT/Q-STATUS）；不统一改造 |
| C10 | `_wsCfg` 只读 experiment.config.fourmemeWs | 默认 parity（Q-WS-CFG） |
| C11 | `_stalledScanAfterSec` 恒 45 | 锁 45（Q-STALL-SCAN；策略数组不透传） |
| C12 | writeBufferEnabled=false 更新丢失 | 默认 parity 复刻（Q-WB-OFF），不 fail-fast、不修直写；修复需 divergence |
| C13 | 强转/NaN/缺失 quirk | 全部 parity 逐位复刻（§7.2 D/§8.2 fuzz），不 fail-loud |
| C14 | Case 两缺陷（limit1000/count=null） | 默认逐位复刻（Q-CASE-1/2）；不默认修复 |
| C15 | 「周统计」 | 权威配套 spec §4.4 已澄清：唯一周口径在 PortfolioCalculator timeframe / HourlyStats；BacktestEngine 只写 experiments.stats+portfolio_snapshots，不新增周表 |
| C16 | 权威边界与切片 | 本文件负责 BacktestEngine 自身；TickCache/WriteBuffer/Stats/Runner 归权威配套 spec；T2/T7/T8 引用 S/W/ST/R（§1 开头）；`_resolveStrategyPack`/Abstract/ledger/token_pool/entities 落 `richer-engine` 共享模块（单一实现；`richer-backtest → richer-engine` 单向；接口冻结表 §9.2 对齐 M5 §15.2；S8） |
| C17 | 全量覆盖 | 29/7/119/490 含 active:false 全量迁移；coverage schema + 差集门=0（§6.3/§11.3） |
| C18 | 最终 Gate 防 stub | 必须真实 M1-T4/M3/M5 端到端对拍；oracle stub 不得作 Gate 证据（§9.2/§11.1/§11.4） |
| C19 | full 测试重放/基线红 | 旧 legacy 测试降参考；陈旧红登记不阻塞；行为 oracle 以 §11.2 A/B 为准 |
| C20 | `narrativePrefetchCondition`（S2/S9） | **纳入 §2.7 fail-fast 第 7 字段**：`def.buyLegs` 与 `def.sellLegs` 均扫，非空即拒启（不做「回测不消费所以忽略」例外；M5 E4 同口径）；关闭 §12.2 #1（§2.7 A#1/D、§6.2、§3.8 Q-PREBUY-STRING） |
| C21 | 默认关服务显式启用（S3/S12） | **实验自有配置显式 `enabled:true` → §2.7 fail-fast**：OPB `onlineProfile` 读 `experiment.config.onlineProfile` + 实验 ws 段覆盖；服务集 `S={gmgnPreBuy, gmgnWalletStats, accountHealthCheck, gmgnEntryCheck}`（含 `gmgnWalletStats`；**`observationSignals` 按 abstract r5 Lead B3 剔除 E8，显式启用不拒启**）读实验 ws 段/根级 own 键；不读 base 合并、base 默认不触发；`corpusEnrich` base true 不拦（E10；DIV-M5-CORPUS）；`externalMarket` 不属 E7/E8 集合；关闭 §12.2 #8（§2.7 A#5/§6.2） |
| C22 | `preBuyCheckResult.reason`（S4） | **`reason = preBuyCheckResult.checkReason \|\| 'passed'`**；纯跳过路径 `preBuyCheckResult={canBuy:true, checkReason:'跳过购买前检查'}` → 落 `reason:'跳过购买前检查'`（不是 `'passed'`）；fixtures 影响：`bt-quirk-legacy-default-meta`、`eng-gate0-*`/`bt-t1-gate0-*` 正例纯路径、`bt-t5-buy-001`、`bt-quirk-buy-meta-factors` 及端到端/大窗信号 metadata（§2.7 C2/§4.2.2 step 16/§5.2.1） |
| C23 | M2/M5 差异与共享对齐（S5–S8/S10/S11） | S5：`normal` 丢弃回测保持 M2 专属 `backtest.writeNormalSignals=false` 缺省不写行，M5 live/virtual 落 blocked 行不调 `_updateSignalStatus`（**差异在 spec 内登记**：M2 §6.2/§12.1 C23 + M5 §3.7 S5；**非 `divergence.json` 条目**，N7）；S6：`entry-premise` owner=`richer-strategy`；S7：`richer-engine::factor_adapter` 唯一实现 M2 复用禁自建；S8：共享模块单一实现 `richer-engine`、`richer-backtest → richer-engine` 单向、接口冻结表 §9.2 对齐 M5 §15.2（M2-T3/T5/T6/T7 先冻结、M5-T1 填缺口；N6）；S10：M2 保留 `backtest.knownFactorShortCircuit` 检查，M5 不读 `backtest.*`；S11：`DIV-M5-CORPUS` 已登记 `divergence.json`（commit `0e15cda0`，M2 无 `corpusEnrich`） |

### 12.2 仍待 Lead/用户确认（不影响上述硬契约落地；默认按本 spec parity 执行）

1. ~~**`narrativePrefetchCondition` 是否也纳入 §2.7 fail-fast**~~ **已闭合（Lead 裁定，见 §12.1 C20 / §2.7 A#1）：纳入第 7 字段，buy+sell 腿非空即 fail-fast（M5 E4 同口径）。**
2. **Case / kinks 缺陷修复提案**：Q-CASE-1（`.limit(1000)` 无分页/order）、Q-CASE-2（count=null 静默空集）、Q-WB-OFF（更新静默丢）、Q-WS-CFG、`_stalledScanAfterSec=45` 等默认 parity；若用户/Lead 希望在某版修掉，请逐项批准 `divergence.json` 条目（提供双行为 fixture）。default 不修。
3. **`--force` 重跑叠加旧行行为**：M2 是否保持 JS 重跑同实验叠加 signals/trades（不清表；红线 1 不可默认清），或要求切换前用新实验/exp-cleanup？需定操作规范（不涉及引擎代码语义）。
4. **M1-T4 / M3 / M5 排期与共享模块接口冻结时点**：§9.2 readiness gates 与接口冻结表（对齐 M5 §15.2）已列；需 Lead 排期确认 M2 可与 M3 并行到何阶段、共享接口冻结签收时点（M2-T3/T5/T6/T7 先冻结、M5-T1 填缺口）。
5. **权威配套 spec 的跟踪项**：`tick-cache-writebuffer-stats.md` 自身 OQ（如 §2.1 hash 日期/ms 示例、EXPECT_FP 缺省 FP75 陈旧、serial rhythm 断言失效、fixture 细节等）以权威修订与 QA 复核为准；本文件只引用，不在本文件改权威。
6. **性能验收口径**：Rust 同机同窗口 wall-clock/内存/每 tick 上限、是否保留 `_perf` 字段/日志文案；需 Lead 定数值门槛（observation 字段本身不进 exact）。
7. **`_batchUpsert` 死代码**：权威 WriteBuffer 中无调用者；M2 是否一并迁移（为未来 token_position_analyses）或保留不迁？默认不迁（无行为变化），待确认。
8. ~~**允许路径忽略的默认关服务配置**~~ **已闭合（Lead 裁定，见 §12.1 C21 / §2.7 A#5）：实验自有配置显式 `enabled:true` → fail-fast（含 `gmgnWalletStats`；OPB 读 experiment.config.onlineProfile + 实验 ws 段）；base 默认不触发；`corpusEnrich` base true 不拦（DIV-M5-CORPUS）；`externalMarket` 不属 E7/E8 集合；§6.2 已同步。**
9. **`_casePlatforms` 成员 platform 为 null/undefined**：JS 可能将 undefined 放入 `_platforms`，后续 `.sort().join('+')`/`.eq('platform', undefined)` 行为未定义；默认逐位复刻/录制该边界 fixture，是否改为校验/剔除需 divergence 裁定。
10. **Case 修复后的历史兼容 / 归档跑批**：若批准 Q-CASE 修复，是否仅新实验生效、旧实验只读不可跑，以及是否需要兼容层（默认按新行为 + divergence 双模式 fixture）。
11. **JS 侧注入时钟/IDs 的录制器落地方式（N10：M2-T9 已落地小 fixture 录制器；全站点/大窗仍待续）**：`scripts/rust-parity/record-backtest.cjs`（M2-T9 交付）以冻结 Date + 调用栈映射到 ClockSite 的小 fixture 录制方式落地（仅录制工具，不影响生产）；仅用于 JS 可录的 exact 回放类 fixture，**Gate0 拒启类为 Rust-spec fixture、不由其录制**（§7.3/§11.4）；若无法精确打标，fixture 允许以「全局调用序 + 预映射表」形式给出（语义等价）。
12. **外部 `token_profiles` / TPA 缓存与 182 数据版本**：大窗对拍时 TPA 读取 `token_profiles` 的 as-of 快照/版本固定方式需排期与数据冻结策略（权威 R/大窗录制共同约定）。


---

## 附录 M2-T9 增补交付：full IdKind/idScript 站点录制 + 每 pointType/arm 完整 ReplayEngine tick→snapshot 重放（2026-12-25，分支 `feat/m2-t9-idscript-replay`）

> 范围声明：本附录记录 M2-T9 full gate 两个本地剩余缺口的**增量**闭合证据（`docs/rust-migration/gates/m2-coverage-report.json` `remainingFullGateGaps` 第 2/4 条的部分面）。**不**更改 `fullGateStatus`/`complete`/`fullGateComplete`（仍 `INCOMPLETE`/`false`），**不**改 `divergence.json`，**不**宣称 M2 Gate 或完整 T9 完成；`m2-coverage-report.json` 本次未改（建议见本附录末）。

### A1. 交付索引

| 路径 | 说明 |
|---|---|
| `scripts/rust-parity/record-backtest-idscript.cjs` | Full-site IdKind/idScript 录制器（新）：真实 JS BacktestEngine 主链 + 冻结时钟 + 全站点 Date/id 映射（未映射 fail-fast）；`--out/--only/--check`；默认输出 `rust/fixtures/backtest/M2-T9-idscript/`；父索引按规范切片序同步（`M2-T5T7-rows` 保持末位，兼容旧 `record-backtest-rows.cjs --check`） |
| `rust/fixtures/backtest/M2-T9-idscript/` | 4 个小型 ReplayEngine 行级场景 fixtures + `index.json`（slice `M2-T9-idscript`，已登记 parent `fixture-index.json`） |
| `rust/crates/richer-backtest/tests/m2_t9_idscript_fixtures.rs` | 4 测试：4 fixtures 重放逐行比对 + 全 id/关键 clock 消费断言、EngineIdsAdapter class 映射单测、index/parent 注册、4 项 tamper 反证 |
| `scripts/rust-parity/record-backtest-gate-replay.cjs` | 每 pointType/arm 完整 ReplayEngine tick→snapshot 重放录制器（新）：真实 JS BacktestEngine + 真实 point-type-router/gate-layer/BuyPointCheckService.prepareGateLayer/factor-pre-buy-check/factor-responders（因子模式）；表驱动聚合 fixture；`--out/--check`；默认输出 `rust/fixtures/backtest/M2-T9-gate-replay/` |
| `rust/fixtures/backtest/M2-T9-gate-replay/` | 2 个表驱动聚合 fixtures（29 pointType 场景 / 119 arm 枚举=109 full replay+10 dormant proof）+ `index.json`（slice `M2-T9-gate-replay`，已登记 parent）；合计 ~3.9 MB |
| `rust/crates/richer-backtest/tests/m2_t9_gate_replay_fixtures.rs` | 4 测试：29 pointType 场景 + 109 arm 场景完整 ReplayEngine 重放严格比对、119 arm 枚举/dormant 机器证明、index/parent 注册、4 项 tamper 反证 |
| `rust/crates/richer-backtest/src/{determinism.rs,backtest_io.rs}` | 生产小改动：`ScriptedClock`/`ScriptedIdGenerator` 新增 `exhausted_calls()` 记录（让 adapter 吞错不可隐藏消费失配）；`EngineIdsAdapter::engine_id` 按 class 映射 `trade→InternalTrade / rebalance→InternalRebalance / 其它→EngineFallback`（无 replay 输出行为变化，单测锁定） |

录制/校验命令（零 DB / 零外部网络）：
```bash
node scripts/rust-parity/record-backtest-idscript.cjs [--out DIR] [--only ID] [--check]
node scripts/rust-parity/record-backtest-gate-replay.cjs [--out DIR] [--check]
source "$HOME/.cargo/env" && cargo test --manifest-path rust/Cargo.toml -p richer-backtest --test m2_t9_idscript_fixtures --test m2_t9_gate_replay_fixtures --offline
```

### A2. IdKind / ClockSite 站点审计与 JS→Rust 映射

审计对象：真实 JS `BacktestEngine.start()`→`_runMainLoop` 回测主链（含 signal/trade/snapshot/gate 分支；`src/core/gmgn-api/base-api.js` 的 `crypto.randomUUID` 不在回测主链，不计）。新录制器按**直接调用帧（direct caller）**分类每个无参 Date / `Date.now()` / `Math.random()` / uuid 站点，未映射直接 throw；仅对显式列出的纯计时/观测站点（`latency-trace.js` 与 `file:line` 白名单）记入 `ObservationOnly`（`clockScript.ObservationOnly="*"`）。旧 `record-backtest-rows.cjs` 的 legacy 映射缺陷（`DetDate.now()` 返回 ISO 字符串而非 ms、`_runMainLoop` 早退吞 ObservationOnly、只记 suffix 不记完整 id）在新录制器中修正，旧 fixtures/工具保持字节兼容不动。

| JS 站点（真实调用） | JS 生成 | Rust ClockSite / IdKind 消费点 | 本次状态 |
|---|---|---|---|
| `new BacktestEngine` (`BacktestEngine.js:239`) `backtest_${Date.now()}` | 引擎 id | `ClockSite::EngineIdBootstrap`（`richer-backtest/src/engine.rs::BacktestEngine::new`）；fixture `input.engineId` | 录制 `clockScript.EngineIdBootstrap`；新 Rust 测试消费并断言 `format!("backtest_{ms}")==input.engineId`；`ReplayConfig.engine_id` 用该值 |
| `TradeSignal.js:19` uuidv4 | 信号 id | `IdKind::Signal`（`backtest_exec::build_signal_row`、abstract `uuid_v4` 等） | **完整值录制+消费断言**；4 idScript fixtures（1/2/3/4 次）与行级 `signals[].id` 逐值一致 |
| `Trade.js:31` uuidv4 | 交易 id | `IdKind::Trade`（`backtest_exec::execute_trade`） | **完整值录制+消费断言**；3 idScript fixtures（0/2/3/4 次）与行级 `trades[].id` 逐值一致 |
| `PortfolioManager.executeTrade` `trade_${Date.now()}_${random}` (`PortfolioManager.js:678`) | PM 内部交易记录 id | `IdKind::InternalTrade`（`PortfolioManager::execute_trade → ids.trade_id`；`EngineIdsAdapter::trade_id`） | **完整值录制+消费断言**（非 DB 行字段；JS 自检 `portfolio.trades[].id` 与录制值全等；Rust `remaining_ids(InternalTrade)==0` 且 `exhausted_calls()==[]`） |
| `PortfolioManager.updatePosition` `trade_${Date.now()}_${random}` (`:408`) | 同上 | `EngineIdsAdapter::engine_id("trade") → IdKind::InternalTrade`（本次小修；原误落 EngineFallback） | 回测 ReplayEngine 主链不调用 `updatePosition`（**未触发**）；适配器映射单测锁定 |
| `PortfolioManager.executeRebalance` `rebalance_${Date.now()}_${random}` (`:599`) | 再平衡 id | `EngineIdsAdapter::engine_id("rebalance") → IdKind::InternalRebalance`（本次小修） | 回测主链不调用 `executeRebalance`（**未触发**）；适配器映射单测锁定；原 `IdKind::InternalRebalance` 无生产消费者 |
| `PortfolioManager.generatePortfolioId` `portfolio_${n}_${Date.now()}` (`:1372`) | 组合 id | `IdKind::PortfolioSeq`（`PortfolioManager::create_portfolio → generate_portfolio_id → ids.portfolio_id`） | **完整值录制+消费断言**（1 次/场景；JS 自检 `portfolioId` 与录制值全等；非 DB 行字段） |
| `PortfolioTracker.generateSnapshotId` `snapshot_${Date.now()}_${random}` (`PortfolioTracker.js:420`) | 快照 id | `IdKind::SnapshotSuffix`（`PortfolioManager::create_portfolio` + `execute_trade` 两次 `get_snapshot` → `PortfolioTracker::create_snapshot → generate_snapshot_id → ids.snapshot_id`） | **完整值录制+消费断言**（idScript 1/5/7/9 次；JS 自检 tracker `snapshots[].id` 与录制值全等；非 DB 行字段） |
| `AbstractTradingEngine` fallback `engine_${Date.now()}_${random}` (`AbstractTradingEngine.js:65`) | 引擎 fallback id | `IdKind::EngineFallback`（abstract lifecycle `ports.ids.engine_id("engine",…)`） | **BacktestEngine 传显式 id 不触发**（未触发，如实留档）；录制器支持该站点映射 |
| `Math.random` generic suffix | — | `IdKind::RandomSuffix`（Rust 生产仅 `SystemIdGenerator` 使用，replay 无消费者） | 新录制器不再产出只含 suffix 的 `RandomSuffix`（改为上述各站点完整值）；旧 M2-T5T7-rows legacy fixtures 保留 suffix 语义不动 |
| 无参 Date 观测/计时（BacktestEngine 计时、latency-trace、FA keys 加载、PreBuy legacy、WriteBuffer 诊断、PortfolioCalculator、BuyPointCheckService/CheatCheckService latency `_now`） | — | `ClockSite::ObservationOnly`（`ScriptedClock` 通配） | 直接调用帧显式白名单；未在白名单则 fail-fast |
| `PortfolioManager` 其它 `Date.now()`（`PmInitNow/PmTradeTimestamp/PmInternalTradeSuffix/PmInternalRebalanceSuffix/PmRecordTradeFallback/PmPortfolioLastUpdated/PmPositionLastUpdated/PmInternalNow`）与 `PortfolioTracker`（`TrackerSnapshotTime/TrackerSnapshotIdTime`） | 观测/内部时间 | Rust `BacktestRuntime` 把 PM/Tracker 时钟接 `ObservationOnly` 通配，不逐站点消费 | **映射缺口（留档）**：clockScript 录制这些具体站点，Rust 测试将它们在 allow-unconsumed 列表中明示；产物时间戳（信号/交易/统计/状态）由虚拟 tick/关键站点决定并精确比对 |
| `TokenPool`（`TokenPoolCreatedAtFallback/TokenPoolBuyTimeFallback/TokenPoolSoldAt`） | TokenPool 内部时间 | Rust replay `SiteClockAdapter` 消费同名站点，但 JS `markAsBought` 单方法内两次 `Date.now()`（`:256/:259`）Rust 仅消耗一次 | **映射缺口（留档）**：clockScript 完整录制；新 Rust 测试 allow-unconsumed 明示（不让计数差异误报） |

关键输出时钟站点（`ExperimentStatusStartedAt/StoppedAt/UpdatedAt`、`StatsCalculatedAt`、`TokenStatusUpdatedAt`、`TradeExecutedAt`、`EngineIdBootstrap`）在新测试中**必须耗尽并断言无 `exhausted_calls`**。

### A3. Full IdKind/idScript 4 场景 fixtures

| fixtureId | 场景 | idScript 覆盖（完整值） |
|---|---|---|
| `bt-idscript-buy-sell-001` | buy → 成交 → 收盘强平 sell | Signal×2, Trade×2, InternalTrade×2, PortfolioSeq×1, SnapshotSuffix×5 |
| `bt-idscript-cards-partial-001` | cards=4 买 + sell 2 卡冷却后清仓 | Signal×3, Trade×3, InternalTrade×3, PortfolioSeq×1, SnapshotSuffix×7 |
| `bt-idscript-buy-fail-001` | 余额不足买失败（0 成交） | Signal×1, PortfolioSeq×1, SnapshotSuffix×1（Trade/InternalTrade 队列缺席，如实覆盖「无交易」形状） |
| `bt-idscript-multi-token-001` | 双 token 交错买卖 + 30s 快照桶 | Signal×4, Trade×4, InternalTrade×4, PortfolioSeq×1, SnapshotSuffix×9 |

`record-backtest-idscript.cjs` 在录制时自检：env 记录的 `PortfolioSeq/SnapshotSuffix/InternalTrade` 必须与实际 JS `PortfolioManager.portfolios`、`tracker.snapshots`、`portfolio.trades[].id` 全等；Rust `m2_t9_idscript_fixtures.rs` 逐行比对 signals/signalUpdates/trades/snapshots/tokenRows/tokenStatusUpdates/experimentsWrites/experimentStats/metrics/outcomeCompleted，并断言所有 scripted IdKind 队列耗尽、无 generator exhaustion、关键 clock 消费、Signal/Trade idScript 与行 id 顺序一致。

### A4. 每 pointType/arm 完整 ReplayEngine tick→snapshot 重放

**方法**：`record-backtest-gate-replay.cjs` 用真实 JS `BacktestEngine.start()/_runMainLoop`（`backtest.signalGateReal=true`, `writeNormalSignals=true`, 全因子代 `modules={factorCheck/cheatCheck/actFrontGate/buyPointCheck/pointType:'v2'}`）+ 真实 `classifyPointType`/`evaluateGateLayer`/`BuyPointCheckService.prepareGateLayer`（真实 `memPullTicksFromIndex`→`buildBuyPointSnapshot` tick→snapshot）/真实 `factor-pre-buy-check`（FP183）/真实 `factor-responders`（CF1/AF3/BPF3，因子模式）。FA 因子表为注入接缝（与 Rust `LoopFa` 同形，**非真实 M1-T4 FA 过程**，诚实边界）。每场景 `signalDebounceMs=300000, signalDebounceMaxWaitMs=0` 使买腿在所有 tick 之后统一触发（快照锚窗含全量 ticks）；`initialBalance=0.001` 阻止成交/强平，输出恰为 1 条最终 BUY signal 行（完整 metadata：pointType/factorCheck/actFrontGate/cheatCheck/buyPoint/tpaGate/gateLayer/execution/tradeResult/trendFactors）。`normal` 走 JS 既有早退（pointType metadata 仅 normal，无 gateLayer）。5 个读快照的 arm（`fam_holding`/`launch_bundle_dom`/`prior_buyers_gone`/`high_hold_holder_shrink`/`dust_padded_crowd`）使用专门构造的 tick 序列通过真实 snapshot builder 命中；其余 arm 用注入 fire 因子表 + 7 tick 基础序列。

**表驱动聚合 fixtures（2 文件）**：

| fixtureId | 内容 | 规模 |
|---|---|---|
| `bt-t9r-pointtype-replay-001` | 29 个 pointType 场景（含全部 `active:false` 类型，经实验级 `pointTypes.active` 仅激活目标类型 + normal；因子取 M3 `classify_point_truth` 命中赋值） | 29 scenarios；29/29 经完整 ReplayEngine tick→snapshot→signal；coverage.pointTypes 全 29 |
| `bt-t9r-arm-replay-001` | 119 arm 逐项枚举：**109 个 full-replay 场景**（每个在真实 gateLayer/factorCheck 行 `hit=true, blocked=true, activated=true`）+ **10 个 `dormant-policy-unreachable`**（仅枚举+机器证明，非 full replay） | 109 full replay + 10 dormant；coverage.gateArms 全 119 |

**10 个 dormant（registry 不可达）arm**（reason codes 全为 activation-only 且不在任何 pointType policy `factorCheckArmActivate` 中，故现行 registry 下完整引擎无法激活；引用既有 arm-level `M2-T9/bt-arm-<code>-001.json`，不冒充 full replay）：
`hhr_weak_rebound_low`、`high_hold_block_liquidity_heavy`、`high_hold_machine_net_buy`、`mm_early_first_block_share_high`、`mm_early_micro_bundle_single`、`mm_famous_heavy`、`mm_late_shape_broken`、`mm_pure_pair_share`、`quiet_hold_mcap_low`、`quiet_hold_top2_concentrated`。

**Rust 重放与断言**（`m2_t9_gate_replay_fixtures.rs`）：
- 每场景构造 `ReplayEngine + BacktestRuntime`（`signal_gate_real/unified_gate_layer/pack_*=true`，`point_type_active_by_id` 取场景 activeTable，`ws_cfg_raw` 取 common，`strategy_engine` 由 common buy/sell legs 真实组装并按 `signalGate` 透传）。
- 时钟/id 用 `ScriptedClock/ScriptedIdGenerator`（读取场景级 `clockScript/idScript`；幂等/引擎 id 断言同 A3；场景 idScript 覆盖 Signal/PortfolioSeq/SnapshotSuffix，全部耗尽且无 exhaustion）。
- 从 `BufferedReplaySink` 取 strategy_signals inserts + 按序合并 signal_updates（与 WriteBuffer 累计全量 metadata 语义一致）得最终 signal 行，与 JS `expected.signals`（full row，含 metadata.trendFactors/pointType/gateLayer/sections）严格逐值比对（int/时间精确、浮点 `<=1e-9` 相对/绝对、缺失≠null、对象键集全等）；同时比对 trades/metrics/outcomeCompleted。点位类型与 arm 行断言（`pointType.type==target`、`factorCheck.gates[hitRowId].hit/activated/blocked=true`、gateLayer summary blocked≥1）。
- 机器枚举：pointType 场景恰 29 个=registry 29；arm 场景恰 119 个=matrix `gateArms.codes`；dormant 集合恰 10 个且与 fixture `dormantArms` 全等；dormant 证明用 Rust `richer_analysis::factor_checks::registry::is_activation_only` 对 reason codes 校验 + 扫描 matrix 全部 29 pointType policies 的 `factorCheckArmActivate` 为空交叉 + 既有 fixture 文件存在。

**机器覆盖结果**：`node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/...` → `M2 fixtures: 187, consistency=OK, schemaGaps=7`；`m2T9Independent / m2BacktestAll / indirectM1M3M5 / union` 四维 diff 均 0（29/7/119/490）；`fullGateStatus=INCOMPLETE`、`complete=false`、`fullGateComplete=false`（未改 Gate 判定；`m2-coverage-report.json` 未覆盖，保持诚实陈旧）。

### A5. 测试、tamper 反证与静态检查

- `cargo test --manifest-path rust/Cargo.toml -p richer-backtest -p richer-engine --offline`：**全绿**（见交付汇报的最终计数；既有 `m2_t9_fixtures` 16、`m2_t5_t7_row_fixtures` 3、`m2_t4_*`/`m2_t5_*`/`m2_t7_*`/`m2_qa_probes` 全通过；新增 `m2_t9_idscript_fixtures` 4 + `m2_t9_gate_replay_fixtures` 4）。
- `RUSTFLAGS="-D warnings" cargo test ... --no-run`：**0 warning**。
- 生产改动静态扫描：新增/改动行无 `unwrap(`/`expect(`/`panic!`/`unsafe`/`SystemTime`/`.round()`；无新增 crate。
- 新录制器 `--check` 确定（含 `TZ=UTC`；父索引字节一致）；`node test/_test_rust_parity_record_backtest_rows.cjs` PASS；旧 rows recorder `--check` PASS。
- Tamper 反证（均在测试内 `catch_unwind` 确认真实失败）：`m2_t9_idscript_tamper_negative_controls` 4 项（expected signal id、idScript Signal 值、idScript Signal 数量耗尽、expected trade amount）；`m2_t9_gate_replay_tamper_negative_controls` 4 项（pointType 分类输出、gateLayer pass、factorCheck 门行 blocked、arm 输出 id）。恢复后全绿。

### A6. 诚实边界与未闭合项

- **FA 接缝**：所有 pointType/arm 重放均注入 fire 因子表（与 Rust `LoopFa` 同形），**不是真实 M1-T4 FA tick 过程重放**；真实 M1-T4+M3+M5 端到端 Gate 仍未做。
- **10 dormant arms**：仅机器枚举+既有 arm-level fixture 引用，**不是 full ReplayEngine**；其余 109 arms + 29 pointTypes 逐项经完整 `ReplayEngine` 主循环 tick→snapshot→gateLayer/signal。
- **聚合方式**：148 场景合并为 2 个表驱动 fixtures（每场景携带独立 clockScript/idScript/expected）；未拆成 148 个单文件；大小 ~3.9 MB（<5 MB）。
- **182 代表窗口（w1~w4/金狗）warm+frozen 大窗对拍**：由独立任务进行，本交付不含。
- **旧 M2-T5T7-rows legacy idScript**：仍为 suffix-only 部分映射（9 fixtures 字节未动）；full-site 新口径见 `M2-T9-idscript`。旧 `record-backtest-rows.cjs` 的 `DetDate.now()` 返回 ISO 文本与 `_runMainLoop` 吞 ObservationOnly 缺陷保留未改（仅影响旧 fixture 内部不可见 id/时钟分类，不影响旧行级输出）；新录制器已修正。
- **Rust parity 发现**：本次未见 Rust 输出 parity bug（全部 138 场景 strict 比对通过）；只做小范围确定性问题修复：`EngineIdsAdapter::engine_id` class 映射（`IdKind::InternalRebalance` 原无消费者、updatePosition 误落 EngineFallback）、`ScriptedClock/ScriptedIdGenerator` exhaustion 可观测（此前 adapter 吞错可隐藏消费失配）。
- **`m2-coverage-report.json` 建议（未改，留 PM）**：`m2Fixtures.count` 172→当前磁盘 187（新 slice `M2-T9-idscript` 4 + `M2-T9-gate-replay` 2；`M2-T9` 精确 slice 仍 165）；`KD-IDSCRIPT` 描述应更新为「旧 7 个 T9 base fixtures 空 idScript；旧 M2-T5T7-rows partial legacy；新 M2-T9-idscript full-site 完整值；M2-T9-gate-replay 场景级 ids」；`remainingFullGateGaps` 第 2/4 条可注明「109/119 arm + 29/29 pointType 已完整 ReplayEngine；10 dormant 不可达；182 大窗与真实 M1-T4 E2E 仍开」；**不得**改 `fullGateStatus/complete/fullGateComplete`。

## 附录：M2 perf round 2 装载/回放实现注记（2026-12-25；语义保持）

- **装载并发（§3.3/§3.5）**：JS `_mapPool(..., 5)` / `Promise.all(platforms)` 的 Rust 真并发实现——`TickQueryClient::parallel_clones` / `GraduationSource::parallel_clones` 默认 `None`（fake/fixture/shared store 走原串行确定性路径，查询/日志/错误序逐字不变）；production per-request store 返回克隆，`probe_max_id` / `fetch_rows_with_head` 分轮并发 ≤5、平台级 tick 装载双平台并行（峰值 2×5）、graduation 批拉取 ≤5、TPA `token_profiles` 分块 ≤5。结果按输入序合并、轮内输入序首错、首错后不派发下一轮、当前轮在飞全部 join；`ChunkLoader` 与串行 `DbTickSource` 共用 count/keyset/递归/护栏实现（`processed_data_points`、单 token keyset 对账、累计 `maxTickRows` 守卫、重试 1000ms 语义同串行）；缓存仍按平台独立文件 + tmp+rename 原子写，frozen 零 DB 只读。`_runLoadPipeline` groupA（ticks/graduation/TPA preload）在 Rust 仍顺序调用（各自内部已并发）——残余留档。
- **P2 held/lookup（§4）**：`hard_exit_hit_chain` 每 held tick 仅 `factor_map_to_jsval` 一次供 5 个非止损 kind 复用（硬出口禁用时零转换；单独 `hard_exit_hit(kind)` 与 hooks 路径兼容、链序不变）；主循环借用 `ticks_snapshot[i]`（不再逐 tick clone ReplayTick）；未持仓分支不克隆 `PoolToken`（held 分支按需克隆一次、FP retry 命中才克隆）。
- **未改**：策略/因子/门层/排序/精度/写库行形状零变化；见 `gates/m2-perf-round2-report.md`（182 warm/frozen 诊断 diff=0、exact 53235 全 volatile；残余 eval_buy_path / FA process_tick / 同步周期 flush / curl 每请求 TLS / LTO）。

## 附录：M2 perf round 3 实现注记（2026-12-25；语义保持）

- **pull index / TPA tick index（§3.5 load pipeline）**：`build_pull_index` 改用 `HashMap` 定位 token bucket（首见序不变），`ReplayTick→JsonValue` 直接构造（镜像 `to_json`+`vt`/`block_time` 字段序、数值与 raw 字段转换）；`ensure_pull_index` 的 TPA tick 数组直接构造 `JsVal`（镜像旧 `to_json`→`JsonValue`→`from_json_value`，默认补 `block_time`）；`set_wallet_ticks_index` 对 `JsVal::Object` 行按条目引用查找（非对象保持旧 `prop` 路径）。`ensure_pull_index` 由隐藏 ~33s O(N²) 降至 1.48s；`drain_direct_writes` 在 `ReplayEngine::run` finally 调用。
- **买/卖热路径**：买腿 cheap pre-screen 借用 `PoolToken`，通过后才 clone 一次并传给 `do_evaluate_buy_path`（bought 票仍先 `build_factor_map` 再返回）；`LoopRuntime::needs_buy_tick_json()` 默认 true、`BacktestRuntime` false（其买路径不消费 tick）；`TickDebouncer::advance` 搬移条目替代全量 clone；`factor_map_to_jsval` 单趟直转；`StrategyEngine::evaluate` 使用 `evaluate_ast_arc` 复用 `tri_compiled` plan cache（compile-on-miss）；`TradeSignal::into_database_format` 移动 metadata。
- **写路径**：`BacktestWriteBuffer` metadata 合并减少深克隆（键序/覆盖/累加器语义不变）；`ProdReplaySink` 新增 opt-in `with_async_direct_signal_inserts(true)`（仅生产 CLI）使 blocked-signal 直接 INSERT 与 JS fire-and-forget 对齐，`drain_direct_writes`/`Drop` 兜底 join；默认构造仍同步（fixture/测试确定性）。
- **未改**：策略/因子/门层/排序/精度/写库行形状零变化；见 `gates/m2-perf-round3-report.md`（182 final 诊断 diff=0、exact 53235 全 volatile；残余同步 flush / FA process_tick / gate snapshot / LTO）。

## 附录：M2 perf round 4 实现注记（2026-12-25；语义保持）

- **后台周期 flush（§3.4/§3.5）**：`ProdReplaySink` 新增 opt-in `with_async_periodic_flush(true)`（仅生产 CLI `backtest_prod.rs` 开启；fixture/测试默认同步不变）：`periodic_flush` 派生 `backtest-periodic-flush` 线程调用同一个 `Arc<BacktestWriteBuffer>::flush`（内部 flush gate 串行化，主循环继续入队），线程创建失败回退同步；`ReplaySink::drain_background_flushes`（默认 no-op）在 `ReplayEngine::run` finally 先于 `drain_direct_writes` 调用，`stop()` 先 drain 再置 stopped，终态同步 `flush()` 先 join 后台线程再刷剩余，`Drop` join 兜底。错误日志/行内容/顺序语义不变（JS `_writeBuffer.flush` fire-and-forget 对齐）。
- **flap P0 装载期预计算**：新增 `richer-backtest/src/flap_precompute.rs`（`precompute_flap_p0_cache`）：按 `ReplayTick` 流预测每 token 前 35 个可靠 fit tick（镜像 FA outlier/reliable/platform/launchPriceBnb 判据），线程池 ≤4 调 `fit_flap_p0_pure`，以 `flap_p0_fingerprint_hex` 为 key；生产 CLI 装载后 `seed_flap_fit_cache(seed)`。FA `process_tick` 达到 35 tick 时计算实际指纹，仅 exact key 且 >0 才消费，否则回退原内联 `fit_flap_p0_with_cache`（任何预测偏差自动回退，数值逐位一致）。异步 fit 池方案经 prof3 `resolve_wait=13.056s` 实测无收益已移除。
- **FA/引擎热路径**：`TokenMetaMap` 加 `HashMap` 索引（entries 插入序保持、PartialEq 仅比 entries）；`prune_stale_tokens` 改保序 `retain` O(n)；`tick_wallet_addr` 返回 `Option<&str>`、wallet 聚合/roundtrip 已有 key 用 `get_mut`/`contains` 减分配、roundtrip min1/min2/w1 增量更新（非有限回退全表）；eligibility 轻量视图 `pool_token_eligibility_jsval` + `elig_cache`（签名失效）与空缓存；`pool_token_fsf_jsval`；`FactorObject.entries` key `Cow<'static,str>`；`JsVal::prop` 固定 tick/wallet 形状槽位快路径（key 不符回退线性扫描）；`ensure_pull_index` 仅 `tpa_load_active && !tpa_wallet_ticks_injected` 时建 TPA tick index；`MemPullTicks::pull` 直接 JsonValue→JsVal（保留 head/tail/capped/block_time patch）；`evaluate_sell_path_at` 接收预取 `PoolToken`、`factors_js` 一次转换供 fsf 复用；`cheat_snapshot` 已有序跳过 sort；write-buffer `obj_spread_with_metadata`/acc 空快路径（键序/覆盖/base-only key 保持）。
- **构建**：`rust/Cargo.toml` 增 `[profile.release] lto = "thin" codegen-units = 1`（仅编译优化）。所有优化零策略/因子/门层/精度/写库行形状变化；见 `gates/m2-perf-round4-report.md`（182 对拍与残余路线）。

## 附录：M2 perf round 5 实现注记（2026-12-25；语义保持）

- **批量信号 UPDATE 传输（§3.4 Phase 3 / §3.5）**：`WriteSink` 新增默认方法 `update_signals_batch(&self, ids, updates) -> Vec<Result<(), DbError>>`（默认逐条调用 `update_signal`，fake/fixture 行为不变）；`PostgrestBacktestClient` 覆盖为 `PostgrestStore::update_rows_batch(table, &[(filters, patch)])`（每个 item 仍是一条独立 `PATCH` 请求，URL/headers/body/`return=minimal` 与 `update_rows(…, false)` 完全相同，返回逐项结果且输入顺序一致）。`RawHttpTransport` 新增默认 `request_batch`（默认逐条 `request`），`SafeCurlTransport` 覆盖为 `richer_supabase::curl_transport::run_curl_batch`：把一批请求放进**单个 `curl` 进程**，用 `-K <0600 cfg> -i -o <out> -w <marker>` 逐操作 + `--next` 串联（libcurl 在同进程连接缓存中复用同一 TLS 连接），每请求仍有自己的 `--max-time`、`-L`、`-X`/`--data-binary @bodyfile`、`--head`、`0600` config/body/out 临时文件（0700 目录，RAII 清理）；stdout 写 `__RICHER_CURL_SEQ_<i>__%{exitcode}` 逐项解析，每项退出码经 `curl_failure_message`、每项响应经 `parse_curl_stdout`，与单请求 `run_curl_raw` 逐项等价且失败互不阻断。`len==1` 直接回退 `run_curl_raw`；空输入返回空。`PostgrestStore::send_batch` 在 `Shared` 持锁一批、`PerRequest` 每批新建一个 transport（保留写缓冲并发）。
- **写缓冲分块与重试**：`batch_signal_updates` 把 pending 更新按 `concurrency = min(signalUpdateConcurrency, n)` 切成 `ceil(n/concurrency)` 连续分块，每 worker 一次调用 `update_signals_batch` 完成该块首轮尝试；失败项按输入序走 `finish_signal_update`，逐项保留原 `db_call_with_retry` 的瞬断判定、WARN `更新信号 strategy_signals 瞬断重试 i/max`、指数退避 sleep、最终 ERROR `更新信号失败: …, signalId=…[,（已尝试N次）]` 与次数语义（同一 pending batch 内 signal id 唯一，因为同 id 更新在入队时已合并，批处理不改变行序/覆盖语义）。`token_status_updates` 仍逐条串行（保同 token 状态迁移顺序）。
- **后台 flush 有界 worker（QA N7）**：`ProdReplaySink` 把每 5000 tick 派生一个线程改为单个 `FlushWorker`（`sync_channel(1)` + `backtest-periodic-flush` 线程循环调用同一个 `Arc<BacktestWriteBuffer>::flush`）；队列满时本次边界合并（已排队请求执行时 swap 全部 pending 行，不丢行），线程创建失败/通道断开回退同步 flush（断开时 join 并记 `周期性 flush 线程异常`）；`drain_background_flushes` 关闭 channel 让 worker 处理已排队请求后退出并 join（与 round4 drain 语义一致），`Drop` 兜底。`BacktestWriteBuffer::flush` 的 `flush_gate` 改为 RAII `FlushGateGuard`（unwind/panic 也释放并 `notify_all`，修复 QA N7 gate 非 RAII 风险）。
- **QA N1 口径**：核实 `WriteBufferStats.errors` 在 base 与 round5 均从未被填充（插入/更新失败只打 ERROR 日志），同步与异步 flush 均返回 `Ok(())`（与 JS `_writeBuffer.flush` 吞 DB 错误一致）；新增 `m2_perf_round5::insert_failure_is_logged_and_flush_returns_ok_in_sync_and_async_paths` 锁定同步/异步错误日志逐字一致，不改变既有语义。
- **QA N3/N4 测试盲区闭合**：`m2_perf_round4` 新增 sentinel 测试（篡改 precompute seed 值必须被 FA 精确指纹命中消费，否则与 inline 结果对齐）捕获「永远 miss」mutant；`richer-fa` `roundtrip::round5_rt_min_tests` 覆盖 `ord < old_min1` 乱序更早分支（逐步对照 `rt_book_refresh_min` 重扫的 min1/min2/贡献/计数）。
- **测试**：新增 `richer-supabase/tests/curl_transport.rs` 4 项（连接复用/方法头体与重定向/错误隔离与超时/单条与空输入及 SafeCurlTransport 批）、`richer-backtest/tests/m2_perf_round5.rs` 7 项（分块与重试日志、分块覆盖、panic 释放 gate、生产 sink 连接复用与 PATCH 形状、HTTP 错误隔离、worker 合并与 drain、N1 同步/异步日志一致）、`m2_perf_round4` +1、`richer-fa` unit +1。详见 `gates/m2-perf-round5-report.md`。
