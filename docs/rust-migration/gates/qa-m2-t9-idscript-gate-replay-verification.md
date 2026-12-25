# QA 独立验证报告：M2-T9 full-site IdKind/idScript fixtures + 29 pointType / 119 arm ReplayEngine 门层重放 fixtures

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：main 合并提交 `556c31c99436da3699f62f2f690e3f16f78b39f0`（`feat(rust-backtest): M2-T9 full-site IdKind/idScript fixtures + 29 pointType/119 arm ReplayEngine gate replay fixtures`；第一父 `d36def2d7cd5078a091b49a261a275b59baeec9e` + 分支提交 `c035ccb4f4de206421d11fc8575229070f1b8850`〔`feat/m2-t9-idscript-replay`〕）
- 交付规格：`docs/rust-migration/specs/richer-backtest/backtest-engine.md` 附录 M2-T9 增补交付（+98 行）
- 隔离快照：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2-idscript 556c31c99`（HEAD 断言 `556c31c99436da3699f62f2f690e3f16f78b39f0`）。全部阅读、编译、测试、独立 probe、篡改反证均在快照完成；未改 main、未 push、未碰 Desktop 仓库；零 DB / 零真实外网；cargo 全部 `--offline`；未打印 secret；`node_modules` 从主工作副本临时链接后已删除；fixtures 篡改后全部还原并按 sha256 逐文件复核。
- 环境：macOS 15.1.1 (24B91)；rustc 1.100.1 / cargo 1.100.1；Node v23.4.0；Python 3.12.7。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| IdKind/idScript 录制器（`record-backtest-idscript.cjs`） | **PASS** | 真实驱动 JS `BacktestEngine.start()`→`_runMainLoop`（含真实 `TradeSignal`/`Trade`/`PortfolioManager`/`PortfolioTracker`/`TokenPool`/`StrategyEngine`/`BacktestWriteBuffer`/`ExperimentStatsService`；仅 DB client 与 FA 因子表打桩）；全站点 Date/uuid/Math.random 调用帧映射、未映射 fail-fast 独立探针确认；`DetDate.now()` 返回 ms（fixture `clockScript` 全为 `.316Z`、`engineId=backtest_1798101460316`）；4 fixtures 覆盖 Signal/Trade/InternalTrade/PortfolioSeq/SnapshotSuffix 与关键 clock 站点；篡改 JS `Trade.js`/`TradeSignal.js` 后重录真实 drift 并还原 |
| 门层重放录制器（`record-backtest-gate-replay.cjs`） | **PASS** | 真实 JS `BacktestEngine` + 真实 `classifyPointType` / 统一 `gateLayer` / `BuyPointCheckService.prepareGateLayer`（`memPullTicksFromIndex`→`buildBuyPointSnapshot`）/ `factor-pre-buy-check`（FP183）/ `factor-responders`；FA 因子表为注入接缝（诚实注明非真实 M1-T4 FA，且不是预计算输出；expected 由真实引擎运行落库结果汇总） |
| pointType 覆盖（29/29） | **PASS** | 独立对照 live JS `pointType-router.js` `POINT_TYPES`：29 个 id 全等（11 active / 18 inactive，含全部 `active:false`），场景 `pointTypeActive`/`activeTable`（仅目标+normal）/因子分类/信号 `metadata.pointType.type`/`gateLayer.pointType.type` 逐项一致；`normal` 走早退无 `gateLayer` |
| arm 覆盖（119 = 109 full-replay + 10 dormant） | **PASS** | 独立对照 live JS `factor-pre-buy-check.js` `GATE_ARM_CODES` 119 键全等、无漏/重/伪造；独立用 live `ACTIVATION_ONLY_ARM_CODES` + live 29 条 `policy.factorCheckArmActivate` 重算 dormant 集合 = 10，与 fixture 列表逐项全等；109 full-replay 每项单信号且目标门行 `hit=true,blocked=true,activated=true`、`gateLayer.pass=false`、`blocked≥1`；109/109 用真实 snapshot builder + 真实 FP 独立复评命中；5 个 snapshot arm 全部经受真实 snapshot builder 命中 |
| Rust 测试严格度 | **PASS（含 2 条非阻塞加固注记）** | idscript：10 个输出 section 严格逐值比对 + 全部 scripted IdKind 队列耗尽 + `exhausted_calls()` 空 + 关键 clock 站点消费 + Signal/Trade id 与行 id 一致；gate_replay：合并 inserts+有序 updates 后整行严格比对 signals（含完整 metadata/trendFactors）/trades/metrics/outcomeCompleted + 消耗断言 + 29/119/dormant 枚举机器校验 |
| 生产小改（`determinism.rs` / `backtest_io.rs`） | **PASS** | `exhausted_calls()` 仅增可观测记录不改变既有返回语义；`EngineIdsAdapter::engine_id` 按 class 映射 `trade→InternalTrade`、`rebalance→InternalRebalance`、其它→`EngineFallback` 与 JS PM 完整 id 语义一致；既有测试零回归 |
| 提交测试 | **PASS（总计数与交付声称有差异，见 §9-N1）** | `cargo test --manifest-path rust/Cargo.toml -p richer-backtest -p richer-engine --offline`：**689 passed / 0 failed / 2 ignored**（72 个测试二进制；实际比交付声称的 682 passed 多 7，全绿）；新增 `m2_t9_idscript_fixtures` 4 + `m2_t9_gate_replay_fixtures` 4 全绿；`m2_t9_fixtures` 16、`m2_t5_t7_row_fixtures` 3、`m2_qa_probes` 44、`m2_t4_replay` 13、`m2_t5_buy_path` 14、`m2_t7_execution` 5 全绿 |
| `RUSTFLAGS="-D warnings" … --no-run` | **PASS** | exit 0；日志 `warning:` 计数 0、`error` 计数 0 |
| 静态纪律 | **PASS** | 新增/修改生产行无 `unwrap(`/`expect(`/`panic!`/`unsafe`/`SystemTime`/`.round()`；无 `Cargo.toml`/`Cargo.lock` 变更、无新增 crate；`git diff --check` 干净 |
| Node 校验 | **PASS** | `node test/_test_rust_parity_record_backtest_rows.cjs` → PASS；三个录制器（idscript / gate-replay / rows）`--check` exit 0；idscript/gate-replay 在 `TZ=Asia/Shanghai` 与 `TZ=America/New_York` 下 `--check` 仍 OK |
| 父索引 / coverage | **PASS（含 1 条陈旧报告登记，见 §9-N9）** | 父 `fixture-index.json` 187 条（M2-T2 4 / M2-T3 2 / M2-T4 1 / M2-T9 165 / M2-T9-idscript 4 / M2-T9-gate-replay 2 / M2-T5T7-rows 9），与磁盘 sha256 全部一致、无重复/丢失/未索引文件；`check-m2-coverage --report`：all-M2=187、M2-T9=165、四维 29/7/119/490 diff=0、`fullGateStatus=INCOMPLETE`/`complete=false`/`fullGateComplete=false` 未被篡改 |
| 独立 tamper 反证 | **PASS（13/13 失败）** | 10 项 fixtures 篡改（pointType 输出/gateLayer pass/门行 blocked/点数枚举/arm 输出/arm 枚举/dormant 证明/idscript 行 id/idScript Signal 值/数量）+ JS 生产代码篡改重录 drift；全部还原，fixture sha256 与测试前逐字节一致 |
| 诚实边界核对 | **PASS** | 注入 FA 接缝非真实 M1-T4 FA、10 dormant 非完整 replay、2 聚合非 148 单文件、PM/Tracker/TokenPool ClockSite allow-unconsumed、未跑真实 M1-T4+M3+M5 e2e / 182 窗口、`m2-coverage-report.json` 未改（陈旧 count=172）均如实披露；未宣称完整 M2 Gate 或 full T9 完成 |
| **总体** | **PASS（范围限定）** | **IdKind/idScript 全站点录制 + 4 row fixtures，以及 29 pointType / 119 arm（109 完整 ReplayEngine + 10 dormant 证明）gate replay fixtures 与两处生产小改 PASS**；**不构成完整 M2 Gate / 完整 M2-T9 完成**（真实 M1-T4 FA + M3/M5 e2e、182 代表窗口等仍开） |

## 1. 交付范围与 diff

相对第一父 `d36def2d7` 的合并差异（16 文件 / +16464 −10）：

- 生产小改：`rust/crates/richer-backtest/src/determinism.rs`（+39 −8）、`rust/crates/richer-backtest/src/backtest_io.rs`（+11 −2）。
- 新测试：`rust/crates/richer-backtest/tests/m2_t9_idscript_fixtures.rs`（937 行，4 测试）、`rust/crates/richer-backtest/tests/m2_t9_gate_replay_fixtures.rs`（750 行，4 测试）。
- 新录制器：`scripts/rust-parity/record-backtest-idscript.cjs`（1289 行）、`scripts/rust-parity/record-backtest-gate-replay.cjs`（699 行）。
- 新 fixtures：`rust/fixtures/backtest/M2-T9-idscript/`（4 个 row fixtures + `index.json`）、`rust/fixtures/backtest/M2-T9-gate-replay/`（2 个表驱动聚合 fixtures + `index.json`）；父 `rust/fixtures/backtest/fixture-index.json` +6 条。
- 规格附录：`docs/rust-migration/specs/richer-backtest/backtest-engine.md` +98 行（A1–A6：交付索引、站点审计、4 场景、29/119 方法、tamper、诚实边界）。
- 未改：`docs/rust-migration/gates/m2-coverage-report.json`、`divergence.json`、矩阵/README/ledger、旧 `record-backtest-rows.cjs` 与 `M2-T5T7-rows/` fixtures。

## 2. 独立验证方法（不看提交测试、只读源码 + 自写探针）

所有独立探针均在隔离 worktree 运行、只用只读输入与本地内存对象，不写库、不访问网络：

- 探针 A（`qa_probe_gate.cjs`，临时）：直接加载 live JS `point-type-router.js` / `factor-pre-buy-check.js` / `gate-layer.js`，逐项校验 29 pointType、119 arm、dormant 证明；不复用交付测试。
- 探针 B（`qa_probe_snap.cjs` / `qa_probe_arms_eval.cjs`，临时）：对 29 PT + 109 arm 场景，从 fixture `ticks` 用真实 `buy-point-snapshot.js:buildBuyPointSnapshot` 重建快照，再以 live policy 激活参数直接调用真实 `factor-pre-buy-check.js:evaluateFactorPreBuy`，逐行比对 fixture expected `metadata.factorCheck.gates` 三元组（`hit/blocked/activated`）与行 `id/code`；不读取 Rust/JS 引擎输出作为输入。
- 探针 C：对 `M2-T9-idscript` fixtures 解析 `clockScript`/`idScript`/expected 行 id/统计；对旧 `record-backtest-rows.cjs` 与旧 fixture 做缺陷对照。
- 独立篡改：直接篡改磁盘 fixture 副本运行已编译 Rust 测试；直接篡改 JS 生产文件后运行录制器 `--out /tmp/...` 对照 drift；全部还原并用 `sha256sum -c` 核对。

## 3. IdKind/idScript 录制器与 4 个 fixtures

### 3.1 源码审查（`scripts/rust-parity/record-backtest-idscript.cjs`）

- **真实执行主链**：`runScenario` 构造真实 `new BacktestEngine()`，注入 `_experiment`/`_strategyDefinition`/`_strategyResolved`，`await engine.start()`（`BacktestEngine.start()` 在 AbstractTradingEngine 中调用 `_runMainLoop`）；真实 `PortfolioManager` / `PortfolioTracker` / `TokenPool` / `StrategyEngine` / `BacktestWriteBuffer` / `ExperimentStatsService` 全量在进程内运行（从日志亦可见真实 `投资组合创建成功: portfolio_1_1798101460316`、策略加载与 debounce 输出）。仅 `dbManager` 用 in-memory fake client、FA 用 `makeFa` 注入 fire 因子表（与 Rust `LoopFa` 同缝，fixture notes 明确注明）。
- **不硬编码 expected**：`expected.signals/signalUpdates/trades/snapshots/tokenRows/tokenStatusUpdates/experimentsWrites/experimentStats/metrics` 全部取自 fake DB 记录的真实 insert/update payload 与 `engine.metrics`；仅 `outcomeCompleted: true` 为字面量（见 §9-N2）。
- **站点映射机制**：
  - `global.Date` 替换为 `DetDate`：无参 `new Date()` / `Date.now()` 经 `classifyNoArg(stack)` 按真实调用帧分类到 `ClockSite`；覆盖 `ExperimentStatusUpdatedAt/StartedAt/StoppedAt`、`StatsCalculatedAt`、`TokenStatusUpdatedAt`、`TradeExecutedAt`、`SignalCreatedAtFallback`、`TradeCreatedAtFallback`、`EngineIdBootstrap`、PM/Tracker/TokenPool 各内部站点等；未匹配则 `throw new Error('... unmapped no-arg Date/clock site')`。
  - 观测白名单严格限定直接调用帧（`OBSERVATION_ONLY_SITES` 之 `file:line` 或 `OBSERVATION_ONLY_FILES`）；不能借外层白名单帧掩盖内层未映射站点。
  - `Module._load('uuid')` 拦截 `v4`：`classifyUuid(stack)` 只允许 `TradeSignal.js`→`Signal`、`Trade.js`→`Trade`，其它 throw；生成 `00000000-0000-4000-8000-<seq>` 真实值并记录。
  - `Math.random` 替换：仅允许 `PortfolioManager.js` 的 executeTrade/updatePosition（`:678/:408` → `trade_<lastClockMs>_<base36>`，`InternalTrade`）、executeRebalance（`:599` → `rebalance_…`，`InternalRebalance`）、`AbstractTradingEngine.js:65`（`engine_…`，`EngineFallback`）以及被包裹的 `generateSnapshotId`（`SnapshotSuffix`）；其它 throw。
  - `wrapPrototype(PortfolioManager.prototype,'generatePortfolioId','PortfolioSeq')` 与 `PortfolioTracker.prototype.generateSnapshotId` 记录完整返回值。
  - `buildClockScript()` 用 `new RealDate(ms).toISOString()` 输出 ms 精度 ISO（`2026-12-24T08:37:40.316Z`，`FROZEN_NOW_MS=1798101460316`），`Date.now()` 修正为返回数值 ms（旧 rows 录制器缺陷见 3.3）。
- **录制时自检**：录制完成前断言 env 记录的 `PortfolioSeq` 与 `engine._portfolioManager.portfolios.keys()`、`SnapshotSuffix` 与 tracker `snapshots[].id`、`InternalTrade` 与 `portfolio.trades[].id` 逐项全等（无重建漂移）。

### 3.2 4 个 fixtures 结构与内容

`rust/fixtures/backtest/M2-T9-idscript/`（slice `M2-T9-idscript`，`tz=UTC`，`expectMode=exact`；index + parent 已登记）：

| fixture | clockScript 站点（摘要） | idScript 站点与数量 | expected 行 | 独立观察 |
|---|---|---|---|---|
| `bt-idscript-buy-sell-001` | EngineIdBootstrap, ExperimentStatus{UpdatedAt×2,StartedAt,StoppedAt}, StatsCalculatedAt, TokenStatusUpdatedAt×2, TradeExecutedAt×2, PM/Tracker/TokenPool 站点, ObservationOnly=* | Signal×2, Trade×2, InternalTrade×2, PortfolioSeq×1, SnapshotSuffix×5 | signals 2 / trades 2 / snapshots 1 / tokenRows 1 | Signal/Trade id 交替序列 `...0001`/`...0002`/`...0003`/`...0004` |
| `bt-idscript-cards-partial-001` | 同上 + TradeExecutedAt×3、PmInternalTradeSuffix×3、TrackerSnapshotIdTime×7、TrackerSnapshotTime×11 | Signal×3, Trade×3, InternalTrade×3, PortfolioSeq×1, SnapshotSuffix×7 | signals 3 / trades 3 / snapshots 1 | cards=4 买+卖 2 卡冷却后清仓 |
| `bt-idscript-buy-fail-001` | EngineIdBootstrap, ExperimentStatus* , StatsCalculatedAt, TokenPoolCreatedAtFallback, Tracker* , PmInitNow, PortfolioId, ObservationOnly=* | Signal×1, PortfolioSeq×1, SnapshotSuffix×1（无 Trade / InternalTrade） | signals 1 / trades 0 / snapshots 1 | 余额不足买失败；按设计无 Trade 队列 |
| `bt-idscript-multi-token-001` | 同 buy-sell 形态：TokenPoolCreatedAtFallback×2, TokenPoolBuyTimeFallback×4, TokenPoolSoldAt×2, TradeExecutedAt×4, TrackerSnapshotIdTime×9 等 | Signal×4, Trade×4, InternalTrade×4, PortfolioSeq×1, SnapshotSuffix×9 | signals 4 / trades 4 / snapshots 2 / tokenRows 2 | 双 token 交错买卖 + 30s 快照桶 |

- 所有 fixtures 的 `clockScript` 值均为 `2026-12-24T08:37:40.316Z`（ms 精度）；`input.engineId = backtest_1798101460316`，与 `EngineIdBootstrap` 冻结 ms 一致。
- host path / secret 扫描：无 `/Users/`、`/private/tmp`、`/home/`、`SUPABASE`、`PRIVATE_KEY`、`ENCRYPTION_KEY` 等；无 secret。4 文件大小 47,929 / 99,552 / 135,951 / 197,495 字节。
- 独立验证 Rust 测试断言：`m2_t9_idscript_fixtures.rs::run_fixture` 对 `signals/signalUpdates/trades/snapshots/tokenRows/tokenStatusUpdates/experimentsWrites/experimentStats/metrics/outcomeCompleted` 10 个 section 做 `value_eq` 严格比对（int 精确、浮点相对/绝对 `1e-9`、对象键集全等、缺失≠null）；断言 `clock.assert_consumed(allow_unconsumed)` + `clock.exhausted_calls().is_empty()`；逐 scripted IdKind 断言 `remaining_ids(kind)==0` + `ids.assert_consumed()` + `ids.exhausted_calls().is_empty()`；断言 Signal/Trade idScript 列表与 expected 信号/交易行 id 顺序全等。`allow_unconsumed` 27 个站点明示为 PM/Tracker/TokenPool/Snapshot/Trade fallback 等观测/内部站点（见 §8）；关键输出站点（EngineIdBootstrap / ExperimentStatus* / StatsCalculatedAt / TokenStatusUpdatedAt / TradeExecutedAt）不在 allow 列表，必须耗尽。

### 3.3 旧 rows 录制器缺陷对照（仅确认留档未改）

- `scripts/rust-parity/record-backtest-rows.cjs:158`：`return where === 'date' ? FROZEN_NOW_MS : FROZEN_NOW_ISO;` → 旧录制器 `Date.now()` 返回 ISO 字符串而非 ms（确认存在）。
- 新录制器 `recordNoArg` 恒返回 `FROZEN_NOW_MS` 数值 ms，`DetDate.now()` 修正。
- `record-backtest-rows.cjs` 与 `M2-T5T7-rows/` 9 个 fixtures 本次 diff 未触碰（`git diff --name-only` 无对应文件；`record-backtest-rows.cjs --check` exit 0）。

### 3.4 独立 fail-fast / drift 探针

- 未映射 uuid 调用（从临时脚本直接 `require('uuid').v4()`）：`UUID_UNMAPPED_FAILFAST: record-backtest-idscript: unmapped uuid call site:`。
- 未映射无参 Date（从临时脚本 `Date.now()`）：`DATE_UNMAPPED_FAILFAST: record-backtest-idscript: unmapped no-arg Date/clock site:`。
- 篡改 JS 生产代码后重录（`--out /tmp/qa-tamper-out --only bt-idscript-buy-sell-001`，测后已还原）：
  - `src/trading-engine/entities/Trade.js` `this.id = tradeData.id || ('tamper-' + uuidv4())` + `TradeSignal.js` 在 `this.id` 前多调一次 `uuidv4()`；
  - 产物：`Signal` 数量 2→4、Signal id 序列 `[1,3]`→`[2,5]`、Trade id 变为 `tamper-00000000-...`，`bytes equal: False`；
  - 证明录制器忠实跟随真实 JS 调用次数/顺序/真实 id 值，而非硬编码。还原后 `git status --short` 干净（仅未跟踪 `node_modules`，已删）。

## 4. 门层重放录制器与 29 pointType / 119 arm fixtures

### 4.1 源码审查（`scripts/rust-parity/record-backtest-gate-replay.cjs`）

- **真实执行主链**：`runScenario` 使用真实 `BacktestEngine()`；`cfg.backtest.signalGateReal=true, writeBufferEnabled=true, writeNormalSignals=true, blockClock=false`、全因子代 `modules={factorCheck:'v2',cheatCheck:'v2',actFrontGate:'v2',buyPointCheck:'v2',pointType:'v2'}`、实验级 `pointTypes.active=activeTable`、`buyPointCheck.minTicks=6`、`cheatCheck={}`、`actFrontGate={}`；真实 `classifyPointType` / `AbstractTradingEngine._gateLayerEvaluate`（真实 `gate-layer.js`）→ `BuyPointCheckService.prepareGateLayer`（真实 `pullTicks=BacktestEngine._gateLayerPullTicks → memPullTicksFromIndex` → 真实 `buildBuyPointSnapshot`）→ 真实 `factor-pre-buy-check`（FP183）→ 真实 `factor-responders`（CF1/AF3/BPF3，因子模式服务）→ 真实 `cheatCheck/buyPoint` 服务。`runScenario` 只对 `dbManager`（in-memory fake）、`ExperimentFactory`、`dataService` 及 `_factorAggregator`（`H.makeFa({[ADDR]: clone(sc.factors)})`）打桩。
- **FA 接缝诚实性**：因子表来自 fixture `input.factors`（truth/arm 命中赋值），以 `H.makeFa` 注入，是 fire 帧因子表输入接缝，**非真实 M1-T4 FA tick 过程**；fixture `input.note` 与规格 A4/A6 均明确注明。expected 输出由真实 `BacktestEngine.start()` 运行产生（fake DB 最终 `strategy_signals`/`trades` 行 + `engine.metrics`），不是预计算的 gate 输出；真实引擎在信号 metadata 中补出 `trendFactors`（例如 PT 场景注入 21 键 → 输出 365 键）与完整门段（`pointType/factorCheck/actFrontGate/cheatCheck/buyPoint/tpaGate/gateLayer/execution_*`）。
- **场景构造**：`findArmScenario` 仅用于录制时挑选能命中目标 arm 的候选因子/ticks（用真实 snapshot builder + 真实 `evaluateFactorPreBuy` 预筛候选），最终 `expected` 一律来自真实引擎 `runScenario`，并 `assertArmHit`（目标门行 `hit=true,blocked=true`）及 `assertPointType` 断言；找不到且非 dormant 证明通过则 throw。
- **场景设置合理性**：
  - `signalDebounceMs=300000, signalDebounceMaxWaitMs=0`：所有 tick 在 700ms 内，买腿合并到回放末统一触发一次（`metrics.debounceFired=1`、`debounceSuppressed=6`），让 snapshot 覆盖全部 ticks（`gateLayer.snapshot.anchorTickCount=7/10/11`）；信号 `created_at=2023-11-14T22:18:20.700Z`（T0+300.7s）固定确定。
  - `initialBalance=0.001 < tradeAmount=0.1`：阻止成交与收盘强平，每场景恰 1 条最终 BUY signal 行（`trades=[]`、`totalTrades=0`）；门层结论完整记录（PT：24 个 `gateLayer.pass=true` 且 `execution_status=failed`（`tradeResult.reason="余额不足或计算金额为0"`，即触达执行入口但资金不足未成交）、4 个 `pass=false` 且 `execution_status=failed`、1 个 `normal` 为 `blocked`；arm：109 个全部 `pass=false` 且 `execution_status=failed`）。
  - **边界**：这些场景充分覆盖实时门层/信号写入路径，**不覆盖真实成交/持仓/卖出路径**（0 trades；成交路径由 §3 idscript fixtures 与其他 row fixtures 覆盖）；fixture notes 已如实写明，不构成门层掩盖（见 §9-N3）。

### 4.2 覆盖核对（独立机器校验）

运行临时探针 A/B/C，关键结果：

- **29 pointType**：live `PTR.POINT_TYPES` 29（active 11 / inactive 18，PT333）与 `bt-t9r-pointtype-replay-001` 29 场景、`coverage.pointTypes` 29 键完全一致；每个场景 `activeTable` 键集=全 29 类型，仅 `target` 与 `normal` 为 true；`pointTypeActive` 与 live `active` 一致；输入 `factors` 经 live `classifyPointType(factors, activeTable)` 归为 target；expected 单信号 `metadata.pointType.type == target`；非 normal 均带 `gateLayer` 且 `gateLayer.pointType.type==target`；normal 无 `gateLayer`；全部 `trades=[]`、`outcomeCompleted=true`、场景级 `clockScript/idScript` 非空。
- **119 arm**：live `Object.keys(FP.GATE_ARM_CODES)` 119 == matrix `gateArms.codes` 119 == fixture `armCode` 去重 119；无漏/重；`coverage.gateArms` 119 键全等。
  - **109 full-replay**：每场景单信号、0 trade、`outcomeCompleted=true`；`targetPointType` ∈ live 29；`activeTable` 精确仅 target+normal；输入 factors 经 live `classifyPointType` 归为目标类型；expected 信号 `metadata.pointType.type==targetPointType`；`factorCheck.gates[hitRowId]` 的 `hit/blocked/activated` 全 true；`gateLayer.pass=false` 且 `summary.blocked≥1`；行 `id/code` 映射与 live `GATE_ARM_CODES[armCode]` 一致（含别名臂：`fam_holding→fam_holding_thin`、`gap_split→gap_split_shape`、`split_buy→split_buy_mid`、`wash_wallet→wash_wallet_cluster`）。
  - **10 dormant**：独立从 live JS 计算——`GATE_ARM_CODES[code]` 全在 `ACTIVATION_ONLY_ARM_CODES` 且不被 live 任一 pointType `policy.factorCheckArmActivate` 引用（reason 或 code 均无）——得到恰 10 个，与 fixture `dormantArms` 逐项全等：`hhr_weak_rebound_low, high_hold_block_liquidity_heavy, high_hold_machine_net_buy, mm_early_first_block_share_high, mm_early_micro_bundle_single, mm_famous_heavy, mm_late_shape_broken, mm_pure_pair_share, quiet_hold_mcap_low, quiet_hold_top2_concentrated`。每个 dormant 场景 `mode="dormant-policy-unreachable"`、`expected.dormant=true`、`proof.activationOnly=true`、`proof.activatingTypes=[]`、`proof.checkedPointTypes=29`、`reasonCodes` 全为 activation-only、引用的 `M2-T9/bt-arm-<code>-001.json` 均存在；且 10 个均不在任何 live policy 激活列表中。109 个 full-replay 集合 = 119 − 10，等于所有可激活 arm（含 4 个常规臂链非 policy 激活臂：`fam_holding`、`gap_split`、`split_buy`、`wash_wallet`）。
- **独立复评（不依赖引擎输出）**：
  - 用真实 `SNAP.buildBuyPointSnapshot(scenario.ticks, meta, …)` + 真实 `FP.evaluateFactorPreBuy`（按 live policy 计算 `GL.resolveGateActivation` 及 `armClass/armExempt/armAllow/armAdd/pruneInactiveArms/trendFactors`）复评全部 109 个 full-replay arm：**109/109 目标臂行 `hit=true,blocked=true,activated=true`**；expected 中所有 FP 门行的 `hit/blocked/activated` 与独立复评逐行一致（无 mismatch）。
  - 同样复评 28 个非 normal pointType 场景：expected 中所有 FP 门行三元组与独立复评逐行一致；无「独立复评 FP 应拦而 expected `gateLayer.pass=true`」或相反的矛盾（0 mismatch）。
- **5 个读 snapshot arm**：`fam_holding`（anchorTickCount 7，value `自卖比0.2 总买0.2B chg300%`）、`launch_bundle_dom`（7，`捆绑块占开盘买入90.9%`）、`prior_buyers_gone`（10，`前期买家5个 仍持有1个`）、`high_hold_holder_shrink`（11，`峰值秒持币 6 → 现 1`）、`dust_padded_crowd`（7，`含尘买入6笔（尘埃单6笔）超小额占比100%｜不计尘埃单4笔/0%`）。独立用真实 snapshot builder 从场景 ticks 复评：5/5 命中。对照空快照（0 ticks）：`dust_padded_crowd` 不命中（证明其读 snapshot 的 `lastMinBuyStatsAll`）；对 base 7-tick 序列做阴性对照：前 4 个不再命中，`dust_padded_crowd` 仍命中（base 小额买同样满足 snapshot 分支；但 expected 的「尘埃单6笔」值来自场景专属 dust ticks，且空快照不命中——见 §9-N4）。

### 4.3 fixture 卫生与大小

- 两个聚合文件均为单行 JSON：`bt-t9r-arm-replay-001.json` 3,324,704 字节；`bt-t9r-pointtype-replay-001.json` 761,250 字节；合计 4,085,954 字节（≈3.90 MiB，目录 `du` 3.9 MB），合理。
- 全文扫描无 host path / 凭据；正则仅命中 test tx hash `0x000…001`（测试数据，非 secret）。
- `index.json` 2 条，sha256 与磁盘文件一致；父索引新增 2 条。
- Rust 测试 `m2_t9_gate_replay_fixtures.rs` 严格度：`run_scenario` 用 `ScenarioFa` 注入 factors、真实 `ReplayEngine + BacktestRuntime`（`signal_gate_real/unified_gate_layer/pack_*=true`、`point_type_active_by_id=scenario.activeTable`、`ws_cfg_raw=common.fourmemeWs`）重放，合并 `BufferedReplaySink` inserts + 有序 `signal_updates` 后对 `signals/trades/metrics/outcomeCompleted` 逐值严格比对（`value_eq`：整行含完整 metadata/trendFactors、对象键集全等、缺失≠null）；断言逐场景 scripted IdKind 队列耗尽 + `exhausted_calls()` 空 + `ids.assert_consumed()` + `clock.assert_consumed(allow_unconsumed)` + `clock.exhausted_calls()` 空；断言 29 pointType 场景唯一且 coverage 覆盖；断言 119 arm 唯一、109 full / 10 dormant、dormant 列表一致、dormant 证明（Rust `is_activation_only` + matrix 29 policy 交叉）+ 既有 `M2-T9` fixture 存在；断言每 full-replay `hitRowId` 门行三元组真且 `gateLayer.summary.blocked≥1`。
- 注记：Rust arm 测试信任 fixture 的 `hitRowId` 与 `targetPointType`，不检查 `hitRowId`↔`armCode` 的 live `GATE_ARM_CODES` 映射，也不检查 `pointTypeActive` 字段；本报告独立探针已补核通过（见 §9-N5）。

## 5. 生产小改审查

- `rust/crates/richer-backtest/src/determinism.rs`：
  - `ScriptedClockState`/`ScriptedIdState` 新增 `exhausted: Vec<String>`；`exhausted_calls()` 返回副本（锁 poison 时返回空 Vec，同既有风格）。
  - 在 `now_ms` 队列耗尽 / 站点缺失、`next_id` / `next_u64` 耗尽时 push `exhausted:<site>` / `missing:<site>` / `id-exhausted:<kind>` / `u64-exhausted:<kind>`；**原返回 `Err(ClockError)` 语义未变**，`assert_consumed`、`total_remaining`、`remaining` 等接口未变。
  - 影响面：仅新增记录，不改变任何成功/失败返回值；既有测试（含 `m2_t9_fixtures` 16、`m2_t5_t7_row_fixtures` 3 等）全绿，无接口破坏。目的成立：`EngineIdsAdapter` 返回 `String` 并把 `Err` 吞成空串，若无 `exhausted_calls()` 则消费失配可被隐藏；现两测试均断言为空。
- `rust/crates/richer-backtest/src/backtest_io.rs`：
  - `EngineIdsAdapter::engine_id(class)` 由「全部 `EngineFallback`」改为 `"trade"→InternalTrade`、`"rebalance"→InternalRebalance`、其它→`EngineFallback`。
  - 语义核对：JS `PortfolioManager.executeTrade`（`:678`）/`updatePosition`（`:408`）生成完整 `trade_<ms>_<random>`；`executeRebalance`（`:599`）生成完整 `rebalance_<ms>_<random>`；Rust `richer-engine/src/ledger/mod.rs:835/1049` 的 `ids.engine_id("trade"/"rebalance", now)` 正是这两处 `trade_id`/`rebalance_id` 字段，需要完整 id。`EngineIdsAdapter::trade_id` 仍消费 `InternalTrade`；`engine_id("engine")`（abstract lifecycle bootstrap）走 `EngineFallback`。`SystemIdGenerator`（非 scripted 生产实现）本身生成 `trade_<now>_<suffix9>` / `rebalance_<now>_<suffix9>`，与映射一致。
  - 回归核对：全仓仅 4 处 `engine_id` 调用（`lifecycle` "engine"、`ledger` "trade"/"rebalance"、`traits` snapshot 默认）；既有测试无依赖「trade/rebalance 落到 EngineFallback」；全量 689 passed 无回归。`m2_t9_idscript_engine_ids_adapter_class_mapping` 单测锁定三态消费与 `exhausted_calls` 空。
- 静态扫描：`git diff d36def2d7 556c31c99 -- 'rust/crates/**/src/**'` 新增行无 `unwrap(`/`expect(`/`panic!`/`unsafe`/`SystemTime`/`.round()`；`Cargo.toml`/`Cargo.lock` 无变更；`git diff --check` 干净。

## 6. 测试 / 校验 / 索引

### 6.1 Rust 测试（完整输出日志，非仅尾行）

命令：
```bash
source "$HOME/.cargo/env"
cargo test --manifest-path rust/Cargo.toml -p richer-backtest -p richer-engine --offline
```
结果：`exit=0`；逐 `test result:` 行汇总 **passed=689 / failed=0 / ignored=2**（72 个测试二进制；`grep -c '^test .* \.\.\. ok$'` = 689；ignored 2 = `m2_perf` 的 `bench_engine_load_rows`、`bench_gzip_stream_memory_shape`）。

关键套件（与交付声称逐项核对）：
- `m2_t9_idscript_fixtures.rs`：**4 passed**（`fixtures_replay`、`tamper_negative_controls`、`index_and_parent_registration`、`engine_ids_adapter_class_mapping`）
- `m2_t9_gate_replay_fixtures.rs`：**4 passed**（`point_types_replay`、`arms_replay`、`index_and_parent_registration`、`tamper_negative_controls`）
- 既有：`m2_t9_fixtures.rs` 16、`m2_t5_t7_row_fixtures.rs` 3、`m2_qa_probes.rs` 44、`m2_t4_replay.rs` 13、`m2_t5_buy_path.rs` 14、`m2_t7_execution.rs` 5 — 全 passed / 0 failed。
- 总计数与交付声称的「682 passed / 0 failed / 2 ignored」差 7（实际 689）；见 §9-N1。

`RUSTFLAGS="-D warnings" ... --no-run`：
```bash
CARGO_INCREMENTAL=0 RUSTFLAGS="-D warnings" cargo test --manifest-path rust/Cargo.toml -p richer-backtest -p richer-engine --offline --no-run
```
`exit=0`；日志 `grep -ci 'warning:'` = 0，`error` 计数 = 0。（首次尝试因本机 `/private/tmp` 所在卷被前序构建残留占满 ENOSPC 失败，清理本 worktree 的 `rust/target` 后重跑得到上述干净结果；非提交代码问题。）

### 6.2 Node 校验与 `--check`

- `node test/_test_rust_parity_record_backtest_rows.cjs` → `_test_rust_parity_record_backtest_rows PASS`，exit 0。
- 三个录制器 `--check`（连接临时 `node_modules` 后运行，已删软链）：
  - `record-backtest-idscript.cjs --check` → `--check OK: 4 fixtures, index byte-identical`，exit 0；`TZ=Asia/Shanghai` 仍 OK。
  - `record-backtest-gate-replay.cjs --check` → `--check OK: 2 fixtures, index byte-identical`，exit 0；`TZ=America/New_York` 仍 OK。
  - `record-backtest-rows.cjs --check` → `--check OK: 9 fixtures, index byte-identical`，exit 0（旧录制器向后兼容，父索引字节稳定）。
- 说明：三个 recorder 顶部均 `process.env.TZ='UTC'`，`--check` 会重新执行全部录制并与磁盘 bytes 逐字节比对，故其通过同时证明单次运行的确定性。

### 6.3 父 `fixture-index.json` 核对

- 条目 187：`M2-T2` 4 / `M2-T3` 2 / `M2-T4` 1 / `M2-T9` 165 / `M2-T9-idscript` 4 / `M2-T9-gate-replay` 2 / `M2-T5T7-rows` 9；id 无重复；无文件缺失；sha256 与磁盘逐条一致（0 mismatch）；无未索引 M2 fixture 文件（排除各子目录 `index.json`）。
- 与父提交 `d36def2d7` 版本比对：旧 181 条 **逐字段无变化**、相对顺序保持；仅插入 6 条新条目，顺序为 `M2-T9` 块之后、`M2-T5T7-rows`（9 条）之前（`M2-T5T7-rows` 仍末位，兼容旧 `--check`）。
- 注：父索引条目 schema 无 `bytes` 字段（187/187 均只有 `id/file/sha256/slice/expectMode/coverage/status`），故只能核对 sha256 与磁盘文件字节一致，不能核对 `bytes` 数值（见 §9-N7）。

### 6.4 `check-m2-coverage.cjs --report`

```bash
node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/qa-m2-coverage-report.json
```
退出码 0；关键输出：
```
[check-m2-coverage] registry cross-check: OK
  matrix 29/7/119/490
  registry 29/7/119/490
[check-m2-coverage] M2 fixtures: 187 (M2-T9 165), consistency=OK, schemaGaps=7
[check-m2-coverage] m2T9Independent coverage: 29/7/119/490 (missing 0)
[check-m2-coverage] m2BacktestAll coverage:   29/7/119/490
[check-m2-coverage] indirect M1/M3/M5:       29/7/119/490
[check-m2-coverage] union coverage:          29/7/119/490
[check-m2-coverage] COVERAGE PASS (diff=0 for M2-T9 independent, all-M2 and union; registry/index consistency OK); FULL M2-T9 GATE INCOMPLETE (remaining gaps: 5)
```
新生成报告字段：`m2Fixtures.count=187`、`m2Fixtures.m2T9Count=165`、`m2Fixtures.consistency.pass=true`、`pass=true`、`coverageComplete=true`、`complete=false`、`fullGateComplete=false`、`fullGateStatus="INCOMPLETE"`、`status="COVERAGE_PASS_FULL_T9_INCOMPLETE"`；`diff.m2T9Independent/m2BacktestAll/indirectM1M3M5/union` 四维均为空数组（29/7/119/490 diff=0）；`remainingFullGateGaps` 仍为 5 条（含未更新的「ReplayEngine tick→snapshot / IdKind 全站点 / 真实 M1-T4 e2e / 182 窗口」文字）。
- 提交内 `docs/rust-migration/gates/m2-coverage-report.json` 未被修改（`git diff --name-only` 无该文件），仍为旧 `m2Fixtures.count=172`；与交付附录 A6 自述一致（未改、建议 PM 更新），见 §9-N9。

## 7. 独立 tamper 反证（13/13 被捕获）

所有 fixture 篡改均先备份、运行对应已编译 Rust 测试、断言失败，再还原并按原始 sha256 校验（`sha256sum -c` 6/6 OK）。

| # | 篡改对象 | 测试 | 结果 |
|---|---|---|---|
| 1 | PT fixture `expected.signals[0].metadata.pointType.type` 改 `normal` | `m2_t9_gate_replay_point_types_replay` | FAIL rc=101（`value_eq` 字符串不匹配） |
| 2 | PT fixture `gateLayer.pass` 取反 | 同上 | FAIL rc=101 |
| 3 | PT fixture `factorCheck.gates[0].blocked` 取反 | 同上 | FAIL rc=101 |
| 4 | PT fixture 枚举删除 1 个 scenario（29→28） | 同上 | FAIL rc=101（`scenarios.len()==29` 断言） |
| 5 | ARM fixture full-replay `hitRowId` 改 `tampered_row` | `m2_t9_gate_replay_arms_replay` | FAIL rc=101（目标门行未命中） |
| 6 | ARM fixture 枚举删除 1 个 scenario（119→118） | 同上 | FAIL rc=101（`scenarios.len()==119`） |
| 7 | ARM fixture dormant `proof.activatingTypes=['x']` | 同上 | FAIL rc=101（proof 长度断言） |
| 8 | idscript fixture `expected.signals[0].id` 改假 uuid | `m2_t9_idscript_fixtures_replay` | FAIL rc=101（行 id 与 idScript 不一致） |
| 9 | idscript fixture `idScript.Signal[0]` 改值 | 同上 | FAIL rc=101 |
| 10 | idscript fixture `idScript.Signal` 删到 1 条 | 同上 | FAIL rc=101（队列耗尽/`exhausted_calls`/行漂移） |
| 11 | JS `Trade.js` Trade id 生成加 `tamper-` 前缀 + JS `TradeSignal.js` uuid 多调一次，重录到 `/tmp` | 录制器 drift 对照 | `Signal` 2→4、id 序列变化、Trade id 变化、fixture bytes 不等（真实 drift；已还原） |
| 12 | JS 未映射 uuid 调用（临时脚本） | env 分类 fail-fast | throw `unmapped uuid call site` |
| 13 | JS 未映射无参 `Date.now()`（临时脚本） | env 分类 fail-fast | throw `unmapped no-arg Date/clock site` |

另：提交内自带 negative controls（`m2_t9_idscript_tamper_negative_controls` 4 项、`m2_t9_gate_replay_tamper_negative_controls` 4 项）在基线运行中均 passed；上表为 QA 独立磁盘/源码篡改，不依赖这些测试代码。

## 8. 诚实边界核对

| 声称的边界 | 独立核对结论 |
|---|---|
| 注入 FA 因子表、非真实 M1-T4 FA 过程 | **属实**：fixture `input.note` 与规格 A4/A6 明示；`runScenario` 仅 `_factorAggregator` 注入 `H.makeFa`（fire 帧因子表）；输出由真实引擎运行产生 |
| 10 dormant arms 非完整 replay | **属实**：`mode="dormant-policy-unreachable"`、`expected={dormant:true}`、`proof` 机器可验、引用既有 `M2-T9` arm-level fixture；notes/summary 明写「honestly NOT full replay」；未计入 109 |
| 2 个表驱动聚合文件、非 148 单文件 | **属实**：磁盘 2 个聚合文件（29 场景 + 119 场景），每场景自带 `clockScript/idScript/expected`；无 148 个单文件 |
| PM/Tracker/TokenPool ClockSite allow-unconsumed | **属实**：两 Rust 测试均显式 27 项 `allow_unconsumed`，注记「PM/tracker ObservationOnly wildcard / TokenPool site-adapted」；规格 A2 表登记「映射缺口（留档）」；关键输出站点（EngineIdBootstrap / ExperimentStatus* / StatsCalculatedAt / TokenStatusUpdatedAt / TradeExecutedAt）严格耗尽消费 |
| 真实 M1-T4 + M3 + M5 e2e 未跑 | **属实**：规格 A6 明确；新 fixtures/tests 均在 richer-backtest 内使用 `LoopFa`/`ScenarioFa` 注入接缝，不触碰 M1-T4 真实 FA 或 M5 共享模块链路 |
| 182 其他窗口（w1~w4/金狗）未覆盖 | **属实**：本次仅两种 M2-T9 新 slice；规格 A6 明示由独立任务进行 |
| `m2-coverage-report.json` 未改、旧 rows 工具/fixtures 未动 | **属实**：提交 diff 无这些文件；旧 `record-backtest-rows.cjs` ISO 缺陷保留，旧 `M2-T5T7-rows` 9 条 sha 未变；新报告 count=187 与旧提交报告 172 的差异在规格 A6 建议 PM 更新（见 §9-N9） |
| 未宣称完整 M2 Gate / full T9 完成 | **属实**：规格附录开头与 A6 明言不修改 `fullGateStatus/complete/fullGateComplete`、不宣称完成；`check-m2-coverage` 输出仍 `FULL M2-T9 GATE INCOMPLETE (remaining gaps: 5)` |

## 9. 发现列表

**B（阻塞）：无。**

**N（非阻塞注记/加固建议）：**

- **N1（计数差异）**：交付汇报声称 `682 passed / 0 failed / 2 ignored`；QA 在 `556c31c99` 隔离快照实际运行`cargo test -p richer-backtest -p richer-engine --offline` 为 **689 passed / 0 failed / 2 ignored**（+7，全部绿；新增两套件 4+4 与既有套件计数逐项吻合）。建议以实际计数 689 登记；不影响 PASS。
- **N2（`outcomeCompleted` 字面量）**：`record-backtest-idscript.cjs:740` 与 `record-backtest-gate-replay.cjs:418` 把 `outcomeCompleted` 硬编码为 `true`，未从 JS 终态（`experimentsWrites` 的 `status='completed'`）取值/断言；idscript 侧 `experimentsWrites` 仍随输出严格比对，gate-replay 侧若 JS 回放失败则 Rust 实际 `outcome.completed` 会与 expected 不符而失败，当前 fixtures 无假阳；建议后续由真实终态派生。
- **N3（成交路径边界）**：gate-replay 的 `initialBalance=0.001 < tradeAmount=0.1` 使 148 场景均 0 成交（`trades=[]`）；24 个 PT 场景门层 `pass=true` 后触达执行入口以「余额不足或计算金额为0」失败（`execution_status=failed`），4 个 PT 门拒、normal blocked、109 arm 全门拒。门层/信号链为真、覆盖充分，但**不覆盖成交/持仓/卖出路径**（由 idscript fixtures 等覆盖）；不可据此宣称成交路径重放完成。
- **N4（`dust_padded_crowd` snapshot 臂对照强度）**：该臂场景期望值「含尘买入6笔（尘埃单6笔）」确由专属 dust ticks 产生，且空快照不命中（证明读 snapshot `lastMinBuyStatsAll`）；但对 base 7-tick 序列做阴性对照也命中（base 买额 0.0105~0.0135 均 `<0.049` 小额、tiny 占比 100%），故该臂的「必须借助专属 ticks」对照不如其余 4 个 snapshot 臂严格。不影响其有效性与独立性。
- **N5（Rust 测试覆盖加固）**：`m2_t9_gate_replay_fixtures.rs` 信任 fixture 的 `hitRowId`/`targetPointType`/`pointTypeActive` 与 matrix dormant 证明，不直接校验 `hitRowId`↔`armCode` 的 live `GATE_ARM_CODES` 映射或 live `POINT_TYPES` active 标志；QA 独立探针已对 live JS 全量补核（29/29、109/109、10/10 通过）。建议后续在 Rust 测试中加对锁防 fixture 内部自洽伪造。
- **N6（行号映射脆弱性）**：idscript 录制器对 `PortfolioManager.js` / `BacktestEngine.js` / `AbstractTradingEngine.js` 多个站点按源码**行号**分类（如 `:678/:408/:599/:65`）；上游生产代码插行会使其 fail-fast 报错并需同步更新映射（符合 fail-fast 设计，但属维护耦合）。
- **N7（父索引无 bytes 字段）**：父 `fixture-index.json` 187 条均无 `bytes` 字段，无法从索引核对字节数；本次已逐条核对 `sha256` 与磁盘字节全部一致、无缺失/重复/未索引文件。
- **N8（clock allow-unconsumed 范围）**：如 §8 所述，27 个 PM/Tracker/TokenPool/Snapshot/Trade fallback 站点在 Rust 测试中明示 allow-unconsumed；关键输出站点（EngineIdBootstrap、ExperimentStatus{UpdatedAt,StartedAt,StoppedAt}、StatsCalculatedAt、TokenStatusUpdatedAt、TradeExecutedAt）严格耗尽且 `exhausted_calls()` 为空。属已披露边界而非遗漏。
- **N9（coverage 报告陈旧值）**：提交未改 `docs/rust-migration/gates/m2-coverage-report.json`（仍 `m2Fixtures.count=172`，`remainingFullGateGaps` 仍列「per pointType/arm 未做 / IdKind 全站点未做」静态文本）；重新生成的 `/tmp` 报告为 187/165 且四维 diff=0、Gate flags 未变。交付附录 A6 已如实说明并建议 PM 更新，符合不篡改 Gate 判定的要求。

## 10. 结论

**PASS（范围限定）**：

- `record-backtest-idscript.cjs` 全站点 IdKind/idScript 录制器与 4 个 `M2-T9-idscript` row fixtures、`m2_t9_idscript_fixtures.rs` 严格重放测试 PASS（真实 JS BacktestEngine 驱动、未映射站点 fail-fast、ms 时钟修正、真实 uuid/PM/Tracker id 追踪、独立篡改 drift 与 3 项磁盘 tamper 反证均通过）。
- `record-backtest-gate-replay.cjs` 与 29 pointType / 119 arm（109 完整 ReplayEngine tick→snapshot 重放 + 10 dormant 机器证明）表驱动 fixtures、`m2_t9_gate_replay_fixtures.rs` 严格重放测试 PASS（独立对照 live JS 注册表与独立 FP/snapshot 复评 29/29、109/109、10/10 全通过；7 项磁盘 tamper 全被捕获）。
- 两处生产小改（`exhausted_calls()` 可观测、`EngineIdsAdapter::engine_id` class 映射）正确且无既有行为回归；全量 `richer-backtest + richer-engine` 测试 689 passed / 0 failed / 2 ignored，`-D warnings --no-run` 0 warning，索引与 coverage 一致性 OK。
- **不构成完整 M2 Gate 或完整 M2-T9 完成**：真实 M1-T4 FA 过程 + M3/M5 端到端、真实成交/卖出路径、182 代表窗口（w1~w4/金狗）对拍、以及 `m2-coverage-report.json`/Gate 判定更新均不在本提交范围，`fullGateStatus=INCOMPLETE`、`complete=false`、`fullGateComplete=false` 保持不变。
